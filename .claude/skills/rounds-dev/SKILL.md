---
name: rounds-dev
description: Development workflow for the Rounds bar-ordering web app (Node 24 server, node:sqlite, vanilla JS PWA, Square sandbox, Render deploy). Use for any feature, bug fix, UI or design change, test work, payments/checkout/refund/close-out change, deploy or live check in this repo. Covers orientation, test-first for money and concurrency, running unit and Playwright tests, phone and desktop screenshots, PROJECT_STATUS updates, commit/push/Render deploy, and delegation.
---

# Working on Rounds

AGENTS.md is binding and wins over this file. Money is integer cents; never release an order before capture is independently confirmed; unknowns stay visible and blocked; retries reuse the original operation and parameters.

## 0. Environment

```bash
export PATH=/root/.npm/_npx/387698761821791d/node_modules/node/bin:$PATH   # cloud container: Node 24
node --version   # must be >=24.18 <25
```

Container Chromium is at `/opt/pw-browsers/chromium`, not the build Playwright expects. Point Playwright at it with a temp config in your scratchpad (`$SCRATCH` below), never by editing `playwright.config.mjs`:

```bash
cat > "$SCRATCH/pw.config.mjs" <<'EOF'
import base from '/home/user/rounds/playwright.config.mjs';
export default { ...base, testDir: '/home/user/rounds/test/browser', use: { ...base.use, trace: 'off', launchOptions: { executablePath: '/opt/pw-browsers/chromium' } } };
EOF
```

On a machine with matching browsers (`npx playwright install chromium`), plain `npm run test:browser` works and `PW_CHROMIUM` can be left unset.

## 1. Orient (read, don't guess)

Read `docs/PROJECT_STATUS.md` top section first: it holds the current state, last test counts and known limits.

| Area | Where |
| --- | --- |
| HTTP routes, sessions, CSP, auth, rate limits | `src/server.mjs` |
| Orders, claim/capture, refunds, outbox, reconciliation | `src/domain.mjs` (`RoundsService`) |
| Schema, immutability triggers, transactions | `src/db.mjs` |
| Payment port + Square sandbox | `src/payments/`, `src/square*.mjs` |
| Toast close-out, POS adapters, CLI | `src/bridge/` |
| Provider/POS simulator with fault injection | `src/simulator.mjs` |
| UI (no framework), IndexedDB, service worker | `public/app.js`, `public/storage.js`, `public/sw.js` |
| Design tokens | `public/styles.css` `:root`; rules in `docs/AESTHETICS_STRATEGY.md`, structure in `docs/UI_STRATEGY.md` |
| Money rules / states / failure modes | `docs/FINANCIAL_INVARIANTS.md`, `docs/PAYMENT_STATE_MACHINE.md`, `docs/FAILURE_MODE_ANALYSIS.md` |
| Stand-alone demo (mirrors server routes) | `demo/build.mjs`, `demo/browser-api.mjs` |
| Deploy | `Dockerfile`, `deploy/start.sh`, `deploy/litestream.yml` |
| Larger designs and plans | `docs/superpowers/specs/`, `docs/superpowers/plans/` |

Use Grep for the symbol you need instead of reading `app.js`/`domain.mjs` whole; both are large.

## 2. Plan

- Small, obvious fix: just do it.
- Touches money, state machines, auth, venue boundaries, or more than ~3 files: write a short plan first (plan mode, or a spec in `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md` plus a plan in `docs/superpowers/plans/`). List the invariants at risk and the tests that will prove them.
- UI work: name the screen(s), roles (Customer / Bartender / Manager / signed-out), and the widths to check.
- Ask the user when a product decision is unclear. Do not invent payment behaviour from `reference/` documents: they are product input, not verified facts.

## 3. Tests first where it matters

For money, concurrency, ownership and venue/customer boundaries, write the failing test before the code:

- Domain/HTTP: `node:test` in `test/*.test.mjs`. Pattern: temp data dir + `createApplication({ dataDir, workerInterval })` + `app.listen(0)`; see `test/http.test.mjs`, `test/accounts.test.mjs`.
- Properties: `fast-check` for arithmetic (tips, partial refunds, close-out sums).
- Fault paths: use the simulator's fault injection (lost response, decline, outage) and assert the order stays unknown/blocked, then that a retry reuses the same key.
- Concurrency: two actors racing (double claim, claim vs. cancel, double refund) must produce one winner and a 409 for the other.
- After it passes, do a mutation check on the guard (break it, see a red test, restore) and note it in PROJECT_STATUS.

Never weaken an assertion to go green. If a rule legitimately changed, say so in PROJECT_STATUS.

Full checklist: [reference/checklists.md](reference/checklists.md) (Payments, Front-end, Done, Live check).

## 4. Implement

- Keep the server the source of truth; the UI never decides a payment outcome.
- New/renamed route: also update `demo/browser-api.mjs`, then `npm run demo:build`.
- Shell asset change old clients must not keep: bump `CACHE` in `public/sw.js`.
- No new dependencies without a reason; the app is deliberately framework-free.
- Experimental Black, food routing and offline handoff stay disabled.

## 5. Verify (show evidence, not claims)

```bash
npm test                                                   # unit + HTTP + simulation (~160+ tests)
node --test test/domain.test.mjs                           # one file while iterating
npx playwright test -c "$SCRATCH/pw.config.mjs" --trace off            # full browser suite
npx playwright test -c "$SCRATCH/pw.config.mjs" --trace off test/browser/closeout.spec.mjs   # one spec
```

Screenshots for any UI change (starts its own throwaway server unless given a URL):

```bash
PW_CHROMIUM=/opt/pw-browsers/chromium node .claude/skills/rounds-dev/scripts/screenshot.mjs \
  --widths=390,1280 --click=Manager --out=$SCRATCH/shots
```

Then Read the PNGs and judge them against `docs/AESTHETICS_STRATEGY.md`. Exit 1 means horizontal overflow or a page/console error. A screenshot is a floor, not a design review: check hierarchy, one amber action, tap sizes, text wrapping at 390 px.

Report the commands you ran and their counts. If something could not be run (no Square keys, wrong Chromium build), write that down as a limitation.

## 6. Record

Update `docs/PROJECT_STATUS.md`: add or edit the section for this change (what, tests added, mutation checks, **not verified**), and refresh the "Latest re-run" table with date, platform, Node version and counts. Update README if commands, env vars or flows changed. Keep docs plain and short.

## 7. Commit, push, deploy

- Commit in small, reviewable steps; one concern per commit, imperative subject that says what users get ("Scan pickup QRs in the app on iPhone"). Tests and docs in the same commit as the code they cover.
- Never commit `.env`, `data/`, `test-results/`, screenshots or secrets.
- Commit or push only when the user asked. Push the working branch first: `git push -u origin <branch>`.
- Render auto-deploys `main` (Docker, free plan). Only when the user wants it live: `git push origin HEAD:main` (fast-forward only; never force-push main).
- Then wait and check live:

```bash
bash .claude/skills/rounds-dev/scripts/wait-for-deploy.sh https://roundsdrinks.onrender.com 900
PW_CHROMIUM=/opt/pw-browsers/chromium node .claude/skills/rounds-dev/scripts/screenshot.mjs https://roundsdrinks.onrender.com
```

The deploy script compares front-end file hashes with HEAD and prints `/api/health`; it must show `"mode":"simulation","productionEnabled":false`. Server-only changes don't change those hashes, so check the changed behaviour directly. Free instances sleep; the first request can take a minute. Live checks are read-only unless the user gives a test account.

## 7b. Something is wrong on the live site

Run `node scripts/diagnose.mjs --since 24h` before asking the user anything. It shows health and the deployed commit, Render deploys, the app's stored error reports and failed self-checks with devices and versions, server 500s with request ids, Render's log search and the latest WebKit/iPhone check. Narrow with `--install`, `--ref`, `--request`, `--kind`, `--world`. For anything visual or Safari-only, read the WebKit lane: `git fetch -q --depth=1 origin ci-reports && git show FETCH_HEAD:browser/live/summary.md` (or `browser/<branch>/`), screenshots beside it; dispatch it against a URL with `gh api -X POST repos/dgkenn/rounds/actions/workflows/browser-check.yml/dispatches -f ref=main -f 'inputs[url]=https://roundsdrinks.onrender.com'`. Details: the ios-release skill, section 3c.

## 8. Payments safety (hard stops)

Stop and ask before: any production Square host or key, `NODE_ENV=production`, enabling live POS writes, real card entry outside Square's iframe, removing an "unknown / blocked" state, or any real financial action. The Render site is a labelled simulation; keep it that way.

## 9. Delegation

- Delegate only independent, well-bounded work: a wide search, a separate test file, a research question, an independent review. Give each agent its exact file ownership and the interface it may not change; coordinate interface changes through the root agent.
- Ask for short reports (files changed, commands run, counts, limits).
- Use a fresh reviewer (subagent or `/code-review`) that did not write the code for money/auth diffs; review against the spec and invariants, skip style. The user wants an independent Astra review of final implementations (`docs/ASTRA_REVIEW.md`).
- Don't delegate the same task "for a better answer"; it only costs tokens.

## 10. Later: native

The app is a PWA (manifest + service worker). Keep business rules on the server and the UI thin so a native shell (or a wrapper) can reuse the same API. Don't add native-only assumptions to `public/` yet.
