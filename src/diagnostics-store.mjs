import { DatabaseSync } from 'node:sqlite';

// Diagnostics kept on the server (data/diagnostics.sqlite, replicated by Litestream like the other files, so it survives the free
// instance's sleeps and deploys): the app's scrubbed error reports, its visits and self-checks, and the server's own unexpected
// errors. Read with the ops token (GET /api/ops/errors) or scripts/diagnose.mjs. Separate from the orders database, never joined
// with it, and bounded: the oldest rows go after maxAgeDays or beyond maxRows.
export class DiagnosticsStore {
  #db;
  #insert;
  #added = 0;
  constructor(path, { maxRows = 20000, maxAgeDays = 30, clock = Date.now } = {}) {
    this.maxRows = maxRows;
    this.maxAge = maxAgeDays * 86400_000;
    this.clock = clock;
    this.#db = new DatabaseSync(path);
    this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL, world TEXT NOT NULL, kind TEXT NOT NULL,
        install TEXT, ref TEXT, request_id TEXT, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_at ON events (at);`);
    this.#insert = this.#db.prepare('INSERT INTO events (at, source, world, kind, install, ref, request_id, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    this.prune();
  }

  // source: 'client' or 'server'. entry: the object that was logged (already scrubbed).
  add(source, entry) {
    this.#insert.run(this.clock(), source, String(entry.world ?? 'local'), String(entry.kind ?? 'error'), entry.install ?? null, entry.ref ?? null,
      entry.requestId ?? null, JSON.stringify(entry));
    if (++this.#added % 200 === 0) this.prune();
  }

  prune() {
    this.#db.prepare('DELETE FROM events WHERE at < ?').run(this.clock() - this.maxAge);
    this.#db.prepare('DELETE FROM events WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?)').run(this.maxRows);
  }

  // Newest first. Every filter is optional; since/until are epoch milliseconds.
  list({ since, until, source, world, kind, install, ref, requestId, limit = 200 } = {}) {
    const where = [];
    const values = [];
    const add = (clause, value) => { if (value !== undefined && value !== null && value !== '') { where.push(clause); values.push(value); } };
    add('at >= ?', since); add('at <= ?', until); add('source = ?', source); add('world = ?', world); add('kind = ?', kind);
    add('install = ?', install); add('ref = ?', ref); add('request_id = ?', requestId);
    const rows = this.#db.prepare(`SELECT id, at, source, body FROM events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`)
      .all(...values, Math.max(1, Math.min(Number(limit) || 200, 1000)));
    // `at` is when the server stored it (phone clocks can be wrong); the phone's own time is kept as `phoneAt`.
    return rows.map((row) => {
      const { at: phoneAt, ...body } = JSON.parse(row.body);
      return { ...body, ...(phoneAt ? { phoneAt } : {}), id: row.id, at: new Date(row.at).toISOString(), source: row.source };
    });
  }

  count() { return this.#db.prepare('SELECT COUNT(*) AS n FROM events').get().n; }
  close() { this.#db.close(); }
}
