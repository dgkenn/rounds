import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';
import { houseMenu, usualDrinks } from '../src/house-menu.mjs';
import { currentVenueId, defaultVenueId, renamedVenues, venueInfo, venueList, venues } from '../src/venues.mjs';

// The bar registry (src/venues.mjs): two made-up Boston bars, the generic house menu, the move away from the real bar's
// id that the prototype used, and that two bars on one server never see each other's menu, settings, orders or sessions.

const owner = { username: 'owner-test', password: 'correct horse 42' };

async function start(t, options = {}, dataDir) {
  dataDir ??= await mkdtemp(join(tmpdir(), 'rounds-venues-'));
  const app = await createApplication({ dataDir, workerInterval: 0, ...options });
  const url = await app.listen(0);
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(async () => { await close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(path, { token, body } = {}) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { 'X-Rounds-Session': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  const session = async (role, venueId, staffId) => {
    const result = await call('/api/session', { body: { role, venueId, ...(staffId && { staffId }) } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.data;
  };
  return { app, url, call, session, close, dataDir };
}

test('the registry lists two made-up Boston bars with stable ids, and the first is the default', () => {
  assert.deepEqual(venueList.map((venue) => venue.id), ['oconnors', 'fitzpatricks']);
  assert.equal(defaultVenueId, 'oconnors');
  assert.deepEqual(venues, { oconnors: 'O’Connor’s', fitzpatricks: 'Fitzpatrick’s' });
  for (const venue of venueList) {
    assert.match(venue.id, /^[a-z0-9-]{2,40}$/);
    assert.equal(venue.fictional, true);
    assert.equal(venue.menu, 'house');
    assert.ok(Intl.DateTimeFormat('en-US', { timeZone: venue.timeZone }));
    assert.equal(venueInfo(venue.id), venue);
  }
  assert.equal(new Set(venueList.map((venue) => venue.id)).size, venueList.length);
  // The real bar's old id now leads to O’Connor’s; anything else is left alone.
  assert.deepEqual(renamedVenues, { 'small-victories': 'oconnors' });
  assert.equal(currentVenueId('small-victories'), 'oconnors');
  assert.equal(currentVenueId('fitzpatricks'), 'fitzpatricks');
  assert.equal(currentVenueId('toString'), 'toString');
});

test('the house menu is a sane college-bar menu: whole cents, unique ids, ten usual drinks', () => {
  assert.ok(houseMenu.length >= 25);
  assert.equal(new Set(houseMenu.map((item) => item.id)).size, houseMenu.length);
  assert.equal(new Set(houseMenu.map((item) => item.name)).size, houseMenu.length);
  for (const item of houseMenu) {
    assert.ok(Number.isSafeInteger(item.price) && item.price >= 100 && item.price <= 10000, `${item.name}: ${item.price}`);
    assert.ok(Number.isSafeInteger(item.prepSeconds) && item.prepSeconds > 0, item.name);
    assert.ok(item.category && item.name && item.id.startsWith('h-'), item.name);
    assert.equal(Object.isFrozen(item), true);
    if (item.requiredModifier) assert.ok(item.modifiers.length >= 2, `${item.name} needs choices`);
  }
  assert.equal(usualDrinks.length, 10);
  assert.ok(usualDrinks.every((id) => houseMenu.find((item) => item.id === id && !item.requiredModifier)));
});

// The test suites run on the fixture menu (src/catalog.mjs). A worker with ROUNDS_TEST_MENU=house loads the real starter
// menu, as a server does, and orders a usual drink at each bar.
test('with the real starter menu, both bars are seeded and a guest can order at each', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-house-'));
  try {
    const source = `
      import { workerData, parentPort } from 'node:worker_threads';
      import { randomUUID } from 'node:crypto';
      const { RoundsService } = await import(workerData.domain);
      const service = new RoundsService({ dbPath: workerData.dir + '/app.sqlite', providerPath: workerData.dir + '/provider.sqlite' });
      const out = {};
      for (const venueId of ['oconnors', 'fitzpatricks']) {
        const order = await service.checkout({ venueId, id: 'guest-' + venueId, role: 'customer' },
          { items: [{ itemId: 'h-vodka-soda', quantity: 2 }], tipBps: 2000, customerName: 'Sam Test', idempotencyKey: randomUUID() });
        out[venueId] = { items: service.catalog(venueId).length, subtotal: order.money.subtotal, state: order.payment.state,
          first: service.catalog(venueId)[0].name };
      }
      service.close();
      parentPort.postMessage(out);`;
    const worker = new Worker(source, { eval: true, env: { ...process.env, ROUNDS_TEST_MENU: 'house' },
      workerData: { dir: dataDir, domain: new URL('../src/domain.mjs', import.meta.url).href } });
    const result = await new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
    for (const venueId of ['oconnors', 'fitzpatricks']) {
      assert.equal(result[venueId].items, houseMenu.length);
      assert.equal(result[venueId].first, 'Bud Light · can');
      assert.equal(result[venueId].subtotal, 2000);
      assert.equal(result[venueId].state, 'authorization_confirmed');
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('old links and saved choices that name the renamed bar open O’Connor’s; an unknown bar is refused', async (t) => {
  const { call, session } = await start(t);
  const menu = await call('/api/menu?venue=small-victories');
  assert.equal(menu.status, 200);
  assert.equal(menu.body.data.config.name, 'O’Connor’s');
  assert.equal((await session('customer', 'small-victories')).actor.venueId, 'oconnors');
  assert.equal((await call('/api/menu?venue=nowhere')).status, 404);
  assert.equal((await call('/api/session', { body: { role: 'customer', venueId: 'nowhere' } })).status, 404);
  // No bar named: the default bar, as before.
  assert.equal((await call('/api/session', { body: { role: 'customer' } })).body.data.actor.venueId, 'oconnors');
  const options = (await call('/api/sign-in-options')).body.data;
  assert.deepEqual(Object.keys(options.venues), ['oconnors', 'fitzpatricks']);
  assert.deepEqual(options.renamedVenues, { 'small-victories': 'oconnors' });
  const bars = (await call('/api/bars')).body.data.filter((bar) => bar.onRounds);
  assert.deepEqual(bars, [
    { id: 'fitzpatricks', name: 'Fitzpatrick’s', neighborhood: 'Boston', onRounds: true, fictional: true },
    { id: 'oconnors', name: 'O’Connor’s', neighborhood: 'Boston', onRounds: true, fictional: true },
  ]);
});

test('two bars on one server keep their own menu, settings, orders and staff work', async (t) => {
  const { app, call, session } = await start(t);
  const at = async (venueId) => ({ guest: await session('customer', venueId), bartender: await session('bartender', venueId, 'bartender-a'),
    manager: await session('manager', venueId) });
  const oc = await at('oconnors');
  const fitz = await at('fitzpatricks');
  // The same local people (Bartender A, the local manager) at two bars are two different actors.
  assert.equal(oc.bartender.actor.venueId, 'oconnors');
  assert.equal(fitz.bartender.actor.venueId, 'fitzpatricks');

  // Fitzpatrick’s runs out of a drink and pauses ordering; O’Connor’s is untouched.
  assert.equal((await call('/api/menu/availability', { token: fitz.manager.token, body: { itemId: 'm0', available: false } })).status, 200);
  assert.equal((await call('/api/config', { token: fitz.manager.token, body: { paused: true } })).status, 200);
  const ocMenu = (await call('/api/menu', { token: oc.guest.token })).body.data;
  assert.equal(ocMenu.items.find((item) => item.id === 'm0').available, true);
  assert.equal(ocMenu.config.paused, false);
  assert.equal((await call('/api/menu', { token: fitz.guest.token })).body.data.config.paused, true);

  // A round ordered at O’Connor’s is invisible and untouchable from Fitzpatrick’s.
  const placed = await call('/api/orders', { token: oc.guest.token, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Ada Guest',
    tipBps: 2000, idempotencyKey: randomUUID() } });
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  const order = placed.body.data;
  assert.equal((await call('/api/orders', { token: fitz.bartender.token })).body.data.some((entry) => entry.id === order.id), false);
  assert.equal((await call('/api/orders', { token: oc.bartender.token })).body.data.some((entry) => entry.id === order.id), true);
  for (const [path, body] of [[`/api/orders/${order.id}`], [`/api/orders/${order.id}/claim`, { version: order.version, eligible: true }],
    [`/api/orders/${order.id}/cancel`, { version: order.version }]]) {
    const result = await call(path, { token: fitz.bartender.token, body });
    assert.ok([403, 404].includes(result.status), `${path}: ${result.status}`);
  }
  // Its dashboard counts only its own bar.
  const fitzBoard = (await call('/api/dashboard', { token: fitz.manager.token })).body.data;
  assert.equal(JSON.stringify(fitzBoard).includes(order.id), false);
  // And at O’Connor’s the bartender takes it as usual.
  const claimed = await call(`/api/orders/${order.id}/claim`, { token: oc.bartender.token, body: { version: order.version, eligible: true } });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  assert.equal(app.service.simulator.effects('fitzpatricks').length, 0);
});

test('a bar renamed in the registry keeps its staff, invites, settings, sessions and guests’ home bar', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-rename-'));
  const ownerLogin = { username: owner.username, passwordHash: await hashPassword(owner.password) };
  // First start: makes the databases. Then the rows an older version wrote under the old id.
  const first = await start(t, { owner: ownerLogin }, dataDir);
  await first.close();
  const now = Date.now();
  const sessionsDb = new DatabaseSync(join(dataDir, 'sessions.sqlite'));
  sessionsDb.prepare(`INSERT INTO users (id, email, name, created_at, settings) VALUES ('user-1', 'staff@example.com', 'Sam', ?, ?)`)
    .run(now, JSON.stringify({ homeVenue: 'small-victories', defaultTipBps: 2500 }));
  sessionsDb.prepare(`INSERT INTO users (id, email, name, created_at, settings) VALUES ('user-2', 'other@example.com', 'Ana', ?, ?)`)
    .run(now, JSON.stringify({ homeVenue: 'fitzpatricks' }));
  sessionsDb.prepare(`INSERT INTO staff (venue_id, user_id, role, name, added_by, added_at) VALUES ('small-victories', 'user-1', 'bartender', 'Sam', 'owner', ?)`).run(now);
  sessionsDb.prepare(`INSERT INTO invites (id, token_hash, venue_id, role, name, created_by, created_at, expires_at) VALUES ('invite-1', 'hash-1', 'small-victories', 'manager', 'Jo', 'owner', ?, ?)`)
    .run(now, now + 86400_000);
  sessionsDb.prepare(`INSERT INTO sessions (token_hash, actor_id, role, venue_id, expires_at, user_id) VALUES ('session-1', 'user-1', 'bartender', 'small-victories', ?, 'user-1')`)
    .run(now + 86400_000);
  sessionsDb.close();
  const roundsDb = new DatabaseSync(join(dataDir, 'rounds.sqlite'));
  roundsDb.prepare(`INSERT INTO venue_config (venue_id, paused, capacity_seconds) VALUES ('small-victories', 1, 240)`).run();
  roundsDb.close();

  const second = await start(t, { owner: ownerLogin }, dataDir);
  assert.equal(second.app.service.config('oconnors').paused, true);
  assert.equal(second.app.service.config('oconnors').capacitySeconds, 240);
  await second.close();
  const after = new DatabaseSync(join(dataDir, 'sessions.sqlite'), { readOnly: true });
  assert.deepEqual(after.prepare('SELECT venue_id FROM staff').all().map((row) => row.venue_id), ['oconnors']);
  assert.deepEqual(after.prepare('SELECT venue_id FROM invites').all().map((row) => row.venue_id), ['oconnors']);
  assert.deepEqual(after.prepare(`SELECT venue_id FROM sessions WHERE token_hash = 'session-1'`).all().map((row) => row.venue_id), ['oconnors']);
  const settings = Object.fromEntries(after.prepare('SELECT id, settings FROM users ORDER BY id').all().map((row) => [row.id, JSON.parse(row.settings)]));
  assert.deepEqual(settings['user-1'], { homeVenue: 'oconnors', defaultTipBps: 2500 });
  assert.deepEqual(settings['user-2'], { homeVenue: 'fitzpatricks' });
  after.close();
  const config = new DatabaseSync(join(dataDir, 'rounds.sqlite'), { readOnly: true });
  assert.equal(config.prepare(`SELECT COUNT(*) AS n FROM venue_config WHERE venue_id = 'small-victories'`).get().n, 0);
  config.close();
});

// docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md: each layer on its own, so a failure of one still leaves
// the others standing. Every one of these was mutation-checked (see PROJECT_STATUS).
test('layer 2: a request whose session is for another bar than the page shows is refused before it does anything', async (t) => {
  const { app, url, call, session } = await start(t);
  const guest = await session('customer', 'oconnors');
  const send = async (venue, path, body) => {
    const response = await fetch(`${url}${path}`, { method: body ? 'POST' : 'GET', headers: { 'X-Rounds-Session': guest.token,
      'X-Rounds-Venue': venue, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const round = { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Ada Guest', tipBps: 2000, idempotencyKey: randomUUID() };
  const refused = await send('fitzpatricks', '/api/orders', round);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'WRONG_BAR');
  assert.equal((await send('fitzpatricks', '/api/menu')).body.error.code, 'WRONG_BAR');
  assert.equal(app.service.simulator.effects('oconnors').length + app.service.simulator.effects('fitzpatricks').length, 0, 'no hold anywhere');
  // The bar on screen and the session agree (and the old id of the same bar counts as the same bar): it goes through.
  assert.equal((await send('oconnors', '/api/orders', round)).status, 201);
  assert.equal((await send('small-victories', '/api/menu')).status, 200);
  // A page from before the header still works, held by the session's own bar.
  assert.equal((await call('/api/orders', { token: guest.token })).status, 200);
});

test('layer 5: a checkout or tab key already used at one bar is refused at another, never a second order or hold', async (t) => {
  const { app } = await start(t);
  const key = randomUUID();
  const sameGuest = (venueId) => ({ venueId, id: 'user-same-person', role: 'customer' });
  const round = { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Ada Guest', tipBps: 2000, idempotencyKey: key };
  const first = await app.service.checkout(sameGuest('oconnors'), round);
  await assert.rejects(app.service.checkout(sameGuest('fitzpatricks'), round), (error) => error.code === 'wrong_bar');
  // The retry at the right bar is still the same round.
  assert.equal((await app.service.checkout(sameGuest('oconnors'), round)).id, first.id);
  assert.equal(app.service.simulator.effects('fitzpatricks').length, 0);
  const tabKey = randomUUID();
  // Tabs are refused for a few hours after last call (02:00 by default), so last call is put twelve hours away at both bars.
  // Without it this test failed between 2 and 6 AM bar time (found 2026-12-12, 07:08 UTC).
  for (const venueId of ['oconnors', 'fitzpatricks']) {
    const { timeZone } = app.service.config(venueId);
    const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(Date.now()));
    app.service.updateConfig({ venueId, id: 'manager-a', role: 'manager' }, { tabCloseHour: (hourNow + 12) % 24 });
  }
  await app.service.openTab(sameGuest('oconnors'), { firstName: 'Ada', lastName: 'Guest', idempotencyKey: tabKey });
  await assert.rejects(app.service.openTab(sameGuest('fitzpatricks'), { firstName: 'Ada', lastName: 'Guest', idempotencyKey: tabKey }),
    (error) => error.code === 'wrong_bar');
  assert.equal(app.service.listTabs({ venueId: 'fitzpatricks', id: 'manager-a', role: 'manager' }).length, 0);
});

test('layer 8: the database itself refuses an event, payment, POS request or tab order filed under another bar', async (t) => {
  const { app, dataDir, close } = await start(t);
  const order = await app.service.checkout({ venueId: 'oconnors', id: 'guest-x', role: 'customer' },
    { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Ada Guest', tipBps: 2000, idempotencyKey: randomUUID() });
  await close();
  const db = new DatabaseSync(join(dataDir, 'rounds.sqlite'));
  t.after(() => db.close());
  const now = Date.now();
  const refused = (sql, ...args) => assert.throws(() => db.prepare(sql).run(...args), /record belongs to another bar/, sql.slice(0, 40));
  refused(`INSERT INTO events(venue_id, order_id, type, actor_id, created_at, detail) VALUES ('fitzpatricks', ?, 'note', 'x', ?, '{}')`, order.id, now);
  refused(`INSERT INTO payment_operations(key, order_id, kind, client_key, params, next_attempt_at, created_at) VALUES (?, ?, 'refund', 'k', ?, ?, ?)`,
    randomUUID(), order.id, JSON.stringify({ venueId: 'fitzpatricks', orderId: order.id, amount: 100 }), now, now);
  // A payment that names no bar at all is refused too: every payment says which bar it is for.
  refused(`INSERT INTO payment_operations(key, order_id, kind, client_key, params, next_attempt_at, created_at) VALUES (?, ?, 'refund', 'k2', ?, ?, ?)`,
    randomUUID(), order.id, JSON.stringify({ orderId: order.id, amount: 100 }), now, now);
  refused(`INSERT INTO outbox(key, order_id, type, paid_revision, params, next_attempt_at, created_at) VALUES (?, ?, 'sale', 1, ?, ?, ?)`,
    randomUUID(), order.id, JSON.stringify({ venueId: 'fitzpatricks', orderId: order.id }), now, now);
  // The same rows for the order's own bar are accepted (the triggers are not simply refusing everything).
  db.prepare(`INSERT INTO events(venue_id, order_id, type, actor_id, created_at, detail) VALUES ('oconnors', ?, 'note', 'x', ?, '{}')`).run(order.id, now);
});

test('demo guests order like a college bar: about 80% of drinks are the ten usuals, the top ones most', async () => {
  const { barDrinkPicker } = await import('../src/demo-patron.mjs');
  const menu = houseMenu.map((item) => ({ ...item, available: true }));
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const drink = barDrinkPicker(menu, random);
  const counts = new Map();
  for (let i = 0; i < 5000; i += 1) { const id = drink().id; counts.set(id, (counts.get(id) ?? 0) + 1); }
  const usualShare = usualDrinks.reduce((sum, id) => sum + (counts.get(id) ?? 0), 0) / 5000;
  assert.ok(usualShare > 0.76 && usualShare < 0.84, `usual share ${usualShare}`);
  assert.ok(counts.get(usualDrinks[0]) > 4 * counts.get(usualDrinks[9]), 'the top drink far outsells the tenth');
  // Never a drink that needs a choice, and never one that is 86'd.
  const required = new Set(houseMenu.filter((item) => item.requiredModifier).map((item) => item.id));
  assert.ok([...counts.keys()].every((id) => !required.has(id)));
  const out = barDrinkPicker(menu.map((item) => (item.id === usualDrinks[0] ? { ...item, available: false } : item)), random);
  for (let i = 0; i < 500; i += 1) assert.notEqual(out().id, usualDrinks[0]);
});
