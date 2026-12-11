import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-simple-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('the guest menu folds long categories and the review lists the drinks', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  expect(height).toBeLessThan(9000);
  // The menu opens on Popular; the full menu, with its folded whiskey shelf, is under All.
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'See all 165 whiskey', exact: true }).click();
  await expect(page.locator('.menu-card')).toHaveCount(165);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  const review = page.getByRole('region', { name: 'Checkout' });
  await expect(review.locator('.checkout-items li')).toHaveText(/^1×\s*THE Espresso Marini/);
  // The pickup name is its own step now, required and empty for a guest without an account (rule change 2026-12-11).
  await expect(review.getByLabel('Last name', { exact: true })).toHaveValue('');
  await expect(review.getByLabel('Last name', { exact: true })).toHaveAttribute('required', '');
  // Checkout is its own page. "Keep ordering" (and the browser's back) return to the menu with the round kept.
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toHaveCount(0);
  await review.getByRole('button', { name: 'Keep ordering' }).click();
  await expect(page.locator('.bag-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await expect(page.locator('.bag-row .stepper span')).toHaveText('2');
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await expect(review.locator('.checkout-items li')).toHaveText(/^2×/);
  await page.goBack();
  await expect(review).toHaveCount(0);
  await expect(page.locator('.bag-row .stepper span')).toHaveText('2');
  await page.getByRole('button', { name: 'Check out your round' }).click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('manager screens lead with the work: Tonight first, bookkeeping under Advanced, rehearsal tools tucked away, searchable Toast menu', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  // Tonight's opening page (2026-12-11 dashboard spec §1): the night's numbers; the books' numbers moved under Advanced.
  await expect(page.getByRole('heading', { name: /^Tonight/ })).toBeVisible();
  await expect(page.locator('.tonight-tile', { hasText: 'Sales' })).toBeVisible();
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await expect(page.getByText('Payments to check', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Tonight', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Simulate POS outage' })).toBeHidden();
  await page.getByText('Rehearsal tools').click();
  await expect(page.getByRole('switch', { name: 'Simulate POS outage' })).toBeVisible();
  await page.getByRole('button', { name: 'Close out', exact: true }).click();
  await expect(page.getByText('Payments to check', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Menu availability', exact: true }).click();
  await page.getByRole('button', { name: 'Import from Toast', exact: true }).click();
  await page.getByRole('button', { name: 'Publish menu changes', exact: true }).click();
  await page.getByLabel('Find a Toast item').fill('negroni');
  await expect(page.locator('#source-items .switch')).toHaveCount(1);
  await expect(page.getByRole('switch', { name: 'Negroni offered in Rounds' })).toBeVisible();
  expect(errors).toEqual([]);
});
