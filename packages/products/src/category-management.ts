import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { categories, skus, users, type DbExecutor } from "@khidi/db";
import { executeIdempotent, withDomainTransaction, type DomainActor, type DomainTransactionContext } from "@khidi/domain";
import { acquireDomainLocks, IDENTITY_CATALOG_LOCK } from "@khidi/domain/locking";
import { AppError, createUuidV7, sha256Hex } from "@khidi/shared";
import { findConfidentialPhrase, getCanonicalConfidentialTerms, isPublicCanonicalText } from "./content.ts";

const id = z.string().max(36).uuid().toLowerCase();
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().trim().max(120).regex(/^[^\p{Cc}\p{Cf}<>]*$/u);
const fields = {
  nameKa: text.min(1),
  nameEn: text.optional(),
  parentId: id.nullable(),
  sortOrder: z.number().int().min(0).max(999999)
};
export const categoryChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), revision, ...fields }).strict(),
  z.object({ action: z.literal("edit"), revision, id, ...fields }).strict(),
  z.object({ action: z.literal("reorder"), revision, id, direction: z.enum(["up", "down"]) }).strict(),
  z.object({ action: z.literal("archive"), revision, id }).strict(),
  z.object({ action: z.literal("restore"), revision, id }).strict(),
  z.object({ action: z.literal("assign"), revision, id,
    skuIds: z.array(id).min(1).max(500).refine(ids => new Set(ids).size === ids.length) }).strict()
]);
export type CategoryChange = z.infer<typeof categoryChangeSchema>;

type Category = {
  id: string; key: string; parentId: string | null; nameKa: string; nameEn: string;
  archived: boolean; sortOrder: number; skuCount: number; defaultTypeCount: number; otherReferences: number;
};

async function requireAdmin(tx: DbExecutor, actor: DomainActor) {
  const [user] = actor.userId ? await tx.select({ id: users.id }).from(users)
    .where(and(eq(users.id, actor.userId), eq(users.role, "ADMIN"), eq(users.active, true))) : [];
  if (!user || actor.storefrontId || (actor.principalType && actor.principalType !== "USER")) {
    throw new AppError("FORBIDDEN", "An active administrator is required.");
  }
  return user.id;
}

async function workspace(tx: DbExecutor) {
  const { rows } = await tx.execute<Category>(sql`
    SELECT c.id, c.key, c.parent_id AS "parentId", c.name_ka AS "nameKa", c.name_en AS "nameEn",
      c.archived_at IS NOT NULL AS archived, c.sort_order AS "sortOrder",
      (SELECT count(*) FROM skus WHERE category_id=c.id AND lifecycle_state <> 'ARCHIVED')::int AS "skuCount",
      (SELECT count(*) FROM (
         SELECT key FROM product_types WHERE default_category_id=c.id
         UNION
         SELECT entry->>'id' FROM catalog_v1_source, jsonb_array_elements(metadata->'product_types') entry
         WHERE entry->>'category'=c.key
       ) defaults)::int AS "defaultTypeCount",
      ((SELECT count(*) FROM product_families WHERE category_id=c.id)
        + (SELECT count(*) FROM skus WHERE category_id=c.id AND lifecycle_state='ARCHIVED')
        + (SELECT count(*) FROM sku_slug_history WHERE redirect_category_id=c.id)
        + (SELECT count(*) FROM legacy_urls WHERE entity_type='CATEGORY' AND entity_id=c.id))::int AS "otherReferences"
    FROM catalog_categories c ORDER BY c.sort_order, c.key COLLATE "C"`);
  const products = await tx.select({
    id: skus.id, internalSku: skus.internalSku, categoryId: skus.categoryId,
    displayNameKa: skus.displayNameKa, modelCode: skus.modelCode
  }).from(skus).where(ne(skus.lifecycleState, "ARCHIVED")).orderBy(asc(skus.internalSku));
  // Do not invalidate an open editor when unrelated stock, price or description fields change.
  return { categories: rows, products, revision: sha256Hex(JSON.stringify([rows, products])) };
}

export async function readCategoryWorkspace(db: DbExecutor, actor: DomainActor) {
  return db.transaction(async tx => {
    await requireAdmin(tx, actor);
    return workspace(tx);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
export type CategoryWorkspaceData = Awaited<ReturnType<typeof readCategoryWorkspace>>;

function validatePlacement(rows: Category[], candidate: Pick<Category, "id" | "nameKa" | "parentId">) {
  const normalize = (s: string) => s.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase();
  const active = rows.filter(c => !c.archived && c.id !== candidate.id);
  if (active.some(c => c.parentId === candidate.parentId && normalize(c.nameKa) === normalize(candidate.nameKa))) {
    throw new AppError("CONFLICT", "Duplicate name in this group.", { blockedReason: "duplicate" });
  }
  // Checking the resulting paths also catches a moved subtree exceeding the limit.
  const parents = new Map(active.map(c => [c.id, c.parentId]));
  parents.set(candidate.id, candidate.parentId);
  for (const start of parents.keys()) {
    let cursor: string | null = start;
    for (let depth = 1; cursor !== null; depth++) {
      if (depth > 5 || !parents.has(cursor)) {
        throw new AppError("VALIDATION_ERROR", "Invalid parent, cycle or hierarchy depth.");
      }
      cursor = parents.get(cursor)!;
    }
  }
}

async function ensurePublicNames(tx: DbExecutor, ka: string, en: string) {
  const terms = await getCanonicalConfidentialTerms(tx);
  if ([ka, en].some(name => !isPublicCanonicalText(name) || findConfidentialPhrase(name, terms)
    || /(?:agro|აგრო)[\s._-]*(?:trade|თრეიდ)|khidi:\/\//iu.test(name))) {
    throw new AppError("VALIDATION_ERROR", "Category names must be suitable for publication.");
  }
}

async function moveProducts(ctx: DomainTransactionContext, state: CategoryWorkspaceData, target: Category, ids: string[]) {
  const selected = new Set(ids);
  const current = state.products.filter(p => selected.has(p.id));
  if (current.length !== ids.length) throw new AppError("NOT_FOUND", "Unknown or archived SKU.");
  const moving = current.filter(p => p.categoryId !== target.id);
  if (!moving.length) return 0;
  await ctx.tx.update(skus).set({
    categoryId: target.id, categoryAssignedAt: sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()`
  }).where(inArray(skus.id, moving.map(p => p.id)));
  for (const p of moving) {
    await ctx.recordAudit({ action: "SKU_CATEGORY_CHANGED", entityType: "sku", entityId: p.id,
      before: { categoryId: p.categoryId }, after: { categoryId: target.id } });
  }
  return moving.length;
}

async function reorder(ctx: DomainTransactionContext, rows: Category[], current: Category, direction: "up" | "down") {
  const siblings = rows.filter(c => !c.archived && c.parentId === current.parentId);
  const ranks = siblings.map(c => c.sortOrder);
  const index = siblings.indexOf(current);
  const other = index + (direction === "up" ? -1 : 1);
  const swap = siblings[other];
  if (!swap) throw new AppError("VALIDATION_ERROR", "No adjacent category.");
  siblings[index] = swap;
  siblings[other] = current;
  // Keep existing gaps when possible. Resolve ties only inside the affected group.
  const ties = new Set(ranks).size !== ranks.length;
  let changed = 0;
  for (const [i, row] of siblings.entries()) {
    const sortOrder = ties ? i + 1 : ranks[i]!;
    if (row.sortOrder === sortOrder) continue;
    await ctx.tx.update(categories).set({
      nameKa: row.nameKa, sortOrder, updatedAt: sql`clock_timestamp()`
    }).where(eq(categories.id, row.id));
    await ctx.recordAudit({ action: "CATEGORY_REORDERED", entityType: "category", entityId: row.id,
      before: { sortOrder: row.sortOrder }, after: { sortOrder } });
    changed++;
  }
  return changed;
}

async function applyChange(ctx: DomainTransactionContext, state: CategoryWorkspaceData, input: CategoryChange) {
  const rows = state.categories;
  const now = sql`clock_timestamp()`;
  if (input.action === "create" || input.action === "edit") {
    const current = input.action === "edit" ? rows.find(c => c.id === input.id && !c.archived) : null;
    if (input.action === "edit" && !current) throw new AppError("NOT_FOUND", "Category unavailable.");
    const categoryId = current?.id ?? createUuidV7();
    const key = current?.key ?? "CAT_" + categoryId.slice(-12).toUpperCase();
    const values = { nameKa: input.nameKa, nameEn: input.nameEn || input.nameKa,
      parentId: input.parentId, sortOrder: input.sortOrder };
    validatePlacement(rows, { id: categoryId, ...values });
    await ensurePublicNames(ctx.tx, values.nameKa, values.nameEn);
    if (current) {
      await ctx.tx.update(categories).set({ ...values, updatedAt: now }).where(eq(categories.id, categoryId));
    } else {
      await ctx.tx.insert(categories).values({ id: categoryId, key, ...values, updatedAt: now });
    }
    await ctx.recordAudit({
      action: current ? "CATEGORY_EDITED" : "CATEGORY_CREATED", entityType: "category", entityId: categoryId,
      before: current ? { nameKa: current.nameKa, nameEn: current.nameEn, parentId: current.parentId,
        sortOrder: current.sortOrder, key } : null, after: { ...values, key }
    });
    return { categoryId, changed: 1 };
  }
  const row = rows.find(c => c.id === input.id);
  if (!row || row.archived !== (input.action === "restore")) {
    throw new AppError("NOT_FOUND", "Category unavailable.");
  }
  const categoryId = row.id;
  if (input.action === "assign") {
    return { categoryId, changed: await moveProducts(ctx, state, row, input.skuIds) };
  }
  if (input.action === "reorder") {
    return { categoryId, changed: await reorder(ctx, rows, row, input.direction) };
  }
  const archive = input.action === "archive";
  if (archive) {
    if (row.skuCount || row.defaultTypeCount || row.otherReferences
      || rows.some(c => !c.archived && c.parentId === categoryId)) {
      throw new AppError("PRECONDITION_FAILED", "Category is still in use.");
    }
  } else {
    validatePlacement(rows, row);
    await ensurePublicNames(ctx.tx, row.nameKa, row.nameEn);
  }
  await ctx.tx.update(categories).set({
    nameKa: row.nameKa, sortOrder: row.sortOrder, archivedAt: archive ? now : null, updatedAt: now
  }).where(eq(categories.id, categoryId));
  await ctx.recordAudit({ action: archive ? "CATEGORY_ARCHIVED" : "CATEGORY_RESTORED",
    entityType: "category", entityId: categoryId, before: { archived: row.archived }, after: { archived: archive } });
  return { categoryId, changed: 1 };
}

export async function saveCategoryChange(
  db: DbExecutor, actor: DomainActor, idempotencyKey: string, raw: unknown,
  verify?: (tx: DbExecutor) => Promise<unknown>
) {
  const parsed = categoryChangeSchema.safeParse(raw);
  if (!parsed.success || !id.safeParse(idempotencyKey).success) {
    throw new AppError("VALIDATION_ERROR", "Invalid category change.");
  }
  const input = parsed.data;
  const adminId = await requireAdmin(db, actor);
  return executeIdempotent(db, { scope: "categories:" + adminId, idempotencyKey, payload: input }, tx =>
    withDomainTransaction(tx, actor, async ctx => {
      // Office session locks precede the identity lock, matching subtype edits.
      await verify?.(ctx.tx);
      await requireAdmin(ctx.tx, actor);
      await acquireDomainLocks(ctx.tx, {
        advisoryKeys: [IDENTITY_CATALOG_LOCK], skuIds: input.action === "assign" ? input.skuIds : []
      });
      const state = await workspace(ctx.tx);
      if (state.revision !== input.revision) {
        throw new AppError("CONFLICT", "Refresh the category workspace.", { blockedReason: "stale" });
      }
      const body = await applyChange(ctx, state, input);
      // A bulk move needs one catalog refresh per store, not one refresh per SKU.
      if (body.changed) await ctx.emitOutboxEvent({
        eventType: "PRODUCT_UPDATED", aggregateType: "category", aggregateId: body.categoryId,
        payload: { action: input.action, changed: body.changed }, consumers: ["publishing"]
      });
      return { status: input.action === "create" ? 201 : 200, body };
    })
  );
}
