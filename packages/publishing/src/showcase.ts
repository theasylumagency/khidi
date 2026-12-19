import { publicCatalogDetails } from "./catalog-categories.ts";
import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";
import { findConfidentialPhrase, getCanonicalConfidentialTerms, isPublicCanonicalText } from "@khidi/products";
import type { CatalogMetadata, LegacyCatalogProduct, ReviewedFields } from "@khidi/products/catalog-v1";
import { AppError,enabledShowcaseStore } from "@khidi/shared";
import { getMediaStorage } from "@khidi/media";
import { readCanonicalCatalog } from "./catalog-v1.ts";
import { readCanonicalActivations } from "./canonical-activation.ts";
export { activateCanonical, canonicalActivationSchema, readCanonicalActivations, readCanonicalCandidate } from "./canonical-activation.ts";
import type { MediaStorage } from "@khidi/media/storage";

type Baseline = Omit<LegacyCatalogProduct, "media" | "specs"> & {
  price: { base: number | null };
  attributes: Record<string, string | boolean>;
  features: string[];
  specs: (LegacyCatalogProduct["specs"][number] & { num?: number; num_max?: number })[];
  media: { asset_key?: string; file: string; role: "main" | "gallery"; position: number }[];
};

const editorialLinkKinds = ["compare", "alternative", "attachment", "part", "kit", "supply", "fits"] as const;
type EditorialLinkKind = typeof editorialLinkKinds[number];

function projectEditorialSpecs(b: Baseline, facts: string[], publicText: (value: string) => boolean) {
  const used = new Set<string>();
  return facts.flatMap((fact, index) => {
    const colon = fact.indexOf(":");
    const label = colon > 0 ? fact.slice(0, colon).trim() : "მახასიათებელი";
    const value = (colon > 0 ? fact.slice(colon + 1) : fact).trim();
    if (!label || !value || !publicText(fact) || !publicText(label) || !publicText(value)) return [];
    const matches = b.specs.filter(spec => spec.label.trim() === label && publicText(spec.key));
    const matched = matches.length === 1 ? matches[0] : undefined;
    const key = matched && !used.has(matched.key) ? matched.key : "editorial_" + (index + 1);
    used.add(key);
    // Review confirms the wording, not the original machine-parsed numeric value. When the reviewer kept the
    // baseline value word for word, its parsed number cannot contradict her, so numeric filters keep working.
    const kept = matched && key === matched.key && matched.value.trim() === value && typeof matched.num === "number";
    return [{ key, label, value, source: "editorial",
      ...(kept ? { num: matched.num, num_max: matched.num_max ?? null, unit: matched.unit ?? null } : {}) }];
  });
}

function projectEditorialLinks(values: string[]) {
  const result: { kind: EditorialLinkKind; product_id: string }[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const match = /^([a-z]+):([1-9]\d*)$/.exec(value);
    const kind = match?.[1] as EditorialLinkKind | undefined;
    if (!kind || !editorialLinkKinds.includes(kind) || !match?.[2]) continue;
    const product_id = "at-" + match[2];
    if (seen.has(product_id)) continue;
    seen.add(product_id);
    result.push({ kind, product_id });
  }
  return result;
}

type Preview = { sha256: string; key: string; version: string | null; origin: string };
type ReviewedPhoto = { file: string; role: "main" | "gallery"; position: number; status?: "editorial_illustration" | "editorial_ai_edit" };
const photoDigest = /^[a-f0-9]{64}$/;
const maximumPhotoBytes = 4 * 1024 * 1024;

function projectEditorialMedia(b: Baseline, selected: string[] | undefined, assets: Record<string, string>,
  publicText: (value: string) => boolean, previews: Record<string, Preview>): {
    media: ReviewedPhoto[]; photo_selection_pending: boolean; reviewed_gallery?: ReviewedPhoto[]
  } {
  const original = b.media.filter(m => /^originals\/[a-f0-9]{16}_[^/\\?#%\u0000-\u001f]+\.(?:jpe?g|png|webp|avif)$/iu.test(m.file)
    && publicText(m.file));
  const safe = original.map(({file,role,position}) => ({file,role,position}));
  if (selected === undefined) return { media: safe, photo_selection_pending: false };
  const byAsset = new Map(original.map(m => [m.asset_key ?? m.file.slice("originals/".length, "originals/".length + 16), m]));
  const chosen = selected.map(id => byAsset.get(assets[id] ?? ""));
  // Existing local originals keep their quality. When any selected asset is new,
  // offer the entire gallery as verified metadata-free review previews. Old receivers
  // retain the baseline; new receivers switch only after every file is present.
  if (chosen.some(m => !m)) {
    const complete = selected.map(id => previews[id]);
    if (complete.some(p => !p || !photoDigest.test(p.sha256))) {
      return { media: safe, photo_selection_pending: true };
    }
    const reviewed_gallery: ReviewedPhoto[] = complete.map((p, index) => ({
      file: "reviewed/" + p!.sha256 + ".webp",
      role: index === 0 ? "main" : "gallery", position: index + 1,
      ...(p!.origin === "COMPOSITION" ? { status: "editorial_illustration" as const }
        : p!.origin === "AI_EDIT" ? { status: "editorial_ai_edit" as const } : {})
    }));
    return { media: safe, photo_selection_pending: true, reviewed_gallery };
  }
  return { media: chosen.map((m, index) => ({ file: m!.file,
    role: index === 0 ? "main" as const : "gallery" as const, position: index + 1 })), photo_selection_pending: false };
}

export function projectShowcaseProduct(b: Baseline, reviewed: ReviewedFields, privateTerms: string[], available: number | null = null,
  basePrice: number | null = b.price.base, photoAssets: Record<string, string> = {}, previews: Record<string, Preview> = {}) {
  const publicText = (value: string) => !/https?:\/\/|khidi:\/\/|agro[\s._-]*trade|აგრო[\s._-]*თრეიდ/iu.test(value)
    && !findConfidentialPhrase(value, privateTerms);
  const editorialText = (value: string) => publicText(value) && isPublicCanonicalText(value)
    && !/(?:მომწოდებელ|საბუღალტრო|თვითღირებულებ|შესყიდვის ფასი|შიდა კოდი|ინვოისი|\bsupplier\b|\bvendor\b|\binvoice\b|\bwholesale cost\b)/iu.test(value);
  const name = reviewed.name?.join(" ") || b.name;
  const description = reviewed.description?.join("\n") ?? b.description;
  if (!publicText(b.slug) || !publicText(b.name)) return null;
  const factsReviewed = reviewed.facts !== undefined;
  const gallery = projectEditorialMedia(b, reviewed.photos, photoAssets, publicText, previews);
  return {
    id: b.id, legacy_wp_id: b.legacy_wp_id, slug: b.slug, visible: true,
    name: publicText(name) ? name : b.name,
    description: publicText(description) ? description : "",
    subtitle: !factsReviewed && b.subtitle && publicText(b.subtitle) ? b.subtitle : null, name_legacy: null,
    category: b.category, product_type: b.product_type, brand: b.brand, model: b.model, variant_group: null,
    price: { currency: "GEL", base: basePrice, promo: null },
    availability: { status: available === null ? "confirm_with_store" : available > 0 ? "in_stock" : "out_of_stock", available_to_sell: available },
    attributes: factsReviewed ? {} : Object.fromEntries(Object.entries(b.attributes).filter(([key,v]) =>
      publicText(key) && (typeof v === "boolean" || publicText(v)))),
    specs: factsReviewed ? projectEditorialSpecs(b, reviewed.facts!, editorialText)
      : b.specs.filter(s => publicText(s.label) && publicText(s.value)).map(({key,label,value,num,num_max,unit}) =>
        ({key,label,value,num,num_max,unit})),
    features: factsReviewed ? [] : b.features.filter(publicText),
    kit: reviewed.kit?.filter(editorialText) ?? [],
    editorial_links: projectEditorialLinks(reviewed.links ?? []).filter(link => link.product_id !== b.id),
    compatibility: null, relations: [], videos: [], codes: {},
    ...gallery,
    data_quality: { score: b.data_quality.score, issues: b.data_quality.issues }
  };
}

/**
 * Owner decision 2026-12-09: the reviewer's latest card is the most current information about the
 * pilot assortment. "Temporarily unavailable" is out of stock and cannot be ordered from the showcase,
 * whatever the (imported, artificial) balance says, until a later review marks it available again.
 * The stock ledger itself is not touched.
 */
export function shownAvailability(assortment: string | null, available: number | null) {
  return assortment === "TEMP_OUT" ? 0 : available;
}
/** Stock and order eligibility use the same store, pool, vocabulary and editorial projection. */
export async function readShowcaseRows(tx: DbExecutor, storeKey: string, externalIds?: string[]) {
  if (!enabledShowcaseStore(storeKey)) throw new AppError("NOT_FOUND", "Showcase unavailable.");
  const rows = await tx.execute<{ assigned_category: string | null; baseline: Baseline; approved_fields: ReviewedFields; eligible: boolean;
    sku_id: string; allocation_id: string | null; pool_id: string | null; available: number | null; changed_at: string;
    price_id: string | null; price_kind: "SET" | "WITHDRAWN" | null; price_minor: number | null;
    price_currency: string | null; price_vat: boolean | null; assortment: string | null; photo_asset_keys: Record<string, string>; photo_previews: Record<string, Preview> }>(sql`
    SELECT v.baseline, v.approved_fields, v.sku_id, a.id AS allocation_id, pool.id AS pool_id,
      c.key AS assigned_category,
      CASE WHEN NOT s.is_composed_bundle AND s.identity_confidence <> 'CONFLICT' THEN ab.available_to_sell END AS available,
      GREATEST(s.updated_at, v.reviewed_at, ab.updated_at, price.set_at) AS changed_at,
      price.id AS price_id, price.kind AS price_kind, price.base_price_minor AS price_minor,
      price.currency AS price_currency, price.vat_included AS price_vat, f.response->>'assortment' AS assortment,
      COALESCE(review_photos.asset_keys, '{}'::jsonb) AS photo_asset_keys,
      COALESCE(review_photos.previews, '{}'::jsonb) AS photo_previews,
      s.lifecycle_state <> 'ARCHIVED' AND v.baseline->'visible' = 'true'::jsonb
      AND (f.response->>'assortment') IS DISTINCT FROM 'DISCONTINUED'
      AND (${storeKey === process.env.KHIDI_SHOWCASE_STOREFRONT_KEY} OR EXISTS (
        SELECT 1 FROM storefront_listings listing WHERE listing.storefront_id=st.id AND listing.sku_id=s.id AND listing.enabled
      ))
      AND NOT EXISTS (SELECT 1 FROM storefront_canonical_activations ca
        WHERE ca.storefront_id=st.id AND ca.sku_id=s.id) AS eligible
    FROM catalog_v1_editorial v JOIN skus s ON s.id = v.sku_id
    LEFT JOIN categories c ON c.id=s.category_id AND s.category_assigned_at IS NOT NULL
      AND NOT c.is_unclassified AND c.archived_at IS NULL
    JOIN storefronts st ON st.key = ${storeKey} AND st.active
    LEFT JOIN stock_pools pool ON pool.id = st.availability_pool_id AND pool.active
    LEFT JOIN allocations a ON a.sku_id = s.id AND a.storefront_id = st.id AND a.pool_id = pool.id
    LEFT JOIN allocation_balances ab ON ab.allocation_id = a.id
    LEFT JOIN catalog_feedback_entries f ON f.id = v.submission_id
    LEFT JOIN LATERAL (
      SELECT id, kind, base_price_minor, currency, vat_included, set_at
      FROM storefront_prices WHERE sku_id = s.id AND storefront_id = st.id
      ORDER BY set_at DESC, id DESC LIMIT 1
    ) price ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_object_agg(ph.id::text, ph.asset_key) FILTER (
        WHERE ph.source_url NOT LIKE 'review:%' AND ph.asset_key ~ '^[a-f0-9]{16}$'
      ) AS asset_keys,
      jsonb_object_agg(ph.id::text, jsonb_build_object('sha256', trim(ph.preview_sha256),
        'key', ph.preview_key, 'version', ph.preview_version, 'origin', COALESCE(ph.audit->>'origin',''))) AS previews
      FROM catalog_review_photo_links link
      JOIN catalog_review_photos ph ON ph.id=link.photo_id AND ph.batch_id=link.batch_id
      WHERE link.product_id=v.review_id
        AND (v.approved_fields->'photos') ? ph.id::text
        AND COALESCE(ph.audit->>'origin','') IN ('','UPLOAD','ADJUSTED','AI_EDIT','COMPOSITION')
        AND NOT EXISTS (
          SELECT 1 FROM catalog_review_photo_work w JOIN catalog_review_photo_test_resets r
          ON r.product_id=w.product_id AND r.actor_id=w.actor_id
          WHERE w.product_id=link.product_id AND w.photo_id=link.photo_id
            AND w.kind IN ('UPLOAD','ACCEPT') AND w.created_at<=r.cutoff_at
        )
    ) review_photos ON v.approved_fields ? 'photos'
    ${externalIds ? sql`WHERE v.external_id IN (${sql.join(externalIds.map(id => sql`${id}`), sql`, `)})` : sql``}
    ORDER BY v.external_id`);
  const terms = await getCanonicalConfidentialTerms(tx);
  return rows.rows.map(row => {
    // Only a never-priced pilot item may inherit the imported historical amount.
    // A withdrawal is an explicit decision and must never revive that amount.
    const basePrice = row.price_id === null ? (storeKey === process.env.KHIDI_SHOWCASE_STOREFRONT_KEY ? row.baseline.price.base : null)
      : row.price_kind === "SET" && row.price_currency === "GEL" && (row.price_minor ?? 0) > 0
        ? row.price_minor! / 100 : null;
    const shown = shownAvailability(row.assortment, row.available);
    return { ...row, shown_available: shown, product: row.eligible
      ? projectShowcaseProduct(row.baseline, row.approved_fields, terms, shown, basePrice, row.photo_asset_keys, row.photo_previews) : null };
  });
}

async function readShowcaseCatalog(db: DbExecutor, authenticatedStoreKey: string, filterLinks = true) {
  if (!enabledShowcaseStore(authenticatedStoreKey)) {
    throw new AppError("NOT_FOUND", "Showcase unavailable.");
  }
  return db.transaction(async tx => {
    const source = (await tx.execute<{ metadata: CatalogMetadata; created_at: string }>(
      sql`SELECT metadata, created_at FROM catalog_v1_source`
    )).rows[0];
    if (!source) throw new AppError("PRECONDITION_FAILED", "Catalog source has not been imported.");
    const rows = await readShowcaseRows(tx, authenticatedStoreKey);
    const { schema_version, categories, product_types, brands, attribute_vocabulary,
      spec_vocabulary, quality_issue_labels } = source.metadata;
    const products = rows.flatMap(row => row.product
      ? [{ ...row.product, category: row.assigned_category ?? row.product.category }] : []);
    const visibleIds = new Set(products.map(product => product.id));
    if (filterLinks) for (const product of products) product.editorial_links = product.editorial_links.filter(link => visibleIds.has(link.product_id));
    const generated = rows.reduce((latest,row) => Math.max(latest, new Date(row.changed_at).getTime()),
      new Date(source.created_at).getTime());
    return { schema_version, generated_at: new Date(generated).toISOString(),
      source: { kind: "khidi_api", mode: "showcase", orders: "staff_reservation" }, categories, product_types, brands,
      attribute_vocabulary, spec_vocabulary, quality_issue_labels, products };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

/** Only bytes of a selected, visible pilot gallery are released to its own authenticated store.
 * No photo UUID, private path, storage URL or raw original is part of the public contract.
 */
export async function readShowcasePhoto(db: DbExecutor, storeKey: string, externalId: string, sha256: string,
  storage?: Pick<MediaStorage, "readPrivate">) {
  if (!/^at-[1-9]\d{0,15}$/.test(externalId) || !photoDigest.test(sha256)) {
    throw new AppError("NOT_FOUND", "Photo unavailable.");
  }
  const [row] = await readShowcaseRows(db, storeKey, [externalId]);
  if (!row?.product?.reviewed_gallery?.some(photo => photo.file === "reviewed/" + sha256 + ".webp")) {
    throw new AppError("NOT_FOUND", "Photo unavailable.");
  }
  const preview = Object.values(row.photo_previews).find(photo => photo.sha256 === sha256);
  if (!preview) throw new AppError("NOT_FOUND", "Photo unavailable.");
  const bytes = await (storage ?? getMediaStorage()).readPrivate(preview.key, sha256, preview.version ?? undefined);
  if (bytes.byteLength < 12 || bytes.byteLength > maximumPhotoBytes ||
      Buffer.from(bytes.subarray(0,4)).toString("ascii") !== "RIFF" ||
      Buffer.from(bytes.subarray(8,12)).toString("ascii") !== "WEBP") {
    throw new AppError("PRECONDITION_FAILED", "Photo unavailable.");
  }
  return bytes;
}


/** One scoped snapshot, with an irreversible per-SKU choice of data source. */
export async function storefrontHybridShowcase(db:DbExecutor,storeKey:string) {
  if (!enabledShowcaseStore(storeKey)) throw new AppError("NOT_FOUND","Showcase unavailable.");
  return db.transaction(async tx=>{
    const [store]=(await tx.execute<{id:string}>(sql`SELECT id FROM storefronts WHERE key=${storeKey} AND active`)).rows;
    if(!store) throw new AppError("NOT_FOUND","Showcase unavailable.");
    const activations=await readCanonicalActivations(tx,store.id);
    const legacy=await readShowcaseCatalog(tx,storeKey,false);
    const canonical=await readCanonicalCatalog(tx,store.id);
    const byId=new Map(activations.map(a=>[a.external_id,a]));
    const privateTerms=await getCanonicalConfidentialTerms(tx);
    const canonicalProducts=canonical.products.flatMap(p=>{
      const activated=byId.get(p.id);
      if(!activated || !p.canonical_active || !p.canonical_gallery?.length ||
        !isPublicCanonicalText(activated.slug) || findConfidentialPhrase(activated.slug,privateTerms)) return [];
      // The URL is frozen at handover. Store-local files replace remote URLs.
      return [{...p,slug:activated.slug,catalog_origin:"canonical" as const,media:p.canonical_gallery.map(m=>({...m}))}];
    });
    const visible=new Set([...legacy.products.map(p=>p.id),...canonicalProducts.map(p=>p.id)]);
    const products=[
      ...legacy.products.map(p=>({...p,editorial_links:p.editorial_links.filter(l=>visible.has(l.product_id))})),
      ...canonicalProducts.map(p=>({...p,relations:p.relations.filter(l=>visible.has(l.product_id))}))
    ];
    if(new Set(products.map(p=>p.slug)).size!==products.length || visible.size!==products.length)
      throw new AppError("PRECONDITION_FAILED","Catalog identity conflict.");
    const generated=Math.max(Date.parse(legacy.generated_at),Date.parse(canonical.generated_at),
      ...activations.map(a=>new Date(a.activated_at).getTime()));
    return {...canonical,...await publicCatalogDetails(tx, canonical, products, new Date(generated).toISOString()),
      source:{...legacy.source,transition:"canonical_v1",canonical_activated_ids:activations.map(a=>a.external_id)}};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}

export async function storefrontShowcase(db:DbExecutor, storeKey:string) {
  return db.transaction(async tx=>{
    const base=await readShowcaseCatalog(tx,storeKey);
    return {...base,...await publicCatalogDetails(tx, base, base.products, base.generated_at)};
  },{isolationLevel:"repeatable read",accessMode:"read only"});
}
