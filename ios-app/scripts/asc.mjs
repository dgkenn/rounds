// App Store Connect checks for the iPhone build (.github/workflows/ios.yml), using the team's API key from the
// environment: ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH (the .p8 file). Never prints the key or the token.
//   node scripts/asc.mjs team <bundle id>   prints the Team ID the bundle ID is registered under
//   node scripts/asc.mjs app <bundle id>    fails with a clear message if App Store Connect has no app for it
//   node scripts/asc.mjs capabilities <bundle id>   turns on Push Notifications and Associated Domains for the
//                                                   App ID when they are off (App.entitlements needs both)
import { readFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';

const [command, bundleId] = process.argv.slice(2);
const { ASC_KEY_PATH: keyPath } = process.env;
// A space or line break pasted into a secret makes Apple refuse the key, so both are trimmed (and named, never shown).
const keyId = process.env.ASC_KEY_ID?.trim();
const issuer = process.env.ASC_ISSUER_ID?.trim();
const stop = (message) => { console.log(`::error title=App Store Connect::${message}`); process.exit(1); };
if (!keyId || !issuer || !keyPath || !bundleId) stop('The App Store Connect key settings are missing.');
if (keyId !== process.env.ASC_KEY_ID || issuer !== process.env.ASC_ISSUER_ID) console.error('::warning title=App Store Connect::ASC_KEY_ID or ASC_ISSUER_ID has a space or line break around it; it was ignored.');
if (!/^[A-Z0-9]{10}$/.test(keyId)) stop('ASC_KEY_ID should be the 10-character Key ID (capital letters and digits), as in the file name AuthKey_XXXXXXXXXX.p8.');
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(issuer)) stop('ASC_ISSUER_ID should be the Issuer ID shown above the Team Keys list (8-4-4-4-12 letters and digits). Individual keys have no Issuer ID and do not work here.');

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const unsigned = `${b64({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${b64({ iss: issuer, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' })}`;
let token;
try {
  token = `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(readFileSync(keyPath, 'utf8')), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
} catch { stop('ASC_KEY_P8 is not a valid .p8 key. Paste the whole file, including its BEGIN and END lines.'); }

const reason = async (response) => {
  try { const body = await response.json(); return body.errors?.map((error) => error.detail ?? error.title).join(' ').slice(0, 300) || 'no detail'; } catch { return 'no detail'; }
};

async function get(path) {
  const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) stop('Apple refused the API key. It must be a Team Key from App Store Connect (Users and Access, Integrations, Team Keys), not a key from developer.apple.com Keys (Sign in with Apple and push keys do not work here). ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_P8 must all belong to that one key, and the key must not be revoked.');
  if (response.status === 403) stop('The API key is not allowed to do this. Give it the App Manager (or Admin) role.');
  // Apple's own explanation (it names the bad parameter or field; it never holds the key or the token).
  if (!response.ok) stop(`App Store Connect answered ${response.status} for ${path.split('?')[0]}: ${await reason(response)}`);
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
  const current = await get(`/v1/bundleIds/${match.id}/bundleIdCapabilities`);
  const on = new Set(current.data.map((row) => row.attributes.capabilityType));
  for (const [type, label] of [['PUSH_NOTIFICATIONS', 'Push Notifications'], ['ASSOCIATED_DOMAINS', 'Associated Domains']]) {
    if (on.has(type)) continue;
    const response = await fetch('https://api.appstoreconnect.apple.com/v1/bundleIdCapabilities', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { type: 'bundleIdCapabilities', attributes: { capabilityType: type }, relationships: { bundleId: { data: { type: 'bundleIds', id: match.id } } } } })
    });
    if (response.ok || response.status === 409) { console.log(`${label} turned on for ${bundleId}.`); continue; }
    stop(`Could not turn on ${label} for ${bundleId} (${response.status}: ${await reason(response)}). Tick it on the App ID in the developer portal (Identifiers), or give the API key Admin access.`);
  }
  console.log('Capabilities ready.');
} else stop('Unknown command.');
