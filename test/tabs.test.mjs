import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomUUID, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import fc from 'fast-check';
import { RoundsService } from '../src/domain.mjs';
import { centsAtRate } from '../src/money.mjs';
import { nextLocalHour } from '../src/bridge/business-date.mjs';
import { encryptPayload, isPushEndpoint, sendWebPush, vapidHeader, createVapidKeys } from '../src/push.mjs';

// Bar tabs: docs/superpowers/specs/2026-12-10-bar-tabs-design.md (invariants T1–T11).
const venueId = 'oconnors';
const guest = { venueId, id: 'guest-a', role: 'customer' };
const otherGuest = { venueId, id: 'guest-b', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const open = (changes = {}) => ({ firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), ...changes });
const drink = (itemId = 'common0') => ({ itemId, idempotencyKey: randomUUID(), eligible: true });
// common0 is $11.00. At the 25% cap: 1 drink 1543, 4 drinks 5874, 5 drinks 7318 (tax 6.25%, fee 99).
const capped = (subtotal) => subtotal + centsAtRate(subtotal, 625) + centsAtRate(subtotal, 2500) + 99;

// Tabs are refused for a few hours after last call (02:00 by default), so tests that open one at the real time put last call
// twelve hours away. Tests about last call itself set their own clock.
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

function setup(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-tabs-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const instances = [];
  const start = (extra = {}) => {
    const instance = new RoundsService({ ...paths, ...options, ...extra });
    instances.push(instance);
    return instance;
  };
  t.after(() => {
    for (const instance of instances) instance.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const service = start();
  service.updateConfig(manager, { tabCloseHour: farLastCall() });
  return { service, start, paths };
}

const simPayment = (service, providerId) => service.simulator.payments(venueId).find((payment) => payment.id === providerId);
const holdOf = (paths, tabId) => {
  const db = new DatabaseSync(paths.dbPath, { readOnly: true });
  try { return db.prepare(`SELECT * FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' ORDER BY created_at`).all(tabId); } finally { db.close(); }
};
const errors = (service) => service.dashboard(manager).reconciliation.filter((finding) => finding.severity === 'error');

test('a guest opens a tab on the venue hold; only they see its pickup code', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  assert.equal(tab.state, 'open');
  assert.equal(tab.hold.amount, 6000);
  assert.equal(tab.hold.state, 'succeeded');
  assert.equal(tab.customerName, 'Maya Chen');
  assert.ok(tab.word && tab.claimToken && tab.color);
  assert.equal(tab.headroom, 6000 - 99);
  assert.ok(!('claimToken' in service.getTab(bartender, tab.id)));
  assert.throws(() => service.getTab(otherGuest, tab.id), code('tab_not_found'));
  assert.throws(() => service.getTab({ ...bartender, venueId: 'elsewhere' }, tab.id), code('tab_not_found'));
  await assert.rejects(service.openTab(guest, open()), code('tab_already_open'));
  // A retry of the same open reuses its hold: one authorization at the provider.
  const request = open();
  const second = await service.openTab(otherGuest, request);
  assert.equal((await service.openTab(otherGuest, request)).id, second.id);
  await assert.rejects(service.openTab(otherGuest, { ...request, lastName: 'Other' }), code('idempotency_conflict'));
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'authorize').length, 2);
  // Tab and round pickup words never collide.
  assert.notEqual(second.word, tab.word);
  const round = await service.checkout(guest, { items: [{ itemId: 'common0', quantity: 1 }], tipBps: 2000, customerName: 'Maya', idempotencyKey: randomUUID() });
  assert.ok(![tab.word, second.word].includes(round.word));
});

test('T1: a drink goes on only if the tab at a 25% tip still fits in the confirmed hold', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  for (let i = 0; i < 4; i += 1) service.addTabLine(bartender, tab.id, drink());
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), code('tab_limit'));
  const full = service.getTab(guest, tab.id);
  assert.equal(full.drinks, 4);
  assert.equal(full.headroom, 6000 - capped(4400));
  // ID check is required, and a guest can never ring drinks.
  assert.throws(() => service.addTabLine(bartender, tab.id, { ...drink(), eligible: false }), code('eligibility_required'));
  assert.throws(() => service.addTabLine(guest, tab.id, drink()), code('forbidden'));
  // A retried add is the same drink, once.
  const again = drink();
  service.removeTabLine(bartender, tab.id, { lineId: full.lines[0].id });
  service.addTabLine(bartender, tab.id, again);
  service.addTabLine(bartender, tab.id, again);
  assert.throws(() => service.addTabLine(bartender, tab.id, { ...again, itemId: 'common4' }), code('idempotency_conflict'));
  const after = service.getTab(bartender, tab.id);
  assert.equal(after.drinks, 4);
  assert.equal(after.lines.length, 5);
  assert.equal(after.lines[0].removed, true);
  // T11: removed drinks stay on record and out of the total.
  assert.equal(after.money.subtotal, 4400);
});

test('over the hold: the refused drink asks the guest on their phone to approve more room, and a bigger hold clears the ask', async (t) => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, init }); return { status: 201 }; };
  const { service } = setup(t, { push: { fetchImpl, subject: 'https://rounds.example' } });
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  service.subscribePush(guest, { endpoint: 'https://fcm.googleapis.com/fcm/send/room', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') } });
  const tab = await service.openTab(guest, open());
  for (let i = 0; i < 4; i += 1) service.addTabLine(bartender, tab.id, drink());
  assert.equal(service.getTab(guest, tab.id).roomRequested, false);
  // The bartender is told the guest has been asked; the message names no amount.
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), (error) => error.code === 'tab_limit' && /asked the guest/.test(error.message) && !/\$/.test(error.message));
  assert.equal(service.getTab(guest, tab.id).roomRequested, true);
  assert.equal(service.getTab(bartender, tab.id).roomRequested, true);
  await service.flushNotices();
  assert.equal(sent.length, 1);
  // A second refused drink does not ping the guest again.
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), code('tab_limit'));
  await service.flushNotices();
  assert.equal(sent.length, 1);
  const raised = await service.raiseTabHold(guest, tab.id, { amount: 10000, idempotencyKey: randomUUID() });
  assert.equal(raised.roomRequested, false);
  service.addTabLine(bartender, tab.id, drink());
  assert.equal(service.getTab(guest, tab.id).drinks, 5);
});

test('raising the limit places a new hold, releases the old one, and frees room for drinks', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  for (let i = 0; i < 4; i += 1) service.addTabLine(bartender, tab.id, drink());
  await assert.rejects(service.raiseTabHold(guest, tab.id, { amount: 5000, idempotencyKey: randomUUID() }), code('invalid_hold'));
  await assert.rejects(service.raiseTabHold(guest, tab.id, { amount: 60000, idempotencyKey: randomUUID() }), code('invalid_hold'));
  await assert.rejects(service.raiseTabHold(bartender, tab.id, { amount: 10000, idempotencyKey: randomUUID() }), code('forbidden'));
  const raised = await service.raiseTabHold(guest, tab.id, { amount: 10000, idempotencyKey: randomUUID() });
  assert.equal(raised.hold.amount, 10000);
  assert.equal(raised.raise.state, 'succeeded');
  const [first, second] = holdOf(paths, tab.id);
  assert.equal(simPayment(service, first.provider_id).state, 'voided');
  assert.equal(simPayment(service, second.provider_id).state, 'authorized');
  service.addTabLine(bartender, tab.id, drink());
  assert.equal(service.getTab(bartender, tab.id).drinks, 5);
  assert.deepEqual(errors(service), []);
});

test('T5/T6: the guest picks a tip and asks to close; only staff or the auto-close charge', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  assert.throws(() => service.requestTabClose(guest, tab.id, { tipBps: 3000 }), code('invalid_tip'));
  await assert.rejects(service.closeTab(guest, tab.id, { version: tab.version }), code('forbidden'));
  const current = service.getTab(bartender, tab.id);
  await assert.rejects(service.closeTab(bartender, tab.id, { version: current.version }), code('tip_required'));
  const asked = service.requestTabClose(guest, tab.id, { tipBps: 2000 });
  assert.equal(asked.closeRequested, true);
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 0);
  await assert.rejects(service.closeTab(bartender, tab.id, { version: current.version }), code('stale_version'));
});

test('T2/T4: closing captures the tab total from the hold, once, and the order runs the normal money path', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.addTabLine(bartender, tab.id, drink('common4'));
  service.requestTabClose(guest, tab.id, { tipBps: 2000 });
  const before = service.getTab(bartender, tab.id);
  const [closed, again] = await Promise.all([service.closeTab(bartender, tab.id, { version: before.version }),
    service.closeTab(bartender, tab.id, { version: before.version })]);
  assert.equal(closed.state, 'closed');
  assert.equal(again.order.id, closed.order.id);
  const subtotal = 2300;
  const total = subtotal + centsAtRate(subtotal, 625) + centsAtRate(subtotal, 2000) + 99;
  assert.equal(closed.order.total, total);
  assert.equal(closed.order.paymentState, 'capture_confirmed');
  const order = service.getOrder(guest, closed.order.id);
  assert.equal(order.fulfillment, 'served');
  assert.equal(order.items.length, 2);
  assert.equal(order.money.total, total);
  const captures = service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture');
  assert.equal(captures.length, 1);
  assert.equal(captures[0].result.amount, total);
  const payment = simPayment(service, service.getOrder(manager, order.id).payment.providerId);
  assert.equal(payment.amount, 6000);
  assert.equal(payment.captured, total);
  await service.tick({ force: true });
  const board = service.dashboard(manager);
  assert.equal(board.metrics.captured, total);
  assert.equal(board.metrics.ledgerBalance, 0);
  assert.deepEqual(board.outbox.map((row) => [row.type, row.state]), [['pos_sale', 'synced'], ['pos_serve', 'synced']]);
  assert.deepEqual(errors(service), []);
  // A closed tab takes no more drinks, through the service or straight into the database (T3).
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), code('tab_not_open'));
  // Refunds work on the tab's order like any round, and never past what was captured.
  await assert.rejects(service.refund(manager, order.id, { version: order.version, amount: total + 1, idempotencyKey: randomUUID() }), code('refund_exceeds_balance'));
  const refunded = await service.refund(manager, order.id, { version: service.getOrder(manager, order.id).version, amount: total, idempotencyKey: randomUUID() });
  assert.equal(refunded.payment.state, 'fully_refunded');
  assert.deepEqual(errors(service), []);
});

test('T3: the database refuses a drink on a closed tab and an edit to a settled tab', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.requestTabClose(guest, tab.id, { tipBps: 0 });
  await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  const db = new DatabaseSync(paths.dbPath);
  try {
    assert.throws(() => db.prepare(`INSERT INTO tab_lines(id, tab_id, position, client_key, item_id, name, unit_price, prep_seconds,
      added_by, added_at) VALUES ('x', ?, 9, 'k', 'common0', 'Vodka soda', 1100, 30, 'bartender-a', 0)`).run(tab.id), /only to an open tab/);
    assert.throws(() => db.prepare(`UPDATE tab_lines SET removed_at = 1 WHERE tab_id = ?`).run(tab.id), /removed only once, from an open tab/);
    assert.throws(() => db.prepare(`UPDATE tabs SET hold_amount = 99999 WHERE id = ?`).run(tab.id), /settled tab is immutable/);
    assert.throws(() => db.prepare(`DELETE FROM tab_lines WHERE tab_id = ?`).run(tab.id), /never deleted/);
  } finally { db.close(); }
});

test('T3: racing workers adding drinks and closing never leave a drink outside the captured order', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.requestTabClose(guest, tab.id, { tipBps: 2000 });
  const version = service.getTab(bartender, tab.id).version;
  const start = new SharedArrayBuffer(4);
  const source = `
    const { workerData, parentPort } = require('node:worker_threads');
    (async () => {
      const { RoundsService } = await import(workerData.moduleUrl);
      const service = new RoundsService(workerData.paths);
      try {
        parentPort.postMessage('ready');
        Atomics.wait(new Int32Array(workerData.start), 0, 0, 5000);
        const result = workerData.action === 'close'
          ? await service.closeTab(workerData.actor, workerData.tabId, { version: workerData.version })
          : service.addTabLine(workerData.actor, workerData.tabId, { itemId: 'common0', idempotencyKey: workerData.key, eligible: true });
        parentPort.postMessage({ ok: true, state: result.state });
      } catch (error) {
        parentPort.postMessage({ error: error.code ?? error.message });
      } finally { service.close(); }
    })();`;
  const actions = ['close', 'add', 'add', 'add'];
  const results = [];
  const ready = actions.map((action, index) => {
    const worker = new Worker(source, { eval: true, workerData: { start, paths, action, actor: bartender, tabId: tab.id, version,
      key: `race-${index}`, moduleUrl: new URL('../src/domain.mjs', import.meta.url).href } });
    t.after(() => worker.terminate());
    results.push(new Promise((resolve, reject) => { worker.on('message', (message) => { if (message !== 'ready') resolve(message); }); worker.once('error', reject); }));
    return new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); });
  });
  await Promise.all(ready);
  Atomics.store(new Int32Array(start), 0, 1);
  Atomics.notify(new Int32Array(start), 0);
  const outcomes = await Promise.all(results);
  const closer = outcomes[0];
  const final = service.getTab(bartender, tab.id);
  if (closer.ok) {
    assert.equal(final.state, 'closed');
  } else {
    // An add landed first and moved the version: the close was refused, nothing was charged, and the tab is still open.
    assert.equal(closer.error, 'stale_version');
    assert.equal(final.state, 'open');
    // The drink landed after the guest's tip, so the guest picks again (game-the-system round), then the tab closes.
    service.requestTabClose(guest, tab.id, { tipBps: 2000 });
    await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  }
  for (const outcome of outcomes.slice(1)) assert.ok(outcome.ok || outcome.error === 'tab_not_open', JSON.stringify(outcome));
  const settled = service.getTab(bartender, tab.id);
  const order = service.getOrder(manager, settled.order.id);
  assert.equal(order.items.length, settled.drinks);
  assert.equal(order.money.subtotal, settled.drinks * 1100);
  await service.tick({ force: true });
  assert.deepEqual(errors(service), []);
});

test('T7: a tab with no drinks releases its hold and charges nothing', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  const line = service.addTabLine(bartender, tab.id, drink()).lines[0];
  service.removeTabLine(bartender, tab.id, { lineId: line.id });
  // The guest picks the tip (the 25% walk-out close needs the guest asked first: test 'walk-out' in tabs.test.mjs).
  service.requestTabClose(guest, tab.id, { tipBps: 2500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  assert.equal(closed.state, 'released');
  assert.equal(closed.order, null);
  assert.equal(simPayment(service, holdOf(paths, tab.id)[0].provider_id).state, 'voided');
  assert.equal(service.listOrders(manager).length, 0);
  assert.deepEqual(errors(service), []);
});

test('T8: an unknown hold stays visible and blocked, then settles with the same key', async (t) => {
  const { service, paths } = setup(t);
  service.simulator.armFault('authorize', 'unavailable');
  const tab = await service.openTab(guest, open());
  assert.equal(tab.state, 'opening');
  assert.equal(tab.hold.state, 'unknown');
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), code('tab_not_open'));
  assert.ok(service.dashboard(manager).reconciliation.some((finding) => finding.code === 'tab_hold_pending'));
  await service.tick({ force: true });
  assert.equal(service.getTab(guest, tab.id).state, 'open');
  const [hold] = holdOf(paths, tab.id);
  assert.equal(hold.attempts, 2);
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'authorize').length, 1);
  // A lost capture response is retried with the same key, captured once.
  service.addTabLine(bartender, tab.id, drink());
  service.simulator.armFault('capture', 'lose_response');
  // The guest picks the tip (the 25% walk-out close needs the guest asked first: test 'walk-out' in tabs.test.mjs).
  service.requestTabClose(guest, tab.id, { tipBps: 2500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  assert.equal(closed.order.paymentState, 'capture_outcome_unknown');
  assert.ok(!errors(service).some((finding) => finding.code === 'tab_capture_failed'));
  await service.tick({ force: true });
  assert.equal(service.getTab(guest, tab.id).order.paymentState, 'capture_confirmed');
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
  assert.deepEqual(errors(service), []);
});

test('T9: a raise confirmed after the tab closed is released, never captured', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.simulator.armFault('authorize', 'unavailable');
  const pending = await service.raiseTabHold(guest, tab.id, { amount: 9000, idempotencyKey: randomUUID() });
  assert.equal(pending.raise.state, 'unknown');
  await assert.rejects(service.raiseTabHold(guest, tab.id, { amount: 9500, idempotencyKey: randomUUID() }), code('raise_pending'));
  service.requestTabClose(guest, tab.id, { tipBps: 2500 });
  await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  await service.tick({ force: true });
  const [first, raise] = holdOf(paths, tab.id);
  assert.equal(raise.state, 'succeeded');
  assert.equal(simPayment(service, raise.provider_id).state, 'voided');
  assert.equal(simPayment(service, first.provider_id).state, 'captured');
  assert.deepEqual(errors(service), []);
});

test('a declined tab capture is reported: drinks were served against a hold that was not captured', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  await service.updateConfig(manager, { captureFailure: true });
  // The guest picks the tip (the 25% walk-out close needs the guest asked first: test 'walk-out' in tabs.test.mjs).
  service.requestTabClose(guest, tab.id, { tipBps: 2500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  assert.equal(closed.order.paymentState, 'capture_failed');
  assert.deepEqual(errors(service).map((finding) => finding.code), ['tab_capture_failed']);
});

test('bar close sends one closing notice, then the tab auto-closes at the guest tip or 25%', async (t) => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, init }); return { status: 201 }; };
  const { service } = setup(t, { push: { fetchImpl, subject: 'https://rounds.example' } });
  const lastCall = farLastCall();
  await service.updateConfig(manager, { timeZone: 'America/New_York', tabCloseHour: lastCall, tabGraceMinutes: 30 });
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') } };
  assert.throws(() => service.subscribePush(guest, { ...subscription, endpoint: 'https://169.254.169.254/latest' }), code('invalid_subscription'));
  service.subscribePush(guest, subscription);
  const first = await service.openTab(guest, open());
  const second = await service.openTab(otherGuest, open({ firstName: 'Sam', lastName: 'Lee' }));
  service.addTabLine(bartender, first.id, drink());
  service.addTabLine(bartender, second.id, drink());
  service.requestTabClose(guest, first.id, { tipBps: 1500 });
  const noticeAt = nextLocalHour(first.openedAt, 'America/New_York', lastCall);
  assert.equal(first.noticeAt, noticeAt);
  assert.equal(first.autoCloseAt, noticeAt + 30 * 60000);
  const now = Date.now;
  t.after(() => { Date.now = now; });
  Date.now = () => noticeAt + 1000;
  await service.tick();
  await service.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, subscription.endpoint);
  assert.match(sent[0].init.headers.Authorization, /^vapid t=.+, k=/);
  const pushed = JSON.parse(decrypt(sent[0].init.body, ua, Buffer.alloc(16, 7)));
  assert.equal(pushed.title, 'Bar’s closing');
  assert.equal(service.getTab(guest, first.id).closingNotice, true);
  assert.equal(service.getTab(guest, first.id).state, 'open');
  // Drinks can still go on until the auto-close.
  service.addTabLine(bartender, second.id, drink());
  Date.now = () => noticeAt + 30 * 60000 + 1000;
  assert.throws(() => service.addTabLine(bartender, second.id, drink()), code('tab_closing'));
  await service.tick();
  const auto = service.getTab(guest, first.id);
  assert.equal(auto.state, 'closed');
  assert.equal(auto.closeReason, 'auto');
  assert.equal(auto.order.total, 1100 + 69 + centsAtRate(1100, 1500) + 99);
  const other = service.getTab(otherGuest, second.id);
  assert.equal(other.order.total, 2200 + centsAtRate(2200, 625) + centsAtRate(2200, 2500) + 99);
  assert.equal(other.order.paymentState, 'capture_confirmed');
  assert.deepEqual(errors(service), []);
});

test('fast-check: whatever drinks, removals and tips happen, the captured total never exceeds the hold', async (t) => {
  const { service } = setup(t);
  const prices = service.catalog(venueId).filter((item) => !item.requiredModifier && item.price > 0).map((item) => item.id);
  let guestNumber = 0;
  await fc.assert(fc.asyncProperty(
    fc.array(fc.oneof(fc.record({ add: fc.constantFrom(...prices) }), fc.record({ remove: fc.nat(20) })), { maxLength: 25 }),
    fc.integer({ min: 0, max: 2500 }), fc.boolean(),
    async (steps, tipBps, raise) => {
      guestNumber += 1;
      const actor = { venueId, id: `guest-${guestNumber}`, role: 'customer' };
      const tab = await service.openTab(actor, open());
      if (raise) await service.raiseTabHold(actor, tab.id, { amount: 12000, idempotencyKey: randomUUID() });
      for (const step of steps) {
        const current = service.getTab(bartender, tab.id);
        if (step.add) {
          const price = service.catalog(venueId).find((item) => item.id === step.add).price;
          const live = current.lines.filter((line) => !line.removed).reduce((sum, line) => sum + line.unitPrice, 0);
          const fits = capped(live + price) <= current.hold.amount;
          try { service.addTabLine(bartender, tab.id, drink(step.add)); assert.ok(fits, 'an add past the cap was accepted'); } catch (error) {
            // Past the largest hold any tab can have ($500) the refusal says so (tab_at_max, break round 1); below it, tab_limit.
            assert.equal(error.code, capped(live + price) > 50000 && current.hold.amount < capped(live + price) ? 'tab_at_max' : 'tab_limit');
            assert.ok(!fits, 'an add within the cap was refused');
          }
        } else {
          const live = current.lines.filter((line) => !line.removed);
          if (live.length) service.removeTabLine(bartender, tab.id, { lineId: live[step.remove % live.length].id });
        }
      }
      service.requestTabClose(actor, tab.id, { tipBps });
      const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
      if (closed.state === 'released') return;
      assert.ok(closed.order.total <= closed.hold.amount);
      assert.equal(closed.order.paymentState, 'capture_confirmed');
    }), { numRuns: 40 });
  assert.deepEqual(errors(service), []);
});

test('venue settings: tabs can be switched off and the hold set within $20 to $500', async (t) => {
  const { service } = setup(t);
  assert.throws(() => service.updateConfig(manager, { tabHold: 1999 }), code('invalid_configuration'));
  assert.throws(() => service.updateConfig(manager, { tabHold: 50001 }), code('invalid_configuration'));
  service.updateConfig(manager, { tabHold: 8000 });
  assert.equal((await service.openTab(guest, open())).hold.amount, 8000);
  service.updateConfig(manager, { tabsEnabled: false });
  await assert.rejects(service.openTab(otherGuest, open()), code('tabs_disabled'));
  // An open tab blocks moving the business day or the POS route, like an open round.
  assert.throws(() => service.updateConfig(manager, { closeoutHour: 5 }), code('business_day_change_blocked'));
});

function decrypt(body, ua, auth) {
  const salt = body.subarray(0, 16);
  const idLength = body[20];
  const sender = body.subarray(21, 21 + idLength);
  const ikm = Buffer.from(hkdfSync('sha256', ua.computeSecret(sender), auth,
    Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), sender]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const data = body.subarray(21 + idLength);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
  assert.equal(plain.at(-1), 2);
  return plain.subarray(0, -1).toString();
}

test('Web Push: payloads decrypt for the subscriber, VAPID tokens verify, and only push services are called', async () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = Buffer.alloc(16, 3);
  const keys = { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
  assert.equal(decrypt(encryptPayload('{"hi":1}', keys), ua, auth), '{"hi":1}');
  const vapid = createVapidKeys();
  const header = vapidHeader('https://web.push.apple.com/abc', vapid, 'https://rounds.example', 1_800_000_000_000);
  const [, token, publicKey] = /^vapid t=([^,]+), k=(.+)$/.exec(header);
  assert.equal(publicKey, vapid.publicKey);
  const [head, claims, signature] = token.split('.');
  const point = Buffer.from(vapid.publicKey, 'base64url');
  const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://web.push.apple.com');
  for (const bad of ['http://fcm.googleapis.com/x', 'https://localhost/x', 'https://fcm.googleapis.com.evil.test/x', 'https://fcm.googleapis.com:8443/x',
    'https://user@fcm.googleapis.com/x', 'https://10.0.0.1/x']) assert.equal(isPushEndpoint(bad), false, bad);
  let called = false;
  assert.equal(await sendWebPush({ endpoint: 'https://127.0.0.1/x', ...keys }, {}, { keys: vapid, subject: 'https://rounds.example', fetchImpl: async () => { called = true; } }), 0);
  assert.equal(called, false);
});

test('no new tab opens in the hours right after last call, so a tab never runs into the next night', async (t) => {
  const { service } = setup(t);
  await service.updateConfig(manager, { timeZone: 'America/New_York', tabCloseHour: 2 });
  const now = Date.now;
  t.after(() => { Date.now = now; });
  // 02:15 EST, a quarter hour after last call: refused, and nothing is held.
  Date.now = () => Date.parse('2027-01-16T07:15:00Z');
  await assert.rejects(service.openTab(guest, open()), code('tabs_closed_tonight'));
  assert.equal(service.simulator.payments(venueId).length, 0);
  // 21:00 the next evening: fine, and last call is five hours away.
  Date.now = () => Date.parse('2027-01-17T02:00:00Z');
  const tab = await service.openTab(guest, open());
  assert.equal(tab.noticeAt, Date.parse('2027-01-17T07:00:00Z'));
});

test('reconciliation checks every tab hold at the provider: a replaced hold that was captured, or a live hold voided, is an error', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  await service.raiseTabHold(guest, tab.id, { amount: 10000, idempotencyKey: randomUUID() });
  const [replaced, live] = holdOf(paths, tab.id);
  assert.equal(simPayment(service, replaced.provider_id).state, 'voided');
  assert.deepEqual(errors(service), []);
  const tamper = (sql, id) => { const db = new DatabaseSync(paths.providerPath); try { db.prepare(sql).run(id); } finally { db.close(); } };
  // Charged outside Rounds on a hold Rounds released.
  tamper(`UPDATE payments SET state = 'captured', captured = amount WHERE id = ?`, replaced.provider_id);
  assert.deepEqual(errors(service).map((finding) => [finding.code, finding.tabId]), [['tab_hold_captured', tab.id]]);
  // The hold behind an open tab is gone: drinks would be handed over with nothing held.
  tamper(`UPDATE payments SET state = 'voided' WHERE id = ?`, live.provider_id);
  assert.deepEqual(errors(service).map((finding) => finding.code).sort(), ['tab_hold_captured', 'tab_hold_state_mismatch']);
  assert.ok(errors(service).every((finding) => finding.tabId === tab.id && !finding.orderId));
});

test('a push service that never answers does not hold up the tab worker', async (t) => {
  const hung = () => new Promise(() => {});
  const { service } = setup(t, { push: { fetchImpl: hung, subject: 'https://rounds.example' } });
  const lastCall = farLastCall();
  service.updateConfig(manager, { timeZone: 'America/New_York', tabCloseHour: lastCall, tabGraceMinutes: 30 });
  for (let index = 0; index < 5; index += 1) {
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    service.subscribePush(guest, { endpoint: `https://fcm.googleapis.com/fcm/send/${index}`, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, index).toString('base64url') } });
  }
  const tab = await service.openTab(guest, open());
  const now = Date.now;
  t.after(() => { Date.now = now; });
  Date.now = () => tab.noticeAt + 1000;
  const started = now();
  await service.tick();
  assert.ok(now() - started < 6000, `tick took ${now() - started} ms`);
  assert.equal(service.getTab(guest, tab.id).closingNotice, true);
});

// Fix-all (2026-12-11): the 25% walk-out close needs the guest asked on their phone and 15 minutes to pick a tip.
const backdateAsk = (paths, tabId, minutes) => {
  const db = new DatabaseSync(paths.dbPath);
  try { db.prepare('UPDATE tabs SET left_asked_at = left_asked_at - ? WHERE id = ?').run(minutes * 60_000, tabId); } finally { db.close(); }
};

test('walk-out: a bartender closes at 25% only after asking the guest and waiting 15 minutes', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  const version = () => service.getTab(bartender, tab.id).version;
  await assert.rejects(service.closeTab(bartender, tab.id, { version: version(), defaultTip: true }), code('ask_guest_first'));
  assert.throws(() => service.askGuestToClose(guest, tab.id, {}), (error) => error.status === 403);
  const asked = service.askGuestToClose(bartender, tab.id, {});
  assert.equal(asked.asked, true);
  assert.ok(asked.walkoutCloseAt - asked.leftAskedAt === 15 * 60_000);
  // Asking again keeps the first time, so the wait can't be restarted or skipped.
  assert.equal(service.askGuestToClose(manager, tab.id, {}).asked, false);
  assert.equal(service.getTab(guest, tab.id).leftAskedAt, asked.leftAskedAt);
  await assert.rejects(service.closeTab(bartender, tab.id, { version: version(), defaultTip: true }), code('walkout_wait'));
  backdateAsk(paths, tab.id, 14);
  await assert.rejects(service.closeTab(manager, tab.id, { version: version(), defaultTip: true }), code('walkout_wait'));
  assert.equal(service.getTab(guest, tab.id).state, 'open');
  backdateAsk(paths, tab.id, 1);
  const closed = await service.closeTab(bartender, tab.id, { version: version(), defaultTip: true });
  assert.equal(closed.state, 'closed');
  assert.equal(closed.tipBps, 2500);
  const order = service.getOrder(guest, closed.order.id);
  assert.equal(order.money.tip, centsAtRate(1100, 2500));
  assert.deepEqual(errors(service), []);
});

test('walk-out: a guest who picks a tip after being asked closes at their tip, with no wait', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.askGuestToClose(bartender, tab.id, {});
  service.requestTabClose(guest, tab.id, { tipBps: 1000 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version, defaultTip: true });
  assert.equal(service.getOrder(guest, closed.order.id).money.tip, centsAtRate(1100, 1000));
  // A closed tab can't be asked.
  assert.throws(() => service.askGuestToClose(bartender, tab.id, {}), code('tab_not_open'));
});

test('walk-out: the guest is told on their phone when asked', async (t) => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, init }); return { status: 201 }; };
  const { service } = setup(t, { push: { fetchImpl, subject: 'https://rounds.example' } });
  const tab = await service.openTab(guest, open());
  const keys = createVapidKeys();
  service.subscribePush(guest, { endpoint: 'https://fcm.googleapis.com/fcm/send/walkout', keys: { p256dh: keys.publicKey, auth: 'AAAAAAAAAAAAAAAAAAAAAA' } });
  service.addTabLine(bartender, tab.id, drink());
  service.askGuestToClose(bartender, tab.id, {});
  await service.flushNotices();
  for (let i = 0; i < 20 && !sent.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://fcm.googleapis.com/fcm/send/walkout');
});

// Game-the-system round (2026-12-11).
// Drink lines are immutable, so the clock moves forward instead.
const later = (t, minutes) => {
  const realNow = Date.now;
  Date.now = () => realNow() + minutes * 60_000;
  t.after(() => { Date.now = realNow; });
  return () => { Date.now = realNow; };
};

test('game round: a tip picked before the last drink is asked again, so 0% before drinking does not dodge the walk-out rule', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.requestTabClose(guest, tab.id, { tipBps: 0 });
  const poured = service.addTabLine(bartender, tab.id, drink());
  assert.equal(poured.tipChosen, false);
  assert.equal(poured.closeRequested, false);
  await assert.rejects(service.closeTab(bartender, tab.id, { version: poured.version, defaultTip: true }), code('ask_guest_first'));
  // A drink slipped on after the guest asked to close: the guest picks again for the new total.
  service.requestTabClose(guest, tab.id, { tipBps: 1500 });
  const after = service.addTabLine(bartender, tab.id, drink());
  assert.equal(after.tipChosen, false);
  await assert.rejects(service.closeTab(bartender, tab.id, { version: after.version }), code('tip_required'));
  service.requestTabClose(guest, tab.id, { tipBps: 1500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  assert.equal(service.getOrder(guest, closed.order.id).money.tip, centsAtRate(2200, 1500));
});

test('game round: a drink added after a walk-out ask restarts the ask, so the guest gets their 15 minutes for it', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.askGuestToClose(bartender, tab.id, {});
  backdateAsk(paths, tab.id, 20);
  const again = service.addTabLine(bartender, tab.id, drink());
  assert.equal(again.leftAskedAt, null);
  await assert.rejects(service.closeTab(bartender, tab.id, { version: again.version, defaultTip: true }), code('ask_guest_first'));
});

test('game round: after 10 minutes only a manager takes a drink off a tab', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  const [line] = service.addTabLine(bartender, tab.id, drink()).lines;
  const back = later(t, 11);
  assert.throws(() => service.removeTabLine(bartender, tab.id, { lineId: line.id }), code('manager_required'));
  assert.equal(service.getTab(guest, tab.id).drinks, 1);
  assert.equal(service.removeTabLine(manager, tab.id, { lineId: line.id }).drinks, 0);
  back();
  // A fresh mistake is still the bartender's to fix.
  const [fresh] = service.addTabLine(bartender, tab.id, drink()).lines.filter((entry) => !entry.removed);
  assert.equal(service.removeTabLine(bartender, tab.id, { lineId: fresh.id }).drinks, 0);
});

test('game round: a tab’s tip goes to the bartender who poured most of it, not whoever closed it', async (t) => {
  const { service } = setup(t);
  const other = { venueId, id: 'bartender-b', role: 'bartender' };
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.addTabLine(bartender, tab.id, drink());
  service.addTabLine(other, tab.id, drink());
  service.requestTabClose(guest, tab.id, { tipBps: 2000 });
  const closed = await service.closeTab(other, tab.id, { version: service.getTab(other, tab.id).version });
  assert.equal(service.getOrder(manager, closed.order.id).ownerId, 'bartender-a');
});

test('a hold uses the amount the phone approved, even when the bar changes its settings', async t => {
  const { service } = setup(t);
  const request = open({ expectedHold: 6000 });
  service.updateConfig(manager, { tabHold: 9000 });
  await assert.rejects(service.openTab(guest, request), code('hold_changed'));
  assert.equal(service.simulator.effects(venueId).length, 0);
  const revised = { ...request, expectedHold: 9000 };
  const tab = await service.openTab(guest, revised);
  service.updateConfig(manager, { tabHold: 6000 });
  assert.equal((await service.openTab(guest, revised)).id, tab.id);
  await assert.rejects(service.openTab(guest, request), code('idempotency_conflict'));
  await assert.rejects(service.openTab(guest, { ...revised, saveCard: true }), code('idempotency_conflict'));
  assert.equal(service.simulator.effects(venueId).length, 1);
});

test('a delayed tip cannot approve drinks added after the guest reviewed the tab', async t => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  const first = service.addTabLine(bartender, tab.id, drink());
  const second = service.addTabLine(bartender, tab.id, drink());
  assert.throws(() => service.requestTabClose(guest, tab.id, { version: first.version, tipBps: 1500 }), code('stale_version'));
  assert.equal(service.getTab(guest, tab.id).tipChosen, false);
  assert.equal(service.requestTabClose(guest, tab.id, { version: second.version, tipBps: 1500 }).tipBps, 1500);
});

test('an empty tab reports the release of the active hold only after provider confirmation', async t => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  const raised = await service.raiseTabHold(guest, tab.id, { amount: 8000, idempotencyKey: randomUUID() });
  service.simulator.armFault('void', 'unavailable');
  const closed = await service.closeTab(bartender, tab.id, { version: raised.version, defaultTip: true });
  assert.equal(closed.releaseState, 'unknown');
  assert.equal(service.getTab(guest, tab.id).releaseState, 'unknown');
  assert.equal(service.moneyInFlight(venueId), true);
  await service.tick({ force: true });
  assert.equal(service.getTab(guest, tab.id).releaseState, 'succeeded');
  assert.equal(service.moneyInFlight(venueId), false);
});
