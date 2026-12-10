#!/usr/bin/env node
// Growth probe: how the screens every staff device polls (GET /api/orders, GET /api/dashboard) behave as the venue's order
// history grows over nights and weeks. Grows a LOCAL server's history through the real API (order, claim, prepare, serve)
// and times the polled reads at each step.
//   npm run load -- history [--steps=250,500,1000,2000,4000] [--reads=30]
// The per-session rate limit is raised for this probe only, because one bartender session rings thousands of rounds.
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Client } from './http-client.mjs';
import { Metrics, summarise } from './metrics.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, v = 'true'] = a.slice(2).split('='); return [k, v]; }));
const steps = (args.steps ?? '250,500,1000,2000,4000').split(',').map(Number);
const reads = Number(args.reads ?? 30);
const dataDir = await mkdtemp(join(tmpdir(), 'rounds-history-'));
const child = fork(join(here, 'server-child.mjs'), [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  env: { ...process.env, NODE_ENV: 'development', ROUNDS_LOAD_CONFIG: JSON.stringify({ dataDir, workerInterval: 2000, rateLimit: 1_000_000 }) } });
const { url } = await new Promise((accept) => child.on('message', (m) => m.type === 'ready' && accept(m)));
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error('local servers only');
const metrics = new Metrics();
const device = async (role, staffId) => { const c = new Client(url, metrics, { name: role }); c.token = (await c.post('/api/session', { role, staffId })).data.token; return c; };
const bartender = await device('bartender', 'bartender-a');
const manager = await device('manager');
const menu = (await manager.get('/api/menu')).data.items.filter((item) => item.available && item.price > 0 && !item.requiredModifier).slice(0, 12);
let guest = await device('customer');
let made = 0;
const ring = async () => {
  if (made % 50 === 0) guest = await device('customer');
  const items = [{ itemId: menu[made % menu.length].id, quantity: 1 + (made % 2) }];
  let order = (await guest.post('/api/orders', { items, tipBps: 2000, firstName: 'Hist', lastName: 'Ory', payment: { method: 'simulated' }, idempotencyKey: randomUUID() })).data;
  order = (await bartender.post(`/api/orders/${order.id}/claim`, { version: order.version, eligible: true })).data;
  for (const line of order.items) order = (await bartender.post(`/api/orders/${order.id}/prepare`, { version: order.version, itemId: line.id, prepared: true })).data;
  await bartender.post(`/api/orders/${order.id}/serve`, { version: order.version, eligible: true });
  made += 1;
};
const time = async (client, path) => {
  const out = [];
  let bytes = 0;
  for (let i = 0; i < reads; i += 1) { const started = performance.now(); const r = await client.get(path); out.push(performance.now() - started); bytes = JSON.stringify(r.data).length; }
  return { ...summarise(out), kb: Math.round(bytes / 1024) };
};
const rows = [];
for (const target of steps) {
  while (made < target) await ring();
  const orders = await time(bartender, '/api/orders');
  const dashboard = await time(manager, '/api/dashboard');
  const db = statSync(join(dataDir, 'rounds.sqlite')).size + statSync(join(dataDir, 'rounds.sqlite-wal')).size;
  rows.push({ orders: made, ordersP50: orders.p50, ordersP95: orders.p95, ordersKB: orders.kb, dashboardP50: dashboard.p50, dashboardP95: dashboard.p95, dashboardKB: dashboard.kb, roundsDbMB: +(db / 2 ** 20).toFixed(1) });
  console.log(JSON.stringify(rows.at(-1)));
}
console.log('\n| Orders in history | GET /api/orders (bartender) p50 / p95 ms | response KB | GET /api/dashboard p50 / p95 ms | response KB | rounds.sqlite MB |');
console.log('|---:|---|---:|---|---:|---:|');
for (const r of rows) console.log(`| ${r.orders} | ${r.ordersP50} / ${r.ordersP95} | ${r.ordersKB} | ${r.dashboardP50} / ${r.dashboardP95} | ${r.dashboardKB} | ${r.roundsDbMB} |`);
await new Promise((accept) => { child.on('message', (m) => m.type === 'closed' && accept()); child.send({ type: 'close' }); });
for (const c of [bartender, manager, guest]) c.close();
await rm(dataDir, { recursive: true, force: true });
