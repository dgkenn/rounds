import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoundsService } from '../src/domain.mjs';
import { ToastSimulator } from '../src/bridge/toast/simulator.mjs';

const cli = resolve(dirname(fileURLToPath(import.meta.url)), '../src/bridge/cli.mjs');
const venueId = 'small-victories';
const manager = { venueId, role: 'manager', id: 'manager-demo' };

function baseEnv(dataDir, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^TOAST_|^ROUNDS_/.test(key)));
  return { ...env, ROUNDS_DATA_DIR: dataDir, ...extra };
}

function run(dataDir, args, extra) {
  const result = spawnSync(process.execPath, [cli, ...args], { env: baseEnv(dataDir, extra), encoding: 'utf8', timeout: 30000 });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch { /* usage errors may print text */ }
  return { code: result.status, stdout: result.stdout, stderr: result.stderr, json };
}

// A data folder as the running server leaves it: the app database and the simulated Toast store exist.
async function dataDir(t) {
  const directory = await mkdtemp(join(tmpdir(), 'rounds-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  open(directory).close();
  new ToastSimulator(join(directory, 'toast-sim.sqlite')).close();
  return directory;
}

function open(directory) {
  return new RoundsService({ dbPath: join(directory, 'rounds.sqlite'), providerPath: join(directory, 'provider.sqlite') });
}

test('health reports the simulated Toast mode', async t => {
  const directory = await dataDir(t);
  const result = run(directory, ['health']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.toastMode, 'simulated');
  assert.equal(result.json.ok, true);
});

test('unknown commands and missing flags are usage errors', async t => {
  const directory = await dataDir(t);
  assert.equal(run(directory, ['bogus']).code, 2);
  assert.equal(run(directory, []).code, 2);
  assert.equal(run(directory, ['export-diagnostics']).code, 2, 'diagnostics require --redacted');
  assert.equal(run(directory, ['import-menu']).code, 2, 'import requires --dry-run: the CLI never writes');
  assert.equal(run(directory, ['verify', '2026-12-08']).code, 2, 'verify requires --dry-run');
  assert.equal(run(directory, ['closeout', '2026-02-30']).code, 2);
});

test('verify --dry-run prints findings without storing a close-out', async t => {
  const directory = await dataDir(t);
  const result = run(directory, ['verify', '2026-12-08', '--dry-run']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.businessDate, '2026-12-08');
  assert.ok(Array.isArray(result.json.findings));
  assert.equal(result.json.stored, false);
  const service = open(directory);
  try { assert.deepEqual(service.listCloseouts(manager), []); } finally { service.close(); }
});

test('import-menu --dry-run prints the diff without creating an import', async t => {
  const directory = await dataDir(t);
  const result = run(directory, ['import-menu', '--dry-run']);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.json.diff.added.length > 0);
  assert.ok(result.json.diff.blocked.some(item => item.name === 'Boulevardier'));
  const service = open(directory);
  try {
    const source = service.menuSource(manager);
    assert.equal(source.pendingImport, null);
    assert.equal(source.lastImportAt, null);
  } finally { service.close(); }
});

test('closeout prints the draft sheet for a date', async t => {
  const directory = await dataDir(t);
  const result = run(directory, ['closeout', '2026-12-08']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.draft.businessDate, '2026-12-08');
  assert.deepEqual(result.json.closeouts, []);
});

test('validate-config flags a live-read opt-in without credentials, by variable name only', async t => {
  const directory = await dataDir(t);
  const fine = run(directory, ['validate-config']);
  assert.equal(fine.code, 0, fine.stderr);
  assert.equal(fine.json.toastMode, 'simulated');
  const broken = run(directory, ['validate-config'], { ROUNDS_TOAST_LIVE_READ: '1', TOAST_CLIENT_ID: 'id-value', TOAST_CLIENT_SECRET: 'supersecret' });
  assert.equal(broken.code, 1);
  assert.match(broken.stdout, /TOAST_RESTAURANT_GUID/);
  assert.doesNotMatch(broken.stdout + broken.stderr, /supersecret|id-value/);
});

test('export-diagnostics --redacted never prints secrets or customer names', async t => {
  const directory = await dataDir(t);
  const service = open(directory);
  try {
    await service.checkout({ venueId, role: 'customer', id: 'diag-guest' },
      { items: [{ itemId: 'm1', quantity: 1 }], tipBps: 0, customerName: 'Zelda Quartermain', idempotencyKey: 'diagnostics-checkout' });
  } finally { service.close(); }
  const result = run(directory, ['export-diagnostics', '--redacted'], { TOAST_CLIENT_SECRET: 'supersecret', TOAST_CLIENT_ID: 'client-id-value' });
  assert.equal(result.code, 0, result.stderr);
  const output = result.stdout + result.stderr;
  assert.doesNotMatch(output, /supersecret|client-id-value|Zelda|Quartermain/);
  assert.equal(result.json.toastMode, 'simulated');
  assert.ok(Array.isArray(result.json.capabilities) && result.json.capabilities.length > 0);
  assert.ok(Array.isArray(result.json.closeouts));
  assert.equal(result.json.operations.authorize.succeeded, 1);
  assert.equal(typeof result.json.config.posRoute, 'string');
});

test('commands never change the databases, and a missing data folder is an error', async t => {
  const directory = await dataDir(t);
  const files = ['rounds.sqlite', 'provider.sqlite', 'toast-sim.sqlite'].map(name => join(directory, name));
  const fingerprint = () => files.map(file => `${createHash('sha256').update(readFileSync(file)).digest('hex')}:${statSync(file).mtimeMs}`);
  const before = fingerprint();
  for (const args of [['health'], ['validate-config'], ['import-menu', '--dry-run'], ['closeout', '2026-12-08'], ['verify', '2026-12-08', '--dry-run'],
    ['export-diagnostics', '--redacted']]) {
    const result = run(directory, args);
    assert.equal(result.code, 0, `${args[0]}: ${result.stdout}${result.stderr}`);
  }
  assert.deepEqual(fingerprint(), before);
  const missing = join(directory, 'typo');
  const result = run(missing, ['verify', '2026-12-08', '--dry-run']);
  assert.equal(result.code, 1);
  assert.match(result.stdout, /no Rounds data/i);
  assert.equal(existsSync(missing), false, 'nothing is created');
});
