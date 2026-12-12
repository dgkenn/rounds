# Rounds UI strategy

Status: proposal for approval · 2026-12-08

## What we have

The look is good: near-black surfaces, one chartreuse accent, a rounded display face. Keep it.

The structure works against the people using it:
- All three audiences share one page with a role switcher. That is a local-demo affordance, not a product.
- The bartender screen opens with a marketing banner ("Service board") that pushes the queue below the fold on a phone. A bartender in a rush sees branding instead of the next drink.
- The renderer rebuilds whole sections from HTML strings (`public/app.js`). Every 2-second refresh can drop focus and scroll position, which on a shared bar tablet means mis-taps.
- The manager's menu is one long list of switches, with no search, grouping or exceptions-first view.

## The rule: each screen answers one question at a glance

| Surface | Device and conditions | The question it answers |
| --- | --- | --- |
| Customer | Own phone, one hand, dark loud room | "What do I want, and where is my drink?" |
| Bartender | Shared tablet or phone, wet hands, seconds per decision | "What do I make next, and for whom?" |
| Manager | Laptop at close, phone during service | "Is tonight's money right, and what needs me?" |

## Principles

1. **Work before brand.** Only the customer landing gets a hero. Staff screens open on the work.
2. **Identity is last name + number on its color (since 2026-12-12; the code word is no longer shown, so read "word" below as the last name).** Originally: color + word + number, always together. The same identity appears on the customer's pickup card and the bartender's ticket. Color is never the only signal, which keeps it color-blind safe.
3. **One primary action per card, in the thumb zone.** Use taps, not swipes, because swipes misfire with wet hands. Reversible steps (ticking a drink prepared) are undoable. Only money or irreversible steps get a confirmation sheet: refund, waive, and "Mark entered in Toast", which freezes the night.
4. **States are honest and visible.** One vocabulary everywhere, each state with a fixed icon and color: Paying…, Paid, Payment unknown, Preparing, Ready, Held, Served, Refunded. Unknown is never shown as success.
5. **Dark-first and glare-safe.**
   - Staff text meets AAA contrast (7:1); customer text meets AA.
   - The bartender type scale starts at 18 px body, with 32–48 px order words.
   - `prefers-contrast: more` and `prefers-reduced-motion` are honored.
6. **Motion carries information, nothing else.**
   - A ticket slides from "Waiting" to "Mine" when claimed (View Transitions, feature-detected).
   - New orders pulse once.
   - Ticket age shifts neutral → amber → red at configurable thresholds, the Toast KDS pattern.
7. **Offline and uncertain are first-class.** The offline banner stays until reconnect. An action that has been sent but not confirmed shows "Sending…", then "Unknown — checking", never silence. This mirrors the server's blocked-unknown rule.

## Surface designs

**Customer (phone portrait first)**
- Compact header (venue, open/paused). Sticky category chips. Menu as dense rows: name, price, one-line description, a large "+".
- A sticky bottom bar replaces the side bag: "2 drinks · $34.12 · Review". The review opens as a bottom sheet with big tip buttons and the full price breakdown.
- After paying, a full-screen pickup card:

  ```
  ┌───────────────────────────┐  background = order color
  │        TIGER              │  48–64 px word
  │        #27 · BLUE         │
  │   [ QR for the bartender ]│
  │  Paid ● Being made ○ Ready ○ Picked up │
  │  "Turn your brightness up" │
  └───────────────────────────┘
  ```

  It stays awake (Wake Lock where supported) and updates live.

**Bartender (tablet landscape first, phone fallback)**

```
┌ Bartender A ─ 3 mine · 5 drinks · 1 ready ─ [By order|By drink] ─ ● online ┐
│ WAITING (4)  [search word/#] [scan] │  MINE                                │
│ ▌TIGER #27  2 drinks  1:12  [Claim] │  ▌TIGER #27  3:40 (amber)            │
│ ▌RAVEN #28  1 drink   0:20  [Claim] │   ☐ Espresso Marini  ☑ Negroni       │
│                                     │   [ Ready ] ……… [⋯ hold / transfer]  │
└─────────────────────────────────────┴──────────────────────────────────────┘
```

- No hero. Checkboxes are at least 48 px. One primary button per ticket.
- Hold and transfer sit behind a "⋯" menu (native `popover`).
- Wake Lock keeps the screen on. An optional sound and Android vibration announce new orders.

**Manager (laptop; phone usable)**
- A left nav replaces the tab row: **Tonight**, **Close out**, **Menu**, **Orders & refunds**, **Settings**, **Activity**.
- **Tonight** puts exceptions first. A "Needs attention" list (uncertain payments, held rounds, overdue close-outs, POS blocks) sits above four numbers: rounds, captured, refunded, tips.
- **Close out** is a three-step guide:
  1. **Review** the sheet. Blockers come first; Issue stays disabled until they clear.
  2. **Ring it in**: lines in Toast menu order with large ×N quantities, tip, "pay with Rounds", and a printable view.
  3. **Verify**: a result panel with plain-language findings and Re-verify / Waive.
- **Menu** is a searchable table with a source chip (Prototype / Toast), enable switches, blocked-reason badges, and the import diff as a review sheet.

**Entry points.** Give each surface its own URL (`/`, `/bar`, `/manage`) and keep the role switcher only in the local demo. Each device then holds one session and one job.

## Technology (from the research, `docs/UI_TOOLING_RESEARCH.md`)

| Decision | Why | Rejected |
| --- | --- | --- |
| **Preact 11 + htm**, vendored and pinned in `public/vendor/`, precached by the service worker, no build step | Keyed list diffing keeps focus and scroll on the bartender board. Tagged templates map almost 1:1 from today's strings. About 5 KB gzipped. Fits the CSP (`script-src 'self'`) and the offline shell. | React + Vite and SvelteKit: they need a build. htmx: the API is JSON and the shell is offline. Lit: shadow-DOM theming and form costs. |
| **Hand-written CSS on design tokens** with cascade layers (`reset, tokens, base, components, utilities`). Open Props used as a reference, not a dependency. | Keeps the current look and gives one place to change color, space, type and motion. | Tailwind and daisyUI need a build. Pico, Ionic and Konsta look generic. |
| **Native `<dialog>`, `popover`, `<details>`** | Accessible sheets and menus with no library | Web Awesome for now (a second design system) |
| **Lucide icons** as an inline SVG sprite subset (ISC) | One consistent set, cacheable | Icon fonts |
| **`@axe-core/playwright`** on every screen state; Playwright `toHaveScreenshot` baselines at 390 px and 1024 px | Accessibility and visual regressions fail in CI | Lighthouse CI for now; Storybook, which needs a build |
| A dev-only **`/gallery`** page that renders every component state | Our component workbench, also axe-tested | Storybook, Ladle, Histoire |

## Migration, in order of value (each phase keeps every test green)

1. **Foundations.** Tokens and layers in `styles.css` with no visual change, vendored Preact + htm, a `/gallery` page, axe tests on today's screens.
2. **Bartender board** in Preact: keyed tickets, age timers, wake lock, no hero, the layout above.
3. **Customer flow:** bottom bag bar, review sheet, full-screen pickup card.
4. **Manager shell:** left nav, Tonight exceptions, Close out stepper (ported from the first version shipped in the Toast close-out work), searchable Menu table.
5. **Polish:** View Transitions, sound cues, install guidance (iOS has no install prompt), high-contrast mode, screenshot baselines.

Tests select by role and label, never by CSS class, so they survive the rewrite.

## Not verified yet

- Square Web Payments SDK behavior inside a Preact-rendered page (iframe, CSP). Check it in the Square sandbox milestone.
- Wake Lock on installed iOS home-screen apps needs iOS 18.4+. Other iOS versions get a "screen may sleep" notice.

## Bartender ease pass (2026-12-12)

Ten changes to the bartender screens for ease of use: shift mode, a waiting strip in Making, tap a tile to mark one made with Undo on the message, the scan as the hand-off, bigger type with glass icons, tiles that hold their places, an edge pulse and a red screen, one pace line, the number pad beside the search box, and a count on the empty board. The list, the rule changes and what is not verified are in [PROJECT_STATUS.md](PROJECT_STATUS.md) under "Bartender ease pass".
