#!/usr/bin/env bash
# Apply only the reviewed Khidi sidebar release from the fetched origin/main.
# Keep the live build serving until the replacement is ready. No migrations.
set -Eeuo pipefail
umask 077
cd /srv/agrotrade/khidi
prior=e3c034c2594bb232a466d2d9587e15f578231c84
hub=khidi-hub.service
work="$HOME/khidi-deploy-checkpoints"
mkdir -p -m 700 "$work"
exec 9>"$work/khidi-deploy.lock"
flock -n 9 || { echo 'Another deployment is running'; exit 1; }
checkpoint=$(mktemp -d "$work/menu-XXXXXXXX")
echo "CHECKPOINT=$checkpoint"
trap 'echo "STOP line=$LINENO" >&2' ERR
sudo -n true
old=$(git rev-parse HEAD)
release=$(git rev-parse --verify 'origin/main^{commit}')
clean() {
  [[ $(git branch --show-current) == main && $(git rev-parse HEAD) == "$old" ]]
  git diff --quiet
  git diff --cached --quiet
}
clean
[[ $old == "$prior" || $old == "$release" ]]
git merge-base --is-ancestor "$prior" "$release"
git diff --name-only "$prior" "$release" | LC_ALL=C sort > "$checkpoint/files"
diff -u "$checkpoint/files" - <<'FILES'
apps/hub/src/components/hub-icon.tsx
apps/hub/src/components/hub-navigation.test.tsx
apps/hub/src/components/hub-navigation.tsx
apps/hub/src/components/workspace-bar.tsx
ops/menu.sh
packages/i18n/src/index.ts
FILES
source <(sed -n '/^hub_health() {/,/^}/p' ops/categories.sh)
healthy() {
  hub_health
  systemctl is-active --quiet "$hub"
  systemctl is-active --quiet khidi-worker.service
}
healthy
if [[ $old == "$release" ]]; then echo "KHIDI_MENU_ALREADY_LIVE $release"; exit 0; fi
test -s apps/hub/.next/BUILD_ID
cp apps/hub/.next/BUILD_ID "$checkpoint/previous-build-id"
stage="$checkpoint/source"
mkdir "$stage"
git archive "$release" | tar -x -C "$stage"
cmp "$stage/ops/menu.sh" "$0"
echo "BUILDING $release"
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
grep -q '"/products/categories/page"' "$stage/apps/hub/.next/server/app-paths-manifest.json"
cp "$stage/apps/hub/.next/BUILD_ID" "$checkpoint/build-id"
clean
cmp "$checkpoint/previous-build-id" apps/hub/.next/BUILD_ID
slot=$(mktemp -d "$PWD/apps/hub/.menu-XXXXXXXX")
mv "$stage/apps/hub/.next" "$slot/new"
echo "SLOT=$slot" | tee "$checkpoint/slot"
rollback() {
  trap - EXIT ERR
  trap '' INT TERM HUP
  echo "HUB_SWITCH_INTERRUPTED checkpoint=$checkpoint" >&2
  sudo -n systemctl stop "$hub"
  if [[ -d "$slot/previous" ]]; then
    if [[ -e apps/hub/.next ]]; then mv apps/hub/.next "$slot/failed"; fi
    mv "$slot/previous" apps/hub/.next
  fi
  if [[ $(git rev-parse HEAD) == "$release" ]]; then git reset --keep "$old"; fi
  sudo -n systemctl start "$hub"
  healthy
  echo HUB_PREVIOUS_HEALTHY
  exit 1
}
trap rollback EXIT
trap 'exit 130' INT TERM HUP
sudo -n systemctl stop "$hub"
mv apps/hub/.next "$slot/previous"
git merge -q --ff-only "$release"
mv "$slot/new" apps/hub/.next
sudo -n systemctl start "$hub"
healthy
[[ $(git rev-parse HEAD) == "$release" ]]
cmp "$checkpoint/build-id" apps/hub/.next/BUILD_ID
trap - EXIT INT TERM HUP
echo "KHIDI_MENU_LIVE_OK ${release:0:12}"
