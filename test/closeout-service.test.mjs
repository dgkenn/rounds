import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fc from 'fast-check';
import { RoundsService } from '../src/domain.mjs';
import { ToastClient } from '../src/bridge/toast/client.mjs';
import { createToastAdapter } from '../src/bridge/toast/adapter.mjs';
import { SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from '../src/bridge/toast/simulator.mjs';

const venueId = 'oconnors';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const outsider = { venueId: 'other-venue', id: 'manager-b', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const at = (iso) => Date.parse(iso);

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-closeout-service-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const toastSim = new ToastSimulator(join(folder, 'toast.sqlite'));
  const toast = createToastAdapter(new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl: (url, init) => toastSim.fetch(url, init) }));
  const service = new RoundsService({ ...paths, toast });
  const cleanup = () => { service.close(); toastSim.close(); rmSync(folder, { recursive: true, force: true }); };
  t?.after(cleanup);
  return { service, toastSim, paths, cleanup };
}

async function toastVenue(service, names = ['THE Espresso Marini', 'Negroni']) {
  const { id } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  const items = names.map((name) => service.menuSource(manager).items.find((entry) => entry.name === name).itemId);
  for (const itemId of items) service.setItemEnabled(manager, { itemId, enabled: true });
  // Test rounds are never served, so lift the per-bartender preparation limit.
  service.updateConfig(manager, { posRoute: 'toast_closeout', taxBps: 700, capacitySeconds: 3600 });
  return items;
}

async function sell(service, itemIds, actor = bartender) {
  const placed = await service.checkout(customer, { items: itemIds.map((itemId) => ({ itemId, quantity: 1 })), tipBps: 2000,
    customerName: 'Jamie Test', idempotencyKey: randomUUID() });
  return await service.claim(actor, placed.id, { version: placed.version, eligible: true });
}

function enter(toastSim, service, closeout, mistake = 'none') {
  const { sheet } = closeout;
  toastSim.enterCheck({ businessDate: sheet.businessDate, roundsPaymentGuid: service.config(venueId).roundsPaymentGuid, taxBps: sheet.taxBps,
    tip: sheet.tips, mistake, lines: sheet.lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity, unitPrice: line.unitPrice, taxBps: line.taxBps })) });
}

async function closeNight(service, toastSim, date, mistake = 'none') {
  const issued = service.issueCloseout(manager, date);
  enter(toastSim, service, issued, mistake);
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  return service.verifyCloseoutNow(manager, issued.id);
}

test('issue blocks on uncertain captures', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service } = setup(t);
  const [espresso] = await toastVenue(service);
  service.simulator.armFault('capture', 'lose_response');
  const order = await sell(service, [espresso]);
  assert.equal(order.payment.state, 'capture_outcome_unknown');
  const draft = service.closeoutDraft(manager, '2026-12-08');
  assert.deepEqual(draft.blockers.map((blocker) => blocker.orderId), [order.id]);
  assert.throws(() => service.issueCloseout(manager, '2026-12-08'), code('closeout_blocked'));
  await service.tick({ force: true });
  const issued = service.issueCloseout(manager, '2026-12-08');
  assert.equal(issued.state, 'issued');
  assert.equal(issued.revision, 1);
  assert.deepEqual(issued.sheet.lines.map((line) => [line.name, line.quantity]), [['THE Espresso Marini', 1]]);
  assert.throws(() => service.closeoutDraft(manager, '2026-02-30'), code('invalid_business_date'));
  assert.throws(() => service.issueCloseout(manager, '2026-12-10'), code('future_business_date'));
});

test('full nightly cycle with a corrected mistake', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso, negroni] = await toastVenue(service);
  const first = await sell(service, [espresso, espresso, negroni]);
  await sell(service, [negroni], { ...bartender, id: 'bartender-b' });
  t.mock.timers.setTime(at('2026-12-09T02:30:00-05:00'));
  const issued = service.issueCloseout(manager, '2026-12-08');
  assert.deepEqual(Object.keys(issued.sheet.tipsByBartender).sort(), ['bartender-a', 'bartender-b']);
  enter(toastSim, service, issued, 'wrong_quantity');
  const entered = service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  assert.equal(entered.state, 'entered');
  const flagged = await service.verifyCloseoutNow(manager, issued.id);
  assert.equal(flagged.state, 'discrepancy');
  assert.ok(flagged.findings.some((finding) => finding.code === 'quantity_mismatch'));
  assert.equal(service.getOrder(manager, first.id).pos.state, 'closeout_pending');
  enter(toastSim, service, issued);
  const verified = await service.verifyCloseoutNow(manager, issued.id);
  assert.equal(verified.state, 'verified');
  assert.deepEqual(verified.findings, []);
  assert.equal(service.getOrder(manager, first.id).pos.state, 'closeout_verified');
  assert.equal((await service.verifyCloseoutNow(manager, issued.id)).state, 'verified', 'verifying again is harmless');
  const types = service.dashboard(manager).events.map((event) => event.type);
  assert.ok(types.includes('closeout_issued') && types.includes('closeout_entered') && types.includes('closeout_verified') && types.includes('closeout_discrepancy'));
});

test('double mark-entered is idempotent and stale revision rejected', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service } = setup(t);
  const [espresso] = await toastVenue(service);
  await sell(service, [espresso]);
  const firstIssue = service.issueCloseout(manager, '2026-12-08');
  await sell(service, [espresso]);
  const reissued = service.issueCloseout(manager, '2026-12-08');
  assert.equal(reissued.revision, 2);
  assert.equal(service.getCloseout(manager, firstIssue.id).state, 'draft', 'the earlier revision is superseded but kept');
  assert.throws(() => service.markCloseoutEntered(manager, firstIssue.id, { revision: 1 }), code('stale_version'));
  assert.throws(() => service.markCloseoutEntered(manager, reissued.id, { revision: 1 }), code('stale_version'));
  const entered = service.markCloseoutEntered(manager, reissued.id, { revision: 2 });
  const again = service.markCloseoutEntered(manager, reissued.id, { revision: 2 });
  assert.deepEqual(again, entered);
  assert.throws(() => service.issueCloseout(manager, '2026-12-08'), code('closeout_frozen'));
});

test('late refund carries forward and never double counts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim, paths } = setup(t);
  const [espresso] = await toastVenue(service);
  const order = await sell(service, [espresso]);
  t.mock.timers.setTime(at('2026-12-09T02:00:00-05:00'));
  assert.equal((await closeNight(service, toastSim, '2026-12-08')).state, 'verified');
  t.mock.timers.setTime(at('2026-12-09T21:00:00-05:00'));
  const current = service.getOrder(manager, order.id);
  await service.refund(manager, order.id, { version: current.version, amount: 500, idempotencyKey: randomUUID() });
  const next = service.closeoutDraft(manager, '2026-12-09');
  assert.deepEqual(next.refunds.map((refund) => [refund.orderId, refund.amount, refund.businessDate]), [[order.id, 500, '2026-12-09']]);
  assert.deepEqual(next.carriedForward, []);
  assert.deepEqual(next.lines, [], 'the sale is not counted again');
  const exported = service.dashboard(manager).closeoutExport;
  assert.deepEqual(exported.refundsNotInToast.map((refund) => [refund.orderId, refund.amount, refund.businessDate]), [[order.id, 500, '2026-12-09']]);
  assert.equal(exported.toastGrossExceedsNetBy, 500);
  assert.throws(() => service.issueCloseout(manager, '2026-12-08'), code('closeout_frozen'));
  const raw = new DatabaseSync(paths.dbPath);
  try {
    const member = raw.prepare(`SELECT * FROM closeout_members WHERE kind = 'sale'`).get();
    assert.throws(() => raw.prepare('INSERT INTO closeout_members(venue_id, kind, ref, closeout_id) VALUES (?, ?, ?, ?)')
      .run(member.venue_id, 'sale', member.ref, member.closeout_id), /UNIQUE|PRIMARY KEY/);
    assert.throws(() => raw.prepare('DELETE FROM closeout_members').run(), /close-out membership is immutable/);
    assert.throws(() => raw.prepare(`UPDATE closeouts SET sheet = '{}'`).run(), /close-out sheet is immutable/);
  } finally {
    raw.close();
  }
});

test('a stale sheet cannot be entered after an overlapping one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service } = setup(t);
  const [espresso] = await toastVenue(service);
  await sell(service, [espresso]);
  t.mock.timers.setTime(at('2026-12-09T21:00:00-05:00'));
  const older = service.issueCloseout(manager, '2026-12-08');
  const newer = service.issueCloseout(manager, '2026-12-09');
  assert.equal(newer.sheet.carriedForward.length, 1);
  service.markCloseoutEntered(manager, newer.id, { revision: newer.revision });
  assert.throws(() => service.markCloseoutEntered(manager, older.id, { revision: older.revision }), code('closeout_stale'));
});

test('waive requires a manager and a reason', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  const order = await sell(service, [espresso]);
  const flagged = await closeNight(service, toastSim, '2026-12-08', 'wrong_tip');
  assert.equal(flagged.state, 'discrepancy');
  assert.throws(() => service.waiveCloseout(bartender, flagged.id, { revision: flagged.revision, reason: 'Tip typo fixed on paper log' }), code('forbidden'));
  assert.throws(() => service.waiveCloseout(manager, flagged.id, { revision: flagged.revision, reason: 'x' }), code('invalid_reason'));
  const waived = service.waiveCloseout(manager, flagged.id, { revision: flagged.revision, reason: '  Tip typo fixed on paper log  ' });
  assert.equal(waived.state, 'waived');
  assert.equal(waived.waiveReason, 'Tip typo fixed on paper log');
  assert.equal(service.getOrder(manager, order.id).pos.state, 'closeout_waived');
  assert.throws(() => service.waiveCloseout(manager, flagged.id, { revision: flagged.revision, reason: 'Tip typo fixed on paper log' }), code('waive_blocked'));
});

test('venue isolation', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service } = setup(t);
  const [espresso] = await toastVenue(service);
  await sell(service, [espresso]);
  const issued = service.issueCloseout(manager, '2026-12-08');
  assert.throws(() => service.getCloseout(outsider, issued.id), code('closeout_not_found'));
  assert.throws(() => service.markCloseoutEntered(outsider, issued.id, { revision: 1 }), code('closeout_not_found'));
  await assert.rejects(service.verifyCloseoutNow(outsider, issued.id), code('closeout_not_found'));
  assert.deepEqual(service.listCloseouts(outsider), []);
  assert.equal(service.closeoutDraft(outsider, '2026-12-08').orderCount, 0);
  assert.throws(() => service.listCloseouts(bartender), code('forbidden'));
});

test('reconciliation flags an overdue close-out', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  const order = await sell(service, [espresso]);
  t.mock.timers.setTime(at('2026-12-10T22:00:00-05:00'));
  const overdue = (await service.reconcile(manager)).reconciliation.filter((finding) => finding.code === 'closeout_overdue');
  assert.deepEqual(overdue.map((finding) => [finding.severity, finding.orderId]), [['warning', order.id]]);
  assert.equal((await closeNight(service, toastSim, '2026-12-08')).state, 'verified');
  assert.deepEqual((await service.reconcile(manager)).reconciliation, []);
});

test('the worker re-verifies entered close-outs', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  await sell(service, [espresso]);
  const issued = service.issueCloseout(manager, '2026-12-08');
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  await service.tick();
  assert.equal(service.getCloseout(manager, issued.id).state, 'discrepancy', 'not entered in Toast yet');
  enter(toastSim, service, issued);
  await service.tick();
  assert.equal(service.getCloseout(manager, issued.id).state, 'discrepancy', 'the worker waits between checks');
  t.mock.timers.setTime(at('2026-12-08T22:06:00-05:00'));
  await service.tick();
  assert.equal(service.getCloseout(manager, issued.id).state, 'verified');
});

test('an empty night closes out with nothing to enter', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  await toastVenue(service);
  const issued = service.issueCloseout(manager, '2026-12-08');
  assert.equal(issued.sheet.empty, true);
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  assert.equal((await service.verifyCloseoutNow(manager, issued.id)).state, 'verified');
  void toastSim;
});

test('property: random nights never double count', async (t) => {
  const base = at('2026-12-08T12:00:00-05:00');
  t.mock.timers.enable({ apis: ['Date'], now: base });
  const nightDate = (index) => `2026-12-${String(8 + index).padStart(2, '0')}`;
  const local = (date, time) => at(`${date}T${time}-05:00`);
  const orderSpec = fc.record({ items: fc.integer({ min: 1, max: 3 }), lose: fc.boolean(),
    refund: fc.constantFrom('none', 'full_same_night', 'partial_same_night', 'full_next_night', 'partial_next_night') });
  await fc.assert(fc.asyncProperty(fc.array(fc.array(orderSpec, { maxLength: 3 }), { minLength: 2, maxLength: 3 }), async (nights) => {
    t.mock.timers.setTime(base);
    const { service, toastSim, cleanup } = setup();
    try {
      const [espresso, negroni] = await toastVenue(service, ['Miller Lite · can', 'Narragansett Lager · pint']);
      let lateRefunds = [];
      const sales = [];
      for (let index = 0; index < nights.length; index += 1) {
        const date = nightDate(index);
        t.mock.timers.setTime(local(date, '21:00:00'));
        for (const { order, amount } of lateRefunds) {
          const current = service.getOrder(manager, order.id);
          await service.refund(manager, order.id, { version: current.version, amount, idempotencyKey: randomUUID() });
        }
        lateRefunds = [];
        for (const spec of nights[index]) {
          if (spec.lose) service.simulator.armFault('capture', 'lose_response');
          const order = await sell(service, Array.from({ length: spec.items }, (_, n) => (n % 2 ? negroni : espresso)));
          await service.tick({ force: true });
          const settled = service.getOrder(manager, order.id);
          sales.push(settled);
          const amount = spec.refund.startsWith('full') ? settled.money.total : 100;
          if (spec.refund.endsWith('same_night')) await service.refund(manager, order.id, { version: settled.version, amount, idempotencyKey: randomUUID() });
          else if (spec.refund !== 'none') lateRefunds.push({ order: settled, amount });
        }
        t.mock.timers.setTime(local(nightDate(index + 1), '03:00:00'));
        await service.tick({ force: true });
        const result = await closeNight(service, toastSim, date);
        assert.equal(result.state, 'verified', JSON.stringify(result.findings));
      }
      const closeouts = service.listCloseouts(manager).filter((closeout) => closeout.state === 'verified');
      const seen = new Map();
      for (const closeout of closeouts) {
        for (const orderId of [...closeout.sheet.orders, ...closeout.sheet.excludedOrders]) seen.set(orderId, (seen.get(orderId) ?? 0) + 1);
      }
      assert.ok([...seen.values()].every((count) => count === 1), 'no sale is in two close-outs');
      assert.equal(seen.size, sales.length, 'every sale is accounted for');
      const excluded = new Set(closeouts.flatMap((closeout) => closeout.sheet.excludedOrders));
      const counted = closeouts.reduce((total, closeout) => total + closeout.sheet.subtotal, 0);
      assert.equal(counted, sales.filter((sale) => !excluded.has(sale.id)).reduce((total, sale) => total + sale.money.subtotal, 0));
      const listedRefunds = closeouts.flatMap((closeout) => closeout.sheet.refunds.map((refund) => refund.key));
      assert.equal(new Set(listedRefunds).size, listedRefunds.length, 'no refund is listed twice');
      const expectedRefunds = sales.filter((sale) => !excluded.has(sale.id)).flatMap((sale) => service.refundsFor(manager, sale.id))
        .filter((refund) => refund.state === 'succeeded').map((refund) => refund.key);
      assert.deepEqual([...listedRefunds].sort(), expectedRefunds.sort());
    } finally {
      cleanup();
    }
  }), { numRuns: 25, verbose: 1 });
});

test('a skipped night closed after the next night carried it forward verifies empty', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso, negroni] = await toastVenue(service);
  await sell(service, [espresso]);
  t.mock.timers.setTime(at('2026-12-09T22:00:00-05:00'));
  await sell(service, [negroni]);
  const next = await closeNight(service, toastSim, '2026-12-09');
  assert.equal(next.state, 'verified');
  assert.equal(next.sheet.carriedForward.length, 1);
  const skipped = service.issueCloseout(manager, '2026-12-08');
  assert.equal(skipped.sheet.empty, true);
  service.markCloseoutEntered(manager, skipped.id, { revision: skipped.revision });
  const result = await service.verifyCloseoutNow(manager, skipped.id);
  assert.deepEqual([result.state, result.findings.map((f) => f.code)], ['verified', []]);
});

test('a night rung in on the wrong date does not spoil the next night’s correct check', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso, negroni] = await toastVenue(service);
  await sell(service, [espresso]);
  const late = await closeNight(service, toastSim, '2026-12-08', 'next_day');
  assert.deepEqual(late.findings.map((f) => f.code), ['entered_on_wrong_date']);
  t.mock.timers.setTime(at('2026-12-09T22:00:00-05:00'));
  await sell(service, [negroni]);
  const issued = service.issueCloseout(manager, '2026-12-09');
  const { sheet } = issued;
  // A second, correct check on 12-09; the earlier night's late check stays live in Toast (it cannot be moved back).
  toastSim.enterCheck({ businessDate: sheet.businessDate, roundsPaymentGuid: service.config(venueId).roundsPaymentGuid, taxBps: sheet.taxBps,
    tip: sheet.tips, mistake: 'none', replace: false,
    lines: sheet.lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity, unitPrice: line.unitPrice })) });
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  const result = await service.verifyCloseoutNow(manager, issued.id);
  assert.deepEqual([result.state, result.findings.map((f) => f.code)], ['verified', []]);
  const again = await service.verifyCloseoutNow(manager, late.id);
  assert.deepEqual(again.findings.map((f) => f.code), ['entered_on_wrong_date'], 'the late night keeps its own finding');
});

test('a background check that cannot reach Toast is recorded and shown, then cleared', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  await sell(service, [espresso]);
  const issued = service.issueCloseout(manager, '2026-12-08');
  enter(toastSim, service, issued);
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  toastSim.rejectAllTokens = true;
  await service.tick();
  const failed = service.getCloseout(manager, issued.id);
  assert.equal(failed.state, 'entered', 'a failed read never changes the verdict');
  assert.deepEqual(failed.lastError, { code: 'toast_credentials', at: at('2026-12-08T22:00:00-05:00') });
  assert.doesNotMatch(JSON.stringify(failed), /secret|token/i);
  toastSim.rejectAllTokens = false;
  t.mock.timers.setTime(at('2026-12-08T22:06:00-05:00'));
  await service.tick();
  const recovered = service.getCloseout(manager, issued.id);
  assert.equal(recovered.state, 'verified');
  assert.equal(recovered.lastError, null);
});

test('the sheet uses the tax rate guests were charged, even after the venue rate changes', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso, negroni] = await toastVenue(service);
  const first = await sell(service, [espresso, negroni]);
  assert.equal(first.money.taxBps, 700);
  service.updateConfig(manager, { taxBps: 1000 });
  const draft = service.closeoutDraft(manager, '2026-12-08');
  assert.equal(draft.taxBps, 700);
  assert.deepEqual(draft.taxRates, [700]);
  assert.equal(draft.expectedTax, draft.collectedTax);
  const verified = await closeNight(service, toastSim, '2026-12-08');
  assert.equal(verified.state, 'verified');
  // A second sale at the new rate the same night: each slice is taxed at its own rate.
  const second = await sell(service, [espresso]);
  assert.equal(second.money.taxBps, 1000);
  const mixed = service.closeoutDraft(manager, '2026-12-08');
  assert.deepEqual(mixed.taxRates, [1000]);
  assert.equal(mixed.expectedTax, second.money.tax);
});

test('business-day settings cannot move while tonight has rounds, so the route guard cannot be bypassed', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service } = setup(t);
  const [espresso] = await toastVenue(service);
  service.updateConfig(manager, { closeoutHour: 5 });
  await sell(service, [espresso]);
  assert.throws(() => service.updateConfig(manager, { closeoutHour: 23 }), code('business_day_change_blocked'));
  assert.throws(() => service.updateConfig(manager, { timeZone: 'Pacific/Kiritimati' }), code('business_day_change_blocked'));
  assert.throws(() => service.updateConfig(manager, { posRoute: 'simulator' }), code('route_change_blocked'));
  assert.equal(service.config(venueId).closeoutHour, 5);
  assert.equal(service.config(venueId).posRoute, 'toast_closeout');
  // Unchanged values and unrelated settings still save.
  service.updateConfig(manager, { closeoutHour: 5, taxBps: 650 });
  // A menu re-import whose Toast business day differs (Toast says 4) defers that setting instead of applying it mid-night.
  const { id } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  assert.equal(service.config(venueId).closeoutHour, 5);
});

test('a night that straddles a tax-rate change verifies when each line is rung in at the rate its guest paid', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso, negroni] = await toastVenue(service);
  await sell(service, [espresso, negroni]);
  service.updateConfig(manager, { taxBps: 1000 });
  await sell(service, [espresso], { ...bartender, id: 'bartender-b' });
  const draft = service.closeoutDraft(manager, '2026-12-08');
  assert.deepEqual(draft.taxRates, [700, 1000]);
  assert.deepEqual(draft.lines.map((line) => [line.name, line.taxBps, line.quantity]),
    [['Negroni', 700, 1], ['THE Espresso Marini', 700, 1], ['THE Espresso Marini', 1000, 1]]);
  assert.equal(draft.expectedTax, draft.collectedTax);
  assert.equal((await closeNight(service, toastSim, '2026-12-08')).state, 'verified');
});

test('ringing one night in again never voids the next night’s check', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  await sell(service, [espresso]);
  // Night one is rung in with a mistake; night two is closed correctly afterwards.
  const first = await closeNight(service, toastSim, '2026-12-08', 'wrong_tip');
  assert.equal(first.state, 'discrepancy');
  t.mock.timers.setTime(at('2026-12-09T22:00:00-05:00'));
  await sell(service, [espresso]);
  // Night two is rung in and marked entered, waiting for its check.
  const second = service.issueCloseout(manager, '2026-12-09');
  enter(toastSim, service, second);
  service.markCloseoutEntered(manager, second.id, { revision: second.revision });
  // The manager re-enters night one to fix it: night two's check must survive.
  enter(toastSim, service, service.getCloseout(manager, first.id));
  assert.equal((await service.verifyCloseoutNow(manager, first.id)).state, 'verified');
  assert.equal((await service.verifyCloseoutNow(manager, second.id)).state, 'verified');
});

test('a waive reason must have real words, and the publish of a busy night’s business day is reported, then applied later', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  service.updateConfig(manager, { closeoutHour: 5 });
  const sold = await sell(service, [espresso]);
  const night = await closeNight(service, toastSim, '2026-12-08', 'wrong_tip');
  assert.equal(night.state, 'discrepancy');
  for (const reason of ['ㅤ'.repeat(12), '⠀'.repeat(12), ` ${'ㅤ'.repeat(4)} ok ${'⠀'.repeat(4)} `, '\uD800'.repeat(12), '\u034F\uFE0F\u0301'.repeat(4), 'Fixed \uE000 in Toast by hand']) {
    assert.throws(() => service.waiveCloseout(manager, night.id, { revision: night.revision, reason }), code('invalid_reason'));
  }
  assert.equal(service.waiveCloseout(manager, night.id, { revision: night.revision, reason: 'Tip corrected\nin Toast by hand' }).waiveReason, 'Tip corrected in Toast by hand');
  // Toast says close-out hour 4; tonight has a round, so the publish keeps 5 and the menu source says so.
  const { id } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  assert.deepEqual(service.menuSource(manager).businessDayMismatch, [{ setting: 'closeoutHour', toast: 4, rounds: 5 }]);
  // Later, with the round closed and the night over, applying Toast's business day works and the warning clears.
  t.mock.timers.setTime(at('2026-12-10T12:00:00-05:00'));
  const open = service.getOrder(manager, sold.id);
  await service.refund(manager, sold.id, { version: open.version, amount: open.money.total, idempotencyKey: randomUUID() });
  service.updateConfig(manager, { closeoutHour: 4 });
  assert.deepEqual(service.menuSource(manager).businessDayMismatch, []);
});

test('a verified night is re-read: a Toast check voided after verification turns it back into a discrepancy', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  const sold = await sell(service, [espresso]);
  const issued = service.issueCloseout(manager, '2026-12-08');
  const { sheet } = issued;
  const { guid } = toastSim.enterCheck({ businessDate: sheet.businessDate, roundsPaymentGuid: service.config(venueId).roundsPaymentGuid, taxBps: sheet.taxBps,
    tip: sheet.tips, lines: sheet.lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity, unitPrice: line.unitPrice, taxBps: line.taxBps })) });
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  assert.equal((await service.verifyCloseoutNow(manager, issued.id)).state, 'verified');
  assert.equal(service.getOrder(manager, sold.id).pos.state, 'closeout_verified');
  // Nothing changed: the background re-read keeps it verified.
  await service.tick({ force: true });
  assert.equal(service.getCloseout(manager, issued.id).state, 'verified');
  toastSim.voidCheck(guid);
  await service.tick({ force: true });
  const after = service.getCloseout(manager, issued.id);
  assert.equal(after.state, 'discrepancy');
  assert.deepEqual(after.findings.map((finding) => finding.code), ['voided_check']);
  assert.equal(service.getOrder(manager, sold.id).pos.state, 'closeout_pending');
});

test('a close-out cannot be waived before it was ever checked against Toast', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-08T22:00:00-05:00') });
  const { service, toastSim } = setup(t);
  const [espresso] = await toastVenue(service);
  await sell(service, [espresso]);
  const issued = service.issueCloseout(manager, '2026-12-08');
  enter(toastSim, service, issued, 'wrong_tip');
  service.markCloseoutEntered(manager, issued.id, { revision: issued.revision });
  const reason = 'Tip fixed by hand in Toast';
  assert.throws(() => service.waiveCloseout(manager, issued.id, { revision: issued.revision, reason }), code('verify_first'));
  assert.equal((await service.verifyCloseoutNow(manager, issued.id)).state, 'discrepancy');
  assert.equal(service.waiveCloseout(manager, issued.id, { revision: issued.revision, reason }).state, 'waived');
});

test('an open tab blocks issuing its night’s close-out until it is closed', async (t) => {
  const { service } = setup(t);
  await toastVenue(service);
  const hour = (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
  service.updateConfig(manager, { tabCloseHour: hour });
  const opened = await service.openTab(customer, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID() });
  const tab = service.getTab(manager, opened.id);
  const draft = service.closeoutDraft(manager, tab.businessDate);
  assert.deepEqual(draft.blockers.map((blocker) => [blocker.tabId, blocker.reason]), [[tab.id, 'tab_open']]);
  assert.throws(() => service.issueCloseout(manager, tab.businessDate), code('closeout_blocked'));
  await service.closeTab(bartender, tab.id, { version: tab.version, defaultTip: true });
  assert.equal(service.issueCloseout(manager, tab.businessDate).sheet.blockers.length, 0);
});

test('a hand-off in an issued close-out cannot be undone (undo is for the 2 minutes before anything is counted)', async (t) => {
  const { service } = setup(t);
  const [espresso] = await toastVenue(service);
  let order = await sell(service, [espresso]);
  order = await service.prepare(bartender, order.id, { version: order.version, itemId: order.items[0].id, prepared: true });
  order = await service.serve(bartender, order.id, { version: order.version, eligible: true });
  service.issueCloseout(manager, order.businessDate);
  await assert.rejects(service.unserve(bartender, order.id, { version: order.version }), code('in_closeout'));
});

test('comps wait for a verified Toast discount: no comps at a close-out bar, and no switching to it with comps out', async (t) => {
  const { service } = setup(t);
  const { id } = await service.importMenu(manager);
  service.publishMenuImport(manager, id);
  const itemId = service.menuSource(manager).items.find((entry) => entry.name === 'Negroni').itemId;
  service.setItemEnabled(manager, { itemId, enabled: true });
  const placed = await service.checkout(customer, { items: [{ itemId, quantity: 1 }], tipBps: 0, customerName: 'Jamie Test', idempotencyKey: randomUUID() });
  await service.cancel(customer, placed.id, { version: placed.version });
  service.grantComp(manager, { customerId: customer.id, amount: 300, reason: 'Sorry' });
  assert.throws(() => service.updateConfig(manager, { posRoute: 'toast_closeout' }), code('comps_open'));
  service.revokeComp(manager, { customerId: customer.id });
  service.updateConfig(manager, { posRoute: 'toast_closeout' });
  assert.throws(() => service.grantComp(manager, { customerId: customer.id, amount: 300, reason: 'Sorry' }), code('comp_unavailable'));
  assert.equal(service.myComp(customer), null);
  const next = await service.checkout(customer, { items: [{ itemId, quantity: 1 }], tipBps: 0, customerName: 'Jamie Test', idempotencyKey: randomUUID() });
  assert.equal(next.money.comp, undefined);
});
