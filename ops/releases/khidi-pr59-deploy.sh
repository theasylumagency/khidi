#!/usr/bin/env bash
set -euo pipefail
umask 022
cd /srv/agrotrade/khidi
live=$PWD
base56=56616ae45a4990f0d06619b5d6060a921ed38a7c
base57=e74b357d8ae7eb346cf07094f85c5c4b1c88325f
base58=7be3cfb293d5ef73b809844d01838dc2dfaefca4
target=7bea0747b2b8e015c6f65819580ed3685a0ec1be
hub=khidi-hub.service
worker=khidi-worker.service
pg=agrotrade-hub-postgres
dbname=agrotrade_hub
previous_migration=0072_storefront_canonical_activation.sql
round_migration=0073_catalog_feedback_follow_up.sql
photo_migration=0074_catalog_review_mq170gs_photos.sql
size_migration=0075_catalog_feedback_round_size.sql
fitment_migration=0076_fitment_review.sql
base="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$base"
exec 9>"$base/khidi-deploy.lock"
flock -n 9 || { echo DEPLOY_ALREADY_RUNNING; exit 1; }
cpdir=$(mktemp -d "$base/pr59-XXXXXXXX")
echo "CHECKPOINT=$cpdir"
sudo -v

sql_read() {
  sudo docker exec "$pg" psql -XAtw -v ON_ERROR_STOP=1 -U hub_migrator -d "$dbname" -c "$1"
}

health() {
  for attempt in {1..30}; do
    if curl -fs --max-time 3 -H 'Host: app.khidi.app' http://127.0.0.1:3100/api/health -o "$cpdir/health.json" &&
      node -e 'const h=require(process.argv[1]); process.exit(h.service==="khidi-hub" && h.status==="ok" && h.database==="connected" ? 0 : 1)' "$cpdir/health.json"
    then return 0; fi
    sleep 1
  done
  echo KHIDI_HEALTH_FAILED
  return 1
}

clean_checkout() {
  [[ "$(git branch --show-current)" == main ]] && git diff --quiet && git diff --cached --quiet ||
    { echo CHECK_MAIN_AND_TRACKED_CHANGES; return 1; }
}
git fetch --quiet origin main
git merge-base --is-ancestor "$target" FETCH_HEAD
clean_checkout
head=$(git rev-parse HEAD)
old=$head
[[ "$head" == "$base56" || "$head" == "$base57" || "$head" == "$base58" || "$head" == "$target" ]] || { echo "UNEXPECTED_HEAD=$head"; exit 1; }

KHIDI_SHOWCASE_STOREFRONT_KEY=$(systemctl show "$hub" -p Environment --value | python3 -c '
import shlex, sys
prefix="KHIDI_SHOWCASE_STOREFRONT_KEY="
print(next((v[len(prefix):] for v in shlex.split(sys.stdin.read()) if v.startswith(prefix)), ""))')
if [[ -z "$KHIDI_SHOWCASE_STOREFRONT_KEY" ]]; then
  KHIDI_SHOWCASE_STOREFRONT_KEY=$(env -u KHIDI_SHOWCASE_STOREFRONT_KEY node --env-file=/etc/khidi/hub.env -p 'process.env.KHIDI_SHOWCASE_STOREFRONT_KEY || ""')
fi
test -n "$KHIDI_SHOWCASE_STOREFRONT_KEY" || { echo PILOT_STOREFRONT_KEY_MISSING; exit 1; }
export KHIDI_SHOWCASE_STOREFRONT_KEY

history_snapshot() {
  sql_read "SELECT 'entries|'||count(*)||'|'||md5(COALESCE(string_agg((jsonb_build_object('round_no',NULL) || to_jsonb(x))::text,'' ORDER BY x.id),'')) FROM catalog_feedback_entries x
    UNION ALL SELECT 'cards|'||count(*)||'|'||md5(COALESCE(string_agg(to_jsonb(x)::text,'' ORDER BY round_no,position),'')) FROM catalog_feedback_round_cards x
    UNION ALL SELECT 'revisions|'||count(*)||'|'||md5(COALESCE(string_agg(to_jsonb(x)::text,'' ORDER BY round_no,position,revision),'')) FROM catalog_feedback_round_card_revisions x
    UNION ALL SELECT 'closures|'||count(*)||'|'||md5(COALESCE(string_agg(to_jsonb(x)::text,'' ORDER BY round_no),'')) FROM catalog_feedback_round_closures x
    UNION ALL SELECT 'decisions|'||count(*)||'|'||md5(COALESCE(string_agg(to_jsonb(x)::text,'' ORDER BY round_no),'')) FROM catalog_feedback_round_decisions x
    UNION ALL SELECT 'surveys|'||count(*)||'|'||md5(COALESCE(string_agg(to_jsonb(x)::text,'' ORDER BY round_no),'')) FROM catalog_feedback_round_surveys x
    UNION ALL SELECT 'editorial|'||count(*)||'|'||md5(COALESCE(string_agg(to_jsonb(x)::text,'' ORDER BY sku_id),'')) FROM catalog_v1_editorial x
    UNION ALL SELECT 'activations|'||count(*)||'|'||md5(COALESCE(string_agg(to_jsonb(x)::text,'' ORDER BY storefront_id,sku_id),'')) FROM storefront_canonical_activations x
    ORDER BY 1"
}

photo_manifest() {
  # Predict precisely which missing links the one-time migration should append.
  local include_new=$1
  sql_read "WITH eligible AS (
    SELECT dst.batch_id,dst.id AS product_id,ln.photo_id,ln.position AS source_position
    FROM catalog_legacy_products dst JOIN catalog_legacy_products src ON src.batch_id=dst.batch_id
    JOIN catalog_review_photo_links ln ON ln.product_id=src.id
    JOIN catalog_review_photos ph ON ph.id=ln.photo_id AND ph.batch_id=dst.batch_id
    WHERE $include_new AND dst.wordpress_id=7171 AND src.wordpress_id=7393 AND ph.source_url LIKE 'review:%'
      AND NOT EXISTS (SELECT 1 FROM catalog_review_photo_links old WHERE old.product_id=dst.id AND old.photo_id=ln.photo_id)
      AND NOT EXISTS (SELECT 1 FROM catalog_review_photo_work w JOIN catalog_review_photo_test_resets r
          ON r.product_id=w.product_id AND r.actor_id=w.actor_id AND w.created_at<=r.cutoff_at
          WHERE w.photo_id=ln.photo_id AND w.product_id=src.id AND w.kind IN ('UPLOAD','ACCEPT'))
  ), expected AS (
    SELECT batch_id,product_id,photo_id,position FROM catalog_review_photo_links
    UNION ALL
    SELECT e.batch_id,e.product_id,e.photo_id,COALESCE((SELECT max(l.position) FROM catalog_review_photo_links l
      WHERE l.product_id=e.product_id),0)+row_number() OVER (PARTITION BY e.product_id ORDER BY e.source_position) FROM eligible e
  ) SELECT batch_id,product_id,photo_id,position FROM expected ORDER BY batch_id,product_id,position"
}

schema_check() {
  local release=$1 file checksum shape
  for file in "$round_migration" "$photo_migration" "$size_migration" "$fitment_migration"; do
    checksum=$(sha256sum "$release/packages/db/migrations/$file" | cut -d' ' -f1)
    [[ "$(sql_read "SELECT checksum FROM _schema_migrations WHERE filename='$file'")" == "$checksum" ]] || { echo "BAD_MIGRATION=$file"; return 1; }
  done
  shape=$(sql_read "SELECT EXISTS (SELECT 1 FROM pg_constraint
    WHERE conrelid='catalog_feedback_round_cards'::regclass AND pg_get_constraintdef(oid)='UNIQUE (round_no, wordpress_id)')
    AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
      AND table_name='catalog_feedback_entries' AND column_name='round_no' AND is_nullable='YES')
    AND EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='catalog_feedback_one_submission'::regclass AND indisunique AND indisvalid)
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='catalog_feedback_round_cards'::regclass
      AND conname='catalog_feedback_round_cards_position_check' AND convalidated
      AND translate(pg_get_constraintdef(oid),chr(34),'') LIKE '%position <= 50%')
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='catalog_feedback_round_closures'::regclass
      AND conname='catalog_feedback_round_closures_counts_check' AND convalidated)
    AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='fitment_reviews'::regclass AND contype='p' AND pg_get_constraintdef(oid)='PRIMARY KEY (sku_id)')
    AND has_table_privilege('hub_app','fitment_reviews','SELECT')
    AND has_table_privilege('hub_app','fitment_reviews','INSERT')
    AND has_table_privilege('hub_app','fitment_reviews','UPDATE')
    AND NOT has_table_privilege('hub_app','fitment_reviews','DELETE')
    AND has_table_privilege('hub_app','catalog_v1_editorial','SELECT')
    AND NOT has_table_privilege('hub_app','catalog_feedback_entries','UPDATE')
    AND NOT has_table_privilege('hub_app','catalog_feedback_entries','DELETE')")
  [[ "$shape" == t ]] || { echo REVIEW_SCHEMA_CHECK_FAILED; return 1; }
}

catalog_check() (
  cd "$1"
  NODE_ENV=production node --env-file=/etc/khidi/hub.env --import tsx --input-type=module - "$2" "$cpdir" <<'NODE'
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {getDb,closeAppPool} from "./packages/db/src/client.ts";
import {storefrontHybridShowcase} from "./packages/publishing/src/showcase.ts";
const [mode,dir]=process.argv.slice(2);
try {
  if(mode!=="before"){
    const {roundAction,roundFinished}=await import("./packages/catalog-review/src/rounds.ts");
    function accepts(n) {
      const cards=Array.from({length:n},(_,i)=>({wp:i+1,type:"ტიპი",name:"ნიმუში",description:"აღწერა",facts:[],kit:[],links:[],questions:[]}));
      return roundAction.safeParse({action:"OPEN",round:1,choice:"KEEP",note:"შემოწმება",cards}).success;
    }
    for(const n of [0,1,2,20,50,51]) assert.equal(accepts(n),n>=1 && n<=50,"Unexpected set size rule: "+n);
    assert.equal(roundFinished([{submitted:true},{submitted:false}],null),false);
    assert.equal(roundFinished([{submitted:true},{submitted:true}],null),true);
  }
  const feed=await storefrontHybridShowcase(getDb(),process.env.KHIDI_SHOWCASE_STOREFRONT_KEY);
  assert.equal(feed.source.transition,"canonical_v1");
  assert.equal(feed.source.orders,"staff_reservation");
  const rows=feed.products.map(p=>[p.id,p.slug,p.price]).sort((a,b)=>a[0].localeCompare(b[0]));
  assert.equal(new Set(rows.map(r=>r[0])).size,rows.length);
  assert.equal(new Set(rows.map(r=>r[1])).size,rows.length);
  const active=[...feed.source.canonical_activated_ids].sort();
  const snapshot=JSON.stringify({rows,active});
  if(mode==="before") await writeFile(dir+"/store-before.json",snapshot,{mode:0o600});
  if(mode==="stage") assert.equal(snapshot,await readFile(dir+"/store-before.json","utf8"),"Store identity, URLs, source prices or activations changed");
  console.log("HYBRID_CATALOG_OK "+JSON.stringify({products:rows.length,activated:active.length}));
} finally {await closeAppPool();}
NODE
)

fitment_check() (
  cd "$1"
  NODE_ENV=production node --env-file=/etc/khidi/hub.env --import tsx --input-type=module - <<'FIT59'
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {getDb,closeAppPool} from "./packages/db/src/client.ts";
import {fitmentQueue} from "./packages/catalog-review/src/fitment.ts";
import {storefrontHybridShowcase} from "./packages/publishing/src/showcase.ts";
const require = createRequire(resolve("packages/db/package.json"));
const {sql} = require("drizzle-orm");
const routes = require(resolve("apps/hub/.next/server/app-paths-manifest.json"));
assert.ok(routes["/review/fitment/page"], "Missing fitment page in production build");
assert.ok(routes["/api/catalog-review/fitment/route"], "Missing fitment API in production build");
try {
  await getDb().transaction(async tx => {
    const [admin] = (await tx.execute(sql`SELECT id FROM users WHERE active AND role='ADMIN' ORDER BY id LIMIT 1`)).rows;
    assert.ok(admin, "No active administrator for the read-only queue check");
    const queue = await fitmentQueue(tx, {role:"ADMIN",userId:admin.id,authMethod:"OFFICE_PASSWORD_TOTP"});
    assert.equal(new Set(queue.map(r => r.sku)).size, queue.length, "Duplicate SKU in fitment queue");
    const decisions = (await tx.execute(sql`SELECT COALESCE(i.external_id,'p-'||replace(r.sku_id::text,'-','')) AS id,r.kind,r.state
      FROM fitment_reviews r LEFT JOIN catalog_v1_items i ON i.sku_id=r.sku_id`)).rows;
    const approved = new Map(decisions.filter(r => ["confirmed","partial"].includes(r.state)).map(r => [r.id,r.kind]));
    const feed = await storefrontHybridShowcase(tx,process.env.KHIDI_SHOWCASE_STOREFRONT_KEY);
    const visible = new Set(feed.products.map(p => p.id));
    const published = feed.products.filter(p => p.reviewed_fitment != null);
    for (const p of published) {
      assert.equal(p.reviewed_fitment.kind,approved.get(p.id),"Published fitment lacks a current review");
      assert.deepEqual(Object.keys(p.reviewed_fitment).sort(),["axle","engine","kind","tire"]);
      for (const link of p.relations.filter(r => r.type === "fits" && r.reason === "ამ მოდელთან თავსებადობა გადამოწმებულია.")) {
        assert.ok(visible.has(link.product_id),"Reviewed model link leaves store assortment");
      }
    }
    console.log("FITMENT_REVIEW_OK "+JSON.stringify({
      models:queue.filter(r => r.kind === "model").length,
      parts:queue.filter(r => r.kind === "part").length,
      pending:queue.filter(r => r.state === "pending").length,
      decisions:decisions.length,published:published.length
    }));
  }, {accessMode:"read only",isolationLevel:"repeatable read"});
} finally { await closeAppPool(); }
FIT59
)

# Fall back only if the old Hub can still interpret all saved review decisions.
can_run_old() {
  local v
  v=$(sql_read "SELECT filename FROM _schema_migrations ORDER BY filename DESC LIMIT 1") || return 1
  if [[ "$v" == "$previous_migration" ]]; then return 0; fi
  [[ "$v" == "$round_migration" || "$v" == "$photo_migration" || "$v" == "$size_migration" || "$v" == "$fitment_migration" ]] || return 1
  if [[ "$v" == "$fitment_migration" ]]; then
    v=$(sql_read "SELECT NOT EXISTS (SELECT 1 FROM fitment_reviews)") || return 1
    [[ "$v" == t ]] || return 1
  fi
  if [[ "$old" == "$base58" ]]; then return 0; fi
  v=$(sql_read "SELECT NOT EXISTS (SELECT 1 FROM catalog_feedback_round_cards GROUP BY round_no HAVING count(*)<>20 OR max(position)>20)
    AND NOT EXISTS (SELECT 1 FROM catalog_feedback_round_closures WHERE submitted_count+draft_count+untouched_count<>20)") || return 1
  [[ "$v" == t ]] || return 1
  if [[ "$old" == "$base57" ]]; then return 0; fi
  v=$(sql_read "SELECT NOT EXISTS (SELECT 1 FROM catalog_feedback_entries WHERE round_no IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM catalog_feedback_round_cards GROUP BY wordpress_id HAVING count(*)>1)") || return 1
  [[ "$v" == t ]]
}

apply_migration() (
  cd "$stage"
  # Use the repository runner. Feed the operations-only credential through a pipe.
  sudo docker exec "$pg" sh -ec '
    if [ -n "${POSTGRES_PASSWORD_FILE:-}" ]; then cat "$POSTGRES_PASSWORD_FILE";
    else printf %s "${POSTGRES_PASSWORD:?database owner credential missing}"; fi' |
    NODE_ENV=production node --env-file=/etc/khidi/hub.env --import tsx --input-type=module -e '
      import {readFileSync} from "node:fs";
      import {createMigratorPool} from "./packages/db/src/client.ts";
      import {runMigrations} from "./packages/db/src/migrate.ts";
      const url=new URL(process.env.DATABASE_URL);
      if(url.pathname!=="/agrotrade_hub" || decodeURIComponent(url.username)!=="hub_app") throw Error("Unexpected runtime database");
      url.username="hub_migrator";
      url.password=encodeURIComponent(readFileSync(0,"utf8").replace(/\r?\n$/,""));
      process.env.DATABASE_MIGRATOR_URL=url.toString();
      const pool=createMigratorPool();
      try {
        const {rows}=await pool.query("SELECT current_database() AS db,current_user AS role,(SELECT system_identifier::text FROM pg_control_system()) AS cluster");
        if(rows[0].db!=="agrotrade_hub" || rows[0].role!=="hub_migrator" || rows[0].cluster!==process.argv[5]) throw Error("Database identity mismatch");
      } finally { await pool.end(); }
      const {applied}=await runMigrations();
      if(applied.some(name=>!process.argv.slice(1,5).includes(name))) throw Error("Unexpected migration applied");
      console.log("MIGRATIONS_THROUGH_0076_OK");
    ' "$round_migration" "$photo_migration" "$size_migration" "$fitment_migration" "$cluster"
)

services_ok() {
  systemctl is-active --quiet "$hub" && systemctl is-active --quiet "$worker" && health
}
if [[ "$head" != "$target" ]]; then
  services_ok
  prev_schema=$(sql_read "SELECT filename FROM _schema_migrations ORDER BY filename DESC LIMIT 1")
  [[ "$prev_schema" == "$previous_migration" || "$prev_schema" == "$round_migration" || "$prev_schema" == "$photo_migration" || "$prev_schema" == "$size_migration" || "$prev_schema" == "$fitment_migration" ]] || { echo "UNEXPECTED_MIGRATION=$prev_schema"; exit 1; }
  if [[ "$old" == "$base57" && "$prev_schema" < "$photo_migration" ]]; then echo CODE_SCHEMA_MISMATCH; exit 1; fi
  if [[ "$old" == "$base58" && "$prev_schema" < "$size_migration" ]]; then echo CODE_SCHEMA_MISMATCH; exit 1; fi
  stage="$cpdir/source"
  mkdir "$stage"
  git archive "$target" | tar -x -C "$stage"
  (
    cd "$stage"
    CI=1 corepack pnpm install --frozen-lockfile --prod=false --prefer-offline
    cd apps/hub
    NODE_ENV=production node - <<'BUILD'
process.loadEnvFile("/etc/khidi/hub.env");
const {spawnSync}=require("node:child_process");
const r=spawnSync(process.execPath,["./node_modules/next/dist/bin/next","build","--webpack"],{stdio:"inherit"});
if(r.error) throw r.error;
process.exit(r.status??1);
BUILD
  )
  test -s "$stage/apps/hub/.next/BUILD_ID"
  test -s apps/hub/.next/BUILD_ID
  cp "$stage/apps/hub/.next/BUILD_ID" "$cpdir/target.build-id"
  diff_migrations=$(git diff --name-only "$old" "$target" -- packages/db/migrations)
  expected_diff="packages/db/migrations/$fitment_migration"
  if [[ "$old" != "$base58" ]]; then
    expected_diff=$(printf '%s\n' "packages/db/migrations/$size_migration" "$expected_diff")
  fi
  if [[ "$old" == "$base56" ]]; then
    expected_diff=$(printf '%s\n' "packages/db/migrations/$round_migration" "packages/db/migrations/$photo_migration" "$expected_diff")
  fi
  [[ "$diff_migrations" == "$expected_diff" ]] || { echo UNEXPECTED_MIGRATION_DIFF; exit 1; }
  (
    cd "$stage/packages/db/migrations"
    for file in *.sql; do
      if [[ "$file" < "$round_migration" ]]; then
        sha256sum "$file"
      fi
    done | LC_ALL=C sort -k2
  ) > "$cpdir/expected-history"
  sql_read "SELECT checksum||'  '||filename FROM _schema_migrations WHERE filename NOT IN ('$round_migration','$photo_migration','$size_migration','$fitment_migration') ORDER BY filename COLLATE \"C\"" > "$cpdir/db-history"
  cmp "$cpdir/expected-history" "$cpdir/db-history" || { echo MIGRATION_HISTORY_MISMATCH; exit 1; }
  cluster=$(sql_read "SELECT system_identifier::text FROM pg_control_system()")
  [[ "$cluster" =~ ^[0-9]+$ ]]
  pending=$(sql_read "SELECT count(*) FROM catalog_review_photo_work w WHERE w.kind='RENDER'
    AND NOT EXISTS (SELECT 1 FROM catalog_review_photo_test_resets r WHERE r.product_id=w.product_id AND r.actor_id=w.actor_id AND w.created_at<=r.cutoff_at)
    AND NOT EXISTS (SELECT 1 FROM catalog_review_photo_work t WHERE t.parent_id=w.id AND t.kind IN ('PREVIEW','FAILED'))")
  [[ "$pending" == 0 ]] || { echo "PHOTO_RENDER_PENDING=$pending"; exit 1; }
  clean_checkout
  [[ "$(git rev-parse HEAD)" == "$old" ]]
  rollback() {
    rc=$?
    trap - EXIT INT TERM HUP
    echo "DEPLOY_INTERRUPTED CHECKPOINT=$cpdir"
    if ! sudo systemctl stop "$hub" "$worker"; then echo SERVICE_STOP_UNCONFIRMED; exit "$rc"; fi
    if ! can_run_old; then
      echo "FORWARD_FIX_REQUIRED: the prior release cannot safely interpret the review data, or the check failed."
      if [[ "$(git rev-parse HEAD)" == "$target" ]] && cmp -s "$cpdir/target.build-id" apps/hub/.next/BUILD_ID; then
        sudo systemctl start "$hub" "$worker"
      fi
      exit "$rc"
    fi
    if [[ -d "$cpdir/next.before" ]]; then
      if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$cpdir/next.failed"; fi
      mv "$cpdir/next.before" apps/hub/.next
    fi
    if [[ "$(git rev-parse HEAD)" == "$target" ]]; then git reset --keep "$old"; fi
    sudo systemctl start "$hub" "$worker"
    services_ok && echo "RESTORED $(git rev-parse --short HEAD)"
    exit "$rc"
  }
  trap rollback EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  sudo systemctl stop "$hub" "$worker"
  catalog_check "$live" before
  history_snapshot > "$cpdir/review-before"
  photo_manifest false > "$cpdir/photos-before"
  if [[ "$prev_schema" == "$photo_migration" || "$prev_schema" == "$size_migration" || "$prev_schema" == "$fitment_migration" ]]; then
    cp "$cpdir/photos-before" "$cpdir/photos-expected"
  else
    photo_manifest true > "$cpdir/photos-expected"
  fi
  (umask 077; sudo docker exec "$pg" pg_dump -Fc --no-password -U hub_migrator -d "$dbname" > "$cpdir/before.dump")
  test -s "$cpdir/before.dump"
  sudo docker exec -i "$pg" pg_restore --exit-on-error --file=/dev/null < "$cpdir/before.dump"
  if [[ "$prev_schema" == "$fitment_migration" ]]; then
    decision_count_before=$(sql_read "SELECT count(*) FROM fitment_reviews")
  else
    decision_count_before=0
  fi
  apply_migration
  [[ "$(sql_read "SELECT count(*) FROM fitment_reviews")" == "$decision_count_before" ]] || { echo FITMENT_COUNT_CHANGED_DURING_MIGRATION; exit 1; }
  schema_check "$stage"
  history_snapshot > "$cpdir/review-after"
  cmp "$cpdir/review-before" "$cpdir/review-after" || { echo REVIEW_HISTORY_CHANGED; exit 1; }
  photo_manifest false > "$cpdir/photos-after"
  cmp "$cpdir/photos-expected" "$cpdir/photos-after" || { echo MQ170GS_PHOTO_LINK_MISMATCH; exit 1; }
  added=$(( $(wc -l < "$cpdir/photos-after") - $(wc -l < "$cpdir/photos-before") ))
  echo "MQ170GS_PHOTO_LINKS_ADDED=$added"
  catalog_check "$stage" stage
  fitment_check "$stage"
  mv apps/hub/.next "$cpdir/next.before"
  git merge --ff-only "$target"
  mv "$stage/apps/hub/.next" apps/hub/.next
  cmp "$cpdir/target.build-id" apps/hub/.next/BUILD_ID
  sudo systemctl start "$hub" "$worker"
fi
schema_check "$live"
services_ok
test "$(git rev-parse HEAD)" = "$target"
catalog_check "$live" live
fitment_check "$live"
api_status=$(curl -sS --max-time 8 -o /dev/null -w '%{http_code}' -H 'Host: api.khidi.app' "http://127.0.0.1:3100/api/v1/storefront/$KHIDI_SHOWCASE_STOREFRONT_KEY/showcase?mode=hybrid")
[[ "$api_status" == 401 ]] || { echo "HYBRID_API_UNAUTHENTICATED_HTTP=$api_status"; exit 1; }
systemctl is-active --quiet "$worker"
valid_sets=$(sql_read "WITH sizes AS (SELECT round_no,count(*) n,min(position) first_position,max(position) last_position
  FROM catalog_feedback_round_cards GROUP BY round_no)
  SELECT NOT EXISTS (SELECT 1 FROM sizes WHERE n NOT BETWEEN 1 AND 50 OR first_position<>1 OR last_position<>n)
    AND NOT EXISTS (SELECT 1 FROM catalog_feedback_round_closures c LEFT JOIN sizes s USING(round_no)
      WHERE s.n IS DISTINCT FROM c.submitted_count+c.draft_count+c.untouched_count)")
[[ "$valid_sets" == t ]] || { echo REVIEW_SET_COUNT_MISMATCH; exit 1; }
summary=$(sql_read "SELECT COALESCE(json_agg(s ORDER BY s.round),'[]'::json)::text FROM
  (SELECT round_no AS round,count(*) AS cards FROM catalog_feedback_round_cards GROUP BY round_no) s")
echo "REVIEW_SET_SIZE_OK min=1 max=50 sets=$summary"
trap - EXIT INT TERM HUP
echo "KHIDI_PR59_LIVE_OK $(git rev-parse --short HEAD) migration=0076 worker=active"
