// Renders the 1920x1080 walkthrough film from record2.mjs's edit list, one exact frame at a time (30 fps).
// The film follows one focus system: every moment is either READ (the headline is blown up and is the only sharp, bright
// thing; the phones are blurred and dimmed behind it) or WATCH (the acting phone is pushed in until it fills the frame;
// a spotlight keeps the one control or row that matters bright while the rest of the screen dims and softens; the
// headline is gone). Each shot is READ, then a 0.6 s eased rack focus, then WATCH. Chapter cards with a big numeral and
// the closing value cards are READ only. The logo is the app's own (public/index.html and public/styles.css): the ring
// is traced, the mug drops and fills once, and "Rounds" is written in neon.
// Usage: node compose3.mjs <work dir with edit.json and rec/> [logo dir, unused] [workers]
// FRAMES=0,300,900 renders only those frames; STILLS=1 renders one still per shot (the animatic) to <work dir>/anim/.
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';

const dir = process.argv[2], workers = Number(process.argv[4] || 2);
const E = JSON.parse(await readFile(dir + '/edit.json', 'utf8'));
const out = dir + (process.env.OUT || '/out3');
if (!process.env.FRAMES) { await rm(out, { recursive: true, force: true }); }
await mkdir(out, { recursive: true });

// The logo: markup from the app's page, styles from the app's stylesheet.
const pub = new URL('../../public/', import.meta.url);
const indexHtml = await readFile(new URL('index.html', pub), 'utf8');
const stylesCss = await readFile(new URL('styles.css', pub), 'utf8');
const logoSvg = indexHtml.slice(indexHtml.indexOf('<svg class="logo"'), indexHtml.indexOf('</svg>', indexHtml.indexOf('<svg class="logo"')) + 6);
const logoCss = stylesCss.slice(stylesCss.indexOf('/* Brand: the ring sign'), stylesCss.indexOf('/* The rest of the app borrows'));

E.duration = E.outro + 11.5;
const W = 1920, H = 1080, RACK = .6;
const SIDES = ['g', 'd', 'b', 'm'];
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Instrument;font-weight:400;src:url(instrument-sans-latin-400-normal.woff2)}
@font-face{font-family:Instrument;font-weight:600;src:url(instrument-sans-latin-600-normal.woff2)}
@font-face{font-family:'Pacifico';font-weight:400;src:url(pacifico-latin-400-normal.woff2)}
${logoCss}
#mark .logo,#mark .logo *{animation:none!important}
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#0B1226;overflow:hidden}
#stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:Instrument,system-ui,sans-serif;color:#EEF2FF;
 background:radial-gradient(ellipse 80% 75% at 50% 50%,#131D44 0%,#0B1226 58%,#060A18 100%)}
.glow{position:absolute;inset:0;opacity:0}
#glow-guest{background:radial-gradient(circle 700px at 50% 52%,rgba(94,230,240,.13),transparent 70%)}
#glow-bartender{background:radial-gradient(circle 700px at 50% 52%,rgba(242,178,58,.12),transparent 70%)}
#glow-manager{background:radial-gradient(circle 700px at 50% 52%,rgba(255,95,168,.12),transparent 70%)}
#vignette{position:absolute;inset:0;background:radial-gradient(ellipse 90% 90% at 50% 50%,transparent 62%,rgba(0,0,0,.4) 100%);pointer-events:none}
.logo{height:auto}
#big{position:absolute;left:0;top:0;transform-origin:0 0}
#big .logo,#mark .logo{display:block;width:1000px;height:auto}
#mark{position:absolute;left:58px;top:38px;transform-origin:0 0}
/* Phones */
.phone{position:absolute;left:0;top:0;width:418px;height:916px;transform-origin:0 0;border-radius:66px;padding:14px;
 background:linear-gradient(145deg,#3A4466 0%,#141A30 30%,#0B0F1E 60%,#2B3352 100%)}
.phone::before{content:"";position:absolute;inset:4px;border-radius:62px;background:#000}
.phone.g{box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(94,230,240,.8),0 0 46px rgba(94,230,240,.28),0 50px 120px rgba(0,0,0,.65)}
.phone.d{box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(178,150,255,.85),0 0 46px rgba(160,130,255,.3),0 50px 120px rgba(0,0,0,.65)}
.phone.b{box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(242,178,58,.85),0 0 46px rgba(242,178,58,.28),0 50px 120px rgba(0,0,0,.65)}
.phone.m{box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(255,95,168,.85),0 0 46px rgba(255,95,168,.28),0 50px 120px rgba(0,0,0,.65)}
.screen{position:relative;width:390px;height:888px;border-radius:52px;overflow:hidden;background:#0F1630}
.status{position:absolute;left:0;top:0;width:390px;height:44px;background:#0F1630;z-index:2}
.status .time{position:absolute;left:38px;top:13px;font-size:16px;font-weight:600;color:#fff;letter-spacing:.01em}
.status svg{position:absolute;right:30px;top:15px}
.island{position:absolute;left:50%;top:9px;width:112px;height:31px;margin-left:-56px;border-radius:20px;background:#000;z-index:3}
.layer{position:absolute;left:0;top:44px;width:390px;height:844px}
.layer img{position:absolute;left:0;top:0;width:390px;height:844px}
.spot{z-index:1}
.finger{position:absolute;left:0;top:0;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;z-index:4;
 background:radial-gradient(circle,rgba(255,255,255,.55) 0%,rgba(255,255,255,.32) 60%,rgba(255,255,255,.18) 100%);
 border:2px solid rgba(255,255,255,.85);box-shadow:0 4px 14px rgba(0,0,0,.35),0 0 0 1px rgba(0,0,0,.15)}
.ripple{position:absolute;left:0;top:0;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;z-index:4;border:3px solid currentColor;box-shadow:0 0 16px currentColor}
.name{position:absolute;left:0;top:0;padding:10px 26px;border-radius:999px;background:rgba(8,12,30,.85);border:2px solid currentColor;font-size:34px;font-weight:600;white-space:nowrap}
/* Headlines and cards */
.head{z-index:10;position:absolute;left:0;top:0;width:${W}px;height:${H}px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;pointer-events:none}
.head h1{margin:0;font-weight:600;line-height:1.02;letter-spacing:-.03em;color:#F6F8FF}
.head .ln{display:block;white-space:nowrap}
.head .w{display:inline-block;margin:0 .12em}
.head .num{font-size:300px;line-height:.9;font-weight:600;letter-spacing:-.04em;margin-bottom:10px}
.guest-c{color:#5EE6F0}.bartender-c{color:#F2B23A}.manager-c{color:#FF5FA8}
.num.guest-c{text-shadow:0 0 30px rgba(94,230,240,.65),0 0 90px rgba(94,230,240,.35)}
.num.bartender-c{text-shadow:0 0 30px rgba(242,178,58,.65),0 0 90px rgba(242,178,58,.35)}
.num.manager-c{text-shadow:0 0 30px rgba(255,95,168,.65),0 0 90px rgba(255,95,168,.35)}
h1 .guest-c{text-shadow:0 0 34px rgba(94,230,240,.45)}h1 .bartender-c{text-shadow:0 0 34px rgba(242,178,58,.45)}h1 .manager-c{text-shadow:0 0 34px rgba(255,95,168,.45)}
#endline{position:absolute;left:0;right:0;top:640px;text-align:center;font-size:84px;font-weight:600;letter-spacing:-.025em;color:#F6F8FF}
#cta{position:absolute;left:0;right:0;top:800px;text-align:center}
#cta span{display:inline-block;padding:18px 40px;border-radius:999px;font-size:34px;font-weight:600;color:#062A2C;background:#5EE6F0;box-shadow:0 0 34px rgba(94,230,240,.5)}
#disc{position:absolute;left:0;right:0;bottom:34px;text-align:center;font-size:22px;color:#9AA5C6;letter-spacing:.01em}
</style></head><body><div id="stage">
<div class="glow" id="glow-guest"></div><div class="glow" id="glow-bartender"></div><div class="glow" id="glow-manager"></div>
${SIDES.map(id => `<div class="phone ${id}" id="${id}"><div class="screen"><div class="status"><span class="time">9:41</span>
<svg width="78" height="14" viewBox="0 0 78 14"><g fill="#fff"><rect x="0" y="9" width="3.4" height="5" rx="1"/><rect x="5" y="6.5" width="3.4" height="7.5" rx="1"/><rect x="10" y="4" width="3.4" height="10" rx="1"/><rect x="15" y="1" width="3.4" height="13" rx="1"/></g>
<path d="M30 5.2a9.5 9.5 0 0 1 13 0M32.4 7.8a6 6 0 0 1 8.2 0M34.8 10.4a2.6 2.6 0 0 1 3.4 0" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>
<rect x="50.5" y="1.5" width="23" height="11" rx="3.2" stroke="#fff" stroke-opacity=".45" fill="none"/><rect x="52.5" y="3.5" width="17" height="7" rx="1.8" fill="#fff"/><rect x="75" y="5" width="1.6" height="4" rx=".8" fill="#fff" fill-opacity=".45"/></svg></div>
<div class="island"></div><div class="layer base"><img class="a"><img class="b"></div><div class="layer spot"><img class="a"><img class="b"></div><div class="ripple"></div><div class="finger"></div></div></div>`).join('')}
${[['g', '#5EE6F0', 'Maya'], ['d', '#B296FF', 'Dev'], ['b', '#F2B23A', 'Sam']].map(([id, c, nm]) => `<div class="name" id="name-${id}" style="color:${c}"><span style="color:#F6F8FF">${nm}</span></div>`).join('')}
<div id="heads"></div>
<div id="mark">${logoSvg}</div>
<div id="big">${logoSvg}</div>
<div id="endline">Faster service. More rounds. Bigger tips.</div>
<div id="cta"><span>Try it: roundsdrinks.onrender.com</span></div>
<div id="disc">The real Rounds app in demo mode. Payments are simulated.</div>
<div id="vignette"></div><div id="black" style="position:absolute;inset:0;background:#05080F;opacity:0"></div>
</div><script>
const E = ${JSON.stringify(E)};
const RACK = ${RACK};
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, p) => a + (b - a) * p;
const io = p => { p = clamp(p); return p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
const outE = p => 1 - Math.pow(1 - clamp(p), 3);
const outQ = p => 1 - Math.pow(1 - clamp(p), 5);
const ramp = (t, a, b) => clamp((t - a) / (b - a));
const SIDE_COL = { g: '#5EE6F0', d: '#B296FF', b: '#F2B23A', m: '#FF5FA8' };
const $ = id => document.getElementById(id);

// ---- The beats: the edit's shots and cards, then the three value cards. ----
// For guests (friends and family), not bar owners: no business pitch.
// [role, words in the role colour, the rest of line 1, line 2]
const VALUES = [['guest', 'Guests:', '', 'skip the wait.'], ['bartender', 'Tip more:', 'you get served faster,', 'they earn more.']];
const VALUE_DUR = 3.0, END_AT = E.outro + VALUES.length * VALUE_DUR;
const beats = [...E.shots, ...VALUES.map((v, i) => ({ kind: 'value', t: E.outro + i * VALUE_DUR, role: v[0], lines: [v[1], v[2], v[3]] }))];
beats.forEach((b, i) => { b.end = i + 1 < beats.length ? beats[i + 1].t : END_AT; });
const beatAt = t => { let i = -1; for (let k = 0; k < beats.length; k++) if (beats[k].t <= t) i = k; return i; };

// ---- Spotlights: the latest spot of a side inside one shot ----
function spotsIn(b, side) { return E.spots.filter(s => s.side === side && s.t >= b.t - .001 && s.t < b.end); }
function spotState(b, side, t) {
  const list = spotsIn(b, side).filter(s => s.t <= t);
  if (!list.length) return { w: 0, box: null };
  const cur = list[list.length - 1], prev = list[list.length - 2];
  if (!cur.box) { const fade = prev && prev.box ? 1 - io(ramp(t, cur.t, cur.t + .3)) : 0; return { w: fade, box: prev && prev.box && !prev.box.none ? prev.box : null, layer: prev && prev.box && prev.box.none ? 0 : 1 }; }
  if (prev && prev.box) {
    const p = io(ramp(t, cur.t, cur.t + .5)), a = prev.box, c = cur.box;
    // A "none" spot (a tap on a jargon button) dims the whole screen: the sharp layer fades out instead of moving.
    if (c.none) return { w: 1, box: a.none ? null : a, layer: a.none ? 0 : 1 - io(ramp(t, cur.t, cur.t + .35)) };
    if (a.none) return { w: 1, box: c, layer: io(ramp(t, cur.t, cur.t + .35)) };
    return { w: 1, box: { x: lerp(a.x, c.x, p), y: lerp(a.y, c.y, p), w: lerp(a.w, c.w, p), h: lerp(a.h, c.h, p) } };
  }
  if (cur.box.none) return { w: io(ramp(t, cur.t, cur.t + .35)), box: null, layer: 0 };
  return { w: io(ramp(t, cur.t, cur.t + .35)), box: cur.box };
}
// Where the pushed-in camera looks (screenshot y): it follows the spotlights of the shot.
function followFy(b, side, t) {
  const list = spotsIn(b, side).filter(s => s.box);
  if (!list.length) return b.fy ?? 422;
  const c = s => s.box.y + s.box.h / 2;
  let fy = c(list[0]);
  for (let i = 1; i < list.length; i++) fy = lerp(fy, c(list[i]), io(ramp(t, list[i].t - .05, list[i].t + .55)));
  return fy;
}

// ---- Phone placement for one beat. (fx, fy): the screenshot point placed at (cx, cy). ----
const HIDE = { cx: 960, cy: 540, s: .92, fy: 422, r: 0, o: 0, blur: 24, dim: .35, sw: 0 };
function beatPhone(b, side, t) {
  if (!b || b.kind !== 'shot') return { ...HIDE };
  const Wt = io(ramp(t, b.watch - RACK, b.watch));
  if (side === b.side) {
    const zoom = b.zoom, restCx = b.other ? 1290 : 960, watchCx = b.other ? 1180 : 960;
    let fy = followFy(b, side, t);
    const lo = 540 / zoom - 58 + 6, hi = 858 - 540 / zoom - 6;
    fy = lo > hi ? 422 : clamp(fy, lo, hi);
    const sp = spotState(b, side, t);
    return { cx: lerp(restCx, watchCx, Wt), cy: 540, s: lerp(.92, zoom, Wt), fy: lerp(422, fy, Wt), r: 0, o: 1,
      blur: 24 * (1 - Wt), dim: lerp(.35, 1, Wt), sw: sp.w * Wt, box: sp.box, layer: sp.layer ?? 1, w: Wt };
  }
  if (side === b.other) return { cx: lerp(620, 470, Wt), cy: 560, s: lerp(.86, .8, Wt), fy: 422, r: lerp(-3, -6, Wt), o: 1, blur: 22, dim: .35, sw: 0, w: 0 };
  return { ...HIDE };
}
function phoneAt(t, side) {
  const i = beatAt(t);
  let P = beatPhone(beats[i], side, t);
  if (i > 0 && t < beats[i].t + RACK) {
    const Q = beatPhone(beats[i - 1], side, t), k = io((t - beats[i].t) / RACK);
    const box = P.sw >= Q.sw * (1 - k) ? P.box : Q.box;
    const mix = Object.fromEntries(Object.keys(HIDE).map(key => [key, lerp(Q[key], P[key], k)]));
    // A phone that comes in or goes out keeps the geometry of the beat where it is visible.
    if (Q.o === 0 && P.o > 0) Object.assign(mix, { cx: P.cx, cy: P.cy, s: P.s, fy: P.fy, r: P.r });
    if (P.o === 0 && Q.o > 0) Object.assign(mix, { cx: Q.cx, cy: Q.cy, s: Q.s, fy: Q.fy, r: Q.r });
    P = { ...mix, box, layer: P.sw >= Q.sw * (1 - k) ? (P.layer ?? 1) : (Q.layer ?? 1), w: lerp(Q.w || 0, P.w || 0, k) };
  }
  return P;
}

// ---- Screens ----
const lastSrc = e => e.srcs ? e.srcs[e.srcs.length - 1] : e.src;
function screen(t, side) {
  const list = E.screens[side]; let i = 0; if (!list.length) return { a: null, mix: 0 };
  while (i + 1 < list.length && list[i + 1].t <= t) i++;
  const e = list[i];
  if (e.loop) { const k = Math.floor((((t - e.t) % e.loop) + e.loop) % e.loop / e.loop * e.srcs.length); const src = e.srcs[clamp(k, 0, e.srcs.length - 1)];
    if (e.fade > 0 && i > 0 && t - e.t < e.fade) return { a: lastSrc(list[i - 1]), b: src, mix: io((t - e.t) / e.fade) }; return { a: src, mix: 0 }; }
  if (e.srcs) return { a: e.srcs[clamp(Math.floor((t - e.t) / e.dur * e.srcs.length), 0, e.srcs.length - 1)], mix: 0 };
  if (e.fade > 0 && i > 0 && t - e.t < e.fade) return { a: lastSrc(list[i - 1]), b: e.src, mix: io((t - e.t) / e.fade) };
  return { a: e.src, mix: 0 };
}

// ---- Finger ----
function finger(t, side) {
  const taps = E.taps.filter(x => x.side === side);
  const next = taps.find(x => x.t >= t), prev = [...taps].reverse().find(x => x.t < t);
  const GLIDE = .7, HOLD = 3;
  let f = null;
  if (next && t >= next.t - GLIDE) {
    const chained = prev && next.t - prev.t < HOLD;
    const from = chained ? prev : { x: next.x + 70, y: next.y + 170 };
    const p = io((t - (next.t - GLIDE)) / GLIDE);
    const arc = Math.sin(Math.PI * p) * (chained ? 26 : 0);
    const dx = next.x - from.x, dy = next.y - from.y, len = Math.hypot(dx, dy) || 1;
    f = { x: lerp(from.x, next.x, p) - dy / len * arc, y: lerp(from.y, next.y, p) + dx / len * arc,
      o: chained ? 1 : outE(p * 1.6), s: 1 - .2 * clamp(1 - (next.t - t) / .14) };
  } else if (prev) {
    const since = t - prev.t, chained = next && next.t - prev.t < HOLD;
    const o = chained ? 1 : 1 - outE((since - .45) / .4);
    if (o > 0) f = { x: prev.x, y: prev.y, o, s: .8 + .2 * outE(since / .22) };
  }
  let r = null;
  if (prev && t - prev.t < .7) { const p = (t - prev.t) / .7; r = { x: prev.x, y: prev.y, s: 1 + 1.4 * outQ(p), o: .9 * (1 - p) }; }
  return { f, r };
}

// ---- Headlines, chapter cards and value cards (READ) ----
const words = line => line.split(' ').map(w => '<span class="w">' + w + '</span>').join('');
function buildHeads() {
  $('heads').innerHTML = beats.map((b, i) => {
    if (b.kind === 'card') return '<div class="head" id="h' + i + '"><div class="num ' + b.role + '-c"><span class="w">' + b.n + '</span></div><h1 style="font-size:150px"><span class="ln">' + words(b.title) + '</span></h1></div>';
    if (b.kind === 'value') return '<div class="head" id="h' + i + '"><h1><span class="ln"><span class="' + b.role + '-c">' + words(b.lines[0]) + '</span>' + (b.lines[1] ? ' ' + words(b.lines[1]) : '') + '</span><span class="ln">' + words(b.lines[2]) + '</span></h1></div>';
    return '<div class="head" id="h' + i + '"><h1>' + b.title.split('|').map(l => '<span class="ln">' + words(l) + '</span>').join('') + '</h1></div>';
  }).join('');
  // Hero size: as large as fits (at most 150 px for shots, 160 px for value cards), never under 120 px.
  beats.forEach((b, i) => {
    if (b.kind === 'card') return;
    const h = $('h' + i).querySelector('h1'), cap = b.kind === 'value' ? 160 : 150;
    h.style.fontSize = cap + 'px';
    const widest = Math.max(...[...h.querySelectorAll('.ln')].map(l => l.getBoundingClientRect().width));
    const size = Math.max(120, Math.min(cap, Math.floor(cap * (b.kind === 'value' ? 1760 : 1640) / widest)));
    h.style.fontSize = size + 'px'; b.size = size;
  });
}
function heads(t) {
  beats.forEach((b, i) => {
    const el = $('h' + i);
    const outStart = b.kind === 'shot' ? b.watch - RACK : b.end - .3, outEnd = b.kind === 'shot' ? b.watch : b.end;
    if (t < b.t || t > outEnd) { el.style.display = 'none'; return; }
    el.style.display = 'flex';
    const k = io(ramp(t, outStart, outEnd));
    el.style.opacity = 1 - k; el.style.filter = k > 0 ? 'blur(' + 14 * k + 'px)' : 'none';
    el.style.transform = 'scale(' + (1 - .14 * k) + ')';
    const start = b.t + (b.kind === 'shot' ? .2 : .25);
    el.querySelectorAll('.w').forEach((w, j) => {
      const p = outQ((t - start - j * .06) / .55);
      w.style.opacity = p; w.style.transform = 'translateY(' + 36 * (1 - p) + 'px)';
    });
  });
}

// ---- Logo: the intro sign, the corner mark, the end card sign ----
// The big sign is hidden with visibility, never display:none, which would cancel its paused animations.
let logoAnims = [];
function logo(t) {
  const big = $('big'), mark = $('mark');
  const MARK_W = 230, k = MARK_W / 1000;
  let a = null, x, y, w, o = 1;
  if (t < 5.2) {
    a = t * 1000;
    const p = io(ramp(t, 4.0, 5.0));
    w = lerp(1000, MARK_W, p); x = lerp(460, 58, p); y = lerp(540 - 155, 38, p);
    big.style.visibility = p >= 1 ? 'hidden' : 'visible'; mark.style.display = p >= 1 ? '' : 'none';
  } else if (t >= END_AT) {
    a = (t - END_AT) * 1000 + 150;
    w = 760; x = 960 - 380; y = 230; o = outE(ramp(t, END_AT, END_AT + .2));
    big.style.visibility = 'visible'; mark.style.display = 'none';
  } else { big.style.visibility = 'hidden'; mark.style.display = ''; }
  if (a !== null) {
    big.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + w / 1000 + ')'; big.style.opacity = o;
    for (const an of logoAnims) an.currentTime = a;
  }
  mark.style.transform = 'scale(' + k + ')';
  // The corner mark steps back while a card or value card fills the screen.
  const i = beatAt(t), b = beats[i];
  let mo = 1; if (b && b.kind !== 'shot') mo = .55;
  mark.style.opacity = mo * (t >= END_AT ? 0 : 1);
}

// ---- Glow, names, end card ----
function glow(t) {
  const b = beats[beatAt(t)], on = t >= 5 && t < END_AT + 1;
  for (const r of ['guest', 'bartender', 'manager']) { const el = $('glow-' + r); const target = on && b && b.role === r ? 1 : 0;
    el.style.opacity = target; }
}
function names(t, Z) {
  const i = beatAt(t), b = beats[i];
  for (const id of ['g', 'd', 'b']) {
    const el = $('name-' + id);
    let o = 0, x = 0, y = 0;
    if (b && b.kind === 'shot' && b.other && (id === b.side || id === b.other)) {
      const P = Z[id], wk = io(ramp(t, b.watch - RACK, b.watch)) * (1 - io(ramp(t, b.end, b.end + .3)));
      o = wk;
      if (id === b.side) { x = P.cx + 209 * P.s + 30; y = 70; }
      else { x = P.cx - 60; y = P.cy - (58 + P.fy) * P.s - 80; }
    }
    el.style.display = o < .01 ? 'none' : ''; el.style.opacity = o; el.style.transform = 'translate(' + x + 'px,' + y + 'px)';
  }
}
function endCard(t) {
  const lp = outQ(ramp(t, END_AT + 2.2, END_AT + 2.9));
  $('endline').style.opacity = t < END_AT ? 0 : lp; $('endline').style.transform = 'translateY(' + 30 * (1 - lp) + 'px)';
  const c = outE(ramp(t, END_AT + 3.0, END_AT + 3.6));
  $('cta').style.opacity = t < END_AT ? 0 : c; $('cta').style.transform = 'scale(' + (.94 + .06 * c) + ')';
  const first = E.disclosure ?? 1e9;
  const d1 = outE(ramp(t, first, first + .4)) * (1 - io(ramp(t, first + 3.0, first + 3.4)));
  const d2 = t >= END_AT ? outE(ramp(t, END_AT + 3.2, END_AT + 3.8)) : 0;
  $('disc').style.opacity = Math.max(d1, d2);
}

const loads = [];
function img(el, src, o) {
  el.style.opacity = src ? o : 0; if (!src) return;
  const url = 'rec/' + src.split('/').pop();
  if (el.dataset.src !== url) { el.dataset.src = url; el.src = url; loads.push(el.decode().catch(() => {})); }
}
window.ready = async () => {
  buildHeads(); await document.fonts.ready; buildHeads();
  logoAnims = document.getAnimations().filter(a => a.effect?.target?.closest?.('#big'));
  logoAnims.forEach(a => a.pause());
  return { anims: logoAnims.length, sizes: beats.map(b => b.size || 0) };
};
window.render = async t => {
  loads.length = 0;
  const Z = Object.fromEntries(['g', 'd', 'b', 'm'].map(s => [s, phoneAt(t, s)]));
  for (const side of ['g', 'd', 'b', 'm']) {
    const P = Z[side], el = $(side);
    el.style.transform = 'translate(' + P.cx + 'px,' + P.cy + 'px) rotate(' + P.r + 'deg) scale(' + P.s + ') translate(-209px,' + -(58 + P.fy) + 'px)';
    el.style.zIndex = (P.w || 0) > .5 ? 3 : 2;
    el.style.opacity = P.o; el.style.display = P.o < .005 ? 'none' : '';
    if (P.o < .005) continue;
    const blur = P.blur / P.s;   // the filter is drawn before the scale
    el.style.filter = blur > .05 || P.dim < .995 ? 'blur(' + blur.toFixed(2) + 'px) brightness(' + P.dim.toFixed(3) + ')' : 'none';
    const S = screen(t, side);
    const base = el.querySelector('.base'), spot = el.querySelector('.spot');
    img(base.querySelector('.a'), S.a, 1); img(base.querySelector('.b'), S.b, S.mix);
    if (P.sw > .01) {
      // The spotlight: the rest of the screen dims to 55% and softens; the box stays bright and sharp.
      base.style.filter = 'blur(' + (2.6 * P.sw / P.s * 2).toFixed(2) + 'px) brightness(' + (1 - .45 * P.sw).toFixed(3) + ')';
      spot.style.display = P.box && (P.layer ?? 1) > .01 ? '' : 'none'; spot.style.opacity = P.layer ?? 1;
      if (P.box) {
      const pad = 8, bx = P.box, top = bx.y - pad, left = bx.x - pad, right = 390 - (bx.x + bx.w + pad), bottom = 844 - (bx.y + bx.h + pad);
      spot.style.clipPath = 'inset(' + top + 'px ' + right + 'px ' + bottom + 'px ' + left + 'px round 14px)';
      img(spot.querySelector('.a'), S.a, 1); img(spot.querySelector('.b'), S.b, S.mix);
      }
    } else { base.style.filter = 'none'; spot.style.display = 'none'; }
    const live = (P.w || 0) > .6;
    const { f, r } = live ? finger(t, side) : { f: null, r: null }, fe = el.querySelector('.finger'), re = el.querySelector('.ripple');
    if (f) { fe.style.display = ''; fe.style.left = f.x + 'px'; fe.style.top = 44 + f.y + 'px'; fe.style.opacity = f.o; fe.style.transform = 'scale(' + f.s + ')'; } else fe.style.display = 'none';
    if (r) { re.style.display = ''; re.style.color = SIDE_COL[side]; re.style.left = r.x + 'px'; re.style.top = 44 + r.y + 'px'; re.style.opacity = r.o; re.style.transform = 'scale(' + r.s + ')'; } else re.style.display = 'none';
  }
  heads(t); logo(t); glow(t); names(t, Z); endCard(t);
  $('black').style.opacity = io(ramp(t, E.duration - .8, E.duration)) + (1 - outE(ramp(t, 0, .4)));
  await Promise.all(loads);
};
window.beatsInfo = () => beats.map(b => ({ kind: b.kind, t: b.t, watch: b.watch, end: b.end, title: b.title || b.lines?.filter(Boolean).join(' ') || String(b.n) + ' ' + b.title }));
</script></body></html>`;
await writeFile(dir + '/stage3.html', html);

const frames = Math.round(E.duration * 30);
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const started = Date.now();
let todo;
if (process.env.STILLS) {
  // The animatic: each READ at its fullest (just before the rack) and each WATCH at its fullest (late in the beat).
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto('file://' + dir + '/stage3.html'); await page.evaluate(() => window.ready());
  const info = await page.evaluate(() => window.beatsInfo()); await page.close();
  const ts = [2.6, 4.6];
  for (const b of info) { if (b.watch) { ts.push(b.watch - RACK - .05, (b.watch + b.end) / 2, b.end - .3); } else ts.push(b.end - .5); }
  ts.push(E.outro + 6 + 4.5);
  todo = ts.map(x => Math.round(x * 30));
  await writeFile(dir + '/beats.json', JSON.stringify(info, null, 1));
} else todo = process.env.FRAMES ? process.env.FRAMES.split(',').map(Number) : [...Array(frames).keys()];
await Promise.all([...Array(workers).keys()].map(async w => {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto('file://' + dir + '/stage3.html');
  const info = await page.evaluate(() => window.ready());
  if (w === 0) console.log('logo animations', info.anims, 'headline sizes', info.sizes.join(','));
  for (let j = w; j < todo.length; j += workers) {
    const f = todo[j];
    await page.evaluate(t => window.render(t), f / 30);
    await page.screenshot({ path: `${out}/${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 94 });
    if (w === 0 && j % 300 === 0) console.log('frame', f, 'of', frames, ((Date.now() - started) / 1000).toFixed(0) + 's');
  }
}));
await browser.close();
console.log('rendered', todo.length, 'frames of', frames, 'in', ((Date.now() - started) / 1000).toFixed(0), 's');
