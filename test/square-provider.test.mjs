import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { RoundsService } from '../src/domain.mjs';
import { SquarePayments } from '../src/payments/square-provider.mjs';

import { fakeSquare } from './fake-square.mjs';
import { hostedFetch } from './hosted-fetch.mjs';

const venueId = 'oconnors';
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

// Rule change (2026-12-10): Rounds now compares its payments with Square's records, so the old blanket
// provider_not_reconciled warning is gone. A payment not yet compared shows provider_audit_pending until checked.
test('Square: once the audit has read Square, the reconciliation report is clean and has no blanket warning', async (t) => {
  const { service } = setup(t);
  const order = await service.checkout(customer, input());
  await service.claim(bartender, order.id, { version: order.version, eligible: true });
  await service.tick({ force: true });
  let findings = service.dashboard(manager).reconciliation;
  assert.ok(!findings.some((finding) => finding.code === 'provider_not_reconciled'));
  const result = await service.checkProviderNow(manager);
  assert.equal(result.mismatches, 0);
  assert.ok(result.checked >= 1);
  findings = service.dashboard(manager).reconciliation;
  assert.ok(!findings.some((finding) => finding.code === 'provider_audit_pending'));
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
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval' https:\/\/sandbox\.web\.squarecdn\.com/);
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
  // The guest picks the tip (the 25% walk-out close needs the guest asked first: test 'walk-out' in tabs.test.mjs).
  service.requestTabClose(customer, tab.id, { tipBps: 2500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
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
  // The guest picks the tip (the 25% walk-out close needs the guest asked first: test 'walk-out' in tabs.test.mjs).
  service.requestTabClose(customer, tab.id, { tipBps: 2500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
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
  // The guest picks the tip (the 25% walk-out close needs the guest asked first: test 'walk-out' in tabs.test.mjs).
  service.requestTabClose(customer, tab.id, { tipBps: 2500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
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

test('live payments start only on purpose and fully configured; the sandbox never falls back silently', async (t) => {
  const { squareSettings } = await import('../src/payments/square-provider.mjs');
  // Rule changed 2026-12-10 (user decision): live money goes only to bars that connected their own Square account, so live needs the
  // application secret and ROUNDS_TOKEN_KEY, and refuses a direct access token. Full cases: test/square-connect.test.mjs.
  const prod = { SQUARE_APPLICATION_ID: 'sq0idp-x', SQUARE_APPLICATION_SECRET: 's', SQUARE_WEBHOOK_SIGNATURE_KEY: 'k', ROUNDS_TOKEN_KEY: 'a'.repeat(64) };
  assert.equal(squareSettings({}), null);
  assert.equal(squareSettings({ SQUARE_SANDBOX_ACCESS_TOKEN: 's', SQUARE_SANDBOX_LOCATION_ID: 'L', SQUARE_SANDBOX_APPLICATION_ID: 'a' }).environment, 'sandbox');
  assert.throws(() => squareSettings(prod), /ROUNDS_LIVE_PAYMENTS is not on/);
  assert.throws(() => squareSettings({ ...prod, ROUNDS_LIVE_PAYMENTS: 'yes' }), /exactly "on"/);
  assert.throws(() => squareSettings({ ROUNDS_LIVE_PAYMENTS: 'on', SQUARE_APPLICATION_ID: 'x' }), /SQUARE_APPLICATION_SECRET, SQUARE_WEBHOOK_SIGNATURE_KEY, ROUNDS_TOKEN_KEY/);
  assert.throws(() => squareSettings({ ...prod, SQUARE_ACCESS_TOKEN: 'p', ROUNDS_LIVE_PAYMENTS: 'on' }), /each bar’s own connected Square account/);
  assert.equal(squareSettings({ ...prod, ROUNDS_LIVE_PAYMENTS: 'on' }).environment, 'production');

  const { createApplication } = await import('../src/server.mjs');
  const { hashPassword } = await import('../src/accounts.mjs');
  const owner = { username: 'owner-test', passwordHash: await hashPassword('correct horse 42') };
  const square = { environment: 'production', platform: true, applicationId: 'sq0idp-test', applicationSecret: 'test-only-secret', tokenKey: Buffer.alloc(32, 7),
    webhookSignatureKey: 'k' };
  const folder = mkdtempSync(join(tmpdir(), 'rounds-live-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  await assert.rejects(createApplication({ dataDir: folder, workerInterval: 0, square }), /public host and the owner/);
  await assert.rejects(createApplication({ dataDir: folder, workerInterval: 0, square, owner, publicHost: 'rounds.example' }), /replicated storage/);
  await assert.rejects(createApplication({ dataDir: folder, workerInterval: 0, square: { ...square, webhookSignatureKey: null }, owner, publicHost: 'rounds.example', durableStorage: true }), /SQUARE_WEBHOOK_SIGNATURE_KEY/);
  await assert.rejects(createApplication({ dataDir: folder, workerInterval: 0, square: { environment: 'production', accessToken: 't', locationId: 'L', applicationId: 'sq0idp-test', webhookSignatureKey: 'k' },
    owner, publicHost: 'rounds.example', durableStorage: true }), /each bar’s own connected Square account/);
  const app = await createApplication({ dataDir: folder, workerInterval: 0, square, owner, publicHost: 'rounds.example', durableStorage: true });
  const url = await app.listen(0);
  t.after(() => app.close());
  const headers = { Host: 'rounds.example' };
  const health = await (await hostedFetch(`${url}/api/health`, { headers })).json();
  assert.deepEqual([health.data.mode, health.data.productionEnabled], ['live', true]);
  const options = (await (await hostedFetch(`${url}/api/payment-options`, { headers })).json()).data;
  assert.deepEqual([options.provider, options.live, options.sdk], ['square_live', true, 'https://web.squarecdn.com/v1/square.js']);
  const csp = (await hostedFetch(url, { headers })).headers.get('content-security-policy');
  assert.match(csp, /https:\/\/web\.squarecdn\.com/);
  assert.doesNotMatch(csp, /sandbox/, 'a live page never allows sandbox hosts');
});

test('Square live mode talks only to the production host', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-square-live-'));
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return new Response(JSON.stringify({ payment: null }), { status: 200 }); };
  const payments = new SquarePayments({ environment: 'production', accessToken: 'test-only-token', locationId: 'LOC1', journalPath: join(folder, 'j.sqlite'), fetchImpl });
  t.after(() => { payments.close(); rmSync(folder, { recursive: true, force: true }); });
  assert.equal(payments.kind, 'square_live');
  await payments.lookup('k', { currency: 'USD', providerId: 'P1', amount: 100, orderId: 'o' }, 'capture').catch(() => {});
  assert.ok(urls.length && urls.every((url) => url.startsWith('https://connect.squareup.com/')));
});

// Game-the-system round (2026-12-11): a bucket name alone isn't replication. Only the server deploy/start.sh starts under
// Litestream (after restoring) counts, so live payments can't run on a container started some other way.
test('live payments count storage as replicated only when deploy/start.sh runs the server under Litestream', async () => {
  const { replicatedStorage } = await import('../src/server.mjs');
  assert.equal(replicatedStorage({}), false);
  assert.equal(replicatedStorage({ LITESTREAM_BUCKET: 'rounds' }), false);
  assert.equal(replicatedStorage({ LITESTREAM_BUCKET: 'rounds', ROUNDS_REPLICATING: 'yes' }), false);
  assert.equal(replicatedStorage({ LITESTREAM_BUCKET: 'rounds', ROUNDS_REPLICATING: '1' }), true);
  const { readFile } = await import('node:fs/promises');
  const script = await readFile(new URL('../deploy/start.sh', import.meta.url), 'utf8');
  const marked = script.split('\n').filter((line) => line.includes('ROUNDS_REPLICATING=1'));
  assert.equal(marked.length, 1);
  assert.match(marked[0], /^\s*exec litestream replicate .*-exec "env ROUNDS_REPLICATING=1 node src\/server\.mjs"$/);
  assert.match(await readFile(new URL('../Dockerfile', import.meta.url), 'utf8'), /^(?![\s\S]*ROUNDS_REPLICATING)/);
});
