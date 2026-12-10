import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';
import { createMailer, resetEmail } from '../src/email.mjs';

// Email verification and password reset. Test-only credentials, never used anywhere else.
const owner = { username: 'owner-test', password: 'correct horse 42' };
const guestPassword = 'guest password 9';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const linkToken = (message, kind) => message.text.match(new RegExp(`#${kind}=([A-Za-z0-9_-]{43})`))?.[1];

async function setup(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-email-'));
  const app = await createApplication({ dataDir, workerInterval: 0, owner: { username: owner.username, passwordHash: await hashPassword(owner.password) }, ...options });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  async function call(path, { body, cookie, token } = {}) {
    const response = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'manual', headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(token ? { 'X-Rounds-Session': token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const result = { status: response.status, body: await response.json().catch(() => null), setCookie: response.headers.getSetCookie() };
    // A reset link is made just after the answer is sent (so its timing says nothing); let that work finish.
    await new Promise((resolve) => setImmediate(resolve));
    return result;
  }
  const cookieOf = (result) => result.setCookie.find((value) => value.startsWith('rounds_account='))?.split(';')[0];
  const signUp = async (email, name = 'Ada Okafor') => {
    const result = await call('/api/signup', { body: { email, password: guestPassword, name, adult: true } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return cookieOf(result);
  };
  const signIn = async (email, password = guestPassword) => call('/api/login', { body: { username: email, password } });
  const outbox = () => app.mailer.outbox;
  const latest = (to, kind) => {
    const message = outbox().latest(to);
    return message && linkToken(message, kind);
  };
  // A second connection to the database file, as anyone who got a copy of it would read it.
  const tokenRows = () => {
    const db = new DatabaseSync(join(dataDir, 'sessions.sqlite'), { readOnly: true });
    try { return db.prepare('SELECT * FROM email_tokens ORDER BY created_at').all().map((row) => ({ ...row })); } finally { db.close(); }
  };
  const ownerCookie = cookieOf(await call('/api/login', { body: { username: owner.username, password: owner.password } }));
  return { app, url, dataDir, call, cookieOf, signUp, signIn, outbox, latest, tokenRows, ownerCookie };
}

// ---- Provider adapter ---------------------------------------------------------------------------------------------------

test('the mailer sends the documented Resend and Postmark request shapes, and never logs keys or bodies', async () => {
  const calls = [];
  const fake = (answer) => async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); return answer(); };
  const ok = (value) => () => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const message = resetEmail('ada@example.com', 'https://rounds.example.com/#reset=SECRET-LINK-TOKEN');

  const resend = createMailer({ RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Rounds <hello@rounds.example.com>' }, { publicHost: 'rounds.example.com', fetchImpl: fake(ok({ id: 'email-1' })) });
  assert.deepEqual([resend.configured, resend.provider, resend.outbox], [true, 'resend', null]);
  assert.deepEqual(await resend.send(message), { provider: 'resend', id: 'email-1' });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer re_test_key');
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(Object.keys(calls[0].body).sort(), ['from', 'html', 'subject', 'text', 'to']);
  assert.deepEqual([calls[0].body.from, calls[0].body.to, calls[0].body.subject], ['Rounds <hello@rounds.example.com>', ['ada@example.com'], 'Reset your Rounds password']);
  assert.match(calls[0].body.text, /#reset=SECRET-LINK-TOKEN/);
  assert.match(calls[0].body.html, /href="https:\/\/rounds\.example\.com\/#reset=SECRET-LINK-TOKEN"/);

  const postmark = createMailer({ POSTMARK_SERVER_TOKEN: 'pm-test-token', EMAIL_FROM: 'hello@rounds.example.com' }, { publicHost: 'rounds.example.com', fetchImpl: fake(ok({ ErrorCode: 0, MessageID: 'pm-1' })) });
  assert.deepEqual(await postmark.send(message), { provider: 'postmark', id: 'pm-1' });
  assert.equal(calls[1].url, 'https://api.postmarkapp.com/email');
  assert.equal(calls[1].init.headers['X-Postmark-Server-Token'], 'pm-test-token');
  assert.equal(calls[1].init.headers.Authorization, undefined);
  assert.deepEqual(Object.keys(calls[1].body).sort(), ['From', 'HtmlBody', 'MessageStream', 'Subject', 'TextBody', 'To']);
  assert.deepEqual([calls[1].body.From, calls[1].body.To, calls[1].body.MessageStream], ['hello@rounds.example.com', 'ada@example.com', 'outbound']);

  // A refused or failed send is one plain error; nothing about the key, the link or the body is logged or put in the message.
  const logged = [];
  const saved = [console.log, console.error, console.warn];
  [console.log, console.error, console.warn] = [0, 1, 2].map(() => (...args) => logged.push(args.join(' ')));
  try {
    for (const fetchImpl of [async () => new Response('{"message":"bad key"}', { status: 401 }), async () => { throw new Error('network down re_test_key'); }]) {
      const failing = createMailer({ RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'hello@rounds.example.com' }, { fetchImpl });
      const error = await failing.send(message).catch((caught) => caught);
      assert.equal(error.code, 'EMAIL_SEND_FAILED');
      assert.doesNotMatch(error.message, /re_test_key|SECRET-LINK-TOKEN/);
    }
    const postmarkFailing = createMailer({ POSTMARK_SERVER_TOKEN: 'pm-test-token', EMAIL_FROM: 'hello@rounds.example.com' }, { fetchImpl: async () => new Response(JSON.stringify({ ErrorCode: 300 }), { status: 200 }) });
    assert.equal((await postmarkFailing.send(message).catch((caught) => caught)).code, 'EMAIL_SEND_FAILED');
  } finally { [console.log, console.error, console.warn] = saved; }
  assert.deepEqual(logged, []);

  // Half-configured email does not start.
  assert.throws(() => createMailer({ RESEND_API_KEY: 're_test_key' }), /EMAIL_FROM/);
  // A hosted server without a provider says so; it does not pretend to send.
  const hosted = createMailer({}, { publicHost: 'rounds.example.com' });
  assert.deepEqual([hosted.configured, hosted.outbox], [false, null]);
  assert.equal((await hosted.send(message).catch((caught) => caught)).code, 'EMAIL_NOT_CONFIGURED');
  // A local server keeps the message in its simulated outbox, and nothing leaves the computer.
  const local = createMailer({});
  assert.deepEqual([local.configured, local.simulated], [true, true]);
  await local.send(message);
  assert.equal(local.outbox.latest('ada@example.com').subject, 'Reset your Rounds password');
});

// ---- Email verification -------------------------------------------------------------------------------------------------

test('sign-up emails a confirmation link; only its hash is stored; it works once, only for the signed-in owner of the account', async (t) => {
  const { call, signUp, latest, tokenRows, dataDir, ownerCookie } = await setup(t);
  const cookie = await signUp('ada@example.com');
  assert.equal((await call('/api/account', { cookie })).body.data.emailVerified, false);
  const token = latest('ada@example.com', 'verify');
  assert.ok(token, 'a confirmation link was sent');

  // At rest: a SHA-256 hash, 24 hours, and the token itself appears nowhere in the database files.
  const [row] = tokenRows();
  assert.deepEqual([row.purpose, row.email, row.token_hash, row.used_at], ['verify', 'ada@example.com', sha256(token), null]);
  assert.equal(row.expires_at - row.created_at, 24 * 3600_000);
  for (const file of (await readdir(dataDir)).filter((name) => name.startsWith('sessions.sqlite'))) {
    assert.equal((await readFile(join(dataDir, file))).includes(token), false, `${file} holds the raw token`);
  }

  // Someone else's browser (signed out, or signed in to another account) cannot use it, and nothing changes.
  assert.equal((await call('/api/account/verify-email', { body: { token } })).status, 401);
  const other = await signUp('bo@example.com', 'Bo');
  const refused = await call('/api/account/verify-email', { cookie: other, body: { token } });
  assert.equal(refused.body.error.code, 'VERIFY_OTHER_ACCOUNT');
  assert.equal((await call('/api/account/verify-email', { cookie: ownerCookie, body: { token } })).body.error.code, 'VERIFY_OTHER_ACCOUNT');
  assert.equal(tokenRows()[0].used_at, null);
  assert.equal((await call('/api/account', { cookie })).body.data.emailVerified, false);

  const confirmed = await call('/api/account/verify-email', { cookie, body: { token } });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.data.emailVerified, true);
  const again = await call('/api/account/verify-email', { cookie, body: { token } });
  assert.deepEqual([again.status, again.body.error.code], [409, 'VERIFY_LINK_USED']);
  assert.equal((await call('/api/account/verify-email', { cookie, body: { token: 'x'.repeat(43) } })).body.error.code, 'VERIFY_LINK_INVALID');
  assert.equal((await call('/api/account/resend-verification', { cookie, body: {} })).body.error.code, 'ALREADY_VERIFIED');
});

test('a resent confirmation link replaces the old one, expired links are refused, and resending is rate limited', async (t) => {
  const { app, call, signUp, latest, outbox } = await setup(t);
  const cookie = await signUp('ada@example.com');
  const first = latest('ada@example.com', 'verify');
  const resent = await call('/api/account/resend-verification', { cookie, body: {} });
  assert.equal(resent.status, 200, JSON.stringify(resent.body));
  const second = latest('ada@example.com', 'verify');
  assert.notEqual(second, first);
  assert.equal((await call('/api/account/verify-email', { cookie, body: { token: first } })).body.error.code, 'VERIFY_LINK_INVALID');

  app.sessions.db.prepare('UPDATE email_tokens SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1, sha256(second));
  const expired = await call('/api/account/verify-email', { cookie, body: { token: second } });
  assert.deepEqual([expired.status, expired.body.error.code], [410, 'VERIFY_LINK_EXPIRED']);
  assert.equal((await call('/api/account', { cookie })).body.data.emailVerified, false);

  // Five sends an hour to one email (the one above counts), then a wait.
  for (let attempt = 0; attempt < 4; attempt += 1) assert.equal((await call('/api/account/resend-verification', { cookie, body: {} })).status, 200);
  const before = outbox().list().length;
  const limited = await call('/api/account/resend-verification', { cookie, body: {} });
  assert.deepEqual([limited.status, limited.body.error.code], [429, 'EMAIL_LIMIT']);
  assert.equal(outbox().list().length, before, 'nothing was sent past the limit');
  // The newest link still works.
  assert.equal((await call('/api/account/verify-email', { cookie, body: { token: latest('ada@example.com', 'verify') } })).body.data.emailVerified, true);
});

// ---- Flows that match accounts by email -----------------------------------------------------------------------------------

test('the owner can add a self-made staff account by email only once that account has confirmed the email', async (t) => {
  const { call, cookieOf, signUp, latest, ownerCookie } = await setup(t);
  // Someone signs up with Kim's address before Kim does; the owner types Kim's address.
  const squatter = await signUp('kim@example.com', 'Not Kim');
  const manager = (await call('/api/session', { cookie: ownerCookie, body: { role: 'manager' } })).body.data;
  const refused = await call('/api/staff/grant', { cookie: ownerCookie, token: manager.token, body: { email: 'kim@example.com', role: 'manager' } });
  assert.deepEqual([refused.status, refused.body.error.code], [409, 'EMAIL_NOT_VERIFIED']);
  assert.deepEqual((await call('/api/staff', { cookie: ownerCookie, token: manager.token })).body.data.members, []);
  assert.equal((await call('/api/session', { cookie: squatter, body: { role: 'manager' } })).status, 403);

  // The real Kim resets the password from her inbox: the squatter is out and the account is hers and confirmed.
  await call('/api/password/forgot', { body: { email: 'kim@example.com' } });
  assert.equal((await call('/api/password/reset', { body: { token: latest('kim@example.com', 'reset'), password: 'kims own pass 1' } })).status, 200);
  assert.equal((await call('/api/account', { cookie: squatter })).status, 401);
  const kim = cookieOf(await call('/api/login', { body: { username: 'kim@example.com', password: 'kims own pass 1' } }));
  assert.equal((await call('/api/account', { cookie: kim })).body.data.emailVerified, true);
  const granted = await call('/api/staff/grant', { cookie: ownerCookie, token: manager.token, body: { email: 'kim@example.com', role: 'manager' } });
  assert.equal(granted.status, 200, JSON.stringify(granted.body));
  assert.equal((await call('/api/session', { cookie: kim, body: { role: 'manager' } })).status, 201);
});

const unsignedToken = (claims) => `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

test('Google links to an account whose email was confirmed and keeps its password and devices; an unconfirmed one is still taken over', async (t) => {
  let next = null;
  const google = { clientId: 'client-123', clientSecret: 'test-secret' };
  const fetchImpl = async () => new Response(JSON.stringify({ id_token: unsignedToken(next()) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const { url, call, cookieOf, signUp, signIn, latest } = await setup(t, { oauth: { google, apple: null, fetchImpl } });
  // One Google round trip in a fresh browser, with Google answering for this person and a verified email.
  const flow = async (sub, email) => {
    const started = await fetch(`${url}/auth/google/start?remember=1`, { redirect: 'manual' });
    const target = new URL(started.headers.get('location'));
    const binder = started.headers.getSetCookie().find((value) => value.startsWith('rounds_signin='))?.split(';')[0];
    next = () => ({ iss: 'accounts.google.com', aud: google.clientId, sub, email, email_verified: true, nonce: target.searchParams.get('nonce'), exp: Math.floor(Date.now() / 1000) + 600 });
    const done = await fetch(`${url}/auth/google/callback?state=${target.searchParams.get('state')}&code=abc`, { redirect: 'manual', headers: { Cookie: binder } });
    assert.equal(done.headers.get('location'), '/');
    return done.headers.getSetCookie().find((value) => value.startsWith('rounds_account='))?.split(';')[0];
  };

  // Ada confirmed her email by the emailed link. Google with the same verified address joins her account and changes nothing else.
  const ada = await signUp('ada@gmail.com');
  const laptop = cookieOf(await signIn('ada@gmail.com'));
  assert.equal((await call('/api/account/verify-email', { cookie: ada, body: { token: latest('ada@gmail.com', 'verify') } })).status, 200);
  const adaGoogle = await flow('g-ada', 'ada@gmail.com');
  const account = (await call('/api/account', { cookie: adaGoogle })).body.data;
  assert.deepEqual([account.email, account.linked.google, account.hasPassword, account.emailVerified], ['ada@gmail.com', true, true, true]);
  assert.equal((await call('/api/account', { cookie: ada })).body.data.userId, account.userId);
  assert.equal((await call('/api/account', { cookie: laptop })).status, 200, 'her other devices stay signed in');
  assert.equal((await signIn('ada@gmail.com')).status, 200, 'her password still works');

  // An account nobody confirmed is still taken over: its password stops working and its devices are signed out.
  const squatter = await signUp('bo@gmail.com', 'Not Bo');
  await flow('g-bo', 'bo@gmail.com');
  assert.equal((await call('/api/account', { cookie: squatter })).status, 401);
  assert.equal((await signIn('bo@gmail.com')).status, 401);
});

// ---- Password reset -----------------------------------------------------------------------------------------------------

test('forgot password answers the same whether or not an account uses the email, and only a real account gets a link', async (t) => {
  const { call, signUp, outbox } = await setup(t);
  await signUp('ada@example.com');
  outbox().clear();
  const known = await call('/api/password/forgot', { body: { email: ' ADA@example.com ' } });
  const unknown = await call('/api/password/forgot', { body: { email: 'nobody@example.com' } });
  const ownerName = await call('/api/password/forgot', { body: { email: `${owner.username}@example.com` } });
  assert.equal(known.status, 200, JSON.stringify(known.body));
  assert.deepEqual(unknown, known);
  assert.deepEqual(ownerName, known);
  assert.match(known.body.data.message, /^If a Rounds account uses that email/);
  assert.deepEqual(outbox().list().map((message) => [message.to, message.subject]), [['ada@example.com', 'Reset your Rounds password']]);
  assert.equal((await call('/api/password/forgot', { body: { email: 'not an email' } })).body.error.code, 'INVALID_EMAIL');

  // The local-only outbox view shows the message and its link without a sign-in.
  const view = await call('/api/dev/outbox');
  assert.equal(view.status, 200);
  assert.match(view.body.data.messages[0].links[0], /^http:\/\/127\.0\.0\.1:\d+\/#reset=[A-Za-z0-9_-]{43}$/);
});

test('forgot password is rate limited per email and per address, the same for unknown emails', async (t) => {
  const { call, signUp, outbox } = await setup(t);
  await signUp('ada@example.com');
  for (const email of ['ada@example.com', 'nobody@example.com']) {
    for (let attempt = 0; attempt < 5; attempt += 1) assert.equal((await call('/api/password/forgot', { body: { email } })).status, 200);
    const limited = await call('/api/password/forgot', { body: { email } });
    assert.deepEqual([limited.status, limited.body.error.code], [429, 'EMAIL_LIMIT'], email);
  }
  assert.equal(outbox().list().filter((message) => message.subject === 'Reset your Rounds password').length, 5);
  // 10 requests so far from this address; another 10 to fresh emails reach the 20-an-hour address limit.
  for (let attempt = 0; attempt < 10; attempt += 1) assert.equal((await call('/api/password/forgot', { body: { email: `someone${attempt}@example.com` } })).status, 200);
  assert.equal((await call('/api/password/forgot', { body: { email: 'fresh@example.com' } })).body.error.code, 'EMAIL_LIMIT');
});

test('a reset link is hashed at rest, lasts 30 minutes, is replaced by a newer one, works once, and signs out every device', async (t) => {
  const { app, call, cookieOf, signUp, signIn, latest, tokenRows } = await setup(t);
  const phone = await signUp('ada@example.com');
  const laptop = cookieOf(await signIn('ada@example.com'));
  await call('/api/password/forgot', { body: { email: 'ada@example.com' } });
  const first = latest('ada@example.com', 'reset');
  await call('/api/password/forgot', { body: { email: 'ada@example.com' } });
  const token = latest('ada@example.com', 'reset');
  assert.notEqual(token, first);
  const resets = tokenRows().filter((row) => row.purpose === 'reset');
  assert.equal(resets.length, 1, 'the older reset link is gone');
  assert.equal(resets[0].token_hash, sha256(token));
  assert.equal(resets[0].expires_at - resets[0].created_at, 30 * 60_000);
  assert.ok(!JSON.stringify(tokenRows()).includes(token));

  // Wrong, replaced, or weak: a clear refusal and nothing changes.
  const replaced = await call('/api/password/reset', { body: { token: first, password: 'new password 22' } });
  assert.deepEqual([replaced.status, replaced.body.error.code], [404, 'RESET_LINK_INVALID']);
  assert.equal((await call('/api/password/reset', { body: { token: 'nonsense', password: 'new password 22' } })).body.error.code, 'RESET_LINK_INVALID');
  assert.equal((await call('/api/password/reset', { body: { token, password: 'short' } })).body.error.code, 'WEAK_PASSWORD');
  assert.equal((await call('/api/account', { cookie: phone })).status, 200);
  assert.equal((await signIn('ada@example.com')).status, 200);

  const done = await call('/api/password/reset', { body: { token, password: 'new password 22' } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.data.email, 'ada@example.com');
  for (const cookie of [phone, laptop]) assert.equal((await call('/api/account', { cookie })).status, 401, 'every device is signed out');
  assert.equal((await signIn('ada@example.com')).status, 401, 'the old password stops working');
  const fresh = cookieOf(await signIn('ada@example.com', 'new password 22'));
  assert.equal((await call('/api/account', { cookie: fresh })).body.data.emailVerified, true, 'the link proved the email');
  assert.ok(tokenRows().find((row) => row.token_hash === sha256(token)).used_at);

  const reused = await call('/api/password/reset', { body: { token, password: 'another pass 33' } });
  assert.deepEqual([reused.status, reused.body.error.code], [409, 'RESET_LINK_USED']);
  assert.equal((await signIn('ada@example.com', 'new password 22')).status, 200);

  // An expired link changes nothing.
  await call('/api/password/forgot', { body: { email: 'ada@example.com' } });
  const late = latest('ada@example.com', 'reset');
  app.sessions.db.prepare('UPDATE email_tokens SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 1, sha256(late));
  const expired = await call('/api/password/reset', { body: { token: late, password: 'too late pass 44' } });
  assert.deepEqual([expired.status, expired.body.error.code], [410, 'RESET_LINK_EXPIRED']);
  assert.equal((await signIn('ada@example.com', 'new password 22')).status, 200);
  assert.equal((await call('/api/account', { cookie: fresh })).status, 200);
});

test('two resets racing with one link: one wins, the other is refused', async (t) => {
  const { call, signIn, signUp, latest } = await setup(t);
  await signUp('ada@example.com');
  await call('/api/password/forgot', { body: { email: 'ada@example.com' } });
  const token = latest('ada@example.com', 'reset');
  const results = await Promise.all(['racing pass one', 'racing pass two'].map((password) => call('/api/password/reset', { body: { token, password } })));
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  const winner = results[0].status === 200 ? 'racing pass one' : 'racing pass two';
  assert.equal((await signIn('ada@example.com', winner)).status, 200);
});

// ---- Demo mode and hosted servers -------------------------------------------------------------------------------------------

test('demo sessions never reach email or password routes, even beside a real account cookie', async (t) => {
  const { call, signUp, outbox, latest } = await setup(t, { demo: true });
  const cookie = await signUp('ada@example.com');
  const verifyToken = latest('ada@example.com', 'verify');
  const demo = (await call('/api/demo/session', { body: { role: 'customer' } })).body.data.token;
  const sent = outbox().list().length;
  for (const [path, body] of [['/api/password/forgot', { email: 'ada@example.com' }], ['/api/password/reset', { token: 'x'.repeat(43), password: 'new password 22' }],
    ['/api/account/verify-email', { token: verifyToken }], ['/api/account/resend-verification', {}], ['/api/dev/outbox']]) {
    for (const withCookie of [null, cookie]) {
      const result = await call(path, { token: demo, cookie: withCookie, body });
      assert.equal(result.status, 403, `${path}: ${JSON.stringify(result.body)}`);
    }
  }
  assert.equal(outbox().list().length, sent);
  assert.equal((await call('/api/account', { cookie })).body.data.emailVerified, false);
});

function raw(url, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((accept, reject) => {
    const request = httpRequest(url + path, { method, headers }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => accept({ status: response.statusCode, body: JSON.parse(text) }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

test('a hosted server without an email provider says so honestly and has no outbox', async (t) => {
  const publicHost = 'rounds-test.example.com';
  const { url } = await setup(t, { publicHost });
  const post = (path, body) => raw(url, path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Host: publicHost, Origin: `https://${publicHost}` } });
  assert.equal((await raw(url, '/api/sign-in-options', { headers: { Host: publicHost } })).body.data.email, false);
  const signedUp = await post('/api/signup', { email: 'ada@example.com', password: guestPassword, name: 'Ada', adult: true });
  assert.equal(signedUp.status, 200);
  assert.equal(signedUp.body.data.emailVerified, false);
  const known = await post('/api/password/forgot', { email: 'ada@example.com' });
  const unknown = await post('/api/password/forgot', { email: 'nobody@example.com' });
  assert.deepEqual([known.status, known.body.error.code], [503, 'EMAIL_NOT_CONFIGURED']);
  assert.deepEqual(unknown, known);
  assert.equal((await raw(url, '/api/dev/outbox', { headers: { Host: publicHost } })).status, 404);
  // A simulated outbox can never be given to a hosted server.
  await assert.rejects(() => createApplication({ dataDir: join(tmpdir(), 'unused'), workerInterval: 0, publicHost, mailer: createMailer({}),
    owner: { username: owner.username, passwordHash: 'scrypt$x' } }), /simulated email outbox/);
});

test('with a provider configured, the reset email goes through it with a link to the public site, and the token is never logged', async (t) => {
  const publicHost = 'rounds-test.example.com';
  const calls = [];
  const fetchImpl = async (target, init) => { calls.push({ target, body: JSON.parse(init.body) }); return new Response('{"id":"e-1"}', { status: 200 }); };
  const mailer = createMailer({ RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Rounds <hello@example.com>' }, { publicHost, fetchImpl });
  const logged = [];
  const saved = [console.log, console.error];
  [console.log, console.error] = [(...args) => logged.push(args.join(' ')), (...args) => logged.push(args.join(' '))];
  t.after(() => { [console.log, console.error] = saved; });
  const { url } = await setup(t, { publicHost, mailer });
  const post = (path, body) => raw(url, path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Host: publicHost, Origin: `https://${publicHost}` } });
  await post('/api/signup', { email: 'ada@example.com', password: guestPassword, name: 'Ada', adult: true });
  assert.equal((await post('/api/password/forgot', { email: 'ada@example.com' })).status, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.map((entry) => [entry.target, entry.body.to[0], entry.body.subject]), [
    ['https://api.resend.com/emails', 'ada@example.com', 'Confirm your email for Rounds'],
    ['https://api.resend.com/emails', 'ada@example.com', 'Reset your Rounds password']]);
  const token = linkToken({ text: calls[1].body.text }, 'reset');
  assert.match(calls[1].body.text, new RegExp(`https://${publicHost.replaceAll('.', '\\.')}/#reset=${token}`));
  assert.ok(!logged.some((line) => line.includes(token) || line.includes('re_test_key')), logged.join('\n'));
});
