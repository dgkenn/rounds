import { test, expect } from './fixtures.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

// Self-service tabs and Preferences (docs/superpowers/specs/2026-12-11-self-service-tabs-and-preferences-design.md): a guest scans
// a seat code, opens a tab with no staff help, orders from their phone; the bartender pours or turns requests down; only poured
// drinks are charged. A manager sets how the bar runs in Preferences.
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
const manager = { venueId: 'oconnors', id: 'manager-a', role: 'manager' };
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-self-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  app.service.updateConfig(manager, { tabCloseHour: farLastCall(), barSeats: 12 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const shots = process.env.TAB_SHOTS;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };

test('scan a seat code, open a tab, order from the phone; the bartender pours one and turns one down', async ({ browser }) => {
  const errors = [];
  const phone = async (path = '') => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${address}${path}`);
    return page;
  };
  const guest = await phone('/?venue=oconnors&spot=bar-7');
  await expect(guest.getByText('You’re at Bar 7.', { exact: false })).toBeVisible();
  expect(new URL(guest.url()).search).toBe('');
  await guest.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await guest.getByLabel('First name').fill('Maya');
  await guest.getByLabel('Last name').fill('Chen');
  await guest.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(guest.getByText('Your tab is open', { exact: true })).toBeVisible();
  await expect(guest.locator('.spot-chip')).toHaveText('Bar 7');
  await guest.getByLabel('Find a drink to order').fill('vodka soda');
  await guest.getByRole('button', { name: 'Order Vodka soda on your tab' }).click();
  await expect(guest.locator('.tab-requests', { hasText: 'Vodka soda' })).toBeVisible();
  await guest.getByLabel('Find a drink to order').fill('whiskey ginger');
  await guest.getByRole('button', { name: 'Order Whiskey ginger on your tab' }).click();
  await expect(guest.getByRole('button', { name: 'Cancel Whiskey ginger' })).toBeVisible();
  await expect(guest.locator('.receipt-line')).toHaveCount(0);
  await shot(guest, 'self-1-guest-ordered');

  const bar = await phone();
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: /^Tabs/ }).click();
  await expect(bar.locator('.request-row')).toHaveCount(2);
  await expect(bar.locator('.request-row').first()).toContainText('Maya · Bar 7');
  await shot(bar, 'self-2-bar-requests');
  // The ID box comes first, then the drink is on the tab.
  await bar.getByRole('button', { name: 'Poured Vodka soda for Maya · Bar 7' }).click();
  await bar.getByLabel('I checked this guest’s ID and can serve them.').check();
  await bar.locator('dialog[open]').getByRole('button', { name: 'Poured', exact: true }).click();
  await expect(bar.getByText('Vodka soda is on Maya’s tab.')).toBeVisible();
  await bar.getByRole('button', { name: 'Can’t make it: Whiskey ginger for Maya · Bar 7' }).click();
  await expect(bar.locator('.request-row')).toHaveCount(0);

  await expect(guest.locator('.receipt-line', { hasText: 'Vodka soda' })).toBeVisible({ timeout: 15_000 });
  await expect(guest.locator('.tab-requests')).toHaveCount(0);
  await guest.getByRole('button', { name: '20%', exact: true }).click();
  const subtotal = app.service.getTab(manager, (await app.service.listTabs(manager))[0].id).money.subtotal;
  const total = subtotal + Math.floor((subtotal * 625 + 5000) / 10000) + Math.floor((subtotal * 2000 + 5000) / 10000) + 99;
  const dollars = `$${(total / 100).toFixed(2)}`;
  await bar.getByRole('button', { name: /Open$/ }).click();
  await expect(bar.getByRole('button', { name: `Close tab · ${dollars}` })).toBeVisible({ timeout: 15_000 });
  await bar.getByRole('button', { name: `Close tab · ${dollars}` }).click();
  await bar.getByRole('button', { name: `Close & charge ${dollars}` }).click();
  await expect(bar.getByText(`Tab closed: ${dollars} captured.`)).toBeVisible();
  await expect(guest.getByText(`Tab closed. Paid ${dollars}.`)).toBeVisible({ timeout: 15_000 });
  // Only the poured drink was charged.
  const closed = app.service.listTabs(manager)[0];
  expect(closed.lines.filter(line => !line.removed).map(line => line.name)).toEqual(['Vodka soda']);
  expect(errors).toEqual([]);
});

test('a manager sets Preferences: IDs at the door, no phone ordering, tabs only', async ({ browser }) => {
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  await expect(page.getByLabel('Seats at the bar')).toHaveValue('12');
  await page.getByLabel('IDs are checked at the door or with wristbands', { exact: false }).check();
  await page.getByLabel('Guests order onto their tab from their phone', { exact: false }).uncheck();
  await page.getByLabel('Guests can order rounds ahead and pick them up', { exact: false }).uncheck();
  await page.getByLabel('Tables', { exact: true }).fill('6');
  await shot(page, 'self-3-preferences');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByText('Preferences saved.')).toBeVisible();
  const config = app.service.config('oconnors');
  expect({ idCheck: config.idCheck, tabSelfOrder: config.tabSelfOrder, roundsEnabled: config.roundsEnabled, tables: config.tables })
    .toEqual({ idCheck: 'door', tabSelfOrder: false, roundsEnabled: false, tables: 6 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // The guest's tab has no phone ordering, and the bartender has no ID box.
  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  await page.getByRole('button', { name: 'Tab', exact: true }).click();
  await expect(page.getByLabel('Find a drink to order')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await expect(page.getByText('I checked this guest’s ID and can serve them.')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a bar that takes tab orders in person offers neither card saving nor phone ordering when disabled', async ({ page }) => {
  app.service.updateConfig(manager, { tabSelfOrder: false, tabSavedCards: false, roundsEnabled: false });
  await page.goto(address);
  await expect(page.getByText('This bar runs tabs only.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add THE Espresso Marini' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tab', exact: true }).click();
  await page.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await expect(page.locator('#save-card')).toHaveCount(0);
  await page.getByLabel('First name').fill('Maya');
  await page.getByLabel('Last name').fill('Chen');
  await page.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(page.getByText('Your tab is open', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Find a drink to order')).toHaveCount(0);
});

test('the next drink fits using the original tab tax and rounding the entire tab including pending requests', async ({ page }) => {
  // Two $11 drinks at 6.25% tax and 25% tip plus the fee use exactly $29.87.
  app.service.updateConfig(manager, { tabHold: 2987, maxOpenRounds: 1 });
  await page.goto(address);
  await page.getByRole('button', { name: 'Tab', exact: true }).click();
  await page.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await page.getByLabel('First name').fill('Maya');
  await page.getByLabel('Last name').fill('Chen');
  await page.getByRole('button', { name: 'Open tab', exact: true }).click();
  await page.getByLabel('Find a drink to order').fill('vodka soda');
  const order = page.getByRole('button', { name: 'Order Vodka soda on your tab' });
  await order.click();
  await expect(page.locator('.tab-requests')).toContainText('Vodka soda');
  await expect(order).toBeDisabled();
  app.service.updateConfig(manager, { taxBps: 2500, maxOpenRounds: 2 });
  await expect(order).toBeEnabled({ timeout: 12000 });
  await order.click();
  await expect(page.getByRole('button', { name: 'Cancel Vodka soda' })).toHaveCount(2);
  expect(app.service.listTabs(manager)[0].headroom).toBe(0);
  await page.getByRole('button', { name: '20%', exact: true }).click();
  await expect(page.getByText('Ready to close. No drinks to charge.')).toBeVisible();
});

test('staff tabs stay out of the guest view when its first tab refresh fails', async ({ page }) => {
  await app.service.openTab({ venueId: manager.venueId, role: 'customer', id: 'another-guest' },
    { idempotencyKey: 'other-tab', firstName: 'Sam', lastName: 'Example' });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Tabs/ }).click();
  await expect(page.locator('.tab-row')).toContainText('Example');
  await page.route('**/api/tabs', route => route.abort());
  await page.getByRole('button', { name: 'Customer', exact: true }).click();
  await page.getByRole('button', { name: 'Tab', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open a tab', exact: true })).toBeVisible();
  await expect(page.getByText('Example')).toHaveCount(0);
});
