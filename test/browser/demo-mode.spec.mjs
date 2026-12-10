import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

// Test-only credentials, never used anywhere else.
const owner = { username: 'owner-test', password: 'correct horse 42' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-demo-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, demo: true, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) } });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('demo mode skips sign-in, switches between guest, bartender and manager, and exits back to sign-in', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${address}/?venue=small-victories`);
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await page.getByRole('button', { name: 'Try demo mode' }).click();

  const tabs = page.getByRole('navigation', { name: 'Workspaces' });
  for (const name of ['Customer', 'Bartender', 'Manager']) await expect(tabs.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(page.locator('.mode-pill')).toHaveText('Demo');
  await expect(page.getByRole('button', { name: 'Exit demo' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // A pretend order needs no card.
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByRole('button', { name: 'Authorize demo order', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();

  await tabs.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.locator('.claim-row')).toHaveCount(1);
  await tabs.getByRole('button', { name: 'Manager', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Staff & bar QR' })).toHaveCount(0);

  // A reload stays in the demo; Exit demo goes back to sign-in.
  await page.reload();
  await expect(page.locator('.mode-pill')).toHaveText('Demo');
  await page.getByRole('button', { name: 'Exit demo' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await expect(page.locator('.mode-pill')).toHaveText('Simulation');
});

test('the bar picker offers demo mode too', async ({ page }) => {
  await page.goto(address);
  await expect(page.getByRole('heading', { name: 'Where are you drinking?' })).toBeVisible();
  await page.getByRole('button', { name: 'Try demo mode' }).click();
  await expect(page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Manager', exact: true })).toBeVisible();
});
