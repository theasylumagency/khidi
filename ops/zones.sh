#!/usr/bin/env bash
# Release the reviewed delivery module on the existing Hub host. No price writes.
# Run a copy outside the worktree. With no argument, check prerequisites only.
set -Eeuo pipefail
umask 077
unset PYTHONOPTIMIZE
export LC_ALL=C.UTF-8
cd /srv/agrotrade/khidi
prior=27a02a35d94c3501c63e8e4c502110a125027ae1
reviewed=0449c88d4bf9d044b1ebb10f89f2a408b1a5817a
mode=${1:-check}
[[ $mode == check || $mode == apply ]] || exit 2
work="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$work"
exec 9>"$work/khidi-deploy.lock"
flock -n 9 || { echo 'Another deployment is running'; exit 1; }
checkpoint=$(mktemp -d "$work/delivery-hub-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
trap 'echo "STOP line=$LINENO" >&2' ERR
sudo -n true
old=$(git rev-parse HEAD)
release=$(git rev-parse --verify 'origin/main^{commit}')
[[ $(git branch --show-current) == main && ( $old == "$prior" || $old == "$release" ) ]]
git diff --quiet && git diff --cached --quiet || exit 1
git merge-base --is-ancestor "$prior" "$reviewed"
git merge-base --is-ancestor "$reviewed" "$release"
git diff --quiet "$reviewed" "$release" -- . ':(exclude)ops/zones.sh' ':(exclude)ops/store-release.sh'
git diff --quiet "$prior" "$release" -- pnpm-lock.yaml pnpm-workspace.yaml package.json ':(glob)**/package.json' ':(exclude)packages/fulfillment/package.json'
git diff --quiet "$prior" "$release" -- ops/categories.sh
git show "$prior:packages/fulfillment/package.json" > "$checkpoint/prior.json"
git show "$release:packages/fulfillment/package.json" > "$checkpoint/next.json"
python3 - "$checkpoint" <<'PY'
import sys,json,pathlib
p=pathlib.Path(sys.argv[1])
pkg=json.loads((p/'prior.json').read_bytes())
for k in ('zone-plan','zone-drafts','zone-publication'):
    pkg['exports']['./'+k]='./src/'+k+'.ts'
assert pkg==json.loads((p/'next.json').read_bytes())
PY
# Use the same host-specific read and health functions as the previous releases.
source <(sed -n '/^d() {/,/^for project in /{ /^for project in /!p; }' ops/categories.sh)
hub=khidi-hub.service
worker=khidi-worker.service
services() {
  hub_health
  systemctl is-active --quiet "$hub"
  systemctl is-active --quiet "$worker"
}
tariff() { db_read "SELECT revision, fee_minor, threshold_minor FROM delivery_tariffs ORDER BY revision DESC LIMIT 1"; }
services
before=$(tariff)
[[ $before =~ ^[1-9][0-9]*\|[0-9]+\|[0-9]+$ ]] || exit 1
echo "PRIOR $old FLAT $before" | tee "$checkpoint/tariff"
migration=(0090_delivery_zone_drafts.sql 0091_delivery_zone_publications.sql)
[[ $(git diff --name-only "$prior" "$release" -- packages/db/migrations) == "$(printf 'packages/db/migrations/%s\n' "${migration[@]}")" ]]
stage="$checkpoint/source"
mkdir "$stage"
git archive "$release" | tar -x -C "$stage"
( cd "$stage/packages/db/migrations"; sha256sum *.sql ) > "$checkpoint/all-history"
grep -Ev '  009[01]_delivery_zone_' "$checkpoint/all-history" > "$checkpoint/prior-history"
history_sql="SELECT checksum||'  '||filename FROM _schema_migrations ORDER BY filename COLLATE \"C\""
checked_history() {
  db_read "$history_sql" > "$checkpoint/current"
  cmp "$checkpoint/$1" "$checkpoint/current"
}
if checked_history all-history 2>/dev/null >/dev/null; then
  apply=0
else
  checked_history prior-history
  apply=1
fi
[[ $old == "$prior" || $apply == 0 ]]
test -s apps/hub/.next/BUILD_ID
cp apps/hub/.next/BUILD_ID "$checkpoint/previous-build-id"
echo "HUB_PREFLIGHT_OK ${release:0:12} migrations=$apply"
if [[ $mode == check ]]; then exit 0; fi
verify() {
  services
  checked_history all-history
  [[ $(git rev-parse HEAD) == "$release" && $(tariff) == "$before" ]]
  [[ $(db_read 'select count(*) from delivery_zone_publications') == 0 ]]
  [[ $(db_read "select count(*) from information_schema.columns where table_schema='public' and table_name='order_delivery_terms' and column_name in ('zone_key','zone_fee_minor','destination_key')") == 3 ]]
  grep -q '"/fulfillment/zones/page"' apps/hub/.next/server/app-paths-manifest.json
  echo "DRAFT_COUNT $(db_read 'SELECT count(*) FROM delivery_zone_drafts')"
}
if [[ $old == "$release" ]]; then verify; echo DELIVERY_HUB_ALREADY_LIVE; exit; fi
echo BUILDING
(
  umask 022
  cd "$stage"
  CI=1 corepack pnpm install --frozen-lockfile --prod=false --prefer-offline
  cd apps/hub
  NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 node - <<'JS'
const {spawnSync}=require("node:child_process");
process.loadEnvFile("/etc/khidi/hub.env");
delete process.env.DATABASE_MIGRATOR_URL;
const result=spawnSync(process.execPath,["./node_modules/next/dist/bin/next","build","--webpack"],{stdio:"inherit",env:process.env});
if(result.error)throw result.error;
process.exitCode=result.status??1;
JS
) > "$checkpoint/build.log" 2>&1
grep -q '"/fulfillment/zones/page"' "$stage/apps/hub/.next/server/app-paths-manifest.json"
cp "$stage/apps/hub/.next/BUILD_ID" "$checkpoint/build-id"
d exec agrotrade-hub-postgres pg_dump -Fc --no-password -U hub_migrator -d agrotrade_hub > "$checkpoint/before.dump"
d exec -i agrotrade-hub-postgres pg_restore -l < "$checkpoint/before.dump" > "$checkpoint/index"
grep -q 'TABLE DATA .* delivery_tariffs ' "$checkpoint/index"
grep -q 'TABLE DATA .* order_delivery_terms ' "$checkpoint/index"
echo HUB_BACKUP_OK
if [[ $apply == 1 ]]; then
  {
    echo 'BEGIN;'
    echo "SET LOCAL lock_timeout = '6s'; SET LOCAL statement_timeout = '45s';"
    echo 'SELECT pg_advisory_xact_lock(7845123901234567);'
    for f in "${migration[@]}"; do
      checksum=$(sha256sum "$stage/packages/db/migrations/$f" | cut -d' ' -f1)
      [[ $checksum =~ ^[0-9a-f]{64}$ ]]
      cat "$stage/packages/db/migrations/$f"
      printf "\nINSERT INTO _schema_migrations(filename,checksum) VALUES ('%s','%s');\n" "$f" "$checksum"
    done
    echo 'COMMIT;'
  } > "$checkpoint/delta.sql"
fi
[[ $(git rev-parse HEAD) == "$old" && $(tariff) == "$before" ]]
git diff --quiet && git diff --cached --quiet || exit 1
cmp "$checkpoint/previous-build-id" apps/hub/.next/BUILD_ID
slot=$(mktemp -d "$PWD/apps/hub/.zones-XXXXXXXX")
mv "$stage/apps/hub/.next" "$slot/new"
echo "SLOT=$slot" | tee "$checkpoint/slot"
rollback() {
  rc=$?
  trap - EXIT ERR
  trap '' INT TERM HUP
  set +e
  echo "HUB_SWITCH_INTERRUPTED rc=$rc checkpoint=$checkpoint" >&2
  sudo -n systemctl stop "$hub" "$worker"
  if [[ -d "$slot/previous" ]]; then
    if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$slot/failed" || exit 1; fi
    mv "$slot/previous" apps/hub/.next || exit 1
  fi
  if [[ $(git rev-parse HEAD) == "$release" ]]; then git reset --keep "$old" || exit 1; fi
  sudo -n systemctl start "$hub" "$worker" || exit 1
  hub_health && echo HUB_PREVIOUS_HEALTHY
  exit 1
}
trap rollback EXIT
trap 'exit 130' INT TERM HUP
sudo -n systemctl stop "$hub" "$worker"
if [[ $apply == 1 ]]; then
  d exec -i agrotrade-hub-postgres psql -Xqw -U hub_migrator -d agrotrade_hub -v ON_ERROR_STOP=1 < "$checkpoint/delta.sql"
fi
checked_history all-history
mv apps/hub/.next "$slot/previous"
git merge -q --ff-only "$release"
mv "$slot/new" apps/hub/.next
sudo -n systemctl start "$hub" "$worker"
verify
cmp "$checkpoint/build-id" apps/hub/.next/BUILD_ID
trap - EXIT INT TERM HUP
echo "DELIVERY_HUB_LIVE_OK ${release:0:12} migrations=0090,0091 flat=$before"
