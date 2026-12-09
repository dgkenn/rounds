# Design resources (saved for later)

A bookmark list the owner shared, with notes on how each could help Rounds. These are inspiration sources only. Rounds is vanilla JS with its own tokens (`public/styles.css`, `docs/AESTHETICS_STRATEGY.md`). Copy ideas, not code, and check the licence before using any template or component.

| # | Site | What it is | Use for Rounds |
| --- | --- | --- | --- |
| 1 | supply.madebyoversight.com | 192+ templates | A marketing page for bars ("Put Rounds in your bar") when we pitch venues. |
| 2 | getshipframe.com | App Store screenshots | When Rounds becomes a native or App Store app: store screenshots of the menu, checkout and pickup screens. |
| 3 | supply.madebyoversight.com/components | 300+ React components | Patterns for segmented controls, steppers and toasts. Port them to our vanilla CSS; we do not use React. |
| 4 | supply.madebyoversight.com/sections | 70+ interactive sections | Sections for the bar marketing page: pricing, FAQ, "how it works". |
| 5 | 60fps.design | Smooth interactions and animations | Micro-interactions: add-to-round pop, the mug filling up when a round is placed, the tip chip spring. Keep `prefers-reduced-motion` honoured. |
| 6 | godly.website | Website inspiration | Overall look for the marketing site. |
| 7 | cta.gallery | Call-to-action inspiration | Checkout's main button, and a sticky "Place round · $X" bar on phones. |
| 8 | devault.design | Curated digital experiences | General reference. |
| 9 | inspora.design | Creative website references | General reference. |
| 10 | scrolltide.co | Scrolling animations | Only for the marketing page. The ordering app should stay fast and calm at a busy bar. |

## Ideas worth doing next (from this list)

1. **Sticky pay bar on phones (cta.gallery).** On checkout the pay button sits below the summary. A fixed bottom bar showing the total and "Place round" would keep it one thumb-tap away.
2. **Order-placed moment (60fps.design).** When a hold is confirmed, the logo mug fills and clinks before the pickup screen. It should last under 600 ms and skip entirely with reduced motion.
3. **Add-to-round feedback (60fps.design).** The "Your round" bar pulses and the count ticks up when a drink is added.
4. **Bar marketing page (Oversight templates, godly.website).** A single page at `/bars` for venue owners, with the bar QR, pricing (99¢ per order), and how the pickup flow works.
5. **App Store screenshots (getshipframe.com).** Once there is a native shell.
