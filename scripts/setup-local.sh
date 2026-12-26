#!/usr/bin/env bash
# One-shot local bootstrap for edgecart.
#
#   1. install workspace dependencies
#   2. create the D1 database and patch cloudflare.config.ts (skippable)
#   3. apply D1 migrations locally
#   4. remove sandbox leftovers if present
set -euo pipefail
cd "$(dirname "$0")/.."

PNPM="pnpm"
if ! command -v pnpm >/dev/null 2>&1; then
  PNPM="corepack pnpm"
fi

ZERO_ID="00000000-0000-0000-0000-000000000000"
CF="$PNPM --filter edgecart exec cf"
CONFIG_FILE="apps/edgecart/cloudflare.config.ts"

echo "==> 1/4  install"
$PNPM install

echo "==> 2/4  D1 database"
if grep -q "$ZERO_ID" "$CONFIG_FILE"; then
  if [ "${SKIP_D1_CREATE:-0}" = "1" ]; then
    echo "SKIP_D1_CREATE=1, leaving placeholder database_id"
  else
    set +e
    out="$($CF d1 create --name edgecart 2>&1)"
    status=$?
    set -e
    echo "$out"
    if [ $status -ne 0 ]; then
      echo ""
      echo "Could not create D1 (probably not logged in, or the database already exists)."
      echo "Run 'pnpm --filter edgecart exec cf auth login' and retry, or set the database id manually in $CONFIG_FILE."
      exit 1
    fi
    db_id="$(printf '%s' "$out" | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1 || true)"
    if [ -z "$db_id" ]; then
      echo "Could not parse the database id from cf output; patch $CONFIG_FILE manually."
      exit 1
    fi
    sed -i.bak "s/$ZERO_ID/$db_id/g" "$CONFIG_FILE"
    rm -f "$CONFIG_FILE.bak"
    echo "Set database_id=$db_id"
  fi
else
  echo "cloudflare.config.ts already has a database_id"
fi

echo "==> 3/4  local migrations"
$PNPM --filter edgecart db:migrate:local

echo "==> 4/4  cleanup"
rm -rf .sandbox-junk

echo ""
echo "Done. Next:"
echo "  cp apps/edgecart/.dev.vars.example apps/edgecart/.dev.vars   # fill BETTER_AUTH_SECRET"
echo "  $PNPM --filter edgecart dev"
echo "  $PNPM --filter edgecart db:migrate:remote                    # when deploying"
