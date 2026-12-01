#!/usr/bin/env bash
set -Eeuo pipefail

target=e9faca4c20cadc0f74fd0fc2b8cbd0005acf890e
base=5925f306f59ff60073d3d05760c492cd98161d8c
cd /srv/agrotrade/khidi
live=$(pwd -P)
app=$live/apps/hub
unit=khidi-hub.service
origin_url=http://127.0.0.1:3100
probe() { curl -fsS --connect-timeout 2 --max-time 5 -H 'Host: app.khidi.app' "$origin_url/$1"; }
health() {
  probe api/health | node -e 'let s=""; process.stdin.on("data",x=>s+=x).on("end",()=>{const r=JSON.parse(s);process.exit(r.service==="khidi-hub"&&r.status==="ok"&&r.database==="connected"?0:1)})'
}
die() { echo "$*" >&2; exit 1; }

exec 9>"$(git rev-parse --git-path khidi-ui-deploy.lock)"
flock -n 9 || die "Another Hub UI deployment is running."
git fetch origin main
git merge-base --is-ancestor "$target" FETCH_HEAD || die "Release missing from origin/main."
old=$(git rev-parse HEAD)
[[ $old == "$base" || $old == "$target" ]] || die "Unexpected current release: $old. Hub was left running."
check_checkout() {
  [[ $(git branch --show-current) == main && $(git rev-parse HEAD) == "$old" ]] &&
    git diff --quiet && git diff --cached --quiet
}
check_checkout || die "The live checkout has changed. Hub was left running."
[[ -s "$app/.next/BUILD_ID" ]] || die "The existing Hub build could not be located."
systemctl is-active --quiet "$unit"
health || die "Current Hub health check failed before deployment."

stage=$(mktemp -d)
swap=$(mktemp -d "$app/.release-44.XXXXXXXX")
switching=0
finish() {
  local rc=$?
  trap - EXIT HUP INT TERM
  if (( switching )); then
    printf 'Restoring the previous Hub release. Checkpoint: %s\n' "$swap" >&2
    if sudo systemctl stop "$unit" &&
       { [[ ! -d "$swap/previous" ]] || {
           { [[ ! -d "$app/.next" ]] || mv -T "$app/.next" "$swap/failed"; } &&
           mv -T "$swap/previous" "$app/.next";
       }; } &&
       { [[ $(git rev-parse HEAD) == "$old" ]] || {
           [[ $(git rev-parse HEAD) == "$target" ]] && git reset --keep "$old";
       }; } &&
       sudo systemctl start "$unit"; then
      local restored=0
      for i in {1..30}; do
        if health 2>/dev/null; then restored=1; break; fi
        sleep 2
      done
      if (( restored )); then echo KHIDI_PREVIOUS_RELEASE_RESTORED; else echo "KHIDI_ROLLBACK_NEEDS_ATTENTION $swap" >&2; fi
    else
      echo "KHIDI_ROLLBACK_NEEDS_ATTENTION $swap" >&2
    fi
  fi
  rm -rf -- "$stage"
  if (( ! switching )); then rm -rf -- "$swap"; fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

echo "Building Khidi in isolation..."
git archive "$target" | tar -x -C "$stage"
(
  cd "$stage"
  corepack pnpm install --frozen-lockfile --prod=false
  corepack pnpm --filter @khidi/hub build
)
[[ -s "$stage/apps/hub/.next/BUILD_ID" ]] || die "The new build is incomplete."
cp -a "$stage/apps/hub/.next" "$swap/new"
asset=$(cd "$swap/new" && grep -rlF --include='*.js' 'passkey.reauth_setup_help' static/chunks | sed -n '1p')
[[ -n "$asset" ]] || die "The new verification interface was not found in the build."
check_checkout || die "Live revision changed during the build. Hub was left running."
sudo -v
switching=1
sudo systemctl stop "$unit"
mv -T "$app/.next" "$swap/previous"
git merge --ff-only "$target"
mv -T "$swap/new" "$app/.next"
sudo systemctl start "$unit"
for i in {1..45}; do
  if health 2>/dev/null &&
     probe "_next/$asset" 2>/dev/null | cmp -s "$app/.next/$asset" - &&
     systemctl is-active --quiet "$unit"; then
    switching=0
    printf 'KHIDI_REAUTH_LIVE_OK %s\n' "$(git rev-parse --short HEAD)"
    exit 0
  fi
  sleep 2
done
die "The new Hub did not pass its live checks."
