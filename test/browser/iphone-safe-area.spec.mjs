import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';
import { venues } from '../../src/domain.mjs';

// The iPhone app draws the page edge to edge (viewport-fit=cover, the status bar over the web view). Chromium emulates the
// insets of an iPhone 15/16 Pro: 59 px for the status bar and Dynamic Island, 34 px for the home indicator. Nothing the
// user reads or taps may sit under either.
const venueId = Object.keys(venues)[0];
const top = 59, bottom = 34, width = 393, height = 852;
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-safe-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

async function iphone(browser) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, bottom, left: 0, right: 0 } });
  return page;
}

// Visible text and controls inside the top bar, the bottom lane bar and any open dialog, and where they are.
const pinned = (page) => page.evaluate(() => [...document.querySelectorAll('.topbar a, .topbar button, .topbar .mode-pill, .lane-bar button, dialog[open] button, dialog[open] h2')]
  .filter((node) => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
  .map((node) => { const box = node.getBoundingClientRect(); return { label: (node.getAttribute('aria-label') || node.textContent).trim().slice(0, 30), top: Math.round(box.top), bottom: Math.round(box.bottom) }; }));
const under = (items) => items.filter((item) => item.top < top || item.bottom > height - bottom);

test('in the iPhone app nothing sits under the status bar, the Dynamic Island or the home indicator', async ({ browser }) => {
  const item = app.service.catalog(venueId).find((entry) => !entry.requiredModifier);
  await app.service.checkout({ venueId, role: 'customer', id: 'guest-1' },
    { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  const page = await iphone(browser);
  await page.goto(address);
  await expect(page.locator('.topbar .brand')).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.topbar')).paddingTop)).toBe(`${top}px`);
  expect(under(await pinned(page))).toEqual([]);

  // Scrolled: the sticky bar still keeps its content below the status bar.
  await page.evaluate(() => window.scrollTo(0, 600));
  expect(under(await pinned(page))).toEqual([]);

  // The bartender's lane bar stays above the home indicator, and its confirm sheet too.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Bar lanes' })).toBeVisible();
  expect(under(await pinned(page))).toEqual([]);
  await page.getByRole('button', { name: /^Review order / }).first().click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  const sheet = await page.locator('dialog[open]').boundingBox();
  expect(sheet.y).toBeGreaterThanOrEqual(top);
  expect(under(await pinned(page))).toEqual([]);
});

// The app's launch: the launch screen shows the sign's dark tubes; the page puts the same sign full screen, hides the
// launch screen, lights the sign as in the marketing videos, then fades out to the app. Once per launch.
test('in the iPhone app, the launch plays the sign once, full screen, then shows the app', async ({ browser }) => {
  const page = await iphone(browser);
  await page.addInitScript(() => {
    window.nativeCalls = [];
    window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios',
      nativePromise: (plugin, method) => { window.nativeCalls.push(`${plugin}.${method}`); return Promise.resolve({}); } };
  });
  await page.goto(address);
  const boot = page.locator('.boot-sign');
  await expect(boot).toHaveClass(/playing/);
  expect(await page.evaluate(() => window.nativeCalls)).toContain('SplashScreen.hide');
  // Centred and 38% of the longer side wide: where the launch screen draws the dark tubes.
  const box = await boot.locator('.logo').boundingBox();
  expect(Math.abs(box.width - 0.38 * height)).toBeLessThan(2);
  expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - height / 2)).toBeLessThan(2);
  await expect(boot).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator('.topbar .brand')).toBeVisible();
  // Reloading within the same launch goes straight to the app.
  await page.reload();
  await page.waitForTimeout(400);
  await expect(page.locator('.boot-sign')).toHaveCount(0);
  expect(await page.evaluate(() => window.nativeCalls)).toContain('SplashScreen.hide');
});
