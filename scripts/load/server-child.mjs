// The Rounds server under test, in its own process so its memory, CPU and event loop are measured apart from the load
// generator. Local simulation only: createApplication refuses production, and this listens on 127.0.0.1.
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { createApplication } from '../../src/server.mjs';

const config = JSON.parse(process.env.ROUNDS_LOAD_CONFIG);
const app = await createApplication({ dataDir: config.dataDir, workerInterval: config.workerInterval, rateLimit: config.rateLimit,
  ...(config.owner && { owner: config.owner }) });
const url = await app.listen(0);
const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
let lastElu = performance.eventLoopUtilization();
let lastCpu = process.cpuUsage();
let lastAt = performance.now();
// The histogram includes its own 10 ms sampling interval; report only the lateness beyond it.
const ms = (ns) => Math.max(0, Math.round(ns / 1e4 - 1000) / 100);

process.on('message', async (message) => {
  if (message.type === 'sample') {
    const memory = process.memoryUsage();
    const elu = performance.eventLoopUtilization(lastElu);
    const cpu = process.cpuUsage(lastCpu);
    const now = performance.now();
    const wall = (now - lastAt) * 1000;
    lastElu = performance.eventLoopUtilization(); lastCpu = process.cpuUsage(); lastAt = now;
    process.send({ type: 'sample', id: message.id, rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal, external: memory.external,
      eventLoopUtilization: Math.round(elu.utilization * 1000) / 1000, cpuPercent: Math.round(((cpu.user + cpu.system) / wall) * 1000) / 10,
      loopDelayP50: ms(loop.percentile(50)), loopDelayP99: ms(loop.percentile(99)), loopDelayMax: ms(loop.max) });
    loop.reset();
  } else if (message.type === 'fault') {
    // The provider simulator's own fault injection (lost response, outage), as test/payments-break.test.mjs uses it.
    app.service.simulator.armFault(message.kind, message.mode);
  } else if (message.type === 'close') {
    await app.close();
    process.send({ type: 'closed' }, () => process.exit(0));
  }
});
process.send({ type: 'ready', url, pid: process.pid });
