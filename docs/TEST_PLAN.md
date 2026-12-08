# Test plan

## Executable evidence currently present

- `node:test` domain tests cover immutable server prices, checkout retry/concurrent DB connections, role/venue boundaries, one-winner claim/cancel, stale owner/version, uncertain authorization/capture/void/refund recovery after service restart, pause/capture failure, POS outage/lost response replay, refund bounds and ledger/POS reconciliation.
- Deterministic `simulation.test.mjs` runs 160 seeded order paths and asserts one capture/sale per eligible order, refunds and reconciliation balances.
- `square.test.mjs` uses mocked `fetch` for sandbox-only endpoint, location gate, request shape, validation, error classification and signature helper. No network/provider call.
- These suites are evidence only when run against current revision; record command, date, runtime, totals and failures in project status. They do not prove every adversarial case or production readiness.

## Required local gates

Run `npm test` on Node version declared by package; preserve assertions. Add tests for server HTTP/auth/host/origin/rate/body limits; QR ownership; UI role flows and IndexedDB; corrupted/missing provider records; DB commit failure injection; authorization expiry; refund race; dead-letter visibility; backup/restore; worker retries; load and event ordering. Property/random tests need fixed reproducible seeds and recorded failing seed. Test fresh DB and restart with persisted DB. Avoid live provider production traffic.

## Provider and physical verification

Separate mocked contract tests, Square sandbox tests with authorized credentials, actual POS/device/hardware rehearsal, and limited production pilot. Record merchant/location, API version, test transaction refs, exact capabilities, environment and limitations; never include secrets. A mocked Square test is not a sandbox test. A sandbox API response is not proof of POS device/kitchen visibility or settlement.

The complete 40-case matrix is in [FAILURE_MODE_ANALYSIS.md](FAILURE_MODE_ANALYSIS.md); planned cases remain release blockers for the corresponding capability. Use adversarial concurrency, timeouts after provider commit, delayed/duplicate webhooks, provider outages and restore/replay. No fabricated test results.
