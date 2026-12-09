import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DbExecutor } from "@khidi/db";
import { workflowCommand } from "@khidi/reservations/internal";
import { parseInput } from "@khidi/reservations";
import { AppError,createUuidV7 } from "@khidi/shared";
import { assertFulfillmentOfficeAccess } from "./office.ts";

const uuid=z.string().uuid();
const inputSchema=z.discriminatedUnion("op",[
  z.object({op:z.literal("request"),request:uuid,amount:z.number().int().positive().max(2147483647),reason:z.string().trim().min(1).max(500)}).strict(),
  z.object({op:z.literal("record"),request:uuid,id:uuid,revision:z.number().int().positive(),
    state:z.enum(["processing","completed","failed"]),reference:z.string().trim().min(1).max(150)}).strict()
]);
export type Refund = {id:string;amount:number;state:"requested"|"processing"|"completed"|"failed";revision:number};
export async function deliveryRefunds(db:DbExecutor,request:string) {
  return (await db.execute(sql`select id, amount_minor as amount,state,revision from delivery_refunds
    where request_id=${request} order by updated_at,id`)).rows as Refund[];
}
export async function changeRefund(db:DbExecutor,userId:string,key:string,raw:unknown) {
  const command=parseInput(inputSchema,raw);
  const staff={type:"USER" as const,userId};
  return workflowCommand(db,staff,"delivery-refund",key,command,async ctx=>{
    if((await assertFulfillmentOfficeAccess(ctx.tx,staff)).role!=="ADMIN") throw new AppError("FORBIDDEN","Finance administrator required.");
    const receipt=(await ctx.tx.execute(sql`select f.storefront_id,r.payment_method,(t.subtotal_minor+t.fee_minor)::bigint as total,
      r.showcase_card_payment_id is not null or (r.showcase_hold and r.payment_method in ('CARD','BANK_INSTALLMENT') and r.status in ('COMMITTED','HANDED_OVER')) as captured
      from fulfillment_requests f join reservations r on r.id=f.reservation_id join order_delivery_terms t on t.reservation_id=r.id
      where f.id=${command.request} for update of f`)).rows[0];
    if(!receipt?.captured) throw new AppError("PRECONDITION_FAILED","Confirmed payment and recorded delivery terms required.");
    const id=command.op==="request"?createUuidV7():command.id;
    if(command.op==="request"){
      const refunds=await deliveryRefunds(ctx.tx,command.request);
      const allocated=refunds.filter(r=>r.state!=="failed").reduce((sum,r)=>sum+r.amount,0);
      if(command.amount+allocated>Number(receipt.total)) throw new AppError("PRECONDITION_FAILED","Refund exceeds captured amount.");
      await ctx.tx.execute(sql`insert into delivery_refunds(id,request_id,amount_minor,reason,state) values
        (${id},${command.request},${command.amount},${command.reason},'requested')`);
    } else {
      const from=command.state==="processing"?"requested":"processing";
      const result=await ctx.tx.execute(sql`update delivery_refunds set state=${command.state},reference=${command.reference},
        revision=revision+1,updated_at=now() where id=${id} and request_id=${command.request} and state=${from} and revision=${command.revision}`);
      if(!result.rowCount) throw new AppError("CONFLICT","Financial record changed.");
    }
    await ctx.recordAudit({action:"DELIVERY_REFUND_CHANGED",entityType:"delivery_refund",entityId:id,after:command});
    await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_refund",aggregateId:id,storefrontId:String(receipt.storefront_id),
      payload:{request:command.request},consumers:["storefront:"+String(receipt.storefront_id)]});
    return {status:200,body:{id}};
  });
}
