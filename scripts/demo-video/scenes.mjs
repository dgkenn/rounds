// Short value-proposition film: the old way (five deep, card fumbling, walk-outs) versus Rounds
// (scan the QR, bartenders claim tipped orders, scan to pick up, guests order again), as faceless
// 3D figures rendered with Three.js one exact frame at a time, then the neon sign.
// Usage: node scenes.mjs <work dir: fonts + node_modules/three> <logo dir with animation-options.html> [workers]
// FRAMES=0,90,300 renders only those frames.
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const dir = process.argv[2], logoDir = process.argv[3], workers = Number(process.argv[4] || 2);
const W = 1920, H = 1080, FPS = 30;
const out = join(dir, 'out');
if (!process.env.FRAMES) { await rm(out, { recursive: true, force: true }); }
await mkdir(out, { recursive: true });

const mock = await readFile(join(logoDir, 'animation-options.html'), 'utf8');
const signCss = mock.slice(mock.indexOf('<style>') + 7, mock.indexOf('</style>'));
const wall = mock.indexOf('<div class="wall">');
const signSvg = mock.slice(mock.indexOf('<svg', wall), mock.indexOf('</svg>', wall) + 6);

const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
${signCss}
@font-face{font-family:Instrument;font-weight:400;src:url(/instrument-sans-latin-400-normal.woff2)}
@font-face{font-family:Instrument;font-weight:600;src:url(/instrument-sans-latin-600-normal.woff2)}
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#04060E;overflow:hidden}
#stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:Instrument,system-ui,sans-serif;color:#EEF2FF}
canvas{position:absolute;left:0;top:0}
.ov{position:absolute;inset:0;pointer-events:none}
#scrim{background:linear-gradient(100deg,rgba(4,6,14,.82) 0%,rgba(4,6,14,.5) 30%,transparent 52%)}
#tint{background:radial-gradient(ellipse 75% 75% at 50% 55%,transparent 45%,rgba(160,20,30,.55) 100%);opacity:0}
#vig{background:radial-gradient(ellipse 85% 85% at 50% 50%,transparent 58%,rgba(0,0,0,.5) 100%)}
.kick{position:absolute;left:84px;top:66px}
.cap{position:absolute;left:84px;top:128px;width:800px}
.kick{display:inline-flex;align-items:center;gap:10px;font-size:22px;font-weight:600;letter-spacing:.08em;padding:8px 18px;border-radius:999px;border:2px solid currentColor}
.kick i{width:9px;height:9px;border-radius:50%;background:currentColor;box-shadow:0 0 10px currentColor}
.old{color:#FF6B6B}.new{color:#5CE1E6}
.cap h1{margin:0;font-size:64px;line-height:1.04;font-weight:600;letter-spacing:-.025em;color:#F4F6FF;text-shadow:0 4px 30px rgba(0,0,0,.6)}
.cap h1 .w{display:inline-block;margin-right:.22em}
.cap .sub{margin:16px 0 0;max-width:640px;font-size:30px;line-height:1.36;font-weight:400;color:#D3DAEE;text-shadow:0 3px 22px rgba(0,0,0,.8)}
.cap .sub b{color:#FFB547;font-weight:600}
.chips{position:absolute;right:70px;top:70px;display:grid;gap:16px;justify-items:end}
.chip{min-width:290px;padding:16px 24px 18px;border-radius:20px;background:rgba(8,12,30,.82);border:1.5px solid #2A3560;box-shadow:0 10px 40px rgba(0,0,0,.45)}
.chip .l{font-size:18px;font-weight:600;letter-spacing:.08em;color:#8C97B8}
.chip .v{margin-top:4px;font-size:60px;line-height:1;font-weight:600;font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.bub{position:absolute;left:0;top:0;padding:13px 22px 15px;border-radius:22px;background:#F4F6FF;color:#0B1026;font-size:29px;font-weight:600;white-space:nowrap;
 transform-origin:30px calc(100% + 16px);box-shadow:0 10px 30px rgba(0,0,0,.45)}
.bub::after{content:"";position:absolute;left:22px;bottom:-15px;border:9px solid transparent;border-top:16px solid #F4F6FF;border-bottom:0}
.bub.staff{background:#FFE7BF}.bub.staff::after{border-top-color:#FFE7BF}
.bub.calm{background:#E6FDFF}.bub.calm::after{border-top-color:#E6FDFF}
.order{position:absolute;left:0;top:0;width:340px;padding:20px 22px;border-radius:22px;background:#0F1630;border:2px solid #5CE1E6;color:#EEF2FF;
 box-shadow:0 0 30px rgba(63,216,224,.35),0 20px 50px rgba(0,0,0,.5);transform-origin:50% 100%}
.order .h{font-size:17px;font-weight:600;letter-spacing:.08em;color:#5CE1E6}
.order .r{display:flex;justify-content:space-between;margin-top:8px;font-size:24px}
.order .tip{margin-top:12px;display:flex;justify-content:space-between;align-items:center;padding:8px 12px;border-radius:12px;background:rgba(255,181,71,.14);color:#FFB547;font-size:24px;font-weight:600}
.order .go{margin-top:12px;text-align:center;padding:10px;border-radius:12px;background:#5CE1E6;color:#062A2C;font-size:23px;font-weight:600}
.ticket{position:absolute;left:0;top:0;padding:14px 22px;border-radius:18px;background:#0F1630;border:2.5px solid #FFB547;color:#EEF2FF;font-size:28px;font-weight:600;white-space:nowrap;
 box-shadow:0 0 26px rgba(255,168,38,.45),0 14px 30px rgba(0,0,0,.5);transform-origin:50% 50%}
.ticket b{display:block;margin-top:4px;color:#FFB547;font-size:36px}
.pop{position:absolute;left:0;top:0;font-size:60px;font-weight:600;color:#FFD27A;text-shadow:0 0 18px rgba(255,168,38,.8),0 3px 10px rgba(0,0,0,.6);white-space:nowrap}
.check{position:absolute;left:0;top:0;width:86px;height:86px;margin:-43px 0 0 -43px;border-radius:50%;background:#5CE1E6;color:#062A2C;display:grid;place-items:center;font-size:54px;font-weight:600;box-shadow:0 0 34px rgba(63,216,224,.8)}
.inset{position:absolute;left:0;top:0;width:270px;height:540px;padding:11px;border-radius:44px;background:#05070D;box-shadow:0 0 0 2px #3A4466,0 30px 70px rgba(0,0,0,.6);transform-origin:50% 100%}
.inset .sc{position:relative;width:100%;height:100%;border-radius:34px;overflow:hidden}
.vf{background:#111827}.vf .lbl{position:absolute;left:0;right:0;top:44px;text-align:center;font-size:20px;font-weight:600;color:#C6CEE6}
.vf .qr{position:absolute;left:39px;top:130px;width:170px;height:170px}.vf .qr img{width:170px;height:170px;border-radius:6px}
.vf .br{position:absolute;width:40px;height:40px;border:5px solid #5CE1E6}.vf .tl{left:-16px;top:-16px;border-right:0;border-bottom:0;border-radius:10px 0 0 0}
.vf .tr{right:-16px;top:-16px;border-left:0;border-bottom:0;border-radius:0 10px 0 0}.vf .bl{left:-16px;bottom:-16px;border-right:0;border-top:0;border-radius:0 0 0 10px}.vf .br2{right:-16px;bottom:-16px;border-left:0;border-top:0;border-radius:0 0 10px 0}
.vf .line{position:absolute;left:-8px;right:-8px;height:4px;background:#7FF6FA;box-shadow:0 0 14px #5CE1E6}
.vf .ok{position:absolute;left:84px;top:345px;width:80px;height:80px;border-radius:50%;background:#5CE1E6;color:#062A2C;display:grid;place-items:center;font-size:48px;font-weight:600;box-shadow:0 0 26px #5CE1E6}
.vf .lbl2{position:absolute;left:0;right:0;top:442px;text-align:center;font-size:21px;font-weight:600;color:#5CE1E6}
.pick{background:#3DDC97;color:#05301E;text-align:center}.pick .t1{position:absolute;left:0;right:0;top:34px;font-size:18px;font-weight:600}
.pick .pq{position:absolute;left:44px;top:72px;width:160px;height:160px;padding:8px;border-radius:10px;background:#fff}.pick .pq img{width:144px;height:144px;display:block}
.pick .t2{position:absolute;left:0;right:0;top:246px;font-size:46px;line-height:1;font-weight:600}
.pick .or{position:absolute;left:14px;right:14px;top:350px;padding:10px 6px;border-radius:12px;background:rgba(5,48,30,.12);font-size:18px;line-height:1.35}.pick .or b{font-size:25px}
.pick .scan{position:absolute;left:30px;top:58px;width:188px;height:188px}.pick .scan .br{position:absolute;width:44px;height:44px;border:6px solid #FFB547}.pick .tl{left:0;top:0;border-right:0;border-bottom:0}.pick .tr{right:0;top:0;border-left:0;border-bottom:0}.pick .bl{left:0;bottom:0;border-right:0;border-top:0}.pick .br2{right:0;bottom:0;border-left:0;border-top:0}
.pick .scan .line{position:absolute;left:0;right:0;height:5px;background:#FFB547;box-shadow:0 0 16px #FFA826}
.pick .tag2{position:absolute;left:14px;right:14px;bottom:18px;padding:8px 0;border-radius:12px;background:#05301E;color:#86E39B;font-size:17px;font-weight:600}
.pick .t4{position:absolute;left:0;right:0;top:298px;font-size:32px;font-weight:600}
.btag{position:absolute;left:0;top:0;padding:8px 16px;border-radius:999px;font-size:26px;font-weight:600;white-space:nowrap;box-shadow:0 8px 24px rgba(0,0,0,.45)}
.check.small{width:62px;height:62px;margin:-31px 0 0 -31px;font-size:38px}
#stress{position:absolute;left:0;top:0;width:180px;height:130px;margin:-120px 0 0 -90px;transform-origin:50% 100%}
.alert{position:absolute;left:0;top:0;padding:12px 24px;border-radius:14px;background:#D0142C;color:#fff;font-size:34px;font-weight:600;letter-spacing:.04em;box-shadow:0 0 30px rgba(255,40,60,.7);white-space:nowrap}
#mid{position:absolute;inset:0;display:grid;place-items:center;font-size:92px;font-weight:600;letter-spacing:-.025em}
#mid span{color:#5CE1E6;text-shadow:0 0 26px rgba(63,216,224,.6)}
#end{position:absolute;inset:0;background:radial-gradient(ellipse 80% 70% at 50% 45%,#111A3E 0%,#0A0F27 55%,#05070F 100%)}
#sign{position:absolute;left:${(W - 1100) / 2}px;top:190px;width:1100px}#sign .neon{width:1100px}
#tag{position:absolute;left:0;right:0;top:690px;text-align:center;font-size:62px;font-weight:600;letter-spacing:-.02em}
#tag span{color:#5CE1E6;text-shadow:0 0 20px rgba(63,216,224,.55)}
#url{position:absolute;left:0;right:0;top:820px;text-align:center}
#url span{display:inline-block;padding:16px 36px;border-radius:999px;font-size:30px;font-weight:600;color:#062A2C;background:#5CE1E6;box-shadow:0 0 30px rgba(63,216,224,.5)}
#black{position:absolute;inset:0;background:#04060E}
</style>
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
</head><body><div id="stage">
<div class="ov" id="scrim"></div><div class="ov" id="tint"></div><div class="ov" id="vig"></div>
<div class="ov" id="fx"></div>
<div class="ov" id="caps"></div>
<div class="chips" id="chips"><div class="chip" id="chipA"><div class="l"></div><div class="v"></div></div><div class="chip" id="chipB"><div class="l"></div><div class="v"></div></div></div>
<div class="ov" id="mid"><div>There’s a <span>better way.</span></div></div>
<div class="ov" id="end"><div id="sign">${signSvg}</div><div id="tag">Faster service. <span>More rounds.</span> Bigger tips.</div><div id="url"><span>roundsdrinks.onrender.com &nbsp;·&nbsp; Try demo mode</span></div></div>
<div class="ov" id="black"></div>
</div>
<script type="module">
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const W = ${W}, H = ${H};
// ---------- timing ----------
const NEW = 10.6, END = 21.8, TOTAL = 26.6;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, p) => a + (b - a) * p;
const ramp = (t, a, b) => clamp((t - a) / (b - a));
const io = p => { p = clamp(p); return p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
const outE = p => 1 - Math.pow(1 - clamp(p), 3);
const back = p => { p = clamp(p); const c = 1.9; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };
const win = (t, a, b, f = .25) => Math.min(outE((t - a) / f), 1 - io((t - b) / f)); // fade in at a, out at b
// Keyframed value: [[t, v], ...] eased between keys.
const keys = (t, k) => { if (t <= k[0][0]) return k[0][1]; for (let i = 1; i < k.length; i++) if (t <= k[i][0]) return lerp(k[i - 1][1], k[i][1], io((t - k[i - 1][0]) / (k[i][0] - k[i - 1][0]))); return k[k.length - 1][1]; };
let seed = 7; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; };

// ---------- renderer ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H); renderer.setPixelRatio(1);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
document.getElementById('stage').prepend(renderer.domElement);
const scene = new THREE.Scene(); scene.background = new THREE.Color('#070B1C'); scene.fog = new THREE.Fog('#070B1C', 9, 20);
const camera = new THREE.PerspectiveCamera(32, W / H, .1, 60);
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(W / 2, H / 2), .45, .5, .9); composer.addPass(bloom);
composer.addPass(new OutputPass());

const std = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: .55, metalness: .05, ...o });
const box = (w, h, d, m) => { const x = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); x.castShadow = x.receiveShadow = true; return x; };

// ---------- the bar ----------
const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), std('#0C1230', { roughness: .8 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
const backWall = new THREE.Mesh(new THREE.PlaneGeometry(40, 10), std('#10183A', { roughness: .9 })); backWall.position.set(0, 5, -2.7); backWall.receiveShadow = true; scene.add(backWall);
const counter = box(6.6, 1.04, .62, std('#18214A', { roughness: .6 })); counter.position.set(0, .52, 0); scene.add(counter);
const top = box(6.8, .06, .78, std('#22305A', { roughness: .35, metalness: .2 })); top.position.set(0, 1.07, 0); scene.add(top);
const edgeMat = new THREE.MeshBasicMaterial({ color: '#FF9A3D' }); edgeMat.toneMapped = false;
const edge = new THREE.Mesh(new THREE.BoxGeometry(6.8, .025, .025), edgeMat); edge.position.set(0, 1.03, .4); scene.add(edge);
const backBar = box(6, .95, .5, std('#141C40')); backBar.position.set(0, .475, -2.25); scene.add(backBar);
const shelfMat = std('#1E2A55');
for (const y of [1.55, 2.1]) { const s = box(5.6, .05, .28, shelfMat); s.position.set(0, y, -2.5); scene.add(s); }
const stripMat = new THREE.MeshBasicMaterial({ color: '#FF9A3D' }); stripMat.toneMapped = false;
for (const y of [1.52, 2.07]) { const s = new THREE.Mesh(new THREE.BoxGeometry(5.6, .015, .015), stripMat); s.position.set(0, y, -2.37); scene.add(s); }
const bottleCols = ['#F2B23A', '#86E39B', '#5CE1E6', '#FF6FAE', '#C9A27A', '#9A8CFF', '#EEF2FF'];
for (const y of [0.95, 1.575, 2.125]) for (let x = -2.6; x < 2.6; x += .21 + rnd() * .12) {
  const c = bottleCols[Math.floor(rnd() * bottleCols.length)], h = .22 + rnd() * .12;
  const m = std(c, { roughness: .2, metalness: .1, transparent: true, opacity: .85, emissive: c, emissiveIntensity: .18 });
  const b = new THREE.Mesh(new THREE.CylinderGeometry(.045, .05, h, 14), m); b.position.set(x, y + h / 2, -2.48 + (y < 1 ? .22 : 0)); scene.add(b);
  const n = new THREE.Mesh(new THREE.CylinderGeometry(.015, .02, .09, 10), m); n.position.set(x, y + h + .045, b.position.z); scene.add(n);
}
// High tables for the new way.
const tables = [[2.55, 1.9], [-2.6, 2.0]].map(([x, z]) => {
  const g = new THREE.Group(); g.position.set(x, 0, z);
  const p = box(.06, 1.02, .06, std('#22305A')); p.position.y = .51; g.add(p);
  const tt = new THREE.Mesh(new THREE.CylinderGeometry(.34, .34, .04, 32), std('#22305A', { roughness: .35 })); tt.position.y = 1.04; tt.castShadow = tt.receiveShadow = true; g.add(tt);
  scene.add(g); return g;
});

// Canvas textures for the card terminal and phone screens.
function canvasTex(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; }
function qrDraw(g, x0, y0, size, dark = '#0B1026') {
  const n = 21, m = size / n; let s = 3; const r = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  g.fillStyle = dark;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const f = (i < 8 && j < 8) || (i > 12 && j < 8) || (i < 8 && j > 12); if (!f && r() > .52) g.fillRect(x0 + i * m, y0 + j * m, m, m); }
  for (const [i, j] of [[0, 0], [14, 0], [0, 14]]) { g.fillRect(x0 + i * m, y0 + j * m, 7 * m, 7 * m); g.fillStyle = '#fff'; g.fillRect(x0 + (i + 1) * m, y0 + (j + 1) * m, 5 * m, 5 * m); g.fillStyle = dark; g.fillRect(x0 + (i + 2) * m, y0 + (j + 2) * m, 3 * m, 3 * m); }
}
const font = (px, w = 600) => w + ' ' + px + 'px Instrument, sans-serif';
const pos = {
  idle: canvasTex(256, 160, (g, w, h) => { g.fillStyle = '#0d2233'; g.fillRect(0, 0, w, h); g.fillStyle = '#9fe'; g.font = font(30); g.textAlign = 'center'; g.fillText('Insert card', w / 2, 92); }),
  proc: canvasTex(256, 160, (g, w, h) => { g.fillStyle = '#0d2233'; g.fillRect(0, 0, w, h); g.fillStyle = '#ffd27a'; g.font = font(30); g.textAlign = 'center'; g.fillText('Processing…', w / 2, 92); }),
  no: canvasTex(256, 160, (g, w, h) => { g.fillStyle = '#b3122a'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.font = font(40); g.textAlign = 'center'; g.fillText('DECLINED', w / 2, 98); }),
  err: canvasTex(256, 160, (g, w, h) => { g.fillStyle = '#b3122a'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.font = font(30); g.textAlign = 'center'; g.fillText('Card error', w / 2, 82); g.font = font(22, 400); g.fillText('Try again', w / 2, 118); }),
};
const scr = {
  cam: canvasTex(128, 256, (g, w, h) => { g.fillStyle = '#111827'; g.fillRect(0, 0, w, h); g.fillStyle = '#fff'; g.fillRect(24, 88, 80, 80); qrDraw(g, 28, 92, 72); g.strokeStyle = '#5CE1E6'; g.lineWidth = 5;
    for (const [x, y, dx, dy] of [[14, 78, 1, 1], [114, 78, -1, 1], [14, 178, 1, -1], [114, 178, -1, -1]]) { g.beginPath(); g.moveTo(x, y + dy * 22); g.lineTo(x, y); g.lineTo(x + dx * 22, y); g.stroke(); } }),
  menu: canvasTex(128, 256, (g, w, h) => { g.fillStyle = '#0F1630'; g.fillRect(0, 0, w, h); g.fillStyle = '#5CE1E6'; g.font = font(20); g.fillText('Rounds', 14, 34);
    for (let i = 0; i < 6; i++) { g.fillStyle = '#22305A'; g.fillRect(12, 56 + i * 30, 70, 10); g.fillStyle = '#5CE1E6'; g.fillRect(90, 52 + i * 30, 26, 18); } g.fillStyle = '#5CE1E6'; g.fillRect(12, 226, 104, 20); }),
  sent: canvasTex(128, 256, (g, w, h) => { g.fillStyle = '#0F1630'; g.fillRect(0, 0, w, h); g.fillStyle = '#5CE1E6'; g.beginPath(); g.arc(64, 110, 34, 0, 7); g.fill();
    g.strokeStyle = '#062A2C'; g.lineWidth = 8; g.beginPath(); g.moveTo(48, 110); g.lineTo(60, 122); g.lineTo(82, 98); g.stroke(); g.fillStyle = '#EEF2FF'; g.font = font(17); g.textAlign = 'center'; g.fillText('Order sent', 64, 172); }),
  green: canvasTex(128, 256, (g, w, h) => { g.fillStyle = '#3DDC97'; g.fillRect(0, 0, w, h); g.fillStyle = '#05301E'; g.textAlign = 'center'; g.font = font(22); g.fillText('Green', 64, 62); g.font = font(120); g.fillText('1', 64, 170); g.font = font(20); g.fillText('Anchor', 64, 222); }),
  bar: canvasTex(128, 256, (g, w, h) => { g.fillStyle = '#0F1630'; g.fillRect(0, 0, w, h); g.strokeStyle = '#FFB547'; g.lineWidth = 5;
    for (const [x, y, dx, dy] of [[18, 70, 1, 1], [110, 70, -1, 1], [18, 186, 1, -1], [110, 186, -1, -1]]) { g.beginPath(); g.moveTo(x, y + dy * 22); g.lineTo(x, y); g.lineTo(x + dx * 22, y); g.stroke(); } }),
};
const qrTex = canvasTex(256, 330, (g, w, h) => { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); qrDraw(g, 28, 28, 200); g.fillStyle = '#0B1026'; g.font = font(34); g.textAlign = 'center'; g.fillText('Scan to order', w / 2, 290); });

// Card terminal on the back bar.
const posBody = box(.22, .07, .3, std('#2B3352', { roughness: .4 })); posBody.position.set(1.55, .985, -2.2); scene.add(posBody);
const posScreenMat = new THREE.MeshBasicMaterial({ map: pos.idle }); posScreenMat.toneMapped = false;
const posScreen = new THREE.Mesh(new THREE.PlaneGeometry(.2, .125), posScreenMat); posScreen.position.set(1.55, 1.07, -2.15); posScreen.rotation.x = -.9; scene.add(posScreen);
// QR stand on the bar.
const qrStand = new THREE.Group(); qrStand.position.set(-.78, 1.1, .2); qrStand.rotation.x = -.25; scene.add(qrStand);
const qrBase = box(.17, .02, .09, std('#22305A')); qrStand.add(qrBase);
const qrMat = new THREE.MeshStandardMaterial({ map: qrTex, emissive: '#5CE1E6', emissiveIntensity: 0, emissiveMap: qrTex, roughness: .4 });
const qrFace = new THREE.Mesh(new THREE.PlaneGeometry(.15, .195), qrMat); qrFace.position.set(0, .11, 0); qrStand.add(qrFace);
const qrBack = box(.16, .205, .012, std('#22305A')); qrBack.position.set(0, .11, -.008); qrStand.add(qrBack);
const scanMat = new THREE.MeshBasicMaterial({ color: '#7FF6FA', transparent: true, opacity: 0 }); scanMat.toneMapped = false;
const scanLine = new THREE.Mesh(new THREE.PlaneGeometry(.17, .008), scanMat); scanLine.position.z = .004; qrStand.add(scanLine);

// Under-bar cooler, bartender side.
const cooler = box(5.4, .7, .3, std('#1B2650', { roughness: .5 })); cooler.position.set(0, .35, -.5); scene.add(cooler);
const coolGlass = new THREE.Mesh(new THREE.PlaneGeometry(5.3, .26), new THREE.MeshStandardMaterial({ color: '#9FEFF2', emissive: '#5CE1E6', emissiveIntensity: .25, transparent: true, opacity: .35, roughness: .1 }));
coolGlass.rotation.x = -Math.PI / 2; coolGlass.position.set(0, .705, -.5); scene.add(coolGlass);
const CAN_COLS = ['#F2B23A', '#3B6FE0', '#D0342C', '#3FAE6A', '#C9D1EA'];
function makeCan(c) { const g = new THREE.Group(); const body = new THREE.Mesh(new THREE.CylinderGeometry(.033, .033, .122, 20), std(c, { roughness: .3, metalness: .6 }));
  const lid = new THREE.Mesh(new THREE.CylinderGeometry(.031, .033, .008, 20), std('#D8DEEA', { roughness: .2, metalness: .9 })); lid.position.y = .065; body.castShadow = true; g.add(body, lid); scene.add(g); return g; }
for (let x = -2.55; x < 2.6; x += .09) { const c = makeCan(CAN_COLS[Math.abs(Math.round(x * 11)) % 5]); c.position.set(x, .62, -.5 + ((Math.round(x * 11) % 2) ? .07 : -.07)); }

// ---------- lights ----------
const hemi = new THREE.HemisphereLight('#8090C8', '#0B1026', .55); scene.add(hemi);
const key = new THREE.SpotLight('#FFD2A0', 60, 18, .7, .6, 1.6); key.position.set(.5, 6, 3.2); key.target.position.set(0, .8, -.3); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -.0004; scene.add(key, key.target);
const rim = new THREE.PointLight('#FF9A3D', 6, 7, 1.8); rim.position.set(0, 2.4, -2.2); scene.add(rim);
const red = new THREE.PointLight('#FF3030', 0, 9, 1.6); red.position.set(0, 3, 1.5); scene.add(red);
const fill = new THREE.PointLight('#5CE1E6', 0, 10, 1.6); fill.position.set(-2, 3, 3); scene.add(fill);
const coolLight = new THREE.PointLight('#8FF3FF', 0, 2.2, 1.5); scene.add(coolLight);

// ---------- faceless figures ----------
function capsule(r, len, mat) { const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 6, 14), mat); m.castShadow = true; return m; }
function figure(color, h = 1) {
  const mat = std(color, { roughness: .42, metalness: .06 });
  const J = n => { const g = new THREE.Group(); g.name = n; return g; };
  const root = J('root'), pelvis = J('pelvis'), spine = J('spine'), neck = J('neck');
  root.scale.setScalar(h); scene.add(root); root.add(pelvis); pelvis.add(spine);
  const hipBall = new THREE.Mesh(new THREE.SphereGeometry(.095, 16, 12), mat); hipBall.castShadow = true; pelvis.add(hipBall);
  const torso = capsule(.085, .42, mat); torso.position.y = .29; spine.add(torso);
  neck.position.y = .6; spine.add(neck);
  const head = new THREE.Mesh(new THREE.SphereGeometry(.125, 24, 18), mat); head.position.y = .15; head.castShadow = true; neck.add(head);
  const limb = (parent, x, y, r1, l1, r2, l2) => {
    const a = J(), b = J(), end = J(); a.position.set(x, y, 0); parent.add(a);
    const u = capsule(r1, l1, mat); u.position.y = -l1 / 2 - .02; a.add(u);
    b.position.y = -l1 - .04; a.add(b); const f = capsule(r2, l2, mat); f.position.y = -l2 / 2 - .02; b.add(f);
    end.position.y = -l2 - .06; b.add(end); return [a, b, end];
  };
  const [lSh, lEl, lHand] = limb(spine, .17, .55, .045, .24, .04, .22);
  const [rSh, rEl, rHand] = limb(spine, -.17, .55, .045, .24, .04, .22);
  const [lHip, lKnee, lFoot] = limb(pelvis, .09, 0, .055, .36, .05, .36);
  const [rHip, rKnee, rFoot] = limb(pelvis, -.09, 0, .055, .36, .05, .36);
  for (const f of [lFoot, rFoot]) { const s = new THREE.Mesh(new THREE.SphereGeometry(.06, 12, 8), mat); s.scale.set(1, .6, 1.8); s.position.z = .05; s.castShadow = true; f.add(s); }
  for (const hnd of [lHand, rHand]) { const s = new THREE.Mesh(new THREE.SphereGeometry(.048, 12, 8), mat); s.castShadow = true; hnd.add(s); }
  return { root, pelvis, spine, neck, head, lSh, lEl, lHand, rSh, rEl, rHand, lHip, lKnee, rHip, rKnee };
}
const P0 = () => ({ x: 0, z: 0, ry: 0, bob: 0, crouch: 0, lean: 0, side: 0, twist: 0, hx: 0, hy: 0, hz: 0,
  la: .05, lsz: .1, le: .15, ra: .05, rsz: .1, re: .15, lh: 0, lk: 0, rh: 0, rk: 0 });
function apply(f, p) {
  if (!p) { f.root.visible = false; return; }
  f.root.visible = true; f.root.position.set(p.x, 0, p.z); f.root.rotation.y = p.ry;
  const c = p.crouch, drop = .9 - (.45 * Math.cos(1.3 * c) + .45 * Math.cos(.9 * c));
  f.pelvis.position.y = .95 + p.bob - drop;
  f.spine.rotation.set(p.lean + .55 * c, p.twist, p.side);
  f.neck.rotation.set(p.hx, p.hy, p.hz);
  f.lSh.rotation.set(-p.la, 0, p.lsz); f.lEl.rotation.set(-p.le, 0, 0);
  f.rSh.rotation.set(-p.ra, 0, -p.rsz); f.rEl.rotation.set(-p.re, 0, 0);
  f.lHip.rotation.set(-(p.lh + 1.3 * c), 0, .03); f.lKnee.rotation.set(p.lk + 2.2 * c, 0, 0);
  f.rHip.rotation.set(-(p.rh + 1.3 * c), 0, -.03); f.rKnee.rotation.set(p.rk + 2.2 * c, 0, 0);
}
// Pose building blocks.
let TR = 0, BEER = null, AFTER_BEER = false, DIP = 0;  // real time, local time in the rush beat
const breathe = (p, _t, k = 0) => { p.lean += .02 * Math.sin(TR * 1.7 + k); p.hy += .08 * Math.sin(TR * .6 + k * 2); return p; };
function walk(p, t, amt = 1, speed = 9) { const s = Math.sin(t * speed), c = Math.cos(t * speed);
  p.lh += .5 * s * amt; p.rh -= .5 * s * amt; p.lk += (.15 + .55 * Math.max(0, -c)) * amt; p.rk += (.15 + .55 * Math.max(0, c)) * amt;
  p.la += -.4 * s * amt; p.ra += .4 * s * amt; p.le += .3 * amt; p.re += .3 * amt; p.bob += .025 * Math.abs(c) * amt; p.lean += .06 * amt; return p; }
function wave(p, t, k = 0, arm = 'r') { const w = Math.sin(t * 11 + k);
  if (arm === 'r') { p.ra = 2.75; p.rsz = .32; p.re = .45 + .35 * w; } else { p.la = 2.75; p.lsz = .32; p.le = .45 + .35 * w; }
  p.bob += .02 * Math.abs(Math.sin(t * 5.5 + k)); p.lean -= .06; return p; }
function crossed(p) { p.la = .75; p.lsz = -.45; p.le = 1.9; p.ra = .75; p.rsz = -.45; p.re = 1.9; return p; }
function headClutch(p, t, k = 1) { const j = .05 * Math.sin(t * 38) * k;
  p.la = 2.45 + j; p.lsz = .95; p.le = 2.35; p.ra = 2.45 - j; p.rsz = .95; p.re = 2.35; p.lean = .22; p.hx = .25 + j; p.hy = .18 * Math.sin(t * 7) * k; return p; }
function reach(p, amt, arm = 'r') { if (arm === 'r') { p.ra = lerp(p.ra, 1.45, amt); p.re = lerp(p.re, .1, amt); } else { p.la = lerp(p.la, 1.45, amt); p.le = lerp(p.le, .1, amt); } p.lean += .15 * amt; return p; }

// ---------- cast ----------
const CUST = ['#C9D1EA', '#FF6FAE', '#9A8CFF', '#7FD4A0', '#E8E2D0', '#8FB8FF', '#7FA8C9', '#B8C2E0', '#F59AC0', '#A6E3C8', '#D6CCFF', '#C7B8E8'];
const crowd = CUST.map((c, i) => figure(c, .97 + ((i * 37) % 7) / 100));
const tender = figure('#FFB547');         // the bartender (both scenes)
const tender2 = figure('#FFD27A', .98);   // second bartender (new way)
const guest = figure('#5CE1E6');          // the guest who orders (new way)
const friend = figure('#FF6FAE', .96);

// Old way: five deep.
const spots = [[-1.95, .82], [-.75, .8], [.35, .78], [1.5, .82], [2.5, .9], [-2.45, 1.42], [-1.3, 1.4], [-.15, 1.45], [.95, 1.42], [2.05, 1.5], [-1.75, 2.05], [.45, 2.1]];
const leaves = { 9: { t: 6.4, dir: 1, say: 'Forget it.' }, 5: { t: 7.3, dir: -1, say: 'We’re leaving.' }, 3: { t: 8.2, dir: 1, say: 'Not worth it.' }, 10: { t: 8.9, dir: -1, say: 'Let’s go elsewhere.' } };
function oldCrowd(i, t) {
  if (t >= NEW - .35) return null;
  const [x, z] = spots[i], p = P0(); p.x = x; p.z = z; p.ry = Math.PI; breathe(p, t, i);
  if (i === 2) { if (t < 2.45) reach(p, outE(t / .6)); else if (t < 3.0) reach(p, 1 - io((t - 2.45) / .5)); if (t > 4.6 && t < 6.2) { p.ra = 2.2; p.re = .6; } else if (t >= 6.2) crossed(p); return p; }
  if ([0, 1, 3, 6, 8, 11].includes(i)) wave(p, t, i * 1.3, i % 2 ? 'r' : 'l');
  else if ([4, 9].includes(i)) { crossed(p); p.hy = .25 * Math.sin(t * 3 + i); p.rk = .25 * Math.max(0, Math.sin(t * 9)); }
  else { p.lean += .12; p.hy = .3 * Math.sin(t * 1.4 + i); }
  const L = leaves[i];
  if (L && t > L.t) {
    const tt = t - L.t, turn = io(tt / .45); p.ry = Math.PI + L.dir * turn * Math.PI / 2 * -1;
    if (tt > .1) { const P = P0(); Object.assign(p, { la: P.la, ra: P.ra, le: P.le, re: P.re, lsz: P.lsz, rsz: P.rsz, lh: 0, rh: 0, lk: 0, rk: 0, lean: 0 }); walk(p, tt, clamp((tt - .1) / .3)); p.hx = .18; }
    p.x = x + L.dir * Math.max(0, tt - .35) * 1.5; p.z = z + Math.max(0, tt - .35) * .25;
  }
  return p;
}
// The stressed bartender, old way.
function oldTender(t) {
  if (t >= NEW - .35) return null;
  const p = P0(); p.z = -.72;
  // Hustle back and forth, take a card, run to the terminal, fumble, give up.
  p.x = keys(t, [[0, -.3], [.7, -1.6], [1.35, -1.6], [1.95, .95], [2.2, .95], [2.45, .35], [3.15, .35], [3.75, 1.55], [8.3, 1.55], [8.9, .35]]);
  p.z = keys(t, [[0, -.72], [3.15, -.72], [3.75, -1.62], [8.3, -1.62], [8.9, -.72]]);
  p.ry = keys(t, [[0, 0], [3.05, 0], [3.45, Math.PI], [8.2, Math.PI], [8.6, 0]]);
  const moving = (t < 2.45 && !(t > .7 && t < 1.35) && !(t > 1.95 && t < 2.2)) || (t > 3.15 && t < 3.75) || (t > 8.3 && t < 8.9);
  if (moving) walk(p, t, 1, 12); else breathe(p, t);
  p.hy += .4 * Math.sin(t * 4.5) * (t < 2.5 ? 1 : .3);
  if (t > .7 && t < 1.35) { p.ra = 1.4; p.re = .2; p.lean += .15; }
  if (t > 2.2 && t < 3.0) reach(p, win(t, 2.25, 2.95, .2));
  if (t > 3.75 && t < 5.05) { const s = Math.sin((t - 3.75) * 7); p.ra = 1.25 + .3 * s; p.re = .5 + .25 * s; p.lean += .12; }  // swiping
  if (t > 5.05 && t < 5.35) { p.ra = 2.5; p.re = .4; }                                        // jerk
  p.crouch = keys(t, [[5.55, 0], [5.95, 1], [6.6, 1], [7.0, 0]]);
  if (t > 5.95 && t < 6.6) { p.ra = 1.1; p.re = .2; }
  if (t > 7.0 && t < 8.1) { const s = Math.sin((t - 7.0) * 8); p.ra = 1.25 + .3 * s; p.re = .5 + .25 * s; p.lean += .12; }
  if (t > 8.9 && t < 9.4) { p.ra = 2.7; p.re = .3; p.hy = .5 * Math.sin(t * 6); }                  // whose card is this?
  if (t >= 9.4) headClutch(p, t, 1);
  if (t > 4.2) p.hy += .06 * Math.sin(t * 40);  // jitter
  return p;
}
// New way.
const nSpots = { guest: [-.62, .82], friend: [-1.35, 1.05], A: [-.75, -.72], B: [1.15, -.72] };
const tablePeople = [[2.25, 1.55, 2.4], [2.9, 2.2, -.7], [-2.3, 1.62, -2.4], [-2.95, 2.3, .6], [1.35, .85, Math.PI]]; // x, z, facing
function newGuest(t) {
  const u = t - NEW; if (u < -.35 || t > END) return null;
  const [x, z] = nSpots.guest, p = P0(); p.x = x; p.z = z; p.ry = Math.PI; breathe(p, t, 3);
  const lift = win(u, .8, 3.2, .45);   // scanning the QR
  p.ra = lerp(p.ra, 1.05, lift); p.re = lerp(p.re, 1.15, lift); p.lean += .12 * lift; p.hx = .35 * lift;
  const hold = win(u, 3.2, 6.9, .3);    // holding the phone after ordering
  p.ra = lerp(p.ra, .7, hold); p.re = lerp(p.re, 1.5, hold);
  const show = win(u, 7.0, 8.35, .3);   // show the pickup screen
  p.ra = lerp(p.ra, 1.6, show); p.re = lerp(p.re, .35, show);
  const take = outE(ramp(u, 8.35, 8.8)); if (u > 8.35) { p.la = lerp(p.la, 1.0, take); p.le = lerp(p.le, 1.2, take); p.ra = lerp(p.ra, .05, take); p.re = lerp(p.re, .15, take); }
  if (u > 8.9) { const c = io(ramp(u, 8.9, 9.25)) * (1 - io(ramp(u, 9.6, 9.95))); p.la = lerp(p.la, 2.3, c); p.le = lerp(p.le, .9, c); p.ry = Math.PI + .5 * c; }
  return p;
}
function newFriend(t) {
  const u = t - NEW; if (u < -.35 || t > END) return null;
  const [x, z] = nSpots.friend, p = P0(); p.x = x; p.z = z; p.ry = Math.PI - .5; breathe(p, t, 5);
  const take = outE(ramp(u, 8.45, 8.9)); p.ra = lerp(p.ra, 1.0, take); p.re = lerp(p.re, 1.2, take);
  if (u > 8.9) { const c = io(ramp(u, 8.9, 9.25)) * (1 - io(ramp(u, 9.6, 9.95))); p.ra = lerp(p.ra, 2.3, c); p.re = lerp(p.re, .9, c); p.ry = Math.PI - .5 - .3 * c; }
  return p;
}
function newA(t) {
  const u = t - NEW; if (u < -.35 || t > END) return null;
  const p = P0(); p.x = keys(u, [[0, -.75], [4.1, -.75], [4.5, -.35], [6.0, -.35], [6.5, -.65]]); p.z = -.72; breathe(p, t, 1);
  if (u > 4.1 && u < 4.5) walk(p, u, 1, 11);
  if (u > 4.4 && u < 4.8) { p.ra = 2.2; p.re = .5; }                          // claim
  if (u > 4.9 && u < 6.2) { const s = Math.sin(u * 22); p.ra = 2.05 + .18 * s; p.re = 1.6; p.la = 2.05 + .18 * s; p.lsz = .5; p.le = 1.75; p.lean = -.05; } // shake
  if (u > 6.2 && u < 6.75) reach(p, win(u, 6.25, 6.7, .2)); if (u > 6.2 && u < 6.75) reach(p, win(u, 6.25, 6.7, .2), 'l');
  const scan = win(u, 7.15, 8.2, .3); p.ra = lerp(p.ra, 1.55, scan); p.re = lerp(p.re, .45, scan); p.lean += .1 * scan;
  const give = win(u, 8.25, 8.75, .2); reach(p, give); reach(p, give, 'l');
  if (u > 9.0) { p.hx = .15 * Math.sin(u * 3); }
  return p;
}
function newB(t) {
  const u = t - NEW; if (u < -.35 || t > END) return null;
  const p = P0(); p.x = keys(u, [[0, 1.15], [4.8, 1.15], [5.2, .9], [5.6, .9], [6.0, 1.5], [7.5, 1.5], [7.9, 1.15]]); p.z = -.72; breathe(p, t, 2);
  if ((u > 4.8 && u < 5.2) || (u > 5.6 && u < 6.0) || (u > 7.5 && u < 7.9)) walk(p, u, 1, 11);
  if ((u > 5.15 && u < 5.5) || (u > 5.95 && u < 6.3)) { p.ra = 2.2; p.re = .5; }
  if (u > 6.4 && u < 7.4) { const s = Math.sin(u * 20); p.ra = 2.0 + .18 * s; p.re = 1.6; p.la = 2.0 + .18 * s; p.lsz = .5; p.le = 1.75; }
  if (u > 8.0 && u < 8.6) reach(p, win(u, 8.05, 8.55, .2));
  return p;
}
function newTable(i, t) {
  const u = t - NEW; if (u < -.35 || t > END) return null;
  const [x, z, ry] = tablePeople[i], p = P0(); p.x = x; p.z = z; p.ry = ry; breathe(p, t, i * 2);
  p.la = .9; p.le = 1.3;                                       // drink in hand
  const look = win(u, 9.2 + i * .25, 10.6, .3); p.ra = lerp(p.ra, .8, look); p.re = lerp(p.re, 1.25, look); p.hx = .35 * look; // ordering again
  p.hy += .25 * Math.sin(t * 1.1 + i) * (1 - look);
  return p;
}

// ---------- the rush: scan down the line, cans from the cooler ----------
const BEER_LEN = 9.8, LX = [-2.2, -1.35, -.5, .35, 1.2], STEP = 1.3, B0 = 1.3;
const LINE = [['Pink', 2, '#FF6FAE'], ['Blue', 3, '#5C9DFF'], ['Purple', 4, '#9A8CFF'], ['Yellow', 5, '#F2E35A'], ['Orange', 6, '#FF9A3D']];
const scannedAt = i => B0 + i * STEP + .25, servedAt = i => B0 + i * STEP + .95, takenAt = i => BEER_LEN - 1.55 + i * .06;
function beerA(b) {
  const p = P0(); p.z = -.8; breathe(p, 0, 1);
  const k = [[0, LX[0] - .7], [B0 - .05, LX[0]]];
  for (let i = 1; i < 5; i++) k.push([B0 + i * STEP - .34, LX[i - 1]], [B0 + i * STEP - .02, LX[i]]);
  p.x = keys(b, k);
  let moving = b > .3 && b < B0 - .05; for (let i = 1; i < 5; i++) if (b > B0 + i * STEP - .34 && b < B0 + i * STEP - .02) moving = true;
  if (moving) walk(p, b, 1, 13);
  const i = clamp(Math.floor((b - B0 + .34) / STEP), 0, 4), l = b - B0 - i * STEP;
  if (b > B0 - .1) {
    const sc = win(l, -.02, .36, .08); p.ra = lerp(p.ra, 1.5, sc); p.re = lerp(p.re, .45, sc); p.lean += .08 * sc;   // scan the phone
    const c = win(l, .36, .78, .1); p.crouch = .8 * c; p.ra = lerp(p.ra, .3, c); p.re = lerp(p.re, .1, c);            // into the cooler
    const pl = win(l, .74, 1.08, .1); p.ra = lerp(p.ra, 1.25, pl); p.re = lerp(p.re, .25, pl); p.lean += .3 * pl;      // bottle on the bar
  }
  return p;
}
function beerGuest(i, b) {
  const p = P0(); p.x = LX[i]; p.z = .84; p.ry = Math.PI; breathe(p, 0, i * 1.7);
  const sc = scannedAt(i), tk = takenAt(i);
  const down = io(ramp(b, sc + .15, sc + .45)); p.ra = lerp(1.6, .5, down); p.re = lerp(.35, 1.3, down);   // phone up until scanned
  const k = outE(ramp(b, tk, tk + .3)); p.la = lerp(p.la, 1.0, k); p.le = lerp(p.le, 1.2, k);
  const ch = io(ramp(b, tk + .45, tk + .8)); p.la = lerp(p.la, 2.35, ch); p.le = lerp(p.le, .75, ch);
  return p;
}

// ---------- props ----------
const cardCols = ['#E7C55A', '#3B6FE0', '#1A1A1A', '#C0C6D8', '#B83A5A'];
function makeCard(c) { const m = box(.056, .088, .006, std(c, { roughness: .3, metalness: .4 })); scene.add(m); return m; }
function makePhone(screens) {
  const g = new THREE.Group(); const b = box(.075, .15, .01, std('#0A0D18', { roughness: .3, metalness: .5 })); g.add(b);
  const mat = new THREE.MeshBasicMaterial({ map: screens }); mat.toneMapped = false;
  const s = new THREE.Mesh(new THREE.PlaneGeometry(.066, .138), mat); s.position.z = .0056; g.add(s); g.userData.mat = mat; scene.add(g); return g;
}
function makeGlass(liquid) {
  const g = new THREE.Group();
  const gl = new THREE.Mesh(new THREE.CylinderGeometry(.045, .036, .11, 20, 1, true), new THREE.MeshStandardMaterial({ color: '#CFE8FF', transparent: true, opacity: .35, roughness: .05, side: THREE.DoubleSide }));
  const lq = new THREE.Mesh(new THREE.CylinderGeometry(.041, .034, .075, 20), new THREE.MeshStandardMaterial({ color: liquid, emissive: liquid, emissiveIntensity: .35, roughness: .2 }));
  lq.position.y = -.015; gl.castShadow = true; g.add(gl, lq); scene.add(g); return g;
}
const heldCards = [[0, 'l'], [1, 'r'], [3, 'r'], [6, 'l'], [8, 'r'], [11, 'r']].map(([i, s], k) => ({ fig: crowd[i], i, side: s, mesh: makeCard(cardCols[k % cardCols.length]) }));
const theCard = makeCard('#E7C55A');
const gPhone = makePhone(scr.cam), aPhone = makePhone(scr.bar), shaker = new THREE.Mesh(new THREE.CylinderGeometry(.045, .055, .22, 20), std('#C9D1EA', { roughness: .2, metalness: .9 }));
shaker.castShadow = true; scene.add(shaker);
const shaker2 = shaker.clone(); scene.add(shaker2);
const tablePhones = tablePeople.map(() => makePhone(scr.menu));
const lineTex = LINE.map(([name, n, c]) => canvasTex(128, 256, (g, w, h) => { g.fillStyle = c; g.fillRect(0, 0, w, h); g.fillStyle = '#0B1026'; g.textAlign = 'center'; g.font = font(22); g.fillText(name, 64, 62); g.font = font(120); g.fillText(String(n), 64, 170); }));
const linePhones = lineTex.map(t => makePhone(t));
function makeBottle(label) {
  const g = new THREE.Group(), glass = std('#C06A1C', { roughness: .12, metalness: .1, emissive: '#9A4E10', emissiveIntensity: .6 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(.036, .036, .15, 20), glass); body.position.y = .075;
  const shoulder = new THREE.Mesh(new THREE.CylinderGeometry(.014, .036, .05, 20), glass); shoulder.position.y = .175;
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(.013, .014, .07, 14), glass); neck.position.y = .235;
  const lab = new THREE.Mesh(new THREE.CylinderGeometry(.0368, .0368, .065, 20), std(label, { roughness: .5, emissive: label, emissiveIntensity: .25 })); lab.position.y = .08;
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(.015, .015, .012, 14), std('#E8C35A', { metalness: .8, roughness: .3 })); cap.position.y = .275;
  [body, shoulder, neck, lab, cap].forEach(m => { m.castShadow = true; g.add(m); }); g.scale.setScalar(1.45); scene.add(g); return g; }
const cans = LINE.map(() => makeBottle('#F4E7C8'));
const glasses = [makeGlass('#E9F59A'), makeGlass('#5A3A22')];
const tableGlasses = tablePeople.map((_, i) => makeGlass(['#F2B23A', '#86E39B', '#FF6FAE', '#F2B23A', '#E9F59A'][i]));
const tmp = new THREE.Vector3(), q = new THREE.Quaternion();
const handPos = (h, off = 0) => { h.updateWorldMatrix(true, false); tmp.set(0, -off, 0).applyMatrix4(h.matrixWorld); return tmp.clone(); };
function holdIn(mesh, hand, off = .05, extra) { hand.updateWorldMatrix(true, false); mesh.position.copy(handPos(hand, off)); hand.getWorldQuaternion(q); mesh.quaternion.copy(q); if (extra) mesh.rotateX(extra.x || 0), mesh.rotateY(extra.y || 0), mesh.rotateZ(extra.z || 0); mesh.visible = true; }

// ---------- overlays ----------
const $ = id => document.getElementById(id);
const fx = $('fx');
const el = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; fx.appendChild(d); return d; };
const project = v => { const p = v.clone().project(camera); return { x: (p.x + 1) / 2 * W, y: (1 - p.y) / 2 * H, ok: p.z < 1 }; };
const headTop = f => { f.head.updateWorldMatrix(true, false); return new THREE.Vector3(0, .2, 0).applyMatrix4(f.head.matrixWorld); };
const bubbles = [
  [.5, 2.3, () => crowd[1], 'Two IPAs!', '', -3], [1.0, 2.9, () => crowd[3], 'Excuse me!', '', 2], [1.6, 3.4, () => crowd[0], 'Can I close my tab?', '', -2],
  [2.2, 4.0, () => crowd[7], 'Hello?!', '', 3], [4.0, 5.6, () => tender, 'Come on…', 'staff', 0], [4.4, 6.0, () => crowd[6], 'This is taking forever.', '', -2],
  [6.05, 7.4, () => crowd[2], 'Is that my card?!', '', 2], [6.4, 7.7, () => crowd[9], 'Forget it.', '', -2], [7.3, 8.6, () => crowd[5], 'We’re leaving.', '', 2],
  [8.2, 9.4, () => crowd[3], 'Not worth it.', '', -2], [8.9, 9.95, () => tender, 'Whose card is this?!', 'staff', 0],
  [NEW + 8.05, NEW + 9.15, () => tender, 'Here you go, Maya!', 'calm', 0],
].map(([a, b, who, text, cls, rot]) => ({ a, b, who, rot, d: el('bub ' + cls, text) }));
const stress = el('', '<svg id="stress" viewBox="0 0 180 130"><g stroke="#FF5A5A" stroke-width="7" stroke-linecap="round" fill="none"><path d="M30 70 L14 52"/><path d="M90 40 L90 14"/><path d="M150 70 L166 52"/></g><path id="drop1" d="M40 92 q8 14 0 22 q-8 -8 0 -22z" fill="#8FD8FF"/><path id="drop2" d="M142 88 q8 14 0 22 q-8 -8 0 -22z" fill="#8FD8FF"/></svg>');
const orderBubble = el('order', '<div class="h">MAYA · SMALL VICTORIES</div><div class="r"><span>Margarita</span><span>$14.00</span></div><div class="r"><span>Espresso Martini</span><span>$16.00</span></div><div class="tip"><span>Tip 25%</span><span>$7.50</span></div><div class="go">Order sent ✓</div>');
const tickets = [
  { a: NEW + 3.75, claim: NEW + 4.55, by: () => tender, x: -.75, label: 'Maya · 2 drinks', tip: '+$7.50 tip', d: null },
  { a: NEW + 4.5, claim: NEW + 5.2, by: () => tender2, x: .55, label: 'Table 4 · 3 drinks', tip: '+$6.20 tip', d: null },
  { a: NEW + 5.1, claim: NEW + 6.0, by: () => tender2, x: 1.85, label: 'Jordan · 1 drink', tip: '+$4.00 tip', d: null },
];
for (const k of tickets) { k.d = el('ticket', k.label + '<b>' + k.tip + '</b>'); k.pop = el('pop', k.tip.replace(' tip', '')); }
const posAlert = el('alert', '');
const checks = [{ t: NEW + 2.25, at: () => qrStand.localToWorld(new THREE.Vector3(0, .11, 0)) }, { t: NEW + 7.95, at: () => handPos(guest.rHand, .1) }].map(c => ({ ...c, d: el('check', '✓') }));
const again = [0, 1, 2, 3].map(i => ({ i, t: NEW + 9.5 + i * .3, d: el('bub calm', ['Another round ✓', 'Same again ✓', 'Ordered ✓', 'One more ✓'][i]) }));
const kicks = [['old', 'THE OLD WAY', .2, 9.5], ['new', 'WITH ROUNDS', NEW + .2, END - .2]].map(([cls, k, a, b]) => { const d = document.createElement('span'); d.className = 'kick ' + cls; d.innerHTML = '<i></i>' + k; $('caps').appendChild(d); return { a, b, d }; });
const caps = [
  [.3, 4.0, 'Five deep at the bar.'], [4.0, 6.3, 'Fumbling with cards.'], [6.3, 9.45, 'Long waits. People walk out.'],
  [NEW + .3, NEW + 2.55, 'Scan the bar’s QR to open the menu.'],
  [NEW + 2.55, NEW + 3.9, 'Order and pay. It goes straight to the bar.', 'No waiting to catch the bartender’s eye.'],
  [NEW + 3.9, NEW + 6.9, 'Every round and tip lands at the bar instantly.', 'Bartenders see the order the moment it is paid.'],
  [NEW + 6.9, NEW + 9.2, 'At the bar, one scan and it’s yours.', 'Or say the code word and last name. It’s not a second order: it <b>replaces running a card</b>, and makes sure the right person gets the drinks.'],
  [NEW + 9.2, END - .2, 'No crowd at the bar, so guests order another round.'],
].map(([a, b, h, sub]) => { const d = document.createElement('div'); d.className = 'cap';
  d.innerHTML = '<h1>' + h.split(' ').map(w => '<span class="w">' + w + '</span>').join('') + '</h1>' + (sub ? '<p class="sub">' + sub + '</p>' : ''); $('caps').appendChild(d); return { a, b, d }; });
// Phone screen insets: the viewfinder on the bar's QR, then the pickup screen.
const qrURL = (() => { const c = document.createElement('canvas'); c.width = c.height = 220; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 220, 220); qrDraw(g, 10, 10, 200); return c.toDataURL(); })();
const insetScan = el('inset', '<div class="sc vf"><div class="lbl">Scan the QR on the bar</div><div class="qr"><img src="' + qrURL + '"><span class="br tl"></span><span class="br tr"></span><span class="br bl"></span><span class="br br2"></span><div class="line"></div></div><div class="ok">✓</div><div class="lbl2">Small Victories · Menu</div></div>');
const insetPick = el('inset', '<div class="sc pick"><div class="t1">Show this at the bar</div><div class="pq"><img src="' + qrURL + '"></div><div class="scan"><span class="br tl"></span><span class="br tr"></span><span class="br bl"></span><span class="br br2"></span><div class="line"></div></div><div class="t2">Green 1</div><div class="t4">Anchor</div><div class="or">No phone? Say<br><b>“Anchor, Chen”</b></div><div class="tag2">Matched · Maya’s round ✓</div></div>');
const beerTags = LINE.map(([name, n, c]) => { const d = el('btag', ''); return { d, name, n, c }; });
const beerChecks = LINE.map(() => el('check small', '✓'));
const beerCaps = [[.2, 4.6, 'A rush at the bar? Scan down the line.', 'Everyone already ordered and paid. Each scan pulls up that guest’s round.'], [4.6, BEER_LEN - .35, 'Grab from the cooler. Served in seconds.']].map(([a, b, h, sub]) => {
  const d = document.createElement('div'); d.className = 'cap'; d.innerHTML = '<h1>' + h.split(' ').map(w => '<span class="w">' + w + '</span>').join('') + '</h1>' + (sub ? '<p class="sub">' + sub + '</p>' : ''); $('caps').appendChild(d); return { a, b, d }; });

// ---------- camera ----------
const shots = [ // t, position, target
  [0, [.5, 4.4, 8.2], [0, .85, -.2]], [3.5, [.4, 4.1, 7.4], [.1, .9, -.3]], [4.1, [4.5, 2.6, 1.0], [1.3, 1.05, -1.65]], [7.1, [4.35, 2.5, .9], [1.25, 1.0, -1.6]],
  [7.75, [.5, 4.3, 8.0], [0, .85, -.2]], [10.2, [.4, 4.1, 7.6], [0, .85, -.2]],
  [NEW - .01, [-.3, 4.4, 8.2], [-.1, .85, -.2]], [NEW + .4, [-.3, 4.3, 8.0], [-.2, .85, -.2]], [NEW + 1.25, [.55, 2.05, 1.9], [-.55, 1.25, .1]], [NEW + 2.7, [.5, 2.0, 1.8], [-.55, 1.25, .1]],
  [NEW + 3.55, [.3, 4.0, 7.2], [.2, .95, -.3]], [NEW + 6.6, [.2, 3.9, 6.9], [.1, .95, -.3]], [NEW + 7.25, [1.35, 2.0, 2.3], [-.55, 1.4, -.2]], [NEW + 8.75, [1.3, 1.95, 2.2], [-.55, 1.4, -.2]],
  [NEW + 9.5, [.2, 4.6, 8.8], [0, .85, .3]], [END, [.2, 4.7, 9.2], [0, .85, .3]],
];
const CUTS = [NEW - .01]; // hard cut (hidden behind the transition card)
function cam(t) {
  let i = 0; while (i + 1 < shots.length && shots[i + 1][0] <= t) i++;
  const a = shots[i], b = shots[Math.min(i + 1, shots.length - 1)];
  const p = b === a || CUTS.includes(b[0]) ? 0 : io((t - a[0]) / (b[0] - a[0]));
  camera.position.set(...a[1].map((v, k) => lerp(v, b[1][k], p))); camera.lookAt(...a[2].map((v, k) => lerp(v, b[2][k], p)));
}

// ---------- sign ----------
let signAnims = [];
const fmt = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const C3 = new THREE.Color();

window.ready = async () => { await document.fonts.ready; signAnims = document.getAnimations().filter(a => a.effect?.target?.closest?.('#sign')); signAnims.forEach(a => a.pause()); for (const t of Object.values(scr)) t.needsUpdate = true; return signAnims.length; };
function renderStory(t) {
  const isNew = t >= NEW - .35, u = t - NEW;
  // Lighting mood.
  const m = isNew ? 1 : 0, stressK = isNew ? 0 : clamp(t / 9);
  key.color.set(isNew ? '#E6F4FF' : '#FFD2A0'); key.intensity = isNew ? 55 : 48;
  rim.color.set(isNew ? '#5CE1E6' : '#FF9A3D'); edgeMat.color.set(isNew ? '#5CE1E6' : '#FF8A3D'); stripMat.color.set(isNew ? '#5CE1E6' : '#FF9A3D');
  red.intensity = isNew ? 0 : 10 * stressK * (.8 + .2 * Math.sin(t * 6)); fill.intensity = isNew ? 9 : 0;
  scene.background.set(isNew ? '#071022' : '#0A0A1A');
  tables.forEach(g => g.visible = isNew);
  // Figures.
  crowd.forEach((f, i) => apply(f, oldCrowd(i, t)));
  apply(tender, isNew ? newA(t) : oldTender(t)); apply(tender2, newB(t)); apply(guest, newGuest(t)); apply(friend, newFriend(t));
  // New-way table guests reuse crowd figures 0-4 when the old crowd is gone.
  if (isNew) tablePeople.forEach((_, i) => apply(crowd[i], newTable(i, t)));
  if (BEER !== null) { apply(tender, beerA(BEER)); apply(guest, null); apply(friend, null); LINE.forEach((_, i) => apply(crowd[5 + i], beerGuest(i, BEER))); tablePeople.forEach((_, i) => apply(crowd[i], null));
    const pb = P0(); pb.x = 2.6; pb.z = -.75; breathe(pb, 0, 4); apply(tender2, pb); }
  scene.updateMatrixWorld(true);
  // Props, old way.
  heldCards.forEach(c => { const leave = leaves[c.i]; if (isNew) { c.mesh.visible = false; return; } holdIn(c.mesh, c.side === 'r' ? c.fig.rHand : c.fig.lHand, .06); });
  if (!isNew) {
    if (t < 2.75) holdIn(theCard, crowd[2].rHand, .06);
    else if (t < 5.25 || t > 6.45) holdIn(theCard, tender.rHand, .06);
    else { // dropped: falls behind the bar and lies on the floor until picked up
      tender.rHand.updateWorldMatrix(true, false);
      const tt = t - 5.25, start = new THREE.Vector3(1.6, 1.55, -1.45);
      theCard.position.set(start.x - .25 * Math.min(tt, .55), Math.max(.01, start.y - 4.9 * tt * tt), start.z + .3 * Math.min(tt, .55));
      theCard.rotation.set(-Math.PI / 2 + (tt < .55 ? tt * 14 : 0), tt * 6 * (tt < .55), 0); theCard.visible = true;
    }
    posScreenMat.map = t < 3.95 ? pos.idle : t < 4.6 ? pos.proc : t < 7.3 ? pos.no : t < 7.75 ? pos.proc : pos.err;
  } else { theCard.visible = false; posScreenMat.map = pos.idle; }
  // Props, new way.
  const vis = (o, v) => { o.visible = v; };
  if (isNew) {
    holdIn(gPhone, guest.rHand, .06, { x: u > 6.95 && u < 8.4 ? 0 : 0, y: u > 6.95 && u < 8.4 ? Math.PI : 0 });
    gPhone.userData.mat.map = u < 2.25 ? scr.cam : u < 3.25 ? scr.menu : u < 6.95 ? scr.sent : scr.green;
    vis(gPhone, u < 8.4);
    // Scanning line and glowing QR.
    const sc = win(u, 1.45, 2.25, .15); scanMat.opacity = sc; scanLine.position.y = .11 + .085 * Math.cos((u - 1.45) * 7);
    qrMat.emissiveIntensity = .9 * Math.max(win(u, 2.2, 2.7, .1), .12);
    holdIn(aPhone, tender.rHand, .06, { y: 0 }); vis(aPhone, u > 7.05 && u < 8.3);
    // Shakers.
    if (u > 4.9 && u < 6.2) { tender.rHand.updateWorldMatrix(true, false); tender.lHand.updateWorldMatrix(true, false); shaker.position.copy(handPos(tender.rHand)).lerp(handPos(tender.lHand), .5); shaker.position.y += .05; shaker.rotation.set(.3 * Math.sin(u * 22), 0, .4); shaker.visible = true; } else shaker.visible = false;
    if (u > 6.4 && u < 7.4) { shaker2.position.copy(handPos(tender2.rHand)).lerp(handPos(tender2.lHand), .5); shaker2.position.y += .05; shaker2.rotation.set(.3 * Math.sin(u * 20), 0, -.4); shaker2.visible = true; } else shaker2.visible = false;
    // Drinks: appear on the bar, then go to the guest and friend.
    glasses.forEach((g, k) => {
      const onBar = new THREE.Vector3(-.7 + k * .17 - .08, 1.155, .05);
      if (u < 6.45) { g.visible = false; return; }
      g.visible = true; g.scale.setScalar(outE(ramp(u, 6.45, 6.7)));
      if (u < 8.45 + k * .1) { g.position.copy(onBar); g.rotation.set(0, 0, 0); }
      else holdIn(g, k ? friend.rHand : guest.lHand, .05, { x: Math.PI });
    });
    tablePeople.forEach((_, i) => { holdIn(tableGlasses[i], crowd[i].lHand, .05, { x: Math.PI }); holdIn(tablePhones[i], crowd[i].rHand, .06); vis(tablePhones[i], u > 9.15 + i * .25 && u < 10.7); tablePhones[i].userData.mat.map = u > 9.5 + i * .3 ? scr.sent : scr.menu; });
  } else { [gPhone, aPhone, shaker, shaker2, ...glasses, ...tableGlasses, ...tablePhones].forEach(o => o.visible = false); scanMat.opacity = 0; qrMat.emissiveIntensity = 0; }
  qrStand.visible = isNew;
  // Props, the rush.
  LINE.forEach((_, i) => {
    const ph = linePhones[i], can = cans[i];
    if (BEER === null) { ph.visible = can.visible = false; return; }
    holdIn(ph, crowd[5 + i].rHand, .06, { y: Math.PI }); ph.visible = BEER < scannedAt(i) + .4;
    const b = BEER, start = B0 + i * STEP + .55;
    if (b < start) can.visible = false;
    else if (b < servedAt(i)) holdIn(can, tender.rHand, .045);
    else if (b < takenAt(i)) { can.visible = true; can.position.set(LX[i] - .04, 1.1, -.06); can.rotation.set(0, 0, 0); }
    else { holdIn(can, crowd[5 + i].lHand, .03, { x: Math.PI }); can.translateY(-.12); }
  });
  if (BEER !== null) { [gPhone, shaker, shaker2, ...glasses, ...tableGlasses, ...tablePhones].forEach(o => o.visible = false);
    const i = clamp(Math.floor((BEER - B0 + .34) / STEP), 0, 4), l = BEER - B0 - i * STEP; holdIn(aPhone, tender.rHand, .06); aPhone.visible = BEER > B0 - .1 && l > -.05 && l < .4;
    const open = BEER > B0 - .1 ? win(l, .4, .85, .12) : 0; coolLight.position.set(LX[i], .95, -.45); coolLight.intensity = 4.5 * open; coolGlass.material.emissiveIntensity = .25 + 1.2 * open; }
  else { coolLight.intensity = 0; coolGlass.material.emissiveIntensity = .25; }
  cam(t);
  if (BEER !== null) { const cx = lerp(LX[0] + .35, LX[4] - .45, io(ramp(BEER, .3, BEER_LEN - 1.6))); camera.position.set(cx + .2, 4.9, 3.75); camera.lookAt(cx, 1.0, -.8); }
  composer.render();

  // ---------- overlays ----------
  $('tint').style.opacity = isNew ? 0 : .85 * io(ramp(t, 3, 9.3));
  $('scrim').style.opacity = t < END ? 1 : 0;
  for (const b of bubbles) {
    const o = win(t, b.a, b.b, .22); b.d.style.display = o > 0 ? '' : 'none'; if (!(o > 0)) continue;
    const pt = project(headTop(b.who())), s = back(ramp(t, b.a, b.a + .35)); if (pt.x < 0 || pt.x > W || pt.y < 60 || pt.y > H) { b.d.style.display = 'none'; continue; } pt.x = clamp(pt.x, 60, W - b.d.offsetWidth - 20); pt.y = Math.max(pt.y, b.d.offsetHeight + 200);
    b.d.style.opacity = o; b.d.style.transform = 'translate(' + (pt.x - 30) + 'px,' + (pt.y - 16) + 'px) translateY(-100%) rotate(' + b.rot + 'deg) scale(' + s + ')';
  }
  // Stress marks over the old bartender.
  const so = isNew ? 0 : clamp(.35 + stressK) * win(t, 1.0, NEW - .5, .4);
  const sp = project(headTop(tender)); const sd = $('stress');
  sd.style.opacity = so; sd.style.transform = 'translate(' + sp.x + 'px,' + sp.y + 'px) scale(' + (1.1 + .4 * stressK + .08 * Math.sin(t * 30)) + ')';
  for (const [id, k] of [['drop1', 0], ['drop2', .5]]) { const ph = ((t * 1.4 + k) % 1); $(id).style.transform = 'translateY(' + ph * 40 + 'px)'; $(id).style.opacity = 1 - ph; }
  // Chips: old way wait and walk-outs; new way rounds and tips.
  const chipShow = win(t, .9, END - .3, .4);
  $('chips').style.opacity = chipShow * (t > NEW - .6 && t < NEW + .2 ? 0 : 1);
  const A = $('chipA'), B = $('chipB');
  if (!isNew) {
    const wait = 6.2 * t * t + 20 * t;  // seconds waited, speeding up
    A.querySelector('.l').textContent = 'WAITING'; A.querySelector('.v').textContent = fmt(wait); A.querySelector('.v').style.color = C3.set('#FFD27A').lerp(new THREE.Color('#FF5A5A'), clamp(t / 7)).getStyle();
    const gone = Object.values(leaves).filter(L => t > L.t + .2).length;
    B.querySelector('.l').textContent = 'WALKED OUT'; B.querySelector('.v').textContent = gone ? gone + ' guest' + (gone > 1 ? 's' : '') : '0'; B.querySelector('.v').style.color = gone ? '#FF5A5A' : '#8C97B8';
  } else {
    const served = BEER !== null ? LINE.filter((_, i) => BEER > servedAt(i) + .2).length : AFTER_BEER ? LINE.length : 0;
    const claimed = tickets.filter(k => t > k.claim + .5).length + served, re = again.filter(a => t > a.t + .2).length;
    A.querySelector('.l').textContent = 'ROUNDS SOLD'; A.querySelector('.v').textContent = String(18 + claimed + re); A.querySelector('.v').style.color = '#5CE1E6';
    const tips = [7.5, 6.2, 4.0].reduce((s, v, i) => s + (t > tickets[i].claim + .5 ? v : 0), 41.3) + 2 * served;
    B.querySelector('.l').textContent = 'BARTENDER TIPS'; B.querySelector('.v').textContent = '$' + tips.toFixed(2); B.querySelector('.v').style.color = '#FFB547';
  }
  // Order bubble from the guest's phone, then it flies to the bar as a ticket.
  const ob = win(t, NEW + 2.45, NEW + 3.75, .2);
  orderBubble.style.display = ob > 0 ? '' : 'none';
  if (ob > 0) { const pp = project(handPos(guest.rHand, .1)); const s = back(ramp(t, NEW + 2.45, NEW + 2.85)) * (1 - .6 * io(ramp(t, NEW + 3.45, NEW + 3.75)));
    orderBubble.style.opacity = ob; orderBubble.style.transform = 'translate(' + clamp(pp.x + 100, 40, W - 380) + 'px,' + clamp(pp.y - 380, 230, H - 420) + 'px) scale(' + s + ')';
    orderBubble.querySelector('.go').style.background = t > NEW + 3.1 ? '#5CE1E6' : '#22305A'; orderBubble.querySelector('.go').style.color = t > NEW + 3.1 ? '#062A2C' : '#A3AECB';
    orderBubble.querySelector('.go').textContent = t > NEW + 3.1 ? 'Order sent ✓' : 'Pay $40.37'; }
  for (const k of tickets) {
    const shown = t > k.a && t < k.claim + .45; k.d.style.display = shown ? '' : 'none';
    const anchor = new THREE.Vector3(k.x, 2.15, -.1);
    if (shown) { let pt = project(anchor); pt.y = Math.max(pt.y, 380); const s = back(ramp(t, k.a, k.a + .35));
      if (t > k.claim) { const f = io(ramp(t, k.claim, k.claim + .4)), hp = project(headTop(k.by())); pt = { x: lerp(pt.x, hp.x, f), y: lerp(pt.y, hp.y, f) }; k.d.style.opacity = 1 - f; k.d.style.transform = 'translate(' + pt.x + 'px,' + pt.y + 'px) translate(-50%,-50%) scale(' + (1 - .5 * f) + ')'; }
      else { k.d.style.opacity = 1; k.d.style.transform = 'translate(' + pt.x + 'px,' + pt.y + 'px) translate(-50%,-50%) scale(' + s + ') rotate(' + (2 * Math.sin(t * 3 + k.x)) + 'deg)'; } }
    const po = win(t, k.claim + .35, k.claim + 1.3, .2); k.pop.style.display = po > 0 ? '' : 'none';
    if (po > 0) { const hp = project(headTop(k.by())); k.pop.style.opacity = po; k.pop.style.transform = 'translate(' + hp.x + 'px,' + Math.max(420, hp.y - 30 - 60 * outE(ramp(t, k.claim + .35, k.claim + 1.3))) + 'px) translate(-50%,-100%) scale(' + back(ramp(t, k.claim + .35, k.claim + .65)) + ')'; }
  }
  { const st = t < 3.95 ? '' : t < 4.6 ? 'PROCESSING…' : t < 7.3 ? 'DECLINED' : t < 7.75 ? 'PROCESSING…' : 'CARD ERROR'; const o = isNew || !st ? 0 : win(t, 3.95, 8.55, .15);
    posAlert.style.display = o > 0 ? '' : 'none'; if (o > 0) { posAlert.textContent = st; posAlert.style.background = st.startsWith('PROC') ? '#22305A' : '#D0142C'; const pt = project(new THREE.Vector3(1.55, 1.25, -2.15));
    posAlert.style.opacity = o; posAlert.style.transform = 'translate(' + pt.x + 'px,' + (pt.y - 40) + 'px) translate(-50%,-100%) scale(' + (st === 'DECLINED' || st === 'CARD ERROR' ? 1 + .05 * Math.sin(t * 20) : 1) + ')'; } }
  for (const c of checks) { const o = win(t, c.t, c.t + .9, .15); c.d.style.display = o > 0 ? '' : 'none'; if (o > 0) { const pt = project(c.at()); c.d.style.opacity = o; c.d.style.transform = 'translate(' + pt.x + 'px,' + (pt.y - 70) + 'px) scale(' + back(ramp(t, c.t, c.t + .3)) + ')'; } }
  for (const a of again) { const o = win(t, a.t, NEW + 10.75, .2); a.d.style.display = o > 0 ? '' : 'none'; if (o > 0) { const pt = project(headTop(crowd[a.i])); a.d.style.opacity = o; a.d.style.transform = 'translate(' + (pt.x - 30) + 'px,' + (pt.y - 16) + 'px) translateY(-100%) scale(' + back(ramp(t, a.t, a.t + .35)) + ')'; } }
  for (const k of kicks) { const o = win(t, k.a, k.b, .35); k.d.style.display = o > 0 ? '' : 'none'; k.d.style.opacity = o; }
  for (const c of caps) {
    const vis = t >= c.a && t <= c.b + .25; c.d.style.display = vis ? '' : 'none'; if (!vis) continue;
    const leave = io((t - c.b) / .22); c.d.style.opacity = 1 - leave; c.d.style.transform = 'translateY(' + -14 * leave + 'px)';
    c.d.querySelectorAll('.w').forEach((w, k) => { const p = 1 - Math.pow(1 - clamp((t - c.a - .28 - k * .07) / .6), 5); w.style.opacity = p; w.style.transform = 'translateY(' + 40 * (1 - p) + 'px)'; });
    const sub = c.d.querySelector('.sub'); if (sub) { const d0 = c.a + .45 + .07 * c.d.querySelectorAll('.w').length; const p = outE(ramp(t, d0, d0 + .4)); sub.style.opacity = p; sub.style.transform = 'translateY(' + 12 * (1 - p) + 'px)'; }
  }
  // Phone insets.
  { const o = win(t, NEW + 1.1, NEW + 2.6, .25); insetScan.style.display = o > 0 ? '' : 'none';
    if (o > 0) { const pp = project(handPos(guest.rHand, .1)); insetScan.style.opacity = o;
      insetScan.style.transform = 'translate(' + clamp(pp.x + 120, 40, W - 320) + 'px,' + clamp(pp.y - 520, 215, H - 580) + 'px) scale(' + back(ramp(t, NEW + 1.1, NEW + 1.45)) + ')';
      const sc = ramp(t, NEW + 1.45, NEW + 2.25); insetScan.querySelector('.line').style.top = (8 + 150 * (.5 - .5 * Math.cos(sc * Math.PI * 3))) + 'px'; insetScan.querySelector('.line').style.opacity = t < NEW + 2.25 ? 1 : 0;
      const ok = back(ramp(t, NEW + 2.25, NEW + 2.5)); insetScan.querySelector('.ok').style.transform = 'scale(' + ok + ')'; insetScan.querySelector('.lbl2').style.opacity = ok;
      insetScan.querySelectorAll('.br').forEach(b => b.style.borderColor = t > NEW + 2.25 ? '#86E39B' : '#5CE1E6'); } }
  { const o = win(t, NEW + 7.0, NEW + 8.4, .25); insetPick.style.display = o > 0 ? '' : 'none';
    if (o > 0) { const pp = project(handPos(guest.rHand, .1)); insetPick.style.opacity = o;
      insetPick.style.transform = 'translate(' + clamp(pp.x + 60, 40, W - 320) + 'px,' + clamp(pp.y - 300, 215, H - 580) + 'px) scale(' + back(ramp(t, NEW + 7.0, NEW + 7.35)) + ')';
      const sc = insetPick.querySelector('.scan'), so = win(t, NEW + 7.4, NEW + 7.95, .12); sc.style.opacity = so;
      sc.querySelector('.line').style.top = (92 - 86 * Math.cos(ramp(t, NEW + 7.4, NEW + 7.95) * Math.PI * 2)) + 'px';
      const tg = insetPick.querySelector('.tag2'), tp = back(ramp(t, NEW + 7.95, NEW + 8.2)); tg.style.opacity = clamp(tp); tg.style.transform = 'scale(' + tp + ')'; } }
  // Transition card, end card, fades.
  const mid = win(t, 9.55, NEW - .1, .35); $('mid').style.opacity = mid; $('mid').style.background = 'rgba(4,6,14,' + (.92 * mid) + ')';
  const mw = $('mid').firstElementChild; mw.style.transform = 'translateY(' + 20 * (1 - outE(ramp(t, 9.6, 10.1))) + 'px)';
  const e = outE(ramp(t, END - .2, END + .4)); $('end').style.opacity = e; $('end').style.display = e > 0 ? '' : 'none';
  for (const a of signAnims) a.currentTime = clamp(t - END, 0, 3.9) * 1000;
  const tg = outE(ramp(t, END + 1.6, END + 2.3)); $('tag').style.opacity = tg; $('tag').style.transform = 'translateY(' + 20 * (1 - tg) + 'px)';
  const ur = outE(ramp(t, END + 2.4, END + 3.0)); $('url').style.opacity = ur; $('url').style.transform = 'scale(' + (.92 + .08 * ur) + ')';
  $('black').style.opacity = Math.max(1 - outE(ramp(t, 0, .5)), io(ramp(t, TOTAL - .6, TOTAL)), DIP);
  // The rush overlays.
  const rush = [...bubbles.map(b => b.d), orderBubble, ...tickets.flatMap(k => [k.d, k.pop]), ...checks.map(c => c.d), ...again.map(a => a.d), insetScan, insetPick, ...caps.map(c => c.d)];
  if (BEER !== null) rush.forEach(d => d.style.display = 'none');
  beerTags.forEach((g, i) => {
    if (BEER === null) { g.d.style.display = 'none'; return; } g.d.style.display = '';
    const b = BEER, st = b < scannedAt(i) ? 0 : b < servedAt(i) ? 1 : 2;
    g.d.textContent = st === 0 ? g.name + ' ' + g.n : st === 1 ? 'Scanned ✓' : 'Served ✓';
    g.d.style.background = st === 0 ? g.c : st === 1 ? '#F4F6FF' : '#5CE1E6'; g.d.style.color = '#0B1026';
    const pt = project(headTop(crowd[5 + i])); g.d.style.opacity = outE(ramp(b, .2 + i * .08, .5 + i * .08));
    g.d.style.transform = 'translate(' + pt.x + 'px,' + Math.max(pt.y - 14, 300) + 'px) translate(-50%,-100%) scale(' + (st ? back(ramp(b, st === 1 ? scannedAt(i) : servedAt(i), (st === 1 ? scannedAt(i) : servedAt(i)) + .3)) : 1) + ')';
  });
  beerChecks.forEach((d, i) => { const o = BEER === null ? 0 : win(BEER, scannedAt(i), scannedAt(i) + .6, .1); d.style.display = o > 0 ? '' : 'none';
    if (o > 0) { const pt = project(handPos(crowd[5 + i].rHand, .1)); d.style.opacity = o; d.style.transform = 'translate(' + pt.x + 'px,' + (pt.y - 50) + 'px) scale(' + back(ramp(BEER, scannedAt(i), scannedAt(i) + .25)) + ')'; } });
  for (const c of beerCaps) {
    const vis = BEER !== null && BEER >= c.a && BEER <= c.b + .25; c.d.style.display = vis ? '' : 'none'; if (!vis) continue;
    const leave = io((BEER - c.b) / .22); c.d.style.opacity = 1 - leave;
    c.d.querySelectorAll('.w').forEach((w, k) => { const p = 1 - Math.pow(1 - clamp((BEER - c.a - .28 - k * .07) / .6), 5); w.style.opacity = p; w.style.transform = 'translateY(' + 40 * (1 - p) + 'px)'; });
    const sub = c.d.querySelector('.sub'); if (sub) { const p = outE(ramp(BEER, c.a + .7, c.a + 1.2)); sub.style.opacity = p; }
  }
  return true;
}

// Real time to story time: the new way plays a little slower, holds on each beat, and cuts away to the rush.
const RATE = .8, EVENTS = [[3.2, 'hold', 1.6], [4.25, 'hold', .8], [6.4, 'hold', 1.6], [8.2, 'hold', 3.2], [9.2, 'beer', BEER_LEN], [10.45, 'hold', 1.3]];
const segs = []; let BEER_R0 = 0;
{ let r = NEW, s = NEW; segs.push({ r0: 0, r1: NEW, s0: 0, s1: NEW });
  for (const [u, kind, d] of EVENTS) { const se = NEW + u; segs.push({ r0: r, r1: r + (se - s) / RATE, s0: s, s1: se }); r += (se - s) / RATE; s = se;
    if (kind === 'hold') { segs.push({ r0: r, r1: r + d, s0: s, s1: s + .05 * d }); r += d; s += .05 * d; } else { BEER_R0 = r; segs.push({ r0: r, r1: r + d, s0: s, s1: s, beer: true }); r += d; } }
  segs.push({ r0: r, r1: r + (END - s) / RATE, s0: s, s1: END }); r += (END - s) / RATE; s = END;
  segs.push({ r0: r, r1: r + 3.3, s0: s, s1: s + 3.3 }); r += 3.3; s += 3.3;
  segs.push({ r0: r, r1: r + 1.6, s0: s, s1: s + .08 }); r += 1.6; s += .08;
  segs.push({ r0: r, r1: r + (TOTAL - s), s0: s, s1: TOTAL }); r += TOTAL - s; }
const REAL_TOTAL = segs[segs.length - 1].r1;
window.render = tr => {
  let g = segs[segs.length - 1]; for (const x of segs) if (tr < x.r1) { g = x; break; }
  const t = lerp(g.s0, g.s1, clamp((tr - g.r0) / (g.r1 - g.r0)));
  TR = tr; BEER = g.beer ? tr - g.r0 : null; AFTER_BEER = tr >= BEER_R0 + BEER_LEN;
  const edge = e => tr < e ? ramp(tr, e - .25, e) : 1 - ramp(tr, e, e + .3);
  DIP = Math.max(0, edge(BEER_R0), edge(BEER_R0 + BEER_LEN));
  return renderStory(t);
};
window.TOTAL = REAL_TOTAL;
</script></body></html>`;
await writeFile(join(dir, 'scenes.html'), page);

// Serve the page, the fonts and three.js over http (module imports do not load from file://).
const types = { '.html': 'text/html', '.js': 'text/javascript', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  const file = path === '/' ? join(dir, 'scenes.html') : path.startsWith('/three/') ? join(dir, 'node_modules', normalize(path).replace(/^\/+/, '')) : join(dir, normalize(path).replace(/^\/+/, ''));
  let body; try { body = await readFile(file); } catch { res.writeHead(404); res.end(); return; } res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }); res.end(body);
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const pages = await Promise.all([...Array(workers).keys()].map(async () => {
  const p = await browser.newPage({ viewport: { width: W, height: H } });
  p.on('pageerror', e => console.error('page error', e.message));
  await p.goto(base); await p.waitForFunction(() => window.ready); console.log('sign animations', await p.evaluate(() => window.ready()));
  return p;
}));
const total = await pages[0].evaluate(() => window.TOTAL);
const frames = Math.round(total * FPS);
const todo = process.env.FRAMES ? process.env.FRAMES.split(',').map(Number) : [...Array(frames).keys()];
const started = Date.now();
await Promise.all(pages.map(async (p, w) => {
  for (let j = w; j < todo.length; j += workers) {
    const f = todo[j];
    await p.evaluate(t => window.render(t), f / FPS);
    await p.screenshot({ path: join(out, String(f).padStart(5, '0') + '.jpg'), type: 'jpeg', quality: 94 });
    if (w === 0 && j % 120 === 0) console.log('frame', f, 'of', frames, ((Date.now() - started) / 1000).toFixed(0) + 's');
  }
}));
console.log('rendered', todo.length, 'frames in', ((Date.now() - started) / 1000).toFixed(0), 's');
await browser.close(); server.close();
