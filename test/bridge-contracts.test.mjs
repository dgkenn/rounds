import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { capabilityLevels, capabilityNames, capabilityMatrix, defineAdapter, providerCapabilities, requireCapability } from '../src/bridge/capabilities.mjs';
import { BridgeError, contractOperations, createSimulatorPaymentAdapter } from '../src/bridge/contracts.mjs';
import { ProviderSimulator } from '../src/simulator.mjs';

const allUnsupported = () => Object.fromEntries(capabilityNames.map((name) => [name, 'unsupported']));

test('defineAdapter rejects incomplete or unknown capability declarations', () => {
  assert.throws(() => defineAdapter('x', {}, {}), /capabilit/i);
  assert.throws(() => defineAdapter('x', { ...allUnsupported(), order_create: 'magic' }, {}), /level/i);
  assert.throws(() => defineAdapter('x', { ...allUnsupported(), teleport: 'scaffold' }, {}), /capabilit/i);
  const adapter = defineAdapter('x', allUnsupported(), { ping: async () => 'pong' });
  assert.equal(adapter.provider, 'x');
  assert.ok(Object.isFrozen(adapter));
  assert.deepEqual(capabilityLevels, ['unsupported', 'scaffold', 'mock_verified', 'sandbox_verified', 'device_verified', 'pilot_verified']);
});

test('registry declares Toast read-only', () => {
  assert.equal(providerCapabilities.toast.menu_import, 'mock_verified');
  assert.equal(providerCapabilities.toast.order_read, 'mock_verified');
  assert.equal(providerCapabilities.toast.order_create, 'unsupported');
  for (const name of capabilityNames) assert.equal(providerCapabilities.checkmate[name], 'unsupported');
  const toastAdapter = defineAdapter('toast', providerCapabilities.toast, {});
  assert.throws(() => requireCapability(toastAdapter, 'order_create'), (error) => error instanceof BridgeError && error.code === 'unsupported_capability');
  assert.doesNotThrow(() => requireCapability(toastAdapter, 'menu_import'));
  assert.throws(() => requireCapability(toastAdapter, 'menu_import', 'sandbox_verified'), (error) => error.code === 'unsupported_capability');
  const matrix = capabilityMatrix();
  assert.equal(matrix.length, Object.keys(providerCapabilities).length * capabilityNames.length);
  assert.ok(matrix.some((row) => row.provider === 'toast' && row.capability === 'order_read' && row.level === 'mock_verified'));
  assert.deepEqual(contractOperations.PosReader, ['listChecks']);
});

test('simulator payment adapter delegates', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-bridge-'));
  const simulator = new ProviderSimulator(join(folder, 'provider.sqlite'));
  t.after(() => { simulator.close(); rmSync(folder, { recursive: true, force: true }); });
  const adapter = createSimulatorPaymentAdapter(simulator);
  assert.equal(adapter.provider, 'simulator');
  const key = randomUUID();
  const params = { venueId: 'small-victories', orderId: randomUUID(), currency: 'USD', amount: 1000, expiresAt: Date.now() + 60_000 };
  const result = adapter.authorize(key, params);
  assert.equal(result.state, 'confirmed');
  assert.deepEqual(adapter.lookup(key), simulator.lookup(key));
});
