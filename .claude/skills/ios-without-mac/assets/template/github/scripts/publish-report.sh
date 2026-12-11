#!/usr/bin/env bash
# Publishes a CI report to the `ci-reports` branch so a Claude Code cloud session can read it with
# plain git (Actions log/artifact downloads redirect to storage hosts its network usually blocks).
#
#   publish-report.sh <dir> [<dir> …]
#
# Each <dir> is either a folder of report files (ci-out/) or a folder of downloaded artifacts named
# report-<job>/. Env:
#   REPORT_KIND   ci | testflight | asc            (required)
#   ASC_COMMAND   for REPORT_KIND=asc               (status|crashes|feedback|provision)
#   RESULTS       space-separated job=result pairs, e.g. "core=success apple=failure"
#   TITLE         heading for summary.md
#   HEAD_MSG      head commit message (passed via env, never interpolated into the script)
# Layout on the branch:  reports/<kind>[/<branch>|/<command>]/latest/{summary.md,…}  + history.md
# The branch is a single orphan commit that is replaced on every publish, so it never grows.
set -euo pipefail

: "${REPORT_KIND:?REPORT_KIND is required}"
RESULTS="${RESULTS:-}"
SHA="${GITHUB_SHA:-unknown}"
TITLE="${TITLE:-$REPORT_KIND}"
BRANCH="${GITHUB_HEAD_REF:-${GITHUB_REF_NAME:-unknown}}"
SAFE_BRANCH="$(printf '%s' "$BRANCH" | sed 's#/#__#g; s#[^A-Za-z0-9._-]#-#g')"
case "$REPORT_KIND" in
  ci) REPORT_PATH="reports/ci/$SAFE_BRANCH" ;;
  testflight) REPORT_PATH="reports/testflight" ;;
  asc) REPORT_PATH="reports/asc/${ASC_COMMAND:-status}" ;;
  *) REPORT_PATH="reports/$REPORT_KIND" ;;
esac

stage="$(mktemp -d)"
copy_filtered() { # from to: small report files only (no result bundles, archives, IPAs, or files over ~2 MB)
  mkdir -p "$2"
  (cd "$1" && find . -type f ! -path '*.xcresult/*' ! -path '*.xcarchive/*' ! -name '*.ipa' -size -3M -print0) |
    while IFS= read -r -d '' f; do mkdir -p "$2/$(dirname "$f")"; cp "$1/$f" "$2/$f"; done
  # keep tails of logs that were too large to copy
  (cd "$1" && find . -type f -name '*.log' -size +2M -print0) |
    while IFS= read -r -d '' big; do mkdir -p "$2/$(dirname "$big")"; tail -n 3000 "$1/$big" > "$2/${big%.log}.tail.log"; done
}
for src in "$@"; do
  [ -d "$src" ] || continue
  if compgen -G "$src/report-*" > /dev/null; then
    for d in "$src"/report-*; do copy_filtered "$d" "$stage/${d##*/report-}"; done
  else
    copy_filtered "$src" "$stage"
  fi
done

verdict="PASS"
for pair in $RESULTS; do
  case "${pair#*=}" in success|skipped) ;; *) verdict="FAIL" ;; esac
done
[ -z "$RESULTS" ] && verdict="UNKNOWN"

section() { # heading file [max_lines] [label]
  local f="$2" max="${3:-120}" label="${4:-${2#$stage/}}"
  [ -s "$f" ] || return 0
  echo; echo "## $1  (\`$label\`)"; echo '```'
  head -n "$max" "$f"
  local n; n=$(wc -l < "$f")
  if [ "$n" -gt "$max" ]; then echo "… ($((n - max)) more lines in the file)"; fi
  echo '```'
}

summary="$stage/summary.md"
{
  echo "# $TITLE: RESULT: $verdict"
  echo
  echo "- commit: ${GITHUB_SHA:-?}"
  echo "- branch: $BRANCH"
  echo "- message: $(printf '%s' "${HEAD_MSG:-}" | head -n 1)"
  echo "- results: ${RESULTS:-n/a}"
  echo "- run: ${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-?}/actions/runs/${GITHUB_RUN_ID:-?}"
  echo "- published: $(date -u '+%Y-%m-%d %H:%M UTC')"
  for f in $(find "$stage" -name 'asc-summary.md' | sort); do echo; cat "$f"; done
  for f in $(find "$stage" -name 'testflight-steps.txt' | sort); do section "TestFlight steps" "$f" 80; done
  for f in $(find "$stage" -name 'core-errors.txt' | sort); do section "Core (Linux) errors" "$f"; done
  for f in $(find "$stage" -name '*-errors.txt' ! -name 'core-errors.txt' | sort); do section "Errors: $(basename "$f" -errors.txt)" "$f"; done
  for f in $(find "$stage" -name 'test-failures.txt' | sort); do section "Failing tests" "$f"; done
  for f in $(find "$stage" -name 'ipa-inspection.txt' | sort); do section "IPA inspection" "$f" 80; done
  for f in $(find "$stage" -name 'build-warnings.txt' | sort); do section "Warnings (first 20)" "$f" 20; done
  shots=$(find "$stage" \( -name '*.jpg' -o -name '*.png' \) | sort)
  if [ -n "$shots" ]; then
    echo; echo "## Screenshots"; for s in $shots; do echo "- ${s#$stage/}"; done
  fi
  for f in $(find "$stage" -name 'environment.txt' | sort); do section "Environment" "$f" 10; done
  explained="$(find "$stage" \( -name '*-errors.txt' -o -name 'test-failures.txt' -o -name 'testflight-steps.txt' \) -size +0 | head -n 1)"
  if [ "$verdict" = "FAIL" ] && [ -z "$explained" ]; then
    echo; echo "## Log tails (no error lines were extracted)"
    tails="$(mktemp -d)"
    for f in $(find "$stage" -name '*.log' | sort); do
      t="$tails/$(basename "$f").tail"; tail -n 60 "$f" > "$t"
      section "Tail" "$t" 60 "${f#$stage/}"
    done
  fi
  echo; echo "Files: \`tools/ci.sh fetch-report\` extracts this folder; full logs live next to this file."
} > "$summary"

git config user.name "ci-reports"
git config user.email "ci-reports@users.noreply.github.com"
work="$(mktemp -d)"
histline="- $(date -u '+%Y-%m-%d %H:%M') ${verdict} ${SHA:0:7} ${BRANCH}: $(printf '%s' "${HEAD_MSG:-}" | head -n 1 | cut -c1-80)"

for attempt in 1 2 3 4 5; do
  rm -rf "$work"; mkdir -p "$work"
  old=""
  if git fetch -q --depth=1 origin ci-reports 2>/dev/null; then
    old="$(git rev-parse FETCH_HEAD)"
    git archive FETCH_HEAD | tar -x -C "$work"
  fi
  rm -rf "$work/$REPORT_PATH/latest"
  mkdir -p "$work/$REPORT_PATH/latest"
  cp -R "$stage/." "$work/$REPORT_PATH/latest/"
  { echo "$histline"; [ -f "$work/$REPORT_PATH/history.md" ] && head -n 49 "$work/$REPORT_PATH/history.md"; } > "$work/history.tmp" || true
  mv "$work/history.tmp" "$work/$REPORT_PATH/history.md"
  printf '%s\n' "CI reports written by .github/scripts/publish-report.sh. Read them with tools/ci.sh report." > "$work/README.md"

  index="$(mktemp -u)"
  GIT_INDEX_FILE="$index" git --git-dir="$(git rev-parse --absolute-git-dir)" --work-tree="$work" add -A
  tree="$(GIT_INDEX_FILE="$index" git --git-dir="$(git rev-parse --absolute-git-dir)" write-tree)"
  rm -f "$index"
  commit="$(git commit-tree "$tree" -m "report: $REPORT_PATH $verdict ${SHA:0:7}")"
  if git push -q --force-with-lease="refs/heads/ci-reports:${old}" origin "$commit:refs/heads/ci-reports"; then
    echo "Published $REPORT_PATH/latest ($verdict)"
    exit 0
  fi
  echo "push raced with another report; retrying ($attempt)…"
  sleep $((attempt * 3))
done
echo "::warning::could not publish the report to ci-reports"
exit 1
