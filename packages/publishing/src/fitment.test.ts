import { expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { connectMigratorDatabase, type AppDatabase } from "@khidi/db";
import { createSkuDraft } from "@khidi/products";
import { createUuidV7 as uuid } from "@khidi/shared";
import { fitmentQueue, saveFitment } from "../../catalog-review/src/fitment.ts";
import { emptyFacts, type FitDecision } from "../../catalog-review/src/fitment-fields.ts";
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
        for (const [sku, wp, type] of [
          [machine.id, 9521, "MOTOBLOCK"],
          [tire.id, 7378, "TIRE"],
        ] as const) {
          const baseline = {
            id: "at-" + wp,
            product_type: type,
            visible: true,
            name: type,
            brand: "agri",
            model: "170B",
          };
          await tx.execute(
            sql`INSERT INTO catalog_v1_items VALUES (${baseline.id},${wp},${sku},${source},${JSON.stringify(baseline)}::jsonb)`,
          );
        }
        await tx.execute(sql`SET LOCAL ROLE hub_app`);
        const db = tx as unknown as AppDatabase;
        const reviewer = { ...admin, role: "CATALOG_REVIEWER" as const };
        expect(await fitmentQueue(tx, reviewer)).toEqual([]);
        const queue = await fitmentQueue(tx, admin);
        const m = queue.find((r) => r.sku === machine.id)!,
          p = queue.find((r) => r.sku === tire.id)!;
        expect(m).toMatchObject({ group: "auto", state: "pending", facts: { engine: "170F", targets: [] } });
        expect(queue.find((r) => r.sku === native.id)).toMatchObject({ kind: "part", state: "pending" });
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
        await saveFitment(db, admin, uuid(), [{ ...b, version: 1, state: "deferred", facts: emptyFacts() }]);
        expect((await project()).products[1]).toEqual(feed[1]);
        expect((await fitmentQueue(tx, admin)).find((r) => r.sku === p.sku)?.state).toBe("deferred");
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  } finally {
    await connection.close();
  }
});
