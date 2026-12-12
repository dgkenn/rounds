import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-qr-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

// A guest order placed straight through the API, as a second phone would.
async function guestOrder(page) {
  return page.evaluate(async () => {
    const post = (path, body, token) => fetch(`/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { 'X-Rounds-Session': token }) }, body: JSON.stringify(body) }).then(r => r.json());
    const { data: session } = await post('/session', { role: 'customer' });
    const menu = (await (await fetch('/api/menu')).json()).data.items;
    const item = menu.find(entry => entry.available && !entry.requiredModifier);
    const { data: order } = await post('/orders', { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, lastName: 'Okafor', firstName: 'Ada', idempotencyKey: crypto.randomUUID() }, session.token);
    return order;
  });
}

test('a pickup link opened by the bar device camera goes straight to the claim, and the code leaves the address bar', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: /last name or number/i })).toBeVisible();
  const order = await guestOrder(page);
  await page.goto(`${address}/#claim=${order.id}.${order.claimToken}`);
  await expect(page.getByRole('heading', { name: 'Check ID & claim' })).toBeVisible();
  await expect(page.getByText('QR matched this order.', { exact: false })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  await page.getByRole('button', { name: /^ID checked · Charge / }).click();
  // Claimed and in Making: By drink (the default) shows its drink as one tile.
  await expect(page.locator('.drink-tile')).toHaveCount(1);
  // The same code again, now my round: its ticket in Making, by customer, highlighted (bartender strategy §7; this replaced
  // the old "already claimed" message for one's own round, 2026-12-11).
  await page.goto(`${address}/#claim=${order.id}.${order.claimToken}`);
  await expect(page.locator(`#ticket-${order.id}`)).toHaveClass(/ticket-flash/);
  await expect(page.getByRole('button', { name: 'By customer' })).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('a guest who scans their own QR is told to show it at the bar', async ({ page }) => {
  await page.goto(address);
  const order = await guestOrder(page);
  await page.goto(`${address}/#claim=${order.id}.${order.claimToken}`);
  await expect(page.locator('#toast')).toHaveText('That pickup code is for the bartender. Show it at the bar.');
  expect(new URL(page.url()).hash).toBe('');
});

test('the code search forgives a typo, wants the whole number, and Enter opens the only match', async ({ page }) => {
  await page.goto(address);
  const order = await guestOrder(page);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  const search = page.getByRole('searchbox', { name: /last name or number/i });
  await expect(page.locator('.claim-row')).toHaveCount(1);
  // The code word is no longer shown anywhere, so typing it finds nothing; the last name does, one typo off.
  await search.fill(order.word.toLowerCase());
  await expect(page.locator('.claim-row')).toHaveCount(0);
  const name = order.lastName.toLowerCase();
  await search.fill(name.slice(0, 2) + name.slice(3));
  await expect(page.locator('.claim-row')).toHaveCount(1);
  await search.fill(`1${order.number}`);
  await expect(page.locator('.claim-row')).toHaveCount(0);
  await search.fill(String(order.number));
  await expect(page.locator('.claim-row')).toHaveCount(1);
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Check ID & claim' })).toBeVisible();
});

test('the guest can enlarge the QR, and it stays on the phone through an offline reload', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  const qr = page.getByRole('img', { name: 'Pickup QR for the bartender' });
  await expect(qr).toBeVisible();
  await qr.click();
  const big = page.getByRole('img', { name: 'Enlarged pickup QR for the bartender' });
  await expect(big).toBeVisible();
  expect((await big.boundingBox()).width).toBeGreaterThanOrEqual(300);
  await expect(page.locator('.qr-full-code')).toHaveText(/^[A-Z][a-z]+ \d+$/);
  await page.getByRole('button', { name: 'Close dialog' }).click();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: /My orders/ }).click().catch(() => {});
  await expect(page.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
});
