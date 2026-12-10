import { Agent, request } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { routeOf } from './metrics.mjs';

// One phone or bar device: its own keep-alive connection pool, its own session token and account cookie.
// localAddress lets each guest come from its own loopback address, as guests on cellular data would.
export class Client {
  constructor(base, metrics, { name, localAddress = '127.0.0.1', timeoutMs = 8000 } = {}) {
    const url = new URL(base);
    this.host = url.hostname;
    this.port = Number(url.port);
    this.metrics = metrics;
    this.name = name;
    this.localAddress = localAddress;
    this.timeoutMs = timeoutMs;
    this.agent = new Agent({ keepAlive: true, maxSockets: 4 });
    this.token = null;
    this.cookie = null;
    // A 429 tells this device to wait; every request from it waits, as a real client honouring Retry-After would.
    this.blockedUntil = 0;
  }

  #send(method, path, body, anonymous) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = { Accept: 'application/json' };
    if (this.token && !anonymous) headers['X-Rounds-Session'] = this.token;
    if (this.cookie) headers.Cookie = this.cookie;
    if (payload !== undefined) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    return new Promise((resolve) => {
      const started = performance.now();
      const req = request({ host: this.host, port: this.port, method, path, headers, agent: this.agent, localAddress: this.localAddress }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const ms = performance.now() - started;
          let json = null;
          const text = Buffer.concat(chunks).toString('utf8');
          if ((res.headers['content-type'] ?? '').startsWith('application/json')) { try { json = JSON.parse(text); } catch { json = null; } }
          resolve({ status: res.statusCode, ms, json, headers: res.headers, bytes: text.length });
        });
        res.on('error', () => resolve({ status: 0, ms: performance.now() - started, json: null, headers: {}, error: 'response_error' }));
      });
      req.setTimeout(this.timeoutMs, () => req.destroy(new Error('timeout')));
      req.on('error', (error) => resolve({ status: 0, ms: performance.now() - started, json: null, headers: {}, error: error.message }));
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  // retry: repeat on no answer or 5xx. Only for reads and for writes that carry their own idempotency key, which the
  // repeat reuses unchanged (AGENTS.md: a retry reuses the original operation and parameters).
  // anonymous: no session header (a guest's menu read, as public/app.js sends it). limitedRetries: how many 429 waits to sit out.
  async call(method, path, body, { retry = method === 'GET', attempts = 4, anonymous = false, limitedRetries = 2 } = {}) {
    const route = routeOf(method, path);
    let limitedTries = 0;
    for (let attempt = 1; ; attempt += 1) {
      const wait = this.blockedUntil - Date.now();
      if (wait > 0) await sleep(wait);
      const result = await this.#send(method, path, body, anonymous);
      const code = result.json?.error?.code ?? result.error ?? null;
      this.metrics.record(route, result.status, result.ms, code, result.bytes ?? 0);
      const setCookie = result.headers['set-cookie'];
      if (setCookie) {
        // A hosted server names it __Host-rounds_account and clears the old rounds_account in the same answer.
        const pairs = [].concat(setCookie).map((line) => line.split(';')[0]);
        const account = pairs.find((pair) => pair.startsWith('__Host-rounds_account=')) ?? pairs.find((pair) => pair.startsWith('rounds_account='));
        if (account) this.cookie = account.endsWith('=') ? null : account;
      }
      if (result.status === 429) {
        const seconds = Number(result.headers['retry-after']);
        this.blockedUntil = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
        this.metrics.count('client_waited_for_retry_after');
        // Refused before it ran, so repeating it is safe. Give up after a few waits and let the actor decide.
        if (++limitedTries <= limitedRetries) continue;
      } else if ((result.status === 0 || (result.status >= 500 && code !== 'intake_capacity')) && retry && attempt < attempts) {
        // intake_capacity (every pickup word in use) is an answer, not a fault: the guest waits for the bar, see scenario.mjs.
        this.metrics.count(`client_retry_${result.status === 0 ? 'no_answer' : result.status}`);
        await sleep(300 * 2 ** (attempt - 1));
        continue;
      }
      return { status: result.status, data: result.json?.data, error: result.json?.error ?? (result.status === 0 ? { code: result.error } : null), ms: result.ms };
    }
  }

  get(path, options) { return this.call('GET', path, undefined, options); }
  post(path, body = {}, options) { return this.call('POST', path, body, options); }
  close() { this.agent.destroy(); }
}
