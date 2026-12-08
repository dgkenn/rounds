import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { RoundsService } from '../src/domain.mjs';
import { ToastClient } from '../src/bridge/toast/client.mjs';
import { createToastAdapter } from '../src/bridge/toast/adapter.mjs';
import { SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from '../src/bridge/toast/simulator.mjs';

const venueId = 'small-victories';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const request = (itemId = 'm0') => ({ items: [{ itemId, quantity: 1 }], tipBps: 2000, customerName: 'Jamie Test', idempotencyKey: randomUUID() });

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-route-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const toastSim = new ToastSimulator(join(folder, 'toast.sqlite'));
  const toast = createToastAdapter(new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl: (url, init) => toastSim.fetch(url, init) }));
  const service = new RoundsService({ ...paths, toast });
  t.after(() => { service.close(); toastSim.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service, paths };
}

// Publish the simulated Toast menu, offer one drink and switch the venue to the nightly close-out route.
async function toastVenue(service) {
  const { id } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  const item = service.menuSource(manager).items.find((entry) => entry.name === 'THE Espresso Marini');
  service.setItemEnabled(manager, { itemId: item.itemId, enabled: true });
  service.updateConfig(manager, { posRoute: 'toast_closeout' });
  return item.itemId;
}

async function claimed(service, itemId = 'm0') {
  const placed = await service.checkout(customer, request(itemId));
  return await service.claim(bartender, placed.id, { version: placed.version, eligible: true });
}

test('claim stamps the business date at capture request', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T08:58:00Z') });
  const { service, paths } = setup(t);
  const order = await claimed(service);
  assert.equal(order.businessDate, '2026-12-08', '03:58 belongs to the previous night');
  assert.equal(order.payment.state, 'capture_confirmed');
  const raw = new DatabaseSync(paths.dbPath);
  try {
    assert.throws(() => raw.prepare('UPDATE orders SET business_date = ? WHERE id = ?').run('2026-12-09', order.id), /business date is immutable/);
  } finally {
    raw.close();
  }
  t.mock.timers.setTime(Date.parse('2026-12-09T09:05:00Z'));
  const refunded = await service.refund(manager, order.id, { version: order.version, amount: 100, idempotencyKey: randomUUID() });
  assert.equal(refunded.businessDate, '2026-12-08', 'the sale keeps its date when refunded later');
  assert.equal(service.refundsFor(manager, order.id)[0].businessDate, '2026-12-09', 'the refund gets its own date');
});

test('toast_closeout skips the per-order outbox', async (t) => {
  const { service } = setup(t);
  const order = await claimed(service, await toastVenue(service));
  assert.equal(order.items[0].externalItemId !== null, true);
  await service.tick({ force: true });
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind.startsWith('pos_')).length, 0);
  assert.equal(service.getOrder(manager, order.id).pos.state, 'closeout_pending');
  const refunded = await service.refund(manager, order.id, { version: service.getOrder(manager, order.id).version, amount: 100, idempotencyKey: randomUUID() });
  assert.equal(refunded.pos.state, 'closeout_pending');
  const { reconciliation } = await service.reconcile(manager);
  assert.deepEqual(reconciliation.filter((finding) => finding.severity === 'error'), []);
  assert.equal(service.dashboard(manager).outbox.length, 0);
});

test('route changes are refused mid-night and unsupported routes are refused', async (t) => {
  const { service } = setup(t);
  const order = await claimed(service);
  assert.throws(() => service.updateConfig(manager, { posRoute: 'toast_closeout' }), code('route_change_blocked'));
  assert.throws(() => service.updateConfig(manager, { posRoute: 'checkmate' }), code('route_unsupported'));
  assert.throws(() => service.updateConfig(manager, { posRoute: 'toast_direct' }), code('route_unsupported'));
  assert.throws(() => service.updateConfig(manager, { posRoute: 'carrier_pigeon' }), code('invalid_configuration'));
  assert.equal(service.updateConfig(manager, { posRoute: 'simulator' }).posRoute, 'simulator', 'an unchanged route is not a change');
  assert.equal(order.pos.state, 'pending');
});

test('an open unclaimed order also blocks a route change, and the change is recorded', async (t) => {
  const { service } = setup(t);
  const placed = await service.checkout(customer, request());
  assert.throws(() => service.updateConfig(manager, { posRoute: 'toast_closeout' }), code('route_change_blocked'));
  await service.cancel(customer, placed.id, { version: placed.version });
  service.updateConfig(manager, { posRoute: 'toast_closeout' });
  const event = service.dashboard(manager).events.find((entry) => entry.type === 'venue.pos_route_changed');
  assert.deepEqual(event.detail, { from: 'simulator', to: 'toast_closeout' });
});

test('toast_closeout venues sell only items mapped to a Toast item', async (t) => {
  const { service } = setup(t);
  service.updateConfig(manager, { posRoute: 'toast_closeout' });
  await assert.rejects(async () => service.checkout(customer, request()), code('item_unavailable'));
});
