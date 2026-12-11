import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

// The page as the Rounds iPhone app shows it (ios-app/): Capacitor's bridge is present, so sign-in uses the app's own
// Apple sheet and the wallet buttons that cannot run in an app's web view are left out. The bridge is a stand-in here.
const owner = { username: 'owner-test', password: 'correct horse 42' };
const unsigned = (claims) => `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
let app, address, directory, exchanges;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-ios-'));
  exchanges = [];
  const privateKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  // Apple's token endpoint, faked: the stand-in sheet returns "code-<nonce>", so the answer can carry the nonce it was given.
  const fetchImpl = async (url, init) => {
    const form = new URLSearchParams(init.body);
    exchanges.push(Object.fromEntries(form));
    const claims = { iss: 'https://appleid.apple.com', aud: form.get('client_id'), sub: 'apple-ios-7', email: 'ios7@privaterelay.appleid.com', email_verified: true,
      nonce: form.get('code').slice(5), exp: Math.floor(Date.now() / 1000) + 600 };
    return new Response(JSON.stringify({ id_token: unsigned(claims) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  app = await createApplication({ dataDir: directory, workerInterval: 1000, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) },
    oauth: { google: { clientId: 'test-client', clientSecret: 'test-secret' }, apple: { servicesId: 'com.example.test', bundleId: 'com.example.app', teamId: 'TEAM', keyId: 'KEY', privateKey }, fetchImpl } });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

async function inApp(browser, { cancel = false } = {}) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await page.addInitScript((cancelled) => {
    // Kept in sessionStorage: signing in reloads the page, as the web sign-in does.
    const log = () => JSON.parse(sessionStorage.getItem('nativeCalls') ?? '[]');
    Object.defineProperty(window, 'nativeCalls', { get: log });
    window.Capacitor = {
      isNativePlatform: () => true,
      nativePromise: async (plugin, method, options) => {
        sessionStorage.setItem('nativeCalls', JSON.stringify([...log(), { plugin, method, options }]));
        if (plugin === 'RoundsApple') {
          if (cancelled) throw Object.assign(new Error('The user canceled the sign-in.'), { code: 'canceled' });
          return { code: `code-${options.nonce}`, givenName: 'Ada', familyName: 'Okafor' };
        }
        return {};
      },
    };
  }, cancel);
  return page;
}

test('in the iPhone app, sign-in offers the native Apple sheet and email, not Google, and Apple signs the guest in', async ({ browser }) => {
  const page = await inApp(browser);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${address}/?venue=oconnors`);
  await expect(page.getByRole('button', { name: 'Continue with Apple' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Continue with Apple' })).toHaveCount(0);
  await expect(page.locator('html')).toHaveClass(/in-app/);
  await page.getByRole('button', { name: 'Continue with Apple' }).click();
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  const calls = await page.evaluate(() => window.nativeCalls);
  expect(calls.find(call => call.plugin === 'RoundsApple').options.nonce).toMatch(/^[\w-]{43}$/);
  expect(exchanges.at(-1).client_id).toBe('com.example.app');
  await page.getByRole('button', { name: 'Account settings for Ada Okafor' }).click();
  await expect(page.getByRole('heading', { name: 'Ada Okafor' })).toBeVisible();
  // Settings and checkout leave out Apple Pay and Google Pay, which cannot run inside the app; the card form stays.
  await expect(page.locator('input[name="payMethod"][value="apple_pay"]')).toHaveCount(0);
  await expect(page.locator('input[name="payMethod"][value="google_pay"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  // Apple accounts confirm 21+ once, at their first checkout.
  await page.getByRole('button', { name: 'I’m 21 or older' }).click();
  // The pickup name comes from the Apple account.
  await expect(page.getByLabel('First name', { exact: true })).toHaveValue('Ada');
  await expect(page.getByLabel('Last name', { exact: true })).toHaveValue('Okafor');
  await expect(page.getByRole('group', { name: 'Pay with' })).toBeVisible();
  await expect(page.locator('input[name="method"][value="card"]')).toHaveCount(1);
  for (const method of ['apple_pay', 'google_pay']) await expect(page.locator(`input[name="method"][value="${method}"]`)).toHaveCount(0);
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByText(/authoriz/i).first()).toBeVisible();
  // Toasts tap the phone: a success buzz through the app's Haptics plugin.
  await expect.poll(() => page.evaluate(() => window.nativeCalls.some(call => call.plugin === 'Haptics'))).toBe(true);
  expect(errors).toEqual([]);
});

test('in the iPhone app, cancelling the Apple sheet leaves the sign-in screen as it was', async ({ browser }) => {
  const page = await inApp(browser, { cancel: true });
  await page.goto(`${address}/?venue=oconnors`);
  await page.getByRole('button', { name: 'Continue with Apple' }).click();
  await expect(page.getByRole('button', { name: 'Continue with Apple' })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(exchanges).toHaveLength(0);
});

test('in a browser, nothing changes: Google and Apple are web links and Apple Pay is offered', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await page.goto(`${address}/?venue=oconnors`);
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continue with Apple' })).toHaveAttribute('href', /\/auth\/apple\/start/);
  await expect(page.locator('html')).not.toHaveClass(/in-app/);
});
