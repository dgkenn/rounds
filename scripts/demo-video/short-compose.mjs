// Composes the short "Why Rounds" (about 80 s, 1920x1080, 30 fps) from short-scene.mjs's 3D plates and
// short-record.mjs's real app screens. Every moment is either READ (one hero headline, everything else blurred and
// dimmed) or WATCH (the phone pushed in, one spotlit control or row, the rest of the screen dimmed), joined by a
// 0.6 s rack focus. The logo is the live header logo (public/index.html markup, public/styles.css animation).
// Usage: node scripts/demo-video/short-compose.mjs <work dir with rec/, rec.json, plates/, fonts> [workers]
// FRAMES=0,300 renders only those frames; SHEET=1 prints the shot list.
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2], workers = Number(process.argv[3] || 2);
const W = 1920, H = 1080, FPS = 30;
const R = JSON.parse(await readFile(dir + '/rec.json', 'utf8')).assets;
const pub = fileURLToPath(new URL('../../public/', import.meta.url));
const indexHtml = await readFile(pub + 'index.html', 'utf8'), styles = await readFile(pub + 'styles.css', 'utf8');
const logoSvg = indexHtml.match(/<svg class="logo"[\s\S]*?<\/svg>/)[0];
const logoCss = styles.slice(styles.indexOf('.brand { color'), styles.indexOf('/* The rest of the app borrows'));

// ================= Timeline =================
// Times in seconds. Each shot: READ (headline) then WATCH (the action), or READ only.
const RACK = .6;
const T = { shots: [], heads: [], phones: { g: [], b: [], d: [] }, plates: [], logos: [], marks: [], extras: [] };
let t = 0;
const shot = (id, words, read, watch, end) => T.shots.push({ id, words, read, watch, end });
// A headline: in at tin (rack), out at tout (rack). lines: array of strings. lead: big numeral. accent: colour words.
const head = (lines, tin, tout, o = {}) => T.heads.push({ lines, tin, tout, ...o });
// Phone placement keys: [time, {cx, cy, s, fy, blur, dim, o}], eased between keys.
const READP = { cx: 960, cy: 560, s: .98, fy: 422, blur: 24, dim: .33, o: 1 };
// The phone always fills the frame height in WATCH: the focus point is clamped so neither phone edge shows.
const watchP = (s, fy, cx = 960) => ({ cx, cy: 540, s, fy: Math.min(Math.max(fy, 540 / s - 58), 858 - 540 / s), blur: 0, dim: 1, o: 1 });
const P = { g: [], b: [], d: [] };       // placement keys per phone
const S = { g: [], b: [], d: [] };       // screen events: {t, src | srcs+dur | loop | jump}
const SP = { g: [], b: [], d: [] };      // spotlight keys: [t, {x, y, w, h, k}]
const TAPS = { g: [], b: [], d: [] };
const full = { x: 0, y: 0, w: 390, h: 844, k: 0 };
const row = (y, h = 64, x = 10, w = 370) => ({ x, y: y - h / 2, w, h, k: 1 });
// Nothing spotlit: the whole screen dims (during scrolls and screen changes), centred at y so the next spotlight grows from there.
const none = y => ({ x: 195, y, w: 0, h: 0, k: 1 });
const rect = (b, pad = 8) => ({ x: b.x - pad, y: b.y - pad, w: b.w + 2 * pad, h: b.h + 2 * pad, k: 1 });
const key = (side, at, v) => P[side].push([at, v]);
const spot = (side, at, v) => SP[side].push([at, v]);
const screen = (side, at, e) => S[side].push({ t: at, ...e });
const asset = n => R[n];
const ZS = 1.78;   // push-in: app body text (about 16 CSS px) lands at about 28 px

// A1: WATCH the bar, then READ. The plate freezes once the headline is in: nothing moves while the viewer reads.
T.plates.push({ name: 'a1', from: 0, to: 5.1, t0: 0, freeze: 2.1 });
T.plateKeys = [[0, { blur: 0, dim: 1, s: 1 }], [1.5, { blur: 0, dim: 1, s: 1 }], [1.5 + RACK, { blur: 22, dim: .33, s: .96 }]];
head(['Friday night.', 'Five deep at the bar.'], 1.5, 4.5);
shot('A1', 'Friday night. Five deep at the bar.', 1.5, 0, 4.5);
// A2: tighter. WATCH (the waving guest, the swamped bartender), then READ.
let a = 4.5;
T.plates.push({ name: 'a2', from: a - .1, to: 9.9, t0: a - .1, freeze: a + 2.2 + RACK });
T.plateKeys.push([a - .1, { blur: 22, dim: .33, s: .96 }], [a + .5, { blur: 0, dim: 1, s: 1 }], [a + 2.2, { blur: 0, dim: 1, s: 1 }], [a + 2.2 + RACK, { blur: 22, dim: .33, s: .96 }]);
head(['Wave. Shout. Wait.'], a + 2.2, a + 4.7);
shot('A2', 'Wave. Shout. Wait.', a + 2.2, a, a + 4.7);
// A3: READ, then the logo writes on (the live header logo: ring, mug fills once and stays full, "Rounds" in neon).
a = 9.2;
T.plateKeys.push([a, { blur: 22, dim: .33, s: .96 }], [a + RACK, { blur: 30, dim: 0, s: .94 }]);
head(['There’s a better way.'], a, a + 2.5);
T.logos.push({ from: a + 2.3, to: a + 6.2, start: a + 2.3, cx: 960, cy: 520, w: 980, out: a + 5.6 });
shot('A3', 'There’s a better way.', a, a + 2.3, a + 5.6);
// A4: READ.
a = 14.8;
head(['Three steps.', 'No app to download.'], a, a + 2.7);
shot('A4', 'Three steps. No app to download.', a, 0, a + 2.7);
const markFrom = a + .2;
a = 17.5;
// A5: READ (1), WATCH the scan at the bar, then the menu opens.
head(['Scan the QR on the bar.'], a, a + 2.8, { lead: '1' });
a += .2;
T.plates.push({ name: 'a5', from: a - .2, to: a + 5.0, t0: a + 2.2, hold: true, first: .4 });
T.plateKeys.push([a - .2, { blur: 26, dim: 0, s: .94 }], [a + .4, { blur: 22, dim: .3, s: .95 }], [a + 2.6, { blur: 22, dim: .3, s: .95 }], [a + 2.6 + RACK, { blur: 0, dim: 1, s: 1 }],
  [a + 4.4, { blur: 0, dim: 1, s: 1.02 }], [a + 4.4 + RACK, { blur: 22, dim: 0, s: .96 }]);
{ const w = a + 4.4; const menu = asset('menu');
  screen('g', w - 1, { src: menu.src });
  key('g', w - .01, { cx: 960, cy: 1700, s: 1.25, fy: 300, blur: 8, dim: 1, o: 0 });
  key('g', w + .8, { cx: 960, cy: 540, s: 1.25, fy: 300, blur: 0, dim: 1, o: 1 });
  spot('g', w, full); spot('g', w + .8, full); spot('g', w + 1.3, rect(menu.heading, 14));
  T.extras.push({ id: 'disclosure', from: w + .4, to: w + 2.9 });
  shot('A5', 'Scan the QR on the bar.', a - .2, a + 2.6, w + 2.7); a = w + 2.7; }
// A6: READ (2), WATCH: two drinks, 20% tip, check out, pay. The spotlight follows each tap.
{
  head(['Order, tip and pay', 'on your phone.'], a, a + 2.7, { lead: '2' });
  key('g', a + RACK, READP);
  spot('g', a + RACK, full);
  let w = a + 2.7; key('g', w, READP);
  const tapAt = (name, at, approach = .6) => TAPS.g.push({ t: at, ...asset(name + ':tap'), approach });
  const add1 = asset('add1:tap'), add2 = asset('add2:tap');
  key('g', w + RACK, watchP(ZS, add1.y)); spot('g', w + RACK - .2, full); spot('g', w + RACK + .2, row(add1.y, 70));
  let c = w + RACK + .2;
  tapAt('add1', c + .6); screen('g', c + .65, { src: asset('add1').src, fade: .12 }); c += 1.35;
  key('g', c - .3, watchP(ZS, add1.y)); key('g', c + .2, watchP(ZS, add2.y)); spot('g', c - .3, row(add1.y, 70)); spot('g', c + .2, row(add2.y, 70));
  tapAt('add2', c + .7); screen('g', c + .75, { src: asset('add2').src, fade: .12 }); c += 1.5;
  // scroll down to the round and its tip row
  spot('g', c - .1, row(add2.y, 70)); spot('g', c + .25, none(400));
  screen('g', c, { srcs: asset('toBag').srcs, dur: .8 }); key('g', c, watchP(ZS, add2.y)); key('g', c + .8, watchP(ZS, asset('tip20:tap').y)); c += .8;
  const tip = asset('tip20:tap');
  spot('g', c, none(tip.y)); spot('g', c + .4, row(tip.y, 62));
  tapAt('tip20', c + .85); screen('g', c + .9, { src: asset('tip20').src, fade: .12 }); c += 1.7;
  const co = asset('checkout:tap');
  spot('g', c - .1, row(tip.y, 62)); spot('g', c + .25, none(400));
  screen('g', c, { srcs: asset('toCheckout').srcs, dur: .7 }); key('g', c, watchP(ZS, tip.y)); key('g', c + .7, watchP(ZS, co.y)); c += .7;
  screen('g', c, { src: asset('atCheckout').src });
  // The whole "Check out your round" button, label included (CSS box 28..362 x 540..584 on this screen).
  const coBtn = { x: 20, y: co.y - 30, w: 350, h: 60, k: 1 };
  spot('g', c - .001, none(co.y)); spot('g', c, coBtn);   // lands on the whole button at once (no half-grown pill)
  // Cut straight from the checkout tap to the pickup code: the payment-confirm screen (and its "Authorize" button) is skipped.
  const tk0 = asset('ticket'), code = { x: tk0.hero.x, y: tk0.qr.y - 30, w: tk0.hero.w, h: tk0.name.y + tk0.name.h + 44 - tk0.qr.y + 30, k: 1 };
  tapAt('checkout', c + .8); screen('g', c + .95, { src: tk0.src, fade: .15 });
  spot('g', c + .9, coBtn); spot('g', c + 1.25, code);
  key('g', c + .95, watchP(ZS, co.y)); key('g', c + 1.75, watchP(1.3, 420)); c += 1.8;
  shot('A6', 'Order, tip and pay on your phone.', a, w, c); a = c;
}
// A7: READ (3), WATCH: Maya's pickup code; the bar phone scans it; "QR matched this order".
{
  head(['Show your code.', 'Grab your drinks.'], a, a + 2.7, { lead: '3' });
  key('g', a + RACK, READP);
  const w = a + 2.7, tk = asset('ticket');
  const focusY = (tk.qr.y + tk.name.y + tk.name.h + 40) / 2;
  key('g', w, READP); key('g', w + RACK, watchP(1.38, focusY));
  spot('g', w + RACK, rect({ x: tk.hero.x, y: tk.qr.y - 30, w: tk.hero.w, h: tk.name.y + tk.name.h + 44 - tk.qr.y + 30 }, 0));
  let c = w + RACK + 1.35;
  // Two phones: Maya's steps back (blurred), the bar phone comes in and acts.
  key('g', c, watchP(1.38, focusY)); key('g', c + .7, { cx: 470, cy: 560, s: .92, fy: 422, blur: 14, dim: .4, o: 1 });
  spot('g', c, rect({ x: tk.hero.x, y: tk.qr.y - 30, w: tk.hero.w, h: tk.name.y + tk.name.h + 44 - tk.qr.y + 30 }, 0)); spot('g', c + .4, full);
  const scan = asset('scan:tap'), cam = asset('camBox'), m = asset('matched');
  // Name and drinks block only (Green 1 chip, Chen, Maya, two drinks); the heading and the checkbox line stay blurred.
  const mm = { x: 28, y: m.line.y + 56, w: 230, h: 166, k: 1 }, mmF = mm.y + mm.h / 2;
  screen('b', c - 1, { src: asset('barOne').src });
  key('b', c, { cx: 2500, cy: 540, s: 1.5, fy: scan.y, blur: 6, dim: 1, o: 1 }); key('b', c + .7, watchP(1.5, scan.y, 1190));
  spot('b', c, full); spot('b', c + .5, row(scan.y, 120));
  c += .7;
  TAPS.b.push({ t: c + .7, ...scan, approach: .55 });
  screen('b', c + .8, { srcs: asset('scanning').srcs, dur: 1.1, fade: .15 });
  key('b', c + .7, watchP(1.5, scan.y, 1190)); key('b', c + 1.2, watchP(1.5, cam.y + cam.h / 2, 1190));
  spot('b', c + .75, row(scan.y, 120)); spot('b', c + 1.1, rect(cam, 10));
  c += 1.9;
  screen('b', c, { src: m.src, fade: .25 });
  key('b', c, watchP(1.5, cam.y + cam.h / 2, 1190)); key('b', c + .5, watchP(1.95, mmF, 1190));
  spot('b', c, rect(cam, 10)); spot('b', c + .5, mm);
  c += 2.25;
  shot('A7', 'Show your code. Grab your drinks.', a, w, c); a = c;
  // A8: READ (amber). The phones leave.
  key('g', a, { cx: 470, cy: 560, s: .92, fy: 422, blur: 14, dim: .4, o: 1 }); key('g', a + RACK, { cx: 470, cy: 560, s: .86, fy: 422, blur: 28, dim: .2, o: 0 });
  key('b', a, watchP(1.95, mmF, 1190)); key('b', a + RACK, { cx: 1190, cy: 560, s: 1.3, fy: mmF, blur: 28, dim: .2, o: 0 });
  spot('b', a, mm); spot('b', a + RACK, full);
  head(['Tip more, and the bartender', 'sees it first.'], a, a + 2.8, { color: '#F2B23A', size: 136 });
  shot('A8', 'Tip more, and the bartender sees it first.', a, 0, a + 2.8); a += 2.8;
}
// A9: READ, WATCH: Dev taps 30%; the big-tip note turns on.
{
  head(['Tip 25% or more.'], a, a + 2.6);
  const dt = asset('devTip'), db = asset('devBig'), tp = asset('tip30:tap');
  screen('d', a - 1, { src: dt.src });
  key('d', a, { ...READP, o: 0 }); key('d', a + RACK, READP);
  const w = a + 2.6;
  key('d', w, READP); key('d', w + RACK, watchP(ZS, tp.y + 60));
  spot('d', w, full); spot('d', w + RACK, rect(db.row, 8));
  let c = w + RACK + .2;
  TAPS.d.push({ t: c + .6, ...tp, approach: .55 }); screen('d', c + .65, { src: db.src, fade: .15 });
  c += 1.4;
  key('d', c, watchP(ZS, tp.y + 60)); key('d', c + .5, watchP(1.9, db.note.y + db.note.h / 2));
  spot('d', c, rect(db.row, 8)); spot('d', c + .5, rect(db.note, 6));
  c += 2.5;
  shot('A9', 'Tip 25% or more.', a, w, c); a = c;
  key('d', a, watchP(1.9, db.note.y + db.note.h / 2)); key('d', a + RACK, { ...READP, o: 0 });
  spot('d', a, rect(db.note, 6)); spot('d', a + RACK, full);
}
// A10: READ, WATCH: the bar's list; Dev's round lands on top with its "Big tip" chip; then his marquee-lit code.
{
  head(['You get served faster,', 'they earn more.'], a, a + 2.7);
  const lb = asset('listBefore'), la = asset('listAfter');
  screen('b', a - 1, { src: lb.src });
  key('b', a, { ...READP, o: 0 }); key('b', a + RACK, READP);
  const w = a + 2.7, top = lb.rows[0].y, two = lb.rows[1].y + lb.rows[1].h - top;
  const listMid = top + 110;
  key('b', w, READP); key('b', w + RACK, watchP(2.0, listMid));
  spot('b', w, full); spot('b', w + RACK, { x: 10, y: top - 6, w: 370, h: two + 12, k: 1 });
  let c = w + RACK + 1.1;
  const dh = la.rows[1].y - la.rows[0].y;
  screen('b', c, { jump: { before: lb.src, after: la.src, y0: top, dh, dur: 1.1 } });
  spot('b', c, { x: 10, y: top - 6, w: 370, h: two + 12, k: 1 }); spot('b', c + 1.1, { x: 10, y: top - 6, w: 370, h: la.rows[0].h + 12, k: 1 });
  screen('b', c + 1.1, { src: la.src });
  c += 2.8;
  // Dev's phone: marquee lights.
  const mq = asset('marquee');
  key('b', c, watchP(2.0, listMid)); key('b', c + .7, { cx: -500, cy: 540, s: 1.5, fy: listMid, blur: 12, dim: .5, o: 1 });
  spot('b', c, { x: 10, y: top - 6, w: 370, h: la.rows[0].h + 12, k: 1 });
  screen('d', c - .5, { loop: mq.srcs });
  key('d', a + RACK + .01, { cx: 2500, cy: 540, s: 1.22, fy: mq.hero.y + mq.hero.h / 2, blur: 6, dim: 1, o: 0 });
  key('d', c - .3, { cx: 2500, cy: 540, s: 1.22, fy: mq.hero.y + mq.hero.h / 2, blur: 6, dim: 1, o: 1 });
  key('d', c, { cx: 2500, cy: 540, s: 1.22, fy: mq.hero.y + mq.hero.h / 2, blur: 6, dim: 1, o: 1 });
  const mqf = mq.hero.y + 290, mqr = { x: mq.hero.x, y: mq.hero.y, w: mq.hero.w, h: 600, k: 1 };
  key('d', c + .7, watchP(1.45, mqf));
  spot('d', c, full); spot('d', c + .7, full); spot('d', c + 1.1, mqr);
  c += .7 + 2.4;
  shot('A10', 'You get served faster, they earn more.', a, w, c); a = c;
  key('d', a, watchP(1.45, mqf)); key('d', a + RACK, { cx: 960, cy: 560, s: 1.1, fy: 422, blur: 28, dim: .2, o: 0 });
  spot('d', a, mqr);
}
// A11 to A13: value cards (READ only).
// Revision 3 (friends and family): guest first, plain words, no pitch to bars.
const cards = [['A11', 'Guests:', ' skip the wait.', '#5EE6F0', 2.6], ['A12', 'You only pay', ' once| the bartender takes your order.', '#5EE6F0', 3.0, 120],
  ['A13', 'Bartenders:', ' bigger tips.', '#F2B23A', 2.6]];
for (const [id, lab, rest, col, dur, size] of cards) {
  head((lab + rest).split('|'), a, a + dur, { accent: lab, color: '#F4F6FF', accentColor: col, glow: col, big: true, size });
  shot(id, (lab + rest).replace('|', ''), a, 0, a + dur); a += dur;
}
const markTo = a;
T.marks.push({ from: markFrom, to: markTo });
// A14: end card.
T.logos.push({ from: a, to: a + 99, start: a, cx: 960, cy: 250, w: 640 });
head(['Faster service. More rounds.', 'Bigger tips.'], a + .8, 1e9, { size: 112, y: 560, accentLast: true });
T.extras.push({ id: 'url', from: a + 2.2, to: 1e9 }, { id: 'disclosure', from: a + 2.5, to: 1e9 });
shot('A14', 'Faster service. More rounds. Bigger tips.', a + .8, 0, a + 4.8);
const TOTAL = a + 4.8 + .3;
Object.assign(T, { P, S, SP, TAPS, TOTAL, RACK, READP });
for (const s of Object.keys(P)) P[s].sort((x, y) => x[0] - y[0]);
for (const s of Object.keys(SP)) SP[s].sort((x, y) => x[0] - y[0]);
for (const s of Object.keys(S)) S[s].sort((x, y) => x.t - y.t);
T.plateKeys.sort((x, y) => x[0] - y[0]);
if (process.env.SHEET) { for (const s of T.shots) console.log(s.id, 'READ', s.read.toFixed(1), 'WATCH', s.watch ? s.watch.toFixed(1) : '-', 'end', s.end.toFixed(1), '|', s.words); console.log('total', TOTAL.toFixed(1)); }

// ================= Page =================
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Instrument;font-weight:400;src:url(instrument-sans-latin-400-normal.woff2)}
@font-face{font-family:Instrument;font-weight:600;src:url(instrument-sans-latin-600-normal.woff2)}
@font-face{font-family:'Pacifico';font-weight:400;src:url(pacifico-latin-400-normal.woff2)}
${logoCss}
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#0B1226;overflow:hidden}
#stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:Instrument,system-ui,sans-serif;color:#F4F6FF;
 background:radial-gradient(ellipse 75% 70% at 50% 48%,#121C40 0%,#0B1226 60%,#070C1C 100%)}
.plate{position:absolute;left:0;top:0;width:${W}px;height:${H}px;transform-origin:50% 50%}
.phone{position:absolute;left:0;top:0;width:418px;height:916px;transform-origin:0 0;border-radius:66px;padding:14px;
 background:linear-gradient(145deg,#3A4466 0%,#141A30 30%,#0B0F1E 60%,#2B3352 100%);
 box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(94,230,240,.35),0 50px 120px rgba(0,0,0,.65)}
.phone::before{content:"";position:absolute;inset:4px;border-radius:62px;background:#000}
.screen{position:relative;width:390px;height:888px;border-radius:52px;overflow:hidden;background:#0F1630}
.status{position:absolute;left:0;top:0;width:390px;height:44px;background:#0F1630;z-index:6}
.status .time{position:absolute;left:38px;top:13px;font-size:16px;font-weight:600;color:#fff}
.status svg{position:absolute;right:30px;top:15px}
.island{position:absolute;left:50%;top:9px;width:112px;height:31px;margin-left:-56px;border-radius:20px;background:#000;z-index:7}
.view{position:absolute;left:0;top:44px;width:390px;height:844px;overflow:hidden}
.slot{position:absolute;left:0;width:390px;overflow:hidden}
.slot img{position:absolute;left:0;width:390px;height:844px}
.finger{position:absolute;left:0;top:0;width:52px;height:52px;margin:-26px 0 0 -26px;border-radius:50%;z-index:8;
 background:radial-gradient(circle,rgba(255,255,255,.6) 0%,rgba(255,255,255,.35) 60%,rgba(255,255,255,.2) 100%);border:2px solid rgba(255,255,255,.85);box-shadow:0 4px 14px rgba(0,0,0,.35)}
.ripple{position:absolute;left:0;top:0;width:52px;height:52px;margin:-26px 0 0 -26px;border-radius:50%;z-index:8;border:3px solid #5EE6F0;box-shadow:0 0 16px #5EE6F0}
.ring{position:absolute;z-index:5;border-radius:16px;box-shadow:0 0 0 2px rgba(94,230,240,.75),0 0 24px rgba(94,230,240,.35);pointer-events:none}
.head{z-index:10;position:absolute;left:0;top:0;width:${W}px;text-align:center;transform-origin:50% 50%}
.head .scrim{position:absolute;left:50%;top:50%;width:1700px;height:760px;margin:-380px 0 0 -850px;border-radius:50%;background:radial-gradient(ellipse at center,rgba(6,10,24,.62) 0%,rgba(6,10,24,.35) 45%,transparent 70%)}
.head .lead{position:relative;font-size:250px;line-height:.9;font-weight:600;letter-spacing:-.03em;color:#5EE6F0;text-shadow:0 0 30px rgba(94,230,240,.55),0 0 80px rgba(94,230,240,.35);margin-bottom:26px}
.head h1{position:relative;margin:0;font-size:148px;line-height:1.02;font-weight:600;letter-spacing:-.035em}
.head h1 .ln{display:block;white-space:nowrap}
.head h1 .w{display:inline-block;margin-right:.22em}
.head h1 .w:last-child{margin-right:0}
.glowbg{position:absolute;inset:0;opacity:0}
.logo-wrap{z-index:11;position:absolute;left:0;top:0;transform-origin:0 0}
.logo-wrap .logo{display:block;width:1000px;height:auto}
#mark{z-index:11;position:absolute;left:56px;top:40px;width:230px}#mark .logo{width:230px;height:auto}
#disclosure{z-index:12;position:absolute;left:48px;bottom:40px;font-size:24px;color:#C9D1EA;letter-spacing:.01em}
#disclosure span{display:inline-block;padding:10px 22px;border-radius:999px;background:rgba(6,10,24,.82)}
#url{z-index:12;position:absolute;left:0;right:0;top:800px;text-align:center}
#url span{display:inline-block;padding:18px 40px;border-radius:999px;font-size:34px;font-weight:600;color:#062A2C;background:#5EE6F0;box-shadow:0 0 34px rgba(94,230,240,.5)}
#black{z-index:20;position:absolute;inset:0;background:#05070F;opacity:0}
</style></head><body><div id="stage">
<img class="plate" id="plA"><img class="plate" id="plB">
<div class="glowbg" id="glow"></div>
${['g', 'b', 'd'].map(id => `<div class="phone" id="ph-${id}"><div class="screen"><div class="status"><span class="time">9:41</span>
<svg width="78" height="14" viewBox="0 0 78 14"><g fill="#fff"><rect x="0" y="9" width="3.4" height="5" rx="1"/><rect x="5" y="6.5" width="3.4" height="7.5" rx="1"/><rect x="10" y="4" width="3.4" height="10" rx="1"/><rect x="15" y="1" width="3.4" height="13" rx="1"/></g>
<path d="M30 5.2a9.5 9.5 0 0 1 13 0M32.4 7.8a6 6 0 0 1 8.2 0M34.8 10.4a2.6 2.6 0 0 1 3.4 0" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>
<rect x="50.5" y="1.5" width="23" height="11" rx="3.2" stroke="#fff" stroke-opacity=".45" fill="none"/><rect x="52.5" y="3.5" width="17" height="7" rx="1.8" fill="#fff"/></svg></div>
<div class="island"></div><div class="view dim"></div><div class="view sharp"></div><div class="ripple"></div><div class="finger"></div></div></div>`).join('')}
<div id="heads"></div>
<div class="logo-wrap" id="logo1">${logoSvg}</div><div class="logo-wrap" id="logo2">${logoSvg}</div>
<div id="mark">${logoSvg}</div>
<div id="url"><span>Try it: roundsdrinks.onrender.com</span></div>
<div id="disclosure"><span>The real Rounds app in demo mode. Payments are simulated.</span></div>
<div id="black"></div>
</div><script>
const T = ${JSON.stringify(T)};
const W = ${W}, H = ${H};
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, p) => a + (b - a) * p;
const io = p => { p = clamp(p); return p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
const outE = p => 1 - Math.pow(1 - clamp(p), 3);
const outQ = p => 1 - Math.pow(1 - clamp(p), 5);
const ramp = (t, a, b) => clamp((t - a) / (b - a));
const $ = id => document.getElementById(id);
// Eased keyframes over objects with numeric fields.
function keys(t, ks, def) {
  if (!ks.length) return def;
  if (t <= ks[0][0]) return { ...ks[0][1] };
  for (let i = 1; i < ks.length; i++) if (t <= ks[i][0]) {
    const [t0, a] = ks[i - 1], [t1, b] = ks[i], p = t1 > t0 ? io((t - t0) / (t1 - t0)) : 1;
    return Object.fromEntries(Object.keys(b).map(k => [k, lerp(a[k] ?? b[k], b[k], p)]));
  }
  return { ...ks[ks.length - 1][1] };
}

// ---- headlines ----
const heads = T.heads.map((h, i) => {
  const el = document.createElement('div'); el.className = 'head'; el.id = 'h' + i;
  let words = 0;
  const line = l => '<span class="ln">' + l.split(' ').map(w => {
    words++;
    const acc = h.accent && h.accent.split(' ').includes(w);
    const last = h.accentLast && l === h.lines[h.lines.length - 1];
    const col = acc ? h.accentColor : last ? '#5EE6F0' : (h.color || '#F4F6FF');
    const glow = acc ? 'text-shadow:0 0 26px ' + h.accentColor + '88,0 0 70px ' + h.accentColor + '55;' : last ? 'text-shadow:0 0 26px rgba(94,230,240,.55);' : h.color ? 'text-shadow:0 0 30px ' + h.color + '66;' : '';
    return '<span class="w" style="color:' + col + ';' + glow + '">' + w + '</span>';
  }).join(' ') + '</span>';
  el.innerHTML = '<div class="scrim"></div>' + (h.lead ? '<div class="lead">' + h.lead + '</div>' : '') + '<h1' + (h.size ? ' style="font-size:' + h.size + 'px"' : '') + '>' + h.lines.map(line).join('') + '</h1>';
  $('heads').appendChild(el); return el;
});
function headsAt(t) {
  T.heads.forEach((h, i) => {
    const el = heads[i];
    if (t < h.tin - .01 || t > h.tout + T.RACK + .05) { el.style.display = 'none'; return; }
    el.style.display = '';
    const pin = io(ramp(t, h.tin, h.tin + T.RACK)), pout = io(ramp(t, h.tout, h.tout + T.RACK));
    const ht = el.offsetHeight, cy = h.y || 540;
    // In: grows from 0.82 and sharpens. Out: shrinks toward the top-left corner, blurs and fades (the WATCH corner label, gone).
    const s = lerp(.82, 1, pin) * lerp(1, .32, pout);
    const x = lerp(0, -660, pout), y = cy - ht / 2 + lerp(0, -400, pout);
    el.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + s + ')';
    el.style.opacity = pin * (1 - pout);
    const blur = 14 * (1 - pin) + 10 * pout;
    el.style.filter = blur > .1 ? 'blur(' + blur + 'px)' : 'none';
    el.querySelectorAll('.w').forEach((w, k) => { const p = outQ((t - h.tin - .1 - k * .07) / .55); w.style.opacity = p; w.style.transform = 'translateY(' + 36 * (1 - p) + 'px)'; });
    const lead = el.querySelector('.lead'); if (lead) { const p = outE(ramp(t, h.tin, h.tin + .5)); lead.style.opacity = p; }
  });
  // Role glow behind the value cards.
  const card = T.heads.find(h => h.glow && t >= h.tin && t <= h.tout + T.RACK);
  const g = $('glow');
  if (card) { g.style.background = 'radial-gradient(ellipse 60% 55% at 50% 50%,' + card.glow + '2e,transparent 70%)'; g.style.opacity = io(ramp(t, card.tin, card.tin + .6)) * (1 - io(ramp(t, card.tout, card.tout + T.RACK))); }
  else g.style.opacity = 0;
}

// ---- 3D plates ----
const plateSrc = (p, t) => { const ft = (p.first || 0) + (p.hold && t < p.t0 ? 0 : Math.max(0, Math.min(t, p.freeze ?? 1e9) - p.t0)); return 'plates/' + p.name + '/' + String(Math.min(Math.round(ft * 30), p.name === 'a1' ? 149 : p.name === 'a2' ? 137 : 65)).padStart(4, '0') + '.jpg'; };
const loads = [];
function setImg(el, src) { if (el.dataset.src !== src) { el.dataset.src = src; el.src = src; loads.push(el.decode().catch(() => {})); } }
function platesAt(t) {
  const on = T.plates.filter(p => t >= p.from && t <= p.to);
  const st = keys(t, T.plateKeys, { blur: 0, dim: 1, s: 1 });
  const els = [$('plA'), $('plB')];
  els.forEach((el, i) => {
    const p = on[on.length - 1 - i];
    if (!p) { el.style.display = 'none'; return; }
    el.style.display = ''; setImg(el, plateSrc(p, t));
    // A crossfade where two plates overlap: the newer one fades in over the rack.
    const o = i === 0 && on.length > 1 ? io(ramp(t, p.from, p.from + T.RACK)) : 1;
    el.style.opacity = o; el.style.zIndex = i === 0 ? 2 : 1;
    el.style.filter = 'blur(' + st.blur + 'px) brightness(' + st.dim + ')';
    el.style.transform = 'scale(' + (st.s * (1 + st.blur / 600)) + ')';
  });
}

// ---- phones ----
const SLOTS = 4;
for (const side of ['g', 'b', 'd']) for (const v of $('ph-' + side).querySelectorAll('.view')) for (let i = 0; i < SLOTS; i++) v.insertAdjacentHTML('beforeend', '<div class="slot"><img></div>');
const lastSrc = e => e.src || (e.srcs && e.srcs[e.srcs.length - 1]) || (e.loop && e.loop[0]) || (e.jump && e.jump.after);
// Layers: {src, o, top, bottom, dy, dx}
function layers(side, t) {
  const list = T.S[side]; let i = -1;
  for (let k = 0; k < list.length; k++) if (list[k].t <= t) i = k;
  if (i < 0) return [];
  const e = list[i], since = t - e.t;
  if (e.srcs) return [{ src: e.srcs[clamp(Math.floor(since / e.dur * e.srcs.length), 0, e.srcs.length - 1)], o: 1 }];
  if (e.loop) return [{ src: e.loop[Math.floor(since * 30) % e.loop.length], o: 1 }];
  if (e.jump) {
    // The waiting rows slide down one row, leaving a gap; then the new order fades into the gap at the top.
    const j = e.jump, p = io(since / (j.dur * .55)), q = outE(ramp(since, j.dur * .45, j.dur)), shift = j.dh * p;
    return [{ src: j.before, o: 1, top: 0, bottom: j.y0 }, { src: j.after, o: q, top: 0, bottom: j.y0 },
      { src: j.before, o: 1, top: j.y0 + shift, bottom: 844, dy: shift },
      { src: j.after, o: q, top: j.y0, bottom: j.y0 + j.dh, dx: -30 * (1 - q) }];
  }
  if (e.fade && i > 0 && since < e.fade) return [{ src: lastSrc(list[i - 1]), o: 1 }, { src: e.src, o: io(since / e.fade) }];
  return [{ src: e.src, o: 1 }];
}
function fillView(view, ls) {
  const slots = view.children;
  for (let i = 0; i < SLOTS; i++) {
    const s = slots[i], L = ls[i];
    if (!L) { s.style.display = 'none'; continue; }
    s.style.display = ''; const top = L.top ?? 0, bottom = L.bottom ?? 844;
    s.style.top = top + 'px'; s.style.height = (bottom - top) + 'px'; s.style.opacity = L.o;
    const img = s.firstChild; img.style.top = (-top + (L.dy || 0)) + 'px'; img.style.left = (L.dx || 0) + 'px';
    setImg(img, 'rec/' + L.src);
  }
}
function finger(side, t) {
  const taps = T.TAPS[side];
  const next = taps.find(x => x.t >= t), prev = [...taps].reverse().find(x => x.t < t);
  let f = null, r = null;
  if (next && t >= next.t - next.approach) {
    const p = io((t - (next.t - next.approach)) / next.approach);
    f = { x: lerp(next.x + 60, next.x, p), y: lerp(next.y + 150, next.y, p), o: outE(p * 1.8), s: 1 - .2 * clamp(1 - (next.t - t) / .12) };
  } else if (prev && t - prev.t < .8) {
    const since = t - prev.t; f = { x: prev.x, y: prev.y, o: 1 - outE((since - .35) / .4), s: .8 + .2 * outE(since / .2) };
  }
  if (prev && t - prev.t < .7) {
    const p = (t - prev.t) / .7, sc = T.S[side].find(e => e.t > prev.t && e.t <= prev.t + .7);
    const cut = sc ? 1 - clamp((t - sc.t) / .12) : 1;   // the ripple clears as the screen changes
    r = { x: prev.x, y: prev.y, s: 1 + 1.4 * outQ(p), o: .9 * (1 - p) * cut }; if (r.o < .01) r = null; }
  return { f, r };
}
const FULL = { x: 0, y: 0, w: 390, h: 844, k: 0 };
function phonesAt(t) {
  for (const side of ['g', 'b', 'd']) {
    const el = $('ph-' + side), ks = T.P[side];
    if (!ks.length || t < ks[0][0] - .001) { el.style.display = 'none'; continue; }
    const P = keys(t, ks);
    if (P.o < .005 || P.cx < -700 || P.cx > 2700) { el.style.display = 'none'; continue; }
    el.style.display = '';
    el.style.transform = 'translate(' + P.cx + 'px,' + P.cy + 'px) scale(' + P.s + ') translate(-209px,' + -(58 + P.fy) + 'px)';
    el.style.opacity = P.o;
    el.style.filter = (P.blur > .2 ? 'blur(' + (P.blur / P.s) + 'px) ' : '') + (P.dim < .999 ? 'brightness(' + P.dim + ')' : '');
    el.style.zIndex = P.blur < 3 ? 4 : 3;
    const ls = layers(side, t), [dim, sharp] = el.querySelectorAll('.view');
    fillView(dim, ls); fillView(sharp, ls);
    const sp = keys(t, T.SP[side], FULL);
    const k = clamp(sp.k);
    dim.style.filter = k > .01 ? 'brightness(' + (1 - .47 * k) + ') blur(' + (2.6 * k) + 'px)' : 'none';
    if (k > .01) { sharp.style.display = ''; sharp.style.clipPath = 'inset(' + sp.y + 'px ' + (390 - sp.x - sp.w) + 'px ' + (844 - sp.y - sp.h) + 'px ' + sp.x + 'px round 14px)'; }
    else sharp.style.display = 'none';
    const { f, r } = finger(side, t), fe = el.querySelector('.finger'), re = el.querySelector('.ripple');
    if (f) { fe.style.display = ''; fe.style.left = f.x + 'px'; fe.style.top = 44 + f.y + 'px'; fe.style.opacity = f.o; fe.style.transform = 'scale(' + f.s + ')'; } else fe.style.display = 'none';
    if (r) { re.style.display = ''; re.style.left = r.x + 'px'; re.style.top = 44 + r.y + 'px'; re.style.opacity = r.o; re.style.transform = 'scale(' + r.s + ')'; } else re.style.display = 'none';
  }
}

// ---- logos ----
const LOGO_W = 1000, LOGO_H = 1000 * 116 / 374;
const anims = {};
function logoAnims(id) { if (!anims[id]?.length) { anims[id] = document.getAnimations().filter(a => a.effect?.target?.closest?.('#' + id)); anims[id].forEach(a => a.pause()); } return anims[id]; }
function logosAt(t) {
  [['logo1', T.logos[0]], ['logo2', T.logos[1]]].forEach(([id, L]) => {
    const el = $(id);
    if (!L || t < L.from || t > L.to) { el.style.display = 'none'; return; }
    el.style.display = '';
    for (const a of logoAnims(id)) a.currentTime = clamp(t - L.start, 0, 4) * 1000;
    // Grows in slightly as it writes; leaves like a headline (A3 into A4).
    const pin = outE(ramp(t, L.start, L.start + 1.2)), pout = L.out ? io(ramp(t, L.out, L.out + .5)) : 0;
    const k = L.w / LOGO_W * lerp(.94, 1, pin) * lerp(1, .5, pout);
    el.style.transform = 'translate(' + (L.cx - LOGO_W * k / 2) + 'px,' + (L.cy - LOGO_H * k / 2) + 'px) scale(' + k + ')';
    el.style.opacity = 1 - pout; el.style.filter = pout > .01 ? 'blur(' + 12 * pout + 'px)' : 'none';
  });
  const M = T.marks[0], m = $('mark');
  const mo = outE(ramp(t, M.from, M.from + .6)) * (1 - io(ramp(t, M.to - .3, M.to + .2)));
  m.style.display = mo > .01 ? '' : 'none'; m.style.opacity = .9 * mo;
  if (mo > .01) for (const a of logoAnims('mark')) a.currentTime = 4000;
}
function extrasAt(t) {
  for (const id of ['disclosure', 'url']) {
    const xs = T.extras.filter(x => x.id === id); let o = 0;
    for (const x of xs) o = Math.max(o, outE(ramp(t, x.from, x.from + .5)) * (1 - io(ramp(t, x.to - .5, x.to))));
    const el = $(id); el.style.opacity = o; el.style.display = o > .01 ? '' : 'none';
    if (id === 'url') el.querySelector('span').style.transform = 'scale(' + (.92 + .08 * o) + ')';
  }
  $('black').style.opacity = Math.max(1 - outE(ramp(t, 0, .5)), io(ramp(t, T.TOTAL - .6, T.TOTAL)));
}
window.ready = async () => { await document.fonts.ready; document.getAnimations().forEach(a => a.pause()); return T.TOTAL; };
window.render = async t => {
  loads.length = 0;
  platesAt(t); phonesAt(t); headsAt(t); logosAt(t); extrasAt(t);
  // The corner mark blurs while a phone is the subject.
  const watching = ['g', 'b', 'd'].some(s => { const ks = T.P[s]; if (!ks.length || t < ks[0][0]) return false; const P = keys(t, ks); return P.o > .5 && P.blur < 4; });
  $('mark').style.filter = watching ? 'blur(2px) brightness(.6)' : 'none';
  await Promise.all(loads);
};
</script></body></html>`;
await writeFile(dir + '/short-stage.html', html);
if (process.env.SHEET === 'only') process.exit(0);

const out = dir + '/out';
const frames = Math.round(TOTAL * FPS);
const only = process.env.FRAMES ? process.env.FRAMES.split(',').map(Number) : null;
if (!only) { await rm(out, { recursive: true, force: true }); }
await mkdir(out, { recursive: true });
const todo = only || [...Array(frames).keys()];
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const started = Date.now();
await Promise.all([...Array(workers).keys()].map(async w => {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  page.on('pageerror', e => console.error('page error', e.message));
  await page.goto('file://' + dir + '/short-stage.html');
  await page.evaluate(() => window.ready());
  for (let j = w; j < todo.length; j += workers) {
    const f = todo[j];
    await page.evaluate(t => window.render(t), f / FPS);
    await page.screenshot({ path: `${out}/${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 93 });
    if (w === 0 && j % 300 === 0) console.log('frame', f, 'of', frames, ((Date.now() - started) / 1000).toFixed(0) + 's');
  }
}));
console.log('rendered', todo.length, 'frames in', ((Date.now() - started) / 1000).toFixed(0), 's;', frames, 'frames total,', TOTAL.toFixed(2), 's');
await browser.close();
