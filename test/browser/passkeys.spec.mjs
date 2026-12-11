import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

// Face ID sign-in (docs/superpowers/specs/2026-12-11-passkeys-design.md) with Chromium's virtual authenticator standing in
// for the phone: add a passkey on the Account page, sign out, sign back in with it alone, then remove it.
// Test-only credentials, never used anywhere else.
const owner = { username: 'owner-test', password: 'correct horse 42' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-passkeys-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) } });
  // WebAuthn needs a host name, not an IP address: localhost is a secure context.
  address = (await app.listen(0)).replace('127.0.0.1', 'localhost');
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('add a passkey on the Account page, sign out, sign in with it alone, then remove it', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'The virtual authenticator is a Chromium DevTools feature.');
  const response = await fetch(`${address}/api/signup`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ada@example.com', password: 'guest password 9', name: 'Ada Okafor', adult: true }) });
  expect(response.status).toBe(200);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const devtools = await context.newCDPSession(page);
  await devtools.send('WebAuthn.enable');
  const { authenticatorId } = await devtools.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal',
    hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });

  await page.goto(`${address}/?venue=oconnors`);
  // No passkey yet: the button is there, and trying it with none on the device changes nothing.
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  await page.getByLabel('Email or username').fill('ada@example.com');
  await page.getByLabel('Password').fill('guest password 9');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'What are we drinking?' })).toBeVisible();
  await page.getByRole('button', { name: 'Account settings for Ada Okafor' }).click();
  const card = page.locator('#passkeys');
  await expect(card.getByRole('heading', { name: 'Face ID & passkeys' })).toBeVisible();
  await card.getByLabel('Your password, to add it').fill('guest password 9');
  await card.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.locator('#toast')).toContainText('Passkey added');
  await expect(card.locator('.account-row')).toHaveCount(1);
  const { credentials } = await devtools.send('WebAuthn.getCredentials', { authenticatorId });
  expect(credentials).toHaveLength(1);
  expect(credentials[0].isResidentCredential).toBe(true);

  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('heading', { name: 'What are we drinking?' })).toBeVisible();
  expect((await devtools.send('WebAuthn.getCredentials', { authenticatorId })).credentials[0].signCount).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Account settings for Ada Okafor' }).click();
  await expect(card).toContainText('Last used');
  await card.getByRole('button', { name: /^Remove the / }).click();
  await expect(card.locator('.account-row')).toHaveCount(0);
  // The phone still has the key, but it no longer opens the account.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.locator('.form-error')).toContainText('isn’t on a Rounds account');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
