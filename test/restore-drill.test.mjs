// scripts/restore-drill.sh: restores a copy, checks it, starts the app on it, and refuses to touch live data.
// The Litestream round trip runs when a litestream binary is available (LITESTREAM_BIN or on PATH); the rest always runs.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApplication } from '../src/server.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const drill = join(root, 'scripts', 'restore-drill.sh');
const names = ['rounds', 'provider', 'sessions', 'toast-sim', 'square-journal', 'diagnostics'];

const freePort = () => new Promise((accept) => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => accept(port)); }); });
const run = (args, env = {}) => spawnSync('bash', [drill, ...args], { encoding: 'utf8', timeout: 60_000,
  env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
const count = (file, table) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n; } finally { db.close(); } };

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rounds-drill-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function evening(url) {
  const call = async (path, token, body) => {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(response.status < 400, `${path} ${response.status}`);
    return (await response.json()).data;
  };
  const session = async (role, staffId) => (await call('/api/session', null, { role, staffId })).token;
  const guest = await session('customer'), bartender = await session('bartender', 'bartender-a'), manager = await session('manager');
  for (let i = 0; i < 3; i += 1) {
    let order = await call('/api/orders', guest, { items: [{ itemId: 'm0', quantity: 1 }], customerName: `Guest ${i}`, tipBps: 2000, idempotencyKey: randomUUID() });
    if (i === 2) break; // one round left waiting, authorized
    order = await call(`/api/orders/${order.id}/claim`, bartender, { version: order.version, eligible: true });
    if (i === 0) await call(`/api/orders/${order.id}/refund`, manager, { version: order.version, amount: 250, idempotencyKey: randomUUID() });
  }
}

async function liveData(t) {
  const dir = scratch(t);
  const data = join(dir, 'data');
  const app = await createApplication({ dataDir: data, workerInterval: 0 });
  await evening(await app.listen(0));
  await app.service.tick({ force: true });
  await app.close();
  return { dir, data };
}

test('restore drill (SQLite backup copy): integrity, counts, money summary and the app started on the copy', async (t) => {
  const { dir, data } = await liveData(t);
  const out = join(dir, 'drill');
  const result = run(['--from-dir', data, '--out', out, '--port', String(await freePort())]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /rounds\.sqlite: integrity_check ok/);
  assert.match(result.stdout, /ledger balance 0¢/);
  assert.match(result.stdout, /"mode":"simulation","productionEnabled":false/);
  assert.match(result.stdout, /dashboard metrics \{"orders":3,/);
  assert.match(result.stdout, /reconciliation findings \{\}/);
  assert.match(result.stdout, /RESTORE DRILL PASSED/);
  for (const table of ['orders', 'payment_operations', 'ledger', 'events', 'outbox']) {
    assert.equal(count(join(out, 'restored', 'rounds.sqlite'), table), count(join(data, 'rounds.sqlite'), table), table);
  }
  assert.equal(count(join(out, 'restored', 'provider.sqlite'), 'effects'), count(join(data, 'provider.sqlite'), 'effects'));
});

test('restore drill refuses the live data directory, anything around it, and a folder that is not empty', async (t) => {
  const { dir, data } = await liveData(t);
  const before = readdirSync(data).map((name) => [name, statSync(join(data, name)).mtimeMs]);
  for (const out of [data, join(data, 'restored'), dir]) {
    const result = run(['--from-dir', data, '--out', out]);
    assert.equal(result.status, 2, out);
    assert.match(result.stderr, /refusing/);
  }
  const busy = join(dir, 'busy');
  mkdirSync(busy);
  writeFileSync(join(busy, 'keep.txt'), 'x');
  assert.match(run(['--from-dir', data, '--out', busy]).stderr, /not empty/);
  // The app's own data folder, by ROUNDS_DATA_DIR, and the container's /app/data.
  assert.match(run(['--out', join(data, 'x')], { ROUNDS_DATA_DIR: data }).stderr, /refusing/);
  assert.match(run(['--out', '/app/data']).stderr, /refusing/);
  assert.deepEqual(readdirSync(data).map((name) => [name, statSync(join(data, name)).mtimeMs]), before, 'live files untouched');
});

test('restore drill fails on a damaged or unbalanced copy', async (t) => {
  const { dir, data } = await liveData(t);
  // One extra, unbalanced ledger posting on a real capture must be reported, not passed.
  const db = new DatabaseSync(join(data, 'rounds.sqlite'));
  const { key } = db.prepare(`SELECT key FROM payment_operations WHERE kind = 'capture' AND state = 'succeeded' LIMIT 1`).get();
  db.prepare('INSERT INTO ledger(operation_key, account, amount) VALUES (?, ?, ?)').run(key, 'unexplained_adjustment', 100);
  db.close();
  let result = run(['--from-dir', data, '--out', join(dir, 'unbalanced'), '--port', String(await freePort())]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /PROBLEM: ledger does not balance/);
  assert.match(result.stdout, /RESTORE DRILL FAILED/);
  // Overwrite pages in the middle of the file: integrity_check must catch it.
  const damaged = join(dir, 'damaged');
  mkdirSync(damaged);
  execFileSync(process.execPath, [join(root, 'scripts', 'restore-drill.mjs'), 'copy', data, damaged, ...names]);
  const file = join(damaged, 'rounds.sqlite');
  const fd = openSync(file, 'r+');
  writeSync(fd, Buffer.alloc(4096 * 3, 0x5a), 0, 4096 * 3, 4096 * 4);
  closeSync(fd);
  result = run(['--from-dir', damaged, '--out', join(dir, 'damaged-drill'), '--port', String(await freePort())]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /PROBLEM: rounds\.sqlite(: database disk image is malformed| failed integrity_check)/);
  assert.match(result.stdout, /RESTORE DRILL FAILED/);
});

const litestream = process.env.LITESTREAM_BIN || spawnSync('bash', ['-c', 'command -v litestream'], { encoding: 'utf8' }).stdout.trim();
test('restore drill from a Litestream file replica matches the live data', { skip: litestream ? false : 'no litestream binary (set LITESTREAM_BIN)' }, async (t) => {
  const dir = scratch(t);
  const data = join(dir, 'live', 'data');
  mkdirSync(data, { recursive: true });
  const config = join(dir, 'litestream.yml');
  writeFileSync(config, `dbs:\n${names.map((name) => `  - path: ${join(data, `${name}.sqlite`)}\n    replica:\n      type: file\n      path: ${join(dir, 'replica', name)}\n`).join('')}`);
  const port = await freePort();
  const child = spawn(litestream, ['replicate', '-config', config, '-exec', `node ${join(root, 'src', 'server.mjs')}`],
    { env: { PATH: process.env.PATH, HOME: dir, ROUNDS_TEST_MENU: 'fixture', ROUNDS_DATA_DIR: data, PORT: String(port), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((accept) => child.once('close', accept));
  try {
    await new Promise((accept, reject) => {
      let text = '';
      const read = (chunk) => { text += chunk; if (text.includes('Rounds is ready')) accept(); };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.once('error', reject);
      child.once('close', () => reject(new Error('Litestream exited before the server was ready.')));
    });
    await evening(`http://127.0.0.1:${port}`);
    await new Promise((accept) => setTimeout(accept, 3000)); // the worker syncs POS; Litestream ships each second
  } finally {
    // Even a failed assertion must stop the server. SIGKILL would leave the app running with its output pipes open.
    child.kill('SIGTERM');
    await exited;
  }
  const out = join(dir, 'drill');
  const result = run(['--config', config, '--out', out, '--litestream', litestream, '--port', String(await freePort())]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /rounds: restored/);
  assert.match(result.stdout, /square-journal: no replica/);
  for (const table of ['orders', 'payment_operations', 'ledger', 'events', 'outbox']) {
    assert.equal(count(join(out, 'restored', 'rounds.sqlite'), table), count(join(data, 'rounds.sqlite'), table), table);
  }
});
