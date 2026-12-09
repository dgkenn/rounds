# Rounds checklists

Load the section you need. AGENTS.md is the binding source; these expand it.

## Payments and money (any change touching checkout, capture, refunds, close-out, reconciliation)

Read first: `docs/FINANCIAL_INVARIANTS.md`, `docs/PAYMENT_STATE_MACHINE.md`, `docs/FAILURE_MODE_ANALYSIS.md`.

- [ ] Amounts are integer cents end to end (body parsing, DB columns, Square `amount_money`, UI formatting only at the edge).
- [ ] Prices come from the immutable snapshot taken at checkout, never re-read from the live menu.
- [ ] Every provider call has a persistent operation key, stored before the call. A retry reuses the same key **and** the same stored parameters (Square idempotency key = operation key).
- [ ] A lost response, timeout, 5xx, 429, 401/403, reused-key-with-different-details, or `PENDING` refund stays **unknown and blocked** and is visible to staff. Nothing guesses success.
- [ ] No order is released/handed off until capture is independently confirmed (provider record looked up and matched on order, location, amount, currency).
- [ ] Payment, ownership, fulfillment, POS and settlement states stay separate columns/machines. No state implies another.
- [ ] Ownership changes (claim, transfer) carry a version/fencing check; a stale version is a 409, not a silent overwrite.
- [ ] State change and its journal/outbox row commit in one transaction.
- [ ] Customer "Confirm receipt" never charges.
- [ ] Venue and customer boundaries are enforced in `src/server.mjs`/domain, not only hidden in the UI. Add an HTTP test that a guest of venue A cannot read or act on venue B / another guest.
- [ ] No card data, tokens, secrets or full emails in logs, errors, event payloads or `export-diagnostics`.
- [ ] Square: sandbox host only (`connect.squareupsandbox.com`). Production stays disabled. No raw card entry: card fields are Square's iframe only.
- [ ] Tests: unit test for the happy path, the decline, the lost response then retry with the same key, and the concurrent double action (two claims, claim vs. cancel, double refund). Use `fast-check` for arithmetic (tips, partial refunds, close-out totals).
- [ ] Mutation check: break the guard on purpose, confirm a test fails, restore. Record it in PROJECT_STATUS.
- [ ] Never edit an assertion to make it pass. If the rule changed, say so in PROJECT_STATUS and why.

## Front-end change

- [ ] Uses tokens from `public/styles.css` `:root` (`--wood`, `--bartop`, `--grain`, `--text`, `--muted`, `--amber`, `--success`, `--warning`, `--danger`, `--display`, `--body`, `--r-control`, `--r-sheet`). No new hex values or radii without updating `docs/AESTHETICS_STRATEGY.md`.
- [ ] Rules from `docs/AESTHETICS_STRATEGY.md`: one amber primary action per screen; no cards inside cards; 44 px tap targets; inputs >= 16 px; animate only transform/opacity and honour reduced motion; errors beside the field; verb + object buttons, no appended arrows; tabular numbers for money; no middle-dot meta strings.
- [ ] Pickup colours appear only on the pickup screen, the bartender's order stripe and chips.
- [ ] If a file in `public/sw.js` `SHELL` changed in a way old clients must not keep, bump `CACHE` (`rounds-shell-vN`).
- [ ] New or renamed API route: mirror it in `demo/browser-api.mjs` and run `npm run demo:build` (it fails loudly if a replaced anchor moved).
- [ ] Screenshot at 390 and 1280 with `scripts/screenshot.mjs`; zero horizontal overflow, zero page errors. Look at the PNGs, not just the exit code.
- [ ] Browser spec uses roles/labels (`getByRole`, exact names), checks `pageerror` is empty, and asserts no horizontal overflow at 390 px for new screens.

## Before you say "done"

- [ ] `npm test` output read, counts noted.
- [ ] Browser suite (or the relevant spec files) run; counts noted.
- [ ] Screenshots looked at for any UI change.
- [ ] `docs/PROJECT_STATUS.md` updated: what changed, test counts, what was *not* verified and why.
- [ ] README updated if a command, env var or user-facing flow changed.
- [ ] `git status` clean except intended files; no `.env`, `data/`, `test-results/`, screenshots.

## Live check after deploy (simulation only)

- [ ] `scripts/wait-for-deploy.sh` exits 0 (front-end hashes match HEAD).
- [ ] `/api/health` says `"mode":"simulation","productionEnabled":false`.
- [ ] `scripts/screenshot.mjs https://roundsdrinks.onrender.com` at 390 and 1280: sign-in screen renders, no errors.
- [ ] Do not sign in with real owner credentials or place payments from an automated check unless the user asked and provided a test account. Free-plan instances sleep: the first request can take ~1 minute.
