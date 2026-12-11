#!/bin/sh
# Container entry point. With a bucket configured, restore the SQLite files that a previous instance
# streamed out, then run the server under Litestream so every committed write is copied to the bucket
# within about a second. Litestream forwards Render's stop signal to the server and does a final sync.
set -eu
CONFIG=/app/deploy/litestream.yml
if [ -n "${LITESTREAM_BUCKET:-}" ]; then
  for name in rounds provider sessions toast-sim square-journal diagnostics; do
    litestream restore -config "$CONFIG" -if-db-not-exists -if-replica-exists "/app/data/$name.sqlite"
  done
  # Only this process counts as replicated (src/server.mjs replicatedStorage); live payments need it.
  exec litestream replicate -config "$CONFIG" -exec "env ROUNDS_REPLICATING=1 node src/server.mjs"
fi
echo "WARNING: LITESTREAM_BUCKET is not set. Orders and sign-ins live only on this instance and are lost on every deploy, restart or sleep." >&2
exec node src/server.mjs
