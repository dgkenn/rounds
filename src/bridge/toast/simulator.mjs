import { randomUUID } from 'node:crypto';
import { catalog } from '../../catalog.mjs';
import { venues, defaultVenueId } from '../../venues.mjs';
import { connect, connectReadOnly, transaction } from '../../db.mjs';
import { centsAtRate } from '../../money.mjs';
import { fromToastDate, isBusinessDate, nextDate, toToastDate } from '../business-date.mjs';
import { buildToastMenu, fixtureGuid } from './fixtures.mjs';

// SIMULATED TOAST. A fetch-compatible stand-in for Toast's read API plus a manager "entry" panel.
// It never contacts Toast and must never share the app database.
export const SIMULATED_ROUNDS_PAYMENT_GUID = fixtureGuid('payment:rounds');
export const SIMULATED_TOAST_CREDENTIALS = Object.freeze({ clientId: 'simulated-client', clientSecret: 'simulated-secret',
  // The seed string is historical; the guid is opaque and already stored with simulator state, so it stays.
  restaurantGuid: fixtureGuid('restaurant:small-victories'), host: 'https://simulated-toast.invalid' });
export const entryMistakes = Object.freeze(['none', 'wrong_quantity', 'missing_item', 'wrong_tip', 'duplicate', 'next_day', 'voided']);
const otherPaymentTypes = [{ guid: SIMULATED_ROUNDS_PAYMENT_GUID, entityType: 'AlternatePaymentType', name: 'Rounds' },
  { guid: fixtureGuid('payment:house'), entityType: 'AlternatePaymentType', name: 'House account' }];
const dollars = (cents) => cents / 100;
const respond = (status, body, headers = {}) => new Response(body === undefined ? null : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json', ...headers } });

export class ToastSimulator {
  #db;
  #tokens = new Set();
  pageSize = 100;
  loginCount = 0;
  requests = [];
  rejectAllTokens = false;
  deniedScopes = new Set();

  constructor(path, { readOnly = false } = {}) {
    if (readOnly) {
      this.#db = connectReadOnly(path);
      return;
    }
    this.#db = connect(path);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS toast_checks (
        sequence INTEGER PRIMARY KEY,
        guid TEXT NOT NULL UNIQUE,
        business_date TEXT NOT NULL,
        payment_guid TEXT,
        voided INTEGER NOT NULL DEFAULT 0 CHECK(voided IN (0, 1)),
        body TEXT NOT NULL CHECK(json_valid(body))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS toast_menu_prices (guid TEXT PRIMARY KEY, price INTEGER NOT NULL CHECK(price >= 0)) STRICT;
    `);
    // Which close-out sheet a check was rung in for, so re-entering one night never voids another night's check.
    const columns = this.#db.prepare('PRAGMA table_info(toast_checks)').all().map((column) => column.name);
    if (!columns.includes('sheet_date')) this.#db.exec('ALTER TABLE toast_checks ADD COLUMN sheet_date TEXT');
  }

  close() { this.#db.close(); }

  revokeTokens() { this.#tokens.clear(); }

  setItemPrice(guid, cents) {
    if (!Number.isSafeInteger(cents) || cents < 0) throw new RangeError('Price must be whole cents.');
    this.#db.prepare(`INSERT INTO toast_menu_prices(guid, price) VALUES (?, ?)
      ON CONFLICT(guid) DO UPDATE SET price = excluded.price`).run(guid, cents);
  }

  menu() {
    const prices = new Map(this.#db.prepare('SELECT guid, price FROM toast_menu_prices').all().map((row) => [row.guid, row.price]));
    return { ...buildToastMenu(catalog, prices), restaurantGuid: SIMULATED_TOAST_CREDENTIALS.restaurantGuid };
  }

  #store(businessDate, paymentGuid, body, voided = false, sheetDate = null) {
    this.#db.prepare('INSERT INTO toast_checks(guid, business_date, payment_guid, voided, body, sheet_date) VALUES (?, ?, ?, ?, ?, ?)')
      .run(body.checks[0].guid, businessDate, paymentGuid, Number(voided), JSON.stringify(body), sheetDate);
    return { guid: body.checks[0].guid };
  }

  #order(businessDate, { lines, tax, tip, payment }) {
    const subtotal = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
    return { guid: randomUUID(), businessDate: Number(toToastDate(businessDate)), voided: false, deleted: false, source: 'In Store',
      checks: [{ guid: randomUUID(), amount: dollars(subtotal), taxAmount: dollars(tax), totalAmount: dollars(subtotal + tax),
        voided: false, deleted: false, paymentStatus: 'CLOSED',
        selections: lines.map((line) => ({ guid: randomUUID(), item: { guid: line.externalId }, displayName: line.name,
          quantity: line.quantity, price: dollars(line.unitPrice * line.quantity), voided: false })),
        payments: [{ guid: randomUUID(), ...payment, amount: dollars(subtotal + tax), tipAmount: dollars(tip), paymentStatus: 'CAPTURED',
          paidBusinessDate: Number(toToastDate(businessDate)) }] }] };
  }

  // Card sales unrelated to Rounds, so verification has to find the Rounds check among others.
  addCardOrder({ businessDate }) {
    const body = this.#order(businessDate, { lines: [{ externalId: fixtureGuid('item:m11'), name: 'Negroni', quantity: 1, unitPrice: 1400 }],
      tax: 98, tip: 200, payment: { type: 'CREDIT' } });
    return this.#store(businessDate, null, body);
  }

  // What a manager rings into Toast from the close-out sheet, optionally with a deliberate mistake.
  enterCheck({ businessDate, lines, taxBps, tip, roundsPaymentGuid, mistake = 'none', replace = true }) {
    if (!entryMistakes.includes(mistake)) throw new RangeError('Unsupported simulated entry mistake.');
    if (!isBusinessDate(businessDate) || !Array.isArray(lines) || !Number.isSafeInteger(taxBps) || !Number.isSafeInteger(tip) || tip < 0) {
      throw new RangeError('A business date, sheet lines, tax rate and tip are required.');
    }
    let entered = lines.map((line) => ({ ...line }));
    let enteredTip = tip;
    let date = businessDate;
    if (mistake === 'wrong_quantity' && entered.length) entered[0].quantity += 1;
    if (mistake === 'missing_item') entered = entered.slice(0, -1);
    if (mistake === 'wrong_tip') enteredTip += 100;
    if (mistake === 'next_day') date = nextDate(businessDate);
    // Tax per rate: a line may carry the rate its guest was charged (a night that straddled a rate change).
    const byRate = new Map();
    for (const line of entered) {
      const rate = Number.isSafeInteger(line.taxBps) ? line.taxBps : taxBps;
      byRate.set(rate, (byRate.get(rate) ?? 0) + line.unitPrice * line.quantity);
    }
    const tax = [...byRate].reduce((sum, [rate, amount]) => sum + centsAtRate(amount, rate), 0);
    const body = () => this.#order(date, { lines: entered.map(({ taxBps: _rate, ...line }) => line), tax, tip: enteredTip,
      payment: { type: 'OTHER', otherPayment: { guid: roundsPaymentGuid, entityType: 'AlternatePaymentType' } } });
    return transaction(this.#db, () => {
      if (replace) {
        // Replace only what was entered for this sheet (older rows without a sheet date: the night and its next day, as before).
        this.#db.prepare(`UPDATE toast_checks SET voided = 1 WHERE payment_guid = ? AND (sheet_date = ?
          OR (sheet_date IS NULL AND business_date IN (?, ?)))`).run(roundsPaymentGuid, businessDate, businessDate, nextDate(businessDate));
      }
      const first = this.#store(date, roundsPaymentGuid, body(), mistake === 'voided', businessDate);
      if (mistake === 'duplicate') this.#store(date, roundsPaymentGuid, body(), false, businessDate);
      return first;
    });
  }

  voidCheck(guid) {
    if (!this.#db.prepare('UPDATE toast_checks SET voided = 1 WHERE guid = ?').run(guid).changes) throw new RangeError('Unknown simulated check.');
  }

  #orders(businessDate, page, size) {
    return this.#db.prepare('SELECT * FROM toast_checks WHERE business_date = ? ORDER BY sequence LIMIT ? OFFSET ?')
      .all(businessDate, size, (page - 1) * size).map((row) => {
        const order = JSON.parse(row.body);
        if (!row.voided) return order;
        const check = order.checks[0];
        return { ...order, voided: true, checks: [{ ...check, voided: true,
          payments: check.payments.map((payment) => ({ ...payment, paymentStatus: 'VOIDED', voidInfo: { voidBusinessDate: order.businessDate } })) }] };
      });
  }

  async fetch(input, init = {}) {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers);
    const token = /^Bearer (.+)$/.exec(headers.get('authorization') ?? '')?.[1];
    const authorized = Boolean(token && this.#tokens.has(token) && !this.rejectAllTokens);
    const restaurant = headers.get('toast-restaurant-external-id');
    this.requests.push({ method, path: url.pathname, restaurant, authorized });

    if (url.pathname === '/authentication/v1/authentication/login') {
      if (method !== 'POST') return respond(405, { message: 'Method not allowed' });
      const body = JSON.parse(init.body ?? '{}');
      if (body.clientId !== SIMULATED_TOAST_CREDENTIALS.clientId || body.clientSecret !== SIMULATED_TOAST_CREDENTIALS.clientSecret ||
        body.userAccessType !== 'TOAST_MACHINE_CLIENT') return respond(401, { status: 'ERROR' });
      this.loginCount += 1;
      const accessToken = `sim-${randomUUID()}`;
      this.#tokens.add(accessToken);
      return respond(200, { token: { accessToken, tokenType: 'Bearer', expiresIn: 86400, scope: null }, status: 'SUCCESS' });
    }
    if (method !== 'GET') return respond(405, { message: 'Simulated Toast is read-only' });
    if (!authorized) return respond(401, { message: 'Invalid or expired token' });
    if (restaurant !== SIMULATED_TOAST_CREDENTIALS.restaurantGuid) return respond(403, { message: 'Unknown restaurant' });

    if (url.pathname === '/menus/v2/menus') return respond(200, this.menu());
    if (url.pathname === '/orders/v2/ordersBulk') {
      const date = fromToastDate(url.searchParams.get('businessDate'));
      const page = Math.max(1, Number(url.searchParams.get('page') ?? 1));
      const size = Math.min(Math.max(1, Number(url.searchParams.get('pageSize') ?? 100)), 100, this.pageSize);
      return respond(200, this.#orders(date, page, size));
    }
    if (url.pathname === `/restaurants/v1/restaurants/${SIMULATED_TOAST_CREDENTIALS.restaurantGuid}`) {
      if (this.deniedScopes.has('restaurants:read')) return respond(403, { message: 'Missing scope' });
      return respond(200, { guid: SIMULATED_TOAST_CREDENTIALS.restaurantGuid,
        general: { name: `${venues[defaultVenueId]} (simulated)`, timeZone: 'America/New_York', closeoutHour: 4, currencyCode: 'USD' } });
    }
    if (url.pathname === '/config/v2/alternatePaymentTypes') {
      if (this.deniedScopes.has('config:read')) return respond(403, { message: 'Missing scope' });
      return respond(200, otherPaymentTypes);
    }
    return respond(404, { message: 'Not found' });
  }
}
