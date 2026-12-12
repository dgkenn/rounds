import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { popularity, starterCatalog } from './catalog.mjs';
import { rankWaiting, rankingDefaults, rankingLimits } from './claim-ranking.mjs';
import { moveRenamedVenues, venueInfo, venueList, venues } from './venues.mjs';
import { BridgeError } from './bridge/errors.mjs';
import { addDays, businessDate, isBusinessDate, nextDate, nextLocalHour } from './bridge/business-date.mjs';
import { createVapidKeys, isPushEndpoint, isPushKeys, sendWebPush } from './push.mjs';
import { deviceGone, isDeviceToken, worthRetry } from './notice-rules.mjs';
import { buildCloseout, matchChecks, verifyCloseout } from './bridge/closeout.mjs';
import { openRoundsDb, openRoundsDbReadOnly, transaction } from './db.mjs';
import { ProviderSimulator, SimulatorRetry } from './simulator.mjs';
import { ProviderRetry } from './payments/provider.mjs';
import { SimulatorPayments } from './payments/simulator-provider.mjs';

// Local rehearsal stations. The hosted app passes its own staff directory (identity.mjs) to RoundsService instead.
const localStaff = Object.freeze({ isBartender: (venueId, id) => id === 'bartender-a' || id === 'bartender-b' });
// Venues this build serves: id → name. The bar's QR opens the app at one of them (?venue=<id>).
// The bars on Rounds live in src/venues.mjs; re-exported here for the modules that read them from the domain.
export { venueList, venues };
// Pickup words: open rounds and open tabs share them, one word per guest at the bar. Short, said the same way by everyone,
// and chosen so no two rhyme or start alike when shouted over a bar (no colours: the pickup colour is said with the word).
// The first forty are the original list, so words already handed out keep meaning the same thing.
export const pickupWords = Object.freeze(`ANCHOR BISON CACTUS DELTA EAGLE FALCON GUITAR HARBOR IGLOO JUNGLE KETTLE LEMON MANGO NEPTUNE ORBIT PIANO QUARTZ
  ROCKET SUNSET TIGER VELVET WALRUS YACHT ZEBRA BAMBOO COPPER DOLPHIN FOREST HAMMER JASPER KOALA MAPLE OCEAN PEPPER RAVEN SILVER TULIP
  VICTOR WILLOW YUKON
  ACORN ALMOND ALPACA APRICOT ARROW ATLAS BADGER BEACON BISCUIT BLOSSOM BONFIRE BREEZE BUFFALO BUTTON CAMEL CANYON CASTLE CHEETAH
  CHERRY CHIMNEY CLOVER COBRA COCONUT COMET COYOTE CRYSTAL CUPCAKE DAISY DIAMOND DOMINO DRAGON EMBER FEATHER FIDDLE GALAXY GARDEN
  GECKO GINGER GIRAFFE HAZEL HELMET HICKORY HORIZON ICICLE ISLAND JAGUAR JAVELIN JIGSAW JUKEBOX JUPITER KAYAK KIWI LADDER LAGOON
  LANTERN LIZARD LLAMA LOBSTER MEADOW MUFFIN NOODLE NUTMEG OATMEAL OLIVE OSPREY OTTER PANDA PAPRIKA PARROT PELICAN PENGUIN PICKLE
  PLANET POPCORN PRAIRIE PRETZEL PUMPKIN PYRAMID RABBIT RHINO RIVER SALMON SATURN SCOOTER SNOWMAN TACO TEAPOT THUNDER TOFFEE TORNADO
  TOUCAN TRACTOR TRUMPET TURTLE UNICORN VANILLA VIOLIN VOLCANO WAFFLE WHISTLE WIZARD YOGURT ZIGZAG`.split(/\s+/));
const words = pickupWords;
// Pickup colours, by order number. Every name here needs a matching screen colour in public/styles.css (.c-<name>).
export const orderColors = ['BLUE', 'GREEN', 'LILAC', 'CORAL', 'WHITE'];
const colors = orderColors;
const authorizationWindow = 30 * 60 * 1000;
// The staff order list and tab list cover the last 18 hours: tonight, whatever time the bar opened.
const staffListWindow = 18 * 3600 * 1000;
// Synced POS records the dashboard lists besides every unsynced one: the newest of the night, not every one ever.
const dashboardSyncedRows = 100;
// Payment states whose outcome is still open (requested, unknown) or needs a person (a hold the provider would not release).
const unresolvedPayments = ['authorization', 'capture', 'void', 'refund'].flatMap((kind) => [`'${kind}_requested'`, `'${kind}_outcome_unknown'`])
  .concat("'void_failed'").join(',');
// The dashboard's POS queue: every record not yet synced, plus the newest synced ones, in their original (oldest first) order.
const outboxSlice = (rows) => {
  const keep = new Set(rows.filter((row) => row.state === 'synced').slice(-dashboardSyncedRows));
  return rows.filter((row) => row.state !== 'synced' || keep.has(row));
};
// One process holds a payment operation while it talks to the provider. Longer than any provider timeout.
const paymentLeaseMs = 60 * 1000;

// Both tab holds and order payments need a complete, matching record before they can leave the retry queue.
function matchesPayment(op, params, evidence) {
  const result = evidence?.result;
  if (!result || evidence.kind !== op.kind || JSON.stringify(evidence.params) !== op.params ||
    result.currency !== params.currency || result.amount !== params.amount ||
    !['confirmed', 'declined'].includes(result.state) || (result.reason != null && typeof result.reason !== 'string')) return false;
  if (op.kind !== 'authorize') return result.providerId === params.providerId;
  if (result.providerId == null) return result.state === 'declined';
  return typeof result.providerId === 'string' && result.providerId.trim().length > 0;
}
// Demonstration pricing: Rounds takes a flat 99 cents per order from the guest, shown as its own line. The venue pays no per-order fee.
const pricing = Object.freeze({ taxBps: 625, customerFee: 99, merchantFee: 0 });
// When a bar uses its own Square account, Square splits Rounds' share off each payment as an application fee, after taking its
// processing from the whole payment. Rounds leaves 5% of its fee with the bar to cover that processing, so the bar never pays for
// Rounds' fee (user decision, 2026-12-10). Square caps the fee at 60% of a payment under $5, 90% above.
const processingAllowanceBps = 500;
export function roundsShare(total) {
  const share = pricing.customerFee - Math.ceil((pricing.customerFee * processingAllowanceBps) / 10000);
  return Math.max(0, Math.min(share, Math.floor((total * (total < 500 ? 6000 : 9000)) / 10000)));
}
const isBoolean = (value) => typeof value === 'boolean';
// simulator: per-order outbox. toast_closeout: nightly verified close-out. The others are reserved and unsupported.
const posRoutes = Object.freeze(['simulator', 'toast_closeout', 'toast_direct', 'checkmate']);
// Seat and table codes on the bar's printed QR codes: bar-1 … bar-60, table-1 … table-60 (manager → Preferences).
const spotPattern = /^(bar|table)-([1-9][0-9]?)$/;
// A guest's drink request on their own tab: charged only once a bartender pours it (self-service tabs design, S1–S7).
const spotLabel = (spot) => { const [kind, number] = spot.split('-'); return `${kind === 'bar' ? 'Bar' : 'Table'} ${number}`; };
const isRequest = (line) => (line.requested_at ?? null) !== null && (line.poured_at ?? null) === null;
// Card testing (security finding 6): per guest account, across bars, new payment holds (rounds, tabs and tab raises) per hour,
// and declines per hour. A retry of the same hold is not a new one.
const maxHoldsPerHour = 10;
const maxDeclinesPerHour = 3;
// $5,000 of drinks per round. Keeps every rate calculation far inside exact integer range.
const maxSubtotal = 500_000;
// Bar tabs. A drink goes on only if the tab, at this tip, still fits in the confirmed hold; tab tips are capped at it, and an
// unattended tab auto-closes with it (or with the tip the guest picked).
const tabTipBps = 2500;
const maxTabHold = 50_000;
// A bartender can close a tab at the 25% tip without the guest only this long after asking the guest on their phone.
const walkoutWait = 15 * 60_000;
// A bartender can take a drink back off a tab only this soon after adding it; later, a manager.
const lineFixWindow = 10 * 60_000;
const maxTabLines = 80;
// A tab hold outlives its auto-close by this much, so a late close or a worker restart still captures a live hold.
const tabHoldBuffer = 6 * 3600 * 1000;
// What a guest or an anonymous caller may see of the venue settings: what the menu and bag need, nothing operational.
export const guestConfig = ({ name, paused, rushMode, taxBps, customerFee, merchantFee, black, bigTip, timeZone, tabsEnabled, tabHold, tabCloseHour,
  roundsEnabled, tabSelfOrder, tabSavedCards, walkoutClose, maxOpenRounds }) =>
  ({ name, paused, rushMode, taxBps, customerFee, merchantFee, black, bigTip, timeZone, tabsEnabled, tabHold, tabCloseHour, tabTipBps,
    roundsEnabled, tabSelfOrder, tabSavedCards, walkoutClose, maxOpenRounds });
const supportedRoutes = new Set(['simulator', 'toast_closeout']);
const integerBetween = (low, high) => (value) => Number.isSafeInteger(value) && value >= low && value <= high;
const isTimeZone = (value) => {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
};
const isPaymentGuid = (value) => value === null || (typeof value === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(value));
// Manager-editable venue settings: API name → column, validator.
const configFields = Object.freeze({
  paused: { column: 'paused', valid: isBoolean }, rushMode: { column: 'rush_mode', valid: isBoolean },
  posOffline: { column: 'pos_offline', valid: isBoolean }, captureFailure: { column: 'capture_failure', valid: isBoolean },
  capacitySeconds: { column: 'capacity_seconds', valid: integerBetween(30, 3600) },
  taxBps: { column: 'tax_bps', valid: integerBetween(0, 2500) },
  timeZone: { column: 'time_zone', valid: isTimeZone },
  closeoutHour: { column: 'closeout_hour', valid: integerBetween(0, 23) },
  roundsPaymentGuid: { column: 'rounds_payment_guid', valid: isPaymentGuid },
  posRoute: { column: 'pos_route', valid: (value) => posRoutes.includes(value) },
  tabsEnabled: { column: 'tabs_enabled', valid: isBoolean },
  tabHold: { column: 'tab_hold', valid: integerBetween(2000, maxTabHold) },
  tabCloseHour: { column: 'tab_close_hour', valid: integerBetween(0, 23) },
  tabGraceMinutes: { column: 'tab_grace_minutes', valid: integerBetween(0, 180) },
  // Preferences: how this bar runs. Each is enforced here, not only in the app.
  idCheck: { column: 'id_check', valid: (value) => ['bartender', 'door'].includes(value) },
  roundsEnabled: { column: 'rounds_enabled', valid: isBoolean },
  tabSelfOrder: { column: 'tab_self_order', valid: isBoolean },
  tabSavedCards: { column: 'tab_saved_cards', valid: isBoolean },
  walkoutClose: { column: 'walkout_close', valid: isBoolean },
  pickupScan: { column: 'pickup_scan', valid: isBoolean },
  allowTransfers: { column: 'allow_transfers', valid: isBoolean },
  maxOpenRounds: { column: 'max_open_rounds', valid: integerBetween(1, 5) },
  barSeats: { column: 'bar_seats', valid: integerBetween(0, 60) },
  tables: { column: 'table_count', valid: integerBetween(0, 60) },
  // "Rounds to claim" order (src/claim-ranking.mjs).
  claimRanking: { column: 'claim_ranking', valid: (value) => ['smart', 'fifo'].includes(value) },
  vipHeadStart: { column: 'vip_head_start', valid: integerBetween(0, rankingLimits.vipHeadStart) },
  tipHeadStart: { column: 'tip_head_start', valid: integerBetween(0, rankingLimits.tipHeadStart) },
  bigTipBps: { column: 'big_tip_bps', valid: integerBetween(...rankingLimits.bigTipBps) },
});
const encodeConfig = (value) => (typeof value === 'boolean' ? Number(value) : value);
// Toast has no preparation times: estimates by category, editable by the manager, always labelled estimated.
const prepDefaults = Object.freeze({ Cocktails: 180, Boilermakers: 60, Draft: 45, Cans: 20, Wine: 45, Whiskey: 30 });
const reverifyInterval = 5 * 60 * 1000;
const verifiedReverifyInterval = 60 * 60 * 1000;
// Failures of the Toast connection itself (not of one night's data): the background re-check pauses for at least a minute,
// or as long as Toast's Retry-After asks.
const toastOutages = new Set(['toast_rate_limit', 'toast_outcome_unknown', 'toast_credentials']);
const toastPauseMs = 60 * 1000;
const closedOutStates = new Set(['entered', 'verified', 'discrepancy', 'waived']);
// Characters that draw nothing on their own: spaces, default-ignorables (Hangul fillers, CGJ, variation selectors), marks, braille blank.
const blankLooking = /[\s\p{Default_Ignorable_Code_Point}\p{M}\u2800]/gu;
// Text must be well-formed (no lone surrogates), free of private-use glyphs, and, if not empty, show at least one visible character.
const readableText = (value) => value.isWellFormed() && !/\p{Co}/u.test(value) && (value.trim() === '' || value.replace(blankLooking, '').length > 0);
const blockedOrder = ['hidden_on_pos', 'variable_price', 'time_based_price', 'required_modifiers', 'priced_modifiers', 'tax_rate_differs'];
const issueReasons = new Set(['customer_absent', 'item_unavailable', 'unable_to_serve']);
const backoff =(attempt) => Math.min(60_000, 1000 * 2 ** Math.min(6, attempt - 1)) + Math.floor(Math.random() * 250);
import { centsAtRate } from './money.mjs';
const activePayments = new Set(['capture_requested', 'capture_outcome_unknown', 'capture_confirmed']);
const auditInterval = 10 * 60_000;
const centsText = (cents) => `$${(cents / 100).toFixed(2)}`;
// A hand-off can be undone until its night ends, with no clock (user, 2026-12-11; it was 2 minutes). See #nightOver.

// Permissions a manager can give a bartender (staff_grants). Limits apply to refunds only.
const grantNames = Object.freeze(['refund', 'eighty_six', 'undo_others', 'history_all']);
const neverCharged = "'authorization_failed','authorization_expired','voided','capture_failed','void_failed'";
const disputeWords = Object.freeze({ wrong_drink: 'wrong drink', never_got: 'never got it', charged_twice: 'charged twice', other: 'something else' });
const outcomeWords = Object.freeze({ refunded: 'refunded', remade: 'your drink is being remade', no_action: 'no change was made' });
const capturedPayments = new Set(['capture_confirmed', 'partially_refunded', 'fully_refunded', 'refund_requested', 'refund_outcome_unknown']);

// The iPhone app's notification sounds, by notice kind (files in ios-app/ios/App/App, made by scripts/notification-sounds.mjs).
const noticeSounds = { claimed: 'making.wav', ready: 'ready.wav' };

export class DomainError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'DomainError';
    this.status = status;
    this.code = code;
  }
}

function requireCondition(allowed, status, code, message) {
  if (!allowed) throw new DomainError(status, code, message);
}

function requireActor(actor, staff, ...roles) {
  requireCondition(actor && typeof actor.id === 'string' && actor.id && typeof actor.venueId === 'string' && actor.venueId,
    401, 'session_required', 'An authenticated session is required.');
  requireCondition(roles.includes(actor.role) && (actor.role !== 'bartender' || staff.isBartender(actor.venueId, actor.id)),
    403, 'forbidden', 'This role cannot perform that action.');
}

function expectInput(value) {
  requireCondition(value && typeof value === 'object' && !Array.isArray(value), 400, 'invalid_request', 'A request object is required.');
}

function expectKey(key) {
  requireCondition(typeof key === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(key),
    400, 'invalid_operation_key', 'A stable operation key is required.');
}

function expectVersion(order, version) {
  requireCondition(Number.isSafeInteger(version) && version > 0, 400, 'invalid_version', 'An order version is required.');
  requireCondition(order.version === version, 409, 'stale_version', 'The order changed. Refresh it and try again.');
}

function expectEligible(eligible) {
  requireCondition(eligible === true, 422, 'eligibility_required', 'Confirm the guest and resolve service eligibility first.');
}

function guestNames(request) {
  // Hidden characters are refused, except the joiners and direction marks real names and emoji need (ZWNJ, ZWJ, LRM, RLM, emoji tags).
  const hidden = /(?![\u200C\u200D\u200E\u200F\u{E0020}-\u{E007F}])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
  const plainName = (value, max) => typeof value === 'string' && value.trim().length <= max && !hidden.test(value) && readableText(value);
  const split = request.firstName !== undefined || request.lastName !== undefined;
  const firstName = request.firstName ?? '';
  const lastName = request.lastName ?? '';
  requireCondition(!split || (request.customerName === undefined && plainName(firstName, 40) && plainName(lastName, 40)),
    422, 'invalid_customer_name', 'Enter a first and last name of up to 40 characters each, without hidden formatting characters.');
  const customerName = split ? [firstName.trim(), lastName.trim()].filter(Boolean).join(' ') : request.customerName === undefined ? 'Guest' : request.customerName;
  // A split name was checked per field above (40 + space + 40 can reach 81); a single customerName keeps its 80 cap.
  requireCondition(typeof customerName === 'string' && (split || customerName.trim().length <= 80) && !hidden.test(customerName) && readableText(customerName),
    422, 'invalid_customer_name', 'Enter a customer name of up to 80 characters.');
  return { customerName: customerName.trim() || 'Guest', firstName: firstName.trim(), lastName: lastName.trim() };
}

// How the guest pays: a one-time token from the provider's own secure field (Square Web Payments SDK). Never card data.
function paymentChoice(payment) {
  requireCondition(payment === undefined || (payment && typeof payment === 'object' && !Array.isArray(payment)
    && paymentMethods.includes(payment.method)
    && (payment.sourceId === undefined || (typeof payment.sourceId === 'string' && /^[A-Za-z0-9:_.-]{1,512}$/.test(payment.sourceId)))),
  422, 'invalid_payment', 'Choose a payment method and try again.');
  return payment && { method: payment.method, ...(payment.sourceId ? { sourceId: payment.sourceId } : {}) };
}

function checkoutDetails(request) {
  expectInput(request);
  const { items, tipBps, idempotencyKey } = request;
  requireCondition(Array.isArray(items) && items.length > 0 && items.length <= 20,
    422, 'invalid_items', 'Select between 1 and 20 menu items.');
  requireCondition(Number.isSafeInteger(tipBps) && tipBps >= 0 && tipBps <= 10000,
    422, 'invalid_tip', 'Gratuity must be between 0 and 100 percent.');
  const { customerName, firstName, lastName } = guestNames(request);
  expectKey(idempotencyKey);
  let count = 0;
  const selections = items.map((item) => {
    expectInput(item);
    const { itemId, quantity } = item;
    const modifier = item.modifier === '' ? null : item.modifier ?? null;
    requireCondition(typeof itemId === 'string' && Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 20,
      422, 'invalid_quantity', 'Select valid menu items and quantities.');
    requireCondition(modifier === null || (typeof modifier === 'string' && modifier.length <= 100),
      422, 'invalid_modifier', 'Select an available option for this item.');
    count += quantity;
    return { itemId, quantity, modifier };
  });
  requireCondition(count <= 20, 422, 'invalid_quantity', 'A round can contain at most 20 drinks.');
  // The total the guest reviewed, if the client sends it: a price or tax change in between refuses the order instead of charging a surprise.
  const { expectedTotal } = request;
  requireCondition(expectedTotal === undefined || (Number.isSafeInteger(expectedTotal) && expectedTotal >= 0), 422, 'invalid_request', 'The reviewed total is invalid.');
  return { idempotencyKey, selections, customerName, firstName, lastName, tipBps, expectedTotal, payment: paymentChoice(request.payment) };
}

export const paymentMethods = ['card', 'apple_pay', 'google_pay', 'simulated'];

// The most of a comp a round can use: off the drinks, never leaving a charge under $1.00 (spec §5).
export const minimumCharge = 100;
// Splits a comp across a round's drinks in proportion to price, by largest remainder (ties to the earlier drink), so the
// shares are whole cents and add up to the comp exactly.
export function compShares(prices, comp) {
  const subtotal = prices.reduce((sum, price) => sum + price, 0);
  if (!comp || !subtotal) return prices.map(() => 0);
  const shares = prices.map((price) => Math.floor(comp * price / subtotal));
  let left = comp - shares.reduce((sum, share) => sum + share, 0);
  const order = prices.map((price, index) => [(comp * price) % subtotal, index]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, index] of order) { if (!left) break; shares[index] += 1; left -= 1; }
  return shares;
}

export function compFor(subtotal, taxBps, tip, fee, available) {
  let comp = Math.max(0, Math.min(available, subtotal));
  while (comp > 0 && subtotal - comp + centsAtRate(subtotal - comp, taxBps) + tip + fee < minimumCharge) comp -= 1;
  return comp;
}

function priceCheckout(selections, tipBps, lookup, taxBps, compAvailable = 0) {
  const lines = selections.flatMap(({ itemId, quantity, modifier }) => {
    const item = lookup(itemId);
    requireCondition(item?.available, 422, 'item_unavailable', 'A selected item is unavailable.');
    requireCondition(modifier === null ? !item.requiredModifier : item.modifiers.includes(modifier),
      422, 'invalid_modifier', `Select an available option for ${item.name}.`);
    return Array.from({ length: quantity }, () => ({ ...item, modifier }));
  });
  const subtotal = lines.reduce((sum, item) => sum + item.price, 0);
  // Free drinks alone would charge only the Rounds fee; a mispriced import must not build an order no provider can take.
  requireCondition(subtotal > 0, 422, 'nothing_to_charge', 'Add a drink with a price. Free items cannot be ordered on their own.');
  requireCondition(subtotal <= maxSubtotal, 422, 'order_too_large', 'This round is larger than Rounds accepts. Order it at the bar.');
  // The tip is on the drinks' full price (the bartender made them all); tax is on what the guest pays for them.
  const tip = centsAtRate(subtotal, tipBps);
  const comp = compFor(subtotal, taxBps, tip, pricing.customerFee, compAvailable);
  const tax = centsAtRate(subtotal - comp, taxBps);
  return { lines, money: { subtotal, ...(comp > 0 && { comp }), taxBps, tax, tip, customerFee: pricing.customerFee, merchantFee: pricing.merchantFee,
    total: subtotal - comp + tax + tip + pricing.customerFee } };
}

function paymentPostings(kind, money, amount) {
  if (kind === 'refund') return { provider_clearing: -amount, refunds_unallocated: amount };
  return { provider_clearing: money.total, merchant_sales: -(money.subtotal - (money.comp ?? 0) - money.merchantFee),
    merchant_tax: -money.tax, merchant_tips: -money.tip, rounds_customer_fee: -money.customerFee,
    rounds_merchant_fee: -money.merchantFee };
}

export class RoundsService {
  #db;
  #toast;
  // A Toast connection reads one restaurant. When set, only this bar may use it (ROUNDS_TOAST_VENUE; required with live Toast).
  #toastVenue = null;
  // Rounds Black is experimental and off unless a demo switches it on (AGENTS.md). Recognition is display only.
  #black = null;
  #staff;
  // Big-tip recognition is off unless switched on. Like Black it is display only: it flags the order for guest and bartender.
  #bigTip = null;
  #closed = false;
  // Web Push transport for the bar-close notice: { fetchImpl, subject } or null (demo, tests and local runs send nothing).
  #push = null;
  // APNs transport for the iPhone app: { send(token, payload, options), close() } (src/apns.mjs), or null.
  #apns = null;
  #noticeKick = null;
  #noticeRun = null;
  // In-process: a second attempt on a key joins the running one instead of calling the provider again.
  #inflight = new Map();

  // readOnly: for the bridge CLI. No migrations, no seeding, no provider simulator; any write attempt fails in SQLite.
  // staff: { isBartender(venueId, id) }, who may own and work orders. Defaults to the local Bartender A and B.
  constructor({ dbPath, providerPath, toast = null, toastVenue = null, readOnly = false, black = null, bigTip = null, staff = localStaff,
    payments = (simulator) => new SimulatorPayments(simulator), push = null, apns = null,
    holdLimits = { perHour: maxHoldsPerHour, declinesPerHour: maxDeclinesPerHour } }) {
    this.#staff = staff;
    this.#holdLimits = holdLimits;
    if (push) {
      if (typeof push.fetchImpl !== 'function' || !/^(https:\/\/|mailto:)/.test(push.subject ?? '')) throw new Error('Web Push needs a fetch function and an https: or mailto: subject');
      this.#push = { fetchImpl: push.fetchImpl, subject: push.subject };
    }
    if (apns) {
      if (typeof apns.send !== 'function') throw new Error('APNs needs a send function');
      this.#apns = apns;
    }
    if (black) {
      if (!Number.isSafeInteger(black.minTipBps) || black.minTipBps < 0 || black.minTipBps > 10000) throw new Error('Rounds Black needs a minimum tip between 0 and 10000 basis points');
      this.#black = { minTipBps: black.minTipBps };
    }
    if (bigTip) {
      if (!Number.isSafeInteger(bigTip.minTipBps) || bigTip.minTipBps < 0 || bigTip.minTipBps > 10000) throw new Error('Big-tip recognition needs a minimum tip between 0 and 10000 basis points');
      this.#bigTip = { minTipBps: bigTip.minTipBps };
    }
    if (dbPath !== ':memory:' && resolve(dbPath).toLowerCase() === resolve(providerPath).toLowerCase()) {
      throw new Error('App and simulator must use separate databases');
    }
    if (readOnly) {
      this.#db = openRoundsDbReadOnly(dbPath);
      this.simulator = null;
      this.payments = null;
      this.#toast = toast;
      return;
    }
    this.#db = openRoundsDb(dbPath);
    try {
      this.simulator = new ProviderSimulator(providerPath);
      this.payments = payments(this.simulator);
      if (this.payments.kind !== 'simulator') this.simulator.usePaymentsElsewhere();
    } catch (error) {
      this.simulator?.close();
      this.#db.close();
      throw error;
    }
    this.#toast = toast;
    this.#toastVenue = toastVenue;
    // Settings kept under a renamed bar's old id move to its new one (src/venues.mjs). History stays where it was written.
    transaction(this.#db, () => moveRenamedVenues(this.#db, ['venue_config', 'push_subscriptions', 'apns_devices']));
    for (const venue of venueList) this.#seedCatalog(venue.id, starterCatalog(venue.menu));
  }

  // A bar's first menu, until a POS menu is published. Stored with source 'prototype' (the schema's word for "not from
  // the POS"), so a Toast publish retires it as before.
  #seedCatalog(venueId, items) {
    transaction(this.#db, () => {
      if (this.#db.prepare('SELECT 1 FROM catalog_items WHERE venue_id = ? LIMIT 1').get(venueId)) return;
      const insert = this.#db.prepare(`INSERT INTO catalog_items(venue_id, item_id, external_id, source, position, name, description,
        category, menu_group, price, prep_seconds, prep_source, modifiers, required_modifier, enabled)
        VALUES (?, ?, NULL, 'prototype', ?, ?, ?, ?, 'House', ?, ?, 'estimated', ?, ?, 1)`);
      items.forEach((item, index) => insert.run(venueId, item.id, index, item.name, item.description ?? '', item.category,
        item.price, item.prepSeconds, JSON.stringify(item.modifiers), Number(Boolean(item.requiredModifier))));
    });
  }

  #refuseKeyFromAnotherBar(table, column, venueId, key) {
    const elsewhere = this.#db.prepare(`SELECT venue_id FROM ${table} WHERE ${column} = ? AND venue_id <> ? LIMIT 1`).get(key, venueId);
    requireCondition(!elsewhere, 409, 'wrong_bar', 'This was started at another bar. Open that bar in Rounds to finish it.');
  }

  #hasMenu(venueId) {
    return Boolean(this.#db.prepare('SELECT 1 FROM catalog_items WHERE venue_id = ? AND enabled = 1 LIMIT 1').get(venueId));
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#noticeKick) clearImmediate(this.#noticeKick);
    this.#apns?.close?.();
    this.payments?.close?.();
    this.simulator?.close();
    this.#db.close();
  }

  #availability(venueId) {
    return new Map(this.#db.prepare('SELECT item_id, available FROM item_availability WHERE venue_id = ?')
      .all(venueId).map((row) => [row.item_id, Boolean(row.available)]));
  }

  catalog(venueId) {
    const overrides = this.#availability(venueId);
    return this.#db.prepare('SELECT * FROM catalog_items WHERE venue_id = ? AND enabled = 1 ORDER BY position, item_id').all(venueId)
      .map((row) => ({ id: row.item_id, name: row.name, description: row.description, category: row.category, price: row.price,
        prepSeconds: row.prep_seconds, available: overrides.get(row.item_id) ?? true, modifiers: JSON.parse(row.modifiers),
        requiredModifier: Boolean(row.required_modifier), source: row.source, externalId: row.external_id,
        popular: !row.required_modifier ? popularity(row.name) : null }));
  }

  #venueItem(venueId, itemId) {
    return typeof itemId === 'string' ? this.catalog(venueId).find((item) => item.id === itemId) : undefined;
  }

  setItemAvailability(actor, request) {
    requireActor(actor, this.#staff, 'manager', 'bartender');
    requireCondition(actor.role === 'manager' || this.#grant(actor, 'eighty_six'), 403, 'forbidden',
      'Taking a drink off the menu needs a manager, or a manager’s permission.');
    expectInput(request);
    const { itemId, available } = request;
    requireCondition(typeof available === 'boolean', 422, 'invalid_availability', 'Availability must be true or false.');
    requireCondition(this.#venueItem(actor.venueId, itemId), 404, 'item_not_found', 'That menu item does not exist.');
    transaction(this.#db, () => {
      this.#db.prepare(`INSERT INTO item_availability(venue_id, item_id, available, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(venue_id, item_id) DO UPDATE SET available = excluded.available, updated_at = excluded.updated_at`)
        .run(actor.venueId, itemId, Number(available), Date.now());
      this.#event(actor.venueId, null, 'item_availability_updated', actor.id, null, { itemId, available });
    });
    return this.catalog(actor.venueId);
  }

  config(venueId) {
    const row = this.#db.prepare('SELECT * FROM venue_config WHERE venue_id = ?').get(venueId);
    return { name: venues[venueId] ?? venueId,
      paused: Boolean(row?.paused), rushMode: Boolean(row?.rush_mode), posOffline: Boolean(row?.pos_offline),
      captureFailure: Boolean(row?.capture_failure), capacitySeconds: row?.capacity_seconds ?? 180, ...pricing,
      taxBps: row?.tax_bps ?? pricing.taxBps, posRoute: row?.pos_route ?? 'simulator', timeZone: row?.time_zone ?? venueInfo(venueId)?.timeZone ?? 'America/New_York',
      closeoutHour: row?.closeout_hour ?? 4, roundsPaymentGuid: row?.rounds_payment_guid ?? null, black: this.#black ? { ...this.#black } : null,
      bigTip: this.#bigTip ? { ...this.#bigTip } : null,
      tabsEnabled: row ? Boolean(row.tabs_enabled) : true, tabHold: row?.tab_hold ?? 6000, tabCloseHour: row?.tab_close_hour ?? 2,
      tabGraceMinutes: row?.tab_grace_minutes ?? 60,
      idCheck: row?.id_check ?? 'bartender', roundsEnabled: row ? Boolean(row.rounds_enabled) : true,
      tabSelfOrder: row ? Boolean(row.tab_self_order) : true, tabSavedCards: row ? Boolean(row.tab_saved_cards) : true,
      walkoutClose: row ? Boolean(row.walkout_close) : true, pickupScan: Boolean(row?.pickup_scan),
      claimRanking: row?.claim_ranking ?? rankingDefaults.claimRanking, vipHeadStart: row?.vip_head_start ?? rankingDefaults.vipHeadStart,
      tipHeadStart: row?.tip_head_start ?? rankingDefaults.tipHeadStart, bigTipBps: row?.big_tip_bps ?? rankingDefaults.bigTipBps,
      allowTransfers: row ? Boolean(row.allow_transfers) : true, maxOpenRounds: row?.max_open_rounds ?? 3,
      barSeats: row?.bar_seats ?? 0, tables: row?.table_count ?? 0 };
  }

  // The bartender's ID box, unless the bar checks IDs at the door or with wristbands (Preferences). Returns what the event records.
  #eligibility(venueId, eligible) {
    if (this.config(venueId).idCheck === 'door') return 'door';
    expectEligible(eligible);
    return true;
  }

  // A seat or table this bar has. A code for one it no longer has (a reprinted bar) is ignored, not refused.
  #spot(value, config) {
    if (value === undefined || value === null) return null;
    const match = typeof value === 'string' && spotPattern.exec(value);
    requireCondition(match, 422, 'invalid_spot', 'That seat or table code isn’t valid.');
    return Number(match[2]) <= (match[1] === 'bar' ? config.barSeats : config.tables) ? value : null;
  }

  // Menu source: import from Toast into a reviewable diff, publish on approval, enable drinks one by one.
  #catalogRows(venueId) {
    return this.#db.prepare('SELECT * FROM catalog_items WHERE venue_id = ? ORDER BY position, item_id').all(venueId);
  }

  menuSource(actor) {
    requireActor(actor, this.#staff, 'manager');
    const rows = this.#catalogRows(actor.venueId);
    const source = rows.some((row) => row.source === 'toast') ? 'toast' : 'prototype';
    const overrides = this.#availability(actor.venueId);
    const imports = this.#db.prepare(`SELECT MAX(created_at) AS imported, MAX(published_at) AS published FROM catalog_imports WHERE venue_id = ?`)
      .get(actor.venueId);
    const pending = this.#db.prepare(`SELECT id, diff FROM catalog_imports WHERE venue_id = ? AND state = 'pending_review'
      ORDER BY created_at DESC LIMIT 1`).get(actor.venueId);
    // Toast's business day as last published, where Rounds differs (a publish during a busy night defers it).
    const published = this.#db.prepare(`SELECT diff FROM catalog_imports WHERE venue_id = ? AND state = 'published'
      ORDER BY published_at DESC LIMIT 1`).get(actor.venueId);
    const toastDay = published ? JSON.parse(published.diff).config ?? {} : {};
    const current = this.config(actor.venueId);
    const businessDayMismatch = ['timeZone', 'closeoutHour'].filter((key) => toastDay[key] !== null && toastDay[key] !== undefined && toastDay[key] !== current[key])
      .map((key) => ({ setting: key, toast: toastDay[key], rounds: current[key] }));
    return { source, lastImportAt: imports.imported ?? null, lastPublishedAt: imports.published ?? null, businessDayMismatch,
      pendingImport: pending ? { id: pending.id, diff: JSON.parse(pending.diff) } : null,
      items: rows.filter((row) => row.source === source).map((row) => ({ itemId: row.item_id, externalId: row.external_id, name: row.name,
        category: row.category, menu: row.menu_group, price: row.price, enabled: Boolean(row.enabled), available: overrides.get(row.item_id) ?? true,
        blockedReason: row.blocked_reason, prepSeconds: row.prep_seconds, prepSource: row.prep_source, catalogVersion: row.catalog_version })) };
  }

  async #fromToast(read) {
    try {
      return await read();
    } catch (error) {
      if (error instanceof BridgeError) {
        const failure = new DomainError(502, `toast_${error.code}`, error.message);
        // Toast's Retry-After, for the background re-check (review item d).
        if (Number.isFinite(error.retryAfterMs)) failure.retryAfterMs = error.retryAfterMs;
        throw failure;
      }
      throw error;
    }
  }

  // The Toast connection, for a bar allowed to use it (see #toastVenue); otherwise null.
  #toastAt(venueId) {
    return this.#toast && (!this.#toastVenue || venueId === this.#toastVenue) ? this.#toast : null;
  }

  // Reads Toast (menu, restaurant settings, payment types) and maps items; no writes.
  async #readToastMenu(venueId) {
    const toast = this.#toastAt(venueId);
    requireCondition(toast, 409, 'toast_unavailable', 'No Toast connection is configured for this bar.');
    const items = await this.#fromToast(() => toast.fetchMenu());
    const settings = await this.#fromToast(() => toast.readConfig());
    const paymentTypes = await this.#fromToast(() => toast.listOtherPaymentTypes());
    const taxCounts = new Map();
    for (const item of items) taxCounts.set(item.taxRateGuids.join(','), (taxCounts.get(item.taxRateGuids.join(',')) ?? 0) + 1);
    const standardTax = [...taxCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const imported = items.map((item) => {
      const reasons = new Set();
      if (item.onPos === false) reasons.add('hidden_on_pos');
      if (item.price === null || ['SIZE_PRICE', 'OPEN_PRICE'].includes(item.pricingStrategy)) reasons.add('variable_price');
      if (item.pricingStrategy === 'TIME_SPECIFIC_PRICE') reasons.add('time_based_price');
      if (item.hasRequiredModifiers) reasons.add('required_modifiers');
      if (item.hasPricedModifiers) reasons.add('priced_modifiers');
      if (item.taxRateGuids.join(',') !== standardTax) reasons.add('tax_rate_differs');
      return { externalId: item.externalId, name: item.name, description: item.description, group: item.group, menu: item.menu,
        price: item.price, blockedReason: blockedOrder.find((reason) => reasons.has(reason)) ?? null };
    });
    const rounds = paymentTypes?.filter((type) => type.name.trim().toLowerCase() === 'rounds') ?? [];
    const config = { timeZone: settings?.timeZone ?? null, closeoutHour: settings?.closeoutHour ?? null,
      roundsPaymentGuid: rounds.length === 1 ? rounds[0].guid : null };
    return { imported, config };
  }

  #importDiff(venueId, imported, config) {
    const existing = new Map(this.#catalogRows(venueId).filter((row) => row.source === 'toast').map((row) => [row.external_id, row]));
    const seen = new Set(imported.map((item) => item.externalId));
    const fields = [['name', 'name'], ['price', 'price'], ['description', 'description'], ['group', 'category'], ['menu', 'menu_group'],
      ['blockedReason', 'blocked_reason']];
    const diff = { added: [], removed: [], changed: [], config,
      blocked: imported.filter((item) => item.blockedReason).map(({ externalId, name, blockedReason }) => ({ externalId, name, reason: blockedReason })) };
    for (const item of imported) {
      const row = existing.get(item.externalId);
      if (!row) { diff.added.push({ externalId: item.externalId, name: item.name, price: item.price }); continue; }
      for (const [field, column] of fields) {
        if (item[field] !== row[column]) diff.changed.push({ externalId: item.externalId, name: item.name, field, from: row[column], to: item[field] });
      }
    }
    for (const row of existing.values()) if (!seen.has(row.external_id)) diff.removed.push({ externalId: row.external_id, name: row.name });
    return diff;
  }

  // Dry run for the bridge CLI: the diff an import would produce, without recording an import.
  async previewMenuImport(actor) {
    requireActor(actor, this.#staff, 'manager');
    const { imported, config } = await this.#readToastMenu(actor.venueId);
    return { diff: this.#importDiff(actor.venueId, imported, config), stored: false };
  }

  async importMenu(actor) {
    requireActor(actor, this.#staff, 'manager');
    const { imported, config } = await this.#readToastMenu(actor.venueId);
    return transaction(this.#db, () => {
      const diff = this.#importDiff(actor.venueId, imported, config);
      this.#db.prepare(`UPDATE catalog_imports SET state = 'rejected' WHERE venue_id = ? AND state = 'pending_review'`).run(actor.venueId);
      const id = randomUUID();
      this.#db.prepare(`INSERT INTO catalog_imports(id, venue_id, created_at, created_by, state, diff, items)
        VALUES (?, ?, ?, ?, 'pending_review', ?, ?)`).run(id, actor.venueId, Date.now(), actor.id, JSON.stringify(diff), JSON.stringify(imported));
      this.#event(actor.venueId, null, 'menu_import_created', actor.id, null,
        { importId: id, added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length, blocked: diff.blocked.length });
      return { id, diff };
    });
  }

  publishMenuImport(actor, importId) {
    requireActor(actor, this.#staff, 'manager');
    transaction(this.#db, () => {
      const entry = typeof importId === 'string' && this.#db.prepare('SELECT * FROM catalog_imports WHERE id = ?').get(importId);
      requireCondition(entry && entry.venue_id === actor.venueId, 404, 'import_not_found', 'That menu import does not exist.');
      requireCondition(entry.state === 'pending_review', 409, 'import_not_pending', 'This menu import was already published or replaced.');
      const items = JSON.parse(entry.items);
      const existing = new Map(this.#catalogRows(actor.venueId).filter((row) => row.source === 'toast').map((row) => [row.external_id, row]));
      const insert = this.#db.prepare(`INSERT INTO catalog_items(venue_id, item_id, external_id, source, position, name, description, category,
        menu_group, price, prep_seconds, prep_source, enabled, blocked_reason) VALUES (?, ?, ?, 'toast', ?, ?, ?, ?, ?, ?, ?, 'estimated', 0, ?)`);
      const update = this.#db.prepare(`UPDATE catalog_items SET position = ?, name = ?, description = ?, category = ?, menu_group = ?,
        price = ?, blocked_reason = ?, enabled = ?, catalog_version = catalog_version + ? WHERE venue_id = ? AND item_id = ?`);
      items.forEach((item, index) => {
        const row = existing.get(item.externalId);
        if (!row) {
          insert.run(actor.venueId, item.externalId, item.externalId, index, item.name, item.description, item.group, item.menu, item.price,
            prepDefaults[item.group] ?? 90, item.blockedReason);
          return;
        }
        const changed = row.name !== item.name || row.price !== item.price || row.description !== item.description ||
          row.category !== item.group || row.menu_group !== item.menu || row.blocked_reason !== item.blockedReason;
        const enabled = row.enabled && !item.blockedReason && item.price !== null ? 1 : 0;
        update.run(index, item.name, item.description, item.group, item.menu, item.price, item.blockedReason, enabled, Number(changed),
          actor.venueId, row.item_id);
      });
      const kept = new Set(items.map((item) => item.externalId));
      for (const row of existing.values()) {
        if (!kept.has(row.external_id)) this.#db.prepare('DELETE FROM catalog_items WHERE venue_id = ? AND item_id = ?').run(actor.venueId, row.item_id);
      }
      this.#db.prepare(`UPDATE catalog_items SET enabled = 0 WHERE venue_id = ? AND source = 'prototype'`).run(actor.venueId);
      const { config } = JSON.parse(entry.diff);
      const current = this.config(actor.venueId);
      const busy = this.#nightBusy(actor.venueId, current);
      // Toast's business-day settings wait for a quiet night, as a manager change would (see updateConfig).
      const deferred = Object.entries(config).filter(([key, value]) => busy && ['timeZone', 'closeoutHour'].includes(key) &&
        value !== null && value !== current[key]).map(([key]) => key);
      const settings = Object.entries(config).filter(([key, value]) => value !== null && configFields[key].valid(value) && !deferred.includes(key));
      if (settings.length) {
        this.#db.prepare('INSERT INTO venue_config(venue_id) VALUES (?) ON CONFLICT(venue_id) DO NOTHING').run(actor.venueId);
        this.#db.prepare(`UPDATE venue_config SET ${settings.map(([key]) => `${configFields[key].column} = ?`).join(', ')} WHERE venue_id = ?`)
          .run(...settings.map(([, value]) => value), actor.venueId);
      }
      this.#db.prepare(`UPDATE catalog_imports SET state = 'published', published_at = ? WHERE id = ?`).run(Date.now(), entry.id);
      this.#event(actor.venueId, null, 'menu_import_published', actor.id, null, { importId: entry.id, items: items.length, deferredSettings: deferred });
    });
    return this.catalog(actor.venueId);
  }

  // Tonight has rounds: an open order, or one already dated to the current business date.
  #nightBusy(venueId, config) {
    return Boolean(this.#db.prepare('SELECT 1 FROM orders WHERE venue_id = ? AND (closed_at IS NULL OR business_date = ?) LIMIT 1')
      .get(venueId, businessDate(Date.now(), config))) ||
      // An open tab becomes an order at close, on the route and business day it opened under.
      Boolean(this.#db.prepare(`SELECT 1 FROM tabs WHERE venue_id = ? AND state IN ('opening','open') LIMIT 1`).get(venueId));
  }

  #catalogRow(actor, itemId) {
    const row = typeof itemId === 'string' && this.#db.prepare('SELECT * FROM catalog_items WHERE venue_id = ? AND item_id = ?').get(actor.venueId, itemId);
    requireCondition(row, 404, 'item_not_found', 'That menu item does not exist.');
    return row;
  }

  setItemEnabled(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { itemId, enabled } = request;
    requireCondition(typeof enabled === 'boolean', 422, 'invalid_availability', 'Enabled must be true or false.');
    transaction(this.#db, () => {
      const row = this.#catalogRow(actor, itemId);
      if (enabled) {
        requireCondition(!row.blocked_reason && row.price !== null, 422, 'item_blocked', 'This item needs support Rounds does not have yet.');
        const retired = row.source === 'prototype' && this.#db.prepare(`SELECT 1 FROM catalog_items WHERE venue_id = ? AND source = 'toast' LIMIT 1`).get(actor.venueId);
        requireCondition(!retired, 422, 'item_blocked', 'This item is not on the Toast menu.');
      }
      this.#db.prepare('UPDATE catalog_items SET enabled = ? WHERE venue_id = ? AND item_id = ?').run(Number(enabled), actor.venueId, itemId);
      this.#event(actor.venueId, null, 'menu_item_enabled', actor.id, null, { itemId, enabled });
    });
    return this.catalog(actor.venueId);
  }

  setItemPrepSeconds(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { itemId, seconds } = request;
    requireCondition(integerBetween(10, 900)(seconds), 422, 'invalid_configuration', 'Preparation time must be 10 to 900 seconds.');
    transaction(this.#db, () => {
      this.#catalogRow(actor, itemId);
      this.#db.prepare(`UPDATE catalog_items SET prep_seconds = ?, prep_source = 'estimated' WHERE venue_id = ? AND item_id = ?`)
        .run(seconds, actor.venueId, itemId);
      this.#event(actor.venueId, null, 'menu_item_prep_updated', actor.id, null, { itemId, seconds });
    });
    return this.catalog(actor.venueId);
  }

  #order(id) { return this.#db.prepare('SELECT * FROM orders WHERE id = ?').get(id); }

  #scopedOrder(actor, id) {
    const row = typeof id === 'string' && this.#order(id);
    requireCondition(row && row.venue_id === actor.venueId && (actor.role !== 'customer' || row.customer_id === actor.id),
      404, 'order_not_found', 'Order not found.');
    return row;
  }

  #lines(orderId) {
    return this.#db.prepare('SELECT * FROM order_lines WHERE order_id = ? ORDER BY position').all(orderId);
  }

  #view(row, actor, lines = this.#lines(row.id), ranking = null) {
    const customerToken = actor.role === 'customer' && actor.id === row.customer_id &&
      ((row.payment_state === 'authorization_confirmed' && Date.now() < row.expires_at) ||
        (row.payment_state === 'capture_confirmed' && row.fulfillment === 'ready' && row.closed_at === null));
    // Guests see their own order, not the venue's POS, settlement or provider bookkeeping.
    const staff = actor.role !== 'customer';
    return { id: row.id, venueId: row.venue_id, customerId: row.customer_id, customerName: row.customer_name,
      firstName: row.customer_first_name, lastName: row.customer_last_name,
      items: lines.map((line) => ({ id: line.id, itemId: line.item_id, name: line.name,
        unitPrice: line.unit_price, quantity: 1, modifier: line.modifier, prepared: Boolean(line.prepared), externalItemId: line.external_item_id })),
      money: JSON.parse(row.money), payment: { state: row.payment_state, refunded: row.refunded, ...(staff && { providerId: row.provider_id }) },
      ownerId: row.owner_id, version: row.version, fulfillment: row.fulfillment,
      ...(staff && { pos: { state: row.pos_state, externalId: row.pos_external_id }, settlement: { state: row.settlement_state } }),
      word: row.word, color: colors[row.number % colors.length], number: row.number,
      ...(customerToken && { claimToken: row.claim_token }),
      ...(!staff && row.owner_id && { bartenderName: this.#bartenderName(row.venue_id, row.owner_id) }), createdAt: row.created_at, updatedAt: row.updated_at,
      expiresAt: row.expires_at, closedAt: row.closed_at, confirmed: row.confirmed_at !== null, dispute: this.#latestDispute(row.id),
      issue: row.service_issue ? (staff ? JSON.parse(row.service_issue) : { reason: JSON.parse(row.service_issue).reason }) : null, ...(staff && { businessDate: row.business_date, posRoute: row.pos_route, fromTab: row.tab_id !== null }),
      ...(this.#black && { recognition: JSON.parse(row.checkout_request).tipBps >= this.#black.minTipBps ? 'black' : 'standard' }),
      ...(this.#bigTip && { bigTip: JSON.parse(row.checkout_request).tipBps >= this.#bigTip.minTipBps }),
      ...(staff && this.#rankFields(row, ranking ?? this.#ranking(row.venue_id))) };
  }

  // The newest guest dispute on a round: the guest sees whether a manager is on it and the outcome, not the manager's note.
  #latestDispute(orderId) {
    const row = this.#db.prepare("SELECT state, kind, outcome FROM guest_disputes WHERE order_id = ? ORDER BY state = 'open' DESC, opened_at DESC LIMIT 1").get(orderId);
    return row ? { state: row.state, kind: row.kind, outcome: row.outcome } : null;
  }

  #rankFields(row, { vips, ranked }) {
    return { vip: vips.has(row.customer_id), ...(ranked.has(row.id) && { queue: ranked.get(row.id) }) };
  }

  refundsFor(actor, id) {
    requireActor(actor, this.#staff, 'manager');
    const order = this.#scopedOrder(actor, id);
    return this.#db.prepare(`SELECT * FROM payment_operations WHERE order_id = ? AND kind = 'refund' ORDER BY created_at`).all(order.id)
      .map((op) => {
        const params = JSON.parse(op.params);
        return { key: op.key, amount: params.amount, lineId: params.lineId ?? null, part: params.part ?? null, state: op.state, businessDate: op.business_date, createdAt: op.created_at };
      });
  }

  // Guest: every order of their own, newest first. Staff (polled every few seconds by every staff device): what is still
  // open, any order whose payment is still requested, unknown or failed to release (so it stays in front of staff however
  // old it is), and everything that changed in the last 18 hours (tonight, as listTabs). Older orders: orderHistory.
  listOrders(actor) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    const rows = actor.role === 'customer'
      ? this.#db.prepare('SELECT * FROM orders WHERE venue_id = ? AND customer_id = ? ORDER BY number DESC').all(actor.venueId, actor.id)
      : this.#db.prepare(`SELECT * FROM orders WHERE venue_id = ? AND (closed_at IS NULL OR updated_at >= ?
          OR payment_state IN (${unresolvedPayments}))
          ORDER BY number DESC`).all(actor.venueId, Date.now() - staffListWindow);
    return this.#views(rows, actor);
  }

  // Staff views only: every bartender's phone shows the same "Rounds to claim" order, worked out here (src/claim-ranking.mjs)
  // from all of this bar's waiting rounds, so a single order reads the same as it does in the list. Guests never see it.
  #ranking(venueId) {
    const vips = new Set(this.#db.prepare('SELECT customer_id FROM venue_vips WHERE venue_id = ?').all(venueId).map((row) => row.customer_id));
    const waiting = this.#db.prepare(`SELECT id, customer_id, created_at, checkout_request FROM orders WHERE venue_id = ? AND owner_id IS NULL
      AND closed_at IS NULL AND payment_state = 'authorization_confirmed' AND fulfillment = 'waiting'`).all(venueId);
    const ranked = rankWaiting(waiting.map((row) => ({ id: row.id, createdAt: row.created_at, tipBps: JSON.parse(row.checkout_request).tipBps ?? 0,
      vip: vips.has(row.customer_id) })), this.config(venueId));
    return { vips, ranked };
  }

  // A manager marks a guest who has ordered or opened a tab at this bar as a VIP here (head start in "Rounds to claim").
  // Undo a hand-off (the wrong guest got the round). Only the round's bartender (or a manager, or the undo_others grant),
  // the same night, before the guest confirms, with the capture confirmed and no refund, and before a close-out covers
  // it. Money is untouched: the round goes back to ready and a new event says who undid it and how long after.
  async unserve(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    expectInput(request);
    transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      expectVersion(order, request.version);
      requireCondition(order.fulfillment === 'served' && order.tab_id === null && order.closed_at !== null, 409, 'not_handed_off',
        'This round has not been handed off.');
      requireCondition(actor.role === 'manager' || order.owner_id === actor.id || this.#grant(actor, 'undo_others'), 403, 'not_your_round',
        'Only the bartender who handed it off, or a manager, can undo this.');
      requireCondition(order.confirmed_at === null, 409, 'guest_confirmed', 'The guest confirmed they got it, so the hand-off stands.');
      requireCondition(!this.#db.prepare('SELECT 1 FROM remakes WHERE order_id = ?').get(id), 409, 'remake_open',
        'A manager asked for this round to be remade, so the hand-off stands.');
      requireCondition(order.payment_state === 'capture_confirmed', 409, 'undo_blocked', 'A refund is on this round, so the hand-off stands.');
      // No clock (user, 2026-12-11): a hand-off can be undone until its night ends, when "served" goes to the bar's POS.
      const sent = this.#db.prepare("SELECT 1 FROM outbox WHERE order_id = ? AND type = 'pos_serve'").get(id);
      requireCondition(!sent && !this.#nightOver(order), 409, 'undo_window_closed',
        'That night is over and the bar’s POS has this round as served, so the hand-off stands. Ask a manager to sort it out.');
      // On an issued sheet (not yet entered) or already rung in.
      const counted = this.#db.prepare(`SELECT 1 FROM closeouts, json_each(closeouts.sheet, '$.orders') AS member
        WHERE closeouts.venue_id = ? AND closeouts.state != 'draft' AND member.value = ?`).get(order.venue_id, id)
        || this.#db.prepare("SELECT 1 FROM closeout_members WHERE venue_id = ? AND kind = 'sale' AND ref = ?").get(order.venue_id, id);
      requireCondition(!counted, 409, 'in_closeout', 'Tonight’s close-out already includes this round, so the hand-off stands.');
      const served = this.#db.prepare("SELECT actor_id FROM events WHERE order_id = ? AND type = 'round_served' ORDER BY id DESC LIMIT 1").get(id);
      this.#advance(order, { fulfillment: 'ready', closed_at: null }, 'round_unserved', actor.id,
        { servedBy: served?.actor_id ?? order.owner_id, servedAt: order.closed_at, secondsAfter: Math.round((Date.now() - order.closed_at) / 1000) });
    });
    return this.getOrder(actor, id);
  }

  // A hand-off's night is over once the bar's business date has moved past the one it was handed off on (the close-out hour).
  #nightOver(order) {
    const config = this.config(order.venue_id);
    return businessDate(order.closed_at, config) < businessDate(Date.now(), config);
  }

  // A served round's POS hand-off, once it can no longer be undone. Idempotent: one pos_serve per order.
  #sendServedToPos(order) {
    if (order.fulfillment !== 'served' || order.tab_id !== null || order.pos_route === 'toast_closeout') return;
    if (this.#db.prepare("SELECT 1 FROM outbox WHERE order_id = ? AND type = 'pos_serve'").get(order.id)) return;
    this.#enqueuePos(order, 'pos_serve', {});
  }

  // An order's timeline from the event journal. Bartenders read their own rounds; others need the history_all grant.
  orderEvents(actor, id) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    const order = this.#scopedOrder(actor, id);
    requireCondition(actor.role === 'manager' || order.owner_id === actor.id || this.#grant(actor, 'history_all'), 403, 'not_your_round',
      'This round’s history is for its bartender and managers.');
    return this.#db.prepare('SELECT * FROM events WHERE order_id = ? ORDER BY id').all(id)
      .map((row) => ({ type: row.type, actorId: row.actor_id, at: row.created_at, version: row.version, detail: JSON.parse(row.detail) }));
  }

  // Permissions, per bartender, set by a manager.
  #grant(actor, name) {
    return this.#db.prepare('SELECT * FROM staff_grants WHERE venue_id = ? AND user_id = ? AND grant_name = ?').get(actor.venueId, actor.id, name) ?? null;
  }

  #grants(venueId) {
    return this.#db.prepare('SELECT * FROM staff_grants WHERE venue_id = ? ORDER BY user_id, grant_name').all(venueId)
      .map((row) => ({ userId: row.user_id, grant: row.grant_name, perOrder: row.per_order, perShift: row.per_shift, setBy: row.set_by, setAt: row.set_at }));
  }

  grantsFor(actor) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    if (actor.role === 'manager') return Object.fromEntries(grantNames.map((name) => [name, { perOrder: null, perShift: null }]));
    return Object.fromEntries(this.#grants(actor.venueId).filter((row) => row.userId === actor.id)
      .map((row) => [row.grant, { perOrder: row.perOrder, perShift: row.perShift }]));
  }

  setGrant(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { userId, grant, on } = request;
    const perOrder = request.perOrder ?? null;
    const perShift = request.perShift ?? null;
    const limit = (value) => value === null || (Number.isSafeInteger(value) && value > 0 && value <= 10_000_000);
    requireCondition(grantNames.includes(grant) && typeof on === 'boolean' && limit(perOrder) && limit(perShift)
      && (grant === 'refund' || (perOrder === null && perShift === null)), 422, 'invalid_grant',
      'Choose a permission and on or off. Refund limits are whole cents.');
    requireCondition(typeof userId === 'string' && this.#staff.isBartender(actor.venueId, userId), 404, 'staff_not_found',
      'That person is not a bartender at this bar.');
    transaction(this.#db, () => {
      if (on) {
        this.#db.prepare(`INSERT INTO staff_grants(venue_id, user_id, grant_name, per_order, per_shift, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(venue_id, user_id, grant_name) DO UPDATE SET per_order = excluded.per_order, per_shift = excluded.per_shift,
            set_by = excluded.set_by, set_at = excluded.set_at`).run(actor.venueId, userId, grant, perOrder, perShift, actor.id, Date.now());
      } else {
        this.#db.prepare('DELETE FROM staff_grants WHERE venue_id = ? AND user_id = ? AND grant_name = ?').run(actor.venueId, userId, grant);
      }
      this.#event(actor.venueId, null, 'staff_grant_set', actor.id, null, { userId, grant, on, perOrder, perShift });
    });
    return this.#grants(actor.venueId);
  }

  // Someone removed from a bar's staff keeps no permissions there.
  forgetStaffGrants(venueId, userId) {
    this.#db.prepare('DELETE FROM staff_grants WHERE venue_id = ? AND user_id = ?').run(venueId, userId);
  }

  // Every undo in the last 7 days, for the manager to spot misuse (user, 2026-12-11: no clock on undo, so every one is logged
  // by bartender with specifics): an undone hand-off, a drink marked not made after it was made, and a drink taken off an
  // open tab. Each says who did it, to which round or tab, which drinks, who did the original action and how long before.
  #undos(venueId) {
    const since = Date.now() - 7 * 24 * 3600_000;
    const handoffs = this.#db.prepare(`SELECT events.*, orders.number, orders.word, orders.customer_name FROM events JOIN orders ON orders.id = events.order_id
      WHERE events.venue_id = ? AND events.type = 'round_unserved' AND events.created_at >= ? ORDER BY events.id DESC LIMIT 500`).all(venueId, since)
      .map((row) => {
        const detail = JSON.parse(row.detail);
        const drinks = this.#lines(row.order_id).map((line) => line.name);
        return { kind: 'handoff', orderId: row.order_id, orderNumber: row.number, word: row.word, guest: row.customer_name, drinks,
          actorId: row.actor_id, servedBy: detail.servedBy ?? null, originalBy: detail.servedBy ?? null, originalAt: detail.servedAt ?? null,
          secondsAfter: detail.secondsAfter ?? null, at: row.created_at };
      });
    const made = this.#db.prepare(`SELECT events.id, events.order_id, events.actor_id, events.created_at, orders.number, orders.word, orders.customer_name,
        order_lines.name AS drink,
        (SELECT json_object('by', before.actor_id, 'at', before.created_at) FROM events AS before WHERE before.order_id = events.order_id
          AND before.type = 'preparation_updated' AND before.id < events.id AND json_extract(before.detail, '$.prepared') = 1
          AND json_extract(before.detail, '$.itemId') = json_extract(events.detail, '$.itemId') ORDER BY before.id DESC LIMIT 1) AS original
      FROM events JOIN orders ON orders.id = events.order_id
      LEFT JOIN order_lines ON order_lines.id = json_extract(events.detail, '$.itemId')
      WHERE events.venue_id = ? AND events.type = 'preparation_updated' AND json_extract(events.detail, '$.prepared') = 0
        AND events.created_at >= ? ORDER BY events.id DESC LIMIT 500`).all(venueId, since)
      .map((row) => {
        const original = row.original ? JSON.parse(row.original) : null;
        return { kind: 'made', orderId: row.order_id, orderNumber: row.number, word: row.word, guest: row.customer_name, drinks: [row.drink ?? 'A drink'],
          actorId: row.actor_id, originalBy: original?.by ?? null, originalAt: original?.at ?? null,
          secondsAfter: original ? Math.round((row.created_at - original.at) / 1000) : null, at: row.created_at };
      });
    const tabs = this.#db.prepare(`SELECT events.actor_id, events.created_at, tabs.id AS tab_id, tabs.word, tabs.customer_name,
        tab_lines.name AS drink, tab_lines.unit_price, tab_lines.added_by, tab_lines.added_at, tab_lines.poured_by, tab_lines.poured_at
      FROM events JOIN tabs ON tabs.id = json_extract(events.detail, '$.tabId')
      LEFT JOIN tab_lines ON tab_lines.id = json_extract(events.detail, '$.lineId')
      WHERE events.venue_id = ? AND events.type = 'tab.drink_removed' AND events.created_at >= ? ORDER BY events.id DESC LIMIT 500`).all(venueId, since)
      .map((row) => {
        const originalAt = row.poured_at ?? row.added_at ?? null;
        return { kind: 'tab', tabId: row.tab_id, word: row.word, guest: row.customer_name, drinks: [row.drink ?? 'A drink'], cents: row.unit_price ?? null,
          actorId: row.actor_id, originalBy: row.poured_by ?? row.added_by ?? null, originalAt,
          secondsAfter: originalAt ? Math.round((row.created_at - originalAt) / 1000) : null, at: row.created_at };
      });
    const entries = [...handoffs, ...made, ...tabs].sort((a, b) => b.at - a.at);
    const byActor = {};
    for (const entry of entries) byActor[entry.actorId] = (byActor[entry.actorId] ?? 0) + 1;
    return { entries, byActor, since };
  }

  markVip(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { customerId, vip } = request;
    requireCondition(typeof customerId === 'string' && customerId.length > 0 && customerId.length <= 200 && typeof vip === 'boolean',
      422, 'invalid_vip', 'Say which guest and whether they are a VIP.');
    transaction(this.#db, () => {
      const guest = this.#db.prepare(`SELECT customer_name AS name FROM (SELECT customer_name, created_at FROM orders WHERE venue_id = ? AND customer_id = ?
        UNION ALL SELECT customer_name, created_at FROM tabs WHERE venue_id = ? AND customer_id = ?) ORDER BY created_at DESC LIMIT 1`)
        .get(actor.venueId, customerId, actor.venueId, customerId);
      requireCondition(guest, 404, 'guest_not_found', 'That guest has not ordered at this bar.');
      if (vip) {
        this.#db.prepare(`INSERT INTO venue_vips(venue_id, customer_id, name, marked_by, marked_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(venue_id, customer_id) DO UPDATE SET name = excluded.name`).run(actor.venueId, customerId, guest.name, actor.id, Date.now());
      } else {
        this.#db.prepare('DELETE FROM venue_vips WHERE venue_id = ? AND customer_id = ?').run(actor.venueId, customerId);
      }
      this.#event(actor.venueId, null, vip ? 'guest.vip_marked' : 'guest.vip_unmarked', actor.id, null, { customerId });
    });
    return { vips: this.#vips(actor.venueId) };
  }

  #vips(venueId) {
    return this.#db.prepare('SELECT customer_id, name, marked_at FROM venue_vips WHERE venue_id = ? ORDER BY name')
      .all(venueId).map((row) => ({ customerId: row.customer_id, name: row.name, markedAt: row.marked_at }));
  }

  // A manager's guest tools (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §2). Everything is read
  // and written at the manager's own bar only: another bar's rounds, tabs, notes and disputes are never found or shown.
  #guestAtBar(venueId, customerId) {
    requireCondition(typeof customerId === 'string' && customerId.length > 0 && customerId.length <= 200, 422, 'invalid_guest', 'Say which guest.');
    const guest = this.#db.prepare(`SELECT customer_name AS name FROM (SELECT customer_name, created_at FROM orders WHERE venue_id = ? AND customer_id = ?
      UNION ALL SELECT customer_name, created_at FROM tabs WHERE venue_id = ? AND customer_id = ?) ORDER BY created_at DESC LIMIT 1`)
      .get(venueId, customerId, venueId, customerId);
    requireCondition(guest, 404, 'guest_not_found', 'That guest has not ordered at this bar.');
    return guest;
  }

  #blocked(venueId, customerId) {
    return this.#db.prepare('SELECT reason, blocked_by, blocked_at FROM guest_blocks WHERE venue_id = ? AND customer_id = ?').get(venueId, customerId) ?? null;
  }

  // Search by code word, round number, last name or any part of the name. One row per guest, newest first.
  findGuests(actor, query) {
    requireActor(actor, this.#staff, 'manager');
    const text = typeof query === 'string' ? query.trim().replace(/^#/, '') : '';
    requireCondition(text.length >= 1 && text.length <= 60, 422, 'invalid_search', 'Type a code word, round number or name.');
    const like = `%${text.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    const number = /^\d{1,9}$/.test(text) ? Number(text) : -1;
    const rows = this.#db.prepare(`SELECT customer_id, customer_name, created_at FROM orders WHERE venue_id = ? AND (word LIKE ? ESCAPE '\\'
        OR customer_name LIKE ? ESCAPE '\\' OR customer_last_name LIKE ? ESCAPE '\\' OR number = ?)
      UNION ALL SELECT customer_id, customer_name, created_at FROM tabs WHERE venue_id = ? AND (word LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\')
      ORDER BY created_at DESC LIMIT 400`).all(actor.venueId, like, like, like, number, actor.venueId, like, like);
    const vips = new Set(this.#vips(actor.venueId).map((vip) => vip.customerId));
    const guests = new Map();
    for (const row of rows) {
      if (guests.has(row.customer_id) || guests.size >= 20) continue;
      const counts = this.#db.prepare(`SELECT (SELECT COUNT(*) FROM orders WHERE venue_id = ? AND customer_id = ?) AS rounds,
        (SELECT COUNT(*) FROM guest_disputes WHERE venue_id = ? AND customer_id = ? AND state = 'open') AS open`)
        .get(actor.venueId, row.customer_id, actor.venueId, row.customer_id);
      guests.set(row.customer_id, { customerId: row.customer_id, name: row.customer_name, lastSeen: row.created_at, rounds: counts.rounds,
        openDisputes: counts.open, vip: vips.has(row.customer_id), blocked: Boolean(this.#blocked(actor.venueId, row.customer_id)) });
    }
    return [...guests.values()];
  }

  // One guest at this bar: their rounds (each with its timeline), tabs, notes, disputes, VIP and block.
  guestRecord(actor, customerId) {
    requireActor(actor, this.#staff, 'manager');
    const guest = this.#guestAtBar(actor.venueId, customerId);
    const orders = this.#db.prepare('SELECT * FROM orders WHERE venue_id = ? AND customer_id = ? ORDER BY number DESC LIMIT 50').all(actor.venueId, customerId);
    const events = this.#db.prepare('SELECT * FROM events WHERE order_id = ? ORDER BY id');
    const block = this.#blocked(actor.venueId, customerId);
    return {
      customerId, name: guest.name, vip: this.#vips(actor.venueId).some((vip) => vip.customerId === customerId),
      blocked: block && { reason: block.reason, by: block.blocked_by, at: block.blocked_at },
      comp: this.#compView(this.#openComp(actor.venueId, customerId)), compHeld: Boolean(this.#heldComp(actor.venueId, customerId)),
      comps: this.#db.prepare('SELECT * FROM guest_comps WHERE venue_id = ? AND customer_id = ? ORDER BY granted_at DESC').all(actor.venueId, customerId)
        .map((row) => ({ ...this.#compView(row), orderId: row.order_id, applied: row.applied, revokedAt: row.revoked_at })),
      rounds: this.#views(orders, actor).map((view) => ({ ...view, refunds: this.refundsFor(actor, view.id),
        timeline: events.all(view.id).map((row) => ({ type: row.type, actorId: row.actor_id, at: row.created_at, detail: JSON.parse(row.detail) })) })),
      tabs: this.#db.prepare('SELECT id, word, number, state, hold_amount, created_at, order_id FROM tabs WHERE venue_id = ? AND customer_id = ? ORDER BY created_at DESC LIMIT 20')
        .all(actor.venueId, customerId).map((tab) => ({ id: tab.id, word: tab.word, number: tab.number, state: tab.state, held: tab.hold_amount,
          createdAt: tab.created_at, orderId: tab.order_id })),
      notes: this.#db.prepare('SELECT * FROM guest_notes WHERE venue_id = ? AND customer_id = ? ORDER BY created_at DESC').all(actor.venueId, customerId)
        .map((row) => ({ id: row.id, orderId: row.order_id, by: row.author_id, body: row.body, at: row.created_at })),
      disputes: this.#db.prepare('SELECT * FROM guest_disputes WHERE venue_id = ? AND customer_id = ? ORDER BY opened_at DESC').all(actor.venueId, customerId)
        .map((row) => this.#disputeView(row)),
      remakes: this.#db.prepare(`SELECT remakes.* FROM remakes JOIN orders ON orders.id = remakes.order_id WHERE remakes.venue_id = ? AND orders.customer_id = ?
        ORDER BY requested_at DESC`).all(actor.venueId, customerId).map((row) => this.#remakeView(row)),
    };
  }

  addGuestNote(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { customerId, orderId = null } = request;
    const body = typeof request.body === 'string' ? request.body.trim() : '';
    requireCondition(body.length >= 1 && body.length <= 500, 422, 'invalid_note', 'Write a note of up to 500 characters.');
    transaction(this.#db, () => {
      this.#guestAtBar(actor.venueId, customerId);
      if (orderId !== null) requireCondition(this.#scopedOrder(actor, orderId).customer_id === customerId, 404, 'order_not_found', 'Order not found.');
      const id = randomUUID();
      this.#db.prepare('INSERT INTO guest_notes(id, venue_id, customer_id, order_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, actor.venueId, customerId, orderId, actor.id, body, Date.now());
      this.#event(actor.venueId, orderId, 'guest.note_added', actor.id, null, { customerId, noteId: id });
    });
    return this.guestRecord(actor, customerId);
  }

  // Stops new rounds and tabs from this guest at this bar (they can still pay at the counter). Open rounds and tabs carry on.
  blockGuest(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { customerId, blocked } = request;
    const reason = typeof request.reason === 'string' ? request.reason.trim() : '';
    requireCondition(typeof blocked === 'boolean' && (!blocked || (reason.length >= 1 && reason.length <= 200)), 422, 'invalid_block',
      'Say why you are blocking this guest (up to 200 characters).');
    transaction(this.#db, () => {
      this.#guestAtBar(actor.venueId, customerId);
      if (blocked) {
        this.#db.prepare(`INSERT INTO guest_blocks(venue_id, customer_id, reason, blocked_by, blocked_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(venue_id, customer_id) DO UPDATE SET reason = excluded.reason, blocked_by = excluded.blocked_by, blocked_at = excluded.blocked_at`)
          .run(actor.venueId, customerId, reason, actor.id, Date.now());
      } else {
        this.#db.prepare('DELETE FROM guest_blocks WHERE venue_id = ? AND customer_id = ?').run(actor.venueId, customerId);
      }
      this.#event(actor.venueId, null, blocked ? 'guest.blocked' : 'guest.unblocked', actor.id, null, { customerId, ...(blocked && { reason }) });
    });
    return this.guestRecord(actor, customerId);
  }

  #refuseBlocked(actor) {
    requireCondition(!this.#blocked(actor.venueId, actor.id), 403, 'guest_blocked',
      'This bar has paused ordering from your account. Please order at the counter.');
  }

  // Comps (spec §5). A comp is open until a round that charged used it, it expired, or a manager took it back. A round that
  // never charged (declined, cancelled, expired) frees its comp again; one still in flight keeps it.
  #openComp(venueId, customerId, now = Date.now()) {
    return this.#db.prepare(`SELECT guest_comps.* FROM guest_comps LEFT JOIN orders ON orders.id = guest_comps.order_id
      WHERE guest_comps.venue_id = ? AND guest_comps.customer_id = ? AND revoked_at IS NULL AND guest_comps.expires_at > ?
        AND (guest_comps.order_id IS NULL OR orders.payment_state IN (${neverCharged}))
      ORDER BY granted_at LIMIT 1`).get(venueId, customerId, now) ?? null;
  }

  // Held by a round whose payment hasn't settled yet: not open, but not used either.
  #heldComp(venueId, customerId) {
    return this.#db.prepare(`SELECT guest_comps.*, orders.payment_state FROM guest_comps JOIN orders ON orders.id = guest_comps.order_id
      WHERE guest_comps.venue_id = ? AND guest_comps.customer_id = ? AND revoked_at IS NULL AND orders.payment_state NOT IN (${neverCharged})`)
      .all(venueId, customerId).find((row) => !capturedPayments.has(row.payment_state)) ?? null;
  }

  #compView(row) {
    return row && { id: row.id, amount: row.amount, reason: row.reason, grantedBy: row.granted_by, grantedAt: row.granted_at, expiresAt: row.expires_at };
  }

  grantComp(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { customerId, amount } = request;
    const days = request.days ?? 30;
    const reason = typeof request.reason === 'string' ? request.reason.trim() : '';
    requireCondition(Number.isSafeInteger(amount) && amount >= 1 && amount <= 10000 && Number.isSafeInteger(days) && days >= 1 && days <= 90
      && reason.length >= 1 && reason.length <= 200, 422, 'invalid_comp', 'A comp is $0.01 to $100, lasts 1 to 90 days and needs a reason.');
    transaction(this.#db, () => {
      this.#guestAtBar(actor.venueId, customerId);
      requireCondition(this.config(actor.venueId).posRoute !== 'toast_closeout', 409, 'comp_unavailable',
        'Comps can’t be rung into the Toast close-out yet. Refund the guest instead.');
      requireCondition(!this.#openComp(actor.venueId, customerId) && !this.#heldComp(actor.venueId, customerId), 409, 'comp_exists',
        'This guest already has a comp waiting. Take it back first to give a different one.');
      const id = randomUUID();
      const now = Date.now();
      this.#db.prepare(`INSERT INTO guest_comps(id, venue_id, customer_id, amount, reason, granted_by, granted_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, actor.venueId, customerId, amount, reason, actor.id, now, now + days * 86_400_000);
      this.#event(actor.venueId, null, 'guest.comp_granted', actor.id, null, { customerId, compId: id, amount, days });
    });
    return this.guestRecord(actor, customerId);
  }

  revokeComp(actor, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { customerId } = request;
    transaction(this.#db, () => {
      this.#guestAtBar(actor.venueId, customerId);
      const comp = this.#openComp(actor.venueId, customerId);
      requireCondition(comp, 404, 'comp_not_found', 'This guest has no unused comp here.');
      this.#db.prepare('UPDATE guest_comps SET revoked_at = ?, revoked_by = ? WHERE id = ?').run(Date.now(), actor.id, comp.id);
      this.#event(actor.venueId, null, 'guest.comp_revoked', actor.id, null, { customerId, compId: comp.id });
    });
    return this.guestRecord(actor, customerId);
  }

  // The guest's own comp at this bar, so the checkout page shows the same total the server will charge.
  myComp(actor) {
    requireActor(actor, this.#staff, 'customer');
    if (this.config(actor.venueId).posRoute === 'toast_closeout') return null;
    return this.#compView(this.#openComp(actor.venueId, actor.id));
  }

  // A served round to make again, for whichever bartender picks it up. No charge, no POS change: the sale already happened.
  remakeRound(actor, id, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const reason = typeof request.reason === 'string' ? request.reason.trim() : '';
    requireCondition(reason.length >= 1 && reason.length <= 200, 422, 'invalid_remake', 'Say why it is being remade (up to 200 characters).');
    const remakeId = transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      requireCondition(order.fulfillment === 'served' && order.tab_id === null, 409, 'not_handed_off', 'Only a round that was handed off can be remade.');
      requireCondition(!this.#db.prepare('SELECT 1 FROM remakes WHERE order_id = ? AND done_at IS NULL').get(id), 409, 'remake_open',
        'This round is already waiting to be remade.');
      // A remake means the hand-off stands: it goes to the POS now and can no longer be undone (review finding).
      this.#sendServedToPos(order);
      const remake = randomUUID();
      this.#db.prepare('INSERT INTO remakes(id, venue_id, order_id, reason, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(remake, actor.venueId, id, reason, actor.id, Date.now());
      this.#event(actor.venueId, id, 'round_remake_requested', actor.id, null, { remakeId: remake, reason });
      this.#queueNotice(actor.venueId, { role: 'bartender' }, { kind: 'remake', title: 'Remake a round', body: `#${order.number} ${order.word}: ${reason}`, url: '/' });
      return remake;
    });
    return this.#remakeView(this.#db.prepare('SELECT * FROM remakes WHERE id = ?').get(remakeId));
  }

  #remakeView(row) {
    const order = this.#order(row.order_id);
    return { id: row.id, orderId: row.order_id, number: order.number, word: order.word, color: colors[order.number % colors.length],
      customerName: order.customer_name, items: this.#lines(row.order_id).map((line) => ({ name: line.name, modifier: line.modifier })),
      reason: row.reason, requestedBy: row.requested_by, requestedAt: row.requested_at, doneBy: row.done_by, doneAt: row.done_at };
  }

  listRemakes(actor) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    return this.#db.prepare('SELECT * FROM remakes WHERE venue_id = ? AND done_at IS NULL ORDER BY requested_at').all(actor.venueId)
      .map((row) => this.#remakeView(row));
  }

  finishRemake(actor, remakeId) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    transaction(this.#db, () => {
      const row = typeof remakeId === 'string' && this.#db.prepare('SELECT * FROM remakes WHERE id = ? AND venue_id = ?').get(remakeId, actor.venueId);
      requireCondition(row, 404, 'remake_not_found', 'That remake is not at this bar.');
      if (row.done_at !== null) return;
      this.#db.prepare('UPDATE remakes SET done_by = ?, done_at = ? WHERE id = ?').run(actor.id, Date.now(), remakeId);
      this.#event(actor.venueId, row.order_id, 'round_remade', actor.id, null, { remakeId });
    });
    return this.listRemakes(actor);
  }

  // The guest's "Something wrong?" on one of their rounds. No time limit (owner decision, 2026-12-11). It never moves money:
  // a manager looks at it and decides. Asking twice about the same round returns the open dispute.
  openDispute(actor, id, request) {
    requireActor(actor, this.#staff, 'customer');
    expectInput(request);
    const { kind } = request;
    const note = typeof request.note === 'string' ? request.note.trim() : '';
    requireCondition(['wrong_drink', 'never_got', 'charged_twice', 'other'].includes(kind) && note.length <= 300, 422, 'invalid_dispute',
      'Choose what went wrong. A note can be up to 300 characters.');
    transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      if (this.#db.prepare(`SELECT 1 FROM guest_disputes WHERE order_id = ? AND state = 'open'`).get(id)) return;
      const disputeId = randomUUID();
      this.#db.prepare(`INSERT INTO guest_disputes(id, venue_id, customer_id, order_id, kind, note, state, opened_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`)
        .run(disputeId, order.venue_id, actor.id, id, kind, note, Date.now());
      this.#event(order.venue_id, id, 'guest.dispute_opened', actor.id, null, { disputeId, kind });
      this.#queueNotice(order.venue_id, { role: 'manager' }, { kind: 'dispute', title: 'A guest says something went wrong',
        body: `#${order.number}: ${disputeWords[kind]}`, url: '/' }, { transports: ['apns'] });
    });
    return this.getOrder(actor, id);
  }

  #disputeView(row) {
    const order = this.#order(row.order_id);
    return { id: row.id, orderId: row.order_id, number: order.number, word: order.word, customerId: row.customer_id, customerName: order.customer_name,
      kind: row.kind, note: row.note, state: row.state, outcome: row.outcome, outcomeNote: row.outcome_note, openedAt: row.opened_at,
      closedAt: row.closed_at, closedBy: row.closed_by, roundAt: order.created_at, total: JSON.parse(order.money).total, refunded: order.refunded };
  }

  #openDisputes(venueId) {
    return this.#db.prepare(`SELECT * FROM guest_disputes WHERE venue_id = ? AND state = 'open' ORDER BY opened_at`).all(venueId).map((row) => this.#disputeView(row));
  }

  closeDispute(actor, disputeId, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    const { outcome } = request;
    const note = typeof request.note === 'string' ? request.note.trim() : '';
    requireCondition(['refunded', 'remade', 'no_action'].includes(outcome) && note.length <= 300, 422, 'invalid_outcome',
      'Choose refunded, remade or no action. A note can be up to 300 characters.');
    const customerId = transaction(this.#db, () => {
      const row = typeof disputeId === 'string' && this.#db.prepare('SELECT * FROM guest_disputes WHERE id = ? AND venue_id = ?').get(disputeId, actor.venueId);
      requireCondition(row, 404, 'dispute_not_found', 'That dispute is not at this bar.');
      requireCondition(row.state === 'open', 409, 'dispute_closed', 'This dispute is already closed.');
      // The guest is told the outcome, so it must have happened (review finding).
      const refunded = this.#order(row.order_id).refunded > 0 || this.#db.prepare(`SELECT 1 FROM payment_operations WHERE order_id = ? AND kind = 'refund'
        AND state IN ('pending','unknown','succeeded')`).get(row.order_id);
      requireCondition(outcome !== 'refunded' || refunded, 409, 'outcome_not_done', 'Nothing was refunded on this round yet. Refund it first, then close the problem.');
      requireCondition(outcome !== 'remade' || this.#db.prepare('SELECT 1 FROM remakes WHERE order_id = ?').get(row.order_id), 409, 'outcome_not_done',
        'No remake was asked for on this round. Use Remake first, then close the problem.');
      this.#db.prepare(`UPDATE guest_disputes SET state = 'closed', outcome = ?, outcome_note = ?, closed_at = ?, closed_by = ? WHERE id = ?`)
        .run(outcome, note || null, Date.now(), actor.id, disputeId);
      this.#event(actor.venueId, row.order_id, 'guest.dispute_closed', actor.id, null, { disputeId, outcome });
      const order = this.#order(row.order_id);
      this.#queueNotice(actor.venueId, { role: 'customer', personId: row.customer_id }, { kind: 'dispute', title: 'A manager looked at your round',
        body: `#${order.number}: ${outcomeWords[outcome]}`, url: '/' });
      return row.customer_id;
    });
    return this.guestRecord(actor, customerId);
  }

  // Managers only: every order of the venue, newest first, a page at a time (refunds of a past night, lookups).
  // `before` is the number of the oldest order already shown; the answer's `before` asks for the next page, or is null.
  orderHistory(actor, { before = null, limit = 50 } = {}) {
    requireActor(actor, this.#staff, 'manager');
    requireCondition(before === null || (Number.isSafeInteger(before) && before > 0), 422, 'invalid_cursor', 'Choose an order number to page back from.');
    const size = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 50));
    const rows = this.#db.prepare(`SELECT * FROM orders WHERE venue_id = ? AND number < ? ORDER BY number DESC LIMIT ?`)
      .all(actor.venueId, before ?? Number.MAX_SAFE_INTEGER, size + 1);
    const page = rows.slice(0, size);
    return { orders: this.#views(page, actor), before: rows.length > size ? page.at(-1).number : null };
  }

  // Many orders at once: their lines in one query instead of one per order.
  #views(rows, actor) {
    if (!rows.length) return [];
    const lines = new Map(rows.map((row) => [row.id, []]));
    for (const line of this.#db.prepare(`SELECT * FROM order_lines WHERE order_id IN (SELECT value FROM json_each(?))
      ORDER BY order_id, position`).all(JSON.stringify(rows.map((row) => row.id)))) lines.get(line.order_id).push(line);
    // One ranking per venue for the whole list (a staff list is one bar's).
    const rankings = new Map();
    const ranking = (venueId) => (actor.role === 'customer' ? null : rankings.get(venueId) ?? rankings.set(venueId, this.#ranking(venueId)).get(venueId));
    return rows.map((row) => this.#view(row, actor, lines.get(row.id), ranking(row.venue_id)));
  }

  getOrder(actor, id) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    return this.#view(this.#scopedOrder(actor, id), actor);
  }

  #event(venueId, orderId, type, actorId, version, detail = {}) {
    this.#db.prepare('INSERT INTO events(venue_id, order_id, type, actor_id, version, created_at, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(venueId, orderId, type, actorId, version, Date.now(), JSON.stringify(detail));
  }

  #advance(order, changes, type, actorId, detail) {
    const assignments = Object.keys(changes).map((key) => `${key} = ?`);
    assignments.push('version = version + 1', 'updated_at = ?');
    const update = this.#db.prepare(`UPDATE orders SET ${assignments.join(', ')} WHERE id = ? AND version = ?`)
      .run(...Object.values(changes), Date.now(), order.id, order.version);
    if (update.changes !== 1) throw new Error('Order fencing invariant failed');
    this.#event(order.venue_id, order.id, type, actorId, order.version + 1, detail);
    this.#orderNotice(order, changes);
  }

  // Money still on its way on this venue's payment account: holds not yet captured or released, open tabs, saved cards, pending or
  // unknown operations and unsettled refunds. Those must finish on the account that started them, so the bar's Square account
  // cannot be switched or disconnected meanwhile.
  moneyInFlight(venueId) {
    const one = (sql) => Boolean(this.#db.prepare(sql).get(venueId));
    return one(`SELECT 1 FROM orders WHERE venue_id = ? AND payment_state IN (${unresolvedPayments}, 'authorization_confirmed') LIMIT 1`)
      || one(`SELECT 1 FROM payment_operations AS op JOIN orders ON orders.id = op.order_id WHERE orders.venue_id = ? AND op.state IN ('pending','unknown') LIMIT 1`)
      || one(`SELECT 1 FROM tabs WHERE venue_id = ? AND state IN ('opening','open') LIMIT 1`)
      || one(`SELECT 1 FROM tab_operations AS op JOIN tabs ON tabs.id = op.tab_id WHERE tabs.venue_id = ?
        AND (op.state IN ('pending','unknown') OR (op.kind = 'void' AND op.state = 'failed')) LIMIT 1`)
      || one(`SELECT 1 FROM tab_cards JOIN tabs ON tabs.id = tab_cards.tab_id WHERE tabs.venue_id = ? AND tab_cards.state IN ('saving','saved','removing') LIMIT 1`);
  }

  // A bar that uses its own Square account must have connected it before a guest's card is held.
  #requirePaymentsReady(venueId) {
    requireCondition(!this.payments.ready || this.payments.ready(venueId), 409, 'payments_not_connected',
      'This bar hasn’t finished setting up card payments yet. Order at the bar for now.');
  }

  #newPayment(order, kind, specifics = {}, clientKey = null, operationDate = null) {
    if (kind === 'authorize') this.#requirePaymentsReady(order.venue_id);
    const key = randomUUID();
    const now = Date.now();
    const total = JSON.parse(order.money).total;
    const params = { venueId: order.venue_id, orderId: order.id, providerId: order.provider_id,
      currency: order.currency, amount: total, requestedAt: now,
      ...(['authorize', 'capture'].includes(kind) ? { appFee: roundsShare(total) } : {}), ...specifics };
    this.#db.prepare(`INSERT INTO payment_operations(key, order_id, kind, client_key, params, next_attempt_at, created_at, business_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(key, order.id, kind, clientKey, JSON.stringify(params), now, now, operationDate);
    return key;
  }

  #holdLimits;

  // Refuses a new card hold once a guest has started too many, or had too many declined, in the last hour.
  #holdBudget(actor) {
    const since = Date.now() - 3600_000;
    const counts = [
      this.#db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(op.state = 'failed'), 0) AS declined FROM payment_operations AS op
        JOIN orders ON orders.id = op.order_id WHERE op.kind = 'authorize' AND orders.customer_id = ? AND op.created_at > ?`).get(actor.id, since),
      this.#db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(op.state = 'failed'), 0) AS declined FROM tab_operations AS op
        JOIN tabs ON tabs.id = op.tab_id WHERE op.kind = 'authorize' AND tabs.customer_id = ? AND op.created_at > ?
        AND COALESCE(json_extract(op.params, '$.merchantInitiated'), 0) = 0`).get(actor.id, since)];
    const holds = counts[0].n + counts[1].n, declined = counts[0].declined + counts[1].declined;
    requireCondition(declined < this.#holdLimits.declinesPerHour, 429, 'too_many_declines',
      `${this.#holdLimits.declinesPerHour} payments were declined in the last hour. Wait an hour, or order from the bartender.`);
    requireCondition(holds < this.#holdLimits.perHour, 429, 'too_many_holds',
      'Too many payments were started from this account in the last hour. Wait a little, or order from the bartender.');
  }

  async checkout(actor, request) {
    requireActor(actor, this.#staff, 'customer');
    const { idempotencyKey, selections, customerName, firstName, lastName, tipBps, expectedTotal, payment } = checkoutDetails(request);
    const requestSnapshot = JSON.stringify({ selections, customerName, tipBps, ...(firstName || lastName ? { firstName, lastName } : {}),
      ...(expectedTotal === undefined ? {} : { expectedTotal }) });
    const { id, key } = transaction(this.#db, () => {
      const existing = this.#db.prepare('SELECT * FROM orders WHERE venue_id = ? AND customer_id = ? AND checkout_key = ?')
        .get(actor.venueId, actor.id, idempotencyKey);
      // A checkout key is a random id made for one round at one bar. Seen at another bar it can only be a retry that reached
      // the wrong bar (docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md, layer 5): refused, never a second round.
      this.#refuseKeyFromAnotherBar('orders', 'checkout_key', actor.venueId, idempotencyKey);
      if (existing) {
        requireCondition(existing.checkout_request === requestSnapshot, 409, 'idempotency_conflict', 'This checkout key belongs to a different round.');
        return { id: existing.id, key: this.#db.prepare(`SELECT key FROM payment_operations WHERE order_id = ? AND kind = 'authorize'`).get(existing.id).key };
      }
      // A real provider needs the guest's one-time payment token; the simulator needs none. Checked only for a new round:
      // a retry of an existing one reuses its original authorization and parameters.
      requireCondition(!this.payments.requiresSource || (payment?.sourceId && payment.method !== 'simulated'), 422, 'payment_required',
        'Add a card, Apple Pay or Google Pay to place this round.');
      this.#refuseBlocked(actor);
      this.#holdBudget(actor);
      const config = this.config(actor.venueId);
      requireCondition(!config.paused, 409, 'venue_paused', 'Ordering is paused at this venue.');
      requireCondition(config.roundsEnabled, 409, 'rounds_disabled', 'This bar runs tabs only. Open a tab and order on it instead.');
      // One guest cannot hold every pickup word: a few unclaimed rounds at a time (the bar sets how many).
      const waiting = this.#db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE venue_id = ? AND customer_id = ? AND owner_id IS NULL
        AND closed_at IS NULL`).get(actor.venueId, actor.id).n;
      requireCondition(waiting < config.maxOpenRounds, 409, 'too_many_waiting_orders',
        `You already have ${config.maxOpenRounds} ${config.maxOpenRounds === 1 ? 'round' : 'rounds'} waiting for a bartender. Wait for one to be claimed, or cancel one in My orders.`);
      // A comp from a manager comes off this round's drinks (never at a Toast close-out bar yet, spec §5).
      const comp = config.posRoute === 'toast_closeout' ? null : this.#openComp(actor.venueId, actor.id);
      const { lines, money } = priceCheckout(selections, tipBps, (itemId) => this.#venueItem(actor.venueId, itemId), config.taxBps, comp?.amount ?? 0);
      requireCondition(expectedTotal === undefined || expectedTotal === money.total, 409, 'price_changed',
        'Prices changed since you reviewed this order. Nothing was authorized; review the new total.');
      // A close-out venue can only sell drinks that map to a Toast item, or the sheet could not be rung in.
      requireCondition(config.posRoute !== 'toast_closeout' || lines.every((line) => line.externalId), 422, 'item_unavailable',
        'A selected item is not on this venue’s POS menu.');
      requireCondition(this.#hasMenu(actor.venueId), 422, 'item_unavailable', 'No menu is configured for this venue.');
      const word = this.#freeWord(actor.venueId);
      const now = Date.now();
      const id = randomUUID();
      const expiresAt = now + authorizationWindow;
      this.#db.prepare(`INSERT INTO orders(id, venue_id, customer_id, customer_name, customer_first_name, customer_last_name, checkout_key, checkout_request, money, currency,
        payment_state, fulfillment, word, claim_token, created_at, updated_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'USD', 'authorization_requested', 'held', ?, ?, ?, ?, ?)`)
        .run(id, actor.venueId, actor.id, customerName, firstName, lastName, idempotencyKey, requestSnapshot, JSON.stringify(money), word,
          randomBytes(24).toString('base64url'), now, now, expiresAt);
      const insertLine = this.#db.prepare(`INSERT INTO order_lines(id, order_id, position, item_id, name, unit_price, prep_seconds, modifier,
        external_item_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      lines.forEach((line, index) => insertLine.run(randomUUID(), id, index, line.id, line.name, line.price, line.prepSeconds, line.modifier,
        line.externalId ?? null));
      const key = this.#newPayment(this.#order(id), 'authorize', { expiresAt,
        ...(payment ? { method: payment.method } : {}), ...(this.payments.requiresSource ? { sourceId: payment.sourceId } : {}) });
      this.#event(actor.venueId, id, 'authorization_requested', actor.id, 1, { total: money.total });
      if (money.comp) {
        this.#db.prepare('UPDATE guest_comps SET order_id = ?, applied = ? WHERE id = ?').run(id, money.comp, comp.id);
        this.#event(actor.venueId, id, 'guest.comp_used', actor.id, null, { compId: comp.id, amount: money.comp });
      }
      return { id, key };
    });
    await this.#processPayment(key);
    return this.getOrder(actor, id);
  }

  #workload(venueId, ownerId) {
    return this.#db.prepare(`SELECT COALESCE(SUM(lines.prep_seconds), 0) AS seconds FROM orders
      JOIN order_lines AS lines ON lines.order_id = orders.id
      WHERE venue_id = ? AND owner_id = ? AND closed_at IS NULL AND lines.prepared = 0 AND service_issue IS NULL
        AND payment_state IN ('capture_requested','capture_outcome_unknown','capture_confirmed')`).get(venueId, ownerId).seconds;
  }

  #capacity(order, ownerId, limit) {
    const required = this.#lines(order.id).reduce((sum, line) => sum + (line.prepared ? 0 : line.prep_seconds), 0);
    // Nothing left to make adds no work: a fully prepared round can always be resumed or handed over.
    if (required === 0) return;
    const workload = this.#workload(order.venue_id, ownerId);
    // An idle bartender can always take one round, however large, or a big round could never be claimed.
    requireCondition(workload === 0 || workload + required <= limit,
      409, 'queue_capacity', 'This bartender has reached the preparation limit. Finish current rounds first, or transfer this one to another bartender.');
  }

  // A scan may start a hand-off without another tap. Check the guest's code before displaying the tray.
  scanOrder(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender');
    expectInput(request);
    const order = this.#scopedOrder(actor, id);
    requireCondition(request.claimToken === order.claim_token, 422, 'invalid_claim_token', 'The pickup code does not match this round.');
    return this.#view(order, actor);
  }

  async claim(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender');
    expectInput(request);
    const eligibility = this.#eligibility(actor.venueId, request.eligible);
    const key = transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      expectVersion(order, request.version);
      requireCondition(order.payment_state === 'authorization_confirmed' && !order.owner_id && order.closed_at === null,
        409, 'claim_unavailable', 'This round is no longer available to claim.');
      requireCondition(Date.now() < order.expires_at, 409, 'authorization_expired', 'This authorization expired.');
      if (request.claimToken !== undefined) {
        requireCondition(request.claimToken === order.claim_token, 422, 'invalid_claim_token', 'The pickup code does not match this round.');
      }
      const config = this.config(actor.venueId);
      requireCondition(!config.pickupScan || request.claimToken !== undefined, 422, 'pickup_scan_required',
        'This bar claims rounds by scanning the guest’s pickup QR. Scan their code to claim.');
      requireCondition(!config.paused, 409, 'venue_paused', 'New claims are paused at this venue.');
      this.#capacity(order, actor.id, config.capacitySeconds);
      // The business date and POS route are fixed when capture is requested, not when it confirms.
      this.#advance(order, { owner_id: actor.id, payment_state: 'capture_requested', fulfillment: 'held',
        business_date: businessDate(Date.now(), config), pos_route: config.posRoute },
        'capture_requested', actor.id, { ownerId: actor.id, eligibilityConfirmed: eligibility, simulatedDecline: config.captureFailure });
      if (config.captureFailure) {
        this.#db.prepare('UPDATE venue_config SET capture_failure = 0 WHERE venue_id = ?').run(actor.venueId);
      }
      return this.#newPayment(order, 'capture', { simulateDecline: config.captureFailure });
    });
    await this.#processPayment(key);
    return this.getOrder(actor, id);
  }

  #ownedProduction(actor, id, version) {
    const order = this.#scopedOrder(actor, id);
    expectVersion(order, version);
    requireCondition(order.owner_id === actor.id, 403, 'ownership_required', 'Another bartender owns this round.');
    requireCondition(order.payment_state === 'capture_confirmed' && ['preparing', 'ready'].includes(order.fulfillment),
      409, 'production_blocked', 'This round is not available for production or handoff.');
    return order;
  }

  prepare(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender');
    expectInput(request);
    const { version, itemId, prepared } = request;
    requireCondition(typeof itemId === 'string' && typeof prepared === 'boolean', 400, 'invalid_preparation', 'A drink and preparation state are required.');
    transaction(this.#db, () => {
      const order = this.#ownedProduction(actor, id, version);
      const line = this.#db.prepare('SELECT * FROM order_lines WHERE order_id = ? AND id = ?').get(id, itemId);
      requireCondition(line, 404, 'line_not_found', 'Drink not found in this round.');
      if (Boolean(line.prepared) === prepared) return;
      this.#db.prepare('UPDATE order_lines SET prepared = ? WHERE id = ?').run(Number(prepared), itemId);
      const ready = this.#lines(id).every((item) => item.prepared === 1);
      this.#advance(order, { fulfillment: ready ? 'ready' : 'preparing' }, 'preparation_updated', actor.id, { itemId, prepared });
    });
    return this.getOrder(actor, id);
  }

  serve(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender');
    expectInput(request);
    const eligibility = this.#eligibility(actor.venueId, request.eligible);
    transaction(this.#db, () => {
      const order = this.#ownedProduction(actor, id, request.version);
      requireCondition(request.claimToken === undefined || request.claimToken === order.claim_token, 422, 'invalid_claim_token',
        'The pickup code does not match this round.');
      requireCondition(order.fulfillment === 'ready' && this.#lines(id).every((line) => line.prepared === 1),
        409, 'round_not_ready', 'Prepare every drink before handoff.');
      this.#advance(order, { fulfillment: 'served', closed_at: Date.now() }, 'round_served', actor.id, { eligibilityConfirmed: eligibility });
      // The POS hand-off is queued once the undo window ends (or sooner, see #sendServedToPos), so an undone hand-off never
      // reaches the POS and nothing sent has to be taken back.
    });
    return this.getOrder(actor, id);
  }

  confirm(actor, id) {
    requireActor(actor, this.#staff, 'customer');
    transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      requireCondition(order.fulfillment === 'served', 409, 'round_not_served', 'The bartender has not recorded handoff.');
      if (order.confirmed_at !== null) return;
      this.#advance(order, { confirmed_at: Date.now() }, 'receipt_acknowledged', actor.id);
      // The guest has it: the hand-off can no longer be undone, so the POS needn't wait.
      this.#sendServedToPos(this.#order(id));
    });
    return this.getOrder(actor, id);
  }

  // A service issue (guest absent, drink unavailable, cannot serve) pauses a captured round.
  // It never moves money: the round resumes, or a manager resolves it through a refund.
  reportIssue(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender');
    expectInput(request);
    const { version, reason } = request;
    requireCondition(issueReasons.has(reason), 422, 'invalid_issue', 'Choose a supported service issue.');
    transaction(this.#db, () => {
      const order = this.#ownedProduction(actor, id, version);
      const issue = { reason, reportedBy: actor.id, reportedAt: Date.now() };
      this.#advance(order, { fulfillment: 'held', service_issue: JSON.stringify(issue) }, 'service_issue_reported', actor.id, { reason });
    });
    return this.getOrder(actor, id);
  }

  resumeService(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    expectInput(request);
    transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      expectVersion(order, request.version);
      requireCondition(actor.role === 'manager' || order.owner_id === actor.id, 403, 'ownership_required', 'Only the owner or a manager can resume this round.');
      requireCondition(order.service_issue && order.fulfillment === 'held' && order.closed_at === null && order.payment_state === 'capture_confirmed',
        409, 'resume_blocked', 'This round has no open service issue that can be resumed.');
      const ready = this.#lines(id).every((line) => line.prepared === 1);
      // A held round leaves the owner's workload; the owner taking it back must fit their limit like a claim does.
      // A manager may override, so a paid round is never stuck behind a busy station.
      if (order.owner_id && actor.role !== 'manager') this.#capacity(order, order.owner_id, this.config(actor.venueId).capacitySeconds);
      this.#advance(order, { fulfillment: ready ? 'ready' : 'preparing', service_issue: null }, 'service_resumed', actor.id,
        { reason: JSON.parse(order.service_issue).reason });
    });
    return this.getOrder(actor, id);
  }

  transfer(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    expectInput(request);
    const { version, ownerId } = request;
    requireCondition(typeof ownerId === 'string' && this.#staff.isBartender(actor.venueId, ownerId), 422, 'invalid_owner', 'Select an authorized bartender.');
    transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      expectVersion(order, version);
      requireCondition(actor.role === 'manager' || order.owner_id === actor.id, 403, 'ownership_required', 'Only the owner or a manager can transfer this round.');
      requireCondition(actor.role === 'manager' || this.config(actor.venueId).allowTransfers, 403, 'transfers_off',
        'At this bar only a manager moves a round to another bartender.');
      requireCondition(order.owner_id && order.closed_at === null && activePayments.has(order.payment_state),
        409, 'transfer_blocked', 'This round cannot be transferred in its current state.');
      if (order.owner_id === ownerId) return;
      this.#capacity(order, ownerId, this.config(actor.venueId).capacitySeconds);
      this.#advance(order, { owner_id: ownerId }, 'ownership_transferred', actor.id, { previousOwnerId: order.owner_id, ownerId });
    });
    return this.getOrder(actor, id);
  }

  #startVoid(order, actorId, expired = false) {
    this.#advance(order, { payment_state: 'void_requested', fulfillment: 'held' }, 'void_requested', actorId, { expired });
    return this.#newPayment(order, 'void', { expired });
  }

  async cancel(actor, id, request) {
    requireActor(actor, this.#staff, 'customer', 'manager');
    expectInput(request);
    const key = transaction(this.#db, () => {
      const order = this.#scopedOrder(actor, id);
      expectVersion(order, request.version);
      requireCondition(!order.owner_id && order.payment_state === 'authorization_confirmed', 409, 'cancel_blocked',
        'Only unclaimed authorized rounds can be cancelled.');
      return this.#startVoid(order, actor.id, Date.now() >= order.expires_at);
    });
    await this.#processPayment(key);
    return this.getOrder(actor, id);
  }

  async refund(actor, id, request) {
    requireActor(actor, this.#staff, 'manager', 'bartender');
    expectInput(request);
    const { version, idempotencyKey, lineId } = request;
    expectKey(idempotencyKey);
    // A refund is a typed amount, one drink (lineId) or the tip (part: 'tip'). For a drink or the tip the server works out the
    // cents; an amount sent with them must match. A reason is kept on the event (the manager's guest page asks for one).
    const part = lineId !== undefined ? 'line' : request.part === 'tip' ? 'tip' : null;
    requireCondition(part !== 'line' || (typeof lineId === 'string' && lineId.length <= 100), 422, 'invalid_refund', 'Choose a drink on this round.');
    requireCondition(request.part === undefined || request.part === 'tip', 422, 'invalid_refund', 'A refund is an amount, a drink or the tip.');
    const reason = request.reason === undefined ? null : typeof request.reason === 'string' ? request.reason.trim().slice(0, 200) || null : false;
    requireCondition(reason !== false, 422, 'invalid_refund', 'A reason is text.');
    requireCondition(part !== null || (Number.isSafeInteger(request.amount) && request.amount > 0), 422, 'invalid_refund', 'Enter a positive refund amount in whole cents.');
    requireCondition(request.amount === undefined || (Number.isSafeInteger(request.amount) && request.amount > 0), 422, 'invalid_refund',
      'Enter a positive refund amount in whole cents.');
    let amount = request.amount;
    const key = transaction(this.#db, () => {
      // A bartender refunds only with the manager's grant, inside its limits (checked here, in the same transaction as the
      // reservation, so two quick refunds can't together pass the shift limit).
      const grant = actor.role === 'bartender' ? this.#grant(actor, 'refund') : null;
      requireCondition(actor.role === 'manager' || grant, 403, 'forbidden', 'Refunds need a manager, or a manager’s permission. Ask a manager.');
      const order = this.#scopedOrder(actor, id);
      if (part) {
        const money = JSON.parse(order.money);
        const lines = this.#db.prepare('SELECT id, unit_price FROM order_lines WHERE order_id = ? ORDER BY position').all(id);
        const index = part === 'line' ? lines.findIndex((row) => row.id === lineId) : -1;
        requireCondition(part === 'tip' || index >= 0, 404, 'line_not_found', 'Drink not found in this round.');
        // On a comped round each drink carries its share of the comp (largest remainder, so the shares add up exactly), and
        // the refund is what the guest actually paid for that drink: its price less its share, plus tax on that.
        const net = part === 'line' ? lines[index].unit_price - compShares(lines.map((row) => row.unit_price), money.comp ?? 0)[index] : 0;
        const cents = part === 'tip' ? money.tip : net + centsAtRate(net, money.taxBps ?? this.config(order.venue_id).taxBps);
        requireCondition(cents > 0, 422, 'nothing_to_refund', part === 'tip' ? 'This round had no tip.' : 'This drink was free.');
        requireCondition(amount === undefined || amount === cents, 422, 'refund_amount_mismatch', 'That amount is not this drink’s price. Reload and try again.');
        amount = cents;
      }
      const existing = this.#db.prepare(`SELECT key, params FROM payment_operations WHERE order_id = ? AND kind = 'refund' AND client_key = ?`)
        .get(id, idempotencyKey);
      if (existing) {
        const stored = JSON.parse(existing.params);
        requireCondition(stored.amount === amount && (stored.lineId ?? null) === (part === 'line' ? lineId : null) && (stored.part ?? null) === (part === 'tip' ? 'tip' : null),
          409, 'idempotency_conflict', 'This refund key belongs to a different refund.');
        return existing.key;
      }
      // One refund per drink and one for the tip (a failed one can be tried again).
      if (part) {
        const taken = this.#db.prepare(`SELECT 1 FROM payment_operations WHERE order_id = ? AND kind = 'refund' AND state != 'failed'
          AND (json_extract(params, '$.lineId') = ? OR json_extract(params, '$.part') = ?)`).get(id, part === 'line' ? lineId : null, part === 'tip' ? 'tip' : null);
        requireCondition(!taken, 409, 'already_refunded', part === 'tip' ? 'The tip was already refunded.' : 'This drink was already refunded.');
        // A typed amount can't say which drink it covered, so after one the rest is refunded as an amount too (review finding:
        // a typed refund of one drink then the same drink by line refunded it twice).
        const typed = this.#db.prepare(`SELECT 1 FROM payment_operations WHERE order_id = ? AND kind = 'refund' AND state != 'failed'
          AND json_extract(params, '$.lineId') IS NULL AND json_extract(params, '$.part') IS NULL`).get(id);
        requireCondition(!typed, 409, 'typed_refund_exists', 'This round already has a refund by amount. Refund the rest as an amount.');
      }
      expectVersion(order, version);
      const shift = businessDate(Date.now(), this.config(order.venue_id));
      if (grant) {
        requireCondition(grant.per_order === null || amount <= grant.per_order, 403, 'refund_over_limit',
          `Your refund limit is ${centsText(grant.per_order)} per order. Ask a manager.`);
        const used = this.#db.prepare(`SELECT COALESCE(SUM(json_extract(detail, '$.amount')), 0) AS cents FROM events
          WHERE venue_id = ? AND actor_id = ? AND type = 'refund_requested' AND json_extract(detail, '$.businessDate') = ?`).get(order.venue_id, actor.id, shift).cents;
        requireCondition(grant.per_shift === null || used + amount <= grant.per_shift, 403, 'refund_over_limit',
          `That would pass your refund limit of ${centsText(grant.per_shift)} tonight (${centsText(used)} used). Ask a manager.`);
      }
      requireCondition(capturedPayments.has(order.payment_state), 409, 'refund_blocked', 'A confirmed capture is required for refunds.');
      requireCondition(this.payments.refundableHere?.(order.provider_id, order.venue_id) !== false, 409, 'refund_other_account',
        'This order was paid to the bar’s previous Square account, which Rounds no longer has access to. Refund it in that account’s Square Dashboard. Nothing was refunded here.');
      const reservation = this.#db.prepare(`SELECT COALESCE(SUM(json_extract(params, '$.amount')), 0) AS amount FROM payment_operations
        WHERE order_id = ? AND kind = 'refund' AND state IN ('pending','unknown')`).get(id).amount;
      requireCondition(amount <= JSON.parse(order.money).total - order.refunded - reservation,
        422, 'refund_exceeds_balance', 'This amount exceeds the unreserved refundable balance.');
      requireCondition(reservation === 0, 409, 'refund_pending', 'Resolve the current refund before starting another.');
      // A refund ends the undo window: the hand-off goes to the POS first, so the POS sees sale, hand-off, refund in order.
      if (order.fulfillment === 'served') this.#sendServedToPos(order);
      this.#advance(order, { payment_state: 'refund_requested', fulfillment: order.fulfillment === 'served' ? 'served' : 'held' },
        'refund_requested', actor.id, { amount, businessDate: shift, ...(part === 'line' && { lineId }), ...(part === 'tip' && { part: 'tip' }), ...(reason && { reason }) });
      // Refunds come out of the bar's part first; only money past it comes back out of Rounds' share. So a drink refunded is
      // the bar's alone, a full refund returns all of Rounds' share however it is split into steps, and the bar never pays out
      // more than it was paid (review finding 1). Earlier refunds followed the same rule, so what Rounds already returned
      // follows from order.refunded; a retry reuses these stored parameters.
      // A drink that was handed over (a served round, every tab) keeps Rounds' share: the refund is the bar's alone (user
      // decision, 2026-12-11, so refund-then-resell can't take back Rounds' fee).
      const total = JSON.parse(order.money).total;
      const barPart = total - roundsShare(total);
      const appFee = order.fulfillment === 'served' ? 0
        : Math.max(0, order.refunded + amount - barPart) - Math.max(0, order.refunded - barPart);
      return this.#newPayment(order, 'refund', { amount, appFee, ...(part === 'line' && { lineId }), ...(part === 'tip' && { part: 'tip' }) },
        idempotencyKey, businessDate(Date.now(), this.config(order.venue_id)));
    });
    await this.#processPayment(key);
    // A declined refund is an answer the manager must see, on the first call and on every replay of its key.
    const outcome = this.#db.prepare('SELECT state, last_error FROM payment_operations WHERE key = ?').get(key);
    requireCondition(outcome.state !== 'failed', 402, 'refund_declined',
      `The payment provider declined this refund (${outcome.last_error ?? 'no reason given'}). Nothing was refunded.`);
    return this.getOrder(actor, id);
  }

  // Bar tabs (docs/superpowers/specs/2026-12-10-bar-tabs-design.md). The guest opens a tab on a hold; the bartender rings
  // drinks onto it face to face; closing turns it into one ordinary order whose capture runs through the normal payment path.
  // This is the one place a drink is handed over before capture, capped by the confirmed hold (AGENTS.md).
  #tab(id) { return this.#db.prepare('SELECT * FROM tabs WHERE id = ?').get(id); }

  #scopedTab(actor, id) {
    const row = typeof id === 'string' && this.#tab(id);
    requireCondition(row && row.venue_id === actor.venueId && (actor.role !== 'customer' || row.customer_id === actor.id),
      404, 'tab_not_found', 'Tab not found.');
    return row;
  }

  #tabLines(tabId) {
    return this.#db.prepare('SELECT * FROM tab_lines WHERE tab_id = ? ORDER BY position').all(tabId);
  }

  // Charged: drinks on the tab that were poured. reserve: also the guest's requests still waiting, which hold their room (S1).
  #tabMoney(lines, tipBps, taxBps, reserve = false) {
    const subtotal = lines.reduce((sum, line) => sum + (line.removed_at === null && (reserve || !isRequest(line)) ? line.unit_price : 0), 0);
    const tax = centsAtRate(subtotal, taxBps);
    const tip = centsAtRate(subtotal, tipBps);
    return { subtotal, taxBps, tax, tip, customerFee: pricing.customerFee, merchantFee: pricing.merchantFee,
      total: subtotal + tax + tip + pricing.customerFee };
  }

  #advanceTab(tab, changes, type, actorId, detail = {}) {
    const assignments = Object.keys(changes).map((key) => `${key} = ?`);
    assignments.push('version = version + 1', 'updated_at = ?');
    const update = this.#db.prepare(`UPDATE tabs SET ${assignments.join(', ')} WHERE id = ? AND version = ?`)
      .run(...Object.values(changes), Date.now(), tab.id, tab.version);
    if (update.changes !== 1) throw new Error('Tab fencing invariant failed');
    this.#event(tab.venue_id, null, type, actorId, tab.version + 1, { tabId: tab.id, ...detail });
  }

  // Pickup codes in use: open rounds and open tabs share one set, so a code names one guest at the bar. One word while any is
  // free. Once every word is held (security finding 7: a few dozen throwaway accounts could hold them all), two different
  // words, from a random place among the ~20,000 pairs, so squatting the pool no longer stops the bar taking orders.
  #freeWord(venueId) {
    const occupied = new Set(this.#db.prepare(`SELECT word FROM orders WHERE venue_id = ? AND closed_at IS NULL
      UNION SELECT word FROM tabs WHERE venue_id = ? AND state IN ('opening','open')`).all(venueId, venueId).map((row) => row.word));
    const word = words.find((candidate) => !occupied.has(candidate));
    if (word) return word;
    const others = words.length - 1;
    const pairs = words.length * others;
    const pair = (index) => {
      const first = Math.floor(index / others);
      const second = index % others;
      return `${words[first]} ${words[second >= first ? second + 1 : second]}`;
    };
    const start = randomBytes(4).readUInt32BE() % pairs;
    for (let step = 0; step < pairs; step += 1) {
      const code = pair((start + step) % pairs);
      if (!occupied.has(code)) return code;
    }
    throw new DomainError(503, 'intake_capacity', 'All order identifiers are in use. Try again when another round is complete.');
  }

  // Each hold carries the id the order will have if this is the hold that gets captured, so the provider's record and the
  // order always agree.
  // A hold on the guest's saved card (card) is placed without them: it carries the card, never a payment token.
  #newTabHold(tab, amount, payment, clientKey, card = null) {
    this.#requirePaymentsReady(tab.venue_id);
    const key = randomUUID();
    const now = Date.now();
    const expiresAt = tab.auto_close_at + tabHoldBuffer;
    const params = { venueId: tab.venue_id, orderId: randomUUID(), tabId: tab.id, currency: 'USD', amount, appFee: roundsShare(amount), requestedAt: now, expiresAt,
      holdMinutes: Math.ceil((expiresAt - now) / 60000),
      ...(card ? { method: 'card_on_file', cardId: card.card_id, customerRef: card.customer_ref, merchantInitiated: true }
        : { ...(payment ? { method: payment.method } : {}), ...(this.payments.requiresSource ? { sourceId: payment.sourceId } : {}) }) };
    this.#db.prepare(`INSERT INTO tab_operations(key, tab_id, kind, hold_key, client_key, params, next_attempt_at, created_at)
      VALUES (?, ?, 'authorize', ?, ?, ?, ?, ?)`).run(key, tab.id, key, clientKey, JSON.stringify(params), now, now);
    return key;
  }

  #newTabRelease(tab, holdKey) {
    const hold = this.#db.prepare('SELECT * FROM tab_operations WHERE key = ?').get(holdKey);
    const held = JSON.parse(hold.params);
    const key = randomUUID();
    const now = Date.now();
    const params = { venueId: held.venueId, orderId: held.orderId, tabId: tab.id, providerId: hold.provider_id, currency: held.currency,
      amount: held.amount, requestedAt: now };
    this.#db.prepare(`INSERT INTO tab_operations(key, tab_id, kind, hold_key, params, next_attempt_at, created_at)
      VALUES (?, ?, 'void', ?, ?, ?, ?)`).run(key, tab.id, holdKey, JSON.stringify(params), now, now);
    return key;
  }

  #tabView(tab, actor) {
    const staff = actor.role !== 'customer';
    const lines = this.#tabLines(tab.id);
    const { taxBps } = JSON.parse(tab.open_request);
    const money = this.#tabMoney(lines, tab.tip_bps ?? tabTipBps, taxBps);
    const atCap = this.#tabMoney(lines, tabTipBps, taxBps, true);
    const holds = this.#db.prepare(`SELECT * FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' ORDER BY created_at`).all(tab.id);
    // A closed empty tab cannot take more drinks, but the provider may still be releasing the hold.
    const release = tab.state === 'released' && this.#db.prepare("SELECT state FROM tab_operations WHERE hold_key = ? AND kind = 'void'").get(tab.hold_key);
    const first = holds[0];
    const raise = holds.length > 1 ? holds.at(-1) : null;
    const order = tab.order_id ? this.#order(tab.order_id) : null;
    const live = lines.filter((line) => line.removed_at === null && !isRequest(line));
    const requests = lines.filter((line) => line.removed_at === null && isRequest(line)).length;
    const card = this.#tabCard(tab.id);
    // The guest sees their own saved card; staff only learn whether the tab can add room by itself.
    const cardView = staff ? {} : { savedCard: card ? { state: card.state, last4: card.last4, brand: card.brand } : null };
    return { id: tab.id, venueId: tab.venue_id, autoRoom: this.#autoRoom(tab), ...cardView, customerName: tab.customer_name, firstName: tab.customer_first_name,
      lastName: tab.customer_last_name, state: tab.state, version: tab.version, word: tab.word, number: tab.number,
      color: colors[tab.number % colors.length],
      ...(tab.state === 'released' && { releaseState: release?.state ?? 'unknown' }),
      hold: { amount: tab.hold_amount || JSON.parse(first.params).amount, state: first.state, reason: first.last_error },
      raise: raise && { amount: JSON.parse(raise.params).amount, state: raise.state, reason: raise.last_error },
      lines: lines.map((line) => ({ id: line.id, itemId: line.item_id, name: line.name, unitPrice: line.unit_price, modifier: line.modifier,
        addedAt: line.added_at, pouredAt: line.poured_at, removed: line.removed_at !== null, requested: line.requested_at !== null, waiting: line.removed_at === null && isRequest(line),
        ...(staff && { addedBy: line.added_by, removedBy: line.removed_by, pouredBy: line.poured_by }) })),
      drinks: live.length, requests, spot: tab.spot, money, tipBps: tab.tip_bps, tipChosen: tab.tip_bps !== null, autoTipBps: tabTipBps,
      closeRequested: tab.close_requested_at !== null, roomRequested: tab.room_requested_at !== null, headroom: tab.state === 'open' ? Math.max(0, tab.hold_amount - atCap.total) : 0,
      noticeAt: tab.notice_at, autoCloseAt: tab.auto_close_at, closingNotice: tab.notified_at !== null,
      leftAskedAt: tab.left_asked_at, walkoutCloseAt: tab.left_asked_at === null ? null : tab.left_asked_at + walkoutWait,
      ...(actor.role === 'customer' && tab.state === 'open' && { claimToken: tab.claim_token }),
      order: order && { id: order.id, paymentState: order.payment_state, total: JSON.parse(order.money).total },
      openedAt: tab.created_at, closedAt: tab.closed_at, closeReason: tab.close_reason,
      ...(staff && { businessDate: tab.business_date, closedBy: tab.closed_by }) };
  }

  scanTab(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender');
    expectInput(request);
    const tab = this.#scopedTab(actor, id);
    requireCondition(request.claimToken === tab.claim_token, 422, 'invalid_claim_token', 'The pickup code does not match this tab.');
    return this.#tabView(tab, actor);
  }

  getTab(actor, id) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    return this.#tabView(this.#scopedTab(actor, id), actor);
  }

  // Staff: every tab still open or opening, and tonight's closed ones. Guest: their own, newest first.
  listTabs(actor) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    const since = Date.now() - 18 * 3600 * 1000;
    const rows = actor.role === 'customer'
      ? this.#db.prepare('SELECT * FROM tabs WHERE venue_id = ? AND customer_id = ? ORDER BY number DESC LIMIT 20').all(actor.venueId, actor.id)
      : this.#db.prepare(`SELECT * FROM tabs WHERE venue_id = ? AND (state IN ('opening','open') OR updated_at >= ?) ORDER BY number DESC`)
        .all(actor.venueId, since);
    return rows.map((row) => this.#tabView(row, actor));
  }

  async openTab(actor, request) {
    requireActor(actor, this.#staff, 'customer');
    expectInput(request);
    const { idempotencyKey } = request;
    expectKey(idempotencyKey);
    const { customerName, firstName, lastName } = guestNames(request);
    const payment = paymentChoice(request.payment);
    // Saving the card is the guest's explicit choice (a box they tick), never the default. Wallet payments can't be saved.
    const saveCard = request.saveCard ?? false;
    requireCondition(typeof saveCard === 'boolean', 422, 'invalid_input', 'Choose whether to save your card for this tab.');
    requireCondition(!saveCard || !payment || ['card', 'simulated'].includes(payment.method), 422, 'card_not_saveable',
      'Apple Pay and Google Pay can’t be saved. Pay with a card to save it for this tab.');
    const { id, key } = transaction(this.#db, () => {
      const existing = this.#db.prepare('SELECT * FROM tabs WHERE venue_id = ? AND customer_id = ? AND open_key = ?')
        .get(actor.venueId, actor.id, idempotencyKey);
      this.#refuseKeyFromAnotherBar('tabs', 'open_key', actor.venueId, idempotencyKey);
      if (existing) {
        const original = JSON.parse(existing.open_request);
        requireCondition(original.customerName === customerName && original.firstName === firstName && original.lastName === lastName
          && Boolean(original.saveCard) === saveCard && (request.expectedHold === undefined || original.hold === request.expectedHold),
          409, 'idempotency_conflict', 'This key opened a different tab.');
        return { id: existing.id, key: this.#db.prepare(`SELECT key FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' ORDER BY created_at LIMIT 1`).get(existing.id).key };
      }
      requireCondition(!this.payments.requiresSource || (payment?.sourceId && payment.method !== 'simulated'), 422, 'payment_required',
        'Add a card, Apple Pay or Google Pay to open a tab.');
      this.#refuseBlocked(actor);
      this.#holdBudget(actor);
      const config = this.config(actor.venueId);
      requireCondition(config.tabsEnabled, 409, 'tabs_disabled', 'This bar is not running tabs right now. Order rounds in the app instead.');
      // Old clients omit expectedHold. A retry above always uses the original authorization.
      requireCondition(request.expectedHold === undefined || request.expectedHold === config.tabHold, 409, 'hold_changed',
        'The bar changed its tab hold. Nothing was authorized. Open the tab again to continue.');
      requireCondition(!saveCard || config.tabSavedCards, 409, 'saved_cards_off',
        'This bar doesn’t save cards for tabs. Open the tab without saving your card.');
      const spot = this.#spot(request.spot, config);
      requireCondition(!config.paused, 409, 'venue_paused', 'Ordering is paused at this venue.');
      requireCondition(this.#hasMenu(actor.venueId), 422, 'item_unavailable', 'No menu is configured for this venue.');
      requireCondition(!this.#db.prepare(`SELECT 1 FROM tabs WHERE venue_id = ? AND customer_id = ? AND state IN ('opening','open')`)
        .get(actor.venueId, actor.id), 409, 'tab_already_open', 'You already have a tab open here.');
      const word = this.#freeWord(actor.venueId);
      const now = Date.now();
      const noticeAt = nextLocalHour(now, config.timeZone, config.tabCloseHour);
      // Last call was under four hours ago: a tab opened now would run until tomorrow night's. Rounds in the app still work.
      requireCondition(noticeAt - now <= 20 * 3600_000, 409, 'tabs_closed_tonight',
        'Last call has passed, so tabs are closed for tonight. Order rounds in the app instead.');
      const id = randomUUID();
      // The tax rate is fixed when the tab opens, so a later settings change cannot push a tab past its hold.
      const openRequest = JSON.stringify({ customerName, firstName, lastName, taxBps: config.taxBps, hold: config.tabHold, ...(saveCard && { saveCard }) });
      this.#db.prepare(`INSERT INTO tabs(id, venue_id, customer_id, customer_name, customer_first_name, customer_last_name, open_key, open_request,
        word, claim_token, state, notice_at, auto_close_at, business_date, created_at, updated_at, spot)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'opening', ?, ?, ?, ?, ?, ?)`).run(id, actor.venueId, actor.id, customerName, firstName, lastName,
        idempotencyKey, openRequest, word, randomBytes(24).toString('base64url'), noticeAt, noticeAt + config.tabGraceMinutes * 60000,
        businessDate(now, config), now, now, spot);
      const key = this.#newTabHold(this.#tab(id), config.tabHold, payment, null);
      this.#event(actor.venueId, null, 'tab.hold_requested', actor.id, 1, { tabId: id, amount: config.tabHold, saveCard, spot });
      return { id, key };
    });
    await this.#processTabOperation(key);
    await this.#processTabCard(id);
    return this.getTab(actor, id);
  }

  async raiseTabHold(actor, id, request) {
    requireActor(actor, this.#staff, 'customer');
    expectInput(request);
    const { amount, idempotencyKey } = request;
    expectKey(idempotencyKey);
    const payment = paymentChoice(request.payment);
    requireCondition(Number.isSafeInteger(amount) && amount <= maxTabHold, 422, 'invalid_hold',
      `Choose a new limit up to $${maxTabHold / 100}.`);
    const key = transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      const existing = this.#db.prepare(`SELECT key, params FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' AND client_key = ?`)
        .get(tab.id, idempotencyKey);
      if (existing) {
        requireCondition(JSON.parse(existing.params).amount === amount, 409, 'idempotency_conflict', 'This key raised the limit to a different amount.');
        return existing.key;
      }
      requireCondition(tab.state === 'open', 409, 'tab_not_open', 'This tab is not open.');
      requireCondition(amount > tab.hold_amount, 422, 'invalid_hold', 'Choose a limit higher than the current one.');
      requireCondition(!this.#db.prepare(`SELECT 1 FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' AND state IN ('pending','unknown')`)
        .get(tab.id), 409, 'raise_pending', 'A limit change is already being checked with your card.');
      requireCondition(!this.payments.requiresSource || (payment?.sourceId && payment.method !== 'simulated'), 422, 'payment_required',
        'Approve the new limit with your card, Apple Pay or Google Pay.');
      this.#holdBudget(actor);
      this.#event(tab.venue_id, null, 'tab.raise_requested', actor.id, tab.version, { tabId: tab.id, from: tab.hold_amount, to: amount });
      return this.#newTabHold(tab, amount, payment, idempotencyKey);
    });
    await this.#processTabOperation(key);
    return this.getTab(actor, id);
  }

  // Best-effort guest notices sent outside a request's transaction. Tests wait for them with flushNotices().
  #notices = new Set();
  #notifyLater(venueId, customerId, payload) {
    const notice = this.#notifyGuest(venueId, customerId, payload).catch(() => {}).finally(() => this.#notices.delete(notice));
    this.#notices.add(notice);
  }

  // Staff ring a drink on a tab (charged). A guest can't: their own drinks go on as requests (orderTabLine).
  addTabLine(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    return this.#tryTabLine(actor, id, request);
  }

  #tryTabLine(actor, id, request) {
    try { return this.#addTabLine(actor, id, request); } catch (error) {
      // Over the hold with no saved card to add room: ask the guest, once, on their phone. The drink itself stays refused.
      // A guest ordering for themselves is told on the spot instead.
      if (error.code === 'tab_limit' && !error.topUp && actor.role !== 'customer') this.#askGuestForRoom(id);
      throw error;
    }
  }

  #askGuestForRoom(id) {
    const asked = this.#db.prepare(`UPDATE tabs SET room_requested_at = ? WHERE id = ? AND state = 'open' AND room_requested_at IS NULL`).run(Date.now(), id);
    const tab = asked.changes ? this.#tab(id) : null;
    if (tab) this.#notifyLater(tab.venue_id, tab.customer_id, { title: 'Your tab needs more room',
      body: 'Your bartender can’t add the next drink yet. Open Rounds to approve a bigger hold.', url: `/?venue=${encodeURIComponent(tab.venue_id)}#tab` });
  }

  // What the bartender's tap calls. When a drink doesn't fit and the guest saved their card, a bigger hold is placed on that
  // card first; the drink goes on only once that hold is confirmed (T1 unchanged). A declined top-up falls back to asking the
  // guest; an unknown one stays blocked and is retried with its own key.
  async pourTabLine(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    return this.#withRoom(actor, id, request);
  }

  // Self-service tabs: the guest puts a drink request on their own tab from the menu. It holds its room on the tab (S1) but is
  // charged only once a bartender pours it (pourTabRequest); one never poured is dropped at close (S2). Never a charge (S3).
  async orderTabLine(actor, id, request) {
    requireActor(actor, this.#staff, 'customer');
    return this.#withRoom(actor, id, request);
  }

  async #withRoom(actor, id, request) {
    for (let attempt = 0; ; attempt += 1) {
      try { return this.#tryTabLine(actor, id, request); } catch (error) {
        if (error.code !== 'tab_limit' || !error.topUp || attempt >= 2) throw error;
        const outcome = await this.#topUpTab(id, error.needed);
        if (outcome === 'raised') continue;
        requireCondition(outcome !== 'closed', 409, 'tab_not_open', 'This tab is not open. Nothing was added.');
        requireCondition(outcome !== 'pending', 409, 'room_pending', 'Adding room on the guest’s saved card. Try again in a moment.');
        // The tab may have closed while the top-up was out.
        requireCondition(this.#tab(id).state === 'open', 409, 'tab_not_open', 'This tab is not open. Nothing was added.');
        requireCondition(actor.role !== 'customer', 409, 'tab_limit', 'Your saved card didn’t approve more room. Raise your limit, then order it.');
        this.#askGuestForRoom(id);
        throw new DomainError(409, 'tab_limit', 'This drink doesn’t fit in the hold on the guest’s card. We’ve asked the guest to approve more room on their phone.');
      }
    }
  }

  async #topUpTab(id, needed) {
    const work = transaction(this.#db, () => {
      const tab = this.#tab(id);
      if (tab.state !== 'open') return { outcome: 'closed' };
      // One hold change at a time: a pour that finds one in flight waits on it instead of placing another.
      const pending = this.#db.prepare(`SELECT key FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' AND state IN ('pending','unknown')`).get(id);
      if (pending) return { key: pending.key, waiting: true };
      if (!this.#autoRoom(tab)) return { outcome: 'declined' };
      const card = this.#tabCard(id);
      const amount = Math.min(maxTabHold, Math.max(needed, tab.hold_amount + Math.max(4000, this.config(tab.venue_id).tabHold)));
      if (amount < needed || amount <= tab.hold_amount) return { outcome: 'declined' };
      this.#event(tab.venue_id, null, 'tab.topup_requested', 'tab-worker', tab.version, { tabId: id, from: tab.hold_amount, to: amount });
      return { key: this.#newTabHold(tab, amount, null, null, card) };
    });
    if (!work.key) return work.outcome;
    // A top-up already waiting out a backoff is not sent again early.
    await this.#processTabOperation(work.key, Boolean(work.waiting));
    const op = this.#db.prepare('SELECT state FROM tab_operations WHERE key = ?').get(work.key);
    if (op.state === 'failed') return 'declined';
    if (op.state !== 'succeeded') return 'pending';
    return this.#tab(id).hold_amount >= needed ? 'raised' : 'declined';
  }

  // The guest removes their saved card. The tab stays open; adding room then needs their approval again.
  async forgetTabCard(actor, id, request) {
    requireActor(actor, this.#staff, 'customer');
    expectInput(request);
    transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      if (this.#releaseTabCard(tab.id)) this.#event(tab.venue_id, null, 'tab.card_removal_requested', actor.id, tab.version, { tabId: tab.id });
    });
    await this.#settleTabCard(id);
    return this.getTab(actor, id);
  }

  // Saved cards ------------------------------------------------------------------------------------------------------
  #tabCard(tabId) { return this.#db.prepare('SELECT * FROM tab_cards WHERE tab_id = ?').get(tabId); }

  // The saved card may add room: it is saved, the guest has not been asked already, and it has not declined on this tab.
  #autoRoom(tab) {
    return tab.state === 'open' && tab.room_requested_at === null && this.#tabCard(tab.id)?.state === 'saved'
      && this.config(tab.venue_id).tabSavedCards
      && !this.#db.prepare(`SELECT 1 FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' AND state = 'failed'
        AND json_extract(params, '$.merchantInitiated') = 1`).get(tab.id);
  }

  // Inside a transaction: the card is to be removed (tab ended, or the guest asked). True if anything changed.
  #releaseTabCard(tabId) {
    const now = Date.now();
    return this.#db.prepare(`UPDATE tab_cards SET state = 'removing', next_attempt_at = ?, updated_at = ? WHERE tab_id = ? AND state IN ('saving','saved')`)
      .run(now, now, tabId).changes === 1;
  }

  // Runs the card's pending step until it settles or waits on a backoff (a removal may be asked while a save is running).
  async #settleTabCard(tabId) {
    for (let i = 0; i < 3; i += 1) {
      await this.#processTabCard(tabId);
      const card = this.#tabCard(tabId);
      if (!card || !['saving', 'removing'].includes(card.state) || card.next_attempt_at > Date.now()) return;
    }
  }

  #processTabCard(tabId, dueOnly = false) {
    const flight = `card:${tabId}`;
    const running = this.#inflight.get(flight);
    if (running) return running;
    const attempt = this.#attemptTabCard(tabId, dueOnly).finally(() => this.#inflight.delete(flight));
    this.#inflight.set(flight, attempt);
    return attempt;
  }

  async #attemptTabCard(tabId, dueOnly) {
    const now = Date.now();
    const row = transaction(this.#db, () => {
      const card = this.#tabCard(tabId);
      if (!card || !['saving', 'removing'].includes(card.state) || (dueOnly && card.next_attempt_at > now) || (card.leased_until ?? 0) > now) return null;
      this.#db.prepare('UPDATE tab_cards SET attempts = attempts + 1, leased_until = ? WHERE tab_id = ?').run(now + paymentLeaseMs, tabId);
      return { ...card, lease: now + paymentLeaseMs };
    });
    if (!row) return;
    const tab = this.#tab(tabId);
    const update = (changes, where = '') => {
      const keys = Object.keys(changes);
      this.#db.prepare(`UPDATE tab_cards SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE tab_id = ?${where}`)
        .run(...Object.values(changes), Date.now(), tabId);
    };
    try {
      let cardId = row.card_id;
      const hold = this.#db.prepare('SELECT * FROM tab_operations WHERE key = ?').get(row.source_hold_key);
      // Square saves a card only from a payment authorized in the last 24 hours. A removal never saves a card to remove it.
      const tooLate = now - (hold.finished_at ?? hold.created_at) > 23 * 3600_000;
      if (!cardId && (row.state === 'removing' || tooLate)) {
        // A save that never answered may still have made a card: find any the provider holds for this tab and disable them.
        const found = await this.payments.findCards(row.key, { venueId: tab.venue_id, tabId, guestRef: tab.customer_id });
        for (const card of found) await this.payments.disableCard(`${row.key}:remove`, { venueId: tab.venue_id, cardId: card.cardId });
        transaction(this.#db, () => {
          update({ state: this.#tabCard(tabId).state === 'removing' ? 'removed' : 'refused', last_error: tooLate ? 'too_late' : null });
          this.#event(tab.venue_id, null, 'tab.card_removed', 'tab-worker', tab.version, { tabId, found: found.length });
        });
        return;
      }
      if (!cardId) {
        // Saving, or finding out what an unfinished save made before removing it: the same key returns the same card.
        const saved = await this.payments.saveCard(row.key, { venueId: tab.venue_id, tabId, paymentId: hold.provider_id, guestRef: tab.customer_id,
          givenName: tab.customer_first_name, familyName: tab.customer_last_name });
        if (saved?.state !== 'saved') {
          transaction(this.#db, () => {
            const current = this.#tabCard(tabId);
            update({ state: current.state === 'removing' ? 'removed' : 'refused', last_error: saved?.reason ?? 'card_not_saved' });
            this.#event(tab.venue_id, null, 'tab.card_not_saved', 'tab-worker', tab.version, { tabId, reason: saved?.reason ?? null });
          });
          return;
        }
        cardId = saved.cardId;
        transaction(this.#db, () => {
          update({ card_id: saved.cardId, customer_ref: saved.customerRef, last4: saved.last4 ?? null, brand: saved.brand ?? null, last_error: null });
          // Saved only if nothing asked to remove it meanwhile.
          update({ state: 'saved' }, ` AND state = 'saving'`);
          this.#event(tab.venue_id, null, 'tab.card_saved', 'tab-worker', tab.version, { tabId });
        });
      }
      if (this.#tabCard(tabId).state !== 'removing') return;
      await this.payments.disableCard(`${row.key}:remove`, { venueId: tab.venue_id, cardId });
      transaction(this.#db, () => {
        update({ state: 'removed', last_error: null });
        this.#event(tab.venue_id, null, 'tab.card_removed', 'tab-worker', tab.version, { tabId });
      });
    } catch (error) {
      if (!(error instanceof ProviderRetry)) console.error('Saved card step failed unexpectedly', { tabId, error: error?.message });
      if (!this.#closed) update({ last_error: error instanceof ProviderRetry ? error.code : 'provider_error', next_attempt_at: Date.now() + backoff(row.attempts + 1) });
    } finally {
      if (!this.#closed) this.#db.prepare('UPDATE tab_cards SET leased_until = NULL WHERE tab_id = ? AND leased_until = ?').run(tabId, row.lease);
    }
  }

  #addTabLine(actor, id, request) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    expectInput(request);
    const guest = actor.role === 'customer';
    const eligibility = guest ? null : this.#eligibility(actor.venueId, request.eligible);
    const { itemId, idempotencyKey } = request;
    expectKey(idempotencyKey);
    const modifier = request.modifier === '' ? null : request.modifier ?? null;
    requireCondition(modifier === null || (typeof modifier === 'string' && modifier.length <= 100), 422, 'invalid_modifier', 'Select an available option for this item.');
    transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      const existing = this.#db.prepare('SELECT * FROM tab_lines WHERE tab_id = ? AND client_key = ?').get(tab.id, idempotencyKey);
      if (existing) {
        requireCondition(existing.item_id === itemId && existing.modifier === modifier, 409, 'idempotency_conflict', 'This key added a different drink.');
        return;
      }
      requireCondition(tab.state === 'open', 409, 'tab_not_open', 'This tab is not open. Nothing was added.');
      requireCondition(Date.now() < tab.auto_close_at, 409, 'tab_closing', 'This tab is closing for the night. Nothing was added.');
      const config = this.config(tab.venue_id);
      const lines = this.#tabLines(tab.id);
      if (guest) {
        requireCondition(config.tabSelfOrder, 409, 'self_order_off', 'This bar takes tab orders at the bar. Tell your bartender what you’d like.');
        requireCondition(!config.paused, 409, 'venue_paused', 'Ordering is paused at this venue.');
        const waiting = lines.filter((line) => line.removed_at === null && isRequest(line)).length;
        requireCondition(waiting < config.maxOpenRounds, 409, 'too_many_requests',
          `You have ${waiting} ${waiting === 1 ? 'drink' : 'drinks'} waiting for the bartender. Order more once they’re poured.`);
      }
      const spot = guest && request.spot !== undefined ? this.#spot(request.spot, config) : undefined;
      const item = this.#venueItem(tab.venue_id, itemId);
      requireCondition(item?.available, 422, 'item_unavailable', 'That drink is unavailable.');
      requireCondition(modifier === null ? !item.requiredModifier : item.modifiers.includes(modifier),
        422, 'invalid_modifier', `Select an available option for ${item.name}.`);
      requireCondition(config.posRoute !== 'toast_closeout' || item.externalId, 422, 'item_unavailable',
        'That drink is not on this venue’s POS menu.');
      requireCondition(lines.filter((line) => line.removed_at === null).length < maxTabLines, 409, 'tab_full',
        'This tab has as many drinks as one tab can hold. Close it and open another.');
      const { taxBps } = JSON.parse(tab.open_request);
      // The cap (T1): the whole tab after this drink, at the highest tip a tab allows, must fit in the confirmed hold. The
      // guest's requests still waiting count too (S1), so pouring one never needs room the hold doesn't have.
      const projected = this.#tabMoney([...lines, { unit_price: item.price, removed_at: null }], tabTipBps, taxBps, true);
      // Past the largest hold any tab can have, no top-up or guest approval could fit it: start a new tab instead.
      requireCondition(projected.total <= maxTabHold || projected.total <= tab.hold_amount, 409, 'tab_at_max',
        `This tab has reached the $${maxTabHold / 100} limit. Close it and open a new one. Nothing was added.`);
      if (projected.total > tab.hold_amount) {
        // With a saved card and room still possible, the caller adds room first (pourTabLine); otherwise the guest is asked.
        const topUp = this.#autoRoom(tab) && projected.total <= maxTabHold;
        const error = new DomainError(409, 'tab_limit', guest ? (topUp ? 'This drink needs more room on your saved card.'
          : 'This drink doesn’t fit in your tab’s hold. Raise your limit, then order it.') : topUp ? 'This drink needs more room on the guest’s saved card.'
          : 'This drink doesn’t fit in the hold on the guest’s card. We’ve asked the guest to approve more room on their phone.');
        if (topUp) Object.assign(error, { topUp, needed: projected.total });
        throw error;
      }
      const now = Date.now();
      const lineId = randomUUID();
      this.#db.prepare(`INSERT INTO tab_lines(id, tab_id, position, client_key, item_id, name, unit_price, prep_seconds, modifier,
        external_item_id, added_by, added_at, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(lineId, tab.id, lines.length,
        idempotencyKey, item.id, item.name, item.price, item.prepSeconds, modifier, item.externalId ?? null, actor.id, now, guest ? now : null);
      // A tip covers the drinks on the tab when the guest picked it. A drink added after that clears the pick (and any walk-out
      // ask), so the guest picks again for the new total: neither a 0% picked before drinking nor a drink slipped in after the
      // guest asked to close can stand (game-the-system round). A guest's request changes neither: nothing is charged until it
      // is poured, and the pour clears them (S4). Otherwise ordering and cancelling would restart the walk-out wait, and a
      // turned-down request would cost the guest the tip they picked (review finding).
      const repick = !guest && (tab.tip_bps !== null || tab.left_asked_at !== null);
      const changes = { ...(repick && { tip_bps: null, close_requested_at: null, left_asked_at: null }), ...(spot !== undefined && spot !== null && { spot }) };
      if (guest) {
        this.#advanceTab(tab, changes, 'tab.drink_requested', actor.id, { lineId, itemId: item.id, unitPrice: item.price });
        const who = `${tab.customer_first_name ?? tab.customer_name}${(changes.spot ?? tab.spot) ? `, ${spotLabel(changes.spot ?? tab.spot)}` : ''}`;
        this.#queueNotice(tab.venue_id, { role: 'bartender' }, { kind: 'tab-request', title: 'Drink request',
          body: `${who}: ${item.name}${modifier ? ` (${modifier})` : ''}.`, url: '/', collapseId: `request-${lineId}` });
        return;
      }
      this.#advanceTab(tab, changes, 'tab.drink_added', actor.id,
        { itemId: item.id, unitPrice: item.price, eligibilityConfirmed: eligibility, ...(repick && { tipCleared: true }) });
      if (tab.tip_bps !== null) this.#queueNotice(tab.venue_id, { role: 'customer', personId: tab.customer_id }, { kind: 'tab',
        title: 'A drink was added to your tab', body: `${item.name} went on after you picked your tip. Pick your tip again to close.`,
        url: `/?venue=${encodeURIComponent(tab.venue_id)}#tab`, collapseId: `repick-${tab.id}` });
    });
    return this.getTab(actor, id);
  }

  removeTabLine(actor, id, request) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    expectInput(request);
    const { lineId } = request;
    transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      const line = typeof lineId === 'string' && this.#db.prepare('SELECT * FROM tab_lines WHERE tab_id = ? AND id = ?').get(tab.id, lineId);
      requireCondition(line, 404, 'line_not_found', 'That drink is not on this tab.');
      if (line.removed_at !== null) return;
      requireCondition(tab.state === 'open', 409, 'tab_not_open', 'This tab is closed. Ask a manager for a refund instead.');
      const waiting = isRequest(line);
      // A guest withdraws their own request before it's poured; a poured drink comes off only through staff.
      requireCondition(actor.role !== 'customer' || waiting, 403, 'staff_required', 'This drink was poured. Ask your bartender about it.');
      // A bartender fixes a mistake within 10 minutes; after that a drink was likely poured, and only a manager takes it off
      // (game-the-system round: removing served drinks closed a tab with nothing charged). A request not poured yet was never
      // charged, so a bartender can turn it down at any time.
      requireCondition(waiting || actor.role === 'manager' || Date.now() - (line.poured_at ?? line.added_at) <= lineFixWindow, 403, 'manager_required',
        'Only a manager can take off a drink added more than 10 minutes ago.');
      this.#db.prepare('UPDATE tab_lines SET removed_at = ?, removed_by = ? WHERE id = ?').run(Date.now(), actor.id, line.id);
      this.#advanceTab(tab, {}, waiting ? 'tab.request_declined' : 'tab.drink_removed', actor.id, { lineId: line.id, unitPrice: line.unit_price });
      if (waiting && actor.role !== 'customer') this.#queueNotice(tab.venue_id, { role: 'customer', personId: tab.customer_id }, { kind: 'tab',
        title: 'Your bartender can’t make that one', body: `${line.name} came off your tab. Nothing was charged for it.`,
        url: `/?venue=${encodeURIComponent(tab.venue_id)}#tab`, collapseId: `declined-${line.id}` });
    });
    return this.getTab(actor, id);
  }

  // Self-service tabs: a bartender pours a guest's request. Only then is it charged (S2). It already holds its room (S1), checked
  // again here; a tip picked before it is cleared (S4); the tip follows whoever pours (S5). Pouring twice is harmless.
  pourTabRequest(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    expectInput(request);
    const eligibility = this.#eligibility(actor.venueId, request.eligible);
    const { lineId } = request;
    transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      const line = typeof lineId === 'string' && this.#db.prepare('SELECT * FROM tab_lines WHERE tab_id = ? AND id = ?').get(tab.id, lineId);
      requireCondition(line && line.requested_at !== null, 404, 'line_not_found', 'That drink request is not on this tab.');
      requireCondition(line.removed_at === null, 409, 'request_withdrawn', 'That request came off the tab. Nothing to pour.');
      if (line.poured_at !== null) return;
      requireCondition(tab.state === 'open', 409, 'tab_not_open', 'This tab is not open.');
      requireCondition(Date.now() < tab.auto_close_at, 409, 'tab_closing', 'This tab is closing for the night.');
      const { taxBps } = JSON.parse(tab.open_request);
      requireCondition(this.#tabMoney(this.#tabLines(tab.id), tabTipBps, taxBps, true).total <= tab.hold_amount, 409, 'tab_limit',
        'This drink doesn’t fit in the hold on the guest’s card.');
      this.#db.prepare('UPDATE tab_lines SET poured_at = ?, poured_by = ? WHERE id = ?').run(Date.now(), actor.id, line.id);
      const repick = tab.tip_bps !== null || tab.left_asked_at !== null;
      this.#advanceTab(tab, repick ? { tip_bps: null, close_requested_at: null, left_asked_at: null } : {}, 'tab.drink_poured', actor.id,
        { lineId: line.id, itemId: line.item_id, unitPrice: line.unit_price, eligibilityConfirmed: eligibility, ...(repick && { tipCleared: true }) });
      if (tab.tip_bps !== null) this.#queueNotice(tab.venue_id, { role: 'customer', personId: tab.customer_id }, { kind: 'tab',
        title: 'A drink was added to your tab', body: `${line.name} was poured after you picked your tip. Pick your tip again to close.`,
        url: `/?venue=${encodeURIComponent(tab.venue_id)}#tab`, collapseId: `repick-${tab.id}` });
    });
    return this.getTab(actor, id);
  }

  // The guest picks a tip and asks to close. This never charges: a bartender, a manager or the auto-close does (T5).
  requestTabClose(actor, id, request) {
    requireActor(actor, this.#staff, 'customer');
    expectInput(request);
    const { tipBps } = request;
    requireCondition(Number.isSafeInteger(tipBps) && tipBps >= 0 && tipBps <= tabTipBps, 422, 'invalid_tip',
      `A tab tip can be 0 to ${tabTipBps / 100} percent.`);
    transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      requireCondition(tab.state === 'open', 409, 'tab_not_open', 'This tab is not open.');
      if (tab.tip_bps === tipBps && tab.close_requested_at !== null) return;
      requireCondition(request.version === undefined || request.version === tab.version, 409, 'stale_version',
        'Your tab changed. Review the drinks and pick your tip again.');
      this.#advanceTab(tab, { tip_bps: tipBps, close_requested_at: tab.close_requested_at ?? Date.now() }, 'tab.close_requested', actor.id, { tipBps });
    });
    return this.getTab(actor, id);
  }

  // The guest seems to have left without picking a tip. Their phone is asked to pick one; if they don't within 15 minutes,
  // the bartender may close at the 25% tip. Never charges, and asking twice keeps the first time.
  askGuestToClose(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    expectInput(request);
    const asked = transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      requireCondition(tab.state === 'open', 409, 'tab_not_open', 'This tab is not open.');
      if (tab.left_asked_at !== null || tab.tip_bps !== null) return null;
      this.#advanceTab(tab, { left_asked_at: Date.now() }, 'tab.close_asked', actor.id);
      const notice = { kind: 'tab', title: 'Your bartender is closing your tab',
        body: `Pick your tip in Rounds within 15 minutes, or it closes with a ${tabTipBps / 100}% tip.`,
        url: `/?venue=${encodeURIComponent(tab.venue_id)}#tab`, collapseId: `left-${tab.id}` };
      this.#queueNotice(tab.venue_id, { role: 'customer', personId: tab.customer_id }, notice);
      return true;
    });
    return { ...this.getTab(actor, id), asked: Boolean(asked) };
  }

  async closeTab(actor, id, request) {
    requireActor(actor, this.#staff, 'bartender', 'manager');
    expectInput(request);
    const work = transaction(this.#db, () => {
      const tab = this.#scopedTab(actor, id);
      // Closing twice is harmless (T4): the second call reads the result of the first.
      if (['closed', 'released'].includes(tab.state)) return null;
      expectVersion(tab, request.version);
      requireCondition(tab.state === 'open', 409, 'tab_not_open', 'This tab is not open.');
      const tipBps = tab.tip_bps ?? (request.defaultTip === true ? tabTipBps : null);
      requireCondition(tipBps !== null, 409, 'tip_required',
        `Ask the guest to pick a tip on their phone. If they left, close it at the ${tabTipBps / 100}% auto-close tip.`);
      // The 25% close is for a guest who left: they were asked on their phone and had 15 minutes to pick. A tab with no
      // drinks charges nothing, so it closes straight away.
      if (tab.tip_bps === null && this.#tabLines(tab.id).some((line) => line.removed_at === null && !isRequest(line))) {
        requireCondition(this.config(tab.venue_id).walkoutClose, 409, 'walkout_close_off',
          'This bar doesn’t close tabs for guests who left. The tab closes by itself after last call.');
        requireCondition(tab.left_asked_at !== null, 409, 'ask_guest_first',
          `Ask the guest to close first. If they don't pick a tip within 15 minutes, you can close at ${tabTipBps / 100}%.`);
        const wait = tab.left_asked_at + walkoutWait - Date.now();
        requireCondition(wait <= 0, 409, 'walkout_wait',
          `The guest has ${Math.ceil(wait / 60_000)} more minute${Math.ceil(wait / 60_000) === 1 ? '' : 's'} to pick a tip. Nothing was charged.`);
      }
      return this.#closeTabNow(tab, tipBps, actor.id, actor.role);
    });
    if (work) await this.#runTabWork(work);
    return this.getTab(actor, id);
  }

  async #runTabWork({ capture, release, tabId }) {
    if (capture) await this.#processPayment(capture);
    if (release) await this.#processTabOperation(release);
    // The saved card goes once the tab's money is settled.
    if (tabId) await this.#settleTabCard(tabId);
  }

  // Inside a transaction. The order takes the captured hold's id and provider record, is already served and closed, and
  // its capture goes through the ordinary path: ledger, POS sale or the Toast close-out follow from it.
  #closeTabNow(tab, tipBps, actorId, reason) {
    const now = Date.now();
    // Requests nobody poured come off first: only poured drinks are charged (S2). The tab is still open here.
    const all = this.#tabLines(tab.id);
    const unpoured = all.filter((line) => line.removed_at === null && isRequest(line));
    const drop = this.#db.prepare(`UPDATE tab_lines SET removed_at = ?, removed_by = 'tab-close' WHERE id = ?`);
    for (const line of unpoured) drop.run(now, line.id);
    const lines = all.filter((line) => line.removed_at === null && !isRequest(line));
    const closing = { closed_at: now, closed_by: actorId, close_reason: reason };
    if (lines.reduce((sum, line) => sum + line.unit_price, 0) === 0) {
      // Nothing to charge (T7): the hold is released and no Rounds fee is taken.
      this.#advanceTab(tab, { state: 'released', ...closing }, 'tab.released', actorId, { reason, ...(unpoured.length && { unpoured: unpoured.length }) });
      this.#releaseTabCard(tab.id);
      return { release: this.#newTabRelease(tab, tab.hold_key), tabId: tab.id };
    }
    const config = this.config(tab.venue_id);
    const money = this.#tabMoney(lines, tipBps, JSON.parse(tab.open_request).taxBps);
    // T2. Guaranteed by the cap on every drink and the tip ceiling; a breach is a bug, never a charge.
    if (money.total > tab.hold_amount) throw new Error('Tab total exceeds its confirmed hold');
    const hold = this.#db.prepare('SELECT * FROM tab_operations WHERE key = ?').get(tab.hold_key);
    const held = JSON.parse(hold.params);
    const orderId = held.orderId;
    // The tab's tip goes to the bartender who poured the most of it (by price; the first to pour wins a tie), not to whoever
    // happens to close it (game-the-system round: closing other bartenders' tabs swept up their tips).
    const poured = new Map();
    for (const line of lines) {
      const by = line.poured_by ?? line.added_by;
      if (this.#staff.isBartender(tab.venue_id, by)) poured.set(by, (poured.get(by) ?? 0) + line.unit_price);
    }
    const pourer = [...poured].reduce((best, entry) => (best === null || entry[1] > best[1] ? entry : best), null)?.[0] ?? null;
    this.#db.prepare(`INSERT INTO orders(id, venue_id, customer_id, customer_name, customer_first_name, customer_last_name, checkout_key,
      checkout_request, money, currency, owner_id, payment_state, provider_id, fulfillment, word, claim_token, created_at, updated_at,
      expires_at, closed_at, business_date, pos_route, tab_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'USD', ?, 'capture_requested', ?, 'served', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(orderId, tab.venue_id, tab.customer_id, tab.customer_name, tab.customer_first_name, tab.customer_last_name, `tab:${tab.id}`,
        JSON.stringify({ tabId: tab.id, tipBps, closeReason: reason, customerName: tab.customer_name }), JSON.stringify(money),
        pourer ?? (reason === 'bartender' ? actorId : null), hold.provider_id, tab.word, randomBytes(24).toString('base64url'), now, now, held.expiresAt, now,
        tab.business_date, config.posRoute, tab.id);
    const insertLine = this.#db.prepare(`INSERT INTO order_lines(id, order_id, position, item_id, name, unit_price, prep_seconds, modifier,
      external_item_id, prepared) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
    lines.forEach((line, index) => insertLine.run(randomUUID(), orderId, index, line.item_id, line.name, line.unit_price, line.prep_seconds,
      line.modifier, line.external_item_id));
    this.#advanceTab(tab, { state: 'closed', order_id: orderId, tip_bps: tipBps, ...closing }, 'tab.closed', actorId,
      { reason, orderId, total: money.total, hold: tab.hold_amount, ...(unpoured.length && { unpoured: unpoured.length }) });
    this.#event(tab.venue_id, orderId, 'capture_requested', actorId, 1, { tabId: tab.id, total: money.total, authorized: tab.hold_amount });
    if (config.captureFailure) this.#db.prepare('UPDATE venue_config SET capture_failure = 0 WHERE venue_id = ?').run(tab.venue_id);
    this.#releaseTabCard(tab.id);
    return { capture: this.#newPayment(this.#order(orderId), 'capture', { authorizedAmount: tab.hold_amount, tabId: tab.id,
      simulateDecline: config.captureFailure }), tabId: tab.id };
  }

  #processTabOperation(key, dueOnly = false) {
    const running = this.#inflight.get(key);
    if (running) return running;
    const attempt = this.#attemptTabOperation(key, dueOnly).finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, attempt);
    return attempt;
  }

  async #attemptTabOperation(key, dueOnly) {
    const now = Date.now();
    const op = transaction(this.#db, () => {
      const operation = this.#db.prepare('SELECT * FROM tab_operations WHERE key = ?').get(key);
      if (['succeeded', 'failed'].includes(operation.state) || (dueOnly && operation.next_attempt_at > now)) return null;
      if ((operation.leased_until ?? 0) > now) return null;
      this.#db.prepare('UPDATE tab_operations SET attempts = attempts + 1, leased_until = ? WHERE key = ?').run(now + paymentLeaseMs, key);
      return { ...operation, lease: now + paymentLeaseMs };
    });
    if (!op) return;
    let followUp = null;
    try {
      followUp = await this.#settleTabOperation(op);
    } finally {
      if (!this.#closed) this.#db.prepare('UPDATE tab_operations SET leased_until = NULL WHERE key = ? AND leased_until = ?').run(key, op.lease);
    }
    if (followUp) await this.#processTabOperation(followUp);
  }

  async #settleTabOperation(op) {
    const params = JSON.parse(op.params);
    const unknown = (reason) => transaction(this.#db, () => this.#db.prepare(`UPDATE tab_operations SET state = 'unknown', last_error = ?,
      next_attempt_at = ? WHERE key = ? AND state IN ('pending','unknown')`).run(reason, Date.now() + backoff(op.attempts + 1), op.key));
    let evidence;
    try {
      evidence = await this.payments.lookup(op.key, params, op.kind);
      if (!evidence) {
        await this.payments.execute(op.key, op.kind, params);
        evidence = await this.payments.lookup(op.key, params, op.kind);
      }
    } catch (error) {
      unknown(error instanceof ProviderRetry ? error.code : 'provider_error');
      if (!(error instanceof ProviderRetry)) console.error('Tab hold operation failed unexpectedly', { key: op.key, kind: op.kind, error: error?.message });
      return null;
    }
    const result = evidence?.result;
    if (!matchesPayment(op, params, evidence)) {
      unknown('provider_evidence_mismatch');
      return null;
    }
    return transaction(this.#db, () => {
      const changed = this.#db.prepare(`UPDATE tab_operations SET state = ?, provider_id = COALESCE(provider_id, ?), finished_at = ?, last_error = ?
        WHERE key = ? AND state IN ('pending','unknown')`).run(result.state === 'confirmed' ? 'succeeded' : 'failed',
        op.kind === 'authorize' ? result.providerId ?? null : null, Date.now(), result.reason ?? null, op.key);
      if (!changed.changes) return null;
      return this.#applyTabOperation(this.#tab(op.tab_id), op, result);
    });
  }

  // Returns the key of a release to run next, if this outcome needs one.
  #applyTabOperation(tab, op, result) {
    const confirmed = result.state === 'confirmed';
    if (op.kind === 'void') {
      this.#event(tab.venue_id, null, confirmed ? 'tab.hold_released' : 'tab.release_failed', 'payment-worker', tab.version,
        { tabId: tab.id, holdKey: op.hold_key, reason: result.reason });
      return null;
    }
    const amount = JSON.parse(op.params).amount;
    if (!confirmed) {
      if (tab.state === 'opening' && !tab.hold_key) {
        this.#advanceTab(tab, { state: 'declined', closed_at: Date.now() }, 'tab.declined', 'payment-worker', { reason: result.reason });
      } else {
        this.#event(tab.venue_id, null, 'tab.raise_declined', 'payment-worker', tab.version, { tabId: tab.id, amount, reason: result.reason });
      }
      return null;
    }
    if (tab.state === 'opening' && !tab.hold_key) {
      this.#advanceTab(tab, { state: 'open', hold_key: op.key, hold_amount: amount }, 'tab.opened', 'payment-worker', { amount });
      if (JSON.parse(tab.open_request).saveCard === true) {
        const now = Date.now();
        this.#db.prepare(`INSERT INTO tab_cards(tab_id, key, state, source_hold_key, next_attempt_at, created_at, updated_at)
          VALUES (?, ?, 'saving', ?, ?, ?, ?) ON CONFLICT(tab_id) DO NOTHING`).run(tab.id, randomUUID(), op.key, now, now, now);
      }
      return null;
    }
    if (tab.state === 'open' && amount > tab.hold_amount) {
      // The bigger hold replaces the old one, which is released (decision 2).
      const previous = tab.hold_key;
      this.#advanceTab(tab, { hold_key: op.key, hold_amount: amount, room_requested_at: null }, 'tab.hold_raised', 'payment-worker', { from: tab.hold_amount, to: amount });
      if (JSON.parse(op.params).merchantInitiated && this.#tabCard(tab.id)?.state === 'saved') this.#notifyLater(tab.venue_id, tab.customer_id, { title: 'We added room to your tab',
        body: 'A bigger hold is on your saved card. You still pay only for what you drink.', url: `/?venue=${encodeURIComponent(tab.venue_id)}#tab` });
      return this.#newTabRelease(tab, previous);
    }
    // Confirmed after the tab closed or was superseded (T9): nothing may ever be captured from it.
    return this.#newTabRelease(tab, op.key);
  }

  // Bar close: one closing notice per tab (push and in-app), then auto-close after the grace period.
  async #tabClock(venueId) {
    const now = Date.now();
    const noticed = this.#db.prepare(`SELECT * FROM tabs WHERE state = 'open' AND notified_at IS NULL AND notice_at <= ?
      AND (? IS NULL OR venue_id = ?)`).all(now, venueId, venueId);
    const notices = [];
    for (const row of noticed) {
      const tab = transaction(this.#db, () => {
        const current = this.#tab(row.id);
        if (current.state !== 'open' || current.notified_at !== null) return null;
        this.#advanceTab(current, { notified_at: now }, 'tab.closing_notice', 'tab-worker');
        // In the same transaction: the tab is marked notified only together with its queued phone notice.
        this.#queueNotice(current.venue_id, { role: 'customer', personId: current.customer_id }, { kind: 'closing',
          title: 'Bar’s closing', body: 'Close your tab with your bartender. Open tabs close by themselves soon.', url: '/#tab', collapseId: `closing-${current.id}` },
        { transports: ['apns'] });
        return current;
      });
      if (tab) notices.push(this.#notifyGuest(tab.venue_id, tab.customer_id, { title: 'Bar’s closing',
        body: 'Close your tab with your bartender. Open tabs close by themselves soon.', url: `/?venue=${encodeURIComponent(tab.venue_id)}#tab` }));
    }
    // All of tonight's notices go out together, and the worker waits at most a few seconds for slow push services: payment
    // recovery and auto-close share this tick. A notice is best effort; the tab closes on time either way.
    if (notices.length) {
      let timer;
      await Promise.race([Promise.allSettled(notices), new Promise((resolve) => { timer = setTimeout(resolve, 3000); timer.unref?.(); })]);
      clearTimeout(timer);
    }
    const overdue = this.#db.prepare(`SELECT id FROM tabs WHERE state = 'open' AND auto_close_at <= ? AND (? IS NULL OR venue_id = ?)`)
      .all(now, venueId, venueId);
    for (const { id } of overdue) {
      try {
        const work = transaction(this.#db, () => {
          const tab = this.#tab(id);
          return tab.state === 'open' && tab.auto_close_at <= Date.now() ? this.#closeTabNow(tab, tab.tip_bps ?? tabTipBps, 'tab-worker', 'auto') : null;
        });
        if (work) await this.#runTabWork(work);
      } catch (error) { console.error('Tab auto-close skipped a tab', { id, error: error?.message }); }
    }
  }

  // Web Push. VAPID keys are made once per database; nothing is sent unless the server was given a push transport.
  #vapidKeys() {
    const stored = this.#db.prepare(`SELECT value FROM server_keys WHERE name = 'vapid'`).get();
    if (stored) return JSON.parse(stored.value);
    const keys = createVapidKeys();
    this.#db.prepare(`INSERT INTO server_keys(name, value) VALUES ('vapid', ?) ON CONFLICT(name) DO NOTHING`).run(JSON.stringify(keys));
    return JSON.parse(this.#db.prepare(`SELECT value FROM server_keys WHERE name = 'vapid'`).get().value);
  }

  pushKey() { return this.#push ? this.#vapidKeys().publicKey : null; }

  // A deleted account's notification addresses (as guest and as manager, at every bar). Its orders stay as receipts.
  forgetPerson(userId) {
    requireCondition(typeof userId === 'string' && userId.length > 0, 422, 'invalid_person', 'Which account to forget is missing.');
    const { pushSubscriptions, appDevices } = this.forgetAppDevices(userId);
    this.#db.prepare('DELETE FROM venue_vips WHERE customer_id = ?').run(userId);
    this.#db.prepare('DELETE FROM staff_grants WHERE user_id = ?').run(userId);
    // A saved card on an open tab is removed with the account, so no bigger hold is ever placed on it. The tab itself stays
    // open within the hold the guest approved; the bartender closes it as usual.
    const released = transaction(this.#db, () => this.#db.prepare('SELECT id, venue_id, version FROM tabs WHERE customer_id = ?').all(userId)
      .filter((tab) => {
        if (!this.#releaseTabCard(tab.id)) return false;
        this.#event(tab.venue_id, null, 'tab.card_removal_requested', 'account-deletion', tab.version, { tabId: tab.id });
        return true;
      }));
    for (const tab of released) this.#settleTabCard(tab.id).catch(() => { /* The worker keeps trying (saved_card_not_removed). */ });
    return { pushSubscriptions, appDevices };
  }

  // A guest subscribes for tab notices; a manager subscribes a phone for monitoring alerts (src/alerts.mjs).
  subscribePush(actor, request) {
    requireActor(actor, this.#staff, 'customer', 'manager');
    expectInput(request);
    requireCondition(this.#push, 404, 'push_unavailable', 'Notifications are not set up on this server.');
    const { endpoint, keys } = request;
    requireCondition(isPushEndpoint(endpoint) && isPushKeys(keys), 422, 'invalid_subscription', 'This browser’s notification subscription is not supported.');
    transaction(this.#db, () => {
      // A browser that changes hands drops anything still queued for the last person.
      const before = this.#db.prepare('SELECT venue_id, customer_id, role FROM push_subscriptions WHERE endpoint = ?').get(endpoint);
      if (before && (before.venue_id !== actor.venueId || before.customer_id !== actor.id || before.role !== actor.role)) {
        this.#db.prepare(`DELETE FROM notice_outbox WHERE transport = 'web' AND target = ?`).run(endpoint);
      }
      this.#db.prepare(`INSERT INTO push_subscriptions(endpoint, venue_id, customer_id, role, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET venue_id = excluded.venue_id, customer_id = excluded.customer_id, role = excluded.role, p256dh = excluded.p256dh, auth = excluded.auth`)
        .run(endpoint, actor.venueId, actor.id, actor.role, keys.p256dh, keys.auth, Date.now());
      // Each person keeps their five newest devices.
      this.#db.prepare(`DELETE FROM push_subscriptions WHERE venue_id = ? AND customer_id = ? AND role = ? AND endpoint NOT IN
        (SELECT endpoint FROM push_subscriptions WHERE venue_id = ? AND customer_id = ? AND role = ? ORDER BY created_at DESC LIMIT 5)`)
        .run(actor.venueId, actor.id, actor.role, actor.venueId, actor.id, actor.role);
    });
    return { subscribed: true };
  }

  async #notifyGuest(venueId, customerId, payload) {
    if (!this.#push) return;
    const subscriptions = this.#db.prepare(`SELECT * FROM push_subscriptions WHERE venue_id = ? AND customer_id = ? AND role = 'customer'`).all(venueId, customerId);
    const keys = this.#vapidKeys();
    await Promise.all(subscriptions.map(async (subscription) => {
      const status = await sendWebPush(subscription, payload, { keys, subject: this.#push.subject, fetchImpl: this.#push.fetchImpl });
      if ([404, 410].includes(status) && !this.#closed) this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(subscription.endpoint);
    }));
  }

  // ---- Notifications for the iPhone app (APNs) and browsers (Web Push) ---------------------------------------------------
  // A notice is queued in the same transaction as the change it announces (notice_outbox), sent after commit, retried for up
  // to 15 minutes while Apple or the push service can't be reached, then dropped. It never changes an order or moves money.
  // Guests hear about their own orders only; bartenders about their own venue's new orders.

  pushOptions() { return { web: Boolean(this.#push), app: Boolean(this.#apns) }; }

  // The app reports its device token after the person allows notifications. The token moves to whoever signed in last.
  registerAppDevice(actor, request) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    expectInput(request);
    requireCondition(this.#apns, 404, 'push_unavailable', 'Notifications are not set up on this server.');
    requireCondition(isDeviceToken(request.token), 422, 'invalid_device', 'This phone’s notification address is not valid.');
    const token = request.token.toLowerCase();
    transaction(this.#db, () => {
      // A phone that changes hands drops anything still queued for the last person (a retry could carry their pickup code).
      const before = this.#db.prepare('SELECT venue_id, person_id, role FROM apns_devices WHERE token = ?').get(token);
      if (before && (before.venue_id !== actor.venueId || before.person_id !== actor.id || before.role !== actor.role)) {
        this.#db.prepare(`DELETE FROM notice_outbox WHERE transport = 'apns' AND target = ?`).run(token);
      }
      this.#db.prepare(`INSERT INTO apns_devices(token, venue_id, person_id, role, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(token) DO UPDATE SET venue_id = excluded.venue_id, person_id = excluded.person_id, role = excluded.role, created_at = excluded.created_at`)
        .run(token, actor.venueId, actor.id, actor.role, Date.now());
      this.#db.prepare(`DELETE FROM apns_devices WHERE venue_id = ? AND person_id = ? AND role = ? AND token NOT IN
        (SELECT token FROM apns_devices WHERE venue_id = ? AND person_id = ? AND role = ? ORDER BY created_at DESC LIMIT 5)`)
        .run(actor.venueId, actor.id, actor.role, actor.venueId, actor.id, actor.role);
    });
    return { registered: true };
  }

  // Before signing out the app unbinds its phone, so the next person to use it doesn't get this person's notices.
  unregisterAppDevice(actor, request) {
    requireActor(actor, this.#staff, 'customer', 'bartender', 'manager');
    expectInput(request);
    requireCondition(isDeviceToken(request.token), 422, 'invalid_device', 'This phone’s notification address is not valid.');
    const token = request.token.toLowerCase();
    const removed = transaction(this.#db, () => {
      const count = Number(this.#db.prepare('DELETE FROM apns_devices WHERE token = ? AND person_id = ?').run(token, actor.id).changes);
      if (count) this.#db.prepare(`DELETE FROM notice_outbox WHERE transport = 'apns' AND target = ?`).run(token);
      return count;
    });
    return { removed };
  }

  // "Sign out other devices" (a lost phone), removal from a bar's staff and account deletion: the person's phones and browsers
  // stop hearing anything, including notices still waiting to be retried. The app in hand registers again on its next load.
  forgetAppDevices(personId, { venueId = null, roles = null } = {}) {
    const wanted = (row) => (venueId === null || row.venue_id === venueId) && (roles === null || roles.includes(row.role));
    return transaction(this.#db, () => {
      const devices = this.#db.prepare('SELECT token, venue_id, role FROM apns_devices WHERE person_id = ?').all(personId).filter(wanted);
      for (const { token } of devices) {
        this.#db.prepare('DELETE FROM apns_devices WHERE token = ?').run(token);
        this.#db.prepare(`DELETE FROM notice_outbox WHERE transport = 'apns' AND target = ?`).run(token);
      }
      const browsers = this.#db.prepare('SELECT endpoint, venue_id, role FROM push_subscriptions WHERE customer_id = ?').all(personId).filter(wanted);
      for (const { endpoint } of browsers) {
        this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
        this.#db.prepare(`DELETE FROM notice_outbox WHERE transport = 'web' AND target = ?`).run(endpoint);
      }
      return { appDevices: devices.length, pushSubscriptions: browsers.length };
    });
  }

  // Inside a transaction: one outbox row per device that should hear this.
  #queueNotice(venueId, { role, personId = null }, notice, { transports = ['apns', 'web'] } = {}) {
    const now = Date.now();
    const insert = this.#db.prepare(`INSERT INTO notice_outbox(venue_id, transport, target, payload, next_attempt_at, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    let queued = 0;
    if (this.#apns && transports.includes('apns')) {
      const devices = personId
        ? this.#db.prepare('SELECT token FROM apns_devices WHERE venue_id = ? AND role = ? AND person_id = ?').all(venueId, role, personId)
        : this.#db.prepare('SELECT token, person_id FROM apns_devices WHERE venue_id = ? AND role = ?').all(venueId, role)
          // Someone removed from the bar's staff no longer hears about its orders.
          .filter((row) => role !== 'bartender' || this.#staff.isBartender(venueId, row.person_id));
      // "Being made" and "ready" sound different (user, 2026-12-11): the app carries both sounds (scripts/notification-sounds.mjs);
      // an app build without them plays the default sound.
      const payload = JSON.stringify({ aps: { alert: { title: notice.title, body: notice.body }, sound: noticeSounds[notice.kind] ?? 'default', 'thread-id': notice.kind,
        ...(notice.kind === 'ready' && { 'interruption-level': 'active', 'relevance-score': 1 }),
        ...(Number.isSafeInteger(notice.badge) && { badge: notice.badge }) }, url: notice.url, kind: notice.kind, collapseId: notice.collapseId ?? null });
      for (const { token } of devices) { insert.run(venueId, 'apns', token, payload, now, now + 15 * 60_000, now); queued += 1; }
    }
    // Browser notices go to guests only (managers' browsers get monitoring alerts, src/alerts.mjs).
    if (this.#push && transports.includes('web') && role === 'customer' && personId) {
      const payload = JSON.stringify({ title: notice.title, body: notice.body, url: notice.url, tag: 'rounds-order', kind: notice.kind });
      for (const { endpoint } of this.#db.prepare(`SELECT endpoint FROM push_subscriptions WHERE venue_id = ? AND customer_id = ? AND role = 'customer'`).all(venueId, personId)) {
        insert.run(venueId, 'web', endpoint, payload, now, now + 15 * 60_000, now);
        queued += 1;
      }
    }
    if (queued) this.#kickNotices();
  }

  // After the current transaction commits (setImmediate runs after this synchronous work), send what is due.
  #kickNotices() {
    if (this.#noticeKick || this.#closed) return;
    this.#noticeKick = setImmediate(() => { this.#noticeKick = null; this.flushNotices().catch(() => {}); });
    this.#noticeKick.unref?.();
  }

  #pickupCode(order) {
    const title = (value) => String(value).toLowerCase().replace(/(^|[\s-])\p{L}/gu, (letter) => letter.toUpperCase());
    return `${title(colors[order.number % colors.length])} ${order.number}`;
  }

  // First name of the bartender who owns an order, for the guest. Null for the owner account or anyone unknown.
  #bartenderName(venueId, id) {
    if (!id) return null;
    if (id === 'bartender-a' || id === 'bartender-b') return id === 'bartender-a' ? 'Bartender A' : 'Bartender B';
    const person = this.#staff?.directory?.(venueId)?.find((entry) => entry.id === id && entry.id !== 'owner');
    return person?.name?.trim().split(/\s+/)[0] || null;
  }

  #orderNotice(order, changes) {
    if (!this.#push && !this.#apns) return;
    const guest = { role: 'customer', personId: order.customer_id };
    const code = this.#pickupCode(order);
    if (changes.payment_state === 'authorization_confirmed' && changes.fulfillment === 'waiting' && !order.tab_id) {
      const drinks = this.#lines(order.id).length;
      const waiting = this.#db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE venue_id = ? AND fulfillment = 'waiting'
        AND payment_state = 'authorization_confirmed' AND closed_at IS NULL`).get(order.venue_id).n;
      this.#queueNotice(order.venue_id, { role: 'bartender' }, { kind: 'new-order', title: 'New order waiting',
        body: `${code}: ${drinks} ${drinks === 1 ? 'drink' : 'drinks'}.`, url: '/', badge: Number(waiting), collapseId: order.id });
    }
    // Only the capture itself: a declined refund also returns the order to capture_confirmed, and must not repeat these.
    const captured = changes.payment_state === 'capture_confirmed' && (order.payment_state === 'authorization_confirmed' ||
      (order.payment_state.startsWith('capture_') && order.payment_state !== 'capture_confirmed'));
    if (captured && order.tab_id) {
      const total = JSON.parse(order.money).total;
      this.#queueNotice(order.venue_id, guest, { kind: 'tab-closed', title: 'Your tab is closed',
        body: `$${(total / 100).toFixed(2)} charged to your card. Thanks for coming in.`, url: '/#orders', collapseId: order.id });
    } else if (captured && changes.fulfillment === 'preparing') {
      // The guest learns who is making it, by first name only (the name the bar entered for that bartender).
      const name = this.#bartenderName(order.venue_id, changes.owner_id ?? order.owner_id);
      this.#queueNotice(order.venue_id, guest, { kind: 'claimed', title: `${name ?? 'Your bartender'} is making your order`,
        body: `Your pickup code is ${code}. You’ll get a different buzz when it’s ready.`, url: '/#orders', collapseId: order.id });
    } else if (changes.fulfillment === 'ready' && order.fulfillment !== 'ready' && !order.tab_id && (!changes.payment_state || captured)) {
      const ready = this.#db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE venue_id = ? AND customer_id = ? AND fulfillment = 'ready'
        AND closed_at IS NULL`).get(order.venue_id, order.customer_id).n;
      this.#queueNotice(order.venue_id, guest, { kind: 'ready', title: 'Your drinks are ready',
        body: `Head to the bar and show ${code}.`, url: '/#orders', badge: Math.max(1, Number(ready)), collapseId: order.id });
    }
  }

  // Sends what is due. Called after a queued notice commits and on each worker tick (retries). One run at a time.
  // Also waits for the direct notices (#notifyLater). There used to be two methods of this name; the later one silently
  // replaced the earlier, so those were never waited for.
  flushNotices() {
    this.#noticeRun ??= this.#sendNotices().finally(() => { this.#noticeRun = null; });
    return Promise.all([this.#noticeRun, Promise.allSettled([...this.#notices])]).then(() => undefined);
  }

  async #sendNotices() {
    for (let round = 0; round < 10 && !this.#closed; round += 1) {
      const now = Date.now();
      this.#db.prepare('DELETE FROM notice_outbox WHERE expires_at <= ? OR attempts >= 5').run(now);
      const due = this.#db.prepare('SELECT * FROM notice_outbox WHERE next_attempt_at <= ? ORDER BY id LIMIT 50').all(now);
      if (!due.length) return;
      // Leased for a minute so an overlapping caller (another process on the same database) doesn't send it twice.
      const lease = this.#db.prepare('UPDATE notice_outbox SET next_attempt_at = ?, attempts = attempts + 1 WHERE id = ? AND next_attempt_at = ?');
      const mine = due.filter((row) => lease.run(now + 60_000, row.id, row.next_attempt_at).changes === 1);
      await Promise.all(mine.map(async (row) => {
        const result = await this.#deliver(row);
        if (this.#closed) return;
        if (worthRetry(result)) {
          this.#db.prepare('UPDATE notice_outbox SET next_attempt_at = ? WHERE id = ?').run(Date.now() + 15_000 * 2 ** row.attempts, row.id);
          return;
        }
        this.#db.prepare('DELETE FROM notice_outbox WHERE id = ?').run(row.id);
        if (deviceGone(result)) {
          if (row.transport === 'apns') this.#db.prepare('DELETE FROM apns_devices WHERE token = ?').run(row.target);
          else this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(row.target);
        }
      }));
    }
  }

  async #deliver(row) {
    const payload = JSON.parse(row.payload);
    if (row.transport === 'apns') {
      if (!this.#apns) return { status: 400, reason: 'off' };
      const { collapseId, ...body } = payload;
      return this.#apns.send(row.target, body, { collapseId: collapseId ?? undefined });
    }
    const subscription = this.#db.prepare('SELECT * FROM push_subscriptions WHERE endpoint = ?').get(row.target);
    if (!subscription || !this.#push) return { status: 400, reason: 'off' };
    const status = await sendWebPush(subscription, payload, { keys: this.#vapidKeys(), subject: this.#push.subject, fetchImpl: this.#push.fetchImpl });
    return { status: [404, 410].includes(status) ? 410 : status };
  }

  updateConfig(actor, patch) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(patch);
    const entries = Object.entries(patch);
    requireCondition(entries.length > 0, 422, 'invalid_configuration', 'Provide at least one configuration change.');
    for (const [key, value] of entries) {
      requireCondition(Object.hasOwn(configFields, key) && configFields[key].valid(value), 422, 'invalid_configuration',
        'A configuration field has an invalid name or value.');
    }
    // The capture-failure switch is a simulator rehearsal. With a real provider it would be ignored and the guest charged.
    requireCondition(patch.captureFailure !== true || this.payments.kind === 'simulator', 422, 'simulator_only',
      'Simulated capture failures work only with simulated payments.');
    requireCondition(patch.posRoute === undefined || supportedRoutes.has(patch.posRoute), 422, 'route_unsupported',
      'That POS route needs an integration Rounds does not have yet.');
    transaction(this.#db, () => {
      const current = this.config(actor.venueId);
      // "Tonight" under the settings before and after this change: a patch that moves the business day and the route
      // together must not escape the guard by redefining which night is tonight.
      const busy = this.#nightBusy(actor.venueId, current) || this.#nightBusy(actor.venueId, { ...current, ...patch });
      // The business date's definition (time zone, close-out hour) can only move when tonight has no rounds;
      // otherwise moving it first would let the route guard below compare against the wrong night.
      const datingChange = ['timeZone', 'closeoutHour'].some((key) => patch[key] !== undefined && patch[key] !== current[key]);
      if (datingChange) {
        requireCondition(!busy, 409, 'business_day_change_blocked',
          'Change the business day settings after tonight’s close, when no rounds are open.');
      }
      if (patch.posRoute !== undefined && patch.posRoute !== current.posRoute) {
        // Never switch mid-night: every order of a business date must follow one route.
        requireCondition(!busy, 409, 'route_change_blocked', 'Change the POS route after tonight’s close, when no rounds are open.');
        // A close-out venue only sells drinks mapped to Toast items: without any, every checkout would fail.
        requireCondition(patch.posRoute !== 'toast_closeout' || this.#db.prepare(`SELECT 1 FROM catalog_items WHERE venue_id = ?
          AND source = 'toast' AND enabled = 1 LIMIT 1`).get(actor.venueId), 409, 'toast_menu_missing',
          'Import the Toast menu and switch on at least one drink before using the Toast close-out.');
        // Comps can't be rung into the Toast close-out yet (spec §5): take back open comps first.
        requireCondition(patch.posRoute !== 'toast_closeout' || !this.#db.prepare(`SELECT 1 FROM guest_comps LEFT JOIN orders ON orders.id = guest_comps.order_id
          WHERE guest_comps.venue_id = ? AND revoked_at IS NULL AND guest_comps.expires_at > ? AND (guest_comps.order_id IS NULL OR orders.payment_state IN (${neverCharged}))`)
          .get(actor.venueId, Date.now()), 409, 'comps_open', 'Guests here still have comps. Take them back before switching to the Toast close-out.');
        this.#event(actor.venueId, null, 'venue.pos_route_changed', actor.id, null, { from: current.posRoute, to: patch.posRoute });
      }
      this.#db.prepare('INSERT INTO venue_config(venue_id) VALUES (?) ON CONFLICT(venue_id) DO NOTHING').run(actor.venueId);
      const assignments = entries.map(([key]) => `${configFields[key].column} = ?`).join(', ');
      this.#db.prepare(`UPDATE venue_config SET ${assignments} WHERE venue_id = ?`)
        .run(...entries.map(([, value]) => encodeConfig(value)), actor.venueId);
      this.#event(actor.venueId, null, 'configuration_updated', actor.id, null, patch);
    });
    return this.config(actor.venueId);
  }

  #processPayment(key, dueOnly = false, extras = {}) {
    const running = this.#inflight.get(key);
    if (running) return running;
    const attempt = this.#attemptPayment(key, dueOnly, extras).finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, attempt);
    return attempt;
  }

  async #attemptPayment(key, dueOnly, extras) {
    const now = Date.now();
    const op = transaction(this.#db, () => {
      const operation = this.#db.prepare('SELECT * FROM payment_operations WHERE key = ?').get(key);
      if (['succeeded', 'failed'].includes(operation.state) || (dueOnly && operation.next_attempt_at > now)) return null;
      // Another process is talking to the provider about this key; its result will be applied there.
      if ((operation.leased_until ?? 0) > now) return null;
      this.#db.prepare('UPDATE payment_operations SET attempts = attempts + 1, leased_until = ? WHERE key = ?').run(now + paymentLeaseMs, key);
      return { ...operation, lease: now + paymentLeaseMs };
    });
    if (!op) return;
    try {
      await this.#settlePayment(op, extras);
    } finally {
      // Release only our own lease: if it ran out and another process took over, that lease is theirs.
      if (!this.#closed) this.#db.prepare('UPDATE payment_operations SET leased_until = NULL WHERE key = ? AND leased_until = ?').run(key, op.lease);
    }
  }

  async #settlePayment(op, extras) {
    const { key } = op;
    const params = JSON.parse(op.params);
    let evidence;
    try {
      evidence = await this.payments.lookup(key, params, op.kind);
      if (!evidence) {
        await this.payments.execute(key, op.kind, params, extras);
        // Read the provider's committed record independently of the command response.
        evidence = await this.payments.lookup(key, params, op.kind);
      }
    } catch (error) {
      // Anything the adapter did not expect is an unknown outcome too: kept blocked and visible, retried with the same key,
      // whose next attempt reads the provider's record before sending anything.
      this.#markPaymentUnknown(op, error instanceof ProviderRetry ? error.code : 'provider_error');
      if (!(error instanceof ProviderRetry)) console.error('Payment operation failed unexpectedly', { key, kind: op.kind, error: error?.message });
      return;
    }
    const result = evidence?.result;
    if (!matchesPayment(op, params, evidence)) {
      this.#markPaymentUnknown(op, 'provider_evidence_mismatch');
      return;
    }

    transaction(this.#db, () => {
      const changed = this.#db.prepare(`UPDATE payment_operations SET state = ?, finished_at = ?, last_error = ?
        WHERE key = ? AND state IN ('pending','unknown')`)
        .run(result.state === 'confirmed' ? 'succeeded' : 'failed', Date.now(), result.reason ?? null, key);
      if (!changed.changes) return;
      const order = this.#order(op.order_id);
      if (result.state === 'declined') this.#applyDecline(order, op, result.reason);
      else this.#applyPayment(order, op, result, params);
    });
  }

  #markPaymentUnknown(op, reason) {
    const state = `${op.kind === 'authorize' ? 'authorization' : op.kind}_outcome_unknown`;
    transaction(this.#db, () => {
      const changed = this.#db.prepare(`UPDATE payment_operations SET state = 'unknown', last_error = ?, next_attempt_at = ?
        WHERE key = ? AND state IN ('pending','unknown')`).run(reason, Date.now() + backoff(op.attempts + 1), op.key);
      if (!changed.changes) return;
      const order = this.#order(op.order_id);
      if (order.payment_state !== state) this.#advance(order, { payment_state: state }, state, 'payment-worker', { reason });
    });
  }

  #applyDecline(order, op, reason) {
    let changes;
    if (op.kind === 'authorize') {
      changes = { payment_state: reason === 'authorization_expired' ? 'authorization_expired' : 'authorization_failed',
        fulfillment: 'cancelled', closed_at: Date.now() };
    } else if (op.kind === 'capture') {
      changes = { payment_state: reason === 'authorization_expired' ? 'authorization_expired' : 'capture_failed', closed_at: Date.now() };
    } else if (op.kind === 'void') {
      // The hold could not be released. The round can never be served, so it closes and frees its pickup word and the guest's slot;
      // the payment stays flagged as void_failed for a manager to review.
      changes = { payment_state: 'void_failed', fulfillment: 'cancelled', closed_at: Date.now() };
    } else {
      changes = { payment_state: order.refunded > 0 ? 'partially_refunded' : 'capture_confirmed',
        fulfillment: order.fulfillment === 'served' ? 'served' : this.#lines(order.id).every((line) => line.prepared) ? 'ready' : 'preparing' };
      if ((order.refunded > 0 || order.service_issue) && changes.fulfillment !== 'served') changes.fulfillment = 'held';
    }
    this.#advance(order, changes, `${op.kind}_declined`, 'payment-worker', { reason });
  }

  #applyPayment(order, op, result, params) {
    const money = JSON.parse(order.money);
    let changes;
    if (op.kind === 'authorize') {
      changes = { payment_state: 'authorization_confirmed', provider_id: result.providerId, fulfillment: 'waiting' };
    } else if (op.kind === 'capture') {
      // A closed tab's drinks were already handed over: it stays served (the approved tab exception, AGENTS.md).
      changes = { payment_state: 'capture_confirmed', fulfillment: order.tab_id ? 'served' : 'preparing' };
      this.#postLedger(op, money, result.amount);
      if (order.pos_route === 'toast_closeout') changes.pos_state = 'closeout_pending';
      else {
        this.#enqueuePos(order, 'pos_sale', { captureKey: op.key, currency: order.currency, money, total: money.total,
          items: this.#lines(order.id).map((line) => ({ itemId: line.item_id, name: line.name, modifier: line.modifier,
            unitPrice: line.unit_price, quantity: 1 })) });
        if (order.tab_id) this.#enqueuePos(order, 'pos_serve', {});
      }
    } else if (op.kind === 'refund') {
      const refunded = order.refunded + result.amount;
      if (refunded > money.total) throw new Error('Refund exceeds original captured amount');
      changes = { payment_state: refunded === money.total ? 'fully_refunded' : 'partially_refunded', refunded,
        fulfillment: order.fulfillment === 'served' ? 'served' : 'held', closed_at: order.closed_at ?? Date.now() };
      this.#postLedger(op, money, result.amount);
      if (order.pos_route !== 'toast_closeout') this.#enqueuePos(order, 'pos_refund', { refundKey: op.key, amount: result.amount, refunded });
    } else {
      changes = { payment_state: params.expired ? 'authorization_expired' : 'voided', fulfillment: 'cancelled', closed_at: Date.now() };
    }
    this.#advance(order, changes, changes.payment_state, 'payment-worker', { amount: result.amount });
  }

  #postLedger(operation, money, amount) {
    const postings = Object.entries(paymentPostings(operation.kind, money, amount));
    if (postings.reduce((balance, [, amount]) => balance + amount, 0) !== 0) throw new Error('Unbalanced ledger journal');
    const insert = this.#db.prepare('INSERT INTO ledger(operation_key, account, amount) VALUES (?, ?, ?)');
    for (const [account, amount] of postings) insert.run(operation.key, account, amount);
  }

  #enqueuePos(order, type, specifics) {
    const now = Date.now();
    const { revision } = this.#db.prepare(`SELECT COALESCE(MAX(paid_revision), 0) + 1 AS revision FROM outbox WHERE order_id = ?`).get(order.id);
    const params = { venueId: order.venue_id, orderId: order.id, revision, ...specifics };
    this.#db.prepare(`INSERT INTO outbox(key, order_id, type, paid_revision, params, next_attempt_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), order.id, type, revision, JSON.stringify(params), now, now);
    this.#updatePosState(order.id);
  }

  #updatePosState(id) {
    const missing = this.#db.prepare(`SELECT state FROM outbox WHERE order_id = ? AND state != 'synced' ORDER BY paid_revision LIMIT 1`).get(id);
    const synced = this.#db.prepare(`SELECT external_id FROM outbox WHERE order_id = ? AND state = 'synced' ORDER BY paid_revision DESC LIMIT 1`).get(id);
    this.#db.prepare('UPDATE orders SET pos_state = ?, pos_external_id = ? WHERE id = ?')
      .run(missing?.state ?? (synced ? 'synced' : 'not_required'), synced?.external_id ?? null, id);
  }

  #processPos(id, force) {
    const entry = transaction(this.#db, () => {
      const op = this.#db.prepare(`SELECT candidate.* FROM outbox AS candidate WHERE candidate.id = ? AND candidate.state != 'synced'
        AND NOT EXISTS (SELECT 1 FROM outbox AS earlier WHERE earlier.order_id = candidate.order_id
          AND earlier.paid_revision < candidate.paid_revision AND earlier.state != 'synced')`).get(id);
      if (!op || (!force && op.next_attempt_at > Date.now()) || op.last_error?.startsWith('permanent:')) return null;
      this.#db.prepare('UPDATE outbox SET attempts = attempts + 1, last_attempt_at = ? WHERE id = ?').run(Date.now(), id);
      return op;
    });
    if (!entry) return;
    const params = JSON.parse(entry.params);
    let evidence = this.simulator.lookup(entry.key);
    if (!evidence) {
      try {
        this.simulator.execute(entry.key, entry.type, params, { offline: this.config(params.venueId).posOffline });
      } catch (error) {
        if (!(error instanceof SimulatorRetry)) throw error;
        this.#posOutcome(entry, null, error.code);
        return;
      }
      evidence = this.simulator.lookup(entry.key);
    }
    if (!evidence || evidence.kind !== entry.type || JSON.stringify(evidence.params) !== entry.params) {
      this.#posOutcome(entry, null, 'permanent:provider_evidence_mismatch');
    } else if (evidence.result.state !== 'confirmed' || evidence.result.revision !== entry.paid_revision || !evidence.result.externalId) {
      this.#posOutcome(entry, null, `permanent:${evidence.result.reason ?? 'provider_evidence_mismatch'}`);
    } else {
      this.#posOutcome(entry, evidence.result.externalId, null);
    }
  }

  #posOutcome(entry, externalId, reason) {
    transaction(this.#db, () => {
      const changed = this.#db.prepare(`UPDATE outbox SET state = ?, external_id = ?, last_error = ?, next_attempt_at = ?
        WHERE id = ? AND state != 'synced'`).run(reason ? 'blocked' : 'synced', externalId, reason,
        Date.now() + (reason ? backoff(entry.attempts + 1) : 0), entry.id);
      if (!changed.changes) return;
      this.#updatePosState(entry.order_id);
      const order = this.#order(entry.order_id);
      if (!reason || entry.last_error !== reason) {
        this.#event(order.venue_id, order.id, reason ? 'pos_blocked' : 'pos_synced', 'pos-worker', order.version,
          { type: entry.type, revision: entry.paid_revision, reason });
      }
    });
  }

  async tick({ force = false } = {}) {
    await this.#runWork(force);
    try { await this.flushNotices(); } catch (error) { console.error('Notices skipped', { error: error?.message }); }
    await this.#reverifyCloseouts(force);
    // Compare with the payment provider's own records: what a webhook flagged at once, everything else every ten minutes.
    const sweep = force || Date.now() - this.#lastAudit >= auditInterval;
    if (sweep) this.#lastAudit = Date.now();
    try { await this.auditProvider({ dueOnly: !sweep }); } catch (error) { console.error('Provider audit skipped', { error: error?.message }); }
  }

  #lastAudit = 0;

  // ---- The provider's own records: Square webhooks and the payment audit ----------------------------------------------
  // Neither ever moves money or changes an order's payment state. A webhook records refunds and disputes made outside
  // Rounds and asks the worker to read Square again; the audit compares each payment with Square's record and reports.

  // For the Square webhook filter: is this a payment Rounds made (an order or a tab hold)?
  knowsPayment(providerId) { return this.#paymentOwner(providerId) !== null; }

  #paymentOwner(providerId) {
    if (typeof providerId !== 'string' || !providerId) return null;
    const order = this.#db.prepare('SELECT id, venue_id FROM orders WHERE provider_id = ?').get(providerId);
    if (order) return { orderId: order.id, venueId: order.venue_id, tabId: null };
    const hold = this.#db.prepare(`SELECT op.tab_id, tabs.venue_id FROM tab_operations AS op JOIN tabs ON tabs.id = op.tab_id
      WHERE op.provider_id = ? AND op.kind = 'authorize'`).get(providerId);
    return hold ? { orderId: null, tabId: hold.tab_id, venueId: hold.venue_id } : null;
  }

  // A verified Square webhook (server.mjs checks the signature). Each event id is handled once.
  recordProviderEvent(event) {
    requireCondition(event && typeof event.event_id === 'string' && event.event_id.length <= 200 && typeof event.type === 'string',
      422, 'invalid_event', 'Not a payment provider event.');
    return transaction(this.#db, () => {
      if (this.#db.prepare('SELECT 1 FROM provider_events WHERE event_id = ?').get(event.event_id)) return { duplicate: true };
      const object = event.data?.object ?? {};
      const now = Date.now();
      const cents = (money) => (Number.isSafeInteger(money?.amount) && money.amount >= 0 ? money.amount : 0);
      let paymentId = null;
      let objectId = null;
      if (event.type.startsWith('payment.')) { paymentId = object.payment?.id ?? null; objectId = paymentId; }
      const owner = () => this.#paymentOwner(paymentId);
      // Square may deliver events out of order: a refund or dispute that has finished never goes back to an earlier state.
      if (event.type.startsWith('refund.') && object.refund?.id && object.refund.payment_id) {
        const refund = object.refund;
        paymentId = refund.payment_id;
        objectId = refund.id;
        this.#db.prepare(`INSERT INTO provider_refunds(id, payment_id, order_id, amount, status, updated_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET amount = excluded.amount, status = excluded.status, updated_at = excluded.updated_at
          WHERE provider_refunds.status NOT IN ('COMPLETED', 'FAILED', 'REJECTED')`)
          .run(refund.id, paymentId, owner()?.orderId ?? null, cents(refund.amount_money), String(refund.status ?? 'UNKNOWN'), now);
      }
      if (event.type.startsWith('dispute.')) {
        const dispute = object.dispute ?? {};
        const id = dispute.id ?? dispute.dispute_id;
        paymentId = dispute.disputed_payment?.payment_id ?? dispute.payment_id ?? null;
        objectId = id ?? null;
        if (id && paymentId) {
          const found = owner();
          this.#db.prepare(`INSERT INTO disputes(id, payment_id, order_id, venue_id, state, amount, reason, due_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET state = excluded.state, amount = excluded.amount, reason = excluded.reason, due_at = excluded.due_at, updated_at = excluded.updated_at
            WHERE disputes.state NOT IN ('WON', 'LOST', 'ACCEPTED')`)
            .run(String(id), paymentId, found?.orderId ?? null, found?.venueId ?? null, String(dispute.state ?? 'UNKNOWN'), cents(dispute.amount_money),
              dispute.reason ? String(dispute.reason).slice(0, 100) : null, dispute.due_at ? String(dispute.due_at).slice(0, 40) : null, now);
        }
      }
      const found = owner();
      this.#db.prepare('INSERT INTO provider_events(event_id, type, object_id, order_id, received_at) VALUES (?, ?, ?, ?, ?)')
        .run(event.event_id, event.type.slice(0, 80), objectId, found?.orderId ?? null, now);
      if (found) {
        // Read Square again soon: re-check any operation still waiting on this payment, and audit it on the next tick.
        if (found.orderId) this.#db.prepare(`UPDATE payment_operations SET next_attempt_at = MIN(next_attempt_at, ?) WHERE order_id = ? AND state IN ('pending','unknown')`).run(now, found.orderId);
        this.#db.prepare(`UPDATE tab_operations SET next_attempt_at = MIN(next_attempt_at, ?) WHERE provider_id = ? AND state IN ('pending','unknown')`).run(now, paymentId);
        this.#markAudit(paymentId, found, now);
        this.#event(found.venueId, found.orderId, `provider.${event.type.slice(0, 60)}`, 'square-webhook', null, { objectId, ...(found.tabId && { tabId: found.tabId }) });
      }
      return { duplicate: false, matched: Boolean(found) };
    });
  }

  #markAudit(providerId, owner, dueAt) {
    this.#db.prepare(`INSERT INTO provider_audits(provider_id, venue_id, order_id, tab_id, checked_at, due_at) VALUES (?, ?, ?, ?, 0, ?)
      ON CONFLICT(provider_id) DO UPDATE SET due_at = excluded.due_at`).run(providerId, owner.venueId, owner.orderId, owner.tabId, dueAt);
  }

  // What Square's record should say for each payment Rounds knows, given its state right now. null: in flux, check later.
  #auditTargets(venueId, dueOnly, limit, all = false) {
    const now = Date.now();
    const pending = new Set(this.#db.prepare(`SELECT DISTINCT order_id FROM payment_operations WHERE state IN ('pending','unknown')`).all().map((row) => row.order_id));
    const audits = new Map(this.#db.prepare('SELECT * FROM provider_audits WHERE (? IS NULL OR venue_id = ?)').all(venueId, venueId).map((row) => [row.provider_id, row]));
    const stale = (id, changedAt) => {
      const audit = audits.get(id);
      if (all) return true;
      if (dueOnly) return Boolean(audit?.due_at && audit.due_at <= now);
      return !audit || (audit.due_at && audit.due_at <= now) || audit.checked_at < changedAt || now - audit.checked_at > 6 * 3600_000;
    };
    const targets = [];
    for (const order of this.#db.prepare(`SELECT * FROM orders WHERE provider_id IS NOT NULL AND (? IS NULL OR venue_id = ?)
      AND updated_at > ? ORDER BY updated_at DESC`).all(venueId, venueId, now - 30 * 86400_000)) {
      if (pending.has(order.id) || !stale(order.provider_id, order.updated_at)) continue;
      const total = JSON.parse(order.money).total;
      let expect = null;
      if (order.payment_state === 'authorization_confirmed') expect = { status: ['APPROVED'], amount: order.tab_id ? null : total };
      else if (capturedPayments.has(order.payment_state)) expect = { status: ['COMPLETED'], amount: total, refunded: order.refunded };
      else if (['voided', 'authorization_expired', 'capture_failed'].includes(order.payment_state)) expect = { status: ['CANCELED', 'FAILED'] };
      if (expect) targets.push({ providerId: order.provider_id, owner: { venueId: order.venue_id, orderId: order.id, tabId: order.tab_id }, reference: order.id, expect });
    }
    for (const hold of this.#db.prepare(`SELECT op.*, tabs.venue_id, tabs.state AS tab_state, tabs.hold_key, tabs.updated_at AS tab_updated FROM tab_operations AS op
      JOIN tabs ON tabs.id = op.tab_id WHERE op.kind = 'authorize' AND op.state = 'succeeded' AND op.provider_id IS NOT NULL AND (? IS NULL OR tabs.venue_id = ?)
      AND tabs.updated_at > ?`).all(venueId, venueId, now - 30 * 86400_000)) {
      if (this.#db.prepare('SELECT 1 FROM orders WHERE provider_id = ?').get(hold.provider_id) || !stale(hold.provider_id, hold.tab_updated)) continue;
      const release = this.#db.prepare(`SELECT state FROM tab_operations WHERE hold_key = ? AND kind = 'void'`).get(hold.key);
      const params = JSON.parse(hold.params);
      let expect = null;
      if (release?.state === 'succeeded') expect = { status: ['CANCELED'] };
      else if (!release && ['opening', 'open'].includes(hold.tab_state) && hold.hold_key === hold.key) expect = { status: ['APPROVED'], amount: params.amount };
      if (expect) targets.push({ providerId: hold.provider_id, owner: { venueId: hold.venue_id, orderId: null, tabId: hold.tab_id }, reference: params.orderId, expect });
    }
    return targets.slice(0, limit);
  }

  async auditProvider({ venueId = null, dueOnly = false, limit = 40, all = false } = {}) {
    if (!this.payments?.inspect || this.payments.kind === 'simulator') return { checked: 0, mismatches: 0, failed: 0 };
    let checked = 0, mismatches = 0, failed = 0;
    const money = (cents) => `$${(cents / 100).toFixed(2)}`;
    for (const target of this.#auditTargets(venueId, dueOnly, limit, all)) {
      let record;
      try { record = await this.payments.inspect(target.providerId, target.owner.venueId); } catch { failed += 1; continue; }
      if (this.#closed) break;
      const { expect } = target;
      const problems = [];
      if (!record) problems.push('Square has no such payment');
      else {
        if (record.referenceId !== target.reference) problems.push('it belongs to another order');
        if (!expect.status.includes(record.status)) problems.push(`Square says ${record.status}, Rounds expects ${expect.status.join(' or ')}`);
        if (expect.amount != null && record.amount !== expect.amount) problems.push(`Square has ${money(record.amount ?? 0)}, Rounds ${money(expect.amount)}`);
        if (expect.refunded != null && record.refunded !== expect.refunded) problems.push(`Square refunded ${money(record.refunded)}, Rounds ${money(expect.refunded)}`);
      }
      checked += 1;
      if (problems.length) mismatches += 1;
      this.#db.prepare(`INSERT INTO provider_audits(provider_id, venue_id, order_id, tab_id, checked_at, due_at, status, finding, detail) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
        ON CONFLICT(provider_id) DO UPDATE SET venue_id = excluded.venue_id, order_id = excluded.order_id, tab_id = excluded.tab_id, checked_at = excluded.checked_at,
        due_at = NULL, status = excluded.status, finding = excluded.finding, detail = excluded.detail`)
        .run(target.providerId, target.owner.venueId, target.owner.orderId, target.owner.tabId, Date.now(), record?.status ?? null,
          problems.length ? 'provider_record_mismatch' : null, problems.length ? problems.join('; ') : null);
    }
    return { checked, mismatches, failed };
  }

  // Manager: compare every recent payment with Square now.
  async checkProviderNow(actor) {
    requireActor(actor, this.#staff, 'manager');
    return this.auditProvider({ venueId: actor.venueId, limit: 500, all: true });
  }

  // Close-outs: issue a sheet, the manager rings it into Toast, Rounds reads Toast back and verifies.
  #closeoutView(row) {
    return { id: row.id, venueId: row.venue_id, businessDate: row.business_date, revision: row.revision, state: row.state,
      sheet: JSON.parse(row.sheet), findings: JSON.parse(row.findings), createdAt: row.created_at, issuedBy: row.issued_by,
      enteredAt: row.entered_at, enteredBy: row.entered_by, verifiedAt: row.verified_at, lastCheckedAt: row.last_checked_at,
      waivedBy: row.waived_by, waiveReason: row.waive_reason, lastError: row.last_error ? { code: row.last_error, at: row.last_error_at } : null };
  }

  #scopedCloseout(actor, id) {
    const row = typeof id === 'string' && this.#db.prepare('SELECT * FROM closeouts WHERE id = ?').get(id);
    requireCondition(row && row.venue_id === actor.venueId, 404, 'closeout_not_found', 'Close-out not found.');
    return row;
  }

  #expectDate(date) {
    requireCondition(isBusinessDate(date), 422, 'invalid_business_date', 'Choose a valid business date.');
  }

  #buildSheet(venueId, date) {
    const config = this.config(venueId);
    const catalogInfo = new Map(this.#db.prepare('SELECT external_id, category, menu_group FROM catalog_items WHERE venue_id = ? AND external_id IS NOT NULL')
      .all(venueId).map((row) => [row.external_id, row]));
    const orders = this.#db.prepare(`SELECT * FROM orders WHERE venue_id = ? AND pos_route = 'toast_closeout' AND business_date <= ?
      ORDER BY number`).all(venueId, date);
    const isMember = this.#db.prepare('SELECT 1 FROM closeout_members WHERE venue_id = ? AND kind = ? AND ref = ?');
    const blockers = orders.filter((order) => /requested|unknown/.test(order.payment_state))
      .map((order) => ({ orderId: order.id, number: order.number, word: order.word, businessDate: order.business_date, reason: order.payment_state }));
    // A tab still open has drinks already served whose sale is not on any sheet yet: close it before issuing its night.
    blockers.push(...this.#db.prepare(`SELECT id, number, word, business_date FROM tabs WHERE venue_id = ? AND state IN ('opening','open')
      AND business_date <= ? ORDER BY number`).all(venueId, date)
      .map((tab) => ({ tabId: tab.id, number: tab.number, word: tab.word, businessDate: tab.business_date, reason: 'tab_open' })));
    const succeededRefunds = this.#db.prepare(`SELECT * FROM payment_operations WHERE order_id = ? AND kind = 'refund' AND state = 'succeeded'`);
    const sales = orders.filter((order) => capturedPayments.has(order.payment_state) && !isMember.get(venueId, 'sale', order.id)).map((order) => {
      const money = JSON.parse(order.money);
      const refunds = succeededRefunds.all(order.id);
      const refunded = refunds.reduce((total, op) => total + JSON.parse(op.params).amount, 0);
      return { orderId: order.id, businessDate: order.business_date, ownerId: order.owner_id, money,
        refundedSameNightFully: refunded === money.total && refunds.every((op) => op.business_date === order.business_date),
        lines: this.#lines(order.id).map((line) => ({ externalId: line.external_item_id, name: line.name, unitPrice: line.unit_price,
          group: catalogInfo.get(line.external_item_id)?.category ?? '', menu: catalogInfo.get(line.external_item_id)?.menu_group ?? '' })) };
    });
    const refunds = this.#db.prepare(`SELECT op.* FROM payment_operations AS op JOIN orders ON orders.id = op.order_id
      WHERE orders.venue_id = ? AND orders.pos_route = 'toast_closeout' AND op.kind = 'refund' AND op.state = 'succeeded' AND op.business_date <= ?
      ORDER BY op.created_at`).all(venueId, date)
      .filter((op) => !isMember.get(venueId, 'refund', op.key))
      .map((op) => ({ key: op.key, orderId: op.order_id, businessDate: op.business_date, amount: JSON.parse(op.params).amount, at: op.finished_at }));
    return buildCloseout({ businessDate: date, taxBps: config.taxBps, sales, refunds, blockers });
  }

  closeoutDraft(actor, date) {
    requireActor(actor, this.#staff, 'manager');
    this.#expectDate(date);
    return this.#buildSheet(actor.venueId, date);
  }

  issueCloseout(actor, date) {
    requireActor(actor, this.#staff, 'manager');
    this.#expectDate(date);
    const id = transaction(this.#db, () => {
      requireCondition(date <= businessDate(Date.now(), this.config(actor.venueId)), 422, 'future_business_date', 'That business date has not started yet.');
      // Nothing can be owed for a night before the venue's first recorded activity.
      const first = this.#db.prepare('SELECT MIN(created_at) AS at FROM events WHERE venue_id = ?').get(actor.venueId)?.at ?? Date.now();
      requireCondition(date >= businessDate(first, this.config(actor.venueId)), 422, 'before_first_night',
        'Rounds has no activity on or before that business date. Choose a night the bar was open.');
      const revisions = this.#db.prepare('SELECT * FROM closeouts WHERE venue_id = ? AND business_date = ? ORDER BY revision').all(actor.venueId, date);
      requireCondition(!revisions.some((row) => closedOutStates.has(row.state)), 409, 'closeout_frozen',
        'This night was already rung into Toast. Later changes appear on the current night’s sheet.');
      const sheet = this.#buildSheet(actor.venueId, date);
      requireCondition(!sheet.blockers.length, 409, 'closeout_blocked',
        `Resolve ${sheet.blockers.length} uncertain payment${sheet.blockers.length === 1 ? '' : 's'} or open tab${sheet.blockers.length === 1 ? '' : 's'} before issuing this close-out.`);
      this.#db.prepare(`UPDATE closeouts SET state = 'draft' WHERE venue_id = ? AND business_date = ? AND state = 'issued'`).run(actor.venueId, date);
      const closeoutId = randomUUID();
      const revision = (revisions.at(-1)?.revision ?? 0) + 1;
      this.#db.prepare(`INSERT INTO closeouts(id, venue_id, business_date, revision, state, sheet, created_at, issued_by)
        VALUES (?, ?, ?, ?, 'issued', ?, ?, ?)`).run(closeoutId, actor.venueId, date, revision, JSON.stringify(sheet), Date.now(), actor.id);
      this.#event(actor.venueId, null, 'closeout_issued', actor.id, null, { closeoutId, businessDate: date, revision,
        orders: sheet.orderCount, subtotal: sheet.subtotal, tips: sheet.tips });
      return closeoutId;
    });
    return this.getCloseout(actor, id);
  }

  getCloseout(actor, id) {
    requireActor(actor, this.#staff, 'manager');
    return this.#closeoutView(this.#scopedCloseout(actor, id));
  }

  listCloseouts(actor) {
    requireActor(actor, this.#staff, 'manager');
    return this.#db.prepare('SELECT * FROM closeouts WHERE venue_id = ? ORDER BY business_date DESC, revision DESC').all(actor.venueId)
      .map((row) => this.#closeoutView(row));
  }

  markCloseoutEntered(actor, id, request) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    transaction(this.#db, () => {
      const row = this.#scopedCloseout(actor, id);
      requireCondition(Number.isSafeInteger(request.revision) && request.revision === row.revision, 409, 'stale_version',
        'This close-out changed. Refresh it and try again.');
      if (closedOutStates.has(row.state)) return; // Already entered: a repeated tap changes nothing.
      requireCondition(row.state === 'issued', 409, 'stale_version', 'A newer revision of this close-out was issued.');
      const sheet = JSON.parse(row.sheet);
      // Excluded same-night full refunds become members too, so neither the sale nor its refund reappears on a later sheet.
      const members = [...sheet.orders, ...sheet.excludedOrders].map((ref) => ['sale', ref])
        .concat([...sheet.refunds.map((refund) => refund.key), ...sheet.excludedRefunds].map((ref) => ['refund', ref]));
      const taken = this.#db.prepare('SELECT 1 FROM closeout_members WHERE venue_id = ? AND kind = ? AND ref = ?');
      requireCondition(!members.some(([kind, ref]) => taken.get(actor.venueId, kind, ref)), 409, 'closeout_stale',
        'Some of these sales were already rung in on another close-out. Issue this night again.');
      const insert = this.#db.prepare('INSERT INTO closeout_members(venue_id, kind, ref, closeout_id) VALUES (?, ?, ?, ?)');
      for (const [kind, ref] of members) insert.run(actor.venueId, kind, ref, row.id);
      this.#db.prepare(`UPDATE closeouts SET state = 'entered', entered_at = ?, entered_by = ? WHERE id = ?`).run(Date.now(), actor.id, row.id);
      this.#event(actor.venueId, null, 'closeout_entered', actor.id, null, { closeoutId: row.id, businessDate: row.business_date, revision: row.revision });
    });
    return this.getCloseout(actor, id);
  }

  #memberSales(closeoutId) {
    return this.#db.prepare(`SELECT ref FROM closeout_members WHERE closeout_id = ? AND kind = 'sale'`).all(closeoutId).map((row) => row.ref);
  }

  // Toast checks already matched to another close-out never count for this one, whichever bar's it is: the Toast connection
  // serves the whole process (review item g), and check GUIDs are unique across Toast, so a check is only ever one night's.
  #claimedChecks(closeoutId) {
    return this.#db.prepare(`SELECT matched_checks FROM closeouts WHERE id IS NOT ? AND state != 'draft'`).all(closeoutId)
      .flatMap((row) => JSON.parse(row.matched_checks));
  }

  async #compareWithToast(venueId, sheet, roundsPaymentGuid, claimedGuids) {
    const connection = this.#toastAt(venueId);
    requireCondition(connection, 409, 'toast_unavailable', 'No Toast connection is configured for this bar.');
    requireCondition(roundsPaymentGuid, 409, 'payment_type_missing', 'Set the Toast payment type ID for Rounds first.');
    const read = (date) => this.#fromToast(() => connection.listChecks({ businessDate: date, roundsPaymentGuid }));
    const toast = { checksForDate: await read(sheet.businessDate), checksForNextDate: await read(nextDate(sheet.businessDate)), claimedGuids };
    return { ...verifyCloseout(sheet, toast), matched: matchChecks(sheet, toast).matched };
  }

  async #verify(row, actorId) {
    const result = await this.#compareWithToast(row.venue_id, JSON.parse(row.sheet), this.config(row.venue_id).roundsPaymentGuid, this.#claimedChecks(row.id));
    transaction(this.#db, () => {
      const now = Date.now();
      // Another night may have claimed the same Toast check while Toast was being read: one check never settles two nights.
      const claimedNow = new Set(this.#claimedChecks(row.id));
      if (result.matched.some((guid) => claimedNow.has(guid))) return;
      const changed = this.#db.prepare(`UPDATE closeouts SET state = ?, findings = ?, matched_checks = ?, last_checked_at = ?,
        verified_at = CASE WHEN ? = 'verified' THEN COALESCE(verified_at, ?) ELSE NULL END,
        last_error = NULL, last_error_at = NULL WHERE id = ? AND revision = ? AND state = ?`)
        .run(result.state, JSON.stringify(result.findings), JSON.stringify(result.matched), now, result.state, now, row.id, row.revision, row.state);
      if (!changed.changes) return;
      const update = this.#db.prepare(`UPDATE orders SET pos_state = ? WHERE id = ?`);
      // A verified night whose Toast check later changed (voided, edited) goes back to pending until it verifies again.
      if (result.state === 'verified' || row.state === 'verified') {
        for (const orderId of this.#memberSales(row.id)) update.run(result.state === 'verified' ? 'closeout_verified' : 'closeout_pending', orderId);
      }
      if (result.state === row.state && result.state === 'verified') return;
      this.#event(row.venue_id, null, `closeout_${result.state}`, actorId, null,
        { closeoutId: row.id, businessDate: row.business_date, findings: result.findings.map((finding) => finding.code) });
    });
  }

  async verifyCloseoutNow(actor, id) {
    requireActor(actor, this.#staff, 'manager');
    const row = this.#scopedCloseout(actor, id);
    if (['entered', 'discrepancy', 'verified'].includes(row.state)) await this.#verify(row, actor.id);
    else requireCondition(row.state === 'waived', 409, 'closeout_not_entered', 'Mark this close-out entered in Toast first.');
    return this.getCloseout(actor, id);
  }

  // Dry run for the bridge CLI: compares the night's latest sheet (or tonight's draft) with Toast and stores nothing.
  async previewVerification(actor, date) {
    requireActor(actor, this.#staff, 'manager');
    this.#expectDate(date);
    const current = this.#db.prepare(`SELECT * FROM closeouts WHERE venue_id = ? AND business_date = ? AND state != 'draft'
      ORDER BY revision DESC LIMIT 1`).get(actor.venueId, date);
    const sheet = current ? JSON.parse(current.sheet) : this.#buildSheet(actor.venueId, date);
    let roundsPaymentGuid = this.config(actor.venueId).roundsPaymentGuid;
    if (!roundsPaymentGuid && this.#toastAt(actor.venueId)) {
      const rounds = (await this.#fromToast(() => this.#toastAt(actor.venueId).listOtherPaymentTypes()))?.filter((type) => type.name.trim().toLowerCase() === 'rounds') ?? [];
      roundsPaymentGuid = rounds.length === 1 ? rounds[0].guid : null;
    }
    const result = await this.#compareWithToast(actor.venueId, sheet, roundsPaymentGuid, this.#claimedChecks(current?.id ?? null));
    return { businessDate: date, sheetSource: current ? 'closeout' : 'draft', closeoutId: current?.id ?? null, revision: current?.revision ?? null,
      closeoutState: current?.state ?? null, result: result.state, findings: result.findings, stored: false };
  }

  // Redacted support snapshot: settings, counts and states only. No customer names, claim tokens, credentials or event details.
  diagnostics(actor) {
    requireActor(actor, this.#staff, 'manager');
    const venueId = actor.venueId;
    const grouped = (rows) => rows.reduce((out, row) => {
      out[row.a] = row.b === undefined ? row.n : { ...out[row.a], [row.b]: row.n };
      return out;
    }, {});
    const catalog = this.#db.prepare(`SELECT source, COUNT(*) AS items, SUM(enabled) AS enabled, SUM(blocked_reason IS NOT NULL) AS blocked
      FROM catalog_items WHERE venue_id = ? GROUP BY source`).all(venueId);
    return {
      config: this.config(venueId),
      catalog: Object.fromEntries(catalog.map((row) => [row.source, { items: row.items, enabled: row.enabled, blocked: row.blocked }])),
      orders: grouped(this.#db.prepare(`SELECT payment_state AS a, pos_state AS b, COUNT(*) AS n FROM orders WHERE venue_id = ? GROUP BY a, b`).all(venueId)),
      operations: grouped(this.#db.prepare(`SELECT op.kind AS a, op.state AS b, COUNT(*) AS n FROM payment_operations AS op JOIN orders ON orders.id = op.order_id
        WHERE orders.venue_id = ? GROUP BY a, b`).all(venueId)),
      outbox: grouped(this.#db.prepare(`SELECT outbox.state AS a, COUNT(*) AS n FROM outbox JOIN orders ON orders.id = outbox.order_id
        WHERE orders.venue_id = ? GROUP BY a`).all(venueId)),
      closeouts: this.#db.prepare('SELECT * FROM closeouts WHERE venue_id = ? ORDER BY business_date DESC, revision DESC').all(venueId)
        .map((row) => ({ businessDate: row.business_date, revision: row.revision, state: row.state, findings: JSON.parse(row.findings).map((item) => item.code),
          lastCheckedAt: row.last_checked_at })),
    };
  }

  async #reverifyCloseouts(force) {
    if (!this.#toast) return;
    // This runs in the payment worker's tick (review item d). While Toast is rate-limiting or unreachable, the remaining
    // nights are left for later instead of each waiting on Toast in turn, and Toast's Retry-After is honoured.
    if (!force && Date.now() < this.#toastPausedUntil) return;
    // Verified nights of the last week are re-read too, less often: a Toast check voided or edited after verification must surface.
    const due = this.#db.prepare(`SELECT * FROM closeouts WHERE ((state IN ('entered','discrepancy') AND (? OR last_checked_at IS NULL OR last_checked_at <= ?))
      OR (state = 'verified' AND business_date >= ? AND (? OR last_checked_at IS NULL OR last_checked_at <= ?))) AND (? IS NULL OR venue_id = ?)`)
      .all(Number(force), Date.now() - reverifyInterval, addDays(new Date().toISOString().slice(0, 10), -7), Number(force), Date.now() - verifiedReverifyInterval,
        this.#toastVenue, this.#toastVenue);
    for (const row of due) {
      try {
        await this.#verify(row, 'closeout-worker');
      } catch (error) {
        // Toast unreachable or not configured: keep the verdict, record why (a code only, never a message body), retry next interval.
        const code = error instanceof DomainError ? error.code : 'internal_error';
        if (code === 'internal_error') console.error(`close-out re-verification failed: ${error?.name ?? 'Error'}`);
        const now = Date.now();
        this.#db.prepare('UPDATE closeouts SET last_checked_at = ?, last_error = ?, last_error_at = ? WHERE id = ?').run(now, code, now, row.id);
        if (toastOutages.has(code)) {
          this.#toastPausedUntil = now + Math.max(toastPauseMs, error.retryAfterMs ?? 0);
          return;
        }
      }
    }
  }

  // The Toast connection is one per process, so one pause covers every bar's re-checks. A manager's "check now" ignores it.
  #toastPausedUntil = 0;

  // ownerApproves: whether the caller is the owner (the server decides; local and demo managers are). Only the owner waives a
  // close-out Toast disagreed with (user decision, 2026-12-11); a night Toast couldn't be reached for, a manager can.
  waiveCloseout(actor, id, request, { ownerApproves = true } = {}) {
    requireActor(actor, this.#staff, 'manager');
    expectInput(request);
    // Line breaks become spaces; invisible format characters (bidi overrides, zero-width) are refused.
    const reason = typeof request.reason === 'string' ? request.reason.replace(/\s+/g, ' ').trim() : '';
    // Blank-looking letters (Hangul fillers, braille blank) do not count as a written reason.
    const visible = reason.replace(blankLooking, '');
    requireCondition(reason.length >= 10 && reason.length <= 500 && visible.length >= 5 && !/[\p{Cc}\p{Cf}]/u.test(reason) && readableText(reason), 422, 'invalid_reason',
      'Write a reason of 10 to 500 characters, without hidden formatting characters.');
    transaction(this.#db, () => {
      const row = this.#scopedCloseout(actor, id);
      requireCondition(Number.isSafeInteger(request.revision) && request.revision === row.revision, 409, 'stale_version',
        'This close-out changed. Refresh it and try again.');
      requireCondition(['entered', 'discrepancy'].includes(row.state), 409, 'waive_blocked', 'Only an entered close-out that is not verified can be waived.');
      requireCondition(row.state !== 'discrepancy' || ownerApproves, 403, 'owner_required',
        'Toast disagreed with this close-out, so only the owner can waive it. Fix it in Toast and check again, or ask the owner.');
      // A waive answers findings, or a Toast that could not be reached. It is never a way to skip the check altogether.
      requireCondition(row.state === 'discrepancy' || row.last_checked_at !== null || row.last_error_at !== null, 409, 'verify_first',
        'Check this close-out against Toast first. Waive it if Toast reports findings or cannot be reached.');
      this.#db.prepare(`UPDATE closeouts SET state = 'waived', waived_by = ?, waive_reason = ? WHERE id = ?`).run(actor.id, reason, row.id);
      const update = this.#db.prepare(`UPDATE orders SET pos_state = 'closeout_waived' WHERE id = ?`);
      for (const orderId of this.#memberSales(row.id)) update.run(orderId);
      this.#event(actor.venueId, null, 'closeout_waived', actor.id, null, { closeoutId: row.id, businessDate: row.business_date, reason });
    });
    return this.getCloseout(actor, id);
  }

  async #runWork(force, venueId = null) {
    transaction(this.#db, () => {
      const expired = this.#db.prepare(`SELECT * FROM orders WHERE payment_state = 'authorization_confirmed' AND expires_at <= ?
        AND (? IS NULL OR venue_id = ?)`).all(Date.now(), venueId, venueId);
      expired.forEach((order) => this.#startVoid(order, 'payment-worker', true));
      // Hand-offs go to the POS as served once their night is over (or at once when the guest confirms pickup), so a hand-off
      // can be undone all night with no clock (user, 2026-12-11). The money reached the POS at capture; this only marks it served.
      this.#db.prepare(`SELECT * FROM orders WHERE fulfillment = 'served' AND tab_id IS NULL AND (pos_route IS NULL OR pos_route != 'toast_closeout')
        AND closed_at >= ? AND (? IS NULL OR venue_id = ?)
        AND NOT EXISTS (SELECT 1 FROM outbox WHERE outbox.order_id = orders.id AND outbox.type = 'pos_serve')`)
        .all(Date.now() - 7 * 24 * 3600_000, venueId, venueId).filter((order) => this.#nightOver(order)).forEach((order) => this.#sendServedToPos(order));
    });
    const payments = this.#db.prepare(`SELECT op.key FROM payment_operations AS op JOIN orders ON orders.id = op.order_id
      WHERE op.state IN ('pending','unknown') AND (? OR op.next_attempt_at <= ?) AND (? IS NULL OR orders.venue_id = ?)
      ORDER BY op.created_at`).all(Number(force), Date.now(), venueId, venueId);
    // One broken operation must not starve the others or the POS outbox.
    for (const { key } of payments) {
      try { await this.#processPayment(key, !force); } catch (error) { console.error('Payment worker skipped an operation', { key, error: error?.message }); }
    }

    const entries = this.#db.prepare(`SELECT outbox.id FROM outbox JOIN orders ON orders.id = outbox.order_id
      WHERE outbox.state != 'synced' AND (? OR outbox.next_attempt_at <= ?) AND (? IS NULL OR orders.venue_id = ?)
      ORDER BY outbox.id`).all(Number(force), Date.now(), venueId, venueId);
    for (const { id } of entries) {
      try { this.#processPos(id, force); } catch (error) { console.error('POS worker skipped an entry', { id, error: error?.message }); }
    }

    const holds = this.#db.prepare(`SELECT op.key FROM tab_operations AS op JOIN tabs ON tabs.id = op.tab_id
      WHERE op.state IN ('pending','unknown') AND (? OR op.next_attempt_at <= ?) AND (? IS NULL OR tabs.venue_id = ?)
      ORDER BY op.created_at`).all(Number(force), Date.now(), venueId, venueId);
    for (const { key } of holds) {
      try { await this.#processTabOperation(key, !force); } catch (error) { console.error('Tab worker skipped an operation', { key, error: error?.message }); }
    }
    await this.#tabClock(venueId);
    const cards = this.#db.prepare(`SELECT tab_cards.tab_id FROM tab_cards JOIN tabs ON tabs.id = tab_cards.tab_id
      WHERE tab_cards.state IN ('saving','removing') AND (? OR tab_cards.next_attempt_at <= ?) AND (? IS NULL OR tabs.venue_id = ?)`)
      .all(Number(force), Date.now(), venueId, venueId);
    for (const { tab_id: tabId } of cards) {
      try { await this.#processTabCard(tabId, !force); } catch (error) { console.error('Card worker skipped a tab', { tabId, error: error?.message }); }
    }
  }

  #accounting(venueId) {
    const orders = this.#db.prepare('SELECT * FROM orders WHERE venue_id = ? ORDER BY number').all(venueId);
    const operations = this.#db.prepare(`SELECT op.* FROM payment_operations AS op JOIN orders ON orders.id = op.order_id
      WHERE orders.venue_id = ? ORDER BY op.created_at`).all(venueId);
    const ledger = this.#db.prepare(`SELECT ledger.* FROM ledger JOIN payment_operations AS op ON op.key = ledger.operation_key
      JOIN orders ON orders.id = op.order_id WHERE orders.venue_id = ?`).all(venueId);
    const outbox = this.#db.prepare('SELECT outbox.* FROM outbox JOIN orders ON orders.id = outbox.order_id WHERE orders.venue_id = ? ORDER BY outbox.id')
      .all(venueId);
    const tabOperations = this.#db.prepare(`SELECT op.* FROM tab_operations AS op JOIN tabs ON tabs.id = op.tab_id WHERE tabs.venue_id = ?
      ORDER BY op.created_at`).all(venueId);
    const tabs = this.#db.prepare('SELECT id, state, hold_key, order_id FROM tabs WHERE venue_id = ?').all(venueId);
    return { orders, operations, ledger, outbox, tabOperations, tabs };
  }

  #compareSimulator(venueId, { orders, operations, ledger, outbox, tabOperations = [], tabs = [] }) {
    const findings = [];
    const finding = (severity, code, message, orderId) => findings.push({ severity, code, message, ...(orderId && { orderId }) });
    // A tab hold has no order of its own until it is captured, so its findings name the tab.
    const tabFinding = (severity, code, message, tabId) => findings.push({ severity, code, message, tabId });
    this.#disputeFindings(venueId, orders, finding);
    const orderById = new Map(orders.map((order) => [order.id, order]));
    const operationByKey = new Map(operations.map((op) => [op.key, op]));
    const outboxByKey = new Map(outbox.map((op) => [op.key, op]));
    const effects = this.simulator.effects(venueId);
    // With a real provider (Square sandbox) the simulator holds no payment records, so only the local journal, ledger and POS
    // checks apply here; the payments are checked against Square's own dashboard for now.
    const simulatedPayments = this.payments.kind === 'simulator';
    if (!simulatedPayments) this.#providerFindings(venueId, orders, finding, tabFinding);
    const evidenceByKey = new Map(effects.map((effect) => [effect.key, effect]));
    const ledgerByKey = new Map();
    for (const posting of ledger) {
      if (!ledgerByKey.has(posting.operation_key)) ledgerByKey.set(posting.operation_key, new Map());
      ledgerByKey.get(posting.operation_key).set(posting.account, posting.amount);
    }

    // A tab hold's provider record carries the id its order would have; holds never post to the ledger.
    const paymentByOrder = new Map((simulatedPayments ? this.simulator.payments(venueId) : []).map((payment) => [payment.order_id, payment]));
    const tabOpByKey = new Map(tabOperations.map((op) => [op.key, { ...op, order_id: JSON.parse(op.params).orderId }]));
    const tabHoldOrders = new Set([...tabOpByKey.values()].map((op) => op.order_id));
    const tabById = new Map(tabs.map((tab) => [tab.id, tab]));
    const releaseOf = new Map([...tabOpByKey.values()].filter((op) => op.kind === 'void').map((op) => [op.hold_key, op]));
    // A saved card is removed when its tab ends or the guest asks. One the provider keeps refusing to remove is an error;
    // a save still unanswered after an hour is a warning.
    for (const card of this.#db.prepare(`SELECT tab_cards.* FROM tab_cards JOIN tabs ON tabs.id = tab_cards.tab_id WHERE tabs.venue_id = ?
      AND tab_cards.state IN ('saving','removing')`).all(venueId)) {
      if (card.state === 'removing' && (card.last_error !== null || Date.now() - card.updated_at > 15 * 60_000)) {
        tabFinding('error', 'saved_card_not_removed', 'A guest’s saved card could not be removed yet. Rounds keeps trying; check it with the provider.', card.tab_id);
      } else if (card.state === 'saving' && Date.now() - card.created_at > 3600_000) {
        tabFinding('warning', 'saved_card_pending', 'A guest’s card is still being saved for their tab.', card.tab_id);
      }
    }
    for (const op of tabOpByKey.values()) {
      const evidence = evidenceByKey.get(op.key)?.result;
      const params = JSON.parse(op.params);
      if (simulatedPayments && op.state === 'succeeded' && (evidence?.state !== 'confirmed' || evidence.amount !== params.amount ||
        (op.kind === 'void' && evidence.providerId !== params.providerId))) {
        tabFinding('error', 'payment_evidence_mismatch', 'A confirmed tab hold operation lacks matching independent evidence.', op.tab_id);
      }
      if (simulatedPayments && op.state === 'failed' && evidence?.state !== 'declined') {
        tabFinding('error', 'missing_decline_evidence', 'A declined tab hold operation lacks corresponding simulator evidence.', op.tab_id);
      }
      if (op.state === 'unknown' && op.last_error === 'square_already_captured') {
        tabFinding('error', 'captured_outside_rounds', `Square shows a tab hold already captured while Rounds expected ${op.kind === 'void' ? 'to release it' : 'a hold'}. Review it in Square and refund there.`, op.tab_id);
      } else if (['pending', 'unknown'].includes(op.state)) {
        tabFinding('warning', 'tab_hold_pending', `A tab ${op.kind === 'void' ? 'hold release' : 'hold'} still needs verification.`, op.tab_id);
      }
      if (op.kind === 'void' && op.state === 'failed') tabFinding('error', 'tab_release_failed', 'The provider refused to release a tab hold. Review it with the provider.', op.tab_id);
      // Every hold that did not become the tab's order: never captured; voided once Rounds released it; still held while it
      // backs an open tab.
      if (op.kind !== 'authorize' || orderById.has(op.order_id)) continue;
      const payment = paymentByOrder.get(op.order_id);
      if (!payment) continue;
      const tab = tabById.get(op.tab_id);
      const release = releaseOf.get(op.key);
      if (payment.state === 'captured') {
        tabFinding('error', 'tab_hold_captured', 'A tab hold that Rounds did not close out was captured. Review it with the provider and refund the guest.', op.tab_id);
      } else if ((release?.state === 'succeeded' && payment.state !== 'voided') ||
        (op.state === 'succeeded' && !release && payment.state === 'voided') ||
        (tab?.state === 'open' && tab.hold_key === op.key && payment.state !== 'authorized')) {
        tabFinding('error', 'tab_hold_state_mismatch', 'A tab hold’s state at the provider disagrees with Rounds (released, or not held while the tab is open).', op.tab_id);
      }
    }
    for (const effect of effects) {
      const operation = effect.kind.startsWith('pos_') ? outboxByKey.get(effect.key) : operationByKey.get(effect.key) ?? tabOpByKey.get(effect.key);
      if (!operation) finding('error', 'unrecognized_provider_effect', `Simulator recorded ${effect.kind} without a local operation.`, effect.orderId);
      else if (effect.kind !== (operation.kind ?? operation.type) || effect.orderId !== operation.order_id || JSON.stringify(effect.params) !== operation.params) {
        finding('error', 'provider_request_mismatch', 'The independent simulator record differs from the persisted operation.', effect.orderId);
      }
    }

    const confirmedCapture = new Set();
    const pendingCapture = new Set();
    const refundTotals = new Map();
    const pendingRefunds = new Set();
    for (const op of operations) {
      const evidence = evidenceByKey.get(op.key)?.result;
      const params = JSON.parse(op.params);
      if (simulatedPayments && op.state === 'succeeded' && (evidence?.state !== 'confirmed' || evidence.amount !== params.amount ||
        evidence.currency !== params.currency || evidence.providerId !== orderById.get(op.order_id).provider_id)) {
        finding('error', 'payment_evidence_mismatch', 'A confirmed payment operation lacks matching independent evidence.', op.order_id);
      }
      if (simulatedPayments && op.state === 'failed' && evidence?.state !== 'declined') {
        finding('error', 'missing_decline_evidence', 'A declined payment operation lacks corresponding simulator evidence.', op.order_id);
      }
      if (op.state === 'unknown' && op.last_error === 'square_already_captured') {
        finding('error', 'captured_outside_rounds', `Square shows this payment already captured while Rounds expected ${op.kind === 'void' ? 'to release' : 'a hold'}. Review it in Square and refund there if the guest was not served.`, op.order_id);
      }
      if (['pending', 'unknown'].includes(op.state)) {
        finding('warning', 'payment_pending', `The ${op.kind} outcome still needs verification.`, op.order_id);
        if (op.kind === 'capture') pendingCapture.add(op.order_id);
        if (op.kind === 'refund') pendingRefunds.add(op.order_id);
      }
      const postings = ledgerByKey.get(op.key) ?? new Map();
      if (op.state === 'succeeded' && ['capture', 'refund'].includes(op.kind)) {
        const expected = Object.entries(paymentPostings(op.kind, JSON.parse(orderById.get(op.order_id).money), params.amount));
        if (postings.size !== expected.length || expected.some(([account, amount]) => postings.get(account) !== amount)) {
          finding('error', 'ledger_posting_mismatch', 'Ledger postings differ from the confirmed financial operation.', op.order_id);
        }
        if (op.kind === 'capture') confirmedCapture.add(op.order_id);
        else refundTotals.set(op.order_id, (refundTotals.get(op.order_id) ?? 0) + params.amount);
      } else if (postings.size) {
        finding('error', 'unexpected_ledger_posting', 'A ledger posting has no confirmed capture or refund.', op.order_id);
      }
    }

    const overdueBefore = addDays(businessDate(Date.now(), this.config(venueId)), -1);
    const coveredSales = new Set(this.#db.prepare(`SELECT members.ref FROM closeout_members AS members
      JOIN closeouts ON closeouts.id = members.closeout_id WHERE members.venue_id = ? AND members.kind = 'sale'
        AND closeouts.state IN ('verified','waived')`).all(venueId).map((row) => row.ref));
    const posByOrder = new Map(this.simulator.posOrders(venueId).map((pos) => [pos.order_id, pos]));
    const posSales = new Set();
    const posHandoffs = new Set();
    const syncedPos = new Map();
    for (const row of outbox) {
      if (row.type === 'pos_sale') posSales.add(row.order_id);
      if (row.type === 'pos_serve') posHandoffs.add(row.order_id);
      if (row.state !== 'synced') {
        finding(row.last_error?.startsWith('permanent:') ? 'error' : 'warning', 'pos_unsynced',
          `POS operation ${row.type} is ${row.state}.`, row.order_id);
        continue;
      }
      const record = evidenceByKey.get(row.key)?.result;
      if (record?.state !== 'confirmed' || record.externalId !== row.external_id || record.revision !== row.paid_revision) {
        finding('error', 'pos_evidence_mismatch', 'The acknowledged POS operation lacks matching simulator evidence.', row.order_id);
      }
      syncedPos.set(row.order_id, row);
    }

    for (const order of orders) {
      const money = JSON.parse(order.money);
      const payment = paymentByOrder.get(order.id);
      // A tab order captures up to its hold: the captured amount, not the hold, must match the order.
      const charged = order.tab_id ? (payment?.state === 'captured' ? payment.captured : payment && Math.min(payment.amount, money.total)) : payment?.amount;
      if (simulatedPayments && order.provider_id && (!payment || payment.id !== order.provider_id || charged !== money.total || payment.currency !== order.currency)) {
        finding('error', 'payment_record_mismatch', 'The simulator payment record differs from the order snapshot.', order.id);
      }
      if (payment && ((order.payment_state === 'authorization_confirmed' && payment.state !== 'authorized') ||
        (['voided', 'authorization_expired', 'capture_failed'].includes(order.payment_state) && payment.state !== 'voided'))) {
        finding('error', 'authorization_state_mismatch', 'The simulator hold state disagrees with the order authorization or release.', order.id);
      }
      if (order.payment_state === 'void_failed') {
        finding('error', 'void_failed', 'The provider declined the void. The release of this hold requires review.', order.id);
      }
      if (confirmedCapture.has(order.id) !== capturedPayments.has(order.payment_state) ||
        (confirmedCapture.has(order.id) && ((simulatedPayments && payment?.state !== 'captured') || (order.pos_route !== 'toast_closeout' && !posSales.has(order.id)))) ||
        (payment?.state === 'captured' && !confirmedCapture.has(order.id) && !pendingCapture.has(order.id))) {
        finding('error', 'capture_state_mismatch', 'Capture, payment state and POS intent do not agree.', order.id);
      }
      if ((refundTotals.get(order.id) ?? 0) !== order.refunded ||
        (payment && payment.refunded !== order.refunded && !pendingRefunds.has(order.id))) {
        finding('error', 'refund_total_mismatch', 'Refund totals do not agree across the order, operation journal and simulator.', order.id);
      }
      if (order.pos_route === 'toast_closeout' && capturedPayments.has(order.payment_state) && order.business_date < overdueBefore &&
        !coveredSales.has(order.id)) {
        finding('warning', 'closeout_overdue', `This sale from ${order.business_date} is not in a verified or waived close-out.`, order.id);
      }
      if (order.fulfillment === 'served' && !confirmedCapture.has(order.id)) {
        // A tab is served before capture by design; it is an error only once the capture has failed.
        if (!order.tab_id) finding('error', 'unpaid_handoff', 'A served order has no confirmed capture.', order.id);
        else if (!pendingCapture.has(order.id)) finding('error', 'tab_capture_failed', 'A closed tab’s drinks were served but its hold was not captured. Review it with the provider.', order.id);
        else if (Date.now() > order.expires_at) finding('error', 'tab_capture_failed', 'A closed tab’s capture is still unconfirmed after its hold expired. Review it with the provider.', order.id);
      }
      const pos = posByOrder.get(order.id);
      const sync = syncedPos.get(order.id);
      if (sync && (!pos || pos.id !== sync.external_id || pos.revision < sync.paid_revision)) {
        finding('error', 'pos_record_mismatch', 'The POS order differs from its last acknowledged revision.', order.id);
      }
      // A hand-off that can still be undone (its night isn't over) has not been sent to the POS yet (#sendServedToPos), so the
      // POS is not expected to show it served until its pos_serve is queued.
      if (order.pos_state === 'synced' && pos && (pos.refunded !== order.refunded ||
        Boolean(pos.served) !== (order.fulfillment === 'served' && posHandoffs.has(order.id)) || pos.revision !== sync?.paid_revision)) {
        finding('error', 'pos_state_mismatch', 'The synced POS record does not match the order’s refunds or handoff.', order.id);
      }
    }
    for (const id of new Set([...paymentByOrder.keys(), ...posByOrder.keys()])) {
      if (!orderById.has(id) && !tabHoldOrders.has(id)) finding('error', 'orphan_provider_order', 'A simulator order has no local record.', id);
    }
    return findings;
  }

  // Square's side, from the audit and from webhooks: mismatches are errors; payments not compared recently are a warning.
  #providerFindings(venueId, orders, finding, tabFinding) {
    const audits = this.#db.prepare('SELECT * FROM provider_audits WHERE venue_id = ?').all(venueId);
    for (const audit of audits.filter((row) => row.finding)) {
      const message = `Square’s record differs from Rounds: ${audit.detail}. Review it in Square.`;
      if (audit.order_id) finding('error', audit.finding, message, audit.order_id); else tabFinding('error', audit.finding, message, audit.tab_id);
    }
    const checked = new Map(audits.map((row) => [row.provider_id, row.checked_at]));
    const unchecked = orders.filter((order) => order.provider_id && !(checked.get(order.provider_id) > 0) && order.payment_state !== 'authorization_requested').length;
    if (unchecked) finding('warning', 'provider_audit_pending', `${unchecked} payment${unchecked === 1 ? ' has' : 's have'} not been compared with Square yet. Use Check with Square, or wait for the next check.`);
    // Refunds made in Square's dashboard: Square shows more refunded than Rounds recorded.
    const refunded = this.#db.prepare(`SELECT order_id, SUM(amount) AS total FROM provider_refunds WHERE status = 'COMPLETED' AND order_id IS NOT NULL GROUP BY order_id`).all();
    const byId = new Map(orders.map((order) => [order.id, order]));
    for (const row of refunded) {
      const order = byId.get(row.order_id);
      if (order && row.total > order.refunded && !this.#db.prepare(`SELECT 1 FROM payment_operations WHERE order_id = ? AND kind = 'refund' AND state IN ('pending','unknown')`).get(order.id)) {
        finding('error', 'refund_outside_rounds', `Square shows $${(row.total / 100).toFixed(2)} refunded but Rounds recorded $${(order.refunded / 100).toFixed(2)}. Someone refunded in Square directly: record it with the bar and check the guest’s order.`, order.id);
      }
    }
  }

  // Chargebacks: an open dispute is a warning with its deadline; a lost or accepted one means the bank took the money back.
  #disputeFindings(venueId, orders, finding) {
    for (const dispute of this.#db.prepare('SELECT * FROM disputes WHERE venue_id = ?').all(venueId)) {
      const amount = `$${(dispute.amount / 100).toFixed(2)}`;
      if (['LOST', 'ACCEPTED'].includes(dispute.state)) finding('error', 'dispute_lost', `A ${amount} chargeback was ${dispute.state.toLowerCase()}: the bank took the money back.`, dispute.order_id);
      else if (dispute.state !== 'WON') finding('warning', 'payment_disputed', `The guest disputed ${amount} (${dispute.reason ?? 'no reason given'}). Respond in Square${dispute.due_at ? ` by ${dispute.due_at.slice(0, 10)}` : ''}.`, dispute.order_id);
    }
  }

  // Refunds are never rung into Toast (spec §6). Listing them lets the accountant reconcile Toast gross against Rounds net.
  #closeoutExport(venueId, { orders, operations }) {
    const toastOrders = new Map(orders.filter((order) => order.pos_route === 'toast_closeout').map((order) => [order.id, order]));
    const excluded = new Set(this.#db.prepare(`SELECT sheet FROM closeouts WHERE venue_id = ? AND state IN ('entered','verified','discrepancy','waived')`)
      .all(venueId).flatMap((row) => JSON.parse(row.sheet).excludedOrders));
    const members = new Set(this.#db.prepare(`SELECT ref FROM closeout_members WHERE venue_id = ? AND kind = 'sale'`).all(venueId).map((row) => row.ref));
    const refunds = operations.filter((op) => op.kind === 'refund' && op.state === 'succeeded' && toastOrders.has(op.order_id));
    const sameNightFull = (order) => {
      const own = refunds.filter((op) => op.order_id === order.id);
      return own.reduce((total, op) => total + JSON.parse(op.params).amount, 0) === JSON.parse(order.money).total &&
        own.every((op) => op.business_date === order.business_date);
    };
    const listed = refunds.filter((op) => {
      const order = toastOrders.get(op.order_id);
      return !excluded.has(order.id) && (members.has(order.id) || !sameNightFull(order));
    }).map((op) => ({ key: op.key, orderId: op.order_id, amount: JSON.parse(op.params).amount, businessDate: op.business_date, at: op.finished_at }));
    return { refundsNotInToast: listed, toastGrossExceedsNetBy: listed.reduce((total, refund) => total + refund.amount, 0) };
  }

  // The manager's opening page (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §1): tonight at this bar
  // in a few numbers. Read-only, whole cents, from the same rows as everything else; nothing here moves money.
  #tonight(venueId, accounting, now = Date.now()) {
    const config = this.config(venueId);
    const today = businessDate(now, config);
    const nightStart = (at) => nextLocalHour(at - 24 * 3600_000, config.timeZone, config.closeoutHour);
    const start = nightStart(now);
    const open = this.#db.prepare(`SELECT * FROM orders WHERE venue_id = ? AND closed_at IS NULL AND tab_id IS NULL`).all(venueId);
    const waiting = open.filter((order) => order.payment_state === 'authorization_confirmed' && !order.owner_id && order.expires_at > now);
    const working = open.filter((order) => order.owner_id && ['capture_requested', 'capture_confirmed'].includes(order.payment_state));
    const served = this.#db.prepare(`SELECT * FROM orders WHERE venue_id = ? AND business_date = ? AND fulfillment = 'served'
      AND tab_id IS NULL AND closed_at IS NOT NULL`).all(venueId, today);
    const average = (rows) => (rows.length ? Math.round(rows.reduce((sum, order) => sum + (order.closed_at - order.created_at), 0) / rows.length / 1000) : null);
    const captures = this.#db.prepare(`SELECT orders.money, orders.owner_id FROM payment_operations AS op JOIN orders ON orders.id = op.order_id
      WHERE orders.venue_id = ? AND op.kind = 'capture' AND op.state = 'succeeded' AND orders.business_date = ?`).all(venueId, today)
      .map((row) => JSON.parse(row.money));
    const refunds = this.#db.prepare(`SELECT COALESCE(SUM(json_extract(op.params, '$.amount')), 0) AS cents FROM payment_operations AS op
      JOIN orders ON orders.id = op.order_id WHERE orders.venue_id = ? AND op.kind = 'refund' AND op.state = 'succeeded' AND op.business_date = ?`)
      .get(venueId, today).cents;
    const tabRequests = this.#db.prepare(`SELECT COUNT(*) AS n FROM tab_lines JOIN tabs ON tabs.id = tab_lines.tab_id WHERE tabs.venue_id = ?
      AND tabs.state = 'open' AND tab_lines.requested_at IS NOT NULL AND tab_lines.requested_at < ? AND tab_lines.poured_at IS NULL
      AND tab_lines.removed_at IS NULL`).get(venueId, now - 5 * 60_000).n;
    const bartenders = new Map();
    for (const order of served) {
      const entry = bartenders.get(order.owner_id) ?? { id: order.owner_id, rounds: 0, rows: [] };
      entry.rounds += 1;
      entry.rows.push(order);
      bartenders.set(order.owner_id, entry);
    }
    for (const order of working) if (!bartenders.has(order.owner_id)) bartenders.set(order.owner_id, { id: order.owner_id, rounds: 0, rows: [] });
    const vips = new Map(this.#vips(venueId).map((vip) => [vip.customerId, vip]));
    const here = new Set([
      ...this.#db.prepare('SELECT customer_id FROM orders WHERE venue_id = ? AND created_at >= ?').all(venueId, start).map((row) => row.customer_id),
      ...this.#db.prepare(`SELECT customer_id FROM tabs WHERE venue_id = ? AND state IN ('opening','open')`).all(venueId).map((row) => row.customer_id)]);
    // Rounds per 15 minutes since the night began, and the same stretch of the same night last week.
    const slot = 15 * 60_000;
    const buckets = (from, to) => {
      const counts = Array.from({ length: Math.max(1, Math.ceil((to - from) / slot)) }, () => 0);
      for (const row of this.#db.prepare('SELECT created_at FROM orders WHERE venue_id = ? AND created_at >= ? AND created_at < ?').all(venueId, from, to)) {
        counts[Math.floor((row.created_at - from) / slot)] += 1;
      }
      return counts;
    };
    const weekAgo = nightStart(now - 7 * 24 * 3600_000);
    return {
      businessDate: today, nightStart: start,
      needsYou: { unknownPayments: [...accounting.operations, ...accounting.tabOperations].filter((op) => ['pending', 'unknown'].includes(op.state)).length
          + accounting.orders.filter((order) => order.payment_state === 'void_failed').length,
        heldRounds: open.filter((order) => order.service_issue !== null).length, tabRequestsWaiting: tabRequests,
        disputesOpen: this.#db.prepare(`SELECT COUNT(*) AS n FROM guest_disputes WHERE venue_id = ? AND state = 'open'`).get(venueId).n,
        posNotSynced: accounting.outbox.filter((row) => row.state !== 'synced').length },
      rush: { waitingToClaim: waiting.length, oldestWaitSeconds: waiting.length ? Math.round((now - Math.min(...waiting.map((order) => order.created_at))) / 1000) : null,
        beingMade: working.filter((order) => order.fulfillment !== 'ready' && order.service_issue === null).length,
        readyNotPicked: working.filter((order) => order.fulfillment === 'ready').length, averageSeconds: average(served) },
      money: { sales: captures.reduce((sum, money) => sum + money.total, 0), tips: captures.reduce((sum, money) => sum + money.tip, 0), refunds,
        openTabsHeld: this.#db.prepare(`SELECT COALESCE(SUM(hold_amount), 0) AS cents FROM tabs WHERE venue_id = ? AND state = 'open'`).get(venueId).cents },
      people: { bartenders: [...bartenders.values()].map((entry) => ({ id: entry.id, name: this.#bartenderName(venueId, entry.id), rounds: entry.rounds,
          averageSeconds: average(entry.rows), making: working.filter((order) => order.owner_id === entry.id).length }))
          .sort((a, b) => b.rounds - a.rounds || b.making - a.making),
        vipsHere: [...here].filter((id) => vips.has(id)).map((id) => vips.get(id)) },
      trend: { slotMinutes: 15, tonight: buckets(start, now + 1), lastWeek: buckets(weekAgo, weekAgo + (now + 1 - start)) },
    };
  }

  dashboard(actor) {
    requireActor(actor, this.#staff, 'manager');
    const accounting = this.#accounting(actor.venueId);
    const { orders, operations, ledger, outbox } = accounting;
    let captured = 0;
    let refunded = 0;
    const operationKinds = new Map(operations.map((op) => [op.key, op.kind]));
    for (const posting of ledger) {
      if (posting.account !== 'provider_clearing') continue;
      if (operationKinds.get(posting.operation_key) === 'capture') captured += posting.amount;
      if (operationKinds.get(posting.operation_key) === 'refund') refunded -= posting.amount;
    }
    return {
      metrics: { orders: orders.length, captured, refunded, pendingPos: outbox.filter((row) => row.state !== 'synced').length,
        uncertainPayments: [...operations, ...accounting.tabOperations].filter((op) => ['pending', 'unknown'].includes(op.state)).length +
          orders.filter((order) => order.payment_state === 'void_failed').length,
        ledgerBalance: ledger.reduce((sum, posting) => sum + posting.amount, 0) },
      outbox: outboxSlice(outbox).map((row) => ({ id: row.id, orderId: row.order_id, type: row.type, state: row.state,
        attempts: row.attempts, nextAttemptAt: row.state === 'synced' ? null : row.next_attempt_at,
        lastAttemptAt: row.last_attempt_at, lastError: row.last_error, externalId: row.external_id, createdAt: row.created_at })),
      events: this.#db.prepare('SELECT * FROM events WHERE venue_id = ? ORDER BY id DESC LIMIT 200').all(actor.venueId)
        .map((row) => ({ id: row.id, orderId: row.order_id, type: row.type, actorId: row.actor_id, version: row.version,
          createdAt: row.created_at, detail: JSON.parse(row.detail) })),
      reconciliation: this.#compareSimulator(actor.venueId, accounting),
      vips: this.#vips(actor.venueId),
      tonight: this.#tonight(actor.venueId, accounting),
      disputes: this.#openDisputes(actor.venueId),
      grants: this.#grants(actor.venueId),
      undos: this.#undos(actor.venueId),
      closeoutExport: this.#closeoutExport(actor.venueId, accounting),
      integrations: [
        this.payments.kind === 'simulator'
          ? { name: 'Payments', state: 'simulation', detail: 'Persistent local provider simulator' }
          : { name: 'Payments', state: 'sandbox', detail: this.payments.label },
        { name: 'Point of sale', state: 'simulation', detail: 'Persistent local sale, refund and handoff records' },
        this.payments.kind === 'simulator'
          ? { name: 'Square', state: 'disabled', detail: 'Awaiting sandbox and hardware verification' }
          : { name: 'Square', state: 'sandbox', detail: 'Test cards only. Production Square is not enabled.' },
        { name: 'Merchant settlement', state: 'unverified', detail: 'Payout and bank deposit evidence unavailable' },
      ],
    };
  }

  async reconcile(actor) {
    requireActor(actor, this.#staff, 'manager');
    await this.#runWork(true, actor.venueId);
    return this.dashboard(actor);
  }

  // ---- Monitoring (src/alerts.mjs) --------------------------------------------------------------------------------------
  // Read-only facts for the ops status and the alert loop, across every venue. Nothing personal: no guest names or ids,
  // claim tokens or card data. Orders are named by their number and money is in cents. `ref` values are internal keys used
  // only to tell items apart; alerts.mjs hashes them and never prints them.
  opsSnapshot({ now = Date.now() } = {}) {
    const amountOf = (params) => { try { const { amount } = JSON.parse(params); return Number.isSafeInteger(amount) ? amount : null; } catch { return null; } };
    const venueIds = [...new Set([...Object.keys(venues),
      ...this.#db.prepare('SELECT venue_id FROM orders UNION SELECT venue_id FROM tabs').all().map((row) => row.venue_id)])];
    const payments = this.#db.prepare(`SELECT orders.venue_id, orders.number, op.key, op.kind, op.state, op.params, op.created_at
      FROM payment_operations AS op JOIN orders ON orders.id = op.order_id WHERE op.state IN ('pending','unknown')`).all()
      .map((row) => ({ venueId: row.venue_id, orderNumber: row.number, kind: row.kind, state: row.state, amount: amountOf(row.params),
        since: row.created_at, ref: row.key }));
    const tabOperations = this.#db.prepare(`SELECT tabs.venue_id, op.key, op.kind, op.state, op.params, op.created_at
      FROM tab_operations AS op JOIN tabs ON tabs.id = op.tab_id WHERE op.state IN ('pending','unknown')`).all()
      .map((row) => ({ venueId: row.venue_id, kind: row.kind, state: row.state, amount: amountOf(row.params), since: row.created_at, ref: row.key }));
    const captureFailures = this.#db.prepare(`SELECT orders.venue_id, orders.number, orders.tab_id, op.key, op.params, op.finished_at
      FROM payment_operations AS op JOIN orders ON orders.id = op.order_id
      WHERE op.kind = 'capture' AND op.state = 'failed' AND op.finished_at >= ?`).all(now - 24 * 3600_000)
      .map((row) => ({ venueId: row.venue_id, orderNumber: row.number, tab: row.tab_id !== null, amount: amountOf(row.params),
        since: row.finished_at, ref: row.key }));
    const pos = this.#db.prepare(`SELECT orders.venue_id, orders.number, outbox.id, outbox.type, outbox.state, outbox.last_error, outbox.created_at
      FROM outbox JOIN orders ON orders.id = outbox.order_id WHERE outbox.state != 'synced'`).all()
      .map((row) => ({ venueId: row.venue_id, orderNumber: row.number, type: row.type,
        blocked: row.state === 'blocked' || Boolean(row.last_error?.startsWith('permanent:')), since: row.created_at, ref: String(row.id) }));
    // Each night's latest revision only: a discrepancy, or a Toast read that failed.
    const closeouts = this.#db.prepare(`SELECT c.id, c.venue_id, c.business_date, c.state, c.last_error, c.last_error_at, c.last_checked_at, c.created_at
      FROM closeouts AS c WHERE (c.state = 'discrepancy' OR (c.last_error IS NOT NULL AND c.state IN ('entered','discrepancy','verified')))
        AND c.revision = (SELECT MAX(revision) FROM closeouts AS latest WHERE latest.venue_id = c.venue_id AND latest.business_date = c.business_date)`).all()
      .map((row) => ({ venueId: row.venue_id, businessDate: row.business_date, state: row.state, failed: row.last_error !== null,
        since: row.last_error_at ?? row.last_checked_at ?? row.created_at, ref: row.id }));
    // Open chargebacks, and any that changed in the last week (so a lost one is reported, then clears).
    const disputes = this.#db.prepare(`SELECT disputes.id, disputes.venue_id, disputes.state, disputes.amount, disputes.due_at, disputes.updated_at, orders.number,
      orders.money FROM disputes LEFT JOIN orders ON orders.id = disputes.order_id
      WHERE disputes.state NOT IN ('WON','LOST','ACCEPTED','INQUIRY_CLOSED') OR disputes.updated_at >= ?`).all(now - 7 * 24 * 3600_000)
      .map((row) => ({ venueId: row.venue_id, orderNumber: row.number ?? null, state: row.state, amount: row.amount, dueAt: row.due_at,
        since: row.updated_at, ref: row.id,
        // With bars' own Square accounts, Square keeps Rounds' share with Rounds when a chargeback is lost: the owner repays it.
        roundsFee: this.payments.platform && row.money ? roundsShare(JSON.parse(row.money).total) : 0 }));
    // The reconciliation report's errors, from the same code as the manager's dashboard.
    const numbers = new Map(this.#db.prepare('SELECT id, number FROM orders').all().map((row) => [row.id, row.number]));
    const reconciliation = venueIds.map((venueId) => {
      try {
        const errors = this.#compareSimulator(venueId, this.#accounting(venueId)).filter((finding) => finding.severity === 'error')
          .map((finding) => ({ code: finding.code, orderNumber: numbers.get(finding.orderId) ?? null,
            ref: `${finding.code}:${finding.orderId ?? finding.tabId ?? ''}` }));
        return { venueId, failed: false, errors };
      } catch (error) {
        console.error('Ops snapshot could not reconcile a venue', { venueId, error: error?.message });
        return { venueId, failed: true, errors: [] };
      }
    });
    return { now, venues: venueIds, payments, tabOperations, captureFailures, pos, closeouts, disputes, reconciliation };
  }

  alertStates() {
    return this.#db.prepare('SELECT * FROM ops_alerts').all().map((row) => ({ ...row, members: JSON.parse(row.members) }));
  }

  saveAlertState({ key, name, venueId = null, state, openedAt, nextAt = null, resolvedAt = null, members = [], now = Date.now() }) {
    this.#db.prepare(`INSERT INTO ops_alerts(key, name, venue_id, state, opened_at, next_at, resolved_at, members, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET name = excluded.name, venue_id = excluded.venue_id, state = excluded.state, opened_at = excluded.opened_at,
        next_at = excluded.next_at, resolved_at = excluded.resolved_at, members = excluded.members, updated_at = excluded.updated_at`)
      .run(key, name, venueId, state, openedAt, nextAt, resolvedAt, JSON.stringify(members), now);
  }

  // Web Push to a venue's managers. isManager(venueId, id) drops phones of people who are no longer managers there.
  async notifyManagers(venueId, payload, isManager = () => true) {
    if (!this.#push || this.#closed) return 0;
    const subscriptions = this.#db.prepare(`SELECT * FROM push_subscriptions WHERE venue_id = ? AND role = 'manager'`).all(venueId)
      .filter((subscription) => isManager(venueId, subscription.customer_id));
    if (!subscriptions.length) return 0;
    const keys = this.#vapidKeys();
    const statuses = await Promise.all(subscriptions.map(async (subscription) => {
      const status = await sendWebPush(subscription, payload, { keys, subject: this.#push.subject, fetchImpl: this.#push.fetchImpl });
      if ([404, 410].includes(status) && !this.#closed) this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(subscription.endpoint);
      return status;
    }));
    return statuses.filter((status) => status >= 200 && status < 300).length;
  }
}
