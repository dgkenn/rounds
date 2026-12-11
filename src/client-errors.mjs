// Error reports from the app (web and the iPhone shell). The app catches its own errors and sends a short, scrubbed summary;
// the server checks it again here and writes one log line per error, so problems on a phone can be read in the host's logs
// without a Mac or the Safari inspector. No names, emails, tokens, card data, typed text or query strings are kept.

export const clientErrorTag = 'CLIENT ERROR';
// error: a page error. rejection: an unhandled promise. request: a server call that failed or answered 5xx. native: an iPhone
// plugin failed. resource: a script, style, font or image did not load. csp: the page's security policy blocked something.
// console: the page logged an error. check: one of the app's self-checks failed. visit: the app opened (device and versions,
// at most every few hours per install). diagnostics: a person pressed Send to support.
const kinds = new Set(['error', 'rejection', 'request', 'native', 'resource', 'csp', 'console', 'check', 'visit', 'diagnostics']);
const platforms = new Set(['ios', 'android', 'web']);

// Removes anything that could identify a person or unlock an account, then clips. Run on every string that is logged.
export function scrub(value, max = 300) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  text = text.replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi, '[email]');
  // Query strings and fragments in URLs or paths: they can carry sign-in links, reset codes or search text.
  text = text.replace(/([\w/\].-])[?#][^\s)"'<>]*/g, '$1');
  // "token=…", "password: …", "Bearer …" and the like keep their label only.
  text = text.replace(/\b(bearer|basic)\s+[^\s"',;]+/gi, '$1 [token]');
  text = text.replace(/\b([\w-]*(?:token|secret|password|passwd|session|cookie|auth|key|nonce|signature)[\w-]*)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1$2[removed]');
  // Card-length digit runs (with or without spaces or dashes), then any long run of token characters.
  text = text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, '[number]');
  text = text.replace(/[A-Za-z0-9_+=-]{24,}/g, (run) => (/^[a-z]+(?:[_-][a-z]+)*$/i.test(run) ? run : '[token]'));
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const short = (value, max) => (typeof value === 'string' ? scrub(value, max) : '');
const tag = (value, pattern) => (typeof value === 'string' && pattern.test(value) ? value : '');

function cleanStack(value) {
  if (typeof value !== 'string') return '';
  return value.split('\n').slice(0, 8).map((line) => scrub(line, 160)).filter(Boolean).join('\n').slice(0, 600);
}

// The device, coarse: no model, no language, nothing that names the person. Unknown values are dropped.
function cleanDevice(device) {
  if (!device || typeof device !== 'object') return {};
  const clean = {
    os: tag(device.os, /^[A-Za-z]{2,12}(?: [0-9]{1,3}(?:\.[0-9]{1,3}){0,2})?$/),
    browser: tag(device.browser, /^[A-Za-z ]{2,24}(?: [0-9]{1,4}(?:\.[0-9]{1,4})?)?$/),
    viewport: tag(device.viewport, /^[0-9]{2,5}x[0-9]{2,5}$/),
    ...(typeof device.dpr === 'number' && device.dpr >= 0.5 && device.dpr <= 6 && { dpr: Math.round(device.dpr * 100) / 100 }),
    ...(typeof device.standalone === 'boolean' && { standalone: device.standalone }),
    ...(['reduce', 'normal'].includes(device.motion) && { motion: device.motion }),
    ...(typeof device.online === 'boolean' && { online: device.online }),
  };
  return Object.fromEntries(Object.entries(clean).filter(([, value]) => value !== ''));
}

export class ClientReportError extends Error {
  constructor(message) { super(message); this.code = 'INVALID_REPORT'; }
}

// Checks a report's shape and keeps only the known fields, scrubbed. Throws ClientReportError for anything else.
export function cleanReport(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ClientReportError('Send a report object.');
  const install = tag(body.install, /^[A-Za-z0-9-]{8,64}$/);
  if (!install) throw new ClientReportError('Send the install id.');
  const app = body.app && typeof body.app === 'object' ? body.app : {};
  const context = {
    install,
    version: tag(app.version, /^[0-9A-Za-z.+-]{1,24}$/),
    build: tag(String(app.build ?? ''), /^[0-9A-Za-z.-]{1,24}$/),
    cache: tag(app.cache, /^[a-z0-9-]{1,40}$/),
    platform: platforms.has(app.platform) ? app.platform : 'web',
    shell: app.shell === true,
    // The commit the server reported when the page started (GET /api/health), to spot a page left over from an older deploy.
    server: tag(app.server, /^[0-9a-f]{7,40}$/),
    ...cleanDevice(app.device),
  };
  if (!Array.isArray(body.errors) || body.errors.length < 1 || body.errors.length > 10) throw new ClientReportError('Send one to ten errors.');
  const errors = body.errors.map((entry) => {
    if (!entry || typeof entry !== 'object' || !kinds.has(entry.kind)) throw new ClientReportError('Each error needs a known kind.');
    const clean = {
      kind: entry.kind,
      message: short(entry.message, 300),
      where: short(entry.where, 80),
      ...(Number.isInteger(entry.status) && entry.status >= 0 && entry.status < 600 && { status: entry.status }),
      ...(Number.isInteger(entry.count) && entry.count > 1 && { count: Math.min(entry.count, 1000) }),
      ...(typeof entry.at === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(entry.at) && { at: entry.at }),
      // The id the server gave a failed request, so the report and the server's SERVER ERROR line can be read together.
      ...(typeof entry.requestId === 'string' && /^[0-9a-f]{8,16}$/.test(entry.requestId) && { requestId: entry.requestId }),
    };
    const stack = cleanStack(entry.stack);
    if (stack) clean.stack = stack;
    if (entry.kind === 'diagnostics') {
      clean.ref = tag(entry.ref, /^[A-Z0-9]{6}$/);
      if (!clean.ref) throw new ClientReportError('A diagnostics report needs its reference code.');
      clean.text = typeof entry.text === 'string' ? entry.text.slice(0, 3000).split('\n').map((line) => scrub(line, 200)).join('\n') : '';
    }
    return clean;
  });
  return { context, errors };
}

// Per-minute budgets for error reports: by address (a bar's phones share one) and by install.
export function createReportLimiter({ perAddress = 30, perInstall = 12 } = {}) {
  const buckets = new Map();
  const hit = (key, limit, now) => {
    let count = buckets.get(key);
    if (!count || count.until < now) { count = { hits: 0, until: now + 60_000 }; buckets.set(key, count); }
    return ++count.hits <= limit;
  };
  return {
    allow(address, install, now = Date.now()) {
      if (buckets.size > 2000) for (const [key, value] of buckets) if (value.until < now) buckets.delete(key);
      return hit(`address:${address}`, perAddress, now) && hit(`install:${install}`, perInstall, now);
    },
  };
}

// One JSON line per error, starting with the fixed tag so the host's log search finds it. who = { role, venueId } or null;
// never a person's id. world is 'real', 'demo' or 'local'.
export function logEntries({ context, errors }, { world, who }) {
  return errors.map((error) => ({ world, ...(who && { role: who.role, venueId: who.venueId }), ...context, ...error }));
}
export function logLines(report, options) {
  return logEntries(report, options).map((entry) => `${clientErrorTag} ${JSON.stringify(entry)}`);
}

// The server's own unexpected failure, as one scrubbed object: logged as "SERVER ERROR {json}" and kept with the app's reports.
// The request id goes back to the app in the error answer, so the app's report of that failure carries it too.
export function serverError({ requestId, method, path, world, error }) {
  const stack = typeof error?.stack === 'string' ? error.stack.split('\n').slice(1, 7).map((line) => scrub(line, 160)).filter(Boolean).join('\n') : '';
  return {
    world, kind: 'server', requestId, method: String(method ?? '').slice(0, 8),
    path: scrub(String(path ?? '').split('/').map((part) => (/\d|^[A-Za-z0-9_-]{16,}$/.test(part) ? ':id' : part)).join('/'), 120),
    code: scrub(String(error?.code ?? error?.name ?? 'Error'), 60), message: scrub(String(error?.message ?? ''), 300), ...(stack && { stack }),
  };
}
