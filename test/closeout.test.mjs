import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import fc from 'fast-check';
import { buildCloseout, matchChecks, verifyCloseout } from '../src/bridge/closeout.mjs';
import { centsAtRate } from '../src/money.mjs';
import { ToastClient } from '../src/bridge/toast/client.mjs';
import { createToastAdapter } from '../src/bridge/toast/adapter.mjs';
import { SIMULATED_ROUNDS_PAYMENT_GUID, SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from '../src/bridge/toast/simulator.mjs';

const date = '2026-12-08';
const espresso = { externalId: 'espresso', name: 'THE Espresso Marini', group: 'Cocktails', menu: 'Bar' };
const lager = { externalId: 'lager', name: 'Narragansett Lager', group: 'Draft', menu: 'Bar' };
let sequence = 0;

function sale(items, { taxBps = 700, tipBps = 2000, ownerId = 'bartender-a', businessDate = date, refundedSameNightFully = false } = {}) {
  const lines = items.map(([item, unitPrice]) => ({ ...item, unitPrice }));
  const subtotal = lines.reduce((sum, line) => sum + line.unitPrice, 0);
  const tax = centsAtRate(subtotal, taxBps);
  const tip = centsAtRate(subtotal, tipBps);
  const money = { subtotal, tax, tip, customerFee: 49, merchantFee: 25, total: subtotal + tax + tip + 49 };
  sequence += 1;
  return { orderId: `order-${sequence}`, businessDate, ownerId, lines, money, refundedSameNightFully };
}

const build = (sales, extra = {}) => buildCloseout({ businessDate: date, taxBps: 700, sales, refunds: [], blockers: [], ...extra });

test('sheet groups lines, computes check-level tax and rounding', () => {
  const sheet = build([sale([[espresso, 1600]]), sale([[espresso, 1600]]), sale([[espresso, 1600]])]);
  assert.deepEqual(sheet.lines, [{ externalId: 'espresso', name: 'THE Espresso Marini', group: 'Cocktails', menu: 'Bar', quantity: 3, unitPrice: 1600, amount: 4800, taxBps: 700 }]);
  assert.equal(sheet.subtotal, 4800);
  assert.equal(sheet.expectedTax, 336);
  assert.equal(sheet.collectedTax, 336);
  assert.equal(sheet.roundingDifference, 0);
  const odd = build([sale([[lager, 1050]]), sale([[lager, 1050]]), sale([[lager, 1050]])]);
  assert.equal(odd.expectedTax, 221);
  assert.equal(odd.collectedTax, 222);
  assert.equal(odd.roundingDifference, 1);
  assert.equal(odd.toleranceCents, 3);
  const mixed = build([sale([[lager, 1050], [espresso, 1600]]), sale([[espresso, 1600]])]);
  assert.deepEqual(mixed.lines.map((line) => [line.group, line.quantity]), [['Cocktails', 2], ['Draft', 1]]);
  assert.equal(mixed.empty, false);
});

test('fees are excluded and tips split by bartender', () => {
  const sales = [sale([[espresso, 1600]], { ownerId: 'bartender-a' }), sale([[espresso, 1600]], { ownerId: 'bartender-b' }),
    sale([[lager, 1000]], { ownerId: 'bartender-b' })];
  const sheet = build(sales);
  assert.equal(sheet.excludedCustomerFees, 49 * 3);
  assert.deepEqual(sheet.tipsByBartender, { 'bartender-a': 320, 'bartender-b': 520 });
  assert.equal(sheet.tips, 840);
  assert.equal(sheet.orderCount, 3);
});

test('same-night full refunds are excluded and other refunds listed', () => {
  const kept = sale([[espresso, 1600]]);
  const refundedAll = sale([[lager, 1000]], { refundedSameNightFully: true });
  const sheet = build([kept, refundedAll], { refunds: [{ key: 'r1', orderId: kept.orderId, businessDate: date, amount: 500 },
    { key: 'r2', orderId: refundedAll.orderId, businessDate: date, amount: refundedAll.money.total }] });
  assert.deepEqual(sheet.lines.map((line) => line.externalId), ['espresso']);
  assert.deepEqual(sheet.excludedOrders, [refundedAll.orderId]);
  assert.deepEqual(sheet.refunds, [{ key: 'r1', orderId: kept.orderId, businessDate: date, amount: 500 }]);
  assert.deepEqual(sheet.excludedRefunds, ['r2'], 'the excluded refund is still accounted for');
  assert.equal(sheet.refundsTotal, 500);
  assert.equal(sheet.orderCount, 1);
  assert.equal(sheet.tips, kept.money.tip);
});

test('carried-forward sales and refunds are labelled', () => {
  const late = sale([[espresso, 1600]], { businessDate: '2026-12-07' });
  const sheet = build([late, sale([[lager, 1000]])], { refunds: [{ key: 'r9', orderId: 'order-old', businessDate: '2026-12-06', amount: 300 }] });
  assert.deepEqual(sheet.carriedForward, [{ kind: 'sale', orderId: late.orderId, businessDate: '2026-12-07' },
    { kind: 'refund', orderId: 'order-old', businessDate: '2026-12-06' }]);
});

test('empty night', () => {
  const sheet = build([]);
  assert.equal(sheet.empty, true);
  assert.equal(sheet.subtotal, 0);
  assert.deepEqual(verifyCloseout(sheet, { checksForDate: [], checksForNextDate: [] }), { state: 'verified', findings: [] });
  const stray = { guid: 'c1', businessDate: date, voided: false, lines: [{ externalId: 'espresso', name: 'THE Espresso Marini', quantity: 1, amount: 1600 }],
    subtotal: 1600, tax: 112, total: 1712, roundsPayments: [{ amount: 1712, tip: 0, voided: false }] };
  const result = verifyCloseout(sheet, { checksForDate: [stray], checksForNextDate: [] });
  assert.equal(result.state, 'discrepancy');
  assert.ok(result.findings.some((finding) => finding.code === 'unexpected_item'));
});

test('verifier reports every finding type', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-closeout-'));
  const simulator = new ToastSimulator(join(folder, 'toast.sqlite'));
  t.after(() => { simulator.close(); rmSync(folder, { recursive: true, force: true }); });
  const adapter = createToastAdapter(new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl: (url, init) => simulator.fetch(url, init) }));
  const sheet = build([sale([[espresso, 1600], [lager, 1050]]), sale([[espresso, 1600]], { ownerId: 'bartender-b' })]);
  const verify = async (mistake) => {
    simulator.enterCheck({ businessDate: date, roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID, taxBps: 700, tip: sheet.tips, mistake,
      lines: sheet.lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity, unitPrice: line.unitPrice })) });
    const read = (businessDate) => adapter.listChecks({ businessDate, roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID });
    return verifyCloseout(sheet, { checksForDate: await read(date), checksForNextDate: await read('2026-12-09') });
  };
  const codes = async (mistake) => (await verify(mistake)).findings.map((finding) => finding.code);
  assert.deepEqual(await verify('none'), { state: 'verified', findings: [] });
  assert.ok((await codes('wrong_quantity')).includes('quantity_mismatch'));
  assert.ok((await codes('missing_item')).includes('missing_item'));
  assert.deepEqual(await codes('wrong_tip'), ['tip_mismatch']);
  assert.ok((await codes('duplicate')).includes('duplicate_check'));
  assert.deepEqual(await codes('next_day'), ['entered_on_wrong_date']);
  assert.deepEqual((await codes('voided')).sort(), ['voided_check']);
  assert.deepEqual(await verify('none'), { state: 'verified', findings: [] }, 'a corrected entry verifies');
  const priced = { ...sheet, lines: sheet.lines.map((line, index) => (index ? line : { ...line, unitPrice: 1500, amount: 1500 * line.quantity })) };
  const result = verifyCloseout(priced, { checksForDate: await adapter.listChecks({ businessDate: date, roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID }), checksForNextDate: [] });
  assert.ok(result.findings.some((finding) => finding.code === 'price_mismatch'));
  for (const finding of result.findings) assert.equal(typeof finding.message, 'string');
});

test('property: sheet totals equal ledger-style totals', () => {
  const item = fc.record({ externalId: fc.constantFrom('a', 'b', 'c', 'd'), unitPrice: fc.integer({ min: 100, max: 5000 }) });
  const order = fc.record({ items: fc.array(item, { minLength: 1, maxLength: 20 }), tipBps: fc.integer({ min: 0, max: 4000 }),
    owner: fc.constantFrom('bartender-a', 'bartender-b'), refunded: fc.boolean(), earlier: fc.boolean() });
  fc.assert(fc.property(fc.array(order, { maxLength: 15 }), fc.integer({ min: 0, max: 2500 }), (orders, taxBps) => {
    const sales = orders.map((entry) => sale(entry.items.map(({ externalId, unitPrice }) => [{ externalId, name: externalId, group: 'G', menu: 'M' }, unitPrice]),
      { taxBps, tipBps: entry.tipBps, ownerId: entry.owner, refundedSameNightFully: entry.refunded, businessDate: entry.earlier ? '2026-12-07' : date }));
    const refunds = sales.map((entry) => ({ key: `r-${entry.orderId}`, orderId: entry.orderId, businessDate: date, amount: entry.refundedSameNightFully ? entry.money.total : 100 }));
    const sheet = buildCloseout({ businessDate: date, taxBps, sales, refunds, blockers: [] });
    const included = sales.filter((entry) => !entry.refundedSameNightFully);
    const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
    assert.equal(sheet.subtotal + sheet.tips + sheet.excludedCustomerFees, sum(included, (entry) => entry.money.subtotal + entry.money.tip + entry.money.customerFee));
    assert.equal(sum(sheet.lines, (line) => line.amount), sheet.subtotal);
    assert.equal(sum(Object.values(sheet.tipsByBartender), (tip) => tip), sheet.tips);
    assert.ok(Math.abs(sheet.roundingDifference) <= sheet.toleranceCents || sheet.orderCount === 0);
    const excluded = new Set(sheet.excludedOrders);
    assert.ok(sheet.refunds.every((refund) => !excluded.has(refund.orderId)), 'an excluded sale’s refund is not listed');
    assert.equal(excluded.size, sales.length - included.length);
  }), { numRuns: 300, verbose: 1 });
});

function checkFor(sheet, guid, { lines = sheet.lines, businessDate = sheet.businessDate } = {}) {
  const subtotal = lines.reduce((sum, line) => sum + line.amount, 0);
  const tax = centsAtRate(subtotal, sheet.taxBps);
  return { guid, businessDate, voided: false, subtotal, tax, total: subtotal + tax,
    lines: lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity, amount: line.amount })),
    roundsPayments: [{ amount: subtotal + tax, tip: sheet.tips, voided: false }] };
}

test('a next-date check counts as a wrong-date entry only when it matches the sheet', () => {
  const sheet = build([sale([[espresso, 1600]])]);
  const other = build([sale([[lager, 1050], [lager, 1050]])], { businessDate: '2026-12-09' });
  const matching = checkFor(sheet, 'late-entry', { businessDate: '2026-12-09' });
  const unrelated = checkFor(other, 'next-night', { businessDate: '2026-12-09' });
  assert.deepEqual(verifyCloseout(sheet, { checksForDate: [], checksForNextDate: [matching] }).findings.map((f) => f.code), ['entered_on_wrong_date']);
  assert.deepEqual(verifyCloseout(sheet, { checksForDate: [], checksForNextDate: [unrelated] }).findings.map((f) => f.code), ['not_found'],
    'the next night’s own check is not this night’s late entry');
  const empty = build([]);
  assert.deepEqual(verifyCloseout(empty, { checksForDate: [], checksForNextDate: [unrelated] }), { state: 'verified', findings: [] },
    'an empty night never looks at the next date');
});

test('checks claimed by another close-out are ignored and the best match is compared', () => {
  const sheet = build([sale([[espresso, 1600]])], { businessDate: '2026-12-09' });
  const earlier = build([sale([[lager, 1050], [lager, 1050]])]);
  const own = checkFor(sheet, 'own');
  const stray = checkFor(earlier, 'earlier-night', { businessDate: '2026-12-09' });
  // The earlier night's late check is listed first, but this sheet's own check is the one compared.
  const unclaimed = verifyCloseout(sheet, { checksForDate: [stray, own], checksForNextDate: [] });
  assert.deepEqual(unclaimed.findings.map((f) => f.code), ['other_check'], 'an unmatched second check is reported, not compared');
  assert.match(unclaimed.findings[0].message, /another night/);
  assert.deepEqual(verifyCloseout(sheet, { checksForDate: [stray, own], checksForNextDate: [], claimedGuids: ['earlier-night'] }),
    { state: 'verified', findings: [] });
  assert.deepEqual(matchChecks(sheet, { checksForDate: [stray, own], checksForNextDate: [], claimedGuids: [] }).matched, ['own']);
});

test('verification is exact to the cent: one order a cent off on tax, payment or subtotal is a discrepancy', () => {
  const sheet = build([sale([[espresso, 1600]])]);
  const honest = { guid: 'c1', businessDate: date, voided: false, lines: [{ externalId: 'espresso', name: 'THE Espresso Marini', quantity: 1, amount: 1600 }],
    subtotal: 1600, tax: 112, total: 1712, roundsPayments: [{ amount: 1712, tip: sheet.tips, voided: false }] };
  assert.equal(verifyCloseout(sheet, { checksForDate: [honest], checksForNextDate: [] }).state, 'verified');
  const off = [
    { ...honest, tax: 113, total: 1713, roundsPayments: [{ amount: 1713, tip: sheet.tips, voided: false }] },
    { ...honest, roundsPayments: [{ amount: 1711, tip: sheet.tips, voided: false }], total: 1711 },
    { ...honest, subtotal: 1601 },
  ];
  for (const check of off) assert.equal(verifyCloseout(sheet, { checksForDate: [check], checksForNextDate: [] }).state, 'discrepancy', JSON.stringify(check));
});

test('per-item tax rounding in Toast is allowed only up to half a cent per drink', () => {
  // Three drinks at 7%: 105 + 105 + 105 = 315 rounds per item to 7 + 7 + 7 = 21, per sheet to 22. One cent apart, allowed (floor(3/2)).
  const sheet = build([sale([[espresso, 105], [espresso, 105], [espresso, 105]])]);
  assert.equal(sheet.expectedTax, 22);
  const check = (tax) => ({ guid: 'c', businessDate: date, voided: false, lines: [{ externalId: 'espresso', name: 'E', quantity: 3, amount: 315 }],
    subtotal: 315, tax, total: 315 + tax, roundsPayments: [{ amount: 315 + tax, tip: sheet.tips, voided: false }] });
  assert.equal(verifyCloseout(sheet, { checksForDate: [check(21)], checksForNextDate: [] }).state, 'verified');
  assert.equal(verifyCloseout(sheet, { checksForDate: [check(20)], checksForNextDate: [] }).state, 'discrepancy');
});
