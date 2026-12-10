#!/usr/bin/env bash
# Restore drill: rebuild every replicated Rounds database from the Litestream replica into a NEW directory, check it, and
# start the app on that copy, locally, with simulated payments and POS. It never writes to the live data directory, never
# replicates anything back, and the app it starts reaches no Square, Toast, email or push service.
#
#   scripts/restore-drill.sh --out DIR [--config deploy/litestream.yml] [--port 4399] [--litestream PATH]
#   scripts/restore-drill.sh --out DIR --from-dir DATA_DIR      # no Litestream: copy a data folder with SQLite's backup API
#
# With the default config, set the four LITESTREAM_* variables first (a read-only R2 token is enough). The databases come
# from the "- path:" entries of the config. DIR must be new or empty; it ends up with restored/ (the copy as restored,
# untouched) and run/ (the copy the app was started on). It holds guest names and account emails: delete it afterwards.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
config="$here/deploy/litestream.yml"
out=""
from_dir=""
port=4399
litestream_bin="${LITESTREAM_BIN:-litestream}"

die() { echo "restore-drill: $*" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --out) out="${2:-}"; shift 2 ;;
    --config) config="${2:-}"; shift 2 ;;
    --from-dir) from_dir="${2:-}"; shift 2 ;;
    --port) port="${2:-}"; shift 2 ;;
    --litestream) litestream_bin="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) die "unknown argument $1 (see --help)" ;;
  esac
done
[ -n "$out" ] || die "--out DIR is required"
[[ "$port" =~ ^[0-9]+$ ]] || die "--port must be a number"
[ -f "$config" ] || die "no config at $config"

# The databases Litestream replicates, from the config itself.
mapfile -t db_paths < <(sed -nE 's/^[[:space:]]*-[[:space:]]*path:[[:space:]]*"?([^"[:space:]]+\.sqlite)"?[[:space:]]*$/\1/p' "$config")
[ "${#db_paths[@]}" -gt 0 ] || die "no '- path: ....sqlite' entries in $config"
names=()
for path in "${db_paths[@]}"; do names+=("$(basename "$path" .sqlite)"); done

# Refuse anything that could touch live data: the restore target must be a new, empty folder, outside every folder the
# config replicates from, the app's ROUNDS_DATA_DIR, the container's /app/data and the source of --from-dir.
target=$(realpath -m -- "$out")
inside() { [ "$1" = "$2" ] || [[ "$1" == "$2"/* ]]; }
protected=("/app/data")
for path in "${db_paths[@]}"; do protected+=("$(realpath -m -- "$(dirname "$path")")"); done
[ -n "${ROUNDS_DATA_DIR:-}" ] && protected+=("$(realpath -m -- "$ROUNDS_DATA_DIR")")
[ -n "$from_dir" ] && protected+=("$(realpath -m -- "$from_dir")")
for live in "${protected[@]}"; do
  if inside "$target" "$live" || inside "$live" "$target"; then die "refusing: $target overlaps the live data directory $live"; fi
done
if [ -e "$target" ] && [ -n "$(ls -A "$target" 2>/dev/null)" ]; then die "refusing: $target is not empty"; fi

umask 077
mkdir -p "$target/restored" "$target/run"
echo "Restore drill $(date -u +%Y-%m-%dT%H:%M:%SZ) into $target"
echo "Databases from $config: ${names[*]}"

if [ -n "$from_dir" ]; then
  [ -d "$from_dir" ] || die "no folder $from_dir"
  echo "Copying from $from_dir (no Litestream)"
  node "$here/scripts/restore-drill.mjs" copy "$from_dir" "$target/restored" "${names[@]}"
else
  command -v "$litestream_bin" >/dev/null || die "litestream not found (install the version in the Dockerfile, or pass --litestream PATH)"
  echo "Litestream $("$litestream_bin" version)"
  for i in "${!db_paths[@]}"; do
    name="${names[$i]}"
    # Always -o into the drill folder: without it Litestream would restore over the live path.
    if "$litestream_bin" restore -config "$config" -if-replica-exists -o "$target/restored/$name.sqlite" "${db_paths[$i]}"; then
      [ -f "$target/restored/$name.sqlite" ] && echo "  $name: restored" || echo "  $name: no replica"
    else
      die "litestream could not restore $name"
    fi
  done
fi

status=0
node "$here/scripts/restore-drill.mjs" check "$target/restored" "${names[@]}" || status=1

# Start the app on a second copy, so restored/ stays exactly as restored. A clean environment: only the data folder and a
# loopback port, so payments and Toast are the local simulators and nothing is sent anywhere.
cp -p "$target"/restored/*.sqlite "$target/run/" 2>/dev/null || true
echo
echo "Starting Rounds on the restored copy at http://127.0.0.1:$port (simulation)"
log="$target/app.log"
env -i PATH="$PATH" HOME="$target/run" ROUNDS_DATA_DIR="$target/run" PORT="$port" HOST=127.0.0.1 node "$here/src/server.mjs" >"$log" 2>&1 &
app=$!
trap 'kill "$app" 2>/dev/null || true' EXIT
for _ in $(seq 1 100); do
  grep -q "Rounds is ready" "$log" && break
  kill -0 "$app" 2>/dev/null || break
  sleep 0.1
done
if grep -q "Rounds is ready" "$log"; then
  node "$here/scripts/restore-drill.mjs" app "http://127.0.0.1:$port" || status=1
else
  echo "  PROBLEM: the app did not start on the restored copy:"; sed 's/^/    /' "$log"; status=1
fi
kill "$app" 2>/dev/null || true
wait "$app" 2>/dev/null || true
trap - EXIT

echo
if [ "$status" -eq 0 ]; then echo "RESTORE DRILL PASSED"; else echo "RESTORE DRILL FAILED"; fi
exit "$status"
