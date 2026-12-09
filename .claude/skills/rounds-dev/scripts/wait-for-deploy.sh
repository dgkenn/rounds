#!/usr/bin/env bash
# Wait until the live Render site serves the same front-end files as this checkout.
#   bash .claude/skills/rounds-dev/scripts/wait-for-deploy.sh [base-url] [timeout-seconds]
# Compares sha256 of public/app.js, public/styles.css and public/sw.js with the live copies,
# then prints /api/health. Exit 0 when all match, 1 on timeout. Read-only: GET requests only.
# Note: a server-only change (src/) does not change these files; check behaviour directly then.
set -u
BASE="${1:-https://roundsdrinks.onrender.com}"
TIMEOUT="${2:-900}"
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
FILES=(app.js styles.css sw.js)
deadline=$(( $(date +%s) + TIMEOUT ))
while :; do
  mismatched=0
  for f in "${FILES[@]}"; do
    local_hash=$(sha256sum "$ROOT/public/$f" | cut -d' ' -f1)
    live_hash=$(curl -fsS -m 60 "$BASE/$f" 2>/dev/null | sha256sum | cut -d' ' -f1)
    [ "$local_hash" = "$live_hash" ] || mismatched=$((mismatched + 1))
  done
  if [ "$mismatched" -eq 0 ]; then
    echo "deployed: live front end matches $(git -C "$ROOT" rev-parse --short HEAD)"
    curl -fsS -m 60 "$BASE/api/health"; echo
    exit 0
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "timeout: $mismatched of ${#FILES[@]} files still differ from $BASE" >&2
    exit 1
  fi
  echo "waiting: $mismatched file(s) differ; retrying in 30s"
  sleep 30
done
