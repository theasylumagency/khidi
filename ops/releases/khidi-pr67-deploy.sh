#!/usr/bin/env bash
# Run as the deployment user on agrotrade-prod.
set -euo pipefail
export LC_ALL=C
umask 022
cd /srv/agrotrade/khidi
live=$PWD
prior=3f206cbc3e8ffdbcc289482c4ff1e1fe1b978598
release=84d4130428fe2e9b3bad21f74dab5d942661755d
migration=0089_store_payment_routing.sql
hub=khidi-hub.service
worker=khidi-worker.service
pg=agrotrade-hub-postgres
database=agrotrade_hub
root="$HOME/khidi-deploy-checkpoints"
mkdir -m 700 -p "$root"
exec 9>"$root/khidi-deploy.lock"
flock -n 9 || { echo DEPLOY_ALREADY_RUNNING >&2; exit 1; }
die() { echo "$*" >&2; exit 1; }
git fetch -q origin main
git merge-base --is-ancestor "$release" FETCH_HEAD
git merge-base --is-ancestor "$prior" "$release"
[[ "$(git diff --name-only "$prior" "$release" -- packages/db/migrations)" == "packages/db/migrations/$migration" ]] || die UNEXPECTED_MIGRATION_DIFF
old=$(git rev-parse HEAD)
[[ "$(git branch --show-current)" == main && ( "$old" == "$prior" || "$old" == "$release" ) ]] || die "UNEXPECTED_CHECKOUT $old"
clean() { git diff --quiet && git diff --cached --quiet; }
clean || die TRACKED_CHANGES_PRESENT
checkpoint=$(mktemp -d "$root/pr67-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
sudo -v
db() { sudo docker exec "$pg" psql -XAtw -v ON_ERROR_STOP=1 -U hub_migrator -d "$database" -c "$1"; }
health() {
  local i
  for i in {1..45}; do
    if systemctl is-active --quiet "$hub" && systemctl is-active --quiet "$worker" &&
       curl -fs --max-time 3 -H 'Host: app.khidi.app' http://127.0.0.1:3100/api/health > "$checkpoint/health.json" &&
       node -e 'const h=require(process.argv[1]);process.exit(h.status==="ok"&&h.database==="connected"&&h.service==="khidi-hub"?0:1)' "$checkpoint/health.json"; then return 0; fi
    sleep 1
  done
  return 1
}
hub_node() {
  node --input-type=commonjs -e '
    const {spawnSync}=require("node:child_process");
    process.loadEnvFile("/etc/khidi/hub.env");
    const r=spawnSync(process.execPath,process.argv.slice(1),{stdio:"inherit",env:process.env});
    if(r.error)throw r.error; process.exitCode=r.status??1;
  ' -- "$@"
}
stage="$checkpoint/source"
mkdir "$stage"
git archive "$release" | tar -x -C "$stage"
migration_dir="$stage/packages/db/migrations"
(cd "$migration_dir"; sha256sum *.sql) > "$checkpoint/expected"
history() { db "SELECT checksum || '  ' || filename FROM _schema_migrations ORDER BY filename COLLATE \"C\""; }
history > "$checkpoint/applied"
last=$(awk 'END {print $2}' "$checkpoint/applied")
[[ "$last" == 0088_delivery_address_approval.sql || "$last" == "$migration" ]] || die UNEXPECTED_MIGRATION_HISTORY
head -n "$(wc -l < "$checkpoint/applied")" "$checkpoint/expected" > "$checkpoint/prefix"
cmp "$checkpoint/prefix" "$checkpoint/applied" || die MIGRATION_HISTORY_MISMATCH

# Commit the new table and its ledger entry together under the repository migration lock.
migration_sql="$checkpoint/apply.sql"
{
  cat <<'SQL'
BEGIN;
SELECT pg_advisory_xact_lock(7845123901234567);
CREATE TEMP TABLE expected_release_migration(filename text PRIMARY KEY, checksum text NOT NULL) ON COMMIT DROP;
SQL
  while read -r checksum file; do
    [[ "$file" =~ ^[0-9]{4}_[a-zA-Z0-9_]+\.sql$ && "$checksum" =~ ^[a-f0-9]{64}$ ]] || die INVALID_MIGRATION_FILENAME
    printf "INSERT INTO expected_release_migration VALUES ('%s','%s');\n" "$file" "$checksum"
  done < "$checkpoint/expected"
  cat <<'SQL'
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM _schema_migrations a LEFT JOIN expected_release_migration e USING (filename)
             WHERE e.filename IS NULL OR a.checksum<>e.checksum)
     OR EXISTS (SELECT 1 FROM expected_release_migration e LEFT JOIN _schema_migrations a USING(filename)
                WHERE a.filename IS NULL AND (e.filename<'0089' OR EXISTS
                    (SELECT 1 FROM _schema_migrations later WHERE later.filename>e.filename))) THEN
    RAISE EXCEPTION 'Unexpected migration history';
  END IF;
END $$;
SQL
  printf "SELECT NOT EXISTS(SELECT 1 FROM _schema_migrations WHERE filename='%s') AS pending \\gset\n" "$migration"
  echo '\if :pending'
  cat "$migration_dir/$migration"
  printf "\nINSERT INTO _schema_migrations(filename,checksum) SELECT filename,checksum FROM expected_release_migration WHERE filename='%s';\n" "$migration"
  echo '\endif'
  echo 'COMMIT;'
} > "$migration_sql"

routing_check() (
  cd "$1" || return 1
  NODE_ENV=production hub_node --import tsx --input-type=module - "$2" <<'NODE'
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {getDb,closeAppPool} from "./packages/db/src/client.ts";
import {readPaymentRouting} from "./packages/fulfillment/src/payment-routing.ts";
const {sql} = createRequire(resolve("packages/db/package.json"))("drizzle-orm");
try {
  await getDb().transaction(async tx => {
    const {rows} = await tx.execute(sql`
      SELECT s.id, s.name, r.revision, r.card, r.apple_pay AS "applePay",
        r.google_pay AS "googlePay", r.bog_installment AS "bogInstallment", r.tbc_installment AS "tbcInstallment"
      FROM storefronts s LEFT JOIN LATERAL (
        SELECT * FROM storefront_payment_routing WHERE storefront_id=s.id ORDER BY revision DESC LIMIT 1
      ) r ON true WHERE s.active ORDER BY s.id`);
    const defaults = {revision:0,card:"auto",applePay:"bog",googlePay:"bog",bogInstallment:true,tbcInstallment:true};
    const results = [];
    for (const {id,name,...saved} of rows) {
      const current = await readPaymentRouting(tx,id);
      assert.deepEqual(current, saved.revision===null ? defaults : saved,"Store payment routing mismatch");
      results.push({store:name,...current});
    }
    console.log("PAYMENT_ROUTING_"+process.argv[2]+" "+JSON.stringify(results));
  }, {isolationLevel:"repeatable read",accessMode:"read only"});
} finally { await closeAppPool(); }
NODE
)

verify() {
  health || return 1
  [[ "$(git rev-parse HEAD)" == "$release" && "$(cat apps/hub/.next/khidi-release)" == "$release" ]] || return 1
  history > "$checkpoint/verified-ledger" || return 1
  cmp "$checkpoint/expected" "$checkpoint/verified-ledger" || return 1
  routing_check "$live" LIVE || return 1
  [[ -s apps/hub/.next/BUILD_ID ]]
}
health || die EXISTING_SERVICE_UNHEALTHY
if [[ "$old" == "$release" && -f apps/hub/.next/khidi-release ]] && verify; then
  echo "KHIDI_PR67_LIVE_OK ${release:0:7} migration=0089 worker=active"; exit 0
fi
(
  cd "$stage"
  CI=1 corepack pnpm install --frozen-lockfile --prod=false --prefer-offline
  cd apps/hub
  NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 hub_node ./node_modules/next/dist/bin/next build --webpack
)
test -s "$stage/apps/hub/.next/BUILD_ID"
test -s apps/hub/.next/BUILD_ID
printf '%s\n' "$release" > "$stage/apps/hub/.next/khidi-release"
cp "$stage/apps/hub/.next/BUILD_ID" "$checkpoint/target.build-id"
(umask 077; sudo docker exec "$pg" pg_dump -Fc -w -U hub_migrator -d "$database" > "$checkpoint/before.dump")
sudo docker exec -i "$pg" pg_restore -l < "$checkpoint/before.dump" > "$checkpoint/backup-index"
test -s "$checkpoint/backup-index"
sudo docker exec -i "$pg" pg_restore --exit-on-error --file=/dev/null < "$checkpoint/before.dump"
slot=$(mktemp -d "$live/apps/hub/.pr67-XXXXXXXX")
printf '%s\n' "$slot" > "$checkpoint/build-slot"
mv "$stage/apps/hub/.next" "$slot/new"
clean || die TRACKED_CHANGES_PRESENT
[[ "$(git rev-parse HEAD)" == "$old" ]] || die CHECKOUT_CHANGED
rollback() {
  local rc=$?
  trap - EXIT INT TERM HUP
  set +e
  echo "KHIDI_SWITCH_INTERRUPTED checkpoint=$checkpoint" >&2
  sudo systemctl stop "$hub" "$worker" || exit 1
  if [[ -d "$slot/previous" ]]; then
    if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$slot/failed" || exit 1; fi
    mv "$slot/previous" apps/hub/.next || exit 1
  fi
  if [[ "$(git rev-parse HEAD)" == "$release" && "$old" != "$release" ]]; then git reset --keep "$old" || exit 1; fi
  sudo systemctl start "$hub" "$worker" || exit 1
  if health; then echo "RESTORED_APP=$(git rev-parse --short HEAD)"; fi
  exit "$rc"
}
trap rollback EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
sudo systemctl stop "$hub" "$worker"
sudo docker exec -i "$pg" psql -Xqw -v ON_ERROR_STOP=1 -U hub_migrator -d "$database" < "$migration_sql" > "$checkpoint/migrate.log"
routing_check "$stage" STAGE
mv apps/hub/.next "$slot/previous"
git merge --ff-only "$release"
mv "$slot/new" apps/hub/.next
cmp apps/hub/.next/BUILD_ID "$checkpoint/target.build-id"
sudo systemctl start "$hub" "$worker"
verify || die POST_DEPLOY_VERIFY_FAILED
trap - EXIT INT TERM HUP
echo "KHIDI_PR67_LIVE_OK ${release:0:7} migration=0089 worker=active"
