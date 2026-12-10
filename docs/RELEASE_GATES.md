# Release gates

**Current disposition: local simulation only. Production release is blocked.** No approval is implied by this checklist. The phased path to a first live non-peak night is in [LAUNCH_ROADMAP.md](LAUNCH_ROADMAP.md).

| Gate | Required evidence | Current status |
|---|---|---|
| Local rehearsal | Node 24 run; current tests pass; clean install/launch; truthful labels; restart demo data | Verify on current revision; no result recorded here |
| Domain safety | Financial/concurrency tests; 40-case matrix scoped; no unresolved critical invariant failures | Partial local tests; many planned cases |
| Data recovery | Backup/restore, crash injection, disk-full/corruption and restart reconciliation demonstrated | Partial, local only (2026-12-10): `test/crash.test.mjs` SIGKILLs the real server mid-capture, mid-checkout and mid-tab-hold (before the provider has the request, and after it applied it but before Rounds recorded it) and the restart recovers the same key and parameters with one charge; `test/disk-full.test.mjs` raises SQLite's SQLITE_FULL inside checkout, capture recording (ledger, journal, outbox) and claim writes: clean JSON 5xx, nothing half-written, work completes once after space returns; `scripts/restore-drill.sh` restored all five databases from a local `file://` Litestream 0.5.19 replica (graceful stop and SIGKILL) with integrity, counts and money identical to the live files, and catches a damaged or unbalanced copy (`test/restore-drill.test.mjs`). Not verified: a drill against the real R2 replica, a real full disk or host loss, restore time on production-size data |
| Security | Threat model, managed auth/secrets, tenant tests, independent review, privacy/PCI/legal scope | Not verified; loopback demo only |
| Payment provider | Authorized merchant account, sandbox lifecycle, idempotency/unknown outcomes, refunds/disputes/webhooks | Mocked scaffold only; no sandbox transaction |
| POS | Approved access, mappings, itemized order/tender/refund, duplicate handling, physical visibility, kitchen authority | Simulator only; Square not connected; others unsupported |
| Settlement | Captures/refunds/payout entries and bank evidence reconcile with documented exceptions | Not implemented; settlement unverified |
| Operations | Alerts/runbooks, ownership, rate/load/endurance, incident practice, rollback/fallback rehearsal | Not verified |
| Limited pilot | Merchant agreement, physical rehearsal, opt-in customers, conventional POS fallback, measured outcomes | Not authorized/ready |

A gate can be marked passed only with reproducible evidence and reviewer/date. Do not enable live money or deploy externally without appropriate explicit authorization. A demo checklist is not certification.
