import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('sandbox setup inline script parses and its no-JS form never sends credentials in a URL', async () => {
  const source = await readFile(new URL('../src/square-setup.mjs', import.meta.url), 'utf8');
  const template = source.match(/const html = (`[\s\S]*?`);\nconst server/)[1];
  const html = vm.runInNewContext(template, { nonce: 'test-nonce', csrf: 'test-csrf' });
  const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new vm.Script(script));
  assert.match(html, /<form id="setup" method="post" action="\/connect">/);
  assert.match(html, /type="password" autocomplete="off"/);
  assert.ok(!html.includes('SQUARE_SANDBOX_ACCESS_TOKEN='));
});
