import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

// The manager's Tonight page and guest tools, end to end (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md):
// a guest says something went wrong, the manager sees it under "Needs you", opens the guest, refunds the drink, sends it back
// to be remade and closes the problem; the bartender remakes it; the guest sees the outcome.
const venueId = 'oconnors';
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-disputes-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('a guest raises a problem; the manager refunds the drink, has it remade and closes it; the guest sees the outcome', async ({ browser }) => {
  const errors = [];
  const phone = async () => {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(address);
    return page;
  };
  const guest = await phone();
  await guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await guest.locator('.mobile-bag .btn').click();
  const checkout = guest.getByRole('region', { name: 'Checkout' });
  await checkout.getByLabel('First name', { exact: true }).fill('Sam');
  await checkout.getByLabel('Last name', { exact: true }).fill('Okafor');
  await checkout.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(guest.locator('.pickup-hero')).toBeVisible();
  // Not charged yet: nothing to raise.
  await expect(guest.getByRole('button', { name: 'Something wrong?' })).toHaveCount(0);

  const [placed] = app.service.listOrders(manager);
  let order = await app.service.claim(bartender, placed.id, { version: placed.version, eligible: true });
  order = app.service.prepare(bartender, order.id, { version: order.version, itemId: order.items[0].id, prepared: true });
  order = app.service.serve(bartender, order.id, { version: order.version, eligible: true });

  await guest.getByRole('button', { name: 'Something wrong?' }).click();
  const ask = guest.getByRole('dialog');
  await ask.getByLabel('Wrong drink').check();
  await ask.getByLabel('Anything to add (optional)').fill('Got an old fashioned');
  await ask.getByRole('button', { name: 'Send to a manager' }).click();
  await expect(guest.getByText('A manager is looking at this.')).toBeVisible();

  const desk = await phone();
  await desk.getByRole('button', { name: 'Manager', exact: true }).click();
  const problem = desk.locator('.tonight-tile', { hasText: 'Guest problem' });
  await expect(problem).toBeVisible();
  await expect(problem).toHaveClass(/is-warning/);
  await expect(desk.locator('.tonight-tile', { hasText: 'Sales' })).toContainText(`$${(order.money.total / 100).toFixed(2)}`);
  await desk.screenshot({ path: 'test-results/manager-tonight.png', fullPage: true });
  await problem.click();
  await expect(desk.locator('.dispute-row')).toContainText('Wrong drink: “Got an old fashioned”');
  await desk.getByRole('button', { name: 'Open guest Sam Okafor' }).click();
  const page = desk.locator('#guest-page');
  await expect(page.getByRole('heading', { name: 'Sam Okafor' })).toBeVisible();
  await page.locator('.guest-round summary').first().click();
  await expect(page.locator('.guest-round .timeline')).toContainText('Guest raised a problem');

  // Refund the drink: the server works out the cents (drink plus its tax).
  await page.getByRole('button', { name: 'Refund THE Espresso Marini' }).click();
  await desk.getByRole('dialog').getByLabel('Reason (optional)').fill('Wrong drink');
  await desk.getByRole('dialog').getByRole('button', { name: 'Refund' }).click();
  const line = order.items[0].unitPrice + Math.floor((order.items[0].unitPrice * order.money.taxBps + 5000) / 10000);
  await expect.poll(() => app.service.getOrder(manager, order.id).payment.refunded).toBe(line);
  await expect(page.locator('.guest-lines')).toContainText('Refunded');

  await page.getByRole('button', { name: 'Remake', exact: true }).click();
  await desk.getByRole('dialog').getByLabel('Why').fill('Wrong drink');
  await desk.getByRole('dialog').getByRole('button', { name: 'Send to the bar' }).click();
  await expect.poll(() => app.service.listRemakes(bartender).length).toBe(1);

  await page.getByRole('button', { name: 'Close problem' }).click();
  await desk.getByRole('dialog').getByLabel('Remade').check();
  await desk.getByRole('dialog').getByRole('button', { name: 'Close problem' }).click();
  await expect(page).toContainText('Closed');

  // The bartender sees the remake and marks it made.
  const bar = await phone();
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: /^Making/ }).click();
  const remake = bar.locator('.remake-queue');
  await expect(remake).toContainText('THE Espresso Marini');
  await expect(remake).toContainText('Wrong drink');
  await remake.getByRole('button', { name: `Remade #${order.number}` }).click();
  await expect(remake).toHaveCount(0);

  // The guest sees the outcome, not the manager's note.
  await expect(guest.getByText('A manager looked at this: your drink is being remade.')).toBeVisible({ timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('a blocked guest is told to order at the counter', async ({ page }) => {
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.locator('.mobile-bag .btn, .basket .btn-primary').first().click();
  const checkout = page.getByRole('region', { name: 'Checkout' });
  await checkout.getByLabel('First name', { exact: true }).fill('Sam');
  await checkout.getByLabel('Last name', { exact: true }).fill('Okafor');
  await checkout.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.locator('.pickup-hero')).toBeVisible();
  const [placed] = app.service.listOrders(manager);
  app.service.blockGuest(manager, { customerId: placed.customerId, blocked: true, reason: 'Testing' });
  await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.locator('.mobile-bag .btn, .basket .btn-primary').first().click();
  await page.getByRole('region', { name: 'Checkout' }).getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByText('This bar has paused ordering from your account. Please order at the counter.')).toBeVisible();
});
