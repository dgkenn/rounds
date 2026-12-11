import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { moveRenamedVenues } from '../venues.mjs';

// Each bar connects its own Square account (Square OAuth, code flow). Guests' payments are then made on the bar's account and
// location, and Rounds' service fee is split off by Square as an application fee to the account that owns the Rounds app.
// Design and rules: docs/superpowers/specs/2026-12-10-square-connect-fee-split-design.md.
//
// Tokens are stored encrypted (AES-256-GCM, key ROUNDS_TOKEN_KEY). The venue and field name are bound as associated data, so a
// stored token decrypts only for the venue it was issued to. Tokens are never returned by status() or written to logs.

const hosts = { sandbox: 'https://connect.squareupsandbox.com', production: 'https://connect.squareup.com' };
const version = '2026-11-18';
export const squareScopes = ['PAYMENTS_WRITE', 'PAYMENTS_READ', 'PAYMENTS_WRITE_ADDITIONAL_RECIPIENTS', 'CUSTOMERS_WRITE', 'CUSTOMERS_READ',
  'MERCHANT_PROFILE_READ'];
const stateLifetime = 10 * 60_000;
// Square advises renewing every 7 days or less; an access token lasts 30 days.
export const refreshEvery = 7 * 86400_000;

export class SquareConnectError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export function tokenKey(value) {
  if (typeof value !== 'string' || !value) return null;
  const key = /^[0-9a-f]{64}$/i.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('ROUNDS_TOKEN_KEY must be 32 bytes, as 64 hex characters or base64.');
  return key;
}

const hash = (value) => createHash('sha256').update(value).digest('hex');

const withLocation = (list, locationId) => (locationId && !list.includes(locationId) ? [...list, locationId] : list);

export class SquareConnections {
  #db;
  #host;
  #applicationId;
  #secret;
  #key;
  #redirectUrl;
  #fetch;
  #now;
  #domain;

  constructor({ environment = 'sandbox', applicationId, applicationSecret, tokenKey: key, redirectUrl, domain = null, dbPath,
    fetchImpl = fetch, now = () => Date.now() }) {
    if (!Object.hasOwn(hosts, environment)) throw new Error('Square environment must be sandbox or production.');
    if (!applicationId || !applicationSecret) throw new Error('Connecting bars to Square needs the application ID and secret.');
    if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Connecting bars to Square needs ROUNDS_TOKEN_KEY.');
    if (!/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(redirectUrl ?? '')) throw new Error('Square needs an HTTPS return address.');
    this.environment = environment;
    this.#host = hosts[environment];
    this.#applicationId = applicationId;
    this.#secret = applicationSecret;
    this.#key = key;
    this.#redirectUrl = redirectUrl;
    this.#domain = domain;
    this.#fetch = fetchImpl;
    this.#now = now;
    this.#db = new DatabaseSync(dbPath);
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS square_connections (
        venue_id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL, business_name TEXT, location_id TEXT, locations TEXT NOT NULL,
        access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, expires_at INTEGER, state TEXT NOT NULL CHECK (state IN ('connected','revoked')),
        apple_pay TEXT, connected_at INTEGER NOT NULL, refreshed_at INTEGER NOT NULL, last_error TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS square_oauth_states (
        state_hash TEXT PRIMARY KEY, venue_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER);`);
    // Added after the first version: the browser that started connecting (review finding 6) and every location a venue has
    // taken payments at, so its earlier payments, refunds and webhooks still match after a location change (findings 3, 4).
    const has = (table, column) => this.#db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = ?`).get(column);
    if (!has('square_oauth_states', 'browser_hash')) this.#db.exec('ALTER TABLE square_oauth_states ADD COLUMN browser_hash TEXT');
    if (!has('square_connections', 'past_locations')) this.#db.exec(`ALTER TABLE square_connections ADD COLUMN past_locations TEXT NOT NULL DEFAULT '[]'`);
    // A bar renamed in src/venues.mjs keeps its Square connection (src/venues.mjs).
    moveRenamedVenues(this.#db, ['square_connections', 'square_oauth_states']);
  }

  close() { this.#db.close(); }

  #seal(venueId, field, value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    cipher.setAAD(Buffer.from(`${venueId}\u0000${field}`));
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
  }

  #open(venueId, field, sealed) {
    if (!sealed?.startsWith('v1:')) throw new Error('Unreadable stored Square token.');
    const raw = Buffer.from(sealed.slice(3), 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${venueId}\u0000${field}`));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }

  async #call(path, { method = 'GET', body, token, client = false } = {}) {
    let response;
    try {
      response = await this.#fetch(`${this.#host}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(12_000),
        headers: { 'Square-Version': version, 'Content-Type': 'application/json', Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(client ? { Authorization: `Client ${this.#secret}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { return { ok: false, status: 0, body: null }; }
    let json = null;
    try { json = await response.json(); } catch { /* unreadable answer */ }
    return { ok: response.ok, status: response.status, body: json };
  }

  // Square's authorization page for this venue. The state is random, single use, short-lived and tied to the manager and to this
  // browser: browserKey goes into a short-lived cookie only the callback path receives, and the callback must bring it back.
  start({ venueId, userId }) {
    if (!venueId || !userId) throw new SquareConnectError(403, 'forbidden', 'Manager access is required.');
    const now = this.#now();
    this.#db.prepare('DELETE FROM square_oauth_states WHERE created_at < ?').run(now - 86400_000);
    const state = randomBytes(32).toString('base64url');
    const browserKey = randomBytes(32).toString('base64url');
    this.#db.prepare('INSERT INTO square_oauth_states(state_hash, venue_id, user_id, created_at, browser_hash) VALUES (?, ?, ?, ?, ?)')
      .run(hash(state), venueId, userId, now, hash(browserKey));
    const query = new URLSearchParams({ client_id: this.#applicationId, scope: squareScopes.join(' '), state });
    if (this.environment === 'production') query.set('session', 'false');
    return { url: `${this.#host}/oauth2/authorize?${query}`, browserKey };
  }

  startUrl(input) { return this.start(input).url; }

  // The state is spent before anything else, so a replayed callback can never connect an account. It must come back to the
  // browser that started it (browserKey), so a link sent to someone else connects nothing. userId, when known (the browser
  // still sends the manager's account cookie), must be the manager who started it.
  async complete({ state, code, browserKey = null, userId = null, outstanding = () => false }) {
    if (typeof state !== 'string' || state.length > 200 || typeof code !== 'string' || !code || code.length > 500) {
      throw new SquareConnectError(400, 'invalid_callback', 'Square sent an incomplete answer.');
    }
    const now = this.#now();
    const row = this.#db.prepare('SELECT * FROM square_oauth_states WHERE state_hash = ?').get(hash(state));
    if (!row || row.used_at !== null || now - row.created_at > stateLifetime) {
      throw new SquareConnectError(400, 'invalid_state', 'This Square link has expired. Start again from Rounds.');
    }
    this.#db.prepare('UPDATE square_oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL').run(now, row.state_hash);
    if (!row.browser_hash || typeof browserKey !== 'string' || hash(browserKey) !== row.browser_hash) {
      throw new SquareConnectError(403, 'wrong_browser', 'Finish connecting Square in the browser where you started. Start again from Rounds.');
    }
    if (userId && userId !== row.user_id) throw new SquareConnectError(403, 'wrong_manager', 'Sign in as the manager who started connecting Square.');
    const token = await this.#call('/oauth2/token', { method: 'POST', body: { client_id: this.#applicationId, client_secret: this.#secret,
      code, grant_type: 'authorization_code', redirect_uri: this.#redirectUrl } });
    const access = token.body?.access_token;
    const refresh = token.body?.refresh_token;
    const merchantId = token.body?.merchant_id;
    if (!token.ok || !access || !refresh || !merchantId) throw new SquareConnectError(502, 'square_token_failed', 'Square did not finish connecting. Try again.');
    const { businessName, locations } = await this.#profile(access);
    const existing = this.#row(row.venue_id);
    // A different Square account takes over only when nothing is in flight on the old one.
    // Also after the bar revoked Rounds in Square: the money in flight is the old account's (review finding 2).
    if (existing && existing.merchant_id !== merchantId && outstanding(row.venue_id)) {
      throw new SquareConnectError(409, 'money_in_flight', 'Finish open tabs and pending payments before switching Square accounts.');
    }
    const keep = existing?.merchant_id === merchantId && locations.some((location) => location.id === existing.location_id) ? existing.location_id : null;
    const picked = keep ?? (locations.length === 1 ? locations[0].id : null);
    // One Square location takes one bar's payments: a location another bar uses is never picked for this one.
    const locationId = picked && !this.#locationTaken(picked, row.venue_id) ? picked : null;
    const expiresAt = Date.parse(token.body.expires_at ?? '') || null;
    const past = existing?.merchant_id === merchantId ? JSON.parse(existing.past_locations ?? '[]') : [];
    this.#db.prepare(`INSERT INTO square_connections(venue_id, merchant_id, business_name, location_id, locations, access_token, refresh_token,
      expires_at, state, apple_pay, connected_at, refreshed_at, last_error, updated_at, past_locations) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'connected', NULL, ?, ?, NULL, ?, ?)
      ON CONFLICT(venue_id) DO UPDATE SET merchant_id = excluded.merchant_id, business_name = excluded.business_name, location_id = excluded.location_id,
      locations = excluded.locations, access_token = excluded.access_token, refresh_token = excluded.refresh_token, expires_at = excluded.expires_at,
      state = 'connected', apple_pay = NULL, connected_at = excluded.connected_at, refreshed_at = excluded.refreshed_at, last_error = NULL,
      updated_at = excluded.updated_at, past_locations = excluded.past_locations`).run(row.venue_id, merchantId, businessName, locationId,
      JSON.stringify(locations), this.#seal(row.venue_id, 'access', access), this.#seal(row.venue_id, 'refresh', refresh), expiresAt, now, now, now,
      JSON.stringify(withLocation(past, locationId)));
    await this.#registerApplePay(row.venue_id);
    return { venueId: row.venue_id, ...this.status(row.venue_id) };
  }

  async #profile(access) {
    const merchant = await this.#call('/v2/merchants/me', { token: access });
    const list = await this.#call('/v2/locations', { token: access });
    if (!merchant.ok || !list.ok) throw new SquareConnectError(502, 'square_profile_failed', 'Square did not share the bar’s locations. Try again.');
    const locations = (list.body?.locations ?? []).filter((location) => location.status === 'ACTIVE' && location.currency === 'USD'
      && (location.capabilities ?? []).includes('CREDIT_CARD_PROCESSING')).map((location) => ({ id: location.id, name: String(location.name ?? location.id).slice(0, 80) }));
    if (!locations.length) throw new SquareConnectError(422, 'no_card_location', 'This Square account has no active US location that can take cards.');
    return { businessName: String(merchant.body?.merchant?.business_name ?? '').slice(0, 80) || null, locations };
  }

  // Apple Pay on the web works for the bar once Square has registered Rounds' domain for it. Best effort: the status is shown.
  async #registerApplePay(venueId) {
    if (!this.#domain) return;
    const account = this.account(venueId, { anyLocation: true });
    const reply = await this.#call('/v2/apple-pay/domains', { method: 'POST', token: account.accessToken, body: { domain_name: this.#domain } });
    const state = reply.ok && reply.body?.status === 'VERIFIED' ? 'verified' : reply.ok ? String(reply.body?.status ?? 'pending').toLowerCase() : 'failed';
    this.#db.prepare('UPDATE square_connections SET apple_pay = ? WHERE venue_id = ?').run(state, venueId);
  }

  #row(venueId) { return this.#db.prepare('SELECT * FROM square_connections WHERE venue_id = ?').get(venueId) ?? null; }

  // What Rounds uses to take a payment for this venue: only a connected bar with a chosen location.
  account(venueId, { anyLocation = false } = {}) {
    const row = this.#row(venueId);
    if (!row || row.state !== 'connected' || (!row.location_id && !anyLocation)) return null;
    return { accessToken: this.#open(venueId, 'access', row.access_token), locationId: row.location_id, merchantId: row.merchant_id,
      knownLocations: withLocation(JSON.parse(row.past_locations ?? '[]'), row.location_id) };
  }

  ready(venueId) {
    const row = this.#row(venueId);
    return Boolean(row && row.state === 'connected' && row.location_id);
  }

  // Safe to show the bar's managers: no tokens.
  status(venueId) {
    const row = this.#row(venueId);
    if (!row) return { connected: false, state: 'not_connected' };
    const locations = JSON.parse(row.locations);
    return { connected: row.state === 'connected', state: row.state, businessName: row.business_name, locationId: row.location_id,
      locationName: locations.find((location) => location.id === row.location_id)?.name ?? null, locations,
      applePay: row.apple_pay, connectedAt: row.connected_at, refreshedAt: row.refreshed_at, problem: row.last_error };
  }

  #locationTaken(locationId, venueId) {
    return Boolean(this.#db.prepare('SELECT 1 FROM square_connections WHERE location_id = ? AND venue_id != ?').get(locationId, venueId));
  }

  chooseLocation(venueId, locationId, { outstanding = () => false } = {}) {
    const row = this.#row(venueId);
    if (!row || row.state !== 'connected') throw new SquareConnectError(409, 'not_connected', 'Connect Square first.');
    if (!JSON.parse(row.locations).some((location) => location.id === locationId)) throw new SquareConnectError(422, 'invalid_location', 'Choose one of the bar’s Square locations.');
    if (row.location_id === locationId) return this.status(venueId);
    if (this.#locationTaken(locationId, venueId)) {
      throw new SquareConnectError(409, 'location_in_use', 'Another bar on Rounds takes payments at this Square location. Choose a different location.');
    }
    if (row.location_id && outstanding(venueId)) throw new SquareConnectError(409, 'money_in_flight', 'Finish open tabs and pending payments before changing location.');
    this.#db.prepare('UPDATE square_connections SET location_id = ?, past_locations = ?, updated_at = ? WHERE venue_id = ?')
      .run(locationId, JSON.stringify(withLocation(JSON.parse(row.past_locations ?? '[]'), locationId)), this.#now(), venueId);
    return this.status(venueId);
  }

  // Square's authorization covers the whole Square account, so it is revoked at Square only when no other venue uses that account.
  async disconnect(venueId, { outstanding = () => false } = {}) {
    const row = this.#row(venueId);
    if (!row) return this.status(venueId);
    // Also when revoked in Square: the money in flight needs this account back to finish (review finding 2).
    if (outstanding(venueId)) throw new SquareConnectError(409, 'money_in_flight', 'Finish open tabs and pending payments before disconnecting Square.');
    const shared = this.#db.prepare(`SELECT 1 FROM square_connections WHERE merchant_id = ? AND venue_id != ? AND state = 'connected'`).get(row.merchant_id, venueId);
    const revokeAtSquare = row.state === 'connected' || String(row.last_error ?? '').startsWith('revoke_failed');
    // Stop taking payments on this account first, then look again: a checkout that started before this is now visible, and
    // none can start while Square is revoking.
    this.#db.prepare(`UPDATE square_connections SET state = 'revoked', last_error = 'disconnecting', updated_at = ? WHERE venue_id = ?`).run(this.#now(), venueId);
    if (outstanding(venueId)) {
      this.#db.prepare('UPDATE square_connections SET state = ?, last_error = ?, updated_at = ? WHERE venue_id = ?').run(row.state, row.last_error, this.#now(), venueId);
      throw new SquareConnectError(409, 'money_in_flight', 'Finish open tabs and pending payments before disconnecting Square.');
    }
    if (!shared && revokeAtSquare) {
      const reply = await this.#call('/oauth2/revoke', { method: 'POST', client: true, body: { client_id: this.#applicationId,
        access_token: this.#open(venueId, 'access', row.access_token) } });
      // Square didn't confirm: stop using the account here, keep the record so the operator sees it and a retry revokes again.
      if (!reply.ok || reply.body?.success !== true) {
        const code = reply.body?.errors?.[0]?.code ?? reply.body?.type ?? (reply.status ? `http_${reply.status}` : 'unreachable');
        this.#db.prepare(`UPDATE square_connections SET state = 'revoked', last_error = ?, updated_at = ? WHERE venue_id = ?`)
          .run(`revoke_failed:${String(code).slice(0, 60)}`, this.#now(), venueId);
        throw new SquareConnectError(502, 'revoke_failed', 'Rounds stopped using this Square account, but Square didn’t confirm the disconnect. Try again, or remove Rounds under Apps in your Square dashboard.');
      }
    }
    this.#db.prepare('DELETE FROM square_connections WHERE venue_id = ?').run(venueId);
    return this.status(venueId);
  }

  // The bar removed Rounds in Square (oauth.authorization.revoked): stop using the account at once.
  revokedByMerchant(merchantId) {
    if (typeof merchantId !== 'string' || !merchantId) return 0;
    return this.#db.prepare(`UPDATE square_connections SET state = 'revoked', last_error = 'revoked_in_square', updated_at = ? WHERE merchant_id = ?
      AND state = 'connected'`).run(this.#now(), merchantId).changes;
  }

  venueForLocation(locationId) {
    return this.#db.prepare(`SELECT venue_id FROM square_connections WHERE location_id = ?
      OR EXISTS (SELECT 1 FROM json_each(past_locations) WHERE value = ?)`).get(locationId, locationId)?.venue_id ?? null;
  }

  knowsMerchant(merchantId) {
    return Boolean(this.#db.prepare('SELECT 1 FROM square_connections WHERE merchant_id = ?').get(merchantId));
  }

  // Renew tokens older than 7 days. A failed renewal keeps the current token (it lasts 30 days) and records the problem.
  async refreshDue() {
    const now = this.#now();
    let refreshed = 0;
    for (const row of this.#db.prepare(`SELECT * FROM square_connections WHERE state = 'connected' AND refreshed_at <= ?`).all(now - refreshEvery)) {
      const reply = await this.#call('/oauth2/token', { method: 'POST', body: { client_id: this.#applicationId, client_secret: this.#secret,
        grant_type: 'refresh_token', redirect_uri: this.#redirectUrl, refresh_token: this.#open(row.venue_id, 'refresh', row.refresh_token) } });
      const access = reply.body?.access_token;
      if (reply.ok && access && reply.body?.merchant_id === row.merchant_id) {
        // Fenced: a reconnect, disconnect or revocation while Square answered wins, and this token is dropped (review finding 5).
        const changed = this.#db.prepare(`UPDATE square_connections SET access_token = ?, refresh_token = ?, expires_at = ?, refreshed_at = ?, last_error = NULL,
          updated_at = ? WHERE venue_id = ? AND merchant_id = ? AND updated_at = ? AND state = 'connected'`).run(this.#seal(row.venue_id, 'access', access),
          reply.body.refresh_token ? this.#seal(row.venue_id, 'refresh', reply.body.refresh_token) : row.refresh_token,
          Date.parse(reply.body.expires_at ?? '') || row.expires_at, now, now, row.venue_id, row.merchant_id, row.updated_at).changes;
        refreshed += changed;
      } else {
        const code = reply.body?.errors?.[0]?.code ?? reply.body?.type ?? (reply.status ? `http_${reply.status}` : 'unreachable');
        this.#db.prepare('UPDATE square_connections SET last_error = ? WHERE venue_id = ? AND merchant_id = ? AND updated_at = ?')
          .run(`refresh_failed:${String(code).slice(0, 60)}`, row.venue_id, row.merchant_id, row.updated_at);
      }
    }
    return refreshed;
  }

  // For monitoring: connections whose token is older than 8 days (renewal is failing) or that were revoked.
  problems() {
    const now = this.#now();
    return this.#db.prepare('SELECT venue_id, state, refreshed_at, last_error FROM square_connections').all()
      .filter((row) => row.state !== 'connected' || now - row.refreshed_at > 8 * 86400_000)
      .map((row) => ({ venueId: row.venue_id, state: row.state, daysSinceRefresh: Math.floor((now - row.refreshed_at) / 86400_000), problem: row.last_error }));
  }
}
