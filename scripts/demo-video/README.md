# Demo video

Makes the branded walkthrough of one round (guest orders, bartender claims and hands off, manager sees the books) from the real app running in demo mode with simulated payments.

1. `node scripts/demo-video/record.mjs <work-dir> <logo-dir>` starts a throwaway demo server and drives a guest phone and a bartender phone with Playwright. It writes screenshots to `<work-dir>/shots/` and the step list to `<work-dir>/frames.json`. For the recording only, the header logo is swapped for the neon sign from `<logo-dir>/animation-options.html` (the logo mockup page). The app itself is not changed.
2. `node scripts/demo-video/compose.mjs <work-dir> <logo-dir>` lays the screens out as branded frames: a neon intro, four captioned beats with crossfades and tap ripples, and a closing card. The intro uses the sign animation frames in `<logo-dir>/aframes/`. Output goes to `<work-dir>/out2/` with `list.json` (frame durations).
3. Encode with ffmpeg (for example from `pip install imageio-ffmpeg`), using a concat list built from `list.json`:
   - GIF: `palettegen`, then `paletteuse=dither=none:diff_mode=rectangle` at 15 fps (about 4 MB).
   - MP4: `libx264 -crf 20` at 30 fps (about 1.3 MB).

`<work-dir>` also needs `instrument-sans-latin-400-normal.woff2` and `-600-` copied from `public/fonts/`. The scripts expect Chromium at `/opt/pw-browsers/chromium`.

## Version 6: the walkthrough with the focus system (current)

For friends and family who have never used a bar app: plain words, the guest's side first, the bartender only where it explains what the guest sees, no manager scene and no pitch to bars. About 2 min 23 s at 1920x1080, 30 fps, no audio. Every moment is either READ (one hero headline, 120 to 150 px, the phones blurred and dimmed behind it) or WATCH (the acting phone pushed in to fill the frame, a spotlight on the one control or row that matters, the rest of its screen dimmed and softened, no text). Each shot is READ, a 0.6 s rack focus, then WATCH. Four chapter cards with a big numeral (Order, Show your code, Pick up, Big tips), two value cards and an end card ("Try it: roundsdrinks.onrender.com") are READ only. The intro and end card use the app's own logo (`public/index.html` and `public/styles.css`): the ring is traced, the mug drops and fills once, "Rounds" is written in neon.

1. `node scripts/demo-video/record2.mjs <work-dir>` starts a throwaway demo server with the demo-only big-tip feature on (`bigTip: { minTipBps: 2500 }`) and drives separate devices with Playwright: Maya's phone (guest, 20% tip), the bar phone (Sam) and Dev's phone (guest, 30% tip). Two more guests, Priya Nair (18%) and Theo Walsh (20%), place real demo orders from their own, unfilmed browser contexts, so Dev's big-tip round lands on top of two real waiting rows. Screenshots are taken at 3x so the push-ins stay sharp. The bar phone scans Maya's real pickup QR through Chromium's fake camera (`<work-dir>/cam.y4m`, rendered from her ticket); the recording waits for "QR matched this order", which only a real decode shows. Dev's marquee lights are captured as one seamless 0.8 s cycle of the app's own animation. Output: `<work-dir>/edit.json` (shots with READ and WATCH times, screens, taps, spotlights) and `<work-dir>/rec/`. Takes about 2.5 minutes.
2. `node scripts/demo-video/compose3.mjs <work-dir> x 2` renders the frames to `<work-dir>/out3/` (about 4,300 frames, about 6 minutes on 2 workers). `STILLS=1 OUT=/anim` renders an animatic (each READ and WATCH at its fullest) to `<work-dir>/anim/`; `FRAMES=0,300,900` renders single frames.
3. Encode: `ffmpeg -framerate 30 -i out3/%05d.jpg -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart -an rounds-walkthrough-v6.mp4`.

`<work-dir>` needs the four woff2 files from `public/fonts/` (Instrument Sans 400 and 600, Pacifico, Big Shoulders). The scripts expect Chromium at `/opt/pw-browsers/chromium` and ffmpeg at the imageio-ffmpeg path (or `FFMPEG=`). The second argument of compose3 (the old logo mockup directory) is no longer used.

## Version 6: the short "Why Rounds" (`short-*.mjs`)

About 79 s at 1920x1080, 30 fps, no audio. Every moment is either READ (one hero headline, everything else blurred and
dimmed) or WATCH (the phone pushed in, one spotlit control or row bright and sharp, the rest of the screen dimmed),
joined by a 0.6 s rack focus. The 3D is used only for the opening bar (A1, A2) and a short insert of a guest pointing a
phone at the bar's QR stand (A5). Everything else is the real app in demo mode, or type on a navy field.

1. `node scripts/demo-video/short-record.mjs <work-dir>` starts a throwaway demo server with simulated payments and big
   tips on (`bigTip: { minTipBps: 2500 }`), and drives separate devices, each its own browser context and demo session:
   Maya's phone (two drinks, 20% tip, pay), the bar phone (scans her pickup QR through Chromium's fake camera, which
   plays a clip of her real ticket; the app's own scanner decodes it to "QR matched this order"), two more guests whose
   ordinary rounds (18% and 20%) wait in the bar's list, and Dev, who taps 30%. As in `record2.mjs`, only the workspace
   tabs, the demo scanner and toasts are hidden; the header logo is the app's own. It writes `<work-dir>/rec/*.jpg` and
   `<work-dir>/rec.json` (named stills, scroll clips, tap points, element boxes). Maya's round is claimed off camera so
   the list holds only the two ordinary rounds before Dev's lands. Dev's marquee chase is captured by stepping its CSS
   animation, one frame per video frame.
2. `node scripts/demo-video/short-scene.mjs <work-dir> [workers]` renders the 3D plates to `<work-dir>/plates/{a1,a2,a5}/`
   (Three.js 0.170 in headless Chromium with SwiftShader; ACES tone mapping, soft shadows, one warm key, cyan and pink rim
   lights, exponential haze, dimmed bottle shelf). `<work-dir>` needs `node_modules/three` (`npm i three@0.170.0`). The QR
   on the stand encodes the venue URL `/api/venue-qr` prints. About 3 minutes on 2 workers.
3. `node scripts/demo-video/short-compose.mjs <work-dir> [workers]` writes `<work-dir>/short-stage.html` and renders the
   frames to `<work-dir>/out/`. `<work-dir>` needs the Instrument Sans 400/600 and Pacifico woff2 files from
   `public/fonts/`. The logo is the live header logo, taken from `public/index.html` and `public/styles.css`, with its
   animations stepped frame by frame (ring, mug fills once and stays full, "Rounds" written in neon). `SHEET=1` prints
   the shot list (READ start, WATCH start, end); `FRAMES=0,300` renders only those frames. About 6 minutes on 2 workers.
4. Encode: `ffmpeg -framerate 30 -i out/%05d.jpg -c:v libx264 -preset slow -crf 18 -pix_fmt yuv420p -movflags +faststart rounds-short-v6.mp4`.

The 3D figures are an illustration. The app screens are the real app in demo mode; payments are simulated.

## Version 3: the 1080p film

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
