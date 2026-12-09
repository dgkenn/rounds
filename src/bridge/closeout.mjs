import { centsAtRate } from '../money.mjs';

// Pure close-out math: no I/O. The service gathers ledger-confirmed sales and refunds; Toast checks come from the PosReader.

const byMenuOrder = (a, b) => a.menu.localeCompare(b.menu) || a.group.localeCompare(b.group) || a.name.localeCompare(b.name) || a.unitPrice - b.unitPrice || (a.taxBps ?? 0) - (b.taxBps ?? 0);
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
const dollars = (cents) => `$${(cents / 100).toFixed(2)}`;

export function buildCloseout({ businessDate, taxBps, sales, refunds, blockers }) {
  const included = sales.filter((sale) => !sale.refundedSameNightFully);
  const excludedOrders = sales.filter((sale) => sale.refundedSameNightFully).map((sale) => sale.orderId);
  const excluded = new Set(excludedOrders);
  const lines = new Map();
  for (const sale of included) {
    // Each line keeps the tax rate its guest was charged, so a night that straddles a rate change can be rung in line by line.
    const lineTax = sale.money.taxBps ?? taxBps;
    for (const line of sale.lines) {
      const key = `${line.externalId}\u0000${line.unitPrice}\u0000${lineTax}`;
      const entry = lines.get(key) ?? { externalId: line.externalId, name: line.name, group: line.group, menu: line.menu,
        quantity: 0, unitPrice: line.unitPrice, amount: 0, taxBps: lineTax };
      entry.quantity += 1;
      entry.amount += line.unitPrice;
      lines.set(key, entry);
    }
  }
  const tipsByBartender = {};
  for (const sale of included) tipsByBartender[sale.ownerId] = (tipsByBartender[sale.ownerId] ?? 0) + sale.money.tip;
  const subtotal = sum(included, (sale) => sale.money.subtotal);
  // Tax at the rate each guest was actually charged (snapshotted at checkout); older orders fall back to the venue rate.
  const subtotalsByRate = new Map();
  for (const sale of included) {
    const rate = sale.money.taxBps ?? taxBps;
    subtotalsByRate.set(rate, (subtotalsByRate.get(rate) ?? 0) + sale.money.subtotal);
  }
  const taxRates = [...subtotalsByRate.keys()].sort((a, b) => a - b);
  const expectedTax = sum([...subtotalsByRate], ([rate, amount]) => centsAtRate(amount, rate));
  const collectedTax = sum(included, (sale) => sale.money.tax);
  // A fully refunded same-night sale never reaches Toast, so neither does its refund.
  const listedRefunds = refunds.filter((refund) => !excluded.has(refund.orderId));
  return {
    businessDate, taxBps: taxRates.length === 1 ? taxRates[0] : taxBps, taxRates, lines: [...lines.values()].sort(byMenuOrder), subtotal, expectedTax, collectedTax,
    roundingDifference: collectedTax - expectedTax, tips: sum(included, (sale) => sale.money.tip), tipsByBartender,
    excludedCustomerFees: sum(included, (sale) => sale.money.customerFee), excludedOrders,
    refunds: listedRefunds, refundsTotal: sum(listedRefunds, (refund) => refund.amount),
    excludedRefunds: refunds.filter((refund) => excluded.has(refund.orderId)).map((refund) => refund.key),
    carriedForward: [
      ...included.filter((sale) => sale.businessDate < businessDate).map((sale) => ({ kind: 'sale', orderId: sale.orderId, businessDate: sale.businessDate })),
      ...listedRefunds.filter((refund) => refund.businessDate < businessDate).map((refund) => ({ kind: 'refund', orderId: refund.orderId, businessDate: refund.businessDate })),
    ],
    orders: included.map((sale) => sale.orderId), orderCount: included.length, toleranceCents: included.length,
    blockers, empty: included.length === 0,
  };
}

const finding = (code, message, details = {}) => ({ code, message, ...details });
// How far Toast's own tax may honestly differ from the sheet's: Toast may round tax per item, the sheet per rate. With n items each
// rounding is off by at most half a cent, so the totals differ by at most floor(n / 2) cents. Anything wider is a real difference.
// Derived from the lines, so sheets stored before this rule are checked the same way.
const taxTolerance = (sheet) => Math.floor(sum(sheet.lines, (line) => line.quantity) / 2);
// What a correctly rung check would be paid: the sheet's drinks plus Toast's tax on them, within the tax tolerance.
const nearExpectedPayment = (sheet, check) => Math.abs(paidOn(check) - (sheet.subtotal + sheet.expectedTax)) <= taxTolerance(sheet);
const live = (check) => !check.voided && check.roundsPayments.some((payment) => !payment.voided);
const paidOn = (check) => sum(check.roundsPayments.filter((payment) => !payment.voided), (payment) => payment.amount);

function quantities(lines) {
  const counts = new Map();
  for (const line of lines) counts.set(line.externalId, (counts.get(line.externalId) ?? 0) + line.quantity);
  return counts;
}

// How far a Toast check is from the sheet: differing items plus a payment that is off by more than the rounding tolerance.
function distance(sheet, check) {
  const want = quantities(sheet.lines);
  const got = quantities(check.lines);
  let misses = 0;
  for (const id of new Set([...want.keys(), ...got.keys()])) if (want.get(id) !== got.get(id)) misses += 1;
  return misses + Number(!nearExpectedPayment(sheet, check));
}

const resembles = (sheet, check) => {
  const want = quantities(sheet.lines);
  const got = quantities(check.lines);
  const sameItems = want.size === got.size && [...want].every(([id, quantity]) => got.get(id) === quantity);
  // Same drinks and the same money: a check that only shares one of the two is another night's, not this one's.
  return sameItems && nearExpectedPayment(sheet, check);
};

// Picks this sheet's check among the live Rounds checks no other close-out has claimed. Each night is only ever matched to
// its own check: another night's late entry never counts against this one, and an empty night never reads the next date.
export function matchChecks(sheet, { checksForDate, checksForNextDate, claimedGuids = [] }) {
  const claimed = new Set(claimedGuids);
  const open = (checks) => checks.filter((check) => live(check) && !claimed.has(check.guid));
  const current = open(checksForDate).map((check, index) => ({ check, index, distance: distance(sheet, check) }))
    .sort((a, b) => a.distance - b.distance || a.index - b.index).map((entry) => entry.check);
  const late = sheet.empty || current.length ? [] : open(checksForNextDate).filter((check) => resembles(sheet, check))
    .sort((a, b) => distance(sheet, a) - distance(sheet, b));
  return { current, late, voided: checksForDate.some((check) => !live(check) && !claimed.has(check.guid)),
    matched: current.length ? [current[0].guid] : late.slice(0, 1).map((check) => check.guid) };
}

export function verifyCloseout(sheet, { checksForDate, checksForNextDate, claimedGuids = [] }) {
  const findings = [];
  const { current, late, voided } = matchChecks(sheet, { checksForDate, checksForNextDate, claimedGuids });
  if (!current.length) {
    if (late.length) {
      findings.push(finding('entered_on_wrong_date', 'The Rounds check was rung in on the next business date. Toast will report these sales on the wrong day.'));
    } else if (!sheet.empty) {
      // One fact, one finding: a voided check already says why nothing live was found.
      if (voided) findings.push(finding('voided_check', 'The Rounds check in Toast was voided and not replaced.'));
      else findings.push(finding('not_found', 'No Rounds check was found in Toast for this business date yet.'));
    }
    return { state: findings.length ? 'discrepancy' : 'verified', findings };
  }
  const [check, ...others] = current;
  const copies = others.filter((other) => resembles(sheet, other));
  if (copies.length) findings.push(finding('duplicate_check', `Toast has ${copies.length + 1} Rounds checks for this date that match this sheet. One may be a duplicate entry.`));
  const strays = others.length - copies.length;
  if (strays) {
    findings.push(finding('other_check', `Toast has ${strays} other Rounds check${strays === 1 ? '' : 's'} on this date that ${strays === 1 ? 'does' : 'do'} not match this sheet. If it belongs to another night, verify that night; otherwise void it in Toast.`));
  }
  const expected = new Map();
  for (const line of sheet.lines) {
    const entry = expected.get(line.externalId) ?? { name: line.name, quantity: 0, amount: 0 };
    entry.quantity += line.quantity;
    entry.amount += line.amount;
    expected.set(line.externalId, entry);
  }
  const actual = new Map(check.lines.map((line) => [line.externalId, line]));
  for (const [externalId, want] of expected) {
    const got = actual.get(externalId);
    if (!got) findings.push(finding('missing_item', `${want.name} (×${want.quantity}) is missing from the Toast check.`, { externalId, expected: want.quantity, actual: 0 }));
    else if (got.quantity !== want.quantity) {
      findings.push(finding('quantity_mismatch', `${want.name}: Toast has ×${got.quantity}, the sheet has ×${want.quantity}.`, { externalId, expected: want.quantity, actual: got.quantity }));
    } else if (got.amount !== want.amount) {
      findings.push(finding('price_mismatch', `${want.name}: Toast charged ${dollars(got.amount)}, the sheet has ${dollars(want.amount)}. Set the sheet price in Toast.`,
        { externalId, expected: want.amount, actual: got.amount }));
    }
  }
  for (const [externalId, got] of actual) {
    if (!expected.has(externalId)) {
      findings.push(finding('unexpected_item', `${got.name || 'An item'} (×${got.quantity}) is on the Toast check but not on the sheet.`, { externalId, expected: 0, actual: got.quantity }));
    }
  }
  if (check.subtotal !== sheet.subtotal) {
    findings.push(finding('amount_mismatch', `The Toast check subtotal is ${dollars(check.subtotal)}; the sheet subtotal is ${dollars(sheet.subtotal)}.`, { expected: sheet.subtotal, actual: check.subtotal }));
  }
  if (Math.abs(check.tax - sheet.expectedTax) > taxTolerance(sheet)) {
    findings.push(finding('amount_mismatch', `Toast tax is ${dollars(check.tax)}; the sheet expects ${dollars(sheet.expectedTax)}.`, { expected: sheet.expectedTax, actual: check.tax }));
  }
  const payments = check.roundsPayments.filter((payment) => !payment.voided);
  const paid = sum(payments, (payment) => payment.amount);
  if (paid !== check.total) {
    findings.push(finding('amount_mismatch', `The Rounds payment (${dollars(paid)}) does not match the Toast check balance (${dollars(check.total)}).`, { expected: check.total, actual: paid }));
  }
  // Exact: Toast must be paid the sheet's drinks plus the tax Toast itself charged on them, to the cent.
  const owed = sheet.subtotal + check.tax;
  if (paid !== owed) {
    findings.push(finding('amount_mismatch', `Toast received ${dollars(paid)}; the sheet's drinks plus Toast's tax come to ${dollars(owed)}.`, { expected: owed, actual: paid }));
  }
  const tips = sum(payments, (payment) => payment.tip);
  if (tips !== sheet.tips) findings.push(finding('tip_mismatch', `The Toast tip is ${dollars(tips)}; the sheet tip is ${dollars(sheet.tips)}.`, { expected: sheet.tips, actual: tips }));
  return { state: findings.length ? 'discrepancy' : 'verified', findings };
}
