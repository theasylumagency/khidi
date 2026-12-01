import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbExecutor, ProductTypeAttributeFieldDef } from "@khidi/db";
import { evidenceFieldOptions } from "@khidi/evidence";
import type { CatalogMetadata, LegacyCatalogProduct, ReviewedFields } from "@khidi/products/catalog-v1";
import { AppError } from "@khidi/shared";
import { findConfidentialPhrase, getCanonicalConfidentialTerms, isPublicCanonicalText } from "@khidi/products";
import { canonicalPhotoPlan } from "./canonical-photo.ts";
export { readCanonicalPhoto } from "./canonical-photo.ts";
import { storefrontProduct } from "./storefront-api.ts";

type FeedRow = {
  sku_id: string;
  external_id: string | null;
  wordpress_id: number | null;
  category: string;
  type: string;
  category_name: string;
  category_position: number;
  type_name: string;
  type_attributes: ProductTypeAttributeFieldDef[];
  quality: LegacyCatalogProduct["data_quality"] | null;
  approved_fields: ReviewedFields | null;
};
/** The imported mapping stays authoritative; native IDs do not depend on mutable names or slugs. */
export function canonicalExternalId(skuId: string, legacyId: string | null) {
  return legacyId ?? "p-" + skuId.replaceAll("-", "").toLowerCase();
}
const relationTypes = new Map([
  ["part", "spare_part"],
  ["attachment", "accessory"],
  ["supply", "consumable"]
]);

function publicMedia(input: Awaited<ReturnType<typeof storefrontProduct>>["media"]) {
  // Use one already-public derivative per photo, preserving its published ordinal.
  const images = new Map<
    number,
    { file: string; source_url: string; role: "main" | "gallery"; width: number; position: number }
  >();
  for (const image of input) {
    const file = new URL(image.url).pathname.split("/").at(-1)!;
    const ordinal = Number(/-(\d+)-(?:400|800|1600)\.(?:avif|webp)$/.exec(file)?.[1]);
    if (!ordinal || image.format !== "webp") continue;
    const prior = images.get(ordinal);
    if (prior && (prior.width === 800 || (image.width !== 800 && prior.width >= image.width))) continue;
    images.set(ordinal, {
      file: "originals/" + file,
      source_url: image.url,
      role: image.role === "MAIN" ? "main" : "gallery",
      width: image.width,
      position: ordinal
    });
  }
  return [...images.values()].sort((a, b) => a.position - b.position);
}

export async function storefrontCatalogV1(db: DbExecutor, storeId: string) {
  return db.transaction(
    async (tx) => {
      const source = (
        await tx.execute<{ metadata: CatalogMetadata; generated_at: string }>(sql`
      SELECT src.metadata, GREATEST(src.created_at, (
        SELECT max(GREATEST(s.updated_at,l.updated_at,v.reviewed_at)) FROM storefront_listings l
        JOIN skus s ON s.id=l.sku_id LEFT JOIN catalog_v1_editorial v ON v.sku_id=s.id WHERE l.storefront_id=${storeId}
      ), (SELECT max(e.created_at) FROM outbox_events e WHERE e.storefront_id=${storeId}
          AND e.event_type IN ('PRICE_CHANGED','STOCK_CHANGED','ONLINE_AVAILABILITY_SET','LISTING_CHANGED')),
      (SELECT max(p.published_at) FROM image_publications p JOIN storefront_listings l ON l.sku_id=p.sku_id
         WHERE l.storefront_id=${storeId}))
      ) AS generated_at FROM catalog_v1_source src`)
      ).rows[0];
      if (!source) throw new AppError("PRECONDITION_FAILED", "Catalog source has not been imported.");
      const {
        schema_version,
        categories,
        product_types,
        brands,
        attribute_vocabulary,
        spec_vocabulary,
        quality_issue_labels
      } = source.metadata;
      const types = new Map(product_types.map((t) => [t.id, t]));
      const categoryMap = new Map(categories.map(c => [c.id, c]));
      const privateTerms = await getCanonicalConfidentialTerms(tx);
      const publicText = (value: string) => isPublicCanonicalText(value) && !findConfidentialPhrase(value, privateTerms);
      const labels = new Map(spec_vocabulary.map((s) => [s.key, s.label]));
      const rows = await tx.execute<FeedRow>(sql`SELECT s.id AS sku_id,v.external_id,v.wordpress_id,
      pt.key AS type,c.key AS category,pt.attribute_schema_json AS type_attributes,
      c.name_ka AS category_name,c.sort_order AS category_position,pt.name_ka AS type_name,
      v.baseline->'data_quality' AS quality,v.approved_fields
      FROM storefront_listings l JOIN skus s ON s.id=l.sku_id
      LEFT JOIN catalog_v1_editorial v ON v.sku_id=s.id
      LEFT JOIN catalog_feedback_entries f ON f.id=v.submission_id
      JOIN product_types pt ON pt.id=s.product_type_id JOIN categories c ON c.id=s.category_id
      WHERE l.storefront_id=${storeId} AND l.enabled AND s.lifecycle_state='READY'
        AND pt.active AND NOT c.is_unclassified
        AND (f.response->>'assortment') IS DISTINCT FROM 'DISCONTINUED'
      ORDER BY v.external_id NULLS LAST,s.id`);
      const products = [];
      for (const row of rows.rows) {
        // Do not silently remap an existing taxonomy type to a different category.
        if (types.has(row.type) && types.get(row.type)!.category !== row.category) continue;
        if (![row.category,row.type,row.category_name,row.type_name].every(publicText)) continue;
        let publicProduct;
        try {
          publicProduct = await storefrontProduct(tx, storeId, row.sku_id, "ka");
        } catch (error) {
          if (error instanceof AppError && error.code === "NOT_FOUND") continue;
          throw error;
        }
        // Extend the existing vocabularies only for eligible canonical products.
        if (!categoryMap.has(row.category)) {
          const category = { id: row.category, name: row.category_name, position: row.category_position, product_types: [] as string[] };
          categories.push(category);
          categoryMap.set(row.category, category);
        }
        if (!types.has(row.type)) {
          const type = { id: row.type, name: row.type_name, name_plural: row.type_name, category: row.category, facets: [] };
          product_types.push(type);
          types.set(row.type, type);
          const category = categoryMap.get(row.category)!;
          if (!category.product_types.includes(row.type)) category.product_types.push(row.type);
        }
        const options = new Map(
          evidenceFieldOptions({ attributeSchemaJson: row.type_attributes }).map((field) => [
            field.key,
            field
          ])
        );
        const specs = Object.entries(publicProduct.fields)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => {
            const opt = options.get(key);
            return {
              key,
              label: labels.get(key) ?? opt?.label ?? key,
              value: String(value),
              ...(typeof value === "number" ? { num: value } : {}),
              ...(opt?.unit ? { unit: opt.unit } : {})
            };
          });
        const brandName = typeof publicProduct.fields.brand === "string" ? publicProduct.fields.brand.trim() : "";
        const brandValue = brandName.toLowerCase();
        let brand = brands.find((b) =>
          [b.name, b.id, b.name_ka].some((v) => v?.toLowerCase() === brandValue)
        );
        if (!brand && brandName && publicText(brandName)) {
          const id = "brand-" + createHash("sha256").update(brandValue).digest("hex").slice(0,24);
          brand = { id, name: brandName };
          brands.push(brand);
        }
        const price = publicProduct.basePrice;
        const links = (row.approved_fields?.links ?? []).flatMap((link) => {
          const [kind, wp] = link.split(":");
          const type = relationTypes.get(kind!);
          return type && wp ? [{ type, product_id: "at-" + wp }] : [];
        });
        const canonical_gallery = await canonicalPhotoPlan(tx, row.sku_id, publicProduct.media);
        products.push({
          id: canonicalExternalId(row.sku_id, row.external_id),
          legacy_wp_id: row.wordpress_id,
          slug: publicProduct.slug,
          name: publicProduct.displayName,
          subtitle: publicProduct.shortDescription,
          name_legacy: null,
          product_type: row.type,
          category: row.category,
          brand: brand?.id ?? null,
          model:
            typeof publicProduct.fields.model_code === "string" ? publicProduct.fields.model_code : null,
          variant_group: null,
          price: {
            currency: "GEL",
            base: price && price.amount > 0 && price.currency === "GEL" ? price.amount / 100 : null,
            promo: null
          },
          availability: {
            available_to_sell: publicProduct.sellable ? publicProduct.available_to_sell : null,
            status: !publicProduct.sellable
              ? "confirm_with_store"
              : publicProduct.available_to_sell > 0
                ? "in_stock"
                : "out_of_stock"
          },
          visible: true,
          description: publicProduct.fullDescription,
          attributes: Object.fromEntries(
            Object.entries(publicProduct.fields).filter(
              ([k, v]) =>
                Object.hasOwn(attribute_vocabulary, k) && (typeof v === "string" || typeof v === "boolean")
            )
          ),
          specs,
          features: [],
          relations: links,
          media: publicMedia(publicProduct.media),
          ...(canonical_gallery ? { canonical_gallery } : {}),
          compatibility: null,
          videos: [],
          codes: {},
          // This score is historical only; a native product has no legacy audit score.
          data_quality: row.quality ?? { score: 0, issues: ["legacy_score_not_applicable"] }
        });
      }
      if (products.some(p => p.data_quality.issues.includes("legacy_score_not_applicable"))) {
        quality_issue_labels.legacy_score_not_applicable = "ისტორიული შეფასება არ გამოიყენება";
      }
      const ids = new Set(products.map((p) => p.id));
      for (const p of products) p.relations = p.relations.filter((r) => ids.has(r.product_id));
      return {
        schema_version,
        generated_at: new Date(source.generated_at).toISOString(),
        source: { kind: "khidi_api" },
        categories,
        product_types,
        brands,
        attribute_vocabulary,
        spec_vocabulary,
        quality_issue_labels,
        products
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" }
  );
}
