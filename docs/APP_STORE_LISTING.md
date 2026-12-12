# App Store listing

The listing lives in `ios-app/store/` and is sent to App Store Connect as a **draft** whenever it changes on `main`
(`.github/workflows/app-store-listing.yml`, command `node ios-app/scripts/asc.mjs listing`). Nothing is ever submitted
for review from here: the account owner reviews the draft and presses Submit.

| File | What it fills in |
| --- | --- |
| `listing.json` | Version, copyright, subtitle, promotional text, keywords, support / marketing / privacy addresses, categories (Food & Drink, Lifestyle), age rating answers, which folder holds which screenshots |
| `description.txt` | The description |
| `review-notes.txt` | Notes for Apple's reviewer |
| `screenshots/iphone-6.9/*.png` | The 6.9" iPhone screenshots (1320 × 2868), in file-name order |

`test/app-store-listing.test.mjs` checks Apple's limits (lengths, picture sizes, no alpha channel), that the public text
never says demo, test or beta, that the reviewer notes hold no password, email or phone number, and that the version
matches the app's. The command edits only a version Apple has not been sent. A version in review or on sale is left alone.

## Before submitting: must be true first

The App Store takes finished apps only (guideline 2.2). While the server is a labelled simulation, use TestFlight.

1. **Live payments are on** at a real bar (Square production, set by the owner), and the description is true of that
   build: "You're charged only once a bartender takes your order."
2. **Retake the screenshots.** Today's pictures come from the local simulation (`node ios-app/scripts/store-shots.mjs`),
   so they show the "Simulation" label, the Customer / Bartender / Manager switch and a demo payment option. Replace them
   with pictures of the live app at a test bar, 1320 × 2868, no alpha channel, same file names.
3. **Demo mode stays on** (`ROUNDS_DEMO=on`), because the reviewer notes send Apple's reviewer there. Apple may still ask
   for a test account (guideline 2.1). If so, make one at a test bar and enter its sign-in in App Store Connect under
   App Review Information. Never put it in this repository.
4. **A support address is set** (`ROUNDS_SUPPORT_EMAIL` on the server), so `/support` shows a way to reach you.
5. **The server is on an always-on plan.** A sleeping free instance can take a minute to wake, and a reviewer who sees a
   blank screen rejects the app.

## Only the account owner can do these (App Store Connect, in a browser)

- **Name.** The script leaves the name chosen when the app record was made. "Rounds" alone may be taken; a longer
  choice that fits in 30 characters: "Rounds: Skip the Bar Line". To have the script set it, add `"name"` to `listing.json`.
- **App Privacy.** Apple's API has no way to fill this in. Answers that match `/privacy`:
  - Contact info: name and email address. App functionality; linked to the user.
  - Identifiers: user ID. App functionality; linked to the user.
  - Purchases: purchase history (orders). App functionality; linked to the user.
  - Diagnostics: performance data and other diagnostic data (the app’s error and launch reports, kept 30 days). App functionality;
    not linked to the user. They carry a random install ID, with names, emails and typed text removed.
  - Financial info: none. Card details go to Square's own form; Rounds never receives card numbers.
  - Tracking: none.
- **Age rating.** The script answers "frequent or intense" for alcohol references and "none" for the rest. Check the
  result on the App Information page, and answer any newer question the run reported as unanswered.
- **Review contact.** Your name, phone and email under App Review Information.
- **Price and availability.** Free; choose the countries (the United States to start).
- **Content rights, export compliance.** The app has no third-party content. `ITSAppUsesNonExemptEncryption` is already
  `false` in Info.plist, so the encryption question is answered.
- **Choose the build** from TestFlight, then **Add for Review** and **Submit**.

## Changing the listing

Edit the files, run `npm test`, and push to `main`. The run's notices on the commit say what was saved; errors name the
part Apple refused, in Apple's words. To take new screenshots:

```bash
PW_CHROMIUM=/opt/pw-browsers/chromium node ios-app/scripts/store-shots.mjs
```

Screenshots are replaced in App Store Connect only when a picture's contents change.
