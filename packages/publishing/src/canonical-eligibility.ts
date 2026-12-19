import { sql } from "drizzle-orm";
import type { DbExecutor, ProductTypeAttributeFieldDef } from "@khidi/db";
import type { CatalogMetadata, LegacyCatalogProduct, ReviewedFields } from "@khidi/products/catalog-v1";
import { findConfidentialPhrase, getCanonicalConfidentialTerms, isPublicCanonicalText } from "@khidi/products";
import { AppError } from "@khidi/shared";
import { storefrontProduct } from "./storefront-api.ts";

type FeedRow = {
  sku_id: string;
  external_id: string | null;
  wordpress_id: number | null;
  category: string;
  type: string;
  category_name: string;
  type_default: string;
  assigned: boolean;
  type_name: string;
  type_attributes: ProductTypeAttributeFieldDef[];
  quality: LegacyCatalogProduct["data_quality"] | null;
  approved_fields: ReviewedFields | null;
};
/** The imported mapping stays authoritative; native IDs do not depend on mutable names or slugs. */
export function canonicalExternalId(skuId: string, legacyId: string | null) {
  return legacyId ?? "p-" + skuId.replaceAll("-", "").toLowerCase();
}

export async function* eligibleCanonicalProducts(
  tx: DbExecutor, storeId: string, productTypes: CatalogMetadata["product_types"], externalId?: string
) {
  const typeCategories = new Map(productTypes.map(type => [type.id, type.category]));
  const privateTerms = await getCanonicalConfidentialTerms(tx);
  const publicText = (value: string) => isPublicCanonicalText(value) && !findConfidentialPhrase(value, privateTerms);
  const rows = await tx.execute<FeedRow>(sql`SELECT s.id AS sku_id,v.external_id,v.wordpress_id,
  pt.key AS type,c.key AS category,pt.attribute_schema_json AS type_attributes,
  c.name_ka AS category_name,pt.name_ka AS type_name,
  COALESCE(d.key,c.key) AS type_default, s.category_assigned_at IS NOT NULL AS assigned,
  v.baseline->'data_quality' AS quality,v.approved_fields
  FROM storefront_listings l JOIN skus s ON s.id=l.sku_id
  LEFT JOIN catalog_v1_editorial v ON v.sku_id=s.id
  LEFT JOIN catalog_feedback_entries f ON f.id=v.submission_id
  JOIN product_types pt ON pt.id=s.product_type_id JOIN categories c ON c.id=s.category_id
  LEFT JOIN categories d ON d.id=pt.default_category_id AND NOT d.is_unclassified AND d.archived_at IS NULL
  WHERE l.storefront_id=${storeId} AND l.enabled AND s.lifecycle_state='READY'
    AND pt.active AND NOT c.is_unclassified AND c.archived_at IS NULL
    AND (f.response->>'assortment') IS DISTINCT FROM 'DISCONTINUED'
  ${externalId ? sql`AND s.product_type_id = (
    SELECT target.product_type_id FROM skus target LEFT JOIN catalog_v1_items mapped ON mapped.sku_id=target.id
    WHERE COALESCE(mapped.external_id,'p-' || replace(target.id::text,'-',''))=${externalId}
  )` : sql``}
  ORDER BY v.external_id NULLS LAST,s.id`);
  const target = externalId === undefined ? undefined
    : rows.rows.find(row => canonicalExternalId(row.sku_id, row.external_id) === externalId);
  if (externalId !== undefined && !target) return;
  for (const row of rows.rows) {
    // A deliberate admin move can split a type across categories. Unreviewed conflicts
    // keep the original gate, including the same checks for photo and handover requests.
    const category = typeCategories.get(row.type);
    if (category !== undefined && ((!row.assigned && category !== row.category) || (target && row !== target))) continue;
    if (![row.category,row.type,row.category_name,row.type_name].every(publicText)) continue;
    let publicProduct;
    try {
      publicProduct = await storefrontProduct(tx, storeId, row.sku_id, "ka");
    } catch (error) {
      if (error instanceof AppError && error.code === "NOT_FOUND") continue;
      throw error;
    }
    if (!row.assigned) typeCategories.set(row.type, row.category);
    if (!target || row === target) yield { row, publicProduct, publicText };
    if (row === target) return;
  }
}
