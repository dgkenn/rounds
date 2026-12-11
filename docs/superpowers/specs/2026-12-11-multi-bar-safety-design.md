# Multi-bar safety: nothing ordered at one bar lands at another

Date: 2026-12-11. Asked by the owner: "a drink ordered at bar 1 must never be registered at bar 2 … several redundant
features to prevent this … brainstorm other similar issues related to multiple bars and prevent them."

Rounds now runs two bars on one server (O’Connor’s and Fitzpatrick’s, both made up; `src/venues.mjs`). An order, tab,
charge, refund, POS sale or close-out filed under the wrong bar would charge a guest for the wrong bar, pay the wrong
business and break both bars' books. So no single check is trusted alone. Each layer below would stop the mistake by
itself, and each has a test that fails when the layer is removed (mutation-checked, see PROJECT_STATUS).

## The layers

| # | Layer | Where | Kind | Test |
|---|---|---|---|---|
| 1 | Every session belongs to exactly one bar; every read and write is scoped to the session's bar on the server | `src/sessions.mjs`, `src/domain.mjs`, `src/server.mjs` | prevent (existing) | `test/tenant-isolation.test.mjs`, `test/venues.test.mjs` "two bars on one server" |
| 2 | The page names the bar it shows (`X-Rounds-Venue`); a session for any other bar is refused (409 `WRONG_BAR`) before anything is read or written. The app then drops that session and reopens the bar on screen | `checkShownBar` in `src/server.mjs`, `request()`/`wrongBar()` in `public/app.js` | prevent (new) | "layer 2" |
| 3 | Everything kept on the device is per bar: sessions, menu copy, basket, pending payments and retries, the seat a guest scanned. A seat link that doesn't name its bar is ignored, never guessed | `sessionKey`, `catalogKey`, `accountKey`, `spotHere` in `public/app.js` | prevent (new) | browser: bar switching |
| 4 | Pickup and tab QR codes carry their bar. A code from another bar is turned away by name ("this round is for O’Connor’s") before it is looked up, claimed or charged | `/api/orders/:id/qr`, `/api/tabs/:id/qr`, `parseScan`/`otherBarOf` | prevent (new) | browser: wrong-bar scan |
| 5 | A checkout or tab key already used at one bar is refused at another (409 `wrong_bar`), so a retry that somehow reaches the wrong bar can never become a second order or a second hold | `#refuseKeyFromAnotherBar` in `src/domain.mjs` | prevent (new) | "layer 5" |
| 6 | Payments run from the order's own recorded bar (`params.venueId`), and one Square location can be connected to only one bar | `#newPayment`, `#locationTaken` in `src/payments/square-connect.mjs` | prevent (existing) | `test/square-connect.test.mjs` |
| 7 | Old ids are mapped one-to-one (`renamedVenues`); a bar id is never reused | `src/venues.mjs` | prevent | "old links … open O’Connor’s" |
| 8 | The database refuses an event, payment operation, POS request, tab operation, tab order or close-out line whose bar differs from the order, tab or close-out it belongs to, whatever the code does | triggers `one_bar_*` in `src/db.mjs` | prevent (new, last line) | "layer 8" |
| 9 | Unexpected wrong-bar refusals are reported from the phone (`check` report "wrong bar: …") and show up in `scripts/diagnose.mjs` | `wrongBar()` | detect (new) | — |

## Other multi-bar hazards, and what handles each

- **Guest switches bars with a basket.** The basket was saved per person, not per bar. Fixed (layer 3): a basket stays with its bar.
- **Same drink ids at both bars.** Both bars start from the house menu, so ids match. Prices are always taken from the session's bar
  (layer 1), and a basket never crosses bars (layer 3).
- **Bartender works two bars.** Separate sessions per bar (layer 1, 3); roles are per bar (`identity.canAct`).
- **Two browser tabs on two bars.** Each tab sends its own bar (layer 2); the shared "remembered bar" only picks the starting bar.
- **A seat QR from bar 1 used at bar 2.** The seat is kept with its bar and used only there (layer 3).
- **A notification for bar 1 tapped while the app shows bar 2.** The notice opens the orders/tab view; data comes from the session
  for the bar on screen (layers 1–2). Follow-up: deep links should carry the bar and switch to it (phase 2 below).
- **Wrong Square account.** Each bar connects its own; a location can't be shared (layer 6).
- **POS (Toast).** The simulated Toast is one restaurant shared by every bar. Before live POS writes, each bar needs its own POS
  connection and the bridge must refuse a bar without one. Live POS writes stay off (AGENTS.md).
- **Close-outs and reports.** Built per bar from the bar's own orders; the database refuses a close-out line from another bar (layer 8).
- **Time zones.** Each bar keeps its own business day (`venue_config.time_zone`, default from the registry).
- **Renamed bar.** Old links, QR codes, saved choices, staff, invites, settings, sessions, devices and Square connections move to the
  new id at start; history (orders, tabs, events, close-outs) is immutable and stays under the id it was written with.

## Phase 2 (not built yet)

- Notification and universal-link payloads carry the bar and switch to it before opening an order or tab.
- The bar's name shown at every commitment point: "Pay $24 at O’Connor’s", the pickup screen, the bartender header. Part of the
  bartender and start-page redesigns.
- A periodic audit in the ops alerts that re-checks the cross-table bar consistency of existing rows.
- Hosted sessions refuse a request that doesn't name its bar (today the default bar is used, and layer 2 catches a mismatch).
