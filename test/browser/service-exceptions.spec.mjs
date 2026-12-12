import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-exceptions-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('manager marks a drink unavailable and the customer menu blocks it', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Menu availability', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Margarita available' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('1 unavailable', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  await page.getByLabel('Search names or ingredients').fill('Margarita');
  await expect(page.getByRole('button', { name: 'Add Margarita', exact: true })).toHaveCount(0);
  await expect(page.getByText('Unavailable', { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('bartender holds a captured order for an absent guest and resumes it without new payment effects', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const venueId = 'oconnors';
  const customer = { venueId, role: 'customer', id: 'absent-guest' };
  const order = await app.service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, customerName: 'Riley', idempotencyKey: 'absent-guest-checkout' });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(`^${order.color} ${order.number} .*Claim$`, 'i') }).click();
  await page.getByRole('button', { name: /^ID checked · Charge / }).click();
  // By drink is the default view; More sits on the round's ticket, under By customer.
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  // Report issue and Transfer sit under More, away from the main button.
  await page.getByRole('button', { name: `More for order ${order.color} ${order.number}` }).click();
  await page.getByRole('button', { name: `Report issue for order ${order.color} ${order.number}` }).click();
  await page.getByLabel('Guest not at pickup').check();
  await page.getByRole('button', { name: 'Hold order', exact: true }).click();
  await expect(page.getByText('Order held for follow-up.', { exact: true })).toBeVisible();
  await expect(page.getByText('Guest not at pickup', { exact: true }).first()).toBeVisible();
  expect(app.service.getOrder(customer, order.id).fulfillment).toBe('held');
  await page.getByRole('button', { name: `Resume order ${order.color} ${order.number}` }).click();
  await page.getByRole('button', { name: 'Resume service', exact: true }).click();
  await expect(page.getByText('Order resumed.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Mark prepared THE Espresso Marini for order/ })).toBeVisible();
  expect(app.service.simulator.effects(venueId).filter(effect => effect.kind === 'capture')).toHaveLength(1);
  // A held order that a manager refunds closes and leaves the station's hold list.
  const manager = { venueId, role: 'manager', id: 'review-manager' };
  let current = app.service.getOrder(manager, order.id);
  current = app.service.reportIssue({ venueId, role: 'bartender', id: 'bartender-a' }, order.id, { version: current.version, reason: 'unable_to_serve' });
  await app.service.refund(manager, order.id, { version: current.version, amount: current.money.total, idempotencyKey: 'absent-guest-refund' });
  await page.reload();
  // Nothing waiting and nothing to make (copy change, 2026-12-12: this read "Queue is clear").
  await expect(page.getByText('All caught up', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Orders on hold' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a lost checkout response and a throttled retry reuse one authorization request across reload', async ({ page }) => {
  const bodies = [];
  await page.route(`${address}/api/orders`, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      // The server records the authorization, but the browser never sees the response.
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      await committed.dispose();
      await route.abort('failed');
    } else if (bodies.length === 2) {
      await route.fulfill({ status: 429, json: { error: { code: 'RATE_LIMITED', message: 'Retry later.' } } });
    } else {
      await route.continue();
    }
  });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await page.getByRole('button', { name: 'Retry authorization', exact: true }).click();
  await expect(page.getByText('Retry later.', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Retry authorization', exact: true }).click();
  await expect(page.getByText('Card held, not charged', { exact: true }).first()).toBeVisible();
  expect(bodies).toHaveLength(3);
  expect(bodies[0].idempotencyKey).toBeTruthy();
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[2]).toEqual(bodies[0]);
  expect(app.service.simulator.effects('oconnors').filter(effect => effect.kind === 'authorize')).toHaveLength(1);
});

test('a definitive checkout refusal leaves the basket editable instead of requiring a retry', async ({ page }) => {
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.route('**/api/orders', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fulfill({ status: 409, json: { error: { code: 'payments_not_connected', message: 'Payments unavailable.' } } });
  });
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByText('Payments unavailable.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Check out your round' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Retry authorization' })).toHaveCount(0);
});
