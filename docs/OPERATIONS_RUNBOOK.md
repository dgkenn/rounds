# Local operations runbook

This is a local simulator runbook, not production on-call guidance.

## Start and stop

Use Node 24.18.x, install the pinned dependency, then `npm start` (default loopback address http://127.0.0.1:4317; override with `PORT`). The server creates `data/rounds.sqlite`, `provider.sqlite`, and `sessions.sqlite`; use only a protected local directory. Browser status must say simulation. Stop with Ctrl+C for graceful server close. Keep demo data private; it can contain names entered during rehearsal.

## During rehearsal

Use manager panel to pause new orders, mark drinks unavailable (Menu availability), force simulated capture decline, mark POS simulator offline/online, inspect pending operations and event trail, and run reconciliation. Use customer/bartender roles in separate sessions. Do not enter real payment credentials or PII. If capture is uncertain, do not prepare/serve; wait for recovery/reconcile and inspect order state. If a guest is absent, a drink cannot be made, or service must stop, the owning bartender uses Report issue to hold the order; the bartender or a manager resumes it, or a manager refunds it. Holding never moves money. If POS backlog exists, leave conventional POS operational; do not tell guests to pay again. If demo state is inconsistent, pause, retain DB files for review, and do not edit SQLite rows manually.

## Recovery/diagnostics

Check `/api/health` reports simulation and `productionEnabled:false`. Inspect manager dashboard: uncertain payments, pending/blocked POS outbox, reconciliation findings, and ledger balance. A balanced ledger is not settlement proof. Review logs for sanitized error codes only; preserve DB files before experiments. Restart triggers recovery tick; confirm operation states and simulator effects before resuming. If credentials are ever added to Square read-only probe, keep them in local secret environment, never log/share them, and do not mistake location verification for payment/POS certification.

## Restore drill (backups you have actually restored)

The hosted app streams its five SQLite files to R2 with Litestream (`deploy/litestream.yml`). A backup counts only once it has been restored and checked. Run the drill monthly, before a pilot night, and after any change to `deploy/litestream.yml`.

1. On your own computer (Node 24, and Litestream 0.5.19, the version in the `Dockerfile`), set `LITESTREAM_BUCKET`, `LITESTREAM_ENDPOINT`, `LITESTREAM_ACCESS_KEY_ID` and `LITESTREAM_SECRET_ACCESS_KEY`. Use an R2 token with **Object Read** only: the drill never writes to the bucket.
2. `scripts/restore-drill.sh --out ~/rounds-drill-$(date +%F)` (a new, empty folder).
3. For every database in the config it restores the latest copy into `restored/`, runs `PRAGMA integrity_check`, prints the row count of every table, and a money summary from `rounds.sqlite` alone: ledger balance (must be 0, and 0 per operation), provider clearing = captured − refunded, every captured order has ledger entries, no round released to the bar without a confirmed capture, and how many payments are still pending or unknown and how many POS entries are unsynced. **Latest write in this copy** is how far the backup reaches.
4. It then starts Rounds on a second copy (`run/`) at `http://127.0.0.1:4399` in a clean environment: simulated payments and Toast, no Square, Toast, email or push settings, loopback only. It prints `/api/health` (must say `simulation` and `productionEnabled:false`), the manager dashboard metrics and the reconciliation findings, then stops the app.
5. The last line says `RESTORE DRILL PASSED` or `FAILED` (exit 0 or 1). Record the date, the latest-write time and the order count next to the live dashboard's. Then delete the folder: it holds guest names and account emails.

The drill refuses (exit 2, nothing written) a folder that is not empty, the live data folder or anything around it (every folder in the config, `/app/data`, `ROUNDS_DATA_DIR`), and it always restores with `-o` into its own folder. With Square payments the app's dashboard compares against the local simulator and will list the Square payments as findings; trust the database summary and run **Check with Square** on the real server instead. Without Litestream, `--from-dir DIR` makes the same checks on a copy of a data folder taken with SQLite's backup API.

**Real recovery.** A fresh Render instance restores from R2 by itself (`deploy/start.sh`, only when no database is on disk). Do not restore over a running server's files or edit rows by hand. A point-in-time restore (`litestream restore -timestamp`) is not scripted: stop and ask first. After any restore, open the manager dashboard and resolve every pending or unknown payment before the bar opens: a payment made in the last second before a host was lost may be at Square but not in the restored copy (see PROJECT_STATUS, "not verified").

**Disk full.** Writes then fail with a JSON 500 ("Rounds could not complete that request. Existing records are preserved"), and the log shows `database or disk is full`. Every failed request leaves nothing half-written; a capture that reached the provider stays held as `capture_requested` and is recorded by the worker, once, as soon as there is space. Free space (or move to a bigger disk); do not delete `-wal` files or rows.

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
