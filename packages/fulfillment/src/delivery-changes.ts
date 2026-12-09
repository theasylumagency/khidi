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
  kind:z.enum(["items","address","pickup","cancellation"]),source:z.enum(["customer","staff"])}).strict();
const review=z.object({op:z.literal("review_change"),request:uuid,id:uuid,revision:z.number().int().positive(),
  state:z.enum(["reviewing","contact","replacement","declined"]),reason:z.string().trim().min(1).max(500)}).strict();
export type Change={id:string;kind:z.infer<typeof submit>["kind"];state:"submitted"|z.infer<typeof review>["state"];revision:number};
export async function deliveryChanges(db:DbExecutor,request:string) {
  return (await db.execute(sql`select id,kind,state,revision from delivery_change_requests where request_id=${request} order by updated_at,id`)).rows as Change[];
}
export async function requestDeliveryChange(db:DbExecutor,p:StorefrontPrincipal,raw:unknown) {
  const input=parseInput(submit,raw);
  return withDomainTransaction(db,{storefrontId:p.storefrontId,principalType:"STOREFRONT_SERVICE",principalId:p.apiKeyId},async ctx=>{
    const order=await ctx.tx.execute(sql`select id from fulfillment_requests where id=${input.request} and storefront_id=${p.storefrontId} for update`);
    if(!order.rowCount) throw new AppError("NOT_FOUND","Order not found.");
    const old=await ctx.tx.execute(sql`select id,kind,source from delivery_change_requests where request_id=${input.request} and id=${input.id}`);
    if(old.rows[0]?.kind===input.kind && old.rows[0]?.source===input.source) return {id:input.id};
    const added=await ctx.tx.execute(sql`insert into delivery_change_requests(id,request_id,kind,source)
      values(${input.id},${input.request},${input.kind},${input.source}) on conflict do nothing returning id`);
    if(!added.rowCount) throw new AppError("CONFLICT","A change request is already open.");
    await ctx.recordAudit({action:"DELIVERY_CHANGE_REQUESTED",entityType:"delivery_change",entityId:input.id,after:input});
    await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_change",aggregateId:input.id,
      storefrontId:p.storefrontId,payload:{request:input.request},consumers:["storefront:"+p.storefrontId]});
    return {id:input.id};
  });
}
export async function reviewDeliveryChange(db:DbExecutor,userId:string,key:string,raw:unknown) {
  const input=parseInput(review,raw),staff={type:"USER" as const,userId};
  return workflowCommand(db,staff,"delivery-change-review",key,input,async ctx=>{
    await assertFulfillmentOfficeAccess(ctx.tx,staff);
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
