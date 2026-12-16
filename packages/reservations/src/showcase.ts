import { and, eq, inArray, sql } from "drizzle-orm";
import { allocations, bundleComponents, reservationItems, reservationLines, reservations, storefronts } from "@khidi/db";
import type { DomainTransactionContext } from "@khidi/domain";
import { acquireDomainLocks, IDENTITY_CATALOG_LOCK, INVENTORY_CONFIGURATION_LOCK, priceLockKey } from "@khidi/domain/locking";
import { applyWorkflowStockMovements } from "@khidi/inventory/workflow";
import { readCanonicalActivations, readCanonicalCandidate, readShowcaseRows } from "@khidi/publishing/showcase";
import { getSkuReserveEligibility } from "@khidi/publishing";
import { assertBundleSingleOwner } from "./bundle-owner.ts";
import { createUuidV7 } from "@khidi/shared";
import { z } from "zod";
import { databaseNow, demand, movement, scheduleExpiry, type Line, type StorefrontPrincipal } from "./internal.ts";

export const showcaseOrderSchema = z.object({
  action: z.literal("reserve"),
  tariff: z.object({
    revision: z.number().int().positive().max(2147483647),
    feeMinor: z.number().int().min(0).max(2147483647),
    pickupId: z.string().uuid().optional(),
    destinationId: z.string().max(64).regex(/^[a-z0-9][a-z0-9-]*$/).optional()
  }).strict().optional(),
  payment: z.enum(["cash", "card"]).optional(),
  onlinePayment: z.enum(["CARD", "BANK_INSTALLMENT"]).optional(),
  orderNumber: z.string().regex(/^[A-Z]{1,8}-[0-9]{1,16}$/).optional(), confirmBy: z.string().datetime(), delivery: z.enum(["pickup", "delivery"]),
  items: z.array(z.object({ productId: z.string().max(40).regex(/^(?:at-[1-9]\d*|p-[a-f0-9]{32})$/),
    quantity: z.number().int().min(1).max(999), unitPrice: z.number().int().positive().max(2147483647) }).strict()).min(1).max(100)
}).strict().refine(input => Boolean(input.onlinePayment) === Boolean(input.orderNumber) && !(input.onlinePayment && input.payment))
  .refine(input => new Set(input.items.map(item => item.productId)).size === input.items.length);

/** Use only the immutable published directory. Sharing the publisher's lock also
 * closes the legacy no-tariff path as soon as a zonal revision takes effect. */
async function validateTariff(ctx: DomainTransactionContext, input: z.infer<typeof showcaseOrderSchema>) {
  await ctx.tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext('delivery-tariff'))`);
  const quote = input.tariff;
  const [rule] = (await ctx.tx.execute<{
    revision: number; threshold_minor: number; fee_minor: number; zonal: boolean;
    zone_key: string | null; near_minor: number | null; standard_minor: number | null; difficult_minor: number | null;
  }>(sql`
    select t.revision, t.threshold_minor, t.fee_minor, p.tariff_revision is not null as zonal,
      p.directory -> ${quote?.destinationId ?? null}::text ->> 'zone' as zone_key,
      d.near_minor, d.standard_minor, d.difficult_minor
    from (select * from delivery_tariffs order by revision desc limit 1) t
    left join delivery_zone_publications p on p.tariff_revision=t.revision
    left join delivery_zone_drafts d on d.revision=p.draft_revision and d.catalog_version=p.catalog_version
  `)).rows;
  demand(rule, "Delivery tariff is unavailable.");
  if (!quote) {
    demand(!rule.zonal, "The current delivery tariff is required.");
    return null;
  }
  demand(quote.revision === rule.revision, "The delivery tariff has changed.");
  const pickup = input.delivery === "pickup";
  demand(pickup === Boolean(quote.pickupId), "Pickup location does not match delivery method.");
  let zone: string | null = null;
  let rate: number | null = null;
  if (rule.zonal && !pickup) {
    zone = rule.zone_key;
    demand(quote.destinationId && (zone === "near" || zone === "standard" || zone === "difficult"),
      "Select a settlement in the published directory.");
    rate = rule[`${zone}_minor`];
    demand(rate !== null, "Zone fee unavailable.");
  } else {
    demand(!quote.destinationId, "Unexpected delivery destination.");
  }
  const subtotal = input.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const fee = pickup || subtotal >= rule.threshold_minor ? 0 : rate ?? rule.fee_minor;
  demand(Number.isSafeInteger(subtotal) && subtotal + fee <= 2147483647, "Invalid order total.");
  demand(quote.feeMinor === fee, "Delivery charge does not match the saved tariff.");
  return { revision: rule.revision, subtotal, fee, zone, rate,
    pickupId: quote.pickupId ?? null, destinationId: quote.destinationId ?? null };
}

export async function reserveShowcaseItems(ctx: DomainTransactionContext, p: StorefrontPrincipal, key: string,
  input: z.infer<typeof showcaseOrderSchema>) {
  const terms = await validateTariff(ctx, input);
  await acquireDomainLocks(ctx.tx, { sharedAdvisoryKeys: [IDENTITY_CATALOG_LOCK, INVENTORY_CONFIGURATION_LOCK] });
  const [store] = await ctx.tx.select().from(storefronts).where(eq(storefronts.id, p.storefrontId));
  demand(store?.active && store.availabilityPoolId, "Missing availability pool.");
  const ids = input.items.map(item => item.productId);
  const initial = await readShowcaseRows(ctx.tx, store.key, ids);
  const initialActivated = (await readCanonicalActivations(ctx.tx,store.id)).filter(a=>ids.includes(a.external_id));
  const requestedSkuIds=[...new Set([...initial.map(r=>r.sku_id),...initialActivated.map(a=>a.sku_id)])];
  demand(requestedSkuIds.length>0,"Stock unavailable.");
  // Same complete lock order as ordinary reservations, including bundle components.
  const components=await ctx.tx.select().from(bundleComponents).where(inArray(bundleComponents.bundleSkuId,requestedSkuIds));
  const skuIds=[...new Set([...requestedSkuIds,...components.map(c=>c.componentSkuId)])];
  await acquireDomainLocks(ctx.tx,{advisoryKeys:requestedSkuIds.map(priceLockKey),skuIds});
  const ownedAllocations=await ctx.tx.select().from(allocations).where(and(eq(allocations.storefrontId,store.id),
    eq(allocations.poolId,store.availabilityPoolId),inArray(allocations.skuId,skuIds)));
  await acquireDomainLocks(ctx.tx,{allocationIds:ownedAllocations.map(a=>a.id)});
  const lockedIds=new Set(skuIds), lockedAllocations=new Set(ownedAllocations.map(a=>a.id));
  const rows = await readShowcaseRows(ctx.tx, store.key, ids);
  const activated = new Map((await readCanonicalActivations(ctx.tx,store.id)).map(a=>[a.external_id,a]));
  const deliveryPolicy = input.delivery === "pickup" ? "PAY_ON_PICKUP" : "CASH_ON_DELIVERY";
  const paymentMethod = input.onlinePayment ?? (input.payment === "card" ? "CARD" : deliveryPolicy);
  const timeout = store.reservationPolicyJson[paymentMethod];
  demand(Number.isInteger(timeout) && timeout > 0, "Invalid reservation timeout.");
  const now = await databaseNow(ctx.tx);
  const remaining = Date.parse(input.confirmBy) - now.getTime();
  demand(remaining > 0 && remaining <= 20 * 60_000, "Checkout confirmation window expired.");
  const [header] = await ctx.tx.insert(reservations).values({ id: createUuidV7(), storefrontId: store.id,
    storefrontOrderRef: input.orderNumber ?? key, paymentMethod, showcasePaymentDeclared: input.payment !== undefined || input.onlinePayment !== undefined, fulfillmentMode: "CONTROLLED_FULFILLMENT", showcaseHold: true,
    expiresAt: new Date(now.getTime() + (input.payment === "card" ? Math.min(timeout * 1000, remaining) : timeout * 1000)), createdByApiKeyId: p.apiKeyId, idempotencyKey: key }).returning();
  if (terms) {
    if (terms.pickupId) {
      demand((await ctx.tx.execute(sql`select id from pickup_locations
        where id=${terms.pickupId} and storefront_id=${store.id} and active for share`)).rowCount,
      "Pickup location does not belong to this store.");
    }
    await ctx.tx.execute(sql`insert into order_delivery_terms
      (reservation_id, tariff_revision, subtotal_minor, fee_minor, pickup_id, destination_key, zone_key, zone_fee_minor)
      values (${header!.id}, ${terms.revision}, ${terms.subtotal}, ${terms.fee}, ${terms.pickupId},
        ${terms.destinationId}, ${terms.zone}, ${terms.rate})`);
  }
  const lines: Line[] = [];
  const pools = new Map<string, string>();
  const prices = [];
  for (const item of input.items) {
    const canonical = activated.get(item.productId);
    if (canonical) {
      demand(lockedIds.has(canonical.sku_id),"Product changed during checkout.");
      const candidate=await readCanonicalCandidate(ctx.tx,store.id,item.productId);
      demand(candidate?.row.sku_id===canonical.sku_id && candidate.publicText(canonical.slug),"Canonical product is not published.");
      const facts=await getSkuReserveEligibility(ctx.tx,{skuId:canonical.sku_id,storefrontId:store.id,locale:"ka"});
      demand(facts.sellable && facts.price && facts.price.currency==="GEL" && (facts.price.basePriceMinor??0)>0,
        "The canonical product cannot be reserved.");
      demand(facts.stock.availableToSell>=item.quantity && item.unitPrice>=facts.price.basePriceMinor!,"Stock unavailable or price below source floor.");
      assertBundleSingleOwner(facts.stock.composedBundle,facts.stock.components);
      const [entry]=await ctx.tx.insert(reservationItems).values({id:createUuidV7(),reservationId:header!.id,
        storeProductRef:item.productId,skuId:canonical.sku_id,quantity:item.quantity,composedBundle:facts.stock.composedBundle,
        basePriceMinor:facts.price.basePriceMinor!,basePriceId:facts.price.id,currency:"GEL",vatIncluded:facts.price.vatIncluded}).returning();
      for(const component of facts.stock.components) {
        demand(component.allocationId && component.poolId && lockedIds.has(component.skuId) && lockedAllocations.has(component.allocationId),
          "Missing or changed canonical allocation.");
        const quantity=item.quantity*component.componentQuantity;
        demand(Number.isSafeInteger(quantity) && quantity>0 && quantity<=2147483647,"Component quantity overflow.");
        const [line]=await ctx.tx.insert(reservationLines).values({id:createUuidV7(),reservationId:header!.id,itemId:entry!.id,
          skuId:component.skuId,allocationId:component.allocationId,quantity,showcaseHold:true,
          parentBundleSkuId:facts.stock.composedBundle?canonical.sku_id:null,
          sellerMappingId:component.sellerMapping?.id,sellerAccountingItemId:component.sellerMapping?.accountingItemId,
          sellerAccountingName:component.sellerMapping?.accountingName,ownerMappingId:component.ownerMapping?.id,
          ownerAccountingItemId:component.ownerMapping?.accountingItemId,ownerAccountingName:component.ownerMapping?.accountingName}).returning();
        lines.push(line!);
        pools.set(component.allocationId,component.poolId);
      }
      prices.push({skuId:canonical.sku_id,finalUnitPriceMinor:item.unitPrice,currency:"GEL" as const});
      continue;
    }
    const row = rows.find(r => r.product?.id === item.productId);
    demand(row?.allocation_id && row.pool_id && row.product && lockedIds.has(row.sku_id) && lockedAllocations.has(row.allocation_id) && (row.shown_available ?? 0) >= item.quantity, "Stock unavailable.");
    const basePriceMinor = Math.round((row.product.price.base ?? 0) * 100);
    demand(basePriceMinor > 0 && item.unitPrice >= basePriceMinor, "Price unavailable or below the source floor.");
    const [entry] = await ctx.tx.insert(reservationItems).values({ id: createUuidV7(), reservationId: header!.id,
      storeProductRef: item.productId, skuId: row.sku_id, quantity: item.quantity, composedBundle: false, basePriceMinor, currency: "GEL",
      basePriceId: row.price_id, vatIncluded: row.price_vat }).returning();
    const [line] = await ctx.tx.insert(reservationLines).values({ id: createUuidV7(), reservationId: header!.id,
      itemId: entry!.id, skuId: row.sku_id, allocationId: row.allocation_id, quantity: item.quantity, showcaseHold: true }).returning();
    lines.push(line!);
    pools.set(row.allocation_id, row.pool_id);
    prices.push({ skuId: row.sku_id, finalUnitPriceMinor: item.unitPrice, currency: "GEL" as const });
  }
  await applyWorkflowStockMovements(ctx.tx, p, lines.map(line => ({
    ...movement(line, pools.get(line.allocationId)!, "RESERVE", line.quantity), paymentMethod })));
  await scheduleExpiry(ctx, header!);
  await ctx.recordAudit({ action: "RESERVATION_CREATED", entityType: "reservation", entityId: header!.id,
    after: { orderRef: key, mode: "CONTROLLED_FULFILLMENT", lines: lines.map(line => line.id) } });
  await ctx.emitOutboxEvent({ eventType: "RESERVATION_CREATED", storefrontId: store.id, aggregateType: "reservation",
    aggregateId: header!.id, payload: { reservationId: header!.id, orderRef: key, status: "RESERVED",
      expiresAt: header!.expiresAt.toISOString() }, consumers: ["storefront:" + store.id] });
  return { state: { header: header!, lines, pools }, confirmation: {
    deliveryMethod: input.delivery === "pickup" ? "PICKUP" as const : "COURIER" as const,
    // Internal staff deadline follows the storefront's existing hold policy.
    shipBy: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tbilisi" }).format(new Date(now.getTime() + store.reservationPolicyJson[deliveryPolicy] * 1000)), prices } };
}
