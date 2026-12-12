// Adversarial "try to break it" review of the payments system. Every test here either proves an attack fails
// (regression guard) or demonstrates a defect. Defect tests are left failing on purpose; see the review report.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { RoundsService } from '../src/domain.mjs';
import { SimulatorPayments } from '../src/payments/simulator-provider.mjs';
import { SquarePayments } from '../src/payments/square-provider.mjs';

const venueId = 'oconnors';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const otherCustomer = { venueId, id: 'guest-b', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const foreignManager = { venueId: 'elsewhere', id: 'manager-x', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const input = (changes = {}) => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, customerName: 'Jamie Test',
  idempotencyKey: randomUUID(), ...changes });

function folder(t, prefix = 'rounds-break-') {
  const path = mkdtempSync(join(tmpdir(), prefix));
  const instances = [];
  t.after(() => { for (const instance of instances) instance.close(); rmSync(path, { recursive: true, force: true }); });
  const paths = { dbPath: join(path, 'app.sqlite'), providerPath: join(path, 'provider.sqlite') };
  const open = (options = {}) => {
    const instance = new RoundsService({ ...paths, ...options });
    instances.push(instance);
    return instance;
  };
  return { path, paths, open };
}

// A simulator provider whose execute for one kind waits on a gate the test opens, so an attempt can be held mid-flight.
function gated(kind) {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const calls = [];
  let armed = true;
  const factory = (simulator) => {
    const inner = new SimulatorPayments(simulator);
    return { kind: inner.kind, label: inner.label,
      async execute(...args) {
        calls.push(args[1]);
        if (armed && args[1] === kind) { armed = false; await gate; }
        return inner.execute(...args);
      },
      lookup: (...args) => inner.lookup(...args) };
  };
  return { factory, release: () => open(), calls };
}

function ledgerRows(paths) {
  const db = new DatabaseSync(paths.dbPath);
  try { return db.prepare('SELECT * FROM ledger').all(); } finally { db.close(); }
}

// ---------------------------------------------------------------------------------------------------------------------
// Simulator-backed domain attacks
// ---------------------------------------------------------------------------------------------------------------------

test('break: refund amounts that are not positive whole safe-integer cents are refused before anything moves', async (t) => {
  const { open } = folder(t);
  const service = open();
  const order = await service.checkout(customer, input());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  for (const amount of [0, -1, -0, 0.5, 1.999, Number.NaN, Infinity, -Infinity, '500', null, undefined, true, [500], { amount: 500 },
    2 ** 53, 1e21, Number.MAX_VALUE]) {
    await assert.rejects(service.refund(manager, order.id, { version: captured.version, amount, idempotencyKey: randomUUID() }),
      code('invalid_refund'), `amount ${String(amount)}`);
  }
  await assert.rejects(service.refund(manager, order.id, { version: captured.version, amount: order.money.total + 1, idempotencyKey: randomUUID() }),
    code('refund_exceeds_balance'));
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'refund').length, 0);
  assert.equal(service.getOrder(manager, order.id).payment.refunded, 0);
});

test('break: refunds are refused on uncaptured, unknown-capture, voided and expired orders', async (t) => {
  const { open } = folder(t);
  const service = open();
  const authorized = await service.checkout(customer, input());
  await assert.rejects(service.refund(manager, authorized.id, { version: authorized.version, amount: 1, idempotencyKey: randomUUID() }), code('refund_blocked'));

  const unknown = await service.checkout(customer, input());
  service.simulator.armFault('capture', 'unavailable');
  const pending = await service.claim(bartender, unknown.id, { version: unknown.version, eligible: true });
  assert.equal(pending.payment.state, 'capture_outcome_unknown');
  await assert.rejects(service.refund(manager, unknown.id, { version: pending.version, amount: 1, idempotencyKey: randomUUID() }), code('refund_blocked'));

  const voided = await service.checkout(customer, input());
  const cancelled = await service.cancel(customer, voided.id, { version: voided.version });
  assert.equal(cancelled.payment.state, 'voided');
  await assert.rejects(service.refund(manager, voided.id, { version: cancelled.version, amount: 1, idempotencyKey: randomUUID() }), code('refund_blocked'));

  const declinedCapture = await service.checkout(customer, input());
  await service.updateConfig(manager, { captureFailure: true });
  const failed = await service.claim(bartender, declinedCapture.id, { version: declinedCapture.version, eligible: true });
  assert.equal(failed.payment.state, 'capture_failed');
  await assert.rejects(service.refund(manager, declinedCapture.id, { version: failed.version, amount: 1, idempotencyKey: randomUUID() }), code('refund_blocked'));
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'refund').length, 0);
});

test('break: many partial refunds add up to exactly the captured total and never one cent more', async (t) => {
  const { open, paths } = folder(t);
  const service = open();
  const order = await service.checkout(customer, input());
  let current = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  const total = order.money.total;
  for (const amount of [333, 333, 1]) {
    current = await service.refund(manager, order.id, { version: current.version, amount, idempotencyKey: randomUUID() });
  }
  await assert.rejects(service.refund(manager, order.id, { version: current.version, amount: total - 667 + 1, idempotencyKey: randomUUID() }),
    code('refund_exceeds_balance'));
  current = await service.refund(manager, order.id, { version: current.version, amount: total - 667, idempotencyKey: randomUUID() });
  assert.equal(current.payment.state, 'fully_refunded');
  assert.equal(current.payment.refunded, total);
  await assert.rejects(service.refund(manager, order.id, { version: current.version, amount: 1, idempotencyKey: randomUUID() }),
    code('refund_exceeds_balance'));
  const dashboard = await service.reconcile(manager);
  assert.equal(dashboard.metrics.refunded, total);
  assert.equal(dashboard.metrics.ledgerBalance, 0);
  assert.deepEqual(dashboard.reconciliation.filter((entry) => entry.severity === 'error'), []);
  assert.equal(ledgerRows(paths).reduce((sum, row) => sum + row.amount, 0), 0);
  assert.equal(service.simulator.payments(venueId)[0].refunded, total);
});

test('break: two service instances on one database racing full refunds with different keys refund once', async (t) => {
  const { open } = folder(t);
  const slow = gated('refund');
  const one = open({ payments: slow.factory });
  const two = open();
  const order = await one.checkout(customer, input());
  const captured = await one.claim(bartender, order.id, { version: order.version, eligible: true });
  const total = order.money.total;
  const first = one.refund(manager, order.id, { version: captured.version, amount: total, idempotencyKey: randomUUID() });
  await delay(20);
  // The first refund is mid-flight at the provider. The second instance sees its reservation.
  const fresh = two.getOrder(manager, order.id);
  assert.equal(fresh.payment.state, 'refund_requested');
  await assert.rejects(two.refund(manager, order.id, { version: fresh.version, amount: total, idempotencyKey: randomUUID() }),
    (error) => ['refund_exceeds_balance', 'refund_pending'].includes(error.code));
  await assert.rejects(two.refund(manager, order.id, { version: fresh.version, amount: 1, idempotencyKey: randomUUID() }),
    (error) => ['refund_exceeds_balance', 'refund_pending'].includes(error.code));
  // A worker tick on the other instance must not run the leased operation a second time.
  await two.tick({ force: true });
  slow.release();
  const done = await first;
  assert.equal(done.payment.state, 'fully_refunded');
  await assert.rejects(two.refund(manager, order.id, { version: done.version, amount: 1, idempotencyKey: randomUUID() }), code('refund_exceeds_balance'));
  assert.equal(two.simulator.effects(venueId).filter((effect) => effect.kind === 'refund').length, 1);
  assert.equal(two.dashboard(manager).metrics.refunded, total);
});

test('break: an expired lease lets a second worker finish the operation, and the stalled first worker cannot apply it twice', async (t) => {
  const { open, paths } = folder(t);
  const slow = gated('capture');
  const one = open({ payments: slow.factory });
  const two = open();
  const order = await one.checkout(customer, input());
  const claim = one.claim(bartender, order.id, { version: order.version, eligible: true });
  await delay(20);
  // While the lease is live the other process leaves the operation alone.
  await two.tick({ force: true });
  assert.equal(two.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 0);
  assert.equal(two.getOrder(manager, order.id).fulfillment, 'held');
  // The first process stalls past its lease; the second takes over.
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 61_000);
  await two.tick({ force: true });
  assert.equal(two.getOrder(manager, order.id).payment.state, 'capture_confirmed');
  slow.release();
  const late = await claim;
  assert.equal(late.payment.state, 'capture_confirmed');
  assert.equal(two.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
  const captureKeys = new Set(ledgerRows(paths).filter((row) => row.account === 'provider_clearing').map((row) => row.operation_key));
  assert.equal(captureKeys.size, 1, 'one capture posting');
  const dashboard = two.dashboard(manager);
  assert.equal(dashboard.metrics.captured, order.money.total);
  assert.equal(dashboard.outbox.filter((row) => row.type === 'pos_sale').length, 1);
});

test('break: checkout keys are scoped per customer; a second guest replaying another guest key gets nothing of theirs', async (t) => {
  const { open } = folder(t);
  const service = open();
  const request = input();
  const mine = await service.checkout(customer, request);
  const theirs = await service.checkout(otherCustomer, request);
  assert.notEqual(theirs.id, mine.id);
  assert.equal(theirs.customerId, otherCustomer.id);
  assert.equal(theirs.claimToken === mine.claimToken, false);
  const authorizations = service.simulator.effects(venueId).filter((effect) => effect.kind === 'authorize');
  assert.equal(authorizations.length, 2);
  assert.equal(new Set(authorizations.map((effect) => effect.key)).size, 2, 'provider keys never shared across customers');
  await assert.rejects(service.cancel(otherCustomer, mine.id, { version: mine.version }), code('order_not_found'));
  await assert.rejects(Promise.resolve().then(() => service.getOrder(otherCustomer, mine.id)), code('order_not_found'));
});

test('break: a refund key reused on a second order makes an independent refund, never a replay of the first', async (t) => {
  const { open } = folder(t);
  const service = open();
  const key = randomUUID();
  const a = await service.checkout(customer, input());
  const b = await service.checkout(customer, input());
  const ca = await service.claim(bartender, a.id, { version: a.version, eligible: true });
  const cb = await service.claim(bartender, b.id, { version: b.version, eligible: true });
  const ra = await service.refund(manager, a.id, { version: ca.version, amount: 100, idempotencyKey: key });
  const rb = await service.refund(manager, b.id, { version: cb.version, amount: 200, idempotencyKey: key });
  assert.equal(ra.payment.refunded, 100);
  assert.equal(rb.payment.refunded, 200);
  const refunds = service.simulator.effects(venueId).filter((effect) => effect.kind === 'refund');
  assert.deepEqual(refunds.map((effect) => [effect.orderId, effect.params.amount]).sort(), [[a.id, 100], [b.id, 200]].sort());
});

test('break: staff, guests and other venues cannot refund or cancel across the boundary', async (t) => {
  const { open } = folder(t);
  const service = open();
  const order = await service.checkout(customer, input());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  const request = { version: captured.version, amount: 100, idempotencyKey: randomUUID() };
  await assert.rejects(service.refund(customer, order.id, request), code('forbidden'));
  await assert.rejects(service.refund(bartender, order.id, request), code('forbidden'));
  await assert.rejects(service.refund(foreignManager, order.id, request), code('order_not_found'));
  await assert.rejects(service.refund({ ...manager, role: 'Manager' }, order.id, request), code('forbidden'));
  const other = await service.checkout(customer, input());
  await assert.rejects(service.cancel(foreignManager, other.id, { version: other.version }), code('order_not_found'));
  await assert.rejects(service.claim({ ...bartender, venueId: 'elsewhere' }, other.id, { version: other.version, eligible: true }));
  assert.equal(service.simulator.effects(venueId).filter((effect) => ['refund', 'void'].includes(effect.kind)).length, 0);
});

test('break: customer confirmation, replays and staff reads never create a provider operation', async (t) => {
  const { open } = folder(t);
  const service = open();
  const request = input();
  const order = await service.checkout(customer, request);
  let current = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  current = service.prepare(bartender, order.id, { version: current.version, itemId: current.items[0].id, prepared: true });
  current = service.serve(bartender, order.id, { version: current.version, eligible: true });
  for (let i = 0; i < 3; i += 1) {
    service.confirm(customer, order.id);
    await service.checkout(customer, request);
    service.listOrders(manager);
  }
  await assert.rejects(service.claim(bartender, order.id, { version: current.version, eligible: true }), code('stale_version'));
  assert.deepEqual(service.simulator.effects(venueId).filter((effect) => !effect.kind.startsWith('pos_')).map((effect) => effect.kind), ['authorize', 'capture']);
});

test('break: a provider claiming success for another amount, order or payment never confirms capture', async (t) => {
  for (const forge of [
    (evidence) => ({ ...evidence, result: null }),
    (evidence) => ({ ...evidence, result: { ...evidence.result, amount: evidence.result.amount - 1 } }),
    (evidence) => ({ ...evidence, result: { ...evidence.result, providerId: 'someone-elses-payment' } }),
    (evidence) => ({ ...evidence, kind: 'authorize' }),
    (evidence) => ({ ...evidence, params: { ...evidence.params, amount: 1 } }),
    (evidence) => ({ ...evidence, result: { ...evidence.result, state: 'approved' } }),
    (evidence) => ({ ...evidence, result: { ...evidence.result, currency: 'EUR' } }),
  ]) {
    const { open } = folder(t);
    const service = open({ payments: (simulator) => {
      const inner = new SimulatorPayments(simulator);
      return { kind: inner.kind, label: inner.label, execute: (...args) => inner.execute(...args),
        async lookup(key, params, kind) {
          const evidence = await inner.lookup(key, params, kind);
          return evidence && kind === 'capture' ? forge(structuredClone(evidence)) : evidence;
        } };
    } });
    const order = await service.checkout(customer, input());
    const claimed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
    assert.equal(claimed.payment.state, 'capture_outcome_unknown');
    assert.equal(claimed.fulfillment, 'held');
    assert.equal(service.dashboard(manager).metrics.captured, 0);
    assert.equal(service.dashboard(manager).outbox.length, 0, 'no POS sale');
    await assert.rejects(Promise.resolve().then(() => service.prepare(bartender, order.id, { version: claimed.version, itemId: claimed.items[0].id, prepared: true })),
      code('production_blocked'));
  }
});

test('break: at the expiry instant a claim and the expiry worker race; only the void reaches the provider', async (t) => {
  const { open } = folder(t);
  const one = open();
  const two = open();
  const order = await one.checkout(customer, input());
  t.mock.method(Date, 'now', () => order.expiresAt);
  const [claim] = await Promise.allSettled([
    one.claim(bartender, order.id, { version: order.version, eligible: true }),
    two.tick({ force: true }),
  ]);
  assert.equal(claim.status, 'rejected');
  const kinds = one.simulator.effects(venueId).map((effect) => effect.kind);
  assert.deepEqual(kinds, ['authorize', 'void']);
  const final = one.getOrder(manager, order.id);
  assert.equal(final.payment.state, 'authorization_expired');
  assert.equal(final.fulfillment, 'cancelled');
});

// ---------------------------------------------------------------------------------------------------------------------
// Square sandbox adapter attacks (in-memory fake Square, as in test/square-provider.test.mjs)
// ---------------------------------------------------------------------------------------------------------------------

// faults: { path, mode } where 'lose' applies then answers 500, 'down' answers 503 unapplied, 'reject' answers 400 unapplied.
function fakeSquare({ refundStatus = 'PENDING' } = {}) {
  const payments = new Map();
  const byKey = new Map();
  const refunds = new Map();
  const faults = [];
  const requests = [];
  let tamper = null;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const view = (payment) => (tamper ? tamper(structuredClone(payment)) : payment);
  async function fetchImpl(url, init) {
    const { pathname } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method, path: pathname, body, raw: init.body, headers: init.headers });
    assert.ok(url.startsWith('https://connect.squareupsandbox.com/'), 'only the sandbox host');
    const fault = faults.findIndex((entry) => pathname.startsWith(entry.path) && init.method === 'POST');
    const mode = fault >= 0 ? faults.splice(fault, 1)[0].mode : null;
    if (mode === 'down') return reply(503, { errors: [{ code: 'SERVICE_UNAVAILABLE' }] });
    if (mode === 'reject') return reply(400, { errors: [{ code: 'BAD_REQUEST' }] });
    let answer;
    if (init.method === 'POST' && pathname === '/v2/payments') {
      const stored = byKey.get(body.idempotency_key);
      if (stored) {
        answer = stored.request === init.body ? reply(200, { payment: payments.get(stored.id) })
          : reply(400, { errors: [{ code: 'IDEMPOTENCY_KEY_REUSED' }] });
      } else if (body.source_id === 'cnon:invalid') {
        answer = reply(400, { errors: [{ code: 'INVALID_CARD_DATA' }] });
      } else {
        const declined = body.source_id === 'cnon:card-nonce-declined';
        const payment = { id: `sq-${randomUUID()}`, status: declined ? 'FAILED' : 'APPROVED', location_id: body.location_id,
          reference_id: body.reference_id, amount_money: body.amount_money, total_money: body.amount_money,
          ...(declined ? { card_details: { errors: [{ code: 'GENERIC_DECLINE' }] } } : {}) };
        payments.set(payment.id, payment);
        byKey.set(body.idempotency_key, { id: payment.id, request: init.body });
        answer = declined ? reply(402, { errors: [{ code: 'GENERIC_DECLINE' }], payment }) : reply(200, { payment });
      }
    } else if (init.method === 'POST' && /^\/v2\/payments\/[^/]+\/(complete|cancel)$/.test(pathname)) {
      const [, , , id, action] = pathname.split('/');
      const payment = payments.get(decodeURIComponent(id));
      if (!payment) answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
      else if (payment.status === 'APPROVED') {
        payment.status = action === 'complete' ? 'COMPLETED' : 'CANCELED';
        answer = reply(200, { payment });
      } else if ((action === 'complete' && payment.status === 'COMPLETED') || (action === 'cancel' && payment.status === 'CANCELED')) {
        answer = reply(200, { payment });
      } else answer = reply(400, { errors: [{ code: 'BAD_REQUEST' }] });
    } else if (init.method === 'GET' && pathname.startsWith('/v2/payments/')) {
      const payment = payments.get(decodeURIComponent(pathname.split('/')[3]));
      answer = payment ? reply(200, { payment: view(payment) }) : reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    } else if (init.method === 'POST' && pathname === '/v2/refunds') {
      let refund = [...refunds.values()].find((entry) => entry.key === body.idempotency_key);
      if (!refund) {
        const payment = payments.get(body.payment_id);
        const refundedSoFar = [...refunds.values()].filter((entry) => entry.payment_id === body.payment_id && entry.status !== 'FAILED')
          .reduce((sum, entry) => sum + entry.amount_money.amount, 0);
        if (!payment || payment.status !== 'COMPLETED' || refundedSoFar + body.amount_money.amount > payment.total_money.amount) {
          return reply(400, { errors: [{ code: 'REFUND_AMOUNT_INVALID' }] });
        }
        refund = { key: body.idempotency_key, id: `rf-${randomUUID()}`, status: refundStatus, payment_id: body.payment_id,
          location_id: payment.location_id, amount_money: body.amount_money };
        refunds.set(refund.id, refund);
      }
      answer = reply(200, { refund });
    } else if (init.method === 'GET' && pathname.startsWith('/v2/refunds/')) {
      const refund = refunds.get(decodeURIComponent(pathname.split('/')[3]));
      answer = refund ? reply(200, { refund }) : reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    } else answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    return mode === 'lose' ? reply(500, { errors: [{ code: 'INTERNAL_SERVER_ERROR' }] }) : answer;
  }
  return { fetchImpl, payments, refunds, faults, requests, setTamper: (fn) => { tamper = fn; } };
}

const card = { method: 'card', sourceId: 'cnon:card-nonce-ok' };
const squareInput = (changes = {}) => input({ payment: card, ...changes });

function squareSetup(t, options) {
  const { path, open } = folder(t, 'rounds-break-square-');
  const square = fakeSquare(options);
  const start = () => open({ payments: () => new SquarePayments({ accessToken: 'test-only-token', locationId: 'LOC1',
    journalPath: join(path, 'square.sqlite'), fetchImpl: square.fetchImpl }) });
  return { service: start(), start, square };
}

test('break/Square: a 400 on capture (payment still APPROVED) stays unknown and blocked, never a failure or a release', async (t) => {
  const { service, square } = squareSetup(t);
  const order = await service.checkout(customer, squareInput());
  square.faults.push({ path: '/v2/payments/', mode: 'reject' });
  const claimed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(claimed.payment.state, 'capture_outcome_unknown');
  assert.equal(claimed.fulfillment, 'held');
  assert.equal(service.dashboard(manager).outbox.length, 0);
  await service.tick({ force: true });
  const settled = service.getOrder(manager, order.id);
  assert.equal(settled.payment.state, 'capture_confirmed');
  assert.equal(square.requests.filter((r) => r.path.endsWith('/complete')).length, 2);
});

test('break/Square: a 400 on void (payment still APPROVED) stays unknown, never voided or void_failed', async (t) => {
  const { service, square } = squareSetup(t);
  const order = await service.checkout(customer, squareInput());
  square.faults.push({ path: '/v2/payments/', mode: 'reject' });
  const cancelled = await service.cancel(customer, order.id, { version: order.version });
  assert.equal(cancelled.payment.state, 'void_outcome_unknown');
  assert.equal([...square.payments.values()][0].status, 'APPROVED');
  await service.tick({ force: true });
  assert.equal(service.getOrder(customer, order.id).payment.state, 'voided');
});

test('break/Square: a capture record for another amount is never accepted, and nothing is released or sent to the POS', async (t) => {
  const { service, square } = squareSetup(t);
  const order = await service.checkout(customer, squareInput());
  square.setTamper((payment) => ({ ...payment, total_money: { amount: payment.total_money.amount + 100, currency: 'USD' } }));
  const claimed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(claimed.payment.state, 'capture_outcome_unknown');
  assert.equal(claimed.fulfillment, 'held');
  assert.equal(service.dashboard(manager).metrics.captured, 0);
  assert.equal(service.dashboard(manager).outbox.length, 0);
});

test('break/Square: a lost authorization response is retried with byte-identical parameters and the same key', async (t) => {
  const { service, square, start } = squareSetup(t);
  square.faults.push({ path: '/v2/payments', mode: 'lose' });
  const request = squareInput();
  const order = await service.checkout(customer, request);
  assert.equal(order.payment.state, 'authorization_outcome_unknown');
  service.close();
  const restarted = start();
  // The guest retries with a fresh token: the server must still send the original one.
  const retried = await restarted.checkout(customer, { ...request, payment: { method: 'card', sourceId: 'cnon:fresh-token' } });
  assert.equal(retried.id, order.id);
  assert.equal(retried.payment.state, 'authorization_confirmed');
  const posts = square.requests.filter((r) => r.method === 'POST' && r.path === '/v2/payments');
  assert.equal(posts.length, 2);
  assert.equal(posts[0].raw, posts[1].raw, 'identical request body');
  assert.equal(square.payments.size, 1);
});

test('break/Square: a lost refund response across a restart (no journal entry) finds the one refund instead of making another', async (t) => {
  const { service, square, start } = squareSetup(t, { refundStatus: 'COMPLETED' });
  const order = await service.checkout(customer, squareInput());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  square.faults.push({ path: '/v2/refunds', mode: 'lose' });
  const request = { version: captured.version, amount: 700, idempotencyKey: randomUUID() };
  const pending = await service.refund(manager, order.id, request);
  assert.equal(pending.payment.state, 'refund_outcome_unknown');
  assert.equal(square.refunds.size, 1, 'Square made the refund');
  service.close();
  const restarted = start();
  await assert.rejects(restarted.refund(manager, order.id, { version: pending.version, amount: 1, idempotencyKey: randomUUID() }), code('refund_pending'));
  const replay = await restarted.refund(manager, order.id, request);
  assert.equal(replay.payment.refunded, 700);
  assert.equal(replay.payment.state, 'partially_refunded');
  assert.equal(square.refunds.size, 1, 'no second refund');
  const keys = square.requests.filter((r) => r.method === 'POST' && r.path === '/v2/refunds').map((r) => r.body.idempotency_key);
  assert.equal(new Set(keys).size, 1);
  assert.equal(restarted.dashboard(manager).metrics.ledgerBalance, 0);
});

test('break/Square: a refund PENDING forever stays visible, reserves its amount, and posts nothing', async (t) => {
  const { service, square } = squareSetup(t, { refundStatus: 'PENDING' });
  const order = await service.checkout(customer, squareInput());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  const pending = await service.refund(manager, order.id, { version: captured.version, amount: order.money.total, idempotencyKey: randomUUID() });
  for (let i = 0; i < 3; i += 1) await service.tick({ force: true });
  const after = service.getOrder(manager, order.id);
  assert.equal(after.payment.state, 'refund_outcome_unknown');
  assert.equal(after.payment.refunded, 0);
  await assert.rejects(service.refund(manager, order.id, { version: after.version, amount: 1, idempotencyKey: randomUUID() }),
    (error) => ['refund_pending', 'refund_exceeds_balance'].includes(error.code));
  const dashboard = service.dashboard(manager);
  assert.equal(dashboard.metrics.refunded, 0);
  assert.ok(dashboard.metrics.uncertainPayments >= 1);
  assert.equal(square.refunds.size, 1);
  assert.equal(pending.payment.refunded, 0);
});

test('break/Square: a refund Square refuses outright is reported as declined, nothing posts, and the round is unchanged', async (t) => {
  const { service, square } = squareSetup(t);
  const order = await service.checkout(customer, squareInput());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  square.faults.push({ path: '/v2/refunds', mode: 'reject' });
  const request = { version: captured.version, amount: 100, idempotencyKey: randomUUID() };
  await assert.rejects(service.refund(manager, order.id, request), code('refund_declined'));
  const after = service.getOrder(manager, order.id);
  assert.equal(after.payment.state, 'capture_confirmed');
  assert.equal(after.fulfillment, 'preparing');
  assert.equal(service.dashboard(manager).metrics.refunded, 0);
  assert.equal(square.refunds.size, 0);
});

// FINDING (medium): the adapter accepts a payment Square already COMPLETED (charged) as a mere authorization hold.
test('break/Square: a payment Square reports as already COMPLETED at checkout is not accepted as an uncaptured hold', async (t) => {
  const { service, square } = squareSetup(t);
  square.setTamper((payment) => ({ ...payment, status: 'COMPLETED' }));
  const order = await service.checkout(customer, squareInput());
  // Money has moved before any bartender claim or eligibility check; Rounds must not present it as a releasable hold.
  assert.notEqual(order.payment.state, 'authorization_confirmed',
    'a COMPLETED (captured) payment was recorded as an authorization; the guest was charged before claim');
});

// FINDING (medium): a void that finds the money already captured closes the round as cancelled with no capture
// recorded and no refund path, so the guest is charged and Rounds can neither see nor return the money.
// Chosen fix: the adapter keeps this outcome unknown (never "voided", never a closed failed void), so the round stays
// visible and blocked, and reconciliation names it as an error for a manager to review and refund in Square.
test('break/Square: a void that finds the payment already captured keeps the captured money visible for review', async (t) => {
  const { service, square } = squareSetup(t);
  const order = await service.checkout(customer, squareInput());
  // Captured on Square's side (dashboard, another integration).
  [...square.payments.values()][0].status = 'COMPLETED';
  const cancelled = await service.cancel(customer, order.id, { version: order.version });
  assert.equal(cancelled.payment.state, 'void_outcome_unknown', 'not voided, not a closed void_failed');
  assert.ok(!['voided', 'void_failed'].includes(service.getOrder(manager, order.id).payment.state));
  const findings = service.dashboard(manager).reconciliation;
  assert.ok(findings.some((f) => f.severity === 'error' && f.code === 'captured_outside_rounds' && f.orderId === order.id),
    'reconciliation reports the captured money as an error');
  // Retries keep it unknown rather than settling it either way.
  await service.tick({ force: true });
  assert.equal(service.getOrder(manager, order.id).payment.state, 'void_outcome_unknown');
});

// ---------------------------------------------------------------------------------------------------------------------
// HTTP: token leakage and labelling with Square on
// ---------------------------------------------------------------------------------------------------------------------

async function squareApp(t) {
  const { createApplication } = await import('../src/server.mjs');
  const dataDir = mkdtempSync(join(tmpdir(), 'rounds-break-http-'));
  const square = fakeSquare({ refundStatus: 'COMPLETED' });
  const app = await createApplication({ dataDir, workerInterval: 0,
    square: { accessToken: 'secret-access-token-xyz', locationId: 'LOC1', applicationId: 'sandbox-sq0idb-test', fetchImpl: square.fetchImpl } });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const texts = [];
  async function request(path, token, body) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    texts.push(text);
    return { status: response.status, body: JSON.parse(text) };
  }
  const session = async (role, staffId) => (await request('/api/session', null, { role, staffId })).body.data;
  return { app, request, session, square, texts, dataDir };
}

test('break/HTTP: the payment token and access token never appear in responses, events or logs; a bad token is refused', async (t) => {
  const logged = [];
  for (const method of ['log', 'error', 'warn', 'info']) t.mock.method(console, method, (...args) => { logged.push(args.map(String).join(' ')); });
  const { request, session, square, texts, dataDir } = await squareApp(t);
  const token = `cnon:secret-${randomUUID()}`;
  const guest = await session('customer');
  const staff = await session('bartender', 'bartender-a');
  const boss = await session('manager');
  const cardLike = await request('/api/orders', guest.token, { ...input(), payment: { method: 'card', sourceId: '4111111111111111 ' } });
  assert.equal(cardLike.status, 422);
  const created = await request('/api/orders', guest.token, { ...input(), payment: { method: 'card', sourceId: token } });
  assert.equal(created.status, 201);
  const order = created.body.data;
  assert.equal(order.payment.state, 'authorization_confirmed');
  const claimed = await request(`/api/orders/${order.id}/claim`, staff.token, { version: order.version, eligible: true });
  assert.equal(claimed.body.data.payment.state, 'capture_confirmed');
  const refunded = await request(`/api/orders/${order.id}/refund`, boss.token, { version: claimed.body.data.version, amount: 100, idempotencyKey: randomUUID() });
  assert.equal(refunded.status, 200);
  assert.equal((await request(`/api/orders/${order.id}/refund`, staff.token, { version: refunded.body.data.version, amount: 1, idempotencyKey: randomUUID() })).status, 403);
  assert.equal((await request(`/api/orders/${order.id}/refund`, guest.token, { version: refunded.body.data.version, amount: 1, idempotencyKey: randomUUID() })).status, 403);
  assert.equal((await request(`/api/orders/${order.id}/refund`, boss.token, { version: refunded.body.data.version, amount: '1', idempotencyKey: randomUUID() })).status, 422);
  await request('/api/orders', guest.token);
  await request('/api/orders', staff.token);
  await request('/api/dashboard', boss.token);
  await request('/api/reconcile', boss.token, {});
  await request('/api/payment-options');
  for (const text of texts) {
    assert.ok(!text.includes(token), 'payment token in an HTTP response');
    assert.ok(!text.includes('secret-access-token-xyz'), 'access token in an HTTP response');
  }
  for (const line of logged) assert.ok(!line.includes(token) && !line.includes('secret-access-token-xyz'), `secret in log: ${line}`);
  const db = new DatabaseSync(join(dataDir, 'rounds.sqlite'));
  try {
    for (const row of db.prepare('SELECT detail FROM events').all()) assert.ok(!row.detail.includes(token), 'payment token in the event journal');
  } finally { db.close(); }
  assert.equal(square.payments.size, 1);
});

// FINDING (low): the manager dashboard says payments are simulated and Square is disabled while Square sandbox is live.
test('break/HTTP: with Square on, the dashboard labels payments as Square sandbox, not as the local simulator', async (t) => {
  const { request, session } = await squareApp(t);
  const boss = await session('manager');
  const dashboard = (await request('/api/dashboard', boss.token)).body.data;
  const payments = dashboard.integrations.find((entry) => entry.name === 'Payments');
  const squareRow = dashboard.integrations.find((entry) => entry.name === 'Square');
  assert.ok(!/simulat/i.test(`${payments.state} ${payments.detail}`), `Payments row says: ${payments.state} / ${payments.detail}`);
  assert.notEqual(squareRow?.state, 'disabled', 'Square row says disabled while Square sandbox takes payments');
});

// FINDING (low): the "simulate capture failure" switch is silently ignored with Square: a real sandbox capture happens.
test('break/Square: the simulated capture-failure switch never turns into a real capture', async (t) => {
  const { service, square } = squareSetup(t);
  const order = await service.checkout(customer, squareInput());
  let accepted = true;
  try { await service.updateConfig(manager, { captureFailure: true }); } catch { accepted = false; }
  if (!accepted) return;
  const claimed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.notEqual(claimed.payment.state, 'capture_confirmed',
    'the manager armed a simulated capture decline, but Square captured the guest\'s money');
  assert.notEqual([...square.payments.values()][0].status, 'COMPLETED');
});
