import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, verify } from 'node:crypto';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';
import { appleClientSecret, oauthSettings, tokenSealer } from '../src/oauth.mjs';

// Test-only credentials, never used anywhere else.
const owner = { username: 'owner-test', password: 'correct horse 42' };
const guestPassword = 'guest password 9';

async function setup(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-accounts-'));
  const app = await createApplication({ dataDir, workerInterval: 0, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) }, ...options });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(path, { body, cookie, token, headers = {}, form } = {}) {
    const method = body === undefined && form === undefined ? 'GET' : 'POST';
    const response = await fetch(url + path, { method, redirect: 'manual', headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(form === undefined ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }),
      ...(cookie ? { Cookie: cookie } : {}), ...(token ? { 'X-Rounds-Session': token } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : form !== undefined ? new URLSearchParams(form).toString() : undefined });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: response.status, body: parsed, setCookie: response.headers.getSetCookie(), location: response.headers.get('location') };
  }
  const cookieOf = (result, name = 'rounds_account') => result.setCookie.find((value) => value.startsWith(`${name}=`))?.split(';')[0];
  const ownerCookie = cookieOf(await call('/api/login', { body: { username: owner.username, password: owner.password } }));
  const session = async (cookie, role, extra = {}) => call('/api/session', { cookie, body: { role, ...extra } });
  const signUp = async (email, name = 'Ada Okafor') => {
    const result = await call('/api/signup', { body: { email, password: guestPassword, name, adult: true } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return cookieOf(result);
  };
  const ownerManager = (await session(ownerCookie, 'manager')).body.data;
  const invite = async (role, name) => {
    const result = await call('/api/staff/invites', { cookie: ownerCookie, token: ownerManager.token, body: { role, name } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return { ...result.body.data, token: result.body.data.link.split('#invite=')[1] };
  };
  const placeOrder = async (cookie, token) => {
    const item = (await call('/api/menu', { cookie })).body.data.items.find((entry) => entry.available && !entry.requiredModifier);
    const result = await call('/api/orders', { cookie, token, body: { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, lastName: 'Okafor', idempotencyKey: crypto.randomUUID() } });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.data;
  };
  return { app, url, dataDir, call, cookieOf, ownerCookie, ownerManager, session, signUp, invite, placeOrder };
}

test('guests sign up with email, sign in again by email, and cannot reuse an email or a short password', async (t) => {
  const { call, cookieOf, signUp } = await setup(t);
  const cookie = await signUp('Ada@Example.com');
  const account = (await call('/api/account', { cookie })).body.data;
  assert.equal(account.email, 'ada@example.com');
  assert.equal(account.owner, false);
  assert.deepEqual(account.roles, {});
  const again = await call('/api/signup', { body: { email: 'ada@example.com', password: guestPassword, name: 'Someone', adult: true } });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'EMAIL_TAKEN');
  assert.equal((await call('/api/signup', { body: { email: 'new@example.com', password: 'short', name: 'Bo', adult: true } })).body.error.code, 'WEAK_PASSWORD');
  assert.equal((await call('/api/signup', { body: { email: 'not an email', password: guestPassword, name: 'Bo', adult: true } })).body.error.code, 'INVALID_EMAIL');
  assert.equal((await call('/api/signup', { body: { email: 'bo@example.com', password: guestPassword, name: '   ', adult: true } })).body.error.code, 'NAME_REQUIRED');
  const signIn = await call('/api/login', { body: { username: ' ADA@example.com ', password: guestPassword } });
  assert.equal(signIn.status, 200);
  assert.ok(cookieOf(signIn));
  const wrong = await call('/api/login', { body: { username: 'ada@example.com', password: 'wrong password' } });
  const unknown = await call('/api/login', { body: { username: 'nobody@example.com', password: guestPassword } });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.body, unknown.body);
});

test('a guest account can order but cannot open bartender or manager work, and its orders follow it to another device', async (t) => {
  const { call, session, signUp, placeOrder } = await setup(t);
  const phone = await signUp('ada@example.com');
  const laptop = (await call('/api/login', { body: { username: 'ada@example.com', password: guestPassword } })).setCookie[0].split(';')[0];
  for (const role of ['bartender', 'manager']) {
    const refused = await session(phone, role);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error.code, 'ROLE_NOT_ALLOWED');
  }
  const guest = (await session(phone, 'customer')).body.data;
  const order = await placeOrder(phone, guest.token);
  const other = (await session(laptop, 'customer')).body.data;
  assert.equal(other.actor.id, guest.actor.id);
  assert.deepEqual((await call('/api/orders', { cookie: laptop, token: other.token })).body.data.map((entry) => entry.id), [order.id]);
  // Another guest sees none of it, and cannot borrow the first guest's tab session with their own sign-in.
  const stranger = await signUp('bo@example.com', 'Bo Lin');
  const strangerSession = (await session(stranger, 'customer')).body.data;
  assert.deepEqual((await call('/api/orders', { cookie: stranger, token: strangerSession.token })).body.data, []);
  const borrowed = await call('/api/orders', { cookie: stranger, token: guest.token });
  assert.equal(borrowed.status, 401);
  assert.equal(borrowed.body.error.code, 'SESSION_REQUIRED');
});

test('the owner invites a bartender; the invite works once, gives only that role, and removal ends their access at once', async (t) => {
  const { call, session, signUp, invite, placeOrder, ownerCookie, ownerManager } = await setup(t);
  const sam = await signUp('sam@example.com', 'Sam Reyes');
  const link = await invite('bartender', 'Sam');
  assert.match(link.link, /^http:\/\/127\.0\.0\.1:\d+\/#invite=[A-Za-z0-9_-]{43}$/);
  const joined = await call('/api/invites/accept', { cookie: sam, body: { token: link.token } });
  assert.equal(joined.status, 200);
  assert.deepEqual([joined.body.data.role, joined.body.data.venueName], ['bartender', 'O’Connor’s']);
  // Accepting again is harmless; anyone else using the same link is refused.
  assert.equal((await call('/api/invites/accept', { cookie: sam, body: { token: link.token } })).status, 200);
  const intruder = await signUp('mal@example.com', 'Mal');
  assert.equal((await call('/api/invites/accept', { cookie: intruder, body: { token: link.token } })).body.error.code, 'INVITE_USED');
  assert.equal((await call('/api/invites/accept', { cookie: intruder, body: { token: 'x'.repeat(43) } })).body.error.code, 'INVITE_INVALID');
  assert.equal((await session(sam, 'manager')).status, 403);
  const bar = (await session(sam, 'bartender')).body.data;
  assert.equal(bar.actor.role, 'bartender');

  // Sam works a real order with his own account.
  const guestCookie = await signUp('guest@example.com', 'Guest');
  const guest = (await session(guestCookie, 'customer')).body.data;
  const order = await placeOrder(guestCookie, guest.token);
  const claimed = await call(`/api/orders/${order.id}/claim`, { cookie: sam, token: bar.token, body: { version: order.version, eligible: true } });
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  assert.equal(claimed.body.data.ownerId, bar.actor.id);
  // Orders can be handed only to venue staff, never to a guest account.
  const toGuest = await call(`/api/orders/${order.id}/transfer`, { cookie: sam, token: bar.token, body: { version: claimed.body.data.version, ownerId: guest.actor.id } });
  assert.equal(toGuest.body.error.code, 'invalid_owner');
  const directory = (await call('/api/staff/directory', { cookie: sam, token: bar.token })).body.data;
  assert.deepEqual(directory.map((person) => [person.name, person.canOwn]), [['Owner', true], ['Sam', true]]);

  const staff = (await call('/api/staff', { cookie: ownerCookie, token: ownerManager.token })).body.data;
  assert.deepEqual(staff.members.map((member) => [member.name, member.role, member.email]), [['Sam', 'bartender', 'sam@example.com']]);
  const removed = await call('/api/staff/remove', { cookie: ownerCookie, token: ownerManager.token, body: { userId: bar.actor.id } });
  assert.equal(removed.status, 200);
  const after = await call('/api/orders', { cookie: sam, token: bar.token });
  assert.equal(after.status, 401);
  assert.equal((await session(sam, 'bartender')).status, 403);
});

test('only the owner manages staff; an invited manager can manage the bar but not invite or remove anyone', async (t) => {
  const { call, session, signUp, invite, ownerCookie, ownerManager } = await setup(t);
  const kim = await signUp('kim@example.com', 'Kim');
  await call('/api/invites/accept', { cookie: kim, body: { token: (await invite('manager', 'Kim')).token } });
  const manager = (await session(kim, 'manager')).body.data;
  assert.equal((await call('/api/dashboard', { cookie: kim, token: manager.token })).status, 200);
  assert.equal((await call('/api/venue-qr', { cookie: kim, token: manager.token })).status, 200);
  for (const [path, body] of [['/api/staff', undefined], ['/api/staff/invites', { role: 'bartender', name: 'X' }], ['/api/staff/remove', { userId: 'owner' }]]) {
    const refused = await call(path, { cookie: kim, token: manager.token, body });
    assert.equal(refused.status, 403, path);
    assert.equal(refused.body.error.code, 'OWNER_REQUIRED');
  }
  // A pending invite can be withdrawn; the link then stops working.
  const pending = await invite('bartender', 'Lee');
  assert.equal((await call('/api/staff', { cookie: ownerCookie, token: ownerManager.token })).body.data.invites.length, 1);
  await call('/api/staff/invites/revoke', { cookie: ownerCookie, token: ownerManager.token, body: { id: pending.id } });
  const lee = await signUp('lee@example.com', 'Lee');
  assert.equal((await call('/api/invites/accept', { cookie: lee, body: { token: pending.token } })).body.error.code, 'INVITE_INVALID');
  assert.equal((await call('/api/staff/invites', { cookie: ownerCookie, token: ownerManager.token, body: { role: 'owner', name: 'X' } })).body.error.code, 'INVALID_ROLE');
});

test('the bar QR picks the venue; unknown venues are refused', async (t) => {
  const { call, session, signUp, ownerCookie, ownerManager } = await setup(t);
  const cookie = await signUp('ada@example.com');
  assert.equal((await session(cookie, 'customer', { venueId: 'oconnors' })).body.data.actor.venueId, 'oconnors');
  assert.equal((await session(cookie, 'customer', { venueId: 'nowhere' })).body.error.code, 'VENUE_NOT_FOUND');
  assert.equal((await call('/api/menu?venue=nowhere', { cookie })).body.error.code, 'VENUE_NOT_FOUND');
  assert.equal((await call('/api/menu?venue=oconnors', { cookie })).status, 200);
  const qr = await call('/api/venue-qr', { cookie: ownerCookie, token: ownerManager.token });
  assert.equal(qr.status, 200);
  assert.match(qr.body, /^<svg/);
  const guest = (await session(cookie, 'customer')).body.data;
  assert.equal((await call('/api/venue-qr', { cookie, token: guest.token })).status, 403);
  const options = (await call('/api/sign-in-options')).body.data;
  assert.deepEqual([options.signUp, options.google, options.apple], [true, false, false]);
  assert.equal((await call('/auth/google/start')).status, 404);
});

// ---- Google and Apple, against stand-in token endpoints ---------------------------------------------------------------

const unsignedToken = (claims) => `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

function fakeProviders() {
  const calls = [];
  let next = null;
  const fetchImpl = async (url, init) => {
    const form = new URLSearchParams(init.body);
    calls.push({ url, form });
    return new Response(JSON.stringify({ id_token: unsignedToken(next(form)) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchImpl, answer: (fn) => { next = fn; } };
}

async function startFlow(call, cookieOf, provider) {
  const started = await call(`/auth/${provider}/start?remember=1`);
  assert.equal(started.status, 303);
  const target = new URL(started.location);
  return { target, state: target.searchParams.get('state'), nonce: target.searchParams.get('nonce'), binder: cookieOf(started, 'rounds_signin') };
}

test('Google sign-in: PKCE, state bound to the browser, nonce checked, and a returning Google account signs into the same user', async (t) => {
  const fake = fakeProviders();
  const google = { clientId: 'client-123.apps.googleusercontent.com', clientSecret: 'test-secret' };
  const { call, cookieOf } = await setup(t, { oauth: { google, apple: null, fetchImpl: fake.fetchImpl } });
  assert.equal((await call('/api/sign-in-options')).body.data.google, true);
  const flow = await startFlow(call, cookieOf, 'google');
  assert.equal(flow.target.origin + flow.target.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(flow.target.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(flow.target.searchParams.get('scope'), 'openid email profile');
  const claims = { iss: 'https://accounts.google.com', aud: google.clientId, sub: 'g-1', email: 'ada@gmail.com', email_verified: true, name: 'Ada Okafor', exp: Math.floor(Date.now() / 1000) + 600 };
  fake.answer(() => ({ ...claims, nonce: flow.nonce }));

  // Google sends the browser back from its own site: cross-site headers are expected on this one request.
  const crossSite = { 'Sec-Fetch-Site': 'cross-site' };
  // Without this browser's binder cookie (someone else's link), the state is refused and used up.
  const stolen = await call(`/auth/google/callback?state=${flow.state}&code=abc`, { headers: crossSite });
  assert.equal(stolen.location, '/#sign-in-error=expired');
  // Nor with another browser's binder: a sign-in link someone started cannot be finished in a victim's browser.
  const mine = await startFlow(call, cookieOf, 'google');
  const theirs = await startFlow(call, cookieOf, 'google');
  assert.equal((await call(`/auth/google/callback?state=${theirs.state}&code=abc`, { cookie: mine.binder, headers: crossSite })).location, '/#sign-in-error=expired');
  assert.equal(fake.calls.length, 0);

  const again = await startFlow(call, cookieOf, 'google');
  fake.answer(() => ({ ...claims, nonce: again.nonce }));
  const done = await call(`/auth/google/callback?state=${again.state}&code=abc`, { cookie: again.binder, headers: crossSite });
  assert.equal(done.location, '/');
  const cookie = cookieOf(done);
  assert.ok(done.setCookie.some((value) => /^rounds_account=.+Max-Age=2592000/.test(value)), 'remember me was carried through');
  assert.equal(fake.calls[0].form.get('code_verifier').length, 43);
  assert.equal(fake.calls[0].form.get('client_secret'), 'test-secret');
  const account = (await call('/api/account', { cookie })).body.data;
  assert.deepEqual([account.email, account.name], ['ada@gmail.com', 'Ada Okafor']);
  // A state works once.
  assert.equal((await call(`/auth/google/callback?state=${again.state}&code=abc`, { cookie: again.binder, headers: crossSite })).location, '/#sign-in-error=expired');

  // A token with the wrong nonce or audience is refused.
  for (const bad of [{ nonce: 'other' }, { aud: 'someone-else' }, { iss: 'https://evil.example' }, { exp: 1 }]) {
    const flowBad = await startFlow(call, cookieOf, 'google');
    fake.answer(() => ({ ...claims, nonce: flowBad.nonce, ...bad }));
    const refused = await call(`/auth/google/callback?state=${flowBad.state}&code=abc`, { cookie: flowBad.binder, headers: crossSite });
    assert.equal(refused.location, '/#sign-in-error=failed', JSON.stringify(bad));
    assert.equal(cookieOf(refused), undefined);
  }

  const returning = await startFlow(call, cookieOf, 'google');
  fake.answer(() => ({ ...claims, nonce: returning.nonce, name: 'Changed Name' }));
  const back = await call(`/auth/google/callback?state=${returning.state}&code=abc`, { cookie: returning.binder, headers: crossSite });
  assert.equal((await call('/api/account', { cookie: cookieOf(back) })).body.data.userId, account.userId);
});

test('a verified Google email takes over an email account nobody verified, and the unverified password stops working', async (t) => {
  const fake = fakeProviders();
  const google = { clientId: 'client-123', clientSecret: 'test-secret' };
  const { call, cookieOf, signUp } = await setup(t, { oauth: { google, apple: null, fetchImpl: fake.fetchImpl } });
  // Someone signs up with Ada's address before she does.
  const squatter = await signUp('ada@gmail.com', 'Not Ada');
  const flow = await startFlow(call, cookieOf, 'google');
  fake.answer(() => ({ iss: 'accounts.google.com', aud: google.clientId, sub: 'g-ada', email: 'ada@gmail.com', email_verified: true, nonce: flow.nonce, exp: Math.floor(Date.now() / 1000) + 600 }));
  const done = await call(`/auth/google/callback?state=${flow.state}&code=abc`, { cookie: flow.binder });
  assert.equal(done.location, '/');
  assert.equal((await call('/api/login', { body: { username: 'ada@gmail.com', password: guestPassword } })).status, 401);
  assert.equal((await call('/api/account', { cookie: squatter })).status, 401, 'the squatter is signed out');
  // An unverified Google email never links to an existing account.
  await signUp('bo@example.com', 'Bo');
  const unverified = await startFlow(call, cookieOf, 'google');
  fake.answer(() => ({ iss: 'accounts.google.com', aud: google.clientId, sub: 'g-bo', email: 'bo@example.com', email_verified: false, nonce: unverified.nonce, exp: Math.floor(Date.now() / 1000) + 600 }));
  const separate = await call(`/auth/google/callback?state=${unverified.state}&code=abc`, { cookie: unverified.binder });
  assert.equal((await call('/api/account', { cookie: cookieOf(separate) })).body.data.email, null);
  assert.equal((await call('/api/login', { body: { username: 'bo@example.com', password: guestPassword } })).status, 200);
});

test('Apple sign-in: signed client secret, cross-site form POST answer, and the name Apple sends only the first time', async (t) => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const apple = { servicesId: 'com.example.rounds.web', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const secret = appleClientSecret(apple);
  const [head, body, signature] = secret.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
  const payload = JSON.parse(Buffer.from(body, 'base64url'));
  assert.deepEqual([payload.iss, payload.sub, payload.aud], ['TEAM123456', 'com.example.rounds.web', 'https://appleid.apple.com']);
  assert.ok(verify('sha256', Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));

  const fake = fakeProviders();
  const { call, cookieOf } = await setup(t, { oauth: { google: null, apple, fetchImpl: fake.fetchImpl } });
  const flow = await startFlow(call, cookieOf, 'apple');
  assert.equal(flow.target.searchParams.get('response_mode'), 'form_post');
  fake.answer(() => ({ iss: 'https://appleid.apple.com', aud: apple.servicesId, sub: 'apple-1', email: 'relay@privaterelay.appleid.com', email_verified: 'true', nonce: flow.nonce, exp: Math.floor(Date.now() / 1000) + 600 }));
  const done = await call('/auth/apple/callback', { cookie: flow.binder, headers: { Origin: 'https://appleid.apple.com', 'Sec-Fetch-Site': 'cross-site' },
    form: { state: flow.state, code: 'apple-code', user: JSON.stringify({ name: { firstName: 'Ada', lastName: 'Okafor' } }) } });
  assert.equal(done.location, '/');
  assert.equal(fake.calls[0].url, 'https://appleid.apple.com/auth/token');
  assert.equal(fake.calls[0].form.get('client_secret').split('.').length, 3);
  const account = (await call('/api/account', { cookie: cookieOf(done) })).body.data;
  assert.deepEqual([account.name, account.email], ['Ada Okafor', 'relay@privaterelay.appleid.com']);
  // Cross-site requests are still refused everywhere else.
  assert.equal((await call('/api/login', { headers: { 'Sec-Fetch-Site': 'cross-site' }, body: { username: 'x', password: 'y' } })).status, 403);
  assert.equal((await call('/api/account', { headers: { Origin: 'https://appleid.apple.com' } })).status, 403);
});

test('Apple sign-in from the iPhone app: the code is exchanged for the bundle ID, the nonce and browser binding are checked, and a web state cannot be reused', async (t) => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const apple = { servicesId: 'com.example.rounds.web', bundleId: 'com.example.rounds', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const fake = fakeProviders();
  const { call, cookieOf } = await setup(t, { oauth: { google: null, apple, fetchImpl: fake.fetchImpl } });
  assert.equal((await call('/api/sign-in-options')).body.data.appleNative, true);
  const begin = async () => {
    const started = await call('/auth/apple/native/start', { body: { remember: true } });
    assert.equal(started.status, 200);
    return { ...started.body.data, binder: cookieOf(started, 'rounds_signin') };
  };
  const first = await begin();
  assert.match(first.nonce, /^[A-Za-z0-9_-]{43}$/);
  fake.answer((form) => ({ iss: 'https://appleid.apple.com', aud: form.get('client_id'), sub: 'apple-ios-1', email: 'ios@privaterelay.appleid.com', email_verified: true, nonce: first.nonce, exp: Math.floor(Date.now() / 1000) + 600 }));
  // Without the browser binding cookie the state is refused (and spent).
  const unbound = await call('/auth/apple/native/finish', { body: { state: first.state, code: 'ios-code', firstName: 'Ada', lastName: 'Okafor' } });
  assert.equal(unbound.status, 400);
  assert.equal(unbound.body.error.code, 'SIGN_IN_EXPIRED');
  assert.equal(fake.calls.length, 0);
  const second = await begin();
  fake.answer((form) => ({ iss: 'https://appleid.apple.com', aud: form.get('client_id'), sub: 'apple-ios-1', email: 'ios@privaterelay.appleid.com', email_verified: true, nonce: second.nonce, exp: Math.floor(Date.now() / 1000) + 600 }));
  const done = await call('/auth/apple/native/finish', { cookie: second.binder, body: { state: second.state, code: 'ios-code', firstName: 'Ada', lastName: 'Okafor' } });
  assert.equal(done.status, 200);
  // The code is exchanged as the app (client_id is the bundle ID, and the signed client secret names it), with no redirect URI.
  const exchange = fake.calls.at(-1).form;
  assert.equal(exchange.get('client_id'), apple.bundleId);
  assert.equal(exchange.get('redirect_uri'), null);
  assert.equal(JSON.parse(Buffer.from(exchange.get('client_secret').split('.')[1], 'base64url')).sub, apple.bundleId);
  const account = (await call('/api/account', { cookie: cookieOf(done) })).body.data;
  assert.deepEqual([account.name, account.email], ['Ada Okafor', 'ios@privaterelay.appleid.com']);
  // A token issued to the website (wrong audience) or with another nonce is refused.
  const third = await begin();
  fake.answer(() => ({ iss: 'https://appleid.apple.com', aud: apple.servicesId, sub: 'apple-ios-1', nonce: third.nonce, exp: Math.floor(Date.now() / 1000) + 600 }));
  assert.equal((await call('/auth/apple/native/finish', { cookie: third.binder, body: { state: third.state, code: 'ios-code' } })).body.error.code, 'SIGN_IN_FAILED');
  const fourth = await begin();
  fake.answer((form) => ({ iss: 'https://appleid.apple.com', aud: form.get('client_id'), sub: 'apple-ios-1', nonce: 'another-nonce', exp: Math.floor(Date.now() / 1000) + 600 }));
  assert.equal((await call('/auth/apple/native/finish', { cookie: fourth.binder, body: { state: fourth.state, code: 'ios-code' } })).body.error.code, 'SIGN_IN_FAILED');
  // A state started by the website's Apple button cannot finish as a native sign-in.
  const web = await startFlow(call, cookieOf, 'apple');
  assert.equal((await call('/auth/apple/native/finish', { cookie: web.binder, body: { state: web.state, code: 'ios-code' } })).body.error.code, 'SIGN_IN_EXPIRED');
  // The same Apple account signs into the same user; Apple sends no name the second time.
  const again = await begin();
  fake.answer((form) => ({ iss: 'https://appleid.apple.com', aud: form.get('client_id'), sub: 'apple-ios-1', nonce: again.nonce, exp: Math.floor(Date.now() / 1000) + 600 }));
  const back = await call('/auth/apple/native/finish', { cookie: again.binder, body: { state: again.state, code: 'ios-code-2' } });
  assert.equal((await call('/api/account', { cookie: cookieOf(back) })).body.data.email, 'ios@privaterelay.appleid.com');
  // Cross-site posts are refused like every other POST.
  assert.equal((await call('/auth/apple/native/start', { headers: { 'Sec-Fetch-Site': 'cross-site' }, body: {} })).status, 403);
});

// App Review 5.1.1(v): deleting an account that signed in with Apple must revoke the app's Apple tokens. Rounds keeps Apple's
// refresh token for that (sealed with a key derived from the Apple private key, never stored readable) and revokes it on delete.
test('deleting an account revokes its Sign in with Apple grant, retrying until Apple accepts, and keeps no readable token', async (t) => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const apple = { servicesId: 'com.example.rounds.web', bundleId: 'com.example.rounds', teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const calls = [];
  let nonce = null;
  let revokeStatus = 500;
  const fetchImpl = async (url, init) => {
    const form = new URLSearchParams(init.body);
    calls.push({ url, form });
    if (url === 'https://appleid.apple.com/auth/revoke') return new Response('', { status: revokeStatus });
    const claims = { iss: 'https://appleid.apple.com', aud: form.get('client_id'), sub: 'apple-del-1', email: 'del@privaterelay.appleid.com', email_verified: true, nonce, exp: Math.floor(Date.now() / 1000) + 600 };
    return new Response(JSON.stringify({ id_token: unsignedToken(claims), refresh_token: `rt-${form.get('code')}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const { app, call, cookieOf, dataDir } = await setup(t, { oauth: { google: null, apple, fetchImpl } });
  const signIn = async (code) => {
    const started = (await call('/auth/apple/native/start', { body: { remember: true } }));
    nonce = started.body.data.nonce;
    return call('/auth/apple/native/finish', { cookie: cookieOf(started, 'rounds_signin'), body: { state: started.body.data.state, code } });
  };
  await signIn('first-code');
  // A later sign-in replaces the grant: only the newest refresh token is kept and revoked.
  const done = await signIn('second-code');
  assert.equal(done.status, 200);
  // The refresh token is never written readable, in any database file or its write-ahead log.
  for (const name of await readdir(dataDir)) {
    const bytes = await readFile(join(dataDir, name)).catch(() => Buffer.alloc(0));
    assert.equal(bytes.includes('rt-second-code'), false, name);
    assert.equal(bytes.includes('rt-first-code'), false, name);
  }
  // Apple is down when the account is deleted: the account is still deleted at once, and the revocation waits.
  const deleted = await call('/api/account/delete', { cookie: cookieOf(done), body: { confirm: 'DELETE' } });
  assert.equal(deleted.status, 200);
  assert.equal((await call('/api/account', { cookie: cookieOf(done) })).status, 401);
  await app.revokeAppleGrants();
  const revokes = () => calls.filter((entry) => entry.url === 'https://appleid.apple.com/auth/revoke');
  assert.ok(revokes().length >= 1);
  const asked = revokes().at(-1).form;
  assert.deepEqual([asked.get('token'), asked.get('token_type_hint'), asked.get('client_id')], ['rt-second-code', 'refresh_token', apple.bundleId]);
  assert.equal(JSON.parse(Buffer.from(asked.get('client_secret').split('.')[1], 'base64url')).sub, apple.bundleId);
  // Once Apple answers, the retry succeeds and nothing is left to revoke.
  revokeStatus = 200;
  const before = revokes().length;
  assert.equal(await app.revokeAppleGrants({ now: Date.now() + 2 * 3600_000 }), 1);
  assert.equal(revokes().length, before + 1);
  assert.equal(await app.revokeAppleGrants({ now: Date.now() + 4 * 3600_000 }), 0);
  assert.equal(revokes().length, before + 1);
});

test('Apple sign-in from the app is off when Apple sign-in is not set up', async (t) => {
  const { call } = await setup(t);
  assert.equal((await call('/api/sign-in-options')).body.data.appleNative, false);
  assert.equal((await call('/auth/apple/native/start', { body: {} })).status, 404);
});

test('oauthSettings: the app bundle ID defaults to com.roundsdrinks.app and APPLE_BUNDLE_ID overrides it', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const env = { APPLE_SERVICES_ID: 'com.example.web', APPLE_TEAM_ID: 'TEAM123456', APPLE_KEY_ID: 'KEY1234567', APPLE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  assert.equal(oauthSettings(env).apple.bundleId, 'com.roundsdrinks.app');
  assert.equal(oauthSettings({ ...env, APPLE_BUNDLE_ID: ' com.example.app ' }).apple.bundleId, 'com.example.app');
});

test('the bar directory is public, puts bars on Rounds first, and the owner can add a self-made staff account by email', async (t) => {
  const { app, call, session, signUp, ownerCookie, ownerManager } = await setup(t);
  const bars = (await call('/api/bars')).body.data;
  // Rule change 2026-12-11: the real bar became two made-up sample bars (src/venues.mjs), marked fictional.
  assert.deepEqual(bars.slice(0, 2), [{ id: 'fitzpatricks', name: 'Fitzpatrick’s', neighborhood: 'Boston', onRounds: true, fictional: true },
    { id: 'oconnors', name: 'O’Connor’s', neighborhood: 'Boston', onRounds: true, fictional: true }]);
  assert.ok(bars.length > 10 && bars.slice(2).every((bar) => bar.onRounds === false));
  assert.equal(new Set(bars.map((bar) => bar.id)).size, bars.length);
  // A bar that is not on Rounds cannot be opened.
  const cookie = await signUp('kim@example.com', 'Kim Park');
  assert.equal((await session(cookie, 'customer', { venueId: bars[2].id })).body.error.code, 'VENUE_NOT_FOUND');
  assert.equal((await session(cookie, 'bartender')).status, 403);
  const missing = await call('/api/staff/grant', { cookie: ownerCookie, token: ownerManager.token, body: { email: 'nobody@example.com', role: 'bartender' } });
  assert.equal(missing.body.error.code, 'ACCOUNT_NOT_FOUND');
  // Only an account that confirmed its email can be added by email (see test/email-accounts.test.mjs): Kim opens her emailed link.
  const verifyToken = app.mailer.outbox.latest('kim@example.com').text.match(/#verify=([A-Za-z0-9_-]{43})/)[1];
  assert.equal((await call('/api/account/verify-email', { cookie, body: { token: verifyToken } })).status, 200);
  const granted = await call('/api/staff/grant', { cookie: ownerCookie, token: ownerManager.token, body: { email: 'KIM@example.com', role: 'manager' } });
  assert.deepEqual(granted.body.data.members.map((member) => [member.name, member.role]), [['Kim Park', 'manager']]);
  assert.equal((await session(cookie, 'manager')).status, 201);
  const guest = (await session(cookie, 'customer')).body.data;
  assert.equal((await call('/api/staff/grant', { cookie, token: guest.token, body: { email: 'kim@example.com', role: 'manager' } })).body.error.code, 'OWNER_REQUIRED');
});

test('sign-up needs the 21+ confirmation; settings change only checked fields; passwords, other devices and deletion', async (t) => {
  const { call, cookieOf, ownerCookie, signUp } = await setup(t);
  const underage = await call('/api/signup', { body: { email: 'kid@example.com', password: guestPassword, name: 'Kid' } });
  assert.equal(underage.body.error.code, 'AGE_REQUIRED');
  const cookie = await signUp('sam@example.com', 'Sam Lee');
  const fresh = (await call('/api/account', { cookie })).body.data;
  assert.equal(fresh.adultConfirmed, true);
  assert.deepEqual(fresh.settings, { defaultTipBps: 2000, payMethod: null, homeVenue: null, tonight: null });
  assert.equal(fresh.hasPassword, true);

  const saved = await call('/api/account/settings', { cookie, body: { name: '  Sam  Q. Lee ', defaultTipBps: 2500, payMethod: 'apple_pay', homeVenue: 'oconnors', email: 'evil@example.com' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.data.name, 'Sam Q. Lee');
  assert.equal(saved.body.data.email, 'sam@example.com', 'email is not a setting');
  assert.deepEqual(saved.body.data.settings, { defaultTipBps: 2500, payMethod: 'apple_pay', homeVenue: 'oconnors', tonight: null });
  const layout = { order: ['money', 'needs', 'rush', 'trend', 'people'], hidden: ['tips', 'vips'], slowMinutes: 15, density: 'compact', extra: 'dropped' };
  const tonight = await call('/api/account/settings', { cookie, body: { tonight: layout } });
  assert.deepEqual(tonight.body.data.settings.tonight, { order: ['money', 'needs', 'rush', 'trend', 'people'], hidden: ['tips', 'vips'], slowMinutes: 15, density: 'compact' });
  assert.equal(tonight.body.data.settings.defaultTipBps, 2500, 'other settings are kept');
  assert.equal((await call('/api/account/settings', { cookie, body: { tonight: null } })).body.data.settings.tonight, null);
  for (const [body, codeName] of [[{ defaultTipBps: 1234 }, 'INVALID_TIP'], [{ payMethod: 'venmo' }, 'INVALID_PAYMENT'],
    [{ homeVenue: 'bell-in-hand' }, 'INVALID_VENUE'], [{ name: '' }, 'NAME_REQUIRED'],
    // The Tonight layout (user, 2026-12-11): every section once, known tiles only, a sane slow wait, a known density.
    [{ tonight: { order: ['needs', 'rush', 'money', 'people'], hidden: [], slowMinutes: 10, density: 'compact' } }, 'INVALID_TONIGHT'],
    [{ tonight: { order: ['needs', 'rush', 'money', 'people', 'people'], hidden: [], slowMinutes: 10, density: 'compact' } }, 'INVALID_TONIGHT'],
    [{ tonight: { order: ['needs', 'rush', 'money', 'people', 'trend'], hidden: ['unknownPayments'], slowMinutes: 10, density: 'compact' } }, 'INVALID_TONIGHT'],
    [{ tonight: { order: ['needs', 'rush', 'money', 'people', 'trend'], hidden: [], slowMinutes: 0, density: 'compact' } }, 'INVALID_TONIGHT'],
    [{ tonight: { order: ['needs', 'rush', 'money', 'people', 'trend'], hidden: [], slowMinutes: 10, density: '<b>' } }, 'INVALID_TONIGHT'],
    [{ tonight: 'big' }, 'INVALID_TONIGHT']]) {
    assert.equal((await call('/api/account/settings', { cookie, body })).body.error.code, codeName);
  }
  assert.equal((await call('/api/account/settings', { cookie: ownerCookie, body: { name: 'X' } })).body.error.code, 'OWNER_SETTINGS');

  // A second device, then a password change: the old password stops, the other device is signed out, this one stays.
  const phone = cookieOf(await call('/api/login', { body: { username: 'sam@example.com', password: guestPassword } }));
  assert.equal((await call('/api/account/password', { cookie, body: { current: 'not it at all', next: 'brand new pass 1' } })).body.error.code, 'WRONG_PASSWORD');
  assert.equal((await call('/api/account/password', { cookie, body: { current: guestPassword, next: 'brand new pass 1' } })).status, 200);
  assert.equal((await call('/api/account', { cookie: phone })).status, 401);
  assert.equal((await call('/api/account', { cookie })).status, 200);
  assert.equal((await call('/api/login', { body: { username: 'sam@example.com', password: guestPassword } })).status, 401);

  const laptop = cookieOf(await call('/api/login', { body: { username: 'sam@example.com', password: 'brand new pass 1' } }));
  assert.equal((await call('/api/account/sign-out-others', { cookie, body: {} })).body.data.ended, 1);
  assert.equal((await call('/api/account', { cookie: laptop })).status, 401);

  assert.equal((await call('/api/account/delete', { cookie, body: { password: 'brand new pass 1' } })).body.error.code, 'CONFIRM_DELETE');
  assert.equal((await call('/api/account/delete', { cookie, body: { password: 'wrong', confirm: 'DELETE' } })).body.error.code, 'WRONG_PASSWORD');
  assert.equal((await call('/api/account/delete', { cookie, body: { password: 'brand new pass 1', confirm: 'DELETE' } })).status, 200);
  assert.equal((await call('/api/account', { cookie })).status, 401);
  assert.equal((await call('/api/login', { body: { username: 'sam@example.com', password: 'brand new pass 1' } })).status, 401);
  // The email is free again.
  assert.ok(await signUp('sam@example.com', 'Sam Again'));
});

test('payment options say which provider is on; the simulator needs no card and its page loads no outside scripts', async (t) => {
  const { call } = await setup(t);
  const options = await call('/api/payment-options');
  assert.deepEqual(options.body.data.methods, ['simulated']);
  assert.equal(options.body.data.provider, 'simulator');
  const page = await fetch(new URL('/', (await setup(t)).url));
  // 'wasm-unsafe-eval' lets the ZXing QR decoder compile its WebAssembly (2026-12-11); JavaScript eval stays blocked.
  assert.match(page.headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval';/);
  assert.doesNotMatch(page.headers.get('content-security-policy'), /[^-]unsafe-eval/);
  assert.match(page.headers.get('content-security-policy'), /frame-src 'none'/);
});

test('Apple settings: a .p8 pasted with or without its BEGIN/END lines, newlines or spaces works; a scrambled setup turns Apple off without stopping the server', () => {
  const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const body = pem.split('\n').filter((line) => line && !line.startsWith('-----'));
  const base = { APPLE_SERVICES_ID: 'com.example.rounds.web', APPLE_TEAM_ID: 'ABCDE12345', APPLE_KEY_ID: 'KEY1234567' };
  const warn = console.warn; const warnings = []; console.warn = (message) => warnings.push(message);
  try {
    for (const pasted of [pem, pem.replace(/\n/g, '\\n'), pem.replace(/\n/g, ' '), body.join('\n'), body.join('')]) {
      const { apple } = oauthSettings({ ...base, APPLE_PRIVATE_KEY: pasted });
      assert.ok(apple, 'a pasted key was refused');
      assert.equal(appleClientSecret(apple).split('.').length, 3);
    }
    assert.deepEqual(warnings, []);
    // The .p8's lines landed in the wrong settings (a bulk paste): Apple is off, the server would start, no value is logged.
    const scrambled = { APPLE_SERVICES_ID: `${body[0]}\n`, APPLE_TEAM_ID: body[1], APPLE_KEY_ID: body[2], APPLE_PRIVATE_KEY: body[2].slice(-8) };
    const result = oauthSettings(scrambled);
    assert.equal(result.apple, null);
    assert.equal(result.problems.length, 4);
    assert.equal(warnings.length, 1);
    for (const line of body) assert.ok(!warnings[0].includes(line), 'a key line was logged');
  } finally { console.warn = warn; }
});

test('iPhone notices: "sign out other devices" and removal from staff forget the person’s phones', async (t) => {
  const sent = [];
  const apns = { async send(device, payload) { sent.push({ device, kind: payload.kind }); return { status: 200, reason: '' }; }, close() {} };
  const { call, session, signUp, invite, placeOrder, ownerCookie, ownerManager, cookieOf } = await setup(t, { apns });
  const phone = (n) => n.toString(16).padStart(2, '0').repeat(32);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  const sam = await signUp('sam@example.com', 'Sam Reyes');
  const link = await invite('bartender', 'Sam');
  assert.equal((await call('/api/invites/accept', { cookie: sam, body: { token: link.token } })).status, 200);
  const bar = (await session(sam, 'bartender')).body.data;
  assert.equal((await call('/api/push/app', { cookie: sam, token: bar.token, body: { token: phone(1) } })).status, 200);

  const guestCookie = await signUp('guest@example.com', 'Guest');
  const guest = (await session(guestCookie, 'customer')).body.data;
  assert.equal((await call('/api/push/app', { cookie: guestCookie, token: guest.token, body: { token: phone(2) } })).status, 200);
  await placeOrder(guestCookie, guest.token);
  await settle();
  assert.deepEqual(sent.map((entry) => entry.device), [phone(1)], 'Sam’s phone hears about the new order');

  // Sam is removed from the staff: his phone hears nothing more from this bar.
  assert.equal((await call('/api/staff/remove', { cookie: ownerCookie, token: ownerManager.token, body: { userId: bar.actor.id } })).status, 200);
  await placeOrder(guestCookie, guest.token);
  await settle();
  assert.deepEqual(sent.map((entry) => entry.device), [phone(1)]);

  // The guest signs out every other device from a laptop: the phone is forgotten as well (the app in hand binds itself again).
  const laptop = cookieOf(await call('/api/login', { body: { username: 'guest@example.com', password: guestPassword } }));
  assert.equal((await call('/api/account/sign-out-others', { cookie: laptop, body: {} })).body.data.ended, 1);
  const again = (await session(laptop, 'customer')).body.data;
  assert.deepEqual((await call('/api/push/app/remove', { cookie: laptop, token: again.token, body: { token: phone(2) } })).body.data, { removed: 0 });
});

test('break round 2: junk staff ids, a used invite after removal, lookalike emails and blank-looking names', async (t) => {
  const { call, session, signUp, invite, ownerCookie, ownerManager } = await setup(t);
  // Wrong types are refused, never a server error.
  for (const userId of [{}, [], 42, null]) {
    assert.equal((await call('/api/staff/remove', { cookie: ownerCookie, token: ownerManager.token, body: { userId } })).status, 404);
    assert.equal((await call('/api/staff/invites/revoke', { cookie: ownerCookie, token: ownerManager.token, body: { id: userId } })).status, 404);
  }
  // Removed staff replaying their own used invite are told it is used, not "joined".
  const sam = await signUp('sam@example.com', 'Sam Reyes');
  const link = await invite('bartender', 'Sam');
  assert.equal((await call('/api/invites/accept', { cookie: sam, body: { token: link.token } })).status, 200);
  assert.equal((await call('/api/invites/accept', { cookie: sam, body: { token: link.token } })).status, 200, 'accepting twice while still staff is harmless');
  const bar = (await session(sam, 'bartender')).body.data;
  assert.equal((await call('/api/staff/remove', { cookie: ownerCookie, token: ownerManager.token, body: { userId: bar.actor.id } })).status, 200);
  const replay = await call('/api/invites/accept', { cookie: sam, body: { token: link.token } });
  assert.equal(replay.body.error?.code, 'INVITE_USED');
  // One address, two Unicode spellings: one account.
  const composed = 'jos\u00e9@example.com';
  const decomposed = 'jose\u0301@example.com';
  assert.equal((await call('/api/signup', { body: { email: composed, password: guestPassword, name: 'José', adult: true } })).status, 200);
  assert.equal((await call('/api/signup', { body: { email: decomposed, password: guestPassword, name: 'José', adult: true } })).body.error?.code, 'EMAIL_TAKEN');
  assert.equal((await call('/api/login', { body: { username: decomposed, password: guestPassword } })).status, 200);
  // Names that draw nothing, or only reorder text, are refused; direction marks inside a real name are dropped.
  for (const name of ['\u200b\u200b', '\u202e', '\u3164', ' \u2066\u2069 ']) {
    assert.equal((await call('/api/signup', { body: { email: `n${name.codePointAt(0)}@example.com`, password: guestPassword, name, adult: true } })).body.error?.code, 'NAME_REQUIRED', JSON.stringify(name));
  }
  const signed = await call('/api/signup', { body: { email: 'kim@example.com', password: guestPassword, name: 'Kim \u202eLee', adult: true } });
  assert.equal(signed.status, 200);
  assert.equal(signed.body.data.name, 'Kim Lee');
});

// Game-the-system round (2026-12-11): the age check was only in the page. A Google or Apple account that has not said it is
// 21 or older gets no order and no tab from the API either.
test('game round: no order or tab before the guest confirms they are 21 or older, whatever the page does', async (t) => {
  const fake = fakeProviders();
  const google = { clientId: 'client-123.apps.googleusercontent.com', clientSecret: 'test-secret' };
  const { call, cookieOf, session, placeOrder } = await setup(t, { oauth: { google, apple: null, fetchImpl: fake.fetchImpl } });
  const flow = await startFlow(call, cookieOf, 'google');
  fake.answer(() => ({ iss: 'https://accounts.google.com', aud: google.clientId, sub: 'g-age', email: 'young@gmail.com', email_verified: true,
    name: 'Young Guest', exp: Math.floor(Date.now() / 1000) + 600, nonce: flow.nonce }));
  const cookie = cookieOf(await call(`/auth/google/callback?state=${flow.state}&code=abc`, { cookie: flow.binder, headers: { 'Sec-Fetch-Site': 'cross-site' } }));
  assert.equal((await call('/api/account', { cookie })).body.data.adultConfirmed, false);
  const { token } = (await session(cookie, 'customer')).body.data;
  const item = (await call('/api/menu', { cookie })).body.data.items.find((entry) => entry.available && !entry.requiredModifier);
  const order = await call('/api/orders', { cookie, token, body: { items: [{ itemId: item.id, quantity: 1 }], tipBps: 2000, lastName: 'Guest', idempotencyKey: crypto.randomUUID() } });
  assert.equal(order.status, 403);
  assert.equal(order.body.error.code, 'AGE_REQUIRED');
  const tab = await call('/api/tabs', { cookie, token, body: { firstName: 'Young', lastName: 'Guest', idempotencyKey: crypto.randomUUID() } });
  assert.equal(tab.status, 403);
  assert.equal(tab.body.error.code, 'AGE_REQUIRED');
  assert.equal((await call('/api/account/confirm-age', { cookie, body: {} })).status, 200);
  assert.ok((await placeOrder(cookie, token)).id);
});

// User decision (2026-12-11): only the owner waives a close-out that Toast disagreed with. An invited manager still runs the
// close-out and can waive a night Toast could not be reached for.
test('only the owner waives a close-out with a Toast discrepancy', async (t) => {
  const { call, session, signUp, invite, ownerCookie, ownerManager } = await setup(t);
  const kim = await signUp('kim@example.com', 'Kim');
  await call('/api/invites/accept', { cookie: kim, body: { token: (await invite('manager', 'Kim')).token } });
  const manager = (await session(kim, 'manager')).body.data;
  const as = (who) => (path, body) => call(path, { cookie: who === 'kim' ? kim : ownerCookie, token: who === 'kim' ? manager.token : ownerManager.token, body });
  const kimCall = as('kim');
  const ownerCall = as('owner');
  const imported = (await kimCall('/api/menu/import', {})).body.data;
  await kimCall(`/api/menu/imports/${imported.id}/publish`, {});
  const espresso = (await kimCall('/api/menu/source')).body.data.items.find((item) => item.name === 'THE Espresso Marini');
  await kimCall('/api/menu/enabled', { itemId: espresso.itemId, enabled: true });
  assert.equal((await kimCall('/api/config', { posRoute: 'toast_closeout' })).status, 200);
  const guestCookie = await signUp('guest@example.com', 'Gus Guest');
  const guest = (await session(guestCookie, 'customer')).body.data;
  const placed = (await call('/api/orders', { cookie: guestCookie, token: guest.token,
    body: { items: [{ itemId: espresso.itemId, quantity: 1 }], tipBps: 2000, lastName: 'Guest', idempotencyKey: crypto.randomUUID() } })).body.data;
  const bartender = (await session(ownerCookie, 'bartender')).body.data;
  assert.equal((await call(`/api/orders/${placed.id}/claim`, { cookie: ownerCookie, token: bartender.token, body: { version: placed.version, eligible: true } })).status, 200);
  const today = (await kimCall('/api/closeouts')).body.data.businessDate;
  const issued = (await kimCall(`/api/closeouts/${today}/issue`, {})).body.data;
  assert.equal((await kimCall('/api/simulator/toast/enter', { closeoutId: issued.id, mistake: 'wrong_tip' })).status, 200);
  await kimCall(`/api/closeouts/${issued.id}/entered`, { revision: issued.revision });
  const flagged = (await kimCall(`/api/closeouts/${issued.id}/verify`, {})).body.data;
  assert.equal(flagged.state, 'discrepancy');
  const refused = await kimCall(`/api/closeouts/${issued.id}/waive`, { revision: flagged.revision, reason: 'Toast was slow tonight' });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, 'owner_required');
  assert.equal((await kimCall(`/api/closeouts/${issued.id}`)).body.data?.state ?? 'discrepancy', 'discrepancy');
  const waived = await ownerCall(`/api/closeouts/${issued.id}/waive`, { revision: flagged.revision, reason: 'Tip corrected in Toast by hand' });
  assert.equal(waived.status, 200, JSON.stringify(waived.body));
  assert.equal(waived.body.data.state, 'waived');
});

test('sealed Apple tokens open only with the same key and the full 16-byte tag', () => {
  const [one, two] = [generateKeyPairSync('ec', { namedCurve: 'P-256' }), generateKeyPairSync('ec', { namedCurve: 'P-256' })]
    .map(({ privateKey }) => tokenSealer(privateKey.export({ type: 'pkcs8', format: 'pem' })));
  const sealed = one.seal('rt-secret');
  assert.equal(one.open(sealed), 'rt-secret');
  assert.notEqual(one.seal('rt-secret'), sealed);
  assert.equal(two.open(sealed), null);
  const [version, iv, body, tag] = sealed.split('.');
  assert.equal(one.open([version, iv, body, Buffer.from(tag, 'base64url').subarray(0, 4).toString('base64url')].join('.')), null);
  assert.equal(one.open([version, iv, body.slice(0, -2) + (body.endsWith('A') ? 'BA' : 'AA'), tag].join('.')), null);
  assert.equal(one.open('rt-secret'), null);
});
