import { connect } from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';
import { deviceGone, isDeviceToken, worthRetry } from './notice-rules.mjs';

export { deviceGone, isDeviceToken, worthRetry };

// Apple Push Notification service for the iPhone app: token authentication (an ES256 JWT signed with a .p8 key that has
// Apple Push Notifications enabled) over HTTP/2. No dependency. Nothing is sent unless APNS_KEY_ID, APNS_PRIVATE_KEY and
// APPLE_TEAM_ID are set; the key is never logged.

export const apnsProduction = 'https://api.push.apple.com';

const pem = (value) => value.includes('-----BEGIN') ? value.replace(/\\n/g, '\n').trim()
  : `-----BEGIN PRIVATE KEY-----\n${value.replace(/\s+/g, '').match(/.{1,64}/g)?.join('\n') ?? ''}\n-----END PRIVATE KEY-----`;

// The APNs settings from the environment, or null. Problems are reported by name only, never with the key's value.
export function apnsSettings(env = process.env) {
  const keyId = env.APNS_KEY_ID?.trim();
  const teamId = env.APPLE_TEAM_ID?.trim();
  const raw = env.APNS_PRIVATE_KEY;
  if (!keyId && !raw) return null;
  const problems = [];
  if (!/^[A-Z0-9]{10}$/.test(keyId ?? '')) problems.push('APNS_KEY_ID should be the 10-character Key ID');
  if (!/^[A-Z0-9]{10}$/.test(teamId ?? '')) problems.push('APPLE_TEAM_ID should be the 10-character Team ID');
  let privateKey = null;
  try {
    privateKey = createPrivateKey(pem(raw ?? ''));
    if (privateKey.asymmetricKeyType !== 'ec') throw new Error('not EC');
  } catch { problems.push('APNS_PRIVATE_KEY is not a .p8 key (paste the whole file)'); }
  if (problems.length) return { problems };
  return { keyId, teamId, privateKey, topic: env.APPLE_BUNDLE_ID?.trim() || 'com.roundsdrinks.app' };
}

export function apnsJwt({ keyId, teamId, privateKey }, now = Date.now()) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: Math.floor(now / 1000) })}`;
  return `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

// One HTTP/2 connection, reopened when it closes. Apple refuses a provider token older than an hour and one refreshed more
// often than every 20 minutes, so it is renewed every 50.
export class ApnsClient {
  #settings;
  #origin;
  #session = null;
  #jwt = null;
  #jwtAt = 0;
  #now;

  constructor(settings, { origin = apnsProduction, now = Date.now } = {}) {
    if (!settings?.privateKey) throw new Error('APNs needs a key');
    this.#settings = settings;
    this.#origin = origin;
    this.#now = now;
  }

  get topic() { return this.#settings.topic; }

  #token() {
    const now = this.#now();
    if (!this.#jwt || now - this.#jwtAt > 50 * 60_000) {
      this.#jwt = apnsJwt(this.#settings, now);
      this.#jwtAt = now;
    }
    return this.#jwt;
  }

  #connection() {
    if (this.#session && !this.#session.closed && !this.#session.destroyed) return this.#session;
    const session = connect(this.#origin);
    session.on('error', () => {});
    session.on('goaway', () => session.close());
    session.setTimeout(5 * 60_000, () => session.close());
    session.unref();
    this.#session = session;
    return session;
  }

  // Resolves { status, reason }: 200 delivered; 410 or 400 BadDeviceToken/Unregistered mean the device is gone; status 0 means
  // Apple could not be reached (worth another try).
  send(token, payload, { expiresInSeconds = 900, collapseId } = {}) {
    if (!isDeviceToken(token)) return Promise.resolve({ status: 400, reason: 'BadDeviceToken' });
    return new Promise((resolve) => {
      let settled = false;
      const done = (result) => { if (!settled) { settled = true; resolve(result); } };
      let request;
      try {
        request = this.#connection().request({
          ':method': 'POST', ':path': `/3/device/${token.toLowerCase()}`,
          authorization: `bearer ${this.#token()}`, 'apns-topic': this.#settings.topic, 'apns-push-type': 'alert', 'apns-priority': '10',
          'apns-expiration': String(Math.floor(this.#now() / 1000) + expiresInSeconds),
          ...(collapseId && { 'apns-collapse-id': String(collapseId).slice(0, 64) }),
          'content-type': 'application/json',
        });
      } catch { return done({ status: 0, reason: 'unreachable' }); }
      let status = 0;
      let body = '';
      request.setTimeout(10_000, () => { request.close(); done({ status: 0, reason: 'timeout' }); });
      request.on('response', (headers) => { status = Number(headers[':status']) || 0; });
      request.setEncoding('utf8');
      request.on('data', (chunk) => { if (body.length < 2048) body += chunk; });
      request.on('end', () => {
        let reason = '';
        try { reason = body ? String(JSON.parse(body).reason ?? '') : ''; } catch { /* Apple's body is JSON; anything else is ignored. */ }
        done({ status, reason });
      });
      request.on('error', () => done({ status: 0, reason: 'unreachable' }));
      request.end(JSON.stringify(payload));
    });
  }

  close() { this.#session?.close(); this.#session = null; }
}
