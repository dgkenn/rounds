import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const digest = token => createHash('sha256').update(token).digest('hex');

/** Local rehearsal identities only. Replace with a managed identity provider before hosting. */
export class SessionStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, actor_id TEXT NOT NULL, role TEXT NOT NULL,
        venue_id TEXT NOT NULL, expires_at INTEGER NOT NULL
      );`);
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  }
  create(role, staffId) {
    if (!['customer', 'bartender', 'manager'].includes(role)) return null;
    if (role === 'bartender' && !['bartender-a', 'bartender-b'].includes(staffId ?? 'bartender-a')) return null;
    const actor = {
      id: role === 'customer' ? randomUUID() : role === 'manager' ? 'manager-local' : staffId ?? 'bartender-a',
      role, venueId: 'small-victories',
    };
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)').run(digest(token), actor.id, role, actor.venueId, Date.now() + 7 * 86400_000);
    return { token, actor, mode: 'simulation' };
  }
  get(token) {
    if (typeof token !== 'string' || token.length > 128) return null;
    const row = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?').get(digest(token), Date.now());
    return row ? { id: row.actor_id, role: row.role, venueId: row.venue_id } : null;
  }
  close() { this.db.close(); }
}
