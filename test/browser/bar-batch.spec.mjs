import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// Making, By drink (the default): one tile per drink with a count. A tap on the drink marks one made; the strip under it
// ("All 3", or whose it is) opens the batch sheet that marks the oldest N made (rule change, user, 2026-12-12: the tap
// used to open the sheet). "By customer" shows one round at a time. docs/superpowers/specs/2026-12-11-bartender-app-strategy.md §6.
const venueId = 'oconnors';
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-batch-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

async function claimed(id, lastName, items) {
  const placed = await app.service.checkout({ venueId, role: 'customer', id }, { items, tipBps: 2000, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });
  return app.service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
}
const mine = () => app.service.listOrders(bartender).filter(order => order.ownerId === 'bartender-a');
const madeCount = itemId => mine().flatMap(order => order.items).filter(line => line.itemId === itemId && line.prepared).length;
const tile = (page, name) => page.locator('.drink-tile', { has: page.locator('.tile-name', { hasText: name }) });

test('By drink groups my paid drinks into counted tiles, oldest first, and Made N marks the oldest N', async ({ browser }) => {
  // Oldest first: Okafor's round is the oldest, so Espresso Marini (in it) leads.
  await claimed('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 2 }, { itemId: 'common0', quantity: 1 }]);
  await claimed('guest-2', 'Lindqvist', [{ itemId: 'common0', quantity: 2 }]);
  await claimed('guest-3', 'Patel', [{ itemId: 'm0', quantity: 1 }]);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Making/ }).click();

  await expect(page.getByRole('button', { name: 'By drink', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const espresso = tile(page, 'THE Espresso Marini');
  const common = page.locator('.drink-tile').nth(1);
  await expect(page.locator('.drink-tile')).toHaveCount(2);
  await expect(page.locator('.drink-tile').first()).toContainText('THE Espresso Marini');
  await expect(espresso.locator('.tile-count')).toHaveText('3');
  await expect(common.locator('.tile-count')).toHaveText('3');
  // Two tiles across on a phone, and no side scrolling.
  const [a, b] = [await espresso.boundingBox(), await common.boundingBox()];
  expect(Math.abs(a.y - b.y)).toBeLessThan(2);
  expect(a.height).toBeGreaterThanOrEqual(120);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The sheet lists whose drinks they are, oldest first, and starts at all of them.
  await expect(espresso.locator('.tile-all')).toHaveText('All 3');
  await espresso.locator('.tile-all').click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('.batch-guest')).toHaveText(['Okafor', 'Patel']);
  await expect(sheet.locator('.batch-n')).toHaveText(['× 2', '× 1']);
  await expect(sheet.getByRole('button', { name: 'Made 3', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/bar-batch-sheet.png' });
  // Two of three poured: one tap down marks the oldest two, Okafor's.
  await sheet.getByRole('button', { name: 'One fewer made' }).click();
  await sheet.getByRole('button', { name: 'Made 2', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => madeCount('m0')).toBe(2);
  const okafor = mine().find(order => order.lastName === 'Okafor');
  expect(okafor.items.filter(line => line.itemId === 'm0').every(line => line.prepared)).toBe(true);
  expect(mine().find(order => order.lastName === 'Patel').items[0].prepared).toBe(false);
  await expect(espresso.locator('.tile-count')).toHaveText('1');

  // Undo sits on the message for five seconds (rule change, user, 2026-12-12; since 2026-12-11 it was in History only).
  // After that it lives in History, which asks first and puts exactly those two back.
  const message = page.locator('#toast');
  await expect(message).toContainText('2 THE Espresso Marini made.');
  await expect(message.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(0, { timeout: 9000 });
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: 'History' }).click();
  const undo = page.getByRole('button', { name: 'Undo: 2 THE Espresso Marini made' });
  await expect(undo).toBeVisible();
  await undo.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes, mark them not made' }).click();
  await expect.poll(() => madeCount('m0')).toBe(0);
  await expect(page.getByText('Undone. Those drinks are back on the list.')).toBeVisible();
  await expect(undo).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: /^Making/ }).click();
  await expect(espresso.locator('.tile-count')).toHaveText('3');

  // A full batch that finishes a round sends it to Ready.
  await espresso.locator('.tile-all').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Made 3', exact: true }).click();
  await expect.poll(() => mine().find(order => order.lastName === 'Patel').fulfillment).toBe('ready');
  await expect(page.locator('.held-queue > h3')).toHaveText('Ready to hand off (1)');
  await expect(espresso).toHaveCount(0);

  // The choice is kept for this bartender on this device.
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  await expect(page.locator('.drink-tile')).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: /^Making/ }).click();
  await expect(page.getByRole('button', { name: 'By customer', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('drinks that arrive while the batch sheet is open are offered, not slipped in', async ({ page }) => {
  await claimed('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]);
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  // One drink: the strip under it says whose it is, and opens the same sheet.
  await expect(tile(page, 'THE Espresso Marini').locator('.tile-all')).toHaveText('For Okafor');
  await tile(page, 'THE Espresso Marini').locator('.tile-all').click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('button', { name: 'Made 1', exact: true })).toBeVisible();
  await claimed('guest-2', 'Lindqvist', [{ itemId: 'm0', quantity: 2 }]);
  await expect(sheet.locator('.batch-new')).toContainText('+2 new came in', { timeout: 10000 });
  // Nothing changed under the bartender's thumb.
  await expect(sheet.getByRole('button', { name: 'Made 1', exact: true })).toBeVisible();
  await sheet.getByRole('button', { name: 'Add to batch' }).click();
  await expect(sheet.locator('.batch-guest')).toHaveText(['Okafor', 'Lindqvist']);
  await sheet.getByRole('button', { name: 'Made 3', exact: true }).click();
  await expect.poll(() => madeCount('m0')).toBe(3);
});

test('a round that changes mid-batch is listed and skipped; the others are made', async ({ page }) => {
  await claimed('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 1 }]);
  const second = await claimed('guest-2', 'Lindqvist', [{ itemId: 'm0', quantity: 1 }]);
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await tile(page, 'THE Espresso Marini').locator('.tile-all').click();
  const sheet = page.getByRole('dialog');
  // A manager refunds Lindqvist's round while the sheet is open.
  await app.service.refund({ venueId, role: 'manager', id: 'manager-a' }, second.id, { version: second.version, amount: second.money.total, idempotencyKey: randomUUID() });
  await sheet.getByRole('button', { name: 'Made 2', exact: true }).click();
  await expect(sheet.getByRole('alert')).toContainText('changed. Not marked; the rest are made.');
  await expect.poll(() => mine().find(order => order.lastName === 'Okafor').items[0].prepared).toBe(true);
});
