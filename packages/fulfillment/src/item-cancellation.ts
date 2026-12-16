import { eq,sql } from "drizzle-orm";
import { fulfillmentRequests,type DbExecutor } from "@khidi/db";
import { parseInput } from "@khidi/reservations";
import { demand,lockReservation,releaseQuantities,workflowCommand } from "@khidi/reservations/internal";
import { AppError,createUuidV7 } from "@khidi/shared";
import { z } from "zod";
import { assertFulfillmentOfficeAccess } from "./office.ts";

const command=z.object({op:z.literal("cancel_item"),request:z.string().uuid(),item:z.string().uuid(),
  quantity:z.number().int().positive().max(999),amount:z.number().int().nonnegative().max(2147483647),
  customerAgreed:z.literal(true),reason:z.string().trim().min(1).max(500)}).strict();
export async function cancelledItems(db:DbExecutor,request:string){
  return (await db.execute(sql`select c.id,i.store_product_ref as product,c.quantity,c.amount_minor::int as amount
    from delivery_item_cancellations c join reservation_items i on i.id=c.item_id where c.request_id=${request} order by c.created_at,c.id`)).rows as
    {id:string;product:string|null;quantity:number;amount:number}[];
}
export async function cancelDeliveryItem(db:DbExecutor,userId:string,key:string,raw:unknown){
  const input=parseInput(command,raw),staff={type:"USER" as const,userId};
  return workflowCommand(db,staff,"cancel-delivery-item",key,input,async ctx=>{
    const actor=await assertFulfillmentOfficeAccess(ctx.tx,staff);
    const [ref]=await ctx.tx.select().from(fulfillmentRequests).where(eq(fulfillmentRequests.id,input.request));
    if(!ref)throw new AppError("NOT_FOUND","Order not found.");
    const hold=await lockReservation(ctx.tx,staff,ref.reservationId,true);
    const facts=(await ctx.tx.execute(sql`select f.status,i.quantity as ordered,i.final_unit_price_minor as price,v.remaining,
      d.subtotal_minor,d.fee_minor,t.threshold_minor,coalesce(d.zone_fee_minor,t.fee_minor) as rule_fee,
      (select coalesce(sum(amount_minor),0) from delivery_item_cancellations where request_id=f.id) as previous_amount,
      (select sum(quantity) from reservation_items where reservation_id=f.reservation_id)-
      (select coalesce(sum(quantity),0) from delivery_item_cancellations where request_id=f.id) as outstanding
      from fulfillment_requests f join reservation_items i on i.reservation_id=f.reservation_id and i.id=${input.item}
      join delivery_remaining_items v on v.item_id=i.id join order_delivery_terms d on d.reservation_id=f.reservation_id
      join delivery_tariffs t on t.revision=d.tariff_revision where f.id=${ref.id} for update of f`)).rows[0];
    demand(facts && ["REQUESTED","PICKING"].includes(String(facts.status)) && ["RESERVED","COMMITTED"].includes(hold.header.status),
      "Only unshipped items with recorded terms can be amended.");
    if(hold.header.status==="RESERVED") demand(hold.header.expiresAt.getTime()>Date.now(),"Reservation has expired.");
    const paid=["CARD","BANK_INSTALLMENT"].includes(hold.header.paymentMethod);
    demand(!paid || actor.role==="ADMIN" && hold.header.showcaseHold && hold.header.status==="COMMITTED","Confirmed payment and finance administrator required.");
    demand(Number(facts.remaining)>=input.quantity && Number(facts.outstanding)>input.quantity && facts.price!=null,
      "Use full cancellation for the entire order or resolve active shipments.");
    const amount=Number(facts.price)*input.quantity;
    const nextSubtotal=Number(facts.subtotal_minor)-Number(facts.previous_amount)-amount;
    demand(amount===input.amount && nextSubtotal>=0,"Amount changed.");
    const nextFee=ref.deliveryMethod==="PICKUP" || nextSubtotal>=Number(facts.threshold_minor)?0:Number(facts.rule_fee);
    demand(nextFee===Number(facts.fee_minor),"A change of delivery charge requires separately agreed commercial terms.");
    const releases=new Map<string,number>();
    const physical=await ctx.tx.execute(sql`select reservation_line_id,picked_quantity from fulfillment_request_lines where fulfillment_request_id=${ref.id}`);
    for(const line of hold.lines.filter(l=>l.itemId===input.item)){
      const qty=line.quantity*input.quantity/Number(facts.ordered);
      const stockLine=physical.rows.find(l=>l.reservation_line_id===line.id);
      demand(stockLine && Number.isInteger(qty) && qty>0 && qty<=line.quantity-line.releasedQuantity-Number(stockLine.picked_quantity),"Item is already being prepared.");
      releases.set(line.id,qty);
    }
    demand(releases.size>0,"Missing reservation lines.");
    if(paid && amount>0){
      const usage=(await ctx.tx.execute(sql`select coalesce(sum(amount_minor),0) as used from delivery_refunds where request_id=${ref.id} and state<>'failed'`)).rows[0];
      demand(Number(usage?.used??0)+amount<=Number(facts.subtotal_minor)+Number(facts.fee_minor),"Refund exceeds captured amount.");
      await ctx.tx.execute(sql`insert into delivery_refunds(id,request_id,amount_minor,reason,state) values(${createUuidV7()},${ref.id},${amount},${input.reason},'requested')`);
    }
    await releaseQuantities(ctx,staff,hold,releases,ref.id);
    const id=createUuidV7();
    await ctx.tx.execute(sql`insert into delivery_item_cancellations(id,request_id,item_id,quantity,amount_minor,reason,approved_by,customer_agreed)
      values(${id},${ref.id},${input.item},${input.quantity},${amount},${input.reason},${userId},true)`);
    const packed=hold.lines.every(line=>Number(physical.rows.find(l=>l.reservation_line_id===line.id)?.picked_quantity)===line.quantity-line.releasedQuantity);
    if(packed) await ctx.tx.update(fulfillmentRequests).set({status:"PICKED",pickedAt:new Date()}).where(eq(fulfillmentRequests.id,ref.id));
    await ctx.tx.execute(sql`update scan_tasks set target_count=(select sum(quantity-released_quantity) from reservation_lines where reservation_id=${ref.reservationId})
      where fulfillment_request_id=${ref.id} and task_type='PICK' and status in ('OPEN','IN_PROGRESS')`);
    await ctx.recordAudit({action:"ORDER_ITEM_CANCELLED",entityType:"delivery_item_cancellation",entityId:id,before:{subtotal:nextSubtotal+amount},after:{...input,subtotal:nextSubtotal},reason:input.reason});
    await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_item_cancellation",aggregateId:id,
      storefrontId:ref.storefrontId,payload:{request:ref.id},consumers:["storefront:"+ref.storefrontId]});
    return {status:200,body:{id}};
  });
}
