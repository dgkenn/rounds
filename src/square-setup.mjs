import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { SquareSandboxClient } from './square.mjs';

// One-time, loopback-only credential importer. Not a payment or production onboarding endpoint.
const origin = 'http://127.0.0.1:3001';
const csrf = randomBytes(24).toString('hex');
const nonce = randomBytes(16).toString('base64');
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Rounds · Square sandbox setup</title><style nonce="${nonce}">body{font:17px system-ui;background:#131511;color:#f4f5ed;max-width:620px;margin:60px auto;padding:20px}h1{font-size:32px}label{display:block;margin:24px 0 8px}input,button{font:inherit;padding:14px;box-sizing:border-box;width:100%;border-radius:8px;border:1px solid #59604b}button{margin-top:20px;background:#d6fc58;color:#151800;font-weight:bold;cursor:pointer}pre{white-space:pre-wrap}small{line-height:1.6;color:#b7c1ad}</style><h1>Connect Square sandbox</h1><p>This verifies the test merchant and location. It cannot enable live payments.</p><form id="setup" method="post" action="/connect"><label for="token">Sandbox access token</label><input id="token" name="token" type="password" autocomplete="off" required><label for="location">Location ID (optional if there is one)</label><input id="location" name="location" autocomplete="off"><button>Verify and save locally</button></form><pre id="result" role="status"></pre><small>The token is sent only to Square's sandbox API and saved in this project's git-ignored .env file. Close this setup server after use.</small><script nonce="${nonce}">document.querySelector('form').onsubmit=async event=>{event.preventDefault();const form=event.target;const button=form.querySelector('button');button.disabled=true;const result=document.querySelector('#result');try{const response=await fetch('/connect',{method:'POST',headers:{'Content-Type':'application/json','X-Setup-Token':'${csrf}'},body:JSON.stringify({token:form.token.value,locationId:form.location.value})});const data=await response.json();if(!response.ok)throw new Error(data.error);form.token.value='';result.textContent='Sandbox connected. No payments made. '+JSON.stringify(data,null,2);}catch(e){result.textContent=e.message;}finally{button.disabled=false;}};</script></html>`;
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
  if (req.headers.host !== '127.0.0.1:3001') { res.writeHead(403); return res.end(); }
  if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html); }
  if (req.method !== 'POST' || req.url !== '/connect' || req.headers.origin !== origin || req.headers['x-setup-token'] !== csrf || req.headers['content-type'] !== 'application/json') { res.writeHead(403); return res.end(); }
  try {
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 4096) throw new Error('Request too large.'); }
    const input = JSON.parse(body);
    if (typeof input.token !== 'string' || !/^[A-Za-z0-9_-]{40,300}$/.test(input.token)) throw new Error('Enter a valid sandbox token.');
    const api = new SquareSandboxClient({ accessToken: input.token, locationId: 'setup', merchantId: 'setup' });
    const response = await api.request('/v2/locations');
    const candidates = (response.locations ?? []).filter(location => location.status === 'ACTIVE' && location.currency === 'USD' && (!input.locationId || input.locationId === location.id));
    if (candidates.length !== 1) throw new Error('Choose one active USD sandbox location by its exact Location ID.');
    const location = candidates[0];
    const verified = await new SquareSandboxClient({ accessToken: input.token, locationId: location.id, merchantId: location.merchant_id }).verifyLocation();
    const values = { SQUARE_SANDBOX_ACCESS_TOKEN: input.token, SQUARE_SANDBOX_LOCATION_ID: verified.id, SQUARE_SANDBOX_MERCHANT_ID: verified.merchantId };
    if (!Object.values(values).every(value => /^[A-Za-z0-9_-]+$/.test(value))) throw new Error('Unexpected Square identifier.');
    await writeFile(fileURLToPath(new URL('../.env', import.meta.url)), Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ sandboxLocationVerified: true, location: verified, livePaymentsEnabled: false }));
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: error.code === 'EEXIST' ? 'A .env file already exists. It was preserved; review it locally before replacing credentials.' : error instanceof SyntaxError ? 'Invalid request.' : error.message }));
  }
});
server.requestTimeout = 15000;
server.listen(3001, '127.0.0.1', () => console.log(`Square sandbox setup: ${origin}`));
