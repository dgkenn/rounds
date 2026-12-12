import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/server.mjs';

// The privacy policy and support pages the App Store listing links to.
async function start(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rounds-legal-'));
  const app = await createApplication({ dataDir, workerInterval: 0, ...options });
  const url = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  return url;
}

test('/privacy and /support are served as pages with the support contact filled in', async (t) => {
  const url = await start(t, { supportEmail: 'help@example.com' });
  for (const path of ['/privacy', '/support']) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html/);
    const page = await response.text();
    assert.ok(!page.includes('{{SUPPORT_CONTACT}}'));
    assert.ok(page.includes('<a href="mailto:help@example.com">help@example.com</a>'));
  }
  const privacy = await (await fetch(`${url}/privacy`)).text();
  for (const promise of ['Delete account', 'never sees or stores your card number', 'No advertising']) assert.ok(privacy.includes(promise), promise);
  assert.equal((await fetch(`${url}/legal.css`)).status, 200);
});

test('without a support email the pages point guests to the bar staff', async (t) => {
  const url = await start(t);
  const page = await (await fetch(`${url}/support`)).text();
  assert.ok(page.includes('Ask the staff at your bar'));
  assert.ok(!page.includes('mailto:'));
});

// RFC 9116: a security contact with an expiry, only when a support email is set.
test('/.well-known/security.txt names the support email and expires within a year', async (t) => {
  const url = await start(t, { supportEmail: 'Help@Example.com' });
  const response = await fetch(`${url}/.well-known/security.txt`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/plain/);
  const text = await response.text();
  assert.match(text, /^Contact: mailto:help@example\.com$/m);
  const expires = Date.parse(/^Expires: (.+)$/m.exec(text)[1]);
  assert.ok(expires > Date.now() + 300 * 86_400_000 && expires <= Date.now() + 366 * 86_400_000);
  assert.match(text, /^Canonical: http:\/\/.+\/\.well-known\/security\.txt$/m);
  // A setting with a line break can't add fields; with no email there is no file.
  const broken = await start(t, { supportEmail: 'help@example.com\nPolicy: https://evil.example' });
  assert.equal((await fetch(`${broken}/.well-known/security.txt`)).status, 404);
  assert.equal((await fetch(`${await start(t)}/.well-known/security.txt`)).status, 404);
});
