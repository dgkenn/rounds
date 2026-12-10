// Records the real Rounds app (demo mode, simulated payments, big tips on) for the short "Why Rounds" (short-compose.mjs).
// Each person has their own device (a separate browser context and demo session): Maya (guest), the bar phone,
// two ordinary guests whose rounds wait in the bar's list, and Dev, who tips 30%. Nothing in the app is changed;
// as in record2.mjs, only the workspace tabs, the demo scanner and toasts are hidden.
// Writes <work-dir>/rec/*.jpg and <work-dir>/rec.json: named stills, frame sequences, tap points and element boxes.
// Usage: node scripts/demo-video/short-record.mjs <work-dir>
import { chromium } from 'playwright';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

const dir = process.argv[2];
const FFMPEG = process.env.FFMPEG || '/usr/local/lib/python3.13/site-packages/imageio_ffmpeg/binaries/ffmpeg-linux-x86_64-v9.0.2';
await rm(dir + '/rec', { recursive: true, force: true }); await mkdir(dir + '/rec', { recursive: true });
const app = await createApplication({ dataDir: await mkdtemp(join(tmpdir(), 'rounds-short-')), workerInterval: 400, demo: true,
  bigTip: { minTipBps: 2500 }, owner: { username: 'owner-short', passwordHash: await hashPassword('short password 1') } });
const url = await app.listen(0);
const camClip = dir + '/cam.y4m';
await rm(camClip, { force: true });
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + camClip] });
const hide = '#roles,#demo-scanner,.toast{display:none!important}input{caret-color:transparent}';

async function phone(role = 'g') {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  if (role === 'b') await context.grantPermissions(['camera'], { origin: url });
  await context.addInitScript(hide => {
    sessionStorage.setItem('rounds:demo', 'on');
    document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = hide; document.head.appendChild(s); });
  }, hide);
  const page = await context.newPage();
  await page.goto(`${url}/?venue=small-victories`); await page.evaluate(() => document.fonts.ready);
  return page;
}
const pick = (page, name) => page.evaluate(name => [...document.querySelectorAll('#roles button')].find(el => el.textContent.trim() === name).click(), name);

// ---- capture helpers ----
const R = { fps: 30, assets: {} };
let n = 0;
async function shot(page) { await page.waitForTimeout(150); const f = `${String(n++).padStart(4, '0')}.jpg`; await page.screenshot({ path: `${dir}/rec/${f}`, type: 'jpeg', quality: 93 }); return f; }
async function still(page, name, extra = {}) { R.assets[name] = { src: await shot(page), scrollY: await page.evaluate(() => scrollY), ...extra }; return R.assets[name]; }
const box = async locator => { const b = await locator.boundingBox(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
const ease = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
// A smooth scroll, one captured frame per video frame.
async function scrollClip(page, name, to, secs) {
  const from = await page.evaluate(() => scrollY);
  to = await page.evaluate(y => Math.max(0, Math.min(y, document.documentElement.scrollHeight - innerHeight)), to);
  const frames = Math.round(secs * R.fps), srcs = [];
  for (let i = 1; i <= frames; i++) { await page.evaluate(y => scrollTo(0, y), from + (to - from) * ease(i / frames)); srcs.push(await shot(page)); }
  R.assets[name] = { srcs, dur: secs };
}
const centerY = async locator => locator.evaluate(el => el.getBoundingClientRect().top + scrollY + el.getBoundingClientRect().height / 2);
// The tap point (viewport coordinates) is recorded, then the real click happens.
async function tap(locator, name) { const b = await box(locator); R.assets[name + ':tap'] = { x: b.x + b.w / 2, y: b.y + b.h / 2 }; await locator.click(); }

// A guest's round, placed with the real UI (used for the ordinary guests and their tips).
async function order(page, drinks, tipLabel, first, last) {
  await page.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
  for (const d of drinks) { await page.getByRole('button', { name: 'Add ' + d, exact: true }).click(); await page.waitForTimeout(250); }
  await page.getByRole('button', { name: tipLabel, exact: true }).first().click(); await page.waitForTimeout(250);
  await page.getByLabel('First name', { exact: true }).fill(first); await page.getByLabel('Last name', { exact: true }).fill(last);
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByRole('region', { name: 'Checkout' }).waitFor();
  await page.getByRole('button', { name: 'Authorize demo order', exact: true }).click();
  await page.getByRole('img', { name: 'Pickup QR for the bartender' }).waitFor();
}

const guest = await phone('g');
const bar = await phone('b');
await pick(bar, 'Bartender');

// ===== A5: the menu opens =====
await guest.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
await guest.waitForTimeout(4000);   // the header sign finishes lighting
await still(guest, 'menu', { heading: await box(guest.getByRole('heading', { name: 'What are we drinking?' })) });

// ===== A6: two drinks, 20% tip, check out, pay =====
await tap(guest.getByRole('button', { name: 'Add Vodka soda', exact: true }), 'add1'); await still(guest, 'add1');
await tap(guest.getByRole('button', { name: 'Add Gin & tonic', exact: true }), 'add2'); await still(guest, 'add2');
{
  const bagBtn = guest.locator('.mobile-bag button');
  await tap(bagBtn, 'bag');
  await guest.waitForTimeout(500);
  const to = await guest.evaluate(() => scrollY); await guest.evaluate(() => scrollTo(0, 0));
  const tipY = await centerY(guest.getByRole('button', { name: '20%', exact: true }).first());
  await scrollClip(guest, 'toBag', Math.max(to, tipY - 844 * .42), .8);
}
await tap(guest.getByRole('button', { name: '20%', exact: true }).first(), 'tip20');
await guest.waitForTimeout(300); await still(guest, 'tip20');
// The name for pickup is typed off camera (A6 shows drinks, tip and pay only).
await guest.getByLabel('First name', { exact: true }).fill('Maya'); await guest.getByLabel('Last name', { exact: true }).fill('Chen');
await guest.getByLabel('Last name', { exact: true }).evaluate(el => el.blur());
{ const c = guest.getByRole('button', { name: 'Check out your round' }); await scrollClip(guest, 'toCheckout', await centerY(c) - 844 * .6, .7); }
await still(guest, 'atCheckout');
await tap(guest.getByRole('button', { name: 'Check out your round' }), 'checkout');
await guest.getByRole('region', { name: 'Checkout' }).waitFor(); await guest.evaluate(() => scrollTo(0, 0)); await guest.waitForTimeout(300);
await still(guest, 'checkoutTop');
{ const p = guest.getByRole('button', { name: 'Authorize demo order', exact: true }); await scrollClip(guest, 'toPay', await centerY(p) - 844 * .6, .7); }
await still(guest, 'atPay');
await tap(guest.getByRole('button', { name: 'Authorize demo order', exact: true }), 'pay');
const qr = guest.getByRole('img', { name: 'Pickup QR for the bartender' });
await qr.waitFor(); await guest.evaluate(() => scrollTo(0, 0)); await guest.waitForTimeout(600);

// ===== A7: the pickup code, the bar phone scans it =====
await still(guest, 'ticket', { qr: await box(qr), hero: await box(guest.locator('.pickup-hero')), name: await box(guest.locator('.pickup-name')) });
await guest.screenshot({ path: dir + '/ticket.png' });
{
  // The bar phone's camera: Maya's phone held up to it (Chromium's fake camera plays this clip; the app's own scanner decodes it).
  const qb = R.assets.ticket.qr;
  const cam = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const ticket = 'data:image/png;base64,' + (await readFile(dir + '/ticket.png')).toString('base64');
  await cam.setContent(`<body style="margin:0;width:960px;height:540px;overflow:hidden;background:radial-gradient(ellipse at 30% 20%,#3a2414,#120c10 60%,#07060a)">
  <div style="position:absolute;left:120px;top:60px;width:70px;height:70px;border-radius:50%;background:#ffb547;filter:blur(30px);opacity:.5"></div>
  <div style="position:absolute;left:780px;top:90px;width:90px;height:90px;border-radius:50%;background:#ff6fae;filter:blur(36px);opacity:.35"></div>
  <div id="p" style="position:absolute;left:50%;top:50%;width:${390 * 1.25 + 24}px;height:${844 * 1.25 + 24}px;border-radius:64px;background:#0b0d14;padding:12px;box-shadow:0 0 0 2px #2b3045,0 30px 60px #000">
  <img src="${ticket}" style="width:${390 * 1.25}px;height:${844 * 1.25}px;border-radius:52px;display:block"></div></body>`);
  const qx = (qb.x + qb.w / 2) * 1.25 + 12, qy = (qb.y + qb.h / 2) * 1.25 + 12;
  await rm(dir + '/camf', { recursive: true, force: true }); await mkdir(dir + '/camf');
  const FRAMES = 150, SHARP = 18;
  for (let i = 0; i < FRAMES; i++) {
    const p = Math.min(1, i / SHARP), e = 1 - Math.pow(1 - p, 3), t = i / 30;
    const s = .62 + .38 * e, rot = 12 * (1 - e) + 1.2 * Math.sin(t * 1.7), dx = 220 * (1 - e) + 4 * Math.sin(t * 2.3), dy = 100 * (1 - e) + 3 * Math.cos(t * 1.9);
    const blur = i < SHARP ? 3 + 9 * (1 - e) : 0;
    await cam.evaluate(({ s, rot, dx, dy, blur, qx, qy }) => {
      const p = document.getElementById('p'); p.style.transformOrigin = `${qx}px ${qy}px`;
      p.style.transform = `translate(${-qx + dx}px,${-qy + dy}px) rotate(${rot}deg) scale(${s})`; p.style.filter = blur ? `blur(${blur}px)` : 'none';
    }, { s, rot, dx, dy, blur, qx, qy });
    await cam.screenshot({ path: `${dir}/camf/${String(i).padStart(3, '0')}.png` });
  }
  await cam.close();
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', '30', '-i', dir + '/camf/%03d.png', '-pix_fmt', 'yuv420p', camClip]);
  await rm(dir + '/camf', { recursive: true, force: true });
}
await bar.locator('.claim-row').first().waitFor();
await bar.evaluate(() => scrollTo(0, 0)); await bar.waitForTimeout(400);
await still(bar, 'barOne');
await tap(bar.getByRole('button', { name: 'Scan pickup QR' }), 'scan');
await bar.locator('#pickup-camera').waitFor();
R.assets.camBox = await box(bar.locator('#pickup-camera'));
{
  const srcs = [], matched = bar.getByText('QR matched this order', { exact: false });
  for (let i = 0; i < 60 && !(await matched.isVisible()); i++) srcs.push(await shot(bar));
  if (await matched.isVisible()) srcs.pop();
  R.assets.scanning = { srcs };
}
await bar.getByText('QR matched this order', { exact: false }).waitFor(); await bar.waitForTimeout(300);
await still(bar, 'matched', { line: await box(bar.getByText('QR matched this order', { exact: false })) });
// Off camera, Sam claims Maya's round, so the waiting list is empty again before the big-tip scene.
await bar.getByRole('dialog').getByRole('checkbox').check();
await bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
await bar.getByRole('button', { name: /^Mark prepared/ }).first().waitFor();

// ===== A10 setup: two ordinary rounds from two more guests' phones =====
const p1 = await phone('g'); await order(p1, ['Rum & Coke', 'Vodka soda'], '18%', 'Priya', 'Nair');
await bar.waitForTimeout(800);
const p2 = await phone('g'); await order(p2, ['Tequila soda'], '20%', 'Theo', 'Walsh');
const rows = () => bar.locator('#waiting-orders .claim-row');
// The bar's "Find an order" panel, scrolled to the same spot before and after, so the list's jump lines up.
const toList = () => bar.evaluate(() => scrollTo(0, document.querySelector('aside.claim').getBoundingClientRect().top + scrollY - 72));
for (let i = 0; i < 40 && await rows().count() < 2; i++) await bar.waitForTimeout(300);
await toList(); await bar.waitForTimeout(500);
const listBoxes = async () => { const out = []; for (let i = 0; i < await rows().count(); i++) out.push(await box(rows().nth(i))); return out; };
await still(bar, 'listBefore', { rows: await listBoxes(), panel: await box(bar.locator('aside.claim')) });

// ===== A9: Dev builds a round and taps 30% =====
const dev = await phone('g');
await dev.getByRole('heading', { name: 'What are we drinking?' }).waitFor(); await dev.waitForTimeout(3500);
await dev.getByRole('button', { name: 'Add Whiskey & Coke', exact: true }).click(); await dev.waitForTimeout(250);
await dev.getByRole('button', { name: 'Add Gin & tonic', exact: true }).click(); await dev.waitForTimeout(250);
await dev.locator('.mobile-bag button').click(); await dev.waitForTimeout(400);
{ const y = await centerY(dev.getByRole('button', { name: '30%', exact: true }).first()); await dev.evaluate(y => scrollTo(0, y - 844 * .36), y); await dev.waitForTimeout(300); }
await still(dev, 'devTip', { note: await box(dev.locator('.big-tip-note')) });
await tap(dev.getByRole('button', { name: '30%', exact: true }).first(), 'tip30');
await dev.waitForTimeout(300);
await still(dev, 'devBig', { note: await box(dev.locator('.big-tip-note')), row: await box(dev.locator('.tip-grid')) });
await dev.getByLabel('First name', { exact: true }).fill('Dev'); await dev.getByLabel('Last name', { exact: true }).fill('Patel');
await dev.getByRole('button', { name: 'Check out your round' }).click();
await dev.getByRole('region', { name: 'Checkout' }).waitFor();
await dev.getByRole('button', { name: 'Authorize demo order', exact: true }).click();
await dev.getByRole('img', { name: 'Pickup QR for the bartender' }).waitFor(); await dev.evaluate(() => scrollTo(0, 0)); await dev.waitForTimeout(800);

// ===== A10: the bar's list after Dev's round lands =====
for (let i = 0; i < 40 && await rows().count() < 3; i++) await bar.waitForTimeout(300);
await bar.evaluate(y => scrollTo(0, y), R.assets.listBefore.scrollY); await bar.waitForTimeout(500);
await still(bar, 'listAfter', { rows: await listBoxes(), chip: await box(bar.locator('.chip-big-tip').first()) });
// Dev's pickup code with marquee lights: the chase is one 0.8 s loop, captured at 30 fps by stepping its animation.
{
  const srcs = [];
  for (let i = 0; i < 24; i++) {
    await dev.evaluate(ms => document.getAnimations().filter(a => a.effect?.target?.closest?.('.pickup-hero')).forEach(a => { a.pause(); a.currentTime = ms; }), i * 800 / 24);
    srcs.push(await shot(dev));
  }
  R.assets.marquee = { srcs, loop: true, hero: await box(dev.locator('.pickup-hero')), mark: await box(dev.locator('.big-tip-mark')) };
}
await writeFile(dir + '/rec.json', JSON.stringify(R, null, 1));
console.log('captured', n, 'frames;', Object.keys(R.assets).length, 'assets');
await browser.close(); await app.close(); process.exit(0);
