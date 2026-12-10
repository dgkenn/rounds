import { createHmac, timingSafeEqual } from 'node:crypto';

// Square signs each webhook: base64(HMAC-SHA256(signature key, notification URL + raw body)) in x-square-hmacsha256-signature.
// The URL is the exact subscription URL registered in Square (https://<public host>/api/webhooks/square).
export function verifySquareSignature({ body, signature, key, url }) {
  if (typeof signature !== 'string' || !signature || !key || !url || !Buffer.isBuffer(body)) return false;
  const expected = createHmac('sha256', key).update(url).update(body).digest();
  let given;
  try { given = Buffer.from(signature, 'base64'); } catch { return false; }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function rawBody(req, limit = 65536) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Request is too large.'), { status: 413, code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
