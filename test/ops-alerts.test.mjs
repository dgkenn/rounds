import assert from 'node:assert/strict';
import { createECDH, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RoundsService } from '../src/domain.mjs';
import { createAlerts, reminderEvery } from '../src/alerts.mjs';
import { createApplication } from '../src/server.mjs';

// Monitoring (plan item 6): a token-protected status for an uptime monitor, and an alert loop that tells an operator about
// money trouble once when it starts, every six hours while it lasts, and once when it clears. No guest names, guest ids,
// card data or secrets ever leave in a status or an alert.
const venueId = 'small-victories';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const guestName = 'Jamie Zebrafish';
const input = () => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, customerName: guestName, idempotencyKey: randomUUID() });
const minute = 60_000;
const token = 'ops-token-'.padEnd(48, 'x7');
const webhookUrl = 'https://hooks.example.test/services/T000/B000/SECRETPART';

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-alerts-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const instances = [];
  const open = (options = {}) => { const service = new RoundsService({ ...paths, ...options }); instances.push(service); return service; };
  t.after(() => { for (const instance of instances) instance.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service: open(), open };
}

// A webhook receiver that records what it was sent.
function receiver({ status = 200, fail = false } = {}) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    if (fail) throw new Error('connection refused');
    return { ok: status >= 200 && status < 300, status };
  };
  return { sent, fetchImpl };
}

function alertsFor(service, options = {}) {
  const clock = { now: Date.now() };
  const hook = options.hook ?? receiver();
  const alerts = createAlerts({ service, webhookUrl, fetchImpl: hook.fetchImpl, clock: () => clock.now, interval: 0,
    worker: () => ({ lastTickAt: clock.now }), log: () => {}, ...options });
  return { alerts, clock, hook };
}

async function stuckCapture(service) {
  const order = await service.checkout(customer, input());
  service.simulator.armFault('capture', 'lose_response');
  const claimed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(claimed.payment.state, 'capture_outcome_unknown');
  return claimed;
}

const forbidden = (order) => [guestName, 'Jamie', 'Zebrafish', order.id, order.claimToken, customer.id, token, webhookUrl, 'SECRETPART'].filter(Boolean);
function assertClean(text, order) {
  for (const value of forbidden(order)) assert.ok(!text.includes(value), `alert text must not include ${value}`);
  assert.doesNotMatch(text, /\b\d{13,19}\b/, 'no card-number-like digits');
}

test('a payment unknown for over 10 minutes opens one alert, reminds after 6 hours, and resolves once', async (t) => {
  const { service } = setup(t);
  const order = await stuckCapture(service);
  const { alerts, clock, hook } = alertsFor(service);
  await alerts.run();
  assert.equal(hook.sent.length, 0, 'not yet 10 minutes');
  clock.now += 11 * minute;
  await alerts.run();
  assert.equal(hook.sent.length, 1);
  const [first] = hook.sent;
  assert.equal(first.url, webhookUrl);
  assert.equal(first.init.method, 'POST');
  assert.equal(first.init.headers['Content-Type'], 'application/json');
  assert.ok(first.init.signal, 'the webhook call has a timeout');
  assert.equal(first.body.text, first.body.content, 'Slack reads text, Discord reads content');
  assert.match(first.body.text, /unknown/i);
  assert.match(first.body.text, new RegExp(`order ${order.number}\\b`));
  assert.match(first.body.text, new RegExp(`\\$${(order.money.total / 100).toFixed(2).replace('.', '\\.')}`));
  assertClean(first.body.text, order);

  await alerts.run();
  clock.now += 5 * 3600_000;
  await alerts.run();
  assert.equal(hook.sent.length, 1, 'no repeat inside six hours');
  clock.now += reminderEvery - 5 * 3600_000;
  await alerts.run();
  assert.equal(hook.sent.length, 2, 'a reminder every six hours while it stays open');
  assert.match(hook.sent[1].body.text, /still/i);

  await service.tick({ force: true });
  assert.equal(service.getOrder(manager, order.id).payment.state, 'capture_confirmed');
  await alerts.run();
  assert.equal(hook.sent.length, 3);
  assert.match(hook.sent[2].body.text, /resolved/i);
  await alerts.run();
  clock.now += reminderEvery;
  await alerts.run();
  assert.equal(hook.sent.length, 3, 'a resolved condition stays quiet');
});

test('a restart does not re-fire open alerts; a condition that opens again fires again', async (t) => {
  const { service, open } = setup(t);
  await stuckCapture(service);
  const first = alertsFor(service);
  first.clock.now += 11 * minute;
  await first.alerts.run();
  assert.equal(first.hook.sent.length, 1);
  service.close();
  const restarted = open();
  const second = alertsFor(restarted);
  second.clock.now = first.clock.now + minute;
  await second.alerts.run();
  assert.equal(second.hook.sent.length, 0, 'the alert state lives in the database');
  second.clock.now += reminderEvery;
  await second.alerts.run();
  assert.equal(second.hook.sent.length, 1, 'the reminder schedule survives the restart');
  assert.match(second.hook.sent[0].body.text, /still/i);
});

test('webhook delivery: a failed or hanging webhook is retried in 15 minutes, never on every tick', async (t) => {
  const { service } = setup(t);
  await stuckCapture(service);
  const failing = receiver({ fail: true });
  const { alerts, clock } = alertsFor(service, { hook: failing });
  clock.now += 11 * minute;
  await alerts.run();
  for (let i = 0; i < 5; i++) { clock.now += 10_000; await alerts.run(); }
  assert.equal(failing.sent.length, 1, 'no retry storm');
  clock.now += 15 * minute;
  await alerts.run();
  assert.equal(failing.sent.length, 2, 'retried after 15 minutes');

  const { service: other } = setup(t);
  await stuckCapture(other);
  let calls = 0;
  const hanging = (url, init) => { calls++; return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason))); };
  const slow = alertsFor(other, { fetchImpl: hanging, timeoutMs: 50 });
  slow.clock.now += 11 * minute;
  const started = Date.now();
  await slow.alerts.run();
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 2000, 'the loop gives up on a slow webhook');
});

test('alerts without a webhook still keep their state; an invalid webhook address is refused', async (t) => {
  const { service } = setup(t);
  await stuckCapture(service);
  const logged = [];
  const { alerts, clock } = alertsFor(service, { webhookUrl: null, log: (line) => logged.push(line) });
  clock.now += 11 * minute;
  await alerts.run();
  await alerts.run();
  assert.equal(logged.length, 1, 'logged once, sanitized');
  assert.ok(!logged[0].includes(guestName));
  assert.throws(() => createAlerts({ service, webhookUrl: 'http://hooks.example.test/x' }), /https/);
  assert.throws(() => createAlerts({ service, webhookUrl: 'not a url' }), /https/);
});

test('capture failures, blocked POS, disputes and reconciliation errors each alert; a dispute that changes alerts again', async (t) => {
  const { service } = setup(t);
  const { alerts, clock, hook } = alertsFor(service);
  await alerts.run();
  assert.equal(hook.sent.length, 0, 'a quiet night sends nothing');

  // A capture the provider declines.
  await service.updateConfig(manager, { captureFailure: true });
  const declined = await service.checkout(customer, input());
  const failed = await service.claim(bartender, declined.id, { version: declined.version, eligible: true });
  assert.equal(failed.payment.state, 'capture_failed');
  // A POS sale the simulator blocks.
  await service.updateConfig(manager, { posOffline: true });
  const sold = await service.checkout(customer, input());
  await service.claim(bartender, sold.id, { version: sold.version, eligible: true });
  await service.tick({ force: true });
  assert.equal(service.getOrder(manager, sold.id).pos.state, 'blocked');
  await alerts.run();
  assert.equal(hook.sent.length, 1, 'one message per run, however many conditions open');
  const text = hook.sent[0].body.text;
  assert.match(text, /capture/i);
  assert.match(text, new RegExp(`order ${failed.number}\\b`));
  assert.match(text, /POS/);
  assertClean(text, failed);
  assertClean(text, sold);

  // A chargeback, then the same chargeback lost.
  const paymentId = service.getOrder(manager, sold.id).payment.providerId;
  const dispute = (state) => ({ event_id: randomUUID(), type: 'dispute.state.updated',
    data: { object: { dispute: { id: 'dp-1', state, reason: 'NOT_AS_DESCRIBED', due_at: '2026-12-24T00:00:00Z', amount_money: { amount: 1000, currency: 'USD' }, disputed_payment: { payment_id: paymentId } } } } });
  service.recordProviderEvent(dispute('EVIDENCE_REQUIRED'));
  clock.now += minute;
  await alerts.run();
  assert.equal(hook.sent.length, 2);
  assert.match(hook.sent[1].body.text, /dispute|chargeback/i);
  assert.match(hook.sent[1].body.text, /\$10\.00/);
  assert.doesNotMatch(hook.sent[1].body.text, /capture failed/i, 'conditions already open are not repeated');
  await alerts.run();
  assert.equal(hook.sent.length, 2);
  service.recordProviderEvent(dispute('LOST'));
  await alerts.run();
  assert.equal(hook.sent.length, 3, 'a changed dispute alerts again');
  assert.match(hook.sent[2].body.text, /lost/i);
  assertClean(hook.sent[2].body.text, sold);
  // The lost chargeback is also a reconciliation error, but it is reported once, as a dispute.
  assert.ok(service.dashboard(manager).reconciliation.some((finding) => finding.code === 'dispute_lost'));
  const names = (await alerts.checks()).filter((check) => check.state !== 'ok').map((check) => check.name);
  assert.ok(names.includes('disputes') && names.includes('capture_failures') && names.includes('pos_outbox'));
  assert.ok(!names.includes('reconciliation'), 'dispute_lost and pos_unsynced are left to their own checks');
});

test('a reconciliation error opens an alert; extra checks join the list and a broken one fails safe', async (t) => {
  const { service } = setup(t);
  const order = await service.checkout(customer, input());
  await service.claim(bartender, order.id, { version: order.version, eligible: true });
  // The provider holds a payment Rounds never asked for: an orphan the reconciliation report flags as an error.
  const stray = randomUUID();
  service.simulator.execute(randomUUID(), 'authorize', { venueId, orderId: stray, amount: 500, currency: 'USD', expiresAt: Date.now() + 3600_000 });
  assert.ok(service.dashboard(manager).reconciliation.some((finding) => finding.severity === 'error'));
  const extra = [
    () => [{ key: 'square:connection', name: 'square_connection', state: 'fail', count: 1, venueId, text: 'Square rejected the access token.' }],
    () => { throw new Error('boom'); },
  ];
  const { alerts, hook } = alertsFor(service, { extraChecks: extra });
  await alerts.run();
  const text = hook.sent[0].body.text;
  assert.match(text, /reconciliation/i);
  assert.ok(!text.includes(stray), 'no provider or order uuids');
  assert.match(text, /Square rejected the access token/);
  assert.match(text, /could not run/i);
  const status = await alerts.status();
  assert.equal(status.ok, false);
  assert.equal(status.checks.find((check) => check.name === 'square_connection').state, 'fail');
  for (const name of ['worker', 'payments_unknown', 'payments_pending', 'tab_operations', 'capture_failures', 'pos_outbox', 'closeouts', 'disputes', 'reconciliation']) {
    assert.ok(status.checks.some((check) => check.name === name), `status lists ${name}`);
  }
});

test('a stalled worker is a failing check and an alert', async (t) => {
  const { service } = setup(t);
  const worker = { lastTickAt: Date.now() };
  const { alerts, clock, hook } = alertsFor(service, { worker: () => worker });
  assert.equal((await alerts.status()).ok, true);
  clock.now += 6 * minute;
  const status = await alerts.status();
  assert.equal(status.ok, false);
  const check = status.checks.find((entry) => entry.name === 'worker');
  assert.equal(check.state, 'fail');
  assert.equal(check.oldestMinutes, 6);
  await alerts.run();
  assert.match(hook.sent[0].body.text, /worker/i);
  worker.lastTickAt = clock.now;
  await alerts.run();
  assert.match(hook.sent[1].body.text, /resolved/i);
});

test('venue alerts reach that venue’s managers by Web Push, not guests or former managers', async (t) => {
  const pushed = [];
  const pushFetch = async (url) => { pushed.push(url); return { status: 201 }; };
  const folder = mkdtempSync(join(tmpdir(), 'rounds-alerts-push-'));
  const svc = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'), push: { fetchImpl: pushFetch, subject: 'https://rounds.example' } });
  t.after(() => { svc.close(); rmSync(folder, { recursive: true, force: true }); });
  const keys = () => ({ p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') });
  svc.subscribePush(manager, { endpoint: 'https://fcm.googleapis.com/fcm/send/manager-phone', keys: keys() });
  svc.subscribePush({ ...manager, id: 'manager-gone' }, { endpoint: 'https://fcm.googleapis.com/fcm/send/old-manager', keys: keys() });
  svc.subscribePush(customer, { endpoint: 'https://fcm.googleapis.com/fcm/send/guest-phone', keys: keys() });
  // The same manager's account, ordering as a guest from another phone: that phone gets tab notices, never alerts.
  svc.subscribePush({ ...customer, id: manager.id }, { endpoint: 'https://fcm.googleapis.com/fcm/send/manager-as-guest', keys: keys() });
  assert.throws(() => svc.subscribePush(bartender, { endpoint: 'https://fcm.googleapis.com/fcm/send/bar', keys: keys() }), (error) => error.code === 'forbidden');
  await stuckCapture(svc);
  const { alerts, clock } = alertsFor(svc, { isManager: (venue, id) => venue === venueId && id === manager.id });
  clock.now += 11 * minute;
  await alerts.run();
  assert.deepEqual(pushed, ['https://fcm.googleapis.com/fcm/send/manager-phone']);
});

// ---- HTTP: GET /api/ops/status ------------------------------------------------------------------------------------------

async function app(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-ops-'));
  const clock = { now: Date.now() };
  const application = await createApplication({ dataDir, workerInterval: 0, clock: () => clock.now, alertLog: () => {}, ...options });
  const url = await application.listen(0);
  t.after(async () => { await application.close(); await rm(dataDir, { recursive: true, force: true }); });
  const status = async (headers = {}) => {
    const response = await fetch(`${url}/api/ops/status`, { headers });
    return { status: response.status, text: await response.clone().text(), body: await response.json().catch(() => null) };
  };
  return { application, url, clock, status };
}

test('the ops status is off (404) unless ROUNDS_OPS_TOKEN is set', async (t) => {
  const { status } = await app(t);
  assert.equal((await status()).status, 404);
  assert.equal((await status({ Authorization: `Bearer ${token}` })).status, 404);
});

test('the ops status needs the bearer token, compared in full', async (t) => {
  const { status, url } = await app(t, { opsToken: token });
  assert.equal((await status()).status, 403);
  // A manager's session is not the ops token.
  const manager = (await (await fetch(`${url}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'manager' }) })).json()).data;
  assert.equal((await status({ 'X-Rounds-Session': manager.token })).status, 403);
  assert.equal((await status({ Authorization: `Bearer ${manager.token}` })).status, 403);
  assert.equal((await status({ Authorization: token })).status, 403);
  await assert.rejects(createApplication({ opsToken: 'short' }), /32 characters/);
  assert.equal((await status({ Authorization: `Basic ${token}` })).status, 403);
  assert.equal((await status({ Authorization: `Bearer ${token.slice(0, -1)}` })).status, 403);
  assert.equal((await status({ Authorization: `Bearer ${token}x` })).status, 403);
  assert.equal((await status({ Authorization: `Bearer ${token.slice(0, -1)}y` })).status, 403);
  const ok = await status({ Authorization: `Bearer ${token}` });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.ok, true);
  assert.ok(!Number.isNaN(Date.parse(ok.body.data.checkedAt)));
  for (const check of ok.body.data.checks) {
    assert.deepEqual(Object.keys(check).filter((key) => !['name', 'state', 'count', 'oldestMinutes'].includes(key)), []);
    assert.ok(['ok', 'warn', 'fail'].includes(check.state));
    assert.ok(Number.isSafeInteger(check.count));
  }
  assert.ok(!ok.text.includes(token));
});

test('a payment stuck in unknown for over 10 minutes makes the ops status 503, with no guest data in it', async (t) => {
  const { application, clock, status } = await app(t, { opsToken: token });
  const order = await stuckCapture(application.service);
  const auth = { Authorization: `Bearer ${token}` };
  const early = await status(auth);
  assert.equal(early.status, 200);
  assert.deepEqual(early.body.data.checks.find((check) => check.name === 'payments_unknown').state, 'ok');
  assert.equal(early.body.data.checks.find((check) => check.name === 'payments_unknown').count, 1);
  clock.now += 11 * minute;
  const late = await status(auth);
  assert.equal(late.status, 503);
  assert.equal(late.body.data.ok, false);
  const unknown = late.body.data.checks.find((check) => check.name === 'payments_unknown');
  assert.equal(unknown.state, 'fail');
  assert.equal(unknown.count, 1);
  assert.ok(unknown.oldestMinutes >= 10, 'the clock moved 11 minutes after the app started; the order is a few ms younger');
  assertClean(late.text, order);
  assert.ok(!late.text.includes(String(order.money.total)), 'no amounts in the status either');
});

test('a lost chargeback on a payment Rounds took its fee from tells the owner to repay the fee, in the webhook only', async (t) => {
  const { service } = setup(t);
  const pushed = [];
  service.notifyManagers = async (venue, payload) => { pushed.push(payload); };
  const { alerts, clock, hook } = alertsFor(service);
  const order = await service.checkout(customer, input());
  const sold = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  const paymentId = service.getOrder(manager, sold.id).payment.providerId;
  const dispute = (state) => ({ event_id: randomUUID(), type: 'dispute.state.updated',
    data: { object: { dispute: { id: 'dp-fee', state, reason: 'NOT_AS_DESCRIBED', amount_money: { amount: sold.money.total, currency: 'USD' }, disputed_payment: { payment_id: paymentId } } } } });
  // Only bars connected with their own Square account pay Rounds a fee through Square (the simulator stands in for one here).
  service.payments.platform = true;
  t.after(() => { delete service.payments.platform; });
  service.recordProviderEvent(dispute('EVIDENCE_REQUIRED'));
  await alerts.run();
  assert.doesNotMatch(hook.sent.at(-1).body.text, /fee/i, 'an open dispute says nothing about the fee');
  service.recordProviderEvent(dispute('LOST'));
  clock.now += minute;
  await alerts.run();
  const text = hook.sent.at(-1).body.text;
  assert.match(text, /lost/i);
  assert.match(text, new RegExp(`Square kept Rounds' fee on \\$0\\.94 on order ${sold.number}\\b`));
  assert.ok(pushed.length >= 2, 'managers were pushed the dispute');
  for (const payload of pushed) assert.doesNotMatch(payload.body, /fee|0\.94/i, 'managers never see Rounds’ fee');
});
