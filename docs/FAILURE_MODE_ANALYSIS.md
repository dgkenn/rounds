# Failure mode analysis

“Covered” means a local executable test directly exercises the case, not that production reliability is proven. Partial means only a neighboring/simpler case is tested. All tests use local simulator or mocked Square calls.

| # | Adversarial scenario | Expected safe outcome | Current executable evidence |
|---:|---|---|---|
| 1 | Customer taps Pay repeatedly | Same checkout key/payload returns one order/authorization | Covered: domain idempotency test; browser lost-response + throttled retry reuses one key across reload |
| 2 | Payment succeeds, response lost | Mark unknown; reconcile same operation, no duplicate | Covered: simulator/domain auth/capture recovery |
| 3 | Authorization succeeds, capture later fails | Hold fulfillment; do not show captured | Covered: simulated capture decline |
| 4 | Capture succeeds before backend failure | Restart reconciles original capture; one ledger/capture | Covered: capture lost-response restart |
| 5 | Capture succeeds before DB write failure | Reconcile provider against journal; no false retry | Covered: injected database commit failure after provider capture recovers payment and POS intent together |
| 6 | Delayed webhook changes status | Deduplicate/order events and reconcile canonical state | Planned: no webhook endpoint |
| 7 | Duplicate webhook | Idempotent event application | Planned |
| 8 | Out-of-order webhook | Do not regress verified state; reconcile | Planned |
| 9 | Two bartenders claim simultaneously | Exactly one owner/capture; losers conflict | Covered: competing claim and cancel race |
| 10 | Bartender disconnects after claim | Confirmed work visible; stale actions rejected | Partial: persistence/version tests; offline device absent |
| 11 | Bartender app crashes with active orders | Server remains authoritative; recover queue | Partial: backend restart payment recovery, and `test/crash.test.mjs` SIGKILLs the real server mid-payment and restarts it; client crash absent |
| 12 | Device restarts offline | Read-only snapshot; block mutations | Partial: browser test reloads offline from the service-worker shell and disables checkout; staff mutation paths share the same guard but are not separately exercised |
| 13 | Stale device serves transferred order | Reject by owner/version | Covered: stale owner/version serve test |
| 14 | POS creates order, response lost | Lookup/retry stable key; one effective sale | Covered: simulator lost response/restart |
| 15 | POS offline entire shift | Preserve order; visible backlog; eventual replay | Partial: outage/replay tested; shift duration/scale not |
| 16 | Thousands of POS events replay | Rate-limited ordered replay without loss/duplicates | Planned: only small simulator queue |
| 17 | Menu mapping invalid | Block sync and alert; no substitution | Covered (Toast import, simulator): items with variable, time-based, modifier or tax-rate pricing are blocked with a reason in the import diff and cannot be enabled; Toast-route checkout refuses unmapped items. Tests: `import produces a reviewable diff and publishes nothing until approved`, `blocked items cannot be enabled`, `toast_closeout venues sell only items mapped to a Toast item`, `mapMenu flags pricing, modifiers and tax rates` |
| 18 | POS token expires mid-service | Block sync, retain outbox, alert/re-auth | Planned: no POS credentials |
| 19 | Partial refund before POS sync | Ordered financial/POS state; no duplicate | Partial: partial refund/replay path; interleavings needed |
| 20 | Refund response lost | Unknown/reserved amount; reconcile before retry | Covered: lost refund response and replay |
| 21 | Duplicate refund | Stable operation; no excess refund | Covered: refund idempotency/bounds |
| 22 | Customer disputes captured charge | Mark disputed; freeze/alert and reconcile | Planned: no disputes |
| 23 | Merchant payout fails/returned | Settlement exception visible; no “paid” claim | Planned: settlement unverified |
| 24 | Kitchen ticket acknowledgment lost | Reconcile before another ticket | Deferred: food module absent |
| 25 | Duplicate kitchen production instruction | Single routing authority | Deferred: no kitchen routing |
| 26 | Restore database backup | Restore app/provider consistency and replay safely | Partial (local): `test/restore-drill.test.mjs` and a manual drill restore every replicated database from a `file://` Litestream replica, check integrity and money, and start the app on the copy; not run against R2 |
| 27 | Rolling deploy during active orders | Compatible migration; no event/order loss | Planned: no deployment certification |
| 28 | Customer browser closes after authorization | Server order persists; recover receipt | Covered (local): browser reload after authorization restores the order, QR and status from the server |
| 29 | Emergency shutdown with paid unfulfilled orders | Pause intake; preserve/resolve orders | Partial: pause controls; emergency workflow test needed |
| 30 | Multiple venues outage simultaneously | Isolate tenants and contain backlog | Planned: one venue only |
| 31 | Browser local storage lost | Server authority; recover authenticated history | Planned: frontend storage tests |
| 32 | Bartender device permanently lost | Revoke identity; reassign with audit | Planned: no device management |
| 33 | POS credentials revoked | Stop retries; retain operations; alert | Planned |
| 34 | Provider rate limit reached | Honor retry-after/backoff; no request storm | Partial: Square mocked classification; worker backoff needs coverage |
| 35 | Authorization expires awaiting customer | Do not capture; require new consent; no silent recharge | Covered: expiry disables QR/claim and the worker voids the hold; capture after expiry releases the authorization |
| 36 | Cancellation races capture | One terminal path; reconcile ambiguity | Covered: concurrent claim/cancel; wider provider race planned |
| 37 | Incorrect merchant location | Fail closed before payment; flag config | Partial: Square mocked mismatch; no real merchant |
| 38 | DST/business-date boundary | Preserve UTC event and venue-zone accounting | Covered (unit): business date from venue time zone and closeout hour, including both DST transitions; stamped at claim and immutable. Tests: `cutoff and DST boundaries`, `business date rejects invalid venue settings`, `claim stamps the business date at capture request` |
| 39 | Partial fulfillment during device failure | Track line-level state; reconcile safely | Partial: per-line preparation, undo and service-issue hold/resume preserve line state; offline partial flow absent |
| 40 | Cent-level unexplained discrepancy | Keep exception visible; block release; no fabricated balancing | Covered: injected simulator cent mismatch stays visible in reconciliation without ledger changes |

## Toast nightly close-out (Rounds Bridge)

Simulator evidence only: every row runs against the persistent Toast simulator, not a Toast account.

| Scenario | Expected safe outcome | Current executable evidence |
|---|---|---|
| Wrong quantity rung in | Discrepancy naming the drink and both counts | Covered: `verifier reports every finding type`, `full nightly cycle with a corrected mistake`, browser `manager imports the Toast menu, closes out with a mistake, corrects it and verifies` |
| Item missing, wrong tip, wrong price | Discrepancy per finding; price finding says to set the sheet price in Toast | Covered: `verifier reports every finding type`, `simulator injects entry mistakes` |
| Sheet entered twice | `duplicate_check` finding | Covered: `verifier reports every finding type` |
| Rung in on the next business date | `entered_on_wrong_date` (verification reads the next date too) | Covered: `verifier reports every finding type` |
| Check voided and not replaced | `voided_check` + `not_found` | Covered: `verifier reports every finding type` |
| Manager taps Mark entered twice / on an old revision | Idempotent; stale revision refused | Covered: `double mark-entered is idempotent and stale revision rejected` |
| Two overlapping nights entered out of order | Second sheet refused as stale; nothing counted twice | Covered: `a stale sheet cannot be entered after an overlapping one` |
| Refund or late sale after the night is entered | Carried to the current night's sheet, never edited into the old check | Covered: `late refund carries forward and never double counts`, `carried-forward sales and refunds are labelled` |
| Same-night full refund | Sale and refund both left off the sheet, and off every later sheet | Covered: `same-night full refunds are excluded and other refunds listed`, property `random nights never double count` |
| Uncertain capture at close | Issue refused until resolved | Covered: `issue blocks on uncertain captures` |
| Night never closed | `closeout_overdue` reconciliation warning | Covered: `reconciliation flags an overdue close-out` |
| Toast token expires / pages / decimal money | Re-login once; follow every page; exact cents | Covered: `client re-logs in once on an expired token`, `client follows every ordersBulk page`, `toCents converts Toast decimals exactly` |
| Route switched mid-night | Refused while orders are open or dated tonight | Covered: `route changes are refused mid-night and unsupported routes are refused`, `an open unclaimed order also blocks a route change, and the change is recorded` |
| Real Toast tip on Other payment, tax rounding on a large check, Standard-access scopes | Unknown until a live read | Not covered: open items in the design spec |

## Service exceptions (spec §9)

| Exception | Expected safe outcome | Current executable evidence |
|---|---|---|
| Customer absent / unable to serve | Owner holds the captured round; no money moves; owner or manager resumes, or manager refunds | Covered: domain, HTTP and browser hold/resume tests; refund while held |
| Item unavailable (86) | New checkouts rejected; original authorization replays; staff warned at claim | Covered: domain/HTTP availability tests; browser manager toggle blocks the customer menu |
| Wrong drink / accidental prep | Undo per-line preparation before handoff | Covered: preparation is a versioned per-line toggle (UI undo); handoff requires all lines prepared |
| Refund declined while an issue is open | Order stays held, charged and visible; a retry replays the same key | Covered since 2026-12-12: `test/review-leftovers.test.mjs` with the simulator's refund-decline fault. Not yet tried against the Square sandbox |

The existing domain, simulation and Square tests do not certify provider behavior, devices or production operations. Update coverage only when a matching executable test exists and passes on this revision.
