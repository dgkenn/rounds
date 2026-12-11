import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { RoundsService } from '../src/domain.mjs';

const venueId = 'oconnors';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const otherBartender = { ...bartender, id: 'bartender-b' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const input = (changes = {}) => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000,
  customerName: 'Jamie Test', idempotencyKey: randomUUID(), ...changes });
const code = (expected) => (error) => error.code === expected;

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-domain-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const instances = [];
  const open = (options = {}) => {
    const instance = new RoundsService({ ...paths, ...options });
    instances.push(instance);
    return instance;
  };
  t.after(() => {
    for (const instance of instances) instance.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return { service: open(), open, paths };
}

test('checkout uses immutable server pricing and deduplicates retries across connections', async (t) => {
  const { service, open } = setup(t);
  const peer = open();
  const request = input({ items: [{ itemId: 'm0', quantity: 2, unitPrice: 1 }] });
  const [first, second] = await Promise.all([service.checkout(customer, request), peer.checkout(customer, request)]);
  assert.equal(first.id, second.id);
  assert.equal(first.money.subtotal, 3200);
  assert.equal(first.money.total, 3200 + 200 + 640 + 99);
  assert.equal(first.money.customerFee, 99);
  assert.equal(first.money.merchantFee, 0);
  assert.equal(first.items.length, 2);
  assert.equal(first.items[0].unitPrice, 1600);
  assert.equal(first.payment.state, 'authorization_confirmed');
  await assert.rejects(async () => service.checkout(customer, { ...request, tipBps: 0 }), code('idempotency_conflict'));
  assert.equal(service.listOrders(customer).length, 1);
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'authorize').length, 1);
});

test('standard menu selection accepts the browser empty option and replays the original authorization', async (t) => {
  const { service } = setup(t);
  const request = input({ items: [{ itemId: 'm0', quantity: 1, modifier: '' }] });
  const order = await service.checkout(customer, request);
  assert.equal(order.items[0].modifier, null);
  assert.equal((await service.checkout(customer, { ...request, items: [{ itemId: 'm0', quantity: 1, modifier: null }] })).id, order.id);
  assert.equal(service.simulator.effects(venueId).length, 1);
  const required = service.catalog(venueId).find((item) => item.requiredModifier);
  await assert.rejects(async () => service.checkout(customer, input({ items: [{ itemId: required.id, quantity: 1, modifier: '' }] })), code('invalid_modifier'));
});

test('only eligible authorized staff can claim, and stale owners cannot serve', async (t) => {
  const { service, open } = setup(t);
  const peer = open();
  const order = await service.checkout(customer, input());
  await assert.rejects(async () => service.claim(bartender, order.id, { version: order.version, eligible: false }), code('eligibility_required'));
  await assert.rejects(async () => service.claim(bartender, order.id, { version: order.version, eligible: true, claimToken: 'incorrect' }), code('invalid_claim_token'));
  const contenders = await Promise.allSettled([
    Promise.resolve().then(() => service.claim(bartender, order.id, { version: order.version, eligible: true, claimToken: order.claimToken })),
    Promise.resolve().then(() => peer.claim(otherBartender, order.id, { version: order.version, eligible: true })),
    Promise.resolve().then(() => service.cancel(customer, order.id, { version: order.version })),
  ]);
  const [winner] = contenders.filter((outcome) => outcome.status === 'fulfilled');
  assert.equal(contenders.filter((outcome) => outcome.status === 'fulfilled').length, 1);
  const claimed = winner.value;
  assert.equal(claimed.ownerId, bartender.id);
  assert.equal(claimed.payment.state, 'capture_confirmed');
  assert.equal(claimed.claimToken, undefined);
  const prepared = await service.prepare(bartender, order.id, { version: claimed.version, itemId: claimed.items[0].id, prepared: true });
  const transferred = await service.transfer(bartender, order.id, { version: prepared.version, ownerId: otherBartender.id });
  await assert.rejects(async () => service.serve(bartender, order.id, { version: prepared.version, eligible: true }));
  await assert.rejects(async () => service.serve(bartender, order.id, { version: transferred.version, eligible: true }));
  await assert.rejects(async () => service.serve(otherBartender, order.id, { version: transferred.version, eligible: false }), code('eligibility_required'));
  const served = await service.serve(otherBartender, order.id, { version: transferred.version, eligible: true });
  assert.equal(served.fulfillment, 'served');
  await service.confirm(customer, order.id);
  const confirmed = await service.confirm(customer, order.id);
  assert.equal(confirmed.confirmed, true);
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
});

test('an unknown capture blocks production and survives a backend restart', async (t) => {
  const { service, open } = setup(t);
  const order = await service.checkout(customer, input());
  service.simulator.armFault('capture', 'lose_response');
  const uncertain = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(uncertain.payment.state, 'capture_outcome_unknown');
  assert.equal(uncertain.fulfillment, 'held');
  assert.equal(service.dashboard(manager).metrics.captured, 0);
  assert.equal(service.dashboard(manager).outbox.length, 0);
  await assert.rejects(async () => service.prepare(bartender, order.id, { version: uncertain.version, itemId: order.items[0].id, prepared: true }));
  await assert.rejects(async () => service.cancel(customer, order.id, { version: uncertain.version }));
  service.close();
  const restarted = open();
  await restarted.tick({ force: true });
  const verified = restarted.getOrder(customer, order.id);
  assert.equal(verified.payment.state, 'capture_confirmed');
  assert.equal(verified.fulfillment, 'preparing');
  assert.equal(restarted.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
  assert.equal(restarted.dashboard(manager).metrics.captured, order.money.total);
  assert.equal(restarted.dashboard(manager).metrics.ledgerBalance, 0);
});

test('lost authorization and void responses recover original provider operations', async (t) => {
  const { service, open } = setup(t);
  const request = input();
  service.simulator.armFault('authorize', 'lose_response');
  const pending = await service.checkout(customer, request);
  assert.equal(pending.payment.state, 'authorization_outcome_unknown');
  await assert.rejects(async () => service.claim(bartender, pending.id, { version: pending.version, eligible: true }));
  service.close();
  const restarted = open();
  const authorized = await restarted.checkout(customer, request);
  assert.equal(authorized.id, pending.id);
  assert.equal(authorized.payment.state, 'authorization_confirmed');
  restarted.simulator.armFault('void', 'lose_response');
  const voidPending = await restarted.cancel(customer, authorized.id, { version: authorized.version });
  assert.equal(voidPending.payment.state, 'void_outcome_unknown');
  await restarted.tick({ force: true });
  const cancelled = restarted.getOrder(customer, authorized.id);
  assert.equal(cancelled.fulfillment, 'cancelled');
  assert.equal(cancelled.payment.state, 'voided');
  assert.deepEqual(restarted.simulator.effects(venueId).map((effect) => effect.kind), ['authorize', 'void']);
});

test('decline and pause do not release unpaid drinks and controls are validated', async (t) => {
  const { service } = setup(t);
  await service.updateConfig(manager, { paused: true });
  await assert.rejects(async () => service.checkout(customer, input()), code('venue_paused'));
  await assert.rejects(async () => service.updateConfig(manager, { captureFailure: 'yes' }));
  // Rounds fees stay fixed; the venue tax rate is a validated manager setting (Toast close-out design).
  await assert.rejects(async () => service.updateConfig(manager, { merchantFee: 0 }), code('invalid_configuration'));
  await assert.rejects(async () => service.updateConfig(manager, { customerFee: 0 }), code('invalid_configuration'));
  await assert.rejects(async () => service.updateConfig(manager, { taxBps: -1 }), code('invalid_configuration'));
  await service.updateConfig(manager, { paused: false, captureFailure: true });
  const order = await service.checkout(customer, input());
  const failed = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(failed.payment.state, 'capture_failed');
  assert.equal(failed.fulfillment, 'held');
  assert.equal(service.dashboard(manager).metrics.captured, 0);
  await assert.rejects(async () => service.serve(bartender, order.id, { version: failed.version, eligible: true }));
  await assert.rejects(async () => service.confirm(customer, order.id));
  assert.equal(service.config(venueId).captureFailure, false);
  const next = await service.checkout(customer, input());
  assert.equal((await service.claim(bartender, next.id, { version: next.version, eligible: true })).payment.state, 'capture_confirmed');
});

test('venue/customer boundaries apply to all order and financial reads', async (t) => {
  const { service } = setup(t);
  const order = await service.checkout(customer, input());
  assert.ok(order.claimToken);
  const stranger = { ...customer, id: 'guest-b' };
  const foreign = { ...manager, venueId: 'elsewhere' };
  assert.deepEqual(service.listOrders(stranger), []);
  assert.deepEqual(service.listOrders(foreign), []);
  assert.throws(() => service.getOrder(stranger, order.id), (error) => error.status === 404);
  assert.throws(() => service.getOrder(foreign, order.id), (error) => error.status === 404);
  assert.equal(service.getOrder(manager, order.id).claimToken, undefined);
  assert.throws(() => service.dashboard(bartender), (error) => error.status === 403);
  await assert.rejects(async () => service.cancel(stranger, order.id, { version: order.version }), (error) => error.status === 404);
  await assert.rejects(async () => service.updateConfig(bartender, { paused: true }), (error) => error.status === 403);
});

test('POS retries after outage and after lost creation response without a duplicate sale', async (t) => {
  const { service, open } = setup(t);
  await service.updateConfig(manager, { posOffline: true });
  const order = await service.checkout(customer, input());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(captured.payment.state, 'capture_confirmed');
  await service.tick({ force: true });
  assert.equal(service.getOrder(manager, order.id).pos.state, 'blocked');
  assert.equal(service.dashboard(manager).metrics.pendingPos, 1);
  await service.updateConfig(manager, { posOffline: false });
  service.simulator.armFault('pos_sale', 'lose_response');
  await service.tick({ force: true });
  assert.equal(service.getOrder(manager, order.id).pos.state, 'blocked');
  service.close();
  const restarted = open();
  await restarted.tick({ force: true });
  assert.equal(restarted.getOrder(manager, order.id).pos.state, 'synced');
  assert.equal(restarted.simulator.effects(venueId).filter((effect) => effect.kind === 'pos_sale').length, 1);
  assert.equal(restarted.dashboard(manager).metrics.pendingPos, 0);
});

test('lost refund reserves money, freezes fulfillment, and posts once before ordered POS replay', async (t) => {
  const { service } = setup(t);
  await service.updateConfig(manager, { posOffline: true });
  const order = await service.checkout(customer, input());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  service.simulator.armFault('refund', 'lose_response');
  const request = { version: captured.version, amount: 500, idempotencyKey: randomUUID() };
  const pending = await service.refund(manager, order.id, request);
  assert.equal(pending.payment.state, 'refund_outcome_unknown');
  assert.equal(pending.fulfillment, 'held');
  await assert.rejects(async () => service.refund(manager, order.id, { ...request, version: pending.version, amount: order.money.total, idempotencyKey: randomUUID() }));
  await assert.rejects(async () => service.refund(manager, order.id, { ...request, amount: 501 }), code('idempotency_conflict'));
  const partial = await service.refund(manager, order.id, request);
  assert.equal(partial.payment.refunded, 500);
  assert.equal(partial.payment.state, 'partially_refunded');
  await assert.rejects(async () => service.prepare(bartender, order.id, { version: partial.version, itemId: order.items[0].id, prepared: true }));
  await service.updateConfig(manager, { posOffline: false });
  await service.tick({ force: true });
  const effects = service.simulator.effects(venueId);
  assert.equal(effects.filter((effect) => effect.kind === 'refund').length, 1);
  assert.deepEqual(effects.filter((effect) => effect.kind.startsWith('pos_')).map((effect) => effect.kind), ['pos_sale', 'pos_refund']);
  const dashboard = await service.reconcile(manager);
  assert.equal(dashboard.metrics.refunded, 500);
  assert.equal(dashboard.metrics.ledgerBalance, 0);
  assert.equal(dashboard.metrics.pendingPos, 0);
  assert.equal(dashboard.reconciliation.some((entry) => entry.severity === 'error'), false);
  assert.equal(service.getOrder(manager, order.id).settlement.state, 'unverified');
});

test('independent workers racing two claims and a cancellation produce one winner', async (t) => {
  const { service, paths } = setup(t);
  const order = await service.checkout(customer, input());
  const start = new SharedArrayBuffer(4);
  const contenders = [[bartender, 'claim'], [otherBartender, 'claim'], [customer, 'cancel']];
  const workerSource = `
    const { workerData, parentPort } = require('node:worker_threads');
    (async () => {
      const { RoundsService } = await import(workerData.moduleUrl);
      const service = new RoundsService(workerData.paths);
      try {
        parentPort.postMessage('ready');
        Atomics.wait(new Int32Array(workerData.start), 0, 0, 5000);
        const order = await service[workerData.action](workerData.actor, workerData.orderId,
          { version: workerData.version, eligible: true });
        parentPort.postMessage({ state: order.payment.state, ownerId: order.ownerId });
      } catch (error) {
        parentPort.postMessage({ error: error.code ?? error.message });
      } finally {
        service.close();
      }
    })();`;
  const results = [];
  const ready = contenders.map(([actor, action]) => {
    const worker = new Worker(workerSource, { eval: true, workerData: { start, paths, action, actor, orderId: order.id,
      version: order.version, moduleUrl: new URL('../src/domain.mjs', import.meta.url).href } });
    t.after(() => worker.terminate());
    const ready = new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    });
    results.push(new Promise((resolve, reject) => {
      worker.on('message', (message) => { if (message !== 'ready') resolve(message); });
      worker.once('error', reject);
    }));
    return ready;
  });
  assert.deepEqual(await Promise.all(ready), ['ready', 'ready', 'ready']);
  Atomics.store(new Int32Array(start), 0, 1);
  Atomics.notify(new Int32Array(start), 0);
  const outcomes = await Promise.all(results);
  assert.equal(outcomes.filter((outcome) => outcome.error === 'stale_version').length, 2);
  const winner = outcomes.find((outcome) => outcome.state);
  assert.deepEqual(service.simulator.effects(venueId).map((effect) => effect.kind),
    ['authorize', winner.state === 'capture_confirmed' ? 'capture' : 'void']);
  assert.equal(service.getOrder(customer, order.id).ownerId, winner.ownerId);
});

test('database commit failure after provider capture recovers payment and POS intent together', async (t) => {
  const { service, open, paths } = setup(t);
  const order = await service.checkout(customer, input());
  const control = new DatabaseSync(paths.dbPath);
  try {
    control.exec(`CREATE TRIGGER reject_posting BEFORE INSERT ON ledger BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`);
    await assert.rejects(async () => service.claim(bartender, order.id, { version: order.version, eligible: true }), /injected failure/);
    assert.equal(service.getOrder(customer, order.id).fulfillment, 'held');
    assert.equal(service.dashboard(manager).metrics.captured, 0);
    assert.equal(service.dashboard(manager).outbox.length, 0);
    assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
    control.exec('DROP TRIGGER reject_posting');
  } finally {
    control.close();
  }
  service.close();
  const restarted = open();
  await restarted.tick({ force: true });
  assert.equal(restarted.getOrder(customer, order.id).payment.state, 'capture_confirmed');
  assert.equal(restarted.dashboard(manager).metrics.captured, order.money.total);
  assert.equal(restarted.dashboard(manager).metrics.ledgerBalance, 0);
  assert.equal(restarted.dashboard(manager).outbox.length, 1);
  assert.equal(restarted.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
});

test('authorization expiration disables QR and claim before worker voids the hold', async (t) => {
  const { service } = setup(t);
  const order = await service.checkout(customer, input());
  t.mock.method(Date, 'now', () => order.expiresAt);
  assert.equal(service.getOrder(customer, order.id).claimToken, undefined);
  await assert.rejects(async () => service.claim(bartender, order.id, { version: order.version, eligible: true }), code('authorization_expired'));
  await service.tick({ force: true });
  const expired = service.getOrder(customer, order.id);
  assert.equal(expired.payment.state, 'authorization_expired');
  assert.equal(expired.fulfillment, 'cancelled');
  assert.deepEqual(service.simulator.effects(venueId).map((effect) => effect.kind), ['authorize', 'void']);
});

test('capture retry after expiration releases the independent authorization and keeps the order blocked', async (t) => {
  const { service, open } = setup(t);
  const order = await service.checkout(customer, input());
  service.simulator.armFault('capture', 'unavailable');
  const uncertain = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(uncertain.payment.state, 'capture_outcome_unknown');
  service.close();
  const restarted = open();
  t.mock.method(Date, 'now', () => order.expiresAt);
  const dashboard = await restarted.reconcile(manager);
  const expired = restarted.getOrder(customer, order.id);
  assert.equal(expired.payment.state, 'authorization_expired');
  assert.equal(expired.fulfillment, 'held');
  assert.equal(restarted.simulator.payments(venueId)[0].state, 'voided');
  assert.deepEqual(dashboard.reconciliation, []);
  assert.equal(dashboard.metrics.captured, 0);
  assert.equal(dashboard.outbox.length, 0);
});

test('reconciliation flags a wrong independent authorization or void state and preserves the evidence', async (t) => {
  const { service, paths } = setup(t);
  const order = await service.checkout(customer, input());
  function setProviderState(state) {
    const control = new DatabaseSync(paths.providerPath);
    try {
      control.prepare('UPDATE payments SET state = ? WHERE id = ?').run(state, service.getOrder(manager, order.id).payment.providerId);
    } finally {
      control.close();
    }
  }
  setProviderState('voided');
  const authorized = await service.reconcile(manager);
  assert.ok(authorized.reconciliation.some((finding) => finding.code === 'authorization_state_mismatch' && finding.orderId === order.id));
  assert.equal(service.simulator.payments(venueId)[0].state, 'voided');
  setProviderState('authorized');
  const cancelled = await service.cancel(customer, order.id, { version: order.version });
  assert.equal(cancelled.payment.state, 'voided');
  setProviderState('authorized');
  const voided = await service.reconcile(manager);
  assert.ok(voided.reconciliation.some((finding) => finding.code === 'authorization_state_mismatch' && finding.orderId === order.id));
  assert.equal(service.simulator.payments(venueId)[0].state, 'authorized');
});

test('reconciliation surfaces a cent-level simulator mismatch without changing the ledger', async (t) => {
  const { service, paths } = setup(t);
  const order = await service.checkout(customer, input());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  const control = new DatabaseSync(paths.providerPath);
  try {
    control.prepare('UPDATE payments SET amount = amount + 1 WHERE id = ?').run(captured.payment.providerId);
  } finally {
    control.close();
  }
  const dashboard = await service.reconcile(manager);
  assert.ok(dashboard.reconciliation.some((entry) => entry.code === 'payment_record_mismatch' && entry.severity === 'error'));
  assert.equal(dashboard.metrics.captured, order.money.total);
  assert.equal(dashboard.metrics.ledgerBalance, 0);
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
});

test('managers mark drinks unavailable; new checkouts reject them while original authorizations replay', async (t) => {
  const { service, open } = setup(t);
  const original = input();
  const order = await service.checkout(customer, original);
  assert.throws(() => service.setItemAvailability(bartender, { itemId: 'm0', available: false }), code('forbidden'));
  assert.throws(() => service.setItemAvailability(manager, { itemId: 'nope', available: false }), code('item_not_found'));
  assert.throws(() => service.setItemAvailability(manager, { itemId: 'm0', available: 'no' }), code('invalid_availability'));
  service.setItemAvailability(manager, { itemId: 'm0', available: false });
  // A second connection reads the same persisted availability.
  assert.equal(open().catalog(venueId).find((item) => item.id === 'm0').available, false);
  assert.equal(service.catalog(venueId).find((item) => item.id === 'm1').available, true);
  await assert.rejects(async () => service.checkout(customer, input()), code('item_unavailable'));
  assert.equal((await service.checkout(customer, original)).id, order.id);
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'authorize').length, 1);
  service.setItemAvailability(manager, { itemId: 'm0', available: true });
  assert.equal((await service.checkout(customer, input())).payment.state, 'authorization_confirmed');
  const events = service.dashboard(manager).events.filter((event) => event.type === 'item_availability_updated');
  assert.deepEqual(events.map((event) => event.detail.available), [true, false]);
});

test('a service issue holds a captured round until the owner resumes it or a manager refunds it', async (t) => {
  const { service } = setup(t);
  const order = await service.checkout(customer, input({ items: [{ itemId: 'm0', quantity: 2 }] }));
  let current = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  assert.equal(current.issue, null);
  assert.throws(() => service.reportIssue(otherBartender, order.id, { version: current.version, reason: 'customer_absent' }), code('ownership_required'));
  assert.throws(() => service.reportIssue(customer, order.id, { version: current.version, reason: 'customer_absent' }), code('forbidden'));
  assert.throws(() => service.reportIssue(bartender, order.id, { version: current.version, reason: 'other' }), code('invalid_issue'));
  assert.throws(() => service.reportIssue(bartender, order.id, { version: current.version - 1, reason: 'customer_absent' }), code('stale_version'));

  current = service.reportIssue(bartender, order.id, { version: current.version, reason: 'customer_absent' });
  assert.equal(current.fulfillment, 'held');
  assert.equal(current.payment.state, 'capture_confirmed');
  assert.equal(current.issue.reason, 'customer_absent');
  assert.equal(current.issue.reportedBy, 'bartender-a');
  assert.equal(service.getOrder(customer, order.id).issue.reason, 'customer_absent');
  assert.throws(() => service.prepare(bartender, order.id, { version: current.version, itemId: current.items[0].id, prepared: true }), code('production_blocked'));
  assert.throws(() => service.serve(bartender, order.id, { version: current.version, eligible: true }), code('production_blocked'));
  assert.throws(() => service.resumeService(otherBartender, order.id, { version: current.version }), code('ownership_required'));
  assert.throws(() => service.resumeService(customer, order.id, { version: current.version }), code('forbidden'));

  current = service.resumeService(bartender, order.id, { version: current.version });
  assert.equal(current.fulfillment, 'preparing');
  assert.equal(current.issue, null);
  assert.throws(() => service.resumeService(bartender, order.id, { version: current.version }), code('resume_blocked'));
  for (const line of current.items) current = service.prepare(bartender, order.id, { version: current.version, itemId: line.id, prepared: true });
  assert.equal(current.fulfillment, 'ready');

  // A transfer keeps the issue and payment evidence; a manager can resume to the prepared state.
  current = service.reportIssue(bartender, order.id, { version: current.version, reason: 'item_unavailable' });
  current = service.transfer(manager, order.id, { version: current.version, ownerId: 'bartender-b' });
  assert.equal(current.issue.reason, 'item_unavailable');
  current = service.resumeService(manager, order.id, { version: current.version });
  assert.equal(current.fulfillment, 'ready');
  assert.equal(current.ownerId, 'bartender-b');

  current = service.reportIssue(otherBartender, order.id, { version: current.version, reason: 'unable_to_serve' });
  current = await service.refund(manager, order.id, { version: current.version, amount: current.money.total, idempotencyKey: randomUUID() });
  assert.equal(current.payment.state, 'fully_refunded');
  assert.equal(current.fulfillment, 'held');
  assert.equal(current.issue.reason, 'unable_to_serve');
  assert.throws(() => service.resumeService(manager, order.id, { version: current.version }), code('resume_blocked'));

  const effects = service.simulator.effects(venueId);
  assert.equal(effects.filter((effect) => effect.kind === 'capture').length, 1);
  assert.equal(effects.filter((effect) => effect.kind === 'refund').length, 1);
  const dashboard = await service.reconcile(manager);
  assert.equal(dashboard.metrics.ledgerBalance, 0);
  assert.equal(dashboard.reconciliation.some((entry) => entry.severity === 'error'), false);
  assert.deepEqual(dashboard.events.filter((event) => event.orderId === order.id && /issue|resumed/.test(event.type)).map((event) => event.type).reverse(),
    ['service_issue_reported', 'service_resumed', 'service_issue_reported', 'service_resumed', 'service_issue_reported']);
});

test('rounds held for a service issue do not consume the bartender preparation capacity', async (t) => {
  const { service } = setup(t);
  const espresso = service.catalog(venueId).find((item) => item.id === 'm0').prepSeconds;
  service.updateConfig(manager, { capacitySeconds: espresso });
  const first = await service.checkout(customer, input());
  const second = await service.checkout(customer, input());
  let held = await service.claim(bartender, first.id, { version: first.version, eligible: true });
  await assert.rejects(async () => service.claim(bartender, second.id, { version: second.version, eligible: true }), code('queue_capacity'));
  held = service.reportIssue(bartender, first.id, { version: held.version, reason: 'customer_absent' });
  assert.equal((await service.claim(bartender, second.id, { version: second.version, eligible: true })).payment.state, 'capture_confirmed');
  const closed = await service.refund(manager, first.id, { version: held.version, amount: held.money.total, idempotencyKey: randomUUID() });
  assert.ok(closed.closedAt > 0);
  assert.equal(service.getOrder(customer, second.id).closedAt, null);
});

test('checkout keeps the guest first and last name apart so staff can confirm the last name', async (t) => {
  const { service } = setup(t);
  const { customerName: _unused, ...base } = input();
  const order = await service.checkout(customer, { ...base, firstName: ' Ada ', lastName: ' Okafor ' });
  assert.equal(order.firstName, 'Ada');
  assert.equal(order.lastName, 'Okafor');
  assert.equal(order.customerName, 'Ada Okafor');
  const staffView = service.listOrders(bartender).find((row) => row.id === order.id);
  assert.equal(staffView.lastName, 'Okafor');
  const legacy = await service.checkout(customer, input({ customerName: 'Jamie Test' }));
  assert.equal(legacy.firstName, '');
  assert.equal(legacy.lastName, '');
  assert.equal(legacy.customerName, 'Jamie Test');
  await assert.rejects(async () => service.checkout(customer, { ...base, idempotencyKey: randomUUID(), lastName: 'x'.repeat(41) }), code('invalid_customer_name'));
  await assert.rejects(async () => service.checkout(customer, { ...base, idempotencyKey: randomUUID(), firstName: 'A\u0007' }), code('invalid_customer_name'));
  await assert.rejects(async () => service.checkout(customer, input({ lastName: 'Okafor' })), code('invalid_customer_name'));
});

test('names that draw nothing, use private-use glyphs or carry broken surrogates are refused; real names with marks and emoji are kept', async (t) => {
  const { service } = setup(t);
  for (const customerName of ['\u3164', '\u2800\u2800', '\u115F', '\u034F', '\uFE0F', '\uE000', 'Ana \uD800', '\u0301\u0301']) {
    await assert.rejects(async () => service.checkout(customer, input({ customerName })), code('invalid_customer_name'), JSON.stringify(customerName));
  }
  await assert.rejects(async () => service.checkout(customer, input({ customerName: undefined, firstName: '\u3164', lastName: 'Ng' })), code('invalid_customer_name'));
  for (const customerName of ['Jose\u0301 Ng', 'Ana \u2764\uFE0F', 'Zoë Brontë']) {
    assert.equal((await service.checkout(customer, input({ customerName }))).customerName, customerName);
  }
});

test('Rounds Black recognition follows a qualifying voluntary tip, and only while Black is switched on', async (t) => {
  const { service, open } = setup(t);
  const black = open({ black: { minTipBps: 2000 } });
  assert.deepEqual(black.config(venueId).black, { minTipBps: 2000 });
  assert.equal(service.config(venueId).black, null);
  const generous = await black.checkout(customer, input({ tipBps: 2000 }));
  const standard = await black.checkout(customer, input({ tipBps: 1800 }));
  assert.equal(generous.recognition, 'black');
  assert.equal(standard.recognition, 'standard');
  // Switching Black off removes recognition from existing orders too: the spec's kill switch.
  assert.equal(service.getOrder(customer, generous.id).recognition, undefined);
  // Recognition is display only: the bartender's queue is the same list in the same order either way.
  assert.deepEqual(black.listOrders(bartender).map((order) => order.id), service.listOrders(bartender).map((order) => order.id));
});

test('a big tip is flagged to guest and bartender at the threshold, only while the feature is on, and never changes money', async (t) => {
  const { service, open } = setup(t);
  const bigTip = open({ bigTip: { minTipBps: 2500 } });
  assert.deepEqual(bigTip.config(venueId).bigTip, { minTipBps: 2500 });
  assert.equal(service.config(venueId).bigTip, null);
  const big = await bigTip.checkout(customer, input({ tipBps: 2500 }));
  const under = await bigTip.checkout(customer, input({ tipBps: 2499 }));
  assert.equal(big.bigTip, true);
  assert.equal(under.bigTip, false);
  // The bartender sees the same flag: that is the signal to serve the guest sooner.
  assert.equal(bigTip.getOrder(bartender, big.id).bigTip, true);
  assert.equal(bigTip.getOrder(bartender, under.id).bigTip, false);
  // Switched off, existing orders lose the flag at once.
  assert.equal(service.getOrder(customer, big.id).bigTip, undefined);
  // The flag is display only: the tip charged is the guest's own choice, the same with the feature on or off.
  assert.deepEqual(service.getOrder(customer, big.id).money, big.money);
  assert.throws(() => open({ bigTip: { minTipBps: 10001 } }), /minimum tip/);
});

test('one guest can hold at most three unclaimed rounds, so nobody can use up every pickup word', async (t) => {
  const { service } = setup(t);
  const placed = [];
  for (let i = 0; i < 3; i += 1) placed.push(await service.checkout(customer, input()));
  await assert.rejects(service.checkout(customer, input()), code('too_many_waiting_orders'));
  // Other guests are unaffected, and a claim frees the slot.
  await service.checkout({ ...customer, id: 'guest-b' }, input());
  await service.claim(bartender, placed[0].id, { version: placed[0].version, eligible: true });
  await service.checkout(customer, input());
});

test('a 40-character first and last name, as the form allows, is accepted', async (t) => {
  const { service } = setup(t);
  const order = await service.checkout(customer, input({ customerName: undefined, firstName: 'W'.repeat(40), lastName: 'X'.repeat(40) }));
  assert.equal(order.customerName.length, 81);
  await assert.rejects(service.checkout(customer, input({ customerName: undefined, firstName: 'W'.repeat(41), lastName: 'X' })), code('invalid_customer_name'));
  await assert.rejects(service.checkout(customer, input({ customerName: 'Y'.repeat(81) })), code('invalid_customer_name'));
});

test('an idle bartender can claim a round bigger than the preparation limit, and resume respects the limit', async (t) => {
  const { service } = setup(t);
  service.updateConfig(manager, { capacitySeconds: 60 });
  const big = await service.checkout(customer, input({ items: [{ itemId: 'm0', quantity: 6 }] }));
  const claimed = await service.claim(bartender, big.id, { version: big.version, eligible: true });
  assert.equal(claimed.ownerId, 'bartender-a');
  // Busy now: a second round does not fit.
  const next = await service.checkout({ ...customer, id: 'guest-b' }, input());
  await assert.rejects(service.claim(bartender, next.id, { version: next.version, eligible: true }), code('queue_capacity'));
  // Holding the big round frees the bartender; taking another, then resuming the big one, must not exceed the limit.
  const held = service.reportIssue(bartender, big.id, { version: claimed.version, reason: 'customer_absent' });
  const fresh = service.getOrder(bartender, next.id);
  await service.claim(bartender, next.id, { version: fresh.version, eligible: true });
  assert.throws(() => service.resumeService(bartender, big.id, { version: held.version }), code('queue_capacity'));
});

test('a price change between review and authorization refuses the order instead of charging a surprise total', async (t) => {
  const { service } = setup(t);
  const reviewed = (await service.checkout({ ...customer, id: 'guest-probe' }, input())).money.total;
  service.updateConfig(manager, { taxBps: 1000 });
  await assert.rejects(service.checkout(customer, input({ expectedTotal: reviewed })), code('price_changed'));
  assert.equal(service.listOrders(customer).length, 0);
  const current = (await service.checkout({ ...customer, id: 'guest-probe-2' }, input())).money.total;
  assert.notEqual(current, reviewed);
  const now = await service.checkout(customer, input({ expectedTotal: current }));
  assert.equal(now.money.taxBps, 1000);
  await assert.rejects(service.checkout(customer, input({ expectedTotal: -1 })), code('invalid_request'));
  // Queue capacity matches the manager screen: 30 to 3600 seconds.
  assert.throws(() => service.updateConfig(manager, { capacitySeconds: 0 }), code('invalid_configuration'));
  assert.equal(service.updateConfig(manager, { capacitySeconds: 3600 }).capacitySeconds, 3600);
});

test('names may use the joiners and direction marks real names and emoji need, but not hidden overrides', async (t) => {
  const { service } = setup(t);
  const named = (firstName, lastName, id) => service.checkout({ ...customer, id }, input({ customerName: undefined, firstName, lastName }));
  for (const [first, last, id] of [['Mehr‌naz', 'Kh', 'g1'], ['\u{1F468}‍\u{1F469}‍\u{1F467}', 'Family', 'g2'], ['שרה‏', 'Levi', 'g3']]) {
    assert.ok((await named(first, last, id)).id);
  }
  for (const [first, id] of [['Eve‮gnirts', 'g4'], ['Zero​width', 'g5'], ['Line Sep', 'g6']]) {
    await assert.rejects(named(first, 'X', id), code('invalid_customer_name'));
  }
});

test('a fully prepared held round can always be resumed, and a manager can resume past the limit', async (t) => {
  const { service } = setup(t);
  service.updateConfig(manager, { capacitySeconds: 30 });
  let first = await service.checkout(customer, input({ items: [{ itemId: 'm0', quantity: 2 }] }));
  first = await service.claim(bartender, first.id, { version: first.version, eligible: true });
  for (const line of first.items) first = service.prepare(bartender, first.id, { version: first.version, itemId: line.id, prepared: true });
  first = service.reportIssue(bartender, first.id, { version: first.version, reason: 'customer_absent' });
  let second = await service.checkout({ ...customer, id: 'guest-b' }, input({ items: [{ itemId: 'm0', quantity: 2 }] }));
  second = await service.claim(bartender, second.id, { version: second.version, eligible: true });
  // The made drinks add no work: the owner can resume them even while busy.
  assert.equal(service.resumeService(bartender, first.id, { version: first.version }).fulfillment, 'ready');
  // Unmade held work over the limit: the owner is refused, a manager may override.
  second = service.reportIssue(bartender, second.id, { version: second.version, reason: 'customer_absent' });
  let third = await service.checkout({ ...customer, id: 'guest-c' }, input({ items: [{ itemId: 'm0', quantity: 2 }] }));
  third = await service.claim(bartender, third.id, { version: third.version, eligible: true });
  assert.throws(() => service.resumeService(bartender, second.id, { version: second.version }), code('queue_capacity'));
  assert.equal(service.resumeService(manager, second.id, { version: second.version }).fulfillment, 'preparing');
});

test('a declined void closes the round and frees its pickup word, but stays flagged for review', async (t) => {
  const { service, paths } = setup(t);
  const orders = [];
  for (let i = 0; i < 3; i += 1) orders.push(await service.checkout(customer, input()));
  // The provider no longer holds the authorization (released on its side), so the void is declined.
  const control = new DatabaseSync(paths.providerPath);
  control.prepare(`UPDATE payments SET state = 'voided' WHERE id = ?`).run(service.getOrder(manager, orders[0].id).payment.providerId);
  control.close();
  const cancelled = await service.cancel(customer, orders[0].id, { version: orders[0].version });
  assert.equal(cancelled.payment.state, 'void_failed');
  assert.equal(cancelled.fulfillment, 'cancelled');
  assert.ok(cancelled.closedAt);
  // The guest's slot and the word are free again.
  const next = await service.checkout(customer, input());
  assert.equal(next.word, cancelled.word);
  const dashboard = service.dashboard(manager);
  assert.equal(dashboard.metrics.uncertainPayments, 1);
  assert.ok(dashboard.reconciliation.some((finding) => finding.code === 'void_failed' && finding.orderId === orders[0].id));
});

test('an unexpected payment adapter error leaves the operation unknown and does not stop the worker', async (t) => {
  const { open } = setup(t);
  let broken = true;
  const service = open({ payments: (simulator) => ({
    kind: 'simulator', label: 'test',
    async execute(key, kind, params) {
      if (broken && kind === 'capture') throw new TypeError('adapter bug');
      return simulator.execute(key, kind, params);
    },
    async lookup(key) { return simulator.lookup(key); },
  }) });
  const first = await service.checkout(customer, input());
  const claimed = await service.claim(bartender, first.id, { version: first.version, eligible: true });
  assert.equal(claimed.payment.state, 'capture_outcome_unknown');
  // Another order's work still runs on the same tick.
  const second = await service.checkout(customer, input());
  await service.cancel(customer, second.id, { version: second.version });
  await service.tick({ force: true });
  assert.equal(service.getOrder(manager, second.id).payment.state, 'voided');
  assert.equal(service.getOrder(manager, first.id).payment.state, 'capture_outcome_unknown');
  broken = false;
  await service.tick({ force: true });
  assert.equal(service.getOrder(manager, first.id).payment.state, 'capture_confirmed');
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 1);
});

test('a declined refund is reported to the manager on the first call and on every replay of its key', async (t) => {
  const { service, paths } = setup(t);
  const order = await service.checkout(customer, input());
  const captured = await service.claim(bartender, order.id, { version: order.version, eligible: true });
  const control = new DatabaseSync(paths.providerPath);
  control.prepare('UPDATE payments SET refunded = amount WHERE id = ?').run(service.getOrder(manager, order.id).payment.providerId);
  control.close();
  const request = { version: captured.version, amount: 500, idempotencyKey: randomUUID() };
  await assert.rejects(async () => service.refund(manager, order.id, request), code('refund_declined'));
  await assert.rejects(async () => service.refund(manager, order.id, request), code('refund_declined'));
  const after = service.getOrder(manager, order.id);
  assert.equal(after.payment.state, 'capture_confirmed');
  assert.equal(after.payment.refunded, 0);
  assert.equal(service.dashboard(manager).metrics.refunded, 0);
});

// Found by mutation testing (npm run mutation): an unknown drink, a made-up option and a round of exactly the limit were untested.
test('an unknown drink or option is refused, and a round of exactly the limit is accepted', async (t) => {
  const { service, paths } = setup(t);
  await assert.rejects(async () => service.checkout(customer, input({ items: [{ itemId: 'no-such-drink', quantity: 1 }] })), code('item_unavailable'));
  await assert.rejects(async () => service.checkout(customer, input({ items: [{ itemId: 'm0', quantity: 1, modifier: 'Not on the menu' }] })), code('invalid_modifier'));
  assert.equal(service.simulator.effects(venueId).length, 0);
  const control = new DatabaseSync(paths.dbPath);
  control.prepare(`UPDATE catalog_items SET price = 25000 WHERE venue_id = ? AND item_id = 'm0'`).run(venueId);
  control.close();
  const limit = await service.checkout(customer, input({ items: [{ itemId: 'm0', quantity: 20 }] }));
  assert.equal(limit.money.subtotal, 500_000);
});

test('free-only and oversized rounds are refused before anything is authorized; guests see only the issue reason', async (t) => {
  const { service, paths } = setup(t);
  const control = new DatabaseSync(paths.dbPath);
  control.prepare(`UPDATE catalog_items SET price = 0 WHERE venue_id = ? AND item_id = 'm0'`).run(venueId);
  await assert.rejects(async () => service.checkout(customer, input()), code('nothing_to_charge'));
  control.prepare(`UPDATE catalog_items SET price = 30000 WHERE venue_id = ? AND item_id = 'm0'`).run(venueId);
  await assert.rejects(async () => service.checkout(customer, input({ items: [{ itemId: 'm0', quantity: 20 }] })), code('order_too_large'));
  control.close();
  assert.equal(service.listOrders(manager).length, 0);
  assert.equal(service.simulator.effects(venueId).length, 0);
  const big = await service.checkout(customer, input({ items: [{ itemId: 'm0', quantity: 16 }] }));
  assert.equal(big.money.subtotal, 480000);
  const claimed = await service.claim(bartender, big.id, { version: big.version, eligible: true });
  service.reportIssue(bartender, big.id, { version: claimed.version, reason: 'customer_absent' });
  assert.deepEqual(service.getOrder(customer, big.id).issue, { reason: 'customer_absent' });
  assert.equal(service.getOrder(manager, big.id).issue.reportedBy, 'bartender-a');
});

test('money records are append-only and an order snapshot must add up', async (t) => {
  const { service, paths } = setup(t);
  const order = await service.checkout(customer, input());
  const control = new DatabaseSync(paths.dbPath);
  t.after(() => control.close());
  for (const sql of ['DELETE FROM order_lines', 'DELETE FROM payment_operations', 'DELETE FROM orders']) {
    assert.throws(() => control.exec(sql), /never deleted/, sql);
  }
  assert.throws(() => control.prepare(`INSERT INTO order_lines(id, order_id, position, item_id, name, unit_price, prep_seconds)
    VALUES ('x', ?, 9, 'm0', 'Extra', 1, 1)`).run(order.id), /sealed/);
  const row = control.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  const money = JSON.parse(row.money);
  assert.throws(() => control.prepare(`INSERT INTO orders(id, venue_id, customer_id, customer_name, checkout_key, checkout_request, money, currency,
    payment_state, fulfillment, word, claim_token, created_at, updated_at, expires_at) VALUES ('forged', ?, 'g', 'G', 'k', '{}', ?, 'USD',
    'authorization_requested', 'held', 'FORGED', 't', 1, 1, 2)`).run(venueId, JSON.stringify({ ...money, total: money.total + 1 })), /does not add up/);
});
