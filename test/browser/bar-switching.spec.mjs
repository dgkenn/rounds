import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

// Two bars on one server (src/venues.mjs). Switching bars must not carry a basket, a session, a menu copy or a seat across,
// and a pickup code from one bar must never be claimed at the other (docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md).

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-bars-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

// Every request the page makes with a session must name the bar the page shows; none may be refused as the wrong bar.
function watchBars(page) {
  const seen = [];
  page.on('request', (request) => {
    const headers = request.headers();
    if (headers['x-rounds-session']) seen.push({ path: new URL(request.url()).pathname, venue: headers['x-rounds-venue'] });
  });
  const refused = [];
  page.on('response', async (response) => { if (response.status() === 409 && (await response.text()).includes('WRONG_BAR')) refused.push(response.url()); });
  return { seen, refused };
}

async function switchTo(page, name) {
  await page.getByRole('button', { name: 'Change bar' }).click();
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.locator('.venue-name')).toContainText(name);
  // A bar that runs tabs asks how the guest is drinking first.
  // The choice can replace the menu a moment after the bar's name shows (2026-12-12: the single check here was passed by
  // the menu, the choice then appeared and nobody answered it). Answer it whenever it shows, until the menu is up.
  const rounds = page.getByRole('button', { name: /Order a round/ });
  await expect(async () => {
    if (await rounds.isVisible()) await rounds.click();
    await expect(page.getByRole('button', { name: 'Change bar' })).toBeVisible({ timeout: 1000 });
    await expect(rounds).toBeHidden({ timeout: 500 });
  }).toPass({ timeout: 10000 });
}

test('a basket, its session and its menu stay with their bar when the guest switches bars and back', async ({ page }) => {
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  const bars = watchBars(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${address}/?venue=oconnors`);
  await expect(page.locator('.venue-name')).toContainText('O’Connor’s');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await expect(page.locator('.bag-row')).toHaveCount(1);

  await switchTo(page, 'Fitzpatrick’s');
  await expect(page.locator('.bag-row')).toHaveCount(0);
  // Fitzpatrick’s runs out of the drink: only Fitzpatrick’s menu says so.
  await app.service.setItemAvailability({ venueId: 'fitzpatricks', id: 'manager-a', role: 'manager' }, { itemId: 'm0', available: false });

  await switchTo(page, 'O’Connor’s');
  await expect(page.locator('.bag-row')).toHaveCount(1);
  await expect(page.locator('.bag-row')).toContainText('THE Espresso Marini');

  // Every session request named the bar on screen, and each bar's requests used that bar's own session.
  expect(bars.refused).toEqual([]);
  expect(bars.seen.length).toBeGreaterThan(0);
  expect(bars.seen.every((entry) => ['oconnors', 'fitzpatricks'].includes(entry.venue))).toBe(true);
  const sessions = await page.evaluate(async () => {
    const all = await new Promise((resolve) => {
      const open = indexedDB.open('rounds-local-v1');
      open.onsuccess = () => {
        const db = open.result;
        const store = db.transaction(db.objectStoreNames[0]).objectStore(db.objectStoreNames[0]);
        const keys = store.getAllKeys();
        keys.onsuccess = () => resolve(keys.result.map(String));
      };
      open.onerror = () => resolve([]);
    });
    return all.filter((key) => key.startsWith('session:') || key.startsWith('catalog:'));
  });
  expect(sessions).toEqual(expect.arrayContaining(['session:oconnors:customer', 'session:fitzpatricks:customer', 'catalog:oconnors', 'catalog:fitzpatricks']));
  expect(errors).toEqual([]);
});

test('a pickup code from another bar is turned away by name at the bar device, and nothing is charged', async ({ page }) => {
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  const order = await app.service.checkout({ venueId: 'oconnors', id: 'guest-elsewhere', role: 'customer' },
    { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, customerName: 'Ada Okafor', idempotencyKey: crypto.randomUUID() });
  await page.goto(`${address}/?venue=fitzpatricks`);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: /last name or number/i })).toBeVisible();
  await page.goto(`${address}/#claim=${order.id}.${order.claimToken}.oconnors`);
  await expect(page.locator('#toast')).toHaveText('Wrong bar: this round is for O’Connor’s, not Fitzpatrick’s. Nothing was charged here.');
  await expect(page.getByRole('heading', { name: 'Check ID & claim' })).toHaveCount(0);
  // An older code without its bar is still refused by the server's own bar check.
  await page.goto(`${address}/#claim=${order.id}.${order.claimToken}`);
  await expect(page.locator('#toast')).toContainText('not waiting here');
  const after = app.service.getOrder({ venueId: 'oconnors', id: 'manager-a', role: 'manager' }, order.id);
  expect([after.payment.state, after.ownerId]).toEqual(['authorization_confirmed', null]);
  expect(app.service.simulator.effects('oconnors').filter((effect) => effect.kind === 'capture')).toHaveLength(0);
  expect(errors).toEqual([]);
});

// The same person at both bars: with an account the guest is one person everywhere, so only the bar keeps their baskets apart.
test('signed in, the same guest’s basket at one bar never shows up at the other', async ({ page }) => {
  const { hashPassword } = await import('../../src/accounts.mjs');
  const hostedDir = await mkdtemp(join(tmpdir(), 'rounds-browser-bars-hosted-'));
  const hosted = await createApplication({ dataDir: hostedDir, workerInterval: 1000,
    owner: { username: 'owner-test', passwordHash: await hashPassword('correct horse 42') } });
  const url = await hosted.listen(0);
  try {
    const errors = []; page.on('pageerror', (error) => errors.push(error.message));
    const bars = watchBars(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${url}/?venue=oconnors`);
    await page.getByRole('button', { name: 'Create an account' }).click();
    await page.getByLabel('Your name').fill('Ada Okafor');
    await page.getByLabel('Email').fill('ada@example.com');
    await page.getByLabel('Password').fill('guest password 9');
    await page.getByLabel('I’m 21 or older', { exact: false }).check();
    await page.getByRole('button', { name: 'Create account' }).click();
    const rounds = page.getByRole('button', { name: /Order a round/ });
    await expect(rounds.or(page.getByRole('button', { name: 'Change bar' }))).toBeVisible();
    if (await rounds.isVisible()) await rounds.click();
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
    await expect(page.locator('.bag-row')).toHaveCount(1);
    await switchTo(page, 'Fitzpatrick’s');
    await expect(page.locator('.bag-row')).toHaveCount(0);
    await switchTo(page, 'O’Connor’s');
    await expect(page.locator('.bag-row')).toHaveCount(1);
    expect(bars.refused).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await hosted.close();
    await rm(hostedDir, { recursive: true, force: true });
  }
});

test('the second bar uses its own availability and retains it through a refresh', async ({ page }) => {
  app.service.setItemAvailability({ venueId: 'fitzpatricks', id: 'manager-a', role: 'manager' }, { itemId: 'm0', available: false });
  await page.goto(address + '/?venue=oconnors');
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  await switchTo(page, 'Fitzpatrick’s');
  await page.getByLabel('Search names or ingredients').fill('Espresso');
  await expect(page.getByText('Unavailable', { exact: true }).first()).toBeVisible();
  await page.reload();
  await page.getByLabel('Search names or ingredients').fill('Espresso');
  await expect(page.getByText('Unavailable', { exact: true }).first()).toBeVisible();
  await switchTo(page, 'O’Connor’s');
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
});
