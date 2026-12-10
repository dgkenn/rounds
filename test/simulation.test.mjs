import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RoundsService } from '../src/domain.mjs';

test('seeded service sequences preserve payment, ledger, refund and POS invariants', async (t) => {
  // One seeded guest places 160 rounds to exercise the money invariants; the hourly card-testing limit is tested in rate-limits.
  const service = new RoundsService({ dbPath: ':memory:', providerPath: ':memory:', holdLimits: { perHour: 1000, declinesPerHour: 1000 } });
  t.after(() => service.close());
  let seed = 0xa8dc7193;
  const next = (max) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  const venueId = 'small-victories';
  const guest = { venueId, id: 'seed-guest', role: 'customer' };
  const manager = { venueId, id: 'seed-manager', role: 'manager' };
  const staff = ['bartender-a', 'bartender-b'].map((id) => ({ venueId, id, role: 'bartender' }));
  let capturedCents = 0;
  let refundedCents = 0;
  let capturedOrders = 0;
  let refunds = 0;

  for (let i = 0; i < 160; i++) {
    await service.updateConfig(manager, { posOffline: next(4) === 0 });
    const request = { customerName: 'Seeded Guest', items: [{ itemId: 'co', quantity: 1 + next(3) }],
      tipBps: next(3200), idempotencyKey: `seed-checkout-${i}` };
    if (next(6) === 0) service.simulator.armFault('authorize', 'lose_response');
    const first = await service.checkout(guest, request);
    let order = await service.checkout(guest, request);
    assert.equal(order.id, first.id);
    assert.equal(order.payment.state, 'authorization_confirmed');
    if (next(7) === 1) {
      const cancelled = await service.cancel(guest, order.id, { version: order.version });
      assert.equal(cancelled.payment.state, 'voided');
      continue;
    }
    const assigned = next(2);
    if (next(5) === 1) service.simulator.armFault('capture', 'lose_response');
    order = await service.claim(staff[assigned], order.id, { version: order.version, eligible: true });
    if (order.payment.state === 'capture_outcome_unknown') {
      assert.equal(order.fulfillment, 'held');
      await assert.rejects(async () => service.serve(staff[assigned], order.id, { version: order.version, eligible: true }));
      await service.tick({ force: true });
      order = service.getOrder(guest, order.id);
    }
    assert.equal(order.payment.state, 'capture_confirmed');
    capturedCents += order.money.total;
    capturedOrders++;
    for (const item of order.items) {
      order = await service.prepare(staff[assigned], order.id, { version: order.version, itemId: item.id, prepared: true });
    }
    order = await service.transfer(staff[assigned], order.id, { version: order.version, ownerId: staff[1 - assigned].id });
    order = await service.serve(staff[1 - assigned], order.id, { version: order.version, eligible: true });
    await service.confirm(guest, order.id);
    order = service.getOrder(guest, order.id);
    if (next(3) === 1) {
      if (next(6) === 1) service.simulator.armFault('refund', 'lose_response');
      const refund = { version: order.version, amount: next(order.money.total) + 1, idempotencyKey: `seed-refund-${i}` };
      await service.refund(manager, order.id, refund);
      order = await service.refund(manager, order.id, refund);
      assert.equal(order.payment.refunded, refund.amount);
      refundedCents += refund.amount;
      refunds++;
    }
  }

  await service.updateConfig(manager, { posOffline: false });
  const dashboard = await service.reconcile(manager);
  assert.equal(dashboard.metrics.orders, 160);
  assert.equal(dashboard.metrics.captured, capturedCents);
  assert.equal(dashboard.metrics.refunded, refundedCents);
  assert.equal(dashboard.metrics.ledgerBalance, 0);
  assert.equal(dashboard.metrics.pendingPos, 0);
  assert.equal(dashboard.metrics.uncertainPayments, 0);
  assert.equal(dashboard.reconciliation.some((entry) => entry.severity === 'error'), false);
  const effects = service.simulator.effects(venueId);
  assert.equal(effects.filter((effect) => effect.kind === 'capture').length, capturedOrders);
  assert.equal(effects.filter((effect) => effect.kind === 'refund').length, refunds);
  assert.equal(effects.filter((effect) => effect.kind === 'pos_sale').length, capturedOrders);
  assert.equal(effects.filter((effect) => effect.kind === 'pos_refund').length, refunds);
  assert.equal(new Set(effects.map((effect) => effect.key)).size, effects.length);
});
