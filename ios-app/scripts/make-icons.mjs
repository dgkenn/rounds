// Renders the App Store icon (1024 px, square, no transparency: iOS rounds the corners itself) and the launch
// splash (2732 px) from the site's logo in public/icon.svg. Run from the repository root:
//   node ios-app/scripts/make-icons.mjs
// Needs Playwright's Chromium (PW_CHROMIUM to point at another build) and ffmpeg (FFMPEG) to drop the alpha channel.
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const svg = (await readFile('public/icon.svg', 'utf8')).replace(/<rect[^>]*\/>/, '');
const assets = 'ios-app/ios/App/App/Assets.xcassets';
const ffmpeg = process.env.FFMPEG ?? 'ffmpeg';
const page = (size, scale) => `<!doctype html><html><body style="margin:0;width:${size}px;height:${size}px;display:grid;place-items:center;
  background:radial-gradient(circle at 50% 45%, #1b2550 0%, #0e1630 55%, #0b1026 100%)">
  <div style="width:${Math.round(size * scale)}px;height:${Math.round(size * scale)}px;filter:drop-shadow(0 0 ${size / 40}px rgba(255,95,168,.55)) drop-shadow(0 0 ${size / 18}px rgba(242,178,58,.25))">
  ${svg.replace('<svg ', '<svg width="100%" height="100%" ')}</div></body></html>`;

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const work = await mkdtemp(join(tmpdir(), 'rounds-icons-'));
try {
  for (const [name, size, scale, targets] of [
    ['icon', 1024, 1.06, [`${assets}/AppIcon.appiconset/AppIcon-512@2x.png`]],
    ['splash', 2732, 0.3, [`${assets}/Splash.imageset/splash-2732x2732.png`, `${assets}/Splash.imageset/splash-2732x2732-1.png`, `${assets}/Splash.imageset/splash-2732x2732-2.png`]],
  ]) {
    const tab = await browser.newPage({ viewport: { width: size, height: size } });
    await tab.setContent(page(size, scale));
    const raw = join(work, `${name}.png`);
    await writeFile(raw, await tab.screenshot({ omitBackground: false }));
    for (const target of targets) execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', raw, '-pix_fmt', 'rgb24', target]);
    await tab.close();
  }
} finally {
  await browser.close();
  await rm(work, { recursive: true, force: true });
}
console.log('Wrote the app icon and launch splash.');
