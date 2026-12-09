import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Owner sign-in. Only a salted scrypt hash is ever stored or configured; the password itself never is.
const scrypt = promisify(scryptCallback);
const cost = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const encode = (buffer) => buffer.toString('base64url');

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw new Error('A password needs at least 8 and at most 200 characters.');
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, 32, cost);
  return `scrypt$${cost.N}$${cost.r}$${cost.p}$${encode(salt)}$${encode(hash)}`;
}

export async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (typeof password !== 'string' || password.length > 200 || parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [N, r, p] = parts.slice(1, 4).map(Number);
  // Only the cost this build writes is accepted, so a tampered setting cannot make sign-in cheap.
  if (N !== cost.N || r !== cost.r || p !== cost.p) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length !== 16 || expected.length !== 32) return false;
  const actual = await scrypt(password.normalize('NFKC'), salt, 32, cost);
  return timingSafeEqual(actual, expected);
}

const digest = (token) => createHash('sha256').update(token).digest('hex');
export const rememberSeconds = 30 * 86400;
const browserSessionMs = 12 * 3600_000;

// Signed-in browsers. The cookie carries a random token; only its SHA-256 is stored.
export class AccountSessions {
  constructor(db) {
    this.db = db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS account_sessions (
      token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, remember INTEGER NOT NULL, expires_at INTEGER NOT NULL);`);
    this.db.prepare('DELETE FROM account_sessions WHERE expires_at < ?').run(Date.now());
  }
  create(username, remember) {
    const token = randomBytes(32).toString('base64url');
    const expires = Date.now() + (remember ? rememberSeconds * 1000 : browserSessionMs);
    this.db.prepare('INSERT INTO account_sessions VALUES (?, ?, ?, ?)').run(digest(token), username, Number(remember), expires);
    return token;
  }
  get(token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    return this.db.prepare('SELECT username FROM account_sessions WHERE token_hash = ? AND expires_at > ?').get(digest(token), Date.now())?.username ?? null;
  }
  revoke(token) { if (typeof token === 'string') this.db.prepare('DELETE FROM account_sessions WHERE token_hash = ?').run(digest(token)); }
}

// Five wrong passwords from one address lock sign-in there for 15 minutes; 50 from anywhere lock it everywhere.
export class LoginLimiter {
  #failures = new Map();
  #window = 15 * 60_000;
  #count(key, now) {
    const entry = this.#failures.get(key);
    return entry && entry.until > now ? entry.count : 0;
  }
  locked(address, now = Date.now()) { return this.#count(address, now) >= 5 || this.#count('*', now) >= 50; }
  fail(address, now = Date.now()) {
    for (const key of [address, '*']) this.#failures.set(key, { count: this.#count(key, now) + 1, until: this.#count(key, now) ? this.#failures.get(key).until : now + this.#window });
    if (this.#failures.size > 5000) for (const [key, value] of this.#failures) if (value.until <= now) this.#failures.delete(key);
  }
  // A correct password gives back the attempt counted up front, globally too, then clears the address.
  succeed(address, now = Date.now()) {
    this.#failures.delete(address);
    const all = this.#failures.get('*');
    if (all && all.until > now && all.count > 0) all.count -= 1;
  }
}

export function readCookie(header, name) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}
