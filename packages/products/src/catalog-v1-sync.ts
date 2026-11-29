import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";
import { withDomainTransaction } from "@khidi/domain";
import { lockIdentityCatalog } from "@khidi/evidence";
import { recordCanonicalVersion } from "./content.ts";
import type { ReviewedFields } from "./catalog-v1.ts";

// The one-time import and ordinary card submissions can run concurrently. Both
// re-read committed mappings under this lock before deciding who transfers text.
export async function lockCatalogV1Import(tx: DbExecutor, exclusive: boolean) {
  const key = "catalog-v1-initial-reconciliation";
  await tx.execute(
    exclusive
      ? sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`
      : sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key},0))`
  );
}

export async function syncCatalogSubmission(tx: DbExecutor, entryId: string) {
  await lockCatalogV1Import(tx, false);
  const row = (
    await tx.execute<{ sku_id: string; actor_id: string; approved_fields: ReviewedFields }>(sql`
    SELECT sku_id,actor_id,approved_fields FROM catalog_v1_editorial WHERE submission_id=${entryId}
    AND (approved_fields ? 'name' OR approved_fields ? 'description')`)
  ).rows[0];
  if (!row) return;
  await lockIdentityCatalog(tx);
  const sku = (
    await tx.execute<{ archived: boolean; transferred: boolean }>(sql`SELECT
    lifecycle_state='ARCHIVED' AS archived, EXISTS(SELECT 1 FROM catalog_v1_text_transfers WHERE entry_id=${entryId}) AS transferred
    FROM skus WHERE id=${row.sku_id}`)
  ).rows[0];
  if (!sku || sku.archived || sku.transferred) return;
  const previous = (
    await tx.execute<{
      display_name: string;
      short_description: string;
      full_description: string;
      search_aliases: string[];
    }>(sql`
    SELECT display_name,short_description,full_description,search_aliases FROM sku_content_versions
    WHERE sku_id=${row.sku_id} AND locale='ka' AND NOT imported ORDER BY created_at DESC,id DESC LIMIT 1`)
  ).rows[0];
  const fields = row.approved_fields;
  await withDomainTransaction(tx, { userId: row.actor_id }, async (ctx) => {
    const { version } = await recordCanonicalVersion(ctx, {
      skuId: row.sku_id,
      locale: "ka",
      origin: "MANUAL",
      authorId: row.actor_id,
      draft: {
        displayName: fields.name?.join("") ?? previous?.display_name ?? "",
        fullDescription: fields.description?.join("") ?? previous?.full_description ?? "",
        shortDescription: previous?.short_description ?? "",
        searchAliases: previous?.search_aliases ?? []
      }
    });
    await ctx.tx.execute(
      sql`INSERT INTO catalog_v1_text_transfers(entry_id,version_id) VALUES (${entryId},${version.id})`
    );
    await ctx.recordAudit({
      action: "CATALOG_V1_TEXT_TRANSFERRED",
      entityType: "sku",
      entityId: row.sku_id,
      after: { entryId, versionId: version.id }
    });
  });
}
