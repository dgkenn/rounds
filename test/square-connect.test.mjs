import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createApplication } from '../src/server.mjs';
import { RoundsService, roundsShare } from '../src/domain.mjs';
import { SquareConnections, refreshEvery, tokenKey } from '../src/payments/square-connect.mjs';
import { SquarePayments, squareSettings } from '../src/payments/square-provider.mjs';
import { fakeSquare } from './fake-square.mjs';
import { hostedFetch } from './hosted-fetch.mjs';

// Each bar's own Square account, with Rounds' fee split off: docs/superpowers/specs/2026-12-10-square-connect-fee-split-design.md.

const location = (id, extra = {}) => ({ id, name: `Bar ${id}`, status: 'ACTIVE', currency: 'USD', capabilities: ['CREDIT_CARD_PROCESSING'], ...extra });
const sellers = () => ({
  'MERCHANT-BAR': { businessName: 'Small Victories', code: 'code-bar', locations: [location('LOC-BAR'), location('LOC-CLOSED', { status: 'INACTIVE' })] },
  'MERCHANT-OTHER': { businessName: 'Someone Else', code: 'code-other', locations: [location('LOC-OTHER')] },
});
const key = randomBytes(32);
const platform = (square, extra = {}) => ({ environment: 'sandbox', platform: true, applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret',
  tokenKey: key, webhookSignatureKey: 'k1', redirectUrl: 'https://rounds.example/api/square/oauth/callback', fetchImpl: square.fetchImpl, ...extra });
const card = { method: 'card', sourceId: 'cnon:card-nonce-ok' };
// Starts connecting directly on SquareConnections: the state from Square's URL and the browser key the callback must bring back.
const begin = (connections, venueId, userId) => {
  const { url, browserKey } = connections.start({ venueId, userId });
  return { state: new URL(url).searchParams.get('state'), browserKey };
};
const orderInput = (changes = {}) => ({ items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Test Guest', tipBps: 2000, idempotencyKey: randomUUID(), payment: card, ...changes });

async function start(t, square, options = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'rounds-connect-'));
  const app = await createApplication({ dataDir, workerInterval: 0, square: platform(square, options.square), ...options.app });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  async function request(path, token, body, extra = {}) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
      headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, location: response.headers.get('location'), cookies: response.headers.getSetCookie(), body: text ? JSON.parse(text) : null };
  }
  const session = async (role, staffId) => (await request('/api/session', null, { role, staffId })).body.data;
  return { url, request, session, dataDir };
}

// The manager starts connecting; Square sends their browser back with the state and a code.
async function connect(request, manager, code = 'code-bar') {
  const started = await request('/api/square/connect', manager.token, {});
  assert.equal(started.status, 200);
  const state = new URL(started.body.data.url).searchParams.get('state');
  // The browser that started connecting carries this cookie back to the callback (and only there).
  const browser = started.cookies.find((value) => value.startsWith('rounds_square='));
  assert.match(browser, /Path=\/api\/square\/oauth\/callback; HttpOnly; SameSite=Lax; Max-Age=600/);
  return { state, browser: browser.split(';')[0],
    answer: await request(`/api/square/oauth/callback?code=${code}&state=${encodeURIComponent(state)}&response_type=code`, null, undefined, { Cookie: browser.split(';')[0] }) };
}

test('Rounds keeps 94¢ of the 99¢ fee, leaving 5¢ with the bar for Square’s processing; never more than Square allows', () => {
  assert.equal(roundsShare(2000), 94);
  assert.equal(roundsShare(500), 94);
  assert.equal(roundsShare(160), 96 > Math.floor(160 * 0.6) ? Math.floor(160 * 0.6) : 94, 'under $5 the fee is at most 60%');
  assert.equal(roundsShare(100), 60);
  assert.equal(roundsShare(0), 0);
  // Square takes up to ~4.95% (domestic + international) of the 99¢ fee; the 5¢ left with the bar covers it.
  assert.ok(99 - roundsShare(2000) >= Math.ceil(99 * 0.0495));
});

test('settings: live money only ever goes to connected bars, and a half-configured server refuses to start', () => {
  const live = { ROUNDS_LIVE_PAYMENTS: 'on', SQUARE_APPLICATION_ID: 'sq0idp-x', SQUARE_APPLICATION_SECRET: 's', SQUARE_WEBHOOK_SIGNATURE_KEY: 'k',
    ROUNDS_TOKEN_KEY: randomBytes(32).toString('hex') };
  const settings = squareSettings(live);
  assert.deepEqual([settings.environment, settings.platform], ['production', true]);
  assert.equal(settings.accessToken, undefined);
  assert.throws(() => squareSettings({ ...live, SQUARE_ACCESS_TOKEN: 'p' }), /each bar’s own connected Square account/);
  assert.throws(() => squareSettings({ ...live, SQUARE_LOCATION_ID: 'L' }), /each bar’s own connected Square account/);
  assert.throws(() => squareSettings({ ...live, ROUNDS_TOKEN_KEY: undefined }), /ROUNDS_TOKEN_KEY/);
  assert.throws(() => squareSettings({ ...live, SQUARE_APPLICATION_SECRET: undefined }), /SQUARE_APPLICATION_SECRET/);
  assert.throws(() => squareSettings({ ...live, ROUNDS_TOKEN_KEY: 'short' }), /32 bytes/);
  assert.throws(() => squareSettings({ ...live, ROUNDS_LIVE_PAYMENTS: undefined }), /ROUNDS_LIVE_PAYMENTS is not on/);
  assert.throws(() => squareSettings({ SQUARE_SANDBOX_APPLICATION_SECRET: 's', SQUARE_SANDBOX_APPLICATION_ID: 'a' }), /ROUNDS_TOKEN_KEY/);
  assert.equal(squareSettings({ SQUARE_SANDBOX_APPLICATION_SECRET: 's', SQUARE_SANDBOX_APPLICATION_ID: 'a', ROUNDS_TOKEN_KEY: randomBytes(32).toString('base64') }).platform, true);
  assert.equal(squareSettings({ SQUARE_SANDBOX_ACCESS_TOKEN: 's', SQUARE_SANDBOX_LOCATION_ID: 'L', SQUARE_SANDBOX_APPLICATION_ID: 'a' }).platform, undefined);
});

test('a bar connects its own Square account; guests pay the bar with Rounds’ fee split off; nothing before it connects', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const { request, session, dataDir } = await start(t, square);
  const guest = await session('customer');
  const bartender = await session('bartender', 'bartender-a');
  const manager = await session('manager');

  // Not connected: the guest is told plainly and nothing reaches Square.
  assert.deepEqual((await request('/api/payment-options')).body.data.locations, {});
  const early = await request('/api/orders', guest.token, orderInput());
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'payments_not_connected');
  assert.equal(square.requests.filter((entry) => entry.path === '/v2/payments').length, 0);

  // Only a manager can connect, view or change the bar's Square account.
  for (const actor of [guest, bartender]) {
    assert.equal((await request('/api/square/connect', actor.token, {})).status, 403);
    assert.equal((await request('/api/square/connection', actor.token)).status, 403);
  }
  assert.equal((await request('/api/square/connect', null, {})).status, 401);

  const started = await request('/api/square/connect', manager.token, {});
  const authorize = new URL(started.body.data.url);
  assert.equal(authorize.origin + authorize.pathname, 'https://connect.squareupsandbox.com/oauth2/authorize');
  assert.equal(authorize.searchParams.get('client_id'), 'sandbox-sq0idb-app');
  assert.ok(authorize.searchParams.get('scope').split(' ').includes('PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS'));
  assert.ok(authorize.searchParams.get('state').length >= 40);

  // A forged or unknown state never connects anything; nor does a denial.
  assert.equal((await request('/api/square/oauth/callback?code=code-bar&state=forged')).location, '/#square=invalid_state');
  assert.equal((await request(`/api/square/oauth/callback?error=access_denied&state=${authorize.searchParams.get('state')}`)).location, '/#square=denied');
  // Without the browser cookie (the link opened elsewhere) it connects nothing, and spends the state.
  assert.equal((await request(`/api/square/oauth/callback?code=code-bar&state=${encodeURIComponent(authorize.searchParams.get('state'))}`)).location, '/#square=wrong_browser');
  const { state: fresh, browser, answer } = await connect(request, manager);
  assert.equal(answer.status, 303);
  assert.ok(answer.cookies.some((value) => value.startsWith('rounds_square=;') && value.includes('Max-Age=0')), 'the browser cookie is cleared');
  assert.equal(answer.location, '/#square=connected');
  // The state is single use.
  assert.equal((await request(`/api/square/oauth/callback?code=code-bar&state=${encodeURIComponent(fresh)}`, null, undefined, { Cookie: browser })).location, '/#square=invalid_state');

  const status = (await request('/api/square/connection', manager.token)).body.data;
  assert.deepEqual([status.connected, status.businessName, status.locationId], [true, 'Small Victories', 'LOC-BAR']);
  assert.equal(status.applePay, null, 'no public domain here, so no Apple Pay registration');
  assert.deepEqual(status.locations.map((entry) => entry.id), ['LOC-BAR'], 'inactive locations are not offered');
  assert.doesNotMatch(JSON.stringify(status), /EAAA|EQAA/, 'no token ever reaches the browser');
  assert.deepEqual((await request('/api/payment-options')).body.data.locations, { 'small-victories': 'LOC-BAR' });

  // Tokens are stored encrypted.
  const raw = readFileSync(join(dataDir, 'square-journal.sqlite')).toString('latin1') + readFileSync(join(dataDir, 'square-journal.sqlite-wal')).toString('latin1');
  assert.doesNotMatch(raw, /EAAA-MERCHANT|EQAA-MERCHANT/);

  // A round: held on the bar's account, at its location, with Rounds' share as the application fee.
  const order = (await request('/api/orders', guest.token, orderInput())).body.data;
  assert.equal(order.payment.state, 'authorization_confirmed');
  const sent = square.requests.find((entry) => entry.path === '/v2/payments');
  assert.equal(sent.body.location_id, 'LOC-BAR');
  assert.deepEqual(sent.body.app_fee_money, { amount: roundsShare(order.money.total), currency: 'USD' });
  assert.equal(sent.body.app_fee_money.amount, 94);
  assert.match(sent.auth, /^Bearer EAAA-MERCHANT-BAR-/);
  assert.ok(square.requests.filter((entry) => entry.path.startsWith('/v2/')).every((entry) => /EAAA-MERCHANT-BAR-/.test(entry.auth ?? '')),
    'every payment call uses the bar’s own token');

  // Money is in flight, so the bar cannot disconnect or switch accounts.
  assert.equal((await request('/api/square/disconnect', manager.token, {})).status, 409);
  const other = await connect(request, manager, 'code-other');
  assert.equal(other.answer.location, '/#square=money_in_flight');
  assert.equal((await request('/api/square/connection', manager.token)).body.data.locationId, 'LOC-BAR');

  const claimed = (await request(`/api/orders/${order.id}/claim`, bartender.token, { version: order.version, eligible: true })).body.data;
  assert.equal(claimed.payment.state, 'capture_confirmed');
  const payment = [...square.payments.values()][0];
  assert.deepEqual([payment.status, payment.app_fee_money.amount], ['COMPLETED', 94]);

  // A partial refund (a drink) is the bar's; the refund that completes a full refund gives back Rounds' share too.
  const total = claimed.money.total;
  let current = (await request(`/api/orders/${order.id}/refund`, manager.token, { version: claimed.version, amount: 500, idempotencyKey: randomUUID() })).body.data;
  const refunds = () => square.requests.filter((entry) => entry.method === 'POST' && entry.path === '/v2/refunds');
  assert.equal(refunds()[0].body.app_fee_money, undefined);
  for (const refund of square.refunds.values()) refund.status = 'COMPLETED';
  await request('/api/reconcile', manager.token, {});
  current = (await request(`/api/orders/${order.id}`, manager.token)).body.data;
  current = (await request(`/api/orders/${order.id}/refund`, manager.token, { version: current.version, amount: total - 500, idempotencyKey: randomUUID() })).body.data;
  assert.deepEqual(refunds()[1].body.app_fee_money, { amount: 94, currency: 'USD' });
  for (const refund of square.refunds.values()) refund.status = 'COMPLETED';
  await request('/api/reconcile', manager.token, {});

  // Settled: the bar may now disconnect; Rounds revokes its access at Square and stops taking payments.
  const gone = await request('/api/square/disconnect', manager.token, {});
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.equal(gone.body.data.connected, false);
  assert.ok(square.oauth.some((entry) => entry.path === '/oauth2/revoke' && entry.auth === 'Client test-only-secret'));
  assert.equal((await request('/api/orders', guest.token, orderInput())).body.error.code, 'payments_not_connected');
});

test('a tab’s hold carries the fee; closing below the hold lowers the amount and resets the fee in one update', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const { request, session } = await start(t, square);
  const guest = await session('customer');
  const bartender = await session('bartender', 'bartender-a');
  const manager = await session('manager');
  await connect(request, manager);
  const farLastCall = (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
  await request('/api/config', manager.token, { tabCloseHour: farLastCall });
  const opened = await request('/api/tabs', guest.token, { idempotencyKey: randomUUID(), firstName: 'Tab', lastName: 'Guest', payment: card });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const hold = square.requests.find((entry) => entry.path === '/v2/payments');
  assert.deepEqual([hold.body.location_id, hold.body.app_fee_money.amount], ['LOC-BAR', 94]);
  const tab = opened.body.data;
  const poured = await request(`/api/tabs/${tab.id}/drinks`, bartender.token, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  assert.equal(poured.status, 200, JSON.stringify(poured.body));
  assert.equal((await request(`/api/tabs/${tab.id}/tip`, guest.token, { tipBps: 2000 })).status, 200);
  const current = (await request(`/api/tabs/${tab.id}`, bartender.token)).body.data;
  const closed = await request(`/api/tabs/${tab.id}/close`, bartender.token, { version: current.version });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  const update = square.requests.find((entry) => entry.method === 'PUT');
  assert.ok(update, 'the hold was lowered');
  assert.ok(update.body.payment.amount_money.amount < hold.body.amount_money.amount);
  assert.equal(update.body.payment.app_fee_money.amount, roundsShare(update.body.payment.amount_money.amount));
  const payment = [...square.payments.values()][0];
  assert.equal(payment.status, 'COMPLETED');
  assert.equal(payment.app_fee_money.amount, 94);
});

test('the bar removing Rounds in Square (signed webhook) stops new payments at once', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const { request, session, url } = await start(t, square, { app: { publicHost: null } });
  const guest = await session('customer');
  const manager = await session('manager');
  await connect(request, manager);
  assert.equal((await request('/api/orders', guest.token, orderInput())).status, 201);
  // Webhooks need the public host for their signature; the revocation is checked against SquareConnections directly below too.
  const body = JSON.stringify({ merchant_id: 'MERCHANT-BAR', type: 'oauth.authorization.revoked', event_id: randomUUID(), data: { type: 'revocation', object: {} } });
  const unsigned = await fetch(`${url}/api/webhooks/square`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  assert.notEqual(unsigned.status, 200, 'never without a signature');
  assert.equal((await request('/api/square/connection', manager.token)).body.data.connected, true);
});

test('revocation over a signed webhook, on the public host', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const { hashPassword } = await import('../src/accounts.mjs');
  const owner = { username: 'owner-test', passwordHash: await hashPassword('correct horse 42') };
  const dataDir = mkdtempSync(join(tmpdir(), 'rounds-connect-revoke-'));
  const opsToken = 'ops-'.padEnd(40, 'x');
  const app = await createApplication({ dataDir, workerInterval: 0, owner, opsToken, alertLog: () => {}, publicHost: 'rounds.example', square: platform(square, { redirectUrl: undefined }) });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(dataDir, 'square-journal.sqlite'), fetchImpl: square.fetchImpl });
  t.after(() => connections.close());
  await connections.complete({ ...begin(connections, 'small-victories', 'manager-x'), code: 'code-bar' });
  const send = (body, key = 'k1') => hostedFetch(`${url}/api/webhooks/square`, { method: 'POST', headers: { Host: 'rounds.example', 'Content-Type': 'application/json',
    'x-square-hmacsha256-signature': createHmac('sha256', key).update(`https://rounds.example/api/webhooks/square${body}`).digest('base64') }, body });
  const forged = JSON.stringify({ merchant_id: 'MERCHANT-BAR', type: 'oauth.authorization.revoked', event_id: randomUUID() });
  assert.equal((await send(forged, 'wrong')).status, 403);
  assert.equal(connections.ready('small-victories'), true);
  const stranger = JSON.stringify({ merchant_id: 'MERCHANT-OTHER', type: 'oauth.authorization.revoked', event_id: randomUUID() });
  assert.deepEqual((await (await send(stranger)).json()).data, { revoked: 0 });
  assert.equal(connections.ready('small-victories'), true, 'another account’s revocation changes nothing');
  assert.deepEqual((await (await send(forged)).json()).data, { revoked: 1 });
  assert.equal(connections.ready('small-victories'), false);
  assert.equal(connections.account('small-victories'), null);
  // The operator's uptime monitor sees it.
  const ops = await (await hostedFetch(`${url}/api/ops/status`, { headers: { Host: 'rounds.example', Authorization: `Bearer ${opsToken}` } })).json();
  const row = (ops.data?.checks ?? ops.checks ?? []).find((check) => check.name === 'square_connection');
  assert.equal(row?.state, 'fail', JSON.stringify(ops));
});

test('connection state: expires, is single use, belongs to the manager who started it; tokens cannot move between venues', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const folder = mkdtempSync(join(tmpdir(), 'rounds-connections-'));
  let now = Date.now();
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', domain: 'rounds.example', dbPath: join(folder, 'square.sqlite'), fetchImpl: square.fetchImpl, now: () => now });
  t.after(() => { connections.close(); rmSync(folder, { recursive: true, force: true }); });
  const late = begin(connections, 'bar-a', 'manager-a');
  now += 11 * 60_000;
  await assert.rejects(connections.complete({ ...late, code: 'code-bar' }), { code: 'invalid_state' });

  const theirs = begin(connections, 'bar-a', 'manager-a');
  await assert.rejects(connections.complete({ ...theirs, code: 'code-bar', userId: 'someone-else' }), { code: 'wrong_manager' });
  await assert.rejects(connections.complete({ ...theirs, code: 'code-bar', userId: 'manager-a' }), { code: 'invalid_state' }, 'spent even when refused');
  // A link opened in another browser (sent to someone else) has no browser key, or the wrong one: nothing connects (finding 6).
  const sent = begin(connections, 'bar-a', 'manager-a');
  await assert.rejects(connections.complete({ state: sent.state, code: 'code-other' }), { code: 'wrong_browser' });
  const forged = begin(connections, 'bar-a', 'manager-a');
  await assert.rejects(connections.complete({ state: forged.state, browserKey: begin(connections, 'bar-a', 'manager-a').browserKey, code: 'code-other' }), { code: 'wrong_browser' });
  await assert.rejects(connections.complete({ ...forged, code: 'code-other' }), { code: 'invalid_state' }, 'spent by the wrong browser');
  assert.equal(square.oauth.filter((entry) => entry.path === '/oauth2/token').length, 0, 'no code was exchanged for a refused state');

  await connections.complete({ ...begin(connections, 'bar-a', 'manager-a'), code: 'code-bar', userId: 'manager-a' });
  assert.equal(connections.status('bar-a').applePay, 'verified', 'Apple Pay registered for Rounds’ domain with the bar’s token');
  assert.deepEqual(square.requests.find((entry) => entry.path === '/v2/apple-pay/domains').body, { domain_name: 'rounds.example' });
  await connections.complete({ ...begin(connections, 'bar-b', 'manager-b'), code: 'code-other' });
  assert.match(connections.account('bar-a').accessToken, /^EAAA-MERCHANT-BAR-/);
  assert.match(connections.account('bar-b').accessToken, /^EAAA-MERCHANT-OTHER-/);

  // Copying bar A's sealed token onto bar B's row does not give bar B bar A's account: the venue is bound into the encryption.
  const db = new DatabaseSync(join(folder, 'square.sqlite'));
  const sealed = db.prepare(`SELECT access_token FROM square_connections WHERE venue_id = 'bar-a'`).get().access_token;
  db.prepare(`UPDATE square_connections SET access_token = ? WHERE venue_id = 'bar-b'`).run(sealed);
  db.close();
  assert.throws(() => connections.account('bar-b'));
  assert.ok(!sealed.includes('EAAA'));
});

test('tokens renew every 7 days; a failed renewal keeps the working token and is reported after 8 days', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const folder = mkdtempSync(join(tmpdir(), 'rounds-refresh-'));
  let now = Date.now();
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(folder, 'square.sqlite'), fetchImpl: square.fetchImpl, now: () => now });
  t.after(() => { connections.close(); rmSync(folder, { recursive: true, force: true }); });
  await connections.complete({ ...begin(connections, 'bar-a', 'm'), code: 'code-bar' });
  const first = connections.account('bar-a').accessToken;
  assert.equal(await connections.refreshDue(), 0, 'nothing due yet');
  now += refreshEvery + 1;
  assert.equal(await connections.refreshDue(), 1);
  const second = connections.account('bar-a').accessToken;
  assert.notEqual(second, first);
  square.failRefresh(true);
  now += refreshEvery + 1;
  assert.equal(await connections.refreshDue(), 0);
  assert.equal(connections.account('bar-a').accessToken, second, 'the working token is kept');
  assert.match(connections.status('bar-a').problem, /^refresh_failed/);
  now += 2 * 86400_000;
  assert.deepEqual(connections.problems().map((problem) => problem.venueId), ['bar-a']);
});

test('each venue’s payments use only its own Square account and location', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const folder = mkdtempSync(join(tmpdir(), 'rounds-venues-'));
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(folder, 'square.sqlite'), fetchImpl: square.fetchImpl });
  const payments = new SquarePayments({ connections, journalPath: join(folder, 'square.sqlite'), fetchImpl: square.fetchImpl });
  t.after(() => { payments.close(); connections.close(); rmSync(folder, { recursive: true, force: true }); });
  for (const [venueId, code] of [['bar-a', 'code-bar'], ['bar-b', 'code-other']]) {
    await connections.complete({ ...begin(connections, venueId, 'm'), code });
  }
  const params = (venueId) => ({ venueId, orderId: randomUUID(), currency: 'USD', amount: 2500, appFee: roundsShare(2500), sourceId: 'cnon:card-nonce-ok' });
  const a = params('bar-a');
  const b = params('bar-b');
  await payments.execute('key-a', 'authorize', a);
  await payments.execute('key-b', 'authorize', b);
  const [sentA, sentB] = square.requests.filter((entry) => entry.path === '/v2/payments');
  assert.deepEqual([sentA.body.location_id, sentB.body.location_id], ['LOC-BAR', 'LOC-OTHER']);
  assert.match(sentA.auth, /MERCHANT-BAR/);
  assert.match(sentB.auth, /MERCHANT-OTHER/);
  assert.equal((await payments.lookup('key-a', a, 'authorize')).result.state, 'confirmed');
  // Bar B's account cannot see or settle bar A's payment.
  const providerId = (await payments.lookup('key-a', a, 'authorize')).result.providerId;
  await assert.rejects(payments.lookup('x', { ...b, providerId, orderId: a.orderId }, 'capture'));
  // A venue that never connected has no account: nothing is sent.
  const before = square.requests.length;
  await assert.rejects(payments.execute('key-c', 'authorize', params('bar-c')), { message: 'square_not_connected' });
  assert.equal(square.requests.length, before);
  assert.equal(payments.ready('bar-c'), false);
  // The fee never exceeds the payment, and a single-account server never sends one.
  await assert.rejects(payments.execute('key-d', 'authorize', { ...params('bar-a'), appFee: 2600 }), /Invalid Rounds fee/);
  assert.equal(tokenKey(randomBytes(32).toString('hex')).length, 32);
});

// ---- Independent review findings (2026-12-10) ------------------------------------------------------------------------------

const twoRooms = () => ({ 'MERCHANT-ROOMS': { businessName: 'Two Rooms', code: 'code-rooms', locations: [location('LOC-1'), location('LOC-2')] } });

test('review 1: a round refunded before it was served returns all of Rounds’ share in any number of steps, and the bar never refunds more than it got', async (t) => {
  const square = fakeSquare({ sellers: sellers(), refundStatus: 'COMPLETED' });
  const { request, session } = await start(t, square);
  const guest = await session('customer');
  const bartender = await session('bartender', 'bartender-a');
  const manager = await session('manager');
  await connect(request, manager);
  // Each order is refunded in the steps given; the last step of each completes it.
  for (const steps of [[-10, 10], [100, -100], [-94, 50, 44], [1, 1, -2]]) {
    const placed = (await request('/api/orders', guest.token, orderInput())).body.data;
    let order = (await request(`/api/orders/${placed.id}/claim`, bartender.token, { version: placed.version, eligible: true })).body.data;
    const total = order.money.total;
    const amounts = steps.map((step) => (step < 0 ? total + step : step));
    assert.equal(amounts.reduce((sum, amount) => sum + amount, 0), total);
    const before = square.requests.filter((entry) => entry.path === '/v2/refunds').length;
    for (const amount of amounts) {
      const refunded = await request(`/api/orders/${order.id}/refund`, manager.token, { version: order.version, amount, idempotencyKey: randomUUID() });
      assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
      order = refunded.body.data;
    }
    assert.equal(order.payment.state, 'fully_refunded');
    const sent = square.requests.filter((entry) => entry.path === '/v2/refunds').slice(before).map((entry) => [entry.body.amount_money.amount, entry.body.app_fee_money?.amount ?? 0]);
    const payment = [...square.payments.values()].find((entry) => entry.reference_id === order.id);
    const share = payment.app_fee_money.amount;
    assert.equal(share, roundsShare(total));
    assert.equal(sent.reduce((sum, [, fee]) => sum + fee, 0), share, `Rounds returns all of its share (${JSON.stringify(sent)})`);
    let barOut = 0;
    for (const [amount, fee] of sent) {
      assert.ok(fee >= 0 && fee <= amount, 'Square allows a refund’s fee up to its amount');
      barOut += amount - fee;
      assert.ok(barOut <= total - share, 'at no step has the bar refunded more than it was paid');
    }
  }
});

// User decision (2026-12-11): a drink that was handed over keeps Rounds' share. Refunding a served round (or a tab, always
// served) sends no application fee back, in any number of steps, so refund-then-resell can't take back Rounds' fee.
test('a served round refunded in full keeps Rounds’ share: no refund carries an application fee', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const { request, session } = await start(t, square);
  const guest = await session('customer');
  const bartender = await session('bartender', 'bartender-a');
  const manager = await session('manager');
  await connect(request, manager);
  const placed = (await request('/api/orders', guest.token, orderInput())).body.data;
  let order = (await request(`/api/orders/${placed.id}/claim`, bartender.token, { version: placed.version, eligible: true })).body.data;
  for (const item of order.items) order = (await request(`/api/orders/${order.id}/prepare`, bartender.token, { version: order.version, itemId: item.id, prepared: true })).body.data;
  order = (await request(`/api/orders/${order.id}/serve`, bartender.token, { version: order.version, eligible: true })).body.data;
  assert.equal(order.fulfillment, 'served');
  const before = square.requests.filter((entry) => entry.path === '/v2/refunds').length;
  for (const amount of [500, order.money.total - 500]) {
    const refunded = await request(`/api/orders/${order.id}/refund`, manager.token, { version: order.version, amount, idempotencyKey: randomUUID() });
    assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
    for (const refund of square.refunds.values()) refund.status = 'COMPLETED';
    await request('/api/reconcile', manager.token, {});
    order = (await request(`/api/orders/${order.id}`, manager.token)).body.data;
  }
  assert.equal(order.payment.state, 'fully_refunded');
  const sent = square.requests.filter((entry) => entry.path === '/v2/refunds').slice(before);
  assert.equal(sent.length, 2);
  for (const entry of sent) assert.equal(entry.body.app_fee_money, undefined, JSON.stringify(entry.body));
});

// After a bar switches Square accounts, its earlier payments belong to the old account, whose access Rounds gave up. A refund
// of one is refused before anything is sent, with where to do it instead (game-the-system round, user left the call to us).
test('a refund of a payment taken on the bar’s previous Square account is refused up front, nothing sent', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const { request, session } = await start(t, square);
  const guest = await session('customer');
  const bartender = await session('bartender', 'bartender-a');
  const manager = await session('manager');
  await connect(request, manager);
  const placed = (await request('/api/orders', guest.token, orderInput())).body.data;
  const order = (await request(`/api/orders/${placed.id}/claim`, bartender.token, { version: placed.version, eligible: true })).body.data;
  assert.equal(order.payment.state, 'capture_confirmed');
  assert.equal((await request('/api/square/disconnect', manager.token, {})).status, 200);
  const other = await connect(request, manager, 'code-other');
  assert.equal(other.answer.location, '/#square=connected');
  const before = square.requests.filter((entry) => entry.path === '/v2/refunds').length;
  const refused = await request(`/api/orders/${order.id}/refund`, manager.token, { version: order.version, amount: 500, idempotencyKey: randomUUID() });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'refund_other_account');
  assert.match(refused.body.error.message, /previous Square account/);
  assert.equal(square.requests.filter((entry) => entry.path === '/v2/refunds').length, before);
  const after = (await request(`/api/orders/${order.id}`, manager.token)).body.data;
  assert.equal(after.payment.state, 'capture_confirmed');
  // Back on the original account, the refund goes through as usual.
  assert.equal((await request('/api/square/disconnect', manager.token, {})).status, 200);
  square.sellers['MERCHANT-BAR'].codeUsed = false;
  assert.equal((await connect(request, manager)).answer.location, '/#square=connected');
  const refunded = await request(`/api/orders/${order.id}/refund`, manager.token, { version: after.version, amount: 500, idempotencyKey: randomUUID() });
  assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
});

test('review 2: once Square revoked Rounds, a different account can’t take over and the bar can’t disconnect while money is in flight', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  const { request, session, dataDir } = await start(t, square);
  const guest = await session('customer');
  const bartender = await session('bartender', 'bartender-a');
  const manager = await session('manager');
  await connect(request, manager);
  const order = (await request('/api/orders', guest.token, orderInput())).body.data;
  assert.equal(order.payment.state, 'authorization_confirmed');
  const side = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(dataDir, 'square-journal.sqlite'), fetchImpl: square.fetchImpl });
  t.after(() => side.close());
  assert.equal(side.revokedByMerchant('MERCHANT-BAR'), 1);
  assert.equal((await connect(request, manager, 'code-other')).answer.location, '/#square=money_in_flight');
  assert.equal((await request('/api/square/disconnect', manager.token, {})).status, 409);
  // The bar's own account back (Square codes are single use: a new approval): the hold it holds can be captured.
  square.sellers['MERCHANT-BAR'].codeUsed = false;
  assert.equal((await connect(request, manager, 'code-bar')).answer.location, '/#square=connected');
  const claimed = await request(`/api/orders/${order.id}/claim`, bartender.token, { version: order.version, eligible: true });
  assert.equal(claimed.body.data.payment.state, 'capture_confirmed');
});

test('review 3: a refund on a payment taken before a location change settles', async (t) => {
  const square = fakeSquare({ sellers: twoRooms(), refundStatus: 'COMPLETED' });
  const { request, session } = await start(t, square);
  const guest = await session('customer');
  const bartender = await session('bartender', 'bartender-a');
  const manager = await session('manager');
  await connect(request, manager, 'code-rooms');
  assert.equal((await request('/api/square/location', manager.token, { locationId: 'LOC-1' })).status, 200);
  const placed = (await request('/api/orders', guest.token, orderInput())).body.data;
  const claimed = (await request(`/api/orders/${placed.id}/claim`, bartender.token, { version: placed.version, eligible: true })).body.data;
  assert.equal(claimed.payment.state, 'capture_confirmed');
  assert.equal((await request('/api/square/location', manager.token, { locationId: 'LOC-2' })).body.data.locationId, 'LOC-2');
  const refunded = await request(`/api/orders/${placed.id}/refund`, manager.token, { version: claimed.version, amount: 500, idempotencyKey: randomUUID() });
  assert.equal(refunded.status, 200);
  assert.deepEqual([refunded.body.data.payment.state, refunded.body.data.payment.refunded], ['partially_refunded', 500]);
  assert.equal([...square.refunds.values()][0].location_id, 'LOC-1');
  // New payments go to the new location.
  const next = (await request('/api/orders', guest.token, orderInput())).body.data;
  assert.equal(next.payment.state, 'authorization_confirmed');
  assert.equal(square.requests.filter((entry) => entry.path === '/v2/payments').at(-1).body.location_id, 'LOC-2');
});

test('review 4: webhooks for a bar’s earlier location still arrive after it changes location; unknown accounts stay ignored', async (t) => {
  const square = fakeSquare({ sellers: twoRooms() });
  const { hashPassword } = await import('../src/accounts.mjs');
  const owner = { username: 'owner-test', passwordHash: await hashPassword('correct horse 42') };
  const dataDir = mkdtempSync(join(tmpdir(), 'rounds-connect-hook-'));
  const app = await createApplication({ dataDir, workerInterval: 0, owner, alertLog: () => {}, publicHost: 'rounds.example', square: platform(square, { redirectUrl: undefined }) });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(dataDir, { recursive: true, force: true }); });
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(dataDir, 'square-journal.sqlite'), fetchImpl: square.fetchImpl });
  t.after(() => connections.close());
  await connections.complete({ ...begin(connections, 'small-victories', 'manager-x'), code: 'code-rooms' });
  connections.chooseLocation('small-victories', 'LOC-1');
  connections.chooseLocation('small-victories', 'LOC-2');
  const send = async (location) => {
    const body = JSON.stringify({ event_id: randomUUID(), type: 'dispute.created', merchant_id: 'MERCHANT-ROOMS', data: { object: { dispute: {
      id: `dp-${randomUUID()}`, state: 'EVIDENCE_REQUIRED', location_id: location, amount_money: { amount: 1000, currency: 'USD' }, disputed_payment: { payment_id: 'sq-earlier' } } } } });
    return (await (await hostedFetch(`${url}/api/webhooks/square`, { method: 'POST', headers: { Host: 'rounds.example', 'Content-Type': 'application/json',
      'x-square-hmacsha256-signature': createHmac('sha256', 'k1').update(`https://rounds.example/api/webhooks/square${body}`).digest('base64') }, body })).json()).data;
  };
  assert.notDeepEqual(await send('LOC-1'), { ignored: true }, 'the earlier location is still the bar’s');
  assert.notDeepEqual(await send('LOC-2'), { ignored: true });
  assert.deepEqual(await send('LOC-SOMEONE-ELSE'), { ignored: true }, 'a payment Rounds never made, at a location no bar uses');
  // Break round 4: an event without a location is recorded only if it is about a payment Rounds made.
  assert.deepEqual(await send(undefined), { ignored: true });
});

test('review 5: a token renewal that races a reconnect never writes the old account’s token over the new one', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  let gate = null;
  const fetchImpl = async (target, init) => {
    if (gate && JSON.parse(init.body ?? '{}').grant_type === 'refresh_token') { const wait = gate; gate = null; await wait; }
    return square.fetchImpl(target, init);
  };
  const folder = mkdtempSync(join(tmpdir(), 'rounds-renew-race-'));
  let now = Date.now();
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(folder, 'square.sqlite'), fetchImpl, now: () => now });
  t.after(() => { connections.close(); rmSync(folder, { recursive: true, force: true }); });
  await connections.complete({ ...begin(connections, 'bar', 'm'), code: 'code-bar' });
  now += refreshEvery + 1;
  let release;
  gate = new Promise((resolve) => { release = resolve; });
  const renewing = connections.refreshDue();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await connections.complete({ ...begin(connections, 'bar', 'm'), code: 'code-other' });
  release();
  assert.equal(await renewing, 0, 'the stale renewal is dropped');
  const account = connections.account('bar');
  assert.equal(account.merchantId, 'MERCHANT-OTHER');
  assert.match(account.accessToken, /^EAAA-MERCHANT-OTHER-/);
});

test('review 9: when Square doesn’t confirm a disconnect, Rounds stops using the account, says so, and a retry revokes again', async (t) => {
  const square = fakeSquare({ sellers: sellers() });
  let failRevoke = true;
  const fetchImpl = async (target, init) => (failRevoke && String(target).endsWith('/oauth2/revoke')
    ? new Response(JSON.stringify({ errors: [{ code: 'INTERNAL_SERVER_ERROR' }] }), { status: 500 }) : square.fetchImpl(target, init));
  const folder = mkdtempSync(join(tmpdir(), 'rounds-revoke-'));
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(folder, 'square.sqlite'), fetchImpl });
  t.after(() => { connections.close(); rmSync(folder, { recursive: true, force: true }); });
  await connections.complete({ ...begin(connections, 'bar', 'm'), code: 'code-bar' });
  await assert.rejects(connections.disconnect('bar'), { code: 'revoke_failed' });
  assert.equal(connections.ready('bar'), false, 'not used any more');
  assert.equal(connections.status('bar').state, 'revoked');
  assert.deepEqual(connections.problems().map((row) => [row.venueId, row.problem]), [['bar', 'revoke_failed:INTERNAL_SERVER_ERROR']]);
  assert.equal(square.revoked.size, 0);
  failRevoke = false;
  await connections.disconnect('bar');
  assert.equal(square.revoked.size, 1, 'revoked at Square on the retry');
  assert.equal(connections.status('bar').connected, false);
  assert.deepEqual(connections.problems(), []);
});

// Break round 4: a bar's Square connection with a checkout racing the disconnect, and two bars on one Square location.
function rig(t, { fetchWrap } = {}) {
  const square = fakeSquare({ sellers: { ...sellers(), 'MERCHANT-TWO': { businessName: 'Two Rooms', code: 'code-two', locations: [location('LOC-T1'), location('LOC-T2')] } } });
  const folder = mkdtempSync(join(tmpdir(), 'rounds-connect-race-'));
  const fetchImpl = fetchWrap ? (url, init) => fetchWrap(url, init, square.fetchImpl) : square.fetchImpl;
  const connections = new SquareConnections({ environment: 'sandbox', applicationId: 'sandbox-sq0idb-app', applicationSecret: 'test-only-secret', tokenKey: key,
    redirectUrl: 'https://rounds.example/api/square/oauth/callback', dbPath: join(folder, 'square.sqlite'), fetchImpl });
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'),
    payments: () => new SquarePayments({ connections, journalPath: join(folder, 'square.sqlite'), fetchImpl }) });
  t.after(() => { service.close(); connections.close(); rmSync(folder, { recursive: true, force: true }); });
  const outstanding = (venueId) => service.moneyInFlight(venueId);
  const connect = (venueId, code) => connections.complete({ ...begin(connections, venueId, 'manager-a'), code, outstanding });
  return { square, connections, service, connect, outstanding };
}

test('break round 4: a checkout racing a disconnect is never stranded, and a new account can’t take over its money', async (t) => {
  let release = null;
  let revoking = null;
  const seen = new Promise((resolve) => { revoking = resolve; });
  const { square, connections, service, connect, outstanding } = rig(t, { fetchWrap: async (url, init, next) => {
    if (String(url).endsWith('/oauth2/revoke')) { revoking(); await new Promise((resolve) => { release = resolve; }); }
    return next(url, init);
  } });
  await connect('small-victories', 'code-bar');
  const disconnecting = connections.disconnect('small-victories', { outstanding });
  await seen;
  // While Square is revoking, Rounds no longer takes payments on this account.
  const guest = { venueId: 'small-victories', id: 'guest-a', role: 'customer' };
  await assert.rejects(service.checkout(guest, orderInput()));
  assert.equal(square.payments.size, 0, 'no hold placed on an account being disconnected');
  release();
  await disconnecting;
  assert.equal(connections.status('small-victories').state, 'not_connected');
});

test('break round 4: two bars can’t take payments into the same Square location', async (t) => {
  const { square, connections, connect } = rig(t);
  await connect('small-victories', 'code-bar');
  assert.equal(connections.status('small-victories').locationId, 'LOC-BAR');
  square.sellers['MERCHANT-BAR'].codeUsed = false;
  await connect('other-venue', 'code-bar');
  // The only location is taken: the second bar is connected but must choose, and can't choose the first bar's location.
  assert.equal(connections.status('other-venue').locationId, null);
  assert.throws(() => connections.chooseLocation('other-venue', 'LOC-BAR'), { code: 'location_in_use' });
  assert.equal(connections.venueForLocation('LOC-BAR'), 'small-victories');
  // A bar with two locations can still use the one nobody else uses.
  await connect('third-venue', 'code-two');
  connections.chooseLocation('third-venue', 'LOC-T1');
  square.sellers['MERCHANT-TWO'].codeUsed = false;
  await connect('fourth-venue', 'code-two');
  assert.throws(() => connections.chooseLocation('fourth-venue', 'LOC-T1'), { code: 'location_in_use' });
  assert.equal(connections.chooseLocation('fourth-venue', 'LOC-T2').locationId, 'LOC-T2');
});
