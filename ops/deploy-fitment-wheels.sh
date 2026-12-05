#!/usr/bin/env bash
# Run on the Khidi host with the reviewed release SHA as the sole argument.
set -euo pipefail
umask 022
cd /srv/agrotrade/khidi
release=$(git rev-parse --verify "${1:?release SHA required}^{commit}")
old=$(git rev-parse HEAD)
prior=c035e2be3662e1a21151b2ce4af289c723ba1083
hub=khidi-hub.service
worker=khidi-worker.service
pg=agrotrade-hub-postgres
dbname=agrotrade_hub
http=http://127.0.0.1:3100
host=app.khidi.app
migration=0077_fitment_wheels.sql
checkdir="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$checkdir"
exec 9>"$checkdir/khidi-deploy.lock"
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }
checkpoint=$(mktemp -d "$checkdir/wheels-XXXXXXXX")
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
editor_asset() {
  node - "$1" <<'JS'
const fs=require("node:fs"), path=require("node:path"), root=process.argv[2];
const routes=JSON.parse(fs.readFileSync(path.join(root,"server/app-paths-manifest.json")));
if (!routes["/review/fitment/page"]) throw Error("Fitment route missing");
function find(dir) {
  for (const e of fs.readdirSync(dir,{withFileTypes:true})) {
    const p=path.join(dir,e.name);
    if(e.isDirectory()){const match=find(p);if(match)return match;}
    else if(p.endsWith(".js")){const s=fs.readFileSync(p,"utf8");if(s.includes("fit.reviewNote")&&s.includes("frontTire")&&s.includes("fit.confirmFacts"))return p;}
  }
}
const asset=find(path.join(root,"static/chunks"));
if(!asset)throw Error("Fitment editor missing");
console.log(path.relative(root,asset));
JS
}
verify_served() {
  local asset
  asset=$(editor_asset apps/hub/.next) || return 1
  health || return 1
  curl -fsS --max-time 15 -H "Host: $host" "$http/_next/$asset" -o "$checkpoint/editor.js" || return 1
  cmp -s "apps/hub/.next/$asset" "$checkpoint/editor.js" || return 1
  systemctl is-active --quiet "$hub" && systemctl is-active --quiet "$worker"
}
health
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
  editor_asset "$stage/apps/hub/.next" > "$checkpoint/editor-path"
  test -s apps/hub/.next/BUILD_ID && test -s "$stage/apps/hub/.next/BUILD_ID"
  (umask 077; sudo docker exec "$pg" pg_dump -Fc --no-password -U hub_migrator -d "$dbname" > "$checkpoint/before.dump")
  sudo docker exec -i "$pg" pg_restore -l < "$checkpoint/before.dump" > "$checkpoint/backup-index"
  test -s "$checkpoint/backup-index"
  git diff --quiet && git diff --cached --quiet
  [[ "$(git rev-parse HEAD)" == "$old" ]]
  slot=$(mktemp -d "$PWD/apps/hub/.fitment-XXXXXXXX")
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
# Correct only the reviewed snapshots, after the new application has passed health checks.
NODE_ENV=production node --env-file=/etc/khidi/hub.env --import tsx --input-type=module - <<'JS'
import {getDb,closeAppPool} from "./packages/db/src/index.ts";
import {applyReviewedWheels} from "./packages/catalog-review/src/apply-reviewed-wheels.ts";
try {
  const result=await applyReviewedWheels(getDb());
  console.log("KHIDI_WHEEL_DECISIONS",JSON.stringify(result));
  if(result.needsReview.length)process.exitCode=2;
} finally {await closeAppPool();}
JS
echo "KHIDI_WHEELS_LIVE_OK $(git rev-parse --short HEAD) worker=$(systemctl is-active "$worker")"
