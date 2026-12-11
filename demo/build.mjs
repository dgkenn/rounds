// Builds three self-contained demo pages (guest, bartender, manager) into demo/dist/.
// Each page bundles the real app, the real order service and the simulators; nothing loads from a network.
// Usage: npm run demo:build
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shim = (name) => resolve(root, 'demo/shims', name);
const venue = 'The Demo Bar';

// Exact-text replacements. A missing anchor fails the build, so an app change cannot silently break a demo page.
function replaceExact(source, file, pairs) {
  let out = source;
  for (const [from, to] of pairs) {
    if (!out.includes(from)) throw new Error(`demo build: anchor not found in ${file}: ${from.slice(0, 60)}`);
    out = out.split(from).join(to);
  }
  return out;
}

async function catalogSource() {
  const prototype = await readFile(resolve(root, 'reference/rounds-v4.html'), 'utf8');
  const menu = prototype.match(/^const MENU=(.*);\r?$/m)[1];
  JSON.parse(menu);
  const source = await readFile(resolve(root, 'src/catalog.mjs'), 'utf8');
  return replaceExact(source, 'catalog.mjs', [
    ["import { readFileSync } from 'node:fs';\n", ''],
    ["const prototype = readFileSync(new URL('../reference/rounds-v4.html', import.meta.url), 'utf8');\nconst menu = JSON.parse(prototype.match(/^const MENU=(.*);\\r?$/m)[1]);",
      `const menu = ${menu};`],
  ]);
}

const demoPlugin = (role) => ({
  name: 'rounds-demo',
  setup(b) {
    const map = { 'node:sqlite': 'sqlite.mjs', 'node:crypto': 'crypto.mjs', 'node:fs': 'fs.mjs', 'node:path': 'path.mjs',
      fs: 'empty.mjs', path: 'empty.mjs', crypto: 'empty.mjs' };
    b.onResolve({ filter: /^(node:(sqlite|crypto|fs|path)|fs|path|crypto)$/ }, (args) => ({ path: shim(map[args.path]) }));
    b.onResolve({ filter: /^\.\/push\.mjs$/ }, () => ({ path: shim('push.mjs') }));
    b.onLoad({ filter: /src[\\/]catalog\.mjs$/ }, async () => ({ contents: await catalogSource(), loader: 'js' }));
    b.onLoad({ filter: /src[\\/]domain\.mjs$/ }, async (args) => ({ loader: 'js', resolveDir: dirname(args.path),
      contents: replaceExact(await readFile(args.path, 'utf8'), 'domain.mjs', [["export const venues = Object.freeze({ 'small-victories': 'Small Victories' });", `export const venues = Object.freeze({ 'small-victories': '${venue}' });`]]) }));
    b.onLoad({ filter: /public[\\/]storage\.js$/ }, async (args) => ({ loader: 'js',
      contents: replaceExact(await readFile(args.path, 'utf8'), 'storage.js', [["'rounds-local-v1'", `'rounds-demo-${role}-v1'`]]) }));
    b.onLoad({ filter: /public[\\/]app\.js$/ }, async (args) => ({ loader: 'js', resolveDir: dirname(args.path),
      contents: replaceExact(await readFile(args.path, 'utf8'), 'app.js', [
        ["const initialRole = preference('role', 'customer');", `const initialRole = '${role}';`],
        ['Small Victories, South Boston', venue],
        ['No camera? Read the QR on this browser’s Customer tab.', 'No camera? Read the newest waiting guest’s pickup QR.'],
        ['No guest QR in view. Place an order on the Customer tab first.', 'No guest QR in view. Tap New guest order at the top first.'],
        ["if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(error => reportError('error', error, { where: 'service worker' }));", ''],
        // A demo page has no /vendor folder: the bartender page bundles the decoder, the others never scan.
        ...(role === 'bartender' ? [["    if (window.jsQR) return resolve(window.jsQR);", "    return import('jsqr').then((module) => resolve(module.default ?? module), reject);"]] : []),
      ]) }));
  },
});

const demoCss = `
.topbar #roles{display:none}
.demo-boot{padding:24px;font:600 16px/1.4 'Instrument Sans',system-ui,sans-serif;color:#1D1815}
.demo-warning{padding:10px 24px;font-size:14px;background:#FFF4D6}
.demo-strip{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:10px max(16px,env(safe-area-inset-left));background:#E8A33D;color:#1D1815;font:14px/1.35 'Instrument Sans',system-ui,sans-serif}
.demo-strip p{margin:0}.demo-strip strong{font-weight:600;margin-right:6px}
.demo-actions{display:flex;flex-wrap:wrap;gap:8px;margin-left:auto}
.demo-btn{min-height:44px;padding:0 16px;border-radius:999px;border:2px solid #1D1815;background:#1D1815;color:#FFF8EE;font:600 15px/1 'Instrument Sans',system-ui,sans-serif;cursor:pointer}
.demo-btn.demo-quiet{background:transparent;color:#1D1815}
.demo-btn.demo-gold{background:#FFF6D6;color:#1D1815}
.demo-btn:focus-visible{outline:3px solid #fff;outline-offset:2px}.demo-btn:disabled{opacity:.6}
.demo-note{flex-basis:100%}.demo-note:empty{display:none}
@media(max-width:600px){.demo-strip{padding-block:6px}.demo-strip p>span{display:none}.demo-btn{min-height:40px;padding:0 12px;font-size:14px}}
`;

const titles = { customer: 'Guest', bartender: 'Bartender', manager: 'Manager' };
const search = {
  customer: 'A phone ordering screen for a bar: browse drinks, add them to a bag, check out with a simulated card, then show a large colour, number and QR code at the bar for pickup. Like a mobile order-ahead app for drinks.',
  bartender: 'A bar tablet screen for drink orders: a queue of paid guest orders, a demo QR scanner, an ID check before claiming, per-drink preparation and handoff. Like a kitchen display or order ticket board for bartenders.',
  manager: 'A bar manager console: live overview of orders and money, pause and rush controls, drink availability, refunds, Toast menu import and a nightly close-out check. Like a point-of-sale back office in simulation.',
};

const fontData = async (name) => `data:font/woff2;base64,${(await readFile(resolve(root, 'public/fonts', name))).toString('base64')}`;

async function page(role) {
  const result = await build({
    entryPoints: [resolve(root, 'demo/entry.mjs')], bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
    minify: true, write: false, legalComments: 'none', define: { __DEMO_ROLE__: JSON.stringify(role) }, plugins: [demoPlugin(role)],
    logLevel: 'warning',
  });
  const script = result.outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1');
  let css = await readFile(resolve(root, 'public/styles.css'), 'utf8');
  for (const name of ['big-shoulders-display-latin-800-normal.woff2', 'instrument-sans-latin-400-normal.woff2', 'instrument-sans-latin-600-normal.woff2', 'pacifico-latin-400-normal.woff2']) {
    css = replaceExact(css, 'styles.css', [[`url('/fonts/${name}')`, `url('${await fontData(name)}')`]]);
  }
  const icon = `data:image/svg+xml;base64,${(await readFile(resolve(root, 'public/icon.svg'))).toString('base64')}`;
  const title = `Rounds demo: ${titles[role]}`;
  const html = replaceExact(await readFile(resolve(root, 'public/index.html'), 'utf8'), 'index.html', [
    ['<meta name="description" content="Rounds local service demo for Small Victories.">', '<meta name="description" content="Rounds demo with simulated payments.">'],
    ['<link rel="icon" href="/icon.svg" type="image/svg+xml">', `<link rel="icon" href="${icon}" type="image/svg+xml">`],
    ['<link rel="manifest" href="/manifest.webmanifest">\n', ''],
    ['<link rel="stylesheet" href="/styles.css">', `<style>${css}${demoCss}</style>`],
    ['<title>Rounds at Small Victories</title>', `<title>${title}</title>\n    <meta name="claude:search" content="${search[role]}">`],
    ['<a class="brand" href="/" aria-label="Rounds home">', '<a class="brand" href="#workspace" aria-label="Rounds">'],
    ['<span>Rounds at Small Victories</span>', `<span>Rounds at ${venue} (demo)</span>`],
    ['<script type="module" src="/app.js"></script>', `<script type="module">${script}</script>`],
  ]);
  const file = resolve(root, 'demo/dist', `${{ customer: 'guest', bartender: 'bartender', manager: 'manager' }[role]}.html`);
  await writeFile(file, html);
  return { file, bytes: Buffer.byteLength(html) };
}

await mkdir(resolve(root, 'demo/dist'), { recursive: true });
for (const role of ['customer', 'bartender', 'manager']) {
  const { file, bytes } = await page(role);
  console.log(`${file} ${(bytes / 1024 / 1024).toFixed(2)} MiB`);
}
