// Crash injection (production-readiness plan item 4). The real server (node src/server.mjs, simulator payments, a temp data
// directory) is SIGKILLed at the worst moments of a payment, then restarted on the same files.
//
// How the kill lands exactly where we want it, without changing the server: the payment provider simulator and Rounds keep
// separate SQLite files, and every write to either takes SQLite's write lock. The test holds those locks from outside:
//   - holding provider.sqlite's lock stops the server after it has journalled the operation (payment_operations or
//     tab_operations, with its lease) and before the provider has the request: "the provider never heard of it";
//   - handing over to rounds.sqlite's lock and then letting the provider go stops it after the provider committed the
//     charge and before Rounds recorded the answer: "the money moved, Rounds doesn't know".
// The server waits on the lock (its busy timeout is 5 s) and is killed while waiting.
//
// After the kill the dead process's 60-second lease still covers the operation. A first restart, inside the lease, must leave
// it alone and keep the round held. A second restart "a minute later" (test/helpers/clock-offset.mjs moves Date.now) must
// recover it with the SAME key and parameters, with no second charge, then pass the money invariants.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { checkInvariants } from '../scripts/load/invariants.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serverPath = join(root, 'src', 'server.mjs');
const clockHelper = join(root, 'test', 'helpers', 'clock-offset.mjs');
// Past the dead process's payment lease (60 s in src/domain.mjs).
const afterLease = 61_000;
const capturedStates = new Set(['capture_confirmed', 'partially_refunded', 'fully_refunded', 'refund_requested', 'refund_outcome_unknown']);

// The server as Render runs it, minus Litestream: no Square, Toast, owner or email settings reach it.
async function startServer(t, dataDir, { clockOffsetMs = 0 } = {}) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ROUNDS_TEST_MENU: 'fixture', ROUNDS_DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1',
    ...(clockOffsetMs ? { ROUNDS_TEST_CLOCK_OFFSET_MS: String(clockOffsetMs) } : {}) };
  const child = spawn(process.execPath, [...(clockOffsetMs ? ['--import', clockHelper] : []), serverPath], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((accept) => child.once('exit', (code, signal) => accept({ code, signal })));
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const url = await new Promise((accept, reject) => {
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/Rounds is ready at (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) accept(match[1]);
    });
    exited.then(({ code, signal }) => reject(new Error(`server exited (${code ?? signal}) before it was ready: ${stderr}`)));
  });
  const call = async (path, token, body) => {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return {
    url, child, call, stderr: () => stderr,
    async kill() { child.kill('SIGKILL'); const result = await exited; assert.equal(result.signal, 'SIGKILL'); },
    async stop() { child.kill('SIGTERM'); const result = await exited; assert.equal(result.code, 0, `graceful stop failed: ${stderr}`); },
  };
}

function scratch(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'rounds-crash-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

// Reads the server's files directly (WAL readers never block, and never take the write lock).
function read(dataDir, file, sql, ...args) {
  const db = new DatabaseSync(join(dataDir, file), { readOnly: true });
  try { return db.prepare(sql).all(...args); } finally { db.close(); }
}

// SQLite's write lock on one of the server's files, held from this test process.
function writeLock(dataDir, file) {
  const db = new DatabaseSync(join(dataDir, file));
  db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
  return { release() { db.exec('ROLLBACK'); db.close(); } };
}

async function until(what, check, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

// Leaves the server stuck at one of the two crash points for `kind` operations in `table`, then SIGKILLs it.
// `start` fires the request that begins the operation; `match` picks the operation row.
async function crashDuring(dataDir, server, { table, match, start, providerApplied }) {
  const provider = writeLock(dataDir, 'provider.sqlite');
  let rounds = null;
  let answered = false;
  const pending = start().then((response) => { answered = true; return response; }, () => { answered = true; });
  try {
    // The operation is journalled and leased (committed), and the server is now waiting for the provider's lock.
    const op = await until('the journalled operation', () => read(dataDir, 'rounds.sqlite', `SELECT * FROM ${table} WHERE attempts >= 1 AND leased_until IS NOT NULL`)
      .find(match));
    if (providerApplied) {
      rounds = writeLock(dataDir, 'rounds.sqlite');
      provider.release();
      // The provider commits the effect; the server then waits for rounds.sqlite to record the answer.
      await until('the provider effect', () => read(dataDir, 'provider.sqlite', 'SELECT 1 FROM effects WHERE key = ?', op.key).length === 1);
    }
    await sleep(200);
    assert.equal(answered, false, 'the request must still be in flight when the server dies');
    await server.kill();
    return op;
  } finally {
    if (!providerApplied) provider.release();
    rounds?.release();
    await pending;
  }
}

const effectsFor = (dataDir, orderId) => read(dataDir, 'provider.sqlite', 'SELECT * FROM effects WHERE order_id = ? ORDER BY sequence', orderId)
  .map((row) => ({ ...row, params: row.params, result: JSON.parse(row.result) }));

async function sessions(server) {
  const session = async (role, staffId) => (await server.call('/api/session', null, { role, staffId })).body.data.token;
  return { guest: await session('customer'), bartender: await session('bartender', 'bartender-a'), manager: await session('manager') };
}

const orderInput = () => ({ items: [{ itemId: 'm0', quantity: 2 }], customerName: 'Crash Guest', tipBps: 1800, idempotencyKey: randomUUID() });

// Ledger, provider and reconciliation invariants (the same checks the load test runs), after the server has stopped.
async function assertInvariants(dataDir, server, managerToken) {
  const reconciled = await server.call('/api/reconcile', managerToken, {});
  assert.equal(reconciled.status, 200);
  const dashboard = (await server.call('/api/dashboard', managerToken)).body.data;
  await server.stop();
  const result = checkInvariants(dataDir, { dashboard, served: new Map() });
  for (const check of result.checks) assert.ok(check.pass, `${check.name}: ${check.detail}`);
  // Every operation's ledger entries balance on their own, and only confirmed captures and refunds post.
  const unbalanced = read(dataDir, 'rounds.sqlite', 'SELECT operation_key, SUM(amount) AS sum FROM ledger GROUP BY operation_key HAVING sum != 0');
  assert.deepEqual(unbalanced, []);
  const posted = read(dataDir, 'rounds.sqlite', `SELECT DISTINCT ledger.operation_key AS key, op.kind, op.state FROM ledger
    LEFT JOIN payment_operations AS op ON op.key = ledger.operation_key`);
  assert.ok(posted.every((row) => ['capture', 'refund'].includes(row.kind) && row.state === 'succeeded'), JSON.stringify(posted));
  return dashboard;
}

for (const providerApplied of [false, true]) {
  const moment = providerApplied ? 'after the provider captured, before Rounds recorded it' : 'after the capture was journalled, before the provider had it';
  test(`SIGKILL mid-capture (${moment}): the restart recovers the same capture once and never releases the round early`, async (t) => {
    const dataDir = scratch(t);
    let server = await startServer(t, dataDir);
    const { guest, bartender, manager } = await sessions(server);
    const placed = await server.call('/api/orders', guest, orderInput());
    assert.equal(placed.status, 201);
    const order = placed.body.data;
    assert.equal(order.payment.state, 'authorization_confirmed');

    const op = await crashDuring(dataDir, server, { table: 'payment_operations', providerApplied,
      match: (row) => row.order_id === order.id && row.kind === 'capture',
      start: () => server.call(`/api/orders/${order.id}/claim`, bartender, { version: order.version, eligible: true }) });

    // Dead: the capture is journalled, the round held, and the provider has the capture only if it got that far.
    const [dead] = read(dataDir, 'rounds.sqlite', 'SELECT payment_state, fulfillment FROM orders WHERE id = ?', order.id);
    assert.deepEqual({ ...dead }, { payment_state: 'capture_requested', fulfillment: 'held' });
    assert.equal(effectsFor(dataDir, order.id).filter((effect) => effect.kind === 'capture').length, providerApplied ? 1 : 0);

    // Restart inside the dead process's lease: nothing is sent again, the round stays held, and it cannot be made or served.
    server = await startServer(t, dataDir);
    let seen = (await server.call(`/api/orders/${order.id}`, bartender)).body.data;
    assert.equal(seen.payment.state, 'capture_requested');
    assert.equal(seen.fulfillment, 'held');
    const prepare = await server.call(`/api/orders/${order.id}/prepare`, bartender, { version: seen.version, itemId: seen.items[0].id, prepared: true });
    assert.equal(prepare.status, 409);
    const serve = await server.call(`/api/orders/${order.id}/serve`, bartender, { version: seen.version, eligible: true });
    assert.equal(serve.status, 409);
    await sleep(2300); // one worker tick (every 2 s)
    assert.equal(effectsFor(dataDir, order.id).filter((effect) => effect.kind === 'capture').length, providerApplied ? 1 : 0);
    await server.stop();

    // A minute later the lease has run out: the worker settles the ORIGINAL operation.
    server = await startServer(t, dataDir, { clockOffsetMs: afterLease });
    // The server runs one worker pass before it says it is ready.
    seen = (await server.call(`/api/orders/${order.id}`, bartender)).body.data;
    assert.equal(seen.payment.state, 'capture_confirmed');
    assert.equal(seen.fulfillment, 'preparing');

    const captures = read(dataDir, 'rounds.sqlite', `SELECT * FROM payment_operations WHERE order_id = ? AND kind = 'capture'`, order.id);
    assert.equal(captures.length, 1, 'recovery must not journal a second capture');
    assert.equal(captures[0].key, op.key);
    assert.equal(captures[0].params, op.params);
    assert.equal(captures[0].state, 'succeeded');
    assert.equal(captures[0].attempts, 2);
    const providerCaptures = effectsFor(dataDir, order.id).filter((effect) => effect.kind === 'capture');
    assert.equal(providerCaptures.length, 1, 'exactly one capture reached the provider');
    assert.equal(providerCaptures[0].key, op.key);
    assert.equal(providerCaptures[0].params, op.params, 'the provider saw the original parameters');
    const [payment] = read(dataDir, 'provider.sqlite', 'SELECT * FROM payments WHERE order_id = ?', order.id);
    assert.equal(payment.state, 'captured');
    assert.equal(payment.captured, order.money.total);
    // The event journal shows the round released (capture_confirmed) only after the capture request, once.
    const events = read(dataDir, 'rounds.sqlite', 'SELECT type, version FROM events WHERE order_id = ? ORDER BY id', order.id).map((event) => event.type);
    assert.equal(events.filter((type) => type === 'capture_confirmed').length, 1);
    assert.ok(events.indexOf('capture_requested') < events.indexOf('capture_confirmed'));

    // The round goes on normally: made, handed over, and the POS gets one sale.
    for (const item of seen.items) seen = (await server.call(`/api/orders/${order.id}/prepare`, bartender, { version: seen.version, itemId: item.id, prepared: true })).body.data;
    const served = await server.call(`/api/orders/${order.id}/serve`, bartender, { version: seen.version, eligible: true });
    assert.equal(served.status, 200);
    assert.equal(served.body.data.fulfillment, 'served');
    const dashboard = await assertInvariants(dataDir, server, manager);
    assert.equal(dashboard.metrics.captured, order.money.total);
    assert.equal(dashboard.metrics.ledgerBalance, 0);
    assert.equal(effectsFor(dataDir, order.id).filter((effect) => effect.kind === 'pos_sale').length, 1);
  });
}

test('SIGKILL after a checkout is journalled, before the provider has the hold: the guest retry and the restart reuse one authorization', async (t) => {
  const dataDir = scratch(t);
  let server = await startServer(t, dataDir);
  const { guest, bartender, manager } = await sessions(server);
  const input = orderInput();
  const op = await crashDuring(dataDir, server, { table: 'payment_operations', providerApplied: false,
    match: (row) => row.kind === 'authorize', start: () => server.call('/api/orders', guest, input) });
  assert.equal(read(dataDir, 'provider.sqlite', 'SELECT * FROM effects').length, 0);
  const [order] = read(dataDir, 'rounds.sqlite', 'SELECT * FROM orders');
  assert.equal(order.payment_state, 'authorization_requested');

  // The guest's phone never got an answer and sends the same checkout again: the same round and operation come back, still
  // unconfirmed (the dead process's lease), and a bartender cannot claim it.
  server = await startServer(t, dataDir);
  const retry = await server.call('/api/orders', guest, input);
  assert.equal(retry.status, 201);
  assert.equal(retry.body.data.id, order.id);
  assert.equal(retry.body.data.payment.state, 'authorization_requested');
  const claim = await server.call(`/api/orders/${order.id}/claim`, bartender, { version: retry.body.data.version, eligible: true });
  assert.equal(claim.status, 409);
  assert.equal(read(dataDir, 'rounds.sqlite', 'SELECT * FROM payment_operations').length, 1);
  await server.stop();

  server = await startServer(t, dataDir, { clockOffsetMs: afterLease });
  const seen = (await server.call(`/api/orders/${order.id}`, guest)).body.data;
  assert.equal(seen.payment.state, 'authorization_confirmed');
  const ops = read(dataDir, 'rounds.sqlite', 'SELECT * FROM payment_operations');
  assert.equal(ops.length, 1);
  assert.equal(ops[0].key, op.key);
  assert.equal(ops[0].params, op.params);
  const effects = read(dataDir, 'provider.sqlite', 'SELECT * FROM effects');
  assert.equal(effects.length, 1);
  assert.equal(effects[0].key, op.key);
  assert.equal(effects[0].params, op.params);
  assert.equal(read(dataDir, 'provider.sqlite', 'SELECT * FROM payments').length, 1, 'one hold on the card');
  const claimed = await server.call(`/api/orders/${order.id}/claim`, bartender, { version: seen.version, eligible: true });
  assert.equal(claimed.body.data.payment.state, 'capture_confirmed');
  await assertInvariants(dataDir, server, manager);
});

test('SIGKILL after the provider placed a tab hold, before Rounds recorded it: no drink goes on until the restart confirms the same hold', async (t) => {
  const dataDir = scratch(t);
  let server = await startServer(t, dataDir);
  const { guest, bartender, manager } = await sessions(server);
  // Tabs are refused for a few hours after last call; put last call twelve hours away, as test/tabs.test.mjs does.
  const hour = (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
  assert.equal((await server.call('/api/config', manager, { tabCloseHour: hour })).status, 200);
  const open = { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID() };
  const op = await crashDuring(dataDir, server, { table: 'tab_operations', providerApplied: true,
    match: (row) => row.kind === 'authorize', start: () => server.call('/api/tabs', guest, open) });
  const [tabRow] = read(dataDir, 'rounds.sqlite', 'SELECT * FROM tabs');
  assert.equal(tabRow.state, 'opening');
  assert.equal(read(dataDir, 'provider.sqlite', `SELECT * FROM payments WHERE state = 'authorized'`).length, 1);

  // Inside the lease: the tab is still opening, so the bartender cannot hand a drink over on it.
  server = await startServer(t, dataDir);
  const early = await server.call(`/api/tabs/${tabRow.id}/drinks`, bartender, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, 'tab_not_open');
  assert.equal(read(dataDir, 'rounds.sqlite', 'SELECT * FROM tab_lines').length, 0);
  await server.stop();

  server = await startServer(t, dataDir, { clockOffsetMs: afterLease });
  let tab = (await server.call(`/api/tabs/${tabRow.id}`, guest)).body.data;
  assert.equal(tab.state, 'open');
  assert.equal(tab.hold.state, 'succeeded');
  const holds = read(dataDir, 'rounds.sqlite', `SELECT * FROM tab_operations WHERE kind = 'authorize'`);
  assert.equal(holds.length, 1);
  assert.equal(holds[0].key, op.key);
  assert.equal(holds[0].params, op.params);
  const effects = read(dataDir, 'provider.sqlite', `SELECT * FROM effects WHERE kind = 'authorize'`);
  assert.equal(effects.length, 1, 'one hold placed at the provider');
  assert.equal(effects[0].key, op.key);
  assert.equal(read(dataDir, 'provider.sqlite', 'SELECT * FROM payments').length, 1);

  // Now a drink goes on, and the tab closes against that one hold.
  const poured = await server.call(`/api/tabs/${tab.id}/drinks`, bartender, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  assert.equal(poured.status, 200);
  // The guest picks the tip (the 25% walk-out close needs the guest asked first).
  tab = (await server.call(`/api/tabs/${tab.id}/tip`, guest, { tipBps: 2500 })).body.data;
  const closed = await server.call(`/api/tabs/${tab.id}/close`, bartender, { version: tab.version });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.data.state, 'closed');
  assert.ok(capturedStates.has(closed.body.data.order.paymentState), closed.body.data.order.paymentState);
  const [payment] = read(dataDir, 'provider.sqlite', 'SELECT * FROM payments');
  assert.equal(payment.state, 'captured');
  assert.ok(payment.captured <= payment.amount);
  await assertInvariants(dataDir, server, manager);
});
