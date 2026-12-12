---
name: ios-release
description: Build, sign and ship the Rounds iPhone app (Capacitor 9 shell in ios-app/) to TestFlight and the App Store without a Mac, using the GitHub-hosted macOS runner in .github/workflows/ios.yml and an App Store Connect API key. Use for any change under ios-app/, native plugins (Sign in with Apple, haptics), app icons and splash, Info.plist or entitlements, build-number or version bumps, a TestFlight or App Store release, reading why the iPhone build failed, or setting up the same no-Mac pipeline in another Capacitor project.
---

# Shipping the iPhone app without a Mac

AGENTS.md and the rounds-dev skill still apply: the app is a shell around the hosted site, so money, auth and venue rules live on the server and are tested there. This skill covers only the native part and the release pipeline.

## 0. How the pieces fit

| Piece | Where | Notes |
| --- | --- | --- |
| Shell config | `ios-app/capacitor.config.json` | `server.url` loads the live site; `appendUserAgent` "RoundsApp-iOS"; `errorPath` shows `www/index.html` when offline |
| Xcode project | `ios-app/ios/App/` | Swift Package Manager (no CocoaPods). Shared scheme `App`. iPhone only, portrait, dark |
| Native code | `ios-app/ios/App/App/CapacitorView.swift` | `RoundsBridgeViewController.capacitorDidLoad` registers local plugins with `bridge?.registerPluginInstance` |
| Web side of native calls | `public/app.js` | `nativeApp`, `native(plugin, method, args)` → `window.Capacitor.nativePromise`. The app hides Google sign-in and Google Pay; Apple Pay goes through the app's `RoundsPay` plugin (`checkNativeApplePay`, `nativeApplePaySource`) |
| Native Sign in with Apple | `src/oauth.mjs` `finishNative`, `src/server.mjs` `/auth/apple/native/start` and `/finish` | client_id and token `aud` are the bundle ID (`APPLE_BUNDLE_ID`, default `com.roundsdrinks.app`); nonce and binder cookie checked |
| Icons and splash | `ios-app/scripts/make-icons.mjs` | Draws the header's lit sign (styles copied from `public/styles.css` `.logo-*`): "Rounds" script top left on the icon, the whole sign on the splash. Icon must have no alpha; the splash sign stays inside the middle 46% because the launch screen crops the square to the phone |
| App Store Connect checks | `ios-app/scripts/asc.mjs` | `team <bundleId>` prints the Team ID; `app <bundleId>` checks the app record. Errors become `::error` annotations |
| Cloud Mac build | `.github/workflows/ios.yml` | `macos-26`. Job `build` always compiles for the simulator unsigned and never sees a secret; job `testflight` (main only, GitHub Environment `testflight`) archives, signs automatically and uploads when the secrets are there |
| App Store listing | `ios-app/store/`, `ios-app/scripts/store-listing.mjs`, `asc.mjs listing`, `.github/workflows/app-store-listing.yml` | Text, age rating answers, reviewer notes and screenshots, sent as a draft for `main`. Never submits; the name, App Privacy, review contact, price, build and Submit stay with the user. Screenshots: `ios-app/scripts/store-shots.mjs`. Checklist: `docs/APP_STORE_LISTING.md` |
| Store pages | `public/privacy.html`, `public/support.html` | Required by App Review; `{{SUPPORT_CONTACT}}` filled from `ROUNDS_SUPPORT_EMAIL` |

Signing (since 2026-12-11) uses a stored Apple Distribution certificate. Xcode automatic signing needed a registered device, which the team does not have.
- The certificate's private key is generated once by `ios-app/scripts/signing_key.py`, encrypted with the `SIGNING_PASSPHRASE` secret (at least 24 characters; the repo is public), and kept on the `signing` branch as `cert-key.enc`.
- codemagic-cli-tools (`app-store-connect fetch-signing-files --create`) makes or reuses the certificate and the App Store profile through the App Store Connect API key, then `xcode-project build-ipa` and `app-store-connect publish`.
- Build number = `run_number.run_attempt`.

## 1. Keys and secrets (hard rules)

- The App Store Connect key lives only in GitHub Actions secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`. The user adds them; you never see, print, commit or upload a .p8.
- The Sign in with Apple key (`APPLE_PRIVATE_KEY` on Render) is a different key. Never print it or the Services ID.
- `SIGNING_PASSPHRASE` (GitHub secret, at least 24 characters) opens the encrypted distribution key on the `signing` branch. The user sets it; changing it after the branch exists makes the stored key unreadable, so then delete the branch and revoke that certificate together (ask first).
- The APNs key (`APNS_KEY_ID`, `APNS_PRIVATE_KEY` on Render) is a third key. The user sets it on Render; never print or set it yourself.
- In the workflow: key written with `umask 077` under `$RUNNER_TEMP/keys`, removed in an `always()` step; `npm ci --ignore-scripts` so no npm code runs beside the key; secrets reach steps through `env:`, never on a command line or in `echo`.
- Live payments stay off. The app points at the labelled simulation unless the user changes `server.url` and the server's own gates.

## 2. Change the app

1. Web-side behaviour (screens, flows, what the app hides): edit `public/`, test with `test/browser/ios-app.spec.mjs`, which fakes `window.Capacitor` with `addInitScript` and logs native calls in `sessionStorage`. Deploy the site as usual; the app picks it up with no new build.
2. Server routes for the app: test first in `node:test` (see the native Apple tests in `test/accounts.test.mjs`), including refusals (wrong audience, wrong nonce, unbound state, web state replayed).
3. Native Swift, plist, entitlements, Capacitor plugins or `capacitor.config.json`: this needs a new binary. Keep plugin methods small and resolve or reject every call exactly once. A second call while one is in flight is refused ("busy").
   - Adding a Capacitor plugin: `cd ios-app && npm install @capacitor/<name>@<major matching core>`, then `npx cap sync ios` and commit `package-lock.json` and the SPM changes in `ios/App/CapApp-SPM/Package.swift`.
   - New permission (camera, location, ...): add its usage string to `Info.plist`, or the upload is rejected.
   - New capability: add it to `App.entitlements` and enable it on the App ID. `scripts/asc.mjs capabilities` turns on Push Notifications and Associated Domains from CI; add any other type there too, or the user ticks it in the developer portal. Automatic signing then regenerates the profile.
   - The app's own plugins: `RoundsApple` (Sign in with Apple) and `RoundsDevice` (brightness, keepAwake, requestReview, detectQR, clearBadge), both registered in `RoundsBridgeViewController.capacitorDidLoad`. The site's side is `test/browser/ios-native.spec.mjs`.
   - `RoundsPay` (Apple Pay: `status`, `pay`) is a local Capacitor plugin package in `ios-app/plugins/rounds-pay`, installed as `"rounds-pay": "file:plugins/rounds-pay"`, so `npx cap sync ios` lists it in `CapApp-SPM` and registers it from `packageClassList`. It depends on Square's In-App Payments SDK (SPM, pinned). That SDK needs iOS 17.1 and its `setup` run-script (the last build phase in `project.pbxproj`). The site's side is the "with Square" test in `test/browser/ios-app.spec.mjs`.
   - Apple Pay setup: `node scripts/asc.mjs applepay <bundle id> <merchant id> [csr]` turns on the capability, creates the merchant ID and, given Square's CSR, makes the payment processing certificate. The entitlement and Info.plist merchant are added in CI only when the profile carries the merchant ID; linking the App ID to the merchant ID is a portal-only step for the user.
4. Icons: `node ios-app/scripts/make-icons.mjs --preview=$SCRATCH/icon`, then Read `icon-preview.png` (masked, 512/180/120/60 px) and the 1024 icon. A CSS glow inside a scaled SVG group is scaled too: divide its size by the scale (the script's `mugK`). Takes about a minute (big blurs).
5. You cannot run Xcode here. The simulator compile in CI is the check for Swift. Read Swift diffs carefully (optionals, main-thread UI, `@objc` names that JS calls).

## 3. Build and release

```bash
git push -u origin <branch>                     # the workflow runs on pushes touching ios-app/** or the workflow
bash .claude/skills/ios-release/scripts/ios-build-status.sh HEAD 1800   # wait up to 30 min; prints result and annotations
```

Exit codes: 0 success, 1 failed, 2 still running, 3 no build for that commit (the push didn't touch `ios-app/`; ask the user to press "Run workflow" in the Actions tab, since dispatch is blocked from here). A macOS runner can queue for many minutes.

- Without secrets a green run only means it compiles.
- With secrets, a green run ends with the notice "Build N uploaded". Apple then processes it for 10–30 minutes. After that it appears in TestFlight for internal testers, with no review.
- Marketing version is `MARKETING_VERSION` in `project.pbxproj` (Xcode's "Version"). Raise it for each App Store release; build numbers rise on their own.
- External TestFlight testers and App Store release need Apple's review. The user submits those in App Store Connect. They need screenshots (6.9" iPhone), the privacy and support URLs (`https://roundsdrinks.onrender.com/privacy`, `/support`), age rating 17+ (alcohol), a demo login for the reviewer, and an export-compliance answer (`ITSAppUsesNonExemptEncryption` is already false).

## 3b. The general no-Mac skill

`.claude/skills/ios-without-mac/` (the user added it on 2026-12-11) is the general playbook for native SwiftUI and watchOS apps built with XcodeGen. Rounds' iPhone app is a Capacitor shell, so **do not run its `scripts/bootstrap.sh` here**: it scaffolds a separate SwiftUI project. What carries over to Rounds:
- `references/error-catalog.md`: Swift, signing, provisioning and upload errors and their fixes.
- `references/debugging.md`: how to debug on a device through TestFlight, by symptom.
- The report-to-a-branch pattern (`publish-report.sh`, `ci-reports`). Build logs come back through git when Actions log downloads are blocked.
- The App Store Connect lane (`asc.py`): build processing status, TestFlight crash logs and tester feedback.

Adopt one of these only when it answers a real question, and keep this skill's key rules (section 1).

## 3c. Errors and Diagnostics from testers' phones

The app's web half reports its own errors, because without a Mac there is no Safari inspector (the general pattern is in the ios-without-mac skill's `references/debugging.md`, section 9).

| Piece | Where |
| --- | --- |
| Catching, scrubbing, the 20-error buffer, batching (≤10 a minute, keepalive, flush on pagehide) | `public/app.js`: `reportError`, `sendErrors`, `scrubText`; hooks in `request()` and the native catches |
| Diagnostics screen | `public/app.js` `openDiagnostics`: Account → On this phone → Diagnostics, or press and hold the version in the footer (`#app-version`) |
| Endpoint | `POST /api/client-errors` in `src/server.mjs`, with a copy in `demo/browser-api.mjs`. Checking and scrubbing in `src/client-errors.mjs`. Tests: `test/client-errors.test.mjs`, `test/browser/client-errors.spec.mjs` |
| Log line | `CLIENT ERROR {"world":"real\|demo\|local","role":…,"venueId":…,"install":…,"version":…,"build":…,"cache":…,"platform":…,"kind":…,"message":…,"where":…}` on stdout, which Render keeps as the service log |

| Stored copy | `data/diagnostics.sqlite` (`src/diagnostics-store.mjs`, 30 days), read with `GET /api/ops/errors` and the `ROUNDS_OPS_TOKEN` bearer |
| Server errors | every 500 has a `requestId` in its body, a `SERVER ERROR {json}` line and a stored row; the app's report of that call carries the same id |
| Self-checks and visits | 15 s after load: styles, fonts, neon filters, logo beer full, workspace loaded, cache matches `sw.js` (kind `check`); a `visit` per version every 6 h with the device |
| WebKit lane | `.github/workflows/browser-check.yml` + `scripts/browser-check.mjs`: iPhone and desktop Safari engines, results on the `ci-reports` branch |

**Reading them: run `node scripts/diagnose.mjs` first.** It prints health and the deployed commit, Render deploys, the stored reports grouped (counts, phones, versions, devices), the devices in use, Render's log search and the latest WebKit check. Narrow with `--install`, `--ref` (the code the user read out), `--request`, `--kind`, `--since 2h`, `--world demo`. Keys come from the environment's saved Render secret and the service settings; never print them.

**When a bar reports a problem, check in this order:**
1. Run `node scripts/diagnose.mjs --since 24h`. Most faults are already there with the device and version. Only if not, ask for Account → Diagnostics → Copy (or Send to support and the reference code, then `--ref CODE`).
2. Is it the build you shipped (App N (build)), and is the web cache the current `CACHE` in `public/sw.js`? An old cache: they close and reopen the app. An old build: update in TestFlight.
3. Is the server reachable and in the expected mode (the Diagnostics "Server" line, `/api/health`)?
4. Permissions: notifications denied or not registered (`registrationError` "no valid aps-environment" means the entitlement or profile lacks Push), camera denied.
5. The same install's reports (`--install`), then the server's own errors in the same window; a request id links the two (`--request`).
6. Reproduce locally with a browser test that fakes `window.Capacitor` (`test/browser/ios-native.spec.mjs`), fix, deploy the site. A web-side fix needs no new app build.

Not covered: native crashes and TestFlight tester feedback need an App Store Connect fetch job (not built yet).

## 4. When the build fails

Logs can't be read from this session. Annotations can. The workflow posts up to 9 error lines per stage (compile / archive / export). Match the stage first, then the message: [reference/troubleshooting.md](reference/troubleshooting.md).

If the annotations aren't enough, add a narrower `grep` to the "Report errors on the commit" step. Never dump whole logs into annotations, since they can contain paths and team details. Or ask the user to paste the failing step's log from the Actions page.

## 5. Same setup in a new Capacitor project (no Mac)

1. `npm i @capacitor/core @capacitor/ios @capacitor/cli` (same major), `npx cap init <name> <bundle.id>`, `npx cap add ios`. SPM is the default from Capacitor 8.
2. Share the scheme: commit `ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme`. Without it `xcodebuild -scheme App` fails on a clean runner.
3. Copy `.github/workflows/ios.yml` and `ios-app/scripts/asc.mjs`; change `BUNDLE_ID`, `PROJECT`, paths.
4. The repo being public makes the macOS minutes free. A private repo uses paid macOS minutes (10× multiplier). There, consider Codemagic's free tier instead.
5. The user, in a browser: register the App ID with its capabilities; create the App Store Connect app record; create a Team API key with App Manager access; add the three secrets. Put the secrets in the GitHub Environment `testflight` (Settings, Environments) with required reviewers and deployment branches limited to `main`, so a workflow edited on another branch cannot read the key.

## 6. Record

Note native changes, what was verified (CI compile, TestFlight upload, on-device check by the user) and what wasn't, in `docs/PROJECT_STATUS.md` under the iPhone app section. Things only a real device proves: Sign in with Apple's id_token nonce for native codes, camera QR scanning, haptics, safe-area layout, and offline fallback.
