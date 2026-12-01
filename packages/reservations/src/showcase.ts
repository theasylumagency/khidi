import { eq } from "drizzle-orm";
import { reservationItems, reservationLines, reservations, storefronts } from "@khidi/db";
import type { DomainTransactionContext } from "@khidi/domain";
import { acquireDomainLocks, IDENTITY_CATALOG_LOCK, INVENTORY_CONFIGURATION_LOCK, priceLockKey } from "@khidi/domain/locking";
import { applyWorkflowStockMovements } from "@khidi/inventory/workflow";
import { readShowcaseRows } from "@khidi/publishing/showcase";
import { createUuidV7 } from "@khidi/shared";
import { z } from "zod";
import { databaseNow, demand, movement, scheduleExpiry, type Line, type StorefrontPrincipal } from "./internal.ts";

export const showcaseOrderSchema = z.object({
  action: z.literal("reserve"), confirmBy: z.string().datetime(), delivery: z.enum(["pickup", "delivery"]),
  items: z.array(z.object({ productId: z.string().max(40).regex(/^at-[1-9]\d*$/),
    quantity: z.number().int().min(1).max(999), unitPrice: z.number().int().positive().max(2147483647) }).strict()).min(1).max(100)
}).strict().refine(input => new Set(input.items.map(item => item.productId)).size === input.items.length);

export async function reserveShowcaseItems(ctx: DomainTransactionContext, p: StorefrontPrincipal, key: string,
  input: z.infer<typeof showcaseOrderSchema>) {
  await acquireDomainLocks(ctx.tx, { sharedAdvisoryKeys: [IDENTITY_CATALOG_LOCK, INVENTORY_CONFIGURATION_LOCK] });
  const [store] = await ctx.tx.select().from(storefronts).where(eq(storefronts.id, p.storefrontId));
  demand(store?.active && store.availabilityPoolId, "Missing availability pool.");
  const ids = input.items.map(item => item.productId);
  const initial = await readShowcaseRows(ctx.tx, store.key, ids);
  await acquireDomainLocks(ctx.tx, { advisoryKeys: initial.map(row => priceLockKey(row.sku_id)),
    skuIds: initial.map(row => row.sku_id),
    allocationIds: initial.flatMap(row => row.allocation_id ? [row.allocation_id] : []) });
  const rows = await readShowcaseRows(ctx.tx, store.key, ids);
  const paymentMethod = input.delivery === "pickup" ? "PAY_ON_PICKUP" : "CASH_ON_DELIVERY";
  const timeout = store.reservationPolicyJson[paymentMethod];
  demand(Number.isInteger(timeout) && timeout > 0, "Invalid reservation timeout.");
  const now = await databaseNow(ctx.tx);
  const remaining = Date.parse(input.confirmBy) - now.getTime();
  demand(remaining > 0 && remaining <= 20 * 60_000, "Checkout confirmation window expired.");
  const [header] = await ctx.tx.insert(reservations).values({ id: createUuidV7(), storefrontId: store.id,
    storefrontOrderRef: key, paymentMethod, fulfillmentMode: "CONTROLLED_FULFILLMENT", showcaseHold: true,
    expiresAt: new Date(now.getTime() + timeout * 1000), createdByApiKeyId: p.apiKeyId, idempotencyKey: key }).returning();
  const lines: Line[] = [];
  const pools = new Map<string, string>();
  const prices = [];
  for (const item of input.items) {
    const row = rows.find(r => r.product?.id === item.productId);
    demand(row?.allocation_id && row.pool_id && row.product && (row.available ?? 0) >= item.quantity, "Stock unavailable.");
    const basePriceMinor = Math.round((row.product.price.base ?? 0) * 100);
    demand(basePriceMinor > 0 && item.unitPrice >= basePriceMinor, "Price unavailable or below the source floor.");
    const [entry] = await ctx.tx.insert(reservationItems).values({ id: createUuidV7(), reservationId: header!.id,
      skuId: row.sku_id, quantity: item.quantity, composedBundle: false, basePriceMinor, currency: "GEL",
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
    shipBy: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tbilisi" }).format(header!.expiresAt), prices } };
}
