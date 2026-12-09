// Real Square SANDBOX contract run (test cards only, no real money). Not part of `npm test`: it needs network access and
// the SQUARE_SANDBOX_* settings. Run: npm run test:square-sandbox (reads .env). It drives the real order service end to end
// with Square's published test tokens and checks Square's own records after each step.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RoundsService } from '../../src/domain.mjs';
import { SquarePayments, squareSettings } from '../../src/payments/square-provider.mjs';

const settings = squareSettings();
const venueId = 'small-victories';
const manager = { venueId, id: 'manager-a', role: 'manager' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const guest = () => ({ venueId, id: `guest-${randomUUID()}`, role: 'customer' });
const round = (sourceId) => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, customerName: 'Sandbox Test', idempotencyKey: randomUUID(),
  payment: { method: 'card', sourceId } });

// Square's payment list is searched from an index that lags a few seconds; ask again until the round's records show.
async function listed(orderId, count = 1) {
  let found = [];
  for (let i = 0; i < 15 && found.length < count; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1000));
    found = ((await squareGet(`/v2/payments?location_id=${settings.locationId}&limit=50`)).payments ?? []).filter((p) => p.reference_id === orderId);
  }
  return found;
}
const providerId = (service, id) => service.getOrder(manager, id).payment.providerId;

async function squareGet(path) {
  const response = await fetch(`https://connect.squareupsandbox.com${path}`, { headers: { Authorization: `Bearer ${settings.accessToken}`, 'Square-Version': '2026-11-18' } });
  return response.json();
}

function setup(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-square-live-'));
  const open = () => new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'),
    payments: () => new SquarePayments({ ...settings, journalPath: join(folder, 'square.sqlite'), ...options }) });
  const service = open();
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service, open, folder };
}

test('Square sandbox: hold, capture on claim, partial refund', { skip: !settings && 'SQUARE_SANDBOX_* not set', timeout: 120_000 }, async (t) => {
  const { service } = setup(t);
  const customer = guest();
  const order = await service.checkout(customer, round('cnon:card-nonce-ok'));
  assert.equal(order.payment.state, 'authorization_confirmed');
  const record = (await squareGet(`/v2/payments/${providerId(service, order.id)}`)).payment;
  assert.equal(record.status, 'APPROVED');
  assert.equal(record.total_money.amount, order.money.total);
  assert.equal(record.reference_id, order.id);

  const claimed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(claimed.payment.state, 'capture_confirmed');
  assert.equal((await squareGet(`/v2/payments/${record.id}`)).payment.status, 'COMPLETED');

  let current = claimed;
  const partial = await service.refund(manager, order.id, { version: current.version, amount: 500, idempotencyKey: randomUUID() });
  // Sandbox refunds usually complete at once; a PENDING one stays unknown until the worker sees COMPLETED.
  for (let i = 0; i < 10 && service.getOrder(manager, order.id).payment.state === 'refund_outcome_unknown'; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    await service.tick({ force: true });
  }
  current = service.getOrder(manager, order.id);
  assert.equal(current.payment.refunded, 500, JSON.stringify(partial.payment));
  assert.equal(current.payment.state, 'partially_refunded');
});

test('Square sandbox: a guest cancel voids the hold', { skip: !settings && 'SQUARE_SANDBOX_* not set', timeout: 60_000 }, async (t) => {
  const { service } = setup(t);
  const customer = guest();
  const order = await service.checkout(customer, round('cnon:card-nonce-ok'));
  const cancelled = await service.cancel(customer, order.id, { version: order.version });
  assert.equal(cancelled.payment.state, 'voided');
  const record = (await squareGet(`/v2/payments/${providerId(service, order.id)}`)).payment;
  assert.equal(record.status, 'CANCELED');
});

test('Square sandbox: declined, bad-CVV and reused tokens never become a hold', { skip: !settings && 'SQUARE_SANDBOX_* not set', timeout: 60_000 }, async (t) => {
  const { service } = setup(t);
  for (const token of ['cnon:card-nonce-declined', 'cnon:card-nonce-rejected-cvv', 'cnon:card-nonce-rejected-postalcode', 'not-a-real-token']) {
    const order = await service.checkout(guest(), round(token));
    assert.equal(order.payment.state, 'authorization_failed', `${token}: ${order.payment.state}`);
    assert.equal(order.fulfillment, 'cancelled');
  }
});

test('Square sandbox: a lost response is recovered by the same key without a second payment', { skip: !settings && 'SQUARE_SANDBOX_* not set', timeout: 60_000 }, async (t) => {
  // The first POST reaches Square, but its answer is thrown away, as if the connection dropped.
  let drop = true;
  const lossy = async (url, init) => {
    const response = await fetch(url, init);
    if (drop && init.method === 'POST' && new URL(url).pathname === '/v2/payments') { drop = false; throw new TypeError('connection reset'); }
    return response;
  };
  const { service } = setup(t, { fetchImpl: lossy });
  const customer = guest();
  const order = await service.checkout(customer, round('cnon:card-nonce-ok'));
  assert.equal(order.payment.state, 'authorization_outcome_unknown');
  await service.tick({ force: true });
  const settled = service.getOrder(customer, order.id);
  assert.equal(settled.payment.state, 'authorization_confirmed');
  await new Promise((r) => setTimeout(r, 4000)); // let a second payment, if one were made, reach the list
  const records = await listed(order.id);
  assert.equal(records.length, 1, 'exactly one Square payment for the round');
  assert.equal(records[0].id, providerId(service, order.id));
  await service.cancel(customer, order.id, { version: settled.version });
});
