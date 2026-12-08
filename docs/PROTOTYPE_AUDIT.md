# Prototype audit: Rounds v4

**Inputs reviewed:** `reference/rounds-v4.html` (134,783 bytes; its full inline script and styles) and `reference/master-specification.md` (full text). At initial inspection the workspace had no source; an application and tests have since been added under `src/` and `test/`, and are documented separately from the prototype.

## What the prototype demonstrates

- Single-page, responsive “Small Victories / South Boston” demo with customer, bartender and simulation-lab panels; local role/view switching.
- Customer menu with categories, search, featured “Quick picks,” item descriptions, cart edits, tip selection, demo profile/payment choices, settings and guest path.
- Checkout totals with illustrative tax/customer fee, a numbered stand for food, and demo Rounds Black recognition.
- Order screen with spoken word, color/number identity and a **decorative, explicitly non-scannable** QR-like graphic.
- Bartender scan/claim simulation, word autocomplete, eligibility prompt, estimated workload cap, sold-out controls, personal queues, drink/customer/batch production views, batch lock, undo, park, transfer and handoff.
- Separate kitchen/runner queue for food, stand delivery, shift summary, and simulation controls for network loss, pause, failed capture and synthetic guest demand.

These are useful interaction references. State lives only in the in-memory `S` object; reset/reload starts a fresh seeded demo. No API, database, browser persistence, camera, real QR, identity/age verification, payment SDK, Square/POS, durable event log, role authentication, or actual offline sync exists. “Offline” is a switch that blocks selected actions while the same process retains all state.

## Feature map: prototype pattern → production boundary

| Area | Reusable product pattern | What production must replace or add |
| --- | --- | --- |
| Customer menu/cart | Mobile-first, venue-branded menu; descriptions; search/category; bag; guest checkout | Venue-owned catalog/prices/allergens/availability, accurate fee/tax disclosure, server quote, inventory and supported wallet tokenization |
| Checkout/payment | Tip choice and explicit authorization total; payment held until bartender eligibility check | Provider-backed authorization and capture state machine, immutable price snapshot, persistent idempotency, uncertain-outcome reconciliation, void/refund/dispute handling and ledger |
| Claim identity | Spoken word + visual color/number; manual autocomplete | Cryptographically random scoped QR token; server-side lookup; atomic exclusive ownership; explicit candidate selection and customer/order confirmation. Spoken word is not a secret |
| Bartender production | Personal queue, per-item progress, customer/drink/batch views, locked batch and undo | Server-authoritative order state and bartender ownership; concurrency/version fencing; durable events; safe item-level corrections; measured workload and freshness-aware deterministic batching |
| Capacity & safety | Pause, item 86, soft workload display, eligibility before simulated capture, handoff confirmation | Backend-enforced venue/station limits, actual measured estimates, age/eligibility controls, auditable exceptions, authorized role checks, no success signal while payment is uncertain |
| Food | Numbered stand and separate kitchen/runner queue | Valid stand lifecycle, kitchen capacity/routing authority, item-level fulfillment/refunds, mixed-order policy, duplicate-ticket prevention; food-only and mixed payment policies |
| Ops/failure lab | Pause/network/fail-next-capture controls; event-log display; conventional POS fallback copy | Real manager controls, durable outbox, classified retries/dead-letter queue, alerting and actionable reconciliation; simulated controls are not reliability evidence |
| Membership/recommendations | Clearly illustrative Black and “quick picks” concepts | Feature flags; venue-approved data; no unsafe alcohol-volume incentives or unsupported performance claims; optional/non-MVP until validated |

## Critical safety and correctness gaps

1. **No real financial truth.** `authorize` creates a local order, labels payment `authorized`, and renders a simulated hold. The later `capture` action either flips local fields to `captured` or uses a one-shot demo failure flag. There are no processor requests, provider IDs, durable idempotency keys, webhook handling, immutable ledger, settlement reconciliation, refund allocation or dispute path. A `captured` label is demo-only.
2. **No durable order ownership or recovery.** `scan`/`capture` set `owner` in memory. Two tabs/devices cannot coordinate and claims are not atomic. Refresh/device loss destroys orders; no server journal, IndexedDB/SQLite, outbox, revisions, fencing, acknowledgments or conflict resolution.
3. **No POS integration.** Prototype text explicitly says no Square/POS/device connection. No order mapping, provider adapter, idempotent POS create, kitchen routing verification, retries or POS reconciliation. Offline/POS failure behavior is not implemented.
4. **QR is artwork, not a credential.** The 19×19 pattern is generated from order ID and a fixed formula; no payload or scanner. Never treat it as scannable/authenticating or carry this generator into production.
5. **Operational gates are local UI guards only.** Eligibility, workload, sold-out status, pause and payment checks run in browser code. There are no server authorization checks, real age/service evidence, tenant/role boundary or audit trail. The “scan” is selecting a pending demo row; manual lookup uses seeded orders.
6. **Financial and fulfillment states are conflated.** A small set of string statuses (`authorized`, `claimed`, `ready`, `handed`, `served`, etc.) coexists loosely with `payment`; state transitions are mutable switch cases, not validated independent state machines. In particular, order, item, food, payment, POS sync and settlement lifecycles need separate canonical state and invariants.
7. **Recovery paths are intentionally incomplete.** The UI has demo decline/reauthorize, cancellation, park/transfer and whole-order refund affordances; mixed-order refund is explicitly deferred to a manager. There is no uncertain-payment outcome, partial refund, item unavailable/remake audit, authorization expiry, server-side cancellation/capture race handling or safe replay.
8. **Numbers are examples.** Common-drink prices, 6.25% tax, fees, prep seconds, contribution ranking, tips/eligibility thresholds, historical spend, Black membership and customer identities are demo/illustrative. They must not become venue facts or business decisions without validated inputs.

## Requirements vs. explanatory source prose

Treat the numbered **“ROUNDS — MASTER PRODUCT AND ENGINEERING SPECIFICATION”** (sections 1–27) as the proposed product/engineering requirements, with its own explicit caveat that stack choices and targets are suggestions/proposed objectives. Highest-priority normative gates are payment integrity (§13), POS integration (§14), offline/recovery (§15), reconciliation (§16), security (§18), adversarial cases and invariants (§20–21), plus no-production-without-authorization (§27).

The text before and after that master prompt is **context and rationale**, not additional implementation acceptance criteria: the opening guarantee/architecture discussion; competitor and founder history; recommended stack/tools; sample transaction economics, prices and geography; references to provider docs; illustrative certification dashboard and copied 0/12 gate; “strongest recommendation”; and claims about capabilities said to have been checked. The “offline architecture deserves particular attention” and provider integration sections reinforce the intended priority, but do not establish that any integration is available, certified or tested. Proposed SLOs (§22), revenues (§12), Black pricing and rollout plans are hypotheses/objectives, not facts or achieved results.

## First local runnable milestone

Build a **local-only, visibly labeled demo vertical slice** around canonical order and item models, with customer menu → cart/transparent demo quote → simulated authorization → bartender explicit claim → simulated capture result → per-item prepare → ready → handoff, plus separate food routing only if it does not destabilize the drink path. Persist demo state locally so reload/restart can be exercised, and make payment/POS adapters visibly “simulated / not connected.” Keep all money in integer cents and make order, payment and fulfillment status separate from the start. Add a synthetic failure switch for timeout/unknown payment result and ensure it blocks fulfillment pending reconciliation; do not claim it models processor reliability.

Next milestone should establish backend persistence, atomic claims, payment-provider sandbox and Square sandbox/POS adapter contracts before adding broader UI polish. Never describe the app as production-ready, POS-connected, settled, offline-safe or tested against provider hardware until the relevant evidence exists.
