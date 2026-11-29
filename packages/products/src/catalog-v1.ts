import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";

export interface LegacyCatalogProduct {
  id: string;
  legacy_wp_id: number;
  slug: string;
  name: string;
  subtitle: string | null;
  product_type: string;
  category: string;
  brand: string | null;
  model: string | null;
  description: string;
  codes: Record<string, string>;
  visible: boolean;
  specs: { key: string; label: string; value: string; unit?: string }[];
  relations: { product_id: string; type: string }[];
  media: { asset_key: string }[];
  data_quality: { score: number; issues: string[] };
}
export interface CatalogMetadata {
  schema_version: string;
  generated_at: string;
  categories: { id: string; name: string; position: number; product_types: string[] }[];
  product_types: { id: string; name: string; name_plural: string; category: string; facets: string[] }[];
  brands: { id: string; name: string; name_ka?: string; slug?: string }[];
  attribute_vocabulary: Record<string, unknown>;
  spec_vocabulary: { key: string; label: string; unit: string | null; group: string }[];
  quality_issue_labels: Record<string, string>;
}
export type ReviewedFields = Partial<
  Record<"name" | "description" | "facts" | "kit" | "links" | "photos", string[]>
>;
export async function readCatalogEditorial(db: DbExecutor, skuId: string) {
  const result = await db.execute<{
    external_id: string;
    baseline: LegacyCatalogProduct;
    review_id: string | null;
    approved_fields: ReviewedFields;
    editorial_state: "IMPORTED" | "IN_REVIEW" | "VERIFIED" | "NEEDS_UPDATE";
    revision: number | null;
    author: string | null;
    issues: string[];
    in_round: boolean;
  }>(sql`SELECT v.external_id, v.baseline, v.review_id, v.approved_fields, v.editorial_state, v.revision,
    u.full_name AS author, EXISTS(SELECT 1 FROM catalog_feedback_round_cards c WHERE c.wordpress_id=v.wordpress_id) AS in_round,
    ARRAY(SELECT COALESCE(s.metadata->'quality_issue_labels'->>code,code)
      FROM jsonb_array_elements_text(v.baseline->'data_quality'->'issues') code) AS issues
    FROM catalog_v1_editorial v CROSS JOIN catalog_v1_source s LEFT JOIN users u ON u.id=v.actor_id WHERE v.sku_id=${skuId}`);
  return result.rows[0];
}

// Call only after the normal review route has authorized access to this card.
export async function catalogBaselineForReview(db: DbExecutor, reviewId: string) {
  const result = await db.execute<{
    external_id: string | null;
    name: string | null;
    description: string | null;
    score: number | null;
    issues: string[];
  }>(sql`SELECT i.external_id,i.baseline->>'name' AS name,i.baseline->>'description' AS description,
    (i.baseline->'data_quality'->>'score')::int AS score,
    ARRAY(SELECT COALESCE(s.metadata->'quality_issue_labels'->>code,code)
      FROM jsonb_array_elements_text(i.baseline->'data_quality'->'issues') code) AS issues
    FROM catalog_legacy_products p JOIN catalog_v1_source s ON s.batch_id=p.batch_id
    LEFT JOIN catalog_v1_items i ON i.source_id=s.id AND i.wordpress_id=p.wordpress_id WHERE p.id=${reviewId}`);
  return result.rows[0];
}
