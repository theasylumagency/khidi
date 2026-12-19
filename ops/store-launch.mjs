/**
 * One-time bootstrap of a newly paired, empty storefront. Dry-run and apply
 * execute identical checks and movements. Only --apply commits the transaction.
 * The two input files are the primary published and destination source JSON
 * snapshots respectively. Use a fresh private output path for each run.
 */
import { readFile, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { getDb, closeAppPool, allocations, getPostgresError } from "../packages/db/src/index.ts";
import { createUuidV7 } from "../packages/shared/src/index.ts";
import { withDomainTransaction } from "../packages/domain/src/index.ts";
import { acquireDomainLocks, IDENTITY_CATALOG_LOCK, INVENTORY_CONFIGURATION_LOCK,
  priceLockKey, relationshipInventoryKey } from "../packages/domain/src/locking.ts";
import { lockCatalogV1Import } from "../packages/products/src/catalog-v1-sync.ts";
import { setStorefrontListing } from "../packages/products/src/index.ts";
import { commitPriceChanges } from "../packages/pricing/src/index.ts";
import { createStockPool, configureAvailabilityPool, setOnlineAvailability,
  storefrontInventoryKey } from "../packages/inventory/src/index.ts";
import { readShowcaseRows, storefrontHybridShowcase } from "../packages/publishing/src/showcase.ts";

const { sql } = createRequire(new URL("../packages/db/package.json", import.meta.url))("drizzle-orm");
const [domain, mode, ...extra] = process.argv.slice(2);
const apply = mode === "--apply";
const { LAUNCH_ACTOR_EMAIL: email, LAUNCH_PRIMARY_JSON: primaryPath, LAUNCH_TARGET_JSON: targetPath,
  LAUNCH_EXPECTED_JSON: outputPath, KHIDI_SHOWCASE_STOREFRONT_KEY: sourceKey } = process.env;
const count = 204;
const rollback = new Error("dry-run rollback");
let completed, written = false, stage = "INPUT";
class Stop extends Error {}
function check(ok, code) {
  if (!ok) throw new Stop(code);
}
function visible(catalog, code, expected = count) {
  check(Array.isArray(catalog?.products), code);
  const products = catalog.products.filter(p => p.visible === true);
  check(products.length === expected && new Set(products.map(p => p.id)).size === expected
    && new Set(products.map(p => p.slug)).size === expected
    && products.every(p => /^at-[1-9]\d*$/.test(p.id) && /^[a-z0-9-]+$/.test(p.slug)), code);
  return new Map(products.map(p => [p.id, p]));
}
function hybrid(catalog, code) {
  check(catalog.source?.kind === "khidi_api" && catalog.source.mode === "showcase"
    && catalog.source.orders === "staff_reservation" && catalog.source.transition === "canonical_v1"
    && catalog.source.canonical_activated_ids?.length === 0 && catalog.products.length === count, code);
  return visible(catalog, code);
}
function price(product) {
  const n = product.price?.base;
  const amount = Math.round(n * 100);
  check(product.price?.currency === "GEL" && Number.isSafeInteger(amount) && amount > 0
    && amount <= 2147483647 && amount / 100 === n, "UNPRICED_OR_INVALID_BASE");
  return amount;
}
async function snapshot(tx, storeId) {
  return (await tx.execute(sql`
    SELECT
      (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.allocation_id) FROM allocations a
        JOIN allocation_balances b ON a.id=b.allocation_id WHERE a.storefront_id=${storeId}) AS balances,
      (SELECT count(*) FROM stock_ledger WHERE storefront_id=${storeId}) AS movements,
      (SELECT count(*) FROM storefront_prices WHERE storefront_id=${storeId}) AS prices,
      (SELECT count(*) FROM storefront_listings WHERE storefront_id=${storeId}) AS listings,
      (SELECT jsonb_agg(jsonb_build_array(id,status,updated_at) ORDER BY id)
       FROM reservations WHERE storefront_id=${storeId}) AS holds`)).rows[0];
}
async function launch() {
  check(domain && /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(domain) && !extra.length && (apply || mode === undefined)
    && email && sourceKey && primaryPath && targetPath && outputPath && process.env.DATABASE_URL, "INPUT_REQUIRED");
  const primary = visible(JSON.parse(await readFile(primaryPath, "utf8")), "PRIMARY_SET");
  // The older source has 215 visible items. Only the 204 approved IDs are listed.
  const destination = visible(JSON.parse(await readFile(targetPath, "utf8")), "DESTINATION_SET", 215);
  const db = getDb();
  await db.transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout='5s'`);
    await tx.execute(sql`SET LOCAL statement_timeout='60s'`);
    stage = "ADMIN";
    const admins = (await tx.execute(sql`SELECT id FROM users WHERE active AND role='ADMIN'
      AND lower(email)=lower(${email}) FOR SHARE`)).rows;
    check(admins.length === 1, "ADMIN_NOT_UNIQUE");
    const actor = { userId: admins[0].id, correlationId: "launch_" + createUuidV7() };
    await withDomainTransaction(tx, actor, async ctx => {
      const t = ctx.tx;
      stage = "BINDINGS";
      // Serialize against catalog review, listing edits, pool switches and reservations.
      await lockCatalogV1Import(t, true);
      await acquireDomainLocks(t, { advisoryKeys: [IDENTITY_CATALOG_LOCK, INVENTORY_CONFIGURATION_LOCK] });
      const stores = (await t.execute(sql`
        SELECT st.id,st.key,lower(rtrim(st.domain,'.')) AS domain,st.seller_entity_id,st.availability_pool_id,
          e.prices_include_vat FROM storefronts st JOIN legal_entities e ON e.id=st.seller_entity_id
        WHERE st.active AND e.active AND (st.key=${sourceKey} OR lower(rtrim(st.domain,'.'))=${domain})
        ORDER BY st.id FOR NO KEY UPDATE OF st`)).rows;
      const source = stores.find(s => s.key === sourceKey);
      const dest = stores.find(s => s.domain === domain);
      check(stores.length === 2 && source?.availability_pool_id && dest && source.id !== dest.id, "STORE_PAIR");
      check(dest.prices_include_vat === true, "SELLER_VAT");
      const storefrontId = dest.id;
      process.env.KHIDI_ADDITIONAL_ORDER_STOREFRONTS = [process.env.KHIDI_ADDITIONAL_ORDER_STOREFRONTS, dest.key]
        .filter(Boolean).join(",");
      const existing = (await t.execute(sql`SELECT
        EXISTS(SELECT 1 FROM storefront_prices WHERE storefront_id=${storefrontId}) AS prices,
        EXISTS(SELECT 1 FROM storefront_listings WHERE storefront_id=${storefrontId}) AS listings,
        EXISTS(SELECT 1 FROM allocations WHERE storefront_id=${storefrontId}) AS allocations,
        EXISTS(SELECT 1 FROM stock_ledger WHERE storefront_id=${storefrontId}) AS ledger,
        EXISTS(SELECT 1 FROM reservations WHERE storefront_id=${storefrontId}) AS reservations,
        EXISTS(SELECT 1 FROM storefront_canonical_activations WHERE storefront_id=${storefrontId}) AS activations`)).rows[0];
      for (const [name, present] of Object.entries(existing)) check(!present, "EXISTING_" + name.toUpperCase());

      stage = "PLAN";
      const skuIds = (await t.execute(sql`SELECT sku_id FROM catalog_v1_items
        WHERE external_id IN (SELECT jsonb_array_elements_text(${JSON.stringify([...primary.keys()])}::jsonb))
        ORDER BY sku_id`)).rows.map(r => r.sku_id);
      check(skuIds.length === count && new Set(skuIds).size === count, "MAPPING");
      let poolId = dest.availability_pool_id;
      if (poolId) {
        const pool = (await t.execute(sql`SELECT id FROM stock_pools p
          WHERE p.id=${poolId} AND p.active AND p.owner_entity_id=${dest.seller_entity_id}
          AND NOT EXISTS(SELECT 1 FROM storefronts WHERE availability_pool_id=p.id AND id<>${storefrontId})
          AND NOT EXISTS(SELECT 1 FROM allocations WHERE pool_id=p.id)
          AND NOT EXISTS(SELECT 1 FROM stock_ledger WHERE pool_id=p.id)
          AND NOT EXISTS(SELECT 1 FROM pool_sku_balances WHERE pool_id=p.id) FOR NO KEY UPDATE`)).rows;
        check(pool.length === 1, "POOL_NOT_DEDICATED_OR_NOT_EMPTY");
      } else {
        const pool = await createStockPool(t, actor, { ownerEntityId: dest.seller_entity_id, name: "ონლაინ გაყიდვები · " + domain });
        poolId = pool.id;
        await configureAvailabilityPool(t, actor, { storefrontId, poolId });
      }
      check(poolId !== source.availability_pool_id, "SHARED_SOURCE_POOL");
      await acquireDomainLocks(t, { advisoryKeys: [
        relationshipInventoryKey(dest.seller_entity_id, dest.seller_entity_id), storefrontInventoryKey(storefrontId),
        ...skuIds.map(priceLockKey)
      ], skuIds });
      const before = await snapshot(t, source.id);
      const live = hybrid(await storefrontHybridShowcase(t, source.key), "LIVE_PRIMARY");
      const rows = (await readShowcaseRows(t, source.key)).filter(row => row.product);
      check(rows.length === count && rows.every(row => skuIds.includes(row.sku_id)), "ELIGIBLE_SET");
      const plan = rows.map(row => {
        const baseline = row.baseline;
        const id = baseline.id;
        const published = primary.get(id), historical = destination.get(id), actual = live.get(id);
        check(published && historical && actual && row.product.id === id
          && [published, historical, actual].every(p => p.slug === baseline.slug), "IDENTITY_MISMATCH");
        const amount = price(historical);
        check(amount === price(baseline), "HISTORICAL_BASE_MISMATCH");
        const available = row.shown_available;
        check(actual.availability.available_to_sell === available && published.availability?.available_to_sell === available
          && published.availability.status === actual.availability.status, "PRIMARY_STOCK_CHANGED");
        check(available === null || (Number.isSafeInteger(available) && available >= 0), "INVALID_STOCK");
        const temporary = row.assortment === "TEMP_OUT";
        const target = !temporary && available > 0 && actual.availability.status === "in_stock" ? 10 : 0;
        return { skuId: row.sku_id, id, slug: baseline.slug, amount, target, temporary, unknown: available === null };
      });
      const ten = plan.filter(p => p.target === 10).length;
      stage = "LISTINGS";
      const reason = "საწყისი კატალოგი · ისტორიული საბაზო ფასები და დროებითი ონლაინ ლიმიტები";
      for (const { skuId } of plan) await setStorefrontListing(t, actor, { skuId, storefrontId, enabled: true, reason });
      stage = "PRICES";
      const prices = await commitPriceChanges(t, actor, {
        source: "BULK", reason, changes: plan.map(p => ({ skuId: p.skuId, storefrontId,
          basePriceMinor: p.amount, vatIncluded: true, expectedPriceId: null }))
      });
      check(prices.rows.length === count, "PRICE_ROWS");

      stage = "LIMITS";
      // Establish initial status with each new allocation, so initial zeroes are
      // not mistaken for stock-loss events or new replenishment requests.
      const inserted = await t.insert(allocations).values(plan.map(p => ({
        id: createUuidV7(), poolId, storefrontId, skuId: p.skuId,
        alertState: p.target ? "NORMAL" : "OUT_OF_STOCK"
      }))).returning();
      check(inserted.length === count, "ALLOCATIONS");
      for (const row of inserted) await ctx.recordAudit({
        action: "ALLOCATION_CREATED", entityType: "allocation", entityId: row.id, after: row, reason
      });
      await acquireDomainLocks(t, { poolBalances: skuIds.map(skuId => ({ poolId, skuId })),
        allocationIds: inserted.map(a => a.id) });
      for (const p of plan) {
        const result = await setOnlineAvailability(t, actor, {
          storefrontId, skuId: p.skuId, target: p.target, idempotencyKey: createUuidV7()
        });
        check(result.body.previousAvailable === 0 && result.body.availableToSell === p.target
          && !result.body.committed && !result.body.reserved && result.body.poolId === poolId, "LIMIT_RESULT");
      }
      stage = "VERIFY";
      const projected = await storefrontHybridShowcase(t, dest.key);
      const checked = hybrid(projected, "TARGET_PROJECTION");
      for (const { id, slug, amount, target } of plan) {
        const p = checked.get(id);
        check(p && p.slug === slug && price(p) === amount && p.price.promo === null, "PROJECTED_PRICE_OR_ID");
        check(p.availability.available_to_sell === target && p.availability.status === (target ? "in_stock" : "out_of_stock"),
          "PROJECTED_STOCK");
      }
      const [facts] = (await t.execute(sql`SELECT
        (SELECT count(*)::int FROM stock_ledger WHERE pool_id=${poolId}) AS movements,
        (SELECT count(*)::int FROM replenishment_requests r JOIN allocations a ON a.id=r.allocation_id
          WHERE a.storefront_id=${storefrontId}) AS requests,
        (SELECT count(*)::int FROM allocation_balances b JOIN allocations a ON a.id=b.allocation_id
          WHERE a.storefront_id=${storefrontId} AND b.available_to_sell=0 AND b.reserved=0 AND b.committed=0) AS zeroes,
        (SELECT count(*)::int FROM reservations WHERE storefront_id=${storefrontId}) AS reservations`)).rows;
      check(facts.movements === 2 * ten && facts.requests === 0 && facts.zeroes === count - ten
        && facts.reservations === 0, "DESTINATION_LEDGER");
      check(isDeepStrictEqual(before, await snapshot(t, source.id)), "PRIMARY_CHANGED");
      await t.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
      completed = { products: count, prices: prices.rows.length, ten, zero: count - ten,
        temporary: plan.filter(p => p.temporary).length, unknown: plan.filter(p => p.unknown).length,
        ledger: facts.movements, replenishment: facts.requests, primaryUnchanged: true };
      stage = "WRITE_PROJECTION";
      await writeFile(outputPath, JSON.stringify(projected), { flag: "wx", mode: 0o600 });
      written = true;
    });
    if (!apply) throw rollback;
    stage = "COMMIT";
  });
}

try {
  await launch();
  console.log("STORE_LAUNCH_APPLIED", JSON.stringify(completed));
} catch (error) {
  if (error === rollback && written && !apply) {
    console.log("STORE_LAUNCH_DRY_OK", JSON.stringify(completed));
  } else {
    if (written) await unlink(outputPath).catch(() => {});
    const pg = getPostgresError(error);
    const reason = error instanceof Stop ? error.message :
      pg ? ["SQLSTATE", pg.code, /^[a-z_][a-z0-9_]{0,62}$/.test(pg.constraint ?? "") ? pg.constraint : ""].join(" ") :
      /^[A-Z_]{3,50}$/.test(error?.code ?? "") ? error.code : "CHECK_FAILED";
    console.error("STORE_LAUNCH_STOP", stage, reason);
    process.exitCode = 1;
  }
} finally {
  await closeAppPool();
}
