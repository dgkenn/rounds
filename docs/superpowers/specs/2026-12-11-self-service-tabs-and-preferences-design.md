# Self-service tabs and bar Preferences (2026-12-11)

The user asked for two things: guests start a tab by scanning a QR code at the bar, so the bartender does nothing to open it; and a **Preferences** tab in the manager app, where each bar switches the parts of the experience that depend on how it runs (the user's example: per-drink ID checks are needed at some bars, while others check IDs at the door or use wristbands).

## Guest flow

1. The guest scans a seat or table code (`/?venue=<id>&spot=bar-7`) or the bar's own code. Rounds opens straight on **Start a tab** and remembers the seat.
2. They sign in, confirm they are 21+ (always on, server-checked), and approve the hold. The tab is open. No staff tap.
3. With **Guests order from their phone** on, the guest picks drinks from the menu onto their own tab. Each one is a **request** until a bartender pours it.
4. The bartender's Tabs board shows the requests ("Maya · Bar 7 · Vodka soda") with **Poured** and **Can't make it**.
5. Closing works as before: the guest picks a tip, then staff close. A request that was never poured is dropped at close and never charged.

## Money invariants (in addition to T1–T11 of the bar-tabs design)

- **S1.** A request reserves room. The tab's cap check (the whole tab at a 25% tip within the confirmed hold) counts requested drinks too, so a pour never needs more room than the hold already has. The pour checks this again.
- **S2.** Only poured drinks are charged. At close, including auto-close, every request that is still open is marked removed (`removed_by = 'tab-close'`) before the total is computed.
- **S3.** The guest never charges themselves. A request is not a charge, and closing is still staff or the auto-close.
- **S4.** A pour clears a tip the guest already picked (the repick rule), so the tip always covers the poured total.
- **S5.** The tip goes to the bartender who poured the most. For a request, that is the person who poured it (`poured_by`), not the guest who asked.
- **S6.** A line is poured once, only on an open tab, and its request time never changes. A database trigger enforces this.
- **S7.** Each guest has at most `maxOpenRounds` requests waiting, so one phone cannot flood the well.

## Preferences (manager → Preferences)

Every setting is checked on the server. The UI only shows the switch.

| Setting | Default | What it does |
| --- | --- | --- |
| ID check: `idCheck` = `bartender` \| `door` | bartender | `door`: IDs are checked at the door or by wristband, so claim, handoff, tab drinks and pours skip the bartender's per-guest ID box. The event records `eligibilityConfirmed: 'door'`. The guest's own 21+ confirmation stays on. |
| Order-ahead rounds: `roundsEnabled` | on | Off: a tabs-only bar. New pay-ahead rounds are refused. |
| Guests order from their phone: `tabSelfOrder` | on | Off: only bartenders put drinks on tabs. |
| Seats at the bar: `barSeats` (0–60) and tables: `tables` (0–60) | 0 | Seat and table codes. A tab opened from one shows the spot to the bartender. |
| Saved cards for tabs: `tabSavedCards` | on | Off: guests can't save a card to add room by itself. They approve room each time. |
| Walk-out close: `walkoutClose` | on | Off: bartenders can't close an un-tipped tab at 25%. The tab waits for the guest or the last-call auto-close. |
| Scan to claim: `pickupScan` | off | On: a bartender claims a round only by scanning the guest's pickup QR. |
| Bartenders hand off rounds: `allowTransfers` | on | Off: only managers move a round to another bartender. |
| Rounds waiting per guest: `maxOpenRounds` (1–5) | 3 | Unclaimed rounds, and tab requests, one guest can have at once. |
| Existing: tabs on, tab hold, last call, auto-close grace, tax, POS route, payment type, queue capacity | | Moved from Overview into Preferences. |

## Considered and left for later

- Guest photo on the tab, so the bartender knows the face. Needs storage and a retention rule.
- Tip presets per bar. The tab's 25% ceiling is fixed by the hold rule.
- Hiding tips from bartenders until they claim (cherry-picking). A total still reveals the tip, so this needs a view rework.
- Seat codes on pay-ahead rounds (runner delivery) and food routing. Food routing stays disabled by AGENTS.md.
- Last-call notice off. Left out on purpose: it is the guest's warning before a 25% auto-close.
- A shorter walk-out wait. The 15 minutes is the guest's protection from the game-the-system round.

## Tests

Domain (`test/self-service-tabs.test.mjs`):
- S1–S7;
- each preference enforced on the server;
- spot validation;
- cross-venue and cross-guest access refused;
- a mutation check on each guard.

Also the tenant-isolation route list, and browser tests for scan → request → pour → close and for the Preferences page.
