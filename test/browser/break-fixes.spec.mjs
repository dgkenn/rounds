import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

// Regressions found by the break-testing pass (see docs/PROJECT_STATUS.md).
let app, address, directory;
async function start(options = {}) {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-break-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, ...options });
  address = await app.listen(0);
}
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); app = undefined; directory = undefined; });

const bagRows = page => page.locator('.basket .bag-row');

test('a quick second tap on − after a drink leaves the bag does not remove the next drink', async ({ page }) => {
  await start();
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Add Margarita', exact: true }).click();
  await expect(bagRows(page)).toHaveCount(2);
  const firstMinus = page.locator('.basket .bag-row .stepper button').first();
  await firstMinus.click();
  await firstMinus.click();
  await expect(bagRows(page)).toHaveCount(1);
  await expect(bagRows(page)).toContainText('Margarita');
});

test('a round stops at 20 drinks with a clear message', async ({ page }) => {
  await start();
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  const plus = page.getByRole('button', { name: 'Add one THE Espresso Marini' });
  for (let i = 1; i < 22; i += 1) await plus.click();
  await expect(page.locator('.basket .stepper span')).toHaveText('20');
  await expect(page.locator('.toast')).toContainText('at most 20 drinks');
});

test('an invalid Other tip says so and keeps the tip that is applied visible', async ({ page }) => {
  await start();
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('Other').fill('10');
  await page.getByLabel('Other').blur();
  await expect(page.getByLabel('Other')).toHaveValue('10');
  await page.getByLabel('Other').fill('2.5');
  await page.getByLabel('Other').blur();
  await expect(page.locator('.toast')).toContainText('whole tip percentage');
  await expect(page.getByLabel('Other')).toHaveValue('10');
});

test('menu search ignores apostrophes', async ({ page }) => {
  await start();
  await page.goto(address);
  const search = page.getByLabel('Search names or ingredients');
  for (const query of ['pando\u2019s', "pando's", 'pandos']) {
    await search.fill(query);
    await expect(page.getByRole('button', { name: 'Add Pando\u2019s Pickle-tini', exact: true })).toBeVisible();
  }
});

test('a long unbroken name stays inside the review dialog on a phone', async ({ page }) => {
  await start();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  // On a phone the floating bar goes straight to checkout.
  await page.locator('.mobile-bag .btn').click();
  await page.getByLabel('First name', { exact: true }).fill('W'.repeat(40));
  await page.getByLabel('Last name', { exact: true }).fill('X'.repeat(40));
  const dialog = page.getByRole('region', { name: 'Checkout' });
  const button = dialog.getByRole('button', { name: /^Place demo order · / });
  const [box, inner] = [await dialog.boundingBox(), await button.boundingBox()];
  expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 1);
  await button.click();
  await expect(page.locator('.pickup-hero')).toBeVisible();
});

test('a claim submitted while offline says nothing was sent, and a long last name stays inside the ticket', async ({ page, context }) => {
  await start();
  await page.setViewportSize({ width: 390, height: 844 });
  const { randomUUID } = await import('node:crypto');
  await app.service.checkout({ venueId: 'oconnors', role: 'customer', id: 'guest-long' },
    { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName: 'W'.repeat(40), idempotencyKey: randomUUID() });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Review order / }).click();
  await page.getByRole('checkbox').check();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('Nothing was sent');
  expect(app.service.listOrders({ venueId: 'oconnors', role: 'bartender', id: 'bartender-a' })[0].ownerId).toBeNull();
  await context.setOffline(false);
  await expect(page.locator('.notice', { hasText: 'Connection unavailable' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Review order / }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
  // By drink is the default view; the round's ticket is under By customer.
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  await expect(page.locator('.ticket')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

const venue = 'oconnors';
const managerActor = { venueId: venue, role: 'manager', id: 'manager-a' };
async function walkUp(id, lastName) {
  const { randomUUID } = await import('node:crypto');
  return app.service.checkout({ venueId: venue, role: 'customer', id }, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });
}
async function claimInUi(page) {
  await page.getByRole('button', { name: /^Review order / }).first().click();
  await page.getByRole('dialog').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
}

test('the bartender sees claims paused, a failed capture as a warning, and a manager refund mid-preparation', async ({ page }) => {
  await start();
  await walkUp('guest-1', 'Early');
  await walkUp('guest-2', 'Later');
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  // First come, first served.
  await expect(page.locator('#waiting-orders .claim-row .guest-last')).toHaveText(['Early', 'Later']);
  app.service.updateConfig(managerActor, { paused: true });
  await expect(page.getByText('Claims are paused', { exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('button', { name: /^Review order / }).first()).toBeDisabled();
  app.service.updateConfig(managerActor, { paused: false, captureFailure: true });
  await expect(page.getByRole('button', { name: /^Review order / }).first()).toBeEnabled({ timeout: 10000 });
  await claimInUi(page);
  await expect(page.locator('.toast')).toContainText('Capture failed, so the order is closed and nothing was charged');
  await expect(page.locator('.toast')).toHaveClass(/toast-warning/);
  await claimInUi(page);
  // By drink is the default view; these checks read one round's ticket.
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Mark prepared/ })).toBeVisible();
  const [mine] = app.service.listOrders({ venueId: venue, role: 'bartender', id: 'bartender-a' }).filter(order => order.ownerId === 'bartender-a' && !order.closedAt);
  const { randomUUID } = await import('node:crypto');
  await app.service.refund(managerActor, mine.id, { version: mine.version, amount: mine.money.total, idempotencyKey: randomUUID() });
  await expect(page.locator('.toast')).toContainText('closed by a manager', { timeout: 10000 });
});

test('round 2: quick removals on different rows both count, a typed tip is the tip reviewed, and the QR stays up offline', async ({ page, context }) => {
  await start();
  await page.goto(address);
  for (const name of ['THE Espresso Marini', 'Margarita', 'Paloma']) await page.getByRole('button', { name: `Add ${name}`, exact: true }).click();
  await expect(bagRows(page)).toHaveCount(3);
  // Second row, then first row, quickly: different spots, both removed.
  await page.locator('.basket .bag-row').nth(1).locator('.stepper button').first().click();
  await page.locator('.basket .bag-row').nth(0).locator('.stepper button').first().click();
  await expect(bagRows(page)).toHaveCount(1);
  await expect(bagRows(page)).toContainText('Paloma');
  await page.getByRole('button', { name: 'Check out your round' }).click();
  const dialog = page.getByRole('region', { name: 'Checkout' });
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByLabel('Other').fill('35');
  await page.getByLabel('Other').blur();
  const tip = dialog.locator('.price-lines div', { hasText: 'Tip' }).locator('dd');
  const subtotal = await dialog.locator('.price-lines div', { hasText: 'Subtotal' }).locator('dd').innerText();
  const cents = Math.round(Number(subtotal.replace(/[^0-9.]/g, '')) * 100);
  await expect(tip).toHaveText(`$${(Math.floor((cents * 3500 + 5000) / 10000) / 100).toFixed(2)}`);
  await dialog.getByRole('button', { name: /^Place demo order · / }).click();
  const qr = page.getByRole('img', { name: 'Pickup QR for the bartender' });
  await expect(qr).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('Connection unavailable', { exact: true }).first()).toBeVisible({ timeout: 10000 });
  await expect(qr).toBeVisible();
  expect(await page.locator('#toast').evaluate(node => getComputedStyle(node).pointerEvents)).toBe('none');
  await context.setOffline(false);
});

test('round 2: the bartender is warned about a refunded round even across a reload, and scanning is off while paused', async ({ page }) => {
  await start();
  await walkUp('guest-r', 'Refunded');
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await claimInUi(page);
  // By drink is the default view; these checks read one round's ticket.
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Mark prepared/ })).toBeVisible();
  await page.waitForTimeout(500);
  const [mine] = app.service.listOrders({ venueId: venue, role: 'bartender', id: 'bartender-a' }).filter(order => order.ownerId === 'bartender-a' && !order.closedAt);
  const { randomUUID } = await import('node:crypto');
  await app.service.refund(managerActor, mine.id, { version: mine.version, amount: mine.money.total, idempotencyKey: randomUUID() });
  await page.reload();
  await expect(page.locator('.toast')).toContainText('closed by a manager', { timeout: 10000 });
  app.service.updateConfig(managerActor, { paused: true });
  await expect(page.getByRole('button', { name: 'Scan the guest’s QR', exact: true })).toBeDisabled({ timeout: 10000 });
});
