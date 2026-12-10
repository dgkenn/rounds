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

  // Saved cards (tab top-ups). Returns { state: 'saved', cardId, customerRef, last4, brand } or { state: 'refused', reason };
  // throws ProviderRetry when the outcome is unknown, and the same key is sent again.
  async saveCard(key, params) { return this.#card(() => this.#simulator.saveCard(key, params)); }

  async disableCard(key, params) { return this.#card(() => this.#simulator.disableCard(params)); }

  async findCards(key, params) { return this.#card(() => this.#simulator.findCards(params)); }

  #card(run) {
    try { return run(); } catch (error) {
      if (error instanceof SimulatorRetry) throw new ProviderRetry(error.code);
      throw error;
    }
  }
}
