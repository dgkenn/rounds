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
// to it, made from a screenshot of their real pickup ticket. Chromium opens the file each time the camera starts, so the
// clip is rewritten for each guest. The app's own scanner decodes it, exactly as it would a real camera.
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
// g is Maya's phone, d is Dev's phone (both guests), b is the bar's phone (Sam, bartender), m is Jordan's phone (manager).
const E = { screens: { g: [], d: [], b: [], m: [] }, taps: [], focus: [], layouts: [], texts: [], cards: [], steps: [], scans: [], fps: 30, dsf: DSF };
let T = 0, n = 0;
const hold = s => { T += s; };
async function capture(page, wait = 120) { await page.waitForTimeout(wait); const path = `${dir}/rec/${String(n++).padStart(4, '0')}.jpg`; await page.screenshot({ path, type: 'jpeg', quality: 90 }); return path; }
const show = (side, src, fade = .4) => E.screens[side].push({ t: T, src, fade });
async function still(page, side, fade = .4) { show(side, await capture(page), fade); }
const ease = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
// Scroll smoothly, capturing every frame.
async function scrollTo(page, side, y, secs) {
  const from = await page.evaluate(() => scrollY);
  const to = await page.evaluate(y => Math.max(0, Math.min(y, document.documentElement.scrollHeight - innerHeight)), y);
  if (Math.abs(to - from) < 2) return;
  const frames = Math.round(secs * E.fps), srcs = [];
  for (let i = 1; i <= frames; i++) { await page.evaluate(y => scrollTo(0, y), from + (to - from) * ease(i / frames)); srcs.push(await capture(page, 30)); }
  E.screens[side].push({ t: T, srcs, dur: secs }); T += secs;
}
// Bring an element to a comfortable spot on screen (fraction of the viewport height).
async function bring(page, side, locator, at = .55, secs = 1.1) {
  const top = await locator.evaluate(el => el.getBoundingClientRect().top + scrollY + el.getBoundingClientRect().height / 2);
  await scrollTo(page, side, top - 844 * at, secs);
}
// The finger travels to the element, presses it, then the real click happens. compose3 pushes the camera in on every tap.
async function tap(page, side, locator, { approach = .9, settle = .25, s } = {}) {
  const box = await locator.boundingBox();
  const entry = { t: T + approach, side, x: box.x + box.width / 2, y: box.y + box.height / 2, ...(s && { s }) };
  E.taps.push(entry);
  T += approach;
  await locator.click();
  T += settle;
  return entry;
}
// Push the camera in on part of a screen without a tap. s is the zoom (2 = twice the phone's normal size).
async function focus(page, side, locator, dur, s, dy = 0) {
  const box = await locator.boundingBox();
  const entry = { t: T, side, y: box.y + box.height / 2 + dy, dur, s };
  E.focus.push(entry); return entry;
}
async function type(page, side, locator, text) {
  const entry = await tap(page, side, locator, { approach: .8, settle: .15 });
  const from = T;
  await still(page, side, .2); hold(.25);
  for (const ch of text) { await page.keyboard.type(ch); await still(page, side, 0); hold(.11); }
  entry.stay = T - from;
}
// A headline with either one supporting line (sub) or one value callout (call: [role, label, line]).
const text = (role, title, { sub = '', call = null } = {}) => E.texts.push({ t: T, role, title, sub, call });
const layout = (name, dur = 1.1, zoom = null) => E.layouts.push({ t: T, dur, name, zoom });
const step = i => E.steps.push({ t: T, i });
// A full-screen chapter card: the phones leave, the numbered card plays, the next device comes in.
function chapter(away, n, role, title, sub, dur = 3.0) { layout(away, 1.0); hold(.75); E.cards.push({ t: T, dur, n, role, title, sub }); step(n - 1); T += dur; }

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
  await focus(bar, 'b', bar.locator('#pickup-camera'), 3.2, 1.9);
  const entry = { t: T, side: guestSide }; E.scans.push(entry); layout(guestSide === 'g' ? 'scanClose' : 'devScanClose', 1.0);
  const srcs = [];
  const matched = bar.getByText('QR matched this order', { exact: false });
  for (let i = 0; i < 60 && !(await matched.isVisible()); i++) srcs.push(await capture(bar, 0));
  if (await matched.isVisible()) srcs.pop();
  const dur = 3.0;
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
const office = await phone('m');
// Choose each device's workspace without showing the tabs: on a real bar, these are different people's devices.
const pick = (page, name) => page.evaluate(name => [...document.querySelectorAll('#roles button')].find(el => el.textContent.trim() === name).click(), name);
await pick(bar, 'Bartender'); await pick(office, 'Manager');
await bar.waitForTimeout(700);
await still(bar, 'b', 0);
await guest.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
await still(guest, 'g', 0);

// ================= 1 Order =================
// Intro is 0 to 5 s (compose). Then chapter 1's card, then Maya's phone rises in.
T = 5.0;
E.cards.push({ t: T, dur: 3.0, n: 1, role: 'guest', title: 'Order', sub: 'Maya orders from her spot at the bar.' }); step(0); T += 3.0;
layout('guest', 1.3); hold(.3);
text('guest', 'Scan. Order. Pay.', { sub: 'Maya scans the QR on the bar. The menu opens in her browser.' });
hold(3.2);
const margarita = guest.getByRole('button', { name: 'Add Margarita', exact: true });
await bring(guest, 'g', margarita, .45, 1.5); hold(.3);
text('guest', 'No app. No waving.', { call: ['guest', 'Guests', 'No waiting to order'] });
await tap(guest, 'g', margarita); await still(guest, 'g', .25); hold(1.1);
const espresso = guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true });
await bring(guest, 'g', espresso, .45, 1.2); hold(.3);
await tap(guest, 'g', espresso); await still(guest, 'g', .25); hold(1.4);

text('guest', 'Build the round.', { sub: 'She picks a 20% tip and adds a name for pickup.' });
const tip = guest.getByRole('button', { name: '20%', exact: true }).first();
await bring(guest, 'g', tip, .35, 1.5); hold(.6);
await tap(guest, 'g', tip); await still(guest, 'g', .25); hold(.6);
await type(guest, 'g', guest.getByLabel('First name', { exact: true }), 'Maya'); hold(.3);
await type(guest, 'g', guest.getByLabel('Last name', { exact: true }), 'Chen'); hold(.6);
await guest.getByLabel('Last name', { exact: true }).evaluate(el => el.blur());
const checkout = guest.getByRole('button', { name: 'Check out your round' });
await bring(guest, 'g', checkout, .55, 1.0); hold(.3);
await tap(guest, 'g', checkout);
await guest.getByRole('region', { name: 'Checkout' }).waitFor(); await guest.evaluate(() => scrollTo(0, 0));
await still(guest, 'g', .45);
text('guest', 'Clear prices.', { sub: 'Tax, tip and the Rounds fee, all shown before paying.' });
hold(.6);
{ const totals = guest.locator('.price-lines').first(); await bring(guest, 'g', totals, .5, 1.0); await focus(guest, 'g', totals, 2.6, 2.0); hold(3.4); }
const pay = guest.getByRole('button', { name: 'Authorize demo order', exact: true });
text('guest', 'One tap to pay.', { sub: 'Her card is only held for now. Nothing is charged yet.' });
await bring(guest, 'g', pay, .55, 1.3); hold(.8);
await tap(guest, 'g', pay);
const qr = guest.getByRole('img', { name: 'Pickup QR for the bartender' });
await qr.waitFor(); await guest.evaluate(() => scrollTo(0, 0)); await guest.waitForTimeout(300);
await still(guest, 'g', .45);
const qrBox = await qr.boundingBox(); E.qr = { g: qrBox };
text('guest', 'Her pickup ticket.', { sub: 'A colour, a number and a word, plus a QR for the bar.' });
hold(.5); await focus(guest, 'g', qr, 3.2, 1.5, 60); hold(4.2);
await camFor(guest, qrBox);

// ================= 2 Claim =================
chapter('away1', 2, 'bartender', 'Claim', 'Sam runs Rounds on the bar’s own phone.');
await bar.locator('.claim-row').first().waitFor();
await bar.waitForTimeout(400);
await still(bar, 'b', 0);
layout('bar', 1.3);
text('bartender', 'The order lands.', { sub: 'Maya’s round is on the bar phone the moment she pays.' });
hold(1.2);
await focus(bar, 'b', bar.locator('.claim-row').first(), 2.6, 2.0); hold(3.6);

layout('scan', 1.4);
text('bartender', 'Sam scans her QR.', { sub: 'One scan matches Maya to her round.' });
hold(2.2);
await scan('g');
layout('scan', 1.2);
await still(bar, 'b', .3);
hold(.4);
text('bartender', 'ID check built in.', { sub: 'Sam checks her name and that she can be served.' });
await focus(bar, 'b', bar.getByRole('dialog').getByText('Chen', { exact: true }).first(), 2.2, 2.0); hold(2.8);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox')); await still(bar, 'b', .2); hold(.8);
text('bartender', 'Charged only when claimed.', { call: ['manager', 'Bars', 'Card charged only when a bartender claims the round'] });
hold(2.0);
await tap(bar, 'b', bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }));
await bar.getByRole('button', { name: /^Mark prepared/ }).first().waitFor(); await bar.evaluate(() => scrollTo(0, 0));
await still(bar, 'b', .4); hold(2.4);

// ================= 3 Pick up =================
await guest.getByRole('region', { name: 'Show this screen to collect your drinks' }).waitFor({ timeout: 15000 });
chapter('away2', 3, 'guest', 'Pick up', 'Maya’s phone shows her code. Sam makes the round.');
await still(guest, 'g', 0);
layout('split', 1.4); hold(.4);
text('guest', 'Easy to spot.', { sub: 'Maya’s screen turns her pickup colour.' });
hold(3.4);
layout('barFocus', 1.2);
text('bartender', 'Made and handed over.', { call: ['bartender', 'Bartenders', 'No shouting names'] });
hold(1.2);
const prep = () => bar.getByRole('button', { name: /^Mark prepared/ }).first();
await bring(bar, 'b', prep(), .5, .9); hold(.3);
await tap(bar, 'b', prep()); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.6);
await tap(bar, 'b', prep(), { approach: .8 }); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.8);
await guest.waitForTimeout(1200); await still(guest, 'g', .5); hold(1.0);
const handoff = bar.getByRole('button', { name: 'Hand off' }).first();
await tap(bar, 'b', handoff);
await bar.getByRole('dialog').waitFor(); await still(bar, 'b', .35); hold(.9);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox'), { approach: .9 }); await still(bar, 'b', .2); hold(.6);
await tap(bar, 'b', bar.getByRole('button', { name: 'Mark handed off', exact: true }), { approach: .9 });
await bar.waitForTimeout(500); await bar.evaluate(() => scrollTo(0, 0)); await still(bar, 'b', .35); hold(.8);
await guest.waitForTimeout(1500); await still(guest, 'g', .5); hold(2.0);

// ================= 4 Big tips =================
// Two more guests order from their own phones (real demo orders, not filmed): ordinary tips, so they wait in order.
await sideOrder('Priya', 'Nair', ['Paloma', 'Moscow mule'], '18%');
await sideOrder('Theo', 'Walsh', ['Old Fashioned'], '20%');
const dev = await phone('d');
await dev.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
await still(dev, 'd', 0);
await bar.waitForFunction(() => document.querySelectorAll('.claim-row').length === 2, null, { timeout: 15000 });
chapter('away3', 4, 'bartender', 'Big tips', 'It’s busy. Two rounds are waiting. Then Dev orders.');
layout('dev', 1.3); hold(.3);
text('guest', 'Tip big, get served first.', { sub: 'A tip of 25% or more goes to the top of the list.' });
const mule = dev.getByRole('button', { name: 'Add Moscow mule', exact: true });
await bring(dev, 'd', mule, .45, 1.2); hold(.2);
await tap(dev, 'd', mule); await still(dev, 'd', .25); hold(.5);
const marg2 = dev.getByRole('button', { name: 'Add Margarita', exact: true });
await tap(dev, 'd', marg2, { approach: .7 }); await still(dev, 'd', .25); hold(.6);
const big = dev.getByRole('button', { name: '30%', exact: true }).first();
await bring(dev, 'd', big, .3, 1.4); hold(.3);
await tap(dev, 'd', big); await dev.locator('.big-tip-note.is-on').waitFor(); await still(dev, 'd', .35);
hold(.4);
await focus(dev, 'd', dev.locator('.big-tip-note'), 3.6, 2.1); hold(4.6);
// Dev's name and checkout happen off camera while the bar phone is on screen.

// The bar phone, before Dev pays: two ordinary rounds, oldest first.
const waitList = bar.locator('#waiting-orders');
await bring(bar, 'b', waitList, .42, .01);
await still(bar, 'b', 0);
layout('bar', 1.3);
text('bartender', 'Sam sees the tip before he pours.', { call: ['bartender', 'Bartenders', 'Bigger tips, shown up front'] });
const listFocus = await focus(bar, 'b', waitList, 0, 2.3, 60);
hold(3.4);
await dev.getByLabel('First name', { exact: true }).fill('Dev');
await dev.getByLabel('Last name', { exact: true }).fill('Patel');
await dev.getByRole('button', { name: 'Check out your round' }).click();
await dev.getByRole('button', { name: 'Authorize demo order', exact: true }).click();
const devQr = dev.getByRole('img', { name: 'Pickup QR for the bartender' });
await devQr.waitFor();
await bar.waitForFunction(() => document.querySelectorAll('.claim-row').length === 3, null, { timeout: 15000 });
await bar.waitForTimeout(300);
await still(bar, 'b', .7);
hold(4.6);
listFocus.dur = T - listFocus.t - 1.0;

// Dev's pickup ticket with marquee lights: one seamless 0.8 s cycle of the app's own chase, captured frame by frame.
await dev.evaluate(() => scrollTo(0, 0)); await dev.waitForTimeout(400);
const devQrBox = await devQr.boundingBox(); E.qr.d = devQrBox;
{
  const srcs = [], LOOP = 24;
  for (let i = 0; i < LOOP; i++) {
    await dev.evaluate(ms => document.getAnimations().filter(a => a.animationName === 'marquee-chase').forEach(a => { a.pause(); a.currentTime = ms; }), 800 * i / LOOP);
    srcs.push(await capture(dev, 20));
  }
  E.screens.d.push({ t: T, srcs, loop: .8, fade: .4 });
}
layout('dev', 1.3);
text('guest', 'Marquee lights at pickup.', { call: ['guest', 'Guests', 'Faster service when it’s busy'] });
hold(.6); await focus(dev, 'd', dev.locator('.pickup-hero'), 3.0, 1.3, -40); hold(4.0);
await dev.evaluate(() => document.getAnimations().filter(a => a.animationName === 'marquee-chase').forEach(a => a.play()));
await camFor(dev, devQrBox);
await bar.evaluate(() => scrollTo(0, 0));
await still(bar, 'b', 0);
layout('devScan', 1.4); hold(1.4);
text('bartender', 'Dev’s round is claimed first.', { sub: 'Two rounds are still waiting.' });
await scan('d');
layout('devScan', 1.2);
await still(bar, 'b', .3); hold(.6);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox')); await still(bar, 'b', .2); hold(.5);
await tap(bar, 'b', bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }));
await bar.getByRole('button', { name: /^Mark prepared/ }).first().waitFor(); await bar.evaluate(() => scrollTo(0, 0));
await bar.waitForTimeout(300);
await still(bar, 'b', .4); hold(.6);
{ const waiting = bar.locator('.claim-row').first(); await bring(bar, 'b', waiting, .5, 1.0); await focus(bar, 'b', bar.locator('#waiting-orders'), 2.4, 2.0, 30); hold(3.2); }

// ================= 5 The books =================
chapter('away4', 5, 'manager', 'The books', 'Jordan, the manager, checks the night on another device.');
await pick(office, 'Manager');
await office.getByText('Books', { exact: true }).waitFor(); await office.waitForTimeout(1200);
await still(office, 'm', 0);
layout('manager', 1.3);
text('manager', 'Books that balance.', { call: ['manager', 'Bars', 'Every dollar reconciled'] });
hold(1.2);
await focus(office, 'm', office.getByText('Books', { exact: true }), 3.2, 2.0, -40); hold(4.4);
// The close-out sheet: tonight's tips, from both rounds.
{
  const closeTab = office.getByRole('tab', { name: 'Close out' }).or(office.getByRole('button', { name: 'Close out', exact: true })).first();
  const tipsRow = office.locator('.receipt-line', { hasText: 'Tips' }).first();
  try {
    await tap(office, 'm', closeTab);
    await tipsRow.waitFor({ timeout: 6000 });
    await office.waitForTimeout(400);
    await still(office, 'm', .4); hold(.4);
    await bring(office, 'm', tipsRow, .5, 1.2);
    E.tipsLine = await tipsRow.innerText();
    text('manager', 'Every tip, on the sheet.', { sub: 'Both rounds’ tips, ready for close-out.' });
    await focus(office, 'm', tipsRow, 3.4, 2.1); hold(4.4);
  } catch (error) { console.log('close-out tips not shown:', error.message.split('\n')[0]); await office.screenshot({ path: dir + '/closeout-miss.png' }); }
}

E.outro = T;
E.duration = T + 19;
await writeFile(dir + '/edit.json', JSON.stringify(E));
console.log('captured', n, 'outro at', T.toFixed(1), 'total', E.duration.toFixed(1), 's', 'tips line', E.tipsLine);
await browser.close(); await app.close(); process.exit(0);
