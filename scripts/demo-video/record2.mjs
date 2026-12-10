// Records the real Rounds app (demo mode, simulated payments) as an edit list for compose3.mjs:
// still screens, smooth scroll clips (captured frame by frame), typing, and tap targets, all on one timeline.
// For the recording only, the header logo is swapped for the neon sign mockup (option 1a).
import { chromium } from 'playwright';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

const dir = process.argv[2], logoDir = process.argv[3];
await rm(dir + '/rec', { recursive: true, force: true }); await mkdir(dir + '/rec', { recursive: true });
const app = await createApplication({ dataDir: await mkdtemp(join(tmpdir(), 'rounds-ad-')), workerInterval: 400, demo: true,
  owner: { username: 'owner-ad', passwordHash: await hashPassword('ad password 1') } });
const url = await app.listen(0);
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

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

async function phone(role) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, bypassCSP: true });
  await context.addInitScript(({ css, svg, role }) => {
    sessionStorage.setItem('rounds:demo', 'on');
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style'); style.textContent = css + (role === 'g' ? '#roles{display:none!important}' : '');
      document.head.appendChild(style);
      const brand = document.querySelector('.brand'); if (brand) brand.innerHTML = svg;
    });
  }, { css, svg: sign.svg, role });
  const page = await context.newPage();
  await page.goto(`${url}/?venue=small-victories`); await page.evaluate(() => document.fonts.ready);
  return page;
}

// ---- The edit list ----
const E = { screens: { g: [], b: [] }, taps: [], layouts: [], texts: [], steps: [], fps: 30 };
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
// The finger travels to the element, presses it, then the real click happens.
async function tap(page, side, locator, { approach = .9, settle = .25 } = {}) {
  const box = await locator.boundingBox();
  E.taps.push({ t: T + approach, side, x: box.x + box.width / 2, y: box.y + box.height / 2 });
  T += approach;
  await locator.click();
  T += settle;
}
async function type(page, side, locator, text) {
  await tap(page, side, locator, { approach: .8, settle: .15 });
  await still(page, side, .2); hold(.25);
  for (const ch of text) { await page.keyboard.type(ch); await still(page, side, 0); hold(.11); }
}
const text = (role, title, sub) => E.texts.push({ t: T, role, title, sub });
const layout = (name, dur = 1.1, zoom = null) => E.layouts.push({ t: T, dur, name, zoom });
const step = i => E.steps.push({ t: T, i });

const guest = await phone('g');
const bar = await phone('b');
await bar.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Bartender', exact: true }).click();
await bar.waitForTimeout(700);
await still(bar, 'b', 0);
await guest.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
await still(guest, 'g', 0);

// Intro is 0 to 5 s (compose). The phone rises in at 4.4 s.
T = 4.4; layout('guest', 1.4); T = 5.0;
step(0);
text('guest', 'Scan. Order. Pay.', 'Guests scan the QR code on the bar. The menu opens in their browser: no app to download.');
hold(2.6);
const margarita = guest.getByRole('button', { name: 'Add Margarita', exact: true });
await bring(guest, 'g', margarita, .5, 1.5); hold(.2);
await tap(guest, 'g', margarita); await still(guest, 'g', .25); hold(.7);
const espresso = guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true });
await bring(guest, 'g', espresso, .5, 1.1); hold(.1);
await tap(guest, 'g', espresso); await still(guest, 'g', .25); hold(.8);

text('guest', 'Build the round.', 'Pick a tip and add a name for pickup.');
const tip = guest.getByRole('button', { name: '25%', exact: true }).first();
await bring(guest, 'g', tip, .3, 1.5); hold(.5);
layout('guest', .9, { side: 'g', s: 1.08, fy: 380 });
await tap(guest, 'g', tip); await still(guest, 'g', .25); hold(.5);
await type(guest, 'g', guest.getByLabel('First name', { exact: true }), 'Maya'); hold(.2);
await type(guest, 'g', guest.getByLabel('Last name', { exact: true }), 'Chen'); hold(.5);
await guest.getByLabel('Last name', { exact: true }).evaluate(el => el.blur());
layout('guest', .9);
const checkout = guest.getByRole('button', { name: 'Check out your round' });
await bring(guest, 'g', checkout, .62, .9); hold(.1);
await tap(guest, 'g', checkout);
await guest.getByRole('region', { name: 'Checkout' }).waitFor(); await guest.evaluate(() => scrollTo(0, 0));
await still(guest, 'g', .45);
text('guest', 'Clear prices.', 'Tax, tip and the Rounds fee are all shown before paying.');
hold(.6); layout('guest', 1.0, { side: 'g', s: 1.1, fy: 330 }); hold(2.4); layout('guest', .9); hold(.4);
const pay = guest.getByRole('button', { name: 'Authorize demo order', exact: true });
text('guest', 'One tap to pay.', 'The card is only held for now. Nothing is charged yet.');
await bring(guest, 'g', pay, .6, 1.3); hold(.7);
await tap(guest, 'g', pay);
await guest.getByRole('img', { name: 'Pickup QR for the bartender' }).waitFor(); await guest.evaluate(() => scrollTo(0, 0));
await still(guest, 'g', .45);
text('guest', 'Their pickup ticket.', 'A colour, a number and a word, plus a QR code for the bartender.');
hold(.5); layout('guest', 1.1, { side: 'g', s: 1.12, fy: 420 }); hold(3.0);

// Bartender.
await bar.locator('.claim-row').first().waitFor();
await still(bar, 'b', 0);
step(1);
layout('bar', 1.3);
text('bartender', 'Every round, one queue.', 'The order lands on the bartender’s phone the moment it’s placed.');
hold(2.4);
const review = bar.getByRole('button', { name: /^Review order / }).first();
await bring(bar, 'b', review, .55, 1.1); hold(.3);
await tap(bar, 'b', review);
await bar.getByRole('dialog').waitFor(); await still(bar, 'b', .35);
text('bartender', 'ID check built in.', 'They match the pickup name and confirm the guest can be served.');
hold(.4); layout('bar', 1.0, { side: 'b', s: 1.12, fy: 420 }); hold(1.8);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox')); await still(bar, 'b', .2); hold(.9);
text('bartender', 'Charged only when claimed.', 'The card is captured the moment a bartender takes the round. Never before.');
hold(1.6);
await tap(bar, 'b', bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }));
await bar.getByRole('button', { name: /^Mark prepared/ }).first().waitFor(); await bar.evaluate(() => scrollTo(0, 0));
await still(bar, 'b', .4); layout('bar', 1.0); hold(2.2);

// Both phones: the guest's screen changes colour.
step(2);
await guest.getByRole('region', { name: 'Show this screen to collect your drinks' }).waitFor({ timeout: 15000 });
layout('split', 1.4); hold(.9);
await still(guest, 'g', .6);
text('guest', 'Easy to spot.', 'Their screen turns their pickup colour, so the bartender finds them fast.');
hold(3.4);
layout('barFocus', 1.2);
text('bartender', 'Made and handed over.', 'Tick off each drink, then hand off to the matching screen. No shouting names.');
hold(1.4);
const prep = () => bar.getByRole('button', { name: /^Mark prepared/ }).first();
await bring(bar, 'b', prep(), .55, .9); hold(.2);
await tap(bar, 'b', prep()); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.4);
await tap(bar, 'b', prep(), { approach: .7 }); await bar.waitForTimeout(400); await still(bar, 'b', .25); hold(.5);
await guest.waitForTimeout(1200); await still(guest, 'g', .5); hold(1.3);
const handoff = bar.getByRole('button', { name: 'Handoff' }).first();
await tap(bar, 'b', handoff);
await bar.getByRole('dialog').waitFor(); await still(bar, 'b', .35); hold(.7);
await tap(bar, 'b', bar.getByRole('dialog').getByRole('checkbox'), { approach: .8 }); await still(bar, 'b', .2); hold(.4);
await tap(bar, 'b', bar.getByRole('button', { name: 'Mark handed off', exact: true }), { approach: .8 });
await bar.waitForTimeout(500); await bar.evaluate(() => scrollTo(0, 0)); await still(bar, 'b', .35); hold(.6);
await guest.waitForTimeout(1500); await still(guest, 'g', .5); hold(2.0);

// Manager.
step(3);
layout('bar', 1.3);
text('manager', 'Books that balance.', 'Every round is reconciled for the manager in real time.');
hold(1.4);
await tap(bar, 'b', bar.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Manager', exact: true }));
await bar.getByText('Books', { exact: true }).waitFor(); await bar.waitForTimeout(700);
await still(bar, 'b', .45); hold(.6);
layout('bar', 1.1, { side: 'b', s: 1.16, fy: 300 }); hold(3.2);

E.outro = T;
E.duration = T + 9;
await writeFile(dir + '/edit.json', JSON.stringify(E));
console.log('captured', n, 'outro at', T.toFixed(1), 'total', E.duration.toFixed(1), 's');
await browser.close(); await app.close(); process.exit(0);
