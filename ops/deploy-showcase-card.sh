#!/usr/bin/env bash
# Run on the Khidi host with the reviewed release SHA as the sole argument.
set -euo pipefail
umask 022
cd /srv/agrotrade/khidi
release=$(git rev-parse --verify "${1:?release SHA required}^{commit}")
old=$(git rev-parse HEAD)
prior=265e4fced7d1e228196557c8596373cf400e81e9
hub=khidi-hub.service
worker=khidi-worker.service
pg=agrotrade-hub-postgres
dbname=agrotrade_hub
http=http://127.0.0.1:3100
host=app.khidi.app
migration=0078_showcase_card_settlement.sql
marker=KHIDI_CARD_LIVE_OK
if git cat-file -e "$release:packages/db/migrations/0079_showcase_online_payment.sql" 2>/dev/null; then
  prior=4fe566462403fd510b4e4d8f1531e9c53eff23d0
  # The reviewed head of PR 63 and its merge have identical code.
  if [[ "$old" == 78ab78059f9fed7b8b680598499904cfd46b46cb ]]; then prior=$old; fi
  migration=0079_showcase_online_payment.sql
  marker=KHIDI_BANK_LIVE_OK
fi
checkdir="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$checkdir"
exec 9>"$checkdir/khidi-deploy.lock"
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }
checkpoint=$(mktemp -d "$checkdir/card-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
[[ "$(git branch --show-current)" == main && ( "$old" == "$prior" || "$old" == "$release" ) ]]
git diff --quiet && git diff --cached --quiet
git merge-base --is-ancestor "$prior" "$release"
git diff --quiet "$prior" "$release" -- pnpm-lock.yaml pnpm-workspace.yaml ':(glob)**/package.json'
[[ "$(git diff --name-only "$prior" "$release" -- packages/db/migrations)" == "packages/db/migrations/$migration" ]]
sudo -v
db_read() {
  sudo docker exec "$pg" psql -XAtw -U hub_migrator -d "$dbname" -v ON_ERROR_STOP=1 -c "$1"
}
health() {
  for attempt in {1..30}; do
    if curl -fsS --max-time 3 -H "Host: $host" "$http/api/health" -o "$checkpoint/health.json" &&
       node -e 'const h=require(process.argv[1]);process.exit(h.service==="khidi-hub" && h.status==="ok" && h.database==="connected"?0:1)' "$checkpoint/health.json"; then return 0; fi
    sleep 1
  done
  return 1
}
stage="$checkpoint/source"
mkdir "$stage"
git archive "$release" | tar -x -C "$stage"
(
  cd "$stage/packages/db/migrations"
  for file in *.sql; do [[ "$file" == "$migration" ]] || sha256sum "$file"; done
) > "$checkpoint/release-history"
db_read "SELECT checksum||'  '||filename FROM _schema_migrations WHERE filename<>'$migration' ORDER BY filename COLLATE \"C\"" > "$checkpoint/db-history"
cmp "$checkpoint/release-history" "$checkpoint/db-history"
checksum=$(sha256sum "$stage/packages/db/migrations/$migration" | cut -d' ' -f1)
existing=$(db_read "SELECT checksum FROM _schema_migrations WHERE filename='$migration'")
[[ -z "$existing" || "$existing" == "$checksum" ]]
verify_served() {
  health && systemctl is-active --quiet "$hub" && systemctl is-active --quiet "$worker" &&
    test "$(cat apps/hub/.next/BUILD_ID)" = "$(cat "$checkpoint/build-id")"
}
health
if [[ -f apps/hub/.next/BUILD_ID ]]; then cp apps/hub/.next/BUILD_ID "$checkpoint/build-id"; fi
if [[ "$old" != "$release" || "$existing" != "$checksum" ]] || ! verify_served; then
  ( cd "$stage"
    CI=1 corepack pnpm install --frozen-lockfile --prod=false --prefer-offline
    cd apps/hub
    NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 node - <<'JS'
const {spawnSync}=require("node:child_process");
process.loadEnvFile("/etc/khidi/hub.env");
const result=spawnSync(process.execPath,["./node_modules/next/dist/bin/next","build","--webpack"],{stdio:"inherit",env:process.env});
if(result.error)throw result.error;
process.exitCode=result.status??1;
JS
  )
  cp "$stage/apps/hub/.next/BUILD_ID" "$checkpoint/build-id"
  test -s apps/hub/.next/BUILD_ID && test -s "$stage/apps/hub/.next/BUILD_ID"
  (umask 077; sudo docker exec "$pg" pg_dump -Fc --no-password -U hub_migrator -d "$dbname" > "$checkpoint/before.dump")
  sudo docker exec -i "$pg" pg_restore -l < "$checkpoint/before.dump" > "$checkpoint/backup-index"
  test -s "$checkpoint/backup-index"
  git diff --quiet && git diff --cached --quiet
  [[ "$(git rev-parse HEAD)" == "$old" ]]
  slot=$(mktemp -d "$PWD/apps/hub/.card-XXXXXXXX")
  mv "$stage/apps/hub/.next" "$slot/new"
  rollback() {
    rc=$?; trap - EXIT INT TERM HUP; set +e
    sudo systemctl stop "$hub" "$worker"
    if [[ -d "$slot/previous" ]]; then
      if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$slot/failed" || exit 1; fi
      mv "$slot/previous" apps/hub/.next || exit 1
    fi
    if [[ "$(git rev-parse HEAD)" == "$release" && "$old" != "$release" ]]; then git reset --keep "$old" || exit 1; fi
    sudo systemctl start "$hub" "$worker" && health
    echo "KHIDI_SWITCH_INTERRUPTED checkpoint=$checkpoint" >&2
    exit "$rc"
  }
  trap rollback EXIT
  trap 'exit 130' INT TERM HUP
  sudo systemctl stop "$hub" "$worker"
  if [[ -z "$existing" ]]; then
    { echo 'BEGIN;'; echo 'SELECT pg_advisory_xact_lock(7845123901234567);'
      cat "$stage/packages/db/migrations/$migration"
      echo "INSERT INTO _schema_migrations(filename,checksum) VALUES ('$migration','$checksum');"
      echo 'COMMIT;'
    } | sudo docker exec -i "$pg" psql -Xqw -U hub_migrator -d "$dbname" -v ON_ERROR_STOP=1
  fi
  [[ "$(db_read "SELECT checksum FROM _schema_migrations WHERE filename='$migration'")" == "$checksum" ]]
  mv apps/hub/.next "$slot/previous"
  git merge --ff-only "$release"
  mv "$slot/new" apps/hub/.next
  sudo systemctl start "$hub" "$worker"
  verify_served
  trap - EXIT INT TERM HUP
fi
echo "$marker $(git rev-parse --short HEAD) migration=$migration"
