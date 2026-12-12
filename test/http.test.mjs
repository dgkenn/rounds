import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import QRCode from 'qrcode';
import { createApplication, toastProblem, toastSettings } from '../src/server.mjs';

async function setup(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-http-'));
  const app = await createApplication({ dataDir, workerInterval: 0 });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function request(path, token, body, extraHeaders) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...extraHeaders }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json(), headers: response.headers };
  }
  async function session(role, staffId) { return (await request('/api/session', null, { role, staffId })).body.data; }
  return { app, url, request, session, dataDir };
}
const orderInput = () => ({ items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Test Guest', tipBps: 2000, idempotencyKey: randomUUID() });

test('HTTP customer-to-bartender lifecycle, actual QR, and receipt never duplicate payment', async t => {
  const { request, session, url } = await setup(t);
  const guest = await session('customer'), staff = await session('bartender', 'bartender-a'), manager = await session('manager');
  const input = orderInput();
  const responses = await Promise.all(Array.from({ length: 8 }, () => request('/api/orders', guest.token, input)));
  assert.ok(responses.every(r => r.status === 201));
  assert.equal(new Set(responses.map(r => r.body.data.id)).size, 1);
  let order = responses[0].body.data;
  const qr = await fetch(`${url}/api/orders/${order.id}/qr`, { headers: { 'X-Rounds-Session': guest.token } });
  assert.equal(qr.status, 200); assert.match(await qr.text(), /<svg/);
  assert.equal((await request(`/api/orders/${order.id}/qr`, staff.token)).status, 403);
  assert.equal((await request('/api/orders', staff.token)).body.data[0].claimToken, undefined);
  const claimed = await request(`/api/orders/${order.id}/claim`, staff.token, { version: order.version, eligible: true });
  assert.equal(claimed.status, 200); order = claimed.body.data;
  assert.equal(order.payment.state, 'capture_confirmed');
  order = (await request(`/api/orders/${order.id}/prepare`, staff.token, { version: order.version, itemId: order.items[0].id, prepared: true })).body.data;
  order = (await request(`/api/orders/${order.id}/serve`, staff.token, { version: order.version, eligible: true })).body.data;
  assert.equal(order.fulfillment, 'served');
  await request(`/api/orders/${order.id}/confirm`, guest.token, {});
  await request(`/api/orders/${order.id}/confirm`, guest.token, {});
  const dashboard = (await request('/api/dashboard', manager.token)).body.data;
  assert.equal(dashboard.metrics.orders, 1);
  assert.equal(dashboard.metrics.captured, order.money.total);
  assert.equal(dashboard.metrics.ledgerBalance, 0);
});

test('HTTP sessions, customer isolation, staff permissions and client-side role forgery', async t => {
  const { request, session } = await setup(t);
  assert.equal((await request('/api/orders')).status, 401);
  assert.equal((await request('/api/session', null, { role: 'platform-admin' })).status, 400);
  const guest = await session('customer'), stranger = await session('customer'), staff = await session('bartender');
  const order = (await request('/api/orders', guest.token, orderInput())).body.data;
  assert.equal((await request(`/api/orders/${order.id}`, stranger.token)).status, 404);
  assert.deepEqual((await request('/api/orders', stranger.token)).body.data, []);
  assert.equal((await request('/api/dashboard', guest.token)).status, 403);
  assert.equal((await request('/api/config', staff.token, { paused: true, role: 'manager' })).status, 403);
  assert.equal((await request('/api/reconcile', guest.token, {})).status, 403);
  assert.equal((await request(`/api/orders/${order.id}/claim`, guest.token, { version: order.version, eligible: true, role: 'bartender' })).status, 403);
});

test('HTTP rejects foreign origins, DNS rebinding hosts, malformed requests and static path escape', async t => {
  const { request, url } = await setup(t);
  assert.equal((await request('/api/session', null, { role: 'manager' }, { Origin: 'https://evil.example' })).status, 403);
  // Node fetch normalizes Host; use a raw HTTP request to actually exercise DNS-rebinding rejection.
  const hostileHostStatus = await new Promise((resolve, reject) => {
    const req = httpRequest(url + '/api/health', { headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(hostileHostStatus, 403);
  assert.equal((await request('/api/health', null, undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await fetch(url + '/api/session', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(url + '/api/session', { method: 'POST', body: '{', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await fetch(url + '/api/session', { method: 'POST', body: '[]', headers: { 'Content-Type': 'application/json' } })).status, 400);
  assert.equal((await fetch(url + '/api/session', { method: 'POST', body: JSON.stringify({ x: 'x'.repeat(33000) }), headers: { 'Content-Type': 'application/json' } })).status, 413);
  assert.equal((await fetch(url + '/src/server.mjs')).status, 404);
  assert.equal((await fetch(url + '/%2e%2e%2fsrc/server.mjs')).status, 404);
  const health = await request('/api/health');
  assert.equal(health.body.data.productionEnabled, false);
  assert.match(health.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('production modes and external demo hosting are refused', async () => {
  await assert.rejects(createApplication({ mode: 'production' }), /Production is disabled/);
  await assert.rejects(createApplication({ host: '0.0.0.0' }), /loopback/);
});

test('session and order recovery persist across server recreation', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-restart-'));
  let app = await createApplication({ dataDir, workerInterval: 0 });
  let url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const guest = (await (await fetch(url + '/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'customer' }) })).json()).data;
  const headers = { 'Content-Type': 'application/json', 'X-Rounds-Session': guest.token };
  const created = (await (await fetch(url + '/api/orders', { method: 'POST', headers, body: JSON.stringify(orderInput()) })).json()).data;
  await app.close();
  app = await createApplication({ dataDir, workerInterval: 0 }); url = await app.listen(0);
  const restored = (await (await fetch(url + '/api/orders', { headers })).json()).data;
  assert.equal(restored[0].id, created.id);
  assert.equal(restored[0].claimToken, created.claimToken);
  assert.equal(restored[0].payment.state, 'authorization_confirmed');
});

test('HTTP item availability is manager-only and service issues hold and resume a captured round', async t => {
  const { request, session } = await setup(t);
  const guest = await session('customer'), staff = await session('bartender', 'bartender-a'), manager = await session('manager');
  assert.equal((await request('/api/menu/availability', staff.token, { itemId: 'm1', available: false })).status, 403);
  assert.equal((await request('/api/menu/availability', guest.token, { itemId: 'm1', available: false })).status, 403);
  assert.equal((await request('/api/menu/availability', null, { itemId: 'm1', available: false })).status, 401);
  const updated = await request('/api/menu/availability', manager.token, { itemId: 'm1', available: false });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.find(item => item.id === 'm1').available, false);
  assert.equal((await request('/api/menu')).body.data.items.find(item => item.id === 'm1').available, false);
  const rejected = await request('/api/orders', guest.token, { ...orderInput(), items: [{ itemId: 'm1', quantity: 1 }] });
  assert.equal(rejected.status, 422); assert.equal(rejected.body.error.code, 'item_unavailable');

  let order = (await request('/api/orders', guest.token, orderInput())).body.data;
  order = (await request(`/api/orders/${order.id}/claim`, staff.token, { version: order.version, eligible: true })).body.data;
  const flagged = await request(`/api/orders/${order.id}/issue`, staff.token, { version: order.version, reason: 'customer_absent' });
  assert.equal(flagged.status, 200); order = flagged.body.data;
  assert.equal(order.fulfillment, 'held'); assert.equal(order.issue.reason, 'customer_absent');
  assert.equal((await request(`/api/orders/${order.id}/resume`, guest.token, { version: order.version })).status, 403);
  const resumed = await request(`/api/orders/${order.id}/resume`, manager.token, { version: order.version });
  assert.equal(resumed.status, 200); assert.equal(resumed.body.data.fulfillment, 'preparing');
  assert.equal((await request(`/api/orders/${order.id}/resumeService`, manager.token, { version: resumed.body.data.version })).status, 404);
});

test('HTTP close-out lifecycle is manager-only and works end to end in simulated mode', async t => {
  assert.notEqual(process.env.ROUNDS_TOAST_LIVE_READ, '1', 'tests never read live Toast');
  const { request, session } = await setup(t);
  const guest = await session('customer'), staff = await session('bartender', 'bartender-a'), manager = await session('manager');
  const today = (await request('/api/closeouts', manager.token)).body.data.businessDate;
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  const managerOnly = [['GET', '/api/bridge/status'], ['GET', '/api/menu/source'], ['POST', '/api/menu/import'], ['POST', '/api/menu/imports/abc/publish'],
    ['POST', '/api/menu/enabled'], ['POST', '/api/menu/prep'], ['GET', '/api/closeouts'], ['GET', `/api/closeouts/draft/${today}`],
    ['POST', `/api/closeouts/${today}/issue`], ['POST', '/api/closeouts/abc/entered'], ['POST', '/api/closeouts/abc/verify'],
    ['POST', '/api/closeouts/abc/waive'], ['POST', '/api/simulator/toast/enter']];
  for (const [method, path] of managerOnly) {
    const response = await request(path, staff.token, method === 'POST' ? {} : undefined);
    assert.equal(response.status, 403, `${method} ${path}`);
  }
  const status = (await request('/api/bridge/status', manager.token)).body.data;
  assert.equal(status.toastMode, 'simulated');
  assert.ok(status.capabilities.some(row => row.provider === 'toast' && row.capability === 'order_create' && row.level === 'unsupported'));
  assert.equal((await request('/api/health')).body.data.toastMode, 'simulated');

  const imported = await request('/api/menu/import', manager.token, {});
  assert.equal(imported.status, 200);
  assert.equal((await request(`/api/menu/imports/${imported.body.data.id}/publish`, manager.token, {})).status, 200);
  const source = (await request('/api/menu/source', manager.token)).body.data;
  const espresso = source.items.find(item => item.name === 'THE Espresso Marini');
  assert.equal((await request('/api/menu/enabled', manager.token, { itemId: espresso.itemId, enabled: true })).status, 200);
  assert.equal((await request('/api/menu/prep', manager.token, { itemId: espresso.itemId, seconds: 120 })).status, 200);
  assert.equal((await request('/api/config', manager.token, { posRoute: 'toast_closeout', taxBps: 700, capacitySeconds: 600 })).status, 200);
  const menu = (await request('/api/menu')).body.data.items;
  assert.deepEqual(menu.map(item => [item.name, item.price]), [['THE Espresso Marini', 1700]]);

  const placed = (await request('/api/orders', guest.token, { ...orderInput(), items: [{ itemId: espresso.itemId, quantity: 2 }] })).body.data;
  const claimed = (await request(`/api/orders/${placed.id}/claim`, staff.token, { version: placed.version, eligible: true })).body.data;
  assert.equal(claimed.pos.state, 'closeout_pending');
  const draft = (await request(`/api/closeouts/draft/${today}`, manager.token)).body.data;
  assert.deepEqual(draft.lines.map(line => [line.name, line.quantity]), [['THE Espresso Marini', 2]]);
  const issued = (await request(`/api/closeouts/${today}/issue`, manager.token, {})).body.data;
  assert.equal(issued.state, 'issued');
  assert.equal((await request('/api/simulator/toast/enter', manager.token, { closeoutId: issued.id, mistake: 'gremlins' })).status, 422);
  assert.equal((await request('/api/simulator/toast/enter', manager.token, { closeoutId: issued.id, mistake: 'none' })).status, 200);
  assert.equal((await request(`/api/closeouts/${issued.id}/entered`, manager.token, { revision: issued.revision })).body.data.state, 'entered');
  const verified = (await request(`/api/closeouts/${issued.id}/verify`, manager.token, {})).body.data;
  assert.equal(verified.state, 'verified');
  // A settled night cannot be rung into simulated Toast again.
  assert.equal((await request('/api/simulator/toast/enter', manager.token, { closeoutId: issued.id, mistake: 'none' })).status, 409);
  const listed = (await request('/api/closeouts', manager.token)).body.data;
  assert.deepEqual(listed.closeouts.map(row => row.state), ['verified']);
  assert.equal((await request(`/api/orders/${placed.id}`, manager.token)).body.data.pos.state, 'closeout_verified');
  assert.equal((await request(`/api/closeouts/${issued.id}/waive`, manager.token, { revision: 1, reason: 'Nothing to waive here' })).status, 409);
  assert.equal((await request('/api/closeouts/draft/2026-02-30', manager.token)).status, 422);
});

test('live Toast reads need every credential and the explicit opt-in flag', () => {
  const credentials = { TOAST_CLIENT_ID: 'id', TOAST_CLIENT_SECRET: 'secret', TOAST_RESTAURANT_GUID: 'guid' };
  assert.equal(toastSettings({}).mode, 'simulated');
  assert.equal(toastSettings(credentials).mode, 'simulated');
  assert.equal(toastSettings({ ...credentials, ROUNDS_TOAST_LIVE_READ: '1', TOAST_CLIENT_SECRET: '' }).mode, 'simulated');
  assert.equal(toastSettings({ ...credentials, ROUNDS_TOAST_LIVE_READ: 'true' }).mode, 'simulated');
  const live = toastSettings({ ...credentials, ROUNDS_TOAST_LIVE_READ: '1' });
  assert.equal(live.mode, 'live_read');
  assert.equal(live.credentials.restaurantGuid, 'guid');
  // A Toast restaurant belongs to one bar: live reads must name it, and it must be a real bar.
  assert.match(toastProblem(live), /ROUNDS_TOAST_VENUE/);
  assert.equal(toastProblem(toastSettings({ ...credentials, ROUNDS_TOAST_LIVE_READ: '1', ROUNDS_TOAST_VENUE: 'oconnors' })), null);
  assert.equal(toastSettings({ ...credentials, ROUNDS_TOAST_LIVE_READ: '1', ROUNDS_TOAST_VENUE: 'oconnors' }).venue, 'oconnors');
  assert.match(toastProblem(toastSettings({ ROUNDS_TOAST_VENUE: 'nowhere' })), /names no bar/);
  assert.equal(toastProblem(toastSettings({})), null);
});

test('closing the server does not wait for a browser connection that never sent a request', async () => {
  // Chrome opens spare connections (for example for web fonts) that may never carry a request.
  const { connect } = await import('node:net');
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-close-'));
  const app = await createApplication({ dataDir, workerInterval: 0 });
  const url = new URL(await app.listen(0));
  const socket = connect(Number(url.port), url.hostname);
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  socket.on('error', () => {});
  const started = Date.now();
  await app.close();
  socket.destroy();
  await rm(dataDir, { recursive: true, force: true });
  assert.ok(Date.now() - started < 3000, `close took ${Date.now() - started} ms`);
});

test('the pickup QR carries the order id, the claim token and the bar, so a scan opens the right order at the right bar', async t => {
  const { request, session, url } = await setup(t);
  const guest = await session('customer');
  const order = (await request('/api/orders', guest.token, orderInput())).body.data;
  const svg = await (await fetch(`${url}/api/orders/${order.id}/qr`, { headers: { 'X-Rounds-Session': guest.token } })).text();
  // A link back to this server, with the order id and claim token in the fragment (never sent to a server), full quiet zone, quartile ECC.
  // Rule change 2026-12-11: the bar's id follows, so another bar's device turns the code away by name (multi-bar safety, layer 4).
  const expected = await QRCode.toString(`${url}/#claim=${order.id}.${order.claimToken}.oconnors`, { type: 'svg', margin: 4, errorCorrectionLevel: 'Q' });
  assert.equal(svg, expected);
});

test('a room full of phones polling the menu does not rate-limit staff, and a made-up session token gets no bucket of its own', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-http-limit-'));
  const app = await createApplication({ dataDir, workerInterval: 0, rateLimit: 20 });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = (path, headers = {}, body) => fetch(url + path, { method: body ? 'POST' : 'GET', headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const staff = (await (await call('/api/session', {}, { role: 'bartender', staffId: 'bartender-a' })).json()).data;
  for (let i = 0; i < 40; i += 1) assert.equal((await call('/api/menu')).status, 200);
  assert.equal((await call('/api/orders', { 'X-Rounds-Session': staff.token })).status, 200);
  // Rotating fake tokens no longer dodges the per-address limit on writes.
  const statuses = [];
  for (let i = 0; i < 25; i += 1) statuses.push((await call('/api/session', { 'X-Rounds-Session': `fake-${i}` }, { role: 'customer' })).status);
  assert.ok(statuses.includes(429));
  // The real session keeps its own allowance.
  assert.equal((await call('/api/orders', { 'X-Rounds-Session': staff.token })).status, 200);
});

test('the menu shows venue operations only to staff, odd request targets get 400, and JSON means exactly application/json', async t => {
  const { request, session, url } = await setup(t);
  const anonymous = (await request('/api/menu')).body.data.config;
  for (const hidden of ['roundsPaymentGuid', 'posRoute', 'captureFailure', 'posOffline', 'closeoutHour', 'capacitySeconds']) assert.equal(anonymous[hidden], undefined, hidden);
  assert.equal(anonymous.taxBps, 625);
  const guest = await session('customer');
  assert.equal((await request('/api/menu', guest.token)).body.data.config.posRoute, undefined);
  const staff = await session('manager');
  assert.equal((await request('/api/menu', staff.token)).body.data.config.posRoute, 'simulator');
  for (const target of ['//', '//evil.example/api/health', '/\\']) {
    const status = await new Promise((resolve, reject) => {
      const call = httpRequest(url, { path: target, headers: { Host: new URL(url).host } }, response => { response.resume(); resolve(response.statusCode); });
      call.on('error', reject); call.end();
    });
    assert.equal(status, 400, target);
  }
  assert.equal((await request('/api/session', null, { role: 'customer' }, { 'Content-Type': 'application/jsonp' })).status, 415);
  assert.equal((await request('/api/session', null, { role: 'customer' }, { 'Content-Type': 'application/json; charset=utf-8' })).status, 201);
  assert.equal((await request('/api/orders', guest.token, { ...orderInput(), customerName: 'Line Break' })).status, 422);
});

test('junk requests with made-up session tokens cannot stop new sessions from being created', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-http-junk-'));
  const app = await createApplication({ dataDir, workerInterval: 0, rateLimit: 10 });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const post = (path, headers = {}) => fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ role: 'customer' }) });
  const junk = [];
  for (let i = 0; i < 15; i += 1) junk.push((await post('/api/orders', { 'X-Rounds-Session': `made-up-${i}` })).status);
  assert.ok(junk.includes(429));
  assert.equal((await post('/api/session')).status, 201);
});

test('a superseded close-out revision cannot be rung into simulated Toast, guests do not see POS bookkeeping, and JSON must be UTF-8', async t => {
  const { request, session } = await setup(t);
  const guest = await session('customer'), staff = await session('bartender', 'bartender-a'), manager = await session('manager');
  const today = (await request('/api/closeouts', manager.token)).body.data.businessDate;
  const imported = await request('/api/menu/import', manager.token, {});
  await request(`/api/menu/imports/${imported.body.data.id}/publish`, manager.token, {});
  const espresso = (await request('/api/menu/source', manager.token)).body.data.items.find(item => item.name === 'THE Espresso Marini');
  await request('/api/menu/enabled', manager.token, { itemId: espresso.itemId, enabled: true });
  assert.equal((await request('/api/config', manager.token, { posRoute: 'toast_closeout', taxBps: 700 })).status, 200);
  const placed = (await request('/api/orders', guest.token, { ...orderInput(), items: [{ itemId: espresso.itemId, quantity: 1 }] })).body.data;
  await request(`/api/orders/${placed.id}/claim`, staff.token, { version: placed.version, eligible: true });
  const mine = (await request(`/api/orders/${placed.id}`, guest.token)).body.data;
  for (const field of ['pos', 'settlement', 'posRoute', 'businessDate']) assert.equal(mine[field], undefined, field);
  assert.equal(mine.payment.providerId, undefined);
  assert.equal(mine.payment.state, 'capture_confirmed');
  const staffView = (await request(`/api/orders/${placed.id}`, manager.token)).body.data;
  assert.equal(staffView.pos.state, 'closeout_pending');
  assert.equal(staffView.businessDate, today);
  const first = (await request(`/api/closeouts/${today}/issue`, manager.token, {})).body.data;
  const second = (await request(`/api/closeouts/${today}/issue`, manager.token, {})).body.data;
  assert.equal(second.revision, first.revision + 1);
  const stale = await request('/api/simulator/toast/enter', manager.token, { closeoutId: first.id, mistake: 'none' });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error.code, 'stale_version');
  assert.equal((await request('/api/simulator/toast/enter', manager.token, { closeoutId: second.id, mistake: 'none' })).status, 200);
  assert.equal((await request(`/api/closeouts/1900-01-01/issue`, manager.token, {})).status, 422);
  for (const type of ['application/json;charset=UTF-16', 'application/json; foo=bar', 'application/json; charset=latin1'])
    assert.equal((await request('/api/session', null, { role: 'customer' }, { 'Content-Type': type })).status, 415, type);
  for (const type of ['APPLICATION/JSON', 'application/json;charset="UTF-8"'])
    assert.equal((await request('/api/session', null, { role: 'customer' }, { 'Content-Type': type })).status, 201, type);
});

// Tabs are refused for a few hours after last call (02:00 by default), so tests that open one at the real time put last call
// twelve hours away. Tests about last call itself set their own clock.
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

test('HTTP bar tab: open, ring drinks, tip, close; boundaries and the QR hold', async t => {
  const { request, session, url } = await setup(t);
  const guest = await session('customer'), stranger = await session('customer'), staff = await session('bartender', 'bartender-a'), manager = await session('manager');
  assert.equal((await request('/api/config', manager.token, { tabCloseHour: farLastCall() })).status, 200);
  const opened = await request('/api/tabs', guest.token, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID() });
  assert.equal(opened.status, 201);
  let tab = opened.body.data;
  assert.equal(tab.state, 'open');
  const qr = await fetch(`${url}/api/tabs/${tab.id}/qr`, { headers: { 'X-Rounds-Session': guest.token } });
  assert.equal(qr.status, 200); assert.match(await qr.text(), /<svg/);
  assert.equal((await request(`/api/tabs/${tab.id}/qr`, staff.token)).status, 403);
  assert.equal((await request(`/api/tabs/${tab.id}`, stranger.token)).status, 404);
  assert.equal((await request(`/api/tabs/${tab.id}/scan`, staff.token, { claimToken: 'wrong' })).status, 422);
  const scanned = await request(`/api/tabs/${tab.id}/scan`, staff.token, { claimToken: tab.claimToken });
  assert.equal(scanned.body.data.id, tab.id);
  assert.equal(scanned.body.data.claimToken, undefined);
  assert.deepEqual((await request('/api/tabs', stranger.token)).body.data, []);
  assert.equal((await request('/api/tabs', staff.token)).body.data[0].id, tab.id);
  assert.equal((await request(`/api/tabs/${tab.id}/drinks`, guest.token, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true })).status, 403);
  tab = (await request(`/api/tabs/${tab.id}/drinks`, staff.token, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true })).body.data;
  assert.equal(tab.drinks, 1);
  assert.equal((await request(`/api/tabs/${tab.id}/close`, guest.token, { version: tab.version })).status, 403);
  assert.equal((await request(`/api/tabs/${tab.id}/close`, staff.token, { version: tab.version })).body.error.code, 'tip_required');
  await request(`/api/tabs/${tab.id}/tip`, guest.token, { tipBps: 2000 });
  tab = (await request(`/api/tabs/${tab.id}`, staff.token)).body.data;
  const closed = (await request(`/api/tabs/${tab.id}/close`, staff.token, { version: tab.version })).body.data;
  assert.equal(closed.order.paymentState, 'capture_confirmed');
  const dashboard = (await request('/api/dashboard', manager.token)).body.data;
  assert.equal(dashboard.metrics.captured, closed.order.total);
  assert.equal(dashboard.metrics.ledgerBalance, 0);
  assert.equal((await request('/api/push/key', guest.token)).body.data.publicKey, null);
  assert.equal((await request('/api/push/subscribe', guest.token, { endpoint: 'https://fcm.googleapis.com/x', keys: {} })).status, 404);
});

test('Apple Pay: the domain verification file is served exactly as given, and not at all when unset', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'rounds-applepay-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const association = '7B227073704964223A2239373943394538343346343131343044463144313834343232393232313734313034353044314339464446394437384337313531303944334643463542433731227D';
  const path = '/.well-known/apple-developer-merchantid-domain-association';
  const app = await createApplication({ dataDir: join(folder, 'on'), workerInterval: 0, applePayDomainAssociation: association });
  t.after(() => app.close());
  const response = await fetch((await app.listen(0)) + path);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), association);
  const off = await createApplication({ dataDir: join(folder, 'off'), workerInterval: 0 });
  t.after(() => off.close());
  assert.equal((await fetch((await off.listen(0)) + path)).status, 404);
});

test('break round 5: an oversized body gets a clean 413 that closes the connection, so the next request on that client works', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-big-body-'));
  const app = await createApplication({ dataDir, workerInterval: 0 });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const token = (await (await fetch(`${url}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'customer' }) })).json()).data.token;
  const post = async (body) => {
    const response = await fetch(`${url}/api/reconcile`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Rounds-Session': token }, body });
    await response.text();
    return { status: response.status, connection: response.headers.get('connection') };
  };
  for (const size of [300_000, 1_000_000]) {
    assert.deepEqual(await post('['.repeat(size)), { status: 413, connection: 'close' }, `${size} bytes`);
    // The same client's next requests are answered, not reset.
    assert.notEqual((await post('{}')).status, 413);
    assert.notEqual((await post('{}')).status, 413);
  }
});

test('the ZXing QR decoder is served from this server as WebAssembly, cacheable for a week; app pages stay uncached', async t => {
  const { url } = await setup(t);
  const wasm = await fetch(`${url}/vendor/zxing_reader-3.1.8.wasm`);
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers.get('content-type'), 'application/wasm');
  assert.equal(wasm.headers.get('cache-control'), 'public, max-age=604800, immutable');
  assert.deepEqual([...new Uint8Array(await wasm.arrayBuffer()).slice(0, 4)], [0, 0x61, 0x73, 0x6d]);
  const script = await fetch(`${url}/vendor/zxing-reader-3.1.8.js`);
  assert.equal(script.status, 200);
  assert.match(await script.text(), /prepareZXingModule/);
  assert.equal((await fetch(`${url}/app.js`)).headers.get('cache-control'), 'no-store');
});

// Text files go out compressed when the browser accepts it, and byte for byte the same once unpacked.
test('static text files are sent with Brotli or gzip as the browser accepts, and plain otherwise', async t => {
  const { url } = await setup(t);
  const { readFile } = await import('node:fs/promises');
  const { brotliDecompressSync, gunzipSync } = await import('node:zlib');
  const { acceptedEncoding } = await import('../src/server.mjs');
  const raw = (path, acceptEncoding) => new Promise((resolvePromise, reject) => {
    const target = new URL(path, url);
    httpRequest(target, { headers: { 'Accept-Encoding': acceptEncoding } }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolvePromise({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });
  const source = await readFile(new URL('../public/app.js', import.meta.url));
  const br = await raw('/app.js', 'gzip, deflate, br');
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(br.headers.vary, 'Accept-Encoding');
  assert.equal(Number(br.headers['content-length']), br.body.length);
  assert.ok(br.body.length < source.length / 3, `${br.body.length} of ${source.length}`);
  assert.deepEqual(brotliDecompressSync(br.body), source);
  const gz = await raw('/app.js', 'gzip');
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.deepEqual(gunzipSync(gz.body), source);
  const plain = await raw('/app.js', 'br;q=0, gzip;q=0');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.deepEqual(plain.body, source);
  // Fonts are already compressed and are never wrapped again; the security headers stay on compressed answers.
  const font = await raw('/fonts/pacifico-latin-400-normal.woff2', 'br');
  assert.equal(font.headers['content-encoding'], undefined);
  assert.equal(br.headers['x-content-type-options'], 'nosniff');
  assert.ok(br.headers['content-security-policy']);
  // The negotiation itself.
  assert.equal(acceptedEncoding('gzip, br'), 'br');
  assert.equal(acceptedEncoding('br;q=0, gzip'), 'gzip');
  assert.equal(acceptedEncoding('*'), 'br');
  assert.equal(acceptedEncoding('*;q=0'), null);
  assert.equal(acceptedEncoding(''), null);
  assert.equal(acceptedEncoding(undefined), null);
  assert.equal(acceptedEncoding('identity'), null);
});

test('the public menu follows ordering preferences without exposing staff controls', async t => {
  const { request, session } = await setup(t);
  const manager = await session('manager');
  const preferences = { roundsEnabled: false, tabSelfOrder: false, tabSavedCards: false, walkoutClose: false, maxOpenRounds: 1 };
  assert.equal((await request('/api/config', manager.token, preferences)).status, 200);
  const { config } = (await request('/api/menu')).body.data;
  for (const [key, value] of Object.entries(preferences)) assert.equal(config[key], value, key);
  for (const key of ['allowTransfers', 'idCheck', 'pickupScan', 'vipHeadStart']) assert.equal(config[key], undefined);
});

test('a ready round has a guest QR after reload, checked before hand-off and retired after service', async t => {
  const { request, session, url } = await setup(t);
  const guest = await session('customer'), staff = await session('bartender');
  const placed = (await request('/api/orders', guest.token, orderInput())).body.data;
  const path = '/api/orders/' + placed.id;
  const claim = (await request(path + '/claim', staff.token, { version: placed.version, eligible: true })).body.data;
  const ready = (await request(path + '/prepare', staff.token, { version: claim.version, itemId: claim.items[0].id, prepared: true })).body.data;
  const image = () => fetch(url + path + '/qr', { headers: { 'X-Rounds-Session': guest.token } });
  assert.equal((await image()).status, 200);
  const check = await request(path + '/scan', staff.token, { claimToken: placed.claimToken });
  assert.equal(check.body.data.fulfillment, 'ready');
  assert.equal(check.body.data.claimToken, undefined);
  const serve = { version: ready.version, eligible: true };
  assert.equal((await request(path + '/serve', staff.token, { ...serve, claimToken: 'wrong' })).status, 422);
  assert.equal((await request(path + '/serve', staff.token, { ...serve, claimToken: placed.claimToken })).status, 200);
  assert.equal((await image()).status, 409);
});
