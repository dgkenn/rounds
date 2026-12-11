import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import fc from 'fast-check';
import { RoundsService } from '../src/domain.mjs';
import { centsAtRate } from '../src/money.mjs';

// Self-service tabs and bar Preferences: docs/superpowers/specs/2026-12-11-self-service-tabs-and-preferences-design.md (S1–S7).
const venueId = 'oconnors';
const guest = { venueId, id: 'guest-a', role: 'customer' };
const otherGuest = { venueId, id: 'guest-b', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const bartenderB = { venueId, id: 'bartender-b', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const open = (changes = {}) => ({ firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), ...changes });
const want = (itemId = 'common0', changes = {}) => ({ itemId, idempotencyKey: randomUUID(), ...changes });
const drink = (itemId = 'common0') => ({ itemId, idempotencyKey: randomUUID(), eligible: true });
// common0 is $11.00. At the 25% cap: 1 drink 1543, 4 drinks 5874, 5 drinks 7318 (tax 6.25%, fee 99).
const capped = (subtotal) => subtotal + centsAtRate(subtotal, 625) + centsAtRate(subtotal, 2500) + 99;
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

function setup(t, config = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-self-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const service = new RoundsService(paths);
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  service.updateConfig(manager, { tabCloseHour: farLastCall(), ...config });
  return { service, paths };
}
const waiting = (tab) => tab.lines.filter((line) => line.waiting);
const events = (paths, type) => {
  const db = new DatabaseSync(paths.dbPath, { readOnly: true });
  try { return db.prepare('SELECT * FROM events WHERE type = ? ORDER BY id').all(type).map((row) => ({ ...row, detail: JSON.parse(row.detail ?? 'null') })); } finally { db.close(); }
};

test('a guest orders onto their own tab; it is charged only once a bartender pours it (S2, S3)', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  const asked = await service.orderTabLine(guest, tab.id, want());
  assert.equal(asked.requests, 1);
  assert.equal(asked.drinks, 0);
  assert.equal(asked.money.subtotal, 0, 'a request is not charged');
  assert.equal(asked.headroom, 6000 - capped(1100), 'but it holds its room');
  const [line] = waiting(asked);
  assert.ok(line.requested && line.waiting);
  // A retried order is the same request, once.
  const request = want();
  await service.orderTabLine(guest, tab.id, request);
  assert.equal((await service.orderTabLine(guest, tab.id, request)).requests, 2);
  // Only staff pour; pouring twice is harmless.
  assert.throws(() => service.pourTabRequest(guest, tab.id, { lineId: line.id, eligible: true }), code('forbidden'));
  const poured = service.pourTabRequest(bartender, tab.id, { lineId: line.id, eligible: true });
  service.pourTabRequest(bartender, tab.id, { lineId: line.id, eligible: true });
  assert.equal(poured.drinks, 1);
  assert.equal(poured.requests, 1);
  assert.equal(poured.money.subtotal, 1100);
  // A guest never charges themselves: no capture until staff close.
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'capture').length, 0);
});

test('S2: a request nobody poured is dropped at close and never charged', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  await service.orderTabLine(guest, tab.id, want('common4'));
  service.requestTabClose(guest, tab.id, { tipBps: 2000 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  assert.equal(closed.state, 'closed');
  assert.equal(closed.money.subtotal, 1100);
  const order = service.getOrder(manager, closed.order.id);
  assert.deepEqual(order.items.map((item) => item.itemId), ['common0']);
  assert.equal(order.money.total, 1100 + centsAtRate(1100, 625) + centsAtRate(1100, 2000) + 99);
  const dropped = closed.lines.find((line) => line.itemId === 'common4');
  assert.equal(dropped.removed, true);
  assert.equal(dropped.removedBy, 'tab-close');
  assert.equal(events(paths, 'tab.closed').at(-1).detail.unpoured, 1);
});

test('S2: a tab with only unpoured requests closes like an empty one: hold released, nothing charged', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  await service.orderTabLine(guest, tab.id, want());
  // Nothing poured, so no walk-out wait applies: the bartender closes it as an empty tab.
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version, defaultTip: true });
  assert.equal(closed.state, 'released');
  assert.equal(closed.order, null);
});

test('S1: requests reserve their room, so a pour never needs more than the confirmed hold', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  for (let i = 0; i < 3; i += 1) await service.orderTabLine(guest, tab.id, want());
  service.addTabLine(bartender, tab.id, drink());
  // Four drinks at the cap is 5874 of 6000: a fifth, by anyone, does not fit.
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), code('tab_limit'));
  // The guest is told on the spot, not pinged on their own phone.
  await assert.rejects(service.updateConfig(manager, { maxOpenRounds: 5 }) && service.orderTabLine(guest, tab.id, want()), (error) =>
    error.code === 'tab_limit' && /Raise your limit/.test(error.message));
  let view = service.getTab(bartender, tab.id);
  for (const line of waiting(view)) view = service.pourTabRequest(bartender, tab.id, { lineId: line.id, eligible: true });
  assert.equal(view.drinks, 4);
  assert.equal(view.money.subtotal, 4400);
  // The database refuses a second pour, or a pour of a bartender's line.
  const db = new DatabaseSync(paths.dbPath);
  try {
    assert.throws(() => db.prepare('UPDATE tab_lines SET poured_at = 1 WHERE tab_id = ? AND requested_at IS NOT NULL').run(tab.id), /poured once/);
    assert.throws(() => db.prepare('UPDATE tab_lines SET poured_at = 1 WHERE tab_id = ? AND requested_at IS NULL').run(tab.id), /poured once/);
    assert.throws(() => db.prepare('UPDATE tab_lines SET requested_at = NULL WHERE tab_id = ?').run(tab.id), /poured once/);
  } finally { db.close(); }
});

test('S4/S5: a pour clears a picked tip, and the tip goes to whoever poured most', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartenderB, tab.id, drink('common0'));
  await service.orderTabLine(guest, tab.id, want('common0'));
  await service.orderTabLine(guest, tab.id, want('common0'));
  service.requestTabClose(guest, tab.id, { tipBps: 0 });
  let view = service.getTab(bartender, tab.id);
  for (const line of waiting(view)) view = service.pourTabRequest(bartender, tab.id, { lineId: line.id, eligible: true });
  assert.equal(view.tipChosen, false, 'a 0% picked before the pour does not cover it');
  service.requestTabClose(guest, tab.id, { tipBps: 2000 });
  const closed = await service.closeTab(bartenderB, tab.id, { version: service.getTab(bartender, tab.id).version });
  assert.equal(service.getOrder(manager, closed.order.id).ownerId, bartender.id);
});

test('S7 and boundaries: requests per guest are capped; nobody orders on, pours or withdraws from another tab', async (t) => {
  const { service } = setup(t, { maxOpenRounds: 2 });
  const tab = await service.openTab(guest, open());
  const other = await service.openTab(otherGuest, open({ firstName: 'Sam' }));
  await service.orderTabLine(guest, tab.id, want('common4'));
  await service.orderTabLine(guest, tab.id, want('common4'));
  await assert.rejects(service.orderTabLine(guest, tab.id, want('common4')), code('too_many_requests'));
  await assert.rejects(service.orderTabLine(otherGuest, tab.id, want()), code('tab_not_found'));
  await assert.rejects(service.orderTabLine(bartender, tab.id, want()), code('forbidden'));
  await assert.rejects(service.orderTabLine({ ...guest, venueId: 'elsewhere' }, tab.id, want()), code('tab_not_found'));
  const [line] = waiting(service.getTab(guest, tab.id));
  assert.throws(() => service.pourTabRequest({ ...bartender, venueId: 'elsewhere' }, tab.id, { lineId: line.id, eligible: true }), code('tab_not_found'));
  assert.throws(() => service.removeTabLine(otherGuest, tab.id, { lineId: line.id }), code('tab_not_found'));
  assert.throws(() => service.pourTabRequest(bartender, other.id, { lineId: line.id, eligible: true }), code('line_not_found'));
  // The guest withdraws their own request; a withdrawn one can't be poured.
  service.removeTabLine(guest, tab.id, { lineId: line.id });
  assert.throws(() => service.pourTabRequest(bartender, tab.id, { lineId: line.id, eligible: true }), code('request_withdrawn'));
  // A poured drink comes off only through staff.
  const [next] = waiting(service.getTab(guest, tab.id));
  service.pourTabRequest(bartender, tab.id, { lineId: next.id, eligible: true });
  assert.throws(() => service.removeTabLine(guest, tab.id, { lineId: next.id }), code('staff_required'));
  service.addTabLine(bartender, tab.id, drink());
  const staffLine = service.getTab(guest, tab.id).lines.at(-1);
  assert.throws(() => service.removeTabLine(guest, tab.id, { lineId: staffLine.id }), code('staff_required'));
});

test('a bartender turns a request down at any time, and the guest is told', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  await service.orderTabLine(guest, tab.id, want());
  const [line] = waiting(service.getTab(bartender, tab.id));
  const realNow = Date.now;
  Date.now = () => realNow() + 30 * 60_000;
  try { service.removeTabLine(bartender, tab.id, { lineId: line.id }); } finally { Date.now = realNow; }
  const view = service.getTab(guest, tab.id);
  assert.equal(view.requests, 0);
  assert.equal(view.lines[0].removed, true);
});

test('Preference: guests ordering from their phone can be switched off', async (t) => {
  const { service } = setup(t, { tabSelfOrder: false });
  const tab = await service.openTab(guest, open());
  await assert.rejects(service.orderTabLine(guest, tab.id, want()), code('self_order_off'));
  service.updateConfig(manager, { tabSelfOrder: true });
  assert.equal((await service.orderTabLine(guest, tab.id, want())).requests, 1);
});

test('Preference: ID checked at the door skips the bartender’s ID box, and the record says so', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, open());
  assert.throws(() => service.addTabLine(bartender, tab.id, { ...drink(), eligible: false }), code('eligibility_required'));
  await service.orderTabLine(guest, tab.id, want());
  const [line] = waiting(service.getTab(bartender, tab.id));
  assert.throws(() => service.pourTabRequest(bartender, tab.id, { lineId: line.id }), code('eligibility_required'));
  service.updateConfig(manager, { idCheck: 'door' });
  service.addTabLine(bartender, tab.id, { itemId: 'common0', idempotencyKey: randomUUID() });
  service.pourTabRequest(bartender, tab.id, { lineId: line.id });
  assert.equal(events(paths, 'tab.drink_added').at(-1).detail.eligibilityConfirmed, 'door');
  assert.equal(events(paths, 'tab.drink_poured').at(-1).detail.eligibilityConfirmed, 'door');
  // Rounds too: claim and handoff.
  const round = await service.checkout(guest, { items: [{ itemId: 'common0', quantity: 1 }], tipBps: 2000, customerName: 'Maya', idempotencyKey: randomUUID() });
  const claimed = await service.claim(bartender, round.id, { version: round.version });
  let order = claimed;
  for (const item of order.items) order = service.prepare(bartender, round.id, { version: order.version, itemId: item.id, prepared: true });
  const served = service.serve(bartender, round.id, { version: order.version });
  assert.equal(served.fulfillment, 'served');
  assert.equal(events(paths, 'round_served').at(-1).detail.eligibilityConfirmed, 'door');
  assert.throws(() => service.updateConfig(manager, { idCheck: 'none' }), code('invalid_configuration'));
});

test('Preference: a tabs-only bar refuses pay-ahead rounds', async (t) => {
  const { service } = setup(t, { roundsEnabled: false });
  await assert.rejects(service.checkout(guest, { items: [{ itemId: 'common0', quantity: 1 }], tipBps: 2000, customerName: 'Maya', idempotencyKey: randomUUID() }),
    code('rounds_disabled'));
  assert.equal((await service.openTab(guest, open())).state, 'open');
});

test('Preference: rounds waiting per guest is the bar’s number', async (t) => {
  const { service } = setup(t, { maxOpenRounds: 1 });
  const round = () => service.checkout(guest, { items: [{ itemId: 'common0', quantity: 1 }], tipBps: 2000, customerName: 'Maya', idempotencyKey: randomUUID() });
  await round();
  await assert.rejects(round(), code('too_many_waiting_orders'));
  for (const bad of [0, 6, 1.5, '3']) assert.throws(() => service.updateConfig(manager, { maxOpenRounds: bad }), code('invalid_configuration'));
});

test('Preference: saved cards for tabs can be switched off', async (t) => {
  const { service } = setup(t, { tabSavedCards: false });
  await assert.rejects(service.openTab(guest, open({ saveCard: true })), code('saved_cards_off'));
  assert.equal((await service.openTab(guest, open())).state, 'open');
});

test('Preference: with the walk-out close off, a guest who left is closed only by the last-call auto-close', async (t) => {
  const { service } = setup(t, { walkoutClose: false });
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.askGuestToClose(bartender, tab.id, {});
  const realNow = Date.now;
  Date.now = () => realNow() + 16 * 60_000;
  try {
    await assert.rejects(service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version, defaultTip: true }), code('walkout_close_off'));
  } finally { Date.now = realNow; }
  // A guest who picks a tip still closes as usual.
  service.requestTabClose(guest, tab.id, { tipBps: 1500 });
  assert.equal((await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version })).state, 'closed');
});

test('Preference: scan to claim refuses a claim without the guest’s pickup code', async (t) => {
  const { service } = setup(t, { pickupScan: true });
  const round = await service.checkout(guest, { items: [{ itemId: 'common0', quantity: 1 }], tipBps: 2000, customerName: 'Maya', idempotencyKey: randomUUID() });
  await assert.rejects(service.claim(bartender, round.id, { version: round.version, eligible: true }), code('pickup_scan_required'));
  await assert.rejects(service.claim(bartender, round.id, { version: round.version, eligible: true, claimToken: 'wrong' }), code('invalid_claim_token'));
  const claimed = await service.claim(bartender, round.id, { version: round.version, eligible: true, claimToken: round.claimToken });
  assert.equal(claimed.ownerId, bartender.id);
});

test('Preference: with hand-offs off, only a manager moves a round', async (t) => {
  const { service } = setup(t, { allowTransfers: false });
  const round = await service.checkout(guest, { items: [{ itemId: 'common0', quantity: 1 }], tipBps: 2000, customerName: 'Maya', idempotencyKey: randomUUID() });
  const claimed = await service.claim(bartender, round.id, { version: round.version, eligible: true });
  assert.throws(() => service.transfer(bartender, round.id, { version: claimed.version, ownerId: bartenderB.id }), code('transfers_off'));
  assert.equal(service.transfer(manager, round.id, { version: claimed.version, ownerId: bartenderB.id }).ownerId, bartenderB.id);
});

test('seats and tables: a tab remembers a valid spot; an unknown one is ignored and a malformed one refused', async (t) => {
  const { service } = setup(t, { barSeats: 12, tables: 4 });
  const tab = await service.openTab(guest, open({ spot: 'bar-7' }));
  assert.equal(tab.spot, 'bar-7');
  assert.equal(service.getTab(bartender, tab.id).spot, 'bar-7');
  // The guest moves to a table: their next order says where.
  assert.equal((await service.orderTabLine(guest, tab.id, want('common0', { spot: 'table-3' }))).spot, 'table-3');
  assert.equal((await service.orderTabLine(guest, tab.id, want('common0', { spot: 'table-9' }))).spot, 'table-3', 'a table the bar does not have changes nothing');
  const other = await service.openTab(otherGuest, open({ spot: 'bar-13' }));
  assert.equal(other.spot, null);
  for (const bad of ['bar-0', 'Bar-1', 'patio-1', 'bar-07', 7, 'bar-1; drop', '']) {
    await assert.rejects(service.openTab({ ...guest, id: `guest-${randomUUID()}` }, open({ spot: bad })), code('invalid_spot'), String(bad));
  }
  for (const bad of [-1, 61, 2.5]) assert.throws(() => service.updateConfig(manager, { barSeats: bad }), code('invalid_configuration'));
});

test('preferences start at today’s behaviour and are manager-only', async (t) => {
  const { service } = setup(t);
  const config = service.config(venueId);
  assert.deepEqual(
    { idCheck: config.idCheck, roundsEnabled: config.roundsEnabled, tabSelfOrder: config.tabSelfOrder, tabSavedCards: config.tabSavedCards,
      walkoutClose: config.walkoutClose, pickupScan: config.pickupScan, allowTransfers: config.allowTransfers, maxOpenRounds: config.maxOpenRounds,
      barSeats: config.barSeats, tables: config.tables },
    { idCheck: 'bartender', roundsEnabled: true, tabSelfOrder: true, tabSavedCards: true, walkoutClose: true, pickupScan: false,
      allowTransfers: true, maxOpenRounds: 3, barSeats: 0, tables: 0 });
  assert.throws(() => service.updateConfig(bartender, { idCheck: 'door' }), code('forbidden'));
  assert.throws(() => service.updateConfig(guest, { tabSelfOrder: false }), code('forbidden'));
});

test('fast-check: whatever guests order and bartenders pour, add or remove, the capture is the poured drinks and fits the hold', async (t) => {
  await fc.assert(fc.asyncProperty(
    fc.array(fc.record({ kind: fc.constantFrom('order', 'add', 'pour', 'decline', 'withdraw'), item: fc.constantFrom('common0', 'common4', 'common1'), pick: fc.nat(9) }), { maxLength: 14 }),
    fc.integer({ min: 0, max: 2500 }),
    async (steps, tipBps) => {
      const { service } = setup(t, { maxOpenRounds: 5 });
      const tab = await service.openTab(guest, open());
      for (const step of steps) {
        const view = service.getTab(bartender, tab.id);
        const requests = waiting(view);
        const line = requests[step.pick % Math.max(1, requests.length)];
        try {
          if (step.kind === 'order') await service.orderTabLine(guest, tab.id, want(step.item));
          else if (step.kind === 'add') service.addTabLine(bartender, tab.id, drink(step.item));
          else if (line && step.kind === 'pour') service.pourTabRequest(bartender, tab.id, { lineId: line.id, eligible: true });
          else if (line && step.kind === 'decline') service.removeTabLine(bartender, tab.id, { lineId: line.id });
          else if (line) service.removeTabLine(guest, tab.id, { lineId: line.id });
        } catch (error) {
          if (!['tab_limit', 'too_many_requests'].includes(error.code)) throw error;
        }
      }
      const before = service.getTab(bartender, tab.id);
      const pouredTotal = before.lines.filter((line) => !line.removed && !line.waiting).reduce((sum, line) => sum + line.unitPrice, 0);
      service.requestTabClose(guest, tab.id, { tipBps });
      const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
      if (!pouredTotal) return assert.equal(closed.state, 'released');
      const order = service.getOrder(manager, closed.order.id);
      assert.equal(order.money.subtotal, pouredTotal);
      assert.ok(order.money.total <= closed.hold.amount);
      assert.equal(closed.lines.filter((line) => line.waiting && !line.removed).length, 0);
    }), { numRuns: 25 });
});

test('S2: the last-call auto-close drops requests nobody poured and captures only the poured drinks', async (t) => {
  const { service } = setup(t, { tabGraceMinutes: 0 });
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  await service.orderTabLine(guest, tab.id, want('common4'));
  const now = Date.now;
  t.after(() => { Date.now = now; });
  Date.now = () => tab.autoCloseAt + 1000;
  // A request can't be poured once the tab is closing.
  const [line] = waiting(service.getTab(bartender, tab.id));
  assert.throws(() => service.pourTabRequest(bartender, tab.id, { lineId: line.id, eligible: true }), code('tab_closing'));
  await service.tick();
  const closed = service.getTab(guest, tab.id);
  assert.equal(closed.state, 'closed');
  assert.equal(closed.closeReason, 'auto');
  const order = service.getOrder(manager, closed.order.id);
  assert.deepEqual(order.items.map((item) => item.itemId), ['common0']);
  assert.equal(order.money.subtotal, 1100);
});

test('review: a request alone never clears the guest’s tip or a walk-out ask; only a pour does (S4)', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartender, tab.id, drink());
  service.askGuestToClose(bartender, tab.id, {});
  const asked = service.getTab(guest, tab.id).leftAskedAt;
  // Order and cancel at once: the 15-minute wait does not start over.
  await service.orderTabLine(guest, tab.id, want());
  const [line] = waiting(service.getTab(guest, tab.id));
  service.removeTabLine(guest, tab.id, { lineId: line.id });
  assert.equal(service.getTab(guest, tab.id).leftAskedAt, asked);
  // A picked tip survives a request that is turned down: the guest is closed at their 15%, not 25%.
  service.requestTabClose(guest, tab.id, { tipBps: 1500 });
  await service.orderTabLine(guest, tab.id, want());
  const [next] = waiting(service.getTab(guest, tab.id));
  service.removeTabLine(bartender, tab.id, { lineId: next.id });
  const view = service.getTab(bartender, tab.id);
  assert.equal(view.tipBps, 1500);
  assert.equal(view.closeRequested, true);
  const closed = await service.closeTab(bartender, tab.id, { version: view.version });
  assert.equal(service.getOrder(manager, closed.order.id).money.tip, centsAtRate(1100, 1500));
});

test('review: no phone requests while the bar is paused', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.updateConfig(manager, { paused: true });
  await assert.rejects(service.orderTabLine(guest, tab.id, want()), code('venue_paused'));
});

test('a drink taken off an open tab is in the manager\'s undo log: who, which drink, whose tab, who poured it', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open());
  service.addTabLine(bartenderB, tab.id, drink());
  const line = service.getTab(bartender, tab.id).lines.at(-1);
  service.removeTabLine(bartender, tab.id, { lineId: line.id });
  const entry = service.dashboard(manager).undos.entries.find((item) => item.kind === 'tab');
  assert.equal(entry.actorId, 'bartender-a');
  assert.equal(entry.originalBy, 'bartender-b');
  assert.equal(entry.guest, 'Maya Chen');
  assert.deepEqual(entry.drinks, [line.name]);
  assert.equal(entry.cents, line.unitPrice);
  assert.equal(entry.tabId, tab.id);
  // A guest withdrawing their own request, or a bartender declining one, is not an undo.
  await service.orderTabLine(guest, tab.id, want());
  const [request] = waiting(service.getTab(guest, tab.id));
  service.removeTabLine(guest, tab.id, { lineId: request.id });
  assert.equal(service.dashboard(manager).undos.entries.filter((item) => item.kind === 'tab').length, 1);
});
