import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

// App error reports and Diagnostics: a forced error in the page reaches the server's log as one scrubbed "CLIENT ERROR" line;
// Diagnostics opens from a long press on the footer version and sends a copy with a reference code.
let app, address, directory, lines;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-errors-'));
  lines = [];
  const apns = { async send() { return { status: 200, reason: '' }; }, close() {} };
  app = await createApplication({ dataDir: directory, workerInterval: 1000, apns, clientErrorLog: (line) => lines.push(line) });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });
const logged = () => lines.map((line) => JSON.parse(line.slice('CLIENT ERROR '.length)));

test('a forced error and an unhandled rejection reach the server log, scrubbed, and show in Diagnostics', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  // The footer shows the service-worker cache version once the worker has installed.
  const version = page.locator('#app-version');
  await expect(version).toHaveText(/^Web v\d+$/);
  await page.evaluate(() => {
    setTimeout(() => { throw new TypeError('forced failure for jane.doe@example.com with token=abcdefghijklmnopqrstuvwxyz123456'); }, 0);
    Promise.reject(new Error('forced rejection'));
  });
  await expect.poll(() => lines.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  for (const line of lines) {
    expect(line.startsWith('CLIENT ERROR {')).toBe(true);
    expect(line).not.toContain('jane.doe');
    expect(line).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
  }
  const [error, rejection] = logged();
  expect(error).toMatchObject({ world: 'local', kind: 'error', platform: 'web', shell: false, role: 'customer', venueId: 'small-victories' });
  expect(error.message).toContain('TypeError: forced failure for [email] with token=[removed]');
  expect(error.where).toBe('customer/menu');
  expect(error.cache).toMatch(/^rounds-shell-v\d+$/);
  expect(rejection).toMatchObject({ kind: 'rejection', message: 'forced rejection' });
  expect(error.install).toBe(rejection.install);

  // The hidden way in: press and hold the version in the footer.
  await version.scrollIntoViewIfNeeded();
  const box = await version.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(900);
  await page.mouse.up();
  const dialog = page.getByRole('dialog', { name: 'Diagnostics' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Browser', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/^OK in \d+ ms; simulation, no real charges$/)).toBeVisible();
  await expect(dialog.getByText('Customer', { exact: true })).toBeVisible();
  await expect(dialog.locator('.diag-errors li')).toHaveCount(2);
  await expect(dialog.locator('.diag-errors').getByText('TypeError: forced failure for [email] with token=[removed]', { exact: true })).toBeVisible();
  // Nothing in it names the person, and nothing typed.
  expect(await dialog.textContent()).not.toContain('jane.doe');

  const before = lines.length;
  await dialog.getByRole('button', { name: 'Send to support' }).click();
  await expect(dialog.getByText(/^Sent\. Reference [A-Z0-9]{6}: give this code to support\.$/)).toBeVisible();
  const ref = (await dialog.locator('#diag-ref strong').textContent()).trim();
  await expect.poll(() => lines.length).toBe(before + 1);
  const sent = logged().at(-1);
  expect(sent).toMatchObject({ kind: 'diagnostics', ref, role: 'customer' });
  expect(sent.text).toContain('Rounds diagnostics');
  expect(sent.text).toContain('Recent errors (2):');
});

test('a server fault and a native failure are reported with the app version from the iPhone shell', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const listeners = {};
    window.__fire = (name, data) => (listeners[name] ?? []).forEach((callback) => callback(data));
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      addListener: (plugin, event, callback) => { (listeners[`${plugin}.${event}`] ??= []).push(callback); return { remove() {} }; },
      nativePromise: async (plugin, method) => {
        if (plugin === 'App' && method === 'getInfo') return { version: '1.0', build: '57', id: 'com.roundsdrinks.app', name: 'Rounds' };
        if (plugin === 'PushNotifications' && method === 'checkPermissions') return { receive: 'granted' };
        if (plugin === 'PushNotifications' && method === 'register') { setTimeout(() => window.__fire('PushNotifications.registrationError', { error: 'no valid aps-environment entitlement' }), 0); return {}; }
        return {};
      },
    };
  });
  // The menu answers 500 once: the app reports it, then carries on with the next poll.
  let failed = false;
  await page.route('**/api/menu', async (route) => {
    if (failed) return route.continue();
    failed = true;
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'x' } }) });
  });
  await page.goto(`${address}/?q=secret-search`);
  await expect(page.locator('#app-version')).toHaveText('App 1.0 (57)');
  await expect.poll(() => logged().map((entry) => entry.kind).sort(), { timeout: 10_000 }).toEqual(expect.arrayContaining(['native', 'request']));
  const request = logged().find((entry) => entry.kind === 'request');
  expect(request).toMatchObject({ status: 500, platform: 'ios', shell: true, version: '1.0', build: '57' });
  expect(request.message).toBe('GET /menu answered 500 INTERNAL_ERROR');
  const native = logged().find((entry) => entry.kind === 'native');
  expect(native).toMatchObject({ where: 'push registration', message: 'no valid aps-environment entitlement' });
  expect(lines.join('\n')).not.toContain('secret-search');
});

test('blocked scripts, missing files, logged errors and failed self-checks are reported with the device, plus one visit', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  // Once the page is up, the next orders poll fails on the server; the server's request id comes back with it.
  await page.route('**/api/orders**', (route) => (route.request().method() === 'GET'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'x', requestId: 'feedbeef' } }) })
    : route.continue()));
  await page.evaluate(() => {
    // A script from another site (blocked by the page's policy), a missing picture, and an error the page logs itself.
    document.body.append(Object.assign(document.createElement('script'), { src: 'https://cdn.evil.example/x.js' }));
    document.body.append(Object.assign(document.createElement('img'), { src: '/missing-picture.png?for=jane.doe@example.com' }));
    console.error('Checkout widget failed', { name: 'Jane Doe' });
    // The sign shown half full, as a broken pour would leave it.
    const level = document.querySelector('.logo-beer-level');
    level.querySelectorAll('animate').forEach((node) => node.remove());
    level.setAttribute('height', '20');
  });
  await expect.poll(() => logged().map((entry) => entry.kind), { timeout: 25_000 }).toEqual(expect.arrayContaining(['csp', 'resource', 'console', 'request', 'check', 'visit']));
  const find = (kind) => logged().find((entry) => entry.kind === kind);
  expect(find('csp').message).toMatch(/^script-src(-elem)? blocked cdn\.evil\.example\/x\.js/);
  // The blocked script also never loads: both files are named, with no query string.
  expect(logged().filter((entry) => entry.kind === 'resource').map((entry) => entry.message).sort())
    .toEqual(['img did not load: /missing-picture.png', 'script did not load: cdn.evil.example/x.js']);
  expect(find('console').message).toBe('Checkout widget failed [object]');
  expect(find('request')).toMatchObject({ status: 500, requestId: 'feedbeef' });
  expect(find('check')).toMatchObject({ message: 'logo beer is not full (20 of 55.5)', where: 'self-check' });
  expect(find('visit').message).toBe('opened; 1 check failed');
  // Every report says which device it came from, coarsely.
  expect(find('visit')).toMatchObject({ os: 'Linux', viewport: '390x844', motion: 'normal', online: true });
  expect(find('visit').browser).toMatch(/^Chrome \d+$/);
  const all = lines.join('\n');
  for (const bad of ['jane.doe', 'Jane Doe']) expect(all).not.toContain(bad);
});
