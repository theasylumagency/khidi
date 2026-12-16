import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DbExecutor } from "@khidi/db";
import { withDomainTransaction } from "@khidi/domain";
import { parseInput,type StorefrontPrincipal } from "@khidi/reservations";
import { workflowCommand } from "@khidi/reservations/internal";
import { AppError } from "@khidi/shared";
import { assertFulfillmentOfficeAccess } from "./office.ts";

const uuid=z.string().uuid();
const submit=z.object({action:z.literal("request_change"),request:uuid,id:uuid,
  number:z.string().regex(/^[A-Z]{1,8}-\d{1,16}$/).optional(),kind:z.enum(["items","address","pickup","cancellation"]),source:z.enum(["customer","staff"]),
  destinationId:z.string().max(64).regex(/^[a-z0-9][a-z0-9-]*$/).optional()}).strict();
const review=z.object({op:z.literal("review_change"),request:uuid,id:uuid,revision:z.number().int().positive(),
  state:z.enum(["reviewing","contact","replacement","declined","approved"]),reason:z.string().trim().min(1).max(500)}).strict();
export type Change={id:string;kind:z.infer<typeof submit>["kind"];state:"applied"|"submitted"|z.infer<typeof review>["state"];revision:number};
export async function deliveryChanges(db:DbExecutor,request:string) {
  return (await db.execute(sql`select id,kind,state,revision from delivery_change_requests where request_id=${request} order by updated_at,id`)).rows as Change[];
}
export async function requestDeliveryChange(db:DbExecutor,p:StorefrontPrincipal,raw:unknown) {
  const input=parseInput(submit,raw);
  return withDomainTransaction(db,{storefrontId:p.storefrontId,principalType:"STOREFRONT_SERVICE",principalId:p.apiKeyId},async ctx=>{
    const order=await ctx.tx.execute(sql`select d.destination_key from fulfillment_requests f
      left join order_delivery_terms d on d.reservation_id=f.reservation_id
      where f.id=${input.request} and f.storefront_id=${p.storefrontId} for update of f`);
    if(!order.rowCount) throw new AppError("NOT_FOUND","Order not found.");
    // A street correction may keep the original terms. A different settlement
    // needs a separately agreed change, even if today's rates happen to coincide.
    const expected = input.kind === "address" ? order.rows[0]?.destination_key : null;
    if ((input.destinationId ?? null) !== expected) {
      throw new AppError("PRECONDITION_FAILED","The original delivery destination is required.");
    }
    const old=await ctx.tx.execute(sql`select id,kind,source from delivery_change_requests where request_id=${input.request} and id=${input.id}`);
    if(old.rows[0]?.kind===input.kind && old.rows[0]?.source===input.source) return {id:input.id};
    const added=await ctx.tx.execute(sql`insert into delivery_change_requests(id,request_id,kind,source,store_order_number)
      values(${input.id},${input.request},${input.kind},${input.source},${input.number??null}) on conflict do nothing returning id`);
    if(!added.rowCount) throw new AppError("CONFLICT","A change request is already open.");
    const { destinationId: _destinationId, ...details } = input;
    await ctx.recordAudit({action:"DELIVERY_CHANGE_REQUESTED",entityType:"delivery_change",entityId:input.id,after:details});
    await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_change",aggregateId:input.id,
      storefrontId:p.storefrontId,payload:{request:input.request},consumers:["storefront:"+p.storefrontId]});
    return {id:input.id};
  });
}
export async function reviewDeliveryChange(db:DbExecutor,userId:string,key:string,raw:unknown) {
  const input=parseInput(review,raw),staff={type:"USER" as const,userId};
  return workflowCommand(db,staff,"delivery-change-review",key,input,async ctx=>{
    await assertFulfillmentOfficeAccess(ctx.tx,staff);
    if(input.state==="approved") {
      const entry=(await ctx.tx.execute(sql`select c.kind,c.store_order_number,f.delivery_method,f.status,r.payment_method,r.status as payment
        from delivery_change_requests c join fulfillment_requests f on f.id=c.request_id join reservations r on r.id=f.reservation_id
        where c.id=${input.id} and c.request_id=${input.request} for update of r,f`)).rows[0];
      if(!entry || entry.kind!=="address" || !entry.store_order_number || entry.delivery_method==="PICKUP" || entry.status==="CANCELLED" ||
        ["EXPIRED","RELEASED"].includes(String(entry.payment)) ||
        (["CARD","BANK_INSTALLMENT"].includes(String(entry.payment_method)) && !["COMMITTED","HANDED_OVER"].includes(String(entry.payment))))
        throw new AppError("PRECONDITION_FAILED","Only a confirmed delivery address can be approved.");
      const departed=await ctx.tx.execute(sql`select 1 from delivery_shipments where request_id=${input.request}
        and status in ('transit','delivered','returning','returned') limit 1`);
      if(departed.rowCount)throw new AppError("PRECONDITION_FAILED","Shipment has already departed.");
    }
    const changed=await ctx.tx.execute(sql`update delivery_change_requests c set state=${input.state},revision=revision+1,updated_at=now()
      from fulfillment_requests f where c.id=${input.id} and c.request_id=${input.request} and f.id=c.request_id
      and c.revision=${input.revision} and c.state in ('submitted','reviewing','contact') and c.state<>${input.state} returning f.storefront_id`);
    if(!changed.rowCount) throw new AppError("CONFLICT","The request changed.");
    const store=String(changed.rows[0]!.storefront_id);
    await ctx.recordAudit({action:"DELIVERY_CHANGE_REVIEWED",entityType:"delivery_change",entityId:input.id,after:input,reason:input.reason});
    await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_change",aggregateId:input.id,
      storefrontId:store,payload:{request:input.request},consumers:["storefront:"+store]});
    return {status:200,body:{id:input.id}};
  });
}

export async function acknowledgeAddress(db:DbExecutor,p:StorefrontPrincipal,raw:unknown) {
  const input=parseInput(z.object({action:z.literal("address_applied"),request:uuid,id:uuid,revision:z.number().int().positive()}).strict(),raw);
  return withDomainTransaction(db,{storefrontId:p.storefrontId,principalType:"STOREFRONT_SERVICE",principalId:p.apiKeyId},async ctx=>{
    const row=(await ctx.tx.execute(sql`select c.state,c.revision from delivery_change_requests c join fulfillment_requests f on f.id=c.request_id
      where c.request_id=${input.request} and c.id=${input.id} and f.storefront_id=${p.storefrontId} and c.kind='address' for update of c`)).rows[0];
    if(row?.state==="applied" && row.revision===input.revision+1)return {applied:true};
    if(row?.state!=="approved" || row.revision!==input.revision)throw new AppError("CONFLICT","Address approval changed.");
    await ctx.tx.execute(sql`update delivery_change_requests set state='applied',revision=revision+1,updated_at=now() where id=${input.id}`);
    await ctx.recordAudit({action:"DELIVERY_ADDRESS_APPLIED",entityType:"delivery_change",entityId:input.id,after:{request:input.request}});
    await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_change",aggregateId:input.id,
      storefrontId:p.storefrontId,payload:{request:input.request},consumers:["storefront:"+p.storefrontId]});
    return {applied:true};
  });
}
export async function changeOrderLink(db:DbExecutor,request:string) {
  const row=(await db.execute(sql`select c.store_order_number as number,sp.manifest->>'domain' as domain from delivery_change_requests c
    join fulfillment_requests f on f.id=c.request_id join storefront_api_keys k on k.storefront_id=f.storefront_id and k.active and k.revoked_at is null
    join storefront_pairings sp on sp.api_key_id=k.id and sp.state='APPROVED'
    where c.request_id=${request} and c.store_order_number is not null order by c.updated_at desc,sp.created_at desc limit 1`)).rows[0];
  if(typeof row?.domain!=="string" || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(row.domain))return null;
  return "https://"+row.domain+"/admin/orders/"+encodeURIComponent(String(row.number));
}
