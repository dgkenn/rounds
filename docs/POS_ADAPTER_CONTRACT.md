# POS adapter contract

**Current state:** Local SQLite provider simulator implements demonstration sale, refund and handoff effects. It is not a POS provider. `src/square.mjs` is a separate sandbox client scaffold and is not connected to order service. The Toast adapter in `src/bridge/toast/` is **read-only** (menu import, order read) and verified only against a simulator. No adapters are certified.

## Canonical request

Each operation carries `venueId`, stable Rounds `orderId`, monotonically increasing `revision`, operation type, currency/amount in integer cents, immutable item/quantity/price/tax/tip/fee snapshots, fulfillment route, stable idempotency reference, and relevant confirmed payment/refund operation reference. Provider mapping is per venue and location; missing/ambiguous item mappings block submission, never silently substitute.

Adapter capability declaration should explicitly report support for authentication/location, catalog/menu mapping, availability, taxes, itemized order creation/update, external tender/payment attachment, cancellation/refund, fulfillment and kitchen routing, lookup/replay, webhooks, settlement, rate limits, idempotency and offline. Unsupported means disabled, not simulated as success.

## Behavioral contract

- Persist intent and key before network call. At-least-once delivery with effectively-once external result where provider supports stable idempotency.
- On timeout/lost response, query by stable external reference before another create. Preserve revision ordering. Classify 429/5xx and credential/configuration failures; honor retry-after/backoff and surface permanent errors.
- Verify response identity, venue/location, amount, currency, itemization and provider status. API success alone does not prove order appears at staff/kitchen device.
- Do not issue a second kitchen ticket while native POS routing might already have produced one.
- Expose pending, synced, blocked and discrepancy evidence. Dead-letter is not resolution.
- POS outage does not trigger customer re-charge. Degraded service is allowed only under venue-approved policy and a safe production route.

## Square scaffold notes

Current `SquareSandboxClient` accepts sandbox credentials and selected location/merchant, validates USD, IDs, totals, payment references and responses. It has authorize/lookup/capture/void/refund helpers and raw-body signature verification. Tests use fake `fetch`; no authenticated request was made. It does not implement OAuth, Catalog/Orders mapping, webhook endpoint, payout reconciliation, retry persistence or hardware verification. Square completion uses payment identity/version token rather than an assumed new idempotency field; reconcile before retry.

Official references used for scaffold design (docs last verified 2026-11-18): [Sandbox overview](https://developer.squareup.com/docs/devtools/sandbox/overview), [Create payment](https://developer.squareup.com/reference/square/payments-api/create-payment), [Complete payment](https://developer.squareup.com/reference/square/payments-api/complete-payment), [Validate webhooks](https://developer.squareup.com/docs/webhooks/step3validate). Recheck current docs, API version, account permissions, agreements and endpoint semantics before real integration.

## Rounds Bridge contracts (`src/bridge/`)

Every adapter is built with `defineAdapter(provider, capabilities, operations)`, which refuses an adapter that does not declare all 22 capability names or that lacks the operations its contracts need. `requireCapability(adapter, name, minimum)` gates a call at run time; the default minimum is `mock_verified`.

| Contract | Operations | Implemented by |
|---|---|---|
| CatalogSource | `fetchMenu()` → mapped items (external ID, name, group, menu, price in cents, pricing strategy, modifier and tax flags) | Toast (read-only) |
| PosReader | `listChecks({ businessDate, roundsPaymentGuid })` → checks with lines, subtotal, tax, total and the Rounds payments on each | Toast (read-only) |
| PosRecorder | `recordOrder`, `updateOrder` | Local simulator only. Toast order write is `unsupported` |
| PaymentAdapter | `authorize`, `capture`, `void`, `refund`, `lookup` | Local payment simulator (`createSimulatorPaymentAdapter`) |

**Capability levels:** `unsupported`, `scaffold`, `mock_verified`, `sandbox_verified`, `device_verified`, `pilot_verified`. A level is raised only by evidence of that kind; see the generated table in [POS_COMPATIBILITY_MATRIX.md](POS_COMPATIBILITY_MATRIX.md).

**`posRoute` (venue setting):**

- `simulator` (default): each captured order goes through the durable outbox to the local POS simulator.
- `toast_closeout`: no per-order POS write. Captured orders are marked `closeout_pending` and stamped with a business date at claim. Each night the manager issues a close-out sheet, rings it into Toast as one check paid with the Other payment type "Rounds", marks it entered, and Rounds reads Toast back and verifies (`closeout_verified` or a listed discrepancy; a manager may waive with a reason).
- `toast_direct`, `checkmate`: reserved names, refused with `route_unsupported`.

A route change is refused while any order is open or any order is dated the current business date. The route each order followed is stored on the order and cannot change afterwards.

**Toast read rules:** OAuth machine-client login with the token held only in memory (`toJSON` returns `{}`), one re-login on 401, `ordersBulk` paged at 100 until an empty page, 12-second timeouts, no redirects, decimal dollars converted to cents by digits (never floating multiplication). Toast errors are classified (`credentials`, `rate_limit`, `outcome_unknown`, `rejected`, `schema`) and surface as `toast_<class>` (HTTP 502). Live reads need all three `TOAST_*` variables **and** `ROUNDS_TOAST_LIVE_READ=1`; otherwise the labelled simulator is used.
