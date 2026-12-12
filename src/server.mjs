import { createServer } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import QRCode from 'qrcode';
import { demoPatron } from './demo-patron.mjs';
import { rawBody, verifySquareSignature } from './square-webhooks.mjs';
import { RoundsService, guestConfig, venues } from './domain.mjs';
import { currentVenueId, defaultVenueId, moveRenamedVenues, renamedVenues } from './venues.mjs';
import { createAlerts } from './alerts.mjs';
import { SessionStore } from './sessions.mjs';
import { Throttle, readCookie } from './accounts.mjs';
import { Identity, normalEmail, ownerId, rememberSeconds } from './identity.mjs';
import { checkRegistration, checkSignIn, deviceName, registrationOptions, responseShape, signInOptions } from './passkeys.mjs';
import { createMailer, resetEmail, verificationEmail } from './email.mjs';
import { barDirectory } from './bars.mjs';
import { SquarePayments, squareSettings } from './payments/square-provider.mjs';
import { SquareConnections, SquareConnectError } from './payments/square-connect.mjs';
import { appleProvider, googleProvider, oauthSettings, tokenSealer } from './oauth.mjs';
import { ApnsClient, apnsSettings } from './apns.mjs';
import { businessDate } from './bridge/business-date.mjs';
import { ClientReportError, cleanReport, clientErrorTag, createReportLimiter, logEntries, serverError } from './client-errors.mjs';
import { DiagnosticsStore } from './diagnostics-store.mjs';
import { capabilityMatrix } from './bridge/capabilities.mjs';
import { ToastClient } from './bridge/toast/client.mjs';
import { createToastAdapter } from './bridge/toast/adapter.mjs';
import { entryMistakes, SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from './bridge/toast/simulator.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/storage.js', ['storage.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/sw.js', ['sw.js', 'text/javascript; charset=utf-8']],
  // QR decoder for browsers without BarcodeDetector (Safari on iPhone and iPad). Copied by npm run vendor:jsqr.
  ['/vendor/jsQR.js', ['vendor/jsQR.js', 'text/javascript; charset=utf-8']],
  // The ZXing decoder (zxing-wasm) that reads hard QRs where there is no BarcodeDetector. Copied by npm run vendor:zxing.
  // The version is in the name, so a browser may keep them for a week (1 MB the bar tablet needn't fetch every load).
  ['/vendor/zxing-reader-3.1.8.js', ['vendor/zxing-reader-3.1.8.js', 'text/javascript; charset=utf-8', 'public, max-age=604800, immutable']],
  ['/vendor/zxing_reader-3.1.8.wasm', ['vendor/zxing_reader-3.1.8.wasm', 'application/wasm', 'public, max-age=604800, immutable']],
  ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  // The privacy policy and support pages the App Store listing links to.
  ['/privacy', ['privacy.html', 'text/html; charset=utf-8']],
  ['/support', ['support.html', 'text/html; charset=utf-8']],
  ['/legal.css', ['legal.css', 'text/css; charset=utf-8']],
  ['/fonts/big-shoulders-display-latin-800-normal.woff2', ['fonts/big-shoulders-display-latin-800-normal.woff2', 'font/woff2']],
  ['/fonts/instrument-sans-latin-400-normal.woff2', ['fonts/instrument-sans-latin-400-normal.woff2', 'font/woff2']],
  ['/fonts/instrument-sans-latin-600-normal.woff2', ['fonts/instrument-sans-latin-600-normal.woff2', 'font/woff2']],
  ['/fonts/pacifico-latin-400-normal.woff2', ['fonts/pacifico-latin-400-normal.woff2', 'font/woff2']],
]);
// The iPhone app's launch sign, baked into one picture (scripts/make-boot-sign.mjs, npm run boot:sign): its layout, checked
// on every launch, and the picture, whose name carries its hash, so the app keeps it for good and fetches a new one by name.
try {
  const { image } = JSON.parse(readFileSync(resolve(root, 'public', 'boot', 'sign.json'), 'utf8'));
  files.set('/boot/sign.json', ['boot/sign.json', 'application/json', 'no-cache']);
  if (/^\/boot\/sign-[0-9a-f]{10}\.webp$/.test(image)) files.set(image, [image.slice(1), 'image/webp', 'public, max-age=31536000, immutable']);
} catch { /* Not baked: the app skips its launch sign. */ }
// Text files go out compressed (Brotli, else gzip) when the browser accepts it: app.js is about 400 KB raw and a fifth of
// that compressed, which matters on bar Wi-Fi and cellular. Compressed once per file version and kept in memory.
const compressible = /^(text\/|application\/(manifest\+json|json)|image\/svg\+xml)/;
export function acceptedEncoding(header) {
  const offered = new Map(String(header ?? '').split(',').map((part) => {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((param) => /^\s*q=([\d.]+)\s*$/.exec(param)?.[1]).find(Boolean);
    return [name.trim(), q === undefined ? 1 : Number(q)];
  }));
  const allowed = (name) => (offered.get(name) ?? offered.get('*') ?? 0) > 0;
  return allowed('br') ? 'br' : allowed('gzip') ? 'gzip' : null;
}
function packFile(content, type) {
  if (!compressible.test(type) || content.length < 1024) return { raw: content };
  return { raw: content, br: brotliCompressSync(content, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: content.length } }),
    gzip: gzipSync(content, { level: 9 }) };
}
// URL action → service method. Only these names reach the order service.
const tabActions = Object.freeze({ drinks: 'pourTabLine', remove: 'removeTabLine', tip: 'requestTabClose', raise: 'raiseTabHold', close: 'closeTab', ask: 'askGuestToClose', card: 'forgetTabCard',
  order: 'orderTabLine', pour: 'pourTabRequest' });
const orderActions = Object.freeze({ claim: 'claim', prepare: 'prepare', serve: 'serve', transfer: 'transfer', cancel: 'cancel',
  refund: 'refund', confirm: 'confirm', issue: 'reportIssue', resume: 'resumeService', unserve: 'unserve',
  remake: 'remakeRound', dispute: 'openDispute' });
// URL action → close-out service method.
const closeoutActions = Object.freeze({ entered: 'markCloseoutEntered', verify: 'verifyCloseoutNow', waive: 'waiveCloseout' });
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
// The ops status token: an exact "Bearer <token>" match, compared in constant time (both sides hashed to equal length).
const bearerMatches = (header, token) => typeof header === 'string' && header.startsWith('Bearer ') &&
  timingSafeEqual(createHash('sha256').update(header.slice(7)).digest(), createHash('sha256').update(token).digest());

// Live Toast reads are opt-in: all three credentials AND ROUNDS_TOAST_LIVE_READ=1. Otherwise the labelled simulator is used.
// The iPhone app's notifications, from APNS_KEY_ID, APNS_PRIVATE_KEY and APPLE_TEAM_ID. Wrong settings turn them off with a
// message naming the setting (never its value) instead of stopping the server.
function apnsClient(env = process.env) {
  const settings = apnsSettings(env);
  if (!settings) return null;
  if (settings.problems) { console.error(`App notifications are off: ${settings.problems.join('; ')}.`); return null; }
  return new ApnsClient(settings);
}

// Replicated storage counts only when deploy/start.sh restored the databases and started the server under Litestream: it
// sets ROUNDS_REPLICATING=1 for that process alone. A bucket name by itself (say, the start command overridden to run node
// directly) is not replication (game-the-system round).
export function replicatedStorage(env = process.env) {
  return Boolean(env.LITESTREAM_BUCKET) && env.ROUNDS_REPLICATING === '1';
}

// A Toast connection reads one restaurant, so it belongs to one bar: ROUNDS_TOAST_VENUE names it, and no other bar may import
// that menu or read its checks. Required with live Toast; optional with the simulator (unset: every bar shares the simulator).
export function toastSettings(env = process.env) {
  const live = env.ROUNDS_TOAST_LIVE_READ === '1' && Boolean(env.TOAST_CLIENT_ID && env.TOAST_CLIENT_SECRET && env.TOAST_RESTAURANT_GUID);
  const venue = env.ROUNDS_TOAST_VENUE ? currentVenueId(env.ROUNDS_TOAST_VENUE) : null;
  return live
    ? { mode: 'live_read', venue, credentials: { clientId: env.TOAST_CLIENT_ID, clientSecret: env.TOAST_CLIENT_SECRET, restaurantGuid: env.TOAST_RESTAURANT_GUID,
      ...(env.TOAST_API_HOST ? { host: env.TOAST_API_HOST } : {}) } }
    : { mode: 'simulated', venue, credentials: SIMULATED_TOAST_CREDENTIALS };
}

// Why these Toast settings can't start, or null.
export function toastProblem({ mode, venue }) {
  if (venue && !Object.hasOwn(venues, venue)) return `ROUNDS_TOAST_VENUE names no bar (${venue}).`;
  if (mode === 'live_read' && !venue) return 'Live Toast reads need ROUNDS_TOAST_VENUE: the one bar whose Toast restaurant this is.';
  return null;
}

export function openToast(dataDir, env = process.env, { readOnly = false } = {}) {
  const settings = toastSettings(env);
  const simulator = settings.mode === 'simulated' ? new ToastSimulator(resolve(dataDir, 'toast-sim.sqlite'), { readOnly }) : null;
  const client = new ToastClient({ ...settings.credentials, ...(simulator && { fetchImpl: (url, init) => simulator.fetch(url, init) }) });
  return { mode: settings.mode, venue: settings.venue, simulator, adapter: createToastAdapter(client) };
}

async function bodyOf(req) {
  // application/json, optionally with charset=utf-8; any other charset or parameter would be misread as UTF-8.
  const [type, ...params] = (req.headers['content-type'] ?? '').split(';').map((part) => part.trim().toLowerCase());
  if (type !== 'application/json' || params.some((param) => !/^charset\s*=\s*"?utf-8"?$/.test(param))) throw fail(415, 'JSON_REQUIRED', 'Send a JSON request in UTF-8.');
  if (Number(req.headers['content-length']) > 32768) throw fail(413, 'BODY_TOO_LARGE', 'Request is too large.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32768) throw fail(413, 'BODY_TOO_LARGE', 'Request is too large.');
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail(400, 'INVALID_JSON', 'Request contains invalid JSON.'); }
  if (!body || Array.isArray(body) || typeof body !== 'object') throw fail(400, 'INVALID_BODY', 'Request must be an object.');
  return body;
}

// Apple returns its sign-in result as an HTML form POST (application/x-www-form-urlencoded).
async function formOf(req) {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded') throw fail(415, 'FORM_REQUIRED', 'Send a form.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw fail(413, 'BODY_TOO_LARGE', 'Request is too large.');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

// If-None-Match: a list of tags, weak or strong ("W/" is ignored for a GET), or "*".
function etagMatches(header, tag) {
  if (typeof header !== 'string') return false;
  return header.split(',').some((entry) => { const value = entry.trim().replace(/^W\//, ''); return value === '*' || value === tag; });
}

// owner: { username, passwordHash } turns on sign-in for the whole app. publicHost: the one public host name
// (behind the host's HTTPS proxy) the app answers to; it is refused unless the owner sign-in is on.
// With the owner sign-in on, guests and staff have accounts too (identity.mjs): guests sign up with email, Google or Apple,
// and staff join through the owner's invite links. oauth: { google, apple } settings (oauth.mjs), plus fetchImpl for tests.
// mailer: from createMailer (email.mjs). Left out, a local server keeps a simulated outbox and a hosted one has no email.
export async function createApplication({ dataDir = resolve(root, 'data'), host = '127.0.0.1', mode = 'simulation', workerInterval = 2000, rateLimit = 600, black = null,
  owner = null, publicHost = null, bigTip = null, oauth = { google: null, apple: null }, square = null, demo = false, durableStorage = false, mailer = null,
  applePayDomainAssociation = null, clientAddress = null, supportEmail = null,
  // The iPhone app: apns = an APNs client (src/apns.mjs) for its notifications; appLinks = { teamId, bundleId } for the
  // apple-app-site-association file that lets the bar's QR codes and pickup links open the app.
  apns = null, appLinks = null,
  // Monitoring (src/alerts.mjs): opsToken turns on GET /api/ops/status; alertWebhookUrl gets alerts as Slack/Discord JSON.
  // extraChecks add checks to both; clock is for tests.
  opsToken = null, alertWebhookUrl = null, alertFetch = fetch, alertLog = undefined, extraChecks = [], clock = Date.now,
  // Where app error reports go (src/client-errors.mjs): one "CLIENT ERROR {json}" line each. Render keeps stdout as its logs.
  clientErrorLog = (line) => console.log(line),
  // The server's own unexpected failures: one "SERVER ERROR {json}" line each, with the request id the app is given.
  serverErrorLog = (line) => console.error(line),
  // Bounds for data/diagnostics.sqlite (tests make them small); commit is the deployed git commit, shown by /api/health.
  diagnosticsLimits = {}, commit = null } = {}) {
  if (opsToken !== null && (typeof opsToken !== 'string' || opsToken.length < 32)) throw new Error('ROUNDS_OPS_TOKEN must be at least 32 characters.');
  if (mode !== 'simulation' || process.env.NODE_ENV === 'production') throw new Error('Production is disabled. This build supports local simulation only.');
  // Live payments (user approval 2026-12-10, docs/superpowers/plans/2026-12-10-production-readiness.md) start only with every
  // safety net in place: the owner sign-in on a public https host, replicated storage, and signed Square webhooks.
  const live = square?.environment === 'production';
  if (live && (!publicHost || !owner)) throw new Error('Live payments need the public host and the owner sign-in.');
  if (live && !durableStorage) throw new Error('Live payments need replicated storage: LITESTREAM_BUCKET and its settings, started by deploy/start.sh.');
  if (live && !square.webhookSignatureKey) throw new Error('Live payments need SQUARE_WEBHOOK_SIGNATURE_KEY.');
  if (live && !square.platform) throw new Error('Live payments go to each bar’s own connected Square account (SQUARE_APPLICATION_SECRET).');
  if (owner && (typeof owner.username !== 'string' || !/^[A-Za-z0-9._-]{3,64}$/.test(owner.username) || !/^scrypt\$/.test(owner.passwordHash ?? ''))) {
    throw new Error('The owner sign-in needs a username and a password hash from npm run owner:hash.');
  }
  if (publicHost && !owner) throw new Error('A public address needs the owner sign-in (ROUNDS_OWNER_USERNAME and ROUNDS_OWNER_PASSWORD_HASH).');
  if (publicHost && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(publicHost)) throw new Error('The public host must be a plain host name.');
  if (!publicHost && !['127.0.0.1', '::1', 'localhost'].includes(host)) throw new Error('Demo identities require a loopback listener.');
  // Which forwarded value is the client on the public host (security finding 16). hops: how many proxies append to
  // X-Forwarded-For; the client is that many entries from the end (1 = only the host's proxy). header: one header a trusted
  // edge sets to the client address, read instead (ROUNDS_CLIENT_IP_HEADER, or ROUNDS_PROXY_HOPS for hops).
  const clientHeader = typeof clientAddress?.header === 'string' ? clientAddress.header.toLowerCase() : null;
  const proxyHops = clientAddress?.hops ?? 1;
  if (clientAddress?.header !== undefined && clientAddress.header !== null && (!/^[a-z0-9-]{1,64}$/.test(clientHeader ?? '') || clientAddress.hops !== undefined
    || ['cookie', 'host', 'authorization', 'x-forwarded-for', 'x-rounds-session', 'origin'].includes(clientHeader))) {
    throw new Error('The client address header must be one plain header name a trusted proxy sets (and no proxy hop count with it).');
  }
  if (!Number.isInteger(proxyHops) || proxyHops < 1 || proxyHops > 5) throw new Error('The client address rule needs 1 to 5 proxy hops.');
  mailer ??= createMailer({}, { publicHost });
  // The simulated outbox is for a local computer only; a hosted server must use a real provider or say it has none.
  if (publicHost && mailer.simulated) throw new Error('A public address cannot use the simulated email outbox.');
  await mkdir(dataDir, { recursive: true });
  const toastIssue = toastProblem(toastSettings());
  if (toastIssue) throw new Error(toastIssue);
  const toast = openToast(dataDir);
  const sessions = new SessionStore(resolve(dataDir, 'sessions.sqlite'));
  const diagnostics = new DiagnosticsStore(resolve(dataDir, 'diagnostics.sqlite'), { clock, ...diagnosticsLimits });
  const startedAt = new Date(clock()).toISOString();
  const identity = owner ? new Identity(sessions.db, { owner, venues }) : null;
  // Staff, invites and saved home bars kept under a renamed bar's old id move to the new one (src/venues.mjs).
  if (identity) identity.moveRenamedVenues(renamedVenues, (db) => moveRenamedVenues(db, ['staff', 'invites']));
  // Each bar's own Square account (square-connect.mjs), when the Square app's secret is set. Square sends the manager back to the
  // public host after they approve; tests pass square.redirectUrl.
  const squareReturn = square?.redirectUrl ?? (publicHost ? `https://${publicHost}/api/square/oauth/callback` : null);
  if (square?.platform && !squareReturn) throw new Error('Connecting bars to Square needs the public host.');
  const connections = square?.platform ? new SquareConnections({ environment: square.environment, applicationId: square.applicationId,
    applicationSecret: square.applicationSecret, tokenKey: square.tokenKey, redirectUrl: squareReturn, domain: publicHost,
    dbPath: resolve(dataDir, 'square-journal.sqlite'), ...(square.fetchImpl && { fetchImpl: square.fetchImpl }) }) : null;
  const service = new RoundsService({ dbPath: resolve(dataDir, 'rounds.sqlite'), providerPath: resolve(dataDir, 'provider.sqlite'), toast: toast.adapter, toastVenue: toast.venue, black, bigTip,
    ...(identity && { staff: identity }),
    // Bar-close notices go out only from the hosted app, signed for its public address.
    ...(publicHost && { push: { fetchImpl: fetch, subject: `https://${publicHost}` } }),
    // The iPhone app's notifications; never for the demo world (it is built separately below, without them).
    ...(apns && { apns }),
    // Square sandbox (test cards only) when its three settings are present; otherwise the labelled simulator.
    ...(square && { payments: () => new SquarePayments({ environment: square.environment,
      ...(connections ? { connections } : { accessToken: square.accessToken, locationId: square.locationId }),
      journalPath: resolve(dataDir, 'square-journal.sqlite'), ...(square.fetchImpl && { fetchImpl: square.fetchImpl }) }) }) });
  // Demo mode (demo: true, ROUNDS_DEMO=on): anyone can try every view without an account. It is a separate world:
  // its own databases under data/demo (wiped at each start), simulated payments and Toast, the local Bartender A/B
  // and Manager, and its own sessions. A demo session is never looked up in the real session store, and a real one
  // never reaches the demo service, so the demo cannot see or change accounts, staff, real orders or Square.
  let demoWorld = null;
  if (demo && identity) {
    const demoDir = resolve(dataDir, 'demo');
    await rm(demoDir, { recursive: true, force: true });
    await mkdir(demoDir, { recursive: true });
    const demoToast = openToast(demoDir, {});
    demoWorld = { toast: demoToast, sessions: new SessionStore(resolve(demoDir, 'sessions.sqlite')),
      // Big-tip recognition is part of the demo (as in the stand-alone demo pages); the real world has it only when asked for.
      service: new RoundsService({ dbPath: resolve(demoDir, 'rounds.sqlite'), providerPath: resolve(demoDir, 'provider.sqlite'), toast: demoToast.adapter, black,
        bigTip: bigTip ?? { minTipBps: 2500 } }) };
  }
  // With connected bars each venue pays at its own Square location (not secret: Square's page needs it in the browser).
  const barLocations = () => Object.fromEntries(Object.keys(venues).map((id) => [id, connections.status(id)]).filter(([, status]) => status.connected && status.locationId)
    .map(([id, status]) => [id, status.locationId]));
  const paymentOptions = square
    ? { provider: service.payments.kind, live, label: service.payments.label, applicationId: square.applicationId, locationId: square.locationId ?? null,
      platform: Boolean(connections),
      sdk: live ? 'https://web.squarecdn.com/v1/square.js' : 'https://sandbox.web.squarecdn.com/v1/square.js', methods: ['card', 'apple_pay', 'google_pay'] }
    : { provider: 'simulator', label: service.payments.label, methods: ['simulated'] };
  // Square's secure card field and wallets load from Square, Google Pay and Cardinal (3-D Secure); allowed only when Square is on,
  // and only the hosts of the environment in use (sandbox hosts are never allowed on a live server, nor live hosts on a sandbox one).
  const squareHost = live ? 'squareup.com' : 'squareupsandbox.com';
  const squareCsp = square ? {
    script: ` https://${live ? 'web' : 'sandbox.web'}.squarecdn.com https://*.squarecdn.com https://js.${squareHost} https://pay.google.com https://*.cardinalcommerce.com`,
    connect: ` https://pci-connect.${squareHost} https://*.squarecdn.com https://*.${squareHost} https://pay.google.com https://*.cardinalcommerce.com https://o160250.ingest.sentry.io`,
    frame: ` https://*.squarecdn.com https://*.${squareHost} https://pay.google.com https://*.cardinalcommerce.com`,
    // Square's card field loads its own font from this CloudFront host.
    style: ' https://*.squarecdn.com', font: ' https://*.squarecdn.com https://d1g145x70srn7h.cloudfront.net', img: ' https:',
  } : { script: '', connect: '', frame: '', style: '', font: '', img: '' };
  const packedFiles = new Map();
  const bootedAt = Date.now();
  const securityContact = supportEmail ? normalEmail(supportEmail) : null;
  const providers = identity ? Object.fromEntries([
    oauth.google && ['google', googleProvider(oauth.google, oauth.fetchImpl ? { fetchImpl: oauth.fetchImpl } : {})],
    oauth.apple && ['apple', appleProvider(oauth.apple, oauth.fetchImpl ? { fetchImpl: oauth.fetchImpl } : {})],
  ].filter(Boolean)) : {};
  // Sign in with Apple grants (App Review 5.1.1(v)): Apple's refresh token is sealed before it is stored and revoked when the
  // account is deleted, retried until Apple accepts it. Never logged.
  const appleSealer = providers.apple ? tokenSealer(oauth.apple.privateKey) : null;
  const signInClaims = (claims) => ({ ...claims, appleGrant: appleSealer && claims.refreshToken ? { clientId: claims.clientId, sealed: appleSealer.seal(claims.refreshToken) } : null });
  let revoking = null;
  let revokeAgain = false;
  let closing = false;
  const revokeAppleGrants = ({ now = Date.now() } = {}) => {
    if (!identity || !providers.apple) return Promise.resolve(0);
    // A deletion while a pass is running gets its own pass right after, not the next 10-minute sweep (review minor 1).
    if (revoking) { revokeAgain = true; return revoking; }
    revoking = (async () => {
      let revoked = 0;
      do {
        revokeAgain = false;
        for (const due of identity.dueAppleRevocations(now)) {
          if (closing) break;
          const token = appleSealer.open(due.sealed);
          // Sealed with another key (the Apple key was replaced): it can never be sent. Said once, without the token.
          if (!token) console.error('Apple token revocation dropped: sealed with a different Apple key', { id: due.id });
          const done = token ? await providers.apple.revoke({ token, clientId: due.clientId }) : true;
          if (token && done) revoked += 1;
          identity.settleAppleRevocation(due.id, done, now);
        }
      } while (revokeAgain && !closing);
      return revoked;
    })().catch((error) => { console.error('Apple token revocation skipped', { error: error?.message }); return 0; }).finally(() => { revoking = null; });
    return revoking;
  };
  // Wrong passwords, each locking for 15 minutes: twenty from one address (a bar shares its Wi-Fi address), ten against one
  // account from one address, a hundred against one account from everywhere.
  const addressFailures = new Throttle(20);
  // A stranger's guesses lock only the stranger's address out of that account, not its owner (security finding 5).
  const accountFailures = new Throttle(10);
  const accountWide = new Throttle(100);
  const accountLocked = (account, address) => accountFailures.locked(`${account}\n${address}`) || accountWide.locked(account);
  const accountFailed = (account, address) => { accountFailures.fail(`${account}\n${address}`); accountWide.fail(account); };
  // New accounts: 30 an hour from one address, so nobody can fill the database or burn the CPU on password hashing.
  const signUps = new Throttle(30, 3600_000);
  // Emails sent on request (reset links, resent confirmations): 20 an hour from one address, 5 an hour to one email.
  // Counted whether or not an account uses the email, so the limit itself says nothing about who has an account.
  const mailFromAddress = new Throttle(20, 3600_000);
  const mailToEmail = new Throttle(5, 3600_000);
  const forgotMessage = 'If a Rounds account uses that email, we sent it a link to choose a new password. The link works for 30 minutes.';
  // Hosted: the __Host- prefix lets only this exact https host set the sign-in cookie (security finding 13). Plain-http local
  // servers cannot use the prefix and keep rounds_account. Browsers signed in before the rename still send rounds_account:
  // it is read when the new cookie is missing, moved over, and cleared with every account cookie the hosted app sets.
  const accountName = publicHost ? '__Host-rounds_account' : 'rounds_account';
  // Ties a Square connection to the browser that started it (review finding 6). Lax, so it comes back on Square's redirect, and
  // only to the callback path, for ten minutes.
  const squareName = publicHost ? '__Secure-rounds_square' : 'rounds_square';
  const squareCookie = (value) => `${squareName}=${value}; Path=/api/square/oauth/callback; HttpOnly; SameSite=Lax${publicHost ? '; Secure' : ''}; Max-Age=${value ? 600 : 0}`;
  const clearLegacyCookie = 'rounds_account=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0';
  const accountCookie = (value, remember, seconds = rememberSeconds) => [
    `${accountName}=${value}; Path=/; HttpOnly; SameSite=Strict${publicHost ? '; Secure' : ''}${remember === null ? '; Max-Age=0' : remember ? `; Max-Age=${seconds}` : ''}`,
    ...(publicHost ? [clearLegacyCookie] : [])];
  // Ties a Google or Apple round trip to this browser. Apple answers with a cross-site POST, so it must be SameSite=None.
  // Ties a Face ID sign-in to the browser that asked for its challenge (docs/superpowers/specs/2026-12-11-passkeys-design.md).
  const passkeyCookie = (value) => `rounds_passkey=${value}; Path=/api/passkeys/; HttpOnly; SameSite=Strict; Max-Age=${value ? 300 : 0}${publicHost ? '; Secure' : ''}`;
  const binderCookie = (value) => `rounds_signin=${value}; Path=/auth/; HttpOnly; Max-Age=${value ? 600 : 0}; ${publicHost ? 'SameSite=None; Secure' : 'SameSite=Lax'}`;
  if (appLinks && (!/^[A-Z0-9]{10}$/.test(appLinks.teamId ?? '') || !/^[A-Za-z0-9.-]{3,155}$/.test(appLinks.bundleId ?? ''))) throw new Error('App links need a 10-character Team ID and a bundle ID.');
  const appId = appLinks && `${appLinks.teamId}.${appLinks.bundleId}`;
  const appLinksFile = appLinks ? JSON.stringify({
    applinks: { details: [{ appIDs: [appId], components: [
      ...['/auth/*', '/api/*', '/.well-known/*', '/privacy', '/support', '/demo*'].map((path) => ({ '/': path, exclude: true })),
      { '/': '/*' }] }] },
    webcredentials: { apps: [appId] },
  }) : null;
  const supportContact = supportEmail
    ? `Email <a href="mailto:${encodeURIComponent(supportEmail).replace('%40', '@')}">${supportEmail.replace(/[&<>"']/g, '')}</a>.`
    : 'Ask the staff at your bar, who can reach the Rounds team.';
  const venueOrDefault = (value) => {
    if (value === undefined || value === null || value === '') return defaultVenueId;
    // An old link or QR code that names a renamed bar opens the bar under its new id.
    const id = currentVenueId(value);
    if (typeof id !== 'string' || !Object.hasOwn(venues, id)) throw fail(404, 'VENUE_NOT_FOUND', 'That bar is not on Rounds.');
    return id;
  };
  // Layer 2 of docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md: the page names the bar it shows (X-Rounds-Venue);
  // a session for a different bar is refused before anything is read or written. Pages from before the header still work.
  const checkShownBar = (req, sessionVenue) => {
    const shown = req.headers['x-rounds-venue'];
    if (shown === undefined) return;
    if (currentVenueId(String(shown)) !== sessionVenue) {
      throw fail(409, 'WRONG_BAR', 'This page and your session are for different bars. Reload to continue at the bar you picked.');
    }
  };
  const limits = new Map();
  const reportLimiter = createReportLimiter();
  let busy = false;
  let activeTick = Promise.resolve();
  let lastSweep = Date.now();
  // The worker's last completed pass, for the stalled-worker check. A pass that throws does not count.
  const worker = { startedAt: clock(), lastTickAt: null };
  // Alerts watch the real service only; the demo world is simulated and wiped at every start.
  // A bar whose Square connection was revoked or stopped renewing can't take card payments: tell the operator.
  const squareCheck = Object.assign(() => {
    const problems = connections?.problems() ?? [];
    if (!problems.length) return [{ key: 'square_connection', name: 'square_connection', state: 'ok', count: 0, text: 'Square connections are fine.' }];
    return problems.map((row) => ({ key: `square_connection:${row.venueId}`, name: 'square_connection', venueId: row.venueId, state: 'fail', count: 1,
      text: row.state === 'revoked' ? 'The bar disconnected Rounds in Square. Card payments are off until a manager connects Square again.'
        : `Square sign-in for this bar hasn't renewed for ${row.daysSinceRefresh} days. It stops working at 30; a manager should reconnect Square.` }));
  }, { checkName: 'square_connection' });
  const alerts = createAlerts({ service, webhookUrl: alertWebhookUrl, fetchImpl: alertFetch, clock, worker: () => worker,
    extraChecks: connections ? [squareCheck, ...extraChecks] : extraChecks,
    isManager: (venueId, id) => (identity ? identity.canAct(id, 'manager', venueId) : true), ...(alertLog && { log: alertLog }) });
  const runAlerts = () => alerts.run().catch((error) => console.error('Alert loop failed', { error: error?.message }));
  const tick = () => {
    if (busy) return activeTick;
    busy = true;
    if (Date.now() - lastSweep > 10 * 60_000) {
      lastSweep = Date.now();
      try { identity?.sweep(); sessions.sweep(); demoWorld?.sessions?.sweep?.(); } catch (error) { console.error('Session sweep skipped', { error: error?.message }); }
      revokeAppleGrants();
    }
    activeTick = Promise.resolve().then(() => Promise.all([service.tick(), demoWorld?.service.tick()])).then(() => { worker.lastTickAt = clock(); })
      .catch(() => console.error('Recovery worker failed; persisted work remains queued.')).finally(() => { busy = false; }).then(runAlerts);
    return activeTick;
  };
  const timer = workerInterval > 0 ? setInterval(tick, workerInterval) : null;
  // Square tokens are renewed every 7 days; checked hourly (and soon after start).
  const renewSquare = () => connections?.refreshDue().catch((error) => console.error('Square token renewal skipped', { error: error?.message }));
  const squareTimer = connections && workerInterval > 0 ? setInterval(renewSquare, 3600_000) : null;
  squareTimer?.unref?.();
  if (connections && workerInterval > 0) setTimeout(renewSquare, 30_000).unref?.();
  timer?.unref();
  // A watchdog runs the alert loop on its own, so a worker stuck mid-pass is still reported.
  const watchdog = workerInterval > 0 ? setInterval(runAlerts, 60_000) : null;
  watchdog?.unref();
  const server = createServer(async (req, res) => {
    // For the SERVER ERROR line if this request fails unexpectedly: which world it was in, and where.
    const failure = { world: publicHost ? 'real' : 'local', path: '' };
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    // The camera is for the bartender's QR scanner; no other device or sensor (security finding 13). Payment, wake lock, share
    // and clipboard keep the browser default (this site only) because checkout and the pickup screen use them.
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), usb=(), serial=(), hid=(), midi=(), display-capture=(), accelerometer=(), gyroscope=(), magnetometer=()');
    // The hosted app is https only: browsers that have been once never fall back to plain http (security finding 13).
    if (publicHost && req.headers.host === publicHost) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'${squareCsp.script}; style-src 'self' 'unsafe-inline'${squareCsp.style}; img-src 'self' blob: data:${squareCsp.img}; connect-src 'self'${squareCsp.connect}; font-src 'self'${squareCsp.font}; frame-src ${squareCsp.frame ? squareCsp.frame.trim() : "'none'"}; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    res.setHeader('Cache-Control', 'no-store');
    const json = (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); };
    // A polled read that rarely changes (the menu): an ETag of the exact body, and 304 with no body when the client has it.
    // The tag is of what this caller is sent, so a guest's tag never answers for staff (whose settings differ).
    const tagged = (value) => {
      const body = JSON.stringify(value);
      const tag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
      res.setHeader('ETag', tag);
      if (etagMatches(req.headers['if-none-match'], tag)) { res.writeHead(304); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(body);
    };
    try {
      const expectedHosts = new Set([`127.0.0.1:${server.address()?.port}`, `localhost:${server.address()?.port}`, `[::1]:${server.address()?.port}`]);
      const isPublic = Boolean(publicHost) && req.headers.host === publicHost;
      // Hosted, only the public name is answered (security finding 15); a loopback name only for a health check made from inside
      // the container itself. Render's own health check is left unset (README), so it only checks that the port is open.
      const containerHealth = req.method === 'GET' && req.url === '/api/health' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
      if (publicHost ? !isPublic && !(containerHealth && expectedHosts.has(req.headers.host)) : !expectedHosts.has(req.headers.host)) throw fail(403, 'HOST_DENIED', 'Use the Rounds address.');
      const origin = req.headers.origin;
      const siteOrigin = isPublic ? `https://${publicHost}` : `http://${req.headers.host}`;
      // Google and Apple send the guest back from their own sites; those two answers are checked by their one-time state instead.
      const callback = /^\/auth\/(google|apple)\/callback$/.test(req.url.split('?')[0]);
      if (!callback && origin && origin !== siteOrigin) throw fail(403, 'ORIGIN_DENIED', 'Cross-origin requests are disabled.');
      // Pages may be opened from a link on another site (a text message, a search result); the API and every write may not.
      if (!callback && req.headers['sec-fetch-site'] === 'cross-site' && (req.method !== 'GET' || req.url.startsWith('/api/'))) throw fail(403, 'ORIGIN_DENIED', 'Cross-site requests are disabled.');
      // Only origin-form targets: "//other.host/..." would otherwise be read as a path on this server.
      if (!req.url.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) throw fail(400, 'BAD_REQUEST', 'Malformed request path.');
      let url;
      try { url = new URL(req.url, 'http://rounds.local'); } catch { throw fail(400, 'BAD_REQUEST', 'Malformed request path.'); }
      const path = url.pathname;
      failure.path = path;
      // Behind Render's proxy every socket is the proxy's; the client is the X-Forwarded-For entry the first trusted proxy added
      // (the last one by default), or the one header a trusted edge sets (see clientAddress above, security finding 16).
      const forwarded = !isPublic ? '' : clientHeader ? String(req.headers[clientHeader] ?? '').trim() : String(req.headers['x-forwarded-for'] ?? '').split(',').at(-proxyHops)?.trim();
      const address = forwarded || req.socket.remoteAddress;
      // Per-minute request budgets, by bucket.
      const spend = (bucket, now = Date.now()) => {
        let count = limits.get(bucket);
        if (!count || count.until < now) { count = { hits: 0, until: now + 60_000 }; limits.set(bucket, count); }
        if (++count.hits > rateLimit) { res.setHeader('Retry-After', '60'); throw fail(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment.'); }
        if (limits.size > 1000) for (const [key, value] of limits) if (value.until < now) limits.delete(key);
      };
      if (!['GET', 'POST'].includes(req.method)) throw fail(405, 'METHOD_DENIED', 'This method is not supported.');
      if (path.startsWith('/api/')) {
        // A real session gets its own bucket; a made-up token falls back to the address. Phones in a bar share one address,
        // so session-less reads (the menu every device polls) are not counted there, or one busy room would lock staff out.
        const token = req.headers['x-rounds-session'];
        const demoWorking = demoWorld && typeof token === 'string' ? demoWorld.sessions.get(token) : null;
        const known = typeof token === 'string' && (sessions.get(token) || demoWorking) ? token : null;
        if (demoWorking) failure.world = 'demo';
        const now = Date.now();
        if (known || req.method !== 'GET') {
          // Session-less writes are split by purpose, so junk requests with made-up tokens cannot stop people signing on.
          const purpose = path === '/api/session' ? 'session' : path === '/api/login' || path.startsWith('/api/passkeys/') ? 'login' : 'other';
          spend(known ? `session:${known}` : `address:${address}:${purpose}`, now);
        }
        if (req.method === 'GET' && path === '/api/health') return json(200, { data: { mode: live ? 'live' : mode, productionEnabled: live, toastMode: toast.mode, commit, startedAt } });
        // Uptime monitors: only with ROUNDS_OPS_TOKEN. 200 while nothing fails, 503 when something does. Names, states,
        // counts and ages only.
        // Diagnostics for support (scripts/diagnose.mjs): the app's reports and the server's own failures, newest first, filtered
        // by since (ISO time or 30m/24h/7d), until, source (client/server), world, kind, install, ref, requestId and limit.
        // Only with ROUNDS_OPS_TOKEN. Scrubbed records: no names, emails, tokens or card data are ever stored.
        if (req.method === 'GET' && path === '/api/ops/errors') {
          if (!opsToken) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          if (!bearerMatches(req.headers.authorization, opsToken)) {
            spend(`address:${address}:ops`, now);
            throw fail(403, 'FORBIDDEN', 'A valid ops token is required.');
          }
          const query = url.searchParams;
          const when = (value) => {
            if (!value) return undefined;
            const relative = /^(\d{1,4})(m|h|d)$/.exec(value);
            if (relative) return clock() - Number(relative[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[relative[2]];
            const parsed = Date.parse(value);
            if (Number.isNaN(parsed)) throw fail(400, 'INVALID_TIME', 'Use an ISO time or 30m, 24h, 7d.');
            return parsed;
          };
          const pick = (name) => query.get(name) || undefined;
          return json(200, { data: { startedAt, commit, stored: diagnostics.count(), events: diagnostics.list({ since: when(query.get('since')), until: when(query.get('until')),
            source: pick('source'), world: pick('world'), kind: pick('kind'), install: pick('install'), ref: pick('ref'), requestId: pick('requestId'), limit: query.get('limit') }) } });
        }
        if (req.method === 'GET' && path === '/api/ops/status') {
          if (!opsToken) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          if (!bearerMatches(req.headers.authorization, opsToken)) {
            spend(`address:${address}:ops`, now);
            throw fail(403, 'FORBIDDEN', 'A valid ops token is required.');
          }
          const status = await alerts.status();
          return json(status.ok ? 200 : 503, { data: status });
        }
        // Square webhooks: only with a signature key and a public https address (the signed URL). Refunds, disputes and payment
        // changes are recorded and re-checked; a webhook never captures, voids or refunds anything.
        if (req.method === 'POST' && path === '/api/webhooks/square') {
          if (!square?.webhookSignatureKey || !publicHost) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          const body = await rawBody(req);
          if (!verifySquareSignature({ body, signature: req.headers['x-square-hmacsha256-signature'], key: square.webhookSignatureKey,
            url: `https://${publicHost}/api/webhooks/square` })) throw fail(403, 'BAD_SIGNATURE', 'Signature check failed.');
          let event;
          try { event = JSON.parse(body.toString('utf8')); } catch { throw fail(400, 'INVALID_JSON', 'Request contains invalid JSON.'); }
          // The bar removed Rounds in its Square dashboard: stop using that account at once.
          if (connections && event?.type === 'oauth.authorization.revoked') {
            return json(200, { data: { revoked: connections.knowsMerchant(event.merchant_id) ? connections.revokedByMerchant(event.merchant_id) : 0 } });
          }
          // Another Square account's events are not ours to record.
          const location = event?.data?.object?.payment?.location_id ?? event?.data?.object?.refund?.location_id ?? event?.data?.object?.dispute?.location_id;
          // In connected-bar mode: a location some venue takes or took payments at, or a payment Rounds made (so a bar's disputes and
          // refunds on earlier payments still arrive after it changes location or disconnects; review finding 4).
          const object = event?.data?.object ?? {};
          const paymentId = object.payment?.id ?? object.refund?.payment_id ?? object.dispute?.disputed_payment?.payment_id ?? object.dispute?.payment_id;
          // Without a location, only an event about a payment Rounds made is recorded (break round 4).
          const ours = location ? (connections ? connections.venueForLocation(location) || service.knowsPayment(paymentId) : location === square.locationId)
            : service.knowsPayment(paymentId);
          if (!ours) {
            return json(200, { data: { ignored: true } });
          }
          return json(200, { data: service.recordProviderEvent(event) });
        }
        if (req.method === 'GET' && path === '/api/square/oauth/callback') {
          if (!connections) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          const query = new URL(req.url, 'http://local').searchParams;
          const back = (result) => { res.writeHead(303, { Location: `/#square=${result}`, 'Cache-Control': 'no-store', 'Set-Cookie': squareCookie('') }); res.end(); };
          if (query.get('error')) return back(query.get('error') === 'access_denied' ? 'denied' : 'failed');
          const cookieUser = identity ? identity.sessionUser(readCookie(req.headers.cookie, accountName)) : null;
          try {
            await connections.complete({ state: query.get('state'), code: query.get('code'), userId: cookieUser, browserKey: readCookie(req.headers.cookie, squareName),
              outstanding: (venueId) => service.moneyInFlight(venueId) });
            return back('connected');
          } catch (error) {
            if (error instanceof SquareConnectError) return back(error.code);
            throw error;
          }
        }
        const accountToken = readCookie(req.headers.cookie, accountName);
        const signedIn = identity ? identity.sessionUser(accountToken) : null;
        // The hosted site reads only __Host-rounds_account. A cookie under the old name is never a sign-in there: anyone who
        // could plant a plain cookie (another site on a shared parent domain, plain http) could sign a guest in to their own
        // account with it (game-the-system round). It is cleared; a browser signed in before the rename signs in again.
        if (publicHost && readCookie(req.headers.cookie, 'rounds_account') !== null) res.setHeader('Set-Cookie', [clearLegacyCookie]);
        const mailLimit = (email) => {
          if (mailFromAddress.locked(address) || mailToEmail.locked(email)) { res.setHeader('Retry-After', '3600'); throw fail(429, 'EMAIL_LIMIT', 'Too many email requests. Wait an hour, then try again.'); }
          mailFromAddress.fail(address); mailToEmail.fail(email);
        };
        // Sent without waiting, so the answer takes the same time whether or not a message goes out. Only the error code is logged.
        const sendQuietly = (message) => { mailer.send(message).catch((error) => console.error('Email could not be sent:', error.code ?? error.name)); };
        const emailLink = (kind, value) => `${siteOrigin}/#${kind}=${value}`;
        const refuseDemo = () => { if (demoWorking) throw fail(403, 'DEMO_ONLY', 'That is not part of the demo. Sign in to use your account.'); };
        // Error reports from the app, signed in or not. Only the role and bar of a valid session are kept, never who it is.
        if (req.method === 'POST' && path === '/api/client-errors') {
          let report;
          try { report = cleanReport(await bodyOf(req)); } catch (error) {
            if (error instanceof ClientReportError) throw fail(400, 'INVALID_REPORT', error.message);
            throw error;
          }
          if (!reportLimiter.allow(address, report.context.install)) { res.setHeader('Retry-After', '60'); throw fail(429, 'RATE_LIMITED', 'Too many reports. Please wait a moment.'); }
          const working = demoWorking ? null : sessions.get(token);
          const who = demoWorking ? { role: demoWorking.role, venueId: demoWorking.venueId }
            : working && (!identity || (working.userId === signedIn && identity.canAct(signedIn, working.role, working.venueId)))
              ? { role: working.role, venueId: working.venueId } : null;
          const world = demoWorking ? 'demo' : publicHost ? 'real' : 'local';
          for (const entry of logEntries(report, { world, who })) {
            clientErrorLog(`${clientErrorTag} ${JSON.stringify(entry)}`);
            try { diagnostics.add('client', entry); } catch (error) { console.error('Diagnostics not stored:', error.code ?? error.name); }
          }
          return json(202, { data: { received: report.errors.length } });
        }
        const signedInAs = (userId, remember) => {
          res.setHeader('Set-Cookie', accountCookie(identity.createSession(userId, remember), remember));
          return json(200, { data: { ...identity.profile(userId), required: true } });
        };
        if (req.method === 'GET' && path === '/api/sign-in-options') {
          return json(200, { data: { required: Boolean(identity), signUp: Boolean(identity), passkeys: Boolean(identity), google: Boolean(providers.google), apple: Boolean(providers.apple), appleNative: Boolean(providers.apple?.finishNative), demo: Boolean(demoWorld), venues, renamedVenues,
            email: Boolean(identity) && mailer.configured, outbox: Boolean(identity && mailer.outbox) } });
        }
        if (req.method === 'GET' && path === '/api/payment-options') return json(200, { data: connections ? { ...paymentOptions, locations: barLocations() } : paymentOptions });
        // The bar picker, before sign-in: bars on Rounds first, the rest greyed out.
        if (req.method === 'GET' && path === '/api/bars') return json(200, { data: barDirectory() });
        if (req.method === 'POST' && path === '/api/login') {
          if (!identity) throw fail(404, 'NOT_FOUND', 'Sign-in is not set up on this server.');
          const body = await bodyOf(req);
          const name = typeof body.username === 'string' ? body.username.trim().toLowerCase().slice(0, 254) : '';
          // One count per account, shared with the password checks on the account pages below.
          const lockKey = identity.lockKey(name);
          if (addressFailures.locked(address) || accountLocked(lockKey, address)) { res.setHeader('Retry-After', '900'); throw fail(429, 'SIGN_IN_LOCKED', 'Too many wrong passwords. Try again in 15 minutes.'); }
          // Count the attempt before the slow hash check, so a burst of parallel guesses cannot all slip in under the limit.
          addressFailures.fail(address); accountFailed(lockKey, address);
          const userId = await identity.signIn(name, body.password);
          if (!userId) throw fail(401, 'SIGN_IN_FAILED', 'That email or username and password do not match.');
          // Only the account's own count: a sign-in to an account you own must not reset your address (security finding 4).
          addressFailures.forgive(address); accountFailures.clear(`${lockKey}\n${address}`); accountWide.clear(lockKey);
          return signedInAs(userId, body.remember === true);
        }
        // Face ID: a passkey on this phone signs in to the account it was added to. Never in the demo world.
        if (req.method === 'POST' && (path === '/api/passkeys/options' || path === '/api/passkeys/sign-in')) {
          if (!identity) throw fail(404, 'NOT_FOUND', 'Sign-in is not set up on this server.');
          refuseDemo();
          const body = await bodyOf(req);
          if (addressFailures.locked(address)) { res.setHeader('Retry-After', '900'); throw fail(429, 'SIGN_IN_LOCKED', 'Too many failed sign-ins. Try again in 15 minutes.'); }
          const rpID = new URL(siteOrigin).hostname;
          if (path === '/api/passkeys/options') {
            const binder = randomBytes(32).toString('base64url');
            const challenge = identity.createPasskeyChallenge('sign-in', { binder, remember: body.remember === true });
            res.setHeader('Set-Cookie', passkeyCookie(binder));
            return json(200, { data: await signInOptions({ rpID, challenge }) });
          }
          // Counted before the check, like a password; forgiven when it works.
          addressFailures.fail(address);
          const response = responseShape(body.response, 'sign-in');
          const found = identity.passkeyCredential(response.id);
          if (!found) throw fail(401, 'PASSKEY_UNKNOWN', 'This passkey isn’t on a Rounds account. Sign in another way, then add Face ID in Account.');
          const binder = readCookie(req.headers.cookie, 'rounds_passkey');
          let taken = null;
          const { newCounter } = await checkSignIn({ response, origin: siteOrigin, rpID, credential: found.credential,
            takeChallenge: (challenge) => Boolean(taken = identity.takePasskeyChallenge(challenge, 'sign-in', { binder })) });
          if (!taken || !identity.usePasskey(found.credential.id, found.credential.counter, newCounter)) throw fail(401, 'PASSKEY_FAILED', 'Face ID sign-in didn’t work. Try again, or use your password.');
          addressFailures.forgive(address);
          res.setHeader('Set-Cookie', [passkeyCookie(''), ...accountCookie(identity.createSession(found.userId, taken.remember, { passkeyId: found.credential.id }), taken.remember)]);
          return json(200, { data: { ...identity.profile(found.userId), required: true } });
        }
        if (req.method === 'POST' && path === '/api/signup') {
          if (!identity) throw fail(404, 'NOT_FOUND', 'Sign-up is not set up on this server.');
          const body = await bodyOf(req);
          if (signUps.locked(address)) { res.setHeader('Retry-After', '3600'); throw fail(429, 'SIGN_UP_LOCKED', 'Too many new accounts from this network. Try again later.'); }
          signUps.fail(address);
          const userId = await identity.signUp({ email: body.email, password: body.password, name: body.name, adult: body.adult });
          const verification = mailer.configured ? identity.createVerification(userId) : null;
          if (verification) sendQuietly(verificationEmail(verification.email, emailLink('verify', verification.token)));
          return signedInAs(userId, body.remember === true);
        }
        // Forgot password: the same answer whether or not an account uses the email, so nobody can test addresses here.
        if (req.method === 'POST' && path === '/api/password/forgot') {
          if (!identity) throw fail(404, 'NOT_FOUND', 'Accounts are not set up on this server.');
          refuseDemo();
          const body = await bodyOf(req);
          if (!mailer.configured) throw fail(503, 'EMAIL_NOT_CONFIGURED', 'Email is not set up on this server yet, so no reset link can be sent. Ask the owner.');
          const email = normalEmail(body.email);
          if (!email) throw fail(422, 'INVALID_EMAIL', 'Enter a valid email address.');
          mailLimit(email);
          const origin = siteOrigin;
          json(200, { data: { message: forgotMessage, outbox: Boolean(mailer.outbox) } });
          // The link is made and sent after the answer, so its timing cannot tell whether the account exists either.
          setImmediate(() => {
            try {
              const reset = identity.createPasswordReset(email);
              if (reset) sendQuietly(resetEmail(reset.email, `${origin}/#reset=${reset.token}`));
            } catch (error) { console.error('Reset link could not be made:', error.code ?? error.name); }
          });
          return;
        }
        if (req.method === 'POST' && path === '/api/password/reset') {
          if (!identity) throw fail(404, 'NOT_FOUND', 'Accounts are not set up on this server.');
          refuseDemo();
          const body = await bodyOf(req);
          const done = await identity.resetPassword(body.token, body.password);
          // Every device was signed out, this browser too if it was signed in to that account.
          // A reset proves the email, so the wrong-password count on that account starts over.
          accountFailures.clear(`account:${done.userId}\n${address}`); accountWide.clear(`account:${done.userId}`);
          if (signedIn === done.userId) res.setHeader('Set-Cookie', accountCookie('', null));
          return json(200, { data: { reset: true, email: done.email } });
        }
        // Local computer only (no public host, no email provider): the simulated outbox, for tests and local trials.
        if (req.method === 'GET' && path === '/api/dev/outbox') {
          if (!identity || !mailer.outbox || isPublic) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          refuseDemo();
          const messages = mailer.outbox.list().reverse().map(({ to, subject, text, sentAt }) => ({ to, subject, text, sentAt, links: text.match(/https?:\/\/\S+/g) ?? [] }));
          return json(200, { data: { note: 'Local test server: these emails were not sent anywhere.', messages } });
        }
        if (req.method === 'POST' && path === '/api/logout') {
          await bodyOf(req);
          identity?.endSession(accountToken);
          // A browser that still holds a sign-in under the old cookie name signs out of that one too.
          const older = publicHost ? readCookie(req.headers.cookie, 'rounds_account') : null;
          if (older && older !== accountToken) identity?.endSession(older);
          res.setHeader('Set-Cookie', accountCookie('', null));
          return json(200, { data: { username: null, required: Boolean(identity) } });
        }
        // Demo mode: a demo session needs no account, and reaches only the demo world (see demoWorld above).
        if (demoWorld && req.method === 'POST' && path === '/api/demo/session') {
          const body = await bodyOf(req);
          const session = demoWorld.sessions.create(body.role, body.staffId, null, venueOrDefault(body.venueId));
          if (!session) throw fail(400, 'INVALID_ROLE', 'Choose a supported demo role.');
          return json(201, { data: { ...session, mode: 'demo' } });
        }
        if (demoWorking) {
          checkShownBar(req, demoWorking.venueId);
          if (req.method === 'GET' && path === '/api/menu') {
            const config = demoWorld.service.config(demoWorking.venueId);
            return tagged({ data: { items: demoWorld.service.catalog(demoWorking.venueId), config: demoWorking.role === 'customer' ? guestConfig(config) : config, mode: 'demo' } });
          }
          if (['/api/account', '/api/session', '/api/invites/accept', '/api/staff', '/api/venue-qr'].includes(path) || path.startsWith('/api/account/') || path.startsWith('/api/staff/') && path !== '/api/staff/directory') {
            throw fail(403, 'DEMO_ONLY', 'That is not part of the demo. Sign in to use your account.');
          }
        }
        if (identity && !signedIn && !demoWorking) throw fail(401, 'SIGN_IN_REQUIRED', 'Sign in to use Rounds.');
        if (req.method === 'GET' && path === '/api/account') {
          return json(200, { data: identity ? { ...identity.profile(signedIn), required: true } : { username: null, required: false } });
        }
        // Account settings. Password checks count toward the same lockout as sign-in.
        if (req.method === 'POST' && path.startsWith('/api/account/')) {
          if (!identity) throw fail(404, 'NOT_FOUND', 'Accounts are not set up on this server.');
          const body = await bodyOf(req);
          const action = path.slice('/api/account/'.length);
          const profile = () => ({ ...identity.profile(signedIn), required: true });
          const checked = async (work) => {
            if (addressFailures.locked(address) || accountLocked(`account:${signedIn}`, address)) { res.setHeader('Retry-After', '900'); throw fail(429, 'SIGN_IN_LOCKED', 'Too many wrong passwords. Try again in 15 minutes.'); }
            // Counted before the slow hash check, like sign-in, so a burst of parallel guesses cannot all slip in under the limit.
            // Taken back when the password was right (or the request failed for another reason).
            const key = `account:${signedIn}`;
            addressFailures.fail(address); accountFailed(key, address);
            let wrong = false;
            try { return await work(); } catch (error) {
              wrong = error.code === 'WRONG_PASSWORD';
              throw error;
            } finally {
              if (!wrong) { addressFailures.forgive(address); accountFailures.forgive(`${key}\n${address}`); accountWide.forgive(key); }
            }
          };
          if (action === 'settings') { identity.updateSettings(signedIn, body); return json(200, { data: profile() }); }
          // Face ID: add (password or a fresh sign-in first, then the phone makes the passkey), or remove.
          if (action === 'passkey-options') {
            await checked(() => identity.confirmForPasskey(signedIn, body.password, accountToken));
            const current = identity.profile(signedIn);
            const challenge = identity.createPasskeyChallenge('register', { userId: signedIn });
            return json(200, { data: await registrationOptions({ rpID: new URL(siteOrigin).hostname, userId: signedIn, userName: current.email ?? current.name,
              displayName: current.name, challenge, existing: current.passkeys.map((passkey) => passkey.id) }) });
          }
          if (action === 'passkey') {
            const response = responseShape(body.response, 'register');
            const added = await checkRegistration({ response, origin: siteOrigin, rpID: new URL(siteOrigin).hostname,
              takeChallenge: (challenge) => Boolean(identity.takePasskeyChallenge(challenge, 'register', { userId: signedIn })) });
            identity.addPasskey(signedIn, { ...added, name: deviceName(req.headers['user-agent']) });
            return json(200, { data: profile() });
          }
          if (action === 'passkey-remove') { identity.removePasskey(signedIn, body.id, accountToken); return json(200, { data: profile() }); }
          if (action === 'confirm-age') { identity.confirmAdult(signedIn); return json(200, { data: profile() }); }
          if (action === 'password') {
            await checked(() => identity.setPassword(signedIn, { current: body.current, next: body.next }, accountToken));
            return json(200, { data: profile() });
          }
          if (action === 'sign-out-others') {
            const ended = identity.endOtherSessions(signedIn, accountToken);
            // A lost phone stops getting notices too; the app in hand registers again (public/app.js).
            service.forgetAppDevices(signedIn);
            return json(200, { data: { ended } });
          }
          // Opening the emailed link while signed in to the account confirms its email.
          if (action === 'verify-email') { identity.verifyEmail(body.token, signedIn); return json(200, { data: profile() }); }
          if (action === 'resend-verification') {
            const current = identity.profile(signedIn);
            if (current.owner || !current.email) throw fail(422, 'NO_EMAIL', 'This account has no email to confirm.');
            if (current.emailVerified) throw fail(409, 'ALREADY_VERIFIED', 'Your email is already confirmed.');
            if (!mailer.configured) throw fail(503, 'EMAIL_NOT_CONFIGURED', 'Email is not set up on this server yet, so no link can be sent. Ask the owner.');
            mailLimit(current.email);
            const verification = identity.createVerification(signedIn);
            await mailer.send(verificationEmail(verification.email, emailLink('verify', verification.token)));
            return json(200, { data: profile() });
          }
          if (action === 'delete') {
            await checked(() => identity.deleteAccount(signedIn, { password: body.password, confirm: body.confirm }));
            service.forgetPerson(signedIn);
            revokeAppleGrants();
            res.setHeader('Set-Cookie', accountCookie('', null));
            return json(200, { data: { username: null, required: true } });
          }
          throw fail(404, 'NOT_FOUND', 'Unknown account action.');
        }
        if (req.method === 'POST' && path === '/api/invites/accept') {
          if (!identity) throw fail(404, 'NOT_FOUND', 'Invites are not set up on this server.');
          const body = await bodyOf(req);
          const joined = identity.acceptInvite(body.token, signedIn);
          return json(200, { data: { ...joined, venueName: venues[joined.venueId], account: { ...identity.profile(signedIn), required: true } } });
        }
        if (req.method === 'GET' && path === '/api/menu') {
          const session = known ? sessions.get(known) : null;
          if (session) checkShownBar(req, session.venueId);
          const venueId = session?.venueId ?? venueOrDefault(url.searchParams.get('venue'));
          const config = service.config(venueId);
          // Staff settings only for a session its account may still use (security finding 3): a removed bartender reads the guest view.
          const staff = session && ['bartender', 'manager'].includes(session.role)
            && (!identity || (session.userId === signedIn && identity.canAct(signedIn, session.role, session.venueId)));
          return tagged({ data: { items: service.catalog(venueId), config: staff ? config : guestConfig(config), mode } });
        }
        if (req.method === 'POST' && path === '/api/session') {
          const body = await bodyOf(req);
          let session;
          if (identity) {
            const venueId = venueOrDefault(body.venueId);
            if (!['customer', 'bartender', 'manager'].includes(body.role)) throw fail(400, 'INVALID_ROLE', 'Choose a supported role.');
            if (!identity.canAct(signedIn, body.role, venueId)) throw fail(403, 'ROLE_NOT_ALLOWED', `Your account is not ${body.role === 'manager' ? 'a manager' : 'staff'} at ${venues[venueId]}. Ask the owner for an invite.`);
            session = sessions.create(body.role, null, { userId: signedIn, venueId });
          } else session = sessions.create(body.role, body.staffId, null, venueOrDefault(body.venueId));
          if (!session) throw fail(400, 'INVALID_ROLE', 'Choose a supported local role.');
          return json(201, { data: session });
        }
        const working = sessions.get(req.headers['x-rounds-session']);
        // A hosted session belongs to the account that opened it, and staff roles are re-checked on every request,
        // so signing out, switching accounts or being removed from the staff takes effect at once.
        const actor = demoWorking ? { id: demoWorking.id, role: demoWorking.role, venueId: demoWorking.venueId }
          : working && (!identity || (working.userId === signedIn && identity.canAct(signedIn, working.role, working.venueId)))
            ? { id: working.id, role: working.role, venueId: working.venueId } : null;
        if (!actor) throw fail(401, 'SESSION_REQUIRED', 'Your session has ended. Reopen this workspace.');
        checkShownBar(req, actor.venueId);
        const requireOwner = () => {
          if (demoWorking || !identity || signedIn !== ownerId || actor.role !== 'manager') throw fail(403, 'OWNER_REQUIRED', 'Only the owner can manage staff.');
        };
        if (path.startsWith('/api/square/')) {
          if (demoWorking || !connections) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          if (actor.role !== 'manager') throw fail(403, 'FORBIDDEN', 'Manager access is required.');
          const outstanding = (venueId) => service.moneyInFlight(venueId);
          try {
            if (req.method === 'GET' && path === '/api/square/connection') return json(200, { data: { ...connections.status(actor.venueId), environment: connections.environment } });
            if (req.method === 'POST' && path === '/api/square/connect') {
              await bodyOf(req);
              const started = connections.start({ venueId: actor.venueId, userId: signedIn ?? actor.id });
              res.appendHeader('Set-Cookie', squareCookie(started.browserKey));
              return json(200, { data: { url: started.url } });
            }
            if (req.method === 'POST' && path === '/api/square/location') {
              const body = await bodyOf(req);
              return json(200, { data: connections.chooseLocation(actor.venueId, body.locationId, { outstanding }) });
            }
            if (req.method === 'POST' && path === '/api/square/disconnect') {
              await bodyOf(req);
              return json(200, { data: await connections.disconnect(actor.venueId, { outstanding }) });
            }
          } catch (error) {
            if (error instanceof SquareConnectError) throw fail(error.status, error.code, error.message);
            throw error;
          }
          throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
        }
        if (req.method === 'GET' && path === '/api/staff/directory') {
          if (!['bartender', 'manager'].includes(actor.role)) throw fail(403, 'FORBIDDEN', 'Staff access is required.');
          return json(200, { data: identity && !demoWorking ? identity.directory(actor.venueId)
            : [{ id: 'bartender-a', name: 'Bartender A', role: 'bartender', canOwn: true }, { id: 'bartender-b', name: 'Bartender B', role: 'bartender', canOwn: true },
              { id: 'manager-local', name: 'Manager', role: 'manager', canOwn: false }] });
        }
        if (req.method === 'GET' && path === '/api/staff') { requireOwner(); return json(200, { data: identity.staffOverview(actor.venueId) }); }
        if (req.method === 'POST' && path === '/api/staff/invites') {
          const body = await bodyOf(req);
          requireOwner();
          const invite = identity.createInvite(actor.venueId, { role: body.role, name: body.name }, signedIn);
          // The token travels in the fragment, which browsers never send to a server or put in a Referer.
          return json(201, { data: { id: invite.id, name: invite.name, role: invite.role, expiresAt: invite.expiresAt, link: `${siteOrigin}/#invite=${invite.token}` } });
        }
        if (req.method === 'POST' && path === '/api/staff/grant') {
          const body = await bodyOf(req);
          requireOwner();
          identity.grantByEmail(actor.venueId, { email: body.email, role: body.role }, signedIn);
          return json(200, { data: identity.staffOverview(actor.venueId) });
        }
        if (req.method === 'POST' && path === '/api/staff/invites/revoke') { const body = await bodyOf(req); requireOwner(); identity.revokeInvite(actor.venueId, body.id); return json(200, { data: identity.staffOverview(actor.venueId) }); }
        if (req.method === 'POST' && path === '/api/staff/remove') { const body = await bodyOf(req); requireOwner(); identity.removeStaff(actor.venueId, body.userId); if (typeof body.userId === 'string') { service.forgetAppDevices(body.userId, { venueId: actor.venueId, roles: ['bartender', 'manager'] }); service.forgetStaffGrants(actor.venueId, body.userId); } return json(200, { data: identity.staffOverview(actor.venueId) }); }
        if (req.method === 'GET' && path === '/api/venue-qr') {
          if (actor.role !== 'manager') throw fail(403, 'FORBIDDEN', 'Manager access is required.');
          // The QR to print for the bar: it opens Rounds at this venue's menu. With ?spot=bar-7 or table-3 (Preferences → seats and
          // tables), it opens on Start a tab and the tab remembers the seat.
          const spot = url.searchParams.get('spot');
          if (spot !== null && !/^(bar|table)-([1-9][0-9]?)$/.test(spot)) throw fail(422, 'INVALID_SPOT', 'That seat or table code isn’t valid.');
          const svg = await QRCode.toString(`${siteOrigin}/?venue=${encodeURIComponent(actor.venueId)}${spot ? `&spot=${spot}` : ''}`, { type: 'svg', margin: 4, errorCorrectionLevel: 'Q' });
          res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
          return res.end(svg);
        }
        const svc = demoWorking ? demoWorld.service : service;
        const tst = demoWorking ? demoWorld.toast : toast;
        if (req.method === 'GET' && path === '/api/orders') return json(200, { data: svc.listOrders(actor) });
        // Older orders for managers (refunds of a past night): the polled list above covers tonight only.
        const history = /^\/api\/order-history(?:\/(\d{1,15}))?$/.exec(path);
        if (req.method === 'GET' && history) return json(200, { data: svc.orderHistory(actor, { before: history[1] ? Number(history[1]) : null }) });
        if (req.method === 'GET' && path === '/api/dashboard') return json(200, { data: svc.dashboard(actor) });
        // The age check is the server's, not only the page's (game-the-system round): no order or tab before it.
        const adultOnly = () => {
          if (identity && !demoWorking && actor.role === 'customer' && !identity.isAdult(signedIn)) throw fail(403, 'AGE_REQUIRED', 'Confirm that you are 21 or older to order.');
        };
        if (req.method === 'POST' && path === '/api/orders') { adultOnly(); return json(201, { data: await svc.checkout(actor, await bodyOf(req)) }); }
        if (req.method === 'POST' && path === '/api/menu/availability') return json(200, { data: svc.setItemAvailability(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/config') return json(200, { data: svc.updateConfig(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/vips') return json(200, { data: svc.markVip(actor, await bodyOf(req)) });
        if (req.method === 'GET' && path === '/api/grants') return json(200, { data: svc.grantsFor(actor) });
        if (req.method === 'POST' && path === '/api/grants') return json(200, { data: svc.setGrant(actor, await bodyOf(req)) });
        // A manager's guest tools and guest disputes (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §2).
        if (req.method === 'POST' && path === '/api/guests/search') { const input = await bodyOf(req); return json(200, { data: svc.findGuests(actor, input?.q) }); }
        if (req.method === 'POST' && path === '/api/guests/record') { const input = await bodyOf(req); return json(200, { data: svc.guestRecord(actor, input?.customerId) }); }
        if (req.method === 'POST' && path === '/api/guests/note') return json(200, { data: svc.addGuestNote(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/guests/block') return json(200, { data: svc.blockGuest(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/guests/comp') return json(200, { data: svc.grantComp(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/guests/comp/revoke') return json(200, { data: svc.revokeComp(actor, await bodyOf(req)) });
        if (req.method === 'GET' && path === '/api/comp') return json(200, { data: svc.myComp(actor) });
        if (req.method === 'GET' && path === '/api/remakes') return json(200, { data: svc.listRemakes(actor) });
        const staffRecord = /^\/api\/(remakes|disputes)\/([a-zA-Z0-9_-]{1,100})\/(done|close)$/.exec(path);
        if (req.method === 'POST' && staffRecord && staffRecord[1] === 'remakes' && staffRecord[3] === 'done') { await bodyOf(req); return json(200, { data: svc.finishRemake(actor, staffRecord[2]) }); }
        if (req.method === 'POST' && staffRecord && staffRecord[1] === 'disputes' && staffRecord[3] === 'close') return json(200, { data: svc.closeDispute(actor, staffRecord[2], await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/provider/check') { await bodyOf(req); return json(200, { data: await svc.checkProviderNow(actor) }); }
        if (req.method === 'POST' && ['/api/reconcile', '/api/sync'].includes(path)) {
          await bodyOf(req);
          if (actor.role !== 'manager') throw fail(403, 'FORBIDDEN', 'Manager access is required.');
          // The same reconciliation path preserves venue scope and exposes unresolved evidence.
          return json(200, { data: await svc.reconcile(actor) });
        }
        const requireManager = () => { if (actor.role !== 'manager') throw fail(403, 'forbidden', 'Manager access is required.'); };
        if (req.method === 'GET' && path === '/api/bridge/status') {
          requireManager();
          return json(200, { data: { toastMode: tst.mode, capabilities: capabilityMatrix() } });
        }
        if (req.method === 'GET' && path === '/api/menu/source') return json(200, { data: svc.menuSource(actor) });
        if (req.method === 'POST' && path === '/api/menu/import') { await bodyOf(req); requireManager(); return json(200, { data: await svc.importMenu(actor) }); }
        if (req.method === 'POST' && path === '/api/menu/enabled') return json(200, { data: svc.setItemEnabled(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/menu/prep') return json(200, { data: svc.setItemPrepSeconds(actor, await bodyOf(req)) });
        const publish = /^\/api\/menu\/imports\/([a-zA-Z0-9_-]+)\/publish$/.exec(path);
        if (req.method === 'POST' && publish) { await bodyOf(req); return json(200, { data: svc.publishMenuImport(actor, publish[1]) }); }
        if (req.method === 'GET' && path === '/api/closeouts') {
          requireManager();
          return json(200, { data: { businessDate: businessDate(Date.now(), svc.config(actor.venueId)), closeouts: svc.listCloseouts(actor) } });
        }
        const draft = /^\/api\/closeouts\/draft\/(\d{4}-\d{2}-\d{2})$/.exec(path);
        if (req.method === 'GET' && draft) return json(200, { data: svc.closeoutDraft(actor, draft[1]) });
        const issue = /^\/api\/closeouts\/(\d{4}-\d{2}-\d{2})\/issue$/.exec(path);
        if (req.method === 'POST' && issue) { await bodyOf(req); return json(200, { data: svc.issueCloseout(actor, issue[1]) }); }
        const closeout = /^\/api\/closeouts\/([a-zA-Z0-9_-]+)\/(entered|verify|waive)$/.exec(path);
        if (req.method === 'POST' && closeout) {
          const body = await bodyOf(req);
          const [, id, action] = closeout;
          // Waiving a night Toast disagreed with is the owner's call; a local or demo manager stands in for the owner.
          const options = closeoutActions[action] === 'waiveCloseout' ? { ownerApproves: !identity || Boolean(demoWorking) || signedIn === ownerId } : undefined;
          return json(200, { data: await svc[closeoutActions[action]](actor, id, body, options) });
        }
        if (req.method === 'POST' && path === '/api/simulator/toast/enter') {
          const body = await bodyOf(req);
          requireManager();
          // Simulated Toast only: stands in for the manager ringing the sheet into Toast.
          if (!tst.simulator) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          if (!entryMistakes.includes(body.mistake)) throw fail(422, 'invalid_mistake', 'Choose a supported simulated entry.');
          const { sheet, state: closeoutState } = svc.getCloseout(actor, body.closeoutId);
          if (['waived', 'verified'].includes(closeoutState)) throw fail(409, 'closeout_closed', 'This close-out is already settled. Nothing was entered.');
          if (closeoutState === 'draft') throw fail(409, 'stale_version', 'A newer revision of this close-out was issued. Nothing was entered.');
          const roundsPaymentGuid = svc.config(actor.venueId).roundsPaymentGuid;
          if (!roundsPaymentGuid) throw fail(409, 'payment_type_missing', 'Set the Toast payment type ID for Rounds first.');
          const entered = tst.simulator.enterCheck({ businessDate: sheet.businessDate, taxBps: sheet.taxBps, tip: sheet.tips, roundsPaymentGuid,
            mistake: body.mistake, lines: sheet.lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity, unitPrice: line.unitPrice, taxBps: line.taxBps })) });
          return json(200, { data: { entered: true, checkGuid: entered.guid } });
        }
        // Demo mode only: a sample guest with a paid round, for the bartender's demo scan. Never reaches the real service.
        if (req.method === 'POST' && path === '/api/demo/patron') {
          await bodyOf(req);
          if (!demoWorking) throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
          if (!['bartender', 'manager'].includes(actor.role)) throw fail(403, 'FORBIDDEN', 'Staff access is required.');
          // The demo is one shared world: one visitor cannot fill it with sample patrons for everyone else (security finding 8).
          const waitingPatrons = svc.listOrders(actor).filter((order) => order.customerId.startsWith('demo-patron-') && !order.ownerId && !order.closedAt).length;
          if (waitingPatrons >= 12) throw fail(409, 'DEMO_PATRONS_WAITING', 'Twelve sample guests are already waiting. Claim or serve some first.');
          return json(201, { data: await demoPatron(demoWorld.service, actor.venueId) });
        }
        if (req.method === 'GET' && path === '/api/push/key') return json(200, { data: { publicKey: svc.pushKey(), app: svc.pushOptions().app } });
        if (req.method === 'POST' && path === '/api/push/app') return json(200, { data: svc.registerAppDevice(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/push/app/remove') return json(200, { data: svc.unregisterAppDevice(actor, await bodyOf(req)) });
        if (req.method === 'POST' && path === '/api/push/subscribe') return json(200, { data: svc.subscribePush(actor, await bodyOf(req)) });
        if (req.method === 'GET' && path === '/api/tabs') return json(200, { data: svc.listTabs(actor) });
        if (req.method === 'POST' && path === '/api/tabs') { adultOnly(); return json(201, { data: await svc.openTab(actor, await bodyOf(req)) }); }
        const tabRoute = /^\/api\/tabs\/([a-zA-Z0-9_-]+)(?:\/(drinks|remove|tip|raise|close|ask|card|order|pour|qr))?$/.exec(path);
        if (tabRoute) {
          const [, id, action] = tabRoute;
          if (req.method === 'GET' && !action) return json(200, { data: svc.getTab(actor, id) });
          if (req.method === 'GET' && action === 'qr') {
            if (actor.role !== 'customer') throw fail(403, 'FORBIDDEN', 'A tab code belongs to the guest.');
            const tab = svc.getTab(actor, id);
            if (!tab.claimToken) throw fail(409, 'QR_UNAVAILABLE', 'This tab is not open.');
            const svg = await QRCode.toString(`${siteOrigin}/#tab=${tab.id}.${tab.claimToken}.${actor.venueId}`, { type: 'svg', margin: 4, errorCorrectionLevel: 'Q' });
            res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
            return res.end(svg);
          }
          if (req.method === 'POST' && action && action !== 'qr') return json(200, { data: await svc[tabActions[action]](actor, id, await bodyOf(req)) });
        }
        const match = /^\/api\/orders\/([a-zA-Z0-9_-]+)(?:\/(claim|prepare|serve|transfer|cancel|refund|confirm|issue|resume|unserve|remake|dispute|events|qr))?$/.exec(path);
        if (match) {
          const [, id, action] = match;
          if (req.method === 'GET' && !action) return json(200, { data: svc.getOrder(actor, id) });
          if (req.method === 'GET' && action === 'events') return json(200, { data: svc.orderEvents(actor, id) });
          if (req.method === 'GET' && action === 'qr') {
            if (actor.role !== 'customer') throw fail(403, 'FORBIDDEN', 'Pickup codes belong to the customer.');
            const order = svc.getOrder(actor, id);
            if (!order.claimToken || order.payment.state !== 'authorization_confirmed') throw fail(409, 'QR_UNAVAILABLE', 'This pickup code is no longer available for claim.');
            // A link to this app, so a bar device's own camera app can open the order. The code is in the fragment: browsers never send it.
            // Full four-module quiet zone and quartile error correction: scans through glare, cracks and a dim screen.
            const svg = await QRCode.toString(`${siteOrigin}/#claim=${order.id}.${order.claimToken}.${actor.venueId}`, { type: 'svg', margin: 4, errorCorrectionLevel: 'Q' });
            res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
            return res.end(svg);
          }
          if (req.method === 'POST' && action && !['qr', 'events'].includes(action)) return json(200, { data: await svc[orderActions[action]](actor, id, await bodyOf(req)) });
        }
        throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
      }
      // Sign in with Apple from the iPhone app's native sheet: the app asks for a state and nonce, shows Apple's sheet with
      // that nonce, and posts the code back. The state is bound to this web view by the same short-lived cookie as the web flow.
      if (req.method === 'POST' && (path === '/auth/apple/native/start' || path === '/auth/apple/native/finish')) {
        if (!providers.apple?.finishNative) throw fail(404, 'NOT_FOUND', 'That sign-in option is not set up.');
        const body = await bodyOf(req);
        if (path.endsWith('/start')) {
          spend(`address:${address}:oauth`);
          const { state, binder, nonce } = identity.createSignInState('apple-native', { remember: body?.remember === true });
          res.setHeader('Set-Cookie', binderCookie(binder));
          return json(200, { data: { state, nonce } });
        }
        spend(`address:${address}:oauth`);
        const pending = identity.takeSignInState('apple-native', typeof body?.state === 'string' ? body.state : '', readCookie(req.headers.cookie, 'rounds_signin'));
        if (!pending) { res.setHeader('Set-Cookie', binderCookie('')); throw fail(400, 'SIGN_IN_EXPIRED', 'That sign-in took too long. Try again.'); }
        let claims;
        try {
          claims = await providers.apple.finishNative({ code: body.code, nonce: pending.nonce, firstName: body.firstName, lastName: body.lastName });
        } catch (error) {
          console.error('apple app sign-in failed:', error.code ?? error.name);
          res.setHeader('Set-Cookie', binderCookie(''));
          throw fail(400, 'SIGN_IN_FAILED', 'Apple could not confirm that sign-in. Try again.');
        }
        res.setHeader('Set-Cookie', [binderCookie(''), ...accountCookie(identity.createSession(identity.externalSignIn(signInClaims(claims)), pending.remember), pending.remember)]);
        return json(200, { data: { signedIn: true } });
      }
      const auth = /^\/auth\/(google|apple)\/(start|callback)$/.exec(path);
      if (auth) {
        const [, name, step] = auth;
        const provider = providers[name];
        const redirect = (location) => { res.writeHead(303, { Location: location }); res.end(); };
        if (!provider) throw fail(404, 'NOT_FOUND', 'That sign-in option is not set up.');
        const redirectUri = `${siteOrigin}/auth/${name}/callback`;
        if (step === 'start' && req.method === 'GET') {
          // Each start stores a one-time state row, so starts share a per-address budget (security finding 9).
          spend(`address:${address}:oauth`);
          const { state, binder, verifier, nonce } = identity.createSignInState(name, { remember: url.searchParams.get('remember') === '1' });
          res.setHeader('Set-Cookie', binderCookie(binder));
          return redirect(provider.authorizeUrl({ redirectUri, state, nonce, verifier }));
        }
        if (step === 'callback' && req.method === (name === 'apple' ? 'POST' : 'GET')) {
          const params = name === 'apple' ? await formOf(req) : url.searchParams;
          const pending = identity.takeSignInState(name, params.get('state'), readCookie(req.headers.cookie, 'rounds_signin'));
          const cookies = [binderCookie('')];
          let target = '/#sign-in-error=failed';
          try {
            if (params.get('error')) target = '/#sign-in-error=cancelled';
            else if (!pending) target = '/#sign-in-error=expired';
            else {
              const claims = await provider.finish({ code: params.get('code'), redirectUri, verifier: pending.verifier, nonce: pending.nonce, user: params.get('user') });
              cookies.push(...accountCookie(identity.createSession(identity.externalSignIn(signInClaims(claims)), pending.remember), pending.remember));
              target = '/';
            }
          } catch (error) {
            console.error(`${name} sign-in failed:`, error.code ?? error.name);
          }
          res.setHeader('Set-Cookie', cookies);
          return redirect(target);
        }
        throw fail(405, 'METHOD_DENIED', 'This method is not supported.');
      }
      // Apple Pay on the web: Square's domain verification file, served byte for byte with no extension (from the Square
      // Developer Console, Apple Pay page, set as APPLE_PAY_DOMAIN_ASSOCIATION). Not a secret.
      if (req.method === 'GET' && path === '/.well-known/apple-developer-merchantid-domain-association' && applePayDomainAssociation) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache' });
        return res.end(applePayDomainAssociation);
      }
      // RFC 9116: where to report a security problem. Only served when a support email is set; it expires a year after start.
      if (req.method === 'GET' && path === '/.well-known/security.txt' && securityContact) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'max-age=86400' });
        return res.end(`Contact: mailto:${securityContact}\nExpires: ${new Date(bootedAt + 365 * 86_400_000).toISOString()}\nPreferred-Languages: en\nCanonical: ${siteOrigin}/.well-known/security.txt\nPolicy: ${siteOrigin}/support\n`);
      }
      // Universal links for the iPhone app (Apple fetches this from its CDN). Sign-in returns, the API and the store pages stay
      // in the browser; everything else (the bar's QR, pickup links) opens the app when it is installed.
      if (req.method === 'GET' && path === '/.well-known/apple-app-site-association' && appLinksFile) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' });
        return res.end(appLinksFile);
      }
      if (req.method !== 'GET' || !files.has(path)) throw fail(404, 'NOT_FOUND', 'That page does not exist.');
      const [name, type, cache] = files.get(path);
      if (cache) res.setHeader('Cache-Control', cache);
      const file = resolve(root, 'public', name);
      const version = (await stat(file)).mtimeMs;
      let packed = packedFiles.get(name);
      if (packed?.version !== version) {
        let content = await readFile(file);
        // The contact line: ROUNDS_SUPPORT_EMAIL when set (escaped; it is server configuration, not user input).
        if (name === 'privacy.html' || name === 'support.html') content = Buffer.from(content.toString('utf8').replaceAll('{{SUPPORT_CONTACT}}', supportContact));
        packed = { version, ...packFile(content, type) };
        packedFiles.set(name, packed);
      }
      if (name === 'sw.js') res.setHeader('Service-Worker-Allowed', '/');
      const encoding = packed.br ? acceptedEncoding(req.headers['accept-encoding']) : null;
      const body = encoding ? packed[encoding] : packed.raw;
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, ...(packed.br && { Vary: 'Accept-Encoding' }), ...(encoding && { 'Content-Encoding': encoding }) });
      res.end(body);
    } catch (error) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      // A body that was too large is left unread: close the connection after answering, or the client's next request on it
      // would be read from the rest of that body (break round 5).
      if (status === 413) res.setHeader('Connection', 'close');
      // A client that hung up mid-request needs no answer and is not a server failure.
      if (req.destroyed && ['ECONNRESET', 'ECONNABORTED'].includes(error.code)) return;
      // An unexpected failure gets an id: logged with it (scrubbed), kept for support, and given to the app, whose own report of
      // the failure then carries it, so both sides can be read together.
      let requestId;
      if (status === 500) {
        requestId = randomBytes(4).toString('hex');
        const entry = serverError({ requestId, method: req.method, path: failure.path, world: failure.world, error });
        try { serverErrorLog(`SERVER ERROR ${JSON.stringify(entry)}`); } catch { /* Logging never hides the answer. */ }
        try { diagnostics.add('server', entry); } catch { /* The log line above still has it. */ }
      }
      json(status, { error: { code: status === 500 ? 'INTERNAL_ERROR' : error.code, message: status === 500 ? 'Rounds could not complete that request. Existing records are preserved; refresh to check the outcome.' : error.message,
        ...(requestId && { requestId }) } });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return {
    server, service, sessions, mailer, alerts, diagnostics, revokeAppleGrants,
    async listen(port = 4317) { await new Promise((accept, reject) => { server.once('error', reject); server.listen(port, host, accept); }); await tick(); return `http://${host === '::1' ? '[::1]' : host}:${server.address().port}`; },
    toastMode: toast.mode,
    async close() { if (timer) clearInterval(timer); if (squareTimer) clearInterval(squareTimer); if (watchdog) clearInterval(watchdog); if (server.listening) await new Promise(resolve => {
      server.close(resolve);
      // A browser may hold spare connections that never carry a request; give in-flight requests a second, then drop the rest.
      server.closeIdleConnections();
      setTimeout(() => server.closeAllConnections(), 1000).unref();
    }); await activeTick; await alerts.idle(); closing = true; await revoking; sessions.close(); diagnostics.close(); service.close(); connections?.close(); toast.simulator?.close();
      if (demoWorld) { demoWorld.sessions.close(); demoWorld.service.close(); demoWorld.toast.simulator?.close(); } },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  // Owner sign-in: ROUNDS_OWNER_USERNAME and ROUNDS_OWNER_PASSWORD_HASH (from npm run owner:hash). On Render the public
  // host name comes from RENDER_EXTERNAL_HOSTNAME; the app then listens on all interfaces behind Render's HTTPS proxy.
  const owner = process.env.ROUNDS_OWNER_USERNAME ? { username: process.env.ROUNDS_OWNER_USERNAME, passwordHash: process.env.ROUNDS_OWNER_PASSWORD_HASH } : null;
  const publicHost = process.env.ROUNDS_PUBLIC_HOST ?? process.env.RENDER_EXTERNAL_HOSTNAME ?? null;
  // Google and Apple sign-in need an https address to send guests back to, so they are offered only on the public host.
  const oauth = publicHost ? oauthSettings() : { google: null, apple: null };
  // Square sandbox: SQUARE_SANDBOX_ACCESS_TOKEN, SQUARE_SANDBOX_LOCATION_ID and SQUARE_SANDBOX_APPLICATION_ID. Test cards only.
  const square = squareSettings();
  // Email for account links: RESEND_API_KEY or POSTMARK_SERVER_TOKEN, with EMAIL_FROM. Without either, see email.mjs.
  const mailer = createMailer(process.env, { publicHost });
  const app = await createApplication({ mailer, mode: process.env.ROUNDS_MODE ?? 'simulation', host: publicHost ? '0.0.0.0' : process.env.HOST ?? '127.0.0.1',
    owner, publicHost, oauth, square, dataDir: process.env.ROUNDS_DATA_DIR ? resolve(process.env.ROUNDS_DATA_DIR) : undefined,
    // Which forwarded address is the client (docs/THREAT_MODEL.md, finding 16). Unset: the last X-Forwarded-For entry.
    clientAddress: { ...(process.env.ROUNDS_CLIENT_IP_HEADER && { header: process.env.ROUNDS_CLIENT_IP_HEADER }), ...(process.env.ROUNDS_PROXY_HOPS && { hops: Number(process.env.ROUNDS_PROXY_HOPS) }) },
    // Demo only: ROUNDS_BLACK=demo shows the Rounds Black pickup screen for tips of 20% or more.
    black: process.env.ROUNDS_BLACK === 'demo' ? { minTipBps: 2000 } : null,
    // Demo only: ROUNDS_BIG_TIP=demo flags tips of 25% or more to the guest and the bartender.
    bigTip: process.env.ROUNDS_BIG_TIP === 'demo' ? { minTipBps: 2500 } : null,
    // ROUNDS_DEMO=on adds the "Try the demo" button: every view, no account, in a separate simulated world.
    demo: process.env.ROUNDS_DEMO === 'on',
    // Replicated storage (Litestream to R2, deploy/start.sh). Required before live payments can start.
    durableStorage: replicatedStorage(),
    // Apple Pay: the domain verification file Square gives you for this domain (see README).
    applePayDomainAssociation: process.env.APPLE_PAY_DOMAIN_ASSOCIATION || null,
    // The iPhone app: APNS_KEY_ID + APNS_PRIVATE_KEY (+ APPLE_TEAM_ID) for its notifications; APPLE_TEAM_ID for its app links.
    apns: publicHost ? apnsClient() : null,
    appLinks: publicHost && /^[A-Z0-9]{10}$/.test(process.env.APPLE_TEAM_ID?.trim() ?? '')
      ? { teamId: process.env.APPLE_TEAM_ID.trim(), bundleId: process.env.APPLE_BUNDLE_ID?.trim() || 'com.roundsdrinks.app' } : null,
    // The contact on /privacy and /support (the App Store listing links to both).
    supportEmail: /^[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}$/i.test(process.env.ROUNDS_SUPPORT_EMAIL ?? '') ? process.env.ROUNDS_SUPPORT_EMAIL : null,
    // Monitoring: ROUNDS_OPS_TOKEN (32+ characters) turns on /api/ops/status; ROUNDS_ALERT_WEBHOOK_URL (https) receives alerts.
    opsToken: process.env.ROUNDS_OPS_TOKEN || null, alertWebhookUrl: process.env.ROUNDS_ALERT_WEBHOOK_URL || null,
    // Render sets RENDER_GIT_COMMIT for each deploy; /api/health shows it so a page or a report can be matched to a deploy.
    commit: /^[0-9a-f]{7,40}$/.test(process.env.RENDER_GIT_COMMIT ?? '') ? process.env.RENDER_GIT_COMMIT.slice(0, 12) : null });
  const address = await app.listen(Number(process.env.PORT ?? 4317));
  console.log(`Rounds is ready at ${publicHost ? `https://${publicHost}` : address}${owner ? ' (accounts on)' : ''}\n${square?.environment === 'production' ? 'LIVE PAYMENTS — real cards are charged through Square.' : square ? 'SQUARE SANDBOX — test cards only, no real money.' : 'LOCAL SIMULATION — no real payments.'} Press Ctrl+C to stop.`);
  console.log(app.service.pushOptions().app ? 'APP NOTIFICATIONS: on (APNs).' : 'APP NOTIFICATIONS: off (set APNS_KEY_ID and APNS_PRIVATE_KEY).');
  if (owner) console.log(`Sign-in options: email${oauth.google ? ', Google' : ''}${oauth.apple ? ', Apple' : ''}.`);
  if (owner) console.log(mailer.simulated ? 'EMAIL: simulated local outbox, nothing is sent (see /api/dev/outbox).' : mailer.configured ? `EMAIL: sent through ${mailer.provider === 'resend' ? 'Resend' : 'Postmark'}.` : 'EMAIL: not configured. Reset and confirmation links cannot be sent.');
  console.log(app.toastMode === 'live_read' ? 'LIVE TOAST READ — read-only menu and order reads from your Toast account.' : 'SIMULATED TOAST — no Toast account is contacted.');
  let closing = false;
  const stop = async () => { if (closing) return; closing = true; await app.close(); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
