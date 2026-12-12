import { test, expect } from './fixtures.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApplication } from '../../src/server.mjs';

// Bar tabs end to end: the guest opens a tab, the bartender rings drinks on face to face, the guest tips, the bartender closes.
// Tabs are refused for a few hours after last call (02:00 by default), so tests that open one at the real time put last call
// twelve hours away. Tests about last call itself set their own clock.
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-browser-tabs-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  app.service.updateConfig({ venueId: 'oconnors', id: 'manager-a', role: 'manager' }, { tabCloseHour: farLastCall() });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const shots = process.env.TAB_SHOTS;
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };

test('a guest opens a tab, the bartender rings drinks on and closes it at the guest’s tip', async ({ browser }) => {
  const errors = [];
  const phone = async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(address);
    return page;
  };
  const guest = await phone();
  await guest.getByRole('button', { name: 'Tab', exact: true }).click();
  await expect(guest.getByText('A hold is placed on your card. You pay only for what you drink.')).toBeVisible();
  await expect(guest.locator('.tab-start')).not.toContainText('$');
  await shot(guest, '1-guest-start');
  await guest.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await guest.getByLabel('First name').fill('Maya');
  await guest.getByLabel('Last name').fill('Chen');
  await shot(guest, '2-guest-open-dialog');
  await expect(guest.locator('dialog[open]')).not.toContainText('$60');
  await guest.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(guest.getByText('Your tab is open', { exact: true })).toBeVisible();
  await expect(guest.locator('#tab-qr img')).toBeVisible();
  await shot(guest, '3-guest-tab-open');

  const bar = await phone();
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: /^Tabs/ }).click();
  await expect(bar.locator('.guest-last', { hasText: 'Chen' })).toBeVisible();
  await shot(bar, '4-bar-tabs');
  await bar.getByRole('button', { name: /Open$/ }).click();
  // Nothing can be rung on before the ID check.
  await bar.getByLabel('Find a drink to add').fill('vodka soda');
  await expect(bar.getByRole('button', { name: 'Add Vodka soda to the tab' })).toBeDisabled();
  await bar.getByLabel('I checked this guest’s ID and can serve them.').check();
  await bar.getByRole('button', { name: 'Add Vodka soda to the tab' }).click();
  await expect(bar.locator('.tab-detail .prep-row', { hasText: 'Vodka soda' }).filter({ has: bar.getByRole('button', { name: 'Remove Vodka soda' }) })).toHaveCount(1);
  await bar.getByLabel('Find a drink to add').fill('whiskey ginger');
  await bar.getByRole('button', { name: 'Add Whiskey ginger to the tab' }).click();
  await expect(bar.getByRole('button', { name: 'Remove Whiskey ginger' })).toBeVisible();
  await expect(bar.getByText('Waiting for the guest to pick a tip on their phone.')).toBeVisible();
  await shot(bar, '5-bar-tab-detail');

  // The guest sees the drinks land and picks a tip; that alone charges nothing.
  await expect(guest.locator('.receipt-line', { hasText: 'Whiskey ginger' })).toBeVisible({ timeout: 15_000 });
  await guest.getByRole('button', { name: '20%', exact: true }).click();
  await expect(guest.getByText(/Ready to close with a 20% tip/)).toBeVisible();
  await shot(guest, '6-guest-tip');

  const total = 2300 + Math.floor((2300 * 625 + 5000) / 10000) + Math.floor((2300 * 2000 + 5000) / 10000) + 99;
  const dollars = `$${(total / 100).toFixed(2)}`;
  await expect(bar.getByRole('button', { name: `Close tab · ${dollars}` })).toBeVisible({ timeout: 15_000 });
  await bar.getByRole('button', { name: `Close tab · ${dollars}` }).click();
  await bar.getByRole('button', { name: `Close & charge ${dollars}` }).click();
  await expect(bar.getByText(`Tab closed: ${dollars} captured.`)).toBeVisible();
  await expect(guest.getByText(`Tab closed. Paid ${dollars}.`)).toBeVisible({ timeout: 15_000 });
  await shot(guest, '7-guest-closed');
  expect(errors).toEqual([]);
});

test('a guest who walks out is asked first, then closed at 25% after 15 minutes; a manager sets the tab hold', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  await page.goto(address);
  await page.getByRole('button', { name: 'Manager', exact: true }).click();
  await page.getByRole('button', { name: 'Preferences', exact: true }).click();
  await page.getByLabel('Tab hold ($)').fill('80');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByText('Preferences saved.')).toBeVisible();
  await shot(page, '8-manager-settings');
  const guest = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await guest.goto(address);
  await guest.getByRole('button', { name: 'Tab', exact: true }).click();
  await guest.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await guest.getByLabel('First name').fill('Sam');
  await guest.getByLabel('Last name').fill('Lee');
  await guest.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(guest.getByText('Your tab is open', { exact: true })).toBeVisible();
  const bar = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await bar.goto(address);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: /^Tabs/ }).click();
  await bar.getByRole('button', { name: /Open$/ }).click();
  await expect(bar.getByText(/on a \$80\.00 limit/)).toBeVisible();
  await bar.getByLabel('I checked this guest’s ID and can serve them.').check();
  await bar.getByLabel('Find a drink to add').fill('vodka soda');
  await bar.getByRole('button', { name: 'Add Vodka soda to the tab' }).click();
  await expect(bar.getByRole('button', { name: 'Remove Vodka soda' })).toBeVisible();
  // The 25% close is not offered until the guest has been asked and had 15 minutes to pick a tip.
  await expect(bar.getByRole('button', { name: 'Guest left: close at 25%' })).toHaveCount(0);
  await bar.getByRole('button', { name: 'Guest left? Ask them to close' }).click();
  await expect(bar.getByText(/^Asked the guest to pick a tip\. If they don’t by .+, you can close at 25%\.$/)).toBeVisible();
  await expect(bar.getByText(/We asked the guest to pick a tip\. If they don’t by/)).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Guest left: close at 25%' })).toHaveCount(0);
  await guest.reload();
  await guest.getByRole('button', { name: 'Tab open' }).click();
  await expect(guest.getByText(/^Your bartender is closing your tab\. Pick a tip below by .+, or it closes with a 25% tip\.$/)).toBeVisible();
  // Fifteen minutes pass without a tip.
  const db = new DatabaseSync(join(directory, 'rounds.sqlite'));
  try { db.prepare('UPDATE tabs SET left_asked_at = left_asked_at - 900000').run(); } finally { db.close(); }
  await bar.reload();
  await bar.getByRole('button', { name: /^Tabs/ }).click();
  await bar.getByRole('button', { name: /Open$/ }).click();
  await bar.getByRole('button', { name: 'Guest left: close at 25%' }).click();
  await expect(bar.getByText(/with the 25% auto-close tip because the guest left/)).toBeVisible();
  await bar.getByRole('button', { name: /^Close & charge/ }).click();
  await expect(bar.getByText(/^Tab closed: \$\d+\.\d\d captured\.$/)).toBeVisible();
});

test('a drink whose answer was lost is retried with the same key, so the tab gets one drink, not two', async ({ page }) => {
  await app.service.openTab({ venueId: 'oconnors', id: 'guest-lost', role: 'customer' }, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: crypto.randomUUID() });
  const bodies = [];
  await page.route(/\/api\/tabs\/[^/]+\/drinks$/, async route => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) {
      const committed = await route.fetch();
      expect(committed.status()).toBe(200);
      await committed.dispose();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.goto(address);
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /^Tabs/ }).click();
  await page.getByRole('button', { name: /Open$/ }).click();
  await page.getByLabel('I checked this guest’s ID and can serve them.').check();
  await page.getByLabel('Find a drink to add').fill('vodka soda');
  await page.getByRole('button', { name: 'Add Vodka soda to the tab' }).click();
  await expect.poll(() => bodies.length).toBe(1);
  // Back online, the bartender taps again.
  await expect(page.getByRole('button', { name: 'Add Vodka soda to the tab' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: 'Add Vodka soda to the tab' }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].idempotencyKey).toBe(bodies[0].idempotencyKey);
  const [tab] = app.service.listTabs({ venueId: 'oconnors', id: 'manager-a', role: 'manager' });
  expect(tab.lines.filter(line => !line.removed)).toHaveLength(1);
});

test('over the hold, the guest is asked on their phone, approves more room in one tap, and the bartender adds the drink', async ({ browser }) => {
  const errors = [];
  const phone = async (width) => {
    const page = await (await browser.newContext({ viewport: { width, height: 900 } })).newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(address);
    return page;
  };
  const guest = await phone(390);
  await guest.getByRole('button', { name: 'Tab', exact: true }).click();
  await guest.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await guest.getByLabel('First name').fill('Ana');
  await guest.getByLabel('Last name').fill('Ruiz');
  await guest.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(guest.getByText('Your tab is open', { exact: true })).toBeVisible();
  const bar = await phone(1280);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: /^Tabs/ }).click();
  await bar.getByRole('button', { name: /Open$/ }).click();
  await bar.getByLabel('I checked this guest’s ID and can serve them.').check();
  // Four $11 drinks fit in the $60 hold at a 25% tip; the fifth does not.
  for (let added = 1; added <= 4; added += 1) {
    await bar.getByLabel('Find a drink to add').fill('vodka soda');
    await bar.getByRole('button', { name: 'Add Vodka soda to the tab' }).click();
    await expect(bar.getByRole('button', { name: 'Remove Vodka soda' })).toHaveCount(added);
  }
  await bar.getByLabel('Find a drink to add').fill('vodka soda');
  await bar.getByRole('button', { name: 'Ask the guest for room for Vodka soda' }).click();
  await expect(bar.getByText('We’ve asked the guest to approve more room on their phone.').first()).toBeVisible();
  await expect(bar.getByText('Waiting for guest')).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Remove Vodka soda' })).toHaveCount(4);
  // The guest sees the ask (no amounts) and approves a bigger hold.
  await expect(guest.getByText('Your bartender needs more room on your tab to add your next drink.')).toBeVisible({ timeout: 15_000 });
  await expect(guest.locator('.receipt')).not.toContainText('limit');
  await shot(guest, '9-guest-room-ask');
  await guest.getByRole('button', { name: 'Approve more room' }).click();
  await expect(guest.locator('dialog[open]')).not.toContainText('$');
  await shot(guest, '10-guest-room-dialog');
  await guest.locator('dialog[open]').getByRole('button', { name: 'Approve more room' }).click();
  await expect(guest.getByText('Done. Your bartender can keep pouring.')).toBeVisible();
  await expect(guest.getByText(/needs more room/)).toHaveCount(0);
  // The bartender's screen picks up the bigger hold on its next refresh.
  await bar.getByLabel('Find a drink to add').fill('vodka soda');
  await bar.getByRole('button', { name: 'Add Vodka soda to the tab' }).click({ timeout: 15_000 });
  await expect(bar.getByRole('button', { name: 'Remove Vodka soda' })).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('a guest who saves their card never has to approve more room: the bartender keeps pouring, and the guest can remove the card', async ({ browser }) => {
  const errors = [];
  const phone = async (width) => {
    const page = await (await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: shots ? 2 : 1 })).newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(address);
    return page;
  };
  const guest = await phone(390);
  await guest.getByRole('button', { name: 'Tab', exact: true }).click();
  await guest.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await guest.getByLabel('First name').fill('Sam');
  await guest.getByLabel('Last name').fill('Okafor');
  const consent = guest.getByLabel(/Save this card for this tab/);
  // The guest chooses; it is never ticked for them.
  await expect(consent).not.toBeChecked();
  await consent.check();
  await shot(guest, '11-guest-save-card');
  await guest.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(guest.getByText('Your tab is open', { exact: true })).toBeVisible();
  await expect(guest.getByText(/ending 4242 is saved for this tab/)).toBeVisible();
  const bar = await phone(1280);
  await bar.getByRole('button', { name: 'Bartender', exact: true }).click();
  await bar.getByRole('button', { name: /^Tabs/ }).click();
  await bar.getByRole('button', { name: /Open$/ }).click();
  await expect(bar.getByText('The guest saved their card: the tab adds room by itself.')).toBeVisible();
  await bar.getByLabel('I checked this guest’s ID and can serve them.').check();
  // Four $11 drinks fit the first hold; the fifth and sixth go on after the saved card adds room, with no ask.
  for (let added = 1; added <= 6; added += 1) {
    await bar.getByLabel('Find a drink to add').fill('vodka soda');
    await bar.getByRole('button', { name: /^Add Vodka soda to the tab/ }).click();
    await expect(bar.getByRole('button', { name: 'Remove Vodka soda' })).toHaveCount(added);
  }
  await expect(bar.getByText('Waiting for guest')).toHaveCount(0);
  // The tab's lines, not the guest's own order menu (which also lists Vodka soda since phone ordering).
  await expect(guest.locator('.receipt-line', { hasText: 'Vodka soda' })).toHaveCount(6, { timeout: 15_000 });
  await expect(guest.getByText(/needs more room|almost full/)).toHaveCount(0);
  await shot(guest, '12-guest-saved-card-tab');
  await guest.getByRole('button', { name: 'Remove saved card' }).click();
  await expect(guest.getByText('Saved card removed. You’ll approve more room yourself if you need it.')).toBeVisible();
  await expect(guest.getByText(/is saved for this tab/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('opening a tab with a round in the basket never submits that round', async ({ page }) => {
  await page.goto(address);
  await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
  await page.getByRole('button', { name: 'Tab', exact: true }).click();
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/api\/(orders|tabs)$/.test(request.url())) writes.push(new URL(request.url()).pathname);
  });
  await page.getByRole('button', { name: 'Open a tab', exact: true }).click();
  await page.getByLabel('First name').fill('Maya');
  await page.getByLabel('Last name').fill('Chen');
  await page.getByRole('button', { name: 'Open tab', exact: true }).click();
  await expect(page.getByText('Your tab is open', { exact: true })).toBeVisible();
  expect(writes).toEqual(['/api/tabs']);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.locator('.bag-row')).toHaveCount(1);
});
