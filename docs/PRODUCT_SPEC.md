# Product specification

**Status:** Local rehearsal milestone. The application is a simulation; no payment or POS provider is connected. See [PROJECT_STATUS.md](PROJECT_STATUS.md) for current build evidence.

## Purpose and first user flow

Rounds tests whether mobile ordering and bartender-controlled intake can reduce avoidable ordering and payment work while keeping the bartender responsible for admission and handoff. First milestone supports one demo venue, customer web flow, bartender queue, manager controls and local service process.

Customer: browse the prototype-derived, drink-only demo catalog → review server-calculated cents and gratuity → create simulated authorization → receive spoken/color/number identifiers and opaque-token QR → present to staff. Bartender: explicitly select/scan → confirm eligibility → claim and capture through simulator → prepare each line → verify guest and eligibility → hand off. Customer receipt confirmation is informational and never charges again. Manager: pause, adjust limited simulation settings, inspect queue/events/ledger, retry/reconcile, and issue simulated refunds.

## Scope boundaries

- **In milestone:** Node 24 ES modules, same-origin browser UI, loopback-only sessions, SQLite persistence, recoverable simulator operations, drink workflow, controlled simulated POS sale/refund outbox, manager dashboard, QR generation, and a Square sandbox contract scaffold kept outside the local order path.
- **Prototype data:** prices, prep seconds, names and descriptions are copied/derived from prototype and are not venue-approved facts. Current catalog filters out food, proposed common drinks and one prototype item. USD/tax/fees are demonstration configuration.
- **Deferred:** live money, merchant settlement, actual Square payments/POS, other POS providers, production authentication/hosting, age verification, food/kitchen, Black membership, hardware scanner, batching locks, native apps, robust multi-venue onboarding and production offline fulfillment.
- **Never claim:** sandbox scaffold equals integration, captured demo equals money, balanced local ledger equals payout, or offline snapshots equal safe offline operation.

## Product rules

Payment status, bartender ownership, item preparation, fulfillment, POS synchronization and settlement are independent. A pending or unknown financial result holds fulfillment. Only an authorized bartender can claim; one owner wins. Staff explicitly confirm eligibility at claim and handoff. Confirmation cannot initiate payment. Manager refund freezes fulfillment; partial refund is money-only until item allocation is designed. POS outage may retain captured orders in a durable retry queue, but only the simulator is currently present. Preserve conventional POS as independent fallback.

Use venue-approved prices, tax, descriptions, allergens, inventory, fees and staffing policies before any real pilot. Never imply allergy safety or encourage alcohol consumption.

## Acceptance for local rehearsal

A reviewer can run locally, create and recover demo orders, see truthful simulation labels, and inspect failures. Checkout retry is idempotent; stale versions/unauthorized roles are rejected; concurrent claims have one winner; uncertain capture blocks preparation; provider simulator restart recovers operations without duplicate effects; POS outage/lost response replay creates one simulator sale; refunds are bounded and represented in ledger; dashboard distinguishes balanced ledger from unverified settlement. These are local simulator checks, not production release approval.
