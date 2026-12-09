import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { RoundsService } from '../src/domain.mjs';
import { prototypeCatalog } from '../src/catalog.mjs';
import { ToastClient } from '../src/bridge/toast/client.mjs';
import { createToastAdapter } from '../src/bridge/toast/adapter.mjs';
import { SIMULATED_ROUNDS_PAYMENT_GUID, SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from '../src/bridge/toast/simulator.mjs';

const venueId = 'small-victories';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const order = (items, tipBps = 0) => ({ items, tipBps, customerName: 'Jamie Test', idempotencyKey: randomUUID() });

function setup(t, { withToast = true } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-catalog-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const toastSim = new ToastSimulator(join(folder, 'toast.sqlite'));
  const toast = withToast ? createToastAdapter(new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl: (url, init) => toastSim.fetch(url, init) })) : null;
  const services = [];
  const open = () => { const service = new RoundsService({ ...paths, toast }); services.push(service); return service; };
  t.after(() => { for (const service of services) service.close(); toastSim.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service: open(), open, paths, toastSim };
}

async function publishToast(service) {
  const { id, diff } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  return diff;
}

const toastItem = (service, name) => service.menuSource(manager).items.find((item) => item.name === name);

test('prototype catalog seeds and existing pricing is unchanged', async (t) => {
  const { service } = setup(t);
  assert.equal(service.catalog(venueId).length, prototypeCatalog.length);
  assert.equal(service.catalog('other-venue').length, 0);
  const placed = await service.checkout(customer, order([{ itemId: 'm0', quantity: 2 }], 2000));
  assert.equal(placed.money.subtotal, 3200);
  assert.equal(placed.money.tax, 200);
  assert.equal(service.config(venueId).taxBps, 625);
  assert.equal(service.config(venueId).posRoute, 'simulator');
  assert.equal(service.config(venueId).timeZone, 'America/New_York');
  assert.equal(service.config(venueId).closeoutHour, 4);
  assert.equal(service.menuSource(manager).source, 'prototype');
});

test('venue tax rate drives checkout', async (t) => {
  const { service } = setup(t);
  assert.equal(service.updateConfig(manager, { timeZone: 'America/Chicago', closeoutHour: 3, roundsPaymentGuid: null }).timeZone, 'America/Chicago');
  assert.equal(service.updateConfig(manager, { taxBps: 700 }).taxBps, 700);
  assert.equal((await service.checkout(customer, order([{ itemId: 'm0', quantity: 2 }]))).money.tax, 224);
  assert.throws(() => service.updateConfig(manager, { taxBps: 2600 }), code('invalid_configuration'));
  assert.throws(() => service.updateConfig(manager, { taxBps: 7.5 }), code('invalid_configuration'));
  assert.throws(() => service.updateConfig(manager, { timeZone: 'Mars/Olympus' }), code('invalid_configuration'));
  assert.throws(() => service.updateConfig(manager, { closeoutHour: 24 }), code('invalid_configuration'));
  assert.throws(() => service.updateConfig(manager, { roundsPaymentGuid: 'not a guid!' }), code('invalid_configuration'));
  // With a round open, the business day stays put (see closeout-service.test.mjs).
  assert.throws(() => service.updateConfig(manager, { timeZone: 'America/Denver' }), code('business_day_change_blocked'));
});

test('import produces a reviewable diff and publishes nothing until approved', async (t) => {
  const { service } = setup(t);
  const before = service.catalog(venueId);
  const { id, diff } = await service.importMenu(manager);
  assert.ok(diff.added.length > 100);
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.config, { timeZone: 'America/New_York', closeoutHour: 4, roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID });
  assert.deepEqual(service.catalog(venueId), before);
  assert.equal(service.menuSource(manager).pendingImport.id, id);
  const published = service.publishMenuImport(manager, id);
  assert.deepEqual(published, []);
  assert.equal(service.catalog(venueId).length, 0, 'Toast items start disabled and prototype items are retired');
  const source = service.menuSource(manager);
  assert.equal(source.source, 'toast');
  assert.equal(source.pendingImport, null);
  assert.ok(source.lastPublishedAt >= source.lastImportAt);
  assert.equal(service.config(venueId).roundsPaymentGuid, SIMULATED_ROUNDS_PAYMENT_GUID);
  assert.throws(() => service.publishMenuImport(manager, id), code('import_not_pending'));
  assert.throws(() => service.setItemEnabled(manager, { itemId: 'm0', enabled: true }), code('item_blocked'));
});

test('enabling Toast drinks exposes Toast prices and snapshots the GUID', async (t) => {
  const { service, paths } = setup(t);
  await publishToast(service);
  const espresso = toastItem(service, 'THE Espresso Marini');
  assert.equal(espresso.enabled, false);
  const menu = service.setItemEnabled(manager, { itemId: espresso.itemId, enabled: true });
  assert.deepEqual(menu.map((item) => [item.name, item.price, item.externalId, item.source]),
    [['THE Espresso Marini', 1700, espresso.externalId, 'toast']]);
  const placed = await service.checkout(customer, order([{ itemId: espresso.itemId, quantity: 1 }]));
  assert.equal(placed.items[0].unitPrice, 1700);
  assert.equal(placed.items[0].externalItemId, espresso.externalId);
  const raw = new DatabaseSync(paths.dbPath);
  try {
    assert.throws(() => raw.prepare('UPDATE order_lines SET external_item_id = ? WHERE order_id = ?').run('other', placed.id), /price snapshot is immutable/);
  } finally {
    raw.close();
  }
});

test('blocked items cannot be enabled', async (t) => {
  const { service } = setup(t);
  const diff = await publishToast(service);
  const reasons = new Map(diff.blocked.map((item) => [item.name, item.reason]));
  assert.equal(reasons.get('Boulevardier'), 'time_based_price');
  assert.equal(reasons.get('Pando’s Pickle-tini'), 'required_modifiers');
  assert.equal(reasons.get('Athletic IPA'), 'tax_rate_differs');
  for (const name of ['Boulevardier', 'Pando’s Pickle-tini', 'Athletic IPA']) {
    const item = toastItem(service, name);
    assert.equal(item.blockedReason, reasons.get(name));
    assert.throws(() => service.setItemEnabled(manager, { itemId: item.itemId, enabled: true }), code('item_blocked'));
  }
});

test('prep seconds are estimated and editable', async (t) => {
  const { service } = setup(t);
  await publishToast(service);
  const can = toastItem(service, 'Miller Lite · can');
  assert.equal(can.prepSeconds, 20);
  assert.equal(can.prepSource, 'estimated');
  assert.throws(() => service.setItemPrepSeconds(manager, { itemId: can.itemId, seconds: 5 }), code('invalid_configuration'));
  service.setItemPrepSeconds(manager, { itemId: can.itemId, seconds: 30 });
  assert.equal(toastItem(service, 'Miller Lite · can').prepSeconds, 30);
});

test('price change needs a new publish', async (t) => {
  const { service, toastSim } = setup(t);
  await publishToast(service);
  const negroni = toastItem(service, 'Negroni');
  service.setItemEnabled(manager, { itemId: negroni.itemId, enabled: true });
  toastSim.setItemPrice(negroni.externalId, 1500);
  const { id, diff } = await service.importMenu(manager);
  assert.deepEqual(diff.changed, [{ externalId: negroni.externalId, name: 'Negroni', field: 'price', from: 1400, to: 1500 }]);
  assert.deepEqual(diff.added, []);
  assert.equal(service.catalog(venueId)[0].price, 1400);
  const before = await service.checkout(customer, order([{ itemId: negroni.itemId, quantity: 1 }]));
  service.publishMenuImport(manager, id);
  assert.equal(service.catalog(venueId)[0].price, 1500, 'the item stays enabled with the approved new price');
  assert.equal(service.getOrder(customer, before.id).items[0].unitPrice, 1400);
});

test('non-managers cannot import, publish or edit the menu', async (t) => {
  const { service } = setup(t);
  await assert.rejects(service.importMenu(bartender), code('forbidden'));
  const { id } = await service.importMenu(manager);
  assert.throws(() => service.publishMenuImport(bartender, id), code('forbidden'));
  assert.throws(() => service.setItemEnabled(bartender, { itemId: 'm0', enabled: false }), code('forbidden'));
  assert.throws(() => service.menuSource(customer), code('forbidden'));
  assert.throws(() => service.publishMenuImport({ ...manager, venueId: 'other-venue' }, id), code('import_not_found'));
});

test('import without a Toast connection is refused', async (t) => {
  const { service } = setup(t, { withToast: false });
  await assert.rejects(service.importMenu(manager), code('toast_unavailable'));
});

test('migration from the previous schema', async (t) => {
  const { service, open, paths } = setup(t);
  service.close();
  const raw = new DatabaseSync(paths.dbPath);
  raw.exec(`DROP TRIGGER immutable_line_snapshot;
    ALTER TABLE order_lines DROP COLUMN external_item_id;
    CREATE TRIGGER immutable_line_snapshot BEFORE UPDATE OF id, order_id, position, item_id, name, unit_price, prep_seconds, modifier ON order_lines
      BEGIN SELECT RAISE(ABORT, 'price snapshot is immutable'); END;
    DROP TABLE catalog_items; DROP TABLE catalog_imports;
    ALTER TABLE venue_config DROP COLUMN pos_route; ALTER TABLE venue_config DROP COLUMN tax_bps; ALTER TABLE venue_config DROP COLUMN time_zone;
    ALTER TABLE venue_config DROP COLUMN closeout_hour; ALTER TABLE venue_config DROP COLUMN rounds_payment_guid;`);
  raw.close();
  const reopened = open();
  assert.equal(reopened.catalog(venueId).length, prototypeCatalog.length);
  assert.equal(reopened.config(venueId).taxBps, 625);
  assert.equal((await reopened.checkout(customer, order([{ itemId: 'm0', quantity: 1 }]))).items[0].externalItemId, null);
});

test('items hidden from the Toast register are blocked', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-catalog-hidden-'));
  const toastSim = new ToastSimulator(join(folder, 'toast.sqlite'));
  const fetchImpl = async (url, init) => {
    const response = await toastSim.fetch(url, init);
    if (!new URL(url).pathname.endsWith('/menus/v2/menus')) return response;
    const body = await response.json();
    const hide = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.name === 'THE Espresso Marini' && Array.isArray(node.visibility)) node.visibility = ['TOAST_ONLINE_ORDERING'];
      Object.values(node).forEach(hide);
    };
    hide(body);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'),
    toast: createToastAdapter(new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl })) });
  t.after(() => { service.close(); toastSim.close(); rmSync(folder, { recursive: true, force: true }); });
  const { id, diff } = await service.importMenu(manager);
  assert.ok(diff.blocked.some((item) => item.name === 'THE Espresso Marini' && item.reason === 'hidden_on_pos'));
  service.publishMenuImport(manager, id);
  const espresso = toastItem(service, 'THE Espresso Marini');
  assert.equal(espresso.blockedReason, 'hidden_on_pos');
  assert.throws(() => service.setItemEnabled(manager, { itemId: espresso.itemId, enabled: true }), (error) => error.code === 'item_blocked');
});

test('Popular leads with quick mixed drinks, then cans from the cooler, then a few cocktails, and survives a Toast import', async (t) => {
  const { service } = setup(t);
  const popular = (items) => items.filter((item) => item.popular).sort((a, b) => a.popular.rank - b.popular.rank);
  const before = popular(service.catalog(venueId));
  const names = before.map((item) => item.name);
  for (const name of ['Rum & Coke', 'Whiskey & Coke', 'Vodka cranberry', 'Vodka soda', 'Gin & tonic', 'Miller Lite · can', 'Margarita']) assert.ok(names.includes(name), name);
  const sections = [...new Set(before.map((item) => item.popular.section))];
  assert.deepEqual(sections, ['Quick mixed drinks', 'Cans from the cooler', 'Popular cocktails']);
  // Every mixed drink and can is on the bar's fast list before any cocktail.
  const firstCocktail = before.findIndex((item) => item.popular.section === 'Popular cocktails');
  assert.ok(before.slice(0, firstCocktail).every((item) => item.prepSeconds <= 12), 'fast drinks first');
  assert.ok(before.every((item) => item.available && !item.requiredModifier));
  // A non-popular item carries no rank.
  assert.equal(service.catalog(venueId).find((item) => item.name === 'Sazerac').popular, null);
  // The same list applies to the menu imported from (simulated) Toast once those drinks are offered.
  const { id } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  for (const item of service.menuSource(manager).items) {
    if (names.includes(item.name)) try { service.setItemEnabled(manager, { itemId: item.itemId, enabled: true }); } catch { /* blocked items stay off */ }
  }
  assert.ok(popular(service.catalog(venueId)).length >= names.length - 2);
});
