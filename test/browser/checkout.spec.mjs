import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

// Checkout is one page of numbered steps: your round, your name, tip, pay. The pickup name is required.
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-checkout-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const orders = () => app.service.listOrders({ venueId: 'oconnors', role: 'manager', id: 'manager-a' });

test('a missing name turns red and stops the order; typing it clears the red and the round goes through', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  // The bag no longer asks for a name or tip; it says what comes next.
  await expect(page.locator('.basket')).not.toContainText('First name');
  await expect(page.locator('.bag-next')).toHaveText('Next: your name, tip and payment.');
  // On a phone the floating bar goes straight to checkout.
  await page.locator('.mobile-bag .btn').click();
  const checkout = page.getByRole('region', { name: 'Checkout' });
  for (const step of ['Your round', 'Your name', 'Tip your bartender', 'Pay with']) await expect(checkout).toContainText(step);

  const first = checkout.getByLabel('First name', { exact: true });
  const last = checkout.getByLabel('Last name', { exact: true });
  await first.fill('Sam');
  await checkout.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(checkout.locator('#checkout-name')).toHaveClass(/is-invalid/);
  await expect(last).toHaveClass(/is-invalid/);
  await expect(last).toHaveAttribute('aria-invalid', 'true');
  await expect(first).not.toHaveClass(/is-invalid/);
  await expect(checkout.getByRole('alert')).toHaveText('Add your first and last name so the bartender can find you and check your ID.');
  await expect(last).toBeFocused();
  expect(await last.evaluate(node => getComputedStyle(node).borderTopColor)).not.toBe(await first.evaluate(node => getComputedStyle(node).borderTopColor));
  await page.screenshot({ path: 'test-results/checkout-missing-name.png', fullPage: true });
  // Nothing was sent.
  await page.waitForTimeout(300);
  expect(orders()).toHaveLength(0);

  await last.fill('Okafor');
  await expect(last).not.toHaveClass(/is-invalid/);
  await expect(checkout.locator('#checkout-name')).not.toHaveClass(/is-invalid/);
  await checkout.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.locator('.pickup-hero')).toBeVisible();
  const [order] = orders();
  expect([order.firstName, order.lastName]).toEqual(['Sam', 'Okafor']);
  expect(errors).toEqual([]);
});

test('a name typed at checkout is kept when the guest goes back to the menu and returns', async ({ page }) => {
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Ada');
  await page.getByLabel('Last name', { exact: true }).fill('Lovelace');
  await page.getByRole('button', { name: 'Keep ordering' }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await expect(page.getByLabel('First name', { exact: true })).toHaveValue('Ada');
  await expect(page.getByLabel('Last name', { exact: true })).toHaveValue('Lovelace');
});
