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
