import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DbExecutor } from "@khidi/db";
import { parseInput } from "@khidi/reservations";
import { workflowCommand } from "@khidi/reservations/internal";
import { AppError, createUuidV7 } from "@khidi/shared";
import { boundedRecord } from "@khidi/shared/input-limits";
import { assertFulfillmentOfficeAccess } from "./office.ts";
import { catalogVersion, destinations, unpackOverrides, zones, type ZoneDraft } from "./zone-plan.ts";

type Staff = { type: "USER"; userId: string };
const destinationIds = new Set<string>(destinations.map(row => row.id));
const minor = z.number().int().nonnegative().max(2_147_483_647);
const zone = z.enum(zones);
const snapshot = z.object({
  revision: z.number().int().nonnegative().max(2_147_483_647),
  catalogVersion: z.string().min(1).max(128),
  fees: z.object({ near: minor, standard: minor, difficult: minor }).strict(),
  overrides: z.record(z.string(), zone)
}).strict();
const edit = snapshot.extend({
  overrides: z.union([
    z.string().length(destinations.length).regex(/^[0-3]+$/).transform(unpackOverrides),
    boundedRecord(z.string().refine(id => destinationIds.has(id)), zone, destinationIds.size)
  ])
});

async function assertAdmin(db: DbExecutor, staff: Staff) {
  if ((await assertFulfillmentOfficeAccess(db, staff)).role !== "ADMIN") {
    throw new AppError("FORBIDDEN", "Administrator required.");
  }
}

export async function latestDraft(db: DbExecutor): Promise<ZoneDraft> {
  const result = await db.execute(sql`
    select revision, catalog_version as "catalogVersion", overrides,
      jsonb_build_object('near',near_minor,'standard',standard_minor,'difficult',difficult_minor) as fees
    from delivery_zone_drafts order by revision desc limit 1`);
  if (!result.rows[0]) return {
    revision: 0, catalogVersion,
    fees: { near: 1500, standard: 1500, difficult: 1500 }, overrides: {}
  };
  return snapshot.parse(result.rows[0]);
}

export async function readZoneDraft(db: DbExecutor, staff: Staff): Promise<ZoneDraft> {
  await assertAdmin(db, staff);
  const saved = await latestDraft(db);
  // A new catalog can rename or retire destinations. Reuse only stable IDs.
  const overrides = Object.fromEntries(Object.entries(saved.overrides).filter(([id]) => destinationIds.has(id)));
  return { ...saved, catalogVersion, overrides };
}

export async function saveZoneDraft(db: DbExecutor, staff: Staff, key: string, raw: unknown) {
  // Check the role before reading even a replayed receipt, then again in the write transaction.
  await assertAdmin(db, staff);
  const input = parseInput(edit, raw);
  if (input.catalogVersion !== catalogVersion) throw new AppError("CONFLICT", "Destination catalog changed.");
  return workflowCommand(db, staff, "delivery-zone-draft", key, input, async ctx => {
    await assertAdmin(ctx.tx, staff);
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext('delivery-zone-draft'))`);
    const before = await latestDraft(ctx.tx);
    if (input.revision !== before.revision) throw new AppError("CONFLICT", "Zone draft changed.");
    const id = createUuidV7();
    const after = { ...input, revision: before.revision + 1 };
    await ctx.tx.execute(sql`
      insert into delivery_zone_drafts
        (id, revision, catalog_version, near_minor, standard_minor, difficult_minor, overrides, created_by)
      values (${id}, ${after.revision}, ${catalogVersion}, ${after.fees.near}, ${after.fees.standard},
        ${after.fees.difficult}, ${JSON.stringify(after.overrides)}::jsonb, ${staff.userId})`);
    await ctx.recordAudit({ action: "DELIVERY_ZONE_DRAFT_SAVED", entityType: "delivery_zone_draft",
      entityId: id, before: { ...before }, after });
    await ctx.emitOutboxEvent({ eventType: "DELIVERY_ZONE_DRAFT_SAVED", aggregateType: "delivery_zone_draft",
      aggregateId: id, payload: { revision: after.revision, catalogVersion }, consumers: [] });
    return { status: 200, body: after };
  });
}
