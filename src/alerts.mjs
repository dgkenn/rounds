import { createHash } from 'node:crypto';
import { venues } from './domain.mjs';

// Monitoring (docs/OPERATIONS_RUNBOOK.md, "Monitoring and alerts"). Two things are built from one list of checks:
//  - status(): what GET /api/ops/status returns to an uptime monitor (names, states, counts and ages only);
//  - run(): the alert loop. A condition alerts once when it opens, again when something new joins it (a new stuck payment,
//    a dispute that changed), every six hours while it stays open, and once when it clears. Its state lives in the
//    database (ops_alerts), so a restart neither re-sends open alerts nor forgets them.
// Alert text may carry venue names, order numbers, amounts and dates. Never guest names or ids, card data or secrets.

const minute = 60_000;
export const reminderEvery = 6 * 3600_000;
export const retryEvery = 15 * minute;
export const stallAfter = 5 * minute;
export const unknownAfter = 10 * minute;
export const pendingAfter = 30 * minute;
const rank = { ok: 0, warn: 1, fail: 2 };
const coreNames = ['worker', 'payments_unknown', 'payments_pending', 'tab_operations', 'capture_failures', 'pos_outbox', 'closeouts', 'disputes', 'reconciliation'];
const titles = {
  worker: 'Background worker stalled', payments_unknown: 'Payment outcome unknown', payments_pending: 'Payment request not sent',
  tab_operations: 'Tab hold stuck', capture_failures: 'Capture failed', pos_outbox: 'POS sync failing', closeouts: 'Close-out needs attention',
  disputes: 'Chargeback', reconciliation: 'Reconciliation error',
};

const dollars = (cents) => (Number.isSafeInteger(cents) ? `$${(cents / 100).toFixed(2)}` : 'an unknown amount');
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ageMinutes = (now, since) => Math.max(0, Math.floor((now - since) / minute));
const venueName = (id) => (id && Object.hasOwn(venues, id) ? venues[id] : id ?? 'an unknown venue');
const order = (number) => (Number.isSafeInteger(number) ? `order ${number}` : 'an order Rounds does not know');
const hash = (value) => createHash('sha256').update(String(value)).digest('base64url').slice(0, 16);
const listed = (items, describe, limit = 5) => items.slice(0, limit).map(describe).join('; ') + (items.length > limit ? `; and ${items.length - limit} more` : '');
const oldest = (now, items) => (items.length ? Math.max(...items.map((item) => ageMinutes(now, item.since))) : undefined);

// The built-in checks, one per name and venue (the worker is server-wide). state 'ok' never alerts.
export function coreChecks(snapshot, { now, worker }) {
  const checks = [];
  const add = (check) => checks.push(check);
  const tick = worker?.();
  if (tick) {
    const since = tick.lastTickAt ?? tick.startedAt ?? now;
    const age = ageMinutes(now, since);
    add({ key: 'worker', name: 'worker', state: now - since > stallAfter ? 'fail' : 'ok', count: tick.lastTickAt ? 1 : 0, oldestMinutes: age,
      text: `The background worker has not finished a pass for ${age} minutes. Payments are not being re-checked, tabs are not closing on time and alerts may be late. Restart the service and check its log.` });
  }
  for (const venueId of snapshot.venues) {
    const at = venueName(venueId);
    const mine = (items) => items.filter((item) => item.venueId === venueId);

    const unknown = mine(snapshot.payments).filter((op) => op.state === 'unknown');
    const stuckUnknown = unknown.filter((op) => now - op.since >= unknownAfter);
    add({ key: `payments_unknown:${venueId}`, name: 'payments_unknown', venueId, state: stuckUnknown.length ? 'fail' : 'ok', count: unknown.length,
      oldestMinutes: oldest(now, unknown), members: stuckUnknown.map((op) => op.ref),
      text: `${at}: ${count(stuckUnknown.length, 'payment')} with an unknown outcome for over 10 minutes (oldest ${oldest(now, stuckUnknown)} min): ${listed(stuckUnknown, (op) => `${op.kind} of ${dollars(op.amount)} on ${order(op.orderNumber)}`)}. Do not serve, charge again or refund to force it; Rounds keeps checking with the same request. Check the payment in the provider's dashboard.` });

    const pending = mine(snapshot.payments).filter((op) => op.state === 'pending');
    const stuckPending = pending.filter((op) => now - op.since >= pendingAfter);
    add({ key: `payments_pending:${venueId}`, name: 'payments_pending', venueId, state: stuckPending.length ? 'fail' : 'ok', count: pending.length,
      oldestMinutes: oldest(now, pending), members: stuckPending.map((op) => op.ref),
      text: `${at}: ${count(stuckPending.length, 'payment request')} pending for over 30 minutes (oldest ${oldest(now, stuckPending)} min): ${listed(stuckPending, (op) => `${op.kind} of ${dollars(op.amount)} on ${order(op.orderNumber)}`)}. The worker may be failing to reach the provider; check the log and the provider's status page.` });

    const tabOps = mine(snapshot.tabOperations);
    const stuckTabs = tabOps.filter((op) => now - op.since >= (op.state === 'unknown' ? unknownAfter : pendingAfter));
    add({ key: `tab_operations:${venueId}`, name: 'tab_operations', venueId, state: stuckTabs.length ? 'fail' : 'ok', count: tabOps.length,
      oldestMinutes: oldest(now, tabOps), members: stuckTabs.map((op) => op.ref),
      text: `${at}: ${count(stuckTabs.length, 'tab hold operation')} stuck (oldest ${oldest(now, stuckTabs)} min): ${listed(stuckTabs, (op) => `${op.kind === 'void' ? 'release' : 'hold'} of ${dollars(op.amount)}, ${op.state}`)}. No drink goes on those tabs until it clears. Check the hold in the provider's dashboard.` });

    const failures = mine(snapshot.captureFailures);
    add({ key: `capture_failures:${venueId}`, name: 'capture_failures', venueId, state: failures.length ? 'warn' : 'ok', count: failures.length,
      oldestMinutes: oldest(now, failures), members: failures.map((op) => op.ref),
      text: `${at}: ${count(failures.length, 'capture')} failed in the last 24 hours: ${listed(failures, (op) => `${order(op.orderNumber)} (${dollars(op.amount)}${op.tab ? ', bar tab: drinks already served' : ''})`)}. Nothing was charged for these. A round was not made; a bar tab's drinks were, so follow up on it with the provider.` });

    const pos = mine(snapshot.pos);
    const blocked = pos.filter((row) => row.blocked);
    const slow = pos.filter((row) => !row.blocked && now - row.since >= pendingAfter);
    const posTrouble = [...blocked, ...slow];
    add({ key: `pos_outbox:${venueId}`, name: 'pos_outbox', venueId, state: posTrouble.length ? 'warn' : 'ok', count: pos.length,
      oldestMinutes: oldest(now, pos), members: posTrouble.map((row) => row.ref),
      text: `${at}: POS sync failing for ${count(posTrouble.length, 'order')} (${blocked.length} blocked, ${slow.length} retrying over 30 min): ${listed(posTrouble, (row) => `${order(row.orderNumber)} ${row.type}`)}. The guests have paid; do not ring them into the POS by hand until Rounds shows whether the POS has them.` });

    const closeouts = mine(snapshot.closeouts);
    add({ key: `closeouts:${venueId}`, name: 'closeouts', venueId, state: closeouts.length ? 'warn' : 'ok', count: closeouts.length,
      oldestMinutes: oldest(now, closeouts), members: closeouts.map((row) => `${row.ref}:${row.state}:${row.failed}`),
      text: `${at}: ${count(closeouts.length, 'close-out')} need attention: ${listed(closeouts, (row) => `${row.businessDate} ${row.failed ? 'could not be checked against Toast' : 'does not match Toast'}`)}. Open Manager, Close out, and fix it in Toast or waive it with a reason.` });

    const disputes = mine(snapshot.disputes);
    add({ key: `disputes:${venueId}`, name: 'disputes', venueId, state: disputes.length ? 'warn' : 'ok', count: disputes.length,
      oldestMinutes: oldest(now, disputes), members: disputes.map((row) => `${row.ref}:${row.state}`),
      text: `${at}: ${count(disputes.length, 'chargeback')} (dispute) open or changed this week: ${listed(disputes, describeDispute)}. Respond in Square's Disputes page before the deadline.`,
      // For the operator's webhook only, never a manager's phone: Rounds' fee is not shown to bars (review finding 7).
      ...(lostFees(disputes) && { operatorNote: lostFees(disputes) }) });

    const reconciliation = snapshot.reconciliation.find((row) => row.venueId === venueId) ?? { failed: false, errors: [] };
    // Lost chargebacks and failing POS rows are reported by their own checks above.
    const errors = reconciliation.errors.filter((finding) => !['dispute_lost', 'pos_unsynced'].includes(finding.code));
    const codes = [...new Set(errors.map((finding) => finding.code))];
    add({ key: `reconciliation:${venueId}`, name: 'reconciliation', venueId, state: reconciliation.failed || errors.length ? 'fail' : 'ok',
      count: errors.length, members: reconciliation.failed ? ['failed'] : errors.map((finding) => finding.ref),
      text: reconciliation.failed ? `${at}: the reconciliation report could not run. Check the log; open Manager and run reconciliation.`
        : `${at}: reconciliation found ${count(errors.length, 'error')}: ${listed(codes, (code) => {
          const numbers = errors.filter((finding) => finding.code === code && finding.orderNumber !== null).map((finding) => finding.orderNumber);
          return `${code} x${errors.filter((finding) => finding.code === code).length}${numbers.length ? ` (${numbers.slice(0, 5).map((n) => `order ${n}`).join(', ')})` : ''}`;
        })}. Open Manager, run reconciliation and follow docs/RECONCILIATION.md. Do not edit the database.` });
  }
  // Chargebacks Rounds could not match to a venue's payment: reported once, server-wide, with no push.
  const strays = snapshot.disputes.filter((row) => !row.venueId);
  if (strays.length) {
    add({ key: 'disputes:unmatched', name: 'disputes', state: 'warn', count: strays.length, oldestMinutes: oldest(now, strays),
      members: strays.map((row) => `${row.ref}:${row.state}`),
      text: `${count(strays.length, 'chargeback')} for a payment Rounds could not match: ${listed(strays, describeDispute)}. Look it up in Square's Disputes page.` });
  }
  return checks;
}

// Lost chargebacks on payments Rounds took its fee from: Square left the fee with Rounds, so the owner pays it back to the bar.
function lostFees(rows) {
  const lost = rows.filter((row) => ['LOST', 'ACCEPTED'].includes(row.state) && row.roundsFee > 0);
  if (!lost.length) return null;
  return `Owner: Square kept Rounds' fee on ${listed(lost, (row) => `${dollars(row.roundsFee)} on ${order(row.orderNumber)}`)}. Pay it back to the bar (OPERATIONS_RUNBOOK.md, Lost chargebacks).`;
}

function describeDispute(row) {
  const lost = ['LOST', 'ACCEPTED'].includes(row.state);
  return `${dollars(row.amount)} on ${order(row.orderNumber)}, ${lost ? `${row.state.toLowerCase()}: the bank took the money back` : row.state === 'WON' ? 'won' : `${String(row.state).toLowerCase().replace(/_/g, ' ')}${row.dueAt ? `, respond by ${String(row.dueAt).slice(0, 10)}` : ''}`}`;
}

// An extra check is a function ({ now, service }) returning [{ key, name, state, count, venueId?, text, oldestMinutes?, members? }],
// sync or async. One that throws or returns something malformed becomes a failing check instead of breaking the loop.
async function runExtra(check, index, context) {
  const broken = (why) => [{ key: `extra:${check.checkName ?? index}`, name: check.checkName ?? 'extra_check', state: 'fail', count: 1,
    text: `A monitoring check (${check.checkName ?? `extra check ${index + 1}`}) could not run: ${why}.` }];
  try {
    const results = await check(context);
    if (!Array.isArray(results)) return broken('it returned no list');
    return results.map((result) => (result && typeof result.key === 'string' && typeof result.name === 'string' && Object.hasOwn(rank, result.state)
      && typeof result.text === 'string'
      ? { ...result, count: Number.isSafeInteger(result.count) ? result.count : 0 }
      : broken('it returned a malformed result')[0]));
  } catch {
    return broken('it threw an error');
  }
}

export function createAlerts({ service, webhookUrl = null, fetchImpl = fetch, clock = Date.now, worker = null, isManager = () => true,
  extraChecks = [], interval = minute, timeoutMs = 5000, log = (line) => console.warn(line) }) {
  if (webhookUrl !== null) {
    let url;
    try { url = new URL(webhookUrl); } catch { url = null; }
    if (url?.protocol !== 'https:' || url.username || url.password) throw new Error('ROUNDS_ALERT_WEBHOOK_URL must be an https:// address.');
  }
  let lastRun = -Infinity;
  let running = null;

  async function checks(now = clock()) {
    const core = coreChecks(service.opsSnapshot({ now }), { now, worker });
    const extra = (await Promise.all(extraChecks.map((check, index) => runExtra(check, index, { now, service })))).flat();
    return [...core, ...extra];
  }

  // For the uptime monitor: one row per check name, the worst state across venues. No text, members or venue ids.
  async function status() {
    const now = clock();
    const byName = new Map(coreNames.map((name) => [name, { name, state: 'ok', count: 0 }]));
    for (const check of await checks(now)) {
      const row = byName.get(check.name) ?? { name: check.name, state: 'ok', count: 0 };
      if (rank[check.state] > rank[row.state]) row.state = check.state;
      row.count += check.count;
      if (check.oldestMinutes !== undefined) row.oldestMinutes = Math.max(row.oldestMinutes ?? 0, check.oldestMinutes);
      byName.set(check.name, row);
    }
    const rows = [...byName.values()];
    return { ok: !rows.some((row) => row.state === 'fail'), checkedAt: new Date(now).toISOString(), checks: rows };
  }

  async function postWebhook(text) {
    if (!webhookUrl) return true;
    try {
      const response = await fetchImpl(webhookUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }) });
      if (!response.ok) log(`Alert webhook answered ${response.status}; will retry in 15 minutes.`);
      return Boolean(response.ok);
    } catch (error) {
      log(`Alert webhook could not be reached (${error?.name ?? 'error'}); will retry in 15 minutes.`);
      return false;
    }
  }

  async function evaluate(now) {
    const current = await checks(now);
    const active = new Map(current.filter((check) => check.state !== 'ok').map((check) => [check.key, check]));
    const stored = new Map(service.alertStates().map((row) => [row.key, row]));
    const changes = [];
    for (const check of active.values()) {
      const before = stored.get(check.key);
      const members = [...new Set((check.members ?? []).map(hash))].slice(0, 500);
      if (!before || before.state === 'resolved') changes.push({ kind: 'open', check, members, openedAt: now });
      else if (members.some((member) => !before.members.includes(member))) changes.push({ kind: 'update', check, members, openedAt: before.opened_at });
      else if (before.next_at !== null && now >= before.next_at) changes.push({ kind: 'reminder', check, members, openedAt: before.opened_at });
      else if (members.length !== before.members.length) {
        service.saveAlertState({ key: check.key, name: check.name, venueId: check.venueId ?? null, state: 'open', openedAt: before.opened_at,
          nextAt: before.next_at, members, now });
      }
    }
    for (const before of stored.values()) {
      if (before.state === 'open' && !active.has(before.key)) changes.push({ kind: 'resolved', before });
    }
    if (!changes.length) return [];

    const line = (change) => {
      if (change.kind === 'resolved') {
        const { before } = change;
        return `RESOLVED: ${titles[before.name] ?? before.name}${before.venue_id ? ` at ${venueName(before.venue_id)}` : ''} (open ${ageMinutes(now, before.opened_at)} min).`;
      }
      const { check } = change;
      const label = change.kind === 'open' ? 'ALERT' : change.kind === 'update' ? 'UPDATED' : `STILL OPEN after ${Math.round((now - change.openedAt) / 3600_000)} h`;
      return `${label} [${check.state.toUpperCase()}] ${titles[check.name] ?? check.name}. ${check.text}`;
    };
    const lines = changes.map(line);
    const operatorLines = changes.map((change, index) => (change.kind !== 'resolved' && change.check.operatorNote ? `${lines[index]} ${change.check.operatorNote}` : lines[index]));
    let text = `Rounds monitoring:\n${operatorLines.join('\n')}`;
    if (text.length > 1900) text = `${text.slice(0, 1860)}\n…more in the manager dashboard.`;
    for (const change of changes) log(`Rounds alert ${change.kind}: ${change.kind === 'resolved' ? change.before.key : change.check.key}`);

    // The venue's managers' phones, best effort, while the webhook is posted.
    const byVenue = new Map();
    changes.forEach((change, index) => {
      const venueId = change.kind === 'resolved' ? change.before.venue_id : change.check.venueId;
      if (venueId) byVenue.set(venueId, [...(byVenue.get(venueId) ?? []), lines[index]]);
    });
    const pushes = [...byVenue].map(([venueId, venueLines]) => service.notifyManagers?.(venueId, { title: 'Rounds alert', tag: 'rounds-alert',
      body: venueLines.join('\n').slice(0, 400), url: `/?venue=${encodeURIComponent(venueId)}` }, isManager));
    const [delivered] = await Promise.all([postWebhook(text), Promise.allSettled(pushes)]);

    for (const change of changes) {
      if (change.kind === 'resolved') {
        const { before } = change;
        service.saveAlertState({ key: before.key, name: before.name, venueId: before.venue_id, state: 'resolved', openedAt: before.opened_at,
          resolvedAt: now, members: [], now });
      } else {
        const { check } = change;
        service.saveAlertState({ key: check.key, name: check.name, venueId: check.venueId ?? null, state: 'open', openedAt: change.openedAt,
          nextAt: now + (delivered ? reminderEvery : retryEvery), members: change.members, now });
      }
    }
    return changes.map((change) => ({ kind: change.kind, key: change.kind === 'resolved' ? change.before.key : change.check.key }));
  }

  // At most once per interval; a run already in progress is joined, never doubled.
  function run({ force = false } = {}) {
    if (running) return running;
    const now = clock();
    if (!force && now - lastRun < interval) return Promise.resolve([]);
    lastRun = now;
    running = evaluate(now).finally(() => { running = null; });
    return running;
  }

  return { checks, status, run, idle: () => running ?? Promise.resolve([]) };
}
