# Tab strategy: room on the card, à la carte, and the POS

Status: proposal for the user to decide. Nothing here is built yet beyond the "ask the guest for more room" step that shipped with this note.

## The problem

A tab hands drinks over before the money is captured. The approved rule (AGENTS.md, 2026-12-10) is that the whole tab, at a 25% tip, must fit inside a confirmed hold on the guest's card. When the next drink doesn't fit, something has to give:

- today (shipped with this note) the bartender taps "Ask guest for room", the guest gets a push and taps "Approve more room", and a bigger hold replaces the old one;
- that works, but it needs the guest to pick up their phone mid-night, and a guest who has wandered off stalls the bartender.

The user asked whether we can charge à la carte, or open the tab through the POS.

## What the providers allow (checked 2026-12-10)

- **Raising a hold.** Square's UpdatePayment can raise an authorized amount only a little (it answers `AMOUNT_TOO_HIGH`; the limit is not published). Square's own advice for big tabs is to close and pre-authorize again. Sources: https://developer.squareup.com/docs/payments-api/update-payments, https://developer.squareup.com/forums/t/terminal-api-updatepayment-returns-amount-too-high-when-increasing-1-apple-pay-authorization-to-2-15/28548, https://squareup.com/help/article/8078-bar-tab-and-pre-authorization-troubleshooting
- **Card on file.** Square can store a card (Cards API) when the guest explicitly agrees, and then we can place new holds on it without the guest. Apple Pay and Google Pay payments cannot be stored as cards. Square's App Marketplace rules require clear consent text and a way to remove the card. Merchant-initiated charges on stored cards may not work in the sandbox, so this needs a real-card check before launch. Sources: https://developer.squareup.com/docs/cards-api/overview, https://developer.squareup.com/docs/web-payments/charge-and-store-cards, https://developer.squareup.com/docs/app-marketplace/requirements/cards-on-file
- **Toast.** Creating orders or checks and posting payments needs Toast partner or custom-integration access. Standard API access is read-only, which we already use to read checks. Toast has no public API to place a card hold through Toast's own processor. Sources: https://doc.toasttab.com/doc/devguide/apiCreatingOrders.html, https://doc.toasttab.com/doc/devguide/portalOrdersApiOverview.html
- **Square POS.** If a venue runs Square for Restaurants, the Square Orders API is open to us: Rounds could put the tab's drinks onto a Square order the bartender sees on their Square terminal, on the same processor that holds the card.

## The options

### A. Card on file with automatic top-ups (recommended)

1. **Open:** the guest opens a tab with a card and ticks "Save this card for this tab". Rounds stores the card and places the first hold. The screen says "A hold is placed on your card" and no amount.
2. **Out of room:** when a drink won't fit, Rounds places a new hold on the saved card by itself and tells the guest ("We added room to your tab"). First it tries a small UpdatePayment raise; if Square refuses, it places a second hold. The drink goes on once that hold is confirmed, usually in a second or two. The bartender sees "Adding room…", not a refusal.
3. **Declined or Apple Pay:** if the saved card declines, or the tab was opened with Apple Pay or Google Pay (which can't be saved), we fall back to today's flow: the guest is asked on their phone.
4. **Close:** capture the tab total across the holds, oldest first, and release what is left. Most tabs fit one hold, so they become one charge. A big night can become two lines on the statement.
5. **After the tab:** the saved card is deleted when the tab closes, unless the guest chooses to keep it.

- **Rule kept:** every drink still fits inside confirmed holds; nothing is charged without capture.
- **Cost:** a top-up is a hold, not a fee; a fee is paid only on captured payments.
- **Work:** Cards API plus consent text and removal, holds per tab (a list instead of one), capture across holds, top-up worker with the usual operation keys, and the fallback. Needs a real-card check because the sandbox may not do merchant-initiated holds.

### B. À la carte: one charge per round on a saved card

The guest saves a card once. Each round is charged on that card when the bartender scans, and the drink is handed over once the charge is confirmed, exactly like today's per-round orders but with no checkout screen.

- **Pros:** no holds, no limit, no tip-cap math. It follows the original "capture before release" rule.
- **Cons:** one statement line and one fixed fee per round (about 30¢ each on card-not-present payments, so six rounds cost six fees instead of one). The tip is set per round, not at the end. Apple Pay can't be saved, so those guests confirm each round with a tap.
- **Fit:** good for quick bars; weaker for a long evening.

### C. POS-linked tab

The bartender rings drinks in the POS as usual, on a check named with the guest's tab word. Rounds reads the check and captures its total from the guest's hold at close.

- **Pros:** no double entry; the POS stays the record.
- **Cons:** it doesn't remove the hold limit, because money still has to be held somewhere. On Toast it needs partner access to open checks and post the payment; without it, the bartender closes the check by hand with the "Rounds" tender. On Square POS it can be built now.
- **Fit:** the right second step once a venue is live, combined with A.

### D. Small hold, charge at close (what most bars do)

Hold a small amount, pour freely, charge the full total at close and accept that some cards decline.

- **Cons:** this breaks the approved rule (the tab must fit inside a confirmed hold) and needs your explicit approval. I don't recommend it.

## Recommendation

Build **A**, keep today's "ask the guest" as its fallback, and plan **C** for the first venue: on Square POS directly, on Toast once partner access is granted.

Offer **B** as an "express" mode if venues ask for it.

## Tests A would need first

- A top-up only puts the drink on after its hold is confirmed; a lost answer keeps the drink refused and the top-up unknown, and a retry reuses the same key.
- A tab never has more than one top-up in flight; two bartenders adding drinks at once produce one top-up.
- Close captures exactly the total across holds, oldest first, never more than any hold, and releases the rest.
- A declined top-up falls back to asking the guest; an Apple Pay tab never tries to store a card.
- The saved card is deleted when the tab closes unless the guest kept it; the venue boundary holds for stored cards.
- Live mode: merchant-initiated holds checked with a real card before launch.
