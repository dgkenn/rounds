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
