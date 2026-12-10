// Branded, animated demo GIF frames: four short beats over the real recorded screens, crossfades,
// tap ripples, captions that slide in, a neon intro and a value-proposition outro.
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
const dir = process.argv[2], logoDir = process.argv[3], out = dir + '/out2';
const recorded = JSON.parse(await readFile(dir + '/frames.json', 'utf8'));
const taps = Object.fromEntries(recorded.filter(f => f.tap).map(f => [(f.active === 'guest' ? f.guest : f.bar).split('/').pop().slice(0, 4), f.tap]));
const shot = name => `file://${dir}/shots/${name}.png`;
const sign = await readFile(dir + '/sign.svg', 'utf8');
const signCss = (await readFile(dir + '/sign-css.txt', 'utf8')).replaceAll('.brand ', '.sign ').replace('.brand{animation:none!important}#account{display:none!important}', '').replace('.toast{display:none!important}', '');
const W = 880, H = 720, PW = 240, PH = Math.round(844 * PW / 390), S = PW / 390;
const walls = (await readdir(logoDir + '/aframes')).filter(f => f.startsWith('w0-')).sort().map(f => `file://${logoDir}/aframes/${f}`);

const phone = id => `<div class="ph" id="${id}"><div class="bezel"><img class="a"><img class="b"><div class="tap"></div></div><div class="lab"></div></div>`;
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Instrument;font-weight:400;src:url(instrument-sans-latin-400-normal.woff2)}
@font-face{font-family:Instrument;font-weight:600;src:url(instrument-sans-latin-600-normal.woff2)}
${signCss}
*{box-sizing:border-box}html,body{margin:0;background:#05070F}
#c{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:Instrument,system-ui,sans-serif;color:#EEF2FF;
 background:radial-gradient(ellipse 75% 65% at 50% 60%,#141D45 0%,#0A0F27 62%,#060917 100%)}
#main,#intro,#outro{position:absolute;inset:0}
.top{position:absolute;left:0;right:0;top:0;height:92px;border-bottom:1px solid #1B2547;background:#080C1F}
.top .sign{position:absolute;left:26px;top:20px}.top .sign .neon{height:52px}
.cap{position:absolute;left:190px;right:26px;top:0;height:92px;display:flex;flex-direction:column;justify-content:center;gap:4px}
.who{align-self:flex-start;font-size:13px;font-weight:600;padding:2px 10px;border-radius:999px;border:1.5px solid currentColor}
.who.guest{color:#5CE1E6;box-shadow:0 0 10px #3FD8E055}.who.bartender{color:#FFB547;box-shadow:0 0 10px #FFA82655}.who.manager{color:#FF6FAE;box-shadow:0 0 10px #FF3D9255}
.line{font-size:22px;font-weight:600;line-height:1.25}
.phones{position:absolute;top:110px;left:0;right:0;display:flex;justify-content:center;gap:96px}
.ph{transform-origin:50% 40%}
.bezel{position:relative;width:${PW + 14}px;height:${PH + 14}px;padding:7px;border-radius:34px;background:#000;box-shadow:0 0 0 2px #2A3560,0 16px 44px #000a}
.bezel img{position:absolute;left:7px;top:7px;width:${PW}px;height:${PH}px;border-radius:27px}
.tap{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:3px solid #FF6FAE;background:rgba(255,61,146,.25);box-shadow:0 0 14px #FF3D92;display:none}
.lab{margin-top:10px;text-align:center;font-size:15px;font-weight:600}
.note{position:absolute;left:0;right:0;bottom:12px;text-align:center;font-size:12px;color:#56618A}
#intro{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px}
#intro img{width:640px;-webkit-mask-image:radial-gradient(ellipse 50% 50% at 50% 50%,#000 55%,transparent 98%);mask-image:radial-gradient(ellipse 50% 50% at 50% 50%,#000 55%,transparent 98%)}#intro .tag{font-size:27px;font-weight:600}
#outro{display:flex;flex-direction:column;align-items:center;padding-top:34px}
#outro .sign .neon{height:84px}
.rows{margin-top:30px;display:grid;gap:16px;width:700px}
.row{display:grid;grid-template-columns:150px 1fr;align-items:center;gap:18px;padding:16px 20px;border-radius:14px;background:#0B1022;border:1px solid #1B2547}
.row .who{justify-self:start;font-size:16px;padding:4px 14px}.row p{margin:0;font-size:20px;line-height:1.35;color:#DCE3F7}
.url{margin-top:28px;font-size:19px;font-weight:600;color:#5CE1E6;text-shadow:0 0 10px #3FD8E066}
</style></head><body><div id="c">
<div id="main"><div class="top"><div class="sign">${sign}</div><div class="cap" id="capA"><span class="who"></span><div class="line"></div></div><div class="cap" id="capB"><span class="who"></span><div class="line"></div></div></div>
<div class="phones">${phone('g')}${phone('b')}</div><div class="note">The real Rounds app in demo mode. Payments are simulated.</div></div>
<div id="intro"><img><div class="tag">Order drinks at the bar, from your phone.</div></div>
<div id="outro"><div class="sign">${sign}</div><div class="rows">
<div class="row"><span class="who guest">Guests</span><p>Order and pay in seconds. No app, no waiting to catch the bartender’s eye.</p></div>
<div class="row"><span class="who bartender">Bartenders</span><p>One clear queue, an ID check on every round, and a tip prompt on every order.</p></div>
<div class="row"><span class="who manager">Bars</span><p>More rounds in a rush. Cards are charged only when a bartender takes the order, and every dollar is reconciled.</p></div>
</div><div class="url">roundsdrinks.onrender.com · Try demo mode</div></div>
</div><script>
const ease = p => p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
function cap(el, c, o, dy) { el.style.opacity = o; el.style.transform = 'translateY(' + dy + 'px)'; if (!c) return;
  const who = el.querySelector('.who'); who.className = 'who ' + c.role; who.textContent = c.who; el.querySelector('.line').textContent = c.text; }
window.apply = async (s) => {
  const set = (id, v) => { const e = document.getElementById(id); e.style.opacity = v; e.style.display = v > 0 ? '' : 'none'; };
  set('main', s.main); set('intro', s.intro ? s.intro.o : 0); set('outro', s.outro ? s.outro.o : 0);
  const loads = [];
  const img = (el, src) => { if (src && el.dataset.src !== src) { el.dataset.src = src; el.src = src; loads.push(new Promise(r => { el.onload = r; el.onerror = r; })); } };
  if (s.intro) { img(document.querySelector('#intro img'), s.intro.src); document.querySelector('#intro .tag').style.opacity = s.intro.tag; document.querySelector('#intro .tag').style.transform = 'translateY(' + (1 - s.intro.tag) * 10 + 'px)'; }
  if (s.outro) { document.querySelectorAll('#outro .row').forEach((r, i) => { const p = ease(s.outro.rows[i]); r.style.opacity = p; r.style.transform = 'translateY(' + (1 - p) * 16 + 'px)'; });
    document.querySelector('#outro .url').style.opacity = s.outro.url; }
  for (const id of ['g', 'b']) {
    const p = s[id], el = document.getElementById(id); if (!p) continue;
    const a = el.querySelector('.a'), b = el.querySelector('.b');
    img(a, p.from); img(b, p.to); b.style.opacity = ease(p.mix); a.style.opacity = 1;
    const act = ease(p.act);
    el.style.opacity = .38 + .62 * act; el.style.transform = 'scale(' + (.93 + .07 * act) + ')'; el.style.filter = 'saturate(' + (.55 + .45 * act) + ')';
    const lab = el.querySelector('.lab'); lab.textContent = p.label; lab.style.color = act > .5 ? '#EEF2FF' : '#6B769A';
    const t = el.querySelector('.tap');
    if (p.tap) { t.style.display = 'block'; t.style.left = (7 + p.tap.x * ${S}) + 'px'; t.style.top = (7 + p.tap.y * ${S}) + 'px';
      t.style.transform = 'scale(' + (.55 + .9 * p.tap.p) + ')'; t.style.opacity = p.tap.p < .35 ? 1 : 1 - (p.tap.p - .35) / .65; } else t.style.display = 'none';
  }
  if (s.cap) { const e = ease(s.cap.mix); const out = Math.min(1, e * 2), inn = Math.max(0, e * 2 - 1); cap(document.getElementById('capA'), s.cap.from, 1 - out, -8 * out); cap(document.getElementById('capB'), s.cap.to, inn, 8 * (1 - inn)); }
  await Promise.all(loads);
};
</script></body></html>`;
await writeFile(dir + '/compose2.html', html);
await rm(out, { recursive: true, force: true }); await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage({ viewport: { width: W, height: H } });
await page.goto('file://' + dir + '/compose2.html'); await page.evaluate(() => document.fonts.ready);
const list = []; let k = 0;
async function emit(state, ms) { await page.evaluate(s => window.apply(s), state); const path = `${out}/f${String(k++).padStart(3, '0')}.png`; await page.locator('#c').screenshot({ path }); list.push({ path, ms }); }

// Current scene.
const cur = { g: { src: shot('s001'), act: 1, label: 'Guest’s phone' }, b: { src: shot('s000'), act: 0, label: 'Bartender’s phone' }, cap: null };
const frameOf = (g, b, cap, extra = {}) => ({ main: 1, g, b, cap, ...extra });
const still = () => frameOf({ from: cur.g.src, to: cur.g.src, mix: 0, act: cur.g.act, label: cur.g.label }, { from: cur.b.src, to: cur.b.src, mix: 0, act: cur.b.act, label: cur.b.label }, { from: cur.cap, to: cur.cap, mix: 1 });
// Move to a new scene with a short eased crossfade, then hold.
async function go({ g, b, active, cap, bLabel }, hold, n = 4) {
  const next = { g: { ...cur.g, ...(g && { src: shot(g) }) }, b: { ...cur.b, ...(b && { src: shot(b) }), ...(bLabel && { label: bLabel }) }, cap: cap ?? cur.cap };
  if (active) { next.g.act = active === 'g' ? 1 : 0; next.b.act = active === 'b' ? 1 : 0; }
  for (let i = 1; i <= n; i++) {
    const p = i / n;
    await emit(frameOf({ from: cur.g.src, to: next.g.src, mix: p, act: cur.g.act + (next.g.act - cur.g.act) * p, label: next.g.label },
      { from: cur.b.src, to: next.b.src, mix: p, act: cur.b.act + (next.b.act - cur.b.act) * p, label: next.b.label },
      { from: cur.cap, to: next.cap, mix: cur.cap === next.cap ? 1 : p }), i === n ? hold : 55);
  }
  Object.assign(cur, next);
}
// A tap on the current screen: the ripple grows and fades.
async function tap(side, name) {
  const t = taps[name];
  for (const p of [0, .45, 1]) { const f = still(); f[side === 'g' ? 'g' : 'b'].tap = { ...t, p }; await emit(f, p === 0 ? 260 : 70); }
}
async function tapTo(side, pre, post, hold) { await go({ [side]: pre }, 200, 2); await tap(side, pre); await go({ [side]: post }, hold, 3); }

const C = {
  order: { who: 'Guest', role: 'guest', text: 'Scan the QR on the bar, order and pay. No app.' },
  ticket: { who: 'Guest', role: 'guest', text: 'The card is only held. They get a pickup ticket.' },
  queue: { who: 'Bartender', role: 'bartender', text: 'The round lands in the bartender’s queue.' },
  claim: { who: 'Bartender', role: 'bartender', text: 'They check ID and claim it. Only now is the card charged.' },
  glow: { who: 'Guest', role: 'guest', text: 'Their screen turns their colour, easy to spot at a busy bar.' },
  hand: { who: 'Bartender', role: 'bartender', text: 'Drinks made and handed over. No shouting names.' },
  books: { who: 'Manager', role: 'manager', text: 'Every round is reconciled. The books balance.' },
};

// Intro: the sign switches on, the tagline rises in.
for (let i = 0; i <= 29; i++) await emit({ main: 0, intro: { src: walls[i], o: 1, tag: 0 } }, 90);
for (const p of [.33, .66, 1]) await emit({ main: 0, intro: { src: walls[29], o: 1, tag: p } }, p === 1 ? 1500 : 60);
cur.cap = C.order;
for (const p of [.25, .5, .75, 1]) { const f = still(); f.main = p; f.intro = { src: walls[29], o: 1 - p, tag: 1 }; await emit(f, p === 1 ? 1600 : 60); }

// 1. Guest orders.
await tapTo('g', 's002', 's003', 300);
await tapTo('g', 's004', 's005', 350);
await go({ g: 's007' }, 650, 3);
await go({ g: 's009' }, 850, 3);
await tapTo('g', 's010', 's011', 0);
await go({ cap: C.ticket }, 2100, 4);
// 2. Bartender claims.
await go({ b: 's012', active: 'b', cap: C.queue }, 1500, 5);
await tapTo('b', 's013', 's014', 500);
await tap('b', 's015');
await go({ b: 's016' }, 150, 2); await tap('b', 's016');
await go({ b: 's017', cap: C.claim }, 2300, 4);
// 3. The guest's colour, then the handoff.
await go({ g: 's018', active: 'g', cap: C.glow }, 2100, 5);
await go({ active: 'b', cap: C.hand }, 350, 4);
await tap('b', 's019'); await go({ b: 's020' }, 120, 2); await tap('b', 's020');
await go({ b: 's021', g: 's022' }, 600, 3);
await tapTo('b', 's023', 's025', 200); await tap('b', 's025');
await go({ b: 's026' }, 400, 3);
await go({ g: 's027', active: 'g' }, 1300, 4);
// 4. Manager.
await go({ active: 'b', cap: C.books, bLabel: 'Manager’s phone' }, 200, 4);
await tap('b', 's028');
await go({ b: 's029' }, 2500, 4);

// Outro: the value proposition, one row at a time.
const last = still();
for (const p of [.25, .5, .75, 1]) await emit({ ...last, main: 1 - p, outro: { o: p, rows: [0, 0, 0], url: 0 } }, 60);
for (let r = 0; r < 3; r++) for (const p of [.34, .67, 1]) { const rows = [0, 1, 2].map(i => i < r ? 1 : i === r ? p : 0); await emit({ main: 0, outro: { o: 1, rows, url: 0 } }, p === 1 ? 650 : 60); }
await emit({ main: 0, outro: { o: 1, rows: [1, 1, 1], url: 1 } }, 5200);

await writeFile(out + '/list.json', JSON.stringify(list));
console.log('frames', list.length, 'seconds', (list.reduce((a, f) => a + f.ms, 0) / 1000).toFixed(1));
await browser.close();
