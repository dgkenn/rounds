import assert from 'node:assert/strict';
import { createECDH, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { RoundsService } from '../src/domain.mjs';

// Saved card on a tab (docs/superpowers/specs/2026-12-10-tab-strategy-design.md, option A). The guest may save the card
// they opened the tab with; when a drink won't fit, a bigger hold is placed on that card by itself and the drink goes on
// only once the new hold is confirmed. The card is removed when the tab ends. T1 (the whole tab at 25% fits in the
// confirmed hold) is unchanged.
const venueId = 'oconnors';
const guest = { venueId, id: 'guest-a', role: 'customer' };
const otherGuest = { venueId, id: 'guest-b', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const bartenderB = { venueId, id: 'bartender-b', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const open = (changes = {}) => ({ firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID(), ...changes });
const saving = (changes = {}) => open({ saveCard: true, payment: { method: 'card' }, ...changes });
const drink = (itemId = 'common0') => ({ itemId, idempotencyKey: randomUUID(), eligible: true });
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

function setup(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-tab-cards-'));
  const paths = { dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
  const service = new RoundsService({ ...paths, ...options });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  service.updateConfig(manager, { tabCloseHour: farLastCall() });
  return { service, paths };
}

const holds = (paths, tabId) => {
  const db = new DatabaseSync(paths.dbPath, { readOnly: true });
  try { return db.prepare(`SELECT * FROM tab_operations WHERE tab_id = ? AND kind = 'authorize' ORDER BY created_at`).all(tabId); } finally { db.close(); }
};
const simPayment = (service, providerId) => service.simulator.payments(venueId).find((payment) => payment.id === providerId);
const errors = (service) => service.dashboard(manager).reconciliation.filter((finding) => finding.severity === 'error');
const fill = (service, tab, count = 4) => { for (let i = 0; i < count; i += 1) service.addTabLine(bartender, tab.id, drink()); };

test('a saved card adds room by itself: the drink goes on after a bigger hold is confirmed, and the card is removed at close', async (t) => {
  const sent = [];
  const { service, paths } = setup(t, { push: { fetchImpl: async (url, init) => { sent.push({ url, init }); return { status: 201 }; }, subject: 'https://rounds.example' } });
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  service.subscribePush(guest, { endpoint: 'https://fcm.googleapis.com/fcm/send/cards', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 3).toString('base64url') } });
  const tab = await service.openTab(guest, saving());
  assert.equal(tab.state, 'open');
  assert.deepEqual(tab.savedCard, { state: 'saved', last4: '4242', brand: 'VISA' });
  assert.equal(service.getTab(bartender, tab.id).autoRoom, true);
  assert.ok(!('savedCard' in service.getTab(bartender, tab.id)), 'staff never see the card details');
  const [card] = service.simulator.cards(venueId);
  assert.equal(card.state, 'enabled');
  assert.equal(card.payment_id, holds(paths, tab.id)[0].provider_id, 'the card is saved from the guest’s own opening hold');

  fill(service, tab);
  // The sync path never asks the guest when a saved card can add room; it says so instead.
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), (error) => error.code === 'tab_limit' && error.topUp === true);
  assert.equal(service.getTab(guest, tab.id).roomRequested, false);
  const poured = await service.pourTabLine(bartender, tab.id, drink());
  assert.equal(poured.drinks, 5);
  assert.equal(poured.roomRequested, false);
  const [first, topUp] = holds(paths, tab.id);
  assert.equal(topUp.state, 'succeeded');
  const params = JSON.parse(topUp.params);
  assert.equal(params.cardId, card.id);
  assert.equal(params.merchantInitiated, true);
  assert.ok(!('sourceId' in params));
  assert.equal(poured.hold.amount, params.amount);
  assert.ok(params.amount > 6000 && params.amount <= 50000);
  assert.equal(simPayment(service, first.provider_id).state, 'voided', 'the smaller hold is released');
  await service.flushNotices();
  assert.equal(sent.length, 1, 'the guest is told room was added');

  // The guest picks the tip (the 25% walk-out close needs the guest asked first: test 'walk-out' in tabs.test.mjs).
  service.requestTabClose(guest, tab.id, { tipBps: 2500 });
  const closed = await service.closeTab(bartender, tab.id, { version: service.getTab(bartender, tab.id).version });
  assert.equal(closed.order.paymentState, 'capture_confirmed');
  assert.equal(simPayment(service, topUp.provider_id).state, 'captured');
  assert.ok(!('savedCard' in closed));
  assert.equal(service.getTab(guest, tab.id).savedCard.state, 'removed');
  assert.equal(service.simulator.cards(venueId)[0].state, 'disabled');
  assert.deepEqual(errors(service), []);
});

test('without the guest’s consent nothing is saved, and a full tab asks the guest as before', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, open({ payment: { method: 'card' } }));
  assert.equal(tab.savedCard, null);
  assert.equal(service.getTab(bartender, tab.id).autoRoom, false);
  assert.equal(service.simulator.cards(venueId).length, 0);
  fill(service, tab);
  await assert.rejects(service.pourTabLine(bartender, tab.id, drink()), (error) => error.code === 'tab_limit' && !error.topUp);
  assert.equal(service.getTab(guest, tab.id).roomRequested, true);
});

test('Apple Pay and Google Pay can’t be saved as cards', async (t) => {
  const { service } = setup(t);
  for (const method of ['apple_pay', 'google_pay']) {
    await assert.rejects(service.openTab(guest, saving({ payment: { method } })), code('card_not_saveable'));
  }
  await assert.rejects(service.openTab(guest, saving({ saveCard: 'yes' })), code('invalid_input'));
  assert.equal(service.listTabs(guest).length, 0);
});

test('a declined top-up falls back to asking the guest, once, and is not retried on every pour', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, saving());
  service.simulator.declineCard(service.simulator.cards(venueId)[0].id);
  fill(service, tab);
  await assert.rejects(service.pourTabLine(bartender, tab.id, drink()), (error) => error.code === 'tab_limit' && /asked the guest/.test(error.message));
  assert.equal(service.getTab(guest, tab.id).roomRequested, true);
  assert.equal(service.getTab(guest, tab.id).drinks, 4);
  await assert.rejects(service.pourTabLine(bartender, tab.id, drink()), code('tab_limit'));
  assert.equal(holds(paths, tab.id).length, 2, 'one declined top-up, not one per pour');
  // The guest approves room themselves, which clears the ask; the saved card may then add room again later.
  const raised = await service.raiseTabHold(guest, tab.id, { amount: 10000, idempotencyKey: randomUUID() });
  assert.equal(raised.roomRequested, false);
  assert.equal((await service.pourTabLine(bartender, tab.id, drink())).drinks, 5);
});

test('an unknown top-up keeps the drink off, stays blocked, and settles with the same key', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, saving());
  fill(service, tab);
  service.simulator.armFault('authorize', 'lose_response');
  await assert.rejects(service.pourTabLine(bartender, tab.id, drink()), code('room_pending'));
  assert.equal(service.getTab(guest, tab.id).drinks, 4);
  assert.equal(service.getTab(guest, tab.id).roomRequested, false);
  // A second pour waits on the same top-up rather than placing another hold.
  await service.pourTabLine(bartender, tab.id, drink()).catch(() => {});
  await service.tick({ force: true });
  const topUps = holds(paths, tab.id).slice(1);
  assert.equal(topUps.length, 1);
  assert.equal(topUps[0].state, 'succeeded');
  assert.equal(service.simulator.effects(venueId).filter((effect) => effect.kind === 'authorize').length, 2);
  assert.ok((await service.pourTabLine(bartender, tab.id, drink())).drinks >= 5);
  assert.deepEqual(errors(service), []);
});

test('two bartenders pouring on a full tab place one top-up between them', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, saving());
  fill(service, tab);
  const results = await Promise.allSettled([service.pourTabLine(bartender, tab.id, drink()), service.pourTabLine(bartenderB, tab.id, drink())]);
  assert.ok(results.some((result) => result.status === 'fulfilled'));
  assert.equal(holds(paths, tab.id).length, 2);
  const view = service.getTab(manager, tab.id);
  assert.ok(view.money.total <= view.hold.amount);
  assert.deepEqual(errors(service), []);
});

test('top-ups stop at the largest hold a tab can have; past it the drink is refused', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, saving());
  let refused = null;
  for (let i = 0; i < 40 && !refused; i += 1) {
    try { await service.pourTabLine(bartender, tab.id, drink()); } catch (error) { refused = error; }
  }
  // Rule change (break round 1): past the largest hold, the bartender is told to start a new tab, and the guest is not asked
  // to approve room that no hold could give (this was tab_limit plus a push to the guest).
  assert.equal(refused?.code, 'tab_at_max');
  assert.throws(() => service.addTabLine(bartender, tab.id, drink()), code('tab_at_max'));
  const view = service.getTab(guest, tab.id);
  assert.equal(view.roomRequested ?? false, false, 'the guest is not asked for room');
  assert.ok(view.hold.amount <= 50000);
  // The cap (T1) still holds: the whole tab at 25% fits the confirmed hold.
  const atCap = view.money.subtotal + Math.round(view.money.subtotal * 0.0625) + Math.round(view.money.subtotal * 0.25) + 99;
  assert.ok(atCap <= view.hold.amount + 2);
});

test('the guest can remove the saved card at any time; only they can', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, saving());
  assert.throws(() => service.getTab(otherGuest, tab.id), code('tab_not_found'));
  await assert.rejects(service.forgetTabCard(otherGuest, tab.id, {}), code('tab_not_found'));
  await assert.rejects(service.forgetTabCard(bartender, tab.id, {}), code('forbidden'));
  const forgotten = await service.forgetTabCard(guest, tab.id, {});
  assert.equal(forgotten.savedCard.state, 'removed');
  assert.equal(service.simulator.cards(venueId)[0].state, 'disabled');
  assert.equal(service.getTab(bartender, tab.id).autoRoom, false);
  assert.equal((await service.forgetTabCard(guest, tab.id, {})).savedCard.state, 'removed');
  fill(service, tab);
  await assert.rejects(service.pourTabLine(bartender, tab.id, drink()), (error) => error.code === 'tab_limit' && !error.topUp);
  assert.equal(service.getTab(guest, tab.id).roomRequested, true);
});

test('saving a card whose answer was lost is retried with the same key: one card at the provider', async (t) => {
  const { service } = setup(t);
  service.simulator.armFault('save_card', 'lose_response');
  const tab = await service.openTab(guest, saving());
  assert.equal(tab.savedCard.state, 'saving');
  assert.equal(service.getTab(bartender, tab.id).autoRoom, false);
  await service.tick({ force: true });
  assert.equal(service.getTab(guest, tab.id).savedCard.state, 'saved');
  assert.equal(service.simulator.cards(venueId).length, 1);
});

test('a tab that ends any way removes its saved card: released empty, or auto-closed', async (t) => {
  const { service } = setup(t);
  const empty = await service.openTab(guest, saving());
  const released = await service.closeTab(bartender, empty.id, { version: empty.version, defaultTip: true });
  assert.equal(released.state, 'released');
  assert.equal(service.getTab(guest, empty.id).savedCard.state, 'removed');
  // A card that never finished saving is removed too, once the provider answers.
  service.simulator.armFault('save_card', 'unavailable');
  const second = await service.openTab(otherGuest, saving());
  assert.equal(second.savedCard.state, 'saving');
  service.addTabLine(bartender, second.id, drink());
  service.requestTabClose(otherGuest, second.id, { tipBps: 2500 });
  await service.closeTab(bartender, second.id, { version: service.getTab(bartender, second.id).version });
  await service.tick({ force: true });
  assert.equal(service.getTab(otherGuest, second.id).savedCard.state, 'removed');
  assert.ok(service.simulator.cards(venueId).every((card) => card.state === 'disabled'));
  assert.deepEqual(errors(service), []);
});

test('review: a declining saved card is tried once, never counts against the guest, and they can still approve room', async (t) => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, saving());
  service.simulator.declineCard(service.simulator.cards(venueId)[0].id);
  fill(service, tab);
  await assert.rejects(service.pourTabLine(bartender, tab.id, drink()), code('tab_limit'));
  // The guest approves room with another card, fills it, and the next overflow asks them again without retrying the card.
  for (let round = 0; round < 3; round += 1) {
    const view = service.getTab(guest, tab.id);
    await service.raiseTabHold(guest, tab.id, { amount: Math.min(view.hold.amount + 4000, 50000), idempotencyKey: randomUUID() });
    let refused = null;
    for (let i = 0; i < 6 && !refused; i += 1) { try { await service.pourTabLine(bartender, tab.id, drink()); } catch (error) { refused = error; } }
    assert.equal(refused?.code, 'tab_limit');
  }
  const automatic = holds(paths, tab.id).filter((op) => JSON.parse(op.params).merchantInitiated);
  assert.equal(automatic.length, 1, 'a card that declined is not tried again on this tab');
  assert.equal(service.getTab(bartender, tab.id).autoRoom, false);
});

test('review: removing a card that never finished saving finds it instead of making one, and a stuck removal is reported', async (t) => {
  const { service } = setup(t);
  service.simulator.armFault('save_card', 'unavailable');
  const tab = await service.openTab(guest, saving());
  assert.equal(tab.savedCard.state, 'saving');
  const removed = await service.forgetTabCard(guest, tab.id, {});
  assert.equal(removed.savedCard.state, 'removed');
  assert.equal(service.simulator.cards(venueId).length, 0, 'no card is created just to be removed');
  // A save whose answer was lost made a card: removing it finds that card and disables it.
  service.simulator.armFault('save_card', 'lose_response');
  const second = await service.openTab(otherGuest, saving());
  assert.equal(second.savedCard.state, 'saving');
  assert.equal((await service.forgetTabCard(otherGuest, second.id, {})).savedCard.state, 'removed');
  assert.deepEqual(service.simulator.cards(venueId).map((card) => card.state), ['disabled']);
  // A removal the provider keeps refusing stays visible on the reconciliation report.
  const third = await service.openTab({ venueId, id: 'guest-c', role: 'customer' }, saving());
  for (let i = 0; i < 3; i += 1) service.simulator.armFault('disable_card', 'unavailable');
  await service.forgetTabCard({ venueId, id: 'guest-c', role: 'customer' }, third.id, {});
  assert.ok(service.dashboard(manager).reconciliation.some((finding) => finding.code === 'saved_card_not_removed' && finding.severity === 'error'));
});

test('break round 1: deleting the account removes the saved card, so no bigger hold is ever placed on it', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, saving());
  fill(service, tab);
  service.forgetPerson(guest.id);
  await service.tick({ force: true });
  assert.equal(service.simulator.cards(venueId)[0].state, 'disabled');
  const before = service.getTab(bartender, tab.id).hold.amount;
  await assert.rejects(async () => service.pourTabLine(bartender, tab.id, drink()), code('tab_limit'));
  assert.equal(service.getTab(bartender, tab.id).hold.amount, before, 'no top-up on a deleted guest’s card');
});

test('break round 1: a tab that closes while its top-up is out says so, not "asked the guest"', async (t) => {
  const { service } = setup(t);
  const tab = await service.openTab(guest, saving());
  fill(service, tab);
  service.requestTabClose(guest, tab.id, { tipBps: 2500 });
  const [pour] = await Promise.allSettled([
    service.pourTabLine(bartender, tab.id, drink()),
    service.closeTab(manager, tab.id, { version: service.getTab(manager, tab.id).version })]);
  assert.equal(pour.status, 'rejected');
  assert.equal(pour.reason.code, 'tab_not_open', pour.reason.message);
});

test('disabling saved cards prevents automatic increases on an already open tab', async t => {
  const { service, paths } = setup(t);
  const tab = await service.openTab(guest, saving());
  fill(service, tab);
  service.updateConfig(manager, { tabSavedCards: false });
  assert.equal(service.getTab(guest, tab.id).autoRoom, false);
  assert.equal(service.getTab(bartender, tab.id).autoRoom, false);
  await assert.rejects(service.pourTabLine(bartender, tab.id, drink()), code('tab_limit'));
  assert.equal(holds(paths, tab.id).length, 1);
});
