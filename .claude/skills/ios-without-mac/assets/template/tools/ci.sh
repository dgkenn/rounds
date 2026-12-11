#!/usr/bin/env bash
# tools/ci.sh: drive the iOS CI from a Claude Code session (cloud or local) using only git and the
# GitHub REST API (`gh api`). No GraphQL (`gh pr`, `gh issue`), no log or artifact downloads, so it
# works behind a cloud session's default network settings.
#
#   tools/ci.sh status                 workflow runs for HEAD
#   tools/ci.sh wait [seconds]         wait for HEAD's runs: exit 0 green, 1 red, 2 still running, 3 nothing ran
#   tools/ci.sh report [lane]          print the latest summary.md; lane = ci (default, this branch) | testflight | asc/<cmd>
#   tools/ci.sh fetch-report [lane]    extract the whole report folder to .ci-report/<lane>/ (screenshots, logs, crash files)
#   tools/ci.sh annotations            compiler errors attached to HEAD's failed jobs (fallback when no report exists)
#   tools/ci.sh core-test              run the Core package tests locally (swift, else Docker swift image)
#   tools/ci.sh lint                   pre-push checks: YAML, purpose strings vs frameworks used, generated files, placeholders
#   tools/ci.sh testflight             start the TestFlight lane for HEAD
#   tools/ci.sh asc <status|crashes|feedback|provision>   start an App Store Connect lane
set -uo pipefail

SWIFT_IMAGE="${SWIFT_IMAGE:-swift:6.2}"
cd "$(git rev-parse --show-toplevel)" || exit 1

repo() {
  if [ -n "${GH_REPO:-}" ]; then echo "$GH_REPO"; return; fi
  local url; url="$(git remote get-url origin 2>/dev/null)"; url="${url%.git}"; url="${url%/}"
  # works for https://github.com/o/r, git@github.com:o/r and the cloud proxy http://127.0.0.1:PORT/git/o/r
  echo "$url" | sed -E 's#.*[/:]([^/:]+)/([^/]+)$#\1/\2#'
}
branch() { git rev-parse --abbrev-ref HEAD; }
safe_branch() { branch | sed 's#/#__#g; s#[^A-Za-z0-9._-]#-#g'; }
R="$(repo)"

ensure_pushed() {
  git fetch -q origin "$(branch)" 2>/dev/null || true
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$(branch)" 2>/dev/null || echo none)" ]; then
    echo "note: HEAD $(git rev-parse --short HEAD) is not on origin/$(branch). Push first: git push -u origin HEAD" >&2
    return 1
  fi
}

runs_tsv() { # name status conclusion url id, for HEAD, skipped runs dropped
  gh api "repos/$R/actions/runs?head_sha=$(git rev-parse HEAD)&per_page=50" \
    --jq '.workflow_runs[] | select(.conclusion != "skipped") | [.name, .status, (.conclusion // "-"), .html_url, (.id|tostring)] | @tsv'
}

cmd_status() {
  local out; out="$(runs_tsv)" || { echo "gh api failed (is this repo attached to the session?)"; return 4; }
  if [ -z "$out" ]; then echo "no workflow runs for $(git rev-parse --short HEAD) yet"; return 3; fi
  printf '%s\n' "$out" | awk -F'\t' '{printf "%-12s %-11s %-10s %s\n", $1, $2, $3, $4}'
}

cmd_wait() {
  local limit="${1:-540}" start now out pending failed
  start="$(date +%s)"
  ensure_pushed || true
  while :; do
    out="$(runs_tsv 2>/dev/null)" || out=""
    now="$(date +%s)"
    if [ -n "$out" ]; then
      pending="$(printf '%s\n' "$out" | awk -F'\t' '$2 != "completed"' | wc -l)"
      if [ "$pending" -eq 0 ]; then
        printf '%s\n' "$out" | awk -F'\t' '{printf "%-12s %-10s %s\n", $1, $3, $4}'
        failed="$(printf '%s\n' "$out" | awk -F'\t' '$3 != "success" && $3 != "neutral"' | wc -l)"
        if [ "$failed" -eq 0 ]; then echo "ALL GREEN"; return 0; fi
        echo "FAILED: run tools/ci.sh report (or report testflight / asc/<cmd>)"; return 1
      fi
    elif [ $((now - start)) -ge 120 ]; then
      echo "Nothing ran for $(git rev-parse --short HEAD) after 2 min. Not pushed? Only non-code files changed (paths filter)?"
      echo "Actions disabled, or out of minutes? Check: tools/ci.sh status"
      return 3
    fi
    if [ $((now - start)) -ge "$limit" ]; then
      printf '%s\n' "$out" | awk -F'\t' 'NF {printf "%-12s %-11s %s\n", $1, $2, $4}'
      echo "STILL RUNNING after ${limit}s: call tools/ci.sh wait again"
      return 2
    fi
    sleep 20
  done
}

lane_path() {
  case "${1:-ci}" in
    ci) echo "reports/ci/$(safe_branch)" ;;
    testflight) echo "reports/testflight" ;;
    asc) echo "reports/asc/status" ;;
    *) echo "reports/$1" ;;
  esac
}

fetch_reports() {
  git fetch -q --depth=1 origin ci-reports 2>/dev/null || { echo "No ci-reports branch yet (no CI run has finished)."; return 3; }
}

cmd_report() {
  local lane="${1:-ci}" p; p="$(lane_path "$lane")"
  fetch_reports || return 3
  if ! git show "FETCH_HEAD:$p/latest/summary.md" 2>/dev/null; then
    echo "No report at $p. Available:"
    git ls-tree -r --name-only FETCH_HEAD | grep '/latest/summary.md$' | sed 's#/latest/summary.md##'
    return 3
  fi
  if [ "$lane" = "ci" ]; then
    local sha; sha="$(git show "FETCH_HEAD:$p/latest/summary.md" | sed -n 's/^- commit: //p' | head -n 1)"
    if [ -n "$sha" ] && [ "$sha" != "$(git rev-parse HEAD)" ]; then
      echo; echo "NOTE: this report is for ${sha:0:7}, not HEAD $(git rev-parse --short HEAD). CI may still be running (tools/ci.sh wait)."
    fi
  fi
}

cmd_fetch_report() {
  local lane="${1:-ci}" p dest depth; p="$(lane_path "$lane")"
  fetch_reports || return 3
  dest=".ci-report/$lane"; rm -rf "$dest"; mkdir -p "$dest"
  depth="$(echo "$p/latest" | awk -F/ '{print NF}')"
  git archive FETCH_HEAD "$p/latest" | tar -x -C "$dest" --strip-components="$depth" || { echo "no report at $p"; return 3; }
  find "$dest" -type f | sort
}

cmd_annotations() {
  local run_id jobs
  run_id="$(gh api "repos/$R/actions/runs?head_sha=$(git rev-parse HEAD)&per_page=20" --jq '[.workflow_runs[] | select(.name=="ios-ci")][0].id // empty')"
  [ -n "$run_id" ] || { echo "no ios-ci run for HEAD"; return 3; }
  jobs="$(gh api "repos/$R/actions/runs/$run_id/jobs" --jq '.jobs[] | select(.conclusion=="failure") | "\(.id)\t\(.name)"')"
  [ -n "$jobs" ] || { echo "no failed jobs in run $run_id"; return 0; }
  while IFS=$'\t' read -r id name; do
    echo "== $name"
    gh api "repos/$R/check-runs/$id/annotations" --jq '.[] | "\(.path):\(.start_line): \(.annotation_level): \(.message)"'
  done <<< "$jobs"
}

cmd_core_test() {
  [ -f Core/Package.swift ] || { echo "no Core package"; return 0; }
  if command -v swift >/dev/null 2>&1; then (cd Core && swift test); return; fi
  if command -v docker >/dev/null 2>&1; then
    if ! docker info >/dev/null 2>&1 && [ "$(id -u)" = 0 ]; then
      (dockerd > /tmp/dockerd.log 2>&1 &)
      for _ in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done
    fi
    if docker info >/dev/null 2>&1; then
      echo "Running Core tests in $SWIFT_IMAGE (first pull can take a few minutes)…"
      docker run --rm -v "$PWD/Core:/pkg" -w /pkg "$SWIFT_IMAGE" swift test 2>&1 | tail -n 120
      return "${PIPESTATUS[0]}"
    fi
  fi
  echo "No local Swift toolchain or Docker: Core tests will run in CI (core job). Continuing."
  return 0
}

cmd_lint() {
  local rc=0 f
  for f in project.yml .github/workflows/*.yml; do
    [ -f "$f" ] || continue
    if command -v yq >/dev/null 2>&1; then
      yq '.' "$f" >/dev/null 2>&1 || { echo "YAML error in $f:"; yq '.' "$f" 2>&1 | head -n 5; rc=1; }
    elif python3 -c 'import yaml' 2>/dev/null; then
      python3 -c 'import sys,yaml; yaml.safe_load(open(sys.argv[1]))' "$f" || { echo "YAML error in $f"; rc=1; }
    fi
  done
  if grep -n '__[A-Z_]*__' project.yml .github/workflows/*.yml 2>/dev/null | grep -v '^\s*#'; then
    echo "Unreplaced template placeholders above"; rc=1
  fi
  # purpose strings / modes the code needs (missing ones crash on first use and fail upload with ITMS-90683)
  check() { # code-regex plist-key [dirs…]
    local re="$1" key="$2"; shift 2
    local dirs=("$@"); [ ${#dirs[@]} -eq 0 ] && dirs=(App Watch)
    if grep -rqE "$re" "${dirs[@]}" 2>/dev/null && ! grep -qE "^[^#]*$key" project.yml; then
      echo "Code uses $re but project.yml has no $key (uncomment/add it under the target's info.properties)"; rc=1
    fi
  }
  check 'CBCentralManager|CBPeripheral' 'NSBluetoothAlwaysUsageDescription'
  check 'CLLocationManager|CLLocationUpdate|CLServiceSession' 'NSLocationWhenInUseUsageDescription'
  check 'allowsBackgroundLocationUpdates' 'UIBackgroundModes:.*location'
  check 'HKHealthStore' 'NSHealthShareUsageDescription'
  check 'HKWorkoutSession' 'WKBackgroundModes' Watch
  check 'AVCaptureDevice|AVCaptureSession' 'NSCameraUsageDescription'
  check 'AVAudioRecorder|SFSpeechRecognizer|requestRecordPermission' 'NSMicrophoneUsageDescription'
  check 'CMMotionActivityManager|CMPedometer' 'NSMotionUsageDescription'
  if git ls-files | grep -qE '\.xcodeproj/|(^|/)Info\.plist$|\.entitlements$'; then
    echo "Generated files are tracked by git (xcodeproj / Info.plist / entitlements). Remove them with git rm --cached; edit project.yml instead."; rc=1
  fi
  if grep -qE 'PRODUCT_BUNDLE_IDENTIFIER' project.yml; then
    local app_id watch_id
    app_id="$(grep -E '^\s+PRODUCT_BUNDLE_IDENTIFIER:' project.yml | head -n 1 | awk '{print $2}')"
    watch_id="$(grep -E '^\s+PRODUCT_BUNDLE_IDENTIFIER:.*watchkitapp' project.yml | awk '{print $2}')"
    if [ -n "$watch_id" ] && [[ "$watch_id" != "$app_id".* ]]; then
      echo "Watch bundle ID $watch_id must start with $app_id."; rc=1
    fi
  fi
  [ $rc -eq 0 ] && echo "lint OK"
  return $rc
}

trigger() { # workflow-file marker [key=value …]
  local wf="$1" marker="$2"; shift 2
  ensure_pushed || { echo "Push your commits first so the lane builds them."; return 1; }
  local args=(-X POST "repos/$R/actions/workflows/$wf/dispatches" -f "ref=$(branch)") kv
  for kv in "$@"; do args+=(-f "inputs[${kv%%=*}]=${kv#*=}"); done
  if gh api "${args[@]}" >/dev/null 2>&1; then
    echo "Dispatched $wf on $(branch) @ $(git rev-parse --short HEAD). Next: tools/ci.sh wait"
    return 0
  fi
  echo "workflow_dispatch isn't permitted from this session; pushing an empty marker commit instead."
  git commit --allow-empty -q -m "$marker" && git push -q origin HEAD && \
    echo "Pushed marker commit '$marker' ($(git rev-parse --short HEAD)). Next: tools/ci.sh wait"
}

case "${1:-}" in
  status) cmd_status ;;
  wait) cmd_wait "${2:-540}" ;;
  report) cmd_report "${2:-ci}" ;;
  fetch-report) cmd_fetch_report "${2:-ci}" ;;
  annotations) cmd_annotations ;;
  core-test) cmd_core_test ;;
  lint) cmd_lint ;;
  testflight) trigger testflight.yml "[testflight] upload build to TestFlight" ;;
  asc)
    case "${2:-}" in
      status|crashes|feedback|provision) trigger asc.yml "[asc:$2] App Store Connect $2" "command=$2" ;;
      *) echo "usage: tools/ci.sh asc status|crashes|feedback|provision"; exit 2 ;;
    esac ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
