import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-pickup-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('the pickup QR is big enough to scan, the word code is the fallback, and staff can find the order by last name', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByRole('button', { name: /^Place demo order · / }).click();

  const qr = page.getByRole('img', { name: 'Pickup QR for the bartender' });
  await expect(qr).toBeVisible();
  const box = await qr.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(240);
  // The fallback now spells out this guest's own code, so they can read it aloud.
  const fallback = page.locator('.pickup-fallback');
  await expect(fallback).toBeVisible();
  await expect(fallback).toContainText(/QR not scanning\? Tell the bartender [A-Z][a-z]+ \d+, [A-Z][a-z]+ and your last name\./);

  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('searchbox', { name: /word, color, number or last name/i }).fill('okafor');
  await expect(page.locator('.claim-row')).toHaveCount(1);
  await expect(page.locator('.claim-row')).toContainText('Okafor');
  expect(errors).toEqual([]);
});
