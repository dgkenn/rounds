# One-time setup

Order matters: each step unblocks the next. Steps marked **(Claude)** you do yourself, in the session or in Claude in Chrome (see `references/credentials.md`). Steps marked **(user)** need the person: give them only the step they're on, tap by tap, and check the result before moving on.

Contents: 1 Prerequisites · 2 Repo and Claude GitHub access · 3 Cloud environment · 4 Bootstrap · 5 App Store Connect API key · 6 GitHub secrets · 7 Provision · 8 App record · 9 First TestFlight build · 10 Optional extras

## 1. Prerequisites (user)
- Paid Apple Developer Program membership ($99/yr). A free account can't sign cloud builds or use TestFlight.
- A GitHub account. The Free plan works; macOS minutes are the limit (see build-loop.md).
- The Claude app with Claude Code (the **Code** tab). Cloud sessions are on Pro, Max, Team and Enterprise plans.
- An iPhone with the **TestFlight** app; for the watch app, an Apple Watch paired to it.

## 2. Repo and Claude's GitHub access (user, then Claude)
1. Create an empty **private** repo (GitHub app or github.com → New repository).
2. In the Claude app's Code tab, start a session on that repo. If Claude can read but not push (`403`), the Claude GitHub App isn't installed on the repo: open claude.ai/code in a browser and connect or reinstall GitHub for that repository.

## 3. Cloud environment (user, optional but recommended)
At claude.ai/code → environment settings (gear on the environment):
- **Network access**: the default *Limited* with "Allow package managers" is enough. GitHub, Docker Hub and package registries are allowed.
- **Setup script**: this pre-pulls the Swift image so `tools/ci.sh core-test` is fast. The environment caches the result.
  ```bash
  #!/bin/bash
  if ! docker info >/dev/null 2>&1; then (dockerd >/var/log/dockerd.log 2>&1 &); for i in $(seq 1 30); do docker info >/dev/null 2>&1 && break; sleep 1; done; fi
  docker pull swift:6.2 || true
  ```
- **Never** put Apple keys in environment variables. Anyone using the environment can read them, and the session doesn't need them.

## 4. Bootstrap the repo (Claude)
Ask the user for three things (one message):
- **App name** (display name).
- **Bundle ID**: reverse-DNS that they own, e.g. `com.lastname.appname`. It can't be changed after the App Store record exists.
- **Team ID**: developer.apple.com → Account → Membership details → Team ID (10 characters). If they don't have it handy, bootstrap without `--team` and add `DEVELOPMENT_TEAM` to `project.yml` later.

Then:
```bash
bash <skill-dir>/scripts/bootstrap.sh --name "Pulse" --bundle-id com.example.pulse --team ABCDE12345   # add --no-watch / --no-healthkit if needed
tools/ci.sh lint
git add -A && git commit -m "Bootstrap iOS project (no-Mac workflow)" && git push -u origin HEAD
tools/ci.sh wait && tools/ci.sh report
```
The first macOS run takes longer (Homebrew and package resolution). If the build fails, it's usually a template mismatch with the current Xcode, so fix it with the normal loop. Don't continue to step 5 until `ios-ci` is green.

If the push is rejected for `.github/workflows/*` ("without workflow(s) scope"), see the error catalog's Session and GitHub section.

## 5. App Store Connect API key (Claude in Chrome; user signs in)
Follow the App Store Connect playbook in `references/credentials.md`. You drive Chrome. The user signs in to Apple with 2FA and does the Account Holder's one-time **Request Access** if the page shows it. The key must have the **Admin** role, because CI creates certificates and profiles and lower roles fail with permission errors. Apple allows the `.p8` to be downloaded only once.

## 6. GitHub secrets (Claude)
Put these four in place, using the `gh secret set` pipes from a local session or the repo's **Settings → Secrets and variables → Actions** page in Chrome (credentials.md has both):

| Name | Value |
|---|---|
| `ASC_KEY_ID` | Key ID from step 5 |
| `ASC_ISSUER_ID` | Issuer ID from step 5 |
| `ASC_PRIVATE_KEY` | full text of the `.p8`, including the `-----BEGIN PRIVATE KEY-----` and `-----END PRIVATE KEY-----` lines |
| `SIGNING_PASSPHRASE` | a generated random string (≥ 12 characters, e.g. `openssl rand -base64 32`). It encrypts the certificate key. If it's ever lost: delete the `signing` branch, revoke the CI's Apple Distribution certificate and run provision again. |

Verify by name (`gh api repos/{owner}/{repo}/actions/secrets --jq '.secrets[].name'`), and record the identifiers and where each secret lives in `CLAUDE.md`. Never write values there.

## 7. Provision Apple resources (Claude)
```bash
tools/ci.sh asc provision && tools/ci.sh wait && tools/ci.sh report asc/provision
```
This registers the bundle IDs (app, plus `.watchkitapp`), enables HealthKit on both, and stores an encrypted RSA key on the `signing` branch for the Apple Distribution certificate. It's idempotent, so re-run it after adding a capability to `CAPABILITIES` in `.github/workflows/asc.yml` (names like `HealthKit`, `App Groups`, `Push Notifications`; see the codemagic `--capability` list).

## 8. App Store Connect app record (Claude in Chrome; user confirms the public name)
appstoreconnect.apple.com → **Apps → + → New App** → Platform iOS, Name (must be unique on the App Store; can differ from the display name), Primary language, **Bundle ID** (pick the one provision registered), SKU (anything, e.g. the bundle ID). The API can't create this record; it has to be done in the browser.

## 9. First TestFlight build (Claude, then user)
```bash
tools/ci.sh testflight
tools/ci.sh wait 1700          # run in the background; 10–20 min
tools/ci.sh report testflight  # check "IPA inspection": entitlements include HealthKit, Watch/ folder present
tools/ci.sh asc status         # after 5–30 min: processing VALID
```
Then, once (Claude in Chrome, or the user): App Store Connect → the app → **TestFlight → Internal Testing → +** (new group) → add the user (their Apple ID email; they must be a user on the team, which the Account Holder is) → enable **automatic distribution**. Then the user, on the iPhone: open the TestFlight invite or app → **Install**.
Watch app: it installs automatically if the Watch app → General → **Automatic App Install** is on. Otherwise: Watch app on the iPhone → scroll to **Available Apps** → Install.

TestFlight builds expire after 90 days. Internal testers don't need Beta App Review; external testers do.

## 10. Optional extras
- **Sentry** (crash and error reporting with breadcrumbs): add `sentry-cocoa` as a package in `project.yml`, initialize it in the app's `init`, and put the DSN in Info.plist. Claude can then read issues through the Sentry connector in the Claude app. Useful once real users exist; TestFlight crash feedback plus DiagnosticsLog is usually enough before that.
- **More capabilities**: add the entitlement in `project.yml`, add the capability to `CAPABILITIES`, run `asc provision`, then ship. The TestFlight lane regenerates profiles.
