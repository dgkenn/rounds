import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ProviderRetry } from './provider.mjs';

// Square behind the payment port: the sandbox (test cards) by default, or live payments only when the server is started
// with ROUNDS_LIVE_PAYMENTS=on and production credentials (see squareSettings and createApplication's start-up checks). The browser's Web Payments SDK turns a card, Apple Pay or Google Pay into a
// one-time token (sourceId); card numbers never reach Rounds. Each operation key is Square's idempotency key, so a retry
// after a lost response returns the original payment instead of making a new one.
//
// lookup() reads Square's own record (GET) for the payment or refund this key made, found through a small journal of
// key → Square id. With no journal entry it returns null and the worker sends the command again with the same key.
// Network errors, timeouts, 5xx, 429 and anything unexpected throw ProviderRetry: the operation stays visibly unknown
// and blocked, and is retried with the same key. Only a decline Square states explicitly becomes 'declined'.

const hosts = { sandbox: 'https://connect.squareupsandbox.com', production: 'https://connect.squareup.com' };
const version = '2026-11-18'; // Same API version as the sandbox contract scaffold (src/square.mjs).
// How long Square keeps an uncaptured hold before cancelling it by itself. Rounds voids unclaimed rounds after 30 minutes.
const holdDuration = 'PT6H';
const declineReasons = new Map([
  ['CARD_DECLINED', 'card_declined'], ['GENERIC_DECLINE', 'card_declined'], ['INSUFFICIENT_FUNDS', 'insufficient_funds'],
  ['CVV_FAILURE', 'card_check_failed'], ['ADDRESS_VERIFICATION_FAILURE', 'card_check_failed'], ['INVALID_EXPIRATION', 'card_check_failed'],
  ['CARD_EXPIRED', 'card_expired'], ['VERIFY_CVV_FAILURE', 'card_check_failed'], ['VERIFY_AVS_FAILURE', 'card_check_failed'],
  ['CARD_DECLINED_VERIFICATION_REQUIRED', 'card_declined'], ['INVALID_CARD', 'card_declined'], ['INVALID_CARD_DATA', 'card_declined'],
  ['TRANSACTION_LIMIT', 'card_declined'], ['PAYMENT_LIMIT_EXCEEDED', 'card_declined'], ['CARD_NOT_SUPPORTED', 'card_declined'],
]);

// Sandbox: SQUARE_SANDBOX_ACCESS_TOKEN, _LOCATION_ID, _APPLICATION_ID (optional _WEBHOOK_SIGNATURE_KEY).
// Live (real money): ROUNDS_LIVE_PAYMENTS=on AND SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, SQUARE_APPLICATION_ID and
// SQUARE_WEBHOOK_SIGNATURE_KEY. Production credentials without the switch, or the switch without all four, refuse to start:
// a half-configured server must never quietly fall back to the sandbox or run live without its safety nets.
export function squareSettings(env = process.env) {
  const live = env.ROUNDS_LIVE_PAYMENTS === 'on';
  const production = ['SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID', 'SQUARE_APPLICATION_ID', 'SQUARE_WEBHOOK_SIGNATURE_KEY'];
  const present = production.filter((name) => env[name]);
  if (env.ROUNDS_LIVE_PAYMENTS && !live) throw new Error('ROUNDS_LIVE_PAYMENTS must be exactly "on" or unset.');
  if (present.length && !live) throw new Error('Production Square credentials are set but ROUNDS_LIVE_PAYMENTS is not on. Remove them, or turn live payments on deliberately.');
  if (live) {
    const missing = production.filter((name) => !env[name]);
    if (missing.length) throw new Error(`Live payments need ${missing.join(', ')}.`);
    return { environment: 'production', accessToken: env.SQUARE_ACCESS_TOKEN, locationId: env.SQUARE_LOCATION_ID, applicationId: env.SQUARE_APPLICATION_ID,
      webhookSignatureKey: env.SQUARE_WEBHOOK_SIGNATURE_KEY };
  }
  const { SQUARE_SANDBOX_ACCESS_TOKEN: accessToken, SQUARE_SANDBOX_LOCATION_ID: locationId, SQUARE_SANDBOX_APPLICATION_ID: applicationId } = env;
  return accessToken && locationId && applicationId
    ? { environment: 'sandbox', accessToken, locationId, applicationId, webhookSignatureKey: env.SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY ?? null }
    : null;
}

export class SquarePayments {
  kind;
  label;
  live;
  requiresSource = true;
  #db;
  #host;
  #accessToken;
  #locationId;
  #fetch;

  constructor({ environment = 'sandbox', accessToken, locationId, journalPath, fetchImpl = fetch }) {
    if (!Object.hasOwn(hosts, environment)) throw new Error('Square environment must be sandbox or production.');
    if (!accessToken || !/^[A-Za-z0-9_-]{1,64}$/.test(locationId ?? '')) throw new Error('Square needs an access token and a location ID.');
    this.live = environment === 'production';
    this.kind = this.live ? 'square_live' : 'square_sandbox';
    this.label = this.live ? 'Square — LIVE payments, real cards are charged' : 'Square sandbox — test cards only, no real money';
    this.#host = hosts[environment];
    this.#accessToken = accessToken;
    this.#locationId = locationId;
    this.#fetch = fetchImpl;
    this.#db = new DatabaseSync(journalPath);
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS square_journal (key TEXT PRIMARY KEY, kind TEXT NOT NULL, square_id TEXT NOT NULL, recorded_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS square_customers (guest_ref TEXT PRIMARY KEY, customer_id TEXT NOT NULL, recorded_at INTEGER NOT NULL);`);
  }

  close() { this.#db.close(); }

  async #call(path, method = 'GET', body) {
    let response;
    try {
      response = await this.#fetch(`${this.#host}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${this.#accessToken}`, 'Square-Version': version, 'Content-Type': 'application/json', Accept: 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new ProviderRetry('square_unreachable'); }
    if (response.status === 429 || response.status >= 500) throw new ProviderRetry(`square_${response.status}`);
    if ([401, 403].includes(response.status)) throw new ProviderRetry('square_credentials');
    let json;
    try { json = await response.json(); } catch { throw new ProviderRetry('square_unreadable'); }
    return { status: response.status, ok: response.ok, body: json };
  }

  #remember(key, kind, squareId) {
    this.#db.prepare('INSERT INTO square_journal VALUES (?, ?, ?, ?) ON CONFLICT(key) DO NOTHING').run(key, kind, squareId, Date.now());
  }

  #journal(key) { return this.#db.prepare('SELECT * FROM square_journal WHERE key = ?').get(key); }

  // Square's record must be this order's, at this location, for exactly this amount, or nothing is concluded from it.
  #checkPayment(payment, params) {
    if (!payment?.id || payment.location_id !== this.#locationId || payment.reference_id !== params.orderId
      || payment.total_money?.currency !== params.currency || payment.total_money?.amount !== params.amount) {
      throw new ProviderRetry('square_mismatch');
    }
    return payment;
  }

  #evidence(kind, params, state, providerId, amount, reason) {
    return { kind, params, result: { state, providerId, amount, currency: params.currency, ...(reason ? { reason } : {}) } };
  }

  async execute(key, kind, params) {
    if (params.currency !== 'USD' || !Number.isSafeInteger(params.amount) || params.amount <= 0) throw new Error('Square needs a positive USD amount in cents.');
    if (kind === 'authorize') {
      // A hold on a card the guest saved for their tab is placed without them (merchant-initiated): Square needs the card's
      // customer, and the payment says the customer did not start it.
      const onFile = params.cardId !== undefined;
      if (onFile ? !(typeof params.cardId === 'string' && params.cardId && typeof params.customerRef === 'string' && params.customerRef)
        : !(typeof params.sourceId === 'string' && params.sourceId)) throw new Error('A Square payment token or saved card is required.');
      const reply = await this.#call('/v2/payments', 'POST', {
        idempotency_key: key, location_id: this.#locationId, reference_id: params.orderId,
        ...(onFile ? { source_id: params.cardId, customer_id: params.customerRef, customer_details: { customer_initiated: false, seller_keyed_in: false } }
          : { source_id: params.sourceId }),
        amount_money: { amount: params.amount, currency: params.currency }, autocomplete: false, delay_action: 'CANCEL',
        // A bar tab's hold must last until the tab auto-closes; ordinary rounds keep the six-hour safety window.
        delay_duration: Number.isSafeInteger(params.holdMinutes) && params.holdMinutes > 0 ? `PT${params.holdMinutes}M` : holdDuration,
        note: this.live ? 'Rounds order' : 'Rounds order (sandbox)',
      });
      // A decline still creates a payment record (status FAILED); keep its id so lookup can read it.
      if (reply.body?.payment?.id) this.#remember(key, kind, this.#checkPayment(reply.body.payment, params).id);
      else if (!reply.ok) this.#refused(key, reply.body);
      return;
    }
    if (kind === 'refund') {
      const reply = await this.#call('/v2/refunds', 'POST', {
        idempotency_key: key, payment_id: params.providerId, amount_money: { amount: params.amount, currency: params.currency } });
      if (reply.body?.refund?.id) this.#remember(key, kind, reply.body.refund.id);
      else if (!reply.ok) this.#refused(key, reply.body);
      return;
    }
    if (kind === 'capture' && params.authorizedAmount !== undefined && params.amount !== params.authorizedAmount) {
      // A bar tab closes below its hold: lower the approved amount first (UpdatePayment, needs EDIT_AMOUNT_DOWN), then complete.
      // Not verified against Square yet; a wallet payment may refuse it, which leaves the capture unknown and blocked for review.
      if (!(params.amount < params.authorizedAmount)) throw new Error('A tab capture cannot exceed its hold.');
      const current = await this.#call(`/v2/payments/${encodeURIComponent(params.providerId)}`);
      const payment = current.body?.payment;
      if (!current.ok || !payment?.id || payment.location_id !== this.#locationId || payment.reference_id !== params.orderId) throw new ProviderRetry('square_mismatch');
      if (payment.status === 'APPROVED' && payment.total_money?.amount === params.authorizedAmount) {
        const update = await this.#call(`/v2/payments/${encodeURIComponent(params.providerId)}`, 'PUT', {
          idempotency_key: `${key}:amount`, payment: { amount_money: { amount: params.amount, currency: params.currency }, version_token: payment.version_token } });
        if (!update.ok) throw new ProviderRetry(`square_amount_${update.body?.errors?.[0]?.code?.toLowerCase() ?? 'refused'}`);
      }
    }
    if (kind === 'capture' || kind === 'void') {
      const reply = await this.#call(`/v2/payments/${encodeURIComponent(params.providerId)}/${kind === 'capture' ? 'complete' : 'cancel'}`, 'POST', {});
      if (reply.ok) this.#checkPayment(reply.body.payment, params);
      // Errors on capture or void are judged by reading the payment back in lookup().
      return;
    }
    throw new Error(`Unsupported payment operation: ${kind}`);
  }

  // Saved cards (Cards API). Square keeps the card; Rounds keeps its id for the tab and removes it when the tab ends.
  // A card is saved from the tab's own authorized hold (Square allows a card payment authorized in the last 24 hours), under a
  // Square customer made once per Rounds guest. Each request carries an idempotency key, so a retry after a lost answer
  // returns the same customer or card instead of making another.
  async saveCard(key, { paymentId, guestRef, givenName, familyName, tabId }) {
    if (typeof paymentId !== 'string' || !paymentId || typeof guestRef !== 'string' || !guestRef) throw new Error('Saving a card needs its payment and guest.');
    const customerId = await this.#customer(guestRef, givenName, familyName);
    const reply = await this.#call('/v2/cards', 'POST', { idempotency_key: key, source_id: paymentId,
      card: { customer_id: customerId, cardholder_name: `${givenName ?? ''} ${familyName ?? ''}`.trim() || undefined, reference_id: tabId } });
    const card = reply.body?.card;
    if (reply.ok && card?.id) {
      if (card.customer_id !== customerId) throw new ProviderRetry('square_mismatch');
      return { state: 'saved', cardId: card.id, customerRef: customerId, last4: card.last_4 ?? null, brand: card.card_brand ?? null };
    }
    if (reply.body?.errors?.some((error) => error.code === 'IDEMPOTENCY_KEY_REUSED')) throw new ProviderRetry('square_key_reused');
    if (reply.status >= 400 && reply.status < 500) return { state: 'refused', reason: (reply.body?.errors?.[0]?.code ?? 'card_not_saved').toLowerCase() };
    throw new ProviderRetry('square_card_unknown');
  }

  async #customer(guestRef, givenName, familyName) {
    const known = this.#db.prepare('SELECT customer_id FROM square_customers WHERE guest_ref = ?').get(guestRef);
    if (known) return known.customer_id;
    // One customer per guest at this location; the key is derived, so a lost answer is retried without a duplicate.
    // The key covers everything sent, so a retry never reuses it with different names (Square refuses that).
    const names = { given_name: givenName || 'Rounds', family_name: familyName || 'guest' };
    const key = `cust-${createHash('sha256').update(JSON.stringify([this.#locationId, guestRef, names.given_name, names.family_name])).digest('hex').slice(0, 40)}`;
    const reply = await this.#call('/v2/customers', 'POST', { idempotency_key: key, reference_id: guestRef, ...names });
    const id = reply.body?.customer?.id;
    if (!reply.ok || !id) throw new ProviderRetry(`square_customer_${(reply.body?.errors?.[0]?.code ?? 'unknown').toLowerCase()}`);
    this.#db.prepare('INSERT INTO square_customers VALUES (?, ?, ?) ON CONFLICT(guest_ref) DO NOTHING').run(guestRef, id, Date.now());
    return id;
  }

  // The enabled cards saved for one tab: a save whose answer was lost may have made one. Without a known customer for the
  // guest no card can exist (a card is created only after its customer).
  async findCards(key, { guestRef, tabId }) {
    const known = this.#db.prepare('SELECT customer_id FROM square_customers WHERE guest_ref = ?').get(guestRef);
    if (!known) return [];
    const reply = await this.#call(`/v2/cards?customer_id=${encodeURIComponent(known.customer_id)}&reference_id=${encodeURIComponent(tabId)}`);
    if (!reply.ok) throw new ProviderRetry('square_list_cards_failed');
    return (reply.body?.cards ?? []).filter((card) => card.enabled !== false && card.reference_id === tabId).map((card) => ({ cardId: card.id }));
  }

  // Disabling is final at Square and safe to repeat. A card Square no longer has counts as removed.
  async disableCard(key, { cardId }) {
    const reply = await this.#call(`/v2/cards/${encodeURIComponent(cardId)}/disable`, 'POST', {});
    if (reply.ok || reply.status === 404) return { state: 'disabled' };
    throw new ProviderRetry(`square_disable_${(reply.body?.errors?.[0]?.code ?? 'refused').toLowerCase()}`);
  }

  // Square refused the request outright and made no record (for example an invalid token). Held in memory only for the
  // lookup that follows in the same attempt; after a restart the command is simply sent again with the same key.
  #declined = new Map();

  #refused(key, body) {
    // The key was already used with other parameters: a payment may exist under it, so nothing can be concluded.
    if (body?.errors?.some((error) => error.code === 'IDEMPOTENCY_KEY_REUSED')) throw new ProviderRetry('square_key_reused');
    this.#declined.set(key, this.#reason(body));
  }

  #reason(body) {
    const code = body?.errors?.[0]?.code;
    return declineReasons.get(code) ?? 'payment_declined';
  }

  // Square's own record of one payment, for reconciliation (read-only). null when Square has no such payment.
  async inspect(providerId) {
    const reply = await this.#call(`/v2/payments/${encodeURIComponent(providerId)}`);
    if (reply.status === 404) return null;
    const payment = reply.body?.payment;
    if (!reply.ok || !payment?.id) throw new ProviderRetry('square_lookup_failed');
    return { id: payment.id, status: payment.status, amount: payment.total_money?.amount ?? null, currency: payment.total_money?.currency ?? null,
      refunded: payment.refunded_money?.amount ?? 0, locationId: payment.location_id, referenceId: payment.reference_id ?? null };
  }

  async lookup(key, params, kind) {
    if (params.currency !== 'USD') throw new ProviderRetry('square_currency');
    const declined = this.#declined.get(key);
    if (declined) {
      this.#declined.delete(key);
      return this.#evidence(kind, params, 'declined', kind === 'authorize' ? null : params.providerId, params.amount, declined);
    }
    const entry = this.#journal(key);
    if (kind === 'refund') {
      if (!entry) return null;
      const reply = await this.#call(`/v2/refunds/${encodeURIComponent(entry.square_id)}`);
      const refund = reply.body?.refund;
      if (!reply.ok || !refund || refund.payment_id !== params.providerId || refund.location_id !== this.#locationId || refund.amount_money?.amount !== params.amount
        || refund.amount_money?.currency !== params.currency) throw new ProviderRetry('square_mismatch');
      if (refund.status === 'COMPLETED') return this.#evidence('refund', params, 'confirmed', params.providerId, params.amount);
      if (['REJECTED', 'FAILED'].includes(refund.status)) return this.#evidence('refund', params, 'declined', params.providerId, params.amount, 'refund_rejected');
      throw new ProviderRetry('refund_pending');
    }
    const paymentId = kind === 'authorize' ? entry?.square_id : params.providerId;
    if (!paymentId) return null;
    const reply = await this.#call(`/v2/payments/${encodeURIComponent(paymentId)}`);
    if (!reply.ok) throw new ProviderRetry('square_lookup_failed');
    // A tab capture whose amount has not been lowered yet is simply not captured yet.
    const raw = reply.body?.payment;
    if (kind === 'capture' && params.authorizedAmount !== undefined && raw?.status === 'APPROVED' && raw.total_money?.amount === params.authorizedAmount
      && raw.id === params.providerId && raw.location_id === this.#locationId && raw.reference_id === params.orderId) return null;
    // The same hold, never lowered, that then lapsed or failed: nothing was charged, so the capture is declined (not unknown).
    if (kind === 'capture' && params.authorizedAmount !== undefined && ['CANCELED', 'FAILED'].includes(raw?.status)
      && raw.total_money?.amount === params.authorizedAmount && raw.total_money?.currency === params.currency
      && raw.id === params.providerId && raw.location_id === this.#locationId && raw.reference_id === params.orderId) {
      return this.#evidence('capture', params, 'declined', raw.id, params.amount, raw.status === 'CANCELED' ? 'authorization_expired' : 'capture_failed');
    }
    const payment = this.#checkPayment(raw, params);
    const status = payment.status;
    if (kind === 'authorize') {
      if (status === 'APPROVED') return this.#evidence('authorize', params, 'confirmed', payment.id, params.amount);
      // Already captured: money moved before any claim or ID check. Never shown as a releasable hold; kept unknown for review.
      if (status === 'COMPLETED') throw new ProviderRetry('square_already_captured');
      if (status === 'FAILED') return this.#evidence('authorize', params, 'declined', payment.id, params.amount, this.#reason({ errors: payment.card_details?.errors }));
      if (status === 'CANCELED') return this.#evidence('authorize', params, 'declined', payment.id, params.amount, 'authorization_expired');
      throw new ProviderRetry('square_pending');
    }
    if (kind === 'capture') {
      if (status === 'COMPLETED') return this.#evidence('capture', params, 'confirmed', payment.id, params.amount);
      if (status === 'CANCELED') return this.#evidence('capture', params, 'declined', payment.id, params.amount, 'authorization_expired');
      if (status === 'FAILED') return this.#evidence('capture', params, 'declined', payment.id, params.amount, 'capture_failed');
      return null; // Still APPROVED: not captured yet.
    }
    if (kind === 'void') {
      if (status === 'CANCELED') return this.#evidence('void', params, 'confirmed', payment.id, params.amount);
      // Captured outside this void (Square dashboard, another app): the guest was charged. Closing the round as a failed void
      // would hide the money, so it stays unknown and blocked, and reconciliation reports it as an error for review.
      if (status === 'COMPLETED') throw new ProviderRetry('square_already_captured');
      return null; // Still APPROVED: not cancelled yet.
    }
    throw new ProviderRetry('square_unknown_kind');
  }
}
