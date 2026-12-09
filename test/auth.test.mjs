import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { hashPassword, verifyPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';

// Test-only credentials, never used anywhere else.
const username = 'owner-test';
const password = 'correct horse 42';

test('password hashes are salted scrypt and verify only the right password', async () => {
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.match(first, /^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, second);
  assert.ok(!first.includes(password));
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword('correct horse 43', first), false);
  assert.equal(await verifyPassword(password, 'not-a-hash'), false);
  assert.equal(await verifyPassword(password, 'scrypt$1$1$1$AAAA$AAAA'), false);
  await assert.rejects(() => hashPassword('short'), /at least 8/);
});

async function setup(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-auth-'));
  const owner = { username, passwordHash: await hashPassword(password) };
  const app = await createApplication({ dataDir, workerInterval: 0, owner, ...options });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(path, { body, cookie, token } = {}) {
    const headers = { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(token ? { 'X-Rounds-Session': token } : {}) };
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json(), setCookie: response.headers.get('set-cookie') };
  }
  const signIn = async (remember = false) => {
    const result = await call('/api/login', { body: { username, password, remember } });
    assert.equal(result.status, 200);
    return { ...result, cookie: result.setCookie.split(';')[0] };
  };
  return { call, signIn, url };
}

test('with an owner account every API except health and sign-in needs the sign-in cookie', async (t) => {
  const { call, signIn } = await setup(t);
  assert.equal((await call('/api/health')).status, 200);
  for (const path of ['/api/menu', '/api/orders', '/api/dashboard']) {
    const result = await call(path);
    assert.equal(result.status, 401, path);
    assert.equal(result.body.error.code, 'SIGN_IN_REQUIRED');
  }
  assert.equal((await call('/api/session', { body: { role: 'manager' } })).status, 401);
  assert.equal((await call('/api/account')).body.error.code, 'SIGN_IN_REQUIRED');
  // A role session made while signed in stops working once the account cookie is gone.
  const { cookie } = await signIn();
  const manager = (await call('/api/session', { body: { role: 'manager' }, cookie })).body.data;
  assert.equal((await call('/api/dashboard', { cookie, token: manager.token })).status, 200);
  assert.equal((await call('/api/dashboard', { token: manager.token })).status, 401);
  const account = (await call('/api/account', { cookie })).body.data;
  assert.deepEqual({ username: account.username, required: account.required, owner: account.owner }, { username, required: true, owner: true });
});

test('sign-in sets a locked-down cookie; remember me keeps it for 30 days, otherwise it ends with the browser', async (t) => {
  const { call, signIn } = await setup(t);
  const plain = await signIn(false);
  assert.match(plain.setCookie, /^rounds_account=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/);
  const remembered = await signIn(true);
  assert.match(remembered.setCookie, /; Max-Age=2592000$/);
  assert.notEqual(plain.cookie, remembered.cookie);
  // Sign-in is case-insensitive on the username only.
  assert.equal((await call('/api/login', { body: { username: username.toUpperCase(), password } })).status, 200);
  assert.equal((await call('/api/login', { body: { username, password: password.toUpperCase() } })).status, 401);
  const out = await call('/api/logout', { body: {}, cookie: remembered.cookie });
  assert.equal(out.status, 200);
  assert.match(out.setCookie, /^rounds_account=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0$/);
  assert.equal((await call('/api/account', { cookie: remembered.cookie })).status, 401);
  assert.equal((await call('/api/account', { cookie: plain.cookie })).status, 200);
});

// Guests at a bar share one Wi-Fi address, so the lock counts per account (10) and per address (20), not 5 per address.
test('wrong passwords give one message and ten failures lock sign-in for that account', async (t) => {
  const { call } = await setup(t);
  const wrongUser = await call('/api/login', { body: { username: 'someone', password } });
  const wrongPassword = await call('/api/login', { body: { username, password: 'nope nope nope' } });
  assert.equal(wrongUser.status, 401);
  assert.deepEqual(wrongUser.body, wrongPassword.body);
  assert.equal(wrongUser.setCookie, null);
  for (let attempt = 0; attempt < 9; attempt += 1) await call('/api/login', { body: { username, password: 'nope nope nope' } });
  const locked = await call('/api/login', { body: { username, password } });
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error.code, 'SIGN_IN_LOCKED');
  assert.equal((await call('/api/login', { body: { username, password: 123 } })).status, 429);
});

test('a burst of parallel wrong passwords cannot get past the ten-attempt account limit', async (t) => {
  const { call } = await setup(t);
  const results = await Promise.all(Array.from({ length: 30 }, () => call('/api/login', { body: { username, password: 'nope nope nope' } })));
  const statuses = results.map((result) => result.status);
  assert.equal(statuses.filter((status) => status === 401).length, 10);
  assert.equal(statuses.filter((status) => status === 429).length, 20);
});

test('twenty wrong passwords from one address lock that address, whichever accounts they try', async (t) => {
  const { call } = await setup(t);
  for (let attempt = 0; attempt < 20; attempt += 1) {
    assert.equal((await call('/api/login', { body: { username: `guest${attempt}@example.com`, password: 'nope nope nope' } })).status, 401);
  }
  assert.equal((await call('/api/login', { body: { username, password } })).status, 429);
});

// fetch() will not send a custom Host header, so the proxy's request is made with node:http.
function raw(url, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((accept, reject) => {
    const request = httpRequest(url + path, { method, headers }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => accept({ status: response.statusCode, headers: response.headers, body: JSON.parse(text) }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

test('a public address is refused without an owner account and accepted with one', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-auth-'));
  let app = null;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  await assert.rejects(() => createApplication({ dataDir, workerInterval: 0, publicHost: 'rounds-demo.onrender.com' }), /owner sign-in/);
  const owner = { username, passwordHash: await hashPassword(password) };
  app = await createApplication({ dataDir, workerInterval: 0, owner, publicHost: 'rounds-demo.onrender.com' });
  const url = await app.listen(0);
  // Behind the host's HTTPS proxy: the public host name is accepted and the cookie is Secure.
  const response = await raw(url, '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Host: 'rounds-demo.onrender.com', Origin: 'https://rounds-demo.onrender.com' }, body: JSON.stringify({ username, password }) });
  assert.equal(response.status, 200);
  assert.match(response.headers['set-cookie'][0], /; Secure/);
  const foreign = await raw(url, '/api/health', { headers: { Host: 'evil.example' } });
  assert.equal(foreign.status, 403);
});

test('without an owner account the local demo works as before and says sign-in is not required', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-auth-'));
  const app = await createApplication({ dataDir, workerInterval: 0 });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const account = await (await fetch(`${url}/api/account`)).json();
  assert.deepEqual(account.data, { username: null, required: false });
  assert.equal((await fetch(`${url}/api/menu`)).status, 200);
});
