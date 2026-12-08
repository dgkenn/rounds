import { SimulatorRetry } from '../simulator.mjs';
import { ProviderRetry } from './provider.mjs';

// The persistent local simulator behind the payment port. Labelled; never moves money.
export class SimulatorPayments {
  kind = 'simulator';
  label = 'Simulated payments — no money moves';
  #simulator;

  constructor(simulator) { this.#simulator = simulator; }

  async execute(key, kind, params) {
    try {
      this.#simulator.execute(key, kind, params);
    } catch (error) {
      if (error instanceof SimulatorRetry) throw new ProviderRetry(error.code);
      throw error;
    }
  }

  async lookup(key) { return this.#simulator.lookup(key); }
}
