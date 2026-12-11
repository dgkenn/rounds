// The people in the bar: guests ordering rounds or running tabs, bartenders scanning, making and handing over drinks,
// and a manager watching the dashboard. Every action goes through the real HTTP API with real session tokens.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { centsAtRate } from '../../src/money.mjs';
import { Client } from './http-client.mjs';
import { defaultVenueId } from '../../src/venues.mjs';

const venueId = defaultVenueId;
const firstNames = ['Maya', 'Sam', 'Jordan', 'Priya', 'Leo', 'Ana', 'Theo', 'Nia', 'Omar', 'Ivy', 'Ravi', 'Zoe', 'Cal', 'June', 'Ben'];
const lastNames = ['Chen', 'Park', 'Diaz', 'Okafor', 'Smith', 'Rossi', 'Nguyen', 'Khan', 'Murphy', 'Silva', 'Cohen', 'Ito'];
const pick = (list, random) => list[Math.floor(random() * list.length)];
const between = (low, high, random) => low + (high - low) * random();

// Seeded, so two runs with the same seed make the same choices (timing still varies).
export function seeded(seed) {
  let state = seed >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// Guests stand in one line at the bar. A bartender takes the next guest; work that must wait for a capture goes back to
// the bartender who claimed it.
class Bar {
  constructor() { this.line = []; this.waiters = []; }
  join(job) {
    return new Promise((resolve) => {
      const entry = { ...job, resolve, joinedAt: Date.now() };
      const waiter = this.waiters.shift();
      if (waiter) waiter(entry); else this.line.push(entry);
    });
  }
  putBack(entry) { const waiter = this.waiters.shift(); if (waiter) waiter(entry); else this.line.unshift(entry); }
  async next(timeoutMs) {
    if (this.line.length) return this.line.shift();
    return new Promise((resolve) => {
      const waiter = (entry) => { clearTimeout(timer); resolve(entry); };
      const timer = setTimeout(() => { this.waiters = this.waiters.filter((w) => w !== waiter); resolve(null); }, timeoutMs);
      this.waiters.push(waiter);
    });
  }
}

export async function runBar({ base, metrics, options, server, log = () => {} }) {
  const random = seeded(options.seed);
  const night = (minutes) => (minutes * 60_000) / options.compression;
  const runId = randomUUID().slice(0, 8);
  const bar = new Bar();
  const outcomes = { roundsPlaced: 0, roundsServed: 0, roundsCancelled: 0, cancelTooLate: 0, roundsAbandonedCapacity: 0, roundsAuthFailed: 0,
    roundsCaptureFailed: 0, tabsOpened: 0, tabsClosed: 0, tabsReleased: 0, tabDrinks: 0, tabLimitHits: 0, tabRaises: 0, tabsAbandonedCapacity: 0,
    refunds: 0, claimRaces: 0, claimRaceDoubleWins: 0, claimRaceSingleWins: 0, intakeCapacity503: 0, captureUnknownAtClaim: 0, authorizationUnknown: 0,
    guestsDone: 0, guestsFailed: 0 };
  const served = new Map();
  const captureLagMs = [];
  const placeToServeMs = [];
  const lineWaitMs = [];
  const clients = [];
  const client = (name, localAddress) => { const c = new Client(base, metrics, { name, localAddress }); clients.push(c); return c; };
  const expectOk = (result, what) => {
    if (result.status >= 200 && result.status < 300) return result.data;
    throw Object.assign(new Error(`${what} failed: ${result.status} ${result.error?.code ?? ''}`), { result });
  };
  let lastCall = false;
  let finished = false;

  // ---- Staff ------------------------------------------------------------------------------------------------------
  const password = `load-${randomUUID()}`;
  let ownerClient = null;
  const staffClient = async (name, role, staffId) => {
    const device = client(name, '127.0.0.1');
    if (options.auth === 'accounts') {
      const email = `${name}-${runId}@load.test`;
      expectOk(await device.post('/api/signup', { email, password, name, adult: true }), `${name} sign-up`);
      expectOk(await ownerClient.post('/api/staff/grant', { email, role }), `grant ${name}`);
      device.token = expectOk(await device.post('/api/session', { role, venueId }), `${name} session`).token;
    } else {
      device.token = expectOk(await device.post('/api/session', { role, staffId }), `${name} session`).token;
    }
    return device;
  };
  if (options.auth === 'accounts') {
    ownerClient = client('owner', '127.0.0.1');
    expectOk(await ownerClient.post('/api/login', { username: options.owner.username, password: options.owner.password }), 'owner sign-in');
    ownerClient.token = expectOk(await ownerClient.post('/api/session', { role: 'manager', venueId }), 'owner session').token;
  }
  const manager = await staffClient('manager', 'manager', null);
  const bartenders = [];
  for (let i = 0; i < options.bartenders; i += 1) {
    const device = await staffClient(`bartender${i + 1}`, 'bartender', i % 2 ? 'bartender-b' : 'bartender-a');
    bartenders.push({ device, name: `bartender${i + 1}`, own: [], busy: false });
  }
  // Tabs are refused for a few hours after last call; put last call twelve hours away so the run is never inside that window.
  const hourNow = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  expectOk(await manager.post('/api/config', { tabCloseHour: (hourNow + 12) % 24 }), 'venue settings');
  const menu = expectOk(await manager.get('/api/menu'), 'menu');
  const orderable = menu.items.filter((item) => item.available && item.price > 0 && !item.requiredModifier);
  const prepOf = new Map(menu.items.map((item) => [item.id, item.prepSeconds]));
  const priceOf = new Map(menu.items.map((item) => [item.id, item.price]));
  log(`staff ready: ${bartenders.length} bartenders, manager, ${orderable.length} orderable drinks`);

  const prepMs = (itemId) => Math.max(150, ((prepOf.get(itemId) ?? 30) * 1000) / options.compression);
  // Guests mostly order the quick mixed drinks and cans (the menu's first tab), sometimes a cocktail.
  const popular = orderable.slice(0, 24);
  const drinkChoice = () => (random() < 0.8 ? pick(popular, random) : pick(orderable, random)).id;

  // ---- Background polling, as public/app.js does every 3.5 s while the screen is on ---------------------------------
  const poller = (device, role) => {
    let running = false;
    let stopped = false;
    const tick = async () => {
      if (running || stopped) return;
      running = true;
      try {
        const tasks = [device.get('/api/menu', { anonymous: role === 'customer' }), device.get('/api/orders'), device.get('/api/tabs')];
        if (role === 'manager') tasks.push(device.get('/api/dashboard'));
        return await Promise.all(tasks);
      } finally { running = false; }
    };
    const timer = setInterval(tick, options.pollMs);
    tick();
    return { tick, stop() { stopped = true; clearInterval(timer); } };
  };

  // ---- Bartenders ----------------------------------------------------------------------------------------------
  const make = async (bartender, order) => {
    let current = order;
    for (const line of current.items) {
      await sleep(prepMs(line.itemId));
      let result = await bartender.device.post(`/api/orders/${current.id}/prepare`, { version: current.version, itemId: line.id, prepared: true });
      if (result.status === 409) { current = expectOk(await bartender.device.get(`/api/orders/${current.id}`), 'reload'); result = await bartender.device.post(`/api/orders/${current.id}/prepare`, { version: current.version, itemId: line.id, prepared: true }); }
      current = expectOk(result, 'prepare');
    }
    current = expectOk(await bartender.device.post(`/api/orders/${current.id}/serve`, { version: current.version, eligible: true }), 'serve');
    return current;
  };

  // Waits (by reading the order, as the bartender's screen would) until a capture whose answer was lost confirms or fails.
  const awaitCapture = async (device, id, startedAt) => {
    for (;;) {
      const result = await device.get(`/api/orders/${id}`);
      const state = result.data?.payment?.state;
      if (state === 'capture_confirmed') { captureLagMs.push(Date.now() - startedAt); return result.data; }
      if (['capture_failed', 'authorization_expired', 'voided'].includes(state)) return result.data;
      await sleep(1000);
    }
  };

  const pickup = async (bartender, entry) => {
    const look = await bartender.device.get(`/api/orders/${entry.orderId}`);
    if (look.status !== 200) return { failed: `lookup ${look.status}` };
    const order = look.data;
    if (order.payment.state !== 'authorization_confirmed' || order.ownerId) return { failed: `not claimable: ${order.payment.state}` };
    const body = { version: order.version, eligible: true, claimToken: entry.claimToken };
    const startedAt = Date.now();
    let winner = bartender;
    let result;
    const rival = bartenders.find((b) => b !== bartender);
    if (rival && random() < options.raceShare) {
      // Two bartenders scan the same guest at once: exactly one claim may win; the other must get a conflict.
      outcomes.claimRaces += 1;
      const [mine, theirs] = await Promise.all([bartender.device.post(`/api/orders/${order.id}/claim`, body), rival.device.post(`/api/orders/${order.id}/claim`, body)]);
      const wins = [mine, theirs].filter((r) => r.status === 200).length;
      if (wins > 1) outcomes.claimRaceDoubleWins += 1;
      if (wins === 1) outcomes.claimRaceSingleWins += 1;
      result = mine.status === 200 ? mine : theirs;
      winner = mine.status === 200 ? bartender : rival;
    } else {
      result = await bartender.device.post(`/api/orders/${order.id}/claim`, body);
    }
    if (result.status === 409 && result.error?.code === 'queue_capacity') return { requeue: true };
    if (result.status !== 200) return { failed: `claim ${result.status} ${result.error?.code}` };
    let claimed = result.data;
    if (claimed.payment.state === 'capture_confirmed') captureLagMs.push(Date.now() - startedAt);
    else if (['capture_requested', 'capture_outcome_unknown'].includes(claimed.payment.state)) {
      outcomes.captureUnknownAtClaim += 1;
      claimed = await awaitCapture(winner.device, claimed.id, startedAt);
    }
    if (claimed.payment.state !== 'capture_confirmed') { outcomes.roundsCaptureFailed += 1; return { failed: `capture ${claimed.payment.state}` }; }
    // Only a confirmed capture means "make the drinks" (AGENTS.md).
    const done = await make(winner, claimed);
    served.set(done.id, { total: done.money.total });
    return { served: done };
  };

  const ringTab = async (bartender, entry) => {
    let added = 0;
    for (const itemId of entry.items) {
      const result = await bartender.device.post(`/api/tabs/${entry.tabId}/drinks`, { itemId, idempotencyKey: randomUUID(), eligible: true }, { retry: true });
      if (result.status === 409 && result.error?.code === 'tab_limit') { outcomes.tabLimitHits += 1; return { added, limited: true }; }
      if (result.status !== 200) return { added, failed: `drink ${result.status} ${result.error?.code}` };
      added += 1; outcomes.tabDrinks += 1;
      // The tab exception: the drink is handed over now, inside the confirmed hold.
      await sleep(prepMs(itemId));
    }
    return { added };
  };

  const closeTab = async (bartender, entry) => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const tab = expectOk(await bartender.device.get(`/api/tabs/${entry.tabId}`), 'tab');
      if (['closed', 'released'].includes(tab.state)) return { tab };
      const result = await bartender.device.post(`/api/tabs/${entry.tabId}/close`, { version: tab.version, ...(entry.defaultTip && { defaultTip: true }) });
      if (result.status === 200) return { tab: result.data };
      if (result.status !== 409 || result.error?.code !== 'stale_version') return { failed: `close ${result.status} ${result.error?.code}` };
    }
    return { failed: 'close kept going stale' };
  };

  const bartenderLoop = async (bartender) => {
    while (!finished) {
      const entry = await bar.next(250);
      if (!entry) continue;
      bartender.busy = true;
      lineWaitMs.push(Date.now() - entry.joinedAt);
      try {
        const outcome = entry.type === 'pickup' ? await pickup(bartender, entry) : entry.type === 'tab-drinks' ? await ringTab(bartender, entry) : await closeTab(bartender, entry);
        if (outcome.requeue) { metrics.count('claim_queue_capacity_requeued'); bar.putBack(entry); await sleep(200); }
        else entry.resolve(outcome);
      } catch (error) {
        metrics.count('bartender_job_error');
        log(`${bartender.name}: ${error.message}`);
        entry.resolve({ failed: error.message });
      } finally { bartender.busy = false; }
    }
  };

  // ---- Guests --------------------------------------------------------------------------------------------------
  const placeRound = async (device, guest) => {
    const picks = new Map();
    const drinks = 1 + Math.floor(random() * 3);
    for (let i = 0; i < drinks; i += 1) { const id = drinkChoice(); picks.set(id, (picks.get(id) ?? 0) + 1); }
    const items = [...picks].map(([itemId, quantity]) => ({ itemId, quantity }));
    const tipBps = pick([0, 1800, 2000, 2000, 2000, 2500, 3000], random);
    const subtotal = items.reduce((sum, item) => sum + priceOf.get(item.itemId) * item.quantity, 0);
    const expectedTotal = subtotal + centsAtRate(subtotal, menu.config.taxBps) + centsAtRate(subtotal, tipBps) + menu.config.customerFee;
    // One key for this round: every retry (no answer, 5xx, or a full house) resends exactly the same request.
    const body = { items, tipBps, firstName: guest.firstName, lastName: guest.lastName, expectedTotal, payment: { method: 'simulated' }, idempotencyKey: randomUUID() };
    for (let attempt = 0; attempt < options.capacityRetries; attempt += 1) {
      const result = await device.post('/api/orders', body, { retry: true });
      if (result.status === 201) return result.data;
      if (result.status === 503 && result.error?.code === 'intake_capacity') {
        outcomes.intakeCapacity503 += 1;
        await sleep(Math.max(2000, night(between(2, 5, random))));
        continue;
      }
      throw Object.assign(new Error(`checkout ${result.status} ${result.error?.code}`), { result });
    }
    outcomes.roundsAbandonedCapacity += 1;
    return null;
  };

  const awaitAuthorization = async (device, order) => {
    let current = order;
    while (['authorization_requested', 'authorization_outcome_unknown'].includes(current.payment.state)) {
      await sleep(1000);
      current = expectOk(await device.get(`/api/orders/${current.id}`), 'order');
    }
    return current;
  };

  const roundVisit = async (device, guest) => {
    const placedAt = Date.now();
    let order = await placeRound(device, guest);
    if (!order) return;
    outcomes.roundsPlaced += 1;
    if (order.payment.state !== 'authorization_confirmed') { outcomes.authorizationUnknown += 1; order = await awaitAuthorization(device, order); }
    if (order.payment.state !== 'authorization_confirmed') { outcomes.roundsAuthFailed += 1; return; }
    if (random() < options.cancelShare) {
      await sleep(night(between(0.5, 2, random)));
      const result = await device.post(`/api/orders/${order.id}/cancel`, { version: order.version });
      if (result.status === 200) { outcomes.roundsCancelled += 1; return; }
      outcomes.cancelTooLate += 1;
    }
    await sleep(night(between(1, 4, random)));
    // Showing the pickup code: the guest's screen draws the QR (the bartender scans the claim token in it).
    await device.get(`/api/orders/${order.id}/qr`);
    const outcome = await bar.join({ type: 'pickup', orderId: order.id, claimToken: order.claimToken });
    if (outcome.served) {
      outcomes.roundsServed += 1;
      placeToServeMs.push(Date.now() - placedAt);
      if (random() < 0.5) await device.post(`/api/orders/${order.id}/confirm`, {});
    } else metrics.count(`round_not_served:${outcome.failed}`);
  };

  const tabNight = async (device, guest, visits) => {
    const body = { firstName: guest.firstName, lastName: guest.lastName, idempotencyKey: randomUUID(), payment: { method: 'simulated' } };
    let tab = null;
    for (let attempt = 0; attempt < options.capacityRetries && !tab; attempt += 1) {
      const result = await device.post('/api/tabs', body, { retry: true });
      if (result.status === 201) tab = result.data;
      else if (result.status === 503 && result.error?.code === 'intake_capacity') { outcomes.intakeCapacity503 += 1; await sleep(Math.max(2000, night(between(2, 5, random)))); }
      else throw Object.assign(new Error(`open tab ${result.status} ${result.error?.code}`), { result });
    }
    if (!tab) { outcomes.tabsAbandonedCapacity += 1; return; }
    while (tab.state === 'opening') { await sleep(1000); tab = expectOk(await device.get(`/api/tabs/${tab.id}`), 'tab'); }
    if (tab.state !== 'open') { metrics.count(`tab_not_opened:${tab.hold.state}`); return; }
    outcomes.tabsOpened += 1;
    await device.get(`/api/tabs/${tab.id}/qr`);
    // A few guests open a tab and never order on it: closing releases the hold.
    const drinksTonight = random() < 0.05 ? 0 : visits;
    for (let visit = 0; visit < drinksTonight && !lastCall; visit += 1) {
      await sleep(night(between(1, 3, random)));
      const items = Array.from({ length: 1 + Math.floor(random() * 2) }, drinkChoice);
      let outcome = await bar.join({ type: 'tab-drinks', tabId: tab.id, items });
      if (outcome.limited && random() < 0.6) {
        const current = expectOk(await device.get(`/api/tabs/${tab.id}`), 'tab');
        const raised = await device.post(`/api/tabs/${tab.id}/raise`, { amount: Math.min(50_000, current.hold.amount + 6000), idempotencyKey: randomUUID(), payment: { method: 'simulated' } }, { retry: true });
        if (raised.status === 200) {
          outcomes.tabRaises += 1;
          let after = raised.data;
          while (after.raise?.state === 'pending' || after.raise?.state === 'unknown') { await sleep(1000); after = expectOk(await device.get(`/api/tabs/${tab.id}`), 'tab'); }
          outcome = await bar.join({ type: 'tab-drinks', tabId: tab.id, items: items.slice(outcome.added) });
        }
      }
      if (outcome.limited) break;
      await sleep(night(between(15, 40, random)));
    }
    // Most guests pick a tip and ask to close; some walk out and the bartender closes at the auto-close tip.
    const walked = random() < 0.12;
    if (!walked) expectOk(await device.post(`/api/tabs/${tab.id}/tip`, { tipBps: pick([1800, 2000, 2000, 2500], random) }), 'tab tip');
    const closed = await bar.join({ type: 'tab-close', tabId: tab.id, defaultTip: walked });
    if (closed.failed) { metrics.count(`tab_close_failed:${closed.failed}`); return; }
    if (closed.tab.state === 'released') outcomes.tabsReleased += 1; else outcomes.tabsClosed += 1;
  };

  const guestNight = async (index) => {
    const device = client(`guest${index}`, `127.1.${Math.floor(index / 250)}.${(index % 250) + 1}`);
    const guest = { firstName: pick(firstNames, random), lastName: pick(lastNames, random) };
    const runsTab = random() < options.tabShare;
    const rounds = options.minRounds + Math.floor(random() * (options.maxRounds - options.minRounds + 1));
    const visits = 2 + Math.floor(random() * 3);
    try {
      if (options.auth === 'accounts') {
        expectOk(await device.post('/api/signup', { email: `guest${index}-${runId}@load.test`, password, name: guest.firstName, adult: true }), 'guest sign-up');
        device.token = expectOk(await device.post('/api/session', { role: 'customer', venueId }), 'guest session').token;
      } else {
        device.token = expectOk(await device.post('/api/session', { role: 'customer' }), 'guest session').token;
      }
      await device.get('/api/menu', { anonymous: true });
      // The phone is on (and polling) while the guest waits for a drink; it is in a pocket between rounds.
      if (runsTab) {
        const screen = poller(device, 'customer');
        try { await tabNight(device, guest, visits); } finally { screen.stop(); }
      } else {
        for (let round = 0; round < rounds && !lastCall; round += 1) {
          const screen = poller(device, 'customer');
          try { await roundVisit(device, guest); } finally { screen.stop(); }
          if (round < rounds - 1) await sleep(night(between(15, 45, random)));
        }
      }
      outcomes.guestsDone += 1;
    } catch (error) {
      outcomes.guestsFailed += 1;
      metrics.count(`guest_error:${error.message.slice(0, 60)}`);
      log(`guest${index}: ${error.message}`);
    }
  };

  // ---- Manager ---------------------------------------------------------------------------------------------------
  const refunded = new Set();
  const managerLoop = async () => {
    let lastReconcile = Date.now();
    while (!finished) {
      const started = Date.now();
      const [, orders] = await Promise.all([manager.get('/api/menu'), manager.get('/api/orders'), manager.get('/api/tabs'), manager.get('/api/dashboard')]);
      // Now and then a guest complains and the manager refunds part of a served round (keyed, so a retry is the same refund).
      for (const order of orders.data ?? []) {
        if (order.fulfillment !== 'served' || order.payment.state !== 'capture_confirmed' || refunded.has(order.id)) continue;
        refunded.add(order.id);
        if (random() >= options.refundShare) continue;
        const amount = Math.min(order.money.total, 300 + Math.floor(random() * 900));
        const result = await manager.post(`/api/orders/${order.id}/refund`, { version: order.version, amount, idempotencyKey: randomUUID() });
        if (result.status === 200) outcomes.refunds += 1; else metrics.count(`refund_failed:${result.status} ${result.error?.code}`);
      }
      if (Date.now() - lastReconcile > options.reconcileEveryMs) { lastReconcile = Date.now(); await manager.post('/api/reconcile', {}); }
      await sleep(Math.max(0, options.pollMs - (Date.now() - started)));
    }
  };

  // ---- Provider faults: a lost answer or an outage now and then, from the simulator's own fault injection --------------
  const faultKinds = [['capture', 'lose_response'], ['authorize', 'lose_response'], ['pos_sale', 'unavailable'], ['void', 'lose_response']];
  let faultTimer = null;
  if (options.faultEveryMs > 0) {
    let n = 0;
    faultTimer = setInterval(() => { const [kind, mode] = faultKinds[n++ % faultKinds.length]; server.fault(kind, mode); metrics.count(`fault_armed:${kind}:${mode}`); }, options.faultEveryMs);
  }

  // ---- Rate-limit probe: one stuck phone hammers /api/orders until it is told to wait, then waits as told ---------------
  const probe = async () => {
    const device = client('stuck-phone', '127.2.0.1');
    if (options.auth === 'accounts') {
      expectOk(await device.post('/api/signup', { email: `stuck-${runId}@load.test`, password, name: 'Stuck', adult: true }), 'probe sign-up');
      device.token = expectOk(await device.post('/api/session', { role: 'customer', venueId }), 'probe session').token;
    } else device.token = expectOk(await device.post('/api/session', { role: 'customer' }), 'probe session').token;
    let sent = 0, firstLimitedAt = null, retryAfter = null;
    const started = Date.now();
    await Promise.all(Array.from({ length: 8 }, async () => {
      while (firstLimitedAt === null && sent < options.rateLimit + 200) {
        sent += 1;
        const result = await device.call('GET', '/api/orders', undefined, { limitedRetries: 0 });
        if (result.status === 429 && firstLimitedAt === null) { firstLimitedAt = sent; retryAfter = Math.round((device.blockedUntil - Date.now()) / 1000); }
      }
    }));
    const burstMs = Date.now() - started;
    // The next call waits out Retry-After before sending, as the client honours it.
    const after = await device.get('/api/orders');
    return { requestsBeforeLimit: firstLimitedAt, burstMs, retryAfterSeconds: retryAfter, statusAfterWaiting: after.status, waitedSeconds: Math.round((Date.now() - started - burstMs) / 1000) };
  };

  // ---- Run -------------------------------------------------------------------------------------------------------
  const staffScreens = [...bartenders.map((b) => poller(b.device, 'bartender'))];
  const workers = bartenders.map(bartenderLoop);
  const managerRun = managerLoop();
  const arrivals = Array.from({ length: options.guests }, (_, i) => options.arrival(i, random));
  arrivals.sort((a, b) => a - b);
  const startedAt = Date.now();
  const lastCallTimer = setTimeout(() => { lastCall = true; log('last call: no new rounds or tab visits'); }, options.lastCallMs);
  const probeRun = options.probe ? sleep(options.probeAtMs).then(probe) : Promise.resolve(null);
  const progress = setInterval(() => log(`t+${Math.round((Date.now() - startedAt) / 1000)}s placed=${outcomes.roundsPlaced} served=${outcomes.roundsServed} tabs=${outcomes.tabsOpened}/${outcomes.tabsClosed + outcomes.tabsReleased} line=${bar.line.length} 503=${outcomes.intakeCapacity503} done=${outcomes.guestsDone + outcomes.guestsFailed}/${options.guests}`), 30_000);
  const guests = arrivals.map((at, index) => sleep(at).then(() => guestNight(index)));
  await Promise.all(guests);
  const probeResult = await probeRun;
  clearTimeout(lastCallTimer);
  clearInterval(faultTimer);
  log('all guests done; draining');
  while (bar.line.length || bartenders.some((b) => b.busy)) await sleep(250);
  const activeMs = Date.now() - startedAt;
  finished = true;
  clearInterval(progress);
  await Promise.all(workers);
  await managerRun;
  for (const screen of staffScreens) screen.stop();

  // Settle: the manager's reconcile forces the worker through anything still pending (a lost answer, a POS retry).
  let dashboard = null;
  for (let i = 0; i < 30; i += 1) {
    dashboard = expectOk(await manager.post('/api/reconcile', {}), 'reconcile');
    if (dashboard.metrics.uncertainPayments === 0 && dashboard.metrics.pendingPos === 0) break;
    await sleep(2000);
  }
  for (const c of clients) c.close();
  return { outcomes, served, captureLagMs, placeToServeMs, lineWaitMs, probe: probeResult, dashboard, activeMs, runId };
}
