import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hashPassword, verifyPassword } from './accounts.mjs';

// Accounts for the hosted app: guests sign up with email and password, Google or Apple; staff join a venue through an
// invite link the owner creates. The owner comes from the server environment (ROUNDS_OWNER_*) and is never a table row.
// Only hashes of cookie tokens, invite tokens, email link tokens and sign-in states are stored.

export const ownerId = 'owner';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const isToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const staffRoles = new Set(['bartender', 'manager']);
export const rememberSeconds = 30 * 86400;
const browserSessionMs = 12 * 3600_000;
const inviteMs = 7 * 86400_000;
const stateMs = 10 * 60_000;
const passkeyChallengeMs = 5 * 60_000;
export const passkeyLimit = 10;
// Email links: confirming an address works for 24 hours, a password reset for 30 minutes. Each works once.
export const verifyMs = 24 * 3600_000;
export const resetMs = 30 * 60_000;
export const tipChoices = [0, 1800, 2000, 2500, 3000];
export const payChoices = ['card', 'apple_pay', 'google_pay'];

// The manager's Tonight page, as each manager sets it up (user, 2026-12-11): which sections show and in what order, which
// tiles are hidden, when a wait counts as slow, and how roomy the tiles are. "Payments to check" is not in the list: money
// whose outcome is unknown always shows (AGENTS.md).
export const tonightSections = ['needs', 'rush', 'money', 'people', 'trend'];
export const tonightTiles = ['disputes', 'held', 'tabRequests', 'posNotSynced', 'undos', 'waiting', 'making', 'readyNotPicked', 'average',
  'sales', 'tips', 'refunds', 'tabsHeld', 'bartenders', 'vips', 'lastWeek'];
function cleanTonight(value) {
  if (value === null) return null;
  const bad = () => fail(422, 'INVALID_TONIGHT', 'That Tonight layout could not be saved. Reset it and try again.');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad();
  const { order, hidden, slowMinutes, density } = value;
  if (!Array.isArray(order) || order.length !== tonightSections.length || new Set(order).size !== order.length || !order.every((id) => tonightSections.includes(id))) throw bad();
  const known = [...tonightSections, ...tonightTiles];
  if (!Array.isArray(hidden) || hidden.length > known.length || new Set(hidden).size !== hidden.length || !hidden.every((id) => known.includes(id))) throw bad();
  if (!Number.isSafeInteger(slowMinutes) || slowMinutes < 1 || slowMinutes > 120) throw bad();
  if (!['comfortable', 'compact'].includes(density)) throw bad();
  return { order: [...order], hidden: [...hidden], slowMinutes, density };
}
// A real, fixed hash, so a sign-in for an email that has no account costs the same as a wrong password.
const decoyHash = await hashPassword(randomBytes(12).toString('base64url'));

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
// One rule for every new password: sign-up, change and reset.
function checkPassword(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > 200) throw fail(422, 'WEAK_PASSWORD', 'Use a password of at least 8 characters.');
}

export function normalEmail(value) {
  // One address, one spelling: "é" typed as one character or as "e" plus an accent is the same email.
  const email = typeof value === 'string' && value.isWellFormed() ? value.trim().normalize('NFC').toLowerCase() : '';
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

// Characters that draw nothing on their own (as in the close-out text check, src/domain.mjs).
const blankLooking = /[\s\p{Default_Ignorable_Code_Point}\p{M}\u2800]/gu;
// Staff and guests see these names: no control or direction-override characters (which reorder what follows), no private-use
// glyphs, no broken surrogates, and at least one character that draws something.
function cleanName(value, fallback = '') {
  let name = typeof value === 'string' ? value.toWellFormed().normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\p{Co}]/gu, '').replace(/\s+/g, ' ').trim() : '';
  if (!name.replace(blankLooking, '')) name = '';
  return [...(name || fallback)].slice(0, 60).join('');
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
        nonce TEXT NOT NULL, remember INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS email_tokens (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, purpose TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
        email TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
      CREATE INDEX IF NOT EXISTS email_tokens_user ON email_tokens (user_id, purpose);
      -- Passkeys (Face ID): the public key only, docs/superpowers/specs/2026-12-11-passkeys-design.md.
      CREATE TABLE IF NOT EXISTS passkeys (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL CHECK (counter >= 0),
        transports TEXT NOT NULL DEFAULT '[]', name TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER);
      CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id);
      CREATE TABLE IF NOT EXISTS passkey_challenges (
        challenge_hash TEXT PRIMARY KEY, purpose TEXT NOT NULL CHECK (purpose IN ('register', 'sign-in')), user_id TEXT,
        binder_hash TEXT, remember INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL);`);
    // Added after launch: guest settings and the 21+ confirmation. ADD COLUMN fails harmlessly once it exists.
    for (const column of ["settings TEXT NOT NULL DEFAULT '{}'", 'adult_confirmed_at INTEGER']) {
      try { db.exec(`ALTER TABLE users ADD COLUMN ${column}`); } catch (error) { if (!/duplicate column/i.test(error.message)) throw error; }
    }
    // Which passkey opened a sign-in, so removing the passkey ends the sign-ins it opened on other devices (null: a password,
    // Google or Apple). Added after launch, like the columns above.
    try { db.exec('ALTER TABLE user_sessions ADD COLUMN passkey_id TEXT'); } catch (error) { if (!/duplicate column/i.test(error.message)) throw error; }
    // Sign in with Apple: the newest refresh token per account (sealed by the server; this module never sees it readable), and
    // revocations still owed to Apple for deleted accounts. App Review 5.1.1(v) asks for the revocation on delete.
    db.exec(`
      CREATE TABLE IF NOT EXISTS apple_grants (user_id TEXT PRIMARY KEY, client_id TEXT NOT NULL, sealed TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS apple_revocations (id TEXT PRIMARY KEY, client_id TEXT NOT NULL, sealed TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, created_at INTEGER NOT NULL);`);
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

  // A bar renamed in src/venues.mjs: staff and invites move to the new id (moveTables), and so does each guest's saved home bar.
  moveRenamedVenues(renamed, moveTables) {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      moveTables(this.#db);
      for (const [from, to] of Object.entries(renamed)) {
        this.#db.prepare(`UPDATE users SET settings = json_set(settings, '$.homeVenue', ?) WHERE json_valid(settings)
          AND json_extract(settings, '$.homeVenue') = ?`).run(to, from);
      }
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  // Expired sign-ins and unfinished Google/Apple sign-in starts (security finding 11). Called at start-up and by the worker.
  sweep(now = Date.now()) {
    this.#db.prepare('DELETE FROM user_sessions WHERE expires_at < ?').run(now);
    this.#db.prepare('DELETE FROM sign_in_states WHERE expires_at < ?').run(now);
    // Used and expired links are kept a day so a late click still gets a clear "already used" or "expired" answer.
    this.#db.prepare('DELETE FROM email_tokens WHERE expires_at < ?').run(now - 86400_000);
    this.#db.prepare('DELETE FROM passkey_challenges WHERE expires_at < ?').run(now);
  }

  #tx(work) {
    this.#db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.#db.exec('COMMIT'); return result; } catch (error) { this.#db.exec('ROLLBACK'); throw error; }
  }

  // ---- Password accounts -------------------------------------------------------------------------------------------

  async signUp({ email, password, name, adult }) {
    const address = normalEmail(email);
    if (!address) throw fail(422, 'INVALID_EMAIL', 'Enter a valid email address.');
    checkPassword(password);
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

  // What wrong-password lockouts count against: the account a sign-in name belongs to, so guesses at sign-in and at the
  // account pages (change password, delete account) share one count. A name with no account is counted by itself, the same
  // way, so the lockout says nothing about which names have accounts.
  lockKey(identifier) {
    const name = typeof identifier === 'string' ? identifier.trim().toLowerCase() : '';
    if (this.#owner && name === this.#owner.username.toLowerCase()) return `account:${ownerId}`;
    const email = normalEmail(name);
    const row = email ? this.#db.prepare('SELECT id FROM users WHERE email = ?').get(email) : null;
    return row ? `account:${row.id}` : `name:${name}`;
  }

  // ---- Google and Apple --------------------------------------------------------------------------------------------

  // claims: { provider: 'google'|'apple', sub, email, emailVerified, name } from a validated ID token.
  // A known provider account signs straight in. Otherwise a verified email links to the account with that email; if that
  // account was made with a password nobody ever proved owns the address, the password is removed, so whoever set it up
  // with someone else's email cannot keep a way in. With no match, a new account is made.
  // appleGrant: { clientId, sealed } with Apple's refresh token already sealed by the caller, or null.
  externalSignIn({ provider, sub, email, emailVerified, name, appleGrant = null }) {
    const column = { google: 'google_sub', apple: 'apple_sub' }[provider];
    if (!column || typeof sub !== 'string' || !sub || sub.length > 255) throw fail(400, 'SIGN_IN_FAILED', 'The sign-in could not be confirmed.');
    return this.#tx(() => {
      const userId = this.#externalUser(column, sub, email, emailVerified, name);
      if (provider === 'apple' && appleGrant?.sealed && appleGrant.clientId) {
        this.#db.prepare(`INSERT INTO apple_grants (user_id, client_id, sealed, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET client_id = excluded.client_id, sealed = excluded.sealed, updated_at = excluded.updated_at`)
          .run(userId, appleGrant.clientId, appleGrant.sealed, Date.now());
      }
      return userId;
    });
  }

  #externalUser(column, sub, email, emailVerified, name) {
    const known = this.#db.prepare(`SELECT id FROM users WHERE ${column} = ?`).get(sub);
    if (known) return known.id;
    const address = emailVerified ? normalEmail(email) : null;
    const existing = address ? this.#db.prepare('SELECT id, email_verified FROM users WHERE email = ?').get(address) : null;
    if (existing) {
      this.#db.prepare(`UPDATE users SET ${column} = ?, email_verified = 1, password_hash = CASE WHEN email_verified = 1 THEN password_hash END WHERE id = ?`)
        .run(sub, existing.id);
      if (!existing.email_verified) {
        this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(existing.id);
        this.#forgetPasskeys(existing.id);
      }
      return existing.id;
    }
    const id = randomUUID();
    this.#db.prepare(`INSERT INTO users (id, email, email_verified, ${column}, name, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, address, address ? 1 : 0, sub, cleanName(name, address ? address.split('@')[0] : 'Guest'), Date.now());
    return id;
  }

  // Revocations owed to Apple and due now: [{ id, clientId, sealed }].
  dueAppleRevocations(now = Date.now()) {
    return this.#db.prepare('SELECT id, client_id AS clientId, sealed FROM apple_revocations WHERE next_at <= ? ORDER BY created_at LIMIT 50').all(now)
      .map((row) => ({ ...row }));
  }

  // done: Apple accepted it, or it can never succeed (the token can't be opened). Otherwise retried with growing waits
  // (1 min, 10 min, then hourly) and given up after 7 days, when Apple's own token has long expired from disuse.
  settleAppleRevocation(id, done, now = Date.now()) {
    const row = this.#db.prepare('SELECT attempts, created_at FROM apple_revocations WHERE id = ?').get(id);
    if (!row) return;
    if (done || now - row.created_at > 7 * 86_400_000) {
      this.#db.prepare('DELETE FROM apple_revocations WHERE id = ?').run(id);
      if (!done) console.error('Apple token revocation given up after 7 days', { id });
      return;
    }
    const wait = [60_000, 600_000][row.attempts] ?? 3600_000;
    this.#db.prepare('UPDATE apple_revocations SET attempts = attempts + 1, next_at = ? WHERE id = ?').run(now + wait, id);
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

  // ---- Email links: confirm an address, reset a password ------------------------------------------------------------
  // The token goes only into the emailed link; the database keeps its SHA-256 hash. A newer link of the same kind
  // replaces any earlier unused one.

  #issueEmailToken(userId, purpose, email) {
    const value = token();
    const now = Date.now();
    const expiresAt = now + (purpose === 'reset' ? resetMs : verifyMs);
    this.#tx(() => {
      this.#db.prepare('DELETE FROM email_tokens WHERE user_id = ? AND purpose = ? AND used_at IS NULL').run(userId, purpose);
      this.#db.prepare('INSERT INTO email_tokens (token_hash, user_id, purpose, email, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(digest(value), userId, purpose, email, now, expiresAt);
    });
    return { token: value, email, expiresAt };
  }

  // A link to confirm the account's email, or null when there is nothing to confirm (no email, or already confirmed).
  createVerification(userId) {
    const user = this.#user(userId);
    if (!user.email || user.email_verified) return null;
    return this.#issueEmailToken(userId, 'verify', user.email);
  }

  // A reset link for the account with this email, or null. The caller answers the same either way.
  createPasswordReset(email) {
    const address = normalEmail(email);
    const user = address ? this.#db.prepare('SELECT id FROM users WHERE email = ?').get(address) : null;
    return user ? this.#issueEmailToken(user.id, 'reset', address) : null;
  }

  // Inside a transaction: the live row for a link, or a clear error. Nothing is changed here.
  #emailToken(value, purpose) {
    const kind = purpose === 'reset' ? 'reset' : 'confirmation';
    const ask = purpose === 'reset' ? 'Ask for a new reset link.' : 'Open Account and choose Resend link.';
    const row = isToken(value) ? this.#db.prepare('SELECT * FROM email_tokens WHERE token_hash = ? AND purpose = ?').get(digest(value), purpose) : null;
    const user = row ? this.#db.prepare('SELECT id, email FROM users WHERE id = ?').get(row.user_id) : null;
    if (!row || !user || user.email !== row.email) throw fail(404, purpose === 'reset' ? 'RESET_LINK_INVALID' : 'VERIFY_LINK_INVALID', `This ${kind} link is not valid. It may have been replaced by a newer one. ${ask}`);
    if (row.used_at) throw fail(409, purpose === 'reset' ? 'RESET_LINK_USED' : 'VERIFY_LINK_USED', `This ${kind} link was already used. ${ask}`);
    if (row.expires_at <= Date.now()) throw fail(410, purpose === 'reset' ? 'RESET_LINK_EXPIRED' : 'VERIFY_LINK_EXPIRED', `This ${kind} link has expired. ${ask}`);
    return row;
  }

  // Confirming needs the browser to be signed in to the same account. Otherwise someone who signed up with another
  // person's address could get it confirmed just by that person clicking the link out of curiosity.
  verifyEmail(value, userId) {
    return this.#tx(() => {
      const row = this.#emailToken(value, 'verify');
      if (row.user_id !== userId) throw fail(403, 'VERIFY_OTHER_ACCOUNT', 'This link is for a different Rounds account. Sign in to the account that uses that email, then open the link again.');
      this.#db.prepare('UPDATE email_tokens SET used_at = ? WHERE token_hash = ?').run(Date.now(), row.token_hash);
      this.#db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(row.user_id);
      return { userId: row.user_id, email: row.email };
    });
  }

  // Sets the new password, marks the email confirmed (the link proved it) and signs out every device.
  // A weak password is refused before the link is used, so the person can try again with the same link.
  async resetPassword(value, password) {
    checkPassword(password);
    this.#emailToken(value, 'reset'); // a quick read first, so a bad link costs no password hashing
    const hash = await hashPassword(password);
    return this.#tx(() => {
      const row = this.#emailToken(value, 'reset');
      this.#db.prepare('UPDATE email_tokens SET used_at = ? WHERE token_hash = ?').run(Date.now(), row.token_hash);
      this.#db.prepare('DELETE FROM email_tokens WHERE user_id = ? AND used_at IS NULL').run(row.user_id);
      this.#db.prepare('UPDATE users SET password_hash = ?, email_verified = 1 WHERE id = ?').run(hash, row.user_id);
      this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(row.user_id);
      this.#forgetPasskeys(row.user_id);
      return { userId: row.user_id, email: row.email };
    });
  }

  // ---- Browser sign-ins (HttpOnly cookie) ---------------------------------------------------------------------------

  createSession(userId, remember, { passkeyId = null } = {}) {
    const value = token();
    this.#db.prepare('INSERT INTO user_sessions (token_hash, user_id, remember, expires_at, passkey_id) VALUES (?, ?, ?, ?, ?)')
      .run(digest(value), userId, Number(Boolean(remember)), Date.now() + (remember ? rememberSeconds * 1000 : browserSessionMs), passkeyId);
    return value;
  }

  sessionUser(value) {
    if (!isToken(value)) return null;
    const id = this.#db.prepare('SELECT user_id FROM user_sessions WHERE token_hash = ? AND expires_at > ?').get(digest(value), Date.now())?.user_id ?? null;
    if (!id) return null;
    return id === ownerId ? (this.#owner ? id : null) : (this.#db.prepare('SELECT 1 FROM users WHERE id = ?').get(id) ? id : null);
  }

  // How long a sign-in has left, for moving it to a renamed cookie without extending it.
  sessionLasts(value) {
    if (!isToken(value)) return null;
    const row = this.#db.prepare('SELECT remember, expires_at FROM user_sessions WHERE token_hash = ? AND expires_at > ?').get(digest(value), Date.now());
    return row ? { remember: Boolean(row.remember), seconds: Math.max(1, Math.floor((row.expires_at - Date.now()) / 1000)) } : null;
  }

  endSession(value) { if (isToken(value)) this.#db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(digest(value)); }

  // ---- Who may do what ---------------------------------------------------------------------------------------------

  #staffRow(venueId, userId) {
    return this.#db.prepare('SELECT role, name FROM staff WHERE venue_id = ? AND user_id = ?').get(venueId, userId);
  }

  // A guest buys drinks only once they have said they are 21 or older (Google and Apple sign-ups confirm it on first order).
  isAdult(userId) {
    if (userId === ownerId) return true;
    return Boolean(this.#db.prepare('SELECT adult_confirmed_at FROM users WHERE id = ?').get(userId)?.adult_confirmed_at);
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
      emailVerified: Boolean(user.email && user.email_verified), adultConfirmed: Boolean(user.adult_confirmed_at), memberSince: user.created_at,
      passkeys: this.passkeysFor(userId) };
  }

  // ---- Passkeys (Face ID) --------------------------------------------------------------------------------------------
  // The WebAuthn checks themselves are in src/passkeys.mjs; this keeps the records. Challenges are stored as hashes and
  // work once: taking one deletes it, whatever happens next.

  createPasskeyChallenge(purpose, { userId = null, binder = null, remember = false } = {}) {
    if (purpose === 'register') this.#user(userId);
    const challenge = token();
    this.#db.prepare('INSERT INTO passkey_challenges VALUES (?, ?, ?, ?, ?, ?)')
      .run(digest(challenge), purpose, userId, binder ? digest(binder) : null, Number(Boolean(remember)), Date.now() + passkeyChallengeMs);
    return challenge;
  }

  // A sign-in challenge belongs to the browser that asked for it (binder); a registration challenge to the account.
  takePasskeyChallenge(challenge, purpose, { userId = null, binder = null } = {}) {
    if (!isToken(challenge)) return null;
    const row = this.#db.prepare('DELETE FROM passkey_challenges WHERE challenge_hash = ? RETURNING *').get(digest(challenge));
    if (!row || row.purpose !== purpose || row.expires_at < Date.now()) return null;
    if (purpose === 'register' && (!userId || row.user_id !== userId)) return null;
    if (purpose === 'sign-in' && (!isToken(binder) || row.binder_hash !== digest(binder))) return null;
    return { remember: Boolean(row.remember), userId: row.user_id };
  }

  // A passkey is a way in, so whatever locks everyone else out of an account (a reset link, Google or Apple proving the
  // email of an account nobody had confirmed, deleting it) removes them too (independent review, 2026-12-11).
  #forgetPasskeys(userId) {
    this.#db.prepare('DELETE FROM passkeys WHERE user_id = ?').run(userId);
    this.#db.prepare('DELETE FROM passkey_challenges WHERE user_id = ?').run(userId);
  }

  // Did this browser's sign-in start within the last 15 minutes? For an account with no password to confirm.
  #signedInRecently(userId, sessionToken, message) {
    const row = isToken(sessionToken) ? this.#db.prepare('SELECT remember, expires_at FROM user_sessions WHERE token_hash = ? AND user_id = ?').get(digest(sessionToken), userId) : null;
    const startedAt = row ? row.expires_at - (row.remember ? rememberSeconds * 1000 : browserSessionMs) : 0;
    if (Date.now() - startedAt > 15 * 60_000) throw fail(403, 'SIGN_IN_AGAIN', message);
  }

  // Adding a passkey is a new way into the account, so a stolen session alone must not be enough: an account with a
  // password confirms it; one without (Google or Apple only) must have signed in within the last 15 minutes.
  async confirmForPasskey(userId, password, sessionToken) {
    const user = this.#user(userId);
    if (user.password_hash) {
      if (!(await verifyPassword(typeof password === 'string' ? password : '', user.password_hash))) throw fail(403, 'WRONG_PASSWORD', 'Your password is not right.');
      return;
    }
    this.#signedInRecently(userId, sessionToken, 'For your safety, sign out and sign in again with Google or Apple, then add Face ID.');
  }

  passkeysFor(userId) {
    return this.#db.prepare('SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at').all(userId)
      .map((row) => ({ id: row.id, name: row.name, createdAt: row.created_at, lastUsedAt: row.last_used_at }));
  }

  // The stored credential for a sign-in, and whose it is. Null for an unknown id or an account that no longer exists.
  passkeyCredential(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,1400}$/.test(id)) return null;
    const row = this.#db.prepare('SELECT passkeys.* FROM passkeys JOIN users ON users.id = passkeys.user_id WHERE passkeys.id = ?').get(id);
    if (!row) return null;
    let transports = [];
    try { transports = JSON.parse(row.transports); } catch { transports = []; }
    return { userId: row.user_id, credential: { id: row.id, publicKey: new Uint8Array(Buffer.from(row.public_key, 'base64url')), counter: row.counter, transports } };
  }

  addPasskey(userId, { id, publicKey, counter, transports, name }) {
    this.#user(userId);
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,1400}$/.test(id)) throw fail(422, 'PASSKEY_INVALID', 'That passkey could not be saved.');
    return this.#tx(() => {
      const count = this.#db.prepare('SELECT COUNT(*) AS count FROM passkeys WHERE user_id = ?').get(userId).count;
      if (count >= passkeyLimit) throw fail(409, 'PASSKEY_LIMIT', `An account can have ${passkeyLimit} passkeys. Remove one first.`);
      try {
        this.#db.prepare('INSERT INTO passkeys (id, user_id, public_key, counter, transports, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(id, userId, Buffer.from(publicKey).toString('base64url'), counter, JSON.stringify(Array.isArray(transports) ? transports.filter((entry) => typeof entry === 'string').slice(0, 8) : []),
            cleanName(name, 'Passkey'), Date.now());
      } catch (error) {
        if (/UNIQUE|PRIMARY KEY/.test(error.message)) throw fail(409, 'PASSKEY_EXISTS', 'That passkey is already on an account.');
        throw error;
      }
      return this.passkeysFor(userId);
    });
  }

  // After a verified sign-in: the counter moves only from the value that was checked, so two sign-ins racing with the
  // same counter cannot both pass.
  usePasskey(id, checkedCounter, newCounter) {
    const result = this.#db.prepare('UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ? AND counter = ?').run(newCounter, Date.now(), id, checkedCounter);
    return result.changes === 1;
  }

  // Removing a passkey also ends every sign-in it opened (a lost phone), except the one doing the removing (keepSession).
  removePasskey(userId, id, keepSession = null) {
    this.#user(userId);
    const passkeyId = typeof id === 'string' ? id : '';
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.#db.prepare('DELETE FROM passkeys WHERE user_id = ? AND id = ?').run(userId, passkeyId);
      if (!result.changes) throw fail(404, 'PASSKEY_NOT_FOUND', 'That passkey is not on your account.');
      this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND passkey_id = ? AND token_hash != ?')
        .run(userId, passkeyId, isToken(keepSession) ? digest(keepSession) : '');
      this.#db.exec('COMMIT');
    } catch (error) { this.#db.exec('ROLLBACK'); throw error; }
    return this.passkeysFor(userId);
  }

  // ---- Account settings (guests and staff; the owner's sign-in lives in the server environment) ------------------------

  #settings(user) {
    let saved = {};
    try { saved = JSON.parse(user.settings ?? '{}'); } catch { saved = {}; }
    return { defaultTipBps: saved.defaultTipBps ?? 2000, payMethod: saved.payMethod ?? null, homeVenue: saved.homeVenue ?? null, tonight: saved.tonight ?? null };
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
    if (changes.tonight !== undefined) next.tonight = cleanTonight(changes.tonight);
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
    checkPassword(next);
    if (user.password_hash) {
      if (!(await verifyPassword(typeof current === 'string' ? current : '', user.password_hash))) throw fail(403, 'WRONG_PASSWORD', 'Your current password is not right.');
    } else if (!user.email || !user.email_verified) {
      throw fail(422, 'NO_EMAIL', 'This account has no confirmed email to sign in with. Keep using Google or Apple.');
    } else {
      // A first password is a new way in: a stolen, older session alone must not be enough (independent review).
      this.#signedInRecently(userId, keepToken, 'For your safety, sign out and sign in again with Google or Apple, then add a password.');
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
      // The Apple grant becomes a revocation owed to Apple, sent right after (and retried); the account goes now either way.
      const grant = this.#db.prepare('SELECT client_id, sealed FROM apple_grants WHERE user_id = ?').get(userId);
      if (grant) {
        const now = Date.now();
        this.#db.prepare('INSERT INTO apple_revocations (id, client_id, sealed, attempts, next_at, created_at) VALUES (?, ?, ?, 0, ?, ?)')
          .run(randomUUID(), grant.client_id, grant.sealed, now, now);
        this.#db.prepare('DELETE FROM apple_grants WHERE user_id = ?').run(userId);
      }
      this.#db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
      this.#db.prepare('DELETE FROM email_tokens WHERE user_id = ?').run(userId);
      this.#forgetPasskeys(userId);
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
        // Opening the link again is harmless while the person is still on the staff; once removed, the link stays used.
        const still = this.#db.prepare('SELECT 1 FROM staff WHERE venue_id = ? AND user_id = ? AND role = ?').get(invite.venue_id, userId, invite.role);
        if (invite.used_by === userId && still) return { venueId: invite.venue_id, role: invite.role };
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
    const user = this.#db.prepare('SELECT id, name, email_verified FROM users WHERE email = ?').get(address);
    if (!user) throw fail(404, 'ACCOUNT_NOT_FOUND', 'No Rounds account uses that email. Ask them to create one first, or send an invite link.');
    // Anyone can sign up with any address, so only an account that proved it owns the address may be given staff access by it.
    if (!user.email_verified) throw fail(409, 'EMAIL_NOT_VERIFIED', 'That account has not confirmed its email yet. Ask them to open the link Rounds emailed them (Account, Resend link), or send an invite link instead.');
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
    if (typeof id !== 'string') throw fail(404, 'INVITE_NOT_FOUND', 'That invite is no longer pending.');
    const result = this.#db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND venue_id = ? AND used_at IS NULL AND revoked_at IS NULL').run(Date.now(), id, venueId);
    if (!result.changes) throw fail(404, 'INVITE_NOT_FOUND', 'That invite is no longer pending.');
  }

  // Removal takes effect on the person's next request: every staff request re-checks membership.
  removeStaff(venueId, userId) {
    if (typeof userId !== 'string') throw fail(404, 'STAFF_NOT_FOUND', 'That person is not on this venue’s staff.');
    const result = this.#db.prepare('DELETE FROM staff WHERE venue_id = ? AND user_id = ?').run(venueId, userId);
    if (!result.changes) throw fail(404, 'STAFF_NOT_FOUND', 'That person is not on this venue’s staff.');
  }
}
