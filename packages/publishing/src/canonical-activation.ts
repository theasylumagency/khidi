import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";
import type { CatalogMetadata } from "@khidi/products/catalog-v1";
import { executeIdempotent, withDomainTransaction } from "@khidi/domain";
import { acquireDomainLocks, IDENTITY_CATALOG_LOCK } from "@khidi/domain/locking";
import { AppError } from "@khidi/shared";
import { z } from "zod";
import { canonicalExternalId, eligibleCanonicalProducts } from "./canonical-eligibility.ts";
import { canonicalPhotoPlan } from "./canonical-photo.ts";

export const canonicalActivationSchema = z.object({
  action: z.literal("activate_canonical"),
  productId: z.string().max(40).regex(/^(?:at-[1-9]\d{0,15}|p-[a-f0-9]{32})$/),
  gallery: z.array(z.string().regex(/^canonical\/[a-f0-9]{64}\.webp$/)).min(1).max(32)
}).strict();
type Principal = { storefrontId:string; apiKeyId:string };
export type CanonicalActivation = { sku_id:string; external_id:string; slug:string; activated_at:Date|string };

export async function readCanonicalActivations(db:DbExecutor,storeId:string) {
  return (await db.execute<CanonicalActivation>(sql`SELECT sku_id,external_id,slug,activated_at
    FROM storefront_canonical_activations WHERE storefront_id=${storeId} ORDER BY external_id`)).rows;
}

/** Recheck the same publication eligibility and exact delivery plan used by the canonical feed. */
export async function readCanonicalCandidate(db:DbExecutor,storeId:string,externalId:string) {
  const [source]=(await db.execute<{types:CatalogMetadata["product_types"]}>(sql`
    SELECT metadata->'product_types' AS types FROM catalog_v1_source`)).rows;
  if (!source) return null;
  for await (const {row,publicProduct,publicText} of eligibleCanonicalProducts(db,storeId,source.types,externalId)) {
    if (canonicalExternalId(row.sku_id,row.external_id)!==externalId) continue;
    const gallery=await canonicalPhotoPlan(db,row.sku_id,publicProduct.media);
    if (gallery?.length) return {row,publicProduct,publicText,gallery};
  }
  return null;
}

/** The paired receiver acknowledges the exact locally prepared gallery. No change to READY, price or stock. */
export async function activateCanonical(db:DbExecutor,p:Principal,key:string,input:z.infer<typeof canonicalActivationSchema>) {
  return executeIdempotent(db,{scope:"canonical-activation:"+p.storefrontId,idempotencyKey:key,payload:input},async tx =>
    withDomainTransaction(tx,{storefrontId:p.storefrontId,principalType:"STOREFRONT_SERVICE",principalId:p.apiKeyId},async ctx=>{
      await acquireDomainLocks(ctx.tx,{sharedAdvisoryKeys:[IDENTITY_CATALOG_LOCK]});
      const [store]=(await ctx.tx.execute<{key:string}>(sql`SELECT key FROM storefronts
        WHERE id=${p.storefrontId} AND active`)).rows;
      if (!store || store.key!==process.env.KHIDI_SHOWCASE_STOREFRONT_KEY) throw new AppError("NOT_FOUND","Showcase unavailable.");
      const [target]=(await ctx.tx.execute<{sku_id:string;legacy_slug:string|null}>(sql`
        SELECT s.id AS sku_id,v.baseline->>'slug' AS legacy_slug FROM skus s
        LEFT JOIN catalog_v1_items v ON v.sku_id=s.id
        WHERE COALESCE(v.external_id,'p-'||replace(s.id::text,'-',''))=${input.productId}`)).rows;
      if (!target) throw new AppError("PRECONDITION_FAILED","Product is not ready for handover.");
      await acquireDomainLocks(ctx.tx,{skuIds:[target.sku_id]});
      const [already]=(await ctx.tx.execute<{external_id:string}>(sql`SELECT external_id
        FROM storefront_canonical_activations WHERE storefront_id=${p.storefrontId} AND sku_id=${target.sku_id}`)).rows;
      if (already?.external_id===input.productId) return {status:200,body:{activated:true}};
      if (already) throw new AppError("PRECONDITION_FAILED","Product identity changed.");
      const candidate=await readCanonicalCandidate(ctx.tx,p.storefrontId,input.productId);
      if (!candidate || candidate.row.sku_id!==target.sku_id ||
        JSON.stringify(candidate.gallery.map(m=>m.file))!==JSON.stringify(input.gallery))
        throw new AppError("PRECONDITION_FAILED","The canonical gallery changed or is not publishable.");
      const slug=target.legacy_slug ?? candidate.publicProduct.slug;
      if (!/^[a-z0-9-]+$/.test(slug) || !candidate.publicText(slug))
        throw new AppError("PRECONDITION_FAILED","Unsafe public address.");
      // All historical URLs remain reserved to their original product, even when hidden.
      const collision=await ctx.tx.execute(sql`SELECT 1 FROM catalog_v1_items
        WHERE baseline->>'slug'=${slug} AND sku_id<>${target.sku_id} LIMIT 1`);
      if (collision.rows.length) throw new AppError("PRECONDITION_FAILED","Public address already belongs to another product.");
      const inserted=await ctx.tx.execute(sql`INSERT INTO storefront_canonical_activations
        (storefront_id,sku_id,external_id,slug) VALUES (${p.storefrontId},${target.sku_id},${input.productId},${slug})
        ON CONFLICT DO NOTHING RETURNING sku_id`);
      if (!inserted.rows.length) throw new AppError("PRECONDITION_FAILED","Product identity or public address conflict.");
      await ctx.recordAudit({action:"STOREFRONT_CANONICAL_ACTIVATED",entityType:"sku",entityId:target.sku_id,
        after:{storefrontId:p.storefrontId,externalId:input.productId,slug}});
      await ctx.emitOutboxEvent({eventType:"PRODUCT_UPDATED",aggregateType:"sku",aggregateId:target.sku_id,
        storefrontId:p.storefrontId,payload:{canonicalActivated:true},consumers:["storefront:"+p.storefrontId]});
      return {status:200,body:{activated:true}};
    }));
}
