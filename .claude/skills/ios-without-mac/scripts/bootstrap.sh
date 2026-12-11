#!/usr/bin/env bash
# Scaffold an iOS (+ watchOS) repo for the no-Mac workflow from this skill's assets/template.
#
#   bash <skill>/scripts/bootstrap.sh --name "Pulse Coach" --bundle-id com.example.pulse --team ABCDE12345 \
#        [--no-watch] [--no-healthkit] [--dest DIR] [--force] [--no-skill] [--no-notes]
#
#   --name        display name (the Swift target/module name is derived from it: "Pulse Coach" -> PulseCoach)
#   --bundle-id   reverse-DNS bundle ID; the watch app gets <bundle-id>.watchkitapp
#   --team        10-character Apple Developer Team ID (developer.apple.com → Account → Membership details)
#   --no-watch    iPhone app only        --no-healthkit   no HealthKit entitlement/purpose strings
#   --dest        target repo root (default: current git repo root, else current directory)
#   --force       overwrite existing files (default: keep them and report)
#   --no-skill    don't copy this skill into <dest>/.claude/skills/
#   --no-notes    don't write the repo's CLAUDE.md (e.g. it already has one; merge the facts by hand)
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMPLATE="$SKILL_DIR/assets/template"
NAME="" BUNDLE="" TEAM="" WATCH=1 HEALTH=1 DEST="" FORCE=0 SKILL=1 NOTES=1

while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --bundle-id) BUNDLE="$2"; shift 2 ;;
    --team) TEAM="$2"; shift 2 ;;
    --no-watch) WATCH=0; shift ;;
    --no-healthkit) HEALTH=0; shift ;;
    --dest) DEST="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --no-skill) SKILL=0; shift ;;
    --no-notes) NOTES=0; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done

[ -n "$NAME" ] || { echo "--name is required" >&2; exit 2; }
[[ "$BUNDLE" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || { echo "--bundle-id must look like com.example.app" >&2; exit 2; }
if [ -n "$TEAM" ] && ! [[ "$TEAM" =~ ^[A-Z0-9]{10}$ ]]; then echo "--team must be the 10-character Team ID" >&2; exit 2; fi
if [ -z "$DEST" ]; then DEST="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"; fi
mkdir -p "$DEST"

export NAME BUNDLE TEAM WATCH HEALTH DEST FORCE TEMPLATE NOTES
python3 - <<'PY'
import os, re, shutil, sys

name, bundle, team = os.environ["NAME"], os.environ["BUNDLE"], os.environ["TEAM"]
watch, health, force = os.environ["WATCH"] == "1", os.environ["HEALTH"] == "1", os.environ["FORCE"] == "1"
template, dest = os.environ["TEMPLATE"], os.environ["DEST"]

app = re.sub(r"[^A-Za-z0-9]", "", name.title() if " " in name else name) or "App"
if not app[0].isalpha():
    app = "App" + app
app = app[0].upper() + app[1:]
display = name.replace('"', "").replace("\\", "").strip()
watch_id = f"{bundle}.watchkitapp"
caps = "HealthKit" if health else ""

subs = {
    "__APP__": app,
    "__DISPLAY_NAME__": display,
    "__BUNDLE_ID__": bundle,
    "__TEAM_ID__": team or '""',
    "__HAS_WATCH__": "1" if watch else "0",
    "__WATCH_BUNDLE_ID__": watch_id if watch else "",
    "__CAPABILITIES__": caps,
    "__WATCH_NOTE__": " with an Apple Watch app" if watch else "",
    "__WATCH_ID_NOTE__": f" (watch: `{watch_id}`)" if watch else "",
    "__WATCH_TARGET_NOTE__": f", `{app}Watch` (watchOS 10+, embedded in the iPhone app)" if watch else "",
    "__CAPS_NOTE__": "HealthKit (enabled on the App IDs by `tools/ci.sh asc provision`)" if health else "none yet",
}
disabled = set()
if not watch:
    disabled.add("WATCH")
if not health:
    disabled.add("HEALTHKIT")

def process_markers(text: str) -> str:
    out, skip = [], []
    for line in text.splitlines(keepends=True):
        m = re.match(r"^# (>>>|<<<) ([A-Z]+)\s*$", line)
        if m:
            tag = m.group(2)
            if m.group(1) == ">>>":
                skip.append(tag in disabled)
            else:
                skip.pop()
            continue
        if not any(skip):
            out.append(line)
    return "".join(out)

def dest_path(rel: str) -> str:
    parts = rel.split(os.sep)
    if parts[0] == "github":
        parts[0] = ".github"
    if parts == ["gitignore"]:
        parts = [".gitignore"]
    if parts == ["claude-notes.md.tmpl"]:
        parts = ["CLAUDE.md"]
    return os.path.join(dest, *parts)

written, kept = [], []
for root, dirs, files in os.walk(template):
    dirs[:] = [d for d in dirs if d != "__pycache__"]
    rel_root = os.path.relpath(root, template)
    if not watch and (rel_root == "Watch" or rel_root.startswith("Watch" + os.sep)):
        continue
    for f in files:
        if f.endswith(".pyc") or f in (".DS_Store", "CLAUDE.md"):
            continue
        if f == "claude-notes.md.tmpl" and os.environ["NOTES"] != "1":
            continue
        rel = os.path.normpath(os.path.join(rel_root, f))
        target = dest_path(rel)
        if os.path.exists(target) and not force:
            kept.append(os.path.relpath(target, dest))
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        src = os.path.join(root, f)
        if f.endswith((".png", ".jpg")):
            shutil.copyfile(src, target)
        else:
            text = open(src, encoding="utf-8").read()
            text = process_markers(text)
            for k, v in subs.items():
                text = text.replace(k, v)
            open(target, "w", encoding="utf-8").write(text)
        if target.endswith(".sh") or target.endswith(".py"):
            os.chmod(target, 0o755)
        written.append(os.path.relpath(target, dest))

left = []
for rel in written:
    p = os.path.join(dest, rel)
    if p.endswith((".png", ".jpg")):
        continue
    if re.search(r"__[A-Z_]{3,}__", open(p, encoding="utf-8").read()):
        left.append(rel)

print(f"App target/module: {app}   display name: {display}   bundle ID: {bundle}" + (f"   watch: {watch_id}" if watch else ""))
print(f"wrote {len(written)} files" + (f", kept {len(kept)} existing (use --force to overwrite): {', '.join(sorted(kept))}" if kept else ""))
if left:
    print("WARNING: unreplaced placeholders in: " + ", ".join(left))
    sys.exit(1)
PY

if [ "$SKILL" = 1 ]; then
  target="$DEST/.claude/skills/ios-without-mac"
  mkdir -p "$target"
  (cd "$SKILL_DIR" && tar --exclude='./evals' --exclude='*-workspace' --exclude='__pycache__' -cf - .) | (cd "$target" && tar -xf -)
  echo "installed the skill into .claude/skills/ios-without-mac (cloud sessions in this repo load it automatically)"
fi

cat <<EOF

Next:
  1. tools/ci.sh lint
  2. git add -A && git commit -m "Bootstrap iOS project (no-Mac workflow)" && git push -u origin HEAD
     (if the push is rejected for .github/workflows, see references/error-catalog.md, Session and GitHub)
  3. tools/ci.sh wait && tools/ci.sh report     (first macOS build takes ~5–10 min)
  4. One-time Apple setup for TestFlight: references/setup.md, steps 4–8
EOF
