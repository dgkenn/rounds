# Local operations runbook

This is a local simulator runbook, not production on-call guidance.

## Start and stop

Use Node 24.18.x, install the pinned dependency, then `npm start` (default loopback address http://127.0.0.1:4317; override with `PORT`). The server creates `data/rounds.sqlite`, `provider.sqlite`, and `sessions.sqlite`; use only a protected local directory. Browser status must say simulation. Stop with Ctrl+C for graceful server close. Keep demo data private; it can contain names entered during rehearsal.

## During rehearsal

Use manager panel to pause new orders, mark drinks unavailable (Menu availability), force simulated capture decline, mark POS simulator offline/online, inspect pending operations and event trail, and run reconciliation. Use customer/bartender roles in separate sessions. Do not enter real payment credentials or PII. If capture is uncertain, do not prepare/serve; wait for recovery/reconcile and inspect order state. If a guest is absent, a drink cannot be made, or service must stop, the owning bartender uses Report issue to hold the order; the bartender or a manager resumes it, or a manager refunds it. Holding never moves money. If POS backlog exists, leave conventional POS operational; do not tell guests to pay again. If demo state is inconsistent, pause, retain DB files for review, and do not edit SQLite rows manually.

## Recovery/diagnostics

Check `/api/health` reports simulation and `productionEnabled:false`. Inspect manager dashboard: uncertain payments, pending/blocked POS outbox, reconciliation findings, and ledger balance. A balanced ledger is not settlement proof. Review logs for sanitized error codes only; preserve DB files before experiments. Restart triggers recovery tick; confirm operation states and simulator effects before resuming. If credentials are ever added to Square read-only probe, keep them in local secret environment, never log/share them, and do not mistake location verification for payment/POS certification.

## Nightly Toast close-out (venues on the `toast_closeout` route)

Simulated unless `ROUNDS_TOAST_LIVE_READ=1` and the three `TOAST_*` variables are set; the Close out tab shows **Simulated Toast** or **Live Toast read**. Rounds never writes to Toast.

1. **Before Toast's own end-of-day close.** Toast assigns checks to its business date; a check rung after its close lands on the next date and verification will say so.
2. **Manager → Close out.** Check the business date. If uncertain payments are listed, resolve them first (Issue is disabled until then).
3. **Review the sheet.** Lines are grouped by menu group with large ×N counts; read the subtotal, the tax, the tip and the tips by bartender. Rounds service fees stay out of Toast. Fully refunded same-night orders are already left off. Refunds and carried-forward items from earlier nights are listed separately.
4. **Issue close-out.** Issuing again before entry replaces the sheet with a new revision.
5. **Ring it into Toast** on one check: each line at the sheet price. **If a Toast price differs from the sheet, set the sheet price in Toast** (open price or price override) so the check matches what guests paid. Add the tip, then pay the balance with the Other payment type **Rounds**.
6. **Mark entered in Toast.** This freezes the night: anything that arrives later goes on the current night's sheet.
7. **Verify now** (the worker also re-checks entered nights every five minutes). A **Discrepancy** lists each finding in plain words. Fix it in Toast (void and re-ring the check if needed) and verify again. If it cannot be fixed, **Waive…** with a written reason; the reason is kept in the event log.
8. **Refunds** other than same-night full refunds are not entered into Toast; the sheet and the manager dashboard export list them for the accountant.

Support commands are read-only: `npm run bridge -- health`, `validate-config`, `import-menu --dry-run`, `closeout <date>`, `verify <date> --dry-run`, `export-diagnostics --redacted` (JSON; exit 0 success, 1 failure, 2 usage). Diagnostics never print credentials, tokens, customer names or claim tokens. Every command opens the databases read-only and fails (exit 1) if the data folder is missing or from an older build; start the server once to update it.

## Fallback

Pause digital intake and continue ordering through the venue's conventional process. Keep unresolved paid/uncertain orders visible and resolve before further action. For a true venue pilot, write a separate merchant-approved incident procedure, contact tree, rollback, refund and customer communication policy first.
