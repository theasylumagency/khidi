import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { connectMigratorDatabase } from "@khidi/db";
import { createUuidV7 } from "@khidi/shared";
import { reservationFixture } from "../../reservations/src/reservation.test-fixture.ts";
import { decideShowcasePayment, reserveShowcaseOrder, settleShowcaseCard } from "./workflow.ts";
import { requestDeliveryChange, reviewDeliveryChange } from "./delivery-changes.ts";
import { cancelDeliveryItem } from "./item-cancellation.ts";
import { unallocatedItems } from "./shipments.ts";

it("prices real showcase holds against published zones and keeps the original terms across changes", async () => {
  const f = await reservationFixture();
  const connection = connectMigratorDatabase();
  const rollback = new Error("rollback zonal showcase");
  try {
    vi.stubEnv("KHIDI_SHOWCASE_STOREFRONT_KEY", f.store.key);
    // The source catalog is a singleton. Install an isolated item and roll back
    // the entire scenario, including the temporary tariff revisions.
    await connection.db.transaction(async tx => {
      const batch = createUuidV7(), source = createUuidV7();
      await tx.execute(sql`insert into catalog_review_batches(id,source_sha256,sources)
        values (${batch}, ${"a".repeat(64)}, '{}')`);
      await tx.execute(sql`insert into catalog_v1_source(id,digest,batch_id,metadata)
        values (${source}, ${"b".repeat(64)}, ${batch}, '{}')`);
      const baseline = {id:"at-91", name:"Test item", slug:"test-item", visible:true, description:"",
        attributes:{}, specs:[], features:[], media:[], data_quality:{score:1,issues:[]} };
      await tx.execute(sql`insert into catalog_v1_items values
        ('at-91', 91, ${f.sku.id}, ${source}, ${JSON.stringify(baseline)}::jsonb)`);
      await tx.execute(sql`set local role hub_app`);
      const pickupId = createUuidV7(), otherPickup = createUuidV7();
      await tx.execute(sql`insert into pickup_locations(id,storefront_id,name,address,hours)
        values (${pickupId}, ${f.store.id}, 'Point', 'Test', 'All'),
        (${otherPickup}, ${f.stores[1]!.id}, 'Point', 'Test', 'All')`);
      const { revision } = (await tx.execute<{revision:number}>(sql`
        insert into delivery_tariffs (id, revision, threshold_minor, fee_minor)
        select ${createUuidV7()}, max(revision)+1, 30000, 1500 from delivery_tariffs returning revision`)).rows[0]!;
      const { draft } = (await tx.execute<{draft:number}>(sql`insert into delivery_zone_drafts
        (id, revision, catalog_version, near_minor, standard_minor, difficult_minor, overrides, created_by)
        select ${createUuidV7()}, coalesce(max(revision),0)+1, 'v1', 0, 1100, 2400, '{}', ${f.actor.userId}
        from delivery_zone_drafts returning revision as draft`)).rows[0]!;
      await tx.execute(sql`insert into delivery_zone_publications
        (tariff_revision,draft_revision,catalog_version,directory)
        values (${revision},${draft},'v1',
          '{"base":{"zone":"near"},"city":{"zone":"standard"},"remote":{"zone":"difficult"}}')`);
      const reserve = (payload: unknown, key = createUuidV7()) => reserveShowcaseOrder(tx, f.principal, key, payload);
      const order = (quantity: number) => ({
        action:"reserve", confirmBy:new Date(Date.now()+600000).toISOString(), delivery:"delivery",
        items:[{productId:baseline.id, unitPrice:10000, quantity}]
      });
      const delivery = (quantity:number, destinationId:string, feeMinor:number) =>
        ({...order(quantity), tariff:{revision, destinationId, feeMinor}});
      const pickup = {...order(1), delivery:"pickup", tariff:{revision,pickupId,feeMinor:0}};
      for (const bad of [
        order(1), order(3), {...order(1), delivery:"pickup"}, delivery(1,"remote",1500),
        delivery(1,"unknown",1100), delivery(3,"unknown",0), {...order(3), tariff:{revision,feeMinor:0}},
        delivery(3,"remote",2400), {...order(1), tariff:{revision:revision-1, destinationId:"remote",feeMinor:2400}},
        {...pickup, tariff:{...pickup.tariff,destinationId:"base"}}, {...pickup, tariff:{...pickup.tariff,pickupId:otherPickup}},
        {...pickup, tariff:{...pickup.tariff,feeMinor:10}}, {...order(1),tariff:{...pickup.tariff,destinationId:"base"}}
      ]) await expect(reserve(bad)).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
      await expect(reserve({...order(1),tariff:{revision,feeMinor:0,destinationId:"base",zone:"near"}}))
        .rejects.toMatchObject({code:"VALIDATION_ERROR"});
      const collect = await reserve(pickup);
      const terms = async (id:string) => (await tx.execute(sql`
        select tariff_revision, fee_minor, destination_key, zone_key, zone_fee_minor, pickup_id
        from order_delivery_terms where reservation_id=${id}`)).rows[0];
      expect(await terms(collect.body.reservationId!)).toEqual({tariff_revision:revision,fee_minor:0,
        destination_key:null,zone_key:null,zone_fee_minor:null,pickup_id:pickupId});
      const paidRate = delivery(2,"remote",2400), key = createUuidV7();
      const hold = await reserve(paidRate, key);
      const free = await reserve(delivery(3,"remote",0));
      expect(await terms(free.body.reservationId!)).toMatchObject({fee_minor:0,zone_key:"difficult",zone_fee_minor:2400});
      const local = await reserve(delivery(1,"base",0));
      expect(await terms(local.body.reservationId!)).toMatchObject({fee_minor:0,zone_key:"near",zone_fee_minor:0});
      const cardKey = createUuidV7(), bankKey = createUuidV7();
      const card = await reserve({...delivery(1,"city",1100),payment:"card"}, cardKey);
      await reserve({...delivery(1,"remote",2400),onlinePayment:"BANK_INSTALLMENT",orderNumber:"S-912"}, bankKey);

      // Switch back to a free flat tariff. Existing holds retain the immutable zone and fee.
      await tx.execute(sql`insert into delivery_tariffs (id,revision,threshold_minor,fee_minor)
        values (${createUuidV7()},${revision+1},30000,0)`);
      expect((await reserve(paidRate,key)).body).toEqual(hold.body);
      await expect(reserve(paidRate)).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
      await expect(reserve({...order(1),tariff:{revision:revision+1,destinationId:"base",feeMinor:0}}))
        .rejects.toMatchObject({code:"PRECONDITION_FAILED"});
      expect(await terms(hold.body.reservationId!)).toEqual({tariff_revision:revision,fee_minor:2400,
        destination_key:"remote",zone_key:"difficult",zone_fee_minor:2400,pickup_id:null});
      const capture = {action:"card_paid",fulfillmentRequestId:card.body.fulfillmentRequestId,paymentId:createUuidV7(),
        currency:"GEL",amount:11100,deliveryFee:1100};
      await expect(settleShowcaseCard(tx,f.principal,cardKey,{...capture,amount:10000,deliveryFee:0}))
        .rejects.toThrow(/saved tariff/);
      expect((await settleShowcaseCard(tx,f.principal,cardKey,capture)).body.paymentStatus).toBe("paid");
      expect((await decideShowcasePayment(tx,f.principal,bankKey,"bank_commit")).body.status).toBe("REQUESTED");

      const change = {action:"request_change",id:createUuidV7(),request:hold.body.fulfillmentRequestId,
        number:"S-123",kind:"address",source:"customer"};
      await expect(requestDeliveryChange(tx,f.principal,change)).rejects.toMatchObject({code:"PRECONDITION_FAILED"});
      await requestDeliveryChange(tx,f.principal,{...change,destinationId:"remote"});
      await expect(requestDeliveryChange(tx,f.principal,{...change,destinationId:"city"}))
        .rejects.toMatchObject({code:"PRECONDITION_FAILED"});
      await reviewDeliveryChange(tx,f.actor.userId,createUuidV7(),{op:"review_change",id:change.id,
        request:change.request,revision:1,state:"approved",reason:"Street correction confirmed"});
      async function removeOne(request:string) {
        const [item] = await unallocatedItems(tx,request);
        return cancelDeliveryItem(tx,f.actor.userId,createUuidV7(),{op:"cancel_item",request,
          item:item!.item,quantity:1,amount:10000,customerAgreed:true,reason:"Confirmed quantity change"});
      }
      // Below threshold we can keep the fee, but crossing the threshold would require fresh consent.
      await removeOne(hold.body.fulfillmentRequestId!);
      await expect(removeOne(free.body.fulfillmentRequestId!)).rejects.toThrow(/commercial terms/);
      throw rollback;
    }).catch(error => {
      if (error !== rollback) throw error;
    });
  } finally {
    vi.unstubAllEnvs();
    await connection.close();
  }
});
