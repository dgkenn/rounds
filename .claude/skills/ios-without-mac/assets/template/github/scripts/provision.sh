#!/usr/bin/env bash
# One-time (idempotent) Apple setup, run by the asc workflow on Linux: `tools/ci.sh asc provision`.
#  1. registers the bundle IDs (iPhone app, and watch app if WATCH_BUNDLE_ID is set)
#  2. enables the capabilities in CAPABILITIES on each (default: HealthKit)
#  3. creates the encrypted certificate key on the `signing` branch if it doesn't exist yet
# Needs: APP_STORE_CONNECT_ISSUER_ID / _KEY_IDENTIFIER / _PRIVATE_KEY, SIGNING_PASSPHRASE, BUNDLE_ID.
set -uo pipefail
OUT="${CI_OUT:-ci-out}"; mkdir -p "$OUT"
LOG="$OUT/provision.log"; : > "$LOG"
SUM="$OUT/asc-summary.md"
: "${BUNDLE_ID:?BUNDLE_ID is required}"
CAPABILITIES="${CAPABILITIES-HealthKit}"
status=0
say() { echo "$*"; echo "$*" >> "$SUM"; }

echo "## Provisioning" > "$SUM"
for var in APP_STORE_CONNECT_ISSUER_ID APP_STORE_CONNECT_KEY_IDENTIFIER APP_STORE_CONNECT_PRIVATE_KEY SIGNING_PASSPHRASE; do
  if [ -z "${!var:-}" ]; then say "- MISSING secret for \`$var\` (see references/setup.md, GitHub secrets)"; status=1; fi
done
[ $status -eq 0 ] || exit 1

json_id() { python3 -c 'import json,sys
d=json.load(sys.stdin)
if isinstance(d,list): d=d[0] if d else {}
print(d.get("id",""))' 2>/dev/null; }

ids="$BUNDLE_ID"
[ -n "${WATCH_BUNDLE_ID:-}" ] && ids="$ids $WATCH_BUNDLE_ID"
for id in $ids; do
  rid="$(app-store-connect bundle-ids list --bundle-id-identifier "$id" --strict-match-identifier --json 2>>"$LOG" | json_id)"
  if [ -z "$rid" ]; then
    rid="$(app-store-connect bundle-ids create "$id" --name "$(echo "$id" | tr '.' ' ')" --platform IOS --json 2>>"$LOG" | json_id)"
    if [ -n "$rid" ]; then say "- registered bundle ID \`$id\`"; else say "- FAILED to register \`$id\` (see provision.log)"; status=1; continue; fi
  else
    say "- bundle ID \`$id\` already registered"
  fi
  IFS=',' read -r -a caps <<< "$CAPABILITIES"
  for cap in "${caps[@]}"; do
    cap="$(echo "$cap" | xargs)"; [ -n "$cap" ] || continue
    if app-store-connect bundle-ids enable-capabilities "$rid" --capability "$cap" >>"$LOG" 2>&1; then
      say "  - capability $cap enabled"
    elif grep -qi "already" "$LOG"; then
      say "  - capability $cap already enabled"
    else
      say "  - could not enable $cap (see provision.log; it may already be on)"
    fi
  done
done

if git ls-remote --exit-code --heads origin signing >/dev/null 2>&1; then
  say "- signing key: already stored on the \`signing\` branch (kept as is)"
else
  tmp="$(mktemp -d)"
  if python3 .github/scripts/signing_key.py generate "$tmp/cert-key.enc" 2>>"$LOG"; then
    printf '%s\n' "Encrypted private key for the Apple Distribution certificate (see .github/scripts/signing_key.py)." \
      "Delete this branch only if you also revoke the certificate; the next provision run makes a new key." > "$tmp/README.md"
    index="$(mktemp -u)"
    gitdir="$(git rev-parse --absolute-git-dir)"
    GIT_INDEX_FILE="$index" git --git-dir="$gitdir" --work-tree="$tmp" add -A
    tree="$(GIT_INDEX_FILE="$index" git --git-dir="$gitdir" write-tree)"
    commit="$(git -c user.name=ci-signing -c user.email=ci-signing@users.noreply.github.com commit-tree "$tree" -m "encrypted signing key")"
    if git push -q origin "$commit:refs/heads/signing"; then
      say "- signing key: generated and stored (encrypted) on the new \`signing\` branch"
    else
      say "- FAILED to push the \`signing\` branch"; status=1
    fi
  else
    say "- FAILED to generate the signing key (see provision.log)"; status=1
  fi
  rm -rf "$tmp"
fi

say ""
say "Next: create the app record in App Store Connect (Apps → + → New App, bundle ID \`$BUNDLE_ID\`), then \`tools/ci.sh testflight\`."
exit $status
