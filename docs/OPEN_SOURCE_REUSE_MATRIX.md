# Open-source and vendor reuse matrix

Research date: 2026-12-08. Versions, licenses and activity were taken from npm registry metadata, the GitHub API and vendor documentation on that date. "Unverified" means no primary source confirmed it. The verdicts are proposals for the Bridge design and have not been adopted.

## Headline

- **No open-source code writes orders and tenders to Toast, Clover, Lightspeed or Square at production quality.** Community clients are hobby-grade (0–7 stars) or target retired APIs. The Bridge core (operation journal, idempotency, reconciliation, state model) has to be ours, and most of it already exists in `src/domain.mjs`.
- **For Square venues, POS sync and payment are one system.** Rounds creates an itemized Square Order with a PICKUP fulfillment, then a delayed-capture payment referencing that `order_id`, then completes it. The order appears on Square POS and KDS only after payment completes, which matches "never release before capture."
- **Commercial middleware** (Checkmate, Deliverect, Apideck) is the realistic route to the long tail of POS systems. Each must first prove it supports a *prepaid order with an external tender*, the property Rounds depends on.

## POS and integration ecosystem

| Candidate | Type | License | Maintained | What Rounds would reuse | Verdict |
| --- | --- | --- | --- | --- | --- |
| `square` npm (square-nodejs-sdk) | Official SDK, generated from OpenAPI by Fern | MIT | v46.1.0, released 2026-11-18; Node ≥18 | Orders, Payments, Refunds, OAuth, `WebhooksHelper.verifySignature` | **Use.** Set `maxRetries: 0` so retries stay under Rounds operation keys |
| square/connect-api-specification | Official OpenAPI 3.0.0 spec | Apache-2.0 | Release 2026-11-18 | Contract tests; shapes for the simulator | **Use** |
| square/connect-api-examples | Official samples | none shown | Stale, last push 2024-04 | Order-then-pay flow | Reference |
| Toast Orders API | Official spec | proprietary | Active | Order/check model; `OTHER` alternative payment type for an external tender | Reference. Order writes require partner or custom-integration approval |
| Lightspeed K-Series API | Official, OpenAPI downloadable | proprietary | Active | "Order and Pay" endpoints | Reference. Access is gated (unverified details) |
| Clover REST + Ecommerce | Official docs; no Node REST SDK or OpenAPI found | proprietary | Active | Atomic order, then `POST /v1/orders/{id}/pay`; charges with `capture=false` | Reference. Device visibility unverified |
| clover/remote-pay-cloud | Card-present device control | not shown | Last push 2023-01 | Nothing; it does not cover online orders | Skip |
| Community POS clients (chronogolf/lightspeed_restaurant, steveostop/toast-api, etc.) | Hobby clients | MIT or none | Low activity | Nothing | Skip |
| Airbyte source-square | Read-only ELT | ELv2 | Beta | Pulls of orders, payments and refunds for reconciliation | Reference. No Airbyte Toast, Clover or K-Series source |
| Fivetran connector SDK | ELT | MIT SDK; SaaS proprietary | Active | Nothing for writes | Skip |
| NangoHQ/nango | OAuth broker and proxy | ELv2 (whole repo) | Very active | Token storage and refresh for `squareup`, `clover`, `lightspeed-k-series`, `toast` | Later, optional. Free self-hosting covers auth and proxy only. No help with order-write semantics |
| Apideck POS Unified API | Commercial unified API | proprietary | Active, spec v10.104.0 | `/pos/orders`, `/orders/{id}/pay`, `/tenders` | Evaluate. The spec names only Square and Clover |
| Checkmate (ItsaCheckmate) | Order-injection middleware | proprietary | Active; 50+ POS; ~$0.12/transaction | Order injection into Toast, Square, Clover, SpotOn | **Buy candidate.** External-tender support unverified |
| Deliverect | Channel middleware | proprietary | Active | `orderIsAlreadyPaid` plus payment type | Buy candidate. Quote-only; channel partnership likely required |
| Chift | Unified POS API (EU) | proprietary | Active | Mostly reads visible | Skip for now |
| Omnivore (Olo) | Universal POS API | proprietary | Olo-owned | Ticket + `3rd_party` tender | Skip. Legacy POS focus; sponsoring brand reportedly required |
| HubRise, KitchenHub, Otter, Grubtech | Delivery order hubs | proprietary | Active | Delivery aggregation | Skip. Built for delivery marketplaces |

### Square facts that shape the architecture

- **Order first, then payment.** CreatePayment must carry the `order_id` and an amount equal to the order's `total_money`. Use `autocomplete=false` to authorize, then CompletePayment to capture. Orders with fulfillments surface on Square products only after they are paid. API orders support one fulfillment; PICKUP is generally available. ([pay for orders](https://developer.squareup.com/docs/orders-api/pay-for-orders), [fulfillments](https://developer.squareup.com/docs/orders-api/fulfillments))
- **Authorization window.** Card-not-present holds default to 7 days. `delay_action` defaults to CANCEL, and COMPLETE is not allowed with an `order_id`. ([delayed capture](https://developer.squareup.com/docs/payments-api/take-payments/card-payments/delayed-capture))
- **Fees.** `app_fee_money` needs the seller's OAuth token with `PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS`. It can't apply to CASH or EXTERNAL payments, and payments under $5 have a lower fee cap. Using the Orders API with a non-Square processor costs 1% per transaction. ([collect fees](https://developer.squareup.com/docs/payments-api/take-payments-and-collect-fees), [Orders overview](https://developer.squareup.com/docs/orders-api/what-it-does))
- **Idempotency.** Same key with the same request returns the original response. Square publishes no retention window (staff forum answer, 2026-10-23). CompletePayment has `version_token` but no idempotency key. Rounds must keep its own operation journal and look up by reference before retrying, as the simulator path already does.
- **Webhooks.** HMAC-SHA256 over notification URL + raw body, in `x-square-hmacsha256-signature`. Delivery is unordered and may duplicate, so deduplicate on `event_id`. Treat webhooks as hints and verify by API lookup.

## Infrastructure libraries

| Library | License | Maintained | Needs | Fit | Verdict |
| --- | --- | --- | --- | --- | --- |
| fast-check 4.11 | MIT | Very active | none | `fc.commands` model-based tests with shrinking and replayable seeds; `fc.scheduler` for interleavings | **Adopt now** for the simulation suite |
| graphile-worker 0.18.1 | MIT | Released 2026-12-02 | Postgres | `add_job` inside the order transaction; `job_key` = operation key; `SKIP LOCKED` | **Adopt with the Postgres migration** |
| pg-boss 12.41 | MIT | Released 2026-12-04 | Postgres | Similar; built-in dead-letter queues and cron | Alternative to graphile-worker |
| DBOS Transact TS 5.7 | MIT | Active | Postgres only (TS) | Durable workflows; duplicates `payment_operations` | Reference only |
| Temporal | MIT | Very active | Separate cluster | Too heavy for venue scale | Skip |
| PowerSync (JS SDKs, Service) | Apache-2.0 (Service since 2026-11-03) | Very active | Service + Postgres/Mongo/MySQL/SQL Server | Device-local SQLite; writes go back through the Rounds API, so server fencing stays authoritative | Later, after the offline contract is verified |
| ElectricSQL, Zero, Replicache, RxDB | various | various | Postgres mostly | Electric is read-only sync; Zero rejects offline writes | Reference only / skip |
| Hyperswitch | Apache-2.0 | Very active | Rust services + Redis + Postgres | Square payments connector, but no Orders/POS | Skip |
| XState 5 | MIT | Very active | none | Persisted-snapshot migration is unsolved; SQL guards are the real concurrency control | Skip on the server; use a declarative transition table |
| openapi-typescript + openapi-fetch | MIT | Active | Node | Typed clients for POS vendors without an SDK | Adopt for non-Square adapters |
| openapi-generator | Apache-2.0 | Very active | Java runtime | Heavy, verbose output | Skip |
| undici MockAgent / msw | MIT | Very active | Node | HTTP-level adapter tests | Adopt MockAgent when the Square adapter lands |
| Toxiproxy | MIT | Active | Go proxy server | Network faults against real TCP dependencies | CI-only, with Postgres / sandbox |
| WireMock | Apache-2.0 | Active | Java/Docker | Duplicates the in-process simulator | Skip |
| k6 | AGPL-3.0 | Very active | Go binary | Claim/checkout contention load tests | With the Postgres migration |

### Gap found in existing code

`#processPayment` and `#processPos` record an attempt inside a transaction, then call the provider after it closes, without claiming the row. On one host this is safe. With several workers, two could pick up the same operation, and only provider idempotency would prevent a double effect. Production needs a lease (`locked_until` + `SELECT … FOR UPDATE SKIP LOCKED`) before going multi-instance.

## Added 2026-12-11: the five secondary must-haves

| Candidate | License | Status | Notes |
| --- | --- | --- | --- |
| @simplewebauthn/server 13.3.3 | MIT | **In** | Passkeys / Face ID sign-in (server checks; the browser side uses the WebAuthn API directly) |
| zxing-wasm 3.1.8 | MIT (ZXing-C++ Apache-2.0) | **In** | QR decoder where there is no BarcodeDetector; jsQR is the fallback. Benchmark in PROJECT_STATUS |
| @stryker-mutator/core + tap-runner 10.1.1 | Apache-2.0 | **In** (dev only) | `npm run mutation` on the money code; 92.7% |
| @capacitor-mlkit/barcode-scanning 8.2.2 | Apache-2.0 | Not added | iOS is CocoaPods-only (GoogleMLKit), and the app uses SPM; Vision already decodes natively |
| GlitchTip / Sentry, Workbox, k6 | various | Later | Error tracking before a pilot; Workbox with verified offline handoff; k6 with Postgres, never against the live site |

