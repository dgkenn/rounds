import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { defaultVenueId, moveRenamedVenues } from './venues.mjs';

const digest = token => createHash('sha256').update(token).digest('hex');

/** Per-tab working sessions: one role at one venue. Hosted sessions are tied to the signed-in account (see identity.mjs). */
export class SessionStore {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, actor_id TEXT NOT NULL, role TEXT NOT NULL,
        venue_id TEXT NOT NULL, expires_at INTEGER NOT NULL
      );`);
    // The account a hosted session belongs to; null for local rehearsal sessions.
    if (!this.db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'user_id'").get()) this.db.exec('ALTER TABLE sessions ADD COLUMN user_id TEXT');
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    // A session opened at a bar that was since renamed carries on at the new id (src/venues.mjs).
    moveRenamedVenues(this.db, ['sessions']);
  }
  // Local rehearsal and demo (no account): any role, Bartender A or B, at the bar the caller picked (checked by the caller).
  // Hosted (account): the caller has already checked the account may act in this role at this venue; the actor is the account.
  create(role, staffId, account = null, venueId = defaultVenueId) {
    if (!['customer', 'bartender', 'manager'].includes(role)) return null;
    if (!account && role === 'bartender' && !['bartender-a', 'bartender-b'].includes(staffId ?? 'bartender-a')) return null;
    const actor = account ? { id: account.userId, role, venueId: account.venueId } : {
      id: role === 'customer' ? randomUUID() : role === 'manager' ? 'manager-local' : staffId ?? 'bartender-a',
      role, venueId,
    };
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO sessions (token_hash, actor_id, role, venue_id, expires_at, user_id) VALUES (?, ?, ?, ?, ?, ?)')
      .run(digest(token), actor.id, role, actor.venueId, Date.now() + 7 * 86400_000, account?.userId ?? null);
    return { token, actor, mode: 'simulation' };
  }
  get(token) {
    if (typeof token !== 'string' || token.length > 128) return null;
    const row = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?').get(digest(token), Date.now());
    return row ? { id: row.actor_id, role: row.role, venueId: row.venue_id, userId: row.user_id ?? null } : null;
  }
  sweep(now = Date.now()) { this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now); }
  close() { this.db.close(); }
}
