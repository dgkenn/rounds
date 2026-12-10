# Bar tabs (virtual tab on a hold) — design

Date: 2026-12-10. Status: approved product decisions, local simulation build. Live payments stay disabled.

## Why

Some bars, and some nights, want the bartender to take the order face to face. A tab keeps that: the guest opens a tab in
Rounds once (card or wallet, 21+), then orders out loud. The bartender rings each drink onto the tab in Rounds. The guest
sees the running total on their phone, picks a tip, and the bartender closes the tab at the bar.

## Decisions (user, 2026-12-10)

1. **Rounds is the ledger.** Drinks are rung into the tab in Rounds. The closed tab becomes one normal Rounds order, so the
   POS outbox, the Toast close-out sheet, refunds, reconciliation and the dashboard treat it like any other round.
2. **Hold:** $60 by default, set per venue (`tabHold`, $20 to $500). The guest can raise it with a new, larger hold, which
   needs their approval (a fresh card or wallet token). The old hold is released once the new one is confirmed.
3. **Auto-close:** at the venue's bar-close hour (`tabCloseHour`, default 2 a.m. local) the guest gets a push
   notification ("Bar's closing. Close your tab at the bar."), plus an in-app banner. After a grace period
   (`tabGraceMinutes`, default 60) any tab still open closes by itself with a 25% tip, or with the tip the guest already
   picked.
4. **Serve before capture, tabs only.** A tab's drinks are handed over before the money is captured. This is the one
   exception to "never release an order until capture is confirmed", and the risk is capped: a drink can only be added if
   the tab, at a 25% tip, still fits inside the confirmed hold.

## Invariants

- T1. A line is added only while the tab is `open`, and only if `subtotal + tax + 25% tip + fee` of all live lines after
  the add is at most the active confirmed hold. Checked inside one `BEGIN IMMEDIATE` transaction, so two bartenders adding at
  once cannot both pass on the same headroom.
- T2. The capture amount equals the closed tab's total and is never more than the hold it captures.
- T3. Close is one transaction: the tab leaves `open`, the order and its capture operation are written, and no line can be
  added after it. An add racing a close gets 409 `tab_not_open`.
- T4. Closing twice is safe: the second call sees the tab closed and returns it; there is one order and one capture.
- T5. The guest never charges themselves. The guest picks a tip and asks to close; the capture is started by a bartender,
  a manager, or the auto-close worker. ("Customer confirmation never charges" still holds.)
- T6. Tip choices for a tab are 0 to 25%, so the 25% projection in T1 always covers the chosen tip.
- T7. A tab with no live drinks (none added, or all removed) closes by releasing its hold. No Rounds fee.
- T8. Hold operations follow the payment rules: persistent operation keys, lookup → execute → lookup, unknown outcomes
  stay visible and blocked and retry with the same key and parameters.
- T9. A raise that confirms after the tab closed is released straight away. Only one raise can be pending at a time.
- T10. Venue and customer boundaries: guests see only their own tab; staff see only their venue's tabs.
- T11. Lines are never deleted. A bartender can remove a mistaken drink while the tab is open; it is marked removed, kept,
  and excluded from the total.

## Data

New tables (additive, `src/db.mjs`):

- `tabs`: id, venue, guest, names, open key and request, `word` and `claim_token` (same pickup identity as an order),
  `state` (`opening`, `open`, `closed`, `declined`, `released`), `version`, active hold (`hold_key`, `hold_amount`),
  `tip_bps` and `close_requested_at` (guest's choice), `notice_at`, `auto_close_at`, `notified_at`, `business_date`,
  `order_id` (set at close), `closed_by`, `close_reason`.
- `tab_lines`: append-only price snapshots (item, name, unit price, modifier, Toast id), `added_by`, `client_key`
  (idempotent add), `removed_at`/`removed_by`.
- `tab_operations`: hold `authorize` and `void` operations, same shape and lease/backoff rules as `payment_operations`.
  Each authorize carries its own future order id (`params.orderId`): the hold that is captured gives the order its id,
  so the provider's record and the order agree.
- `push_subscriptions`: a guest's Web Push endpoint and keys.
- `orders.tab_id`: links the closed tab's order back to the tab.

## Close

In one transaction: compute money from live lines (`centsAtRate` for tax and tip, one $0.99 Rounds fee), insert the order
with `fulfillment = served`, `payment_state = capture_requested`, the hold's provider id, `closed_at` now and the tab's
business date; insert its lines (marked prepared); insert a capture operation with `amount = total` and
`authorizedAmount = hold`. The existing payment worker captures it; ledger, POS sale (plus POS handoff) or close-out
follow from the existing capture path. A declined or unknown capture stays visible: reconciliation reports
`tab_capture_failed` as an error (drinks were served against a hold that was not captured).

## Partial capture

- Simulator: a capture may be for less than the hold when `params.authorizedAmount` equals the held amount. It records
  the captured amount; refunds are limited to it.
- Square (sandbox): before `complete`, `UpdatePayment` lowers `amount_money` to the tab total (needs the payment's
  `EDIT_AMOUNT_DOWN` capability). **Not verified against Square**; wallets may not allow it. Tab holds ask Square to keep
  the hold until auto-close plus six hours.

## Push

Standard Web Push (RFC 8030/8291/8292) implemented with `node:crypto`: VAPID keys are generated once and stored in the
app database; payloads are encrypted (aes128gcm). Endpoints are only accepted on the known browser push services, so a
subscription cannot make the server call an arbitrary host. Demo mode never sends pushes. On iPhone, Web Push needs the app
added to the Home Screen; the in-app banner covers everyone else.

## Not in scope

Splitting a tab, transferring a tab between guests, tabs without a phone, Toast direct writes, card-present holds.
