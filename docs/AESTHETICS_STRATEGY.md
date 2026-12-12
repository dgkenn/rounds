# Rounds aesthetics strategy

**Status:** revised on 2026-12-10 to **Neon night** (below). Direction B (Last call, 2026-12-08) is replaced because people said its white wordmark next to a filled amber block, on near-black, looks like Pornhub's logo. The structure, type and pickup-ticket rules below still apply; the old colour values do not. This document sits on top of [UI_STRATEGY.md](UI_STRATEGY.md), which covers structure and flows.

## Neon night (current)

- **Palette:** midnight navy `--wood #0E1630`, panels `#141E3D` / `#1A2649`, hairlines `#22305A` / `#34457A`, edges of things you tap `--edge #5D6FA6` (at least 3:1 against every surface), text `#EEF2FF`, muted `#A3AECB`, faint `#8C97B8`, accent cyan `#5CE1E6` on ink `#062A2C`, success `#86E39B`. The token names (`--amber`, `--wood`…) are kept so the CSS did not churn; `--amber` now holds the cyan accent.
- **Logo (option 1b, the ring, picked 2026-12-10):** a neon bar sign. A pink ring (a "round", and the wet ring a glass leaves) with a tilted amber-tube beer mug inside it and a white foam head, then "Rounds" in Pacifico with a capital R as a cyan tube. Pacifico ships in `public/fonts/` (SIL OFL). The home-screen icon is the ring and mug on navy. Never put a solid orange block after a bold white word on black.
- **Motion:** at load the ring is traced, the mug drops onto it and "Rounds" is written in one line and lights. Then the sign keeps moving, like a real one: the beer fills from the bottom up in crude steps, holds, is drunk and refills (7 s loop); about every third pour a drip runs down the outside of the glass and a drop falls; every few seconds one random letter buzzes (a few uneven dips, well under three flashes per second, on a small area). The tubes are white-hot with a wide coloured bloom so it reads as lit. Only opacity, transform and dash offsets animate. Under `prefers-reduced-motion` the finished, lit sign shows with no motion.
- **Glow budget:** the sign and primary buttons glow. Since the look pass the menu's glasses and a ready ticket do too. Tabs, badges and notes do not (anti-slop pass, 2026-12-10). Body text, menus and tickets do not; they stay solid for reading in a dark bar. This deliberately relaxes rule 1 below ("no glow") for the brand only.
- **Unchanged:** order colours on pickup tickets (blue, green, lilac, coral, white, now a cool `#EEF2FF`), the gold big-tipper treatment, and the type scale.

## Look pass (2026-12-12, user: "Do all")

Ten choices on top of Neon night. Where they differ from the rules further down, these win.

1. **Depth, not outlines.** Cards, buttons, chips and tiles are filled surfaces with a soft light edge (`--edge`, see-through white) and a shadow (`--lift`). Only fields people type or tick keep a 3:1 outline (`--field-edge`). A button is named by its label and fill, which WCAG 1.4.11 allows.
2. **A background with atmosphere.** One fixed layer under the page: navy falling to near-black, darker at the edges, with film grain (a 96 px tile inside the stylesheet). The pink and cyan wash at the top is the sign lighting the room. Nothing repaints while scrolling.
3. **Colour roles.** Cyan (`--amber`, the old token name) is only the tap that moves you forward. Gold (`--gold`) is money and tips: the chosen tip, totals. Pink (`--pink`) is the brand and what is waiting for you: counts, the glasses. A selected tab, chip or tile is white.
4. **Type.** Fewer sizes with bigger jumps. Drink names carry the row, descriptions step back to `--faint`, prices and checkout step titles wear the headline face.
5. **One button family.** Primary (cyan, lit from above, a glow under it), secondary (quiet fill), quiet (text), danger. Radii: 12 px controls, 18 px sheets, pills for chips.
6. **The pickup ticket is an object.** Notched sides, a tear line between the code and the status, paper grain, the QR set into it, a larger number. When the round is ready it gets a glow in its own colour that flickers on once. A big tipper's and a Black ticket keep their own frames.
7. **Neon glasses.** Each menu row has a line drawing of its glass (highball, rocks, pint, can, bottle, shot, martini, coupe, wine, mug), picked from the drink's name and category. Pink tubes, amber for beer, like the sign's ring and mug. Each is three strokes of one path, not a filter. In your round they burn brighter.
8. **A lighter header.** Frosted glass. The sign steps back to 82% once the page is scrolled. Role tabs are hidden when there is only one role, which is every guest.
9. **Motion with a purpose.** A drink flies to the Check out bar, which bumps; the count ticks; sheets rise with a slight spring; the current progress step draws itself in; "Ready" flickers on like a tube. Only `transform` and `opacity` move, and reduced motion stops all of it. The page is redrawn as a whole, so one-time motion is timed in `fx()` and resumes after a redraw instead of restarting.
10. **The bar's own face.** A back-bar shelf drawn behind the bar's name in a hue that is always the same for that bar, with its initial on a coaster. It costs no height. It is a drawing, not a photo: bars are set up in `src/venues.mjs`, and a photo per bar is the next step once a real bar is on.

## The brief

- **Who:** guests aged 21–25, many of them college students, ordering at a busy Boston bar, plus the bartenders and the manager serving them.
- **Where:** a dim, loud room, one-handed, often in a group. The screen is glanced at, not read.
- **Feel:** professional enough that people trust it with a card, and fun enough that they show a friend.
- **The one thing to remember:** the pickup ticket. A colored ticket with a big number and the guest's last name is the product's core idea (the code word left the screens on 2026-12-12), and it is what the bartender looks for across the bar. Spend the boldness there and keep everything else quiet.

## Why it reads as AI-made today

Measured in `public/styles.css` and `public/app.js` on 2026-12-08:

| Tell | Where |
| --- | --- |
| Near-black background with one acid-lime accent (`#131511` + `#dcfa69`): one of the most common generated looks | Whole app |
| System font only (Segoe UI), plus a monospace face for small data | Whole app |
| All-caps, letter-spaced labels | Category titles ("COCKTAILS 16"), the venue eyebrow |
| Meta text joined with middle dots ("Small Victories · South Boston") | 29 strings in `app.js` |
| An arrow appended to button text ("Review demo order →") | Checkout and other buttons |
| Ten different corner radii (7–16 px, 99 px, 100 px) with no scale | `styles.css` |
| Every section is a rounded bordered panel, with boxes inside boxes | Close-out steps, manager panels |
| A lime square with a dot as the logo | Header |

What already works: tabular numbers on prices, no gradients, and real copy instead of filler.

## What the design-rule projects agree on

I reviewed the open-source rule sets agents use to avoid generic UI:
- [pbakaus/impeccable](https://github.com/pbakaus/impeccable) (built on Anthropic's frontend-design skill);
- [leonxlnx/taste-skill](https://github.com/leonxlnx/taste-skill);
- [vercel-labs/web-interface-guidelines](https://github.com/vercel-labs/web-interface-guidelines);
- [ibelick/skills](https://github.com/ibelick/skills) (`baseline-ui`).

Two or more of them agree on these rules, and Rounds adopts all of them:

1. One accent idea per screen. No purple or blue-purple gradients, no glow.
2. No cards inside cards; at most two levels of boxes. Lists are rows split by hairlines.
3. Tap targets of at least 44 px. Input text at least 16 px, so iPhone doesn't zoom. Respect safe-area insets.
4. Animate only `transform` and `opacity`. Honour reduced motion. Nothing loops longer than 5 s.
5. Errors sit next to the field and say how to fix the problem. Never block paste.
6. Every empty state has one clear next action.
7. Buttons say verb plus object ("Add drink", "Place order"). No arrows appended.
8. Tabular numbers for money and counts. Confirm or allow undo for destructive actions.

For places such as bars and cafés, taste-skill adds: flat backgrounds, photos instead of generated art, and one main action per screen.

## Three directions (mockups shown in the conversation, 2026-12-08)

| | A. Ticket stub | B. Last call | C. Sticker sheet |
| --- | --- | --- | --- |
| Look | White, crisp, ink-black type. Color appears only in the pickup ticket and the selected tab. | Warm dark wood tone, condensed signage type like a menu board. | Cobalt screens, thick black outlines, offset solid shadows, a tilted ticket. |
| Strength | Trustworthy at checkout, playful at pickup. Screenshots well. | No glare in a dark bar; the ticket glows across the room. | Loudest and most shareable. |
| Risk | A full-brightness white screen in a dark room. | Can tip into "dive bar"; dark mode is close to today's look. | Tiring after a minute; looks less trustworthy with a card. |

**Chosen: B (Last call).** The owner compared all three across the menu, pickup and bartender screens (2026-12-08). Rounds is dark everywhere, which suits a dim bar and the staff behind it. The pickup fills the screen with the order colour and huge signage type, so a bartender can read it across the room.

## Token system (direction B, Last call)

### Colour

| Name | Value | Use |
| --- | --- | --- |
| Wood | `#1D1815` | Page |
| Bar top | `#28211D` | Raised rows, sheets, dialogs |
| Grain | `#3A322C` | Hairlines and borders |
| Foam | `#F3ECE4` | Text |
| Smoke | `#B9AEA4` | Secondary text |
| Amber | `#E8A33D` with `#2B1A04` text | The one primary action per screen, and the selected tab |
| Danger | `#FF8A73` | Errors and destructive actions |

The pickup colours appear only on the pickup screen, the bartender's order stripe and order chips:

| Name | Colour | Text on it |
| --- | --- | --- |
| Blue | `#3B6BFF` | `#061338` |
| Green | `#2FD39A` | `#03301F` |
| Coral | `#FF6A4D` | `#2A0A02` |
| Lilac | `#B794FF` | `#1E0F3D` |
| White | `#F3ECE4` | `#1D1815` |

Lilac stays until the domain rename step, which replaces it with Yellow (`#FFD23F` with `#2B2000` text).

### Type

- **[Big Shoulders Display](https://fonts.google.com/specimen/Big+Shoulders+Display)** at weight 800, for screen titles, category names, totals and the pickup identity: menu-board signage.
- **[Instrument Sans](https://fonts.google.com/specimen/Instrument+Sans)** at 400 and 600, for everything else.
- Both are under the SIL Open Font License and are served by Rounds itself, copied from the `@fontsource` npm packages, so the page makes no font requests to Google.
- Scale (px): 12, 14, 16 (body), 20, 28, 40, and 120 (pickup only). No all caps and no letter-spaced labels.

### Shape, space, depth

- **Radii:** 6 px for controls and chips, 10 px for sheets, dialogs and order cards, 0 for list rows.
- **Spacing** on a 4 px grid.
- **Shadows:** one, under dialogs. Order cards carry a 6 px left stripe in the order colour instead.

### Motion

- **The one moment:** the pickup identity scales in once, over 300 ms, when an order is placed.
- **Everything else:** press feedback under 150 ms. Reduced motion turns both off.

## Voice

Plain and confident. Wit is allowed in exactly three places: the menu greeting, empty states, and the "order ready" moment. It is never allowed near money, errors or ID checks.

| Moment | Write | Not |
| --- | --- | --- |
| Menu title | "What are we drinking?" | "Drink menu" |
| Empty bag | "Nothing yet. Pick a drink to start a round." | "Your bag is empty" |
| Pickup | "Show this at the bar" | "Show the bartender this code →" |
| Ready | "Your round is up" | "Order status: ready" |
| Card held | "Your card is held, not charged, until the bartender starts your order." | (keep as is) |
| Payment problem | "We couldn't confirm your payment. Don't pay again. A bartender will sort it out." | anything jokey |

Meta strings use commas or separate lines, never middle dots. Buttons never end in arrows.

## Brand marks

- Wordmark: "Rounds" in Big Shoulders Display 800, no dot and no badge.
- App icon: an amber R on wood.
- Icons: Lucide, as already planned in UI_STRATEGY.

## How we keep it from drifting

- A short rule list goes into `AGENTS.md`: the banned tells above, the radius scale and the color roles. Every agent and every contributor sees it.
- Before each UI change ships, review against [Vercel's guidelines](https://github.com/vercel-labs/web-interface-guidelines). Impeccable's command-line scanner checks for generated-design patterns; try it on `public/` and keep it if its findings are useful. It is not verified here.
- Keep a phone and a desk screenshot for every screen, in light and dark, and compare them before and after each change.

## Rollout

This follows UI_STRATEGY's phases and keeps every test green:

1. Tokens, self-hosted fonts, the radius scale, and removing the tells (middle dots, arrows, all caps, the lime). Restyle only.
2. Guest menu, bag, review and the pickup ticket, including the print-in moment and the full-screen pickup view.
3. New pickup colors (domain plus tests).
4. Bartender board in the dark version, with the ticket shown as the bartender's order header.
5. Manager screens: rows instead of panels, and one accent per screen.

## Open questions for the owner

- Can we use real photos of the bar's drinks? Photos beat any illustration for a bar menu, but they need the bar's permission and decent shots.
