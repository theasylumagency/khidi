#!/usr/bin/env bash
# Run from the release root on the host. No persistent changes without --apply.
# Usage: bash ops/launch.sh <paired-domain> <admin-email> [--apply|--routes|--points|--verify]
set -Eeuo pipefail
umask 077
domain=${1:?domain}
export LAUNCH_ACTOR_EMAIL=${2:?admin}
op=${3:---dry}
[[ $domain =~ ^[a-z0-9][a-z0-9.-]+$ && ( $op == --dry || $op == --apply || $op == --routes || $op == --points || $op == --verify ) ]]
[[ -f ops/store-launch.mjs && -f ops/categories.sh ]]
base="$HOME/khidi-deploy-checkpoints"
mkdir -p "$base"
exec 9>"$base/khidi-deploy.lock"
flock -n 9
checkpoint=$(mktemp -d "$base/launch-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
trap 'echo "STOP line=$LINENO" >&2' ERR
sudo -n true
# Same deployment host, database roles and health checks as the category release.
source <(sed -n '/^d() {/,/^for project in /{ /^for project in /!p; }' ops/categories.sh)
hub_health
systemctl is-active --quiet khidi-hub && systemctl is-active --quiet khidi-worker || exit 1
target=agrotrade-preview
app=$target-app-1
config=/etc/khidi/hub.env
key=$(db_read "select key from storefronts where active and domain='$domain'")
[[ $key =~ ^[a-z0-9-]{2,64}$ ]]
[[ $(store_sql "$target" "select active->>'storeKey' from khidi_connections where store_id='agrotrade' and application->>'state'='APPROVED'") == "$key" ]]
d exec "$app" node -e '
const e=process.env;
if (e.STORE_ID!=="agrotrade" || e.PUBLIC_BASE_URL!=="https://"+process.argv[1]) process.exit(1);
const assigned=k=>e[k+"_AGROTRADE"]?.trim();
const yes=k=>assigned(k)==="1";
const field=k=>!!assigned(k);
const mid=Number(assigned("FLITT_MERCHANT_ID"));
console.log("METHODS",JSON.stringify({mode:e.PAYMENTS_MODE??"off",bog:yes("BOG_LIVE_ENABLED")&&field("BOG_CLIENT_ID")&&field("BOG_CLIENT_SECRET"),
 bogLoan:yes("BOG_INSTALLMENT"),flitt:Number.isSafeInteger(mid)&&mid>0&&mid!==1549901&&field("FLITT_SECRET")&&assigned("FLITT_SECRET")!=="test",
 tbcLoan:["API_KEY","API_SECRET","MERCHANT_KEY","CAMPAIGN_ID"].every(k=>field("TBC_LIVE_INSTALLMENT_"+k))}));' "$domain"
db_read "select 'PICKUP', count(*) from pickup_locations where active and storefront_id=(select id from storefronts where key='$key')"
db_read "select 'DELIVERY', fee_minor,threshold_minor from delivery_tariffs order by revision desc limit 1"
db_read "select 'ROUTING',card,bog_installment,tbc_installment from storefront_payment_routing where storefront_id=(select id from storefronts where key='$key') order by revision desc limit 1"
for project in rodo "$target"; do stats "$project"; done
export LAUNCH_PRIMARY_JSON="$checkpoint/primary.json"
export LAUNCH_TARGET_JSON="$checkpoint/legacy.json"
export LAUNCH_EXPECTED_JSON="$checkpoint/expected.json"
store_sql rodo "select published from store_catalogs where store_id='rodo'" >"$LAUNCH_PRIMARY_JSON"
store_sql "$target" "select source from store_catalogs where store_id='agrotrade'" >"$LAUNCH_TARGET_JSON"
# systemd can set the primary store in a drop-in outside the app environment file.
primary=$(store_sql rodo "select paired_store_key from store_catalogs where store_id='rodo'")
[[ $primary =~ ^store-[0-9a-f]{20}$ && $primary != "$key" ]]
[[ $(db_read "select count(*) from storefronts where active and key='$primary' and domain='rodo.ge'") == 1 ]]
[[ -z ${KHIDI_SHOWCASE_STOREFRONT_KEY:-} || $primary == "$KHIDI_SHOWCASE_STOREFRONT_KEY" ]]
export KHIDI_SHOWCASE_STOREFRONT_KEY=$primary
refresh() {
  d exec "$app" node -e '
    fetch("http://127.0.0.1:3000/api/revalidate?tag=catalog",{method:"POST",headers:{authorization:"Bearer "+process.env.CRON_TOKEN},signal:AbortSignal.timeout(90000)})
      .then(r=>{console.log("IMPORT",r.status); if(r.status!==200)process.exitCode=1})'
}
verify() {
  refresh
  check_health http://127.0.0.1:3215 agrotrade 089260de05ba 204
  check_health http://127.0.0.1:3000 rodo 960cfc9102e8 204
  [[ $(store_sql "$target" "select k.active->>'storeKey'=c.paired_store_key and k.active->>'catalogReady'='true' and c.published#>>'{source,orders}'='staff_reservation' and c.published#>>'{source,kind}'='khidi_api' from store_catalogs c join khidi_connections k using(store_id) where c.store_id='agrotrade'") == t ]]
  store_sql "$target" "select published from store_catalogs where store_id='agrotrade'" > "$checkpoint/actual.json"
  store_sql rodo "select published from store_catalogs where store_id='rodo'" > "$checkpoint/after.json"
  curl --max-time 35 -fsS http://127.0.0.1:3215/checkout > "$checkpoint/checkout.html"
  python3 - "$checkpoint" <<'PY'
import json,re,sys,pathlib
path=pathlib.Path(sys.argv[1])
def visible(file):
    data=json.loads((path/(file+'.json')).read_text())
    return {p['id']:(p['slug'],p['category'],p['availability'].get('available_to_sell'),p['price']['base']) for p in data['products'] if p['visible']}
primary=visible('primary')
assert primary==visible('after')
actual=visible('actual')
assert len(primary)==204 and actual.keys()==primary.keys()
if (path/'expected.json').exists():
    assert actual==visible('expected')
for k,(slug,category,stock,price) in actual.items():
    assert (slug,category)==primary[k][:2] and price>0
    assert stock==(10 if (primary[k][2] or 0)>0 else 0)
print('TARGET',len(actual),'TEN',sum(v[2]==10 for v in actual.values()),'ZERO',sum(v[2]==0 for v in actual.values()),'PRIMARY_UNCHANGED')
html=(path/'checkout.html').read_text().replace(chr(92)+'"', '"')
methods=re.search(r'"paymentMethods":(\[[^\]]{1,120}\])',html)
assert methods and 'cash' in json.loads(methods.group(1))
print("CHECKOUT",json.loads(methods.group(1)))
PY
  stats "$target"
  echo STORE_LAUNCH_VERIFIED
}
if [[ $op == --points ]]; then
  node --env-file="$config" --import tsx ops/store-pickups.mjs "$domain"
  node --env-file="$config" --import tsx ops/store-pickups.mjs "$domain" --apply
  exit
fi
if [[ $op == --routes ]]; then
  [[ $(db_read "select count(*) from storefront_listings where enabled and storefront_id=(select id from storefronts where key='$key')") == 204 ]]
  node --env-file="$config" -e 'if(!(process.env.KHIDI_ADDITIONAL_ORDER_STOREFRONTS||"").split(",").includes(process.argv[1]))process.exit(1)' "$key"
  sudo -n python3 ops/store-routes.py "$primary" "$key" "$checkpoint"
  sleep 2
  verify
  exit
fi
if [[ $op == --verify ]]; then verify; exit; fi
run_plan() {
  node --env-file-if-exists=.env --env-file="$config" --import tsx ops/store-launch.mjs "$domain" "$@" >"$checkpoint/plan.out" 2>"$checkpoint/plan.err" || {
    cat "$checkpoint/plan.out"
    grep -Em3 '^(STORE_LAUNCH_STOP|Error|RangeError|SyntaxError|TypeError|AssertionError|AppError|LAUNCH_ERROR|[a-z]+: [A-Z])' "$checkpoint/plan.err" | cut -c1-160 || true
    return 1
  }
  cat "$checkpoint/plan.out"
}
run_plan
if [[ $op == --dry ]]; then exit; fi
mv "$LAUNCH_EXPECTED_JSON" "$checkpoint/preview.json"
d exec agrotrade-hub-postgres pg_dump -Fc --no-password -U hub_migrator -d agrotrade_hub > "$checkpoint/before.dump"
d exec -i agrotrade-hub-postgres pg_restore -l < "$checkpoint/before.dump" > "$checkpoint/backup-index"
test -s "$checkpoint/backup-index"
d exec "$target-db-1" sh -c 'exec pg_dump -Fc --no-password -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$checkpoint/store.dump"
d exec -i "$target-db-1" pg_restore -l < "$checkpoint/store.dump" > "$checkpoint/store-index"
test -s "$checkpoint/store-index"
echo BACKUPS_OK
# Only extend the allowed secondary keys, preserving file ownership and mode.
# Apply the order gateway first so a concurrent poll cannot import the partial
# canonical-only store. While listings are empty no reservation can be granted.
sudo -n cp -a "$config" "$checkpoint/hub.before"
update_config() {
  sudo -n python3 - "$config" "$key" "$checkpoint/hub.before" <<'PY'
from pathlib import Path
import os,re,sys,stat,tempfile
path=Path(sys.argv[1])
assert path.is_file() and not path.is_symlink()
old=path.read_bytes()
assert old==Path(sys.argv[3]).read_bytes()
name="KHIDI_ADDITIONAL_ORDER_STOREFRONTS"
lines=old.decode().splitlines(keepends=True)
key=sys.argv[2]
indices=[i for i,line in enumerate(lines) if re.match(r'^\s*(?:export\s+)?'+name+r'\s*=',line)]
assert len(indices)<=1
if indices:
    i=indices[0]
    match=re.fullmatch(name+r"""=(["']?)([a-zA-Z0-9,-]*)\1""",lines[i].strip())
    assert match
    keys=list(filter(None,match[2].split(',')))
    if key in keys: sys.exit(0)
    lines[i]=name+'='+','.join(keys+[key])+'\n'
else:
    lines.append('\n'+name+'='+key+'\n')
s=path.stat()
with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
    os.fchown(f.fileno(),s.st_uid,s.st_gid)
    os.fchmod(f.fileno(),stat.S_IMODE(s.st_mode))
    f.write(''.join(lines).encode())
    f.flush()
    os.fsync(f.fileno())
os.replace(f.name,path)
PY
}
restart_hub() {
  sudo -n systemctl restart khidi-hub.service khidi-worker.service
  hub_health
  systemctl is-active --quiet khidi-hub && systemctl is-active --quiet khidi-worker
}
before_launch() {
  rc=$?
  trap - EXIT ERR
  if [[ $(db_read "select count(*) from storefront_listings where storefront_id=(select id from storefronts where key='$key')") == 0 ]] && ! sudo -n cmp -s "$checkpoint/hub.before" "$config"; then
    sudo -n cp -a "$checkpoint/hub.before" "$config"
    restart_hub
    echo RESTORED_PREVIOUS_CONFIG
  fi
  exit "$rc"
}
update_config
trap before_launch EXIT
restart_hub
node --env-file="$config" -e 'if(!(process.env.KHIDI_ADDITIONAL_ORDER_STOREFRONTS||"").split(",").includes(process.argv[1]))process.exit(1)' "$key"
echo ORDER_GATEWAY_OK
run_plan --apply
trap - EXIT
verify
