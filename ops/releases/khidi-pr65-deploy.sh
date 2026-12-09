#!/usr/bin/env bash
# Deploy Khidi PR #65 from production #64. No migrations or stock writes.
set -euo pipefail
umask 022
cd /srv/agrotrade/khidi
live=$PWD
prior=09b308145c40e6deab2a987834c577d8afb4c78c
release=84c0627b8266d01a6b5e59ab0236dc3e9203d400
hub=khidi-hub.service
worker=khidi-worker.service
root="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$root"
exec 9>"$root/khidi-deploy.lock"
flock -n 9 || { echo DEPLOY_ALREADY_RUNNING >&2; exit 1; }

git fetch --quiet origin main
git merge-base --is-ancestor "$release" FETCH_HEAD
git merge-base --is-ancestor "$prior" "$release"
old=$(git rev-parse HEAD)
echo "CURRENT=$old"
[[ "$(git branch --show-current)" == main && ( "$old" == "$prior" || "$old" == "$release" ) ]] ||
  { echo UNEXPECTED_CHECKOUT >&2; exit 1; }
clean_checkout() {
  git diff --quiet && git diff --cached --quiet ||
    { echo TRACKED_CHANGES_PRESENT >&2; return 1; }
}
clean_checkout
git diff --quiet "$prior" "$release" -- packages/db/migrations pnpm-lock.yaml pnpm-workspace.yaml ':(glob)**/package.json' ||
  { echo UNEXPECTED_MIGRATION_OR_DEPENDENCY_CHANGE >&2; exit 1; }
checkpoint=$(mktemp -d "$root/pr65-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
sudo -v
migration=0079_showcase_online_payment.sql
expected=$(git show "$release:packages/db/migrations/$migration" | sha256sum | cut -d' ' -f1)
actual=$(sudo docker exec agrotrade-hub-postgres psql -XAtw -v ON_ERROR_STOP=1 -U hub_migrator -d agrotrade_hub \
  -c "SELECT checksum FROM _schema_migrations WHERE filename='$migration'")
[[ "$actual" == "$expected" ]] || { echo CHECK_MIGRATION_0079 >&2; exit 1; }

health() {
  local i
  for i in {1..40}; do
    if systemctl is-active --quiet "$hub" && systemctl is-active --quiet "$worker" &&
       curl -fs --max-time 3 -H 'Host: app.khidi.app' http://127.0.0.1:3100/api/health -o "$checkpoint/health.json" &&
       node -e 'const h=require(process.argv[1]);process.exit(h.service==="khidi-hub" && h.status==="ok" && h.database==="connected"?0:1)' "$checkpoint/health.json"; then
      return 0
    fi
    sleep 1
  done
  echo KHIDI_HEALTH_FAILED >&2
  return 1
}
# Prefer the currently configured systemd override; Node loads hub.env when it is absent.
store_key=$(systemctl show "$hub" -p Environment --value | python3 -c '
import sys,shlex
print(next((v.split("=",1)[1] for v in shlex.split(sys.stdin.read()) if v.startswith("KHIDI_SHOWCASE_STOREFRONT_KEY=")),""))')
if [[ -n "$store_key" ]]; then export KHIDI_SHOWCASE_STOREFRONT_KEY="$store_key"; fi

# Load hub.env in the parent so Next.js receives values without inheriting a CLI env-file flag.
hub_node() {
  node --input-type=commonjs -e '
    const {spawnSync} = require("node:child_process");
    process.loadEnvFile("/etc/khidi/hub.env");
    const result = spawnSync(process.execPath, process.argv.slice(1), {stdio: "inherit", env: process.env});
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  ' -- "$@"
}

verify_catalog() (
  cd "$1"
  NODE_ENV=production hub_node --import tsx --input-type=module - "$2" <<'JS'
import assert from "node:assert/strict";
import { getDb, closeAppPool } from "./packages/db/src/client.ts";
import { readShowcaseRows, shownAvailability, storefrontHybridShowcase } from "./packages/publishing/src/showcase.ts";

const key=process.env.KHIDI_SHOWCASE_STOREFRONT_KEY;
assert.ok(key,"Missing pilot storefront configuration");
assert.deepEqual([shownAvailability("TEMP_OUT",10),shownAvailability("TEMP_OUT",null),shownAvailability(null,10)], [0,0,10]);
try {
  await getDb().transaction(async tx => {
    const rows=await readShowcaseRows(tx,key);
    const feed=await storefrontHybridShowcase(tx,key);
    assert.equal(feed.source.transition,"canonical_v1");
    assert.equal(feed.source.orders,"staff_reservation");
    const byId=new Map(feed.products.map(p => [p.id,p]));
    assert.equal(byId.size,feed.products.length);
    let temporary=0,positiveBalances=0;
    const legacy=rows.filter(r => r.eligible);
    for (const row of legacy) {
      const product=byId.get(row.baseline.id);
      assert.ok(product,"Eligible showcase item missing from hybrid feed");
      if (row.assortment==="TEMP_OUT") {
        temporary++;
        if (row.available>0) positiveBalances++;
        assert.equal(product.availability.status,"out_of_stock");
        assert.equal(product.availability.available_to_sell,0);
        assert.equal(row.shown_available,0);
      } else {
        assert.equal(product.availability.available_to_sell,row.available);
      }
    }
    console.log("TEMP_OUT_"+process.argv[2]+"_OK "+JSON.stringify({products:byId.size,legacy:legacy.length,temporary,positiveBalances}));
  }, {isolationLevel:"repeatable read",accessMode:"read only"});
} finally { await closeAppPool(); }
JS
)
health
if [[ "$old" != "$release" || ! -f apps/hub/.next/khidi-release || "$(cat apps/hub/.next/khidi-release)" != "$release" ]]; then
  stage="$checkpoint/source"
  mkdir "$stage"
  git archive "$release" | tar -x -C "$stage"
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
  verify_catalog "$stage" STAGE
  slot=$(mktemp -d "$live/apps/hub/.pr65-XXXXXXXX")
  echo "$slot" > "$checkpoint/build-slot"
  mv "$stage/apps/hub/.next" "$slot/new"
  clean_checkout
  [[ "$(git rev-parse HEAD)" == "$old" ]]
  rollback() {
    rc=$?
    trap - EXIT INT TERM HUP
    echo "SWITCH_INTERRUPTED checkpoint=$checkpoint" >&2
    sudo systemctl stop "$hub" "$worker" || exit 1
    if [[ -d "$slot/previous" ]]; then
      if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$slot/failed" || exit 1; fi
      mv "$slot/previous" apps/hub/.next || exit 1
    fi
    if [[ "$(git rev-parse HEAD)" == "$release" ]]; then git reset --keep "$old" || exit 1; fi
    sudo systemctl start "$hub" "$worker" || exit 1
    if health; then echo "RESTORED=$(git rev-parse --short HEAD)"; fi
    exit "$rc"
  }
  trap rollback EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  sudo systemctl stop "$hub" "$worker"
  mv apps/hub/.next "$slot/previous"
  git merge --ff-only "$release"
  mv "$slot/new" apps/hub/.next
  cmp "$checkpoint/target.build-id" apps/hub/.next/BUILD_ID
  sudo systemctl start "$hub" "$worker"
fi
[[ "$(git rev-parse HEAD)" == "$release" ]]
test -s apps/hub/.next/BUILD_ID
[[ "$(cat apps/hub/.next/khidi-release)" == "$release" ]]
health
verify_catalog "$live" LIVE
trap - EXIT INT TERM HUP
echo "KHIDI_PR65_LIVE_OK $(git rev-parse --short HEAD) migration=0079 worker=active"
