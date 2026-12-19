import { acknowledgeAddress,requestDeliveryChange } from "@khidi/fulfillment/delivery-changes";
import { enabledShowcaseStore } from "@khidi/shared";
import { acceptDeliveryReceipt,verifyDriverContact,publicShipmentSnapshot } from "@khidi/fulfillment/shipments";
import { readPaymentRouting } from "@khidi/fulfillment/payment-routing";
import { storefrontTariff, storefrontDestinations } from "@khidi/fulfillment/zone-publication";
import { pickupPoints } from "@khidi/fulfillment/delivery-tariff";
import { NextResponse } from "next/server";
import { type DbExecutor, getDb } from "@khidi/db";
import { consumeStorefrontRateLimit, verifyStorefrontServiceCredential } from "@khidi/auth";
import { activateCanonical, canonicalActivationSchema, readShowcasePhoto, storefrontShowcase, storefrontHybridShowcase } from "@khidi/publishing/showcase";
import { readCanonicalPhoto, storefrontCatalogV1 } from "@khidi/publishing/catalog-v1";
import { storefrontProduct, storefrontProducts } from "@khidi/publishing/storefront-api";
import { settleShowcaseCard, decideShowcasePayment, confirmOrder, releaseOrder, reserveOrder, reserveShowcaseOrder } from "@khidi/fulfillment";
import { expireDueShowcaseReservations, cancelStorefrontFulfillment, ensureStorefrontFulfillment, getStorefrontFulfillment } from "@khidi/fulfillment/storefront-api";
import { extendReservation, parseInput } from "@khidi/reservations";
import { AppError } from "@khidi/shared";
import { z } from "zod";
import { readBoundedJson } from "@khidi/shared/input-limits";
import { assertStorefrontRequestHost, verifiedProxyClientIp } from "./host-isolation.ts";
import { apiCommands, collectionQuerySchema, storefrontOpenApi } from "./storefront-contracts.ts";
export const apiJson=(body:unknown,status=200,headers:Record<string,string>={})=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...headers}});
export function storefrontApiError(error:unknown) {
  if(error instanceof AppError) {
    const retry=error.details?.retryAfter;
    const status=typeof retry==="number" ? 429 : ({UNAUTHORIZED:401,FORBIDDEN:403,NOT_FOUND:404,VALIDATION_ERROR:400,PAYLOAD_TOO_LARGE:413,CONFLICT:409,IDEMPOTENCY_CONFLICT:409,PRECONDITION_FAILED:409,INVARIANT_VIOLATION:409,RECENT_AUTH_REQUIRED:403}[error.code]);
    return apiJson({error:status===429 ? "RATE_LIMITED" : error.code},status,typeof retry==="number" ? {"Retry-After":String(retry)} : {});
  }
  return apiJson({error:error instanceof SyntaxError ? "VALIDATION_ERROR" : "UNAVAILABLE"},error instanceof SyntaxError ? 400 : 503);
}
async function readJson(request:Request) {
  if(request.headers.get("content-type")?.split(";")[0]!=="application/json") throw new AppError("VALIDATION_ERROR","JSON required.");
  return readBoundedJson(request,65536);
}
export async function handleStorefrontApi(request:Request,params:{store:string;resource:string[]},
  verify:typeof verifyStorefrontServiceCredential,db:DbExecutor=getDb()) {
  try {
    assertStorefrontRequestHost(request);
    const authorization=request.headers.get("authorization")??"";
    if(!/^Bearer [^\s]{20,200}$/.test(authorization))throw new AppError("UNAUTHORIZED","Credential required.");
    const credential=await verify(db,{requestedStorefrontKey:params.store,rawApiKey:authorization.slice(7),clientIp:verifiedProxyClientIp(request)});
    await consumeStorefrontRateLimit(db,credential);
    const principal={type:"STOREFRONT_SERVICE" as const,storefrontId:credential.storefrontId,apiKeyId:credential.apiKeyId};
    const path=params.resource,resource=path[0],id=path[1];
    const url=new URL(request.url);
    if(new Set(url.searchParams.keys()).size!==[...url.searchParams.keys()].length)throw new AppError("VALIDATION_ERROR","Repeated query key.");
    // The existing exact-match showcase proxy route also carries authenticated photo reads.
    if (request.method === "GET" && resource === "showcase" && path.length === 1 && url.searchParams.has("photo")) {
      if (url.searchParams.size !== 2 || !url.searchParams.has("product")) throw new AppError("VALIDATION_ERROR", "Unexpected query parameters.");
      const bytes = await readShowcasePhoto(db, credential.storefrontKey, url.searchParams.get("product")!, url.searchParams.get("photo")!);
      return new Response(new Uint8Array(bytes), { headers: {
        "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"
      } });
    }
    if (request.method === "GET" && resource === "catalog" && path.length === 1 && url.searchParams.has("photo")) {
      if (url.searchParams.size !== 2 || !url.searchParams.has("product")) throw new AppError("VALIDATION_ERROR", "Unexpected query parameters.");
      const bytes = await readCanonicalPhoto(db, credential.storefrontId, url.searchParams.get("product")!, url.searchParams.get("photo")!);
      return new Response(new Uint8Array(bytes), { headers: {
        "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"
      } });
    }
    if (request.method === "GET" && resource === "showcase" && path.length === 1 && url.searchParams.has("mode")) {
      if (url.searchParams.size !== 1 || url.searchParams.get("mode") !== "hybrid") throw new AppError("VALIDATION_ERROR", "Unexpected query parameters.");
      return apiJson(await storefrontHybridShowcase(db,credential.storefrontKey));
    }
    if (request.method === "GET" && resource === "showcase" && path.length === 1 && url.searchParams.size === 1 && url.searchParams.get("payments") === "routing")
      return apiJson(await readPaymentRouting(db, credential.storefrontId));
    if (request.method === "GET" && resource === "showcase" && path.length === 1 && url.searchParams.size === 1 && url.searchParams.get("delivery") === "tariff")
      return apiJson({...await storefrontTariff(db),pickupPoints:(await pickupPoints(db,credential.storefrontId)).map(({id,name,address,hours})=>({id,name,address,hours}))});
    if (request.method === "GET" && resource === "showcase" && path.length === 1 &&
        url.searchParams.size === 2 && url.searchParams.get("delivery") === "destinations" && url.searchParams.has("revision"))
      return apiJson(await storefrontDestinations(db,url.searchParams.get("revision")));
    if (request.method === "GET" && resource === "showcase" && path.length === 1 && url.searchParams.size === 1 && url.searchParams.has("shipments"))
      return apiJson(await publicShipmentSnapshot(db,parseInput(z.string().uuid(),url.searchParams.get("shipments")),credential.storefrontId));
    const query=parseInput(collectionQuerySchema,Object.fromEntries(url.searchParams));
    if(request.method==="GET") {
      if (resource === "showcase" && path.length === 1) {
        if (url.searchParams.size) throw new AppError("VALIDATION_ERROR", "Unexpected query parameters.");
        return apiJson(await storefrontShowcase(db, credential.storefrontKey));
      }
      if (resource === "catalog" && path.length === 1) {
        if (url.searchParams.size) throw new AppError("VALIDATION_ERROR","The full Georgian catalog accepts no query parameters.");
        return apiJson(await storefrontCatalogV1(db,credential.storefrontId));
      }
      if(resource==="openapi" && path.length===1)return apiJson(storefrontOpenApi());
      if(resource==="fulfillment-requests" && path.length===2)return apiJson(await getStorefrontFulfillment(db,principal,parseInput(z.string().max(36).uuid(),id)));
      if(["products","prices","stock"].includes(resource??"") && path.length<=2) {
        const data=id ? {items:[await storefrontProduct(db,credential.storefrontId,parseInput(z.string().max(36).uuid(),id),query.locale)],nextCursor:null} : await storefrontProducts(db,credential.storefrontId,query);
        if(resource==="products")return apiJson(id ? data.items[0] : data);
        const items=data.items.map((p)=>"unpublished" in p ? p : resource==="prices" ? {skuId:p.skuId,...(p.basePrice ? {basePrice:p.basePrice} : {priceUnavailable:true})} : {skuId:p.skuId,availableToSell:p.available_to_sell});
        return apiJson(id ? items[0] : {...data,items});
      }
    } else if(request.method==="POST") {
      if (enabledShowcaseStore(credential.storefrontKey) && resource === "reservations" && path.length === 1) {
        throw new AppError("FORBIDDEN", "Showcase stores cannot reserve stock.");
      }
      const key=parseInput(z.string().max(36).uuid(),request.headers.get("idempotency-key")),raw=await readJson(request);
      if(resource==="showcase" && path.length===1 && z.object({action:z.literal("address_applied")}).safeParse(raw).success)
        return apiJson(await acknowledgeAddress(db,principal,raw));
      if(resource==="showcase" && path.length===1 && z.object({action:z.literal("request_change")}).safeParse(raw).success)
        return apiJson(await requestDeliveryChange(db,principal,raw));
      if(resource==="showcase" && path.length===1 && z.object({action:z.literal("delivery_receipt")}).safeParse(raw).success)
        return apiJson(await acceptDeliveryReceipt(db,credential.storefrontId,raw));
      if(resource==="showcase" && path.length===1 && z.object({action:z.literal("driver_contact")}).safeParse(raw).success)
        return apiJson(await verifyDriverContact(db,credential.storefrontId,raw));
      if (resource === "showcase" && path.length === 1 && enabledShowcaseStore(credential.storefrontKey)) {
        const command = parseInput(z.object({action: z.enum(["reserve", "card_paid", "status", "cancel", "expire_due", "activate_canonical", "bank_commit", "bank_release", "bank_status"])}).passthrough(), raw);
        if (command.action === "activate_canonical") {
          const result = await activateCanonical(db,principal,key,parseInput(canonicalActivationSchema,raw));
          return apiJson(result.body,result.status);
        }
        if (command.action === "reserve") {
          const receipt = await reserveShowcaseOrder(db, principal, key, raw);
          const { bankConfirmation, ...body } = receipt.body;
          void bankConfirmation;
          return apiJson(body, receipt.status);
        }
        if (command.action === "bank_commit" || command.action === "bank_release" || command.action === "bank_status") {
          parseInput(z.object({ action: z.literal(command.action) }).strict(), raw);
          const result = await decideShowcasePayment(db, principal, key, command.action);
          return apiJson(result.body, result.status);
        }
        if (command.action === "card_paid") {
          const receipt = await settleShowcaseCard(db, principal, key, raw);
          return apiJson(receipt.body, receipt.status);
        }
        if (command.action === "expire_due") {
          parseInput(z.object({action: z.literal("expire_due")}).strict(), raw);
          return apiJson(await expireDueShowcaseReservations(db, principal));
        }
        const ref = parseInput(z.object({action: z.enum(["status", "cancel"]), fulfillmentRequestId: z.string().uuid()}).strict(), raw);
        if (ref.action === "cancel") {
          const result = await cancelStorefrontFulfillment(db, principal, key, {fulfillmentRequestId: ref.fulfillmentRequestId, reason: "STOREFRONT_CANCELLATION"});
          return apiJson(result.body, result.status);
        }
        await expireDueShowcaseReservations(db, principal, ref.fulfillmentRequestId);
        const current = await getStorefrontFulfillment(db, principal, ref.fulfillmentRequestId);
        return apiJson({ status: current.status, requiresReturnToShelf: current.requiresReturnToShelf });
      }
      let result;
      if(resource==="reservations" && path.length===1)result=await reserveOrder(db,principal,key,parseInput(apiCommands.reserve,raw));
      else if(resource==="reservations" && path.length===3) {
        const reservationId=parseInput(z.string().max(36).uuid(),id),action=path[2];
        if(action==="commit")result=await confirmOrder(db,principal,key,{...parseInput(apiCommands.commit,raw),reservationId});
        else if(action==="extend")result=await extendReservation(db,principal,key,{...parseInput(apiCommands.extend,raw),reservationId});
        else if(action==="release")result=await releaseOrder(db,principal,key,{...parseInput(apiCommands.release,raw),reservationId});
      } else if(resource==="fulfillment-requests" && path.length===1)result=await ensureStorefrontFulfillment(db,principal,key,parseInput(apiCommands.ensure,raw));
      else if(resource==="fulfillment-requests" && path.length===3 && path[2]==="cancel")result=await cancelStorefrontFulfillment(db,principal,key,{...parseInput(apiCommands.cancel,raw),fulfillmentRequestId:parseInput(z.string().max(36).uuid(),id)});
      if(result)return apiJson(result.body,result.status);
    }
    throw new AppError("NOT_FOUND","Not found.");
  }catch(error){return storefrontApiError(error);}
}
