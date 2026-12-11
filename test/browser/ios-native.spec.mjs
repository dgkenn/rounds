import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { createApplication } from '../../src/server.mjs';

// The iPhone app's native extras (docs/superpowers/specs/2026-12-10-iphone-native-features-design.md), with Capacitor's
// bridge faked: cues (haptics and tones), notifications, brightness and keep-awake, links, the rating prompt and the
// native QR reader. The server gets a stand-in for Apple's push service.
const guestToken = 'aa'.repeat(32);
const barToken = 'bb'.repeat(32);
let app, address, directory, apns;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-native-'));
  apns = { sent: [], async send(device, payload) { this.sent.push({ device, kind: payload.kind, title: payload.aps.alert.title }); return { status: 200, reason: '' }; }, close() {} };
  app = await createApplication({ dataDir: directory, workerInterval: 1000, apns });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

// The bridge: logs every native call (kept across reloads), answers like the real plugins, and lets the test fire events.
async function inApp(page, setup) {
  await page.addInitScript((config) => {
    const log = () => JSON.parse(sessionStorage.getItem('nativeCalls') ?? '[]');
    Object.defineProperty(window, 'nativeCalls', { get: log });
    if (config.storage) for (const [key, value] of Object.entries(config.storage)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
    window.__tones = 0;
    const original = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function oscillator(...args) { window.__tones += 1; return original.apply(this, args); };
    const listeners = {};
    window.__fire = (name, data) => (listeners[name] ?? []).forEach((callback) => callback(data));
    let permission = config.permission ?? 'prompt';
    window.Capacitor = {
      isNativePlatform: () => true,
      addListener: (plugin, event, callback) => { (listeners[`${plugin}.${event}`] ??= []).push(callback); return { remove() {} }; },
      nativePromise: async (plugin, method, options) => {
        sessionStorage.setItem('nativeCalls', JSON.stringify([...log(), { plugin, method, options }]));
        if (plugin === 'PushNotifications' && method === 'checkPermissions') return { receive: permission };
        if (plugin === 'PushNotifications' && method === 'requestPermissions') { permission = 'granted'; return { receive: permission }; }
        if (plugin === 'PushNotifications' && method === 'register') { setTimeout(() => window.__fire('PushNotifications.registration', { value: config.token }), 0); return {}; }
        if (plugin === 'App' && method === 'getLaunchUrl') return config.launchUrl ? { url: config.launchUrl } : {};
        if (plugin === 'RoundsDevice' && method === 'detectQR') {
          if (config.qr === 'missing') throw Object.assign(new Error('"RoundsDevice" plugin is not implemented on ios'), { code: 'UNIMPLEMENTED' });
          return options.image?.startsWith('/9j/') ? { value: config.qr } : {};
        }
        return {};
      },
    };
  }, setup);
  return page;
}
const calls = (page, plugin, method) => page.evaluate(([p, m]) => window.nativeCalls.filter((call) => call.plugin === p && (!m || call.method === m)), [plugin, method]);
const lastOption = async (page, method, key) => (await calls(page, 'RoundsDevice', method)).at(-1)?.options?.[key];

test('guest and bartender in the app: buzzes, tones, notifications, a bright pickup screen and the rating prompt', async ({ browser }) => {
  // Two phones: separate contexts, so each keeps its own settings.
  const phone = () => browser.newContext({ viewport: { width: 390, height: 844 } }).then((context) => context.newPage());
  const errors = [];
  // The bartender has tones off on this phone: haptics only.
  const bar = await inApp(await phone(), { token: barToken, storage: { 'rounds:sounds': 'off' } });
  bar.on('pageerror', (error) => errors.push(error.message));
  await bar.goto(address);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  // Staff are asked for notifications when their board opens; the phone is bound to this bartender.
  await expect.poll(async () => (await calls(bar, 'PushNotifications', 'requestPermissions')).length).toBe(1);
  await expect.poll(async () => (await calls(bar, 'RoundsDevice', 'keepAwake')).length).toBeGreaterThan(0);
  expect(await lastOption(bar, 'keepAwake', 'on')).toBe(true);

  // The guest has had two rounds handed over before; this third one triggers the rating prompt.
  const guest = await inApp(await phone(), { token: guestToken, storage: { 'rounds:handoffs': '2' } });
  guest.on('pageerror', (error) => errors.push(error.message));
  await guest.goto(address);
  await guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await guest.getByRole('button', { name: 'Check out your round' }).click();
  await guest.getByLabel('First name', { exact: true }).fill('Sam');
  await guest.getByLabel('Last name', { exact: true }).fill('Okafor');
  // Not asked for notifications before checkout.
  expect(await calls(guest, 'PushNotifications', 'requestPermissions')).toHaveLength(0);
  await guest.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(guest.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
  await expect.poll(async () => (await calls(guest, 'PushNotifications', 'register')).length).toBe(1);
  // The QR on screen: full brightness and no sleep.
  await expect.poll(() => lastOption(guest, 'brightness', 'on')).toBe(true);

  // The bartender's board hears the new order (a medium tap; tones are off on this phone), and so does their notification.
  await expect.poll(async () => (await calls(bar, 'Haptics', 'impact')).some((call) => call.options.style === 'MEDIUM'), { timeout: 10000 }).toBe(true);
  await expect.poll(() => apns.sent.filter((entry) => entry.device === barToken).map((entry) => entry.kind)).toEqual(['new-order']);

  await bar.getByRole('button', { name: /^Review order / }).click();
  await bar.getByRole('dialog').getByRole('checkbox').check();
  const success = async () => (await calls(guest, 'Haptics', 'notification')).filter((call) => call.options.type === 'SUCCESS').length;
  const impacts = async (style) => (await calls(guest, 'Haptics', 'impact')).filter((call) => call.options.style === style).length;
  const before = { success: await success(), medium: await impacts('MEDIUM'), heavy: await impacts('HEAVY') };
  await bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
  await expect.poll(async () => (await calls(bar, 'Haptics', 'notification')).some((call) => call.options.type === 'SUCCESS')).toBe(true);
  expect(await bar.evaluate(() => window.__tones)).toBe(0);

  // The guest's phone: success buzz and a chime, the colour screen stays bright, and the notification went out.
  await expect(guest.getByRole('region', { name: 'Show this screen to collect your drinks' })).toBeVisible({ timeout: 10000 });
  // Rule change (user, 2026-12-11): "being made" is a quick double tap, not the success buzz "ready" uses.
  await expect.poll(() => impacts('MEDIUM')).toBe(before.medium + 2);
  expect(await success()).toBe(before.success);
  expect(await guest.evaluate(() => window.__tones)).toBeGreaterThan(0);
  expect(await lastOption(guest, 'brightness', 'on')).toBe(true);
  // The app turns the brightness up itself, so the browser hint is hidden.
  await expect(guest.getByText('Turn your screen brightness up.')).toBeHidden();
  await expect.poll(() => apns.sent.filter((entry) => entry.device === guestToken).map((entry) => entry.kind)).toEqual(['claimed']);

  // By drink is the default view; these checks read one round's ticket.
  await bar.getByRole('button', { name: 'By customer', exact: true }).click();
  await bar.getByRole('button', { name: /^Mark prepared / }).first().click();
  await expect.poll(async () => (await calls(bar, 'Haptics', 'selectionChanged')).length).toBeGreaterThan(0);
  await expect(guest.getByText(/Your drinks are ready\. Show /)).toBeVisible({ timeout: 10000 });
  // Ready: the success buzz, then two heavy thumps.
  await expect.poll(success).toBe(before.success + 1);
  await expect.poll(() => impacts('HEAVY')).toBe(before.heavy + 2);
  await expect.poll(() => apns.sent.filter((entry) => entry.device === guestToken).map((entry) => entry.kind)).toEqual(['claimed', 'ready']);

  await bar.getByRole('button', { name: 'Hand off', exact: true }).click();
  await bar.getByRole('dialog').getByRole('checkbox').check();
  await bar.getByRole('button', { name: 'Mark handed off', exact: true }).click();
  await expect.poll(async () => (await calls(guest, 'Haptics', 'impact')).some((call) => call.options.style === 'LIGHT'), { timeout: 10000 }).toBe(true);
  await expect.poll(async () => (await calls(guest, 'RoundsDevice', 'requestReview')).length, { timeout: 8000 }).toBe(1);
  // Off the pickup screen: brightness back to the guest's own level.
  await expect.poll(() => lastOption(guest, 'brightness', 'on')).toBe(false);
  expect(errors).toEqual([]);
});

test('notification taps and universal links only ever open pages of this site', async ({ browser }) => {
  const page = await inApp(await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(), { token: guestToken, permission: 'granted' });
  await page.goto(address);
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
  // Already allowed: the phone is bound without asking again.
  await expect.poll(async () => (await calls(page, 'PushNotifications', 'register')).length).toBe(1);
  expect(await calls(page, 'PushNotifications', 'requestPermissions')).toHaveLength(0);
  await page.evaluate(() => window.__fire('PushNotifications.pushNotificationActionPerformed', { notification: { data: { url: 'https://evil.example/steal' } } }));
  await page.evaluate(() => window.__fire('App.appUrlOpen', { url: '//evil.example/x' }));
  // Same origin, but a path that a bare path-only navigation would read as another host.
  await page.evaluate(() => window.__fire('App.appUrlOpen', { url: `${location.origin}//evil.example/x` }));
  await page.evaluate(() => window.__fire('App.appUrlOpen', { url: `${location.origin}/\\evil.example/x` }));
  await page.waitForTimeout(300);
  expect(new URL(page.url()).origin).toBe(address);
  await page.evaluate(() => window.__fire('PushNotifications.pushNotificationActionPerformed', { notification: { data: { url: '/#orders' } } }));
  await expect(page.getByRole('heading', { name: 'My orders' })).toBeVisible();
  await expect(page.getByText('No orders yet')).toBeVisible();
  // A universal link (the bar's QR) arrives as an https link to this host and opens that page.
  await page.evaluate((url) => window.__fire('App.appUrlOpen', { url: `${url}/?venue=oconnors#tab` }), address);
  await expect(page).toHaveURL(`${address}/`);
  // Opening the app clears the icon's badge.
  expect((await calls(page, 'RoundsDevice', 'clearBadge')).length).toBeGreaterThan(0);
});

// One frame of a QR on a grey background, as in camera-scan.spec.mjs.
async function qrVideo(text, path) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'Q' });
  const [width, height, scale] = [640, 480, 7];
  const side = (modules.size + 8) * scale;
  const [left, top] = [Math.floor((width - side) / 2), Math.floor((height - side) / 2)];
  const y = Buffer.alloc(width * height, 90);
  for (let row = 0; row < side; row += 1) {
    for (let col = 0; col < side; col += 1) {
      const [mr, mc] = [Math.floor(row / scale) - 4, Math.floor(col / scale) - 4];
      y[(top + row) * width + left + col] = mr >= 0 && mc >= 0 && mr < modules.size && mc < modules.size && modules.get(mr, mc) ? 40 : 225;
    }
  }
  const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
  await writeFile(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420jpeg\nFRAME\n`), y, chroma, chroma]));
}

async function guestOrder() {
  const post = (path, body, token) => fetch(`${address}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { 'X-Rounds-Session': token }) }, body: JSON.stringify(body) }).then((r) => r.json());
  const { data: session } = await post('/session', { role: 'customer' });
  const item = (await (await fetch(`${address}/api/menu`)).json()).data.items.find((entry) => entry.available && !entry.requiredModifier);
  return (await post('/orders', { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, lastName: 'Okafor', idempotencyKey: crypto.randomUUID() }, session.token)).data;
}

for (const reader of ['vision', 'older app without the plugin']) {
  test(`the app's scanner reads a pickup QR (${reader})`, async ({ playwright, browserName, launchOptions }) => {
    test.skip(browserName !== 'chromium', 'The fake camera flags are Chromium-only.');
    const order = await guestOrder();
    const link = `${address}/#claim=${order.id}.${order.claimToken}`;
    const video = join(directory, 'qr.y4m');
    await qrVideo(link, video);
    const browser = await playwright.chromium.launch({ ...launchOptions, args: [...(launchOptions.args ?? []),
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
    try {
      const page = await inApp(await (await browser.newContext({ permissions: ['camera'] })).newPage(), { token: barToken, qr: reader === 'vision' ? link : 'missing' });
      await page.addInitScript(() => { delete window.BarcodeDetector; });
      await page.goto(address);
      await page.getByRole('button', { name: 'Bartender', exact: true }).click();
      await page.getByRole('button', { name: 'Scan pickup QR' }).click();
      await expect(page.getByRole('heading', { name: 'Check eligibility & claim' })).toBeVisible({ timeout: 15000 });
      await expect(page.getByText('QR matched this order.', { exact: false })).toBeVisible();
      expect((await calls(page, 'RoundsDevice', 'detectQR')).length).toBeGreaterThan(0);
      // Vision read it, so the bundled decoder was never loaded; an older app falls back to it.
      expect(await page.evaluate(() => typeof window.jsQR)).toBe(reader === 'vision' ? 'undefined' : 'function');
      expect((await calls(page, 'Haptics', 'impact')).some((call) => call.options.style === 'HEAVY')).toBe(true);
    } finally { await browser.close(); }
  });
}
