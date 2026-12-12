// The look pass of 2026-12-12 (user: "Do all") and the recomposed QR ticket (user: "make the customer QR code screen
// more aesthetic"). These check the parts that are behaviour or structure: the glass on each row, the flight and the
// count tick and that reduced motion stops them, the ticket's two halves and notches, the header stepping back, the
// colour roles of selected things, and that nothing overflows a phone.
import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../../src/server.mjs';

let app, address, directory;
test.beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rounds-look-'));
  app = await createApplication({ dataDir: directory, workerInterval: 1000 });
  address = await app.listen(0);
});
test.afterEach(async () => { await app?.close(); if (directory) await rm(directory, { recursive: true, force: true }); });

const phone = { width: 390, height: 844 };
const noSideScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const firstAdd = page => page.getByRole('button', { name: /^Add (?!.*to the tab)/ }).first();

test('every drink has its glass, beer in amber; adding one flies to the round and ticks the count', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize(phone);
  await page.goto(address);
  await firstAdd(page).waitFor();
  await page.getByRole('button', { name: 'All', exact: true }).click();

  // One drawing per row, hidden from screen readers, and no row is pushed off the side by it.
  const rows = await page.locator('.menu-card').count();
  expect(rows).toBeGreaterThan(10);
  await expect(page.locator('.menu-card > .glass[aria-hidden="true"]')).toHaveCount(rows);
  expect(await noSideScroll(page)).toBe(true);
  // A can is drawn as a can, in the sign's amber; a mixed drink as a highball in pink.
  const tube = node => getComputedStyle(node).color;
  await page.getByRole('button', { name: 'Mixed drinks', exact: true }).click();
  const highball = page.locator('.menu-card', { hasText: 'Vodka soda' }).first().locator('.glass');
  await expect(highball).toHaveClass(/glass-highball/);
  const pink = await highball.evaluate(tube);
  await page.getByRole('button', { name: 'Cans', exact: true }).click();
  const can = page.locator('.menu-card', { hasText: 'Miller Lite' }).first().locator('.glass');
  await expect(can).toHaveClass(/glass-can/);
  await expect(can).toHaveClass(/glass-beer/);
  expect(await can.evaluate(tube)).not.toBe(pink);
  // Nothing is filtered: the glow is three strokes of the same path.
  expect(await can.evaluate(node => [getComputedStyle(node).filter, node.querySelectorAll('svg > g').length])).toEqual(['none', 3]);

  // The flight starts at the tap and cleans up after itself; the count ticks once.
  await page.getByRole('button', { name: 'Popular', exact: true }).click();
  await firstAdd(page).click();
  await expect(page.locator('.fly-dot')).toHaveCount(1);
  await expect(page.locator('.menu-count[data-fx]')).toHaveCount(1);
  await expect(page.locator('.fly-dot')).toHaveCount(0);
  await expect(page.locator('.menu-card.in-round')).toHaveCount(1);
  // A later redraw does not tick the count again.
  await page.waitForTimeout(600);
  await page.getByRole('searchbox').first().fill('a');
  await expect(page.locator('.menu-count').first()).toBeVisible();
  await expect(page.locator('.menu-count[data-fx]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('reduced motion: no flight, and sheets and counts do not animate', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize(phone);
  await page.goto(address);
  await firstAdd(page).waitFor();
  await page.evaluate(() => { window.dots = 0; new MutationObserver(list => { for (const one of list) for (const node of one.addedNodes) if (node.classList?.contains('fly-dot')) window.dots += 1; }).observe(document.body, { childList: true }); });
  await firstAdd(page).click();
  await expect(page.locator('.menu-card.in-round')).toHaveCount(1);
  expect(await page.evaluate(() => window.dots)).toBe(0);
  expect(await page.locator('.menu-count').first().evaluate(node => getComputedStyle(node).animationName)).toBe('none');
  await page.getByRole('button', { name: 'Bartender', exact: true }).click();
  await page.getByRole('button', { name: /History/ }).first().click();
  expect(await page.locator('#dialog').evaluate(node => getComputedStyle(node).animationName)).toBe('none');
});

test('the QR ticket: bar and drinks across the top, the code on its card, number and name, a tear line, then the status', async ({ page }) => {
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize(phone);
  await page.goto(address);
  await firstAdd(page).click();
  await page.getByRole('button', { name: 'Check out your round' }).click();
  await page.getByLabel('First name', { exact: true }).fill('Maya');
  await page.getByLabel('Last name', { exact: true }).fill('Okafor');
  await page.getByRole('button', { name: /^Place demo order · / }).click();

  const ticket = page.locator('.pickup-hero.is-ticket');
  await expect(ticket.getByRole('img', { name: 'Pickup QR for the bartender' })).toBeVisible();
  // Top half, in order: whose bar and how much, the instruction, the code, how to enlarge it, the number and name.
  const main = ticket.locator('.ticket-main');
  await expect(main.locator('.ticket-head')).toHaveText(/O’Connor’s\s*1 drink/);
  expect(await main.evaluate(node => [...node.children].map(child => child.className.split(' ')[0]))).toEqual(['ticket-head', 'pickup-label', 'qr-box', 'qr-hint', 'ticket-id']);
  await expect(main.locator('.ticket-id')).toHaveText(/^[A-Z][a-z]+ \d+\s*Okafor$/);
  // Bottom half: progress, status, the charge, then the small print. The spoken fallback is still there.
  const stub = ticket.locator('.ticket-stub');
  await expect(stub.getByRole('list', { name: 'Order progress' })).toBeVisible();
  await expect(stub.getByText('Waiting for a bartender')).toBeVisible();
  await expect(stub.getByText('Card held, not charged')).toBeVisible();
  await expect(stub.locator('.pickup-fallback')).toContainText(/Tell the bartender your last name and [A-Z][a-z]+ \d+\./);
  const tops = await stub.evaluate(node => ['.order-steps', '.pickup-status', '.pickup-lead', '.pickup-fallback', '.button-row'].map(part => node.querySelector(part).getBoundingClientRect().top));
  expect(tops).toEqual([...tops].sort((a, b) => a - b));

  // The halves meet at a tear line, and each has a notch cut from both sides there.
  const shape = await ticket.evaluate(node => {
    const [top, bottom] = [node.querySelector('.ticket-main'), node.querySelector('.ticket-stub')].map(part => ({ box: part.getBoundingClientRect(), mask: getComputedStyle(part).maskImage || getComputedStyle(part).webkitMaskImage }));
    return { gap: Math.abs(bottom.box.top - top.box.bottom), masks: [top.mask, bottom.mask], clip: getComputedStyle(node).backgroundClip, tear: getComputedStyle(node.querySelector('.ticket-stub'), '::before').borderTopStyle };
  });
  expect(shape.gap).toBeLessThan(1);
  for (const mask of shape.masks) expect(mask.match(/radial-gradient/g)).toHaveLength(2);
  expect(shape.clip).toBe('content-box');
  expect(shape.tear).toBe('dashed');
  // The code is big enough to scan and sits in the middle; the cancel button is still a full-size tap.
  const [qr, card] = await Promise.all([ticket.locator('.qr-box').boundingBox(), ticket.boundingBox()]);
  expect(qr.width).toBeGreaterThanOrEqual(240);
  expect(Math.abs((qr.x + qr.width / 2) - (card.x + card.width / 2))).toBeLessThan(2);
  expect((await ticket.getByRole('button', { name: 'Cancel order' }).boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect(await noSideScroll(page)).toBe(true);

  // Enlarged, the code keeps the ticket's colour under it.
  const fill = await ticket.evaluate(node => getComputedStyle(node).backgroundColor);
  await ticket.locator('.qr-box').click();
  const band = page.locator('dialog[open] .qr-full-id');
  await expect(band).toHaveText(/^[A-Z][a-z]+ \d+\s*Okafor$/);
  expect(await band.evaluate(node => getComputedStyle(node).backgroundColor)).toBe(fill);
  expect(errors).toEqual([]);
});

test('colour roles and the header: selected things are white, a chosen tip is gold, the header is glass and steps back on scroll', async ({ page }) => {
  await page.setViewportSize(phone);
  await page.goto(address);
  await firstAdd(page).waitFor();
  const rgb = (locator, property = 'backgroundColor') => locator.evaluate((node, name) => getComputedStyle(node)[name], property);
  // The selected category is a white pill; the action that moves the guest forward is the only cyan fill.
  expect(await rgb(page.getByRole('button', { name: 'Popular', exact: true }))).toBe('rgb(238, 242, 255)');
  await firstAdd(page).click();
  const checkout = page.getByRole('button', { name: 'Check out your round' });
  expect(await rgb(checkout, 'backgroundImage')).toContain('linear-gradient');
  // The header is a sheet of glass with nothing filled in itself, and it steps back once the page is scrolled.
  expect(await page.locator('.topbar').evaluate(node => { const glass = getComputedStyle(node, '::before'); return glass.backdropFilter || glass.webkitBackdropFilter; })).toContain('blur');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.mouse.wheel(0, 600);
  await expect(page.locator('body')).toHaveClass(/scrolled/);
  await page.mouse.wheel(0, -2000);
  await expect(page.locator('body')).not.toHaveClass(/scrolled/);
  // A chosen tip is gold; the others are not.
  await checkout.click();
  const chosen = page.locator('.tip-grid .category.selected');
  expect(await rgb(chosen)).toBe('rgb(246, 198, 103)');
  expect(await rgb(page.locator('.tip-grid .category:not(.selected)').first())).not.toBe('rgb(246, 198, 103)');
  expect(await noSideScroll(page)).toBe(true);
});

test('the bar has its own face on the menu: the same hue every time, an initial on a coaster, and no extra height', async ({ page }) => {
  await page.setViewportSize(phone);
  await page.goto(address);
  await firstAdd(page).waitFor();
  const bar = page.locator('.venue-bar');
  const face = () => bar.evaluate(node => ({ hue: node.style.getPropertyValue('--bar-hue'), art: getComputedStyle(node, '::before').backgroundImage.includes('data:image/svg+xml'), height: node.getBoundingClientRect().height }));
  const first = await face();
  expect(Number(first.hue)).toBeGreaterThanOrEqual(0);
  expect(first.art).toBe(true);
  expect(first.height).toBeLessThanOrEqual(56);
  await expect(bar.locator('.venue-coaster')).toHaveText('O');
  await expect(bar.locator('.venue-coaster')).toHaveAttribute('aria-hidden', 'true');
  await page.reload();
  await firstAdd(page).waitFor();
  expect((await face()).hue).toBe(first.hue);
});
