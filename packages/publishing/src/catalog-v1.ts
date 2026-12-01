import { sql } from "drizzle-orm";
import type { DbExecutor, ProductTypeAttributeFieldDef } from "@khidi/db";
import { evidenceFieldOptions } from "@khidi/evidence";
import type { CatalogMetadata, LegacyCatalogProduct, ReviewedFields } from "@khidi/products/catalog-v1";
import { AppError } from "@khidi/shared";
import { storefrontProduct } from "./storefront-api.ts";

type FeedRow = {
  sku_id: string;
  external_id: string;
  wordpress_id: number;
  category: string;
  type: string;
  type_attributes: ProductTypeAttributeFieldDef[];
  quality: LegacyCatalogProduct["data_quality"];
  approved_fields: ReviewedFields;
};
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
        SELECT max(GREATEST(s.updated_at,l.updated_at,v.reviewed_at)) FROM catalog_v1_editorial v
        JOIN skus s ON s.id=v.sku_id JOIN storefront_listings l ON l.sku_id=s.id WHERE l.storefront_id=${storeId}
      ), (SELECT max(e.created_at) FROM outbox_events e WHERE e.storefront_id=${storeId}
          AND e.event_type IN ('PRICE_CHANGED','STOCK_CHANGED','ONLINE_AVAILABILITY_SET','LISTING_CHANGED'))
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
      const labels = new Map(spec_vocabulary.map((s) => [s.key, s.label]));
      const rows = await tx.execute<FeedRow>(sql`SELECT v.sku_id,v.external_id,v.wordpress_id,
      pt.key AS type,c.key AS category,pt.attribute_schema_json AS type_attributes,
      v.baseline->'data_quality' AS quality,v.approved_fields
      FROM catalog_v1_editorial v JOIN skus s ON s.id=v.sku_id
      JOIN product_types pt ON pt.id=s.product_type_id JOIN categories c ON c.id=s.category_id
      JOIN storefront_listings l ON l.sku_id=s.id
      WHERE l.storefront_id=${storeId} AND l.enabled AND s.lifecycle_state='READY' ORDER BY v.external_id`);
      const products = [];
      for (const row of rows.rows) {
        if (types.get(row.type)?.category !== row.category) continue;
        let publicProduct;
        try {
          publicProduct = await storefrontProduct(tx, storeId, row.sku_id, "ka");
        } catch (error) {
          if (error instanceof AppError && error.code === "NOT_FOUND") continue;
          throw error;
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
        const brandValue = String(publicProduct.fields.brand ?? "").toLowerCase();
        const brand = brands.find((b) =>
          [b.name, b.id, b.name_ka].some((v) => v?.toLowerCase() === brandValue)
        );
        const price = publicProduct.basePrice;
        const links = (row.approved_fields.links ?? []).flatMap((link) => {
          const [kind, wp] = link.split(":");
          const type = relationTypes.get(kind!);
          return type && wp ? [{ type, product_id: "at-" + wp }] : [];
        });
        products.push({
          id: row.external_id,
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
          compatibility: null,
          videos: [],
          codes: {},
          data_quality: row.quality
        });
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
