#!/bin/bash
# xcodebuild lanes for the macOS runner. Writes small, readable results to ci-out/ for the report.
# Must stay compatible with macOS's bash 3.2: no associative arrays, no mapfile, no ${var,,}.
#
#   xc.sh build        compile iOS app + embedded watch app for the simulator (unsigned)
#   xc.sh test         run the iOS unit-test scheme on a simulator
#   xc.sh shots        build, launch with --demo, capture light + dark screenshots (+ watch if SHOTS_WATCH=1)
#   xc.sh verify-ipa   inspect build/ios/ipa/*.ipa: bundle IDs, versions, entitlements, embedded watch app
set -uo pipefail

OUT="${CI_OUT:-ci-out}"
mkdir -p "$OUT"
SCHEME="${SCHEME:?SCHEME env var is required}"
PROJECT="$(ls -d ./*.xcodeproj 2>/dev/null | head -n 1)"
SPM_DIR="${SPM_DIR:-.spm}"
DERIVED="build/DerivedData"
ROOT="$(pwd)"

log_env() {
  { xcodebuild -version; echo "runner: $(sw_vers -productName) $(sw_vers -productVersion)"; } > "$OUT/environment.txt" 2>&1 || true
}

# Pull compiler/xcodebuild errors out of a log into $OUT/<name>-errors.txt (relative paths, deduped)
# and emit GitHub annotations so `tools/ci.sh annotations` can find them even without a report.
extract_errors() {
  local log="$1" name="$2"
  local err="$OUT/$name-errors.txt"
  grep -E ': (fatal )?error: |^error: |^xcodebuild: error|^\*\* [A-Z ]+ FAILED|^Testing failed|^The following build commands failed|^[[:space:]]+(CompileSwift|SwiftCompile|Ld|CodeSign|ProcessInfoPlistFile|CompileAssetCatalog|PhaseScriptExecution|ValidateEmbeddedBinary) ' "$log" \
    | sed "s#${ROOT}/##g" | awk '!seen[$0]++' | head -n 150 > "$err" || true
  grep -E '^/.+:[0-9]+:[0-9]+: (fatal )?error: ' "$log" | awk '!seen[$0]++' | head -n 25 | while IFS= read -r line; do
    file="${line%%:*}"; rest="${line#*:}"; lineno="${rest%%:*}"; msg="${line#*error: }"
    echo "::error file=${file#${ROOT}/},line=${lineno}::${msg}"
  done
  if [ ! -s "$err" ]; then
    echo "(no error lines matched; last 60 lines of $(basename "$log"):)" > "$err"
    tail -n 60 "$log" | sed "s#${ROOT}/##g" >> "$err"
  fi
}

# Newest available simulator for iOS or watchOS; prints its UDID.
pick_sim() {
  xcrun simctl list devices available -j | python3 -c '
import json, sys
want = sys.argv[1]
devices = json.load(sys.stdin)["devices"]
best = None
for runtime, devs in devices.items():
    marker = "SimRuntime." + want + "-"
    if marker not in runtime:
        continue
    version = tuple(int(p) for p in runtime.split(marker)[1].split("-") if p.isdigit())
    for dev in devs:
        name = dev.get("name", "")
        if want == "iOS" and not name.startswith("iPhone"):
            continue
        if want == "watchOS" and "Apple Watch" not in name:
            continue
        key = (version, "Pro Max" not in name, "Pro" in name)
        if best is None or key > best[0]:
            best = (key, dev["udid"], name)
print(best[1] if best else "")
' "$1"
}

xcb() { # common xcodebuild flags
  xcodebuild -project "$PROJECT" -scheme "$SCHEME" -configuration Debug \
    -clonedSourcePackagesDirPath "$SPM_DIR" -derivedDataPath "$DERIVED" \
    -skipMacroValidation -skipPackagePluginValidation "$@"
}

cmd_build() {
  log_env
  echo "Building $SCHEME (iOS Simulator, unsigned)…"
  xcb build -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO > "$OUT/build.log" 2>&1
  local code=$?
  if [ $code -ne 0 ]; then
    extract_errors "$OUT/build.log" build
    echo "BUILD FAILED (exit $code)"; cat "$OUT/build-errors.txt"
    return $code
  fi
  grep -E ': warning: ' "$OUT/build.log" | sed "s#${ROOT}/##g" | awk '!seen[$0]++' | head -n 60 > "$OUT/build-warnings.txt" || true
  echo "BUILD SUCCEEDED" | tee "$OUT/build-ok.txt"
}

cmd_test() {
  local udid; udid="$(pick_sim iOS)"
  if [ -z "$udid" ]; then echo "no iOS simulator available" | tee "$OUT/test-errors.txt"; return 1; fi
  echo "Testing on simulator $udid…"
  rm -rf build/test.xcresult
  xcb test -destination "platform=iOS Simulator,id=$udid" -resultBundlePath build/test.xcresult \
    CODE_SIGNING_ALLOWED=NO > "$OUT/test.log" 2>&1
  local code=$?
  xcrun xcresulttool get test-results summary --path build/test.xcresult > "$OUT/test-summary.json" 2>/dev/null || true
  xcrun xcresulttool get test-results tests --path build/test.xcresult > build/test-tests.json 2>/dev/null || true
  python3 - "$OUT" <<'PY' || true
import json, os, sys
out = sys.argv[1]
failures = []
def walk(node, path):
    name = node.get("name", "")
    kind = node.get("nodeType", "")
    here = path + [name] if kind in ("Test Suite", "Test Case") else path
    if kind == "Test Case" and node.get("result") == "Failed":
        msgs = [c.get("name", "") for c in node.get("children", []) if c.get("nodeType") == "Failure Message"]
        failures.append("FAILED " + "/".join(here) + ("\n    " + "\n    ".join(msgs) if msgs else ""))
    for child in node.get("children", []):
        walk(child, here)
try:
    data = json.load(open("build/test-tests.json"))
    for node in data.get("testNodes", []):
        walk(node, [])
except Exception as exc:  # older/newer xcresulttool formats: fall back to the log grep below
    failures.append(f"(could not parse xcresult: {exc})")
with open(os.path.join(out, "test-failures.txt"), "w") as fh:
    fh.write("\n".join(failures) + ("\n" if failures else ""))
PY
  # Log-based fallback (XCTest + Swift Testing lines)
  grep -E "error: -\[|Test Case .* failed|✘ |recorded an issue|Testing failed|\*\* TEST FAILED" "$OUT/test.log" \
    | sed "s#${ROOT}/##g" | awk '!seen[$0]++' | head -n 80 >> "$OUT/test-failures.txt" || true
  if [ $code -ne 0 ]; then
    if ! grep -qE "FAILED|failed|✘" "$OUT/test-failures.txt" 2>/dev/null; then extract_errors "$OUT/test.log" test; fi
    echo "TESTS FAILED (exit $code)"; cat "$OUT/test-failures.txt"
    return $code
  fi
  echo "TESTS PASSED" | tee "$OUT/test-ok.txt"
}

shoot() { # udid outfile
  local png="build/shot.png"
  xcrun simctl io "$1" screenshot "$png" >/dev/null 2>&1 && \
    sips -s format jpeg -s formatOptions 70 -Z 1400 "$png" --out "$2" >/dev/null 2>&1
}

cmd_shots() {
  local udid; udid="$(pick_sim iOS)"
  if [ -z "$udid" ]; then echo "no iOS simulator available" | tee "$OUT/shots-errors.txt"; return 1; fi
  mkdir -p "$OUT/shots"
  xcb build -destination "platform=iOS Simulator,id=$udid" CODE_SIGNING_ALLOWED=NO > "$OUT/shots-build.log" 2>&1 \
    || { extract_errors "$OUT/shots-build.log" shots; return 1; }
  local app; app="$(find "$DERIVED/Build/Products" -maxdepth 2 -path '*iphonesimulator*' -name "$SCHEME.app" | head -n 1)"
  [ -n "$app" ] || { echo "built .app not found" | tee "$OUT/shots-errors.txt"; return 1; }
  local bid; bid="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")"
  xcrun simctl boot "$udid" >/dev/null 2>&1 || true
  xcrun simctl bootstatus "$udid" -b >/dev/null 2>&1 || true
  xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 >/dev/null 2>&1 || true
  xcrun simctl install "$udid" "$app"
  for mode in light dark; do
    xcrun simctl ui "$udid" appearance "$mode" >/dev/null 2>&1 || true
    xcrun simctl terminate "$udid" "$bid" >/dev/null 2>&1 || true
    # shellcheck disable=SC2086
    xcrun simctl launch "$udid" "$bid" --demo ${SHOTS_ARGS:-} >/dev/null
    sleep 4; shoot "$udid" "$OUT/shots/iphone-$mode-1.jpg"
    sleep 5; shoot "$udid" "$OUT/shots/iphone-$mode-2.jpg"
  done
  xcrun simctl spawn "$udid" log show --last 3m --style compact --predicate "subsystem BEGINSWITH \"$bid\" OR process == \"$SCHEME\"" \
    > "$OUT/shots/simulator-log.txt" 2>/dev/null || true
  tail -n 400 "$OUT/shots/simulator-log.txt" > "$OUT/shots/simulator-log-tail.txt" 2>/dev/null || true
  rm -f "$OUT/shots/simulator-log.txt"
  if [ "${SHOTS_WATCH:-0}" = "1" ]; then
    local wudid; wudid="$(pick_sim watchOS)"
    local wapp; wapp="$(find "$DERIVED/Build/Products" -maxdepth 2 -path '*watchsimulator*' -name '*.app' | head -n 1)"
    if [ -n "$wudid" ] && [ -n "$wapp" ]; then
      local wbid; wbid="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$wapp/Info.plist")"
      xcrun simctl boot "$wudid" >/dev/null 2>&1 || true
      xcrun simctl bootstatus "$wudid" -b >/dev/null 2>&1 || true
      xcrun simctl install "$wudid" "$wapp" && xcrun simctl launch "$wudid" "$wbid" --demo >/dev/null 2>&1
      sleep 6; shoot "$wudid" "$OUT/shots/watch-1.jpg"
    else
      echo "watch screenshot skipped (simulator or watch .app not found)" >> "$OUT/shots/notes.txt"
    fi
  fi
  ls "$OUT/shots"
}

cmd_verify_ipa() {
  local ipa; ipa="$(ls build/ios/ipa/*.ipa 2>/dev/null | head -n 1)"
  [ -n "$ipa" ] || { echo "no IPA in build/ios/ipa" | tee "$OUT/ipa-inspection.txt"; return 1; }
  local tmp; tmp="$(mktemp -d)"
  unzip -q "$ipa" -d "$tmp"
  local app; app="$(ls -d "$tmp"/Payload/*.app | head -n 1)"
  {
    echo "IPA: $(basename "$ipa") ($(du -h "$ipa" | cut -f1))"
    echo "--- iPhone app: $(basename "$app")"
    plutil -p "$app/Info.plist" | grep -E '"CFBundle(Identifier|Version|ShortVersionString|DisplayName)"|"ITSAppUsesNonExemptEncryption"|UsageDescription|UIBackgroundModes' || true
    echo "entitlements:"
    codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -p - 2>/dev/null || codesign -d --entitlements :- "$app" 2>/dev/null
    if [ -d "$app/Watch" ]; then
      for w in "$app"/Watch/*.app; do
        echo "--- watch app: $(basename "$w")"
        plutil -p "$w/Info.plist" | grep -E '"CFBundle(Identifier|Version|ShortVersionString)"|"WK|UsageDescription' || true
        echo "entitlements:"
        codesign -d --entitlements - --xml "$w" 2>/dev/null | plutil -p - 2>/dev/null || codesign -d --entitlements :- "$w" 2>/dev/null
      done
    else
      echo "--- no Watch/ folder inside the app bundle"
    fi
  } > "$OUT/ipa-inspection.txt" 2>&1
  cat "$OUT/ipa-inspection.txt"
  if [ "${EXPECT_WATCH:-0}" = "1" ] && [ ! -d "$app/Watch" ]; then
    echo "::error::The watch app is missing from the IPA (expected Payload/*.app/Watch/*.app)"
    return 1
  fi
}

case "${1:-}" in
  build) cmd_build ;;
  test) cmd_test ;;
  shots) cmd_shots ;;
  verify-ipa) cmd_verify_ipa ;;
  *) echo "usage: $0 build|test|shots|verify-ipa" >&2; exit 2 ;;
esac
