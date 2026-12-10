# Demo video

Makes the branded walkthrough of one round (guest orders, bartender claims and hands off, manager sees the books) from the real app running in demo mode with simulated payments.

1. `node scripts/demo-video/record.mjs <work-dir> <logo-dir>` starts a throwaway demo server and drives a guest phone and a bartender phone with Playwright. It writes screenshots to `<work-dir>/shots/` and the step list to `<work-dir>/frames.json`. For the recording only, the header logo is swapped for the neon sign from `<logo-dir>/animation-options.html` (the logo mockup page). The app itself is not changed.
2. `node scripts/demo-video/compose.mjs <work-dir> <logo-dir>` lays the screens out as branded frames: a neon intro, four captioned beats with crossfades and tap ripples, and a closing card. The intro uses the sign animation frames in `<logo-dir>/aframes/`. Output goes to `<work-dir>/out2/` with `list.json` (frame durations).
3. Encode with ffmpeg (for example from `pip install imageio-ffmpeg`), using a concat list built from `list.json`:
   - GIF: `palettegen`, then `paletteuse=dither=none:diff_mode=rectangle` at 15 fps (about 4 MB).
   - MP4: `libx264 -crf 20` at 30 fps (about 1.3 MB).

`<work-dir>` also needs `instrument-sans-latin-400-normal.woff2` and `-600-` copied from `public/fonts/`. The scripts expect Chromium at `/opt/pw-browsers/chromium`.
