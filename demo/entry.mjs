// Demo page shell: one fixed role per page, the real Rounds service running in the browser, simulated payments and Toast.
// Built by demo/build.mjs. Nothing here reaches a network, a payment provider or a POS.
// The memory-growth build: the fixed-heap one ran out of memory after a few dozen saves.
import initSqlJs from 'sql.js/dist/sql-asm-memory-growth.js';
import { installSqlJs, open } from './shims/sqlite.mjs';

const role = __DEMO_ROLE__;
const label = { customer: 'Guest', bartender: 'Bartender', manager: 'Manager' }[role];
const venueId = 'small-victories';
const serverStore = `rounds-demo-${role}-server-v1`;
const clientStore = `rounds-demo-${role}-v1`;
const guests = ['Maya Chen', 'Jordan Ellis', 'Priya Nair', 'Sam Okafor', 'Lena Brooks', 'Diego Ramos', 'Ava Kim', 'Theo Walsh', 'Nina Patel', 'Marcus Reed'];
// Mostly ordinary tips, with the odd big one so the bartender's list shows a big tip jumping ahead.
const tips = [1800, 2000, 2000, 3000, 1800, 2000, 2500];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One tab per demo page: two tabs would each save their own copy over the other's, and a reset would wait on the other tab.
// 'unchecked' means the browser could not say (no Web Locks, an error, or no answer in 3 s): the demo runs with a warning.
const ownsPage = await new Promise((resolve) => {
  setTimeout(() => resolve('unchecked'), 3000);
  try {
    if (!navigator.locks?.request) return resolve('unchecked');
    Promise.resolve(navigator.locks.request(`rounds-demo-${role}`, { ifAvailable: true }, (lock) => {
      resolve(Boolean(lock));
      return lock ? new Promise(() => {}) : undefined;
    })).catch(() => resolve('unchecked'));
  } catch { resolve('unchecked'); }
});
if (ownsPage === 'unchecked') {
  const warn = document.createElement('div');
  warn.className = 'demo-boot demo-warning';
  warn.setAttribute('role', 'status');
  warn.textContent = `This browser cannot check for other tabs. Keep the ${label.toLowerCase()} demo open in one tab only, or the tabs will overwrite each other’s saved data.`;
  document.body.prepend(warn);
}
if (!ownsPage) {
  const blocked = document.createElement('div');
  blocked.className = 'demo-boot';
  blocked.textContent = `The ${label.toLowerCase()} demo is already open in another tab. Use that tab, or close it and reload this one.`;
  document.body.prepend(blocked);
  await new Promise(() => {});
}

// IndexedDB may be missing in the viewer's frame; the demo then runs in memory and starts fresh on reload.
function idb() {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(serverStore, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('files');
      request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); };
      request.onerror = request.onblocked = () => resolve(null);
      // Never hang the boot screen on a storage that does not answer: run in memory instead.
      setTimeout(() => resolve(null), 4000);
    } catch { resolve(null); }
  });
}
const storeReady = idb();
async function loadSaved() {
  const db = await storeReady;
  if (!db) return new Map();
  return new Promise((resolve) => {
    const saved = new Map();
    const request = db.transaction('files').objectStore('files').openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return resolve(saved);
      saved.set(cursor.key, cursor.value);
      cursor.continue();
    };
    request.onerror = () => resolve(saved);
  });
}
let saveTimer = null;
// Writes every database and resolves once IndexedDB has committed, so a change survives an immediate reload.
async function saveNow() {
  clearTimeout(saveTimer);
  const db = await storeReady;
  if (!db) return;
  // Only databases that changed: exporting every database on every tick exhausted sql.js memory on an idle page.
  const changed = [...open].filter(([, database]) => database.dirty);
  if (!changed.length) return;
  try {
    await new Promise((resolve) => {
      const tx = db.transaction('files', 'readwrite');
      for (const [path, database] of changed) tx.objectStore('files').put(database.snapshot(), path);
      tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
    });
  } catch { /* Saving is a convenience; the demo keeps running in memory. */ }
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}

function deleteDb(name) {
  return new Promise((resolve) => {
    try {
      // Storage that never answers must not leave Reset hanging.
      setTimeout(resolve, 3000);
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    } catch { resolve(); }
  });
}

const boot = document.createElement('div');
boot.className = 'demo-boot';
boot.textContent = 'Starting the demo bar…';
document.body.prepend(boot);

const SQL = await initSqlJs();
const saved = await loadSaved();
installSqlJs(SQL, saved);
const { createDemoApi } = await import('./browser-api.mjs');
const api = createDemoApi();
const { service, sessions } = api;
const firstRun = !saved.has('rounds.sqlite');

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  const response = await api.handle(method, url.pathname, headers.get('X-Rounds-Session'), init.body);
  if (method === 'POST') await saveNow(); else scheduleSave();
  return response;
};

// Background recovery, as the server's worker does every two seconds.
let ticking = false;
setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try { await service.tick(); scheduleSave(); } catch { /* Persisted work stays queued. */ } finally { ticking = false; }
}, 2000);

// ---- Sample service, so the staff pages open mid-shift ----
const staff = (id) => ({ venueId, id, role: 'bartender' });
const manager = { venueId, id: 'manager-local', role: 'manager' };
// Sample guests mostly order from Popular, as the menu encourages, so tickets read like a real round.
const simpleItems = () => {
  const items = service.catalog(venueId).filter((item) => item.available && !item.requiredModifier);
  const usual = items.filter((item) => item.popular);
  return usual.length ? usual : items;
};
let guestIndex = Math.floor(Math.random() * guests.length);

// The walk-up guest's session is kept where the bar's demo scanner looks for a guest QR.
// Every sample order comes from its own walk-up guest, as in a real bar (one guest may only hold a few waiting rounds).
// Saved under the guest session key in this page's own store, which is where the demo scanner reads the QR from.
async function walkUpGuest() {
  const guest = sessions.create('customer');
  // Not awaited: a browser storage that never answers must not stop the demo from starting.
  import('../public/storage.js').then(({ write }) => write('session:customer', guest)).catch(() => {});
  return guest;
}

async function guestOrder(guest, tipBps = null) {
  const items = simpleItems();
  if (!items.length) throw new Error('No drinks are switched on. Turn one on in Menu availability, then try again.');
  const count = 1 + Math.floor(Math.random() * 3);
  const chosen = Array.from({ length: count }, (_, i) => items[(guestIndex * 7 + i * 5) % items.length]);
  const lines = [...new Map(chosen.map((item) => [item.id, { itemId: item.id, quantity: 1 }])).values()];
  const [firstName, lastName] = guests[guestIndex++ % guests.length].split(' ');
  return service.checkout(guest.actor, { items: lines, tipBps: tipBps ?? tips[guestIndex % tips.length], firstName, lastName, idempotencyKey: crypto.randomUUID() });
}

async function claimed(order, bartenderId) {
  const bartender = staff(bartenderId);
  await service.claim(bartender, order.id, { version: order.version, eligible: true, claimToken: order.claimToken });
  for (let i = 0; i < 5; i++) {
    const current = service.getOrder(bartender, order.id);
    if (current.payment.state === 'capture_confirmed') return current;
    await service.tick({ force: true });
    await sleep(20);
  }
  return service.getOrder(bartender, order.id);
}

async function prepared(order, bartenderId, all = true) {
  let current = order;
  for (const line of all ? current.items : current.items.slice(0, 1)) {
    current = service.prepare(staff(bartenderId), order.id, { version: current.version, itemId: line.id, prepared: true });
  }
  return current;
}

async function served(order, bartenderId) {
  const ready = await prepared(await claimed(order, bartenderId), bartenderId);
  return service.serve(staff(bartenderId), order.id, { version: ready.version, eligible: true });
}

const waitingCount = () => service.listOrders(staff('bartender-a'))
  .filter((order) => order.payment.state === 'authorization_confirmed' && !order.ownerId && !order.closedAt).length;

async function topUp(target) {
  while (waitingCount() < target) await guestOrder(await walkUpGuest());
}

async function seed() {
  if (role === 'customer') return;
  if (firstRun && role === 'bartender') {
    await prepared(await claimed(await guestOrder(sessions.create('customer')), 'bartender-a'), 'bartender-a', false);
  }
  if (firstRun && role === 'manager') {
    // The manager page shows the Toast route: menu imported from simulated Toast, sales closed out nightly.
    const { id } = await service.importMenu(manager);
    service.publishMenuImport(manager, id);
    for (const item of service.menuSource(manager).items) {
      if (!['Mixed drinks', 'Cocktails', 'Draft', 'Cans', 'Zero proof'].includes(item.category)) continue;
      try { service.setItemEnabled(manager, { itemId: item.itemId, enabled: true }); } catch { /* Blocked items stay off, with their reason. */ }
    }
    service.updateConfig(manager, { posRoute: 'toast_closeout', taxBps: 700, capacitySeconds: 3600 });
    const done = [];
    for (let i = 0; i < 6; i++) done.push(await served(await guestOrder(sessions.create('customer')), i % 2 ? 'bartender-b' : 'bartender-a'));
    const refundee = done[2];
    await service.refund(manager, refundee.id, { version: refundee.version, amount: refundee.items[0].unitPrice, idempotencyKey: crypto.randomUUID() });
    await prepared(await claimed(await guestOrder(sessions.create('customer')), 'bartender-b'), 'bartender-b', false);
  }
  await topUp(3);
  await saveNow();
}
try { await seed(); } catch (error) { console.error('Demo sample orders could not be added:', error); }

// ---- Demo strip ----
const strip = document.createElement('div');
strip.className = 'demo-strip';
strip.setAttribute('role', 'region');
strip.setAttribute('aria-label', 'Demo controls');
strip.innerHTML = `<p><strong>Rounds demo: ${label}</strong> <span>Simulated payments and Toast. Nothing is charged.</span></p>
  <div class="demo-actions">${role === 'customer' ? '' : '<button type="button" class="demo-btn" data-demo="order">New guest order</button><button type="button" class="demo-btn demo-gold" data-demo="big">Big-tip guest (30%)</button>'}
  <button type="button" class="demo-btn demo-quiet" data-demo="reset">Reset demo</button></div>
  <p class="demo-note" role="status" aria-live="polite"></p>`;
boot.replaceWith(strip);
const note = strip.querySelector('.demo-note');
let resetArmed = false;
strip.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-demo]');
  if (!button) return;
  if (['order', 'big'].includes(button.dataset.demo)) {
    button.disabled = true;
    try {
      const big = button.dataset.demo === 'big';
      const order = await guestOrder(await walkUpGuest(), big ? 3000 : 2000);
      await saveNow();
      note.textContent = big
        ? `${order.customerName ?? 'A guest'} just ordered with a 30% tip. Watch it go to the top of the waiting list, marked Big tip.`
        : `${order.customerName ?? 'A guest'} just ordered. It appears in the queue within a few seconds.`;
    } catch (error) {
      note.textContent = error.message ?? 'That order could not be placed.';
    } finally { button.disabled = false; }
  }
  if (button.dataset.demo === 'reset') {
    if (!resetArmed) {
      resetArmed = true;
      button.textContent = 'Tap again to reset';
      setTimeout(() => { resetArmed = false; button.textContent = 'Reset demo'; }, 4000);
      return;
    }
    clearTimeout(saveTimer);
    (await storeReady)?.close();
    await Promise.all([deleteDb(serverStore), deleteDb(clientStore)]);
    location.reload();
  }
});

await import('../public/app.js');
