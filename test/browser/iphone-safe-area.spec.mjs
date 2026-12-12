import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';
import { venues } from '../../src/domain.mjs';
import { hashPassword } from '../../src/accounts.mjs';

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
  // The keyboard's "Skip to workspace" link is fully off screen until it has focus (it used to peek out under the clock),
  // and with focus it sits below the status bar.
  const skip = page.locator('.skip-link');
  expect((await skip.boundingBox()).y + (await skip.boundingBox()).height).toBeLessThanOrEqual(0);
  await skip.focus();
  await expect.poll(async () => (await skip.boundingBox()).y).toBeGreaterThanOrEqual(top);
  await skip.blur();

  // Scrolled: the sticky bar still keeps its content below the status bar.
  await page.evaluate(() => window.scrollTo(0, 600));
  expect(under(await pinned(page))).toEqual([]);

  // The bartender's lane bar stays above the home indicator, and its confirm sheet too.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Bar lanes' })).toBeVisible();
  expect(under(await pinned(page))).toEqual([]);
  await page.getByRole('button', { name: /Claim$/ }).first().click();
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
        lit: Boolean(document.querySelector('.boot-sign .boot-art.lighting')) });
      return Promise.resolve({});
    } };
};
const calls = (page) => page.evaluate(() => window.nativeCalls.map((entry) => entry.call));

test('in the iPhone app, the launch plays the sign once, full screen, then shows the app', async ({ browser }) => {
  const page = await iphone(browser);
  await page.addInitScript(fakeApp);
  await page.goto(address);
  const boot = page.locator('.boot-sign');
  const lit = boot.locator('.boot-art.lighting');
  await expect(lit).toHaveCount(1);
  // The launch screen was hidden with the font in and before anything lit, and the lit copy came in after its fade.
  const hide = (await page.evaluate(() => window.nativeCalls)).find((entry) => entry.call === 'SplashScreen.hide');
  expect(hide).toMatchObject({ font: true, lit: false });
  expect(await page.evaluate(() => performance.now())).toBeGreaterThan(hide.at + 150);
  // Its animations start from their first frame: the mug's strike is still running or just done, the rays still dark.
  expect(await lit.locator('.boot-rays').evaluate((node) => Number(getComputedStyle(node).opacity))).toBeLessThan(0.5);
  // Baked (2026-12-12): pictures the GPU fades and moves, no SVG and so no glow filter redrawn while it plays.
  expect(await boot.locator('svg').count()).toBe(0);
  expect(await lit.locator('.boot-part').count()).toBe(13);
  // Centred and 38% of the longer side wide: where the launch screen draws the dark tubes.
  const box = await lit.boundingBox();
  expect(Math.abs(box.width - 0.38 * height)).toBeLessThan(2);
  expect(Math.abs(box.x + box.width / 2 - width / 2)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height / 2 - height / 2)).toBeLessThan(2);
  // Changed 2026-12-12: the sign now finishes (rays settle at 4.68 s) and flies to the header (0.9 s), so it is up ~6.3 s, not 3.
  await expect(boot).toHaveCount(0, { timeout: 8000 });
  await expect(page.locator('.topbar .brand')).toBeVisible();
  // The header's sign is lit and still, not playing a second time.
  expect(await page.locator('.topbar .logo').evaluate((node) => node.classList.contains('logo-still') && node.getAnimations({ subtree: true }).length)).toBe(0);
  // Reloading within the same launch goes straight to the app.
  await page.reload();
  await page.waitForTimeout(400);
  await expect(page.locator('.boot-sign')).toHaveCount(0);
  expect(await calls(page)).toContain('SplashScreen.hide');
});

// Changed 2026-12-12 (user: "takes place halfway up my screen then glitches… should complete the logo then move to its spot in
// the top left corner"): the sign used to fade out at 3 s while its rays were still blinking (they run to 4.68 s), and the
// header's sign showed up in the corner at the same time. Now it finishes, then flies into the header's sign.
test('in the iPhone app, the launch sign finishes lighting, then glides into the header sign’s spot in the top left', async ({ browser }) => {
  const page = await iphone(browser);
  await page.addInitScript(fakeApp);
  // Record every frame: where the lit sign is, whether its rays are lit, whether the header's sign shows, the backdrop.
  await page.addInitScript(() => {
    window.bootFrames = [];
    const frame = () => {
      const sign = document.querySelector('.boot-sign .boot-art.lighting');
      const header = document.querySelector('.topbar .logo');
      if (sign) {
        const box = sign.getBoundingClientRect();
        const rays = sign.querySelector('.boot-rays');
        window.bootFrames.push({ at: performance.now(), x: box.x, y: box.y, width: box.width,
          rays: Number(getComputedStyle(rays).opacity), running: sign.getAnimations({ subtree: true }).filter((one) => one.playState === 'running' && one.animationName).length,
          header: header ? Number(getComputedStyle(header).opacity) : -1, opacity: Number(getComputedStyle(sign).opacity),
          backdrop: Number(getComputedStyle(document.querySelector('.boot-backdrop')).opacity) });
      }
      if (!window.bootDone) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    new MutationObserver(() => { if (window.bootSeen && !document.querySelector('.boot-sign')) window.bootDone = true; })
      .observe(document, { childList: true, subtree: true });
  });
  // The page's own reports (the visit record goes out 15 s after opening).
  const reports = [];
  await page.route('**/api/client-errors', async (route) => {
    reports.push(...(JSON.parse(route.request().postData() ?? '{}').errors ?? []));
    await route.fulfill({ status: 202, contentType: 'application/json', body: '{"data":{"received":1}}' });
  });
  await page.goto(address);
  await expect(page.locator('.boot-sign .boot-art.lighting')).toHaveCount(1);
  await expect(page.locator('.boot-sign')).toHaveCount(0, { timeout: 8000 });
  const frames = await page.evaluate(() => window.bootFrames);
  const target = await page.locator('.topbar .logo').boundingBox();
  const [first] = frames;
  const moving = frames.findIndex((frame) => Math.abs(frame.x - first.x) > 0.5 || Math.abs(frame.width - first.width) > 0.5);
  expect(moving).toBeGreaterThan(0);
  // It really lit up in front of the guest: the rays started dark and the strikes were running.
  expect(first.rays).toBeLessThan(0.5);
  expect(frames.some((frame) => frame.running > 0)).toBe(true);
  // It doesn't move until the whole sign has lit: rays on, no lighting animation still running.
  expect(frames[moving]).toMatchObject({ rays: 1, running: 0 });
  expect(frames[moving].at - first.at).toBeGreaterThan(4500);
  // One sign at a time: the header's sign stays unseen while the launch sign lights and flies. Once it is in place the two
  // cross-fade in the same spot over 0.15 s (changed 2026-12-12: a one-frame swap could show as a flicker on the phone), and the header's
  // sign is fully shown once it has landed, lit in every part and not animating (a fresh copy, never stopped part way).
  const flightStart = frames[moving - 1].at;
  expect(frames.filter((frame) => frame.at < flightStart + 850).every((frame) => frame.header === 0 && frame.opacity === 1)).toBe(true);
  expect(frames.some((frame) => frame.header > 0.1 && frame.header < 0.9)).toBe(true);
  await expect(page.locator('.topbar .logo')).toHaveCSS('opacity', '1');
  expect(await page.locator('.topbar .logo').evaluate((node) => [...node.querySelectorAll('.logo-mug, .logo-arc, .logo-rays, .logo-word tspan')]
    .filter((part) => Number(getComputedStyle(part)[part.tagName === 'tspan' ? 'fillOpacity' : 'opacity']) < 0.99).length + node.getAnimations({ subtree: true }).length)).toBe(0);
  // A glide, not a jump: it takes at least half a second, every frame moves it toward the corner (never back),
  // and no single frame covers more than a quarter of the way.
  const flight = frames.slice(moving - 1);
  expect(flight.at(-1).at - flight[0].at).toBeGreaterThan(500);
  const distance = Math.hypot(first.x - target.x, first.y - target.y);
  for (let index = 1; index < flight.length; index += 1) {
    const step = Math.hypot(flight[index].x - flight[index - 1].x, flight[index].y - flight[index - 1].y);
    expect(step).toBeLessThan(distance / 4);
    expect(flight[index].width).toBeLessThanOrEqual(flight[index - 1].width + 0.01);
  }
  // It lands exactly on the header's sign, and the dark backdrop has faded by then.
  const last = flight.at(-1);
  expect(Math.abs(last.x - target.x)).toBeLessThan(1.5);
  expect(Math.abs(last.y - target.y)).toBeLessThan(1.5);
  expect(Math.abs(last.width - target.width)).toBeLessThan(1.5);
  expect(last.backdrop).toBeLessThan(0.1);
  // The visit record says how the launch went on this phone: frame timing by phase and any dim part.
  await expect.poll(() => reports.find((entry) => entry.kind === 'visit')?.message ?? '', { timeout: 20_000 }).toContain('launch sign played');
  const note = reports.find((entry) => entry.kind === 'visit').message.replace(/^opened; checks ok; /, '');
  expect(note).toMatch(/^launch sign played .*, landed at [\d.]+ s, 0\.\d px off \(header moved 0\.0 px in flight\); lighting \d+ frames, slowest \d+ ms, \d+ over 50 ms; flight \d+ frames, slowest \d+ ms, \d+ over 50 ms; dim parts: launch sign 0, header 0$/);
});

// WebKit lane, 2026-12-12: one run landed 13.2 px off the header's sign, the next 0 px. The flight aimed where the header's
// sign was at take-off; when the header shifted during the flight (the page still settling, as on a phone loading over the
// network), it landed beside it and the cross-fade jumped the gap. Now it follows the header's sign to the end.
test('in the iPhone app, the launch sign lands on the header sign even when the header moves during the flight', async ({ browser }) => {
  const page = await iphone(browser);
  await page.addInitScript(fakeApp);
  await page.addInitScript(() => {
    window.landingFrames = [];
    const frame = () => {
      const art = document.querySelector('.boot-sign.flying .boot-art');
      const header = document.querySelector('.topbar .logo');
      if (art && header) {
        const a = art.getBoundingClientRect(), h = header.getBoundingClientRect();
        window.landingFrames.push({ at: performance.now(), dx: a.x - h.x, dy: a.y - h.y, dw: a.width - h.width, headerY: h.y, shown: Number(getComputedStyle(header).opacity) });
      }
      if (performance.now() < 12_000) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const reports = [];
  await page.route('**/api/client-errors', async (route) => {
    reports.push(...(JSON.parse(route.request().postData() ?? '{}').errors ?? []));
    await route.fulfill({ status: 202, contentType: 'application/json', body: '{"data":{"received":1}}' });
  });
  await page.goto(address);
  await expect(page.locator('.boot-sign.flying')).toHaveCount(1, { timeout: 9000 });
  await page.waitForTimeout(250);
  // The header grows 16 px taller mid-flight, pushing its sign down.
  await page.addStyleTag({ content: '.topbar { padding-top: calc(var(--safe-top) + 16px) !important; }' });
  await expect(page.locator('.boot-sign')).toHaveCount(0, { timeout: 3000 });
  const frames = await page.evaluate(() => window.landingFrames);
  expect(frames.at(-1).headerY - frames[0].headerY).toBeGreaterThan(10); // the header did move during the flight
  // In the last frame of the flight, and through the whole cross-fade, the two signs are on top of each other.
  const last = frames.at(-1);
  expect(Math.max(Math.abs(last.dx), Math.abs(last.dy), Math.abs(last.dw))).toBeLessThan(1.5);
  expect(frames.filter((entry) => entry.shown > 0.05).length).toBeGreaterThan(2);
  for (const frame of frames.filter((entry) => entry.shown > 0.05)) expect(Math.max(Math.abs(frame.dx), Math.abs(frame.dy), Math.abs(frame.dw))).toBeLessThan(1.5);
  // The record says it: how far off it landed, and how far the header moved during the flight.
  await expect.poll(() => reports.find((entry) => entry.kind === 'visit')?.message ?? '', { timeout: 20_000 }).toContain('launch sign played');
  expect(reports.find((entry) => entry.kind === 'visit').message).toMatch(/, 0\.\d px off \(header moved 1\d\.\d px in flight\); lighting/);
});

// User screenshot, 2026-12-12: signed out, the sign-in screen put the cursor in its email field on its own, so the keyboard
// and the saved-password bar came up during the launch; iOS slid the page up to show the field and dragged the launch sign up
// under the clock. On a phone, no screen focuses a field by itself (a tap brings the keyboard), and nothing takes focus while
// the launch sign is up. A desktop browser still gets the cursor in the field.
test('in the iPhone app, the sign-in screen keeps the keyboard down during the launch; a desktop browser still focuses the field', async ({ browser }) => {
  const hostedDirectory = await mkdtemp(join(tmpdir(), 'rounds-browser-safe-hosted-'));
  const hosted = await createApplication({ dataDir: hostedDirectory, workerInterval: 1000, owner: { username: 'owner-test', passwordHash: await hashPassword('correct horse 42') } });
  const hostedAddress = await hosted.listen(0);
  try {
    const page = await iphone(browser);
    await page.addInitScript(fakeApp);
    await page.addInitScript(() => {
      window.fieldFocus = [];
      document.addEventListener('focusin', (event) => { if (event.target.matches('input, textarea, select')) window.fieldFocus.push(event.target.id); }, true);
      // Where the launch sign is on every frame: it must stay clear of the status bar's band.
      window.bootTops = [];
      const frame = () => {
        const sign = document.querySelector('.boot-sign .boot-art.lighting');
        if (sign) window.bootTops.push(sign.getBoundingClientRect().top);
        if (performance.now() < 9000) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await page.goto(`${hostedAddress}/?venue=oconnors`);
    await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
    await expect(page.locator('.boot-sign .boot-art.lighting')).toHaveCount(1);
    await expect(page.locator('.boot-sign')).toHaveCount(0, { timeout: 8000 });
    expect(await page.evaluate(() => window.fieldFocus)).toEqual([]);
    expect(await page.evaluate(() => document.activeElement?.matches('input, textarea, select') ?? false)).toBe(false);
    const tops = await page.evaluate(() => window.bootTops);
    const header = await page.locator('.topbar .logo').boundingBox();
    expect(Math.min(...tops)).toBeGreaterThanOrEqual(header.y - 1);
    // A tap on the field still brings the keyboard, as usual.
    await page.locator('#sign-in-username, #sign-in-password').first().tap();
    await expect(page.locator('#sign-in-username, #sign-in-password').first()).toBeFocused();

    const desktop = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await desktop.goto(`${hostedAddress}/?venue=oconnors`);
    await expect(desktop.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
    await expect(desktop.locator('#sign-in-username')).toBeFocused();
  } finally {
    await hosted.close();
    await rm(hostedDirectory, { recursive: true, force: true });
  }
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
  await expect(noFont.locator('.boot-sign .boot-art.lighting')).toHaveCount(0);
  await expect(noFont.locator('.boot-sign')).toHaveCount(0, { timeout: 2000 });
  expect(await noFont.evaluate(() => window.bootSeen)).toBe(true); // the dark tubes stood in for the launch screen meanwhile

  // No baked picture in time (a slow first download): no sign rather than one that pops in late.
  const noPicture = await iphone(browser);
  await noPicture.addInitScript(fakeApp);
  await noPicture.route('**/boot/sign-*.webp', (route) => route.abort());
  await noPicture.goto(address);
  await expect.poll(() => calls(noPicture), { timeout: 4000 }).toContain('SplashScreen.hide');
  await expect(noPicture.locator('.boot-sign .boot-art.lighting')).toHaveCount(0);
  await expect(noPicture.locator('.boot-sign')).toHaveCount(0, { timeout: 2000 });
  await expect(noPicture.locator('.topbar .logo')).toHaveCSS('opacity', '1');
});
