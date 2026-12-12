# Project status

**Disposition:** the local rehearsal milestone is functionally complete as a **simulation**. Production, live payments, a real POS and external hosting remain blocked (see [RELEASE_GATES.md](RELEASE_GATES.md)).

## Bartender ease pass: ten changes to the screens bartenders already use (2026-12-12, user: "Do all")

The user asked for ease of use on the current bartender UI, not new jobs for the app. All of it is `public/app.js`, `public/styles.css` and the service worker cache (`rounds-shell-v60`). No server code, route, payment or order state changed: a hand-off is the same `serve` call, a made drink the same `prepare` call.

- **Built:**
  1. **Shift mode.** On a phone the logo row and the Simulation pill step aside while the board is up; a signed-in bartender loses the role tabs too. "Menu" brings the header back. The first drink starts about 80 px higher. Wide screens keep their header.
  2. **One home screen.** A strip above the lane bar in Making, Tabs and History: how many are waiting, who is next (the list's own order), and Claim, which is the same ID check and charge as in New. A bar that claims by scanning gets Scan there.
  3. **Tap the drink.** A tap on a By drink tile marks one made, oldest first; taps made while one is being saved queue up. The strip under the drink ("All 3", or "For Okafor" when there is one) opens the batch sheet. Every "made" shows Undo on the message for five seconds.
  4. **The scan is the hand-off.** A ready round read from the guest's own QR fills the screen in the round's colour with the count, the name and the drinks, and marks itself handed off after 2.2 seconds. "Wrong guest" stops it; "Done" sends it at once. Nothing is sent until then, so closing the screen any other way leaves the round ready.
  5. **Readable from arm's length.** Bigger counts and names on tiles and rows, the option (no ice, double) in a gold pill, and the menu's glass icon on every tile and row.
  6. **Nothing moves under the thumb.** A tile holds its slot until its last drink is made, then fades where it stood. Background refreshes wait for a finger to lift (1.2 s at most) and for typing to pause (0.7 s; 5 s at most in all).
  7. **A signal for eyes that are up.** A new round pulses the screen edge once in its colour. A scan that is not this bartender's to hand over turns the screen red with the reason.
  8. **One calm clock.** One line for the board ("On pace · oldest 1:40", "Getting busy" from 3 min, "Behind" from 6 min). A tile shows a time and takes colour only from 3 minutes.
  9. **Number pad beside the search box.** "123" opens the scanner's number pad directly, with no camera asked for.
  10. **Good endings.** The hand-off screen ends on a tick and the name and slides away. An empty board says "All caught up" with tonight's rounds handed off and the fastest one. Counts, not money.
- **Already there before this pass (not rebuilt):** the whole row as the tap target in By customer; the option pill on tiles; the number pad inside the scanner; the tablet layout with New beside Making (from 900 px); sounds and buzzes for a new round, a made drink and a hand-off.
- **Rule changes (deliberate, by the user's "Do all" on 2026-12-12):**
  - **Undo.** On 2026-12-11 the user moved every undo to History, behind a question. Undo is now also on the "made" message for five seconds, with no question. History keeps its undo and its question. Tests changed to match: `bar-batch.spec` expected no Undo button outside History.
  - **Hand-off without a tap.** A scanned ready round is handed off when the count ends, where it used to need "Right guest · Hand off". The count ending is recorded as the bartender's word (`eligible`), as the tap was. A round found by typing, the keypad or the Hand off button still asks first. Undo in History is unchanged.
  - **Tile tap.** A tap on a tile used to open the batch sheet; it now marks one made. `bar-batch.spec` opens the sheet from the strip.
  - **Tile order.** Tiles were sorted oldest drink first on every redraw; they now keep the order they arrived in. The longest wait is still easy to find: it is the pace line, and a late tile is coloured.
  - **Copy.** "Queue is clear" reads "All caught up" when nothing is waiting (`service-exceptions.spec`).
- **Found and fixed on the way:**
  - **A redraw during typing corrupted an email field.** A background refresh replaced the field between "select all" and the typing, and an email field's selection cannot be read back, so the new address was appended to the old one. This is why `accounts.spec` "added by the owner by email" failed in three of five runs. Fixed by item 6; the test now does it on purpose.
  - **The logo sat 2 px under the iPhone status bar when the page was scrolled** (look pass, the shrinking header). `iphone-safe-area.spec` caught it once the scroll class was applied in time.
  - **`bar-switching.spec` helper race.** The wait for the new bar's screen was satisfied by the old one. The helper now answers the rounds-or-tab choice whenever it shows.
  - **Two more tests failed by the clock, fixed in their setup (no assertion changed).** Tabs are refused for four hours after last call (2 AM by default). `test/browser/tab-remove.spec.mjs` and `test/venues.test.mjs` "layer 5" open a tab at the real time without moving last call, so both failed between 2 and 6 AM bar time (seen 2026-12-12 from 07:00 UTC). They now put last call twelve hours away, as the other tab tests already did. No `src/` file changed.
- **App Store screenshots retaken** in the new look (`ios-app/store/screenshots/iphone-6.9`, five pictures, checked by eye; `test/app-store-listing.test.mjs` 5 of 5). The bartender picture now shows shift mode. They are bigger files (about 9 MB in all) because of the background grain. Pushing them to `main` sends them to the App Store draft, as before; nothing is submitted.
- **New tests:** `test/browser/bar-ease.spec.mjs` (8) and additions to `accounts.spec` (shift mode for a signed-in bartender; typing through a refresh).
- **Mutation checks (2026-12-12), each guard broken on purpose, a red test seen, then restored. 18 of 18 caught:**
  - the scan hands off at once with no count; "Wrong guest" does not stop the count; a typed or keypad look-up hands off without asking (missed on the first try: `bar-ease.spec` only covered the scan, so a keypad check was added, then caught);
  - a tile tap makes the newest drink, not the oldest; a quick second tap is dropped; tiles re-sort by age; Undo on the message does nothing;
  - a background redraw does not wait for the finger, or for typing;
  - shift mode off; a signed-in bartender keeps the role tabs on shift;
  - the strip offers the newest guest; the strip also shows in New; the number pad asks for the camera;
  - no edge pulse for a new round; no red screen for a wrong scan; the pace line never turns slow; the empty board has no count.
- **Runs on 2026-12-12 for this change:** `npm test` 491 tests (490 pass, 1 skipped). Full browser suite 142 tests: first run 141 passed and `tab-remove.spec` failed by the clock (above); after the setup fix, 142 of 142 in one run. `bar-ease.spec` alone three times over: 24 of 24. The unit suite was also run with the test process's clock moved ahead by 2, 4, 6, 8, 14, 16, 18, 20 and 22 hours: 490 pass, 1 skipped at each. At +10 and +12 hours one `crash.test` case failed, and that is the sweep's own doing: that test starts its server with a clean environment, so the server kept the real time while the test set last call by the moved one. It passes at the real time. The browser suite was not swept by hour; it ran green at 07:15 UTC, inside the after-last-call hours.
- **Live (2026-12-12, 07:24 UTC):** commit `d083721` on `main`; Render serves it (front-end files match, cache `rounds-shell-v60`, health says simulation with live payments off). GitHub on `main`: Tests, Browser check (with the iPhone-engine lane) and App Store listing all passed. **No new TestFlight build was made, and none was needed:** the app loads the live site, and no native file changed since build 33.1 (uploaded 2026-12-12, 04:40 UTC). The installed app shows these screens the next time it is opened.
- **One unexplained failure on GitHub (open):** the Tests run for `d083721` on `main-h84f36` failed once in `a11y.spec` "manager Tonight page": the Manager tab did not appear within 30 seconds on a freshly loaded page, and the test took 78 seconds in all, so its server or the runner stalled. The same commit's run on `main` passed, a re-run of the failed job passed, and here the test passed 10 of 10 alone and 32 of 32 with its three neighbours in order. The start-up code it waits on was not changed in this pass. Not reproduced, so not explained; if it shows again, add the page's screenshot to the job's uploads first.
- **Not verified:** a real phone and a real bar. That matters most for the 2.2-second count (is it long enough to stop a wrong hand-off, short enough not to wait on), the edge pulse in a bright room, and tapping tiles with wet hands. The hand-off screen has no automated contrast check (the count ends before the checker can run); it uses the order colours' own ink pairs, which are checked on the guest's ticket. The claim list still re-sorts when the manager's ranking changes, so a row can move there; the claim sheet names the guest before anything is charged.

## Look pass: ten aesthetic choices, and the QR ticket recomposed (2026-12-12, user: "Do all", then "make the customer QR code screen more aesthetic")

The ten choices and their rules are in [AESTHETICS_STRATEGY.md](AESTHETICS_STRATEGY.md) under "Look pass". Nothing about money, orders or sign-in changed; this is `public/styles.css`, markup in `public/app.js`, and the service worker cache (`rounds-shell-v59`).

- **Built:**
  1. filled surfaces with a soft edge and shadow in place of outlines (fields keep a 3:1 outline);
  2. a background layer with a gradient, vignette, grain and the sign's wash;
  3. colour roles: cyan for the forward tap, gold for money and tips, pink for the brand and counts, white for selected;
  4. bolder type, with prices and step titles in the headline face;
  5. one button family and one radius scale;
  6. the pickup ticket as an object (notches, tear line, grain);
  7. a neon glass on every menu row;
  8. a frosted header that steps back on scroll, and no role tabs for a guest;
  9. motion: the drink's flight, the count's tick, sheets that rise, a progress step that draws in, "Ready" that flickers on;
  10. the bar's face: a drawn back-bar shelf in the bar's own hue and its initial on a coaster.
- **The QR ticket** is composed like a pass. Top half, centred: the bar and the number of drinks, "Show this at the bar", the code on a white card (276 px on a phone, tap to enlarge), then the number and the last name. Below the tear line: progress, the status as a headline, "Card held, not charged", and the spoken fallback as small print. The ticket throws a glow of its own colour onto the page. The enlarged code keeps the pickup colour in a band under it. The tab's ticket uses the same layout.
- **Kept on purpose:** the ticket's colour still fills the section (`color-match.spec` reads it there); the hand-off screen, the big tipper's lights and the Black ticket are unchanged apart from "Ready" flickering on once; the header sign's own styles are untouched, so the baked launch sign still matches.
- **Rule changes in tests (deliberate):** `accounts.spec` expects a guest to see no role tabs, where it expected a lone "Customer" tab.
- **Found by the tests while building:** a sheet that scaled while rising made the close button measure 54 px for a moment (the bar screens need 56), so sheets only slide. A see-through header fill made axe read the role tabs against the wrong colour, so the glass is a layer behind the header's content.
- **New tests:** `test/browser/look-pass.spec.mjs` (5): a glass on every row, a can drawn as a can in amber, no filters; the flight starts and cleans up, the count ticks once and not again on a later redraw; reduced motion stops the flight, the tick and the sheet; the ticket's order of parts, tear line, two notches per half, code size and centring, a full-size Cancel, and the colour band on the enlarged code; selected chip white, chosen tip gold, glass header that steps back on scroll; the bar's face keeps its hue across reloads and adds no height.
- **A test that failed by the clock, fixed (not loosened):** `test/undo.test.mjs` U2 and U3 step three hours ahead and expect the same night. With the default 4 AM close-out they failed whenever the suite ran between 1 and 4 AM bar time (seen 2026-12-12, 06:04 UTC). The setup now puts the close-out twelve hours from the run, and every assertion is unchanged. Checked at twelve shifted hours: 8 of 8 pass at each; the old file fails 2 of 8 at +0 h and +2 h. No `src/` file changed.
- **Runs on 2026-12-12 for this change:** `npm test` 491 tests (490 pass, 1 skipped). Full browser run 134 tests: 132 passed, 2 failed while screenshot scripts ran beside it (`accounts.spec` staff-by-email, `break-fixes.spec` offline QR); both specs then passed alone with `look-pass` and `a11y` (25 of 25). The clean full run is in the bartender ease pass's numbers ("Latest re-run" below). Mutation checks, 6 of 6 caught: no glass on menu rows; the flight ignores reduced motion; a guest gets a lone role tab; the bar's hue changes between visits; no colour band on the enlarged code; sheets scale as they rise.
- **Not verified:** a real phone. That matters most for the frosted header and bottom bars (blur cost while the sign animates), the grain at 3× and the ticket's notches in the app's WebKit. The WebKit lane in CI runs the phone checks but not this spec's pixel look. No bar has a photo yet, so the bar's face is a drawing.

## Pickup code simplified, and a UI pass on seven screens (2026-12-12, user: "Yes to all")

- **Pickup code:** a round is now found by **last name and a number on its color** ("Okafor, Green 12"). The code word is no longer shown on any screen, notice or search. It is still stored and returned by the API, so nothing in the data changed.
  - The guest's pickup card shows "Green 12" and the last name. The fallback line reads "Tell the bartender your last name and Green 12".
  - The bartender's search takes a last name or a number (the color and first name also match). A code word finds nothing.
  - Staff rows, History, close-out blockers, dispute notices and the lock-screen notice for a new order use `#12` or "Green 12".
- **Menu:** the bar's name is the headline (it was a small label above "What are we drinking?"), so the first drink sits about 95 px higher at 390 px. A plain drink already in the round shows −, its count and + in place of Add. A drink with options keeps Options and shows its count.
- **Checkout:** the pay button is fixed to the bottom of the screen on a phone, with the total on it. Ways to pay that cannot be used here are not shown. Apple Pay still shows greyed out with the reason when the guest can fix it ("Add a card in Wallet", "Update the app").
- **Order screen:** three steps (Sent, Being made, Ready) and "Card held, not charged" in place of "Authorization confirmed". Pending, failed and unknown payment states keep their exact labels. The details line says "Demo, nothing charged" or "Square sandbox, no real money", and nothing in live mode.
- **Bartender claim and hand-off:** one tap. The button reads "ID checked · Charge $26.24" (or "Right guest · Hand off"), and pressing it is the statement the checkbox used to be. The server still receives the same `eligible` flag and refuses a claim without it.
- **Bartender bottom bar (phone):** lane counts sit on the lane's corner, so "Making" no longer touches the Scan button.
- **Rule changes in tests (deliberate, not loosened):**
  - the claim and hand-off checkbox steps were removed from the browser specs, and button names follow the new labels;
  - `accounts.spec` and `ios-app.spec` expect unusable ways to pay to be absent, where they were disabled;
  - `square-checkout.spec` expects no Venmo tile;
  - `app-notifications.test` expects the new-order notice to carry color and number without the word;
  - `bar-lookup`, `qr-robust` and `pickup-code` look orders up by last name and expect the word to find nothing.
- **New tests:** `test/browser/ui-pass.spec.mjs` (3): the first drink starts within the top 460 px at 390 px and a row counts the round; the pay button stays on screen while the form scrolls and only usable ways to pay are offered; the guest card shows color, number, last name and three steps with no code word, the claim is one tap, and the lane bar does not overlap the Scan button.
- **Mutation checks:** each of these turned a `ui-pass` test red and was restored: the pay bar no longer fixed to the bottom; a tile for every way to pay; lane counts back inline; the code word printed on the pickup card.
- **Run:** `npm test` 491 tests (490 pass, 1 skipped, 0 fail); browser suite 129 of 129 in one run.
- **Not verified:** a real phone (sticky pay button above the home indicator, lane bar on a small iPhone). Tab screens keep their ID checkbox for "Check ID & pour". The App Store screenshots were retaken from the new screens and are still placeholders from the simulation.

## App Store listing kept in the repo and sent as a draft (2026-12-12, user: "Yes" to preparing the submission)

- **What:** the App Store page now lives in `ios-app/store/` (text, age rating answers, reviewer notes, five 6.9" screenshots). `node ios-app/scripts/asc.mjs listing` sends it to App Store Connect as a draft on the version being prepared; `.github/workflows/app-store-listing.yml` runs it for `main` in the `testflight` environment when those files change. It never submits, and it does not touch the build, the price, the App Privacy answers, the app's name or the review contact. A version Apple already holds is left alone. See [APP_STORE_LISTING.md](APP_STORE_LISTING.md).
- **Release build:** nothing to change. The app is already version 1.0 (`MARKETING_VERSION`), and the mode label in the header already reads "Live" when live payments are on.
- **Reviewer notes rewritten:** the old draft promised lock-screen notifications in demo mode, which never sends them. The notes now walk through an order in demo mode with the in-app banner, sound and vibration, and say where lock-screen notifications do apply.
- **App Privacy guidance corrected:** the app's error and launch reports are diagnostics data; the old draft said none was collected.
- **Screenshots:** retaken from today's UI with `ios-app/scripts/store-shots.mjs` (local simulation, app bridge faked). They show the "Simulation" label and the demo payment option, so they are placeholders until they can be retaken from a live test bar.
- **Tests:** `test/app-store-listing.test.mjs` (5): the stored listing fits Apple's limits and the app's version; a bad listing is refused before anything is sent; the command against a stand-in for Apple's API saves each part, uploads the screenshots byte for byte once, sends only the notes to the review details, signs every API call, never calls a submission, build or pricing address, and writes nothing while a version is with Apple; a refused age rating names each answer Apple asked for while the rest is still saved; the API address can be redirected only to this machine. `npm test`: 491 tests, 490 pass, 1 skipped.
- **Mutation checks:** always re-uploading the screenshots, and ignoring a version held by Apple, each turned the command test red.
- **First real run (858ae83):** Apple saved the description, keywords, addresses, subtitle, categories, reviewer notes and the five screenshots (`APP_IPHONE_67`). It refused the age rating answers because it wants every question answered in one request, including newer ones (`socialMedia` and others). They are now sent together, and a refusal lists every answer Apple names.
- **Second run (db1f0d5):** the age rating answers were saved. Apple then refused a change to the existing reviewer notes until the review contact is filled in, which only the owner enters. Unchanged notes are now left alone, and a change that Apple holds back for that reason is a warning that says what to do. Whether Apple accepts demo mode in place of a reviewer account is Apple's call.

## Launch sign baked into pictures, so the phone's GPU plays it (2026-12-12, user: "still glitchy … only on the app")

- **Why only the app:** a browser only ever plays the sign at header size. The app plays it about 15 times the area: 38% of the screen's longer side at 3×.
  - Its glows are SVG filters, which WebKit draws on the CPU. Each covers an 800 × 500-unit region with four blurs, which at launch size is about 2000 × 1260 pixels.
  - About eight parts use one, and every strike of the lighting redraws them all.
- **Now:** `scripts/make-boot-sign.mjs` (`npm run boot:sign`) bakes the sign.
  - It draws each part alone, lit and still, from the header's own markup and styles: dark tubes, 4 ring arcs, mug, rays, 6 letters, in paint order.
  - It trims each part to its glow and packs all 13 into one WebP (`public/boot/sign-<hash>.webp`, 2048 × 1213, 370 KB), plus a layout (`public/boot/sign.json`).
  - In the app, `loadBootArt` builds the parts as windows onto that picture, in a box the shape of the header's viewBox. The lighting is the header's own keyframes and delays, on each part's opacity. The flight and cross-fade are as before.
  - Nothing is redrawn while it plays: opacity and transform only.
- **Serving:**
  - the layout is `no-cache`;
  - the picture is `immutable` for a year: its name carries its hash, so the app downloads it once per change of sign;
  - only the current picture is served (`src/server.mjs`).
  - The sign waits for the picture and the header's font until 2.6 s after the page began (at least 0.4 s), then lights or is skipped (a slow first download).
- **Tests:**
  - `test/boot-sign.test.mjs`: the bake matches the header's current markup and `.logo` styles (by hash), so a changed sign fails `npm test` until it is baked again. It also checks the 13 parts in paint order, every part inside the picture, the caching headers, and that no other name is served.
  - `iphone-safe-area.spec`: the launch contains no SVG and has 13 parts; with the picture blocked, it is skipped cleanly. The earlier checks still hold on the baked sign: centred at 38%, rays dark at the start, waits for every part, glides, lands within 1.5 px, cross-fades, reports.
  - Test selectors moved from the SVG copy to the baked parts (`.boot-art.lighting`, `.boot-rays`); no assertion was loosened.
- **By eye:** the fully lit baked sign next to the live sign drawn at the same size matches in glow, colour and position. Each letter's glow is baked alone, so where neighbouring glows overlap the result differs very slightly.
- **Not verified:** a real iPhone, which is what this is for. The visit record's frame timing for lighting and flight will show it.
- **Landing follows the header** (the WebKit lane landed 0 px off in one run and 13.2 px off in the next, on the same commit):
  - The flight aimed where the header's sign was at take-off. When the header shifted during the flight (the page still settling, as on a phone loading over the network), it landed beside the sign, and the cross-fade jumped the gap.
  - Now it checks the header's sign every frame and updates its end point (`setKeyframes`).
  - The cross-fade starts only once it is exactly in place: 0.15 s in the same spot, no longer during the last 0.2 s of the move, when it was still about 12 px short.
  - The record says "N px off (header moved M px in flight)".
  - Test: the header grows 16 px mid-flight; the last frame and every cross-fade frame are within 1.5 px. Mutation check: no following; the test fails (16 px off).

## Launch sign: a cross-fade landing and a report of how it ran (2026-12-12, user: "still glitchy but better")

- **What we knew:** no recording, and the phone hadn't reported any launch since this morning. The app has no web cache to tell versions apart, so its one visit record per 6 hours hid every later launch. One clue: a self-check on the phone found the header's sign "not fully lit (1 part dark)" after its animation had been stopped part way. WebKit has held a `steps()` frame at 20% before, and the launch lands on that sign.
- **Changes** (`bootSign` in `public/app.js`):
  - The header's sign is swapped for a fresh copy that never animates, rather than stopping the one that has been playing since load.
  - It waits unseen (opacity 0, still drawn) rather than hidden. In the last 0.2 s of the flight the two cross-fade, so no single frame swaps one drawing for the other.
  - Every launch that plays the sign is now reported. The report adds frame timing by phase and any dim parts, e.g. "lighting 280 frames, slowest 34 ms, 0 over 50 ms; flight 54 frames, slowest 17 ms, 0 over 50 ms; dim parts: launch sign 0, header 0". `node scripts/diagnose.mjs --kind visit` shows it.
  - The WebKit CI lane prints the same report and flags dim parts.
- **Tests** (`iphone-safe-area.spec`):
  - the header's sign stays unseen until the hand-over, the two cross-fade, and afterwards it is fully lit and not animating;
  - the report has the expected form with no dim parts.
- **Mutation check:** the cross-fade removed; the test fails. The dim-part fix can't be shown failing here: Chromium doesn't hold frames as WebKit does. The phone's report and the WebKit lane will show it.
- **Not verified:** a real iPhone.

## No keyboard during the launch (2026-12-12, user screenshot: sign under the clock, keyboard up)

- **What happened:** signed out, the sign-in screen put the cursor in its email field by itself. In the app that opens the keyboard and the saved-password bar at once, so they came up during the launch sign. iOS then slid the page up to show the field, which dragged the launch sign up under the clock. The bar picker's search box did the same.
- **Now:**
  - `autoFocus` in `public/app.js`: on a phone (touch, no hover) or in the app, no screen focuses a field by itself. A tap brings the keyboard and saved passwords as usual. On a computer, the cursor still goes into the field.
  - While the launch sign is up, nothing can take focus (`bootSign` blurs any field that does), so no other path can bring the keyboard up under it.
- **Test** (`iphone-safe-area.spec` "the sign-in screen keeps the keyboard down during the launch…"), on the hosted sign-in screen:
  - no field gets focus during or after the launch;
  - the sign never goes above the header's line;
  - a tap still focuses the field;
  - a desktop browser still focuses it by itself.
- **Mutation check:** the phone exception removed; the test fails.
- **Not verified:** a real iPhone.

## The launch sign finishes, then flies into the header (2026-12-12, user report: "takes place halfway up my screen then glitches")

- **Why it glitched:** the sign faded out at a fixed 3 s, but its rays blink on until 4.68 s. So it was cut off mid-blink in the middle of the screen, and the header's sign appeared in the corner while it faded.
- **Now** (`bootSign` in `public/app.js`, `.boot-*` in `styles.css`):
  - the sign waits until every part has lit (each animation's `finished`, capped at 6 s) and rests lit for 0.35 s;
  - then it glides, as one layer (transform only, 0.9 s ease-in-out), into the header's sign in the top left, while the dark backdrop (now its own layer) fades;
  - the header's sign waits hidden in its spot until the launch sign lands on it, so there is never a second sign;
  - a tap during the lighting sends it straight to the flight. The launch now takes about 6.3 s instead of 3.4 s.
- **Also fixed:** the keyboard's "Skip to workspace" link hid by moving up 1.5 times its height. Under the iPhone's 59 px status-bar offset that wasn't enough, and it peeked out under the clock. It now moves fully off screen.
- **Tests** (`iphone-safe-area.spec`), recording every frame:
  - it doesn't move until the rays are lit and no strike is running;
  - it started dark and really animated;
  - the header's sign is hidden throughout and shown after;
  - it moves toward the corner on every frame, never more than a quarter of the way at once, over at least 0.5 s;
  - it lands within 1.5 px of the header's sign, with the backdrop faded;
  - the skip link is off screen until focused, and below the status bar when focused.
- **Rule change:** the older launch test waited at most 5 s for the sign to go; it now waits 8 s, because the sign now finishes and flies.
- **Mutation checks, each caught:**
  - copying the header after marking it still (the copy came out already lit; the first version of the new test missed this, so it now also requires a dark start);
  - the old fixed 3 s;
  - the old skip-link offset.
- **Frames:** Chromium frames at 0.3–7 s were checked by eye: lit in the middle, glide, a clean landing. The WebKit CI lane now saves frames to 7 s and reports how far the last frame landed from the header's sign.
- **Not verified:** a real iPhone. Nothing native changed, so no new TestFlight build is needed; the app picks this up on its next launch.

## Review leftovers closed before real money (2026-12-12)

The independent review's "Minor (deferred)" items ([ASTRA_REVIEW.md](ASTRA_REVIEW.md), Rounds Bridge review) and the untested refund decline on a held round, each checked against the current code. New tests are in `test/review-leftovers.test.mjs`. Each mutation below was applied to the guard, the named test file run red, and the code restored.

- **(a) Close-out subtotal not compared exactly: already fixed** (money audit, commit `2e733ba`). `src/bridge/closeout.mjs` compares the subtotal (`check.subtotal !== sheet.subtotal`) and the payment (`paid !== owed`) to the cent. Covered by `test/closeout.test.mjs` "verification is exact to the cent". Mutants that allow one cent per order on either comparison were caught.
- **(b) Closing hour or time zone changed mid-night: already fixed.**
  - `updateConfig` refuses a time-zone or closing-hour change with `409 business_day_change_blocked` while tonight has rounds or an open tab, under either the old or the new settings (`src/domain.mjs`, `#nightBusy` and `updateConfig`).
  - A menu publish defers Toast's business-day settings on a busy night, and the menu screen shows the mismatch (`publishMenuImport`).
  - Covered by `test/closeout-service.test.mjs` "business-day settings cannot move while tonight has rounds". A mutant that removed the guard was caught.
- **(c) Waive before any check: already fixed.** `waiveCloseout` refuses with `409 verify_first` until the night has been checked against Toast at least once (with findings, or with Toast unreachable). Covered by `test/closeout-service.test.mjs` "cannot be waived before it was ever checked". A mutant that removed the guard was caught.
- **(d) The close-out re-check shares the payment tick and ignores `retryAfterMs`: fixed in part.**
  - Payments already ran first in each tick. Before this change, though, a rate-limited or unreachable Toast was asked again for every due night, one after another, each read up to Toast's 12 s timeout. Retry-After was dropped.
  - Now a Toast rate limit, an unreachable Toast or refused credentials stops the background re-check for that tick. Re-checks pause for at least a minute, or as long as Toast's Retry-After asks (`#reverifyCloseouts`; `#fromToast` keeps `retryAfterMs`). A manager's own "check now" is never paused.
  - Tests:
    - "a Toast rate limit stops the background re-check for that tick and waits out Retry-After" (one read, not one per night; nothing re-read at 6 min under a 15 min Retry-After; both nights verify at 16 min);
    - "an unreachable Toast stops the background re-check".
  - Mutants caught: no stop after an outage, Retry-After ignored, and pause ignored.
  - **Not done:** the re-check still runs inside the worker tick. Moving it to its own timer is a `src/server.mjs` change, outside this change's files.
- **(e) Alphabetical sheet order: open, cosmetic.** The sheet is sorted by menu, group and name (`byMenuOrder` in `src/bridge/closeout.mjs`), not in Toast's own menu order. No money effect. Question for the user: should the sheet follow the Toast menu's order, to match the register screens the manager rings in from?
- **(f) Publishing a menu can delete an item on an open order: checked, no money effect.**
  - Order and tab lines are immutable snapshots of item id, name, price and Toast id (`order_lines`, `tab_lines`), and a checkout replay returns the stored round before any repricing. The close-out sheet reads those snapshots.
  - New test "an item removed from the Toast menu while a round holds it": the round is claimed, captured, made, served and listed on the sheet with its Toast id and price, and the night verifies. It passed on the unchanged code.
  - What is lost is only the item's group and menu name, which sort it on the sheet.
  - Open question: if Toast itself deleted the item, the manager cannot ring it in, and the night shows a discrepancy until it is waived. Should a publish refuse to remove an item that is on a sale not yet closed out?
- **(g) Process-wide Toast connection: fixed for the books, open for the venue boundary.**
  - Every bar in the process reads the same Toast restaurant. Matched checks used to be excluded per bar only, so a check matched by one bar's night could verify a second bar's identical night. The new test "with one Toast connection, a check matched by one bar's night is never matched again" failed (`verified`) on the old code.
  - Matched checks now count across all bars (`#claimedChecks`). Check GUIDs are unique, so this is also right if each bar later has its own connection. A mutant that restored the per-bar filter was caught.
  - **Open question:** which bar owns the Toast restaurant? Today a second bar's manager can import that restaurant's menu and read its checks.
    - The safe option needs a binding in `src/server.mjs`, for example an env var naming the one venue that may use Toast, passed to `RoundsService`, with other venues refused `toast_unavailable`.
    - Until that is decided, use Toast close-out at one bar per process.
- **(h) Sub-cent amounts rounded: already fixed for checks, now fixed for menu prices.**
  - Toast check amounts with a fraction of a cent were already refused (`exactCents` in `src/bridge/toast/mapping.mjs`; `test/toast-adapter.test.mjs` "sub-cent amounts are refused").
  - Menu prices were still rounded into guest prices. A menu price that is not whole cents now maps to no price, so the item is blocked as `variable_price` and cannot be enabled (`menuCents`). Binary noise on a whole-cent price (0.1 + 0.2) still reads as 30 ¢.
  - Test: "a Toast menu price that is not whole cents is not rounded". It failed (1251) before the change. A mutant that restored rounding was caught.
  - The manager screen labels the block "Price varies by size or is entered at the register"; a dedicated label would be a `public/app.js` change.
- **(i) Refund decline on a held round, untested: now tested.**
  - The provider simulator accepts `armFault('refund', 'decline')`. It records a declined refund under the operation's key and moves no money; other kinds refuse it.
  - Tests:
    - **Held round (open service issue), declined refund:** `402 refund_declined`. The round stays `capture_confirmed` with nothing refunded, stays held with its issue, and can't be made. The decline shows on its history and refund list. Provider, ledger and totals are unchanged. Its key replays the decline with no second provider call, and changed parameters under it get `idempotency_conflict`. A new refund then moves the money exactly once, and reconciliation is clean.
    - **Refund lost to an outage:** `refund_outcome_unknown`, held, and blocked from preparation and from a second refund. The retry with the same key sends the original operation key and the exact stored parameters, then reports the decline. The round returns to `preparing`, and the worker never resends it.
  - The code guard was already correct; only the fault was missing.
  - Mutants caught: the decline does not keep a service-issue round held; the 402 is removed; the decline leaves the payment in `refund_requested`.
- **Re-run** (2026-12-12, Linux cloud container, Node 24.23.0): `npm test` 479 tests, 478 pass, 1 skipped, 0 fail. No browser tests were run: nothing user-visible changed.
- **Not changed here:** [FAILURE_MODE_ANALYSIS.md](FAILURE_MODE_ANALYSIS.md) and [LAUNCH_ROADMAP.md](LAUNCH_ROADMAP.md) still call the held-round refund decline untested; it is now covered by the simulator test above, though not yet against the Square sandbox.

## The iPhone app's launch sign, made steady (2026-12-11, user report: "glitchy")

- What could make it glitch, from the code and the stored reports (no device here):
  - The word is in Pacifico with `font-display: block`. If the font wasn't in yet, the letters "struck on" invisibly and then popped in.
  - The launch screen hides itself after 4 s (`capacitor.config.json`). On a slow start of the server (the app has reported "still on Loading the workspace after 15 s"), the app showed first and then the sign jumped in over it.
  - The sign paused its animations and then resumed them. That is unreliable for SVG in WebKit; the app also once reported "logo is not fully lit (2 parts dark)".
  - The first strikes ran under the launch screen's 150 ms fade.
  - The header's own sign played again under the fading copy.
- Now (`bootSign` in `public/app.js`):
  - It shows the dark tubes only (as the launch screen does) and waits for the font, for at most 1.2 s. With no font, it skips the sign.
  - It skips the sign if the page got there after 3 s.
  - Then it hides the launch screen, waits out the fade, and puts in a fresh lit copy whose animations start from their first frame.
  - The header's sign stays lit and still.
  - The app's visit record now says what happened, e.g. "launch sign played (page 0.6 s, lit at 0.9 s)", or why it was skipped. `node scripts/diagnose.mjs` shows it.
- Tests (`iphone-safe-area.spec`, with a stand-in for the app's bridge):
  - the launch screen is hidden with the font in and nothing lit yet, and the lit copy comes in after the fade with its rays still dark;
  - it sits where the launch screen draws the tubes;
  - the header's sign isn't animating afterwards;
  - a page that arrives 3.5 s late never shows the sign;
  - with the font blocked, the sign never lights.

  Rule change: the old test waited for a "playing" class, which is gone.
- Mutation checks, each caught:
  - no late skip (the first version of the test missed it, because "count is 0" retried until the sign had gone; it now records whether the sign ever appeared);
  - no font check;
  - marking the header still before copying it (this was a real bug caught by the new test: the copy came out lit with no animation).
- The WebKit CI lane (`scripts/browser-check.mjs`) now also saves frames of the launch sign in WebKit at 0.25–4 s and reports when the launch screen was hidden and when the sign lit. The results go to the `ci-reports` branch.
- **Re-run** (2026-12-11, Linux cloud container, Node 24): `npm test` 470 tests, 469 pass, 1 skipped, 0 fail; browser suite 117/117. The new WebKit launch frames run only in CI (no WebKit here).
- **Not verified:** a real iPhone. The launch screen itself (`LaunchScreen.storyboard`) and the hand-over from it can only be seen on a device. Nothing native changed, so no new TestFlight build is needed: the app loads this page from the server.

## Production readiness pass: what we control (2026-12-12, user request: "brainstorm and do all")

- **Sign in with Apple is revoked when an account is deleted.** App Review guideline 5.1.1(v) asks for this, and the app has account deletion.
  - The Apple code exchange now keeps Apple's refresh token. It is sealed with AES-256-GCM using a key derived from the Sign in with Apple private key (`tokenSealer` in `src/oauth.mjs`), so a database copy or backup holds no usable token. Only the newest grant per account is kept (`apple_grants`).
  - Deleting the account deletes it at once and queues the revocation (`apple_revocations`). `POST https://appleid.apple.com/auth/revoke` is sent right away for the client the token was issued to: the bundle ID for the app, the Services ID for the website.
  - A failed revocation is retried after 1 minute, then 10 minutes, then hourly, and given up after 7 days. A token that can no longer be opened (the Apple key was replaced) is dropped.
  - Test: `accounts.test` "deleting an account revokes its Sign in with Apple grant…". It covers: no readable token in any database file or WAL; the account is gone even while Apple is down; the retry; the request's client ID and signed secret. Mutants caught: token stored readable, no revocation on delete, a failed revocation dropped.
  - Not verified: against Apple itself (needs a real Apple sign-in). Accounts that signed in before this change have no stored grant to revoke; they get one at their next Apple sign-in.
- **Compressed static files.** Text files go out with Brotli, else gzip, as the browser accepts (`acceptedEncoding`, `packFile` in `src/server.mjs`).
  - Each file is compressed once per version and kept in memory, with `Vary: Accept-Encoding` and the same security headers. Fonts and the WASM file are left as they are.
  - `app.js` falls from about 397 KB to under a third (test: `http.test` "static text files are sent with Brotli or gzip…", which also checks the bytes unpack identical).
- **`/.well-known/security.txt`** (RFC 9116): contact, a one-year expiry, the canonical URL and the support page. It is served only when `ROUNDS_SUPPORT_EMAIL` is a valid address, so a setting with a line break can't add fields (`legal-pages.test`).
- **Tests on every push:** `.github/workflows/test.yml` runs `npm test` and the Playwright suite (Chromium) on pushes to `main` and `main-h84f36` and on pull requests. Failing test names become annotations on the commit.
- **Toast belongs to one bar** (the money agent's open question 1, closed conservatively). A Toast connection reads one restaurant, so `ROUNDS_TOAST_VENUE` names the bar it belongs to.
  - With it set, no other bar's manager can import that menu, preview it or verify a night against its checks (`toast_unavailable`). The background re-check reads only that bar's nights.
  - The server and the bridge CLI refuse to start live Toast reads without it, or with a bar id that doesn't exist (`toastProblem`). With the simulator it is optional, so every bar can still rehearse.
  - Tests: `review-leftovers.test` "(g) a Toast connection bound to one bar…", and `http.test` for the settings. Mutant caught: the binding ignored.
- **Independent review of the Apple and compression change:** nothing important. Its minor points, fixed:
  - a deletion during a running revocation pass now gets its own pass straight after;
  - a token sealed with a replaced Apple key is dropped with a log line (id only), not silently;
  - the sealer accepts only its own 12-byte IV and full 16-byte GCM tag (new test);
  - shutdown stops the pass between requests rather than working through the queue.
  - Left as is: one grant per account (the newest of web or app), and an unparsable `q=` value read as 1.
- **Accessibility checked on every run** (`test/browser/a11y.spec.mjs`, axe-core 4.14.1 pinned as a dev dependency).
  - axe runs WCAG 2.1 A and AA rules on the guest menu (signed out and in), checkout (with a missing name), the tab's checkout dialog, every bartender lane and the claim and hand-off sheets, the manager's Tonight page, sign-in, create account and account settings, all at 390 px. axe is loaded through the DevTools protocol, so the app's CSP stays as it is.
  - A keyboard test: the dialog keeps Tab and Shift+Tab inside it, Escape closes it, and focus returns to the button that opened it.
  - Fixes: buttons now speak the words they show (the scan button, claim rows, tab rows, "All made", the drink tiles); the category strip and station switch are labelled groups; the avatar's initials are drawn by CSS so a screen reader reads its name once. The browser specs' selectors follow the new names; no assertion changed.
  - One reviewed exception: the neon sign draws "Rounds" twice (unlit and lit tubes), so axe reads its link as "RoundsRounds".
  - Mutation check: dimming the muted text colour fails the Tonight audit with `color-contrast`.
  - Not verified: VoiceOver or TalkBack on a real phone, and screens that need live Square or Toast.
- **Dependabot** (`.github/dependabot.yml`): weekly update pull requests for the server's npm packages, the iPhone app's packages (Capacitor grouped) and the GitHub Actions. Nothing merges by itself. Square's iPhone SDK stays pinned and is updated by hand.

## Native Apple Pay in the iPhone app (2026-12-11, user request: "Do this")

- **What it does:** checkout in the app offers Apple Pay again, through the app itself rather than the web page.
  - Apple's payment sheet shows the round's exact total. Square's In-App Payments SDK (1.7.0, pinned) turns the approved payment into a one-time Square token (a nonce).
  - The page sends that token to the server as `{ method: 'apple_pay', sourceId }`, exactly like a web Apple Pay token. The server is unchanged and places the hold as before. Nothing in the app charges anyone, and no card number reaches Rounds.
  - Google Pay stays hidden in the app: there is no iPhone path for it.
- **Native side** (`ios-app/plugins/rounds-pay`, a local Capacitor plugin installed as `rounds-pay`; `npx cap sync ios` adds it to `CapApp-SPM`):
  - `RoundsPay.status({ applicationId })` → `{ ready, hasCard }`. `ready` needs a merchant ID in this build for that Square environment (Info.plist `RoundsApplePayMerchants`: `sandbox` for `sandbox-…` application IDs, otherwise `production`) and a phone that can use Apple Pay. `hasCard` means Wallet holds a card on a network Square takes.
  - `RoundsPay.pay({ applicationId, amountCents, label })` → `{ nonce }`. It rejects with `cancelled` (sheet closed), `failed` (Square made no token), or `busy` / `invalid` / `unavailable` before any sheet. Cents become an exact decimal, never a float. One sheet at a time; each call is answered exactly once.
  - The minimum iOS rises from 16.0 to **17.1**, which Square's SDK requires.
  - Square's framework carries a nested framework. A last build phase runs Square's `setup` script to move it out and re-sign it; the unsigned CI build signs it ad hoc. CI's build job now fails if any nested framework is left in the app.
  - Square's framework also marks itself `CFBundlePackageType` `APPL`. The first TestFlight upload was refused because App Store Connect took its bundle ID (`com.squareup.square-in-app-payments-sdk`) for the app's. The same build phase now sets every embedded framework to `FMWK` before Square's script re-signs them, and CI's build job fails on any framework that isn't `FMWK`.
  - In the same run, Apple answered that its merchant-ID certificates list takes no filter, so `asc.mjs` now picks the Apple Pay certificate out itself. The merchant ID was created in that run.
- **Merchant ID and entitlement** (`.github/workflows/ios.yml`, `ios-app/scripts/asc.mjs applepay`):
  - The TestFlight job turns on the Apple Pay capability for `com.roundsdrinks.app` and creates the merchant ID `merchant.com.roundsdrinks.app.sandbox` through the App Store Connect API.
  - It also makes Square's payment processing certificate from `ios-app/applepay/square-sandbox.csr`, once that file exists. The certificate is printed as a build notice, to upload to Square.
  - The App ID still has to be linked to the merchant ID in the Apple developer portal: the API has no field for that.
  - The job adds the `com.apple.developer.in-app-payments` entitlement and the Info.plist entry **only when the signing profile already carries that merchant ID**. Until then the build ships without Apple Pay instead of failing, and says so in a warning.
- **Checkout page** (`public/app.js`: `checkNativeApplePay`, `nativeApplePayNote`, `nativeApplePaySource`):
  - In the app with Square on, the Apple Pay tile is greyed out with the reason: "Checking…", "Update the app" (an older build without the plugin), "Not set up yet" (no merchant ID in this build) or "Add a card in Wallet". It becomes choosable once the phone says it can pay.
  - Closing the sheet sends nothing and shows no error.
  - With the simulator (the live site today), Apple Pay says "Needs Square", as on the web, and the app is never asked.
  - Account settings list Apple Pay again as a default in the app.
- **Rule change, recorded:** `ios-app.spec` used to assert that the app hides Apple Pay. It now asserts that Apple Pay is shown and Google Pay hidden, because the user asked for Apple Pay in the app.
- **Tests:**
  - New `ios-app.spec` test with Square's sandbox faked and the plugin faked. It covers each greyed-out reason; that a closed sheet sends nothing; and that the nonce is sent as `sourceId` with method `apple_pay`. The sheet's `amountCents` must equal the total the guest saw and the order's `expectedTotal`.
  - Mutants caught: no Wallet-card check, a close treated as an error, amount off by a cent, Google Pay shown in the app.
- **Not verified:**
  - Swift compiles only in CI, and no phone has run it. Only a real iPhone with a real card in Wallet proves the sheet and Square's token. The Square sandbox doesn't charge the card.
  - Square's docs don't say whether an In-App Payments Apple Pay nonce works with a bar's OAuth token (connected bars), or with a delayed-capture hold (`autocomplete: false`). The server uses both for every method. Proving it needs a sandbox test on a phone.
- **Steps only the user can do:**
  1. Square Developer Console, Sandbox → Apple Pay → Add Sandbox Certificate: download the CSR and send it. It gets committed as `ios-app/applepay/square-sandbox.csr`.
  2. Upload the certificate the next TestFlight build prints back to Square.
  3. Apple developer portal → Identifiers → `com.roundsdrinks.app` → Apple Pay Payment Processing → Edit → tick `merchant.com.roundsdrinks.app.sandbox`.
  4. Then a new build carries Apple Pay. It shows only where the server runs Square (sandbox); the live site runs the simulator.

## Checkout in the iPhone app shows fewer ways to pay (2026-12-11, user question)

- **Superseded** by "Native Apple Pay in the iPhone app" above: Apple Pay is back in the app through a native plugin. Google Pay stays hidden.

- On purpose since 2026-12-10 (`payPicker` in `public/app.js`; see "iPhone app, first build"): in the app, the Apple Pay and Google Pay tiles are left out, leaving Square's card form (and Venmo, "coming soon"). The website still shows all of them.
- Why: the app is a web page inside Apple's WKWebView, and the Capacitor bridge adds scripts to it. WebKit turns Apple Pay on the web off in any web view that adds scripts that way. Google Pay is not offered in iPhone apps.
  - Apple developer forums: https://developer.apple.com/forums/thread/113943 and https://developer.apple.com/forums/thread/696572
  - WebKit bug 205730: https://bugs.webkit.org/show_bug.cgi?id=205730
- Ways to bring Apple Pay back: native Apple Pay was chosen and built (above). The other option was greyed-out tiles that say "Use the website for Apple Pay".

## Undo: no clock, "Are you sure?", and a log by bartender (2026-12-11, user request)

- **Rule change, recorded:** a hand-off can be undone all night with no countdown (it was 2 minutes). The user's choice: hold the POS until the night ends.
  - The undo stays possible until any of these: the guest confirms pickup, a refund or remake is on the round, a close-out covers it, or the bar's business date moves past the night it was handed off (the close-out hour, `#nightOver` in `src/domain.mjs`).
  - "Served" goes to the bar's POS when the night ends, or at once when the guest confirms pickup. The money reached the POS at capture as before; this only marks the round served. Reconciliation expects exactly that.
  - Marking a made drink "not made" has no clock either.
- **Every undo asks first.** Undo hand-off, Undo for a made batch, Not made for one drink and Remove on a tab line open one dialog: what changes, then "Are you sure? Once you confirm, this can't be reversed. It's logged under your name for the manager." **Keep it** changes nothing. The buttons now end in "…".
- **The manager sees them all.** Manager > Tonight has an **Undo log**: one fold-out per bartender with a count (amber at 3 or more) and the kinds, and per undo:
  - what was undone: a hand-off, a drink marked not made, or a drink taken off a tab;
  - the round number or tab, the guest and the drinks (with the price for a tab drink);
  - when, and how long after the original, and by whom ("4 min after Bartender B poured it", or "after they handed it off" when it was the same person).

  It covers the last 24 hours or 7 days (a toggle). A "Needs you" tile, **Undos in 24 h**, jumps to it; the manager can hide it under Customize like any tile.
- **Undo outside History, justified:** only **Remove** on an open tab line. Anything else is in History.
  - It corrects an open bill while the guest is still there, before anything is charged.
  - History lists rounds, not tab lines, so moving it would mean hunting for the tab in a second place to fix one line.
  - It now asks first and is logged by bartender like the rest. A bartender can still remove a poured drink only within 10 minutes of the pour; managers at any time (unchanged).
- Tests (rule changes are noted in each test's comment):
  - `undo.test`: an undo 3 hours later works and the next night's is refused; the POS gets "served" only once the night is over. New: the log has the hand-off's guest and drinks, and a "made" entry with who made it.
  - `self-service-tabs.test`: a drink taken off an open tab is in the undo log with the tab, guest, price and who poured it.
  - `bar-history.spec`: Undo asks first, Keep it changes nothing, Yes puts the round back in Ready; the manager's tile and the log show it by bartender.
  - `bar-batch.spec`, `bar-lanes.spec`: the new toasts and the confirm.
  - New `tab-remove.spec`: Remove asks first, Keep it leaves the drink, Yes removes it and the manager's log has it.
- Mutation checks (each caught by a failing test, then restored):
  - dropping the night check from `unserve`;
  - sending "served" to the POS before the night is over;
  - breaking the tab part of the log query.
- **Not verified:** a real night across the close-out hour on a real bar's POS (the simulator's clock and business date are used).
- **Re-run** (2026-12-11, Linux cloud container, Node 24): `npm test` 470 tests, 469 pass, 1 skipped, 0 fail; browser suite 116/116.

## ZXing reads the pickup QR (2026-12-11, user-approved "clear win")

- Where there is no built-in BarcodeDetector (Safari on iPhone and iPad, Firefox), the scanner now decodes with **ZXing-C++ compiled to WebAssembly** (`zxing-wasm` 3.1.8, MIT; ZXing-C++ is Apache-2.0). jsQR stays as the fallback.
  - jsQR reads from the first frame. ZXing loads alongside and takes over once ready.
  - If ZXing can't load (offline, no WebAssembly) or fails on a frame, jsQR carries on for the rest of the scan. Offline it isn't tried at all.
  - In the iPhone app, Apple's Vision still reads first; its fallback is now ZXing, then jsQR.
  - The demo pages keep jsQR only.
- Why: a benchmark in Chromium on 12 synthetic frames per condition (`scratchpad/qr-bench.mjs`, not in the repo). Same frames for both decoders:

  | Condition | jsQR | ZXing | ms/frame jsQR → ZXing |
  | --- | --- | --- | --- |
  | clean, rotated 45°, skewed, blur 2 px, low contrast, dim, inverted | 12/12 each | 12/12 each | 15–32 → 2–3 |
  | small QR (2.2 px modules) | 8/12 | 12/12 | 15 → 2 |
  | tiny QR (1.7 px modules) | 6/12 | 7/12 | 15 → 2 |
  | glare spot | 10/12 | 12/12 | 21 → 3 |
  | sensor noise | **0/12** | **12/12** | **514 → 4** |
  | heavy blur 3 px | 0/12 | 1/12 | 29 → 4 |
  | everything at once | 0/12 | 0/12 | 523 → 5 |
  | **Total** | **106/156** | **136/156** | |

  These are synthetic frames, not real phone cameras.
- Served by this server only, never a CDN: `/vendor/zxing-reader-3.1.8.js` (39 KB) and `/vendor/zxing_reader-3.1.8.wasm` (946 KB). The version is in the name, so they are sent with `Cache-Control: public, max-age=604800, immutable`; app pages stay `no-store`. Copied by `npm run vendor:zxing` (`scripts/vendor-zxing.mjs`, which refuses a different installed version).
- **Rule change, recorded:** the CSP's `script-src` gains `'wasm-unsafe-eval'`, which lets a page compile WebAssembly. JavaScript `eval` stays blocked. `accounts.test` and `square-provider.test` now expect it, and `accounts.test` also asserts no plain `'unsafe-eval'`.
- Tests:
  - `camera-scan.spec`: three runs of a fake camera with no BarcodeDetector. ZXing reads with jsQR blinded, plain and dark-mode. jsQR reads with ZXing's WebAssembly blocked. The context blocks the service worker, which would otherwise fetch jsQR past the test's routes.
  - `http.test`: the WebAssembly is served as `application/wasm` with the week-long cache header.
  - `scanner.spec` "Keep scanning": the fake camera now shows 2 s of empty bar first. ZXing read the first frame before the test could switch Keep scanning on: a race in the test, not the app. The assertions are unchanged.
- Mutation checks (both caught, then restored):
  - never switching to ZXing fails both ZXing runs;
  - removing the jsQR fallback fails the blocked-ZXing run.
- **Not verified:** real iPhone Safari and real camera frames; Safari's handling of `'wasm-unsafe-eval'` (supported since Safari 16 per MDN, not tested here).

## Mutation testing on the money code (StrykerJS) (2026-12-11, user-approved "clear win")

- `npm run mutation` (dev only, about 4 minutes) runs StrykerJS 10.1.1 with its tap runner. It breaks the money code one small change at a time, then reruns the domain, comps, payments-break, tabs, square-connect and close-out tests.
  - It covers `src/money.mjs`, `roundsShare`, `compShares`, `compFor`, `priceCheckout` and `paymentPostings` (`stryker.config.mjs`).
  - The report goes to `test-results/mutation/mutation.json`. It is not part of `npm test`.
- First run: **76.4%** (93 of 123 mutants killed, 26 survived, 3 never reached). The real gaps it found:
  - **no test split a comp with cents left over**, so the largest-remainder step in `compShares` could be deleted unnoticed;
  - an unknown drink id;
  - an option that isn't on the drink;
  - a round of exactly the $5,000 limit.
- Tests added:
  - `comps.test`: worked examples plus a fast-check property. Shares add up to the comp exactly, each is the floor or floor+1, and the extra cents go to the largest remainders, ties to the earlier drink.
  - `domain.test`: unknown drink → `item_unavailable`; made-up option → `invalid_modifier`; a $5,000.00 round accepted.
- Second run: **92.7%** (114 of 123). The 9 survivors don't change any result today:
  - 4 only change error-message text;
  - 2 are the under-$5 fee cap, which can't bind while the Rounds fee is 99¢ (it binds only under $1.57);
  - 2 flip the merchant-fee sign in the ledger postings, and the merchant fee is always 0 (user decision 2026-12-10);
  - 1 is a sort tie-break that V8's sort happens to order the same way.

  If the merchant fee ever becomes non-zero, add a postings test with it first.
- `npm audit --omit=dev`: 0 vulnerabilities. With dev dependencies: 6 moderate advisories (glob, minimatch, qs), all brought in by Stryker. They are dev-only, never in the Docker image (`npm ci --omit=dev`), and only see patterns we write.

## Third-party adds: what's in and what waits (2026-12-11, user request)

The five "must-have" secondary repos from the open-source review, and where each stands (also in `docs/OPEN_SOURCE_REUSE_MATRIX.md`):

1. **SimpleWebAuthn**: in. Face ID / passkeys, above.
2. **zxing-wasm**: in. The scanner decoder, above.
3. **StrykerJS**: in. Mutation testing, above.
4. **Capacitor ML Kit barcode scanner**: **not added.**
   - The plugin's iOS side is a CocoaPods podspec that pulls `GoogleMLKit/BarcodeScanning ~> 8.0`. The Rounds app is a Capacitor 9 project built with Swift Package Manager, and the plugin ships no `Package.swift`.
   - The app already decodes with Apple's Vision, the same kind of on-device detector.
   - Revisit if Vision misses real scans at a bar, or the plugin ships SPM support.
5. **Later, by plan:**
   - **GlitchTip or Sentry** error tracking, when the in-house reports and the ops endpoint aren't enough, or before a pilot bar. The app sends nothing to a third party today.
   - **Workbox** for the service worker, when offline handoff is verified (it stays off by AGENTS.md).
   - **k6** load tests, with the Postgres migration. Never against the live site.

## Tonight, set up by each manager (2026-12-11, user request)

- **Customize** on the Tonight page opens an editor above the live page, which shows the draft as it changes:
  - each section (Needs you, The rush, Money tonight, People, Rounds per 15 minutes) can be shown or hidden and moved up or down;
  - each tile in it can be hidden, as can last week's line on the chart;
  - "A wait is slow after" 5, 10, 15, 20 or 30 minutes (it was fixed at 10);
  - Roomy or Compact tiles;
  - **Save**, **Reset to default**, **Cancel**.
- Saved to the manager's account, so it follows them to every device. The server checks it: every section once, known tiles only, 1–120 minutes, a known density. The owner sign-in and the local app have no account settings, so it is kept on that device.
- **Payments to check can't be hidden.** That money's outcome isn't known yet (AGENTS.md). With Needs you hidden, it still shows when there is any.
- Tests:
  - `accounts.test`: save, read back, other settings kept, reset with null, six bad layouts refused.
  - `tonight-custom.spec`: hide, reorder, compact, reload, reset; with Needs you hidden, a lost capture still shows.
- Mutation check: dropping the always-shown rule fails `tonight-custom.spec`.

## Every undo lives in History (2026-12-11, user request)

_Superseded in part: the 2-minute limit below is gone; see "Undo: no clock" above._

- No undo button on the Making screen any more, so a stray tap during a rush can't undo work.
  - After a hand-off the toast says "Handed off. Wrong guest? Undo it in History for 2 minutes."
  - After a batch is marked made: "2 Espresso Martini made. Wrong? Undo it in History for 2 minutes."
- **History** now shows a "Just marked made" box at the top, with **Undo** for each batch for 2 minutes. Hand-off undo stays on each round's row, as before.
- A drink already made no longer un-makes on a second tap in By customer. The tap says "Already made. To undo it, open History." Each round being made has **Not made…** in History, which lists its made drinks; tapping one puts it back on the list.
- Rule changes recorded:
  - `bar-history.spec` no longer uses the undo bar.
  - `bar-batch.spec` undoes from History.
  - `bar-lanes.spec` expects the new hand-off toast.
- New test: a second tap doesn't un-make a drink; History does.
- Mutation check: restoring the tap toggle fails the new test.

## Marquee lights on big tips at checkout (2026-12-11, user request)

- The 25% and 30% tip buttons, a typed tip of 25% or more, and the Big tip note now wear chasing marquee bulbs, like the big tipper's pickup code. 18%, 20% and No tip don't.
- Each edge is its own row of bulbs moving clockwise, so they stay round on the wide note. The ring is masked to the edge, so the labels keep their contrast.
- Reduced motion stops the chase; the bulbs stay.
- Tests: `big-tip.spec` checks which buttons have the moving lights, and a new test checks reduced motion.
- **Not verified:** Safari/WebKit rendering of the masked ring. The pickup code's ring uses the same mask.

## "Being made" and "ready" feel different (2026-12-11, user request)

| | Being made (a bartender took the round) | Ready |
| --- | --- | --- |
| In the iPhone app | two quick medium taps and the glass clink | a success buzz, then two heavy thumps, and a rising bell |
| In a browser (Android) | vibrate 40-120-40 | vibrate 250-120-250-120-500 |
| Notification title | "Sam is making your order" (was "Sam has your order") | "Your drinks are ready" |
| iPhone notification sound | `making.wav` (the clink) | `ready.wav` (the bell, twice) |
| Browser notification | short double vibration | long vibration; it buzzes again when it replaces "being made" and stays until the guest sees it |

- The sounds are made by `scripts/notification-sounds.mjs` from the same recipes the web app plays, and are added to the iPhone app's resources. Until a new app build carries them, iOS plays its default sound (Apple's rule for a missing file), so nothing breaks.
- Rule changes recorded: `app-notifications.test` and `black-and-feedback.spec` now expect "is making your order". `ios-native.spec` now expects two MEDIUM taps and no success buzz when the round is claimed, then one success buzz and two HEAVY thumps when it is ready.
- Tests: `service-worker.test` checks the two browser vibration patterns; `app-notifications.test` checks the two sounds.
- Mutation checks: the claim using the success buzz again (`ios-native.spec` fails); both notices using the ready sound (`app-notifications.test` fails).
- **Not verified:** on a real iPhone or Android phone. The sounds need a new TestFlight build.

## Sign in with Face ID (passkeys) (2026-12-11, plan item)

Design: `docs/superpowers/specs/2026-12-11-passkeys-design.md`.

**What a guest or staff member sees**
- **Account → Face ID & passkeys → Add Face ID** (Touch ID on a Mac, "a passkey" elsewhere). Up to 10 per account. Each is named after the device and shows when it was added and last used. Each can be removed.
- **Sign in with Face ID** on the sign-in screen. It needs no email: the phone offers the passkeys it has for this site. "Keep me signed in" works as it does with a password.
- The iPhone app already lists the site under `webcredentials`, so the same passkey works in Safari and in the app.

**Rules (server)**
- `@simplewebauthn/server`, pinned to 13.3.3. Verification is required (Face ID or passcode, not just a tap). Attestation: none.
- Challenges are random, stored only as a hash, live 5 minutes and work once.
  - A sign-in challenge is tied to the browser that asked for it by an HttpOnly, SameSite=Strict cookie.
  - An add challenge is tied to the signed-in account.
- **Adding a passkey needs the account password.** An account with no password (Apple or Google sign-in) must have signed in within the last 15 minutes. A phone left signed in can't be given a new way in.
- The signature counter must go up when the phone keeps one. The update is compare-and-set, so two sign-ins racing on one counter can't both pass.
- Passkey sign-in failures count toward the same per-address lockout as passwords.
- Deleting the account deletes its passkeys. Nobody can remove another account's passkey.
- The owner's sign-in and demo mode don't have passkeys: the demo refuses all five routes.
- Signing out on the Account page no longer leaves the next sign-in on that page (found by the browser test).
- **Independent review fixes:**
  - A password reset removes every passkey on the account, as it already signed every device out.
  - Google or Apple proving the email of an account nobody had confirmed removes its passkeys. Someone who signed up with another person's email can't keep a way in.
  - A Google or Apple account adds its first password only within 15 minutes of signing in, the same rule as for adding Face ID. Before this, a stolen session could set a password and use it to add a passkey.
  - Not changed: removing a passkey needs no password, so a stolen session could remove one. That locks nobody out, because the password still works.
  - **Closed 2026-12-11 (review nit):** removing a passkey now also signs out every other device that passkey signed in (a lost phone). Each sign-in records which passkey opened it (`user_sessions.passkey_id`, added on start like the other late columns); the device doing the removing stays signed in, and password, Google and Apple sign-ins are untouched. The toast says so. Test: `passkeys.test` "removing a passkey signs out the other devices it signed in, and nothing else". Mutation checks, each caught: the sign-in not recording its passkey; the remover signed out too; no sign-ins ended; every sign-in ended.

Tests:
- `test/passkeys.test.mjs` (13), with a software authenticator (ES256, a hand-built "none" attestation). It covers:
  - add, then sign in;
  - a replayed challenge, another browser's challenge, no cookie, wrong origin, wrong host, unknown challenge;
  - no user verification, on add and on sign-in;
  - a counter replay, and two sign-ins racing (one wins);
  - the password rule, the 15-minute rule, signed out, the owner, another user's add challenge;
  - removing another account's passkey, account deletion, the same passkey on two accounts;
  - demo refusal, a malformed response, the lockout;
  - a reset or a Google sign-in taking back an unconfirmed account removes passkeys; a first password needs a recent sign-in.
- `test/browser/passkeys.spec.mjs` uses Chromium's virtual authenticator. It adds Face ID on the Account page, signs out, signs in with it alone, removes it, and checks the removed passkey no longer opens the account.

Mutation checks (each broke a test, then restored):
- no browser binding;
- a reusable challenge;
- an add challenge not tied to the account;
- no counter compare-and-set;
- removing any account's passkey;
- no 15-minute rule;
- no password to add;
- sign-in without verification;
- add without verification;
- demo reaching passkey sign-in;
- no lockout count;
- passkeys kept after a Google takeover, after a reset, and a first password without a recent sign-in.

**Not built / not verified**
- Not tried on a real iPhone (Safari or the app) or a real Android phone. Face ID itself can only be checked on a device.
- No email to the account when a passkey is added.
- A passkey can't create an account: it is added to an existing one.

## Full-screen scanner, and the pickup QR one tap away (2026-12-11, plan item, owner decisions)

Built from the bartender strategy §7 (`docs/superpowers/specs/2026-12-11-bartender-app-strategy.md`).

**Bartender**
- **Scan fills the screen.** Its own `<dialog>`: the camera edge to edge, a big square, the bar's name at the top, **Close** and **Torch** (only where the camera has a light) at the top, **Keep scanning**, **123 Number** and **Aa Last name** at the bottom (56–64 px).
- **More reads in bad conditions.**
  - Every camera frame is read (`requestVideoFrameCallback`, a 100 ms timer where there is none); a frame that comes while one is being read is skipped.
  - jsQR (iPhone Safari, iPad) alternates the whole picture at 720 px with the middle half at full resolution, so a small QR a hand away still has enough pixels.
  - The camera is asked for 1920×1080 and continuous focus where it offers it.
  - Hints: after 4 s "Tilt their phone a little: glare hides the code"; after 8 s "turn their brightness up, or tap Number".
- **Hit feedback.** A heavy haptic, a glass clink (synthesised: four bright partials, two touches), and the square flashes green. The guest's phone plays the same clink and buzz when their round is claimed.
- **Keep scanning** (remembered per device, off by default): the claim or hand-off sheet slides up over the camera, and scanning resumes when it closes. The same code still in view is ignored until it has been out of sight for 2 s. Misses and wrong-bar codes are shown over the camera.
- **What a scan opens, new:**
  - my round, all made: the hand-off sheet;
  - my round, still being made: Making, By customer, scrolled to its ticket and highlighted;
  - my round with payment still checking: a red "Don't make or hand it off yet";
  - a round already handed off: "Already handed off at 23:42 by you".
  - A tab closes the scanner and opens the tab.
- **123 Number.** A 3×4 keypad (72 px keys) and the five order colours. Matches the end of the number (numbers keep growing, so guests read the last digits), among waiting rounds and my own open rounds. A keyboard's digits and Backspace work too. Picking a waiting round opens its claim without the QR's token, so a scan-only bar still asks for the QR there.

**Guest**
- **Show QR floats** on the menu and tab screens while a round waits to be claimed (My orders already shows it). One tap opens the QR full width on a white sheet, with the bar's name above it in large type. The QR is fetched then if the guest never opened My orders.

**Rule change, recorded:** `qr-robust.spec` used to expect "already claimed this order" when a bartender rescanned their own round. The strategy replaced that: it now opens the round's ticket. The test now checks for the highlighted ticket and By customer. Scanning another bartender's round still says who claimed it.

Tests:
- `test/browser/scanner.spec.mjs` (5):
  - full screen at 390×844 with 56 px controls; Keep scanning claims two guests from one camera session; clinks counted;
  - a 2-pixel-module QR in a 1920×1080 frame reads through the centre crop;
  - the keypad (taps, keyboard, colour, 72 px keys);
  - torch and continuous focus;
  - the guest's floating QR with the bar name, full width.
- `camera-scan.spec` "Type the code instead" is now "Find by last name" (same check).

Mutation checks (each broke a test, then restored): centre crop off; the scanner always closing on a read; no clink; no pause for the same code still in view.

**Not built / not verified**
- The torch in the iPhone app: WKWebView's camera has no torch control; it needs a native `RoundsDevice` method.
- "Transfer to me" from a scan of another bartender's round. The message names who has it.
- A shorter pickup code in the QR (fewer, bigger squares). That needs a server change.
- Real phones in a dark bar. Checked with Chromium's fake camera only.

## Comps: a manager's credit for a guest's next round (2026-12-11, plan item, owner decision)

The owner put comps in the manager's part. Built as designed in the spec §5.

- **Give and take back.** On a guest's page: **Give a comp** ($0.01–$100, a reason, 1–90 days, 30 by default). One open comp per guest per bar. **Comp waiting** shows it, with **Take back**. Manager only; every grant, use and revoke is a journal event.
- **Using it.** The guest's next checkout at that bar takes it off the drinks. The guest sees "Comp from the bar −$X" in checkout and on the receipt. Tax is on what they pay (`subtotal − comp`); the tip is on the full price; the total never goes under $1.00 (the comp shrinks to fit). `money.comp` is stored with the round's money, and the database's balance check includes it.
- **Ledger.** Merchant sales are booked net of the comp, so the books still balance to the cent.
- **Freed if the round never charges** (hold failed or expired, voided, capture failed). Held, not open, while the payment is still settling, including an unknown capture, so a second comp can't be given on top.
- **Refunding a drink on a comped round** gives back what the guest paid for that drink: its price less its share of the comp (largest remainder, so the shares add up exactly) plus tax on that. The manager's dialog shows the same amount.
- **Not at a Toast close-out bar yet** (`comp_unavailable`), and a bar can't switch to Toast close-out while comps are open (`comps_open`): the Toast sheet has no comp line.

Routes: `POST /api/guests/comp`, `POST /api/guests/comp/revoke` (manager), `GET /api/comp` (the guest's own). All are in the tenant-isolation route list.

Tests: `test/comps.test.mjs` (8, one a fast-check property over prices, tax, tips, fees and comps: the comp never above what's available or the subtotal, the total never under $1.00 when comped, and the comp the largest that keeps that rule), a Toast-bar test in `test/closeout-service.test.mjs`, and a browser test in `test/browser/guest-disputes.spec.mjs` (give, see it at checkout, pay exactly that, refund the comped drink).

Independent review found two bugs, both fixed with a failing test first:
1. A drink refund on a comped round refunded the full drink price plus tax, ignoring the comp, so the guest could get back more than they paid for it. Now each drink's comp share comes off.
2. A comp on a round whose capture was requested or unknown counted as neither open nor held, so a manager could give a second comp. Now any round not yet captured or never charged holds it.

The full suite also caught a startup race I added: the balance trigger was dropped and recreated outside a transaction, so two processes opening the same database at once could fail with "trigger already exists" (`test/domain.test.mjs`, the three-worker race, failed 2 of 6 parallel runs). It is now replaced inside the same `BEGIN IMMEDIATE` transaction as the other triggers; 18 of 18 parallel runs pass.

Mutation checks (each broke a test, then restored): ledger not netting the comp; comp not freed on a failed round; $1.00 minimum removed; held-comp guard removed; tax on the full subtotal; held comp ignoring `capture_` states; drink refund ignoring its comp share.

**Not verified:** comps with real Square (the sandbox contract run wasn't repeated); comps at a Toast close-out bar (refused by design until the Toast sheet carries them).

## Manager "Tonight" page, guest tools and guest disputes (2026-12-11, plan item, owner decisions)

Built from `docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md` §1–2, phases 1–3, and the owner's
answers: disputes have no time limit and managers review them; blocking a guest and comps belong to the manager.

**Tonight (opening page)**
- `dashboard()` returns a read-only `tonight` block for this bar and business date, in whole cents:
  - **Needs you**: payments to check, guest problems, held rounds, tab requests waiting over 5 minutes, POS not synced. Shown only when non-zero, in amber or red.
  - **The rush**: waiting to claim (with the oldest wait), being made, ready but not picked up, average order-to-hand-off.
  - **Money**: sales (captured tonight), tips, refunds, open tabs held.
  - **People**: bartenders with rounds and average time, and VIPs here tonight.
  - **Trend**: a sparkline of rounds per 15 minutes since the night began, with the same stretch last week as a grey dashed line. Each slot has a hover title, and there is a text summary.
- Manager tabs are now Tonight, Orders & guests, Close out, Menu availability, Preferences, Advanced. The old six bookkeeping numbers moved to Advanced (with Sync and the event log).
- **Test change:** simple-screens now looks for "Payments to check" under Advanced, not on the first page. That is where the number lives now; the assertion itself is unchanged.

**Guest tools (managers only, this bar only)**
- `POST /api/guests/search`: find a guest by code word, round number (`#12`), last name or name. LIKE wildcards are escaped.
- `POST /api/guests/record`: one guest's page, with:
  - rounds, each with its timeline and refunds;
  - tabs, notes and disputes;
  - remakes, VIP and block.
- `POST /api/guests/note`: append-only notes. Triggers refuse edits and deletes.
- `POST /api/guests/block`: a reason is required. A blocked guest gets `403 guest_blocked` on checkout and on opening a tab ("order at the counter"). Open rounds and tabs carry on, and every change is an event.
- **Remake**: `POST /api/orders/:id/remake` (served rounds, a reason required) creates a ticket.
  - Bartenders see it at the top of Making and mark it made (`GET /api/remakes`, `POST /api/remakes/:id/done`).
  - No money or POS change.
- **Refunds by drink or tip**: `refund()` also takes `lineId` (drink plus its tax) or `part: 'tip'`.
  - The server computes the cents; an amount sent with them must match.
  - One refund per drink and one for the tip (a failed one may be retried).
  - An optional reason goes on the event.
  - The existing rules still hold: operation key and retry reuse, refundable balance with pending reserved, grants and per-shift limits.
  - The browser keeps the full request (drink, tip, reason) durably, so a retry reuses it.

**Guest disputes ("Something wrong?")**
- On any charged or handed-off round in My orders, with **no time limit**, the guest picks one of:
  - wrong drink;
  - never got it;
  - charged twice;
  - something else.
  They can add a note.
- `POST /api/orders/:id/dispute`. Only the round's own guest can open one, and asking again returns the open dispute (one open per round, unique index).
- Managers on iPhone get a push (APNs). The problem shows under Needs you and on Orders & guests, with the round's age.
- `POST /api/disputes/:id/close` sets the outcome (refunded / remade / no action) and an optional note that only managers see.
  - The guest sees "A manager is looking at this", then the outcome.
  - Bank chargebacks stay in the existing `disputes` table.

**Tests**
- `test/guests.test.mjs` (7):
  - search, at this bar only;
  - append-only notes;
  - block on checkout and tabs;
  - disputes with no time limit (400 days later), and that the manager's note never reaches the guest;
  - remake moves no money;
  - drink and tip refunds in exact cents, once each, with idempotent retry and a conflict;
  - Tonight sums.
- Tenant isolation lists every new route: another bar and every wrong role are refused.
- `test/guests.test.mjs` also has the review-fix test (8 in all).
- `test/browser/guest-disputes.spec.mjs` (2): the full flow on three phones (guest raises it, manager refunds the drink, has it remade and closes it, bartender remakes it, guest sees the outcome), and a blocked guest's message.

**Mutation checks (all caught)**
- No block on checkout.
- A drink refunded twice.
- A guest found across bars.
- A drink amount not checked.
- A dispute closed from another bar.
- The manager's note leaking to the guest.

**Independent review (fresh agent, did not write the code): three findings, all fixed with tests first**
1. A typed amount and then the same drink by line refunded that drink twice (capped by the balance, but still twice).
   - After a refund by amount, a drink or tip refund is refused (`typed_refund_exists`).
   - The guest page then offers only "Refund an amount".
2. A manager could close a problem as "refunded" (or "remade") when nothing was refunded (or no remake was asked for), and the guest was told so. Now `outcome_not_done`.
   - The earlier dispute test now asks for the remake before closing as remade. That is a rule change, not a looser assertion.
3. A remake did not end the 2-minute undo, so a round could be undone and handed over twice.
   - A remake now sends the hand-off to the POS.
   - `unserve` refuses while a remake exists (`remake_open`).

Each fix was mutation-checked (guard removed: a test goes red).

Noted, not changed: a bartender's `per_order` refund limit caps each refund, not the round's running total (as before).

**Menu: tap a drink's name for more (plan item)**
- A drink's name is a button with `aria-expanded`. It opens the full description (unclipped), its options ("Choose: Rocks or Frozen"), its category and its price. Tap again to fold it. Focus stays on the name.
- `test/browser/menu-about.spec.mjs`.

**Not built yet**
- Lead grants for guest tools (spec §2 permissions). Guest tools are manager-only for now.
- Search by card last 4: the simulator and our records don't keep it.
- Notes stay when a guest deletes their account. Orders keep the guest's name as a financial record already.

## History, undo hand-off, and bartender permissions (2026-12-11, plan item, owner decisions)

Built from `docs/superpowers/specs/2026-12-11-bartender-app-strategy.md` §8–9 and the owner's answers:
- a 2-minute undo window, with an audit trail for the manager;
- bartender refunds only if the manager grants them, with the manager's limits;
- 86 is a grant.

**Server**
- `POST /api/orders/:id/unserve` puts a served round back to `ready`. It is refused unless all of these hold:
  - the caller is the round's bartender, a manager, or has the `undo_others` grant;
  - it is within 2 minutes of the hand-off;
  - it is version-fenced;
  - the capture is confirmed with no refund;
  - the guest has not confirmed;
  - it is not a tab;
  - it is not on an issued or entered close-out.
  It writes `round_unserved` (who, served by, seconds after). Money, payment state and the ledger are untouched.
- **POS rule change.** The per-order POS hand-off (`pos_serve`) is no longer queued at hand-off. It is queued when the
  undo window ends (worker), or earlier when the guest confirms or a refund starts (the hand-off goes before the
  refund). So an undone hand-off never reaches the POS, and nothing sent has to be taken back (POS requests are never
  deleted). `force` does not shorten the window. Reconciliation no longer expects the POS to show a round served while
  its hand-off is still inside the window.
- `GET /api/orders/:id/events` returns a round's timeline. It is open to its bartender, a manager, or the
  `history_all` grant, and is venue-scoped.
- `staff_grants` table, `GET/POST /api/grants`. Grants: `refund` (optional per-order and per-night limits in cents),
  `eighty_six`, `undo_others`, `history_all`.
  - Set by managers only, for a bartender of that bar.
  - Every change is a `staff_grant_set` event.
  - Removed with the staff member and with account deletion.
- Refunds and 86 accept a bartender with the grant.
  - Refund limits are checked inside the refund's transaction. The night's total counts this bartender's refunds
    requested that business date, pending included, so two at once can't pass it.
  - Without the grant the answer stays 403 `forbidden`, as before.
  - A retried refund key replays without counting twice.
- The manager dashboard gains `grants`, and `undos` (the last 24 h: who, which round, served by, seconds after, a count
  per person).

**Screens**
- Bartender lane bar: New · Scan · Making · Tabs · **History**. History lists tonight's rounds, mine by default and the
  whole bar with the grant. Each row has:
  - the time, identity, last name, what happened, the total and the payment chip;
  - **Undo hand-off · m:ss left** while allowed;
  - **Details**: the drinks, money and the timeline from the journal;
  - **Refund**, with the grant;
  - "86 a drink" folds open, with the grant.
- After Hand off, an undo bar for 8 s: "Handed off GREEN 1 to Okafor · Undo".
- Manager → Overview: **Undone hand-offs**, with a count per person (amber at 3 or more).
- Manager → Preferences: **Bartender permissions**, per bartender: refunds (limits in dollars), 86, undo others'
  hand-offs, whole-bar history.

**Tests**
- New `test/undo.test.mjs`: U1–U4 (money untouched, own event, owner/window/confirm/refund/version rules, one winner of
  two, POS waits out the window, refund ordering, the audit list, timeline access).
- New `test/grants.test.mjs`: P1, P2 (per-order, per-night, two at once, replay), P4/P5.
- A close-out case is in `closeout-service.test.mjs`.
- New `test/browser/bar-history.spec.mjs`:
  - undo from the bar and from History;
  - the timeline;
  - the manager's audit and permissions;
  - a bartender's refund refused over their $5 limit.
- Mutation checks, each caught:
  - no window;
  - no owner check;
  - no refund grant check;
  - no per-night limit;
  - POS hand-off queued at once.
- **Changed tests, stated:**
  - `load-fixes` "every unsynced POS record": guests now confirm receipt, so the hand-off is queued under a frozen
    clock. The assertion is unchanged.
  - `tenant-isolation` lists the new routes. Its account-action scan now skips order sub-routes, which it already
    lists.
- `npm test`: 435 tests, 434 pass, 1 skip. Browser: 100/100. Service worker v43.

**Not built (later):**
- "Ask a manager" approval requests;
- line-by-line refunds with server-computed cents;
- the Lead preset;
- History for older nights (managers keep Orders & refunds).

## Making, By drink: tiles, batches and undo (2026-12-11, plan item, owner decision)

Built from `docs/superpowers/specs/2026-12-11-bartender-app-strategy.md` §6. The owner chose By drink as the default.

**What the bartender sees**
- Making opens on **By drink**. The switch reads By drink | By customer; "By round" is now "By customer". The choice is
  kept per bartender on that device.
- Each drink and option is one tile:
  - a big count, the name, and the option as a ◆ badge;
  - the oldest wait with a bar that turns amber at 3 min and red at 6 min;
  - "+N waiting to claim" when unclaimed rounds also contain that drink. Those drinks are not counted.
- Tiles are oldest first; a tie goes to the bigger count. Only paid rounds still being made count. Two tiles across on a
  phone.
- Tapping a tile opens the batch sheet:
  - who each drink is for (colour, number, last name, × n), oldest first;
  - a big − / + stepper that starts at all of them;
  - one "Made N" button. Lowering N marks the oldest N.
- **Batch lock.** The sheet's drinks are fixed when it opens. Drinks that come in while it is open show as
  "+N new came in · Add to batch" and are only added on that tap.
- Made N sends one existing `prepare` call per drink, each on that round's latest version. If a round changed mid-batch
  (refunded, transferred), it is named in the sheet ("… changed. Not marked; the rest are made") and the others stand.
  A lost connection stops the batch and says so.
- After Made, an undo bar shows for 8 s ("2 THE Espresso Marini made · Undo"). Undo sends "not made" for exactly those
  drinks: a new action with its own event, nothing deleted.
- Rounds that are fully made sit under "Ready to hand off (N)".
- No server change: this uses the existing prepare route.

**Tests**
- New `test/browser/bar-batch.spec.mjs`:
  - tiles, counts, order and the two-across layout at 390 px;
  - Made 2 of 3 marks the oldest two;
  - undo restores exactly those;
  - a full batch sends the round to Ready;
  - the By customer choice survives a reload;
  - drinks arriving while the sheet is open are offered, not added;
  - a round refunded mid-batch is named and skipped.
- Mutation checks, each caught by a failing test:
  - Made N marks the newest instead of the oldest;
  - no batch lock;
  - undo sends nothing.
- **Flow change in existing specs.** Specs that tick one round's drinks, open its More menu or look at its ticket now tap
  "By customer" first (`app`, `bar-lanes`, `bar-lookup`, `break-fixes`, `ios-native`, `service-exceptions`).
  `qr-robust` checks for the claimed round's tile instead of its ticket. No expected result changed.
- `npm test`: 424 tests, 423 pass, 1 skip. Browser suite: 98/98.
- Service worker cache v42.

**Not built yet (later phases of the plan):**
- tab requests inside tiles;
- a one-call batch route on the server;
- the "N ready" sticky bar and the Ready lane;
- iPad three-across tuning beyond the auto-fill grid.

## Clearer checkout: one page, numbered steps, name required (2026-12-11, user request)

The user found checkout confusing. Name and tip used to sit in the bag, and the review page repeated them.

**What changed**
- The bag only lists drinks and the estimate, then "Check out your round" and "Next: your name, tip and payment."
- On a phone, the floating bar reads "Check out · 2 drinks · $X ›" and goes straight to checkout.
- Checkout is one page with four numbered steps: 1 Your round (Edit), 2 Your name, 3 Tip your bartender, 4 Pay with.
  The total and one big pay button come last.
- The demo pay button reads "Place demo order · $X". The Square labels are unchanged.
- A signed-in guest's pickup name is filled in from their account name: the first word, then the rest. This applies on
  a hosted server and not for the owner.
- Names typed at checkout are kept when the guest goes back to the menu.

**Rule change**
- The first and last name are now required at checkout. A missing field turns red, the box around the step turns red,
  an alert says why, the cursor moves to the field, and nothing is sent.
- Before this, a round could be placed with no name. The server still accepts a round without names, for API clients and
  older app versions.

**Tests**
- New `test/browser/checkout.spec.mjs`:
  - a missing last name turns red, blocks the order and sends nothing; typing clears the red, and the order carries both names;
  - a typed name survives going back to the menu.
- `accounts.spec` and `ios-app.spec` now check that the account name (email account and Apple account) is filled in.
- Specs that typed names or picked a tip in the bag now do it on the checkout page. Specs that placed nameless rounds now
  type a name. These follow the flow change; no expected result changed, except `simple-screens`, which checked "No name
  added" and now checks that the name field is empty and required.
- Mutation checks:
  - name check always passing: the new checkout test fails;
  - account prefill off: the `accounts` and `ios-app` tests fail.
- `npm test`: 424 tests, 423 pass, 1 skip, 0 fail. Browser suite: 95/95.
- Service worker cache v41.

**Not verified:** the Square card form inside the new layout on a real phone (covered here by the Square test double).

## The user's account is stored durably (2026-12-11, user request)

The user asked to confirm that their Google account on the live site is stored properly.
- Their account is in the R2 replica of `sessions.sqlite`: Google sign-in, email verified, one active sign-in. It was
  checked by restoring the replica into the container, reading it, and deleting the copy. The email is not recorded here.
- Render was restarted. Litestream's logs show the restore at start and replication resuming.
- A labelled test account (`rounds-durability-check-<time>@example.com`) was created, the service restarted, the test
  account signed in again (200), and was then deleted.
- The user's account was still present, unchanged, after both restarts.

## WebKit: two ring arcs stayed dim after the sign lit (2026-12-11)

The WebKit lane (iPhone and desktop Safari engines) found the header sign 10/12 lit after 5 s, with every animation
finished. WebKit sometimes held a `steps()` animation on its 20% flicker frame instead of the last frame. Chromium never
did.
- The lit state is now the base style.
- Animations fill backwards only (dark during their delay), so nothing depends on a held last frame.
- The sequence test in `demo-mode.spec` and the launch test in `iphone-safe-area.spec` pass unchanged.
- The WebKit lane is the check for the fix itself, since the container has no WebKit.
- Service worker cache v40.

## Smart "Rounds to claim" order, set by the manager (2026-12-11, user request)

The user asked for "a smart ranking system configurable by the manager. Big tippers/VIPs first then people who have been
waiting the longest." Design: `docs/superpowers/specs/2026-12-11-claim-ranking-design.md`.

**The rule (`src/claim-ranking.mjs`).** A VIP or big tipper gets a **head start** of a few minutes. The list is sorted as if
they had ordered that much earlier, and a VIP who tips big gets both head starts.
- Head starts are capped (VIP ≤ 15 min, tip ≤ 10 min). Anyone who has waited longer than that beyond a VIP is still ahead,
  so nobody is skipped forever.
- The server ranks the list, so every bartender's phone shows the same order.
- Ranking only orders the list. Payment, ownership and claim rules are unchanged.

**Manager controls.** Preferences → "Rounds to claim":
- smart or first come, first served;
- VIP head start (default 5 min) and big-tip head start (default 2 min);
- the big-tip threshold (default 25%);
- the VIP list, with Remove.

"Mark VIP" / "Remove VIP" sit on each order in Orders & refunds. VIPs are per bar (`venue_vips`). Only guests who have
ordered or opened a tab at that bar can be marked, and only by a manager. Marking and unmarking are journaled, and deleting
an account removes its marks. Staff lists carry `vip` and `queue: { position, headStartMinutes, reasons }`; guest views
carry neither. Bartenders see a purple "VIP" chip and stripe next to the existing "Big tip" chip.

**Tests.**
- `test/claim-ranking.test.mjs` has 3 tests:
  - the rule;
  - VIPs per bar, refusals, guest privacy, settings validation, journal, claimed orders drop out, account deletion;
  - HTTP 403 for a bartender.
- `test/browser/claim-ranking.spec.mjs`: a manager marks a VIP, the bartender list reorders, first come, first served
  reorders it again, and settings save.
- Mutation checks, each making a test fail:
  - no head start: 2 fail;
  - ranking given to guests: 1 fails;
  - the "ordered here" check off: 1 fails.
- Rule change: `big-tip.spec` "with big tips switched off" now also sets the manager's big-tip head start to 0. Big tips
  rank by the manager's setting even when the guest-facing big-tip lights are off. Its assertions are unchanged.
- Two guards caught real gaps on the first run, and the code was fixed, not the tests:
  - `load-fixes`: a list item must equal the single-order read. The ranking moved into the order view, which works it
    out from all of the bar's waiting rounds. Each list computes it once.
  - `tenant-isolation`: every route must be listed. `/api/vips` was added, pointing at its scoping tests.
- A second mutation check on the move: ranking fields for guests fail the test.
- Runs: `npm test` 424 tests, 423 pass, 1 skipped, 0 fail. Full browser suite 93/93.
- Not verified: WebKit lane and live check, pending deploy.

## "Order a round" first, and the guest hears who claimed their order (2026-12-11, user request)

**Start page.** The user kept tapping "Start a tab" when they meant to order. After picking a bar that runs tabs, "Order a
round" is now one big filled button (136 px). "Start a tab instead" sits below an "or" divider as a smaller outlined choice
with a one-line description. A bar that runs tabs only shows the tab as the main button.
- `demo-mode.spec` checks the layout at 390 px: the round button comes first, is at least 1.4× taller and is fully on
  screen, with at least 40 px before the tab.
- Mutation check: giving the tab the primary style fails it.

**Claim notice names the bartender.** When a bartender claims an order, the guest's phone still vibrates (`cue('claimed')`).
The push notice (APNs and web push) and the in-app toast now say "Samantha has your order". Only the first name the bar
entered for that bartender is used; local and demo bartenders show as "Bartender A/B". The owner account and unknown ids
stay "Your bartender".
- Guests see `bartenderName` on their own orders; staff views don't get it.
- `app-notifications.test` has a new test. The existing title assertion changed from "Your bartender has your order" to
  "Bartender A has your order". That is a stated rule change, as is the toast text in `black-and-feedback.spec`.
- Mutation check: a name lookup that always returns null fails the new test.

**Runs.**
- `npm test`: 421 tests, 420 pass, 1 skipped, 0 fail.
- Full browser suite: 92 tests, 91 passed. The one failure was a race in `accounts.spec`, also present on 9a13df0: the
  test navigated away before sign-out had finished, which cancelled the request that ends the session. The test now waits
  for the sign-in screen first, as a person would. No assertion changed. After the fix, `accounts.spec` passes 6/6.

## Two made-up bars, a house menu and multi-bar safety (2026-12-11, user request)

The user asked to replace the real bar the prototype used (Small Victories) with a fake one, "Boston O’Connor’s", plus a
second, "Fitzpatrick’s"; to load them with a generic menu; to make adding bars easy; to hunt for bar-switching glitches;
and then: "a drink ordered at bar 1 must never be registered at bar 2 … several redundant features".

**Registry (`src/venues.mjs`).** One list of bars (id, name, neighborhood, time zone, starter menu, `fictional`). Everything
else keys off it: domain catalog seeding, sessions, the bar picker (`src/bars.mjs`, sample bars marked), sign-in options,
demo mode (now switchable between the two bars), the stand-alone demo pages, the Toast simulator's name, the CLI and the load
scenario. `renamedVenues` maps `small-victories` → `oconnors`: old links, QR codes, saved choices and settings open
O’Connor’s, and at start the server moves staff, invites, sessions, guests' home bar, bar settings, push and app devices and
Square connections to the new id. Orders, tabs, events and close-outs are immutable and stay under the id they were written
with (the live site holds simulation data only; anything open there under the old id stays under it).

**House menu (`src/house-menu.mjs`).** A generic Boston college-bar menu in integer cents; the first ten items are the
"usuals". The prototype's menu (which names a real bar's drinks) is now only a test fixture, picked by
`ROUNDS_TEST_MENU=fixture`, which `node --test` (via `NODE_TEST_CONTEXT`) and `playwright.config.mjs` set; the crash test
passes it to its child server. Labels say "House menu" instead of "Prototype menu".

**Demo guests (`src/demo-patron.mjs` `barDrinkPicker`).** About 80% of demo drinks are the ten usuals, weighted so the top
one sells ~10× the tenth, so a crowd scanned in the demo shows big same-drink batches. Used by the demo world's sample
patrons and the stand-alone demo pages.

**Glitches found and fixed while hunting.**
- A signed-in guest's basket (and pending checkout state) was saved per person, not per bar: a round built at one bar showed
  up in the other bar's checkout. Device storage is now per bar (`accountKey`, `sessionKey`, `catalogKey`).
- Local and demo sessions and the cached menu were shared by every bar; after a switch the previous bar's menu showed until
  the new one loaded, and a matching menu was never cached for the new bar.
- A scanned seat code was remembered without its bar and could be attached to a tab at the other bar.
- A checkout or tab key reused at another bar would have been treated as new (a second order and hold).
- `domain.mjs` had two `flushNotices` methods (the earlier one was silently replaced). Fixed in a7fe388.

**Multi-bar safety layers** (`docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md`). Server-scoped sessions (existing);
the page names its bar on every request and a session for another bar is refused (`WRONG_BAR`); per-bar device storage and
seats; pickup and tab QR codes carry their bar and another bar's code is refused by name before lookup; a key used at one bar
is refused at another; payments run from the order's recorded bar and a Square location can't be shared (existing);
database triggers refuse events, payment operations, POS requests, tab operations, tab orders and close-out lines filed under
a bar other than their record's.

**Tests.** `test/venues.test.mjs` (10): registry, house menu sanity, both bars seeded and ordering with the real starter menu
(worker with `ROUNDS_TEST_MENU=house`), legacy id, two bars isolated over HTTP (menu, 86, pause, orders, claim, cancel,
dashboard), the rename migration, layers 2, 5 and 8, and the demo drink mix. `test/browser/bar-switching.spec.mjs` (3): basket,
sessions and menu stay with their bar (local and signed in), and another bar's pickup code is refused by name with nothing
charged. Mutation checks, each fails its test: layer 2 off (1 fail), layer 5 orders off and tabs off (1 each), the payment
trigger's condition off (1), the wrong-bar scan check off (1), the per-bar basket key reverted (signed-in test fails: the
basket showed at Fitzpatrick’s).

**Rule changes in tests (stated, not to go green).** Fixture venue id `small-victories` → `oconnors` and its name in every
test; the bar directory now has two sample bars, so the first not-on-Rounds bar is `bars[2]`; the pickup QR text now ends
with the bar id; the menu label is "House menu".

**Runs (2026-12-11, Linux cloud container, Node 24.23.0).** `npm test`: 420 tests, 419 pass, 1 skipped (no Litestream binary), 0 fail. Full browser suite (Chromium): 92 tests, 89 passed and 3 failed on the first run (the bar-list assertion, a rule change; and an offline reload that found no bar without the server's list, fixed by remembering the device's last bar); those specs plus bar-switching re-run: 16/16 passed. Demo build: 0 warnings.

**Not verified / limits.** The simulated Toast is one restaurant for every bar: before live POS writes each bar needs its own
POS connection (live POS writes stay off). Hosted sessions still fall back to the default bar when a request names none
(layer 2 catches a mismatch). Notification deep links don't yet carry the bar. Not seen on a real iPhone.

## Logo in Safari, and diagnostics Claude can read alone (2026-12-11, user request)

The user saw no neon glow and a beer that stopped part-way on the website (iPhone Safari). The goal for diagnostics: a cloud session finds any fault from one command, with no manual digging by the user.

**Logo.**
- Cause, confirmed in WebKit on CI before the fix: Safari ignores CSS `filter: drop-shadow()` on SVG child elements (no glow: 0.31 lit share vs Chromium 0.9), and the `scaleY` pour with `transform-box: fill-box` stopped at 71% full.
- Fix (`public/index.html`, `public/styles.css`): SVG `<filter>` glows referenced by `filter: url(#…)`, and the pour is an SMIL-animated `<clipPath>` rect with the same steps and timing. Reduced motion jumps to the end. `test/browser/demo-mode.spec.mjs` now reads the clip height (same meaning: the mug is full at 3 s and 8 s).
- After: WebKit iPhone 0.808 lit, desktop Safari 0.812, Chromium 0.802; the beer full in all three.

**WebKit lane (`.github/workflows/browser-check.yml`, `scripts/browser-check.mjs`).** Playwright WebKit (iPhone 15 and desktop Safari) plus Chromium, on every push to `main`/`main-h84f36` that touches `public/` or `src/`, once a day against the live site, and on demand with a URL. It screenshots the logo at 0.4, 1.6 and 4.5 s, measures the glow and the pour, and records page errors, console errors, failed requests, CSP blocks and the app's own reports. Results go to the `ci-reports` branch (`browser/<branch>/` or `browser/live/`: `summary.md`, `report.json`, screenshots) and as annotations on the commit. Against the live site the app's reports are answered locally, so the check adds nothing to the live logs.

**App capture (`public/app.js`), added to the earlier reporting.**
- Also reports CSP blocks, files that fail to load (scripts, styles, images, fonts), `console.error` calls (text only), and service-worker registration failures.
- Every report carries the device: OS and version, browser or "Rounds app" and version, viewport, pixel ratio, Home Screen or not, reduced motion, online; and the server's deployed commit.
- Self-checks 15 s after load: the stylesheet applied, fonts loaded, the neon filters present, the logo beer full, the workspace finished loading, and the service-worker cache matches `sw.js`. Each failure is reported as kind `check`. A `visit` record ("opened; checks ok" or "N failed") is sent at most every 6 hours per version, so we can see which devices and versions are in use.
- A server error's request id is attached to the app's report of that failed call.

**Server (`src/server.mjs`, `src/diagnostics-store.mjs`).**
- Every 500 gets a request id, in the response body and in one `SERVER ERROR {json}` log line (method, path with ids as `:id`, code, scrubbed message and 6-line stack). The demo build does the same in the browser console.
- App reports and server errors are stored in `data/diagnostics.sqlite` (30 days, 20,000 rows), replicated by Litestream with the other databases.
- `GET /api/ops/errors` returns them, newest first, filtered by `since`/`until` (ISO or `30m`, `24h`, `7d`), `source`, `world`, `kind`, `install`, `ref`, `requestId`, `limit`. It needs `Authorization: Bearer <ROUNDS_OPS_TOKEN>`; without the setting it is a 404. Wrong tokens spend the ops rate limit. `ROUNDS_OPS_TOKEN` is set on Render (by name only here).
- `/api/health` adds `commit` (from `RENDER_GIT_COMMIT`) and `startedAt`.

**One command: `node scripts/diagnose.mjs [--since 24h] [--install ID] [--ref CODE] [--request ID] [--kind KIND] [--world real|demo|local|all] [--json]`.** It prints health and the deployed commit, the last Render deploys, the stored reports grouped with counts, phones, versions and devices, the devices in use, a Render log search (which still works when the server is too broken to store anything), and the latest WebKit check from `ci-reports`. Keys come from the environment's saved Render secret and the service's settings and are never printed.

**Tests.**
- `test/client-errors.test.mjs` (13, 5 new): device fields and request ids kept, odd values dropped; stored reports readable only with the ops token, filters and bad times; 404 without a token; a forced 500 has a request id in the body, the log line and the store, and the app's report of it is found by the same id; the store is bounded by rows and age and survives a restart; a phone whose clock is wrong is listed at the server's receive time (its own time kept as `phoneAt`; mutation check: back to the phone's time fails 1 test).
- `test/browser/client-errors.spec.mjs` (3, 1 new): a blocked script, a missing image, a logged error, a 500 with a request id and a half-full logo beer each arrive as their own kind, with the device, and no name or email reaches the log.
- The route-list guard listed `GET /api/ops/errors` with its reason. The restore-drill test now includes `diagnostics.sqlite`.

**Runs (2026-12-11, Linux cloud container, Node 24.23.0).** `npm test`: 410 tests, 409 pass, 1 skipped, 0 fail. Full browser suite (Chromium): 88/88 passed. WebKit CI run 48830768166: no problems in any target.

**Not verified.** Not seen on a real iPhone. Playwright WebKit is close to Safari but is not Safari itself. Native crashes and TestFlight feedback still need an App Store Connect fetch job.

## App error reports and Diagnostics (2026-12-11, user request)

Without a Mac there is no Safari inspector for the iPhone app's web view, so the app reports its own errors to the server, and Render keeps them in its logs.

**What changed.**
- **Endpoint.** `POST /api/client-errors` (`src/server.mjs`; checks in `src/client-errors.mjs`; a copy in `demo/browser-api.mjs`).
  - Signed in or not; 1–10 errors per request; unknown fields are dropped.
  - Every string is scrubbed again on the server: emails, long tokens, card-length numbers, `key=value` secrets and query strings removed; messages clipped to 300 characters, stacks to 8 lines.
  - Limits: 30 a minute per address, 12 per install (429 with Retry-After).
  - With a valid session only the role and bar are logged, never the person.
  - One stdout line per error: `CLIENT ERROR {json}`, with `world` real, demo or local. The stand-alone demo logs to the browser console.
- **App (`public/app.js`).**
  - Catches page errors, unhandled rejections (not ordinary 4xx answers), server calls that fail (status 0 or 5xx; ids in the path become `:id`), and native failures: push registration and `registrationError`, camera, the Vision QR reader, Sign in with Apple, haptics.
  - Scrubs the same way before sending. Keeps the last 20 on the device. Batches and deduplicates, at most 10 a minute, `keepalive`, flushes on pagehide.
  - Sends the app version and build (`App.getInfo`), service-worker cache name, platform and a random install id.
- **Diagnostics.** Account → On this phone → Diagnostics, or press and hold the version in the footer (new: "App 1.0 (57)" or "Web v35").
  - Shows the app and cache versions, app vs browser, iOS version, notifications, camera, online state, server health and mode, role and bar (no names), and the last 20 errors.
  - **Copy** gives plain text. **Send to support** logs the same text with a 6-character reference code.
- **Skills.** The ios-without-mac skill's `references/debugging.md` has a new section 9 for web-view shells. The ios-release skill says where all this lives, how to read `CLIENT ERROR` lines from Render's log API without printing the key, and the order of checks when a bar reports a problem. It now also describes the stored-certificate signing.
- `public/sw.js` cache is now v35. The footer's payment line is found by class (`.footer-mode`) instead of `span:last-child`.

**Tests.**
- `test/client-errors.test.mjs` (8):
  - scrubbing (an email, a token, a card number, a query string never reach the log);
  - field checks, size (413) and malformed bodies;
  - per-install and per-address limits;
  - role and bar only when signed in;
  - hosted = real, demo session = demo;
  - the stand-alone demo copy.
- `test/browser/client-errors.spec.mjs` (2):
  - a forced error and rejection reach the server log scrubbed; the long press opens Diagnostics, which lists them; Send to support logs a reference code;
  - with a faked iPhone shell, a 500 and a push `registrationError` are reported with version 1.0, build 57.
- The route-list guard in `test/tenant-isolation.test.mjs` failed on the new route as designed. The route was added to its list with the reason it is safe.
- **Mutation checks.** With email scrubbing turned off, 4 tests failed. Logging the user id and dropping the demo tag failed 2. Both were restored.

**Runs (2026-12-11, Linux cloud container, Node 24.23.0).** `npm test`: 405 tests, 404 pass, 1 skipped, 0 fail. Full browser suite: 87/87 passed.

**Not verified.** Not seen on a real iPhone (that needs a TestFlight build). Native crashes (the app process dying) and TestFlight tester feedback are not covered: they need an App Store Connect fetch job. There is no SQLite store or manager screen for reports yet; they live only in Render's logs, which keep a limited history on the current plan.

## Bartender screen for speed and wet hands (2026-12-11, user request)

Design: [2026-12-11-bartender-ui-design.md](superpowers/specs/2026-12-11-bartender-ui-design.md). Front end only: no server rule, route or money path changed.

**What changed.**
- **Lanes.** The bartender screen is three lanes:
  - **New:** the big Scan, guests' drink requests, rounds to claim;
  - **Making:** my rounds;
  - **Tabs.**
- **Phone and iPad portrait (under 900 px).** One lane at a time, with a bar at the bottom: New, Scan, Making, Tabs, each with a count. 900 px and up shows New as a column beside Making or Tabs.
- **The lane follows the work.** After a claim it goes to Making. After the last hand-off it goes back to New. A scanned tab opens Tabs. A missed scan opens the code search in New.
- **One main button per round.**
  - Each drink is a full-width row: tap it when it's made, tap again to undo.
  - The round then shows **All made** (marks the rest, one prepare call per drink on the version the last call returned), and then **Hand off**.
  - Report issue and Transfer moved under **More**.
- **Whole rows are buttons.** A waiting round's row opens the claim confirm; a tab's row opens the tab. Requests have two big buttons, **Can't make it** and **Poured**. Inside a tab, drinks are a grid of big tiles.
- **Sizes.** Every bartender target is at least 56 px tall; the main buttons and the check rows are 64 px. On phones, confirm dialogs open as bottom sheets.
- **Kept.** The ID box, the confirm before a capture, the hand-off check, the scan as the biggest thing in New (≥100 px), and every aria label tests and screen readers use.

**Tests.**
- New `test/browser/bar-lanes.spec.mjs` covers 390, 820 and 1280 px:
  - measures every button, search box and check row on the bartender screen and in open sheets (none under 56 px);
  - checks the bar is pinned to the bottom and the sheet opens at the bottom;
  - checks the lane switches after a claim and after a hand-off;
  - checks All made, then Hand off, and that the server shows the round served with every drink prepared;
  - checks there is no sideways scroll.
- `service-exceptions.spec` opens More before Report issue. That is a navigation change only; its assertions are unchanged.
- The size check failed first on two 52 px buttons (By round/By drink and More); they were fixed to 56 px.
- An earlier rule (the scan is the biggest thing on a phone, ≥100 px, in `demo-mode.spec`) failed while Scan lived only in the bottom bar. The big scan was put back at the top of New rather than changing that test.

**Not verified.** Not tried on a real wet phone at a bar. No change to swipe gestures, sounds per lane, or a locked bar mode (left for later in the design).

## Self-service tabs and bar Preferences (2026-12-11, user request)

Design: [2026-12-11-self-service-tabs-and-preferences-design.md](superpowers/specs/2026-12-11-self-service-tabs-and-preferences-design.md) (invariants S1–S7, the brainstormed preferences, and what was left for later).

**Guest flow: no bartender tap to open a tab.**
- A seat or table code (`/?venue=…&spot=bar-7`) opens Rounds straight on Start a tab. The tab remembers the seat.
- With "Guests order onto their tab from their phone" on (the default), the guest orders from the menu on their tab.
- Each drink is a **request**: it holds its room under the hold (S1) but is charged only once a bartender pours it (S2).
- At close, including the last-call auto-close, a request nobody poured is dropped (`removed_by = 'tab-close'`) and never charged.
- The guest can cancel a request that hasn't been poured. A poured drink comes off only through staff.

**Bartender.**
- The Tabs board starts with "Drink requests", oldest first ("Maya · Bar 7"), with **Poured** and **Can't make it**.
- Poured asks for the ID box first, once per guest, unless IDs are checked at the door.
- Turning a request down tells the guest and charges nothing.
- The tip still goes to whoever poured the most (S5).

**Manager → Preferences** (new tab). Bar settings moved here from Overview. Each one is enforced by the server:
- **ID check:** the bartender per guest, or at the door/wristbands. Door mode removes the ID box from claim, handoff, tab drinks and pours, and the event records `eligibilityConfirmed: 'door'`. The guest's in-app 21+ confirmation always stays.
- **Rounds:** order-ahead rounds on or off (a tabs-only bar); rounds or requests waiting per guest (1–5, was a fixed 3); scan-to-claim; whether bartenders can hand off rounds (managers always can).
- **Tabs:** on/off, phone ordering, saved cards, the walk-out 25% close (off: the tab waits for last call), hold, last call, grace.
- **Seats and tables:** 0–60 of each. On the hosted app, a printable QR for each (`GET /api/venue-qr?spot=`).
- **POS and tax:** unchanged.

**New in the code.**
- Routes `POST /api/tabs/:id/order` (the guest) and `/pour` (staff), also in the demo.
- Columns:
  - `tabs.spot`;
  - `tab_lines.requested_at`, `poured_at`, `poured_by`, guarded by the trigger `poured_once`;
  - ten `venue_config` columns.
- The shell cache is v33.

**Tests.**
- `test/self-service-tabs.test.mjs` (21 tests):
  - S1–S7;
  - each preference;
  - seat validation;
  - guest and venue boundaries;
  - the auto-close;
  - a fast-check property: the capture equals the poured drinks and fits the hold.
- `test/browser/self-service.spec.mjs`: scan → open → order → pour / turn down → close; Preferences at 390 px.
- Tenant-isolation routes include the two new actions.
- Rule changes in existing tests: none. The browser specs that saved settings from Overview now open Preferences first.

**Independent review.** It found two defects, both fixed test-first:
- A guest's own request was clearing their picked tip and the walk-out ask. Ordering and cancelling restarted the 15-minute wait, and a turned-down request cost the guest their chosen tip (25% instead). Now only a pour clears them (S4).
- Phone requests were still accepted while the bar was paused. They are now refused (`venue_paused`).

**Mutation checks.** All 21 broken guards turned a test red:
- the S1 reserve;
- the S2 drop at close;
- the S5 tip owner;
- the S4 repick on a pour;
- no repick on a request;
- the door ID check, both ways;
- phone ordering, the request cap and rounds per guest;
- scan-to-claim, hand-offs, tabs-only, saved cards and walk-out close;
- a guest removing a poured drink;
- the pause;
- the spot range;
- the `poured_once` trigger;
- a pour after closing.

**Runs.** `npm test`: 397 tests, 396 pass, 1 skipped, 0 fail. Browser: 82/82. The tabs spec's saved-card test now counts the tab's lines, not every "Vodka soda" on the page, because the guest's order menu lists it too.

**Not verified.** Printing seat codes from the hosted app (a manager signed in on the live site); push notices for requests on a real phone.

## The user's calls on the round's policy questions (2026-12-11)

1. **Claiming without the pickup code stays an honor system.** No change.
2. **A refunded served drink keeps Rounds' fee.**
   - Refunds of a served round, and of every tab, now send no application fee to Square, so the bar bears the whole refund. This is a rule change; the fee-split spec is updated.
   - A round refunded before it was served still gives back Rounds' share as before.
   - Test: `square-connect`, "a served round refunded in full keeps Rounds' share". Mutation check red.
3. **Only the owner can waive a close-out where Toast disagreed** (`owner_required`).
   - An invited manager can still run the close-out, and can waive a night where Toast couldn't be reached.
   - On the screen, the Waive button is disabled for a manager, with a note.
   - Local and demo managers count as the owner.
   - Test: `accounts`, "only the owner waives a close-out with a Toast discrepancy". Mutation checks (server and domain) red.
4. **Refunds after a Square account switch** (the user left this to us).
   - Rounds now records which Square account each payment was taken on.
   - A refund of a payment from the bar's previous account is refused up front (`refund_other_account`), with a pointer to that account's Square Dashboard. Nothing is sent and nothing is left half-done. Before, it was sent with the new account's token and declined.
   - Payments from before this change aren't recorded and behave as before.
   - Test: `square-connect`, "a refund of a payment taken on the bar's previous Square account is refused up front". Mutation checks red.

## Fix-all and a game-the-system round (2026-12-11, user request)

### The three open decisions, fixed

Each item below is a **rule change**. The tests that described the old rule were updated to the new one, and each change says so in a comment.

- **The 25% walk-out close now needs the guest asked first.**
  - The bartender taps "Guest left? Ask them to close". The guest's phone gets a notice: "pick your tip in Rounds within 15 minutes, or it closes with a 25% tip". Their tab screen shows the same message.
  - Only after 15 minutes does the bartender get "Guest left: close at 25%". Before that the server refuses: `ask_guest_first`, then `walkout_wait`.
  - Asking again doesn't restart the clock. A tip the guest picks meanwhile wins, and the tab closes at it straight away. A tab with no drinks still closes at once and charges nothing.
  - New: route `POST /api/tabs/:id/ask` (also in the demo) and column `tabs.left_asked_at`.
  - Tests whose subject wasn't the walk-out now have the guest pick the same 25% tip, so their amounts are unchanged.
- **One wrong-password count per account.**
  - Sign-in and the account pages (change password, delete account) now count against the same account (`identity.lockKey`).
  - A stolen cookie no longer adds 10 extra guesses.
  - A name with no account is counted the same way, so the lock reveals nothing about which names exist.
  - A password reset clears the count.
- **The hosted site no longer accepts the old `rounds_account` cookie.**
  - It clears it instead, and never moves it to `__Host-rounds_account`. This closes the session-fixation path.
  - A browser signed in before the rename signs in once more.

### Game-the-system round

Three read-only testers ran locally, none against the live site:
- **guests** (~90 attempts and 14 fuzz seeds), scripts in scratchpad `game-guest/`;
- **staff and bars** (47 attempts), scripts in `game-staff/`;
- **app and infrastructure** (~40 attempts), scripts in `game-infra/`.

No critical or high finding. No card data was reached and nothing was captured that shouldn't have been.

**Fixed.** Each has a test, and a mutation check where noted.

- **A tip picked before drinking dodged the walk-out rule** (guest), and **a drink slipped on after the guest asked to close** (staff).
  - A drink added after the guest picked a tip now clears the pick, so the guest picks again for the new total and gets a notice.
  - It also clears a walk-out ask, so the guest gets their 15 minutes for the new drink.
- **The age check ran only in the page.** `POST /api/orders` and `POST /api/tabs` now refuse a guest account that hasn't confirmed it is 21 or older (`AGE_REQUIRED`).
- **Served drinks could be removed so the tab closed with nothing charged and no Rounds fee.**
  - A bartender can now remove a drink only within 10 minutes of adding it (a mistake). After that only a manager can.
  - The bartender's screen says "A manager can remove it".
- **A tab's tip went to whoever closed it.** It now goes to the bartender who poured the most of it, by price; the first to pour wins a tie.
- **"Live payments need replicated storage" only checked that `LITESTREAM_BUCKET` was set.**
  - `deploy/start.sh` now sets `ROUNDS_REPLICATING=1` only for the server it starts under Litestream, after the restore.
  - `replicatedStorage()` requires it.
- **iPhone CI.**
  - Split into job `build` (every branch, no secrets, checkout without a stored token) and job `testflight` (main only, GitHub Environment `testflight`).
  - The key path is passed only to the two steps that use it.
  - **The user should give that environment required reviewers and limit it to `main`.** Until then, an edited workflow on another branch could still read repository-level secrets.
- **App and Docker hygiene.**
  - The unused `@capacitor/browser` plugin was removed from the app.
  - `.dockerignore` now leaves out `.claude/`, `data/` and SQLite files.

**Mutation checks (all red, then restored):**
- walk-out: no ask, no wait, re-ask restarts the clock, no notice;
- password lock: account page on old key (check and count), login keyed by the typed name;
- legacy cookie: fallback put back, clearing dropped;
- tip repick off, ask surviving a drink;
- removal window off;
- tip to the closer;
- age check off (orders), age check off (tabs);
- bucket name alone.

**Also fixed:**
- **Route pattern.** The tab route pattern didn't list `ask`. The browser test caught it. The route-coverage test now checks that the URL pattern accepts every tab action.
- **Flaky property test.** A fast-check tab property failed whenever it picked a menu item priced over the $500 maximum hold. Since break round 1 that refusal is `tab_at_max`, and the test now expects that code in that case.

**Not changed: product decisions for the user.**
- A bartender can claim an order without its pickup code (the guest says the word aloud). They can see tips before claiming, and can transfer an order to a colleague without the colleague's consent.
- A full refund of a served order returns Rounds' whole fee.
- A manager can waive a close-out that had a Toast discrepancy. It stays visible in close-out history and the event log, but not in reconciliation. Should only the owner be able to waive?
- After a bar switches Square accounts, refunds of old orders go out under the new account's token and are declined.

**Accepted or defense in depth.**
- Per-address limit on starting Apple/Google sign-in. A tighter limit would make blocking a bar's Wi-Fi easier, not harder.
- APNs device tokens can be re-registered by another account. Tokens are secret, so this needs a leak first.
- A hold voided outside Rounds is caught by reconciliation (`tab_hold_state_mismatch`) and capped at the hold, not refused at the pour.
- GitHub actions and the Docker base image are pinned by tag, not by digest.
- The app uses the onrender.com host name, not a domain the user owns.

**Independent review** (a fresh reviewer that didn't write the code) found no correctness or money-safety defect.
- It confirmed the walk-out check runs in the same fenced transaction as the close.
- It confirmed the auto-close at bar close still uses the guest's tip or 25%, as the tabs spec says.
- It confirmed the age gate leaves demo and local no-account mode alone.

It raised one older gap, now fixed: the account pages counted a wrong password only after the slow hash check, so a burst of parallel guesses from a stolen cookie could all be checked. They now count first, like sign-in, and give the count back when the password was right. There is a new test, and the mutation check went red.

Residual items it noted:
- `main-h84f36` builds no longer reach TestFlight; only main does.
- Setting `ROUNDS_REPLICATING=1` by hand defeats the storage check, but only the user sets env vars.
- A bartender's 10-minute fix window still allows a drink served and removed within it. The event log records who removed it.

**Re-run (after the policy calls):** `npm test` 376 tests: 375 pass, 1 skipped, 0 fail. Browser suite 80/80. iPhone CI: `build` passed, `testflight` skipped off main (the status script now counts a skip as expected).

## Five break rounds (2026-12-11, user request)

Five rounds, each on one area:
1. Tabs and saved cards
2. Accounts and boundaries
3. Notifications and the app
4. Square
5. Screens and HTTP

Fresh read-only testers made the attempts: about 250 scripted ones, plus about 18,000 fuzz requests. Every run was local; none went to the live site. Round 3 was done in the root session. Each fix had a failing test first, then a mutation check (guard broken, test red, restored). No money was lost or double-charged in any attempt.

- **Round 1, tabs (`tab-cards`):**
  - Deleting an account now removes the saved card on its open tab. Before, a bartender could still place a bigger hold on it.
  - Past the $500 hold cap the bartender gets `tab_at_max` ("close it and open a new one"), and the guest is no longer asked for room no hold could give. **Rule change:** one test asserted `tab_limit` there.
  - A tab that closes while its top-up is out answers `tab_not_open`.
- **Round 2, accounts (`accounts`, `rate-limits`):**
  - Junk staff and invite ids get 404, not 500.
  - A removed bartender replaying their used invite gets `INVITE_USED`.
  - Emails are compared in NFC, so "é" spelled two ways is one account. A stored address in decomposed form would need re-saving; none are known.
  - Names that draw nothing, or only reorder text, are refused. Direction overrides and private-use characters are dropped.
  - Signing out with both cookie names ends both sign-ins.
- **Round 3, notifications (`app-notifications`, `service-worker`, browser `sign-in.spec`):**
  - Signing out in a browser drops its Web Push subscription.
  - A browser subscription that changes hands, account deletion and "sign out other devices" drop queued notices. Staff removal also forgets a manager's browser alerts.
  - The service worker links only to pages of this site, and order notices keep their own tag.
- **Round 4, Square (`square-webhooks`, `square-connect`):**
  - Finished refunds and disputes never go back to an earlier state, so a late, older webhook can't hide a lost chargeback or an outside refund.
  - A disconnect stops using the account before revoking it, then checks for money in flight again, so no hold is placed while it is under way.
  - Two bars can't use one Square location.
  - A location-less event is recorded only for a payment Rounds made.
- **Round 5, HTTP (`http`):** an oversized body gets 413 with `Connection: close` (also checked up front from Content-Length), so the client's next request isn't reset. A client that hangs up mid-request is no longer logged as a server failure.
- **Mutation survivors:** none in these rounds. One draft fix was withdrawn: refusing any reconnect when no connection row is left would also lock out the bar's own account. The disconnect fix removes the race that could leave no row.
- **Held:**
  - Tab races, caps and faults: 48 tax/hold combinations, two service instances on one database, and lost responses.
  - Sessions, invites, OAuth state and demo isolation.
  - Refund and capture idempotency and the live-payment gates.
  - Double taps send one request; no overflow at 390 px.
  - Markup injection through menu, staff, account and tab names.
  - Zero 5xx across the fuzz runs.
- **Re-run** (2026-12-11, Linux cloud container, Node 24): `npm test` 362 tests, 361 pass, 1 skipped, 0 fail; browser suite 80/80.
- **Not changed, for a decision:**
  - A bartender can close any tab at 25% with `defaultTip: true`.
  - The login and account-endpoint password locks count separately.
  - The legacy `rounds_account` cookie fallback stays until 30 days after the rename.

## iPhone app: notifications, cues and phone features (2026-12-10, user request)

**Keys, 2026-12-11.**
- **Render:** `APNS_KEY_ID` and `APNS_PRIVATE_KEY` were set from the user's uploaded key file, by API, values never printed. After the redeploy, the server logged `APP NOTIFICATIONS: on (APNs).` Not yet verified: that this key has APNs enabled at Apple (no device token to test with).
- **GitHub:** the user added the App Store Connect secrets to the `testflight` environment. The `build` job passed. The first `testflight` run (48807775374, from main) stopped at "Check the App Store Connect setup": Apple returned 401 for the API key, so nothing was uploaded.
- Later runs: the key passed every App Store Connect check once the user fixed the `.p8`. The script now accepts the `.p8` however it was pasted and trims stray spaces from the IDs (one of them has a line break around it). Push and Associated Domains were turned on for the App ID.
- **Signing:** archiving then failed. Xcode's automatic signing wants a development profile, and the team has no registered iPhones. With the user's permission, the TestFlight job now signs the way the no-Mac iOS skill does:
  - one Apple Distribution certificate, whose private key the first run makes and stores, encrypted with a new `SIGNING_PASSPHRASE` secret, on a `signing` branch;
  - an App Store profile from the API on every run (codemagic-cli-tools 0.73.2).

  The job has `contents: write` only for that one push. The repository is public, so the passphrase must be at least 24 characters.

The user asked for a brainstorm of native features, then for them to be built (to lower App Review 4.2 risk), starting
with haptic and sound feedback on a QR scan. Brainstorm, decisions and design:
[docs/superpowers/specs/2026-12-10-iphone-native-features-design.md](superpowers/specs/2026-12-10-iphone-native-features-design.md).

- **Cues** (`public/app.js`, `cue()`):
  - One buzz-and-tone pattern each for a scan, a missed scan, a charge, a failed charge, a new order (bartender, at most every 5 s), drinks ready (guest), a handoff and a closed tab.
  - Native haptics in the app, `navigator.vibrate` in browsers.
  - Short Web Audio tones, which can be turned off under Account → On this phone.
  - A guest's open screen also says "Your drinks are ready. Show <code> at the bar."
- **App push (APNs)** (`src/apns.mjs`, `src/notice-rules.mjs`, `src/domain.mjs`):
  - The bartender hears "New order waiting", with the waiting count as the badge.
  - The guest hears "Your bartender has your order" (after capture is confirmed), "Your drinks are ready", "Your tab is closed" (after capture) and the bar's closing notice.
  - Each notice is written to `notice_outbox` in the same transaction as the order or tab change, and sent after commit.
  - Retries back off up to 5 attempts within 15 minutes. A device that Apple reports gone is deleted.
  - Device tokens (`POST /api/push/app`, `/api/push/app/remove`) are bound to the person, role and venue that signed in last, with five per person.
  - The demo world never gets an APNs client.
  - Settings: `APNS_KEY_ID`, `APNS_PRIVATE_KEY`, `APPLE_TEAM_ID`. Problems are logged by setting name only.
- **Universal links:** `/.well-known/apple-app-site-association` is served when `APPLE_TEAM_ID` is set. It sends `/auth`, `/api`, `/privacy`, `/support` and `/demo` to the browser.
- **Native** (`ios-app/`):
  - A `RoundsDevice` plugin: full brightness while a pickup code shows (restored in the background), the screen kept awake, the rating prompt after a guest's third handoff, QR reading with Vision (falling back to jsQR) and badge clearing.
  - `@capacitor/push-notifications` 9.0.2, with the token passed on from the app delegate.
  - Push and Associated Domains entitlements. The TestFlight job turns both on for the App ID (`scripts/asc.mjs capabilities`).
  - The cloud simulator compile passed (commit a32e983).
- **Tests:**
  - `app-notifications` (11): tokens, rebinding and limits, no APNs, the guest and bartender flow, a rolled-back change queues nothing, retry/gone/expiry, the tab total, the HTTP/2 sender against a fake Apple (JWT verified), the routes and the AASA file, and the review fixes below.
  - `accounts`: one new test for sign-out-others and staff removal.
  - Browser `ios-native.spec` (4): two phones with cues, notifications, brightness and the rating prompt; notification taps and links stay on this site; Vision scanning; the older-app jsQR fallback.
- **Rule change:** `forgetPerson` now returns `{ pushSubscriptions, appDevices }`. `account-deletion` expects `appDevices: 0`, and the tenant-isolation route list has the two new routes.
- **Mutation checks** (guard broken, test red, restored):
  - Venue filter; person filter; gone device kept; unbinding someone else's phone; token not rebound; no retry; no order notices.
  - Links followed off-site; every role asked for permission on first load.
  - The review fixes: rebind or unbind keeping queued notices; no staff filter; claimed repeated on a declined refund; sign-out-others not wired; `//host` paths followed.
  - One survivor: the staff-removal route cleanup is covered twice, since the send-time staff check already stops the notice.
- **Independent review** (a fresh agent). Fixed:
  - (medium) A queued retry could reach the next person to sign in on the same phone. Rebind and unbind now drop that phone's queued notices.
  - A declined refund re-sent "Your bartender has your order".
  - Removed staff kept getting new-order notices. They are now filtered when notices are queued, and their phones are forgotten on removal.
  - "Sign out other devices" now forgets the person's phones; the phone in hand binds itself again.
  - The bar's closing notice is now queued in the same transaction as the tab change.
  - A same-site link with a `//host` path could move the app's web view off-site. Such links are now ignored.
- **Re-run** (2026-12-11, Linux cloud container, Node 24): `npm test` 353 tests, 352 pass, 1 skipped, 0 fail; browser suite 79/79.
- **Not verified:** nothing has reached a real iPhone yet. Delivery, badges, sounds, Vision speed, brightness restore, universal links and the rating prompt need a TestFlight build and the APNs key. Apple never shows the rating prompt in TestFlight. Builds run straight from Xcode use Apple's development push service, which this server does not call.

## iPhone app, first build (2026-12-10, user request)

`ios-app/` is a Capacitor 9 app that shows the live site, plus native Sign in with Apple, haptics, status bar, splash
and icon. It is built and uploaded to TestFlight by `.github/workflows/ios.yml` on a GitHub-hosted Mac, because the user
has no Mac. Details and limits: [ios-app/README.md](../ios-app/README.md).

- **Server:**
  - `POST /auth/apple/native/start` and `/finish`. The state is bound to the web view by the existing `rounds_signin` cookie and stored as provider `apple-native`, so a web state cannot finish a native sign-in, or the other way round.
  - Apple's code is exchanged with `client_id` set to the bundle ID and a client secret signed for it, with no redirect URI. Audience and nonce are checked.
  - `/api/sign-in-options` gains `appleNative`. `APPLE_BUNDLE_ID` overrides the default `com.roundsdrinks.app`.
  - `/privacy` and `/support` pages fill in their contact from `ROUNDS_SUPPORT_EMAIL`, with a fallback when it is unset. The footer links to both.
- **Site in the app** (`window.Capacitor` present):
  - The Apple button calls the native sheet; Google sign-in is left out.
  - Apple Pay and Google Pay tiles are left out, so only Square's card form shows.
  - Toasts trigger haptics.
  - In a browser nothing changes.
- **Tests:**
  - `accounts`: native Apple sign-in; refusals for a missing binding, wrong audience, wrong nonce and a web state; the same Apple account reaching the same user; off when Apple is not set up; bundle ID setting.
  - `legal-pages`: the two pages.
  - Browser `ios-app.spec`, with the native bridge stood in: the in-app sign-in screen, native sign-in through to checkout without wallets, haptics, cancel, and a browser unchanged.
  - Mutation checks went red: audience set to the Services ID; finish reading web states; the missing-state guard removed.
- **Independent review** (a fresh agent; no account takeover, CSRF or state, nonce or binder bypass found). Fixed:
  - The Swift plugin now keeps its controller, ignores answers from any other controller, and refuses a second sign-in while one is open.
  - Native `/finish` is rate-limited like `/start`.
  - Deleting an account now also deletes its push subscriptions (`forgetPerson`, test `account-deletion`; the mutation that kept manager rows went red).
  - The privacy policy now says saved tab cards stay with tab records, and that Square's checkout form may send Square error reports.
  - The workflow installs with `--ignore-scripts` and no longer cancels a running upload.
  - Left for the user: a GitHub Environment with required reviewers for the signing secrets, and actions pinned to commit SHAs. The workflow cannot set either from here.
- **Not verified:**
  - Nothing has compiled on a Mac yet; the first workflow run is the first compile.
  - Native sign-in against Apple for real; this needs the user's App ID grouped with the Sign in with Apple key.
  - App Review acceptance (guideline 4.2).
  - Apple Pay is not in the app. (APNs push: see the section above.)

## Remaining low/medium security findings (2026-12-10)

From [THREAT_MODEL.md](THREAT_MODEL.md); each fix had a failing test first, then a mutation check (guard broken, test red, restored).

- **7, pickup words (fixed).** Once all 143 single words are held, the next guest gets two different pool words ("Tiger Maple")
  from a random place among ~20,300 pairs instead of a 503. The app says codes in title case. Test: `rate-limits` (the `todo` test,
  now strengthened: enough throwaway accounts on several addresses to hold every single word, then three honest guests each get a
  unique two-word code). **Rule change:** `load-fixes` asserted a 503 after the pool; it now asserts two-word codes there.
  Mutation: no occupied check with a fixed start → red. Screenshot of a two-word pickup at 390 and 1280 px: no overflow.
- **13, headers (fixed).** Hosted cookie is `__Host-rounds_account`; a browser still sending `rounds_account` stays signed in, is
  moved to the new name for the time its sign-in has left, and the old cookie is cleared (remove the fallback 30 days after deploy).
  `Permissions-Policy`: camera for this site only, microphone, location and other devices off (no Chromium console warning). Local
  http keeps `rounds_account`. Mutations: legacy cookie preferred over the new one; no fallback → red.
- **14, storage after sign-out (fixed).** Sign-out, account deletion, a signed-out page load and a sign-in ending mid-use empty the
  IndexedDB workspace; sign-out and deletion also clear `rounds:*` storage keys except the bar. A checkout or refund with an unknown
  outcome keeps only its pending request and key, so its retry reuses the original operation. Browser tests in `sign-in.spec.mjs`.
  Mutations: keep the whole basket; skip the signed-out wipe → red. Service worker cache `rounds-shell-v26`.
- **15, loopback Host (fixed).** With a public host, only that name is answered, except `GET /api/health` with a loopback name
  from inside the container. Four tests that set `Host` through `fetch()` (which drops it) had been relying on the loophole; they
  now use `test/hosted-fetch.mjs`. Mutation: no container-health exception → red.
- **16, forwarded address (configurable, still unverified).** `ROUNDS_PROXY_HOPS` / `ROUNDS_CLIENT_IP_HEADER`, validated at start
  (README). Render's docs were not reachable from here; the threat model has a two-network check for the owner. Mutation: ignore
  the hop count → red.
- **8, shared demo (partly).** At most twelve waiting sample patrons in the demo world. A demo manager can still pause ordering or
  change settings for everyone until a restart.
- **17, sign-up enumeration (open, product decision).** While new password accounts work at once, a sign-up then sign-in probe
  reveals existing emails whatever sign-up answers, so a uniform answer plus a "you already have an account" email would not close
  it. Closing it means holding new password accounts until their email link is clicked. Left as is.
- **Tests (Linux cloud container, Node 24.23.0, container Chromium), after rebasing on the Square-connect work:** `npm test` 300
  tests, 300 pass, 0 fail, 0 todo (the revocation webhook test in `square-connect.test.mjs` also moved to `hosted-fetch.mjs`). Browser suite
  72 of 72 pass.
- **Not verified:** anything on Render (cookie move-over in a real browser on the hosted site, Render's `X-Forwarded-For`, Render
  health checks with a path set), Safari/Firefox handling of the policy header.

## Big tips in hosted demo mode (2026-12-10, user request)

- Hosted demo mode (`ROUNDS_DEMO=on`) now always has big-tip recognition on (25% or more: "Big tip" chip, top of the bartender's list, marquee lights on the pickup code), like the stand-alone demo pages. The real world is unchanged: off unless `ROUNDS_BIG_TIP=demo`.
- Test: `test/demo.test.mjs` (the demo guest's settings carry it, a 25% demo order is flagged, a 25% real order is not). It failed before the change and fails with the change removed.

## Independent review of the Square connect and fee split, and fixes (2026-12-10)

A fresh reviewer agent (no part in writing the code) tried to break the Square connect and fee-split code and found 6 important and 3 minor problems. Fixed, each with a test in `test/square-connect.test.mjs` or `test/ops-alerts.test.mjs` that failed when its fix was undone (mutation-checked, all 8 red):
1. **A full refund made in steps made the bar pay Rounds' fee** (e.g. $21.09 then 10¢ returned only 10¢ of the 94¢). Refunds now come out of the bar's part first; only money past it comes out of Rounds' share. Any split returns all 94¢, and the bar never refunds more than it got. Test: four step patterns.
2. **After the bar revoked Rounds in Square, a different account could take over (or the bar disconnect) with money in flight**, leaving captures stuck. The money-in-flight guard now applies whatever the state; reconnecting the same account is allowed and captures the hold.
3. **A refund after a location change stayed unknown forever.** Square records now match at any location the venue has used (`past_locations`).
4. **Webhooks for earlier locations were dropped after a location change.** The filter accepts any location a venue has used, or a payment Rounds made.
5. **A token renewal racing a reconnect could save the old account's token on the new account.** The renewal write is fenced on merchant and `updated_at`.
6. **The "manager who started it" check never ran on Square's redirect** (the account cookie is SameSite=Strict), so a connect link sent to another merchant would link their account. The state is now bound to a random key in a 10-minute `SameSite=Lax` cookie sent only to the callback path; another browser connects nothing.
7. **A lost chargeback left the bar paying Rounds' fee silently.** The dispute alert's webhook message (operator only) now says "Square kept Rounds' fee on $0.94 on order N"; managers' phones get the dispute without it. Runbook: **Lost chargebacks**.
9. **Disconnect ignored a failed revoke at Square.** Now the account is marked revoked (never used), the manager is told, the operator's `square_connection` check fails, and a retry revokes again.
- **Not changed (finding 8, a product call):** staff and managers still see the guest's "Rounds service fee 99¢" line on a tab or order (what the guest pays). The 94/5 split is never shown. `excludedCustomerFees` in the close-out draft API is not displayed anywhere.
- Also added at merge: the `square_connection` alert check (revoked, revoke failed, or not renewed for 8 days).
- **Live sandbox run (2026-12-10, the hosted site, single sandbox account, real Square sandbox API):** owner sign-in; order with `cnon:card-nonce-ok` held at Square for the exact total (APPROVED, no app fee in single-account mode); bartender claim captured first (COMPLETED); prepared, served; partial refund went unknown, then settled through Square's webhook and lookup; bartender refund refused (403); rest refunded; refund past the total refused (422); Square shows the full total refunded; tab opened on a hold, drink poured, tip, closed: Square captured 1,488¢ from the lowered hold; ledger balance 0; reconciliation clean; Square webhooks recorded (`payment.updated`, `refund.created`, `refund.updated`); no fee field in the manager dashboard. Connected-bar mode (OAuth, app fee) is not live yet: it needs `SQUARE_SANDBOX_APPLICATION_SECRET` and `ROUNDS_TOKEN_KEY` on Render and a second sandbox seller.

## Each bar's own Square account; Rounds' fee split off (2026-12-10)

User decisions: the fee goes to the user's Square account and the rest to the bar; the bar must not pay anything because of Rounds' fee; managers are not shown the fee; the bar keeps Square's normal online card rate on its own share. Design: `docs/superpowers/specs/2026-12-10-square-connect-fee-split-design.md`.

- **Connect:** Manager → Payments, staff & QR → Connect Square (Square OAuth, code flow). `src/payments/square-connect.mjs`: single-use 10-minute state bound to the venue and manager; tokens encrypted with AES-256-GCM (`ROUNDS_TOKEN_KEY`, venue bound in); active USD card locations only; Apple Pay registered for the bar with its token; renewal every 7 days, reported after 8; disconnect, location change or account switch refused while money is in flight (`moneyInFlight`); `oauth.authorization.revoked` webhook stops the bar's payments at once.
- **Payments:** `SquarePayments` takes `connections`: each venue's operations use only its own token and location; a bar that is not connected is refused before anything reaches Square (`payments_not_connected`).
- **Fee:** `roundsShare(total)` = 94¢ (99¢ less 5% for Square's processing on it), at most 60% under $5. Sent as `app_fee_money` on holds and captures; a tab closing below its hold lowers amount and fee in one UpdatePayment; the refund that completes a full refund returns Rounds' share; partial refunds are the bar's. Stored in the operation's parameters, so a retry sends the same fee. The internal ledger still books the 99¢ fee line as before; Square's own reports show the 94/5 split.
- **Removed:** the close-out sheet's "Rounds service fees … stay out of Toast" line (managers are not shown the fee).
- **Rule change (user decision):** live mode now needs `SQUARE_APPLICATION_SECRET` and `ROUNDS_TOKEN_KEY` and refuses a direct `SQUARE_ACCESS_TOKEN`/`SQUARE_LOCATION_ID`. The two assertions in `test/square-provider.test.mjs` that pinned the old live settings were changed for this reason; nothing else was weakened.
- **Tests:** `test/square-connect.test.mjs` (9): fee arithmetic; settings; the whole connect → pay → capture → partial and full refund → disconnect path over HTTP against a fake Square with two Square accounts; tab hold and lowered capture; revocation over a signed webhook; state expiry, single use and manager binding; tokens not movable between venues; renewal; per-venue isolation. `test/fake-square.mjs` gained OAuth, multiple accounts and app fees.
- **Mutation checks (caught):** no app fee; no "not connected" check; reusable state; venue not bound into the encryption; fee taken on a partial refund; any manager may finish; account switch with money in flight. Survived (harmless): dropping the separate fee-reset check when a tab is lowered, because the fee is always sent with the lowered amount.
- **Not verified:** a real Square sandbox OAuth connection (needs `SQUARE_SANDBOX_APPLICATION_SECRET`, the redirect URL in the console, and a second sandbox seller account to act as the bar), real `app_fee_money` deposits, Square's response to `app_fee_money` on UpdatePayment for a lowered tab, and the Apple Pay domain registration API.

## Square webhooks and Apple Pay domain checked live (2026-12-10)

The user registered the sandbox webhook subscription and the Apple Pay sandbox domain; both settings are on Render.

- Square's subscription lists `https://roundsdrinks.onrender.com/api/webhooks/square`, enabled, with `payment.updated`, `refund.created`, `refund.updated`, `dispute.created`, `dispute.state.updated`.
- Square's "test event" API, sent once for each of the 5 types: the live endpoint answered 200, so it accepted Square's real signature. Unsigned and wrongly signed posts get 403.
- Square's test events come from Square's own sample location, so the server acknowledges them and records nothing (by design). Recording for our own payments is covered by `test/square-webhooks.test.mjs`.
- `/.well-known/apple-developer-merchantid-domain-association` is served live: 200, text/plain, 9098 bytes (same as the Render setting).
- **Not verified:** Apple's Verify button in the Square console (user), and Apple Pay paying in Safari on an iPhone or Mac (headless Chromium can't show Apple Pay).

## Data safety: crash injection, disk full and a restore drill (2026-12-10, plan item 4)

- **Crash injection** (`test/crash.test.mjs`, 4 tests). The real server (`node src/server.mjs`, simulator payments, temp data folder) is SIGKILLed at the worst moments, found by holding SQLite's write locks from the test: after a capture, a checkout hold or a tab hold is journalled but before the provider has it, and after the provider applied it but before Rounds wrote down the answer. A restart inside the dead process's 60 s lease leaves the operation alone, the round stays `capture_requested`/`held` (prepare and serve refused, no drink on an opening tab) and a guest retry returns the same round and operation. A restart a minute later (test clock helper `test/helpers/clock-offset.mjs`) recovers the operation with the **same key and parameters**, the provider holds exactly one charge, and the load test's money invariants (`scripts/load/invariants.mjs`) plus per-operation ledger balance pass.
- **Disk full** (`test/disk-full.test.mjs`, 8 tests). SQLite's real SQLITE_FULL (a page limit on the server's own connection, aimed at one write by a temp trigger) during order placement (orders, lines, payment operation, journal), while recording a capture (ledger, journal, POS outbox) and on a claim's journal write. Each request answers a JSON 500 with no SQLite detail, the server keeps serving, nothing is half-written, the worker keeps retrying by lookup without a second capture, and once space returns the same checkout or capture completes exactly once.
- **Restore drill** (`scripts/restore-drill.sh`, `scripts/restore-drill.mjs`, runbook section in `OPERATIONS_RUNBOOK.md`). Restores every database in `deploy/litestream.yml` into a new folder (always `-o`), runs `integrity_check`, prints row counts and a money summary, starts the app on a second copy with simulated payments and Toast and a clean environment, and prints health, dashboard and reconciliation. It refuses a non-empty folder and anything overlapping the live data. `test/restore-drill.test.mjs` (4; the Litestream one runs when `LITESTREAM_BIN` is set): copy path, refusals, a damaged and an unbalanced copy fail, and a `file://` Litestream round trip.
  - **Manual proof with Litestream 0.5.19** (the Dockerfile's version, downloaded from GitHub releases, checksum checked): the server ran under `litestream replicate` to a `file://` replica, took 12 rounds (10 served, 6 partly refunded) and 2 closed tabs, and was stopped once gracefully and once with SIGKILL (3 s after the last write). Both drills passed and the restored summaries (row counts, money, latest write) were identical to the live files.
- **Mutation checks** (each turned tests red, all restored): recovery sending a new key (3 crash and 3 disk-full tests; the same in the tab-hold path fails the tab crash test); a round released at capture request (both mid-capture tests); `transaction()` committing on error (7 of 8 disk-full tests; the eighth fails on its first statement, so nothing could be half-written); the drill's live-folder refusal removed (refusal test).
- **Findings, no code changed:** (1) after a crash a payment stays blocked for up to a minute (the 60 s lease), by design; (2) the app starts and shows a normal dashboard on a damaged `rounds.sqlite`; only `integrity_check` caught it, and `deploy/start.sh` restores without one (Litestream's `restore -integrity-check quick` would stop a bad start; a start-up behaviour change for the owner to decide); (3) a full disk answers a generic 500, not 503 with Retry-After; (4) the Square audit reads only payments Rounds knows, so a whole checkout lost in the last second before a host loss would leave a Square hold Rounds never sees (it lapses on its own; a lost capture on a known order is flagged as a mismatch).
- **Not verified:** a drill against the real R2 replica (no credentials here, never contacted), a real full disk (ENOSPC) or host loss on Render, restore time at production size, Square-mode data through the drill, a kill inside SQLite's own commit (SQLite's guarantee, not exercised). The plan's "Square journal in the main database" part of item 4 is not done.
- **Re-run (2026-12-10, Linux cloud container, Node 24.23.0):** `npm test` 295 tests: 292 pass, 0 fail, 2 todo (security findings 7 and 8), 1 skipped (the Litestream round trip, which passes with `LITESTREAM_BIN` set: 4 of 4). Before this change: 277 pass, 2 todo.

## Monitoring and alerts (2026-12-10, plan item 6)

- **Square connections (added at merge).** A `square_connection` check fails for a bar whose Square connection was revoked or hasn't renewed for over 8 days (tokens stop at 30). Test: the revocation test in `test/square-connect.test.mjs` reads `/api/ops/status`; removing the check turns it red.

- **What.** An operator hears about money trouble without watching the dashboard.
  - `GET /api/ops/status` for an uptime monitor, only with `ROUNDS_OPS_TOKEN` (32+ characters; else 404). Needs `Authorization: Bearer <token>`, compared in constant time (403 otherwise). 200 while no check fails, 503 when one does. Check names, states, counts and ages only.
  - `src/alerts.mjs`: checks once a minute after the worker's pass, plus a watchdog. It covers payments unknown for over 10 minutes or pending for over 30, stuck tab holds, captures declined in the last 24 hours, blocked or slow POS sync, close-out discrepancies and failed Toast reads, chargebacks (new or changed), reconciliation errors (the dashboard's own report, via `RoundsService.opsSnapshot()`) and a stalled worker.
  - An alert goes out when a condition opens, again when something new joins it, every 6 hours while it stays open, and once when it clears. State is kept in `ops_alerts` in `rounds.sqlite`, so a restart is quiet.
  - Delivery: `ROUNDS_ALERT_WEBHOOK_URL` (https; Slack/Discord `{ text, content }`, one post per pass, 5 s timeout, retried after 15 minutes), plus Web Push to the venue's managers. Managers turn this on under Overview → **Alerts on this phone**. Push subscriptions now carry a role, so a manager's own guest phone never gets alerts.
  - `createAlerts({ extraChecks })` takes more checks (for the Square connection later).
  - Runbook: [OPERATIONS_RUNBOOK.md](OPERATIONS_RUNBOOK.md#monitoring-and-alerts). README step 9.
- **Tests first:** `test/ops-alerts.test.mjs` (11).
  - 404 without the token, the token required and compared in full, and a manager session refused.
  - 503 for a capture whose response was lost (simulator fault), once it is 11 minutes old; no guest name, ids, claim token or amounts in the status.
  - Open, then quiet, then a reminder at 6 hours, then resolved.
  - A restart does not re-fire, and keeps the reminder schedule.
  - A failing or hanging webhook is retried after 15 minutes, never on every pass.
  - Capture failure, blocked POS, a chargeback that changes, and reconciliation errors each alert. A lost chargeback is reported once.
  - Extra checks, including one that throws.
  - Stalled worker.
  - Manager-only push.
  - `test/tenant-isolation.test.mjs` lists the new route.
- **Mutation checks** (each turned tests red; all restored):
  - the bearer check accepting any token;
  - reminders ignoring the 6-hour schedule;
  - stored alert state ignored, as after a restart;
  - the 10-minute threshold removed;
  - a failed webhook treated as delivered;
  - status rows leaking alert text;
  - guest subscriptions reaching managers. This one first survived, because the former-manager filter hid it. A test for a manager's own guest phone was added, and then it failed as it should.
- **Test counts:** `npm test` 290: 288 pass, 0 fail, 2 todo (security findings 7 and 8). Browser specs `app.spec.mjs` and `tabs.spec.mjs` 8 of 8 (Chromium 1243 through a temporary config).
- **Not verified:**
  - a real Slack or Discord webhook (only a fake fetch);
  - a real uptime monitor against the hosted app;
  - manager Web Push on a real phone (the button shows only where push is configured, so there is no local screenshot);
  - alert timing under a real stalled worker (simulated with the clock).
  - The status runs the reconciliation report on each request, which is fine for one bar and untested at scale.

## Logo holds on a full mug (2026-12-10)

- The user picked the frame with a full mug as "the" logo. The beer now pours once at load and stays full: no draining, no overflow drip, no pop lines. The ring trace, the mug drop and the written word still play at load, and a letter still buzzes now and then (a deliberate neon touch). Test: `demo-mode.spec.mjs` checks the mug is full at 3 s and 8 s, when the old loop had drained it; it failed on the old logo.

## Saved cards on tabs, Apple Pay domain file, Apple sign-in on (2026-12-10)

- **Saved card adds room by itself** (option A of `docs/superpowers/specs/2026-12-10-tab-strategy-design.md`, approved by the user). The guest can tick "Save this card for this tab" (never pre-ticked; hidden for Apple Pay and Google Pay, which Square can't save). When the bartender's drink doesn't fit, Rounds places a bigger hold on the saved card without the guest and pours once Square confirms it. A decline falls back to asking the guest; an unknown result stays blocked (`room_pending`) and retries with the same key. The card is disabled when the tab ends or the guest taps **Remove saved card**. T1 is unchanged: no drink goes on outside a confirmed hold at a 25% tip.
  - Tests first: `test/tab-cards.test.mjs` (10: top-up and removal, no consent, wallets refused, declined top-up asks once, unknown top-up blocked then same key, two bartenders one top-up, $500 ceiling, guest removes card and boundaries, lost save answer, card removed when a tab is released or closes before the save finishes). Browser: `tabs.spec.mjs` saved-card flow on two phones.
  - Mutation checks: an unconfirmed top-up treated as confirmed, no card removal at close, top-ups after a decline, saving without consent. Each turned a test red; all restored.
  - **Square sandbox, real API (2026-12-10):** hold with a test card → CreateCard from that APPROVED payment → merchant-initiated hold on the saved card → release the first hold → partial capture of the top-up (Square COMPLETED, 8762) → DisableCard twice. All succeeded.
  - New route `POST /api/tabs/:id/card` (guest removes their card); `drinks` now runs `pourTabLine`.
  - **Independent review** (a fresh agent, read-only): no path adds a drink outside a confirmed hold, places two top-ups, or captures a replaced hold. Fixed what it found:
    - a declining saved card could use up the guest's own decline limit and lock them out of approving room. Automatic holds no longer count, and a card that declines is not tried again on that tab;
    - removing a card whose save never answered made a card just to disable it. Rounds now looks up the tab's cards (Square ListCards by customer and reference) and disables what it finds;
    - a card stuck in removal is now an error on the reconciliation report;
    - the Square customer key now covers the names sent with it;
    - a pour racing a close now answers `tab_not_open`;
    - no "room added" push after the guest removed the card.
    Two more tests and two more mutation checks cover these. The ListCards lookup was checked against the sandbox.
  - Also fixed: a flaky Apple settings test. A random key line could pass as a Services ID; a Services ID must now contain a dot (reverse-DNS), which no key line does.
  - Test counts: `npm test` 277 pass, 0 fail, 2 todo (known security findings 7 and 8); browser 67 of 67.
- **Apple Pay domain file.** Set `APPLE_PAY_DOMAIN_ASSOCIATION` to the file from Square's Developer Console; it is served at `/.well-known/apple-developer-merchantid-domain-association`. Test in `test/http.test.mjs`.
- **Apple sign-in is on** on the hosted app, with a new key set directly from the uploaded `.p8` (never printed). The sign-in button redirects to Apple with the right Services ID and return URL. **Not verified:** a completed Apple sign-in with a real Apple ID.
- **Not verified:** Apple Pay and saved cards in a real browser against Square (needs the sandbox domain registered), live cards.

## Load-test fixes: smaller polled screens and more pickup words (2026-12-10)

Fixes for bottlenecks 1–4 in [LOAD_TEST.md](LOAD_TEST.md#after-the-fixes-for-bottlenecks-14-2026-12-10), with before/after numbers there.

- **Staff order list** is now tonight's orders: open ones, any whose payment is still requested, unknown or `void_failed` (at any
  age, so unknown outcomes stay visible), and those changed in the last 18 hours. Lines load in one query. Guests still see all their own.
  - **Behaviour change:** bartenders and managers no longer receive older served/cancelled orders on every poll. Managers get them
    with "Show older orders" in Orders & refunds (`GET /api/order-history[/<before>]`, manager-only, 50 a page; mirrored in
    `demo/browser-api.mjs`). A refund started on this device and not yet answered loads its order by id, so "Retry refund" reuses
    the original key after the order leaves tonight's list.
- **Dashboard** sends every unsynced POS record plus the newest 100 synced ones (was every record ever). Metrics and reconciliation
  are unchanged; the reconciliation was not cached or narrowed (its clock-dependent findings make a write-keyed cache unsafe). It is
  the remaining per-poll cost on a long history (≈ 110–165 ms at 2000 orders).
- **Menu** answers with an ETag and 304; the app sends `If-None-Match` and reuses its copy. Staff-only settings still go only to
  staff who may act. Friday menu traffic: 279 MB → 16 MB.
- **Pickup words** 40 → 143 (original forty first). The `todo` tests for security findings 7 and 8 now pass, but neither finding is
  closed: enough accounts or demo patrons can still take every word. Left as `todo` (since fixed: see "Remaining low/medium security findings" above).
- Service worker cache `rounds-shell-v22`.
- **Tests:** `test/load-fixes.test.mjs` (8: staff list contents and window, batched lines equal `getOrder`, history paging and
  roles, outbox slice, menu ETag/304 per audience, demo history route, word pool, 143 rounds open at once then 503);
  `test/browser/order-history.spec.mjs` (2: older orders and a refund from them, menu 304 while polling; lost refund answer retried
  with its key after its order ages out).
- **Mutation checks:** dropping the unresolved-payment clause, or the 18-hour window, fails the list test (window also the history
  test); returning the whole outbox fails the dashboard test; removing `conditional: true` from the menu poll, or the refund-order
  load, fails the matching browser test.
- **Runs:** `npm test` 274 tests, 271 pass, 2 todo, 1 fail: the existing Apple `.p8` settings test in `test/accounts.test.mjs`,
  which fails about half the time on the unchanged base too (random key text); not touched here. Browser suite 68 / 68 pass.
  Load runs: Friday (local auth) and a 5-minute soak, 14 / 14 money checks each, before and after.
- **Not verified / not done:** the committed load harness fails in accounts mode (staff emails must be confirmed) and in `history`
  (per-guest hold limit), and does not send `If-None-Match`; numbers came from a scratch copy (see LOAD_TEST.md). The 30-minute soak
  and accounts-on runs were not repeated. No hosted (Render) measurement.

## Demo no longer bounces to sign-in; tabs ask the guest for room (2026-12-10)

- **Demo bounce.** Demo sessions live only in memory and are wiped whenever the server restarts, deploys or wakes from sleep. A phone that still held an old demo token got 401 and was sent to the sign-in screen, so the app flashed and vanished. Now a demo 401 drops the stored demo tokens and starts a fresh demo world (up to three tries, then a message). New browser test in `test/browser/demo-mode.spec.mjs`; it failed before the fix.
- **No dollar amount on the hold (user request; a deliberate copy change).** Guests now read "A hold is placed on your card" and "Open a tab", and no hold amount appears on the guest's open-tab screens. The browser assertions that named "$60" were changed for this reason, and new ones check that no `$` appears there. Bartenders and managers still see the limit.
- **Over the hold.** When a drink doesn't fit, the bartender's button reads "Ask guest for room". The drink stays refused (the 25% rule is unchanged). The server marks the tab `room_requested_at` once and sends the guest a push: "Your tab needs more room". The guest's tab shows "Approve more room": one tap places a bigger hold (the old one plus the larger of $40 and the venue's starting hold, up to $500) that replaces the old one, and then the drink goes on. A guest whose tab is nearly full sees the same button before the bartender has to ask. The bartender sees "Waiting for guest".
  - Tests: `test/tabs.test.mjs` "over the hold…" (request recorded once, push sent, raise clears it, drink added after); `test/browser/tabs.spec.mjs` full flow on two phones.
- **Next:** the tab strategy (automatic top-ups on a saved card, à la carte, POS-linked tabs) is a proposal awaiting the user's decision in `docs/superpowers/specs/2026-12-10-tab-strategy-design.md`.

## Hosted settings fixed and checked live (2026-12-10)

- **The cause of the failed deploys.** The Google, Apple and Litestream settings had first been added to a separate Render static site, not the app's web service. Once they were moved to the web service, its deploys failed for two reasons:
  - R2 refused Litestream with a 401: the secret was the token value, and the Access Key ID came from a different token. They were replaced with the token's own ID and secret, which were checked against the bucket first (200), and the old values were kept privately.
  - The server stopped on the Apple key: the .p8's lines had landed in the four Apple settings.
- **Code change (fbae6b6).** A malformed Apple setup now turns Apple sign-in off with a warning that names the setting, never its value. A pasted .p8 is accepted with or without its BEGIN/END lines, and with newlines as spaces or `\n`. There is a new test in `test/accounts.test.mjs`.
- **Live checks:**
  - Google sign-in is on and redirects to `https://roundsdrinks.onrender.com/auth/google/callback` with PKCE.
  - Apple is off until a new key is entered (the old key's first line was exposed in a debugging session; replace it).
  - Litestream replicates to R2. Durability: an account created, then a fresh deploy (new disk) restored from R2, and the account signed in (200). The test account was then deleted.
  - Two emulated iPhones on the live demo, script `.claude/skills/rounds-dev/scripts/live-demo-check.mjs`. The guest opens a tab and gets its QR, the bartender's demo scan finds a tab, a Vodka soda is rung on, the guest tips 20%, and the tab closes at $14.88 ($11.00 + $0.69 tax + $2.20 tip + $0.99 fee). No page errors.
- **Not verified:** real Apple sign-in, a Google sign-in completed with a real account, real Square webhooks, email delivery.

## Security review fixes and email accounts (2026-12-10)

An independent security review (plan item 8) wrote `docs/THREAT_MODEL.md`, `test/tenant-isolation.test.mjs` and `test/rate-limits.test.mjs`. Each finding was a failing test marked todo; fixed findings now run as normal tests.

- **Fixed:**
  - 1: staff by email need a confirmed email (email accounts below).
  - 2: hosted request budgets count each client's address, not the proxy's.
  - 3: a removed bartender no longer reads staff-only menu settings.
  - 4: signing in to your own account takes back that one attempt, but no longer resets your address's wrong-password count. A bar full of guests signing in correctly from one Wi-Fi address is never locked out (new test).
  - 5: a stranger's wrong passwords lock only that stranger's address out of the account, with an overall cap of 100 per account.
  - 6: per guest account, at most 10 new card holds (rounds, tabs, tab raises) and 3 declines an hour.
  - 9: Google/Apple sign-in starts are rate limited.
  - 10: a new owner password ends old owner sign-ins.
  - 11: expired sign-ins are swept every 10 minutes.
  - 13 (part): HSTS on the hosted app.
- **Still open (todo tests):**
  - 7: ten throwaway accounts can take all 40 pickup words.
  - 8: one visitor can upset the shared demo.
  - 12: payment keys are per server, not per venue. This must be fixed before a second venue.
  - 13: `__Host-` cookie prefix and Permissions-Policy.
  - 14–17: see the threat model.
- **Mutation checks:**
  - 5 and 2: covered by their tests.
  - Removing the take-back fails the bar Wi-Fi test.
  - Disabling the owner-session purge fails finding 10's test.
  - Removing the sign-in start limit fails finding 9's test.
- **Rule note:** `test/simulation.test.mjs` runs one guest through 160 rounds to check money invariants. It now passes `holdLimits` high, because the hourly card-testing limit is tested on its own in `test/rate-limits.test.mjs`. No assertion was changed.

**Email accounts (plan item 5).**
- A Resend or Postmark key plus `EMAIL_FROM` turns on:
  - confirm-your-email links;
  - "Forgot password?" reset links.
- The links are single-use and expire. Only a hash is stored.
- The forgot-password answer is the same whether or not an account exists.
- Requests are limited per email and per address.
- A reset signs out every device.
- Without a key, the hosted app runs with email off. Staff then join only by invite link.
- Locally, messages go to a dev outbox.
- Tests: `test/email-accounts.test.mjs` (12) and `test/browser/email-accounts.spec.mjs`.
- Not verified: a real email through Resend or Postmark.

**Re-run (2026-12-10, Linux cloud container, Node 24.23.0):**
- `npm test`: 264 tests, 262 pass, 2 todo (findings 7 and 8), 0 fail.
- Browser suite: 64/64.
- `npm run demo:build`: OK.

## Live Square mode, webhooks and the Square audit (2026-12-10)

Approved by the user on 2026-12-10 (production-readiness items 1–3; plan in `docs/superpowers/plans/2026-12-10-production-readiness.md`). AGENTS.md updated to record the approval.

- **Live mode is built but off.** It starts only with `ROUNDS_LIVE_PAYMENTS=on`, production Square keys, `SQUARE_WEBHOOK_SIGNATURE_KEY`, replicated storage and the owner sign-in on a public host. Production keys without the switch, or the switch with anything missing, refuse to start. Only the production host `connect.squareup.com` is used in live mode; the CSP and the Web Payments SDK follow the mode. The header pill reads Live or Sandbox.
- **Webhooks** (`POST /api/webhooks/square`): Square's HMAC-SHA256 over URL + body, compared in constant time; 403 otherwise; 404 when no key is set. Events from another location are ignored, the same event twice is recorded once. Refunds and disputes are stored in `provider_refunds` and `disputes`. A webhook never captures, releases or changes an order: it only records and asks for an earlier audit.
- **Square audit**: every 10 minutes (and at once for a payment a webhook named), Rounds reads each payment from the last 30 days back from Square and compares status, amount, refunds and order reference. Findings: `provider_record_mismatch` and `refund_outside_rounds` (errors), `dispute_lost` (error), `payment_disputed` and `provider_audit_pending` (warnings). Managers get **Check with Square**, which re-reads every recent payment.
- **Rule change, recorded:** the old test "the reconciliation report says payments are not compared with Square yet" asserted the blanket `provider_not_reconciled` warning. That warning no longer exists because the comparison now happens; the test was replaced by one that the audited report is clean.
- **Tests:** `test/square-webhooks.test.mjs` (6) and 2 new live-gating tests in `test/square-provider.test.mjs`, against an in-memory Square (`test/fake-square.mjs`). Mutation checks: accepting any signature fails 2 tests; making a refund outside Rounds a warning fails 1; a manager check that skips already-audited payments fails 1.
- **Not verified:** a real production payment (never run by us); real Square webhook deliveries (needs the subscription in the Dashboard); disputes only against the fake Square.

## Lit sign, demo scan, tab-or-order choice, and the tab review fixes (2026-12-10)

- **Logo:** brighter, like a lit bar sign (white-hot tubes, wider bloom, a solid amber beer). It never sits still: the beer fills in crude steps, holds, is drunk and refills every 7 s; about every third pour it overflows and a drip runs down the glass; every 1.4–5 s one random letter of "Rounds" buzzes (`flickerLogo` in app.js). Reduced motion shows the still, lit sign. Service-worker cache `rounds-shell-v18`.
- **Bartender scan:** one big "Scan guest QR" tile at the top of Find an order. The local "Demo scanner" panel is now a small line below the search, and is gone on the hosted app and in demo mode. In demo mode (`ROUNDS_DEMO=on`) the scan opens the camera, reads a real QR if one is held up, and otherwise after about 2 s picks a guest: the one on this browser's Customer tab, else someone already waiting (a round or an open tab), else a new sample patron from `POST /api/demo/patron` (`src/demo-patron.mjs`; demo world and staff only, 404 everywhere else).
- **After picking a bar** (and on first entering demo mode) the guest chooses "Order rounds in the app" or "Start a tab". Skipped when the bar runs no tabs, or the guest already has a tab, a round or a bag going.
- **Independent review of bar tabs (verdict: with fixes), all fixed:**
  1. `nextLocalHour` now handles a skipped hour (spring forward: 02:00 → 03:00 EDT that night, not 28 h later); new tabs are refused for four hours after last call (`tabs_closed_tonight`).
  2. Reconciliation checks every tab hold at the provider: a replaced or released hold that was captured (`tab_hold_captured`), or a hold voided while Rounds still relies on it (`tab_hold_state_mismatch`), is an error; tab holds also get the `captured_outside_rounds` and `missing_decline_evidence` checks. Tab findings name the tab (`tabId`), not a future order id.
  3. Square: a tab hold that could not be lowered and then lapsed or failed ends declined (`authorization_expired`), not unknown forever. A tab capture still unconfirmed after its hold expired is an error.
  4. The bartender's "Add" keeps its idempotency key until a definite answer, so a re-tap after a lost response cannot add a second drink.
  5. Closing notices go out in parallel and the worker waits at most 3 s for them.
  6. An open tab blocks issuing its night's close-out.
  Left as is (low risk, noted): the tab QR token is not checked by the server (staff can list their venue's tabs anyway); a push subscription moves to whoever re-submits the same endpoint (needs the endpoint's secret).
- **Tests:** tests that open a tab at the real time now set last call twelve hours away (`farLastCall`), since tabs are refused right after last call; no assertion was weakened. New: DST cases for `nextLocalHour`; tabs refused after last call; reconciliation of replaced and live holds; a hung push service; a lapsed Square tab hold; open tab blocks close-out; demo patron route (2); browser: lost drink response re-sent with the same key, demo scan with no camera, letter flicker. Mutation check: a new key per tap fails the lost-response test.
- **Re-run:** `npm test` 216 of 216 pass; browser suite 62 of 62 pass; `npm run demo:build` OK (Linux cloud container, Node 24.23.0, Chromium through the temporary config).
- **Not verified:** the demo scan with a real phone camera (headless Chromium has none, so only the fallback pick is tested); the logo animation on real phones (checked in screenshots only).

## Bar tabs (2026-12-10)

For face-to-face nights. The guest opens a tab once on a hold ($60 by default, set per venue from $20 to $500), then orders out loud; the bartender rings each drink onto the tab in Rounds; the guest picks a tip on their phone and the bartender closes the tab, which captures the total from the hold. Rounds is the ledger: the closed tab becomes one ordinary order, so the POS outbox, the Toast close-out, refunds, reconciliation and the dashboard treat it like any round. At the venue's last-call hour (default 2 a.m.) the guest gets a notice (Web Push on the hosted app, an in-app banner everywhere); after a grace period (default 60 minutes) an open tab closes by itself at the guest's tip or 25%. Design and invariants T1–T11: `docs/superpowers/specs/2026-12-10-bar-tabs-design.md`.

**Rule change (approved by the user, recorded in AGENTS.md):** tab drinks are handed over before capture. The risk is capped: a drink goes on only if the whole tab at a 25% tip fits inside the confirmed hold, and tab tips are capped at 25%. This applies to tabs only; rounds still capture before release.

- Hold operations use the payment rules: persistent keys, lookup → execute → lookup, unknown outcomes stay visible (`opening`, `tab_hold_pending`) and retry with the same key. Raising the limit places a new hold (fresh token) and releases the old one; a raise confirmed after close is released, never captured.
- Database triggers: drinks only on an open tab, removals once and only while open, lines and tabs never deleted, a settled tab cannot change, hold requests immutable.
- Partial capture: the simulator captures less than the hold when the capture names the held amount; the Square adapter lowers the hold with `UpdatePayment` before `complete`.
- Reconciliation: tab holds are checked against simulator evidence; a superseded or released hold is not an orphan; a served tab order is an error only once its capture failed (`tab_capture_failed`); a refused release is `tab_release_failed`.
- Web Push (`src/push.mjs`, `node:crypto`, no dependency): aes128gcm payloads, VAPID keys stored in the app database, endpoints only on the browsers' push services (no arbitrary hosts). Sent only by the hosted server; the demo build stubs it.

Tests added: `test/tabs.test.mjs` (15: cap, raise, tip and close rules, capture once, DB triggers, a four-worker add/close race, empty tab release, unknown hold and lost capture retried with the same key, late raise released, declined capture reported, last-call notice and auto-close with a decrypted push, fast-check property that the capture never exceeds the hold, settings, push crypto and endpoint guard); 2 Square adapter tests (hold until auto-close, lowered then captured; a hold that cannot be lowered stays unknown and is never captured at the hold); 1 HTTP test; 2 browser tests (`test/browser/tabs.spec.mjs`).

Mutation checks (each broke a test, then restored): cap removed; cap computed at 15%; late raise not released; double-close guard removed; add allowed on a closed tab; old hold kept after a raise; auto-close ignoring the guest's tip.

**Verified against the real Square sandbox (2026-12-10):** a tab opened on a $60.00 card hold (sandbox test nonce `cnon:card-nonce-ok`), one drink, closed at the 25% default: Square's own record shows the payment `COMPLETED` with `approved_money` 6000 and `total_money` 1543, Rounds shows `capture_confirmed`, and reconciliation has no errors. **Not verified:** lowering an Apple Pay or Google Pay hold (Square may refuse; the capture then stays unknown and blocked for a manager, and ends declined if the hold lapses); Web Push delivery to real browsers (payload encryption and VAPID signatures are verified in tests; iPhone needs the app on the Home Screen). The stand-alone demo pages run the same clock but send no push.

## Ring logo (2026-12-10)

The header logo is now option 1b, the ring: a traced pink ring, a mug that drops in and fills with beer bottom to top, foam, and "Rounds" in Pacifico written then lit, with an occasional flicker of the word. The mascot, its spin and its drips are gone. Added Pacifico (`public/fonts/`, SIL OFL), its server route, the service-worker shell entry (cache `rounds-shell-v16`), the stand-alone demo build, and a matching home-screen icon. Reduced motion shows the finished sign.

Re-run: `npm test` 190 of 190 pass; browser suite 57 of 57 pass (Linux cloud container, Node 24.23.0, Chromium through the temporary config).

## Demo mode (2026-12-10)

The sign-in screen and the bar picker get a **Try demo mode** button when the server runs with `ROUNDS_DEMO=on`. It skips sign-in and shows Customer, Bartender and Manager tabs at the top, like the local rehearsal. **Exit demo** goes back to sign-in, and a reload stays in the demo.

To keep a public no-account door safe, the demo is a separate world (`src/server.mjs`, `demoWorld`):
- Its own databases in `data/demo/`, wiped at every start and not backed up by Litestream.
- Simulated payments and Toast, even when the real site uses the Square sandbox.
- The local Bartender A, Bartender B and Manager, with their own session store.

A demo token is looked up only in the demo store and served only by the demo service. Account, staff, invite, venue-QR and real-session endpoints answer 403 to it, even with the owner's cookie alongside. The demo staff directory is the pretend one.

Tests:
- `test/demo.test.mjs` (4): off by default; full guest → bartender → manager flow with no account; demo and real orders never cross; staff and account actions refused; fresh demo data on restart with real accounts kept.
- `test/browser/demo-mode.spec.mjs` (2).

AGENTS.md was updated, since it used to say externally reachable demo sign-in is disabled.

Re-run with demo mode: `npm test` 190 of 190 pass; browser suite 57 of 57 pass.

## Neon night redesign (2026-12-10)

People said the old logo and colours (bold white "Rounds" next to a filled amber mug, on near-black) looked like Pornhub's logo. The look is now **Neon night**: a midnight-navy app with a cyan accent, and a neon-sign logo. The logo is a glowing cyan lowercase "rounds" with an animated beer mug placed *before* the word. The mug has golden lager and a white head; it spins, sloshes and spills foam. The sign flickers on at load and the "n" buzzes now and then. All of it is off under reduced motion. Details are in [AESTHETICS_STRATEGY.md](AESTHETICS_STRATEGY.md). The home-screen icon, theme colour, Square card field colours and the service-worker cache (`rounds-shell-v14`) were updated to match.

Bug found and fixed while testing: on Staff & bar QR, the staff list arrived after the screen opened and redrew it, wiping an email the owner had started typing. This is what made `accounts.spec` "added by the owner by email" flaky: it failed 1 in 8 runs on the old code. Redraws now keep typed form values, and clear them only after the action succeeds. A rejected "Other" tip still snaps back to the applied tip. A new browser test holds the staff list back while typing. It fails on the old code and passes now.

| Command | Result |
| --- | --- |
| `npm test` | 186 tests: 186 pass, 0 fail |
| browser suite | 55 tests: 55 pass (the new staff-typing test included; `accounts.spec` also passed 6× repeated) |

## Latest re-run (2026-12-12, Linux cloud container, Node 24.23.0)

| Command | Result |
| --- | --- |
| `npm test` | 491 tests: 490 pass, 1 skipped, 0 fail (07:20 UTC, inside the after-last-call hours) |
| `npm run test:browser` | 142 tests: 142 pass in a single run (8.1 min) |
| `npm run mutation` | 92.68% (114 of 123 mutants killed; 9 survivors explained above) |

Limitation: the container had Chromium build 1243, not the build the project's Playwright version expects. The browser suite ran through a temporary config that set `launchOptions.executablePath` to that Chromium. The specs and assertions were unchanged. The counts are higher than in the Windows table below because tests were added after that run.

## Payments break round and the real Square sandbox (this revision)

- **Real sandbox contract run.** `npm run test:square-sandbox` (`test/live/square-sandbox.live.mjs`, not part of `npm test`) drives the order service against Square's real sandbox with Square's test tokens. 4 of 4 pass:
  - hold, capture on claim, then a partial refund, each checked against Square's own record
  - a guest cancel voids the hold
  - declined, bad-CVV, bad-postal-code and invalid tokens never become a hold
  - a dropped connection after Square took the payment is recovered with the same key, and exactly one Square payment exists
  - In this container Node needs `NODE_USE_ENV_PROXY=1` to reach Square through the proxy.
- **Break round.** An independent reviewer wrote 23 attack tests (`test/payments-break.test.mjs`).
  - Held up: double charges or captures, release before capture, refund over-draws (including two servers racing), lease expiry, key reuse across guests or orders, venue and role boundaries, forged evidence, the expiry race, lost and pending refunds, and token leakage.
  - Findings, now fixed:
    1. Square reporting an already-captured payment at checkout was accepted as a hold. It now stays unknown and blocked.
    2. A void that found the money already captured closed the round as a failed void, hiding the charge. It now stays unknown and blocked, and reconciliation reports a `captured_outside_rounds` error. This one test was rewritten to check that chosen fix instead of the reviewer's alternative (a refundable state).
    3. The dashboard said payments were simulated while Square was on. It now names Square sandbox.
    4. The simulated capture-failure switch was silently ignored with Square, so a real sandbox capture went through. It is now refused unless payments are simulated.
  - Still open (informational): the single-use card token stays in the stored authorization parameters. It never appears in responses, events or logs.

## Payments, account settings and the bar directory (this revision)

- **Square sandbox behind the payment port.** `src/payments/square-provider.mjs` implements `execute`/`lookup` against `connect.squareupsandbox.com`, on when the three `SQUARE_SANDBOX_*` settings are present.
  - Each operation key is Square's idempotency key.
  - `lookup` reads Square's own record of the payment or refund, and accepts it only for this order, location, amount and currency.
  - Network errors, 5xx, 429, 401/403, a key Square says was reused with other details, and a refund still `PENDING` all stay unknown and blocked.
  - The domain now passes the operation kind to `lookup`.
- **Checkout.**
  - Checkout takes `payment: { method, sourceId }`. With Square on, a round without a token is refused (`payment_required`).
  - The token goes into the authorization's stored parameters, not the checkout snapshot, so a retry reuses the original authorization.
  - The page loads Square's Web Payments SDK only when Square is on. The content-security policy then allows Square, Google Pay and Cardinal, and otherwise blocks all outside scripts and frames.
- **Pay with picker.**
  - Card goes into Square's secure field. Apple Pay and Google Pay are greyed out when the device cannot use them.
  - Venmo shows "Soon". Square does not offer it; it needs PayPal / Braintree.
  - In simulation the picker shows "Demo payment" and the other methods greyed out.
- **Account page** (click your name):
  - name, default tip, preferred payment method and home bar
  - change or add a password, which signs out other devices
  - sign out other devices
  - delete account
- **21+.** Email sign-ups confirm they are 21 or older. Google and Apple accounts confirm it once, before their first round.
- **Reconciliation with Square.** Superseded on 2026-12-10: Rounds now reads Square's records back (see "Live Square mode, webhooks and the Square audit"). The stand-in POS accepts a sale without its own capture record. Rounds still sends a POS sale only after a confirmed capture.
- **Tests.**
  - 10 unit tests in `test/square-provider.test.mjs`, using an in-memory Square: hold and capture, decline, lost response then the same key, outage during capture, void, pending refund, record mismatch, reused key, and server options and CSP.
  - 2 HTTP tests for settings and payment options.
  - 3 browser tests: settings and the pay picker, and the Square card and Google Pay with a stubbed SDK.
  - Mutation checks: disabling the record check and the reused-key guard each failed a test.
- **Not verified.** Square's real sandbox was not called from here: there are no keys in this container. Apple Pay needs domain registration.

## Hosting on Render, durable storage and accounts (earlier this session)

- **Render deploy fixed.** The Render service builds from Docker, and the repo had no `Dockerfile`, so every build failed. The image now runs the server with runtime dependencies only. Verified live at https://roundsdrinks.onrender.com.
- **Storage across restarts.** Litestream streams the four SQLite files to an S3-compatible bucket (Cloudflare R2 free tier) and restores them at start. Inactive until the `LITESTREAM_*` variables are set on Render. Not yet exercised against a real bucket.
- **Accounts.**
  - Guests sign up with email and password, Google, or Apple. Google and Apple show only when their settings are present.
  - The bar QR (`?venue=small-victories`) names the bar on the sign-in screen.
  - Staff join through single-use, 7-day invite links that only the owner creates. Their bartender or manager role is checked again on every request.
  - Each working session is tied to the account that opened it.
  - The order service takes its staff list from the accounts store instead of the fixed Bartender A and B. Local rehearsal mode keeps A and B.
- **Wrong-password lockout.** Changed from 5 per address to 10 per account and 20 per address, because a bar's guests share one Wi-Fi address. The auth tests were updated to the new rule, with an added address-limit test. The sign-in error now says "email or username".
- **Tests added.** 9 HTTP tests in `test/accounts.test.mjs`, covering:
  - sign-up and sign-in
  - guest role limits and orders across devices
  - borrowed sessions
  - invites: single use, withdrawal, owner-only
  - removal ending access
  - venues and the bar QR
  - Google: PKCE, the state bound to the browser, nonce, audience, issuer and expiry
  - takeover of an unverified email account
  - Apple: the signed client secret and the form-post answer

  Also 2 browser tests in `test/browser/accounts.spec.mjs`.
- **Mutation checks.** Each was broken on purpose, and a test failed each time: the browser binding of the sign-in state, the staff role check, the per-request staff re-check, and removing a squatter's password.
- **Limits.**
  - No email verification or password reset (needs an email service).
  - Google and Apple are tested against stand-in token endpoints, not the real providers.
  - The owner account can be locked for 15 minutes by anyone who knows its username (10 wrong passwords).

## Test evidence (2026-12-08, Windows 11, Node 24.18.0, Chromium via Playwright 1.65.2)

| Command | Result |
| --- | --- |
| `npm test` | 103 tests: 103 pass, 0 fail (domain 20, HTTP 10, setup 1, simulation 1, Square contract 7, bridge contracts 3, business date 2, Toast adapter 12, catalog sync 11, POS route 5, close-out sheet 9 incl. a 300-run property, close-out service 14 incl. a 25-run property, bridge CLI 8) |
| `npm run test:browser` | 23 tests: 23 pass on 3 consecutive full runs after the close-out race fix; the two close-out tests also passed 20/20 on repeat |

One earlier full browser run, on a cold and slow start (1.2 min against the usual ~15 s), timed out once in the hold/resume spec. It has not recurred in the runs above. Its trace was overwritten before inspection, so the cause is unknown. Treat that spec as possibly timing-sensitive.

These are local simulator results. They are not evidence of provider, POS, device or settlement behavior.

## What works end to end (local)

- **Customer:** searchable menu, sold-out items blocked, bag in IndexedDB, server-priced checkout with a stable retry key, simulated authorization, word/color/number plus a real QR, order tracking (including service-issue guidance), receipt acknowledgment that never charges.
- **Bartender:** QR scan where `BarcodeDetector` exists, otherwise manual matching. Explicit eligibility check before claim and capture, and again before handoff. Per-line preparation with undo. Views by order and by drink. Transfer. **Report issue** (guest absent / drink unavailable / unable to serve) holds a captured round with no money movement, and **Resume** returns it to production.
- **Manager:**
  - Intake: pause, Rush mode, queue capacity, **menu availability (86)**.
  - Simulated faults: POS outage, failing the next capture.
  - Orders: cancel, transfer, resume, full or partial refund with a durable retry key.
  - Records: POS outbox, event trail, ledger metrics and reconciliation against the independent simulator. Settlement is shown as unverified.

## Break-testing pass (this revision)

Four testers (guest, bartender, manager, HTTP API plus demo pages) catalogued every button and route and made at least five break attempts on each: about 900 recorded attempts. Their scripts and catalogues are local scratch, not committed. Every confirmed bug below was reproduced at least twice and now has a regression test. None of them double-charged or released a drink before capture: concurrent claims, refunds and retries all held.

- **Money and Toast close-out.** The sheet computed tax at the venue's *current* rate, so a rate change after sales made the manager ring in the wrong tax. Each order now snapshots `taxBps`, and the sheet taxes each rate's subtotal at that rate (shown as "rate changed tonight" when mixed). Time zone and close-out hour could be changed mid-night, which let the "no route switch mid-night" guard be bypassed; they are now refused while tonight has rounds, and a Toast menu import defers them.
- **Ordering capacity.** One guest could hold all 40 pickup words and lock everyone out; a guest may now hold 3 unclaimed rounds. An order bigger than the preparation limit could never be claimed; an idle bartender may now take one round of any size. Resuming a held round now respects the limit.
- **Security.** Parallel wrong passwords all got checked before the lock applied; the attempt is now counted before the hash check. The HTTP rate limit was one shared bucket for every session-less caller (a busy bar's phones polling the menu could lock staff out) and a made-up session header got a fresh bucket; real sessions now have their own bucket, fake ones fall back to the address, and session-less reads are not counted. `GET /api/menu` no longer returns operational settings (payment type ID, POS route, fault switches) to guests. Malformed request targets (`//`, `//host/...`, `\`) return 400, not 500. `Content-Type` must be exactly `application/json`. Names refuse line/paragraph separators; waive reasons fold line breaks into spaces and refuse invisible format characters.
- **Guest screen.** 40+40-character names were rejected by the server; the bag had no 20-drink cap; a quick second tap on "−" removed the next drink; an invalid Other tip vanished silently; refunded orders stayed "On hold" in the My orders badge; search missed apostrophes ("pandos", "obrien"); a drink removed from the menu showed its raw id; a long unbroken name pushed the Authorize button out of the dialog; the toast covered the role tabs; a pending authorization plus an expired session left no way out.
- **Bartender and manager screens.** Actions attempted offline were dropped silently (they now say nothing was sent); long names overflowed tickets at 390 px; the payment type ID could not be cleared; a waive reason with a line break was refused after the dialog had closed.
- **Demo pages.** sql.js ran out of memory after about 58 actions or two idle minutes; the pages now use the memory-growth build and save only databases that changed (2,000 actions and 150 s idle pass). Two tabs of one demo page overwrote each other and Reset hung with a second tab open; a second tab now says the demo is open elsewhere. The demo also gained `/api/login` and `/api/logout` parity, and sample orders come from separate walk-up guests.
- **Tests.** The long-standing intermittent scanner test was a real race (two separate bounding-box reads straddling a redraw); it now measures in one step, same assertions. `color-match.spec` uses one guest per colour because of the new per-guest cap, and `app.spec` waits for the bag to show the item before reloading; assertions are unchanged in both.
- **Follow-up fixes from the testers' notes.** Checkout carries the total the guest reviewed; if a price or the tax rate changed in between, the server refuses with `price_changed` and nothing is authorized. The bartender's waiting list is now first come, first served (big tips still jump ahead); the two big-tip browser tests were updated to that rule on purpose. Bartenders see a "Claims are paused" notice with Review disabled, a failed or unknown capture is a warning that says not to make the drinks, and a manager refund or cancel of a round they are making raises a "Stop" warning instead of the ticket vanishing. Held rows show the guest's name. Times show in the venue's time zone. Queue capacity is 30 to 3,600 seconds on both the screen and the server. The close-out simulator refuses settled (verified or waived) nights and offers the "Check voided" mistake. A second tab that finds its bag already sent says so. The demo's sample-order button explains when no drinks are switched on.
- **Not changed, for a decision:** a partial refund of any amount still closes an unserved order (the refund dialog says so); any local user can mint a staff session in this local simulation (documented limit).

## Pickup QR and code-word fallback (this revision)

- **The QR is a link.** It holds `https://<host>/#claim=<order id>.<claim token>` (the old `rounds:claim:` text is still read).
  - Any camera app, an iPad's included, opens the order on the bar device. Before, scanning only worked in browsers with a built-in QR reader; elsewhere the scan button was simply hidden.
  - The code is in the URL fragment, which browsers never send to a server. The app removes it from the address bar once read.
  - Opened on a bartender workspace, the link goes straight to "Check eligibility & claim", where the server still checks the claim token.
  - A guest who scans their own QR is told to show it at the bar.
- **Easier to scan.** The full four-module quiet zone the QR spec requires (it was two), and quartile error correction (was medium).
- **Guest phone.**
  - Tapping the QR opens it as large as the screen allows, on white, with the code underneath.
  - The screen stays awake while a QR is showing.
  - The QR is stored on the phone, so it survives a reload with no signal.
  - The fallback line now spells out the guest's own code: "Tell the bartender Green 1, Anchor and your last name".
- **Bartender.**
  - The camera window always has "Type the code instead".
  - After 8 seconds with no read, it suggests brightness or typing. If it keeps seeing a QR that isn't a Rounds code, it says so.
  - If the camera is denied, missing or stops, the window closes and the cursor lands in the code search, with the reason.
  - A scanned order that isn't on the list is fetched once. If it still can't be claimed, the reason is given: claimed by whom, cancelled or expired, or not ready.
  - The code search forgives a one-letter typo in a word ("tigr" finds TIGER). A number must be the whole order number ("12" no longer matches 112). Enter opens the order when exactly one matches.
- **Demo fixes.**
  - The demo scanner reads the newest walk-up guest's QR even before the bar's list refreshes.
  - The walk-up guest session is saved where the scanner looks. Before, it never was, so the demo scan could report "No guest QR in view" with guests waiting.
- **Tests:**
  - 4 new browser tests (`qr-robust.spec`): claim link, guest self-scan, typo, number and Enter search, enlarged QR and offline reload.
  - Changed on purpose: the QR-contents assertion in `http.test` (the link form) and the fallback text in `pickup-code.spec`.
- **In-app scanning on iPhone and iPad (approved by the user).**
  - Safari has camera access but no built-in QR reader (`BarcodeDetector`). The scanner uses the built-in reader where there is one, and otherwise loads jsQR 1.4.0 (Apache-2.0).
  - jsQR is copied minified into `public/vendor/jsQR.js`, with its licence in `public/vendor/LICENSE-jsQR.txt`; `npm run vendor:jsqr` regenerates both. It is a dev dependency, cached for offline use, and loaded only when needed.
  - It reads frames of at most 720 px, in both polarities (dark mode).
  - The Scan button now shows wherever the page can use a camera, which needs HTTPS or localhost. On plain `http` over a LAN, or in an embedded frame, the hint to use the device's Camera app is shown instead.
  - The bartender demo page bundles the decoder.
  - Choosing "Type the code instead", or a camera failure, now reliably leaves the cursor in the code search.
- **Tests:**
  - `camera-scan.spec` feeds Chromium a fake camera playing a QR video, with the built-in reader removed as in Safari. jsQR decodes it and the claim opens, in normal and inverted colours.
  - It also covers a refused camera and "Type the code instead".
  - Not tried on a real iPhone or iPad: the emulation is Chromium with a fake camera, not WebKit.

## Money audit (earlier this session)

Four read-only testers attacked checkout pricing, the payment lifecycle, refunds and the ledger, and the nightly close-out. Their scripts are not in the repo.

They tried:
- 11,232 priced checkouts across tax rates, tips and quantities, plus a BigInt reference.
- Races between two service instances on one database, and crashes between the provider and the database.
- Lost responses and a seeded fuzz of 1,600 random actions.
- Refund stress over 3 seeds.
- A 40-run close-out conservation property and 7.4M business-date instants.

The client and server totals always agreed to the cent. The ledger always balanced, no capture or refund was ever duplicated, and no drink was released before capture. Every fix below has a test that fails on the code before it, except the per-drink tax allowance test, which guards against over-tightening.

- **Close-out verification is exact.** Before, it allowed one cent per order on payment and tax, so an N-order night that was N cents off showed as verified, and the check subtotal was never compared. Now:
  - The Toast subtotal must equal the sheet's.
  - The Rounds payment must equal the sheet's drinks plus Toast's own tax, to the cent.
  - Toast's tax may differ from the sheet's by at most half a cent per drink (`floor(drinks / 2)`), the most that per-item rounding can cause.
  - A check counts as "this night's" for duplicate and wrong-date matching only if it has the same drinks and the same money.
- **Only settled Toast payments count.** Statuses other than `CAPTURED`, `CLOSED` or `PAID` (declined, errored, cancelled, pending, unknown), and fully refunded payments, are not money received. A partly refunded payment counts net. Toast status names are still unverified against a live venue, so an unknown status shows a discrepancy rather than a false "verified". Check amounts with a fraction of a cent are refused instead of rounded.
- **Verified nights are re-read.** Verified close-outs from the last week are re-checked hourly. A check voided or edited after verification turns the night into a discrepancy and puts its orders back to `closeout_pending`.
- **One Toast check never settles two nights.** The claim is re-checked inside the write, so a check claimed by another night during the Toast read is not reused. A close-out can be waived only after at least one check against Toast, with findings or with Toast unreachable; the Waive button follows the same rule.
- **Payments.**
  - A declined void used to be a dead end that kept its pickup word and the guest's slot forever. It now closes the round, frees both, and stays flagged as `void_failed` in reconciliation and in "Payments to check".
  - An unexpected adapter error used to abort the whole worker tick and starve every other payment and POS operation. It now marks that one operation unknown, blocked and retried with its original key, and the worker moves on.
  - A process releases a payment lease only if it still holds it.
- **Refunds.** A provider-declined refund used to return 200 with nothing changed, and its replays did too. It now returns 402 `refund_declined` on every call with that key. The manager screen then clears the saved retry so a new refund can be started. The refund box accepts "$1,000.50", ".5" and "5.", and still rejects exponents, a third decimal and stray characters.
- **Checkout.**
  - A round of only free items (which would charge just the 99-cent fee) is refused.
  - A round over $5,000 of drinks is refused before anything is written. Before, a mispriced import could build an order no provider would take, stuck holding a pickup word.
- **Database guards.** Orders, order lines, payment operations and POS requests can no longer be deleted. No drink can be added once payment is requested, and an order's money snapshot must add up (subtotal + tax + tip + fee = total, whole cents, positive).
- **Guest data.** A guest sees only the reason for a service issue, not which bartender reported it or when.
- **Tried and not kept:** reading the provider's record immediately after a lost response. It is safe, but it removed the unknown-outcome path that six existing tests exercise on purpose; the next retry already reads the record first.
- **Known limits, not changed:**
  - Two identical nights where one check was rung on the other's date cannot be told apart from Toast data. Verifying the later night first can match it to the earlier night's check.
  - A refund posts only `provider_clearing` against `refunds_unallocated`; it is not split back into sales, tax, tip and fee. Nothing reads those accounts yet. Splitting them needs a refund policy decision: is the fee refundable, and in what order?
  - A partial refund still closes an unserved round (open decision).
  - Claim and cancel have no idempotency key. A retry after a lost response gets `stale_version`, which is safe.
  - POS events reuse the order version.
  - The business date is set at claim, not at authorization.

## Second break-testing pass (earlier this session)

Four read-only testers (guest, bartender, manager, API and demo pages) repeated the first pass against the fixed build. No money was lost or double-charged in any attempt. Every fix below has a test that fails on the code before it.

- **Guest screen.** The checkout is now **Your round** ("Add to round", **Check out your round**, dialog "Review your round"), since guests order drinks, not shopping. Other fixes:
  - Quick taps on "−" on two different rows now remove both drinks.
  - The 20-drink cap is checked inside the save, so fast taps cannot pass it.
  - Checkout waits for the last save of the round.
  - The pickup QR is offered only when it can draw.
  - The message toast no longer blocks taps behind it.
- **Guest data.** A guest's view of their own order no longer includes the POS state and IDs, settlement, payment provider ID, business date or POS route. Three domain tests that read those fields through the guest view now read them through the manager's view, with the same assertions.
- **Bartender screen.**
  - Resuming a round whose drinks are all made no longer counts against the preparation limit, and a manager can resume any round.
  - The "Stop" warning survives a reload and says whether a manager refunded or cancelled the order, or the payment failed.
  - The demo scanner is off while claims are paused.
- **Close-out.**
  - Lines carry their own tax rate, so a mixed-rate night verifies.
  - Re-entering a night voids only that night's checks, never the next night's.
  - A voided check is reported as `voided_check`, not `not_found`; one closeout.test assertion was changed on purpose for this.
  - A superseded revision cannot be rung into simulated Toast (409 `stale_version`).
  - A close-out cannot be issued for a date before the venue's first activity.
  - Waive reasons and names must show at least one visible character. Hangul fillers, braille blank, combining-grapheme joiner, variation selectors and marks on their own don't count. Private-use glyphs and broken surrogates are refused.
- **Manager settings.**
  - The open-orders guard checks the combined change, so a route change sent together with a business-day change cannot slip past it.
  - Switching to the Toast route requires an imported Toast menu.
  - A Toast business day that differs from Rounds is shown, with a one-tap "Apply Toast business day".
- **HTTP.**
  - Session-less write limits are split by purpose, so junk requests with made-up tokens cannot stop sign-on.
  - `Content-Type` must be `application/json`, optionally with `charset=utf-8`; any other charset or parameter is refused (415).
- **Demo pages.**
  - Reset no longer hangs when browser storage never answers.
  - A browser without working Web Locks runs the demo with a "keep one tab" warning instead of silently running two tabs or showing a blank page.
  - The in-browser API refuses an unknown session before reading the body, as the server does.
- **Not changed (local-simulation limits).** Sessions are free to create, so:
  - One client can use up an address's session-creation limit for a minute.
  - Many guest sessions can fill the 40 pickup words until their authorizations expire.

  A real deployment needs a venue-issued guest entry (a signed table QR or similar) before either can be fixed properly. Also unchanged: 50 wrong passwords from any mix of addresses lock sign-in for 15 minutes, as designed, and in public mode the sign-in lock reads the last `X-Forwarded-For` entry, so the server must only be reachable through its proxy.

## Rounds Bridge: Toast menu import and nightly close-out (this revision)

Toast is **simulated** in every result above. No Toast credentials were used and Rounds never writes to Toast.

- **Bridge contracts:** `src/bridge/` declares CatalogSource, PosReader, PosRecorder and PaymentAdapter with explicit capability levels (`unsupported` → `pilot_verified`); the Toast adapter is `mock_verified` for read-only menu and order reads and `unsupported` for every write.
- **Menu source:** import from Toast into a reviewable diff, publish on approval, enable drinks one at a time. Items whose price Rounds cannot honour (variable, time-based, priced or required modifiers, a different tax rate) are blocked with a reason. The venue tax rate is now a manager setting.
- **POS route:** `toast_closeout` venues skip the per-order outbox; each order is stamped with its business date (venue time zone + closeout hour) at claim.
- **Nightly close-out:** issue a sheet, ring it into Toast, mark entered, verify against Toast (this date and the next). Findings in plain words; waive needs a reason. Membership makes double counting impossible; late changes carry forward; same-night full refunds are excluded. Overdue nights raise a reconciliation warning.
- **UI:** Manager → **Close out** (three steps), **Menu source** panel, and POS route / tax rate / payment type in Service settings.
- **CLI:** `npm run bridge -- …` read-only support commands; databases are opened read-only and a missing data folder is an error.
- **Independent review:** 7 findings fixed with regression tests, 8 minor items deferred (see [ASTRA_REVIEW.md](ASTRA_REVIEW.md)).

### Open items (need a real Toast account)

1. Whether Toast Other payment types accept a tip as we need.
2. Toast's tax rounding on a large check versus the per-order sum.
3. Whether Standard access exposes restaurant config and alternate payment types, or the manager must enter them.
4. Exact menus V2 and orders field names (built from the OpenAPI pages; not yet compared with a live response).

## Fixes from the test battery, and the pilot-bar checklist (this revision)

- **Close-out test race fixed.** Reproduced first: a 1.5 s pause before the "Entered" check made it fail every time, because the worker re-verifies a never-checked close-out on its next tick. The spec now runs without the background worker (`workerInterval: 0`), and "Verify now" drives verification. The assertion is unchanged. Automatic re-verification stays covered by "the worker re-verifies entered close-outs" in `closeout-service.test.mjs`.
- **Square probe re-run fixed.** `sandboxProbeOrderMatches` (unit test failed first) compares the order total minus `total_tip_money`, because the sandbox showed a paid order as total 120, tip 20, item 100. A resumed run now looks recorded payments and refunds up by id. Re-running the finished sandbox journal now passes, with the refund COMPLETED.
- **Square finding:** replaying CreatePayment with the original key after capture returns 400 "Payment ... is in state COMPLETED", not the payment. It is recorded in the payments design doc, with how the build must handle it.
- **[PILOT_BAR_CHECKLIST.md](PILOT_BAR_CHECKLIST.md):** what to collect from the pilot bar (Toast, Square, the bar itself) and how, based on the photo of its Toast station. It finds that Toast lists `config:read` for Standard API access, and that Boston meals are taxed at 7% against Rounds' 6.25% default.

## Full test battery with Square sandbox keys (earlier this session)

- Keys: the Square sandbox application secret was added to the git-ignored `.env` (`SQUARE_SANDBOX_APPLICATION_SECRET`). The access token and application ID were already there and unchanged. Square accepted the token for the same sandbox location and merchant. Nothing in the app reads the secret yet; it is for connecting a bar account by OAuth later.
- `npm test`: 102/102.
- `npm run test:browser`: 23/23, 23/23, then 22/23. The failure was in close-out, at "Entered": the background worker (every 1 s in that test) had already re-verified the close-out to "Discrepancy". That is a race in the test, not an app bug, and it predates this session's changes. Ten repeats of that test then passed 10/10.
- `npm run square:check`: the sandbox location was verified.
- `npm run square:smoke` (fresh journal; the earlier journal and evidence were renamed with a `2026-12-08T1702` suffix): order and authorization with test nonce `cnon:card-nonce-ok`, capture, order association, and idempotent order, authorization and refund all passed. The refund was PENDING at the end of the run and COMPLETED on a read-only lookup moments later (payment and $1.20 amount matched). No real money moved.
- Known probe bug: resuming a finished journal fails "Sandbox order identity or amount mismatch", because the order total includes the tip after payment (120, not 100). So the script's own advice to rerun the journal for a pending refund cannot work.

## Colour name check (this revision)

- The "Green 128" screenshot sent earlier was a hand-made preview: only the background was switched to blue, to see the new blue. The app never did this. `src/domain.mjs` now exports `orderColors`, and `test/browser/color-match.spec.mjs` places one order per colour. It fails if any server colour lacks a matching screen colour.

## Guest handoff screen (earlier this session)

- Once the bartender has taken a paid order (owner set, capture confirmed, preparing or ready, no service issue), the guest pickup card becomes a sign. The order colour fills most of the screen, with the colour name, a huge pure-black number (up to 46% of the screen height) and the word. A status line reads "Being made..." or "Ready. Hold this up at the bar." The QR is gone by then. Rounds Black orders keep the moving gold ring around it.
- Contrast: blue changed from `#3B6BFF` to `#6E9BFF`, because no text colour reached 7:1 on the old blue (black 4.7:1). With pure black numbers, every order colour is now at least 7.4:1 (coral is the lowest). The test checks all six colour classes.
- **Brightness cannot be set from a web page**; no browser exposes that. The screen asks "Turn your screen brightness up.", uses bright colours, and takes a Screen Wake Lock so the phone does not dim or sleep while it shows. The lock is released when the screen goes away and taken again when the tab returns. Full-screen mode was not added: it needs a tap, and iPhone Safari does not support it for pages. Setting brightness needs a native app.
- `test/browser/handoff-screen.spec.mjs` failed first (no handoff screen), then passed. It checks the size (at least 70% of the phone's height, number at least 20%), 7:1 contrast for every colour, the QR gone, and that a wake lock was requested (stubbed API). Two- and three-digit numbers were checked by screenshot only.
- Open: lilac and the new blue are both cool tones. Under bar lighting they could be confused; the earlier idea of replacing lilac with yellow would separate them.

## Popular tab: fast drinks first (this revision)

- **The guest menu opens on Popular**, the first tab. It has three sections in this order: **Quick mixed drinks** (Rum & Coke, Vodka soda, Vodka cranberry, Whiskey & Coke, Gin & tonic and others, 12 in all), **Cans from the cooler** (8 single cans), then **Popular cocktails** (Margarita, Moscow mule, Paloma, Old Fashioned, THE Espresso Marini). One line says why: "Mixed drinks and cans reach you fastest." A search typed on Popular looks through the whole menu.
- **New Mixed drinks category.** The prototype's proposed common drinks were switched off pending venue approval. They are now on, renamed from "Common drinks", and listed first in the menu. Vodka tonic, Gin & soda, Whiskey soda and Vodka lemonade were added. Prices are prototype figures ($11–$13) and still need the bar's approval (spec section 9: common drinks subject to venue approval).
- The list lives in `src/catalog.mjs` (`popularSections`) and is matched by drink name, so it also applies to a menu imported from Toast when the names match. A real bar's Toast names will differ ("Captain & Coke", "Tito's soda"); a manager control to pick Popular drinks is the next step.
- **Existing local data keeps its old menu.** The catalog is seeded only into an empty database. Delete `data/` (server stopped) or use Reset demo to see the new drinks.
- Tests: a catalog test for the section order, the fast-drinks-first rule (12 seconds or less before any cocktail) and survival through a Toast import. One browser test now clicks **All** before looking for the folded whiskey shelf, with the same assertions. `npm test` 113/113. `npm run test:browser` 28/30 on the first run: one failure was that whiskey-shelf step. The other was the intermittent demo-scanner test, which has now failed twice in about four full runs and passed 24/24 repeated. It reads a bounding box that a redraw can detach, so it is a test race to fix.

## Pricing: a flat 99 cents per order (earlier this session)

- Demonstration pricing is now a **99¢ Rounds service fee per order, paid by the guest**, and **no per-order fee for the venue** (was 49¢ guest plus 25¢ venue). It is set in `src/domain.mjs` (`pricing`).
- The check shows it as its own line, **Rounds service fee**, never inside tax. Tips are still calculated on the drinks only. Prices stay immutable snapshots, so orders placed before the change keep 49¢.
- The domain pricing test now expects 99¢ and checks a $0 venue fee. `npm test` 112/112, `npm run test:browser` 30/30.
- Open before charging real money: whether Massachusetts requires the fee in the first price shown, whether meals tax applies to it, and how Rounds collects it (a Square application fee needs Square's approval and is not built).

## Big-tip recognition and new tip choices (earlier this session)

- **Tip choices:** 18%, 20% (preselected for a new bag), 25%, 30%, an **Other** box for any whole percent (for 30% and up), and **No tip**. The old 0% and 15% buttons are gone; two browser tests now pick 18% and No tip instead, with the same assertions.
- **Big tip (25% or more), off by default.** Start with `ROUNDS_BIG_TIP=demo`; the demo pages have it on. Each order then carries `bigTip: true|false`, computed when the order is read, so switching it off removes the flag from existing orders at once (the same kill switch as Black). It never changes money: the tip charged is the guest's choice.
- **Guest:** 25% and 30% are marked. A note under the tips says what a big tip gets, and the review dialog confirms it. The pickup card, and the handoff screen after the bartender claims it, get marquee lights: bulbs chasing around the order colour, plus a "Big tipper" badge. This is unlike Black's slow swirl on a black card. When both apply, Black's look wins. The QR keeps its size and contrast. The lights stop for guests who ask for reduced motion.
- **Bartender:** big-tip orders go to the top of the waiting list with a gold edge and a **Big tip** tag. The tag stays on the ticket after the claim. The server's order is unchanged; the reordering is in the bartender screen.
- **A product decision to revisit before a pilot:** this deliberately serves big tippers first, which Black did not do. The wording promises "the top of the bartender's list", not a time. Whether guests who tip less wait noticeably longer at a busy bar is untested.
- Tests: domain test for the threshold (2499 vs 2500 basis points), the bartender's view and the kill switch; four browser tests for the tip choices, a custom 35% tip, the bartender's order and the feature off. `npm test` 112/112. `npm run test:browser` 30/30 (Linux; one earlier full run had a single intermittent failure in the 1280px demo-scanner test, which then passed 20/20 alone and in the next full run).

## Rounds Black demo and scan feedback (earlier this session)

- **Rounds Black stays off by default**, as AGENTS.md requires. Start with `ROUNDS_BLACK=demo` (PowerShell: `$env:ROUNDS_BLACK='demo'; npm start`) to show it. When on, every demo guest counts as a member; there is no membership system.
- Per the spec, recognition is per order: a voluntary tip of at least 20% (`minTipBps` 2000) gives `recognition: "black"`; otherwise `"standard"`. It is computed when an order is read, so switching Black off removes it from existing orders at once (the spec's kill switch). It is display only: the bartender queue is identical either way (domain test).
- The review dialog says once which screen the order gets. Under the bar it reads "Tips of 20% or more show the Rounds Black pickup screen. This order will show the standard one."
- The Black pickup screen has a black card with a slow gold-and-order-colour swirl (one turn every 6 s, no flashing) around the code, and "Rounds Black" at the top. The QR stays on white. Reduced motion holds it still.
- **Scan feedback:** the bartender's device plays a two-note chime and buzzes when a QR is scanned. The guest's phone plays a three-note chime, buzzes, and shows "Your bartender has your order." when the bartender takes the order. That event follows the scan and the ID check, and the guest's phone can only learn it from the server, within one 3.5 s refresh.
- Limits: browsers play sound and vibrate only after the person has touched the page (the app unlocks audio on the first tap). iPhone Safari has no vibration API, and its silent switch can mute web audio. Tablets rarely vibrate. None of this was tried on real devices.
- Tests that failed first: domain "Rounds Black recognition follows a qualifying voluntary tip...", and four of the five in `test/browser/black-and-feedback.spec.mjs`. The fifth ("with Black switched off, nothing mentions it") guards the default and passed from the start. The feedback test replaces `navigator.vibrate` and counts `OscillatorNode.start` calls; it cannot hear or feel anything.
- The offline shell cache is now `rounds-shell-v5`.

## Guest name card and demo scanner (earlier this session)

- The bag asks for **First name** and **Last name** under "Name for pickup". Orders store them in two new immutable columns (`customer_first_name`, `customer_last_name`; additive migration plus an update trigger). `customerName` is still "First Last", and older clients that send only `customerName` still work. Sending `customerName` together with the new fields is rejected.
- The bartender's lookup rows and the claim dialog lead with the last name in display type, then the first name, then "Green 1, Anchor". The bartender can ask "what's the last name on the order?" and confirm the colour and number.
- The pickup QR now encodes `rounds:claim:<order id>:<token>`, so a camera scan opens the right order's claim dialog ("QR matched this order"). The server still checks the token on claim. Older token-only codes fall back to manual matching.
- **Demo scanner** (local simulation only): a viewfinder card at the top of Find an order. It stands in for the bar tablet's camera by reading the pickup QR held by this browser's Customer session, so the token passes from the guest's screen to the bartender as a camera would carry it. The bartender session never receives tokens from the server. It must be removed or gated before a real pilot.
- Tests that failed first: domain "checkout keeps the guest first and last name apart...", HTTP "the pickup QR carries the order id...", and four in `test/browser/bar-lookup.spec.mjs` (name card, scanner placement at 390 and 1280 px plus scan-to-claim, empty scanner). `app.spec` and `pickup-code.spec` now fill the new First name / Last name fields; their assertions are unchanged.
- Not verified: a real camera reading the longer QR (it grew from 37 to 41 modules) under bar lighting.

## Pickup code and last name (earlier this session)

- When a QR is available, it leads the guest pickup screen at up to 320 px square on white (it was 148 px in a corner). The colour, number and word code sits under it in smaller display type, with the caption "QR code not working? Give the bartender this code and your last name." With no QR, the code stays huge as before.
- The bag asks for **Last name for pickup** (`autocomplete=family-name`) so it matches the guest's ID. The review dialog shows the last name only when one was given.
- The bartender's "Find an order" search also matches the last name.
- Fix: search fields' left padding lost to the generic input rule (equal specificity), so the magnifier icon covered the first letter. The rule now targets `input[type=search]`.
- `test/browser/pickup-code.spec.mjs` failed first (no last-name field), then passed. It checks the QR is at least 240 px wide on a 390 px phone, checks the caption, and finds the order by last name.
- Not verified: scanning the new QR with a real tablet camera under bar lighting. That belongs in the Phase 3 rehearsal.

## Visual direction "Last call" (earlier this session)

- The owner chose direction B from three mocked directions. Tokens, type and rules are in [AESTHETICS_STRATEGY.md](AESTHETICS_STRATEGY.md).
- `public/styles.css` was rewritten on those tokens: warm dark wood, amber as the one primary action, three radii, flat sections instead of boxed panels, and no all-caps labels.
- Fonts: Big Shoulders Display and Instrument Sans (SIL OFL), served from `public/fonts` and copied from `@fontsource` dev dependencies. The page makes no third-party requests.
- The guest pickup fills the screen in the order colour, with the identity in huge type. Bartender tickets carry a stripe in the order colour.
- Copy: no middle dots and no arrows on buttons. Order words show as names ("Anchor"), while accessible labels keep their original values.
- **Fix found by the restyle:** `app.close()` could hang for up to about 30 s when a browser held a connection that never sent a request; Chrome opens one for web fonts. It now drops such connections after a 1 s grace period. The HTTP test "closing the server does not wait for a browser connection that never sent a request" failed first (hung for over 2 minutes), then passed.

## UI simplification (earlier this session)

From a walkthrough of every screen at phone and desk width:

- Hero banners removed; each screen opens on its work. Staff screens keep an accessible heading.
- Manager totals appear on **Overview** only, in plain words (Orders, Charged, Refunded, Waiting for POS, Payments to check, Books).
- Rehearsal-only switches (POS outage, fail next capture) live in a collapsed **Rehearsal tools** section, apart from the real service controls.
- Guest menu: one compact row per drink, grouped by category; categories over 20 drinks show 10 and a **See all** button. Phone page height fell from about 26,600 px to about 6,400 px.
- Review lists each drink and explains a missing name; the pickup screen says the card is held, not charged, until the bartender starts the order.
- Menu source has a search box; notices no longer cover the action buttons; manager tabs wrap on a phone.
- `test/browser/simple-screens.spec.mjs` covers these. It was written after the code, not first, so it has only been seen passing.

## Earlier revision

- **Item availability:** `item_availability` table, `RoundsService.setItemAvailability`, `POST /api/menu/availability` (manager only). Checkout validates against venue availability. Original authorizations still replay idempotently. The bartender claim dialog warns about sold-out lines.
- **Service issues:** `orders.service_issue` (additive migration on existing databases), `reportIssue` (owning bartender) and `resumeService` (owner or manager) at `POST /api/orders/:id/issue|resume`. A held round cannot be prepared or served. Refunding it follows the existing refund path. A declined refund keeps an open issue held.
- **Server:** order actions now route through an explicit allowlist (`orderActions`) instead of indexing the service by URL segment.
- **Independent review:** no invariant violations. Four service-issue findings were fixed with regression tests (see [ASTRA_REVIEW.md](ASTRA_REVIEW.md)).
- **Tests:** 3 domain, 1 HTTP, 3 browser. One browser test covers the checkout lost-response + throttled-retry fix that the earlier review left unverified.
- **Docs:** README, this file, the failure-mode matrix and runbook updates (including the default port, 4317).

## Known limits and deferred work

- Smart Batch and batch locking (spec §9) are deferred, per [PRODUCT_SPEC.md](PRODUCT_SPEC.md). Only the by-order and by-drink views exist.
- Pausing individual bartenders or stations is not implemented. Pause is venue-wide.
- Food, Rounds Black and offline service stay off (AGENTS.md). Webhooks, disputes, backup/restore (Litestream to R2) and multiple bars were added later in this file; settlement against bank payouts is still not verified.
- A refund decline on a held round: tested since 2026-12-12 with the simulator's refund-decline fault (see "Review leftovers closed before real money" above). Not yet tried against the Square sandbox.
- Square: the sandbox runs the whole order and tab flow (see "Live sandbox run", 2026-12-10). Production Square is built but off until the user sets it up.
