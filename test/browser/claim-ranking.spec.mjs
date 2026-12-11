import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// "Rounds to claim" order set by the manager: docs/superpowers/specs/2026-12-11-claim-ranking-design.md.
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-ranking-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const venueId = 'oconnors';
const guestOrder = (id, lastName, tipBps) => app.service.checkout({ venueId, role: 'customer', id },
  { items: [{ itemId: 'm0', quantity: 1 }], tipBps, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });

test('a manager marks a VIP and every bartender sees them first; first come, first served turns head starts off', async ({ page }) => {
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await guestOrder('guest-1', 'Early', 1800);
  await guestOrder('guest-2', 'Generous', 3000);
  await guestOrder('guest-3', 'Regular', 1800);
  await page.goto(address);

  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  const rows = page.locator('#waiting-orders .claim-row');
  await expect(rows.locator('.guest-last')).toHaveText(['Generous', 'Early', 'Regular']);
  await expect(rows.nth(0).getByText('Big tip', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Orders & refunds', exact: true }).click();
  await page.getByRole('button', { name: 'Mark VIP: Sam Regular', exact: true }).click();
  await expect(page.getByText('Marked as a VIP.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove VIP: Sam Regular', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(rows.locator('.guest-last')).toHaveText(['Regular', 'Generous', 'Early']);
  await expect(rows.nth(0).getByText('VIP', { exact: true })).toBeVisible();
  await expect(rows.nth(0)).toHaveClass(/is-vip/);

  // The VIP list sits with the ranking settings; switching to first come, first served puts the earliest guest on top.
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  await expect(page.locator('.vip-list li')).toHaveText([/Sam Regular/]);
  await page.getByLabel('First come, first served', { exact: false }).check();
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByText('Preferences saved.')).toBeVisible();
  expect(app.service.config(venueId).claimRanking).toBe('fifo');
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(rows.locator('.guest-last')).toHaveText(['Early', 'Generous', 'Regular']);
  await expect(rows.nth(2).getByText('VIP', { exact: true })).toBeVisible();

  // A bigger VIP head start, back on the smart order: saved and enforced by the server.
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  await page.getByLabel('VIPs and big tippers get a head start', { exact: false }).check();
  await page.getByLabel('VIP head start (minutes)').fill('10');
  await page.getByLabel('A big tip is at least (%)').fill('30');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByText('Preferences saved.')).toBeVisible();
  const config = app.service.config(venueId);
  expect([config.claimRanking, config.vipHeadStart, config.bigTipBps]).toEqual(['smart', 10, 3000]);
  await page.locator('.vip-list').getByRole('button', { name: 'Remove VIP: Sam Regular' }).click();
  await expect(page.getByText('No longer a VIP here.')).toBeVisible();
  await expect(page.locator('.vip-list li')).toHaveCount(0);
  expect(errors).toEqual([]);
});
