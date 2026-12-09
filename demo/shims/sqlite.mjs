// Browser stand-in for node:sqlite's DatabaseSync, backed by sql.js (pure JavaScript SQLite, no WebAssembly).
// Demo pages only: each database lives in memory and the demo shell saves its bytes to IndexedDB.
let SQL = null;
const initial = new Map();
export const open = new Map();

export function installSqlJs(sqlJs, saved = new Map()) {
  SQL = sqlJs;
  for (const [path, bytes] of saved) initial.set(path, bytes);
}

const values = (params) => params.map((value) => (value === undefined ? null : typeof value === 'boolean' ? Number(value) : value));

export class DatabaseSync {
  #db;
  constructor(path) {
    if (!SQL) throw new Error('sql.js is not loaded.');
    this.path = String(path);
    this.#db = new SQL.Database(initial.get(this.path));
    open.set(this.path, this);
  }
  exec(sql) { this.#db.exec(sql); }
  prepare(sql) {
    const db = this.#db;
    const rows = (params, first) => {
      const statement = db.prepare(sql);
      try {
        statement.bind(values(params));
        const out = [];
        while (statement.step()) {
          out.push(statement.getAsObject());
          if (first) break;
        }
        return out;
      } finally { statement.free(); }
    };
    return {
      get: (...params) => rows(params, true)[0],
      all: (...params) => rows(params, false),
      run: (...params) => {
        db.run(sql, values(params));
        return { changes: db.getRowsModified(), lastInsertRowid: db.exec('SELECT last_insert_rowid()')[0]?.values[0][0] ?? 0 };
      },
    };
  }
  // Rows changed since the last snapshot: sql.js reopens the connection on export, which resets the counter.
  get dirty() { return Number(this.#db.exec('SELECT total_changes()')[0]?.values[0][0] ?? 0) > 0; }
  // sql.js reopens the connection on export, so connection settings are applied again.
  snapshot() {
    const bytes = this.#db.export();
    this.#db.exec('PRAGMA foreign_keys = ON;');
    return bytes;
  }
  close() { open.delete(this.path); }
}
