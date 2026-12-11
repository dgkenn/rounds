import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

// Test-only credentials, never used anywhere else.
const username = 'owner-test';
const password = 'correct horse 42';
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-signin-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, owner: { username, passwordHash: await hashPassword(password) } });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

for (const [device, viewport] of [['phone', { width: 390, height: 844 }], ['laptop', { width: 1366, height: 800 }]]) {
  test(`on a ${device}, sign-in guards the app, remember me survives a browser restart, and sign out locks it again`, async ({ browser }) => {
    const errors = [];
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${address}/?venue=small-victories`);
    await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Manager', exact: true })).toHaveCount(0);

    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill('wrong password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByText('That email or username and password do not match.')).toBeVisible();

    await page.getByLabel('Password').fill(password);
    await page.getByLabel('Remember me on this device').check();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Manager', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Orders & refunds', exact: true })).toBeVisible();

    // Nothing on the page overflows sideways at this size.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // A remembered sign-in is a persistent cookie: a new browser with the same cookies skips the sign-in screen.
    const cookies = await context.cookies();
    expect(cookies.find(cookie => cookie.name === 'rounds_account')?.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);
    const restarted = await browser.newContext({ viewport });
    await restarted.addCookies(cookies.filter(cookie => cookie.expires > 0));
    const again = await restarted.newPage();
    await again.goto(address);
    await expect(again.getByRole('button', { name: 'Customer', exact: true })).toBeVisible();
    await expect(again.getByRole('heading', { name: 'Sign in to Rounds' })).toHaveCount(0);

    await again.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(again.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
    await again.reload();
    await expect(again.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
    expect(errors).toEqual([]);
    await restarted.close();
    await context.close();
  });
}

test('without remember me the sign-in cookie ends with the browser session', async ({ page, context }) => {
  await page.goto(`${address}/?venue=small-victories`);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  expect((await context.cookies()).find(cookie => cookie.name === 'rounds_account')?.expires).toBe(-1);
});

// Security finding 14: on a shared bar tablet the next person must not find the last one's workspace in browser storage.
const storedEntries = page => page.evaluate(() => new Promise((resolve, reject) => {
  const opened = indexedDB.open('rounds-local-v1', 1);
  opened.onupgradeneeded = () => opened.result.createObjectStore('workspace');
  opened.onerror = () => reject(opened.error);
  opened.onsuccess = () => {
    const entries = {};
    const cursor = opened.result.transaction('workspace').objectStore('workspace').openCursor();
    cursor.onsuccess = () => {
      if (!cursor.result) { opened.result.close(); resolve(entries); return; }
      entries[cursor.result.key] = cursor.result.value;
      cursor.result.continue();
    };
  };
}));

async function signInAsManager(page) {
  await page.goto(`${address}/?venue=small-victories`);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Orders & refunds', exact: true })).toBeVisible();
  await expect.poll(async () => Object.keys(await storedEntries(page)).some(key => key.startsWith('dashboard:'))).toBe(true);
  expect(Object.keys(await storedEntries(page)).some(key => key.startsWith('session:'))).toBe(true);
}

test('signing out forgets the workspace on this device, except unfinished payment work a retry needs', async ({ page }) => {
  await signInAsManager(page);
  // A checkout and a refund whose outcome is not known yet, as the app records them before sending, and finished ones.
  await page.evaluate(async () => {
    const { write } = await import('/storage.js');
    await write('basket:customer:guest-1', { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, firstName: 'Ada', lastName: 'Okafor',
      pending: { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, lastName: 'Okafor', idempotencyKey: 'pending-checkout' } });
    await write('basket:customer:guest-2', { items: [{ itemId: 'm0', quantity: 2 }], tipBps: 2000, firstName: 'Bo', lastName: 'Li', pending: null });
    await write('refunds:manager:owner', { 'order-1': { version: 3, amount: 500, idempotencyKey: 'pending-refund' } });
    await write('refunds:manager:other', {});
    localStorage.setItem('rounds:example', 'kept by an older build');
  });

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await expect.poll(async () => Object.keys(await storedEntries(page)).sort()).toEqual(['basket:customer:guest-1', 'refunds:manager:owner']);
  const after = await storedEntries(page);
  // Only what the retry needs: the original request and its key, not the basket or the guest's typed name.
  expect(after['basket:customer:guest-1']).toEqual({ items: [], tipBps: 2000, firstName: '', lastName: '',
    pending: { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, lastName: 'Okafor', idempotencyKey: 'pending-checkout' } });
  expect(after['refunds:manager:owner']).toEqual({ 'order-1': { version: 3, amount: 500, idempotencyKey: 'pending-refund' } });
  const storage = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter(key => key.startsWith('rounds:')));
  expect(storage.filter(key => key !== 'rounds:venue')).toEqual([]);
});

test('a browser found signed out (the sign-in ended with the browser) forgets the last workspace too', async ({ page, context }) => {
  await signInAsManager(page);
  await context.clearCookies();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await expect.poll(async () => Object.keys(await storedEntries(page))).toEqual([]);
});

test('signing out drops this browser’s notification subscription, so the next person here doesn’t get the last one’s notices', async ({ page }) => {
  // Headless Chromium has no push service: the subscription is stood in for.
  await page.addInitScript(() => {
    window.__unsubscribed = 0;
    const subscription = { unsubscribe: async () => { window.__unsubscribed += 1; return true; } };
    const registration = { pushManager: { getSubscription: async () => subscription } };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => registration,
      register: async () => registration, ready: Promise.resolve(registration), addEventListener() {}, controller: null } });
  });
  await signInAsManager(page);
  expect(await page.evaluate(() => window.__unsubscribed)).toBe(0);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  expect(await page.evaluate(() => window.__unsubscribed)).toBe(1);
});
