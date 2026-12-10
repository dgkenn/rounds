import { DatabaseSync } from 'node:sqlite';
import { ProviderRetry } from './provider.mjs';

// Square (sandbox only) behind the payment port. The browser's Web Payments SDK turns a card, Apple Pay or Google Pay into a
// one-time token (sourceId); card numbers never reach Rounds. Each operation key is Square's idempotency key, so a retry
// after a lost response returns the original payment instead of making a new one.
//
// lookup() reads Square's own record (GET) for the payment or refund this key made, found through a small journal of
// key → Square id. With no journal entry it returns null and the worker sends the command again with the same key.
// Network errors, timeouts, 5xx, 429 and anything unexpected throw ProviderRetry: the operation stays visibly unknown
// and blocked, and is retried with the same key. Only a decline Square states explicitly becomes 'declined'.

const host = 'https://connect.squareupsandbox.com';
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

export function squareSettings(env = process.env) {
  const { SQUARE_SANDBOX_ACCESS_TOKEN: accessToken, SQUARE_SANDBOX_LOCATION_ID: locationId, SQUARE_SANDBOX_APPLICATION_ID: applicationId } = env;
  return accessToken && locationId && applicationId ? { accessToken, locationId, applicationId } : null;
}

export class SquarePayments {
  kind = 'square_sandbox';
  label = 'Square sandbox — test cards only, no real money';
  requiresSource = true;
  #db;
  #accessToken;
  #locationId;
  #fetch;

  constructor({ accessToken, locationId, journalPath, fetchImpl = fetch }) {
    if (!accessToken || !/^[A-Za-z0-9_-]{1,64}$/.test(locationId ?? '')) throw new Error('Square sandbox needs an access token and a location ID.');
    this.#accessToken = accessToken;
    this.#locationId = locationId;
    this.#fetch = fetchImpl;
    this.#db = new DatabaseSync(journalPath);
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS square_journal (key TEXT PRIMARY KEY, kind TEXT NOT NULL, square_id TEXT NOT NULL, recorded_at INTEGER NOT NULL);`);
  }

  close() { this.#db.close(); }

  async #call(path, method = 'GET', body) {
    let response;
    try {
      response = await this.#fetch(`${host}${path}`, {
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
      if (typeof params.sourceId !== 'string' || !params.sourceId) throw new Error('A Square payment token is required.');
      const reply = await this.#call('/v2/payments', 'POST', {
        idempotency_key: key, source_id: params.sourceId, location_id: this.#locationId, reference_id: params.orderId,
        amount_money: { amount: params.amount, currency: params.currency }, autocomplete: false, delay_action: 'CANCEL',
        // A bar tab's hold must last until the tab auto-closes; ordinary rounds keep the six-hour safety window.
        delay_duration: Number.isSafeInteger(params.holdMinutes) && params.holdMinutes > 0 ? `PT${params.holdMinutes}M` : holdDuration,
        note: 'Rounds order (sandbox)',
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
