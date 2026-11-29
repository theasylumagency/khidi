import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { catalogPilotBaseline, type DbExecutor } from "@khidi/db";
import { withDomainTransaction } from "@khidi/domain";
import { lockIdentityCatalog } from "@khidi/evidence";
import { createUuidV7 } from "@khidi/shared";
import { lockCatalogV1Import, syncCatalogSubmission } from "./catalog-v1-sync.ts";
import { createSkuDraft } from "./index.ts";
import type { CatalogMetadata, LegacyCatalogProduct } from "./catalog-v1.ts";

// A one-time reconciliation against this exact, independently schema-validated
// artifact. A different file requires its own reconciliation and schema audit.
export const catalogV1Digest = "f7f3c6299f0abfa9ba03a18ac1ea620cb13ffd9bb70fa7d986c92b0fabfa4ddd";
export function readCatalogV1(bytes: Buffer) {
  if (createHash("sha256").update(bytes).digest("hex") !== catalogV1Digest)
    throw new Error("Catalog bytes differ from the audited v1 snapshot.");
  return JSON.parse(bytes.toString("utf8")) as CatalogMetadata & { products: LegacyCatalogProduct[] };
}

async function syncOutstandingSubmissions(tx: DbExecutor) {
  const entries = await tx.execute<{ id: string }>(sql`
    SELECT v.submission_id AS id FROM catalog_v1_editorial v JOIN skus s ON s.id=v.sku_id
    WHERE s.lifecycle_state<>'ARCHIVED' AND (v.approved_fields ? 'name' OR v.approved_fields ? 'description')
      AND NOT EXISTS (SELECT 1 FROM catalog_v1_text_transfers t WHERE t.entry_id=v.submission_id)
    ORDER BY v.reviewed_at,v.submission_id`);
  for (const entry of entries.rows) await syncCatalogSubmission(tx, entry.id);
  return entries.rows.length;
}

type MatchDecision = Record<string, string>;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export async function reconcileCatalogV1(
  db: DbExecutor,
  bytes: Buffer,
  options: {
    batchId: string;
    adminEmail?: string;
    decisions?: MatchDecision;
  }
) {
  const { products, ...metadata } = readCatalogV1(bytes);
  const decisions = options.decisions ?? {};
  const externalIds = new Set(products.map((p) => p.id));
  if (Object.keys(decisions).some((id) => !externalIds.has(id)))
    throw new Error("Unknown external ID in mapping.");
  return db.transaction(async (tx) => {
    if (options.adminEmail) {
      await lockCatalogV1Import(tx, true);
      await lockIdentityCatalog(tx);
      await tx.execute(
        sql`LOCK TABLE catalog_v1_source, skus, sku_identifiers IN SHARE ROW EXCLUSIVE MODE`
      );
    }
    const existing = (
      await tx.execute<{ digest: string; batch_id: string }>(
        sql`SELECT digest,batch_id FROM catalog_v1_source`
      )
    ).rows[0];
    if (existing && (existing.digest !== catalogV1Digest || existing.batch_id !== options.batchId))
      throw new Error("The installed baseline is associated with a different source or review batch.");
    const batch = (
      await tx.execute<{ id: string }>(sql`SELECT b.id FROM catalog_review_batches b
      WHERE b.sources->>'baseline' = ${catalogPilotBaseline}
      AND EXISTS (SELECT 1 FROM catalog_legacy_products p WHERE p.batch_id=b.id AND p.recommended_order IS NOT NULL)
      ORDER BY b.created_at,b.id LIMIT 1`)
    ).rows[0];
    if (batch?.id !== options.batchId) throw new Error("Select the active pilot archive batch.");
    const legacy = (
      await tx.execute<{ wordpress_id: number; submitted: boolean }>(sql`SELECT p.wordpress_id,
      EXISTS(SELECT 1 FROM catalog_feedback_entries e WHERE e.product_id=p.id AND e.submitted) AS submitted
      FROM catalog_legacy_products p WHERE p.batch_id=${batch.id} ORDER BY p.wordpress_id`)
    ).rows;
    const mapped = new Map(
      (
        await tx.execute<{ external_id: string; sku_id: string }>(
          sql`SELECT external_id,sku_id FROM catalog_v1_items`
        )
      ).rows.map((r) => [r.external_id, r.sku_id])
    );
    const types = new Map(
      (
        await tx.execute<{ id: string; key: string }>(sql`SELECT id,key FROM product_types WHERE active`)
      ).rows.map((r) => [r.key, r.id])
    );
    const categories = new Map(
      (await tx.execute<{ id: string; key: string }>(sql`SELECT id,key FROM categories`)).rows.map((r) => [
        r.key,
        r.id
      ])
    );
    const known = (
      await tx.execute<{
        id: string;
        state: string;
        tokens: string[];
      }>(sql`SELECT s.id,s.lifecycle_state AS state,
      array_remove(ARRAY[s.canonical_slug,s.model_code,s.display_name_ka] || ARRAY(
        SELECT value FROM sku_identifiers WHERE sku_id=s.id AND identifier_type NOT IN ('INTERNAL_SKU','INTERNAL_QR')
      ),NULL) AS tokens FROM skus s`)
    ).rows;
    const candidates = new Map<string, Set<string>>();
    for (const sku of known)
      for (const value of sku.tokens) {
        const token = normalize(value);
        const ids = candidates.get(token) ?? new Set<string>();
        ids.add(sku.id);
        candidates.set(token, ids);
      }
    const taken = new Set(mapped.values());
    const conflicts: { id: string; candidates: string[] }[] = [];
    const plan: { product: LegacyCatalogProduct; existingSku?: string }[] = [];
    for (const product of products) {
      const decision = decisions[product.id];
      if (mapped.has(product.id)) {
        if (decision && decision !== "new" && decision !== mapped.get(product.id))
          throw new Error("Cannot remap " + product.id);
        continue;
      }
      if (!types.has(product.product_type) || !categories.has(product.category))
        throw new Error("Missing Hub taxonomy for " + product.id);
      const tokens = [
        product.id,
        product.slug,
        product.name,
        product.model,
        ...Object.values(product.codes)
      ];
      const matches = new Set(tokens.flatMap((t) => (t ? [...(candidates.get(normalize(t)) ?? [])] : [])));
      if (!decision && matches.size) {
        conflicts.push({ id: product.id, candidates: [...matches] });
        continue;
      }
      if (decision && decision !== "new") {
        if (taken.has(decision) || !known.some((s) => s.id === decision && s.state !== "ARCHIVED"))
          throw new Error("Invalid or reused Hub SKU for " + product.id);
        taken.add(decision);
      }
      plan.push({ product, existingSku: decision === "new" ? undefined : decision });
    }
    const reviewIds = new Set(legacy.map((row) => row.wordpress_id));
    const excluded = legacy.filter((row) => !externalIds.has("at-" + row.wordpress_id));
    const report = {
      products: products.length,
      alreadyMapped: mapped.size,
      create: plan.filter((p) => !p.existingSku).length,
      link: plan.filter((p) => p.existingSku).length,
      conflicts,
      reviewRows: legacy.length,
      withoutReview: products.filter((p) => !reviewIds.has(p.legacy_wp_id)).map((p) => p.id),
      excludedReviewIds: excluded.map((r) => r.wordpress_id),
      excludedSubmittedIds: excluded.filter((r) => r.submitted).map((r) => r.wordpress_id),
      linkedSubmissions: legacy.filter((r) => r.submitted && externalIds.has("at-" + r.wordpress_id)).length
    };
    if (!options.adminEmail) return report;
    if (conflicts.length) throw new Error("Unresolved SKU matches: " + JSON.stringify(conflicts));
    const admin = (
      await tx.execute<{ id: string }>(
        sql`SELECT id FROM users WHERE active AND role='ADMIN' AND email=${options.adminEmail}`
      )
    ).rows[0];
    if (!admin) throw new Error("Active administrator required for attribution.");
    // A submission can predate deployment of the sync hook. A replay repairs
    // its missing transfer without reinstalling a single baseline or SKU.
    if (existing) return { ...report, textTransfers: await syncOutstandingSubmissions(tx) };
    return withDomainTransaction(tx, { userId: admin.id }, async (ctx) => {
      const sourceId = createUuidV7();
      await ctx.tx.execute(sql`INSERT INTO catalog_v1_source (id,digest,batch_id,metadata)
        VALUES (${sourceId},${catalogV1Digest},${batch.id},${JSON.stringify(metadata)}::jsonb)`);
      for (const { product, existingSku } of plan) {
        const skuId =
          existingSku ??
          (
            await createSkuDraft(ctx.tx, ctx.actor, {
              productTypeId: types.get(product.product_type),
              categoryId: categories.get(product.category),
              brand: metadata.brands.find((b) => b.id === product.brand)?.name,
              modelCode: product.model,
              shortDescriptionKa: product.subtitle,
              fullDescriptionKa: product.description
            })
          ).id;
        if (!existingSku) {
          // Newly created drafts can start with the exact source wording. An
          // existing SKU keeps all of its text and current version history.
          await ctx.tx.execute(sql`UPDATE skus SET display_name_ka=${product.name} WHERE id=${skuId}`);
          await ctx.tx.execute(sql`INSERT INTO sku_content_versions
            (id,sku_id,locale,origin,author_id,imported,display_name,short_description,full_description)
            VALUES (${createUuidV7()},${skuId},'ka','MANUAL',${admin.id},true,${product.name},${product.subtitle ?? ""},${product.description})`);
        }
        await ctx.tx
          .execute(sql`INSERT INTO catalog_v1_items (source_id,external_id,wordpress_id,sku_id,baseline)
          VALUES (${sourceId},${product.id},${product.legacy_wp_id},${skuId},${JSON.stringify(product)}::jsonb)`);
      }
      const textTransfers = await syncOutstandingSubmissions(ctx.tx);
      await ctx.recordAudit({
        action: "CATALOG_V1_IMPORTED",
        entityType: "catalog_v1_source",
        entityId: sourceId,
        after: report
      });
      await ctx.emitOutboxEvent({
        eventType: "CATALOG_V1_IMPORTED",
        aggregateType: "catalog_v1_source",
        aggregateId: sourceId,
        payload: { digest: catalogV1Digest, products: products.length },
        consumers: []
      });
      return { ...report, textTransfers };
    });
  });
}
