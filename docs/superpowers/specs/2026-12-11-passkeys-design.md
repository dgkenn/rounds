# Face ID sign-in with passkeys (2026-12-11, plan item)

A guest or staff member who already has a Rounds account adds a passkey on their phone (Face ID, Touch ID, or the
phone's screen lock). Next time they sign in with one tap and their face: no password. Passkeys are WebAuthn
credentials; the phone keeps the private key, Rounds keeps only the public key.

## Scope

- **Add:** Account → "Face ID & passkeys" → **Add Face ID**. Signed in only. Up to 10 per account; each is named after the
  device ("iPhone", "Mac", "Android phone") and can be removed.
- **Sign in:** the sign-in screen has **Sign in with Face ID** (any device with a passkey for this site). It uses a
  discoverable credential, so no email is typed. "Keep me signed in" applies as for a password.
- **Not for:** creating an account (a passkey is added to an existing account), the owner's sign-in (set in the
  server settings, not an account), or demo mode (no accounts in the demo world).
- **iPhone app:** the app shows the hosted site and already has `webcredentials:roundsdrinks.onrender.com` in its
  entitlements, and the site's apple-app-site-association lists the app. So the same passkey works in Safari and the app.

## Rules (server)

- Library: `@simplewebauthn/server`, pinned to 13.3.3, which had been out for months. WebAuthn parsing is
  security-critical, so a maintained library is used rather than our own.
- The relying party is the site's own host (`roundsdrinks.onrender.com` hosted, `localhost` locally). The expected origin
  is the site origin the server already enforces.
- User verification is required (Face ID or passcode, not just a tap). Attestation: none.
- Every challenge is random (32 bytes), stored only as a hash, lasts 5 minutes and works once. Taking it deletes it,
  even if verification then fails.
  - A sign-in challenge is bound to the browser that asked for it by an HttpOnly, SameSite=Strict cookie.
  - A registration challenge is bound to the signed-in account.
- The signature counter must go up when the authenticator keeps one. The update is compare-and-set, so two sign-ins
  racing with the same counter cannot both pass.
- Sign-in attempts count toward the same per-address lockout as passwords. An unknown passkey is one failure.
- Deleting the account deletes its passkeys. Removing a passkey takes the account's id, so nobody can remove
  another account's passkey.
- Signing in with a passkey makes the same account session as a password sign-in.

## Tests

- Unit and HTTP tests (`test/passkeys.test.mjs`) with a software authenticator (an ES256 key and a hand-built "none"
  attestation). They cover:
  - add, then sign in;
  - a challenge replayed;
  - a challenge used by another browser;
  - a wrong origin;
  - no user verification;
  - a counter that does not go up;
  - an unknown passkey;
  - removing another account's passkey;
  - account deletion;
  - the demo refusing it;
  - the owner refused.
- A browser test with Chromium's virtual authenticator: add Face ID on the Account page, sign out, sign in with Face ID.

## Not verified

A real iPhone (Safari and the app) and a real Android phone. The virtual authenticator follows the same protocol, but
Face ID itself can only be checked on a device.
