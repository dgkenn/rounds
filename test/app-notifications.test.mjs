import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http2';
import { createECDH, generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RoundsService } from '../src/domain.mjs';
import { ApnsClient, apnsJwt, apnsSettings, deviceGone, isDeviceToken, worthRetry } from '../src/apns.mjs';
import { createApplication } from '../src/server.mjs';

// The iPhone app's notifications: docs/superpowers/specs/2026-12-10-iphone-native-features-design.md.
const venueId = 'oconnors';
const guest = { venueId, id: 'guest-a', role: 'customer' };
const otherGuest = { venueId, id: 'guest-b', role: 'customer' };
const bartender = { venueId, id: 'bartender-a', role: 'bartender' };
const manager = { venueId, id: 'manager-a', role: 'manager' };
const code = (expected) => (error) => error.code === expected;
const token = (n) => n.toString(16).padStart(2, '0').repeat(32);
const order = (changes = {}) => ({ items: [{ itemId: 'm0', quantity: 1 }], tipBps: 2000, customerName: 'Jamie Test', idempotencyKey: randomUUID(), ...changes });
const settle = () => new Promise((resolve) => setImmediate(resolve));

// A stand-in for Apple: records each send, answers with the status queued for that device (200 by default).
function fakeApns() {
  const sent = [];
  const answers = new Map();
  return { sent, answers, closed: 0,
    async send(device, payload, options) { sent.push({ device, payload, options }); return answers.get(device)?.shift?.() ?? { status: 200, reason: '' }; },
    close() { this.closed += 1; } };
}

function setup(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-notices-'));
  const apns = options.apns === undefined ? fakeApns() : options.apns;
  const service = new RoundsService({ dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite'), ...(apns && { apns }),
    ...(options.staff && { staff: options.staff }), ...(options.push && { push: options.push }) });
  t.after(() => { service.close(); rmSync(folder, { recursive: true, force: true }); });
  return { service, apns, dbPath: join(folder, 'app.sqlite'), providerPath: join(folder, 'provider.sqlite') };
}

// Direct changes to the outbox stand in for time passing (the service has no clock option).
function outbox(dbPath, sql, ...params) {
  const db = new DatabaseSync(dbPath);
  try { return db.prepare(sql).all(...params).map((row) => ({ ...row })); } finally { db.close(); }
}

async function flushed(service) { await settle(); await service.flushNotices(); }

test('device tokens: validated, bound to the person who signed in last, five per person, forgotten with the account', async (t) => {
  const { service, apns } = setup(t);
  assert.ok(isDeviceToken(token(1)));
  assert.ok(!isDeviceToken('abc'));
  assert.ok(!isDeviceToken(`${token(1)}z`));
  assert.throws(() => service.registerAppDevice(guest, { token: 'not-hex' }), code('invalid_device'));
  assert.throws(() => service.registerAppDevice({ venueId, id: 'x', role: 'owner' }, { token: token(1) }));
  assert.deepEqual(service.registerAppDevice(guest, { token: token(1).toUpperCase() }), { registered: true });
  // The same phone signed in as someone else: the token moves, so the first guest's notices stop reaching it.
  service.registerAppDevice(otherGuest, { token: token(1) });
  const placed = await service.checkout(guest, order());
  await service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  await flushed(service);
  assert.deepEqual(apns.sent, [], 'the first guest’s order reaches no phone now');
  const theirs = await service.checkout(otherGuest, order());
  await service.claim(bartender, theirs.id, { version: theirs.version, eligible: true, claimToken: theirs.claimToken });
  await flushed(service);
  assert.deepEqual(apns.sent.map((entry) => [entry.device, entry.payload.kind]), [[token(1), 'claimed']]);
  for (let n = 2; n <= 8; n += 1) service.registerAppDevice(guest, { token: token(n) });
  // A guest can't unbind someone else's phone.
  assert.deepEqual(service.unregisterAppDevice(guest, { token: token(1) }), { removed: 0 });
  assert.deepEqual(service.unregisterAppDevice(otherGuest, { token: token(1) }), { removed: 1 });
  assert.deepEqual(service.forgetPerson('guest-a'), { pushSubscriptions: 0, appDevices: 5 });
});

test('without APNs the app is told notifications are off and registration is refused', (t) => {
  const { service } = setup(t, { apns: null });
  assert.deepEqual(service.pushOptions(), { web: false, app: false });
  assert.throws(() => service.registerAppDevice(guest, { token: token(1) }), code('push_unavailable'));
});

test('a guest hears "bartender has your order" and "ready" for their own order only; bartenders hear about new orders', async (t) => {
  const { service, apns } = setup(t);
  service.registerAppDevice(guest, { token: token(1) });
  service.registerAppDevice(otherGuest, { token: token(2) });
  service.registerAppDevice(bartender, { token: token(3) });
  service.registerAppDevice(manager, { token: token(4) });
  service.registerAppDevice({ venueId: 'other-bar', id: 'bartender-b', role: 'bartender' }, { token: token(5) });

  const placed = await service.checkout(guest, order());
  await flushed(service);
  assert.deepEqual(apns.sent.map((entry) => entry.device), [token(3)], 'only this bar’s bartender hears about a new order');
  const fresh = apns.sent[0].payload;
  assert.equal(fresh.aps.alert.title, 'New order waiting');
  // Rule change (2026-12-12, user): the code word is gone; an order is its color and number ("Green 12").
  assert.match(fresh.aps.alert.body, new RegExp(`^\\w+ ${placed.number}: 1 drink\\.$`));
  assert.ok(!fresh.aps.alert.body.toLowerCase().includes(String(placed.word).toLowerCase()), 'the code word is not in the notice');
  assert.equal(fresh.aps.badge, 1);
  assert.doesNotMatch(JSON.stringify(fresh), /Jamie|Test/, 'no guest names in a bartender notice');
  assert.equal(apns.sent[0].options.collapseId, placed.id);

  apns.sent.length = 0;
  const claimed = await service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  await flushed(service);
  assert.deepEqual(apns.sent.map((entry) => [entry.device, entry.payload.kind]), [[token(1), 'claimed']]);
  // Rule changes (2026-12-11, user): the guest is told which bartender has the order, and that it is being made, with
  // its own sound; "ready" sounds different.
  assert.equal(apns.sent[0].payload.aps.alert.title, 'Bartender A is making your order');
  assert.equal(apns.sent[0].payload.aps.sound, 'making.wav');
  assert.equal(apns.sent[0].payload.url, '/#orders');

  apns.sent.length = 0;
  const ready = await service.prepare(bartender, placed.id, { version: claimed.version, itemId: claimed.items[0].id, prepared: true });
  await flushed(service);
  assert.deepEqual(apns.sent.map((entry) => [entry.device, entry.payload.kind]), [[token(1), 'ready']]);
  assert.equal(apns.sent[0].payload.aps.alert.title, 'Your drinks are ready');
  assert.equal(apns.sent[0].payload.aps.sound, 'ready.wav');
  assert.equal(apns.sent[0].payload.aps.badge, 1);

  apns.sent.length = 0;
  await service.serve(bartender, placed.id, { version: ready.version, eligible: true });
  await flushed(service);
  assert.deepEqual(apns.sent, [], 'hand-off is shown on the spot; no notice');
});

test('a refused change queues nothing (the notice is written in the same transaction)', async (t) => {
  const { service, apns } = setup(t);
  service.registerAppDevice(guest, { token: token(1) });
  const placed = await service.checkout(guest, order());
  await flushed(service);
  await assert.rejects(service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: 'wrong' }), code('invalid_claim_token'));
  await assert.rejects(service.claim(bartender, placed.id, { version: placed.version + 5, eligible: true }), code('stale_version'));
  await flushed(service);
  assert.deepEqual(apns.sent.filter((entry) => entry.device === token(1)), []);
});

test('Apple unreachable: retried later; device gone: deleted; expired notices are dropped', async (t) => {
  const { service, apns, dbPath } = setup(t);
  service.registerAppDevice(guest, { token: token(1) });
  service.registerAppDevice(bartender, { token: token(3) });
  service.registerAppDevice({ ...bartender, id: 'bartender-b' }, { token: token(6) });
  apns.answers.set(token(3), [{ status: 0, reason: 'unreachable' }]);
  apns.answers.set(token(6), [{ status: 410, reason: 'Unregistered' }]);
  await service.checkout(guest, order());
  await flushed(service);
  assert.equal(apns.sent.length, 2);
  // The gone device is removed: the next order doesn't try it.
  await flushed(service);
  assert.equal(apns.sent.length, 2, 'the retry waits for its back-off');
  assert.ok(worthRetry({ status: 503 }) && worthRetry({ status: 429 }) && !worthRetry({ status: 200 }));
  assert.ok(deviceGone({ status: 410 }) && deviceGone({ status: 400, reason: 'BadDeviceToken' }) && !deviceGone({ status: 400, reason: 'PayloadTooLarge' }));
  assert.deepEqual(outbox(dbPath, 'SELECT target, attempts FROM notice_outbox'), [{ target: token(3), attempts: 1 }]);
  assert.deepEqual(outbox(dbPath, 'SELECT token FROM apns_devices WHERE token = ?', token(6)), [], 'the gone device is forgotten');
  // The back-off passes: the same notice goes again, and only to the device that missed it.
  outbox(dbPath, 'UPDATE notice_outbox SET next_attempt_at = 0');
  await service.flushNotices();
  assert.deepEqual(apns.sent.slice(2).map((entry) => [entry.device, entry.payload.kind]), [[token(3), 'new-order']]);
  assert.deepEqual(outbox(dbPath, 'SELECT * FROM notice_outbox'), []);
  // A notice past its 15 minutes is dropped unsent.
  apns.answers.set(token(3), [{ status: 0, reason: 'unreachable' }]);
  await service.checkout(otherGuest, order());
  await flushed(service);
  outbox(dbPath, 'UPDATE notice_outbox SET next_attempt_at = 0, expires_at = 1');
  const before = apns.sent.length;
  await service.flushNotices();
  assert.equal(apns.sent.length, before);
  assert.deepEqual(outbox(dbPath, 'SELECT * FROM notice_outbox'), []);
});

test('a phone that changes hands drops the notices queued for the last person', async (t) => {
  const { service, apns, dbPath } = setup(t);
  const pending = (device) => outbox(dbPath, `SELECT id FROM notice_outbox WHERE transport = 'apns' AND target = ?`, device).length;
  service.registerAppDevice(guest, { token: token(1) });
  service.registerAppDevice(guest, { token: token(2) });
  apns.answers.set(token(1), [{ status: 0, reason: 'unreachable' }]);
  apns.answers.set(token(2), [{ status: 0, reason: 'unreachable' }]);
  const placed = await service.checkout(guest, order());
  await service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  await flushed(service);
  assert.equal(pending(token(1)), 1, 'Apple was unreachable, so the notice waits for a retry');
  assert.equal(pending(token(2)), 1);
  // Signed in again by the same guest: nothing changes hands, the retry stays.
  service.registerAppDevice(guest, { token: token(1) });
  assert.equal(pending(token(1)), 1);
  // Another guest signs in on phone 1; the first guest signs out on phone 2. Neither retry may carry the pickup code.
  service.registerAppDevice(otherGuest, { token: token(1) });
  service.unregisterAppDevice(guest, { token: token(2) });
  assert.equal(pending(token(1)), 0);
  assert.equal(pending(token(2)), 0);
});

test('removed staff and phones signed out everywhere stop hearing about orders', async (t) => {
  const staffed = new Set(['bartender-a', 'bartender-b']);
  const { service, apns, dbPath } = setup(t, { staff: { isBartender: (venue, id) => venue === venueId && staffed.has(id) } });
  service.registerAppDevice(bartender, { token: token(1) });
  service.registerAppDevice({ ...bartender, id: 'bartender-b' }, { token: token(2) });
  service.registerAppDevice(guest, { token: token(3) });
  service.registerAppDevice(guest, { token: token(4) });
  staffed.delete('bartender-a');
  await service.checkout(otherGuest, order());
  await flushed(service);
  assert.deepEqual(apns.sent.map((entry) => entry.device), [token(2)], 'only current staff hear about the new order');
  // "Sign out other devices" (a lost phone): every app device of that person is forgotten, with anything still queued for it.
  apns.answers.set(token(3), [{ status: 0, reason: 'unreachable' }]);
  const placed = await service.checkout(guest, order());
  await service.claim({ ...bartender, id: 'bartender-b' }, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  await flushed(service);
  assert.equal(outbox(dbPath, `SELECT id FROM notice_outbox WHERE target = ?`, token(3)).length, 1);
  assert.deepEqual(service.forgetAppDevices('guest-a'), { appDevices: 2, pushSubscriptions: 0 });
  assert.equal(outbox(dbPath, `SELECT id FROM notice_outbox WHERE target IN (?, ?)`, token(3), token(4)).length, 0);
  assert.deepEqual(service.forgetAppDevices('guest-a', { venueId: 'other-bar' }), { appDevices: 0, pushSubscriptions: 0 });
});

test('a declined refund does not repeat "your bartender has your order"', async (t) => {
  const { service, apns, providerPath } = setup(t);
  service.registerAppDevice(guest, { token: token(1) });
  const placed = await service.checkout(guest, order());
  const captured = await service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
  await flushed(service);
  assert.deepEqual(apns.sent.map((entry) => entry.payload.kind), ['claimed']);
  const control = new DatabaseSync(providerPath);
  control.prepare('UPDATE payments SET refunded = amount WHERE id = ?').run(service.getOrder(manager, placed.id).payment.providerId);
  control.close();
  await assert.rejects(async () => service.refund(manager, placed.id, { version: captured.version, amount: 100, idempotencyKey: randomUUID() }),
    code('refund_declined'));
  await flushed(service);
  assert.deepEqual(apns.sent.map((entry) => entry.payload.kind), ['claimed']);
});

test('browser notices: a browser that changes hands, a deleted account and "sign out other devices" leave nothing queued', async (t) => {
  // The push service is unreachable, so every browser notice waits in the outbox for a retry.
  const push = { fetchImpl: async () => { throw new Error('offline'); }, subject: 'https://rounds.example' };
  const { service, dbPath } = setup(t, { apns: null, push });
  const keys = () => ({ p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') });
  const browser = (name) => `https://fcm.googleapis.com/fcm/send/${name}`;
  const queued = (endpoint) => outbox(dbPath, `SELECT id FROM notice_outbox WHERE transport = 'web' AND target = ?`, endpoint).length;
  const claimOne = async (who) => {
    const placed = await service.checkout(who, order());
    await service.claim(bartender, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
    await flushed(service);
  };
  service.subscribePush(guest, { endpoint: browser('shared'), keys: keys() });
  service.subscribePush(guest, { endpoint: browser('laptop'), keys: keys() });
  await claimOne(guest);
  assert.equal(queued(browser('shared')), 1);
  // The same guest again: nothing changes hands.
  service.subscribePush(guest, { endpoint: browser('shared'), keys: keys() });
  assert.equal(queued(browser('shared')), 1);
  // Someone else turns on notices in that browser: the first guest's queued notice must not reach them.
  service.subscribePush(otherGuest, { endpoint: browser('shared'), keys: keys() });
  assert.equal(queued(browser('shared')), 0);
  // "Sign out other devices" forgets the guest's browsers too, with what is queued for them.
  assert.equal(queued(browser('laptop')), 1);
  assert.deepEqual(service.forgetAppDevices('guest-a'), { appDevices: 0, pushSubscriptions: 1 });
  assert.equal(queued(browser('laptop')), 0);
  // Deleting an account drops what is queued for its browsers.
  await claimOne(otherGuest);
  assert.equal(queued(browser('shared')), 1);
  assert.deepEqual(service.forgetPerson('guest-b'), { pushSubscriptions: 1, appDevices: 0 });
  assert.equal(queued(browser('shared')), 0);
});

test('closing a tab tells the guest the total charged', async (t) => {
  const { service, apns } = setup(t);
  const hour = (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;
  service.updateConfig(manager, { tabCloseHour: hour });
  service.registerAppDevice(guest, { token: token(1) });
  const tab = await service.openTab(guest, { firstName: 'Maya', lastName: 'Chen', idempotencyKey: randomUUID() });
  service.addTabLine(bartender, tab.id, { itemId: 'common0', idempotencyKey: randomUUID(), eligible: true });
  service.requestTabClose(guest, tab.id, { tipBps: 2000 });
  const current = service.getTab(bartender, tab.id);
  const closed = await service.closeTab(bartender, tab.id, { version: current.version });
  await flushed(service);
  const notices = apns.sent.filter((entry) => entry.device === token(1));
  assert.deepEqual(notices.map((entry) => entry.payload.kind), ['tab-closed']);
  assert.equal(notices[0].payload.aps.alert.body, `$${(closed.order.total / 100).toFixed(2)} charged to your card. Thanks for coming in.`);
});

test('ApnsClient: ES256 provider token, topic, path, expiry and Apple’s answers over HTTP/2', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const settings = apnsSettings({ APNS_KEY_ID: 'ABCDE12345', APPLE_TEAM_ID: 'TEAM123456', APNS_PRIVATE_KEY: pem });
  assert.equal(settings.topic, 'com.roundsdrinks.app');
  // The key may be pasted with escaped newlines or as the bare base64 body.
  assert.ok(apnsSettings({ APNS_KEY_ID: 'ABCDE12345', APPLE_TEAM_ID: 'TEAM123456', APNS_PRIVATE_KEY: pem.replace(/\n/g, '\\n') }).privateKey);
  assert.ok(apnsSettings({ APNS_KEY_ID: 'ABCDE12345', APPLE_TEAM_ID: 'TEAM123456', APNS_PRIVATE_KEY: pem.split('\n').filter((line) => line && !line.startsWith('-----')).join('') }).privateKey);
  const bad = apnsSettings({ APNS_KEY_ID: 'short', APPLE_TEAM_ID: 'TEAM123456', APNS_PRIVATE_KEY: 'secret-looking-value' });
  assert.equal(bad.problems.length, 2);
  assert.doesNotMatch(JSON.stringify(bad), /secret-looking-value/);
  assert.equal(apnsSettings({}), null);

  const requests = [];
  const server = createServer();
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => { body += chunk; });
    stream.on('end', () => {
      requests.push({ headers, body });
      const device = headers[':path'].split('/').pop();
      if (device === token(9)) { stream.respond({ ':status': 410 }); stream.end(JSON.stringify({ reason: 'Unregistered' })); return; }
      stream.respond({ ':status': 200, 'apns-id': randomUUID() });
      stream.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const now = 1_800_000_000_000;
  const client = new ApnsClient(settings, { origin: `http://127.0.0.1:${server.address().port}`, now: () => now });
  t.after(() => { client.close(); server.close(); });

  assert.deepEqual(await client.send(token(1), { aps: { alert: { title: 'Hi', body: 'There' } } }, { collapseId: 'order-1' }), { status: 200, reason: '' });
  assert.deepEqual(await client.send(token(9), { aps: {} }), { status: 410, reason: 'Unregistered' });
  assert.deepEqual(await client.send('nope', { aps: {} }), { status: 400, reason: 'BadDeviceToken' });
  assert.equal(requests.length, 2);
  const [first] = requests;
  assert.equal(first.headers[':method'], 'POST');
  assert.equal(first.headers[':path'], `/3/device/${token(1)}`);
  assert.equal(first.headers['apns-topic'], 'com.roundsdrinks.app');
  assert.equal(first.headers['apns-push-type'], 'alert');
  assert.equal(first.headers['apns-collapse-id'], 'order-1');
  assert.equal(first.headers['apns-expiration'], String(now / 1000 + 900));
  assert.deepEqual(JSON.parse(first.body), { aps: { alert: { title: 'Hi', body: 'There' } } });
  const jwt = first.headers.authorization.replace(/^bearer /, '');
  // ES256 signatures are randomized: compare the signed part, then verify the signature.
  assert.equal(jwt.split('.').slice(0, 2).join('.'), apnsJwt(settings, now).split('.').slice(0, 2).join('.'));
  const [head, claims, signature] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'ABCDE12345' });
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), { iss: 'TEAM123456', iat: now / 1000 });
  assert.ok(verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  // One provider token is reused across sends (Apple throttles refreshing it).
  assert.equal(requests[1].headers.authorization, first.headers.authorization);
});

test('HTTP: app devices register through the API; the app-links file lists the app', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-notices-http-'));
  const apns = fakeApns();
  const app = await createApplication({ dataDir: folder, workerInterval: 0, apns, appLinks: { teamId: 'TEAM123456', bundleId: 'com.roundsdrinks.app' } });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); rmSync(folder, { recursive: true, force: true }); });
  const links = await fetch(`${url}/.well-known/apple-app-site-association`);
  assert.equal(links.status, 200);
  assert.match(links.headers.get('content-type'), /^application\/json/);
  const file = await links.json();
  assert.deepEqual(file.applinks.details[0].appIDs, ['TEAM123456.com.roundsdrinks.app']);
  assert.deepEqual(file.applinks.details[0].components.at(-1), { '/': '/*' });
  for (const kept of ['/auth/*', '/api/*', '/privacy', '/support']) {
    assert.ok(file.applinks.details[0].components.some((rule) => rule['/'] === kept && rule.exclude === true), `${kept} stays in the browser`);
  }
  assert.deepEqual(file.webcredentials.apps, ['TEAM123456.com.roundsdrinks.app']);

  // Local mode: the guest session comes from /api/session as in the other HTTP tests.
  const session = await (await fetch(`${url}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: 'customer' }) })).json();
  const auth = { 'Content-Type': 'application/json', 'X-Rounds-Session': session.data.token };
  const key = await (await fetch(`${url}/api/push/key`, { headers: auth })).json();
  assert.equal(key.data.app, true);
  const registered = await fetch(`${url}/api/push/app`, { method: 'POST', headers: auth, body: JSON.stringify({ token: token(7) }) });
  assert.equal(registered.status, 200);
  const bad = await fetch(`${url}/api/push/app`, { method: 'POST', headers: auth, body: JSON.stringify({ token: 'x' }) });
  assert.equal(bad.status, 422);
  const removed = await (await fetch(`${url}/api/push/app/remove`, { method: 'POST', headers: auth, body: JSON.stringify({ token: token(7) }) })).json();
  assert.deepEqual(removed.data, { removed: 1 });

  // No team ID: no file.
  const plain = await createApplication({ dataDir: join(folder, 'plain'), workerInterval: 0 });
  const plainUrl = await plain.listen(0);
  t.after(() => plain.close());
  assert.equal((await fetch(`${plainUrl}/.well-known/apple-app-site-association`)).status, 404);
  await assert.rejects(createApplication({ dataDir: join(folder, 'bad'), workerInterval: 0, appLinks: { teamId: 'nope', bundleId: 'com.roundsdrinks.app' } }));
});

test('the claim notice names the bartender by first name; the owner account and unknown ids stay "Your bartender"', async (t) => {
  const people = [{ id: 'owner', name: 'Owner', role: 'manager' }, { id: 'user-sam', name: '  Samantha  Rivera ', role: 'bartender' },
    { id: 'user-owner-bartends', name: 'Owner', role: 'bartender' }];
  const staff = { isBartender: (venue, id) => venue === venueId && ['user-sam', 'owner', 'user-ghost'].includes(id),
    directory: (venue) => (venue === venueId ? people : []) };
  const { service, apns } = setup(t, { staff });
  service.registerAppDevice(guest, { token: token(1) });
  const titleFor = async (bartenderId) => {
    apns.sent.length = 0;
    const placed = await service.checkout(guest, order());
    await service.claim({ venueId, id: bartenderId, role: 'bartender' }, placed.id, { version: placed.version, eligible: true, claimToken: placed.claimToken });
    await flushed(service);
    const view = service.listOrders(guest).find((entry) => entry.id === placed.id);
    return [apns.sent.find((entry) => entry.payload.kind === 'claimed')?.payload.aps.alert.title, view.bartenderName ?? null];
  };
  assert.deepEqual(await titleFor('user-sam'), ['Samantha is making your order', 'Samantha']);
  assert.deepEqual(await titleFor('owner'), ['Your bartender is making your order', null]);
  assert.deepEqual(await titleFor('user-ghost'), ['Your bartender is making your order', null]);
  // Staff screens keep the owner id and get no guest-facing name.
  const staffView = service.listOrders({ venueId, id: 'user-sam', role: 'bartender' })[0];
  assert.equal(staffView.bartenderName, undefined);
});
