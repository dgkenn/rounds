import { fromToastDate } from '../business-date.mjs';
import { ToastError } from './errors.mjs';

// Field names follow Toast's published OpenAPI specs (doc.toasttab.com/toast-api-specifications/):
//   Menus V2  GET /menus/v2/menus → { restaurantGuid, menus: [{ guid, name, menuGroups: [{ guid, name, menuGroups, menuItems:
//     [{ guid, name, description, price, pricingStrategy, modifierGroupReferences: [int], taxInfo: [guid], visibility }] }] }],
//     modifierGroupReferences: { [referenceId]: { guid, name, requiredMode?, minSelections?, pricingStrategy,
//     modifierOptionReferences: [int] } }, modifierOptionReferences: { [referenceId]: { guid, name, price } } }
//   Orders    GET /orders/v2/ordersBulk → [{ guid, businessDate: yyyyMMdd, voided, deleted, checks: [{ guid, amount,
//     taxAmount, totalAmount, voided, deleted, selections: [{ item: { guid }, displayName, quantity, price, voided }],
//     payments: [{ type, otherPayment: { guid }, amount, tipAmount, paymentStatus, voidInfo }] }] }]
// Money is decimal dollars. Selection price is the line total (quantity applied). Unverified against a live venue:
// modifier requiredMode/minSelections, and payment voiding fields. Everything here is mock_verified only.

const schema = (message) => new ToastError('schema', `Toast returned an unexpected shape: ${message}.`);

export function toCents(value) {
  if (value === null || value === undefined) return 0;
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || Math.abs(number) >= 1e13) throw schema(`invalid amount ${value}`);
  // toFixed rounds the exact binary value to two decimals; the digits are then read as an integer.
  const [whole, fraction] = Math.abs(number).toFixed(2).split('.');
  const cents = Number(whole) * 100 + Number(fraction);
  return number < 0 && cents !== 0 ? -cents : cents;
}

const list = (value) => (Array.isArray(value) ? value : []);

function modifierFlags(item, raw) {
  let required = false;
  let priced = false;
  for (const reference of list(item.modifierGroupReferences)) {
    const group = raw.modifierGroupReferences?.[reference];
    if (!group) continue;
    if (group.requiredMode === 'REQUIRED' || Number(group.minSelections) > 0) required = true;
    const options = list(group.modifierOptionReferences).map((id) => raw.modifierOptionReferences?.[id]).filter(Boolean);
    if ((group.pricingStrategy && group.pricingStrategy !== 'NONE') || options.some((option) => toCents(option.price) !== 0)) priced = true;
  }
  return { hasRequiredModifiers: required, hasPricedModifiers: priced };
}

const wholeCents = (value, cents) => {
  const number = typeof value === 'string' ? Number(value) : value ?? 0;
  return Math.abs(number * 100 - cents) <= 1e-6 * Math.max(1, Math.abs(number));
};

// Check amounts must be whole cents: a fraction of a cent is never rounded away into a "match".
function exactCents(value) {
  const cents = toCents(value);
  if (!wholeCents(value, cents)) throw schema(`amount ${value} is not in whole cents`);
  return cents;
}

// A menu price becomes the guest's price, so it is never rounded either (review item h). A price that is not whole cents
// has no exact charge: the item gets no price, which blocks it from sale like any price Rounds cannot take.
function menuCents(value) {
  if (value === null || value === undefined) return null;
  const cents = toCents(value);
  return wholeCents(value, cents) ? cents : null;
}

export function mapMenu(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.menus)) throw schema('menus are missing');
  const items = new Map();
  const visit = (group, menu) => {
    for (const item of list(group.menuItems)) {
      if (typeof item?.guid !== 'string' || typeof item.name !== 'string') throw schema('a menu item lacks a guid or name');
      if (items.has(item.guid)) continue;
      items.set(item.guid, {
        externalId: item.guid, name: item.name.trim(), description: typeof item.description === 'string' ? item.description : '',
        group: group.name ?? '', menu: menu.name ?? '', price: menuCents(item.price),
        pricingStrategy: item.pricingStrategy ?? 'BASE_PRICE', ...modifierFlags(item, raw),
        taxRateGuids: list(item.taxInfo).map(String).sort(), visible: !Array.isArray(item.visibility) || item.visibility.length > 0,
        // Only items shown on the Toast register (POS visibility) can be rung in at close-out.
        onPos: !Array.isArray(item.visibility) || item.visibility.includes('POS'),
      });
    }
    for (const child of list(group.menuGroups)) visit(child, menu);
  };
  for (const menu of raw.menus) for (const group of list(menu?.menuGroups)) visit(group, menu);
  return [...items.values()];
}

// Only a settled payment counts as money Toast received. Declined, errored, cancelled, still-pending and fully refunded
// payments do not. Status names follow Toast's OpenAPI spec and are unverified against a live venue: an unknown status
// counts as not received, so a surprise shows up as a discrepancy rather than a false "verified".
const settledStatuses = new Set(['CAPTURED', 'CLOSED', 'PAID']);
const paymentVoided = (payment) => Boolean(payment.voidInfo) || payment.voided === true || payment.refundStatus === 'FULL' ||
  (payment.paymentStatus !== undefined && payment.paymentStatus !== null && !settledStatuses.has(payment.paymentStatus));

export function mapChecks(rawOrders, { roundsPaymentGuid }) {
  if (!Array.isArray(rawOrders)) throw schema('orders are not a list');
  const checks = [];
  for (const order of rawOrders) {
    for (const check of list(order?.checks)) {
      const roundsPayments = list(check.payments)
        .filter((payment) => payment?.type === 'OTHER' && payment.otherPayment?.guid === roundsPaymentGuid)
        // A partly refunded payment counts net of its refund.
        .map((payment) => ({ amount: exactCents(payment.amount) - exactCents(payment.refund?.refundAmount), tip: exactCents(payment.tipAmount),
          voided: paymentVoided(payment) }));
      if (!roundsPayments.length) continue;
      const lines = new Map();
      for (const selection of list(check.selections)) {
        if (selection.voided) continue;
        const externalId = selection.item?.guid;
        if (typeof externalId !== 'string') throw schema('a selection lacks an item guid');
        const line = lines.get(externalId) ?? { externalId, name: selection.displayName ?? '', quantity: 0, amount: 0 };
        line.quantity += Number(selection.quantity ?? 1);
        line.amount += exactCents(selection.price);
        lines.set(externalId, line);
      }
      checks.push({ guid: check.guid, businessDate: fromToastDate(order.businessDate),
        voided: Boolean(order.voided || order.deleted || check.voided || check.deleted), lines: [...lines.values()],
        subtotal: exactCents(check.amount), tax: exactCents(check.taxAmount), total: exactCents(check.totalAmount), roundsPayments });
    }
  }
  return checks;
}
