// Money items left over from the independent review (docs/ASTRA_REVIEW.md, "Minor (deferred)") and the untested refund
// decline on a held round (docs/PROJECT_STATUS.md). Closed before real money, 2026-12-12.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { RoundsService } from '../src/domain.mjs';
import { ToastClient } from '../src/bridge/toast/client.mjs';
import { createToastAdapter } from '../src/bridge/toast/adapter.mjs';
import { mapMenu } from '../src/bridge/toast/mapping.mjs';
import { SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from '../src/bridge/toast/simulator.mjs';

const code = (expected) => (error) => error.code === expected;
const at = (iso) => Date.parse(iso);
const actors = (venueId) => ({
  customer: { venueId, id: `guest-${venueId}`, role: 'customer' },
  bartender: { venueId, id: 'bartender-a', role: 'bartender' },
  manager: { venueId, id: `manager-${venueId}`, role: 'manager' },
});
const oconnors = actors('oconnors');
const fitz = actors('fitzpatricks');

// Toast reads go through a stand-in fetch, so a test can make Toast rate-limit and count what was read.
function setup(t, { withToast = false, toastVenue = null } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-leftovers-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const toastSim = withToast ? new ToastSimulator(join(folder, 'toast.sqlite')) : null;
  const network = { rateLimit: null, orderReads: 0 };
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/orders/v2/ordersBulk')) {
      network.orderReads += 1;
      if (network.rateLimit !== null) {
        return new Response('{}', { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': String(network.rateLimit) } });
      }
    }
    return toastSim.fetch(url, init);
  };
  const real = withToast ? createToastAdapter(new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl })) : null;
  // A menu filter, so a test can take an item off the Toast menu.
  const hidden = new Set();
  const toast = real && { ...real, fetchMenu: async () => (await real.fetchMenu()).filter((item) => !hidden.has(item.externalId)) };
  const service = new RoundsService({ ...paths, ...(toast && { toast }), ...(toastVenue && { toastVenue }) });
  t.after(() => { service.close(); toastSim?.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service, toastSim, network, hidden, paths };
}

const order = (items = [{ itemId: 'm0', quantity: 1 }]) => ({ items, tipBps: 2000, customerName: 'Jamie Test', idempotencyKey: randomUUID() });

async function toastVenue(service, { manager }, names = ['THE Espresso Marini', 'Negroni']) {
  const { id } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  const items = names.map((name) => service.menuSource(manager).items.find((entry) => entry.name === name).itemId);
  for (const itemId of items) service.setItemEnabled(manager, { itemId, enabled: true });
  service.updateConfig(manager, { posRoute: 'toast_closeout', taxBps: 700, capacitySeconds: 3600 });
  return items;
}

async function sell(service, { customer, bartender }, itemIds) {
  const placed = await service.checkout(customer, order(itemIds.map((itemId) => ({ itemId, quantity: 1 }))));
  return service.claim(bartender, placed.id, { version: placed.version, eligible: true });
}

function enter(toastSim, service, venueId, { sheet }) {
  toastSim.enterCheck({ businessDate: sheet.businessDate, roundsPaymentGuid: service.config(venueId).roundsPaymentGuid, taxBps: sheet.taxBps,
    tip: sheet.tips, replace: false, lines: sheet.lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity,
      unitPrice: line.unitPrice, taxBps: line.taxBps })) });
}

const refundEffects = (service, venueId) => service.simulator.effects(venueId).filter((effect) => effect.kind === 'refund');
const ledgerRefunds = (service, venueId) => service.dashboard(actors(venueId).manager).metrics.refunded;

// (i) The simulator can now decline a refund (a provider "no"), the way it already loses responses and goes unavailable.
test('(i) a declined refund on a held round leaves it held, charged and visible; its key replays the decline and moves no money', async (t) => {
  const { service } = setup(t);
  const { customer, bartender, manager } = oconnors;
  const placed = await service.checkout(customer, order([{ itemId: 'm0', quantity: 2 }]));
  let current = await service.claim(bartender, placed.id, { version: placed.version, eligible: true });
  current = service.reportIssue(bartender, placed.id, { version: current.version, reason: 'unable_to_serve' });
  assert.equal(current.fulfillment, 'held');

  service.simulator.armFault('refund', 'decline');
  const request = { version: current.version, amount: current.money.total, idempotencyKey: randomUUID() };
  await assert.rejects(service.refund(manager, placed.id, request), code('refund_declined'));
  const after = service.getOrder(manager, placed.id);
  assert.equal(after.payment.state, 'capture_confirmed', 'the capture stands');
  assert.equal(after.payment.refunded, 0);
  assert.equal(after.fulfillment, 'held', 'still held for its service issue');
  assert.equal(after.issue.reason, 'unable_to_serve');
  assert.equal(after.closedAt, null, 'the round stays open for the manager');
  assert.throws(() => service.prepare(bartender, placed.id, { version: after.version, itemId: after.items[0].id, prepared: true }), code('production_blocked'));
  // Visible: the decline is on the round's history and on the refund list, with its reason.
  assert.ok(service.orderEvents(manager, placed.id).some((event) => event.type === 'refund_declined' && event.detail.reason === 'simulated_refund_decline'));
  const [op] = service.refundsFor(manager, placed.id);
  assert.equal(op.state, 'failed');
  // No money moved anywhere: provider, ledger, totals.
  assert.equal(service.simulator.payments('oconnors')[0].refunded, 0);
  assert.equal(ledgerRefunds(service, 'oconnors'), 0);

  // The same key replays the same answer without a second provider call; changed parameters under it are refused.
  await assert.rejects(service.refund(manager, placed.id, request), code('refund_declined'));
  await assert.rejects(service.refund(manager, placed.id, { ...request, amount: 100 }), code('idempotency_conflict'));
  assert.equal(refundEffects(service, 'oconnors').length, 1);

  // A new refund (a new key) can still be made, and then the money moves exactly once.
  const refunded = await service.refund(manager, placed.id, { ...request, version: after.version, idempotencyKey: randomUUID() });
  assert.equal(refunded.payment.state, 'fully_refunded');
  assert.equal(refunded.payment.refunded, current.money.total);
  assert.equal(service.simulator.payments('oconnors')[0].refunded, current.money.total);
  assert.equal(refundEffects(service, 'oconnors').length, 2);
  const report = await service.reconcile(manager);
  assert.equal(report.metrics.ledgerBalance, 0);
  assert.equal(report.reconciliation.some((entry) => entry.severity === 'error'), false);
});

test('(i) a refund lost to an outage stays blocked; its retry reuses the original key and parameters and then reports the decline', async (t) => {
  const { service, paths } = setup(t);
  const { customer, bartender, manager } = oconnors;
  const placed = await service.checkout(customer, order());
  const captured = await service.claim(bartender, placed.id, { version: placed.version, eligible: true });
  assert.equal(captured.fulfillment, 'preparing');

  service.simulator.armFault('refund', 'unavailable');
  const request = { version: captured.version, amount: 500, idempotencyKey: randomUUID() };
  const pending = await service.refund(manager, placed.id, request);
  assert.equal(pending.payment.state, 'refund_outcome_unknown', 'unknown, not failed');
  assert.equal(pending.fulfillment, 'held', 'nothing is made while the refund is unresolved');
  assert.throws(() => service.prepare(bartender, placed.id, { version: pending.version, itemId: pending.items[0].id, prepared: true }), code('production_blocked'));
  await assert.rejects(service.refund(manager, placed.id, { ...request, version: pending.version, idempotencyKey: randomUUID() }), code('refund_pending'));
  const [reserved] = service.refundsFor(manager, placed.id);
  const journal = new DatabaseSync(paths.dbPath, { readOnly: true });
  const stored = JSON.parse(journal.prepare('SELECT params FROM payment_operations WHERE key = ?').get(reserved.key).params);
  journal.close();

  service.simulator.armFault('refund', 'decline');
  await assert.rejects(service.refund(manager, placed.id, request), code('refund_declined'));
  const [effect] = refundEffects(service, 'oconnors');
  assert.equal(effect.key, reserved.key, 'the retry used the original operation key');
  assert.deepEqual(effect.params, stored, 'and its original parameters');
  assert.equal(effect.params.amount, 500);
  assert.equal(effect.result.state, 'declined');

  const after = service.getOrder(manager, placed.id);
  assert.equal(after.payment.state, 'capture_confirmed');
  assert.equal(after.payment.refunded, 0);
  assert.equal(after.fulfillment, 'preparing', 'the round can be made again');
  assert.equal(ledgerRefunds(service, 'oconnors'), 0);
  assert.equal(service.simulator.payments('oconnors')[0].refunded, 0);
  // The worker never resends a declined refund.
  await service.tick({ force: true });
  assert.equal(refundEffects(service, 'oconnors').length, 1);
});

test('(i) only a refund can be armed to decline', (t) => {
  const { service } = setup(t);
  assert.throws(() => service.simulator.armFault('capture', 'decline'), RangeError);
  assert.throws(() => service.simulator.armFault('pos_sale', 'decline'), RangeError);
});

// (g) One Toast connection serves every bar in the process, so one Toast check must never settle two bars' nights.
test('(g) with one Toast connection, a check matched by one bar’s night is never matched again by another bar', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t, { withToast: true });
  const [espressoA] = await toastVenue(service, oconnors);
  const [espressoB] = await toastVenue(service, fitz);
  await sell(service, oconnors, [espressoA]);
  await sell(service, fitz, [espressoB]);
  const a = service.issueCloseout(oconnors.manager, '2026-12-08');
  const b = service.issueCloseout(fitz.manager, '2026-12-08');
  assert.deepEqual(b.sheet.lines, a.sheet.lines, 'the two nights are identical');
  enter(toastSim, service, 'oconnors', a);
  service.markCloseoutEntered(oconnors.manager, a.id, { revision: a.revision });
  service.markCloseoutEntered(fitz.manager, b.id, { revision: b.revision });
  assert.equal((await service.verifyCloseoutNow(oconnors.manager, a.id)).state, 'verified');
  const second = await service.verifyCloseoutNow(fitz.manager, b.id);
  assert.equal(second.state, 'discrepancy', 'Fitzpatrick’s night was never rung in');
  assert.deepEqual(second.findings.map((finding) => finding.code), ['not_found']);
  // Once its own check is rung in, it verifies against that one.
  enter(toastSim, service, 'fitzpatricks', b);
  assert.equal((await service.verifyCloseoutNow(fitz.manager, b.id)).state, 'verified');
});

// (d) The close-out re-check runs in the same worker tick as payment recovery. A rate-limited or unreachable Toast must not
// be asked again for every other night in that tick, and Toast's Retry-After is honoured.
test('(d) a Toast rate limit stops the background re-check for that tick and waits out Retry-After', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim, network } = setup(t, { withToast: true });
  const [espresso] = await toastVenue(service, oconnors);
  const nights = [];
  for (const [date, now] of [['2026-12-08', '2026-12-08T22:00:00-05:00'], ['2026-12-09', '2026-12-09T22:00:00-05:00']]) {
    t.mock.timers.setTime(at(now));
    await sell(service, oconnors, [espresso]);
    t.mock.timers.setTime(at(now) + 6 * 3600_000);
    const issued = service.issueCloseout(oconnors.manager, date);
    enter(toastSim, service, 'oconnors', issued);
    service.markCloseoutEntered(oconnors.manager, issued.id, { revision: issued.revision });
    nights.push(issued.id);
  }
  const start = at('2026-12-10T05:00:00-05:00');
  t.mock.timers.setTime(start);
  network.rateLimit = 900;
  network.orderReads = 0;
  await service.tick();
  assert.equal(network.orderReads, 1, 'one rate-limited read, not one per night');
  for (const id of nights) assert.equal(service.getCloseout(oconnors.manager, id).state, 'entered', 'no verdict changes on a failed read');
  assert.equal(service.getCloseout(oconnors.manager, nights[0]).lastError.code, 'toast_rate_limit');

  // Past the normal 5-minute re-check but inside Toast's 15-minute Retry-After: Toast is left alone.
  network.rateLimit = null;
  t.mock.timers.setTime(start + 6 * 60_000);
  await service.tick();
  assert.equal(network.orderReads, 1, 'Retry-After is honoured');
  // A manager's own "check now" is never held back by the pause.
  assert.equal((await service.verifyCloseoutNow(oconnors.manager, nights[0])).state, 'verified');
  // After Retry-After, the background re-check resumes and the other night verifies.
  t.mock.timers.setTime(start + 16 * 60_000);
  await service.tick();
  for (const id of nights) assert.equal(service.getCloseout(oconnors.manager, id).state, 'verified');
});

test('(d) an unreachable Toast stops the background re-check for that tick and pauses it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim, network } = setup(t, { withToast: true });
  const [espresso] = await toastVenue(service, oconnors);
  const ids = [];
  for (const [date, now] of [['2026-12-08', '2026-12-08T22:00:00-05:00'], ['2026-12-09', '2026-12-09T22:00:00-05:00']]) {
    t.mock.timers.setTime(at(now));
    await sell(service, oconnors, [espresso]);
    t.mock.timers.setTime(at(now) + 6 * 3600_000);
    const issued = service.issueCloseout(oconnors.manager, date);
    service.markCloseoutEntered(oconnors.manager, issued.id, { revision: issued.revision });
    ids.push(issued.id);
  }
  toastSim.rejectAllTokens = true;
  const start = at('2026-12-10T05:00:00-05:00');
  t.mock.timers.setTime(start);
  const tried = () => ids.filter((id) => service.getCloseout(oconnors.manager, id).lastError !== null);
  await service.tick();
  assert.equal(tried().length, 1, 'one failed read, not one per night');
  const requests = toastSim.requests.length;
  t.mock.timers.setTime(start + 30_000);
  await service.tick();
  assert.equal(toastSim.requests.length, requests, 'the next tick leaves a failing Toast alone');
  assert.equal(tried().length, 1);
  // After the pause, the other night is tried (the first waits for its own 5-minute re-check).
  t.mock.timers.setTime(start + 2 * 60_000);
  await service.tick();
  assert.equal(tried().length, 2);
  assert.deepEqual(ids.map((id) => service.getCloseout(oconnors.manager, id).state), ['entered', 'entered']);
});

// (f) A publish that drops an item from the menu must not lose or mis-state a round that already holds it.
test('(f) an item removed from the Toast menu while a round holds it: the round is served, charged and listed on the sheet', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim, hidden } = setup(t, { withToast: true });
  const { customer, bartender, manager } = oconnors;
  const [espresso, negroni] = await toastVenue(service, oconnors);
  const espressoRow = service.menuSource(manager).items.find((item) => item.itemId === espresso);
  const placed = await service.checkout(customer, order([{ itemId: espresso, quantity: 1 }, { itemId: negroni, quantity: 1 }]));
  hidden.add(espressoRow.externalId);
  const { id, diff } = await service.importMenu(manager);
  assert.deepEqual(diff.removed.map((item) => item.externalId), [espressoRow.externalId]);
  service.publishMenuImport(manager, id);
  assert.equal(service.menuSource(manager).items.some((item) => item.itemId === espresso), false);

  let current = await service.claim(bartender, placed.id, { version: placed.version, eligible: true });
  assert.equal(current.payment.state, 'capture_confirmed');
  for (const line of current.items) current = service.prepare(bartender, placed.id, { version: current.version, itemId: line.id, prepared: true });
  current = service.serve(bartender, placed.id, { version: current.version, eligible: true });
  assert.equal(current.fulfillment, 'served');
  assert.deepEqual(current.items.map((line) => [line.name, line.unitPrice]), placed.items.map((line) => [line.name, line.unitPrice]));

  const issued = service.issueCloseout(manager, '2026-12-08');
  assert.equal(issued.sheet.subtotal, placed.money.subtotal, 'the whole round is on the sheet');
  assert.deepEqual(issued.sheet.lines.map((line) => line.externalId).sort(), placed.items.map((line) => line.externalItemId).sort());
  enter(toastSim, service, 'oconnors', issued);
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  assert.equal((await service.verifyCloseoutNow(manager, issued.id)).state, 'verified');
});

// (h) Check amounts were already refused when not whole cents. A menu price is a guest price: it is never rounded either.
test('(h) a Toast menu price that is not whole cents is not rounded into a guest price: the item cannot be sold', () => {
  const raw = { menus: [{ name: 'Bar', menuGroups: [{ name: 'Cocktails', menuItems: [
    { guid: 'a', name: 'Exact', price: 12.5 }, { guid: 'b', name: 'Half cent', price: 12.505 }, { guid: 'c', name: 'Float noise', price: 0.1 + 0.2 }] }] }] };
  const items = new Map(mapMenu(raw).map((item) => [item.externalId, item]));
  assert.equal(items.get('a').price, 1250);
  assert.equal(items.get('c').price, 30, 'binary noise on a whole-cent price is still that price');
  assert.equal(items.get('b').price, null, 'no price Rounds could charge exactly');
});

// Open question 1, closed conservatively: a Toast connection reads one restaurant, so on a server bound to one bar
// (ROUNDS_TOAST_VENUE, required with live Toast) no other bar's manager can import its menu or read its checks.
test('(g) a Toast connection bound to one bar: another bar cannot import its menu, preview it, or verify against its checks', async (t) => {
  const { service } = setup(t, { withToast: true, toastVenue: 'oconnors' });
  const [item] = await toastVenue(service, oconnors);
  await assert.rejects(service.importMenu(fitz.manager), code('toast_unavailable'));
  await assert.rejects(service.previewMenuImport(fitz.manager), code('toast_unavailable'));
  // The other bar's night can't be checked against this restaurant's checks either.
  await assert.rejects(service.previewVerification(fitz.manager, new Date().toISOString().slice(0, 10)), code('toast_unavailable'));
  // The bound bar still works.
  assert.ok(item);
  assert.ok((await service.previewMenuImport(oconnors.manager)).diff);
});
