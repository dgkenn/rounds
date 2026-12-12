import { createHash } from 'node:crypto';

// What the baked launch sign (public/boot, scripts/make-boot-sign.mjs) is drawn from: the header's sign markup in
// public/index.html and the sign's own rules in public/styles.css (those starting ".logo"). Its hash is stored in
// public/boot/sign.json, and test/boot-sign.test.mjs fails when they change and the sign hasn't been baked again.
export function bootSignSource(indexHtml, stylesCss) {
  const svg = indexHtml.match(/<svg class="logo"[\s\S]*?<\/svg>/)?.[0];
  if (!svg) throw new Error('No header sign (<svg class="logo">) in public/index.html.');
  const rules = stylesCss.split('\n').filter((line) => line.startsWith('.logo')).join('\n');
  return { svg, hash: createHash('sha256').update(`${svg}\n${rules}`).digest('hex').slice(0, 16) };
}
