import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// Square mode in the browser. Nothing leaves the machine: the server talks to an in-memory Square, and the browser's
// request for Square's Web Payments SDK is answered with a stand-in that draws a fake card field and returns test tokens.
const fakeSdk = `window.Square = { payments(applicationId, locationId) {
  window.__square = { applicationId, locationId };
  return {
    paymentRequest: (details) => details,
    async card() { return {
      async attach(selector) { document.querySelector(selector).innerHTML = '<input id="fake-card" aria-label="Card number" autocomplete="off">'; },
      async tokenize() { return document.querySelector('#fake-card').value === '4111 1111 1111 1111'
        ? { status: 'OK', token: 'cnon:card-nonce-ok' } : { status: 'Invalid', errors: [{ message: 'Card number is not valid.' }] }; },
      destroy() {} }; },
    async applePay() { throw new Error('Apple Pay is not supported in this browser.'); },
    async googlePay() { return {
      async attach(selector) { document.querySelector(selector).innerHTML = '<button type="button">Buy with Google Pay</button>'; },
      async tokenize() { return { status: 'OK', token: 'cnon:google-pay-ok' }; } }; },
  }; } };`;

function fakeSquareApi() {
  const payments = new Map();
  const byKey = new Map();
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  async function fetchImpl(url, init) {
    const { pathname } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (init.method === 'POST' && pathname === '/v2/payments') {
      if (byKey.has(body.idempotency_key)) return reply(200, { payment: payments.get(byKey.get(body.idempotency_key)) });
      const payment = { id: `sq-${randomUUID()}`, status: 'APPROVED', location_id: body.location_id, reference_id: body.reference_id,
        amount_money: body.amount_money, total_money: body.amount_money, source_id: body.source_id };
      payments.set(payment.id, payment);
      byKey.set(body.idempotency_key, payment.id);
      return reply(200, { payment });
    }
    const [, , , id, action] = pathname.split('/');
    const payment = payments.get(id);
    if (!payment) return reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    if (init.method === 'POST' && action === 'complete' && payment.status === 'APPROVED') payment.status = 'COMPLETED';
    if (init.method === 'POST' && action === 'cancel' && payment.status === 'APPROVED') payment.status = 'CANCELED';
    return reply(200, { payment });
  }
  return { fetchImpl, payments };
}

let app, address, directory, square;
test.beforeEach(async ({ page }) => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-square-'));
  square = fakeSquareApi();
  app = await createApplication({ dataDir: directory, workerInterval: 1000,
    square: { accessToken: 'test-only-token', locationId: 'LOC1', applicationId: 'sandbox-sq0idb-test', fetchImpl: square.fetchImpl } });
  address = await app.listen(0);
  await page.route('https://sandbox.web.squarecdn.com/v1/square.js', (route) => route.fulfill({ contentType: 'text/javascript', body: fakeSdk }));
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('with Square on, the guest types a card into Square’s field, the round is held for the exact total, and Venmo is greyed out', async ({ page }) => {
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await expect(page.locator('.mode-pill')).toContainText('Sandbox');
  await expect(page.locator('.footer')).toContainText('Square sandbox: test cards only');
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  const dialog = page.getByRole('region', { name: 'Checkout' });
  await expect(dialog.getByRole('group', { name: 'Pay with' })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /Card/ })).toBeChecked();
  // Rule change (2026-12-12, user): ways to pay that cannot be used on this device are hidden, not greyed out.
  await expect(dialog.locator('.pay-tile[data-method="venmo"]')).toHaveCount(0);
  await expect(dialog.locator('.pay-tile[data-method="apple_pay"]')).toBeHidden();
  await expect(dialog.locator('input[name="method"][value="apple_pay"]')).toBeDisabled();
  await expect(dialog.getByRole('radio', { name: /Google Pay/ })).toBeEnabled();
  expect(await page.evaluate(() => window.__square)).toEqual({ applicationId: 'sandbox-sq0idb-test', locationId: 'LOC1' });

  await dialog.getByLabel('Card number').fill('1234');
  await dialog.getByRole('button', { name: /Hold .* and place round/ }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Card number is not valid.');
  expect(square.payments.size).toBe(0);
  await page.screenshot({ path: 'test-results/square-card.png' });

  await dialog.getByLabel('Card number').fill('4111 1111 1111 1111');
  await dialog.getByRole('button', { name: /Hold .* and place round/ }).click();
  await expect(page.locator('.pickup-hero')).toBeVisible();
  expect(square.payments.size).toBe(1);
  const [payment] = square.payments.values();
  expect(payment.source_id).toBe('cnon:card-nonce-ok');
  expect(payment.status).toBe('APPROVED');
  const [order] = app.service.listOrders({ venueId: 'oconnors', id: 'manager-a', role: 'manager' }).filter((o) => o.id === payment.reference_id);
  expect(payment.total_money.amount).toBe(order.money.total);
  expect(errors).toEqual([]);
});

test('with Square on, Google Pay uses its own button and sends a Google Pay token', async ({ page }) => {
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  const dialog = page.getByRole('region', { name: 'Checkout' });
  await expect(dialog.getByLabel('Card number')).toBeVisible();
  await dialog.getByRole('radio', { name: /Google Pay/ }).check();
  await expect(dialog.getByRole('button', { name: /Hold .* and place round/ })).toBeHidden();
  await dialog.getByRole('button', { name: 'Buy with Google Pay' }).click();
  await expect(page.locator('.pickup-hero')).toBeVisible();
  expect([...square.payments.values()][0].source_id).toBe('cnon:google-pay-ok');
});
