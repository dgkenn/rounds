#!/usr/bin/env python3
"""Read-only App Store Connect queries for the `asc` workflow. Results go to ci-out/ for the report.

  asc.py status   --bundle-id ID   latest builds: version, build number, processing + TestFlight state
  asc.py crashes  --bundle-id ID   TestFlight crash feedback, with each crash log saved as a .crash file
  asc.py feedback --bundle-id ID   TestFlight screenshot feedback: comments + downloaded screenshots

Auth: App Store Connect API key from env ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY (the .p8 text).
Add --dry-run to print the requests without calling Apple.
"""
import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.appstoreconnect.apple.com"


def token() -> str:
    import jwt  # PyJWT, installed by the workflow

    key = os.environ["ASC_PRIVATE_KEY"].replace("\\n", "\n").strip() + "\n"
    now = int(time.time())
    payload = {"iss": os.environ["ASC_ISSUER_ID"], "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"}
    return jwt.encode(payload, key, algorithm="ES256", headers={"kid": os.environ["ASC_KEY_ID"], "typ": "JWT"})


class Client:
    def __init__(self, dry_run: bool):
        self.dry_run = dry_run
        self._token = None if dry_run else token()

    def get(self, path: str, params: dict | None = None) -> dict:
        url = API + path + ("?" + urllib.parse.urlencode(params, safe="[],-") if params else "")
        if self.dry_run:
            print("GET", url)
            return {"data": []}
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {self._token}"})
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as err:
            body = err.read().decode(errors="replace")
            raise SystemExit(f"App Store Connect API {err.code} for {path}: {body[:800]}")


def app_id(client: Client, bundle_id: str) -> str:
    data = client.get("/v1/apps", {"filter[bundleId]": bundle_id, "limit": 1}).get("data", [])
    if not data:
        if client.dry_run:
            return "APP_ID"
        raise SystemExit(
            f"No App Store Connect app with bundle ID {bundle_id}. Create the app record first "
            "(App Store Connect → Apps → + → New App)."
        )
    return data[0]["id"]


def write(out: str, name: str, text: str) -> None:
    os.makedirs(os.path.dirname(os.path.join(out, name)) or out, exist_ok=True)
    with open(os.path.join(out, name), "w") as fh:
        fh.write(text)


def cmd_status(client: Client, bundle: str, out: str) -> str:
    aid = app_id(client, bundle)
    params = {"filter[app]": aid, "sort": "-uploadedDate", "limit": 10, "include": "preReleaseVersion,buildBetaDetail"}
    try:
        resp = client.get("/v1/builds", params)
    except SystemExit:
        params.pop("include")
        resp = client.get("/v1/builds", params)
    included = {(i["type"], i["id"]): i.get("attributes", {}) for i in resp.get("included", [])}
    lines = ["## App Store Connect: latest builds", "", "| version | build | uploaded (UTC) | processing | internal TestFlight | expired |", "|---|---|---|---|---|---|"]
    for b in resp.get("data", []):
        a = b.get("attributes", {})
        rel = b.get("relationships", {})
        pre = (rel.get("preReleaseVersion", {}) or {}).get("data") or {}
        beta = (rel.get("buildBetaDetail", {}) or {}).get("data") or {}
        version = included.get(("preReleaseVersions", pre.get("id")), {}).get("version", "?")
        internal = included.get(("buildBetaDetails", beta.get("id")), {}).get("internalBuildState", "?")
        lines.append(
            f"| {version} | {a.get('version', '?')} | {str(a.get('uploadedDate', '?'))[:16]} | "
            f"{a.get('processingState', '?')} | {internal} | {a.get('expired', '?')} |"
        )
    if len(lines) == 4:
        lines.append("| (no builds uploaded yet) | | | | | |")
    lines += ["", "processing VALID + internal IN_BETA_TESTING (or READY_FOR_BETA_TESTING) = installable from TestFlight."]
    write(out, "asc-status.json", json.dumps(resp, indent=2))
    return "\n".join(lines)


def cmd_crashes(client: Client, bundle: str, out: str) -> str:
    aid = app_id(client, bundle)
    resp = client.get(f"/v1/apps/{aid}/betaFeedbackCrashSubmissions", {"limit": 20})
    subs = sorted(resp.get("data", []), key=lambda s: s.get("attributes", {}).get("createdDate", ""), reverse=True)
    lines = ["## TestFlight crash feedback (newest first)", ""]
    for s in subs[:20]:
        a = s.get("attributes", {})
        stamp = str(a.get("createdDate", "unknown"))[:19].replace(":", "-")
        fname = f"crashes/{stamp}_{s['id'][:8]}.crash"
        try:
            log = client.get(f"/v1/betaFeedbackCrashSubmissions/{s['id']}/crashLog")
            text = (log.get("data") or {}).get("attributes", {}).get("logText") or json.dumps(log, indent=2)
        except SystemExit as exc:
            text = f"(could not download crash log: {exc})"
        write(out, fname, text)
        lines.append(
            f"- {a.get('createdDate', '?')} · {a.get('deviceModel', '?')} · {a.get('osVersion', '?')} · "
            f"build bundle {a.get('buildBundleId', '?')} → `{fname}`"
        )
        if a.get("comment"):
            lines.append(f"  - tester comment: {a['comment']}")
    if not subs:
        lines.append("No crash feedback yet. TestFlight sends it when the tester taps Share after a crash prompt.")
    write(out, "asc-crashes.json", json.dumps(resp, indent=2))
    return "\n".join(lines)


def cmd_feedback(client: Client, bundle: str, out: str) -> str:
    aid = app_id(client, bundle)
    resp = client.get(f"/v1/apps/{aid}/betaFeedbackScreenshotSubmissions", {"limit": 20})
    subs = sorted(resp.get("data", []), key=lambda s: s.get("attributes", {}).get("createdDate", ""), reverse=True)
    lines = ["## TestFlight screenshot feedback (newest first)", ""]
    for n, s in enumerate(subs[:20]):
        a = s.get("attributes", {})
        lines.append(f"- {a.get('createdDate', '?')} · {a.get('deviceModel', '?')} · {a.get('osVersion', '?')}: {a.get('comment') or '(no comment)'}")
        for k, shot in enumerate((a.get("screenshots") or [])[:3]):
            url = shot.get("url") if isinstance(shot, dict) else None
            if not url or n >= 5 or client.dry_run:
                continue
            path = os.path.join(out, "feedback", f"{n:02d}-{k}.png")
            os.makedirs(os.path.dirname(path), exist_ok=True)
            try:
                urllib.request.urlretrieve(url, path)
                lines.append(f"  - screenshot → `feedback/{os.path.basename(path)}`")
            except Exception as exc:  # signed URLs expire; keep going
                lines.append(f"  - screenshot download failed: {exc}")
    if not subs:
        lines.append("No screenshot feedback yet (testers: take a screenshot in the app, then tap Share Beta Feedback).")
    write(out, "asc-feedback.json", json.dumps(resp, indent=2))
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["status", "crashes", "feedback"])
    parser.add_argument("--bundle-id", required=True)
    parser.add_argument("--out", default="ci-out")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    os.makedirs(args.out, exist_ok=True)
    client = Client(args.dry_run)
    summary = {"status": cmd_status, "crashes": cmd_crashes, "feedback": cmd_feedback}[args.command](client, args.bundle_id, args.out)
    write(args.out, "asc-summary.md", summary + "\n")
    print(summary)


if __name__ == "__main__":
    main()
