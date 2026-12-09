import { cancelDeliveryItem } from "./item-cancellation.ts";
import { acknowledgeAddress,requestDeliveryChange,reviewDeliveryChange,deliveryChanges } from "./delivery-changes.ts";
import { expect,it } from "vitest";
import { eq,sql } from "drizzle-orm";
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
  const change={action:"request_change",request,id:createUuidV7(),kind:"items",source:"customer"};
  await requestDeliveryChange(f.db,f.principal,change);
  expect(await requestDeliveryChange(f.db,f.principal,change)).toEqual({id:change.id});
  await expect(requestDeliveryChange(f.db,f.principal,{...change,id:createUuidV7()})).rejects.toThrow(/already open/);
  await expect(requestDeliveryChange(f.db,{...f.principal,storefrontId:createUuidV7()},change)).rejects.toThrow(/found/);
  const review={op:"review_change",request,id:change.id,revision:1,state:"replacement",reason:"New customer consent required"};
  await expect(reviewDeliveryChange(f.db,driver!.id,createUuidV7(),review)).rejects.toMatchObject({code:"FORBIDDEN"});
  await reviewDeliveryChange(f.db,user,createUuidV7(),review);
  expect((await deliveryChanges(f.db,request))[0]?.state).toBe("replacement");
  expect(projection.summary).toBe("part_delivered");
  expect(JSON.stringify(projection)).not.toContain(driver!.id);
  await expect(publicShipmentSnapshot(f.db,request,createUuidV7())).rejects.toThrow(/found/);
});

it("releases a cancelled unit once, prepares the remaining stock, and completes only the reduced obligation",async()=>{
  const f=await reservationFixture(),user=f.actor.userId,staff={type:"USER" as const,userId:user};
  await setFulfillmentMode(f.db,staff,createUuidV7(),{mode:"CONTROLLED_FULFILLMENT"});
  const receipt=await reserveOrder(f.db,f.principal,createUuidV7(),{storefrontOrderRef:"Change-quantity",paymentMethod:"CASH_ON_DELIVERY",
    items:[{skuId:f.sku.id,quantity:3}],confirmation:{deliveryMethod:"COURIER",shipBy:"2030-01-01",prices:[{skuId:f.sku.id,finalUnitPriceMinor:1000,currency:"GEL"}]}});
  const request=receipt.body.fulfillmentRequestId!,reservation=receipt.body.reservationId!;
  await f.db.execute(sql`insert into order_delivery_terms(reservation_id,tariff_revision,subtotal_minor,fee_minor) values(${reservation},1,3000,1500)`);
  const [line]=await unallocatedItems(f.db,request),key=createUuidV7();
  const edit={action:"request_change",request,id:createUuidV7(),kind:"address",source:"customer",number:"AT-100001"};
  await requestDeliveryChange(f.db,f.principal,edit);
  await reviewDeliveryChange(f.db,user,createUuidV7(),{op:"review_change",id:edit.id,request,revision:1,state:"approved",reason:"Customer confirmed the updated address"});
  const cmd={op:"cancel_item",request,item:line!.item,quantity:1,amount:1000,customerAgreed:true,reason:"Customer confirmed"};
  await expect(cancelDeliveryItem(f.db,user,createUuidV7(),{...cmd,amount:999})).rejects.toThrow(/Amount/);
  await cancelDeliveryItem(f.db,user,key,cmd);
  await cancelDeliveryItem(f.db,user,key,cmd);
  expect((await unallocatedItems(f.db,request))[0]?.remaining).toBe(2);
  const [physical]=await f.db.select().from(fulfillmentLines).where(eq(fulfillmentLines.fulfillmentRequestId,request));
  for(let i=0;i<2;i++) await confirmFulfillmentUnit(f.db,staff,createUuidV7(),{
    fulfillmentRequestId:request,lineId:physical!.id,action:"PICK",confirmation:{method:"MANUAL",reason:"Verified items"}
  });
  await handoverOrder(f.db,staff,createUuidV7(),{fulfillmentRequestId:request});
  const shipment=(await shipmentCommand(f.db,user,createUuidV7(),{op:"allocate",request,driver:null,lines:[{item:line!.item,quantity:2}]})).body.shipment;
  const depart={op:"transition",request,shipment,state:"transit",revision:1};
  await expect(shipmentCommand(f.db,user,createUuidV7(),depart)).rejects.toThrow(/approved address/);
  const applied={action:"address_applied",id:edit.id,request,revision:2};
  await expect(acknowledgeAddress(f.db,{...f.principal,storefrontId:createUuidV7()},applied)).rejects.toMatchObject({code:"CONFLICT"});
  await acknowledgeAddress(f.db,f.principal,applied);
  expect(await acknowledgeAddress(f.db,f.principal,applied)).toEqual({applied:true});
  await shipmentCommand(f.db,user,createUuidV7(),depart);
  await shipmentCommand(f.db,user,createUuidV7(),{op:"transition",request,shipment,state:"delivered",revision:2});
  const snapshot=await publicShipmentSnapshot(f.db,request,f.principal.storefrontId);
  expect(snapshot.summary).toBe("delivered");
  expect(snapshot.cancellations).toHaveLength(1);
});
