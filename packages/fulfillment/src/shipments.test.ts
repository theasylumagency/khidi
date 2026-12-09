import { expect,it } from "vitest";
import { eq } from "drizzle-orm";
import { fulfillmentLines,users } from "@khidi/db";
import { createUuidV7 } from "@khidi/shared";
import { setFulfillmentMode } from "../../reservations/src/index.ts";
import { reservationFixture } from "../../reservations/src/reservation.test-fixture.ts";
import { confirmFulfillmentUnit,handoverOrder,reserveOrder } from "./index.ts";
import { readDeliveryTariff,setDeliveryTariff } from "./delivery-tariff.ts";
import { acceptDeliveryReceipt,deliveryReceipt,publicShipmentSnapshot,shipmentCommand,unallocatedItems } from "./shipments.ts";

it("versions a complete tariff and rejects stale edits and unauthorized staff",async()=>{
  const f=await reservationFixture(),p={type:"USER" as const,userId:f.actor.userId};
  const original=await readDeliveryTariff(f.db);
  const input={...original,thresholdMinor:33333};
  const key=createUuidV7(),changed=await setDeliveryTariff(f.db,p,key,input);
  expect(changed.body).toEqual({...input,revision:input.revision+1});
  expect((await setDeliveryTariff(f.db,p,key,input)).body).toEqual(changed.body);
  await expect(setDeliveryTariff(f.db,p,createUuidV7(),input)).rejects.toThrow(/changed/);
  const [manager]=await f.db.insert(users).values({id:createUuidV7(),role:"ORDER_MANAGER",fullName:"Tariff fixture"}).returning();
  await expect(setDeliveryTariff(f.db,{type:"USER",userId:manager!.id},createUuidV7(),changed.body)).rejects.toThrow(/Administrator/);
  await setDeliveryTariff(f.db,p,createUuidV7(),{...original,revision:changed.body.revision});
});

it("retains split obligations through cancellation and a failed delivery; concurrent allocation is bounded",async()=>{
  const f=await reservationFixture(),user=f.actor.userId,staff={type:"USER" as const,userId:user};
  await setFulfillmentMode(f.db,staff,createUuidV7(),{mode:"CONTROLLED_FULFILLMENT"});
  const receipt=await reserveOrder(f.db,f.principal,createUuidV7(),{storefrontOrderRef:"Shipment-test",paymentMethod:"CASH_ON_DELIVERY",
    items:[{skuId:f.sku.id,quantity:3}],confirmation:{deliveryMethod:"COURIER",shipBy:"2030-01-01",prices:[{skuId:f.sku.id,finalUnitPriceMinor:100,currency:"GEL"}]}});
  const request=receipt.body.fulfillmentRequestId!,[line]=await unallocatedItems(f.db,request);
  const allocate=(quantity:number)=>shipmentCommand(f.db,user,createUuidV7(),{op:"allocate",request,driver:null,lines:[{item:line!.item,quantity}]});
  const attempts=await Promise.allSettled([allocate(2),allocate(2)]);
  expect(attempts.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  const first=attempts.find(r=>r.status==="fulfilled")!.value.body.shipment;
  const second=(await allocate(1)).body.shipment;
  const move=(shipment:string,revision:number,state:string,who=user,key=createUuidV7())=>shipmentCommand(f.db,who,key,{op:"transition",request,shipment,revision,state});
  await expect(move(first,1,"transit")).rejects.toThrow(/handover/);
  const [warehouseLine]=await f.db.select().from(fulfillmentLines).where(eq(fulfillmentLines.fulfillmentRequestId,request));
  for(let unit=0;unit<3;unit++) await confirmFulfillmentUnit(f.db,staff,createUuidV7(),{
    fulfillmentRequestId:request,lineId:warehouseLine!.id,action:"PICK",confirmation:{method:"MANUAL",reason:"Shipment fixture"}
  });
  await handoverOrder(f.db,staff,createUuidV7(),{fulfillmentRequestId:request});
  await move(first,1,"transit");
  await move(first,2,"returning");
  expect(await unallocatedItems(f.db,request)).toHaveLength(0);
  await move(second,1,"cancelled");
  expect((await unallocatedItems(f.db,request))[0]?.remaining).toBe(1);
  await move(first,3,"returned");
  expect((await unallocatedItems(f.db,request))[0]?.remaining).toBe(3);
  const [driver,stranger]=await f.db.insert(users).values(["First","Second"].map(fullName=>({id:createUuidV7(),fullName,role:"DRIVER"}))).returning();
  const next=(await allocate(1)).body.shipment;
  await shipmentCommand(f.db,user,createUuidV7(),{op:"assign",request,shipment:next,revision:1,driver:driver!.id});
  await expect(move(next,2,"transit",stranger!.id)).rejects.toThrow(/found/);
  await move(next,2,"transit",driver!.id);
  const key=createUuidV7();
  expect((await move(next,3,"delivered",driver!.id,key)).body).toEqual((await move(next,3,"delivered",driver!.id,key)).body);
  const projection=await publicShipmentSnapshot(f.db,request,f.principal.storefrontId);
  const ack={action:"delivery_receipt",request,observed:new Date().toISOString(),queued:0,sent:1,failed:0,skipped:0};
  await acceptDeliveryReceipt(f.db,f.principal.storefrontId,ack);
  await acceptDeliveryReceipt(f.db,f.principal.storefrontId,{...ack,sent:0,observed:"2024-01-01T00:00:00.000Z"});
  expect((await deliveryReceipt(f.db,request))?.sent).toBe(1);
  await expect(acceptDeliveryReceipt(f.db,createUuidV7(),ack)).rejects.toThrow(/found/);
  expect(projection.summary).toBe("part_delivered");
  expect(JSON.stringify(projection)).not.toContain(driver!.id);
  await expect(publicShipmentSnapshot(f.db,request,createUuidV7())).rejects.toThrow(/found/);
});
