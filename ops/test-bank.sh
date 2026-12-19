#!/usr/bin/env bash
# Switch only the secondary preview to sandbox card payments and simulated loans.
# Pass the approved 12-hex preview image tag. Do not use for the main domain.
set -Eeuo pipefail
umask 077
tag=${1:?reviewed preview image}
[[ $tag =~ ^[0-9a-f]{12}$ && $tag != 089260de05ba ]]
base="$HOME/khidi-deploy-checkpoints"
exec 9>"$base/khidi-deploy.lock"
flock -n 9
checkpoint=$(mktemp -d "$base/preview-test-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
trap 'echo "STOP line=$LINENO" >&2' ERR
sudo -n true
source <(sed -n '/^d() {/,/^for project in /{ /^for project in /!p; }' ops/categories.sh)
root=/srv/agrotrade-store
project=agrotrade-preview
app=$project-app-1
envfile=$root/.env.production
url=http://127.0.0.1:3215
prefix=ghcr.io/theasylumagency/tevo-store:agrotrade-
previous=$prefix'089260de05ba'
next="$prefix$tag"
[[ $(d inspect -f '{{.Config.Image}}' "$app") == "$previous" ]]
[[ $(d inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$app") == "$root" ]]
IFS=, read -ra files <<<"$(d inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$app")"
compose=(compose -p "$project" --project-directory "$root" --env-file "$envfile")
for file in "${files[@]}"; do
  [[ $file == "$root/"* && $file == */docker-compose.yml ]]
  compose+=(-f "$file")
done
dc() { sudo -n env APP_IMAGE="$1" docker "${compose[@]}" "${@:2}"; }
start() { dc "$1" up -d --no-deps --no-build --pull never --wait --wait-timeout 150 app; }
hub_health
check_health "$url" agrotrade 089260de05ba 204
stats "$project" > "$checkpoint/before"
stats rodo > "$checkpoint/primary"
grep -q '^agrotrade|khidi_api|t|8|204|' "$checkpoint/before"
d exec "$app" node -e '
const e=process.env;
if (e.STORE_ID!=="agrotrade" || e.REVIEW_MODE!=="1" || e.PUBLIC_BASE_URL!=="https://new.agro-trade.ge"
 || e.PAYMENTS_MODE!=="test" || e.TBC_INSTALLMENT_API_KEY_AGROTRADE || e.BOG_SANDBOX_CLIENT_ID_AGROTRADE) process.exit(1);'
d pull -q "$next"
d image inspect --format '{{index .RepoDigests 0}}' "$next"
d exec "$project-db-1" sh -c 'exec pg_dump -Fc --no-password -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$checkpoint/store.dump"
d exec -i "$project-db-1" pg_restore -l < "$checkpoint/store.dump" > "$checkpoint/store-index"
test -s "$checkpoint/store-index"
sudo -n cp -a "$envfile" "$checkpoint/previous.env"
# No changes to key material. Preserve mode, owner and all other settings.
sudo -n python3 - "$envfile" "$checkpoint/previous.env" <<'PY'
from pathlib import Path
import os,re,sys,stat,tempfile
p=Path(sys.argv[1])
assert p.is_file() and not p.is_symlink()
raw=p.read_bytes()
assert raw==Path(sys.argv[2]).read_bytes()
text=raw.decode()
assert len(re.findall(r"(?m)^\s*(?:export\s+)?PAYMENTS_MODE\s*=",text))==1
assert not re.search(r"(?m)^\s*(?:export\s+)?TBC_INSTALLMENT_SIMULATOR_AGROTRADE\s*=",text)
updated,n=re.subn(r"(?m)^PAYMENTS_MODE=test[ \t]*$", "PAYMENTS_MODE=bank-sandbox\nTBC_INSTALLMENT_SIMULATOR_AGROTRADE=1",text)
assert n==1
s=p.stat()
with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as f:
    os.fchown(f.fileno(),s.st_uid,s.st_gid)
    os.fchmod(f.fileno(),stat.S_IMODE(s.st_mode))
    f.write(updated.encode())
    f.flush()
    os.fsync(f.fileno())
os.replace(f.name,p)
PY
switched=0
restore() {
  rc=$?
  trap - EXIT ERR
  echo "RESTORING_PREVIEW"
  sudo -n cp -a "$checkpoint/previous.env" "$envfile"
  if [[ $switched == 1 ]]; then start "$previous"; fi
  check_health "$url" agrotrade 089260de05ba 204
  exit "$rc"
}
trap restore EXIT
dc "$next" config --format json | python3 -c '
import sys,json,subprocess
cfg=json.load(sys.stdin)["services"]["app"]
old=json.loads(subprocess.check_output(["sudo","-n","docker","inspect",sys.argv[1]]))[0]
env=dict(x.split("=",1) for x in old["Config"]["Env"])
assert cfg["image"]==sys.argv[2]
allowed={"PAYMENTS_MODE":"bank-sandbox","TBC_INSTALLMENT_SIMULATOR_AGROTRADE":"1"}
changes={k:str(v) for k,v in cfg["environment"].items() if v is not None and env.get(k)!=str(v)}
assert changes==allowed
assert {m["Destination"] for m in old["Mounts"]}=={m["target"] for m in cfg["volumes"]}
' "$app" "$next"
switched=1
start "$next"
check_health "$url" agrotrade "$tag" 204
d exec "$app" node -e '
const e=process.env;
if(e.PAYMENTS_MODE!=="bank-sandbox" || e.TBC_INSTALLMENT_SIMULATOR_AGROTRADE!=="1"
  || e.PUBLIC_BASE_URL!=="https://new.agro-trade.ge" || e.REVIEW_MODE!=="1") process.exit(1);
fetch("http://127.0.0.1:3000/api/revalidate",{method:"POST",headers:{authorization:"Bearer "+e.CRON_TOKEN},signal:AbortSignal.timeout(90000)})
 .then(r=>{console.log("IMPORT",r.status); if(r.status!==200)process.exitCode=1})'
curl -fsS --max-time 30 "$url/checkout" > "$checkpoint/checkout.html"
python3 - "$checkpoint/checkout.html" <<'PY'
from pathlib import Path
import json,re,sys
html=Path(sys.argv[1]).read_text().replace(chr(92)+'"', '"')
methods=json.loads(re.search(r'"paymentMethods":(\[[^\]]{1,120}\])',html).group(1))
print("CHECKOUT",methods)
assert set(methods)=={'card','cash','installment'}
assert 'installment-simulation' in html and 'ონლაინ გადახდა სატესტო რეჟიმშია' in html
assert 'არ შეიყვანოთ რეალური საბანკო ან ბარათის მონაცემები' in html
PY
stats "$project" | cmp "$checkpoint/before" -
stats rodo | cmp "$checkpoint/primary" -
hub_health
trap - EXIT
echo "PREVIEW_SANDBOX_OK $tag"
