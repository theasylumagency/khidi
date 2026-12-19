/** Copy only the approved active pickup sites. A dry run rolls back all writes. */
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { getDb, closeAppPool, getPostgresError } from "../packages/db/src/index.ts";
import { withDomainTransaction } from "../packages/domain/src/index.ts";
import { createUuidV7 } from "../packages/shared/src/index.ts";
import { changePickup, pickupPoints } from "../packages/fulfillment/src/delivery-tariff.ts";

const { sql } = createRequire(new URL("../packages/db/package.json", import.meta.url))("drizzle-orm");
const [domain, mode, ...extra] = process.argv.slice(2);
const apply = mode === "--apply";
const { LAUNCH_ACTOR_EMAIL: email, KHIDI_SHOWCASE_STOREFRONT_KEY: sourceKey } = process.env;
const rollback = new Error("dry run");
class Stop extends Error {}
const check = (condition, code) => { if (!condition) throw new Stop(code); };
const sites = ["თბილის", "ოკამ", "ზესტაფონ"];
const branded = /rodo|როდო|agrotrade|აგროთრეიდ|khidi|ხიდი[.]app/iu;
function identify(row) {
  const fields = [row.name, row.address, row.hours];
  check(fields.every(s => s && s === s.trim() && !branded.test(s.normalize("NFKC").replace(/[\s._-]+/gu, ""))),
    "BRANDED_OR_INVALID_TEXT");
  for (const text of [row.name, row.address]) {
    const words = text.toLowerCase().split(/[^\p{L}]+/u);
    const matches = sites.filter(root => words.some(w => w === root + "ი" || w === root + "ის" || w === root + "ში"));
    check(matches.length < 2, "AMBIGUOUS_CITY");
    if (matches.length) return matches[0];
  }
  throw new Stop("UNAPPROVED_LOCATION");
}
function index(rows) {
  const map = new Map(rows.map(p => [identify(p), p]));
  check(map.size === rows.length && new Set(rows.map(p => p.address)).size === rows.length, "DUPLICATE_LOCATION");
  return map;
}
function identical(a, b) {
  return a && b && a.id !== b.id && a.storeId !== b.storeId
    && a.name === b.name && a.address === b.address && a.hours === b.hours;
}

let result;
try {
  check(domain && /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(domain) && !extra.length && (apply || mode === undefined)
    && email && sourceKey && process.env.DATABASE_URL, "INPUT_REQUIRED");
  await getDb().transaction(async tx => {
    await tx.execute(sql`SET LOCAL lock_timeout='5s'`);
    await tx.execute(sql`SET LOCAL statement_timeout='15s'`);
    const admins = (await tx.execute(sql`SELECT id FROM users WHERE active AND role='ADMIN'
      AND lower(email)=lower(${email}) FOR SHARE`)).rows;
    check(admins.length === 1, "ADMIN_NOT_UNIQUE");
    const staff = { type: "USER", userId: admins[0].id };
    await withDomainTransaction(tx, { userId: staff.userId }, async ({ tx: t }) => {
      // Lock both parent rows to serialize new FK references, and existing points
      // to prevent a concurrent archive between verification and insertion.
      const stores = (await t.execute(sql`SELECT st.id,st.key,lower(rtrim(st.domain,'.')) AS domain
        FROM storefronts st JOIN legal_entities e ON e.id=st.seller_entity_id
        WHERE st.active AND e.active AND (st.key=${sourceKey} OR lower(rtrim(st.domain,'.'))=${domain})
        ORDER BY st.id FOR UPDATE OF st`)).rows;
      const source = stores.find(s => s.key === sourceKey);
      const target = stores.find(s => s.domain === domain);
      check(stores.length === 2 && source && target && source.id !== target.id, "STORE_PAIR");
      await t.execute(sql`SELECT id FROM pickup_locations WHERE storefront_id IN (${source.id},${target.id})
        ORDER BY id FOR SHARE`);
      const before = await pickupPoints(t, source.id);
      const approved = index(before);
      check(approved.size === sites.length, "SOURCE_COUNT");
      const current = index(await pickupPoints(t, target.id));
      for (const [city, point] of current) check(identical(approved.get(city), point), "TARGET_CONFLICT");
      for (const [city, point] of approved) {
        if (current.has(city)) continue;
        const added = await changePickup(t, staff, createUuidV7(), {
          op: "add", store: target.id, name: point.name, address: point.address, hours: point.hours
        });
        check(added.status === 200 && added.body.id, "INSERT_FAILED");
      }
      const after = index(await pickupPoints(t, target.id));
      check(after.size === sites.length && sites.every(city => identical(approved.get(city), after.get(city))),
        "VERIFY_FAILED");
      check(isDeepStrictEqual(before, await pickupPoints(t, source.id)), "SOURCE_CHANGED");
      result = { active: after.size, created: after.size - current.size, unchanged: current.size,
        primaryUnchanged: true, exactText: true, independentIds: true };
    });
    if (!apply) throw rollback;
  });
  console.log("STORE_PICKUPS_APPLIED", JSON.stringify(result));
} catch (error) {
  if (error === rollback && result && !apply) console.log("STORE_PICKUPS_DRY_OK", JSON.stringify(result));
  else {
    console.error("STORE_PICKUPS_STOP", error instanceof Stop ? error.message : getPostgresError(error)?.code ?? "CHECK_FAILED");
    process.exitCode = 1;
  }
} finally {
  await closeAppPool();
}
