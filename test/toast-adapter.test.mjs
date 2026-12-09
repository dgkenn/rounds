import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ToastClient } from '../src/bridge/toast/client.mjs';
import { createToastAdapter } from '../src/bridge/toast/adapter.mjs';
import { ToastError } from '../src/bridge/toast/errors.mjs';
import { mapChecks, mapMenu, toCents } from '../src/bridge/toast/mapping.mjs';
import { SIMULATED_ROUNDS_PAYMENT_GUID, SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from '../src/bridge/toast/simulator.mjs';

function simulated(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-toast-'));
  const simulator = new ToastSimulator(join(folder, 'toast.sqlite'));
  t.after(() => { simulator.close(); rmSync(folder, { recursive: true, force: true }); });
  const client = new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl: (url, init) => simulator.fetch(url, init) });
  return { simulator, client, adapter: createToastAdapter(client) };
}

const classification = (expected) => (error) => error instanceof ToastError && error.classification === expected;
const stubFetch = (responses) => async (url) => {
  const next = typeof responses === 'function' ? responses(url) : responses.shift();
  if (next instanceof Error) throw next;
  return next;
};
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const loginResponse = () => json({ token: { accessToken: 'stub-token', tokenType: 'Bearer', expiresIn: 3600 }, status: 'SUCCESS' });

test('toCents converts Toast decimals exactly', () => {
  assert.equal(toCents(12.3), 1230);
  assert.equal(toCents(0.1 + 0.2), 30);
  assert.equal(toCents(0.30000000000000004), 30);
  assert.equal(toCents(null), 0);
  assert.equal(toCents(undefined), 0);
  assert.equal(toCents('7.05'), 705);
  assert.equal(toCents(-1.5), -150);
  assert.equal(toCents(1.15), 115);
  assert.equal(toCents(4.35), 435);
  assert.throws(() => toCents(Number.NaN), (error) => error.code === 'schema');
  assert.throws(() => toCents('twelve'), (error) => error.code === 'schema');
});

test('client follows every ordersBulk page', async (t) => {
  const { simulator, adapter } = simulated(t);
  simulator.pageSize = 2;
  for (let index = 0; index < 4; index += 1) simulator.addCardOrder({ businessDate: '2026-12-08' });
  const { guid } = simulator.enterCheck({ businessDate: '2026-12-08', roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID, taxBps: 700, tip: 320,
    lines: [{ externalId: 'item-a', name: 'Item A', quantity: 2, unitPrice: 1600 }] });
  const checks = await adapter.listChecks({ businessDate: '2026-12-08', roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID });
  assert.equal(checks.length, 1);
  assert.equal(checks[0].guid, guid);
  assert.equal(checks[0].subtotal, 3200);
  assert.equal(checks[0].tax, 224);
  assert.equal(checks[0].roundsPayments[0].amount, 3424);
  assert.equal(checks[0].roundsPayments[0].tip, 320);
  const pages = simulator.requests.filter((request) => request.path === '/orders/v2/ordersBulk');
  assert.ok(pages.length >= 3, 'the Rounds check sits on page 3');
});

test('client re-logs in once on an expired token', async (t) => {
  const { simulator, client } = simulated(t);
  await client.menus();
  assert.equal(simulator.loginCount, 1);
  simulator.revokeTokens();
  await client.menus();
  assert.equal(simulator.loginCount, 2);
  simulator.rejectAllTokens = true;
  await assert.rejects(client.menus(), classification('credentials'));
  assert.equal(simulator.loginCount, 3);
});

test('client classifies errors', async () => {
  const options = { clientId: 'id', clientSecret: 'secret', restaurantGuid: 'restaurant-guid', host: 'https://toast.invalid' };
  const run = (response) => new ToastClient({ ...options, fetchImpl: stubFetch([loginResponse(), response]) }).menus();
  await assert.rejects(run(json({}, 429, { 'Retry-After': '3' })), (error) => classification('rate_limit')(error) && error.retryAfterMs === 3000);
  await assert.rejects(run(json({}, 503)), classification('outcome_unknown'));
  await assert.rejects(run(new TypeError('fetch failed')), classification('outcome_unknown'));
  await assert.rejects(run(json({}, 400)), classification('rejected'));
  await assert.rejects(run(json({ restaurantGuid: 'x' })), classification('schema'));
  await assert.rejects(run(new Response('not json', { status: 200 })), classification('schema'));
  await assert.rejects(new ToastClient({ ...options, fetchImpl: stubFetch([json({}, 401)]) }).menus(), classification('credentials'));
  assert.throws(() => new ToastClient({ ...options, clientSecret: '' }), /credentials/i);
});

test('client is read-only and never exposes its token', async (t) => {
  const { simulator, client } = simulated(t);
  await client.menus();
  await client.orders({ businessDate: '2026-12-08' });
  await client.restaurantConfig();
  await client.otherPaymentTypes();
  const writes = simulator.requests.filter((request) => request.method !== 'GET');
  assert.deepEqual(writes.map((request) => request.path), ['/authentication/v1/authentication/login']);
  assert.ok(simulator.requests.filter((request) => request.method === 'GET')
    .every((request) => request.restaurant === SIMULATED_TOAST_CREDENTIALS.restaurantGuid && request.authorized));
  assert.doesNotMatch(JSON.stringify(client), /secret|token/i);
});

test('config reads return venue settings and the Rounds payment type, or null without scope', async (t) => {
  const { simulator, adapter } = simulated(t);
  assert.deepEqual(await adapter.readConfig(), { timeZone: 'America/New_York', closeoutHour: 4 });
  const types = await adapter.listOtherPaymentTypes();
  assert.ok(types.some((type) => type.guid === SIMULATED_ROUNDS_PAYMENT_GUID && type.name === 'Rounds'));
  simulator.deniedScopes = new Set(['restaurants:read', 'config:read']);
  assert.equal(await adapter.readConfig(), null);
  assert.equal(await adapter.listOtherPaymentTypes(), null);
});

test('mapMenu flags pricing, modifiers and tax rates', async (t) => {
  const { client } = simulated(t);
  const items = mapMenu(await client.menus());
  const byName = new Map(items.map((item) => [item.name, item]));
  const timed = items.find((item) => item.pricingStrategy === 'TIME_SPECIFIC_PRICE');
  assert.ok(timed, 'fixture has a happy-hour item');
  const required = byName.get('Pando’s Pickle-tini');
  assert.equal(required.hasRequiredModifiers, true);
  assert.equal(required.hasPricedModifiers, true);
  const espresso = byName.get('THE Espresso Marini');
  assert.equal(espresso.price, 1700);
  assert.equal(espresso.hasRequiredModifiers, false);
  assert.equal(espresso.group, 'Cocktails');
  assert.equal(espresso.menu, 'Bar');
  assert.match(espresso.externalId, /^[0-9a-f-]{36}$/);
  const taxSets = new Set(items.map((item) => item.taxRateGuids.join(',')));
  assert.equal(taxSets.size, 2, 'fixture has one item on a different tax rate');
  assert.equal(new Set(items.map((item) => item.externalId)).size, items.length);
  assert.throws(() => mapMenu({ restaurantGuid: 'x' }), classification('schema'));
});

test('mapChecks keeps only Rounds checks and converts money', () => {
  const order = (payments, overrides = {}) => ({ guid: 'order', businessDate: 20261208, voided: false, deleted: false, checks: [{
    guid: 'check', amount: 64, taxAmount: 4.48, totalAmount: 68.48, voided: false, deleted: false,
    selections: [{ item: { guid: 'item-a' }, displayName: 'Item A', quantity: 2, price: 32.0, voided: false },
      { item: { guid: 'item-a' }, displayName: 'Item A', quantity: 2, price: 32.0, voided: false },
      { item: { guid: 'item-b' }, displayName: 'Item B', quantity: 1, price: 9, voided: true }],
    payments, ...overrides }] });
  const rounds = { type: 'OTHER', otherPayment: { guid: 'rounds' }, amount: 68.48, tipAmount: 12.8, paymentStatus: 'CAPTURED' };
  const card = { type: 'CREDIT', amount: 68.48, tipAmount: 0, paymentStatus: 'CAPTURED' };
  const checks = mapChecks([order([card]), order([rounds]), order([{ ...rounds, otherPayment: { guid: 'house' } }])], { roundsPaymentGuid: 'rounds' });
  assert.equal(checks.length, 1);
  assert.deepEqual(checks[0].lines, [{ externalId: 'item-a', name: 'Item A', quantity: 4, amount: 6400 }]);
  assert.equal(checks[0].businessDate, '2026-12-08');
  assert.deepEqual(checks[0].roundsPayments, [{ amount: 6848, tip: 1280, voided: false }]);
  assert.equal(checks[0].subtotal, 6400);
  assert.equal(checks[0].tax, 448);
  assert.equal(checks[0].total, 6848);
  const voided = mapChecks([order([{ ...rounds, voidInfo: { voidDate: 'x' } }], { voided: true })], { roundsPaymentGuid: 'rounds' });
  assert.equal(voided[0].voided, true);
  assert.equal(voided[0].roundsPayments[0].voided, true);
  assert.throws(() => mapChecks({}, { roundsPaymentGuid: 'rounds' }), classification('schema'));
});

test('simulator injects entry mistakes', async (t) => {
  const { simulator, adapter } = simulated(t);
  const entry = { businessDate: '2026-12-08', roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID, taxBps: 700, tip: 300,
    lines: [{ externalId: 'a', name: 'A', quantity: 2, unitPrice: 1000 }, { externalId: 'b', name: 'B', quantity: 1, unitPrice: 500 }] };
  const list = (businessDate) => adapter.listChecks({ businessDate, roundsPaymentGuid: SIMULATED_ROUNDS_PAYMENT_GUID });
  simulator.enterCheck({ ...entry, mistake: 'wrong_quantity' });
  assert.equal((await list('2026-12-08')).filter((check) => !check.voided)[0].lines[0].quantity, 3);
  simulator.enterCheck(entry);
  const live = (await list('2026-12-08')).filter((check) => !check.voided);
  assert.equal(live.length, 1, 'a replacement voids the earlier entry');
  assert.equal(live[0].lines[0].quantity, 2);
  simulator.enterCheck({ ...entry, mistake: 'duplicate' });
  assert.equal((await list('2026-12-08')).filter((check) => !check.voided).length, 2);
  simulator.enterCheck({ ...entry, mistake: 'next_day' });
  assert.equal((await list('2026-12-08')).filter((check) => !check.voided).length, 0);
  assert.equal((await list('2026-12-09')).filter((check) => !check.voided).length, 1);
  simulator.enterCheck({ ...entry, mistake: 'missing_item' });
  assert.equal((await list('2026-12-08')).filter((check) => !check.voided)[0].lines.length, 1);
  simulator.enterCheck({ ...entry, mistake: 'wrong_tip' });
  assert.equal((await list('2026-12-08')).filter((check) => !check.voided)[0].roundsPayments[0].tip, 400);
  simulator.enterCheck({ ...entry, mistake: 'voided' });
  assert.equal((await list('2026-12-08')).filter((check) => !check.voided).length, 0);
  assert.throws(() => simulator.enterCheck({ ...entry, mistake: 'gremlins' }), RangeError);
});

test('simulator menu prices can change', async (t) => {
  const { simulator, adapter } = simulated(t);
  const before = (await adapter.fetchMenu()).find((item) => item.name === 'Negroni');
  simulator.setItemPrice(before.externalId, 1500);
  const after = (await adapter.fetchMenu()).find((item) => item.name === 'Negroni');
  assert.equal(before.price, 1400);
  assert.equal(after.price, 1500);
});

test('a check repeated across shifting pages is read once', async (t) => {
  const { simulator } = simulated(t);
  simulator.pageSize = 1;
  simulator.addCardOrder({ businessDate: '2026-12-08' });
  simulator.addCardOrder({ businessDate: '2026-12-08' });
  // Offset paging while Toast is live: page 2 repeats page 1 because a new order shifted the list.
  const client = new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl: (url, init) => {
    const next = new URL(url);
    if (next.pathname.endsWith('/ordersBulk')) next.searchParams.set('page', String(Math.max(1, Number(next.searchParams.get('page')) - 1)));
    return simulator.fetch(next.href, init);
  } });
  const orders = await client.orders({ businessDate: '2026-12-08' });
  assert.equal(orders.length, 2);
  assert.equal(new Set(orders.map((order) => order.guid)).size, 2);
});

test('mapMenu marks items hidden from the Toast register', async (t) => {
  const { client } = simulated(t);
  const raw = await client.menus();
  const hide = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.name === 'THE Espresso Marini' && Array.isArray(node.visibility)) node.visibility = ['TOAST_ONLINE_ORDERING'];
    Object.values(node).forEach(hide);
  };
  hide(raw);
  const items = mapMenu(raw);
  assert.equal(items.find((item) => item.name === 'THE Espresso Marini').onPos, false);
  assert.equal(items.find((item) => item.name === 'Negroni').onPos, true);
});

test('only settled Rounds payments count as received, partial refunds count net, and sub-cent amounts are refused', () => {
  const order = (payment, check = {}) => [{ guid: 'o', businessDate: 20261208, checks: [{ guid: 'c', amount: 10, taxAmount: 0.7, totalAmount: 10.7,
    selections: [{ item: { guid: 'a' }, quantity: 1, price: 10 }], payments: [{ type: 'OTHER', otherPayment: { guid: 'rounds' }, amount: 10.7, tipAmount: 2, ...payment }], ...check }] }];
  const map = (payment, check) => mapChecks(order(payment, check), { roundsPaymentGuid: 'rounds' })[0];
  assert.equal(map({ paymentStatus: 'CAPTURED' }).roundsPayments[0].voided, false);
  for (const paymentStatus of ['DENIED', 'ERROR', 'CANCELLED', 'AUTHORIZED', 'PENDING', 'VOIDED', 'SOMETHING_NEW']) {
    assert.equal(map({ paymentStatus }).roundsPayments[0].voided, true, paymentStatus);
  }
  assert.equal(map({ paymentStatus: 'CAPTURED', refundStatus: 'FULL' }).roundsPayments[0].voided, true);
  assert.equal(map({ paymentStatus: 'CAPTURED', refundStatus: 'PARTIAL', refund: { refundAmount: 2.5 } }).roundsPayments[0].amount, 820);
  assert.throws(() => map({ paymentStatus: 'CAPTURED', amount: 10.704 }), /whole cents/);
  assert.throws(() => map({}, { taxAmount: 0.705 }), /whole cents/);
});
