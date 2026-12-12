# Rounds — local service rehearsal

Rounds lets bar guests order and authorize drinks from their phone while the bartender stays in control of claiming, capturing, preparing and handing off each round.

> **This build is a local simulation.** Payments and the point of sale are persistent simulators on your machine. No real card is charged, no Square or other POS is connected, and the server refuses to run in production mode or on a non-loopback address. See [docs/RELEASE_GATES.md](docs/RELEASE_GATES.md) for what must happen before any real pilot.

## Run it

Requires Node **24.18 or newer (below 25)**. It uses the built-in `node:sqlite`.

```powershell
npm install
npm start
```

Open http://127.0.0.1:4317. Data lives in `data/` (three SQLite files). Delete that folder while the server is stopped to start from a clean demo.

Environment overrides: `PORT`, `ROUNDS_DATA_DIR`. `HOST` accepts loopback addresses only. Toast stays simulated unless the `TOAST_*` variables, `ROUNDS_TOAST_LIVE_READ=1` and `ROUNDS_TOAST_VENUE` (the bar it belongs to) are set (see [.env.example](.env.example)); live reads are read-only.

**Demo mode** (hosted servers with sign-in): start with `ROUNDS_DEMO=on` to put a **Try demo mode** button on the sign-in screen and the bar picker. It opens every view (Customer, Bartender, Manager tabs at the top) without an account. The demo is a separate world in `data/demo/`: its own databases, wiped at each start, with simulated payments and Toast and the pretend Bartender A, Bartender B and Manager. Demo sessions cannot reach accounts, staff, real orders or Square. **Exit demo** returns to sign-in. Tests: `test/demo.test.mjs`, `test/browser/demo-mode.spec.mjs`.

Big-tip recognition is off unless you start with `ROUNDS_BIG_TIP=demo` (PowerShell: `$env:ROUNDS_BIG_TIP='demo'; npm start`). It is always on in the stand-alone demo pages and in hosted demo mode (`ROUNDS_DEMO=on`), which is a separate world from real accounts and orders.

## Try the full flow

Use the three workspace buttons at the top. Each one keeps its own local demo session.

1. **Customer.** Add drinks, choose a tip, enter a pickup name, then choose **Check out your round** → **Place demo order**. You get a number on a color ("Green 12"), shown with your last name, and a real QR pickup code.
2. **Bartender.** Find the order by scanning the QR (browsers with `BarcodeDetector`) or by last name or number. Choose **Claim**, check the guest's ID, then press **ID checked · Charge**. Mark each drink made, then **Hand off** and **Right guest · Hand off**; a ready round read from the guest's own QR hands itself off after a short count, with **Wrong guest** to stop it. In **By drink**, tap a drink's tile to mark one made (**Undo** shows on the message for five seconds), or the strip under it to mark several across orders. Use **Transfer** to move an order to the other station. Use **Report issue** to hold an order when the guest is absent, a drink is unavailable or you cannot serve it, and **Resume** when service can continue.
3. **Customer.** Under **My orders**, choose **Confirm receipt**. This only records acknowledgment and never charges again.
4. **Manager.**
   - **Overview:** pause intake, Rush mode, simulate a POS outage, fail the next capture, set queue capacity, and run reconciliation.
   - **Orders & refunds:** cancel, transfer, resume, and full or partial refunds.
   - **Close out:** the nightly Toast close-out in three steps (review the sheet, ring it into Toast, verify). In this build Toast is simulated: **Enter in simulated Toast** rings the sheet in for you, with an optional rehearsed mistake.
   - **Menu availability:** import the menu from (simulated) Toast, review the diff, publish, choose which Toast drinks Rounds offers, and mark drinks sold out.
   - **Sync & event log:** the POS outbox and the audit trail.

   - **Bar tabs** (Overview → Settings): switch tabs on or off, set the hold ($60 by default), the last-call hour and how long after it open tabs close by themselves.

5. **Bar tab.** Customer → **Tab** → **Open a tab**: a $60 simulated hold. Bartender → **Tabs** → **Open** (or scan the guest's tab QR) → tick the ID check → add drinks. A drink goes on only while the tab, at a 25% tip, fits in the hold; the guest can **Raise limit**. The guest picks a tip (this charges nothing); the bartender closes the tab, which captures the total from the hold. After last call the guest gets a notice (push on the hosted app, a banner everywhere) and any open tab closes itself at the guest's tip or 25%.

   To rehearse the Toast close-out: Menu availability → **Import from Toast** → **Publish menu changes** → switch on a drink; Overview → **POS route: Toast nightly close-out** → **Save settings** (only while no orders are open or dated tonight); place and claim an order; then Close out.

## Rounds Bridge CLI

Read-only support commands (JSON output; exit 0 success, 1 failure, 2 usage):

```powershell
npm run bridge -- health
```

Also `validate-config`, `import-menu --dry-run`, `closeout <yyyy-mm-dd>`, `verify <yyyy-mm-dd> --dry-run` and `export-diagnostics --redacted`. See [docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md).

## Test it

```powershell
npm test
```

```powershell
npx playwright install chromium
```

```powershell
npm run test:browser
```

`npm test` runs domain, simulation, HTTP, Square-contract, Rounds Bridge and Toast close-out tests with `node:test`. `npm run test:browser` drives the UI in headless Chromium. `npm run mutation` (about 4 minutes, run by hand) mutation-tests the money code with StrykerJS. `npm run vendor:zxing` copies the ZXing QR decoder into `public/vendor`. `npm run boot:sign` bakes the iPhone app's launch sign from the header's sign into `public/boot/` (one picture and its layout); run it after changing the sign, and `npm test` fails until you do. The current results are in [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

## Layout

| Path | What it is |
| --- | --- |
| `src/domain.mjs` | `RoundsService`: checkout, claim/capture, preparation, handoff, issues, refunds, the outbox worker and reconciliation |
| `src/db.mjs` | SQLite schema, immutability triggers and transactions |
| `src/simulator.mjs` | Independent provider/POS simulator database with fault injection |
| `src/server.mjs` | Loopback-only JSON and static server, sessions, rate limits, QR codes |
| `src/bridge/` | Rounds Bridge: adapter contracts and capability levels, business dates, the close-out sheet and verifier, the read-only Toast client, mapping and simulator, and the CLI |
| `src/square*.mjs` | Sandbox-only Square contract scaffold. Not connected to the order flow |
| `public/` | Browser app: no framework, IndexedDB persistence, app-shell service worker |
| `demo/` | Builds the three stand-alone demo pages (see below) |
| `docs/` | Specs, invariants, failure-mode matrix, runbooks and review records |
| `reference/` | The original prototype and specifications. These are product input, not verified facts |

Engineering rules for contributors and agents are in [AGENTS.md](AGENTS.md).

## Bars

The bars on Rounds are listed in `src/venues.mjs`. Today both are made up: **O’Connor’s** (the default and the demo bar) and
**Fitzpatrick’s**, in Boston, each starting from the generic college-bar house menu in `src/house-menu.mjs` until it imports
its POS menu. To add a bar, add one entry there (a new, never-reused id); sessions, menus, settings, staff, QR codes, Square
connections, the bar picker and demo mode all key off that id. Nothing filed under one bar can reach another: the layers
are in `docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md`. The tests use the prototype menu as a fixture
(`ROUNDS_TEST_MENU=fixture`, set automatically under `node --test` and in `playwright.config.mjs`).

## Stand-alone demo pages (simulation only)

`npm run demo:build` writes three single-file pages to `demo/dist/`: `guest.html`, `bartender.html` and `manager.html`. Each page runs the real app and the real `RoundsService` in the browser. SQLite comes from sql.js (pure JavaScript, no WebAssembly), and the payment, POS and Toast simulators come along. Nothing reaches a network.

- Big-tip recognition is on: tips of 25% or more get marquee lights on the guest's pickup code and go to the top of the bartender's waiting list. The bartender and manager pages have a **Big-tip guest (30%)** button.
- Each page is locked to one role and keeps its own data in that browser's IndexedDB. The three pages do not share orders.
- The bartender and manager pages open mid-shift with sample orders, and have a **New guest order** button. The manager page also has the venue on the Toast close-out route, with a menu imported from simulated Toast.
- **Reset demo** (tap twice) wipes the page's data.
- The pages are set at O’Connor’s (a made-up bar, the first in `src/venues.mjs`) with its house menu. The build fails if any text it replaces in the app has changed.
- `demo/browser-api.mjs` mirrors the routes in `src/server.mjs`. There is no server boundary in these pages, so they say nothing about access control. Keep the two in step when routes change.

## Hosting the demo on Render (simulation only)

The app can answer on one public address behind Render's HTTPS proxy, but only with the owner sign-in turned on. Payments and POS stay simulated.

1. Create the owner sign-in locally: `npm run owner:hash -- <username>`, then type the password. Only a salted scrypt hash is saved, to the git-ignored `.env`.
2. Render service type: **Web Service** (not Static Site), runtime **Docker**: Render builds the repo's `Dockerfile` (Node 24, runtime dependencies only, Litestream added). Do not set `NODE_ENV=production`; the server refuses to start with it. Leave the health check path empty: the app answers only to its own host name.
3. Render environment variables: `ROUNDS_OWNER_USERNAME` and `ROUNDS_OWNER_PASSWORD_HASH`, copied from `.env`. Render sets `RENDER_EXTERNAL_HOSTNAME` itself, and the app uses it as its public host. Sign-in lockouts count the last `X-Forwarded-For` entry as the client. If another proxy is added in front (two append to the header), set `ROUNDS_PROXY_HOPS=2`; if a trusted edge sets one client-address header, set `ROUNDS_CLIENT_IP_HEADER` to its name instead. How to check which is right: `docs/THREAT_MODEL.md`, finding 16.
4. Durable storage. Render's free instances have no persistent disk, so without this every deploy, restart or sleep wipes orders and sign-ins. [Litestream](https://litestream.io) (open source) streams the five SQLite files in `data/` to an S3-compatible bucket about once a second and restores them when a new instance starts (`deploy/start.sh`, `deploy/litestream.yml`). With a free Cloudflare R2 bucket, set `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT` (`https://<account id>.r2.cloudflarestorage.com`), `LITESTREAM_ACCESS_KEY_ID` and `LITESTREAM_SECRET_ACCESS_KEY` from an R2 API token with Object Read & Write on that bucket only. Use the token's **Access Key ID** and **Secret Access Key** (64 hex characters), not its "token value" (which starts `cf…_`). A start-up error "S3 ... StatusCode: 401 ... Unauthorized" means the pair does not match: the Secret Access Key is the SHA-256 of the token value, and the Access Key ID is that token's ID. Without `LITESTREAM_BUCKET` the container logs a warning and runs without it. Limits: writes in the last second before a hard crash can be lost, and the four files are restored independently, so after a crash the simulated provider's file can be a second ahead of or behind the order database. A capture the order database never recorded would be left orphaned. That is tolerable for this simulation and must be solved (one database, or reconciliation against the provider) before any live payments. Only one instance may run against a bucket at a time.
5. Accounts. With the owner sign-in set, everyone signs in:
   - **Guests** create an account with email and password, or use **Continue with Google** / **Continue with Apple** when those are set up. The bar QR (Manager → Staff & bar QR → Download QR) opens `https://<host>/?venue=oconnors` (each bar its own; older `small-victories` codes open O’Connor’s), so the sign-in screen says which bar they are ordering at. A guest account can only use the Customer screens; its orders follow it to any device it signs in on.
   - **Staff** are invited by the owner: Manager → Staff & bar QR → name and role → **Create invite link**, then send the link (it works once, for 7 days). The person opens it, signs in or creates an account, and joins as a bartender or manager. Only the owner can invite or remove staff; removal takes effect on the person's next request. The owner signs in with the username from step 3 and manages every venue.
   - **Google** (free): in Google Cloud Console create an OAuth client of type *Web application*, add the authorized redirect URI `https://<host>/auth/google/callback`, and set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on Render.
   - **Apple** (needs a paid Apple Developer account): create a Services ID with Sign in with Apple, add the domain `<host>` and return URL `https://<host>/auth/apple/callback`, create a Sign in with Apple key, and set `APPLE_SERVICES_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` (the whole `.p8` file) on Render.
   - **iPhone app notifications** (optional): set `APNS_KEY_ID` and `APNS_PRIVATE_KEY` (the whole `.p8` of an Apple Push Notifications key) alongside `APPLE_TEAM_ID`; `APPLE_BUNDLE_ID` defaults to `com.roundsdrinks.app`. The start-up log says `APP NOTIFICATIONS: on` or names the setting that is wrong. With `APPLE_TEAM_ID` set, the server also serves `/.well-known/apple-app-site-association` so links open in the app. Details: `ios-app/README.md`.
   - Buttons for Google and Apple show only when their settings are present. A verified Google or Apple email that matches an email account nobody verified takes that account over and removes its password, so an account set up with someone else's address cannot be kept. If the account did confirm its email, Google or Apple simply joins it and the password keeps working.
   - **Email** (confirmation and password reset links). Set `EMAIL_FROM` (for example `Rounds <hello@your-domain.com>`, on a domain verified with the provider) and one of `RESEND_API_KEY` ([Resend](https://resend.com)) or `POSTMARK_SERVER_TOKEN` ([Postmark](https://postmarkapp.com)). A key without `EMAIL_FROM` stops the server at start. Without a provider, a hosted server says "Email is not set up on this server yet" instead of pretending to send; a local server (`npm start` without a public host) keeps a **simulated outbox** in memory instead: the sign-in screen and Account page show **Open local outbox**, and `GET /api/dev/outbox` lists the messages. Nothing leaves the computer and the outbox is empty after a restart.
   - **Confirm email.** New email accounts get a link (24 hours, works once). It confirms the address only when opened in a browser signed in to that account, so someone who signed up with another person's address cannot get it confirmed by that person clicking the link. Account shows **Verified** or **Not verified** with **Resend link**. Google and Apple accounts count as verified. The owner can add a self-made staff account by email (Staff & bar QR) only once its email is confirmed; otherwise use an invite link.
   - **Forgot password?** on the sign-in screen sends a reset link (30 minutes, works once; a newer request replaces the older link). The answer is the same whether or not an account uses the email. The reset sets the new password, marks the email confirmed and signs out every device; then sign in with the new password. Emails on request (reset links, resent confirmations) are limited to 5 an hour per email address and 20 an hour per network address.
   - Link tokens travel only in the link's `#fragment` (never sent to a server log or a Referer) and are taken out of the address bar at once; the database keeps only their SHA-256 hash. Nothing logs keys, tokens, links or email bodies. Demo sessions cannot reach any of these routes. Tests: `test/email-accounts.test.mjs`, `test/browser/email-accounts.spec.mjs`.
   - Limits: ten wrong passwords lock that account, and twenty lock that network address, for 15 minutes. Sign-up still says when an email is already taken. The email rate limits are kept in memory, so a restart resets them. Real delivery through Resend or Postmark has not been tried from this build: only the request shape is tested, against a stand-in.
6. "Remember me" keeps a sign-in for 30 days; without it the sign-in ends when the browser closes (and after 12 hours at most). Lockout is as in step 5: ten wrong passwords per account, twenty per address, for 15 minutes.
7. **Account settings.** Click your name in the header. Guests and staff can change their name, default tip, preferred way to pay and home bar; change or add a password (other devices are signed out); sign out every other device; or delete the account (past orders stay in the bar's records as receipts). New email accounts confirm they are 21 or older at sign-up. Google and Apple accounts confirm it once, before their first round.
8. **Payments: Square sandbox (test cards only).** Without settings, payments stay simulated and checkout shows a greyed-out Card / Apple Pay / Google Pay picker. To turn on Square's sandbox, set `SQUARE_SANDBOX_ACCESS_TOKEN`, `SQUARE_SANDBOX_LOCATION_ID` and `SQUARE_SANDBOX_APPLICATION_ID` on Render. These come from the Square Developer Dashboard, under the sandbox application's Credentials and Locations pages. Then:
   - **Card.** The card number is typed into Square's own secure field, which loads from Square in an iframe. Rounds receives only a one-time token. It never sees, logs or stores card numbers.
   - **Holds and captures.** Checkout places a hold for the exact total with `autocomplete: false`. The hold is captured only when a bartender claims the round, and voided on cancel or expiry. Every call uses the operation's own key as Square's idempotency key. A lost response or a Square outage leaves the round visibly unknown and blocked until Square's own record confirms it.
   - **Apple Pay.** Works only in Safari, and only after the domain is registered with Square. In the Square Developer Console, open the application, switch to Sandbox (or Production), choose **Apple Pay** → **Add Sandbox Domain** (or **Add Domain**), and download the verification file it gives you. Paste that file's whole contents into `APPLE_PAY_DOMAIN_ASSOCIATION` on Render; Rounds serves it at `/.well-known/apple-developer-merchantid-domain-association`. Deploy, then finish **Verify** in the console. Until then the tile shows "Unavailable". Apple doesn't accept test cards: in the sandbox use a real card in Apple Wallet (it isn't charged).
   - **Saved cards on tabs.** A guest can tick "Save this card for this tab". Rounds then saves the card with Square (Cards API, from the tab's own authorized hold, under a Square customer for that guest). When a drink won't fit, it places a bigger hold on that card without the guest, and the drink goes on once Square confirms it. The card is disabled at Square when the tab ends or the guest taps **Remove saved card**. Apple Pay and Google Pay can't be saved; those guests approve more room with one tap. Verified against the sandbox on 2026-12-10.
   - **Google Pay.** Works in Chrome with a Google account. Square's sandbox uses Google's test environment.
   - **Venmo.** Shown as "Soon". Square does not offer Venmo; it needs a PayPal / Braintree merchant account.
   - **Checking against Square.** Every ten minutes, and when a manager taps **Check with Square**, Rounds reads each recent payment back from Square and compares status, amount, refunds and order reference. A difference is an error on the reconciliation report. The check never moves money.
   - **Webhooks.** In the Square Developer Dashboard → Webhooks → Subscriptions, add `https://<host>/api/webhooks/square` with the events `payment.updated`, `refund.created`, `refund.updated`, `dispute.created` and `dispute.state.updated`, then copy the subscription's signature key into `SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY` (sandbox) or `SQUARE_WEBHOOK_SIGNATURE_KEY` (live). Unsigned or wrongly signed calls get 403. A webhook only records what Square says (a refund made in Square, a chargeback) and asks for an earlier check; it never captures, releases or changes an order.
   - **Each bar's own Square account (how money is split).** Each bar connects its own Square account under Manager → Payments, staff & QR → Connect Square. Guests then pay the bar directly; Square splits Rounds' share off each payment as an application fee to the Square account that owns the Rounds app (94¢ of the 99¢ fee; the other 5¢ covers Square's processing on it, so the bar never pays for Rounds' fee). Managers are not shown the fee. Set up in the Square Developer Console: OAuth page → Redirect URL `https://<host>/api/square/oauth/callback`, copy the application secret; add `oauth.authorization.revoked` to the webhook subscription. Settings: `SQUARE_SANDBOX_APPLICATION_SECRET` (sandbox) or `SQUARE_APPLICATION_SECRET` (live), plus `ROUNDS_TOKEN_KEY` (32 random bytes as 64 hex characters; it encrypts the bars' Square tokens; `openssl rand -hex 32`). Design: `docs/superpowers/specs/2026-12-10-square-connect-fee-split-design.md`.
   - **Live payments (off by default; only the owner turns them on).** Set `ROUNDS_LIVE_PAYMENTS=on` with `SQUARE_APPLICATION_ID`, `SQUARE_APPLICATION_SECRET`, `SQUARE_WEBHOOK_SIGNATURE_KEY` and `ROUNDS_TOKEN_KEY` from the production application. Bars connect their own accounts; a direct `SQUARE_ACCESS_TOKEN` or `SQUARE_LOCATION_ID` is refused in live mode. Rounds refuses to start in live mode without the owner sign-in, a public host, replicated storage (`LITESTREAM_BUCKET`) and the webhook key, and refuses to start if production keys are present without the switch. The header pill then says **Live**, and `/api/health` reports `"mode":"live"`.
   - **Limits.** The stand-in POS does not cross-check the capture itself.

9. **Monitoring and alerts** (both off unless set; details in [docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md#monitoring-and-alerts)).
   - `ROUNDS_OPS_TOKEN`: a random secret of 32 or more characters (`openssl rand -hex 32`). Turns on `GET /api/ops/status` for an uptime monitor, which must send `Authorization: Bearer <token>`. It answers 200 while nothing fails and 503 when something does (a payment stuck unknown for over 10 minutes, a stalled worker, a reconciliation error…), with check names, states, counts and ages only. Without the setting the route is 404; a shorter token stops the server at start.
   - `ROUNDS_ALERT_WEBHOOK_URL`: an https Slack or Discord incoming-webhook address. Alerts are posted as `{ "text", "content" }` when a condition opens, every 6 hours while it stays open, and when it clears. A failed post is retried after 15 minutes. Managers can also get them on their phone: Manager → Overview → **Alerts on this phone** (needs Web Push, so only on the hosted app). Alerts carry venue names, order numbers and amounts, never guest names, card data or keys.
