import { sql } from "drizzle-orm";
import type { AppDatabase } from "@khidi/db";
import { withDomainTransaction } from "@khidi/domain";

// Apply the operator's 5 December confirmations only to the saved revisions
// they reviewed. A newer decision is reported for inspection and kept intact.
const corrections = [
  { code: "KH-000037", external: "at-8806", axle: "მსხვილი" },
  { code: "KH-000038", external: "at-7763", axle: null },
] as const;

export function applyReviewedWheels(db: AppDatabase) {
  return withDomainTransaction(db, { principalType: "SYSTEM_WORKFLOW", principalId: "fitment-wheel-review-2026-12-05" }, async ctx => {
    await ctx.tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('fitment-review',0))`);
    const saved: string[] = [], alreadyApplied: string[] = [], needsReview: string[] = [];
    for (const { code, external, axle } of corrections) {
      const row = (await ctx.tx.execute<{
        sku_id: string; version: number; state: string; engine: string | null; axle: string | null;
        tire: string | null; front_tire: string | null; rear_tire: string | null; wheel_type: string | null;
        review_note: string | null;
      }>(sql`SELECT r.* FROM fitment_reviews r
        JOIN catalog_v1_items i ON i.sku_id=r.sku_id JOIN skus s ON s.id=r.sku_id
        WHERE s.internal_sku=${code} AND i.external_id=${external} AND r.kind='model'
          AND s.lifecycle_state <> 'ARCHIVED' FOR UPDATE OF r`)).rows[0];
      if (row?.state === "confirmed" && row.engine === "195F" && row.front_tire === "4.00-10" &&
          row.rear_tire === "5.00-12" && row.tire === null && row.axle === null) {
        alreadyApplied.push(code);
        continue;
      }
      if (!row || row.version !== 1 || row.state !== "deferred" || row.engine !== "195F" ||
          row.tire !== "4.00-10" || row.axle !== axle || row.front_tire || row.rear_tire || row.review_note) {
        needsReview.push(code);
        continue;
      }
      await ctx.tx.execute(sql`UPDATE fitment_reviews SET state='confirmed', tire=NULL, axle=NULL,
        front_tire='4.00-10', rear_tire='5.00-12', version=version+1, reviewed_at=clock_timestamp()
        WHERE sku_id=${row.sku_id}`);
      await ctx.recordAudit({ action: "FITMENT_REVIEWED", entityType: "sku", entityId: row.sku_id,
        before: { state: row.state, version: row.version, engine: row.engine, tire: row.tire, axle: row.axle },
        after: { state: "confirmed", version: row.version + 1, engine: row.engine, tire: null, axle: null,
          frontTire: "4.00-10", rearTire: "5.00-12", targets: [] },
        reason: "წინა და უკანა საბურავების ზომები დაზუსტდა 05.12.2026-ის განხილვისას." });
      await ctx.emitOutboxEvent({ eventType: "PRODUCT_UPDATED", aggregateType: "sku", aggregateId: row.sku_id,
        payload: {}, consumers: ["publishing"] });
      saved.push(code);
    }
    // Keep prior decisions and their applicability intact while moving the
    // legacy wheel description out of the tire dimension on these two models.
    const iron = await ctx.tx.execute<{ sku_id: string; code: string; version: number }>(sql`
      UPDATE fitment_reviews r SET tire=NULL, wheel_type='რკინის ბორბლები',
        version=r.version+1, reviewed_at=clock_timestamp()
      FROM skus s JOIN catalog_v1_items i ON i.sku_id=s.id
      WHERE r.sku_id=s.id AND r.kind='model' AND r.state='confirmed' AND r.tire='რკინის ბორბლები'
        AND r.wheel_type IS NULL AND r.front_tire IS NULL AND r.rear_tire IS NULL
        AND (s.internal_sku,i.external_id) IN (('KH-000033','at-7829'),('KH-000009','at-8416'))
      RETURNING r.sku_id,s.internal_sku AS code,r.version`);
    for (const r of iron.rows) {
      await ctx.recordAudit({ action: "FITMENT_REVIEWED", entityType: "sku", entityId: r.sku_id,
        before: { tire: "რკინის ბორბლები", version: r.version - 1 },
        after: { wheelType: "რკინის ბორბლები", tire: null, state: "confirmed", version: r.version },
        reason: "რკინის ბორბლები ბორბლის ტიპის ველში გადავიდა." });
      await ctx.emitOutboxEvent({ eventType: "PRODUCT_UPDATED", aggregateType: "sku", aggregateId: r.sku_id,
        payload: {}, consumers: ["publishing"] });
      saved.push(r.code);
    }
    return { saved, alreadyApplied, needsReview };
  });
}
