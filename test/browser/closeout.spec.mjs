import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-closeout-'));
  // No background worker: it re-verifies an entered close-out within a second, racing the "Entered" check. "Verify now" drives verification here.
  app = await createApplication({ dataDir: directory, workerInterval: 0 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('manager imports the Toast menu, closes out with a mistake, corrects it and verifies', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const venueId = 'small-victories';
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();

  // Menu source: import, review, publish, then offer one drink.
  await page.getByRole('button', { name: 'Menu availability', exact: true }).click();
  await expect(page.getByText('Prototype menu', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Import from Toast', exact: true }).click();
  await expect(page.getByText(/added/i).first()).toBeVisible();
  await page.getByRole('button', { name: 'Publish menu changes', exact: true }).click();
  await expect(page.getByText('Toast menu', { exact: true })).toBeVisible();
  const offered = page.getByRole('switch', { name: 'THE Espresso Marini offered in Rounds' });
  await expect(offered).toHaveAttribute('aria-checked', 'false');
  await offered.click();
  await expect(offered).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('switch', { name: 'Boulevardier offered in Rounds' })).toBeDisabled();

  // Service settings: switch the venue to the nightly close-out route.
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  await page.getByLabel('POS route').selectOption({ label: 'Toast nightly close-out' });
  await page.getByRole('button', { name: 'Save preferences', exact: true }).click();
  await expect(page.getByText('Preferences saved.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  const card = page.locator('.menu-card', { hasText: 'THE Espresso Marini' });
  await expect(card).toContainText('$17.00');

  // One captured sale on tonight's business date.
  const manager = { venueId, role: 'manager', id: 'manager-demo' };
  const espresso = app.service.menuSource(manager).items.find(item => item.name === 'THE Espresso Marini');
  const order = await app.service.checkout({ venueId, role: 'customer', id: 'closeout-guest' },
    { items: [{ itemId: espresso.itemId, quantity: 1 }], tipBps: 0, customerName: 'Riley', idempotencyKey: 'closeout-browser-checkout' });
  const claimed = await app.service.claim({ venueId, role: 'bartender', id: 'bartender-a' }, order.id, { version: order.version, eligible: true });
  // A partial refund the same night: listed on the sheet for the accountant, never rung into Toast.
  await app.service.refund(manager, order.id, { version: claimed.version, amount: 100, idempotencyKey: 'closeout-browser-refund' });

  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Close out', exact: true }).click();
  await expect(page.getByLabel('Business date')).not.toHaveValue('');
  await expect(page.getByText('Simulated Toast', { exact: true })).toBeVisible();
  await expect(page.getByText('×1', { exact: true })).toBeVisible();
  await expect(page.getByText('Refunds (not entered in Toast)', { exact: true })).toBeVisible();
  await expect(page.getByText(/record in Toast/i)).toHaveCount(0);
  await page.getByRole('button', { name: 'Issue close-out', exact: true }).click();
  await expect(page.getByText('Issued', { exact: true })).toBeVisible();

  await page.getByLabel('Simulated entry').selectOption({ label: 'Wrong quantity' });
  await page.getByRole('button', { name: 'Enter in simulated Toast', exact: true }).click();
  await expect(page.getByText('Entered in simulated Toast.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mark entered in Toast', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark entered', exact: true }).click();
  await expect(page.getByText('Entered', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Verify now', exact: true }).click();
  await expect(page.getByText('Discrepancy', { exact: true })).toBeVisible();
  await expect(page.locator('.findings')).toContainText(/quantity/i);

  await page.getByLabel('Simulated entry').selectOption({ label: 'Correct entry' });
  await page.getByRole('button', { name: 'Enter in simulated Toast', exact: true }).click();
  await expect(page.getByText('Entered in simulated Toast.', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Verify now', exact: true }).click();
  await expect(page.getByText('Verified', { exact: true })).toBeVisible();
  await expect(page.locator('.findings')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('an empty night can be closed with nothing to ring in', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const manager = { venueId: 'small-victories', role: 'manager', id: 'manager-demo' };
  const { id } = await app.service.importMenu(manager);
  app.service.publishMenuImport(manager, id);
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Close out', exact: true }).click();
  await expect(page.getByText('Nothing to ring in', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Issue close-out', exact: true }).click();
  await expect(page.getByText('Issued', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mark entered in Toast', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark entered', exact: true }).click();
  await page.getByRole('button', { name: 'Verify now', exact: true }).click();
  await expect(page.getByText('Verified', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
