// Money and concurrency checks after a run, read straight from the databases the server wrote (opened read-only once the
// server has stopped) and from the manager's own reconciliation.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { summarise } from './metrics.mjs';

const capturedStates = new Set(['capture_confirmed', 'partially_refunded', 'fully_refunded', 'refund_requested', 'refund_outcome_unknown']);

export function checkInvariants(dataDir, { dashboard, served }) {
  const app = new DatabaseSync(join(dataDir, 'rounds.sqlite'), { readOnly: true });
  const provider = new DatabaseSync(join(dataDir, 'provider.sqlite'), { readOnly: true });
  try {
    const orders = app.prepare('SELECT * FROM orders').all();
    const operations = app.prepare('SELECT * FROM payment_operations').all();
    const tabs = app.prepare('SELECT * FROM tabs').all();
    const effects = provider.prepare('SELECT * FROM effects').all().map((row) => ({ ...row, result: JSON.parse(row.result) }));
    const payments = provider.prepare('SELECT * FROM payments').all();
    const checks = [];
    const check = (name, pass, detail) => checks.push({ name, pass: Boolean(pass), detail });

    // 1. The manager's reconciliation (Rounds vs the provider and POS simulators) has no errors.
    const findings = dashboard?.reconciliation ?? [];
    const errors = findings.filter((finding) => finding.severity === 'error');
    check('Dashboard reconciliation has zero errors', errors.length === 0,
      `${errors.length} errors, ${findings.length - errors.length} warnings${errors.length ? `: ${[...new Set(errors.map((e) => e.code))].join(', ')}` : ''}`);
    check('No payment left pending or unknown, no POS entry unsynced', dashboard?.metrics.uncertainPayments === 0 && dashboard?.metrics.pendingPos === 0,
      `uncertainPayments=${dashboard?.metrics.uncertainPayments}, pendingPos=${dashboard?.metrics.pendingPos}`);

    // 2. Every captured order has exactly one capture effect at the provider, and nothing else was captured.
    const captureEffects = new Map();
    for (const effect of effects.filter((e) => e.kind === 'capture')) {
      const list = captureEffects.get(effect.order_id) ?? [];
      list.push(effect);
      captureEffects.set(effect.order_id, list);
    }
    const captured = orders.filter((order) => capturedStates.has(order.payment_state));
    const notExactlyOne = captured.filter((order) => (captureEffects.get(order.id) ?? []).filter((e) => e.result.state === 'confirmed').length !== 1
      || (captureEffects.get(order.id) ?? []).length !== 1);
    check('Every captured order has exactly one capture effect in the simulator', notExactlyOne.length === 0,
      `${captured.length} captured orders, ${notExactlyOne.length} without exactly one capture effect`);
    const capturedIds = new Set(captured.map((order) => order.id));
    const strayCaptures = [...captureEffects].filter(([orderId, list]) => !capturedIds.has(orderId) && list.some((e) => e.result.state === 'confirmed'));
    check('No confirmed capture effect for an order that is not captured', strayCaptures.length === 0, `${strayCaptures.length} stray capture effects`);
    const duplicateKeys = effects.length - new Set(effects.map((e) => e.key)).size;
    check('Each provider effect key is used once (retries reused their keys)', duplicateKeys === 0, `${effects.length} effects, ${duplicateKeys} duplicate keys`);

    // 3. Ledger totals equal captured totals minus refunds, in Rounds and at the provider.
    const ledger = app.prepare('SELECT account, SUM(amount) AS amount FROM ledger GROUP BY account').all();
    const clearing = ledger.find((row) => row.account === 'provider_clearing')?.amount ?? 0;
    const ledgerBalance = ledger.reduce((sum, row) => sum + row.amount, 0);
    const capturedTotal = captured.reduce((sum, order) => sum + JSON.parse(order.money).total, 0);
    const refundedTotal = orders.reduce((sum, order) => sum + order.refunded, 0);
    const succeededRefunds = operations.filter((op) => op.kind === 'refund' && op.state === 'succeeded').reduce((sum, op) => sum + JSON.parse(op.params).amount, 0);
    const providerNet = payments.filter((p) => p.state === 'captured').reduce((sum, p) => sum + p.captured - p.refunded, 0);
    check('Ledger provider clearing = captured totals − refunds', clearing === capturedTotal - refundedTotal && refundedTotal === succeededRefunds,
      `clearing ${clearing}¢; captured ${capturedTotal}¢ − refunded ${refundedTotal}¢ = ${capturedTotal - refundedTotal}¢; refund operations ${succeededRefunds}¢`);
    check('Provider simulator net (captured − refunded) equals the ledger', providerNet === clearing, `provider net ${providerNet}¢, ledger ${clearing}¢`);
    check('Ledger journal balances to zero', ledgerBalance === 0, `balance ${ledgerBalance}¢ across ${ledger.length} accounts`);

    // 4. No order is served without a confirmed capture. Tabs hand drinks over first by design, but must end captured.
    const servedUnpaid = orders.filter((order) => order.fulfillment === 'served' && !capturedStates.has(order.payment_state));
    check('No round is both served and uncaptured', servedUnpaid.filter((order) => !order.tab_id).length === 0,
      `${servedUnpaid.filter((order) => !order.tab_id).length} rounds`);
    check('Every closed tab ended captured (the tab exception closes with a capture)', servedUnpaid.filter((order) => order.tab_id).length === 0,
      `${servedUnpaid.filter((order) => order.tab_id).length} tab orders served and uncaptured`);
    const harnessServed = [...served.keys()].filter((id) => !capturedIds.has(id));
    check('Every round a bartender handed over is captured in the database', harnessServed.length === 0, `${served.size} handed over, ${harnessServed.length} not captured`);
    // Each tab captured no more than its confirmed hold.
    const paymentById = new Map(payments.map((p) => [p.id, p]));
    const overHold = tabs.filter((tab) => tab.order_id).map((tab) => orders.find((order) => order.id === tab.order_id))
      .filter((order) => { const p = paymentById.get(order.provider_id); return !p || (p.captured ?? 0) > p.amount || (p.captured ?? 0) !== JSON.parse(order.money).total; });
    check('Every closed tab captured its total, within its hold', overHold.length === 0, `${tabs.filter((t) => t.order_id).length} captured tabs, ${overHold.length} outside their hold`);

    // 5. No pickup word was held by two live orders or tabs, at the end or at any moment of the night.
    const live = orders.filter((order) => order.closed_at === null);
    const liveWords = [...live.map((o) => o.word), ...tabs.filter((t) => ['opening', 'open'].includes(t.state)).map((t) => t.word)];
    check('No pickup word is held by two live orders now', liveWords.length === new Set(liveWords).size, `${liveWords.length} live words`);
    const intervals = new Map();
    const holdWord = (word, from, to, what) => { if (to !== null && to <= from) return; const list = intervals.get(word) ?? []; list.push([from, to ?? Infinity, what]); intervals.set(word, list); };
    for (const order of orders) if (!order.tab_id) holdWord(order.word, order.created_at, order.closed_at, `order ${order.number}`);
    for (const tab of tabs) holdWord(tab.word, tab.created_at, tab.closed_at, `tab ${tab.number}`);
    let overlaps = 0;
    for (const list of intervals.values()) {
      list.sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < list.length; i += 1) if (list[i][0] < Math.max(...list.slice(0, i).map((x) => x[1]))) overlaps += 1;
    }
    check('No pickup word was ever held by two live orders or tabs at once', overlaps === 0,
      `${orders.length + tabs.length} holders over ${intervals.size} words, ${overlaps} overlaps`);

    // Lags, from the event journal and the outbox.
    const events = app.prepare(`SELECT order_id, type, created_at FROM events WHERE order_id IS NOT NULL AND type IN
      ('capture_requested','capture_confirmed','authorization_requested','authorization_confirmed')`).all();
    const at = new Map();
    for (const event of events) { const key = `${event.order_id}:${event.type}`; if (!at.has(key)) at.set(key, event.created_at); }
    const captureOps = new Map(operations.filter((op) => op.kind === 'capture').map((op) => [op.order_id, op]));
    const lag = (from, to, filter = () => true) => orders.filter(filter).map((o) => [at.get(`${o.id}:${from}`), at.get(`${o.id}:${to}`)])
      .filter(([a, b]) => a !== undefined && b !== undefined).map(([a, b]) => b - a);
    const outbox = app.prepare(`SELECT created_at, last_attempt_at, attempts FROM outbox WHERE state = 'synced'`).all();
    const lags = {
      captureFirstAttempt: summarise(lag('capture_requested', 'capture_confirmed', (o) => captureOps.get(o.id)?.attempts === 1)),
      captureRetried: summarise(lag('capture_requested', 'capture_confirmed', (o) => (captureOps.get(o.id)?.attempts ?? 0) > 1)),
      authorization: summarise(lag('authorization_requested', 'authorization_confirmed')),
      posSync: summarise(outbox.map((row) => row.last_attempt_at - row.created_at)),
      posSyncRetried: summarise(outbox.filter((row) => row.attempts > 1).map((row) => row.last_attempt_at - row.created_at)),
    };

    const byState = (rows, field) => rows.reduce((acc, row) => ({ ...acc, [row[field]]: (acc[row[field]] ?? 0) + 1 }), {});
    const counts = { orders: orders.length, tabs: tabs.length, effects: effects.length, ledgerAccounts: ledger.length,
      paymentStates: byState(orders, 'payment_state'), fulfillment: byState(orders, 'fulfillment'), tabStates: byState(tabs, 'state'),
      events: app.prepare('SELECT COUNT(*) AS n FROM events').get().n, capturedTotal, refundedTotal };
    return { checks, lags, counts, reconciliation: { errors: errors.length, warnings: findings.length - errors.length,
      codes: [...new Set(findings.map((f) => `${f.severity}:${f.code}`))] } };
  } finally { app.close(); provider.close(); }
}
