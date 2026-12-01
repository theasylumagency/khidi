import { sql } from "drizzle-orm";
import type { DbExecutor, MediaDerivative } from "@khidi/db";
import { getMediaStorage } from "@khidi/media";
import type { MediaStorage } from "@khidi/media/storage";
import { AppError } from "@khidi/shared";
import { storefrontProduct } from "./storefront-api.ts";

type PublicMedia = Awaited<ReturnType<typeof storefrontProduct>>["media"];
type GalleryItem = { file: string; role: "main" | "gallery"; position: number; width: number };
const sha = /^[a-f0-9]{64}$/;
const maxBytes = 8 * 1024 * 1024;

/** Match only current published WebP copies to their immutable master derivative. */
async function selectedDerivatives(db: DbExecutor, skuId: string, media: PublicMedia) {
  const rows = await db.execute<{object_key: string; sha256: string; width: number; derivatives: Record<string,MediaDerivative>}>(sql`
    SELECT p.object_key,p.sha256,p.width,m.derivatives_json AS derivatives
    FROM image_publications p JOIN product_images i ON i.id=p.image_id
    JOIN image_master_versions m ON m.image_id=i.id AND m.version=p.master_version
    WHERE p.sku_id=${skuId} AND p.status='PUBLISHED' AND p.format='webp'
      AND i.status='VERIFIED' AND i.usage='PUBLIC' AND p.master_version=i.master_version`);
  const byName = new Map(rows.rows.map(row => [row.object_key,row]));
  const ordinals = new Map<number, { main: boolean; derivative?: MediaDerivative }>();
  for (const item of media) {
    const filename = new URL(item.url).pathname.split("/").at(-1)!;
    const ordinal = Number(/-([1-9]\d*)-(?:400|800|1600)\.(?:webp|avif)$/.exec(filename)?.[1]);
    if (!ordinal) return null;
    const current = ordinals.get(ordinal) ?? {main: item.role === "MAIN"};
    ordinals.set(ordinal,current);
    if (item.format !== "webp") continue;
    const row = byName.get(filename);
    if (!row || row.width !== item.width || !sha.test(row.sha256)) continue;
    const derivative = Object.values(row.derivatives).find(d => d.sha256 === row.sha256 && d.width === row.width &&
      d.format === "webp" && d.contentType === "image/webp" && d.bytes > 0 && d.bytes <= maxBytes);
    if (derivative && (!current.derivative || current.derivative.width < derivative.width)) current.derivative = derivative;
  }
  const ordered = [...ordinals.entries()].sort(([a],[b])=>a-b).map(([,v])=>v);
  if (!ordered.length || ordered.length > 32 || !ordered[0]!.main || ordered.some(v=>!v.derivative)) return null;
  return ordered.map(v=>v.derivative!);
}

export async function canonicalPhotoPlan(db: DbExecutor, skuId: string, media: PublicMedia): Promise<GalleryItem[] | null> {
  const derivatives = await selectedDerivatives(db,skuId,media);
  return derivatives?.map((d,index)=>({ file: "canonical/" + d.sha256 + ".webp", width: d.width,
    role: index === 0 ? "main" : "gallery", position: index+1 })) ?? null;
}

/** Scoped binary delivery. Public product projection is rechecked on every request. */
export async function readCanonicalPhoto(db: DbExecutor, storeId: string, externalId: string, digest: string,
  storage?: Pick<MediaStorage,"readPrivate">) {
  if (!/^(?:at-[1-9]\d{0,15}|p-[a-f0-9]{32})$/.test(externalId) || !sha.test(digest)) throw new AppError("NOT_FOUND","Photo unavailable.");
  const derivative = await db.transaction(async tx => {
    const [row] = (await tx.execute<{sku_id:string}>(sql`SELECT s.id AS sku_id FROM skus s
      LEFT JOIN catalog_v1_editorial v ON v.sku_id=s.id
      LEFT JOIN catalog_feedback_entries f ON f.id=v.submission_id
      JOIN storefront_listings l ON l.sku_id=s.id AND l.enabled AND l.storefront_id=${storeId}
      WHERE COALESCE(v.external_id,'p-' || replace(s.id::text,'-',''))=${externalId} AND s.lifecycle_state='READY'
        AND (f.response->>'assortment') IS DISTINCT FROM 'DISCONTINUED'`)).rows;
    if (!row) throw new AppError("NOT_FOUND","Photo unavailable.");
    const product = await storefrontProduct(tx,storeId,row.sku_id,"ka");
    const plan = await selectedDerivatives(tx,row.sku_id,product.media);
    const match = plan?.find(d=>d.sha256===digest);
    if (!match) throw new AppError("NOT_FOUND","Photo unavailable.");
    return match;
  },{isolationLevel:"repeatable read",accessMode:"read only"});
  const bytes = await (storage ?? getMediaStorage()).readPrivate(derivative.key,digest,derivative.versionId);
  if (bytes.byteLength !== derivative.bytes || bytes.byteLength > maxBytes || bytes.byteLength < 12 ||
    Buffer.from(bytes.subarray(0,4)).toString("ascii") !== "RIFF" || Buffer.from(bytes.subarray(8,12)).toString("ascii") !== "WEBP") {
    throw new AppError("PRECONDITION_FAILED","Photo unavailable.");
  }
  return bytes;
}
