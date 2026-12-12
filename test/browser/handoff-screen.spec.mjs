import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-handoff-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

// WCAG relative luminance contrast between two computed CSS colours.
const contrast = (foreground, background) => {
  const luminance = color => {
    const [r, g, b] = color.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};

test('once the bartender takes the order, the guest screen fills with the order colour and a huge, readable number', async ({ context }) => {
  await context.addInitScript(() => {
    window.__wake = [];
    Object.defineProperty(Navigator.prototype, 'wakeLock', { configurable: true, get() {
      return { request: async type => { window.__wake.push(type); return { released: false, release: async () => {}, addEventListener() {} }; } };
    } });
  });
  const guest = await context.newPage();
  await guest.setViewportSize({ width: 390, height: 844 });
  await guest.goto(address);
  await guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await guest.getByRole('button', { name: 'Check out your round' }).click();
  await guest.getByLabel('First name', { exact: true }).fill('Sam');
  await guest.getByLabel('Last name', { exact: true }).fill('Okafor');
  await guest.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(guest.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
  const number = (await guest.locator('.pickup-name').innerText()).trim().split(/\s+/).pop();

  const bar = await context.newPage();
  await bar.goto(address);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: /Claim$/ }).click();
  await bar.getByRole('button', { name: /^ID checked · Charge / }).click();

  const screen = guest.getByRole('region', { name: 'Show this screen to collect your drinks' });
  await expect(screen).toBeVisible({ timeout: 10000 });
  await expect(guest.getByRole('img', { name: 'Pickup QR for the bartender' })).toHaveCount(0);
  const box = await screen.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(844 * 0.7);
  expect(box.width).toBeGreaterThanOrEqual(390 * 0.85);
  const digits = screen.getByText(number, { exact: true });
  expect((await digits.boundingBox()).height).toBeGreaterThanOrEqual(844 * 0.2);
  const [ink, fill] = await digits.evaluate(node => [getComputedStyle(node).color, getComputedStyle(node.closest('section')).backgroundColor]);
  expect(contrast(ink, fill)).toBeGreaterThanOrEqual(7);
  await expect.poll(() => guest.evaluate(() => window.__wake)).toContain('screen');

  // Every order colour keeps the number at 7:1 or better.
  const ratios = await guest.evaluate(() => ['blue', 'green', 'coral', 'lilac', 'white', 'neutral'].map(color => {
    const probe = document.createElement('section');
    probe.className = `pickup-hero is-handoff c-${color}`;
    probe.innerHTML = '<p class="handoff-number">7</p>';
    document.body.append(probe);
    const result = [color, getComputedStyle(probe.firstChild).color, getComputedStyle(probe).backgroundColor];
    probe.remove();
    return result;
  }));
  for (const [color, foreground, background] of ratios) expect(contrast(foreground, background), color).toBeGreaterThanOrEqual(7);

  // A guest who reloads after preparation can still present the QR for the scanned hand-off.
  const bartender = { id: 'bartender-a', venueId: 'oconnors', role: 'bartender' };
  const [order] = app.service.listOrders(bartender);
  await app.service.prepare(bartender, order.id, { itemId: order.items[0].id, version: order.version, prepared: true });
  await guest.reload();
  await guest.getByRole('button', { name: /^My orders/ }).click();
  await guest.getByRole('button', { name: 'Show pickup QR', exact: true }).click();
  await expect(guest.getByRole('img', { name: 'Enlarged pickup QR for the bartender' })).toBeVisible();
});
