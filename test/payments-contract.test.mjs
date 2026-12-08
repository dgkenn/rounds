import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { RoundsService } from '../src/domain.mjs';
import { SimulatorPayments } from '../src/payments/simulator-provider.mjs';

const venueId = 'small-victories';
const customer = { venueId, id: 'guest-a', role: 'customer' };
const input = (changes = {}) => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000,
  firstName: 'Jamie', lastName: 'Test', idempotencyKey: randomUUID(), ...changes });

function folder(t) {
  const path = mkdtempSync(join(tmpdir(), 'rounds-pay-'));
  const instances = [];
  t.after(() => { for (const instance of instances) instance.close(); rmSync(path, { recursive: true, force: true }); });
  const open = (options = {}) => {
    const instance = new RoundsService({ dbPath: join(path, 'app.sqlite'), providerPath: join(path, 'provider.sqlite'), ...options });
    instances.push(instance);
    return instance;
  };
  return { path, open };
}

// Counts provider commands and holds each one open briefly, so overlapping attempts really overlap.
function counting(calls) {
  return (simulator) => {
    const inner = new SimulatorPayments(simulator);
    return { kind: inner.kind, label: inner.label,
      async execute(...args) { calls.push(args[1]); await delay(25); return inner.execute(...args); },
      lookup: (...args) => inner.lookup(...args) };
  };
}

test('two overlapping attempts on one key in one process make one provider call', async (t) => {
  const calls = [];
  const service = folder(t).open({ payments: counting(calls) });
  const request = input();
  const [first, second] = await Promise.all([service.checkout(customer, request), service.checkout(customer, request)]);
  assert.equal(first.id, second.id);
  assert.deepEqual(calls, ['authorize']);
  assert.equal(first.payment.state, 'authorization_confirmed');
  assert.equal(second.payment.state, 'authorization_confirmed');
});

test('two overlapping attempts on one key from two processes make one provider call', async (t) => {
  const calls = [];
  const { open } = folder(t);
  const one = open({ payments: counting(calls) });
  const two = open({ payments: counting(calls) });
  const request = input();
  const [first, second] = await Promise.all([one.checkout(customer, request), two.checkout(customer, request)]);
  assert.equal(first.id, second.id);
  assert.deepEqual(calls, ['authorize']);
  // The process that lost the lease answers with the honest in-progress state, then the worker settles it.
  await two.tick({ force: true });
  assert.equal(two.getOrder(customer, first.id).payment.state, 'authorization_confirmed');
  assert.deepEqual(calls, ['authorize']);
});
