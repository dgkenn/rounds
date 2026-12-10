// Renders the 1920x1080 demo film from record2.mjs's edit list, one exact frame at a time (30 fps):
// phone mockups that glide and push in, crossfading screens, a finger that travels, presses and ripples,
// word-by-word headlines, a role-coloured glow, a progress tracker, and the neon sign intro and outro.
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
${['g', 'b'].map(id => `<div class="phone" id="${id}"><div class="screen"><div class="status"><span class="time">9:41</span>
<svg width="78" height="14" viewBox="0 0 78 14"><g fill="#fff"><rect x="0" y="9" width="3.4" height="5" rx="1"/><rect x="5" y="6.5" width="3.4" height="7.5" rx="1"/><rect x="10" y="4" width="3.4" height="10" rx="1"/><rect x="15" y="1" width="3.4" height="13" rx="1"/></g>
<path d="M30 5.2a9.5 9.5 0 0 1 13 0M32.4 7.8a6 6 0 0 1 8.2 0M34.8 10.4a2.6 2.6 0 0 1 3.4 0" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>
<rect x="50.5" y="1.5" width="23" height="11" rx="3.2" stroke="#fff" stroke-opacity=".45" fill="none"/><rect x="52.5" y="3.5" width="17" height="7" rx="1.8" fill="#fff"/><rect x="75" y="5" width="1.6" height="4" rx=".8" fill="#fff" fill-opacity=".45"/></svg></div>
<div class="island"></div><img class="a"><img class="b"><div class="ripple"></div><div class="finger"></div></div></div>`).join('')}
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
const SIDE_ROLE = { g: 'guest', b: 'bartender' };
const $ = id => document.getElementById(id);

// ---- Phone layouts. (fx, fy) is the screenshot point placed at (cx, cy). ----
const OFF = { cx: 2450, cy: 560, s: 1.08, o: 1, fy: 422 };
const LAYOUTS = {
  intro:    { g: { cx: 1330, cy: 1650, s: 1.12, o: 0, fy: 422 }, b: OFF },
  guest:    { g: { cx: 1330, cy: 560, s: 1.08, o: 1, fy: 422 }, b: OFF },
  bar:      { g: { cx: 1250, cy: 590, s: .85, o: 0, fy: 422 }, b: { cx: 1330, cy: 560, s: 1.08, o: 1, fy: 422 } },
  split:    { g: { cx: 1150, cy: 580, s: .95, o: 1, fy: 422 }, b: { cx: 1650, cy: 580, s: .95, o: 1, fy: 422 } },
  barFocus: { g: { cx: 1090, cy: 610, s: .8, o: .5, fy: 422 }, b: { cx: 1565, cy: 575, s: 1.1, o: 1, fy: 422 } },
  outro:    { g: { cx: 1090, cy: 1800, s: .8, o: 0, fy: 422 }, b: { cx: 1565, cy: 1800, s: 1.1, o: 0, fy: 422 } },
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

// ---- Screens ----
const lastSrc = e => e.srcs ? e.srcs[e.srcs.length - 1] : e.src;
function screen(t, side) {
  const list = E.screens[side]; let i = 0;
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
const ROLE_NAME = { guest: 'Guest', bartender: 'Bartender', manager: 'Manager' };
function buildCopy() {
  $('copy').innerHTML = Object.keys(ROLE_NAME).map(r => '<span class="chip ' + r + '" id="chip-' + r + '"><i></i>' + ROLE_NAME[r] + '</span>').join('') +
    E.texts.map((x, i) => '<div class="block" id="tx' + i + '"><h1>' +
    x.title.split(' ').map(w => '<span class="w">' + w + '</span>').join('') + '</h1><p class="sub">' + x.sub + '</p></div>').join('');
}
function copy(t) {
  const ends = E.texts.map((x, i) => i + 1 < E.texts.length ? E.texts[i + 1].t : E.outro);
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
  const w = roleWeights(t, .7), fade = 1 - io(ramp(t, E.outro, E.outro + .4));
  for (const r of Object.keys(ROLE_NAME)) { const c = $('chip-' + r); c.style.opacity = w[r] * fade; c.style.transform = 'translateY(' + 12 * (1 - w[r]) + 'px)'; }
}
// How much each role is "on" at time t, crossfading over secs when it changes.
function roleWeights(t, secs) {
  const w = { guest: 0, bartender: 0, manager: 0 }; let cur = null, prev = null, since = 0;
  for (const x of E.texts) if (x.t <= t && x.role !== cur) { prev = cur; cur = x.role; since = x.t; }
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
  for (const side of ['g', 'b']) {
    const P = placement(t, side), el = $(side), k = P.s;
    el.style.transform = 'translate(' + (P.cx - (14 + 195) * k) + 'px,' + (P.cy - (58 + P.fy) * k) + 'px) scale(' + k + ')';
    el.style.opacity = P.o; el.style.display = P.o < .005 ? 'none' : '';
    const S = screen(t, side), a = el.querySelector('.a'), b = el.querySelector('.b');
    img(a, S.a, 1); img(b, S.b, S.mix);
    const { f, r } = finger(t, side), fe = el.querySelector('.finger'), re = el.querySelector('.ripple');
    if (f) { fe.style.display = ''; fe.style.left = f.x + 'px'; fe.style.top = 44 + f.y + 'px'; fe.style.opacity = f.o; fe.style.transform = 'scale(' + f.s + ')'; } else fe.style.display = 'none';
    if (r) { re.style.display = ''; re.style.color = ROLE[SIDE_ROLE[side]]; re.style.left = r.x + 'px'; re.style.top = 44 + r.y + 'px'; re.style.opacity = r.o; re.style.transform = 'scale(' + r.s + ')'; } else re.style.display = 'none';
  }
  copy(t); track(t); sign(t); glow(t); outro(t);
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
