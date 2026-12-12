import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/server.mjs';
import { bootSignSource } from '../scripts/boot-sign-source.mjs';

// The iPhone app's launch sign is baked from the header's sign (scripts/make-boot-sign.mjs, npm run boot:sign).
const root = new URL('..', import.meta.url).pathname;
const layout = JSON.parse(await readFile(join(root, 'public/boot/sign.json'), 'utf8'));

test('the baked launch sign is drawn from the header sign as it is now (run npm run boot:sign after changing it)', async () => {
  const { hash } = bootSignSource(await readFile(join(root, 'public/index.html'), 'utf8'), await readFile(join(root, 'public/styles.css'), 'utf8'));
  assert.equal(layout.source, hash, 'The header sign changed since the launch sign was baked: run npm run boot:sign.');
  assert.deepEqual(layout.layers.map((layer) => layer.part),
    ['off', 'arc-1', 'arc-2', 'arc-3', 'arc-4', 'mug', 'rays', 'letter-1', 'letter-2', 'letter-3', 'letter-4', 'letter-5', 'letter-6']);
  assert.match(layout.image, /^\/boot\/sign-[0-9a-f]{10}\.webp$/);
  assert.ok((await stat(join(root, 'public', layout.image))).size > 10_000);
  for (const layer of layout.layers) {
    assert.ok(layer.sx >= 0 && layer.sy >= 0 && layer.sx + layer.sw <= layout.width && layer.sy + layer.sh <= layout.height, `${layer.part} lies inside the picture`);
  }
});

test('the server sends the layout fresh every launch and lets the app keep the picture, whose name changes with it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'rounds-boot-sign-'));
  const app = await createApplication({ dataDir: directory, workerInterval: 60_000 });
  const address = await app.listen(0);
  try {
    const json = await fetch(`${address}/boot/sign.json`);
    assert.equal(json.status, 200);
    assert.equal(json.headers.get('cache-control'), 'no-cache');
    assert.deepEqual(await json.json(), layout);
    const picture = await fetch(`${address}${layout.image}`);
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get('content-type'), 'image/webp');
    assert.equal(picture.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal((await picture.arrayBuffer()).byteLength, (await stat(join(root, 'public', layout.image))).size);
    // Only the current picture: another name in the folder is not served.
    assert.equal((await fetch(`${address}/boot/sign-0000000000.webp`)).status, 404);
    assert.equal((await fetch(`${address}/boot/`)).status, 404);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
