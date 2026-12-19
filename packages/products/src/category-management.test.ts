import { and, eq, inArray, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { auditLogs, categories, getDb, outboxEvents, skus, users, type DbExecutor } from "@khidi/db";
import { AppError, createUuidV7 } from "@khidi/shared";
import { createSkuDraft, listCategories, readCategoryWorkspace, saveCategoryChange } from "./index.ts";
import { applyReferenceCatalog } from "./reference-data.ts";

async function isolated(test: (tx: DbExecutor, actor: { userId: string }) => Promise<void>) {
  const rollback = new Error("rollback category workspace fixture");
  await expect(getDb().transaction(async tx => {
    const [admin] = await tx.select().from(users).where(and(eq(users.role, "ADMIN"), eq(users.active, true)));
    await test(tx, { userId: admin!.id });
    throw rollback;
  })).rejects.toBe(rollback);
}

function editor(tx: DbExecutor, actor: { userId: string }) {
  const load = () => readCategoryWorkspace(tx, actor);
  const save = async (change: Record<string, unknown>) => saveCategoryChange(tx, actor, createUuidV7(),
    { revision: (await load()).revision, ...change });
  const create = async (nameKa: string, parentId: string | null = null) =>
    (await save({ action: "create", nameKa, parentId, sortOrder: 100 })).body.categoryId;
  return { load, save, create };
}

it("rejects unprivileged, unverified, malformed and confidential changes and protects internal categories", async () => {
  await isolated(async (tx, actor) => {
    const { load, save, create } = editor(tx, actor);
    const [staff] = await tx.select().from(users).where(eq(users.role, "OPERATOR"));
    const [internal] = await tx.select().from(categories).where(eq(categories.isUnclassified, true));
    const before = await load();
    const payload = { revision: before.revision, action: "create", parentId: null, nameKa: "სათბურები", sortOrder: 2 };
    await expect(readCategoryWorkspace(tx, { userId: staff!.id })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveCategoryChange(tx, { userId: staff!.id }, createUuidV7(), payload))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(saveCategoryChange(tx, actor, createUuidV7(), payload,
      async () => { throw new AppError("RECENT_AUTH_REQUIRED", "Expired."); }))
      .rejects.toMatchObject({ code: "RECENT_AUTH_REQUIRED" });
    await expect(create("KH-000001")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(create("   ")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(create("სათბურები", internal!.id)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(save({ action: "archive", id: internal!.id })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(save({ action: "archive", id: before.categories.find(c => c.defaultTypeCount)!.id }))
      .rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(await load()).toEqual(before);
  });
});

it("keeps stable keys, detects a stale tab and replay, enforces sibling uniqueness, hierarchy and reversible archive", async () => {
  await isolated(async (tx, actor) => {
    const { load, save, create } = editor(tx, actor);
    const key = createUuidV7();
    const payload = { revision: (await load()).revision, action: "create", parentId: null, nameKa: "სათბურები", sortOrder: 100 };
    const first = await saveCategoryChange(tx, actor, key, payload);
    const id = first.body.categoryId;
    const slug = (await load()).categories.find(c => c.id === id)!.key;
    expect((await saveCategoryChange(tx, actor, key, payload))).toMatchObject({ replayed: true, body: first.body });
    await expect(saveCategoryChange(tx, actor, key, { ...payload, sortOrder: 4 }))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(saveCategoryChange(tx, actor, createUuidV7(), payload)).rejects.toMatchObject({
      code: "CONFLICT", details: { blockedReason: "stale" } });
    await expect(create(" სათბურები ")).rejects.toMatchObject({ code: "CONFLICT", details: { blockedReason: "duplicate" } });
    const child = await create("გათბობა", id);
    const peer = await create("ვენტილაცია", id);
    const group = async () => (await load()).categories.filter(c => c.parentId === id && !c.archived).map(c => c.id);
    const siblings = await group();
    await save({ action: "reorder", id: siblings[1], direction: "up" });
    expect(await group()).toEqual([siblings[1], siblings[0]]);
    await expect(save({ action: "archive", id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const edit = { action: "edit", id, nameKa: "სათბურის მოწყობა", sortOrder: 33 };
    await expect(save({ ...edit, parentId: child })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await save({ ...edit, parentId: null });
    expect((await load()).categories.find(c => c.id === id)).toMatchObject({ key: slug, nameKa: edit.nameKa });
    for (const component of [child, peer, id]) await save({ action: "archive", id: component });
    await expect(save({ action: "restore", id: child })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect((await listCategories(tx)).some(c => c.id === id)).toBe(false);
    await save({ action: "restore", id });
    await save({ action: "restore", id: child });
    expect(await group()).toEqual([child]);
    expect((await listCategories(tx)).find(c => c.id === id)?.key).toBe(slug);
  });
});

it("blocks moves of deep subtrees, protects active references in SQL and retains edited seeds after reference updates", async () => {
  await isolated(async (tx, actor) => {
    const { load, save, create } = editor(tx, actor);
    const root = (await load()).categories.find(c => c.key === "GARDEN_FORESTRY")!;
    const change = { action: "edit", nameKa: "ტყის მოვლა", nameEn: "Forestry", sortOrder: 5, id: root.id, parentId: null };
    await save(change);
    expect((await applyReferenceCatalog(tx)).changes.some(row => row.key === root.key)).toBe(false);
    const child = await create("ხერხები", root.id);
    const third = await create("ხელის", child);
    const fourth = await create("მოწყობილობა", third);
    const last = await create("საცდელი", fourth);
    await expect(create("მეექვსე", last)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(save({ ...change, parentId: await create("მთავარი") })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(tx.transaction(sub => sub.execute(sql`UPDATE categories SET parent_id=${child} WHERE id=${root.id}`)))
      .rejects.toBeDefined();
    await save({ action: "archive", id: last });
    await expect(createSkuDraft(tx, actor, { categoryId: last })).rejects.toBeDefined();
  });
});

it("moves exactly the selected SKUs atomically without touching their type, identity, slug or lifecycle", async () => {
  await isolated(async (tx, actor) => {
    const { load, save, create } = editor(tx, actor);
    const id = await create("შერჩეული ინვენტარი");
    const [sample] = await tx.select().from(skus).where(eq(skus.lifecycleState, "READY")).limit(1);
    const draft = await createSkuDraft(tx, actor, {});
    const ids = [sample!.id, draft.id];
    const items = () => tx.select().from(skus).where(inArray(skus.id, ids)).orderBy(skus.id);
    const before = await items();
    await expect(save({ action: "assign", id, skuIds: [...ids, createUuidV7()] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(save({ action: "assign", id, skuIds: [...ids, draft.id] })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await items()).toEqual(before);
    const payload = { action: "assign", id, skuIds: ids };
    expect((await save(payload)).body.changed).toBe(2);
    expect((await save(payload)).body.changed).toBe(0);
    expect(await items()).toEqual(before.map(s => ({
      ...s, categoryId: id, categoryAssignedAt: expect.any(Date), updatedAt: expect.any(Date)
    })));
    await expect(save({ action: "archive", id })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    const events = await tx.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, id));
    const moves = events.filter(e => e.payloadJson.action === "assign");
    expect(moves).toHaveLength(1);
    const audits = await tx.select().from(auditLogs).where(and(eq(auditLogs.correlationId, moves[0]!.correlationId),
      eq(auditLogs.action, "SKU_CATEGORY_CHANGED")));
    expect(audits.map(a => a.entityId).sort()).toEqual([...ids].sort());
    expect(audits.every(a => a.afterJson?.categoryId === id)).toBe(true);
  });
});
