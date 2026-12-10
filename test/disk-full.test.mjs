// Disk full (production-readiness plan item 4): SQLite answers SQLITE_FULL in the middle of a money write. The request must
// fail cleanly (a JSON 5xx, the server keeps running), leave nothing half-written, and once space returns the pending work
// must finish exactly once.
//
// How: this file wraps node:sqlite's DatabaseSync before the server is imported, only to get hold of the server's own
// connection to rounds.sqlite. On that connection the test sets PRAGMA max_page_count to the file's current size, so SQLite
// cannot grow the file, and adds a TEMP trigger that makes one chosen write need new pages (it writes a large blob into a
// scratch table). The error is SQLite's real SQLITE_FULL (errcode 13), raised inside the server's own transaction at that
// write. "Space returns" drops the trigger and lifts the page limit. The provider simulator stands in for Square, which
// lives elsewhere, so only Rounds' own file fills up.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

const sqlite = createRequire(import.meta.url)('node:sqlite');
const connections = [];
const RealDatabaseSync = sqlite.DatabaseSync;
sqlite.DatabaseSync = class extends RealDatabaseSync {
  constructor(...args) { super(...args); connections.push(this); }
};
syncBuiltinESMExports();
const { createApplication } = await import('../src/server.mjs');
const { checkInvariants } = await import('../scripts/load/invariants.mjs');

async function setup(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'rounds-full-'));
  // A fast worker, so the recovery loop really runs (and fails) while the disk is full.
  const app = await createApplication({ dataDir, workerInterval: 50 });
  const url = await app.listen(0);
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(async () => { await close(); rmSync(dataDir, { recursive: true, force: true }); });
  const roundsPath = join(dataDir, 'rounds.sqlite');
  const roundsDbs = () => connections.filter((db) => { try { return db.location() === roundsPath; } catch { return false; } });
  assert.ok(roundsDbs().length >= 1, 'found the server connection to rounds.sqlite');
  const triggers = [];
  const disk = {
    // Fills the disk for one kind of write: an INSERT into `table` (optionally only rows matching `when`).
    full(table, when = null) {
      for (const db of roundsDbs()) {
        db.exec('CREATE TABLE IF NOT EXISTS main.disk_filler (bytes BLOB)');
        const pages = db.prepare('PRAGMA main.page_count').get().page_count;
        const free = db.prepare('PRAGMA main.freelist_count').get().freelist_count;
        const size = db.prepare('PRAGMA main.page_size').get().page_size;
        db.exec(`PRAGMA main.max_page_count = ${pages}`);
        const name = `disk_full_${triggers.length}`;
        db.exec(`CREATE TEMP TRIGGER ${name} BEFORE INSERT ON main.${table} ${when ? `WHEN ${when}` : ''}
          BEGIN INSERT INTO disk_filler(bytes) VALUES (randomblob(${(free + 8) * size})); END`);
        triggers.push({ db, name });
      }
    },
    space() {
      for (const { db, name } of triggers.splice(0)) db.exec(`DROP TRIGGER temp.${name}`);
      for (const db of roundsDbs()) db.exec('PRAGMA main.max_page_count = 1073741823');
    },
  };
  const call = async (path, token, body) => {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/);
    const text = await response.text();
    // Nothing about SQLite, files or the test's filler leaks to the client.
    assert.doesNotMatch(text, /sqlite|disk_filler|database or disk/i);
    return { status: response.status, body: JSON.parse(text) };
  };
  const session = async (role, staffId) => (await call('/api/session', null, { role, staffId })).body.data.token;
  const rows = (sql, ...args) => roundsDbs()[0].prepare(sql).all(...args);
  const effects = (orderId) => app.service.simulator.effects('small-victories').filter((effect) => effect.orderId === orderId);
  return { app, call, session, disk, rows, effects, dataDir, close };
}

// A failed write answers with a JSON server error, and the server keeps serving.
async function assertCleanFailure(response, call) {
  assert.ok(response.status >= 500 && response.status <= 599, `expected a 5xx, got ${response.status}`);
  assert.equal(typeof response.body.error?.code, 'string');
  assert.equal((await call('/api/health')).status, 200);
}

async function until(what, check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

async function finalInvariants({ call, close, dataDir, rows }, manager) {
  assert.equal(rows('SELECT COUNT(*) AS n FROM disk_filler')[0].n, 0, 'every failed transaction rolled back completely');
  assert.deepEqual(rows('SELECT operation_key, SUM(amount) AS sum FROM ledger GROUP BY operation_key HAVING sum != 0'), []);
  assert.equal((await call('/api/reconcile', manager, {})).status, 200);
  const dashboard = (await call('/api/dashboard', manager)).body.data;
  assert.equal(dashboard.metrics.ledgerBalance, 0);
  assert.equal(dashboard.metrics.uncertainPayments, 0);
  await close();
  const result = checkInvariants(dataDir, { dashboard, served: new Map() });
  for (const check of result.checks) assert.ok(check.pass, `${check.name}: ${check.detail}`);
}

const orderInput = () => ({ items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Full Disk', tipBps: 2000, idempotencyKey: randomUUID() });

for (const [table, when] of [['orders', null], ['order_lines', null], ['payment_operations', null], ['events', "NEW.type = 'authorization_requested'"]]) {
  test(`disk full during order placement (${table} write): no round, no hold; the same checkout succeeds once space returns`, async (t) => {
    const context = await setup(t);
    const { call, session, disk, rows, effects } = context;
    const guest = await session('customer'), manager = await session('manager');
    const input = orderInput();
    disk.full(table, when);
    await assertCleanFailure(await call('/api/orders', guest, input), call);
    await sleep(200); // a few worker passes on a full disk
    assert.deepEqual(rows('SELECT COUNT(*) AS n FROM orders')[0].n, 0);
    assert.deepEqual(rows('SELECT COUNT(*) AS n FROM order_lines')[0].n, 0);
    assert.deepEqual(rows('SELECT COUNT(*) AS n FROM payment_operations')[0].n, 0);
    assert.deepEqual(rows('SELECT COUNT(*) AS n FROM events WHERE order_id IS NOT NULL')[0].n, 0);
    assert.equal(context.app.service.simulator.effects('small-victories').length, 0, 'the card was never touched');

    disk.space();
    const placed = await call('/api/orders', guest, input);
    assert.equal(placed.status, 201);
    assert.equal(placed.body.data.payment.state, 'authorization_confirmed');
    const again = await call('/api/orders', guest, input);
    assert.equal(again.body.data.id, placed.body.data.id);
    assert.equal(rows('SELECT COUNT(*) AS n FROM orders')[0].n, 1);
    assert.equal(rows('SELECT COUNT(*) AS n FROM payment_operations')[0].n, 1);
    assert.equal(effects(placed.body.data.id).length, 1, 'one hold');
    await finalInvariants(context, manager);
  });
}

for (const [table, when, label] of [['ledger', null, 'ledger'], ['events', "NEW.type = 'capture_confirmed'", 'event journal'],
  ['outbox', null, 'POS outbox']]) {
  test(`disk full while recording a capture result (${label} write): the round stays held, then the same capture is recorded once`, async (t) => {
    const context = await setup(t);
    const { call, session, disk, rows, effects } = context;
    const guest = await session('customer'), bartender = await session('bartender', 'bartender-a'), manager = await session('manager');
    const order = (await call('/api/orders', guest, orderInput())).body.data;
    assert.equal(order.payment.state, 'authorization_confirmed');

    disk.full(table, when);
    // The provider captures; Rounds cannot write down the answer.
    await assertCleanFailure(await call(`/api/orders/${order.id}/claim`, bartender, { version: order.version, eligible: true }), call);
    await sleep(300); // the worker retries (by lookup) and fails again, several times
    let seen = (await call(`/api/orders/${order.id}`, bartender)).body.data;
    assert.equal(seen.payment.state, 'capture_requested');
    assert.equal(seen.fulfillment, 'held');
    assert.equal((await call(`/api/orders/${order.id}/prepare`, bartender, { version: seen.version, itemId: seen.items[0].id, prepared: true })).status, 409);
    const [op] = rows(`SELECT * FROM payment_operations WHERE order_id = ? AND kind = 'capture'`, order.id);
    assert.equal(op.state, 'pending');
    assert.equal(rows('SELECT COUNT(*) AS n FROM ledger')[0].n, 0);
    assert.equal(rows('SELECT COUNT(*) AS n FROM outbox')[0].n, 0);
    assert.equal(rows(`SELECT COUNT(*) AS n FROM events WHERE type = 'capture_confirmed'`)[0].n, 0);
    assert.equal(effects(order.id).filter((effect) => effect.kind === 'capture').length, 1, 'captured once at the provider');

    disk.space();
    seen = await until('the recorded capture', async () => {
      const current = (await call(`/api/orders/${order.id}`, bartender)).body.data;
      return current.payment.state === 'capture_confirmed' && current;
    });
    assert.equal(seen.fulfillment, 'preparing');
    const captures = rows(`SELECT * FROM payment_operations WHERE order_id = ? AND kind = 'capture'`, order.id);
    assert.equal(captures.length, 1);
    assert.equal(captures[0].key, op.key);
    assert.equal(captures[0].state, 'succeeded');
    assert.ok(captures[0].attempts >= 2, `retried (${captures[0].attempts} attempts)`);
    const providerCaptures = effects(order.id).filter((effect) => effect.kind === 'capture');
    assert.equal(providerCaptures.length, 1, 'no second capture');
    assert.equal(providerCaptures[0].key, op.key);
    assert.deepEqual(rows('SELECT DISTINCT operation_key AS key FROM ledger').map((row) => row.key), [op.key]);
    assert.equal(rows(`SELECT COUNT(*) AS n FROM events WHERE order_id = ? AND type = 'capture_confirmed'`, order.id)[0].n, 1);
    await until('the POS sale', () => rows(`SELECT state FROM outbox WHERE order_id = ?`, order.id).every((row) => row.state === 'synced'));
    assert.equal(rows(`SELECT COUNT(*) AS n FROM outbox WHERE order_id = ? AND type = 'pos_sale'`, order.id)[0].n, 1);
    assert.equal(effects(order.id).filter((effect) => effect.kind === 'pos_sale').length, 1);
    await finalInvariants(context, manager);
  });
}

test('disk full on the event journal write of a claim: no capture is requested, the claim works once space returns', async (t) => {
  const context = await setup(t);
  const { call, session, disk, rows, effects } = context;
  const guest = await session('customer'), bartender = await session('bartender', 'bartender-a'), manager = await session('manager');
  const order = (await call('/api/orders', guest, orderInput())).body.data;

  disk.full('events', "NEW.type = 'capture_requested'");
  await assertCleanFailure(await call(`/api/orders/${order.id}/claim`, bartender, { version: order.version, eligible: true }), call);
  const [row] = rows('SELECT payment_state, owner_id, version FROM orders WHERE id = ?', order.id);
  assert.deepEqual({ ...row }, { payment_state: 'authorization_confirmed', owner_id: null, version: order.version });
  assert.equal(rows(`SELECT COUNT(*) AS n FROM payment_operations WHERE kind = 'capture'`)[0].n, 0, 'no capture without its journal entry');
  assert.equal(effects(order.id).filter((effect) => effect.kind === 'capture').length, 0);

  disk.space();
  const claimed = await call(`/api/orders/${order.id}/claim`, bartender, { version: order.version, eligible: true });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.body.data.payment.state, 'capture_confirmed');
  assert.equal(effects(order.id).filter((effect) => effect.kind === 'capture').length, 1);
  await until('the POS sale', () => rows(`SELECT state FROM outbox WHERE order_id = ?`, order.id).every((entry) => entry.state === 'synced'));
  await finalInvariants(context, manager);
});
