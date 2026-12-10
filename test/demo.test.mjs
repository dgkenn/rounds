import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';

// Demo mode lets anyone try every view without an account. These tests pin down that it is a separate world:
// it never sees or changes real accounts, staff or orders, and the real world never sees demo orders.
const owner = { username: 'owner-test', password: 'correct horse 42' };

async function setup(t, { demo = true, dataDir } = {}) {
  const directory = dataDir ?? await mkdtemp(join(tmpdir(), 'rounds-demo-'));
  const app = await createApplication({ dataDir: directory, workerInterval: 0, demo, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) } });
  const url = await app.listen(0);
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(async () => { await close(); if (!dataDir) await rm(directory, { recursive: true, force: true }); });
  async function call(path, { body, cookie, token } = {}) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(token ? { 'X-Rounds-Session': token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null), setCookie: response.headers.getSetCookie() };
  }
  const cookieOf = (result) => result.setCookie.find((value) => value.startsWith('rounds_account='))?.split(';')[0];
  const ownerCookie = cookieOf(await call('/api/login', { body: { username: owner.username, password: owner.password } }));
  const demoSession = async (role, staffId) => {
    const result = await call('/api/demo/session', { body: { role, ...(staffId && { staffId }) } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.data.token;
  };
  const placeOrder = async (token, cookie) => {
    const item = (await call('/api/menu', { token, cookie })).body.data.items.find((entry) => entry.available && !entry.requiredModifier);
    const result = await call('/api/orders', { token, cookie, body: { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, lastName: 'Demo', idempotencyKey: crypto.randomUUID() } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.data;
  };
  return { directory, call, close, ownerCookie, demoSession, placeOrder };
}

test('demo mode is off unless turned on', async (t) => {
  const { call } = await setup(t, { demo: false });
  assert.equal((await call('/api/sign-in-options')).body.data.demo, false);
  const result = await call('/api/demo/session', { body: { role: 'manager' } });
  assert.equal(result.status, 401);
  assert.equal(result.body.error.code, 'SIGN_IN_REQUIRED');
});

test('with no account, a demo guest orders, a demo bartender claims and captures, and the demo manager sees it', async (t) => {
  const { call, demoSession, placeOrder } = await setup(t);
  assert.equal((await call('/api/sign-in-options')).body.data.demo, true);
  const guest = await demoSession('customer');
  const order = await placeOrder(guest);
  assert.equal(order.payment.state, 'authorization_confirmed');

  const bartender = await demoSession('bartender', 'bartender-a');
  const waiting = (await call('/api/orders', { token: bartender })).body.data;
  assert.deepEqual(waiting.map((entry) => entry.id), [order.id]);
  const claimed = await call(`/api/orders/${order.id}/claim`, { token: bartender, body: { version: order.version, eligible: true } });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  assert.equal(claimed.body.data.payment.state, 'capture_confirmed');

  const manager = await demoSession('manager');
  assert.equal((await call('/api/dashboard', { token: manager })).status, 200);
  const directory = (await call('/api/staff/directory', { token: manager })).body.data;
  assert.deepEqual(directory.map((person) => person.name), ['Bartender A', 'Bartender B', 'Manager']);
});

test('demo and real orders never cross, and a demo session cannot reach accounts or staff even beside the owner cookie', async (t) => {
  const { call, ownerCookie, demoSession, placeOrder } = await setup(t);
  const realGuestCookie = (await call('/api/signup', { body: { email: 'guest@example.com', password: 'guest password 9', name: 'Guest', adult: true } })).setCookie
    .find((value) => value.startsWith('rounds_account='))?.split(';')[0];
  const realGuest = (await call('/api/session', { cookie: realGuestCookie, body: { role: 'customer' } })).body.data.token;
  const realOrder = await placeOrder(realGuest, realGuestCookie);
  const demoOrder = await placeOrder(await demoSession('customer'));

  const demoBar = await demoSession('bartender', 'bartender-a');
  assert.deepEqual((await call('/api/orders', { token: demoBar })).body.data.map((entry) => entry.id), [demoOrder.id]);
  assert.equal((await call(`/api/orders/${realOrder.id}`, { token: demoBar })).status, 404);
  const realManager = (await call('/api/session', { cookie: ownerCookie, body: { role: 'manager' } })).body.data.token;
  assert.deepEqual((await call('/api/orders', { cookie: ownerCookie, token: realManager })).body.data.map((entry) => entry.id), [realOrder.id]);

  // A demo token, even sent with the owner's own cookie, never reaches account or staff actions.
  const demoManager = await demoSession('manager');
  for (const [path, body] of [['/api/account'], ['/api/staff'], ['/api/venue-qr'], ['/api/staff/grant', { email: 'guest@example.com', role: 'manager' }],
    ['/api/staff/invites', { role: 'manager', name: 'Intruder' }], ['/api/account/settings', { defaultTipBps: 0 }], ['/api/session', { role: 'manager' }]]) {
    const result = await call(path, { token: demoManager, cookie: ownerCookie, body });
    assert.equal(result.status, 403, `${path}: ${JSON.stringify(result.body)}`);
  }
  const staff = (await call('/api/staff', { cookie: ownerCookie, token: realManager })).body.data;
  assert.deepEqual(staff.members, []);
  assert.deepEqual(staff.invites, []);
  // Unknown demo roles and staff are refused.
  assert.equal((await call('/api/demo/session', { body: { role: 'owner' } })).status, 400);
  assert.equal((await call('/api/demo/session', { body: { role: 'bartender', staffId: 'someone-else' } })).status, 400);
});

test('demo data starts fresh at every restart; real accounts are kept', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-demo-restart-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const first = await setup(t, { dataDir });
  const guest = await first.demoSession('customer');
  await first.placeOrder(guest);
  await first.call('/api/signup', { body: { email: 'kept@example.com', password: 'guest password 9', name: 'Kept', adult: true } });
  await first.close();

  const second = await setup(t, { dataDir });
  assert.equal((await second.call('/api/orders', { token: guest })).status, 401);
  const bar = await second.demoSession('bartender', 'bartender-a');
  assert.deepEqual((await second.call('/api/orders', { token: bar })).body.data, []);
  assert.equal((await second.call('/api/login', { body: { username: 'kept@example.com', password: 'guest password 9' } })).status, 200);
});

test('a demo bartender can conjure a sample patron to scan; a guest cannot, and outside demo the route does not exist', async (t) => {
  const { call, demoSession, ownerCookie } = await setup(t);
  const bartender = await demoSession('bartender', 'bartender-a');
  const made = await call('/api/demo/patron', { token: bartender, body: {} });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.ok(made.body.data.claimToken && made.body.data.firstName);
  const waiting = (await call('/api/orders', { token: bartender })).body.data.find((entry) => entry.id === made.body.data.id);
  assert.equal(waiting.payment.state, 'authorization_confirmed');
  const claimed = await call(`/api/orders/${waiting.id}/claim`, { token: bartender, body: { version: waiting.version, eligible: true, claimToken: made.body.data.claimToken } });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  assert.equal((await call('/api/demo/patron', { token: await demoSession('customer'), body: {} })).status, 403);
  // Real accounts never reach it, and the real world has no orders from it.
  const realManager = (await call('/api/session', { cookie: ownerCookie, body: { role: 'manager' } })).body.data.token;
  assert.equal((await call('/api/demo/patron', { cookie: ownerCookie, token: realManager, body: {} })).status, 404);
  assert.deepEqual((await call('/api/orders', { cookie: ownerCookie, token: realManager })).body.data, []);
});

test('outside demo mode there is no sample-patron route', async (t) => {
  const { call } = await setup(t, { demo: false });
  assert.notEqual((await call('/api/demo/patron', { body: {} })).status, 201);
});

test('big-tip recognition is on in the demo world only: a 25% demo tip is flagged and listed first; real orders are untouched', async (t) => {
  const { call, ownerCookie, demoSession } = await setup(t);
  const order = async (token, cookie, tipBps) => {
    const item = (await call('/api/menu', { token, cookie })).body.data.items.find((entry) => entry.available && !entry.requiredModifier);
    const result = await call('/api/orders', { token, cookie, body: { items: [{ itemId: item.id, quantity: 1 }], tipBps, lastName: 'Demo', idempotencyKey: crypto.randomUUID() } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.data;
  };
  const demoGuest = await demoSession('customer');
  assert.deepEqual((await call('/api/menu', { token: demoGuest })).body.data.config.bigTip, { minTipBps: 2500 });
  const ordinary = await order(demoGuest, undefined, 2000);
  const big = await order(await demoSession('customer'), undefined, 2500);
  const demoBar = await demoSession('bartender', 'bartender-a');
  const seen = (await call('/api/orders', { token: demoBar })).body.data;
  assert.deepEqual(seen.map((entry) => [entry.id, entry.bigTip]).sort(), [[big.id, true], [ordinary.id, false]].sort());

  // The real world beside it: no big-tip setting, no flag on a 25% tip.
  const realGuest = (await call('/api/session', { cookie: ownerCookie, body: { role: 'customer' } })).body.data.token;
  assert.equal((await call('/api/menu', { cookie: ownerCookie, token: realGuest })).body.data.config.bigTip, null);
  const real = await order(realGuest, ownerCookie, 2500);
  const realBar = (await call('/api/session', { cookie: ownerCookie, body: { role: 'bartender' } })).body.data.token;
  assert.equal((await call('/api/orders', { cookie: ownerCookie, token: realBar })).body.data.find((entry) => entry.id === real.id).bigTip, undefined);
});
