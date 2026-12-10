// Records the real Rounds app (demo mode, simulated payments) as an edit list for compose3.mjs:
// still screens, smooth scroll clips (captured frame by frame), typing, and tap targets, all on one timeline.
// For the recording only, the header logo is swapped for the neon sign mockup (option 1a).
import { chromium } from 'playwright';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

const dir = process.argv[2], logoDir = process.argv[3];
await rm(dir + '/rec', { recursive: true, force: true }); await mkdir(dir + '/rec', { recursive: true });
const app = await createApplication({ dataDir: await mkdtemp(join(tmpdir(), 'rounds-ad-')), workerInterval: 400, demo: true,
  owner: { username: 'owner-ad', passwordHash: await hashPassword('ad password 1') } });
const url = await app.listen(0);
// The bar phone's camera is Chromium's fake capture device, fed a clip of Maya's phone held up to it (made below, once
// the real pickup QR exists). The app's own scanner decodes it, exactly as it would a real camera.
const camClip = dir + '/cam.y4m';
await rm(camClip, { force: true });
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + camClip] });

// The neon sign for the app header, from the logo mockup page.
const mock = await browser.newPage();
await mock.goto('file://' + logoDir + '/animation-options.html'); await mock.evaluate(() => document.fonts.ready);
const sign = await mock.evaluate(() => {
  const svg = document.querySelector('.card .wall .neon').cloneNode(true);
  document.body.appendChild(svg); svg.style.width = '430px';
  const box = svg.querySelector('.on').getBBox(); svg.remove();
  svg.setAttribute('viewBox', `${box.x - 6} ${box.y - 6} ${box.width + 12} ${box.height + 12}`);
  return { svg: svg.outerHTML, font: [...document.styleSheets[0].cssRules].find(rule => rule.cssText.startsWith('@font-face')).cssText };
});
await mock.close();
const glow = (core, halo) => `stroke:${core};filter:drop-shadow(0 0 1px ${halo}) drop-shadow(0 0 3px ${halo}) drop-shadow(0 0 8px ${halo})`;
const css = `${sign.font}
html{scroll-behavior:auto!important}
.brand .neon{display:block;height:46px;width:auto;overflow:visible}
.brand .neon path{fill:none;stroke-linecap:round;stroke-linejoin:round}.brand .neon .off{display:none}
.brand .neon .on *{animation:none!important;opacity:1!important}
.brand .t-cyan{${glow('#E6FDFF', '#3FD8E0')}}.brand .t-amber{${glow('#FFEFCF', '#FFA826')}}.brand .t-white{${glow('#FFFFFF', '#A9C8FF')}}.brand .t-pink{${glow('#FFE3EE', '#FF3D92')}}
.brand .w-amber{fill:#FFA826;fill-opacity:.2;stroke:none}
.brand .type-cyan{fill:#EFFEFF;filter:drop-shadow(0 0 1px #3FD8E0) drop-shadow(0 0 3px #3FD8E0) drop-shadow(0 0 9px #3FD8E0)}
.brand{animation:none!important}#account,.toast{display:none!important}
input{caret-color:transparent}`;

// Each person has their own device: a separate browser context with its own demo session.
async function phone(role) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, bypassCSP: true });
  if (role === 'b') await context.grantPermissions(['camera'], { origin: url });
  await context.addInitScript(({ css, svg, role }) => {
    sessionStorage.setItem('rounds:demo', 'on');
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style'); style.textContent = css + '#roles,#demo-scanner{display:none!important}';
      document.head.appendChild(style);
      const brand = document.querySelector('.brand'); if (brand) brand.innerHTML = svg;
    });
  }, { css, svg: sign.svg, role });
  const page = await context.newPage();
  await page.goto(`${url}/?venue=small-victories`); await page.evaluate(() => document.fonts.ready);
  return page;
}

// ---- The edit list ----
// Three people, three devices: g is Maya's phone (guest), b is the bar's phone (Sam, bartender), m is the office device (Jordan, manager).
const E = { screens: { g: [], b: [], m: [] }, taps: [], focus: [], layouts: [], texts: [], cards: [], steps: [], fps: 30 };
let T = 0, n = 0;
const hold = s => { T += s; };
async function capture(page) { await page.waitForTimeout(120); const path = `${dir}/rec/${String(n++).padStart(4, '0')}.jpg`; await page.screenshot({ path, type: 'jpeg', quality: 92 }); return path; }
const show = (side, src, fade = .4) => E.screens[side].push({ t: T, src, fade });
async function still(page, side, fade = .4) { show(side, await capture(page), fade); }
const ease = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
// Scroll smoothly, capturing every frame.
async function scrollTo(page, side, y, secs) {
  const from = await page.evaluate(() => scrollY);
  const to = await page.evaluate(y => Math.max(0, Math.min(y, document.documentElement.scrollHeight - innerHeight)), y);
  if (Math.abs(to - from) < 2) return;
  const frames = Math.round(secs * E.fps), srcs = [];
  for (let i = 1; i <= frames; i++) { await page.evaluate(y => scrollTo(0, y), from + (to - from) * ease(i / frames)); srcs.push(await capture(page)); }
  E.screens[side].push({ t: T, srcs, dur: secs }); T += secs;
}
// Bring an element to a comfortable spot on screen (fraction of the viewport height).
async function bring(page, side, locator, at = .55, secs = 1.1) {
  const top = await locator.evaluate(el => el.getBoundingClientRect().top + scrollY + el.getBoundingClientRect().height / 2);
  await scrollTo(page, side, top - 844 * at, secs);
}
// The finger travels to the element, presses it, then the real click happens. compose3 pushes the camera in on every tap.
async function tap(page, side, locator, { approach = .9, settle = .25 } = {}) {
  const box = await locator.boundingBox();
  const entry = { t: T + approach, side, x: box.x + box.width / 2, y: box.y + box.height / 2 };
  E.taps.push(entry);
  T += approach;
  await locator.click();
  T += settle;
  return entry;
}
// Push the camera in on part of a screen without a tap.
async function focus(page, side, locator, dur, s) {
  const box = await locator.boundingBox();
  E.focus.push({ t: T, side, y: box.y + box.height / 2, dur, s });
}
async function type(page, side, locator, text) {
  const entry = await tap(page, side, locator, { approach: .8, settle: .15 });
  const from = T;
  await still(page, side, .2); hold(.25);
  for (const ch of text) { await page.keyboard.type(ch); await still(page, side, 0); hold(.11); }
  entry.stay = T - from;
}
const text = (role, title, sub) => E.texts.push({ t: T, role, title, sub });
const layout = (name, dur = 1.1, zoom = null) => E.layouts.push({ t: T, dur, name, zoom });
const step = i => E.steps.push({ t: T, i });
// A full-screen scene card between people: the phones leave, the card plays, the next device comes in.
function card(away, role, title, sub, dur = 3.0) { layout(away, 1.0); hold(.75); E.cards.push({ t: T, dur, role, title, sub }); T += dur; }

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

// Intro is 0 to 5 s (compose). Maya's phone rises in at 4.4 s.
T = 4.4; layout('guest', 1.4); T = 5.0;
step(0);
text('guest', 'Scan. Order. Pay.', 'Maya scans the QR code on the bar. The menu opens in her phone’s browser: no app to download.');
hold(3.0);
const margarita = guest.getByRole('button', { name: 'Add Margarita', exact: true });
await bring(guest, 'g', margarita, .45, 1.5); hold(.3);
await tap(guest, 'g', margarita); await still(guest, 'g', .25); hold(1.1);
const espresso = guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true });
await bring(guest, 'g', espresso, .45, 1.2); hold(.3);
await tap(guest, 'g', espresso); await still(guest, 'g', .25); hold(1.2);

text('guest', 'Build the round.', 'Pick a tip and add a name for pickup.');
const tip = guest.getByRole('button', { name: '25%', exact: true }).first();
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
text('guest', 'Clear prices.', 'Tax, tip and the Rounds fee are all shown before paying.');
hold(.6); layout('guest', 1.0, { side: 'g', s: 1.1, fy: 330 }); hold(2.6); layout('guest', .9); hold(.4);
const pay = guest.getByRole('button', { name: 'Authorize demo order', exact: true });
text('guest', 'One tap to pay.', 'The card is only held for now. Nothing is charged yet.');
await bring(guest, 'g', pay, .55, 1.3); hold(.8);
await tap(guest, 'g', pay);
const qr = guest.getByRole('img', { name: 'Pickup QR for the bartender' });
await qr.waitFor(); await guest.evaluate(() => scrollTo(0, 0)); await guest.waitForTimeout(300);
await still(guest, 'g', .45);
const qrBox = await qr.boundingBox(); E.qr = qrBox;
text('guest', 'Her pickup ticket.', 'A colour, a number and a word, plus a QR code that only the bar can scan.');
hold(.5); layout('guest', 1.1, { side: 'g', s: 1.12, fy: qrBox.y + qrBox.height / 2 }); hold(3.4);

// The bar phone's camera: Maya's phone, held up to it, coming into focus. Rendered now that the real QR exists.
await guest.screenshot({ path: dir + '/ticket.png' });
{
  const cam = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const ticket = 'data:image/png;base64,' + (await (await import('node:fs/promises')).readFile(dir + '/ticket.png')).toString('base64');
  await cam.setContent(`<body style="margin:0;width:960px;height:540px;overflow:hidden;background:radial-gradient(ellipse at 30% 20%,#3a2414,#120c10 60%,#07060a)">
  <div style="position:absolute;left:120px;top:60px;width:70px;height:70px;border-radius:50%;background:#ffb547;filter:blur(30px);opacity:.5"></div>
  <div style="position:absolute;left:780px;top:90px;width:90px;height:90px;border-radius:50%;background:#ff6fae;filter:blur(36px);opacity:.35"></div>
  <div style="position:absolute;left:820px;top:400px;width:60px;height:60px;border-radius:50%;background:#5ce1e6;filter:blur(30px);opacity:.3"></div>
  <div id="p" style="position:absolute;left:50%;top:50%;width:${390 * 1.25 + 24}px;height:${844 * 1.25 + 24}px;border-radius:64px;background:#0b0d14;padding:12px;box-shadow:0 0 0 2px #2b3045,0 30px 60px #000">
  <img src="${ticket}" style="width:${390 * 1.25}px;height:${844 * 1.25}px;border-radius:52px;display:block"></div></body>`);
  const qx = (qrBox.x + qrBox.width / 2) * 1.25 + 12, qy = (qrBox.y + qrBox.height / 2) * 1.25 + 12;
  await rm(dir + '/camf', { recursive: true, force: true }); await mkdir(dir + '/camf');
  const FRAMES = 180, SHARP = 84;   // 2.8 s coming into view and out of focus, then held steady
  for (let i = 0; i < FRAMES; i++) {
    const p = Math.min(1, i / SHARP), e = 1 - Math.pow(1 - p, 3), t = i / 30;
    const s = .62 + .38 * e, rot = 14 * (1 - e) + 1.5 * Math.sin(t * 1.7), dx = 260 * (1 - e) + 5 * Math.sin(t * 2.3), dy = 120 * (1 - e) + 4 * Math.cos(t * 1.9);
    const blur = i < SHARP ? 4 + 10 * (1 - e) : 0;
    await cam.evaluate(({ s, rot, dx, dy, blur, qx, qy }) => {
      const p = document.getElementById('p');
      p.style.transformOrigin = `${qx}px ${qy}px`;
      p.style.transform = `translate(${-qx + dx}px,${-qy + dy}px) rotate(${rot}deg) scale(${s})`;
      p.style.filter = blur ? `blur(${blur}px)` : 'none';
    }, { s, rot, dx, dy, blur, qx, qy });
    await cam.screenshot({ path: `${dir}/camf/${String(i).padStart(3, '0')}.png` });
  }
  await cam.close();
  execFileSync(process.env.FFMPEG || '/usr/local/lib/python3.13/site-packages/imageio_ffmpeg/binaries/ffmpeg-linux-x86_64-v9.0.2',
    ['-y', '-loglevel', 'error', '-framerate', '30', '-i', dir + '/camf/%03d.png', '-pix_fmt', 'yuv420p', camClip]);
  await rm(dir + '/camf', { recursive: true, force: true });
}

// Meanwhile, the bartender: a different person on a different device.
card('away1', 'bartender', 'Meanwhile, behind the bar.', 'Sam, the bartender, runs Rounds on the bar’s own phone.');
await bar.locator('.claim-row').first().waitFor();
await still(bar, 'b', 0);
step(1);
layout('bar', 1.3);
text('bartender', 'The order lands.', 'Maya’s round shows up on the bar phone the moment it is placed.');
hold(1.4);
await focus(bar, 'b', bar.locator('.claim-row').first(), 2.2); hold(3.4);

// The scan: Maya holds up her phone, Sam points the bar phone's camera at it.
layout('scan', 1.4);
text('bartender', 'Sam scans her QR.', 'The order is already at the bar. One scan, or her code word and last name, matches Maya to it. It replaces running a card.');
hold(2.6);
const scanButton = bar.getByRole('button', { name: 'Scan pickup QR' });
await bring(bar, 'b', scanButton, .4, .9); hold(.3);
await tap(bar, 'b', scanButton);
await bar.locator('#pickup-camera').waitFor();
await focus(bar, 'b', bar.locator('#pickup-camera'), 3.2, 1.36);
E.scan = { t: T }; layout('scanClose', 1.0);
{
  const srcs = [];
  const matched = bar.getByText('QR matched this order', { exact: false });
  for (let i = 0; i < 60 && !(await matched.isVisible()); i++) srcs.push(await capture(bar));
  // Keep only the camera frames: the last capture may already show the matched order.
  if (await matched.isVisible()) srcs.pop();
  const dur = 3.0;
  E.screens.b.push({ t: T, srcs, dur }); T += dur;
  E.scan.match = T;
}
layout('scan', 1.2);
await bar.getByText('QR matched this order', { exact: false }).waitFor();
await still(bar, 'b', .3);
hold(.4);
text('bartender', 'ID check built in.', 'The scan matched Maya’s order. Sam checks the name and confirms she can be served.');
await focus(bar, 'b', bar.getByRole('dialog').getByText('Chen', { exact: true }).first(), 1.8); hold(2.4);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox')); await still(bar, 'b', .2); hold(1.0);
text('bartender', 'Charged only when claimed.', 'The card is captured the moment a bartender takes the round. Never before.');
hold(1.8);
await tap(bar, 'b', bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }));
await bar.getByRole('button', { name: /^Mark prepared/ }).first().waitFor(); await bar.evaluate(() => scrollTo(0, 0));
await still(bar, 'b', .4); hold(2.0);

// Both phones: Maya's screen changes colour.
step(2);
await guest.getByRole('region', { name: 'Show this screen to collect your drinks' }).waitFor({ timeout: 15000 });
layout('split', 1.4); hold(.9);
await still(guest, 'g', .6);
text('guest', 'Easy to spot.', 'Maya’s screen turns her pickup colour, so Sam finds her fast.');
hold(3.6);
layout('barFocus', 1.2);
text('bartender', 'Made and handed over.', 'Sam ticks off each drink, then hands off to the matching screen. No shouting names.');
hold(1.4);
const prep = () => bar.getByRole('button', { name: /^Mark prepared/ }).first();
await bring(bar, 'b', prep(), .5, .9); hold(.3);
await tap(bar, 'b', prep()); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.6);
await tap(bar, 'b', prep(), { approach: .8 }); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.8);
await guest.waitForTimeout(1200); await still(guest, 'g', .5); hold(1.4);
const handoff = bar.getByRole('button', { name: 'Hand off' }).first();
await tap(bar, 'b', handoff);
await bar.getByRole('dialog').waitFor(); await still(bar, 'b', .35); hold(.9);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox'), { approach: .9 }); await still(bar, 'b', .2); hold(.6);
await tap(bar, 'b', bar.getByRole('button', { name: 'Mark handed off', exact: true }), { approach: .9 });
await bar.waitForTimeout(500); await bar.evaluate(() => scrollTo(0, 0)); await still(bar, 'b', .35); hold(.8);
await guest.waitForTimeout(1500); await still(guest, 'g', .5); hold(2.2);

// The manager: a third person, on another device.
card('away2', 'manager', 'Later, in the office.', 'Jordan, the manager, checks the night on another device.');
step(3);
await pick(office, 'Manager');
await office.getByText('Books', { exact: true }).waitFor(); await office.waitForTimeout(1200);
await still(office, 'm', 0);
layout('manager', 1.3);
text('manager', 'Books that balance.', 'Every captured round is reconciled for Jordan in real time.');
hold(1.6);
await focus(office, 'm', office.getByText('Books', { exact: true }), 3.4); hold(4.4);

E.outro = T;
E.duration = T + 9;
await writeFile(dir + '/edit.json', JSON.stringify(E));
console.log('captured', n, 'outro at', T.toFixed(1), 'total', E.duration.toFixed(1), 's');
await browser.close(); await app.close(); process.exit(0);
