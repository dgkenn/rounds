// Reads and checks the App Store listing kept in ios-app/store: listing.json, description.txt, review-notes.txt and
// the screenshots. Used by `node scripts/asc.mjs listing` (which sends it to App Store Connect) and by
// test/app-store-listing.test.mjs. Apple's limits are checked here so a mistake fails before anything is sent.
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

// Screenshot sizes App Store Connect accepts for each display type used here (portrait or landscape).
const sizes = { APP_IPHONE_67: [[1320, 2868], [1290, 2796], [1260, 2736]], APP_IPHONE_65: [[1284, 2778], [1242, 2688]] };
const categories = /^[A-Z][A-Z_]{2,40}$/;
const web = /^https:\/\/[a-z0-9.-]+(\/[^\s]*)?$/;

// Width, height and whether the picture has an alpha channel, from a PNG's first chunk.
export function pngInfo(bytes) {
  if (bytes.length < 26 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha: bytes[25] === 4 || bytes[25] === 6 };
}

export function readListing(directory) {
  const problems = [];
  const text = (name) => { try { return readFileSync(join(directory, name), 'utf8').trim(); } catch { problems.push(`${name} is missing.`); return ''; } };
  let listing = {};
  try { listing = JSON.parse(text('listing.json') || '{}'); } catch { problems.push('listing.json is not valid JSON.'); }
  const description = text('description.txt');
  const notes = text('review-notes.txt');

  const length = (label, value, most, least = 1) => {
    const size = [...String(value ?? '')].length;
    if (size < least || size > most) problems.push(`${label} must be ${least} to ${most} characters; it is ${size}.`);
  };
  if (!/^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(listing.locale ?? '')) problems.push('listing.json needs a locale such as en-US.');
  if (!/^\d+(\.\d+){0,2}$/.test(listing.version ?? '')) problems.push('listing.json needs a version such as 1.0.');
  if (listing.name !== undefined) length('The name', listing.name, 30, 2);
  length('The subtitle', listing.subtitle, 30);
  length('The promotional text', listing.promotionalText, 170);
  length('The keywords', listing.keywords, 100);
  if (/,\s|\s,/.test(listing.keywords ?? '')) problems.push('Keywords are separated by commas with no spaces.');
  length('The description', description, 4000, 10);
  length('The reviewer notes', notes, 4000, 10);
  if (listing.copyright !== undefined) length('The copyright line', listing.copyright, 200);
  for (const field of ['supportUrl', 'marketingUrl', 'privacyPolicyUrl']) if (!web.test(listing[field] ?? '')) problems.push(`${field} must be an https address.`);
  for (const field of ['primaryCategory', 'secondaryCategory']) {
    if (listing[field] !== undefined && !categories.test(listing[field])) problems.push(`${field} must be an App Store category ID such as FOOD_AND_DRINK.`);
  }
  if (!listing.primaryCategory) problems.push('listing.json needs a primaryCategory.');
  // What the public reads must not call the app a demo, a test or a beta (App Review guideline 2.2).
  const shown = [listing.name, listing.subtitle, listing.promotionalText, listing.keywords, description].join('\n');
  const unfinished = shown.match(/\b(demo|beta|simulat\w*|sandbox|prototype|test(ing)?|preview)\b/i);
  if (unfinished) problems.push(`The public listing text says "${unfinished[0]}"; the App Store takes finished apps only.`);
  // Reviewer notes are read by Apple's staff: no sign-in details belong in the repository.
  if (/pass(word|code)\s*[:=]/i.test(notes)) problems.push('Reviewer notes must not hold a password. Enter sign-in details in App Store Connect.');

  const screenshots = [];
  for (const [displayType, folder] of Object.entries(listing.screenshots ?? {})) {
    let names = [];
    try { names = readdirSync(join(directory, folder)).filter((name) => /\.(png|jpe?g)$/i.test(name)).sort(); } catch { problems.push(`${folder} is missing.`); }
    if (!sizes[displayType]) problems.push(`${displayType} is not a display type this script knows.`);
    if (names.length < 1 || names.length > 10) problems.push(`${folder} must hold 1 to 10 screenshots; it holds ${names.length}.`);
    const files = names.map((name) => {
      const bytes = readFileSync(join(directory, folder, name));
      const info = pngInfo(bytes);
      if (!info) problems.push(`${folder}/${name} is not a PNG.`);
      else {
        const fits = (sizes[displayType] ?? []).some(([short, long]) => (info.width === short && info.height === long) || (info.width === long && info.height === short));
        if (!fits) problems.push(`${folder}/${name} is ${info.width} x ${info.height}; ${displayType} takes ${(sizes[displayType] ?? []).map((size) => size.join(' x ')).join(' or ')}.`);
        if (info.alpha) problems.push(`${folder}/${name} has an alpha channel; the App Store refuses that.`);
      }
      return { name, bytes, checksum: createHash('md5').update(bytes).digest('hex') };
    });
    screenshots.push({ displayType, folder, files });
  }
  return { listing, description, notes, screenshots, problems };
}
