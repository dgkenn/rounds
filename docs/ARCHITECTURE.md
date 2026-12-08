# Architecture

**Status:** Intended local milestone architecture; production deployment architecture is not selected or validated.

## Runtime and boundaries

Node 24 ES modules, built-in `node:sqlite`, `node:test`, small browser ES-module UI, no build tool/framework. `src/server.mjs` is a same-origin JSON/static HTTP server; it refuses production mode and non-loopback hosts. Manager/bartender/customer local demo sessions are persisted as token hashes with expiry in SQLite. This is convenience for a single-machine rehearsal, not authentication suitable for hosting.

The planned `RoundsService` owns domain validation and database transactions. SQLite stores venue config, immutable order/line snapshots, separate payment and fulfillment/POS/settlement states, payment operations, audit events, ledger postings and POS outbox. WAL + `synchronous=FULL` improve local durability; they do not provide replication, backups or high availability. A second SQLite file simulates independent provider effects and injects lost responses/outages.

Browser communicates through same-origin HTTP and stores cart/checkout retry material plus confirmed display snapshots in IndexedDB. Service worker caches app shell only. Offline view is read-only; server state must be revalidated before mutations.

## Operation flow

1. Customer sends checkout idempotency key and requested item quantities. Server snapshots catalog values and computes integer-cent totals; request/key persist before simulator authorization.
2. Claim validates role, venue, current version, capacity and explicit eligibility in a transaction. Durable owner and capture operation are recorded before external simulator call.
3. Confirmed capture posts balanced ledger entries and a POS sale outbox event transactionally; uncertain result holds fulfillment and is reconciled using same operation key.
4. Item preparation and handoff are versioned server mutations by current owner. Refunds reserve amount and freeze fulfillment; POS refund follows payment evidence.
5. Background `tick()` retries due payment and POS operations. Reconciliation compares app records with independent simulator evidence. Settlement remains unverified.

## Square boundary

`src/square.mjs` is an independent sandbox-only contract scaffold: explicit sandbox hostname, location/merchant check, integer cents, strict identity/amount validation, unknown-outcome classification and signature helper. `square-check` performs a read-only locations probe when manually configured. Neither is connected to `RoundsService`; there is no real Square payment or POS workflow, OAuth setup, webhook endpoint, or hardware verification. Square APIs/version and commercial approval must be rechecked before integration.

## Constraints and future decisions

One local process/venue is the target. Before deployment choose managed identity, secrets management, supported durable job/service model, backup/restore plan, multi-instance-safe worker leases, privacy retention, actual merchant integration arrangement and certified POS contract. Do not split into microservices absent measured need. Food requires a separate fulfillment path and single kitchen-routing authority.
