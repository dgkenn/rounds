# Demo video

Makes the branded walkthrough of one round (guest orders, bartender claims and hands off, manager sees the books) from the real app running in demo mode with simulated payments.

1. `node scripts/demo-video/record.mjs <work-dir> <logo-dir>` starts a throwaway demo server and drives a guest phone and a bartender phone with Playwright. It writes screenshots to `<work-dir>/shots/` and the step list to `<work-dir>/frames.json`. For the recording only, the header logo is swapped for the neon sign from `<logo-dir>/animation-options.html` (the logo mockup page). The app itself is not changed.
2. `node scripts/demo-video/compose.mjs <work-dir> <logo-dir>` lays the screens out as branded frames: a neon intro, four captioned beats with crossfades and tap ripples, and a closing card. The intro uses the sign animation frames in `<logo-dir>/aframes/`. Output goes to `<work-dir>/out2/` with `list.json` (frame durations).
3. Encode with ffmpeg (for example from `pip install imageio-ffmpeg`), using a concat list built from `list.json`:
   - GIF: `palettegen`, then `paletteuse=dither=none:diff_mode=rectangle` at 15 fps (about 4 MB).
   - MP4: `libx264 -crf 20` at 30 fps (about 1.3 MB).

`<work-dir>` also needs `instrument-sans-latin-400-normal.woff2` and `-600-` copied from `public/fonts/`. The scripts expect Chromium at `/opt/pw-browsers/chromium`.

## Version 3: the 1080p film (current)

Smoother and slower than the GIF above, rendered one exact frame at a time at 30 fps.

1. `node scripts/demo-video/record2.mjs <work-dir> <logo-dir>` drives three separate devices, each its own browser context and demo session: Maya's phone (guest), the bar phone (Sam, bartender) and Jordan's phone (manager). The workspace tabs and the demo scanner are hidden, so each device shows only its own app. It writes `<work-dir>/edit.json` plus screenshots in `<work-dir>/rec/`. The edit list is a timeline. It holds:
   - screen changes, each with a crossfade length;
   - in-phone scrolls captured frame by frame;
   - typing, one character at a time;
   - every tap position, and focus points to push in on without a tap;
   - camera moves and push-ins;
   - headlines, scene cards between people, and the progress steps.

   The bartender scans the guest's QR with the bar phone's real camera path ("Scan pickup QR"). Chromium's fake camera plays `<work-dir>/cam.y4m`, a clip of Maya's phone held up to the camera. That clip is rendered after the order is placed, from a screenshot of her real pickup ticket. The app's own scanner decodes it and opens "QR matched this order".
2. `node scripts/demo-video/compose3.mjs <work-dir> <logo-dir> [workers]` renders 1920x1080 JPEG frames to `<work-dir>/out3/`. It takes about 2 to 3 minutes on 4 workers for about 3,000 frames. To preview a few frames only, set `FRAMES=0,300,900`. The film has:
   - a phone mockup per person, each with a coloured rim and a name tag ("Maya's phone", "Bar phone", "Jordan's phone");
   - a person chip by the headline (for example "Sam · Bartender"), and a full-screen scene card at every switch between people;
   - a push-in on every tap: the phone zooms in from about 1.15 s before the tap and pans between taps that come close together;
   - the scan, with the guest's phone held toward the bar phone, a beam, corner brackets and a sweep on her QR, then "✓ Scanned";
   - a finger that travels, presses and ripples;
   - word-by-word headlines and a role-coloured glow;
   - the neon sign's intro and outro.
3. Encode:
   - MP4: `ffmpeg -framerate 30 -i out3/%05d.jpg -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart rounds-demo.mp4` (about 15 to 20 MB, 101 s).
   - GIF: `fps=15,scale=800:450`, `palettegen=max_colors=200:stats_mode=diff`, then `paletteuse=dither=none:diff_mode=rectangle` (about 22 MB, under Gmail's 25 MB limit).

## Short value-proposition GIF (`scenes.mjs`)

About 27 s of faceless 3D figures, made with Three.js and rendered frame by frame like the film.

- **The old way:** the bar five deep and a stressed bartender with a declined, dropped card. A wait timer runs and a walked-out counter climbs.
- **With Rounds:**
  - Guests scan the QR code on the bar. A phone inset shows the viewfinder.
  - They order and tip on the phone.
  - Bartenders claim tipped orders, and the tips are counted.
  - Checkout sends the order straight to the bar; the captions say so.
  - At the bar, one scan of the pickup QR, or the code word and last name, matches the guest to their order. The caption says it replaces running a card, so it does not read as a second order.
  - Guests order another round.
- **End card:** the neon sign.

Setup: in `<work-dir>`, run `npm i three@0.170.0` and copy the two Instrument Sans woff2 files there. Then run `node scripts/demo-video/scenes.mjs <work-dir> <logo-dir> [workers]`. It renders about 800 frames in about 10 minutes on 3 workers, using SwiftShader WebGL. Frames go to `<work-dir>/out/`. Encode them the same way as the film.

The figures, counters and dollar amounts are an illustration, not measured results.
