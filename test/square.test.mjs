import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { SquareSandboxClient, sandboxProbeOrderMatches, verifySquareSignature } from '../src/square.mjs';

const expected = { orderId: 'round-1', total: 2449, tip: 400, customerFee: 49, merchantFee: 25 };
const payment = state => ({ id: 'payment-1', reference_id: 'round-1', location_id: 'location-1', total_money: { amount: 2449, currency: 'USD' }, status: state });
function client(handler) { return new SquareSandboxClient({ accessToken: 'test-secret', locationId: 'location-1', merchantId: 'merchant-1', fetchImpl: handler }); }
const response = data => new Response(JSON.stringify(data), { status: 200 });

test('Square sandbox adapter forbids production endpoints and requires location validation', async () => {
  assert.throws(() => new SquareSandboxClient({ accessToken: 'x', locationId: 'y', merchantId: 'z', environment: 'production' }), /sandbox/i);
  const api = client(async () => assert.fail('must not call payment endpoint'));
  await assert.rejects(api.authorize({ ...expected, sourceId: 'cnon:card-nonce-ok', idempotencyKey: 'stable-operation-1' }), /location/i);
});

test('Square authorization preserves full disclosed total, separate tip and immutable key', async () => {
  const calls = [];
  const api = client(async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/locations')) return response({ locations: [{ id: 'location-1', merchant_id: 'merchant-1', status: 'ACTIVE', currency: 'USD' }] });
    return response({ payment: payment('APPROVED') });
  });
  await api.verifyLocation();
  const result = await api.authorize({ ...expected, sourceId: 'cnon:card-nonce-ok', idempotencyKey: 'stable-operation-1' });
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.autocomplete, false);
  assert.equal(body.delay_action, 'CANCEL');
  assert.equal(body.amount_money.amount + body.tip_money.amount, 2449);
  assert.equal(body.app_fee_money.amount, 74);
  assert.equal(body.idempotency_key, 'stable-operation-1');
  assert.equal(result.status, 'APPROVED');
  assert.ok(calls.every(c => c.url.startsWith('https://connect.squareupsandbox.com/')));
});

test('Square capture uses payment identity (CompletePayment has no idempotency key field)', async () => {
  let body;
  const api = client(async (url, init) => {
    if (url.endsWith('/locations')) return response({ locations: [{ id: 'location-1', merchant_id: 'merchant-1', status: 'ACTIVE', currency: 'USD' }] });
    body = JSON.parse(init.body); return response({ payment: payment('COMPLETED') });
  });
  await api.verifyLocation();
  assert.equal((await api.capture('payment-1', expected, 'version-1')).status, 'COMPLETED');
  assert.deepEqual(body, { version_token: 'version-1' });
});

test('wrong location, amount, identity or currency cannot be accepted as verified payment', async () => {
  for (const patch of [{ location_id: 'other' }, { reference_id: 'other' }, { total_money: { amount: 2448, currency: 'USD' } }, { total_money: { amount: 2449, currency: 'EUR' } }, { id: 'another-payment' }]) {
    const api = client(async url => url.endsWith('/locations') ? response({ locations: [{ id: 'location-1', merchant_id: 'merchant-1', status: 'ACTIVE', currency: 'USD' }] }) : response({ payment: { ...payment('COMPLETED'), ...patch } }));
    await api.verifyLocation();
    await assert.rejects(api.getPayment('payment-1', expected), /mismatch/i);
  }
});

test('provider network/5xx outcomes stay unknown; unauthorized and rate-limited failures are classified', async () => {
  for (const [status, classification] of [[401, 'credentials'], [429, 'rate_limit'], [500, 'outcome_unknown']]) {
    const api = client(async () => new Response('{}', { status, headers: { 'Retry-After': '15' } }));
    await assert.rejects(api.verifyLocation(), e => e.classification === classification && (status !== 429 || e.retryAfterMs === 15000));
  }
  const api = client(async () => { throw new TypeError('secret network details'); });
  await assert.rejects(api.verifyLocation(), e => e.classification === 'outcome_unknown' && !e.message.includes('secret'));
});

test('Square signatures bind exact raw body and public notification URL', () => {
  const url = 'https://example.test/webhooks/square';
  const body = '{"event_id":"one"}';
  const signature = createHmac('sha256', 'key').update(url + body).digest('base64');
  assert.equal(verifySquareSignature({ url, rawBody: body, signature, key: 'key' }), true);
  assert.equal(verifySquareSignature({ url, rawBody: body + ' ', signature, key: 'key' }), false);
  assert.equal(verifySquareSignature({ url: url + '/', rawBody: body, signature, key: 'key' }), false);
  assert.equal(verifySquareSignature({ url, rawBody: body, signature: 'x', key: 'key' }), false);
});

test('the sandbox probe recognises its own order before and after the tipped payment', () => {
  const expectedOrder = { referenceId: 'probe-1', locationId: 'location-1', itemTotal: 100 };
  const base = { id: 'order-1', reference_id: 'probe-1', location_id: 'location-1', line_items: [{ total_money: { amount: 100, currency: 'USD' } }] };
  // As created: no payment yet.
  assert.equal(sandboxProbeOrderMatches({ ...base, state: 'OPEN', total_money: { amount: 100, currency: 'USD' } }, expectedOrder), true);
  // As Square returns it once the $0.20 tip is paid (shape read from the sandbox on 2026-12-08).
  assert.equal(sandboxProbeOrderMatches({ ...base, state: 'COMPLETED', total_money: { amount: 120, currency: 'USD' }, total_tip_money: { amount: 20, currency: 'USD' } }, expectedOrder), true);
  // Still strict about anything else.
  assert.equal(sandboxProbeOrderMatches({ ...base, total_money: { amount: 120, currency: 'USD' } }, expectedOrder), false);
  assert.equal(sandboxProbeOrderMatches({ ...base, reference_id: 'other', total_money: { amount: 100, currency: 'USD' } }, expectedOrder), false);
  assert.equal(sandboxProbeOrderMatches({ ...base, location_id: 'other', total_money: { amount: 100, currency: 'USD' } }, expectedOrder), false);
  assert.equal(sandboxProbeOrderMatches({ ...base, total_money: { amount: 100, currency: 'CAD' } }, expectedOrder), false);
  assert.equal(sandboxProbeOrderMatches(undefined, expectedOrder), false);
});
