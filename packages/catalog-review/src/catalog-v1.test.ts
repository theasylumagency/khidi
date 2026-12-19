import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { catalogPilotBaseline, connectMigratorDatabase, type AppDatabase } from "@khidi/db";
import { createSkuDraft } from "@khidi/products";
import { readCatalogEditorial } from "@khidi/products/catalog-v1";
import { syncCatalogSubmission } from "@khidi/products/catalog-v1-sync";
import { createUuidV7 as uuid } from "@khidi/shared";
import type { AuthenticatedPrincipal } from "@khidi/auth";
import { listPilot, savePilot } from "./pilot.ts";
import { fieldKeys, startReview } from "./fields.ts";

it("syncs only submitted, confirmed fields to the mapped SKU and preserves canonical approval on replay", async () => {
  const connection = connectMigratorDatabase(),
    rollback = new Error("rollback catalog fixture");
  try {
    await expect(
      connection.db.transaction(async (tx) => {
        const [wp, batch, review, source, actor] = [7171, uuid(), uuid(), uuid(), uuid()] as const;
        const reviewer: AuthenticatedPrincipal = {
          userId: actor,
          role: "CATALOG_REVIEWER",
          email: null,
          fullName: "Reviewer",
          locale: "ka",
          entityIds: [],
          permissions: [],
          authMethod: "OFFICE_PASSWORD_TOTP",
          deviceId: null
        };
        await tx.execute(
          sql`INSERT INTO users(id,full_name,email,role) VALUES (${actor},'Reviewer',${actor + "@example.test"},'CATALOG_REVIEWER')`
        );
        const sku = await createSkuDraft(tx, { userId: actor }, {});
        await tx.execute(sql`INSERT INTO catalog_review_batches(id,source_sha256,sources,created_at)
      VALUES(${batch},${batch.replaceAll("-", "").repeat(2)},${JSON.stringify({ baseline: catalogPilotBaseline })}::jsonb,'1995-01-01')`);
        await tx.execute(sql`INSERT INTO catalog_review_assignments VALUES (${batch},${actor})`);
        await tx.execute(sql`INSERT INTO catalog_legacy_products(id,batch_id,wordpress_id,source_status,baseline,review_source,recommended_order)
      VALUES (${review},${batch},${wp},'PUBLISHED','{}','{}',1)`);
        await tx.execute(
          sql`INSERT INTO catalog_v1_source(id,digest,batch_id,metadata) VALUES (${source},${"a".repeat(64)},${batch},'{}')`
        );
        await tx.execute(
          sql`INSERT INTO catalog_v1_items VALUES ('at-7171',7171,${sku.id},${source},'{"id":"at-7171"}')`
        );
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        const db = tx as unknown as AppDatabase;
        const row = (await listPilot(tx, reviewer, review))[0]!;
        const fields = startReview(row.original);
        for (const key of fieldKeys) fields[key].verdict = "OK";
        fields.name = { value: ["დადასტურებული სახელი"], verdict: "EDIT", unknown: false, reason: "" };
        fields.description.unknown = true;
        fields.links = { value: [], verdict: "UNNEEDED", unknown: false, reason: "" };
        const response = {
          fields,
          answers: row.card.questions.map(() => ({ state: "UNKNOWN" as const, text: "", source: "" })),
          assortment: "ACTIVE" as const
        };
        await savePilot(db, reviewer, uuid(), { productId: review, revision: 0, submit: false, response });
        expect(await readCatalogEditorial(tx, sku.id)).toMatchObject({
          editorial_state: "IN_REVIEW",
          approved_fields: {}
        });
        const key = uuid(),
          request = { productId: review, revision: 1, submit: true, response };
        const closed = await savePilot(db, reviewer, key, request);
        expect((await savePilot(db, reviewer, key, request)).body).toEqual(closed.body);
        await syncCatalogSubmission(tx, closed.body.id);
        const item = await readCatalogEditorial(tx, sku.id);
        expect(item).toMatchObject({
          editorial_state: "NEEDS_UPDATE",
          approved_fields: { name: fields.name.value, links: [] },
          revision: 2
        });
        expect(item?.approved_fields.description).toBeUndefined();
        expect(
          (
            await tx.execute(sql`SELECT v.display_name,v.full_description FROM sku_content_versions v
      JOIN catalog_v1_text_transfers t ON t.version_id=v.id WHERE t.entry_id=${closed.body.id}`)
          ).rows
        ).toEqual([{ display_name: fields.name.value[0], full_description: "" }]);
        expect(
          (await tx.execute(sql`SELECT * FROM sku_content_approvals WHERE sku_id=${sku.id}`)).rows
        ).toHaveLength(0);
        // ADR-022: a later round's submission becomes the editorial authority; the earlier one stays as history.
        const later = { ...response, fields: { ...fields, name: { ...fields.name, value: ["მეორედ გადახედილი სახელი"] } } };
        const laterId = uuid();
        await tx.execute(sql`INSERT INTO catalog_feedback_entries(id,product_id,actor_id,revision,round_no,submitted,response,card)
          VALUES (${laterId},${review},${actor},3,2,true,${JSON.stringify(later)}::jsonb,'{}')`);
        expect(await readCatalogEditorial(tx, sku.id)).toMatchObject({
          revision: 3, approved_fields: { name: ["მეორედ გადახედილი სახელი"] }
        });
        // ADR-025: transfers amend exactly one submission, in order; another entry's transfers do not apply.
        await tx.execute(sql`RESET ROLE`);
        await tx.execute(sql`INSERT INTO catalog_feedback_line_transfers(id,entry_id,seq,field,match,line,position,kind,note) VALUES
          (${uuid()},${laterId},1,'facts','ზეთი','ზეთი: 10W-40 — 1 ლ','end','ANSWER','test'),
          (${uuid()},${laterId},2,'facts','ბრენდი','ბრენდი: RATO','start','ANSWER','test'),
          (${uuid()},${laterId},3,'facts','მოდელი',NULL,'end','CORRECTION','test'),
          (${uuid()},${laterId},4,'facts','ზეთი','ზეთი: 10W-40 — 1 ლ','end','ANSWER','test'),
          (${uuid()},${laterId},5,'kit',NULL,'შლანგი','end','ANSWER','test'),
          (${uuid()},${closed.body.id},1,'facts',NULL,'არ უნდა გამოჩნდეს','end','ANSWER','test'),
          (${uuid()},${laterId},6,'name','მეორედ გადახედილი სახელი','კულტივატორი X','end','CORRECTION','test'),
          (${uuid()},${laterId},7,'description','სხვა ტექსტი','აღწერა წყაროს ნაცვლად','end','CORRECTION','test')`);
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        const label = (l: string) => l.split(":")[0]!.trim(), base = fields.facts.value;
        const withBrand = base.some(l => label(l) === "ბრენდი") ? base.map(l => label(l) === "ბრენდი" ? "ბრენდი: RATO" : l) : ["ბრენდი: RATO", ...base];
        const amended = await readCatalogEditorial(tx, sku.id);
        expect(amended?.approved_fields.facts).toEqual([...withBrand.filter(l => label(l) !== "მოდელი"), "ზეთი: 10W-40 — 1 ლ"]);
        expect(amended?.approved_fields.kit).toEqual([...fields.kit.value, "შლანგი"]);
        // A name or description is replaced whole, and only while it still equals the expected value.
        expect(amended?.approved_fields.name).toEqual(["კულტივატორი X"]);
        // A field the submission left to the source gets the decided value.
        expect(amended?.approved_fields.description).toEqual(["აღწერა წყაროს ნაცვლად"]);
        // Migration 0091 relies on both rules below.
        await tx.execute(sql`RESET ROLE`);
        await tx.execute(sql`INSERT INTO catalog_feedback_line_transfers(id,entry_id,seq,field,match,line,position,kind,note) VALUES
          (${uuid()},${laterId},8,'facts','ზეთი',NULL,'end','CORRECTION','test')`);
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        const applied = await tx.execute<{ absent: Record<string, unknown>; changed: Record<string, unknown> }>(sql`
          SELECT catalog_apply_line_transfers('{}'::jsonb, ${laterId}::uuid) AS absent,
                 catalog_apply_line_transfers('{"name":["რეცენზენტის ახალი სახელი"]}'::jsonb, ${laterId}::uuid) AS changed`);
        expect(applied.rows[0]?.absent.name).toEqual(["კულტივატორი X"]);
        // A value the reviewer has changed since is left alone.
        expect(applied.rows[0]?.changed.name).toEqual(["რეცენზენტის ახალი სახელი"]);
        throw rollback;
      })
    ).rejects.toBe(rollback);
  } finally {
    await connection.close();
  }
});
