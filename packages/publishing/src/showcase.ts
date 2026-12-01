import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";
import { findConfidentialPhrase, getCanonicalConfidentialTerms } from "@khidi/products";
import type { CatalogMetadata, LegacyCatalogProduct, ReviewedFields } from "@khidi/products/catalog-v1";
import { AppError } from "@khidi/shared";

type Baseline = Omit<LegacyCatalogProduct, "media" | "specs"> & {
  price: { base: number | null };
  attributes: Record<string, string | boolean>;
  features: string[];
  specs: (LegacyCatalogProduct["specs"][number] & { num?: number; num_max?: number })[];
  media: { file: string; role: "main" | "gallery"; position: number }[];
};

export function projectShowcaseProduct(b: Baseline, reviewed: ReviewedFields, privateTerms: string[]) {
  const publicText = (value: string) => !/https?:\/\/|khidi:\/\/|agro[\s._-]*trade|აგრო[\s._-]*თრეიდ/iu.test(value)
    && !findConfidentialPhrase(value, privateTerms);
  const name = reviewed.name?.join(" ") || b.name;
  const description = reviewed.description?.join("\n") ?? b.description;
  if (!publicText(b.slug) || !publicText(b.name)) return null;
  return {
    id: b.id, legacy_wp_id: b.legacy_wp_id, slug: b.slug, visible: true,
    name: publicText(name) ? name : b.name,
    description: publicText(description) ? description : "",
    subtitle: b.subtitle && publicText(b.subtitle) ? b.subtitle : null, name_legacy: null,
    category: b.category, product_type: b.product_type, brand: b.brand, model: b.model, variant_group: null,
    price: { currency: "GEL", base: b.price.base, promo: null },
    availability: { status: "confirm_with_store" },
    attributes: Object.fromEntries(Object.entries(b.attributes).filter(([key,v]) =>
      publicText(key) && (typeof v === "boolean" || publicText(v)))),
    specs: b.specs.filter(s => publicText(s.label) && publicText(s.value)).map(({key,label,value,num,num_max,unit}) =>
      ({key,label,value,num,num_max,unit})),
    features: b.features.filter(publicText), compatibility: null, relations: [], videos: [], codes: {},
    media: b.media.filter(m => /^originals\/[a-f0-9]{16}_[^/\\?#%\u0000-\u001f]+\.(?:jpe?g|png|webp|avif)$/iu.test(m.file)
      && publicText(m.file)).map(({file,role,position}) => ({file,role,position})),
    data_quality: { score: b.data_quality.score, issues: b.data_quality.issues }
  };
}

export async function storefrontShowcase(db: DbExecutor, authenticatedStoreKey: string) {
  if (!authenticatedStoreKey || process.env.KHIDI_SHOWCASE_STOREFRONT_KEY !== authenticatedStoreKey) {
    throw new AppError("NOT_FOUND", "Showcase unavailable.");
  }
  return db.transaction(async tx => {
    const source = (await tx.execute<{ metadata: CatalogMetadata; created_at: string }>(
      sql`SELECT metadata, created_at FROM catalog_v1_source`
    )).rows[0];
    if (!source) throw new AppError("PRECONDITION_FAILED", "Catalog source has not been imported.");
    const rows = await tx.execute<{ baseline: Baseline; approved_fields: ReviewedFields; eligible: boolean; changed_at: string }>(sql`
      SELECT v.baseline, v.approved_fields, GREATEST(s.updated_at, v.reviewed_at) AS changed_at,
        s.lifecycle_state <> 'ARCHIVED' AND v.baseline->'visible' = 'true'::jsonb
        AND (f.response->>'assortment') IS DISTINCT FROM 'DISCONTINUED' AS eligible
      FROM catalog_v1_editorial v JOIN skus s ON s.id = v.sku_id
      LEFT JOIN catalog_feedback_entries f ON f.id = v.submission_id
      ORDER BY v.external_id`);
    const terms = await getCanonicalConfidentialTerms(tx);
    const { schema_version, categories, product_types, brands, attribute_vocabulary,
      spec_vocabulary, quality_issue_labels } = source.metadata;
    const products = rows.rows.filter(row => row.eligible).flatMap(row => {
      const product = projectShowcaseProduct(row.baseline, row.approved_fields, terms);
      return product ? [product] : [];
    });
    const generated = rows.rows.reduce((latest,row) => Math.max(latest, new Date(row.changed_at).getTime()),
      new Date(source.created_at).getTime());
    return { schema_version, generated_at: new Date(generated).toISOString(),
      source: { kind: "khidi_api", mode: "showcase" }, categories, product_types, brands,
      attribute_vocabulary, spec_vocabulary, quality_issue_labels, products };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
