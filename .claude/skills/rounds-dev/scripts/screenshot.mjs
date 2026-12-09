#!/usr/bin/env node
// Screenshot Rounds at several widths and report layout problems.
//
//   node .claude/skills/rounds-dev/scripts/screenshot.mjs [url|--local] [options]
//
//   url            Page to open, e.g. http://127.0.0.1:4317 or https://roundsdrinks.onrender.com
//   --local        Start a throwaway Rounds server on a temp data dir instead (default if no url)
//   --widths=390,1280   Viewport widths in px (default 390,1280; height 844 / 900)
//   --click="Manager"   Click this button (exact accessible name) before each shot; repeatable
//   --out=DIR      Output folder (default: $TMPDIR/rounds-shots)
//   --full         Full-page screenshot instead of the viewport
//
// Chromium: uses PW_CHROMIUM if set (e.g. /opt/pw-browsers/chromium), else Playwright's own.
// Exit code 1 if any width has horizontal overflow or a page error. Never point it at a
// page that would take a real payment; it only navigates and clicks what you name.
import { chromium } from 'playwright';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const hit = args.filter(a => a.startsWith(`--${name}=`)).map(a => a.slice(name.length + 3));
  return hit.length ? hit : fallback;
};
const widths = opt('widths', ['390,1280'])[0].split(',').map(Number).filter(Boolean);
const clicks = opt('click', []);
const out = opt('out', [join(tmpdir(), 'rounds-shots')])[0];
const full = args.includes('--full');
let url = args.find(a => !a.startsWith('--'));

let app, dataDir;
if (!url || args.includes('--local')) {
  const { createApplication } = await import(new URL('../../../../src/server.mjs', import.meta.url));
  dataDir = await mkdtemp(join(tmpdir(), 'rounds-shot-'));
  app = await createApplication({ dataDir, workerInterval: 1000 });
  url = await app.listen(0);
}

await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined });
let failed = false;
try {
  for (const width of widths) {
    const context = await browser.newContext({
      viewport: { width, height: width < 600 ? 844 : 900 },
      deviceScaleFactor: width < 600 ? 2 : 1,
      serviceWorkers: 'block', // avoid stale app-shell caches between runs
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // A signed-out page gets a 401 from the session check; that is expected, not a failure.
    page.on('console', m => { if (m.type() === 'error' && !/status of 401/.test(m.text())) errors.push(`console: ${m.text()}`); });
    await page.goto(url, { waitUntil: 'networkidle' });
    for (const name of clicks) await page.getByRole('button', { name, exact: true }).first().click();
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const slug = clicks.length ? '-' + clicks.join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-') : '';
    const file = join(out, `rounds-${width}${slug}.png`);
    await page.screenshot({ path: file, fullPage: full });
    const ok = overflow <= 0 && errors.length === 0;
    if (!ok) failed = true;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${width}px  ${file}  overflow=${overflow}px  errors=${errors.length}`);
    for (const e of errors) console.log(`     ${e}`);
    await context.close();
  }
} finally {
  await browser.close();
  await app?.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
