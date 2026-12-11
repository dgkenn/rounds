import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RoundsService } from '../src/domain.mjs';
import { SquarePayments } from '../src/payments/square-provider.mjs';
import { verifySquareSignature } from '../src/square-webhooks.mjs';
import { fakeSquare } from './fake-square.mjs';
import { hostedFetch } from './hosted-fetch.mjs';

// Square's side of the money: webhooks (refunds and chargebacks made outside Rounds) and the audit that compares each
// payment with Square's own record. Neither may ever move money or change an order's payment state.
const venueId = 'small-victories';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const card = { method: 'card', sourceId: 'cnon:card-nonce-ok' };
const input = () => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, customerName: 'Jamie Test', idempotencyKey: randomUUID(), payment: card });

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-webhooks-'));
  const square = fakeSquare({ refundStatus: 'COMPLETED' });
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'),
    payments: () => new SquarePayments({ accessToken: 'test-only-token', locationId: 'LOC1', journalPath: join(folder, 'square.sqlite'), fetchImpl: square.fetchImpl }) });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service, square };
}
const findings = (service) => service.dashboard(manager).reconciliation;
const errors = (service) => findings(service).filter((finding) => finding.severity === 'error').map((finding) => finding.code);
async function captured(service) {
  const order = await service.checkout(customer, input());
  return service.claim(bartender, order.id, { version: order.version, eligible: true });
}

test('the audit compares every payment with Square: a clean night has no findings and nothing left unchecked', async (t) => {
  const { service } = setup(t);
  await captured(service);
  const held = await service.checkout(customer, input());
  assert.ok(findings(service).some((finding) => finding.code === 'provider_audit_pending'));
  await service.tick({ force: true });
  assert.deepEqual(findings(service).map((finding) => finding.code), []);
  assert.equal(service.getOrder(manager, held.id).payment.state, 'authorization_confirmed');
});

test('the audit reports Square records that disagree: a refund made in Square, and a capture of a voided round', async (t) => {
  const { service, square } = setup(t);
  const sold = await captured(service);
  const cancelled = await service.checkout(customer, input());
  await service.cancel(customer, cancelled.id, { version: cancelled.version });
  await service.tick({ force: true });
  assert.deepEqual(errors(service), []);
  // Someone refunds $5 in Square's dashboard, and someone completes the cancelled hold.
  const soldPayment = service.getOrder(manager, sold.id).payment.providerId;
  square.refunds.set('rf-outside', { id: 'rf-outside', status: 'COMPLETED', payment_id: soldPayment, location_id: 'LOC1', amount_money: { amount: 500, currency: 'USD' } });
  square.payments.get(service.getOrder(manager, cancelled.id).payment.providerId).status = 'COMPLETED';
  const before = [service.getOrder(manager, sold.id).payment.state, service.getOrder(manager, cancelled.id).payment.state];
  const result = await service.checkProviderNow(manager);
  assert.deepEqual([result.checked, result.mismatches], [2, 2]);
  const report = findings(service).filter((finding) => finding.code === 'provider_record_mismatch');
  assert.deepEqual(report.map((finding) => finding.orderId).sort(), [sold.id, cancelled.id].sort());
  assert.ok(report.some((finding) => /refunded \$5\.00, Rounds \$0\.00/.test(finding.message)));
  assert.ok(report.some((finding) => /Square says COMPLETED/.test(finding.message)));
  // Reporting only: nothing about either order changed.
  assert.deepEqual([service.getOrder(manager, sold.id).payment.state, service.getOrder(manager, cancelled.id).payment.state], before);
  await assert.rejects(service.checkProviderNow(bartender), (error) => error.status === 403);
});

test('a refund webhook from outside Rounds is an error; the same event twice is recorded once; no money or state moves', async (t) => {
  const { service } = setup(t);
  const sold = await captured(service);
  const paymentId = service.getOrder(manager, sold.id).payment.providerId;
  const event = { event_id: randomUUID(), type: 'refund.updated', data: { object: { refund: { id: 'rf-1', payment_id: paymentId, location_id: 'LOC1', status: 'COMPLETED', amount_money: { amount: 700, currency: 'USD' } } } } };
  assert.deepEqual(service.recordProviderEvent(event), { duplicate: false, matched: true });
  assert.deepEqual(service.recordProviderEvent(event), { duplicate: true });
  assert.ok(errors(service).includes('refund_outside_rounds'));
  const order = service.getOrder(manager, sold.id);
  assert.deepEqual([order.payment.state, order.payment.refunded], ['capture_confirmed', 0]);
  // A refund Rounds made itself is not "outside".
  const { service: other } = setup(t);
  const mine = await captured(other);
  await other.refund(manager, mine.id, { amount: 300, idempotencyKey: randomUUID(), version: other.getOrder(manager, mine.id).version });
  const id = other.getOrder(manager, mine.id).payment.providerId;
  other.recordProviderEvent({ event_id: randomUUID(), type: 'refund.updated', data: { object: { refund: { id: 'rf-2', payment_id: id, status: 'COMPLETED', amount_money: { amount: 300, currency: 'USD' } } } } });
  assert.ok(!errors(other).includes('refund_outside_rounds'));
});

test('a chargeback is a warning with its deadline while open, and an error once lost; it never touches the order', async (t) => {
  const { service } = setup(t);
  const sold = await captured(service);
  const paymentId = service.getOrder(manager, sold.id).payment.providerId;
  const dispute = (state) => ({ event_id: randomUUID(), type: state === 'EVIDENCE_REQUIRED' ? 'dispute.created' : 'dispute.state.updated',
    data: { object: { dispute: { id: 'dp-1', state, reason: 'NOT_AS_DESCRIBED', due_at: '2026-12-24T00:00:00Z', amount_money: { amount: 1000, currency: 'USD' }, disputed_payment: { payment_id: paymentId } } } } });
  service.recordProviderEvent(dispute('EVIDENCE_REQUIRED'));
  const warning = findings(service).find((finding) => finding.code === 'payment_disputed');
  assert.equal(warning.orderId, sold.id);
  assert.match(warning.message, /\$10\.00.*by 2026-12-24/);
  service.recordProviderEvent(dispute('LOST'));
  assert.ok(errors(service).includes('dispute_lost'));
  assert.ok(!findings(service).some((finding) => finding.code === 'payment_disputed'));
  assert.equal(service.getOrder(manager, sold.id).payment.state, 'capture_confirmed');
});

test('break round 4: a late, older webhook never takes back a lost chargeback or a finished outside refund', async (t) => {
  const { service } = setup(t);
  const sold = await captured(service);
  const paymentId = service.getOrder(manager, sold.id).payment.providerId;
  const dispute = (state) => ({ event_id: randomUUID(), type: 'dispute.state.updated',
    data: { object: { dispute: { id: 'dp-9', state, amount_money: { amount: 1000, currency: 'USD' }, disputed_payment: { payment_id: paymentId } } } } });
  service.recordProviderEvent(dispute('LOST'));
  // Square can deliver events out of order: an older "evidence required" arrives after the loss.
  service.recordProviderEvent(dispute('EVIDENCE_REQUIRED'));
  assert.ok(errors(service).includes('dispute_lost'));
  const refund = (status) => ({ event_id: randomUUID(), type: 'refund.updated', data: { object: { refund: { id: 'rf-9', payment_id: paymentId,
    location_id: 'LOC1', status, amount_money: { amount: 700, currency: 'USD' } } } } });
  service.recordProviderEvent(refund('COMPLETED'));
  service.recordProviderEvent(refund('PENDING'));
  assert.ok(errors(service).includes('refund_outside_rounds'));
  // A dispute still moving forward is updated as before.
  const open = (state) => ({ ...dispute(state), data: { object: { dispute: { ...dispute(state).data.object.dispute, id: 'dp-10' } } } });
  service.recordProviderEvent(open('EVIDENCE_REQUIRED'));
  service.recordProviderEvent(open('WON'));
  assert.ok(!findings(service).some((finding) => finding.code === 'payment_disputed'));
});

test('webhook signatures: Square’s HMAC over URL and body is accepted; any change, a wrong key or no signature is refused', () => {
  const key = 'test-signature-key';
  const url = 'https://rounds.example/api/webhooks/square';
  const body = Buffer.from(JSON.stringify({ event_id: 'e1', type: 'payment.updated' }));
  const signature = createHmac('sha256', key).update(url + body.toString()).digest('base64');
  assert.equal(verifySquareSignature({ body, signature, key, url }), true);
  assert.equal(verifySquareSignature({ body: Buffer.from(body.toString().replace('e1', 'e2')), signature, key, url }), false);
  assert.equal(verifySquareSignature({ body, signature, key: 'other', url }), false);
  assert.equal(verifySquareSignature({ body, signature, key, url: 'https://evil.example/api/webhooks/square' }), false);
  assert.equal(verifySquareSignature({ body, signature: undefined, key, url }), false);
  assert.equal(verifySquareSignature({ body, signature: 'short', key, url }), false);
});

test('the webhook route: signed events are recorded, unsigned ones refused, and it does not exist without a key', async (t) => {
  const { createApplication } = await import('../src/server.mjs');
  const { hashPassword } = await import('../src/accounts.mjs');
  const owner = { username: 'owner-test', passwordHash: await hashPassword('correct horse 42') };
  const square = fakeSquare();
  const folder = mkdtempSync(join(tmpdir(), 'rounds-webhook-route-'));
  const settings = { environment: 'sandbox', accessToken: 'test-only-token', locationId: 'LOC1', applicationId: 'sandbox-sq0idb-test', fetchImpl: square.fetchImpl };
  const app = await createApplication({ dataDir: folder, workerInterval: 0, owner, publicHost: 'rounds.example', square: { ...settings, webhookSignatureKey: 'k1' } });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(folder, { recursive: true, force: true }); });
  const send = (body, signature) => hostedFetch(`${url}/api/webhooks/square`, { method: 'POST', headers: { Host: 'rounds.example', 'Content-Type': 'application/json',
    ...(signature && { 'x-square-hmacsha256-signature': signature }) }, body });
  const body = JSON.stringify({ event_id: randomUUID(), type: 'payment.updated', data: { object: { payment: { id: 'unknown-payment', location_id: 'LOC1' } } } });
  const sign = (text, key = 'k1') => createHmac('sha256', key).update(`https://rounds.example/api/webhooks/square${text}`).digest('base64');
  assert.equal((await send(body)).status, 403);
  assert.equal((await send(body, sign(body, 'wrong'))).status, 403);
  const ok = await send(body, sign(body));
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).data, { duplicate: false, matched: false });
  assert.deepEqual((await (await send(body, sign(body))).json()).data, { duplicate: true });
  const elsewhere = JSON.stringify({ event_id: randomUUID(), type: 'payment.updated', data: { object: { payment: { id: 'p', location_id: 'OTHER' } } } });
  assert.deepEqual((await (await send(elsewhere, sign(elsewhere))).json()).data, { ignored: true });

  const plain = await createApplication({ dataDir: mkdtempSync(join(tmpdir(), 'rounds-webhook-none-')), workerInterval: 0, owner, publicHost: 'rounds.example', square: settings });
  const plainUrl = await plain.listen(0);
  t.after(() => plain.close());
  assert.equal((await hostedFetch(`${plainUrl}/api/webhooks/square`, { method: 'POST', headers: { Host: 'rounds.example', 'Content-Type': 'application/json' }, body })).status, 404);
});
