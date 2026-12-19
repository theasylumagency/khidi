import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { getDb, users } from "@khidi/db";
import { createUuidV7 } from "@khidi/shared";
import { readDeliveryTariff } from "./delivery-tariff.ts";
import { readZoneDraft, saveZoneDraft } from "./zone-drafts.ts";
import { catalogVersion, destinations } from "./zone-plan.ts";

async function fixture() {
  const db = getDb();
  const user = await db.query.users.findFirst({ where: (t, { and, eq }) => and(eq(t.role, "ADMIN"), eq(t.active, true)) });
  const admin = { type: "USER" as const, userId: user!.id };
  const draft = await readZoneDraft(db, admin);
  return { db, admin, draft, id: destinations[0]!.id };
}

it("versions private drafts with exactly one audit and outbox event, without publishing fees", async () => {
  const { db, admin, draft, id } = await fixture();
  const live = await readDeliveryTariff(db);
  if (!draft.revision) expect(draft).toEqual({
    revision: 0, catalogVersion, fees: { near: 1500, standard: 1500, difficult: 1500 }, overrides: {}
  });
  const key = createUuidV7();
  const edit = { ...draft, fees: { near: 0, standard: 999, difficult: 2001 }, overrides: { [id]: "standard" } };
  const saved = await saveZoneDraft(db, admin, key, edit);
  expect(saved.body).toEqual({ ...edit, revision: draft.revision + 1 });
  expect((await saveZoneDraft(db, admin, key, edit)).body).toEqual(saved.body);
  await expect(saveZoneDraft(db, admin, key, { ...edit, overrides: {} })).rejects.toMatchObject({code:"IDEMPOTENCY_CONFLICT"});
  await expect(saveZoneDraft(db, admin, createUuidV7(), edit)).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await readZoneDraft(db, admin)).toEqual(saved.body);
  const records = await db.execute(sql`
    select a.before_json as previous, a.after_json as saved, e.payload_json as event
    from delivery_zone_drafts d
    join audit_logs a on a.entity_id = d.id::text and a.actor_user_id = d.created_by
    join outbox_events e on e.aggregate_id = d.id and e.correlation_id = a.correlation_id
    where d.revision = ${saved.body.revision} and a.action = 'DELIVERY_ZONE_DRAFT_SAVED'
      and e.event_type = 'DELIVERY_ZONE_DRAFT_SAVED'`);
  expect(records.rows).toEqual([{ previous: draft, saved: saved.body, event: { revision: saved.body.revision, catalogVersion } }]);
  const contenders = await Promise.allSettled([100, 200].map(near =>
    saveZoneDraft(db, admin, createUuidV7(), { ...saved.body, fees: { ...edit.fees, near } })));
  expect(contenders.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(contenders.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "CONFLICT" } });
  expect((await readZoneDraft(db, admin)).revision).toBe(saved.body.revision + 1);
  expect(await readDeliveryTariff(db)).toEqual(live);
});

it("requires an active administrator, known destination IDs, valid fees and a current catalog", async () => {
  const { db, admin, draft, id } = await fixture();
  const staff = { type: "USER" as const, userId: createUuidV7() };
  await db.insert(users).values({ id: staff.userId, role: "ORDER_MANAGER", fullName: "Zone fixture" });
  await expect(readZoneDraft(db, staff)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(saveZoneDraft(db, staff, createUuidV7(), draft)).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(saveZoneDraft(db, admin, createUuidV7(), { ...draft, catalogVersion: "obsolete" }))
    .rejects.toMatchObject({ code: "CONFLICT" });
  for (const patch of [
    { overrides: { "unknown-place": "near" } }, { overrides: { [id]: "unknown" } },
    { fees: { ...draft.fees, near: -1 } }, { fees: { ...draft.fees, standard: 12.5 } },
    { fees: { ...draft.fees, difficult: 2_147_483_648 } }, { publish: true }
  ]) {
    await expect(saveZoneDraft(db, admin, createUuidV7(), { ...draft, ...patch }))
      .rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  }
  expect(await readZoneDraft(db, admin)).toEqual(draft);
});

it("carries forward only still-known IDs after catalog changes and preserves historical rows", async () => {
  const { db, admin, draft, id } = await fixture();
  const previous = { [id]: "difficult", "retired-place": "near" };
  const rowId = createUuidV7();
  await db.execute(sql`insert into delivery_zone_drafts
    (id, revision, catalog_version, near_minor, standard_minor, difficult_minor, overrides, created_by)
    values (${rowId}, ${draft.revision + 1}, 'older-catalog', 501, 702, 903, ${JSON.stringify(previous)}::jsonb, ${admin.userId})`);
  const reloaded = await readZoneDraft(db, admin);
  expect(reloaded).toEqual({ revision: draft.revision + 1, catalogVersion,
    fees: { near: 501, standard: 702, difficult: 903 }, overrides: { [id]: "difficult" } });
  await saveZoneDraft(db, admin, createUuidV7(), { ...draft, revision: reloaded.revision });
  const original = await db.execute(sql`select overrides from delivery_zone_drafts where id = ${rowId}`);
  expect(original.rows[0]?.overrides).toEqual(previous);
});
