// Cross-browser check: opens Rounds in WebKit (the engine of every iPhone browser and Safari) and Chromium, at phone and
// desktop sizes, and records what a person would see and what went wrong: screenshots of the sign over its first seconds and of
// each screen, page errors, console errors, failed or 4xx/5xx requests, blocked resources (CSP), the app's own error reports, and a
// probe of the logo (is the beer full, did the animations finish, is the neon glow there).
//
//   node scripts/browser-check.mjs [--url https://roundsdrinks.onrender.com] [--out dir] [--engines webkit,chromium]
//
// Without --url it starts this checkout on a local server (simulation). Writes report.json, summary.md and PNGs to --out
// (default ./browser-check), prints the summary, and exits 1 if anything is wrong. CI runs it in .github/workflows/browser-check.yml
// and publishes the folder to the ci-reports branch, so a cloud session can read it with git (no Mac, no device).
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, devices, webkit } from '@playwright/test';

const arg = (name, fallback) => {
  const found = process.argv.find((value) => value.startsWith(`--${name}=`));
  if (found) return found.slice(name.length + 3);
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const out = resolve(arg('out', 'browser-check'));
const engines = arg('engines', 'webkit,chromium').split(',');
let url = arg('url', '');
const live = Boolean(url);
await mkdir(out, { recursive: true });

let app = null;
let dataDir = null;
if (!live) {
  const { createApplication } = await import('../src/server.mjs');
  dataDir = await mkdtemp(join(tmpdir(), 'rounds-browser-check-'));
  app = await createApplication({ dataDir, workerInterval: 1000, clientErrorLog: () => {} });
  url = await app.listen(0);
}

const targets = [
  { engine: 'webkit', name: 'iphone', device: devices['iPhone 15'] },
  { engine: 'webkit', name: 'desktop', device: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 900 } } },
  { engine: 'chromium', name: 'phone', device: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } },
].filter((target) => engines.includes(target.engine));

// Collects CSP violations and the app's own reports inside the page, before any script of the page runs.
const pageSetup = () => {
  window.__violations = [];
  document.addEventListener('securitypolicyviolation', (event) => window.__violations.push(`${event.violatedDirective} blocked ${event.blockedURI || 'inline'}`));
};

// The sign after its animations: beer height against the glass (about 0.9 when full), animation states, and the filters.
const logoProbe = () => {
  const box = (selector) => document.querySelector(selector)?.getBoundingClientRect();
  const beer = box('.logo-beer');
  const glass = box('.logo-glass');
  const style = (selector) => { const node = document.querySelector(selector); return node ? getComputedStyle(node) : null; };
  return {
    // The pour is a clip rising to 55.5 units (index.html #beer-level); an older sign scaled the beer itself.
    beerFill: document.querySelector('.logo-beer-level') ? Number((document.querySelector('.logo-beer-level').height.animVal.value / 55.5).toFixed(2))
      : beer && glass && glass.height ? Number((beer.height / glass.height / 0.85).toFixed(2)) : null,
    animations: document.getAnimations().filter((animation) => animation.effect?.target?.closest?.('.logo'))
      .map((animation) => `${animation.animationName ?? animation.id}:${animation.playState}`),
    ringFilter: style('.logo-ring')?.filter ?? null,
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    pacifico: document.fonts.check('74px Pacifico'),
  };
};

// Share of pixels in the sign's screenshot that are lit: a sign with its glow lights far more of the box than bare tubes.
async function litShare(page, png) {
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height });
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data: pixels } = context.getImageData(0, 0, image.width, image.height);
    const [r0, g0, b0] = pixels;
    let lit = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (Math.abs(pixels[index] - r0) + Math.abs(pixels[index + 1] - g0) + Math.abs(pixels[index + 2] - b0) > 60) lit += 1;
    }
    return Number((lit / (pixels.length / 4)).toFixed(3));
  }, png.toString('base64'));
}

const results = [];
for (const target of targets) {
  const browserType = target.engine === 'webkit' ? webkit : chromium;
  const executablePath = target.engine === 'chromium' ? process.env.PW_CHROMIUM || undefined : undefined;
  const browser = await browserType.launch({ executablePath });
  const context = await browser.newContext({ ...target.device });
  await context.addInitScript(pageSetup);
  const page = await context.newPage();
  const label = `${target.engine}-${target.name}`;
  const result = { target: label, engine: target.engine, version: browser.version(), problems: [], notes: [], screenshots: [], reports: [] };
  page.on('pageerror', (error) => result.problems.push(`page error: ${String(error.message).slice(0, 300)}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) result.problems.push(`console error: ${message.text().slice(0, 300)}`);
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? '';
    if (!/ERR_ABORTED|cancelled|NS_BINDING_ABORTED/i.test(failure)) result.problems.push(`request failed: ${request.method()} ${new URL(request.url()).pathname} ${failure}`);
  });
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    const status = response.status();
    // Signed out, the app asks who is signed in and gets 401: that is the expected answer, not a fault.
    const expected = status === 401 && ['/api/account', '/api/session', '/api/orders', '/api/menu'].includes(path);
    if (status >= 400 && !expected) result.problems.push(`HTTP ${status}: ${response.request().method()} ${path}`);
  });
  // The app's own error reports: kept here; on a live site they are answered here and never reach its logs.
  await page.route('**/api/client-errors', async (route) => {
    try { result.reports.push(...(JSON.parse(route.request().postData() ?? '{}').errors ?? [])); } catch { /* not JSON */ }
    if (live) return route.fulfill({ status: 202, contentType: 'application/json', body: '{"data":{"received":1}}' });
    return route.continue();
  });
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
    // The sign over its first seconds: tracing, pouring, lit and holding.
    for (const at of [400, 1600, 4500]) {
      const waited = at === 400 ? 400 : at === 1600 ? 1200 : 2900;
      await page.waitForTimeout(waited);
      const file = `${label}-logo-${at}ms.png`;
      const png = await page.locator('.brand').screenshot({ path: join(out, file) });
      result.screenshots.push(file);
      if (at === 4500) result.logo = { ...(await page.evaluate(logoProbe)), litShare: await litShare(page, png) };
    }
    const file = `${label}-home.png`;
    await page.screenshot({ path: join(out, file), fullPage: true });
    result.screenshots.push(file);
    // Locally every workspace opens without signing in: look at the bartender and manager screens too.
    if (!live) {
      for (const role of ['Bartender', 'Manager']) {
        const button = page.getByRole('button', { name: role, exact: true });
        if (!(await button.isVisible().catch(() => false))) continue;
        await button.click();
        await page.waitForTimeout(1500);
        const shot = `${label}-${role.toLowerCase()}.png`;
        await page.screenshot({ path: join(out, shot), fullPage: true });
        result.screenshots.push(shot);
      }
    }
    const width = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    if (width[0] > width[1] + 1) result.problems.push(`sideways scroll: page is ${width[0]} px wide in a ${width[1]} px window`);
    for (const violation of await page.evaluate(() => window.__violations)) result.problems.push(`blocked by CSP: ${violation}`);
  } catch (error) {
    result.problems.push(`check failed: ${String(error.message).split('\n')[0].slice(0, 300)}`);
  }
  for (const report of result.reports) result.problems.push(`app reported ${report.kind}: ${report.message} [${report.where}]`);
  if (result.logo) {
    if (result.logo.beerFill !== null && result.logo.beerFill < 0.95) result.problems.push(`logo: beer is not full after 4.5 s (beer/glass height ${result.logo.beerFill})`);
    const stuck = result.logo.animations.filter((entry) => !entry.endsWith(':finished') && !/letter-buzz/.test(entry));
    if (stuck.length) result.problems.push(`logo: animations not finished after 4.5 s: ${stuck.join(', ')}`);
    if (!result.logo.pacifico) result.problems.push('logo: the Pacifico font did not load');
  }
  results.push(result);
  await browser.close();
}

// The glow, judged against Chromium's rendering of the same sign: WebKit lighting much less of the box means no glow.
const reference = results.find((result) => result.engine === 'chromium')?.logo?.litShare;
for (const result of results) {
  if (reference && result.logo && result.engine !== 'chromium' && result.logo.litShare < reference * 0.6) {
    result.problems.push(`logo: neon glow missing (${result.logo.litShare} of the sign lit, Chromium ${reference})`);
  }
}

const lines = [`# Browser check: ${live ? url : 'this commit on a local server'}`, '', `Taken ${new Date().toISOString()}${process.env.GITHUB_SHA ? ` at ${process.env.GITHUB_SHA.slice(0, 7)}` : ''}.`, ''];
for (const result of results) {
  lines.push(`## ${result.target} (${result.engine} ${result.version})`, '');
  if (result.logo) lines.push(`Logo: beer/glass ${result.logo.beerFill}, lit ${result.logo.litShare}, font ${result.logo.pacifico ? 'loaded' : 'missing'}, animations ${result.logo.animations.join(' ') || 'none'}`, '');
  lines.push(...(result.problems.length ? result.problems.map((problem) => `- PROBLEM ${problem}`) : ['- no problems']), '');
  lines.push(`Screenshots: ${result.screenshots.join(', ')}`, '');
}
const summary = lines.join('\n');
await writeFile(join(out, 'summary.md'), summary);
await writeFile(join(out, 'report.json'), JSON.stringify({ url: live ? url : 'local', at: new Date().toISOString(), commit: process.env.GITHUB_SHA ?? null, results }, null, 2));
console.log(summary);
if (process.env.GITHUB_ACTIONS) {
  for (const result of results) for (const problem of result.problems) console.log(`::error title=${result.target}::${problem.replace(/[\r\n]+/g, ' ').slice(0, 400)}`);
}
await app?.close();
if (dataDir) await rm(dataDir, { recursive: true, force: true });
process.exit(results.some((result) => result.problems.length) ? 1 : 0);
