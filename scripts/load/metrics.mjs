// Latency and status bookkeeping for the load harness. Everything is kept in memory and summarised at the end.

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

const round1 = (value) => (value === null ? null : Math.round(value * 10) / 10);

export function summarise(values) {
  const sorted = Float64Array.from(values).sort();
  const sum = sorted.reduce((total, value) => total + value, 0);
  return { count: sorted.length, mean: round1(sorted.length ? sum / sorted.length : null), p50: round1(percentile(sorted, 50)),
    p95: round1(percentile(sorted, 95)), p99: round1(percentile(sorted, 99)), max: round1(sorted.length ? sorted[sorted.length - 1] : null) };
}

// Route label: method plus the path with ids replaced, so /api/orders/<uuid>/claim and every other claim share one row.
export function routeOf(method, path) {
  const clean = path.split('?')[0].replace(/\/api\/(orders|tabs)\/[A-Za-z0-9_-]+/, '/api/$1/:id');
  return `${method} ${clean}`;
}

export class Metrics {
  constructor({ windowMs = 60_000 } = {}) {
    this.start = Date.now();
    this.windowMs = windowMs;
    this.routes = new Map();
    this.windows = new Map();
    this.events = new Map();
    this.samples = [];
  }

  #route(route) {
    let entry = this.routes.get(route);
    if (!entry) { entry = { latencies: [], statuses: new Map(), codes: new Map(), bytes: 0 }; this.routes.set(route, entry); }
    return entry;
  }

  // status 0 means no HTTP answer (timeout or connection error).
  record(route, status, ms, code = null, bytes = 0) {
    const entry = this.#route(route);
    entry.latencies.push(ms);
    entry.bytes += bytes;
    entry.statuses.set(status, (entry.statuses.get(status) ?? 0) + 1);
    if (status >= 400 || status === 0) {
      const key = `${status} ${code ?? ''}`.trim();
      entry.codes.set(key, (entry.codes.get(key) ?? 0) + 1);
    }
    const index = Math.floor((Date.now() - this.start) / this.windowMs);
    let window = this.windows.get(index);
    if (!window) { window = new Map(); this.windows.set(index, window); }
    let bucket = window.get(route);
    if (!bucket) { bucket = { latencies: [], errors: 0, limited: 0, bytes: 0 }; window.set(route, bucket); }
    bucket.latencies.push(ms);
    bucket.bytes += bytes;
    if (status === 429) bucket.limited += 1;
    else if (status >= 500 || status === 0) bucket.errors += 1;
  }

  // Counted outcomes that are not one HTTP call: abandoned rounds, races won and lost, retries.
  count(name, by = 1) { this.events.set(name, (this.events.get(name) ?? 0) + by); }

  sample(value) { this.samples.push({ t: Math.round((Date.now() - this.start) / 1000), ...value }); }

  routeTable() {
    return [...this.routes].map(([route, entry]) => {
      const total = entry.latencies.length;
      const by = Object.fromEntries([...entry.statuses].sort(([a], [b]) => a - b));
      const limited = entry.statuses.get(429) ?? 0;
      const serverErrors = [...entry.statuses].filter(([status]) => status >= 500 || status === 0).reduce((sum, [, n]) => sum + n, 0);
      const clientErrors = [...entry.statuses].filter(([status]) => status >= 400 && status < 500 && status !== 429).reduce((sum, [, n]) => sum + n, 0);
      return { route, ...summarise(entry.latencies), avgKB: total ? Math.round(entry.bytes / total / 102.4) / 10 : 0, statuses: by, limited, serverErrors, clientErrors,
        errorRate: total ? Math.round(((serverErrors) / total) * 10000) / 100 : 0,
        codes: Object.fromEntries([...entry.codes].sort(([, a], [, b]) => b - a)) };
    }).sort((a, b) => b.count - a.count);
  }

  // Per-window latency for the routes that matter for drift.
  drift(routes) {
    return [...this.windows].sort(([a], [b]) => a - b).map(([index, window]) => {
      const row = { minute: Math.round((index * this.windowMs) / 60_000 * 10) / 10, requests: 0, errors: 0, limited: 0 };
      for (const bucket of window.values()) { row.requests += bucket.latencies.length; row.errors += bucket.errors; row.limited += bucket.limited; }
      const all = [...window.values()].flatMap((bucket) => bucket.latencies);
      row.all = summarise(all);
      for (const route of routes) {
        const bucket = window.get(route);
        row[route] = bucket ? { ...summarise(bucket.latencies), avgKB: Math.round(bucket.bytes / bucket.latencies.length / 102.4) / 10 } : null;
      }
      return row;
    });
  }

  totals() {
    let requests = 0, limited = 0, serverErrors = 0, clientErrors = 0;
    for (const entry of this.routes.values()) {
      for (const [status, n] of entry.statuses) {
        requests += n;
        if (status === 429) limited += n;
        else if (status >= 500 || status === 0) serverErrors += n;
        else if (status >= 400) clientErrors += n;
      }
    }
    const seconds = (Date.now() - this.start) / 1000;
    return { requests, limited, serverErrors, clientErrors, seconds: Math.round(seconds), requestsPerSecond: Math.round((requests / seconds) * 10) / 10,
      all: summarise([...this.routes.values()].flatMap((entry) => entry.latencies)) };
  }
}
