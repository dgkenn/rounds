import { defineAdapter, providerCapabilities } from './capabilities.mjs';
export { BridgeError } from './errors.mjs';

// The four Bridge contracts. Each adapter is a frozen object of operations plus a capability declaration.
// PosRecorder is intentionally unimplemented in this build: Toast order writes need approval we do not have.
export const contractOperations = Object.freeze({
  CatalogSource: Object.freeze(['fetchMenu']),
  PosReader: Object.freeze(['listChecks']),
  PosRecorder: Object.freeze(['recordOrder', 'updateOrder']),
  PaymentAdapter: Object.freeze(['authorize', 'capture', 'void', 'refund', 'lookup']),
});

// Wraps the persistent provider simulator as a PaymentAdapter. RoundsService still calls the simulator directly.
export function createSimulatorPaymentAdapter(simulator) {
  const run = (kind) => (key, params) => simulator.execute(key, kind, params);
  return defineAdapter('simulator', providerCapabilities.simulator, {
    authorize: run('authorize'), capture: run('capture'), void: run('void'), refund: run('refund'),
    lookup: (key) => simulator.lookup(key),
  });
}
