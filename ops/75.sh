#!/usr/bin/env bash
# Run this file from an immutable Git object, outside the deployment checkout.
# Preparation works from #75. Activation requires the reviewed merge on main.
set -Eeuo pipefail
umask 077
export LC_ALL=C
cd /srv/agrotrade/khidi
prior=fc38ebb6cdc3a70dfffbaa93512c63f7744e3abf
candidate=060353bf2447f717c317b126770e58c45dfb761f
hub=khidi-hub.service
worker=khidi-worker.service
dir=$HOME/khidi-deploy-checkpoints
mkdir -p -m 700 "$dir"
exec 9>"$dir/khidi-deploy.lock"
flock -n 9
checkpoint=$(mktemp -d "$dir/pr75-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
trap 'echo "STOP line=$LINENO" >&2' ERR
sudo -n true
clean() {
  [[ $(git branch --show-current) == main && $(git rev-parse HEAD) == "$prior" ]]
  git diff --quiet
  git diff --cached --quiet
}
clean
git merge-base --is-ancestor "$prior" "$candidate"
git diff --quiet "$prior" "$candidate" -- pnpm-lock.yaml pnpm-workspace.yaml ':(glob)**/package.json' ops/categories.sh
source <(git show "$prior:ops/categories.sh" | sed -n '/^d() {/,/^for project in /{ /^for project in /!p; }')
hub_health
systemctl is-active --quiet "$hub"
systemctl is-active --quiet "$worker"
stage="$checkpoint/source"
mkdir "$stage"
git archive "$candidate" | tar -x -C "$stage"
migrations=(0093_catalog_feedback_line_transfers.sql 0094_catalog_cultivator_names.sql)
printf 'packages/db/migrations/%s\n' "${migrations[@]}" | cmp - <(git diff --name-only "$prior" "$candidate" -- packages/db/migrations)
history_check() {
  (cd "$1/packages/db/migrations"; sha256sum *.sql) > "$checkpoint/history.want"
  db_read "SELECT checksum||'  '||filename FROM _schema_migrations ORDER BY filename COLLATE \"C\"" > "$checkpoint/history.have"
  cmp "$checkpoint/history.want" "$checkpoint/history.have"
}
history_check "$PWD"
echo "HUB_OK schema=0092"
ids='8425,8760,8763,8766,8770,8773,8777'
db_read "SELECT 'before',count(*), count(submission_id), count(*) FILTER(WHERE coalesce(approved_fields->'name'->>0,baseline->>'name') ~ '^მინი[ -]?მოტობლოკი') FROM catalog_v1_editorial WHERE wordpress_id IN ($ids)"
db_read "SELECT 'CATEGORIES',count(*) FROM catalog_categories WHERE archived_at IS NULL"
for project in rodo agrotrade-preview; do
  stats "$project" | tee "$checkpoint/$project.before"
  grep -q '|khidi_api|t|' "$checkpoint/$project.before"
done
health_store() {
  local version count port=3000 presentation=rodo
  if [[ $1 == agrotrade-preview ]]; then port=3215; presentation=agrotrade; fi
  version=$(d inspect -f '{{.Config.Image}}' "$1-app-1")
  count=$(cut -d'|' -f5 "$checkpoint/$1.before")
  check_health "http://127.0.0.1:$port" "$presentation" "${version: -12}" "$count"
}
health_store rodo
health_store agrotrade-preview
migrate() {
  local action=$1 f sum
  [[ $action == ROLLBACK || $action == COMMIT ]]
  {
    echo "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='25s'; SELECT pg_advisory_xact_lock(7845123901234567);"
    for f in "${migrations[@]}"; do
      sum=$(sha256sum "$stage/packages/db/migrations/$f" | cut -d' ' -f1)
      cat "$stage/packages/db/migrations/$f"
      echo
      echo "INSERT INTO _schema_migrations(filename,checksum) VALUES ('$f','$sum');"
    done
    cat <<'SQL'
SELECT 'feedback',count(*),count(distinct entry_id),count(*) FILTER(WHERE kind='ANSWER'),count(*) FILTER(WHERE kind='CORRECTION') FROM catalog_feedback_line_transfers WHERE seq<1000;
SELECT 'renames',count(*) FILTER(WHERE seq=1001),count(*) FILTER(WHERE seq=1002) FROM catalog_feedback_line_transfers;
SELECT 'audit',count(*) FROM audit_logs WHERE action='CATALOG_FEEDBACK_TRANSFERRED' AND correlation_id=entity_id;
SELECT 'outbox',count(*) FROM outbox_events WHERE event_type='CATALOG_FEEDBACK_TRANSFERRED' AND correlation_id=aggregate_id::text;
DO $$
DECLARE expected int;
BEGIN
  SELECT count(*) INTO expected FROM (SELECT DISTINCT entry_id,seq<1000 FROM catalog_feedback_line_transfers) t;
  IF (SELECT count(*) FROM catalog_feedback_line_transfers WHERE seq<1000) <> 75
     OR (SELECT count(DISTINCT entry_id) FROM catalog_feedback_line_transfers WHERE seq<1000) <> 55
     OR (SELECT count(*) FROM audit_logs WHERE action='CATALOG_FEEDBACK_TRANSFERRED' AND correlation_id=entity_id) <> expected
     OR (SELECT count(*) FROM outbox_events WHERE event_type='CATALOG_FEEDBACK_TRANSFERRED' AND correlation_id=aggregate_id::text) <> expected
     THEN RAISE EXCEPTION 'unexpected transfer coverage'; END IF;
END $$;
SET LOCAL ROLE hub_app;
SELECT 'effective', count(*), count(DISTINCT submission_id) FROM catalog_v1_editorial v JOIN catalog_feedback_line_transfers t ON t.entry_id=v.submission_id WHERE t.seq<1000;
SELECT 'projected', count(approved_fields) FROM catalog_v1_editorial;
DO $$
BEGIN
  IF (SELECT count(*) FROM catalog_v1_editorial
      WHERE wordpress_id IN (8425,8760,8763,8766,8770,8773,8777)
        AND coalesce(approved_fields->'name'->>0,baseline->>'name') LIKE 'კულტივატორი%'
        AND coalesce(approved_fields->'description'->>0,'') NOT LIKE '%მინი მოტობლოკი%') <> 7
    THEN RAISE EXCEPTION 'unexpected cultivator revision'; END IF;
END $$;
RESET ROLE;
SQL
    echo "$action;"
  } | d exec -i agrotrade-hub-postgres psql -XqAtw -U hub_migrator -d agrotrade_hub -v ON_ERROR_STOP=1
}
backup() {
  d exec agrotrade-hub-postgres pg_dump -Fc -w -U hub_migrator -d agrotrade_hub > "$checkpoint/hub.dump"
  d exec -i agrotrade-hub-postgres pg_restore -l < "$checkpoint/hub.dump" > "$checkpoint/hub.index"
  grep -q 'TABLE DATA public catalog_feedback_entries' "$checkpoint/hub.index"
  for project in rodo agrotrade-preview; do
    d exec "$project-db-1" sh -c 'exec pg_dump -Fc -w -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$checkpoint/$project.dump"
    d exec -i "$project-db-1" pg_restore -l < "$checkpoint/$project.dump" > "$checkpoint/$project.index"
    grep -q 'TABLE DATA public store_catalogs' "$checkpoint/$project.index"
  done
  echo BACKUPS_OK
}
backup
echo VERIFYING_MIGRATIONS
migrate ROLLBACK | tee "$checkpoint/plan"
history_check "$PWD"
echo STAGING_BUILD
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
echo "STAGE_OK $candidate"
echo "Enter reviewed main merge prefix to switch, or stop with empty input."
read -r -t 900 pin < /dev/tty
[[ $pin =~ ^[a-f0-9]{10,40}$ ]]
git fetch -q origin main
release=$(git rev-parse FETCH_HEAD)
[[ $release == "$pin"* && $(git rev-parse "$release^1") == "$prior" && $(git rev-parse "$release^2") == "$candidate" ]]
git diff --quiet "$candidate" "$release"
clean
history_check "$PWD"
hub_health
for project in rodo agrotrade-preview; do stats "$project" | cmp - "$checkpoint/$project.before"; done
slot=$(mktemp -d "$PWD/apps/hub/.release75-XXXXXXXX")
mv "$stage/apps/hub/.next" "$slot/new"
rollback() {
  rc=$?; trap - EXIT ERR INT TERM HUP; set +e
  sudo -n systemctl stop "$hub" "$worker"
  if [[ -d "$slot/previous" ]]; then
    if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$slot/failed" || exit 1; fi
    mv "$slot/previous" apps/hub/.next || exit 1
  fi
  if [[ $(git rev-parse HEAD) == "$release" ]]; then git reset --keep "$prior" || exit 1; fi
  sudo -n systemctl start "$hub" "$worker" && hub_health && echo PRIOR_APP_RESTORED
  echo "SWITCH_INTERRUPTED check migration state at $checkpoint" >&2
  exit "$rc"
}
trap rollback EXIT
trap 'exit 130' INT TERM HUP
sudo -n systemctl stop "$worker" "$hub"
mv apps/hub/.next "$slot/previous"
git merge -q --ff-only "$release"
mv "$slot/new" apps/hub/.next
cmp "$checkpoint/build-id" apps/hub/.next/BUILD_ID
migrate COMMIT | tee "$checkpoint/applied"
history_check "$PWD"
sudo -n systemctl start "$hub"
hub_health
sudo -n systemctl start "$worker"
systemctl is-active --quiet "$hub"
systemctl is-active --quiet "$worker"
trap - EXIT INT TERM HUP
echo "HUB_LIVE $release"
db_read "SELECT wordpress_id||'|'||md5(coalesce(approved_fields->'name'->>0,baseline->>'name')) FROM catalog_v1_editorial WHERE wordpress_id IN ($ids) ORDER BY wordpress_id" > "$checkpoint/names"
sync_store() {
  local project=$1
  d exec "$project-app-1" node -e '
    fetch("http://127.0.0.1:3000/api/revalidate?tag=catalog",{method:"POST",headers:{authorization:"Bearer "+process.env.CRON_TOKEN},signal:AbortSignal.timeout(90000)})
      .then(r=>{console.log("IMPORT",r.status); if(r.status!==200)process.exitCode=1})'
  health_store "$project"
  stats "$project" | cmp - "$checkpoint/$project.before"
  store_sql "$project" "SELECT coalesce(p->>'legacy_wp_id',replace(p->>'id','at-',''))||'|'||md5(p->>'name') FROM store_catalogs CROSS JOIN LATERAL jsonb_array_elements(published->'products') p WHERE coalesce(p->>'legacy_wp_id',replace(p->>'id','at-','')) IN ('8425','8760','8763','8766','8770','8773','8777') AND (p->>'visible')::boolean ORDER BY 1" > "$checkpoint/$project.names"
  echo "$project cultivators=$(wc -l < "$checkpoint/$project.names")"
  cmp "$checkpoint/names" "$checkpoint/$project.names"
  echo "$project NAMES_AND_IDENTITIES_OK"
}
rc=0
for target in rodo agrotrade-preview; do
  set +e
  ( set -e; sync_store "$target" )
  code=$?
  set -e
  if ((code != 0)); then rc=1; fi
done
hub_health
systemctl is-active "$hub" "$worker"
[[ $rc == 0 ]]
echo "KHIDI_PR75_LIVE_OK $(git rev-parse --short HEAD) migrations=0093,0094"
