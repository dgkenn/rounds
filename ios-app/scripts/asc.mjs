// App Store Connect checks for the iPhone build (.github/workflows/ios.yml), using the team's API key from the
// environment: ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH (the .p8 file). Never prints the key or the token.
//   node scripts/asc.mjs team <bundle id>   prints the Team ID the bundle ID is registered under
//   node scripts/asc.mjs app <bundle id>    fails with a clear message if App Store Connect has no app for it
//   node scripts/asc.mjs capabilities <bundle id>   turns on Push Notifications and Associated Domains for the
//                                                   App ID when they are off (App.entitlements needs both)
import { readFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';

const [command, bundleId] = process.argv.slice(2);
const { ASC_KEY_ID: keyId, ASC_ISSUER_ID: issuer, ASC_KEY_PATH: keyPath } = process.env;
const stop = (message) => { console.log(`::error title=App Store Connect::${message}`); process.exit(1); };
if (!keyId || !issuer || !keyPath || !bundleId) stop('The App Store Connect key settings are missing.');

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const unsigned = `${b64({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${b64({ iss: issuer, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })}`;
let token;
try {
  token = `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(readFileSync(keyPath, 'utf8')), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
} catch { stop('ASC_KEY_P8 is not a valid .p8 key. Paste the whole file, including its BEGIN and END lines.'); }

async function get(path) {
  const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) stop('Apple refused the API key. Check ASC_KEY_ID and ASC_ISSUER_ID, and that the key is active.');
  if (response.status === 403) stop('The API key is not allowed to do this. Give it the App Manager (or Admin) role.');
  if (!response.ok) stop(`App Store Connect answered ${response.status} for ${path.split('?')[0]}.`);
  return response.json();
}

if (command === 'team') {
  const found = await get(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=5`);
  const match = found.data.find((row) => row.attributes.identifier === bundleId);
  if (!match) stop(`The bundle ID ${bundleId} is not registered. Add it in the developer portal under Identifiers.`);
  console.log(match.attributes.seedId);
} else if (command === 'app') {
  const found = await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=5`);
  if (!found.data.some((row) => row.attributes.bundleId === bundleId)) stop(`App Store Connect has no app for ${bundleId}. Create it under Apps, then New App.`);
  console.log('App record found.');
} else if (command === 'capabilities') {
  const found = await get(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=5`);
  const match = found.data.find((row) => row.attributes.identifier === bundleId);
  if (!match) stop(`The bundle ID ${bundleId} is not registered. Add it in the developer portal under Identifiers.`);
  const current = await get(`/v1/bundleIds/${match.id}/bundleIdCapabilities?limit=200`);
  const on = new Set(current.data.map((row) => row.attributes.capabilityType));
  for (const [type, label] of [['PUSH_NOTIFICATIONS', 'Push Notifications'], ['ASSOCIATED_DOMAINS', 'Associated Domains']]) {
    if (on.has(type)) continue;
    const response = await fetch('https://api.appstoreconnect.apple.com/v1/bundleIdCapabilities', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { type: 'bundleIdCapabilities', attributes: { capabilityType: type }, relationships: { bundleId: { data: { type: 'bundleIds', id: match.id } } } } })
    });
    if (response.ok || response.status === 409) { console.log(`${label} turned on for ${bundleId}.`); continue; }
    stop(`Could not turn on ${label} for ${bundleId} (${response.status}). Tick it on the App ID in the developer portal (Identifiers), or give the API key Admin access.`);
  }
  console.log('Capabilities ready.');
} else stop('Unknown command.');
