import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";
import { findConfidentialPhrase, getCanonicalConfidentialTerms, isPublicCanonicalText } from "@khidi/products";
import type { CatalogMetadata } from "@khidi/products/catalog-v1";
import { AppError } from "@khidi/shared";
import { reviewedFitment } from "./fitment.ts";

type PublicCategory = CatalogMetadata["categories"][number] & { parent_id?: string };
type CategoryRow = {
  key: string;
  name_ka: string;
  sort_order: number;
  parent_key: string | null;
  updated_at: Date | null;
  archived_at: Date | null;
};
type Product = Parameters<typeof reviewedFitment>[1][number] & { category: string };

/** Scope non-default type links to the final visible assortment, including mixed handovers.
 * Historical type paths remain valid even after the last item of a type moves elsewhere.
 * Archive changes still advance generated_at, so stores can notice empty category removals.
 */
export async function publicCatalogDetails<T extends Product>(
  tx: DbExecutor,
  metadata: Pick<CatalogMetadata, "categories" | "product_types">,
  products: T[],
  generatedAt: string
) {
  const { rows } = await tx.execute<CategoryRow>(sql`
    SELECT c.key, c.name_ka, c.sort_order, p.key AS parent_key, c.updated_at, c.archived_at
    FROM catalog_categories c LEFT JOIN categories p ON p.id=c.parent_id
    ORDER BY c.sort_order, c.key COLLATE "C"`);
  const byKey = new Map(rows.map(row => [row.key, row]));
  const imported = new Map(metadata.categories.map(c => [c.id, c]));
  const required = new Set([
    ...imported.keys(),
    ...metadata.product_types.map(t => t.category),
    ...products.map(p => p.category)
  ]);
  let latest = Date.parse(generatedAt);
  for (const row of rows) {
    if (row.updated_at) {
      latest = Math.max(latest, new Date(row.updated_at).getTime());
      required.add(row.key);
    }
  }
  // Include ancestors even when none of this store's products are assigned to them directly.
  for (const key of required) {
    const parent = byKey.get(key)?.parent_key;
    if (parent) required.add(parent);
  }
  const terms = rows.some(row => !row.archived_at && required.has(row.key) && (row.updated_at || !imported.has(row.key)))
    ? await getCanonicalConfidentialTerms(tx) : [];
  const categories: PublicCategory[] = [];
  for (const row of rows) {
    if (row.archived_at || !required.has(row.key)) continue;
    const original = imported.get(row.key);
    if ((row.updated_at || !original) && [row.key, row.name_ka].some(value =>
      !isPublicCanonicalText(value) || findConfidentialPhrase(value, terms))) {
      // Never send sensitive text or replace a good snapshot with a partial catalog.
      throw new AppError("PRECONDITION_FAILED", "Category is not publishable.");
    }
    categories.push({
      id: row.key, name: row.name_ka, position: row.sort_order,
      product_types: [...(original?.product_types ?? [])],
      ...(row.parent_key ? { parent_id: row.parent_key } : {})
    });
  }
  const links = new Map(categories.map(c => [c.id, new Set(c.product_types)]));
  function link(key: string, type: string) {
    const types = links.get(key);
    if (!types) throw new AppError("PRECONDITION_FAILED", "Category is unavailable.");
    types.add(type);
  }
  for (const type of metadata.product_types) link(type.category, type.id);
  for (const product of products) link(product.category, product.product_type);
  for (const category of categories) category.product_types = [...links.get(category.id)!];
  return { categories, ...await reviewedFitment(tx, products, new Date(latest).toISOString()) };
}
