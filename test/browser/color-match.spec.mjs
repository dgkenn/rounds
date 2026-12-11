import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';
import { orderColors } from '../../src/domain.mjs';

// The colour a name promises on screen. A new server colour must be added here, and to the app, before this passes.
const promised = { blue: 'rgb(110, 155, 255)', green: 'rgb(47, 211, 154)', lilac: 'rgb(183, 148, 255)', coral: 'rgb(255, 106, 77)', white: 'rgb(238, 242, 255)' };

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-color-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

test('for every order colour, the colour named on screen is the colour shown, for guest and bartender', async ({ browser, context }) => {
  test.setTimeout(120000);
  for (const name of orderColors) expect(Object.keys(promised), `${name} has no promised screen colour`).toContain(name.toLowerCase());
  // One guest may only hold three waiting rounds, so each colour comes from its own guest.
  const guests = [];
  for (let i = 0; i < orderColors.length; i++) {
    const guest = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    guests.push(guest);
    await guest.goto(address);
    await guest.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
    await guest.getByRole('button', { name: 'Check out your round' }).click();
    await guest.getByLabel('First name', { exact: true }).fill('Sam');
    await guest.getByLabel('Last name', { exact: true }).fill('Okafor');
    await guest.getByRole('button', { name: /^Place demo order · / }).click();
    await expect(guest.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
    // Guest pickup card while waiting.
    const [word, fill] = await guest.locator('.pickup-hero').evaluate(node => [node.querySelector('.pickup-name').textContent.trim().split(/\s+/)[0].toLowerCase(), getComputedStyle(node).backgroundColor]);
    expect(fill, `waiting card for ${word}`).toBe(promised[word]);
  }

  const bar = await context.newPage();
  await bar.goto(address);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(bar.locator('.claim-row')).toHaveCount(orderColors.length);
  const tiles = await bar.locator('.claim-row .identity').evaluateAll(nodes => nodes.map(node => [node.querySelector('span').textContent.trim().toLowerCase(), getComputedStyle(node).backgroundColor]));
  expect(new Set(tiles.map(([name]) => name))).toEqual(new Set(orderColors.map(name => name.toLowerCase())));
  for (const [name, fill] of tiles) expect(fill, `bartender tile for ${name}`).toBe(promised[name]);
  for (let i = 0; i < orderColors.length; i++) {
    await bar.getByRole('button', { name: /^Review order / }).first().click();
    await bar.getByRole('dialog').getByRole('checkbox').check();
    await bar.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
    await expect(bar.locator('.claim-row')).toHaveCount(orderColors.length - i - 1);
  }

  const seen = new Set();
  for (const guest of guests) {
    // A guest with a single round sees it directly; a history list appears only with more than one.
    const history = guest.locator('.history-button');
    if (await history.count()) await history.first().click();
    const screen = guest.getByRole('region', { name: 'Show this screen to collect your drinks' });
    await expect(screen).toBeVisible({ timeout: 10000 });
    const [name, fill] = await screen.evaluate(node => [node.querySelector('.handoff-color').textContent.trim().toLowerCase(), getComputedStyle(node).backgroundColor]);
    expect(fill, `handoff screen for ${name}`).toBe(promised[name]);
    seen.add(name);
  }
  expect(seen.size).toBe(orderColors.length);
});
