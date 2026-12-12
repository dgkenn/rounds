// The UI pass of 2026-12-12 (owner-approved): drinks start higher on the menu, rows show what is in the round, the pay
// button stays in reach, only usable ways to pay are shown, the guest sees plain progress and no code word, the
// bartender claims in one tap, and the bottom bar's lanes keep clear of each other on a phone.
import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-ui-pass-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const phone = { width: 390, height: 844 };

test('the menu starts its drinks high on a phone, and a row counts what is in the round', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize(phone);
  await page.goto(address);
  const first = page.locator('.menu-card').first();
  await expect(first).toBeVisible();
  // The bar's name is the headline; the first drink sits in the top half of the screen.
  await expect(page.locator('.venue-bar h1')).toContainText('O’Connor’s');
  expect((await first.boundingBox()).y).toBeLessThan(phone.height / 2);

  const name = (await first.locator('h3').innerText()).trim();
  await first.getByRole('button', { name: `Add ${name}`, exact: true }).click();
  const stepper = first.getByRole('group', { name: `${name} in your round` });
  await expect(stepper.locator('.menu-count')).toHaveText('1');
  await expect(first).toHaveClass(/in-round/);
  // + has the same name as Add, so adding again is the same tap.
  await stepper.getByRole('button', { name: `Add ${name}`, exact: true }).click();
  await expect(stepper.locator('.menu-count')).toHaveText('2');
  await expect(page.locator('#bag .bag-row .stepper span')).toHaveText('2');
  for (const size of await stepper.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().width))) expect(size).toBeGreaterThanOrEqual(44);
  await stepper.getByRole('button', { name: `Take one ${name} off your round` }).click();
  await expect(stepper.locator('.menu-count')).toHaveText('1');
  await stepper.getByRole('button', { name: `Take one ${name} off your round` }).click();
  await expect(first.getByRole('button', { name: `Add ${name}`, exact: true })).toHaveText('Add');
  await expect(first).not.toHaveClass(/in-round/);
  await expect(page.locator('#bag .bag-row')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('checkout keeps the pay button on screen and offers only ways to pay that work here', async ({ page }) => {
  await page.setViewportSize(phone);
  await page.goto(address);
  await page.locator('.menu-card').first().getByRole('button', { name: /^Add / }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  const pay = page.locator('#pay-submit');
  // Without scrolling: the button is inside the screen, at its bottom edge, while the form runs on below.
  await expect(pay).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)).toBe(true);
  const box = await pay.boundingBox();
  expect(box.y + box.height).toBeGreaterThan(phone.height - 40);
  // The labelled simulation has no Square: one way to pay, nothing greyed out.
  await expect(page.locator('.pay-tile')).toHaveCount(1);
  await expect(page.locator('.pay-tile.is-off')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Pay with' })).not.toContainText(/Needs Square|Coming soon/);
  // It still places the order from there.
  await page.getByLabel('First name', { exact: true }).fill('Ada');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await pay.click();
  await expect(page.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
});

test('the guest sees color, number and last name, three plain steps, and no code word; the bartender claims in one tap', async ({ page }) => {
  await page.setViewportSize(phone);
  await page.goto(address);
  await page.locator('.menu-card').first().getByRole('button', { name: /^Add / }).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Ada');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.locator('#pay-submit').click();
  const hero = page.locator('.pickup-hero');
  await expect(hero.locator('.pickup-name')).toHaveText(/^(Blue|Green|Lilac|Coral|White) \d+$/);
  await expect(hero.locator('.pickup-guest')).toHaveText('Okafor');
  const [order] = app.service.listOrders({ venueId: 'oconnors', role: 'bartender', id: 'bartender-a' });
  // The word is still in the records, and nowhere on the guest's screen.
  expect(order.word).toBeTruthy();
  expect((await page.locator('body').innerText()).toLowerCase()).not.toContain(order.word.toLowerCase());
  const steps = hero.getByRole('list', { name: 'Order progress' });
  await expect(steps.getByRole('listitem')).toHaveText(['Sent', 'Being made', 'Ready']);
  await expect(steps.locator('[aria-current="step"]')).toHaveText('Sent');
  await expect(hero).toContainText('Card held, not charged');
  await expect(hero).not.toContainText(/Authorization|Capture/);

  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  expect((await page.locator('body').innerText()).toLowerCase()).not.toContain(order.word.toLowerCase());
  await page.getByRole('button', { name: /Claim$/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Check ID & claim' })).toBeVisible();
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  // One button: it says what the bartender confirms and what the guest pays.
  const press = dialog.getByRole('button', { name: /^ID checked · Charge \$\d+\.\d\d \(demo\)$/ });
  await expect(press).toBeVisible();
  await press.click();
  await expect.poll(() => app.service.listOrders({ venueId: 'oconnors', role: 'bartender', id: 'bartender-a' })[0].payment.state).toBe('capture_confirmed');
  expect(app.service.listOrders({ venueId: 'oconnors', role: 'bartender', id: 'bartender-a' })[0].ownerId).toBe('bartender-a');

  // The lanes at the bottom of the bartender's phone do not run into each other.
  const lanes = await page.locator('.lane-bar .lane').evaluateAll(nodes => nodes.map(node => {
    const label = node.querySelector('.lane-label, span');
    const box = node.getBoundingClientRect(); const text = label.getBoundingClientRect();
    return { left: box.left, right: box.right, textLeft: text.left, textRight: text.right };
  }));
  expect(lanes.length).toBeGreaterThanOrEqual(4);
  for (const [index, lane] of lanes.entries()) {
    expect(lane.textLeft).toBeGreaterThanOrEqual(lane.left - 0.5);
    expect(lane.textRight).toBeLessThanOrEqual(lane.right + 0.5);
    if (index) expect(lane.left).toBeGreaterThanOrEqual(lanes[index - 1].right - 0.5);
  }
});
