# iPhone app: native features (user request, 2026-12-10)

The user asked for a brainstorm of everything the iPhone app could add, then for the features to be built. Their example: haptic and sound feedback for the bartender and the guest on a QR scan. A second goal is App Review guideline 4.2: an app that only wraps a website can be rejected, so the app should do things a browser can't.

## Brainstorm

| # | Feature | Who | Value | Cost and risk | Decision |
|---|---|---|---|---|---|
| 1 | Haptic and sound cues for each moment (scan read, scan miss, payment captured, new order, drink ready, handed off, tab closed, errors) | both | High. Bars are loud and hands are busy; a buzz and a chime confirm without looking | Low. Haptics plugin exists; Web Audio already plays tones | **Build** |
| 2 | Push notifications (APNs): "bartender has your order", "drinks ready", "tab closed", "bar's closing" for guests; "new order" for bartenders | both | Very high. The guest can pocket the phone. Strongest 4.2 argument | Medium. Server sender, device table, an APNs key from the user | **Build** (sends once the user adds the key) |
| 3 | Screen to full brightness while the pickup QR or hand-off screen shows, back after (like Wallet) | guest | High. A dim phone is the main reason a QR won't read | Low. A few lines of Swift | **Build** |
| 4 | Keep the screen awake natively on the QR screen and the bartender board | both | Medium. The web wake lock is unreliable inside the app | Low | **Build** |
| 5 | Native QR reading (Apple Vision) inside the existing scanner | bartender | High. Faster, reads angled and dim phones; falls back to the bundled decoder | Low-medium. One Swift method; the scanner UI stays as it is | **Build** |
| 6 | Universal links: the bar's table QR and pickup links open the app, not Safari | both | High for adoption | Medium. Server file and an entitlement; the user enables Associated Domains on the App ID | **Build** |
| 7 | Ask for an App Store rating after the third drink handed over | guest | Medium (store ranking) | Low. Apple limits how often it shows | **Build** |
| 8 | App icon badge: drinks ready (guest), orders waiting (bartender); cleared when the app opens | both | Medium | Low. Comes with push | **Build** |
| 9 | Live Activity / Dynamic Island: order status on the lock screen | guest | Very high polish | High. Needs a widget extension target and ActivityKit push; can't test without a Mac or device | Later |
| 10 | Tap to Pay on iPhone for bartenders (Square Mobile Payments SDK) | bartender | High for bars without terminals | High. Apple entitlement request, Square SDK, live payments rules | Later (needs the user and Square) |
| 11 | Apple Wallet pass for an open tab or pickup code | guest | Medium | Medium-high. Pass Type ID certificate and signing server | Later |
| 12 | Face ID to unlock staff mode or approve manager refunds | staff | Medium (security) | Medium. Must not weaken server checks | Later |
| 13 | Home-screen quick actions ("Show my code", "Order again") and Siri shortcuts | guest | Low-medium | Medium | Later |
| 14 | Share sheet: invite friends to the bar's menu | guest | Low-medium | Low | Later |
| 15 | Instant guest buzz at the moment of the scan (before the bartender confirms the claim) | guest | Small: the claim follows seconds later | Needs a new "scanned" server signal | Not now: the guest's cue fires on the claim, which is the moment that matters (the card is charged) |
| 16 | Offline order queue | guest | — | Breaks the payment rules (AGENTS.md keeps offline hand-off disabled) | No |

## What is built

### Cues (public/app.js)

One table maps each moment to a haptic and a short tone. In the app the haptic is native (Capacitor Haptics); in a browser, `navigator.vibrate` where it exists (Android). Tones are Web Audio, unlocked by the first tap as before. A "Sounds" switch in the account settings turns tones off (haptics stay).

| Moment | Who | Haptic | Tone |
|---|---|---|---|
| QR read | bartender | heavy impact | two quick high notes (as before) |
| QR not waiting here | bartender | warning | one low buzz |
| Capture confirmed after a claim | bartender | success | rising three notes |
| Capture declined or unknown | bartender | error | falling two notes |
| New order joins the waiting list (screen visible, at most every 5 s) | bartender | medium impact | one soft ding |
| A drink checked off | bartender | selection tick | none |
| Bartender has your order (claim captured) | guest | success | three rising notes (as before) |
| Drinks ready | guest | success twice | a brighter four-note chime |
| Handed off | guest | light impact | none |
| Tab closed | guest | success | two soft notes |

### Push (server)

- **Transactional outbox.** `#advance` (and the tab close) write a row to a `notices` table in the same transaction as the state change, so a rolled-back change sends nothing and a committed one is not lost on restart. After commit the service sends due notices; the worker tick retries what failed, for at most 15 minutes, then drops them. A notice never changes an order or moves money.
- **Events.** Guest: capture confirmed for a non-tab order ("Your bartender has your order"); fulfillment → ready ("Your drinks are ready: show Amber Fox 12"); tab closed with its total; bar closing (existing). Bartenders at the venue: authorization confirmed ("New order waiting: 3 drinks"). Text carries the pickup colour, word and number, never names, card data or amounts other than the guest's own tab total.
- **Two transports.** Web Push (existing, browsers) and APNs (the app). APNs uses token auth (ES256 JWT, refreshed every 50 minutes) over HTTP/2 to `api.push.apple.com`, topic = the bundle ID. Settings: `APNS_KEY_ID`, `APNS_PRIVATE_KEY` (a .p8 with Apple Push Notifications enabled; the Sign in with Apple key can't be reused unless it was made with APNs too), `APPLE_TEAM_ID` (already set). Not set → nothing is sent and the app doesn't ask for permission. 410 or `BadDeviceToken`/`Unregistered` deletes the device.
- **Devices.** `POST /api/push/apns {token}` binds a device token to the signed-in person, role and venue (a token moves to whoever signs in last on that phone). `DELETE` unbinds it; the app does that before signing out. Five newest devices per person and role. Account deletion forgets them.
- **Boundaries.** Demo mode never registers or sends. A guest only gets their own orders' notices; bartenders only their venue's.

### Native (ios-app)

- `RoundsDevice` plugin: `brightness({on})`, `keepAwake({on})`, `requestReview()`, `detectQR({image})` (Vision on a JPEG frame), `clearBadge()`.
- `@capacitor/push-notifications` with the AppDelegate forwarding the device token. Foreground notifications are not shown as banners (the page already cues); a tap opens the notice's page (same-origin paths only).
- Entitlements: `aps-environment`, `com.apple.developer.associated-domains` = `applinks:roundsdrinks.onrender.com`. The user must enable Push Notifications and Associated Domains on the App ID, or the signed build fails (troubleshooting table).
- Server: `/.well-known/apple-app-site-association` from `APPLE_TEAM_ID` and the bundle ID; 404 when the team ID is unset.

## Invariants and tests

- A notice row exists only if its state change committed (rollback test: a refused claim writes none).
- Customer notices reach only that customer's devices at that venue; bartender notices only that venue's bartenders; demo sends nothing.
- A device token rebinds to the latest signed-in person; deleting the account removes it.
- APNs: JWT header and claims, topic, path, payload; 410 deletes the device; a failed send retries and then expires; nothing is sent without the settings.
- AASA: exact JSON with the team ID; 404 when unset.
- Browser (mocked Capacitor): each cue calls the right native haptic; push registration posts the token; a notification tap navigates only to same-origin paths; brightness turns on with the QR and off after; the review prompt asks once after the third hand-off; sounds switch silences tones.

## Not verified (needs a real iPhone)

Vision decoding speed, brightness restore on app switch, notification delivery and badges, universal links opening the app, and the rating prompt (Apple shows it at most three times a year and never in TestFlight).

## After the independent review

- A phone that changes hands (rebind or unbind) drops the notices still queued for it.
- "Your bartender has your order", "ready" and "tab closed" fire only on the capture itself, never on a declined refund.
- New-order notices go only to current staff. Removal from the staff and "sign out other devices" forget the person's phones.
- The closing notice is queued in the tab's own transaction.
- Links whose path starts with `//` are ignored in the app.
