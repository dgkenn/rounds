import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { RoundsService } from '../src/domain.mjs';

// Undo a hand-off. Owner decision 2026-12-11 was a 2-minute window; the user then removed the clock (2026-12-11, later):
// a hand-off can be undone until its night ends, when "served" goes to the POS. Every undo is in the manager's log.
// docs/superpowers/specs/2026-12-11-bartender-app-strategy.md §8, invariants U1–U4.
const venueId = 'oconnors';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const otherBartender = { ...bartender, id: 'bartender-b' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
// Far enough ahead that the bar's business date (close-out hour) has moved on.
const nextNight = 30 * 3600_000;
const hours = 3 * 3600_000;

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-undo-'));
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  // The night's end is put twelve hours from now, so "three hours later" is the same night whenever the tests run.
  // With the default 4 AM close-out, U2 and U3 failed between 1 and 4 AM bar time (found 2026-12-12).
  const { timeZone } = service.config(venueId);
  const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(Date.now()));
  service.updateConfig(manager, { closeoutHour: (hourNow + 12) % 24 });
  return service;
}

async function served(service, who = bartender) {
  const placed = await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  let order = await service.claim(who, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  order = await service.prepare(who, order.id, { version: order.version, itemId: order.items[0].id, prepared: true });
  return service.serve(who, order.id, { version: order.version, eligible: true });
}

// Moves the clock forward without waiting: Date.now is replaced for the duration of fn.
async function later(ms, fn) {
  const real = Date.now;
  Date.now = () => real() + ms;
  try { return await fn(); } finally { Date.now = real; }
}

const posEffects = (service, kind) => service.simulator.effects(venueId).filter((effect) => effect.kind === kind);

test('U1/U4: undo puts a served round back to ready, changes no money, and writes its own event', async (t) => {
  const service = setup(t);
  const order = await served(service);
  const before = service.getOrder(manager, order.id);
  const ledger = service.dashboard(manager).metrics;
  const undone = await service.unserve(bartender, order.id, { version: order.version });
  assert.equal(undone.fulfillment, 'ready');
  assert.equal(undone.closedAt, null);
  assert.deepEqual(undone.payment, before.payment);
  assert.deepEqual(undone.money, before.money);
  assert.deepEqual(service.dashboard(manager).metrics, ledger);
  const events = service.orderEvents(manager, order.id).map((event) => event.type);
  assert.ok(events.includes('round_served'), 'the hand-off event stays');
  assert.equal(events.at(-1), 'round_unserved');
  const [unserved] = service.orderEvents(manager, order.id).filter((event) => event.type === 'round_unserved');
  assert.equal(unserved.actorId, 'bartender-a');
  assert.equal(typeof unserved.detail.secondsAfter, 'number');
  // The round can be handed off again, to the right guest.
  const again = await service.serve(bartender, order.id, { version: undone.version, eligible: true });
  assert.equal(again.fulfillment, 'served');
});

test('U2: any time that night (no clock), only by its bartender (or a manager), before the guest confirms, fenced by version', async (t) => {
  const service = setup(t);
  const order = await served(service);
  await assert.rejects(service.unserve(otherBartender, order.id, { version: order.version }), code('not_your_round'));
  await assert.rejects(service.unserve(customer, order.id, { version: order.version }), (error) => error.status === 403);
  await assert.rejects(service.unserve(bartender, order.id, { version: order.version - 1 }), code('stale_version'));
  // Three hours later is still the same night: no clock. A manager may undo anyone's hand-off.
  const byManager = await later(hours, () => service.unserve(manager, order.id, { version: order.version }));
  assert.equal(byManager.fulfillment, 'ready');
  // The next night, the hand-off stands.
  const old = await served(service);
  await assert.rejects(later(nextNight, () => service.unserve(manager, old.id, { version: old.version })), code('undo_window_closed'));

  const confirmed = await served(service);
  await service.confirm(customer, confirmed.id);
  const current = service.getOrder(manager, confirmed.id);
  await assert.rejects(service.unserve(bartender, confirmed.id, { version: current.version }), code('guest_confirmed'));

  const refunded = await served(service);
  const after = await service.refund(manager, refunded.id, { version: refunded.version, amount: 100, idempotencyKey: randomUUID() });
  await assert.rejects(service.unserve(bartender, refunded.id, { version: after.version }), code('undo_blocked'));

  // Not served: nothing to undo.
  const placed = await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, firstName: 'Sam', lastName: 'Lee', idempotencyKey: randomUUID() });
  await assert.rejects(service.unserve(manager, placed.id, { version: placed.version }), code('not_handed_off'));
});

test('U2: two devices undoing at once produce one winner', async (t) => {
  const service = setup(t);
  const order = await served(service);
  const results = await Promise.allSettled([
    service.unserve(bartender, order.id, { version: order.version }),
    service.unserve(manager, order.id, { version: order.version }),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.find((result) => result.status === 'rejected').reason.status, 409);
});

test('U3: the POS hand-off waits for the night to end, an undone round sends none, and a sent one is never undone', async (t) => {
  const service = setup(t);
  const order = await served(service);
  await service.tick({ force: true });
  assert.equal(posEffects(service, 'pos_serve').length, 0, 'held while it can still be undone');
  await later(hours, () => service.tick({ force: true }));
  assert.equal(posEffects(service, 'pos_serve').length, 0, 'held all night, while it can still be undone');
  const undone = await service.unserve(bartender, order.id, { version: order.version });
  await later(nextNight, () => service.tick({ force: true }));
  assert.equal(posEffects(service, 'pos_serve').length, 0, 'an undone hand-off never reaches the POS');

  const again = await service.serve(bartender, order.id, { version: undone.version, eligible: true });
  await later(nextNight, () => service.tick({ force: true }));
  assert.equal(posEffects(service, 'pos_serve').length, 1, 'sent once the night is over');
  await assert.rejects(service.unserve(manager, order.id, { version: again.version }), code('undo_window_closed'));

  // The guest confirming pickup ends it early, so the POS isn't kept waiting.
  const confirmed = await served(service);
  await service.confirm(customer, confirmed.id);
  await service.tick({ force: true });
  assert.equal(posEffects(service, 'pos_serve').length, 2);
});

test('U3: a refund the same night sends the hand-off before the refund, in order', async (t) => {
  const service = setup(t);
  const order = await served(service);
  await service.refund(manager, order.id, { version: order.version, amount: 100, idempotencyKey: randomUUID() });
  await service.tick({ force: true });
  const kinds = service.simulator.effects(venueId).filter((effect) => effect.kind.startsWith('pos_')).map((effect) => effect.kind);
  assert.deepEqual(kinds, ['pos_sale', 'pos_serve', 'pos_refund']);
});

// A round in an issued close-out is not undone: test/closeout-service.test.mjs (it needs the Toast simulator).

test('the manager sees every undo: who, which round, how long after the hand-off, and a count per bartender', async (t) => {
  const service = setup(t);
  const first = await served(service);
  await service.unserve(bartender, first.id, { version: first.version });
  const second = await served(service, otherBartender);
  await later(30_000, () => service.unserve(manager, second.id, { version: second.version }));
  const { undos } = service.dashboard(manager);
  assert.equal(undos.entries.length, 2);
  assert.deepEqual(undos.entries.map((entry) => entry.actorId).sort(), ['bartender-a', 'manager-a']);
  const late = undos.entries.find((entry) => entry.actorId === 'manager-a');
  assert.equal(late.servedBy, 'bartender-b');
  assert.ok(late.secondsAfter >= 30 && late.secondsAfter < 60);
  assert.equal(late.orderNumber, second.number);
  assert.deepEqual(undos.byActor, { 'bartender-a': 1, 'manager-a': 1 });
  assert.equal(late.kind, 'handoff');
  assert.equal(late.guest, 'Sam Okafor');
  assert.ok(late.drinks.length >= 1);
  assert.throws(() => service.dashboard(bartender), (error) => error.status === 403);
});

test('the log also has drinks marked not made after they were made: which drink, who made it, how long before', async (t) => {
  const service = setup(t);
  const placed = await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 2 }], tipBps: 2000, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  let order = await service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  order = await service.prepare(bartender, order.id, { version: order.version, itemId: order.items[0].id, prepared: true });
  await later(45_000, () => service.prepare(bartender, order.id, { version: order.version, itemId: order.items[0].id, prepared: false }));
  const [entry] = service.dashboard(manager).undos.entries;
  assert.equal(entry.kind, 'made');
  assert.equal(entry.actorId, 'bartender-a');
  assert.equal(entry.originalBy, 'bartender-a');
  assert.deepEqual(entry.drinks, [order.items[0].name]);
  assert.equal(entry.orderNumber, order.number);
  assert.ok(entry.secondsAfter >= 45 && entry.secondsAfter < 60);
  // Marking a drink made is not an undo.
  assert.equal(service.dashboard(manager).undos.entries.length, 1);
});

test('a bartender reads the timeline of their own rounds; another bartender\'s needs the grant', async (t) => {
  const service = setup(t);
  const order = await served(service);
  const timeline = service.orderEvents(bartender, order.id);
  assert.deepEqual(timeline.map((event) => event.type).filter((type) => ['round_claimed', 'round_served'].includes(type) || type.startsWith('capture')).length > 0, true);
  assert.ok(timeline.every((event) => typeof event.at === 'number' && typeof event.actorId === 'string'));
  assert.throws(() => service.orderEvents(otherBartender, order.id), code('not_your_round'));
  assert.throws(() => service.orderEvents(customer, order.id), (error) => error.status === 403);
  assert.throws(() => service.orderEvents({ ...manager, venueId: 'fitzpatricks' }, order.id), (error) => error.status === 404);
  service.setGrant(manager, { userId: 'bartender-b', grant: 'history_all', on: true });
  assert.ok(service.orderEvents(otherBartender, order.id).length > 0);
});
