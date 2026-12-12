// Bakes the iPhone app's launch sign into one picture (public/boot/sign-<hash>.webp) and its layout (public/boot/sign.json).
//
// Why: the launch sign is the header's neon sign drawn about 15 times larger. Its glows are SVG filters, which WebKit draws
// on the CPU, and every strike of the lighting redraws all of them: smooth in the header, a stutter full screen on an iPhone
// (user, 2026-12-12: "still glitchy … only on the app"). Baked, each part is a picture the phone's GPU fades in and out
// and moves; nothing is redrawn while it plays.
//
// The parts are drawn one at a time, in paint order (dark tubes, ring arcs, mug, rays, then each letter), from the header's
// own markup (public/index.html) and styles (public/styles.css), lit and still, each trimmed to its glow and packed into one
// image. Run it after changing the sign: npm run boot:sign. Needs Playwright's Chromium (PW_CHROMIUM for another build).
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootSignSource } from './boot-sign-source.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
const out = join(pub, 'boot');
// Pixels per unit of the sign's drawing (viewBox 386 × 128). At launch the sign is 38% of the screen's longer side wide:
// 324 to 363 points on today's iPhones, 972 to 1089 pixels at 3×, so 2.8 per unit is about one pixel per screen pixel.
const scale = 2.8;
const margin = 70; // units of room around the sign for the glow (the widest blur is 16 units)
const box = { x: 12, y: 40, width: 386, height: 128 };

const { svg, hash: source } = bootSignSource(await readFile(join(pub, 'index.html'), 'utf8'), await readFile(join(pub, 'styles.css'), 'utf8'));
const parts = [
  { part: 'off', show: '.logo-off' },
  ...[1, 2, 3, 4].map((n) => ({ part: `arc-${n}`, show: `.logo-arc-${n}` })),
  { part: 'mug', show: '.logo-mug' },
  { part: 'rays', show: '.logo-rays' },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ part: `letter-${n}`, show: `.logo-word tspan:nth-child(${n})` })),
];
const width = Math.ceil((box.width + 2 * margin) * scale);
const height = Math.ceil((box.height + 2 * margin) * scale);
const page = `<!doctype html><html><head><link rel="stylesheet" href="/styles.css"><style>
  html, body { margin: 0; background: transparent !important; overflow: hidden; }
  body::before, body::after { display: none !important; }
  .logo { position: absolute; left: ${margin * scale}px; top: ${margin * scale}px; width: ${box.width * scale}px; height: ${box.height * scale}px; }
  .hidden { visibility: hidden !important; }
</style></head><body>${svg.replace('class="logo"', 'class="logo logo-still"')}</body></html>`;

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
try {
  const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await tab.route('http://sign.local/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ body: page, contentType: 'text/html' });
    try { return route.fulfill({ body: await readFile(join(pub, path)), contentType: path.endsWith('.css') ? 'text/css' : path.endsWith('.woff2') ? 'font/woff2' : 'application/octet-stream' }); } catch { return route.fulfill({ status: 404 }); }
  });
  await tab.goto('http://sign.local/');
  await tab.evaluate(async () => { await document.fonts.load('74px Pacifico'); await document.fonts.ready; });
  if (!(await tab.evaluate(() => document.fonts.check('74px Pacifico')))) throw new Error('Pacifico did not load.');
  const shots = [];
  for (const { part, show } of parts) {
    await tab.evaluate((selector) => {
      const shown = document.querySelector(selector);
      for (const node of document.querySelectorAll('.logo-off, .logo-off *, .logo-on *')) node.classList.toggle('hidden', !(node === shown || node.contains(shown) || shown.contains(node)));
    }, show);
    shots.push({ part, png: (await tab.screenshot({ omitBackground: true })).toString('base64') });
  }
  // Trim each part to its pixels, pack them in rows, and encode the sheet, all in the browser's canvas.
  const sheet = await tab.evaluate(async ({ shots, frame }) => {
    const pieces = [];
    for (const { part, png } of shots) {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      let left = image.width, top = image.height, right = -1, bottom = -1;
      for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
        if (data[(y * image.width + x) * 4 + 3] > 1) { if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y; }
      }
      if (right < 0) throw new Error(`Part ${part} drew nothing.`);
      if (left === 0 || top === 0 || right === image.width - 1 || bottom === image.height - 1) throw new Error(`Part ${part}'s glow reaches the edge: raise the margin.`);
      pieces.push({ part, image, left, top, width: right - left + 1, height: bottom - top + 1 });
    }
    const sheetWidth = 2048;
    let x = 0, y = 0, row = 0;
    for (const piece of pieces) {
      if (x + piece.width > sheetWidth) { x = 0; y += row + 2; row = 0; }
      Object.assign(piece, { sx: x, sy: y });
      x += piece.width + 2;
      row = Math.max(row, piece.height);
    }
    const canvas = new OffscreenCanvas(sheetWidth, y + row);
    const context = canvas.getContext('2d');
    for (const piece of pieces) context.drawImage(piece.image, piece.left, piece.top, piece.width, piece.height, piece.sx, piece.sy, piece.width, piece.height);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.92 });
    const bytes = [...new Uint8Array(await blob.arrayBuffer())];
    const round = (value) => Math.round(value * 1e5) / 1e5;
    return { bytes, width: canvas.width, height: canvas.height, layers: pieces.map(({ part, left, top, width, height, sx, sy }) => ({
      part,
      // Where the part sits, as fractions of the sign's box (the header's viewBox), and where it is in the sheet, in pixels.
      x: round((left - frame.x) / frame.width), y: round((top - frame.y) / frame.height), w: round(width / frame.width), h: round(height / frame.height),
      sx, sy, sw: width, sh: height,
    })) };
  }, { shots, frame: { x: margin * scale, y: margin * scale, width: box.width * scale, height: box.height * scale } });
  const bytes = Buffer.from(sheet.bytes);
  const name = `sign-${createHash('sha256').update(bytes).digest('hex').slice(0, 10)}.webp`;
  await mkdir(out, { recursive: true });
  for (const old of await readdir(out)) if (/^sign-[0-9a-f]{10}\.webp$/.test(old) && old !== name) await unlink(join(out, old));
  await writeFile(join(out, name), bytes);
  await writeFile(join(out, 'sign.json'), `${JSON.stringify({ source, image: `/boot/${name}`, width: sheet.width, height: sheet.height, aspect: `${box.width} / ${box.height}`, layers: sheet.layers }, null, 1)}\n`);
  console.log(`Wrote public/boot/${name} (${sheet.width}×${sheet.height}, ${Math.round(bytes.length / 1024)} KB) and public/boot/sign.json (${sheet.layers.length} parts).`);
} finally {
  await browser.close();
}
