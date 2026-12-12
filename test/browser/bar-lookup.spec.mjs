import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-lookup-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

async function placeOrder(page) {
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Ada');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByRole('button', { name: /^Place demo order · / }).click();
  await expect(page.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
  // The guest's card names the order by color and number, with the last name the bartender will call. No code word.
  await expect(page.locator('.pickup-word')).toHaveCount(0);
  await expect(page.locator('.pickup-fallback')).toContainText(/Tell the bartender your last name and \w+ \d+\./);
  return { code: (await page.locator('.pickup-name').innerText()).trim(), guest: (await page.locator('.pickup-guest').innerText()).trim() };
}

test('looking up the last name shows it large, with the first name, color and number', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  const { code, guest } = await placeOrder(page);
  expect(guest).toBe('Okafor');
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('searchbox', { name: /last name/i }).fill('okafor');
  const row = page.locator('.claim-row');
  await expect(row).toHaveCount(1);
  const lastName = row.getByText('Okafor', { exact: true });
  await expect(lastName).toBeVisible();
  expect(parseFloat(await lastName.evaluate(node => getComputedStyle(node).fontSize))).toBeGreaterThanOrEqual(22);
  await expect(row.getByText('Ada', { exact: true })).toBeVisible();
  await expect(row).toContainText(code);
  // The chip shows the color and the number, and nothing else.
  await expect(row.locator('.identity > *')).toHaveCount(2);
  expect(errors).toEqual([]);
});

for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`the demo scanner sits in Find an order and a scan opens the guest's order (${size.width}px)`, async ({ page }) => {
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(size);
    await placeOrder(page);
    await page.getByRole('button', { name: 'Bartender', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Find an order' });
    const scanner = panel.getByRole('region', { name: 'Demo scanner' });
    await expect(scanner).toBeVisible();
    // Measured in one step: the screen redraws on its refresh poll, and two separate reads could straddle a redraw.
    const [outer, inner] = await panel.evaluate(node => [node.getBoundingClientRect(), node.querySelector('#demo-scanner').getBoundingClientRect()]
      .map(({ x, width }) => ({ x, width })));
    expect(inner.x).toBeGreaterThanOrEqual(outer.x);
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await scanner.getByRole('button', { name: 'Scan the guest’s QR', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('QR matched');
    await expect(dialog.getByText('Okafor', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: /^ID checked · Charge / }).click();
    // By drink is the default view; these checks read one round's ticket.
    await page.getByRole('button', { name: 'By customer', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Mark prepared THE Espresso Marini for order/ })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('the demo scanner says when no guest QR is showing', async ({ page }) => {
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  const scanner = page.getByRole('region', { name: 'Demo scanner' });
  await scanner.getByRole('button', { name: 'Scan the guest’s QR', exact: true }).click();
  await expect(scanner.getByRole('status')).toHaveText('No guest QR in view. Place an order on the Customer tab first.');
});
