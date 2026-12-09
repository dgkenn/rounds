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
  await page.getByLabel('First name', { exact: true }).fill('W'.repeat(40));
  await page.getByLabel('Last name', { exact: true }).fill('X'.repeat(40));
  await page.locator('.mobile-bag .btn').click();
  await page.getByRole('button', { name: 'Review demo order' }).click();
  const dialog = page.getByRole('dialog');
  const button = dialog.getByRole('button', { name: 'Authorize demo order', exact: true });
  const [box, inner] = [await dialog.boundingBox(), await button.boundingBox()];
  expect(inner.x + inner.width).toBeLessThanOrEqual(box.x + box.width + 1);
  await button.click();
  await expect(page.locator('.pickup-hero')).toBeVisible();
});

test('a claim submitted while offline says nothing was sent, and a long last name stays inside the ticket', async ({ page, context }) => {
  await start();
  await page.setViewportSize({ width: 390, height: 844 });
  const { randomUUID } = await import('node:crypto');
  await app.service.checkout({ venueId: 'small-victories', role: 'customer', id: 'guest-long' },
    { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName: 'W'.repeat(40), idempotencyKey: randomUUID() });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Review order / }).click();
  await page.getByRole('checkbox').check();
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
  await expect(page.locator('.toast')).toContainText('Nothing was sent');
  expect(app.service.listOrders({ venueId: 'small-victories', role: 'bartender', id: 'bartender-a' })[0].ownerId).toBeNull();
  await context.setOffline(false);
  await expect(page.locator('.notice', { hasText: 'Connection unavailable' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Review order / }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
  await expect(page.locator('.ticket')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
