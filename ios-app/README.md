# Rounds for iPhone

A native iPhone app (Capacitor 9) that shows the live Rounds site, https://roundsdrinks.onrender.com, and adds what a web page cannot do inside an app:

- **Sign in with Apple** with the system sheet: Face ID, Hide My Email. The site starts the sign-in, the app's `RoundsApple` plugin (`ios/App/App/CapacitorView.swift`) shows Apple's sheet, and the server exchanges Apple's code for the app's bundle ID (`POST /auth/apple/native/start` and `/finish`, `src/server.mjs`).
- **Haptics:** the phone taps when the site shows a confirmation, warning or error.
- **Status bar, splash screen and app icon** in the Rounds look (`scripts/make-icons.mjs` draws them as the lit neon sign from the site header; the icon has "Rounds" in script across the top left).
- **Camera** for QR scanning, through the site's own scanner. The app has the camera permission text.

Inside the app the site leaves out what cannot work in an app's web view:
- **Google sign-in:** Google refuses sign-in in app web views.
- **Apple Pay and Google Pay on the web:** card payments through Square's form still work.

The site detects the app through `window.Capacitor` (`public/app.js`, `nativeApp`). A fix to the site reaches the app without a new build.

## Building without a Mac

`.github/workflows/ios.yml` builds on a GitHub-hosted Mac. GitHub runs these for free because the repository is public. It starts on every push to `main` or `main-h84f36` that touches `ios-app/` or the workflow.

1. It always compiles the app for the simulator, without signing.
2. When the repository has the Actions secrets `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_P8`, it then archives, signs and uploads to TestFlight.
   - `ASC_KEY_P8` holds the whole .p8 file of an App Store Connect API key with the App Manager role.
   - Signing is automatic: Xcode creates the certificate and profile with that key.
   - The team ID is read from the registered bundle ID.
   - The build number is `<run number>.<attempt>`.

Errors show as annotations on the commit's check run. Before the first upload, the App ID `com.roundsdrinks.app` must be registered (with Sign in with Apple), and App Store Connect needs an app record for it.

**Sign in with Apple, server side:**
- The server signs a client secret for the bundle ID with the existing Sign in with Apple key (`APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`).
- That only works if the app's App ID is grouped with the key's primary App ID: in the developer portal, under the App ID's Sign in with Apple settings, choose "Group with an existing primary App ID".
- `APPLE_BUNDLE_ID` overrides the default `com.roundsdrinks.app`.

## Local commands

```bash
cd ios-app
npm ci
npx cap sync ios                  # copies capacitor.config.json and the plugins into ios/
node scripts/make-icons.mjs       # from the repository root: app icon and splash (--preview=<dir> shows the masked icon at home-screen sizes)
```

On a Mac, `npx cap open ios` opens the project in Xcode.

## Not done yet

- Push notifications through Apple's service (APNs). This needs an APNs key and server support. The site's web push does not reach an app's web view.
- Google sign-in in the app. It would need a hand-off from Safari back to the app.
- Apple Pay in the app. It needs Square's native In-App Payments SDK.
- App Review risk: Apple can reject apps that are mostly a website (guideline 4.2). The native sign-in, haptics and camera help, but approval is not certain. TestFlight comes first.
