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
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-demo-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, demo: true, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) } });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('demo mode skips sign-in, switches between guest, bartender and manager, and exits back to sign-in', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${address}/?venue=small-victories`);
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await page.getByRole('button', { name: 'Try demo mode' }).click();
  // Like a guest who just picked a bar: rounds in the app, or a tab at the bar.
  await expect(page.getByRole('heading', { name: 'How are you drinking tonight?' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Start a tab/ })).toBeVisible();
  await page.getByRole('button', { name: /Order rounds in the app/ }).click();

  const tabs = page.getByRole('navigation', { name: 'Workspaces' });
  for (const name of ['Customer', 'Bartender', 'Manager']) await expect(tabs.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(page.locator('.mode-pill')).toHaveText('Demo');
  await expect(page.getByRole('button', { name: 'Exit demo' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // A pretend order needs no card.
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByRole('button', { name: 'Authorize demo order', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();

  await tabs.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.locator('.claim-row')).toHaveCount(1);
  await tabs.getByRole('button', { name: 'Manager', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Staff & bar QR' })).toHaveCount(0);

  // A reload stays in the demo; Exit demo goes back to sign-in.
  await page.reload();
  await expect(page.locator('.mode-pill')).toHaveText('Demo');
  await page.getByRole('button', { name: 'Exit demo' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
  await expect(page.locator('.mode-pill')).toHaveText('Simulation');
});

test('the bar picker offers demo mode too', async ({ page }) => {
  await page.goto(address);
  await expect(page.getByRole('heading', { name: 'Where are you drinking?' })).toBeVisible();
  await page.getByRole('button', { name: 'Try demo mode' }).click();
  await expect(page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Manager', exact: true })).toBeVisible();
});

test('in the demo, the bartender scan finds a guest even with no camera and nobody waiting, and the scan is the biggest thing on the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${address}/?venue=small-victories`);
  await page.getByRole('button', { name: 'Try demo mode' }).click();
  await page.getByRole('button', { name: /Start a tab/ }).click();
  await expect(page.getByRole('button', { name: /Open a tab/ })).toBeVisible();
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Bartender', exact: true }).click();
  const scan = page.getByRole('button', { name: 'Scan pickup QR' });
  await expect(scan).toBeVisible();
  await expect(page.getByRole('region', { name: 'Demo scanner' })).toHaveCount(0);
  // The workspace re-renders as data arrives, so measure once it settles.
  await expect.poll(async () => (await scan.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(100);
  // Headless Chromium has no camera: the demo still "scans" and makes a sample guest with a paid round.
  await scan.click();
  await expect(page.getByText('QR matched this order', { exact: false })).toBeVisible({ timeout: 10_000 });
  await expect(page.locator('.dialog-order .guest-last')).not.toBeEmpty();
  expect(errors).toEqual([]);
});

test('the sign lights letter by letter: a random letter of the logo buzzes every few seconds', async ({ page }) => {
  await page.goto(`${address}/?venue=small-victories`);
  const flickered = await page.evaluate(() => new Promise(resolve => {
    const seen = new Set();
    new MutationObserver(records => records.forEach(record => record.target.classList.contains('flicker') && seen.add(record.target.textContent)))
      .observe(document.querySelector('.logo-word'), { subtree: true, attributes: true, attributeFilter: ['class'] });
    setTimeout(() => resolve([...seen]), 12_000);
  }));
  expect(flickered.length).toBeGreaterThan(0);
});

test('the sign settles on a full mug: the beer pours once and never drains, overflows or drips', async ({ page }) => {
  await page.goto(`${address}/?venue=small-victories`);
  await expect(page.locator('.logo .logo-spill, .logo .logo-drop, .logo .logo-pop')).toHaveCount(0);
  // The old loop drained the mug from about 6 s and left it empty at 8 s; now it stays full.
  for (const at of [3000, 8000]) {
    await page.waitForTimeout(at === 3000 ? 3000 : 5000);
    // The beer shows through a clip that rises as it pours (SVG animation, so Safari draws it too): full is 55.5 units (the glass and its glow).
    const fill = await page.locator('.logo .logo-beer-level').evaluate(node => node.height.animVal.value / 55.5);
    expect(fill).toBeCloseTo(1, 2);
  }
});

// The server forgets demo sessions on every deploy, restart and sleep. A browser holding an old demo token must open a fresh
// demo session, not bounce to the sign-in screen (it used to loop there: each "Try demo mode" reused the dead token).
test('a demo token the server has forgotten opens a fresh demo session instead of bouncing to sign-in', async ({ page }) => {
  await page.goto(`${address}/?venue=small-victories`);
  await page.getByRole('button', { name: 'Try demo mode' }).click();
  await page.getByRole('button', { name: /Order rounds in the app/ }).click();
  await expect(page.locator('.mode-pill')).toHaveText('Demo');
  // What a restart does to this browser: every saved demo token is now unknown to the server.
  await page.evaluate(async () => {
    const { update } = await import('/storage.js');
    for (const key of ['demo-session:customer', 'demo-session:manager', 'demo-session:bartender:bartender-a']) {
      await update(key, (saved) => saved && { ...saved, token: 'forgotten-by-the-server-0123456789abcdef0123' });
    }
  });
  await page.reload();
  await expect(page.locator('.mode-pill')).toHaveText('Demo');
  await page.waitForTimeout(2500);
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Customer', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Workspaces' }).getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Scan pickup QR' })).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toHaveCount(0);
});
