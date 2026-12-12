# Bartender app strategy (2026-12-11)

Status: proposal for the owner. Nothing here is built yet. Live payments stay off; every money rule in `AGENTS.md`,
`docs/PAYMENT_STATE_MACHINE.md` and the bar-tabs design (T1–T11, S1–S7) stays as it is.

The owner: "the functionality of the bartender app needs to be extensively strategized. we need this to serve as a tool
to make the bartenders life as easy as possible. the UI needs to reflect this." This document folds in the earlier asks:
a better by-drink queue for batching under bad conditions, "by round" renamed "by customer" with an easy toggle, other
bartenders' queues moved off the main screen, a History tab with undo and manager-set permissions, a full-screen
scanner tuned for bad conditions, and the bartender side of manager dispute permissions. The demo it has to win is a
college bar where about 80% of guests order the same 10 drinks.

Markers used below: **[exists]** is built today; **[front end]** needs only `public/` changes; **[new server]** needs a
new route, state, column or rule in `src/`, with tests written first.

---

> **Changed on 2026-12-12 (user: "Do all", the bartender ease pass).** Four rules in this document moved: a tap on a By drink tile marks one drink made (the batch sheet opens from the strip under the drink); Undo is also on the "made" message for five seconds, with History still asking first; a ready round read from the guest's QR is handed off after a 2.2-second count unless "Wrong guest" is tapped (typed look-ups and the Hand off button still ask); and tiles keep the order they arrived in. See "Bartender ease pass" in [PROJECT_STATUS.md](../../PROJECT_STATUS.md).

## 1. Where we are today

What the bartender gets now (from `public/app.js` `bartenderWorkspace`, `claimPanel`, `ticket`, `groupedDrinks`,
`tabsBoard`, `scanPickup`; `src/domain.mjs` `claim`, `prepare`, `serve`, `reportIssue`, `resumeService`, `transfer`,
tab methods):

- **Three lanes: New, Making, Tabs.** On a phone (under 900 px) one lane at a time with a bottom bar
  New · Scan · Making · Tabs. From 900 px, New is a fixed 340–400 px column beside Making or Tabs.
- **New** holds a 112 px "Scan guest QR" button, the guests' tab drink requests, "Rounds to claim" (big tips first,
  then oldest) and a code-word / last-name search.
- **Claim = charge.** Tapping a waiting round opens a sheet: the drinks, the ID box (unless the bar checks IDs at the
  door), then "Claim & capture payment". The server moves the round to `capture_requested` and captures. Drinks are shown as makeable
  only once the capture is `capture_confirmed`; anything else lands under "Orders on hold".
- **Making** has a "By round / By drink" switch (default By round, not remembered across reloads).
  - By round: one card per round. Each drink is a 64 px row; tap to mark made, tap again to undo. Then **All made**,
    then **Hand off** ("Mark handed off", with the ID box again unless door mode). Report issue and Transfer sit under More.
  - By drink: one card per drink+modifier, then one row per round underneath. No big count, no "make these N"
    action, and ready rounds pile up below as full tickets. On a busy night this is a long scroll of small identical
    rows, which is why it feels bad.
- **The top strip** of every lane is "Bartender A's queue" and, in the local and demo builds, a Bartender A / Bartender
  B switch. That is the "other bartender's queue", and it sits in the most valuable space on the screen.
- **Scanner:** a dialog with a camera box, decoding every 300 ms (Vision in the iPhone app, BarcodeDetector on
  Chrome, jsQR elsewhere, both polarities). After 8 s it suggests brightness; "Type the code instead" drops into the
  search. A haptic and sound fire on a hit (`cue('scan')`). No torch. One scan per opening.
  - A scanned round already claimed, **even by you**, only says "Bartender A already claimed this order". Scanning
    cannot be used to find your own ready round at hand-off.
- **Tabs:** requests first (Poured / Can't make it), search, open tabs; inside a tab a grid of the 8 most popular
  drinks, the tab's lines and the close button. A bartender can remove a drink within 10 minutes of adding or pouring
  it; after that only a manager can **[exists]**.
- **No bartender history.** Once handed off, a round leaves the screen. Only managers have "Orders & refunds" and
  `/api/order-history`. The bartender's device already receives every order of the last 18 hours
  (`listOrders`, `staffListWindow`), so a History view needs no new read route to start.
- **Roles are two: bartender and manager** (plus the owner). No per-person permissions. Today:
  - bartender only: claim, mark made, hand off, report issue (all on rounds they own);
  - bartender (owner of the round) or manager: resume, transfer (transfer also needs the bar's `allowTransfers`);
  - manager only: refund, cancel a waiting round, 86 an item (`setItemAvailability`), older history, settings;
  - bartender or manager: everything on tabs (add, pour, decline, ask to close, close), removal limited as above.
- **Good bones to keep:** 56–64 px targets (measured by `bar-lanes.spec`), bottom sheets on phones, identity as colour +
  word + number, the screen kept awake, sounds and haptics per moment, unknown payments shown blocked, version-fenced
  writes, an event row for every change.

---

## 2. A bartender's shift, and the conditions

**Open (30–60 min before doors).** Sign in (with Face ID once passkeys land, owner 2026-12-11: no password typed at the bar), set the phone on the bar mat or the iPad on its mount, check what is 86'd,
check the scanner works, see who else is on. Few orders.

**Rush (22:00–01:00 at a college bar).** Orders arrive faster than drinks get made. Most are the same ten drinks.
The bartender wants to look once, pour six vodka sodas in a row, and hand them to four people pushing at the rail
holding up phones. Every second spent reading or scrolling is a drink not made.

**Lulls.** Time to fix things: a drink that was rung wrong, a guest who says they never got their round, a held round,
a tab that needs room. This is when History and undo get used.

**Last call.** Tabs get the push, guests pick tips, some walk out. Bartenders close tabs, chase walk-outs, finish the
last rounds.

**Close.** Hand off or transfer anything left, see "my night" (rounds, drinks, tabs, tips), sign out. The manager
does the money close-out on their own screen.

**Conditions the screen must survive:**
- dark room, coloured light, glare from back-bar lights on a glossy screen;
- loud: sound cues are a bonus, never the only signal;
- wet or sticky fingers (touch misreads, swipes misfire), often one hand holding a glass or a shaker;
- the device lying flat on a bar mat or mounted at chest height, seen from a metre away;
- two or three bartenders working one well, each with their own phone, sharing one pool of waiting rounds;
- constant interruptions: a guest shouting, a manager asking, a spill; the screen must say where they left off;
- the guest's phone: cracked, dim, dark mode, held at an angle, a screenshot, 2% battery.

---

## 3. Jobs, ranked by frequency × pain

Scores are 1–5 for how often in a rush and how painful today; rank = product.

| # | Job | Freq | Pain now | Rank | Why it hurts today |
|---|---|---|---|---|---|
| 1 | See what to make next and batch identical drinks | 5 | 5 | 25 | By drink is a long list of rows, no counts, no "made N" |
| 2 | Hand the round to the right person | 5 | 4 | 20 | Find the card by eye; scanning your own ready round fails |
| 3 | Scan a guest QR in bad light | 5 | 3 | 15 | Small camera box, no torch, one scan per open |
| 4 | Claim the next round | 4 | 3 | 12 | Lives on another lane; on phones, a lane switch per claim |
| 5 | Find an order with no QR | 3 | 3 | 9 | Keyboard typing in the rush |
| 6 | Pour tab requests / ring drinks on a tab | 3 | 3 | 9 | Separate lane; requests can't be batched with rounds |
| 7 | Fix a mistake (wrong tick, wrong hand-off, wrong drink) | 2 | 4 | 8 | Ticks undo; hand-off has no undo; no history to find it |
| 8 | 86 an item | 1 | 4 | 4 | Manager only; bartender knows first when the keg blows |
| 9 | Comp or refund within limits | 1 | 4 | 4 | Manager only, typed dollar amounts |
| 10 | Guest dispute ("I never got it") | 1 | 4 | 4 | No timeline of who did what, when |
| 11 | End-of-shift close | 1 | 2 | 2 | No "my night" view, no list of what's left |

The first four jobs are the rush. They decide the layout. Jobs 7–10 decide History and permissions.

---

## 4. Design principles for the bar screen

1. **One primary action per state, in the thumb zone.** Each tile, card and sheet has one bright button at the bottom.
   Secondary actions live under More or in History.
2. **Huge targets.** 56 px minimum, 64–72 px for primary buttons, 12 px between neighbours. Whole rows and tiles are
   the button. Taps, not swipes, not long presses.
3. **Glanceable counts.** The number of drinks is the biggest thing on a drink tile (48 px); the colour/number/word is
   the biggest thing on a guest card. Readable at arm's length on a bar mat.
4. **Colour + shape + word, never colour alone.** Order colours keep their word ("BLUE"); states have a fixed icon
   and shape (a solid tick for made, a hollow ring for to-make, a red stripe and "Payment checking" for blocked).
5. **No typing in the rush.** Search uses a numeric keypad and colour chips first; the keyboard is a fallback.
6. **Every reversible action is undoable for a few seconds, on the screen where it happened.** An undo bar appears at
   the bottom for 8 s (longer windows live in History). Undo is a new server action with its own event; it never
   deletes history.
7. **Money actions are never "undo".** A capture can't be undone. Giving money back is a refund: a new operation with
   its own key, its own confirm sheet and its own permission.
8. **The server is the source of truth.** The screen shows what the server last said; a tap shows "Sending…" until the
   answer, then the new state. Unknown outcomes show as unknown, stay on screen and block drinks.
9. **The screen remembers where you were.** The chosen tab and By drink / By customer stick per bartender on that
   device; an interruption never resets the view.
10. **Mine first.** The main screen shows my work and the shared waiting pool. Other bartenders' work is one tap away,
    not on the main screen.

---

## 5. Screen structure

### Primary tabs (bottom bar on phones, top bar on iPad)

| Tab | What it answers | Badge |
|---|---|---|
| **Make** | What do I pour next? (my captured drinks, plus the waiting pool strip) | drinks left to make |
| **Ready** | Who do I hand to? (my rounds with every drink made) | rounds ready |
| **Scan** (raised centre button, not a tab) | Who is this guest and what do they need? | — |
| **Tabs** | Open tabs and drink requests (only when tabs are on) | requests waiting |
| **History** | What happened tonight, and fix it | — |

"Ready" is used as the tab name because five slots at 390 px leave about 70 px each; the button on the card stays
**Hand off** as today.

**Secondary (one tap from a "Bar" button in the top-right corner, a sheet):**
- **Team:** who is on, each bartender's count of rounds and drinks, how long their oldest has waited. Read-only for a
  bartender; take-over/transfer for whoever has the permission. This replaces the Bartender A/B strip.
- **86 list:** what is off tonight; 86 / back on, for whoever has the permission.
- **My night:** rounds handed off, drinks made, tabs closed, tips on tabs I poured, what I still hold.
- **Settings for me:** sounds, haptics, big text, left-handed layout (mirrors the stepper and the undo bar).

The waiting pool ("New" today) moves into Make as a strip, so claiming no longer costs a lane switch on a phone.

### Phone, 390 px: Make, By drink (the college-bar default)

```
┌──────────────────────────────────────────┐
│ ● Live · O’Connor’s                [Bar] │  40 px; the bar's name always shown
├──────────────────────────────────────────┤
│ 7 waiting · oldest 3:20    [ Claim next ]│  64 px strip; tap the count = list
├──────────────────────────────────────────┤
│ [■ BY DRINK      |   by customer      ]  │  64 px two-position switch
├──────────────────────────────────────────┤
│ ⚠ CORAL 31 · Payment checking. Don't make│  blocked rounds pinned, red stripe
├────────────────────┬─────────────────────┤
│  6                 │  4                  │  tiles 2 across, ≥120 px tall
│  Vodka soda        │  Bud Light · can    │  count 48 px, name 20 px
│  ▬▬▬▬▬▭ 2:40       │  ▬▬▭ 1:10           │  age bar: grey→amber→red + time
├────────────────────┼─────────────────────┤
│  2   ◆ LIME        │  3                  │  modifier = its own tile, ◆ badge
│  Vodka soda        │  Rum & Coke         │
├────────────────────┴─────────────────────┤
│  … more tiles, oldest first …            │
├──────────────────────────────────────────┤
│ 3 rounds ready to hand off          ›    │  sticky, 56 px, opens Ready
├──────────────────────────────────────────┤
│ Make 15 │ Ready 3 │ (◉ SCAN) │ Tabs 2 │ History │  64 px, Scan raised
└──────────────────────────────────────────┘
```

### Phone, 390 px: Make, By customer

```
│ [  by drink      | ■ BY CUSTOMER     ]   │
├──────────────────────────────────────────┤
│▌BLUE 27  TIGER          Smith, Jo   More │  identity 72 px
│▌ ○ Vodka soda                            │  64 px rows, tap = made
│▌ ● Vodka soda                    (made)  │
│▌ ○ Bud Light · can                       │
│▌ [          All made (2)            ]    │  64 px, one primary
├──────────────────────────────────────────┤
│▌GREEN 33 BISON           Patel           │
│▌ …                                       │
```

This is today's ticket with the label changed. Switching between the two views keeps the scroll anchored on the same
round or drink so the bartender doesn't lose their place.

### Phone, 390 px: Ready

```
│ Ready · 3                     [ Scan ◉ ] │
├──────────────────────────────────────────┤
│█ BLUE 27        TIGER                    │  colour band full width
│█ Smith, Jo · 3 drinks · ready 0:40       │  last name 24 px
│█ [            Hand off              ]    │  72 px
├──────────────────────────────────────────┤
│█ CORAL 12       RAVEN       ★ Big tip    │
│█ …                                       │
```

Hand off opens today's bottom sheet (ID row unless door mode, then "Mark handed off"). After the tap: an undo bar
"Handed BLUE 27 to Smith · Undo" for 8 s (needs the undo route in §7, Phase 2).

### Phone, 390 px: Tabs and History

Tabs keeps today's board (requests, search, tab detail with the pour grid). History is in §7.

### iPad and desktop

- **820 px portrait:** same as the phone, but tiles go 3 across and the bottom bar labels get room.
- **1024 px landscape and up:** two columns. The left column is Make (switch, tiles or cards). The right column
  (360 px) stacks Ready on top and the waiting pool under it. Tabs and History are full-width screens from the top bar.
  Scan is a large button in the top bar's right end, always visible.

```
┌ Make 15 │ Ready 3 │ Tabs 2 │ History ─────────────────── [Bar] [ ◉ SCAN ] ┐
│ [■ BY DRINK | by customer]                       │ READY (3)               │
│ ┌──────────┐ ┌──────────┐ ┌──────────┐           │ █ BLUE 27 TIGER  Smith  │
│ │ 6        │ │ 4        │ │ 3        │           │ █ [   Hand off      ]   │
│ │Vodka soda│ │Bud Light │ │Rum & Coke│           │ █ CORAL 12 RAVEN  Lee   │
│ └──────────┘ └──────────┘ └──────────┘           │ ─────────────────────── │
│ ┌──────────┐ ┌──────────┐ …                      │ WAITING (7) [Claim next]│
│ │2 ◆ LIME  │ │ 2        │                        │ ▌GREEN 40 · 2 drinks    │
│ └──────────┘ └──────────┘                        │ ▌LILAC 41 · 1 drink     │
└──────────────────────────────────────────────────┴─────────────────────────┘
```

### States every screen must handle

- **Empty:** Make with nothing: "Nothing to make." plus the waiting strip's Claim next as the big button. Ready empty:
  the tab hides its badge; the screen says "Nobody waiting for a hand-off."
- **Rush:** no layout change; tiles grow their count, the age bar turns amber at 3 min and red at 6 min (per-bar
  thresholds later). Sounds are rate-limited (today: one new-order cue per 5 s).
- **Payment checking / failed:** the round is pinned at the top of Make with a red stripe, "Payment checking. Don't
  make." Its drinks never appear in a tile. When it confirms, it moves into the tiles; if it fails, it shows "Not
  charged. Closed." and leaves after the bartender taps OK.
- **Offline:** a full-width amber bar "Offline. Showing what the server last said." All money actions are disabled
  (`prohibited()` today); ticks are disabled too, because they are server writes.
- **Sent, no answer yet:** the tapped tile or button shows "Sending…"; a lost answer shows "Checking…" and retries the
  same request (same version; tab adds already reuse their idempotency key).
- **Paused by the manager:** the waiting strip says "Claims paused" and Claim next is disabled; making and hand-offs
  continue.

---

## 6. The Make tab in detail

### By drink: tiles and batches

**Grouping.** A tile is one menu item plus one modifier (today's key `[itemId, modifier]`), so "Vodka soda" and
"Vodka soda, lime" are separate tiles that sit next to each other, the modifier one marked with a ◆ badge and the
modifier word in caps. Different recipes are never merged. Only my drinks on `capture_confirmed` rounds in `preparing`
count. Each order line is one drink (the server stores quantity 1 per line), so a count is a count of lines.

**Order of tiles.** Oldest waiting drink first (fair to guests); a tie goes to the bigger count. The order doesn't
jump while the bartender is looking: a re-sort happens only when a tile empties or on the next screen visit.

**The tile.** Count (48 px), name (20 px), modifier badge, an age bar with the oldest wait. Tap anywhere opens the
batch sheet. There is no "mark one made" on the tile itself: a wet mis-tap would tick the wrong round.

**The batch sheet:**

```
┌──────────────────────────────────────────┐
│ Vodka soda                    6 to make  │
│ ▌BLUE 27  Tiger · Smith             × 2  │  who it's for, oldest first
│ ▌CORAL 31 Raven · Lee               × 1  │
│ ▌GREEN 33 Bison · Patel             × 3  │
│ +2 new came in · Add to batch            │  not merged silently
│                                          │
│   [ − ]        Made  6          [ + ]    │  72 px stepper, starts at all
│ [            Made 6  ✓               ]   │  72 px primary
└──────────────────────────────────────────┘
```

- **Batch lock.** Opening the sheet freezes its member lines (the line ids are held on the device). Drinks that arrive
  while it's open show as "+2 new came in · Add to batch"; nothing changes under the bartender's thumb (the master
  spec's batch-locking rule).
- **Made N.** The stepper starts at the full count. Lowering it marks the oldest N first, so a bartender who poured
  five of six taps − once. Made sends one `prepare` call per line on each round's latest version **[exists: route]**.
  The device sends them one after another, as All made does today. A later option is one batch route that runs each
  line in its own fenced transaction and returns a result per line **[new server, optional]**; the per-line client
  loop is enough for Phase 1.
- **Partial failure.** If a line fails (the round was transferred, a refund froze it), the sheet stays open and lists
  it: "CORAL 31 changed. Not marked." The others stay marked.
- **After Made.** An undo bar for 8 s: "6 Vodka soda made · Undo" (sends `prepared: false` for exactly those lines;
  **[exists: route]**). Rounds that just became fully made go to Ready, and the sticky "N ready to hand off" bar
  pulses once.
- **Waiting hint.** A tile can show a small "+4 waiting" when unclaimed rounds also contain that drink, so a bartender
  knows to claim before pouring. Those drinks are never counted in the tile, and nothing can be made before its round's
  capture is confirmed.
- **Tab requests in tiles (Phase 2).** A guest's tab request for the same drink can join the tile with a TAB marker.
  Its "made" is a **Poured** (`pourTabRequest`, which records `poured_by` for the tip rule S5); its undo is the
  existing remove-within-10-minutes. The ID check still happens per guest (or door mode), so tab requests from a guest
  not yet checked open the ID row first.

### By customer

Today's ticket, renamed. One card per round; drink rows tap to made / unmade; one button: **All made**, then
**Hand off**. Report issue and Transfer stay under More.

### The switch

A two-position switch 64 px tall, full width, the selected side filled. It is remembered per bartender on that device.
The default comes from a bar preference (§10 question 5); the proposal is By drink for bars with a short menu, which is
the college-bar demo.

### Claiming and shared pools, without showing other queues

- **One shared waiting pool.** Every bartender sees the same waiting rounds (big tips first, then oldest, as today).
  The server gives each round to one claimer: claims are version-fenced, and a second claimer gets "Taken by Sam"
  and the list refreshes.
- **Claim next.** The strip's button opens the claim sheet for the top round. It is still one round per claim: the ID
  row (unless door mode), then "Claim & capture payment" (shortened to "Claim & charge" on the new sheet). Each claim is its own capture **[exists]**. The sheet then offers
  "Claim next" again at the same spot, so three claims are six taps without moving the thumb.
- **Capacity.** The server's per-bartender workload limit (`capacitySeconds`) still applies; when full, Claim next says
  "You're full. Finish a round first."
- **Batch claim** ("claim the next 3") is in the open questions: each would still be its own capture and its own
  operation key, but a batch claim means ticking the ID box for guests who aren't standing there.
- **Other bartenders.** Not on the main screen. The Bar sheet's Team view lists them with counts. Transfer stays under
  More on the card and needs the permission in §8.

---

## 7. The scanner

### Full screen

Scan opens a full-screen camera view (no dialog chrome): the video fills the screen, a large square reticle in the
upper middle, and four controls at the bottom within thumb reach.

```
┌──────────────────────────────────────────┐
│ ✕ Close                        ⚡ Torch  │  56 px each
│                                          │
│          ┌────────────────────┐          │
│          │                    │          │  camera fills the screen
│          │      reticle       │          │
│          └────────────────────┘          │
│    Hold the guest's phone a hand away    │  changes after 4 s / 8 s
│                                          │
│ [ Keep scanning ]                        │  stays open for the next guest
│ [ 123 Number ]           [ Aa Last name ]│  64 px each
└──────────────────────────────────────────┘
```

### Getting more reads in bad conditions

| Problem | Today | Proposal | Marker |
|---|---|---|---|
| Too slow | 300 ms timer | Decode on each video frame (`requestVideoFrameCallback`, timer fallback), skip a frame while busy | [front end] |
| Small QR in a big frame | whole frame scaled to 720 px (jsQR) | Alternate whole-frame and centre-crop passes; the crop at full resolution | [front end] |
| Blurry | browser default | Ask for 1920×1080 and continuous focus where `getCapabilities()` offers it; tap-to-focus where supported | [front end] |
| Dark bar | nothing | Torch button where the track offers `torch` (Android Chrome). iPhone app: a native torch method in `RoundsDevice` | [front end] / [new native] |
| Glare on the guest's phone | "turn your brightness up" after 8 s | After 4 s: "Tilt their phone"; after 8 s: "Brightness up". The guest's pickup screen already goes full brightness in the app and stays awake | [front end] |
| Dark-mode or inverted QR | both polarities read | keep | [exists] |
| Dense QR | link with a 36-character id and a token | Later: a short pickup code the server resolves, so the QR has fewer, bigger squares | [new server] |
| A miss is silent | warning sound on a wrong code | Keep; add a distinct sound and haptic for "not this bar / not paid" | [front end] |

**Hit feedback, on both phones (owner, 2026-12-11).** On a read the bar device gives a heavy haptic and a new sound, a
beer-glass "clink" (replacing today's two-note `cue('scan')`), plus a green flash of the reticle, then the result sheet
slides up over the camera. The guest's phone clinks and buzzes too: it learns of the claim from its live order refresh (or
the push notice in the app) and plays the same clink with a haptic, so both people know the scan landed. A miss and a
wrong-bar code have their own sound and pattern. With Keep scanning on, closing the sheet goes back to
the camera, so a bartender can work through five guests at the rail.

### What a scan opens

The device decides from the order it already has, then the server checks again on the action.

| What the QR is | What opens | Server rule behind it |
|---|---|---|
| A waiting round at this bar | Claim sheet (ID row, Claim & charge) | `claim`: authorized, unclaimed, not expired, pickup token matches |
| My round, all made | **Hand-off sheet** directly (new behaviour) | `serve`: owner, captured, ready, ID unless door |
| My round, still being made | Make, By customer, scrolled to it and highlighted | — |
| Someone else's round | "Sam has this round" + Transfer to me if allowed | `transfer`: permission in §8 |
| Already handed off | "Handed off at 23:42 by you" + Open in History | — |
| A round with payment checking or failed | Red sheet: "Payment checking. Don't make." | capture unknown blocks drinks |
| A round not paid yet (authorization pending, failed or expired) | "Not paid. Ask the guest to check their phone." Nothing to claim | `claim` refuses anything but `authorization_confirmed` |
| A tab | That tab | `listTabs` scoped to the venue |
| A Rounds code not found here | "Not an order at this bar." | Orders and tabs are venue-scoped on the server |
| Any other QR | "Not a Rounds code" after 3 reads (exists) | — |

Today a scan of an order the bartender already owns is reported as "already claimed". Phase 1 fixes that in the
front end; no server change.

### The guest's side of the scan (owner, 2026-12-11)

The pickup code floats: a button fixed above the bottom edge on every guest screen opens it from anywhere in one tap.
Opened, the QR fills the width of the screen edge to edge in a white quiet zone (the biggest square the phone allows),
with the colour, number and code word beside it for the keypad fallback. The screen goes to full brightness and stays
awake while it is open (the app already does both), dark mode is ignored for the code, and the bar's name sits above it
in large type so a guest at the wrong bar sees it at once. A later step shortens the QR payload so the code has fewer,
bigger squares.

### The bar's name on every screen (multi-bar safety)

The bar's name is always in the bartender header and on every claim, hand-off and refund sheet, and a code from another
bar is refused by name ("this round is for O’Connor’s") before anything is looked up
(docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md).

### Manual fallback without typing

**123 Number** opens a big keypad (3×4 keys, 72 px) with the five order colours as chips above it. Matches update
after each digit, showing identity cards for open orders whose number ends with what was typed (order numbers keep
growing, so the last digits are what the guest reads out). Tap the right card. **Aa Last name** opens today's search
with the keyboard, which keeps typo tolerance. Both work when the camera is refused or unavailable (today's
`fallBack` path lands here).

---

## 8. History and undo

### What History lists

- Tonight, newest first: rounds I claimed, handed off, held, or transferred; tabs I poured on or closed; rounds that
  were cancelled or expired, so "they say they paid" can be answered. Default filter **Mine**; **Whole bar** with the
  permission.
- Phase 1 uses the orders and tabs the device already has (the server's 18-hour staff list) **[front end]**. Older
  nights stay manager-only (`/api/order-history`).
- Search with the same keypad and last-name options as the scanner.
- Each row: time, identity, last name, what happened ("Handed off", "Tab closed $48.20", "Held: guest not at
  pickup"), payment chip (Paid, Payment checking, Refunded $12) and POS chip.

```
│ History · tonight         [■ Mine | Whole bar] │
│ [ 123 ]  [ Aa ]                                │
│ 23:42 ▌BLUE 27 Tiger · Smith    Handed off     │
│       3 drinks · $34.12 · Paid                 │
│       [ Undo hand-off · 1:20 left ]            │
│ 23:30 ▌CORAL 12 Raven · Lee     Tab closed     │
│       $48.20 · Paid                            │
│ 23:05 ▌GREEN 9 Delta · Ruiz     Held           │
│       Guest not at pickup  [ Resume ]          │
```

Tapping a row opens a detail sheet: the drinks, the money breakdown, and a **timeline** from the event journal (who
claimed, captured, made, handed off, transferred, refunded, with times). Reading the timeline needs a venue-scoped,
permission-checked route, `GET /api/orders/:id/events` **[new server]**.

### What can be undone, and how

| Mistake | Undo | Rule | Marker |
|---|---|---|---|
| Ticked a drink made | Tap it again, or Undo on the bar | `prepare` with `prepared: false`, owner, round still preparing/ready | [exists] |
| "Made 6" on the wrong batch | Undo bar for 8 s | same, per line | [front end] |
| Handed off the wrong round | Undo hand-off, on the bar for 8 s and in History until the window ends (proposed 2 min) | New `POST /api/orders/:id/unserve`: owner (or permission), version-fenced, within the window, captured with no refund pending or unknown, guest has not confirmed receipt, not in an issued close-out. Back to `ready`, `closed_at` cleared, event `round_unserved` | [new server] |
| Transferred to the wrong person | Transfer back | `transfer`, fenced, needs the receiver's capacity | [exists] |
| Held a round by mistake | Resume | `resumeService` | [exists] |
| Added/poured the wrong drink on a tab | Remove (bartender within 10 min, manager after) | `removeTabLine`; the line is kept and marked removed (T11) | [exists] |
| Said "Can't make it" by mistake | Not undoable: the guest was told and nothing was charged; the guest orders again, or the bartender adds the drink when pouring | Lines are never restored (T11) | — |
| Claimed the wrong round | Not undoable: claiming captured the money. A refund (below) | One capture per order (`singular_payment_operation`) | — |
| Closed a tab too early / wrong tip | Not undoable: the capture ran. A partial refund | T2–T4 | — |

**Undo hand-off and the POS.** For bars on the per-order POS route, `serve` queues the POS sale at once. To keep undo
honest, that POS item should be held until the undo window ends (an `available_at` on the outbox row), and `unserve`
cancels it if it hasn't gone. Bars on the Toast close-out route are unaffected until the close-out is issued
**[new server]**.

### What undo can never do

- Un-capture. There is no route from `capture_confirmed` back to an authorization, and there will not be one.
- Delete history. Every undo is a new event with the actor, the version and the reason; the original event stays.
- Reuse a refund. Each refund is its own operation with its own key, persisted before it's sent; a retry reuses that
  key and amount (today's `state.refunds` client store and the server's `client_key` check).
- Release drinks. Undo hand-off puts a round back to `ready`; it never moves a round with an unresolved payment.

### Refunds and comps from History

- **Refund a drink** picks lines from the round; the server computes the amount in cents (the line, its tax and its
  share of the tip, by the same rounding as checkout) **[new server]**, so nobody types dollars in the rush. **Refund
  an amount** stays for odd cases. The existing caps hold: confirmed plus pending refunds never exceed the capture, and
  one refund at a time.
- A refund of a served round keeps Rounds' fee (the owner's rule of 2026-12-11), and a refund of a payment from the
  bar's previous Square account is refused up front (`refund_other_account`), as today.
- **Comp** is not a separate money path: before capture, the manager's cancel voids the authorization; after capture,
  a comp is a refund with reason "Comp". Free drinks rung at the bar stay outside Rounds.

### Audit

Undo, refunds, approvals and permission changes all write events (actor, version, reason, and for approvals the
requester and the approver). The manager's History shows them; disputes are answered from the timeline.

---

## 9. Permissions

### Model

Keep the two roles. Add **grants per staff member**, set by a manager (or the owner) in Staff, each a yes/no and some
with a cents limit. A **Lead** preset is a one-tap bundle of grants, not a new role, so the `staff.role` check stays
`bartender | manager`. Storage: a `staff_grants(venue_id, user_id, grant, limit_cents, set_by, set_at)` table, with
every change journaled **[new server]**. Every check is on the server inside the same transaction as the action; the
screen only hides what the server would refuse.

### Actions × defaults

| Action | Today | Bartender | Lead preset | Manager | Grantable | Limit |
|---|---|---|---|---|---|---|
| Claim & charge, make, hand off, hold | bartender | ✓ | ✓ | (works as a bartender) | — | — |
| Undo own hand-off in the window | — | ✓ | ✓ | ✓ any | — | 2 min |
| Undo someone else's hand-off | — | — | ✓ | ✓ | ✓ | 2 min |
| Resume a held round | owner or manager | own | any | any | ✓ | — |
| Transfer my round | owner, if `allowTransfers` | per bar | ✓ | ✓ | (bar pref) | — |
| Take over another's round | manager | — | ✓ | ✓ | ✓ | — |
| See Team (others' queues) | — | read | ✓ | ✓ | — | — |
| History: mine tonight | — | ✓ | ✓ | ✓ | — | — |
| History: whole bar tonight | — | — | ✓ | ✓ | ✓ | — |
| History: older nights | manager | — | — | ✓ | — | — |
| Cancel a waiting round (void) | manager, guest | — | ✓ | ✓ | ✓ | — |
| 86 / un-86 an item | manager | — | ✓ | ✓ | ✓ | — |
| Tab: add, pour, decline, ask, close | bartender | ✓ | ✓ | ✓ | — | — |
| Tab: remove a drink after 10 min | manager | — | ✓ | ✓ | ✓ | — |
| Walk-out close at 25% | bartender (bar pref) | ✓ | ✓ | ✓ | (bar pref) | — |
| Refund / comp | manager | — | ✓ | ✓ | ✓ | per order $15, per shift $50 (proposed) |
| Refund above the limit | manager | ask | ask | ✓ | — | — |
| Pause claims | manager | — | ✓ | ✓ | ✓ | — |

Limits are checked on the server in cents: per order (the refund's amount) and per shift (the sum of this person's
refunds on the business date, pending included, read in the same `BEGIN IMMEDIATE` transaction as the new reservation,
so two quick refunds can't together pass the cap).

### When an action is denied: ask a manager

- A denied action shows **Ask a manager** instead of an error. It records an approval request with the exact action
  and parameters (for a refund: the order, the amount in cents, and the refund's own operation key created now) and
  pushes it to the managers on shift (the server already has `notifyManagers`) **[new server]**.
- The manager sees it on their phone: who, what, how much, the order's timeline; **Approve** or **Decline**.
- Approve runs the stored action once, with the stored parameters and key; the event names both people. A retry after
  a lost answer reuses the same key. Requests expire after 15 minutes. Decline tells the bartender.
- The bartender's screen shows the request as "Waiting for a manager" on the order, never as done.
- No shared PINs on the bartender's device: approval comes from the manager's own signed-in phone.

---

## 10. Phasing

### Phase 1: the rush screen (front end only, biggest win)

Build:
- Make / Ready / Scan / Tabs / History; the waiting strip with Claim next in Make; the Bar sheet with Team (moves the
  Bartender A/B strip off the main screen).
- By drink tiles with counts, the batch sheet with Made N, batch lock and the 8 s undo bar; "By customer" label; the
  switch remembered per device.
- Full-screen scanner: per-frame decoding, centre crop, focus, torch where the browser offers it, Keep scanning,
  keypad fallback; a scan of my ready round opens the hand-off sheet.
- History from the device's 18-hour list, with the actions that already exist (resume, transfer, tab remove).

Acceptance checks:
- Six vodka sodas across four rounds are marked made in three taps from Make (tile, Made 6, done).
- A capture that is unknown never appears in a tile or as makeable, at any width.
- Scanning my ready round opens the hand-off sheet; hand-off is two more taps (ID row, Mark handed off).
- Nothing on the main screen shows another bartender's queue.
- Every bartender target is at least 56 px; primary buttons 64 px or more; no sideways scroll.

Tests:
- Browser at 390 px and 1024 px (and the existing 820 and 1280): extend `bar-lanes.spec`; new `bar-batch.spec`
  (tiles, counts, Made N, partial Made, batch lock with a round arriving mid-sheet, undo restores exactly those lines,
  the server shows them prepared) and `bar-scanner.spec` (full screen, keypad match, my-ready scan → hand-off, a
  not-paid code, a wrong-bar code).
- `camera-scan.spec` and `qr-robust.spec` keep passing with the new view.
- A domain test that two bartenders marking the same line race safely already holds through version fencing; add one
  for a batch whose round is transferred mid-loop (the line is refused, the others stand).

### Phase 2: undo hand-off, timelines, tab requests in tiles

Build: `POST /api/orders/:id/unserve` with the POS hold; `GET /api/orders/:id/events` (venue-scoped, permission-
checked); tab requests in By drink tiles; Refund a drink with server-computed cents (still manager-only here).

Invariants (tests first, `test/undo.test.mjs`):
- U1. Undo never changes `payment_state`, money, the ledger or a payment operation.
- U2. Unserve only for the owner (or the grant), within the window, on `capture_confirmed` with no refund pending or
  unknown, before guest confirmation and before an issued close-out; version-fenced; one winner when two devices race.
- U3. A per-order POS sale is not sent inside the window; unserve cancels an unsent one; a sent one blocks unserve.
- U4. Every undo writes its own event; no event is deleted or edited.
- U5. Line refunds compute exact cents and never exceed the refundable balance with pending refunds reserved.
- Mutation check on each guard; tenant-isolation route list updated for both new routes.

### Phase 3: permissions, delegated refunds, approvals, 86 by bartenders

Build: `staff_grants`, the Lead preset, the Staff screen's grants (manager side), server checks per action, refund
limits, approval requests with push, 86 from the Bar sheet.

Invariants (`test/permissions.test.mjs`):
- P1. Every action in the table is refused on the server without its grant, at the right status code, and the screen
  shows Ask a manager.
- P2. Per-order and per-shift refund caps hold under concurrency (two refunds by one bartender in parallel can't both
  pass the remaining cap).
- P3. An approval runs at most once, with its stored parameters and key; a retry reuses the key; an expired or
  declined request can't run.
- P4. Grants are venue-scoped; a grant at one bar means nothing at another; removing staff removes grants.
- P5. Changing a grant is journaled with who and when.

### Phase 4: scanner and claim extras

Torch and continuous Vision reading in the iPhone app (native method), short pickup codes, batch claim if the owner
agrees, per-bar age thresholds, End shift with leftovers transferred.

---

## 11. Open questions for the owner

1. **Batch claim.** Allow "Claim next 3" (each still its own capture)? It means ticking the ID box once for guests not
   at the bar yet, with the real check at hand-off. Or only in door-check bars?
2. **Undo hand-off window.** Two minutes? The per-order POS sale waits that long.
3. **Bartender refunds.** Should bartenders ever refund without a manager? If yes, are $15 per order and $50 per
   shift for a Lead the right starting limits?
4. **86 by bartenders.** On by default for everyone, or only for Leads?
5. **Default Make view.** By drink for every bar, or a bar preference (By drink for short menus, By customer for
   cocktail bars)?

---

## Appendix A. Current inventory (2026-12-11)

**Screens and controls** (`public/app.js`): `bartenderWorkspace` (station heading + demo staff switch, lane bar),
`claimPanel` (scan hero, scanned notice, `requestQueue`, Rounds to claim, `#lookup` search, demo scanner),
`claimRows`, `ticket` (identity, More, prep lines, All made / Hand off), `groupedDrinks` (By drink), `heldRow`
(Transfer, Resume), `tabsBoard`, `tabRows`, `tabDetail` (pour grid of 8, lines with Remove, close variants),
`orderDialog` (claim, serve, transfer, cancel, issue, resume), `scanPickup` / `demoCameraScan` (dialog, 300 ms
decode), `applyScan`, `scanMiss`, `toCodeSearch`. Styles: `.lane-bar`, `.lane`, `.make-by`, `.prep-line`, `.pour-tile`,
`.scan-hero`, `body.bar-mode` sizing and bottom sheets in `public/styles.css`.

**Server actions the bartender uses** (`src/server.mjs` `orderActions` / `tabActions` → `src/domain.mjs`):

| Route | Method | Who | Key rule |
|---|---|---|---|
| `POST /api/orders/:id/claim` | `claim` | bartender | authorized, unclaimed, not expired; version; pickup token if `pickupScan`; not paused; capacity; starts the capture |
| `…/prepare` | `prepare` | bartender, owner | captured; preparing/ready; toggles one line; version |
| `…/serve` | `serve` | bartender, owner | ready, all lines made; ID unless door; closes; queues POS unless close-out route |
| `…/issue` | `reportIssue` | bartender, owner | captured; moves to held; money untouched |
| `…/resume` | `resumeService` | owner or manager | held with an issue; capacity unless manager |
| `…/transfer` | `transfer` | owner or manager | `allowTransfers` for bartenders; capacity of the receiver |
| `…/cancel` | `cancel` | guest or manager | unclaimed and authorized; voids |
| `…/refund` | `refund` | manager | captured; idempotency key; reserve pending; one at a time |
| `GET /api/order-history` | `orderHistory` | manager | pages of older orders |
| `POST /api/tabs/:id/drinks` | `pourTabLine` | bartender, manager | T1 room check; top-up on a saved card |
| `…/pour` | `pourTabRequest` | bartender, manager | open, before auto-close, fits the hold; records `poured_by` |
| `…/remove` | `removeTabLine` | guest (own request), bartender ≤10 min, manager | line kept, marked removed |
| `…/ask` | `askGuestToClose` | bartender, manager | starts the 15 min walk-out wait |
| `…/close` | `closeTab` | bartender, manager | tip chosen, or walk-out rules; one capture |
| `POST /api/menu/availability` | `setItemAvailability` | manager | 86 / back on |

## Appendix B. Remaining wireframes

**Claim sheet (phone).**
```
┌──────────────────────────────────────────┐
│▌GREEN 40  DELTA       Ruiz, Ana          │
│ 2 × Vodka soda · 1 × Bud Light can       │
│ [☐  ID checked, guest matches       ]    │  64 px row (hidden in door mode)
│ [          Claim & charge            ]   │  72 px
│ Next waiting: LILAC 41 · 1 drink         │
└──────────────────────────────────────────┘
```

**Keypad search.**
```
┌──────────────────────────────────────────┐
│ (BLUE) (GREEN) (LILAC) (CORAL) (WHITE)   │  optional filter, 56 px chips
│ Number: … 2 7                            │
│ ▌BLUE 1027 TIGER · Smith     Ready  [Open]│
│ ▌CORAL 927 RAVEN · Lee     Waiting  [Open]│
│ [ 1 ] [ 2 ] [ 3 ]                        │  72 px keys
│ [ 4 ] [ 5 ] [ 6 ]                        │
│ [ 7 ] [ 8 ] [ 9 ]                        │
│ [ ⌫ ] [ 0 ] [ Aa ]                       │
└──────────────────────────────────────────┘
```

**Bar sheet → Team.**
```
┌──────────────────────────────────────────┐
│ Team on now                               │
│ You        4 rounds · 9 drinks · 2:10    │
│ Sam        2 rounds · 3 drinks · 0:50    │
│ Priya      0                              │
│ [ 86 list ]  [ My night ]  [ Settings ]   │
└──────────────────────────────────────────┘
```

**Ask a manager (bartender side).**
```
┌──────────────────────────────────────────┐
│ Refund $11.40 to Smith (BLUE 27)?         │
│ Your limit is $0. A manager can approve.  │
│ [          Ask a manager             ]    │
│ Then: "Waiting for a manager" on the order│
└──────────────────────────────────────────┘
```

## Appendix C. Demo script fit (college bar)

Seed the demo so about 80% of rounds are the ten usual drinks from `src/house-menu.mjs` (Bud Light can, Miller Lite
can, vodka soda, rum & Coke and the like). With four bartender-side rounds claimed, By drink should show three or four
big tiles with counts of 3–6, which is the moment that sells batching. The demo world stays separate (its own
databases, simulated payments and Toast), as `AGENTS.md` requires.

## Owner decisions (2026-12-11)

Answers to §11 (these override the proposals above):
1. **Batch claim.** Bartenders may claim several waiting rounds in a row, but there is **no "Claim next 3" button**.
   Each round is still claimed (and captured) on its own.
2. **Undo hand-off window: 2 minutes.** (Changed 2026-12-11 by the user: no clock; undo until the night ends, with an "Are you sure?" and a log by bartender. See PROJECT_STATUS.) Every undo is in an **audit trail the manager can review**, to stop misuse:
   who undid what, when, how long after the hand-off, and how often per bartender per shift.
3. **Bartender refunds.** Yes, **if the manager grants it**, with the limits the manager sets (no fixed default limits).
4. **86 an item.** **Set by the manager** per staff member (a grant).
5. **Default Make view: By drink** at every bar.
