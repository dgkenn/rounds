import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// History and undo (owner decisions 2026-12-11): a hand-off can be undone for 2 minutes, in History only (rule change,
// user, 2026-12-11: no undo button beside the busy buttons); the manager sees every undo and sets each bartender's permissions.
const venueId = 'oconnors';
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-history-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

async function readyRound(lastName) {
  const placed = await app.service.checkout({ venueId, role: 'customer', id: `guest-${lastName}` }, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });
  let order = await app.service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  order = await app.service.prepare(bartender, order.id, { version: order.version, itemId: order.items[0].id, prepared: true });
  return order;
}
const fulfillment = id => app.service.getOrder({ venueId, role: 'manager', id: 'manager-a' }, id).fulfillment;

async function handOff(page) {
  await page.getByRole('button', { name: 'Hand off', exact: true }).click();
  await page.getByRole('dialog').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Mark handed off', exact: true }).click();
}

test('the wrong guest got it: Undo in History for 2 minutes puts the round back in Ready', async ({ browser }) => {
  const first = await readyRound('Okafor');
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Making/ }).click();
  await handOff(page);
  await expect.poll(() => fulfillment(first.id)).toBe('served');
  // No undo on the busy screen: the toast says where it is.
  await expect(page.getByText('Handed off. Wrong guest? Undo it in History for 2 minutes.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Undo/ })).toHaveCount(0);
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: 'History' }).click();
  const row = page.locator('.history-row', { hasText: 'Okafor' });
  await expect(row).toContainText('Handed off');
  const fromHistory = row.getByRole('button', { name: `Undo hand-off of order ${first.word} ${first.number}` });
  await expect(fromHistory).toContainText(/Undo hand-off · 1:[0-5]\d left/);
  await page.screenshot({ path: 'test-results/bar-history.png' });
  await fromHistory.click();
  await expect.poll(() => fulfillment(first.id)).toBe('ready');
  await expect(row).toContainText('Ready');
  await expect(page.getByText('Hand-off undone. The round is back in Ready.')).toBeVisible();

  // The timeline says who did what.
  await row.getByRole('button', { name: `Details for order ${first.word} ${first.number}` }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.locator('.timeline')).toContainText('Handed off');
  await expect(sheet.locator('.timeline')).toContainText('Hand-off undone');
  await expect(sheet.locator('.timeline')).toContainText('Bartender A');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('the manager sets a bartender’s refund permission and limits, and sees every undone hand-off', async ({ browser }) => {
  const order = await readyRound('Lindqvist');
  const served = await app.service.serve(bartender, order.id, { version: order.version, eligible: true });
  await app.service.unserve(bartender, served.id, { version: served.version });

  const manager = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await manager.goto(address);
  await manager.getByRole('button', { name: 'Manager', exact: true }).click();
  const audit = manager.locator('.panel', { has: manager.getByRole('heading', { name: 'Undone hand-offs' }) });
  await expect(audit).toContainText(`Bartender A undid #${order.number}`);
  await expect(audit).toContainText('Bartender A: 1');

  await manager.getByRole('button', { name: 'Preferences' }).click();
  const form = manager.locator('.grant-form', { hasText: 'Bartender A' });
  await form.getByLabel(/Refunds/).check();
  await form.getByLabel('Refund limit per order ($)').fill('5');
  await form.getByRole('button', { name: 'Save Bartender A’s permissions' }).click();
  await expect(manager.getByText('Permissions saved.')).toBeVisible();
  expect(app.service.grantsFor(bartender)).toEqual({ refund: { perOrder: 500, perShift: null } });

  // The bartender now sees Refund in History; the server holds them to $5.
  const bar = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await bar.goto(address);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: 'History' }).click();
  await bar.locator('.history-row', { hasText: 'Lindqvist' }).getByRole('button', { name: /^Refund order/ }).click();
  await bar.getByLabel('Amount in USD').fill('6.00');
  await bar.getByRole('button', { name: /refund/i }).last().click();
  await expect(bar.locator('.toast')).toContainText('Your refund limit is $5.00 per order');
});

test('a made drink is not un-made by a second tap on the Making screen; History marks it not made', async ({ page }) => {
  const placed = await app.service.checkout({ venueId, role: 'customer', id: 'guest-Okafor' }, { items: [{ itemId: 'm0', quantity: 1 }, { itemId: 'common0', quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  const order = await app.service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  const prepared = () => app.service.getOrder({ venueId, role: 'manager', id: 'manager-a' }, order.id).items.map(line => line.prepared);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Making/ }).click();
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  await page.getByRole('button', { name: /^Mark prepared THE Espresso Marini/ }).click();
  await expect.poll(prepared).toEqual([true, false]);
  // A stray second tap says where undo is, and changes nothing.
  await page.getByRole('button', { name: /^Made: THE Espresso Marini/ }).click();
  await expect(page.getByText('Already made. To undo it, open History.')).toBeVisible();
  expect(await prepared()).toEqual([true, false]);
  await page.getByRole('navigation', { name: 'Bar lanes' }).getByRole('button', { name: 'History' }).click();
  await page.getByRole('button', { name: `Mark drinks not made for order ${order.word} ${order.number}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark THE Espresso Marini not made' }).click();
  await expect.poll(prepared).toEqual([false, false]);
});
