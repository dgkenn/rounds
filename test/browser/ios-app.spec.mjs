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

// square: the page is told Square's sandbox is on (see squareSandbox), which needs Square's script past this server's CSP and
// requests that reach the test's routes rather than the service worker.
async function inApp(browser, { cancel = false, square = false } = {}) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, ...(square ? { bypassCSP: true, serviceWorkers: 'block' } : {}) })).newPage();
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
        // Apple Pay (RoundsPay). The test sets how the phone answers in sessionStorage 'applePay':
        // { status: { ready, hasCard } | 'missing', answers: ['cancel' | nonce, ...] }, one answer per sheet.
        if (plugin === 'RoundsPay') {
          const setup = JSON.parse(sessionStorage.getItem('applePay') ?? '{"status":"missing","answers":[]}');
          if (setup.status === 'missing') throw Object.assign(new Error('"RoundsPay" plugin is not implemented on ios'), { code: 'UNIMPLEMENTED' });
          if (method === 'status') return setup.status;
          const answer = setup.answers.shift();
          sessionStorage.setItem('applePay', JSON.stringify(setup));
          if (answer === 'cancel') throw Object.assign(new Error('Apple Pay was closed. Nothing was charged.'), { code: 'cancelled' });
          return { nonce: answer };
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
  // Google Pay has no iPhone path, so the app leaves it out. Apple Pay stays a choice: the app pays with it natively.
  await expect(page.locator('input[name="payMethod"][value="apple_pay"]')).toHaveCount(1);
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
  // Rule change (2026-12-12, user): ways to pay that cannot be used here are not shown at all. With the labelled
  // simulator there is no Square, so only the demo payment is offered, and the app is never asked about Apple Pay.
  await expect(page.locator('input[name="method"]')).toHaveCount(1);
  await expect(page.locator('input[name="method"][value="simulated"]')).toBeChecked();
  await expect(page.locator('.pay-tile[data-method="apple_pay"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.nativeCalls.filter(call => call.plugin === 'RoundsPay'))).toEqual([]);
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByText('Card held, not charged').first()).toBeVisible();
  // Toasts tap the phone: a success buzz through the app's Haptics plugin.
  await expect.poll(() => page.evaluate(() => window.nativeCalls.some(call => call.plugin === 'Haptics'))).toBe(true);
  expect(errors).toEqual([]);
});

// Square sandbox as the page sees it, with Square's web script faked: its card field draws nothing and is never used here.
async function squareSandbox(page, orders) {
  await page.route('**/api/payment-options', route => route.fulfill({ json: { data: { provider: 'square_sandbox', label: 'Square sandbox', live: false,
    applicationId: 'sandbox-sq0idb-TESTAPP', locationId: 'LTEST', sdk: 'https://sandbox.web.squarecdn.com/v1/square.js', methods: ['card', 'apple_pay', 'google_pay'] } } }));
  await page.route('https://sandbox.web.squarecdn.com/v1/square.js', route => route.fulfill({ contentType: 'text/javascript', body: `window.Square = { payments: () => ({
    card: async () => ({ attach: async () => {}, tokenize: async () => ({ status: 'OK', token: 'cnon:card-test' }) }),
    paymentRequest: () => ({}), applePay: async () => { throw new Error('web Apple Pay asked for in the app'); }, googlePay: async () => { throw new Error('no'); } }) };` }));
  // The server here runs the simulator, so the order is caught on its way out and its request kept.
  await page.route('**/api/orders', route => {
    if (route.request().method() !== 'POST') return route.continue();
    orders.push(route.request().postDataJSON());
    return route.fulfill({ status: 402, json: { error: { code: 'PAYMENT_DECLINED', message: 'Declined in this test.' } } });
  });
}
const setApplePay = (page, setup) => page.evaluate(value => sessionStorage.setItem('applePay', JSON.stringify(value)), setup);
const applePayTile = page => page.locator('.pay-tile[data-method="apple_pay"]');

test('in the iPhone app with Square, Apple Pay runs through the app: greyed out until the phone can pay, and its nonce places the hold', async ({ browser }) => {
  const page = await inApp(browser, { square: true });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const orders = [];
  await squareSandbox(page, orders);
  await page.goto(`${address}/?venue=oconnors`);
  await page.getByRole('button', { name: 'Continue with Apple' }).click();
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  const checkout = async () => {
    await page.getByRole('button', { name: 'Check out your round' }).click();
    const adult = page.getByRole('button', { name: 'I’m 21 or older' });
    if (await adult.isVisible().catch(() => false)) await adult.click();
    await expect(page.getByRole('group', { name: 'Pay with' })).toBeVisible();
  };
  const close = () => page.keyboard.press('Escape');

  // An app build without RoundsPay: Apple Pay can't be chosen and says why.
  await checkout();
  await expect(applePayTile(page)).toContainText('Update the app');
  await expect(page.locator('input[name="method"][value="apple_pay"]')).toBeDisabled();
  await expect(page.locator('input[name="method"][value="google_pay"]')).toHaveCount(0);
  await close();

  // RoundsPay is there but this build has no merchant ID, then a phone with Apple Pay but no card in Wallet.
  for (const [status, note] of [[{ ready: false, hasCard: false }, 'Not set up yet'], [{ ready: true, hasCard: false }, 'Add a card in Wallet']]) {
    await setApplePay(page, { status, answers: [] });
    await page.reload();
    await checkout();
    // Something the guest can fix (a card in Wallet) is shown greyed out with the reason; a build that isn't set up is hidden.
    if (note === 'Not set up yet') await expect(applePayTile(page)).toBeHidden();
    else {
      await expect(applePayTile(page)).toContainText(note);
      await expect(page.locator('input[name="method"][value="apple_pay"]')).toBeDisabled();
    }
    await close();
  }
  expect(orders).toEqual([]);

  // Ready: the first sheet is closed (nothing sent, no error), the second returns Square's nonce.
  await setApplePay(page, { status: { ready: true, hasCard: true }, answers: ['cancel', 'cnon:apple-test'] });
  await page.reload();
  await checkout();
  await expect(applePayTile(page).locator('.pay-note')).toHaveCount(0);
  await applePayTile(page).click();
  const submit = page.locator('#pay-submit');
  await expect(submit).toHaveText(/^Hold \$\d+\.\d\d with Apple Pay$/);
  const shownCents = Math.round(Number((await submit.textContent()).match(/\$([\d.]+)/)[1]) * 100);
  await submit.click();
  await expect(submit).toBeEnabled();
  await expect(page.locator('#pay-error')).toBeHidden();
  expect(orders).toEqual([]);
  await submit.click();
  await expect.poll(() => orders.length).toBe(1);
  expect(orders[0].payment).toEqual({ method: 'apple_pay', sourceId: 'cnon:apple-test' });
  // The sheet asked for exactly the total the guest saw, in cents, which is also what the server is told to expect.
  const sheets = await page.evaluate(() => window.nativeCalls.filter(call => call.plugin === 'RoundsPay' && call.method === 'pay').map(call => call.options));
  expect(sheets).toHaveLength(2);
  for (const sheet of sheets) expect(sheet).toEqual({ applicationId: 'sandbox-sq0idb-TESTAPP', amountCents: shownCents, label: expect.stringMatching(/O.Connor/) });
  expect(orders[0].expectedTotal).toBe(shownCents);
  const statuses = await page.evaluate(() => window.nativeCalls.filter(call => call.plugin === 'RoundsPay' && call.method === 'status').map(call => call.options));
  expect(new Set(statuses.map(options => options.applicationId))).toEqual(new Set(['sandbox-sq0idb-TESTAPP']));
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
