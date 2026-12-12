# Independent Astra review of the local Rounds simulator

Review date 2026-12-08. Scope includes the SQLite order service and provider simulator, loopback HTTP and session boundaries, browser persistence and retries, and isolated Square sandbox tooling.

## Findings and disposition

| Priority | Finding | Disposition |
| --- | --- | --- |
| High | The browser sent an empty modifier for standard drinks. The API rejected normal checkout for those drinks. | Fixed in `src/domain.mjs` in `checkoutDetails`. The browser's empty option, an omitted modifier and null now represent the same selection. Required choices still go through catalog validation. |
| High | A lost checkout response followed by a rate-limited retry could erase the browser's original key. A later submission could create a second simulated authorization. The same issue applied to partial refunds. | Original site in `public/app.js` was `confirmedRejection`. Verified 2026-12-08 by a browser test (see below). |
| High | The setup page embedded a literal newline inside a quoted script string. A failed script could expose a pasted sandbox token in a default GET form submission. | Original site in `src/square-setup.mjs` was the form template. Verified by `test/setup.test.mjs`. |
| Medium | A capture outage lasting past authorization expiry produced a closed app order, a provider hold still marked authorized and an empty reconciliation report. | Fixed in `src/simulator.mjs` in the capture branch. Expiry releases the hold inside the provider transaction. `src/domain.mjs` now reports authorization/release disagreement and declined voids. Earlier inconsistent local records stay visible for review. |
| Medium | Certain rejected refunds could keep a stale version indefinitely. Restored browser orders could also briefly enable actions before the first authenticated refresh. | Original sites in `public/app.js` were `sendRefund` and `loadWorkspace`. Verified 2026-12-08 by a browser test (see below). |

## Core verification

- On Node 24.18.0, the initial `npm test` run passed 24 tests. It included a genuine worker-thread race between two claims and a cancellation, an injected database commit failure after provider capture, and HTTP tests exercising session and order access on a loopback listener.
- All three new focused regressions failed on the original code. After the fixes, `node --test test/domain.test.mjs test/simulation.test.mjs` passed 16 tests, including the 160-order deterministic simulation, empty-modifier replay, capture expiry after restart, and detection of an independently mismatched authorization and void.
- Financial writes persist operation keys and immutable parameters before simulator effects. Capture success, ledger entries and POS sale intent commit in one transaction. Uncertain capture blocks preparation and handoff. Refunds reserve amount, freeze further handoff and replay against the original operation. Customer acknowledgment only writes receipt state.
- The server issues identities locally, scopes customer and venue access in the order service, checks ownership versions and verifies explicit eligibility for handoff. Host and origin checks, a static allowlist and a loopback listener constrain access. Any trusted local user can select a demo manager role.

## Boundaries

The evidence concerns a single-machine rehearsal. A second SQLite database exercises durable provider ambiguity on the same host. Real merchant authentication, webhooks, Square POS visibility, physical handoff, device scanning, backup restoration, multi-host availability and bank settlement require separate verification. The browser and financial service do not authorize offline service. Each Square capability needs its own evidence from the intended merchant and location.

## Second review: service issues and menu availability (2026-12-08)

An independent reviewer (a separate Claude agent given the code and the project rules, not the implementer's conclusions) reviewed the full implementation, focusing on the new item-availability and service-issue code. It found **no financial or tenant invariant violations**. It also checked the database migration on an older schema and found it sound.

### Verification of the first review's pending items

- **Checkout lost response followed by a throttled retry:** `test/browser/service-exceptions.spec.mjs` shows three identical request bodies and one simulated authorization.
- **Refund lost response followed by a throttled retry:** `test/browser/refund-retry.spec.mjs` covers this.
- **Setup form fix:** `test/setup.test.mjs` covers this.
- **Restored orders enabling actions too early:** actions stay disabled until `state.revalidated`, which is set only after an authenticated refresh.

| Priority | Finding | Disposition |
| --- | --- | --- |
| Medium | After a held order was refunded, the customer still saw issue guidance such as "come to the pickup point" | Fixed. In `public/app.js`, issue guidance and the issue chip show only while the capture stands. A refunded order shows its refund amount instead. |
| Low–Medium | Refunded or failed-capture orders stayed in the bartender's hold list indefinitely | Fixed. Orders now expose `closedAt`, and the station queue excludes closed orders. A browser regression test failed before the fix and passes after it. |
| Low | The "drink unavailable" customer text implied a partial remedy that does not exist | Copy corrected. Partial refunds still close the order, by design. Item-level allocation remains deferred. |
| Low | Orders held for a service issue still counted against the bartender's preparation capacity | Fixed. The workload query excludes open service issues. A domain regression test covers it. |
| Note | The migration adds the column outside a transaction, so two processes migrating at once could collide | Accepted for the single-process local app. Revisit with the production database migration tooling. |

## Rounds Bridge review: Toast menu import and nightly close-out (2026-12-08)

A fresh reviewer read the whole change, ran both suites and reproduced its findings with probe scripts. Verdict: **with fixes**. No critical finding: no path double-counts a sale, releases an order before capture, changes a guest price without manager approval, or leaks a secret.

| Priority | Finding | Disposition |
| --- | --- | --- |
| Important | Verification accepted any live Rounds check on the next date as "rung in on the wrong date", and compared the first check on a date even when it belonged to another night. A skipped night closed later showed a false finding, and a correct night after a late entry could never verify. | Fixed in `src/bridge/closeout.mjs` (`matchChecks`) and `src/domain.mjs`. Each close-out stores the Toast check it matched (`closeouts.matched_checks`), other nights skip those checks, the closest check is compared, a next-date check counts only when it matches the sheet, and an empty night never reads the next date. A non-matching extra check is reported as `other_check`. Tests: two service scenarios plus two verifier tests. |
| Important | The close-out screen said "Refunds to record in Toast", against the spec and runbook. | Fixed: "Refunds — not entered in Toast", with a note that they are listed for the accountant. Browser assertion. |
| Important | Background re-verification swallowed every error, so a night could sit at "entered" with "last checked" looking healthy. | Fixed: the failure code and time are stored (`last_error`, never a message body) and shown on the Close out tab; success clears it. Service test. |
| Important | The CLI created, migrated and seeded databases (a mistyped data folder produced an empty database and misleading findings). | Fixed: the CLI opens every database read-only, skips migrations and seeding, and exits 1 when the data folder is missing or out of date. Test checks byte-identical database files after every command. |
| Important (re-graded from Minor) | An empty night could not be issued from the UI. | Fixed: the sheet can be issued, marked entered and verified with nothing to ring in. Browser test. |
| Important (re-graded from Minor) | A check repeated across shifting `ordersBulk` pages produced a false "Entered twice". | Fixed: orders are kept once per GUID. Client test. |
| Important (re-graded from Minor) | An item hidden from the Toast register could be enabled and then never rung in. | Fixed: blocked as `hidden_on_pos`. Mapping and catalog tests. |
| Minor (deferred) | Subtotal is not compared exactly; mid-night business-date setting changes; waive before any check; worker shares the payment-recovery tick and ignores `retryAfterMs`; alphabetical sheet order; publish can delete an item on an open order; process-wide Toast connection; sub-cent amounts rounded. | Re-checked 2026-12-12; see "Review leftovers closed before real money (2026-12-12)" in [PROJECT_STATUS.md](PROJECT_STATUS.md). Already fixed: subtotal, business-day changes, waive before a check, sub-cent check amounts. Fixed: one Toast check can no longer settle two bars' nights; Toast pause with Retry-After; sub-cent menu prices are blocked. No money effect: removed menu item. Open: sheet order (cosmetic), which bar owns the Toast connection, and the re-check's own timer (`src/server.mjs`). |

After the fixes: `npm test` 98 pass / 0 fail; `npm run test:browser` 9 passed on 3 consecutive runs.
