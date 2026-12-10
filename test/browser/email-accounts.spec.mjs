import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

// Forgot password and email confirmation on a local server, where Rounds keeps its emails in a simulated outbox.
// Test-only credentials, never used anywhere else.
const owner = { username: 'owner-test', password: 'correct horse 42' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-email-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) } });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const signUp = async (email, password) => {
  const response = await fetch(`${address}/api/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, name: 'Ada Okafor', adult: true }) });
  expect(response.status).toBe(200);
  return response.headers.getSetCookie()[0].split(';')[0];
};

test('forgot password: the emailed link opens a new-password form, every device is signed out, and the new password signs in', async ({ browser }) => {
  const oldDevice = await signUp('ada@example.com', 'old password 1');
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${address}/?venue=small-victories`);
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.locator('.sign-in-done')).toContainText('If a Rounds account uses that email');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The local outbox stands in for the inbox on a local test server.
  await page.getByRole('button', { name: 'Open local outbox' }).click();
  const email = page.locator('.outbox-item', { hasText: 'Reset your Rounds password' });
  await expect(email).toContainText('To ada@example.com');
  await email.getByRole('link', { name: 'Open the link in this email' }).click();
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await expect(page).toHaveURL(`${address}/`);

  await page.getByLabel('New password', { exact: true }).fill('short');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('alert')).toHaveText('Use a password of at least 8 characters.');
  await page.getByLabel('New password', { exact: true }).fill('brand new pass 5');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.locator('.sign-in-done')).toContainText('Password changed. Every device was signed out.');
  expect((await fetch(`${address}/api/account`, { headers: { Cookie: oldDevice } })).status).toBe(401);

  await expect(page.getByLabel('Email or username')).toHaveValue('ada@example.com');
  await page.getByLabel('Password').fill('brand new pass 5');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Account settings for Ada Okafor' }).click();
  // The reset link proved the email.
  await expect(page.locator('.email-status')).toContainText('Verified');
  expect(errors).toEqual([]);
});

test('a new account confirms its email from the link, which only works while signed in to that account', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${address}/?venue=small-victories`);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Your name').fill('Ada Okafor');
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByLabel('Password').fill('guest password 9');
  await page.getByLabel('I’m 21 or older', { exact: false }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('button', { name: 'Account settings for Ada Okafor' }).click();
  await expect(page.locator('.email-status')).toContainText('Not verified');

  // Opened in a browser that is not signed in, the link waits for a sign-in to that account.
  const link = app.mailer.outbox.latest('ada@example.com').text.match(/http\S+#verify=[\w-]+/)[0];
  const other = await (await browser.newContext()).newPage();
  await other.goto(link);
  await expect(other.getByText('Sign in to finish confirming your email.')).toBeVisible();
  await expect(other).toHaveURL(`${address}/`);
  await other.getByLabel('Email or username').fill('ada@example.com');
  await other.getByLabel('Password').fill('guest password 9');
  await other.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(other.getByText('Your email is confirmed.')).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: 'Account settings for Ada Okafor' }).click();
  await expect(page.locator('.email-status')).toContainText('Verified');
  await expect(page.getByRole('button', { name: 'Resend link' })).toHaveCount(0);
  expect(errors).toEqual([]);
});
