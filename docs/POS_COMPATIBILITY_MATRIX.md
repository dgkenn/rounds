# POS compatibility matrix

Status labels describe evidence, not roadmap priority: **Unsupported → Design only → Sandbox contract tested → Provider sandbox verified → Device/hardware verified → Limited production pilot → Certified**. No integration is certified by compilation or mocked tests.

| Provider | Current status | Evidence / blocker | Next honest gate |
|---|---|---|---|
| Local simulator | Demo only | Independent SQLite effects; local tests | Keep visibly simulated; not a commercial POS |
| Square | Sandbox contract scaffold; mocked fixtures only | `src/square.mjs` not wired to app; no credentials or sandbox call; no OAuth, Orders/Catalog/POS mapping or device check | Authorized merchant sandbox identity/location probe; implement approved payment/order path and verify actual device visibility |
| Toast | Read-only menu import and order read: mock verified against documented shapes; no live read yet; order write unsupported (partner/custom approval) | `src/bridge/toast/` client, mapping and a persistent simulator built from the published OpenAPI shapes. Nightly close-out: Rounds prints a sheet, a person rings it into Toast, Rounds reads Toast back and verifies. No Toast credentials have been used | A read-only live check (`ROUNDS_TOAST_LIVE_READ=1`) against the venue's Standard API credentials; then ask Toast about custom integration access for order write |
| Clover | Unsupported | No adapter or merchant access | Feasibility review and approved test account |
| Lightspeed | Unsupported | No product-specific adapter/certification | Demand and commercial/API feasibility review |
| SpotOn | Unsupported | No adapter/access | Demand and commercial/API feasibility review |
| Others | Unsupported | No adapter/access | Provider-specific feasibility and certification |

The Square account signup was opened but identity/password/terms steps remain pending; no account was created by this work. No merchant consent or production credential exists. Capabilities listed in Square scaffold are not proof of merchant eligibility or venue support.

## Capability matrix (generated)

Pasted verbatim from `capabilityMatrix()` in `src/bridge/capabilities.mjs` on 2026-12-08. Levels: `unsupported → scaffold → mock_verified → sandbox_verified → device_verified → pilot_verified`. `mock_verified` means tests against our own simulator of the provider's documented shapes, nothing more.

| Capability | simulator | toast | square | checkmate |
|---|---|---|---|---|
| merchant_auth | unsupported | mock_verified | scaffold | unsupported |
| location_discovery | unsupported | unsupported | mock_verified | unsupported |
| menu_import | unsupported | mock_verified | unsupported | unsupported |
| item_mapping | unsupported | mock_verified | unsupported | unsupported |
| price_sync | unsupported | mock_verified | unsupported | unsupported |
| availability | unsupported | unsupported | unsupported | unsupported |
| tax_config | unsupported | unsupported | unsupported | unsupported |
| order_create | mock_verified | unsupported | scaffold | unsupported |
| payment_attach | unsupported | unsupported | scaffold | unsupported |
| external_tender | unsupported | unsupported | unsupported | unsupported |
| order_update | unsupported | unsupported | unsupported | unsupported |
| fulfillment_updates | mock_verified | unsupported | unsupported | unsupported |
| kitchen_routing | unsupported | unsupported | unsupported | unsupported |
| cancellation | unsupported | unsupported | unsupported | unsupported |
| refund_sync | mock_verified | unsupported | scaffold | unsupported |
| historical_sales | unsupported | mock_verified | unsupported | unsupported |
| order_read | unsupported | mock_verified | unsupported | unsupported |
| webhooks | unsupported | unsupported | scaffold | unsupported |
| settlement | unsupported | unsupported | unsupported | unsupported |
| offline | unsupported | unsupported | unsupported | unsupported |
| idempotency | mock_verified | unsupported | scaffold | unsupported |
| lookup_by_reference | mock_verified | unsupported | scaffold | unsupported |

Checkmate is a reserved route name only: no adapter exists and every capability is `unsupported`.
