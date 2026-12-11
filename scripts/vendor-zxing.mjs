// Copies the ZXing QR decoder (zxing-wasm) into public/vendor: `npm run vendor:zxing`. The version is in the served names
// so browsers may cache them for a week; a new version needs the names in src/server.mjs and public/app.js changed too.
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const expected = '3.1.8';
const from = (path) => resolve(root, 'node_modules/zxing-wasm', path);
const to = (path) => resolve(root, 'public/vendor', path);
const { version } = JSON.parse(await readFile(from('package.json'), 'utf8'));
if (version !== expected) throw new Error(`zxing-wasm ${version} is installed; rename the ${expected} files in src/server.mjs and public/app.js first.`);
await copyFile(from('dist/iife/reader/index.js'), to(`zxing-reader-${version}.js`));
await copyFile(from('dist/reader/zxing_reader.wasm'), to(`zxing_reader-${version}.wasm`));
await writeFile(to('LICENSE-zxing-wasm.txt'), `${await readFile(from('LICENSE'), 'utf8')}
---
zxing_reader-${version}.wasm is zxing-wasm's build of ZXing-C++ (https://github.com/zxing-cpp/zxing-cpp),
which is licensed under the Apache License, Version 2.0 (https://www.apache.org/licenses/LICENSE-2.0).
`);
console.log(`Copied zxing-wasm ${version} to public/vendor.`);
