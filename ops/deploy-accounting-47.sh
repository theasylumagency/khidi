#!/usr/bin/env bash
set -Eeuo pipefail
cd /srv/agrotrade/khidi
live=$(pwd -P)
app=$live/apps/hub
target=37cbb865c623bf8024314573926db7a258a4a5f9
base=e9faca4c20cadc0f74fd0fc2b8cbd0005acf890e
unit=khidi-hub.service
die() { echo "$*" >&2; exit 1; }
probe() { curl -fsS --connect-timeout 2 --max-time 5 -H 'Host: app.khidi.app' "http://127.0.0.1:3100/$1"; }
health() { probe api/health | node -e 'let s="";process.stdin.on("data",x=>s+=x).on("end",()=>{const h=JSON.parse(s);process.exit(h.service==="khidi-hub" && h.status==="ok" && h.database==="connected" ? 0 : 1)})'; }
exec 9>"$(git rev-parse --git-path khidi-ui-deploy.lock)"
flock -n 9 || die 'Another Hub rollout is running.'
git fetch origin main
git merge-base --is-ancestor "$target" FETCH_HEAD || die 'Release is missing from main.'
old=$(git rev-parse HEAD)
[[ "$old" == "$base" || "$old" == "$target" ]] || die "Unexpected live release $old. No services changed."
check_live() { [[ $(git branch --show-current) == main && $(git rev-parse HEAD) == "$old" ]] && git diff --quiet && git diff --cached --quiet; }
check_live || die 'Live checkout has changes.'
[[ -s "$app/.next/BUILD_ID" ]] || die 'Previous build missing.'
systemctl is-active --quiet "$unit" && health || die 'Current Hub health check failed.'
dbsql() { sudo docker exec -i -u postgres agrotrade-hub-postgres psql -X -w -v ON_ERROR_STOP=1 -U hub_migrator -d agrotrade_hub -Atqc "$1"; }
sudo -v
[[ $(dbsql "select count(*) from _schema_migrations where filename='0070_showcase_reservations.sql'") == 1 ]] || die '0070 not found in the active database.'
stage=$(mktemp -d)
swap=$(mktemp -d "$app/.release-47.XXXXXXXX")
workers=()
for candidate in khidi-worker.service agrotrade-worker.service; do
  if systemctl is-active --quiet "$candidate"; then
    wd=$(systemctl show -p WorkingDirectory --value "$candidate")
    [[ -d "$wd" && $(git -C "$wd" rev-parse --show-toplevel 2>/dev/null) == "$live" ]] || die "Inspect active worker $candidate in $wd before rollout."
    workers+=("$candidate")
  fi
done
changing=0
finish() {
  rc=$?
  trap - EXIT HUP INT TERM
  if (( changing )); then
    echo "Restoring the previous running release. Checkpoint $swap" >&2
    if sudo systemctl stop "$unit" "${workers[@]}" &&
       { [[ ! -d "$swap/previous" ]] || {
         { [[ ! -d "$app/.next" ]] || mv -T "$app/.next" "$swap/failed"; } &&
         mv -T "$swap/previous" "$app/.next";
       }; } &&
       { [[ $(git rev-parse HEAD) == "$old" ]] || { [[ $(git rev-parse HEAD) == "$target" ]] && git reset --keep "$old"; }; } &&
       sudo systemctl start "$unit" "${workers[@]}"; then
      restored=0
      for i in {1..45}; do if health >/dev/null 2>&1; then restored=1; break; fi; sleep 2; done
      if (( restored )); then echo KHIDI_PREVIOUS_RELEASE_RESTORED; else echo "KHIDI_RECOVERY_NEEDED $swap" >&2; fi
    else echo "KHIDI_RECOVERY_NEEDED $swap" >&2; fi
  else
    rm -rf -- "$swap"
  fi
  rm -rf -- "$stage"
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
echo 'Building release 47 while the Hub remains online...'
git archive "$target" | tar -x -C "$stage"
(cd "$stage" && corepack pnpm install --frozen-lockfile --prod=false && corepack pnpm --filter @khidi/hub build)
[[ -s "$stage/apps/hub/.next/BUILD_ID" ]] || die 'New build is incomplete.'
cp -a "$stage/apps/hub/.next" "$swap/new"
asset=$(cd "$swap/new" && grep -rlF --include='*.js' 'accounting.add' static/chunks | sed -n '1p')
[[ -n "$asset" ]] || die 'Accounting UI missing from build.'
envargs=(--env-file="$live/.env" --env-file=/etc/khidi/hub.env)
probe_db=$(dbsql "select id from skus order by id limit 1")
cfg=$(cd "$stage" && EXPECTED_SKU="$probe_db" NODE_ENV=production node "${envargs[@]}" --import tsx --input-type=module <<'NODE'
import { accountingConnections } from "./packages/inventory/src/accounting-connections.ts";
import { createMigratorPool, getAppPool } from "./packages/db/src/client.ts";
for (const [pool,role] of [[createMigratorPool(),"hub_migrator"],[getAppPool(),"hub_app"]]) {
  try {
    const {rows:[r]}=await pool.query("select current_database() as db,current_user as usr,(select id::text from skus order by id limit 1) as sku");
    if(r.db!=="agrotrade_hub" || r.usr!==role || (r.sku??"")!==process.env.EXPECTED_SKU) throw Error("Unexpected production database or role");
  } finally { await pool.end(); }
}
console.log(accountingConnections().size);
NODE
)
[[ "$cfg" =~ ^[0-9]+$ ]] || die 'Failed to read accounting configuration.'
if (( cfg > 0 && ${#workers[@]} == 0 )); then die 'An accounting adapter is configured. Verify its worker before switching.'; fi
check_live || die 'Release changed during build.'
sudo -v
changing=1
sudo systemctl stop "$unit" "${workers[@]}"
echo 'Taking a full production backup...'
sudo docker exec -u postgres agrotrade-hub-postgres pgbackrest --config=/etc/pgbackrest/pgbackrest.conf --stanza=khidi --type=full backup
echo 'Applying migration 0071...'
(cd "$stage" && NODE_ENV=production node "${envargs[@]}" --import tsx packages/db/src/migrate.ts)
checksum=$(sha256sum "$stage/packages/db/migrations/0071_independent_accounting.sql" | cut -d' ' -f1)
[[ $(dbsql "select checksum from _schema_migrations where filename='0071_independent_accounting.sql'") == "$checksum" ]] || die 'Migration checksum failed.'
[[ $(dbsql "select to_regclass('public.accounting_deliveries') is not null and (select count(*)=2 from pg_constraint where conrelid='reservation_lines'::regclass and convalidated and conname in ('seller_mapping_snapshot','owner_mapping_snapshot'))") == t ]] || die 'New schema not confirmed.'
mv -T "$app/.next" "$swap/previous"
git merge --ff-only "$target"
mv -T "$swap/new" "$app/.next"
sudo systemctl start "$unit" "${workers[@]}"
for i in {1..45}; do
  if health 2>/dev/null && probe "_next/$asset" 2>/dev/null | cmp -s "$app/.next/$asset" - && systemctl is-active --quiet "$unit"; then
    for w in "${workers[@]}"; do systemctl is-active --quiet "$w" || die "Worker failed: $w"; done
    changing=0
    printf 'KHIDI_ACCOUNTING_LIVE_OK %s migration=0071 connections=%s workers=%s\n' "$(git rev-parse --short HEAD)" "$cfg" "${#workers[@]}"
    exit 0
  fi
  sleep 2
done
die 'Release 47 failed its live checks.'
