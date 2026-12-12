// Demo pages only: answers the app's /api requests inside the browser with the real RoundsService,
// following the routes in src/server.mjs. There is no network boundary here, so this is never a security model.
import QRCode from 'qrcode';
import { RoundsService, guestConfig } from '../src/domain.mjs';
import { defaultVenueId, venues } from '../src/venues.mjs';
import { demoPatron } from '../src/demo-patron.mjs';
import { SessionStore } from '../src/sessions.mjs';
import { businessDate } from '../src/bridge/business-date.mjs';
import { ClientReportError, cleanReport, createReportLimiter, logLines, serverError } from '../src/client-errors.mjs';
import { capabilityMatrix } from '../src/bridge/capabilities.mjs';
import { ToastClient } from '../src/bridge/toast/client.mjs';
import { createToastAdapter } from '../src/bridge/toast/adapter.mjs';
import { entryMistakes, SIMULATED_TOAST_CREDENTIALS, ToastSimulator } from '../src/bridge/toast/simulator.mjs';

const orderActions = Object.freeze({ scan: 'scanOrder', claim: 'claim', prepare: 'prepare', serve: 'serve', transfer: 'transfer', cancel: 'cancel',
  refund: 'refund', confirm: 'confirm', issue: 'reportIssue', resume: 'resumeService', unserve: 'unserve',
  remake: 'remakeRound', dispute: 'openDispute' });
const tabActions = Object.freeze({ scan: 'scanTab', drinks: 'pourTabLine', remove: 'removeTabLine', tip: 'requestTabClose', raise: 'raiseTabHold', close: 'closeTab', ask: 'askGuestToClose', card: 'forgetTabCard',
  order: 'orderTabLine', pour: 'pourTabRequest' });
const closeoutActions = Object.freeze({ entered: 'markCloseoutEntered', verify: 'verifyCloseoutNow', waive: 'waiveCloseout' });
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const mode = 'simulation';

export function createDemoApi({ clientErrorLog = (line) => console.warn(line) } = {}) {
  const reportLimiter = createReportLimiter();
  const simulator = new ToastSimulator('toast-sim.sqlite');
  const toast = { mode: 'simulated', simulator, adapter: createToastAdapter(new ToastClient({ ...SIMULATED_TOAST_CREDENTIALS, fetchImpl: (url, init) => simulator.fetch(url, init) })) };
  const service = new RoundsService({ dbPath: 'rounds.sqlite', providerPath: 'provider.sqlite', toast: toast.adapter, black: null, bigTip: { minTipBps: 2500 } });
  const sessions = new SessionStore('sessions.sqlite');

  async function route(method, path, token, body) {
    if (method === 'GET' && path === '/api/health') return { data: { mode, productionEnabled: false, toastMode: toast.mode } };
    // The stand-alone demo has no server: app error reports go to the browser console, tagged demo.
    if (method === 'POST' && path === '/api/client-errors') {
      let report;
      try { report = cleanReport(body); } catch (error) {
        if (error instanceof ClientReportError) throw fail(400, 'INVALID_REPORT', error.message);
        throw error;
      }
      if (!reportLimiter.allow('demo', report.context.install)) throw fail(429, 'RATE_LIMITED', 'Too many reports. Please wait a moment.');
      const working = sessions.get(token);
      for (const line of logLines(report, { world: 'demo', who: working ? { role: working.role, venueId: working.venueId } : null })) clientErrorLog(line);
      return { status: 202, data: { received: report.errors.length } };
    }
    if (method === 'GET' && path === '/api/payment-options') return { data: { provider: 'simulator', methods: ['simulated'] } };
    if (method === 'GET' && path === '/api/account') return { data: { username: null, required: false } };
    if (method === 'GET' && path === '/api/sign-in-options') return { data: { required: false, signUp: false, google: false, apple: false, venues: { [defaultVenueId]: venues[defaultVenueId] } } };
    // Owner sign-in is never on in the demo, as on a local server without it.
    if (method === 'POST' && path === '/api/login') throw fail(404, 'NOT_FOUND', 'Sign-in is not set up on this server.');
    if (method === 'POST' && path === '/api/logout') return { data: { username: null, required: false } };
    if (method === 'GET' && path === '/api/menu') {
      const config = service.config(defaultVenueId);
      const staff = ['bartender', 'manager'].includes(sessions.get(token)?.role);
      return { data: { items: service.catalog(defaultVenueId), config: staff ? config : guestConfig(config), mode } };
    }
    if (method === 'POST' && path === '/api/session') {
      const session = sessions.create(body.role, body.staffId);
      if (!session) throw fail(400, 'INVALID_ROLE', 'Choose a supported local role.');
      return { status: 201, data: session };
    }
    const actor = sessions.get(token);
    if (!actor) throw fail(401, 'SESSION_REQUIRED', 'Your local session has expired. Reopen this workspace.');
    const requireManager = () => { if (actor.role !== 'manager') throw fail(403, 'forbidden', 'Manager access is required.'); };
    if (method === 'GET' && path === '/api/staff/directory') {
      if (!['bartender', 'manager'].includes(actor.role)) throw fail(403, 'FORBIDDEN', 'Staff access is required.');
      return { data: [{ id: 'bartender-a', name: 'Bartender A', role: 'bartender', canOwn: true }, { id: 'bartender-b', name: 'Bartender B', role: 'bartender', canOwn: true },
        { id: 'manager-local', name: 'Manager', role: 'manager', canOwn: false }] };
    }
    if (method === 'GET' && path === '/api/orders') return { data: service.listOrders(actor) };
    const history = /^\/api\/order-history(?:\/(\d{1,15}))?$/.exec(path);
    if (method === 'GET' && history) return { data: service.orderHistory(actor, { before: history[1] ? Number(history[1]) : null }) };
    if (method === 'GET' && path === '/api/dashboard') return { data: service.dashboard(actor) };
    if (method === 'POST' && path === '/api/orders') return { status: 201, data: await service.checkout(actor, body) };
    if (method === 'POST' && path === '/api/menu/availability') return { data: service.setItemAvailability(actor, body) };
    if (method === 'POST' && path === '/api/config') return { data: service.updateConfig(actor, body) };
    if (method === 'POST' && path === '/api/vips') return { data: service.markVip(actor, body) };
    if (method === 'GET' && path === '/api/grants') return { data: service.grantsFor(actor) };
    if (method === 'POST' && path === '/api/grants') return { data: service.setGrant(actor, body) };
    // A manager's guest tools and guest disputes (docs/superpowers/specs/2026-12-11-manager-dashboard-disputes-design.md §2).
    if (method === 'POST' && path === '/api/guests/search') { const input = body; return { data: service.findGuests(actor, input?.q) }; }
    if (method === 'POST' && path === '/api/guests/record') { const input = body; return { data: service.guestRecord(actor, input?.customerId) }; }
    if (method === 'POST' && path === '/api/guests/note') return { data: service.addGuestNote(actor, body) };
    if (method === 'POST' && path === '/api/guests/block') return { data: service.blockGuest(actor, body) };
    if (method === 'POST' && path === '/api/guests/comp') return { data: service.grantComp(actor, body) };
    if (method === 'POST' && path === '/api/guests/comp/revoke') return { data: service.revokeComp(actor, body) };
    if (method === 'GET' && path === '/api/comp') return { data: service.myComp(actor) };
    if (method === 'GET' && path === '/api/remakes') return { data: service.listRemakes(actor) };
    const staffRecord = /^\/api\/(remakes|disputes)\/([a-zA-Z0-9_-]{1,100})\/(done|close)$/.exec(path);
    if (method === 'POST' && staffRecord && staffRecord[1] === 'remakes' && staffRecord[3] === 'done') { body; return { data: service.finishRemake(actor, staffRecord[2]) }; }
    if (method === 'POST' && staffRecord && staffRecord[1] === 'disputes' && staffRecord[3] === 'close') return { data: service.closeDispute(actor, staffRecord[2], body) };
    if (method === 'POST' && ['/api/reconcile', '/api/sync'].includes(path)) {
      if (actor.role !== 'manager') throw fail(403, 'FORBIDDEN', 'Manager access is required.');
      return { data: await service.reconcile(actor) };
    }
    if (method === 'GET' && path === '/api/bridge/status') { requireManager(); return { data: { toastMode: toast.mode, capabilities: capabilityMatrix() } }; }
    if (method === 'GET' && path === '/api/menu/source') return { data: service.menuSource(actor) };
    if (method === 'POST' && path === '/api/menu/import') { requireManager(); return { data: await service.importMenu(actor) }; }
    if (method === 'POST' && path === '/api/menu/enabled') return { data: service.setItemEnabled(actor, body) };
    if (method === 'POST' && path === '/api/menu/prep') return { data: service.setItemPrepSeconds(actor, body) };
    const publish = /^\/api\/menu\/imports\/([a-zA-Z0-9_-]+)\/publish$/.exec(path);
    if (method === 'POST' && publish) return { data: service.publishMenuImport(actor, publish[1]) };
    if (method === 'GET' && path === '/api/closeouts') {
      requireManager();
      return { data: { businessDate: businessDate(Date.now(), service.config(actor.venueId)), closeouts: service.listCloseouts(actor) } };
    }
    const draft = /^\/api\/closeouts\/draft\/(\d{4}-\d{2}-\d{2})$/.exec(path);
    if (method === 'GET' && draft) return { data: service.closeoutDraft(actor, draft[1]) };
    const issue = /^\/api\/closeouts\/(\d{4}-\d{2}-\d{2})\/issue$/.exec(path);
    if (method === 'POST' && issue) return { data: service.issueCloseout(actor, issue[1]) };
    const closeout = /^\/api\/closeouts\/([a-zA-Z0-9_-]+)\/(entered|verify|waive)$/.exec(path);
    if (method === 'POST' && closeout) return { data: await service[closeoutActions[closeout[2]]](actor, closeout[1], body) };
    if (method === 'POST' && path === '/api/simulator/toast/enter') {
      requireManager();
      if (!entryMistakes.includes(body.mistake)) throw fail(422, 'invalid_mistake', 'Choose a supported simulated entry.');
      const { sheet, state: closeoutState } = service.getCloseout(actor, body.closeoutId);
      if (['waived', 'verified'].includes(closeoutState)) throw fail(409, 'closeout_closed', 'This close-out is already settled. Nothing was entered.');
      if (closeoutState === 'draft') throw fail(409, 'stale_version', 'A newer revision of this close-out was issued. Nothing was entered.');
      const roundsPaymentGuid = service.config(actor.venueId).roundsPaymentGuid;
      if (!roundsPaymentGuid) throw fail(409, 'payment_type_missing', 'Set the Toast payment type ID for Rounds first.');
      const entered = simulator.enterCheck({ businessDate: sheet.businessDate, taxBps: sheet.taxBps, tip: sheet.tips, roundsPaymentGuid,
        mistake: body.mistake, lines: sheet.lines.map((line) => ({ externalId: line.externalId, name: line.name, quantity: line.quantity, unitPrice: line.unitPrice, taxBps: line.taxBps })) });
      return { data: { entered: true, checkGuid: entered.guid } };
    }
    if (method === 'POST' && path === '/api/provider/check') return { data: await service.checkProviderNow(actor) };
    if (method === 'POST' && path === '/api/demo/patron') {
      if (!['bartender', 'manager'].includes(actor.role)) throw fail(403, 'FORBIDDEN', 'Staff access is required.');
      return { status: 201, data: await demoPatron(service, actor.venueId) };
    }
    if (method === 'GET' && path === '/api/push/key') return { data: { publicKey: service.pushKey(), app: service.pushOptions().app } };
    // The stand-alone demo has no APNs: the service refuses, as on a server without the key.
    if (method === 'POST' && path === '/api/push/app') return { data: service.registerAppDevice(actor, body) };
    if (method === 'POST' && path === '/api/push/app/remove') return { data: service.unregisterAppDevice(actor, body) };
    if (method === 'POST' && path === '/api/push/subscribe') return { data: service.subscribePush(actor, body) };
    if (method === 'GET' && path === '/api/tabs') return { data: service.listTabs(actor) };
    if (method === 'POST' && path === '/api/tabs') return { status: 201, data: await service.openTab(actor, body) };
    const tabRoute = /^\/api\/tabs\/([a-zA-Z0-9_-]+)(?:\/(scan|drinks|remove|tip|raise|close|ask|card|order|pour|qr))?$/.exec(path);
    if (tabRoute) {
      const [, id, action] = tabRoute;
      if (method === 'GET' && !action) return { data: service.getTab(actor, id) };
      if (method === 'GET' && action === 'qr') {
        if (actor.role !== 'customer') throw fail(403, 'FORBIDDEN', 'A tab code belongs to the guest.');
        const tab = service.getTab(actor, id);
        if (!tab.claimToken) throw fail(409, 'QR_UNAVAILABLE', 'This tab is not open.');
        const page = /^https?:$/.test(globalThis.location?.protocol ?? '') ? `${location.origin}${location.pathname}` : null;
        const text = page ? `${page}#tab=${tab.id}.${tab.claimToken}.${actor.venueId}` : `rounds:tab:${tab.id}:${tab.claimToken}`;
        return { svg: await QRCode.toString(text, { type: 'svg', margin: 4, errorCorrectionLevel: 'Q' }) };
      }
      if (method === 'POST' && action && action !== 'qr') return { data: await service[tabActions[action]](actor, id, body) };
    }
    const match = /^\/api\/orders\/([a-zA-Z0-9_-]+)(?:\/(scan|claim|prepare|serve|transfer|cancel|refund|confirm|issue|resume|unserve|remake|dispute|events|qr))?$/.exec(path);
    if (match) {
      const [, id, action] = match;
      if (method === 'GET' && !action) return { data: service.getOrder(actor, id) };
      if (method === 'GET' && action === 'events') return { data: service.orderEvents(actor, id) };
      if (method === 'GET' && action === 'qr') {
        if (actor.role !== 'customer') throw fail(403, 'FORBIDDEN', 'Pickup codes belong to the customer.');
        const order = service.getOrder(actor, id);
        if (!order.claimToken) throw fail(409, 'QR_UNAVAILABLE', 'This pickup code is no longer available.');
        // Same shape as the server: a link back to this page where the page has a web address, the plain claim text otherwise.
        const page = /^https?:$/.test(globalThis.location?.protocol ?? '') ? `${location.origin}${location.pathname}` : null;
        const text = page ? `${page}#claim=${order.id}.${order.claimToken}.${actor.venueId}` : `rounds:claim:${order.id}:${order.claimToken}`;
        return { svg: await QRCode.toString(text, { type: 'svg', margin: 4, errorCorrectionLevel: 'Q' }) };
      }
      if (method === 'POST' && action && !['qr', 'events'].includes(action)) return { data: await service[orderActions[action]](actor, id, body) };
    }
    throw fail(404, 'NOT_FOUND', 'That endpoint does not exist.');
  }

  // Same response shapes as the HTTP server, so the unchanged app code reads them.
  async function handle(method, path, token, rawBody) {
    try {
      let body = {};
      // Same order as the server: an unknown session is refused before the body is read.
      if (method === 'POST' && !['/api/session', '/api/client-errors'].includes(path) && !sessions.get(token)) throw fail(401, 'SESSION_REQUIRED', 'Your local session has expired. Reopen this workspace.');
      if (method === 'POST') {
        try { body = JSON.parse(rawBody ?? ''); } catch { throw fail(400, 'INVALID_JSON', 'Request contains invalid JSON.'); }
        if (!body || Array.isArray(body) || typeof body !== 'object') throw fail(400, 'INVALID_BODY', 'Request must be an object.');
      } else if (method !== 'GET') throw fail(405, 'METHOD_DENIED', 'This method is not supported.');
      const result = await route(method, path, token, body);
      if (result.svg) return new Response(result.svg, { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
      return json(result.status ?? 200, { data: result.data });
    } catch (error) {
      const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      // As on the server: an unexpected failure gets an id, logged here and given to the app, whose own report then carries it.
      const requestId = status === 500 ? Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, '0')).join('') : null;
      if (status === 500) console.error(`SERVER ERROR ${JSON.stringify(serverError({ requestId, method, path, world: 'demo', error }))}`);
      return json(status, { error: { code: status === 500 ? 'INTERNAL_ERROR' : error.code, message: status === 500 ? 'Rounds could not complete that request. Existing records are preserved; refresh to check the outcome.' : error.message,
        ...(requestId && { requestId }) } });
    }
  }
  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

  return { service, sessions, toast, handle };
}
