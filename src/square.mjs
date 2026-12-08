import { createHmac, timingSafeEqual } from 'node:crypto';

// Contract scaffold only. NOT connected to the local simulator or a certified POS integration.
// Sources and limitations: docs/MERCHANT_ONBOARDING.md and docs/POS_ADAPTER_CONTRACT.md.
export class SquareError extends Error {
  constructor(classification, message, retryAfterMs = null) { super(message); this.classification = classification; this.retryAfterMs = retryAfterMs; }
}
const money = amount => ({ amount, currency: 'USD' });
const cents = amount => { if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('Money must be nonnegative integer cents.'); return amount; };
const identifier = value => { if (typeof value !== 'string' || !/^[A-Za-z0-9:_-]{1,192}$/.test(value)) throw new Error('Invalid provider identifier.'); return value; };

export class SquareSandboxClient {
  constructor({ accessToken, locationId, merchantId, environment = 'sandbox', fetchImpl = fetch }) {
    if (environment !== 'sandbox') throw new Error('Only the Square sandbox is enabled.');
    if (!accessToken || !locationId || !merchantId) throw new Error('Square sandbox token, merchant and location are required.');
    this.accessToken = accessToken; this.locationId = identifier(locationId); this.merchantId = identifier(merchantId); this.fetch = fetchImpl; this.verified = false;
  }
  async request(path, method = 'GET', body) {
    if (!path.startsWith('/v2/') || path.includes('..')) throw new Error('Unsupported Square path.');
    let result;
    try {
      result = await this.fetch(`https://connect.squareupsandbox.com${path}`, {
        method, headers: { Authorization: `Bearer ${this.accessToken}`, 'Square-Version': '2026-11-18', 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(12000), redirect: 'error',
      });
    } catch { throw new SquareError('outcome_unknown', 'Square did not return a verified result. Reconcile the original operation before retrying.'); }
    if (!result.ok) {
      const classification = [401, 403].includes(result.status) ? 'credentials' : result.status === 429 ? 'rate_limit' : result.status >= 500 ? 'outcome_unknown' : 'rejected';
      const retry = result.headers.get('retry-after');
      let retryAfterMs = null;
      if (retry) { const seconds = Number(retry); retryAfterMs = Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : Math.max(0, Date.parse(retry) - Date.now()); }
      throw new SquareError(classification, `Square request needs attention (${result.status}).`, Number.isFinite(retryAfterMs) ? retryAfterMs : null);
    }
    try { return await result.json(); } catch { throw new SquareError('outcome_unknown', 'Square returned an unreadable result.'); }
  }
  async verifyLocation() {
    this.verified = false;
    const result = await this.request('/v2/locations');
    const location = result.locations?.find(x => x.id === this.locationId);
    if (!location || location.merchant_id !== this.merchantId || location.status !== 'ACTIVE' || location.currency !== 'USD') throw new SquareError('configuration', 'Square merchant/location/currency mismatch.');
    this.verified = true;
    return { id: location.id, merchantId: location.merchant_id, name: location.name, currency: location.currency };
  }
  requireLocation() { if (!this.verified) throw new Error('Validate the merchant location before payments.'); }
  validatePayment(payment, expected, paymentId) {
    if (!payment?.id || (paymentId && payment.id !== paymentId) || payment.location_id !== this.locationId || payment.reference_id !== expected.orderId || payment.total_money?.amount !== expected.total || payment.total_money?.currency !== 'USD') throw new SquareError('reconciliation', 'Square payment identity, location, currency or amount mismatch.');
    // Return provider state verbatim. APPROVED is never converted to captured.
    return payment;
  }
  async authorize({ sourceId, idempotencyKey, squareOrderId, ...expected }) {
    this.requireLocation(); identifier(idempotencyKey);
    if (idempotencyKey.length > 45 || !sourceId) throw new Error('A tokenized source and <=45 character operation key are required.');
    const total = cents(expected.total), tip = cents(expected.tip), appFee = cents(cents(expected.customerFee) + cents(expected.merchantFee));
    if (tip > total || total === 0 || appFee > total - tip) throw new Error('Invalid disclosed payment allocation.');
    const body = { source_id: sourceId, idempotency_key: idempotencyKey, location_id: this.locationId, reference_id: identifier(expected.orderId), amount_money: money(total - tip), tip_money: money(tip), autocomplete: false, delay_action: 'CANCEL' };
    if (appFee) body.app_fee_money = money(appFee);
    if (squareOrderId) body.order_id = identifier(squareOrderId);
    const result = await this.request('/v2/payments', 'POST', body);
    return this.validatePayment(result.payment, expected);
  }
  async getPayment(paymentId, expected) { this.requireLocation(); const data = await this.request(`/v2/payments/${identifier(paymentId)}`); return this.validatePayment(data.payment, expected, paymentId); }
  async capture(paymentId, expected, versionToken) { this.requireLocation(); const data = await this.request(`/v2/payments/${identifier(paymentId)}/complete`, 'POST', versionToken ? { version_token: versionToken } : {}); return this.validatePayment(data.payment, expected, paymentId); }
  async void(paymentId, expected) { this.requireLocation(); const data = await this.request(`/v2/payments/${identifier(paymentId)}/cancel`, 'POST', {}); return this.validatePayment(data.payment, expected, paymentId); }
  async refund({ paymentId, idempotencyKey, amount }) {
    this.requireLocation(); identifier(paymentId); identifier(idempotencyKey); cents(amount);
    if (!amount || idempotencyKey.length > 45) throw new Error('Invalid refund amount or operation key.');
    const data = await this.request('/v2/refunds', 'POST', { payment_id: paymentId, idempotency_key: idempotencyKey, amount_money: money(amount) });
    const refund = data.refund;
    if (!refund?.id || refund.payment_id !== paymentId || refund.location_id !== this.locationId || refund.amount_money?.amount !== amount || refund.amount_money.currency !== 'USD') throw new SquareError('reconciliation', 'Square refund identity, location or amount mismatch.');
    return refund; // PENDING remains pending; caller must poll and journal the result.
  }
}

export function verifySquareSignature({ url, rawBody, signature, key }) {
  if (!url || !key || typeof signature !== 'string' || typeof rawBody !== 'string') return false;
  const expected = createHmac('sha256', key).update(url).update(rawBody).digest();
  const supplied = Buffer.from(signature, 'base64');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

// The sandbox probe's own order. Once its payment is taken, Square adds the tip to the order total
// (reported separately as total_tip_money), so the item total is the total minus the tip.
export function sandboxProbeOrderMatches(order, { referenceId, locationId, itemTotal }) {
  if (!order || order.reference_id !== referenceId || order.location_id !== locationId) return false;
  if (order.total_money?.currency !== 'USD') return false;
  const tip = order.total_tip_money;
  if (tip && tip.currency !== 'USD') return false;
  return order.total_money.amount - (tip?.amount ?? 0) === itemTotal;
}
