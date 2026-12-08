# Offline and recovery model

## Current milestone

- Server binds loopback only and uses SQLite on one host; WAL + FULL sync are configured. Independent simulator has its own SQLite file. Payment and POS operation intent is persisted for local retry/reconciliation.
- The service worker caches the public app shell only, never API responses or credentials. IndexedDB stores carts, stable retry requests, confirmed display snapshots and local demo bearer sessions so guest orders survive reload. These demo sessions are not production authentication; do not store provider/card credentials in browser storage.
- Offline snapshot is read-only. Block checkout, claim, transfer, preparation, handoff and other mutation until server ownership/payment is revalidated. Snapshot is not authority.
- POS simulator outage can leave a captured order pending/blocked for replay; this does not certify real degraded-mode service.

## Recovery sequence

Reconnect and reauthenticate; read current server revisions; submit only durable idempotent pending requests; deduplicate operation IDs; reject stale ownership/version; reconcile uncertain payment against original operation; replay POS outbox in order; show acknowledgments and unresolved errors; resume mutations only after server confirms current state. Never last-write-wins financial state or ownership.

Payment-provider outage: pause new digital payment-dependent orders. Complete only previously verified captured work. Complete outage: preserve records and use conventional venue operations. No browser-only offline charge or promise of guaranteed card collection. Real offline hardware payments require provider hardware, merchant approval, risk controls and separate verification.

## Local durability limits

SQLite on one machine does not protect against disk loss, host failure, ransomware, silent corruption, bad backup or concurrent multi-host deployment. No RPO/RTO is claimed. Before pilot: test backup/restore, monitor disk/WAL, define retention, protect filesystem/credentials, and prove recovery from host/device loss. For production, choose managed database replication/backup and durable worker coordination.
