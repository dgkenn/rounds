// Fixes for the load-test bottlenecks (docs/LOAD_TEST.md): the staff order list, the dashboard outbox, the menu ETag and
// the pickup-word pool. Each test pins the behaviour a busy night needs, not the speed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { RoundsService, pickupWords, orderColors } from '../src/domain.mjs';
import { createApplication } from '../src/server.mjs';
import { createDemoApi } from '../demo/browser-api.mjs';
import { DatabaseSync } from 'node:sqlite';

const venueId = 'oconnors';
const guest = (n) => ({ venueId, id: `guest-${n}`, role: 'customer' });
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const input = (changes = {}) => ({ items: [{ itemId: 'm0', quantity: 1 }, { itemId: 'm1', quantity: 1 }], tipBps: 2000,
  customerName: 'Jamie Test', idempotencyKey: randomUUID(), ...changes });
const code = (expected) => (error) => error.code === expected;
const hours = (n) => n * 3600_000;

function setup(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-load-fixes-'));
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'), ...options });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return service;
}

async function serveOrder(service, customer) {
  let order = await service.checkout(customer, input());
  order = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  for (const line of order.items) order = await service.prepare(bartender, order.id, { version: order.version, itemId: line.id, prepared: true });
  return service.serve(bartender, order.id, { version: order.version, eligible: true });
}

test('staff order list: open, unresolved and recent orders only, each identical to the single-order view', async (t) => {
  const service = setup(t);
  const start = Date.parse('2026-12-08T20:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const oldServed = await serveOrder(service, guest(1));
  // A refund whose answer was lost: closed, but its payment is unknown, so it must stay in front of staff however old it is.
  const lostRefund = await serveOrder(service, guest(2));
  service.simulator.armFault('refund', 'lose_response');
  const unknown = await service.refund(manager, lostRefund.id, { version: lostRefund.version, amount: 100, idempotencyKey: randomUUID() });
  assert.equal(unknown.payment.state, 'refund_outcome_unknown');
  assert.notEqual(unknown.closedAt, null);
  // A capture whose answer was lost: still open (held), never released.
  let held = await service.checkout(guest(3), input());
  service.simulator.armFault('capture', 'lose_response');
  held = await service.claim(bartender, held.id, { version: held.version, eligible: true });
  assert.equal(held.payment.state, 'capture_outcome_unknown');

  t.mock.timers.setTime(start + hours(19));
  const recentServed = await serveOrder(service, guest(4));
  const waiting = await service.checkout(guest(5), input());
  const expected = [lostRefund.id, held.id, recentServed.id, waiting.id].sort();

  for (const actor of [bartender, manager]) {
    const list = service.listOrders(actor);
    assert.deepEqual(list.map((order) => order.id).sort(), expected, `${actor.role} list`);
    assert.ok(!list.some((order) => order.id === oldServed.id), 'an order served 19 hours ago is history, not tonight');
    // Newest first, as before.
    assert.deepEqual(list.map((order) => order.number), [...list.map((order) => order.number)].sort((a, b) => b - a));
    // The batched line query gives the same order view as the single-order read.
    for (const order of list) assert.deepEqual(order, service.getOrder(actor, order.id));
  }
  // A guest still sees every order of their own.
  assert.deepEqual(service.listOrders(guest(1)).map((order) => order.id), [oldServed.id]);
  assert.deepEqual(service.listOrders(guest(1))[0], service.getOrder(guest(1), oldServed.id));
});

test('order history: managers page back through every order, newest first; nobody else can', async (t) => {
  const service = setup(t);
  const start = Date.parse('2026-12-01T20:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const made = [];
  for (let n = 0; n < 7; n += 1) made.push(await serveOrder(service, guest(n)));
  t.mock.timers.setTime(start + hours(24 * 5));
  assert.deepEqual(service.listOrders(manager), []);
  const first = service.orderHistory(manager, { limit: 3 });
  assert.deepEqual(first.orders.map((order) => order.id), made.slice(-3).reverse().map((order) => order.id));
  assert.equal(first.before, made.at(-3).number);
  const second = service.orderHistory(manager, { before: first.before, limit: 3 });
  assert.deepEqual(second.orders.map((order) => order.id), made.slice(1, 4).reverse().map((order) => order.id));
  const last = service.orderHistory(manager, { before: second.before, limit: 3 });
  assert.deepEqual(last.orders.map((order) => order.id), [made[0].id]);
  assert.equal(last.before, null, 'no older page');
  for (const order of first.orders) assert.deepEqual(order, service.getOrder(manager, order.id));
  // An old served order can still be refunded from history.
  const old = last.orders[0];
  const refunded = await service.refund(manager, old.id, { version: old.version, amount: 100, idempotencyKey: randomUUID() });
  assert.equal(refunded.payment.refunded, 100);
  assert.throws(() => service.orderHistory(bartender), code('forbidden'));
  assert.throws(() => service.orderHistory(guest(0)), code('forbidden'));
  assert.throws(() => service.orderHistory(manager, { before: 'abc' }), code('invalid_cursor'));
  // Another venue's manager sees none of these.
  assert.deepEqual(service.orderHistory({ ...manager, venueId: 'elsewhere' }).orders, []);
});

test('dashboard: every unsynced POS record, and only a recent slice of synced ones; metrics still count all', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-load-fixes-'));
  const dbPath = join(folder, 'app.sqlite');
  const service = new RoundsService({ dbPath, providerPath: join(folder, 'provider.sqlite') });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  // The clock stands still, so the POS record that met an outage stays waiting for its retry.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T22:00:00Z') });
  service.simulator.armFault('pos_sale', 'unavailable');
  for (let n = 0; n < 60; n += 1) {
    const served = await serveOrder(service, guest(n));
    // The guest confirms, which ends the 2-minute undo window, so the hand-off is queued for the POS now (the clock stands
    // still here, so the window would otherwise never end).
    await service.confirm(guest(n), served.id);
    await service.tick();
  }
  const control = new DatabaseSync(dbPath, { readOnly: true });
  const total = control.prepare('SELECT COUNT(*) AS n FROM outbox').get().n;
  control.close();
  assert.ok(total > 110, `${total} POS records in all`);
  const board = service.dashboard(manager);
  const unsynced = board.outbox.filter((row) => row.state !== 'synced');
  assert.equal(board.metrics.pendingPos, unsynced.length, 'every unsynced record is listed');
  assert.ok(unsynced.length >= 1, 'the outage left a record waiting');
  assert.ok(board.outbox.filter((row) => row.state === 'synced').length <= 100, 'synced records are capped');
  assert.ok(board.outbox.length < 120, `${board.outbox.length} rows`);
  assert.deepEqual(board.outbox.map((row) => row.id), [...board.outbox.map((row) => row.id)].sort((a, b) => a - b), 'oldest first, as before');
  assert.equal(board.metrics.orders, 60);
  // The newest synced records are the ones kept.
  const newest = Math.max(...board.outbox.map((row) => row.id));
  assert.ok(board.outbox.some((row) => row.id === newest && row.state === 'synced'));
});

async function http(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-load-fixes-http-'));
  const app = await createApplication({ dataDir, workerInterval: 0 });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const call = async (path, { token, body, headers = {} } = {}) => {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: text ? JSON.parse(text) : null };
  };
  const session = async (role, staffId) => (await call('/api/session', { body: { role, staffId } })).body.data.token;
  return { call, session };
}

test('menu: an ETag per audience, 304 when unchanged, a new tag when the menu or settings change', async (t) => {
  const { call, session } = await http(t);
  const guestToken = await session('customer');
  const managerToken = await session('manager');
  const first = await call('/api/menu', { token: guestToken });
  assert.equal(first.status, 200);
  const tag = first.headers.get('etag');
  assert.match(tag, /^"[A-Za-z0-9_-]{16,}"$/);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const again = await call('/api/menu', { token: guestToken, headers: { 'If-None-Match': tag } });
  assert.equal(again.status, 304);
  assert.equal(again.text, '');
  assert.equal(again.headers.get('etag'), tag);
  // Staff get the full venue settings, so a different body and tag; the guest's tag never answers for staff.
  const staff = await call('/api/menu', { token: managerToken, headers: { 'If-None-Match': tag } });
  assert.equal(staff.status, 200);
  assert.notEqual(staff.headers.get('etag'), tag);
  assert.ok(Object.keys(staff.body.data.config).length > Object.keys(first.body.data.config).length, 'staff config is the full one');
  // A sold-out item changes the menu and its tag.
  const item = first.body.data.items[0];
  assert.equal((await call('/api/menu/availability', { token: managerToken, body: { itemId: item.id, available: false } })).status, 200);
  const changed = await call('/api/menu', { token: guestToken, headers: { 'If-None-Match': tag } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.headers.get('etag'), tag);
  assert.equal(changed.body.data.items.find((entry) => entry.id === item.id).available, false);
  // A list of tags, a weak tag, or a garbage header behave as HTTP says.
  const now = changed.headers.get('etag');
  assert.equal((await call('/api/menu', { token: guestToken, headers: { 'If-None-Match': `"nope", ${now}` } })).status, 304);
  assert.equal((await call('/api/menu', { token: guestToken, headers: { 'If-None-Match': `W/${now}` } })).status, 304);
  assert.equal((await call('/api/menu', { token: guestToken, headers: { 'If-None-Match': 'garbage' } })).status, 200);
});

test('staff order list and history over HTTP: history is manager-only and paged', async (t) => {
  const { call, session } = await http(t);
  const guestToken = await session('customer');
  const staffToken = await session('bartender', 'bartender-a');
  const managerToken = await session('manager');
  const order = (await call('/api/orders', { token: guestToken, body: input() })).body.data;
  assert.deepEqual((await call('/api/orders', { token: staffToken })).body.data.map((entry) => entry.id), [order.id]);
  const history = await call('/api/order-history', { token: managerToken });
  assert.equal(history.status, 200);
  assert.deepEqual(history.body.data.orders.map((entry) => entry.id), [order.id]);
  assert.equal(history.body.data.before, null);
  assert.deepEqual((await call(`/api/order-history/${order.number}`, { token: managerToken })).body.data.orders, []);
  assert.equal((await call('/api/order-history', { token: staffToken })).status, 403);
  assert.equal((await call('/api/order-history', { token: guestToken })).status, 403);
  assert.equal((await call('/api/order-history/abc', { token: managerToken })).status, 404);
});

test('demo API mirrors the order history route', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-load-fixes-demo-'));
  const home = process.cwd();
  process.chdir(folder);
  t.after(() => { process.chdir(home); rmSync(folder, { recursive: true, force: true }); });
  const api = createDemoApi();
  t.after(() => api.service.close());
  const create = async (role, staffId) => (await (await api.handle('POST', '/api/session', null, JSON.stringify({ role, staffId }))).json()).data.token;
  const managerToken = await create('manager');
  const response = await api.handle('GET', '/api/order-history', managerToken);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { orders: [], before: null });
  assert.equal((await api.handle('GET', '/api/order-history/5', managerToken)).status, 200);
  assert.equal((await api.handle('GET', '/api/order-history', await create('bartender', 'bartender-a'))).status, 403);
});

test('pickup words: at least 120 short, distinct, letters-only words that are not colour names', () => {
  assert.ok(pickupWords.length >= 120, `${pickupWords.length} words`);
  assert.equal(new Set(pickupWords).size, pickupWords.length, 'no repeats');
  for (const word of pickupWords) {
    assert.match(word, /^[A-Z]{4,7}$/, word);
    assert.ok(!orderColors.includes(word), `${word} is a pickup colour`);
  }
  assert.ok(Object.isFrozen(pickupWords));
});

test('pickup words: 120 rounds can be open at once, each with its own word', async (t) => {
  const service = setup(t);
  const t0 = Date.now();
  const words = new Set();
  // Three rounds per guest (the per-guest limit), across forty guests.
  for (let n = 0; n < 40; n += 1) {
    for (let round = 0; round < 3; round += 1) words.add((await service.checkout(guest(n), input())).word);
  }
  assert.equal(words.size, 120);
  for (const word of words) assert.ok(pickupWords.includes(word));
  // Single words are handed out until every one is held.
  const left = pickupWords.length - 120;
  for (let n = 0; n < left; n += 1) words.add((await service.checkout(guest(100 + Math.floor(n / 3)), input())).word);
  assert.equal(words.size, pickupWords.length);
  // Then two different pool words, never one already open, instead of the 503 that let a few dozen accounts stop the bar
  // taking orders (security finding 7; this used to assert intake_capacity here).
  for (let n = 0; n < 30; n += 1) {
    const pickup = (await service.checkout(guest(1000 + Math.floor(n / 3)), input())).word;
    const parts = pickup.split(' ');
    assert.equal(parts.length, 2, pickup);
    assert.ok(parts[0] !== parts[1] && parts.every((part) => pickupWords.includes(part)), pickup);
    assert.ok(!words.has(pickup), `${pickup} handed out twice`);
    words.add(pickup);
  }
  assert.ok(Date.now() - t0 < 60_000);
});
