#!/usr/bin/env bash
# Install two reviewed storefront images under the existing flat Hub tariff.
# Usage: bash ops/store-release.sh [<RODO 12-char SHA> <AgroTrade 12-char SHA>]
# No activation, migrations on the Hub, order submission or notification jobs.
set -Eeuo pipefail
umask 077
export LC_ALL=C.UTF-8
unset PYTHONOPTIMIZE
# Release from the two reviewed merges. Explicit arguments allow a later reviewed re-run.
if [[ $# == 0 ]]; then set -- ff63ec1fad76 d10390dcd23e; fi
[[ $# == 2 && $1 =~ ^[a-f0-9]{12}$ && $2 =~ ^[a-f0-9]{12}$ ]] ||
  { echo 'Usage: bash store-release.sh RODO_SHA12 AGROTRADE_SHA12' >&2; exit 2; }
readonly image=ghcr.io/theasylumagency/tevo-store
declare -Ar target=([rodo]="$image:$1" [agrotrade-preview]="$image:agrotrade-$2")
declare -Ar prior=([rodo]="$image:960cfc9102e8" [agrotrade-preview]="$image:agrotrade-2042e664312b")
declare -Ar base=([rodo]=/srv/rodo [agrotrade-preview]=/srv/agrotrade-store)
declare -Ar port=([rodo]=3000 [agrotrade-preview]=3215)
declare -Ar store=([rodo]=rodo [agrotrade-preview]=agrotrade)
declare -A before=() pinned=() old_id=() config=() app_id=()
projects=(agrotrade-preview rodo)
changed=()
marker=/srv/rodo/.deployed.env
marker_changed=0
work="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$work"
exec 9>"$work/khidi-deploy.lock"
flock -n 9 || { echo 'Deployment lock busy.' >&2; exit 1; }
checkpoint=$(mktemp -d "$work/delivery-shops-XXXXXXXX")
cd "$checkpoint"
echo "CHECKPOINT=$checkpoint"
trap 'echo "STOP line=$LINENO" >&2' ERR
sudo -n true
d() { sudo -n docker "$@"; }
die() { echo "$*" >&2; exit 1; }
get() { curl --noproxy '*' -fsS --connect-timeout 4 --max-time 30 "$@"; }
flat() {
  d exec -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000' \
    agrotrade-hub-postgres psql -XAtw -U hub_migrator -d agrotrade_hub -v ON_ERROR_STOP=1 -c \
    'SELECT revision,fee_minor,threshold_minor FROM (SELECT * FROM delivery_tariffs ORDER BY revision DESC LIMIT 1) t WHERE NOT EXISTS (SELECT 1 FROM delivery_zone_publications p WHERE p.tariff_revision=t.revision)'
}
hub() {
  get -H 'Host: app.khidi.app' http://127.0.0.1:3100/api/health |
    python3 -c 'import json,sys; h=json.load(sys.stdin); assert (h["service"],h["status"],h["database"])==("khidi-hub","ok","connected")'
  systemctl is-active --quiet khidi-hub.service
  systemctl is-active --quiet khidi-worker.service
  [[ $(flat) == "$tariff" ]] || die 'Tariff changed. Stop and review.'
}
stats() {
  d exec "$1-db-1" sh -c 'exec psql -XAtw -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -c "$1"' sh \
    "SELECT store_id,published->'source'->>'kind',paired_store_key IS NOT NULL,
      count(*) FILTER (WHERE (p->>'visible')::boolean),
      md5(string_agg(concat_ws('/',p->>'id',p->>'category',p->>'slug',p->>'visible',p->>'price'),',' ORDER BY p->>'id'))
     FROM store_catalogs CROSS JOIN LATERAL jsonb_array_elements(published->'products') p GROUP BY store_id"
}
dc() {
  local p=$1 ref=$2 root=${base[$1]} f
  local -a files args=(compose -p "$p" --project-directory "$root" --env-file "$root/.env.production")
  IFS=, read -ra files <<<"${config[$p]}"
  for f in "${files[@]}"; do args+=(-f "$f"); done
  sudo -n env APP_IMAGE="$ref" docker "${args[@]}" "${@:3}"
}
start() { dc "$1" "$2" up -d --no-deps --no-build --pull never --wait --wait-timeout 150 app; }
health() {
  get "http://127.0.0.1:${port[$1]}/api/health" |
    python3 -c 'import json,sys
h=json.load(sys.stdin)
assert h["ok"] and h["products"]==204 and h["presentation"]==sys.argv[1] and h["version"].startswith(sys.argv[2])
print("HEALTH",h["presentation"],h["version"][:12],h["products"])' "${store[$1]}" "${2: -12}"
}
# Preserve the current app configuration, including payment mode, local SMTP
# and SMS settings. Only the image build identifier is allowed to change.
validate_model() {
  local p=$1
  dc "$p" "${target[$p]}" config --format json | python3 -c '
import json,subprocess,sys
def inspect(ref):
    return json.loads(subprocess.check_output(["sudo","-n","docker","inspect",ref]))[0]
cfg=json.load(sys.stdin)["services"]["app"]
old=inspect(sys.argv[1])
new=inspect(sys.argv[2])
assert cfg["image"]==sys.argv[2]
env=lambda c:dict(s.split("=",1) for s in c["Config"]["Env"])
prev=env(old)
candidate=env(new)
assert candidate["BUILD_SHA"].startswith(sys.argv[2][-12:]) and candidate["STORE_ID"]==candidate["STOREFRONT_PRESENTATION"]==sys.argv[3]
for k in ("STORE_ID","PUBLIC_BASE_URL","REVIEW_MODE","STOREFRONT_PRESENTATION"):
    assert candidate[k]==prev[k],k
if sys.argv[3]=="agrotrade":
    assert candidate["PUBLIC_BASE_URL"]=="https://new.agro-trade.ge" and candidate["REVIEW_MODE"]=="1"
    assert prev["PAYMENTS_MODE"]=="bank-sandbox" and prev["TBC_INSTALLMENT_SIMULATOR_AGROTRADE"]=="1"
else:
    assert candidate["PUBLIC_BASE_URL"]=="https://rodo.ge"
current_image=env(inspect(old["Image"]))
settings={k:str(v) for k,v in cfg["environment"].items() if v is not None}
changes={k for k,v in settings.items() if prev.get(k)!=v}
changes.update(k for k,v in prev.items() if k not in settings and current_image.get(k)!=v)
if changes: sys.exit("Compose environment drift: "+str(sorted(changes)))
assert {m["Destination"] for m in old["Mounts"]}=={m["target"] for m in cfg["volumes"]}
' "$p-app-1" "${target[$p]}" "${store[$p]}"
}
# Static image inspection runs without credentials, mounts or networking.
image_probe() {
  d run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --entrypoint node "$1" -e '
const fs=require("node:fs");
const routes=require("/app/.next/server/app-paths-manifest.json");
const path=routes["/api/delivery/destinations/route"];
if(!path||!fs.existsSync("/app/.next/server/"+path))process.exit(1);
'
}
# Confirm the active server-rendered fee and free boundary on both brands,
# plus existing checkout methods and the preview sandbox warning.
check_pages() {
  local p=$1 addr="http://127.0.0.1:${port[$1]}"
  get "$addr/info/delivery" | python3 -c '
import re,html,sys
body=re.sub(r"\s+","",html.unescape(re.sub(r"<[^>]*>","",sys.stdin.read())))
def price(n):
    a,b=divmod(int(n),100)
    return str(a)+((",%02d"%b) if b else "")+"₾"
assert "უფასომიწოდება"+price(sys.argv[2])+"-დან" in body,"threshold"
assert "ზღვარსქვემოთმიწოდებაღირს"+price(sys.argv[1])+"თითოშეკვეთაზე" in body,"fee"
' "$fee" "$threshold"
  get "$addr/checkout" | python3 -c '
import re,json,sys
body=sys.stdin.read().replace(chr(92)+chr(34),chr(34))
match=re.search(r"\"paymentMethods\":(\[[^\]]{1,240}\])",body)
assert match,"no checkout methods"
methods=sorted(json.loads(match.group(1)))
assert "cash" in methods
if sys.argv[1]=="agrotrade-preview":
    assert "installment-simulation" in body and "ონლაინ გადახდა სატესტო რეჟიმშია" in body and "არ შეიყვანოთ რეალური საბანკო ან ბარათის მონაცემები" in body
print(json.dumps(methods))
' "$p"
}
directory_check() {
  local addr="http://127.0.0.1:${port[$1]}" code
  code=$(curl --noproxy '*' -sS --max-time 20 -w '%{http_code}' -o "$1.directory" "$addr/api/delivery/destinations?revision=$revision")
  [[ $code == 409 ]] || die "Unexpected flat directory response at $1: $code"
  python3 -c 'import json,sys; assert json.load(open(sys.argv[1]))=={"error":"tariff_changed"}' "$1.directory"
}
verify() {
  local p=$1
  [[ $(d inspect -f '{{.Image}}' "$p-app-1") == "${pinned[$p]}" ]]
  health "$p" "${target[$p]}"
  stats "$p" | cmp "$p.before" -
  check_pages "$p" | cmp "$p.methods" -
  directory_check "$p"
  hub
  echo "FLAT_OK $p"
}
rollback() {
  local rc=$? i p failed=0
  trap - EXIT ERR
  trap '' HUP INT TERM
  set +e
  if [[ $marker_changed == 1 ]]; then sudo -n cp -a previous-image.env "$marker" || failed=1; fi
  for ((i=${#changed[@]}-1;i>=0;--i)); do
    p=${changed[$i]}
    echo "RESTORING $p" >&2
    if [[ $(d image inspect -f '{{.Id}}' "${before[$p]}") == "${old_id[$p]}" ]] &&
       start "$p" "${before[$p]}" && health "$p" "${before[$p]}"; then
      echo "RESTORED $p"
    else
      echo "MANUAL_CHECK_REQUIRED $p" >&2
      failed=1
    fi
  done
  echo "STORE_SWITCH_INTERRUPTED rc=$rc restore_errors=$failed checkpoint=$checkpoint" >&2
  exit 1
}
tariff=$(flat)
[[ $tariff =~ ^[1-9][0-9]*\|[0-9]+\|[0-9]+$ ]] || die 'A flat tariff and migrated Hub are required.'
IFS='|' read -r revision fee threshold <<<"$tariff"
hub
echo "FLAT_BEFORE revision=$revision fee_minor=$fee threshold_minor=$threshold"
for p in "${projects[@]}"; do
  app="$p-app-1"
  before[$p]=$(d inspect -f '{{.Config.Image}}' "$app")
  [[ ${before[$p]} == "${prior[$p]}" || ${before[$p]} == "${target[$p]}" ]] || die "Unreviewed running image at $p"
  old_id[$p]=$(d inspect -f '{{.Image}}' "$app")
  app_id[$p]=$(d inspect -f '{{.Id}}' "$app")
  [[ $(d image inspect -f '{{.Id}}' "${before[$p]}") == "${old_id[$p]}" ]]
  [[ $(d inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$app") == "${base[$p]}" ]]
  config[$p]=$(d inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$app")
  IFS=, read -ra files <<<"${config[$p]}"
  (( ${#files[@]} > 0 ))
  for f in "${files[@]}"; do
    [[ $f == "${base[$p]}/"* && $f == */docker-compose.yml && $f != */../* ]] || die 'Unknown Compose definition'
  done
  health "$p" "${before[$p]}"
  stats "$p" > "$p.before"
  grep -q "^${store[$p]}|khidi_api|t|204|" "$p.before"
  check_pages "$p" > "$p.methods"
  if [[ ${before[$p]} != "${target[$p]}" ]]; then d pull -q "${target[$p]}"; fi
  pinned[$p]=$(d image inspect -f '{{.Id}}' "${target[$p]}")
  echo "$p ${before[$p]} ${target[$p]} ${pinned[$p]}" | tee -a images
  validate_model "$p"
  image_probe "${pinned[$p]}"
done
sudo -n test -f "$marker"
sudo -n grep -Fxq "APP_IMAGE=${before[rodo]}" "$marker"
sudo -n cp -a "$marker" previous-image.env
for p in "${projects[@]}"; do
  d exec "$p-db-1" sh -c 'exec pg_dump -Fc --no-password -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$p.dump"
  d exec -i "$p-db-1" pg_restore -l < "$p.dump" > "$p.index"
  grep -q 'TABLE DATA .* store_catalogs ' "$p.index"
done
echo STORE_BACKUPS_OK
trap rollback EXIT
trap 'exit 130' HUP INT TERM
for p in "${projects[@]}"; do
  hub
  [[ $(d inspect -f '{{.Id}}' "$p-app-1") == "${app_id[$p]}" ]]
  [[ $(d image inspect -f '{{.Id}}' "${target[$p]}") == "${pinned[$p]}" ]]
  validate_model "$p"
  if [[ ${before[$p]} != "${target[$p]}" ]]; then
    changed+=("$p")
    start "$p" "${target[$p]}"
    # Expire build-time caches using the existing internal route. No checkout,
    # buyer contact or notification endpoint is invoked.
    d exec "$p-app-1" node -e '
fetch("http://127.0.0.1:3000/api/revalidate",{method:"POST",headers:{authorization:"Bearer "+process.env.CRON_TOKEN},signal:AbortSignal.timeout(90000)})
 .then(r=>{if(!r.ok)process.exitCode=1}).catch(()=>{process.exitCode=1})'
  fi
  verify "$p"
done
if [[ ${before[rodo]} != "${target[rodo]}" ]]; then
  sudo -n cmp -s "$marker" previous-image.env
  marker_changed=1
  sudo -n sed -i "s|^APP_IMAGE=.*|APP_IMAGE=${target[rodo]}|" "$marker"
  sudo -n grep -Fxq "APP_IMAGE=${target[rodo]}" "$marker"
fi
hub
trap - EXIT INT TERM HUP
echo "DELIVERY_STORES_LIVE_OK $1 $2 flat=$tariff"
