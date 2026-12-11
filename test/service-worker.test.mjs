import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// public/sw.js in a stand-in worker scope: what a push shows and where tapping it goes.
function worker() {
  const handlers = {};
  const shown = [];
  const opened = [];
  const self = {
    location: { origin: 'https://rounds.example' },
    addEventListener: (type, handler) => { handlers[type] = handler; },
    registration: { showNotification: async (title, options) => { shown.push({ title, ...options }); } },
    clients: { matchAll: async () => [], openWindow: async (url) => { opened.push(url); } },
  };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, URL, caches: {}, fetch: async () => ({}) });
  const run = async (type, event) => { const waits = []; handlers[type]({ ...event, waitUntil: (promise) => waits.push(promise) }); await Promise.all(waits); };
  return {
    shown, opened,
    push: (message) => run('push', { data: { json: () => message } }),
    click: (data) => run('notificationclick', { notification: { data, close() {} } }),
  };
}

test('a push only ever links to a page of this site, and order notices keep their own slot', async () => {
  const sw = worker();
  for (const url of ['/#orders', '//evil.example/x', '/\\evil.example/x', 'https://evil.example/', 'javascript:alert(1)', 42]) await sw.push({ title: 'T', url, tag: 'rounds-order' });
  assert.deepEqual(sw.shown.map((entry) => entry.data.url), ['/#orders', '/', '/', '/', '/', '/']);
  assert.ok(sw.shown.every((entry) => entry.tag === 'rounds-order'));
  await sw.push({ title: 'T', tag: 'something-else' });
  assert.equal(sw.shown.at(-1).tag, 'rounds-tab');
  // A notification shown by an older worker can still carry any address: tapping it stays on this site.
  await sw.click({ url: '//evil.example/x' });
  await sw.click({ url: '/?venue=oconnors#tab' });
  assert.deepEqual(sw.opened, ['https://rounds.example/', 'https://rounds.example/?venue=oconnors#tab']);
});

// User, 2026-12-11: "being made" and "ready" must feel different.
test('a browser notice for "being made" taps twice; "ready" buzzes long, buzzes again and stays until seen', async () => {
  const sw = worker();
  await sw.push({ title: 'Sam is making your order', url: '/#orders', tag: 'rounds-order', kind: 'claimed' });
  await sw.push({ title: 'Your drinks are ready', url: '/#orders', tag: 'rounds-order', kind: 'ready' });
  await sw.push({ title: 'Last call', url: '/#tab', tag: 'rounds-tab', kind: 'ready' });
  const [making, ready, tab] = JSON.parse(JSON.stringify(sw.shown)); // plain arrays: the worker ran in its own realm
  assert.deepEqual([making.vibrate, making.renotify, making.requireInteraction], [[40, 120, 40], true, undefined]);
  assert.deepEqual([ready.vibrate, ready.renotify, ready.requireInteraction], [[250, 120, 250, 120, 500], true, true]);
  assert.equal(tab.vibrate, undefined, 'only order notices take an order pattern');
});
