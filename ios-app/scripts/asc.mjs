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
//   node scripts/asc.mjs listing <bundle id> [store folder]
//                                                   Fills in the App Store page from ios-app/store (store-listing.mjs): the
//                                                   version's text, subtitle, privacy address, categories, age rating answers,
//                                                   reviewer notes and screenshots. It only edits a version that has not been
//                                                   sent to Apple, and never submits one: choosing the build, the App Privacy
//                                                   answers, the review contact and Submit stay with the account owner.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';
import { fileURLToPath } from 'node:url';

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

// Apple's API. A test may point this at a stand-in on this machine; any other address is ignored, so the token
// can never be sent elsewhere.
const host = /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(process.env.ASC_API_URL ?? '') ? process.env.ASC_API_URL : 'https://api.appstoreconnect.apple.com';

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
  const response = await fetch(`${host}${path}`, { headers: { Authorization: `Bearer ${token}` } });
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
    const response = await fetch(`${host}/v1/bundleIdCapabilities`, {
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
  const post = async (path, data) => fetch(`${host}${path}`, {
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
} else if (command === 'listing') {
  const { readListing } = await import('./store-listing.mjs');
  const { listing, description, notes, screenshots, problems } = readListing(process.argv[4] ?? fileURLToPath(new URL('../store', import.meta.url)));
  if (problems.length) stop(`The listing in ios-app/store needs fixing: ${problems.slice(0, 4).join(' ')}`);

  // One call to Apple. Never stops the run: each part of the listing reports its own failure and the rest goes on.
  const api = async (method, path, data) => {
    const response = await fetch(`${host}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify({ data }) });
    if (response.status === 401) stop('Apple refused the API key. It must be a Team Key with App Manager access that has not been revoked.');
    let body = null;
    try { body = await response.json(); } catch { /* No body (204). */ }
    const said = response.ok ? '' : body?.errors?.map((error) => error.detail ?? error.title).join(' ') || 'no detail';
    // Fields Apple names in its refusal (it asks for every age rating answer at once, and lists the ones left out).
    return { ok: response.ok, status: response.status, data: body?.data ?? null, detail: said.slice(0, 300), fields: [...new Set([...said.matchAll(/attribute '(\w+)'/g)].map((match) => match[1]))] };
  };
  let failures = 0;
  const failed = (what, result) => { failures += 1; console.log(`::error title=App Store listing::${what}: not saved (${result.status}: ${result.detail})`); };
  const done = (what) => console.log(`::notice title=App Store listing::${what}`);
  const ref = (type, id) => ({ data: { type, id } });

  const apps = await get(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=5`);
  const app = apps.data.find((row) => row.attributes.bundleId === bundleId);
  if (!app) stop(`App Store Connect has no app for ${bundleId}. Create it under Apps, then New App.`);

  // The version being prepared. One that Apple already holds (in review, or on sale) is left alone.
  const state = (row) => row.attributes.appVersionState ?? row.attributes.appStoreState;
  const open = new Set(['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY']);
  const withApple = new Set(['READY_FOR_REVIEW', 'WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_APPLE_RELEASE', 'PENDING_DEVELOPER_RELEASE', 'PROCESSING_FOR_APP_STORE', 'PROCESSING_FOR_DISTRIBUTION', 'ACCEPTED']);
  const versions = await get(`/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=20`);
  let version = versions.data.find((row) => open.has(state(row)));
  if (!version) {
    const held = versions.data.find((row) => withApple.has(state(row)));
    if (held) stop(`Version ${held.attributes.versionString} is with Apple (${state(held)}), so the listing was left as it is.`);
    const made = await api('POST', '/v1/appStoreVersions', { type: 'appStoreVersions', attributes: { platform: 'IOS', versionString: listing.version }, relationships: { app: ref('apps', app.id) } });
    if (!made.ok) stop(`Could not start version ${listing.version} (${made.status}: ${made.detail}).`);
    version = made.data;
  }
  const versionFields = { ...(version.attributes.versionString === listing.version ? {} : { versionString: listing.version }), ...(listing.copyright ? { copyright: listing.copyright } : {}) };
  if (Object.keys(versionFields).length) {
    const saved = await api('PATCH', `/v1/appStoreVersions/${version.id}`, { type: 'appStoreVersions', id: version.id, attributes: versionFields });
    if (!saved.ok) failed('The version number and copyright line', saved);
  }

  // The page's text for this language.
  const words = { description, keywords: listing.keywords, promotionalText: listing.promotionalText, supportUrl: listing.supportUrl, marketingUrl: listing.marketingUrl };
  const pages = await get(`/v1/appStoreVersions/${version.id}/appStoreVersionLocalizations?limit=50`);
  let page = pages.data.find((row) => row.attributes.locale === listing.locale);
  const pageSaved = page
    ? await api('PATCH', `/v1/appStoreVersionLocalizations/${page.id}`, { type: 'appStoreVersionLocalizations', id: page.id, attributes: words })
    : await api('POST', '/v1/appStoreVersionLocalizations', { type: 'appStoreVersionLocalizations', attributes: { locale: listing.locale, ...words }, relationships: { appStoreVersion: ref('appStoreVersions', version.id) } });
  if (pageSaved.ok) { page = pageSaved.data ?? page; done(`Description, keywords, promotional text and addresses saved for version ${listing.version} (${listing.locale}).`); } else failed('The description and keywords', pageSaved);

  // App-wide details: subtitle, privacy address, categories and the age rating answers.
  const infos = await get(`/v1/apps/${app.id}/appInfos?limit=10`);
  const live = new Set(['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE', 'REPLACED_WITH_NEW_INFO', 'REPLACED_WITH_NEW_VERSION']);
  const info = infos.data.find((row) => !live.has(row.attributes.state ?? row.attributes.appStoreState)) ?? infos.data[0];
  if (!info) { failures += 1; console.log('::error title=App Store listing::The app has no editable app information.'); } else {
    const relationships = { primaryCategory: ref('appCategories', listing.primaryCategory), ...(listing.secondaryCategory ? { secondaryCategory: ref('appCategories', listing.secondaryCategory) } : {}) };
    const sorted = await api('PATCH', `/v1/appInfos/${info.id}`, { type: 'appInfos', id: info.id, relationships });
    if (sorted.ok) done(`Categories saved: ${[listing.primaryCategory, listing.secondaryCategory].filter(Boolean).join(', ')}.`); else failed('The categories', sorted);

    const names = { subtitle: listing.subtitle, privacyPolicyUrl: listing.privacyPolicyUrl, ...(listing.name ? { name: listing.name } : {}) };
    const infoPages = await get(`/v1/appInfos/${info.id}/appInfoLocalizations?limit=50`);
    const infoPage = infoPages.data.find((row) => row.attributes.locale === listing.locale);
    const named = infoPage
      ? await api('PATCH', `/v1/appInfoLocalizations/${infoPage.id}`, { type: 'appInfoLocalizations', id: infoPage.id, attributes: names })
      : await api('POST', '/v1/appInfoLocalizations', { type: 'appInfoLocalizations', attributes: { locale: listing.locale, ...names }, relationships: { appInfo: ref('appInfos', info.id) } });
    if (named.ok) done('Subtitle and privacy policy address saved.'); else failed('The subtitle and privacy policy address', named);

    const rating = await api('GET', `/v1/appInfos/${info.id}/ageRatingDeclaration`);
    if (!rating.ok || !rating.data) failed('The age rating answers', rating); else {
      // Apple wants every question answered in the one request, and names any it found missing or did not expect.
      const answered = await api('PATCH', `/v1/ageRatingDeclarations/${rating.data.id}`, { type: 'ageRatingDeclarations', id: rating.data.id, attributes: listing.ageRating ?? {} });
      if (answered.ok) done('Age rating answers saved (alcohol references: frequent or intense).');
      else failed('The age rating answers', answered.fields.length ? { status: answered.status, detail: `Apple named these answers: ${answered.fields.join(', ')}. Add or correct them under ageRating in ios-app/store/listing.json` } : answered);
    }
  }

  // Notes for Apple's reviewer. The contact person and any sign-in for a test account are entered by the account owner.
  const review = await api('GET', `/v1/appStoreVersions/${version.id}/appStoreReviewDetail`);
  const plain = (text) => String(text ?? '').replace(/\r\n/g, '\n').trim();
  if (review.ok && review.data && plain(review.data.attributes?.notes) === plain(notes)) done('Reviewer notes are already up to date.');
  else {
    const reviewSaved = review.ok && review.data
      ? await api('PATCH', `/v1/appStoreReviewDetails/${review.data.id}`, { type: 'appStoreReviewDetails', id: review.data.id, attributes: { notes } })
      : await api('POST', '/v1/appStoreReviewDetails', { type: 'appStoreReviewDetails', attributes: { notes }, relationships: { appStoreVersion: ref('appStoreVersions', version.id) } });
    if (reviewSaved.ok) done('Reviewer notes saved. The review contact is still yours to enter.');
    // Apple takes a change to existing notes only once the review contact is filled in, and that is the owner's to enter.
    else if (reviewSaved.fields.some((field) => field.startsWith('contact'))) console.log('::warning title=App Store listing::The reviewer notes changed but Apple will not take the change until the review contact is filled in. Enter your name, phone and email under App Review Information in App Store Connect, then run this again.');
    else failed('The reviewer notes', reviewSaved);
  }

  // Screenshots: a set is replaced only when its pictures differ from the ones in the repository.
  if (page) {
    const sets = await get(`/v1/appStoreVersionLocalizations/${page.id}/appScreenshotSets?limit=50`);
    for (const { displayType, files } of screenshots) {
      let set = sets.data.find((row) => row.attributes.screenshotDisplayType === displayType);
      if (!set) {
        const made = await api('POST', '/v1/appScreenshotSets', { type: 'appScreenshotSets', attributes: { screenshotDisplayType: displayType }, relationships: { appStoreVersionLocalization: ref('appStoreVersionLocalizations', page.id) } });
        if (!made.ok) { failed(`The ${displayType} screenshots`, made); continue; }
        set = made.data;
      }
      const current = (await get(`/v1/appScreenshotSets/${set.id}/appScreenshots?limit=50`)).data;
      const same = current.length === files.length && current.every((row, index) => row.attributes.sourceFileChecksum === files[index].checksum
        && row.attributes.assetDeliveryState?.state !== 'FAILED');
      if (same) { done(`${displayType} screenshots are already up to date (${files.length}).`); continue; }
      let broken = false;
      for (const row of current) {
        const removed = await api('DELETE', `/v1/appScreenshots/${row.id}`);
        if (!removed.ok && removed.status !== 404) { failed(`Removing an old ${displayType} screenshot`, removed); broken = true; }
      }
      const order = [];
      for (const file of broken ? [] : files) {
        const reserved = await api('POST', '/v1/appScreenshots', { type: 'appScreenshots', attributes: { fileName: file.name, fileSize: file.bytes.length }, relationships: { appScreenshotSet: ref('appScreenshotSets', set.id) } });
        if (!reserved.ok) { failed(`Screenshot ${file.name}`, reserved); broken = true; break; }
        let sent = true;
        for (const part of reserved.data.attributes.uploadOperations ?? []) {
          const response = await fetch(part.url, { method: part.method, headers: Object.fromEntries((part.requestHeaders ?? []).map((header) => [header.name, header.value])),
            body: file.bytes.subarray(part.offset, part.offset + part.length) });
          if (!response.ok) { sent = false; failed(`Screenshot ${file.name}`, { status: response.status, detail: 'the picture upload was refused' }); break; }
        }
        const committed = sent && await api('PATCH', `/v1/appScreenshots/${reserved.data.id}`, { type: 'appScreenshots', id: reserved.data.id, attributes: { uploaded: true, sourceFileChecksum: file.checksum } });
        if (!sent || !committed.ok) { if (sent) failed(`Screenshot ${file.name}`, committed); broken = true; break; }
        order.push({ type: 'appScreenshots', id: reserved.data.id });
      }
      if (broken) continue;
      const placed = await api('PATCH', `/v1/appScreenshotSets/${set.id}/relationships/appScreenshots`, order);
      if (!placed.ok) console.log(`::warning title=App Store listing::The ${displayType} screenshots were uploaded but could not be put in order (${placed.status}: ${placed.detail}). Drag them into order on the version page.`);
      // Apple checks each picture after the upload; a refused one (wrong size, for example) is reported here.
      let refused = [];
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const after = (await get(`/v1/appScreenshotSets/${set.id}/appScreenshots?limit=50`)).data;
        refused = after.filter((row) => row.attributes.assetDeliveryState?.state === 'FAILED');
        if (refused.length || after.every((row) => row.attributes.assetDeliveryState?.state === 'COMPLETE')) break;
        await new Promise((resolve) => setTimeout(resolve, Number(process.env.ASC_POLL_MS ?? 5000)));
      }
      for (const row of refused) failed(`Screenshot ${row.attributes.fileName}`, { status: 'refused by Apple', detail: (row.attributes.assetDeliveryState.errors ?? []).map((error) => error.description ?? error.code).join(' ').slice(0, 300) || 'no detail' });
      if (!refused.length) done(`${files.length} ${displayType} screenshots uploaded.`);
    }
  }
  if (failures) stop(`${failures} part${failures === 1 ? '' : 's'} of the listing could not be saved; see the errors above. Nothing was submitted.`);
  console.log('::notice title=App Store listing::Listing saved as a draft. Still yours in App Store Connect: App Privacy answers, the review contact, pricing, choosing the build, and Submit.');
} else stop('Unknown command.');
