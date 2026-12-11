import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { RoundsService, compFor, compShares, minimumCharge } from '../src/domain.mjs';
import { centsAtRate } from '../src/money.mjs';

// Comps: a manager's one-time credit for a guest's next round at this bar (owner decision 2026-12-11; spec
// docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §5). Exact cents, used once, freed if the round never
// charges, at this bar only, never under $1.00, and not at a Toast close-out bar yet.
const venueId = 'oconnors';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const otherGuest = { venueId, id: 'guest-b', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const elsewhere = { venueId: 'other-bar', id: 'manager-z', role: 'manager' };
const code = (expected) => (error) => error.code === expected;

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-comps-'));
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return service;
}
const order = (service, guest = customer, extra = {}) => service.checkout(guest, { items: [{ itemId: 'm0', quantity: 2 }], tipBps: 2000,
  firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID(), ...extra });
const claim = (service, placed) => service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });

test('a comp comes off the next round\'s drinks: tax on what is paid, tip on the full price, books balance', async (t) => {
  const service = setup(t);
  const first = await order(service);
  service.grantComp(manager, { customerId: customer.id, amount: 500, reason: 'Wrong drink last time' });
  assert.equal(service.myComp(customer).amount, 500);
  assert.equal(service.myComp(otherGuest), null);
  const placed = await order(service);
  const { money } = placed;
  assert.equal(money.comp, 500);
  assert.equal(money.subtotal, first.money.subtotal);
  assert.equal(money.tip, first.money.tip);
  assert.equal(money.tax, centsAtRate(money.subtotal - 500, money.taxBps));
  assert.equal(money.total, money.subtotal - 500 + money.tax + money.tip + money.customerFee);
  const captured = await claim(service, placed);
  assert.equal(captured.payment.state, 'capture_confirmed');
  const board = service.dashboard(manager);
  assert.equal(board.metrics.ledgerBalance, 0);
  assert.equal(board.metrics.captured, money.total);
  assert.ok(board.events.some((event) => event.type === 'guest.comp_used' && event.detail.amount === 500));
  // Used once: the next round pays full price, and it is gone from the guest's view.
  assert.equal(service.myComp(customer), null);
  assert.equal((await order(service)).money.comp, undefined);
  // A refund is capped by what the guest actually paid.
  await assert.rejects(service.refund(manager, placed.id, { version: captured.version, amount: money.total + 1, idempotencyKey: randomUUID() }),
    code('refund_exceeds_balance'));
});

test('a comp never brings a charge under $1.00 and is used up by one round', async (t) => {
  const service = setup(t);
  await order(service);
  service.grantComp(manager, { customerId: customer.id, amount: 10000, reason: 'Big apology' });
  const placed = await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  assert.ok(placed.money.total >= minimumCharge);
  assert.ok(placed.money.comp > 0 && placed.money.comp <= placed.money.subtotal);
  await claim(service, placed);
  assert.equal(service.myComp(customer), null);
});

test('the guest is charged what they saw: a total without the comp is a price change', async (t) => {
  const service = setup(t);
  const first = await order(service);
  service.grantComp(manager, { customerId: customer.id, amount: 300, reason: 'Slow service' });
  await assert.rejects(order(service, customer, { expectedTotal: first.money.total }), code('price_changed'));
  // Nothing was used by the refused checkout.
  assert.equal(service.myComp(customer).amount, 300);
  const expected = first.money.subtotal - 300 + centsAtRate(first.money.subtotal - 300, first.money.taxBps) + first.money.tip + first.money.customerFee;
  assert.equal((await order(service, customer, { expectedTotal: expected })).money.total, expected);
});

test('a round that never charges frees its comp; one in flight holds it; two checkouts at once use it once', async (t) => {
  const service = setup(t);
  await order(service);
  service.grantComp(manager, { customerId: customer.id, amount: 400, reason: 'Sorry' });
  const placed = await order(service);
  assert.equal(placed.money.comp, 400);
  // In flight: neither open for another round nor replaceable.
  assert.equal(service.myComp(customer), null);
  assert.throws(() => service.grantComp(manager, { customerId: customer.id, amount: 100, reason: 'Another' }), code('comp_exists'));
  await service.cancel(customer, placed.id, { version: placed.version });
  assert.equal(service.myComp(customer).amount, 400);
  const both = await Promise.allSettled([order(service), order(service)]);
  const comps = both.filter((result) => result.status === 'fulfilled').map((result) => result.value.money.comp ?? 0);
  assert.deepEqual(comps.sort(), [0, 400]);
});

test('comps stay at their bar, expire, can be taken back, and wait for Toast close-out to be verified', async (t) => {
  const service = setup(t);
  await order(service);
  assert.throws(() => service.grantComp(manager, { customerId: customer.id, amount: 0, reason: 'x' }), code('invalid_comp'));
  assert.throws(() => service.grantComp(manager, { customerId: customer.id, amount: 10001, reason: 'x' }), code('invalid_comp'));
  assert.throws(() => service.grantComp(manager, { customerId: customer.id, amount: 100 }), code('invalid_comp'));
  assert.throws(() => service.grantComp(elsewhere, { customerId: customer.id, amount: 100, reason: 'x' }), code('guest_not_found'));
  assert.throws(() => service.grantComp(bartender, { customerId: customer.id, amount: 100, reason: 'x' }), (error) => error.status === 403);
  assert.throws(() => service.grantComp(customer, { customerId: customer.id, amount: 100, reason: 'x' }), (error) => error.status === 403);
  service.grantComp(manager, { customerId: customer.id, amount: 200, reason: 'Sorry', days: 1 });
  assert.equal(service.myComp({ ...customer, venueId: 'other-bar' }), null);
  // Toast close-out bars: test/closeout-service.test.mjs.
  // Taken back: gone; another bar can't take it back.
  assert.throws(() => service.revokeComp(elsewhere, { customerId: customer.id }), code('guest_not_found'));
  service.revokeComp(manager, { customerId: customer.id });
  assert.equal(service.myComp(customer), null);
  assert.throws(() => service.revokeComp(manager, { customerId: customer.id }), code('comp_not_found'));
  // Expired: not applied.
  service.grantComp(manager, { customerId: customer.id, amount: 200, reason: 'Again', days: 1 });
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * 86_400_000;
  t.after(() => { Date.now = realNow; });
  assert.equal(service.myComp(customer), null);
  Date.now = realNow;
  const record = service.guestRecord(manager, customer.id);
  assert.equal(record.comps.length, 2);
  assert.ok(record.comps.some((comp) => comp.revokedAt));
});

test('property: a comp keeps the money whole and never leaves less than $1.00 to charge', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 50_000 }), fc.integer({ min: 0, max: 1500 }), fc.integer({ min: 0, max: 5000 }),
    fc.integer({ min: 0, max: 300 }), fc.integer({ min: 0, max: 10_000 }), (subtotal, taxBps, tipBps, fee, available) => {
      const tip = centsAtRate(subtotal, tipBps);
      const comp = compFor(subtotal, taxBps, tip, fee, available);
      assert.ok(Number.isSafeInteger(comp) && comp >= 0 && comp <= Math.min(available, subtotal));
      const total = subtotal - comp + centsAtRate(subtotal - comp, taxBps) + tip + fee;
      if (comp > 0) assert.ok(total >= minimumCharge);
      // The largest such comp: one cent more would break a rule.
      if (comp < Math.min(available, subtotal)) {
        assert.ok(subtotal - comp - 1 + centsAtRate(subtotal - comp - 1, taxBps) + tip + fee < minimumCharge);
      }
    }), { numRuns: 500 });
});

test('review fixes: a drink refund on a comped round is that drink\'s share of what was paid', async (t) => {
  const service = setup(t);
  await order(service);
  service.grantComp(manager, { customerId: customer.id, amount: 900, reason: 'Sorry' });
  const placed = await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }, { itemId: 'm1', quantity: 1 }], tipBps: 2000,
    firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  const { money, items } = placed;
  assert.equal(money.comp, 900);
  let current = await claim(service, placed);
  // Each drink carries a share of the comp; the shares add up to the comp exactly.
  const shares = items.map((line) => Math.floor(900 * line.unitPrice / money.subtotal));
  let left = 900 - shares.reduce((a, b) => a + b, 0);
  const ranked = items.map((line, index) => [(900 * line.unitPrice) % money.subtotal, index]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, index] of ranked) { if (!left) break; shares[index] += 1; left -= 1; }
  const paidFor = items.map((line, index) => line.unitPrice - shares[index] + centsAtRate(line.unitPrice - shares[index], money.taxBps));
  for (const [index, line] of items.entries()) {
    current = await service.refund(manager, placed.id, { version: current.version, idempotencyKey: randomUUID(), lineId: line.id });
    assert.equal(current.payment.refunded, paidFor.slice(0, index + 1).reduce((a, b) => a + b, 0));
  }
  // Both drinks back: never past what the drinks cost the guest, so the tip and fee are left.
  assert.ok(current.payment.refunded <= money.subtotal - money.comp + money.tax + 1);
});

test('review fix: a comp stays held while its round\'s capture outcome is unknown, so a second comp can\'t be granted', async (t) => {
  const service = setup(t);
  await order(service);
  service.grantComp(manager, { customerId: customer.id, amount: 300, reason: 'Sorry' });
  const placed = await order(service);
  assert.equal(placed.money.comp, 300);
  service.simulator.armFault('capture', 'lose_response');
  const uncertain = await claim(service, placed);
  assert.equal(uncertain.payment.state, 'capture_outcome_unknown');
  assert.equal(service.guestRecord(manager, customer.id).compHeld, true);
  assert.throws(() => service.grantComp(manager, { customerId: customer.id, amount: 300, reason: 'Again' }), code('comp_exists'));
});

// Found by mutation testing (npm run mutation): no test split a comp with cents left over, so the largest-remainder step
// could be deleted without a red test.
test('a comp splits across drinks in whole cents that add up exactly, leftover cents to the largest remainders', () => {
  assert.deepEqual(compShares([1000, 1000, 1000], 100), [34, 33, 33]);
  assert.deepEqual(compShares([700, 1100, 1200], 250), [58, 92, 100]);
  assert.deepEqual(compShares([0, 0], 50), [0, 0]);
  assert.deepEqual(compShares([900, 1100], 0), [0, 0]);
  fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 30_000 }), { minLength: 1, maxLength: 12 }), fc.integer({ min: 0, max: 1_000_000 }),
    (prices, wanted) => {
      const subtotal = prices.reduce((sum, price) => sum + price, 0);
      const comp = Math.min(wanted, subtotal);
      const shares = compShares(prices, comp);
      assert.equal(shares.length, prices.length);
      if (!subtotal || !comp) return assert.ok(shares.every((share) => share === 0));
      assert.equal(shares.reduce((sum, share) => sum + share, 0), comp);
      const floor = prices.map((price) => Math.floor(comp * price / subtotal));
      const rest = prices.map((price) => (comp * price) % subtotal);
      shares.forEach((share, i) => assert.ok(share === floor[i] || share === floor[i] + 1));
      // A drink got the extra cent only if it had a larger remainder than every drink that didn't (ties to the earlier one).
      shares.forEach((share, i) => shares.forEach((other, j) => {
        if (share === floor[i] + 1 && other === floor[j]) assert.ok(rest[i] > rest[j] || (rest[i] === rest[j] && i < j));
      }));
    }), { numRuns: 500 });
});
