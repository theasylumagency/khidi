import { and, eq, inArray, sql } from "drizzle-orm";
import { bundleComponents, fulfillmentRequests, imagePublications, outboxEvents, productImages, reservations, storefrontListings, storefronts, type DbExecutor } from "@khidi/db";
import { AppError } from "@khidi/shared";
import { storefrontProduct } from "./storefront-api.ts";
type Event=typeof outboxEvents.$inferSelect;
export const catalogEventTypes=["PRODUCT_APPROVED","PRODUCT_UPDATED","PRODUCT_ARCHIVED","LISTING_CHANGED","PRICE_CHANGED","STOCK_CHANGED","ONLINE_AVAILABILITY_SET","IMAGE_UPDATED","IMAGE_PUBLICATION_CHANGED","EVIDENCE_UPDATED","CATALOG_FEEDBACK_SUBMITTED","CATALOG_FEEDBACK_TRANSFERRED"];
/** Review events name a feedback entry, not a SKU; ADR-025 transfers amend an entry like a submission. */
export const feedbackEventTypes=["CATALOG_FEEDBACK_SUBMITTED","CATALOG_FEEDBACK_TRANSFERRED"];

export const categoryRefresh = (event: Event) =>
  event.eventType === "PRODUCT_UPDATED" && event.aggregateType === "category";

/** Categories are common to all stores. A refresh never contains a category ID or a SKU.
 * Exclude unconfigured hooks and stores with no current service credential.
 */
export async function categoryTargets(db: DbExecutor, event: Event, recipient?: string) {
  return db.select({ id: storefronts.id }).from(storefronts).where(and(
    eq(storefronts.active, true),
    recipient ? eq(storefronts.id, recipient) : undefined,
    event.storefrontId ? eq(storefronts.id, event.storefrontId) : undefined,
    sql`${storefronts.webhookUrl} IS NOT NULL AND ${storefronts.webhookSecretEncrypted} IS NOT NULL`,
    sql`EXISTS (SELECT 1 FROM storefront_api_keys k WHERE k.storefront_id = ${storefronts.id}
      AND k.active AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now()))`
  ));
}

/** Internal payload is used only to locate records, never forwarded to a consumer. */
export async function eventProductIds(db:DbExecutor,event:Event) {
  let ids:string[]=[];
  if(feedbackEventTypes.includes(event.eventType)) {
    const mapped=await db.execute<{sku_id:string}>(sql`SELECT sku_id FROM catalog_v1_editorial WHERE submission_id=${event.aggregateId}`);
    ids=mapped.rows.map(row=>row.sku_id);
  } else if(["sku","product"].includes(event.aggregateType))ids=[event.aggregateId];
  else if(typeof event.payloadJson.skuId==="string" && /^[a-f0-9-]{36}$/i.test(event.payloadJson.skuId))ids=[event.payloadJson.skuId];
  else if(event.aggregateType==="storefront_listing")ids=(await db.select({id:storefrontListings.skuId}).from(storefrontListings).where(eq(storefrontListings.id,event.aggregateId))).map((r)=>r.id);
  else if(event.aggregateType==="product_image")ids=(await db.select({id:productImages.skuId}).from(productImages).where(eq(productImages.id,event.aggregateId))).flatMap((r)=>r.id ? [r.id] : []);
  else if(event.aggregateType==="image_publication")ids=(await db.select({id:imagePublications.skuId}).from(imagePublications).where(eq(imagePublications.id,event.aggregateId))).map((r)=>r.id);
  if(!ids.length)return [];
  const bundles=await db.select({id:bundleComponents.bundleSkuId}).from(bundleComponents).where(inArray(bundleComponents.componentSkuId,ids));
  return [...new Set([...ids,...bundles.map((r)=>r.id)])];
}
/** The designated pilot reads its mapped historical assortment, not READY listings.
 * Include archived/discontinued items here so removal also invalidates the local copy.
 * Never expose the underlying review or product record in this signal.
 */
export async function pilotCatalogEventTarget(db:DbExecutor,event:Event,ids:string[]) {
  const key=process.env.KHIDI_SHOWCASE_STOREFRONT_KEY;
  if(!key || !ids.length)return null;
  const [store]=await db.select({id:storefronts.id}).from(storefronts).where(and(eq(storefronts.key,key),eq(storefronts.active,true),
    event.storefrontId ? eq(storefronts.id,event.storefrontId) : undefined));
  if(!store)return null;
  const mapped=await db.execute<{sku_id:string}>(sql`SELECT sku_id FROM catalog_v1_items WHERE sku_id IN (${sql.join(ids.map(id=>sql`${id}`),sql`, `)}) LIMIT 1`);
  return mapped.rows.length ? store.id : null;
}
export async function projectWebhook(db:DbExecutor,event:Event,storefrontId:string) {
  if(event.storefrontId && event.storefrontId!==storefrontId)return null;
  let data:Record<string,unknown>|null=null;
  if(event.eventType==="SHIPMENT_CHANGED" && event.storefrontId===storefrontId && typeof event.payloadJson.request==="string"){
    const result=await db.select({id:fulfillmentRequests.id}).from(fulfillmentRequests)
      .where(and(eq(fulfillmentRequests.id,event.payloadJson.request),eq(fulfillmentRequests.storefrontId,storefrontId)));
    if(result[0]) data={fulfillmentRequestId:result[0].id};
  } else if(event.aggregateType==="fulfillment_request") {
    const [r]=await db.select().from(fulfillmentRequests).where(and(eq(fulfillmentRequests.id,event.aggregateId),eq(fulfillmentRequests.storefrontId,storefrontId)));
    if(r) {
      const statuses=["REQUESTED","PICKING","PICKED","ACTION_REQUIRED","HANDED_OVER","CANCELLED"];
      const status=String(event.payloadJson.status??"");
      const confirmation=event.payloadJson.confirmation;
      data={fulfillmentRequestId:r.id,reservationId:r.reservationId,storefrontOrderRef:r.storefrontOrderRef,status:statuses.includes(status) ? status : r.status,
        ...(["SCAN","MANUAL","AUTO_ASSUMED"].includes(String(confirmation)) ? {confirmation} : {}),
        ...(["UNIT_LOST","RESERVATION_TIMEOUT","EXPIRED_WITH_STAGED_UNITS"].includes(String(event.payloadJson.reason)) ? {reason:event.payloadJson.reason} : {})};
    }
  } else if(event.aggregateType==="reservation") {
    const [r]=await db.select().from(reservations).where(and(eq(reservations.id,event.aggregateId),eq(reservations.storefrontId,storefrontId)));
    if(r) data={reservationId:r.id,storefrontOrderRef:r.storefrontOrderRef,status:["RESERVED","COMMITTED","HANDED_OVER","EXPIRED","RELEASED","CANCELLED"].includes(String(event.payloadJson.status)) ? event.payloadJson.status : r.status,
      expiresAt:r.expiresAt.toISOString(),...(event.payloadJson.confirmation==="AUTO_ASSUMED" ? {confirmation:"AUTO_ASSUMED"} : {})};
  } else if (categoryRefresh(event)) {
    if ((await categoryTargets(db, event, storefrontId)).length) data = { refresh: true };
  } else if(catalogEventTypes.includes(event.eventType)) {
    const ids=await eventProductIds(db,event);
    if(await pilotCatalogEventTarget(db,event,ids)===storefrontId) data={refresh:true};
    else if(ids.length && !feedbackEventTypes.includes(event.eventType)) {
      const own=await db.select({id:storefrontListings.skuId}).from(storefrontListings).where(and(eq(storefrontListings.storefrontId,storefrontId),inArray(storefrontListings.skuId,ids)));
      const products=[];
      for(const {id} of own) for(const locale of ["ka","en"]) {
        try {products.push(await storefrontProduct(db,storefrontId,id,locale));}
        catch(e){if(!(e instanceof AppError) || e.code!=="NOT_FOUND")throw e;products.push({skuId:id,locale,unpublished:true});}
      }
      if(products.length)data={products};
    }
  }
  // v1 consumers understand a product refresh. Keep transfer details internal to the audit/outbox.
  const type=event.eventType==="CATALOG_FEEDBACK_TRANSFERRED" ? "PRODUCT_UPDATED" : event.eventType;
  return data ? {id:event.id,schemaVersion:1,type,occurredAt:event.createdAt.toISOString(),data} : null;
}
