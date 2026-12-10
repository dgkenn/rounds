import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// A small in-memory Square sandbox: payments and refunds keyed by idempotency key, the way Square behaves.
// faults: a queue of { path, mode } where mode 'lose' applies the request then answers 500 (a lost response),
// and 'down' answers 503 without applying anything.
// sellers: { [merchantId]: { locations: [{ id, ... }], businessName, code } } turns on bar connections (OAuth): the code is exchanged for
// a token, every API call must carry a token Square issued, and a payment is only visible to the account that owns its location.
export function fakeSquare({ refundStatus = 'PENDING', amountChange = true, host = 'https://connect.squareupsandbox.com/', sellers = null,
  applicationId = 'sandbox-sq0idb-app', applicationSecret = 'test-only-secret' } = {}) {
  const tokens = new Map(); // access token -> merchantId
  const refreshTokens = new Map();
  const revoked = new Set();
  const oauth = [];
  let refreshFails = false;
  const merchantOf = (init) => tokens.get(String(init.headers?.Authorization ?? '').replace(/^Bearer /, ''));
  const owns = (merchantId, locationId) => !sellers || Boolean(sellers[merchantId]?.locations.some((location) => location.id === locationId));
  const payments = new Map();
  const byKey = new Map();
  const refunds = new Map();
  const faults = [];
  const requests = [];
  let tamper = null;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  // Square reports the refunded total on the payment itself.
  const withRefunds = (payment) => {
    const refunded = [...refunds.values()].filter((refund) => refund.payment_id === payment.id && refund.status === 'COMPLETED')
      .reduce((sum, refund) => sum + refund.amount_money.amount, 0);
    return refunded ? { ...payment, refunded_money: { amount: refunded, currency: 'USD' } } : payment;
  };
  const view = (payment) => (tamper ? tamper(structuredClone(withRefunds(payment))) : withRefunds(payment));
  async function fetchImpl(url, init) {
    const { pathname } = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method, path: pathname, body, auth: init.headers?.Authorization ?? null });
    assert.ok(url.startsWith(host), `only ${host}`);
    if (sellers && pathname.startsWith('/oauth2/')) {
      oauth.push({ path: pathname, body, auth: init.headers?.Authorization ?? null });
      if (pathname === '/oauth2/revoke') {
        if (init.headers?.Authorization !== `Client ${applicationSecret}`) return reply(401, { message: 'bad client' });
        const merchantId = tokens.get(body.access_token);
        for (const [token, merchant] of tokens) if (merchant === merchantId) { tokens.delete(token); revoked.add(token); }
        return reply(200, { success: true });
      }
      if (body.client_id !== applicationId || body.client_secret !== applicationSecret) return reply(401, { type: 'unauthorized' });
      let merchantId = null;
      if (body.grant_type === 'authorization_code') merchantId = Object.keys(sellers).find((id) => sellers[id].code === body.code && !sellers[id].codeUsed);
      if (body.grant_type === 'refresh_token' && !refreshFails) merchantId = refreshTokens.get(body.refresh_token);
      if (!merchantId) return reply(400, { type: 'bad_request', message: 'invalid code' });
      if (body.grant_type === 'authorization_code') sellers[merchantId].codeUsed = true;
      const access = `EAAA-${merchantId}-${randomUUID()}`;
      const refresh = body.refresh_token ?? `EQAA-${merchantId}-${randomUUID()}`;
      tokens.set(access, merchantId);
      refreshTokens.set(refresh, merchantId);
      return reply(200, { access_token: access, refresh_token: refresh, merchant_id: merchantId, token_type: 'bearer',
        expires_at: new Date(Date.now() + 30 * 86400_000).toISOString() });
    }
    const merchantId = sellers ? merchantOf(init) : null;
    if (sellers && !merchantId) return reply(401, { errors: [{ code: 'UNAUTHORIZED' }] });
    if (sellers && init.method === 'GET' && pathname === '/v2/merchants/me') return reply(200, { merchant: { id: merchantId, business_name: sellers[merchantId].businessName } });
    if (sellers && init.method === 'GET' && pathname === '/v2/locations') return reply(200, { locations: sellers[merchantId].locations });
    if (sellers && init.method === 'POST' && pathname === '/v2/apple-pay/domains') return reply(200, { status: 'VERIFIED' });
    const fault = faults.findIndex((entry) => pathname.startsWith(entry.path) && init.method === 'POST');
    const mode = fault >= 0 ? faults.splice(fault, 1)[0].mode : null;
    if (mode === 'down') return reply(503, { errors: [{ code: 'SERVICE_UNAVAILABLE' }] });
    let answer;
    if (init.method === 'POST' && pathname === '/v2/payments') {
      const stored = byKey.get(body.idempotency_key);
      if (stored) {
        answer = stored.request === init.body ? reply(200, { payment: payments.get(stored.id) })
          : reply(400, { errors: [{ code: 'IDEMPOTENCY_KEY_REUSED' }] });
      } else if (body.source_id === 'cnon:invalid') {
        answer = reply(400, { errors: [{ code: 'INVALID_CARD_DATA' }] });
      } else {
        const declined = body.source_id === 'cnon:card-nonce-declined';
        if (!owns(merchantId, body.location_id)) return reply(403, { errors: [{ code: 'FORBIDDEN' }] });
        const payment = { id: `sq-${randomUUID()}`, status: declined ? 'FAILED' : 'APPROVED', location_id: body.location_id,
          reference_id: body.reference_id, amount_money: body.amount_money, total_money: body.amount_money,
          ...(body.app_fee_money ? { app_fee_money: body.app_fee_money } : {}), merchant_id: merchantId,
          ...(declined ? { card_details: { errors: [{ code: 'GENERIC_DECLINE' }] } } : {}) };
        payments.set(payment.id, payment);
        byKey.set(body.idempotency_key, { id: payment.id, request: init.body });
        answer = declined ? reply(402, { errors: [{ code: 'GENERIC_DECLINE' }], payment }) : reply(200, { payment });
      }
    } else if (init.method === 'POST' && /^\/v2\/payments\/[^/]+\/(complete|cancel)$/.test(pathname)) {
      const [, , , id, action] = pathname.split('/');
      const payment = visible(payments.get(decodeURIComponent(id)), merchantId);
      if (!payment) answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
      else if (payment.status === 'APPROVED') {
        payment.status = action === 'complete' ? 'COMPLETED' : 'CANCELED';
        answer = reply(200, { payment });
      } else if ((action === 'complete' && payment.status === 'COMPLETED') || (action === 'cancel' && payment.status === 'CANCELED')) {
        answer = reply(200, { payment });
      } else answer = reply(400, { errors: [{ code: 'BAD_REQUEST' }] });
    } else if (init.method === 'PUT' && /^\/v2\/payments\/[^/]+$/.test(pathname)) {
      // UpdatePayment: lowers an approved hold (EDIT_AMOUNT_DOWN). amountChange false acts like a wallet that does not allow it.
      const payment = visible(payments.get(decodeURIComponent(pathname.split('/')[3])), merchantId);
      const amount = body.payment.amount_money?.amount ?? payment?.amount_money.amount;
      const fee = body.payment.app_fee_money?.amount ?? payment?.app_fee_money?.amount ?? 0;
      if (!payment) answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
      else if ((body.payment.amount_money && !amountChange) || payment.status !== 'APPROVED' || amount > payment.amount_money.amount
        || fee > Math.floor(amount * (amount < 500 ? 0.6 : 0.9))) {
        answer = reply(400, { errors: [{ code: fee > amount * 0.6 ? 'INVALID_FEES' : 'BAD_REQUEST' }] });
      } else {
        if (body.payment.amount_money) { payment.amount_money = body.payment.amount_money; payment.total_money = body.payment.amount_money; }
        if (body.payment.app_fee_money) payment.app_fee_money = body.payment.app_fee_money;
        answer = reply(200, { payment });
      }
    } else if (init.method === 'GET' && pathname.startsWith('/v2/payments/')) {
      const payment = visible(payments.get(decodeURIComponent(pathname.split('/')[3])), merchantId);
      answer = payment ? reply(200, { payment: view(payment) }) : reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    } else if (init.method === 'POST' && pathname === '/v2/refunds') {
      let refund = [...refunds.values()].find((entry) => entry.key === body.idempotency_key);
      if (!refund) {
        const payment = visible(payments.get(body.payment_id), merchantId);
        if (!payment) return reply(404, { errors: [{ code: 'NOT_FOUND' }] });
        refund = { key: body.idempotency_key, id: `rf-${randomUUID()}`, status: refundStatus, payment_id: body.payment_id,
          location_id: payment.location_id, amount_money: body.amount_money, ...(body.app_fee_money ? { app_fee_money: body.app_fee_money } : {}) };
        refunds.set(refund.id, refund);
      }
      answer = reply(200, { refund });
    } else if (init.method === 'GET' && pathname.startsWith('/v2/refunds/')) {
      const refund = refunds.get(decodeURIComponent(pathname.split('/')[3]));
      answer = refund ? reply(200, { refund }) : reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    } else answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    return mode === 'lose' ? reply(500, { errors: [{ code: 'INTERNAL_SERVER_ERROR' }] }) : answer;
  }
  function visible(payment, merchantId) { return payment && (!sellers || payment.merchant_id === merchantId) ? payment : null; }
  return { fetchImpl, sellers, payments, refunds, faults, requests, oauth, tokens, revoked, setTamper: (fn) => { tamper = fn; },
    failRefresh: (value) => { refreshFails = value; } };
}

