#!/bin/sh
# Seed the data disk on first boot only (a redeploy never overwrites live data), then run the
# server as an unprivileged user. One process: SQLite, the rate limiter and the forward loop
# all live in it.
set -eu
DATA="${PLACEBO_DATA_DIR:-/var/data}"
mkdir -p "$DATA"
if [ ! -f "$DATA/placebo.sqlite" ]; then
  cp /app/seed/placebo.sqlite "$DATA/placebo.sqlite"
  echo "entrypoint: seeded the database"
fi
if [ ! -d "$DATA/klines" ] || [ -z "$(ls -A "$DATA/klines" 2>/dev/null)" ]; then
  mkdir -p "$DATA/klines"
  cp /app/seed/klines/*.parquet "$DATA/klines/"
  echo "entrypoint: seeded the market data"
fi
if [ "$(id -u)" = "0" ]; then
  chown -R placebo:placebo "$DATA"
  exec setpriv --reuid=placebo --regid=placebo --init-groups \
    uvicorn backend.app:app --host 0.0.0.0 --port "${PORT:-10000}"
fi
exec uvicorn backend.app:app --host 0.0.0.0 --port "${PORT:-10000}"
