import { test, expect } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import QRCode from 'qrcode';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-camera-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

// A one-frame Y4M video of a QR code, as a phone screen held up to the bar tablet's camera would look (grey, not pure black on white).
async function qrVideo(text, path, { invert = false } = {}) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'Q' });
  const [width, height, scale] = [640, 480, 7];
  const side = (modules.size + 8) * scale;
  const [left, top] = [Math.floor((width - side) / 2), Math.floor((height - side) / 2)];
  const [dark, light, room] = invert ? [225, 40, 90] : [40, 225, 90];
  const y = Buffer.alloc(width * height, room);
  for (let row = 0; row < side; row += 1) {
    for (let col = 0; col < side; col += 1) {
      const [mr, mc] = [Math.floor(row / scale) - 4, Math.floor(col / scale) - 4];
      const on = mr >= 0 && mc >= 0 && mr < modules.size && mc < modules.size && modules.get(mr, mc);
      y[(top + row) * width + left + col] = on ? dark : light;
    }
  }
  const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
  await writeFile(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F30:1 Ip A1:1 C420jpeg\nFRAME\n`), y, chroma, chroma]));
}

// A guest order from another phone, placed straight through the API.
async function guestOrder() {
  const post = (path, body, token) => fetch(`${address}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { 'X-Rounds-Session': token }) }, body: JSON.stringify(body) }).then(r => r.json());
  const { data: session } = await post('/session', { role: 'customer' });
  const item = (await (await fetch(`${address}/api/menu`)).json()).data.items.find(entry => entry.available && !entry.requiredModifier);
  return (await post('/orders', { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, lastName: 'Okafor', idempotencyKey: crypto.randomUUID() }, session.token)).data;
}

// ZXing (WebAssembly) reads the frames once it has loaded; jsQR reads until then, and for the whole scan if ZXing can't load.
for (const [invert, zxing] of [[false, true], [true, true], [false, false]]) {
  test(`the in-app camera reads a pickup QR with the bundled decoder${zxing ? '' : ' (jsQR, ZXing blocked)'}, as on an iPhone or iPad${invert ? ' (dark-mode, inverted)' : ''}`, async ({ playwright, browserName, launchOptions }) => {
    test.skip(browserName !== 'chromium', 'The fake camera flags are Chromium-only.');
    const order = await guestOrder();
    const video = join(directory, 'qr.y4m');
    await qrVideo(`${address}/#claim=${order.id}.${order.claimToken}`, video, { invert });
    const browser = await playwright.chromium.launch({ ...launchOptions, args: [...(launchOptions.args ?? []),
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`] });
    try {
      // No service worker: it would fetch /vendor/jsQR.js itself, past the page's routes below.
      const page = await (await browser.newContext({ permissions: ['camera'], serviceWorkers: 'block' })).newPage();
      // No built-in QR reader, as in Safari: the app must use its bundled decoders.
      await page.addInitScript(() => { delete window.BarcodeDetector; });
      // Only one decoder can read, so the test knows which one did: ZXing (jsQR blinded) or jsQR (ZXing's WebAssembly blocked).
      if (zxing) await page.route('**/vendor/jsQR.js', route => route.fulfill({ contentType: 'text/javascript', body: 'window.jsQR = () => null;' }));
      else await page.route('**/vendor/zxing_reader-*.wasm', route => route.abort());
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.goto(address);
      await page.getByRole('button', { name: 'Bartender', exact: true }).click();
      await page.getByRole('button', { name: 'Scan pickup QR' }).click();
      await expect(page.getByRole('heading', { name: 'Check eligibility & claim' })).toBeVisible({ timeout: 15000 });
      await expect(page.getByText('QR matched this order.', { exact: false })).toBeVisible();
      expect(await page.evaluate(() => typeof window.jsQR)).toBe('function');
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });
}

test('when the camera is refused, the scanner drops straight into the code search and says why', async ({ page, context }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); };
  });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: 'Scan pickup QR' }).click();
  await expect(page.locator('#toast')).toContainText('Camera access is off for Rounds');
  await expect(page.getByRole('searchbox', { name: /word, color, number or last name/i })).toBeFocused();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('"Last name" closes the camera and puts the cursor in the code search', async ({ page }) => {
  await page.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: 'Scan pickup QR' }).click();
  await page.getByRole('button', { name: 'Find by last name' }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: /word, color, number or last name/i })).toBeFocused();
});
