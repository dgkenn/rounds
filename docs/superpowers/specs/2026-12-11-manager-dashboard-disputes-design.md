# Manager dashboard and guest disputes: plan to review (2026-12-11)

The user asked for this: "rethink the manager dashboard. it should be extensive but have a highly visual opening page that
shows them exactly what they care about in the bar … also needs extensive permissions with customers so the manager
can resolve disputes with people."

Bartender History, undo and staff permissions are in `2026-12-11-bartender-app-strategy.md` §8–§9. This plan covers the
manager's side and builds on it. **Status (2026-12-11):** phases 1–3 are built (see `docs/PROJECT_STATUS.md`). Comps and Lead grants (phase 4) come next.

## 1. The opening page: "Tonight"

It is one screen at 390 px, readable in a glance from across the bar. Each tile is a number with one word under it, plus a
colour only when something needs action. Tapping a tile opens the list behind it.

| Row | Tiles | Why a manager cares |
| --- | --- | --- |
| Needs you (only when non-zero, red/amber, on top) | Unknown payments · Held rounds · Tab requests waiting > 5 min · Disputes open · POS not synced | Money or guests stuck right now |
| The rush | Waiting to claim (oldest wait in minutes) · Being made · Ready, not picked up · Average order-to-hand-off today | Is the bar keeping up? Who needs help? |
| Money tonight | Sales (captured) · Tips · Refunds · Open tabs (held total) | How the night is going |
| People | Bartenders on, with each one's rounds and average time · VIPs in the house | Who is slammed, who is idle |
| Trend | A sparkline of rounds per 15 minutes since open, with last week's same night as a grey line | Busier than usual? |

- The page refreshes with the existing poll. There are no charts beyond the one sparkline.
- "Needs you" disappears when empty, so a calm night shows only green numbers.
- Everything is computed on the server per bar and business date, in integer cents, read-only. The existing `dashboard()`
  grows a `tonight` block, so no new money path is added.

The other tabs stay but are regrouped:
- **Orders & guests** (with disputes);
- **Close out**;
- **Menu**;
- **Team** (staff, grants, invites);
- **Preferences**;
- **Advanced** (sync and event log, integrations).

## 2. Disputes: a guest says something went wrong

### Finding the guest

Search by code word, number, last name, or the last 4 of the card where the provider gives them. The guest's page shows:
- every round and tab at **this bar only**, each with its timeline (events);
- who claimed it, who handed it off, ID ticks, and the guest's own confirmation if any.

Another bar's records are never shown. The server enforces this the same way as everything else (venue-scoped queries
and the multi-bar triggers).

### What a manager can do

| Action | What it does | Money |
| --- | --- | --- |
| Note | A private note on the guest or a round ("said drink was wrong, remade") | — |
| Remake | Puts the round's lines back to "to make" for a bartender, no new charge | none |
| Refund a drink | A refund for one line, with the amount in cents computed by the server | new refund operation |
| Refund an amount | A typed amount up to the refundable balance, with a required reason | new refund operation |
| Refund the tip only | Refund of the tip part | new refund operation |
| Comp the next round | A one-time credit for the guest at this bar, used at their next checkout, with an expiry | reduces a future charge; no money leaves now |
| Mark VIP / Remove VIP | Exists now | — |
| Block this guest at this bar | Stops new rounds and tabs at this bar until unblocked, with a required reason | — |
| Close the dispute | With an outcome: refunded / remade / no action, plus a note | — |

Every action is a new journaled event naming the manager. Refunds follow the existing rules:
- a persistent operation key;
- a retry reuses it;
- an unknown outcome stays visible and blocked;
- refunds never exceed the refundable balance, with pending refunds reserved.

Nothing edits or deletes a past record.

### Permissions (extends the bartender strategy's grants)

| Grant | Default for Manager | Can be given to a Lead | Limit |
| --- | --- | --- | --- |
| See guest history at this bar | ✓ | ✓ | — |
| Notes, remake | ✓ | ✓ | — |
| Refund a drink / amount / tip | ✓ | ✓ | per order and per shift, cents |
| Comp next round | ✓ | ✓ | per comp and per shift |
| Block a guest | ✓ | — | — |
| Change grants | Owner, and managers the owner allows | — | — |

Limits are checked on the server in the same transaction as the refund reservation, so two quick refunds can't pass a cap
together. Over a limit, the "Ask a manager" approval in the strategy doc applies.

### The guest's side

- A guest can tap **Something wrong?** on a round in My orders within 24 hours. They pick wrong drink, never got it, or
  charged twice, and can add a short note.
- That opens a dispute that appears under "Needs you" for managers on shift (push to their phones).
- The guest sees "A manager is looking at this", then the outcome. Customer confirmation never charges, as before.

## 3. Phasing

1. **Tonight page.** Read-only, from existing data. It also gives the `tonight` block to bartender History.
2. **Guest page and notes.** Search, timelines, notes, remake, VIP. No new money paths.
3. **Disputes from the guest, and refunds by line, amount or tip** for managers, with tests first: exact cents, the
   refundable balance, concurrency.
4. **Grants and limits for Leads, approvals, comps and blocks.** Together with the bartender strategy's Phase 3.

## 4. Questions for the owner

1. Is "Comp the next round" wanted, or are refunds enough? A comp is a credit the guest carries, which is new money state.
2. Should "Block this guest" exist? It stops someone ordering at your bar from their phone; they can still pay at the
   counter.
3. How long can guests open a dispute: 24 hours after the round, or only until close-out?
4. Are refund limits for Leads (proposed $15 per order, $50 per shift) right?

## Owner decisions (2026-12-11)

1. **Comp the next round** and **block a guest at this bar** are wanted, in the manager's part (grants as in §2).
2. **No time limit on disputes.** A guest can raise a problem with any of their rounds for as long as they want, and managers
   review it. The dispute view shows the round's age so a manager can weigh old claims.
3. Undo, refunds and 86 permissions are per staff member, set by the manager; every undo and refund appears in a manager
   audit view (bartender strategy, Owner decisions).

## 5. Comps: how they are built (2026-12-11)

The owner wants "comp the next round" in the manager's part. A comp is new money state, so these are the rules:

- **What it is.** A manager gives a guest at this bar a comp of up to $100 (whole cents), with a reason and an expiry
  (1–90 days, default 30). One unused comp per guest per bar. A manager can take it back before it is used. Every
  grant, use and removal is an event.
- **Where it applies.** At the guest's next round at this bar (not a tab), as a discount on the drinks:
  - `money.comp` is the cents taken off the drinks;
  - tax is charged on the drinks after the comp;
  - the tip is still worked out on the drinks' full price (the bartender made them);
  - `total = subtotal − comp + tax + tip + fee`.
  The comp never brings a round's charge under $1.00, so a provider always has something to authorize. A comp bigger
  than the round is used up by it (one round, one comp).
- **The guest sees it** on the checkout page and the receipt as "Comp from the bar −$X". The total they approve is the
  discounted one, checked against the server (`price_changed` as before).
- **If the round never charges** (declined, cancelled, expired before a bartender took it), the comp is free again for
  the next round. If its payment is unknown, the comp stays with that round until it resolves.
- **Books.** The ledger posts the drinks net of the comp (`merchant_sales`), so it still balances. The order-money
  trigger checks `subtotal − comp + tax + tip + fee = total`. Rounds' share is worked out on what the guest paid.
- **Toast close-out: not yet.** Toast spreads a check discount over each item's price (`price` vs `preDiscountPrice`).
  Our Toast reader and close-out check have not been verified against discounted checks. So a bar whose POS route is
  Toast close-out can't give comps yet: the manager is told to use a refund instead. A comp given under another route
  is not used while the bar is on Toast close-out. This is to be lifted once a discounted check is verified against
  Toast's sandbox.
- **Not changed.** Refunds work as before, up to what the guest paid. Rounds that use no comp are exactly as before
  (no `comp` field).
