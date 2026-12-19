import { getFulfillmentOfficeDetail } from "../../fulfillment/src/office.ts";
import { expect, it, vi } from "vitest";
import { settleShowcaseCard, decideShowcasePayment, confirmFulfillmentUnit, handoverOrder, reserveShowcaseOrder } from "../../fulfillment/src/workflow.ts";
import { cancelStorefrontFulfillment, expireDueShowcaseReservations } from "../../fulfillment/src/storefront-api.ts";
import { sql } from "drizzle-orm";
import { connectMigratorDatabase, outboxEvents, outboxDeliveries } from "@khidi/db";
import { eq } from "drizzle-orm";
import { withDomainTransaction } from "@khidi/domain";
import { readCategoryWorkspace, saveCategoryChange, type CategoryChange } from "@khidi/products";
import { fanoutStorefrontEvents } from "./webhooks.ts";
import { projectWebhook } from "./webhook-projection.ts";
import { createUuidV7 } from "@khidi/shared";
import { reservationFixture } from "../../reservations/src/reservation.test-fixture.ts";
import { activateCanonical, projectShowcaseProduct, readCanonicalActivations, readShowcasePhoto, shownAvailability, storefrontHybridShowcase, storefrontShowcase } from "./showcase.ts";
import { canonicalExternalId, readCanonicalPhoto, storefrontCatalogV1 } from "./catalog-v1.ts";
import { setPrice, withdrawPrice } from "../../pricing/src/index.ts";

it("exports a stable catalog v1 with only published own-store fields and prices", async () => {
  const f = await reservationFixture(),
    connection = connectMigratorDatabase(),
    rollback = new Error("rollback catalog API fixture");
  const legacyOnly = await f.extraSku();
  const native = await f.extraSku(true);
  await setPrice(f.db, f.actor, { skuId: legacyOnly.sku.id, storefrontId: f.stores[1]!.id, basePriceMinor: 77700 });
  try {
    await expect(
      connection.db.transaction(async (tx) => {
        const batch = createUuidV7(),
          src = createUuidV7(),
          wp = 12345;
        await tx.execute(sql`INSERT INTO catalog_review_batches(id,source_sha256,sources) VALUES
      (${batch},${batch.replaceAll("-", "").repeat(2)},'{}')`);
        const metadata = {
          schema_version: "1.0.0",
          categories: [
            { id: "AGRI_MACHINERY", name: "ტექნიკა", position: 1, product_types: ["MOTOBLOCK"] }
          ],
          product_types: [
            {
              id: "MOTOBLOCK",
              name: "მოტობლოკი",
              name_plural: "მოტობლოკები",
              category: "AGRI_MACHINERY",
              facets: []
            }
          ],
          brands: [],
          attribute_vocabulary: {},
          spec_vocabulary: [],
          quality_issue_labels: {}
        };
        await tx.execute(sql`INSERT INTO catalog_v1_source(id,digest,batch_id,metadata) VALUES
      (${src},${"b".repeat(64)},${batch},${JSON.stringify(metadata)}::jsonb)`);
        const baseline = {
          id: "at-" + wp,
          name: "Sample motor",
          slug: "sample-motor", legacy_wp_id: wp, category: "AGRI_MACHINERY", product_type: "MOTOBLOCK",
          brand: null, model: null, subtitle: null, visible: true, attributes: {}, specs: [], features: [],
          description: "private baseline", relations: [],
          price: { base: 4000 },
          media: [{ file: "originals/abcdefabcdef1234_motor.jpg", role: "main" as const, position: 1, source_url: "https://legacy.example/private.jpg" }],
          codes: { supplier: "private" },
          data_quality: { score: 80, issues: [] }
        };
        await tx.execute(
          sql`INSERT INTO catalog_v1_items VALUES (${baseline.id},${wp},${f.sku.id},${src},${JSON.stringify(baseline)}::jsonb)`
        );
        const legacyBaseline = { ...baseline, id: "at-" + (wp + 1), legacy_wp_id: wp + 1, slug: "legacy-motor",
          subtitle: "Old number", specs: [{ key: "power_hp", label: "სიმძლავრე", value: "5", num: 5, unit: "hp" }],
          attributes: { shaft: "old" }, features: ["Old feature"],
          media: [baseline.media[0]!, { ...baseline.media[0]!, file: "originals/1111222233334444_second.jpg", role: "gallery" as const, position: 2 }] };
        await tx.execute(sql`INSERT INTO catalog_v1_items VALUES (${legacyBaseline.id},${wp + 1},${legacyOnly.sku.id},${src},${JSON.stringify(legacyBaseline)}::jsonb)`);
        const review = createUuidV7(), firstPhoto = createUuidV7(), secondPhoto = createUuidV7();
        const editedPhoto = createUuidV7(), editedDigest = "c".repeat(64);
        const previewKey = "master/" + editedPhoto + "/v1/legacy-review.webp";
        await tx.execute(sql`INSERT INTO catalog_legacy_products(id,batch_id,wordpress_id,source_status,baseline,review_source)
          VALUES (${review},${batch},${wp+1},'PUBLISHED','{}','{}')`);
        for (const [i,photoId,key] of [[1,firstPhoto,"abcdefabcdef1234"],[2,secondPhoto,"1111222233334444"]] as const) {
          await tx.execute(sql`INSERT INTO catalog_review_photos(id,batch_id,asset_key,source_url,audit,raw_key,raw_sha256,preview_key,preview_sha256)
            VALUES (${photoId},${batch},${key},'https://legacy.example/private.jpg','{}',${"raw/"+photoId},${"a".repeat(64)},${"preview/"+photoId},${"b".repeat(64)})`);
          await tx.execute(sql`INSERT INTO catalog_review_photo_links VALUES (${batch},${review},${photoId},${i})`);
        }
        await tx.execute(sql`INSERT INTO catalog_review_photos(id,batch_id,asset_key,source_url,audit,raw_key,raw_sha256,preview_key,preview_sha256,preview_version)
          VALUES (${editedPhoto},${batch},${"review-"+editedPhoto},${"review:"+editedPhoto},'{"origin":"COMPOSITION"}',
            ${"raw/"+editedPhoto},${"a".repeat(64)},${previewKey},${editedDigest},'version-1')`);
        await tx.execute(sql`INSERT INTO catalog_review_photo_links VALUES (${batch},${review},${editedPhoto},3)`);
        const accepted = (value: string[]) => ({ value, verdict: "EDIT", unknown: false, reason: "" });
        const response = { assortment: "ACTIVE", fields: {
          name: accepted(["Reviewed motor"]), description: accepted(["Reviewed description"]),
          facts: accepted(["სიმძლავრე: 8 ცხ.ძ.", "supplier: confidential"]),
          kit: accepted(["საბურავი"]), links: accepted(["compare:"+wp, "fits:9999999"]),
          photos: accepted([editedPhoto,secondPhoto])
        }, answers: [] };
        await tx.execute(sql`INSERT INTO catalog_feedback_entries(id,product_id,actor_id,revision,submitted,response,card)
          VALUES (${createUuidV7()},${review},${f.actor.userId!},1,true,${JSON.stringify(response)}::jsonb,'{}')`);
        await tx.execute(sql`UPDATE skus SET product_type_id=(SELECT id FROM product_types WHERE key='MOTOBLOCK'),
      category_id=(SELECT id FROM categories WHERE key='AGRI_MACHINERY') WHERE id=${f.sku.id}`);
        await tx.execute(sql`INSERT INTO image_master_versions
          (id,image_id,version,storage_key,sha256,bytes,width,height,derivatives_json)
          SELECT gen_random_uuid(),id,1,'master/'||id||'/v1/main.jpg',master_sha256,100,800,800,
            jsonb_build_object('web',jsonb_build_object('key','master/'||id||'/v1/800.webp','sha256',repeat('a',64),
              'bytes',12,'width',800,'format','webp','contentType','image/webp'))
          FROM product_images WHERE sku_id=${f.sku.id} AND role='MAIN'`);
        await tx.execute(sql`INSERT INTO image_publications(id,image_id,sku_id,master_version,object_key,width,format,sha256,status)
          SELECT gen_random_uuid(),im.id,s.id,1,s.canonical_slug||'-1-'||w||'.webp',w,'webp',repeat('a',64),'PUBLISHED'
          FROM skus s JOIN product_images im ON im.sku_id=s.id CROSS JOIN unnest(ARRAY[400,800,1600]) w
          WHERE s.id=${f.sku.id} AND im.role='MAIN'`);
        // A fully approved native SKU has no WordPress mapping.
        await tx.execute(sql`UPDATE skus SET product_type_id=(SELECT id FROM product_types WHERE key='GENERATOR'),
          category_id=(SELECT default_category_id FROM product_types WHERE key='GENERATOR') WHERE id=${native.sku.id}`);
        const nativeImage = (await tx.execute<{id:string}>(sql`SELECT id FROM product_images WHERE sku_id=${native.sku.id} AND role='MAIN'`)).rows[0]!;
        const nativeDigest = "e".repeat(64), nativeBytes = Buffer.from("RIFF0000WEBP");
        const nativeKey = "master/" + nativeImage.id + "/v1/1600.webp";
        const derivatives = { large: { key: nativeKey, sha256: nativeDigest, bytes: nativeBytes.length,
          width: 1600, format: "webp", contentType: "image/webp", versionId: "native-v1" } };
        await tx.execute(sql`INSERT INTO image_master_versions(id,image_id,version,storage_key,sha256,bytes,width,height,derivatives_json)
          SELECT gen_random_uuid(),id,1,'master/'||id||'/v1/main.jpg',master_sha256,100,1600,1600,${JSON.stringify(derivatives)}::jsonb
          FROM product_images WHERE id=${nativeImage.id}`);
        await tx.execute(sql`INSERT INTO image_publications(id,image_id,sku_id,master_version,object_key,width,format,sha256,status)
          SELECT gen_random_uuid(),${nativeImage.id},id,1,canonical_slug||'-1-1600.webp',1600,'webp',${nativeDigest},'PUBLISHED'
          FROM skus WHERE id=${native.sku.id}`);
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        const catalog = await storefrontCatalogV1(tx, f.store.id);
        expect(catalog).toMatchObject({
          schema_version: metadata.schema_version,
          source: { kind: "khidi_api" },
          products: [
            {
              id: baseline.id,
              name: "ნივთი",
              price: { currency: "GEL", base: 100, promo: null },
              availability: { status: "in_stock", available_to_sell: 60 },
              media: [
                {
                  width: 800,
                  role: "main",
                  file: expect.stringMatching(/^originals\/.+-1-800\.webp$/),
                  source_url: expect.stringMatching(/^https:\/\/media\.example\.test\//)
                }
              ],
              codes: {}
            },
            {
              id: canonicalExternalId(native.sku.id,null),
              legacy_wp_id: null,
              product_type: "GENERATOR",
              name: "ნივთი",
              canonical_gallery: [{file:"canonical/"+nativeDigest+".webp",role:"main",position:1,width:1600}],
              data_quality: {score:0,issues:["legacy_score_not_applicable"]}
            }
          ]
        });
        const nativeId = canonicalExternalId(native.sku.id,null);
        expect(nativeId).toMatch(/^p-[a-f0-9]{32}$/);
        expect(catalog.product_types.find(t=>t.id==="GENERATOR")).toBeTruthy();
        expect(JSON.stringify(catalog)).not.toContain(nativeKey);
        const nativeRead = vi.fn(async()=>nativeBytes);
        expect(await readCanonicalPhoto(tx,f.store.id,nativeId,nativeDigest,{readPrivate:nativeRead})).toEqual(nativeBytes);
        expect(nativeRead).toHaveBeenCalledWith(nativeKey,nativeDigest,"native-v1");
        await expect(readCanonicalPhoto(tx,f.stores[1]!.id,nativeId,nativeDigest,{readPrivate:nativeRead})).rejects.toMatchObject({code:"NOT_FOUND"});
        await expect(readCanonicalPhoto(tx,f.store.id,nativeId,"f".repeat(64),{readPrivate:nativeRead})).rejects.toMatchObject({code:"NOT_FOUND"});
        expect(nativeRead).toHaveBeenCalledTimes(1);
        expect(await storefrontCatalogV1(tx, f.store.id)).toEqual(catalog);
        // Exercise irreversible handover and mixed checkout in a savepoint; keep the legacy regression below.
        vi.stubEnv("KHIDI_SHOWCASE_STOREFRONT_KEY", f.store.key);
        const additional=f.stores[1]!;
        await expect(storefrontHybridShowcase(tx,additional.key)).rejects.toMatchObject({code:"NOT_FOUND"});
        vi.stubEnv("KHIDI_ADDITIONAL_ORDER_STOREFRONTS",additional.key);
        const ownCatalog=await storefrontHybridShowcase(tx,additional.key);
        expect(ownCatalog.products.map(p=>p.id)).not.toContain(nativeId);
        vi.stubEnv("KHIDI_ADDITIONAL_ORDER_STOREFRONTS","");
        // Both feeds keep the old paths on deployment. Only an explicit, per-SKU category
        // assignment can override a historic product-type mapping.
        const rollbackMove = new Error("rollback category fixture");
        await expect(tx.transaction(async moved => {
          const initial = await storefrontShowcase(moved, f.store.key);
          expect(initial.categories).toEqual(metadata.categories);
          const workspace = () => readCategoryWorkspace(moved, f.actor);
          const change = (input: CategoryChange) => saveCategoryChange(moved, f.actor, createUuidV7(), input);
          const start = await workspace();
          const parentId = start.categories.find(c => c.key === baseline.category)!.id;
          const { body: { categoryId: childId } } = await change({ action: "create", parentId, sortOrder: 2,
            nameKa: "მცირე ტექნიკა", revision: start.revision });
          const created = await workspace();
          const childKey = created.categories.find(c => c.id === childId)!.key;
          await moved.execute(sql`UPDATE skus SET category_id=${childId} WHERE id=${f.sku.id}`);
          expect((await storefrontCatalogV1(moved, f.store.id)).products.map(p => p.id)).not.toContain(baseline.id);
          expect((await storefrontShowcase(moved, f.store.key)).products[0]?.category).toBe(baseline.category);
          await moved.execute(sql`UPDATE skus SET category_id=${parentId} WHERE id=${f.sku.id}`);
          await change({ action: "assign", id: childId, skuIds: [f.sku.id, native.sku.id], revision: created.revision });
          const canonical = await storefrontCatalogV1(moved, f.store.id);
          expect(canonical.products).toEqual(catalog.products.map(p => ({ ...p, category: childKey })));
          expect(canonical.product_types).toEqual(catalog.product_types);
          expect(canonical.categories.find(c => c.id === childKey)).toEqual({
            id: childKey, name: "მცირე ტექნიკა", parent_id: "AGRI_MACHINERY", position: 2,
            product_types: ["MOTOBLOCK", "GENERATOR"]
          });
          expect((await storefrontCatalogV1(moved, additional.id)).categories.find(c => c.id === childKey)?.product_types)
            .toEqual([]);
          const legacy = await storefrontShowcase(moved, f.store.key);
          expect(legacy.categories).toEqual([metadata.categories[0], {
            id: childKey, name: "მცირე ტექნიკა", parent_id: "AGRI_MACHINERY", position: 2,
            product_types: ["MOTOBLOCK"]
          }]);
          expect(legacy.products).toEqual(initial.products.map(p => p.id === baseline.id ? { ...p, category: childKey } : p));
          const hybrid = await storefrontHybridShowcase(moved, f.store.key);
          expect(hybrid.products).toEqual(legacy.products);
          expect(hybrid.categories.find(c => c.id === childKey)?.product_types).toEqual(["MOTOBLOCK"]);
          expect(JSON.stringify(hybrid)).not.toContain(childId);
          expect(await readCanonicalPhoto(moved, f.store.id, nativeId, nativeDigest, {
            readPrivate: async () => nativeBytes
          })).toEqual(nativeBytes);
          await change({ action: "edit", id: childId, nameKa: "მცირე დანადგარები", parentId, sortOrder: 2,
            revision: (await workspace()).revision });
          const renamed = await storefrontShowcase(moved, f.store.key);
          expect(renamed.categories.find(c => c.id === childKey)?.name).toBe("მცირე დანადგარები");
          expect(Date.parse(renamed.generated_at)).toBeGreaterThan(Date.parse(initial.generated_at));
          for (const skuId of [f.sku.id, native.sku.id]) {
            const id = start.products.find(p => p.id === skuId)!.categoryId;
            await change({ action: "assign", id, skuIds: [skuId], revision: (await workspace()).revision });
          }
          await change({ action: "archive", id: childId, revision: (await workspace()).revision });
          const archived = await storefrontShowcase(moved, f.store.key);
          expect(archived.categories).toEqual(initial.categories);
          expect(archived.products).toEqual(initial.products);
          expect(Date.parse(archived.generated_at)).toBeGreaterThan(Date.parse(renamed.generated_at));
          throw rollbackMove;
        })).rejects.toBe(rollbackMove);
        const rollbackHybrid = new Error("rollback hybrid fixture");
        await expect(tx.transaction(async hybridTx=>{
          const nativePlan={action:"activate_canonical" as const,productId:nativeId,gallery:["canonical/"+nativeDigest+".webp"]};
          await expect(activateCanonical(hybridTx,f.principal,createUuidV7(),{...nativePlan,gallery:["canonical/"+"f".repeat(64)+".webp"]})).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
          await expect(activateCanonical(hybridTx,{...f.principal,storefrontId:f.stores[1]!.id},createUuidV7(),nativePlan)).rejects.toMatchObject({code:"NOT_FOUND"});
          const activationKey=createUuidV7();
          expect((await activateCanonical(hybridTx,f.principal,activationKey,nativePlan)).body).toEqual({activated:true});
          expect((await activateCanonical(hybridTx,f.principal,activationKey,nativePlan)).replayed).toBe(true);
          const hybrid=await storefrontHybridShowcase(hybridTx,f.store.key);
          expect(hybrid.source.canonical_activated_ids).toEqual([nativeId]);
          expect(hybrid.products).toHaveLength(3);
          expect(hybrid.products.find(p=>p.id===nativeId)).toMatchObject({catalog_origin:"canonical",canonical_active:true,
            media:[{file:"canonical/"+nativeDigest+".webp",role:"main",position:1,width:1600}]});
          expect((await storefrontShowcase(hybridTx,f.store.key)).products).toHaveLength(2);
          const mixed={action:"reserve",confirmBy:new Date(Date.now()+600_000).toISOString(),delivery:"pickup",
            items:[{productId:baseline.id,quantity:1,unitPrice:10000},{productId:nativeId,quantity:1,unitPrice:10000}]};
          const receipt=await reserveShowcaseOrder(hybridTx,f.principal,createUuidV7(),mixed);
          expect(receipt.body.status).toBe("REQUESTED");
          const snapshots=(await hybridTx.execute<{sku_id:string; seller_mapping_id:string|null}>(sql`
            SELECT sku_id,seller_mapping_id FROM reservation_lines WHERE reservation_id=${receipt.body.reservationId}`)).rows;
          expect(snapshots).toHaveLength(2);
          expect(snapshots.find(r=>r.sku_id===native.sku.id)?.seller_mapping_id).toBeTruthy();
          await cancelStorefrontFulfillment(hybridTx,f.principal,createUuidV7(),{
            fulfillmentRequestId:receipt.body.fulfillmentRequestId,reason:"Mixed fixture cancellation"});
          expect((await storefrontHybridShowcase(hybridTx,f.store.key)).products.find(p=>p.id===nativeId)?.availability.available_to_sell).toBe(20);
          const mappedPlan={action:"activate_canonical" as const,productId:baseline.id,gallery:["canonical/"+"a".repeat(64)+".webp"]};
          expect((await activateCanonical(hybridTx,f.principal,createUuidV7(),mappedPlan)).body).toEqual({activated:true});
          expect((await storefrontHybridShowcase(hybridTx,f.store.key)).products.find(p=>p.id===baseline.id)).toMatchObject({
            slug:baseline.slug,catalog_origin:"canonical",name:"ნივთი"});
          expect((await storefrontShowcase(hybridTx,f.store.key)).products.some(p=>p.id===baseline.id)).toBe(false);
          await hybridTx.execute(sql`UPDATE skus SET lifecycle_state='INTAKE',reverification_required=false WHERE id=${f.sku.id}`);
          const withdrawn=await storefrontHybridShowcase(hybridTx,f.store.key);
          expect(withdrawn.source.canonical_activated_ids).toContain(baseline.id);
          expect(withdrawn.products.some(p=>p.id===baseline.id)).toBe(false);
          expect((await readCanonicalActivations(hybridTx,f.store.id))).toHaveLength(2);
          await expect(reserveShowcaseOrder(hybridTx,f.principal,createUuidV7(),mixed)).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
          throw rollbackHybrid;
        })).rejects.toBe(rollbackHybrid);
        // Retiring a type removes the product and its media plan from the same catalog.
        await tx.execute(sql`RESET ROLE`);
        await tx.execute(sql`UPDATE product_types SET active=false WHERE key='GENERATOR'`);
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        expect((await storefrontCatalogV1(tx,f.store.id)).products.map(p=>p.id)).toEqual([baseline.id]);
        await expect(readCanonicalPhoto(tx,f.store.id,nativeId,nativeDigest,{readPrivate:nativeRead})).rejects.toMatchObject({code:"NOT_FOUND"});
        expect(nativeRead).toHaveBeenCalledTimes(1);
        await tx.execute(sql`RESET ROLE`);
        await tx.execute(sql`UPDATE product_types SET active=true WHERE key='GENERATOR'`);
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        // The old showcase must not activate new native products in this preview stage.
        await tx.execute(sql`UPDATE skus SET lifecycle_state='INTAKE',reverification_required=false WHERE id=${native.sku.id}`);
        expect((await storefrontCatalogV1(tx,f.store.id)).products.map(p=>p.id)).toEqual([baseline.id]);
        expect(JSON.stringify(catalog)).not.toMatch(/private|legacy\.example|KH-\d/i);
        expect((await storefrontCatalogV1(tx, f.stores[1]!.id)).products).toEqual([]);
        vi.stubEnv("KHIDI_SHOWCASE_STOREFRONT_KEY", f.store.key);
        await expect(storefrontShowcase(tx, f.stores[1]!.key)).rejects.toMatchObject({ code: "NOT_FOUND" });
        // A mapped pilot SKU need not be in ordinary storefront listings.
        const signal = await withDomainTransaction(tx, f.actor, ctx => ctx.emitOutboxEvent({
          eventType: "PRICE_CHANGED", aggregateType: "sku", aggregateId: legacyOnly.sku.id,
          storefrontId: f.store.id, payload: { private: "do not forward" }, consumers: []
        }));
        expect(await fanoutStorefrontEvents(tx, signal.eventId)).toBe(1);
        const [event] = await tx.select().from(outboxEvents).where(eq(outboxEvents.id, signal.eventId));
        const deliveries = await tx.select().from(outboxDeliveries).where(eq(outboxDeliveries.outboxEventId, signal.eventId));
        expect(deliveries.map(row => row.consumer)).toEqual(["storefront:" + f.store.id]);
        expect(await projectWebhook(tx, event!, f.store.id)).toMatchObject({
          id: signal.eventId, type: "PRICE_CHANGED", data: { refresh: true }
        });
        expect(JSON.stringify(await projectWebhook(tx, event!, f.store.id))).not.toContain(legacyOnly.sku.id);
        expect(await projectWebhook(tx, event!, f.stores[1]!.id)).toBeNull();
        expect(await fanoutStorefrontEvents(tx, signal.eventId)).toBe(0);
        const foreign = await withDomainTransaction(tx, f.actor, ctx => ctx.emitOutboxEvent({
          eventType: "PRICE_CHANGED", aggregateType: "sku", aggregateId: legacyOnly.sku.id,
          storefrontId: f.stores[1]!.id, payload: {}, consumers: []
        }));
        await fanoutStorefrontEvents(tx, foreign.eventId);
        expect(await tx.select().from(outboxDeliveries).where(eq(outboxDeliveries.outboxEventId, foreign.eventId))).toEqual([]);
        const trial = await storefrontShowcase(tx, f.store.key);
        expect(trial.source).toEqual({ kind: "khidi_api", mode: "showcase", orders: "staff_reservation" });
        expect(trial.products).toHaveLength(2);
        expect(trial.products[0]).toMatchObject({ id: baseline.id, name: baseline.name, slug: baseline.slug,
          availability: { status: "in_stock", available_to_sell: 60 }, price: { base: 100, promo: null },
          codes: {}, media: [{ file: baseline.media[0]!.file, role: "main", position: 1 }] });
        expect(JSON.stringify(trial)).not.toMatch(/legacy\.example|source_url|"supplier"/);
        expect(trial.products.find(p => p.id === legacyBaseline.id)?.price.base).toBe(4000);
        const reviewed = trial.products.find(p => p.id === legacyBaseline.id)!;
        expect(reviewed).toMatchObject({ name: "Reviewed motor", description: "Reviewed description", subtitle: null,
          specs: [{ key: "power_hp", label: "სიმძლავრე", value: "8 ცხ.ძ.", source: "editorial" }],
          attributes: {}, features: [], kit: ["საბურავი"],
          editorial_links: [{ kind: "compare", product_id: baseline.id }], relations: [], compatibility: null,
          photo_selection_pending: true, media: [
            { file: legacyBaseline.media[0]!.file, role: "main", position: 1 },
            { file: legacyBaseline.media[1]!.file, role: "gallery", position: 2 }
          ], reviewed_gallery: [
            { file: "reviewed/" + editedDigest + ".webp", role: "main", position: 1, status: "editorial_illustration" },
            { file: "reviewed/" + "b".repeat(64) + ".webp", role: "gallery", position: 2 }
          ] });
        expect(JSON.stringify(reviewed)).not.toContain(previewKey);
        expect(JSON.stringify(reviewed)).not.toContain(editedPhoto);
        // Inject the storage boundary to verify exact key, version and checksum arguments.
        const bytes = Buffer.from("RIFF0000WEBP");
        const readPrivate = vi.fn(async () => bytes);
        const storage = { readPrivate };
        expect(await readShowcasePhoto(tx, f.store.key, legacyBaseline.id, editedDigest, storage)).toEqual(bytes);
        expect(readPrivate).toHaveBeenCalledWith(previewKey, editedDigest, "version-1");
        await expect(readShowcasePhoto(tx, f.stores[1]!.key, legacyBaseline.id, editedDigest, storage)).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(readShowcasePhoto(tx, f.store.key, baseline.id, editedDigest, storage)).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(readShowcasePhoto(tx, f.store.key, legacyBaseline.id, "d".repeat(64), storage)).rejects.toMatchObject({ code: "NOT_FOUND" });
        expect(readPrivate).toHaveBeenCalledTimes(1);
        const existing = projectShowcaseProduct(legacyBaseline, { photos: [secondPhoto,firstPhoto] }, [], null, 4000,
          { [firstPhoto]: "abcdefabcdef1234", [secondPhoto]: "1111222233334444" });
        expect(existing).toMatchObject({ photo_selection_pending: false, media: [
          { file: legacyBaseline.media[1]!.file, role: "main", position: 1 },
          { file: legacyBaseline.media[0]!.file, role: "gallery", position: 2 }
        ] });
        expect(JSON.stringify(reviewed)).not.toContain(firstPhoto);
        expect(JSON.stringify(reviewed)).not.toContain(secondPhoto);
        expect(JSON.stringify(reviewed.specs)).not.toContain('"num"');
        const pending = projectShowcaseProduct(legacyBaseline,
          { photos: [secondPhoto] }, [], null);
        expect(pending?.photo_selection_pending).toBe(true);
        expect(pending?.media).toHaveLength(2);
        expect(pending?.media[0]).toMatchObject({file: legacyBaseline.media[0]!.file, role:"main"});
        const removed = projectShowcaseProduct(legacyBaseline,
          { facts: [], kit: [], links: [], photos: [] }, [], null);
        expect(removed).toMatchObject({ specs: [], features: [], attributes: {}, kit: [], editorial_links: [], media: [], photo_selection_pending: false });
        // A value kept word for word keeps its parsed number for numeric filters (ADR-022 follow-up).
        expect(projectShowcaseProduct(legacyBaseline, { facts: ["სიმძლავრე: 5"] }, [], null)?.specs)
          .toEqual([{ key: "power_hp", label: "სიმძლავრე", value: "5", source: "editorial", num: 5, num_max: null, unit: "hp" }]);
        await tx.execute(sql`UPDATE skus SET lifecycle_state='INTAKE', reverification_required=false WHERE id=${f.sku.id}`);
        await tx.execute(sql`UPDATE accounting_mappings SET active=false WHERE sku_id=${f.sku.id}`);
        expect((await storefrontCatalogV1(tx, f.store.id)).products).toHaveLength(0);
        const change = { skuId: f.sku.id, storefrontId: f.store.id };
        const updatedPrice = (await setPrice(tx, f.actor, { ...change, basePriceMinor: 12500 })).rows[0]!;
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.price.base).toBe(125);
        const key = createUuidV7();
        const input = { action: "reserve", confirmBy: new Date(Date.now() + 600000).toISOString(), delivery: "pickup", items: [
          { productId: baseline.id, unitPrice: 12500, quantity: 60 }] };
        await expect(reserveShowcaseOrder(tx, f.principal, createUuidV7(), { ...input,
          items: [{ ...input.items[0]!, unitPrice: 10000 }] })).rejects.toThrow();
        await expect(reserveShowcaseOrder(tx, f.principal, createUuidV7(), { ...input,
          items: [...input.items, { productId: "at-99999999", unitPrice: 1, quantity: 1 }] })).rejects.toThrow();
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.availability.available_to_sell).toBe(60);
        // Owner decision 2026-12-09: "temporarily unavailable" shows as out of stock until real stock exists.
        expect([shownAvailability("TEMP_OUT", 3), shownAvailability("TEMP_OUT", null), shownAvailability("TEMP_OUT", 0),
          shownAvailability("ACTIVE", null), shownAvailability(null, 5)]).toEqual([0, 0, 0, null, 5]);
        const temporary = new Error("rollback temporarily unavailable");
        await expect(tx.transaction(async tempTx => {
          await tempTx.execute(sql`INSERT INTO catalog_feedback_entries(id,product_id,actor_id,revision,round_no,submitted,response,card)
            VALUES (${createUuidV7()},${review},${f.actor.userId!},2,2,true,${JSON.stringify({ ...response, assortment: "TEMP_OUT" })}::jsonb,'{}')`);
          const reviewed = async () => (await storefrontShowcase(tempTx, f.store.key)).products.find(p => p.id === legacyBaseline.id)?.availability;
          // The card wins over the imported balance, for display and for showcase orders.
          expect(await reviewed()).toEqual({ status: "out_of_stock", available_to_sell: 0 });
          await expect(reserveShowcaseOrder(tempTx, f.principal, createUuidV7(), { ...input,
            items: [{ productId: legacyBaseline.id, unitPrice: 10_000_000, quantity: 1 }] })).rejects.toThrow("Stock unavailable");
          await tempTx.execute(sql`RESET ROLE`);
          await tempTx.execute(sql`UPDATE stock_pools SET active=false WHERE id=(SELECT availability_pool_id FROM storefronts WHERE id=${f.store.id})`);
          await tempTx.execute(sql`SET LOCAL ROLE hub_app`);
          expect(await reviewed()).toEqual({ status: "out_of_stock", available_to_sell: 0 });
          expect((await storefrontShowcase(tempTx, f.store.key)).products.find(p => p.id === baseline.id)?.availability)
            .toEqual({ status: "confirm_with_store", available_to_sell: null });
          throw temporary;
        })).rejects.toBe(temporary);
        for (const payment of ["card", undefined, "cash"] as const) {
          const isolate = new Error("rollback card scenario");
          await expect(tx.transaction(async cardTx => {
            const orderKey = createUuidV7();
            const hold = await reserveShowcaseOrder(cardTx, f.principal, orderKey, {
              ...input, ...(payment ? { payment } : {}), items: [{ ...input.items[0]!, quantity: 1 }]
            });
            const { reservationId, fulfillmentRequestId } = hold.body;
            expect(hold.body.paymentMethod).toBe(payment === "card" ? "CARD" : "PAY_ON_PICKUP");
            const capture = { action: "card_paid", fulfillmentRequestId, paymentId: createUuidV7(),
              currency: "GEL", amount: 12600, deliveryFee: 100 };
            if (payment === "cash") {
              await expect(settleShowcaseCard(cardTx, f.principal, orderKey, capture)).rejects.toThrow();
            } else {
              await expect(settleShowcaseCard(cardTx, f.principal, orderKey, { ...capture, amount: 12599 })).rejects.toThrow();
              await expect(settleShowcaseCard(cardTx, f.principal, createUuidV7(), capture)).rejects.toThrow();
              const paid = await settleShowcaseCard(cardTx, f.principal, orderKey, capture);
              expect(paid.body).toMatchObject({ reservationId, fulfillmentRequestId, paymentId: capture.paymentId,
                paymentStatus: "paid", reservationStatus: "COMMITTED" });
              expect((await settleShowcaseCard(cardTx, f.principal, orderKey, capture)).body).toEqual(paid.body);
              const movements = await cardTx.execute(sql`SELECT movement_type,payment_method FROM stock_ledger
                WHERE reservation_id=${reservationId} ORDER BY movement_type::text`);
              expect(movements.rows).toEqual([{ movement_type: "COMMIT", payment_method: "CARD" },
                { movement_type: "RESERVE", payment_method: payment ? "CARD" : "PAY_ON_PICKUP" }]);
              const request = await cardTx.execute(sql`SELECT r.id,r.status,l.picked_quantity,l.handed_over_quantity
                FROM fulfillment_requests r JOIN fulfillment_request_lines l ON l.fulfillment_request_id=r.id WHERE r.reservation_id=${reservationId}`);
              expect(request.rows).toEqual([{ id: fulfillmentRequestId, status: "REQUESTED", picked_quantity: 0, handed_over_quantity: 0 }]);
              expect((await storefrontShowcase(cardTx, f.store.key)).products[0]?.availability.available_to_sell).toBe(59);
              const staff = { type: "USER" as const, userId: f.actor.userId! };
              const office = await getFulfillmentOfficeDetail(cardTx, staff, fulfillmentRequestId!);
              expect(office).toMatchObject({ cardPaid:true, paymentMethod:"CARD", reservationStatus:"COMMITTED", expiresAt:null });
              await confirmFulfillmentUnit(cardTx, staff, createUuidV7(), { fulfillmentRequestId, lineId:office.lines[0]!.id,
                action:"PICK", confirmation:{method:"MANUAL", reason:"Fixture collection"} });
              expect((await handoverOrder(cardTx, staff, createUuidV7(), { fulfillmentRequestId })).body.status).toBe("HANDED_OVER");
              const commits = await cardTx.execute(sql`SELECT id FROM stock_ledger WHERE reservation_id=${reservationId} AND movement_type='COMMIT'`);
              expect(commits.rows).toHaveLength(1);
            }
            throw isolate;
          })).rejects.toBe(isolate);
        }
        const closedKey = createUuidV7();
        const closed = await reserveShowcaseOrder(tx, f.principal, closedKey, {
          ...input, payment: "card", items: [{ ...input.items[0]!, quantity: 1 }]
        });
        await cancelStorefrontFulfillment(tx, f.principal, createUuidV7(), {
          fulfillmentRequestId: closed.body.fulfillmentRequestId, reason: "Test cancellation before capture" });
        const late = await settleShowcaseCard(tx, f.principal, closedKey, { action: "card_paid",
          fulfillmentRequestId: closed.body.fulfillmentRequestId, paymentId: createUuidV7(), currency: "GEL", amount: 12500, deliveryFee: 0 });
        expect(late).toMatchObject({ status: 409, body: { code: "CARD_HOLD_CLOSED" } });
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.availability.available_to_sell).toBe(60);
        const receipt = await reserveShowcaseOrder(tx, f.principal, key, input);
        expect(receipt.body).toMatchObject({ status: "REQUESTED" });
        const priceSnapshot = await tx.execute(sql`SELECT base_price_id, base_price_minor::int, vat_included FROM reservation_items WHERE reservation_id=${receipt.body.reservationId}`);
        expect(priceSnapshot.rows).toEqual([{ base_price_id: updatedPrice.id, base_price_minor: 12500, vat_included: updatedPrice.vatIncluded }]);
        expect((await reserveShowcaseOrder(tx, f.principal, key, input)).body).toEqual(receipt.body);
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.availability).toEqual({ status: "out_of_stock", available_to_sell: 0 });
        await expect(reserveShowcaseOrder(tx, f.principal, createUuidV7(), input)).rejects.toThrow();
        const ledger = await tx.execute(sql`SELECT movement_type FROM stock_ledger WHERE reservation_id=${receipt.body.reservationId}`);
        expect(ledger.rows).toEqual([{ movement_type: "RESERVE" }]);
        await cancelStorefrontFulfillment(tx, f.principal, createUuidV7(), {
          fulfillmentRequestId: receipt.body.fulfillmentRequestId, reason: "Fixture cancellation" });
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.availability.available_to_sell).toBe(60);
        const single = await reserveShowcaseOrder(tx, f.principal, createUuidV7(), { ...input,
          items: [{ ...input.items[0], quantity: 1 }] });
        const staff = { type: "USER" as const, userId: f.actor.userId! };
        const requestId = single.body.fulfillmentRequestId!;
        const line = await tx.execute<{id: string}>(sql`SELECT id FROM fulfillment_request_lines WHERE fulfillment_request_id=${requestId}`);
        await expect(handoverOrder(tx, staff, createUuidV7(), { fulfillmentRequestId: requestId })).rejects.toThrow();
        await confirmFulfillmentUnit(tx, staff, createUuidV7(), { fulfillmentRequestId: requestId,
          lineId: line.rows[0]!.id, action: "PICK", confirmation: { method: "MANUAL", reason: "Fixture inspection" } });
        const handover = await handoverOrder(tx, staff, createUuidV7(), { fulfillmentRequestId: requestId });
        expect(handover.body).toMatchObject({ status: "HANDED_OVER", confirmation: "MANUAL" });
        const timed = await reserveShowcaseOrder(tx, f.principal, createUuidV7(), { ...input,
          items: [{ ...input.items[0], quantity: 1 }] });
        const past = new Date(Date.now() - 2000);
        await tx.execute(sql`UPDATE reservations SET expires_at=${past} WHERE id=${timed.body.reservationId}`);
        await tx.execute(sql`INSERT INTO reservation_expiry_jobs(id,reservation_id,expires_at) VALUES
          (${createUuidV7()},${timed.body.reservationId},${past})`);
        expect((await expireDueShowcaseReservations(tx, f.principal)).checked).toBe(1);
        expect((await expireDueShowcaseReservations(tx, f.principal)).checked).toBe(0);
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.availability.available_to_sell).toBe(59);
        for (const [onlinePayment, cancelled] of [["CARD", true], ["CARD", false], ["BANK_INSTALLMENT", false]] as const) {
          const attempt = createUuidV7();
          const held = await reserveShowcaseOrder(tx, f.principal, attempt, { ...input, onlinePayment,
            orderNumber: "R-100105", items: [{ ...input.items[0], quantity: 1 }] });
          expect(held.body.status).toBe("RESERVED");
          expect(held.body.fulfillmentRequestId).toBeUndefined();
          expect((await decideShowcasePayment(tx, f.principal, attempt, "bank_status")).body.status).toBe("RESERVED");
          const decision = cancelled ? "bank_release" : "bank_commit";
          const result = await decideShowcasePayment(tx, f.principal, attempt, decision);
          expect(result.body.status).toBe(cancelled ? "RELEASED" : "REQUESTED");
          expect((await decideShowcasePayment(tx, f.principal, attempt, decision)).body.status).toBe(result.body.status);
          const tasks = await tx.execute(sql`SELECT st.id FROM scan_tasks st JOIN fulfillment_requests fr ON fr.id=st.fulfillment_request_id WHERE fr.reservation_id=${held.body.reservationId}`);
          expect(tasks.rows.length).toBe(cancelled ? 0 : 1);
          const movements = await tx.execute(sql`SELECT movement_type FROM stock_ledger WHERE reservation_id=${held.body.reservationId} ORDER BY created_at, id`);
          expect(movements.rows.map(row => row.movement_type).sort()).toEqual((cancelled ? ["RESERVE", "RESERVATION_RELEASE"] : ["RESERVE", "COMMIT"]).sort());
          if (!cancelled && "fulfillmentRequestId" in result.body) await cancelStorefrontFulfillment(tx, f.principal, createUuidV7(), {
            fulfillmentRequestId: result.body.fulfillmentRequestId, reason: "Restore fixture stock" });
        }
        await withdrawPrice(tx, f.actor, change, "Pause sales for review");
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.price.base).toBeNull();
        await expect(reserveShowcaseOrder(tx, f.principal, createUuidV7(), { ...input,
          items: [{ ...input.items[0]!, quantity: 1 }] })).rejects.toThrow();
        expect((await storefrontShowcase(tx, f.store.key)).products[0]?.availability.available_to_sell).toBe(59);
        throw rollback;
      })
    ).rejects.toBe(rollback);
  } finally {
    vi.unstubAllEnvs();
    await connection.close();
  }
});
