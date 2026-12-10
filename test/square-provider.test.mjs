import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { RoundsService } from '../src/domain.mjs';
import { SquarePayments } from '../src/payments/square-provider.mjs';

// A small in-memory Square sandbox: payments and refunds keyed by idempotency key, the way Square behaves.
// faults: a queue of { path, mode } where mode 'lose' applies the request then answers 500 (a lost response),
// and 'down' answers 503 without applying anything.
function fakeSquare({ refundStatus = 'PENDING', amountChange = true } = {}) {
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
    requests.push({ method: init.method, path: pathname, body });
    assert.ok(url.startsWith('https://connect.squareupsandbox.com/'), 'only the sandbox host');
    const fault = faults.findIndex((entry) => pathname.startsWith(entry.path) && init.method === 'POST');
    const mode = fault >= 0 ? faults.splice(fault, 1)[0].mode : null;
    if (mode === 'down') return reply(503, { errors: [{ code: 'SERVICE_UNAVAILABLE' }] });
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
    } else if (init.method === 'PUT' && /^\/v2\/payments\/[^/]+$/.test(pathname)) {
      // UpdatePayment: lowers an approved hold (EDIT_AMOUNT_DOWN). amountChange false acts like a wallet that does not allow it.
      const payment = payments.get(decodeURIComponent(pathname.split('/')[3]));
      if (!payment) answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
      else if (!amountChange || payment.status !== 'APPROVED' || body.payment.amount_money.amount > payment.amount_money.amount) {
        answer = reply(400, { errors: [{ code: 'BAD_REQUEST' }] });
      } else {
        payment.amount_money = body.payment.amount_money;
        payment.total_money = body.payment.amount_money;
        answer = reply(200, { payment });
      }
    } else if (init.method === 'GET' && pathname.startsWith('/v2/payments/')) {
      const payment = payments.get(decodeURIComponent(pathname.split('/')[3]));
      answer = payment ? reply(200, { payment: view(payment) }) : reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    } else if (init.method === 'POST' && pathname === '/v2/refunds') {
      let refund = [...refunds.values()].find((entry) => entry.key === body.idempotency_key);
      if (!refund) {
        const payment = payments.get(body.payment_id);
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

const venueId = 'small-victories';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
// Tabs are refused for a few hours after last call (02:00 by default), so tests that open one at the real time put last call
// twelve hours away. Tests about last call itself set their own clock.
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

const card = { method: 'card', sourceId: 'cnon:card-nonce-ok' };
const input = (changes = {}) => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, customerName: 'Jamie Test',
  idempotencyKey: randomUUID(), payment: card, ...changes });
const code = (expected) => (error) => error.code === expected;

function setup(t, options) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-square-'));
  const square = fakeSquare(options);
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'),
    payments: () => new SquarePayments({ accessToken: 'test-only-token', locationId: 'LOC1', journalPath: join(folder, 'square.sqlite'),
      fetchImpl: square.fetchImpl }) });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service, square };
}

test('Square: a round needs a payment token, holds the exact total, and captures only when claimed', async (t) => {
  const { service, square } = setup(t);
  await assert.rejects(service.checkout(customer, input({ payment: undefined })), code('payment_required'));
  await assert.rejects(service.checkout(customer, input({ payment: { method: 'simulated' } })), code('payment_required'));
  await assert.rejects(service.checkout(customer, input({ payment: { method: 'venmo', sourceId: 'x' } })), code('invalid_payment'));
  await assert.rejects(service.checkout(customer, input({ payment: { method: 'card', sourceId: '4111 1111 1111 1111' } })), code('invalid_payment'));
  assert.equal(square.requests.length, 0, 'nothing reached Square');

  const request = input();
  const order = await service.checkout(customer, request);
  assert.equal(order.payment.state, 'authorization_confirmed');
  const [sent] = square.requests;
  assert.equal(sent.body.autocomplete, false, 'a hold, never an immediate charge');
  assert.equal(sent.body.delay_action, 'CANCEL');
  assert.equal(sent.body.amount_money.amount, order.money.total);
  assert.equal(sent.body.reference_id, order.id);
  assert.equal(sent.body.source_id, card.sourceId);
  // A retry of the same round (even with a fresh token) reuses the original authorization.
  assert.equal((await service.checkout(customer, { ...request, payment: { method: 'card', sourceId: 'cnon:another' } })).id, order.id);
  assert.equal(square.payments.size, 1);

  const claimed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(claimed.payment.state, 'capture_confirmed');
  assert.equal([...square.payments.values()][0].status, 'COMPLETED');
});

test('Square: a declined card cancels the round with no hold; an invalid token is a decline too', async (t) => {
  const { service, square } = setup(t);
  const declined = await service.checkout(customer, input({ payment: { method: 'card', sourceId: 'cnon:card-nonce-declined' } }));
  assert.equal(declined.payment.state, 'authorization_failed');
  assert.equal(declined.fulfillment, 'cancelled');
  const invalid = await service.checkout(customer, input({ payment: { method: 'apple_pay', sourceId: 'cnon:invalid' } }));
  assert.equal(invalid.payment.state, 'authorization_failed');
  assert.equal([...square.payments.values()].filter((payment) => payment.status === 'APPROVED').length, 0);
});

test('Square: a lost authorization response stays unknown, then the retry reuses the key and finds the one payment', async (t) => {
  const { service, square } = setup(t);
  square.faults.push({ path: '/v2/payments', mode: 'lose' });
  const order = await service.checkout(customer, input());
  assert.equal(order.payment.state, 'authorization_outcome_unknown');
  assert.equal(square.payments.size, 1, 'Square did make the payment');
  await assert.rejects(async () => service.claim(bartender, order.id, { version: order.version, eligible: true }));
  await service.tick({ force: true });
  const settled = service.getOrder(customer, order.id);
  assert.equal(settled.payment.state, 'authorization_confirmed');
  assert.equal(square.payments.size, 1, 'the retry did not make a second payment');
  const keys = square.requests.filter((r) => r.method === 'POST' && r.path === '/v2/payments').map((r) => r.body.idempotency_key);
  assert.equal(new Set(keys).size, 1);
});

test('Square: an unavailable capture stays unknown and blocked, then completes on retry', async (t) => {
  const { service, square } = setup(t);
  const order = await service.checkout(customer, input());
  square.faults.push({ path: '/v2/payments/', mode: 'down' });
  const pending = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(pending.payment.state, 'capture_outcome_unknown');
  await assert.rejects(async () => service.serve(bartender, order.id, { version: pending.version, eligible: true }), code('production_blocked'));
  await service.tick({ force: true });
  assert.equal(service.getOrder(customer, order.id).payment.state, 'capture_confirmed');
});

test('Square: a guest cancel voids the hold', async (t) => {
  const { service, square } = setup(t);
  const order = await service.checkout(customer, input());
  const cancelled = await service.cancel(customer, order.id, { version: order.version });
  assert.equal(cancelled.payment.state, 'voided');
  assert.equal([...square.payments.values()][0].status, 'CANCELED');
});

test('Square: a pending refund stays unknown until Square completes it, and posts once', async (t) => {
  const { service, square } = setup(t);
  const order = await service.checkout(customer, input());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  const request = { version: captured.version, amount: 500, idempotencyKey: randomUUID() };
  const pending = await service.refund(manager, order.id, request);
  assert.equal(pending.payment.state, 'refund_outcome_unknown');
  assert.equal(pending.payment.refunded, 0);
  [...square.refunds.values()][0].status = 'COMPLETED';
  await service.tick({ force: true });
  const refunded = service.getOrder(manager, order.id);
  assert.equal(refunded.payment.refunded, 500);
  assert.equal(refunded.payment.state, 'partially_refunded');
  assert.equal(square.refunds.size, 1);
});

test('Square: a record for another amount or order is never accepted as confirmation', async (t) => {
  for (const tamper of [(p) => ({ ...p, total_money: { amount: p.total_money.amount - 1, currency: 'USD' } }),
    (p) => ({ ...p, reference_id: 'another-order' }), (p) => ({ ...p, location_id: 'ELSEWHERE' })]) {
    const { service, square } = setup(t);
    square.setTamper(tamper);
    const order = await service.checkout(customer, input());
    assert.equal(order.payment.state, 'authorization_outcome_unknown');
  }
});

test('Square: the reconciliation report says payments are not compared with Square yet', async (t) => {
  const { service } = setup(t);
  const order = await service.checkout(customer, input());
  await service.claim(bartender, order.id, { version: order.version, eligible: true });
  await service.tick({ force: true });
  const findings = service.dashboard(manager).reconciliation;
  assert.ok(findings.some((finding) => finding.code === 'provider_not_reconciled'));
  assert.deepEqual(findings.filter((finding) => finding.severity === 'error'), []);
});

test('Square: a key Square says was used with other details is never read as a decline', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-square-'));
  const square = fakeSquare();
  const payments = new SquarePayments({ accessToken: 'test-only-token', locationId: 'LOC1', journalPath: join(folder, 'square.sqlite'), fetchImpl: square.fetchImpl });
  t.after(() => { payments.close(); rmSync(folder, { recursive: true, force: true }); });
  const params = { venueId, orderId: 'order-1', providerId: null, currency: 'USD', amount: 1234, requestedAt: 1, sourceId: 'cnon:card-nonce-ok' };
  square.faults.push({ path: '/v2/payments', mode: 'lose' });
  await assert.rejects(payments.execute('key-1', 'authorize', params), (error) => error.code === 'square_500');
  await assert.rejects(payments.execute('key-1', 'authorize', { ...params, sourceId: 'cnon:other' }), (error) => error.code === 'square_key_reused');
  assert.equal(await payments.lookup('key-1', params, 'authorize'), null, 'unknown, not declined');
  // The original parameters find the original payment.
  await payments.execute('key-1', 'authorize', params);
  assert.equal((await payments.lookup('key-1', params, 'authorize')).result.state, 'confirmed');
});

test('Square on the server: options name the sandbox app, and the page allows only Square, Google Pay and Cardinal scripts', async (t) => {
  const { createApplication } = await import('../src/server.mjs');
  const folder = mkdtempSync(join(tmpdir(), 'rounds-square-app-'));
  const square = fakeSquare();
  const app = await createApplication({ dataDir: folder, workerInterval: 0,
    square: { accessToken: 'test-only-token', locationId: 'LOC1', applicationId: 'sandbox-sq0idb-test', fetchImpl: square.fetchImpl } });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(folder, { recursive: true, force: true }); });
  const options = (await (await fetch(`${url}/api/payment-options`)).json()).data;
  assert.equal(options.provider, 'square_sandbox');
  assert.equal(options.applicationId, 'sandbox-sq0idb-test');
  assert.deepEqual(options.methods, ['card', 'apple_pay', 'google_pay']);
  assert.ok(!JSON.stringify(options).includes('test-only-token'), 'the access token never reaches the browser');
  const csp = (await fetch(url)).headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' https:\/\/sandbox\.web\.squarecdn\.com/);
  assert.doesNotMatch(csp, /squareup\.com[^s]/, 'no production Square host');
});

test('Square: a tab holds until auto-close, lowers the hold to the tab total, then captures exactly that', async (t) => {
  const { service, square } = setup(t);
  service.updateConfig(manager, { tabCloseHour: farLastCall() });
  await assert.rejects(service.openTab(customer, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID() }), code('payment_required'));
  const tab = await service.openTab(customer, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), payment: card });
  assert.equal(tab.state, 'open');
  const [hold] = square.requests;
  assert.equal(hold.body.autocomplete, false);
  assert.equal(hold.body.amount_money.amount, 6000);
  assert.match(hold.body.delay_duration, /^PT\d+M$/);
  const minutes = Number(/^PT(\d+)M$/.exec(hold.body.delay_duration)[1]);
  assert.ok(Math.abs(minutes * 60000 - (tab.autoCloseAt + 6 * 3600 * 1000 - Date.now())) < 5 * 60000);
  service.addTabLine(bartender, tab.id, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version, defaultTip: true });
  assert.equal(closed.order.paymentState, 'capture_confirmed');
  const payment = square.payments.get(service.getOrder(manager, closed.order.id).payment.providerId);
  assert.equal(payment.status, 'COMPLETED');
  assert.equal(payment.total_money.amount, closed.order.total);
  assert.deepEqual(square.requests.filter((request) => request.method !== 'GET').map((request) => request.method + ' ' + request.path.replace(/sq-[^/]+/, 'ID')),
    ['POST /v2/payments', 'PUT /v2/payments/ID', 'POST /v2/payments/ID/complete']);
});

test('Square: a hold that cannot be lowered leaves the tab capture unknown and blocked, never charged at the hold', async (t) => {
  const { service, square } = setup(t, { amountChange: false });
  service.updateConfig(manager, { tabCloseHour: farLastCall() });
  const tab = await service.openTab(customer, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), payment: card });
  service.addTabLine(bartender, tab.id, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version, defaultTip: true });
  assert.equal(closed.order.paymentState, 'capture_outcome_unknown');
  assert.equal([...square.payments.values()][0].status, 'APPROVED');
  assert.equal(square.requests.filter((request) => request.path.endsWith('/complete')).length, 0);
  assert.ok(service.dashboard(manager).reconciliation.some((finding) => finding.code === 'payment_pending'));
});

test('Square: if a tab hold that could not be lowered then expires, the capture ends declined and is an error, not unknown forever', async (t) => {
  const { service, square } = setup(t, { amountChange: false });
  service.updateConfig(manager, { tabCloseHour: farLastCall() });
  const tab = await service.openTab(customer, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), payment: card });
  service.addTabLine(bartender, tab.id, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version, defaultTip: true });
  assert.equal(closed.order.paymentState, 'capture_outcome_unknown');
  // Square lets the hold lapse: CANCELED, still at the hold amount, never lowered.
  [...square.payments.values()][0].status = 'CANCELED';
  const now = Date.now;
  t.after(() => { Date.now = now; });
  Date.now = () => now() + 3600_000;
  await service.tick();
  assert.equal(service.getOrder(manager, closed.order.id).payment.state, 'authorization_expired');
  assert.equal(square.requests.filter((request) => request.path.endsWith('/complete')).length, 0);
  assert.ok(service.dashboard(manager).reconciliation.some((finding) => finding.code === 'tab_capture_failed' && finding.severity === 'error'));
});
