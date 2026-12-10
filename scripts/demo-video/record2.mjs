// Records the real Rounds app (demo mode, simulated payments) as an edit list for compose3.mjs:
// still screens, smooth scroll clips (captured frame by frame), typing, and tap targets, all on one timeline.
// The app runs unchanged, with the demo-only big-tip feature on (tips of 25% or more). For the recording only,
// the workspace tabs, the account menu, toasts and the local demo scanner are hidden, and the header logo is shown
// in its settled state (the app's own reduced-motion look) so it does not replay its animation in every screenshot.
// Usage: node record2.mjs <work dir> [logo dir, unused]
import { chromium } from 'playwright';
import { mkdtemp, writeFile, readFile, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

const dir = process.argv[2];
const FFMPEG = process.env.FFMPEG || '/usr/local/lib/python3.13/site-packages/imageio_ffmpeg/binaries/ffmpeg-linux-x86_64-v9.0.2';
const DSF = 3;   // screenshots at 3x, so the push-ins stay sharp
await rm(dir + '/rec', { recursive: true, force: true }); await mkdir(dir + '/rec', { recursive: true });
const app = await createApplication({ dataDir: await mkdtemp(join(tmpdir(), 'rounds-ad-')), workerInterval: 400, demo: true,
  bigTip: { minTipBps: 2500 }, owner: { username: 'owner-ad', passwordHash: await hashPassword('ad password 1') } });
const url = await app.listen(0);
// The bar phone's camera is Chromium's fake capture device. It plays <dir>/cam.y4m, a clip of the guest's phone held up
// to it, made from a screenshot of her real pickup ticket once it exists (Chromium opens the file when the camera starts).
// The app's own scanner decodes it, exactly as it would a real camera; the recording waits for "QR matched this order",
// which only a real decode shows (the demo's fallback pick after 1.8 s does not).
const camClip = dir + '/cam.y4m';
await rm(camClip, { force: true });
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + camClip] });

const css = `html{scroll-behavior:auto!important}
.logo,.logo *{animation:none!important}
#account,.toast{display:none!important}
#roles,#demo-scanner{display:none!important}
input{caret-color:transparent}`;

// Each person has their own device: a separate browser context with its own demo session.
async function phone(role, dsf = DSF) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: dsf, bypassCSP: true });
  if (role === 'b') await context.grantPermissions(['camera'], { origin: url });
  await context.addInitScript(({ css }) => {
    sessionStorage.setItem('rounds:demo', 'on');
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
    });
  }, { css });
  const page = await context.newPage();
  await page.goto(`${url}/?venue=small-victories`); await page.evaluate(() => document.fonts.ready);
  return page;
}

// ---- The edit list ----
// g is Maya's phone, d is Dev's phone (both guests), b is the bar's phone (Sam, bartender). The film is for guests,
// so there is no manager scene.
// The film is a run of shots. Each shot is READ (the headline is the subject, the phones are blurred and still), then a
// rack focus, then WATCH (the acting phone is pushed in, the headline is gone). Every action is recorded inside WATCH.
// Spotlights mark the one control or row each beat is about; compose3 keeps it bright and dims the rest of the screen.
const E = { screens: { g: [], d: [], b: [], m: [] }, taps: [], spots: [], shots: [], scans: [], fps: 30, dsf: DSF };
let T = 0, n = 0;
const READ = 2.7, RACK = .6;
const hold = s => { T += s; };
async function capture(page, wait = 120) { await page.waitForTimeout(wait); const path = `${dir}/rec/${String(n++).padStart(4, '0')}.jpg`; await page.screenshot({ path, type: 'jpeg', quality: 90 }); return path; }
const show = (side, src, fade = .4) => E.screens[side].push({ t: T, src, fade });
async function still(page, side, fade = .4) { show(side, await capture(page), fade); }
const ease = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
const boxOf = async locator => { const b = await locator.boundingBox(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
// Scroll smoothly, capturing every frame. The spotlight is off while the screen moves.
async function scrollTo(page, side, y, secs) {
  const from = await page.evaluate(() => scrollY);
  const to = await page.evaluate(y => Math.max(0, Math.min(y, document.documentElement.scrollHeight - innerHeight)), y);
  if (Math.abs(to - from) < 2) return;
  if (secs < .05) { await page.evaluate(y => scrollTo(0, y), to); return; }
  E.spots.push({ t: T, side, box: null });
  const frames = Math.round(secs * E.fps), srcs = [];
  for (let i = 1; i <= frames; i++) { await page.evaluate(y => scrollTo(0, y), from + (to - from) * ease(i / frames)); srcs.push(await capture(page, 30)); }
  E.screens[side].push({ t: T, srcs, dur: secs }); T += secs;
}
async function bring(page, side, locator, at = .55, secs = 1.1) {
  const top = await locator.evaluate(el => el.getBoundingClientRect().top + scrollY + el.getBoundingClientRect().height / 2);
  await scrollTo(page, side, top - 844 * at, secs);
}
// The spotlight moves to the control, the finger travels to it and presses, then the real click happens.
// blur: true keeps the control itself in the dimmed, softened screen (only the finger and ripple show the tap), for
// buttons whose labels are jargon to a guest ("Authorize", "Claim & capture").
async function tap(page, side, locator, { approach = .9, settle = .25, spot = null, blur = false } = {}) {
  const box = await boxOf(locator);
  E.spots.push({ t: T, side, box: blur ? { x: box.x + box.w / 2, y: box.y + box.h / 2, w: 0, h: 0, none: true } : spot ? await boxOf(spot) : box });
  const entry = { t: T + approach, side, x: box.x + box.w / 2, y: box.y + box.h / 2 };
  E.taps.push(entry);
  T += approach;
  await locator.click();
  T += settle;
  return entry;
}
// Put the spotlight on part of a screen without a tap. s: optional zoom for the rest of the shot.
async function spot(page, side, locator, { pad = 0, also = null } = {}) {
  let box = await boxOf(locator);
  if (also) { const b = await boxOf(also), x = Math.min(box.x, b.x), y = Math.min(box.y, b.y);
    box = { x, y, w: Math.max(box.x + box.w, b.x + b.w) - x, h: Math.max(box.y + box.h, b.y + b.h) - y }; }
  E.spots.push({ t: T, side, box: { x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad } });
}
const unspot = side => E.spots.push({ t: T, side, box: null });
async function type(page, side, locator, text) {
  await tap(page, side, locator, { approach: .8, settle: .15 });
  await still(page, side, .2); hold(.2);
  for (const ch of text) { await page.keyboard.type(ch); await still(page, side, 0); hold(.1); }
}
// One shot: READ for the headline, the rack focus, then WATCH. side is the acting phone; other is a second phone in frame.
// Headline lines are separated by "|". zoom is how far WATCH pushes in (2 = twice the phone's size on the frame).
function shot(role, title, side, { other = null, zoom = 2.05, fy = null, read = READ } = {}) {
  E.shots.push({ kind: 'shot', t: T, watch: T + read + RACK, role, title, side, other, zoom, fy });
  T += read + RACK;
}
// A full-screen chapter card with its numeral (READ only).
function chapter(n, role, title, dur = 3.1) { E.shots.push({ kind: 'card', t: T, n, role, title }); T += dur; }

// The camera clip: the guest's phone, held up to the bar phone's camera, sharp within half a second.
async function camFor(page, qrBox) {
  await page.screenshot({ path: dir + '/ticket.png' });
  const cam = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const ticket = 'data:image/png;base64,' + (await readFile(dir + '/ticket.png')).toString('base64');
  await cam.setContent(`<body style="margin:0;width:960px;height:540px;overflow:hidden;background:radial-gradient(ellipse at 30% 20%,#3a2414,#120c10 60%,#07060a)">
  <div style="position:absolute;left:120px;top:60px;width:70px;height:70px;border-radius:50%;background:#ffb547;filter:blur(30px);opacity:.5"></div>
  <div style="position:absolute;left:780px;top:90px;width:90px;height:90px;border-radius:50%;background:#ff6fae;filter:blur(36px);opacity:.35"></div>
  <div style="position:absolute;left:820px;top:400px;width:60px;height:60px;border-radius:50%;background:#5ce1e6;filter:blur(30px);opacity:.3"></div>
  <div id="p" style="position:absolute;left:50%;top:50%;width:${390 * 1.25 + 24}px;height:${844 * 1.25 + 24}px;border-radius:64px;background:#0b0d14;padding:12px;box-shadow:0 0 0 2px #2b3045,0 30px 60px #000">
  <img src="${ticket}" style="width:${390 * 1.25}px;height:${844 * 1.25}px;border-radius:52px;display:block"></div></body>`);
  const qx = (qrBox.x + qrBox.width / 2) * 1.25 + 12, qy = (qrBox.y + qrBox.height / 2) * 1.25 + 12;
  await rm(dir + '/camf', { recursive: true, force: true }); await mkdir(dir + '/camf');
  const FRAMES = 150, SHARP = 15;
  for (let i = 0; i < FRAMES; i++) {
    const p = Math.min(1, i / SHARP), e = 1 - Math.pow(1 - p, 3), t = i / 30;
    const s = .8 + .2 * e, rot = 8 * (1 - e) + 1.2 * Math.sin(t * 1.7), dx = 140 * (1 - e) + 4 * Math.sin(t * 2.3), dy = 60 * (1 - e) + 3 * Math.cos(t * 1.9);
    const blur = i < SHARP ? 6 * (1 - e) : 0;
    await cam.evaluate(({ s, rot, dx, dy, blur, qx, qy }) => {
      const p = document.getElementById('p');
      p.style.transformOrigin = `${qx}px ${qy}px`;
      p.style.transform = `translate(${-qx + dx}px,${-qy + dy}px) rotate(${rot}deg) scale(${s})`;
      p.style.filter = blur ? `blur(${blur}px)` : 'none';
    }, { s, rot, dx, dy, blur, qx, qy });
    await cam.screenshot({ path: `${dir}/camf/${String(i).padStart(3, '0')}.png` });
  }
  await cam.close();
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', '30', '-i', dir + '/camf/%03d.png', '-pix_fmt', 'yuv420p', camClip]);
  await rm(dir + '/camf', { recursive: true, force: true });
}

// The bar phone scans through its real camera path and must land on "QR matched this order" (a real decode, not the
// demo's fallback pick). The viewfinder frames are captured as they come.
async function scan(guestSide) {
  const scanButton = bar.getByRole('button', { name: 'Scan pickup QR' });
  await bring(bar, 'b', scanButton, .35, .9); hold(.3);
  await tap(bar, 'b', scanButton);
  await bar.locator('#pickup-camera').waitFor();
  await spot(bar, 'b', bar.locator('.demo-viewfinder'));
  const entry = { t: T, side: guestSide }; E.scans.push(entry);
  const srcs = [];
  const matched = bar.getByText('QR matched this order', { exact: false });
  for (let i = 0; i < 60 && !(await matched.isVisible()); i++) srcs.push(await capture(bar, 0));
  if (await matched.isVisible()) srcs.pop();
  const dur = 2.3;
  E.screens.b.push({ t: T, srcs, dur }); T += dur;
  entry.match = T;
  await matched.waitFor({ timeout: 5000 });
}

// Place a real demo order from another guest's device (not filmed): two drinks, a tip, a name, simulated payment.
async function sideOrder(first, last, drinks, tipLabel) {
  const page = await phone('x', 1);
  await page.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
  for (const d of drinks) await page.getByRole('button', { name: 'Add ' + d, exact: true }).click();
  await page.getByRole('button', { name: tipLabel, exact: true }).first().click();
  await page.getByLabel('First name', { exact: true }).fill(first);
  await page.getByLabel('Last name', { exact: true }).fill(last);
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByRole('button', { name: 'Authorize demo order', exact: true }).click();
  await page.getByRole('img', { name: 'Pickup QR for the bartender' }).waitFor();
  await page.waitForTimeout(600);
}

const guest = await phone('g');
const bar = await phone('b');
// Choose each device's workspace without showing the tabs: on a real bar, these are different people's devices.
const pick = (page, name) => page.evaluate(name => [...document.querySelectorAll('#roles button')].find(el => el.textContent.trim() === name).click(), name);
await pick(bar, 'Bartender');
await bar.waitForTimeout(700);
await still(bar, 'b', 0);
await guest.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
await still(guest, 'g', 0);

// ================= 1 Order =================
// The intro (the logo writing on) is 0 to 4.8 s in compose3.
T = 4.8;
chapter(1, 'guest', 'Order');
shot('guest', 'Scan the QR.|No app.', 'g', { zoom: 1.7 });
E.disclosure = T;
await spot(guest, 'g', guest.getByRole('heading', { name: 'What are we drinking?' }), { pad: 8 }); hold(2.4);

shot('guest', 'Build the round.', 'g');
const margarita = guest.getByRole('button', { name: 'Add Margarita', exact: true });
await bring(guest, 'g', margarita, .45, 1.3); hold(.2);
await tap(guest, 'g', margarita, { spot: margarita.locator('xpath=ancestor::article[1]') }); await still(guest, 'g', .25); hold(1.0);
const mule1 = guest.getByRole('button', { name: 'Add Moscow mule', exact: true });
await bring(guest, 'g', mule1, .45, 1.0); hold(.2);
await tap(guest, 'g', mule1, { spot: mule1.locator('xpath=ancestor::article[1]') }); await still(guest, 'g', .25); hold(1.0);

const tip = guest.getByRole('button', { name: '20%', exact: true }).first();
await bring(guest, 'g', tip, .4, .01); await still(guest, 'g', 0);
shot('guest', 'Tip up front.', 'g');
await tap(guest, 'g', tip, { spot: guest.locator('.tip-grid').first() }); await still(guest, 'g', .25); hold(1.4);
await type(guest, 'g', guest.getByLabel('First name', { exact: true }), 'Maya'); hold(.2);
await type(guest, 'g', guest.getByLabel('Last name', { exact: true }), 'Chen'); hold(.5);
await guest.getByLabel('Last name', { exact: true }).evaluate(el => el.blur());

const checkout = guest.getByRole('button', { name: 'Check out your round' });
await bring(guest, 'g', checkout, .55, .01); await still(guest, 'g', 0);
shot('guest', 'One tap. Card checked,|not charged yet.', 'g', { zoom: 2.3 });
await tap(guest, 'g', checkout);
await guest.getByRole('region', { name: 'Checkout' }).waitFor();
const pay = guest.getByRole('button', { name: 'Authorize demo order', exact: true });
await bring(guest, 'g', pay, .55, .01);
await still(guest, 'g', .45); hold(.5);
await tap(guest, 'g', pay, { blur: true });
const qr = guest.getByRole('img', { name: 'Pickup QR for the bartender' });
await qr.waitFor(); await guest.evaluate(() => scrollTo(0, 0)); await guest.waitForTimeout(300);
await still(guest, 'g', .45); hold(.7);   // still dimmed: the code is the next shot's subject
const qrBox = await qr.boundingBox();

shot('guest', 'Her pickup code.', 'g', { zoom: 1.7 });
await spot(guest, 'g', qr, { pad: 6, also: guest.locator('.pickup-word') }); hold(2.8);
await camFor(guest, qrBox);

// ================= 2 Claim =================
chapter(2, 'bartender', 'Show your code');
await bar.locator('.claim-row').first().waitFor();
await bar.waitForTimeout(400);
await still(bar, 'b', 0);
shot('bartender', 'Sam sees|your order.', 'b');
await spot(bar, 'b', bar.locator('.claim-row').first(), { pad: 6 }); hold(2.6);

shot('bartender', 'Show your code.|Sam scans it.', 'b', { other: 'g' });
await scan('g');
await still(bar, 'b', .3);
await spot(bar, 'b', bar.getByText('QR matched this order', { exact: false }), { pad: 6 }); hold(2.0);

shot('bartender', 'Sam checks|it’s really you.', 'b');
await spot(bar, 'b', bar.getByRole('dialog').locator('.dialog-order'), { pad: 10 }); hold(1.8);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox'), { spot: bar.getByRole('dialog').locator('.check-field') }); await still(bar, 'b', .2); hold(1.0);

shot('bartender', 'You pay when|Sam starts it.', 'b');
await tap(bar, 'b', bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }), { blur: true });
await bar.getByRole('button', { name: /^Mark prepared/ }).first().waitFor(); await bar.evaluate(() => scrollTo(0, 0));
await bar.waitForTimeout(200);
await still(bar, 'b', 0); hold(.3);
await spot(bar, 'b', bar.locator('.ticket').first(), { pad: 4 }); hold(2.0);

// ================= 3 Pick up =================
await guest.getByRole('region', { name: 'Show this screen to collect your drinks' }).waitFor({ timeout: 15000 });
chapter(3, 'guest', 'Pick up');
await still(guest, 'g', 0);
shot('guest', 'Hold up|your screen.', 'g', { zoom: 1.08 });
hold(2.4);

shot('bartender', 'Sam makes it.|You grab it.', 'b');
const prep = () => bar.getByRole('button', { name: /^Mark prepared/ }).first();
await bring(bar, 'b', prep(), .5, .01); await still(bar, 'b', 0);
await tap(bar, 'b', prep()); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.6);
await tap(bar, 'b', prep(), { approach: .8 }); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.8);
const handoff = bar.getByRole('button', { name: 'Hand off' }).first();
await tap(bar, 'b', handoff);
await bar.getByRole('dialog').waitFor(); await still(bar, 'b', .35); hold(.6);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox'), { approach: .8, spot: bar.getByRole('dialog').locator('.check-field') }); await still(bar, 'b', .2); hold(.5);
await tap(bar, 'b', bar.getByRole('button', { name: 'Mark handed off', exact: true }), { approach: .8 });
await bar.waitForTimeout(500); hold(.9);   // the shot ends on the handoff itself, not on the empty list after it

// ================= 4 Big tips =================
// Two more guests order from their own phones (real demo orders, not filmed): ordinary tips, so they wait in order.
await sideOrder('Priya', 'Nair', ['Paloma', 'Moscow mule'], '18%');
await sideOrder('Theo', 'Walsh', ['Old Fashioned'], '20%');
const dev = await phone('d');
await dev.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
await bar.waitForFunction(() => document.querySelectorAll('.claim-row').length === 2, null, { timeout: 15000 });
chapter(4, 'bartender', 'Big tips');
const mule = dev.getByRole('button', { name: 'Add Paloma', exact: true });
await bring(dev, 'd', mule, .45, .01);
await still(dev, 'd', 0);
shot('guest', 'Tip more,|get served faster.', 'd');
await tap(dev, 'd', mule, { spot: mule.locator('xpath=ancestor::article[1]') }); await still(dev, 'd', .25); hold(.5);
const marg2 = dev.getByRole('button', { name: 'Add Margarita', exact: true });
await tap(dev, 'd', marg2, { approach: .7, spot: marg2.locator('xpath=ancestor::article[1]') }); await still(dev, 'd', .25); hold(.6);
const big = dev.getByRole('button', { name: '30%', exact: true }).first();
await bring(dev, 'd', big, .3, 1.3); hold(.2);
await tap(dev, 'd', big, { spot: dev.locator('.tip-grid').first() });
await dev.locator('.big-tip-note.is-on').waitFor(); await still(dev, 'd', .35); hold(.9);
await spot(dev, 'd', dev.locator('.big-tip-note'), { pad: 6 }); hold(2.8);

// The bar phone, before Dev pays: two ordinary rounds, oldest first. Then Dev's round lands on top.
const waitList = bar.locator('#waiting-orders');
await bring(bar, 'b', waitList, .5, .01);
await still(bar, 'b', 0);
shot('bartender', 'Sam sees|big tips first.', 'b', { zoom: 2.3 });
await spot(bar, 'b', waitList, { pad: 6 }); hold(2.6);
await dev.getByLabel('First name', { exact: true }).fill('Dev');
await dev.getByLabel('Last name', { exact: true }).fill('Patel');
await dev.getByRole('button', { name: 'Check out your round' }).click();
await dev.getByRole('button', { name: 'Authorize demo order', exact: true }).click();
const devQr = dev.getByRole('img', { name: 'Pickup QR for the bartender' });
await devQr.waitFor();
await bar.waitForFunction(() => document.querySelectorAll('.claim-row').length === 3, null, { timeout: 15000 });
await bar.waitForTimeout(300);
await still(bar, 'b', 0); hold(.5);   // a hard cut: Dev's round is on top
await spot(bar, 'b', bar.locator('.claim-row').first(), { pad: 6 }); hold(3.0);

// Dev's pickup code with marquee lights: one seamless 0.8 s cycle of the app's own chase, captured frame by frame.
await dev.evaluate(() => scrollTo(0, 0)); await dev.waitForTimeout(400);
{
  const srcs = [], LOOP = 24;
  for (let i = 0; i < LOOP; i++) {
    await dev.evaluate(ms => document.getAnimations().filter(a => a.animationName === 'marquee-chase').forEach(a => { a.pause(); a.currentTime = ms; }), 800 * i / LOOP);
    srcs.push(await capture(dev, 20));
  }
  E.screens.d.push({ t: T, srcs, loop: .8, fade: .4 });
}
shot('guest', 'Marquee lights|at pickup.', 'd', { zoom: 1.45 });
await spot(dev, 'd', dev.locator('.pickup-hero')); hold(2.8);
E.outro = T;
E.duration = T + 14.5;
await writeFile(dir + '/edit.json', JSON.stringify(E));
console.log('captured', n, 'outro at', T.toFixed(1), 'total', E.duration.toFixed(1), 's');
await browser.close(); await app.close(); process.exit(0);
