import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';
import { RoundsService, pickupWords } from '../src/domain.mjs';

// Rate limits and abuse budgets (docs/THREAT_MODEL.md). Tests marked { todo: 'security finding N' } record a gap; the number
// matches the threat model. Hosted requests go through node:http so they can carry the public Host and X-Forwarded-For,
// the way Render's proxy delivers them. Nothing here leaves the loopback interface.

const owner = { username: 'owner-test', password: 'correct horse 42' };
const guestPassword = 'guest password 9';
const publicHost = 'rounds.test';
const farLastCall = () => (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date())) + 12) % 24;

async function start(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-limits-'));
  const app = await createApplication({ dataDir, workerInterval: 0, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) }, ...options });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  // from: the client address the proxy reports (X-Forwarded-For); only used when the app runs with a public host.
  function call(path, { body, cookie, token, from, method, headers: extra } = {}) {
    const headers = { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(token ? { 'X-Rounds-Session': token } : {}),
      ...(options.publicHost ? { Host: publicHost, 'X-Forwarded-For': from ?? '192.0.2.1' } : {}), ...extra };
    return new Promise((accept, reject) => {
      const request = httpRequest(url + path, { method: method ?? (body === undefined ? 'GET' : 'POST'), headers }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => {
          let parsed = text;
          try { parsed = JSON.parse(text); } catch { /* SVG, redirect or empty */ }
          accept({ status: response.statusCode, headers: response.headers, body: parsed });
        });
      });
      request.on('error', reject);
      request.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  // The hosted app names its cookie __Host-rounds_account (finding 13); the local app keeps rounds_account (plain http).
  const cookieOf = (result) => [].concat(result.headers['set-cookie'] ?? []).find((value) => /^(__Host-)?rounds_account=[^;]/.test(value))?.split(';')[0];
  const signUp = async (email, from) => {
    const result = await call('/api/signup', { body: { email, password: guestPassword, name: 'Guest', adult: true }, from });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return cookieOf(result);
  };
  const login = (username, password, from) => call('/api/login', { body: { username, password }, from });
  const session = async (cookie, role, from) => {
    const result = await call('/api/session', { cookie, body: { role }, from });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return { cookie, token: result.body.data.token, from };
  };
  return { app, call, cookieOf, signUp, login, session };
}

test('sign-in: ten wrong passwords lock that account only; other accounts on the same address still sign in', async (t) => {
  const { login, signUp } = await start(t);
  await signUp('victim@example.com');
  await signUp('neighbour@example.com');
  for (let attempt = 0; attempt < 10; attempt += 1) assert.equal((await login('victim@example.com', 'wrong password')).status, 401);
  const locked = await login('victim@example.com', guestPassword);
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error.code, 'SIGN_IN_LOCKED');
  assert.equal(locked.headers['retry-after'], '900');
  assert.equal((await login('neighbour@example.com', guestPassword)).status, 200);
});

test('sign-in (hosted): twenty wrong passwords lock the client address the proxy reports, not everyone behind the proxy', async (t) => {
  const { login, signUp } = await start(t, { publicHost });
  await signUp('guest@example.com', '198.51.100.7');
  for (let attempt = 0; attempt < 20; attempt += 1) assert.equal((await login(`nobody${attempt}@example.com`, 'wrong password', '203.0.113.9')).status, 401);
  assert.equal((await login('guest@example.com', guestPassword, '203.0.113.9')).status, 429);
  assert.equal((await login('guest@example.com', guestPassword, '198.51.100.7')).status, 200);
  // The proxy appends the real client address; a forged first entry does not change which address is counted.
  assert.equal((await login('guest@example.com', guestPassword, '198.51.100.7, 203.0.113.9')).status, 429);
});

// Finding 16: which forwarded entry is the client depends on the proxies in front of the app, which cannot be tested from here.
// The rule is a setting: how many proxies append to X-Forwarded-For, or one header that a trusted edge sets to the client address.
test('hosted: the client address rule can count more proxies, or read one trusted header instead', async (t) => {
  const wrong = (call, extra) => call('/api/login', { body: { username: `nobody${randomUUID()}@example.com`, password: 'wrong password' }, ...extra });
  const right = (call, extra) => call('/api/login', { body: { username: owner.username, password: owner.password }, ...extra });
  // Two proxies append: the client is the second entry from the end, whichever edge it came through.
  const twoHops = await start(t, { publicHost, clientAddress: { hops: 2 } });
  for (let attempt = 0; attempt < 20; attempt += 1) assert.equal((await wrong(twoHops.call, { from: `203.0.113.9, 10.0.0.${attempt % 3}` })).status, 401);
  assert.equal((await right(twoHops.call, { from: '203.0.113.9, 10.0.0.7' })).status, 429);
  assert.equal((await right(twoHops.call, { from: '198.51.100.7, 10.0.0.1' })).status, 200);
  // A forged entry in front does not move the count.
  assert.equal((await right(twoHops.call, { from: '198.51.100.99, 203.0.113.9, 10.0.0.1' })).status, 429);
  // A trusted edge header: X-Forwarded-For is ignored.
  const edge = await start(t, { publicHost, clientAddress: { header: 'true-client-ip' } });
  for (let attempt = 0; attempt < 20; attempt += 1) assert.equal((await wrong(edge.call, { from: `192.0.2.${attempt}`, headers: { 'True-Client-IP': '203.0.113.9' } })).status, 401);
  assert.equal((await right(edge.call, { from: '192.0.2.200', headers: { 'True-Client-IP': '203.0.113.9' } })).status, 429);
  assert.equal((await right(edge.call, { from: '203.0.113.9', headers: { 'True-Client-IP': '198.51.100.7' } })).status, 200);
  // Nonsense settings stop the server at start, rather than silently counting the wrong address.
  for (const clientAddress of [{ hops: 0 }, { hops: 1.5 }, { hops: 9 }, { header: 'x forwarded' }, { header: 'cookie' }, { hops: 2, header: 'true-client-ip' }]) {
    await assert.rejects(createApplication({ dataDir: join(tmpdir(), 'rounds-unused'), workerInterval: 0, publicHost, clientAddress,
      owner: { username: owner.username, passwordHash: await hashPassword(owner.password) } }), /client address/i, JSON.stringify(clientAddress));
  }
});

test('account-page password checks share the sign-in lockout', async (t) => {
  const { call, signUp } = await start(t);
  const cookie = await signUp('settings@example.com');
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await call('/api/account/password', { cookie, body: { current: 'wrong password', next: 'new password 1' } })).status, 403);
  }
  assert.equal((await call('/api/account/password', { cookie, body: { current: guestPassword, next: 'new password 1' } })).status, 429);
});

// Fix-all (2026-12-11): sign-in and the account pages count wrong passwords in one bucket per account, so a stolen
// cookie adds no guesses beyond the ten the sign-in page allows from one address.
test('wrong passwords at sign-in and on the account page share one count per account', async (t) => {
  const { call, signUp, login } = await start(t, { publicHost });
  const cookie = await signUp('shared@example.com', '198.51.100.7');
  for (let attempt = 0; attempt < 6; attempt += 1) assert.equal((await login('Shared@Example.com ', 'wrong guess', '203.0.113.9')).status, 401);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    assert.equal((await call('/api/account/password', { cookie, from: '203.0.113.9', body: { current: 'wrong guess', next: 'new password 1' } })).status, 403);
  }
  // Ten in all from that address: both doors are shut there, even with the right password.
  assert.equal((await login('shared@example.com', guestPassword, '203.0.113.9')).status, 429);
  assert.equal((await call('/api/account/password', { cookie, from: '203.0.113.9', body: { current: guestPassword, next: 'new password 1' } })).status, 429);
  // The owner, from their own address, still signs in.
  assert.equal((await login('shared@example.com', guestPassword, '198.51.100.7')).status, 200);
});

// Review of the fix-all round: the account pages counted a wrong password only after the slow hash check, so a burst of
// parallel guesses from a stolen cookie all got checked. They now count first, like sign-in.
test('a burst of parallel wrong passwords on the account page is held to the limit', async (t) => {
  const { call, signUp } = await start(t);
  const cookie = await signUp('burst@example.com');
  const answers = await Promise.all(Array.from({ length: 25 }, () =>
    call('/api/account/password', { cookie, body: { current: 'wrong password', next: 'new password 1' } })));
  const checked = answers.filter((answer) => answer.status === 403).length;
  assert.ok(checked <= 10, `${checked} of 25 parallel guesses were checked`);
  assert.equal(answers.filter((answer) => answer.status === 429).length, 25 - checked);
});

// Finding 4: a successful sign-in clears the address count, so an attacker who owns one account can reset it at will and
// spray guesses across every account from one address, held back only by the per-account limit.
test('signing in to an account you own does not reset the lock on your address', async (t) => {
  const { login, signUp } = await start(t);
  await signUp('attacker@example.com');
  const statuses = [];
  for (let round = 0; round < 3; round += 1) {
    for (let attempt = 0; attempt < 19; attempt += 1) statuses.push((await login(`target${round}-${attempt}@example.com`, 'guess guess')).status);
    await login('attacker@example.com', guestPassword);
  }
  assert.ok(statuses.includes(429), `57 wrong passwords from one address were all answered: ${[...new Set(statuses)]}`);
});

test('a bar full of guests signing in correctly from one Wi-Fi address is never locked out', async (t) => {
  const { login, signUp } = await start(t);
  await signUp('regular@example.com');
  await login('someone@example.com', 'one wrong guess');
  for (let attempt = 0; attempt < 30; attempt += 1) assert.equal((await login('regular@example.com', guestPassword)).status, 200, `sign-in ${attempt + 1}`);
});

// Finding 5: the per-account lock counts failures from anywhere, so anyone who knows the owner's username (or a staff
// member's email) can keep them signed out with ten requests every fifteen minutes.
test('wrong passwords from a stranger do not lock the owner out of their own device', async (t) => {
  const { login } = await start(t, { publicHost });
  for (let attempt = 0; attempt < 10; attempt += 1) assert.equal((await login(owner.username, 'wrong password', '203.0.113.9')).status, 401);
  assert.equal((await login(owner.username, owner.password, '198.51.100.7')).status, 200);
});

test('each working session has its own request budget, QR codes count against it, and session-less reads are not counted', async (t) => {
  const { call, signUp, session } = await start(t, { rateLimit: 6 });
  const ada = await session(await signUp('ada@example.com'), 'customer');
  const bo = await session(await signUp('bo@example.com'), 'customer');
  const placed = await call('/api/orders', { ...ada, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Ada', tipBps: 0, idempotencyKey: randomUUID() } });
  assert.equal(placed.status, 201, JSON.stringify(placed.body));
  for (let hit = 0; hit < 5; hit += 1) assert.notEqual((await call(`/api/orders/${placed.body.data.id}/qr`, ada)).status, 429);
  const limited = await call(`/api/orders/${placed.body.data.id}/qr`, ada);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '60');
  assert.equal((await call('/api/orders', bo)).status, 200);
  for (let hit = 0; hit < 10; hit += 1) assert.equal((await call('/api/bars')).status, 200);
});

test('demo sessions, sign-ups and session creation are counted per address and purpose', async (t) => {
  const { call } = await start(t, { rateLimit: 3, demo: true });
  for (let hit = 0; hit < 3; hit += 1) assert.equal((await call('/api/demo/session', { body: { role: 'customer' } })).status, 201);
  const limited = await call('/api/demo/session', { body: { role: 'customer' } });
  assert.equal(limited.status, 429);
  // Sign-in has its own bucket, so junk writes elsewhere cannot stop people signing in.
  assert.equal((await call('/api/login', { body: { username: owner.username, password: owner.password } })).status, 200);
});

test('sign-up: thirty new accounts an hour from one address', async (t) => {
  const { call } = await start(t);
  const made = await Promise.all(Array.from({ length: 30 }, (_, index) => call('/api/signup', { body: { email: `new${index}@example.com`, password: guestPassword, name: 'New', adult: true } })));
  assert.ok(made.every((result) => result.status === 200));
  const refused = await call('/api/signup', { body: { email: 'one-more@example.com', password: guestPassword, name: 'New', adult: true } });
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error.code, 'SIGN_UP_LOCKED');
  assert.equal(refused.headers['retry-after'], '3600');
});

// Finding 2: on the hosted server every client reaches the app through the proxy, so req.socket.remoteAddress is the proxy's
// address. Session-less writes (sign-in, sign-up, opening a role session, demo sessions) are bucketed by it, so one client
// spending the per-minute budget makes everyone else get 429 for the rest of the minute.
test('hosted: one client cannot spend everyone’s budget for opening a session', async (t) => {
  const { call, signUp } = await start(t, { publicHost, rateLimit: 5 });
  const victim = await signUp('victim@example.com', '198.51.100.7');
  for (let hit = 0; hit < 6; hit += 1) await call('/api/session', { body: { role: 'customer' }, from: '203.0.113.9' });
  const result = await call('/api/session', { cookie: victim, body: { role: 'customer' }, from: '198.51.100.7' });
  assert.equal(result.status, 201, `victim got ${result.status} ${JSON.stringify(result.body)}`);
});

// Finding 6: nothing limits how many payment authorizations one account (or one address) starts. Place-and-cancel loops, or
// fresh sessions, give a card tester as many attempts as the per-session request budget allows: 600 a minute per session.
test('one account cannot start an unlimited number of payment authorizations', async (t) => {
  const { call, signUp, session } = await start(t);
  const cookie = await signUp('tester@example.com');
  const statuses = [];
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const guest = await session(cookie, 'customer');
    const placed = await call('/api/orders', { ...guest, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Card Tester', tipBps: 0, idempotencyKey: randomUUID() } });
    statuses.push(placed.status);
    if (placed.status === 201) await call(`/api/orders/${placed.body.data.id}/cancel`, { ...guest, body: { version: placed.body.data.version } });
  }
  assert.ok(statuses.includes(429), `30 authorizations in a row were all started: ${[...new Set(statuses)]}`);
});

test('a guest holds at most three waiting rounds and one open tab', async (t) => {
  const { call, signUp, session } = await start(t);
  const ownerCookie = (await call('/api/login', { body: { username: owner.username, password: owner.password } })).headers['set-cookie'][0].split(';')[0];
  const manager = await session(ownerCookie, 'manager');
  assert.equal((await call('/api/config', { ...manager, body: { tabCloseHour: farLastCall() } })).status, 200);
  const guest = await session(await signUp('busy@example.com'), 'customer');
  const order = () => call('/api/orders', { ...guest, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Busy', tipBps: 0, idempotencyKey: randomUUID() } });
  for (let round = 0; round < 3; round += 1) assert.equal((await order()).status, 201);
  const fourth = await order();
  assert.equal(fourth.status, 409);
  assert.equal(fourth.body.error.code, 'too_many_waiting_orders');
  const tab = () => call('/api/tabs', { ...guest, body: { firstName: 'Busy', lastName: 'Guest', idempotencyKey: randomUUID() } });
  assert.equal((await tab()).status, 201);
  const second = await tab();
  assert.equal(second.status, 409);
  assert.equal(second.body.error.code, 'tab_already_open');
});

// Finding 7: pickup words are shared by every open round and tab at a venue, and each guest may hold three rounds and a tab.
// With forty words, ten throwaway accounts took every word and every other guest was refused with 503 for the 30-minute
// authorization window, again and again. Here enough accounts to hold every single word in the pool (spread over addresses,
// as a script would) still leave honest guests with a code: two pool words, unique among open codes.
test('throwaway accounts holding every single pickup word cannot stop the venue taking orders', async (t) => {
  const { call, signUp, session } = await start(t, { publicHost });
  const ownerCookie = (await call('/api/login', { body: { username: owner.username, password: owner.password } })).headers['set-cookie'][0].split(';')[0];
  const manager = await session(ownerCookie, 'manager');
  assert.equal((await call('/api/config', { ...manager, body: { tabCloseHour: farLastCall() } })).status, 200);
  const held = new Set();
  for (let account = 0; held.size < pickupWords.length; account += 1) {
    const from = `198.51.100.${10 + Math.floor(account / 20)}`;
    const guest = await session(await signUp(`squatter${account}@example.com`, from), 'customer', from);
    for (let round = 0; round < 3 && held.size < pickupWords.length; round += 1) {
      const placed = await call('/api/orders', { ...guest, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Squatter', tipBps: 0, idempotencyKey: randomUUID() } });
      assert.equal(placed.status, 201, JSON.stringify(placed.body));
      held.add(placed.body.data.word);
    }
    if (held.size < pickupWords.length) {
      const tab = await call('/api/tabs', { ...guest, body: { firstName: 'Squat', lastName: 'Ter', idempotencyKey: randomUUID() } });
      assert.equal(tab.status, 201, JSON.stringify(tab.body));
      held.add(tab.body.data.word);
    }
  }
  assert.deepEqual([...held].sort(), [...pickupWords].sort());
  const codes = new Set(held);
  for (let guestNumber = 0; guestNumber < 3; guestNumber += 1) {
    const honest = await session(await signUp(`honest${guestNumber}@example.com`, '203.0.113.50'), 'customer', '203.0.113.50');
    const result = await call('/api/orders', { ...honest, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Honest', tipBps: 2000, idempotencyKey: randomUUID() } });
    assert.equal(result.status, 201, `${result.status} ${JSON.stringify(result.body)}`);
    // Still easy to say: two different words from the same pool, and no other open round or tab has this code.
    const parts = result.body.data.word.split(' ');
    assert.equal(parts.length, 2, result.body.data.word);
    assert.ok(parts.every((part) => pickupWords.includes(part)) && parts[0] !== parts[1], result.body.data.word);
    assert.ok(!codes.has(result.body.data.word), `${result.body.data.word} is already in use`);
    codes.add(result.body.data.word);
  }
});

// Finding 8: every demo visitor shares one demo venue. One visitor's demo bartender can conjure sample patrons until every
// pickup word is taken (or the demo manager pauses ordering), and the demo stops working for everyone else. Sample patrons are
// now capped at twelve waiting at once; pausing and settings changes by a demo manager are still shared (documented, open).
test('one demo visitor cannot fill the shared demo with sample patrons', async (t) => {
  const { call } = await start(t, { demo: true });
  const bartender = (await call('/api/demo/session', { body: { role: 'bartender', staffId: 'bartender-a' } })).body.data.token;
  const statuses = [];
  for (let patron = 0; patron < pickupWords.length + 5; patron += 1) statuses.push((await call('/api/demo/patron', { token: bartender, body: {} })).status);
  assert.deepEqual(statuses.slice(0, 12), Array(12).fill(201));
  assert.ok(statuses.slice(12).every((status) => status === 409), `${[...new Set(statuses.slice(12))]}`);
  const waiting = (await call('/api/orders', { token: bartender })).body.data.filter((order) => order.customerId.startsWith('demo-patron-') && !order.ownerId && !order.closedAt);
  assert.equal(waiting.length, 12);
  const visitor = (await call('/api/demo/session', { body: { role: 'customer' } })).body.data.token;
  const result = await call('/api/orders', { token: visitor, body: { items: [{ itemId: 'm0', quantity: 1 }], customerName: 'Visitor', tipBps: 2000, idempotencyKey: randomUUID() } });
  assert.equal(result.status, 201, `${result.status} ${JSON.stringify(result.body)}`);
});

// Finding 9: /auth/google/start (and /auth/apple/start) is outside /api/, so no request budget applies, and every call stores
// a sign-in state row that is only swept when the server restarts.
test('starting a Google sign-in is rate limited', async (t) => {
  const { call } = await start(t, { rateLimit: 5, oauth: { google: { clientId: 'client-123.apps.googleusercontent.com', clientSecret: 'test-secret' }, apple: null,
    fetchImpl: async () => { throw new Error('no network in tests'); } } });
  const statuses = [];
  for (let hit = 0; hit < 12; hit += 1) statuses.push((await call('/auth/google/start')).status);
  assert.equal(statuses[0], 303);
  assert.ok(statuses.includes(429), `12 sign-in starts were all accepted: ${[...new Set(statuses)]}`);
});

test('push: a guest keeps at most five devices, and only browser push services are accepted', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-limits-push-'));
  const calls = [];
  const service = new RoundsService({ dbPath: join(dataDir, 'rounds.sqlite'), providerPath: join(dataDir, 'provider.sqlite'),
    push: { fetchImpl: async (url) => { calls.push(url); return { status: 201 }; }, subject: 'mailto:security-test@example.com' } });
  t.after(async () => { service.close(); await rm(dataDir, { recursive: true, force: true }); });
  const keys = () => {
    const browser = createECDH('prime256v1');
    browser.generateKeys();
    return { p256dh: browser.getPublicKey().toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') };
  };
  const guest = { id: 'guest-1', role: 'customer', venueId: 'small-victories' };
  for (let device = 0; device < 8; device += 1) service.subscribePush(guest, { endpoint: `https://fcm.googleapis.com/fcm/send/device-${device}`, keys: keys() });
  for (const endpoint of ['https://127.0.0.1/x', 'https://metadata.google.internal/x', 'http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 'https://[::1]/x']) {
    assert.throws(() => service.subscribePush(guest, { endpoint, keys: keys() }), (error) => error.code === 'invalid_subscription', endpoint);
  }
  assert.throws(() => service.subscribePush({ ...guest, role: 'bartender', id: 'bartender-a' }, { endpoint: 'https://fcm.googleapis.com/fcm/send/staff', keys: keys() }),
    (error) => error.status === 403);
  const db = new DatabaseSync(join(dataDir, 'rounds.sqlite'), { readOnly: true });
  const rows = db.prepare('SELECT endpoint FROM push_subscriptions WHERE customer_id = ?').all('guest-1').map((row) => row.endpoint);
  db.close();
  assert.equal(rows.length, 5);
  assert.deepEqual(calls, []);
});

test('hosted: the app tells browsers to use https only; the local app does not', async (t) => {
  const hosted = await start(t, { publicHost });
  assert.equal((await hosted.call('/api/health')).headers['strict-transport-security'], 'max-age=31536000');
  const local = await start(t);
  assert.equal((await local.call('/api/health')).headers['strict-transport-security'], undefined);
});

// Finding 15: with a public host set, the server listens on every interface. A loopback Host name used to be accepted and
// treated as the local app (lockouts by the proxy's socket address, http links). Only a health check from inside the
// container itself may still use one.
test('hosted: only the public host name is answered; loopback names get a health check from the container and nothing else', async (t) => {
  const { app, call } = await start(t, { publicHost });
  const port = app.server.address().port;
  const raw = (host, path, method = 'GET', body) => new Promise((accept, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method, headers: { Host: host, ...(body ? { 'Content-Type': 'application/json' } : {}) } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => { let parsed = text; try { parsed = JSON.parse(text); } catch { /* page */ } accept({ status: response.statusCode, body: parsed }); });
    });
    request.on('error', reject);
    request.end(body);
  });
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]) {
    for (const [path, method, body] of [['/', 'GET'], ['/api/bars', 'GET'], ['/api/sign-in-options', 'GET'], ['/auth/google/start', 'GET'],
      ['/api/login', 'POST', JSON.stringify({ username: owner.username, password: owner.password })], ['/api/session', 'POST', '{}']]) {
      const answer = await raw(host, path, method, body);
      assert.equal(answer.status, 403, `${method} ${path} with Host ${host}`);
      assert.equal(answer.body.error.code, 'HOST_DENIED');
    }
    const health = await raw(host, '/api/health');
    assert.equal(health.status, 200, `health with Host ${host}`);
    assert.equal(health.body.data.mode, 'simulation');
  }
  assert.equal((await raw('evil.example', '/api/health')).status, 403);
  assert.equal((await call('/api/health')).status, 200);
  assert.equal((await call('/api/bars')).status, 200);
});

// Finding 13: the hosted account cookie carries the __Host- prefix, so no other host (or plain http) can set or shadow it.
test('hosted: the account cookie is __Host-rounds_account; an old rounds_account cookie is never a sign-in, only cleared', async (t) => {
  const { call, cookieOf, signUp } = await start(t, { publicHost });
  const signedUp = await call('/api/signup', { body: { email: 'ada@example.com', password: guestPassword, name: 'Ada', adult: true } });
  const cookies = [].concat(signedUp.headers['set-cookie']);
  const current = cookies.find((value) => value.startsWith('__Host-rounds_account='));
  assert.ok(current, cookies.join('\n'));
  assert.match(current, /; Path=\/; HttpOnly; SameSite=Strict; Secure/);
  assert.doesNotMatch(current, /Domain=/i);
  // Every new cookie also clears the old name, so no browser keeps two.
  assert.ok(cookies.some((value) => /^rounds_account=; .*Max-Age=0/.test(value)), cookies.join('\n'));
  const value = cookieOf(signedUp).split('=')[1];
  assert.equal((await call('/api/account', { cookie: `__Host-rounds_account=${value}` })).body.data.email, 'ada@example.com');

  // Rule change (fix-all, 2026-12-11): a cookie under the old name could be planted by someone else (session fixation), so
  // the hosted site no longer signs anyone in with it. It is cleared and never moved to the new name.
  const legacy = await call('/api/account', { cookie: `rounds_account=${value}` });
  assert.equal(legacy.status, 401);
  const moved = [].concat(legacy.headers['set-cookie'] ?? []);
  assert.ok(!moved.some((line) => line.startsWith('__Host-rounds_account=')), moved.join('\n'));
  assert.ok(moved.some((line) => /^rounds_account=; .*Max-Age=0/.test(line)), moved.join('\n'));
  // A planted old cookie doesn't turn into a sign-in on a page that sets cookies either.
  const planted = await call('/api/session', { cookie: `rounds_account=${value}`, body: { role: 'customer' } });
  assert.equal(planted.status, 401);
  // The prefixed cookie wins over an old one (which another site on a shared parent domain could have planted).
  const bo = (await signUp('bo@example.com')).split('=')[1];
  assert.equal((await call('/api/account', { cookie: `rounds_account=${bo}; __Host-rounds_account=${value}` })).body.data.email, 'ada@example.com');
  // Signing out clears both names.
  const out = [].concat((await call('/api/logout', { cookie: `__Host-rounds_account=${value}`, body: {} })).headers['set-cookie']);
  assert.ok(out.some((line) => /^__Host-rounds_account=; .*Max-Age=0/.test(line)) && out.some((line) => /^rounds_account=; .*Max-Age=0/.test(line)), out.join('\n'));
  assert.equal((await call('/api/account', { cookie: `rounds_account=${value}` })).status, 401);
  // A browser holding both names signs out of both sign-ins, not just the prefixed one (break round 2).
  const first = (await signUp('cy@example.com')).split('=')[1];
  const second = cookieOf(await call('/api/login', { body: { username: 'cy@example.com', password: guestPassword } })).split('=')[1];
  await call('/api/logout', { cookie: `rounds_account=${first}; __Host-rounds_account=${second}`, body: {} });
  assert.equal((await call('/api/account', { cookie: `__Host-rounds_account=${first}` })).status, 401);
  assert.equal((await call('/api/account', { cookie: `__Host-rounds_account=${second}` })).status, 401);

  // The local app runs on plain http, where __Host- cookies cannot be set: it keeps the old name.
  const local = await start(t);
  const localCookies = [].concat((await local.call('/api/signup', { body: { email: 'cy@example.com', password: guestPassword, name: 'Cy', adult: true } })).headers['set-cookie']);
  assert.ok(localCookies.some((line) => line.startsWith('rounds_account=') && !line.includes('Secure')), localCookies.join('\n'));
  assert.ok(!localCookies.some((line) => line.startsWith('__Host-')));
});

// Finding 13: the camera is for the bartender's QR scanner; the page asks for no other device or sensor.
test('every answer carries a Permissions-Policy that allows only this site to use the camera', async (t) => {
  for (const options of [{ publicHost }, {}]) {
    const { call } = await start(t, options);
    for (const path of ['/', '/api/health', '/app.js', '/nowhere']) {
      const policy = (await call(path)).headers['permissions-policy'];
      assert.ok(policy, `${path} has no Permissions-Policy`);
      const features = Object.fromEntries(policy.split(',').map((entry) => entry.trim().split('=')));
      assert.equal(features.camera, '(self)', path);
      for (const off of ['microphone', 'geolocation', 'usb', 'serial', 'hid', 'midi', 'display-capture', 'accelerometer', 'gyroscope', 'magnetometer']) {
        assert.equal(features[off], '()', `${path} ${off}`);
      }
    }
  }
});
