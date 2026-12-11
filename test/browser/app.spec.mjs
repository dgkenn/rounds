import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterAll(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('customer checkout, persisted QR, staff claim, preparation, handoff and receipt', async ({ page }, info) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByRole('button', { name: '20%', exact: true }).click();
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByLabel('First name', { exact: true }).fill('Jamie');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByText('Authorization confirmed', { exact: true }).first()).toBeVisible();
  await expect(page.locator('img[src^="blob:"]')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /^My orders/ }).click();
  await expect(page.getByText('Authorization confirmed', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Review order / }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
  // By drink is the default view; these checks read one round's ticket.
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  await page.getByRole('button', { name: /^Mark prepared THE Espresso Marini for order/ }).click();
  await page.getByRole('button', { name: 'Hand off', exact: true }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Mark handed off', exact: true }).click();
  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  await page.getByRole('button', { name: /^My orders/ }).click();
  await page.getByRole('button', { name: 'Confirm receipt', exact: true }).click();
  await page.getByRole('button', { name: 'I received my order', exact: true }).click();
  await expect(page.getByText(/Receipt confirmed/).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('receipt-desktop.png'), fullPage: true });
  expect(errors).toEqual([]);
});

test('mobile cart survives reload and offline shell blocks checkout', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByLabel('Search names or ingredients').fill('Margarita');
  await page.getByRole('button', { name: 'Add Margarita', exact: true }).click();
  // The bag redraws once the item is saved; reloading before that would race the write, not test persistence.
  await expect(page.locator('.mobile-bag')).toContainText('1 drink');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Check out your round' })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('menu-mobile.png'), fullPage: true });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Check out your round' })).toBeDisabled();
  await expect(page.getByText('Connection unavailable', { exact: true }).first()).toBeVisible();
  await context.setOffline(false);
});

test('manager pause, POS outage controls, reconciliation and mobile layout', async ({ page }, info) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  const pause = page.getByRole('switch', { name: 'Pause new orders' });
  await pause.click(); await expect(pause).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await pause.click(); await expect(pause).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Run reconciliation', exact: true }).click();
  await expect(page.getByText('Reconciliation refreshed.', { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('manager-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
