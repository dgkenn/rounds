import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// The manager sets Tonight up their own way (user, 2026-12-11): sections hidden and reordered, tiles hidden, the slow
// wait, compact tiles. In the local app it's kept on the device; accounts keep it on the server (accounts.test).
// Money whose outcome is unknown always shows, whatever is hidden.
const venueId = 'oconnors';
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-tonight-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const headings = page => page.locator('.tonight .tonight-row > h3').allTextContents();

test('a manager hides, reorders and compacts Tonight, it stays after a reload, and Reset brings the default back', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await expect(page.locator('.tonight-tile', { hasText: 'Sales' })).toBeVisible();
  expect(await headings(page)).toEqual(['The rush', 'Money tonight', 'People', 'Rounds per 15 minutes']);

  await page.getByRole('button', { name: 'Customize Tonight' }).click();
  const custom = page.getByRole('group', { name: 'Customize Tonight' });
  await expect(custom).toContainText('Payments to check always show');
  await custom.getByRole('button', { name: 'Show Money tonight' }).click();
  for (let step = 0; step < 4; step += 1) await custom.getByRole('button', { name: 'Move Rounds per 15 minutes up' }).click();
  await expect(custom.getByRole('button', { name: 'Move Rounds per 15 minutes up' })).toBeDisabled();
  await custom.getByRole('button', { name: 'Being made', exact: true }).click();
  await custom.getByRole('button', { name: 'Same night last week', exact: true }).click();
  await custom.getByRole('button', { name: 'Compact', exact: true }).click();
  await custom.getByRole('button', { name: '5 min', exact: true }).click();
  // The page under the editor already shows the draft.
  expect(await headings(page)).toEqual(['Rounds per 15 minutes', 'The rush', 'People']);
  await custom.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Tonight saved on this device.')).toBeVisible();
  await expect(custom).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.reload();
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await expect(page.locator('.tonight')).toHaveClass(/is-compact/);
  expect(await headings(page)).toEqual(['Rounds per 15 minutes', 'The rush', 'People']);
  await expect(page.locator('.tonight-tile', { hasText: 'Being made' })).toHaveCount(0);
  await expect(page.locator('.tonight-tile', { hasText: 'Waiting to claim' })).toBeVisible();
  await expect(page.locator('.spark-last')).toHaveCount(0);
  await expect(page.locator('.tonight-tile', { hasText: 'Sales' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Customize Tonight' }).click();
  await custom.getByRole('button', { name: 'Reset to default', exact: true }).click();
  await custom.getByRole('button', { name: 'Save', exact: true }).click();
  expect(await headings(page)).toEqual(['The rush', 'Money tonight', 'People', 'Rounds per 15 minutes']);
  await expect(page.locator('.tonight')).not.toHaveClass(/is-compact/);
  expect(errors).toEqual([]);
});

test('with Needs you hidden, a payment whose outcome is unknown still shows on Tonight', async ({ page }) => {
  const placed = await app.service.checkout({ venueId, role: 'customer', id: 'guest-1' }, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  await page.goto(address);
  await page.evaluate(() => localStorage.setItem('rounds:tonight:oconnors', JSON.stringify({ order: ['needs', 'rush', 'money', 'people', 'trend'], hidden: ['needs'], slowMinutes: 10, density: 'comfortable' })));
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await expect(page.locator('.tonight-tile', { hasText: 'Sales' })).toBeVisible();
  await expect(page.locator('.tonight-tile', { hasText: 'Payments to check' })).toHaveCount(0);
  app.service.simulator.armFault('capture', 'lose_response');
  await app.service.claim({ venueId, id: 'bartender-a', role: 'bartender' }, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken }).catch(() => {});
  await page.reload();
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await expect(page.locator('.tonight-tile', { hasText: 'Payments to check' })).toBeVisible({ timeout: 10000 });
});
