import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, randomBytes, sign } from 'node:crypto';

// "Sign in with Google" and "Sign in with Apple" (OpenID Connect, authorization code flow).
// The ID token comes straight from the provider's token endpoint over TLS in exchange for this server's client secret,
// so per OpenID Connect Core 3.1.3.7 its signature need not be checked again; issuer, audience, expiry and nonce are.
// Each provider is on only when all its settings are present.

const b64url = (value) => Buffer.from(value).toString('base64url');
const fail = (message) => Object.assign(new Error(message), { status: 400, code: 'SIGN_IN_FAILED' });

export function oauthSettings(env = process.env) {
  const google = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : null;
  // APPLE_PRIVATE_KEY: the .p8 file's contents. Render keeps newlines in values; "\n" escapes are accepted too.
  let apple = env.APPLE_SERVICES_ID && env.APPLE_TEAM_ID && env.APPLE_KEY_ID && env.APPLE_PRIVATE_KEY
    ? { servicesId: env.APPLE_SERVICES_ID.trim(), teamId: env.APPLE_TEAM_ID.trim(), keyId: env.APPLE_KEY_ID.trim(), privateKey: pemKey(env.APPLE_PRIVATE_KEY),
      // The iPhone app's bundle ID: its native Sign in with Apple codes are issued to it, not to the website's Services ID.
      bundleId: env.APPLE_BUNDLE_ID?.trim() || 'com.roundsdrinks.app' }
    : null;
  // A wrong Apple setting turns Apple sign-in off with a warning (no values logged); it must not stop guests ordering.
  const problems = apple ? appleProblems(apple) : [];
  if (problems.length) { console.warn(`Apple sign-in is off: ${problems.join('; ')}.`); apple = null; }
  return { google, apple, problems };
}

// The .p8 file's contents, however they were pasted: with or without its BEGIN/END lines, with real or "\n" newlines, or
// with the newlines turned into spaces. Returns a PEM string; createPrivateKey decides whether it is a key.
export function pemKey(value) {
  const body = String(value).replace(/\\n/g, '\n').replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/[\s"']/g, '');
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)?.join('\n') ?? ''}\n-----END PRIVATE KEY-----\n`;
}

export function appleProblems({ servicesId, teamId, keyId, privateKey }) {
  const problems = [];
  if (!(/^[A-Za-z0-9][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(servicesId ?? '') && servicesId.length <= 200)) problems.push('APPLE_SERVICES_ID should be the Services ID, like com.example.web');
  if (!/^[A-Z0-9]{10}$/.test(teamId)) problems.push('APPLE_TEAM_ID should be the 10-character Team ID');
  if (!/^[A-Z0-9]{10}$/.test(keyId)) problems.push('APPLE_KEY_ID should be the 10-character Key ID from the .p8 file name');
  try { if (createPrivateKey(privateKey).asymmetricKeyType !== 'ec') problems.push('APPLE_PRIVATE_KEY is not an Apple (EC) key'); }
  catch { problems.push('APPLE_PRIVATE_KEY is not a readable .p8 key: paste the whole file, BEGIN and END lines included'); }
  return problems;
}

export function decodeIdToken(idToken) {
  const parts = typeof idToken === 'string' ? idToken.split('.') : [];
  if (parts.length !== 3) throw fail('The sign-in could not be confirmed.');
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { throw fail('The sign-in could not be confirmed.'); }
}

function checkClaims(claims, { issuers, audience, nonce, now = Date.now() }) {
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!issuers.includes(claims.iss) || !audiences.includes(audience) || (Array.isArray(claims.aud) && claims.azp && claims.azp !== audience)
    || !Number.isFinite(claims.exp) || claims.exp * 1000 < now - 60_000 || claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub) {
    throw fail('The sign-in could not be confirmed. Try again.');
  }
  return claims;
}

async function tokenRequest(fetchImpl, url, form) {
  let response;
  try {
    response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(10_000) });
  } catch { throw Object.assign(new Error('The sign-in service did not answer. Try again.'), { status: 502, code: 'SIGN_IN_UNAVAILABLE' }); }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.id_token !== 'string') throw fail('The sign-in was not accepted. Try again.');
  return body;
}
// Apple's refresh token, kept only so deleting the account can revoke it (App Review 5.1.1(v)). Never logged.
const refreshOf = (body) => (typeof body.refresh_token === 'string' && body.refresh_token && body.refresh_token.length <= 2048 ? body.refresh_token : null);

// Seals Apple refresh tokens at rest with AES-256-GCM. The key is derived from the Sign in with Apple private key, which lives
// only in the server's settings, so a copy of the database (a backup, a replica) holds no usable token.
export function tokenSealer(privateKey) {
  const key = createHmac('sha256', String(privateKey)).update('rounds apple refresh tokens v1').digest();
  return {
    seal(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const sealed = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return `v1.${iv.toString('base64url')}.${sealed.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}`;
    },
    // null when the value was sealed with another key (the Apple key was replaced) or is damaged.
    open(value) {
      const [version, iv, sealed, tag] = String(value).split('.');
      if (version !== 'v1' || !iv || !tag) return null;
      const nonce = Buffer.from(iv, 'base64url');
      const check = Buffer.from(tag, 'base64url');
      // Only the full 16-byte tag and 12-byte IV this sealer writes: a short tag would weaken the check.
      if (nonce.length !== 12 || check.length !== 16) return null;
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
        decipher.setAuthTag(check);
        return Buffer.concat([decipher.update(Buffer.from(sealed, 'base64url')), decipher.final()]).toString('utf8');
      } catch { return null; }
    },
  };
}

const challenge = (verifier) => createHash('sha256').update(verifier).digest('base64url');

export function googleProvider({ clientId, clientSecret }, { fetchImpl = fetch } = {}) {
  return {
    name: 'google',
    authorizeUrl({ redirectUri, state, nonce, verifier }) {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile',
        state, nonce, code_challenge: challenge(verifier), code_challenge_method: 'S256', prompt: 'select_account' }).toString();
      return url.href;
    },
    async finish({ code, redirectUri, verifier, nonce }) {
      if (typeof code !== 'string' || !code || code.length > 2048) throw fail('The sign-in could not be confirmed.');
      const { id_token: idToken } = await tokenRequest(fetchImpl, 'https://oauth2.googleapis.com/token',
        { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier });
      const claims = checkClaims(decodeIdToken(idToken), { issuers: ['https://accounts.google.com', 'accounts.google.com'], audience: clientId, nonce });
      return { provider: 'google', sub: claims.sub, email: claims.email, emailVerified: claims.email_verified === true, name: claims.name };
    },
  };
}

// Apple's client secret is a short-lived ES256 JWT signed with the team's Sign in with Apple key. Its subject is the client:
// the website's Services ID, or the iPhone app's bundle ID for codes the app's native sign-in sheet returns.
export function appleClientSecret({ servicesId, teamId, keyId, privateKey }, now = Date.now(), clientId = servicesId) {
  const iat = Math.floor(now / 1000);
  const head = b64url(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const body = b64url(JSON.stringify({ iss: teamId, iat, exp: iat + 300, aud: 'https://appleid.apple.com', sub: clientId }));
  const signature = sign('sha256', Buffer.from(`${head}.${body}`), { key: createPrivateKey(privateKey), dsaEncoding: 'ieee-p1363' });
  return `${head}.${body}.${signature.toString('base64url')}`;
}

export function appleProvider(settings, { fetchImpl = fetch } = {}) {
  createPrivateKey(settings.privateKey); // A malformed key fails at start, not at a guest's first sign-in.
  return {
    name: 'apple',
    authorizeUrl({ redirectUri, state, nonce }) {
      const url = new URL('https://appleid.apple.com/auth/authorize');
      // form_post: Apple sends the result back as a POST, which is the only way it returns the guest's name.
      url.search = new URLSearchParams({ client_id: settings.servicesId, redirect_uri: redirectUri, response_type: 'code', scope: 'name email',
        response_mode: 'form_post', state, nonce }).toString();
      return url.href;
    },
    async finish({ code, redirectUri, nonce, user }) {
      if (typeof code !== 'string' || !code || code.length > 2048) throw fail('The sign-in could not be confirmed.');
      const answer = await tokenRequest(fetchImpl, 'https://appleid.apple.com/auth/token',
        { code, client_id: settings.servicesId, client_secret: appleClientSecret(settings), redirect_uri: redirectUri, grant_type: 'authorization_code' });
      const idToken = answer.id_token;
      const claims = checkClaims(decodeIdToken(idToken), { issuers: ['https://appleid.apple.com'], audience: settings.servicesId, nonce });
      // Apple sends the name only on the first sign-in, in the form, not the token.
      let name = '';
      try { const parsed = JSON.parse(typeof user === 'string' && user.length < 2048 ? user : '{}'); name = [parsed?.name?.firstName, parsed?.name?.lastName].filter((part) => typeof part === 'string').join(' '); } catch { /* No name sent. */ }
      return { provider: 'apple', sub: claims.sub, email: claims.email, emailVerified: claims.email_verified === true || claims.email_verified === 'true', name,
        refreshToken: refreshOf(answer), clientId: settings.servicesId };
    },
    // The iPhone app's native sheet (ASAuthorizationAppleIDProvider) returns a code issued to the app's bundle ID. Native
    // codes need no redirect URI. The same Apple account has the same sub in both, so it reaches the same Rounds user.
    async finishNative({ code, nonce, firstName, lastName }) {
      if (!settings.bundleId) throw fail('Sign in with Apple is not set up for the app.');
      if (typeof code !== 'string' || !code || code.length > 2048) throw fail('The sign-in could not be confirmed.');
      const answer = await tokenRequest(fetchImpl, 'https://appleid.apple.com/auth/token',
        { code, client_id: settings.bundleId, client_secret: appleClientSecret(settings, Date.now(), settings.bundleId), grant_type: 'authorization_code' });
      const idToken = answer.id_token;
      const claims = checkClaims(decodeIdToken(idToken), { issuers: ['https://appleid.apple.com'], audience: settings.bundleId, nonce });
      const name = [firstName, lastName].filter((part) => typeof part === 'string' && part.trim() && part.length <= 100).map((part) => part.trim()).join(' ');
      return { provider: 'apple', sub: claims.sub, email: claims.email, emailVerified: claims.email_verified === true || claims.email_verified === 'true', name,
        refreshToken: refreshOf(answer), clientId: settings.bundleId };
    },
    // Revokes a refresh token for the client (Services ID or bundle ID) it was issued to. true once Apple accepts it.
    // https://developer.apple.com/documentation/sign_in_with_apple/revoke_tokens
    async revoke({ token, clientId }) {
      if (clientId !== settings.servicesId && clientId !== settings.bundleId) return false;
      try {
        const response = await fetchImpl('https://appleid.apple.com/auth/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: clientId, client_secret: appleClientSecret(settings, Date.now(), clientId), token, token_type_hint: 'refresh_token' }).toString(),
          signal: AbortSignal.timeout(10_000) });
        return response.ok;
      } catch { return false; }
    },
  };
}
