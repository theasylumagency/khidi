import { and, eq, sql } from "drizzle-orm";
import { accountingMappings, type DbExecutor } from "@khidi/db";
import { selectPrimaryMapping, withDomainTransaction, type DomainTransactionContext } from "@khidi/domain";
import { createUuidV7 } from "@khidi/shared";
import { accountingConnections, type AccountingConnection } from "./accounting-connections.ts";

type Due = { id: string; ledger_id: string; entity_id: string; body: string | null; last_error: string | null; attempts: number };
type Movement = { movement: string; occurredAt: Date | string; quantity: number; skuId: string;
  orderReference: string; orderItemId: string; itemQuantity: number; lineQuantity: number; bundle: boolean;
  unitPriceMinor: string | null; currency: string; vatIncluded: boolean | null;
  code: string | null; name: string | null; originalSaleId: string | null };

async function prepareBody(tx: DbExecutor, delivery: Due) {
  // Each recipient sees only its own accounting identity. A previously posted line
  // supplies the same code for a later correction even if the catalog was edited.
  const result = await tx.execute(sql`SELECT l.movement_type AS movement, l.created_at AS "occurredAt",
    l.sku_id AS "skuId", l.quantity, r.storefront_order_ref AS "orderReference", i.id AS "orderItemId",
    i.quantity AS "itemQuantity", rl.quantity AS "lineQuantity", i.composed_bundle AS bundle,
    i.final_unit_price_minor::text AS "unitPriceMinor", i.currency, i.vat_included AS "vatIncluded",
    COALESCE(prior.body::jsonb->>'accountingItemId', CASE WHEN l.movement_type='HANDOVER_OUT'
      THEN c.owner_accounting_item_id ELSE c.seller_accounting_item_id END) AS code,
    COALESCE(prior.body::jsonb->>'accountingName', CASE WHEN l.movement_type='HANDOVER_OUT'
      THEN c.owner_accounting_name ELSE c.seller_accounting_name END) AS name, c.id AS "originalSaleId"
    FROM stock_ledger l JOIN reservation_lines rl ON rl.id=l.reservation_line_id
    JOIN reservations r ON r.id=rl.reservation_id JOIN reservation_items i ON i.id=rl.item_id
    LEFT JOIN LATERAL (SELECT * FROM stock_ledger c WHERE c.reservation_line_id=rl.id AND c.movement_type='COMMIT'
      ORDER BY c.created_at,c.id LIMIT 1) c ON true
    LEFT JOIN accounting_deliveries prior ON prior.ledger_id=c.id AND prior.entity_id=${delivery.entity_id}::uuid
    WHERE l.id=${delivery.ledger_id}::uuid`);
  const row = result.rows[0] as Movement | undefined;
  if (!row) throw new Error("Missing accounting movement.");
  if (!row.code) {
    const mappings = await tx.select().from(accountingMappings).where(and(eq(accountingMappings.skuId, row.skuId),
      eq(accountingMappings.legalEntityId, delivery.entity_id), eq(accountingMappings.active, true)));
    const mapping = selectPrimaryMapping(mappings);
    if (!mapping) return null;
    row.code = mapping.accountingItemId;
    row.name = mapping.accountingName;
  }
  const { code, name, skuId: _skuId, ...facts } = row;
  return JSON.stringify({ version: 1, operationId: delivery.id, movementId: delivery.ledger_id,
    accountingItemId: code, accountingName: name, ...facts });
}

async function recordDelivery(ctx: DomainTransactionContext, id: string, action: string) {
  await ctx.recordAudit({ action, entityType: "accounting_delivery", entityId: id });
  await ctx.emitOutboxEvent({ eventType: "ACCOUNTING_DELIVERY_UPDATED", aggregateType: "accounting_delivery",
    aggregateId: id, payload: { action }, consumers: [] });
}

async function claim(db: DbExecutor, connection: AccountingConnection) {
  return withDomainTransaction(db, {}, async ctx => {
    const result = await ctx.tx.execute(sql`SELECT d.id,d.ledger_id,d.entity_id,d.body,d.last_error,d.attempts FROM accounting_deliveries d
      WHERE d.entity_id=${connection.entityId}::uuid AND d.destination=${connection.destination}
        AND d.delivered_at IS NULL AND d.next_attempt_at<=now() AND (d.leased_until IS NULL OR d.leased_until<=now())
        AND NOT EXISTS (SELECT 1 FROM accounting_deliveries earlier WHERE earlier.reservation_line_id=d.reservation_line_id
          AND earlier.entity_id=d.entity_id AND earlier.destination=d.destination AND earlier.position<d.position AND earlier.delivered_at IS NULL)
      ORDER BY d.next_attempt_at,d.position LIMIT 1 FOR UPDATE OF d SKIP LOCKED`);
    const delivery = result.rows[0] as Due | undefined;
    if (!delivery) return null;
    const body = delivery.body ?? await prepareBody(ctx.tx, delivery);
    if (!body) {
      await ctx.tx.execute(sql`UPDATE accounting_deliveries SET last_error='MAPPING_REQUIRED',
        next_attempt_at=now()+interval '1 minute', lease_token=NULL, leased_until=NULL WHERE id=${delivery.id}::uuid`);
      if (delivery.last_error !== "MAPPING_REQUIRED")
        await recordDelivery(ctx, delivery.id, "ACCOUNTING_MAPPING_REQUIRED");
      return null;
    }
    const lease = createUuidV7();
    await ctx.tx.execute(sql`UPDATE accounting_deliveries SET body=${body}, lease_token=${lease}::uuid,
      leased_until=now()+interval '30 seconds', attempts=attempts+1 WHERE id=${delivery.id}::uuid`);
    await recordDelivery(ctx, delivery.id, "ACCOUNTING_DELIVERY_CLAIMED");
    return { id: delivery.id, body, lease, attempts: delivery.attempts + 1 };
  });
}

/** The adapter persists the idempotency key with its posting before acknowledging it. */
export async function dispatchAccountingDeliveries(db: DbExecutor, send: typeof fetch = fetch) {
  const connections = accountingConnections();
  for (const connection of connections.values()) {
    const delivery = await claim(db, connection);
    if (!delivery) continue;
    let acknowledged = false;
    try {
      const response = await send(connection.endpoint, { method: "POST", redirect: "error",
        signal: AbortSignal.timeout(8000), headers: { "Content-Type": "application/json",
          Authorization: "Bearer " + connection.token, "Idempotency-Key": delivery.id }, body: delivery.body });
      acknowledged = [200, 201, 204].includes(response.status) && response.headers.get("Idempotency-Key") === delivery.id;
      await response.body?.cancel();
    } catch { /* An ambiguous response is retried with the identical key and body. */ }
    await withDomainTransaction(db, {}, async ctx => {
      const delay = Math.min(3600, 2 ** Math.min(delivery.attempts, 12));
      const result = await ctx.tx.execute(sql`UPDATE accounting_deliveries SET
        delivered_at=CASE WHEN ${acknowledged}::boolean THEN now() ELSE NULL END,
        last_error=CASE WHEN ${acknowledged}::boolean THEN NULL ELSE 'AWAITING_ACK' END,
        next_attempt_at=now()+make_interval(secs=>${delay}), lease_token=NULL, leased_until=NULL
        WHERE id=${delivery.id}::uuid AND lease_token=${delivery.lease}::uuid RETURNING id`);
      if (result.rows.length) await recordDelivery(ctx, delivery.id, acknowledged ? "ACCOUNTING_DELIVERED" : "ACCOUNTING_RETRY_SCHEDULED");
    });
  }
}

export async function pendingAccountingMappings(db: DbExecutor, skuId: string) {
  const result = await db.execute(sql`SELECT DISTINCT d.entity_id FROM accounting_deliveries d
    JOIN reservation_lines rl ON rl.id=d.reservation_line_id WHERE rl.sku_id=${skuId}::uuid
    AND d.delivered_at IS NULL AND d.last_error='MAPPING_REQUIRED'`);
  return new Set(result.rows.map(row => String(row.entity_id)));
}
