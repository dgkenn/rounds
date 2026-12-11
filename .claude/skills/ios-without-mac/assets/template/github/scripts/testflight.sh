#!/bin/bash
# Signs, archives, verifies and uploads the app to TestFlight on the macOS runner (bash 3.2 compatible).
# Signing: codemagic-cli-tools fetch/create the Apple Distribution certificate (using the key from the
# `signing` branch) and App Store profiles for BUNDLE_ID and every bundle ID that starts with it
# (so the watch app, BUNDLE_ID.watchkitapp, is included).
set -uo pipefail
OUT="${CI_OUT:-ci-out}"; mkdir -p "$OUT"
STEPS="$OUT/testflight-steps.txt"; : > "$STEPS"
PROJECT="$(ls -d ./*.xcodeproj 2>/dev/null | head -n 1)"
: "${BUNDLE_ID:?}" "${SCHEME:?}"
step() { echo "== $*"; echo "OK   $*" >> "$STEPS"; }
fail() { echo "FAIL $*" >> "$STEPS"; echo "::error::$*"; exit 1; }

echo "build number: ${BUILD_NUMBER:-?}, version: $(grep -E '^ *MARKETING_VERSION:' project.yml | head -n1 | sed 's/.*: *//')" >> "$STEPS"

git fetch -q --depth=1 origin signing 2>/dev/null || fail "no 'signing' branch: run \`tools/ci.sh asc provision\` first"
git show FETCH_HEAD:cert-key.enc > "$RUNNER_TEMP/cert-key.enc" || fail "signing branch has no cert-key.enc"
CERTIFICATE_PRIVATE_KEY="$(python3 .github/scripts/signing_key.py decrypt "$RUNNER_TEMP/cert-key.enc")" \
  || fail "could not decrypt the signing key (SIGNING_PASSPHRASE secret changed?)"
export CERTIFICATE_PRIVATE_KEY
step "signing key decrypted"

keychain initialize > "$OUT/signing.log" 2>&1 || fail "keychain initialize"
app-store-connect fetch-signing-files "$BUNDLE_ID" --type IOS_APP_STORE --create >> "$OUT/signing.log" 2>&1 \
  || { grep -iE "error|forbidden|not allowed|limit" "$OUT/signing.log" | tail -n 20 > "$OUT/signing-errors.txt"; fail "fetch-signing-files (see signing-errors.txt)"; }
grep -iE "profile|certificate" "$OUT/signing.log" | grep -viE "^\s*$" | tail -n 20 > "$OUT/signing-summary.txt" || true
step "certificate + profiles ready"
keychain add-certificates >> "$OUT/signing.log" 2>&1 || fail "keychain add-certificates"
xcode-project use-profiles --project "$PROJECT" >> "$OUT/signing.log" 2>&1 || fail "xcode-project use-profiles"
step "profiles applied to $PROJECT"

xcode-project build-ipa --project "$PROJECT" --scheme "$SCHEME" --disable-xcpretty > "$OUT/archive.log" 2>&1
code=$?
if [ $code -ne 0 ]; then
  grep -E ': (fatal )?error: |^error: |^xcodebuild: error|No profiles|Provisioning profile|requires a provisioning profile|doesn.t (include|match)|Signing for|entitlement' "$OUT/archive.log" \
    | sed "s#$(pwd)/##g" | awk '!seen[$0]++' | head -n 80 > "$OUT/archive-errors.txt"
  [ -s "$OUT/archive-errors.txt" ] || tail -n 80 "$OUT/archive.log" > "$OUT/archive-errors.txt"
  fail "archive/export (see archive-errors.txt)"
fi
step "archived and exported IPA"

bash .github/scripts/xc.sh verify-ipa > /dev/null || fail "IPA verification (see ipa-inspection.txt)"
step "IPA inspected"

IPA="$(ls build/ios/ipa/*.ipa | head -n 1)"
app-store-connect publish --path "$IPA" > "$OUT/upload.log" 2>&1
code=$?
if [ $code -ne 0 ]; then
  grep -E "ITMS-|ERROR|Error|error" "$OUT/upload.log" | awk '!seen[$0]++' | head -n 40 > "$OUT/upload-errors.txt"
  fail "upload to App Store Connect (see upload-errors.txt)"
fi
step "uploaded to App Store Connect. Processing takes ~5–30 min, then the build appears in TestFlight"
