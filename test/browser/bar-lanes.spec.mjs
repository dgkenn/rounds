import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../src/server.mjs';

// The bartender screen for wet hands (docs/superpowers/specs/2026-12-11-bartender-ui-design.md): lanes, a bottom bar on
// phones, one main button per round, and every tap target at least 56 px tall.
const venueId = 'oconnors';
const manager = { venueId, id: 'manager-a', role: 'manager' };
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-lanes-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  app.service.updateConfig(manager, { tabCloseHour: farLastCall(), tabsEnabled: true, barSeats: 12 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const shots = process.env.BAR_SHOTS;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
const order = (id, lastName, items) => app.service.checkout({ venueId, role: 'customer', id },
  { items, tipBps: 2000, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });
async function seed() {
  await order('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 2 }, { itemId: 'common0', quantity: 1 }]);
  await order('guest-2', 'Lindqvist', [{ itemId: 'common0', quantity: 1 }]);
  const guest = { venueId, id: 'guest-3', role: 'customer' };
  const tab = await app.service.openTab(guest, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), spot: 'bar-7' });
  await app.service.orderTabLine(guest, tab.id, { itemId: 'common0', idempotencyKey: randomUUID() });
}

// Every button, search box and check row the bartender can reach on screen.
async function smallTargets(page) {
  return page.evaluate(() => [...document.querySelectorAll('.bar-board button, .bar-board input[type=search], .bar-board .check-field, dialog[open] button, dialog[open] .check-field')]
    .filter(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
    .map(node => ({ label: node.getAttribute('aria-label') || node.textContent.trim().slice(0, 40), height: node.getBoundingClientRect().height }))
    .filter(target => target.height < 55.5));
}
const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('phone: lanes at the bottom, the lane follows the work, and every target is big', async ({ browser }) => {
  await seed();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();

  const lanes = page.getByRole('navigation', { name: 'Bar lanes' });
  await expect(lanes.getByRole('button', { name: /^New/ })).toHaveAttribute('aria-pressed', 'true');
  // Two rounds to claim and one drink request.
  await expect(lanes.getByRole('button', { name: /^New/ })).toContainText('3');
  await expect(lanes.getByRole('button', { name: 'Scan QR code' })).toBeVisible();
  // The big scan stays the largest thing in New.
  expect((await page.getByRole('button', { name: 'Scan pickup QR' }).boundingBox()).height).toBeGreaterThanOrEqual(100);
  const bar = await lanes.boundingBox();
  expect(bar.y + bar.height).toBeGreaterThanOrEqual(843);
  await expect(page.locator('.request-row')).toHaveCount(1);
  await expect(page.locator('#waiting-orders .claim-row')).toHaveCount(2);
  expect(await smallTargets(page)).toEqual([]);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, 'bar-390-new');

  // The confirm opens as a sheet at the bottom, under the thumb.
  await page.getByRole('button', { name: /^Review order / }).first().click();
  const sheet = page.locator('dialog[open]');
  const box = await sheet.boundingBox();
  expect(box.y + box.height).toBeGreaterThanOrEqual(843);
  expect(await smallTargets(page)).toEqual([]);
  await shot(page, 'bar-390-claim-sheet');
  await sheet.getByRole('checkbox').check();
  await sheet.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();

  // After a claim the bartender is in Making, with one big button for the round.
  await expect(lanes.getByRole('button', { name: /^Making/ })).toHaveAttribute('aria-pressed', 'true');
  // By drink is the default view; these checks read one round's ticket.
  await page.getByRole('button', { name: 'By customer', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Mark prepared THE Espresso Marini for order/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hand off', exact: true })).toHaveCount(0);
  // Report issue waits under More, away from the main button.
  await expect(page.getByRole('button', { name: /^Report issue/ })).toHaveCount(0);
  expect(await smallTargets(page)).toEqual([]);
  await shot(page, 'bar-390-making');
  await page.getByRole('button', { name: /^Mark every drink made/ }).click();
  await expect(page.getByRole('button', { name: 'Hand off', exact: true })).toBeEnabled();
  await shot(page, 'bar-390-ready');
  await page.getByRole('button', { name: 'Hand off', exact: true }).click();
  await page.locator('dialog[open]').getByRole('checkbox').check();
  await page.locator('dialog[open]').getByRole('button', { name: 'Mark handed off', exact: true }).click();
  await expect(page.getByText('Handed off. Wrong guest? Undo it in History for 2 minutes.')).toBeVisible();
  // Nothing left to make: back to New.
  await expect(lanes.getByRole('button', { name: /^New/ })).toHaveAttribute('aria-pressed', 'true');
  const served = app.service.listOrders({ venueId, role: 'bartender', id: 'bartender-a' }).find(entry => entry.lastName === 'Okafor');
  expect(served.fulfillment).toBe('served');
  expect(served.items.every(line => line.prepared)).toBe(true);

  // Tabs: the whole row opens the tab; drinks are big tiles.
  await lanes.getByRole('button', { name: /^Tabs/ }).click();
  await expect(page.locator('.request-row')).toHaveCount(1);
  expect(await smallTargets(page)).toEqual([]);
  await shot(page, 'bar-390-tabs');
  await page.getByRole('button', { name: /^Open tab/ }).click();
  await page.getByLabel('I checked this guest’s ID and can serve them.').check();
  await expect(page.getByRole('button', { name: /^Add .* to the tab$/ }).first()).toBeEnabled();
  expect(await smallTargets(page)).toEqual([]);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, 'bar-390-tab-detail');
  expect(errors).toEqual([]);
  await context.close();
});

for (const width of [820, 1280]) {
  test(`${width} px: ${width >= 900 ? 'New sits beside Making' : 'one lane with the bottom bar'}, targets stay big`, async ({ browser }) => {
    await seed();
    const context = await browser.newContext({ viewport: { width, height: width >= 900 ? 900 : 1180 }, deviceScaleFactor: shots ? 2 : 1 });
    const page = await context.newPage();
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(address);
    await page.getByRole('button', { name: 'Bartender', exact: true }).click();
    const lanes = page.getByRole('navigation', { name: 'Bar lanes' });
    if (width >= 900) {
      await expect(page.getByRole('complementary', { name: 'Find an order' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Making' })).toBeVisible();
      await expect(lanes.getByRole('button', { name: /^New/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Scan pickup QR' })).toHaveCount(1);
    } else {
      await expect(lanes.getByRole('button', { name: /^New/ })).toHaveAttribute('aria-pressed', 'true');
    }
    await page.getByRole('button', { name: /^Review order / }).first().click();
    await page.locator('dialog[open]').getByRole('checkbox').check();
    await page.locator('dialog[open]').getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
    // By drink is the default view; these checks read one round's ticket.
    await page.getByRole('button', { name: 'By customer', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Mark prepared THE Espresso Marini for order/ }).first()).toBeVisible();
    // On a wide screen the next round is still in view.
    if (width >= 900) await expect(page.locator('#waiting-orders .claim-row')).toHaveCount(1);
    expect(await smallTargets(page)).toEqual([]);
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, `bar-${width}-making`);
    await lanes.getByRole('button', { name: /^Tabs/ }).click();
    await page.getByRole('button', { name: /^Open tab/ }).click();
    expect(await smallTargets(page)).toEqual([]);
    await shot(page, `bar-${width}-tab`);
    expect(errors).toEqual([]);
    await context.close();
  });
}
