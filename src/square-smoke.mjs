import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { SquareSandboxClient, sandboxProbeOrderMatches } from './square.mjs';

// Separate sandbox certification probe; it does not change the app's simulation mode.
// Stable operation keys are saved before every external write and reused on restart.
const directory = new URL('../data/', import.meta.url);
const journalPath = new URL('square-sandbox-journal.json', directory);
const evidencePath = new URL('square-sandbox-evidence.json', directory);
const api = new SquareSandboxClient({ accessToken: process.env.SQUARE_SANDBOX_ACCESS_TOKEN, locationId: process.env.SQUARE_SANDBOX_LOCATION_ID, merchantId: process.env.SQUARE_SANDBOX_MERCHANT_ID });
await mkdir(directory, { recursive: true });
let journal;
try { journal = JSON.parse(await readFile(journalPath, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  journal = { referenceId: randomUUID(), orderKey: randomUUID(), authorizeKey: randomUUID(), refundKey: randomUUID(), environment: 'sandbox', createdAt: new Date().toISOString() };
  await writeFile(journalPath, JSON.stringify(journal, null, 2), { flag: 'wx' });
}
if (journal.environment !== 'sandbox') throw new Error('This probe is sandbox-only.');
const save = () => writeFile(journalPath, JSON.stringify(journal, null, 2));
const evidence = { environment: 'Square sandbox', apiVersion: '2026-11-18', checkedAt: new Date().toISOString(), realMoneyMoved: false, authorization: false, capture: false, refund: false, orderAssociation: false, idempotentAuthorization: false, idempotentOrder: false, idempotentRefund: false, appFeesVerified: false, posHardwareVerified: false, settlementVerified: false };
try {
  const location = await api.verifyLocation();
  evidence.location = { id: location.id, merchantId: location.merchantId, name: location.name };
  const orderRequest = { idempotency_key: journal.orderKey, order: { location_id: location.id, reference_id: journal.referenceId, line_items: [{ name: 'Rounds sandbox contract test — not for service', quantity: '1', base_price_money: { amount: 100, currency: 'USD' } }] } };
  const firstOrder = await api.request('/v2/orders', 'POST', orderRequest);
  const repeatedOrder = await api.request('/v2/orders', 'POST', orderRequest);
  if (!firstOrder.order?.id || repeatedOrder.order?.id !== firstOrder.order.id || !sandboxProbeOrderMatches(firstOrder.order, { referenceId: journal.referenceId, locationId: location.id, itemTotal: 100 })) throw new Error('Sandbox order identity or amount mismatch.');
  journal.orderId = firstOrder.order.id; evidence.idempotentOrder = true; await save();
  const expected = { orderId: journal.referenceId, total: 120, tip: 20, customerFee: 0, merchantFee: 0 };
  const authorizationRequest = { ...expected, squareOrderId: journal.orderId, idempotencyKey: journal.authorizeKey, sourceId: 'cnon:card-nonce-ok' };
  // Resuming: once Square has the payment, replaying the original create (same key) is rejected with 400 after capture.
  // A recorded operation is therefore looked up by its saved id, never sent again.
  if (journal.paymentId) {
    const recorded = await api.getPayment(journal.paymentId, expected);
    if (!['APPROVED', 'COMPLETED'].includes(recorded.status)) throw new Error('Recorded sandbox authorization is not approved or completed.');
    evidence.resumedFromJournal = true; evidence.authorization = true;
  } else {
    const authorized = await api.authorize(authorizationRequest);
    const repeatedAuthorization = await api.authorize(authorizationRequest);
    if (authorized.id !== repeatedAuthorization.id || !['APPROVED', 'COMPLETED'].includes(authorized.status)) throw new Error('Sandbox authorization not confirmed.');
    journal.paymentId = authorized.id; evidence.authorization = true; evidence.idempotentAuthorization = true; await save();
  }
  let captured = await api.getPayment(journal.paymentId, expected);
  if (captured.status === 'APPROVED') captured = await api.capture(journal.paymentId, expected, captured.version_token);
  if (captured.status !== 'COMPLETED' || captured.order_id !== journal.orderId) throw new Error('Sandbox capture or order association not confirmed.');
  evidence.capture = true; evidence.orderAssociation = true; await save();
  const refundRequest = { paymentId: journal.paymentId, amount: 120, idempotencyKey: journal.refundKey };
  if (!journal.refundId) {
    const refund = await api.refund(refundRequest);
    const repeatedRefund = await api.refund(refundRequest);
    if (refund.id !== repeatedRefund.id) throw new Error('Sandbox refund identity changed on retry.');
    journal.refundId = refund.id; evidence.idempotentRefund = true; await save();
  }
  const verifiedRefund = (await api.request(`/v2/refunds/${journal.refundId}`)).refund;
  if (verifiedRefund?.payment_id !== journal.paymentId || verifiedRefund?.amount_money?.amount !== 120 || verifiedRefund?.amount_money?.currency !== 'USD') throw new Error('Sandbox refund verification mismatch.');
  evidence.refund = verifiedRefund.status === 'COMPLETED';
  evidence.refundState = verifiedRefund.status;
  const verifiedOrder = (await api.request(`/v2/orders/${journal.orderId}`)).order;
  evidence.orderState = verifiedOrder?.state;
  evidence.ids = { order: journal.orderId, payment: journal.paymentId, refund: journal.refundId };
  if (!evidence.refund) evidence.nextAction = 'Refund is pending; rerun the same journal to verify its final state without creating another refund.';
} catch (error) {
  evidence.error = error.message;
  process.exitCode = 1;
} finally {
  await writeFile(evidencePath, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
}
