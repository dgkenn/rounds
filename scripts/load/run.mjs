#!/usr/bin/env node
// Load and endurance test for Rounds against a LOCAL server this script starts (simulated payments and Toast).
//   npm run load -- friday [--guests=200 --minutes=10]      busy Friday night, compressed
//   npm run load -- soak   [--minutes=30 --rate=6]          steady moderate load, watching memory and drift
//   npm run load -- history [--steps=250,500,...]           polled reads against a growing order history
// See docs/LOAD_TEST.md for every option. It never contacts a remote host.
import { fork } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, loadavg, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../../src/accounts.mjs';
import { Metrics, summarise } from './metrics.mjs';
import { runBar } from './scenario.mjs';
import { checkInvariants } from './invariants.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v = 'true'] = a.slice(2).split('='); return [k, v]; }));
const scenario = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'friday';
if (scenario === 'history') { await import('./history.mjs'); process.exit(0); }
if (!['friday', 'soak'].includes(scenario)) { console.error('Usage: npm run load -- friday|soak|history [--option=value ...]'); process.exit(2); }
const num = (name, fallback) => (args[name] === undefined ? fallback : Number(args[name]));
const triangular = (u, mode) => (u < mode ? Math.sqrt(u * mode) : 1 - Math.sqrt((1 - u) * (1 - mode)));

const minutes = num('minutes', scenario === 'friday' ? 10 : 30);
const rate = num('rate', 6);
const guests = num('guests', scenario === 'friday' ? 200 : Math.round(rate * minutes));
const windowMs = minutes * 60_000;
const options = {
  scenario, minutes, guests, seed: num('seed', 20261210),
  auth: args.auth ?? 'accounts',
  bartenders: num('bartenders', 4),
  // Friday: a four-hour night squeezed into the run; soak: a slower clock.
  compression: num('compression', scenario === 'friday' ? (num('night-hours', 4) * 60) / minutes : 12),
  tabShare: num('tab-share', scenario === 'friday' ? 0.15 : 0.1),
  cancelShare: num('cancel-share', 0.08),
  refundShare: num('refund-share', 0.03),
  raceShare: num('race-share', 0.03),
  minRounds: num('min-rounds', 1), maxRounds: num('max-rounds', scenario === 'friday' ? 3 : 2),
  pollMs: num('poll-ms', 3500),
  capacityRetries: num('capacity-retries', 8),
  reconcileEveryMs: num('reconcile-every', 120) * 1000,
  faultEveryMs: num('faults-every', 15) * 1000,
  workerInterval: num('worker-interval', 2000),
  rateLimit: num('rate-limit', 600),
  probe: args.probe === undefined ? scenario === 'friday' : args.probe === 'true',
  probeAtMs: windowMs * 0.5,
  lastCallMs: scenario === 'friday' ? windowMs * 0.85 : windowMs,
  arrival: scenario === 'friday'
    // Arrivals over the first 60% of the night, busiest about a third of the way in.
    ? (i, random) => triangular(random(), 0.35) * windowMs * 0.6
    : (i, random) => Math.min(windowMs - 1000, (i / rate) * 60_000 + random() * 5000),
};

const environment = () => {
  const read = (path) => { try { return readFileSync(path, 'utf8').trim(); } catch { return 'unavailable'; } };
  return { node: process.version, platform: `${process.platform} ${process.arch}`, cpus: cpus().length, availableParallelism: availableParallelism(),
    cpuModel: cpus()[0]?.model, cgroupCpuMax: read('/sys/fs/cgroup/cpu.max'), cgroupMemoryMax: read('/sys/fs/cgroup/memory.max'),
    totalMemoryMB: Math.round(totalmem() / 2 ** 20), loadAverageAtStart: loadavg().map((n) => Math.round(n * 100) / 100) };
};

const log = (message) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${message}`);
const outDir = resolve(args.out ?? join(tmpdir(), `rounds-load-${scenario}-${new Date().toISOString().replace(/[:.]/g, '-')}`));
await mkdir(outDir, { recursive: true });
const dataDir = await mkdtemp(join(tmpdir(), 'rounds-load-data-'));
const env = environment();
log(`${scenario}: ${guests} guests over ${minutes} min, auth=${options.auth}, compression ${options.compression}x, data ${dataDir}, results ${outDir}`);
log(`machine: ${env.cpus} CPUs (cgroup cpu.max ${env.cgroupCpuMax}), memory ${env.totalMemoryMB} MB (cgroup ${env.cgroupMemoryMax}), Node ${env.node}`);

// ---- The server, in its own process --------------------------------------------------------------------------------
let owner = null;
if (options.auth === 'accounts') {
  const ownerPassword = `owner-${randomUUID()}`;
  owner = { username: 'loadowner', passwordHash: await hashPassword(ownerPassword), password: ownerPassword };
}
const serverLog = createWriteStream(join(outDir, 'server.log'));
const child = fork(join(here, 'server-child.mjs'), [], {
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  env: { ...process.env, NODE_ENV: 'development', ROUNDS_LOAD_CONFIG: JSON.stringify({ dataDir, workerInterval: options.workerInterval, rateLimit: options.rateLimit,
    owner: owner && { username: owner.username, passwordHash: owner.passwordHash } }) },
});
child.stdout.pipe(serverLog); child.stderr.pipe(serverLog);
let serverErrorLines = 0;
child.stderr.on('data', (chunk) => { serverErrorLines += String(chunk).split('\n').filter(Boolean).length; });
const pending = new Map();
let ready;
const readyPromise = new Promise((accept, reject) => { ready = accept; child.once('exit', (code) => reject(new Error(`server exited early (${code})`))); });
child.on('message', (message) => {
  if (message.type === 'ready') ready(message);
  else if (message.type === 'sample' || message.type === 'closed') { const done = pending.get(message.id ?? 'closed'); pending.delete(message.id ?? 'closed'); done?.(message); }
});
const { url, pid } = await readyPromise;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error(`Refusing to load anything but a local server (${url}).`);
log(`server pid ${pid} at ${url}`);
let sampleId = 0;
const ask = (type, extra = {}) => new Promise((accept) => { const id = ++sampleId; pending.set(id, accept); child.send({ type, id, ...extra }); });
const server = { fault: (kind, mode) => child.send({ type: 'fault', kind, mode }) };

const dbFiles = ['rounds.sqlite', 'provider.sqlite', 'sessions.sqlite', 'toast-sim.sqlite'];
const fileSize = (name) => { const path = join(dataDir, name); return existsSync(path) ? statSync(path).size : 0; };
const dbSizes = () => Object.fromEntries(dbFiles.map((name) => [name, { db: fileSize(name), wal: fileSize(`${name}-wal`) }]));
const metrics = new Metrics({ windowMs: 60_000 });
const takeSample = async () => {
  const sample = await ask('sample');
  const sizes = dbSizes();
  metrics.sample({ rssMB: +(sample.rss / 2 ** 20).toFixed(1), heapUsedMB: +(sample.heapUsed / 2 ** 20).toFixed(1), heapTotalMB: +(sample.heapTotal / 2 ** 20).toFixed(1),
    externalMB: +(sample.external / 2 ** 20).toFixed(1), elu: sample.eventLoopUtilization, cpuPercent: sample.cpuPercent,
    loopP50: sample.loopDelayP50, loopP99: sample.loopDelayP99, loopMax: sample.loopDelayMax,
    roundsDbKB: Math.round((sizes['rounds.sqlite'].db + sizes['rounds.sqlite'].wal) / 1024), providerDbKB: Math.round((sizes['provider.sqlite'].db + sizes['provider.sqlite'].wal) / 1024),
    sessionsDbKB: Math.round((sizes['sessions.sqlite'].db + sizes['sessions.sqlite'].wal) / 1024) });
};
await takeSample();
const sampler = setInterval(takeSample, num('sample-every', 5) * 1000);

let result;
try {
  result = await runBar({ base: url, metrics, options: { ...options, owner }, server, log });
} finally {
  clearInterval(sampler);
}
await takeSample();
const finalSizes = dbSizes();
await new Promise((accept) => { pending.set('closed', accept); child.send({ type: 'close' }); });
await new Promise((accept) => (child.exitCode !== null ? accept() : child.once('exit', accept)));
serverLog.end();
log('server stopped; checking the money');
const invariants = checkInvariants(dataDir, { dashboard: result.dashboard, served: result.served });

// ---- Report --------------------------------------------------------------------------------------------------------
const routes = metrics.routeTable();
const totals = metrics.totals();
const keyRoutes = ['GET /api/orders', 'GET /api/dashboard', 'POST /api/orders', 'POST /api/orders/:id/claim'];
const drift = metrics.drift(keyRoutes);
const memory = metrics.samples;
const first = memory[1] ?? memory[0];
const last = memory.at(-1);
const report = {
  scenario, options: { ...options, arrival: undefined, owner: undefined }, environment: env, url, totals, routes, drift, samples: memory,
  outcomes: result.outcomes, counters: Object.fromEntries(metrics.events), probe: result.probe, activeSeconds: Math.round(result.activeMs / 1000),
  clientLatency: { claimToCaptureSeenByBartender: summarise(result.captureLagMs), placeToServe: summarise(result.placeToServeMs), waitInLine: summarise(result.lineWaitMs) },
  invariants, finalDbSizes: finalSizes, serverErrorLines,
  dashboardMetrics: result.dashboard?.metrics,
};
await writeFile(join(outDir, 'results.json'), JSON.stringify(report, null, 2));

const mb = (bytes) => (bytes / 2 ** 20).toFixed(2);
const cell = (s) => (s?.count ? `${s.p50} / ${s.p95} / ${s.p99}${s.avgKB !== undefined ? ` (${s.avgKB} KB)` : ''}` : '–');
const lines = [];
lines.push(`# Rounds load test: ${scenario}`, '');
lines.push(`${guests} guests, ${options.bartenders} bartenders, 1 manager; ${minutes} min arrival window (compression ${+options.compression.toFixed(1)}x); auth=${options.auth}; active ${report.activeSeconds}s.`);
lines.push(`Machine: ${env.cpus} CPUs (${env.cpuModel}), cgroup cpu.max \`${env.cgroupCpuMax}\`, memory.max \`${env.cgroupMemoryMax}\`, ${env.totalMemoryMB} MB RAM, Node ${env.node}.`, '');
lines.push(`Requests: ${totals.requests} (${totals.requestsPerSecond}/s); all-route latency p50/p95/p99 ${cell(totals.all)} ms; 5xx+no-answer ${totals.serverErrors}; 4xx ${totals.clientErrors}; 429 ${totals.limited}.`, '');
lines.push('## Routes', '', '| Route | Count | p50 ms | p95 ms | p99 ms | max ms | avg KB | 5xx/none | 4xx (codes) | 429 |', '|---|---:|---:|---:|---:|---:|---:|---:|---|---:|');
for (const r of routes) {
  const codes = Object.entries(r.codes).filter(([k]) => !k.startsWith('429')).map(([k, n]) => `${k}×${n}`).join(', ');
  lines.push(`| ${r.route} | ${r.count} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.max} | ${r.avgKB} | ${r.serverErrors} | ${r.clientErrors}${codes ? ` (${codes})` : ''} | ${r.limited} |`);
}
lines.push('', '## Latency by minute (p50 / p95 / p99 ms)', '', `| Minute | Requests | All | ${keyRoutes.join(' | ')} |`, `|---:|---:|---|${keyRoutes.map(() => '---').join('|')}|`);
for (const row of drift) lines.push(`| ${row.minute} | ${row.requests} | ${cell(row.all)} | ${keyRoutes.map((r) => cell(row[r])).join(' | ')} |`);
lines.push('', '## Server process over time', '', '| t (s) | RSS MB | heap used MB | ELU | CPU % | loop delay p99 ms | loop max ms | rounds.sqlite KB | provider KB | sessions KB |', '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
const step = Math.max(1, Math.floor(memory.length / 40));
for (const [i, s] of memory.entries()) if (i % step === 0 || i === memory.length - 1) lines.push(`| ${s.t} | ${s.rssMB} | ${s.heapUsedMB} | ${s.elu} | ${s.cpuPercent} | ${s.loopP99} | ${s.loopMax} | ${s.roundsDbKB} | ${s.providerDbKB} | ${s.sessionsDbKB} |`);
lines.push('', `Memory: RSS ${first.rssMB} → ${last.rssMB} MB (peak ${Math.max(...memory.map((s) => s.rssMB))}), heap used ${first.heapUsedMB} → ${last.heapUsedMB} MB (peak ${Math.max(...memory.map((s) => s.heapUsedMB))}).`);
lines.push('', '## Database files at the end', '', '| File | DB MB | WAL MB |', '|---|---:|---:|');
for (const [name, size] of Object.entries(finalSizes)) lines.push(`| ${name} | ${mb(size.db)} | ${mb(size.wal)} |`);
lines.push('', '## Worker and client lags (ms, p50 / p95 / p99, count)', '', '| Lag | p50 / p95 / p99 | max | n |', '|---|---|---:|---:|');
const lagRows = { ...Object.fromEntries(Object.entries(invariants.lags).map(([k, v]) => [`server: ${k}`, v])), ...Object.fromEntries(Object.entries(report.clientLatency).map(([k, v]) => [`client: ${k}`, v])) };
for (const [name, s] of Object.entries(lagRows)) lines.push(`| ${name} | ${cell(s)} | ${s.max ?? '–'} | ${s.count} |`);
lines.push('', '## Outcomes', '', '```', JSON.stringify(result.outcomes, null, 1), '```', '', '## Counters', '', '```', JSON.stringify(report.counters, null, 1), '```');
if (result.probe) lines.push('', '## Rate-limit probe (one stuck phone)', '', '```', JSON.stringify(result.probe, null, 1), '```');
lines.push('', '## Invariants', '', '| Check | Result | Detail |', '|---|---|---|');
for (const c of invariants.checks) lines.push(`| ${c.name} | ${c.pass ? 'PASS' : '**FAIL**'} | ${c.detail} |`);
lines.push('', `Reconciliation findings: ${invariants.reconciliation.errors} errors, ${invariants.reconciliation.warnings} warnings ${invariants.reconciliation.codes.join(', ')}`);
lines.push('', '```', JSON.stringify(invariants.counts, null, 1), '```', '', `Server stderr lines: ${serverErrorLines} (see server.log).`);
await writeFile(join(outDir, 'report.md'), `${lines.join('\n')}\n`);
console.log(`\n${lines.join('\n')}\n`);
log(`results: ${join(outDir, 'report.md')} and results.json`);
if (args['keep-data'] !== 'true') await rm(dataDir, { recursive: true, force: true });
process.exit(invariants.checks.every((c) => c.pass) ? 0 : 1);
