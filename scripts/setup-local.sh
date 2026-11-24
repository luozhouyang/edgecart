#!/usr/bin/env bash
# One-shot local bootstrap for edgecart.
#
#   1. install workspace dependencies
#   2. create the D1 database and patch wrangler.jsonc (skippable)
#   3. apply D1 migrations locally
#   4. remove sandbox leftovers if present
set -euo pipefail
cd "$(dirname "$0")/.."

PNPM="pnpm"
if ! command -v pnpm >/dev/null 2>&1; then
  PNPM="corepack pnpm"
fi

ZERO_ID="00000000-0000-0000-0000-000000000000"
WRANGLER="$PNPM --filter edgecart exec wrangler"

echo "==> 1/4  install"
$PNPM install

echo "==> 2/4  D1 database"
if grep -q "$ZERO_ID" apps/edgecart/wrangler.jsonc; then
  if [ "${SKIP_D1_CREATE:-0}" = "1" ]; then
    echo "SKIP_D1_CREATE=1, leaving placeholder database_id"
  else
    set +e
    out="$($WRANGLER d1 create edgecart 2>&1)"
    status=$?
    set -e
    echo "$out"
    if [ $status -ne 0 ]; then
      echo ""
      echo "Could not create D1 (probably not logged in, or the database already exists)."
      echo "Run '$WRANGLER login' and retry, or set database_id manually in apps/edgecart/wrangler.jsonc."
      exit 1
    fi
    db_id="$(printf '%s' "$out" | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1 || true)"
    if [ -z "$db_id" ]; then
      echo "Could not parse database_id from wrangler output; patch wrangler.jsonc manually."
      exit 1
    fi
    sed -i.bak "s/$ZERO_ID/$db_id/g" apps/edgecart/wrangler.jsonc
    rm -f apps/edgecart/wrangler.jsonc.bak
    echo "Set database_id=$db_id"
  fi
else
  echo "wrangler.jsonc already has a database_id"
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
