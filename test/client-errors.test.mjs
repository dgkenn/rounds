import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { hashPassword } from '../src/accounts.mjs';
import { createApplication } from '../src/server.mjs';
import { clientErrorTag, cleanReport, scrub } from '../src/client-errors.mjs';
import { DiagnosticsStore } from '../src/diagnostics-store.mjs';
import { createDemoApi } from '../demo/browser-api.mjs';

// App error reports (POST /api/client-errors): the app sends scrubbed summaries, the server checks them again and writes one
// tagged log line per error. Nothing that names a person or unlocks an account may reach the log.

const owner = { username: 'owner-test', password: 'correct horse 42' };
const publicHost = 'rounds.test';
const email = 'jane.doe@example.com';
const secret = 'fakeTokenAbc123def456ghi789jkl012mno345';
const card = '4111 1111 1111 1111';

async function start(t, options = {}) {
  const dataDir = options.dataDir ?? await mkdtemp(join(tmpdir(), 'rounds-client-errors-'));
  delete options.dataDir;
  const lines = [];
  const serverLines = [];
  const app = await createApplication({ dataDir, workerInterval: 0, clientErrorLog: (line) => lines.push(line), serverErrorLog: (line) => serverLines.push(line),
    owner: { username: owner.username, passwordHash: await hashPassword(owner.password) }, ...options });
  const url = await app.listen(0);
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(async () => { await close(); if (!options.keep) await rm(dataDir, { recursive: true, force: true }); });
  function call(path, { body, raw, token, cookie, from, bearer } = {}) {
    const headers = { ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { 'X-Rounds-Session': token } : {}),
      ...(cookie ? { Cookie: cookie } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(options.publicHost ? { Host: publicHost, 'X-Forwarded-For': from ?? '192.0.2.1' } : {}) };
    return new Promise((accept, reject) => {
      const request = httpRequest(url + path, { method: body === undefined && raw === undefined ? 'GET' : 'POST', headers }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => { let parsed = text; try { parsed = JSON.parse(text); } catch { /* not JSON */ } accept({ status: response.statusCode, body: parsed, headers: response.headers }); });
      });
      request.on('error', reject);
      request.end(raw ?? (body === undefined ? undefined : JSON.stringify(body)));
    });
  }
  const entries = () => lines.map((line) => {
    assert.ok(line.startsWith(`${clientErrorTag} `), line);
    return JSON.parse(line.slice(clientErrorTag.length + 1));
  });
  return { app, call, lines, serverLines, entries, close, dataDir };
}
const opsToken = 'ops-token-for-tests-0123456789abcdef';

const report = (errors, install = 'install-0001') => ({ install, app: { version: '1.0', build: '42', cache: 'rounds-shell-v35', platform: 'ios', shell: true }, errors });
const leaky = {
  kind: 'error',
  message: `Checkout failed for ${email} card ${card} token=${secret}`,
  where: `order?name=Jane&email=${email}`,
  stack: `Error: boom\n    at pay (https://roundsdrinks.onrender.com/app.js?session=${secret}:10:5)\n    at Bearer ${secret}`,
};

test('scrub removes emails, tokens, card numbers and query strings, and clips', () => {
  const text = scrub(`${email} /api/orders?q=Jane#reset=ABC token: ${secret} ${card} Authorization: Bearer abc.def`);
  for (const bad of [email, secret, 'Jane', 'reset=ABC', '4111', 'abc.def']) assert.ok(!text.includes(bad), `${bad} in ${text}`);
  assert.match(text, /\[email\]/);
  assert.match(text, /\/api\/orders/);
  assert.equal(scrub('x'.repeat(1000)).length, 300);
  assert.equal(scrub('TypeError: Cannot read properties of undefined (reading \'map\')'), 'TypeError: Cannot read properties of undefined (reading \'map\')');
  assert.equal(scrub('at render (https://roundsdrinks.onrender.com/app.js:1234:56)'), 'at render (https://roundsdrinks.onrender.com/app.js:1234:56)');
  assert.ok(!scrub('device 0f8fad5b-d9cb-469f-a165-70867728950e').includes('0f8fad5b'));
});

test('cleanReport keeps only known fields and refuses odd shapes', () => {
  const clean = cleanReport({ ...report([{ ...leaky, extra: 'dropped', name: 'Jane' }]), user: 'Jane', email });
  assert.deepEqual(Object.keys(clean.errors[0]).sort(), ['kind', 'message', 'stack', 'where']);
  assert.ok(!JSON.stringify(clean).includes('Jane'));
  assert.ok(!JSON.stringify(clean).includes(email));
  assert.throws(() => cleanReport(report([])), /one to ten/);
  assert.throws(() => cleanReport(report(Array.from({ length: 11 }, () => ({ kind: 'error', message: 'x' })))), /one to ten/);
  assert.throws(() => cleanReport(report([{ kind: 'mystery', message: 'x' }])), /known kind/);
  assert.throws(() => cleanReport(report([{ kind: 'error' }], 'bad id!')), /install/);
  assert.throws(() => cleanReport(report([{ kind: 'diagnostics', text: 'x' }])), /reference code/);
  assert.equal(cleanReport({ ...report([{ kind: 'error', message: 'x' }]), app: { platform: 'windows95', version: '<script>' } }).context.platform, 'web');
});

test('a report with an email, a token and a card number logs none of them, under the fixed tag', async (t) => {
  const { call, lines, entries } = await start(t);
  const result = await call('/api/client-errors', { body: report([leaky, { kind: 'diagnostics', ref: 'AB12CD', text: `Signed in as ${email}\nRole: bartender` }]) });
  assert.equal(result.status, 202, JSON.stringify(result.body));
  assert.equal(result.body.data.received, 2);
  assert.equal(lines.length, 2);
  for (const line of lines) for (const bad of [email, secret, '4111', 'Jane', 'session=']) assert.ok(!line.includes(bad), `${bad} reached the log: ${line}`);
  const [first, second] = entries();
  assert.equal(first.world, 'local');
  assert.equal(first.kind, 'error');
  assert.equal(first.install, 'install-0001');
  assert.equal(first.cache, 'rounds-shell-v35');
  assert.equal(second.ref, 'AB12CD');
  assert.match(second.text, /Role: bartender/);
});

test('reports are size-checked and refused when malformed', async (t) => {
  const { call, lines } = await start(t);
  assert.equal((await call('/api/client-errors', { raw: JSON.stringify(report([{ kind: 'error', message: 'x'.repeat(40_000) }])) })).status, 413);
  assert.equal((await call('/api/client-errors', { raw: '{not json' })).status, 400);
  assert.equal((await call('/api/client-errors', { body: { install: 'install-0001', errors: 'nope' } })).status, 400);
  assert.equal((await call('/api/client-errors', { body: report([{ kind: 'error', message: 'x' }], 'x') })).body.error.code, 'INVALID_REPORT');
  assert.equal(lines.length, 0);
});

test('reports are rate-limited per install and per address', async (t) => {
  const { call, lines } = await start(t, { publicHost });
  for (let index = 0; index < 12; index += 1) assert.equal((await call('/api/client-errors', { body: report([{ kind: 'error', message: `n${index}` }], 'install-aaaa') })).status, 202);
  const over = await call('/api/client-errors', { body: report([{ kind: 'error', message: 'too many' }], 'install-aaaa') });
  assert.equal(over.status, 429);
  assert.equal(over.headers['retry-after'], '60');
  // Another phone at the same bar still gets through, until the address budget (30 a minute) is spent.
  let accepted = 0;
  for (let index = 0; index < 30; index += 1) {
    const result = await call('/api/client-errors', { body: report([{ kind: 'error', message: 'other' }], `install-b${String(index).padStart(4, '0')}`) });
    if (result.status === 202) accepted += 1; else assert.equal(result.status, 429);
  }
  // 30 a minute from one address, refused ones included: 13 were spent above.
  assert.equal(accepted, 17);
  // A different address is not affected.
  assert.equal((await call('/api/client-errors', { from: '198.51.100.7', body: report([{ kind: 'error', message: 'elsewhere' }], 'install-cccc') })).status, 202);
  assert.equal(lines.length, 12 + 17 + 1);
});

test('signed in, only the role and bar are logged, never the person; hosted reports are the real world', async (t) => {
  const { call, entries } = await start(t, { publicHost });
  const login = await call('/api/login', { body: owner });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const cookie = login.headers['set-cookie'].find((value) => value.startsWith('__Host-rounds_account=')).split(';')[0];
  const session = await call('/api/session', { cookie, body: { role: 'manager' } });
  assert.equal(session.status, 201, JSON.stringify(session.body));
  const token = session.body.data.token;
  assert.equal((await call('/api/client-errors', { cookie, token, body: report([{ kind: 'request', message: 'GET /api/orders failed', status: 503 }]) })).status, 202);
  // Without a session (signed out, or a made-up token), the report is still taken, with no role.
  assert.equal((await call('/api/client-errors', { token: 'made-up-token', body: report([{ kind: 'error', message: 'signed out' }], 'install-dddd') })).status, 202);
  const [signedIn, signedOut] = entries();
  assert.equal(signedIn.world, 'real');
  assert.equal(signedIn.role, 'manager');
  assert.equal(signedIn.venueId, 'small-victories');
  assert.equal(signedIn.status, 503);
  const logged = JSON.stringify(entries());
  for (const bad of [owner.username, token, session.body.data.actor?.id ?? '\u0000', 'userId']) assert.ok(!logged.includes(bad), `${bad} reached the log`);
  assert.equal(signedOut.role, undefined);
  assert.equal(signedOut.world, 'real');
});

test('demo reports are tagged demo and kept apart from real ones', async (t) => {
  const { call, entries } = await start(t, { demo: true, publicHost });
  const demo = await call('/api/demo/session', { body: { role: 'bartender', staffId: 'bartender-a' } });
  assert.equal(demo.status, 201, JSON.stringify(demo.body));
  assert.equal((await call('/api/client-errors', { token: demo.body.data.token, body: report([{ kind: 'native', message: 'camera denied', where: 'scan' }]) })).status, 202);
  assert.equal((await call('/api/client-errors', { body: report([{ kind: 'error', message: 'real one' }], 'install-eeee') })).status, 202);
  const [fromDemo, fromReal] = entries();
  assert.equal(fromDemo.world, 'demo');
  assert.equal(fromDemo.role, 'bartender');
  assert.equal(fromReal.world, 'real');
  assert.equal(fromReal.role, undefined);
  assert.ok(!JSON.stringify(fromDemo).includes('bartender-a'), 'the demo staff id is not logged');
});

test('the stand-alone demo takes reports too, signed out or in, tagged demo', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'rounds-client-errors-demo-'));
  const home = process.cwd();
  process.chdir(folder);
  t.after(() => { process.chdir(home); rmSync(folder, { recursive: true, force: true }); });
  const lines = [];
  const api = createDemoApi({ clientErrorLog: (line) => lines.push(line) });
  t.after(() => api.service.close());
  const signedOut = await api.handle('POST', '/api/client-errors', null, JSON.stringify(report([leaky])));
  assert.equal(signedOut.status, 202);
  const token = (await (await api.handle('POST', '/api/session', null, JSON.stringify({ role: 'manager' }))).json()).data.token;
  assert.equal((await api.handle('POST', '/api/client-errors', token, JSON.stringify(report([{ kind: 'error', message: 'x' }])))).status, 202);
  assert.equal((await api.handle('POST', '/api/client-errors', token, JSON.stringify({ install: 'x' }))).status, 400);
  assert.equal(lines.length, 2);
  for (const bad of [email, secret, '4111']) assert.ok(!lines.join('\n').includes(bad));
  const parsed = lines.map((line) => JSON.parse(line.slice(clientErrorTag.length + 1)));
  assert.deepEqual(parsed.map((entry) => [entry.world, entry.role ?? null]), [['demo', null], ['demo', 'manager']]);
});

test('device details, the new kinds and a request id are kept; odd device values are dropped', () => {
  const clean = cleanReport({ install: 'install-0001', app: { platform: 'web', server: 'abc1234', device: { os: 'iOS 18.2', browser: 'Safari 18.2', viewport: '390x844', dpr: 3,
    standalone: false, motion: 'reduce', online: true, model: 'iPhone of Jane' } }, errors: ['resource', 'csp', 'console', 'check', 'visit'].map((kind) => ({ kind, message: kind, requestId: 'a1b2c3d4' })) });
  assert.deepEqual(clean.context, { install: 'install-0001', version: '', build: '', cache: '', platform: 'web', shell: false, server: 'abc1234',
    os: 'iOS 18.2', browser: 'Safari 18.2', viewport: '390x844', dpr: 3, standalone: false, motion: 'reduce', online: true });
  assert.deepEqual(clean.errors.map((entry) => entry.requestId), Array(5).fill('a1b2c3d4'));
  const odd = cleanReport({ install: 'install-0001', app: { device: { os: 'jane@example.com', browser: '<script>', viewport: 'huge', dpr: 99 } }, errors: [{ kind: 'error', message: 'x', requestId: 'not-hex!' }] });
  assert.equal(JSON.stringify(odd).includes('jane'), false);
  assert.deepEqual([odd.context.os, odd.context.browser, odd.context.viewport, odd.context.dpr, odd.errors[0].requestId], [undefined, undefined, undefined, undefined, undefined]);
});

test('reports are kept on the server and read back only with the ops token, filtered', async (t) => {
  const { call } = await start(t, { opsToken });
  await call('/api/client-errors', { body: report([leaky, { kind: 'check', message: 'logo beer is not full', where: 'self-check' }], 'install-aaaa') });
  await call('/api/client-errors', { body: report([{ kind: 'diagnostics', ref: 'QW12ER', text: 'Rounds diagnostics', message: 'sent' }], 'install-bbbb') });
  assert.equal((await call('/api/ops/errors')).status, 403);
  assert.equal((await call('/api/ops/errors', { bearer: 'wrong-token-wrong-token-wrong-token' })).status, 403);
  const all = await call('/api/ops/errors', { bearer: opsToken });
  assert.equal(all.status, 200);
  assert.equal(all.body.data.stored, 3);
  assert.deepEqual(all.body.data.events.map((event) => event.kind), ['diagnostics', 'check', 'error'], 'newest first');
  assert.ok(!JSON.stringify(all.body).includes('jane.doe'), 'stored scrubbed');
  assert.deepEqual((await call('/api/ops/errors?install=install-aaaa&kind=check', { bearer: opsToken })).body.data.events.map((event) => event.message), ['logo beer is not full']);
  assert.equal((await call('/api/ops/errors?ref=QW12ER', { bearer: opsToken })).body.data.events[0].text, 'Rounds diagnostics');
  assert.equal((await call('/api/ops/errors?since=30m', { bearer: opsToken })).body.data.events.length, 3);
  assert.equal((await call('/api/ops/errors?since=2999-01-01T00:00:00Z', { bearer: opsToken })).body.data.events.length, 0);
  assert.equal((await call('/api/ops/errors?since=yesterday-ish', { bearer: opsToken })).status, 400);
  // A phone with its clock a year ahead: `at` is when the server stored it; the phone's time is kept apart as phoneAt.
  await call('/api/client-errors', { body: report([{ kind: 'error', message: 'clock ahead', at: '2099-01-01T00:00:00.000Z' }], 'install-cccc') });
  const [ahead] = (await call('/api/ops/errors?install=install-cccc', { bearer: opsToken })).body.data.events;
  assert.ok(Math.abs(Date.parse(ahead.at) - Date.now()) < 60_000, 'server time');
  assert.equal(ahead.phoneAt, '2099-01-01T00:00:00.000Z');
});

test('without an ops token the diagnostics read does not exist', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('/api/ops/errors', { bearer: opsToken })).status, 404);
});

test('an unexpected server failure gets a request id: scrubbed SERVER ERROR line, kept, and given to the app', async (t) => {
  const { app, call, serverLines } = await start(t, { opsToken, commit: 'abc1234def56', owner: null });
  assert.equal((await call('/api/health')).body.data.commit, 'abc1234def56');
  const session = (await call('/api/session', { body: { role: 'customer' } })).body.data.token;
  app.service.catalog = () => { throw Object.assign(new Error(`database said jane.doe@example.com token=${secret}`), { code: 'SQLITE_BUSY' }); };
  const failed = await call('/api/menu', { token: session });
  assert.equal(failed.status, 500);
  const requestId = failed.body.error.requestId;
  assert.match(requestId, /^[0-9a-f]{8}$/);
  assert.equal(serverLines.length, 1);
  assert.ok(serverLines[0].startsWith('SERVER ERROR {'));
  for (const bad of ['jane.doe', secret]) assert.ok(!serverLines[0].includes(bad), `${bad} reached the log`);
  const logged = JSON.parse(serverLines[0].slice('SERVER ERROR '.length));
  assert.deepEqual([logged.requestId, logged.method, logged.path, logged.code, logged.world], [requestId, 'GET', '/api/menu', 'SQLITE_BUSY', 'local']);
  // The app reports the same failure with the id: both are found by it.
  await call('/api/client-errors', { body: report([{ kind: 'request', message: 'GET /menu answered 500 INTERNAL_ERROR', status: 500, requestId }]) });
  const both = (await call(`/api/ops/errors?requestId=${requestId}`, { bearer: opsToken })).body.data.events;
  assert.deepEqual(both.map((event) => event.source).sort(), ['client', 'server']);
});

test('the diagnostics store is bounded by rows and age, and survives a restart', async (t) => {
  let now = Date.parse('2026-12-01T00:00:00Z');
  const folder = await mkdtemp(join(tmpdir(), 'rounds-diag-store-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = new DiagnosticsStore(join(folder, 'diagnostics.sqlite'), { maxRows: 3, maxAgeDays: 30, clock: () => now });
  for (let index = 0; index < 5; index += 1) store.add('client', { world: 'real', kind: 'error', message: `n${index}` });
  store.prune();
  assert.deepEqual(store.list().map((event) => event.message), ['n4', 'n3', 'n2']);
  now += 31 * 86400_000;
  store.add('client', { world: 'real', kind: 'error', message: 'new' });
  store.prune();
  assert.deepEqual(store.list().map((event) => event.message), ['new']);
  store.close();
  const again = new DiagnosticsStore(join(folder, 'diagnostics.sqlite'), { clock: () => now });
  assert.deepEqual(again.list().map((event) => event.message), ['new']);
  again.close();
  // Through the app: reports sent before a restart are still there after it.
  const first = await start(t, { opsToken, keep: true });
  await first.call('/api/client-errors', { body: report([{ kind: 'error', message: 'before restart' }]) });
  await first.close();
  const second = await start(t, { opsToken, dataDir: first.dataDir });
  assert.deepEqual((await second.call('/api/ops/errors', { bearer: opsToken })).body.data.events.map((event) => event.message), ['before restart']);
});
