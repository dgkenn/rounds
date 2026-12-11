# Bartender screen: fast, big, obvious (2026-12-11)

The user: the bartender screen "has all the features … but feels really clunky and very crowded", it's hard to find the main things when going fast, and "their hands are wet. We need the buttons to be big and easy to press, and very obvious".

## What's wrong today (390 px and iPad)

1. **Two panels and nested tabs.** "Find an order" and "Production" stack on a phone, and Production holds its own By order / By drink / Tabs bar. The bartender scrolls past the claim list to reach their own drinks, and tabs are three levels down.
2. **Small targets.** Most actions are `btn-small` (about 40 px): Review, Mark prepared, Hand off, Add, Remove. A wet thumb needs 56–64 px, with room between neighbours.
3. **Secondary next to primary.** Report issue, Transfer and Hand off sit side by side at the same size. One slip and the wrong thing opens.
4. **Too many words.** "Bartender A's queue / Orders assigned to this station", a fine-print hint under every block, chips that say what a heading already says.
5. **No obvious next step.** A ticket shows a row of buttons, not the one thing to do now.

## Principles

- **One screen, one job, one big button.** Each card shows the next step as a single full-width button (64 px). Anything else is under "More".
- **Thumb zone.** On a phone, navigation sits at the bottom with Scan in the middle, where a thumb reaches without moving the grip.
- **Everything 56 px or more.** 12 px between targets. Whole rows are tappable where the row means one thing (a drink to mark made, a tab to open).
- **Glanceable identity.** The colour, number and word block is the biggest thing on a card: it is what the bartender matches by eye. The last name comes next.
- **Fewer words.** Headings and fine print that teach the screen go. Status is a colour, a count, or a single word.
- **Nothing is lost.** Every server rule stays as it is: the ID box (unless the bar checks at the door), the confirm before a capture, "unknown" states stay visible.

## The layout

**Phone (under 900 px): three lanes and a bottom bar.**

| New | Scan | Making | Tabs |
|---|---|---|---|
| Rounds waiting to claim, and guests' drink requests from their tabs. A count badge. | A raised round button, always there. | My claimed rounds, with the number of drinks left. | Open tabs, with the number of requests. |

The lane follows the work:
- after a claim → Making;
- when the last round is handed off → New;
- a scanned tab → Tabs.

**iPad and desktop (900 px and up): the same three lanes as columns side by side** (New | Making | Tabs), with Scan at the top of New. No hidden screens behind a bar at the bar.

## Cards

- **Waiting round (New).** Identity block, last name, drinks count, big-tip chip. One button: **Claim**. It opens the confirm sheet: the drinks, then a large "ID checked" row (no row in door mode), then a 64 px "Claim & charge" button.
- **Drink request (New and Tabs).** Identity, the drink, "Maya · Bar 7". Two buttons, side by side, at full height: **Can't make it** (quiet, left) and **Poured** (bright, right).
- **My round (Making).** Each drink is a full-width row with a large tick. Tapping the row marks it made, and tapping again undoes it. Then one button:
  - **All made**, while drinks remain (it marks the rest);
  - **Hand off**, once all are made.

  Report issue and Transfer sit under **More** (⋯).
- **Making by drink.** A segmented "By round / By drink" switch at the top of Making. By drink groups every round's open drinks, so a bartender can pour six of the same drink at once.
- **Tab (Tabs).** The whole row is the button. Inside a tab:
  - the requests come first;
  - then a **pour grid**: big tiles for the most-ordered drinks, two columns, with search above;
  - then the tab's drinks;
  - then one full-width close button.

## Sheets

On a phone, confirm dialogs (claim, hand off, pour with ID, close tab) open as bottom sheets: the action is under the thumb. The check row is 64 px and the whole row is tappable. The confirm button is 64 px.

## Out of scope, for later

- Swipe gestures (swipe a drink to mark it made). Wet swipes misfire; taps are safer.
- A "bar mode" that locks the screen to the bartender view.
- Sounds per lane.
- Big text and high contrast as a per-bartender setting.

## Checks

- Screenshots at 390, 820 (iPad portrait) and 1280.
- Every tap target in the bartender view at least 56 px tall (a browser test measures them).
- No horizontal scroll.
- The browser suite updated where labels or navigation moved. No test of money or rules changes.
