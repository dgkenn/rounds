// Records the real Rounds app (demo mode, simulated payments) end to end on two phones, for a demo GIF.
// Branding: the app's header logo is swapped for the neon Pacifico sign mockup (option 1a) in these recordings only.
import { chromium } from 'playwright';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

const dir = process.argv[2];
const logoDir = process.argv[3];
const app = await createApplication({ dataDir: await mkdtemp(join(tmpdir(), 'rounds-gif-')), workerInterval: 500, demo: true,
  owner: { username: 'owner-gif', passwordHash: await hashPassword('gif password 1') } });
const url = await app.listen(0);
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

// 1. Pull the neon sign out of the mockup page: a tight header version, the font and the tube styles.
const mock = await browser.newPage();
await mock.goto('file://' + logoDir + '/animation-options.html');
await mock.evaluate(() => document.fonts.ready);
const sign = await mock.evaluate(() => {
  const svg = document.querySelector('.card .wall .neon').cloneNode(true);
  document.body.appendChild(svg); svg.style.width = '430px';
  const box = svg.querySelector('.on').getBBox(); svg.remove();
  svg.setAttribute('viewBox', `${box.x - 6} ${box.y - 6} ${box.width + 12} ${box.height + 12}`);
  svg.removeAttribute('style');
  const font = [...document.styleSheets[0].cssRules].find(rule => rule.cssText.startsWith('@font-face')).cssText;
  return { svg: svg.outerHTML, font };
});
await mock.close();
const glow = (core, halo) => `stroke:${core};filter:drop-shadow(0 0 1px ${halo}) drop-shadow(0 0 3px ${halo}) drop-shadow(0 0 8px ${halo})`;
const brandCss = `${sign.font}
.brand .neon{display:block;height:46px;width:auto;overflow:visible}
.brand .neon path{fill:none;stroke-linecap:round;stroke-linejoin:round}.brand .neon .off{display:none}
.brand .neon .on *{animation:none!important;opacity:1!important}
.brand .t-cyan{${glow('#E6FDFF', '#3FD8E0')}}.brand .t-amber{${glow('#FFEFCF', '#FFA826')}}.brand .t-white{${glow('#FFFFFF', '#A9C8FF')}}.brand .t-pink{${glow('#FFE3EE', '#FF3D92')}}
.brand .w-amber{fill:#FFA826;fill-opacity:.2;stroke:none}
.brand .type-cyan{fill:#EFFEFF;filter:drop-shadow(0 0 1px #3FD8E0) drop-shadow(0 0 3px #3FD8E0) drop-shadow(0 0 9px #3FD8E0)}
.brand{animation:none!important}#account{display:none!important}
.toast{display:none!important}`;
await writeFile(dir + '/sign.svg', sign.svg);
await writeFile(dir + '/sign-css.txt', brandCss);

async function phone(role) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, bypassCSP: true });
  await context.addInitScript(({ css, svg, role }) => {
    sessionStorage.setItem('rounds:demo', 'on');
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style'); style.textContent = css + (role === 'guest' ? '#roles{display:none!important}' : '');
      document.head.appendChild(style);
      const brand = document.querySelector('.brand'); if (brand) brand.innerHTML = svg;
    });
  }, { css: brandCss, svg: sign.svg, role });
  const page = await context.newPage();
  await page.goto(`${url}/?venue=small-victories`);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

const frames = [];
const latest = {};
let shot = 0;
async function snap(page, side) {
  await page.waitForTimeout(350);
  const path = `${dir}/shots/s${String(shot++).padStart(3, '0')}.png`;
  await page.screenshot({ path });
  latest[side] = path;
}
const frame = (active, step, caption, ms, extra = {}) => frames.push({ guest: latest.guest, bar: latest.bar, active, step, caption, ms, barLabel: latest.barLabel ?? 'Bartender’s phone', ...extra });
async function tap(page, side, locator, step, caption, ms = 650) {
  await locator.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const box = await locator.boundingBox();
  await snap(page, side);
  frame(side, step, caption, ms, { tap: { x: box.x + box.width / 2, y: box.y + box.height / 2 } });
  await locator.click();
}

const guest = await phone('guest');
const bar = await phone('bar');
await bar.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Bartender', exact: true }).click();
await bar.waitForTimeout(800);
await snap(bar, 'bar');

// Guest orders.
await guest.getByRole('heading', { name: 'What are we drinking?' }).waitFor();
await snap(guest, 'guest');
frame('guest', 1, 'The guest scans the QR code on the bar. The menu opens in their browser: no app to download.', 3000);
let c = 'They add drinks to their round.';
await tap(guest, 'guest', guest.getByRole('button', { name: 'Add Margarita', exact: true }), 2, c);
await snap(guest, 'guest'); frame('guest', 2, c, 900);
await tap(guest, 'guest', guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }), 2, c);
await snap(guest, 'guest'); frame('guest', 2, c, 1200);
c = 'They pick a tip and add a name for pickup.';
const first = guest.getByLabel('First name', { exact: true });
await first.scrollIntoViewIfNeeded();
await guest.evaluate(() => window.scrollBy(0, 140));
await first.fill('Maya'); await first.blur();
const last = guest.getByLabel('Last name', { exact: true });
await last.fill('Chen'); await last.blur();
await tap(guest, 'guest', guest.getByRole('button', { name: '25%', exact: true }).first(), 3, c, 800);
await snap(guest, 'guest'); frame('guest', 3, c, 1700);
c = 'At checkout they see the full price up front, tax and tip included.';
await tap(guest, 'guest', guest.getByRole('button', { name: 'Check out your round' }), 4, c);
await guest.getByRole('region', { name: 'Checkout' }).waitFor();
await guest.evaluate(() => window.scrollTo(0, 0));
await snap(guest, 'guest'); frame('guest', 4, c, 2400);
const pay = guest.getByRole('button', { name: 'Authorize demo order', exact: true });
c = 'One tap to pay. The card is only held for now: nothing is charged yet.';
await tap(guest, 'guest', pay, 5, c, 1600);
await guest.getByRole('img', { name: 'Pickup QR for the bartender' }).waitFor();
await snap(guest, 'guest');
frame('guest', 6, 'They get a pickup ticket: a colour, a word and a number, plus a QR code.', 3000);

// Bartender claims.
await bar.locator('.claim-row').first().waitFor();
await snap(bar, 'bar');
frame('bar', 7, 'The round appears on the bartender’s phone right away.', 2400);
c = 'The bartender opens it, matches the name and checks ID.';
await tap(bar, 'bar', bar.getByRole('button', { name: /^Review order / }).first(), 8, c);
await bar.getByRole('dialog').waitFor();
await snap(bar, 'bar'); frame('bar', 8, c, 1500);
await tap(bar, 'bar', bar.getByRole('dialog').getByRole('checkbox'), 8, c, 700);
c = 'Claiming the round charges the card. The money is only taken now, once a bartender has it.';
await tap(bar, 'bar', bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }), 9, c, 1300);
await bar.getByRole('button', { name: /^Mark prepared/ }).first().waitFor();
await snap(bar, 'bar'); frame('bar', 9, c, 2400);

// Guest sees their colour.
await guest.getByRole('region', { name: 'Show this screen to collect your drinks' }).waitFor({ timeout: 15000 });
await snap(guest, 'guest');
frame('guest', 10, 'The guest’s screen turns their pickup colour, so the bartender can spot them across the bar.', 3000);

// Bartender makes the drinks and hands off.
c = 'The bartender makes the drinks and ticks each one off.';
for (let i = 0; i < 2; i++) {
  await tap(bar, 'bar', bar.getByRole('button', { name: /^Mark prepared/ }).first(), 11, c, 700);
  await bar.waitForTimeout(500);
}
await snap(bar, 'bar'); frame('bar', 11, c, 1400);
await guest.waitForTimeout(1500);
await snap(guest, 'guest');
frame('guest', 12, 'The guest’s screen says Ready. They hold it up at the bar.', 2400);
c = 'The bartender hands the drinks to the guest showing that screen.';
await tap(bar, 'bar', bar.getByRole('button', { name: 'Handoff' }).first(), 13, c);
await bar.getByRole('dialog').waitFor();
await tap(bar, 'bar', bar.getByRole('dialog').getByRole('checkbox'), 13, c, 700);
await tap(bar, 'bar', bar.getByRole('button', { name: 'Mark handed off', exact: true }), 13, c, 700);
await bar.waitForTimeout(700);
await snap(bar, 'bar'); frame('bar', 13, c, 1500);
await guest.waitForTimeout(1800);
await snap(guest, 'guest');
frame('guest', 14, 'Done. The guest’s order shows as handed off, with the receipt.', 2400);

// Manager.
c = 'Every round lands on the manager’s dashboard, and the books balance.';
latest.barLabel = 'Manager’s phone';
await tap(bar, 'bar', bar.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Manager', exact: true }), 15, c, 700);
await bar.getByText('Books', { exact: true }).waitFor();
await bar.waitForTimeout(800);
await snap(bar, 'bar'); frame('bar', 15, c, 3400);

await writeFile(dir + '/frames.json', JSON.stringify(frames, null, 1));
console.log('frames', frames.length);
await browser.close(); await app.close(); process.exit(0);
