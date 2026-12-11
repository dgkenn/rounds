import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';

// Face ID sign-in with passkeys (docs/superpowers/specs/2026-12-11-passkeys-design.md), driven by a software authenticator:
// an ES256 key and hand-built WebAuthn messages, so every rule can be broken on purpose.
const owner = { username: 'owner-test', password: 'correct horse 42' };
const guestPassword = 'guest password 9';
const sha256 = (data) => createHash('sha256').update(data).digest();
const b64 = (data) => Buffer.from(data).toString('base64url');

// Just enough CBOR for an attestation object and a COSE key: unsigned and negative ints, bytes, text, maps.
function cbor(value) {
  const head = (major, length) => {
    if (length < 24) return Buffer.from([(major << 5) | length]);
    if (length < 256) return Buffer.from([(major << 5) | 24, length]);
    return Buffer.from([(major << 5) | 25, length >> 8, length & 255]);
  };
  if (typeof value === 'number') return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return Buffer.concat([head(2, value.length), Buffer.from(value)]);
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([key, entry]) => [cbor(key), cbor(entry)])]);
}

const UP = 0x01, UV = 0x04, AT = 0x40;
function authenticator({ counter = 0 } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const id = randomBytes(32);
  const state = { counter, privateKey, id: b64(id), userHandle: null };
  const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
  const count = () => { const out = Buffer.alloc(4); out.writeUInt32BE(state.counter); return out; };
  state.create = (options, { origin, flags = UP | UV | AT, rpId = options.rp.id } = {}) => {
    state.userHandle = options.user.id;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }));
    const authData = Buffer.concat([sha256(rpId), Buffer.from([flags]), count(), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
    const attestationObject = cbor(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return { id: state.id, rawId: state.id, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64(clientDataJSON), attestationObject: b64(attestationObject), transports: ['internal', 'hybrid'] } };
  };
  state.get = (options, { origin, flags = UP | UV, rpId = options.rpId, challenge = options.challenge } = {}) => {
    if (state.counter) state.counter += 1;
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }));
    const authenticatorData = Buffer.concat([sha256(rpId), Buffer.from([flags]), count()]);
    const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey);
    return { id: state.id, rawId: state.id, type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authenticatorData), signature: b64(signature), userHandle: state.userHandle } };
  };
  return state;
}

async function setup(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-passkeys-'));
  const app = await createApplication({ dataDir, workerInterval: 0, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) }, ...options });
  const url = await app.listen(0);
  const origin = url.replace(/\/$/, '');
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(path, { body, cookie, token, agent } = {}) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(token ? { 'X-Rounds-Session': token } : {}),
      ...(agent ? { 'User-Agent': agent } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: response.status, body: parsed, setCookie: response.headers.getSetCookie() };
  }
  const cookieOf = (result, name = 'rounds_account') => result.setCookie.find((value) => value.startsWith(`${name}=`))?.split(';')[0];
  const signUp = async (email, name = 'Ada Okafor') => {
    const result = await call('/api/signup', { body: { email, password: guestPassword, name, adult: true } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return cookieOf(result);
  };
  // Add a passkey to the signed-in account: the password, then the phone makes the credential.
  const addPasskey = async (cookie, key, { password = guestPassword, create = {} } = {}) => {
    const options = await call('/api/account/passkey-options', { cookie, body: { password } });
    if (options.status !== 200) return options;
    return call('/api/account/passkey', { cookie, agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', body: { response: key.create(options.body.data, { origin, ...create }) } });
  };
  // A new browser asks for a challenge, the phone signs it, and the browser sends it back with its own cookie.
  const signInWith = async (key, { get = {}, remember = true, binder } = {}) => {
    const options = await call('/api/passkeys/options', { body: { remember } });
    assert.equal(options.status, 200, JSON.stringify(options.body));
    const cookie = binder ?? cookieOf(options, 'rounds_passkey');
    const result = await call('/api/passkeys/sign-in', { cookie, body: { response: key.get(options.body.data, { origin, ...get }) } });
    return { ...result, options: options.body.data, binderCookie: cookieOf(options, 'rounds_passkey') };
  };
  return { app, url, origin, call, cookieOf, signUp, addPasskey, signInWith };
}

test('a guest adds Face ID with their password, then signs in with it alone and gets their own account', async (t) => {
  const { call, cookieOf, signUp, addPasskey, signInWith } = await setup(t);
  const cookie = await signUp('ada@example.com');
  const key = authenticator();
  const added = await addPasskey(cookie, key);
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(added.body.data.passkeys.length, 1);
  assert.equal(added.body.data.passkeys[0].name, 'iPhone');
  assert.equal(added.body.data.passkeys[0].id, key.id);
  const signedIn = await signInWith(key);
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  const session = cookieOf(signedIn);
  assert.ok(session);
  const account = (await call('/api/account', { cookie: session })).body.data;
  assert.equal(account.email, 'ada@example.com');
  assert.ok(account.passkeys[0].lastUsedAt);
  // The options ask for Face ID (user verification) and name the site; nothing personal is in them.
  assert.equal(signedIn.options.userVerification, 'required');
  assert.equal(JSON.stringify(signedIn.options).includes('ada@'), false);
});

test('a sign-in challenge works once, only in the browser that asked for it, and only from this site', async (t) => {
  const { call, origin, cookieOf, signUp, addPasskey } = await setup(t);
  const cookie = await signUp('ada@example.com');
  const key = authenticator();
  assert.equal((await addPasskey(cookie, key)).status, 200);
  const ask = async () => {
    const options = await call('/api/passkeys/options', { body: {} });
    return { options: options.body.data, binder: cookieOf(options, 'rounds_passkey') };
  };
  // Replayed: the same signed answer a second time.
  const first = await ask();
  const answer = key.get(first.options, { origin });
  assert.equal((await call('/api/passkeys/sign-in', { cookie: first.binder, body: { response: answer } })).status, 200);
  const replay = await call('/api/passkeys/sign-in', { cookie: first.binder, body: { response: answer } });
  assert.equal(replay.status, 401);
  assert.equal(replay.body.error.code, 'PASSKEY_FAILED');
  // Another browser's cookie with this challenge; then no cookie at all.
  const [mine, theirs] = [await ask(), await ask()];
  assert.equal((await call('/api/passkeys/sign-in', { cookie: theirs.binder, body: { response: key.get(mine.options, { origin }) } })).status, 401);
  assert.equal((await call('/api/passkeys/sign-in', { body: { response: key.get((await ask()).options, { origin }) } })).status, 401);
  // Signed for another site, or for another relying party.
  const other = await ask();
  assert.equal((await call('/api/passkeys/sign-in', { cookie: other.binder, body: { response: key.get(other.options, { origin: 'https://rounds.example' }) } })).status, 401);
  const relying = await ask();
  assert.equal((await call('/api/passkeys/sign-in', { cookie: relying.binder, body: { response: key.get(relying.options, { origin, rpId: 'rounds.example' }) } })).status, 401);
  // A challenge this server never gave out.
  const made = await ask();
  assert.equal((await call('/api/passkeys/sign-in', { cookie: made.binder, body: { response: key.get(made.options, { origin, challenge: b64(randomBytes(32)) }) } })).status, 401);
});

test('Face ID means user verification: a bare tap neither adds a passkey nor signs in', async (t) => {
  const { signUp, addPasskey, signInWith } = await setup(t);
  const cookie = await signUp('ada@example.com');
  const tapOnly = authenticator();
  const refused = await addPasskey(cookie, tapOnly, { create: { flags: UP | AT } });
  assert.equal(refused.status, 400);
  const key = authenticator();
  assert.equal((await addPasskey(cookie, key)).status, 200);
  const result = await signInWith(key, { get: { flags: UP } });
  assert.equal(result.status, 401);
});

test('a passkey that keeps a counter must count up; a cloned key replaying an old count is refused', async (t) => {
  const { signUp, addPasskey, signInWith } = await setup(t);
  const cookie = await signUp('ada@example.com');
  const key = authenticator({ counter: 4 });
  assert.equal((await addPasskey(cookie, key)).status, 200);
  assert.equal((await signInWith(key)).status, 200); // 5
  key.counter -= 1; // the next answer says 5 again
  assert.equal((await signInWith(key)).status, 401);
  assert.equal((await signInWith(key)).status, 200); // 6
});

test('adding a passkey needs the password (or a fresh sign-in), and the owner cannot add one', async (t) => {
  const { call, origin, cookieOf, signUp, addPasskey } = await setup(t);
  const cookie = await signUp('ada@example.com');
  const wrong = await addPasskey(cookie, authenticator(), { password: 'not it at all' });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error.code, 'WRONG_PASSWORD');
  assert.equal((await addPasskey(cookie, authenticator(), { password: '' })).status, 403);
  // Without being signed in at all.
  assert.equal((await call('/api/account/passkey-options', { body: { password: guestPassword } })).status, 401);
  const ownerCookie = cookieOf(await call('/api/login', { body: { username: owner.username, password: owner.password } }));
  const ownerTry = await call('/api/account/passkey-options', { cookie: ownerCookie, body: { password: owner.password } });
  assert.equal(ownerTry.status, 403);
  // A registration challenge belongs to the account that asked for it.
  const other = await signUp('bea@example.com', 'Bea Lindqvist');
  const options = (await call('/api/account/passkey-options', { cookie, body: { password: guestPassword } })).body.data;
  const key = authenticator();
  const stolen = await call('/api/account/passkey', { cookie: other, body: { response: key.create(options, { origin }) } });
  assert.equal(stolen.status, 400);
});

test('a removed passkey or a deleted account cannot sign in, and nobody removes another account\'s passkey', async (t) => {
  const { call, signUp, addPasskey, signInWith } = await setup(t);
  const ada = await signUp('ada@example.com');
  const bea = await signUp('bea@example.com', 'Bea Lindqvist');
  const [adaKey, beaKey] = [authenticator(), authenticator()];
  assert.equal((await addPasskey(ada, adaKey)).status, 200);
  assert.equal((await addPasskey(bea, beaKey)).status, 200);
  const crossed = await call('/api/account/passkey-remove', { cookie: bea, body: { id: adaKey.id } });
  assert.equal(crossed.status, 404);
  assert.equal((await signInWith(adaKey)).status, 200);
  const removed = await call('/api/account/passkey-remove', { cookie: ada, body: { id: adaKey.id } });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.data.passkeys, []);
  const unknown = await signInWith(adaKey);
  assert.equal(unknown.status, 401);
  assert.equal(unknown.body.error.code, 'PASSKEY_UNKNOWN');
  // Bea deletes her account: her passkey goes with it.
  assert.equal((await call('/api/account/delete', { cookie: bea, body: { password: guestPassword, confirm: 'DELETE' } })).status, 200);
  assert.equal((await signInWith(beaKey)).body.error.code, 'PASSKEY_UNKNOWN');
  // The same passkey cannot be added to a second account.
  const cara = await signUp('cara@example.com', 'Cara Diaz');
  const key = authenticator();
  assert.equal((await addPasskey(ada, key)).status, 200);
  assert.equal((await addPasskey(cara, key)).status, 409);
});

test('the demo world never reaches passkeys', async (t) => {
  const { call, signUp, addPasskey } = await setup(t, { demo: true });
  const cookie = await signUp('ada@example.com');
  assert.equal((await addPasskey(cookie, authenticator())).status, 200);
  const demo = (await call('/api/demo/session', { body: { role: 'customer' } })).body.data.token;
  for (const path of ['/api/passkeys/options', '/api/passkeys/sign-in', '/api/account/passkey-options', '/api/account/passkey', '/api/account/passkey-remove']) {
    const result = await call(path, { token: demo, body: {} });
    assert.equal(result.status, 403, path);
    assert.equal(result.body.error.code, 'DEMO_ONLY', path);
  }
});

test('passkey answers of the wrong shape are refused before any check, and failures count toward the sign-in lockout', async (t) => {
  const { call, cookieOf } = await setup(t);
  for (const response of [null, 'text', [], { id: 'x' }, { id: 'a'.repeat(40), rawId: 'b'.repeat(40), type: 'public-key', response: {} }]) {
    const options = await call('/api/passkeys/options', { body: {} });
    const result = await call('/api/passkeys/sign-in', { cookie: cookieOf(options, 'rounds_passkey'), body: { response } });
    assert.equal(result.status, 400, JSON.stringify(response));
  }
  let locked = false;
  for (let attempt = 0; attempt < 30 && !locked; attempt += 1) {
    const key = authenticator();
    const options = await call('/api/passkeys/options', { body: {} });
    if (options.status === 429) { locked = true; break; }
    const result = await call('/api/passkeys/sign-in', { cookie: cookieOf(options, 'rounds_passkey'), body: { response: key.get(options.body.data, { origin: 'http://x' }) } });
    if (result.status === 429) locked = true;
  }
  assert.ok(locked, 'repeated failed passkey sign-ins lock the address like wrong passwords');
});

test('two sign-ins racing with the same counter: only one gets in', async (t) => {
  const { call, origin, cookieOf, signUp, addPasskey } = await setup(t);
  const cookie = await signUp('ada@example.com');
  const key = authenticator({ counter: 7 });
  assert.equal((await addPasskey(cookie, key)).status, 200);
  const asks = await Promise.all([1, 2].map(() => call('/api/passkeys/options', { body: {} })));
  // Both answers say 8: a cloned key used twice at once.
  const answers = asks.map((ask) => { const answer = key.get(ask.body.data, { origin }); key.counter -= 1; return answer; });
  const results = await Promise.all(asks.map((ask, index) => call('/api/passkeys/sign-in', { cookie: cookieOf(ask, 'rounds_passkey'), body: { response: answers[index] } })));
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 401]);
});

test('an account with no password (Google or Apple) adds Face ID only within 15 minutes of signing in', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { Identity } = await import('../src/identity.mjs');
  const db = new DatabaseSync(':memory:');
  const identity = new Identity(db, { owner: null, venues: { oconnors: "O'Connor's" } });
  const userId = identity.externalSignIn({ provider: 'apple', sub: 'apple-sub-1', email: 'sam@example.com', emailVerified: true, name: 'Sam' });
  const fresh = identity.createSession(userId, true);
  await identity.confirmForPasskey(userId, undefined, fresh);
  // Sixteen minutes later.
  db.prepare('UPDATE user_sessions SET expires_at = expires_at - ?').run(16 * 60_000);
  await assert.rejects(identity.confirmForPasskey(userId, undefined, fresh), (error) => error.code === 'SIGN_IN_AGAIN');
  // Another account's fresh session doesn't count.
  const other = identity.externalSignIn({ provider: 'google', sub: 'google-sub-2', email: 'kim@example.com', emailVerified: true, name: 'Kim' });
  await assert.rejects(identity.confirmForPasskey(userId, undefined, identity.createSession(other, false)), (error) => error.code === 'SIGN_IN_AGAIN');
  db.close();
});

// Independent review: a passkey is a way in, so the paths that lock everyone else out of an account remove it too.
test('a passkey added before the owner proved the email goes when they take the account back', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { Identity } = await import('../src/identity.mjs');
  const db = new DatabaseSync(':memory:');
  const identity = new Identity(db, { owner: null, venues: { oconnors: "O'Connor's" } });
  const key = (name) => ({ id: randomBytes(32).toString('base64url'), publicKey: new Uint8Array(randomBytes(77)), counter: 0, transports: ['internal'], name });
  // Someone signs up with another person's email, never confirms it, and adds their own passkey.
  const squatted = await identity.signUp({ email: 'victim@example.com', password: guestPassword, name: 'Not Victim', adult: true });
  identity.addPasskey(squatted, key('Attacker phone'));
  // The real owner signs in with Google, which proves the address: the stranger's passkey is gone.
  assert.equal(identity.externalSignIn({ provider: 'google', sub: 'google-victim', email: 'victim@example.com', emailVerified: true, name: 'Victim' }), squatted);
  assert.deepEqual(identity.passkeysFor(squatted), []);
  // A confirmed account linking Google keeps its passkeys: nothing was in doubt.
  const confirmed = await identity.signUp({ email: 'kim@example.com', password: guestPassword, name: 'Kim', adult: true });
  identity.verifyEmail(identity.createVerification(confirmed).token, confirmed);
  identity.addPasskey(confirmed, key('Kim phone'));
  identity.externalSignIn({ provider: 'apple', sub: 'apple-kim', email: 'kim@example.com', emailVerified: true, name: 'Kim' });
  assert.equal(identity.passkeysFor(confirmed).length, 1);
  // A password reset signs every device out, and every passkey goes with them.
  await identity.resetPassword(identity.createPasswordReset('kim@example.com').token, 'a brand new password 7');
  assert.deepEqual(identity.passkeysFor(confirmed), []);
  db.close();
});

test('a Google or Apple account adds a first password only within 15 minutes of signing in', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { Identity } = await import('../src/identity.mjs');
  const db = new DatabaseSync(':memory:');
  const identity = new Identity(db, { owner: null, venues: { oconnors: "O'Connor's" } });
  const userId = identity.externalSignIn({ provider: 'google', sub: 'google-sam', email: 'sam@example.com', emailVerified: true, name: 'Sam' });
  const session = identity.createSession(userId, true);
  db.prepare('UPDATE user_sessions SET expires_at = expires_at - ?').run(16 * 60_000);
  // A stolen, older session can't set a password and then use it to add Face ID.
  await assert.rejects(identity.setPassword(userId, { next: 'thief password 12' }, session), (error) => error.code === 'SIGN_IN_AGAIN');
  await identity.setPassword(userId, { next: 'my own password 12' }, identity.createSession(userId, false));
  db.close();
});

// Review nit, closed 2026-12-11: removing a passkey also ends the sign-ins it opened on other devices (a lost phone), so
// "Remove" really takes that phone off the account. The device doing the removing stays signed in, and so do sign-ins made
// with a password.
test('removing a passkey signs out the other devices it signed in, and nothing else', async (t) => {
  const { call, cookieOf, signUp, addPasskey, signInWith } = await setup(t);
  const laptop = await signUp('ada@example.com');
  const phoneKey = authenticator();
  const otherKey = authenticator();
  assert.equal((await addPasskey(laptop, phoneKey)).status, 200);
  assert.equal((await addPasskey(laptop, otherKey)).status, 200);
  const lostPhone = cookieOf(await signInWith(phoneKey));
  const lostPhoneAgain = cookieOf(await signInWith(phoneKey));
  const tablet = cookieOf(await signInWith(otherKey));
  const password = cookieOf(await call('/api/login', { body: { username: 'ada@example.com', password: guestPassword } }));
  for (const cookie of [lostPhone, lostPhoneAgain, tablet, password]) assert.equal((await call('/api/account', { cookie })).status, 200);

  // From the laptop: remove the lost phone's passkey. Both of its sign-ins end; the rest stay.
  assert.equal((await call('/api/account/passkey-remove', { cookie: laptop, body: { id: phoneKey.id } })).status, 200);
  assert.equal((await call('/api/account', { cookie: lostPhone })).status, 401);
  assert.equal((await call('/api/account', { cookie: lostPhoneAgain })).status, 401);
  for (const cookie of [laptop, tablet, password]) assert.equal((await call('/api/account', { cookie })).status, 200);

  // Removing a passkey from the device it signed in keeps that device signed in (it just took the passkey off).
  assert.equal((await call('/api/account/passkey-remove', { cookie: tablet, body: { id: otherKey.id } })).status, 200);
  assert.equal((await call('/api/account', { cookie: tablet })).status, 200);
});
