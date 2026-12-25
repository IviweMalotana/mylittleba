#!/bin/sh
# Production container start. Logs loudly and fails loudly so the platform's
# deploy logs show the real reason if startup ever breaks (instead of silence).
set -eu

PORT="${PORT:-3000}"

echo "[mylittleba-start] node=$(node -v) cwd=$(pwd)"
echo "[mylittleba-start] NODE_ENV=${NODE_ENV:-<unset>} PORT=${PORT} APP_URL=${APP_URL:-<unset>}"
echo "[mylittleba-start] DATABASE_URL set: $([ -n "${DATABASE_URL:-}" ] && echo yes || echo NO)"
echo "[mylittleba-start] .next present: $([ -d .next ] && echo yes || echo NO)"

echo "[mylittleba-start] applying database schema (prisma db push)..."
# Schema changes are applied with `db push` (there is no migrations directory).
# Additive changes apply automatically; a destructive change fails the deploy
# loudly instead of silently dropping production data. Set
# ACCEPT_SCHEMA_DATA_LOSS=true only for a deliberately approved destructive push.
if [ "${ACCEPT_SCHEMA_DATA_LOSS:-false}" = "true" ]; then
  npx prisma db push --accept-data-loss
else
  npx prisma db push
fi

# The public demo is seeded on boot unless explicitly disabled. It is
# idempotent: the seed returns immediately when the demo owner already exists.
if [ "${SEED_DEMO:-true}" = "true" ]; then
  echo "[mylittleba-start] ensuring the demo workspace exists (SEED_DEMO=${SEED_DEMO:-true})..."
  npx --no-install tsx prisma/seed.ts || echo "[mylittleba-start] demo seed skipped (non-fatal)"
fi

echo "[mylittleba-start] launching next start on 0.0.0.0:${PORT} ..."
# exec so Next becomes the main process (clean signals) and any non-zero exit
# is surfaced by the platform.
exec node_modules/.bin/next start -H 0.0.0.0 -p "${PORT}"
