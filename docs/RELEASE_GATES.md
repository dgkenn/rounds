# Release gates

**Current disposition (2026-12-12): a hosted, labelled simulation. Live payments and live Toast are built but off. Production release is blocked** until the steps marked "only you" below are done. No approval is implied by this checklist. The phased path to a first live non-peak night is in [LAUNCH_ROADMAP.md](LAUNCH_ROADMAP.md); the evidence behind each row is in [PROJECT_STATUS.md](PROJECT_STATUS.md).

A gate passes only with reproducible evidence, a reviewer and a date. A demo checklist is not certification.

| Gate | Evidence now | Still missing | Who |
|---|---|---|---|
| Tests on every change | `npm test` (484) and the Playwright suite (123, with accessibility checks) run on every push and pull request (`.github/workflows/test.yml`); the WebKit/iPhone check and the iPhone compile run too; mutation score 92.7% on the money code | — | done |
| Domain safety | Financial and concurrency invariants tested (claim races, double refund, unknown outcomes, retries reuse keys); crash and disk-full injection; the review's deferred money items closed (2026-12-12), including a refund decline on a held round | A refund decline tried in the Square sandbox | us |
| Data recovery | Litestream to R2; a fresh deploy restored an account from R2 (2026-12-10); local restore drill with integrity and money checks | Restore time on production-size data; a timed host-loss drill | us, once there is real data |
| Security | Threat model; tenant-isolation and rate-limit tests across routes; five break rounds and a game-the-system round; independent reviews of every auth and money change; Toast bound to one bar; `security.txt`; Dependabot | An outside (human) penetration test; PCI scope confirmed with Square (expected SAQ A: cards are typed only in Square's field) | you |
| Accounts and the App Store | Email, Apple, Google and passkey sign-in; account deletion in the app; Sign in with Apple revoked on deletion (guideline 5.1.1(v)); privacy and support pages; App Store listing pack | App Store submission, privacy answers in App Store Connect, a demo login for the reviewer | you |
| Payment provider | Square sandbox: hold, capture, refund, unknown outcome, webhooks and tabs run live against Square (2026-12-10); production mode gated by `ROUNDS_LIVE_PAYMENTS=on` and its checks; native Apple Pay in the app (build 27.1, off until set up) | Production Square credentials and webhook key; a bar connected through Square OAuth; Apple Pay merchant ID ticked and Square's certificate | you |
| POS | Toast close-out against the simulator; live read-only Toast built and bound to one bar | The bar's Toast API access; a real menu import and verified nights; Square POS mode waits for your go-ahead | you, then us |
| Settlement | Reconciliation against Square's own payment and refund records | Matching Square payouts to the bank | you and the bar |
| Accessibility | axe-core (WCAG 2.1 A and AA) checks the guest, bartender, manager, sign-in and account screens at phone width on every run, plus a keyboard check of the dialog (`test/browser/a11y.spec.mjs`) | A pass with VoiceOver on a real iPhone; screens behind live Square and Toast | you or a tester |
| Operations | Alerts, runbook, Diagnostics and `scripts/diagnose.mjs`; a busy-Friday load test (200 guests, p95 72 ms); compressed static files | A paid always-on host (the free Render plan sleeps, so the first visit can take a minute); an incident rehearsal on a real night | you |
| Legal | — | Fees and Massachusetts tip law (G.L. c.149 §152A), alcohol rules, terms of service, privacy review | a lawyer |
| Limited pilot | — | The licence holder's yes, a merchant agreement, staff training, the fallback drill | you and the bar |

Do not enable live money or deploy a live configuration without the owner's explicit go-ahead at that time (AGENTS.md).
