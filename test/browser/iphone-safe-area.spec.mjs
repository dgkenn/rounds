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
// Changed 2026-12-11 (user: "glitchy"): the sign no longer pauses and resumes its animations (the "playing" class is gone).
// It shows dark tubes only until the font is in and the launch screen has faded, then a fresh lit copy goes in.
const fakeApp = () => {
  window.nativeCalls = [];
  // Whether the launch sign was ever put in, even for a moment (a retrying "count is 0" would miss one that came and went).
  window.bootSeen = false;
  new MutationObserver(() => { if (document.querySelector('.boot-sign')) window.bootSeen = true; })
    .observe(document, { childList: true, subtree: true });
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios',
    nativePromise: (plugin, method) => {
      window.nativeCalls.push({ call: `${plugin}.${method}`, at: performance.now(), font: document.fonts.check('74px Pacifico'),
        lit: Boolean(document.querySelector('.boot-sign .logo:not(.boot-dark)')) });
      return Promise.resolve({});
    } };
};
const calls = (page) => page.evaluate(() => window.nativeCalls.map((entry) => entry.call));

test('in the iPhone app, the launch plays the sign once, full screen, then shows the app', async ({ browser }) => {
  const page = await iphone(browser);
  await page.addInitScript(fakeApp);
  await page.goto(address);
  const boot = page.locator('.boot-sign');
  const lit = boot.locator('.logo:not(.boot-dark)');
  await expect(lit).toHaveCount(1);
  // The launch screen was hidden with the font in and before anything lit, and the lit copy came in after its fade.
  const hide = (await page.evaluate(() => window.nativeCalls)).find((entry) => entry.call === 'SplashScreen.hide');
  expect(hide).toMatchObject({ font: true, lit: false });
  expect(await page.evaluate(() => performance.now())).toBeGreaterThan(hide.at + 150);
  // Its animations start from their first frame: the mug's strike is still running or just done, the rays still dark.
  expect(await lit.locator('.logo-rays').evaluate((node) => Number(getComputedStyle(node).opacity))).toBeLessThan(0.5);
  // Centred and 38% of the longer side wide: where the launch screen draws the dark tubes.
  const box = await lit.boundingBox();
  expect(Math.abs(box.width - 0.38 * height)).toBeLessThan(2);
  expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - height / 2)).toBeLessThan(2);
  await expect(boot).toHaveCount(0, { timeout: 5000 });
  await expect(page.locator('.topbar .brand')).toBeVisible();
  // The header's sign is lit and still, not playing a second time.
  expect(await page.locator('.topbar .logo').evaluate((node) => node.classList.contains('logo-still') && node.getAnimations({ subtree: true }).length)).toBe(0);
  // Reloading within the same launch goes straight to the app.
  await page.reload();
  await page.waitForTimeout(400);
  await expect(page.locator('.boot-sign')).toHaveCount(0);
  expect(await calls(page)).toContain('SplashScreen.hide');
});

test('in the iPhone app, a page that arrives after the launch screen has gone, or without its font, skips the sign', async ({ browser }) => {
  // Slow: the app's code arrives 3.5 s in (a server waking up), after the launch screen would have hidden itself.
  const slow = await iphone(browser);
  await slow.addInitScript(fakeApp);
  await slow.route('**/app.js', async (route) => { await new Promise((resolve) => setTimeout(resolve, 3500)); await route.continue(); });
  await slow.goto(address);
  await expect(slow.locator('.topbar .brand')).toBeVisible();
  await expect.poll(() => calls(slow)).toContain('SplashScreen.hide');
  await slow.waitForTimeout(300);
  expect(await slow.evaluate(() => window.bootSeen)).toBe(false);

  // No font: rather than letters popping in mid-animation, no sign at all.
  const noFont = await iphone(browser);
  await noFont.addInitScript(fakeApp);
  await noFont.route('**/pacifico-*.woff2', (route) => route.abort());
  await noFont.goto(address);
  await expect.poll(() => calls(noFont), { timeout: 4000 }).toContain('SplashScreen.hide');
  await expect(noFont.locator('.boot-sign .logo:not(.boot-dark)')).toHaveCount(0);
  await expect(noFont.locator('.boot-sign')).toHaveCount(0, { timeout: 2000 });
  expect(await noFont.evaluate(() => window.bootSeen)).toBe(true); // the dark tubes stood in for the launch screen meanwhile
});
