import { toToastDate } from '../business-date.mjs';
import { ToastError } from './errors.mjs';

// Read-only Toast Standard API client. The only non-GET request is the client-credentials login.
// The token lives in a private field: never persisted, logged or returned.
const pageSize = 100;
const maxPages = 1000;
const guidPattern = /^[A-Za-z0-9-]{1,64}$/;

export class ToastClient {
  #clientId;
  #clientSecret;
  #restaurantGuid;
  #host;
  #fetch;
  #token = null;
  #expiresAt = 0;

  constructor({ clientId, clientSecret, restaurantGuid, host = 'https://ws-api.toasttab.com', fetchImpl = fetch }) {
    if (!clientId || !clientSecret || !restaurantGuid) throw new Error('Toast client credentials and restaurant GUID are required.');
    if (!guidPattern.test(restaurantGuid)) throw new Error('The Toast restaurant GUID is malformed.');
    const url = new URL(host);
    if (url.protocol !== 'https:' || url.pathname !== '/' || url.search) throw new Error('The Toast host must be an https origin.');
    this.#clientId = clientId;
    this.#clientSecret = clientSecret;
    this.#restaurantGuid = restaurantGuid;
    this.#host = url.origin;
    this.#fetch = fetchImpl;
  }

  toJSON() { return {}; }

  async #send(path, init) {
    let response;
    try {
      response = await this.#fetch(`${this.#host}${path}`, { ...init, signal: AbortSignal.timeout(12000), redirect: 'error' });
    } catch {
      throw new ToastError('outcome_unknown', 'Toast did not respond. Reads are safe to retry.');
    }
    return response;
  }

  #failure(response) {
    const status = response.status;
    if ([401, 403].includes(status)) return new ToastError('credentials', `Toast refused the credentials or scope (${status}).`);
    if (status === 429) {
      const retry = response.headers.get('retry-after');
      const seconds = Number(retry);
      return new ToastError('rate_limit', 'Toast rate limit reached.', retry && Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : null);
    }
    if (status >= 500) return new ToastError('outcome_unknown', `Toast is unavailable (${status}). Reads are safe to retry.`);
    return new ToastError('rejected', `Toast rejected the request (${status}).`);
  }

  async #body(response) {
    try { return await response.json(); } catch { throw new ToastError('schema', 'Toast returned an unreadable response.'); }
  }

  async #login() {
    const response = await this.#send('/authentication/v1/authentication/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: this.#clientId, clientSecret: this.#clientSecret, userAccessType: 'TOAST_MACHINE_CLIENT' }) });
    if (!response.ok) throw this.#failure(response);
    const body = await this.#body(response);
    const token = body?.token;
    if (typeof token?.accessToken !== 'string' || !Number.isFinite(token.expiresIn)) throw new ToastError('schema', 'Toast login returned no token.');
    this.#token = token.accessToken;
    // Refresh 60 seconds before Toast's stated expiry.
    this.#expiresAt = Date.now() + Math.max(0, token.expiresIn - 60) * 1000;
  }

  async #get(path, { allowForbidden = false } = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!this.#token || Date.now() >= this.#expiresAt) await this.#login();
      const response = await this.#send(path, { method: 'GET', headers: { Authorization: `Bearer ${this.#token}`,
        'Toast-Restaurant-External-ID': this.#restaurantGuid, Accept: 'application/json' } });
      if (response.status === 401 && attempt === 0) {
        this.#token = null; // Expired or revoked: log in once more, then give up.
        continue;
      }
      if (response.status === 403 && allowForbidden) return { forbidden: true };
      if (!response.ok) throw this.#failure(response);
      return { body: await this.#body(response), headers: response.headers };
    }
    throw new ToastError('credentials', 'Toast refused a freshly issued token.');
  }

  async menus() {
    const { body } = await this.#get('/menus/v2/menus');
    if (!body || typeof body !== 'object' || !Array.isArray(body.menus)) throw new ToastError('schema', 'Toast menus are missing.');
    return body;
  }

  async orders({ businessDate }) {
    const orders = [];
    const seen = new Set();
    // The end-of-pages signal is undocumented and Toast may cap pageSize, so stop only at an empty page.
    // Offset paging over a live night can repeat an order when a new one shifts the list: keep each GUID once.
    for (let page = 1; page <= maxPages; page += 1) {
      const { body } = await this.#get(`/orders/v2/ordersBulk?businessDate=${toToastDate(businessDate)}&page=${page}&pageSize=${pageSize}`);
      if (!Array.isArray(body)) throw new ToastError('schema', 'Toast orders are not a list.');
      if (!body.length) return orders;
      for (const order of body) {
        if (typeof order?.guid === 'string' && seen.has(order.guid)) continue;
        if (typeof order?.guid === 'string') seen.add(order.guid);
        orders.push(order);
      }
    }
    throw new ToastError('schema', 'Toast returned more order pages than expected.');
  }

  async restaurantConfig() {
    const result = await this.#get(`/restaurants/v1/restaurants/${this.#restaurantGuid}`, { allowForbidden: true });
    if (result.forbidden) return null;
    const general = result.body?.general;
    if (typeof general?.timeZone !== 'string' || !Number.isInteger(general.closeoutHour)) throw new ToastError('schema', 'Toast restaurant settings are missing.');
    return { timeZone: general.timeZone, closeoutHour: general.closeoutHour };
  }

  async otherPaymentTypes() {
    const types = [];
    let token = null;
    for (let page = 0; page < maxPages; page += 1) {
      const query = token ? `?pageToken=${encodeURIComponent(token)}` : '';
      const result = await this.#get(`/config/v2/alternatePaymentTypes${query}`, { allowForbidden: true });
      if (result.forbidden) return null;
      if (!Array.isArray(result.body)) throw new ToastError('schema', 'Toast payment types are not a list.');
      types.push(...result.body.filter((type) => typeof type?.guid === 'string').map((type) => ({ guid: type.guid, name: String(type.name ?? '') })));
      token = result.headers.get('toast-next-page-token');
      if (!token) return types;
    }
    throw new ToastError('schema', 'Toast returned more payment type pages than expected.');
  }
}
