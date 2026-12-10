import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

// Password hashing for the owner and for guest and staff accounts. Only a salted scrypt hash is ever stored or configured.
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

// Counts failures per key (an address, an account) and locks that key for a while once it reaches the limit.
// Keys are separate: a bar full of guests on one Wi-Fi address shares the address count but not each other's account counts.
export class Throttle {
  #failures = new Map();
  constructor(limit, windowMs = 15 * 60_000) { this.limit = limit; this.windowMs = windowMs; }
  #count(key, now) {
    const entry = this.#failures.get(key);
    return entry && entry.until > now ? entry.count : 0;
  }
  locked(key, now = Date.now()) { return this.#count(key, now) >= this.limit; }
  fail(key, now = Date.now()) {
    const count = this.#count(key, now);
    this.#failures.set(key, { count: count + 1, until: count ? this.#failures.get(key).until : now + this.windowMs });
    if (this.#failures.size > 5000) for (const [entry, value] of this.#failures) if (value.until <= now) this.#failures.delete(entry);
  }
  clear(key) { this.#failures.delete(key); }
  // Take back one counted attempt (it turned out right), without resetting the attempts before it.
  forgive(key, now = Date.now()) {
    const count = this.#count(key, now);
    if (count > 1) this.#failures.get(key).count = count - 1; else this.#failures.delete(key);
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
