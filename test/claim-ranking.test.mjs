import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoundsService } from '../src/domain.mjs';
import { rankWaiting, rankingDefaults } from '../src/claim-ranking.mjs';
import { createApplication } from '../src/server.mjs';

// "Rounds to claim" order: docs/superpowers/specs/2026-12-11-claim-ranking-design.md.
const minute = 60 * 1000;
const venueId = 'oconnors';
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const guest = (id, venue = venueId) => ({ venueId: venue, id, role: 'customer' });
const code = (expected) => (error) => error.code === expected;
const order = (tipBps = 2000, name = 'Jamie Test') => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps, customerName: name, idempotencyKey: randomUUID() });
const order_ = (id, minutesAgo, extra = {}) => ({ id, createdAt: 100 * minute - minutesAgo * minute, tipBps: 2000, vip: false, ...extra });
const ids = (ranked) => [...ranked.entries()].sort((a, b) => a[1].position - b[1].position).map(([id]) => id);

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-ranking-'));
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return service;
}

test('ranking: first come, first served, with a capped head start for VIPs and big tippers', () => {
  // Waited 8, 6, 4 and 1 minutes. The VIP (5 min head start) counts as 9, the big tipper (2 min) as 6 (tie: earlier wins).
  const waiting = [order_('long', 8), order_('mid', 6), order_('vip', 4, { vip: true }), order_('tip', 1, { tipBps: 3000 })];
  const ranked = rankWaiting(waiting, rankingDefaults);
  assert.deepEqual(ids(ranked), ['vip', 'long', 'mid', 'tip']);
  assert.deepEqual(ranked.get('vip'), { position: 1, headStartMinutes: 5, reasons: ['vip'] });
  assert.deepEqual(ranked.get('tip').reasons, ['big-tip']);
  assert.deepEqual(ranked.get('long').reasons, []);
  // Nobody is skipped forever: someone who has waited longer than the head start beyond a VIP stays ahead.
  assert.deepEqual(ids(rankWaiting([order_('vip', 0, { vip: true, tipBps: 5000 }), order_('patient', 7.01)], rankingDefaults)), ['patient', 'vip']);
  // Head starts add up, and the tip threshold is the manager's.
  const both = rankWaiting([order_('both', 0, { vip: true, tipBps: 2500 })], rankingDefaults).get('both');
  assert.deepEqual(both, { position: 1, headStartMinutes: 7, reasons: ['vip', 'big-tip'] });
  assert.deepEqual(rankWaiting([order_('t', 0, { tipBps: 2500 })], { ...rankingDefaults, bigTipBps: 3000 }).get('t').reasons, []);
  // First come, first served ignores both.
  assert.deepEqual(ids(rankWaiting(waiting, { ...rankingDefaults, claimRanking: 'fifo' })), ['long', 'mid', 'vip', 'tip']);
  assert.deepEqual(ids(rankWaiting(waiting, { ...rankingDefaults, vipHeadStart: 0, tipHeadStart: 0 })), ['long', 'mid', 'vip', 'tip']);
});

test('VIPs are marked by a manager, per bar, only for guests who ordered there; staff lists carry the rank, guests never do', async (t) => {
  const service = setup(t);
  const first = await service.checkout(guest('guest-first'), order(1800, 'First Guest'));
  const big = await service.checkout(guest('guest-big'), order(3000, 'Big Tipper'));
  const regular = await service.checkout(guest('guest-vip'), order(1800, 'Vip Guest'));
  await service.checkout(guest('guest-elsewhere', 'fitzpatricks'), order(1800, 'Other Bar'));

  const rank = () => service.listOrders(bartender).filter((entry) => entry.queue).sort((a, b) => a.queue.position - b.queue.position);
  assert.deepEqual(rank().map((entry) => entry.id), [big.id, first.id, regular.id], 'a big tip gets a head start');

  assert.throws(() => service.markVip(bartender, { customerId: 'guest-vip', vip: true }), code('forbidden'));
  assert.throws(() => service.markVip(manager, { customerId: 'guest-elsewhere', vip: true }), code('guest_not_found'), 'never ordered here');
  assert.throws(() => service.markVip(manager, { customerId: 'nobody', vip: true }), code('guest_not_found'));
  assert.throws(() => service.markVip(manager, { customerId: 'guest-vip', vip: 'yes' }), code('invalid_vip'));
  const marked = service.markVip(manager, { customerId: 'guest-vip', vip: true });
  assert.deepEqual(marked.vips.map((entry) => [entry.customerId, entry.name]), [['guest-vip', 'Vip Guest']]);
  assert.deepEqual(rank().map((entry) => [entry.id, entry.queue.reasons]), [[regular.id, ['vip']], [big.id, ['big-tip']], [first.id, []]]);
  assert.equal(service.listOrders(bartender).find((entry) => entry.id === regular.id).vip, true);
  assert.deepEqual(service.dashboard(manager).vips.map((entry) => entry.customerId), ['guest-vip']);

  // Per bar: the same guest at Fitzpatrick’s is nobody special, and Fitzpatrick’s manager sees no VIPs.
  await service.checkout(guest('guest-vip', 'fitzpatricks'), order(1800, 'Vip Guest'));
  const there = service.listOrders({ venueId: 'fitzpatricks', id: 'bartender-a', role: 'bartender' });
  assert.ok(there.every((entry) => entry.vip === false && entry.queue.reasons.length === 0));
  assert.deepEqual(service.dashboard({ venueId: 'fitzpatricks', id: 'manager-a', role: 'manager' }).vips, []);

  // Guests see neither their rank nor the flag.
  const own = service.listOrders(guest('guest-vip'));
  assert.ok(own.length > 0 && own.every((entry) => !('queue' in entry) && !('vip' in entry)));

  // The manager's settings drive it, and are validated like every other setting.
  service.updateConfig(manager, { claimRanking: 'fifo' });
  assert.deepEqual(rank().map((entry) => entry.id), [first.id, big.id, regular.id]);
  assert.throws(() => service.updateConfig(manager, { vipHeadStart: 16 }), code('invalid_configuration'));
  assert.throws(() => service.updateConfig(manager, { claimRanking: 'tips' }), code('invalid_configuration'));
  assert.throws(() => service.updateConfig(manager, { bigTipBps: 1000 }), code('invalid_configuration'));
  const config = service.updateConfig(manager, { claimRanking: 'smart', vipHeadStart: 0, tipHeadStart: 10, bigTipBps: 1500 });
  assert.deepEqual([config.claimRanking, config.vipHeadStart, config.tipHeadStart, config.bigTipBps], ['smart', 0, 10, 1500]);

  // Unmarking is journaled too; a claimed order drops out of the ranking.
  assert.deepEqual(service.markVip(manager, { customerId: 'guest-vip', vip: false }).vips, []);
  const types = service.dashboard(manager).events.map((event) => event.type);
  assert.ok(types.includes('guest.vip_marked') && types.includes('guest.vip_unmarked'));
  await service.claim(bartender, big.id, { version: big.version, eligible: true, claimToken: big.claimToken });
  assert.equal(service.listOrders(bartender).find((entry) => entry.id === big.id).queue, undefined);

  // A deleted account leaves no VIP mark behind.
  service.markVip(manager, { customerId: 'guest-first', vip: true });
  service.forgetPerson('guest-first');
  assert.deepEqual(service.dashboard(manager).vips, []);
});

test('HTTP: a manager marks a VIP; a bartender cannot', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-ranking-http-'));
  const app = await createApplication({ dataDir: folder, workerInterval: 60000 });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(folder, { recursive: true, force: true }); });
  const session = async (role) => (await (await fetch(`${url}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role, venueId }) })).json()).data;
  const call = (who, path, body) => fetch(`${url}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-rounds-session': who.token },
    ...(body && { body: JSON.stringify(body) }) });
  const customer = await session('customer');
  const placed = await call(customer, '/api/orders', order(1800, 'Http Guest'));
  assert.equal(placed.status, 201);
  const customerId = customer.actor.id;
  assert.equal((await call(await session('bartender'), '/api/vips', { customerId, vip: true })).status, 403);
  const marked = await call(await session('manager'), '/api/vips', { customerId, vip: true });
  assert.equal(marked.status, 200);
  assert.deepEqual((await marked.json()).data.vips.map((entry) => entry.customerId), [customerId]);
});
