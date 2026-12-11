// One command for "something is wrong": everything a cloud session needs to find the fault, with no one opening a dashboard.
//
//   node scripts/diagnose.mjs [--since 24h] [--install ID] [--ref CODE] [--request ID] [--kind KIND] [--world real|demo|local]
//                             [--json] [--limit 300] [--url https://roundsdrinks.onrender.com]
//
// It prints, from the live service:
//   1. health: mode, deployed commit, when the server started;
//   2. the last Render deploys (status, commit, message);
//   3. stored diagnostics (GET /api/ops/errors): the app's error reports, failed self-checks, Send-to-support texts and the
//      server's own SERVER ERROR records, grouped (same kind, message and screen counted together, with how many phones, which
//      versions and devices), then the devices and versions in use (visit records);
//   4. matching lines from Render's log search (CLIENT ERROR, SERVER ERROR, crashes), which also covers a server too broken
//      to store anything;
//   5. the latest WebKit/iPhone browser check from the ci-reports branch (scripts/browser-check.mjs).
//
// Keys: Render's API key comes from RENDER_API_KEY, or, in the Claude cloud environment for this repo, from the environment's
// saved network secret for api.render.com (the proxy adds it; a placeholder is sent). The ops token is read from the service's
// ROUNDS_OPS_TOKEN setting through Render's API. Neither is ever printed.
import { execFileSync, spawnSync } from 'node:child_process';

// Behind the cloud session's HTTPS proxy (which adds the saved Render key), Node's fetch must be told to use it.
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
  const child = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' } });
  process.exit(child.status ?? 1);
}

const args = process.argv.slice(2);
const option = (name, fallback = undefined) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : fallback; };
const flag = (name) => args.includes(`--${name}`);
const site = option('url', 'https://roundsdrinks.onrender.com');
const since = option('since', '24h');
const world = option('world', 'real');
const limit = option('limit', '300');
const asJson = flag('json');
const renderKey = process.env.RENDER_API_KEY || 'placeholder-added-by-the-proxy';
const out = [];
const say = (...lines) => out.push(...(lines.length ? lines : ['']));
const result = { site, since, world };

async function render(path) {
  const response = await fetch(`https://api.render.com/v1${path}`, { headers: { Authorization: `Bearer ${renderKey}`, Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Render API ${path.split('?')[0]} answered ${response.status}`);
  return response.json();
}
const ago = (iso) => { if (!iso) return '?'; const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000); return minutes < 90 ? `${minutes} min ago` : minutes < 2880 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} d ago`; };

// 1. Health.
try {
  const health = (await (await fetch(`${site}/api/health`, { signal: AbortSignal.timeout(90_000) })).json()).data;
  result.health = health;
  say(`# Rounds diagnosis (${site}, since ${since}, world ${world})`, '');
  say(`Health: ${health.mode}${health.productionEnabled ? ' LIVE PAYMENTS' : ''}, commit ${health.commit ?? 'unknown'}, server started ${health.startedAt ?? '?'} (${ago(health.startedAt)})`);
} catch (error) {
  say(`# Rounds diagnosis (${site})`, '', `Health: NOT REACHABLE (${error.message}). A sleeping free instance takes up to a minute; a crash shows in the logs below.`);
}

// 2. Render: service, deploys, ops token.
let service = null;
let opsToken = null;
try {
  const host = new URL(site).host;
  const services = await render('/services?limit=50');
  service = services.map((entry) => entry.service).find((entry) => entry.serviceDetails?.url?.includes(host)) ?? services.map((entry) => entry.service).find((entry) => /roundsdrinks/i.test(entry.name));
  if (!service) throw new Error('no Render service for this site');
  const deploys = await render(`/services/${service.id}/deploys?limit=3`);
  result.deploys = deploys.map(({ deploy }) => ({ status: deploy.status, commit: deploy.commit?.id?.slice(0, 7), message: deploy.commit?.message?.split('\n')[0], finishedAt: deploy.finishedAt }));
  say('', '## Deploys', ...result.deploys.map((deploy) => `- ${deploy.status} ${deploy.commit} "${deploy.message}" ${deploy.finishedAt ? `finished ${ago(deploy.finishedAt)}` : ''}`));
  const vars = await render(`/services/${service.id}/env-vars?limit=100`);
  opsToken = vars.map((entry) => entry.envVar).find((entry) => entry.key === 'ROUNDS_OPS_TOKEN')?.value ?? null;
} catch (error) {
  say('', `Render API: ${error.message}. Set RENDER_API_KEY, or check the environment's saved network secret for api.render.com.`);
}

// 3. Stored diagnostics.
const filters = { since, world, install: option('install'), ref: option('ref'), requestId: option('request'), kind: option('kind'), limit };
if (opsToken) {
  try {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value && value !== 'all'));
    const response = await fetch(`${site}/api/ops/errors?${query}`, { headers: { Authorization: `Bearer ${opsToken}` }, signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`answered ${response.status}`);
    const data = (await response.json()).data;
    const events = data.events;
    result.events = events;
    const visits = events.filter((event) => event.kind === 'visit');
    const faults = events.filter((event) => event.kind !== 'visit');
    say('', `## Stored diagnostics: ${faults.length} fault records, ${visits.length} visits (${data.stored} kept in all)`);
    const groups = new Map();
    for (const event of faults) {
      const key = `${event.source}|${event.kind}|${event.message}|${event.where ?? event.path ?? ''}`;
      const group = groups.get(key) ?? { event, count: 0, installs: new Set(), versions: new Set(), devices: new Set(), first: event.at, last: event.at, ids: new Set() };
      group.count += event.count ?? 1;
      if (event.install) group.installs.add(event.install.slice(0, 8));
      group.versions.add(event.source === 'server' ? `server` : `${event.platform}${event.version ? ` app ${event.version}(${event.build})` : ''} ${event.cache ?? ''}`.trim());
      if (event.os || event.browser) group.devices.add(`${event.os ?? '?'} / ${event.browser ?? '?'}`);
      if (event.requestId) group.ids.add(event.requestId);
      group.first = event.at < group.first ? event.at : group.first;
      groups.set(key, group);
    }
    for (const group of [...groups.values()].sort((a, b) => b.count - a.count)) {
      const event = group.event;
      say(`- ${group.count}x ${event.source === 'server' ? 'SERVER' : event.kind}: ${event.message}${event.where ? ` [${event.where}]` : event.path ? ` [${event.method} ${event.path} ${event.code}]` : ''}`);
      say(`    ${group.installs.size} phone(s) ${[...group.installs].join(' ')}; ${[...group.versions].join(', ')}; ${[...group.devices].join(', ') || 'device unknown'}; ${ago(group.first)} to ${ago(event.at)}${event.role ? `; ${event.role} at ${event.venueId}` : ''}${group.ids.size ? `; request ids ${[...group.ids].join(' ')}` : ''}`);
      if (event.status !== undefined) say(`    status ${event.status}`);
      if (event.stack) say(...event.stack.split('\n').slice(0, 4).map((line) => `    | ${line}`));
      if (event.kind === 'diagnostics') say(`    ref ${event.ref}:`, ...String(event.text).split('\n').map((line) => `    > ${line}`));
    }
    const devices = new Map();
    for (const visit of visits) {
      const key = `${visit.platform}${visit.version ? ` app ${visit.version}(${visit.build})` : ''} ${visit.cache} | ${visit.os ?? '?'} / ${visit.browser ?? '?'}${visit.standalone ? ' (Home Screen)' : ''}`;
      const entry = devices.get(key) ?? { count: 0, failed: 0 };
      entry.count += 1;
      if (!/checks ok/.test(visit.message)) entry.failed += 1;
      devices.set(key, entry);
    }
    if (devices.size) say('', '## In use (visits)', ...[...devices].map(([key, entry]) => `- ${entry.count}x ${key}${entry.failed ? `, ${entry.failed} with failed self-checks` : ''}`));
  } catch (error) {
    say('', `Stored diagnostics: could not read /api/ops/errors (${error.message}).`);
  }
} else {
  say('', 'Stored diagnostics: ROUNDS_OPS_TOKEN is not set on the service; only the log search below is available.');
}

// 4. Render log search.
if (service) {
  try {
    const start = new Date(Date.now() - ({ m: 60e3, h: 3600e3, d: 86400e3 }[since.slice(-1)] ?? 3600e3) * Number.parseInt(since, 10)).toISOString();
    const lines = [];
    for (const text of ['SERVER ERROR', 'CLIENT ERROR', 'Request failed', 'Uncaught', 'FATAL', 'Error:']) {
      const query = new URLSearchParams({ ownerId: service.ownerId, resource: service.id, text, limit: '50', direction: 'backward', startTime: start, endTime: new Date().toISOString() });
      const logs = await render(`/logs?${query}`);
      for (const entry of logs.logs ?? []) lines.push(`${entry.timestamp} ${String(entry.message).slice(0, 400)}`);
    }
    const unique = [...new Set(lines)].sort().reverse();
    const shown = unique.filter((line) => world === 'all' || !line.includes('"world":"demo"') || world === 'demo');
    result.logs = shown;
    say('', `## Render logs (${shown.length} matching lines, newest first)`, ...shown.slice(0, 40).map((line) => `- ${line}`));
  } catch (error) {
    say('', `Render logs: ${error.message}`);
  }
}

// 5. The latest browser check (WebKit = every iPhone browser and Safari).
try {
  execFileSync('git', ['fetch', '-q', '--depth=1', 'origin', 'ci-reports'], { stdio: 'ignore', timeout: 60_000 });
  const listing = execFileSync('git', ['ls-tree', '--name-only', 'FETCH_HEAD', 'browser/'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  say('', '## Browser checks (ci-reports branch)');
  for (const folder of listing) {
    const run = execFileSync('git', ['show', `FETCH_HEAD:${folder}/run.txt`], { encoding: 'utf8' }).trim().replace(/\n/g, '; ');
    const summary = execFileSync('git', ['show', `FETCH_HEAD:${folder}/summary.md`], { encoding: 'utf8' });
    const problems = summary.split('\n').filter((line) => line.startsWith('- ') || line.startsWith('## ') || line.startsWith('Logo:'));
    say(`- ${folder}: ${run}`, ...problems.map((line) => `    ${line}`));
  }
  say('  Screenshots: git show FETCH_HEAD:browser/<folder>/<file>.png > file, then read it.');
} catch {
  say('', 'Browser checks: no ci-reports branch yet (run the "Browser check" workflow).');
}

if (asJson) console.log(JSON.stringify(result, null, 2));
else console.log(out.join('\n'));
