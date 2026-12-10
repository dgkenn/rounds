import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

// Web Push (RFC 8030), message encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292) on node:crypto, no dependency.
// Endpoints are accepted only on the browsers' own push services, so a guest's subscription cannot make Rounds call an
// arbitrary host.

const pushHosts = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/,
  /^push\.services\.mozilla\.com$/, /^web\.push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export function isPushEndpoint(value) {
  if (typeof value !== 'string' || value.length > 1024) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && pushHosts.some((host) => host.test(url.hostname));
  } catch { return false; }
}

const fromBase64url = (value) => Buffer.from(value, 'base64url');

// A browser subscription's keys: an uncompressed P-256 point and a 16-byte auth secret, base64url.
export function isPushKeys(keys) {
  if (!keys || typeof keys !== 'object' || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return false;
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(keys.p256dh) || !/^[A-Za-z0-9_-]{20,24}$/.test(keys.auth)) return false;
  const point = fromBase64url(keys.p256dh);
  return point.length === 65 && point[0] === 4 && fromBase64url(keys.auth).length === 16;
}

export function createVapidKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: ecdh.getPrivateKey().toString('base64url') };
}

const hkdf = (salt, ikm, info, length) => Buffer.from(hkdfSync('sha256', ikm, salt, info, length));

// One aes128gcm record: salt(16) | record size(4) | key id length(1) | sender public key(65) | ciphertext + tag.
export function encryptPayload(payload, { p256dh, auth }, { salt = randomBytes(16), sender = null } = {}) {
  const ecdh = sender ?? createECDH('prime256v1');
  if (!sender) ecdh.generateKeys();
  const receiver = fromBase64url(p256dh);
  const senderPublic = ecdh.getPublicKey();
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, senderPublic]);
  const ikm = hkdf(fromBase64url(auth), ecdh.computeSecret(receiver), keyInfo, 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = senderPublic.length;
  return Buffer.concat([header, senderPublic, body]);
}

export function vapidHeader(endpoint, { publicKey, privateKey }, subject, now = Date.now()) {
  const point = fromBase64url(publicKey);
  const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: privateKey,
    x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33, 65).toString('base64url') } });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `vapid t=${unsigned}.${signature}, k=${publicKey}`;
}

// Returns the push service's HTTP status, or 0 if it could not be reached. 404 and 410 mean the subscription is gone.
export async function sendWebPush(subscription, payload, { keys, subject, fetchImpl = fetch, ttlSeconds = 3600 }) {
  if (!isPushEndpoint(subscription.endpoint)) return 0;
  try {
    const response = await fetchImpl(subscription.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: vapidHeader(subscription.endpoint, keys, subject), TTL: String(ttlSeconds), Urgency: 'high',
        'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream' },
      body: encryptPayload(JSON.stringify(payload), subscription),
    });
    return response.status;
  } catch { return 0; }
}
