# Rounds threat model

Independent review, 2026-12-10, of commit `fcf19ec` (plan item 8 of `docs/superpowers/plans/2026-12-10-production-readiness.md`).
Method: read `src/` and `public/` end to end for the paths below, then wrote `test/tenant-isolation.test.mjs` and
`test/rate-limits.test.mjs`. A test marked `{ todo: 'security finding N' }` reproduces finding N and fails today; the suite stays
green so the gap stays recorded. Line numbers are for `fcf19ec`.

Scope is the hosted app as deployed (owner sign-in on, public host behind Render's HTTPS proxy, Square **sandbox**, simulated or
read-only Toast, optional demo mode). Live payments do not exist yet; findings that matter more once they do are marked so.

## Findings, ranked

| # | Severity | Finding | Test |
| --- | --- | --- | --- |
| 1 | High | Staff role granted to an unverified email | tenant-isolation, **fixed** (email verification, 2026-12-10) |
| 2 | High (hosted) | One client can spend every user's request budget | rate-limits, **fixed** 2026-12-10 |
| 6 | Medium now, High once live | No limit on payment authorizations per account or address (card testing) | rate-limits, todo |
| 7 | Medium | Ten throwaway accounts take all 40 pickup words and stop the venue taking orders | rate-limits, **fixed** 2026-12-10 (143 words, then two-word codes) |
| 4 | Medium | Address sign-in lock is reset by signing in to your own account | rate-limits, **fixed** 2026-12-10 |
| 5 | Medium | Anyone can keep the owner (or any staff email) locked out of sign-in | rate-limits, **fixed** 2026-12-10 (per account and address, plus 100 per account overall) |
| 10 | Medium | Rotating the owner password does not end existing owner sign-ins | tenant-isolation, **fixed** 2026-12-10 |
| 12 | Medium (latent) | Square and Toast credentials are per server, not per venue | review only |
| 9 | Low–Medium | `/auth/*/start` has no rate limit and each call stores a row until restart | rate-limits, **fixed** 2026-12-10 |
| 11 | Low | Expired sessions, sign-in states and demo sessions are deleted only at start-up | review only, **fixed** 2026-12-10 (swept every 10 minutes) |
| 8 | Low | One demo visitor can break the shared demo for everyone | rate-limits, **partly fixed** 2026-12-10 (sample patrons capped; demo settings still shared) |
| 3 | Low | `GET /api/menu` trusts a stale staff session token | tenant-isolation, **fixed** 2026-12-10 |
| 13 | Low | No HSTS, no `__Host-` cookie prefix, no Permissions-Policy | rate-limits, **fixed** 2026-12-10 (HSTS, `__Host-` cookie with a transition, Permissions-Policy) |
| 14 | Low | Workspace data stays in IndexedDB after sign-out on a shared device | browser sign-in spec, **fixed** 2026-12-10 |
| 15 | Low | The hosted server also answers loopback `Host` names | rate-limits, **fixed** 2026-12-10 |
| 16 | Low / verify | `X-Forwarded-For` last-hop rule is assumed, not verified on Render | rate-limits; rule **configurable** 2026-12-10, Render behaviour **still unverified** |
| 17 | Low | Sign-up reveals which emails have accounts | review only, **open**: needs a product decision (see below) |
| 18–22 | Info | See "Informational" below | review only |

### 1. High: "Add to staff by email" trusts an email nobody verified

- Where: `src/identity.mjs:331` (`grantByEmail` looks up `users.email` with no `email_verified` check); `src/identity.mjs:74` (sign-up
  stores the address unverified); route `src/server.mjs:346`.
- Exploit: the owner tells a new hire, jane@gmail.com, to make a Rounds account so the owner can add her. An attacker who knows the
  address (bar's Instagram, a group chat) signs up first with jane@gmail.com and any password. The owner clicks "Add to staff" for
  jane@gmail.com as manager. The attacker's account is now a manager: it sees every guest's name and order, pauses ordering, changes
  tax, waives close-outs, cancels guests' rounds and starts refunds. Jane's own sign-up fails with "email taken".
- Fix: refuse `grantByEmail` unless `email_verified = 1` (plan item 5 adds verification); until then, staff join only by invite
  link. Show the account's verified state in the staff screen.

### 2. High on the hosted server: the general rate limit is keyed by the proxy's address

- Where: `src/server.mjs:201`. Session-less writes are bucketed by `req.socket.remoteAddress`; on Render that is the proxy for every
  client. Purposes are split (`login`, `session`, `other`), but each is one bucket for the whole internet. The sign-in lockouts use
  the forwarded address (`src/server.mjs:210`); this limiter does not.
- Exploit: one anonymous client sends 601 `POST /api/session` (or `/api/login`, or any junk `POST /api/x`) a minute. Every guest and
  bartender then gets 429 when opening a workspace, signing in, signing up, entering the demo or accepting an invite, for as long as
  the client keeps it up. During service, nobody new can order and no bartender can reopen a workspace.
- Fix: bucket session-less requests by the same `address` the lockouts use (forwarded client address on the public host), keep the
  per-purpose split, and add a global ceiling only as a last resort with a much higher limit.

### 6. Medium now, High once live: nothing limits payment authorizations

- Where: `src/domain.mjs:592` (`checkout`) and `:956` (`openTab`). The only limits are three waiting rounds per guest
  (`:613`), one open tab per guest, and 600 requests a minute per session (`src/server.mjs:204`). A guest can cancel a waiting round
  (`:798`) and place another, or open a new session each time.
- Exploit: card testing. With Square on, each checkout sends a card token to `POST /v2/payments`. A script with one account (or many,
  thirty sign-ups an hour per address) tries stolen card tokens at hundreds a minute; declines cost the attacker nothing and count
  against the merchant's Square risk profile. Tab holds go up to $500 each.
- Fix: per account and per forwarded address, cap authorization attempts (for example 10 an hour) and declines (for example 3 an
  hour) before a cool-down; count tab holds and raises too. Log the counts for the alert loop (plan item 6). Ask Square about its own
  velocity rules before live.

### 7. Medium: the venue's 40 pickup words can be taken by ten accounts

- Where: `src/domain.mjs:17` (40 words), `:879` (`#freeWord` shared by rounds and tabs), `:29` (3 waiting rounds per guest).
- Exploit: ten throwaway accounts each place three rounds and open one tab: 40 words. Every other guest gets 503 "All order
  identifiers are in use" until the authorizations expire 30 minutes later; the script repeats. In the simulator this costs nothing;
  with Square it costs ten holds on prepaid cards. A manager can cancel each round by hand, but tabs need a bartender to close them.
- Fix: limit waiting rounds per forwarded address as well as per account; let a manager release all unclaimed rounds of one account
  in one action; size the word pool per venue (or add the colour and number as the identifier so 200 combinations exist).
- **Fixed 2026-12-10.** The pool is now 143 words (load-fix work), so it takes 36 accounts and 143 card holds to hold every
  single word; and once every single word is held, `#freeWord` hands out two different pool words ("Tiger Maple") from a random
  place among the 20,306 pairs instead of answering 503. Exhausting that needs about 5,000 accounts and 20,000 holds, against
  thirty sign-ups an hour per address and ten holds an hour per account. Normal nights still get one word. Not done: a per-address
  cap (a bar's Wi-Fi is one address) and a manager action to release one account's unclaimed rounds at once.

### 4. Medium: the address lock is cleared by any successful sign-in from that address

- Where: `src/server.mjs:230` (`addressFailures.clear(address)` on success).
- Exploit: an attacker with their own account guesses 19 passwords against 19 different accounts, signs in to their own account
  (counter back to 0), and repeats. Password spraying from one address is then limited only by the per-account lock (10 per account
  per 15 minutes), not the 20 per address the code intends.
- Fix: on success clear only the account counter, not the address counter; or count successes and failures separately.

### 5. Medium: anyone can keep the owner signed out

- Where: `src/server.mjs:224–227` (`accountFailures` keyed by the typed name only).
- Exploit: the owner username is fixed and short; staff log in with their emails. Ten wrong passwords from anywhere lock that account
  for 15 minutes, and ten more every 15 minutes keep it locked. During an incident the owner cannot sign in on a new device.
- Fix: key the account lock by (account, address) with a looser global account cap, or allow sign-in from a device that has signed in
  before (a long-lived device cookie) even while the account is locked. Alert the owner when their account is being locked.

### 10. Medium: owner sign-ins survive an owner password rotation

- Where: `src/identity.mjs:160` (`sessionUser` accepts any stored session for `'owner'` while an owner is configured).
- Exploit: the owner's password or a remembered cookie leaks. The owner sets a new `ROUNDS_OWNER_PASSWORD_HASH` and restarts. Every
  owner cookie made before, including the attacker's, keeps working for up to 30 days.
- Fix: store a short hash of the configured owner password hash with each owner session and refuse a session whose value no longer
  matches, or delete all owner sessions at start-up when the configured hash changed. Document "Sign out other devices" in the runbook.

### 12. Medium, latent: payment and POS credentials are per server, not per venue

- Where: `src/server.mjs:108–113` (one `SquarePayments` with one location for all venues), `src/server.mjs:46–59` (one Toast
  restaurant GUID). `venues` in `src/domain.mjs:16` has one entry today, so nothing is wrong yet.
- Risk: adding a second venue to `venues` would take its guests' money into the first venue's Square location, import the first
  venue's Toast menu, and verify its close-outs against the wrong restaurant. Order and tab scoping (verified below) would not help.
- Fix: before a second venue, move Square location and Toast restaurant to per-venue settings, check them in `checkout`, `openTab`,
  `importMenu` and close-out verification, and add a test that refuses a second venue without its own credentials.

### 9. Low–Medium: OAuth start is not rate limited and grows the session database

- Where: `src/server.mjs:454–464`; `/auth/*` is outside `/api/`, so the limiter at `:191–206` never runs. Each call inserts a row in
  `sign_in_states` (`src/identity.mjs:134`), deleted only by the constructor (`:64`).
- Exploit: a loop on `GET /auth/google/start` writes a row per request into `sessions.sqlite` on the same disk as the money database
  until the server restarts. Disk-full then fails payments (plan item 4 tests that path).
- Fix: apply the address limiter to `/auth/*/start`; delete expired states on insert (or in the worker tick).

### 11. Low: expired rows are deleted only at start-up

- Where: `src/sessions.mjs:17`, `src/identity.mjs:63–64`. Role sessions (`POST /api/session`, `POST /api/demo/session`), account
  sessions and sign-in states accumulate between restarts. A busy or hostile day grows the session databases without bound.
- Fix: sweep expired rows in the worker tick, and cap open role sessions per account.

### 8. Low: the demo is one shared world

- Where: `src/server.mjs:118–126` (one demo service), `src/demo-patron.mjs`, `/api/demo/patron` at `src/server.mjs:412–417`.
- Exploit: a visitor's demo bartender conjures 40 sample patrons (or the demo manager sets `paused: true`, tax 25% or tabs off). Every
  other demo visitor's order fails or the demo looks broken until a restart. No real data or money is reachable (verified below).
- Fix: give each demo visitor their own demo venue id (the service already scopes everything by venue), or reset the demo world on a
  timer; cap sample patrons per demo session.
- **Partly fixed 2026-12-10.** Sample patrons are capped at twelve waiting (unclaimed, open) at once in the demo world; more are
  refused with 409. With the two-word pickup codes (finding 7) the demo can no longer run out of codes either. Still open: a demo
  manager can pause ordering, change tax or turn tabs off for every demo visitor until a restart. The real fix is one demo venue per
  visitor or a timed reset; not small, so left for later. Test: rate-limits (twelve patrons, then 409; a visitor still orders).

### 3. Low: `GET /api/menu` trusts a session token without the account checks

- Where: `src/server.mjs:300–305`. It reads `sessions.get(known)` and shows the staff configuration if the token's role is staff,
  without the `working.userId === signedIn && canAct(...)` check every other route gets at `:323`.
- Exploit: a removed bartender (or anyone holding an old staff token with their own account cookie) keeps reading staff-only settings:
  `posRoute`, `captureFailure`, `roundsPaymentGuid`, `capacitySeconds`. Read-only, no orders or names.
- Fix: compute the actor for `/api/menu` the same way as at `:322–324` and fall back to the guest configuration.

### 13. Low: missing hardening headers

- No `Strict-Transport-Security` on the public host (`src/server.mjs:168–172`); the account cookie has `Secure` but not the `__Host-`
  prefix (`:148`); no `Permissions-Policy` (the camera is used for scanning, nothing else should be). `style-src 'unsafe-inline'` is
  needed by the current UI; it lets injected markup style itself if an escaping bug ever appears.
- Fix: add `Strict-Transport-Security: max-age=31536000` when `publicHost` is set, rename the cookie `__Host-rounds_account`, add
  `Permissions-Policy: camera=(self), geolocation=(), microphone=()`.
- **Fixed 2026-12-10.** HSTS on the public host. The hosted account cookie is `__Host-rounds_account` (`Secure`, `Path=/`, no
  `Domain`); the plain-http local app keeps `rounds_account`, where the prefix cannot be set. For the transition a hosted request that
  carries only the old `rounds_account` is still signed in, gets the same token under the new name for the time it has left, and the
  old cookie is cleared; every hosted account cookie write also clears the old name, and the new cookie wins when both are sent.
  Remove the fallback once 30 days (the longest sign-in) have passed since this deploy. `Permissions-Policy: camera=(self)` with
  microphone, geolocation, usb, serial, hid, midi, display-capture, accelerometer, gyroscope and magnetometer off, on every answer;
  payment, wake lock, share and clipboard keep the browser default (this site only) because checkout and pickup use them.
  Chromium's console shows no unrecognized-feature warning for this list (`bluetooth` was dropped for that reason). Tests:
  rate-limits (cookie name, move-over, precedence, sign-out clears both, local name; header on pages, API, assets and 404s).

### 14. Low: browser storage outlives sign-out

- Where: `public/app.js:585` (`signOut` does not clear IndexedDB); stored keys include the manager dashboard (`:1963`, events, outbox,
  reconciliation), orders and baskets keyed by role and id (`:51`).
- Exploit: on a shared bar tablet, the next person with devtools reads the previous manager's cached dashboard. API access itself
  ends with the cookie.
- Fix: delete the `rounds-local-v1` database and `rounds:*` storage keys on sign-out and on account switch.
- **Fixed 2026-12-10.** Sign-out and account deletion empty the IndexedDB workspace (sessions, orders, dashboards, QR codes, cached
  menu) and remove every `rounds:*` key in localStorage and sessionStorage except `rounds:venue` (the bar this device is at). A page
  that loads signed out, or a sign-in that ends mid-use, empties the IndexedDB workspace too, so a browser-session sign-in that ended
  when the browser closed leaves nothing behind. One exception, required by the retry rule: a checkout or refund whose outcome is not
  known keeps its pending request and key (the basket is cut down to just that), so a retry after signing back in reuses the original
  operation. Tests: `test/browser/sign-in.spec.mjs` (sign-out keeps only the two pending entries; a cookie-less reload leaves an
  empty store). Not covered: a poll already in flight at the moment of sign-out could write one entry back; the next signed-out
  load removes it. Another account signing in without a sign-out in between (both cookies valid) is not wiped; entries are keyed by
  account and actor, so the app never shows them, but devtools can.

### 15. Low: the hosted server answers loopback Host names too

- Where: `src/server.mjs:175–176`. With `publicHost` set the app listens on all interfaces and still accepts `Host: 127.0.0.1:PORT`.
  Such a request is treated as non-public: the address for lockouts becomes the socket (the proxy) and links use `http://127.0.0.1`.
- Exploit: needs a path through Render's edge with a loopback Host, which Render should not route; listed as defence in depth.
- Fix: when `publicHost` is set, accept only `publicHost` (keep a loopback-only health check if Render needs one).
- **Fixed 2026-12-10.** With `publicHost` set, every other `Host` gets 403 `HOST_DENIED`, loopback names included. One exception:
  `GET /api/health` with a loopback `Host` from a loopback socket (a probe from inside the container). Render's health check path is
  left empty (README), so Render only checks that the port is open; if one is ever set, it must send the public host name or it will
  get 403. Tests that sent `Host` through `fetch()` (a forbidden header, silently dropped) had been passing through the loopback
  loophole; they now send it with node:http (`test/hosted-fetch.mjs`). Test: rate-limits (pages, API reads and writes, OAuth start
  refused for three loopback names; container health answered; a foreign name refused).

### 16. Low / verify: forwarded address rule

- `src/server.mjs:210` uses the last `X-Forwarded-For` entry. That is correct if exactly one proxy appends the client address. If
  Render (or Cloudflare in front of it) appends its own hop last, every client behind one edge shares a lock and twenty wrong passwords
  lock out a whole region. Not checkable from here (no requests to the live host); confirm with a test request on Render and record
  the result. `test/rate-limits.test.mjs` covers the intended behaviour.
- **Configurable 2026-12-10; still not verified on Render.** Render's documentation could not be read from the review machine
  (render.com is outside its network allow-list) and no request was sent to the hosted site, so the rule is still an assumption. It is
  now a setting: `ROUNDS_PROXY_HOPS=N` takes the Nth entry from the end (default 1), or `ROUNDS_CLIENT_IP_HEADER=<name>` reads one
  header a trusted edge sets (for example `true-client-ip` or `cf-connecting-ip`, only if Render documents that it sets and
  overwrites it) and ignores `X-Forwarded-For`. Bad values (0 or more than 5 hops, both at once, `cookie`, `host`, `x-forwarded-for`)
  stop the server at start. Test: rate-limits (two hops: one client through three edges shares one lock, other clients do not, a
  forged front entry does not move it; header mode; bad settings refused).
- How the owner checks it, with a throwaway account (it locks the address for 15 minutes): from phone data (network A), enter 20
  wrong passwords for made-up emails; then sign in correctly from a laptop on another network (B). B must sign in and A must get
  "Too many wrong passwords". If B is locked too, the last entry is an edge address shared by both: set `ROUNDS_PROXY_HOPS=2` and
  repeat. If A is never locked, the last entry changes per request (a client-controlled or rotating value): stop and look at the
  headers Render sends before going live.

### 17. Low: account enumeration

- `POST /api/signup` answers `EMAIL_TAKEN` (`src/identity.mjs:87`); sign-in itself does not leak (decoy hash, one message). Limited by
  thirty sign-ups an hour per address. Acceptable for now; email verification (plan item 5) can make sign-up answer the same either way.
- **Not fixed (2026-12-10), needs a product decision.** Sign-up signs a new guest straight in so they can order at the bar, and
  `test/email-accounts.test.mjs` relies on that. While a new account works at once, sign-up cannot hide which emails exist, whatever it
  answers: an attacker signs up with an email and a random password, then signs in with that pair; it works exactly when the email
  was new. Answering the same way (and emailing the existing owner "you already have an account") only helps if a new account
  cannot be used until its email link is clicked. That would make a guest at the bar open their email before their first order.
  Options for the owner: keep it (Low; same limits as now), or hold new password accounts until confirmed (Google and Apple
  sign-in stay instant). Until then the 409 `EMAIL_TAKEN` answer stays, since a uniform answer alone would not close it.

### Informational

- 18. Tab drinks (`src/domain.mjs:1031`) do not need the guest's tab code; any bartender at the venue can ring a drink onto any open
  tab up to its hold. This is the approved tab design (the bartender is trusted, the guest sees every line live); note it for the
  pilot checklist.
- 19. `option()`, `empty()` and `panelHeading()` (`public/app.js:28–30`, `:669`) take raw HTML. Every current caller escapes user text
  (see the XSS review), but a future caller passing a name would inject markup. Consider an `html` tagged template that escapes by
  default.
- 20. `public/sw.js:31` accepts a push `url` that starts with `/`, which includes `//other.host`. The payload is encrypted by the server
  and built from a venue id, so nobody else can set it; tighten to `startsWith('/') && !startsWith('//')`.
- 21. A guest's order view includes `ownerId` (`src/domain.mjs:528–545`), the bartender's account id. Harmless today; drop it from
  the guest view.
- 22. `subscribePush` (`src/domain.mjs:1300–1315`) moves an existing endpoint to whoever registers it last. That is right for one phone
  shared by two accounts and needs the endpoint URL, which only the browser knows. No change needed.

## Assets

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Money operations (authorize, capture, void, refund, tab hold/raise/release) | `payment_operations`, `tab_operations`, ledger in `rounds.sqlite`; Square journal | Wrong capture or refund is real money once live |
| Card tokens (Square `sourceId`) | Browser (Square iframe) → `payment_operations.params` | Single-use, short-lived; never a card number (`src/payments/square-provider.mjs:89`) |
| Accounts | `users`, `user_sessions` in `sessions.sqlite`; owner from env | Takeover gives orders, settings, staff roles |
| Staff roles | `staff`, `invites` | Bartender captures payments; manager refunds, waives, configures |
| Tab holds | `tabs`, `tab_operations` | Drinks are handed over before capture, capped by the hold |
| Pickup and tab QR tokens | `orders.claim_token`, `tabs.claim_token` | Identify the guest at the bar |
| Push subscriptions | `push_subscriptions` | Endpoint plus keys reach a guest's phone |
| Secrets | env: Square access token, Google client secret, Apple key, owner password hash, Toast client secret; VAPID private key in `server_keys` | Full provider access |
| Venue configuration, close-outs | `venue_config`, `closeouts` | Pausing, tax, POS route, what is rung into Toast |

## Actors

| Actor | Can legitimately | Must not |
| --- | --- | --- |
| Guest | Order, open a tab, see own orders and codes, cancel own unclaimed round, pick a tab tip | See or change anyone else's records; charge themselves; do staff work |
| Other guest | The same, for themselves | Reach the first guest's orders, tabs, codes, account |
| Bartender | Claim (capture), prepare, serve, report issues, ring drinks onto tabs, close tabs | Manager or owner actions; work another bartender's round |
| Manager | Everything a bartender can plus refunds, cancels, config, menu, close-outs, dashboard | Manage staff (owner only) |
| Owner | Everything at every served venue, staff invites and removal | n/a (env-configured) |
| Staff of another venue | Their own venue | Anything at this venue |
| Anonymous internet | Health, bar list, sign-in options, sign-up, sign-in, OAuth, demo | Anything else |
| Demo visitor | Every view in the demo world | Accounts, staff, real orders, Square, real Toast |

## Trust boundaries

### Browser ↔ server

Threats: CSRF, cross-site reads, DNS rebinding, session theft or fixation, XSS, role forgery, IDOR across guests and venues,
request floods.

Controls (verified):
- Host allow-list against DNS rebinding (`src/server.mjs:175–177`); Origin and `Sec-Fetch-Site` checks on every write and every API
  read (`:182–184`); JSON-only bodies with a UTF-8 check (`:61–77`) force a CORS preflight that is never answered; no CORS headers.
- Account cookie `HttpOnly; SameSite=Strict; Secure` on the public host (`:148`); a new random token per sign-in (no fixation);
  sign-out deletes the server row. Role sessions travel in `X-Rounds-Session`, are bound to the account that opened them and re-checked
  against the staff table on every request (`:322–324`).
- Every order, tab, close-out and menu-import lookup is scoped by venue and, for guests, by customer (`src/domain.mjs:517`, `:850`,
  `:1578`, `:425`); roles are enforced in the domain (`requireActor`, `:94`), not only in routes.
- CSP `script-src 'self'` (plus Square's hosts only when Square is on), `frame-ancestors 'none'`, `base-uri 'none'`,
  `form-action 'self'`, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `Cache-Control: no-store` (`:168–172`).
- 500 errors return a fixed message and log only the error code (`:493–497`).

Gaps: findings 2, 3, 4, 5, 6, 7, 10, 13, 14, 15, 16, 17.

### Server ↔ Square

Threats: double capture, capture without confirmation, credential leak, SSRF via provider URLs, mismatched records.

Controls: sandbox host fixed in code; `redirect: 'error'`, 12 s timeout; every Square payment checked for location, reference and
amount (`src/payments/square-provider.mjs:74–80`); operation key reused as Square's idempotency key; network errors become retryable
codes, never raw bodies; the access token is a private field and never logged. Gaps: finding 6 (velocity), finding 12 (one location).

### Server ↔ Toast

Live reads only with explicit opt-in and all credentials (`src/server.mjs:46–52`); writes are a manager ringing a sheet in by hand;
the simulator is a local SQLite file. Gap: finding 12.

### Server ↔ push services

Endpoints restricted to the browsers' push hosts, https, no port, no userinfo (`src/push.mjs:7–17`), checked again before sending;
`redirect: 'error'`, 10 s timeout; payload encrypted per RFC 8291. Push is on only with a public host. No SSRF path found.

### Server ↔ Google and Apple

State, PKCE verifier (Google) and nonce are random, stored hashed, bound to the browser by an HttpOnly binder cookie, single use, ten
minutes (`src/identity.mjs:134–150`); the ID token comes straight from the token endpoint and its issuer, audience, `azp`, expiry and
nonce are checked (`src/oauth.mjs:26–33`); redirect targets are fixed. A verified provider email takes over an unverified password
account and ends its sessions (`src/identity.mjs:112–132`). Gap: finding 9; finding 1 is the same unverified-email root cause.

### Demo world ↔ real world

Separate session store and databases under `data/demo`, wiped at start, simulated payments and Toast regardless of env
(`src/server.mjs:118–126`); a demo token is looked up only in the demo store and selects the demo service (`:195`, `:358`); account,
session, invite, staff and venue-QR routes refuse demo tokens (`:259–261`); the demo service has no push. Verified by tests below,
including with the owner's real cookie sent beside a demo token. Gaps: finding 8 (shared demo); the demo databases share the disk with
the real ones (finding 11 makes that worse).

## Review notes (what was read and found to hold)

- Password hashing: scrypt N=32768, r=8, p=1, 16-byte salt, 32-byte key, `timingSafeEqual`; cost pinned on verify; decoy hash for
  unknown emails so timing and messages match (`src/accounts.mjs`, `src/identity.mjs:20`, `:94–107`).
- SQL injection: every statement is parameterized. The only interpolated identifiers come from fixed maps (`configFields`,
  provider column names) or internal code (`#advance`). `__proto__` keys in JSON are rejected by `Object.hasOwn` checks.
- XSS: all 26 `innerHTML` sinks in `public/app.js` were traced. Every user-controlled value (guest first/last/customer names,
  account and staff names, emails, invite names and links, waive reasons, finding and reconciliation messages, menu item names,
  categories, descriptions and modifiers from Toast, event details) passes through `escape()` (`public/app.js:7`). Toasts and payment
  errors use `textContent`. Search and aria labels built from names are escaped or not inserted as HTML. CSP would block script even
  if one were missed. See informational 19.
- SSRF: outbound fetches are Square (fixed host), Google and Apple token endpoints (fixed), push (allow-list), Toast (env host,
  operator-controlled). No user-supplied URL is fetched.
- Secrets and card data in logs: `console.*` calls log error codes, operation keys and error messages; Square errors are mapped to
  codes before they become messages; no token, cookie, password or card token is logged. The demo patron returns a claim token only
  inside the demo.
- Idempotency keys: checkout keys are unique per (venue, customer) (`src/db.mjs:80`), refund keys per order, tab-line keys per tab, tab
  raise keys per tab. A replay with different parameters is a 409; another guest's key cannot collide with or replay yours.
- Timing: tokens are compared through SHA-256 lookups; the claim-token comparison in `claim` is not constant-time, but staff can claim
  without it anyway.
- Error messages: domain errors are fixed strings; unknown errors become a generic 500. Venue names are the only data in role errors.
- Service worker: caches only the static shell; `/api/` and `/auth/` always go to the network, so no private data is cached by it
  (`public/sw.js:15–23`). See finding 14 for IndexedDB.
- Invite links carry the token in the URL fragment; invites are single use, seven days, revocable, stored hashed.

## Verified as holding (tests)

`test/tenant-isolation.test.mjs`:
- Every `/api/...` route literal, order action, tab action, close-out action and account action in `src/server.mjs` is listed in the
  test's route table (the test fails if a new route is added without review).
- Another venue's guest, bartender and manager (same actor ids as this venue's staff) get 403/404 on every record route (orders, tabs,
  QR codes, close-outs, simulated Toast entry, menu import publish), see empty lists, an empty dashboard and draft, and their config
  and menu writes land on their own venue only. A snapshot of this venue is identical before and after.
- A guest gets 404 on every record of another guest and empty lists; only the owner of a round or tab sees its code.
- Role matrix: guests are refused every staff and manager route; bartenders every manager route (dashboard, config, reconcile, sync,
  menu, close-outs, venue QR, refund, simulated Toast); staff every guest-only route (checkout, tabs, tip, raise, confirm, QR codes,
  push subscribe); a second bartender cannot work the first one's round; a bartender cannot cancel; extra `role`/`venueId` fields are
  ignored.
- Hosted: a session token is worthless with another account's cookie or none; account routes only touch the cookie's own account;
  guests cannot open staff sessions or use made-up invites; an invited bartender cannot open a manager session or do manager work; an
  invited manager cannot do owner work; a session for an unserved venue is refused, even for the owner.
- Demo: demo guest, bartender and manager tokens, with and without the owner's real cookie, get 403/404 on every real record and every
  account and staff route; the real dashboard, records and config are unchanged by demo config, availability, reconcile and patrons.
- Mutation checks (run by hand, then restored): removing the venue check from `#scopedOrder` fails the other-venue test; removing the
  customer check from `#scopedTab` fails both guest tests; sending demo sessions to the real service fails the demo test.

`test/rate-limits.test.mjs`:
- Ten wrong passwords lock one account (Retry-After 900) without locking neighbours; twenty lock the forwarded client address on the
  hosted server but not other addresses; a forged first `X-Forwarded-For` entry does not move the count; account-page password checks
  share the lock.
- Each working session has its own budget (QR codes count); session-less reads are free; demo session creation is counted; sign-in
  has its own bucket.
- Thirty sign-ups an hour per address (Retry-After 3600).
- Three waiting rounds and one open tab per guest; accounts holding every single pickup word still leave honest guests a unique
  two-word code (finding 7).
- Push: five devices per guest; non-push hosts (loopback, metadata, http, look-alike, IPv6 loopback) are refused; staff cannot
  subscribe; nothing is sent on subscribe.

## Limitations

- No request was sent to the hosted site; Render's `X-Forwarded-For` behaviour (16) and edge routing (15) are unverified.
- Browser-level XSS was reviewed by reading code, not by fuzzing the rendered UI.
- Square, Google, Apple and push services were not contacted; their behaviour is taken from the code's checks and the existing tests.
- Dependency audit (`qrcode`, dev dependencies) was not run.
- Only one venue exists, so cross-venue tests use a session row written straight into the session store.
