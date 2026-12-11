import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
async function start(options = {}) {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-black-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, ...options });
  address = await app.listen(0);
}
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); app = undefined; directory = undefined; });

async function order(page, tip) {
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByRole('button', { name: tip, exact: true }).click();
}

test('a qualifying tip shows the moving Rounds Black pickup screen, still with a scannable QR', async ({ page }) => {
  await start({ black: { minTipBps: 2000 } });
  await page.setViewportSize({ width: 390, height: 844 });
  await order(page, '20%');
  await expect(page.getByRole('region', { name: 'Checkout' })).toContainText('Your pickup screen will show Rounds Black.');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  const hero = page.locator('.pickup-hero');
  await expect(hero.getByText('Rounds Black', { exact: true })).toBeVisible();
  expect(await hero.evaluate(node => getComputedStyle(node, '::before').animationName)).not.toBe('none');
  const qr = page.getByRole('img', { name: 'Pickup QR for the bartender' });
  await expect(qr).toBeVisible();
  expect((await qr.boundingBox()).width).toBeGreaterThanOrEqual(240);
});

test('the Black screen holds still for guests who ask for reduced motion', async ({ page }) => {
  await start({ black: { minTipBps: 2000 } });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await order(page, '20%');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  const hero = page.locator('.pickup-hero');
  await expect(hero.getByText('Rounds Black', { exact: true })).toBeVisible();
  expect(await hero.evaluate(node => getComputedStyle(node, '::before').animationName)).toBe('none');
});

test('a tip under the bar says once that the standard screen will show, and shows it', async ({ page }) => {
  await start({ black: { minTipBps: 2000 } });
  await order(page, '18%');
  await expect(page.getByRole('region', { name: 'Checkout' })).toContainText('Tips of 20% or more show the Rounds Black pickup screen. This order will show the standard one.');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
  await expect(page.getByText('Rounds Black', { exact: true })).toHaveCount(0);
});

test('with Black switched off, nothing mentions it', async ({ page }) => {
  await start();
  await order(page, '20%');
  await expect(page.getByRole('region', { name: 'Checkout' })).not.toContainText('Rounds Black');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
  await expect(page.getByText('Rounds Black', { exact: true })).toHaveCount(0);
});

test('a scan sounds and buzzes for the bartender, and the guest hears and feels the claim', async ({ context }) => {
  await start();
  await context.addInitScript(() => {
    window.__feedback = { vibrate: [], tones: 0 };
    Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value(pattern) { window.__feedback.vibrate.push(pattern); return true; } });
    const begin = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) { window.__feedback.tones += 1; return begin.apply(this, args); };
  });
  const guest = await context.newPage();
  await order(guest, 'No tip');
  await guest.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(guest.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
  const before = await guest.evaluate(() => ({ ...window.__feedback, vibrate: window.__feedback.vibrate.length }));

  const bar = await context.newPage();
  await bar.goto(address);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: 'Scan the guest’s QR', exact: true }).click();
  await expect(bar.getByRole('dialog')).toContainText('QR matched');
  const barFeedback = await bar.evaluate(() => window.__feedback);
  expect(barFeedback.vibrate.length).toBeGreaterThanOrEqual(1);
  expect(barFeedback.tones).toBeGreaterThanOrEqual(1);

  await bar.getByRole('dialog').getByRole('checkbox').check();
  await bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
  await expect(guest.getByText('Bartender A is making your order.', { exact: true })).toBeVisible({ timeout: 10000 });
  const after = await guest.evaluate(() => window.__feedback);
  expect(after.vibrate.length).toBeGreaterThan(before.vibrate);
  expect(after.tones).toBeGreaterThan(before.tones);
});
