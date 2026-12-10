import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// A small in-memory Square sandbox: payments and refunds keyed by idempotency key, the way Square behaves.
// faults: a queue of { path, mode } where mode 'lose' applies the request then answers 500 (a lost response),
// and 'down' answers 503 without applying anything.
export function fakeSquare({ refundStatus = 'PENDING', amountChange = true, host = 'https://connect.squareupsandbox.com/' } = {}) {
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
    requests.push({ method: init.method, path: pathname, body });
    assert.ok(url.startsWith(host), `only ${host}`);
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
        const payment = { id: `sq-${randomUUID()}`, status: declined ? 'FAILED' : 'APPROVED', location_id: body.location_id,
          reference_id: body.reference_id, amount_money: body.amount_money, total_money: body.amount_money,
          ...(declined ? { card_details: { errors: [{ code: 'GENERIC_DECLINE' }] } } : {}) };
        payments.set(payment.id, payment);
        byKey.set(body.idempotency_key, { id: payment.id, request: init.body });
        answer = declined ? reply(402, { errors: [{ code: 'GENERIC_DECLINE' }], payment }) : reply(200, { payment });
      }
    } else if (init.method === 'POST' && /^\/v2\/payments\/[^/]+\/(complete|cancel)$/.test(pathname)) {
      const [, , , id, action] = pathname.split('/');
      const payment = payments.get(decodeURIComponent(id));
      if (!payment) answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
      else if (payment.status === 'APPROVED') {
        payment.status = action === 'complete' ? 'COMPLETED' : 'CANCELED';
        answer = reply(200, { payment });
      } else if ((action === 'complete' && payment.status === 'COMPLETED') || (action === 'cancel' && payment.status === 'CANCELED')) {
        answer = reply(200, { payment });
      } else answer = reply(400, { errors: [{ code: 'BAD_REQUEST' }] });
    } else if (init.method === 'PUT' && /^\/v2\/payments\/[^/]+$/.test(pathname)) {
      // UpdatePayment: lowers an approved hold (EDIT_AMOUNT_DOWN). amountChange false acts like a wallet that does not allow it.
      const payment = payments.get(decodeURIComponent(pathname.split('/')[3]));
      if (!payment) answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
      else if (!amountChange || payment.status !== 'APPROVED' || body.payment.amount_money.amount > payment.amount_money.amount) {
        answer = reply(400, { errors: [{ code: 'BAD_REQUEST' }] });
      } else {
        payment.amount_money = body.payment.amount_money;
        payment.total_money = body.payment.amount_money;
        answer = reply(200, { payment });
      }
    } else if (init.method === 'GET' && pathname.startsWith('/v2/payments/')) {
      const payment = payments.get(decodeURIComponent(pathname.split('/')[3]));
      answer = payment ? reply(200, { payment: view(payment) }) : reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    } else if (init.method === 'POST' && pathname === '/v2/refunds') {
      let refund = [...refunds.values()].find((entry) => entry.key === body.idempotency_key);
      if (!refund) {
        const payment = payments.get(body.payment_id);
        refund = { key: body.idempotency_key, id: `rf-${randomUUID()}`, status: refundStatus, payment_id: body.payment_id,
          location_id: payment.location_id, amount_money: body.amount_money };
        refunds.set(refund.id, refund);
      }
      answer = reply(200, { refund });
    } else if (init.method === 'GET' && pathname.startsWith('/v2/refunds/')) {
      const refund = refunds.get(decodeURIComponent(pathname.split('/')[3]));
      answer = refund ? reply(200, { refund }) : reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    } else answer = reply(404, { errors: [{ code: 'NOT_FOUND' }] });
    return mode === 'lose' ? reply(500, { errors: [{ code: 'INTERNAL_SERVER_ERROR' }] }) : answer;
  }
  return { fetchImpl, payments, refunds, faults, requests, setTamper: (fn) => { tamper = fn; } };
}

