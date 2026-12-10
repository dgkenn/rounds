// Renders the App Store icon (1024 px, square, no transparency: iOS rounds the corners itself) and the launch
// splash (2732 px) as the lit bar sign from the site's header (public/index.html .logo, styled in public/styles.css):
// white-hot tubes with a coloured bloom, the pink ring with the mug, and "Rounds" in script. On the icon the word sits
// across the top left, in front of the ring, which breaks behind the letters like a real sign's tubes. Run from the
// repository root:
//   node ios-app/scripts/make-icons.mjs [--preview=<dir>]
// --preview also writes the icon masked to iOS's rounded shape at home-screen sizes, for checking by eye.
// Needs Playwright's Chromium (PW_CHROMIUM to point at another build) and ffmpeg (FFMPEG) to drop the alpha channel.
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const assets = 'ios-app/ios/App/App/Assets.xcassets';
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';
const preview = process.argv.find((arg) => arg.startsWith('--preview='))?.slice('--preview='.length);
const pacifico = (await readFile('public/fonts/pacifico-latin-400-normal.woff2')).toString('base64');

// The same shapes as the header logo (mug drawn in a 62 x 80 box).
const mug = `<path class="beer" d="M10.5 24.5h35v41a4 4 0 0 1-4 4h-27a4 4 0 0 1-4-4z"/>
  <path class="glass" d="M8 22V66a6 6 0 0 0 6 6H42a6 6 0 0 0 6-6V22M48 33h6a8 8 0 0 1 8 8v9a8 8 0 0 1-8 8h-6"/>
  <path class="foam" d="M6 22c-5-5-1-13 6-12c2-7 12-9 17-3c5-5 13-3 15 4c6 0 9 6 6 11z"/>`;

// Neon: a white-hot core, a thin coloured edge, then wider and fainter blooms. k scales the glow to the drawing size.
const glow = (k, core, edge, bloom, alpha) =>
  `drop-shadow(0 0 ${1.5 * k}px ${core}) drop-shadow(0 0 ${2.5 * k}px ${edge}) drop-shadow(0 0 ${5 * k}px ${edge}) drop-shadow(0 0 ${14 * k}px ${edge}) drop-shadow(0 0 ${30 * k}px rgba(${bloom}, ${alpha}))`;
const style = (k, tube, word, glass = 5.5, foam = 5, mugK = k) => `
  @font-face { font-family: Pacifico; src: url(data:font/woff2;base64,${pacifico}) format('woff2'); }
  html, body { margin: 0; }
  body { background: radial-gradient(circle at 55% 52%, #1a2452 0%, #0e1630 52%, #080c1f 100%); }
  svg { display: block; }
  path, circle { fill: none; stroke-linecap: round; stroke-linejoin: round; }
  .ring { stroke: #FFF4F8; stroke-width: ${tube}; filter: ${glow(k, '#FF5AA5', '#FF3D92', '255, 61, 146', 0.75)}; }
  .glass { stroke: #FFF9EC; stroke-width: ${glass}; filter: ${glow(mugK, '#FFC05A', '#FFA826', '255, 168, 38', 0.7)}; }
  .beer { fill: #FFC23D; fill-opacity: .9; stroke: none; filter: drop-shadow(0 0 ${6 * mugK}px rgba(255, 176, 40, .8)); }
  .foam { fill: #FFFDF6; fill-opacity: .55; stroke: #FFFFFF; stroke-width: ${foam}; filter: ${glow(mugK, '#CFE0FF', '#A9C8FF', '169, 200, 255', 0.7)}; }
  .word { font-family: Pacifico; fill: #FFFFFF; stroke: #FFFFFF; stroke-width: ${word}; filter: ${glow(k, '#7FF3F7', '#3FD8E0', '63, 216, 224', 0.75)}; }
  .gap { font-family: Pacifico; fill: #000; stroke: #000; stroke-linejoin: round; }`;

// Icon: ring centre (585, 600), radius 290; the mug sits in the ring as in the header (scale 1.08 at radius 52).
// Tubes are drawn thinner than the header's so the core stays a thin white line inside a strong colour bloom.
// "Rounds" runs uphill across the top left; where it crosses the ring, the ring is masked out around the letters.
const iconPage = () => {
  const r = 290, s = 1.08 * r / 52, k = 7;
  const word = `x="96" y="372" font-size="218" transform="rotate(-9 96 372)"`;
  return `<!doctype html><html><head><style>${style(k, 20, 4, 3.4, 3, k / s)}</style></head><body>
  <svg width="1024" height="1024" viewBox="0 0 1024 1024">
    <mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">
      <rect width="1024" height="1024" fill="#fff"/><text class="gap" ${word} stroke-width="46">Rounds</text>
    </mask>
    <g mask="url(#cut)"><circle class="ring" cx="585" cy="600" r="${r}"/></g>
    <g transform="translate(585 618) rotate(-12) scale(${s.toFixed(3)}) translate(-31 -40)">${mug}</g>
    <text class="word" ${word}>Rounds</text>
  </svg></body></html>`;
};

// Splash: the header sign as it is (viewBox 24 50 374 116), centred. The launch screen fills the phone with this square
// (scaleAspectFill), so a portrait iPhone shows only the middle ~46% of its width: the sign is 38% wide to fit inside that.
const splashPage = (size) => {
  const width = Math.round(size * 0.38), k = width / 374 * 0.9;
  return `<!doctype html><html><head><style>${style(k, 5.5, 1.8)} body { width: ${size}px; height: ${size}px; display: grid; place-items: center; }
  .word { font-size: 74px; }</style></head><body>
  <svg width="${width}" viewBox="24 50 374 116" style="overflow: visible">
    <path class="ring" d="M82 58a52 52 0 1 1-.01 0"/>
    <g transform="translate(82 112) rotate(-12) scale(1.08) translate(-31 -40)">${mug}</g>
    <text class="word" x="160" y="138">Rounds</text>
  </svg></body></html>`;
};

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const work = await mkdtemp(join(tmpdir(), 'rounds-icons-'));
const shoot = async (html, size, file) => {
  const tab = await browser.newPage({ viewport: { width: size, height: size } });
  await tab.setContent(html);
  await tab.evaluate(() => document.fonts.ready);
  if (!(await tab.evaluate(() => document.fonts.check('40px Pacifico')))) throw new Error('Pacifico did not load');
  await writeFile(file, await tab.screenshot({ timeout: 180000 }));
  await tab.close();
};
try {
  const icon = join(work, 'icon.png');
  await shoot(iconPage(), 1024, icon);
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', icon, '-pix_fmt', 'rgb24', `${assets}/AppIcon.appiconset/AppIcon-512@2x.png`]);
  const splash = join(work, 'splash.png');
  await shoot(splashPage(2732), 2732, splash);
  for (const name of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) {
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', splash, '-pix_fmt', 'rgb24', `${assets}/Splash.imageset/${name}`]);
  }
  if (preview) {
    // iOS masks the icon to a rounded square (corner radius about 22.4% of the side); show it at App Store and home-screen sizes.
    await mkdir(preview, { recursive: true });
    const data = (await readFile(icon)).toString('base64');
    const tile = (px) => `<img src="data:image/png;base64,${data}" style="width:${px}px;height:${px}px;border-radius:${px * 0.224}px">`;
    const tab = await browser.newPage({ viewport: { width: 1000, height: 560 } });
    await tab.setContent(`<body style="margin:0;padding:24px;display:flex;gap:28px;align-items:center;background:linear-gradient(135deg,#6b7fa8,#2a3550)">
      ${tile(512)}${tile(180)}${tile(120)}${tile(60)}</body>`);
    await tab.screenshot({ path: join(preview, 'icon-preview.png') });
    await tab.close();
  }
} finally {
  await browser.close();
  await rm(work, { recursive: true, force: true });
}
console.log('Wrote the app icon and launch splash.');
