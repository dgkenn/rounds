import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hashPassword, verifyPassword } from './accounts.mjs';

// Accounts for the hosted app: guests sign up with email and password, Google or Apple; staff join a venue through an
// invite link the owner creates. The owner comes from the server environment (ROUNDS_OWNER_*) and is never a table row.
// Only hashes of cookie tokens, invite tokens and sign-in states are stored.

export const ownerId = 'owner';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const isToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const staffRoles = new Set(['bartender', 'manager']);
export const rememberSeconds = 30 * 86400;
const browserSessionMs = 12 * 3600_000;
const inviteMs = 7 * 86400_000;
const stateMs = 10 * 60_000;
export const tipChoices = [0, 1800, 2000, 2500, 3000];
export const payChoices = ['card', 'apple_pay', 'google_pay'];
// A real, fixed hash, so a sign-in for an email that has no account costs the same as a wrong password.
const decoyHash = await hashPassword(randomBytes(12).toString('base64url'));

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

export function normalEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function cleanName(value, fallback = '') {
  const name = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim() : '';
  return (name || fallback).slice(0, 60);
}

export class Identity {
  #db;
  #owner;
  // owner: { username, passwordHash } from the environment. venues: id → display name.
  constructor(db, { owner, venues }) {
    this.#db = db;
    this.#owner = owner;
    this.venues = venues;
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, email TEXT UNIQUE, email_verified INTEGER NOT NULL DEFAULT 0, password_hash TEXT,
        google_sub TEXT UNIQUE, apple_sub TEXT UNIQUE, name TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS user_sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, remember INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS staff (
        venue_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('bartender', 'manager')),
        name TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL, PRIMARY KEY (venue_id, user_id));
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, venue_id TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('bartender', 'manager')),
        name TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        used_by TEXT, used_at INTEGER, revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS sign_in_states (
        state_hash TEXT PRIMARY KEY, provider TEXT NOT NULL, binder_hash TEXT NOT NULL, verifier TEXT NOT NULL,
        nonce TEXT NOT NULL, remember INTEGER NOT NULL, expires_at INTEGER NOT NULL);`);
    // Added after launch: guest settings and the 21+ confirmation. ADD COLUMN fails harmlessly once it exists.
    for (const column of ["settings TEXT NOT NULL DEFAULT '{}'", 'adult_confirmed_at INTEGER']) {
      try { db.exec(`ALTER TABLE users ADD COLUMN ${column}`); } catch (error) { if (!/duplicate column/i.test(error.message)) throw error; }
    }
    this.sweep();
    // A new owner password in the server settings ends every owner sign-in made with the old one (security finding 10).
    db.exec('CREATE TABLE IF NOT EXISTS identity_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    const ownerMark = owner ? digest(`${owner.username}\n${owner.passwordHash}`) : 'none';
    const stored = db.prepare(`SELECT value FROM identity_meta WHERE key = 'owner'`).get()?.value;
    if (stored !== ownerMark) {
      if (stored !== undefined || ownerMark === 'none') db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(ownerId);
      db.prepare(`INSERT INTO identity_meta(key, value) VALUES ('owner', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(ownerMark);
    }
  }

  // Expired sign-ins and unfinished Google/Apple sign-in starts (security finding 11). Called at start-up and by the worker.
  sweep(now = Date.now()) {
    this.#db.prepare('DELETE FROM user_sessions WHERE expires_at < ?').run(now);
    this.#db.prepare('DELETE FROM sign_in_states WHERE expires_at < ?').run(now);
  }

  #tx(work) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.#db.exec('COMMIT'); return result; } catch (error) { this.#db.exec('ROLLBACK'); throw error; }
  }

  // ---- Password accounts -------------------------------------------------------------------------------------------

  async signUp({ email, password, name, adult }) {
    const address = normalEmail(email);
    if (!address) throw fail(422, 'INVALID_EMAIL', 'Enter a valid email address.');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw fail(422, 'WEAK_PASSWORD', 'Use a password of at least 8 characters.');
    const displayName = cleanName(name);
    if (!displayName) throw fail(422, 'NAME_REQUIRED', 'Enter your name.');
    if (adult !== true) throw fail(422, 'AGE_REQUIRED', 'Confirm that you are 21 or older.');
    const hash = await hashPassword(password);
    const id = randomUUID();
    try {
      this.#db.prepare('INSERT INTO users (id, email, email_verified, password_hash, name, created_at, adult_confirmed_at) VALUES (?, ?, 0, ?, ?, ?, ?)')
        .run(id, address, hash, displayName, Date.now(), Date.now());
    } catch (error) {
      if (/UNIQUE/.test(error.message)) throw fail(409, 'EMAIL_TAKEN', 'An account already uses that email. Sign in instead.');
      throw error;
    }
    return id;
  }

  // identifier: the owner's username or a guest's email. Returns the user id, or null. Always runs one hash check.
  async signIn(identifier, password) {
    const name = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
    const secret = typeof password === 'string' ? password : '';
    if (this.#owner && name === this.#owner.username.toLowerCase()) {
      return (await verifyPassword(secret, this.#owner.passwordHash)) ? ownerId : null;
    }
    const email = normalEmail(name);
    const row = email ? this.#db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(email) : null;
    const matches = await verifyPassword(secret, row?.password_hash ?? decoyHash);
    return matches && row?.password_hash ? row.id : null;
  }

  // ---- Google and Apple --------------------------------------------------------------------------------------------

  // claims: { provider: 'google'|'apple', sub, email, emailVerified, name } from a validated ID token.
  // A known provider account signs straight in. Otherwise a verified email links to the account with that email; if that
  // account was made with a password nobody ever proved owns the address, the password is removed, so whoever set it up
  // with someone else's email cannot keep a way in. With no match, a new account is made.
  externalSignIn({ provider, sub, email, emailVerified, name }) {
    const column = { google: 'google_sub', apple: 'apple_sub' }[provider];
    if (!column || typeof sub !== 'string' || !sub || sub.length > 255) throw fail(400, 'SIGN_IN_FAILED', 'The sign-in could not be confirmed.');
    return this.#tx(() => {
      const known = this.#db.prepare(`SELECT id FROM users WHERE ${column} = ?`).get(sub);
      if (known) return known.id;
      const address = emailVerified ? normalEmail(email) : null;
      const existing = address ? this.#db.prepare('SELECT id, email_verified FROM users WHERE email = ?').get(address) : null;
      if (existing) {
        this.#db.prepare(`UPDATE users SET ${column} = ?, email_verified = 1, password_hash = CASE WHEN email_verified = 1 THEN password_hash END WHERE id = ?`)
          .run(sub, existing.id);
        if (!existing.email_verified) this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(existing.id);
        return existing.id;
      }
      const id = randomUUID();
      this.#db.prepare(`INSERT INTO users (id, email, email_verified, ${column}, name, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, address, address ? 1 : 0, sub, cleanName(name, address ? address.split('@')[0] : 'Guest'), Date.now());
      return id;
    });
  }

  // One-time state for a Google or Apple round trip, bound to this browser by a random cookie value (the binder).
  createSignInState(provider, { remember }) {
    const [state, binder, verifier, nonce] = [token(), token(), token(), token()];
    this.#db.prepare('INSERT INTO sign_in_states VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(digest(state), provider, digest(binder), verifier, nonce, Number(Boolean(remember)), Date.now() + stateMs);
    return { state, binder, verifier, nonce };
  }

  takeSignInState(provider, state, binder) {
    if (!isToken(state) || !isToken(binder)) return null;
    return this.#tx(() => {
      const row = this.#db.prepare('SELECT * FROM sign_in_states WHERE state_hash = ?').get(digest(state));
      if (row) this.#db.prepare('DELETE FROM sign_in_states WHERE state_hash = ?').run(row.state_hash);
      if (!row || row.provider !== provider || row.expires_at < Date.now() || row.binder_hash !== digest(binder)) return null;
      return { verifier: row.verifier, nonce: row.nonce, remember: Boolean(row.remember) };
    });
  }

  // ---- Browser sign-ins (HttpOnly cookie) ---------------------------------------------------------------------------

  createSession(userId, remember) {
    const value = token();
    this.#db.prepare('INSERT INTO user_sessions VALUES (?, ?, ?, ?)')
      .run(digest(value), userId, Number(Boolean(remember)), Date.now() + (remember ? rememberSeconds * 1000 : browserSessionMs));
    return value;
  }

  sessionUser(value) {
    if (!isToken(value)) return null;
    const id = this.#db.prepare('SELECT user_id FROM user_sessions WHERE token_hash = ? AND expires_at > ?').get(digest(value), Date.now())?.user_id ?? null;
    if (!id) return null;
    return id === ownerId ? (this.#owner ? id : null) : (this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(id) ? id : null);
  }

  endSession(value) { if (isToken(value)) this.#db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(digest(value)); }

  // ---- Who may do what ---------------------------------------------------------------------------------------------

  #staffRow(venueId, userId) {
    return this.#db.prepare('SELECT role, name FROM staff WHERE venue_id = ? AND user_id = ?').get(venueId, userId);
  }

  canAct(userId, role, venueId) {
    if (!userId || !Object.hasOwn(this.venues, venueId)) return false;
    if (role === 'customer') return true;
    if (userId === ownerId) return staffRoles.has(role);
    const row = this.#staffRow(venueId, userId);
    return role === 'bartender' ? Boolean(row) : role === 'manager' ? row?.role === 'manager' : false;
  }

  // For the order service: may this id own and work orders at this venue?
  isBartender(venueId, id) { return id === ownerId ? Boolean(this.#owner) : Boolean(this.#staffRow(venueId, id)); }

  profile(userId) {
    const venues = Object.keys(this.venues);
    if (userId === ownerId) {
      return { userId, name: 'Owner', email: null, owner: true, username: this.#owner.username,
        roles: Object.fromEntries(venues.map((venue) => [venue, 'manager'])) };
    }
    const user = this.#db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return null;
    const roles = Object.fromEntries(this.#db.prepare('SELECT venue_id, role FROM staff WHERE user_id = ?').all(userId).map((row) => [row.venue_id, row.role]));
    return { userId, name: user.name, email: user.email, owner: false, username: user.email ?? user.name, roles,
      settings: this.#settings(user), hasPassword: Boolean(user.password_hash), linked: { google: Boolean(user.google_sub), apple: Boolean(user.apple_sub) },
      adultConfirmed: Boolean(user.adult_confirmed_at), memberSince: user.created_at };
  }

  // ---- Account settings (guests and staff; the owner's sign-in lives in the server environment) ------------------------

  #settings(user) {
    let saved = {};
    try { saved = JSON.parse(user.settings ?? '{}'); } catch { saved = {}; }
    return { defaultTipBps: saved.defaultTipBps ?? 2000, payMethod: saved.payMethod ?? null, homeVenue: saved.homeVenue ?? null };
  }

  #user(userId) {
    if (userId === ownerId) throw fail(403, 'OWNER_SETTINGS', 'The owner sign-in is set in the server settings, not here.');
    const user = this.#db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) throw fail(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
    return user;
  }

  // Only the listed fields, each checked; anything else in the request is ignored.
  updateSettings(userId, changes) {
    const user = this.#user(userId);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw fail(400, 'INVALID_SETTINGS', 'Send the settings to change.');
    const next = this.#settings(user);
    let name = user.name;
    if (changes.name !== undefined) {
      name = cleanName(changes.name);
      if (!name) throw fail(422, 'NAME_REQUIRED', 'Enter your name.');
    }
    if (changes.defaultTipBps !== undefined) {
      if (!tipChoices.includes(changes.defaultTipBps)) throw fail(422, 'INVALID_TIP', 'Pick one of the tip options.');
      next.defaultTipBps = changes.defaultTipBps;
    }
    if (changes.payMethod !== undefined) {
      if (changes.payMethod !== null && !payChoices.includes(changes.payMethod)) throw fail(422, 'INVALID_PAYMENT', 'Pick a payment method Rounds offers.');
      next.payMethod = changes.payMethod;
    }
    if (changes.homeVenue !== undefined) {
      if (changes.homeVenue !== null && !Object.hasOwn(this.venues, changes.homeVenue)) throw fail(422, 'INVALID_VENUE', 'Pick a bar that is on Rounds.');
      next.homeVenue = changes.homeVenue;
    }
    this.#db.prepare('UPDATE users SET name = ?, settings = ? WHERE id = ?').run(name, JSON.stringify(next), userId);
    return this.profile(userId);
  }

  confirmAdult(userId) {
    this.#user(userId);
    this.#db.prepare('UPDATE users SET adult_confirmed_at = COALESCE(adult_confirmed_at, ?) WHERE id = ?').run(Date.now(), userId);
    return this.profile(userId);
  }

  // Change a password (the current one is required) or add one to a Google or Apple account that has a confirmed email.
  // Every other signed-in device is signed out; this one stays.
  async setPassword(userId, { current, next }, keepToken) {
    const user = this.#user(userId);
    if (typeof next !== 'string' || next.length < 8 || next.length > 200) throw fail(422, 'WEAK_PASSWORD', 'Use a password of at least 8 characters.');
    if (user.password_hash) {
      if (!(await verifyPassword(typeof current === 'string' ? current : '', user.password_hash))) throw fail(403, 'WRONG_PASSWORD', 'Your current password is not right.');
    } else if (!user.email || !user.email_verified) {
      throw fail(422, 'NO_EMAIL', 'This account has no confirmed email to sign in with. Keep using Google or Apple.');
    }
    const hash = await hashPassword(next);
    this.#tx(() => {
      this.#db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, userId);
      this.#endOthers(userId, keepToken);
    });
  }

  #endOthers(userId, keepToken) {
    this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?').run(userId, isToken(keepToken) ? digest(keepToken) : '');
  }

  // Sign out every other device (a lost phone). The owner can use this too.
  endOtherSessions(userId, keepToken) {
    const result = this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?').run(userId, isToken(keepToken) ? digest(keepToken) : '');
    return result.changes;
  }

  // Deletes the account, its sign-ins and its staff places. Past orders stay in the bar's records (they are receipts),
  // under the order's own name, not linked back to a person who can sign in.
  async deleteAccount(userId, { password, confirm }) {
    const user = this.#user(userId);
    if (confirm !== 'DELETE') throw fail(422, 'CONFIRM_DELETE', 'Type DELETE to confirm.');
    if (user.password_hash && !(await verifyPassword(typeof password === 'string' ? password : '', user.password_hash))) {
      throw fail(403, 'WRONG_PASSWORD', 'Your password is not right.');
    }
    this.#tx(() => {
      this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
      this.#db.prepare('DELETE FROM staff WHERE user_id = ?').run(userId);
      this.#db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    });
  }

  // Names of everyone who can own orders at a venue, for staff screens (transfer, tips, event log).
  directory(venueId) {
    const staff = this.#db.prepare('SELECT user_id AS id, name, role FROM staff WHERE venue_id = ? ORDER BY name').all(venueId);
    return [{ id: ownerId, name: 'Owner', role: 'manager', canOwn: true }, ...staff.map((row) => ({ ...row, canOwn: true }))];
  }

  // ---- Staff invites (owner only; checked by the caller) --------------------------------------------------------------

  createInvite(venueId, { role, name }, createdBy) {
    if (!Object.hasOwn(this.venues, venueId)) throw fail(404, 'VENUE_NOT_FOUND', 'That venue does not exist.');
    if (!staffRoles.has(role)) throw fail(422, 'INVALID_ROLE', 'Choose bartender or manager.');
    const displayName = cleanName(name);
    if (!displayName) throw fail(422, 'NAME_REQUIRED', 'Enter the staff member’s name.');
    const value = token();
    const id = randomUUID();
    const now = Date.now();
    this.#db.prepare('INSERT INTO invites (id, token_hash, venue_id, role, name, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, digest(value), venueId, role, displayName, createdBy, now, now + inviteMs);
    return { id, token: value, venueId, role, name: displayName, expiresAt: now + inviteMs };
  }

  // Single use. The person keeps their own account; the invite adds (or changes) their role at that venue.
  acceptInvite(value, userId) {
    if (!isToken(value)) throw fail(404, 'INVITE_INVALID', 'This invite link is not valid. Ask the owner for a new one.');
    if (userId === ownerId) throw fail(409, 'INVITE_OWNER', 'The owner already manages this venue. Open the invite while signed in as the staff member.');
    return this.#tx(() => {
      const invite = this.#db.prepare('SELECT * FROM invites WHERE token_hash = ?').get(digest(value));
      if (!invite || invite.revoked_at) throw fail(404, 'INVITE_INVALID', 'This invite link is not valid. Ask the owner for a new one.');
      if (invite.used_at) {
        if (invite.used_by === userId) return { venueId: invite.venue_id, role: invite.role };
        throw fail(409, 'INVITE_USED', 'This invite link was already used. Ask the owner for a new one.');
      }
      if (invite.expires_at < Date.now()) throw fail(410, 'INVITE_EXPIRED', 'This invite link has expired. Ask the owner for a new one.');
      this.#db.prepare('UPDATE invites SET used_by = ?, used_at = ? WHERE id = ?').run(userId, Date.now(), invite.id);
      this.#db.prepare(`INSERT INTO staff (venue_id, user_id, role, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (venue_id, user_id) DO UPDATE SET role = excluded.role, name = excluded.name, added_by = excluded.added_by, added_at = excluded.added_at`)
        .run(invite.venue_id, userId, invite.role, invite.name, invite.created_by, Date.now());
      return { venueId: invite.venue_id, role: invite.role };
    });
  }

  // Staff can also sign up like anyone else; the owner then adds their account here by email (or with an invite link).
  grantByEmail(venueId, { email, role }, grantedBy) {
    if (!Object.hasOwn(this.venues, venueId)) throw fail(404, 'VENUE_NOT_FOUND', 'That venue does not exist.');
    if (!staffRoles.has(role)) throw fail(422, 'INVALID_ROLE', 'Choose bartender or manager.');
    const address = normalEmail(email);
    if (!address) throw fail(422, 'INVALID_EMAIL', 'Enter a valid email address.');
    const user = this.#db.prepare('SELECT id, name FROM users WHERE email = ?').get(address);
    if (!user) throw fail(404, 'ACCOUNT_NOT_FOUND', 'No Rounds account uses that email. Ask them to create one first, or send an invite link.');
    this.#db.prepare(`INSERT INTO staff (venue_id, user_id, role, name, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (venue_id, user_id) DO UPDATE SET role = excluded.role, added_by = excluded.added_by, added_at = excluded.added_at`)
      .run(venueId, user.id, role, user.name, grantedBy, Date.now());
    return { userId: user.id, name: user.name, role };
  }

  staffOverview(venueId) {
    const now = Date.now();
    return {
      members: this.#db.prepare(`SELECT s.user_id AS id, s.name, s.role, s.added_at AS addedAt, u.email FROM staff s LEFT JOIN users u ON u.id = s.user_id
        WHERE s.venue_id = ? ORDER BY s.role DESC, s.name`).all(venueId).map((row) => ({ ...row })),
      invites: this.#db.prepare(`SELECT id, name, role, created_at AS createdAt, expires_at AS expiresAt FROM invites
        WHERE venue_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC`).all(venueId, now).map((row) => ({ ...row })),
    };
  }

  revokeInvite(venueId, id) {
    const result = this.#db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND venue_id = ? AND used_at IS NULL AND revoked_at IS NULL').run(Date.now(), id, venueId);
    if (!result.changes) throw fail(404, 'INVITE_NOT_FOUND', 'That invite is no longer pending.');
  }

  // Removal takes effect on the person's next request: every staff request re-checks membership.
  removeStaff(venueId, userId) {
    const result = this.#db.prepare('DELETE FROM staff WHERE venue_id = ? AND user_id = ?').run(venueId, userId);
    if (!result.changes) throw fail(404, 'STAFF_NOT_FOUND', 'That person is not on this venue’s staff.');
  }
}
