import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

// Tap a drink's name to read its full description and options (plan item); tap again to fold it.
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-menu-about-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('a drink name opens its full description and options, and closes again', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  const menu = await app.service.catalog('oconnors');
  const drink = menu.find(item => item.description && item.modifiers?.length) ?? menu.find(item => item.description);
  const name = page.locator('.menu-name', { hasText: drink.name }).first();
  await expect(name).toHaveAttribute('aria-expanded', 'false');
  const description = page.locator('.menu-card', { has: name }).locator('.menu-description');
  expect(await description.evaluate(node => getComputedStyle(node).whiteSpace)).toBe('nowrap');
  await name.click();
  await expect(name).toHaveAttribute('aria-expanded', 'true');
  await expect(name).toBeFocused();
  expect(await description.evaluate(node => getComputedStyle(node).whiteSpace)).toBe('normal');
  const about = page.locator('.menu-card.is-open .menu-about');
  await expect(about).toContainText(drink.category);
  if (drink.modifiers?.length) await expect(about).toContainText(drink.modifiers[0]);
  await page.screenshot({ path: 'test-results/menu-about.png' });
  await name.click();
  await expect(name).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.menu-about')).toHaveCount(0);
  // Adding still works on an open drink.
  await name.click();
  await page.getByRole('button', { name: `Add ${drink.name}`, exact: true }).click();
  expect(errors).toEqual([]);
});
