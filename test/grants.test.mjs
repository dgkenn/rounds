import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { RoundsService } from '../src/domain.mjs';

// What a bartender may do beyond the basics is set per person by a manager (owner decisions 2026-12-11: refunds if the
// manager grants them, with the manager's limits; 86 is a grant). Checked on the server, inside the action's transaction.
// docs/superpowers/specs/2026-12-11-bartender-app-strategy.md §9, invariants P1, P2, P4, P5.
const venueId = 'oconnors';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const otherBartender = { ...bartender, id: 'bartender-b' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-grants-'));
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return service;
}

async function captured(service) {
  const placed = await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 2 }], tipBps: 2000, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  return service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
}
const refund = (service, actor, order, amount, key = randomUUID()) =>
  service.refund(actor, order.id, { version: service.getOrder(manager, order.id).version, amount, idempotencyKey: key });

test('P1: without the grant a bartender cannot refund or 86; with it they can', async (t) => {
  const service = setup(t);
  const order = await captured(service);
  await assert.rejects(refund(service, bartender, order, 100), code('forbidden'));
  assert.throws(() => service.setItemAvailability(bartender, { itemId: 'm0', available: false }), code('forbidden'));

  service.setGrant(manager, { userId: 'bartender-a', grant: 'refund', on: true });
  service.setGrant(manager, { userId: 'bartender-a', grant: 'eighty_six', on: true });
  const refunded = await refund(service, bartender, order, 100);
  assert.equal(refunded.payment.refunded, 100);
  assert.equal(service.setItemAvailability(bartender, { itemId: 'm0', available: false }).find((item) => item.id === 'm0').available, false);
  // A grant is per person: the other bartender still can't.
  await assert.rejects(refund(service, otherBartender, order, 100), code('forbidden'));

  service.setGrant(manager, { userId: 'bartender-a', grant: 'refund', on: false });
  await assert.rejects(refund(service, bartender, order, 100), code('forbidden'));
  // A bartender can't grant themselves anything.
  assert.throws(() => service.setGrant(bartender, { userId: 'bartender-a', grant: 'refund', on: true }), (error) => error.status === 403);
});

test('P2: the manager\'s limits hold per refund and per shift, including two refunds at once', async (t) => {
  const service = setup(t);
  service.setGrant(manager, { userId: 'bartender-a', grant: 'refund', on: true, perOrder: 500, perShift: 800 });
  const first = await captured(service);
  const second = await captured(service);
  await assert.rejects(refund(service, bartender, first, 501), code('refund_over_limit'));
  await refund(service, bartender, first, 500);
  // 500 used of 800: 301 is over the shift limit, 300 fits.
  await assert.rejects(refund(service, bartender, second, 301), code('refund_over_limit'));
  // Two at once on one shift: only one can take the last 300.
  const third = await captured(service);
  const results = await Promise.allSettled([refund(service, bartender, second, 300), refund(service, bartender, third, 300)]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  // The manager is not limited.
  await refund(service, manager, third, 500);
  // A retry of a refund the bartender already made reuses it, even at the limit.
  const key = randomUUID();
  service.setGrant(manager, { userId: 'bartender-b', grant: 'refund', on: true, perOrder: 200 });
  const fourth = await captured(service);
  const once = await refund(service, otherBartender, fourth, 200, key);
  const again = await service.refund(otherBartender, fourth.id, { version: once.version, amount: 200, idempotencyKey: key });
  assert.equal(again.payment.refunded, 200);
});

test('P4/P5: grants belong to one bar and one staff member, are journaled, and only for bartenders', async (t) => {
  const service = setup(t);
  assert.throws(() => service.setGrant(manager, { userId: 'bartender-a', grant: 'launch_rockets', on: true }), code('invalid_grant'));
  assert.throws(() => service.setGrant(manager, { userId: 'bartender-a', grant: 'refund', on: true, perOrder: -5 }), code('invalid_grant'));
  assert.throws(() => service.setGrant(manager, { userId: 'guest-a', grant: 'refund', on: true }), code('staff_not_found'));
  service.setGrant(manager, { userId: 'bartender-a', grant: 'refund', on: true, perOrder: 1500 });
  assert.deepEqual(service.grantsFor(bartender), { refund: { perOrder: 1500, perShift: null } });
  assert.deepEqual(service.grantsFor({ ...bartender, venueId: 'fitzpatricks' }), {});
  assert.deepEqual(service.dashboard(manager).grants, [{ userId: 'bartender-a', grant: 'refund', perOrder: 1500, perShift: null, setBy: 'manager-a', setAt: service.dashboard(manager).grants[0].setAt }]);
  const journal = service.dashboard(manager).events.filter((event) => event.type === 'staff_grant_set');
  assert.equal(journal.length, 1);
  service.forgetStaffGrants(venueId, 'bartender-a');
  assert.deepEqual(service.grantsFor(bartender), {});
});
