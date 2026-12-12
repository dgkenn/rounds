# Live launch roadmap: first non-peak night

**Status (2026-12-08):** Rounds is a local simulation. Nothing here is authorized yet. Each step that moves real money, deploys to the internet, or connects to the bar's live systems needs the owner's explicit go-ahead at the time, per [AGENTS.md](../AGENTS.md) and [RELEASE_GATES.md](RELEASE_GATES.md).

The goal is a calm, capped, drinks-only night at one bar, with the normal way of ordering always available as a fallback.

## 1. Define success before building toward it

Measure one normal non-peak night at the bar first: orders per hour, and how long a guest waits from ordering to having the drink. Then fix these targets before launch night:

| Area | Target for the first live night |
| --- | --- |
| Money | Every charged guest got their drinks or a refund. No order released without a confirmed capture. No payment outcome left unknown at close. |
| Books | The close-out sheet is rung into Toast that night and verifies the next morning. The Square payout matches the Rounds totals when it lands. |
| Service | Median time from order to handoff is no worse than the baseline at the bar. |
| Staff | The bartender says it did not slow them down. If the fallback was needed, it took under a minute. |
| Guests | Most guests who try it order a second round through it. |

## 2. Where it stands

| Area | Works today (simulation) | Missing for live |
| --- | --- | --- |
| Ordering and service | Guest menu, checkout, pickup code, bartender claim/capture, eligibility checks, prep, handoff, transfer, hold, refunds | Real devices, in-venue Wi-Fi, staff training |
| Payments | Simulated authorize/capture/refund with persistent operation keys and unknown-outcome handling | Real Square payments (sandbox first), webhooks, payout reconciliation |
| Toast | Menu import and nightly close-out against a simulated Toast; read-only CLI | Live read with the bar's API access; the 4 open items in [PROJECT_STATUS.md](PROJECT_STATUS.md) |
| Hosting and sign-in | Loopback only; demo roles anyone can pick | HTTPS hosting, real staff accounts, backups, monitoring, security review |
| Legal | Not reviewed | Fees, tips, alcohol promotion rules, privacy, PCI scope |

## 3. Owner decisions (recorded 2026-12-08)

1. **Payment account: the bar's own Square account.** Rounds connects to it, so money goes straight to the bar and Rounds never holds funds. Development uses the Square sandbox test merchant already in `.env`.
2. **Service fee: suspended for the pilot.** Rounds charges no fee of its own. Massachusetts treats a fee charged "in lieu of a tip" as a service charge owed to staff, unless a written notice says it is not a tip ([G.L. c.149 §152A](https://malegislature.gov/Laws/GeneralLaws/PartI/TitleXXI/Chapter149/Section152A)). Bring it back only after legal review.
3. **Tips reach bartenders through the bar's normal tip process.** What Toast's public docs say:
   - Toast Other payment types have a **Tips Enabled** setting. The documented way to add the tip at the POS is a tip line on a printed receipt or a guest prompt ([Toast: Other payment options](https://support.toasttab.com/en/article/Setting-Up-Other-Payment-Options)).
   - Toast's API carries a separate `tipAmount` on an OTHER payment ([Toast: adding payments](https://doc.toasttab.com/doc/devguide/apiAddingPaymentsToACheck.html)), but Rounds does not write to Toast.
   - The Sales Summary has a tips column for each payment type ([Toast: Sales Summary](https://support.toasttab.com/en/article/Sales-Summary-Report)). No public page says how those tips reach payroll.

   **Plan for the pilot:** Rounds gives the manager a nightly tips report by bartender. In Phase 3, the bar's manager tries one tip on the Rounds payment type in their own Toast: print the receipt, add the tip, then check that it shows up for the right server in the tips report and the payroll export. If it does, the close-out puts the tip on the Toast payment. If not, the manager adds Rounds tips to payroll from the report, the same way other non-POS tips are handled.
4. **Menu: the bar's current menu as is.** The bar already runs it under its licence. Rounds adds no discounts or limited-time prices, which Massachusetts bans ([204 CMR 4.03](https://www.mass.gov/doc/2025-holiday-season-compliance-reminder-happy-hour-regulation/download)).
5. **Licence check (open).** A quick yes from the licence holder that taking drink orders by phone, with the ID check at the bar on pickup, fits how they serve. This is the only open owner decision.

## 4. Phases

Phases 1 and 2 can run at the same time. The rough total is 6–9 weeks, depending on how fast Toast grants API access.

### Phase 1: Real payments in the Square sandbox (2–3 weeks)

- Use the Square Web Payments SDK (card, Apple Pay, Google Pay). The browser sends only a token, so there is no raw card entry.
- Authorize with delayed capture. Capture when the bartender claims the order; cancel on cancel. Set a short `delay_duration` with action CANCEL, so an abandoned order's hold drops by itself. Square's default for online cards is 7 days, and the window cannot be extended ([Square docs](https://developer.squareup.com/docs/payments-api/take-payments/card-payments/delayed-capture)).
- Reuse today's operation keys as Square idempotency keys. A timeout becomes an unknown outcome, resolved by looking the payment up, never by charging again. Add webhooks with signature checks.
- Add a daily report matching captures and refunds against Square payouts. This is the settlement gate.
- **Tests:** a contract suite against the real sandbox:
  - authorize, capture, cancel, full and partial refund;
  - declined test cards;
  - a refund decline on a held round (tested against the simulator since 2026-12-12; still to try in the sandbox);
  - a lost response retried with the same key;
  - a forced timeout that ends unknown and is then resolved.
- **Exit:** the suite passes on 3 runs, and an independent review of the payment code finds nothing open.

### Phase 2: Hosting, sign-in and safety (2–3 weeks)

- **Hosting:** one small host with a persistent disk and HTTPS. SQLite is enough at this scale. Keep two environments: staging, which keeps the simulators for rehearsal, and live.
- **Backups:** continuous backup to object storage, plus a restore drill you time.
- **Staff sign-in:** each bartender and manager has their own account. The manager role is separate, and a lost device can be revoked. Guests need no account: an order belongs to the phone that placed it.
- **Secrets:** kept in the host's secret store, never in logs. Card data never touches Rounds.
- **Alerts to your phone:** server down; capture failed; payment outcome unknown for more than 5 minutes; last night's close-out not verified by 11 am.
- **Security:** an OWASP pass, a dependency audit and an outside review. Confirm the PCI scope with Square; it should be the smallest one, since the SDK tokenizes cards.
- **Exit:** the restore drill is done, the review findings are fixed, and the live environment shows no simulation labels while staging still does.

### Phase 3: Toast live read (about 1 week, once the bar has API access)

- The bar requests Toast API access and pastes the credentials into `.env` themselves. Everything to collect from the bar, and how, is in [PILOT_BAR_CHECKLIST.md](PILOT_BAR_CHECKLIST.md).
- Set the venue tax to match Toast: Boston meals are taxed at 7% (6.25% state + 0.75% local), and Rounds defaults to 6.25%.
- Run, read-only, against real nights:
  - `npm run bridge -- health`
  - `npm run bridge -- import-menu --dry-run`
  - `npm run bridge -- verify <date> --dry-run`
- Resolve the 4 open items and create the Rounds payment type in Toast.
- Fix the deferred review items that matter once money is real:
  - waive allowed before any check (#8);
  - publishing a menu can delete an item on an open order (#13);
  - mid-night changes to closing hour or time zone (#6);
  - the exact subtotal comparison (#5);
  - sub-cent rounding (#15).
- **Exit:** the manager has reviewed the real menu import, and dry-run verification reads real nights correctly.

### Phase 4: In-venue rehearsal on staging (1 week)

- **Devices:**
  - Guests: iPhone Safari and Android Chrome.
  - Bartender: an Android tablet or a Chrome laptop. QR scanning needs a browser feature that iPhone and iPad Safari lack; the word/color/number match works everywhere.
  - Check the bar's Wi-Fi and cellular dead spots, the lighting, and the screen brightness.
- **Training (30 minutes):**
  - Bartenders: claim and capture, the ID check, handoff, report issue, pause.
  - Manager: refunds and the nightly close-out.
- **Dry run after closing:** staff plus 5–10 friends, sandbox money, about 50 orders in an hour. Inject these failures:
  - the bar device loses Wi-Fi;
  - the server restarts mid-service;
  - a card is declined;
  - a guest is absent;
  - a drink sells out mid-order;
  - a refund.
- **Load:** a script at 3× the baseline non-peak volume for 2 hours, and a 6-hour soak, both on staging.
- **Fallback drill:** "Rounds is down":
  - one tap pauses intake;
  - the sign at the QR code says "order at the bar";
  - unclaimed holds release on their own;
  - target: under a minute.
- **Exit:** no money mismatches, and every failure recovered by following [OPERATIONS_RUNBOOK.md](OPERATIONS_RUNBOOK.md).

### Phase 5: Friends-and-family live night (real money, small)

- Only with the owner's explicit go-ahead.
- Invite-only: the link is not posted. 10–20 guests, one bartender, 2 hours, a low queue cap. You are on site watching the manager screen.
- Close out that night, verify the next morning, and match the Square payout when it lands.
- **Exit:** the section 1 targets are met, and every issue is triaged.

### Phase 6: First public non-peak night

- A QR code on the bar top, and staff mention it. Keep the queue cap. You are on site.
- Repeat for 3–4 non-peak nights before raising caps or trying a busy night.

## 5. Stop rules on the night

| Trigger | Action |
| --- | --- |
| Any order released without a confirmed capture | Stop Rounds for the night and investigate |
| A payment outcome unknown for more than 10 minutes | Pause intake until it is resolved |
| App unreachable or erroring for more than 2 minutes | Fall back to ordering at the bar |
| The bartender asks to stop | Stop, no questions |

## 6. Known gaps carried into this plan

- A refund decline on a held round is tested against the simulator (2026-12-12); a Square sandbox run is still to do.
- The hold/resume browser spec timed out once on a cold start. Watch it in CI.
- `simple-screens.spec.mjs` was written after the code it tests.
- Food, Rounds Black, offline handoff, Smart Batch and multi-venue stay off for the pilot.
