import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { closeAppPool, getDb, type DbExecutor } from "@khidi/db";
import { withDomainTransaction } from "@khidi/domain";
import { createUuidV7 } from "@khidi/shared";
import { setOnlineAvailability } from "./availability.ts";

// Published WooCommerce catalog IDs on 2026-12-04, from wc/store/v1/products,
// catalog_visibility=catalog, ordered by ID. This is a one-time opening balance.
const visibleIds = [
  7171, 7172, 7177, 7179, 7181, 7185, 7187, 7190, 7193, 7196, 7198, 7200, 7216, 7218,
  7221, 7223, 7228, 7230, 7276, 7281, 7283, 7285, 7290, 7292, 7296, 7299, 7328, 7336,
  7338, 7353, 7359, 7362, 7366, 7369, 7378, 7381, 7385, 7394, 7396, 7398, 7402, 7405,
  7407, 7409, 7411, 7421, 7425, 7430, 7435, 7439, 7446, 7451, 7453, 7455, 7459, 7462,
  7464, 7470, 7474, 7481, 7487, 7506, 7510, 7514, 7526, 7529, 7532, 7535, 7565, 7577,
  7590, 7594, 7732, 7737, 7753, 7763, 7772, 7778, 7815, 7820, 7829, 7873, 7888, 7913,
  7922, 7932, 7936, 7958, 7969, 7980, 7982, 7986, 7990, 7997, 8000, 8004, 8007, 8011,
  8014, 8017, 8025, 8045, 8050, 8054, 8061, 8064, 8067, 8070, 8077, 8080, 8084, 8090,
  8095, 8098, 8109, 8115, 8119, 8128, 8132, 8135, 8139, 8140, 8146, 8147, 8148, 8149,
  8150, 8161, 8163, 8164, 8165, 8167, 8169, 8182, 8183, 8193, 8196, 8203, 8204, 8206,
  8207, 8209, 8212, 8226, 8233, 8238, 8240, 8241, 8267, 8294, 8297, 8298, 8299, 8300,
  8301, 8303, 8315, 8334, 8344, 8349, 8360, 8366, 8373, 8385, 8403, 8412, 8416, 8425,
  8442, 8449, 8454, 8462, 8473, 8481, 8493, 8500, 8506, 8513, 8529, 8549, 8554, 8559,
  8562, 8565, 8601, 8605, 8610, 8617, 8625, 8628, 8706, 8734, 8738, 8742, 8746, 8750,
  8755, 8760, 8763, 8766, 8770, 8773, 8777, 8785, 8789, 8792, 8796, 8797, 8803, 8806,
  8810, 8816, 9480, 9507, 9515, 9519, 9521,
];
const mq170gsId = 7171;
const openingAction = "LEGACY_VISIBLE_OPENING_STOCK_20261204";

interface Candidate {
  wordpress_id: number;
  sku_id: string;
  slug: string;
  assortment: string | null;
  archived: boolean;
  blocked: boolean;
  previous: number | null;
}

export async function initializeLegacyStock(db: DbExecutor, storeKey: string, email: string, apply: boolean) {
  return db.transaction(async tx => {
    const [store] = (await tx.execute<{id: string}>(sql`
      SELECT st.id FROM storefronts st JOIN stock_pools p ON p.id=st.availability_pool_id AND p.active
      WHERE st.key=${storeKey} AND st.active`)).rows;
    if (!store) throw new Error("Active showcase storefront with an availability pool required.");
    const [admin] = (await tx.execute<{id: string}>(sql`
      SELECT id FROM users WHERE active AND role='ADMIN' AND lower(email)=lower(${email})`)).rows;
    if (!admin) throw new Error("Active inventory administrator required.");
    if (apply) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${openingAction + store.id}, 0))`);
    const [done] = (await tx.execute<{after_json: Record<string, unknown>}>(sql`
      SELECT after_json FROM audit_logs WHERE entity_type='storefront' AND entity_id=${store.id}
      AND action=${openingAction} LIMIT 1`)).rows;
    if (done) return { status: "already_applied", original: done.after_json };

    const rows = (await tx.execute<Candidate & Record<string, unknown>>(sql`
      SELECT v.wordpress_id, v.sku_id, v.baseline->>'slug' AS slug, f.response->>'assortment' AS assortment,
        s.lifecycle_state='ARCHIVED' AS archived,
        (s.is_composed_bundle OR s.identity_confidence='CONFLICT') AS blocked, ab.available_to_sell AS previous
      FROM catalog_v1_editorial v JOIN skus s ON s.id=v.sku_id
      JOIN storefronts st ON st.id=${store.id}
      LEFT JOIN catalog_feedback_entries f ON f.id=v.submission_id
      LEFT JOIN allocations a ON a.storefront_id=st.id AND a.pool_id=st.availability_pool_id AND a.sku_id=s.id
      LEFT JOIN allocation_balances ab ON ab.allocation_id=a.id
      WHERE v.wordpress_id IN (${sql.join(visibleIds.map(id => sql`${id}`), sql`, `)})
      ORDER BY v.sku_id`)).rows;
    // 7353 was deliberately excluded from the curated import.
    const mapped = new Set(rows.map(row => row.wordpress_id));
    const unmapped = visibleIds.filter(id => !mapped.has(id));
    if (unmapped.some(id => id !== 7353) || rows.find(row => row.wordpress_id === mq170gsId)?.slug !== "motobloki-hiromiki-mq170gs") {
      throw new Error("The imported catalog does not match the opening stock snapshot.");
    }
    const skipped: number[] = [], zero: number[] = [];
    let ten = 0, changed = 0;
    const actor = { userId: admin.id, correlationId: createUuidV7() };
    for (const row of rows) {
      if (row.archived || row.blocked || row.assortment === "DISCONTINUED") {
        skipped.push(row.wordpress_id);
        continue;
      }
      const target = row.wordpress_id === mq170gsId || row.assortment === "TEMP_OUT" || row.assortment === "ON_ORDER" ? 0 : 10;
      if (target === 0) zero.push(row.wordpress_id);
      else ten++;
      if (row.previous === target) continue;
      changed++;
      if (apply) await setOnlineAvailability(tx, actor, {
        storefrontId: store.id, skuId: row.sku_id, target, idempotencyKey: createUuidV7()
      });
    }
    if (!zero.includes(mq170gsId)) throw new Error("MQ170GS could not be assigned zero stock.");
    const summary = { oldCatalog: visibleIds.length, mapped: mapped.size, ten, zero, skipped, unmapped, changed };
    if (apply) await withDomainTransaction(tx, actor, ctx => ctx.recordAudit({
      action: openingAction, entityType: "storefront", entityId: store.id, after: summary,
      reason: "One-time opening availability for the published legacy assortment"
    }));
    return { status: apply ? "applied" : "preview", ...summary };
  }, { isolationLevel: "serializable", accessMode: apply ? "read write" : "read only" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { admin: { type: "string" }, apply: { type: "boolean" } } });
    const storeKey = process.env.KHIDI_SHOWCASE_STOREFRONT_KEY;
    if (!process.env.DATABASE_URL || !storeKey || !values.admin) throw new Error(
      "Set DATABASE_URL, KHIDI_SHOWCASE_STOREFRONT_KEY and pass --admin EMAIL. Preview is the default.");
    console.log(JSON.stringify(await initializeLegacyStock(getDb(), storeKey, values.admin, !!values.apply)));
  } finally {
    await closeAppPool();
  }
}
