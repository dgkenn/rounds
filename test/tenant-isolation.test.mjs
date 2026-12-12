import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';

// Venue, customer, role and demo-world isolation across every API route in src/server.mjs (docs/THREAT_MODEL.md).
// The tests run at 'oconnors'. "Staff of another venue" is modelled the way the domain tests do it: a session row for
// 'other-venue' written straight into the session store (test/venues.test.mjs covers two real bars on one server).
// Tests marked { todo: 'security finding N' } record a real gap; the number matches docs/THREAT_MODEL.md.

const owner = { username: 'owner-test', password: 'correct horse 42' };
const guestPassword = 'guest password 9';
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

// Every API route the server answers, as [method, path pattern]. The first test fails if server.mjs grows a route this
// file does not list, so a new route cannot skip the isolation review.
const ROUTES = [
  ['GET', '/api/health'], ['GET', '/api/sign-in-options'], ['GET', '/api/payment-options'], ['GET', '/api/bars'],
  ['POST', '/api/login'], ['POST', '/api/signup'], ['POST', '/api/logout'], ['POST', '/api/demo/session'],
  ['GET', '/api/account'], ['POST', '/api/account/settings'], ['POST', '/api/account/confirm-age'], ['POST', '/api/account/password'],
  ['POST', '/api/account/sign-out-others'], ['POST', '/api/account/delete'],
  ['POST', '/api/passkeys/options'], ['POST', '/api/passkeys/sign-in'], ['POST', '/api/account/passkey-options'], ['POST', '/api/account/passkey'], ['POST', '/api/account/passkey-remove'], ['POST', '/api/invites/accept'],
  // Email links (test/email-accounts.test.mjs covers their limits, single use and demo refusal; the outbox is local-only).
  ['POST', '/api/account/verify-email'], ['POST', '/api/account/resend-verification'], ['POST', '/api/password/forgot'],
  ['POST', '/api/password/reset'], ['GET', '/api/dev/outbox'],
  ['GET', '/api/menu'], ['POST', '/api/session'],
  ['GET', '/api/staff/directory'], ['GET', '/api/staff'], ['POST', '/api/staff/invites'], ['POST', '/api/staff/grant'],
  ['POST', '/api/staff/invites/revoke'], ['POST', '/api/staff/remove'], ['GET', '/api/venue-qr'],
  ['GET', '/api/orders'], ['GET', '/api/dashboard'], ['POST', '/api/orders'], ['POST', '/api/menu/availability'], ['POST', '/api/config'],
  // VIP marks: managers only, per bar, and only for a guest who ordered at that bar (test/claim-ranking.test.mjs).
  ['POST', '/api/vips'],
  ['GET', '/api/grants'],
  ['POST', '/api/grants'],
  ['GET', '/api/orders/:id/events'],
  // A manager's guest tools and guest disputes (test/guests.test.mjs: bar boundaries, notes, blocks, remakes, refunds by drink).
  ['POST', '/api/guests/search'], ['POST', '/api/guests/record'], ['POST', '/api/guests/note'], ['POST', '/api/guests/block'],
  ['GET', '/api/remakes'], ['POST', '/api/remakes/:id/done'], ['POST', '/api/disputes/:id/close'],
  // Comps (test/comps.test.mjs): managers give and take back at their own bar; a guest reads only their own.
  ['POST', '/api/guests/comp'], ['POST', '/api/guests/comp/revoke'], ['GET', '/api/comp'],
  // The ops status takes no session at all, only ROUNDS_OPS_TOKEN (test/ops-alerts.test.mjs: token, 404 when off, no guest data).
  ['GET', '/api/ops/status'],
  // Diagnostics read: ops token only, no session (test/client-errors.test.mjs: 404 without a token, 403 with a wrong one).
  ['GET', '/api/ops/errors'],
  // App error reports: write-only, open to anyone (signed out too), and read nothing back. Only the role and bar of a valid
  // session are logged (test/client-errors.test.mjs: scrubbing, limits, demo vs real, no person logged).
  ['POST', '/api/client-errors'],
  ['POST', '/api/reconcile'], ['POST', '/api/sync'], ['POST', '/api/provider/check'], ['POST', '/api/webhooks/square'], ['GET', '/api/bridge/status'], ['GET', '/api/menu/source'], ['POST', '/api/menu/import'],
  ['POST', '/api/menu/enabled'], ['POST', '/api/menu/prep'], ['POST', '/api/menu/imports/:id/publish'],
  ['GET', '/api/closeouts'], ['GET', '/api/closeouts/draft/:date'], ['POST', '/api/closeouts/:date/issue'],
  ['POST', '/api/closeouts/:id/entered'], ['POST', '/api/closeouts/:id/verify'], ['POST', '/api/closeouts/:id/waive'],
  ['POST', '/api/simulator/toast/enter'], ['POST', '/api/demo/patron'], ['GET', '/api/push/key'], ['POST', '/api/push/subscribe'],
  // The iPhone app's notification address: every role registers its own phone; a person can only unbind their own
  // (test/app-notifications.test.mjs: venue and person scoping, rebinding, mutation-checked).
  ['POST', '/api/push/app'], ['POST', '/api/push/app/remove'],
  ['GET', '/api/tabs'], ['POST', '/api/tabs'], ['GET', '/api/tabs/:id'], ['GET', '/api/tabs/:id/qr'],
  ...['scan', 'drinks', 'remove', 'tip', 'raise', 'close', 'ask', 'card', 'order', 'pour'].map((action) => ['POST', `/api/tabs/:id/${action}`]),
  // A bar's own Square account: managers of that venue only; the callback is spent by its single-use state (test/square-connect.test.mjs).
  ['GET', '/api/square/connection'], ['POST', '/api/square/connect'], ['POST', '/api/square/location'], ['POST', '/api/square/disconnect'],
  ['GET', '/api/square/oauth/callback'],
  ['GET', '/api/orders/:id'], ['GET', '/api/orders/:id/qr'],
  ...['scan', 'claim', 'prepare', 'serve', 'transfer', 'cancel', 'refund', 'confirm', 'issue', 'resume', 'unserve', 'remake', 'dispute'].map((action) => ['POST', `/api/orders/:id/${action}`]),
];

test('every API route in src/server.mjs is listed here', async () => {
  const source = await readFile(new URL('../src/server.mjs', import.meta.url), 'utf8');
  const listed = new Set(ROUTES.map(([, path]) => path));
  const literals = [...source.matchAll(/'(\/api\/[a-z/-]+)'/g)].map((match) => match[1]).filter((path) => !path.endsWith('/'));
  for (const path of literals) assert.ok(listed.has(path), `route ${path} is not covered by the isolation tests`);
  const actionsOf = (name) => [...new RegExp(`${name} = Object\\.freeze\\(\\{([^}]+)\\}`).exec(source)[1].matchAll(/(\w+):/g)].map((m) => m[1]);
  for (const action of actionsOf('orderActions')) assert.ok(listed.has(`/api/orders/:id/${action}`), `order action ${action}`);
  for (const action of actionsOf('tabActions')) assert.ok(listed.has(`/api/tabs/:id/${action}`), `tab action ${action}`);
  // And the URL pattern that dispatches them accepts every one (an action missing there answers 404 even to its own venue).
  const tabRoute = new RegExp(/const tabRoute = \/(.+)\/\.exec\(path\)/.exec(source)[1]);
  for (const action of actionsOf('tabActions')) assert.ok(tabRoute.test(`/api/tabs/abc/${action}`), `tab route accepts ${action}`);
  for (const action of actionsOf('closeoutActions')) assert.ok(listed.has(`/api/closeouts/:id/${action}`), `close-out action ${action}`);
  for (const action of ['entered', 'verify', 'waive']) assert.ok(listed.has(`/api/closeouts/:id/${action}`));
  // Account actions are dispatched by name inside one route.
  for (const action of [...source.matchAll(/action === '([a-z-]+)'/g)].map((match) => match[1])) {
    // Order sub-routes (qr, events) are matched the same way; they are listed above as order routes.
    if (['qr'].includes(action) || listed.has(`/api/orders/:id/${action}`)) continue;
    assert.ok(listed.has(`/api/account/${action}`), `account action ${action}`);
  }
});

async function start(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-isolation-'));
  const app = await createApplication({ dataDir, workerInterval: 0, ...options });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(path, { token, cookie, body, method } = {}) {
    const response = await fetch(url + path, { method: method ?? (body === undefined ? 'GET' : 'POST'), redirect: 'manual', headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { 'X-Rounds-Session': token } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed = text;
    try { parsed = JSON.parse(text); } catch { /* SVG or empty */ }
    return { status: response.status, body: parsed, setCookie: response.headers.getSetCookie() };
  }
  // A session for a venue this build does not serve, as a second venue's staff would hold (see header comment).
  const forge = (role, actorId, venueId, userId = null) => {
    const token = randomBytes(32).toString('base64url');
    app.sessions.db.prepare('INSERT INTO sessions (token_hash, actor_id, role, venue_id, expires_at, user_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(createHash('sha256').update(token).digest('hex'), actorId, role, venueId, Date.now() + 3600_000, userId);
    return token;
  };
  return { app, url, call, forge };
}

const ok = (result, label) => assert.ok(result.status >= 200 && result.status < 300, `${label}: ${result.status} ${JSON.stringify(result.body)}`);
const refused = (result, statuses, label) => assert.ok(statuses.includes(result.status), `${label}: expected ${statuses.join('/')}, got ${result.status} ${JSON.stringify(result.body)}`);

// One venue's worth of real records: an open round, a captured round, an open tab with a drink, an issued close-out and a
// pending menu import. `as(role)` returns { token, cookie } for that role; the caller supplies how sessions are made.
async function fixtures(call, { guest, bartender, manager }) {
  ok(await call('/api/config', { ...manager, body: { tabCloseHour: farLastCall() } }), 'config');
  const place = async () => {
    const result = await call('/api/orders', { ...guest, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Ada Guest', tipBps: 2000, idempotencyKey: randomUUID() } });
    ok(result, 'checkout');
    return result.body.data;
  };
  const waiting = await place();
  const placed = await place();
  const captured = (await call(`/api/orders/${placed.id}/claim`, { ...bartender, body: { version: placed.version, eligible: true } })).body.data;
  assert.equal(captured.payment.state, 'capture_confirmed');
  const today = (await call('/api/closeouts', manager)).body.data.businessDate;
  const closeout = await call(`/api/closeouts/${today}/issue`, { ...manager, body: {} });
  ok(closeout, 'issue close-out');
  const imported = await call('/api/menu/import', { ...manager, body: {} });
  ok(imported, 'menu import');
  const opened = await call('/api/tabs', { ...guest, body: { firstName: 'Ada', lastName: 'Guest', idempotencyKey: randomUUID() } });
  ok(opened, 'open tab');
  const tab = (await call(`/api/tabs/${opened.body.data.id}/drinks`, { ...bartender, body: { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true } })).body.data;
  assert.equal(tab.drinks, 1);
  return { waiting, captured, tab, today, closeout: closeout.body.data, importId: imported.body.data.id };
}

// Every route that names one of the venue's records, with a body that passes validation, so the scope check is what answers.
function recordRoutes(f) {
  const { waiting, captured, tab, closeout, importId, today } = f;
  const line = captured.items[0].id;
  return [
    ['GET', `/api/orders/${waiting.id}`], ['GET', `/api/orders/${waiting.id}/qr`],
    ['POST', `/api/orders/${waiting.id}/scan`, { claimToken: waiting.claimToken }],
    ['POST', `/api/orders/${waiting.id}/claim`, { version: waiting.version, eligible: true }],
    ['POST', `/api/orders/${waiting.id}/cancel`, { version: waiting.version }],
    ['POST', `/api/orders/${captured.id}/prepare`, { version: captured.version, itemId: line, prepared: true }],
    ['POST', `/api/orders/${captured.id}/serve`, { version: captured.version, eligible: true }],
    ['POST', `/api/orders/${captured.id}/transfer`, { version: captured.version, ownerId: 'bartender-b' }],
    ['POST', `/api/orders/${captured.id}/refund`, { version: captured.version, amount: 100, idempotencyKey: randomUUID() }],
    ['POST', `/api/orders/${captured.id}/confirm`, {}],
    ['POST', `/api/orders/${captured.id}/issue`, { version: captured.version, reason: 'customer_absent' }],
    ['POST', `/api/orders/${captured.id}/resume`, { version: captured.version }],
    ['POST', `/api/orders/${captured.id}/unserve`, { version: captured.version }],
    ['GET', `/api/orders/${captured.id}/events`],
    ['POST', `/api/orders/${captured.id}/remake`, { reason: 'Wrong drink' }],
    ['POST', `/api/orders/${captured.id}/dispute`, { kind: 'never_got' }],
    ['POST', '/api/guests/record', { customerId: captured.customerId }],
    ['POST', '/api/guests/note', { customerId: captured.customerId, body: 'A note' }],
    ['POST', '/api/guests/block', { customerId: captured.customerId, blocked: true, reason: 'Testing' }],
    ['POST', '/api/guests/comp', { customerId: captured.customerId, amount: 500, reason: 'Testing' }],
    ['POST', '/api/guests/comp/revoke', { customerId: captured.customerId }],
    ['GET', `/api/tabs/${tab.id}`], ['GET', `/api/tabs/${tab.id}/qr`],
    ['POST', `/api/tabs/${tab.id}/scan`, { claimToken: tab.claimToken }],
    ['POST', `/api/tabs/${tab.id}/drinks`, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true }],
    ['POST', `/api/tabs/${tab.id}/remove`, { lineId: tab.lines[0].id }],
    ['POST', `/api/tabs/${tab.id}/tip`, { tipBps: 0 }],
    ['POST', `/api/tabs/${tab.id}/raise`, { amount: 20000, idempotencyKey: randomUUID() }],
    ['POST', `/api/tabs/${tab.id}/close`, { version: tab.version, defaultTip: true }],
    ['POST', `/api/tabs/${tab.id}/ask`, {}],
    ['POST', `/api/tabs/${tab.id}/order`, { itemId: 'common0', idempotencyKey: randomUUID() }],
    ['POST', `/api/tabs/${tab.id}/pour`, { lineId: tab.lines[0].id, eligible: true }],
    ['POST', `/api/closeouts/${closeout.id}/entered`, { revision: closeout.revision }],
    ['POST', `/api/closeouts/${closeout.id}/verify`, {}],
    ['POST', `/api/closeouts/${closeout.id}/waive`, { revision: closeout.revision, reason: 'Toast was down all night long' }],
    ['POST', '/api/simulator/toast/enter', { closeoutId: closeout.id, mistake: 'none' }],
    ['POST', `/api/menu/imports/${importId}/publish`, {}],
    ['POST', `/api/closeouts/${today}/issue`, {}],
  ];
}

// The venue's records exactly as its own manager sees them, to prove a refused request changed nothing.
async function snapshot(call, manager, f) {
  const orders = (await call('/api/orders', manager)).body.data.map((order) => [order.id, order.version, order.payment.state, order.ownerId]);
  const tab = (await call(`/api/tabs/${f.tab.id}`, manager)).body.data;
  const closeouts = (await call('/api/closeouts', manager)).body.data.closeouts.map((row) => [row.id, row.state, row.revision]);
  const source = (await call('/api/menu/source', manager)).body.data;
  const config = (await call('/api/menu', manager)).body.data.config;
  return { orders, tab: [tab.version, tab.state, tab.drinks, tab.tipBps, tab.hold.amount], closeouts, pending: source.pendingImport?.id ?? null,
    availability: (await call('/api/menu', manager)).body.data.items.map((item) => [item.id, item.available]), config };
}

test('another venue’s guest, bartender and manager reach none of this venue’s orders, tabs, close-outs, imports, config or dashboard', async (t) => {
  const { call, forge } = await start(t);
  const session = async (role, staffId) => ({ token: (await call('/api/session', { body: { role, staffId } })).body.data.token });
  const here = { guest: await session('customer'), bartender: await session('bartender', 'bartender-a'), manager: await session('manager') };
  const f = await fixtures(call, here);
  const before = await snapshot(call, here.manager, f);
  // Same actor ids as this venue's staff, so only the venue check can tell them apart.
  const away = { guest: { token: forge('customer', randomUUID(), 'other-venue') }, bartender: { token: forge('bartender', 'bartender-a', 'other-venue') },
    manager: { token: forge('manager', 'manager-local', 'other-venue') } };

  for (const [role, actor] of Object.entries(away)) {
    for (const [method, path, body] of recordRoutes(f)) {
      const result = await call(path, { ...actor, method, body });
      // A record route answers 404 (not found here) or 403 (wrong role); never 2xx. Issuing a close-out for the date makes
      // the other venue's own (empty) sheet, which is allowed only if it holds none of this venue's rounds.
      if (path.endsWith('/issue') && path.startsWith('/api/closeouts/') && !/^\/api\/closeouts\/[0-9a-f-]{36}\//.test(path)) {
        if (result.status === 200) assert.equal(result.body.data.sheet.orderCount ?? result.body.data.sheet.lines.length, 0, `${role} ${path}`);
        continue;
      }
      refused(result, [403, 404, 422], `${role} ${method} ${path}`);
      if (result.status === 422) assert.notEqual(result.body.error.code, 'invalid_claim_token', `${role} ${path}`);
    }
    // Lists, dashboard and drafts are scoped to the caller's venue.
    const orders = await call('/api/orders', actor);
    if (orders.status === 200) assert.deepEqual(orders.body.data, [], `${role} orders`);
    const tabs = await call('/api/tabs', actor);
    if (tabs.status === 200) assert.deepEqual(tabs.body.data, [], `${role} tabs`);
  }
  const manager = away.manager;
  const dashboard = (await call('/api/dashboard', manager)).body.data;
  assert.equal(dashboard.metrics.orders, 0);
  assert.equal(dashboard.metrics.captured, 0);
  // The other venue's own events (its empty close-out above) are its business; none of this venue's may appear.
  const ours = new Set([f.waiting.id, f.captured.id, f.tab.id, f.closeout.id, f.importId]);
  assert.deepEqual(dashboard.events.filter((event) => ours.has(event.orderId) || Object.values(event.detail ?? {}).some((value) => ours.has(value))), []);
  assert.ok(dashboard.events.every((event) => event.actorId === 'manager-local'));
  assert.deepEqual(dashboard.outbox, []);
  const reconciled = (await call('/api/reconcile', { ...manager, body: {} })).body.data;
  assert.equal(reconciled.metrics.orders, 0);
  const theirCloseouts = (await call('/api/closeouts', manager)).body.data.closeouts;
  assert.ok(theirCloseouts.every((row) => row.venueId === 'other-venue' && row.id !== f.closeout.id && row.sheet.lines.length === 0));
  const draft = (await call(`/api/closeouts/draft/${f.today}`, manager)).body.data;
  assert.equal(draft.lines.length, 0);
  assert.equal((await call('/api/menu/source', manager)).body.data.pendingImport, null);
  // Writes the other venue may make land on its own venue only.
  ok(await call('/api/config', { ...manager, body: { paused: true, taxBps: 2500, tabsEnabled: false } }), 'other venue config');
  refused(await call('/api/menu/availability', { ...manager, body: { itemId: 'm0', available: false } }), [404], 'availability');
  refused(await call('/api/menu/enabled', { ...manager, body: { itemId: 'm0', enabled: false } }), [404], 'enabled');
  refused(await call('/api/menu/prep', { ...manager, body: { itemId: 'm0', seconds: 600 } }), [404], 'prep');
  // Checkout and tabs at a venue with no menu are refused, and nothing appears here.
  refused(await call('/api/orders', { ...away.guest, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'X', tipBps: 0, idempotencyKey: randomUUID() } }), [409, 422], 'away checkout');
  refused(await call('/api/tabs', { ...away.guest, body: { firstName: 'X', lastName: 'Y', idempotencyKey: randomUUID() } }), [409, 422], 'away tab');

  assert.deepEqual(await snapshot(call, here.manager, f), before);
});

test('a guest reaches none of another guest’s orders, tabs or pickup codes, and lists show only their own', async (t) => {
  const { call } = await start(t);
  const session = async (role, staffId) => ({ token: (await call('/api/session', { body: { role, staffId } })).body.data.token });
  const here = { guest: await session('customer'), bartender: await session('bartender', 'bartender-a'), manager: await session('manager') };
  const f = await fixtures(call, here);
  const before = await snapshot(call, here.manager, f);
  const stranger = await session('customer');
  for (const [method, path, body] of recordRoutes(f)) {
    if (path.startsWith('/api/closeouts/') || path.startsWith('/api/menu/') || path === '/api/simulator/toast/enter') continue;
    const result = await call(path, { ...stranger, method, body });
    refused(result, [403, 404], `${method} ${path}`);
    // Where a guest may use the action at all, another guest's record is simply not found: no hint it exists.
    if (/\/(qr|cancel|confirm|tip|raise)$|^\/api\/(orders|tabs)\/[^/]+$/.test(path)) assert.equal(result.status, 404, `${method} ${path}`);
  }
  assert.deepEqual((await call('/api/orders', stranger)).body.data, []);
  assert.deepEqual((await call('/api/tabs', stranger)).body.data, []);
  // The owner of the records still sees them, with the pickup code only for them.
  const mine = (await call(`/api/orders/${f.waiting.id}`, here.guest)).body.data;
  assert.ok(mine.claimToken);
  assert.equal((await call(`/api/orders/${f.waiting.id}`, here.bartender)).body.data.claimToken, undefined);
  assert.equal((await call(`/api/tabs/${f.tab.id}`, here.bartender)).body.data.claimToken, undefined);
  assert.deepEqual(await snapshot(call, here.manager, f), before);
});

test('role matrix: guests do no staff work, bartenders no manager work, staff no guest-only actions', async (t) => {
  const { call } = await start(t);
  const session = async (role, staffId) => ({ token: (await call('/api/session', { body: { role, staffId } })).body.data.token });
  const here = { guest: await session('customer'), bartender: await session('bartender', 'bartender-a'), manager: await session('manager') };
  const f = await fixtures(call, here);
  const before = await snapshot(call, here.manager, f);
  const routes = recordRoutes(f);
  const pick = (suffix) => routes.find(([, path]) => path.endsWith(suffix));
  const managerOnly = [['GET', '/api/dashboard'], ['POST', '/api/config', { paused: true }], ['POST', '/api/reconcile', {}], ['POST', '/api/sync', {}], ['POST', '/api/provider/check', {}],
    ['POST', '/api/menu/availability', { itemId: 'm0', available: false }], ['GET', '/api/bridge/status'], ['GET', '/api/menu/source'],
    ['POST', '/api/menu/import', {}], ['POST', '/api/menu/enabled', { itemId: 'm0', enabled: false }], ['POST', '/api/menu/prep', { itemId: 'm0', seconds: 600 }],
    ['GET', '/api/closeouts'], ['GET', `/api/closeouts/draft/${f.today}`], ['GET', '/api/venue-qr'],
    pick('/publish'), pick(`${f.today}/issue`), pick('/entered'), pick('/verify'), pick('/waive'), pick('/api/simulator/toast/enter'), pick('/refund'),
    pick('/remake'), pick('/guests/record'), pick('/guests/note'), pick('/guests/block'), pick('/guests/comp'), pick('/comp/revoke'), ['POST', '/api/guests/search', { q: 'Ada' }]];
  const staffOnly = [...routes.filter(([, path]) => path.endsWith('/scan')), ['GET', '/api/staff/directory'], ['GET', '/api/remakes'], pick('/claim'), pick('/prepare'), pick('/serve'), pick('/transfer'), pick('/issue'), pick('/resume'),
    pick('/drinks'), pick('/remove'), pick('/close')];
  const guestOnly = [['POST', '/api/orders', { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Staff', tipBps: 0, idempotencyKey: randomUUID() }],
    ['POST', '/api/tabs', { firstName: 'Staff', lastName: 'Member', idempotencyKey: randomUUID() }], pick('/confirm'), pick('/tip'), pick('/raise'),
    ['GET', `/api/orders/${f.waiting.id}/qr`], ['GET', `/api/tabs/${f.tab.id}/qr`], pick('/dispute'), ['GET', '/api/comp'], ['POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: {} }]];
  for (const [method, path, body] of [...managerOnly, ...staffOnly]) refused(await call(path, { ...here.guest, method, body }), [403], `guest ${method} ${path}`);
  for (const [method, path, body] of managerOnly) refused(await call(path, { ...here.bartender, method, body }), [403], `bartender ${method} ${path}`);
  for (const [method, path, body] of guestOnly) {
    for (const role of ['bartender', 'manager']) {
      const result = await call(path, { ...here[role], method, body });
      // Push is off on a local server, which answers 404 before the role check; anything but success is a refusal here.
      refused(result, path === '/api/push/subscribe' ? [403, 404] : [403], `${role} ${method} ${path}`);
    }
  }
  // Cancel: the guest who placed it or a manager; never a bartender.
  refused(await call(pick('/cancel')[1], { ...here.bartender, body: pick('/cancel')[2] }), [403], 'bartender cancel');
  // Only the bartender who owns a round can work it; another bartender is refused.
  const other = await session('bartender', 'bartender-b');
  for (const suffix of ['/prepare', '/serve', '/issue', '/transfer', '/resume']) refused(await call(pick(suffix)[1], { ...other, body: pick(suffix)[2] }), [403, 409], `other bartender ${suffix}`);
  // The demo-only sample patron does not exist outside demo mode.
  refused(await call('/api/demo/patron', { ...here.manager, body: {} }), [404], 'demo patron');
  // A client cannot pick its own role or venue with extra fields.
  refused(await call('/api/config', { ...here.bartender, body: { paused: true, role: 'manager', venueId: 'oconnors' } }), [403], 'role forgery');
  assert.deepEqual(await snapshot(call, here.manager, f), before);
});

async function hosted(t, options = {}) {
  const base = await start(t, { owner: { username: owner.username, passwordHash: await hashPassword(owner.password) }, ...options });
  const { call } = base;
  const cookieOf = (result) => result.setCookie.find((value) => value.startsWith('rounds_account='))?.split(';')[0];
  const ownerCookie = cookieOf(await call('/api/login', { body: { username: owner.username, password: owner.password } }));
  const signUp = async (email, name = 'Guest') => {
    const result = await call('/api/signup', { body: { email, password: guestPassword, name, adult: true } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return cookieOf(result);
  };
  const as = async (cookie, role) => {
    const result = await call('/api/session', { cookie, body: { role } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return { cookie, token: result.body.data.token };
  };
  const ownerManager = await as(ownerCookie, 'manager');
  const hire = async (email, role, name) => {
    const cookie = await signUp(email, name);
    const invite = await call('/api/staff/invites', { ...ownerManager, body: { role, name } });
    assert.equal(invite.status, 201, JSON.stringify(invite.body));
    ok(await call('/api/invites/accept', { cookie, body: { token: invite.body.data.link.split('#invite=')[1] } }), 'accept');
    return cookie;
  };
  return { ...base, cookieOf, ownerCookie, ownerManager, signUp, as, hire };
}

test('hosted: a guest account reaches none of another account’s orders, tabs, sessions or settings', async (t) => {
  const { call, signUp, as, ownerManager, ownerCookie } = await hosted(t);
  const ada = await as(await signUp('ada@example.com', 'Ada'), 'customer');
  const f = await fixtures(call, { guest: ada, bartender: await as(ownerCookie, 'bartender'), manager: ownerManager });
  const before = await snapshot(call, ownerManager, f);
  const boCookie = await signUp('bo@example.com', 'Bo');
  const bo = await as(boCookie, 'customer');
  // Ada's session token is worthless with Bo's cookie, or with no cookie at all.
  refused(await call('/api/orders', { cookie: boCookie, token: ada.token }), [401], 'token with another account');
  refused(await call('/api/orders', { token: ada.token }), [401], 'token without cookie');
  for (const [method, path, body] of recordRoutes(f)) {
    if (path.startsWith('/api/closeouts/') || path.startsWith('/api/menu/') || path === '/api/simulator/toast/enter') continue;
    refused(await call(path, { ...bo, method, body }), [403, 404], `${method} ${path}`);
  }
  assert.deepEqual((await call('/api/orders', bo)).body.data, []);
  assert.deepEqual((await call('/api/tabs', bo)).body.data, []);
  // Account routes act only on the cookie's own account: there is no user id to aim at someone else.
  const adaBefore = (await call('/api/account', { cookie: ada.cookie })).body.data;
  ok(await call('/api/account/settings', { cookie: boCookie, body: { name: 'Bo Changed', userId: adaBefore.userId, defaultTipBps: 0 } }), 'settings');
  ok(await call('/api/account/sign-out-others', { cookie: boCookie, body: { userId: adaBefore.userId } }), 'sign out others');
  refused(await call('/api/account/delete', { cookie: boCookie, body: { userId: adaBefore.userId, confirm: 'DELETE', password: 'wrong password' } }), [403], 'delete with wrong password');
  assert.deepEqual((await call('/api/account', { cookie: ada.cookie })).body.data, adaBefore);
  ok(await call('/api/orders', ada), 'ada still signed in');
  // A guest cannot open staff work, and cannot use an invite token that was never issued.
  refused(await call('/api/session', { cookie: boCookie, body: { role: 'bartender' } }), [403], 'guest as bartender');
  refused(await call('/api/session', { cookie: boCookie, body: { role: 'manager' } }), [403], 'guest as manager');
  refused(await call('/api/invites/accept', { cookie: boCookie, body: { token: randomBytes(32).toString('base64url') } }), [404], 'made-up invite');
  assert.deepEqual(await snapshot(call, ownerManager, f), before);
});

test('hosted: an invited bartender does no manager work and an invited manager does no owner work', async (t) => {
  const { call, hire, as, ownerManager, signUp } = await hosted(t);
  const bartenderCookie = await hire('bar@example.com', 'bartender', 'Bea Bartender');
  const managerCookie = await hire('boss@example.com', 'manager', 'Max Manager');
  refused(await call('/api/session', { cookie: bartenderCookie, body: { role: 'manager' } }), [403], 'bartender as manager');
  const bartender = await as(bartenderCookie, 'bartender');
  const manager = await as(managerCookie, 'manager');
  const guest = await as(await signUp('guest@example.com'), 'customer');
  const f = await fixtures(call, { guest, bartender, manager });
  const before = await snapshot(call, ownerManager, f);
  const ownerOnly = [['GET', '/api/staff'], ['POST', '/api/staff/invites', { role: 'manager', name: 'Mallory' }],
    ['POST', '/api/staff/grant', { email: 'guest@example.com', role: 'manager' }], ['POST', '/api/staff/invites/revoke', { id: randomUUID() }],
    ['POST', '/api/staff/remove', { userId: 'owner' }]];
  for (const [method, path, body] of ownerOnly) {
    for (const [who, actor] of [['bartender', bartender], ['manager', manager], ['guest', guest]]) {
      refused(await call(path, { ...actor, method, body }), [403], `${who} ${method} ${path}`);
    }
  }
  for (const [method, path, body] of [['GET', '/api/dashboard'], ['POST', '/api/config', { paused: true }], ['GET', '/api/venue-qr'], ['GET', '/api/closeouts'],
    ['POST', `/api/orders/${f.captured.id}/refund`, { version: f.captured.version, amount: 100, idempotencyKey: randomUUID() }]]) {
    refused(await call(path, { ...bartender, method, body }), [403], `bartender ${method} ${path}`);
  }
  // The manager can run the bar; sanity check that the refusals above are about the role, not a broken session.
  ok(await call('/api/dashboard', manager), 'manager dashboard');
  const team = (await call('/api/staff', ownerManager)).body.data.members.map((member) => member.name).sort();
  assert.deepEqual(team, ['Bea Bartender', 'Max Manager']);
  assert.deepEqual(await snapshot(call, ownerManager, f), before);
});

test('hosted: a session for a venue this server does not serve is refused, even for the owner', async (t) => {
  const { call, forge, ownerCookie } = await hosted(t);
  for (const role of ['customer', 'bartender', 'manager']) {
    refused(await call('/api/orders', { cookie: ownerCookie, token: forge(role, 'owner', 'other-venue', 'owner') }), [401], role);
    refused(await call('/api/session', { cookie: ownerCookie, body: { role, venueId: 'other-venue' } }), [404], `session ${role}`);
  }
});

test('a demo session reaches none of the real world’s orders, tabs, close-outs, imports, config, dashboard, accounts or staff', async (t) => {
  const { call, signUp, as, ownerManager, ownerCookie } = await hosted(t, { demo: true });
  const guest = await as(await signUp('real@example.com', 'Real Guest'), 'customer');
  const f = await fixtures(call, { guest, bartender: await as(ownerCookie, 'bartender'), manager: ownerManager });
  const before = await snapshot(call, ownerManager, f);
  const realDashboard = (await call('/api/dashboard', ownerManager)).body.data.metrics;
  const demo = async (role, staffId) => ({ token: (await call('/api/demo/session', { body: { role, ...(staffId && { staffId }) } })).body.data.token });
  const world = { guest: await demo('customer'), bartender: await demo('bartender', 'bartender-a'), manager: await demo('manager') };
  for (const [role, actor] of Object.entries(world)) {
    // Also with the owner's real cookie beside the demo token: the demo token decides, and it only ever reaches the demo.
    for (const cookie of [undefined, ownerCookie]) {
      for (const [method, path, body] of recordRoutes(f)) {
        const result = await call(path, { ...actor, cookie, method, body });
        if (path === `/api/closeouts/${f.today}/issue`) { if (result.status === 200) assert.equal(result.body.data.sheet.lines.length, 0); continue; }
        refused(result, [403, 404, 409, 422], `demo ${role} ${method} ${path}`);
      }
      for (const [method, path, body] of [['GET', '/api/account'], ['POST', '/api/account/settings', { defaultTipBps: 0 }], ['POST', '/api/account/password', { current: 'x', next: 'y'.repeat(10) }],
        ['POST', '/api/account/delete', { confirm: 'DELETE' }], ['POST', '/api/account/sign-out-others', {}], ['POST', '/api/account/confirm-age', {}],
        ['POST', '/api/session', { role: 'manager' }], ['POST', '/api/invites/accept', { token: 'x' }], ['GET', '/api/staff'], ['POST', '/api/staff/invites', { role: 'manager', name: 'Demo' }],
        ['POST', '/api/staff/grant', { email: 'real@example.com', role: 'manager' }], ['POST', '/api/staff/invites/revoke', { id: 'x' }], ['POST', '/api/staff/remove', { userId: 'x' }],
        ['GET', '/api/venue-qr']]) {
        refused(await call(path, { ...actor, cookie, method, body }), [403], `demo ${role} ${method} ${path}`);
      }
      const orders = await call('/api/orders', { ...actor, cookie });
      assert.deepEqual(orders.body.data.filter((order) => [f.waiting.id, f.captured.id].includes(order.id)), [], `demo ${role} orders`);
      const tabs = await call('/api/tabs', { ...actor, cookie });
      assert.deepEqual(tabs.body.data.filter((tab) => tab.id === f.tab.id), [], `demo ${role} tabs`);
    }
  }
  // The demo manager's dashboard, close-outs, menu source and settings are the demo's own.
  const manager = world.manager;
  const dashboard = (await call('/api/dashboard', manager)).body.data;
  assert.equal(dashboard.metrics.orders, 0);
  assert.deepEqual((await call('/api/closeouts', manager)).body.data.closeouts.filter((row) => row.id === f.closeout.id), []);
  assert.equal((await call('/api/menu/source', manager)).body.data.pendingImport?.id === f.importId, false);
  ok(await call('/api/demo/patron', { ...world.bartender, body: {} }), 'demo patron');
  ok(await call('/api/config', { ...manager, body: { paused: true, taxBps: 2500 } }), 'demo config');
  ok(await call('/api/menu/availability', { ...manager, body: { itemId: 'm0', available: false } }), 'demo availability');
  ok(await call('/api/reconcile', { ...manager, body: {} }), 'demo reconcile');
  assert.equal((await call('/api/push/key', manager)).body.data.publicKey, null);
  assert.deepEqual(await snapshot(call, ownerManager, f), before);
  assert.deepEqual((await call('/api/dashboard', ownerManager)).body.data.metrics, realDashboard);
  // And the real world's sessions never reach the demo: the real manager sees no demo patrons.
  assert.ok((await call('/api/orders', ownerManager)).body.data.every((order) => order.customerName === 'Ada Guest'));
});

// Finding 3 (docs/THREAT_MODEL.md): GET /api/menu trusts the role on the session token without checking that the session
// belongs to the signed-in account or that the account is still staff, so a removed bartender keeps reading staff-only
// venue settings (posRoute, captureFailure, roundsPaymentGuid, capacitySeconds).
test('a removed bartender’s old session token no longer reads staff-only venue settings', async (t) => {
  const { call, hire, as, ownerManager } = await hosted(t);
  const cookie = await hire('gone@example.com', 'bartender', 'Gone Soon');
  const bartender = await as(cookie, 'bartender');
  assert.ok('posRoute' in (await call('/api/menu', bartender)).body.data.config);
  const userId = (await call('/api/account', { cookie })).body.data.userId;
  ok(await call('/api/staff/remove', { ...ownerManager, body: { userId } }), 'remove');
  refused(await call('/api/orders', bartender), [401], 'orders after removal');
  const menu = await call('/api/menu', bartender);
  assert.equal(menu.status, 200);
  for (const field of ['posRoute', 'captureFailure', 'roundsPaymentGuid', 'capacitySeconds']) assert.equal(field in menu.body.data.config, false, field);
});

// Finding 1 (docs/THREAT_MODEL.md): sign-up never proves the email address, yet "Add to staff by email" trusts it. Whoever
// registers a future bartender's address first is given the staff role the owner meant for that person.
test('adding staff by email does not hand the role to an account that never proved it owns the address', async (t) => {
  const { call, signUp, ownerManager } = await hosted(t);
  const squatter = await signUp('new.bartender@example.com', 'Not The Bartender');
  const granted = await call('/api/staff/grant', { ...ownerManager, body: { email: 'new.bartender@example.com', role: 'manager' } });
  assert.notEqual(granted.status, 200, 'the grant should wait until the address is verified');
  refused(await call('/api/session', { cookie: squatter, body: { role: 'manager' } }), [403], 'squatter as manager');
});

// Finding 10 (docs/THREAT_MODEL.md): owner sign-ins are stored as 'owner' with no link to the configured password hash, so
// rotating ROUNDS_OWNER_PASSWORD_HASH after a leak leaves every existing owner cookie working for up to 30 days.
test('changing the owner password in the server settings ends existing owner sign-ins', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-isolation-owner-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const open = async (password) => {
    const app = await createApplication({ dataDir, workerInterval: 0, owner: { username: owner.username, passwordHash: await hashPassword(password) } });
    return { app, url: await app.listen(0) };
  };
  const first = await open(owner.password);
  const signIn = await fetch(`${first.url}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: owner.username, password: owner.password, remember: true }) });
  const cookie = signIn.headers.getSetCookie()[0].split(';')[0];
  await first.app.close();
  const second = await open('a brand new owner password');
  t.after(() => second.app.close());
  assert.equal((await fetch(`${second.url}/api/account`, { headers: { Cookie: cookie } })).status, 401);
});
