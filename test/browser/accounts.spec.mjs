import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

// Test-only credentials, never used anywhere else.
const owner = { username: 'owner-test', password: 'correct horse 42' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-accounts-'));
  // Google and Apple are "set up" with dummy settings so their buttons show; nothing here follows them off the site.
  const { generateKeyPairSync } = await import('node:crypto');
  const appleKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  app = await createApplication({ dataDir: directory, workerInterval: 1000, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) },
    oauth: { google: { clientId: 'test-client', clientSecret: 'test-secret' }, apple: { servicesId: 'com.example.test', teamId: 'TEAM', keyId: 'KEY', privateKey: appleKey } } });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('a guest from the bar QR signs up with email and sees only the guest app', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${address}/?venue=oconnors`);
  await expect(page.getByText('Ordering at', { exact: false })).toContainText('O’Connor’s');
  await expect(page).toHaveURL(`${address}/`);
  // Google and Apple follow the "Remember me" box, like the email form.
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute('href', '/auth/google/start?remember=0');
  await page.getByLabel('Remember me on this device').check();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute('href', '/auth/google/start?remember=1');
  await expect(page.getByRole('link', { name: 'Continue with Apple' })).toHaveAttribute('href', '/auth/apple/start?remember=1');
  expect(await noSideScroll(page)).toBe(true);

  await page.getByRole('button', { name: 'Create an account' }).click();
  await expect(page.getByRole('heading', { name: 'Create your Rounds account' })).toBeVisible();
  await page.getByLabel('Your name').fill('Ada Okafor');
  await page.getByLabel('Email').fill('ada@example.com');
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('at least 8 characters');
  await page.getByLabel('Your name').fill('Ada Okafor');
  await page.getByLabel('Password').fill('guest password 9');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('21 or older');
  await page.getByLabel('Your name').fill('Ada Okafor');
  await page.getByLabel('Password').fill('guest password 9');
  await page.getByLabel('I’m 21 or older', { exact: false }).check();
  await page.getByRole('button', { name: 'Create account' }).click();

  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  // Rule change (2026-12-12, look pass): a guest has one role, so the row of role tabs is not shown at all.
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Bartender', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Manager', exact: true })).toHaveCount(0);
  expect(await noSideScroll(page)).toBe(true);

  // Signing out and back in by email lands in the same account.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Email or username').fill('ADA@example.com');
  await page.getByLabel('Password').fill('guest password 9');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the owner invites a bartender by link; the bartender joins with their own account and loses access when removed', async ({ browser }) => {
  const ownerPage = await (await browser.newContext({ viewport: { width: 1366, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })).newPage();
  const errors = []; ownerPage.on('pageerror', error => errors.push(error.message));
  await ownerPage.goto(`${address}/?venue=oconnors`);
  await ownerPage.getByLabel('Email or username').fill(owner.username);
  await ownerPage.getByLabel('Password').fill(owner.password);
  await ownerPage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Manager', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Staff & bar QR' }).click();
  await expect(ownerPage.getByRole('img', { name: 'QR code that opens Rounds at O’Connor’s' })).toBeVisible();
  await expect(ownerPage.getByText('No staff yet')).toBeVisible();
  await ownerPage.getByLabel('Name', { exact: true }).fill('Sam');
  await ownerPage.locator('#invite-role').selectOption('bartender');
  await ownerPage.getByRole('button', { name: 'Create invite link' }).click();
  const link = await ownerPage.getByLabel('Invite link').inputValue();
  expect(link).toMatch(/\/#invite=[A-Za-z0-9_-]{43}$/);
  await ownerPage.getByRole('button', { name: 'Copy link' }).click();
  expect(await ownerPage.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await expect(ownerPage.getByText('Pending invites')).toBeVisible();

  const samPage = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  samPage.on('pageerror', error => errors.push(error.message));
  await samPage.goto(link);
  await expect(samPage.getByText('You have a staff invite.')).toBeVisible();
  await samPage.getByRole('button', { name: 'Create an account' }).click();
  await samPage.getByLabel('Your name').fill('Sam Reyes');
  await samPage.getByLabel('Email').fill('sam@example.com');
  await samPage.getByLabel('Password').fill('sam password 77');
  await samPage.getByLabel('I’m 21 or older', { exact: false }).check();
  await samPage.getByRole('button', { name: 'Create account' }).click();
  await expect(samPage.getByText('You joined O’Connor’s as a bartender.')).toBeVisible();
  await expect(samPage.getByRole('heading', { name: 'Sam Reyes’s queue' })).toBeVisible();
  await expect(samPage.getByRole('button', { name: 'Manager', exact: true })).toHaveCount(0);
  await expect(samPage.getByRole('button', { name: 'Bartender A' })).toHaveCount(0);
  // Shift mode (user, 2026-12-12): on a phone a signed-in bartender's board has no logo row and no role tabs. Menu
  // brings the header back; Hide menu puts it away again.
  await expect(samPage.locator('.topbar')).toBeHidden();
  await expect(samPage.getByRole('navigation', { name: 'Workspaces' })).toBeHidden();
  await samPage.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(samPage.locator('.topbar .brand')).toBeVisible();
  await expect(samPage.getByRole('button', { name: 'Customer', exact: true })).toBeVisible();
  await samPage.getByRole('button', { name: 'Hide menu', exact: true }).click();
  await expect(samPage.locator('.topbar')).toBeHidden();

  // The owner sees Sam on the team and removes him; Sam's bar screen stops working.
  await ownerPage.getByRole('button', { name: 'Staff & bar QR' }).click();
  await expect(ownerPage.getByText('sam@example.com', { exact: false })).toBeVisible();
  await ownerPage.getByRole('button', { name: 'Remove', exact: true }).click();
  await ownerPage.locator('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(ownerPage.getByText('Sam was removed from the staff.')).toBeVisible();
  await samPage.reload();
  await expect(samPage.getByRole('button', { name: 'Bartender', exact: true })).toHaveCount(0);
  await expect(samPage.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('without the bar QR, guests pick their bar from the Boston list; only bars on Rounds open, and the choice is remembered', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await expect(page.getByRole('heading', { name: 'Where are you drinking?' })).toBeVisible();
  const lists = page.locator('.bar-list');
  // Rule change 2026-12-11: two made-up sample bars are on Rounds (src/venues.mjs).
  await expect(lists.first().getByRole('button')).toHaveText([/Fitzpatrick’s.*sample bar/, /O’Connor’s.*sample bar/]);
  // Other Boston bars are listed but cannot be chosen.
  await expect(page.getByText('Warren Tavern')).toBeVisible();
  await expect(page.getByRole('button', { name: /Warren Tavern/ })).toHaveCount(0);
  await page.getByLabel('Search bars').fill('fenway');
  await expect(page.getByText('Bleacher Bar')).toBeVisible();
  await expect(page.getByRole('button', { name: /O’Connor’s/ })).toHaveCount(0);
  await page.getByLabel('Search bars').fill('');
  await expect(page.getByLabel('Remember this bar on this device')).toBeChecked();
  await page.getByRole('button', { name: /O’Connor’s/ }).click();
  await expect(page.getByText('Ordering at', { exact: false })).toContainText('O’Connor’s');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where are you drinking?' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a staff member who made their own account is added by the owner by email', async ({ browser }) => {
  const kim = await (await browser.newContext()).newPage();
  await kim.goto(`${address}/?venue=oconnors`);
  await kim.getByRole('button', { name: 'Create an account' }).click();
  await expect(kim.getByText('Work at a bar on Rounds?', { exact: false })).toBeVisible();
  await kim.getByLabel('Your name').fill('Kim Park');
  await kim.getByLabel('Email').fill('kim@example.com');
  await kim.getByLabel('Password').fill('kim password 88');
  await kim.getByLabel('I’m 21 or older', { exact: false }).check();
  await kim.getByRole('button', { name: 'Create account' }).click();
  await expect(kim.getByRole('button', { name: 'Bartender', exact: true })).toHaveCount(0);
  // Only an account that confirmed its email can be added by email: Kim opens the link Rounds emailed her.
  await expect(kim.getByRole('button', { name: 'Account settings for Kim Park' })).toBeVisible();
  await kim.goto(app.mailer.outbox.latest('kim@example.com').text.match(/http\S+#verify=[\w-]+/)[0]);
  await expect(kim.getByText('Your email is confirmed.')).toBeVisible();

  const ownerPage = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  await ownerPage.goto(`${address}/?venue=oconnors`);
  await ownerPage.getByLabel('Email or username').fill(owner.username);
  await ownerPage.getByLabel('Password').fill(owner.password);
  await ownerPage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Manager', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Staff & bar QR' }).click();
  await ownerPage.getByLabel('Their Rounds email').fill('nobody@example.com');
  await ownerPage.getByRole('button', { name: 'Add to staff' }).click();
  await expect(ownerPage.getByText('No Rounds account uses that email', { exact: false })).toBeVisible();
  // A background refresh that lands while the owner is typing waits for them (found 2026-12-12: the redraw replaced
  // the email field mid-entry and the new address was appended to the old one). Select all, a refresh, then type.
  const email = ownerPage.getByLabel('Their Rounds email');
  await email.evaluate(node => { node.focus(); node.select(); });
  await ownerPage.evaluate(() => window.dispatchEvent(new Event('online')));
  await ownerPage.waitForTimeout(350);
  await ownerPage.keyboard.insertText('kim@example.com');
  await expect(email).toHaveValue('kim@example.com');
  await ownerPage.locator('#grant-role').selectOption('manager');
  await ownerPage.getByRole('button', { name: 'Add to staff' }).click();
  await expect(ownerPage.getByText('kim@example.com was added to the staff.')).toBeVisible();
  await kim.reload();
  await expect(kim.getByRole('button', { name: 'Manager', exact: true })).toBeVisible();
});

test('a staff list that arrives while the owner is typing does not wipe the email field', async ({ browser }) => {
  const ownerPage = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  await ownerPage.goto(`${address}/?venue=oconnors`);
  await ownerPage.getByLabel('Email or username').fill(owner.username);
  await ownerPage.getByLabel('Password').fill(owner.password);
  await ownerPage.getByRole('button', { name: 'Sign in', exact: true }).click();
  await ownerPage.getByRole('button', { name: 'Manager', exact: true }).click();
  // Hold the staff list back so the owner types before it lands and redraws the screen.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await ownerPage.route('**/api/staff', async route => { await held; await route.continue(); });
  const listed = ownerPage.waitForResponse('**/api/staff');
  await ownerPage.getByRole('button', { name: 'Staff & bar QR' }).click();
  await ownerPage.getByLabel('Their Rounds email').fill('typed-early@example.com');
  release();
  await listed;
  await expect(ownerPage.getByRole('heading', { name: 'Team' })).toBeVisible();
  await expect(ownerPage.getByLabel('Their Rounds email')).toHaveValue('typed-early@example.com');
  // After a failed add the email stays for fixing; after a successful one the form would start clean.
  await ownerPage.getByRole('button', { name: 'Add to staff' }).click();
  await expect(ownerPage.getByText('No Rounds account uses that email', { exact: false })).toBeVisible();
  await expect(ownerPage.getByLabel('Their Rounds email')).toHaveValue('typed-early@example.com');
});

test('a guest edits settings: the default tip starts the next round, the bar is remembered, and checkout shows how to pay', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${address}/?venue=oconnors`);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Your name').fill('Lee Chen');
  await page.getByLabel('Email').fill('lee@example.com');
  await page.getByLabel('Password').fill('lee password 55');
  await page.getByLabel('I’m 21 or older', { exact: false }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Account settings for Lee Chen' }).click();
  await expect(page.getByRole('heading', { name: 'Lee Chen' })).toBeVisible();
  await page.getByLabel('Name on your rounds').fill('Lee C.');
  await page.getByRole('radio', { name: '25%' }).check();
  await page.getByRole('radio', { name: 'Apple Pay' }).check();
  await expect(page.locator('input[name="payMethod"][value="venmo"]')).toBeDisabled();
  await page.getByLabel('Your bar').selectOption('oconnors');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Lee C.' })).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await page.screenshot({ path: 'test-results/account-settings.png', fullPage: true });

  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await expect(page.getByRole('button', { name: '25%' })).toHaveAttribute('aria-pressed', 'true');
  // The pickup name comes from the account's name, split at the first space.
  await expect(page.getByLabel('First name', { exact: true })).toHaveValue('Lee');
  await expect(page.getByLabel('Last name', { exact: true })).toHaveValue('C.');
  await expect(page.getByRole('group', { name: 'Pay with' })).toBeVisible();
  await expect(page.locator('input[name="method"][value="simulated"]')).toBeChecked();
  // Rule change (2026-12-12, user): ways to pay that cannot be used here are not shown, in place of greyed-out tiles.
  for (const method of ['card', 'apple_pay', 'google_pay', 'venmo']) await expect(page.locator(`input[name="method"][value="${method}"]`)).toHaveCount(0);
  await page.screenshot({ path: 'test-results/pay-with.png' });
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByText('Card held, not charged').first()).toBeVisible();

  // The remembered bar opens first after signing out and back in, without the picker.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  // Wait for the sign-in screen, as a person would: leaving the page mid-sign-out cancels the request that ends the session.
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await page.goto(address);
  await page.getByLabel('Email or username').fill('lee@example.com');
  await page.getByLabel('Password').fill('lee password 55');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('O’Connor’s', { exact: false }).first()).toBeVisible();
  expect(errors).toEqual([]);
});
