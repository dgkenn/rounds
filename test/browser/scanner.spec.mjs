import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { createApplication } from '../../src/server.mjs';

// The full-screen scanner (docs/superpowers/specs/2026-12-11-bartender-app-strategy.md §7): Keep scanning works down the
// rail, a small QR in a wide frame still reads, the number keypad finds a round with no camera, the torch shows where the
// camera has one, and the guest's pickup QR floats on every screen.
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-scanner-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

// A Y4M video: each code is shown for `hold` frames, grey on grey as a phone screen looks to a camera, then the next.
// `lead` empty frames come first: the bar before a guest holds up their phone.
async function qrVideo(path, texts, { width = 640, height = 480, scale = 7, hold = 30, lead = 0 } = {}) {
  const frames = [];
  const empty = Buffer.alloc(width * height, 90);
  const grey = Buffer.alloc((width / 2) * (height / 2), 128);
  for (let index = 0; index < lead; index += 1) frames.push(Buffer.from('FRAME\n'), empty, grey, grey);
  for (const text of texts) {
    const { modules } = QRCode.create(text, { errorCorrectionLevel: 'Q' });
    const side = (modules.size + 8) * scale;
    const [left, top] = [Math.floor((width - side) / 2), Math.floor((height - side) / 2)];
    const y = Buffer.alloc(width * height, 90);
    for (let row = 0; row < side; row += 1) {
      for (let col = 0; col < side; col += 1) {
        const [mr, mc] = [Math.floor(row / scale) - 4, Math.floor(col / scale) - 4];
        const on = mr >= 0 && mc >= 0 && mr < modules.size && mc < modules.size && modules.get(mr, mc);
        y[(top + row) * width + left + col] = on ? 40 : 225;
      }
    }
    const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
    for (let index = 0; index < hold; index += 1) frames.push(Buffer.from('FRAME\n'), y, chroma, chroma);
  }
  await writeFile(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420jpeg\n`), ...frames]));
}

async function guestOrder(lastName = 'Okafor') {
  const post = (path, body, token) => fetch(`${address}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { 'X-Rounds-Session': token }) }, body: JSON.stringify(body) }).then(r => r.json());
  const { data: session } = await post('/session', { role: 'customer' });
  const item = (await (await fetch(`${address}/api/menu`)).json()).data.items.find(entry => entry.available && !entry.requiredModifier);
  return (await post('/orders', { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, lastName, idempotencyKey: crypto.randomUUID() }, session.token)).data;
}
const link = order => `${address}/#claim=${order.id}.${order.claimToken}`;

async function cameraBrowser(playwright, launchOptions, video) {
  return playwright.chromium.launch({ ...launchOptions, args: [...(launchOptions.args ?? []),
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
}

test('the scanner fills the screen and, with Keep scanning on, claims two guests in a row without closing; each read clinks', async ({ playwright, browserName, launchOptions }) => {
  test.skip(browserName !== 'chromium', 'The fake camera flags are Chromium-only.');
  const [first, second] = [await guestOrder('Okafor'), await guestOrder('Lindqvist')];
  const video = join(directory, 'two.y4m');
  // Two seconds of empty bar first, so Keep scanning is on before the first read (ZXing reads the very first frame).
  await qrVideo(video, [link(first), link(second)], { lead: 60 });
  const browser = await cameraBrowser(playwright, launchOptions, video);
  try {
    const page = await (await browser.newContext({ permissions: ['camera'], viewport: { width: 390, height: 844 } })).newPage();
    await page.addInitScript(() => {
      delete window.BarcodeDetector;
      window.__tones = 0;
      const original = AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator = function oscillator(...args) { window.__tones += 1; return original.apply(this, args); };
    });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(address);
    await page.getByRole('button', { name: 'Bartender', exact: true }).click();
    await page.getByRole('button', { name: 'Scan pickup QR' }).click();
    const scanner = page.getByRole('dialog', { name: 'Scan guest QR' });
    await expect(scanner).toBeVisible();
    const box = await scanner.boundingBox();
    expect(box.width).toBe(390);
    expect(box.height).toBe(844);
    for (const name of ['Close scanner', 'Keep scanning', 'Find by number', 'Find by last name']) {
      expect((await scanner.getByRole('button', { name }).boundingBox()).height).toBeGreaterThanOrEqual(56);
    }
    await scanner.getByRole('button', { name: 'Keep scanning' }).click();
    await expect(scanner.getByRole('button', { name: 'Keep scanning' })).toHaveAttribute('aria-pressed', 'true');

    const claimed = new Set();
    for (let round = 0; round < 2; round += 1) {
      const sheet = page.locator('#dialog');
      await expect(sheet.getByRole('heading', { name: 'Check eligibility & claim' })).toBeVisible({ timeout: 15000 });
      await expect(sheet.getByText('QR matched this order.', { exact: false })).toBeVisible();
      // The sheet is over the camera, which stays open underneath.
      await expect(scanner).toBeVisible();
      const name = await sheet.locator('.dialog-order h3, .dialog-order strong').first().textContent();
      await sheet.getByLabel(/I matched the guest/).check();
      await sheet.getByRole('button', { name: 'Claim & capture demo payment' }).click();
      await expect(sheet).toBeHidden();
      claimed.add(name);
    }
    await expect(scanner).toBeVisible();
    const owners = [first, second].map(order => app.service.getOrder({ venueId: order.venueId ?? 'oconnors', id: 'manager-a', role: 'manager' }, order.id).ownerId);
    expect(owners.every(Boolean)).toBe(true);
    // A clink is eight short partials (two touches of four); each read played one.
    expect(await page.evaluate(() => window.__tones)).toBeGreaterThanOrEqual(16);
    await scanner.getByRole('button', { name: 'Close scanner' }).click();
    await expect(scanner).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a small QR held a hand away in a wide frame still reads, through the centre crop', async ({ playwright, browserName, launchOptions }) => {
  test.skip(browserName !== 'chromium', 'The fake camera flags are Chromium-only.');
  const order = await guestOrder();
  const video = join(directory, 'small.y4m');
  // 1920 x 1080 with 2-pixel modules: scaled to 720 px for a whole-frame pass, a module is under a pixel.
  await qrVideo(video, [link(order)], { width: 1920, height: 1080, scale: 2 });
  const browser = await cameraBrowser(playwright, launchOptions, video);
  try {
    const page = await (await browser.newContext({ permissions: ['camera'] })).newPage();
    await page.addInitScript(() => { delete window.BarcodeDetector; });
    await page.goto(address);
    await page.getByRole('button', { name: 'Bartender', exact: true }).click();
    await page.getByRole('button', { name: 'Scan pickup QR' }).click();
    await expect(page.locator('#dialog').getByRole('heading', { name: 'Check eligibility & claim' })).toBeVisible({ timeout: 15000 });
    // Keep scanning is off by default: the camera closed on the read.
    await expect(page.getByRole('dialog', { name: 'Scan guest QR' })).toBeHidden();
  } finally {
    await browser.close();
  }
});

test('123 Number finds a round by the last digits and colour with no camera, and opens its claim', async ({ page }) => {
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); });
  const order = await guestOrder('Okafor');
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: 'Scan pickup QR' }).click();
  const scanner = page.getByRole('dialog', { name: 'Scan guest QR' });
  await scanner.getByRole('button', { name: 'Find by number' }).click();
  await expect(scanner.getByRole('heading', { name: 'Find by number' })).toBeVisible();
  const digits = String(order.number).slice(-2);
  for (const digit of digits) await scanner.getByRole('button', { name: digit, exact: true }).click();
  // A keyboard works too: Backspace and the digit again.
  await page.keyboard.press('Backspace');
  await page.keyboard.press(digits.at(-1));
  await scanner.getByRole('button', { name: order.color.charAt(0) + order.color.slice(1).toLowerCase(), exact: true }).click();
  const match = scanner.getByRole('button', { name: new RegExp(`${order.number}, ${order.word}, `, 'i') });
  await expect(match).toHaveCount(1);
  for (const key of await scanner.locator('.keypad-key').all()) expect((await key.boundingBox()).height).toBeGreaterThanOrEqual(72);
  await match.click();
  await expect(scanner).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Check eligibility & claim' })).toBeVisible();
});

test('the torch button shows where the camera has a light, and switches it; focus is set to continuous', async ({ page }) => {
  await page.addInitScript(() => {
    window.__constraints = [];
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
      canvas.getContext('2d').fillRect(0, 0, 320, 240);
      const stream = canvas.captureStream(10);
      const [track] = stream.getVideoTracks();
      track.getCapabilities = () => ({ torch: true, focusMode: ['manual', 'continuous'] });
      track.applyConstraints = async constraints => { window.__constraints.push(constraints); };
      return stream;
    };
  });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: 'Scan pickup QR' }).click();
  const torch = page.getByRole('dialog', { name: 'Scan guest QR' }).getByRole('button', { name: 'Torch' });
  await expect(torch).toHaveAttribute('aria-pressed', 'false');
  await torch.click();
  await expect(torch).toHaveAttribute('aria-pressed', 'true');
  const constraints = await page.evaluate(() => window.__constraints);
  expect(constraints).toContainEqual({ advanced: [{ focusMode: 'continuous' }] });
  expect(constraints).toContainEqual({ advanced: [{ torch: true }] });
});

test('a guest with a round waiting has the pickup QR one tap away from the menu, with the bar name above it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: /^Add / }).first().click();
  await page.locator('.mobile-bag .btn').click();
  const checkout = page.getByRole('region', { name: 'Checkout' });
  if (await checkout.getByLabel('First name', { exact: true }).inputValue() === '') {
    await checkout.getByLabel('First name', { exact: true }).fill('Sam');
    await checkout.getByLabel('Last name', { exact: true }).fill('Okafor');
  }
  await checkout.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.locator('.pickup-hero')).toBeVisible();
  // My orders already shows the QR; elsewhere it floats.
  await expect(page.getByRole('button', { name: /^Show pickup QR for / })).toHaveCount(0);
  await page.getByRole('button', { name: 'Menu', exact: true }).first().click();
  const float = page.getByRole('button', { name: /^Show pickup QR for / });
  await expect(float).toBeVisible();
  expect((await float.boundingBox()).height).toBeGreaterThanOrEqual(56);
  await float.click();
  const shown = page.locator('#dialog');
  await expect(shown.getByRole('img', { name: 'Enlarged pickup QR for the bartender' })).toBeVisible();
  await expect(shown.locator('.qr-full-bar')).not.toHaveText('');
  const [qr, sheet] = [await shown.getByRole('img', { name: 'Enlarged pickup QR for the bartender' }).boundingBox(), await shown.boundingBox()];
  expect(qr.width).toBeGreaterThanOrEqual(sheet.width - 40);
  expect(errors).toEqual([]);
});
