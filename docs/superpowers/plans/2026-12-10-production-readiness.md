# Production readiness (approved by the user, 2026-12-10)

The user approved building items 1–8 below. Building live Square support is not the same as turning it on: live payments stay off until the
user sets production Square credentials and the live switch on the hosted server, after the pilot checklist. Apple (item 9) needs the user's
paid Apple developer account.

| # | Work | Owner | Files |
|---|---|---|---|
| 1 | Production Square mode behind an explicit switch (`ROUNDS_LIVE_PAYMENTS=on` plus production credentials); refuses to start without durable storage, a webhook key and the owner sign-in; labels say Live | root | `src/payments/square-provider.mjs`, `src/server.mjs`, `public/app.js` (labels only), `README.md` |
| 2 | Square webhooks: signed `POST /api/webhooks/square` (HMAC-SHA256 over URL + body), events stored once by id; disputes and refunds made outside Rounds show on the order and in reconciliation | root | `src/square-webhooks.mjs` (new), `src/domain.mjs`, `src/db.mjs`, `src/server.mjs` |
| 3 | Reconcile against Square's own records: each payment operation is compared with Square's payment/refund on demand and nightly | root | `src/domain.mjs`, `src/payments/square-provider.mjs` |
| 4 | Data safety: the Square journal lives in the main database (one file to replicate for money); restore drill script; crash-injection (SIGKILL mid-payment) and disk-full (SQLITE_FULL) tests | root | `src/server.mjs`, `deploy/*`, `scripts/restore-drill.sh`, `test/crash.test.mjs`, `test/disk-full.test.mjs` |
| 5 | Email verification and password reset, with a provider adapter (Resend or Postmark by env) and a simulated outbox when no key is set | agent (worktree) | `src/email.mjs` (new), `src/identity.mjs`, `src/accounts.mjs`, auth routes in `src/server.mjs`, sign-in screens in `public/app.js`, `test/email-accounts.test.mjs` |
| 6 | Monitoring: token-protected ops status for an uptime monitor, an alert loop (stuck unknown payments, failed close-outs, webhook disputes) to a webhook URL and managers' push; runbook | root | `src/alerts.mjs` (new), `src/server.mjs`, `docs/RUNBOOK.md` |
| 7 | Load and endurance: a busy Friday (200 guests, 4 bartenders) and a soak against a local server; latency, errors, and money invariants afterwards | agent (worktree) | `scripts/load/*`, `docs/LOAD_TEST.md` |
| 8 | Security: threat model, venue/customer isolation tests across every route, rate-limit tests, independent review | agent (worktree), fixes by root | `docs/THREAT_MODEL.md`, `test/tenant-isolation.test.mjs`, `test/rate-limits.test.mjs` |

Invariants at risk and how they are proved: a webhook can never capture or release (it only records and flags); a forged or replayed webhook is
refused (signature, event id once); live mode cannot start half-configured; a crash between a provider call and the journal write is recovered by
lookup with the same key; a full disk fails a request without partial state.
