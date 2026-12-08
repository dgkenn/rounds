# Square sandbox payments — implementation plan

> For agentic workers: executed inline (superpowers:executing-plans). Steps are test-first.

**Goal:** the app can take a held card payment through Square's sandbox and runs the same order lifecycle as the simulator.

**Architecture:** `RoundsService` talks to a payment provider port (`execute`, `lookup`, both async). The simulator is wrapped behind the port. A new Square provider keeps its own journal (SQLite) of operation key → Square object id and reads every result back from Square. `#processPayment` becomes async, with an in-flight lease so one operation is never sent twice at once.

**Tech:** Node 24 ESM, `node:sqlite`, `node:test`, Playwright, Square REST `2026-11-18`, Square Web Payments SDK (sandbox).

**Spec:** [2026-12-08-square-sandbox-payments-design.md](../specs/2026-12-08-square-sandbox-payments-design.md)

## Global constraints

- `ROUNDS_PAYMENTS=simulator|square_sandbox`, default `simulator`. Any other value refuses to start. Sandbox needs `SQUARE_SANDBOX_ACCESS_TOKEN`, `_LOCATION_ID`, `_MERCHANT_ID`, `_APPLICATION_ID` and a verified location.
- Host is only `connect.squareupsandbox.com`; SDK only `sandbox.web.squarecdn.com`.
- Never log tokens, card nonces or Square error bodies. Nonces live only in the provider journal and are deleted once the authorize is final.
- Unknown stays unknown. Retries reuse the same key and parameters. An authorize replay rejected after an earlier unanswered send stays unknown (no id parsing from error text).
- No commits (repo owner has not asked). No live host, no deploy.

## Review focus

1. Lost response after Square committed: the retry must resolve to the same payment, never a second one.
2. Two workers or a request plus the worker on one key: one Square call.
3. Read-back mismatch (amount, location, reference): order blocked as unknown, never released.
4. Refund held at PENDING: refund stays "unknown/pending" until Square reports COMPLETED or REJECTED.
5. Crash between checkout commit and first send: no nonce → authorize declined without money held.

## Tasks

### Task 1: Async provider port and simulator wrapper
Files: `src/payments/simulator-provider.mjs` (new), `src/domain.mjs`, tests in `test/domain.test.mjs` (await only).
- `class SimulatorPayments { kind = 'simulator'; constructor(simulator); async execute(key, kind, params, extras); async lookup(key, params) }`. Translates `SimulatorRetry` → `ProviderRetry` (`src/payments/provider.mjs`: `export class ProviderRetry extends Error { code }`).
- `checkout`, `claim`, `cancel`, `refund`, `reconcile` become `async`; `#processPayment` async; `#runWork` async and awaited in `tick`.
- In-process dedupe: `#inflight: Map<key, Promise>`; DB lease column `payment_operations.leased_until` claimed in the first transaction, cleared in the last. A leased op is skipped by other processes.
- Test: `two overlapping attempts on one key make one provider call` (counts provider calls with a wrapping provider).
- Expected: full `npm test` green with only `await` added to sync call sites.

### Task 2: Square provider with a fake Square
Files: `src/payments/square-provider.mjs` (new), `src/square.mjs` (authorize `delayDuration`, `getRefund`, `SquareError.code`), `test/support/fake-square.mjs` (new), `test/payments-contract.test.mjs` (new).
- `class SquarePayments { kind = 'square_sandbox'; constructor({ client, journalPath }) }`. Journal table `square_operations(key PK, kind, params, object_id, source_id, sent_at, outcome)`.
- authorize params gain `tip`. Square body: `amount_money = amount - tip`, `tip_money`, `reference_id = orderId`, `autocomplete:false`, `delay_action:CANCEL`, `delay_duration = PT30M`.
- Mapping: authorize APPROVED/COMPLETED → confirmed; FAILED → declined; CANCELED → declined `authorization_expired`. capture COMPLETED → confirmed, CANCELED/FAILED → declined, APPROVED → not applied. void CANCELED → confirmed, COMPLETED → declined. refund COMPLETED → confirmed, REJECTED/FAILED → declined, PENDING → retry `refund_pending`.
- Contract suite runs against both providers through `RoundsService`: lifecycle, decline, 5xx, timeout, lost response, read-back mismatch, refund PENDING, replay-after-capture classified, missing nonce.

### Task 3: Venue fees and provider selection
Files: `src/domain.mjs` (config `customerFee`, `merchantFee`, defaults 49/25), `src/db.mjs`, `src/server.mjs` (`ROUNDS_PAYMENTS`, `/api/payments/config`, CSP for sandbox SDK only in sandbox mode), `.env.example`.
- Tests: config change re-prices new rounds only; server refuses unknown `ROUNDS_PAYMENTS`; sandbox CSP only present in sandbox mode; `/api/payments/config` never contains the access token.

### Task 4: Card form in the review dialog
Files: `public/app.js`, `public/styles.css`, `public/sw.js` (cache bump).
- In sandbox mode the review dialog loads the SDK, attaches the card form (and Google Pay / Apple Pay where offered), tokenizes on "Place order" and sends `paymentToken`. Label "Square sandbox — test cards only".
- Simulator mode unchanged (existing browser tests stay green).

### Task 5: Opt-in sandbox suites
Files: `test/sandbox/square-sandbox.test.mjs`, `test/browser-sandbox/checkout.spec.mjs`, `package.json` (`test:sandbox`).
- Runs only with `.env` present; never part of `npm test`. Exit gate: 3 passing runs.
