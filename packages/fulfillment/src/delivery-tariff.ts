import { sql } from "drizzle-orm";
import type { DbExecutor } from "@khidi/db";
import { parseInput } from "@khidi/reservations";
import { workflowCommand } from "@khidi/reservations/internal";
import { AppError, createUuidV7 } from "@khidi/shared";
import { z } from "zod";
import { assertFulfillmentOfficeAccess } from "./office.ts";

const money = z.number().int().min(0).max(2147483647);
const change = z.object({ revision: z.number().int().positive(), thresholdMinor: money, feeMinor: money }).strict();
export type DeliveryTariff = z.infer<typeof change>;

export async function readDeliveryTariff(db: DbExecutor): Promise<DeliveryTariff> {
  const result = await db.execute(sql`select revision, threshold_minor as "thresholdMinor", fee_minor as "feeMinor"
    from delivery_tariffs order by revision desc limit 1`);
  return change.parse(result.rows[0]);
}

export async function setDeliveryTariff(db: DbExecutor, staff: {type:"USER";userId:string}, key:string, raw:unknown) {
  const { replaceZones, ...input } = parseInput(change.extend({replaceZones:z.literal(true).optional()}), raw);
  return workflowCommand(db, staff, "delivery-tariff", key, { ...input, replaceZones }, async ctx => {
    const user = await assertFulfillmentOfficeAccess(ctx.tx, staff);
    if (user.role !== "ADMIN") throw new AppError("FORBIDDEN", "Administrator required.");
    await ctx.tx.execute(sql`select pg_advisory_xact_lock(hashtext('delivery-tariff'))`);
    const before = await readDeliveryTariff(ctx.tx);
    if (before.revision !== input.revision) throw new AppError("CONFLICT", "Tariff has changed.");
    const zonal = await ctx.tx.execute(sql`select 1 from delivery_zone_publications where tariff_revision=${before.revision}`);
    if (zonal.rowCount && !replaceZones) throw new AppError("PRECONDITION_FAILED", "Confirm reverting to a flat fee.");
    const id = createUuidV7();
    const after = { ...input, revision: before.revision + 1 };
    await ctx.tx.execute(sql`insert into delivery_tariffs (id, revision, threshold_minor, fee_minor)
      values (${id}, ${after.revision}, ${after.thresholdMinor}, ${after.feeMinor})`);
    await ctx.recordAudit({action:"DELIVERY_TARIFF_CHANGED",entityType:"delivery_tariff",entityId:id,before,after});
    await ctx.emitOutboxEvent({eventType:"DELIVERY_TARIFF_CHANGED",aggregateType:"delivery_tariff",aggregateId:id,payload:after,consumers:[]});
    return {status:200,body:after};
  });
}

export type PickupPoint={id:string;name:string;address:string;hours:string};
export async function pickupPoints(db:DbExecutor,store?:string) {
  const result=await db.execute(sql`select id,name,address,hours,storefront_id as "storeId" from pickup_locations
    where active ${store ? sql`and storefront_id=${store}`:sql``} order by name,id`);
  return result.rows as (PickupPoint&{storeId:string})[];
}
const location=z.discriminatedUnion("op",[
  z.object({op:z.literal("add"),store:z.string().uuid(),name:z.string().trim().min(1).max(120),
    address:z.string().trim().min(3).max(300),hours:z.string().trim().min(1).max(160)}).strict(),
  z.object({op:z.literal("archive"),id:z.string().uuid()}).strict()
]);
export async function changePickup(db:DbExecutor,staff:{type:"USER";userId:string},key:string,raw:unknown){
  const input=parseInput(location,raw);
  return workflowCommand(db,staff,"pickup-location",key,input,async ctx=>{
    if ((await assertFulfillmentOfficeAccess(ctx.tx,staff)).role!=="ADMIN") throw new AppError("FORBIDDEN","Administrator required.");
    const id=input.op==="archive"?input.id:createUuidV7();
    if(input.op==="add") await ctx.tx.execute(sql`insert into pickup_locations(id,storefront_id,name,address,hours)
      values(${id},${input.store},${input.name},${input.address},${input.hours})`);
    else if(!(await ctx.tx.execute(sql`update pickup_locations set active=false where id=${id} and active`)).rowCount) throw new AppError("NOT_FOUND","Location unavailable.");
    await ctx.recordAudit({action:"PICKUP_LOCATION_CHANGED",entityType:"pickup_location",entityId:id,after:input});
    await ctx.emitOutboxEvent({eventType:"DELIVERY_TARIFF_CHANGED",aggregateType:"pickup_location",aggregateId:id,payload:{op:input.op},consumers:[]});
    return {status:200,body:{id}};
  });
}
