import { cancelledItems } from "./item-cancellation.ts";
import { deliveryChanges } from "./delivery-changes.ts";
import { deliveryRefunds } from "./delivery-finance.ts";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DbExecutor } from "@khidi/db";
import { executeIdempotent, withDomainTransaction } from "@khidi/domain";
import { parseInput } from "@khidi/reservations";
import { AppError, createUuidV7, sha256Hex } from "@khidi/shared";
import { allowedShipmentStates, deliverySummary, type Issue, type ShipmentState } from "./shipment-model.ts";

const id = z.string().max(36).uuid();
const issue = z.enum(["address","recipient","transport","weather","refused","road","other"]).nullable();
const version = z.number().int().positive();
const command = z.discriminatedUnion("op",[
  z.object({op:z.literal("allocate"),request:id,lines:z.array(z.object({item:id,quantity:version}).strict()).min(1).max(100),
    driver:id.nullable()}).strict(),
  z.object({op:z.literal("transition"),request:id,shipment:id,revision:version,
    state:z.enum(["transit","ready","delivered","collected","returning","returned","cancelled"])}).strict(),
  z.object({op:z.literal("issue"),request:id,shipment:id,revision:version,issue,note:z.string().trim().max(400).optional()}).strict(),
  z.object({op:z.literal("assign"),request:id,shipment:id,revision:version,driver:id.nullable()}).strict()
]);
type Row={id:string;status:ShipmentState;issue:Issue|null;revision:number;driver:string|null;updated:string;items:{item:string;product:string|null;quantity:number}[]};
export async function shipmentSnapshot(db:DbExecutor, request:string, storeId?:string) {
  const result = await db.execute(sql`select f.delivery_method='PICKUP' as pickup, f.status='CANCELLED' as cancelled,
    (select sum(quantity)::int from reservation_items where reservation_id=f.reservation_id) -
    (select coalesce(sum(quantity),0)::int from delivery_item_cancellations where request_id=f.id) as total,
    coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'status',s.status,'issue',s.issue,'revision',s.revision,
      'driver',s.driver_id,'updated',s.updated_at,'items',(select jsonb_agg(jsonb_build_object(
      'item',i.id,'product',i.store_product_ref,'quantity',l.quantity) order by i.id)
      from delivery_shipment_items l join reservation_items i on i.id=l.item_id where l.shipment_id=s.id)) order by s.updated_at,s.id)
      from delivery_shipments s where s.request_id=f.id),'[]') as shipments
    from fulfillment_requests f where f.id=${request} ${storeId ? sql`and f.storefront_id=${storeId}` : sql``}`);
  const row = result.rows[0] as {total:number;pickup:boolean;cancelled:boolean;shipments:Row[]} | undefined;
  if (!row) throw new AppError("NOT_FOUND","Order not found.");
  const amounts = row.shipments.map(s => ({status:s.status,quantity:s.items.reduce((sum,i)=>sum+i.quantity,0)}));
  return {...row,summary:row.cancelled ? "cancelled" : deliverySummary(row.total,amounts,row.pickup)};
}

export async function publicShipmentSnapshot(db:DbExecutor, request:string, storeId:string) {
  const {summary,shipments} = await shipmentSnapshot(db,request,storeId);
  return {summary,cancellations:await cancelledItems(db,request),changes:await deliveryChanges(db,request),refunds:await deliveryRefunds(db,request),shipments:shipments.map(s=>({id:s.id,revision:s.revision,status:s.status,issue:s.issue,updated:s.updated,
    items:s.items.map(i=>({product:i.product,quantity:i.quantity}))}))};
}

export type Remaining = {request:string;ref:string;item:string;code:string;remaining:number;unitPrice:number|null;owner:string|null;reason:"initial"|"cancelled"|"returned";store:string;updated:string};
export async function unallocatedItems(db:DbExecutor,request?:string) {
  const result=await db.execute(sql`select r.request_id as request,r.storefront_order_ref as ref,r.item_id as item,
    k.internal_sku as code,r.remaining,i.final_unit_price_minor::int as "unitPrice",u.full_name as owner,t.name as store,r.updated_at::text as updated,
    coalesce((select s.status from delivery_shipment_items si join delivery_shipments s on s.id=si.shipment_id
      where si.item_id=r.item_id and s.status in ('cancelled','returned') order by s.updated_at desc limit 1),'initial') as reason
    from delivery_remaining_items r join reservation_items i on i.id=r.item_id join skus k on k.id=r.sku_id join storefronts t on t.id=r.storefront_id
    left join users u on u.id=r.owner_id where r.remaining>0 ${request ? sql`and r.request_id=${request}` : sql``}
    order by r.updated_at,r.item_id`);
  return result.rows as Remaining[];
}

export async function shipmentCommand(db:DbExecutor,userId:string,key:string,raw:unknown) {
  const input=parseInput(command,raw);
  parseInput(id,key);
  return executeIdempotent(db,{scope:"shipment:"+userId,idempotencyKey:key,payload:input}, async tx =>
    withDomainTransaction(tx,{userId},async ctx=>{
      const actor=(await tx.execute(sql`select role from users where active and id=${userId} for share`)).rows[0];
      const driver=actor?.role==="DRIVER";
      if(!actor || (!driver && !["ADMIN","ORDER_MANAGER"].includes(String(actor.role)))) throw new AppError("FORBIDDEN","Shipment access required.");
      const request=(await tx.execute(sql`select f.id, f.delivery_method, f.status, f.storefront_id,r.payment_method,r.status as reservation_status
        from fulfillment_requests f join reservations r on r.id=f.reservation_id where f.id=${input.request} for update of r,f`)).rows[0];
      if(!request || request.status==="CANCELLED") throw new AppError("PRECONDITION_FAILED","Order is unavailable.");
      const pickup=request.delivery_method==="PICKUP";
      let shipmentId:string;
      if(input.op==="assign" || input.op==="allocate"){
        if(driver) throw new AppError("FORBIDDEN","Office permission required.");
        if(input.driver && (pickup || !(await tx.execute(sql`select id from users where id=${input.driver} and role='DRIVER' and active for share`)).rowCount))
          throw new AppError("VALIDATION_ERROR","Active delivery driver required.");
      }
      if(input.op==="allocate") {
        const remaining=await unallocatedItems(tx,input.request);
        if(new Set(input.lines.map(line=>line.item)).size!==input.lines.length ||
          input.lines.some(l=>l.quantity>(remaining.find(r=>r.item===l.item)?.remaining??0))) throw new AppError("CONFLICT","Quantity unavailable.");
        shipmentId=createUuidV7();
        await tx.execute(sql`insert into delivery_shipments(id,request_id,owner_id,driver_id,status)
          values (${shipmentId},${input.request},${userId},${input.driver},'preparing')`);
        for(const line of input.lines) await tx.execute(sql`insert into delivery_shipment_items values(${shipmentId},${line.item},${line.quantity})`);
      } else {
        shipmentId=input.shipment;
        const existing=(await tx.execute(sql`select status, revision, driver_id from delivery_shipments
          where id=${shipmentId} and request_id=${input.request} for update`)).rows[0];
        if(!existing || (driver && existing.driver_id!==userId)) throw new AppError("NOT_FOUND","Shipment not found.");
        if(existing.revision!==input.revision) throw new AppError("CONFLICT","Shipment was updated.");
        const state=existing.status as ShipmentState;
        const active=["preparing","ready","transit"].includes(state);
        let fields;
        if(input.op==="transition") {
          if(["transit","ready","collected","delivered"].includes(input.state) &&
            (["CARD","BANK_INSTALLMENT"].includes(String(request.payment_method)) && !["COMMITTED","HANDED_OVER"].includes(String(request.reservation_status)) ||
             ["EXPIRED","RELEASED"].includes(String(request.reservation_status)))) throw new AppError("PRECONDITION_FAILED","Reservation or payment is not confirmed.");
          if (input.state==="transit" && (await tx.execute(sql`select 1 from delivery_change_requests where request_id=${input.request} and state='approved'`)).rowCount)
            throw new AppError("PRECONDITION_FAILED","Waiting for the store to apply the approved address.");
          if (["transit","collected"].includes(input.state) && request.status !== "HANDED_OVER")
            throw new AppError("PRECONDITION_FAILED","Warehouse handover required.");
          if (input.state === "ready" && !["PICKED","HANDED_OVER"].includes(String(request.status)))
            throw new AppError("PRECONDITION_FAILED","Warehouse preparation required.");
          if(!allowedShipmentStates(state,pickup).includes(input.state) || (driver && !((state==="preparing" && input.state==="transit" || state==="transit" && ["delivered","returning"].includes(input.state)))))
            throw new AppError("PRECONDITION_FAILED","Invalid shipment transition.");
          fields=sql`status=${input.state},issue=null`;
        } else if(!active) throw new AppError("PRECONDITION_FAILED","Shipment is closed.");
        else if(input.op==="issue") fields=sql`issue=${input.issue}`;
        else fields=sql`driver_id=${input.driver}`;
        await tx.execute(sql`update delivery_shipments set ${fields},revision=revision+1,updated_at=now() where id=${shipmentId}`);
      }
      const eventId=createUuidV7();
      await tx.execute(sql`insert into delivery_shipment_events(id,shipment_id,revision,status,issue)
        select ${eventId},id,revision,status,issue from delivery_shipments where id=${shipmentId}`);
      await ctx.recordAudit({action:"SHIPMENT_"+input.op.toUpperCase(),entityType:"delivery_shipment",entityId:shipmentId,after:input});
      await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_shipment",aggregateId:shipmentId,
        storefrontId:String(request.storefront_id),payload:{request:input.request,eventId},consumers:["storefront:"+String(request.storefront_id)]});
      return {status:200,body:{shipment:shipmentId,event:eventId}};
    }));
}

export async function deliveryDrivers(db:DbExecutor) {
  return (await db.execute(sql`select id,full_name as name from users where active and role='DRIVER' order by full_name`)).rows as {id:string;name:string}[];
}
export async function driverAssignments(db:DbExecutor,driver:string) {
  return (await db.execute(sql`select s.id,s.request_id as request,s.revision,s.status,s.issue,s.driver_id as driver,
    f.storefront_order_ref as ref, jsonb_agg(jsonb_build_object('name',k.internal_sku,'quantity',l.quantity) order by k.internal_sku) as items
    from delivery_shipments s join fulfillment_requests f on f.id=s.request_id join delivery_shipment_items l on l.shipment_id=s.id
    join reservation_items i on i.id=l.item_id join skus k on k.id=i.sku_id
    where s.driver_id=${driver} and (s.status in ('preparing','transit') or (s.status='delivered' and s.updated_at>now()-interval '24 hours')) and f.status <> 'CANCELLED'
    group by s.id,f.id order by s.updated_at,s.id`)).rows as (Omit<Row,"items">&{request:string;ref:string;items:{name:string;quantity:number}[]})[];
}

/** Short-lived, single-shipment access. Customer contact details stay at the originating store. */
export async function driverContactLink(db:DbExecutor,driverId:string,raw:unknown) {
  const shipment=parseInput(id,raw);
  const token=randomBytes(32).toString("base64url");
  return withDomainTransaction(db,{userId:driverId},async ctx=>{
    const result=await ctx.tx.execute(sql`select sp.manifest->>'domain' as domain from delivery_shipments s
      join users u on u.id=s.driver_id join fulfillment_requests f on f.id=s.request_id
      join storefront_api_keys k on k.storefront_id=f.storefront_id and k.active and k.revoked_at is null
      join storefront_pairings sp on sp.api_key_id=k.id and sp.state='APPROVED'
      where s.id=${shipment} and s.driver_id=${driverId} and u.active and u.role='DRIVER'
        and s.status in ('preparing','transit') and f.status<>'CANCELLED' order by sp.created_at desc limit 1`);
    const domain=result.rows[0]?.domain;
    if(typeof domain!=="string" || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))
      throw new AppError("NOT_FOUND","Active assignment and paired store required.");
    await ctx.tx.execute(sql`delete from driver_contact_grants where expires_at<=now()`);
    await ctx.tx.execute(sql`insert into driver_contact_grants values(${sha256Hex(token)},${shipment},${driverId},now()+interval '2 minutes')`);
    await ctx.recordAudit({action:"DRIVER_CONTACT_OPENED",entityType:"delivery_shipment",entityId:shipment});
    await ctx.emitOutboxEvent({eventType:"SHIPMENT_CHANGED",aggregateType:"delivery_shipment",aggregateId:shipment,payload:{contactAccess:true},consumers:[]});
    return {url:"https://"+domain+"/driver-contact#"+token};
  });
}
export async function verifyDriverContact(db:DbExecutor,store:string,raw:unknown) {
  const input=parseInput(z.object({action:z.literal("driver_contact"),token:z.string().regex(/^[a-zA-Z0-9_-]{43}$/)}).strict(),raw);
  const result=await db.execute(sql`select f.id as request,g.expires_at as expires from driver_contact_grants g
    join delivery_shipments s on s.id=g.shipment_id and s.driver_id=g.driver_id
    join users u on u.id=g.driver_id join fulfillment_requests f on f.id=s.request_id
    where g.token_hash=${sha256Hex(input.token)} and g.expires_at>clock_timestamp() and u.active and u.role='DRIVER'
      and s.status in ('preparing','transit') and f.status<>'CANCELLED' and f.storefront_id=${store}`);
  if(!result.rowCount) throw new AppError("NOT_FOUND","Expired contact grant.");
  return result.rows[0];
}

const receiptCount = z.number().int().min(0).max(2147483647);
const receiptInput = z.object({
  action:z.literal("delivery_receipt"), request:id, observed:z.string().datetime(),
  queued:receiptCount, sent:receiptCount, failed:receiptCount, skipped:receiptCount
}).strict();

export async function acceptDeliveryReceipt(db:DbExecutor,storeId:string,raw:unknown) {
  const r=parseInput(receiptInput,raw);
  const result=await db.execute(sql`insert into delivery_notification_receipts(request_id,observed_at,queued,sent,failed,skipped)
    select id,least(${r.observed}::timestamptz,statement_timestamp()),${r.queued},${r.sent},${r.failed},${r.skipped}
    from fulfillment_requests where id=${r.request} and storefront_id=${storeId}
    on conflict(request_id) do update set observed_at=excluded.observed_at,queued=excluded.queued,
      sent=excluded.sent,failed=excluded.failed,skipped=excluded.skipped
    where delivery_notification_receipts.observed_at<=excluded.observed_at returning request_id`);
  if(!result.rowCount && !(await db.execute(sql`select 1 from fulfillment_requests where id=${r.request} and storefront_id=${storeId}`)).rowCount)
    throw new AppError("NOT_FOUND","Order not found.");
  return {received:true};
}

export async function deliveryReceipt(db:DbExecutor,request:string) {
  const result=await db.execute(sql`select observed_at as observed,queued,sent,failed,skipped
    from delivery_notification_receipts where request_id=${request}`);
  return result.rows[0] as {observed:string;queued:number;sent:number;failed:number;skipped:number}|undefined;
}
