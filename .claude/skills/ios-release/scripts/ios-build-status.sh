#!/usr/bin/env bash
# Reports the "iPhone app" GitHub Actions build for a commit, from the check-runs API.
# Actions logs and dispatch are blocked from the cloud session; check runs and their annotations are not.
# Usage: ios-build-status.sh [commit-ish=HEAD] [wait-seconds=0]
# Exit: 0 success, 1 failure, 2 still running when time ran out, 3 no build found for the commit.
set -euo pipefail
REPO="${REPO:-dgkenn/rounds}"
SHA="$(git rev-parse "${1:-HEAD}")"
WAIT="${2:-0}"
deadline=$(( $(date +%s) + WAIT ))

while :; do
  runs="$(gh api "repos/$REPO/commits/$SHA/check-runs?per_page=100" \
    --jq '.check_runs[] | select(.app.slug == "github-actions") | "\(.id)\t\(.name)\t\(.status)\t\(.conclusion // "-")\t\(.html_url)"')"
  # The workflow's jobs are "build" (every run) and "testflight" (main only); other workflows may add their own check runs.
  ios="$(printf '%s\n' "$runs" | awk -F'\t' '$2 == "build" || $2 == "testflight"' || true)"
  if [ -z "$ios" ]; then
    if [ "$(date +%s)" -ge "$deadline" ]; then echo "no iPhone build for ${SHA:0:7} (did the push touch ios-app/ or the workflow?)"; exit 3; fi
  elif ! printf '%s\n' "$ios" | awk -F'\t' '$3 != "completed"' | grep -q . || [ "$(date +%s)" -ge "$deadline" ]; then
    break
  fi
  sleep 30
done

status=0
while IFS=$'\t' read -r id name state conclusion url; do
  echo "${SHA:0:7} $name $id: $state / $conclusion  $url"
  # Annotations hold the workflow's own ::error / ::notice lines (signing errors, TestFlight upload notice).
  gh api "repos/$REPO/check-runs/$id/annotations?per_page=50" \
    --jq '.[] | "  [\(.annotation_level)] \(.title // ""): \(.message | gsub("\n"; " ") | .[0:400])"' || true
  case "$state/$conclusion" in
    # "testflight" is skipped on every branch but main.
    completed/success|completed/skipped) ;;
    completed/*) status=1 ;;
    *) [ "$status" -eq 0 ] && status=2 ;;
  esac
done <<< "$ios"
exit "$status"
