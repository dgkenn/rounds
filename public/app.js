import { forget, hasDurableStorage, read, update, write } from './storage.js';

const $ = selector => document.querySelector(selector);
// Inside the Rounds iPhone app (ios-app/): Capacitor's bridge is injected into this page. Native calls go straight to the
// app's plugins by name; in a browser there is no bridge and every native call quietly does nothing.
const nativeApp = Boolean(window.Capacitor?.isNativePlatform?.());
const native = (plugin, method, options = {}) => (nativeApp && window.Capacitor?.nativePromise
  ? window.Capacitor.nativePromise(plugin, method, options) : Promise.reject(new Error('not in the app')));
const haptic = type => { if (nativeApp) native('Haptics', 'notification', { type }).catch(error => reportError('native', error, { where: 'haptics' })); };
if (nativeApp) document.documentElement.classList.add('in-app');

// Error reports (server: src/client-errors.mjs). The app keeps its last 20 errors on this device for Diagnostics and sends a
// short, scrubbed summary to the server, which logs one "CLIENT ERROR" line each. Never names, emails, tokens, card data,
// typed text or query strings. Batched and deduplicated, at most 10 a minute, and still sent when the page closes.
const errorLog = { pending: [], sentAt: [], timer: null, action: '', memoryId: '' };
const appInfo = { version: '', build: '', cache: '', server: '', platform: nativeApp ? (window.Capacitor?.getPlatform?.() === 'android' ? 'android' : 'ios') : 'web', shell: nativeApp };
// The same rules as the server's scrub(): the server checks again, so nothing depends on this copy alone.
function scrubText(value, max = 300) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  text = text.replace(/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi, '[email]');
  text = text.replace(/([\w/\].-])[?#][^\s)"'<>]*/g, '$1');
  text = text.replace(/\b(bearer|basic)\s+[^\s"',;]+/gi, '$1 [token]');
  text = text.replace(/\b([\w-]*(?:token|secret|password|passwd|session|cookie|auth|key|nonce|signature)[\w-]*)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1$2[removed]');
  text = text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, '[number]');
  text = text.replace(/[A-Za-z0-9_+=-]{24,}/g, run => (/^[a-z]+(?:[_-][a-z]+)*$/i.test(run) ? run : '[token]'));
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
// A random id for this install, so one phone's reports can be read together. It says nothing about the person.
function installId() {
  const make = () => (crypto.randomUUID?.() ?? `rounds-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  try {
    let id = localStorage.getItem('rounds:install');
    if (!/^[A-Za-z0-9-]{8,64}$/.test(id ?? '')) { id = make(); localStorage.setItem('rounds:install', id); }
    return id;
  } catch { return (errorLog.memoryId ||= make()); }
}
function recentErrors() {
  try { const list = JSON.parse(localStorage.getItem('rounds:errors') ?? '[]'); return Array.isArray(list) ? list.slice(-20) : []; } catch { return []; }
}
// Which screen, and the last button pressed (its action name only, never what was typed or which order).
function currentScreen() {
  try {
    const view = state.accountPage ? 'account' : state.role === 'customer' ? state.customerView : state.role === 'manager' ? state.managerView : (state.barView ?? 'auto');
    return `${state.demo ? 'demo ' : ''}${state.role}/${view}${errorLog.action ? ` after ${errorLog.action}` : ''}`;
  } catch { return 'starting'; }
}
const errorKey = entry => `${entry.kind}|${entry.message}|${entry.where}`;
function reportError(kind, error, { where, status, requestId } = {}) {
  try {
    const named = error?.name && !['Error', 'ApiError'].includes(error.name) ? `${error.name}: ` : '';
    const message = scrubText(typeof error === 'string' ? error : `${named}${error?.message ?? error?.code ?? String(error)}`) || 'Unknown error';
    const entry = { kind, message, where: scrubText(where ?? currentScreen(), 80), at: new Date().toISOString(), ...(Number.isInteger(status) && { status }), ...(requestId && { requestId }) };
    const stack = typeof error?.stack === 'string' ? error.stack.split('\n').slice(0, 8).map(line => scrubText(line, 160)).filter(Boolean).join('\n').slice(0, 600) : '';
    if (stack) entry.stack = stack;
    const list = recentErrors();
    const same = list.findIndex(item => errorKey(item) === errorKey(entry));
    const previous = same >= 0 ? list.splice(same, 1)[0] : null;
    list.push({ ...entry, count: (previous?.count ?? 0) + 1 });
    try { localStorage.setItem('rounds:errors', JSON.stringify(list.slice(-20))); } catch { /* Kept for this send only. */ }
    const waiting = errorLog.pending.find(item => errorKey(item) === errorKey(entry));
    if (waiting) Object.assign(waiting, { count: waiting.count + 1, at: entry.at });
    else if (errorLog.pending.length < 20) errorLog.pending.push({ ...entry, count: 1 });
    clearTimeout(errorLog.timer);
    errorLog.timer = setTimeout(sendErrors, 2000);
  } catch { /* Reporting never breaks the app. */ }
}
function postReport(errors) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  let token = null;
  try { token = state.session?.token; } catch { /* Not started yet. */ }
  if (token) headers['X-Rounds-Session'] = token;
  return fetch('/api/client-errors', { method: 'POST', headers, keepalive: true, cache: 'no-store',
    body: JSON.stringify({ install: installId(), app: { ...appInfo, device: deviceInfo() }, errors: errors.map(({ count, ...error }) => (count > 1 ? { ...error, count } : error)) }) })
    .then(response => { if (!response.ok) throw new Error(`Report refused (${response.status}).`); return response; });
}
// Ten a minute at most; the rest wait for the next minute. A report that fails to send is dropped, never retried in a loop.
function sendErrors() {
  clearTimeout(errorLog.timer);
  if (!errorLog.pending.length || !navigator.onLine) return;
  const now = Date.now();
  errorLog.sentAt = errorLog.sentAt.filter(time => now - time < 60_000);
  const room = 10 - errorLog.sentAt.length;
  if (room > 0) {
    const batch = errorLog.pending.splice(0, room);
    batch.forEach(() => errorLog.sentAt.push(now));
    postReport(batch).catch(() => {});
  }
  if (errorLog.pending.length) errorLog.timer = setTimeout(sendErrors, 60_000 - (now - (errorLog.sentAt[0] ?? now)) + 50);
}
window.addEventListener('error', event => {
  if (event.error) reportError('error', event.error);
  else if (event.message) reportError('error', `${event.message}${event.filename ? ` (${event.filename.split('/').pop()}:${event.lineno})` : ''}`);
});
window.addEventListener('unhandledrejection', event => {
  // Server answers are reported where they arrive (request()); a 4xx is an expected outcome, not a fault.
  if (event.reason?.name === 'ApiError') return;
  reportError('rejection', event.reason instanceof Error ? event.reason : `Unhandled rejection: ${String(event.reason ?? 'no reason')}`);
});
window.addEventListener('pagehide', sendErrors);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendErrors(); });
window.addEventListener('online', () => { if (errorLog.pending.length) sendErrors(); });
// The app's version and build (iPhone app) and the service-worker cache now in use. Shown in the footer and in Diagnostics.
const shellVersion = name => name?.match(/v(\d+)$/)?.[1] ?? '';
async function loadCacheName() {
  try {
    const keys = typeof caches === 'undefined' ? [] : await caches.keys();
    appInfo.cache = keys.filter(key => /^rounds-shell-v\d+$/.test(key)).sort((a, b) => Number(shellVersion(b)) - Number(shellVersion(a)))[0] ?? '';
  } catch { /* No cache storage here. */ }
  const label = document.getElementById('app-version');
  if (label) label.textContent = appVersionText();
}
async function loadAppInfo() {
  // The deploy the server runs, to tell a page left from an older deploy (health has no session and is not counted).
  fetch('/api/health', { cache: 'no-store' }).then(response => response.json()).then(health => { appInfo.server = health?.data?.commit ?? ''; }).catch(() => {});
  // On a first visit the service worker fills its cache after the page loads.
  navigator.serviceWorker?.ready?.then(loadCacheName).catch(() => {});
  if (nativeApp) {
    try {
      const info = await native('App', 'getInfo');
      appInfo.version = String(info?.version ?? '').slice(0, 24);
      appInfo.build = String(info?.build ?? '').slice(0, 24);
    } catch (error) { reportError('native', error, { where: 'app info' }); }
  }
  await loadCacheName();
}
const appVersionText = () => (nativeApp ? `App ${appInfo.version || '?'} (${appInfo.build || '?'})` : `Web${appInfo.cache ? ` v${shellVersion(appInfo.cache)}` : ''}`);
// API paths in reports: ids and codes become :id, and the query is dropped.
const reportPath = path => String(path).split(/[?#]/)[0].split('/').map(part => (/\d|^[A-Za-z0-9_-]{16,}$/.test(part) ? ':id' : part)).join('/');
// The device, coarse (the server keeps only these shapes): OS and browser with major versions, window size, pixel ratio, Home
// Screen or not, reduced motion, online. No model, language or anything that names the person.
function deviceInfo() {
  const ua = navigator.userAgent;
  const ios = ua.match(/(?:iPhone|iPad|iPod)[^)]*? OS (\d+)[_.](\d+)/);
  const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  const os = ios ? `iOS ${ios[1]}.${ios[2]}` : ua.match(/Android (\d+)/) ? `Android ${ua.match(/Android (\d+)/)[1]}` : touchMac ? 'iPadOS'
    : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  const version = pattern => ua.match(pattern)?.[1];
  const browser = nativeApp ? 'Rounds app'
    : /FBAN|FBAV|Instagram|Line\/|Snapchat/.test(ua) ? 'In app browser'
    : version(/CriOS\/(\d+)/) ? `Chrome iOS ${version(/CriOS\/(\d+)/)}`
    : version(/FxiOS\/(\d+)/) ? `Firefox iOS ${version(/FxiOS\/(\d+)/)}`
    : version(/Edg[A-Za-z]*\/(\d+)/) ? `Edge ${version(/Edg[A-Za-z]*\/(\d+)/)}`
    : version(/SamsungBrowser\/(\d+)/) ? `Samsung ${version(/SamsungBrowser\/(\d+)/)}`
    : version(/Chrome\/(\d+)/) ? `Chrome ${version(/Chrome\/(\d+)/)}`
    : version(/Firefox\/(\d+)/) ? `Firefox ${version(/Firefox\/(\d+)/)}`
    : version(/Version\/(\d+(?:\.\d+)?).*Safari/) ? `Safari ${version(/Version\/(\d+(?:\.\d+)?).*Safari/)}` : '';
  return { os, browser, viewport: `${innerWidth}x${innerHeight}`, dpr: devicePixelRatio, standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
    motion: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'normal', online: navigator.onLine };
}
const pathOf = value => { try { const url = new URL(value, location.href); return url.origin === location.origin ? url.pathname : `${url.host}${url.pathname}`; } catch { return ''; } };
// What the page's security policy blocked (a script, a style, a frame): the most common cause of "it looks wrong on one phone".
document.addEventListener('securitypolicyviolation', event => {
  reportError('csp', `${event.violatedDirective} blocked ${event.blockedURI ? pathOf(event.blockedURI) || event.blockedURI.split(':')[0] : 'inline'}${event.sourceFile ? ` in ${pathOf(event.sourceFile)}:${event.lineNumber}` : ''}`);
});
// A script, style, image or icon that did not load (these errors reach only the capture phase). Pictures made in the page
// (blob: and data:) and the camera's video are left out.
window.addEventListener('error', event => {
  const target = event.target;
  if (!target || target === window || !target.tagName || ['VIDEO', 'AUDIO'].includes(target.tagName)) return;
  const source = target.currentSrc || target.src || target.href || '';
  if (!source || /^(blob|data):/.test(source)) return;
  reportError('resource', `${target.tagName.toLowerCase()} did not load: ${pathOf(source)}`);
}, true);
document.fonts?.addEventListener?.('loadingerror', event => {
  for (const face of event.fontfaces ?? []) reportError('resource', `font did not load: ${face.family}`);
});
// Errors the page logs itself. Only text and error messages are kept: objects could hold someone's data.
{
  const original = console.error.bind(console);
  let inside = false;
  console.error = (...args) => {
    original(...args);
    if (inside) return;
    inside = true;
    try { reportError('console', args.map(value => (value instanceof Error ? `${value.name}: ${value.message}` : typeof value === 'string' || typeof value === 'number' ? String(value) : '[object]')).join(' ')); }
    finally { inside = false; }
  };
}
// Self-checks, 15 s after the page opens: things that break without throwing an error. Each failure is reported as a check.
// Then, at most every 6 hours per install and version, one "visit" record says which device and versions are in use and
// whether the checks passed, so a report of "it looks wrong" can be matched to a device without asking.
async function checkProblems() {
  const problems = [];
  if (!getComputedStyle(document.documentElement).getPropertyValue('--wood').trim()) problems.push('styles.css is not applied');
  for (const face of document.fonts ?? []) if (face.status === 'error') problems.push(`font ${face.family} failed to load`);
  if (document.querySelector('.logo')) {
    if (!document.getElementById('neon-ring') || !document.getElementById('neon-word')) problems.push('logo glow filters are missing');
    const dark = [...document.querySelectorAll('.topbar .logo-mug, .topbar .logo-arc, .topbar .logo-rays, .topbar .logo-word tspan')]
      .filter(part => Number(getComputedStyle(part)[part.tagName === 'tspan' ? 'fillOpacity' : 'opacity']) < 0.99).length;
    if (dark) problems.push(`logo is not fully lit (${dark} part${dark === 1 ? '' : 's'} dark)`);
  }
  try { if (state.loading) problems.push('still on "Loading the workspace" after 15 s'); } catch { problems.push('the app did not start'); }
  // A page served from an old service-worker cache keeps old code: compare its cache with the one the site serves now.
  if (navigator.serviceWorker?.controller && appInfo.cache) {
    try {
      const served = (await (await fetch('/sw.js', { cache: 'no-store' })).text()).match(/const CACHE = '([^']+)'/)?.[1];
      if (served && served !== appInfo.cache) problems.push(`web cache ${appInfo.cache} but the site serves ${served}`);
    } catch { /* Offline: nothing to compare. */ }
  }
  return problems;
}
async function selfChecks() {
  const problems = await checkProblems();
  for (const problem of problems) reportError('check', problem, { where: 'self-check' });
  const stamp = `${appInfo.version}|${appInfo.build}|${appInfo.cache}`;
  try {
    const [last, at] = (localStorage.getItem('rounds:visit') ?? '').split('#');
    // A launch that played the sign is always reported (the app has no web cache to tell versions apart, so one record per
    // 6 hours hid every launch after the first).
    if (!bootNote.startsWith('launch sign played') && last === stamp && Date.now() - Number(at) < 6 * 3600_000) return problems;
    localStorage.setItem('rounds:visit', `${stamp}#${Date.now()}`);
  } catch { /* Storage off: one visit per page load. */ }
  reportError('visit', `${problems.length ? `opened; ${problems.length} check${problems.length === 1 ? '' : 's'} failed` : 'opened; checks ok'}${bootNote ? `; ${bootNote}` : ''}`, { where: 'visit' });
  return problems;
}
setTimeout(() => { selfChecks().catch(error => reportError('error', error, { where: 'self-check' })); }, 15_000);
const roles = { customer: 'Customer', bartender: 'Bartender', manager: 'Manager' };
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = cents => currency.format((cents ?? 0) / 100);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const human = value => String(value ?? '').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
// Colours and names as shown: first letters capital.
const say = value => String(value ?? '').toLowerCase().replace(/(^|\s)\S/gu, letter => letter.toUpperCase());
// How an order or tab is named out loud and on screen: its color and number ("Green 12"), beside the guest's last name.
const tag = order => `${say(order.color)} ${order.number}`;

// Look pass (2026-12-12). A neon line drawing of the glass each drink comes in, drawn like the sign's tubes: three
// strokes of the same path (a wide dim halo, a glow, the tube), so nothing is filtered and scrolling stays cheap.
const glassPaths = {
  highball: '<path d="M10 5h12l-1.4 22.5h-9.2z"/><path d="M10.5 12.5h11"/><path d="M18.5 5 21 1.5"/>',
  rocks: '<path d="M7 11h18l-1.5 16.5h-15z"/><path d="M12.5 17h5.5v5.5h-5.5z"/>',
  pint: '<path d="M9.5 4.5h13l-2 23h-9z"/><path d="M10 10c2 1.6 4-1.4 6 0s4-1.6 6 0"/>',
  can: '<path d="M11.5 6.5h9a1.5 1.5 0 0 1 1.5 1.5v17.5a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V8a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M12 6.5 13 4h6l1 2.5"/><path d="M10 13.5h12M10 21h12"/>',
  bottle: '<path d="M13.8 2.5h4.4v6.2c0 2.2 3.3 3 3.3 7.3v10.5a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2V16c0-4.3 3.3-5.1 3.3-7.3z"/><path d="M10.5 19h11"/>',
  shot: '<path d="M10.5 11h11l-1.6 15.5h-7.8z"/><path d="M11.2 17h9.6"/>',
  martini: '<path d="M5.5 6h21L16 17.5z"/><path d="M16 17.5V27M11 27.5h10"/><path d="M21 3.5 15.5 12"/>',
  coupe: '<path d="M6.5 7h19c0 5.8-4 9-9.5 9S6.5 12.800 6.5 7z"/><path d="M16 16v11M11 27.500h10"/>',
  wine: '<path d="M10.500 4h11c1.200 7-1.600 12-5.500 12s-6.700-5-5.500-12z"/><path d="M16 16v11M11 27.500h10"/><path d="M10.600 9.500h10.800"/>',
  mug: '<path d="M7.500 8.500h13.500v15.500a3 3 0 0 1-3 3h-7.500a3 3 0 0 1-3-3z"/><path d="M21 12h2.300a3.200 3.200 0 0 1 0 6.400H21"/>',
};
// The bar's own face until it has a photo: a back-bar scene behind its name in a hue that is always the same for that bar.
const barHues = [332, 38, 268, 158, 204];
const barHue = id => barHues[[...String(id)].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)) >>> 0, 7) % barHues.length];
function glassFor(item) {
  const name = clean(item.name ?? ''), category = clean(item.category ?? '');
  if (/\bcans?\b|seltzer/.test(`${name} ${category}`)) return 'can';
  if (/bottle/.test(`${name} ${category}`)) return 'bottle';
  if (/shot|bomb/.test(`${name} ${category}`)) return 'shot';
  if (/wine|prosecco|champagne|rose|pinot|cabernet|chardonnay|sauvignon|bubbles/.test(`${name} ${category}`)) return 'wine';
  if (/draft|beer|lager|\bipa\b|stout|pilsner|\bpint/.test(`${name} ${category}`)) return 'pint';
  if (/martini|marini|cosmo|manhattan/.test(name)) return 'martini';
  if (/margarita|daiquiri|sidecar|gimlet/.test(name)) return 'coupe';
  if (/mule/.test(name)) return 'mug';
  if (/old fashioned|negroni|neat|rocks|sour|sazerac/.test(name)) return 'rocks';
  return 'highball';
}
function glass(item) {
  const kind = glassFor(item), paths = glassPaths[kind];
  return `<span class="glass glass-${kind}${['can', 'pint', 'bottle'].includes(kind) ? ' glass-beer' : ''}" aria-hidden="true"><svg viewBox="0 0 32 32" focusable="false"><g class="g-halo">${paths}</g><g class="g-glow">${paths}</g><g class="g-tube">${paths}</g></svg></span>`;
}
// One-time motion that survives a redraw. The page is redrawn as a whole, which would restart a CSS animation, so the
// first sighting of `key` is timed and a later redraw resumes the animation where it should be by now.
const fxSeen = new Map();
function fx(key, ms = 900) {
  const now = performance.now();
  if (!fxSeen.has(key)) fxSeen.set(key, now);
  const age = Math.round(now - fxSeen.get(key));
  return age < ms ? ` data-fx style="--fx-t:-${age}ms"` : '';
}
// A drink flies from its row to the Check out bar, which answers with a small bump. Transform and opacity only.
function flyToRound(button) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !button.animate) return;
  const from = button.getBoundingClientRect();
  const target = [...document.querySelectorAll('.mobile-bag .btn, .basket')].find(node => node.getClientRects().length);
  const to = target?.getBoundingClientRect() ?? { left: innerWidth / 2 - 40, top: innerHeight - 70, width: 80, height: 52 };
  const dot = document.createElement('span');
  dot.className = 'fly-dot'; dot.setAttribute('aria-hidden', 'true');
  dot.style.left = `${from.left + from.width / 2 - 8}px`; dot.style.top = `${from.top + from.height / 2 - 8}px`;
  document.body.append(dot);
  const dx = to.left + Math.min(to.width / 2, 120) - (from.left + from.width / 2), dy = to.top + Math.min(to.height / 2, 30) - (from.top + from.height / 2);
  const flight = dot.animate([{ transform: 'translate(0, 0) scale(1)', opacity: 1 }, { transform: `translate(${dx * .45}px, ${dy * .35 - 46}px) scale(1.25)`, opacity: 1, offset: .45 }, { transform: `translate(${dx}px, ${dy}px) scale(.45)`, opacity: .15 }], { duration: 460, easing: 'cubic-bezier(.4, 0, .3, 1)' });
  const done = () => { dot.remove(); document.querySelector('.mobile-bag .btn')?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.04)' }, { transform: 'scale(1)' }], { duration: 240, easing: 'ease-out' }); };
  flight.finished.then(done, done);
}
const clean = value => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/['’‘`.]/g, '').toLowerCase().trim();
// Times read in the bar's own time zone, whatever the device is set to.
const timestamp = value => {
  if (!value) return 'never';
  const options = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
  try { return new Date(value).toLocaleString(undefined, { ...options, timeZone: state.config?.timeZone }); } catch { return new Date(value).toLocaleString(undefined, options); }
};
const count = (quantity, noun) => `${quantity} ${noun}${quantity === 1 ? '' : 's'}`;
const basketDefault = { items: [], tipBps: 2000, firstName: '', lastName: '', pending: null };
const defaultTipBps = basketDefault.tipBps;
const content = $('#content');
const dialog = $('#dialog');
const scanner = $('#scanner');

const symbols = {
  scan: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3M4 12h16"/>',
  faceid: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/><path d="M9 9v1.5M15 9v1.5M12 9v4h-1M9.5 16a3.5 3.5 0 0 0 5 0"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4.5 4.5"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[name]}</svg>`;
const option = (label, action, value = '', { className = '', disabled = false, pressed, ariaLabel } = {}) =>
  `<button type="button" class="${className}" data-action="${action}" data-value="${escape(value)}"${disabled ? ' disabled' : ''}${pressed === undefined ? '' : ` aria-pressed="${pressed}"`}${ariaLabel ? ` aria-label="${escape(ariaLabel)}"` : ''}>${label}</button>`;
const empty = (heading, note, action = '') => `<div class="empty"><strong>${heading}</strong><p>${note}</p>${action}</div>`;
const chip = (label, type = '') => `<span class="chip${type ? ` chip-${type}` : ''}">${escape(label)}</span>`;
const prohibited = () => !state.online || !state.revalidated || !state.session || state.sessionExpired || state.busy;
// Hosted: one saved session per account, venue and role, so a shared device never reuses someone else's. Local: as before.
// Demo mode: every view without an account, in the server's separate simulated demo world. Kept for this tab only.
const demoStored = () => { try { return sessionStorage.getItem('rounds:demo') === 'on'; } catch { return false; } };
const hosted = () => Boolean(state.account?.required) && !state.demo;
// Everything saved on the device is per bar: a session, a menu, a basket or a pending payment never follows the guest
// or the bartender to another bar.
const sessionKey = (role = state.role, staff = state.staff) => state.demo ? `demo-session:${state.venueId}:${role}${role === 'bartender' ? `:${staff}` : ''}` : hosted()
  ? `session:${state.account.userId}:${state.venueId}:${role}` : `session:${state.venueId}:${role}${role === 'bartender' ? `:${staff}` : ''}`;
const catalogKey = () => `${state.demo ? 'demo-' : ''}catalog:${state.venueId}${state.role === 'customer' ? '' : ':staff'}`;
// The bars come from the server (src/venues.mjs); the first is the default where no bar was picked.
// Offline (no bar list from the server) it is the bar this device last opened, so a reload reopens it with its saved work.
const firstBar = () => Object.keys(state.options?.venues ?? {})[0] ?? remembered('last-venue', null);
const barName = () => state.options?.venues?.[state.venueId] ?? 'this bar';
// Roles this account may open at this venue. The server enforces the same rule; this only hides what would be refused.
function allowedRoles() {
  if (!hosted()) return Object.keys(roles);
  const role = state.account.roles?.[state.venueId];
  return role === 'manager' ? ['customer', 'bartender', 'manager'] : role === 'bartender' ? ['customer', 'bartender'] : ['customer'];
}
function remembered(key, fallback) {
  try { return localStorage.getItem(`rounds:${key}`) ?? fallback; } catch { return fallback; }
}
function remember(key, value) {
  try { if (value === null) localStorage.removeItem(`rounds:${key}`); else localStorage.setItem(`rounds:${key}`, value); } catch { /* Optional. */ }
}
const accountKey = (purpose, actor = state.session?.actor) => `${purpose}:${actor?.venueId}:${actor?.role}:${actor?.id}`;
const normalizedBasket = previous => ({ ...basketDefault, ...previous });

function preference(key, fallback) {
  try { return sessionStorage.getItem(`rounds:${key}`) ?? fallback; } catch { return fallback; }
}

function savePreference(key, value) {
  try { sessionStorage.setItem(`rounds:${key}`, value); } catch { /* Tab preferences are optional. */ }
}

const initialRole = preference('role', 'customer');
const state = {
  role: Object.hasOwn(roles, initialRole) ? initialRole : 'customer',
  staff: preference('staff', 'bartender-a') === 'bartender-b' ? 'bartender-b' : 'bartender-a',
  online: navigator.onLine, revalidated: false,
  session: null, sessionExpired: false, loading: true, busy: false, durable: false,
  menu: [], config: null, orders: [], dashboard: null, basket: { ...basketDefault },
  // Managers: orders older than tonight's list, loaded on request (olderBefore: undefined not asked, null no more, else a page cursor).
  olderOrders: [], olderBefore: undefined,
  account: null, signIn: false, signInError: '', signInName: '', signUp: false, options: null, invite: null,
  // Email links: authMode 'forgot' or 'reset' swaps the sign-in form; authNotice is a success line on the sign-in screen.
  authMode: null, authNotice: '', forgotSent: null, resetToken: null, verifyToken: null,
  venueId: remembered('venue', null) ?? preference('venue', null), bars: [], pickBar: false, barSearch: '', rememberBar: true,
  directory: [], staffAdmin: null, inviteLink: null, venueQr: '', spotQr: null,
  customerView: 'menu', managerView: 'overview', guest: null, guestResults: null, guestQuery: '', remakes: [], comp: null, expanded: new Set(), barView: null, makeBy: null, flashTicket: '', grants: {}, historyScope: 'mine', ticketMore: '', category: 'Popular', search: '',
  lookup: '', scanToken: '', scanOrder: '', pendingClaim: '', currentOrder: '', qrUrls: new Map(), refunds: {},
  tabs: [], openTab: '', tabLookup: '', tabDrinkSearch: '', tabOrderSearch: '', tabChecked: new Set(), pushKey: null, spot: null,
  bridge: null, menuSource: null, sourceSearch: '', closeouts: null, closeoutDraft: null, closeoutDate: '', simulatedEntry: 'none',
};

class ApiError extends Error {
  constructor(status, error, message) {
    super(error?.message ?? message ?? 'The server response could not be confirmed.');
    this.name = 'ApiError';
    this.status = status;
    this.code = error?.code;
  }
}

// Polled reads that rarely change (the menu) are asked for with the ETag of the copy already here; on 304 that copy is
// used again instead of downloading it every few seconds. One copy per path and session token.
const conditionalCopies = new Map();
async function request(path, { method = 'GET', body, token = state.session?.token, format = 'json', conditional = false } = {}) {
  const headers = { Accept: format === 'blob' ? 'image/svg+xml' : 'application/json' };
  if (token) headers['X-Rounds-Session'] = token;
  // The bar this page is showing. The server refuses a session for any other bar, so a page and a session that disagree
  // (a bar switch mid-request, a stale tab) can never order, claim or charge at the wrong bar.
  if (token && state.venueId) headers['X-Rounds-Venue'] = state.venueId;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const copyKey = `${path} ${token ?? ''}`;
  const copy = conditional ? conditionalCopies.get(copyKey) : null;
  if (copy) headers['If-None-Match'] = copy.tag;
  let response;
  try {
    response = await fetch(`/api${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers, cache: 'no-store', signal: AbortSignal.timeout(8000) });
  } catch (error) {
    reportError('request', `${method} ${reportPath(path)} did not reach the server${error?.name === 'TimeoutError' ? ' (timed out)' : ''}`, { status: 0 });
    throw new ApiError(0, null, 'Connection unavailable. The request outcome could not be confirmed.');
  }
  if (copy && response.status === 304) return structuredClone(copy.data);
  if (format === 'blob' && response.ok) return response.blob();
  const payload = await response.json().catch(() => null);
  if (response.status >= 500) reportError('request', `${method} ${reportPath(path)} answered ${response.status}${payload?.error?.code ? ` ${payload.error.code}` : ''}`, { status: response.status, requestId: payload?.error?.requestId });
  if (payload?.error?.code === 'WRONG_BAR') wrongBar();
  if (!response.ok || !payload || !Object.hasOwn(payload, 'data')) throw new ApiError(response.status, payload?.error);
  if (conditional) {
    const tag = response.headers.get('ETag');
    conditionalCopies.delete(copyKey);
    if (tag) {
      if (conditionalCopies.size >= 4) conditionalCopies.delete(conditionalCopies.keys().next().value);
      conditionalCopies.set(copyKey, { tag, data: structuredClone(payload.data) });
    }
  }
  return payload.data;
}

// The server said this page's session is for a different bar than the one on screen (layer 2 of the multi-bar safety
// design). Nothing was done. Drop that session and reopen this bar's workspace, a couple of times at most per load.
let wrongBarResets = 0;
function wrongBar() {
  reportError('check', `wrong bar: a session for another bar was refused at ${state.venueId}`);
  if (++wrongBarResets > 2) return;
  const key = sessionKey();
  state.session = null;
  write(key, null).finally(() => loadWorkspace());
}

let toastTimer;
// Browsers only play sound and vibrate after the person has touched the page, so the first tap unlocks audio.
// iPhone Safari has no vibration API; there the sound carries the signal.
let audio = null;
function unlockAudio() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* No Web Audio here: the visible message still shows. */ }
}
document.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
document.addEventListener('keydown', unlockAudio, { capture: true });

// One cue per moment that matters at the bar: a native haptic in the iPhone app (navigator.vibrate on Android browsers) and a
// short tone. Bars are loud and hands are full, so the phone confirms without being looked at
// (docs/superpowers/specs/2026-12-10-iphone-native-features-design.md). Tones can be turned off per device in Account.
const cues = {
  // Bartender
  // A read: two glasses touching (owner, 2026-12-11), on the bar's phone and, when it's claimed, on the guest's.
  scan: { haptic: ['impact', 'HEAVY'], vibrate: [35, 45, 35], notes: [], clink: true },
  'scan-miss': { haptic: ['notification', 'WARNING'], vibrate: [40, 60, 40], notes: [330], hold: 0.26 },
  captured: { haptic: ['notification', 'SUCCESS'], vibrate: [60, 50, 60], notes: [660, 880, 1320] },
  'capture-failed': { haptic: ['notification', 'ERROR'], vibrate: [120, 80, 120], notes: [520, 330], hold: 0.2 },
  'new-order': { haptic: ['impact', 'MEDIUM'], vibrate: 40, notes: [1046] },
  tick: { haptic: ['selection'], vibrate: 10, notes: [] },
  // Guest
  // "Being made" and "ready" feel different (user, 2026-12-11): a quick double tap and the clink when a bartender takes the
  // round; a strong success buzz, two heavy thumps and a rising bell when it's ready.
  claimed: { haptic: ['impact', 'MEDIUM'], again: [140], vibrate: [40, 120, 40], notes: [], clink: true },
  ready: { haptic: ['notification', 'SUCCESS'], again: [380, 640], then: ['impact', 'HEAVY'], vibrate: [250, 120, 250, 120, 500], notes: [784, 988, 1175, 1568] },
  served: { haptic: ['impact', 'LIGHT'], vibrate: 20, notes: [] },
  'tab-closed': { haptic: ['notification', 'SUCCESS'], vibrate: 60, notes: [880, 660] },
};
let lastCueAt = 0;
let lastNewOrderCue = 0;
const soundsOn = () => { try { return localStorage.getItem('rounds:sounds') !== 'off'; } catch { return true; } };

function nativeHaptic([kind, value]) {
  if (kind === 'impact') return native('Haptics', 'impact', { style: value });
  if (kind === 'selection') return native('Haptics', 'selectionStart').then(() => native('Haptics', 'selectionChanged')).then(() => native('Haptics', 'selectionEnd'));
  return native('Haptics', 'notification', { type: value });
}

function cue(name) {
  const spec = cues[name];
  if (!spec) return;
  lastCueAt = Date.now();
  if (nativeApp) {
    const failed = error => reportError('native', error, { where: 'haptics' });
    nativeHaptic(spec.haptic).catch(failed);
    for (const delay of [spec.again ?? []].flat()) setTimeout(() => nativeHaptic(spec.then ?? spec.haptic).catch(failed), delay);
  } else {
    try { navigator.vibrate?.(spec.vibrate); } catch { /* Vibration is optional. */ }
  }
  if ((!spec.notes.length && !spec.clink) || !soundsOn()) return;
  try {
    audio ??= new AudioContext();
    const start = audio.currentTime + 0.01;
    if (spec.clink) return clink(start);
    const hold = spec.hold ?? 0.16;
    spec.notes.forEach((frequency, index) => {
      const at = start + index * 0.09;
      const tone = audio.createOscillator();
      const level = audio.createGain();
      tone.type = 'sine';
      tone.frequency.value = frequency;
      level.gain.setValueAtTime(0.0001, at);
      level.gain.exponentialRampToValueAtTime(0.3, at + 0.01);
      level.gain.exponentialRampToValueAtTime(0.0001, at + hold);
      tone.connect(level).connect(audio.destination);
      tone.start(at);
      tone.stop(at + hold + 0.02);
    });
  } catch { /* Sound is optional. */ }
}

// A glass clink, made from sound rather than a file: a few bright, inharmonic partials that ring and fade, as glass does,
// then a softer second touch a moment later, slightly detuned, like two glasses meeting.
function clink(start) {
  const partials = [[2489, 0.2, 0.75], [3605, 0.14, 0.55], [5274, 0.09, 0.38], [6965, 0.05, 0.24]];
  for (const [delay, level, detune] of [[0, 1, 1], [0.075, 0.5, 1.012]]) {
    for (const [frequency, gain, ring] of partials) {
      const at = start + delay;
      const tone = audio.createOscillator();
      const volume = audio.createGain();
      tone.type = 'sine';
      tone.frequency.value = frequency * detune;
      volume.gain.setValueAtTime(0.0001, at);
      volume.gain.exponentialRampToValueAtTime(gain * level, at + 0.003);
      volume.gain.exponentialRampToValueAtTime(0.0001, at + ring);
      tone.connect(volume).connect(audio.destination);
      tone.start(at);
      tone.stop(at + ring + 0.02);
    }
  }
}

// ---- iPhone app extras (native only; a browser never calls these) -------------------------------------------------------
// The native side is ios-app/ios/App/App/CapacitorView.swift (RoundsDevice) and Capacitor's PushNotifications and App plugins.
// The website is updated separately from the app, so every call tolerates an older app without the plugin.

// The App Store rating prompt, once, after the guest's third round handed over. Apple decides whether it actually shows.
function countHandoffs(count) {
  if (!nativeApp) return;
  try {
    const total = Number(localStorage.getItem('rounds:handoffs') ?? 0) + count;
    localStorage.setItem('rounds:handoffs', String(total));
    if (total >= 3 && !localStorage.getItem('rounds:review-asked')) {
      localStorage.setItem('rounds:review-asked', String(Date.now()));
      setTimeout(() => native('RoundsDevice', 'requestReview').catch(() => {}), 2500);
    }
  } catch { /* No storage: no prompt. */ }
}

// Notifications in the app (APNs). Asked for at a moment that explains itself: after a guest's first checkout, or when staff
// open their workspace. Once allowed, the phone's address is bound to whoever is signed in now (re-sent after a role switch).
let appPush = { listening: false, token: null, boundTo: null };
async function enableAppPush({ ask = false } = {}) {
  if (!nativeApp || !state.session) return;
  try {
    const key = await request('/push/key');
    if (!key.app) return;
    let permission = await native('PushNotifications', 'checkPermissions');
    if (permission.receive !== 'granted' && ask && permission.receive !== 'denied') permission = await native('PushNotifications', 'requestPermissions');
    if (permission.receive !== 'granted') return;
    if (!appPush.listening) {
      appPush.listening = true;
      window.Capacitor.addListener('PushNotifications', 'registration', registration => bindAppPush(registration?.value));
      window.Capacitor.addListener('PushNotifications', 'registrationError', failure => reportError('native', failure?.error ?? 'Push registration failed', { where: 'push registration' }));
      window.Capacitor.addListener('PushNotifications', 'pushNotificationReceived', () => refresh({ forceRender: true }));
      window.Capacitor.addListener('PushNotifications', 'pushNotificationActionPerformed', action => openAppLink(action?.notification?.data?.url));
    }
    await native('PushNotifications', 'register');
  } catch (error) {
    // Notifications are optional; the screen still updates on its own. Server faults are reported by request().
    if (error?.name !== 'ApiError') reportError('native', error, { where: 'push registration' });
  }
}

async function bindAppPush(token) {
  if (typeof token !== 'string' || !/^[0-9a-fA-F]{64,200}$/.test(token) || !state.session) return;
  appPush.token = token;
  const who = `${state.session.actor?.id ?? ''}:${state.role}:${state.venueId ?? ''}`;
  if (appPush.boundTo === who) return;
  try { await request('/push/app', { method: 'POST', body: { token } }); appPush.boundTo = who; } catch { /* Tried again next time. */ }
}

// Before signing out in a browser: drop its Web Push subscription, so the next person on this device doesn't see this person's
// notices. The push service then refuses the old address and the server forgets it.
async function unsubscribeBrowserPush() {
  try {
    const registration = await navigator.serviceWorker?.getRegistration?.();
    const subscription = await registration?.pushManager?.getSubscription();
    await subscription?.unsubscribe();
  } catch { /* No subscription, or no service worker here. */ }
}

// Before signing out: this phone stops getting this person's notices.
async function unbindAppPush() {
  if (!appPush.token) return;
  try { await request('/push/app/remove', { method: 'POST', body: { token: appPush.token } }); } catch { /* The next sign-in rebinds it anyway. */ }
  appPush.boundTo = null;
}

// Only pages of this site: a notification or link can never send the app elsewhere.
function openAppLink(target) {
  if (typeof target !== 'string' || !target) return;
  let url;
  try { url = new URL(target, location.origin); } catch { return; }
  // Another site, or a path such as //elsewhere.example (or /\elsewhere.example) that reads as another host: ignored.
  if (url.origin !== location.origin || url.pathname.startsWith('//')) return;
  const next = url.pathname + url.search + url.hash;
  if (next === location.pathname + location.search + location.hash) return;
  // Only the #part differs (a notification's #orders or #tab): no reload happens, so read it here.
  if (url.pathname + url.search === location.pathname + location.search) {
    history.replaceState(null, '', next);
    takeLinks();
    render();
    return;
  }
  location.assign(url.href);
}

// Universal links: the bar's QR or a pickup link opened from the camera, Messages or Safari lands in the app.
if (nativeApp && window.Capacitor?.addListener) {
  try { window.Capacitor.addListener('App', 'appUrlOpen', event => openAppLink(event?.url)); } catch { /* Older app. */ }
  native('App', 'getLaunchUrl').then(launch => {
    const url = launch?.url;
    if (!url) return;
    try { if (sessionStorage.getItem('rounds:launch') === url) return; sessionStorage.setItem('rounds:launch', url); } catch { /* Opened once anyway. */ }
    openAppLink(url);
  }).catch(() => {});
  // The icon's badge counts unseen notices; opening the app has seen them.
  const clearBadge = () => { if (!document.hidden) native('RoundsDevice', 'clearBadge').catch(() => {}); };
  clearBadge();
  document.addEventListener('visibilitychange', clearBadge);
}

// The phone as a sign: full brightness while the pickup QR or hand-off screen shows (back to the person's own level after),
// and no sleeping on it or on the bartender's board. Sent only when it changes.
const deviceState = { bright: false, awake: false };
function syncDevice(wantBright, wantAwake) {
  if (!nativeApp) return;
  if (wantBright !== deviceState.bright) { deviceState.bright = wantBright; native('RoundsDevice', 'brightness', { on: wantBright }).catch(() => {}); }
  if (wantAwake !== deviceState.awake) { deviceState.awake = wantAwake; native('RoundsDevice', 'keepAwake', { on: wantAwake }).catch(() => {}); }
}

function toast(message, type = '', action = null) {
  // The scanner covers the page: a message while it's open is shown over the camera as well.
  if (scanner?.open && message) setScanNote(message, type, 4000);
  const element = $('#toast');
  element.className = `toast${type ? ` toast-${type}` : ''}${action ? ' toast-has-action' : ''}`;
  // An action (Undo) is a real button on the message for five seconds; a plain message stays text.
  if (action) element.innerHTML = `<span>${escape(message)}</span>${option(action.label, action.action, action.value, { className: 'toast-action' })}`;
  else element.textContent = message;
  // A cue that just played already buzzed for this moment.
  if (message && Date.now() - lastCueAt > 700) haptic(type === 'error' ? 'ERROR' : type === 'warning' ? 'WARNING' : 'SUCCESS');
  clearTimeout(toastTimer);
  if (message) toastTimer = setTimeout(() => { element.textContent = ''; }, action ? 5000 : 4500);
}

function setConnection(online) {
  if (!online) state.revalidated = false;
  if (state.online === online) return false;
  state.online = online;
  return true;
}

function staffName(id) {
  if (!id) return id;
  const known = state.directory.find(person => person.id === id)?.name;
  if (known) return known;
  return id === 'bartender-a' ? 'Bartender A' : id === 'bartender-b' ? 'Bartender B' : hosted() ? 'Former staff' : id;
}

function selectRole(role) {
  if (state.accountPage && state.role === role) { state.accountPage = false; render(); return; }
  state.accountPage = false;
  if (!allowedRoles().includes(role) || state.role === role || state.busy) return;
  state.role = role;
  savePreference('role', role);
  loadWorkspace();
}

async function getSession(role, staff) {
  const key = sessionKey(role, staff);
  async function loadOrCreate() {
    const savedSession = await read(key);
    if (savedSession || !navigator.onLine) return savedSession;
    const body = hosted() ? { role, venueId: state.venueId } : role === 'bartender' ? { role, staffId: staff, venueId: state.venueId } : { role, venueId: state.venueId };
    const session = await request(state.demo ? '/demo/session' : '/session', { method: 'POST', body, token: null });
    await write(key, session);
    return session;
  }
  return navigator.locks?.request(`rounds:${key}`, loadOrCreate) ?? loadOrCreate();
}

// Clear before the first render. A failed optional poll must never fall back to a previous role's or bar's data.
function clearWorkspaceViews() {
  Object.assign(state, { menu: [], config: null, tabs: [], openTab: '', tabChecked: new Set(), tabOrderSearch: '', tabLookup: '',
    tabDrinkSearch: '', guest: null, guestResults: null, guestQuery: '', comp: null, remakes: [], grants: {}, refunds: {},
    olderOrders: [], olderBefore: undefined, menuSource: null, closeouts: null, closeoutDraft: null, staffAdmin: null,
    inviteLink: null, directory: [], squareConnection: null, venueQr: '', spotQr: null, bridge: null });
  for (const url of state.qrUrls.values()) URL.revokeObjectURL(url);
  state.qrUrls.clear();
}

let workspaceVersion = 0;
async function loadWorkspace() {
  const version = ++workspaceVersion;
  if (state.venueId) remember('last-venue', state.venueId);
  if (!allowedRoles().includes(state.role)) { state.role = 'customer'; savePreference('role', 'customer'); }
  const { role, staff } = state;
  state.loading = true;
  state.revalidated = false;
  state.session = null;
  state.sessionExpired = false;
  state.orders = [];
  state.basket = { ...basketDefault };
  state.dashboard = null;
  clearWorkspaceViews();
  state.lookup = '';
  state.scanToken = '';
  state.scanOrder = '';
  render();
  try {
    const key = sessionKey(role, staff);
    const [savedSession, menu] = await Promise.all([read(key), read(catalogKey())]);
    if (version !== workspaceVersion) return;
    // Another bar's menu is never shown here, not even for a moment while this bar's loads.
    if (menu) [state.menu, state.config] = [menu.items, menu.config];
    state.menuCached = Boolean(menu);
    state.session = savedSession;
    if (savedSession) await restoreWorkspace(version, savedSession.actor);
    if (version !== workspaceVersion) return;
    state.durable = await hasDurableStorage();
    if (!state.session && navigator.onLine) {
      const session = await getSession(role, staff);
      if (version !== workspaceVersion) return;
      state.session = session;
      if (session) await restoreWorkspace(version, session.actor);
    }
    if (version !== workspaceVersion) return;
    state.loading = false;
    render();
    if (role !== 'customer' && state.session) { loadDirectory(version); loadGrants(version); }
    await refresh({ quiet: false });
  } catch (error) {
    if (version !== workspaceVersion) return;
    if (state.demo && error.status === 401) return renewDemo();
    if (error.code === 'SIGN_IN_REQUIRED') { showSignIn('Your sign-in has ended. Sign in again.'); return forgetWorkspace(); }
    if (error.status === 0 || error.status >= 500) setConnection(false);
    state.loading = false;
    render();
    toast(error.message, 'warning');
  }
}

// What this bartender may do beyond the basics (set by a manager). The server checks every action; this only decides what
// to show.
async function loadGrants(version) {
  try {
    const grants = await request('/grants');
    if (version !== workspaceVersion) return;
    state.grants = grants && typeof grants === 'object' ? grants : {};
    render();
  } catch { if (version === workspaceVersion) state.grants = {}; }
}

// Staff names for transfers, tips and the event log.
async function loadDirectory(version) {
  try {
    const list = await request('/staff/directory');
    if (version !== workspaceVersion) return;
    state.directory = Array.isArray(list) ? list : [];
    render();
  } catch { /* Names fall back to the stored ids. */ }
}

const keepPickupQr = order => !order.closedAt && (!order.ownerId ||
  (order.fulfillment === 'ready' && order.payment.state === 'capture_confirmed'));

async function restoreWorkspace(version, actor) {
  const [orders, local] = await Promise.all([
    read(accountKey('orders', actor), []),
    read(accountKey(actor.role === 'customer' ? 'basket' : 'dashboard', actor)),
  ]);
  const refunds = actor.role !== 'customer' ? await read(accountKey('refunds', actor), {}) : {};
  if (version !== workspaceVersion) return;
  state.orders = orders;
  if (actor.role === 'customer') {
    state.basket = normalizedBasket(local);
    const saved = await read(accountKey('qr', actor), {});
    if (version !== workspaceVersion) return;
    for (const [id, svg] of Object.entries(saved ?? {})) {
      if (!state.qrUrls.has(id) && typeof svg === 'string' && orders.some(order => order.id === id && keepPickupQr(order))) {
        state.qrUrls.set(id, URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })));
      }
    }
  }
  state.refunds = refunds;
  if (actor.role === 'manager') state.dashboard = local;
}

const activeRefreshes = new Set();
// A redraw replaces every button and field. One that lands between finger-down and finger-up loses the tap, and one
// that lands while a field is being typed in can put the caret in the wrong place (an email field's selection cannot be
// read back, so "select all, then type" appended to the old text). Background refreshes wait for the finger to lift
// (at most 1.2 s) and for typing to pause (0.7 s), and never longer than 5 seconds in all.
let pressAt = 0;
let typeAt = 0;
let selfFocus = false;
let renderOwed = 0;
const pressing = () => Date.now() - pressAt < 1200;
const typing = () => Date.now() - typeAt < 700;
function flushOwed() {
  if (!renderOwed) return;
  if ((pressing() || typing()) && Date.now() - renderOwed < 5000) { setTimeout(flushOwed, 250); return; }
  renderOwed = 0;
  if (!state.busy) render();
}
function renderWhenFree() {
  if (!pressing() && !typing()) return render();
  if (!renderOwed) { renderOwed = Date.now(); setTimeout(flushOwed, 300); }
}
for (const type of ['keydown', 'input', 'select', 'focusin']) document.addEventListener(type, event => {
  if (!selfFocus && event.target?.matches?.('input, textarea, select')) typeAt = Date.now();
}, { capture: true, passive: true });
document.addEventListener('pointerdown', () => { pressAt = Date.now(); }, { capture: true, passive: true });
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pressAt = 0; if (renderOwed) setTimeout(flushOwed, 80); }, { capture: true, passive: true });

async function refresh({ quiet = true, forceRender = false } = {}) {
  const version = workspaceVersion;
  if (!navigator.onLine || activeRefreshes.has(version) || state.loading || state.sessionExpired || state.busy || state.signIn) return;
  if (!state.session) return loadWorkspace();
  activeRefreshes.add(version);
  const { token, actor } = state.session;
  let rerender = forceRender;
  try {
    // A failed settings fetch must never turn a real charge into a button labelled demo.
    if (!state.payOptions) {
      const options = await readPaymentOptions();
      if (version !== workspaceVersion) return;
      state.payOptions = options;
      demoLabels(false);
      checkNativeApplePay();
      rerender = true;
    }
    // A session selects both the bar and the public or staff menu, and scopes the cached ETag.
    const tasks = [request('/menu', { token, conditional: true }), request('/orders', { token }),
      request('/tabs', { token }).catch(() => state.tabs)];
    if (actor.role === 'manager') tasks.push(request('/dashboard', { token }));
    if (actor.role === 'bartender') tasks.push(request('/remakes', { token }).catch(() => state.remakes));
    if (actor.role === 'customer') tasks.push(request('/comp', { token }).catch(() => state.comp ?? null));
    const [catalog, orders, tabs, fourth] = await Promise.all(tasks);
    const dashboard = actor.role === 'manager' ? fourth : undefined;
    if (version !== workspaceVersion || state.busy) return;
    rerender = setConnection(true) || rerender;
    const changes = { menu: catalog.items, config: catalog.config, orders, tabs };
    // The guest hears about their tab closing when the bartender (or last call) closes it.
    if (actor.role === 'customer' && state.revalidated) {
      const closedNow = tabs.find(tab => tab.state === 'closed' && state.tabs.some(previous => previous.id === tab.id && previous.state === 'open'));
      if (closedNow) {
        cue('tab-closed');
        toast(closedNow.order?.paymentState === 'capture_confirmed' ? `Your tab is closed: ${money(closedNow.order.total)}.`
          : 'Your tab closed. Check the payment status on your tab.');
      }
    }
    if (dashboard) changes.dashboard = dashboard;
    if (actor.role === 'bartender' && Array.isArray(fourth)) changes.remakes = fourth;
    if (actor.role === 'customer') changes.comp = fourth ?? null;
    const needsUpdate = key => JSON.stringify(state[key]) !== JSON.stringify(changes[key]);
    const saves = [];
    if (!state.menuCached || needsUpdate('menu') || needsUpdate('config')) saves.push(write(catalogKey(), catalog));
    state.menuCached = true;
    if (needsUpdate('orders')) saves.push(write(accountKey('orders', actor), orders));
    if (dashboard && needsUpdate('dashboard')) saves.push(write(accountKey('dashboard', actor), dashboard));
    if (actor.role === 'customer') changes.basket = normalizedBasket(await read(accountKey('basket', actor)));
    if (actor.role === 'manager') changes.refunds = await read(accountKey('refunds', actor), {});
    if (version !== workspaceVersion || state.busy) return;
    rerender = Object.keys(changes).some(needsUpdate) || rerender;
    // The guest's phone answers the bartender taking the order, which follows the scan and the ID check.
    const claimed = actor.role === 'customer' && state.revalidated && orders.find(order => order.ownerId && state.orders.some(previous => previous.id === order.id && !previous.ownerId));
    if (claimed) {
      cue('claimed');
      toast(`${claimed.bartenderName ?? 'Your bartender'} is making your order.`);
    }
    // Then that the drinks are made, and that they were handed over.
    const became = (fulfillment) => orders.filter(order => order.fulfillment === fulfillment
      && state.orders.some(previous => previous.id === order.id && previous.fulfillment !== fulfillment));
    if (actor.role === 'customer' && state.revalidated) {
      const ready = became('ready');
      if (ready.length) { cue('ready'); toast(`Your drinks are ready. Show ${tag(ready[0])} at the bar.`); }
      const served = became('served');
      if (served.length) { cue('served'); countHandoffs(served.length); }
    }
    // A bartender hears a new order join the waiting list (at most every five seconds, only while the board is on screen).
    if (actor.role === 'bartender' && state.revalidated && !document.hidden) {
      const fresh = orders.filter(order => order.fulfillment === 'waiting' && !order.ownerId && !state.orders.some(previous => previous.id === order.id));
      if (fresh.length && Date.now() - lastNewOrderCue > 5000) { lastNewOrderCue = Date.now(); cue('new-order'); flashScreen('edge', colorClass(fresh[0])); }
    }
    // A manager's refund or cancel closes a round the bartender may be making: say so instead of letting the ticket vanish.
    // Compared with the last saved list, even after a failed poll or a reload, for rounds closed in the last half hour.
    if (actor.role === 'bartender') {
      const stopped = orders.filter(order => order.closedAt && order.fulfillment !== 'served' && Date.now() - order.closedAt < 30 * 60_000
        && state.orders.some(previous => previous.id === order.id && !previous.closedAt && previous.ownerId === actor.id));
      if (stopped.length) {
        const byManager = order => order.fulfillment === 'cancelled' || (order.payment.refunded ?? 0) > 0;
        const names = list => list.map(order => tag(order)).join(', ');
        const managed = stopped.filter(byManager);
        const lapsed = stopped.filter(order => !byManager(order));
        const lines = [
          managed.length ? `${names(managed)} ${managed.length === 1 ? 'was' : 'were'} closed by a manager (refund or cancel)` : '',
          lapsed.length ? `${names(lapsed)} closed because the payment did not complete` : '',
        ].filter(Boolean);
        toast(`Stop: ${lines.join('; ')}. Do not hand ${stopped.length === 1 ? 'it' : 'them'} off.`, 'warning');
      }
    }
    Object.assign(state, changes);
    await Promise.all(saves);
    if (version !== workspaceVersion) return;
    // In the app: staff are asked for notifications when their workspace opens; anyone who already allowed them is rebound.
    if (!state.revalidated) enableAppPush({ ask: actor.role !== 'customer' });
    rerender = !state.revalidated || rerender;
    state.revalidated = true;
    // The push key, once, for a guest's last-call reminder or a manager's alerts (null when the server sends no notifications).
    if (state.pushKey === null && ((actor.role === 'customer' && tabsOn()) || actor.role === 'manager')) {
      state.pushKey = false;
      request('/push/key', { token }).then(result => { state.pushKey = result.publicKey ?? false; if (state.customerView === 'tab' || actor.role === 'manager') render(); }).catch(() => { state.pushKey = null; });
    }
    if (actor.role === 'manager') loadRefundOrders(version);
    loadExtras();
    if (state.pendingClaim) await consumeClaimLink();
  } catch (error) {
    if (version !== workspaceVersion) return;
    state.revalidated = false;
    rerender = true;
    if (state.demo && error.status === 401) return renewDemo();
    if (error.code === 'SIGN_IN_REQUIRED') { showSignIn('Your sign-in has ended. Sign in again.'); return forgetWorkspace(); }
    if (error.status === 401) {
      state.sessionExpired = true;
      rerender = true;
    } else if (error.status === 0 || error.status >= 500) {
      rerender = setConnection(false) || rerender;
    }
    if (!quiet) toast(error.message, 'warning');
  } finally {
    activeRefreshes.delete(version);
    if (version === workspaceVersion && rerender && !state.busy) renderWhenFree();
  }
}

function openDialog(title, html, onSubmit, trigger = document.activeElement) {
  $('#dialog-title').textContent = title;
  const body = $('#dialog-content');
  body.innerHTML = html;
  const form = body.querySelector('form');
  if (form && onSubmit) form.addEventListener('submit', async event => {
    event.preventDefault();
    if (state.busy) return;
    await onSubmit(new FormData(form));
  });
  dialog.addEventListener('close', () => { if (trigger?.isConnected) trigger.focus(); }, { once: true });
  dialog.showModal();
}

function renderNotices() {
  const notices = [];
  if (state.sessionExpired) {
    const actions = option('Start a new demo session', 'new-session', '', { className: 'btn btn-small', disabled: !navigator.onLine });
    notices.push(`<div class="notice warning"><div><strong>Demo session expired</strong><p>Saved information is read-only. A new session has its own order history.</p></div>${actions}</div>`);
  } else if (!state.online) {
    notices.push(`<div class="notice warning"><div><strong>Connection unavailable</strong><p>Showing last saved information. Ordering and service actions are paused until the server reconnects.</p></div>${option('Reconnect', 'reconnect', '', { className: 'btn btn-small' })}</div>`);
  }
  if (state.online && state.session && !state.revalidated && !state.sessionExpired) notices.push('<div class="notice"><p>Checking current order ownership and payment status. Saved information is read-only.</p></div>');
  if (state.config?.paused && state.role === 'bartender') notices.push('<div class="notice warning"><div><strong>Claims are paused</strong><p>A manager paused intake. Finish the orders you already have; waiting orders can be claimed when intake resumes.</p></div></div>');
  if (state.config?.paused && state.role === 'customer') notices.push('<div class="notice warning"><div><strong>New orders are paused</strong><p>Orders a bartender has started will still be served. Waiting orders start when the bar resumes; until then they are only held, not charged.</p></div></div>');
  if (state.config?.rushMode && state.role === 'customer') notices.push('<div class="notice"><div><strong>Rush mode</strong><p>The bar is busy. Watch your order status before coming to the pickup point.</p></div></div>');
  $('#notices').innerHTML = notices.join('');
}

// A redraw replaces the screen's HTML, which would wipe what someone is typing (a staff list arriving
// mid-typing cleared the email field). Keep typed values unless the markup itself now asks for a new
// value, and drop them only after an action succeeds, so a successful form starts clean.
let dropTypedFields = false;
const typedFieldSelector = 'input[id]:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]):not([type=password]), textarea[id], select[id]';
const markupValue = field => field.tagName === 'SELECT' ? ([...field.options].find(choice => choice.defaultSelected) ?? field.options[0])?.value ?? '' : field.defaultValue;
function typedFields() {
  if (dropTypedFields) { dropTypedFields = false; return []; }
  return [...content.querySelectorAll(typedFieldSelector)].filter(field => field.value !== markupValue(field)).map(field => [field.id, field.value, markupValue(field)]);
}
function restoreTypedFields(fields) {
  for (const [id, value, before] of fields) {
    const field = document.getElementById(id);
    if (field?.matches(typedFieldSelector) && content.contains(field) && markupValue(field) === before && field.value === before) field.value = value;
  }
}

function render() {
  const barMode = state.role === 'bartender' && !state.pickBar && !state.signIn && !state.accountPage;
  document.body.classList.toggle('bar-mode', barMode);
  // Shift mode: on a phone the logo row steps aside while the board is up; a signed-in bartender loses the role tabs too.
  const shift = barMode && !barWide();
  if (!shift) state.shiftMenu = false;
  document.body.classList.toggle('on-shift', shift && !state.shiftMenu);
  document.body.classList.toggle('shift-bare', shift && !state.shiftMenu && hosted());
  const typed = typedFields();
  const focus = document.activeElement;
  const focusId = focus?.id;
  const focusAction = focus?.dataset.action;
  const focusValue = focus?.dataset.value;
  const previousPosition = focus instanceof HTMLInputElement && ['text', 'search'].includes(focus.type) ? [focus.selectionStart, focus.selectionEnd] : null;
  $('#account').innerHTML = state.demo && !state.signIn ? option('Exit demo', 'exit-demo', '', { className: 'btn btn-small btn-quiet' })
    : state.account?.username && !state.signIn ? `${hosted() ? option(`<span class="account-avatar" aria-hidden="true" data-initials="${escape(initials(state.account.name))}"></span><span class="account-name">${escape(state.account.name)}</span>`, 'open-account', '', { className: `account-button${state.accountPage ? ' current' : ''}`, ariaLabel: `Account settings for ${state.account.name}` }) : ''}${option('Sign out', 'sign-out', '', { className: 'btn btn-small btn-quiet' })}` : '';
  if (state.pickBar) {
    $('#roles').innerHTML = '';
    $('#notices').innerHTML = '';
    content.innerHTML = barPicker();
    if (!focus || !focus.isConnected || focus === document.body) autoFocus('#bar-search');
    return;
  }
  if (state.signIn) {
    $('#roles').innerHTML = '';
    $('#notices').innerHTML = '';
    content.innerHTML = signInScreen();
    if (!focus || !focus.isConnected || focus === document.body) autoFocus(state.authMode === 'forgot' ? '#forgot-email' : state.authMode === 'reset' ? '#reset-password' : state.signInName ? '#sign-in-password' : '#sign-in-username');
    return;
  }
  $('#roles').innerHTML = Object.entries(roles).filter(([key]) => allowedRoles().includes(key)).map(([key, label]) => option(label, 'role', key, { className: `role-button${state.role === key && !state.accountPage ? ' current' : ''}`, disabled: state.busy, pressed: state.role === key && !state.accountPage })).join('');
  if (state.accountPage && state.account) {
    $('#notices').innerHTML = '';
    content.innerHTML = accountPage();
    restoreTypedFields(typed);
    return;
  }
  renderNotices();
  if (state.loading) content.innerHTML = '<div class="empty loading" role="status">Loading the workspace…</div>';
  else if (state.role === 'customer' && state.customerView === 'checkout' && content.querySelector('.checkout-page') && refreshCheckout()) { /* partial */ }
  else if (state.role === 'customer') content.innerHTML = customerWorkspace();
  else if (state.role === 'bartender') content.innerHTML = bartenderWorkspace();
  else content.innerHTML = managerWorkspace();
  restoreTypedFields(typed);
  syncWakeLock();
  if (!dialog.open && focus && !focus.isConnected) {
    const replacement = focusId ? document.getElementById(focusId) : [...document.querySelectorAll('[data-action]')].find(element => element.dataset.action === focusAction && element.dataset.value === focusValue && !element.disabled);
    if (replacement) {
      // Our own refocus is not the person typing.
      selfFocus = true;
      replacement.focus({ preventScroll: true });
      selfFocus = false;
      if (previousPosition && replacement instanceof HTMLInputElement) replacement.setSelectionRange(...previousPosition);
    }
  }
  if (!state.loading && state.role === 'customer' && state.customerView === 'orders') loadQr();
  if (!state.loading && state.role === 'customer' && state.customerView === 'tab') loadTabQr();
  redrawBatch();
}

// Sign-in and sign-up. The browser keeps only an HttpOnly cookie; "Remember me" makes it last 30 days.
// Google and Apple appear when the server has them set up; both bring the guest back here signed in.
const signInErrors = {
  cancelled: 'Sign-in was cancelled. Choose a way to sign in.',
  expired: 'That sign-in took too long or was opened in another browser. Try again.',
  failed: 'That sign-in could not be confirmed. Try again or use email.',
};
function signInScreen() {
  if (state.authMode === 'forgot') return forgotScreen();
  if (state.authMode === 'reset') return resetScreen();
  const options = state.options ?? {};
  const venueName = options.venues?.[state.venueId];
  const signUp = state.signUp && options.signUp;
  const providers = nativeApp ? [
    options.appleNative && `<button type="button" class="btn provider-button wide" data-provider="apple" data-action="apple-native" data-value="${signUp ? 1 : 0}">${appleMark}<span>Continue with Apple</span></button>`,
  ].filter(Boolean).join('') : [
    options.google && `<a class="btn provider-button wide" data-provider="google" href="/auth/google/start?remember=${signUp ? 1 : 0}">${googleMark}<span>Continue with Google</span></a>`,
    options.apple && `<a class="btn provider-button wide" data-provider="apple" href="/auth/apple/start?remember=${signUp ? 1 : 0}">${appleMark}<span>Continue with Apple</span></a>`,
  ].filter(Boolean).join('');
  const fields = signUp
    ? `<div class="field"><label for="sign-up-name">Your name</label><input id="sign-up-name" name="name" autocomplete="name" required maxlength="60"></div>
      <div class="field"><label for="sign-in-username">Email</label><input id="sign-in-username" name="username" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" required value="${escape(state.signInName)}"></div>
      <div class="field"><label for="sign-in-password">Password</label><input id="sign-in-password" name="password" type="password" autocomplete="new-password" minlength="8" required><p class="field-hint">At least 8 characters.</p></div>
      <label class="check-field"><input type="checkbox" name="adult" id="sign-up-adult" required><span>I’m 21 or older. Bartenders check ID at pickup.</span></label>`
    : `<div class="field"><label for="sign-in-username">Email or username</label><input id="sign-in-username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required value="${escape(state.signInName)}"></div>
      <div class="field"><label for="sign-in-password">Password</label><input id="sign-in-password" name="password" type="password" autocomplete="current-password" required></div>`;
  const switcher = options.signUp
    ? `<p class="sign-in-switch">${signUp ? 'Already have an account?' : 'New to Rounds?'} ${option(signUp ? 'Sign in' : 'Create an account', 'sign-up-mode', signUp ? 'off' : 'on', { className: 'link-button' })}</p>` : '';
  return `<section class="sign-in" aria-labelledby="sign-in-title">
    ${venueName ? `<p class="sign-in-venue">Ordering at <strong>${escape(venueName)}</strong> ${option('Change', 'change-bar', '', { className: 'link-button' })}</p>` : ''}
    <h1 id="sign-in-title">${signUp ? 'Create your Rounds account' : 'Sign in to Rounds'}</h1>
    ${state.invite ? '<p class="notice sign-in-invite">You have a staff invite. Sign in or create an account to join the team.</p>' : ''}
    ${state.verifyToken ? '<p class="notice sign-in-invite">Sign in to finish confirming your email.</p>' : ''}
    ${state.authNotice ? `<p class="notice sign-in-done" role="status">${escape(state.authNotice)}</p>` : ''}
    <p class="sign-in-note">${!state.payOptions ? 'Checking payment mode.' : squareOn() ? payNote() : 'Simulated payments and POS. No real charges.'}</p>
    ${demoButton()}
    ${!signUp && options.passkeys && passkeysReady() ? `<div class="provider-list">${option(`${icon('faceid')}<span>Sign in with ${faceIdName()}</span>`, 'passkey-sign-in', '', { className: 'btn provider-button passkey-button wide', disabled: state.busy })}</div>` : ''}
    ${providers ? `<div class="provider-list">${providers}</div><p class="or-divider"><span>or use email</span></p>` : ''}
    <form id="sign-in-form" class="sign-in-form" novalidate data-mode="${signUp ? 'sign-up' : 'sign-in'}">
      ${fields}
      <label class="check-field"><input type="checkbox" name="remember" id="sign-in-remember"${signUp ? ' checked' : ''}><span>Remember me on this device</span></label>
      ${state.signInError ? `<p class="form-error" role="alert">${escape(state.signInError)}</p>` : ''}
      <button class="btn btn-primary wide" type="submit"${state.busy ? ' disabled' : ''}>${signUp ? 'Create account' : 'Sign in'}</button>
      ${!signUp && options.signUp ? `<p class="forgot-row">${option('Forgot password?', 'auth-mode', 'forgot', { className: 'link-button' })}</p>` : ''}
    </form>
    ${switcher}
    ${signUp ? '<p class="sign-in-note staff-hint">Work at a bar on Rounds? Create your account here, then ask the owner to add you to the staff.</p>' : ''}
  </section>`;
}

// Forgot password: the server answers the same whether or not an account uses the email.
function forgotScreen() {
  const sent = state.forgotSent;
  const typed = /@/.test(state.signInName) ? state.signInName : '';
  const body = sent
    ? `<p class="notice sign-in-done" role="status">${escape(sent.message)}</p>
      ${sent.outbox ? `<div class="dev-outbox"><p class="sign-in-note">Local test server: no email leaves this computer. Read it in the local outbox.</p>${option('Open local outbox', 'open-outbox', '', { className: 'btn wide' })}</div>` : ''}
      <p class="sign-in-switch">${option('Send another link', 'auth-mode', 'forgot', { className: 'link-button' })}</p>`
    : `<p class="sign-in-note">Enter the email you use for Rounds. We will send a link to choose a new password.</p>
      <form id="forgot-form" class="sign-in-form" novalidate>
        <div class="field"><label for="forgot-email">Email</label><input id="forgot-email" name="email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" required value="${escape(typed)}"></div>
        ${state.signInError ? `<p class="form-error" role="alert">${escape(state.signInError)}</p>` : ''}
        <button class="btn btn-primary wide" type="submit"${state.busy ? ' disabled' : ''}>Send reset link</button>
      </form>`;
  return `<section class="sign-in" aria-labelledby="sign-in-title">
    <h1 id="sign-in-title">Reset your password</h1>
    ${body}
    <p class="sign-in-switch">${option('Back to sign in', 'auth-mode', '', { className: 'link-button' })}</p>
  </section>`;
}

function resetScreen() {
  return `<section class="sign-in" aria-labelledby="sign-in-title">
    <h1 id="sign-in-title">Choose a new password</h1>
    <p class="sign-in-note">Every device signed in to this account will be signed out.</p>
    <form id="reset-form" class="sign-in-form" novalidate>
      <div class="field"><label for="reset-password">New password</label><input id="reset-password" name="password" type="password" autocomplete="new-password" minlength="8" required><p class="field-hint">At least 8 characters.</p></div>
      ${state.signInError ? `<p class="form-error" role="alert">${escape(state.signInError)}</p>` : ''}
      <button class="btn btn-primary wide" type="submit"${state.busy ? ' disabled' : ''}>Save new password</button>
    </form>
    <p class="sign-in-switch">${option('Ask for a new link', 'auth-mode', 'forgot', { className: 'link-button' })} · ${option('Back to sign in', 'auth-mode', '', { className: 'link-button' })}</p>
  </section>`;
}

function setAuthMode(mode) {
  Object.assign(state, { authMode: mode || null, signInError: '', authNotice: '', forgotSent: null, signUp: false });
  if (mode !== 'reset') state.resetToken = null;
  render();
}

async function sendForgot(form) {
  const email = String(new FormData(form).get('email') ?? '').trim();
  state.signInName = email;
  state.busy = true;
  render();
  try {
    state.forgotSent = await request('/password/forgot', { method: 'POST', token: null, body: { email } });
    state.signInError = '';
  } catch (error) {
    state.signInError = error.message;
  }
  state.busy = false;
  render();
}

async function sendReset(form) {
  const password = String(new FormData(form).get('password') ?? '');
  state.busy = true;
  render();
  try {
    const done = await request('/password/reset', { method: 'POST', token: null, body: { token: state.resetToken, password } });
    Object.assign(state, { authMode: null, resetToken: null, signInName: done.email, signUp: false });
    showSignIn();
    state.authNotice = 'Password changed. Every device was signed out. Sign in with your new password.';
    render();
  } catch (error) {
    Object.assign(state, { busy: false, signInError: error.message });
    render();
  }
}

// Local test server only: the emails Rounds would have sent, with their links.
async function openOutbox() {
  let outbox;
  try { outbox = await request('/dev/outbox', { token: null }); } catch (error) { return toast(error.message, 'warning'); }
  const own = link => typeof link === 'string' && link.startsWith(`${location.origin}/#`);
  const rows = outbox.messages.map(message => `<li class="outbox-item"><p><strong>${escape(message.subject)}</strong></p><p class="muted">To ${escape(message.to)}, ${escape(new Date(message.sentAt).toLocaleTimeString())}</p>
    ${message.links.filter(own).map(link => `<a class="btn btn-small outbox-link" href="${escape(link)}">Open the link in this email</a>`).join('')}</li>`).join('');
  openDialog('Local outbox', `<p class="fine-print">${escape(outbox.note)}</p>${rows ? `<ul class="outbox-list">${rows}</ul>` : '<p>No emails yet.</p>'}`);
}

// Links from Rounds emails: #reset=<token> opens the new-password form; #verify=<token> confirms the email once the
// browser is signed in to that account. Each is taken out of the address bar at once.
function takeAccountLinks() {
  const match = /^#(reset|verify)=([A-Za-z0-9_-]{1,64})$/.exec(location.hash);
  if (!match) return null;
  history.replaceState(null, '', location.pathname + location.search);
  if (dialog.open) dialog.close();
  const [, kind, value] = match;
  if (kind === 'reset') Object.assign(state, { resetToken: value, authMode: 'reset', signInError: '', authNotice: '', forgotSent: null });
  else {
    state.verifyToken = value;
    try { sessionStorage.setItem('rounds:verify', value); } catch { /* Kept in memory instead. */ }
  }
  return kind;
}

async function confirmEmailLink() {
  try { state.verifyToken ??= sessionStorage.getItem('rounds:verify'); } catch { /* Kept in memory instead. */ }
  if (!state.verifyToken || !hosted()) return;
  const token = state.verifyToken;
  state.verifyToken = null;
  try { sessionStorage.removeItem('rounds:verify'); } catch { /* Nothing stored. */ }
  try {
    state.account = await request('/account/verify-email', { method: 'POST', token: null, body: { token } });
    toast('Your email is confirmed.');
  } catch (error) {
    toast(error.message, 'warning');
  }
}

// Back from Square's approval page: #square=<result>. Shown once, then taken out of the address bar.
const squareResults = {
  connected: ['Square is connected. Guests now pay the bar directly.', ''],
  denied: ['Square wasn’t connected: the request was declined in Square.', 'warning'],
  invalid_state: ['That Square link expired. Start again from Card payments.', 'warning'],
  money_in_flight: ['Finish open tabs and pending payments before switching Square accounts.', 'warning'],
  wrong_manager: ['Sign in as the manager who started connecting Square, then try again.', 'warning'],
  no_card_location: ['That Square account has no active US location that can take cards.', 'warning'],
};
function takeSquareResult() {
  const match = /^#square=([a-z_]{1,40})$/.exec(location.hash);
  if (!match) return;
  history.replaceState(null, '', location.pathname + location.search);
  const [message, type] = squareResults[match[1]] ?? ['Square didn’t finish connecting. Try again.', 'warning'];
  state.squareConnection = null;
  state.managerView = 'staff';
  setTimeout(() => toast(message, type), 0);
}

// An emailed link opened in a tab that already has Rounds open.
function accountLinkArrived() {
  const kind = takeAccountLinks();
  if (kind === 'reset') showSignIn();
  else if (kind === 'verify') {
    if (hosted() && !state.signIn) confirmEmailLink().then(render);
    else render();
  }
}

function demoButton() {
  if (!state.options?.demo) return '';
  return `<div class="demo-offer">${option('Try demo mode', 'start-demo', '', { className: 'btn wide demo-button' })}
    <p class="sign-in-note">No account needed. Try the guest, bartender and manager views. Demo orders are pretend: no card, no charge.</p></div>`;
}

// Official-style marks for the sign-in buttons (Google's four-colour G, Apple's apple in the button's text colour).
const googleMark = '<svg class="provider-mark" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
const appleMark = '<svg class="provider-mark" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>';

// Where are you drinking? Bars on Rounds open the app; the rest of Boston is listed, greyed out, for later.
function barPicker() {
  const term = clean(state.barSearch);
  const bars = state.bars.filter(bar => !term || clean(`${bar.name} ${bar.neighborhood}`).includes(term));
  const open = bars.filter(bar => bar.onRounds);
  const later = bars.filter(bar => !bar.onRounds);
  const row = bar => bar.onRounds
    ? `<li>${option(`<span class="bar-name">${escape(bar.name)}</span><span class="bar-hood">${escape(bar.fictional ? `${bar.neighborhood} · sample bar` : bar.neighborhood)}</span>`, 'pick-bar', bar.id, { className: `bar-option${bar.id === state.venueId ? ' selected' : ''}` })}</li>`
    : `<li><div class="bar-option is-off" aria-disabled="true"><span class="bar-name">${escape(bar.name)}</span><span class="bar-hood">${escape(bar.neighborhood)}</span><span class="bar-later">Not on Rounds yet</span></div></li>`;
  return `<section class="bar-picker" aria-labelledby="bar-picker-title">
    <h1 id="bar-picker-title">Where are you drinking?</h1>
    <p class="sign-in-note">Pick your bar to see its menu.</p>
    ${demoButton()}
    <div class="field"><label for="bar-search" class="sr-only">Search bars</label><input id="bar-search" type="search" placeholder="Search bars or neighborhoods" autocomplete="off" value="${escape(state.barSearch)}"></div>
    <label class="check-field"><input type="checkbox" id="remember-bar"${state.rememberBar ? ' checked' : ''}><span>Remember this bar on this device</span></label>
    ${open.length ? `<h2 class="bar-group">On Rounds</h2><ul class="bar-list">${open.map(row).join('')}</ul>` : ''}
    ${later.length ? `<h2 class="bar-group">More Boston bars, coming soon</h2><ul class="bar-list">${later.map(row).join('')}</ul>` : ''}
    ${!bars.length ? empty('No bars match', 'Try another name or neighborhood.') : ''}
  </section>`;
}

function pickBar(id) {
  const bar = state.bars.find(entry => entry.id === id && entry.onRounds);
  if (!bar) return;
  state.venueId = id;
  // Remembered: kept on this device. Otherwise only for this browser tab.
  remember('venue', state.rememberBar ? id : null);
  savePreference('venue', id);
  state.pickBar = false;
  // Next the guest says how they're drinking tonight: rounds in the app, or a tab at the bar.
  state.chooseStart = true;
  state.customerView = 'menu';
  if (state.demo || state.account || !state.options?.required) loadWorkspace(); else start({ picked: true });
}

function showSignIn(message = '') {
  workspaceVersion += 1;
  Object.assign(state, { signIn: true, signInError: message, account: null, accountPage: false, loading: false, session: null, busy: false, directory: [], staffAdmin: null, inviteLink: null });
  render();
}

async function signIn(form) {
  const fields = new FormData(form);
  const signUp = form.dataset.mode === 'sign-up';
  state.signInName = String(fields.get('username') ?? '').trim();
  const remember = fields.get('remember') === 'on';
  const body = signUp
    ? { name: String(fields.get('name') ?? '').trim(), email: state.signInName, password: String(fields.get('password') ?? ''), remember, adult: fields.get('adult') === 'on' }
    : { username: state.signInName, password: String(fields.get('password') ?? ''), remember };
  state.busy = true;
  render();
  try {
    const account = await request(signUp ? '/signup' : '/login', { method: 'POST', token: null, body });
    Object.assign(state, { signIn: false, signInError: '', busy: false, signUp: false, authNotice: '', account });
    applyAccountSettings();
    if (signUp && state.options?.email) toast('Account created. We emailed you a link to confirm your address.');
    await acceptInvite();
    await confirmEmailLink();
    loadWorkspace();
  } catch (error) {
    showSignIn(error.message);
  }
}

// Service actions also depend on these labels. Never assume simulation or sandbox for an unrecognized response.
async function readPaymentOptions() {
  const options = await request('/payment-options', { token: null });
  const { provider, live, methods } = options ?? {};
  const valid = Array.isArray(methods) && (provider === 'simulator' ? !live && methods.includes('simulated')
    : ((provider === 'square_live' && live === true) || (provider === 'square_sandbox' && live === false))
      && options.applicationId && options.sdk && methods.includes('card'));
  if (!valid) throw new ApiError(503, null, 'Payment mode could not be verified. Checking again.');
  return options;
}

// The header pill and footer always say whether money is real: Live (real cards charged) or Sandbox (test cards only).
function showPaymentMode() {
  const pill = document.querySelector('.mode-pill');
  const foot = document.querySelector('.footer-mode');
  if (pill) { pill.textContent = liveOn() ? 'Live' : 'Sandbox'; pill.title = payNote(); pill.classList.toggle('is-live', liveOn()); }
  if (foot) foot.textContent = liveOn() ? 'Live payments through Square: real cards are charged.' : 'Square sandbox: test cards only, no real money. Simulated POS.';
}

function demoLabels(on) {
  const pill = document.querySelector('.mode-pill');
  const foot = document.querySelector('.footer-mode');
  if (on) {
    if (pill) { pill.textContent = 'Demo'; pill.title = 'Demo mode: pretend orders, no account, no real money'; }
    if (foot) foot.textContent = 'Demo mode: pretend orders and payments. Nothing here is real.';
  } else if (squareOn()) {
    showPaymentMode();
  } else {
    if (pill) { pill.textContent = 'Simulation'; pill.removeAttribute('title'); }
    if (foot) foot.textContent = 'Simulated payments and POS. No real charges.';
  }
}

// The server forgets demo sessions whenever it restarts (each deploy, and each wake from sleep on the free plan). A demo token
// it no longer knows is answered 401: start fresh demo sessions rather than showing sign-in, a few times at most per load.
let demoRenewals = 0;
async function renewDemo() {
  if (++demoRenewals > 3) { state.loading = false; render(); return toast('The demo couldn’t start. Reload the page to try again.', 'warning'); }
  await Promise.all(['customer', 'manager', 'bartender:bartender-a', 'bartender:bartender-b'].map(role => write(`demo-session:${state.venueId}:${role}`, null)));
  loadWorkspace();
}

function enterDemo() {
  workspaceVersion += 1;
  const first = !demoStored();
  try { sessionStorage.setItem('rounds:demo', 'on'); } catch { /* Lasts until reload. */ }
  Object.assign(state, { demo: true, chooseStart: first, customerView: 'menu', signIn: false, pickBar: false, accountPage: false, signInError: '', venueId: state.venueId ?? firstBar(), directory: [], staffAdmin: null, inviteLink: null,
    realPayOptions: state.realPayOptions ?? state.payOptions, payOptions: { provider: 'simulator', methods: ['simulated'] } });
  demoLabels(true);
  loadWorkspace();
}

function exitDemo() {
  try { sessionStorage.removeItem('rounds:demo'); } catch { /* Nothing stored. */ }
  workspaceVersion += 1;
  Object.assign(state, { demo: false, session: null, orders: [], dashboard: null, role: 'customer', payOptions: state.realPayOptions ?? state.payOptions, realPayOptions: null });
  state.venueId = remembered('venue', null);
  demoLabels(false);
  start({ fresh: true });
}

async function signOut() {
  await unbindAppPush();
  await unsubscribeBrowserPush();
  try { await request('/logout', { method: 'POST', body: {}, token: null }); } catch { /* The cookie expires on its own. */ }
  showSignIn();
  await forgetWorkspace({ preferences: true });
}

// Shared devices (security finding 14): on sign-out, and whenever the app finds itself signed out, forget the last person's
// workspace: sessions, orders, dashboards, QR codes and the cached menu. Only unfinished payment work stays (a checkout or a
// refund whose outcome is not known), cut down to what its retry needs, so the retry still reuses its original key.
// preferences: also this person's stored choices (role, tab view); the bar this device is at stays.
async function forgetWorkspace({ preferences = false } = {}) {
  basketDefault.tipBps = defaultTipBps;
  clearWorkspaceViews();
  Object.assign(state, { orders: [], dashboard: null, basket: { ...basketDefault }, refunds: {}, closeouts: null, closeoutDraft: null, menuSource: null });
  await forget((key, value) => {
    if (key.startsWith('basket:') && value?.pending) return { ...basketDefault, pending: value.pending };
    if (key.startsWith('refunds:') && value && Object.keys(value).length) return value;
    return undefined;
  }).catch(() => { /* Nothing stored, or storage is unavailable. */ });
  if (!preferences) return;
  for (const store of [() => localStorage, () => sessionStorage]) {
    try { for (const key of Object.keys(store())) if (key.startsWith('rounds:') && key !== 'rounds:venue') store().removeItem(key); } catch { /* Optional storage. */ }
  }
}

// Links into the app: #invite=<token> (a staff invite), #sign-in-error=<reason> (back from Google or Apple),
// ?venue=<id> (the QR at the bar). Each is taken out of the address bar once read.
function takeLinks() {
  const hash = location.hash;
  const params = new URLSearchParams(location.search);
  const venue = params.get('venue');
  let clean = false;
  if (hash.startsWith('#invite=')) {
    try { sessionStorage.setItem('rounds:invite', hash.slice(8)); } catch { state.invite = hash.slice(8); }
    clean = true;
  }
  // The last-call notification opens the guest's tab.
  if (hash === '#tab') { state.customerView = 'tab'; clean = true; }
  // Order notifications open the guest's orders.
  if (hash === '#orders') { state.customerView = 'orders'; clean = true; }
  if (hash.startsWith('#sign-in-error=')) { state.signInError = signInErrors[hash.slice(15)] ?? signInErrors.failed; clean = true; }
  // A seat or table code (manager → Preferences): opens straight on Start a tab, and the tab remembers the seat.
  // A seat belongs to one bar: it is kept with that bar's id and used only there, and a seat link that doesn't name its bar
  // is ignored rather than guessed (multi-bar safety design, layer 3).
  const spot = params.get('spot');
  if (spot !== null) {
    if (/^(bar|table)-[1-9][0-9]?$/.test(spot) && venue) {
      state.spot = `${venue}|${spot}`;
      state.customerView = 'tab';
      try { sessionStorage.setItem('rounds:spot', state.spot); } catch { /* Kept in memory instead. */ }
    }
    params.delete('spot');
    clean = true;
  }
  try { state.spot ??= sessionStorage.getItem('rounds:spot'); } catch { /* None remembered. */ }
  // The bar's own QR: remembered, since the guest is standing in it.
  if (venue) { state.venueId = venue; remember('venue', venue); savePreference('venue', venue); params.delete('venue'); clean = true; }
  try { state.invite ??= sessionStorage.getItem('rounds:invite'); } catch { /* Kept in memory instead. */ }
  if (clean) history.replaceState(null, '', location.pathname + (params.size ? `?${params}` : '') + (hash.startsWith('#claim=') || hash.startsWith('#tab=') ? hash : ''));
}

async function acceptInvite() {
  if (!state.invite || !hosted()) return;
  const token = state.invite;
  state.invite = null;
  try { sessionStorage.removeItem('rounds:invite'); } catch { /* Nothing stored. */ }
  try {
    const joined = await request('/invites/accept', { method: 'POST', token: null, body: { token } });
    state.account = joined.account;
    state.venueId = joined.venueId;
    remember('venue', joined.venueId);
    state.role = joined.role;
    savePreference('role', joined.role);
    toast(`You joined ${joined.venueName} as ${joined.role === 'manager' ? 'a manager' : 'a bartender'}.`);
  } catch (error) {
    toast(error.message, 'warning');
  }
}

async function start({ picked = false, fresh = false } = {}) {
  if (!picked) {
    if (!fresh) { takeAccountLinks(); takeSquareResult(); takeLinks(); takeClaimLink(); }
    const [options, bars, account, payOptions] = await Promise.all([
      request('/sign-in-options', { token: null }).catch(() => null),
      request('/bars', { token: null }).catch(() => []),
      request('/account', { token: null }).catch(error => error),
      readPaymentOptions().catch(() => null),
    ]);
    state.options = options;
    state.payOptions = payOptions;
    if (!payOptions) {
      const pill = $('.mode-pill');
      if (pill) pill.textContent = 'Checking payments';
      const footer = $('.footer-mode');
      if (footer) footer.textContent = 'Payment mode unavailable. Ordering and service actions are paused.';
    }
    try { state.verifyToken ??= sessionStorage.getItem('rounds:verify'); } catch { /* Kept in memory instead. */ }
    if (demoStored() && options?.demo && !state.invite && !state.resetToken && !state.verifyToken) return enterDemo();
    if (!options?.demo) try { sessionStorage.removeItem('rounds:demo'); } catch { /* Nothing stored. */ }
    if (squareOn()) showPaymentMode();
    checkNativeApplePay();
    state.bars = Array.isArray(bars) ? bars : [];
    // A reset link opens its form first, before any bar picker. A confirmation link goes straight to sign-in too.
    if ((state.resetToken || state.verifyToken) && options?.signUp) state.venueId ??= firstBar();
    if (state.resetToken && options?.signUp) return showSignIn();
    const signedOut = account instanceof Error && account.code === 'SIGN_IN_REQUIRED';
    // Signed out (the sign-in ended with the browser, or expired): the last person's workspace goes too (finding 14).
    if (signedOut) await forgetWorkspace();
    state.account = account instanceof Error ? null : account;
    applyAccountSettings();
    // A bar that was renamed (an old saved choice or link) opens under its new id.
    if (state.venueId && Object.hasOwn(state.options?.renamedVenues ?? {}, state.venueId)) {
      state.venueId = state.options.renamedVenues[state.venueId];
      if (remembered('venue')) remember('venue', state.venueId);
    }
    if (state.venueId && state.options?.venues && !Object.hasOwn(state.options.venues, state.venueId)) {
      toast('That bar is not on Rounds yet. Pick one from the list.', 'warning');
      state.venueId = null;
      remember('venue', null);
    }
    // Staff go straight to the bar they work at, and an invite names its own bar. Guests pick from the list.
    // Locally (and in the demo pages) the one bar is used.
    if (!state.venueId) state.venueId = state.account?.settings?.homeVenue ?? Object.keys(state.account?.roles ?? {})[0] ?? (state.invite ? Object.keys(state.options?.venues ?? {})[0] : null) ?? null;
    if (state.venueId) savePreference('venue', state.venueId);
    if (!state.venueId && state.options?.required && state.bars.length) { state.pickBar = true; render(); return; }
    state.venueId ??= firstBar();
    if (signedOut) return showSignIn(state.signInError);
  } else if (!state.account) return showSignIn(state.signInError);
  state.signInError = '';
  await acceptInvite();
  await confirmEmailLink();
  loadWorkspace();
}

function panelHeading(title, detail = '') {
  return `<div class="panel-heading"><h2>${title}</h2>${detail}</div>`;
}

function subnav(actions, name) {
  return `<nav aria-label="${name}" class="subnav">${actions.map(([label, action, value, active]) => option(label, action, value, { className: `subnav-button${active ? ' selected' : ''}`, pressed: active })).join('')}</nav>`;
}

// Right after picking a bar: order rounds in the app, or start a tab and order face to face. Skipped when the bar runs
// no tabs, or the guest already has a tab or a round going.
// The seat the guest scanned, if it is at the bar on screen.
function spotHere() {
  const [venue, spot] = String(state.spot ?? '').split('|');
  const here = state.options?.renamedVenues?.[venue] ?? venue;
  return spot && here === state.venueId ? spot : null;
}
const showStartChoice = () => state.chooseStart && !spotHere() && tabsOn() && !liveTab() && !state.basket.items.length
  && !state.orders.some(order => !order.closedAt && !['served', 'cancelled'].includes(order.fulfillment));

// After picking a bar. Rounds are what we want most guests to use, so ordering a round is one big filled button, and a tab
// is a smaller outlined choice below an "or", far enough away that a quick thumb can't hit it by mistake (owner, 2026-12-11).
// A bar that runs tabs only shows the tab as the main choice.
function startChoice() {
  const bar = state.bars.find(entry => entry.id === state.venueId);
  const place = bar?.name ?? barName();
  const roundsOn = state.config?.roundsEnabled !== false;
  const tabLead = selfOrder() ? 'A hold goes on your card. Order from your phone or at the bar; pay for what you drink at the end.'
    : 'A hold goes on your card. The bartender rings drinks on; pay for what you drink at the end.';
  const primary = (value, title, lead) => option(`<span class="start-title">${title}</span><span class="start-lead">${lead}</span><span class="start-go" aria-hidden="true">›</span>`,
    'start-with', value, { className: 'start-primary' });
  return `<section class="start-choice" aria-labelledby="start-title">
    <p class="venue-name">${escape(state.demo ? `${place} (demo)` : place)}</p>
    <h1 id="start-title">How are you drinking tonight?</h1>
    ${roundsOn ? `${primary('menu', 'Order a round', 'Pick drinks, pay on your phone, skip the wait at the bar.')}
    <p class="start-or" aria-hidden="true"><span>or</span></p>
    ${option('<span class="start-title">Start a tab instead</span><span class="start-lead">Hold your card, pay once at the end.</span>', 'start-with', 'tab', { className: 'start-secondary' })}`
    : primary('tab', 'Start a tab', tabLead)}
  </section>`;
}

function customerWorkspace() {
  if (showStartChoice()) return startChoice();
  if (state.customerView === 'checkout') return checkoutPage();
  if (state.customerView === 'tab') return `<h1 class="sr-only">Your tab</h1>${customerLinks()}${customerTab()}${qrFloat()}`;
  const ordersSelected = state.customerView === 'orders';
  const liveCount = state.orders.filter(order => !order.closedAt && !['served', 'cancelled'].includes(order.fulfillment)).length;
  const links = customerLinks(liveCount);
  const bar = state.bars.find(entry => entry.id === state.venueId);
  const place = bar?.name ?? barName();
  // One line: the bar's name as the headline, where it is and the way to change it beside it. Drinks start right below.
  const header = ordersSelected ? '<h1 class="sr-only">Your order</h1>' : `<header class="venue-bar" style="--bar-hue:${barHue(state.venueId ?? place)}"><span class="venue-coaster" aria-hidden="true">${escape([...place.replace(/^the\s+/i, '')][0]?.toUpperCase() ?? 'R')}</span><h1 class="venue-name">${escape(state.demo ? `${place} (demo)` : place)}</h1><p class="venue-place">${bar?.neighborhood ? `${escape(bar.neighborhood)} · ` : ''}${option('Change bar', 'change-bar', '', { className: 'link-button venue-change' })}</p></header>`;
  return `${header}
    ${links}${ordersSelected ? customerOrders() : `<div class="customer-layout">${menuPanel()}${basketPanel()}</div>${qrFloat()}`}`;
}

function customerLinks(liveCount = state.orders.filter(order => !order.closedAt && !['served', 'cancelled'].includes(order.fulfillment)).length) {
  const view = state.customerView;
  return subnav([
    ['Menu', 'customer-view', 'menu', view === 'menu'],
    [`My orders${liveCount ? ` <span class="tab-count">${liveCount}</span>` : ''}`, 'customer-view', 'orders', view === 'orders'],
    ...(tabsOn() || state.tabs.length ? [[`Tab${liveTab() ? ' <span class="tab-count">open</span>' : ''}`, 'customer-view', 'tab', view === 'tab']] : []),
  ], 'Customer views');
}

// Popular is the first tab: the drinks that reach the guest fastest, in the bar's order.
const hasPopular = () => state.menu.some(item => item.popular);
const currentCategory = () => (state.category === 'Popular' && !hasPopular() ? 'All' : state.category);

function popularRows(row) {
  const items = state.menu.filter(item => item.popular).sort((a, b) => Number(b.available) - Number(a.available) || a.popular.rank - b.popular.rank);
  const sections = new Map();
  for (const item of items) sections.set(item.popular.section, [...(sections.get(item.popular.section) ?? []), item]);
  return `<p class="popular-lead">Mixed drinks and cans reach you fastest.</p>${[...sections].map(([section, list]) => `<section class="menu-group"><h3 class="menu-group-title">${escape(section)} <span>${list.length}</span></h3>${list.map(row).join('')}</section>`).join('')}`;
}

function menuPanel() {
  const categories = [...(hasPopular() ? ['Popular'] : []), 'All', ...new Set(state.menu.map(item => item.category))];
  const selected = currentCategory();
  return `<section class="menu-section" aria-labelledby="menu-title"><div class="menu-heading"><h2 id="menu-title" class="sr-only">Drink menu</h2><div class="search-field">${icon('search')}<input id="menu-search" type="search" value="${escape(state.search)}" placeholder="Search names or ingredients" aria-label="Search names or ingredients" autocomplete="off"></div></div>
    <div class="category-strip" role="group" aria-label="Menu categories">${categories.map(category => option(escape(category), 'category', category, { className: `category${selected === category ? ' selected' : ''}`, pressed: selected === category })).join('')}</div>
    <div class="menu-grid" id="menu-grid">${menuRows()}</div><p class="menu-source">${state.menu.some(item => item.source === 'toast') ? 'Toast menu' : 'House menu'}</p></section>`;
}

function menuRows() {
  if (!state.menu.length) return empty('The menu didn’t load', 'It loads when Rounds reconnects.');
  const search = clean(state.search);
  const words = search.split(/\s+/u).filter(Boolean);
  // A search from Popular looks through the whole menu.
  const category = currentCategory() === 'Popular' && words.length ? 'All' : currentCategory();
  const visibleItems = state.menu.filter(item => (['All', 'Popular'].includes(category) || item.category === category) && words.every(word => clean(`${item.name} ${item.category} ${item.description}`).includes(word)));
  if (!visibleItems.length) return empty('No matching drinks', 'Try a different category, name, or ingredient.');
  const sorted = visibleItems.sort((a, b) => Number(b.available) - Number(a.available) || Number(clean(b.name).startsWith(search)) - Number(clean(a.name).startsWith(search)));
  // Tap a drink's name for the fuller story: the whole description, its options and how it's served (user request).
  const row = item => {
    const more = Boolean(item.description || item.modifiers?.length);
    const open = more && state.expanded.has(item.id);
    const id = `about-${String(item.id).replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const name = more ? `<button type="button" class="menu-name" data-action="menu-expand" data-value="${escape(item.id)}" aria-expanded="${open}" aria-controls="${id}">${escape(item.name)}<span class="menu-chevron" aria-hidden="true"></span></button>` : escape(item.name);
    const about = open ? `<div class="menu-about">${item.modifiers?.length ? `<p><strong>${item.requiredModifier ? 'Choose' : 'Comes'}:</strong> ${escape(item.modifiers.join(' or '))}</p>` : ''}<p>${escape(item.category)} · ${money(item.price)}</p></div>` : '';
    // How many of this drink are already in the round. A plain drink gets − and + in place of Add; one with options
    // keeps its Options button (each choice is its own line in the round) and shows the count beside it.
    const inRound = state.basket.items.filter(line => line.itemId === item.id).reduce((sum, line) => sum + line.quantity, 0);
    const locked = prohibited() || Boolean(state.config?.paused || state.basket.pending);
    const bump = inRound ? fx(`count:${item.id}:${inRound}`, 420) : '';
    const add = (label, className) => option(label, 'add', item.id, { className, disabled: locked, ariaLabel: `Add ${item.name}` });
    const control = !item.available ? chip('Unavailable')
      : state.config?.roundsEnabled === false ? ''
      : inRound && !item.modifiers?.length ? `<div class="stepper menu-stepper" role="group" aria-label="${escape(`${item.name} in your round`)}">${option('−', 'menu-less', item.id, { disabled: locked, ariaLabel: `Take one ${item.name} off your round` })}<span class="menu-count"${bump}>${inRound}</span>${add('+', 'add-more')}</div>`
      : `${inRound ? `<span class="menu-count" aria-label="${inRound} in your round"${bump}>${inRound}</span>` : ''}${add(item.modifiers?.length ? 'Options' : 'Add', 'btn btn-small add-button')}`;
    return `<article class="menu-card${open ? ' is-open' : ''}${inRound ? ' in-round' : ''}${item.available ? '' : ' is-out'}">${glass(item)}<div class="menu-card-copy" id="${id}"><h3>${name}</h3>${item.description ? `<p class="menu-description">${escape(item.description)}</p>` : ''}${about}</div>
      <span class="price">${money(item.price)}</span><div class="menu-control">${control}</div></article>`;
  };
  if (category === 'Popular') return popularRows(row);
  if (words.length || category !== 'All') return sorted.map(row).join('');
  const groups = new Map();
  for (const item of sorted) groups.set(item.category, [...(groups.get(item.category) ?? []), item]);
  // Only very long categories fold (a whole shelf of whiskey); every cocktail stays visible.
  const folds = items => items.length > 20;
  return [...groups].map(([category, items]) => `<section class="menu-group"><h3 class="menu-group-title">${escape(category)} <span>${items.length}</span></h3>
    ${(folds(items) ? items.slice(0, 10) : items).map(row).join('')}
    ${folds(items) ? option(`See all ${items.length} ${escape(category.toLowerCase())}`, 'category', category, { className: 'btn btn-quiet see-all' }) : ''}</section>`).join('');
}

function cartEstimate(basket = state.basket) {
  const subtotal = basket.items.reduce((sum, row) => sum + (state.menu.find(item => item.id === row.itemId)?.price ?? 0) * row.quantity, 0);
  const at = (cents, bps) => Math.floor((cents * bps + 5000) / 10000);
  const taxBps = state.config?.taxBps ?? 0;
  const tip = at(subtotal, basket.tipBps);
  const customerFee = state.config?.customerFee ?? 0;
  // A manager's comp comes off the drinks, never leaving under $1.00 to charge: the same rule as the server's compFor.
  let comp = Math.max(0, Math.min(state.comp?.amount ?? 0, subtotal));
  while (comp > 0 && subtotal - comp + at(subtotal - comp, taxBps) + tip + customerFee < 100) comp -= 1;
  const tax = at(subtotal - comp, taxBps);
  return { subtotal, ...(comp > 0 && { comp }), tax, tip, customerFee, total: subtotal - comp + tax + tip + customerFee };
}

function priceLines(amounts, estimated = false) {
  return `<dl class="price-lines"><div><dt>Subtotal</dt><dd>${money(amounts.subtotal)}</dd></div>${amounts.comp ? `<div class="comp-line"><dt>Comp from the bar</dt><dd>−${money(amounts.comp)}</dd></div>` : ''}<div><dt>Tax</dt><dd>${money(amounts.tax)}</dd></div><div><dt>Tip</dt><dd>${money(amounts.tip)}</dd></div><div><dt>Rounds service fee</dt><dd>${money(amounts.customerFee)}</dd></div><div class="total"><dt>${estimated ? 'Estimated total' : 'Order total'}</dt><dd>${money(amounts.total)}</dd></div></dl>`;
}

const tipPresets = [1800, 2000, 2500, 3000];
const bigTipped = (tipBps, config = state.config) => Boolean(config?.bigTip) && tipBps >= config.bigTip.minTipBps;

// Suggested tips start at 18%. "Other" takes any whole percent, for 30% and up. Big-tip choices are marked when that is on.
function tipChoices(tipBps, canEdit) {
  const big = state.config?.bigTip;
  const presets = tipPresets.map(bps => option(`${bps / 100}%`, 'tip', bps, { className: `category${tipBps === bps ? ' selected' : ''}${big && bps >= big.minTipBps ? ' tip-big' : ''}`, disabled: !canEdit, pressed: tipBps === bps })).join('');
  const other = tipBps !== 0 && !tipPresets.includes(tipBps);
  const custom = `<div class="tip-other${other ? ' selected' : ''}${other && bigTipped(tipBps) ? ' tip-big' : ''}"><label for="tip-other">Other</label><input type="number" id="tip-other" min="0" max="100" step="1" inputmode="numeric" placeholder="30+" value="${other ? tipBps / 100 : ''}"${!canEdit ? ' disabled' : ''}><span aria-hidden="true">%</span></div>`;
  const none = option('No tip', 'tip', 0, { className: `category tip-none${tipBps === 0 ? ' selected' : ''}`, disabled: !canEdit, pressed: tipBps === 0 });
  const note = !big ? '' : bigTipped(tipBps)
    ? `<p class="big-tip-note is-on"><strong>Big tip.</strong> Your pickup code gets marquee lights, and your order jumps to the top of the bartender’s list.</p>`
    : `<p class="big-tip-note"><strong>Tip ${big.minTipBps / 100}% or more</strong> and your pickup code gets marquee lights, and your order jumps to the top of the bartender’s list.</p>`;
  return `<div class="tip-grid">${presets}</div><div class="tip-more">${custom}${none}</div>${note}`;
}

function basketPanel() {
  const { items, pending } = state.basket;
  const quantity = items.reduce((sum, row) => sum + row.quantity, 0);
  const canEdit = !prohibited() && !pending;
  const header = panelHeading('Your round', chip(count(quantity, 'drink')));
  if (!pending && state.config?.roundsEnabled === false) {
    const message = tabsOn() ? 'This bar runs tabs only.' : 'This bar isn’t taking new orders in the app.';
    const action = tabsOn() || liveTab() ? option(liveTab() ? 'View your tab' : 'Start a tab', 'customer-view', 'tab', { className: 'btn btn-primary wide' }) : '';
    return `<aside class="panel basket" id="bag"><div class="panel-body stack"><p>${message}</p>${action}</div></aside>`;
  }
  if (!quantity && !pending) return `<aside class="panel basket" aria-label="Your round">${header}${empty('Your round is empty', 'Add a drink from the menu to start your round.')}</aside>`;
  const rows = items.map((row, index) => {
    const item = state.menu.find(candidate => candidate.id === row.itemId);
    const name = item?.name ?? row.name ?? 'Item no longer on the menu';
    return `<div class="bag-row"><div><strong>${escape(name)}</strong><p>${row.modifier ? `${escape(row.modifier)}, ` : ''}${item ? money(item.price * row.quantity) : 'Price unavailable'}</p></div><div class="stepper">${option('−', 'decrease', index, { disabled: !canEdit, ariaLabel: `Remove one ${name}` })}<span>${row.quantity}</span>${option('+', 'increase', index, { disabled: !canEdit, ariaLabel: `Add one ${name}` })}</div></div>`;
  }).join('');
  const needsReview = items.some(row => !state.menu.find(item => item.id === row.itemId)?.available);
  const note = pending ? '<p class="inline-warning">Authorization outcome needs confirmation. Retry sends the original request.</p>' : needsReview ? '<p class="inline-warning">Remove unavailable items to continue.</p>' : '';
  const button = pending ? option('Retry authorization', 'retry-checkout', '', { className: 'btn btn-primary wide', disabled: prohibited() || !state.durable })
    : option('Check out your round', 'checkout', '', { className: 'btn btn-primary wide', disabled: !canEdit || Boolean(state.config?.paused) || needsReview || !state.durable });
  const ready = !pending && canEdit && !state.config?.paused && !needsReview && state.durable && state.config?.roundsEnabled !== false;
  return `<aside class="panel basket" id="bag" aria-label="Your round">${header}<div class="panel-body stack">${rows}
    ${priceLines(cartEstimate(), true)}${note}${!state.durable ? '<p class="inline-warning">Enable browser storage to authorize an order.</p>' : ''}${button}
    ${pending ? '' : '<p class="fine-print bag-next">Next: your name, tip and payment.</p>'}</div></aside>
    <div class="mobile-bag">${option(`Check out <span>${count(quantity, 'drink')} · ${money(cartEstimate().total)} ›</span>`, ready ? 'checkout' : 'jump-bag', '', { className: 'btn btn-primary wide' })}</div>`;
}

const paymentLabels = {
  authorization_confirmed: 'Authorization confirmed', authorization_pending: 'Authorization pending', authorization_failed: 'Authorization failed', authorization_outcome_unknown: 'Authorization outcome unknown',
  capture_confirmed: 'Capture confirmed', capture_pending: 'Capture pending', capture_in_progress: 'Capture in progress', capture_outcome_unknown: 'Capture outcome unknown', capture_failed: 'Capture failed',
  void_outcome_unknown: 'Void outcome unknown', void_failed: 'Void declined, review the hold', voided: 'Authorization voided', partially_refunded: 'Partially refunded', fully_refunded: 'Fully refunded', refund_outcome_unknown: 'Refund outcome unknown',
};
const issueLabels = { customer_absent: 'Guest not at pickup', item_unavailable: 'Drink unavailable', unable_to_serve: 'Unable to serve' };
const issueGuidance = {
  customer_absent: 'The bartender is holding your order. Come to the pickup point and show your color and number.',
  item_unavailable: 'A drink in this order is unavailable. Staff will follow up: they can continue the order or refund it to your original payment.',
  unable_to_serve: 'Staff could not complete this order. A manager will follow up. You have not been charged again.',
};
const issueChip = order => order.issue ? chip(issueLabels[order.issue.reason] ?? human(order.issue.reason), 'warning') : '';
const statusWords = {
  waiting: 'Waiting for a bartender', preparing: 'Preparing your order', ready: 'Ready for pickup', served: 'Handed off', cancelled: 'Cancelled', held: 'On hold',
};

// For the guest: three steps, and what has happened to their card in plain words. Anything unsettled (unknown,
// pending, failed) keeps its exact label, so a blocked order never looks fine.
function orderSteps(order) {
  const at = { waiting: 0, preparing: 1, ready: 2, served: 2 }[order.fulfillment];
  if (at === undefined || order.issue || !['authorization_confirmed', 'capture_confirmed'].includes(order.payment.state)) return '';
  return `<ol class="order-steps" aria-label="Order progress">${['Sent', 'Being made', 'Ready'].map((label, index) => `<li class="${index < at ? 'done' : index === at ? 'now' : ''}"${index === at ? ` aria-current="step"${fx(`step:${order.id}:${at}`, 800)}` : ''}>${label}</li>`).join('')}</ol>`;
}
function guestPaymentChip(order) {
  if (order.payment.state === 'authorization_confirmed') return chip('Card held, not charged');
  if (order.payment.state === 'capture_confirmed') return chip('Paid', 'success');
  return paymentChip(order);
}

function paymentChip(order) {
  const payment = order.payment.state;
  const type = payment === 'capture_confirmed' ? 'success' : /unknown|failed|pending/.test(payment) ? 'warning' : '';
  return chip(paymentLabels[payment] ?? human(payment), type);
}

const colorClass = order => { const color = clean(order.color); return ['blue', 'green', 'lilac', 'coral', 'white'].includes(color) ? color : 'neutral'; };

function identity(order, className = '') {
  const color = clean(order.color);
  const known = colorClass(order);
  return `<div class="identity c-${known} ${className}" role="img" aria-label="${escape(`${order.color} ${order.number}`)}"><span>${escape(human(color))}</span><strong>${escape(order.number)}</strong></div>`;
}

const identitySpan = order => identity(order).replace(/^<div/, '<span').replace(/<\/div>$/, '</span>');
const guestSpan = (order, detail) => {
  const [lead, second] = order.lastName ? [order.lastName, order.firstName] : [order.firstName || order.customerName, ''];
  return `<span class="guest-card"><span class="guest-last">${escape(lead)}</span>${second ? `<span class="guest-first">${escape(second)}</span>` : ''}<span class="guest-detail">${escape(tag(order))}${detail ? ` · ${detail}` : ''}</span></span>`;
};

// The bartender asks "what's the last name on the order?", so the last name leads.
function guestCard(order, extra = '') {
  const [lead, second] = order.lastName ? [order.lastName, order.firstName] : [order.firstName || order.customerName, ''];
  return `<div class="guest-card"><span class="guest-last">${escape(lead)}</span>${second ? `<span class="guest-first">${escape(second)}</span>` : ''}<p>${escape(tag(order))}${extra}</p></div>`;
}

// Big-tip marquee lights, unless Rounds Black already frames the order.
const marquee = order => order.bigTip === true && order.recognition !== 'black';

// The line across the top of a ticket: whose bar it is for, and how much is on it.
const ticketHead = drinks => `<p class="ticket-head"><span>${escape(barName())}</span>${drinks ? `<span>${escape(count(drinks, 'drink'))}</span>` : ''}</p>`;
function handoffHero(order, ready) {
  const number = String(order.number);
  const showCode = ready && (state.qrUrls.has(order.id) || (state.online && !state.sessionExpired))
    ? option('Show pickup QR', 'qr-float', order.id, { className: 'btn btn-small' }) : '';
  const black = order.recognition === 'black';
  return `<section class="pickup-hero is-handoff c-${colorClass(order)}${black ? ' is-black' : marquee(order) ? ' is-big-tip' : ''}" aria-label="Show this screen to collect your drinks"${ready ? fx(`ready:${order.id}`, 1500) : ''}>${black ? '<p class="black-mark">Rounds Black</p>' : marquee(order) ? '<p class="big-tip-mark">Big tipper</p>' : ''}<p class="handoff-status">${ready ? 'Ready. Hold this up at the bar.' : 'Being made. Hold this up so the bartender can find you.'}</p><p class="handoff-color">${escape(say(order.color))}</p><p class="handoff-number${number.length > 2 ? ' long' : ''}">${escape(number)}</p>${order.lastName ? `<p class="handoff-guest${order.lastName.length > 9 ? ' long' : ''}">${escape(order.lastName)}</p>` : ''}<p class="handoff-tip">Turn your screen brightness up.</p>${showCode}</section>`;
}

// Keep the phone awake while it is being used as a sign. Browsers drop the lock when the tab is hidden, so it is taken again on return.
let wakeLock = null;
let wakeRequest = null;
async function syncWakeLock() {
  // A phone in line at the bar must not go dark on its QR either.
  const wanted = document.visibilityState === 'visible' && Boolean(document.querySelector('.pickup-hero.is-handoff, .pickup-hero.has-qr, dialog.qr-dialog[open]'));
  syncDevice(wanted, wanted || (document.visibilityState === 'visible' && state.role === 'bartender' && Boolean(state.session)));
  if (wanted && !wakeLock && !wakeRequest && navigator.wakeLock) {
    wakeRequest = navigator.wakeLock.request('screen')
      .then(lock => { wakeLock = lock; lock.addEventListener?.('release', () => { if (wakeLock === lock) wakeLock = null; }); })
      .catch(() => { /* Not allowed here (battery saver, no permission): the screen still shows. */ })
      .finally(() => { wakeRequest = null; });
  } else if (!wanted && wakeLock) {
    const lock = wakeLock;
    wakeLock = null;
    lock.release().catch(() => {});
  }
}

function customerOrders() {
  const ordered = [...state.orders].sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
  const current = ordered.find(order => order.id === state.currentOrder) ?? ordered[0];
  if (!current) return `<section class="panel orders-empty">${panelHeading('My orders')}${empty('No orders yet', 'Your pickup code and receipt show up here after checkout.', option('See the menu', 'customer-view', 'menu', { className: 'btn btn-primary' }))}</section>`;
  const refundClosed = current.closedAt && current.fulfillment !== 'served' && ['partially_refunded', 'fully_refunded'].includes(current.payment.state);
  const status = refundClosed ? 'Refunded' : statusWords[current.fulfillment] ?? human(current.fulfillment);
  const allowQr = !current.ownerId && current.payment.state === 'authorization_confirmed' && current.fulfillment === 'waiting';
  let lead = 'Show this color and number to the bartender at pickup.';
  if (allowQr) lead = 'You are charged when a bartender starts your order.';
  if (current.fulfillment === 'served') lead = current.confirmed ? 'You confirmed receipt of this order.' : 'The bartender marked your order as handed off.';
  if (current.fulfillment === 'cancelled') lead = 'This order has been cancelled.';
  if (current.fulfillment === 'held' || /unknown|pending|failed/.test(current.payment.state)) lead = 'Ask staff for an update. This order stays blocked while its payment state is unresolved.';
  if (current.issue && current.fulfillment === 'held' && current.payment.state === 'capture_confirmed') lead = issueGuidance[current.issue.reason] ?? 'Staff paused this order. Ask a bartender for an update.';
  if (['partially_refunded', 'fully_refunded'].includes(current.payment.state) && current.fulfillment !== 'served') lead = `This order was closed with a ${money(current.payment.refunded)} refund to your original payment. Ask staff if you have questions.`;
  const ready = current.fulfillment === 'ready' && current.payment.state === 'capture_confirmed';
  // Once the bartender has taken a paid order, the phone becomes a sign: the order colour edge to edge and the number huge.
  const handoff = Boolean(current.ownerId) && current.payment.state === 'capture_confirmed' && ['preparing', 'ready'].includes(current.fulfillment) && !current.issue;
  // A QR already on the phone stays up offline or after the session expires: the bartender's device checks it against the server.
  const availableQr = allowQr && (state.qrUrls.has(current.id) || (state.online && !state.sessionExpired));
  const qr = availableQr ? `<button type="button" class="qr-box" id="pickup-qr" data-action="qr-full" data-value="${escape(current.id)}" data-order="${escape(current.id)}" title="Tap to make the QR bigger">${state.qrUrls.has(current.id)
    ? `<img width="320" height="320" src="${escape(state.qrUrls.get(current.id))}" alt="Pickup QR for the bartender">`
    : '<span>Loading pickup QR…</span>'}</button>` : '';
  const spoken = current.lastName ? `your last name and ${tag(current)}` : tag(current);
  const actions = [
    allowQr ? option('Cancel order', 'cancel-order', current.id, { className: 'btn btn-danger', disabled: prohibited() }) : '',
    current.fulfillment === 'served' && !current.confirmed ? option('Confirm receipt', 'confirm-receipt', current.id, { className: 'btn btn-primary', disabled: prohibited() }) : '',
  ].join('');
  return `<div class="tracking-layout">${handoff ? handoffHero(current, ready) : `<section class="pickup-hero c-${colorClass(current)}${qr ? ' has-qr' : ''}${current.recognition === 'black' ? ' is-black' : marquee(current) ? ' is-big-tip' : ' is-ticket'}${current.fulfillment === 'ready' ? ' is-ready' : ''}" aria-labelledby="pickup-title"${current.fulfillment === 'ready' ? fx(`ready:${current.id}`, 1500) : ''}><h2 id="pickup-title" class="sr-only">Order status</h2><div class="ticket-main">${ticketHead(current.items.reduce((sum, line) => sum + line.quantity, 0))}${current.recognition === 'black' ? '<p class="black-mark">Rounds Black</p>' : marquee(current) ? '<p class="big-tip-mark">Big tipper</p>' : ''}<p class="pickup-label">${qr ? 'Show this at the bar' : 'Your pickup'}</p>${qr}${qr ? '<p class="qr-hint">Tap the code to make it bigger</p>' : ''}<div class="ticket-id" aria-label="${escape(`${current.color} ${current.number}${current.lastName ? `, ${current.lastName}` : ''}`)}" role="img"><p class="pickup-name">${escape(tag(current))}</p>${current.lastName ? `<p class="pickup-guest">${escape(current.lastName)}</p>` : ''}</div></div><div class="ticket-stub">${qr ? `<p class="pickup-fallback">QR not scanning? Tell the bartender <strong>${escape(spoken)}</strong>.</p>` : ''}${orderSteps(current)}<div class="pickup-status"><strong>${escape(status)}</strong>${guestPaymentChip(current)}${current.payment.state === 'capture_confirmed' ? issueChip(current) : ''}</div><p class="pickup-lead">${lead}</p>${actions ? `<div class="button-row">${actions}</div>` : ''}</div></section>`}
    <aside class="panel receipt">${panelHeading('Order details')}<div class="panel-body stack"><p class="fine-print">${escape(timestamp(current.createdAt))}${liveOn() ? '' : squareOn() ? ' · Square sandbox, no real money' : ' · Demo, nothing charged'}</p>${current.items.map(line => `<div class="receipt-line"><div><strong>${escape(line.name)}</strong>${line.modifier ? `<p>${escape(line.modifier)}</p>` : ''}</div><span>${line.quantity} × ${money(line.unitPrice)}</span></div>`).join('')}${priceLines(current.money)}${current.payment.refunded ? `<div class="receipt-line"><strong>Confirmed refunds</strong><span>${money(current.payment.refunded)}</span></div>` : ''}<div class="dispute-box">${disputeBox(current)}</div></div></aside>
    ${ordered.length > 1 ? `<section class="panel history">${panelHeading('Order history')}<div class="panel-body history-list">${ordered.map(order => option(`<strong>${escape(tag(order))}</strong><span>${escape(timestamp(order.createdAt))}, ${money(order.money.total)}</span>`, 'choose-order', order.id, { className: `history-button${order.id === current.id ? ' selected' : ''}`, pressed: order.id === current.id })).join('')}</div></section>` : ''}</div>`;
}

// The QR as large as the screen allows, on white, with the code under it. The screen stays on while it is shown.
function showQrFull(id) {
  const order = findOrder(id);
  const url = state.qrUrls.get(id);
  if (!order || !url) return;
  openDialog('Show this at the bar', `<div class="qr-full"><p class="qr-full-bar">${escape(barName())}</p><img src="${escape(url)}" alt="Enlarged pickup QR for the bartender"><div class="qr-full-id c-${colorClass(order)}"><p class="qr-full-code">${escape(tag(order))}</p>${order.lastName ? `<p class="qr-full-guest">${escape(order.lastName)}</p>` : ''}</div><p class="fine-print">Turn your brightness up. If it still will not scan, tell the bartender ${order.lastName ? 'your last name and this number' : 'this number'}.</p></div>`);
  dialog.classList.add('qr-dialog');
  dialog.addEventListener('close', () => { dialog.classList.remove('qr-dialog'); syncWakeLock(); }, { once: true });
  syncWakeLock();
}

const qrLoading = new Set();
async function fetchQr(id) {
  if (state.qrUrls.has(id)) return state.qrUrls.get(id);
  const token = state.session?.token;
  if (!token || qrLoading.has(id)) return null;
  qrLoading.add(id);
  try {
    const image = await request(`/orders/${encodeURIComponent(id)}/qr`, { format: 'blob', token });
    if (state.session?.token !== token) return null;
    const url = URL.createObjectURL(image);
    state.qrUrls.set(id, url);
    // Kept on the phone, so the QR still shows after a reload with no signal at the bar.
    const svg = await image.text();
    const waiting = new Set(state.orders.filter(keepPickupQr).map(order => order.id));
    if (state.session?.token !== token) return null;
    await update(accountKey('qr'), previous => Object.fromEntries([...Object.entries(previous ?? {}).filter(([key]) => waiting.has(key)), [id, svg]])).catch(() => {});
    return url;
  } catch {
    return null;
  } finally {
    qrLoading.delete(id);
  }
}

async function loadQr() {
  const id = $('#pickup-qr')?.dataset.order;
  if (!id || state.qrUrls.has(id) || qrLoading.has(id)) return;
  const url = await fetchQr(id);
  const target = $('#pickup-qr');
  if (target?.dataset.order !== id) return;
  if (url) target.innerHTML = `<img width="320" height="320" src="${escape(url)}" alt="Pickup QR for the bartender">`;
  else target.textContent = 'QR unavailable. Tell the bartender your last name, color and number.';
}

// The pickup code floats (owner, 2026-12-11): on every guest screen, while a round waits to be claimed, a button above the
// bottom edge opens the biggest QR the phone allows, in one tap from anywhere.
function pickupQrOrder() {
  return state.orders.filter(order => !order.ownerId && !order.closedAt && order.payment.state === 'authorization_confirmed' && order.fulfillment === 'waiting')
    .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
}
function qrFloat() {
  const order = pickupQrOrder();
  if (!order || !(state.qrUrls.has(order.id) || (state.online && !state.sessionExpired))) return '';
  return option(`${icon('scan')}<span class="qr-float-copy"><strong>Show QR</strong><small>${escape(say(order.color))} ${escape(order.number)}</small></span>`, 'qr-float', order.id,
    { className: 'qr-float', ariaLabel: `Show pickup QR for ${order.color} ${order.number}` });
}
async function openFloatQr(id) {
  const order = findOrder(id);
  if (!order) return;
  if (!await fetchQr(id)) return toast(`QR unavailable. Tell the bartender ${order.lastName ? 'your last name and ' : ''}${tag(order)}.`, 'warning');
  showQrFull(id);
}

function metric(label, value, accent = '') {
  return `<div class="metric${accent ? ` metric-${accent}` : ''}"><span>${label}</span><strong>${escape(value)}</strong></div>`;
}

// Bartender lanes, built for speed and wet hands: New (rounds to claim and guests' drink requests), Making (my rounds) and
// Tabs. A phone shows one lane at a time with a bar at the bottom, Scan in the middle. 900 px and up shows New beside the
// other two. Only what is on screen is drawn, so the screen redraws when it crosses that width.
const wideBar = window.matchMedia?.('(min-width: 900px)');
const barWide = () => Boolean(wideBar?.matches);
wideBar?.addEventListener?.('change', () => { if (state.role === 'bartender') render(); });
const tabsLane = () => tabsOn() || state.tabs.length > 0;
const openRequests = () => state.tabs.filter(tab => tab.state === 'open').reduce((sum, tab) => sum + tabRequests(tab).length, 0);
const scannerReady = () => (Boolean(navigator.mediaDevices?.getUserMedia) && window.isSecureContext !== false) || state.demo;

function barLane(mine) {
  const chosen = state.barView === 'tabs' && !tabsLane() ? null : state.barView;
  const lane = ['new', 'making', 'tabs', 'history'].includes(chosen) ? chosen : mine.length ? 'making' : 'new';
  // Wide screens always show New, so the main column shows Making instead.
  return barWide() && lane === 'new' ? 'making' : lane;
}

function laneBar(lane, counts) {
  const item = (key, label, number) => `<button type="button" class="lane${lane === key ? ' selected' : ''}" data-action="bar-view" data-value="${key}" aria-pressed="${lane === key}"><span class="lane-label">${label}</span>${number ? `<span class="lane-count">${number}</span>` : ''}</button>`;
  const scan = scannerReady() ? option(`${icon('scan')}<span>Scan</span>`, 'scan', '', { className: 'lane lane-scan', disabled: prohibited(), ariaLabel: 'Scan QR code' }) : '';
  const items = barWide()
    ? [item('making', 'Making', counts.making), tabsLane() ? item('tabs', 'Tabs', counts.tabs) : '', item('history', 'History', 0)]
    : [item('new', 'New', counts.new), scan, item('making', 'Making', counts.making), tabsLane() ? item('tabs', 'Tabs', counts.tabs) : '', item('history', 'History', 0)];
  return `<nav class="lane-bar" aria-label="Bar lanes">${items.join('')}</nav>`;
}

// My open rounds, and the paid ones among them that are being made or are ready.
const myRounds = () => state.orders.filter(order => order.ownerId === state.session?.actor.id && !order.closedAt && !['served', 'cancelled'].includes(order.fulfillment));
const paidRounds = rounds => rounds.filter(order => order.payment.state === 'capture_confirmed' && ['preparing', 'ready'].includes(order.fulfillment));
// By drink is the default (owner decision, 2026-12-11); the choice is kept per bartender on this device.
const makeBy = () => state.makeBy ?? (remembered(`makeBy:${state.session?.actor.id}`, 'drink') === 'round' ? 'round' : 'drink');

function bartenderWorkspace() {
  const mine = myRounds();
  const captured = paidRounds(mine);
  const held = mine.filter(order => !captured.includes(order));
  const lane = barLane(mine);
  const counts = { new: waitingOrders().length + openRequests(), making: captured.length + (state.remakes?.length ?? 0), tabs: state.tabs.filter(tab => tab.state === 'open').length };
  const staffSwitch = `<div class="station-switch" role="group" aria-label="Demo bartender">${['bartender-a', 'bartender-b'].map(id => option(escape(staffName(id)), 'staff', id, { className: `category${state.staff === id ? ' selected' : ''}`, disabled: state.busy, pressed: state.staff === id })).join('')}</div>`;
  const making = () => {
    const by = captured.length ? `<div class="make-by" role="group" aria-label="Show drinks">${[['drink', 'By drink'], ['round', 'By customer']].map(([key, label]) => option(label, 'make-by', key, { className: `make-by-button${makeBy() === key ? ' selected' : ''}`, pressed: makeBy() === key })).join('')}</div>` : '';
    const list = makeBy() === 'drink' && captured.length ? drinkBoard(captured) : captured.length ? captured.map(ticket).join('') : caughtUp();
    return `${remakeQueue()}${by}${list}${held.length ? `<section class="held-queue"><h3>Orders on hold</h3>${held.map(heldRow).join('')}</section>` : ''}`;
  };
  const main = lane === 'tabs' ? tabsBoard() : lane === 'history' ? historyBoard() : making();
  const label = lane === 'tabs' ? 'Tabs' : lane === 'history' ? 'History' : 'Making';
  const strip = lane === 'new' ? '' : nextStrip();
  const board = barWide()
    ? `<div class="bar-board is-wide"><section class="bar-main stack" aria-label="${label}">${laneBar(lane, counts)}${main}</section>${claimPanel()}</div>`
    : `<div class="bar-board is-phone${strip ? ' has-next' : ''}">${lane === 'new' ? claimPanel() : `<section class="bar-main stack" aria-label="${label}">${main}</section>`}${strip}${laneBar(lane, counts)}</div>`;
  const pace = barPace(mine);
  const who = `<div class="station-who"><h2>${escape(hosted() ? state.account.name : staffName(state.staff))}’s queue</h2><p class="pace pace-${pace.level}">${escape(pace.text)}</p></div>`;
  // On a phone the header steps aside for the shift (user, 2026-12-12); Menu brings it back.
  const menu = barWide() ? '' : option(state.shiftMenu ? 'Hide menu' : 'Menu', 'shift-menu', '', { className: 'shift-menu', pressed: Boolean(state.shiftMenu) });
  return `<h1 class="sr-only">Service board</h1>
    <div class="bar-station">${who}${hosted() || onShift() ? '' : staffSwitch}${menu}</div>${board}`;
}

const onShift = () => state.role === 'bartender' && !barWide() && !state.shiftMenu;

// One calm clock for the board (user, 2026-12-12): how long the longest-waiting guest has waited, across rounds to
// claim and my rounds being made. A tile only takes colour and a time once it passes three minutes.
function barPace(mine) {
  const open = [...waitingOrders(), ...paidRounds(mine).filter(order => order.fulfillment === 'preparing')];
  if (!open.length) return { level: 'clear', text: 'Nothing waiting' };
  const age = waitAge(Math.min(...open.map(order => Number(order.createdAt))));
  return { level: age.level, text: `${age.level === 'late' ? 'Behind' : age.level === 'slow' ? 'Getting busy' : 'On pace'} · oldest ${age.text}` };
}

// Tonight, for the empty board: rounds I handed off and my fastest from order to hand-off. Counts, not money.
function myNight() {
  const mine = state.orders.filter(order => order.ownerId === state.session?.actor.id && order.fulfillment === 'served' && order.closedAt && !order.fromTab);
  const fastest = Math.min(...mine.map(order => Number(order.closedAt) - Number(order.createdAt)).filter(ms => ms > 0));
  return { rounds: mine.length, fastest: Number.isFinite(fastest) ? waitAge(Date.now() - fastest).text : '' };
}
function caughtUp() {
  if (waitingOrders().length) return empty('Queue is clear', 'Claim a waiting order to start preparing drinks.');
  const night = myNight();
  return empty('All caught up', night.rounds ? `${count(night.rounds, 'round')} handed off tonight${night.fastest ? `, fastest ${night.fastest}` : ''}.` : 'New rounds show up here.');
}

// Waiting rounds without leaving Making (user, 2026-12-12): how many, who is next, and one button to take them.
function nextStrip() {
  if (barWide()) return '';
  const waiting = waitingOrders();
  const requests = openRequests();
  if (!waiting.length && !requests) return '';
  const all = option(`<strong>${waiting.length + requests}</strong> <span>waiting</span>`, 'bar-view', 'new', { className: 'next-all', ariaLabel: `${waiting.length + requests} waiting: see all` });
  const next = waiting[0];
  if (!next) return `<aside class="next-strip" aria-label="Waiting">${all}<div class="next-who"><strong>${count(requests, 'tab drink')}</strong><span>Asked for from a tab</span></div>${option('See', 'bar-view', 'new', { className: 'btn next-claim' })}</aside>`;
  const guest = next.lastName || (next.customerName !== 'Guest' ? next.customerName : '') || tag(next);
  const drinks = count(next.items.reduce((sum, line) => sum + line.quantity, 0), 'drink');
  // A bar that claims by scanning takes the next guest with the camera.
  const take = state.config?.pickupScan
    ? (scannerReady() ? option('Scan', 'scan', '', { className: 'btn btn-primary next-claim', disabled: prohibited(), ariaLabel: 'Scan the next guest' }) : '')
    : option('Claim', 'claim', next.id, { className: 'btn btn-primary next-claim', disabled: prohibited() || Boolean(state.config?.paused), ariaLabel: `Claim next: ${tag(next)}, ${guest}` });
  return `<aside class="next-strip c-${colorClass(next)}" aria-label="Waiting to claim">${all}<div class="next-who"><strong>${escape(guest)}</strong><span>${escape(tag(next))} · ${drinks} · ${waitAge(Number(next.createdAt)).text}</span></div>${take}</aside>`;
}

// Preferences: a bar can keep hand-offs to managers.
const canTransfer = () => state.role === 'manager' || state.config?.allowTransfers !== false;

function resumable(order) {
  return Boolean(order.issue) && order.fulfillment === 'held' && order.payment.state === 'capture_confirmed';
}

function heldRow(order) {
  const detail = order.issue ? `Reported ${timestamp(order.issue.reportedAt)}, ${statusWords.held}` : statusWords[order.fulfillment] ?? human(order.fulfillment);
  const actions = resumable(order) ? `<div class="button-row">${canTransfer() ? option('Transfer', 'transfer', order.id, { className: 'btn btn-small', disabled: prohibited() }) : ''}${option('Resume', 'resume', order.id, { className: 'btn btn-small btn-primary', disabled: prohibited(), ariaLabel: `Resume order ${tag(order)}` })}</div>` : '';
  const guest = [order.firstName, order.lastName].filter(Boolean).join(' ') || (order.customerName && order.customerName !== 'Guest' ? order.customerName : '');
  return `<div class="list-row held-row"><div><strong>${escape(tag(order))}${guest ? `, ${escape(guest)}` : ''}</strong><p>${escape(detail)}</p><div class="chip-row">${paymentChip(order)}${issueChip(order)}</div></div>${actions}</div>`;
}

// Big tips go first, then everyone else in the order the server lists them.
function waitingOrders() {
  // First come, first served (big tips still jump ahead): the guest who has waited longest is at the top.
  const waiting = state.orders.filter(order => !order.ownerId && order.payment.state === 'authorization_confirmed' && order.fulfillment === 'waiting')
    .sort((a, b) => a.createdAt - b.createdAt);
  // The server ranks the list for staff (src/claim-ranking.mjs: head starts for VIPs and big tips, set by the manager), so
  // every bartender's phone shows the same order. An older server without a ranking: big tips first, then oldest first.
  if (waiting.every(order => order.queue)) return waiting.sort((a, b) => a.queue.position - b.queue.position);
  return [...waiting.filter(order => order.bigTip === true), ...waiting.filter(order => order.bigTip !== true)];
}

// Why a round sits where it does in Rounds to claim: a VIP, a big tip, or both.
const bigTipChip = order => `${order.vip === true ? '<span class="chip chip-vip">VIP</span>' : ''}${
  order.bigTip === true || order.queue?.reasons?.includes('big-tip') ? '<span class="chip chip-big-tip">Big tip</span>' : ''}`;

function claimPanel() {
  // Any browser with a camera can scan: the built-in QR reader where there is one, the bundled decoder elsewhere (iPhone, iPad).
  // Without camera access in the page (plain http, an embedded frame), the device's camera app opens the pickup link here.
  // The scan is the bartender's main move, so it is the biggest thing in New; the bottom bar repeats it on a phone.
  const scanner = !scannerReady() ? '<p class="fine-print scan-hint">Scan pickup QRs with this device’s Camera app; the order opens here. Or type the code below.</p>'
    : option(`<span class="scan-hero-frame" aria-hidden="true">${icon('scan')}</span><span class="scan-hero-copy"><span class="scan-hero-label">Scan guest QR</span> <span class="scan-hero-note">${state.demo ? 'Demo: point it anywhere and it picks a guest' : 'Pickup code or tab'}</span></span>`, 'scan', '', { className: 'scan-hero', disabled: prohibited() });
  // Local rehearsal on one browser: read the QR showing on this browser's Customer tab, no camera needed.
  const demo = hosted() || state.demo ? '' : `<section class="demo-scanner" id="demo-scanner" aria-label="Demo scanner"><p class="fine-print">No camera? Read the QR on this browser’s Customer tab.</p>${option('Scan the guest’s QR', 'demo-scan', '', { className: 'btn btn-quiet', disabled: prohibited() || Boolean(state.config?.paused) })}<p class="fine-print" id="demo-scan-note" role="status"></p></section>`;
  const scanned = state.scanToken ? `<p class="inline-success">Pickup QR detected. Select the order that matches the guest’s name and number.</p>${option('Use manual matching', 'clear-scan', '', { className: 'btn' })}` : '';
  const waiting = waitingOrders().length;
  return `<aside class="claim stack" aria-label="Find an order">${scanner}${scanned}${requestQueue()}<div class="lane-heading"><h3>Rounds to claim</h3>${waiting ? `<span class="lane-total">${waiting}</span>` : ''}</div><div class="lookup-row"><div class="search-field">${icon('search')}<input id="lookup" type="search" value="${escape(state.lookup)}" aria-label="Find an order by last name or number" placeholder="Last name or number" autocomplete="off"></div>${option('123', 'open-keypad', '', { className: 'btn lookup-pad', disabled: prohibited(), ariaLabel: '123: find by number pad' })}</div>${demo}<div id="waiting-orders" class="waiting-orders">${claimRows()}</div></aside>`;
}

// One edit apart (a typo, a dropped or doubled letter): "tigr", "tigger" and "tiger" all find TIGER.
function nearlyEqual(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

// A typed number must be the whole order number ("12" is not 112); a name or color may be partial or one typo off.
function lookupMatch(order, term) {
  if (/^\d+$/.test(term)) return String(order.number) === term;
  const text = clean(`${order.color} ${order.customerName ?? ''} ${order.lastName ?? ''}`);
  const fields = text.split(/\s+/u);
  if (text.includes(term)) return true;
  return term.length >= 4 && fields.some(field => nearlyEqual(term, field));
}

function claimRows() {
  const search = clean(state.lookup);
  const words = search.split(/\s+/u).filter(Boolean);
  const matches = waitingOrders().filter(order => words.every(word => lookupMatch(order, word)));
  if (!matches.length) return empty(search ? 'No matching orders' : 'No orders waiting', search ? 'Check the code or last name with the guest.' : 'Authorized orders appear here when guests check out.');
  return matches.map(order => option(`${identitySpan(order)}<span class="claim-guest">${guestSpan(order, `${count(order.items.reduce((sum, line) => sum + line.quantity, 0), 'drink')}`)}${bigTipChip(order)}</span><span class="row-go">Claim</span>`, 'claim', order.id, { className: `claim-row${order.bigTip === true || order.queue?.reasons?.includes('big-tip') ? ' is-big-tip' : ''}${order.vip === true ? ' is-vip' : ''}`, disabled: prohibited() || Boolean(state.config?.paused) })).join('');
}

function ticket(order) {
  const ready = order.fulfillment === 'ready';
  const made = order.items.every(line => line.prepared);
  const left = order.items.filter(line => !line.prepared).reduce((sum, line) => sum + line.quantity, 0);
  const label = tag(order);
  const more = state.ticketMore === order.id;
  const next = made
    ? option('Hand off', 'serve', order.id, { className: 'btn btn-primary btn-xl', disabled: prohibited() || !ready })
    : option(`All made${left > 1 ? ` (${left})` : ''}`, 'prepare-all', order.id, { className: 'btn btn-xl', disabled: prohibited(), ariaLabel: `All made${left > 1 ? ` (${left})` : ''} for order ${label}` });
  const extra = more ? `<div class="ticket-more">${option('Report issue', 'issue', order.id, { className: 'btn btn-quiet', disabled: prohibited(), ariaLabel: `Report issue for order ${label}` })}${canTransfer() ? option('Transfer', 'transfer', order.id, { className: 'btn', disabled: prohibited() }) : ''}</div>` : '';
  return `<article id="ticket-${escape(order.id)}" class="ticket c-${colorClass(order)}${ready ? ' ticket-ready' : ''}${state.flashTicket === order.id ? ' ticket-flash' : ''}"><div class="ticket-heading">${identity(order)}<div><h3>${escape(order.customerName)}</h3><p>${ready ? 'Ready to hand off' : `${count(left, 'drink')} to make`}</p>${bigTipChip(order)}</div><button type="button" class="btn btn-quiet more-button" data-action="ticket-more" data-value="${escape(order.id)}" aria-expanded="${more}" aria-label="More for order ${escape(label)}">More</button></div>
    ${extra}<div class="ticket-lines">${order.items.map(line => lineTask(order, line)).join('')}</div>${next}</article>`;
}

const lineGlass = line => { const item = state.menu.find(entry => entry.id === line.itemId); return item ? glass(item) : ''; };
// A drink is one big row: tap it when it's made. Undo is on the message for five seconds, then in History.
function prepLine(order, line, text, ariaLabel) {
  return `<button type="button" class="prep-line${line.prepared ? ' is-done' : ''}" data-action="prepare" data-value="${escape(`${order.id}/${line.id}`)}" aria-pressed="${Boolean(line.prepared)}" aria-label="${escape(ariaLabel)}"${prohibited() ? ' disabled' : ''}><span class="prep-tick" aria-hidden="true">${line.prepared ? icon('check') : ''}</span><span class="prep-name">${text}</span>${lineGlass(line)}</button>`;
}

function lineTask(order, line) {
  const text = `<strong>${line.quantity > 1 ? `${line.quantity} × ` : ''}${escape(line.name)}</strong>${line.modifier ? `<small class="mod">${escape(line.modifier)}</small>` : ''}`;
  return prepLine(order, line, text, `${line.prepared ? 'Made:' : 'Mark prepared'} ${line.name} for order ${tag(order)}`);
}

// History: tonight's rounds from the list the device already has (18 hours). Mine by default; the whole bar with the
// manager's grant. A hand-off can be undone all night, with no clock (user, 2026-12-11; it was 2 minutes): the server
// refuses once the night is over and the POS has it as served. Every undo asks first and is in the manager's log.
const canUndoHandoff = order => order.fulfillment === 'served' && !order.fromTab && !order.confirmed && order.payment.state === 'capture_confirmed'
  && (order.ownerId === state.session?.actor.id || state.role === 'manager' || Boolean(state.grants.undo_others));

// Every undo asks first (user, 2026-12-11). With no clock, the check is a deliberate yes, and the bartender sees it's logged.
function confirmUndo(title, what, button, run) {
  if (dialog.open) dialog.close();
  openDialog(title, `<form class="stack undo-confirm"><p>${what}</p><p class="inline-warning">Are you sure? Once you confirm, this can’t be reversed. It’s logged under your name for the manager.</p><div class="button-row"><button type="button" class="btn" data-action="dialog-keep">Keep it</button><button class="btn btn-danger">${escape(button)}</button></div></form>`,
    async () => { dialog.close(); await run(); });
}
const historyWhat = order => order.fulfillment === 'served' ? (order.fromTab ? 'Tab closed' : order.confirmed ? 'Handed off · guest confirmed' : 'Handed off')
  : order.fulfillment === 'held' ? `Held${order.issue ? `: ${human(order.issue.reason)}` : ''}` : statusWords[order.fulfillment] ?? human(order.fulfillment);

function historyBoard() {
  const me = state.session?.actor.id;
  const whole = state.historyScope === 'bar' && Boolean(state.grants.history_all);
  const rows = state.orders.filter(order => order.ownerId && (whole || order.ownerId === me))
    .sort((a, b) => Number(b.closedAt ?? b.createdAt) - Number(a.closedAt ?? a.createdAt));
  const scope = state.grants.history_all ? `<div class="make-by" role="group" aria-label="Whose rounds">${[['mine', 'Mine'], ['bar', 'Whole bar']].map(([key, label]) => option(label, 'history-scope', key, { className: `make-by-button${(whole ? 'bar' : 'mine') === key ? ' selected' : ''}`, pressed: (whole ? 'bar' : 'mine') === key })).join('')}</div>` : '';
  const list = rows.map(order => {
    const label = tag(order);
    const guest = order.lastName || (order.customerName !== 'Guest' ? order.customerName : '');
    const undoable = canUndoHandoff(order);
    const refundable = state.grants.refund && ['capture_confirmed', 'partially_refunded'].includes(order.payment.state) && !order.fromTab;
    const madeLines = ['preparing', 'ready'].includes(order.fulfillment) && order.ownerId === me ? order.items.filter(line => line.prepared) : [];
    const actions = [
      madeLines.length ? option('Not made…', 'unmake-pick', order.id, { className: 'btn btn-quiet', disabled: prohibited(), ariaLabel: `Mark drinks not made for order ${label}` }) : '',
      undoable ? option('Undo hand-off…', 'unserve', order.id, { className: 'btn btn-quiet', disabled: prohibited(), ariaLabel: `Undo hand-off of order ${label}` }) : '',
      option('Details', 'history-detail', order.id, { className: 'btn btn-quiet', ariaLabel: `Details for order ${label}` }),
      refundable ? option('Refund', 'refund', order.id, { className: 'btn btn-quiet', disabled: prohibited(), ariaLabel: `Refund order ${label}` }) : '',
    ].join('');
    return `<article class="history-row"><div class="history-head">${identity(order)}<div><p class="history-time">${escape(clock(Number(order.closedAt ?? order.createdAt)))}${whole && order.ownerId !== me ? ` · ${escape(staffName(order.ownerId))}` : ''}</p><h3>${escape(guest || tag(order))}</h3><p>${escape(historyWhat(order))} · ${money(order.money.total)}</p><div class="chip-row">${paymentChip(order)}</div></div></div><div class="history-actions">${actions}</div></article>`;
  }).join('');
  const made = liveMade();
  const recent = made.length ? `<section class="history-recent" aria-label="Just marked made"><h3>Just marked made</h3>${made.map(entry => `<div class="list-row"><div><strong>${escape(entry.text)}</strong><p class="fine-print">${escape(clock(entry.at))}</p></div>${option('Undo…', 'undo-made', entry.key, { className: 'btn btn-quiet', disabled: prohibited(), ariaLabel: `Undo: ${entry.text}` })}</div>`).join('')}</section>` : '';
  const eightySix = state.grants.eighty_six ? `<details class="panel-details"><summary>86 a drink</summary>${availabilityPanel()}</details>` : '';
  return `${scope}${recent}${list || empty('Nothing yet tonight', 'Rounds you claim show here, with what happened to each.')}${eightySix}`;
}

function undoHandoff(id) {
  const order = findOrder(id);
  if (!order) return;
  const guest = order.lastName || (order.customerName !== 'Guest' ? order.customerName : tag(order));
  confirmUndo(`Undo hand-off: ${say(order.color)} ${order.number}?`, `${escape(guest)}’s round (${escape(order.items.map(line => line.name).join(', '))}) goes back to Ready, to hand to the right guest. The money doesn’t change.`,
    'Yes, undo the hand-off', () => mutateOrder(findOrder(id) ?? order, 'unserve', { version: (findOrder(id) ?? order).version }, 'Hand-off undone. The round is back in Ready.'));
}

// A round's timeline from the event journal: who claimed, charged, made, handed off, undid or refunded it, and when.
const eventWords = {
  authorization_requested: 'Ordered', authorization_confirmed: 'Card held', round_claimed: 'Claimed', capture_requested: 'Charging',
  capture_confirmed: 'Charged', preparation_updated: 'Drink marked', round_served: 'Handed off', round_unserved: 'Hand-off undone',
  receipt_acknowledged: 'Guest confirmed', refund_requested: 'Refund started', refund_confirmed: 'Refunded', ownership_transferred: 'Transferred',
  held: 'Held', service_resumed: 'Resumed', pos_synced: 'Sent to the POS', pos_blocked: 'POS waiting',
  'guest.dispute_opened': 'Guest raised a problem', 'guest.comp_used': 'Comp used', 'guest.dispute_closed': 'Problem closed', round_remake_requested: 'Remake asked',
  round_remade: 'Remade', 'guest.note_added': 'Note added',
};
function eventLine(event) {
  const who = /^(bartender|manager|owner)/.test(event.actorId) || state.directory.some(person => person.id === event.actorId) ? staffName(event.actorId)
    : event.actorId.includes('worker') || event.actorId === 'system' ? 'Rounds' : 'Guest';
  const detail = event.type === 'preparation_updated' ? (event.detail.prepared ? 'made' : 'not made')
    : event.type === 'round_unserved' ? `${event.detail.secondsAfter}s after the hand-off`
    : Number.isSafeInteger(event.detail.amount) ? money(event.detail.amount) : '';
  return `<li><span class="timeline-time">${escape(clock(event.at))}</span><span><strong>${escape(eventWords[event.type] ?? human(event.type))}</strong>${detail ? ` · ${escape(detail)}` : ''}</span><span class="timeline-who">${escape(who)}</span></li>`;
}
async function historyDetail(id) {
  const order = findOrder(id);
  if (!order) return;
  let events = [];
  try { events = await request(`/orders/${encodeURIComponent(id)}/events`); } catch (error) { toast(error.message, 'warning'); return; }
  const drinks = order.items.map(line => `<li>${escape(line.name)}${line.modifier ? ` <small>${escape(line.modifier)}</small>` : ''}</li>`).join('');
  openDialog(`${order.color} ${order.number} · ${order.lastName || order.customerName}`, `<div class="stack"><ul class="history-drinks">${drinks}</ul>${priceLines(order.money)}<h3>What happened</h3><ol class="timeline">${events.map(eventLine).join('')}</ol></div>`);
}

// By drink: one tile per drink and option across my paid rounds still being made. Each order line is one drink.
const drinkKey = line => JSON.stringify([line.itemId, line.modifier ?? null]);
function drinkGroups(orders) {
  const groups = new Map();
  for (const order of orders) {
    if (order.fulfillment !== 'preparing') continue;
    for (const line of order.items) {
      if (line.prepared) continue;
      const key = drinkKey(line);
      if (!groups.has(key)) groups.set(key, { key, name: line.name, modifier: line.modifier ?? null, lines: [], oldest: Infinity });
      const group = groups.get(key);
      group.lines.push({ order, line });
      group.oldest = Math.min(group.oldest, Number(order.createdAt));
    }
  }
  for (const group of groups.values()) group.lines.sort((a, b) => Number(a.order.createdAt) - Number(b.order.createdAt));
  // Oldest waiting drink first, so the guest who has waited longest is served first; a tie goes to the bigger batch.
  return [...groups.values()].sort((a, b) => a.oldest - b.oldest || b.lines.length - a.lines.length);
}

// How long the oldest drink has waited, and whether that is getting long (amber at 3 min, red at 6).
function waitAge(since) {
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return { text: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`, level: seconds >= 360 ? 'late' : seconds >= 180 ? 'slow' : 'ok' };
}

function drinkBoard(orders) {
  const waiting = new Map();
  for (const order of waitingOrders()) for (const line of order.items ?? []) waiting.set(drinkKey(line), (waiting.get(drinkKey(line)) ?? 0) + 1);
  const tiles = slotted(drinkGroups(orders)).map(group => {
    if (group.ghost) return `<div class="drink-tile is-gone"${fx(`gone:${group.key}:${group.goneAt}`, 1100)} aria-hidden="true"><span class="tile-main"><span class="tile-top"><span class="tile-count">${group.made ? icon('check') : ''}</span></span><span class="tile-name">${escape(group.name)}</span></span></div>`;
    const age = waitAge(group.oldest);
    const more = waiting.get(group.key);
    const total = group.lines.length;
    const item = state.menu.find(entry => entry.id === group.lines[0].line.itemId);
    const option_ = group.modifier ? `, ${group.modifier}` : '';
    // The name starts with the tile's visible words (count, drink, option, wait, waiting to claim), then says what a tap does.
    const label = `${total} ${group.name}${option_}, ${age.text}${more ? `, +${more} waiting to claim` : ''}: ${total} to make, oldest ${age.text}. Tap when one is made`;
    // The strip under the drink opens the batch: "All 3" to mark several, or whose it is when there is one.
    const first = group.lines[0].order;
    const whose = total > 1 ? `All ${total}` : `For ${first.lastName || (first.customerName !== 'Guest' ? first.customerName : '') || tag(first)}`;
    // Stays tappable while a tap is being saved, so quick taps queue up (see makeOne).
    const off = prohibited() && !state.busy;
    return `<div class="drink-tile age-${age.level}">
      <button type="button" class="tile-main" data-action="made-one" data-value="${escape(group.key)}" aria-label="${escape(label)}"${off ? ' disabled' : ''}>
      <span class="tile-top"><span class="tile-count"${fx(`tile:${group.key}:${total}`, 420)}>${total}</span>${item ? glass(item) : ''}</span> <span class="tile-name">${escape(group.name)}</span>${group.modifier ? `<span class="tile-mod">${escape(group.modifier)}</span>` : ''}
      ${age.level === 'ok' ? '' : `<span class="tile-age">${age.text}</span>`}${more ? `<span class="tile-waiting">+${more} waiting to claim</span>` : ''}</button>
      ${option(escape(whose), 'batch', group.key, { className: 'tile-all', disabled: prohibited(), ariaLabel: `${whose}: ${group.name}${option_}, see whose and mark several made` })}</div>`;
  }).join('');
  const ready = orders.filter(order => order.fulfillment === 'ready');
  return `${tiles ? `<div class="drink-tiles">${tiles}</div>` : empty('Nothing to make', ready.length ? 'Hand off the ready rounds below.' : 'Claim a waiting order to start.')}${ready.length ? `<section class="held-queue"><h3>Ready to hand off (${ready.length})</h3>${ready.map(ticket).join('')}</section>` : ''}`;
}

// Tiles keep their places (user, 2026-12-12): a drink takes the next free slot when it first shows and holds it until its
// last one is made, so nothing moves under a thumb. A finished tile fades where it stood, then the gap closes.
let tileSlots = [];
let tileSlotsFor = '';
let tileSlotTimer = 0;
const tileMadeAt = new Map();
function slotted(groups) {
  const actor = accountKey('tiles');
  if (tileSlotsFor !== actor) { tileSlots = []; tileSlotsFor = actor; }
  const live = new Map(groups.map(group => [group.key, group]));
  const now = Date.now();
  for (const slot of tileSlots) {
    if (live.has(slot.key)) slot.goneAt = 0;
    else if (!slot.goneAt) { slot.goneAt = now; slot.made = now - (tileMadeAt.get(slot.key) ?? 0) < 4000; }
  }
  tileSlots = tileSlots.filter(slot => !slot.goneAt || now - slot.goneAt < 1100);
  for (const group of groups) if (!tileSlots.some(slot => slot.key === group.key)) tileSlots.push({ key: group.key, name: group.name, goneAt: 0, made: false });
  if (tileSlots.some(slot => slot.goneAt)) {
    clearTimeout(tileSlotTimer);
    tileSlotTimer = setTimeout(() => { if (state.role === 'bartender' && !state.busy) render(); }, 1150);
  }
  return tileSlots.map(slot => live.get(slot.key) ?? { ghost: true, ...slot });
}

// A tap on a tile: one of that drink is made, the oldest first. Taps while one is being saved queue up, so three quick
// taps mark three. Each is its own request on the round's latest version.
const tapQueue = [];
let tapping = false;
async function makeOne(key) {
  tapQueue.push(key);
  if (tapping) return;
  tapping = true;
  const done = [];
  const names = new Set();
  try {
    await perform(async () => {
      try {
        while (tapQueue.length) {
          const next = tapQueue.shift();
          const group = drinkGroups(paidRounds(myRounds())).find(entry => entry.key === next);
          const entry = group?.lines.find(({ line }) => !done.some(made => made.lineId === line.id));
          if (!entry) continue;
          const order = findOrder(entry.order.id);
          await saveOrder(await request(`/orders/${encodeURIComponent(order.id)}/prepare`, { method: 'POST', body: { version: order.version, itemId: entry.line.id, prepared: true } }));
          done.push({ orderId: order.id, lineId: entry.line.id });
          names.add(group.name);
          tileMadeAt.set(next, Date.now());
        }
      } finally {
        if (done.length) { cue('tick'); recordMade(`${done.length} ${names.size === 1 ? [...names][0] : 'drinks'} made`, done); }
      }
    });
  } finally {
    tapping = false;
    tapQueue.length = 0;
  }
}

// The batch sheet. Its drinks are fixed when it opens, so nothing moves under the bartender's thumb; drinks that come in
// while it is open are offered as "Add to batch". Made N marks the oldest N, one request per drink, each on the round's
// latest version.
let batch = null;
function openBatch(key) {
  const group = drinkGroups(paidRounds(myRounds())).find(entry => entry.key === key);
  if (!group) return;
  batch = { key, name: group.name, modifier: group.modifier, lines: group.lines.map(({ order, line }) => ({ orderId: order.id, lineId: line.id })), made: group.lines.length, failed: [] };
  openDialog(`${group.name}${group.modifier ? `, ${group.modifier}` : ''}`, `<form class="stack batch-sheet"><div id="batch-body">${(batch.html = batchBody())}</div>
    <button class="btn btn-primary btn-xl wide" id="batch-submit"${prohibited() ? ' disabled' : ''}>${batchLabel()}</button></form>`, () => makeBatch());
  dialog.addEventListener('close', () => { batch = null; }, { once: true });
}

const batchLabel = () => `Made ${batch.made}`;
const batchNew = () => {
  const held = new Set(batch.lines.map(entry => entry.lineId));
  return (drinkGroups(paidRounds(myRounds())).find(entry => entry.key === batch.key)?.lines ?? []).filter(({ line }) => !held.has(line.id));
};

function batchBody() {
  const rows = new Map();
  for (const { orderId } of batch.lines) rows.set(orderId, (rows.get(orderId) ?? 0) + 1);
  const list = [...rows].map(([orderId, number]) => {
    const order = findOrder(orderId);
    if (!order) return '';
    const guest = order.lastName || (order.customerName !== 'Guest' ? order.customerName : '');
    return `<li class="batch-round">${identitySpan(order)}<span class="batch-guest">${escape(guest)}</span><span class="batch-n">× ${number}</span></li>`;
  }).join('');
  const arrived = batchNew().length;
  const failed = batch.failed.length ? `<p class="form-error" role="alert">${batch.failed.map(escape).join(', ')} changed. Not marked; the rest are made.</p>` : '';
  return `<p class="batch-total"><strong>${batch.lines.length}</strong> to make</p><ul class="batch-rounds">${list}</ul>
    ${arrived ? `<p class="batch-new"><span>+${arrived} new came in</span>${option(`Add to batch`, 'batch-add', '', { className: 'btn' })}</p>` : ''}${failed}
    <div class="batch-stepper">${option('−', 'batch-step', '-1', { className: 'btn stepper-big', ariaLabel: 'One fewer made', disabled: batch.made <= 1 })}<output aria-live="polite">Made <strong>${batch.made}</strong></output>${option('+', 'batch-step', '1', { className: 'btn stepper-big', ariaLabel: 'One more made', disabled: batch.made >= batch.lines.length })}</div>
    <p class="fine-print">Fewer made? Lower the number: the oldest are marked first.</p>`;
}

function redrawBatch() {
  if (!batch || !$('#batch-body')) return;
  // Only when something changed, so a redraw doesn't take focus off the stepper.
  const html = batchBody();
  if (html !== batch.html) {
    const focused = document.activeElement?.closest('#batch-body') ? document.activeElement.dataset.value : null;
    $('#batch-body').innerHTML = html;
    batch.html = html;
    if (focused) $(`#batch-body [data-value="${focused}"]`)?.focus();
  }
  $('#batch-submit').textContent = batchLabel();
  $('#batch-submit').disabled = prohibited() || !batch.lines.length;
}

async function makeBatch() {
  if (!batch || prohibited()) return;
  const { name } = batch;
  const chosen = batch.lines.slice(0, batch.made);
  const done = [];
  const failed = [];
  await perform(async () => {
    try {
      for (const { orderId, lineId } of chosen) {
        const order = findOrder(orderId);
        const line = order?.items.find(item => item.id === lineId);
        if (line?.prepared) continue;
        if (!line || order.fulfillment !== 'preparing') { failed.push(orderId); continue; }
        try {
          await saveOrder(await request(`/orders/${encodeURIComponent(orderId)}/prepare`, { method: 'POST', body: { version: order.version, itemId: lineId, prepared: true } }));
          done.push({ orderId, lineId });
        } catch (error) {
          // A lost connection stops the batch and says so; a round that changed (transferred, refunded) is listed and skipped.
          if (error.status === 0 || error.status >= 500 || error.status === 401) throw error;
          failed.push(orderId);
        }
      }
    } finally {
      if (done.length) { cue('tick'); tileMadeAt.set(batch?.key, Date.now()); recordMade(`${done.length} ${name} made`, done); }
    }
  });
  if (!batch) return;
  if (!failed.length) { dialog.close(); return; }
  const marked = new Set(done.map(entry => entry.lineId));
  batch.lines = batch.lines.filter(entry => !marked.has(entry.lineId) && !chosen.some(pick => pick.lineId === entry.lineId && failed.includes(pick.orderId)));
  batch.failed = [...new Set(failed)].map(id => { const order = findOrder(id); return order ? `${order.color} ${order.number}` : 'A round'; });
  batch.made = batch.lines.length;
  redrawBatch();
}

// Every undo lives in History (user, 2026-12-11), away from the buttons a busy bartender taps, so a stray tap can't undo
// work. The last batches marked made on this device are listed there while their drinks are still made (no clock); undo
// asks first and is a new action with its own event in the manager's log.
let recentMade = [];
let madeCount = 0;
// Undo sits on the message for five seconds (user, 2026-12-12: undo in place of asking first). After that it is in
// History, which asks before undoing (user, 2026-12-11).
function recordMade(text, lines, say = `${text}.`) {
  madeCount += 1;
  const key = String(madeCount);
  recentMade = [{ key, text, lines, at: Date.now() }, ...recentMade].slice(0, 10);
  toast(say, '', { label: 'Undo', action: 'undo-now', value: key });
}
function undoNow(key) {
  const entry = liveMade().find(item => item.key === key);
  toast('');
  if (!entry) return;
  recentMade = recentMade.filter(item => item.key !== key);
  return unmake(entry.lines);
}
const liveMade = () => recentMade.filter(entry => entry.lines.some(({ orderId, lineId }) => { const order = findOrder(orderId); return ['preparing', 'ready'].includes(order?.fulfillment) && order.items.find(item => item.id === lineId)?.prepared; }));
function undoMade(key) {
  const entry = liveMade().find(item => item.key === key);
  if (!entry) { render(); return; }
  confirmUndo(`Undo: ${entry.text}?`, 'Those drinks go back on your list as not made.', 'Yes, mark them not made', () => {
    recentMade = recentMade.filter(item => item.key !== key);
    return unmake(entry.lines);
  });
}
// "Not made" for exactly these drinks.
function unmake(lines) {
  return perform(async () => {
    for (const { orderId, lineId } of lines) {
      const order = findOrder(orderId);
      const line = order?.items.find(item => item.id === lineId);
      if (!line?.prepared || !['preparing', 'ready'].includes(order.fulfillment)) continue;
      await saveOrder(await request(`/orders/${encodeURIComponent(orderId)}/prepare`, { method: 'POST', body: { version: order.version, itemId: lineId, prepared: false } }));
    }
  }, 'Undone. Those drinks are back on the list.');
}

// The manager's opening page (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §1): tonight in a few
// numbers, colour only where something needs action. Every number comes from the server's `tonight` block, in cents.
const waitWords = seconds => (seconds === null || seconds === undefined ? '–' : seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)} min`);
function tonightTile(label, value, { tone = '', go = null, detail = '' } = {}) {
  const body = `<strong>${escape(value)}</strong><span>${escape(label)}</span>${detail ? `<small>${escape(detail)}</small>` : ''}`;
  const className = `tonight-tile${tone ? ` is-${tone}` : ''}`;
  return go ? option(body, 'manager-view', go, { className, ariaLabel: `${label}: ${value}. Open` }) : `<div class="${className}">${body}</div>`;
}

// Rounds per 15 minutes since the night began; last week's same stretch in grey. One scale, both lines named below it.
function sparkline(trend, start, { lastWeek: showLast = true } = {}) {
  const now = trend.tonight;
  const last = showLast ? trend.lastWeek : [];
  const points = Math.max(now.length, 2);
  const top = Math.max(1, ...now, ...last);
  const width = 320;
  const height = 64;
  const pad = 5;
  const step = (width - 2 * pad) / (points - 1);
  const x = index => pad + index * step;
  const y = value => height - pad - (value / top) * (height - 2 * pad);
  const path = values => values.map((value, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(value).toFixed(1)}`).join('');
  const slot = trend.slotMinutes * 60_000;
  const sum = values => values.reduce((total, value) => total + value, 0);
  const hits = now.map((value, index) => `<rect x="${Math.max(0, x(index) - step / 2).toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${height}" fill="transparent"><title>${escape(`${clock(start + index * slot)}: ${value} tonight${last.length ? `, ${last[index] ?? 0} last week` : ''}`)}</title></rect>`).join('');
  const end = now.length - 1;
  const summary = `${count(sum(now), 'round')} so far tonight${last.length ? `, ${count(sum(last), 'round')} by this time last week` : ''}`;
  return `<figure class="sparkline"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${escape(`Rounds per 15 minutes: ${summary}`)}">
    ${last.length ? `<path d="${path(last)}" class="spark-last"/>` : ''}<path d="${path(now)}" class="spark-now"/><circle cx="${x(end).toFixed(1)}" cy="${y(now[end]).toFixed(1)}" r="4" class="spark-dot"/>${hits}</svg>
    <figcaption><span class="spark-key is-now">Tonight</span>${last.length ? '<span class="spark-key is-last">Same night last week</span>' : ''}<span class="spark-sum">${escape(summary)}</span></figcaption></figure>`;
}

// Each manager sets Tonight up their own way (user, 2026-12-11): sections in any order, any section or tile hidden, when a
// wait counts as slow, roomy or compact tiles. Saved on their account (src/identity.mjs checks it); on this device for the
// owner sign-in and the local app, which have no account settings. "Payments to check" can't be hidden: unknown money
// always shows (AGENTS.md).
const tonightDefaults = { order: ['needs', 'rush', 'money', 'people', 'trend'], hidden: [], slowMinutes: 10, density: 'comfortable' };
const tonightNames = { needs: 'Needs you', rush: 'The rush', money: 'Money tonight', people: 'People', trend: 'Rounds per 15 minutes' };
const tonightTileNames = {
  needs: [['disputes', 'Guest problems'], ['held', 'Held rounds'], ['tabRequests', 'Tab requests over 5 min'], ['posNotSynced', 'Not on the POS yet'], ['undos', 'Undos']],
  rush: [['waiting', 'Waiting to claim'], ['making', 'Being made'], ['readyNotPicked', 'Ready, not picked up'], ['average', 'Order to hand-off']],
  money: [['sales', 'Sales'], ['tips', 'Tips'], ['refunds', 'Refunds'], ['tabsHeld', 'Open tabs held']],
  people: [['bartenders', 'Bartenders'], ['vips', 'VIPs here']],
  trend: [['lastWeek', 'Same night last week']],
};
const tonightOnAccount = () => Boolean(state.account?.settings && !state.account.owner);
function tonightLayout() {
  let saved = null;
  if (tonightOnAccount()) saved = state.account.settings.tonight;
  else { try { saved = JSON.parse(localStorage.getItem(`rounds:tonight:${state.venueId}`) ?? 'null'); } catch { saved = null; } }
  if (!saved || typeof saved !== 'object') return structuredClone(tonightDefaults);
  const order = Array.isArray(saved.order) && saved.order.length === tonightDefaults.order.length && tonightDefaults.order.every(id => saved.order.includes(id)) ? saved.order : tonightDefaults.order;
  return { order: [...order], hidden: Array.isArray(saved.hidden) ? saved.hidden.filter(id => typeof id === 'string') : [],
    slowMinutes: Number.isSafeInteger(saved.slowMinutes) && saved.slowMinutes >= 1 && saved.slowMinutes <= 120 ? saved.slowMinutes : 10,
    density: saved.density === 'compact' ? 'compact' : 'comfortable' };
}

// Undos in the last 24 hours, by anyone: a tile that jumps to the undo log, amber when one person has three or more.
function undoTile() {
  const recent = (state.dashboard?.undos?.entries ?? []).filter(entry => Date.now() - entry.at < 24 * 3600_000);
  if (!recent.length) return '';
  const per = {};
  for (const entry of recent) per[entry.actorId] = (per[entry.actorId] ?? 0) + 1;
  return tonightTile(recent.length === 1 ? 'Undo in 24 h' : 'Undos in 24 h', recent.length, { tone: Object.values(per).some(n => n >= 3) ? 'warning' : '', go: 'undo-log' });
}

function tonightPanel() {
  const t = state.dashboard?.tonight;
  if (!t) return `<section class="panel">${panelHeading('Tonight')}${empty('Tonight didn’t load', 'It loads when Rounds reconnects.')}</section>`;
  const layout = state.tonightDraft ?? tonightLayout();
  const shown = id => !layout.hidden.includes(id);
  const { needsYou: n, rush, money: cash, people } = t;
  const row = (title, tiles, className = '') => `<div class="tonight-row${className}"><h3>${title}</h3><div class="tonight-tiles">${tiles}</div></div>`;
  const slow = rush.oldestWaitSeconds !== null && rush.oldestWaitSeconds >= layout.slowMinutes * 60;
  const sections = {
    needs: () => {
      const needs = [
        n.unknownPayments ? tonightTile('Payments to check', n.unknownPayments, { tone: 'danger', go: 'activity' }) : '',
        n.disputesOpen && shown('disputes') ? tonightTile(n.disputesOpen === 1 ? 'Guest problem' : 'Guest problems', n.disputesOpen, { tone: 'warning', go: 'refunds' }) : '',
        n.heldRounds && shown('held') ? tonightTile('Held rounds', n.heldRounds, { tone: 'warning', go: 'refunds' }) : '',
        n.tabRequestsWaiting && shown('tabRequests') ? tonightTile('Tab requests over 5 min', n.tabRequestsWaiting, { tone: 'warning' }) : '',
        n.posNotSynced && shown('posNotSynced') ? tonightTile('Not on the POS yet', n.posNotSynced, { tone: 'warning', go: 'activity' }) : '',
        shown('undos') ? undoTile() : '',
      ].join('');
      return needs ? row('Needs you', needs, ' is-needs') : '<p class="tonight-calm">Nothing needs you right now.</p>';
    },
    rush: () => {
      const tiles = [
        shown('waiting') ? tonightTile('Waiting to claim', rush.waitingToClaim, { tone: slow ? 'warning' : '', detail: rush.oldestWaitSeconds !== null ? `oldest ${waitWords(rush.oldestWaitSeconds)}` : '' }) : '',
        shown('making') ? tonightTile('Being made', rush.beingMade) : '',
        shown('readyNotPicked') ? tonightTile('Ready, not picked up', rush.readyNotPicked) : '',
        shown('average') ? tonightTile('Order to hand-off', waitWords(rush.averageSeconds), { detail: 'average tonight' }) : '',
      ].join('');
      return tiles ? row('The rush', tiles) : '';
    },
    money: () => {
      const tiles = [shown('sales') ? tonightTile('Sales', money(cash.sales)) : '', shown('tips') ? tonightTile('Tips', money(cash.tips)) : '',
        shown('refunds') ? tonightTile('Refunds', money(cash.refunds)) : '', shown('tabsHeld') ? tonightTile('Open tabs held', money(cash.openTabsHeld)) : ''].join('');
      return tiles ? row('Money tonight', tiles) : '';
    },
    people: () => {
      const bartenders = !shown('bartenders') ? '' : people.bartenders.length
        ? `<ul class="tonight-people">${people.bartenders.map(person => `<li><strong>${escape(person.name ?? staffName(person.id))}</strong><span>${escape(count(person.rounds, 'round'))}${person.averageSeconds !== null ? ` · ${escape(waitWords(person.averageSeconds))} avg` : ''}${person.making ? ` · making ${person.making}` : ''}</span></li>`).join('')}</ul>`
        : '<p class="fine-print">No bartender has handed off a round tonight yet.</p>';
      const vips = shown('vips') && people.vipsHere.length ? `<h4>VIPs here</h4><div class="chip-row">${people.vipsHere.map(vip => chip(vip.name, 'vip')).join('')}</div>` : '';
      return bartenders || vips ? `<div class="tonight-row"><h3>People</h3>${bartenders}${vips}</div>` : '';
    },
    trend: () => `<div class="tonight-row"><h3>Rounds per 15 minutes</h3>${sparkline(t.trend, t.nightStart, { lastWeek: shown('lastWeek') })}</div>`,
  };
  // Needs you always shows when there is unknown money, even with the section hidden.
  const body = layout.order.map(id => shown(id) ? sections[id]() : id === 'needs' && n.unknownPayments ? row('Needs you', tonightTile('Payments to check', n.unknownPayments, { tone: 'danger', go: 'activity' }), ' is-needs') : '').join('');
  const edit = state.tonightDraft ? tonightCustomizer(layout) : '';
  return `<section class="tonight${layout.density === 'compact' ? ' is-compact' : ''}" aria-labelledby="tonight-title"><h2 id="tonight-title">Tonight <small>${escape(t.businessDate)}</small>${state.tonightDraft ? '' : option('Customize', 'tonight-edit', '', { className: 'btn btn-small btn-quiet tonight-edit', ariaLabel: 'Customize Tonight' })}</h2>
    ${edit}${body}</section>`;
}

function tonightCustomizer(layout) {
  const on = id => !layout.hidden.includes(id);
  const last = layout.order.length - 1;
  const rows = layout.order.map((id, index) => `<li class="custom-section${on(id) ? '' : ' is-off'}"><div class="custom-head">${option(`${on(id) ? 'Showing' : 'Hidden'}: ${tonightNames[id]}`, 'tonight-toggle', id, { className: `btn btn-small${on(id) ? ' selected' : ''}`, pressed: on(id), ariaLabel: `Show ${tonightNames[id]}` })}<span class="custom-move">${option('↑', 'tonight-move', `${id}|-1`, { className: 'btn btn-small', disabled: index === 0, ariaLabel: `Move ${tonightNames[id]} up` })}${option('↓', 'tonight-move', `${id}|1`, { className: 'btn btn-small', disabled: index === last, ariaLabel: `Move ${tonightNames[id]} down` })}</span></div>
    ${on(id) ? `<div class="chip-row">${tonightTileNames[id].map(([tile, label]) => option(label, 'tonight-toggle', tile, { className: `custom-tile${on(tile) ? ' selected' : ''}`, pressed: on(tile) })).join('')}</div>` : ''}${id === 'needs' ? '<p class="fine-print">Payments to check always show: that money isn’t confirmed yet.</p>' : ''}</li>`).join('');
  const choice = (action, value, label, current) => option(label, action, value, { className: `custom-tile${current ? ' selected' : ''}`, pressed: current });
  return `<div class="panel tonight-custom" role="group" aria-label="Customize Tonight"><div class="panel-body stack"><p class="fine-print">Pick what you see and in what order. ${tonightOnAccount() ? 'Saved to your account, on every device.' : 'Saved on this device.'}</p>
    <ol class="custom-list">${rows}</ol>
    <div><h3>A wait is slow after</h3><div class="chip-row">${[5, 10, 15, 20, 30].map(minutes => choice('tonight-slow', minutes, `${minutes} min`, layout.slowMinutes === minutes)).join('')}</div></div>
    <div><h3>Tiles</h3><div class="chip-row">${choice('tonight-density', 'comfortable', 'Roomy', layout.density === 'comfortable')}${choice('tonight-density', 'compact', 'Compact', layout.density === 'compact')}</div></div>
    <div class="button-row">${option('Save', 'tonight-save', '', { className: 'btn btn-primary', disabled: state.busy })}${option('Reset to default', 'tonight-reset', '', { className: 'btn' })}${option('Cancel', 'tonight-cancel', '', { className: 'btn btn-quiet' })}</div></div></div>`;
}

async function saveTonight() {
  const layout = state.tonightDraft;
  if (!layout) return;
  if (tonightOnAccount()) {
    const result = await accountCall('/account/settings', { tonight: layout }, 'Tonight saved.');
    if (result) { state.tonightDraft = null; render(); }
    return;
  }
  try { localStorage.setItem(`rounds:tonight:${state.venueId}`, JSON.stringify(layout)); } catch { toast('This browser didn’t keep it. Try again.', 'warning'); return; }
  state.tonightDraft = null;
  toast('Tonight saved on this device.');
  render();
}

// Guests (spec §2): problems guests raised, finding a guest, and one guest's page with what a manager can do.
const disputeKinds = { wrong_drink: 'Wrong drink', never_got: 'Never got it', charged_twice: 'Charged twice', other: 'Something else' };
const outcomeLabels = { refunded: 'Refunded', remade: 'Remade', no_action: 'No action' };
const ageWords = ms => { const days = Math.floor(ms / 86_400_000); return days >= 1 ? count(days, 'day') : ms >= 3_600_000 ? count(Math.floor(ms / 3_600_000), 'hour') : count(Math.max(1, Math.floor(ms / 60_000)), 'minute'); };

function disputesPanel() {
  const list = state.dashboard?.disputes ?? [];
  if (!list.length) return '';
  return `<section class="panel">${panelHeading('Guest problems', chip(`${list.length} open`, 'warning'))}<div class="panel-body stack">${list.map(entry => `<div class="list-row dispute-row"><div><strong>#${escape(entry.number)} · ${escape(entry.customerName)}</strong><p>${escape(disputeKinds[entry.kind] ?? entry.kind)}${entry.note ? `: “${escape(entry.note)}”` : ''}</p><p class="fine-print">Raised ${escape(timestamp(entry.openedAt))} about a round from ${escape(ageWords(entry.openedAt - entry.roundAt))} earlier · ${money(entry.total)}${entry.refunded ? `, ${money(entry.refunded)} refunded` : ''}</p></div>${option('Open guest', 'guest-open', entry.customerId, { className: 'btn btn-small btn-primary', disabled: prohibited(), ariaLabel: `Open guest ${entry.customerName}` })}</div>`).join('')}</div></section>`;
}

function guestsPanel() {
  const results = state.guestResults;
  const form = `<form id="guest-search-form" class="invite-form" role="search"><div class="field"><label for="guest-q">Find a guest</label><input id="guest-q" name="q" type="search" placeholder="Round number or name" autocomplete="off" maxlength="60" value="${escape(state.guestQuery)}"></div><button class="btn"${prohibited() ? ' disabled' : ''}>Search</button></form>`;
  const list = results === null ? '' : results.length
    ? `<div class="guest-results">${results.map(guest => option(`<strong>${escape(guest.name)}</strong><span>${escape(count(guest.rounds, 'round'))} · last ${escape(timestamp(guest.lastSeen))}${guest.vip ? ' · VIP' : ''}${guest.blocked ? ' · Blocked' : ''}${guest.openDisputes ? ` · ${escape(count(guest.openDisputes, 'open problem'))}` : ''}</span>`, 'guest-open', guest.customerId, { className: 'history-button', disabled: prohibited() })).join('')}</div>`
    : '<p class="fine-print">No guest at this bar matches that.</p>';
  return `<section class="panel">${panelHeading('Guests')}<div class="panel-body stack">${form}${list}</div></section>${state.guest ? guestPage(state.guest) : ''}`;
}

function guestPage(guest) {
  const off = prohibited();
  const head = `<div class="button-row">${option(guest.vip ? 'Remove VIP' : 'Mark VIP', 'vip', `${guest.customerId}|${guest.vip ? 0 : 1}`, { className: 'btn btn-small', disabled: off })}${option(guest.blocked ? 'Unblock' : 'Block at this bar', 'guest-block', guest.customerId, { className: `btn btn-small${guest.blocked ? '' : ' btn-danger'}`, disabled: off })}${option('Add a note', 'guest-note', '', { className: 'btn btn-small', disabled: off })}${guest.comp || guest.compHeld ? '' : option('Give a comp', 'comp-give', '', { className: 'btn btn-small', disabled: off })}${option('Close', 'guest-close', '', { className: 'btn btn-small' })}</div>`;
  const comp = guest.comp ? `<div class="list-row comp-row"><div><strong>Comp waiting: ${money(guest.comp.amount)}</strong><p>${escape(guest.comp.reason)} · until ${escape(timestamp(guest.comp.expiresAt))}</p><p class="fine-print">Comes off their next round here.</p></div>${option('Take back', 'comp-revoke', '', { className: 'btn btn-small', disabled: off })}</div>`
    : guest.compHeld ? '<p class="fine-print">Their comp is on a round that hasn’t been charged yet. If that round doesn’t charge, the comp comes back.</p>' : '';
  const blocked = guest.blocked ? `<div class="notice warning"><p><strong>Blocked at this bar</strong> by ${escape(staffName(guest.blocked.by) ?? 'a manager')}, ${escape(timestamp(guest.blocked.at))}: ${escape(guest.blocked.reason)}</p></div>` : '';
  const disputes = guest.disputes.map(entry => `<div class="list-row"><div><strong>#${escape(entry.number)} · ${escape(disputeKinds[entry.kind] ?? entry.kind)}</strong>${entry.note ? `<p>“${escape(entry.note)}”</p>` : ''}<p class="fine-print">${entry.state === 'open'
    ? `Raised ${escape(timestamp(entry.openedAt))}, ${escape(ageWords(entry.openedAt - entry.roundAt))} after the round`
    : `Closed ${escape(timestamp(entry.closedAt))} by ${escape(staffName(entry.closedBy) ?? 'a manager')}: ${escape(outcomeLabels[entry.outcome])}${entry.outcomeNote ? `. ${escape(entry.outcomeNote)}` : ''}`}</p></div>${entry.state === 'open' ? option('Close problem', 'dispute-close', entry.id, { className: 'btn btn-small btn-primary', disabled: off }) : ''}</div>`).join('');
  const notes = guest.notes.map(note => `<li><span class="timeline-time">${escape(timestamp(note.at))}</span><span>${escape(note.body)}</span><span class="timeline-who">${escape(staffName(note.by) ?? 'Manager')}</span></li>`).join('');
  return `<section class="panel guest-page" id="guest-page">${panelHeading(guest.name, `${guest.vip ? chip('VIP', 'vip') : ''}${guest.blocked ? chip('Blocked', 'warning') : ''}`)}<div class="panel-body stack">${head}${blocked}${comp}
    ${disputes ? `<h3>Problems raised</h3>${disputes}` : ''}${notes ? `<h3>Notes</h3><ol class="timeline">${notes}</ol>` : ''}
    <h3>Rounds at this bar</h3>${guest.rounds.map(guestRound).join('') || '<p class="fine-print">No rounds here yet.</p>'}</div></section>`;
}

function guestRound(order) {
  const off = prohibited() || !state.durable;
  const refundable = ['capture_confirmed', 'partially_refunded'].includes(order.payment.state) && !state.refunds[order.id];
  const live = order.refunds.filter(entry => entry.state !== 'failed');
  const used = new Set(live.map(entry => entry.lineId ?? entry.part));
  // After a refund by amount, the rest is refunded by amount too (the server refuses a drink or the tip).
  const byLine = refundable && !live.some(entry => !entry.lineId && !entry.part);
  const lines = order.items.map(line => `<li><span>${escape(line.name)}${line.modifier ? ` <small>${escape(line.modifier)}</small>` : ''}</span><span>${money(line.unitPrice)}</span>${used.has(line.id) ? chip('Refunded')
    : byLine && line.unitPrice > 0 ? option('Refund drink', 'refund-line', `${order.id}|${line.id}`, { className: 'btn btn-small', disabled: off, ariaLabel: `Refund ${line.name}` }) : ''}</li>`).join('');
  const actions = [
    state.refunds[order.id] ? option('Retry refund', 'refund', order.id, { className: 'btn btn-small', disabled: off }) : '',
    byLine && order.money.tip > 0 && !used.has('tip') ? option(`Refund tip ${money(order.money.tip)}`, 'refund-tip', order.id, { className: 'btn btn-small', disabled: off }) : '',
    refundable ? option('Refund an amount', 'refund-amount', order.id, { className: 'btn btn-small', disabled: off }) : '',
    order.fulfillment === 'served' && !order.fromTab ? option('Remake', 'remake', order.id, { className: 'btn btn-small', disabled: prohibited() }) : '',
    option('Note on this round', 'guest-note', order.id, { className: 'btn btn-small', disabled: prohibited() })].join('');
  return `<details class="guest-round" data-order="${escape(order.id)}"${openGuestRounds.has(order.id) ? ' open' : ''}><summary><strong>#${escape(order.number)}</strong><span>${escape(timestamp(order.createdAt))} · ${money(order.money.total)}${order.payment.refunded ? ` · ${money(order.payment.refunded)} refunded` : ''}${order.dispute?.state === 'open' ? ' · problem raised' : ''}</span></summary>
    <ul class="guest-lines">${lines}</ul>${priceLines(order.money)}<div class="button-row">${actions}</div><h4>What happened</h4><ol class="timeline">${order.timeline.map(eventLine).join('')}</ol></details>`;
}

// A guest's rounds stay open across redraws (a refund or a note redraws the page).
const openGuestRounds = new Set();
document.addEventListener('toggle', event => {
  const round = event.target;
  if (!round?.matches?.('.guest-round')) return;
  if (round.open) openGuestRounds.add(round.dataset.order); else openGuestRounds.delete(round.dataset.order);
}, true);
const guestOrder = id => state.guest?.rounds.find(order => order.id === id) ?? findOrder(id);

async function openGuest(customerId) {
  return perform(async () => {
    state.guest = await request('/guests/record', { method: 'POST', body: { customerId } });
    state.managerView = 'refunds';
    requestAnimationFrame(() => document.getElementById('guest-page')?.scrollIntoView({ block: 'start' }));
  });
}
const reloadGuest = () => state.guest && request('/guests/record', { method: 'POST', body: { customerId: state.guest.customerId } }).then(guest => { state.guest = guest; render(); }).catch(() => {});

function searchGuests(form) {
  const q = String(new FormData(form).get('q') ?? '').trim();
  state.guestQuery = q;
  if (!q) { state.guestResults = null; render(); return; }
  return perform(async () => { state.guestResults = await request('/guests/search', { method: 'POST', body: { q } }); });
}

// A refund of one drink, the tip or a typed amount. The server works out a drink's or the tip's cents; the request is kept on
// this device (sendRefund) so a retry reuses the same key and parameters.
function guestRefund(kind, value) {
  const [orderId, lineId] = String(value).split('|');
  const order = guestOrder(orderId);
  if (!order || prohibited() || !state.durable) return;
  const line = kind === 'line' ? order.items.find(item => item.id === lineId) : null;
  const tax = cents => Number.isSafeInteger(order.money.taxBps) ? Math.floor((cents * order.money.taxBps + 5000) / 10000) : 0;
  const max = order.money.total - (order.payment.refunded ?? 0);
  // A comped round: each drink carries its share of the comp (largest remainder), as the server works it out.
  const comp = order.money.comp ?? 0;
  const prices = order.items.map(item => item.unitPrice);
  const subtotal = prices.reduce((sum, price) => sum + price, 0);
  const shares = prices.map(price => comp && subtotal ? Math.floor(comp * price / subtotal) : 0);
  let left = comp && subtotal ? comp - shares.reduce((sum, share) => sum + share, 0) : 0;
  for (const [, index] of prices.map((price, index) => [(comp * price) % (subtotal || 1), index]).sort((a, b) => b[0] - a[0] || a[1] - b[1])) {
    if (!left) break;
    shares[index] += 1;
    left -= 1;
  }
  const net = line ? line.unitPrice - shares[order.items.indexOf(line)] : 0;
  const amount = kind === 'tip' ? order.money.tip : line ? net + tax(net) : max;
  const what = kind === 'tip' ? `the ${money(amount)} tip` : line ? `${line.name}: ${money(amount)} with its tax` : `up to ${money(max)}`;
  const amountField = kind === 'amount' ? `<label for="refund-amount">Amount in USD</label><input type="text" id="refund-amount" name="amount" inputmode="decimal" required autocomplete="off">` : '';
  openDialog('Refund', `<form class="stack"><p><strong>${escape(order.customerName)}, #${escape(order.number)}</strong></p><p>Refund ${escape(what)} to the guest’s card.</p>${amountField}<label for="refund-reason">Reason${kind === 'amount' ? '' : ' (optional)'}</label><input type="text" id="refund-reason" name="reason" maxlength="200" autocomplete="off"${kind === 'amount' ? ' required' : ''}><button class="btn btn-danger">Refund</button></form>`, fields => {
    const cents = kind === 'amount' ? asCents(fields.get('amount')) : amount;
    if (kind === 'amount' && (!Number.isSafeInteger(cents) || cents < 1 || cents > max)) {
      const input = $('#refund-amount');
      input.setCustomValidity(`Enter an amount between $0.01 and ${money(max)}.`);
      input.reportValidity();
      return;
    }
    const reason = String(fields.get('reason') ?? '').trim();
    dialog.close();
    const extra = { ...(kind === 'line' && { lineId }), ...(kind === 'tip' && { part: 'tip' }), ...(reason && { reason }) };
    return sendRefund(order, kind === 'line' && !Number.isSafeInteger(order.money.taxBps) ? undefined : cents, false, extra).then(reloadGuest);
  });
  $('#refund-amount')?.addEventListener('input', event => event.target.setCustomValidity(''));
}

function guestNote(orderId) {
  const guest = state.guest;
  if (!guest) return;
  openDialog(orderId ? 'Note on this round' : 'Note on this guest', `<form class="stack"><label for="guest-note-body">Note (only managers see it; it can’t be edited later)</label><textarea id="guest-note-body" name="body" maxlength="500" rows="3" required></textarea><button class="btn btn-primary">Save note</button></form>`, fields => {
    const body = String(fields.get('body') ?? '').trim();
    if (!body) return;
    dialog.close();
    return perform(async () => { state.guest = await request('/guests/note', { method: 'POST', body: { customerId: guest.customerId, ...(orderId && { orderId }), body } }); }, 'Note saved.');
  });
}

function guestBlock() {
  const guest = state.guest;
  if (!guest) return;
  if (guest.blocked) return perform(async () => { state.guest = await request('/guests/block', { method: 'POST', body: { customerId: guest.customerId, blocked: false } }); }, `${guest.name} can order here again.`);
  openDialog('Block at this bar', `<form class="stack"><p>${escape(guest.name)} won’t be able to order rounds or open tabs here from their phone until you unblock them. They can still pay at the counter. Open rounds and tabs carry on.</p><label for="block-reason">Reason</label><input type="text" id="block-reason" name="reason" maxlength="200" required autocomplete="off"><button class="btn btn-danger">Block</button></form>`, fields => {
    const reason = String(fields.get('reason') ?? '').trim();
    if (!reason) return;
    dialog.close();
    return perform(async () => { state.guest = await request('/guests/block', { method: 'POST', body: { customerId: guest.customerId, blocked: true, reason } }); }, `${guest.name} is blocked at this bar.`);
  });
}

function compGive() {
  const guest = state.guest;
  if (!guest) return;
  openDialog('Give a comp', `<form class="stack"><p>${escape(guest.name)}’s next round here costs this much less. It never takes a round under $1.00, and is used up by that round.</p><label for="comp-amount">Amount in USD (up to $100)</label><input type="text" id="comp-amount" name="amount" inputmode="decimal" required autocomplete="off"><label for="comp-reason">Reason</label><input type="text" id="comp-reason" name="reason" maxlength="200" required autocomplete="off"><label for="comp-days">Good for (days)</label><input type="number" id="comp-days" name="days" min="1" max="90" value="30" required><button class="btn btn-primary">Give comp</button></form>`, fields => {
    const amount = asCents(fields.get('amount'));
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10000) {
      const input = $('#comp-amount');
      input.setCustomValidity('Enter $0.01 to $100.00.');
      input.reportValidity();
      return;
    }
    dialog.close();
    return perform(async () => { state.guest = await request('/guests/comp', { method: 'POST', body: { customerId: guest.customerId, amount, reason: String(fields.get('reason') ?? '').trim(), days: Number(fields.get('days')) } }); }, `Comp of ${money(amount)} given. It comes off their next round.`);
  });
  $('#comp-amount')?.addEventListener('input', event => event.target.setCustomValidity(''));
}

function remakeAsk(orderId) {
  const order = guestOrder(orderId);
  if (!order) return;
  openDialog('Remake this round', `<form class="stack"><p>#${escape(order.number)}: ${escape(order.items.map(line => line.name).join(', '))}. The bartenders get it to make again. Nothing is charged.</p><label for="remake-reason">Why</label><input type="text" id="remake-reason" name="reason" maxlength="200" required autocomplete="off"><button class="btn btn-primary">Send to the bar</button></form>`, fields => {
    const reason = String(fields.get('reason') ?? '').trim();
    if (!reason) return;
    dialog.close();
    return perform(async () => { await request(`/orders/${encodeURIComponent(orderId)}/remake`, { method: 'POST', body: { reason } }); await reloadGuest(); }, 'Sent to the bartenders to remake.');
  });
}

function disputeClose(id) {
  const entry = state.guest?.disputes.find(item => item.id === id) ?? state.dashboard?.disputes?.find(item => item.id === id);
  if (!entry) return;
  const choice = (value, label, checked = false) => `<label class="check-field"><input type="radio" name="outcome" value="${value}"${checked ? ' checked' : ''} required><span>${label}</span></label>`;
  openDialog('Close this problem', `<form class="stack"><p>#${escape(entry.number)} · ${escape(disputeKinds[entry.kind])}${entry.note ? `: “${escape(entry.note)}”` : ''}</p><fieldset class="stack"><legend>What you did</legend>${choice('refunded', 'Refunded')}${choice('remade', 'Remade')}${choice('no_action', 'No action')}</fieldset><label for="outcome-note">Note (managers only)</label><input type="text" id="outcome-note" name="note" maxlength="300" autocomplete="off"><button class="btn btn-primary">Close problem</button></form>`, fields => {
    const outcome = fields.get('outcome');
    if (!outcome) return;
    dialog.close();
    return perform(async () => { state.guest = await request(`/disputes/${encodeURIComponent(id)}/close`, { method: 'POST', body: { outcome, note: String(fields.get('note') ?? '').trim() } }); }, 'Closed. The guest sees the outcome.');
  });
}

// The guest's side: "Something wrong?" on any of their rounds, with no time limit (owner decision).
const disputeGuestWords = { refunded: 'a refund was made', remade: 'your drink is being remade', no_action: 'no change was made' };
function disputeBox(order) {
  if (order.dispute?.state === 'open') return '<p class="dispute-status">A manager is looking at this.</p>';
  const closed = order.dispute?.state === 'closed' ? `<p class="dispute-status">A manager looked at this: ${escape(disputeGuestWords[order.dispute.outcome] ?? 'closed')}.</p>` : '';
  const paid = ['capture_confirmed', 'partially_refunded', 'fully_refunded', 'refund_requested', 'refund_outcome_unknown'].includes(order.payment.state) || order.fulfillment === 'served';
  return `${closed}${paid ? option('Something wrong?', 'dispute-open', order.id, { className: 'btn btn-small', disabled: prohibited() }) : ''}`;
}
function disputeOpen(id) {
  const order = findOrder(id);
  if (!order) return;
  const choice = (value, label) => `<label class="check-field"><input type="radio" name="kind" value="${value}" required><span>${label}</span></label>`;
  openDialog('Something wrong?', `<form class="stack"><p>Tell the bar what went wrong with #${escape(order.number)}. A manager looks at it; nothing is charged.</p><fieldset class="stack"><legend>What happened</legend>${choice('wrong_drink', 'Wrong drink')}${choice('never_got', 'Never got it')}${choice('charged_twice', 'Charged twice')}${choice('other', 'Something else')}</fieldset><label for="dispute-note">Anything to add (optional)</label><input type="text" id="dispute-note" name="note" maxlength="300" autocomplete="off"><button class="btn btn-primary">Send to a manager</button></form>`, fields => {
    const kind = fields.get('kind');
    if (!kind) return;
    dialog.close();
    return perform(async () => { await saveOrder(await request(`/orders/${encodeURIComponent(id)}/dispute`, { method: 'POST', body: { kind, note: String(fields.get('note') ?? '').trim() } })); }, 'Sent. A manager will look at it.');
  });
}

// A bartender's remakes: rounds a manager sent back to be made again, oldest first.
function remakeQueue() {
  if (!state.remakes?.length) return '';
  return `<section class="remake-queue" aria-label="Remakes"><h3>Remake</h3>${state.remakes.map(entry => `<div class="list-row remake-row"><div><strong>#${escape(entry.number)} · ${escape(entry.customerName)}</strong><p>${escape(entry.items.map(item => item.name + (item.modifier ? ` (${item.modifier})` : '')).join(', '))}</p><p class="fine-print">${escape(entry.reason)}</p></div>${option('Remade', 'remake-done', entry.id, { className: 'btn btn-primary', disabled: prohibited(), ariaLabel: `Remade #${entry.number}` })}</div>`).join('')}</section>`;
}

function managerWorkspace() {
  const overview = state.managerView === 'overview';
  const activity = state.managerView === 'activity';
  const menuView = state.managerView === 'menu';
  const closeoutView = state.managerView === 'closeout';
  const staffView = state.managerView === 'staff';
  const prefsView = state.managerView === 'preferences';
  const dashboard = state.dashboard;
  const metrics = dashboard?.metrics;
  const tabs = subnav([
    ['Tonight', 'manager-view', 'overview', overview],
    ['Orders & guests', 'manager-view', 'refunds', !overview && !activity && !menuView && !closeoutView && !staffView && !prefsView],
    ['Close out', 'manager-view', 'closeout', closeoutView],
    ['Menu availability', 'manager-view', 'menu', menuView],
    ['Preferences', 'manager-view', 'preferences', prefsView],
    ['Advanced', 'manager-view', 'activity', activity],
    ...(hosted() ? [[state.payOptions?.platform ? 'Payments, staff & QR' : 'Staff & bar QR', 'manager-view', 'staff', staffView]] : []),
  ], 'Manager views');
  // The bookkeeping numbers live under Advanced; Tonight leads with what a manager acts on.
  const metricGrid = metrics && activity ? `<div class="metric-grid manager-metrics">${metric('Orders', metrics.orders)}${metric('Charged', money(metrics.captured), 'lime')}${metric('Refunded', money(metrics.refunded))}${metric('Waiting for POS', metrics.pendingPos, metrics.pendingPos ? 'amber' : '')}${metric('Payments to check', metrics.uncertainPayments, metrics.uncertainPayments ? 'amber' : '')}${metric('Books', metrics.ledgerBalance ? money(metrics.ledgerBalance) : 'Balanced', metrics.ledgerBalance ? 'amber' : '')}</div>` : '';
  const panel = overview ? `${tonightPanel()}<div class="manager-layout">${controlsPanel()}${integrationPanel(dashboard)}${undoAuditPanel()}</div>` : activity ? syncPanel(dashboard) : menuView ? `<div class="stack">${menuSourcePanel()}${availabilityPanel()}</div>` : closeoutView ? closeoutPanel() : staffView ? staffPanel() : prefsView ? `${preferencesPanel()}${permissionsPanel()}` : `${disputesPanel()}${guestsPanel()}${refundPanel()}`;
  return `<h1 class="sr-only">Venue operations</h1>${tabs}${metricGrid}${panel}`;
}

// Owner: invite staff by link, see who is on the team, remove people. Every manager: the QR to put on the bar.
// The bar's own Square account: guests' payments go straight to the bar. Shown only when the server connects bars to Square.
function squarePanel() {
  if (!state.payOptions?.platform) return '';
  const square = state.squareConnection;
  const heading = panelHeading('Card payments');
  if (!square) return `<section class="panel">${heading}<div class="panel-body"><p>Loading…</p></div></section>`;
  if (!square.connected) {
    const revoked = square.state === 'revoked';
    return `<section class="panel">${heading}<div class="panel-body stack"><p>${revoked ? 'Rounds was removed in Square, so guests can’t pay by card here. Connect again to take payments.'
      : 'Connect the bar’s Square account. Guests then pay the bar directly, and Square deposits the money in the bar’s account as usual.'}</p>
      ${option('Connect Square', 'square-connect', '', { className: 'btn btn-primary', disabled: prohibited() })}</div></section>`;
  }
  const choose = square.locations.length > 1
    ? `<form id="square-location-form" class="invite-form"><div class="field"><label for="square-location">Location that takes Rounds orders</label><select id="square-location" name="locationId">${square.locationId ? '' : '<option value="">Choose a location</option>'}${square.locations.map(place => `<option value="${escape(place.id)}"${place.id === square.locationId ? ' selected' : ''}>${escape(place.name)}</option>`).join('')}</select></div><button class="btn"${prohibited() ? ' disabled' : ''}>Save</button></form>`
    : `<p>Location: <strong>${escape(square.locationName ?? '')}</strong></p>`;
  const waiting = square.locationId ? '' : '<p class="form-error">Choose a location before guests can pay.</p>';
  const problem = square.problem ? '<p class="fine-print">Square needs attention: Rounds couldn’t renew access. It keeps working for now; the owner has been told.</p>' : '';
  return `<section class="panel">${heading}<div class="panel-body stack"><p>Connected to <strong>${escape(square.businessName ?? 'your Square account')}</strong>${square.environment === 'sandbox' ? ' (Square sandbox: test cards only)' : ''}.</p>
    ${choose}${waiting}${problem}${square.applePay === 'verified' ? '<p class="fine-print">Apple Pay is ready.</p>' : ''}
    ${option('Disconnect Square', 'square-disconnect', '', { className: 'btn btn-small btn-danger', disabled: prohibited() })}</div></section>`;
}

function staffPanel() {
  const venueName = state.options?.venues?.[state.venueId] ?? 'this bar';
  const qr = `<section class="panel">${panelHeading('Bar QR')}<div class="panel-body bar-qr">${state.venueQr
    ? `<img src="${escape(state.venueQr)}" alt="QR code that opens Rounds at ${escape(venueName)}"><div class="stack"><p>Print this and put it on the bar. Guests scan it with their phone camera to open the ${escape(venueName)} menu and sign in.</p><a class="btn" href="${escape(state.venueQr)}" download="${escape(state.venueId)}-bar-qr.svg">Download QR</a></div>`
    : '<p>Loading the QR…</p>'}</div></section>`;
  if (!state.account?.owner) return `<div class="stack">${squarePanel()}${qr}<section class="panel">${panelHeading('Staff')}<div class="panel-body"><p>Only the owner can invite or remove staff.</p></div></section></div>`;
  const admin = state.staffAdmin;
  const roleName = role => role === 'manager' ? 'Manager' : 'Bartender';
  const members = admin?.members ?? [];
  const invites = admin?.invites ?? [];
  const link = state.inviteLink ? `<div class="invite-link" role="status"><p><strong>Invite for ${escape(state.inviteLink.name)} (${roleName(state.inviteLink.role)})</strong>. Send this link to them. It works once, for 7 days.</p>
      <input class="id-text" readonly value="${escape(state.inviteLink.link)}" aria-label="Invite link"><div class="button-row">${option('Copy link', 'copy-invite', '', { className: 'btn btn-small' })}${navigator.share ? option('Share', 'share-invite', '', { className: 'btn btn-small' }) : ''}</div></div>` : '';
  const form = `<form id="invite-form" class="invite-form"><div class="field"><label for="invite-name">Name</label><input id="invite-name" name="name" required maxlength="60" autocomplete="off"></div>
      <div class="field"><label for="invite-role">Role</label><select id="invite-role" name="role"><option value="bartender">Bartender</option><option value="manager">Manager</option></select></div>
      <button class="btn btn-primary"${prohibited() ? ' disabled' : ''}>Create invite link</button></form>`;
  const memberRows = members.length ? members.map(member => `<div class="list-row"><div><strong>${escape(member.name)}</strong><p>${roleName(member.role)}${member.email ? `, ${escape(member.email)}` : ''}</p></div>${option('Remove', 'staff-remove', member.id, { className: 'btn btn-small btn-danger', disabled: prohibited() })}</div>`).join('')
    : empty('No staff yet', 'Invite your bartenders and managers. They sign in with their own accounts.');
  const inviteRows = invites.map(invite => `<div class="list-row"><div><strong>${escape(invite.name)}</strong><p>${roleName(invite.role)} invite, expires ${escape(timestamp(invite.expiresAt))}</p></div>${option('Withdraw', 'invite-revoke', invite.id, { className: 'btn btn-small', disabled: prohibited() })}</div>`).join('');
  const grant = `<form id="grant-form" class="invite-form"><div class="field"><label for="grant-email">Their Rounds email</label><input id="grant-email" name="email" type="email" required autocomplete="off"></div>
      <div class="field"><label for="grant-role">Role</label><select id="grant-role" name="role"><option value="bartender">Bartender</option><option value="manager">Manager</option></select></div>
      <button class="btn"${prohibited() ? ' disabled' : ''}>Add to staff</button></form>`;
  return `<div class="manager-layout">${squarePanel()}
    <section class="panel">${panelHeading('Invite staff')}<div class="panel-body stack">${form}${link}<h3>Already on Rounds?</h3><p class="fine-print">If they made their own account, add them by email.</p>${grant}</div></section>
    <section class="panel">${panelHeading('Team', chip(`${members.length} ${members.length === 1 ? 'person' : 'people'}`))}<div class="panel-body stack">${memberRows}${inviteRows ? `<h3>Pending invites</h3>${inviteRows}` : ''}</div></section>
  </div>${qr}`;
}

async function staffCall(path, body, success) {
  return perform(async () => {
    const result = await request(path, { method: 'POST', body });
    if (result?.link) state.inviteLink = result;
    else state.staffAdmin = result;
    if (result?.link) state.staffAdmin = await request('/staff');
    return result;
  }, success);
}

function controlsPanel() {
  if (!state.config) return `<section class="panel">${panelHeading('Service controls')}${empty('Settings didn’t load', 'They load when Rounds reconnects.')}</section>`;
  const toggle = ([key, label, detail]) => `<div class="control-row"><div><strong>${label}</strong><p>${detail}</p></div><button type="button" class="switch" role="switch" aria-label="${label}" aria-checked="${Boolean(state.config[key])}" data-action="config-toggle" data-value="${key}"${prohibited() ? ' disabled' : ''}><span></span></button></div>`;
  const service = [
    ['paused', 'Pause new orders', 'Already claimed orders can finish service. New claims are paused.'],
    ['rushMode', 'Rush mode', 'Show a rush notice in the customer menu.'],
  ];
  const rehearsal = [
    ['posOffline', 'Simulate POS outage', 'Keep POS work in the durable sync queue.'],
    ['captureFailure', 'Fail next capture', 'Trigger one simulated capture failure.'],
  ];
  const tools = `<details class="rehearsal"${state.rehearsalOpen ? ' open' : ''}><summary>Rehearsal tools <span class="chip">Simulation only</span></summary><div class="stack">${rehearsal.map(toggle).join('')}</div></details>`;
  return `<section class="panel">${panelHeading('Service controls')}<div class="panel-body stack">${service.map(toggle).join('')}${tools}
    <form id="capacity-form" class="capacity-form"><label for="capacity">Queue capacity, estimated seconds</label><div><input id="capacity" name="seconds" type="number" inputmode="numeric" min="30" max="3600" value="${escape(state.config.capacitySeconds)}" required${prohibited() ? ' disabled' : ''}><button class="btn"${prohibited() ? ' disabled' : ''}>Save</button></div></form>
    <p class="fine-print">How the bar runs (ID checks, tabs, seats, POS and tax) is set in Preferences.</p></div></section>`;
}

function availabilityPanel() {
  if (!state.menu.length) return `<section class="panel">${panelHeading('Menu availability')}${empty('The menu didn’t load', 'It loads when Rounds reconnects.')}</section>`;
  const off = state.menu.filter(item => !item.available).length;
  const rows = [...state.menu].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)).map(item => `<div class="control-row"><div><strong>${escape(item.name)}</strong><p>${escape(item.category)}, ${money(item.price)}</p></div><button type="button" class="switch" role="switch" aria-label="${escape(`${item.name} available`)}" aria-checked="${Boolean(item.available)}" data-action="item-toggle" data-value="${escape(item.id)}"${prohibited() ? ' disabled' : ''}><span></span></button></div>`).join('');
  return `<section class="panel">${panelHeading('Menu availability', chip(off ? `${off} unavailable` : 'All available', off ? 'warning' : ''))}<div class="panel-body stack"><p class="fine-print">Turning a drink off blocks new checkouts for it. Orders already authorized keep their items; bartenders see a warning when they review them.</p><div class="availability-list">${rows}</div></div></section>`;
}

function integrationPanel(dashboard) {
  const integrations = dashboard?.integrations ?? [];
  const reconciliation = dashboard?.reconciliation ?? [];
  return `<section class="panel">${panelHeading('Integrations & reconciliation')}<div class="panel-body stack">
    ${integrations.length ? integrations.map(item => `<div class="list-row"><div><strong>${escape(item.name)}</strong><p>${escape(item.detail)}</p></div>${chip(human(item.state))}</div>`).join('') : '<p class="fine-print">Integration status is unavailable.</p>'}
    ${'Notification' in window && 'serviceWorker' in navigator && Notification.permission !== 'granted' && state.pushKey ? `<div class="list-row"><div><strong>Alerts on this phone</strong><p>Stuck payments, failed captures, chargebacks and reconciliation errors, as they happen.</p></div>${option('Turn on', 'manager-notify', '', { className: 'btn btn-small btn-quiet' })}</div>` : ''}
    <div class="reconcile-action"><p>${squareOn() ? 'Compare every recent payment with Square’s own records, and review unresolved operations.' : 'Compare simulator records with the local ledger and review unresolved operations.'}</p>${squareOn() ? option('Check with Square', 'provider-check', '', { className: 'btn btn-primary', disabled: prohibited() }) : option('Run reconciliation', 'reconcile', '', { className: 'btn btn-primary', disabled: prohibited() })}</div>
    ${reconciliation.length ? `<div class="stack issues">${reconciliation.map(issue => `<div class="issue"><div>${chip(human(issue.severity ?? 'Review'), 'warning')}<strong>${escape(human(issue.code))}</strong></div><p>${escape(issue.message)}</p>${issue.orderId ? `<p class="id-text">${escape(issue.orderId)}</p>` : ''}</div>`).join('')}</div>` : '<p class="fine-print">Settlement remains unverified.</p>'}</div></section>`;
}

// Tonight's orders come with every refresh; older ones (a refund from a past night) load a page at a time on request.
function refundPanel() {
  const tonight = new Set(state.orders.map(order => order.id));
  const orders = [...state.orders].sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
    .concat(state.olderOrders.filter(order => !tonight.has(order.id)));
  const more = state.olderBefore === null
    ? '<p class="fine-print">No older orders.</p>'
    : `<div class="button-row">${option(state.olderBefore === undefined ? 'Show older orders' : 'Show more older orders', 'older-orders', '', { className: 'btn btn-small' })}</div>`;
  if (!orders.length) return `<section class="panel">${panelHeading('Venue orders')}${empty('No orders tonight', 'Orders appear here after customers authorize them.')}<div class="panel-body">${more}</div></section>`;
  return `<section class="panel">${panelHeading('Venue orders', chip(count(orders.length, 'order')))}<div class="panel-body manager-orders">${orders.map(order => {
    const payment = order.payment.state;
    const refundable = ['capture_confirmed', 'partially_refunded'].includes(payment) && order.money.total > (order.payment.refunded ?? 0);
    const pending = state.refunds[order.id];
    const cancelable = payment === 'authorization_confirmed' && !order.ownerId && order.fulfillment === 'waiting';
    const transferable = order.ownerId && payment === 'capture_confirmed' && (['preparing', 'ready'].includes(order.fulfillment) || resumable(order));
    const actions = [cancelable ? option('Cancel', 'cancel-order', order.id, { className: 'btn btn-small btn-danger', disabled: prohibited() }) : '', transferable ? option('Transfer', 'transfer', order.id, { className: 'btn btn-small', disabled: prohibited() }) : '',
      resumable(order) ? option('Resume', 'resume', order.id, { className: 'btn btn-small', disabled: prohibited(), ariaLabel: `Resume order ${tag(order)}` }) : '',
      pending || refundable ? option(pending ? 'Retry refund' : 'Refund', 'refund', order.id, { className: 'btn btn-small', disabled: prohibited() || !state.durable }) : '',
      order.customerId ? option('Guest', 'guest-open', order.customerId, { className: 'btn btn-small', disabled: prohibited(), ariaLabel: `Guest page: ${order.customerName}` }) : '',
      order.customerId ? option(order.vip ? 'Remove VIP' : 'Mark VIP', 'vip', `${order.customerId}|${order.vip ? 0 : 1}`, { className: 'btn btn-small', disabled: prohibited(), ariaLabel: `${order.vip ? 'Remove VIP' : 'Mark VIP'}: ${order.customerName}` }) : ''].join('');
    return `<article class="manager-order">${identity(order)}<div class="manager-order-info"><h3>${escape(order.customerName)}</h3><p>${escape(timestamp(order.createdAt))}, ${escape(staffName(order.ownerId) ?? 'Unassigned')}</p><div class="chip-row">${order.vip ? chip('VIP', 'vip') : ''}${paymentChip(order)}${chip(human(order.fulfillment))}${issueChip(order)}${chip(`POS ${human(order.pos.state).toLowerCase()}`)}</div></div>
      <div class="manager-order-actions"><strong>${money(order.money.total)}</strong>${order.payment.refunded ? `<p>${money(order.payment.refunded)} refunded</p>` : ''}${actions ? `<div class="button-row">${actions}</div>` : ''}</div></article>`;
  }).join('')}${more}</div></section>`;
}

// Older orders for the manager, newest first, fifty at a time.
async function loadOlderOrders() {
  if (state.olderBefore === null || state.session?.actor.role !== 'manager') return;
  const version = workspaceVersion;
  try {
    const page = await request(state.olderBefore === undefined ? '/order-history' : `/order-history/${state.olderBefore}`);
    if (version !== workspaceVersion) return;
    state.olderOrders = mergeOrders(state.olderOrders, page.orders);
    state.olderBefore = page.before;
    render();
  } catch (error) {
    if (version === workspaceVersion) toast(error.message, 'warning');
  }
}

// A refund this device started is kept until its answer is known; its order must stay on screen to retry it with the
// same key, even when the order is older than tonight's list.
const refundMisses = new Set();
async function loadRefundOrders(version) {
  const missing = Object.keys(state.refunds ?? {}).filter(id => !findOrder(id) && !refundMisses.has(id));
  if (!missing.length) return;
  const found = (await Promise.all(missing.map(id => request(`/orders/${encodeURIComponent(id)}`)
    .catch(error => { if (error.status === 404) refundMisses.add(id); return null; })))).filter(Boolean);
  if (version !== workspaceVersion || !found.length) return;
  state.olderOrders = mergeOrders(state.olderOrders, found);
  render();
}

function mergeOrders(list, additions) {
  const added = new Map(additions.map(order => [order.id, order]));
  return [...list.map(order => added.get(order.id) ?? order), ...additions.filter(order => !list.some(entry => entry.id === order.id))]
    .sort((a, b) => b.number - a.number);
}

function syncPanel(dashboard) {
  const outbox = dashboard?.outbox ?? [];
  const events = dashboard?.events ?? [];
  return `<div class="manager-layout"><section class="panel">${panelHeading('POS sync queue', chip(count(outbox.length, 'record')))}<div class="panel-body stack"><div class="button-row">${option('Run sync', 'sync', '', { className: 'btn btn-primary', disabled: prohibited() })}</div>
    ${outbox.length ? `<div class="scroll-list">${outbox.map(entry => `<div class="list-row"><div><strong>${escape(human(entry.type))}</strong><p>${count(entry.attempts ?? 0, 'attempt')}, ${escape(timestamp(entry.lastAttemptAt ?? entry.createdAt))}</p>${entry.lastError ? `<p class="inline-warning">${escape(entry.lastError)}</p>` : ''}${entry.orderId ? `<p class="id-text">${escape(entry.orderId)}</p>` : ''}</div>${chip(human(entry.state), /blocked|retry|failed/.test(entry.state) ? 'warning' : '')}</div>`).join('')}</div>` : empty('No sync records', 'Captured orders create POS records for the local simulator.')}</div></section>
    <section class="panel">${panelHeading('Event log', chip(count(events.length, 'event')))}<div class="panel-body">${events.length ? `<div class="scroll-list">${events.map(event => `<div class="list-row"><div><strong>${escape(human(event.type))}</strong><p>${escape(event.actorId ? staffName(event.actorId) : 'System')}, ${escape(timestamp(event.createdAt))}</p>${event.detail?.reason && event.type === 'closeout_waived' ? `<p>Reason: ${escape(event.detail.reason)}</p>` : ''}${event.orderId ? `<p class="id-text">${escape(event.orderId)}</p>` : ''}</div>${event.version === undefined || event.version === null ? '' : chip(`v${event.version}`)}</div>`).join('')}</div>` : empty('No events yet', 'Order and venue changes will appear here.')}</div></section></div>`;
}

// Toast menu source and nightly close-out (manager only). Live data; nothing here is cached for offline use.
const routeLabels = { simulator: 'Simulator', toast_closeout: 'Toast nightly close-out' };
const blockedLabels = {
  hidden_on_pos: 'Hidden from the Toast register, so it can’t be rung in at close-out',
  variable_price: 'Price varies by size or is entered at the register', time_based_price: 'Happy-hour or time-based price',
  required_modifiers: 'Needs a required modifier choice', priced_modifiers: 'Has modifiers that change the price', tax_rate_differs: 'Uses a different tax rate',
};
const closeoutStateLabels = { draft: 'Superseded', issued: 'Issued', entered: 'Entered', verified: 'Verified', discrepancy: 'Discrepancy', waived: 'Waived' };
const simulatedEntries = [['none', 'Correct entry'], ['wrong_quantity', 'Wrong quantity'], ['missing_item', 'Missing item'], ['wrong_tip', 'Wrong tip'], ['duplicate', 'Entered twice'], ['next_day', 'Entered next day'], ['voided', 'Check voided']];
const findingLabels = {
  not_found: 'Check not found', voided_check: 'Check voided', entered_on_wrong_date: 'Wrong business date', duplicate_check: 'Entered twice',
  missing_item: 'Missing item', quantity_mismatch: 'Wrong quantity', price_mismatch: 'Wrong price', unexpected_item: 'Extra item',
  amount_mismatch: 'Amount differs', tip_mismatch: 'Wrong tip',
};
const checkErrors = {
  toast_credentials: 'Toast refused the credentials or scope', toast_rate_limit: 'Toast rate limit reached', toast_outcome_unknown: 'Toast did not respond',
  toast_rejected: 'Toast rejected the request', toast_schema: 'Toast sent an unreadable response', toast_unavailable: 'No Toast connection is set up',
  payment_type_missing: 'No Rounds payment type ID is set',
};
const frozenStates = new Set(['entered', 'verified', 'discrepancy', 'waived']);

// A printable code per seat or table (Preferences). One at a time: the manager picks which.
async function loadSpotQr(spot = state.spotQr?.spot) {
  if (state.managerView !== 'preferences' || !hosted() || !state.config) return;
  const spots = [...Array.from({ length: state.config.barSeats ?? 0 }, (_, index) => `bar-${index + 1}`), ...Array.from({ length: state.config.tables ?? 0 }, (_, index) => `table-${index + 1}`)];
  const pick = spots.includes(spot) ? spot : spots[0];
  if (!pick || (state.spotQr?.spot === pick && state.spotQr.url)) return;
  state.spotQr = { spot: pick, url: '' };
  try {
    const url = URL.createObjectURL(await request(`/venue-qr?spot=${encodeURIComponent(pick)}`, { format: 'blob' }));
    if (state.spotQr?.spot === pick) { state.spotQr = { spot: pick, url }; render(); }
  } catch (error) { toast(error.message, 'warning'); }
}

let extrasVersion = 0;
async function loadExtras({ redraw = true } = {}) {
  if (state.managerView === 'preferences') loadSpotQr();
  if (state.session?.actor.role !== 'manager' || !['menu', 'closeout', 'staff'].includes(state.managerView) || !navigator.onLine) return;
  const version = ++extrasVersion;
  const workspace = workspaceVersion;
  try {
    const changes = {};
    if (state.managerView === 'staff') {
      if (!state.venueQr) changes.venueQr = URL.createObjectURL(await request('/venue-qr', { format: 'blob' }));
      if (state.account?.owner) changes.staffAdmin = await request('/staff');
      if (state.payOptions?.platform) changes.squareConnection = await request('/square/connection');
    }
    if (!state.bridge && state.managerView !== 'staff') changes.bridge = await request('/bridge/status');
    if (state.managerView === 'menu') changes.menuSource = await request('/menu/source');
    if (state.managerView === 'closeout') {
      const list = await request('/closeouts');
      const date = state.closeoutDate || list.businessDate;
      changes.closeouts = list;
      changes.closeoutDate = date;
      changes.closeoutDraft = await request(`/closeouts/draft/${date}`);
    }
    if (version !== extrasVersion || workspace !== workspaceVersion) return;
    const changed = Object.keys(changes).some(key => JSON.stringify(state[key]) !== JSON.stringify(changes[key]));
    Object.assign(state, changes);
    if (changed && redraw && !state.busy) render();
  } catch (error) {
    if (version !== extrasVersion) return;
    if (error.status === 401) state.sessionExpired = true;
    if (redraw) toast(error.message, 'warning');
  }
}

function extraAction(path, body, success, after) {
  return perform(async () => {
    const result = await request(`/${path}`, { method: 'POST', body });
    if (Array.isArray(result)) {
      state.menu = result;
      await write(catalogKey(), { items: result, config: state.config, mode: 'simulation' });
    }
    after?.(result);
    await loadExtras({ redraw: false });
    return result;
  }, success);
}

// Manager → Preferences: how this bar runs. Every switch is enforced by the server; the app only shows it.
// Bartender permissions, per person (owner decisions 2026-12-11: refunds and 86 only if the manager grants them, with the
// manager's limits). The server enforces each one; this panel only sets them.
const grantLabels = [
  ['refund', 'Refunds', 'Refund rounds, up to the limits below.'],
  ['eighty_six', '86 a drink', 'Take a drink off the menu, and put it back.'],
  ['undo_others', 'Undo others’ hand-offs', 'The same night, like their own. Each one is in your undo log.'],
  ['history_all', 'Whole-bar history', 'See every bartender’s rounds tonight, not only their own.'],
];
function permissionsPanel() {
  const grants = state.dashboard?.grants ?? [];
  const bartenders = (state.directory.length ? state.directory : []).filter(person => person.role === 'bartender');
  if (!bartenders.length) return '';
  const off = prohibited() ? ' disabled' : '';
  const forms = bartenders.map(person => {
    const mine = Object.fromEntries(grants.filter(row => row.userId === person.id).map(row => [row.grant, row]));
    const dollars = cents => cents ? (cents / 100).toFixed(2) : '';
    const checks = grantLabels.map(([key, label, hint]) => `<label class="check-field"><input type="checkbox" name="${key}"${mine[key] ? ' checked' : ''}${off}><span>${label}<small>${hint}</small></span></label>`).join('');
    return `<form class="grant-form stack" data-user="${escape(person.id)}"><h3>${escape(person.name)}</h3>${checks}
      <div class="name-grid"><div class="field"><label for="per-order-${escape(person.id)}">Refund limit per order ($)</label><input id="per-order-${escape(person.id)}" name="perOrder" type="text" inputmode="decimal" placeholder="No limit" value="${dollars(mine.refund?.perOrder)}"${off}></div>
      <div class="field"><label for="per-shift-${escape(person.id)}">Refund limit per night ($)</label><input id="per-shift-${escape(person.id)}" name="perShift" type="text" inputmode="decimal" placeholder="No limit" value="${dollars(mine.refund?.perShift)}"${off}></div></div>
      ${option(`Save ${escape(person.name)}’s permissions`, 'grant-save', person.id, { className: 'btn', disabled: prohibited() })}</form>`;
  }).join('');
  return `<section class="panel" id="permissions">${panelHeading('Bartender permissions')}<div class="panel-body stack"><p class="fine-print">Everything else (claim, make, hand off, tabs) every bartender can do. Changes are logged.</p>${forms}</div></section>`;
}

function saveGrants(userId) {
  const form = [...document.querySelectorAll('.grant-form')].find(entry => entry.dataset.user === userId);
  if (!form) return;
  const data = new FormData(form);
  const limit = name => { const text = String(data.get(name) ?? '').trim(); return text ? asCents(text) : null; };
  const [perOrder, perShift] = [limit('perOrder'), limit('perShift')];
  if ([perOrder, perShift].some(value => value !== null && (!Number.isSafeInteger(value) || value < 1))) { toast('Enter refund limits in dollars, like 15 or 15.00, or leave them empty.', 'warning'); return; }
  return perform(async () => {
    for (const [grant] of grantLabels) {
      const on = data.get(grant) === 'on';
      await request('/grants', { method: 'POST', body: { userId, grant, on, ...(grant === 'refund' && on ? { perOrder, perShift } : {}) } });
    }
    await loadExtras({ redraw: false });
  }, 'Permissions saved.');
}

// Every undo, by bartender, with specifics (user, 2026-12-11): undone hand-offs, drinks marked not made after being made, and
// drinks taken off an open tab. Last 24 hours or 7 days. Three or more by one person is marked.
const sinceWords = seconds => (seconds === null || seconds === undefined ? 'some time' : seconds < 90 ? `${seconds} s`
  : seconds < 5400 ? `${Math.round(seconds / 60)} min` : `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`);
const undoKinds = {
  handoff: { verb: 'Undid a hand-off', original: 'handed it off' },
  made: { verb: 'Marked a drink not made', original: 'marked it made' },
  tab: { verb: 'Took a drink off a tab', original: 'poured it' },
};
function undoAuditPanel() {
  const undos = state.dashboard?.undos;
  if (!undos) return '';
  const week = state.undoRange === 'week';
  const entries = undos.entries.filter(entry => week || Date.now() - entry.at < 24 * 3600_000);
  const range = `<div class="make-by" role="group" aria-label="Undo log range">${[['day', 'Last 24 h'], ['week', '7 days']].map(([key, label]) => option(label, 'undo-range', key, { className: `make-by-button${(week ? 'week' : 'day') === key ? ' selected' : ''}`, pressed: (week ? 'week' : 'day') === key })).join('')}</div>`;
  const people = new Map();
  for (const entry of entries) people.set(entry.actorId, [...(people.get(entry.actorId) ?? []), entry]);
  const groups = [...people.entries()].sort((a, b) => b[1].length - a[1].length).map(([actorId, list]) => {
    const counts = Object.keys(undoKinds).map(kind => [kind, list.filter(entry => entry.kind === kind).length]).filter(([, n]) => n)
      .map(([kind, n]) => `${n} ${kind === 'handoff' ? `hand-off${n > 1 ? 's' : ''}` : kind === 'made' ? 'not made' : `tab drink${n > 1 ? 's' : ''}`}`).join(', ');
    const rows = list.map(entry => {
      const kind = undoKinds[entry.kind] ?? undoKinds.handoff;
      const where = entry.kind === 'tab' ? `${entry.guest ? `${entry.guest}’s tab` : 'A tab'}` : `#${entry.orderNumber}${entry.guest && entry.guest !== 'Guest' ? `, ${entry.guest}` : ''}`;
      const drinks = (entry.drinks ?? []).join(', ') + (entry.cents !== null && entry.cents !== undefined ? ` (${money(entry.cents)})` : '');
      const by = entry.originalBy ? (entry.originalBy === actorId ? 'they' : staffName(entry.originalBy)) : 'someone';
      return `<div class="list-row undo-row"><div><strong>${escape(kind.verb)}</strong><p>${escape(where)}${drinks ? ` · ${escape(drinks)}` : ''}</p><p class="fine-print">${escape(clock(entry.at))} · ${escape(sinceWords(entry.secondsAfter))} after ${escape(by)} ${escape(kind.original)}</p></div></div>`;
    }).join('');
    return `<details class="undo-person"${people.size <= 3 ? ' open' : ''}><summary><strong>${escape(staffName(actorId))}</strong> ${chip(`${list.length} undo${list.length > 1 ? 's' : ''}`, list.length >= 3 ? 'warning' : '')} <span class="fine-print">${escape(counts)}</span></summary>${rows}</details>`;
  }).join('');
  return `<section class="panel" aria-label="Undo log">${panelHeading('Undo log', chip(entries.length ? `${entries.length} ${week ? 'in 7 days' : 'in 24 h'}` : 'None', [...people.values()].some(list => list.length >= 3) ? 'warning' : ''))}<div class="panel-body stack">${range}${entries.length ? groups : `<p class="fine-print">No undos ${week ? 'in the last 7 days' : 'in the last 24 hours'}. Each undone hand-off, drink marked not made, and drink taken off a tab shows here by bartender: what, for whom, and how long after.</p>`}</div></section>`;
}

function preferencesPanel() {
  const config = state.config;
  if (!config) return `<section class="panel">${panelHeading('Preferences')}${empty('Preferences didn’t load', 'They load when Rounds reconnects.')}</section>`;
  const off = prohibited() ? ' disabled' : '';
  const check = (name, label, hint = '') => `<label class="check-field"><input type="checkbox" name="${name}"${config[name] ? ' checked' : ''}${off}><span>${label}${hint ? `<small>${hint}</small>` : ''}</span></label>`;
  const number = (id, name, label, value, min, max, step = 1) => `<div class="field"><label for="${id}">${label}</label><input id="${id}" name="${name}" type="number" inputmode="numeric" min="${min}" max="${max}" step="${step}" value="${escape(value)}"${off}></div>`;
  const routes = Object.entries(routeLabels).map(([value, label]) => `<option value="${value}"${config.posRoute === value ? ' selected' : ''}>${label}</option>`).join('');
  const rankChoice = (value, label, hint) => `<label class="check-field"><input type="radio" name="claimRanking" value="${value}"${(config.claimRanking ?? 'smart') === value ? ' checked' : ''}${off}><span>${label}<small>${hint}</small></span></label>`;
  const vips = state.dashboard?.vips ?? [];
  const vipList = `<div class="vip-list"><h3>VIPs at this bar</h3>${vips.length
    ? `<ul>${vips.map(entry => `<li><span>${escape(entry.name)}</span>${option('Remove', 'vip', `${entry.customerId}|0`, { className: 'btn btn-small', disabled: prohibited(), ariaLabel: `Remove VIP: ${entry.name}` })}</li>`).join('')}</ul>`
    : '<p class="fine-print">None yet. Mark a guest as a VIP from their order in Orders.</p>'}</div>`;
  const idChoice = (value, label, hint) => `<label class="check-field"><input type="radio" name="idCheck" value="${value}"${config.idCheck === value ? ' checked' : ''}${off}><span>${label}<small>${hint}</small></span></label>`;
  const spots = [...Array.from({ length: config.barSeats ?? 0 }, (_, index) => `bar-${index + 1}`), ...Array.from({ length: config.tables ?? 0 }, (_, index) => `table-${index + 1}`)];
  const codes = !spots.length ? '<p class="fine-print">Set a number of seats or tables, save, and a code for each appears here to print.</p>'
    : !hosted() ? '<p class="fine-print">Seat and table codes print from the hosted app (manager sign-in).</p>'
    : `<div class="field"><label for="spot-pick">Code to print</label><select id="spot-pick">${spots.map(spot => `<option value="${spot}"${state.spotQr?.spot === spot ? ' selected' : ''}>${spotLabel(spot)}</option>`).join('')}</select></div>
      <div class="bar-qr">${state.spotQr?.url ? `<img src="${escape(state.spotQr.url)}" alt="QR code for ${escape(spotLabel(state.spotQr.spot))}"><a class="btn" href="${escape(state.spotQr.url)}" download="${escape(`${state.venueId}-${state.spotQr.spot}.svg`)}">Download ${escape(spotLabel(state.spotQr.spot))}</a>` : '<p>Loading the code…</p>'}</div>`;
  return `<form id="settings-form" class="settings-form preferences stack">
    <section class="panel">${panelHeading('Age and ID')}<div class="panel-body stack">
      ${idChoice('bartender', 'The bartender checks each guest’s ID', 'A box to tick before claiming a round, handing it off, or pouring on a tab.')}
      ${idChoice('door', 'IDs are checked at the door or with wristbands', 'No ID box for bartenders. The record shows the door check.')}
      <p class="fine-print">Guests always confirm they’re 21 or older in the app before they order or open a tab.</p></div></section>
    <section class="panel">${panelHeading('Rounds')}<div class="panel-body stack">
      ${check('roundsEnabled', 'Guests can order rounds ahead and pick them up', 'Off: a tabs-only bar.')}
      ${number('max-open', 'maxOpenRounds', 'Rounds, or drink requests on a tab, one guest can have waiting', config.maxOpenRounds ?? 3, 1, 5)}
      ${check('pickupScan', 'Claim rounds only by scanning the guest’s pickup QR', 'Stops a round going to the wrong person on a busy night.')}
      ${check('allowTransfers', 'Bartenders can hand a round to another bartender', 'Managers always can.')}</div></section>
    <section class="panel">${panelHeading('Rounds to claim')}<div class="panel-body stack">
      <p class="fine-print">The order bartenders see waiting rounds in. A head start counts as if the guest had ordered that many minutes earlier, so nobody waits forever.</p>
      ${rankChoice('smart', 'VIPs and big tippers get a head start', 'Then whoever has waited longest.')}
      ${rankChoice('fifo', 'First come, first served', 'No head starts.')}
      ${number('vip-head', 'vipHeadStart', 'VIP head start (minutes)', config.vipHeadStart ?? 5, 0, 15)}
      ${number('tip-head', 'tipHeadStart', 'Big-tip head start (minutes)', config.tipHeadStart ?? 2, 0, 10)}
      ${number('big-tip', 'bigTipPercent', 'A big tip is at least (%)', (config.bigTipBps ?? 2500) / 100, 15, 50)}
      ${vipList}</div></section>
    <section class="panel">${panelHeading('Bar tabs')}<div class="panel-body stack">
      ${check('tabsEnabled', 'Guests can open a tab')}
      ${check('tabSelfOrder', 'Guests order onto their tab from their phone', 'Each drink waits for a bartender to pour it, and only poured drinks are charged.')}
      ${check('tabSavedCards', 'Guests can save their card so a full tab adds room by itself')}
      ${check('walkoutClose', `Bartenders can close a tab at ${tabCapBps() / 100}% when the guest left`, 'After asking the guest on their phone and a 15-minute wait. Off: the tab waits for last call.')}
      ${number('tab-hold', 'tabHold', 'Tab hold ($)', (config.tabHold ?? 6000) / 100, 20, 500)}
      ${number('tab-close-hour', 'tabCloseHour', 'Last call (hour, 0–23)', config.tabCloseHour ?? 2, 0, 23)}
      ${number('tab-grace', 'tabGraceMinutes', 'Auto-close after last call (minutes)', config.tabGraceMinutes ?? 60, 0, 180, 5)}
      <p class="fine-print">A drink goes on a tab only if the tab still fits in the hold at a ${tabCapBps() / 100}% tip. Guests can raise their own limit.</p></div></section>
    <section class="panel">${panelHeading('Seats and tables')}<div class="panel-body stack">
      <p class="fine-print">Print a code for each seat and table. A guest who scans one opens a tab with no help from staff, and bartenders see where they are sitting.</p>
      <div class="name-grid">${number('bar-seats', 'barSeats', 'Seats at the bar', config.barSeats ?? 0, 0, 60)}${number('tables', 'tables', 'Tables', config.tables ?? 0, 0, 60)}</div>
      ${codes}</div></section>
    <section class="panel">${panelHeading('POS and tax')}<div class="panel-body stack">
      <div class="field"><label for="pos-route">POS route</label><select id="pos-route" name="posRoute"${off}>${routes}</select></div>
      <div class="field"><label for="tax-rate">Tax rate (%)</label><input id="tax-rate" name="taxRate" type="number" inputmode="decimal" min="0" max="25" step="0.01" value="${escape((config.taxBps ?? 0) / 100)}" required${off}></div>
      <div class="field"><label for="payment-type">Rounds payment type ID</label><input id="payment-type" name="roundsPaymentGuid" type="text" autocomplete="off" spellcheck="false" placeholder="Set by the Toast menu import" value="${escape(config.roundsPaymentGuid ?? '')}"${off}></div>
      <p class="fine-print">Switching to the Toast close-out needs an empty bar: no open rounds and no sales yet tonight.</p></div></section>
    <div class="save-bar"><button class="btn btn-primary"${off}>Save preferences</button></div></form>`;
}

function menuSourcePanel() {
  const source = state.menuSource;
  if (!source) return `<section class="panel">${panelHeading('Menu source')}<div class="empty loading" role="status">Loading the menu source…</div></section>`;
  const toastMenu = source.source === 'toast';
  const pending = source.pendingImport;
  const off = prohibited();
  const diff = pending?.diff;
  const dayLabels = { timeZone: 'Time zone', closeoutHour: 'Close-out hour' };
  const dayValue = (key, value) => key === 'closeoutHour' ? `${value}:00` : value;
  const mismatch = source.businessDayMismatch?.length ? `<div class="notice warning"><div><strong>Toast’s business day differs from Rounds</strong><p>${source.businessDayMismatch.map(entry => `${dayLabels[entry.setting]}: Toast ${escape(dayValue(entry.setting, entry.toast))}, Rounds ${escape(dayValue(entry.setting, entry.rounds))}`).join('; ')}. It was not applied because rounds were open. Apply it after tonight’s close so nights line up with Toast.</p></div>${option('Apply Toast business day', 'apply-business-day', '', { className: 'btn btn-small', disabled: off })}</div>` : '';
  const review = diff ? `<div class="import-review stack"><h3>Review the Toast import</h3><div class="chip-row">${chip(`${diff.added.length} added`)}${chip(`${diff.changed.length} changed`)}${chip(`${diff.removed.length} removed`, diff.removed.length ? 'warning' : '')}${chip(`${diff.blocked.length} blocked`, diff.blocked.length ? 'warning' : '')}</div>
    <ul class="diff-list">${[
      ...diff.added.map(item => `<li><strong>Added</strong> ${escape(item.name)}, ${item.price === null ? 'no fixed price' : money(item.price)}</li>`),
      ...diff.changed.map(item => `<li><strong>Changed</strong> ${escape(item.name)}: ${escape(item.field)} ${escape(item.field === 'price' && Number.isInteger(item.from) ? money(item.from) : item.from ?? 'none')} → ${escape(item.field === 'price' && Number.isInteger(item.to) ? money(item.to) : item.to ?? 'none')}</li>`),
      ...diff.removed.map(item => `<li><strong>Removed</strong> ${escape(item.name)}</li>`),
      ...diff.blocked.map(item => `<li><strong>Blocked</strong> ${escape(item.name)}: ${escape(blockedLabels[item.reason] ?? human(item.reason))}</li>`),
    ].join('')}</ul><p class="fine-print">Publishing replaces the Rounds menu with Toast’s names and prices. New items start switched off; turn on the drinks Rounds should sell.</p>
    <div class="button-row">${option('Publish menu changes', 'publish-import', pending.id, { className: 'btn btn-primary', disabled: off })}</div></div>` : '';
  const items = toastMenu ? `<div class="search-field">${icon('search')}<input id="source-search" type="search" value="${escape(state.sourceSearch)}" placeholder="Find a Toast item" aria-label="Find a Toast item" autocomplete="off"></div><div class="availability-list" id="source-items">${sourceRows()}</div>` : '';
  return `<section class="panel">${panelHeading('Menu source', chip(toastMenu ? 'Toast menu' : 'House menu', toastMenu ? 'success' : ''))}<div class="panel-body stack">${mismatch}
    <p class="fine-print">Last import: ${escape(timestamp(source.lastImportAt))}. Last published: ${escape(timestamp(source.lastPublishedAt))}. Rounds only reads the Toast menu; it never changes Toast.</p>
    <div class="button-row">${option('Import from Toast', 'import-menu', '', { className: `btn${pending ? '' : ' btn-primary'}`, disabled: off })}</div>${review}${items}</div></section>`;
}

function sourceRows() {
  const source = state.menuSource;
  const off = prohibited();
  const words = clean(state.sourceSearch).split(/\s+/u).filter(Boolean);
  const matches = source.items.filter(item => words.every(word => clean(`${item.name} ${item.category}`).includes(word)));
  if (!matches.length) return empty('No matching items', 'Try another name or group.');
  return `${matches.map(item => {
    const blocked = item.blockedReason || item.price === null;
    const reason = item.blockedReason ? blockedLabels[item.blockedReason] ?? human(item.blockedReason) : 'No fixed price';
    return `<div class="control-row"><div><strong>${escape(item.name)}</strong><p>${escape(item.category)}, ${item.price === null ? 'no fixed price' : money(item.price)}</p>${blocked ? `<p class="inline-warning">${escape(reason)}</p>` : ''}</div><button type="button" class="switch" role="switch" aria-label="${escape(`${item.name} offered in Rounds`)}" aria-checked="${Boolean(item.enabled)}" data-action="item-enable" data-value="${escape(item.itemId)}"${off || blocked ? ' disabled' : ''}><span></span></button></div>`;
  }).join('')}`;
}

const totalRow = (label, value) => `<div class="receipt-line"><span>${label}</span><strong>${value}</strong></div>`;

function sheetView(sheet) {
  if (sheet.empty && !sheet.refunds.length) return empty('Nothing to ring in', 'No Rounds sales on the Toast close-out route are waiting for this business date.');
  const groups = new Map();
  for (const line of sheet.lines) {
    const key = [line.menu, line.group].filter(Boolean).join(', ') || 'Other';
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  const lines = [...groups].map(([group, rows]) => `<div class="sheet-group"><h4>${escape(group)}</h4>${rows.map(line => `<div class="sheet-line"><span class="sheet-qty">×${line.quantity}</span><span class="sheet-name">${escape(line.name)}${sheet.taxRates?.length > 1 && Number.isFinite(line.taxBps) ? ` <span class="chip">tax ${escape(line.taxBps / 100)}%</span>` : ''}</span><span class="sheet-price">${money(line.unitPrice)} each</span></div>`).join('')}</div>`).join('');
  const tips = Object.entries(sheet.tipsByBartender).filter(([, cents]) => cents).map(([id, cents]) => totalRow(escape(staffName(id) ?? id), money(cents))).join('');
  const refunds = sheet.refunds.map(refund => totalRow(`Refund for ${escape(refund.businessDate)}`, `−${money(refund.amount)}`)).join('');
  const carried = sheet.carriedForward.map(item => `<li>${item.kind === 'refund' ? 'Refund' : 'Sale'} from ${escape(item.businessDate)} <span class="id-text">${escape(item.orderId)}</span></li>`).join('');
  return `<div class="sheet stack">${lines}
    <div class="price-lines">${totalRow('Subtotal', money(sheet.subtotal))}${totalRow(sheet.taxRates?.length > 1 ? `Tax at ${sheet.taxRates.map(rate => `${escape(rate / 100)}%`).join(' and ')} (rate changed tonight)` : `Tax at ${escape(sheet.taxBps / 100)}%`, money(sheet.expectedTax))}${totalRow('Tips', money(sheet.tips))}${totalRow('Orders', String(sheet.orderCount))}</div>
    ${tips ? `<div class="stack"><h4>Tips by bartender</h4><div class="price-lines">${tips}</div></div>` : ''}
    ${sheet.excludedOrders.length ? `<p class="fine-print">${count(sheet.excludedOrders.length, 'order')} fully refunded tonight ${sheet.excludedOrders.length === 1 ? 'is' : 'are'} left off the sheet.</p>` : ''}
    ${refunds ? `<div class="stack"><h4>Refunds (not entered in Toast)</h4><p class="fine-print">Listed for the accountant. Do not refund these in Toast.</p><div class="price-lines">${refunds}</div></div>` : ''}
    ${carried ? `<div class="stack"><h4>Carried forward from earlier nights</h4><ul class="carried-list">${carried}</ul></div>` : ''}</div>`;
}

function closeoutPanel() {
  const list = state.closeouts;
  const draft = state.closeoutDraft;
  if (!list || !draft) return `<section class="panel">${panelHeading('Close out')}<div class="empty loading" role="status">Loading the close-out…</div></section>`;
  const date = state.closeoutDate;
  const current = list.closeouts.find(row => row.businessDate === date);
  const live = current && current.state !== 'draft' ? current : null;
  const sheet = live ? live.sheet : draft;
  const off = prohibited();
  const simulated = state.bridge?.toastMode === 'simulated';
  const modeChip = chip(simulated ? 'Simulated Toast' : 'Live Toast read', simulated ? 'warning' : '');
  const stateChip = live ? chip(closeoutStateLabels[live.state] ?? human(live.state), { verified: 'success', discrepancy: 'warning', waived: 'warning' }[live.state] ?? '') : '';
  const frozen = live && frozenStates.has(live.state);
  const blockers = !frozen && draft.blockers.length ? `<div class="notice warning"><div><strong>Resolve these first</strong><ul class="blocker-list">${draft.blockers.map(blocker => `<li>${escape(blocker.number ? `#${blocker.number}` : blocker.word)}, ${escape(blocker.tabId ? 'tab still open' : human(blocker.reason))}, ${escape(blocker.businessDate)}</li>`).join('')}</ul></div></div>` : '';
  const canIssue = !frozen && !draft.blockers.length && date <= list.businessDate;
  const issued = live?.state === 'issued';
  const checkable = live && ['entered', 'discrepancy'].includes(live.state);
  const entries = simulatedEntries.map(([value, label]) => `<option value="${value}"${state.simulatedEntry === value ? ' selected' : ''}>${label}</option>`).join('');
  const simulator = simulated ? `<div class="simulated-entry"><label for="simulated-entry">Simulated entry</label><div class="button-row"><select id="simulated-entry">${entries}</select>${option('Enter in simulated Toast', 'simulate-entry', live?.id ?? '', { className: 'btn', disabled: off || !live || live.state === 'waived' || live.state === 'verified' })}</div><p class="fine-print">Stands in for a person ringing the sheet into Toast, with an optional mistake to rehearse.</p></div>` : '';
  const findings = live?.findings?.length ? `<ul class="findings">${live.findings.map(item => `<li><strong>${escape(findingLabels[item.code] ?? human(item.code))}.</strong> ${escape(item.message)}</li>`).join('')}</ul>` : '';
  const status = live?.state === 'verified' ? `<p class="inline-success">Toast matches the sheet. Checked ${escape(timestamp(live.verifiedAt))}.</p>`
    : live?.state === 'waived' ? `<p class="inline-warning">Waived: ${escape(live.waiveReason)}</p>`
    : live?.lastError ? `<p class="inline-warning">Couldn’t check Toast at ${escape(timestamp(live.lastError.at))}: ${escape(checkErrors[live.lastError.code] ?? human(live.lastError.code))}. Rounds keeps trying every few minutes; Verify now retries immediately.</p>`
    : live?.lastCheckedAt ? `<p class="fine-print">Last checked ${escape(timestamp(live.lastCheckedAt))}. Rounds re-checks entered nights every few minutes.</p>` : '';
  // Only the owner waives a night Toast disagreed with (the server checks too).
  const ownerWaive = live?.state === 'discrepancy' && hosted() && !state.demo && !state.account?.owner;
  return `<section class="panel closeout">${panelHeading('Close out', `<div class="chip-row">${modeChip}${stateChip}</div>`)}<div class="panel-body stack">
    <form id="closeout-date-form" class="closeout-date"><label for="closeout-date">Business date</label><input id="closeout-date" type="date" value="${escape(date)}" max="${escape(list.businessDate)}" required></form>
    <ol class="closeout-steps">
      <li class="closeout-step"><h3><span class="step-number">1</span>Review the sheet</h3>${blockers}${sheetView(sheet)}<div class="button-row">${option('Issue close-out', 'issue-closeout', date, { className: `btn${live ? '' : ' btn-primary'}`, disabled: off || !canIssue })}</div>${live ? `<p class="fine-print">Revision ${escape(live.revision)} issued ${escape(timestamp(live.createdAt))}. ${frozen ? 'This night is frozen; later changes go on the current night’s sheet.' : 'Issuing again replaces it.'}</p>` : ''}</li>
      <li class="closeout-step"><h3><span class="step-number">2</span>Ring it into Toast</h3>${sheet.empty && !sheet.refunds.length ? '<p class="fine-print">Nothing to ring in tonight. Mark it entered so the night counts as closed; Rounds still checks Toast for stray Rounds checks.</p>' : `<p class="fine-print">Before Toast’s own close: open one check on this business date, ring each line at the sheet price (set the price in Toast if it differs), add the tax and tip shown, and pay it with the Other payment type “Rounds”.</p>`}${simulator}<div class="button-row">${option('Mark entered in Toast', 'mark-entered', live?.id ?? '', { className: `btn${issued ? ' btn-primary' : ''}`, disabled: off || !issued })}</div></li>
      <li class="closeout-step"><h3><span class="step-number">3</span>Verify</h3>${status}${findings}<div class="button-row">${option('Verify now', 'verify-closeout', live?.id ?? '', { className: `btn${checkable ? ' btn-primary' : ''}`, disabled: off || !checkable })}${option('Waive…', 'waive-closeout', live?.id ?? '', { className: 'btn btn-quiet', disabled: off || !checkable || ownerWaive || !(live?.state === 'discrepancy' || live?.lastCheckedAt || live?.lastError) })}</div>${ownerWaive ? '<p class="fine-print">Toast disagreed with this night, so only the owner can waive it.</p>' : ''}</li>
    </ol></div></section>`;
}

function liveCloseout(id) {
  return state.closeouts?.closeouts.find(row => row.id === id);
}

function confirmEntered(id) {
  const closeout = liveCloseout(id);
  if (!closeout || prohibited()) return;
  openDialog('Mark entered in Toast', `<form class="stack"><p>Confirm the ${escape(closeout.businessDate)} sheet is rung into Toast and paid with the Rounds payment type.</p><p class="fine-print">This freezes the night. Sales that arrive later go on the current night’s sheet.</p><button class="btn btn-primary">Mark entered</button></form>`, () => {
    dialog.close();
    return extraAction(`closeouts/${closeout.id}/entered`, { revision: closeout.revision }, 'Close-out marked entered. Verify once Toast shows the check.');
  });
}

function waiveCloseout(id) {
  const closeout = liveCloseout(id);
  if (!closeout || prohibited()) return;
  openDialog('Waive close-out', `<form class="stack"><p>Accept the ${escape(closeout.businessDate)} close-out with its open findings. The reason is kept in the event log.</p><label for="waive-reason">Reason</label><textarea id="waive-reason" name="reason" minlength="10" maxlength="500" rows="3" required></textarea><button class="btn btn-danger">Waive close-out</button></form>`, form => {
    dialog.close();
    return extraAction(`closeouts/${closeout.id}/waive`, { revision: closeout.revision, reason: String(form.get('reason') ?? '').replace(/\s+/g, ' ').trim() }, 'Close-out waived.');
  });
}

async function saveOrder(order) {
  if (!order?.id || !order?.payment) return;
  const actor = state.session.actor;
  state.orders = [order, ...state.orders.filter(previous => previous.id !== order.id)];
  await update(accountKey('orders', actor), previous => {
    const orders = previous ?? [];
    const current = orders.find(entry => entry.id === order.id);
    if (current && current.version > order.version) return orders;
    return [order, ...orders.filter(entry => entry.id !== order.id)];
  });
}

async function perform(work, success) {
  if (prohibited()) {
    // Say why nothing happened; a dialog has usually closed already. A double click while busy stays quiet.
    if (!state.busy) toast(!state.online ? 'You are offline. Nothing was sent; try again when the connection is back.'
      : state.sessionExpired ? 'This demo session expired. Nothing was sent.' : 'Still checking the latest status. Nothing was sent; try again in a moment.', 'warning');
    return;
  }
  state.busy = true;
  render();
  try {
    const result = await work();
    const message = typeof success === 'function' ? success(result) : success;
    if (message?.text) toast(message.text, message.type);
    else if (message) toast(message);
    dropTypedFields = true;
  } catch (error) {
    if (error.status === 0 || error.status >= 500) setConnection(false);
    if (error.status === 401) state.sessionExpired = true;
    toast(error.message, 'warning');
  } finally {
    state.busy = false;
    render();
    refresh();
  }
}

let basketWrite = Promise.resolve();
function mutateBasket(change, options) {
  // Review waits for this, so a tip typed a moment before tapping checkout is the tip it shows.
  const write = saveBasket(change, options);
  basketWrite = write.catch(() => {});
  return write;
}

async function saveBasket(change, { redraw = true } = {}) {
  if (prohibited() || state.basket.pending) return;
  const session = state.session;
  try {
    const basket = await update(accountKey('basket', session.actor), previous => {
      const current = normalizedBasket(previous);
      if (current.pending) return current;
      return change(current);
    });
    if (state.session === session) {
      state.basket = basket;
      if (redraw || basket.pending) render();
    }
  } catch (error) { toast(error.message, 'warning'); }
}

function addItem(id) {
  const item = state.menu.find(entry => entry.id === id);
  if (!item?.available || state.config?.paused || prohibited() || state.basket.pending) return;
  if (atRoundLimit()) return;
  let capped = false;
  const add = modifier => mutateBasket(basket => {
    if (roundCount(basket) >= roundLimit) { capped = true; return basket; }
    const existing = basket.items.find(row => row.itemId === id && row.modifier === modifier);
    const items = existing
      ? basket.items.map(row => row === existing ? { ...row, quantity: row.quantity + 1 } : row)
      : [...basket.items, { itemId: id, name: item.name, quantity: 1, modifier }];
    return { ...basket, items };
  }).then(() => { if (capped) atRoundLimit(); });
  if (!item.modifiers?.length) return add('');
  const choices = item.modifiers.map(modifier => `<option value="${escape(modifier)}">${escape(modifier)}</option>`).join('');
  openDialog(item.name, `<form class="stack"><p>${escape(item.description)}</p><label for="modifier">Choose an option</label><select id="modifier" name="modifier"${item.requiredModifier ? ' required' : ''}><option value="">${item.requiredModifier ? 'Select an option' : 'Standard'}</option>${choices}</select><button class="btn btn-primary">Add to round, ${money(item.price)}</button></form>`, data => {
    dialog.close();
    return add(data.get('modifier'));
  });
}

const roundLimit = 20;
const roundCount = basket => basket.items.reduce((sum, row) => sum + row.quantity, 0);
function atRoundLimit() {
  const full = roundCount(state.basket) >= roundLimit;
  if (full) toast(`A round can have at most ${roundLimit} drinks. Place this one, then start another.`, 'warning');
  return full;
}

let lastRemoval = { index: -1, at: 0 };
function changeQuantity(index, amount) {
  const target = state.basket.items[index];
  if (!target) return;
  if (amount > 0 && atRoundLimit()) return;
  // Removing a row shifts the next row under the finger: a second tap on the same spot within 400 ms is the same tap,
  // so it cannot remove that next drink too. Taps on other rows are never held back.
  if (amount < 0 && lastRemoval.index === index && Date.now() - lastRemoval.at < 400) return;
  if (amount < 0 && target.quantity + amount <= 0) lastRemoval = { index, at: Date.now() };
  let capped = false;
  return mutateBasket(basket => {
    // The cap is checked on the saved round, so a second tab cannot push it past 20.
    if (amount > 0 && roundCount(basket) >= roundLimit) { capped = true; return basket; }
    return { ...basket, items: basket.items.map(row => row.itemId === target.itemId && row.modifier === target.modifier ? { ...row, quantity: row.quantity + amount } : row).filter(row => row.quantity > 0) };
  }).then(() => { if (capped) atRoundLimit(); });
}

// ---- Checkout: its own page. "Keep ordering" (top left, or the browser's back) returns to the menu with the round kept. ----
async function checkoutReview() {
  await basketWrite;
  // Accounts made with Google or Apple confirm 21+ once, before their first round.
  if (hosted() && state.account && !state.account.owner && state.account.adultConfirmed === false) return confirmAge();
  if (prohibited() || !state.durable || state.config?.paused || state.basket.pending || !state.basket.items.length) return;
  if (state.basket.items.some(row => !state.menu.find(item => item.id === row.itemId)?.available)) return;
  state.customerView = 'checkout';
  if (history.state?.checkout !== true) history.pushState({ checkout: true }, '', '#checkout');
  render();
  window.scrollTo({ top: 0 });
  $('#checkout-title')?.focus();
  setupPayPicker(cartEstimate().total, placeRound);
}

function leaveCheckout({ fromHistory = false } = {}) {
  if (state.customerView !== 'checkout') return;
  keepTypedNames();
  if (!fromHistory && history.state?.checkout === true) { history.back(); return; }
  state.customerView = 'menu';
  render();
  $('#bag')?.scrollIntoView({ block: 'start' });
}
window.addEventListener('popstate', () => { if (state.customerView === 'checkout') leaveCheckout({ fromHistory: true }); });

// A signed-in guest's name, split for the pickup fields: the first word is the first name, the rest the last name.
function accountNames() {
  const name = hosted() && state.account?.username && !state.account.owner ? String(state.account.name ?? '').trim() : '';
  const [first = '', ...rest] = name.split(/\s+/).filter(Boolean);
  return { first, last: rest.join(' ') };
}
const pickupNames = () => ({ first: state.basket.firstName || accountNames().first, last: state.basket.lastName || accountNames().last });
const stepTitle = (number, title) => `<span class="step-number" aria-hidden="true">${number}</span>${title}`;

function checkoutRound() {
  const items = state.basket.items;
  if (!items.length) return `<p class="empty">Your round is empty. ${option('Back to the menu', 'leave-checkout', '', { className: 'link-button' })}</p>`;
  const lines = items.map(row => {
    const item = state.menu.find(entry => entry.id === row.itemId);
    return `<li><span class="qty">${row.quantity}×</span><span>${escape(item?.name ?? row.itemId)}${row.modifier ? `<small>${escape(row.modifier)}</small>` : ''}</span><span>${item ? money(item.price * row.quantity) : ''}</span></li>`;
  }).join('');
  return `<div class="checkout-section-head"><h2>${stepTitle(1, 'Your round')}</h2>${option('Edit', 'leave-checkout', '', { className: 'link-button', ariaLabel: 'Edit your round' })}</div><ul class="checkout-items">${lines}</ul>`;
}

function checkoutTip() {
  const basket = state.basket;
  const black = state.config?.black;
  const blackNote = !black ? '' : basket.tipBps >= black.minTipBps
    ? '<p class="inline-success">Your pickup screen will show Rounds Black.</p>'
    : `<p class="fine-print">Tips of ${black.minTipBps / 100}% or more show the Rounds Black pickup screen. This order will show the standard one.</p>`;
  return `<fieldset class="checkout-section"><legend>${stepTitle(3, 'Tip your bartender')}</legend>${tipChoices(basket.tipBps, !prohibited())}</fieldset>${blackNote}`;
}

const checkoutTotal = () => priceLines(cartEstimate(), true);

// The pickup name is required: the bartender finds the guest by last name and matches it to their ID. Missing fields turn
// red, say why, and take the focus; nothing is sent.
function checkoutNamesReady() {
  const fields = [...$('#checkout-form').querySelectorAll('#guest-first, #guest-last, #tab-first, #tab-last')];
  if (!fields.length) return true;
  const missing = fields.filter(field => !field.value.trim());
  for (const field of fields) {
    field.classList.toggle('is-invalid', missing.includes(field));
    field.setAttribute('aria-invalid', String(missing.includes(field)));
  }
  $('#checkout-name')?.classList.toggle('is-invalid', missing.length > 0);
  const error = $('#name-error');
  if (error) error.hidden = !missing.length;
  if (!missing.length) return true;
  missing[0].focus();
  missing[0].scrollIntoView?.({ block: 'center' });
  return false;
}

// Names typed but not yet saved (no change event) are kept before leaving the page or paying.
async function keepTypedNames() {
  const firstName = $('#guest-first')?.value.trim();
  const lastName = $('#guest-last')?.value.trim();
  if (firstName !== undefined && (firstName !== state.basket.firstName || lastName !== state.basket.lastName)) {
    await mutateBasket(basket => ({ ...basket, firstName, lastName }), { redraw: false });
  }
}

function checkoutPage() {
  const total = cartEstimate().total;
  const bar = state.bars.find(entry => entry.id === state.venueId);
  const names = pickupNames();
  const off = prohibited() ? ' disabled' : '';
  const hold = squareOn() ? `Your card is held, not charged, until a bartender checks your ID and claims the round. ${payNote()}`
    : 'Demo: nothing is really charged. A simulated hold is placed now and charged when a bartender checks your ID and claims the round.';
  return `<section class="checkout-page" role="region" aria-labelledby="checkout-title">
    <div class="checkout-top">${option(`<span aria-hidden="true">‹</span> Keep ordering`, 'leave-checkout', '', { className: 'btn btn-quiet back-button' })}<div><h1 id="checkout-title" tabindex="-1">Checkout</h1><p class="muted">${escape(bar?.name ?? barName())}</p></div></div>
    <form id="checkout-form" class="checkout-flow" novalidate>
      <section class="checkout-step" id="checkout-round">${checkoutRound()}</section>
      <section class="checkout-step" id="checkout-name" aria-labelledby="name-title">
        <h2 id="name-title">${stepTitle(2, 'Your name')}</h2>
        <div class="name-grid"><div class="field"><label for="guest-first">First name</label><input type="text" id="guest-first" maxlength="40" autocomplete="given-name" required aria-describedby="name-hint" value="${escape(names.first)}"${off}></div>
        <div class="field"><label for="guest-last">Last name</label><input type="text" id="guest-last" maxlength="40" autocomplete="family-name" required aria-describedby="name-hint" placeholder="As on your ID" value="${escape(names.last)}"${off}></div></div>
        <p class="field-error" id="name-error" role="alert" hidden>Add your first and last name so the bartender can find you and check your ID.</p>
        <p class="fine-print" id="name-hint">The bartender calls your last name and checks it against your ID.</p>
      </section>
      <section class="checkout-step" id="checkout-tip">${checkoutTip()}</section>
      <section class="checkout-step">${payPicker(4)}</section>
      <div class="checkout-step checkout-pay">
        <div id="checkout-total">${checkoutTotal()}</div>
        <p class="fine-print">${hold} Final prices are set when the order is placed.</p>
      </div>
      <div class="pay-bar">
        <p class="form-error" id="pay-error" role="alert" hidden></p>
        <button class="btn btn-primary wide pay-submit" id="pay-submit"${checkoutBlocked() ? ' disabled' : ''}>${submitLabel(total)}</button><div id="google-pay-button" hidden></div>
      </div>
    </form>
  </section>`;
}

const checkoutBlocked = () => prohibited() || state.config?.roundsEnabled === false || !state.durable || Boolean(state.config?.paused) || Boolean(state.basket.pending) || !state.basket.items.length;
function submitLabel(total, method = $('#checkout-form input[name="method"]:checked')?.value) {
  if (!squareOn()) return `Place demo order · ${money(total)}`;
  return method === 'apple_pay' ? `Hold ${money(total)} with Apple Pay` : `Hold ${money(total)} and place round`;
}

// Re-renders only the summary, so Square's card field (an iframe) is not rebuilt while the guest types.
function refreshCheckout() {
  if (!$('#checkout-form') || !$('#checkout-round')) return false;
  // Only these parts are redrawn, so the name fields and Square's card field (an iframe) keep what the guest typed.
  $('#checkout-round').innerHTML = checkoutRound();
  $('#checkout-tip').innerHTML = checkoutTip();
  $('#checkout-total').innerHTML = checkoutTotal();
  const total = cartEstimate().total;
  const submit = $('#pay-submit');
  if (submit) { submit.textContent = submitLabel(total); submit.disabled = checkoutBlocked(); }
  for (const request of walletRequests) { try { request.update({ total: { amount: (total / 100).toFixed(2), label: 'Rounds' } }); } catch { /* the wallet keeps its last total; the server still checks the reviewed total */ } }
  return true;
}

async function placeRound(payment) {
  const basket = state.basket;
  const reviewed = { items: basket.items.map(({ itemId, quantity, modifier }) => ({ itemId, quantity, modifier })), tipBps: basket.tipBps,
    firstName: basket.firstName ?? '', lastName: basket.lastName ?? '', expectedTotal: cartEstimate().total, payment };
  await sendCheckout(reviewed);
  // An unknown outcome keeps the round pending: back to the menu, where "Retry authorization" resends the original request.
  if (state.customerView === 'checkout' && state.basket.pending) { state.customerView = 'menu'; render(); }
}

// ---- Paying: Square's Web Payments SDK (sandbox) or the labelled simulator ---------------------------------------------
// Card numbers are typed into Square's own secure field (an iframe from Square); Rounds receives only a one-time token.
const squareOn = () => ['square_sandbox', 'square_live'].includes(state.payOptions?.provider);
const liveOn = () => state.payOptions?.provider === 'square_live' && state.payOptions?.live === true;
const payNote = () => (liveOn() ? 'Live payment: your card is really charged.' : 'Square sandbox: test cards only, no real money.');
const payLabels = { card: 'Card', apple_pay: 'Apple Pay', google_pay: 'Google Pay', venmo: 'Venmo', simulated: 'Demo payment' };
const payIcons = {
  card: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M2.5 9.5h19" stroke="currentColor" stroke-width="2.4"/><path d="M6 15h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  apple_pay: appleMarkSmall(),
  google_pay: '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  venmo: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="1.5" y="1.5" width="21" height="21" rx="5" fill="#3D95CE"/><path d="M16.9 6.2c.5.8.7 1.6.7 2.6 0 3.3-2.8 7.5-5 10.5H7.5L5.5 6.9l4.5-.4 1.1 8.7c1-1.7 2.3-4.3 2.3-6.1 0-1-.2-1.7-.4-2.2l3.9-.7z" fill="#fff"/></svg>',
  simulated: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 12.5l2.6 2.6L16 9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
function appleMarkSmall() { return appleMark.replace('class="provider-mark"', ''); }

// Apple Pay in the iPhone app goes through the app's own RoundsPay plugin (PassKit + Square's In-App Payments SDK), because
// Apple Pay on the web doesn't run inside an app's web view. Google Pay has no iPhone path, so the app never shows it.
// null: not asked yet. { missing: true }: this build has no RoundsPay (an older TestFlight build).
let nativeApplePay = null;
function checkNativeApplePay() {
  if (!nativeApp || !squareOn() || !state.payOptions?.applicationId) return Promise.resolve(nativeApplePay = null);
  return native('RoundsPay', 'status', { applicationId: state.payOptions.applicationId })
    .then(status => { nativeApplePay = { ready: status?.ready === true, hasCard: status?.hasCard === true }; })
    .catch(() => { nativeApplePay = { missing: true }; });
}
// Why the app's Apple Pay tile is greyed out, or '' when it can be used.
function nativeApplePayNote() {
  if (!nativeApplePay) return 'Checking…';
  if (nativeApplePay.missing) return 'Update the app';
  if (!nativeApplePay.ready) return 'Not set up yet';
  if (!nativeApplePay.hasCard) return 'Add a card in Wallet';
  return '';
}
const appHides = method => nativeApp && method === 'google_pay';

function payPicker(step = 0) {
  const appApplePay = nativeApp && squareOn() ? nativeApplePayNote() : null;
  const offered = (state.payOptions?.methods ?? ['simulated'])
    .filter(method => !appHides(method) && !(nativeApp && method === 'apple_pay' && appApplePay !== ''));
  const preferred = state.account?.settings?.payMethod;
  const first = offered.includes(preferred) ? preferred : offered[0];
  const methods = (squareOn() ? ['card', 'apple_pay', 'google_pay', 'venmo'] : ['simulated', 'card', 'apple_pay', 'google_pay', 'venmo'])
    .filter(method => !appHides(method));
  const fixable = ['Checking…', 'Update the app', 'Add a card in Wallet'];
  const tiles = methods.filter(method => offered.includes(method) || (method === 'apple_pay' && fixable.includes(appApplePay))).map(method => {
    const on = offered.includes(method);
    const note = on ? '' : appApplePay;
    return `<label class="pay-tile${on ? '' : ' is-off'}" data-method="${method}"><input type="radio" name="method" value="${method}"${method === first ? ' checked' : ''}${on ? '' : ' disabled'}><span class="pay-icon">${payIcons[method]}</span><span class="pay-name">${payLabels[method]}</span>${note ? `<span class="pay-note">${note}</span>` : ''}</label>`;
  }).join('');
  return `<fieldset class="pay-methods"><legend>${step ? stepTitle(step, 'Pay with') : 'Pay with'}</legend><div class="pay-grid">${tiles}</div>
    ${squareOn() ? '<div id="card-container" class="card-field" aria-label="Card details"><p class="fine-print">Loading Square’s secure card field…</p></div>' : ''}</fieldset>`;
}

let squareSdk = null;
let squareMethods = {};
let walletRequests = [];
function loadSquare() {
  if (window.Square) return Promise.resolve(window.Square);
  squareSdk ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = state.payOptions.sdk;
    script.onload = () => window.Square ? resolve(window.Square) : reject(new Error('Square did not load.'));
    script.onerror = () => { squareSdk = null; reject(new Error('Square could not be reached.')); };
    document.head.append(script);
  });
  return squareSdk;
}

function payError(message) {
  const box = $('#pay-error');
  if (!box) return;
  box.textContent = message ?? '';
  box.hidden = !message;
}

// Builds Square's card field and wallet buttons inside the review dialog. Wallets the device cannot use are greyed out.
async function setupPayPicker(totalCents, sendWithToken, { amount = () => cartEstimate().total, label = submitLabel, blocked = checkoutBlocked } = {}) {
  const form = $('#checkout-form');
  const current = () => form && form === $('#checkout-form') && (!dialog.contains(form) || dialog.open);
  const sync = () => {
    const method = form?.querySelector('input[name="method"]:checked')?.value;
    $('#card-container')?.toggleAttribute('hidden', method !== 'card');
    $('#google-pay-button')?.toggleAttribute('hidden', method !== 'google_pay');
    $('#pay-submit')?.toggleAttribute('hidden', method === 'google_pay');
    const submit = $('#pay-submit');
    if (submit) submit.textContent = label(amount(), method);
    payError('');
  };
  form?.addEventListener('change', event => { if (event.target.name === 'method') sync(); });
  sync();
  if (!squareOn()) return;
  squareMethods = {};
  walletRequests = [];
  // The app's Apple Pay doesn't need Square's web script, so it's ready even if the card field can't load.
  if (nativeApp) {
    if (!nativeApplePay) await checkNativeApplePay();
    if (!current()) return;
    const note = nativeApplePayNote();
    if (note) disableTile('apple_pay', note);
    else { squareMethods.apple_pay = nativeApplePaySource(amount); enableTile('apple_pay'); }
    sync();
  }
  try {
    const Square = await loadSquare();
    if (!current()) return;
    // With connected bars each bar takes payments at its own Square location.
    const payments = Square.payments(state.payOptions.applicationId, state.payOptions.locations?.[state.venueId] ?? state.payOptions.locationId);
    const card = await payments.card({ style: {
      '.input-container': { borderColor: '#34457A', borderRadius: '6px' }, '.input-container.is-focus': { borderColor: '#5CE1E6' },
      // Square draws its field on white, so the typed text is dark ink.
      '.message-text': { color: '#A3AECB' }, '.message-icon': { color: '#A3AECB' }, input: { color: '#0E1630', fontSize: '16px' },
      'input::placeholder': { color: '#6B7494' } } });
    if (!current()) return card.destroy?.();
    $('#card-container').innerHTML = '';
    await card.attach('#card-container');
    if (!current()) return card.destroy?.();
    squareMethods.card = card;
    const request = () => { const made = payments.paymentRequest({ countryCode: 'US', currencyCode: 'USD', total: { amount: (amount() / 100).toFixed(2), label: 'Rounds' } }); walletRequests.push(made); return made; };
    if (!nativeApp) try {
      const applePay = await payments.applePay(request());
      if (!current()) return;
      squareMethods.apple_pay = applePay;
    } catch { if (!current()) return; disableTile('apple_pay', 'Unavailable'); }
    if (!nativeApp) try {
      const googlePay = await payments.googlePay(request());
      if (!current()) return;
      await googlePay.attach('#google-pay-button', { buttonColor: 'white', buttonSizeMode: 'fill', buttonType: 'order' });
      if (!current()) return;
      squareMethods.google_pay = googlePay;
      $('#google-pay-button').addEventListener('click', async () => {
        if (blocked() || !checkoutNamesReady()) return;
        await keepTypedNames();
        if (!current()) return;
        const payment = await paymentToken(amount(), 'google_pay');
        if (payment) sendWithToken(payment);
      });
    } catch { if (!current()) return; disableTile('google_pay', 'Unavailable'); }
    sync();
  } catch (error) {
    if (!current()) return;
    payError(`${error.message ?? 'Square could not be reached.'} Nothing was charged. Try again in a moment.`);
  }
}

// Same shape as Square's web methods: tokenize() resolves { status, token }. The app shows Apple's sheet and returns
// Square's one-time nonce; the server places the hold with it exactly as it does with a web Apple Pay token.
function nativeApplePaySource(amount) {
  return {
    async tokenize() {
      try {
        const result = await native('RoundsPay', 'pay', { applicationId: state.payOptions.applicationId, amountCents: amount(), label: state.options?.venues?.[state.venueId] ?? 'Rounds' });
        return { status: 'OK', token: result?.nonce };
      } catch (error) {
        if (error?.code === 'cancelled') return { status: 'Cancel' };
        throw error;
      }
    },
  };
}

function enableTile(method) {
  const tile = document.querySelector(`.pay-tile[data-method="${method}"]`);
  if (!tile) return;
  tile.classList.remove('is-off');
  tile.querySelector('input').disabled = false;
  tile.querySelector('.pay-note')?.remove();
}

function disableTile(method, note) {
  const tile = document.querySelector(`.pay-tile[data-method="${method}"]`);
  if (!tile) return;
  tile.classList.add('is-off');
  const input = tile.querySelector('input');
  if (input.checked) { input.checked = false; const card = document.querySelector('.pay-tile[data-method="card"] input'); if (card) card.checked = true; }
  input.disabled = true;
  tile.querySelector('.pay-note')?.remove();
  tile.insertAdjacentHTML('beforeend', `<span class="pay-note">${note}</span>`);
  // A way to pay that cannot work here is not shown at all; one the guest can fix (a card in Wallet, an app update) stays.
  tile.hidden = !['Checking…', 'Update the app', 'Add a card in Wallet'].includes(note);
}

// Returns { method, sourceId } or null (and says why in the dialog).
async function paymentToken(totalCents, chosen, verify = null) {
  const method = chosen ?? $('#checkout-form input[name="method"]:checked')?.value;
  if (!method) { payError('Choose how to pay.'); return null; }
  if (!squareOn()) return { method: 'simulated' };
  const source = squareMethods[method];
  if (!source) { payError(`${payLabels[method]} is still loading or not available here.`); return null; }
  const submit = $('#pay-submit');
  if (submit?.disabled) return null;
  const form = $('#checkout-form');
  if (!form || form.dataset.tokenizing) return null;
  const current = () => form === $('#checkout-form') && (!dialog.contains(form) || dialog.open);
  // Wallets and card verification can take seconds. Never use a token in a replacement form or on a changed round.
  const review = () => JSON.stringify([state.venueId, form.querySelector('input[name="method"]:checked')?.value,
    form.querySelector('#save-card')?.checked, form.querySelector('#guest-first, #tab-first')?.value,
    form.querySelector('#guest-last, #tab-last')?.value,
    !dialog.contains(form) && [state.basket.items, state.basket.tipBps, state.basket.firstName, state.basket.lastName, cartEstimate().total]]);
  const before = review();
  form.dataset.tokenizing = 'true';
  if (submit) submit.disabled = true;
  try {
    // Saving a card asks Square to verify the buyer for both the hold and the saved card (CHARGE_AND_STORE).
    const result = verify && method === 'card'
      ? await source.tokenize({ amount: (totalCents / 100).toFixed(2), currencyCode: 'USD', intent: verify.intent, customerInitiated: true, sellerKeyedIn: false,
        billingContact: { givenName: verify.givenName, familyName: verify.familyName } })
      : await source.tokenize();
    if (!current() || prohibited()) return null;
    if (before !== review()) {
      payError('Your payment details changed. Review them and try again. Nothing was charged.');
      return null;
    }
    if (result.status === 'OK' && result.token) return { method, sourceId: result.token };
    if (result.status === 'Cancel') return null;
    payError(result.errors?.[0]?.message ?? 'Check the card details and try again.');
  } catch (error) {
    if (current()) payError(error?.message ?? 'That payment method did not respond. Nothing was charged.');
  } finally {
    delete form.dataset.tokenizing;
    if (submit) submit.disabled = dialog.contains(form) ? prohibited() : checkoutBlocked();
  }
  return null;
}

function confirmAge(next = checkoutReview) {
  openDialog('One quick check', `<form class="stack"><p>Rounds serves drinks to guests <strong>21 and older</strong>. Bartenders check ID when you pick up.</p><button class="btn btn-primary wide">I’m 21 or older</button></form>`, async () => {
    dialog.close();
    try {
      state.account = await request('/account/confirm-age', { method: 'POST', body: {}, token: null });
      next();
    } catch (error) { toast(error.message, 'warning'); }
  });
}

// ---- Account settings ----------------------------------------------------------------------------------------------
const tipOptions = [0, 1800, 2000, 2500, 3000];
function initials(name = '') { return name.split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'R'; }

function applyAccountSettings() {
  const tip = state.account?.settings?.defaultTipBps;
  if (Number.isSafeInteger(tip)) basketDefault.tipBps = tip;
}

// Diagnostics: what support needs when a bar says "it's not working", without a Mac or the Safari inspector. Account →
// Diagnostics, or press and hold the version in the footer. Shows no names: role and bar only. Copy gives plain text to paste
// into a chat; Send to support logs the same text on the server with a short reference code.
const diagnostics = { text: '', ref: '' };
function iosVersion() {
  const match = navigator.userAgent.match(/OS (\d+(?:_\d+)*) like Mac OS X/);
  return match ? match[1].replaceAll('_', '.') : '';
}
function whereRunning() {
  if (nativeApp) return 'In the Rounds app';
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return standalone ? 'Home Screen web app' : 'Browser';
}
async function pushStatus() {
  if (nativeApp) {
    try {
      const permission = await native('PushNotifications', 'checkPermissions');
      return `${permission?.receive ?? 'unknown'}; ${appPush.token ? `registered${appPush.boundTo ? ' to this sign-in' : ', not yet linked'}` : 'not registered'}`;
    } catch (error) { return `unknown (${scrubText(error?.message ?? 'plugin error', 80)})`; }
  }
  if (typeof Notification === 'undefined') return 'not supported here';
  let subscribed = false;
  try { subscribed = Boolean(await (await navigator.serviceWorker?.getRegistration?.())?.pushManager?.getSubscription()); } catch { /* none */ }
  return `${Notification.permission}; ${subscribed ? 'subscribed' : 'not subscribed'}`;
}
async function cameraStatus() {
  if (!navigator.mediaDevices?.getUserMedia) return 'no camera access here';
  try { return (await navigator.permissions.query({ name: 'camera' })).state; } catch { return 'asked when you scan'; }
}
async function serverStatus() {
  const started = performance.now();
  try {
    const health = await request('/health', { token: null });
    return `OK in ${Math.round(performance.now() - started)} ms; ${health.mode}${health.productionEnabled ? ', live payments' : ', no real charges'}`;
  } catch (error) { return `not reachable (${error.status ? `status ${error.status}` : 'no connection'})`; }
}
async function diagnosticRows() {
  const [push, camera, server, checks] = await Promise.all([pushStatus(), cameraStatus(), serverStatus(), checkProblems().catch(() => ['could not run'])]);
  const device = deviceInfo();
  const bar = state.options?.venues?.[state.venueId] ?? state.venueId ?? 'none chosen';
  const role = state.session ? `${roles[state.role] ?? state.role}${state.demo ? ' (demo)' : ''}` : 'not open';
  return [
    ['App', nativeApp ? `Rounds app ${appInfo.version || '?'} (build ${appInfo.build || '?'})` : 'Web'],
    ['Web cache', appInfo.cache || 'none'],
    ['Service worker', navigator.serviceWorker?.controller ? 'active' : 'not active'],
    ['Running', whereRunning()],
    ['Device', `${device.os || 'unknown OS'}, ${device.browser || 'unknown browser'}, ${device.viewport} at ${device.dpr}x${device.motion === 'reduce' ? ', reduced motion' : ''}`],
    ['iOS', iosVersion() || 'not iOS'],
    ['Notifications', push],
    ['Camera', camera],
    ['Connection', navigator.onLine ? 'online' : 'offline'],
    ['Server', `${server}${appInfo.server ? `; deploy ${appInfo.server.slice(0, 7)}` : ''}`],
    ['Self-checks', checks.length ? checks.join('; ') : 'all passed'],
    ['Workspace', role],
    ['Bar', bar],
    ['Screen', currentScreen()],
    ['Install', installId().slice(0, 8)],
  ];
}
const diagTime = value => { try { return new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }); } catch { return value; } };
async function openDiagnostics() {
  openDialog('Diagnostics', '<p class="empty loading" role="status">Checking this phone…</p>');
  const rows = await diagnosticRows();
  const errors = recentErrors().reverse();
  const errorText = errors.map(entry => `${entry.at} ${entry.kind}${entry.status !== undefined ? ` ${entry.status}` : ''}: ${entry.message} [${entry.where}]${entry.count > 1 ? ` x${entry.count}` : ''}`);
  diagnostics.text = ['Rounds diagnostics', `Taken ${new Date().toISOString()}`, ...rows.map(([label, value]) => `${label}: ${value}`), '',
    `Recent errors (${errors.length}):`, ...(errorText.length ? errorText : ['none'])].join('\n');
  if (!dialog.open || $('#dialog-title').textContent !== 'Diagnostics') return;
  const list = errors.length
    ? `<ol class="diag-errors">${errors.map(entry => `<li><span class="diag-when">${escape(diagTime(entry.at))}${entry.count > 1 ? ` · ${entry.count}×` : ''}</span><strong>${escape(human(entry.kind))}${entry.status !== undefined ? ` ${entry.status}` : ''}</strong><span>${escape(entry.message)}</span><span class="muted">${escape(entry.where)}</span></li>`).join('')}</ol>`
    : '<p class="muted">No errors recorded on this device.</p>';
  $('#dialog-content').innerHTML = `<div class="diagnostics stack">
    <dl class="diag-list">${rows.map(([label, value]) => `<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>
    <h3>Recent errors</h3>${list}
    <div class="button-row">${option('Copy', 'diag-copy', '', { className: 'btn' })}${option('Send to support', 'diag-send', '', { className: 'btn btn-primary' })}</div>
    <p id="diag-ref" class="diag-ref" role="status">${diagnostics.ref ? `Last sent: reference <strong>${escape(diagnostics.ref)}</strong>` : ''}</p>
    <details class="diag-plain"><summary>Plain text</summary><textarea readonly rows="8" aria-label="Diagnostics as text">${escape(diagnostics.text)}</textarea></details>
  </div>`;
}
const diagnosticActions = {
  'open-diagnostics': () => openDiagnostics(),
  'diag-copy': async () => {
    try { await navigator.clipboard.writeText(diagnostics.text); toast('Diagnostics copied. Paste them into your message to support.'); }
    catch { const plain = $('.diag-plain'); if (plain) { plain.open = true; plain.querySelector('textarea')?.select(); } toast('Select the text and copy it.', 'warning'); }
  },
  'diag-send': async () => {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const ref = Array.from(crypto.getRandomValues(new Uint8Array(6)), value => alphabet[value % alphabet.length]).join('');
    const status = $('#diag-ref');
    if (status) status.textContent = 'Sending…';
    try {
      await postReport([{ kind: 'diagnostics', ref, text: diagnostics.text, message: 'Diagnostics sent from the app', where: currentScreen(), at: new Date().toISOString() }]);
      diagnostics.ref = ref;
      if (status) status.innerHTML = `Sent. Reference <strong>${ref}</strong>: give this code to support.`;
    } catch {
      if (status) status.textContent = 'Could not send. Use Copy and paste the text into a message instead.';
    }
  },
};
const diagnosticsRow = () => `<div class="list-row"><div><strong>Diagnostics</strong><p class="muted">App version, connection, notifications, camera and recent errors, to copy or send to support.</p></div>${option('Open', 'open-diagnostics', '', { className: 'btn btn-small btn-quiet', ariaLabel: 'Open diagnostics' })}</div>`;
// The hidden way in: press and hold the version in the footer.
function watchVersionPress() {
  const label = document.getElementById('app-version');
  if (!label) return;
  label.textContent = appVersionText();
  let timer = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  label.addEventListener('pointerdown', () => { cancel(); timer = setTimeout(() => { timer = null; openDiagnostics(); }, 700); });
  for (const name of ['pointerup', 'pointerleave', 'pointercancel']) label.addEventListener(name, cancel);
  label.addEventListener('contextmenu', event => event.preventDefault());
}

function accountPage() {
  const account = state.account;
  const since = account.memberSince ? new Date(account.memberSince).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : null;
  const ways = [account.hasPassword && 'email and password', account.linked?.google && 'Google', account.linked?.apple && 'Apple'].filter(Boolean);
  const staffAt = Object.entries(account.roles ?? {}).map(([venue, role]) => `${escape(state.options?.venues?.[venue] ?? venue)}, ${role === 'manager' ? 'manager' : 'bartender'}`);
  const head = `<header class="account-head"><span class="account-avatar large" aria-hidden="true">${escape(initials(account.name))}</span><div><h1>${escape(account.name)}</h1><p class="muted">${escape(account.email ?? account.username ?? '')}${since ? `. On Rounds since ${since}` : ''}</p>${staffAt.length ? `<p class="account-badges">${staffAt.map(text => `<span class="badge">${text}</span>`).join('')}</p>` : ''}</div>${option('Done', 'close-account', '', { className: 'btn btn-small' })}</header>`;
  if (account.owner) {
    return `<section class="account-page">${head}<div class="account-card"><h2>Owner sign-in</h2><p>The owner username and password are set in the server’s settings (ROUNDS_OWNER_*), not here.</p>${option('Sign out other devices', 'sign-out-others', '', { className: 'btn' })}</div><div class="account-card stack"><h2>On this phone</h2>${diagnosticsRow()}</div></section>`;
  }
  const settings = account.settings ?? {};
  const tips = tipOptions.map(bps => `<label class="chip-choice"><input type="radio" name="defaultTipBps" value="${bps}"${settings.defaultTipBps === bps ? ' checked' : ''}><span>${bps ? `${bps / 100}%` : 'No tip'}</span></label>`).join('');
  const pays = ['card', 'apple_pay', 'google_pay', 'venmo'].filter(method => !appHides(method)).map(method => `<label class="pay-tile${method === 'venmo' ? ' is-off' : ''}"><input type="radio" name="payMethod" value="${method}"${settings.payMethod === method ? ' checked' : ''}${method === 'venmo' ? ' disabled' : ''}><span class="pay-icon">${payIcons[method]}</span><span class="pay-name">${payLabels[method]}</span>${method === 'venmo' ? '<span class="pay-note">Coming soon</span>' : ''}</label>`).join('');
  const bars = (state.bars ?? []).filter(bar => bar.onRounds).map(bar => `<option value="${escape(bar.id)}"${settings.homeVenue === bar.id ? ' selected' : ''}>${escape(bar.name)}</option>`).join('');
  const provider = squareOn() ? payNote() : 'Simulated payments: no card is asked for and no money moves.';
  return `<section class="account-page">${head}
    <form id="account-form" class="account-card stack">
      <h2>Profile and ordering</h2>
      <div class="field"><label for="account-name">Name on your rounds</label><input id="account-name" name="name" autocomplete="name" maxlength="60" required value="${escape(account.name)}"></div>
      <fieldset class="field"><legend>Default tip</legend><div class="chip-row">${tips}</div><p class="field-hint">Starts every new round. You can change it at checkout.</p></fieldset>
      <fieldset class="field"><legend>Preferred way to pay</legend><div class="pay-grid">${pays}</div><p class="field-hint">${provider} Rounds never sees or stores card numbers: they go into Square’s secure field at checkout.</p></fieldset>
      <div class="field"><label for="account-bar">Your bar</label><select id="account-bar" name="homeVenue"><option value="">Ask me each time</option>${bars}</select><p class="field-hint">Opens first when you come back.</p></div>
      <button class="btn btn-primary" type="submit"${state.busy ? ' disabled' : ''}>Save settings</button>
    </form>
    <div class="account-card stack"><h2>On this phone</h2><div class="list-row"><div><strong>Sounds</strong><p class="muted">A short tone when a code scans, a drink is ready or an order comes in. The phone still buzzes when they are off.</p></div>${option(soundsOn() ? 'On' : 'Off', 'toggle-sounds', '', { className: 'btn btn-small btn-quiet', pressed: soundsOn(), ariaLabel: `Sounds ${soundsOn() ? 'on' : 'off'}` })}</div>${diagnosticsRow()}</div>
    <form id="password-form" class="account-card stack">
      <h2>Sign-in and security</h2>
      <p class="muted">Signs in with ${ways.length ? ways.join(', ') : 'Google or Apple'}.</p>
      ${emailStatus(account)}
      ${account.hasPassword ? '<div class="field"><label for="current-password">Current password</label><input id="current-password" name="current" type="password" autocomplete="current-password" required></div>' : ''}
      ${account.hasPassword || account.email ? `<div class="field"><label for="new-password">${account.hasPassword ? 'New password' : 'Add a password'}</label><input id="new-password" name="next" type="password" autocomplete="new-password" minlength="8" required><p class="field-hint">At least 8 characters. Other devices are signed out.</p></div>
      <button class="btn" type="submit"${state.busy ? ' disabled' : ''}>${account.hasPassword ? 'Change password' : 'Add password'}</button>` : ''}
      <div class="account-row"><div><strong>Lost a phone?</strong><p class="muted">Sign out everywhere except here.</p></div>${option('Sign out other devices', 'sign-out-others', '', { className: 'btn' })}</div>
    </form>
    ${passkeyCard(account)}
    <div class="account-card danger-zone"><h2>Delete account</h2><p class="muted">Removes your sign-in, settings and any staff access. Past orders stay in the bar’s records as receipts.</p>${option('Delete my account', 'delete-account', '', { className: 'btn btn-danger' })}</div>
  </section>`;
}

// Verified or not, and a way to get a new link. Google and Apple accounts arrive verified.
function emailStatus(account) {
  if (!account.email) return '';
  const badge = account.emailVerified ? '<span class="badge badge-verified">Verified</span>' : '<span class="badge badge-unverified">Not verified</span>';
  const note = account.emailVerified ? '' : state.options?.email
    ? '<p class="muted">Open the link we emailed you to confirm it. A bar owner can add you to the staff by email only once it is confirmed.</p>'
    : '<p class="muted">Email is not set up on this server yet, so no confirmation link can be sent.</p>';
  const actions = !account.emailVerified && state.options?.email
    ? `<div class="email-actions">${option('Resend link', 'resend-verification', '', { className: 'btn', disabled: state.busy })}${state.options?.outbox ? option('Open local outbox', 'open-outbox', '', { className: 'btn btn-quiet' }) : ''}</div>` : '';
  return `<div class="account-row email-status"><div><strong>Email</strong><p class="email-line"><span>${escape(account.email)}</span> ${badge}</p>${note}</div>${actions}</div>`;
}

// ---- Face ID: passkeys (docs/superpowers/specs/2026-12-11-passkeys-design.md) ---------------------------------------------
// The phone keeps the key and checks the face or fingerprint; Rounds keeps only the public key. The server makes and checks
// every challenge; these helpers only carry the bytes between it and the browser.
const passkeysReady = () => typeof window.PublicKeyCredential === 'function' && Boolean(navigator.credentials?.create) && window.isSecureContext !== false;
const faceIdName = () => /iPhone|iPad/.test(navigator.userAgent) ? 'Face ID' : /Macintosh/.test(navigator.userAgent) ? 'Touch ID' : 'a passkey';
const fromB64 = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)), char => char.charCodeAt(0)).buffer;
const toB64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const withIds = list => (list ?? []).map(entry => ({ ...entry, id: fromB64(entry.id) }));

function credentialJSON(credential) {
  const answer = credential.response;
  const base = { id: credential.id, rawId: toB64(credential.rawId), type: credential.type, clientExtensionResults: {}, ...(credential.authenticatorAttachment && { authenticatorAttachment: credential.authenticatorAttachment }) };
  if (answer.attestationObject) return { ...base, response: { clientDataJSON: toB64(answer.clientDataJSON), attestationObject: toB64(answer.attestationObject), transports: answer.getTransports?.() ?? [] } };
  return { ...base, response: { clientDataJSON: toB64(answer.clientDataJSON), authenticatorData: toB64(answer.authenticatorData), signature: toB64(answer.signature), ...(answer.userHandle && { userHandle: toB64(answer.userHandle) }) } };
}

// The person closed the sheet, or this device has no passkey for Rounds: nothing went wrong, so say nothing.
const passkeyCancelled = error => ['NotAllowedError', 'AbortError'].includes(error?.name);

async function passkeySignIn() {
  if (state.busy) return;
  state.busy = true;
  state.signInError = '';
  render();
  try {
    const options = await request('/passkeys/options', { method: 'POST', token: null, body: { remember: $('#sign-in-remember')?.checked === true } });
    let credential;
    try {
      credential = await navigator.credentials.get({ publicKey: { ...options, challenge: fromB64(options.challenge), allowCredentials: withIds(options.allowCredentials) } });
    } catch (error) {
      if (passkeyCancelled(error)) { state.busy = false; render(); return; }
      reportError('native', error, { where: 'passkey sign-in' });
      throw new Error(`${faceIdName() === 'a passkey' ? 'Passkey' : faceIdName()} sign-in didn’t work on this device. Use your password.`);
    }
    const account = await request('/passkeys/sign-in', { method: 'POST', token: null, body: { response: credentialJSON(credential) } });
    Object.assign(state, { signIn: false, signInError: '', busy: false, signUp: false, authNotice: '', account });
    applyAccountSettings();
    await acceptInvite();
    await confirmEmailLink();
    loadWorkspace();
  } catch (error) {
    showSignIn(error.message);
  }
}

function passkeyCard(account) {
  if (!state.options?.passkeys) return '';
  const when = ms => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const rows = (account.passkeys ?? []).map(passkey => `<div class="account-row"><div><strong>${escape(passkey.name)}</strong><p class="muted">Added ${escape(when(passkey.createdAt))}${passkey.lastUsedAt ? `. Last used ${escape(when(passkey.lastUsedAt))}` : ''}</p></div>${option('Remove', 'passkey-remove', passkey.id, { className: 'btn btn-quiet', disabled: state.busy, ariaLabel: `Remove the ${passkey.name} passkey` })}</div>`).join('');
  const add = !passkeysReady() ? '<p class="muted">This browser can’t make passkeys. Try Safari on iPhone or Chrome.</p>'
    : `<form id="passkey-form" class="stack">${account.hasPassword ? '<div class="field"><label for="passkey-password">Your password, to add it</label><input id="passkey-password" name="password" type="password" autocomplete="current-password" required></div>' : ''}<button class="btn" type="submit"${state.busy ? ' disabled' : ''}>${icon('faceid')} Add ${faceIdName()}</button></form>`;
  return `<div class="account-card stack" id="passkeys"><h2>Face ID &amp; passkeys</h2><p class="muted">Sign in with ${faceIdName()} instead of a password. Your phone keeps the key and checks it’s you; Rounds never sees your face or fingerprint.</p>${rows}${add}</div>`;
}

async function addPasskey(form) {
  state.busy = true;
  render();
  try {
    const options = await request('/account/passkey-options', { method: 'POST', token: null, body: { password: String(new FormData(form).get('password') ?? '') } });
    let credential;
    try {
      credential = await navigator.credentials.create({ publicKey: { ...options, challenge: fromB64(options.challenge), user: { ...options.user, id: fromB64(options.user.id) }, excludeCredentials: withIds(options.excludeCredentials) } });
    } catch (error) {
      if (passkeyCancelled(error)) return;
      if (error?.name === 'InvalidStateError') throw new Error('This phone already has a passkey for your account.');
      reportError('native', error, { where: 'passkey add' });
      throw new Error('This device couldn’t make a passkey. Try again.');
    }
    state.account = await request('/account/passkey', { method: 'POST', token: null, body: { response: credentialJSON(credential) } });
    toast(`${faceIdName() === 'a passkey' ? 'Passkey' : faceIdName()} added. Use it next time you sign in.`);
  } catch (error) {
    toast(error.message, 'warning');
  } finally {
    state.busy = false;
    render();
  }
}

async function accountCall(path, body, success) {
  state.busy = true;
  render();
  try {
    const result = await request(path, { method: 'POST', body, token: null });
    if (result?.userId) { state.account = result; applyAccountSettings(); }
    toast(typeof success === 'function' ? success(result) : success);
    return result;
  } catch (error) {
    toast(error.message, 'warning');
    return null;
  } finally {
    state.busy = false;
    render();
  }
}

function confirmedRejection(error) {
  // These domain responses prove no intent was created for this key. Transport,
  // throttling and authentication failures say nothing about an earlier attempt.
  // A declined refund is final for its key: the manager starts a new refund if they still want one.
  if (error.status === 402 && error.code === 'refund_declined') return true;
  // These checks run only after looking for an existing key. A generic 429 or 403 still keeps the request.
  if (error.status === 429 && ['too_many_holds', 'too_many_declines'].includes(error.code)) return true;
  if (error.status === 403 && ['guest_blocked', 'refund_over_limit'].includes(error.code)) return true;
  return [400, 409, 422, 503].includes(error.status) && new Set([
    'invalid_request', 'invalid_items', 'invalid_quantity', 'invalid_modifier',
    'invalid_tip', 'invalid_customer_name', 'invalid_operation_key', 'venue_paused',
    'item_unavailable', 'intake_capacity', 'price_changed', 'nothing_to_charge', 'order_too_large', 'too_many_waiting_orders', 'stale_version', 'invalid_version',
    'rounds_disabled', 'payments_not_connected', 'already_refunded', 'typed_refund_exists', 'refund_other_account', 'nothing_to_refund',
    'invalid_refund', 'refund_exceeds_balance', 'refund_blocked', 'refund_pending', 'invalid_payment', 'payment_required',
  ]).has(error.code);
}

async function sendCheckout(reviewed) {
  return perform(async () => {
    const key = accountKey('basket');
    const basket = await update(key, previous => {
      const current = normalizedBasket(previous);
      if (!reviewed) {
        if (!current.pending) throw new Error('There is no pending authorization to retry.');
        return current;
      }
      if (current.pending) throw new Error('An authorization is already recorded. Retry the original request from Your round.');
      const picks = items => JSON.stringify(items.map(({ itemId, quantity, modifier }) => ({ itemId, quantity, modifier })));
      if (!current.items.length) throw new Error('This round was already sent, probably from another tab. Check My orders.');
      if (picks(current.items) !== picks(reviewed.items) || current.tipBps !== reviewed.tipBps) throw new Error('Your round changed. Review it again.');
      return { ...current, pending: { ...reviewed, idempotencyKey: crypto.randomUUID() } };
    }, { durable: true });
    state.basket = basket;
    const payload = basket.pending;
    try {
      const order = await request('/orders', { method: 'POST', body: payload });
      if (!order?.id || !order?.payment) throw new Error('Authorization response was incomplete. Retry the original request from Your round.');
      await saveOrder(order);
      state.basket = await update(key, previous => previous?.pending?.idempotencyKey === payload.idempotencyKey
        ? { ...basketDefault, firstName: payload.firstName ?? '', lastName: payload.lastName ?? '' }
        : normalizedBasket(previous), { durable: true });
      state.currentOrder = order.id;
      state.customerView = 'orders';
      window.scrollTo({ top: 0 });
      // In the app: ask once whether to buzz when the drinks are ready (the moment the question makes sense).
      enableAppPush({ ask: true });
      return order;
    } catch (error) {
      if (confirmedRejection(error)) {
        state.basket = await update(key, previous => previous?.pending?.idempotencyKey === payload.idempotencyKey ? { ...previous, pending: null } : normalizedBasket(previous), { durable: true });
      }
      throw error;
    }
  }, order => order.payment.state === 'authorization_confirmed' ? 'Order sent. Your card is held, not charged.' : paymentLabels[order.payment.state] ?? 'Order recorded.');
}

// What the bartender needs to hear after a claim: only a confirmed capture means "make the drinks".
function claimOutcome(result) {
  const payment = result.payment.state;
  if (payment === 'capture_confirmed') return 'Charged. Make the drinks.';
  if (payment === 'capture_failed') return { text: 'Capture failed, so the order is closed and nothing was charged. Ask the guest to order again.', type: 'warning' };
  return { text: `${paymentLabels[payment] ?? human(payment)}. Do not make these drinks until the capture confirms.`, type: 'warning' };
}

function mutateOrder(order, action, body, message) {
  return perform(async () => {
    const result = await request(`/orders/${encodeURIComponent(order.id)}/${action}`, { method: 'POST', body });
    await saveOrder(result);
    if (action === 'claim') cue(result.payment.state === 'capture_confirmed' ? 'captured' : 'capture-failed');
    else if (action === 'prepare') cue('tick');
    else if (action === 'serve') cue('served');
    if (action === 'claim') state.barView = 'making';
    if (action === 'serve') state.barView = null;
    if (action === 'claim') {
      state.scanToken = '';
      state.scanOrder = '';
      state.lookup = '';
    }
    return result;
  }, message);
}

// "All made": mark every open drink in one tap, one request per drink, each on the version the last one returned.
function prepareAll(id) {
  const first = findOrder(id);
  if (!first || prohibited()) return;
  const lines = first.items.filter(entry => !entry.prepared).map(line => ({ orderId: id, lineId: line.id }));
  return perform(async () => {
    let order = first;
    for (const line of first.items.filter(entry => !entry.prepared)) {
      order = await request(`/orders/${encodeURIComponent(id)}/prepare`, { method: 'POST', body: { version: order.version, itemId: line.id, prepared: true } });
      await saveOrder(order);
    }
    cue('tick');
    return order;
  }, () => { recordMade(`All made for ${tag(first)}`, lines, 'All made. Hand it off.'); return ''; });
}

function orderDialog(order, action) {
  if (!order || prohibited()) return;
  // Every way into a claim (Review, demo scanner, camera) stops here while intake is paused.
  if (action === 'claim' && state.config?.paused) return toast('Claims are paused by the manager. Finish your current rounds.', 'warning');
  const data = { version: order.version };
  const matched = action === 'claim' && state.scanOrder === order.id && state.scanToken ? '<p class="inline-success">QR matched this order. If in doubt, ask for the last name.</p>' : '';
  const heading = `${matched}<div class="dialog-order">${identity(order)}${guestCard(order)}</div>`;
  if (action === 'claim' || action === 'serve') {
    const claim = action === 'claim';
    const itemList = order.items.map(line => `<li>${line.quantity} × ${escape(line.name)}${line.modifier ? `, ${escape(line.modifier)}` : ''}</li>`).join('');
    const scanToken = !state.scanOrder || state.scanOrder === order.id ? state.scanToken : '';
    const unavailable = claim ? [...new Set(order.items.filter(line => state.menu.find(item => item.id === line.itemId)?.available === false).map(line => line.name))] : [];
    const warning = unavailable.length ? `<p class="inline-warning">Marked unavailable on the menu: ${unavailable.map(escape).join(', ')}. Confirm you can make it before claiming.</p>` : '';
    // Preferences: IDs checked at the door need no box here; a scan-to-claim bar claims only from the guest's QR.
    // One tap (owner, 2026-12-12): the button states what the bartender confirms by pressing it, in place of a box to tick.
    const idBox = doorCheck() ? '<p class="fine-print">IDs are checked at the door. Match the guest’s name and number.</p>'
      : `<p class="claim-confirm">${claim ? 'Check the guest’s ID against the last name first.' : 'Hand these to the guest whose ID you checked.'}</p>`;
    const amount = money(order.money.total);
    const charge = `Charge ${amount}${squareOn() ? '' : ' (demo)'}`;
    const press = claim ? (doorCheck() ? charge : `ID checked · ${charge}`) : (doorCheck() ? 'Hand off' : 'Right guest · Hand off');
    const effect = claim
      ? `${squareOn() ? `This charges the guest’s card ${amount} now${liveOn() ? ' (real money)' : ' (Square sandbox, no real money)'}.` : 'Demo: nothing is really charged.'} Start making the drinks once the charge is confirmed.`
      : 'This marks the round handed off. A wrong guest can be undone in History.';
    const needScan = claim && state.config?.pickupScan && !scanToken;
    openDialog(claim ? (doorCheck() ? 'Claim' : 'Check ID & claim') : 'Hand off', `<form class="stack">${heading}<ul class="dialog-items">${itemList}</ul>${warning}${idBox}${needScan ? '<p class="inline-warning">This bar claims rounds by scanning. Scan the guest’s pickup QR to claim this round.</p>' : ''}<button class="btn btn-primary claim-press"${needScan ? ' disabled' : ''}>${press}</button><p class="fine-print">${effect}</p></form>`, form => {
      dialog.close();
      // Pressing the button is the bartender's word that the guest was matched and may be served.
      return mutateOrder(order, action, { ...data, eligible: !doorCheck(), ...(claim && scanToken ? { claimToken: scanToken } : {}) }, result => claim ? claimOutcome(result) : 'Handed off. Wrong guest? Undo it in History.');
    });
  }
  if (action === 'transfer') {
    const candidates = state.directory.filter(person => person.canOwn !== false && person.id !== order.ownerId);
    if (!candidates.length) { toast('No other staff member can take this order yet.', 'warning'); return; }
    const choice = candidates.length === 1 ? `<p>Assign this order to <strong>${escape(candidates[0].name)}</strong>. Their station will own preparation and handoff.</p><input type="hidden" name="ownerId" value="${escape(candidates[0].id)}">`
      : `<div class="field"><label for="transfer-to">Assign this order to</label><select id="transfer-to" name="ownerId">${candidates.map(person => `<option value="${escape(person.id)}">${escape(person.name)}</option>`).join('')}</select></div><p>Their station will own preparation and handoff.</p>`;
    openDialog('Transfer order', `<form class="stack">${heading}${choice}<button class="btn btn-primary">Confirm transfer</button></form>`, form => {
      dialog.close();
      return mutateOrder(order, action, { ...data, ownerId: String(form.get('ownerId')) }, 'Transfer recorded.');
    });
  }
  if (action === 'cancel') openDialog('Cancel order', `<form class="stack">${heading}<p>Cancel this waiting order and request ${liveOn() ? 'a release of the hold on the guest’s card' : squareOn() ? 'a sandbox authorization void' : 'a simulated authorization void'}?</p><button class="btn btn-danger">Confirm cancellation</button></form>`, () => {
    dialog.close();
    return mutateOrder(order, action, data, result => paymentLabels[result.payment.state] ?? 'Cancellation recorded.');
  });
  if (action === 'issue') {
    const choices = Object.entries(issueLabels).map(([value, label], index) => `<label class="check-field"><input type="radio" name="reason" value="${value}"${index ? '' : ' required'}><span>${escape(label)}</span></label>`).join('');
    openDialog('Report a service issue', `<form class="stack">${heading}<fieldset class="stack"><legend>What happened?</legend>${choices}</fieldset><p class="fine-print">The order moves to your hold list. No payment changes. Resume when it can continue, or a manager can refund it.</p><button class="btn btn-primary">Hold order</button></form>`, form => {
      dialog.close();
      return mutateOrder(order, 'issue', { ...data, reason: form.get('reason') }, 'Order held for follow-up.');
    });
  }
  if (action === 'resume') openDialog('Resume order', `<form class="stack">${heading}<p>Return this order to production. Drinks already marked prepared stay prepared.</p><button class="btn btn-primary">Resume service</button></form>`, () => {
    dialog.close();
    return mutateOrder(order, 'resume', data, 'Order resumed.');
  });
  if (action === 'confirm') openDialog('Confirm receipt', `<form class="stack">${heading}<p>Confirm after you have received the order. This records your acknowledgment.</p><button class="btn btn-primary">I received my order</button></form>`, () => {
    dialog.close();
    return mutateOrder(order, action, {}, 'Receipt confirmed.');
  });
}

// Dollars typed by a person: "$1,000.50", "12", "12.5", ".5", "5." are accepted; exponents, a third decimal or stray characters are not.
function asCents(value) {
  let text = String(value).trim().replace(/^\$\s*/, '');
  if (/,/.test(text)) {
    if (!/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(text)) return NaN;
    text = text.replace(/,/g, '');
  }
  if (!/^(?:\d{1,7}(?:\.\d{0,2})?|\.\d{1,2})$/.test(text)) return NaN;
  const [whole, fraction = ''] = text.split('.');
  return Number(whole || 0) * 100 + Number(fraction.padEnd(2, '0'));
}

function refundReview(order) {
  if (!order || prohibited() || !state.durable) return;
  const pending = state.refunds[order.id];
  const max = order.money.total - (order.payment.refunded ?? 0);
  const mode = liveOn() ? 'live' : squareOn() ? 'sandbox' : 'simulated';
  const form = pending ? `<p>Retry the original ${pending.amount === undefined ? '' : `${money(pending.amount)} `}${mode} refund request.</p>`
    : `<p>Refund up to ${money(max)} of the ${mode} payment. Refunding blocks further fulfillment for this order.</p><label for="refund-amount">Amount in USD</label><input type="text" id="refund-amount" name="amount" inputmode="decimal" value="${(max / 100).toFixed(2)}" required autocomplete="off">`;
  openDialog(pending ? 'Retry refund' : 'Confirm refund', `<form class="stack"><p><strong>${escape(order.customerName)}, ${escape(tag(order))}</strong></p>${form}<button class="btn btn-danger">${pending ? 'Retry same refund' : liveOn() ? 'Confirm live refund' : squareOn() ? 'Confirm sandbox refund' : 'Confirm demo refund'}</button></form>`, fields => {
    const amount = pending ? pending.amount : asCents(fields.get('amount'));
    if (!pending && (!Number.isSafeInteger(amount) || amount < 1 || amount > max)) {
      const input = $('#refund-amount');
      input.setCustomValidity(`Enter an amount between $0.01 and ${money(max)}.`);
      input.reportValidity();
      return;
    }
    dialog.close();
    return sendRefund(order, amount, Boolean(pending)).then(() => state.guest && reloadGuest());
  });
  $('#refund-amount')?.addEventListener('input', event => event.target.setCustomValidity(''));
}

async function sendRefund(order, amount, retry, extra = {}) {
  return perform(async () => {
    const key = accountKey('refunds');
    state.refunds = await update(key, previous => {
      const operations = previous ?? {};
      if (retry) {
        if (!operations[order.id]) throw new Error('The previous refund has already been resolved.');
        return operations;
      }
      if (operations[order.id]) throw new Error('A pending refund already exists for this order. Retry the original request.');
      return { ...operations, [order.id]: { version: order.version, ...(amount !== undefined && { amount }), idempotencyKey: crypto.randomUUID(), ...extra } };
    }, { durable: true });
    const body = state.refunds[order.id];
    async function clearRefund() {
      state.refunds = await update(key, previous => {
        const operations = { ...previous };
        if (operations[order.id]?.idempotencyKey === body.idempotencyKey) delete operations[order.id];
        return operations;
      }, { durable: true });
    }
    try {
      const result = await request(`/orders/${encodeURIComponent(order.id)}/refund`, { method: 'POST', body });
      if (!result?.payment) throw new Error('Refund response was incomplete. Review the order or retry the original request.');
      await saveOrder(result);
      if (!/unknown|pending|requested/.test(result.payment.state)) await clearRefund();
      return result;
    } catch (error) {
      if (confirmedRejection(error)) await clearRefund();
      throw error;
    }
  }, order => paymentLabels[order.payment.state] ?? 'Refund state refreshed.');
}

// A manager marks a guest a VIP at this bar (or not): their rounds get a head start in Rounds to claim.
function vipAction(customerId, vip) {
  return perform(async () => {
    const result = await request('/vips', { method: 'POST', body: { customerId, vip } });
    if (state.dashboard) state.dashboard = { ...state.dashboard, vips: result.vips };
    state.orders = state.orders.map(order => (order.customerId === customerId ? { ...order, vip } : order));
    return result;
  }, vip ? 'Marked as a VIP. Their rounds get a head start in Rounds to claim.' : 'No longer a VIP here.');
}

async function managerAction(path, body, success) {
  return perform(async () => {
    const result = await request(`/${path}`, { method: 'POST', body });
    if (path === 'menu/availability') {
      state.menu = result;
      await write(catalogKey(), { items: result, config: state.config, mode: 'simulation' });
    } else if (path === 'config') {
      state.config = result;
      await write(catalogKey(), { items: state.menu, config: result, mode: 'simulation' });
    } else if (result?.metrics) {
      state.dashboard = result;
      await write(accountKey('dashboard'), result);
    }
    return result;
  }, success);
}

// A pickup QR holds a link to this app, "https://<host>/#claim=<order id>.<token>.<bar>", so any camera app (an iPad's
// included) opens the order on the bar device. The bar is there so a code from another bar is turned away by name before
// anything is looked up (docs/superpowers/specs/2026-12-11-multi-bar-safety-design.md, layer 4). Codes made before the bar
// was added, and the older "rounds:claim:<id>:<token>" text, are still read; the server's own bar check still applies.
const claimText = /^rounds:claim:(?:([0-9a-f-]{36}):)?([A-Za-z0-9_-]{16,})$/;
const claimLink = /^https?:\/\/[^\s#]+#claim=([0-9a-f-]{36})\.([A-Za-z0-9_-]{16,})(?:\.([a-z0-9-]{1,40}))?$/;
const tabText = /^rounds:tab:([0-9a-f-]{36}):([A-Za-z0-9_-]{16,})$/;
const tabLink = /^https?:\/\/[^\s#]+#tab=([0-9a-f-]{36})\.([A-Za-z0-9_-]{16,})(?:\.([a-z0-9-]{1,40}))?$/;
function parseScan(raw) {
  const text = String(raw ?? '').trim();
  const tab = tabText.exec(text) ?? tabLink.exec(text);
  if (tab) return { tab: tab[1], token: tab[2], venue: tab[3] ?? null };
  const match = claimText.exec(text) ?? claimLink.exec(text);
  return match ? { id: match[1] ?? '', token: match[2], venue: match[3] ?? null } : null;
}
// The bar a scanned code belongs to, if it is not this one.
function otherBarOf(scan) {
  const venue = scan.venue ? state.options?.renamedVenues?.[scan.venue] ?? scan.venue : null;
  return venue && state.venueId && venue !== state.venueId ? venue : null;
}

// A guest's tab QR opens their tab on the bar device, ready to ring drinks on.
function openScannedTab(tab) {
  const id = tab.id;
  saveTab(tab);
  if (!tab || tab.state !== 'open') return toast(tab ? 'That tab is closed. Ask the guest to open a new one.' : 'That tab isn’t open here.', 'warning');
  state.barView = 'tabs';
  state.openTab = id;
  state.tabDrinkSearch = '';
  render();
}

// Why a scanned pickup code is not on the waiting list, in words the bartender can act on.
function scanMiss(order) {
  if (!order) return 'This pickup code is not waiting here. Ask the guest for their last name or number.';
  const by = order.ownerId === state.session?.actor.id ? 'you' : staffName(order.ownerId) ?? 'another bartender';
  if (order.ownerId && order.fulfillment === 'served') return `Already handed off${order.closedAt ? ` at ${clock(order.closedAt)}` : ''} by ${by}.`;
  if (order.ownerId) return `${staffName(order.ownerId) ?? 'Another bartender'} already claimed this order.`;
  if (order.fulfillment === 'cancelled' || order.closedAt) return 'This order was cancelled or expired. Nothing was charged. Ask the guest to order again.';
  return 'This order is not ready to claim yet. Ask the guest to check their phone.';
}

async function applyScan(raw) {
  const scan = parseScan(raw);
  if (!scan) return false;
  const elsewhere = otherBarOf(scan);
  if (elsewhere) {
    // Never claimed, charged or rung up here: the guest is at the wrong bar, or this device is.
    cue('scan-miss');
    const there = state.options?.venues?.[elsewhere] ?? 'another bar';
    flashScreen('wrong', '', `Wrong bar: this is for ${there}.`);
    toast(`Wrong bar: this ${scan.tab ? 'tab' : 'round'} is for ${there}, not ${barName()}. Nothing was charged here.`, 'warning');
    return true;
  }
  // Resolve the code against the current session before showing a name, tray or automatic countdown.
  if ($('#handoff')?.open) return true;
  const version = workspaceVersion;
  let known = null;
  if (scan.id || scan.tab) {
    try {
      known = await request(`/${scan.tab ? 'tabs' : 'orders'}/${encodeURIComponent(scan.tab || scan.id)}/scan`,
        { method: 'POST', body: { claimToken: scan.token } });
    } catch (error) {
      if (version !== workspaceVersion) return true;
      const message = error.status === 404 ? (scan.tab ? 'That tab isn’t open here.' : scanMiss(null))
        : error.code === 'invalid_claim_token' ? error.message : 'Could not check this QR. Scan again.';
      cue('scan-miss');
      flashScreen('wrong', '', message);
      toast(message, 'warning');
      return true;
    }
    if (version !== workspaceVersion || $('#handoff')?.open) return true;
  }
  cue('scan');
  if (scan.tab) { closeScanner(); openScannedTab(known); return true; }
  if (known) state.orders = [known, ...state.orders.filter(entry => entry.id !== known.id)];
  const order = scan.id ? waitingOrders().find(entry => entry.id === scan.id) : undefined;
  if (known && known.ownerId && known.ownerId === state.session?.actor.id && !known.closedAt && !['served', 'cancelled'].includes(known.fulfillment)) {
    state.scanToken = '';
    state.scanOrder = '';
    openMyRound(known, scan.token);
    return true;
  }
  state.scanToken = order || !scan.id ? scan.token : '';
  state.scanOrder = order?.id ?? '';
  render();
  if (order) orderDialog(order, 'claim');
  else if (scan.id && scanner.open) {
    // Keep scanning: say why over the camera and stay on it for the next guest.
    cue('scan-miss');
    flashScreen('wrong', '', scanMiss(known));
    toast(scanMiss(known), 'warning');
  } else {
    if (scan.id) { cue('scan-miss'); flashScreen('wrong', '', scanMiss(known)); toast(scanMiss(known), 'warning'); }
    if (!$('#lookup')) { state.barView = 'new'; render(); }
    $('#lookup')?.focus();
  }
  return true;
}

// A pickup link opened by the tablet's camera app lands here. It is applied on the bartender workspace and then
// removed from the address bar, so the code does not linger in the tab.
function takeClaimLink() {
  if (!location.hash.startsWith('#claim=') && !location.hash.startsWith('#tab=')) return;
  const raw = location.href;
  history.replaceState(null, '', location.pathname + location.search);
  if (!parseScan(raw)) return;
  if (state.role === 'bartender') state.pendingClaim = raw;
  else toast('That pickup code is for the bartender. Show it at the bar.', 'warning');
}
async function consumeClaimLink() {
  if (!state.pendingClaim || state.role !== 'bartender' || state.loading || !state.payOptions || prohibited()) return;
  const raw = state.pendingClaim;
  state.pendingClaim = '';
  await applyScan(raw);
}

// Demo only: stands in for the bar tablet's camera by reading the pickup QR shown on this browser's Customer tab.
// The token goes from the guest's screen to the bartender the same way a camera would carry it; the server still checks it on claim.
async function demoScan() {
  if (prohibited()) return;
  let raw = '';
  try {
    const guest = await read(sessionKey('customer'));
    if (guest?.token) {
      // Whatever the guest's phone is showing, even if this device's list has not caught up yet: applyScan fetches it.
      const showing = (await request('/orders', { token: guest.token }))
        .filter(order => order.claimToken)
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (showing) raw = `rounds:claim:${showing.id}:${showing.claimToken}`;
    }
  } catch { /* Nothing readable in view; the note below says so. */ }
  if (!await applyScan(raw)) {
    const note = $('#demo-scan-note');
    if (note) note.textContent = 'No guest QR in view. Place an order on the Customer tab first.';
  }
}

// The fastest QR reader this browser has. BarcodeDetector is built into Chrome on Android and desktops; Safari has none,
// so a bundled decoder reads frames drawn onto a canvas: ZXing (zxing-wasm, loaded only then), with jsQR as its fallback.
// All return [{ rawValue }].
let jsQRLoad = null;
function loadJsQR() {
  jsQRLoad ??= new Promise((resolve, reject) => {
    if (window.jsQR) return resolve(window.jsQR);
    const script = document.createElement('script');
    script.src = '/vendor/jsQR.js';
    script.onload = () => (window.jsQR ? resolve(window.jsQR) : reject(new Error('QR decoder missing')));
    script.onerror = () => reject(new Error('QR decoder unavailable'));
    document.head.append(script);
  }).catch(error => { jsQRLoad = null; throw error; });
  return jsQRLoad;
}
// In the iPhone app, Apple's Vision reads the frame: faster than jsQR, and better with tilted, dim or glary phones. An app
// without the RoundsDevice plugin (older build) or any native error falls back to jsQR for the rest of the scan.
function nativeQrReader(fallback) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  let useFallback = false;
  return async video => {
    if (useFallback) return (await fallback())(video);
    if (!video.videoWidth) return [];
    const scale = Math.min(1, 1080 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      const found = await native('RoundsDevice', 'detectQR', { image: canvas.toDataURL('image/jpeg', 0.7).split(',')[1] });
      return typeof found?.value === 'string' && found.value ? [{ rawValue: found.value }] : [];
    } catch (error) {
      reportError('native', error, { where: 'Vision scan' });
      useFallback = true;
      return (await fallback())(video);
    }
  };
}

async function qrReader() {
  if (nativeApp) {
    let bundled = null;
    return nativeQrReader(async () => (bundled ??= await bundledQrReader()));
  }
  if (window.BarcodeDetector) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats?.() ?? ['qr_code'];
      if (formats.includes('qr_code')) {
        const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
        return video => detector.detect(video);
      }
    } catch { /* Fall through to the bundled decoder. */ }
  }
  return bundledQrReader();
}

// ZXing-C++ compiled to WebAssembly. It reads small, tilted, blurred and glary codes that jsQR misses (see PROJECT_STATUS,
// "ZXing reads the pickup QR"). Its 1 MB of WebAssembly comes from this server only, never a CDN.
let zxingLoad = null;
function loadZXing() {
  zxingLoad ??= new Promise((resolve, reject) => {
    if (window.ZXingWASM) return resolve(window.ZXingWASM);
    const script = document.createElement('script');
    script.src = '/vendor/zxing-reader-3.1.8.js';
    script.onload = () => (window.ZXingWASM ? resolve(window.ZXingWASM) : reject(new Error('ZXing decoder missing')));
    script.onerror = () => reject(new Error('ZXing decoder unavailable'));
    document.head.append(script);
  }).then(async zxing => {
    await zxing.prepareZXingModule({ overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? '/vendor/zxing_reader-3.1.8.wasm' : prefix + path) }, fireImmediately: true });
    return zxing;
  }).catch(error => { zxingLoad = null; throw error; });
  return zxingLoad;
}

// jsQR reads from the first frame; ZXing loads alongside and takes over once it's ready. If ZXing can't load (offline, an
// old browser without WebAssembly) or fails on a frame, jsQR carries on for the rest of the scan. Offline, ZXing isn't
// tried: it isn't kept by the service worker, and each failed load files error reports.
async function bundledQrReader() {
  const jsRead = await frameReader(await loadJsQR().then(jsQR => frame => jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'attemptBoth' })?.data));
  let zxRead = null;
  if (navigator.onLine !== false && window.WebAssembly) loadZXing().then(async zxing => {
    zxRead = await frameReader(async frame => (await zxing.readBarcodes(frame, { formats: ['QRCode'], tryHarder: true, tryInvert: true, maxNumberOfSymbols: 1 }))[0]?.text);
  }).catch(error => reportError('native', error, { where: 'ZXing load' }));
  return async video => {
    if (zxRead) {
      try { return await zxRead(video); } catch (error) { zxRead = null; reportError('native', error, { where: 'ZXing scan' }); }
    }
    return jsRead(video);
  };
}

// Draws the camera frame onto a canvas for a decoder that takes ImageData and returns the QR's text, or nothing.
async function frameReader(decode) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  let pass = 0;
  return async video => {
    if (!video.videoWidth) return [];
    // Every other frame reads the middle half of the picture at full resolution, so a small QR held a hand away in a
    // wide frame still has enough pixels. The other frames read the whole picture at most 720 px on the long side.
    const whole = pass++ % 2 === 0;
    const [width, height] = whole ? [video.videoWidth, video.videoHeight] : [Math.round(video.videoWidth / 2), Math.round(video.videoHeight / 2)];
    const [left, top] = whole ? [0, 0] : [Math.round((video.videoWidth - width) / 2), Math.round((video.videoHeight - height) / 2)];
    const scale = Math.min(1, (whole ? 720 : 960) / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.drawImage(video, left, top, width, height, 0, 0, canvas.width, canvas.height);
    // Both decoders try both polarities: a phone in dark mode or an inverted screenshot still reads.
    const text = await decode(context.getImageData(0, 0, canvas.width, canvas.height));
    return text ? [{ rawValue: text }] : [];
  };
}

// Close the scanner and put the cursor in the code search. The dialog hands focus back to its opener when it closes,
// so the search is focused after that.
function toCodeSearch() {
  closeScanner();
  if (!$('#lookup')) { state.barView = 'new'; render(); }
  if (dialog.open) {
    dialog.addEventListener('close', () => $('#lookup')?.focus(), { once: true });
    dialog.close();
  } else $('#lookup')?.focus();
}

// The scanner fills the screen (docs/superpowers/specs/2026-12-11-bartender-app-strategy.md §7): the camera behind a big
// square, Close and Torch at the top, Keep scanning and the two no-camera ways in (Number, Last name) at the bottom within
// thumb reach. It is its own <dialog>, so a claim or hand-off sheet slides up over the camera, and with Keep scanning on
// the camera picks up again when that sheet closes: a bartender works down the rail without reopening it.
const keepScanning = () => remembered('keepScanning', 'off') === 'on';
let scanSession = null;
let scanNoteUntil = 0;
const keypad = { digits: '', color: '' };

function scannerView() {
  const keep = keepScanning();
  return `<div class="scanner-view scanning">
    <video id="pickup-camera" autoplay muted playsinline></video>
    <div class="scanner-top">${option('<span aria-hidden="true">✕</span> Close', 'scanner-close', '', { className: 'scanner-btn', ariaLabel: 'Close scanner' })}<h2 id="scanner-title" class="scanner-title">${escape(barName())}</h2><span id="scanner-torch" class="scanner-torch-slot"></span></div>
    <div class="scanner-reticle" aria-hidden="true"><span class="scanner-frame"></span><span class="scanner-line"></span></div>
    <p id="scan-note" class="scanner-note" role="status" aria-live="polite">${state.demo ? 'Demo: hold up a guest’s QR, or wait a moment and Rounds picks a guest.' : 'Starting the camera…'}</p>
    <div class="scanner-bottom">${option('<span class="scanner-switch" aria-hidden="true"></span>Keep scanning', 'keep-scanning', '', { className: `scanner-btn scanner-keep${keep ? ' on' : ''}`, pressed: keep })}<div class="scanner-row">${option('<span class="scanner-key" aria-hidden="true">123</span>Number', 'scan-keypad', '', { className: 'scanner-btn scanner-big', ariaLabel: 'Find by number' })}${option('<span class="scanner-key" aria-hidden="true">Aa</span>Last name', 'type-code', '', { className: 'scanner-btn scanner-big', ariaLabel: 'Find by last name' })}</div></div>
  </div>`;
}

function setScanNote(message, type = '', hold = 0) {
  const note = $('#scan-note');
  if (!note) return;
  note.textContent = message;
  note.className = `scanner-note${type ? ` is-${type}` : ''}`;
  if (hold) scanNoteUntil = Date.now() + hold;
}

function closeScanner() {
  if (scanner.open) scanner.close();
}

function stopCamera(session) {
  session.run += 1;
  clearTimeout(session.timer);
  clearTimeout(session.demoTimer);
  session.stream?.getTracks().forEach(track => track.stop());
  session.stream = null;
  session.track = null;
}

async function scanPickup(mode) {
  // 'keypad' opens straight on the number pad, with no camera asked for.
  const pad = mode === 'keypad';
  if (prohibited() || scanner.open) return;
  if (!pad && !state.demo && !navigator.mediaDevices?.getUserMedia) return;
  const session = { run: 0, closed: false, stream: null, track: null, torch: false, timer: 0, demoTimer: 0, startedAt: 0, strangers: 0,
    lastRaw: '', quietUntil: 0, hit: false, keypad: pad };
  scanSession = session;
  keypad.digits = '';
  keypad.color = '';
  scanNoteUntil = 0;
  scanner.innerHTML = pad ? keypadView() : scannerView();
  scanner.showModal();
  scanner.addEventListener('close', () => {
    session.closed = true;
    stopCamera(session);
    if (scanSession === session) scanSession = null;
    scanner.innerHTML = '';
  }, { once: true });
  if (pad) { $('[data-action="keypad-key"][data-value="1"]')?.focus(); return; }
  await startCamera(session);
}

async function startCamera(session) {
  const video = $('#pickup-camera');
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('No camera API'), { name: 'NotFoundError' });
    const read = await qrReader();
    // Ask for a sharp picture: a phone screen a hand away is small in a wide frame.
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    if (session.closed || session.keypad) { stream.getTracks().forEach(track => track.stop()); return; }
    session.stream = stream;
    video.srcObject = stream;
    await video.play();
    session.track = stream.getVideoTracks()[0] ?? null;
    tuneCamera(session);
    if (!state.demo) setScanNote('Hold the guest’s phone a hand away, inside the square.');
    session.startedAt = Date.now();
    scanFrames(session, video, read);
  } catch (error) {
    if (session.closed) return;
    if (state.demo) {
      // Most demo visitors have no camera, or say no: only an unexpected failure is reported.
      if (!['NotAllowedError', 'NotFoundError', 'OverconstrainedError'].includes(error?.name)) reportError('native', error, { where: 'camera' });
      $('.scanner-view')?.classList.add('no-camera');
    } else {
      reportError('native', error, { where: 'camera' });
      return scanFallBack(error?.name === 'NotAllowedError'
        ? 'Camera access is off for Rounds. Type the guest’s last name or number, or allow the camera in the browser settings.'
        : 'The camera is not available. Type the guest’s last name or number.');
    }
  }
  if (state.demo) demoAutoPick(session);
}

// Continuous focus where the camera offers it, and a torch button where the browser can switch the light (Android Chrome).
function tuneCamera(session) {
  const capabilities = session.track?.getCapabilities?.() ?? {};
  if (capabilities.focusMode?.includes('continuous')) session.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  const slot = $('#scanner-torch');
  if (slot && capabilities.torch) slot.innerHTML = option('<span aria-hidden="true">⚡</span> Torch', 'scanner-torch', '', { className: 'scanner-btn', pressed: false, ariaLabel: 'Torch' });
}

async function toggleTorch() {
  const session = scanSession;
  if (!session?.track) return;
  const on = !session.torch;
  try {
    await session.track.applyConstraints({ advanced: [{ torch: on }] });
    session.torch = on;
    const button = $('[data-action="scanner-torch"]');
    button?.setAttribute('aria-pressed', String(on));
    button?.classList.toggle('on', on);
  } catch { setScanNote('This camera can’t switch its light on.', 'warning', 3000); }
}

// The camera cannot help: close it and put the bartender straight into the code search, with the reason.
function scanFallBack(message) {
  closeScanner();
  toast(message, 'warning');
  toCodeSearch();
}

// Every new camera frame is read (requestVideoFrameCallback where there is one); a frame that arrives while the last is
// still being read is skipped. Reading pauses while a sheet is open over the camera.
function scanFrames(session, video, read) {
  const run = session.run;
  const live = () => !session.closed && run === session.run;
  const next = () => {
    if (!live()) return;
    if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(() => { tick(); });
    else session.timer = setTimeout(tick, 100);
  };
  const tick = async () => {
    if (!live()) return;
    if (session.hit || dialog.open || $('#handoff')?.open) { session.timer = setTimeout(next, 200); return; }
    let results;
    try {
      results = await read(video);
    } catch (error) {
      if (!live()) return;
      reportError('native', error, { where: 'camera' });
      return scanFallBack('The camera stopped. Type the guest’s last name or number.');
    }
    if (!live()) return;
    const raw = results.find(match => parseScan(match.rawValue))?.rawValue;
    const now = Date.now();
    if (raw && raw === session.lastRaw && now < session.quietUntil) {
      // The same code still in front of the camera after its sheet closed: wait until it has been out of view a moment.
      session.quietUntil = now + 2000;
    } else if (raw) {
      await scanHit(session, raw);
    } else {
      if (results.length) session.strangers += 1;
      if (now > scanNoteUntil) {
        const waited = now - session.startedAt;
        if (session.strangers >= 3) setScanNote('That QR isn’t a Rounds code. Ask the guest to open My orders in Rounds.', 'warning');
        else if (waited > 8000) setScanNote('Still nothing? Ask them to turn their brightness up, or tap Number.');
        else if (waited > 4000) setScanNote('Tilt their phone a little: glare hides the code.');
      }
    }
    next();
  };
  next();
}

// A read: the reticle flashes green and the phone clinks (cue('scan') in applyScan). Without Keep scanning the camera
// closes; with it, the result opens over the camera and scanning picks up when that sheet closes.
async function scanHit(session, raw) {
  session.hit = true;
  session.lastRaw = raw;
  session.strangers = 0;
  $('.scanner-reticle')?.classList.add('hit');
  if (!keepScanning()) closeScanner();
  try {
    await applyScan(raw);
  } finally {
    const resume = () => {
      if (session.closed) return;
      session.hit = false;
      session.startedAt = Date.now();
      session.quietUntil = Date.now() + 2000;
      $('.scanner-reticle')?.classList.remove('hit');
    };
    const over = dialog.open ? dialog : $('#handoff')?.open ? $('#handoff') : null;
    if (session.closed) { /* closed: nothing to resume */ } else if (over) over.addEventListener('close', resume, { once: true });
    else setTimeout(resume, 900);
  }
}

// Demo mode: the camera reads a real QR if one is held up; otherwise, after a moment, it "finds" a guest.
function demoAutoPick(session) {
  session.demoTimer = setTimeout(async () => {
    if (session.closed || session.hit || session.keypad) return;
    closeScanner();
    await demoPickGuest();
  }, matchMedia('(prefers-reduced-motion: reduce)').matches ? 400 : 1800);
}

// 123 Number: a big keypad with the order colours. Order numbers keep growing, so the last digits the guest reads out
// match the end of the number. Waiting rounds and my own open rounds are shown; tap the right one.
function keypadMatches() {
  if (!keypad.digits && !keypad.color) return [];
  const me = state.session?.actor.id;
  return state.orders.filter(order => !order.closedAt && !['served', 'cancelled'].includes(order.fulfillment)
    && ((!order.ownerId && order.payment.state === 'authorization_confirmed' && order.fulfillment === 'waiting') || order.ownerId === me)
    && (!keypad.digits || String(order.number).endsWith(keypad.digits)) && (!keypad.color || clean(order.color) === keypad.color))
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 6);
}

function keypadView() {
  const colors = ['blue', 'green', 'lilac', 'coral', 'white'];
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'];
  const matches = keypadMatches();
  const label = key => key === 'clear' ? 'Clear' : key === 'back' ? '⌫' : key;
  const list = !keypad.digits && !keypad.color ? '<p class="keypad-hint">Type the last digits of the guest’s number, or tap their colour.</p>'
    : matches.length ? matches.map(order => option(`${identity(order)}<span class="keypad-name">${escape(order.customerName)}${order.ownerId ? ' · yours' : ''}</span>`, 'keypad-pick', order.id, { className: 'keypad-match', ariaLabel: `${order.color} ${order.number}, ${order.customerName}` })).join('')
    : '<p class="keypad-hint">No open round matches. Check the number, or try Last name.</p>';
  return `<div class="keypad-view">
    <div class="scanner-top">${option('<span aria-hidden="true">✕</span> Close', 'scanner-close', '', { className: 'scanner-btn', ariaLabel: 'Close scanner' })}<h2 id="scanner-title" class="scanner-title">Find by number</h2>${option('Camera', 'scan-camera', '', { className: 'scanner-btn', ariaLabel: 'Back to the camera' })}</div>
    <div class="keypad-colors" role="group" aria-label="Colour">${colors.map(color => option(`<span class="sr-only">${human(color)}</span>`, 'keypad-color', color, { className: `keypad-color c-${color}${keypad.color === color ? ' selected' : ''}`, pressed: keypad.color === color, ariaLabel: human(color) })).join('')}</div>
    <p class="keypad-display" aria-live="polite"><span class="sr-only">Typed: </span>${escape(keypad.digits) || '<span class="keypad-placeholder">Number</span>'}</p>
    <div id="keypad-matches" class="keypad-matches">${list}</div>
    <div class="keypad-keys" role="group" aria-label="Number keys">${keys.map(key => option(label(key), 'keypad-key', key, { className: `keypad-key${/\d/.test(key) ? '' : ' keypad-key-quiet'}`, ariaLabel: key === 'back' ? 'Delete' : key === 'clear' ? 'Clear' : key })).join('')}</div>
  </div>`;
}

function showKeypad() {
  const session = scanSession;
  if (!session) return;
  session.keypad = true;
  stopCamera(session);
  scanner.innerHTML = keypadView();
  $('[data-action="keypad-key"][data-value="1"]')?.focus();
}

function redrawKeypad(focusAction, focusValue) {
  if (!scanSession?.keypad) return;
  scanner.innerHTML = keypadView();
  $(`[data-action="${focusAction}"][data-value="${focusValue}"]`)?.focus();
}

function keypadKey(key) {
  if (key === 'back') keypad.digits = keypad.digits.slice(0, -1);
  else if (key === 'clear') { keypad.digits = ''; keypad.color = ''; }
  else if (/^\d$/.test(key) && keypad.digits.length < 6) keypad.digits += key;
  redrawKeypad('keypad-key', key);
}

async function backToCamera() {
  const session = scanSession;
  if (!session) return;
  session.keypad = false;
  session.hit = false;
  session.strangers = 0;
  scanner.innerHTML = scannerView();
  await startCamera(session);
}

// A round picked on the keypad goes the same way as a scan without the QR's token: the claim sheet for a waiting round
// (a scan-only bar still asks for the QR there), my own round to its hand-off or its ticket.
function keypadPick(id) {
  const order = findOrder(id);
  if (!order) return;
  closeScanner();
  state.scanToken = '';
  state.scanOrder = '';
  if (!order.ownerId) { render(); return orderDialog(order, 'claim'); }
  openMyRound(order);
}

// My own round, found by a scan or the keypad: hand it off if it's all made, else show its ticket in Making.
function openMyRound(order, token = null) {
  if (order.payment.state !== 'capture_confirmed' || order.fulfillment === 'held') {
    cue('scan-miss');
    flashScreen('wrong', '', 'Payment is still being checked. Don’t hand it off yet.');
    toast('Payment is still being checked for this round. Don’t make or hand it off yet.', 'error');
    return;
  }
  if (order.fulfillment === 'ready') return token ? scanHandoff(order, token) : orderDialog(order, 'serve');
  closeScanner();
  state.barView = 'making';
  state.makeBy = 'round';
  state.flashTicket = order.id;
  render();
  $(`#ticket-${CSS.escape(order.id)}`)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  setTimeout(() => { if (state.flashTicket === order.id) { state.flashTicket = ''; $(`#ticket-${CSS.escape(order.id)}`)?.classList.remove('ticket-flash'); } }, 2600);
}

// The scan is the hand-off (user, 2026-12-12). A ready round read from the guest's own QR fills the screen with the
// round's colour, the name and the drinks, and is marked handed off after a short count unless the bartender taps
// "Wrong guest". Nothing is sent until the count ends or Done is tapped, so closing it any other way leaves the round
// ready. A round found by typing, or the Hand off button, still asks first: no QR was read. Undo stays in History.
const handoffMs = 2200;
let handoff = null;
function handoffSheet() {
  let sheet = $('#handoff');
  if (sheet) return sheet;
  sheet = document.createElement('dialog');
  sheet.id = 'handoff';
  document.body.append(sheet);
  sheet.addEventListener('close', () => { clearTimeout(handoff?.timer); clearTimeout(handoff?.away); handoff = null; sheet.innerHTML = ''; });
  return sheet;
}
function scanHandoff(order, token) {
  const sheet = handoffSheet();
  const drinks = order.items.reduce((sum, line) => sum + line.quantity, 0);
  const [lead, second] = order.lastName ? [order.lastName, order.firstName] : [order.firstName || order.customerName, ''];
  // One line per drink and option, counted: the tray is checked at a glance.
  const tally = new Map();
  for (const line of order.items) { const name = `${line.name}${line.modifier ? `, ${line.modifier}` : ''}`; tally.set(name, (tally.get(name) ?? 0) + line.quantity); }
  const items = [...tally].map(([name, number]) => `<li>${number} × ${escape(name)}</li>`).join('');
  sheet.className = `handoff-screen c-${colorClass(order)}`;
  sheet.setAttribute('aria-label', `Hand off ${tag(order)}`);
  sheet.innerHTML = `<div class="ho-body"><p class="ho-kicker">Hand over</p><p class="ho-count">${count(drinks, 'drink')}</p><p class="ho-name">${escape(lead)}</p>${second ? `<p class="ho-first">${escape(second)}</p>` : ''}<p class="ho-tag">${escape(tag(order))}</p><ul class="ho-items">${items}</ul></div>
    <div class="ho-actions"><p class="ho-note" role="status">Marks itself handed off in a moment.</p><div class="ho-timer" aria-hidden="true"><span style="animation-duration:${handoffMs}ms"></span></div>
    ${option('Done', 'handoff-now', order.id, { className: 'ho-done' })}${option('Wrong guest', 'handoff-wrong', '', { className: 'ho-wrong' })}</div>`;
  if (!sheet.open) sheet.showModal();
  clearTimeout(handoff?.timer);
  handoff = { id: order.id, version: order.version, token, sending: false, timer: setTimeout(() => finishHandoff(order.id), handoffMs), away: 0 };
  sheet.querySelector('.ho-done')?.focus();
}
function cancelHandoff() {
  const sheet = $('#handoff');
  if (!sheet?.open || handoff?.sending) return;
  sheet.close();
  toast('Not handed off. The round is still ready.', 'warning');
}
async function finishHandoff(id) {
  const sheet = $('#handoff');
  if (!handoff || handoff.id !== id || handoff.sending || !sheet?.open) return;
  clearTimeout(handoff.timer);
  handoff.sending = true;
  const order = findOrder(id);
  if (!order || order.version !== handoff.version || order.fulfillment !== 'ready' || order.payment.state !== 'capture_confirmed') { sheet.close(); toast('That round changed. Nothing was handed off; check it in Making.', 'warning'); return; }
  // Reading the guest's QR and letting the count run is the bartender's word that this is the guest.
  await mutateOrder(order, 'serve', { version: handoff.version, claimToken: handoff.token, eligible: !doorCheck() }, 'Handed off. Wrong guest? Undo it in History.');
  if (!sheet.open) return;
  if (findOrder(id)?.fulfillment !== 'served') { sheet.close(); return; }
  // A good ending: the colour, a tick and the name, then it slides away.
  const name = order.lastName || order.firstName || order.customerName;
  sheet.classList.add('is-done');
  sheet.innerHTML = `<div class="ho-body">${icon('check')}<p class="ho-count">Handed off</p><p class="ho-name">${escape(name)}</p></div>`;
  if (handoff) handoff.away = setTimeout(() => { if (sheet.open) sheet.close(); }, 1000);
}

// A whole-screen signal for eyes that are on the guest, not the phone: a pulse round the edge in a new round's colour,
// or red for a scan that is not this bartender's to hand over. It takes no taps and blocks nothing.
function flashScreen(kind, color = '', why = '') {
  const host = scanner.open ? scanner : document.body;
  host.querySelectorAll(':scope > .screen-flash').forEach(old => old.remove());
  const flash = document.createElement('div');
  flash.className = `screen-flash is-${kind}${color ? ` c-${color}` : ''}`;
  flash.setAttribute('aria-hidden', 'true');
  // The reason is drawn by the stylesheet from this attribute; the message itself stays in the toast for screen readers.
  if (kind === 'wrong') { flash.innerHTML = '<span>✕</span>'; flash.dataset.why = why; }
  host.append(flash);
  setTimeout(() => flash.remove(), kind === 'wrong' ? 1800 : 1300);
}

async function demoPickGuest() {
  cue('scan');
  try {
    const guest = await read(sessionKey('customer'));
    if (guest?.token) {
      const showing = (await request('/orders', { token: guest.token })).filter(order => order.claimToken).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (showing) return applyScan(`rounds:claim:${showing.id}:${showing.claimToken}`);
    }
  } catch { /* no guest on this browser */ }
  const waiting = [...waitingOrders().map(order => ({ order })), ...state.tabs.filter(tab => tab.state === 'open').map(tab => ({ tab }))];
  const chosen = waiting[Math.floor(Math.random() * waiting.length)];
  if (chosen?.tab) { toast(`Demo scan: ${chosen.tab.customerName}’s tab.`); return openScannedTab(chosen.tab); }
  if (chosen?.order) {
    toast(`Demo scan: ${chosen.order.customerName}.`);
    state.scanToken = '';
    state.scanOrder = chosen.order.id;
    render();
    return orderDialog(chosen.order, 'claim');
  }
  try {
    const patron = await request('/demo/patron', { method: 'POST', body: {} });
    toast(`Demo scan: ${patron.firstName} ${patron.lastName} just ordered.`);
    await applyScan(`rounds:claim:${patron.id}:${patron.claimToken}`);
  } catch (error) { toast(error.message, 'warning'); }
}

function findOrder(id) { return state.orders.find(order => order.id === id) ?? state.olderOrders.find(order => order.id === id); }

function renewSession() {
  if (!navigator.onLine || state.busy) return;
  const unresolved = state.role === 'customer' && state.basket.pending
    ? '<p class="inline-warning">Your last authorization never confirmed. If it went through, it is only a hold: nothing is charged unless a bartender claims it, and an unclaimed hold is released automatically. Ask staff if you are unsure.</p>' : '';
  openDialog('Start a new demo session', `<form class="stack"><p>The new session will have its own saved workspace and order history.</p>${unresolved}<button class="btn btn-primary">Start new session</button></form>`, async () => {
    dialog.close();
    try {
      await write(sessionKey(), null);
      if (state.role === 'customer') {
        for (const url of state.qrUrls.values()) URL.revokeObjectURL(url);
        state.qrUrls.clear();
        state.currentOrder = '';
        state.customerView = 'menu';
      }
      await loadWorkspace();
    } catch (error) { toast(error.message, 'warning'); }
  });
}

// ---- Bar tabs ----------------------------------------------------------------------------------------------------------
// For face-to-face nights: the guest opens a tab once on a hold, then orders out loud. The bartender rings drinks onto it
// and closes it at the bar; an open tab closes by itself after last call. docs/superpowers/specs/2026-12-10-bar-tabs-design.md
const tabsOn = () => Boolean(state.config?.tabsEnabled);
const tabCapBps = () => state.config?.tabTipBps ?? 2500;
const tabTips = [0, 1500, 1800, 2000, 2500];
const liveTab = () => state.tabs.find(tab => ['opening', 'open'].includes(tab.state));
const findTab = id => state.tabs.find(tab => tab.id === id);
// The guest's tab screen shows the open tab, or the last one for a few hours after it closed.
const guestTab = () => liveTab() ?? state.tabs.find(tab => tab.closedAt && Date.now() - tab.closedAt < 6 * 3600_000);

function saveTab(tab) {
  if (tab?.id) state.tabs = [tab, ...state.tabs.filter(previous => previous.id !== tab.id)];
  return tab;
}

function tabCall(path, body, success) {
  return perform(async () => saveTab(await request(`/tabs${path}`, { method: 'POST', body })), success);
}

// Drinks on the tab that count (poured). A guest's own request waits apart until a bartender pours it.
const tabLines = tab => tab.lines.filter(line => !line.removed && !line.waiting);
const tabRequests = tab => tab.lines.filter(line => line.waiting);
// Preferences the app follows (the server enforces each one).
const doorCheck = () => state.config?.idCheck === 'door';
const selfOrder = () => state.config?.tabSelfOrder !== false;
const spotLabel = spot => { const [kind, number] = String(spot).split('-'); return `${kind === 'bar' ? 'Bar' : 'Table'} ${number}`; };
const tabUsed = tab => tab.hold.amount - tab.headroom;

// Match the server's whole-tab reservation, including waiting requests. Tax is frozen when the tab opens.
function tabFits(tab, price, limit = tab.hold.amount) {
  const subtotal = tab.lines.reduce((sum, line) => sum + (line.removed ? 0 : line.unitPrice), price);
  const at = bps => Math.floor((subtotal * bps + 5000) / 10000);
  return subtotal + at(tab.money.taxBps) + at(tab.autoTipBps) + tab.money.customerFee <= limit;
}

function tabMeter(tab) {
  const used = Math.min(100, Math.round((tabUsed(tab) / Math.max(1, tab.hold.amount)) * 100));
  return `<div class="tab-meter${used >= 85 ? ' is-near' : ''}" role="img" aria-label="${escape(`${money(tabUsed(tab))} of a ${money(tab.hold.amount)} limit used`)}"><span style="width:${used}%"></span></div>
    <p class="fine-print">${money(tab.headroom)} left on a ${money(tab.hold.amount)} limit, counting a ${tabCapBps() / 100}% tip.</p>`;
}

// Room for more drinks, without naming amounts: asked for when a drink was refused, offered when the next one would not fit.
const maxTabHold = 50000;
function roomNotice(tab) {
  const checking = tab.raise?.state === 'pending' || tab.raise?.state === 'unknown';
  const declined = tab.raise?.state === 'failed' && tab.roomRequested;
  const cheapest = Math.min(...state.menu.filter(item => item.available).map(item => item.price), 1000);
  const nearlyFull = tab.headroom < Math.ceil(cheapest * (1 + tabCapBps() / 10000) * 1.1);
  if (checking) return '<p class="inline-warning">Checking the bigger hold with your card…</p>';
  if (!tab.roomRequested && (!nearlyFull || tab.autoRoom)) return '';
  if (tab.hold.amount >= maxTabHold) return '<p class="inline-warning">Your tab is as big as a tab can get. Close it with your bartender, then open a new one to keep going.</p>';
  const lead = declined ? 'Your card didn’t approve a bigger hold. Try another card to keep ordering.'
    : tab.roomRequested ? 'Your bartender needs more room on your tab to add your next drink.' : 'Your tab is almost full. Add room so your next drink can go on.';
  return `<div class="room-ask stack"><p class="inline-warning">${lead}</p>${option('Approve more room', 'tab-raise', tab.id, { className: 'btn btn-primary wide', disabled: prohibited() })}</div>`;
}

function savedCardNote(tab) {
  const card = tab.savedCard;
  if (!card || card.state === 'removed') return '';
  if (card.state === 'saving') return '<p class="fine-print">Saving your card for this tab…</p>';
  if (card.state === 'refused') return '<p class="fine-print">Your card couldn’t be saved, so you’ll approve more room yourself if the tab fills up.</p>';
  if (card.state === 'removing') return '<p class="fine-print">Removing your saved card…</p>';
  return `<div class="saved-card stack"><p class="fine-print">${escape(card.brand ? human(card.brand) : 'Card')} ending ${escape(card.last4 ?? '••••')} is saved for this tab.${tab.autoRoom ? ' It adds room by itself.' : ' Approve more room yourself if the tab fills up.'} It’s removed when the tab closes.</p>${option('Remove saved card', 'tab-card-forget', tab.id, { className: 'btn btn-small btn-quiet', disabled: prohibited() })}</div>`;
}

// The guest's own drink requests, waiting for a bartender to pour them. Not charged until then; the guest can take one back.
function tabRequestRows(tab) {
  const requests = tabRequests(tab);
  if (!requests.length) return '';
  return `<section class="tab-requests"><h3>Waiting for the bartender</h3>${requests.map(line => `<div class="prep-row"><div><strong>${escape(line.name)}</strong><p>${money(line.unitPrice)}${line.modifier ? `, ${escape(line.modifier)}` : ''}</p></div>${option('Cancel', 'tab-withdraw', `${tab.id}/${line.id}`, { className: 'btn btn-small btn-quiet', disabled: prohibited(), ariaLabel: `Cancel ${line.name}` })}</div>`).join('')}<p class="fine-print">Charged only once it’s poured.</p></section>`;
}

// Self-service tabs: the guest's menu on their tab. A drink that won't fit in the hold offers more room instead.
function guestOrderRows(tab) {
  const search = clean(state.tabOrderSearch);
  const words = search.split(/\s+/u).filter(Boolean);
  const items = state.menu.filter(item => item.available && item.price > 0 && words.every(word => clean(`${item.name} ${item.category}`).includes(word)))
    .sort((a, b) => Number(Boolean(b.popular)) - Number(Boolean(a.popular)) || (a.popular?.rank ?? 0) - (b.popular?.rank ?? 0)).slice(0, 8);
  if (!items.length) return empty('No matching drinks', 'Try another name.');
  const full = tabRequests(tab).length >= (state.config?.maxOpenRounds ?? 3);
  return items.map(item => `<div class="prep-row"><div><strong>${escape(item.name)}</strong><p>${money(item.price)}</p></div>${!tabFits(tab, item.price, maxTabHold) ? chip('Tab limit', 'warning') : tabFits(tab, item.price) || tab.autoRoom
    ? option('Order', 'tab-order', `${tab.id}/${item.id}`, { className: 'btn btn-small', disabled: prohibited() || full || state.config.paused, ariaLabel: `Order ${item.name} on your tab` })
    : option('Add room', 'tab-raise', tab.id, { className: 'btn btn-small btn-quiet', disabled: prohibited(), ariaLabel: `Add room to order ${item.name}` })}</div>`).join('');
}

function tabReceipt(tab) {
  const lines = tabLines(tab);
  return `${lines.length ? lines.map(line => `<div class="receipt-line"><div><strong>${escape(line.name)}</strong>${line.modifier ? `<p>${escape(line.modifier)}</p>` : ''}</div><span>${money(line.unitPrice)}</span></div>`).join('')
    : `<p class="muted">No drinks yet. ${selfOrder() && tab.state === 'open' ? 'Order below or tell the bartender.' : 'Tell the bartender what you want.'}</p>`}${lines.length ? priceLines(tab.money, tab.state === 'open') : ''}`;
}

function releaseMessage(tab) {
  if (tab.releaseState === 'succeeded') return 'Tab closed. Hold released.';
  if (tab.releaseState === 'failed') return 'Tab closed. The provider could not release the hold. Ask a manager for help.';
  return 'Tab closed. Still checking the hold release with the provider.';
}

function customerTab() {
  const tab = guestTab();
  if (!tab || tab.state === 'declined') {
    return `<section class="panel tab-start">${panelHeading('Start a tab')}<div class="panel-body stack">
      ${tab?.state === 'declined' ? '<p class="inline-warning">Your card didn’t take the hold, so nothing was charged. Try another card.</p>' : ''}
      ${spotHere() ? `<p class="inline-success">You’re at <strong>${escape(spotLabel(spotHere()))}</strong>. Open a tab here; nobody needs to set it up for you.</p>` : ''}
      <p class="tab-lead">${selfOrder() ? 'Open a tab once, then order from your phone or tell the bartender. Drinks go on when they’re poured, and you watch the total here.' : 'Rather order face to face? Open a tab once, then just tell the bartender what you want. They ring it in and you watch the total here.'}</p>
      <ul class="tab-points"><li>A hold is placed on your card. You pay only for what you drink.</li><li>When you’re done, pick a tip here and close out with your bartender.</li><li>Still open after last call? It closes by itself with a ${tabCapBps() / 100}% tip.</li></ul>
      ${option('Open a tab', 'open-tab', '', { className: 'btn btn-primary wide', disabled: prohibited() || !tabsOn() || Boolean(state.config?.paused) })}
      ${tabsOn() ? '' : '<p class="fine-print">This bar isn’t running tabs right now.</p>'}
      <p class="fine-print">${squareOn() ? payNote() : 'Simulated hold. No money moves.'}</p></div></section>`;
  }
  const spoken = `${tab.lastName ? `${tab.lastName}, ` : ''}${tag(tab)}`;
  if (tab.state === 'opening') {
    return `<section class="panel tab-start">${panelHeading('Opening your tab')}<div class="panel-body stack"><p class="tab-lead">${tab.hold.state === 'unknown' ? 'Your card hasn’t answered yet. Rounds keeps checking; nothing is charged while it does. Ask staff if this stays here.' : 'Checking your card…'}</p></div></section>`;
  }
  if (tab.state !== 'open') {
    const paid = tab.order && /capture_confirmed|refund/.test(tab.order.paymentState);
    const failed = ['capture_failed', 'authorization_expired'].includes(tab.order?.paymentState);
    const heading = tab.state === 'released' ? releaseMessage(tab) : paid ? `Tab closed. Paid ${money(tab.order.total)}.`
      : failed ? 'Tab closed. Payment failed. Ask a manager for help.' : 'Tab closed. Payment still being confirmed.';
    const how = tab.closeReason === 'auto' ? `It closed by itself after last call, with ${tab.tipBps === tabCapBps() ? `a ${tabCapBps() / 100}%` : `your ${tab.tipBps / 100}%`} tip.` : 'Your bartender closed it.';
    return `<div class="tracking-layout"><section class="panel tab-start">${panelHeading(heading)}<div class="panel-body stack"><p class="tab-lead">${tab.state === 'released' ? 'There were no drinks to charge.' : how}</p>${option('Open a new tab', 'open-tab', '', { className: 'btn', disabled: prohibited() || !tabsOn() })}</div></section>
      ${tab.state === 'closed' ? `<aside class="panel receipt">${panelHeading('Tab details')}<div class="panel-body stack">${tabReceipt({ ...tab, money: { ...tab.money, total: tab.order?.total ?? tab.money.total } })}</div></aside>` : ''}</div>`;
  }
  const qr = state.online && !state.sessionExpired || state.qrUrls.has(`tab:${tab.id}`)
    ? `<button type="button" class="qr-box" id="tab-qr" data-action="tab-qr-full" data-value="${escape(tab.id)}" data-tab="${escape(tab.id)}" title="Tap to make the QR bigger">${state.qrUrls.has(`tab:${tab.id}`) ? `<img width="320" height="320" src="${escape(state.qrUrls.get(`tab:${tab.id}`))}" alt="Tab QR for the bartender">` : '<span>Loading tab QR…</span>'}</button>` : '';
  const notify = 'Notification' in window && 'serviceWorker' in navigator && Notification.permission !== 'granted' && state.pushKey
    ? option('Remind me at last call', 'tab-notify', '', { className: 'btn btn-small btn-quiet' }) : '';
  const tips = tabTips.map(bps => option(bps ? `${bps / 100}%` : 'No tip', 'tab-tip', `${tab.id}/${bps}/${tab.version}`, { className: `category${tab.tipBps === bps ? ' selected' : ''}`, disabled: prohibited(), pressed: tab.tipBps === bps })).join('');
  const leaving = tab.leftAskedAt != null && !tab.tipChosen ? `<p class="inline-warning">${state.config?.walkoutClose === false ? 'Your bartender is closing your tab. Pick a tip below to close it.' : `Your bartender is closing your tab. Pick a tip below by ${escape(clock(tab.walkoutCloseAt))}, or it closes with a ${tabCapBps() / 100}% tip.`}</p>` : '';
  const closing = tab.closingNotice ? `<p class="inline-warning">Last call. Close your tab with your bartender. Open tabs close by themselves at ${escape(clock(tab.autoCloseAt))} with ${tab.tipChosen ? `your ${tab.tipBps / 100}%` : `a ${tabCapBps() / 100}%`} tip.</p>` : '';
  return `<div class="tracking-layout">
    <section class="pickup-hero is-ticket c-${colorClass(tab)}${qr ? ' has-qr' : ''}" aria-labelledby="tab-title"><h2 id="tab-title" class="sr-only">Your tab</h2><div class="ticket-main">${ticketHead()}<p class="pickup-label">Your tab is open</p>${qr}${qr ? '<p class="qr-hint">Tap the code to make it bigger</p>' : ''}<div class="ticket-id" role="img" aria-label="${escape(`${tab.color} ${tab.number}${tab.lastName ? `, ${tab.lastName}` : ''}`)}"><p class="pickup-name">${escape(tag(tab))}</p>${tab.lastName ? `<p class="pickup-guest">${escape(tab.lastName)}</p>` : ''}</div></div><div class="ticket-stub"><p class="pickup-fallback">${tab.spot ? `<span class="spot-chip">${escape(spotLabel(tab.spot))}</span>. ` : ''}${selfOrder() ? 'Order on your phone below, or out loud.' : 'Order out loud.'} The bartender finds your tab by this QR, or say <strong>${escape(spoken)}</strong>.</p>${closing}</div></section>
    <aside class="panel receipt">${panelHeading('Your tab', chip(count(tab.drinks, 'drink')))}<div class="panel-body stack">${tabRequestRows(tab)}${tabReceipt(tab)}${roomNotice(tab)}${savedCardNote(tab)}
      ${selfOrder() ? `<section class="tab-order stack"><h3>Order a drink</h3><div class="search-field">${icon('search')}<input id="tab-order-search" type="search" value="${escape(state.tabOrderSearch)}" aria-label="Find a drink to order" placeholder="Find a drink" autocomplete="off"></div><div id="tab-order-rows">${guestOrderRows(tab)}</div></section>` : ''}
      ${notify ? `<div class="button-row">${notify}</div>` : ''}
      <section class="tab-close"><h3>Done for the night?</h3>${leaving}<p class="fine-print">Pick a tip, then close out with your bartender. Picking a tip doesn’t charge you; your bartender closes the tab.${tabRequests(tab).length ? ' Drinks still waiting are dropped when it closes.' : ''}</p><div class="tip-grid">${tips}</div>
      ${tab.tipChosen && !tab.money.subtotal ? '<p class="inline-success">Ready to close. No drinks to charge.</p>'
        : tab.tipChosen ? `<p class="inline-success">Ready to close with a ${tab.tipBps / 100}% tip: ${money(tab.money.total)}. Let your bartender know.</p>` : ''}</section>
      <p class="fine-print">${squareOn() ? `Held on your card${liveOn() ? '' : ' (Square sandbox)'}, charged when the tab closes.` : 'Simulated hold. No money moves.'}</p></div></aside></div>`;
}

const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const tabQrLoading = new Set();
async function loadTabQr() {
  const box = $('#tab-qr');
  const id = box?.dataset.tab;
  const key = `tab:${id}`;
  if (!id || state.qrUrls.has(key) || tabQrLoading.has(id) || !state.session?.token) return;
  tabQrLoading.add(id);
  try {
    const token = state.session.token;
    const image = await request(`/tabs/${encodeURIComponent(id)}/qr`, { format: 'blob', token });
    if (state.session?.token !== token) return;
    state.qrUrls.set(key, URL.createObjectURL(image));
    const target = $('#tab-qr');
    if (target?.dataset.tab === id) target.innerHTML = `<img width="320" height="320" src="${escape(state.qrUrls.get(key))}" alt="Tab QR for the bartender">`;
  } catch {
    const target = $('#tab-qr');
    if (target?.dataset.tab === id) target.textContent = 'QR unavailable. Tell the bartender your last name and number.';
  } finally { tabQrLoading.delete(id); }
}

function showTabQr(id) {
  const tab = findTab(id);
  const url = state.qrUrls.get(`tab:${id}`);
  if (!tab || !url) return;
  openDialog('Show this at the bar', `<div class="qr-full"><img src="${escape(url)}" alt="Enlarged tab QR for the bartender"><div class="qr-full-id c-${colorClass(tab)}"><p class="qr-full-code">${escape(tag(tab))}</p>${tab.lastName ? `<p class="qr-full-guest">${escape(tab.lastName)}</p>` : ''}</div></div>`);
  dialog.classList.add('qr-dialog');
  dialog.addEventListener('close', () => { dialog.classList.remove('qr-dialog'); syncWakeLock(); }, { once: true });
  syncWakeLock();
}

// Opening and raising both need the guest's approval: a fresh card or wallet token for a new hold.
function tabHoldDialog({ title, amount, raise }) {
  if (prohibited()) return;
  if (!raise && hosted() && state.account && !state.account.owner && state.account.adultConfirmed === false) return confirmAge(() => tabHoldDialog({ title, amount, raise }));
  const [first, ...rest] = (state.account?.name ?? '').split(/\s+/).filter(Boolean);
  const names = raise ? '' : `<div class="name-fields"><div class="field"><label for="tab-first">First name</label><input id="tab-first" name="firstName" autocomplete="given-name" maxlength="40" required value="${escape(state.basket.firstName || first || '')}"></div><div class="field"><label for="tab-last">Last name</label><input id="tab-last" name="lastName" autocomplete="family-name" maxlength="40" required value="${escape(state.basket.lastName || rest.join(' '))}"></div></div>`;
  const hold = raise ? Math.min(findTab(raise).hold.amount + Math.max(4000, state.config?.tabHold ?? 6000), maxTabHold) : amount;
  const label = (total, method) => (raise ? (method === 'apple_pay' ? 'Approve with Apple Pay' : 'Approve more room') : (method === 'apple_pay' ? 'Open tab with Apple Pay' : 'Open tab'));
  const save = raise || state.config?.tabSavedCards === false ? '' : `<label class="check-field" id="save-card-field"><input type="checkbox" name="saveCard" id="save-card"><span>Save this card for this tab, so it can add room by itself when you order more. It’s removed when the tab closes.</span></label>`;
  openDialog(title, `<form id="checkout-form" class="stack" novalidate>${names}${payPicker()}${save}<p class="fine-print">${raise ? 'A bigger hold is placed on your card and replaces the current one. It isn’t a charge: you still pay only for what you drink.' : `A hold is placed on your card. It isn’t a charge: you pay only for what you drink, plus a ${money(state.config?.customerFee ?? 99)} Rounds fee when the tab closes.`}</p><p class="form-error" id="pay-error" role="alert" hidden></p><button class="btn btn-primary wide" id="pay-submit">${label(hold)}</button><div id="google-pay-button" hidden></div></form>`, async form => {
    if (!checkoutNamesReady()) return;
    const saving = savingCard();
    const payment = await paymentToken(hold, undefined, saving ? { intent: 'CHARGE_AND_STORE', givenName: String(form.get('firstName') ?? '').trim(), familyName: String(form.get('lastName') ?? '').trim() } : null);
    if (payment && dialog.open) send(form, payment);
  });
  // Only a card can be saved; Apple Pay and Google Pay can't, so the choice is hidden for them.
  const saveable = () => ['card', 'simulated'].includes($('#checkout-form input[name="method"]:checked')?.value);
  const savingCard = () => !raise && saveable() && Boolean($('#save-card')?.checked);
  const syncSave = () => { const field = $('#save-card-field'); if (field) field.hidden = !saveable(); };
  $('#checkout-form')?.addEventListener('change', syncSave);
  syncSave();
  const send = (form, payment) => {
    const saveCard = savingCard();
    dialog.close();
    if (raise) return tabCall(`/${encodeURIComponent(raise)}/raise`, { amount: hold, idempotencyKey: crypto.randomUUID(), payment },
      tab => tab.raise?.state === 'succeeded' ? 'Done. Your bartender can keep pouring.' : tab.raise?.state === 'failed' ? { text: 'Your card didn’t approve a bigger hold.', type: 'warning' } : { text: 'Still checking the bigger hold with your card.', type: 'warning' });
    return perform(async () => {
      const tab = saveTab(await request('/tabs', { method: 'POST', body: { expectedHold: hold, firstName: String(form.get('firstName') ?? '').trim(), lastName: String(form.get('lastName') ?? '').trim(), idempotencyKey: crypto.randomUUID(), payment,
        ...(saveCard && ['card', 'simulated'].includes(payment.method) ? { saveCard: true } : {}), ...(spotHere() ? { spot: spotHere() } : {}) } }));
      state.customerView = 'tab';
      enableAppPush({ ask: true });
      return tab;
    }, tab => tab.state === 'open' ? 'Your tab is open. Order at the bar.' : tab.state === 'declined' ? { text: 'Your card didn’t take the hold. Nothing was charged.', type: 'warning' } : { text: 'Still checking your card. Nothing is charged while it does.', type: 'warning' });
  };
  setupPayPicker(hold, payment => send(new FormData($('#checkout-form')), payment), { amount: () => hold, label, blocked: prohibited });
}

// Web Push: the last-call notice for a guest, monitoring alerts for a manager. Optional: the app shows both either way.
async function enableTabAlerts(_value, { done = 'We’ll ping you at last call.', off = 'Notifications are off for this site. You’ll still see last call here.' } = {}) {
  try {
    if (await Notification.requestPermission() !== 'granted') return toast(off, 'warning');
    const registration = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(state.pushKey.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
    const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await request('/push/subscribe', { method: 'POST', body: subscription.toJSON() });
    toast(done);
    render();
  } catch {
    toast(/iPhone|iPad/.test(navigator.userAgent) ? 'On iPhone, add Rounds to your Home Screen to get notifications.' : 'This browser couldn’t turn on notifications.', 'warning');
  }
}

// Bartender: open tabs, then one tab at a time: ring drinks on, take mistakes off, close it.
function tabRows() {
  const search = clean(state.tabLookup);
  const words = search.split(/\s+/u).filter(Boolean);
  const open = state.tabs.filter(tab => ['opening', 'open'].includes(tab.state) && words.every(word => lookupMatch(tab, word)));
  if (!open.length) return empty(search ? 'No matching tabs' : 'No open tabs', search ? 'Check the last name or number with the guest.' : 'Guests open tabs from their phone; they show up here.');
  return open.map(tab => option(`${identitySpan(tab)}<span class="claim-guest">${guestSpan(tab, `${tab.spot ? `${spotLabel(tab.spot)} · ` : ''}${count(tab.drinks, 'drink')}${tab.drinks ? ` · ${money(tab.money.total)}` : ''}`)}<span class="chip-row">${tab.requests ? chip(count(tab.requests, 'request'), 'warning') : ''}${tab.state === 'opening' ? chip('Card checking', 'warning') : ''}${tab.tipChosen ? chip('Ready to close', 'success') : ''}${tab.closingNotice ? chip('Last call', 'warning') : ''}</span></span><span class="row-go">Open</span>`, 'tab-pick', tab.id, { className: 'claim-row tab-row', disabled: tab.state !== 'open' })).join('');
}

// Self-service tabs: every guest's drink requests, oldest first, with Poured and Can't make it.
function requestRow(tab, line) {
  const who = `${tab.firstName ?? tab.customerName}${tab.spot ? ` · ${spotLabel(tab.spot)}` : ''}`;
  return `<div class="request-row">${identity(tab)}<div class="claim-guest"><strong>${escape(line.name)}${line.modifier ? `, ${escape(line.modifier)}` : ''}</strong><p>${escape(who)} · ${escape(clock(line.addedAt))}</p></div><div class="request-actions">${option('Can’t make it', 'tab-decline', `${tab.id}/${line.id}`, { className: 'btn btn-quiet', disabled: prohibited(), ariaLabel: `Can’t make it: ${line.name} for ${who}` })}${option('Poured', 'tab-pour', `${tab.id}/${line.id}`, { className: 'btn btn-primary', disabled: prohibited(), ariaLabel: `Poured ${line.name} for ${who}` })}</div></div>`;
}

function requestQueue() {
  const rows = state.tabs.filter(tab => tab.state === 'open').flatMap(tab => tabRequests(tab).map(line => ({ tab, line })))
    .sort((a, b) => a.line.addedAt - b.line.addedAt);
  return rows.length ? `<section class="held-queue tab-requests"><h3>Drink requests</h3>${rows.map(({ tab, line }) => requestRow(tab, line)).join('')}</section>` : '';
}

function tabsBoard() {
  const tab = findTab(state.openTab);
  if (tab) return tabDetail(tab);
  return `${barWide() ? '' : requestQueue()}<div class="search-field">${icon('search')}<input id="tab-lookup" type="search" value="${escape(state.tabLookup)}" aria-label="Find a tab by last name or number" placeholder="Last name or number" autocomplete="off"></div><div id="tab-rows" class="waiting-orders">${tabRows()}</div>`;
}

function tabDrinkRows(tab) {
  const search = clean(state.tabDrinkSearch);
  const words = search.split(/\s+/u).filter(Boolean);
  const checked = state.tabChecked.has(tab.id) || doorCheck();
  const items = state.menu.filter(item => item.available && item.price > 0 && words.every(word => clean(`${item.name} ${item.category}`).includes(word)))
    .sort((a, b) => Number(Boolean(b.popular)) - Number(Boolean(a.popular)) || (a.popular?.rank ?? 0) - (b.popular?.rank ?? 0)).slice(0, 8);
  if (!items.length) return empty('No matching drinks', 'Try another name.');
  const tile = (item, note, className, ariaLabel, disabled) => option(`<strong>${escape(item.name)}</strong><span>${note}</span>`, 'tab-add', `${tab.id}/${item.id}`, { className: `pour-tile${className}`, disabled, ariaLabel });
  return `<div class="pour-grid">${items.map(item => tabFits(tab, item.price)
    ? tile(item, money(item.price), '', `Add ${item.name} to the tab`, prohibited() || !checked)
    // The guest's saved card adds room first; the drink goes on once the bigger hold is confirmed.
    : !tabFits(tab, item.price, maxTabHold) ? tile(item, 'Tab limit', '', `No room for ${item.name} on this tab`, true)
    : tab.autoRoom ? tile(item, money(item.price), '', `Add ${item.name} to the tab, adding room on the guest’s saved card`, prohibited() || !checked)
    : tab.roomRequested && tab.raise?.state !== 'failed' ? `<div class="pour-tile is-waiting"><strong>${escape(item.name)}</strong>${chip('Waiting for guest', 'warning')}</div>`
    // Doesn't fit: trying it anyway is how the guest gets asked. The server refuses the drink and pings their phone.
    : tile(item, 'Ask guest for room', ' is-ask', `Ask the guest for room for ${item.name}`, prohibited() || !checked)).join('')}</div>`;
}

function tabDetail(tab) {
  const checked = state.tabChecked.has(tab.id);
  const open = tab.state === 'open';
  const lines = tabLines(tab);
  const close = !open ? `<p class="inline-success">Tab ${tab.state === 'released' ? 'closed with nothing to charge' : `closed: ${money(tab.order?.total ?? 0)}, ${human(paymentLabels[tab.order?.paymentState] ?? tab.order?.paymentState ?? '')}`}.</p>`
    : tab.tipChosen && tab.money.subtotal > 0 ? option(`Close tab · ${money(tab.money.total)}`, 'tab-close', tab.id, { className: 'btn btn-primary wide', disabled: prohibited() })
      // Nothing on the tab: closing releases the hold, nothing to tip on.
      : !tab.money.subtotal ? option('Close tab', 'tab-close-default', tab.id, { className: 'btn btn-primary wide', disabled: prohibited() })
      // A guest who left is asked on their phone first; the 25% close unlocks 15 minutes later (the server checks the time).
      : tab.leftAskedAt == null ? `<p class="fine-print">Waiting for the guest to pick a tip on their phone.</p>${option('Guest left? Ask them to close', 'tab-ask', tab.id, { className: 'btn btn-small btn-quiet', disabled: prohibited() })}`
      : state.config?.walkoutClose === false ? '<p class="fine-print">We asked the guest to pick a tip. This bar doesn’t close tabs for guests who left: it closes by itself after last call.</p>'
      : Date.now() < tab.walkoutCloseAt ? `<p class="fine-print">We asked the guest to pick a tip. If they don’t by ${escape(clock(tab.walkoutCloseAt))}, you can close at ${tabCapBps() / 100}%.</p>`
      : `<p class="fine-print">The guest didn’t pick a tip.</p>${option(`Guest left: close at ${tabCapBps() / 100}%`, 'tab-close-default', tab.id, { className: 'btn btn-small btn-quiet', disabled: prohibited() })}`;
  return `<div class="tab-detail stack">${option('<span aria-hidden="true">‹</span> All tabs', 'tab-back', '', { className: 'btn btn-quiet back-button' })}
    <div class="dialog-order">${identity(tab)}${guestCard(tab, tab.spot ? `, ${spotLabel(tab.spot)}` : '')}</div>${open && tabRequests(tab).length ? `<section class="tab-requests"><h3>Requested from their phone</h3>${tabRequests(tab).map(line => requestRow(tab, line)).join('')}</section>` : ''}${tab.closingNotice && open ? '<p class="inline-warning">Last call sent. This tab closes by itself soon.</p>' : ''}
    ${open ? `${tabMeter(tab)}${tab.autoRoom ? '<p class="fine-print">The guest saved their card: the tab adds room by itself.</p>' : ''}${tab.roomRequested ? `<p class="inline-warning">${tab.raise?.state === 'failed' ? 'The guest’s card didn’t approve more room. Ask for another card, or close the tab.' : 'The next drink didn’t fit. The guest has been asked to approve more room on their phone.'}</p>` : ''}${doorCheck() ? '<p class="fine-print">IDs are checked at the door.</p>' : `<label class="check-field"><input type="checkbox" id="tab-id-check" data-tab="${escape(tab.id)}"${checked ? ' checked' : ''}><span>I checked this guest’s ID and can serve them.</span></label>`}
    <div class="search-field">${icon('search')}<input id="tab-drink-search" type="search" value="${escape(state.tabDrinkSearch)}" aria-label="Find a drink to add" placeholder="Add a drink" autocomplete="off"></div><div id="tab-drinks">${tabDrinkRows(tab)}</div>` : ''}
    <section><h3>On the tab</h3>${lines.length ? lines.map(line => `<div class="prep-row"><div><strong>${escape(line.name)}</strong><p>${money(line.unitPrice)}${line.modifier ? `, ${escape(line.modifier)}` : ''}</p></div>${!open ? '' : state.role === 'manager' || Date.now() - (line.pouredAt ?? line.addedAt) <= 10 * 60_000 ? option('Remove', 'tab-remove', `${tab.id}/${line.id}`, { className: 'btn btn-small btn-quiet', disabled: prohibited(), ariaLabel: `Remove ${line.name}` }) : '<span class="fine-print">A manager can remove it</span>'}</div>`).join('') : '<p class="muted">Nothing yet.</p>'}
    ${lines.length ? priceLines(tab.money, open) : ''}</section>${close}</div>`;
}

const tabAddKeys = new Map();
function addTabDrink(value) {
  const [tabId, itemId] = value.split('/');
  const tab = findTab(tabId);
  const item = state.menu.find(entry => entry.id === itemId);
  if (!tab || !item) return;
  // A tap whose answer was lost (timeout, offline, 5xx, throttled) is retried with the same key, so it cannot add a second
  // drink; the key is dropped once the server gives a definite answer.
  const send = async modifier => {
    const slot = `${tabId}/${itemId}/${modifier ?? ''}`;
    const idempotencyKey = tabAddKeys.get(slot) ?? crypto.randomUUID();
    tabAddKeys.set(slot, idempotencyKey);
    await perform(async () => {
      try {
        const tab = saveTab(await request(`/tabs/${encodeURIComponent(tabId)}/drinks`, { method: 'POST', body: { itemId, modifier, idempotencyKey, eligible: state.tabChecked.has(tabId) } }));
        tabAddKeys.delete(slot);
        return tab;
      } catch (error) {
        if (!(error.status === 0 || error.status >= 500 || [408, 429].includes(error.status))) tabAddKeys.delete(slot);
        throw error;
      }
    }, `${item.name} added.`);
  };
  if (!item.modifiers?.length) return send(null);
  openDialog(item.name, `<form class="stack"><div class="field"><label for="tab-modifier">Option</label><select id="tab-modifier" name="modifier">${item.requiredModifier ? '' : '<option value="">None</option>'}${item.modifiers.map(choice => `<option>${escape(choice)}</option>`).join('')}</select></div><button class="btn btn-primary">Add to tab</button></form>`, form => {
    dialog.close();
    return send(String(form.get('modifier') ?? '') || null);
  });
}

// The guest orders onto their own tab. A lost answer is retried with the same key, so it can't order twice.
const tabOrderKeys = new Map();
function orderOnTab(value) {
  const [tabId, itemId] = value.split('/');
  const item = state.menu.find(entry => entry.id === itemId);
  if (!findTab(tabId) || !item || prohibited()) return;
  const send = async modifier => {
    const slot = `${tabId}/${itemId}/${modifier ?? ''}`;
    const idempotencyKey = tabOrderKeys.get(slot) ?? crypto.randomUUID();
    tabOrderKeys.set(slot, idempotencyKey);
    await perform(async () => {
      try {
        const tab = saveTab(await request(`/tabs/${encodeURIComponent(tabId)}/order`, { method: 'POST', body: { itemId, modifier, idempotencyKey, ...(spotHere() ? { spot: spotHere() } : {}) } }));
        tabOrderKeys.delete(slot);
        return tab;
      } catch (error) {
        if (!(error.status === 0 || error.status >= 500 || [408, 429].includes(error.status))) tabOrderKeys.delete(slot);
        throw error;
      }
    }, `${item.name} ordered. It goes on your tab when it’s poured.`);
  };
  if (!item.modifiers?.length) return send(null);
  openDialog(item.name, `<form class="stack"><div class="field"><label for="tab-modifier">Option</label><select id="tab-modifier" name="modifier">${item.requiredModifier ? '' : '<option value="">None</option>'}${item.modifiers.map(choice => `<option>${escape(choice)}</option>`).join('')}</select></div><button class="btn btn-primary">Order</button></form>`, form => {
    dialog.close();
    return send(String(form.get('modifier') ?? '') || null);
  });
}

// The bartender pours a guest's request: the ID box first, unless IDs are checked at the door or this guest was already checked.
function pourRequest(value) {
  const [tabId, lineId] = value.split('/');
  const tab = findTab(tabId);
  const line = tab?.lines.find(entry => entry.id === lineId);
  if (!tab || !line || prohibited()) return;
  const pour = () => tabCall(`/${encodeURIComponent(tabId)}/pour`, { lineId, eligible: true }, `${line.name} is on ${tab.firstName ?? 'the guest'}’s tab.`);
  if (doorCheck() || state.tabChecked.has(tabId)) return pour();
  openDialog('Check ID & pour', `<form class="stack"><div class="dialog-order">${identity(tab)}${guestCard(tab, tab.spot ? `, ${spotLabel(tab.spot)}` : '')}</div><p><strong>${escape(line.name)}</strong>${line.modifier ? `, ${escape(line.modifier)}` : ''}</p><label class="check-field"><input type="checkbox" name="eligible" required><span>I checked this guest’s ID and can serve them.</span></label><button class="btn btn-primary">Poured</button></form>`, () => {
    dialog.close();
    state.tabChecked.add(tabId);
    return pour();
  });
}

function closeTabDialog(id, defaultTip) {
  const tab = findTab(id);
  if (!tab || prohibited()) return;
  const total = defaultTip ? tab.money.subtotal + tab.money.tax + Math.floor((tab.money.subtotal * tabCapBps() + 5000) / 10000) + tab.money.customerFee : tab.money.total;
  const charge = tab.money.subtotal ? `${squareOn() ? 'Captures' : 'Simulates capturing'} <strong>${money(total)}</strong> from the guest’s ${money(tab.hold.amount)} hold, ${defaultTip ? `with the ${tabCapBps() / 100}% auto-close tip because the guest left` : `with their ${tab.tipBps / 100}% tip`}.` : 'Nothing is on the tab, so the hold is released and nothing is charged.';
  openDialog('Close tab', `<form class="stack"><div class="dialog-order">${identity(tab)}${guestCard(tab)}</div><p>${charge}</p><button class="btn btn-primary">${tab.money.subtotal ? `Close & charge ${money(total)}` : 'Close tab'}</button></form>`, () => {
    dialog.close();
    return tabCall(`/${encodeURIComponent(id)}/close`, { version: tab.version, ...(defaultTip ? { defaultTip: true } : {}) },
      result => result.state === 'released' ? { text: releaseMessage(result), type: result.releaseState === 'succeeded' ? '' : 'warning' } : result.order?.paymentState === 'capture_confirmed' ? `Tab closed: ${money(result.order.total)} captured.` : { text: `Tab closed, but the capture is ${human(paymentLabels[result.order?.paymentState] ?? result.order?.paymentState ?? 'unknown')}. A manager can see it on the dashboard.`, type: 'warning' });
  });
}

const actionHandlers = {
  role: selectRole,
  staff: id => {
    if (state.busy || state.staff === id) return;
    state.staff = id;
    savePreference('staff', id);
    loadWorkspace();
  },
  'customer-view': view => { state.customerView = view; render(); },
  'start-with': view => { state.chooseStart = false; state.customerView = view === 'tab' ? 'tab' : 'menu'; render(); window.scrollTo(0, 0); },
  'leave-checkout': () => leaveCheckout(),
  'manager-view': view => {
    // The undo log is on the overview, under Tonight.
    if (view === 'undo-log') { document.querySelector('[aria-label="Undo log"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    state.managerView = view; render(); loadExtras();
  },
  'bar-view': view => { state.barView = view; render(); window.scrollTo({ top: 0 }); },
  'make-by': by => { state.makeBy = by; remember(`makeBy:${state.session?.actor.id}`, by); render(); },
  batch: key => openBatch(key),
  'batch-step': step => { if (batch) { batch.made = Math.min(batch.lines.length, Math.max(1, batch.made + Number(step))); redrawBatch(); } },
  'batch-add': () => { if (batch) { const added = batchNew(); batch.lines.push(...added.map(({ order, line }) => ({ orderId: order.id, lineId: line.id }))); batch.made += added.length; redrawBatch(); } },
  'undo-made': key => undoMade(key),
  'undo-now': key => undoNow(key),
  'made-one': key => makeOne(key),
  'shift-menu': () => { state.shiftMenu = !state.shiftMenu; render(); window.scrollTo({ top: 0 }); },
  'open-keypad': () => scanPickup('keypad'),
  'handoff-now': id => finishHandoff(id),
  'handoff-wrong': () => cancelHandoff(),
  'tonight-edit': () => { state.tonightDraft = tonightLayout(); render(); },
  'tonight-cancel': () => { state.tonightDraft = null; render(); },
  'tonight-reset': () => { state.tonightDraft = structuredClone(tonightDefaults); render(); },
  'tonight-save': () => saveTonight(),
  'tonight-toggle': id => { const draft = state.tonightDraft; if (!draft) return; draft.hidden = draft.hidden.includes(id) ? draft.hidden.filter(entry => entry !== id) : [...draft.hidden, id]; render(); },
  'tonight-move': value => {
    const draft = state.tonightDraft; if (!draft) return;
    const [id, step] = value.split('|'); const from = draft.order.indexOf(id); const to = from + Number(step);
    if (from < 0 || to < 0 || to >= draft.order.length) return;
    draft.order.splice(to, 0, draft.order.splice(from, 1)[0]); render();
    requestAnimationFrame(() => document.querySelector(`[data-action="tonight-move"][data-value="${CSS.escape(value)}"]:not(:disabled)`)?.focus());
  },
  'tonight-slow': minutes => { if (state.tonightDraft) { state.tonightDraft.slowMinutes = Number(minutes); render(); } },
  'tonight-density': value => { if (state.tonightDraft) { state.tonightDraft.density = value === 'compact' ? 'compact' : 'comfortable'; render(); } },
  'unmake-pick': id => {
    const order = findOrder(id);
    const lines = order?.items.filter(line => line.prepared) ?? [];
    if (!lines.length) return;
    openDialog(`Not made: ${say(order.color)} ${order.number}`, `<div class="stack"><p class="fine-print">Tap a drink that isn’t made yet. It goes back on your list.</p>${lines.map(line => option(`${line.quantity > 1 ? `${line.quantity} × ` : ''}${escape(line.name)}${line.modifier ? ` <small>${escape(line.modifier)}</small>` : ''}`, 'unmake-line', `${order.id}/${line.id}`, { className: 'btn wide', disabled: prohibited(), ariaLabel: `Mark ${line.name} not made` })).join('')}</div>`);
  },
  'unmake-line': value => {
    const [orderId, lineId] = value.split('/');
    const order = findOrder(orderId);
    const line = order?.items.find(item => item.id === lineId);
    if (!line) return;
    confirmUndo(`Not made: ${line.name}?`, `${escape(line.name)} for ${say(order.color)} ${order.number} goes back on your list as not made.`, 'Yes, mark it not made', () => unmake([{ orderId, lineId }]));
  },
  'dialog-keep': () => dialog.close(),
  'undo-range': range => { state.undoRange = range === 'week' ? 'week' : 'day'; render(); },
  unserve: id => undoHandoff(id),
  'history-scope': scope => { state.historyScope = scope === 'bar' ? 'bar' : 'mine'; render(); },
  'history-detail': id => historyDetail(id),
  'grant-save': userId => saveGrants(userId),
  'ticket-more': id => { state.ticketMore = state.ticketMore === id ? '' : id; render(); },
  'prepare-all': id => prepareAll(id),
  'choose-order': id => { state.currentOrder = id; render(); },
  category: category => { state.category = category; render(); },
  add: addItem,
  'sign-out': signOut,
  'toggle-sounds': () => {
    try { localStorage.setItem('rounds:sounds', soundsOn() ? 'off' : 'on'); } catch { /* Not saved; the switch shows the old value. */ }
    if (soundsOn()) cue('captured');
    render();
  },
  'open-account': () => { state.accountPage = !state.accountPage; render(); window.scrollTo({ top: 0 }); },
  'close-account': () => { state.accountPage = false; render(); },
  'sign-out-others': () => accountCall('/account/sign-out-others', {}, result => {
    // The server forgot every phone of this account, this one too: bind it again.
    appPush.boundTo = null;
    if (appPush.token) bindAppPush(appPush.token);
    return result.ended === 1 ? 'Signed out of 1 other device.' : `Signed out of ${result.ended} other devices.`;
  }),
  'delete-account': () => openDialog('Delete your account?', `<form class="stack"><p>This removes your sign-in, settings and any staff access. It cannot be undone.</p>${state.account?.hasPassword ? '<div class="field"><label for="delete-password">Your password</label><input id="delete-password" name="password" type="password" autocomplete="current-password" required></div>' : ''}<div class="field"><label for="delete-confirm">Type DELETE to confirm</label><input id="delete-confirm" name="confirm" autocomplete="off" autocapitalize="characters" required pattern="DELETE"></div><button class="btn btn-danger wide">Delete my account</button></form>`, async form => {
    const done = await accountCall('/account/delete', { password: String(form.get('password') ?? ''), confirm: String(form.get('confirm') ?? '') }, 'Your account was deleted.');
    if (done) { dialog.close(); state.accountPage = false; state.account = null; showSignIn(); await forgetWorkspace({ preferences: true }); }
  }),
  'pick-bar': pickBar,
  'start-demo': enterDemo,
  'exit-demo': exitDemo,
  'change-bar': () => { state.pickBar = true; state.barSearch = ''; render(); },
  'passkey-sign-in': passkeySignIn,
  'passkey-remove': id => accountCall('/account/passkey-remove', { id }, 'Passkey removed. It no longer signs in, and any other phone it signed in is signed out.'),
  'apple-native': async value => {
    if (state.busy) return;
    state.busy = true;
    state.signInError = '';
    render();
    const post = (path, body) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), cache: 'no-store' })
      .then(async response => { const parsed = await response.json().catch(() => null); if (!response.ok) throw new Error(parsed?.error?.message ?? 'Sign in with Apple did not finish. Try again.'); return parsed.data; });
    try {
      const started = await post('/auth/apple/native/start', { remember: value === '1' || $('#sign-in-remember')?.checked === true });
      let answer;
      try { answer = await native('RoundsApple', 'authorize', { nonce: started.nonce }); } catch (error) {
        state.busy = false;
        if (/cancel/i.test(String(error?.code ?? error?.message))) { render(); return; }
        reportError('native', error, { where: 'Sign in with Apple' });
        throw new Error('Sign in with Apple did not finish. Try again or use email.');
      }
      await post('/auth/apple/native/finish', { state: started.state, code: answer.code, firstName: answer.givenName ?? '', lastName: answer.familyName ?? '' });
      location.replace('/');
    } catch (error) {
      state.busy = false;
      showSignIn(error.message);
    }
  },
  'sign-up-mode': value => { state.signUp = value === 'on'; state.signInError = ''; state.authNotice = ''; render(); $('#sign-up-name, #sign-in-username')?.focus(); },
  'auth-mode': setAuthMode,
  ...diagnosticActions,
  'open-outbox': openOutbox,
  'resend-verification': () => accountCall('/account/resend-verification', {}, state.options?.outbox ? 'New link sent. This test server keeps it in the local outbox.' : 'New link sent. Check your email.'),
  'copy-invite': async () => {
    try { await navigator.clipboard.writeText(state.inviteLink.link); toast('Invite link copied.'); }
    catch { $('.invite-link input')?.select(); toast('Select the link and copy it.', 'warning'); }
  },
  'share-invite': () => navigator.share?.({ title: 'Join the Rounds team', text: `You're invited to work on Rounds at ${state.options?.venues?.[state.venueId] ?? 'the bar'}.`, url: state.inviteLink.link }).catch(() => {}),
  'invite-revoke': id => staffCall('/staff/invites/revoke', { id }, 'Invite withdrawn. That link no longer works.'),
  // Square's own page asks the bar owner to sign in and approve; Square sends the browser back to #square=<result>.
  'square-connect': () => perform(async () => { location.assign((await request('/square/connect', { method: 'POST', body: {} })).url); }),
  'square-disconnect': () => openDialog('Disconnect Square', `<form class="stack"><p>Disconnect the bar’s Square account? Guests won’t be able to pay by card in Rounds until it’s connected again. Open tabs and pending payments must finish first.</p><button class="btn btn-danger">Disconnect</button></form>`, () => {
    dialog.close();
    return perform(async () => { state.squareConnection = await request('/square/disconnect', { method: 'POST', body: {} }); }, 'Square disconnected.');
  }),
  'staff-remove': id => {
    const member = state.staffAdmin?.members.find(person => person.id === id);
    if (!member) return;
    openDialog('Remove from staff', `<form class="stack"><p>Remove <strong>${escape(member.name)}</strong> from the staff? They lose bartender and manager access at once and keep their guest account. Orders they own stay with them until a manager transfers them.</p><button class="btn btn-danger">Remove</button></form>`, () => {
      dialog.close();
      return staffCall('/staff/remove', { userId: id }, `${member.name} was removed from the staff.`);
    });
  },
  decrease: index => changeQuantity(Number(index), -1),
  // − on a menu row: one fewer of that drink (the plain one, with no option chosen).
  'menu-less': id => { const index = state.basket.items.findIndex(line => line.itemId === id && !line.modifier); if (index >= 0) return changeQuantity(index, -1); },
  increase: index => changeQuantity(Number(index), 1),
  tip: bps => mutateBasket(basket => ({ ...basket, tipBps: Number(bps) })),
  checkout: checkoutReview,
  'retry-checkout': () => sendCheckout(),
  'jump-bag': () => $('#bag')?.scrollIntoView({ block: 'start' }),
  reconnect: () => refresh({ quiet: false, forceRender: true }),
  'new-session': renewSession,
  scan: scanPickup,
  'clear-scan': () => { state.scanToken = ''; state.scanOrder = ''; render(); },
  'demo-scan': demoScan,
  'type-code': toCodeSearch,
  'scanner-close': closeScanner,
  'scanner-torch': toggleTorch,
  'keep-scanning': () => {
    const on = !keepScanning();
    remember('keepScanning', on ? 'on' : 'off');
    const button = $('[data-action="keep-scanning"]');
    button?.setAttribute('aria-pressed', String(on));
    button?.classList.toggle('on', on);
  },
  'scan-keypad': showKeypad,
  'scan-camera': backToCamera,
  'keypad-key': keypadKey,
  'keypad-color': color => { keypad.color = keypad.color === color ? '' : color; redrawKeypad('keypad-color', color); },
  'keypad-pick': keypadPick,
  'qr-full': showQrFull,
  'qr-float': openFloatQr,
  'open-tab': () => tabHoldDialog({ title: 'Open a tab', amount: state.config?.tabHold ?? 6000 }),
  'tab-raise': id => tabHoldDialog({ title: 'More room on your tab', raise: id }),
  'tab-card-forget': id => tabCall(`/${encodeURIComponent(id)}/card`, {}, () => 'Saved card removed. You’ll approve more room yourself if you need it.'),
  'tab-tip': value => { const [id, bps, version] = value.split('/'); return tabCall(`/${encodeURIComponent(id)}/tip`, { tipBps: Number(bps), version: Number(version) }, 'Tip saved. Close out with your bartender.'); },
  'tab-qr-full': showTabQr,
  'tab-notify': enableTabAlerts,
  'manager-notify': () => enableTabAlerts('', { done: 'This phone will get Rounds alerts.', off: 'Notifications are off for this site. Alerts still show in Overview.' }),
  'tab-pick': id => { state.openTab = id; state.tabDrinkSearch = ''; render(); window.scrollTo({ top: 0 }); },
  'tab-back': () => { state.openTab = ''; render(); },
  'tab-add': addTabDrink,
  // Kept on the tab, not in History (user, 2026-12-11): it fixes an open bill with the guest standing there, before anything
  // is charged. It asks first, and a poured drink taken off is in the manager's undo log.
  'tab-remove': value => {
    const [id, lineId] = value.split('/');
    const tab = findTab(id);
    const line = tab?.lines?.find(item => item.id === lineId);
    const guest = tab?.lastName || tab?.customerName || 'the guest';
    confirmUndo(`Remove ${line?.name ?? 'this drink'}?`, `${escape(line?.name ?? 'The drink')}${line ? ` (${money(line.unitPrice)})` : ''} comes off ${escape(guest)}’s tab.`, 'Yes, remove it',
      () => tabCall(`/${encodeURIComponent(id)}/remove`, { lineId }, 'Drink removed.'));
  },
  'tab-close': id => closeTabDialog(id, false),
  'tab-close-default': id => closeTabDialog(id, true),
  'tab-ask': id => tabCall(`/${encodeURIComponent(id)}/ask`, {}, result => state.config?.walkoutClose === false ? 'Asked the guest to pick a tip.' : `Asked the guest to pick a tip. If they don’t by ${clock(result.walkoutCloseAt)}, you can close at ${tabCapBps() / 100}%.`),
  'tab-order': orderOnTab,
  'tab-withdraw': value => { const [id, lineId] = value.split('/'); return tabCall(`/${encodeURIComponent(id)}/remove`, { lineId }, 'Cancelled. Nothing was charged for it.'); },
  'tab-decline': value => { const [id, lineId] = value.split('/'); return tabCall(`/${encodeURIComponent(id)}/remove`, { lineId }, 'Turned down. The guest was told and nothing was charged.'); },
  'tab-pour': pourRequest,
  claim: id => orderDialog(findOrder(id), 'claim'),
  serve: id => orderDialog(findOrder(id), 'serve'),
  transfer: id => orderDialog(findOrder(id), 'transfer'),
  vip: value => { const [customerId, on] = String(value).split('|'); return vipAction(customerId, on === '1'); },
  'cancel-order': id => orderDialog(findOrder(id), 'cancel'),
  'confirm-receipt': id => orderDialog(findOrder(id), 'confirm'),
  issue: id => orderDialog(findOrder(id), 'issue'),
  resume: id => orderDialog(findOrder(id), 'resume'),
  'item-toggle': id => {
    const item = state.menu.find(entry => entry.id === id);
    if (item) return managerAction('menu/availability', { itemId: id, available: !item.available }, `${item.name} marked ${item.available ? 'unavailable' : 'available'}.`);
  },
  prepare: value => {
    const [orderId, itemId] = value.split('/');
    const order = findOrder(orderId);
    const line = order?.items.find(item => item.id === itemId);
    if (line?.prepared) { toast('Already made. To undo it, open History.'); return; }
    if (line) return mutateOrder(order, 'prepare', { version: order.version, itemId, prepared: true }, () => { recordMade(`${line.name} made`, [{ orderId, lineId: itemId }]); return ''; });
  },
  refund: id => refundReview(guestOrder(id)),
  'refund-line': value => guestRefund('line', value),
  'refund-tip': id => guestRefund('tip', id),
  'refund-amount': id => guestRefund('amount', id),
  'menu-expand': id => { if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id); render(); requestAnimationFrame(() => document.querySelector(`[data-action="menu-expand"][data-value="${CSS.escape(id)}"]`)?.focus()); },
  'guest-open': id => openGuest(id),
  'guest-close': () => { state.guest = null; render(); },
  'guest-note': id => guestNote(id || null),
  'guest-block': () => guestBlock(),
  'comp-give': () => compGive(),
  'comp-revoke': () => state.guest && perform(async () => { state.guest = await request('/guests/comp/revoke', { method: 'POST', body: { customerId: state.guest.customerId } }); }, 'Comp taken back.'),
  remake: id => remakeAsk(id),
  'dispute-close': id => disputeClose(id),
  'dispute-open': id => disputeOpen(id),
  'remake-done': id => perform(async () => { state.remakes = await request(`/remakes/${encodeURIComponent(id)}/done`, { method: 'POST', body: {} }); }, 'Remake done.'),
  'older-orders': () => loadOlderOrders(),
  'config-toggle': key => {
    if (['paused', 'rushMode', 'posOffline', 'captureFailure'].includes(key)) return managerAction('config', { [key]: !state.config[key] }, 'Venue settings updated.');
  },
  sync: () => managerAction('sync', {}, 'Sync queue refreshed.'),
  'import-menu': () => extraAction('menu/import', {}, result => `Toast menu read: ${result.diff.added.length} added, ${result.diff.changed.length} changed, ${result.diff.removed.length} removed. Review before publishing.`),
  'publish-import': id => extraAction(`menu/imports/${id}/publish`, {}, 'Menu published from Toast.'),
  'item-enable': id => {
    const item = state.menuSource?.items.find(entry => entry.itemId === id);
    if (item) return extraAction('menu/enabled', { itemId: id, enabled: !item.enabled }, `${item.name} ${item.enabled ? 'removed from' : 'offered in'} Rounds.`);
  },
  'issue-closeout': date => extraAction(`closeouts/${date}/issue`, {}, 'Close-out issued. Ring it into Toast next.'),
  'apply-business-day': () => {
    const changes = Object.fromEntries((state.menuSource?.businessDayMismatch ?? []).map(entry => [entry.setting, entry.toast]));
    if (Object.keys(changes).length) return extraAction('config', changes, 'Business day now matches Toast.');
  },
  'simulate-entry': id => extraAction('simulator/toast/enter', { closeoutId: id, mistake: state.simulatedEntry }, 'Entered in simulated Toast.'),
  'mark-entered': confirmEntered,
  'verify-closeout': id => extraAction(`closeouts/${id}/verify`, {}, result => result.state === 'verified' ? 'Toast matches the close-out.' : 'Toast differs from the close-out. Review the findings.'),
  'waive-closeout': waiveCloseout,
  reconcile: () => managerAction('reconcile', {}, 'Reconciliation refreshed.'),
  'provider-check': () => perform(async () => {
    const check = await request('/provider/check', { method: 'POST', body: {} });
    const dashboard = await request('/reconcile', { method: 'POST', body: {} });
    if (dashboard?.metrics) { state.dashboard = dashboard; await write(accountKey('dashboard'), dashboard); }
    return check;
  }, check => check.failed ? `Square didn’t answer for ${check.failed} payment${check.failed === 1 ? '' : 's'}. Try again shortly.`
    : check.mismatches ? `${check.mismatches} payment${check.mismatches === 1 ? '' : 's'} differ from Square. Review the findings.`
    : `Checked ${check.checked} payment${check.checked === 1 ? '' : 's'}: all match Square.`),
};

document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (button && !button.disabled && Object.hasOwn(actionHandlers, button.dataset.action)) {
    errorLog.action = button.dataset.action;
    if (button.dataset.action === 'add' && !state.menu.find(item => item.id === button.dataset.value)?.modifiers?.length && roundCount(state.basket) < roundLimit) flyToRound(button);
    actionHandlers[button.dataset.action](button.dataset.value);
  }
});

// The number keypad also takes a keyboard's digits.
scanner.addEventListener('keydown', event => {
  if (!scanSession?.keypad || event.altKey || event.ctrlKey || event.metaKey) return;
  if (/^\d$/.test(event.key)) { event.preventDefault(); keypadKey(event.key); }
  else if (event.key === 'Backspace') { event.preventDefault(); keypadKey('back'); }
});

document.addEventListener('change', event => {
  if (event.target.id === 'remember-bar') state.rememberBar = event.target.checked;
  // Google and Apple follow the same "Remember me" choice as the email form.
  if (event.target.id === 'sign-in-remember') {
    for (const link of document.querySelectorAll('a[data-provider]')) link.href = `/auth/${link.dataset.provider}/start?remember=${event.target.checked ? 1 : 0}`;
  }
});

document.addEventListener('input', event => {
  const { id, value } = event.target;
  if (id === 'bar-search') { state.barSearch = value; render(); return; }
  if (id === 'menu-search') {
    state.search = value;
    $('#menu-grid').innerHTML = menuRows();
  }
  if (id === 'source-search') {
    state.sourceSearch = value;
    const list = $('#source-items');
    if (list) list.innerHTML = sourceRows();
  }
  if (id === 'lookup') {
    state.lookup = value;
    $('#waiting-orders').innerHTML = claimRows();
  }
  if (id === 'tab-lookup') {
    state.tabLookup = value;
    $('#tab-rows').innerHTML = tabRows();
  }
  if (id === 'tab-order-search') {
    state.tabOrderSearch = value;
    const tab = liveTab();
    if (tab) $('#tab-order-rows').innerHTML = guestOrderRows(tab);
  }
  if (id === 'tab-drink-search') {
    state.tabDrinkSearch = value;
    const tab = findTab(state.openTab);
    if (tab) $('#tab-drinks').innerHTML = tabDrinkRows(tab);
  }
});

// Keep the manager's rehearsal tools open across redraws (a toggle inside them redraws the panel).
document.addEventListener('toggle', event => {
  if (event.target.classList?.contains('rehearsal')) state.rehearsalOpen = event.target.open;
}, true);

// A name typed into a red field turns it back to normal straight away.
document.addEventListener('input', event => {
  if (!['guest-first', 'guest-last'].includes(event.target.id) || !event.target.value.trim()) return;
  event.target.classList.remove('is-invalid');
  event.target.setAttribute('aria-invalid', 'false');
  if (!document.querySelector('#checkout-name .is-invalid')) { $('#checkout-name')?.classList.remove('is-invalid'); const error = $('#name-error'); if (error) error.hidden = true; }
});

document.addEventListener('change', event => {
  if (event.target.id === 'guest-first') mutateBasket(basket => ({ ...basket, firstName: event.target.value }), { redraw: false });
  if (event.target.id === 'tip-other') {
    const percent = Number(event.target.value);
    if (event.target.value.trim() !== '' && Number.isInteger(percent) && percent >= 0 && percent <= 100) mutateBasket(basket => ({ ...basket, tipBps: percent * 100 }));
    else {
      if (event.target.value.trim() !== '') toast('Enter a whole tip percentage from 0 to 100.', 'warning');
      event.target.value = event.target.defaultValue; // show the tip that is applied, not the rejected entry
      render();
    }
  }
  if (event.target.id === 'guest-last') mutateBasket(basket => ({ ...basket, lastName: event.target.value }), { redraw: false });
  if (event.target.id === 'simulated-entry') state.simulatedEntry = event.target.value;
  if (event.target.id === 'spot-pick') loadSpotQr(event.target.value);
  if (event.target.id === 'tab-id-check') {
    const id = event.target.dataset.tab;
    if (event.target.checked) state.tabChecked.add(id); else state.tabChecked.delete(id);
    const tab = findTab(id);
    if (tab) $('#tab-drinks').innerHTML = tabDrinkRows(tab);
  }
  if (event.target.id === 'closeout-date' && /^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) {
    state.closeoutDate = event.target.value;
    loadExtras();
  }
});

// Enter in the code search opens the order when exactly one matches.
document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.target.id !== 'lookup') return;
  event.preventDefault();
  const search = clean(state.lookup).split(/\s+/u).filter(Boolean);
  const matches = search.length ? waitingOrders().filter(order => search.every(term => lookupMatch(order, term))) : [];
  if (matches.length === 1) orderDialog(matches[0], 'claim');
  else if (matches.length > 1) toast(`${matches.length} orders match. Ask for the number or last name too.`);
});

document.addEventListener('submit', event => {
  if (event.target.id === 'sign-in-form') { event.preventDefault(); if (!state.busy) signIn(event.target); return; }
  if (event.target.id === 'forgot-form') { event.preventDefault(); if (!state.busy) sendForgot(event.target); return; }
  if (event.target.id === 'reset-form') { event.preventDefault(); if (!state.busy) sendReset(event.target); return; }
  if (event.target.id === 'closeout-date-form') return event.preventDefault();
  if (event.target.id === 'guest-search-form') { event.preventDefault(); if (!state.busy) searchGuests(event.target); return; }
  // A tab dialog handles its own payment. It must never submit the basket too.
  if (event.defaultPrevented) return;
  if (event.target.id === 'checkout-form') {
    event.preventDefault();
    // Enter in the custom tip box sets the tip; it doesn't pay.
    if (document.activeElement?.id === 'tip-other') { document.activeElement.blur(); return; }
    if (checkoutBlocked() || !checkoutNamesReady()) return;
    keepTypedNames().then(() => event.target === $('#checkout-form') && paymentToken(cartEstimate().total)).then(payment => payment && placeRound(payment));
    return;
  }
  if (event.target.id === 'account-form') {
    event.preventDefault();
    if (state.busy) return;
    const form = new FormData(event.target);
    const tip = form.get('defaultTipBps');
    accountCall('/account/settings', { name: String(form.get('name') ?? ''), ...(tip !== null ? { defaultTipBps: Number(tip) } : {}),
      payMethod: form.get('payMethod') || null, homeVenue: form.get('homeVenue') || null }, 'Settings saved.');
    return;
  }
  if (event.target.id === 'passkey-form') { event.preventDefault(); if (!state.busy) addPasskey(event.target); return; }
  if (event.target.id === 'password-form') {
    event.preventDefault();
    if (state.busy) return;
    const form = new FormData(event.target);
    accountCall('/account/password', { current: String(form.get('current') ?? ''), next: String(form.get('next') ?? '') }, 'Password saved. Other devices were signed out.');
    return;
  }
  if (event.target.id === 'square-location-form') {
    event.preventDefault();
    const locationId = String(new FormData(event.target).get('locationId') ?? '');
    if (!locationId) return;
    return perform(async () => { state.squareConnection = await request('/square/location', { method: 'POST', body: { locationId } }); }, 'Location saved.');
  }
  if (event.target.id === 'grant-form') {
    event.preventDefault();
    const fields = new FormData(event.target);
    const email = String(fields.get('email') ?? '').trim();
    return staffCall('/staff/grant', { email, role: String(fields.get('role')) }, `${email} was added to the staff.`);
  }
  if (event.target.id === 'invite-form') {
    event.preventDefault();
    const fields = new FormData(event.target);
    return staffCall('/staff/invites', { name: String(fields.get('name') ?? '').trim(), role: String(fields.get('role')) }, 'Invite link ready. Send it to them.');
  }
  if (event.target.id === 'settings-form') {
    event.preventDefault();
    const fields = new FormData(event.target);
    const changes = {};
    const route = fields.get('posRoute');
    const taxBps = Math.round(Number(fields.get('taxRate')) * 100);
    const guid = String(fields.get('roundsPaymentGuid') ?? '').trim();
    if (route !== state.config.posRoute) changes.posRoute = route;
    if (Number.isSafeInteger(taxBps) && taxBps !== state.config.taxBps) changes.taxBps = taxBps;
    if ((guid || null) !== (state.config.roundsPaymentGuid ?? null)) changes.roundsPaymentGuid = guid || null;
    for (const key of ['tabsEnabled', 'roundsEnabled', 'tabSelfOrder', 'tabSavedCards', 'walkoutClose', 'pickupScan', 'allowTransfers']) {
      const on = fields.get(key) === 'on';
      if (on !== Boolean(state.config[key])) changes[key] = on;
    }
    const ranking = fields.get('claimRanking');
    if (ranking && ranking !== (state.config.claimRanking ?? 'smart')) changes.claimRanking = ranking;
    const idCheck = fields.get('idCheck');
    if (idCheck && idCheck !== state.config.idCheck) changes.idCheck = idCheck;
    const numbers = { tabHold: Math.round(Number(fields.get('tabHold')) * 100), tabCloseHour: Number(fields.get('tabCloseHour')),
      tabGraceMinutes: Number(fields.get('tabGraceMinutes')), maxOpenRounds: Number(fields.get('maxOpenRounds')), barSeats: Number(fields.get('barSeats')), tables: Number(fields.get('tables')),
      vipHeadStart: Number(fields.get('vipHeadStart')), tipHeadStart: Number(fields.get('tipHeadStart')), bigTipBps: Math.round(Number(fields.get('bigTipPercent')) * 100) };
    for (const [key, value] of Object.entries(numbers)) if (Number.isSafeInteger(value) && value !== state.config[key]) changes[key] = value;
    if (changes.barSeats !== undefined || changes.tables !== undefined) state.spotQr = null;
    return Object.keys(changes).length ? managerAction('config', changes, 'Preferences saved.').then(() => loadSpotQr()) : toast('No setting changed.');
  }
  if (event.target.id !== 'capacity-form') return;
  event.preventDefault();
  const value = Number(new FormData(event.target).get('seconds'));
  if (Number.isSafeInteger(value)) managerAction('config', { capacitySeconds: value }, 'Queue capacity updated.');
});

$('#close-dialog').addEventListener('click', () => dialog.close());
window.addEventListener('offline', () => { setConnection(false); render(); });
// The app already open on the bar tablet when the camera app hands it a pickup link.
window.addEventListener('hashchange', () => { accountLinkArrived(); takeSquareResult(); takeClaimLink(); consumeClaimLink(); });
window.addEventListener('online', () => refresh({ forceRender: true }));
document.addEventListener('visibilitychange', () => { syncWakeLock(); if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 3500);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(error => reportError('error', error, { where: 'service worker' }));
watchVersionPress();
loadAppInfo();

// The iPhone app's launch: the launch screen shows the sign's dark tubes; the page puts the same dark sign in the same place,
// hides the launch screen, lights the sign as in the marketing videos, and once every part is lit, glides it into the header's
// sign in the top left while the dark backdrop fades, cross-fading into it at the end. A tap skips ahead. Once per app launch,
// never in a browser and not under reduced motion. Guards against what made it glitch (user, 2026-12-11 and 2026-12-12):
// - The sign is baked (public/boot, scripts/make-boot-sign.mjs): one picture per part, switched on by opacity and moved by a
//   transform, so the GPU plays it without redrawing. Drawn live, its SVG glows were redrawn on the CPU at every strike, about
//   15 times the header's size: smooth in a browser's header, a stutter full screen in the app.
// - It waits for the picture and the header's font (Pacifico), until 2.6 s after the page began (at least 0.4 s), so it lights
//   before the launch screen's own 4 s limit; otherwise it is skipped rather than popping in late. The picture's name carries
//   its hash and it may be kept for good, so only the first launch after a change of sign downloads it (370 KB).
// - The launch screen hides itself after 4 s (capacitor.config.json). A page that only got here after ~3 s (a slow start of the
//   server) has already shown the app, so the sign is skipped rather than covering it.
// - It starts after the launch screen's 150 ms fade, so the first strikes aren't half hidden.
// - It waits for its own animations to end (the rays blink until 4.68 s) before it flies.
// - The header's sign is a fresh copy that never animates, waiting unseen in its spot until the launch sign lands on it.
// - Nothing takes focus while it plays: a focused field opens the keyboard and slides the page up under it.
// What happened, with frame timing, is added to the app's visit record (bootNote), so "it looks wrong" can be matched.
// A screen that opens on a text field puts the cursor there on a computer. On a phone or in the app it doesn't: focusing a
// field there opens the keyboard unasked, covers half the screen and slides the page up (user screenshot, 2026-12-12, where it
// dragged the launch sign up under the clock). A tap on the field brings the keyboard and saved passwords as usual.
function autoFocus(selector) {
  if (nativeApp || matchMedia('(hover: none) and (pointer: coarse)').matches) return;
  $(selector)?.focus();
}

let bootNote = '';
const percent = value => `${Math.round(value * 1e5) / 1e3}%`;
// Puts the baked sign's parts into the box: each a window onto its piece of the one picture.
async function loadBootArt(art) {
  const layout = await (await fetch('/boot/sign.json', { cache: 'no-cache' })).json();
  if (!/^\/boot\/sign-[0-9a-f]{10}\.webp$/.test(layout.image) || !Array.isArray(layout.layers)) throw new Error('Launch sign layout not understood.');
  const image = new Image();
  image.src = layout.image;
  await image.decode();
  art.style.aspectRatio = layout.aspect;
  for (const layer of layout.layers) {
    if (!/^(off|mug|rays|arc-[1-4]|letter-[1-6])$/.test(layer.part)) continue;
    const part = document.createElement('div');
    part.className = `boot-part boot-${layer.part}${layer.part === 'off' ? '' : ' boot-lit'}`;
    const spareX = layout.width - layer.sw;
    const spareY = layout.height - layer.sh;
    Object.assign(part.style, {
      left: percent(layer.x), top: percent(layer.y), width: percent(layer.w), height: percent(layer.h),
      backgroundImage: `url("${layout.image}")`,
      backgroundSize: `${percent(layout.width / layer.sw)} ${percent(layout.height / layer.sh)}`,
      backgroundPosition: `${spareX ? percent(layer.sx / spareX) : '0%'} ${spareY ? percent(layer.sy / spareY) : '0%'}`,
    });
    art.append(part);
  }
}
function bootSign() {
  if (!nativeApp) return;
  let shown = false;
  try { shown = sessionStorage.getItem('rounds:boot') === '1'; sessionStorage.setItem('rounds:boot', '1'); } catch { /* Shown every load instead. */ }
  const hideSplash = () => native('SplashScreen', 'hide', { fadeOutDuration: 150 }).catch(error => reportError('native', error, { where: 'launch screen' }));
  let sign = document.querySelector('.topbar .logo');
  const seconds = value => `${(value / 1000).toFixed(1)} s`;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const begun = performance.now();
  const skip = reason => { bootNote = `launch sign skipped: ${reason}`; hideSplash(); };
  if (shown) return skip('already shown');
  if (!sign || matchMedia('(prefers-reduced-motion: reduce)').matches) return skip('reduced motion');
  if (begun > 3000) return skip(`page ready at ${seconds(begun)}`);
  // The header's sign has been animating since the page loaded. Stopping SVG animations part way has left a part dim in WebKit
  // (the phone's self-check, 2026-12-12), so it is swapped for a fresh copy that never animates, waiting unseen in its spot.
  const still = sign.cloneNode(true);
  still.classList.add('logo-still', 'boot-waiting');
  sign.replaceWith(still);
  sign = still;
  const boot = document.createElement('div');
  boot.className = 'boot-sign';
  boot.setAttribute('aria-hidden', 'true');
  const backdrop = document.createElement('div');
  backdrop.className = 'boot-backdrop';
  const art = document.createElement('div');
  art.className = 'boot-art';
  boot.append(backdrop, art);
  document.body.append(boot);
  // Nothing takes focus while the sign is up: a focused field would open the keyboard and slide the page under it.
  const keepKeyboardDown = event => { if (event.target instanceof Element && event.target.matches('input, textarea, select')) event.target.blur(); };
  document.addEventListener('focusin', keepKeyboardDown, true);
  if (document.activeElement?.matches?.('input, textarea, select')) document.activeElement.blur();
  let over = false;
  let lit = false;
  // Frame timing on this phone, by phase, for the visit record: a stutter shows as long gaps between frames.
  const gaps = { lighting: [], flight: [] };
  let phase = null;
  let landed = false;
  let lastFrame = 0;
  const tick = now => {
    if (phase && lastFrame) gaps[phase].push(now - lastFrame);
    lastFrame = now;
    if (!landed) requestAnimationFrame(tick);
  };
  const timing = list => list.length ? `${list.length} frames, slowest ${Math.round(Math.max(...list))} ms, ${list.filter(gap => gap > 50).length} over 50 ms` : 'no frames';
  const opacityOf = part => Number(getComputedStyle(part)[part.tagName === 'tspan' ? 'fillOpacity' : 'opacity']);
  const dimParts = parts => [...parts].filter(part => opacityOf(part) < 0.99).length;
  let artDim = null;
  let takeOff = null; // where the header's sign was when the flight began
  const land = () => {
    if (landed) return;
    landed = true;
    document.removeEventListener('focusin', keepKeyboardDown, true);
    sign.classList.remove('boot-waiting');
    for (const animation of sign.getAnimations?.() ?? []) animation.cancel();
    const end = art.getBoundingClientRect();
    const header = sign.getBoundingClientRect();
    const off = takeOff ? Math.max(Math.abs(end.left - header.left), Math.abs(end.top - header.top), Math.abs(end.width - header.width)).toFixed(1) : '?';
    const moved = takeOff ? Math.max(Math.abs(header.left - takeOff.left), Math.abs(header.top - takeOff.top), Math.abs(header.width - takeOff.width)).toFixed(1) : '?';
    boot.remove();
    if (lit) bootNote += `, landed at ${seconds(performance.now())}, ${off} px off (header moved ${moved} px in flight); lighting ${timing(gaps.lighting)}; flight ${timing(gaps.flight)}; dim parts: launch sign ${artDim ?? '?'}, header ${dimParts(sign.querySelectorAll('.logo-mug, .logo-arc, .logo-rays, .logo-word tspan'))}`;
  };
  // Without a lit sign to move (not loaded in time, or a tap before it lit): fade out and show the header's sign.
  const fade = () => {
    if (over) return;
    over = true;
    landed = true;
    document.removeEventListener('focusin', keepKeyboardDown, true);
    sign.classList.remove('boot-waiting');
    boot.classList.add('done');
    setTimeout(() => boot.remove(), 450);
  };
  const fly = () => {
    if (over) return;
    over = true;
    artDim = dimParts(art.querySelectorAll('.boot-lit'));
    const from = art.getBoundingClientRect();
    const to = sign.getBoundingClientRect();
    if (!from.width || !to.width || !art.animate) { land(); return; }
    boot.classList.add('flying');
    phase = 'flight';
    const flight = { duration: 900, easing: 'cubic-bezier(.65, 0, .35, 1)', fill: 'forwards' };
    takeOff = to;
    const aim = rect => `translate(${rect.left - from.left}px, ${rect.top - from.top}px) scale(${rect.width / from.width})`;
    const move = art.animate([{ transform: 'none' }, { transform: aim(to) }], flight);
    // The page may still be settling (the menu arriving over the network): if the header's sign moves during the flight, the
    // flight follows it, so it lands on the sign rather than beside it (WebKit lane, 2026-12-12: 13.2 px off in one run).
    let target = to;
    const follow = () => {
      if (landed) return;
      const now = sign.getBoundingClientRect();
      if (Math.max(Math.abs(now.left - target.left), Math.abs(now.top - target.top), Math.abs(now.width - target.width)) > 0.25) {
        target = now;
        move.effect?.setKeyframes?.([{ transform: 'none' }, { transform: aim(now) }]);
      }
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
    backdrop.animate([{ opacity: 1 }, { opacity: 0 }], flight);
    // Once it is exactly in place, the flying sign hands over to the header's: a 0.15 s cross-fade in the same spot, so no
    // single frame swaps one drawing for the other, and no frame shows the two apart.
    const handOver = { duration: 150, delay: flight.duration, easing: 'linear', fill: 'forwards' };
    const shown = sign.animate([{ opacity: 0 }, { opacity: 1 }], handOver);
    art.animate([{ opacity: 1 }, { opacity: 0 }], handOver);
    shown.finished.then(land, land);
    setTimeout(land, flight.duration + handOver.duration + 600);
  };
  boot.addEventListener('pointerdown', () => {
    if (!bootNote) bootNote = 'launch sign skipped: tapped';
    hideSplash();
    if (lit) fly(); else fade();
  }, { once: true });
  const font = document.fonts?.load ? document.fonts.load('74px Pacifico').catch(() => []) : Promise.resolve([]);
  const artReady = loadBootArt(art).then(() => true, error => { reportError('native', error, { where: 'launch sign' }); return false; });
  let artLoaded = false;
  artReady.then(ok => { artLoaded = ok; });
  Promise.race([Promise.all([font, artReady]), wait(Math.max(400, 2600 - begun))]).then(() => {
    if (over) return;
    if (document.fonts?.check && !document.fonts.check('74px Pacifico')) { skip('font not ready'); fade(); return; }
    if (!artLoaded) { skip(`picture not ready at ${seconds(performance.now())}`); fade(); return; }
    hideSplash();
    setTimeout(() => {
      if (over) return;
      art.classList.add('lighting');
      lit = true;
      phase = 'lighting';
      requestAnimationFrame(tick);
      bootNote = `launch sign played (page ${seconds(begun)}, lit at ${seconds(performance.now())})`;
      // Every part strikes on in turn; the last, the rays, settles at 4.68 s. Wait for them all (at most 6 s, in case one
      // never reports), rest lit for a moment, then fly.
      const lighting = art.getAnimations ? art.getAnimations({ subtree: true }) : [];
      const allLit = lighting.length ? Promise.all(lighting.map(animation => animation.finished.catch(() => {}))) : wait(4700);
      Promise.race([allLit, wait(6000)]).then(() => wait(350)).then(fly);
    }, 200);
  });
}
bootSign();
start();

// The header steps back once the page is scrolled (look pass, 2026-12-12): on past 56 px and off again near the top, so
// it cannot flutter at the edge.
addEventListener('scroll', () => {
  const on = document.body.classList.contains('scrolled');
  if (!on && scrollY > 56) document.body.classList.add('scrolled');
  else if (on && scrollY < 12) document.body.classList.remove('scrolled');
}, { passive: true });
