import { randomUUID } from 'node:crypto';
import { connect, transaction } from './db.mjs';

const kinds = ['authorize', 'capture', 'void', 'refund', 'pos_sale', 'pos_refund', 'pos_serve'];
// Saved cards are not money movements; they can still lose a response or be unreachable.
const cardKinds = ['save_card', 'disable_card'];

export class SimulatorRetry extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export class ProviderSimulator {
  #db;
  // True when payments go to a real provider (Square sandbox): this simulator then holds no payment records, so its stand-in
  // POS cannot cross-check the capture or refund itself. Rounds still sends a POS sale only after a confirmed capture.
  paymentsElsewhere = false;

  // The stand-in POS tables point at this simulator's own capture and refund records, which do not exist when Square takes
  // the payments; their foreign keys are relaxed for this connection only, in that mode only.
  usePaymentsElsewhere() {
    this.paymentsElsewhere = true;
    this.#db.exec('PRAGMA foreign_keys = OFF');
  }

  constructor(path) {
    this.#db = connect(path);
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS effects (
        sequence INTEGER PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        venue_id TEXT NOT NULL,
        order_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        params TEXT NOT NULL CHECK(json_valid(params)),
        result TEXT NOT NULL CHECK(json_valid(result))
      ) STRICT;
      CREATE INDEX IF NOT EXISTS venue_effects ON effects(venue_id, sequence);
      CREATE TABLE IF NOT EXISTS payments (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE,
        venue_id TEXT NOT NULL,
        amount INTEGER NOT NULL CHECK(amount > 0),
        currency TEXT NOT NULL CHECK(currency = 'USD'),
        expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('authorized','captured','voided')),
        refunded INTEGER NOT NULL DEFAULT 0 CHECK(refunded BETWEEN 0 AND amount)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pos_orders (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL UNIQUE,
        venue_id TEXT NOT NULL,
        capture_key TEXT NOT NULL UNIQUE REFERENCES effects(key),
        revision INTEGER NOT NULL CHECK(revision > 0),
        refunded INTEGER NOT NULL DEFAULT 0,
        served INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pos_refunds (
        refund_key TEXT PRIMARY KEY REFERENCES effects(key),
        pos_id TEXT NOT NULL REFERENCES pos_orders(id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL UNIQUE,
        venue_id TEXT NOT NULL,
        payment_id TEXT NOT NULL,
        guest_ref TEXT NOT NULL,
        tab_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('enabled','disabled')),
        decline INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS faults (
        sequence INTEGER PRIMARY KEY,
        kind TEXT NOT NULL,
        mode TEXT NOT NULL
      ) STRICT;
    `);
    // A bar tab captures less than it held. Null means the whole hold was captured (every ordinary round).
    if (!this.#db.prepare("SELECT 1 FROM pragma_table_info('payments') WHERE name = 'captured'").get()) {
      this.#db.exec('ALTER TABLE payments ADD COLUMN captured INTEGER CHECK(captured IS NULL OR captured > 0)');
    }
  }

  close() { this.#db.close(); }

  // Test-only fault injection. A lost response happens after the provider transaction commits. A declined refund is the
  // provider's recorded "no" (as Square's REJECTED or FAILED): it is kept under the key and moves no money.
  armFault(kind, mode) {
    if (![...kinds, ...cardKinds].includes(kind) || !['lose_response', 'unavailable', 'decline'].includes(mode) ||
      (mode === 'decline' && kind !== 'refund')) {
      throw new RangeError('Unsupported simulator fault');
    }
    this.#db.prepare('INSERT INTO faults(kind, mode) VALUES (?, ?)').run(kind, mode);
  }

  #effect(row) {
    return row && { key: row.key, venueId: row.venue_id, orderId: row.order_id, kind: row.kind,
      params: JSON.parse(row.params), result: JSON.parse(row.result) };
  }

  lookup(key) {
    return this.#effect(this.#db.prepare('SELECT * FROM effects WHERE key = ?').get(key));
  }

  effects(venueId) {
    return this.#db.prepare('SELECT * FROM effects WHERE venue_id = ? ORDER BY sequence').all(venueId)
      .map((row) => this.#effect(row));
  }

  payments(venueId) {
    return this.#db.prepare('SELECT * FROM payments WHERE venue_id = ?').all(venueId);
  }

  cards(venueId) {
    return this.#db.prepare('SELECT * FROM cards WHERE venue_id = ? ORDER BY created_at, rowid').all(venueId);
  }

  // Test-only: every later hold on this saved card is declined, as a card over its limit would be.
  declineCard(cardId) {
    this.#db.prepare('UPDATE cards SET decline = 1 WHERE id = ?').run(cardId);
  }

  #fault(kind) {
    const fault = this.#db.prepare('SELECT * FROM faults WHERE kind = ? ORDER BY sequence LIMIT 1').get(kind);
    if (fault) this.#db.prepare('DELETE FROM faults WHERE sequence = ?').run(fault.sequence);
    return fault?.mode;
  }

  // Saves the card behind an authorized payment, once per key (the same key returns the same card). Only a payment that is
  // still an authorized hold can be saved from, as with Square (a card payment authorized in the last 24 hours).
  saveCard(key, { venueId, paymentId, guestRef, tabId }) {
    const output = transaction(this.#db, () => {
      const existing = this.#db.prepare('SELECT * FROM cards WHERE key = ?').get(key);
      if (existing) {
        if (existing.venue_id !== venueId || existing.payment_id !== paymentId) throw new Error('Simulator card mismatch');
        return { result: this.#cardResult(existing) };
      }
      const fault = this.#fault('save_card');
      if (fault === 'unavailable') return { error: 'provider_unavailable' };
      const payment = this.#db.prepare('SELECT * FROM payments WHERE id = ? AND venue_id = ?').get(paymentId, venueId);
      if (!['authorized', 'captured'].includes(payment?.state)) return { result: { state: 'refused', reason: 'payment_not_authorized' } };
      const id = `sim-card-${randomUUID()}`;
      this.#db.prepare(`INSERT INTO cards(id, key, venue_id, payment_id, guest_ref, tab_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, 'enabled', ?)`)
        .run(id, key, venueId, paymentId, guestRef, tabId, Date.now());
      return { result: this.#cardResult(this.#db.prepare('SELECT * FROM cards WHERE id = ?').get(id)), error: fault === 'lose_response' ? 'response_lost' : undefined };
    });
    if (output.error) throw new SimulatorRetry(output.error);
    return output.result;
  }

  #cardResult(card) {
    return { state: 'saved', cardId: card.id, customerRef: `sim-customer-${card.guest_ref}`, last4: '4242', brand: 'VISA' };
  }

  // The enabled cards saved for one tab (Square: ListCards by customer and reference id).
  findCards({ venueId, tabId }) {
    if (this.#fault('save_card') === 'unavailable') throw new SimulatorRetry('provider_unavailable');
    return this.#db.prepare(`SELECT id FROM cards WHERE venue_id = ? AND tab_id = ? AND state = 'enabled'`).all(venueId, tabId).map((card) => ({ cardId: card.id }));
  }

  // Disabling is idempotent: a card already disabled, or never known here, stays disabled.
  disableCard({ venueId, cardId }) {
    const output = transaction(this.#db, () => {
      const fault = this.#fault('disable_card');
      if (fault === 'unavailable') return { error: 'provider_unavailable' };
      this.#db.prepare(`UPDATE cards SET state = 'disabled' WHERE id = ? AND venue_id = ?`).run(cardId, venueId);
      return { result: { state: 'disabled' }, error: fault === 'lose_response' ? 'response_lost' : undefined };
    });
    if (output.error) throw new SimulatorRetry(output.error);
    return output.result;
  }

  posOrders(venueId) {
    return this.#db.prepare('SELECT * FROM pos_orders WHERE venue_id = ?').all(venueId);
  }

  execute(key, kind, params, { offline = false } = {}) {
    if (!kinds.includes(kind)) throw new RangeError('Unsupported simulator operation');
    const encoded = JSON.stringify(params);
    const output = transaction(this.#db, () => {
      const existing = this.#db.prepare('SELECT kind, params, result FROM effects WHERE key = ?').get(key);
      if (existing) {
        if (existing.kind !== kind || existing.params !== encoded) throw new Error('Simulator operation mismatch');
        return { result: JSON.parse(existing.result) };
      }
      if (offline) return { error: 'pos_offline' };
      const fault = this.#db.prepare('SELECT * FROM faults WHERE kind = ? ORDER BY sequence LIMIT 1').get(kind);
      if (fault) this.#db.prepare('DELETE FROM faults WHERE sequence = ?').run(fault.sequence);
      if (fault?.mode === 'unavailable') return { error: 'provider_unavailable' };
      const result = fault?.mode === 'decline' ? { state: 'declined', providerId: params.providerId ?? null, amount: params.amount,
        currency: params.currency, reason: 'simulated_refund_decline' } : kind.startsWith('pos_') ? this.#pos(kind, params) : this.#payment(kind, params);
      this.#db.prepare(`INSERT INTO effects(key, venue_id, order_id, kind, params, result)
        VALUES (?, ?, ?, ?, ?, ?)`).run(key, params.venueId, params.orderId, kind, encoded, JSON.stringify(result));
      return { result, error: fault?.mode === 'lose_response' ? 'response_lost' : undefined };
    });
    if (output.error) throw new SimulatorRetry(output.error);
    return output.result;
  }

  #payment(kind, params) {
    const { venueId, orderId, amount, currency, providerId } = params;
    if (!Number.isSafeInteger(amount) || amount <= 0 || currency !== 'USD') throw new Error('Invalid simulator amount');
    const settled = (id) => ({ state: 'confirmed', providerId: id, amount, currency });
    const decline = (reason) => ({ state: 'declined', providerId: providerId ?? null, amount, currency, reason });
    if (kind === 'authorize') {
      if (Date.now() >= params.expiresAt) return decline('authorization_expired');
      if (params.cardId !== undefined) {
        // A hold on a saved card, placed without the guest present (a tab adding room).
        const card = this.#db.prepare('SELECT * FROM cards WHERE id = ? AND venue_id = ?').get(params.cardId, venueId);
        if (card?.state !== 'enabled') return decline('card_unavailable');
        if (card.decline) return decline('insufficient_funds');
      }
      const id = `sim-pay-${randomUUID()}`;
      this.#db.prepare(`INSERT INTO payments(id, order_id, venue_id, amount, currency, expires_at, state)
        VALUES (?, ?, ?, ?, ?, ?, 'authorized')`).run(id, orderId, venueId, amount, currency, params.expiresAt);
      return settled(id);
    }

    const current = this.#db.prepare('SELECT * FROM payments WHERE id = ? AND order_id = ? AND venue_id = ?')
      .get(providerId, orderId, venueId);
    // A capture may be for less than the hold only when it names the held amount (a bar tab closing below its hold).
    const partial = kind === 'capture' && params.authorizedAmount !== undefined;
    if (!current || current.currency !== currency || (kind !== 'refund' && !partial && current.amount !== amount) ||
      (partial && (params.authorizedAmount !== current.amount || amount > current.amount))) {
      return decline('payment_mismatch');
    }
    if (kind === 'capture') {
      if (current.state !== 'authorized') return decline('invalid_capture_state');
      if (params.requestedAt >= current.expires_at || Date.now() >= current.expires_at) {
        this.#db.prepare("UPDATE payments SET state = 'voided' WHERE id = ?").run(providerId);
        return decline('authorization_expired');
      }
      if (params.simulateDecline) {
        this.#db.prepare("UPDATE payments SET state = 'voided' WHERE id = ?").run(providerId);
        return decline('simulated_capture_decline');
      }
      this.#db.prepare("UPDATE payments SET state = 'captured', captured = ? WHERE id = ?").run(amount, providerId);
    } else if (kind === 'void') {
      if (current.state !== 'authorized') return decline('invalid_void_state');
      this.#db.prepare("UPDATE payments SET state = 'voided' WHERE id = ?").run(providerId);
    } else {
      if (current.state !== 'captured' || current.refunded + amount > (current.captured ?? current.amount)) return decline('invalid_refund_amount');
      this.#db.prepare('UPDATE payments SET refunded = refunded + ? WHERE id = ?').run(amount, providerId);
    }
    return settled(providerId);
  }

  #pos(kind, params) {
    const { orderId, venueId, revision, captureKey, refundKey, total, amount } = params;
    const current = this.#db.prepare('SELECT * FROM pos_orders WHERE order_id = ? AND venue_id = ?').get(orderId, venueId);
    const accepted = (externalId) => ({ state: 'confirmed', externalId, revision });
    const blocked = (reason) => ({ state: 'declined', reason });
    if (kind === 'pos_sale') {
      const capture = this.lookup(captureKey);
      if (current || revision !== 1 || (!this.paymentsElsewhere && (capture?.kind !== 'capture' || capture.result.state !== 'confirmed' ||
        capture.orderId !== orderId || capture.venueId !== venueId || capture.result.amount !== total))) {
        return blocked('invalid_pos_sale');
      }
      const id = `sim-pos-${randomUUID()}`;
      this.#db.prepare('INSERT INTO pos_orders(id, order_id, venue_id, capture_key, revision) VALUES (?, ?, ?, ?, ?)')
        .run(id, orderId, venueId, captureKey, revision);
      return accepted(id);
    }
    if (!current || revision !== current.revision + 1) return blocked('invalid_pos_revision');
    if (kind === 'pos_refund') {
      const refund = this.lookup(refundKey);
      if (!this.paymentsElsewhere && (refund?.kind !== 'refund' || refund.result.state !== 'confirmed' || refund.orderId !== orderId ||
        refund.venueId !== venueId || refund.result.amount !== amount)) return blocked('invalid_pos_refund');
      this.#db.prepare('INSERT INTO pos_refunds(refund_key, pos_id) VALUES (?, ?)').run(refundKey, current.id);
      this.#db.prepare('UPDATE pos_orders SET revision = ?, refunded = refunded + ? WHERE id = ?').run(revision, amount, current.id);
    } else {
      if (current.served) return blocked('invalid_pos_handoff');
      this.#db.prepare('UPDATE pos_orders SET revision = ?, served = 1 WHERE id = ?').run(revision, current.id);
    }
    return accepted(current.id);
  }
}
