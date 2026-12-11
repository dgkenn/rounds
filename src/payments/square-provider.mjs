import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ProviderRetry } from './provider.mjs';
import { tokenKey } from './square-connect.mjs';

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

// Live (real money): ROUNDS_LIVE_PAYMENTS=on AND SQUARE_APPLICATION_ID, SQUARE_APPLICATION_SECRET, SQUARE_WEBHOOK_SIGNATURE_KEY and
// ROUNDS_TOKEN_KEY. Each bar connects its own Square account (square-connect.mjs); Rounds' fee is split off by Square. A direct
// SQUARE_ACCESS_TOKEN or SQUARE_LOCATION_ID is refused in live mode: money only ever goes to a connected bar (user decision,
// 2026-12-10). Production settings without the switch, or the switch without all of them, refuse to start: a half-configured
// server must never quietly fall back to the sandbox or run live without its safety nets.
// Sandbox: SQUARE_SANDBOX_APPLICATION_SECRET (+ _APPLICATION_ID and ROUNDS_TOKEN_KEY) turns on the same bar-connection flow against
// the sandbox; otherwise SQUARE_SANDBOX_ACCESS_TOKEN, _LOCATION_ID, _APPLICATION_ID use one test account. _WEBHOOK_SIGNATURE_KEY optional.
export function squareSettings(env = process.env) {
  const live = env.ROUNDS_LIVE_PAYMENTS === 'on';
  const production = ['SQUARE_APPLICATION_ID', 'SQUARE_APPLICATION_SECRET', 'SQUARE_WEBHOOK_SIGNATURE_KEY'];
  const direct = ['SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID'];
  const present = [...production, ...direct].filter((name) => env[name]);
  if (env.ROUNDS_LIVE_PAYMENTS && !live) throw new Error('ROUNDS_LIVE_PAYMENTS must be exactly "on" or unset.');
  if (present.length && !live) throw new Error('Production Square credentials are set but ROUNDS_LIVE_PAYMENTS is not on. Remove them, or turn live payments on deliberately.');
  if (live) {
    if (direct.some((name) => env[name])) throw new Error('Live payments go to each bar’s own connected Square account. Remove SQUARE_ACCESS_TOKEN and SQUARE_LOCATION_ID.');
    const missing = [...production, 'ROUNDS_TOKEN_KEY'].filter((name) => !env[name]);
    if (missing.length) throw new Error(`Live payments need ${missing.join(', ')}.`);
    return { environment: 'production', platform: true, applicationId: env.SQUARE_APPLICATION_ID, applicationSecret: env.SQUARE_APPLICATION_SECRET,
      webhookSignatureKey: env.SQUARE_WEBHOOK_SIGNATURE_KEY, tokenKey: tokenKey(env.ROUNDS_TOKEN_KEY) };
  }
  if (env.SQUARE_SANDBOX_APPLICATION_SECRET) {
    const missing = ['SQUARE_SANDBOX_APPLICATION_ID', 'ROUNDS_TOKEN_KEY'].filter((name) => !env[name]);
    if (missing.length) throw new Error(`Connecting sandbox bars needs ${missing.join(', ')}.`);
    return { environment: 'sandbox', platform: true, applicationId: env.SQUARE_SANDBOX_APPLICATION_ID, applicationSecret: env.SQUARE_SANDBOX_APPLICATION_SECRET,
      webhookSignatureKey: env.SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY ?? null, tokenKey: tokenKey(env.ROUNDS_TOKEN_KEY) };
  }
  const { SQUARE_SANDBOX_ACCESS_TOKEN: accessToken, SQUARE_SANDBOX_LOCATION_ID: locationId, SQUARE_SANDBOX_APPLICATION_ID: applicationId } = env;
  return accessToken && locationId && applicationId
    ? { environment: 'sandbox', accessToken, locationId, applicationId, webhookSignatureKey: env.SQUARE_SANDBOX_WEBHOOK_SIGNATURE_KEY ?? null }
    : null;
}

// A payment or refund is this venue's if it is at a location the venue has taken payments at: the current one, or an earlier one
// for payments made before a location change (review finding 3).
const atLocation = (record, account) => (account.knownLocations ?? [account.locationId]).includes(record?.location_id);

export class SquarePayments {
  kind;
  label;
  live;
  requiresSource = true;
  #db;
  #host;
  #single;
  #connections;
  #fetch;

  // One Square account for every venue (accessToken + locationId; the sandbox's test account), or each bar's own connected
  // account (connections: SquareConnections), with Rounds' fee split off as Square's application fee.
  constructor({ environment = 'sandbox', accessToken, locationId, connections = null, journalPath, fetchImpl = fetch }) {
    if (!Object.hasOwn(hosts, environment)) throw new Error('Square environment must be sandbox or production.');
    if (!connections && (!accessToken || !/^[A-Za-z0-9_-]{1,64}$/.test(locationId ?? ''))) throw new Error('Square needs an access token and a location ID.');
    this.platform = Boolean(connections);
    this.live = environment === 'production';
    this.kind = this.live ? 'square_live' : 'square_sandbox';
    this.label = this.live ? 'Square — LIVE payments, real cards are charged' : 'Square sandbox — test cards only, no real money';
    this.#host = hosts[environment];
    this.#single = connections ? null : { accessToken, locationId, merchantId: null };
    this.#connections = connections;
    this.#fetch = fetchImpl;
    this.#db = new DatabaseSync(journalPath);
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS square_journal (key TEXT PRIMARY KEY, kind TEXT NOT NULL, square_id TEXT NOT NULL, recorded_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS square_customers (guest_ref TEXT PRIMARY KEY, customer_id TEXT NOT NULL, recorded_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS square_payment_accounts (payment_id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL, recorded_at INTEGER NOT NULL);`);
  }

  // Which Square account a payment was taken on. After a bar switches accounts, Rounds no longer holds the old one's access,
  // so a refund of an earlier payment can't be made here: the domain refuses it up front instead of sending it with the new
  // account's token (game-the-system round). Payments from before this was recorded, and a single-account server, pass.
  refundableHere(providerId, venueId) {
    if (this.#single || typeof providerId !== 'string') return true;
    const taken = this.#db.prepare('SELECT merchant_id FROM square_payment_accounts WHERE payment_id = ?').get(providerId);
    const account = this.#connections.account(venueId);
    return !taken || !account || account.merchantId === taken.merchant_id;
  }

  close() { this.#db.close(); }

  // The Square account a venue's payments use. A bar that is not connected (or was disconnected in Square) has none: nothing is
  // sent, and the operation stays visibly unknown until the bar reconnects.
  #account(venueId) {
    if (this.#single) return this.#single;
    const account = this.#connections.account(venueId);
    if (!account) throw new ProviderRetry('square_not_connected');
    return account;
  }

  ready(venueId) { return this.#single ? true : this.#connections.ready(venueId); }

  async #call(path, method = 'GET', body, account) {
    let response;
    try {
      response = await this.#fetch(`${this.#host}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${account.accessToken}`, 'Square-Version': version, 'Content-Type': 'application/json', Accept: 'application/json' },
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
  #checkPayment(payment, params, account) {
    if (!payment?.id || !atLocation(payment, account) || payment.reference_id !== params.orderId
      || payment.total_money?.currency !== params.currency || payment.total_money?.amount !== params.amount) {
      throw new ProviderRetry('square_mismatch');
    }
    return payment;
  }

  #evidence(kind, params, state, providerId, amount, reason) {
    return { kind, params, result: { state, providerId, amount, currency: params.currency, ...(reason ? { reason } : {}) } };
  }

  // Rounds' share, set by the server and stored with the operation, so a retry sends the same fee. Only a connected bar's payment
  // carries one: with a single account the fee is already that account's.
  #fee(params) {
    if (!this.platform || !params.appFee) return {};
    if (!Number.isSafeInteger(params.appFee) || params.appFee < 0 || params.appFee > params.amount) throw new Error('Invalid Rounds fee.');
    return { app_fee_money: { amount: params.appFee, currency: params.currency } };
  }

  async execute(key, kind, params) {
    if (params.currency !== 'USD' || !Number.isSafeInteger(params.amount) || params.amount <= 0) throw new Error('Square needs a positive USD amount in cents.');
    const account = this.#account(params.venueId);
    if (kind === 'authorize') {
      // A hold on a card the guest saved for their tab is placed without them (merchant-initiated): Square needs the card's
      // customer, and the payment says the customer did not start it.
      const onFile = params.cardId !== undefined;
      if (onFile ? !(typeof params.cardId === 'string' && params.cardId && typeof params.customerRef === 'string' && params.customerRef)
        : !(typeof params.sourceId === 'string' && params.sourceId)) throw new Error('A Square payment token or saved card is required.');
      const reply = await this.#call('/v2/payments', 'POST', {
        idempotency_key: key, location_id: account.locationId, reference_id: params.orderId, ...this.#fee(params),
        ...(onFile ? { source_id: params.cardId, customer_id: params.customerRef, customer_details: { customer_initiated: false, seller_keyed_in: false } }
          : { source_id: params.sourceId }),
        amount_money: { amount: params.amount, currency: params.currency }, autocomplete: false, delay_action: 'CANCEL',
        // A bar tab's hold must last until the tab auto-closes; ordinary rounds keep the six-hour safety window.
        delay_duration: Number.isSafeInteger(params.holdMinutes) && params.holdMinutes > 0 ? `PT${params.holdMinutes}M` : holdDuration,
        note: this.live ? 'Rounds order' : 'Rounds order (sandbox)',
      }, account);
      // A decline still creates a payment record (status FAILED); keep its id so lookup can read it.
      if (reply.body?.payment?.id) {
        const paymentId = this.#checkPayment(reply.body.payment, params, account).id;
        if (account.merchantId) this.#db.prepare('INSERT INTO square_payment_accounts VALUES (?, ?, ?) ON CONFLICT(payment_id) DO NOTHING').run(paymentId, account.merchantId, Date.now());
        this.#remember(key, kind, paymentId);
      }
      else if (!reply.ok) this.#refused(key, reply.body);
      return;
    }
    if (kind === 'refund') {
      const reply = await this.#call('/v2/refunds', 'POST', {
        idempotency_key: key, payment_id: params.providerId, amount_money: { amount: params.amount, currency: params.currency }, ...this.#fee(params) }, account);
      if (reply.body?.refund?.id) this.#remember(key, kind, reply.body.refund.id);
      else if (!reply.ok) this.#refused(key, reply.body);
      return;
    }
    const lowered = kind === 'capture' && params.authorizedAmount !== undefined && params.amount !== params.authorizedAmount;
    if (lowered || (kind === 'capture' && this.platform && params.appFee !== undefined)) {
      // A bar tab closes below its hold: lower the approved amount, and set Rounds' fee for the captured total, in one
      // UpdatePayment (needs EDIT_AMOUNT_DOWN) before completing. Not verified against Square yet; a wallet payment may refuse
      // it, which leaves the capture unknown and blocked for review.
      if (lowered && !(params.amount < params.authorizedAmount)) throw new Error('A tab capture cannot exceed its hold.');
      const current = await this.#call(`/v2/payments/${encodeURIComponent(params.providerId)}`, 'GET', undefined, account);
      const payment = current.body?.payment;
      if (!current.ok || !payment?.id || !atLocation(payment, account) || payment.reference_id !== params.orderId) throw new ProviderRetry('square_mismatch');
      const fee = this.#fee(params);
      const amountDue = lowered && payment.total_money?.amount === params.authorizedAmount;
      const feeDue = fee.app_fee_money && payment.app_fee_money?.amount !== params.appFee;
      if (payment.status === 'APPROVED' && (amountDue || feeDue)) {
        const update = await this.#call(`/v2/payments/${encodeURIComponent(params.providerId)}`, 'PUT', {
          idempotency_key: `${key}:amount`, payment: { ...(lowered ? { amount_money: { amount: params.amount, currency: params.currency } } : {}),
            ...fee, version_token: payment.version_token } }, account);
        if (!update.ok) throw new ProviderRetry(`square_amount_${update.body?.errors?.[0]?.code?.toLowerCase() ?? 'refused'}`);
      }
    }
    if (kind === 'capture' || kind === 'void') {
      const reply = await this.#call(`/v2/payments/${encodeURIComponent(params.providerId)}/${kind === 'capture' ? 'complete' : 'cancel'}`, 'POST', {}, account);
      if (reply.ok) this.#checkPayment(reply.body.payment, params, account);
      // Errors on capture or void are judged by reading the payment back in lookup().
      return;
    }
    throw new Error(`Unsupported payment operation: ${kind}`);
  }

  // Saved cards (Cards API). Square keeps the card; Rounds keeps its id for the tab and removes it when the tab ends.
  // A card is saved from the tab's own authorized hold (Square allows a card payment authorized in the last 24 hours), under a
  // Square customer made once per Rounds guest. Each request carries an idempotency key, so a retry after a lost answer
  // returns the same customer or card instead of making another.
  async saveCard(key, { venueId, paymentId, guestRef, givenName, familyName, tabId }) {
    if (typeof paymentId !== 'string' || !paymentId || typeof guestRef !== 'string' || !guestRef) throw new Error('Saving a card needs its payment and guest.');
    const account = this.#account(venueId);
    const customerId = await this.#customer(account, guestRef, givenName, familyName);
    const reply = await this.#call('/v2/cards', 'POST', { idempotency_key: key, source_id: paymentId,
      card: { customer_id: customerId, cardholder_name: `${givenName ?? ''} ${familyName ?? ''}`.trim() || undefined, reference_id: tabId } }, account);
    const card = reply.body?.card;
    if (reply.ok && card?.id) {
      if (card.customer_id !== customerId) throw new ProviderRetry('square_mismatch');
      return { state: 'saved', cardId: card.id, customerRef: customerId, last4: card.last_4 ?? null, brand: card.card_brand ?? null };
    }
    if (reply.body?.errors?.some((error) => error.code === 'IDEMPOTENCY_KEY_REUSED')) throw new ProviderRetry('square_key_reused');
    if (reply.status >= 400 && reply.status < 500) return { state: 'refused', reason: (reply.body?.errors?.[0]?.code ?? 'card_not_saved').toLowerCase() };
    throw new ProviderRetry('square_card_unknown');
  }

  // Square customers belong to one Square account: with connected bars the guest's customer is per bar's account.
  #guestKey(account, guestRef) { return account.merchantId ? `${account.merchantId}|${guestRef}` : guestRef; }

  async #customer(account, guestRef, givenName, familyName) {
    const known = this.#db.prepare('SELECT customer_id FROM square_customers WHERE guest_ref = ?').get(this.#guestKey(account, guestRef));
    if (known) return known.customer_id;
    // One customer per guest at this location; the key is derived, so a lost answer is retried without a duplicate.
    // The key covers everything sent, so a retry never reuses it with different names (Square refuses that).
    const names = { given_name: givenName || 'Rounds', family_name: familyName || 'guest' };
    const key = `cust-${createHash('sha256').update(JSON.stringify([account.locationId, guestRef, names.given_name, names.family_name])).digest('hex').slice(0, 40)}`;
    const reply = await this.#call('/v2/customers', 'POST', { idempotency_key: key, reference_id: guestRef, ...names }, account);
    const id = reply.body?.customer?.id;
    if (!reply.ok || !id) throw new ProviderRetry(`square_customer_${(reply.body?.errors?.[0]?.code ?? 'unknown').toLowerCase()}`);
    this.#db.prepare('INSERT INTO square_customers VALUES (?, ?, ?) ON CONFLICT(guest_ref) DO NOTHING').run(this.#guestKey(account, guestRef), id, Date.now());
    return id;
  }

  // The enabled cards saved for one tab: a save whose answer was lost may have made one. Without a known customer for the
  // guest no card can exist (a card is created only after its customer).
  async findCards(key, { venueId, guestRef, tabId }) {
    const account = this.#account(venueId);
    const known = this.#db.prepare('SELECT customer_id FROM square_customers WHERE guest_ref = ?').get(this.#guestKey(account, guestRef));
    if (!known) return [];
    const reply = await this.#call(`/v2/cards?customer_id=${encodeURIComponent(known.customer_id)}&reference_id=${encodeURIComponent(tabId)}`, 'GET', undefined, account);
    if (!reply.ok) throw new ProviderRetry('square_list_cards_failed');
    return (reply.body?.cards ?? []).filter((card) => card.enabled !== false && card.reference_id === tabId).map((card) => ({ cardId: card.id }));
  }

  // Disabling is final at Square and safe to repeat. A card Square no longer has counts as removed.
  async disableCard(key, { venueId, cardId }) {
    const reply = await this.#call(`/v2/cards/${encodeURIComponent(cardId)}/disable`, 'POST', {}, this.#account(venueId));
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
  async inspect(providerId, venueId) {
    const reply = await this.#call(`/v2/payments/${encodeURIComponent(providerId)}`, 'GET', undefined, this.#account(venueId));
    if (reply.status === 404) return null;
    const payment = reply.body?.payment;
    if (!reply.ok || !payment?.id) throw new ProviderRetry('square_lookup_failed');
    return { id: payment.id, status: payment.status, amount: payment.total_money?.amount ?? null, currency: payment.total_money?.currency ?? null,
      refunded: payment.refunded_money?.amount ?? 0, locationId: payment.location_id, referenceId: payment.reference_id ?? null,
      appFee: payment.app_fee_money?.amount ?? 0 };
  }

  async lookup(key, params, kind) {
    if (params.currency !== 'USD') throw new ProviderRetry('square_currency');
    const account = this.#account(params.venueId);
    const declined = this.#declined.get(key);
    if (declined) {
      this.#declined.delete(key);
      return this.#evidence(kind, params, 'declined', kind === 'authorize' ? null : params.providerId, params.amount, declined);
    }
    const entry = this.#journal(key);
    if (kind === 'refund') {
      if (!entry) return null;
      const reply = await this.#call(`/v2/refunds/${encodeURIComponent(entry.square_id)}`, 'GET', undefined, account);
      const refund = reply.body?.refund;
      if (!reply.ok || !refund || refund.payment_id !== params.providerId || !atLocation(refund, account) || refund.amount_money?.amount !== params.amount
        || refund.amount_money?.currency !== params.currency) throw new ProviderRetry('square_mismatch');
      if (refund.status === 'COMPLETED') return this.#evidence('refund', params, 'confirmed', params.providerId, params.amount);
      if (['REJECTED', 'FAILED'].includes(refund.status)) return this.#evidence('refund', params, 'declined', params.providerId, params.amount, 'refund_rejected');
      throw new ProviderRetry('refund_pending');
    }
    const paymentId = kind === 'authorize' ? entry?.square_id : params.providerId;
    if (!paymentId) return null;
    const reply = await this.#call(`/v2/payments/${encodeURIComponent(paymentId)}`, 'GET', undefined, account);
    if (!reply.ok) throw new ProviderRetry('square_lookup_failed');
    // A tab capture whose amount has not been lowered yet is simply not captured yet.
    const raw = reply.body?.payment;
    if (kind === 'capture' && params.authorizedAmount !== undefined && raw?.status === 'APPROVED' && raw.total_money?.amount === params.authorizedAmount
      && raw.id === params.providerId && atLocation(raw, account) && raw.reference_id === params.orderId) return null;
    // The same hold, never lowered, that then lapsed or failed: nothing was charged, so the capture is declined (not unknown).
    if (kind === 'capture' && params.authorizedAmount !== undefined && ['CANCELED', 'FAILED'].includes(raw?.status)
      && raw.total_money?.amount === params.authorizedAmount && raw.total_money?.currency === params.currency
      && raw.id === params.providerId && atLocation(raw, account) && raw.reference_id === params.orderId) {
      return this.#evidence('capture', params, 'declined', raw.id, params.amount, raw.status === 'CANCELED' ? 'authorization_expired' : 'capture_failed');
    }
    const payment = this.#checkPayment(raw, params, account);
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
