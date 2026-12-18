#!/usr/bin/env bash
# Run from the deployed checkout: git show "$rev:ops/legacy-visible-stock.sh" |
# bash -s -- "$rev" --admin EMAIL [--apply]
set -euo pipefail
rev=$(git rev-parse --verify "${1:?Provide the reviewed git revision}^{commit}")
shift
cd "$(git rev-parse --show-toplevel)"
entry=$(mktemp packages/inventory/src/.opening-stock-XXXXXXXX.ts)
trap 'rm -f -- "$entry"' EXIT
git show "$rev:packages/inventory/src/legacy-visible-stock.ts" > "$entry"

# The showcase selector may be configured as a systemd override instead of in hub.env.
override=$(systemctl show khidi-hub.service -p Environment --value |
  python3 -c 'import shlex, sys
key = "KHIDI_SHOWCASE_STOREFRONT_KEY="
print(next((v[len(key):] for v in shlex.split(sys.stdin.read()) if v.startswith(key)), ""))')
if [[ -n "$override" ]]; then export KHIDI_SHOWCASE_STOREFRONT_KEY="$override"; fi
NODE_ENV=production node --env-file=/etc/khidi/hub.env --import tsx "$entry" "$@"
