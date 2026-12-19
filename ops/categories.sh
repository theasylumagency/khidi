#!/usr/bin/env bash
# Category rollout on the existing application host. Pass the two reviewed
# 12-character image tags and the verified Hub revision (defaults to FETCH_HEAD).
# Each switch is independently recoverable. Run from a copy outside the worktree.
set -Eeuo pipefail
umask 077
cd /srv/agrotrade/khidi
prior=563c5ea99d929f9e26821d5a87604d6c3f7be6e4
release=$(git rev-parse --verify "${3:-FETCH_HEAD}^{commit}")
migration=0092_category_management.sql
checkdir="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$checkdir"
exec 9>"$checkdir/khidi-deploy.lock"
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }
checkpoint=$(mktemp -d "$checkdir/categories-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
trap 'echo "STOP line=$LINENO" >&2' ERR
sudo -n true
d() { sudo -n docker "$@"; }
db_read() {
  d exec agrotrade-hub-postgres psql -XAtw -U hub_migrator -d agrotrade_hub -v ON_ERROR_STOP=1 -c "$1"
}
store_sql() {
  d exec "$1-db-1" sh -c 'exec psql -XAtw -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"' sh "$2"
}
stats() {
  store_sql "$1" "SELECT store_id, published->'source'->>'kind', paired_store_key IS NOT NULL, jsonb_array_length(published->'categories'), count(*) FILTER (WHERE (p->>'visible')::boolean), md5(string_agg(concat_ws('/',p->>'id',p->>'category',p->>'slug',p->>'visible'),',' ORDER BY p->>'id')) FROM store_catalogs CROSS JOIN LATERAL jsonb_array_elements(published->'products') p GROUP BY store_id"
}
check_health() {
  curl -fsS --max-time 12 "$1/api/health" | python3 -c '
import sys,json
r=json.load(sys.stdin)
assert r["ok"] and r["presentation"]==sys.argv[1] and r["version"].startswith(sys.argv[2]) and r["products"]==int(sys.argv[3]),r
print(r["presentation"],r["version"][:12],r["products"])
' "$2" "$3" "$4"
}
hub_health() {
  for attempt in {1..30}; do
    if curl -fsS --max-time 5 -H "Host: app.khidi.app" http://127.0.0.1:3100/api/health -o "$checkpoint/health.json" 2>/dev/null &&
       node -e 'const h=require(process.argv[1]);process.exit(h.service==="khidi-hub" && h.status==="ok" && h.database==="connected"?0:1)' "$checkpoint/health.json"; then return 0; fi
    sleep 1
  done
  return 1
}
for project in rodo agrotrade-preview; do
  echo "$project publication (store, source, bound, categories, products, identity snapshot)"
  stats "$project" | tee "$checkpoint/$project.before"
  d inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}} {{.Config.Image}}' "$project-app-1"
done
hub_health
old=$(git rev-parse HEAD)
[[ "$(git branch --show-current)" == main && ( "$old" == "$prior" || "$old" == "$release" ) ]]
git diff --quiet && git diff --cached --quiet
git merge-base --is-ancestor "$prior" "$release"
git diff --quiet "$prior" "$release" -- pnpm-lock.yaml pnpm-workspace.yaml ':(glob)**/package.json'
[[ "$(git diff --name-only "$prior" "$release" -- packages/db/migrations)" == "packages/db/migrations/$migration" ]]
stage="$checkpoint/source"
mkdir "$stage"
git archive "$release" | tar -x -C "$stage"
cmp "$stage/ops/categories.sh" "$0"
(
  cd "$stage/packages/db/migrations"
  for file in *.sql; do [[ "$file" == "$migration" ]] || sha256sum "$file"; done
) > "$checkpoint/release-history"
db_read "SELECT checksum||'  '||filename FROM _schema_migrations WHERE filename<>'$migration' ORDER BY filename COLLATE \"C\"" > "$checkpoint/db-history"
cmp "$checkpoint/release-history" "$checkpoint/db-history"
checksum=$(sha256sum "$stage/packages/db/migrations/$migration" | cut -d' ' -f1)
existing=$(db_read "SELECT checksum FROM _schema_migrations WHERE filename='$migration'")
[[ -z "$existing" || "$existing" == "$checksum" ]]
if [[ $# == 0 ]]; then echo "PREFLIGHT_OK $release"; exit; fi
[[ $1 =~ ^[0-9a-f]{12}$ && $2 =~ ^[0-9a-f]{12}$ ]]
image=ghcr.io/theasylumagency/tevo-store
for img in "$image:$1" "$image:agrotrade-$2"; do
  d pull -q "$img"
  d image inspect --format '{{index .RepoDigests 0}}' "$img"
done
echo 'Preparing Hub release'
if [[ $old != "$release" ]]; then
  (
    umask 022
    cd "$stage"
    CI=1 corepack pnpm install --frozen-lockfile --prod=false --prefer-offline
    cd apps/hub
    NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 node - <<'JS'
const {spawnSync}=require("node:child_process");
process.loadEnvFile("/etc/khidi/hub.env");
const result=spawnSync(process.execPath,["./node_modules/next/dist/bin/next","build","--webpack"],{stdio:"inherit",env:process.env});
if(result.error)throw result.error;
process.exitCode=result.status??1;
JS
  ) >"$checkpoint/build.log" 2>&1
  grep -q '"/products/categories/page"' "$stage/apps/hub/.next/server/app-paths-manifest.json"
  test -s apps/hub/.next/BUILD_ID
  cp "$stage/apps/hub/.next/BUILD_ID" "$checkpoint/build-id"
fi
d exec agrotrade-hub-postgres pg_dump -Fc --no-password -U hub_migrator -d agrotrade_hub > "$checkpoint/before.dump"
d exec -i agrotrade-hub-postgres pg_restore -l < "$checkpoint/before.dump" > "$checkpoint/backup-index"
test -s "$checkpoint/backup-index"
for project in rodo agrotrade-preview; do
  d exec "$project-db-1" sh -c 'exec pg_dump -Fc --no-password -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$checkpoint/$project.dump"
  d exec -i "$project-db-1" pg_restore -l < "$checkpoint/$project.dump" > "$checkpoint/$project.index"
  test -s "$checkpoint/$project.index"
done
echo 'BACKUPS_OK'
# Use the live compose definitions: the host has local mail and SMS overlays.
# Never replace those files, restart the database or re-create the notifier.
switch_store() (
  set -Eeuo pipefail
  local project=$1 presentation=$2 prefix=$3 candidate=$4 prior_tag=$5 port=$6 root=$7
  local app="$project-app-1" addr="http://127.0.0.1:$port" prev files count file
  local next="$image:$prefix$candidate"
  local compose=(compose -p "$project" --project-directory "$root" --env-file "$root/.env.production")
  prev=$(d inspect -f '{{.Config.Image}}' "$app")
  [[ $prev == "$image:$prefix$prior_tag" || $prev == "$next" ]]
  [[ $(d inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$app") == "$root" ]]
  IFS=, read -ra files <<<"$(d inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$app")"
  for file in "${files[@]}"; do
    [[ $file == "$root/"* && $file == */docker-compose.yml ]]
    compose+=(-f "$file")
  done
  count=$(cut -d'|' -f5 "$checkpoint/$project.before")
  [[ $count =~ ^[1-9][0-9]*$ ]]
  check_health "$addr" "$presentation" "${prev: -12}" "$count"
  docker_compose() { sudo -n env APP_IMAGE="$1" docker "${compose[@]}" "${@:2}"; }
  check_store() {
    check_health "$addr" "$presentation" "$candidate" "$count"
    local code
    code=$(curl --max-time 20 -sS -o /dev/null -w '%{http_code}' "$addr/admin/categories")
    [[ $code == 307 || $code == 302 ]]
    d exec "$app" test -e '/app/.next/server/app/admin/(workspace)/categories/page.js' ||
      d exec "$app" grep -q '/admin/(workspace)/categories/page' /app/.next/server/app-paths-manifest.json
    store_sql "$project" 'SELECT count(*) FROM category_preferences' >/dev/null
    stats "$project" | cmp "$checkpoint/$project.before" -
    curl -fsS --max-time 30 "$addr/" >/dev/null
    curl -fsS --max-time 30 "$addr/catalog/agri-machinery" >/dev/null
  }
  if [[ $prev == "$next" ]]; then check_store; exit; fi
  # Ensure the compose model still agrees with every existing app environment
  # setting, including the database. Do not log configuration or credentials.
  docker_compose "$next" config --format json | python3 -c '
import sys,json,subprocess
cfg=json.load(sys.stdin)["services"]["app"]
old=json.loads(subprocess.check_output(["sudo","-n","docker","inspect",sys.argv[1]]))[0]
env=dict(x.split("=",1) for x in old["Config"]["Env"])
assert cfg["image"]==sys.argv[2]
changes=[k for k,v in cfg["environment"].items() if v is not None and env.get(k)!=str(v)]
if changes: sys.exit("Compose drift in variable names: "+str(changes))
assert {m["Destination"] for m in old["Mounts"]}=={m["target"] for m in cfg["volumes"]}
' "$app" "$next"
  restore() {
    rc=$?
    trap - EXIT ERR
    echo "Restoring $project after check failed ($rc)" >&2
    docker_compose "$prev" up -d --no-deps --no-build --pull never --wait --wait-timeout 150 app
    check_health "$addr" "$presentation" "$prior_tag" "$count"
    exit "$rc"
  }
  trap restore EXIT
  docker_compose "$next" up -d --no-deps --no-build --pull never --wait --wait-timeout 150 app
  d exec "$app" node -e '
    fetch("http://127.0.0.1:3000/api/revalidate",{method:"POST",headers:{authorization:"Bearer "+process.env.CRON_TOKEN},signal:AbortSignal.timeout(90000)})
      .then(r=>{if(!r.ok)throw Error("Revalidation HTTP "+r.status)})'
  check_store
  if [[ $project == rodo ]]; then
    sudo -n cp -a "$root/.deployed.env" "$checkpoint/previous-image.env"
    sudo -n sed -i "s|^APP_IMAGE=.*|APP_IMAGE=$next|" "$root/.deployed.env"
  fi
  trap - EXIT
  echo "$project CATEGORIES_OK"
)
switch_store agrotrade-preview agrotrade agrotrade- "$2" a6ef871039c9 3215 /srv/agrotrade-store
switch_store rodo rodo '' "$1" 062fc871e4b4 3000 /srv/rodo

hub=khidi-hub.service
worker=khidi-worker.service
if [[ $old != "$release" ]]; then
  git diff --quiet && git diff --cached --quiet
  [[ "$(git rev-parse HEAD)" == "$old" ]]
  slot=$(mktemp -d "$PWD/apps/hub/.categories-XXXXXXXX")
  mv "$stage/apps/hub/.next" "$slot/new"
  rollback() {
    rc=$?; trap - EXIT ERR INT TERM HUP; set +e
    sudo -n systemctl stop "$hub" "$worker"
    if [[ -d "$slot/previous" ]]; then
      if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$slot/failed" || exit 1; fi
      mv "$slot/previous" apps/hub/.next || exit 1
    fi
    if [[ "$(git rev-parse HEAD)" == "$release" ]]; then git reset --keep "$old" || exit 1; fi
    sudo -n systemctl start "$hub" "$worker" && hub_health
    echo "HUB_SWITCH_INTERRUPTED checkpoint=$checkpoint" >&2
    exit "$rc"
  }
  trap rollback EXIT
  trap 'exit 130' INT TERM HUP
  sudo -n systemctl stop "$hub" "$worker"
  if [[ -z "$existing" ]]; then
    { echo 'BEGIN;'; echo "SET LOCAL lock_timeout = '8s';"; echo 'SELECT pg_advisory_xact_lock(7845123901234567);'
      cat "$stage/packages/db/migrations/$migration"
      echo "INSERT INTO _schema_migrations(filename,checksum) VALUES ('$migration','$checksum');"
      echo 'COMMIT;'
    } | d exec -i agrotrade-hub-postgres psql -Xqw -U hub_migrator -d agrotrade_hub -v ON_ERROR_STOP=1
  fi
  [[ "$(db_read "SELECT checksum FROM _schema_migrations WHERE filename='$migration'")" == "$checksum" ]]
  mv apps/hub/.next "$slot/previous"
  git merge -q --ff-only "$release"
  mv "$slot/new" apps/hub/.next
  sudo -n systemctl start "$hub" "$worker"
  hub_health
  systemctl is-active --quiet "$hub" && systemctl is-active --quiet "$worker" || exit 1
  cmp "$checkpoint/build-id" apps/hub/.next/BUILD_ID
  trap - EXIT INT TERM HUP
fi
hub_health
systemctl is-active "$hub" "$worker"
db_read "SELECT count(*) AS public_categories FROM catalog_categories WHERE archived_at IS NULL"
echo "CATEGORIES_LIVE_OK $(git rev-parse --short HEAD) $1 $2"
