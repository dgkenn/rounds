// Helper for scripts/restore-drill.sh. Never writes to the files it checks, never contacts anything.
//   node scripts/restore-drill.mjs copy SRC_DIR DST_DIR NAME...   online SQLite backup of SRC_DIR/NAME.sqlite into DST_DIR
//   node scripts/restore-drill.mjs check DIR NAME...               integrity, row counts and a money summary; exit 1 on a problem
//   node scripts/restore-drill.mjs app URL                         the started app's health and manager dashboard (local session)
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

const [command, ...args] = process.argv.slice(2);
const capturedStates = new Set(['capture_confirmed', 'partially_refunded', 'fully_refunded', 'refund_requested', 'refund_outcome_unknown']);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : 'none');

async function copy(source, target, names) {
  for (const name of names) {
    const from = join(source, `${name}.sqlite`);
    if (!existsSync(from)) { console.log(`  ${name}: no file in ${source}, skipped`); continue; }
    const db = new DatabaseSync(from, { readOnly: true });
    try { await backup(db, join(target, `${name}.sqlite`)); } finally { db.close(); }
    console.log(`  ${name}: copied with the SQLite backup API`);
  }
}

function check(dir, names) {
  let problems = 0;
  const problem = (text) => { problems += 1; console.log(`  PROBLEM: ${text}`); };
  for (const name of names) {
    const path = join(dir, `${name}.sqlite`);
    if (!existsSync(path)) {
      if (name === 'rounds') problem('rounds.sqlite was not restored');
      else console.log(`\n${name}.sqlite: not restored (no replica)`);
      continue;
    }
    let db;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
      console.log(`\n${name}.sqlite: integrity_check ${integrity.join('; ')}`);
      if (integrity.length !== 1 || integrity[0] !== 'ok') { problem(`${name}.sqlite failed integrity_check`); continue; }
      const tables = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
      const counts = tables.map(({ name: table }) => `${table} ${db.prepare(`SELECT COUNT(*) AS n FROM "${table.replaceAll('"', '""')}"`).get().n}`);
      console.log(`  rows: ${counts.join(', ') || 'no tables'}`);
      if (name === 'rounds') money(db, problem);
    } catch (error) {
      // A badly damaged file cannot even be checked (SQLITE_CORRUPT, SQLITE_NOTADB).
      console.log(`\n${name}.sqlite: could not be read`);
      problem(`${name}.sqlite: ${error.message}`);
    } finally { db?.close(); }
  }
  console.log(problems ? `\n${problems} problem(s) in the restored copy.` : '\nRestored copy: integrity ok, money summary consistent.');
  return problems;
}

// Provider-independent: only what rounds.sqlite says about itself (the provider comparison is the app's dashboard).
function money(db, problem) {
  const orders = db.prepare('SELECT * FROM orders').all();
  const operations = db.prepare('SELECT * FROM payment_operations').all();
  const tabOperations = db.prepare('SELECT * FROM tab_operations').all();
  const ledger = db.prepare('SELECT operation_key, account, amount FROM ledger').all();
  const balance = ledger.reduce((sum, row) => sum + row.amount, 0);
  const byOperation = new Map();
  for (const row of ledger) byOperation.set(row.operation_key, (byOperation.get(row.operation_key) ?? 0) + row.amount);
  const unbalanced = [...byOperation.values()].filter((sum) => sum !== 0).length;
  const opsByKey = new Map(operations.map((op) => [op.key, op]));
  const strayPostings = [...byOperation.keys()].filter((key) => { const op = opsByKey.get(key); return !op || op.state !== 'succeeded' || !['capture', 'refund'].includes(op.kind); }).length;
  const clearing = ledger.filter((row) => row.account === 'provider_clearing').reduce((sum, row) => sum + row.amount, 0);
  const captured = orders.filter((order) => capturedStates.has(order.payment_state));
  const capturedTotal = captured.reduce((sum, order) => sum + JSON.parse(order.money).total, 0);
  const refundedTotal = orders.reduce((sum, order) => sum + order.refunded, 0);
  const capturesWithoutLedger = captured.filter((order) => !operations.some((op) => op.order_id === order.id && op.kind === 'capture' && byOperation.has(op.key))).length;
  const servedUnpaid = orders.filter((order) => !order.tab_id && ['preparing', 'ready', 'served'].includes(order.fulfillment) && !capturedStates.has(order.payment_state)).length;
  const uncertain = [...operations, ...tabOperations].filter((op) => ['pending', 'unknown'].includes(op.state)).length;
  const posBacklog = db.prepare(`SELECT COUNT(*) AS n FROM outbox WHERE state != 'synced'`).get().n;
  const states = orders.reduce((acc, order) => ({ ...acc, [order.payment_state]: (acc[order.payment_state] ?? 0) + 1 }), {});
  const latest = Math.max(...[db.prepare('SELECT MAX(created_at) AS at FROM events').get().at, ...orders.map((order) => order.updated_at)].filter(Number.isFinite));
  console.log('  money summary (from rounds.sqlite alone):');
  console.log(`    orders ${orders.length} by payment state ${JSON.stringify(states)}`);
  console.log(`    captured ${capturedTotal}¢, refunded ${refundedTotal}¢, ledger provider_clearing ${clearing}¢, ledger balance ${balance}¢`);
  console.log(`    payment operations still pending or unknown: ${uncertain} (they stay blocked; the app retries them with their own keys)`);
  console.log(`    POS outbox entries not yet synced: ${posBacklog}`);
  console.log(`    latest write in this copy: ${iso(latest)}`);
  const issues = [
    [balance !== 0, `ledger does not balance (${balance}¢)`],
    [unbalanced > 0, `${unbalanced} ledger operation(s) do not balance on their own`],
    [strayPostings > 0, `${strayPostings} ledger operation(s) without a succeeded capture or refund`],
    [clearing !== capturedTotal - refundedTotal, `provider clearing ${clearing}¢ != captured ${capturedTotal}¢ - refunded ${refundedTotal}¢`],
    [capturesWithoutLedger > 0, `${capturesWithoutLedger} captured order(s) without ledger entries`],
    [servedUnpaid > 0, `${servedUnpaid} round(s) released to the bar without a confirmed capture`],
  ];
  for (const [bad, text] of issues) if (bad) problem(text);
}

async function app(url) {
  const call = async (path, token, body) => {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(token ? { 'X-Rounds-Session': token } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const health = await call('/api/health');
  console.log(`  /api/health ${health.status} ${JSON.stringify(health.body.data)}`);
  if (health.body.data?.mode !== 'simulation' || health.body.data?.productionEnabled !== false) {
    console.log('  PROBLEM: the drill app is not in simulation mode');
    return 1;
  }
  const manager = (await call('/api/session', null, { role: 'manager' })).body.data.token;
  const dashboard = (await call('/api/dashboard', manager)).body.data;
  console.log(`  dashboard metrics ${JSON.stringify(dashboard.metrics)}`);
  const findings = dashboard.reconciliation.reduce((acc, finding) => ({ ...acc, [`${finding.severity}:${finding.code}`]: (acc[`${finding.severity}:${finding.code}`] ?? 0) + 1 }), {});
  console.log(`  reconciliation findings ${JSON.stringify(findings)}`);
  console.log('  (the app compares with the local payment and POS simulators; payments made through Square show here as simulator findings)');
  return 0;
}

if (command === 'copy') await copy(args[0], args[1], args.slice(2));
else if (command === 'check') process.exitCode = check(args[0], args.slice(1)) ? 1 : 0;
else if (command === 'app') process.exitCode = await app(args[0]);
else { console.error('usage: restore-drill.mjs copy SRC DST NAME... | check DIR NAME... | app URL'); process.exitCode = 2; }
