import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { RoundsService } from '../src/domain.mjs';
import { centsAtRate } from '../src/money.mjs';

// The manager's guest tools and the guest's "Something wrong?" (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md
// §2 and owner decisions 2026-12-11). Venue boundaries, refunds by drink or tip in exact cents, no time limit on disputes.
const venueId = 'oconnors';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const otherGuest = { venueId, id: 'guest-b', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const elsewhere = { venueId: 'other-bar', id: 'manager-z', role: 'manager' };
const code = (expected) => (error) => error.code === expected;

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-guests-'));
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return service;
}

async function captured(service, guest = customer, items = [{ itemId: 'm0', quantity: 2 }]) {
  const placed = await service.checkout(guest, { items, tipBps: 2000, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  return service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
}

async function served(service, guest = customer) {
  let order = await captured(service, guest);
  for (const line of order.items) order = service.prepare(bartender, order.id, { version: order.version, itemId: line.id, prepared: true });
  return service.serve(bartender, order.id, { version: order.version, eligible: true });
}

test('a manager finds a guest by code word, number or last name, at their own bar only', async (t) => {
  const service = setup(t);
  const order = await captured(service);
  for (const query of [order.word, String(order.number), `#${order.number}`, 'okaf', 'Sam']) {
    const found = service.findGuests(manager, query);
    assert.equal(found.length, 1, query);
    assert.equal(found[0].customerId, customer.id);
    assert.equal(found[0].rounds, 1);
  }
  // LIKE wildcards in the search are text, not patterns.
  assert.deepEqual(service.findGuests(manager, '%'), []);
  assert.deepEqual(service.findGuests(elsewhere, 'Sam'), []);
  assert.throws(() => service.guestRecord(elsewhere, customer.id), code('guest_not_found'));
  assert.throws(() => service.findGuests(bartender, 'Sam'), (error) => error.status === 403);
  assert.throws(() => service.findGuests(customer, 'Sam'), (error) => error.status === 403);
  const record = service.guestRecord(manager, customer.id);
  assert.equal(record.rounds.length, 1);
  assert.ok(record.rounds[0].timeline.some((event) => event.type === 'capture_requested'));
});

test('notes are kept, append-only, and only at this bar', async (t) => {
  const service = setup(t);
  const order = await captured(service);
  const record = service.addGuestNote(manager, { customerId: customer.id, orderId: order.id, body: 'Said the drink was wrong, remade it.' });
  assert.equal(record.notes.length, 1);
  assert.equal(record.notes[0].by, manager.id);
  assert.throws(() => service.addGuestNote(manager, { customerId: customer.id, body: '' }), code('invalid_note'));
  assert.throws(() => service.addGuestNote(elsewhere, { customerId: customer.id, body: 'x' }), code('guest_not_found'));
  // A note on another guest's round is refused.
  const theirs = await captured(service, otherGuest);
  assert.throws(() => service.addGuestNote(manager, { customerId: customer.id, orderId: theirs.id, body: 'x' }), code('order_not_found'));
});

test('a blocked guest cannot start a round or a tab here, and can again once unblocked', async (t) => {
  const service = setup(t);
  await captured(service);
  assert.throws(() => service.blockGuest(manager, { customerId: customer.id, blocked: true }), code('invalid_block'));
  service.blockGuest(manager, { customerId: customer.id, blocked: true, reason: 'Abusive to staff' });
  await assert.rejects(service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() }),
    code('guest_blocked'));
  await assert.rejects(service.openTab(customer, { firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() }), code('guest_blocked'));
  // Another guest is unaffected; another bar never sees the block.
  await captured(service, otherGuest, [{ itemId: 'm0', quantity: 1 }]);
  assert.equal(service.guestRecord(manager, customer.id).blocked.reason, 'Abusive to staff');
  assert.throws(() => service.blockGuest(elsewhere, { customerId: customer.id, blocked: false }), code('guest_not_found'));
  service.blockGuest(manager, { customerId: customer.id, blocked: false });
  await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  const events = service.dashboard(manager).events.map((event) => event.type);
  assert.ok(events.includes('guest.blocked') && events.includes('guest.unblocked'));
});

test('a guest raises a problem on any of their rounds, however old; a manager closes it with an outcome', async (t) => {
  const service = setup(t);
  const order = await served(service);
  assert.throws(() => service.openDispute(otherGuest, order.id, { kind: 'never_got' }), code('order_not_found'));
  assert.throws(() => service.openDispute(customer, order.id, { kind: 'bad_vibes' }), code('invalid_dispute'));
  // No time limit (owner decision): a round from long ago can still be raised.
  const realNow = Date.now;
  Date.now = () => realNow() + 400 * 24 * 3600_000;
  t.after(() => { Date.now = realNow; });
  const opened = service.openDispute(customer, order.id, { kind: 'wrong_drink', note: 'Got a lager, ordered a stout' });
  Date.now = realNow;
  assert.deepEqual(opened.dispute, { state: 'open', kind: 'wrong_drink', outcome: null });
  // Asking twice returns the same open dispute.
  service.openDispute(customer, order.id, { kind: 'never_got' });
  const board = service.dashboard(manager);
  assert.equal(board.disputes.length, 1);
  assert.equal(board.tonight.needsYou.disputesOpen, 1);
  assert.equal(service.dashboard(elsewhere).disputes.length, 0);
  // Only a manager at this bar closes it.
  assert.throws(() => service.closeDispute(bartender, board.disputes[0].id, { outcome: 'no_action' }), (error) => error.status === 403);
  assert.throws(() => service.closeDispute(elsewhere, board.disputes[0].id, { outcome: 'no_action' }), code('dispute_not_found'));
  assert.throws(() => service.closeDispute(manager, board.disputes[0].id, { outcome: 'shrug' }), code('invalid_outcome'));
  // "Remade" needs a remake to have been asked for (review finding: the outcome the guest is told must have happened).
  service.remakeRound(manager, order.id, { reason: 'Wrong drink' });
  service.closeDispute(manager, board.disputes[0].id, { outcome: 'remade', note: 'Remade a stout' });
  assert.throws(() => service.closeDispute(manager, board.disputes[0].id, { outcome: 'remade' }), code('dispute_closed'));
  // The guest sees the outcome but not the manager's note.
  const seen = service.getOrder(customer, order.id);
  assert.deepEqual(seen.dispute, { state: 'closed', kind: 'wrong_drink', outcome: 'remade' });
  assert.equal(JSON.stringify(seen).includes('Remade a stout'), false);
  // Closed, the guest can raise it again.
  assert.equal(service.openDispute(customer, order.id, { kind: 'never_got' }).dispute.state, 'open');
});

test('remake: a served round goes back to the bartenders without a new charge', async (t) => {
  const service = setup(t);
  const order = await served(service);
  const before = service.getOrder(manager, order.id);
  assert.throws(() => service.remakeRound(bartender, order.id, { reason: 'x' }), (error) => error.status === 403);
  assert.throws(() => service.remakeRound(manager, order.id, { reason: '' }), code('invalid_remake'));
  const unserved = await captured(service, otherGuest);
  assert.throws(() => service.remakeRound(manager, unserved.id, { reason: 'x' }), code('not_handed_off'));
  const remake = service.remakeRound(manager, order.id, { reason: 'Wrong drink' });
  assert.throws(() => service.remakeRound(manager, order.id, { reason: 'Again' }), code('remake_open'));
  assert.equal(service.listRemakes(bartender).length, 1);
  assert.equal(service.listRemakes({ ...bartender, venueId: 'other-bar' }).length, 0);
  assert.throws(() => service.finishRemake({ ...bartender, venueId: 'other-bar' }, remake.id), code('remake_not_found'));
  assert.deepEqual(service.finishRemake(bartender, remake.id), []);
  const after = service.getOrder(manager, order.id);
  assert.deepEqual(after.money, before.money);
  assert.equal(after.payment.state, before.payment.state);
  assert.equal(after.fulfillment, 'served');
});

test('refund one drink or the tip: the server works out the exact cents, once each', async (t) => {
  const service = setup(t);
  const order = await captured(service, customer, [{ itemId: 'm0', quantity: 1 }, { itemId: 'm1', quantity: 1 }]);
  const [first, second] = order.items;
  const money = order.money;
  const lineCents = (line) => line.unitPrice + centsAtRate(line.unitPrice, money.taxBps);
  const refund = (body) => service.refund(manager, order.id, { version: service.getOrder(manager, order.id).version, idempotencyKey: randomUUID(), ...body });
  // A stated amount must match the drink's.
  await assert.rejects(refund({ lineId: first.id, amount: lineCents(first) + 1 }), code('refund_amount_mismatch'));
  await assert.rejects(refund({ lineId: 'nope' }), code('line_not_found'));
  await assert.rejects(refund({ part: 'everything' }), code('invalid_refund'));
  let result = await refund({ lineId: first.id, reason: 'Wrong drink' });
  assert.equal(result.payment.refunded, lineCents(first));
  await assert.rejects(refund({ lineId: first.id }), code('already_refunded'));
  result = await refund({ part: 'tip' });
  assert.equal(result.payment.refunded, lineCents(first) + money.tip);
  await assert.rejects(refund({ part: 'tip' }), code('already_refunded'));
  result = await refund({ lineId: second.id });
  assert.equal(result.payment.refunded, lineCents(first) + money.tip + lineCents(second));
  // Never past the refundable balance: what is left is the rounding between per-line and whole-round tax plus the fee.
  const left = money.total - result.payment.refunded;
  assert.ok(left >= 0);
  const refunds = service.refundsFor(manager, order.id);
  assert.deepEqual(refunds.map((entry) => [entry.lineId, entry.part]), [[first.id, null], [null, 'tip'], [second.id, null]]);
  // The reason is on the journal.
  assert.ok(service.orderEvents(manager, order.id).some((event) => event.type === 'refund_requested' && event.detail.reason === 'Wrong drink'));
  // A retry with the same key and the same drink is the same refund; with another drink it is a conflict.
  const key = randomUUID();
  const other = await captured(service, customer, [{ itemId: 'm0', quantity: 2 }]);
  const once = await service.refund(manager, other.id, { version: other.version, idempotencyKey: key, lineId: other.items[0].id });
  const again = await service.refund(manager, other.id, { version: once.version, idempotencyKey: key, lineId: other.items[0].id });
  assert.equal(again.payment.refunded, once.payment.refunded);
  await assert.rejects(service.refund(manager, other.id, { version: once.version, idempotencyKey: key, lineId: other.items[1].id }), code('idempotency_conflict'));
});

test('Tonight adds up from tonight\'s rounds, in cents, at this bar only', async (t) => {
  const service = setup(t);
  const first = await served(service);
  const second = await captured(service, otherGuest);
  const waiting = await service.checkout(customer, { items: [{ itemId: 'm0', quantity: 1 }], tipBps: 0, firstName: 'Sam', lastName: 'Okafor', idempotencyKey: randomUUID() });
  await service.refund(manager, first.id, { version: service.getOrder(manager, first.id).version, idempotencyKey: randomUUID(), amount: 100 });
  const { tonight } = service.dashboard(manager);
  assert.equal(tonight.money.sales, first.money.total + second.money.total);
  assert.equal(tonight.money.tips, first.money.tip + second.money.tip);
  assert.equal(tonight.money.refunds, 100);
  assert.equal(tonight.rush.waitingToClaim, 1);
  assert.equal(tonight.rush.beingMade, 1);
  assert.ok(tonight.rush.oldestWaitSeconds >= 0);
  assert.equal(tonight.people.bartenders[0].id, bartender.id);
  assert.equal(tonight.people.bartenders[0].rounds, 1);
  assert.equal(tonight.trend.tonight.reduce((sum, n) => sum + n, 0), 3);
  assert.ok(waiting.id);
  const empty = service.dashboard(elsewhere).tonight;
  assert.equal(empty.money.sales, 0);
  assert.equal(empty.rush.waitingToClaim, 0);
  assert.equal(empty.trend.tonight.reduce((sum, n) => sum + n, 0), 0);
});

test('review fixes: no drink refund after a typed one, outcomes must have happened, a remake ends the undo', async (t) => {
  const service = setup(t);
  // 1. A typed amount then the same drink by line would refund it twice: refused once a typed refund exists.
  const order = await captured(service, customer, [{ itemId: 'm0', quantity: 1 }, { itemId: 'm1', quantity: 1 }]);
  const line = order.items[0];
  const cents = line.unitPrice + centsAtRate(line.unitPrice, order.money.taxBps);
  await service.refund(manager, order.id, { version: order.version, idempotencyKey: randomUUID(), amount: cents });
  await assert.rejects(service.refund(manager, order.id, { version: service.getOrder(manager, order.id).version, idempotencyKey: randomUUID(), lineId: line.id }),
    code('typed_refund_exists'));
  await assert.rejects(service.refund(manager, order.id, { version: service.getOrder(manager, order.id).version, idempotencyKey: randomUUID(), part: 'tip' }),
    code('typed_refund_exists'));
  // 2. "Refunded" only when something was refunded; "Remade" only when a remake was asked for.
  const other = await served(service, otherGuest);
  service.openDispute(otherGuest, other.id, { kind: 'wrong_drink' });
  const [dispute] = service.dashboard(manager).disputes;
  assert.throws(() => service.closeDispute(manager, dispute.id, { outcome: 'refunded' }), code('outcome_not_done'));
  assert.throws(() => service.closeDispute(manager, dispute.id, { outcome: 'remade' }), code('outcome_not_done'));
  // 3. A remake ends the undo window: the hand-off stands.
  service.remakeRound(manager, other.id, { reason: 'Wrong drink' });
  await assert.rejects(service.unserve(bartender, other.id, { version: service.getOrder(manager, other.id).version }), code('remake_open'));
  service.closeDispute(manager, dispute.id, { outcome: 'remade' });
  await service.refund(manager, other.id, { version: service.getOrder(manager, other.id).version, idempotencyKey: randomUUID(), amount: 100 });
  service.openDispute(otherGuest, other.id, { kind: 'charged_twice' });
  const [again] = service.dashboard(manager).disputes;
  assert.equal(service.closeDispute(manager, again.id, { outcome: 'refunded' }).disputes[0].outcome, 'refunded');
});
