// App Store screenshots for the 6.9" iPhone (portrait, 1320 x 2868: 440 x 956 CSS px at 3x), taken from a local
// simulation server with the app bridge faked, so each page looks as it does inside the iPhone app.
//   PW_CHROMIUM=/opt/pw-browsers/chromium node ios-app/scripts/store-shots.mjs [output folder]
// Default output: ios-app/store/screenshots/iphone-6.9 (uploaded by `node scripts/asc.mjs listing`).
// The local server is a labelled simulation, so these pictures show the "Simulation" pill and the demo payment
// option. Retake them from a live test bar before the App Store submission (docs/APP_STORE_LISTING.md).
import { chromium } from 'playwright';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const out = resolve(process.argv[2] ?? join(root, 'ios-app/store/screenshots/iphone-6.9'));
await mkdir(out, { recursive: true });
const { createApplication } = await import(join(root, 'src/server.mjs'));
const dataDir = await mkdtemp(join(tmpdir(), 'rounds-store-'));
const app = await createApplication({ dataDir, workerInterval: 500 });
const address = await app.listen(0);
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});

async function phone() {
  const context = await browser.newContext({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('rounds:sounds', 'off');
    window.Capacitor = { isNativePlatform: () => true, addListener: () => ({ remove() {} }), nativePromise: async () => ({}) };
  });
  await page.goto(address);
  // The app's launch sign plays first; the screenshots start once it has landed in the header.
  await page.waitForFunction(() => !document.querySelector('.boot-sign'), null, { timeout: 15000 });
  return page;
}

async function shot(page, name) {
  await page.waitForTimeout(1200);
  // A passing notice ("Authorization confirmed") would cover part of the screen; it is gone a few seconds later anyway.
  await page.locator('#toast').evaluate((toast) => { toast.style.visibility = 'hidden'; });
  // Opaque PNG: the App Store refuses screenshots with an alpha channel.
  await page.screenshot({ path: join(out, `${name}.png`), omitBackground: false, animations: 'disabled', caret: 'hide' });
  await page.locator('#toast').evaluate((toast) => { toast.style.visibility = ''; });
  console.log(`${name}.png`);
}

try {
  const guest = await phone();
  const add = guest.getByRole('button', { name: /^Add (?!.*to the tab)/ });
  await add.first().waitFor();
  await shot(guest, '1-menu');

  await add.nth(0).click();
  await add.nth(3).click();
  await guest.getByRole('button', { name: 'Check out your round' }).click();
  await guest.getByLabel('First name', { exact: true }).fill('Maya');
  await guest.getByLabel('Last name', { exact: true }).fill('Okafor');
  const place = guest.getByRole('button', { name: /^Place demo order · / });
  await place.waitFor();
  await guest.getByRole('heading', { name: /Tip/ }).first().scrollIntoViewIfNeeded().catch(() => {});
  await shot(guest, '2-checkout');

  await place.click();
  await guest.getByRole('img', { name: 'Pickup QR for the bartender' }).waitFor();
  await guest.evaluate(() => window.scrollTo(0, 0));
  await shot(guest, '3-pickup');

  const bar = await phone();
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  const claim = bar.getByRole('button', { name: /Claim$/ }).first();
  await claim.waitFor();
  await shot(bar, '4-bartender');

  await claim.click();
  const capture = bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true });
  if (await capture.isVisible().catch(() => false)) {
    await bar.getByRole('dialog').getByRole('checkbox').check().catch(() => {});
    await capture.click();
  }
  await guest.getByRole('region', { name: 'Show this screen to collect your drinks' }).waitFor({ timeout: 20000 });
  await shot(guest, '5-handoff');
} finally {
  await browser.close();
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
}
