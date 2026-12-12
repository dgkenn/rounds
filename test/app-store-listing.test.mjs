// The App Store listing kept in ios-app/store, and the command that sends it to App Store Connect
// (`node ios-app/scripts/asc.mjs listing`). Apple's API is replaced by a stand-in on this machine, with a throwaway key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { pngInfo, readListing } from '../ios-app/scripts/store-listing.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const store = join(root, 'ios-app/store');

test('the listing in the repository fits Apple\'s limits and matches the app\'s version', async () => {
  const { listing, description, notes, screenshots, problems } = readListing(store);
  assert.deepEqual(problems, []);
  const project = await readFile(join(root, 'ios-app/ios/App/App.xcodeproj/project.pbxproj'), 'utf8');
  const versions = new Set([...project.matchAll(/MARKETING_VERSION = ([\d.]+);/g)].map((match) => match[1]));
  assert.deepEqual([...versions], [listing.version], 'listing.json names the version the app is built as');
  assert.equal(listing.ageRating.alcoholTobaccoOrDrugUseOrReferences, 'FREQUENT_OR_INTENSE', 'an app for ordering alcohol says so');
  assert.match(description, /aged 21 and over/);
  assert.match(notes, /Try demo mode/, 'the reviewer is told how to get in without an account');
  assert.doesNotMatch(notes, /@|\+?\d[\d ()-]{8,}\d/, 'no email address or phone number in the repository\'s reviewer notes');
  assert.equal(screenshots.length, 1);
  assert.equal(screenshots[0].displayType, 'APP_IPHONE_67');
  assert.equal(screenshots[0].files.length, 5);
  for (const file of screenshots[0].files) assert.deepEqual(pngInfo(file.bytes), { width: 1320, height: 2868, alpha: false }, file.name);
});

// A tiny valid PNG header (one pixel's worth of data is enough for these checks), with or without alpha.
function png(width, height, colorType = 2) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
    return Buffer.concat([size, body, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = colorType;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc(4))), chunk('IEND', Buffer.alloc(0))]);
}

test('a listing that breaks Apple\'s rules is refused before anything is sent', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rounds-listing-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await cp(store, directory, { recursive: true });
  const listing = JSON.parse(await readFile(join(directory, 'listing.json'), 'utf8'));
  await writeFile(join(directory, 'listing.json'), JSON.stringify({ ...listing, subtitle: 'A subtitle that runs well past thirty characters', keywords: 'bar, drinks', supportUrl: 'http://example.com' }));
  await writeFile(join(directory, 'description.txt'), 'Try the demo of our bar ordering app today.');
  await writeFile(join(directory, 'review-notes.txt'), 'Sign in with password: hunter2 to see the bartender side.');
  await writeFile(join(directory, 'screenshots/iphone-6.9/1-menu.png'), png(1320, 2868, 6));
  await writeFile(join(directory, 'screenshots/iphone-6.9/2-checkout.png'), png(1170, 2532));
  const { problems } = readListing(directory);
  for (const expected of [/subtitle must be 1 to 30 characters/, /commas with no spaces/, /supportUrl must be an https address/, /says "demo"/, /must not hold a password/,
    /1-menu\.png has an alpha channel/, /2-checkout\.png is 1170 x 2532/]) {
    assert.ok(problems.some((problem) => expected.test(problem)), `${expected} in ${JSON.stringify(problems)}`);
  }
});

test('a refused age rating names every answer Apple asked for, and the rest of the listing is still saved', async (t) => {
  const apple = await fakeAppStoreConnect();
  const directory = await mkdtemp(join(tmpdir(), 'rounds-asc-'));
  t.after(async () => { await apple.close(); await rm(directory, { recursive: true, force: true }); });
  await cp(store, join(directory, 'store'), { recursive: true });
  const listing = JSON.parse(await readFile(join(directory, 'store/listing.json'), 'utf8'));
  const { socialMedia, advertising, messagingAndChat, healthOrWellnessTopics, ...ageRating } = listing.ageRating;
  await writeFile(join(directory, 'store/listing.json'), JSON.stringify({ ...listing, ageRating }));
  const keyPath = join(directory, 'AuthKey.p8');
  await writeFile(keyPath, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const result = await new Promise((resolve) => execFile(process.execPath, [join(root, 'ios-app/scripts/asc.mjs'), 'listing', 'com.roundsdrinks.app', join(directory, 'store')], {
    env: { PATH: process.env.PATH, ASC_KEY_ID: 'ABCDEFGHIJ', ASC_ISSUER_ID: '12345678-1234-1234-1234-123456789abc', ASC_KEY_PATH: keyPath, ASC_API_URL: apple.address, ASC_POLL_MS: '5' }
  }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr })));
  assert.equal(result.code, 1);
  assert.match(result.output, /Apple named these answers: socialMedia, advertising, messagingAndChat, healthOrWellnessTopics\./);
  assert.equal(apple.state.page.attributes.keywords, listing.keywords, 'the text is saved all the same');
  assert.equal(apple.state.shots.length, 5, 'and so are the screenshots');
  assert.match(result.output, /1 part of the listing could not be saved/);
});

// A stand-in for the parts of App Store Connect the listing command uses.
async function fakeAppStoreConnect() {
  const requests = [];
  const uploads = new Map();
  const state = {
    version: { type: 'appStoreVersions', id: 'ver1', attributes: { versionString: '0.9', appVersionState: 'PREPARE_FOR_SUBMISSION' } },
    page: { type: 'appStoreVersionLocalizations', id: 'loc1', attributes: { locale: 'en-US' } },
    info: { type: 'appInfos', id: 'info1', attributes: { state: 'PREPARE_FOR_SUBMISSION' }, relationships: {} },
    infoPage: { type: 'appInfoLocalizations', id: 'infoloc1', attributes: { locale: 'en-US', name: 'Rounds' } },
    rating: { type: 'ageRatingDeclarations', id: 'age1', attributes: {} },
    review: null, sets: [], shots: []
  };
  let address = '';
  const routes = [
    ['GET', /^\/v1\/apps$/, () => [{ type: 'apps', id: 'app1', attributes: { bundleId: 'com.roundsdrinks.app' } }]],
    ['GET', /^\/v1\/apps\/app1\/appStoreVersions$/, () => [state.version]],
    ['PATCH', /^\/v1\/appStoreVersions\/ver1$/, (_, data) => Object.assign(state.version.attributes, data.attributes) && state.version],
    ['GET', /^\/v1\/appStoreVersions\/ver1\/appStoreVersionLocalizations$/, () => [state.page]],
    ['PATCH', /^\/v1\/appStoreVersionLocalizations\/loc1$/, (_, data) => Object.assign(state.page.attributes, data.attributes) && state.page],
    ['GET', /^\/v1\/apps\/app1\/appInfos$/, () => [state.info]],
    ['PATCH', /^\/v1\/appInfos\/info1$/, (_, data) => Object.assign(state.info.relationships, data.relationships) && state.info],
    ['GET', /^\/v1\/appInfos\/info1\/appInfoLocalizations$/, () => [state.infoPage]],
    ['PATCH', /^\/v1\/appInfoLocalizations\/infoloc1$/, (_, data) => Object.assign(state.infoPage.attributes, data.attributes) && state.infoPage],
    ['GET', /^\/v1\/appInfos\/info1\/ageRatingDeclaration$/, () => state.rating],
    ['PATCH', /^\/v1\/ageRatingDeclarations\/age1$/, (_, data) => {
      // Like Apple, ask for every answer in the one request and name the ones left out.
      const missing = ['alcoholTobaccoOrDrugUseOrReferences', 'gambling', 'socialMedia', 'advertising', 'messagingAndChat', 'healthOrWellnessTopics', 'userGeneratedContent'].filter((field) => !(field in data.attributes));
      if (missing.length) return { status: 409, errors: missing.map((field) => ({ detail: `You must provide a value for the attribute '${field}' with this request` })) };
      return Object.assign(state.rating.attributes, data.attributes) && state.rating;
    }],
    ['GET', /^\/v1\/appStoreVersions\/ver1\/appStoreReviewDetail$/, () => state.review ?? { status: 404, errors: [{ detail: 'There is no review detail.' }] }],
    ['POST', /^\/v1\/appStoreReviewDetails$/, (_, data) => (state.review = { type: 'appStoreReviewDetails', id: 'rev1', attributes: { ...data.attributes } })],
    ['PATCH', /^\/v1\/appStoreReviewDetails\/rev1$/, (_, data) => {
      // Like Apple, take a change only once the review contact is on file.
      const missing = ['contactFirstName', 'contactLastName', 'contactEmail', 'contactPhone'].filter((field) => !state.review.attributes[field] && !data.attributes[field]);
      if (missing.length) return { status: 409, errors: missing.map((field) => ({ detail: `You must provide a value for the attribute '${field}' with this request` })) };
      return Object.assign(state.review.attributes, data.attributes) && state.review;
    }],
    ['GET', /^\/v1\/appStoreVersionLocalizations\/loc1\/appScreenshotSets$/, () => state.sets],
    ['POST', /^\/v1\/appScreenshotSets$/, (_, data) => { const set = { type: 'appScreenshotSets', id: `set${state.sets.length + 1}`, attributes: data.attributes }; state.sets.push(set); return set; }],
    ['GET', /^\/v1\/appScreenshotSets\/set1\/appScreenshots$/, () => state.shots],
    ['POST', /^\/v1\/appScreenshots$/, (_, data) => {
      const id = `shot${requests.length}`;
      const half = Math.ceil(data.attributes.fileSize / 2);
      const shot = { type: 'appScreenshots', id, attributes: { ...data.attributes, assetDeliveryState: { state: 'AWAITING_UPLOAD' },
        // Two parts, as Apple does for larger files.
        uploadOperations: [{ method: 'PUT', url: `${address}/upload/${id}/0`, offset: 0, length: half, requestHeaders: [{ name: 'Content-Type', value: 'image/png' }] },
          { method: 'PUT', url: `${address}/upload/${id}/1`, offset: half, length: data.attributes.fileSize - half, requestHeaders: [{ name: 'Content-Type', value: 'image/png' }] }] } };
      state.shots.push(shot);
      return shot;
    }],
    ['PATCH', /^\/v1\/appScreenshots\/(shot\d+)$/, (match, data) => {
      const shot = state.shots.find((row) => row.id === match[1]);
      Object.assign(shot.attributes, data.attributes, { assetDeliveryState: { state: 'COMPLETE' } });
      return shot;
    }],
    ['DELETE', /^\/v1\/appScreenshots\/(shot\d+)$/, (match) => { state.shots = state.shots.filter((row) => row.id !== match[1]); return { status: 204 }; }],
    ['PATCH', /^\/v1\/appScreenshotSets\/set1\/relationships\/appScreenshots$/, (_, data) => { state.order = data.map((row) => row.id); return { status: 204 }; }]
  ];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const path = new URL(request.url, 'http://local').pathname;
    const upload = path.match(/^\/upload\/(shot\d+)\/(\d)$/);
    if (upload && request.method === 'PUT') {
      uploads.set(upload[1], Buffer.concat([uploads.get(upload[1]) ?? Buffer.alloc(0), body]));
      requests.push({ method: 'PUT', path, authorization: request.headers.authorization ?? '' });
      return response.writeHead(200).end();
    }
    const data = body.length ? JSON.parse(body.toString('utf8')).data : undefined;
    requests.push({ method: request.method, path, data, authorization: request.headers.authorization ?? '' });
    const route = routes.find(([method, pattern]) => method === request.method && pattern.test(path));
    const result = route ? route[2](path.match(route[1]), data) : { status: 404, errors: [{ detail: `The stand-in has no ${request.method} ${path}.` }] };
    if (result?.status) return response.writeHead(result.status, { 'Content-Type': 'application/json' }).end(result.errors ? JSON.stringify({ errors: result.errors }) : '');
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: result }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  address = `http://127.0.0.1:${server.address().port}`;
  return { address, requests, uploads, state, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('the listing command fills in the draft version, uploads the screenshots once, and never submits', async (t) => {
  const apple = await fakeAppStoreConnect();
  const directory = await mkdtemp(join(tmpdir(), 'rounds-asc-'));
  t.after(async () => { await apple.close(); await rm(directory, { recursive: true, force: true }); });
  const keyPath = join(directory, 'AuthKey.p8');
  await writeFile(keyPath, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
  const run = () => new Promise((resolve) => execFile(process.execPath, [join(root, 'ios-app/scripts/asc.mjs'), 'listing', 'com.roundsdrinks.app'], {
    env: { PATH: process.env.PATH, ASC_KEY_ID: 'ABCDEFGHIJ', ASC_ISSUER_ID: '12345678-1234-1234-1234-123456789abc', ASC_KEY_PATH: keyPath, ASC_API_URL: apple.address, ASC_POLL_MS: '5' }
  }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr })));

  const first = await run();
  assert.equal(first.code, 0, first.output);
  const { listing, description, notes, screenshots } = readListing(store);
  const { state } = apple;
  assert.equal(state.version.attributes.versionString, listing.version);
  assert.equal(state.version.attributes.copyright, listing.copyright);
  assert.equal(state.page.attributes.description, description);
  assert.equal(state.page.attributes.keywords, listing.keywords);
  assert.equal(state.page.attributes.supportUrl, listing.supportUrl);
  assert.equal(state.infoPage.attributes.subtitle, listing.subtitle);
  assert.equal(state.infoPage.attributes.privacyPolicyUrl, listing.privacyPolicyUrl);
  assert.equal(state.infoPage.attributes.name, 'Rounds', 'the name chosen in App Store Connect is left alone');
  assert.deepEqual(state.info.relationships.primaryCategory, { data: { type: 'appCategories', id: 'FOOD_AND_DRINK' } });
  assert.equal(state.rating.attributes.alcoholTobaccoOrDrugUseOrReferences, 'FREQUENT_OR_INTENSE');
  assert.equal(state.rating.attributes.socialMedia, false);
  assert.deepEqual(state.review.attributes, { notes }, 'only the notes are sent: no contact person, no sign-in');

  // The screenshots arrive whole, in order, each with its checksum.
  const files = screenshots[0].files;
  assert.deepEqual(state.shots.map((shot) => shot.attributes.fileName), files.map((file) => file.name));
  assert.deepEqual(state.order, state.shots.map((shot) => shot.id));
  for (const [index, shot] of state.shots.entries()) {
    assert.equal(shot.attributes.sourceFileChecksum, files[index].checksum);
    assert.equal(createHash('md5').update(apple.uploads.get(shot.id)).digest('hex'), files[index].checksum, `${files[index].name} uploaded byte for byte`);
  }

  // Every call to the API is signed; the picture uploads (pre-signed addresses) carry no token.
  for (const request of apple.requests) {
    if (request.path.startsWith('/upload/')) assert.equal(request.authorization, '', 'no token on a picture upload');
    else assert.match(request.authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  }
  assert.ok(!apple.requests.some((request) => /submission|reviewSubmission|builds|pricing/i.test(request.path)), 'nothing is submitted, and no build or price is touched');
  assert.ok(!first.output.includes(await readFile(keyPath, 'utf8')), 'the key is never printed');

  // A second run changes nothing it does not need to: the same pictures are not uploaded again.
  const before = apple.requests.length;
  const second = await run();
  assert.equal(second.code, 0, second.output);
  const again = apple.requests.slice(before);
  assert.ok(!again.some((request) => /appScreenshots/.test(request.path) && request.method !== 'GET'), 'screenshots are left as they are');
  assert.ok(!again.some((request) => request.path.startsWith('/upload/')));
  assert.match(second.output, /screenshots are already up to date \(5\)/);
  assert.deepEqual(state.review.attributes, { notes });
  assert.ok(!again.some((request) => /appStoreReviewDetails/.test(request.path) && request.method !== 'GET'), 'unchanged notes are not sent again');

  // Changed notes: Apple wants the review contact first, which only the owner enters. Said plainly, not a failed run.
  const changed = join(directory, 'store');
  await cp(store, changed, { recursive: true });
  await writeFile(join(changed, 'review-notes.txt'), `${notes}\n\nOne more line for the reviewer.`);
  const edit = () => new Promise((resolve) => execFile(process.execPath, [join(root, 'ios-app/scripts/asc.mjs'), 'listing', 'com.roundsdrinks.app', changed], {
    env: { PATH: process.env.PATH, ASC_KEY_ID: 'ABCDEFGHIJ', ASC_ISSUER_ID: '12345678-1234-1234-1234-123456789abc', ASC_KEY_PATH: keyPath, ASC_API_URL: apple.address, ASC_POLL_MS: '5' }
  }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr })));
  const waiting = await edit();
  assert.equal(waiting.code, 0, waiting.output);
  assert.match(waiting.output, /::warning title=App Store listing::The reviewer notes changed but Apple will not take the change until the review contact is filled in/);
  assert.equal(state.review.attributes.notes, notes, 'the earlier notes stay');
  // Once the owner has entered the contact in App Store Connect, the change goes through and the contact is untouched.
  Object.assign(state.review.attributes, { contactFirstName: 'Pat', contactLastName: 'Owner', contactEmail: 'owner@example.com', contactPhone: '+1 555 0100' });
  const sent = apple.requests.length;
  const updated = await edit();
  assert.equal(updated.code, 0, updated.output);
  assert.match(state.review.attributes.notes, /One more line for the reviewer\.$/);
  assert.equal(state.review.attributes.contactEmail, 'owner@example.com');
  assert.deepEqual(Object.keys(apple.requests.slice(sent).find((request) => request.method === 'PATCH' && /appStoreReviewDetails/.test(request.path)).data.attributes), ['notes'], 'only the notes are ever sent');

  // A version Apple already holds is left alone.
  state.version.attributes.appVersionState = 'WAITING_FOR_REVIEW';
  const mark = apple.requests.length;
  const held = await run();
  assert.equal(held.code, 1);
  assert.match(held.output, /is with Apple \(WAITING_FOR_REVIEW\), so the listing was left as it is/);
  assert.ok(apple.requests.slice(mark).every((request) => request.method === 'GET'), 'nothing is written while Apple holds the version');
});

test('the API address can only be redirected to this machine', async () => {
  const source = await readFile(join(root, 'ios-app/scripts/asc.mjs'), 'utf8');
  const pattern = source.match(/const host = (\/.+?\/)\.test\(process\.env\.ASC_API_URL/);
  assert.ok(pattern, 'the override is checked against a pattern');
  const allowed = new RegExp(pattern[1].slice(1, -1));
  assert.ok(allowed.test('http://127.0.0.1:8123'));
  for (const elsewhere of ['https://evil.example', 'http://127.0.0.1:8123.evil.example', 'http://127.0.0.1:8123/@evil.example', 'http://localhost:8123']) assert.ok(!allowed.test(elsewhere), elsewhere);
});
