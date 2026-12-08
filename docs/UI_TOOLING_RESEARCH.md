# UI tooling research (2026-12-08)

A research pass on front-end options for Rounds. Versions and dates come from the npm registry. Gzip sizes were measured from jsDelivr unless marked as claimed. Unverified items are listed at the end. Decisions built on this are in `UI_STRATEGY.md`.

## Rendering approaches

| Option | Size (gzip) | Build step | Latest / maintenance | Fit for Rounds |
| --- | --- | --- | --- | --- |
| Vanilla (today) | 0 | no | n/a | Whole-section re-renders lose focus and scroll |
| **Preact + htm** | ~5.3 KB (`htm/preact/standalone`) | no | preact 11.3.0 (2026-12-05); htm 3.1.1 (2022, stable) | Low migration cost; keyed diffing; static ES modules |
| Lit | ~5 KB (claimed) | no | 3.3.3 (2026-05) | Good, but shadow DOM complicates theming and forms |
| petite-vue | ~7.3 KB | no | 0.4.1 (2022), "early stage" | Stale |
| Alpine.js | ~19.9 KB | no | 3.17.6 (2026-12) | Attribute-driven; awkward for JSON-driven lists |
| htmx | ~16.8 KB | no | 2.0.11 (2026-09) | Poor: the API returns JSON and the shell is offline |
| Svelte / SvelteKit | small runtime | yes | svelte 5.60, kit 3.5 | Needs a build and a rewrite |
| React + Vite | ~40 KB+ | yes | react 19.3, vite 8.4 | Needs a build and a rewrite |

Vendor Preact and htm locally (pinned) and precache them. Never load from a CDN; the CSP is `script-src 'self'`.

## Components and styling

- **Native `<dialog>`, `popover`, `<details>`.** Use for sheets, confirmations and menus.
- **Open Props** 1.7.23 (MIT). CSS variables only; a good token reference.
- **Web Awesome** 3.15 (MIT core, paid Pro). Web components with a no-build mode. A possible manager-only option later; skip for now to keep one design system.
- **Shoelace.** Sunset in favor of Web Awesome. Skip.
- **Zag.js / Ark UI.** Framework adapters only (React, Solid, Vue, Svelte). Skip.
- **Pico CSS** 2.1.1. Classless and fine for forms, but hard to re-theme. Skip.
- **Tailwind v4 and daisyUI 5.** Need a build. Skip.
- **Material Web, Ionic, Konsta.** Generic look or framework-bound. Skip.

## Domain patterns (POS / kitchen display)

The main source is Toast's KDS documentation: doc.toasttab.com/doc/platformguide/platformKDSOverview.html. Vendor manuals for Epson TrueOrder, Lightspeed and TouchBistro corroborate it. Patterns:
- Ticket color changes with age, at configurable thresholds.
- New or changed tickets flash.
- Paid / not-paid markers on the ticket.
- A "recall last ticket" undo.
- Configurable font size.
- A green state when every station is done.

Synthesis, not from a usability study:
- Color always comes with a word or icon.
- Tap beats swipe on shared, wet screens.
- Undo for reversible steps; confirm only for money or irreversible ones.

## Builder tools

- **Lucide** icons (ISC). Tabler (MIT) and Phosphor (MIT) are alternatives.
- **View Transitions API** with feature detection. `@formkit/auto-animate` is optional (~9.8 KB).
- **`@axe-core/playwright`** 4.14 (MPL-2.0): `new AxeBuilder({ page }).withTags(['wcag2aa']).analyze()`.
- **Playwright `toHaveScreenshot()`** for visual regression.
- **Lighthouse CI** (`@lhci/cli` 0.16). Optional.
- **Storybook, Ladle, Histoire.** All need a build. A hand-made `/gallery` page does the same job here.

## PWA and mobile

- **Wake Lock.** Baseline 2025, secure context only, released when the page is hidden, so re-request it on `visibilitychange`. On iOS it works in Safari from 16.4 and in home-screen apps only from 18.4 (firt.dev/notes/pwa-ios).
- **Vibration.** Not on iOS (caniuse.com/vibration). Treat it as an Android-only extra.
- **`beforeinstallprompt`.** Not on iOS. Show manual "Add to Home Screen" steps there.
- **Badging.** Installed iOS apps from 16.4.

## Not verified

- Square Web Payments SDK inside a Preact page (iframe and CSP).
- Design-to-code tools (Figma Dev Mode, v0 and others) and shadcn/ui.
- Safe-area and OLED contrast specifics; Playwright screenshot options; the Lighthouse CI configuration.
- GitHub release dates (npm dates are used instead); the Odoo license and its preparation-display module.
