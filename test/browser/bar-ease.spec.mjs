import { test, expect } from './fixtures.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// The bartender ease pass (user, 2026-12-12, "Do all"): shift mode, one calm clock, a waiting strip in Making, a tap on a
// tile makes one drink with Undo on the message, tiles that hold their places, the scan as the hand-off, a red screen
// for a wrong scan, an edge pulse for a new round, the number pad without the camera, and a tap that survives a
// background refresh. docs/PROJECT_STATUS.md lists the ten changes and the rule changes.
const venueId = 'oconnors';
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-ease-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const place = (id, lastName, items, tipBps = 2000) => app.service.checkout({ venueId, role: 'customer', id },
  { items, tipBps, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });
const claim = placed => app.service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
async function makeAll(id) {
  let order = app.service.getOrder(bartender, id);
  for (const line of order.items.filter(entry => !entry.prepared)) order = await app.service.prepare(bartender, id, { version: order.version, itemId: line.id, prepared: true });
  return order;
}
const mine = () => app.service.listOrders(bartender).filter(order => order.ownerId === 'bartender-a');
const round = lastName => mine().find(order => order.lastName === lastName);
const made = itemId => mine().flatMap(order => order.items).filter(line => line.itemId === itemId && line.prepared).length;
const captures = () => app.service.simulator.effects(venueId).filter(effect => effect.kind === 'capture').length;
const tile = (page, name) => page.locator('.drink-tile', { has: page.locator('.tile-name', { hasText: name }) });
const link = placed => `${address}/#claim=${placed.id}.${placed.claimToken}`;
async function phone(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  return { page, errors, context };
}

test('shift mode: on a phone the logo row steps aside for the board, Menu brings it back, and a wide screen keeps its header', async ({ browser }) => {
  await claim(await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]));
  const { page, errors } = await phone(browser);
  await expect(tile(page, 'THE Espresso Marini')).toBeVisible();
  await expect(page.locator('.topbar .brand')).toBeHidden();
  await expect(page.locator('.mode-pill')).toBeHidden();
  // The local rehearsal keeps its role tabs; a signed-in bartender loses them too (accounts.spec).
  await expect(page.getByRole('button', { name: 'Customer', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bartender B' })).toHaveCount(0);
  // The first drink starts in the top third of the phone (it started at 288 px with the header up).
  expect((await tile(page, 'THE Espresso Marini').boundingBox()).y).toBeLessThan(230);

  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.locator('.topbar .brand')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bartender B' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Hide menu', exact: true }).click();
  await expect(page.locator('.topbar .brand')).toBeHidden();

  // A guest's screen is untouched, and coming back to the bar starts on shift again.
  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  await expect(page.locator('.topbar .brand')).toBeVisible();
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.locator('.topbar .brand')).toBeHidden();

  // Wide screens have the room: header as before, no Menu button.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator('.topbar .brand')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('one calm clock: a pace line for the board, and a tile takes colour and a time only when it runs long', async ({ browser }) => {
  await claim(await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]));
  const { page, errors } = await phone(browser);
  const pace = page.locator('.pace');
  await expect(pace).toHaveText(/^On pace · oldest \d:\d\d$/);
  await expect(pace).toHaveClass(/pace-ok/);
  await expect(page.locator('.tile-age')).toHaveCount(0);
  await expect(tile(page, 'THE Espresso Marini')).toHaveClass(/age-ok/);

  // Four minutes on (the page's clock is moved; a lane tap redraws).
  const ahead = minutes => page.evaluate(ms => { const real = Date.now.bind(Date); Date.now = () => real() + ms; }, minutes * 60_000);
  await ahead(4);
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: /^Making/ }).click();
  await expect(pace).toHaveText(/^Getting busy · oldest 4:\d\d$/);
  await expect(pace).toHaveClass(/pace-slow/);
  await expect(tile(page, 'THE Espresso Marini')).toHaveClass(/age-slow/);
  await expect(tile(page, 'THE Espresso Marini').locator('.tile-age')).toHaveText(/^4:\d\d$/);
  // Seven minutes on.
  await ahead(3);
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: /^Making/ }).click();
  await expect(pace).toHaveText(/^Behind · oldest 7:\d\d$/);
  await expect(pace).toHaveClass(/pace-late/);
  expect(errors).toEqual([]);
});

test('the waiting strip takes the next guest from Making, sits above the lane bar, and is not shown in New', async ({ browser }) => {
  await claim(await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]));
  await place('guest-2', 'Reyes', [{ itemId: 'common0', quantity: 2 }]);
  await place('guest-3', 'Chen', [{ itemId: 'common0', quantity: 1 }]);
  const { page, errors } = await phone(browser);
  const lanes = page.getByRole('navigation', { name: 'Bar lanes' });
  await expect(lanes.getByRole('button', { name: /^Making/ })).toHaveAttribute('aria-pressed', 'true');
  const strip = page.getByRole('complementary', { name: 'Waiting to claim' });
  await expect(strip.getByRole('button', { name: '2 waiting: see all' })).toBeVisible();
  // Longest wait first: Reyes, with their number, drinks and wait.
  await expect(strip.locator('.next-who strong')).toHaveText('Reyes');
  await expect(strip.locator('.next-who span')).toHaveText(/^[A-Z][a-z]+ \d+ · 2 drinks · \d:\d\d$/);
  const [box, bar] = [await strip.boundingBox(), await lanes.boundingBox()];
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
  for (const button of await strip.getByRole('button').all()) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(56);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // Claim is the same ID check and charge as in New, for the guest named on the strip.
  await strip.getByRole('button', { name: /^Claim next: [A-Z][a-z]+ \d+, Reyes$/ }).click();
  const sheet = page.locator('dialog[open]');
  await expect(sheet.getByRole('heading', { name: 'Check ID & claim' })).toBeVisible();
  await expect(sheet.locator('.guest-last')).toHaveText('Reyes');
  await sheet.getByRole('button', { name: /^ID checked · Charge / }).click();
  await expect.poll(() => round('Reyes')?.fulfillment).toBe('preparing');
  expect(captures()).toBe(2);
  await expect(strip.locator('.next-who strong')).toHaveText('Chen');
  await expect(strip.getByRole('button', { name: '1 waiting: see all' })).toBeVisible();

  // The count opens the whole list; New has the list itself, so no strip there.
  await strip.getByRole('button', { name: '1 waiting: see all' }).click();
  await expect(lanes.getByRole('button', { name: /^New/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('complementary', { name: 'Waiting to claim' })).toHaveCount(0);
  await expect(page.locator('#waiting-orders .claim-row')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('a tap on a tile makes one drink, oldest first; quick taps queue; Undo on the message puts it back; tiles hold their places', async ({ browser }) => {
  await claim(await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 2 }, { itemId: 'common0', quantity: 1 }]));
  await claim(await place('guest-2', 'Patel', [{ itemId: 'm0', quantity: 1 }]));
  const { page, errors } = await phone(browser);
  const espresso = tile(page, 'THE Espresso Marini');
  const soda = page.locator('.drink-tile').nth(1);
  await expect(espresso.locator('.tile-count')).toHaveText('3');
  await expect(page.locator('.drink-tile').first()).toContainText('THE Espresso Marini');
  // Each tile shows the glass to reach for.
  await expect(espresso.locator('.glass')).toHaveCount(1);
  const sodaAt = await soda.boundingBox();

  // One tap: one made, Okafor's (the oldest), and no sheet.
  await espresso.locator('.tile-main').click();
  await expect(espresso.locator('.tile-count')).toHaveText('2');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  expect(made('m0')).toBe(1);
  expect(round('Okafor').items.filter(line => line.itemId === 'm0' && line.prepared)).toHaveLength(1);
  expect(round('Patel').items[0].prepared).toBe(false);
  // Undo on the message, for five seconds.
  const message = page.locator('#toast');
  await expect(message).toContainText('1 THE Espresso Marini made.');
  await message.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(() => made('m0')).toBe(0);
  await expect(espresso.locator('.tile-count')).toHaveText('3');
  await expect(page.getByText('Undone. Those drinks are back on the list.')).toBeVisible();

  // Two quick taps, the second while the first is still being saved: both count, on Okafor's two.
  // (Each tap finds the button afresh: the first one redraws the board.)
  await page.evaluate(() => { document.querySelector('.tile-main').click(); document.querySelector('.tile-main').click(); });
  await expect.poll(() => made('m0')).toBe(2);
  await expect(espresso.locator('.tile-count')).toHaveText('1');
  await expect(message).toContainText('2 THE Espresso Marini made.');
  expect(round('Okafor').items.filter(line => line.itemId === 'm0').every(line => line.prepared)).toBe(true);
  // The espresso's oldest is now Patel's, newer than the soda's: sorted by age it would swap places. It holds its slot.
  await expect(page.locator('.drink-tile').first()).toContainText('THE Espresso Marini');
  expect(await soda.boundingBox()).toMatchObject({ x: sodaAt.x, y: sodaAt.y });

  // The last one: the tile fades where it stood, and the other tile stays put while it does. Every redraw with the
  // fading tile on screen is recorded, so the check does not depend on catching it in time.
  await page.evaluate(() => {
    window.spots = [];
    new MutationObserver(() => {
      const tiles = [...document.querySelectorAll('.drink-tile')];
      const other = tiles.find(node => !node.classList.contains('is-gone'))?.getBoundingClientRect();
      if (other && tiles.some(node => node.classList.contains('is-gone'))) window.spots.push([tiles.length, other.x, other.y]);
    }).observe(document.querySelector('#content'), { childList: true, subtree: true });
  });
  await espresso.locator('.tile-main').click();
  await expect.poll(() => page.evaluate(() => window.spots.length)).toBeGreaterThan(0);
  await expect(page.locator('.drink-tile.is-gone')).toHaveCount(0, { timeout: 4000 });
  for (const spot of await page.evaluate(() => window.spots)) expect(spot).toEqual([2, sodaAt.x, sodaAt.y]);
  await expect(page.locator('.drink-tile')).toHaveCount(1);
  await expect.poll(() => round('Patel').fulfillment).toBe('ready');
  // No payment moved for any of it.
  expect(captures()).toBe(2);
  expect(errors).toEqual([]);
});

test('the scan is the hand-off: nothing is sent until the count ends, Wrong guest stops it, Done sends it at once', async ({ browser }) => {
  const [okafor, patel, chen] = [await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 2 }, { itemId: 'common0', quantity: 1 }]),
    await place('guest-2', 'Patel', [{ itemId: 'm0', quantity: 1 }]), await place('guest-3', 'Chen', [{ itemId: 'common0', quantity: 1 }])];
  for (const placed of [okafor, patel, chen]) { await claim(placed); await makeAll(placed.id); }
  const { page, errors } = await phone(browser);
  await expect(page.locator('.held-queue > h3')).toHaveText('Ready to hand off (3)');
  const screen = page.locator('#handoff');

  // Okafor's QR: the screen fills with the round, and the round is still only ready.
  await page.goto(link(okafor));
  await expect(screen).toBeVisible();
  await expect(screen.locator('.ho-count')).toHaveText('3 drinks');
  await expect(screen.locator('.ho-name')).toHaveText('Okafor');
  await expect(screen.locator('.ho-items li')).toHaveText(['2 × THE Espresso Marini', /^1 × /]);
  expect(round('Okafor').fulfillment).toBe('ready');
  const size = await screen.boundingBox();
  expect([size.x, size.y, size.width, size.height]).toEqual([0, 0, 390, 844]);
  // It is in the round's colour.
  expect(await screen.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(await page.evaluate(() => {
    const probe = document.createElement('div'); probe.className = document.querySelector('#handoff').className.replace('handoff-screen', ''); probe.style.background = 'var(--order)';
    document.body.append(probe); const colour = getComputedStyle(probe).backgroundColor; probe.remove(); return colour; }));
  // The count runs out: handed off, with the ending, then the screen leaves by itself.
  await expect.poll(() => round('Okafor').fulfillment, { timeout: 6000 }).toBe('served');
  await expect(screen.locator('.ho-count')).toHaveText('Handed off');
  await expect(screen).toBeHidden({ timeout: 4000 });
  await expect(page.getByText('Handed off. Wrong guest? Undo it in History.')).toBeVisible();

  // Patel's QR, but it is the wrong guest: nothing is handed off, now or later.
  await page.goto(link(patel));
  await screen.getByRole('button', { name: 'Wrong guest', exact: true }).click();
  await expect(screen).toBeHidden();
  await expect(page.getByText('Not handed off. The round is still ready.')).toBeVisible();
  await page.waitForTimeout(3000);
  expect(round('Patel').fulfillment).toBe('ready');

  // Chen's QR and Done: sent at once.
  await page.goto(link(chen));
  await screen.getByRole('button', { name: 'Done', exact: true }).click();
  await expect.poll(() => round('Chen').fulfillment).toBe('served');
  await expect(screen).toBeHidden({ timeout: 4000 });

  // A hand-off moves no money: three captures, from the three claims.
  expect(captures()).toBe(3);
  // The same code again: the screen goes red with the reason, and nothing changes.
  await page.goto(link(chen));
  const red = page.locator('.screen-flash.is-wrong');
  await expect(red).toHaveCount(1);
  expect(await red.getAttribute('data-why')).toMatch(/^Already handed off/);
  await expect(page.getByText(/^Already handed off/)).toBeVisible();
  await expect(red).toHaveCount(0, { timeout: 4000 });
  // The undo for a scanned hand-off is where it always was.
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('button', { name: /^Undo/ }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('an empty board says so with tonight’s count; a typed look-up still asks before a hand-off', async ({ browser }) => {
  const okafor = await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]);
  await claim(okafor); await makeAll(okafor.id);
  const { page, errors } = await phone(browser);
  // Found on the number pad, no QR read: it asks first, as before, and the scan's hand-off screen stays away.
  const lanes = page.getByRole('navigation', { name: 'Bar lanes' });
  await lanes.getByRole('button', { name: /^New/ }).click();
  await page.getByRole('button', { name: '123: find by number pad' }).click();
  for (const digit of String(okafor.number)) await page.locator('#scanner').getByRole('button', { name: digit, exact: true }).click();
  await page.locator('#scanner .keypad-match').first().click();
  await expect(page.locator('dialog[open]').getByRole('button', { name: 'Right guest · Hand off', exact: true })).toBeVisible();
  await expect(page.locator('#handoff[open]')).toHaveCount(0);
  await page.waitForTimeout(2600);
  expect(round('Okafor').fulfillment).toBe('ready');
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await lanes.getByRole('button', { name: /^Making/ }).click();
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  // The Hand off button asks first too.
  await page.getByRole('button', { name: 'Hand off', exact: true }).click();
  await expect(page.locator('#handoff[open]')).toHaveCount(0);
  await page.locator('dialog[open]').getByRole('button', { name: 'Right guest · Hand off', exact: true }).click();
  await expect.poll(() => round('Okafor').fulfillment).toBe('served');
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: /^Making/ }).click();
  await expect(page.locator('.pace')).toHaveText('Nothing waiting');
  await expect(page.getByText('All caught up', { exact: true })).toBeVisible();
  await expect(page.getByText(/^1 round handed off tonight, fastest \d+:\d\d\.$/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('a new round pulses the screen edge in its colour, and the number pad opens without asking for the camera', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.cameraAsks = 0;
    const media = navigator.mediaDevices;
    if (media?.getUserMedia) { const real = media.getUserMedia.bind(media); media.getUserMedia = (...args) => { window.cameraAsks += 1; return real(...args); }; }
  });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: /last name or number/i })).toBeVisible();
  await expect(page.locator('.screen-flash')).toHaveCount(0);

  const placed = await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]);
  const edge = page.locator('.screen-flash.is-edge');
  await expect(edge).toHaveCount(1, { timeout: 9000 });
  await expect(edge).toHaveClass(new RegExp(`c-${placed.color.toLowerCase()}`));
  // It takes no taps and leaves by itself.
  expect(await edge.evaluate(node => getComputedStyle(node).pointerEvents)).toBe('none');
  await expect(edge).toHaveCount(0, { timeout: 4000 });

  // 123 beside the search box: straight to the pad.
  await page.getByRole('button', { name: '123: find by number pad' }).click();
  const scanner = page.locator('#scanner');
  await expect(scanner.getByRole('group', { name: 'Number keys' })).toBeVisible();
  await expect(scanner.locator('video')).toHaveCount(0);
  expect(await page.evaluate(() => window.cameraAsks)).toBe(0);
  for (const digit of String(placed.number)) await scanner.getByRole('button', { name: digit, exact: true }).click();
  await scanner.locator('.keypad-match').first().click();
  await expect(page.locator('dialog[open]').getByRole('heading', { name: 'Check ID & claim' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a tap in progress survives a background refresh: the screen waits for the finger to lift', async ({ browser }) => {
  await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]);
  const { page, errors } = await phone(browser);
  const row = page.locator('#waiting-orders .claim-row').first();
  await expect(row).toBeVisible();
  await row.evaluate(node => { window.pressed = node; });
  const box = await row.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // A second round arrives and the app refreshes while the finger is still down.
  await place('guest-2', 'Lindqvist', [{ itemId: 'common0', quantity: 1 }]);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => window.pressed.isConnected)).toBe(true);
  await expect(page.locator('#waiting-orders .claim-row')).toHaveCount(1);
  // The finger lifts: the tap lands on the round that was pressed, then the list catches up.
  await page.mouse.up();
  await expect(page.locator('dialog[open]').locator('.guest-last')).toHaveText('Okafor');
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await expect(page.locator('#waiting-orders .claim-row')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('a mismatched QR never starts a hand-off and a later scan cannot silently replace the guest', async ({ browser }) => {
  const first = await place('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]);
  const second = await place('guest-2', 'Chen', [{ itemId: 'm0', quantity: 1 }]);
  for (const order of [first, second]) { await claim(order); await makeAll(order.id); }
  const { page } = await phone(browser);
  await expect(page.getByRole('navigation', { name: 'Bar lanes' })).toBeVisible();
  await page.goto(link({ ...first, claimToken: second.claimToken }));
  await expect(page.locator('#toast')).toContainText('does not match');
  await expect(page.locator('#handoff[open]')).toHaveCount(0);
  await page.goto(link(first));
  await expect(page.locator('#handoff .ho-name')).toHaveText('Okafor');
  await page.goto(link(second));
  await expect(page.locator('#handoff .ho-name')).toHaveText('Okafor');
  await page.getByRole('button', { name: 'Wrong guest' }).click();
  expect(round('Okafor').fulfillment).toBe('ready');
  expect(round('Chen').fulfillment).toBe('ready');
});
