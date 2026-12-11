// App Store Connect checks for the iPhone build (.github/workflows/ios.yml), using the team's API key from the
// environment: ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH (the .p8 file). Never prints the key or the token.
//   node scripts/asc.mjs team <bundle id>   prints the Team ID the bundle ID is registered under
//   node scripts/asc.mjs app <bundle id>    fails with a clear message if App Store Connect has no app for it
//   node scripts/asc.mjs capabilities <bundle id>   turns on Push Notifications and Associated Domains for the
//                                                   App ID when they are off (App.entitlements needs both)
//   node scripts/asc.mjs applepay <bundle id> <merchant id> [csr file]
//                                                   Apple Pay for the app (ios-app/plugins/rounds-pay): turns on Apple Pay for
//                                                   the App ID, adds the merchant ID if the team has none by that name, and,
//                                                   given Square's certificate signing request, makes the merchant ID's
//                                                   payment processing certificate once. Prints that certificate (public,
//                                                   no private key: Square holds it) as a notice, for uploading to Square.
//                                                   Linking the merchant ID to the App ID is a portal step: the API has no
//                                                   field for it (checked 2026-12-11).
import { readFileSync, writeFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';

const [command, bundleId] = process.argv.slice(2);
const { ASC_KEY_PATH: keyPath } = process.env;

// The .p8 as pasted into the secret: with or without its BEGIN and END lines, on one line, with "\n" typed out, with
// spaces or Windows line ends. Rebuilt from the key text alone; the key is never printed.
function readKey(text) {
  const body = String(text ?? '').replace(/\\n/g, '\n').replace(/-----(BEGIN|END)[A-Z ]*-----/g, '').replace(/\s+/g, '');
  if (!body) return { problem: 'ASC_KEY_P8 is empty.' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return { problem: 'ASC_KEY_P8 holds something other than key text. Open the AuthKey_XXXXXXXXXX.p8 file in a text editor and paste all of it.' };
  try {
    const key = createPrivateKey({ key: Buffer.from(body, 'base64'), format: 'der', type: 'pkcs8' });
    if (key.asymmetricKeyType !== 'ec') return { problem: 'ASC_KEY_P8 is a private key, but not an Apple .p8 key.' };
    return { key, pem: key.export({ format: 'pem', type: 'pkcs8' }) };
  } catch { return { problem: 'ASC_KEY_P8 is not a complete .p8 key (part of it is missing, or it is a different file). Paste the whole file, including its BEGIN and END lines.' }; }
}

// Writes the key from ASC_KEY_P8 to ASC_KEY_PATH as a clean .p8 that xcodebuild can read.
if (command === 'key') {
  const { pem, problem } = readKey(process.env.ASC_KEY_P8);
  if (problem) { console.log(`::error title=App Store Connect::${problem}`); process.exit(1); }
  writeFileSync(keyPath, pem, { mode: 0o600 });
  console.log('Key written.');
  process.exit(0);
}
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
const { key, problem } = readKey(readFileSync(keyPath, 'utf8'));
if (problem) stop(problem);
const token = `${unsigned}.${sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;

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
} else if (command === 'applepay') {
  const [merchantIdentifier, csrPath] = process.argv.slice(4);
  if (!/^merchant\.[a-z0-9][a-z0-9.-]{2,120}$/.test(merchantIdentifier ?? '')) stop('applepay needs a merchant ID such as merchant.com.example.app.');
  const post = async (path, data) => fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ data }) });
  const found = await get(`/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=5`);
  const bundle = found.data.find((row) => row.attributes.identifier === bundleId);
  if (!bundle) stop(`The bundle ID ${bundleId} is not registered. Add it in the developer portal under Identifiers.`);
  const capabilities = await get(`/v1/bundleIds/${bundle.id}/bundleIdCapabilities`);
  if (!capabilities.data.some((row) => row.attributes.capabilityType === 'APPLE_PAY')) {
    const response = await post('/v1/bundleIdCapabilities', { type: 'bundleIdCapabilities', attributes: { capabilityType: 'APPLE_PAY' },
      relationships: { bundleId: { data: { type: 'bundleIds', id: bundle.id } } } });
    if (!response.ok && response.status !== 409) stop(`Could not turn on Apple Pay for ${bundleId} (${response.status}: ${await reason(response)}). Tick Apple Pay Payment Processing on the App ID in the developer portal.`);
    console.log(`Apple Pay turned on for ${bundleId}.`);
  }
  const merchants = await get(`/v1/merchantIds?filter[identifier]=${encodeURIComponent(merchantIdentifier)}&limit=5`);
  let merchant = merchants.data.find((row) => row.attributes?.identifier === merchantIdentifier);
  if (!merchant) {
    const response = await post('/v1/merchantIds', { type: 'merchantIds', attributes: { identifier: merchantIdentifier, name: `Rounds ${merchantIdentifier.endsWith('.sandbox') ? 'sandbox' : 'app'}` } });
    if (!response.ok) stop(`Could not add the merchant ID ${merchantIdentifier} (${response.status}: ${await reason(response)}). Add it in the developer portal under Identifiers, Merchant IDs.`);
    merchant = (await response.json()).data;
    console.log(`Merchant ID ${merchantIdentifier} added.`);
  }
  // This endpoint takes no filter, so the Apple Pay (Square payment processing) certificate is picked out here.
  const certificates = await get(`/v1/merchantIds/${merchant.id}/certificates?limit=50`);
  let certificate = certificates.data.find((row) => row.attributes?.certificateType === 'APPLE_PAY' && row.attributes?.activated !== false) ?? null;
  if (!certificate && csrPath) {
    let csr = '';
    try { csr = readFileSync(csrPath, 'utf8'); } catch { /* No request from Square yet. */ }
    // Square's request as downloaded (PEM) or bare base64; Apple takes the base64 body.
    const body = csr.replace(/-----(BEGIN|END)[A-Z ]*-----/g, '').replace(/\s+/g, '');
    if (body) {
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) stop(`${csrPath} is not a certificate signing request. Save the file Square's Developer Console gives under Apple Pay as it is.`);
      const response = await post('/v1/certificates', { type: 'certificates', attributes: { certificateType: 'APPLE_PAY', csrContent: body },
        relationships: { merchantId: { data: { type: 'merchantIds', id: merchant.id } } } });
      if (!response.ok) stop(`Apple refused the Apple Pay certificate request (${response.status}: ${await reason(response)}).`);
      certificate = (await response.json()).data;
      console.log(`Apple Pay payment processing certificate made for ${merchantIdentifier}.`);
    }
  }
  if (certificate?.attributes?.certificateContent) {
    // Public certificate (DER, base64): upload it to Square's Developer Console, Apple Pay, as the .cer file.
    console.log(`::notice title=Apple Pay certificate ${merchantIdentifier}::${certificate.attributes.certificateContent}`);
  } else console.log(`::notice title=Apple Pay::${merchantIdentifier} has no payment processing certificate yet. Commit Square's certificate signing request as ios-app/applepay/square-sandbox.csr.`);
  console.log('Apple Pay setup checked.');
} else stop('Unknown command.');
