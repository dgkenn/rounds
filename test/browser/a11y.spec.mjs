import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createApplication } from '../../src/server.mjs';
import { hashPassword } from '../../src/accounts.mjs';

// Automated accessibility check (axe-core, WCAG 2.1 A and AA) of the key screens at phone width, plus a keyboard check of
// the app's dialog. Any violation fails the test and is listed with its rule, impact and the elements it was found on.
// axe is evaluated through the DevTools protocol rather than added as a <script>, which the app's CSP rightly refuses.
const axeSource = readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const phone = { width: 390, height: 844 };
const venueId = 'oconnors';
const manager = { venueId, id: 'manager-a', role: 'manager' };
// Test-only credentials, never used anywhere else.
const owner = { username: 'owner-test', password: 'correct horse 42' };
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

// Narrow, reviewed exceptions: one rule on one element each, with the reason. Never a whole rule.
const allowed = [
  // The neon sign draws its word twice, an unlit tube layer under the lit one, so axe reads the link's visible text as
  // "RoundsRounds". The link's name, "Rounds home", starts with the one word a person sees.
  { rule: 'label-content-name-mismatch', target: '.brand' },
];

async function audit(page, screen) {
  // Let entrance animations and transitions settle so colours are measured as the guest sees them.
  // Endless ones (the neon sign's flicker) are left running.
  await page.evaluate(() => Promise.all(document.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime))
    .map(animation => animation.finished.catch(() => {}))));
  if (!(await page.evaluate(() => Boolean(window.axe)))) await page.evaluate(await axeSource);
  const found = await page.evaluate(async options => (await window.axe.run(document, options)).violations.map(({ id, impact, help, nodes }) => ({ id, impact, help,
    nodes: nodes.map(node => ({ target: node.target.join(' '), why: node.failureSummary.split('\n').filter(Boolean).slice(-1)[0]?.trim() })) })),
  { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
  const violations = found
    .map(violation => ({ ...violation, nodes: violation.nodes.filter(node => !allowed.some(allow => allow.rule === violation.id && allow.target === node.target)) }))
    .filter(violation => violation.nodes.length);
  // Soft, so one run lists every screen's violations.
  expect.soft(violations, `${screen}: ${JSON.stringify(violations, null, 2)}`).toEqual([]);
}

async function newPhone(browser) {
  const page = await (await browser.newContext({ viewport: phone })).newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  return { page, errors };
}

test.describe('open local app (no accounts)', () => {
  let app, address, directory;
  test.beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'rounds-browser-a11y-'));
    app = await createApplication({ dataDir: directory, workerInterval: 1000 });
    app.service.updateConfig(manager, { tabCloseHour: farLastCall(), tabsEnabled: true, barSeats: 12 });
    address = await app.listen(0);
  });
  test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

  test('guest menu, checkout page and the open-a-tab checkout dialog', async ({ browser }) => {
    const { page, errors } = await newPhone(browser);
    await page.goto(address);
    await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
    await audit(page, 'guest menu (signed out)');
    await page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true }).click();
    await audit(page, 'guest menu with a round in the bag');
    await page.getByRole('button', { name: 'Check out your round' }).click();
    await expect(page.getByRole('region', { name: 'Checkout' })).toBeVisible();
    await audit(page, 'checkout page');
    await page.getByRole('region', { name: 'Checkout' }).getByRole('button', { name: /^Place demo order · / }).click();
    await expect(page.getByRole('region', { name: 'Checkout' }).getByRole('alert')).toBeVisible();
    await audit(page, 'checkout page with a missing name');
    await page.getByRole('button', { name: 'Keep ordering' }).click();
    await page.getByRole('button', { name: 'Tab', exact: true }).click();
    await page.getByRole('button', { name: 'Open a tab', exact: true }).click();
    await expect(page.locator('dialog[open] #checkout-form')).toBeVisible();
    await audit(page, 'open-a-tab checkout dialog');
    expect(errors).toEqual([]);
  });

  // A round's checkout is a page; the tab's checkout (names, how to pay, the hold) is the app's modal dialog, shared by
  // every dialog in the app. Chromium also hands focus back on close by itself, so the return-focus check here guards
  // against a change of dialog mechanism; app.js returns it explicitly for browsers that don't.
  test('the checkout dialog keeps keyboard focus inside, Escape closes it, and focus returns to its button', async ({ browser }) => {
    const { page } = await newPhone(browser);
    await page.goto(address);
    await page.getByRole('button', { name: 'Tab', exact: true }).click();
    const opener = page.getByRole('button', { name: 'Open a tab', exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.locator('dialog[open]');
    await expect(dialog.locator('#checkout-form')).toBeVisible();
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('dialog[open]')))).toBe(true);
    // Tab forwards and backwards well past the number of controls in the dialog: focus never lands on the page behind it.
    const stops = await dialog.locator('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])').count();
    const outside = [];
    for (const key of [...Array(stops + 3).fill('Tab'), ...Array(stops + 3).fill('Shift+Tab')]) {
      await page.keyboard.press(key);
      const where = await page.evaluate(() => {
        const active = document.activeElement;
        if (!active || active === document.body || active === document.documentElement) return 'browser';
        return active.closest('dialog[open]') ? 'dialog' : `${active.tagName.toLowerCase()}#${active.id}.${active.className}`;
      });
      if (where !== 'dialog' && where !== 'browser') outside.push(where);
    }
    expect(outside).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
    // The close button returns focus the same way.
    await page.keyboard.press('Enter');
    await expect(page.locator('dialog[open] #checkout-form')).toBeVisible();
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test('bartender lanes: New, Making, Ready, History and Tabs', async ({ browser }) => {
    const order = (id, lastName, items) => app.service.checkout({ venueId, role: 'customer', id },
      { items, tipBps: 2000, firstName: 'Sam', lastName, idempotencyKey: randomUUID() });
    await order('guest-1', 'Okafor', [{ itemId: 'm0', quantity: 2 }, { itemId: 'common0', quantity: 1 }]);
    await order('guest-2', 'Lindqvist', [{ itemId: 'common0', quantity: 1 }]);
    const guest = { venueId, id: 'guest-3', role: 'customer' };
    const tab = await app.service.openTab(guest, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), spot: 'bar-7' });
    await app.service.orderTabLine(guest, tab.id, { itemId: 'common0', idempotencyKey: randomUUID() });

    const { page, errors } = await newPhone(browser);
    await page.goto(address);
    await page.getByRole('button', { name: 'Bartender', exact: true }).click();
    const lanes = page.getByRole('navigation', { name: 'Bar lanes' });
    await expect(lanes.getByRole('button', { name: /^New/ })).toHaveAttribute('aria-pressed', 'true');
    await audit(page, 'bartender: New (claim)');
    // Claim both rounds: one stays in Making, the other is made and waits in Ready.
    for (const round of [0, 1]) {
      if (round) await lanes.getByRole('button', { name: /^New/ }).click();
      await page.locator('.bar-board .claim-row').first().click();
      const sheet = page.locator('dialog[open]');
      if (!round) await audit(page, 'bartender: claim sheet');
      await sheet.getByRole('checkbox').check();
      await sheet.getByRole('button', { name: 'Claim & capture demo payment', exact: true }).click();
      await expect(lanes.getByRole('button', { name: /^Making/ })).toHaveAttribute('aria-pressed', 'true');
    }
    await audit(page, 'bartender: Making, by drink');
    await page.getByRole('button', { name: 'By customer', exact: true }).click();
    await audit(page, 'bartender: Making, by customer');
    await page.getByRole('button', { name: /^All made/ }).first().click();
    await expect(page.getByRole('button', { name: 'Hand off', exact: true })).toBeEnabled();
    await audit(page, 'bartender: Ready to hand off');
    await page.getByRole('button', { name: 'Hand off', exact: true }).click();
    await audit(page, 'bartender: hand-off sheet');
    await page.locator('dialog[open]').getByRole('checkbox').check();
    await page.locator('dialog[open]').getByRole('button', { name: 'Mark handed off', exact: true }).click();
    await expect(page.getByText('Handed off. Wrong guest? Undo it in History.')).toBeVisible();
    await lanes.getByRole('button', { name: /^History/ }).click();
    await audit(page, 'bartender: History');
    await lanes.getByRole('button', { name: /^Tabs/ }).click();
    await audit(page, 'bartender: Tabs');
    expect(errors).toEqual([]);
  });

  test('manager Tonight page', async ({ browser }) => {
    const { page, errors } = await newPhone(browser);
    await page.goto(address);
    await page.getByRole('button', { name: 'Manager', exact: true }).click();
    await expect(page.getByRole('heading', { name: /^Tonight/ })).toBeVisible();
    await audit(page, 'manager: Tonight');
    expect(errors).toEqual([]);
  });
});

test.describe('hosted app with accounts', () => {
  let app, address, directory;
  test.beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'rounds-browser-a11y-accounts-'));
    app = await createApplication({ dataDir: directory, workerInterval: 1000, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) } });
    address = await app.listen(0);
  });
  test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

  test('sign-in screen, guest menu signed in, and account settings', async ({ browser }) => {
    const { page, errors } = await newPhone(browser);
    await page.goto(`${address}/?venue=oconnors`);
    await expect(page.getByRole('heading', { name: 'Sign in to Rounds' })).toBeVisible();
    await audit(page, 'sign-in');
    await page.getByRole('button', { name: 'Create an account' }).click();
    await expect(page.getByRole('heading', { name: 'Create your Rounds account' })).toBeVisible();
    await audit(page, 'create account');
    await page.getByLabel('Your name').fill('Lee Chen');
    await page.getByLabel('Email').fill('lee@example.com');
    await page.getByLabel('Password').fill('lee password 55');
    await page.getByLabel('I’m 21 or older', { exact: false }).check();
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('button', { name: 'Add THE Espresso Marini', exact: true })).toBeVisible();
    await audit(page, 'guest menu (signed in)');
    await page.getByRole('button', { name: 'Account settings for Lee Chen' }).click();
    await expect(page.getByRole('heading', { name: 'Lee Chen' })).toBeVisible();
    await audit(page, 'account settings');
    expect(errors).toEqual([]);
  });
});
