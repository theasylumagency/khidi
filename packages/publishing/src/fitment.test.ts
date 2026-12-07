import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { connectMigratorDatabase, type AppDatabase } from "@khidi/db";
import { createSkuDraft } from "@khidi/products";
import { createUuidV7 as uuid } from "@khidi/shared";
import { fitmentQueue, saveFitment } from "../../catalog-review/src/fitment.ts";
import { emptyFacts, type FitDecision } from "../../catalog-review/src/fitment-fields.ts";
import { applyReviewedWheels } from "../../catalog-review/src/apply-reviewed-wheels.ts";
import { reviewedFitment } from "./fitment.ts";

it("reviews mapped and new SKUs, isolates suggestions, and atomically publishes only scoped decisions", async () => {
  const connection = connectMigratorDatabase(),
    rollback = new Error("rollback fitment fixture");
  try {
    await expect(
      connection.db.transaction(async (tx) => {
        const actor = uuid(),
          batch = uuid(),
          source = uuid();
        await tx.execute(
          sql`INSERT INTO users(id,full_name,email,role) VALUES (${actor},'Reviewer',${actor + "@example.test"},'ADMIN')`,
        );
        const admin: Parameters<typeof fitmentQueue>[1] = {
          userId: actor,
          role: "ADMIN",
          email: null,
          fullName: "Reviewer",
          locale: "ka",
          entityIds: [],
          permissions: [],
          authMethod: "OFFICE_PASSWORD_TOTP",
          deviceId: null,
        };
        await tx.execute(
          sql`INSERT INTO catalog_review_batches(id,source_sha256,sources) VALUES(${batch},${"b".repeat(64)},'{}')`,
        );
        await tx.execute(
          sql`INSERT INTO catalog_v1_source(id,digest,batch_id,metadata) VALUES(${source},${"f".repeat(64)},${batch},'{}')`,
        );
        const machine = await createSkuDraft(tx, { userId: actor }, { brand: "AGRI", modelCode: "170B" });
        const tire = await createSkuDraft(tx, { userId: actor }, {});
        const native = await createSkuDraft(tx, { userId: actor }, {});
        await tx.execute(
          sql`UPDATE skus SET product_type_id=(SELECT id FROM product_types WHERE key='SPARE_PART') WHERE id=${native.id}`,
        );
        const pump = await createSkuDraft(tx, { userId: actor }, { brand: "Fixtop", modelCode: "FT51934" });
        const sprayer = await createSkuDraft(tx, { userId: actor }, { brand: "Pandora", modelCode: "CF-EU" });
        const tractor = await createSkuDraft(tx, { userId: actor }, { brand: "Hiromiki", modelCode: "BD195E" });
        const generator = await createSkuDraft(tx, { userId: actor }, { brand: "AMUR", modelCode: "YH6800EH" });
        for (const [sku, wp, type] of [
          [machine.id, 9521, "MOTOBLOCK"],
          [tractor.id, 7763, "MOTOBLOCK"],
          [tire.id, 7378, "TIRE"],
          [pump.id, 8132, "WATER_PUMP"],
          [sprayer.id, 7290, "SPRAYER"],
          [generator.id, 8559, "GENERATOR"],
        ] as const) {
          const baseline = {
            id: "at-" + wp,
            product_type: type,
            visible: true,
            attributes: type === "SPRAYER" ? { drive: "ელექტრო-მექანიკური" } : {},
            specs: type === "WATER_PUMP" ? [{ key: "voltage_v", value: "220V" }, { key: "frequency_hz", value: "50Hz" }] : [],
            name: type,
            brand: "agri",
            model: "170B",
          };
          await tx.execute(
            sql`INSERT INTO catalog_v1_items VALUES (${baseline.id},${wp},${sku},${source},${JSON.stringify(baseline)}::jsonb)`,
          );
        }
        // Legacy partial decisions may contain measurements from the old universal form.
        await tx.execute(sql`INSERT INTO fitment_reviews(sku_id,kind,state,engine,tire,version)
          VALUES (${generator.id},'model','partial','188F','4.00-8',1)`);
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        const db = tx as unknown as AppDatabase;
        const reviewer = { ...admin, role: "CATALOG_REVIEWER" as const };
        expect(await fitmentQueue(tx, reviewer)).toEqual([]);
        const queue = await fitmentQueue(tx, admin);
        const m = queue.find((r) => r.sku === machine.id)!,
          p = queue.find((r) => r.sku === tire.id)!;
        expect(m).toMatchObject({ group: "auto", state: "pending", facts: { engine: "170F", targets: [] } });
        expect(queue.find((r) => r.sku === native.id)).toMatchObject({ kind: "part", state: "pending" });
        const pumpCard = queue.find(r => r.sku === pump.id)!;
        expect(queue.find(r => r.sku === sprayer.id)).toMatchObject({ fields: [], group: "unneeded", note: "" });
        const generatorCard = queue.find(r => r.sku === generator.id)!;
        expect(generatorCard).toMatchObject({ fields: ["engine"], state: "partial", facts: { engine: "188F", tire: null } });
        expect(pumpCard).toMatchObject({ fields: [], group: "unneeded", note: "" });
        const finish = { sku: generator.id, version: 1, state: "confirmed", facts: generatorCard.facts } as const;
        await expect(saveFitment(db, admin, uuid(), [{ ...finish, facts: { ...finish.facts, tire: "4.00-8" } }]))
          .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await saveFitment(db, admin, uuid(), [finish, { sku: pump.id, version: 0, state: "unneeded", facts: emptyFacts() }]);
        expect((await fitmentQueue(tx, admin)).find(r => r.sku === generator.id)).toMatchObject({ state: "confirmed", version: 2 });
        // A model with no scalar parameters remains eligible for a direct part link.
        await saveFitment(db, admin, uuid(), [{ sku: native.id, version: 0, state: "confirmed", facts: { ...emptyFacts(), targets: [pump.id] } }]);
        const pumpPair = await reviewedFitment(tx, [pumpCard, queue.find(r => r.sku === native.id)!]
          .map(r => ({ id: r.external, product_type: r.type, relations: [] })), "2020-01-01T00:00:00Z");
        expect(pumpPair.products[1]?.relations).toMatchObject([{ type: "fits", product_id: pumpCard.external }]);
        const feed = [m, p].map((r) => ({ id: r.external, product_type: r.type, relations: [] }));
        const project = (selected = feed) => reviewedFitment(tx, selected, "2020-01-01T00:00:00Z");
        expect((await project()).products).toEqual(feed);
        const a: FitDecision = {
          sku: m.sku,
          version: 0,
          state: "partial",
          facts: { ...emptyFacts(), tire: "4.00-8" },
        };
        const b: FitDecision = {
          sku: p.sku,
          version: 0,
          state: "confirmed",
          facts: { ...p.facts, targets: [m.sku] },
        };
        await expect(saveFitment(db, reviewer, uuid(), [a])).rejects.toMatchObject({ code: "NOT_FOUND" });
        await expect(saveFitment(db, admin, uuid(), [a, { ...b, version: 1 }])).rejects.toMatchObject({
          code: "CONFLICT",
        });
        expect((await project()).products).toEqual(feed);
        const key = uuid();
        await saveFitment(db, admin, key, [a, b]);
        expect((await saveFitment(db, admin, key, [a, b])).replayed).toBe(true);
        const result = await project();
        expect(result.products[0]).toMatchObject({ reviewed_fitment: { engine: null, tire: "4.00-8" } });
        expect(result.products[1]?.relations).toMatchObject([{ type: "fits", product_id: m.external }]);
        expect((await project([feed[1]!])).products[0]?.relations).toEqual([]);
        await expect(saveFitment(db, admin, uuid(), [a])).rejects.toMatchObject({ code: "CONFLICT" });
        await saveFitment(db, admin, uuid(), [{ ...b, version: 1, state: "deferred", facts: b.facts }]);
        expect((await project()).products[1]).toEqual(feed[1]);
        expect((await fitmentQueue(tx, admin)).find((r) => r.sku === p.sku)?.state).toBe("deferred");
        const tractorRow = queue.find(r => r.sku === tractor.id)!;
        expect(tractorRow.fields).toEqual(["engine", "frontTire", "rearTire"]);
        const start = { sku: tractor.id, version: 0, state: "partial" as const, reviewNote: "check the rear marking",
          facts: { ...emptyFacts(), engine: "195F", frontTire: "4.00-10" } };
        await expect(saveFitment(db, admin, uuid(), [{ ...start, state: "confirmed" }]))
          .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        await saveFitment(db, admin, uuid(), [start]);
        expect((await fitmentQueue(tx, admin)).find(r => r.sku === tractor.id)?.reviewNote).toBe(start.reviewNote);
        const tractorFeed = [tractorRow, p].map(r => ({ id: r.external, product_type: r.type, relations: [],
          specs: [{ key: "wheel_size", label: "საბურავის ზომა", value: "4.00-10" }] }));
        const preview = await reviewedFitment(tx, tractorFeed, "2020-01-01T00:00:00Z");
        expect(JSON.stringify(preview)).not.toContain(start.reviewNote);
        await saveFitment(db, admin, uuid(), [
          { ...start, state: "confirmed", version: 1, facts: { ...start.facts, rearTire: "5.00-12" } },
          { ...b, version: 2, facts: { ...emptyFacts(), tire: "5.00-12" } },
        ]);
        const updated = await reviewedFitment(tx, tractorFeed, "2020-01-01T00:00:00Z");
        expect(updated.products[0]).toMatchObject({
          reviewed_fitment: { front_tire: "4.00-10", rear_tire: "5.00-12", tire: null, axle: null },
          relations: [{ type: "same_size", product_id: p.external, reason: "უკანა საბურავის ზომა · 5.00-12" }],
          specs: [{ key: "front_tire_size", value: "4.00-10" }, { key: "rear_tire_size", value: "5.00-12" }],
        });
        expect((await fitmentQueue(tx, admin)).find(r => r.sku === tractor.id)?.reviewNote).toBe("");
        // Other suites share this database and may already have allocated the reviewed code.
        // The outer fixture transaction rolls both renames back.
        await tx.execute(sql`UPDATE skus SET internal_sku='fitment-fixture-' || id::text
          WHERE internal_sku='KH-000038' AND id<>${tractor.id}`);
        await tx.execute(sql`UPDATE skus SET internal_sku='KH-000038' WHERE id=${tractor.id}`);
        await tx.execute(sql`UPDATE fitment_reviews SET state='deferred', version=1,
          front_tire=NULL, rear_tire=NULL, tire='4.00-10' WHERE sku_id=${tractor.id}`);
        expect(await applyReviewedWheels(db)).toMatchObject({ saved: ["KH-000038"], needsReview: ["KH-000037"] });
        expect(await applyReviewedWheels(db)).toMatchObject({ saved: [], alreadyApplied: ["KH-000038"] });
        await tx.execute(sql`UPDATE fitment_reviews SET state='deferred', version=3 WHERE sku_id=${tractor.id}`);
        expect((await applyReviewedWheels(db)).needsReview).toContain("KH-000038");
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  } finally {
    await connection.close();
  }
});
