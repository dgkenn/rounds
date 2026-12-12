# Rounds for iPhone

A native iPhone app (Capacitor 9) that shows the live Rounds site, https://roundsdrinks.onrender.com, and adds what a web page cannot do inside an app:

- **Sign in with Apple** with the system sheet: Face ID, Hide My Email. The site starts the sign-in, the app's `RoundsApple` plugin (`ios/App/App/CapacitorView.swift`) shows Apple's sheet, and the server exchanges Apple's code for the app's bundle ID (`POST /auth/apple/native/start` and `/finish`, `src/server.mjs`).
- **Haptics and sounds:** a distinct buzz (and a short tone, which the guest can turn off under Account) for a scan, a missed scan, a charge, a new order for the bartender, "drinks ready" and a handoff.
- **Push notifications (APNs):** the bartender hears about a new order, the guest when the bartender has it, when it is ready and when a tab closes. The server queues each notice in the same transaction as the order change and sends it after commit (`src/apns.mjs`, `src/domain.mjs`). Tapping one opens the right screen.
- **Bright, awake pickup code:** the screen goes to full brightness while a pickup code is showing and stays awake for bartenders (`RoundsDevice` plugin in `ios/App/App/CapacitorView.swift`).
- **QR reading with Apple's Vision**, falling back to the site's own reader.
- **Rating prompt** after a guest's third handoff (iOS decides whether it shows), and a cleared app badge when the app opens.
- **Universal links:** `https://roundsdrinks.onrender.com/...` links open in the app (`/.well-known/apple-app-site-association`, served when `APPLE_TEAM_ID` is set).
- **Status bar, splash screen and app icon** in the Rounds look (`scripts/make-icons.mjs` draws them as the lit neon sign from the site header; the icon has "Rounds" in script across the top left).
- **Camera** for QR scanning, through the site's own scanner. The app has the camera permission text.

Inside the app the site leaves out what cannot work in an app's web view:
- **Google sign-in:** Google refuses sign-in in app web views.
- **Apple Pay and Google Pay on the web:** card payments through Square's form still work.

The site detects the app through `window.Capacitor` (`public/app.js`, `nativeApp`). A fix to the site reaches the app without a new build.

## Building without a Mac

`.github/workflows/ios.yml` builds on a GitHub-hosted Mac. GitHub runs these for free because the repository is public. It starts on every push to `main` or `main-h84f36` that touches `ios-app/` or the workflow.

1. It always compiles the app for the simulator, without signing.
2. On `main`, when the `testflight` environment has the secrets `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8` and `SIGNING_PASSPHRASE`, it then archives, signs and uploads to TestFlight.
   - `ASC_KEY_P8` holds the .p8 file of an App Store Connect **Team** API key with the App Manager role. It is accepted with or without its BEGIN and END lines.
   - `SIGNING_PASSPHRASE` is a long random string (24 characters or more; 32+ is better).
   - Signing needs no Mac and no registered iPhone. The first run makes one private key and stores it, encrypted with `SIGNING_PASSPHRASE`, on the `signing` branch (`scripts/signing_key.py`). Every run uses it for one Apple Distribution certificate and gets an App Store profile from the API (codemagic-cli-tools). The repository is public, so that branch is too: it never holds the key unencrypted.
   - If the passphrase is lost, revoke the CI's Apple Distribution certificate (developer.apple.com, Certificates), delete the `signing` branch and run again.
   - The team ID is read from the registered bundle ID.
   - The build number is `<run number>.<attempt>`.

Errors show as annotations on the commit's check run. Before the first upload, the App ID `com.roundsdrinks.app` must be registered (with Sign in with Apple), and App Store Connect needs an app record for it.

**Sign in with Apple, server side:**
- The server signs a client secret for the bundle ID with the existing Sign in with Apple key (`APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`).
- That only works if the app's App ID is grouped with the key's primary App ID: in the developer portal, under the App ID's Sign in with Apple settings, choose "Group with an existing primary App ID".
- `APPLE_BUNDLE_ID` overrides the default `com.roundsdrinks.app`.

**Push notifications and universal links (one-time setup by the account owner):**
- The App ID needs Push Notifications and Associated Domains. The TestFlight job turns both on (`scripts/asc.mjs capabilities`) when the API key may; otherwise tick them under Identifiers in the developer portal.
- Create an APNs key (developer portal → Keys → Apple Push Notifications service). On Render set `APNS_KEY_ID` and `APNS_PRIVATE_KEY` (the whole `.p8`). `APPLE_TEAM_ID` is shared with Sign in with Apple. The server logs `APP NOTIFICATIONS: on` when they are valid and names any setting that is wrong, never its value.
- The server sends to Apple's production service, which is what TestFlight and App Store builds use. Builds run straight from Xcode use the development service and get no pushes.
- Demo mode never sends notifications.

## Local commands

```bash
cd ios-app
npm ci
npx cap sync ios                  # copies capacitor.config.json and the plugins into ios/
node scripts/make-icons.mjs       # from the repository root: app icon and splash (--preview=<dir> shows the masked icon at home-screen sizes)
```

On a Mac, `npx cap open ios` opens the project in Xcode.

## Not done yet

- Push notifications have not been delivered to a real iPhone yet: that needs the APNs key above and a TestFlight build.
- A Live Activity on the lock screen for an order, Tap to Pay on iPhone, a Wallet pass and Face ID re-checks are designed for later (`docs/superpowers/specs/2026-12-10-iphone-native-features-design.md`).
- Google sign-in in the app. It would need a hand-off from Safari back to the app.
- Apple Pay in the app. It needs Square's native In-App Payments SDK.
- App Review risk: Apple can reject apps that are mostly a website (guideline 4.2). The native sign-in, push notifications, haptics, Vision scanning and universal links help, but approval is not certain. TestFlight comes first.

## App Store listing

`store/` holds the App Store page: `listing.json`, `description.txt`, `review-notes.txt` and the 6.9" screenshots. A push to `main` that changes them runs `.github/workflows/app-store-listing.yml`, which saves them to App Store Connect as a draft (`node scripts/asc.mjs listing com.roundsdrinks.app`). It never submits for review. What is left for the account owner, and what must be true before submitting, is in `../docs/APP_STORE_LISTING.md`.
