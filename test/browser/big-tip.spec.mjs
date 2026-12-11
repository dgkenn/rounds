import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
async function start(options = {}) {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-bigtip-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000, ...options });
  address = await app.listen(0);
}
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); app = undefined; directory = undefined; });

const venueId = 'oconnors';
const guestOrder = (id, lastName, tipBps) => app.service.checkout({ venueId, role: 'customer', id },
  { items: [{ itemId: 'm0', quantity: 1 }], tipBps, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });

test('suggested tips start at 18%, and a 25% tip gives the guest marquee lights on the pickup code', async ({ page }) => {
  await start({ bigTip: { minTipBps: 2500 } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  for (const tip of ['18%', '20%', '25%', '30%', 'No tip']) await expect(page.getByRole('button', { name: tip, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '15%', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '20%', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.big-tip-note')).toContainText('Tip 25% or more');
  // The 25%+ buttons and the note wear moving marquee lights too (user, 2026-12-11); 18% and 20% don't.
  const lights = (name) => page.getByRole('button', { name, exact: true }).evaluate(node => getComputedStyle(node, '::before').animationName);
  expect(await lights('25%')).toBe('tip-marquee');
  expect(await lights('30%')).toBe('tip-marquee');
  expect(await lights('20%')).toBe('none');
  expect(await page.locator('.big-tip-note').evaluate(node => getComputedStyle(node, '::before').animationName)).toBe('tip-marquee');
  await page.getByRole('button', { name: '25%', exact: true }).click();
  await expect(page.locator('.big-tip-note')).toContainText('Big tip.');
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await expect(page.getByRole('region', { name: 'Checkout' }).locator('.big-tip-note.is-on')).toContainText('Big tip. Your pickup code gets marquee lights');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  const hero = page.locator('.pickup-hero');
  await expect(hero).toHaveClass(/is-big-tip/);
  await expect(hero.getByText('Big tipper', { exact: true })).toBeVisible();
  expect(await hero.evaluate(node => getComputedStyle(node, '::before').animationName)).toBe('marquee-chase');
  const qr = page.getByRole('img', { name: 'Pickup QR for the bartender' });
  await expect(qr).toBeVisible();
  expect((await qr.boundingBox()).width).toBeGreaterThanOrEqual(240);
});

test('a custom 35% tip counts as a big tip and is charged as entered', async ({ page }) => {
  await start({ bigTip: { minTipBps: 2500 } });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('Other').fill('35');
  await page.getByLabel('Other').blur();
  await expect(page.locator('.big-tip-note')).toContainText('Big tip.');
  await page.getByLabel('First name', { exact: true }).fill('Sam');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.locator('.pickup-hero')).toHaveClass(/is-big-tip/);
  const [order] = app.service.listOrders({ venueId, role: 'bartender', id: 'bartender-a' });
  expect(order.money.tip).toBe(Math.floor((order.money.subtotal * 3500 + 5000) / 10000));
});

test('the bartender sees big tips first, marked, without changing anyone else’s order', async ({ page }) => {
  await start({ bigTip: { minTipBps: 2500 } });
  // The list is first come, first served; the big tip, placed last, still goes to the top.
  await guestOrder('guest-1', 'Early', 2000);
  await guestOrder('guest-2', 'Later', 1800);
  await guestOrder('guest-3', 'Generous', 3000);
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  const rows = page.locator('#waiting-orders .claim-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.locator('.guest-last')).toHaveText(['Generous', 'Early', 'Later']);
  await expect(rows.nth(0).getByText('Big tip', { exact: true })).toBeVisible();
  await expect(rows.nth(1).getByText('Big tip', { exact: true })).toHaveCount(0);
});

test('with big tips switched off, nothing mentions them and the list keeps its order', async ({ page }) => {
  await start();
  // Rule change (2026-12-11, user): bartenders' list ranks big tips by the manager's setting (src/claim-ranking.mjs), so
  // "switched off" now also means the manager set no big-tip head start.
  app.service.updateConfig({ venueId, id: 'manager-a', role: 'manager' }, { tipHeadStart: 0 });
  await guestOrder('guest-3', 'Generous', 3000);
  await guestOrder('guest-1', 'Later', 2000);
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await expect(page.locator('.big-tip-note')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  // Off: plain first come, first served.
  await expect(page.locator('#waiting-orders .claim-row .guest-last')).toHaveText(['Generous', 'Later']);
  await expect(page.getByText('Big tip', { exact: true })).toHaveCount(0);
});

test('with reduced motion the tip lights stay still', async ({ page }) => {
  await start({ bigTip: { minTipBps: 2500 } });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  expect(await page.getByRole('button', { name: '25%', exact: true }).evaluate(node => getComputedStyle(node, '::before').animationName)).toBe('none');
  // The bulbs are still there, only still.
  expect(await page.getByRole('button', { name: '25%', exact: true }).evaluate(node => getComputedStyle(node, '::before').backgroundImage)).toContain('radial-gradient');
});
