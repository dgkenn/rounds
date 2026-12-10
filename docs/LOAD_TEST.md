# Load and endurance test (local simulation)

Item 7 of `docs/superpowers/plans/2026-12-10-production-readiness.md`. **Local only:** the harness starts its own Rounds server on
127.0.0.1 with the persistent provider simulator and simulated Toast, and refuses any other address. It never contacts Square, Toast,
Render or any remote host. Nothing here is evidence about the hosted app or a real provider (see [Limits](#limits-of-this-test)).

## How to run

```bash
export PATH=/root/.npm/_npx/387698761821791d/node_modules/node/bin:$PATH   # cloud container: Node 24
npm install
npm run load -- friday                       # busy Friday: 200 guests, 4 bartenders, ~10 min wall clock
npm run load -- soak                         # 30 min steady moderate load (6 guests a minute)
npm run load -- soak --minutes=2             # shorter soak (checked: 2 min, all checks pass)
npm run load -- history                      # polled reads against a growing order history (250 → 4000 orders)
```

Each run prints a report and writes `report.md`, `results.json` (every number below) and `server.log` to
`$TMPDIR/rounds-load-<scenario>-<time>/` (or `--out=DIR`). Exit code 1 if any money invariant fails. The data directory is a fresh
temp folder, deleted afterwards unless `--keep-data`.

| Option | Default | Meaning |
|---|---|---|
| `--guests` | 200 (soak: rate × minutes) | Guests in the night |
| `--minutes` | 10 (soak 30) | Arrival window; Friday arrivals fill the first 60% (busiest a third of the way in), last call at 85% |
| `--rate` | 6 | Soak: guests arriving per minute |
| `--night-hours` / `--compression` | 4 h → 24× (soak 12×) | How much faster than real time pauses and drink-making run |
| `--bartenders` | 4 | Bartender devices |
| `--auth` | `accounts` | `accounts`: the hosted setup (owner sign-in, every guest signs up, staff granted by the owner, identity checked on every request). `local`: no accounts, local Bartender A/B (only two staff identities exist, so 4 devices share 2 ids) |
| `--tab-share` | 0.15 (soak 0.10) | Guests who open a bar tab instead of ordering rounds |
| `--min-rounds` / `--max-rounds` | 1 / 3 (soak 2) | Rounds per round-ordering guest |
| `--cancel-share` / `--refund-share` / `--race-share` | 0.08 / 0.03 / 0.03 | Rounds the guest cancels; served rounds the manager part-refunds; claims two bartenders scan at once |
| `--poll-ms` | 3500 | Screen refresh, as `public/app.js` |
| `--faults-every` | 15 s | Arm one simulator fault in turn: lost capture answer, lost authorization answer, POS outage, lost void answer (0 = off) |
| `--worker-interval` / `--rate-limit` | 2000 ms / 600 a minute | Passed to `createApplication` (the production defaults) |
| `--probe` | on for Friday | Rate-limit probe at mid-night |
| `--seed` | 20261210 | Choices are seeded; timing is not |

### What the harness does

`scripts/load/run.mjs` forks `scripts/load/server-child.mjs`, which calls `createApplication({ dataDir, workerInterval, rateLimit, owner })`
and `app.listen(0)` in its own process, so the server's RSS, heap, CPU and event-loop delay are measured apart from the load generator.
Every actor is its own HTTP client (`scripts/load/http-client.mjs`) with its own keep-alive pool, session token and account cookie. Each
guest connects from its own loopback address (127.1.x.y), as phones on cellular data would; staff share 127.0.0.1.

- **Guests** sign up (`POST /api/signup`, real scrypt), open a customer session, read the menu, then either order 1–3 rounds of 1–3 drinks
  with the client's `expectedTotal`, a tip and one idempotency key per round, or open a tab. A round is placed, sometimes cancelled, then
  the guest walks to the bar, fetches the pickup QR, joins the line and waits. While waiting the phone polls `/api/menu`, `/api/orders`
  and `/api/tabs` every 3.5 s like the app; between rounds it is in a pocket. Half confirm receipt. A lost authorization answer is
  waited out by reading the order, never by placing a new one.
- **Tab guests** open a tab (hold $60), come back 2–5 times for 1–2 drinks, raise the limit when told the tab is full (60% of the time),
  then pick a tip and ask to close; 12% walk out and the bartender closes at the 25% auto-close tip; 5% never order (hold released).
- **Bartenders** poll like the app and take the next guest in line: look the order up, claim it with the scanned claim token, wait for a
  confirmed capture (if the answer was lost, they read the order until the worker confirms it — drinks are never made before),
  prepare each drink for its prep time ÷ compression, and serve. They ring tab drinks one by one (handed over at once, inside the hold),
  and close tabs with the current version. 3% of claims are scanned by two bartenders at the same moment.
- **The manager** polls menu, orders, tabs and the dashboard every 3.5 s, part-refunds 3% of served rounds (keyed), and presses
  reconcile every 2 minutes.
- **429s:** a refused request makes that device wait for `Retry-After` before anything else it sends, then repeats the same request (it
  was refused before running). Writes are repeated after no answer or a 5xx only when they carry an idempotency key, which the repeat
  reuses. 429s are counted separately from errors. The probe makes one "stuck" phone hammer `/api/orders` with 8 requests in flight
  until refused, then honours `Retry-After`.
- **At the end** the manager presses reconcile until no payment is uncertain and no POS entry is pending, the server stops, and
  `scripts/load/invariants.mjs` opens `rounds.sqlite` and `provider.sqlite` read-only and checks the money.

## Machine

All runs: cloud container, 4 vCPUs (Intel Xeon @ 2.30 GHz), 16 GB RAM, no cgroup CPU or memory limit visible
(`/sys/fs/cgroup/cpu.max` and `memory.max` absent), local disk, Node v24.23.0, 2026-12-10. Load generator and server share the 4 CPUs.
`npm test` on the same tree: 216 tests, 216 pass (the harness changes nothing in `src/` or `public/`).

## Results: busy Friday (200 guests, 4 bartenders, 10 min, accounts on)

`npm run load -- friday` — active 546 s; 14,749 requests (26.8/s); all routes p50 / p95 / p99 = **3.8 / 71.9 / 115.2 ms**;
no request without an answer, no 500; one `503 intake_capacity` (every pickup word in use; the client repeated it with the same key
and it succeeded — in this recorded run the client's generic 5xx retry absorbed it, so the outcome counter shows 0; the client now leaves
that answer to the guest's wait-and-retry logic); 40 expected 4xx; 8 × 429 (all from the probe).

Outcomes: 326 rounds placed, 297 served, 29 cancelled, 0 abandoned; 39 tabs (36 closed and captured, 3 released with nothing on them),
137 tab drinks, 33 "tab full" answers, 16 limit raises; 8 refunds; 7 double scans, each with exactly one winner. 36 provider faults were
injected (9 of each kind); every one recovered with the same operation key.

| Route | Count | p50 ms | p95 ms | p99 ms | avg KB | Statuses |
|---|---:|---:|---:|---:|---:|---|
| GET /api/orders | 4148 | 4.1 | 65.4 | 113.5 | 48 | 200×4140, 429×8 (probe) |
| GET /api/menu | 3740 | 3.2 | 58.1 | 102.5 | 80.8 | 200×3740 |
| GET /api/tabs | 3539 | 4.8 | 76.8 | 124.4 | 9.6 | 200×3539 |
| POST /api/orders/:id/prepare | 603 | 2.1 | 8.3 | 60.7 | 1.2 | 200×603 |
| GET /api/orders/:id | 340 | 0.9 | 6.3 | 18.5 | 1.1 | 200×340 |
| POST /api/orders (checkout) | 327 | 10.0 | 25.0 | 112.9 | 1.0 | 201×326, 503×1 `intake_capacity` |
| POST /api/orders/:id/claim | 304 | 3.4 | 9.3 | 15.0 | 1.1 | 200×297, 409×7 `stale_version` (double-scan losers) |
| GET /api/orders/:id/qr | 297 | 2.9 | 8.7 | 55.2 | 3.9 | 200×297 |
| POST /api/orders/:id/serve | 297 | 1.6 | 5.1 | 54.8 | 1.2 | 200×297 |
| POST /api/session | 207 | 1.2 | 5.5 | 15.7 | 0.2 | 201×207 |
| POST /api/signup | 206 | 85.1 | 139.0 | 168.5 | 0.4 | 200×206 |
| POST /api/tabs/:id/drinks | 170 | 3.4 | 7.9 | 17.1 | 1.1 | 200×137, 409×33 `tab_limit` |
| GET /api/dashboard | 157 | 39.5 | 85.1 | 114.8 | 137.6 | 200×157 |
| POST /api/orders/:id/confirm | 136 | 1.1 | 3.9 | 5.6 | 1.0 | 200×136 |
| POST /api/tabs (open) | 39 | 7.8 | 23.5 | 85.4 | 0.7 | 201×39 |
| POST /api/tabs/:id/close | 39 | 4.3 | 9.9 | 14.9 | 1.6 | 200×39 |
| POST /api/tabs/:id/tip · raise | 36 · 16 | 1.9 · 3.5 | 6.6 · 6.0 | 10.4 · 6.0 | 1.2 | all 200 |
| POST /api/orders/:id/cancel | 29 | 3.5 | 8.2 | 8.4 | 1.0 | 200×29 |
| POST /api/orders/:id/refund | 8 | 16.1 | 95.2 | 95.2 | 1.2 | 200×8 |
| POST /api/reconcile | 5 | 55.3 | 181.8 | 181.8 | 167 | 200×5 |

Latency by minute of the night (p50 / p95 ms, average response size):

| Minute | Requests | All routes | GET /api/orders | GET /api/dashboard |
|---:|---:|---|---|---|
| 1 | 1552 | 5.2 / 32.3 | 5.9 / 25.4 (8.5 KB) | 16.7 / 41.1 (49 KB) |
| 3 | 2880 | 3.3 / 39.7 | 3.5 / 39.7 (24.6 KB) | 28.3 / 42.5 (118 KB) |
| 5 | 2234 | 3.6 / 74.2 | 3.5 / 44.9 (28.9 KB) | 66.1 / 121.6 (187 KB) |
| 7 | 709 | 4.6 / 91.0 | 5.7 / 96.5 (183 KB) | 45.2 / 64.7 (212 KB) |
| 8 | 395 | 24.1 / 117.7 | 20.7 / 119.7 (321 KB) | 53.0 / 82.9 (215 KB) |
| 9 | 45 | 23.5 / 120.1 | 23.5 / 145.4 (367 KB) | 39.5 / 76.4 (216 KB) |

Server process (5 s samples): CPU 1.5–28% of one core (median 8.5%), event-loop utilisation ≤ 0.28, event-loop delay p99 ≤ 30 ms per
sample, single stalls up to 241 ms (the largest synchronous reads, see bottlenecks 1–2). RSS 87 → 188 MB at the end, **peak 304 MB** (heap total 160 MB, heap used 47–79 MB) in the
last third, when staff responses were largest. Database files at the end: `rounds.sqlite` 2.6 MB + 4.0 MB WAL, `provider.sqlite`
1.0 MB + 4.0 MB WAL, `sessions.sqlite` 0.2 MB + 3.9 MB WAL (WALs stay at the 1000-page auto-checkpoint size).

Lags (ms, p50 / p95 / p99, from the event journal and outbox):

| Lag | p50 / p95 / p99 | max | n |
|---|---|---:|---:|
| Claim → capture confirmed, answer received | 2 / 5 / 7 | 27 | 324 |
| Claim → capture confirmed, answer lost (worker retry, same key) | 2127 / 3185 / 3185 | 3185 | 9 |
| Authorization requested → confirmed (incl. 6 lost answers) | 1 / 3 / 2354 | 3024 | 326 |
| Capture → POS sale synced (outbox worker) | 976 / 1908 / 3111 | 3970 | 674 |
| Same, after a POS outage | 3169 / 3970 / 3970 | 3970 | 9 |
| Bartender's view: claim sent → capture seen confirmed | 4 / 12 / 3010 | 3021 | 297 |
| Guest's view: round placed → handed over (incl. walking to the bar) | 7771 / 11796 / 13037 | 15346 | 297 |

The worker interval is 2 s, so a lost answer costs one or two worker passes (backoff 1 s + jitter); no capture stayed unknown.

Rate-limit probe (one stuck phone, 8 requests in flight): refused after 608 requests in 0.29 s with `429` and `Retry-After: 60`; the
phone waited 60 s and its next request got 200. No other session saw a 429 during the run.

## Results: soak (30 min, 6 guests a minute, accounts on)

`npm run load -- soak` — 180 guests, active 1957 s; 21,710 requests (11.1/s); all routes p50 / p95 / p99 = **4.7 / 42.1 / 79.8 ms**;
0 errors, 0 × 429, 25 expected 4xx (9 double-scan losers, 16 "tab full"). 237 rounds placed, 215 served, 22 cancelled; 23 tabs closed and
captured; 6 refunds; 130 injected faults (33 lost capture answers, 33 lost authorization answers, 32 POS outages, 32 lost void answers),
all recovered.

Drift, by minute (p50 / p95 ms, average response size):

| Minute | All routes | GET /api/orders (staff + guests) | GET /api/dashboard | POST /api/orders | POST claim |
|---:|---|---|---|---|---|
| 1 | 5.2 / 14.1 | 5.4 / 13.5 (6 KB) | 9.8 / 15.7 (19 KB) | 8.4 / 11.6 | 3.1 / 3.6 |
| 5 | 4.4 / 21.1 | 4.8 / 20.0 (22 KB) | 20.2 / 36.9 (62 KB) | 10.0 / 23.6 | 3.8 / 15.8 |
| 10 | 6.0 / 34.2 | 7.0 / 36.2 (39 KB) | 22.8 / 42.7 (82 KB) | 10.9 / 23.7 | 3.8 / 8.9 |
| 15 | 5.0 / 27.5 | 6.0 / 26.0 (73 KB) | 20.2 / 34.2 (105 KB) | 10.9 / 12.1 | 3.9 / 5.2 |
| 20 | 4.5 / 39.7 | 4.9 / 39.7 (72 KB) | 26.8 / 44.4 (123 KB) | 10.3 / 15.9 | 3.8 / 5.9 |
| 25 | 4.4 / 59.2 | 4.9 / 61.0 (107 KB) | 39.4 / 67.8 (142 KB) | 9.5 / 16.0 | 3.5 / 4.8 |
| 29 | 4.5 / 63.0 | 5.9 / 63.3 (144 KB) | 36.4 / 69.2 (162 KB) | 9.3 / 10.3 | 4.6 / 14.5 |

Writes (checkout, claim, prepare, serve) did not drift. The polled reads did: the all-route p95 rose from 14 ms to 63 ms and the
dashboard p50 from 10 ms to 36–44 ms while the request rate stayed flat (≈ 700–800 a minute), because the responses grew.

Memory (5-minute windows, MB, min / median / max):

| Window | RSS | Heap used | Heap total |
|---|---|---|---|
| 0–5 min | 73 / 93 / 111 | 9.7 / 14.7 / 23.9 | 11 / 22 / 37 |
| 10–15 min | 130 / 140 / 143 | 12.2 / 19.0 / 32.9 | 50 / 53 / 56 |
| 20–25 min | 189 / 197 / 241 | 12.0 / 30.3 / 80.9 | 84 / 88 / 168 |
| 25–30 min | 255 / 290 / 326 | 10.7 / 44.9 / 81.9 | 149 / 156 / 169 |

Heap used falls back to 10–12 MB after each collection all night, so live data is not growing (no leak of retained objects was seen).
Heap *reserved* and RSS grow steadily (73 → 299 MB, peak 326 MB) with the size of the polled responses. Whether RSS levels off was not
established in 30 minutes. CPU stayed at 1–14% of one core (median 4.5%); event-loop delay p99 ≤ 19 ms per sample, single stalls up to 111 ms.

Worker lag in the soak: capture with answer 2 / 3 / 7 ms; capture after a lost answer 2425 / 3079 / 3132 ms (33); authorization p95
2179 ms (24 lost answers); POS sync 907 / 2390 / 3757 ms. Database at the end: `rounds.sqlite` 2.0 MB + 4.0 MB WAL.

## Results: history growth

`npm run load -- history` grows one local server's order history through the API and times the reads every staff device polls.
(Rate limit raised for this probe only: one bartender session rings thousands of rounds.)

| Orders in history | GET /api/orders (bartender) p50 / p95 ms | response | GET /api/dashboard p50 / p95 ms | response | rounds.sqlite + WAL |
|---:|---|---:|---|---:|---:|
| 250 | 10.3 / 14.3 | 261 KB | 23.9 / 40.4 | 168 KB | 5.7 MB |
| 500 | 27.9 / 89.8 | 529 KB | 47.3 / 58.2 | 296 KB | 7.1 MB |
| 1000 | 47.8 / 119.8 | 1.0 MB | 108.5 / 136.4 | 553 KB | 9.9 MB |
| 2000 | 110.6 / 208.9 | 2.1 MB | 161.0 / 258.9 | 1.0 MB | 15.5 MB |
| 4000 | 172.4 / 264.6 | 4.2 MB | 372.8 / 432.9 | 2.0 MB | 26.7 MB |

Measured one request at a time on an otherwise idle server. Both reads grow linearly with all orders ever taken, not with tonight's.
4000 orders is about twelve Friday nights like the one above. At that size, four bartenders and a manager polling every 3.5 s would ask
for about 0.9 s (orders) + 0.4 s (dashboard) of synchronous work per 3.5 s on the one event loop, and about 6 MB/s of responses
(an estimate from these numbers, not measured under concurrent load).

## Invariant checks

All 14 checks passed in both runs (`scripts/load/invariants.mjs`, read-only on the databases after the server stopped):

| Check | Friday | Soak |
|---|---|---|
| Dashboard reconciliation (Rounds vs provider and POS simulators) has zero errors | 0 errors, 0 warnings | 0 errors, 0 warnings |
| No payment pending or unknown, no POS entry unsynced at the end | 0 / 0 | 0 / 0 |
| Every captured order has exactly one capture effect in the simulator | 333 of 333 | 238 of 238 |
| No confirmed capture effect for an order that is not captured | 0 stray | 0 stray |
| Each provider effect key used once (retries reused their keys) | 1444 effects, 0 duplicates | 1030 effects, 0 duplicates |
| Ledger `provider_clearing` = captured totals − refunds | 1,279,295¢ = 1,286,187¢ − 6,892¢ | 901,086¢ = 904,122¢ − 3,036¢ |
| Provider simulator net (captured − refunded) = ledger | equal | equal |
| Ledger journal balances to zero | 0¢ | 0¢ |
| No round both served and uncaptured | 0 | 0 |
| Every closed tab ended captured (the one approved exception hands drinks over first) | 36 of 36 | 23 of 23 |
| Every round a bartender handed over is captured in the database | 297 of 297 | 215 of 215 |
| Every closed tab captured exactly its total, within its hold | 36 | 23 |
| No pickup word held by two live orders at the end | pass | pass |
| No pickup word held by two live orders or tabs **at any moment** (interval overlap over the whole night) | 401 holders over 40 words, 0 overlaps | 283 holders over 11 words, 0 overlaps |
| Double scans: exactly one claim wins | 7 of 7 | 9 of 9 |

The checker was itself checked: on a copy of the Friday data, raising one ledger posting by 100¢, marking a voided round served, adding a
second capture effect for one order, and giving two closed rounds the same word over overlapping times each turned the matching check
red, and the untouched copy passed.

## Bottlenecks, with evidence

*Status: items 1–4 were addressed on 2026-12-10 (item 2 only in part: the response, not the reconciliation); see
[After the fixes](#after-the-fixes-for-bottlenecks-14-2026-12-10). Line numbers below are from before that change.*

No money or concurrency bug was found. The server was never CPU-bound here (≤ 28% of one core at 27 requests a second). What limits it
is how much the polled screens read and send, which grows with the night.

1. **The staff order list returns the venue's whole history, every 3.5 s, from every staff device.** `listOrders` for bartenders and
   managers (`src/domain.mjs:555`) selects every order of the venue with no date, state or limit, then runs one `order_lines` query per
   order (`#view` → `#lines`). Friday: the response grew from 2 KB to 367 KB and its p95 from 25 ms to 145 ms by the end of a 326-order
   night; the history probe shows it keeps growing with every night the server keeps: 4.2 MB and p50 172 ms at 4000 orders. Because node:sqlite is synchronous,
   each of these reads blocks every other request while it runs; this is where the all-route p95 (72 ms vs a 4 ms median) comes from.
   *Suggested fix:* staff list = open orders plus those closed in the current business date (or the last N hours), one joined query
   for the lines, and an incremental `?since=<updatedAt>` (or ETag/304) for polling.
2. **The dashboard recomputes the whole venue's accounting on every poll.** `dashboard` (`src/domain.mjs:2055`) loads all orders,
   operations, ledger, outbox, tab operations and the simulator's records, runs the full reconciliation, and returns every outbox row ever
   (`outbox: outbox.map(...)`). Friday: 216 KB per call, p50 40–66 ms at the busy middle; soak p50 10 → 40 ms over 30 min; 2.0 MB and p50 373 ms at 4000 orders. *Suggested fix:*
   return only unsynced and recent outbox rows; compute reconciliation on a timer or after changes and serve the cached result; scope to
   the business date with an all-time check on demand.
3. **Every device re-downloads the 81 KB menu every 3.5 s, guests included.** `public/app.js:269` reads `/api/menu` on every refresh.
   It was the largest consumer of bandwidth in both runs: 295 MB of the 549 MB sent on Friday (about 1 MB/s total outbound at
   27 requests a second), 500 MB of 1,055 MB in the soak. On phones on bar Wi-Fi or cellular this is the cost guests feel. *Suggested fix:*
   ETag / `If-None-Match` with 304, or a menu version in the orders response and a menu fetch only when it changes.
4. **Forty pickup words for rounds and tabs together.** `#freeWord` (`src/domain.mjs:879`, `words` at line 17) refuses a new round or
   tab with `503 intake_capacity` when all 40 are held. Friday used all 40 and refused one checkout at the peak (≈ 20 tabs open, each
   holding a word for the whole tab, plus rounds waiting). With 15% of 200 guests on tabs that was enough; a night with more tab guests,
   or tabs held for hours in real time, runs out sooner, and then nobody can order. The client handles it correctly (waits, retries with
   the same key). A stress variant with half the guests on tabs (`npm run load -- friday --guests=120 --minutes=2 --tab-share=0.5
   --auth=local --probe=false`) got 65 refusals (42 checkouts, 23 tab opens) in two minutes; every guest got in on a later try and all
   14 money checks still passed. *Suggested fix:* a larger word list, or word + colour as the identifier (5 colours already exist), or a separate pool
   for tabs, and an alert when the pool is nearly full.
5. **Memory grows with response size.** Heap reserved and RSS track the largest responses: Friday peak 304 MB, soak 73 → 299 MB
   (peak 326 MB) with live heap flat at ~11 MB after GC. On a host with 512 MB this leaves little room, and it is driven by items 1–2;
   fixing them should flatten it. Re-run the soak after those fixes, and longer, to confirm RSS levels off.
6. **Sign-up is the slowest request by design** (scrypt, N = 32768): p50 85 ms, p95 139 ms, 32 MB of memory per hash on the libuv pool.
   200 sign-ups in 6 minutes did not disturb other routes. Not exercised here: new accounts are limited to 30 an hour per address
   (`src/server.mjs:147`), and the hosted app takes the address from `X-Forwarded-For`, so guests signing up on one bar's Wi-Fi would be
   refused from the 31st account in an hour. The harness gives each guest its own address, as on cellular data. Worth a product
   decision before a busy launch night.
7. **Rate limit:** 600 requests a minute per session is about 9× what a polling device uses (≈ 50–70 a minute); it stopped a stuck phone
   within 0.3 s and affected nobody else. No change needed.

## After the fixes for bottlenecks 1–4 (2026-12-10)

What changed (commit "Keep the polled screens small on a busy night…"):

1. **Staff order list** (`listOrders`): open orders, any order whose payment is still requested, unknown or `void_failed` (whatever
   its age, so an unknown outcome never drops off the bartender's or manager's screen), and every order changed in the last 18 hours
   (the same window as `listTabs`). The lines of all listed orders come from one query. Guests still get all of their own orders.
   Older orders: `GET /api/order-history[/<before>]` (managers only, newest first, 50 a page), shown by "Show older orders" in
   Orders & refunds. A refund this device started (kept in IndexedDB until its answer is known) loads its order on its own, so
   "Retry refund" with the original key still works after the order leaves tonight's list.
2. **Dashboard**: `outbox` lists every unsynced POS record plus the newest 100 synced ones (oldest first, as before). Metrics,
   events (already 200) and reconciliation are unchanged. The reconciliation itself was **not** made cheaper or cached: it reads the
   venue's whole history and the simulator's records, and some findings depend on the clock (overdue close-outs, tab holds past
   expiry), so a cache keyed on writes alone could change a result. Profile at 1000 orders: about 58 ms a call, two thirds in the
   comparison (a sixth in `simulator.effects`), a third in loading the accounting rows.
3. **Menu**: `/api/menu` sends an `ETag` (hash of the exact body, so guest and staff bodies have different tags) and answers 304 with
   no body to a matching `If-None-Match`. `Cache-Control: no-store` stays; the app keeps its own copy and sends the tag itself.
   Staff-only settings are still sent only when `identity.canAct` allows (unchanged code path; the tag is computed from what is sent).
4. **Pickup words**: 40 → 143 (the first forty unchanged), each 4–7 letters, no colour names, chosen so no two rhyme or share an
   opening syllable (`pickupWords` in `src/domain.mjs`).

### How these numbers were taken (read this before comparing)

The committed harness no longer runs as documented against this branch's base: `--auth=accounts` stops at "grant manager failed:
409 EMAIL_NOT_VERIFIED" (staff granted by email now need a confirmed email), and `history` stops after 10 rounds on the per-guest
card-hold limit (10 an hour). It also never sends `If-None-Match`. So both "before" and "after" below were measured with a scratch
copy of `scripts/load/` (not committed) with three changes: the server comes from a given tree, `history` uses a fresh guest every 9
rounds, and (after only, `LOAD_CONDITIONAL=1`) GET requests carry the last ETag as `public/app.js` now does. Runs use
`--auth=local` (no sign-ups, 4 bartender devices on 2 staff ids), so they are not comparable with the accounts-on tables above; compare
before with after only. Same machine as above, one run each; a few seconds of unit tests overlapped the first minutes of the "before" history and Friday runs. Before = `origin/main-h84f36` (e9b368b).
**Harness follow-up for the owner of `scripts/load/`:** verify staff emails (or use invite links) in accounts mode, rotate history
guests under the hold limit, and send `If-None-Match` on the menu poll.

### Busy Friday (`friday --auth=local`, 200 guests, 4 bartenders, 10 min)

| | Before | After |
|---|---|---|
| Requests (rate) | 13,992 (25.9/s) | 13,652 (23.3/s) |
| All routes p50 / p95 / p99 ms | 4.2 / 68.7 / 116.8 | 4.2 / **52.8 / 81.4** |
| GET /api/menu p50 / p95 ms, avg size | 3.8 / 65.9, 80.8 KB | 3.8 / 52.1, **4.9 KB** |
| GET /api/orders p50 / p95 ms, avg size | 4.5 / 75.4, 48.4 KB | 4.3 / 57.6, 61 KB |
| GET /api/orders, last minute: p95, avg size | 138 ms, 280 KB | 77 ms, 270 KB |
| GET /api/dashboard p50 / p95 ms, avg size | 40.8 / 80.4, 138.7 KB | 34.9 / 56.3, **58.9 KB** |
| GET /api/dashboard size, last minute | 218 KB | 67 KB |
| Bytes sent, all routes / menu only | 515 MB / 279 MB | **280 MB / 16 MB** |
| Server RSS peak; CPU median; event-loop p99 (worst sample); longest stall | 312 MB; 7.9%; 38.5 ms; 143 ms | 278 MB; 5.9%; 12.7 ms; 112 ms |
| Pickup words used; 503 `intake_capacity` | 38 of 40; 0 | 34 of 143; 0 |
| Money checks | 14 / 14 pass | 14 / 14 pass |

Outcomes differ a little run to run (timing is not seeded): before 335 rounds placed, 317 served, 29 tabs; after 365 placed, 338
served, 27 tabs. The staff order list does not shrink within one night (every order of the night is within 18 hours), so its size
still grows to ~270 KB by last call; what fell is the time to build it (one line query) and everything else on the event loop.

### Soak, shortened (`soak --minutes=5 --auth=local`, 30 guests)

| | Before | After |
|---|---|---|
| All routes p50 / p95 / p99 ms | 6.3 / 23.7 / 36.7 | 6.2 / 20.6 / 26.9 |
| GET /api/menu avg size | 80.9 KB | 2.7 KB |
| GET /api/dashboard p50 / p95 ms | 11.3 / 25.1 | 9.1 / 15.4 |
| Bytes sent, all routes | 114 MB | 26 MB |
| RSS start → end (peak) | 87 → 100 MB (104) | 87 → 99 MB (121) |
| Money checks | 14 / 14 | 14 / 14 |

Five minutes says nothing about RSS levelling off over a night; the 30-minute soak was not re-run.

### History growth (`history --steps=250,1000,2000`)

Through the API, as before (all orders made within minutes, so all are "tonight"):

| Orders | GET /api/orders p50 / p95 ms, size: before → after | GET /api/dashboard p50 / p95 ms, size: before → after |
|---:|---|---|
| 250 | 12.2 / 19.9, 261 KB → 6.2 / 8.3, 261 KB | 20.8 / 27.3, 168 KB → 17.3 / 29.0, 65 KB |
| 1000 | 40.1 / 68.7, 1058 KB → 23.7 / 37.5, 1058 KB | 73.3 / 111.1, 554 KB → 64.1 / 87.4, 65 KB |
| 2000 | 74.8 / 119.2, 2116 KB → 60.5 / 71.7, 2116 KB | 141.1 / 189.6, 1068 KB → 147.7 / 185.6, 66 KB |

Older nights (what the 18-hour window is for), measured in-process on `RoundsService` (scratch script, 20 calls each): 2000 served
orders moved 20 hours into the past, then 30 orders tonight (10 still waiting):

| | Before | After |
|---|---|---|
| `listOrders(bartender)` p50, size | 60.6 ms, 2229 KB | **1.0 ms, 32 KB** |
| `dashboard(manager)` p50 (min), size | 140 ms (111), 1082 KB | 165 ms (110), **80 KB** |

**What is left:** the dashboard's reconciliation still grows with all orders ever (≈ 110–165 ms at 2000 orders, synchronous). A
manager polling every 3.5 s on a venue with months of history will still block the event loop for that long each time. Options for
a later change: reconcile on a timer or after writes and serve the stored result with its time, and scope the per-poll view to the
business date with an all-time check on demand.

## Limits of this test

- **Local and simulated.** One process on a 4-vCPU container with local disk; the load generator shares those CPUs. Payments are the
  persistent provider simulator (synchronous, sub-millisecond), not Square: real Square calls take 100s of ms and fail differently, so
  checkout and claim latencies here are a floor. Toast is simulated; close-out was not exercised.
- **SQLite on local disk** with `synchronous=FULL`. A network or throttled disk (and Litestream replication) adds fsync latency to every
  write; not measured.
- **Single process.** There is no horizontal scaling to test; all reads and writes share one event loop.
- **Render free plan is not represented:** its shared, throttled CPU (a fraction of one core), 512 MB memory, cold starts after sleep,
  its proxy, TLS and the public internet are all absent. Do not read these numbers as hosted capacity; at most they say where the app
  will hit limits first (items 1–3 and 5).
- **Compressed time.** A four-hour night runs in ten minutes (24×), so the per-second request rate of the polled screens is real but the
  ratio of polls to orders is 24× lower than a real night; a real night accumulates more polling against the same history. Authorization
  holds expire after 30 real minutes and tab auto-close at last call; neither was reached.
- **People are modelled, not observed:** arrival curve, drinks per round, pauses, cancel/refund/raise shares and prep times are
  assumptions. Guests' phones poll only while waiting for a drink. Every guest signs up fresh (returning guests would sign in instead,
  with the same scrypt cost). In `--auth=local` the four bartenders share two staff ids.
- Not covered: the browser UI and service worker, Square webhooks, close-out verification, push notifications, the demo world, restarts
  or crashes during load (see the crash-injection item in the plan).
