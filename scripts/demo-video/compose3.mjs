// Renders the 1920x1080 demo film from record2.mjs's edit list, one exact frame at a time (30 fps):
// phone mockups that glide and push in, crossfading screens, a finger that travels, presses and ripples,
// word-by-word headlines, a role-coloured glow, a progress tracker, and the neon sign intro and outro.
// Each person has their own device (tagged and colour-rimmed), scene cards mark every switch between people,
// the camera pushes in on every tap, and the bartender's scan of the guest's QR is drawn as a beam between the phones.
// Usage: node compose3.mjs <work dir with edit.json and rec/> <logo dir with animation-options.html> [workers]
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';

const dir = process.argv[2], logoDir = process.argv[3], workers = Number(process.argv[4] || 3);
const E = JSON.parse(await readFile(dir + '/edit.json', 'utf8'));
const out = dir + '/out3';
await rm(out, { recursive: true, force: true }); await mkdir(out, { recursive: true });

// The neon sign (option 1a) and its stylesheet, from the logo mockup page.
const mock = await readFile(logoDir + '/animation-options.html', 'utf8');
const signCss = mock.slice(mock.indexOf('<style>') + 7, mock.indexOf('</style>'));
const wall = mock.indexOf('<div class="wall">');
const signSvg = mock.slice(mock.indexOf('<svg', wall), mock.indexOf('</svg>', wall) + 6);

const W = 1920, H = 1080;
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
${signCss}
@font-face{font-family:Instrument;font-weight:400;src:url(instrument-sans-latin-400-normal.woff2)}
@font-face{font-family:Instrument;font-weight:600;src:url(instrument-sans-latin-600-normal.woff2)}
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#04060E;overflow:hidden}
#stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:Instrument,system-ui,sans-serif;color:#EEF2FF;
 background:radial-gradient(ellipse 80% 70% at 62% 52%,#111A3E 0%,#0A0F27 55%,#05070F 100%)}
.glow{position:absolute;inset:0;opacity:0}
#glow-guest{background:radial-gradient(circle 620px at 68% 52%,rgba(92,225,230,.16),transparent 70%)}
#glow-bartender{background:radial-gradient(circle 620px at 68% 52%,rgba(255,181,71,.15),transparent 70%)}
#glow-manager{background:radial-gradient(circle 620px at 68% 52%,rgba(255,111,174,.15),transparent 70%)}
#glow-sign{background:radial-gradient(ellipse 600px 300px at 50% 40%,rgba(63,216,224,.10),transparent 70%)}
#vignette{position:absolute;inset:0;background:radial-gradient(ellipse 85% 85% at 50% 50%,transparent 60%,rgba(0,0,0,.45) 100%);pointer-events:none}
#sign{position:absolute;left:0;top:0;width:1050px;transform-origin:0 0}
#sign .neon{width:1050px}
#tagline{position:absolute;left:0;right:0;top:735px;text-align:center;font-size:44px;font-weight:600;letter-spacing:-.01em;color:#EEF2FF}
#tagline span{color:#5CE1E6;text-shadow:0 0 18px rgba(63,216,224,.55)}
/* Headline panel */
#copy{position:absolute;left:150px;top:0;width:720px;height:${H}px}
.block{position:absolute;left:0;top:400px;width:720px}
#copy .chip{position:absolute;left:0;top:318px}
.chip{display:inline-flex;align-items:center;gap:10px;font-size:22px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;padding:8px 18px;border-radius:999px;border:2px solid currentColor}
.chip i{width:9px;height:9px;border-radius:50%;background:currentColor;box-shadow:0 0 10px currentColor}
.guest{color:#5CE1E6}.bartender{color:#FFB547}.manager{color:#FF6FAE}
.chip.guest{box-shadow:0 0 22px rgba(63,216,224,.25)}.chip.bartender{box-shadow:0 0 22px rgba(255,168,38,.25)}.chip.manager{box-shadow:0 0 22px rgba(255,61,146,.25)}
h1{margin:0;font-size:92px;line-height:1.02;font-weight:600;letter-spacing:-.025em;color:#F4F6FF}
h1 .w{display:inline-block;margin-right:.24em;will-change:transform}
.sub{margin:28px 0 0;font-size:33px;line-height:1.38;color:#A9B4D2;max-width:640px}
/* Progress tracker */
#track{position:absolute;left:150px;bottom:118px;display:flex;gap:34px;align-items:center;font-size:21px;font-weight:600;color:#56618A}
#track .st{display:flex;align-items:center;gap:12px}
#track .n{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font-size:16px;border:2px solid #2A3560;color:#56618A}
#track .line{position:absolute;left:17px;right:17px;top:50%;height:2px;background:#1E2850;z-index:-1}
#foot{position:absolute;left:150px;bottom:58px;font-size:19px;color:#56618A;letter-spacing:.01em}
/* Phones */
.phone{position:absolute;left:0;top:0;width:418px;height:916px;transform-origin:0 0;border-radius:66px;padding:14px;
 background:linear-gradient(145deg,#3A4466 0%,#141A30 30%,#0B0F1E 60%,#2B3352 100%);
 box-shadow:0 0 0 1.5px #4A557C inset,0 50px 120px rgba(0,0,0,.65),0 18px 40px rgba(0,0,0,.5)}
.phone::before{content:"";position:absolute;inset:4px;border-radius:62px;background:#000}
.screen{position:relative;width:390px;height:888px;border-radius:52px;overflow:hidden;background:#0F1630}
.status{position:absolute;left:0;top:0;width:390px;height:44px;background:#0F1630;z-index:2}
.status .time{position:absolute;left:38px;top:13px;font-size:16px;font-weight:600;color:#fff;letter-spacing:.01em}
.status svg{position:absolute;right:30px;top:15px}
.island{position:absolute;left:50%;top:9px;width:112px;height:31px;margin-left:-56px;border-radius:20px;background:#000;z-index:3}
.screen img{position:absolute;left:0;top:44px;width:390px;height:844px}
.finger{position:absolute;left:0;top:0;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;z-index:4;
 background:radial-gradient(circle,rgba(255,255,255,.55) 0%,rgba(255,255,255,.32) 60%,rgba(255,255,255,.18) 100%);
 border:2px solid rgba(255,255,255,.8);box-shadow:0 4px 14px rgba(0,0,0,.35),0 0 0 1px rgba(0,0,0,.15)}
.ripple{position:absolute;left:0;top:0;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;z-index:4;border:3px solid currentColor;box-shadow:0 0 16px currentColor}
.phone.g{box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(92,225,230,.75),0 0 46px rgba(63,216,224,.28),0 50px 120px rgba(0,0,0,.65)}
.phone.b{box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(255,181,71,.8),0 0 46px rgba(255,168,38,.28),0 50px 120px rgba(0,0,0,.65)}
.phone.m{box-shadow:0 0 0 1.5px #4A557C inset,0 0 0 3px rgba(255,111,174,.8),0 0 46px rgba(255,61,146,.28),0 50px 120px rgba(0,0,0,.65)}
.tag{position:absolute;left:0;top:0;display:flex;align-items:center;gap:12px;white-space:nowrap;padding:9px 20px 9px 16px;border-radius:999px;
 background:rgba(8,12,30,.92);border:2px solid currentColor;font-size:24px;font-weight:600;transform:translate(-50%,-100%)}
.tag i{width:11px;height:11px;border-radius:50%;background:currentColor;box-shadow:0 0 10px currentColor}
.tag b{color:#F4F6FF;font-weight:600}.tag span{font-weight:400;color:#A9B4D2}
.qrfx{position:absolute;z-index:3;pointer-events:none}
.qrfx .c{position:absolute;width:44px;height:44px;border:6px solid currentColor;filter:drop-shadow(0 0 8px currentColor)}
.qrfx .c1{left:-14px;top:-14px;border-right:0;border-bottom:0;border-radius:12px 0 0 0}.qrfx .c2{right:-14px;top:-14px;border-left:0;border-bottom:0;border-radius:0 12px 0 0}
.qrfx .c3{left:-14px;bottom:-14px;border-right:0;border-top:0;border-radius:0 0 0 12px}.qrfx .c4{right:-14px;bottom:-14px;border-left:0;border-top:0;border-radius:0 0 12px 0}
.qrfx .line{position:absolute;left:-6px;right:-6px;height:4px;background:currentColor;box-shadow:0 0 18px 4px currentColor;border-radius:2px}
.qrfx .ok{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:12px 26px;border-radius:999px;background:#1FD17A;color:#04210F;font-size:30px;font-weight:600;white-space:nowrap}
#beam{position:absolute;left:0;top:0;width:${W}px;height:${H}px;pointer-events:none}
#interlude{position:absolute;inset:0;display:none;text-align:center}
#interlude .chip{position:absolute;left:50%;top:330px;transform:translateX(-50%)}
#interlude h1{position:absolute;left:0;right:0;top:410px;font-size:112px}
#interlude .sub{position:absolute;left:0;right:0;top:560px;max-width:none;margin:0;font-size:36px}
#interlude .devs{position:absolute;left:50%;top:680px;transform:translateX(-50%);display:flex;gap:26px;align-items:center;font-size:24px;color:#56618A}
#interlude .dev{width:46px;height:84px;border-radius:12px;border:3px solid currentColor;position:relative}
#interlude .dev::after{content:"";position:absolute;left:50%;top:6px;width:14px;height:4px;margin-left:-7px;border-radius:2px;background:currentColor}
/* Outro */
#outro{position:absolute;inset:0}
.cards{position:absolute;left:150px;right:150px;top:500px;display:grid;grid-template-columns:repeat(3,1fr);gap:36px}
.vc{padding:34px 34px 38px;border-radius:24px;background:linear-gradient(180deg,rgba(20,28,64,.92),rgba(11,16,38,.92));border:1px solid #243163}
.vc .chip{font-size:18px;padding:6px 14px}
.vc h3{margin:22px 0 0;font-size:38px;line-height:1.1;font-weight:600;letter-spacing:-.015em}
.vc p{margin:14px 0 0;font-size:23px;line-height:1.42;color:#A9B4D2}
#cta{position:absolute;left:0;right:0;top:900px;text-align:center}
#cta span{display:inline-block;padding:16px 34px;border-radius:999px;font-size:28px;font-weight:600;color:#062A2C;background:#5CE1E6;box-shadow:0 0 30px rgba(63,216,224,.5)}
</style></head><body><div id="stage">
<div class="glow" id="glow-sign"></div><div class="glow" id="glow-guest"></div><div class="glow" id="glow-bartender"></div><div class="glow" id="glow-manager"></div>
<div id="copy"></div>
${['g', 'b', 'm'].map(id => `<div class="phone ${id}" id="${id}"><div class="screen"><div class="status"><span class="time">9:41</span>
<svg width="78" height="14" viewBox="0 0 78 14"><g fill="#fff"><rect x="0" y="9" width="3.4" height="5" rx="1"/><rect x="5" y="6.5" width="3.4" height="7.5" rx="1"/><rect x="10" y="4" width="3.4" height="10" rx="1"/><rect x="15" y="1" width="3.4" height="13" rx="1"/></g>
<path d="M30 5.2a9.5 9.5 0 0 1 13 0M32.4 7.8a6 6 0 0 1 8.2 0M34.8 10.4a2.6 2.6 0 0 1 3.4 0" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>
<rect x="50.5" y="1.5" width="23" height="11" rx="3.2" stroke="#fff" stroke-opacity=".45" fill="none"/><rect x="52.5" y="3.5" width="17" height="7" rx="1.8" fill="#fff"/><rect x="75" y="5" width="1.6" height="4" rx=".8" fill="#fff" fill-opacity=".45"/></svg></div>
<div class="island"></div><img class="a"><img class="b">${id === 'g' ? '<div class="qrfx"><div class="c c1"></div><div class="c c2"></div><div class="c c3"></div><div class="c c4"></div><div class="line"></div><div class="ok">✓ Scanned</div></div>' : ''}<div class="ripple"></div><div class="finger"></div></div></div>`).join('')}
<svg id="beam"><defs><linearGradient id="bg" x1="1" x2="0" y1="0" y2="0"><stop offset="0" stop-color="#FFB547" stop-opacity=".55"/><stop offset="1" stop-color="#FFB547" stop-opacity=".08"/></linearGradient></defs><polygon fill="url(#bg)"/></svg>
${[['g', 'guest', 'Maya’s phone', 'Guest'], ['b', 'bartender', 'Bar phone', 'Sam · Bartender'], ['m', 'manager', 'Jordan’s phone', 'Manager']].map(([id, r, a, b]) => `<div class="tag ${r}" id="tag-${id}"><i></i><b>${a}</b><span>${b}</span></div>`).join('')}
<div id="interlude"></div>
<div id="track"></div>
<div id="sign">${signSvg}</div>
<div id="tagline">Order drinks at the bar, <span>right from your phone.</span></div>
<div id="outro"><div class="cards">
<div class="vc"><span class="chip guest"><i></i>Guests</span><h3>No waiting to order.</h3><p>Scan, order and pay from their phone. No app, no waving down the bartender.</p></div>
<div class="vc"><span class="chip bartender"><i></i>Bartenders</span><h3>One clear queue.</h3><p>An ID check on every round, a tip on every order, and no shouting names.</p></div>
<div class="vc"><span class="chip manager"><i></i>Bars</span><h3>More rounds, no risk.</h3><p>Cards are charged only when a round is claimed, and every dollar is reconciled.</p></div>
</div><div id="cta"><span>roundsdrinks.onrender.com &nbsp;·&nbsp; Try demo mode</span></div></div>
<div id="foot">The real Rounds app in demo mode. Payments are simulated.</div>
<div id="vignette"></div><div id="black" style="position:absolute;inset:0;background:#04060E;opacity:0"></div>
</div><script>
const E = ${JSON.stringify(E)};
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, p) => a + (b - a) * p;
const io = p => { p = clamp(p); return p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
const outE = p => 1 - Math.pow(1 - clamp(p), 3);
const outQ = p => 1 - Math.pow(1 - clamp(p), 5);
const ramp = (t, a, b) => clamp((t - a) / (b - a));
const ROLE = { guest: '#5CE1E6', bartender: '#FFB547', manager: '#FF6FAE' };
const SIDE_ROLE = { g: 'guest', b: 'bartender', m: 'manager' };
const $ = id => document.getElementById(id);

// ---- Phone layouts. (fx, fy) is the screenshot point placed at (cx, cy). ----
const OFF = { cx: 2450, cy: 590, s: 1.0, o: 1, fy: 422, r: 0 };
const LEFT = { cx: -700, cy: 590, s: 1.0, o: 1, fy: 422, r: 0 };
const ph = (cx, cy, s, o = 1, r = 0) => ({ cx, cy, s, o, fy: 422, r });
const LAYOUTS = {
  intro:     { g: ph(1330, 1680, 1.04, 0), b: OFF, m: OFF },
  guest:     { g: ph(1330, 590, 1.0), b: OFF, m: OFF },
  away1:     { g: LEFT, b: OFF, m: OFF },
  bar:       { g: LEFT, b: ph(1330, 590, 1.0), m: OFF },
  scan:      { g: ph(1060, 610, .8, 1, 6), b: ph(1580, 590, 1.0), m: OFF },
  scanClose: { g: ph(1050, 590, .82, 1, 10), b: ph(1600, 590, 1.0), m: OFF },
  split:     { g: ph(1150, 600, .95), b: ph(1650, 600, .95), m: OFF },
  barFocus:  { g: ph(1090, 620, .8, .5), b: ph(1565, 590, 1.05), m: OFF },
  away2:     { g: LEFT, b: LEFT, m: OFF },
  manager:   { g: LEFT, b: LEFT, m: ph(1330, 590, 1.0) },
  outro:     { g: LEFT, b: LEFT, m: ph(1330, 1800, 1.0, 0) },
};
// Push-ins recorded against a 0.9 base scale.
const ZOOM = 1.36;
const layouts = [{ t: -1, dur: .01, name: 'intro' }, ...E.layouts, { t: E.outro, dur: 1.3, name: 'outro' }];
const target = (L, side) => { const base = { ...LAYOUTS[L.name][side] }; if (L.zoom && L.zoom.side === side) { base.s = L.zoom.s * ZOOM; base.fy = L.zoom.fy; } return base; };
function placement(t, side) {
  let cur = target(layouts[0], side);
  for (const L of layouts) {
    if (L.t > t) break;
    const to = target(L, side), p = io((t - L.t) / L.dur), from = cur;
    cur = Object.fromEntries(Object.keys(to).map(k => [k, lerp(from[k], to[k], p)]));
  }
  return cur;
}

// ---- Push-in on every tap and focus point ----
// Each tap (and each focus) opens a window from LEAD s before it to TAIL s after it (plus any typing time);
// close windows merge, so a run of taps stays pushed in and the frame pans from one target to the next.
const ZIN = 1.62, LEAD = 1.15, TAIL = 1.5;
const zoomRuns = {};
for (const side of ['g', 'b', 'm']) {
  const pts = [...E.taps.filter(x => x.side === side).map(x => ({ t: x.t, y: x.y, until: x.t + (x.stay || 0) })),
    ...E.focus.filter(x => x.side === side).map(x => ({ t: x.t, y: x.y, until: x.t + x.dur, s: x.s }))].sort((a, b) => a.t - b.t);
  const runs = [];
  for (const p of pts) {
    const last = runs[runs.length - 1];
    if (last && p.t - LEAD - last.end < 2.2) { last.end = Math.max(last.end, p.until + TAIL); last.pts.push(p); }
    else runs.push({ start: p.t - LEAD, end: p.until + TAIL, pts: [p] });
    const r = runs[runs.length - 1]; if (p.s) r.s = p.s;
  }
  zoomRuns[side] = runs;
}
function autoZoom(t, side) {
  const run = zoomRuns[side].find(r => t >= r.start && t <= r.end);
  if (!run) return { w: 0, fy: 422, s: ZIN };
  const w = io(ramp(t, run.start, run.start + .85)) * (1 - io(ramp(t, run.end - .8, run.end)));
  let fy = run.pts[0].y;
  for (let i = 1; i < run.pts.length; i++) { const a = run.pts[i - 1], b = run.pts[i]; fy = lerp(fy, b.y, io(ramp(t, Math.max(a.until, b.t - .95), b.t - .15))); }
  return { w, fy: clamp(fy, 300, 545), s: run.s || ZIN };
}
function zoomed(t, side) {
  const P = placement(t, side), z = autoZoom(t, side);
  const s = Math.max(P.s, z.s);
  return { ...P, w: z.w, s: lerp(P.s, s, z.w), fy: lerp(P.fy, z.fy, z.w), cx: lerp(P.cx, Math.min(P.cx, 1920 - 209 * s - 30), z.w),
    cy: lerp(P.cy, 560, z.w), r: lerp(P.r, 0, z.w) };
}

// ---- Screens ----
const lastSrc = e => e.srcs ? e.srcs[e.srcs.length - 1] : e.src;
function screen(t, side) {
  const list = E.screens[side]; let i = 0; if (!list.length) return { a: null, mix: 0 };
  while (i + 1 < list.length && list[i + 1].t <= t) i++;
  const e = list[i];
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

// ---- Headlines ----
const ROLE_NAME = { guest: 'Maya · Guest', bartender: 'Sam · Bartender', manager: 'Jordan · Manager' };
function buildCopy() {
  $('copy').innerHTML = Object.keys(ROLE_NAME).map(r => '<span class="chip ' + r + '" id="chip-' + r + '"><i></i>' + ROLE_NAME[r] + '</span>').join('') +
    E.texts.map((x, i) => '<div class="block" id="tx' + i + '"><h1>' +
    x.title.split(' ').map(w => '<span class="w">' + w + '</span>').join('') + '</h1><p class="sub">' + x.sub + '</p></div>').join('');
}
function copy(t) {
  const ends = E.texts.map((x, i) => Math.min(i + 1 < E.texts.length ? E.texts[i + 1].t : E.outro, ...E.cards.filter(c => c.t > x.t).map(c => c.t)));
  E.texts.forEach((x, i) => {
    const el = $('tx' + i), start = x.t + (i ? .38 : 0), end = ends[i];
    if (t < x.t || t > end + .45) { el.style.display = 'none'; return; }
    el.style.display = '';
    const leave = io((t - end) / .4);
    el.style.opacity = 1 - leave; el.style.transform = 'translateY(' + -26 * leave + 'px)';
    el.querySelectorAll('.w').forEach((w, k) => {
      const p = outQ((t - start - k * .085) / .8);
      w.style.opacity = p; w.style.transform = 'translateY(' + 50 * (1 - p) + 'px)';
    });
    const sub = el.querySelector('.sub'), sp = outE((t - start - .45) / .7);
    sub.style.opacity = sp; sub.style.transform = 'translateY(' + 16 * (1 - sp) + 'px)';
  });
  // One chip per role: it changes only when the role does.
  const w = roleWeights(t, .7), fade = (1 - io(ramp(t, E.outro, E.outro + .4))) * (1 - cardWeight(t));
  for (const r of Object.keys(ROLE_NAME)) { const c = $('chip-' + r); c.style.opacity = w[r] * fade; c.style.transform = 'translateY(' + 12 * (1 - w[r]) + 'px)'; }
}
const ROLE_TIMES = [...E.texts, ...E.cards].sort((a, b) => a.t - b.t);
// How much each role is "on" at time t, crossfading over secs when it changes.
function roleWeights(t, secs) {
  const w = { guest: 0, bartender: 0, manager: 0 }; let cur = null, prev = null, since = 0;
  for (const x of ROLE_TIMES) if (x.t <= t && x.role !== cur) { prev = cur; cur = x.role; since = x.t; }
  if (!cur) return w;
  const p = io(ramp(t, since, since + secs)); w[cur] = p; if (prev) w[prev] = 1 - p;
  return w;
}

// ---- Progress tracker ----
const STEPS = ['Order', 'Claim', 'Pick up', 'Reconcile'];
const STEP_ROLE = ['guest', 'bartender', 'guest', 'manager'];
function buildTrack() { $('track').innerHTML = STEPS.map((s, i) => '<div class="st" id="st' + i + '"><span class="n">' + (i + 1) + '</span><span class="l">' + s + '</span></div>').join(''); }
function track(t) {
  $('track').style.transform = ''; const show = outE(ramp(t, 5.0, 5.8)) * (1 - io(ramp(t, E.outro, E.outro + .6)));
  $('track').style.opacity = show; $('track').style.transform = 'translateY(' + 10 * (1 - show) + 'px)';
  STEPS.forEach((s, i) => {
    const on = E.steps.filter(x => x.t <= t).map(x => x.i).pop() ?? 0;
    const at = E.steps.find(x => x.i === i)?.t ?? 1e9, p = io(ramp(t, at, at + .5));
    const el = $('st' + i), n = el.querySelector('.n'), col = ROLE[STEP_ROLE[i]];
    if (i < on) { el.style.color = '#8C97B8'; n.style.background = '#1E2850'; n.style.borderColor = '#34457A'; n.style.color = '#C6CEE6'; n.textContent = '✓'; n.style.boxShadow = 'none'; }
    else if (i === on) { el.style.color = p > .5 ? '#EEF2FF' : '#56618A'; n.style.borderColor = col; n.style.color = col; n.style.background = 'transparent';
      n.style.boxShadow = '0 0 ' + 16 * p + 'px ' + col; n.style.opacity = .4 + .6 * p; n.textContent = i + 1; }
    else { el.style.color = '#56618A'; n.style.borderColor = '#2A3560'; n.style.color = '#56618A'; n.style.boxShadow = 'none'; n.style.background = 'transparent'; n.textContent = i + 1; }
  });
}

// ---- Sign ----
let signAnims = [];
const SIGN_W = 1050, SIGN_H = 1050 * 170 / 430;
function placeSign(cx, cy, w) { const k = w / SIGN_W; $('sign').style.transform = 'translate(' + (cx - SIGN_W * k / 2) + 'px,' + (cy - SIGN_H * k / 2) + 'px) scale(' + k + ')'; }
function sign(t) {
  let st, pos;
  const intro = { cx: 960, cy: 470, w: SIGN_W }, corner = { cx: 120 + 150, cy: 50 + 300 * 170 / 430 / 2, w: 300 }, end = { cx: 960, cy: 250, w: 680 };
  if (t < E.outro) {
    st = Math.min(t, 3.9);
    const p = io(ramp(t, 4.3, 5.4));
    pos = { cx: lerp(intro.cx, corner.cx, p), cy: lerp(intro.cy, corner.cy, p), w: lerp(intro.w, corner.w, p) };
  } else {
    const p = io(ramp(t, E.outro + .3, E.outro + 1.6));
    pos = { cx: lerp(corner.cx, end.cx, p), cy: lerp(corner.cy, end.cy, p), w: lerp(corner.w, end.w, p) };
    st = t < E.outro + 1.3 ? 3.9 : Math.min(3.9, 2.4 + (t - E.outro - 1.3));
  }
  placeSign(pos.cx, pos.cy, pos.w);
  for (const a of signAnims) a.currentTime = st * 1000;
  $('glow-sign').style.opacity = 1 - io(ramp(t, 4.3, 5.4)) + io(ramp(t, E.outro + .6, E.outro + 1.8));
  const tg = outE(ramp(t, 2.7, 3.5)) * (1 - io(ramp(t, 4.1, 4.6)));
  $('tagline').style.opacity = tg; $('tagline').style.transform = 'translateY(' + 18 * (1 - outE(ramp(t, 2.7, 3.5))) + 'px)';
}

// ---- Glow ----
function glow(t) {
  const w = roleWeights(t, 1.2), fade = (1 - io(ramp(t, E.outro, E.outro + 1))) * io(ramp(t, 4.4, 5.6));
  for (const r of Object.keys(w)) $('glow-' + r).style.opacity = w[r] * fade;
}

// ---- Scene cards between people ----
function cardWeight(t) {
  let w = 0;
  for (const c of E.cards) w = Math.max(w, io(ramp(t, c.t, c.t + .5)) * (1 - io(ramp(t, c.t + c.dur - .45, c.t + c.dur))));
  return w;
}
const DEV = { guest: 'Maya’s phone', bartender: 'Bar phone', manager: 'Jordan’s phone' };
function scene(t) {
  const el = $('interlude'), c = E.cards.find(c => t >= c.t && t <= c.t + c.dur);
  if (!c) { el.style.display = 'none'; return; }
  const i = E.cards.indexOf(c);
  if (el.dataset.i !== String(i)) {
    el.dataset.i = i;
    const before = c.role === 'bartender' ? ['guest', 'bartender'] : ['guest', 'bartender', 'manager'];
    el.innerHTML = '<span class="chip ' + c.role + '"><i></i>' + ROLE_NAME[c.role] + '</span><h1>' + c.title.split(' ').map(w => '<span class="w">' + w + '</span>').join('') +
      '</h1><p class="sub">' + c.sub + '</p><div class="devs">' + before.map(r => '<span class="' + r + '" style="display:flex;align-items:center;gap:12px;opacity:' + (r === c.role ? 1 : .45) + '"><span class="dev"></span>' + DEV[r] + '</span>').join('<span>·</span>') + '</div>';
  }
  el.style.display = 'block';
  const out = io(ramp(t, c.t + c.dur - .45, c.t + c.dur));
  el.style.opacity = 1 - out;
  const chip = el.querySelector('.chip'), cp = outE(ramp(t, c.t + .25, c.t + .8));
  chip.style.opacity = cp; chip.style.transform = 'translateX(-50%) translateY(' + 14 * (1 - cp) + 'px)';
  el.querySelectorAll('h1 .w').forEach((w, k) => { const p = outQ((t - c.t - .35 - k * .08) / .8); w.style.opacity = p; w.style.transform = 'translateY(' + 50 * (1 - p) + 'px)'; });
  const sp = outE(ramp(t, c.t + .9, c.t + 1.5)); const sub = el.querySelector('.sub'); sub.style.opacity = sp; sub.style.transform = 'translateY(' + 14 * (1 - sp) + 'px)';
  const dp = outE(ramp(t, c.t + 1.2, c.t + 1.8)); el.querySelector('.devs').style.opacity = dp;
}

// ---- The scan: corner brackets and a sweeping line on Maya's QR, and a beam from the bar phone ----
function scanFx(t) {
  const fx = document.querySelector('#g .qrfx'), beam = $('beam');
  if (!E.scan || !E.qr || t < E.scan.t - .5 || t > E.scan.match + 2) { fx.style.display = 'none'; beam.style.display = 'none'; return; }
  const q = E.qr;
  fx.style.display = ''; fx.style.left = q.x + 'px'; fx.style.top = 44 + q.y + 'px'; fx.style.width = q.width + 'px'; fx.style.height = q.height + 'px';
  const on = outE(ramp(t, E.scan.t - .5, E.scan.t)), off = 1 - io(ramp(t, E.scan.match + 1.3, E.scan.match + 2)), hit = t >= E.scan.match;
  fx.style.opacity = on * off; fx.style.color = hit ? '#1FD17A' : '#FFB547';
  const line = fx.querySelector('.line'); line.style.display = hit ? 'none' : '';
  line.style.top = (q.height * (.5 - .5 * Math.cos((t - E.scan.t) * 2.4))) + 'px';
  const ok = fx.querySelector('.ok'), op = outQ(ramp(t, E.scan.match, E.scan.match + .35));
  ok.style.display = hit ? '' : 'none'; ok.style.opacity = op; ok.style.transform = 'translate(-50%,-50%) scale(' + (.7 + .3 * op) + ')';
  // The beam: from the bar phone's camera side to the QR, only while it is scanning.
  const bw = on * (1 - io(ramp(t, E.scan.match, E.scan.match + .5)));
  if (bw <= 0) { beam.style.display = 'none'; return; }
  const B = $('b').getBoundingClientRect(), Q = fx.getBoundingClientRect(), P = zoomed(t, 'b');
  const camY = E.focus.find(f => f.side === 'b' && Math.abs(f.t - E.scan.t) < .01)?.y ?? 420;
  const vy = P.cy + (camY - P.fy) * P.s;
  const ox = B.left + 6, flick = .85 + .15 * Math.sin(t * 19) * Math.sin(t * 7.3);
  beam.style.display = ''; beam.style.opacity = bw * flick;
  beam.querySelector('polygon').setAttribute('points', [[ox, vy - 50], [ox, vy + 50], [Q.right, Q.bottom], [Q.left + Q.width * .15, Q.bottom], [Q.left + Q.width * .15, Q.top], [Q.right, Q.top]].map(p => p.join(',')).join(' '));
}

// ---- Outro ----
function outro(t) {
  const o = $('outro'); if (t < E.outro + 1) { o.style.display = 'none'; return; } o.style.display = '';
  o.querySelectorAll('.vc').forEach((c, i) => { const p = outQ(ramp(t, E.outro + 1.7 + i * .22, E.outro + 2.6 + i * .22));
    c.style.opacity = p; c.style.transform = 'translateY(' + 60 * (1 - p) + 'px)'; });
  const c = outE(ramp(t, E.outro + 3.1, E.outro + 3.8)); $('cta').style.opacity = c; $('cta').style.transform = 'scale(' + (.92 + .08 * c) + ')';
  $('foot').style.opacity = 1 - io(ramp(t, E.outro, E.outro + .5));
}

const loads = [];
function img(el, src, o) {
  el.style.opacity = src ? o : 0; if (!src) return;
  const url = 'rec/' + src.split('/').pop();
  if (el.dataset.src !== url) { el.dataset.src = url; el.src = url; loads.push(el.decode().catch(() => {})); }
}
window.ready = async () => {
  buildCopy(); buildTrack(); await document.fonts.ready;
  signAnims = document.getAnimations().filter(a => a.effect?.target?.closest?.('#sign'));
  signAnims.forEach(a => a.pause());
  return signAnims.length;
};
window.render = async t => {
  loads.length = 0;
  const Z = { g: zoomed(t, 'g'), b: zoomed(t, 'b'), m: zoomed(t, 'm') };
  const scanning = E.scan && t > E.scan.t - 1.5 && t < E.scan.match + 2;
  for (const side of ['g', 'b', 'm']) {
    const P = Z[side], el = $(side), k = P.s;
    const other = Math.max(...['g', 'b', 'm'].filter(x => x !== side).map(x => Z[x].w));
    const o = P.o * (1 - (scanning ? .15 : .55) * other);
    el.style.transform = 'translate(' + P.cx + 'px,' + P.cy + 'px) rotate(' + P.r + 'deg) scale(' + k + ') translate(-209px,' + -(58 + P.fy) + 'px)';
    el.style.zIndex = P.w > other ? 3 : 2;
    el.style.opacity = o; el.style.display = o < .005 || P.cx < -500 || P.cx > 2350 ? 'none' : '';
    // The device tag sits above the phone, and steps aside while the camera is pushed in.
    const tag = $('tag-' + side), top = P.cy - (58 + P.fy) * k - 18;
    const to = o * (1 - P.w) * clamp((top - 60) / 30) * (1 - cardWeight(t)) * (1 - io(ramp(t, E.outro, E.outro + .4)));
    tag.style.display = to < .01 ? 'none' : ''; tag.style.opacity = to; tag.style.left = P.cx + 'px'; tag.style.top = top + 'px'; tag.style.zIndex = 5;
    const S = screen(t, side), a = el.querySelector('.a'), b = el.querySelector('.b');
    img(a, S.a, 1); img(b, S.b, S.mix);
    const { f, r } = finger(t, side), fe = el.querySelector('.finger'), re = el.querySelector('.ripple');
    if (f) { fe.style.display = ''; fe.style.left = f.x + 'px'; fe.style.top = 44 + f.y + 'px'; fe.style.opacity = f.o; fe.style.transform = 'scale(' + f.s + ')'; } else fe.style.display = 'none';
    if (r) { re.style.display = ''; re.style.color = ROLE[SIDE_ROLE[side]]; re.style.left = r.x + 'px'; re.style.top = 44 + r.y + 'px'; re.style.opacity = r.o; re.style.transform = 'scale(' + r.s + ')'; } else re.style.display = 'none';
  }
  copy(t); track(t); sign(t); glow(t); outro(t); scene(t); scanFx(t);
  $('copy').style.opacity = 1 - cardWeight(t);
  $('foot').style.opacity = t < E.outro ? outE(ramp(t, 5.2, 6)) : 1 - io(ramp(t, E.outro, E.outro + .5));
  $('black').style.opacity = io(ramp(t, E.duration - .8, E.duration)) + (1 - outE(ramp(t, 0, .4)));
  await Promise.all(loads);
};
</script></body></html>`;
await writeFile(dir + '/stage3.html', html);

const frames = Math.round(E.duration * 30);
const only = process.env.FRAMES ? process.env.FRAMES.split(',').map(Number) : null;
const todo = only || [...Array(frames).keys()];
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const started = Date.now();
await Promise.all([...Array(workers).keys()].map(async w => {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto('file://' + dir + '/stage3.html');
  const count = await page.evaluate(() => window.ready());
  if (w === 0) console.log('sign animations', count);
  for (let j = w; j < todo.length; j += workers) {
    const f = todo[j];
    await page.evaluate(t => window.render(t), f / 30);
    await page.screenshot({ path: `${out}/${String(f).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 94 });
    if (w === 0 && j % 300 === 0) console.log('frame', f, 'of', frames, ((Date.now() - started) / 1000).toFixed(0) + 's');
  }
}));
await browser.close();
console.log('rendered', todo.length, 'frames in', ((Date.now() - started) / 1000).toFixed(0), 's');
