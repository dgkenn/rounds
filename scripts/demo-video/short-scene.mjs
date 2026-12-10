// 3D plates for the short "Why Rounds" (short-compose.mjs lays text over them): a Friday-night bar, five deep,
// faceless figures lit by one warm key and cool/pink rim lights, in light haze. No text is drawn here.
// Shots: a1 (wide, slow push-in), a2 (tighter: one waving guest, the swamped bartender), a5 (a guest points a phone
// at the bar's QR stand; the stand carries the real venue QR, the one /api/venue-qr prints).
// Usage: node scripts/demo-video/short-scene.mjs <work dir with node_modules/three> [workers]   (SHOTS=a1,a2 FRAMES=0,30 to preview)
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import QRCode from 'qrcode';

const dir = process.argv[2], workers = Number(process.argv[3] || 2);
const W = 1920, H = 1080, FPS = 30;
const SHOTS = { a1: 5.0, a2: 4.6, a5: 2.2 };
const want = (process.env.SHOTS || Object.keys(SHOTS).join(',')).split(',');
const qrSvg = await QRCode.toString('https://roundsdrinks.onrender.com/?venue=small-victories', { type: 'svg', margin: 2, errorCorrectionLevel: 'Q' });

const page = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#0B1226;overflow:hidden}canvas{display:block}</style>
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script></head><body>
<script type="module">
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
const W = ${W}, H = ${H};
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, p) => a + (b - a) * p;
const ramp = (t, a, b) => clamp((t - a) / (b - a));
const io = p => { p = clamp(p); return p < .5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2; };
const sine = p => .5 - .5 * Math.cos(Math.PI * clamp(p));
let seed = 11; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; };

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H); renderer.setPixelRatio(1);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene(); const FOG = new THREE.Color('#121B3A');
scene.background = new THREE.Color('#0B1226'); scene.fog = new THREE.FogExp2(FOG, .075);
const camera = new THREE.PerspectiveCamera(30, W / H, .1, 60);
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(W / 2, H / 2), .28, .5, .95));
composer.addPass(new OutputPass());
const std = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: .6, metalness: .05, ...o });
const box = (w, h, d, m) => { const x = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); x.castShadow = x.receiveShadow = true; return x; };
const glowMat = c => { const m = new THREE.MeshBasicMaterial({ color: c }); m.toneMapped = false; return m; };

// ---- room and bar ----
const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), std('#141C3C', { roughness: .55, metalness: .15 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 12), std('#0E1532', { roughness: .95 })); wall.position.set(0, 6, -3.0); wall.receiveShadow = true; scene.add(wall);
const counter = box(7.2, 1.04, .62, std('#1A2350', { roughness: .5 })); counter.position.set(0, .52, 0); scene.add(counter);
const topSlab = box(7.4, .06, .8, std('#2A3566', { roughness: .25, metalness: .3 })); topSlab.position.set(0, 1.07, 0); scene.add(topSlab);
const edge = new THREE.Mesh(new THREE.BoxGeometry(7.4, .02, .02), glowMat('#FFB547')); edge.position.set(0, 1.03, .41); scene.add(edge);
const backBar = box(6.6, .95, .5, std('#141C40')); backBar.position.set(0, .475, -2.5); scene.add(backBar);
for (const y of [1.6, 2.15]) { const s = box(6.2, .05, .28, std('#1A2348')); s.position.set(0, y, -2.78); scene.add(s); }
// Shelf strips: dim on purpose so the shelves never fight the figures or the type.
for (const y of [1.575, 2.125]) { const s = new THREE.Mesh(new THREE.BoxGeometry(6.2, .012, .012), glowMat(new THREE.Color('#FF9A3D').multiplyScalar(.45))); s.position.set(0, y, -2.64); scene.add(s); }
const bottleCols = ['#C99A3A', '#5E9E6E', '#3E9CA2', '#A8547A', '#8C7458', '#6E64B0'];
for (const y of [.95, 1.625, 2.175]) for (let x = -2.95; x < 2.95; x += .22 + rnd() * .14) {
  const c = bottleCols[Math.floor(rnd() * bottleCols.length)], h = .22 + rnd() * .12;
  const m = std(new THREE.Color(c).multiplyScalar(.5), { roughness: .5, metalness: .1, emissive: c, emissiveIntensity: .03 });
  const b = new THREE.Mesh(new THREE.CylinderGeometry(.045, .05, h, 12), m); b.position.set(x, y + h / 2, -2.76 + (y < 1 ? .25 : 0)); scene.add(b);
  const n = new THREE.Mesh(new THREE.CylinderGeometry(.015, .02, .09, 8), m); n.position.set(x, y + h + .045, b.position.z); scene.add(n);
}
// Pendant lamps over the bar: small warm glows that read as "a bar at night".
for (const x of [-2.4, -.8, .8, 2.4]) {
  const cord = new THREE.Mesh(new THREE.CylinderGeometry(.006, .006, 1.4, 6), std('#0A0F22')); cord.position.set(x, 3.3, .05); scene.add(cord);
  const shade = new THREE.Mesh(new THREE.ConeGeometry(.16, .18, 24, 1, true), std('#2A2F45', { side: THREE.DoubleSide, roughness: .4, metalness: .4 })); shade.position.set(x, 2.55, .05); scene.add(shade);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(.05, 16, 10), glowMat('#FFD9A0')); bulb.position.set(x, 2.47, .05); scene.add(bulb);
}
// The QR stand on the bar, with the real venue QR.
const qrImg = new Image(); qrImg.src = 'data:image/svg+xml;base64,' + btoa(${JSON.stringify(qrSvg)});
await qrImg.decode();
const qc = document.createElement('canvas'); qc.width = 512; qc.height = 640; { const g = qc.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 512, 640); g.drawImage(qrImg, 36, 36, 440, 440);
  g.fillStyle = '#0B1226'; g.font = '600 54px sans-serif'; g.textAlign = 'center'; g.fillText('Scan to order', 256, 570); }
const qrTex = new THREE.CanvasTexture(qc); qrTex.colorSpace = THREE.SRGBColorSpace; qrTex.anisotropy = 8;
const stand = new THREE.Group(); stand.position.set(-.55, 1.1, .2); stand.rotation.set(-.22, .12, 0); scene.add(stand);
const sb = box(.19, .02, .1, std('#22305A')); stand.add(sb);
const sface = new THREE.Mesh(new THREE.PlaneGeometry(.16, .2), new THREE.MeshStandardMaterial({ map: qrTex, roughness: .5, emissive: '#ffffff', emissiveMap: qrTex, emissiveIntensity: .35 }));
sface.position.set(0, .115, 0); stand.add(sface);
const sback = box(.172, .212, .01, std('#22305A')); sback.position.set(0, .115, -.007); stand.add(sback);

// ---- lights: one warm key, cool and pink rims from behind the bar, low fill ----
scene.add(new THREE.HemisphereLight('#5A6AA8', '#0B1026', .5));
const key = new THREE.SpotLight('#FFC88A', 120, 22, .62, .7, 1.5); key.position.set(2.6, 6.5, 5.5); key.target.position.set(-.2, .9, .6);
key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -.0003; key.shadow.radius = 6; scene.add(key, key.target);
const rimC = new THREE.SpotLight('#55E6F2', 70, 16, .7, .8, 1.4); rimC.position.set(-3.2, 3.6, -2.2); rimC.target.position.set(.4, 1.2, 2.0); scene.add(rimC, rimC.target);
const rimP = new THREE.SpotLight('#FF5FA8', 55, 16, .7, .8, 1.4); rimP.position.set(3.4, 3.6, -2.2); rimP.target.position.set(-.4, 1.2, 2.0); scene.add(rimP, rimP.target);
const barGlow = new THREE.PointLight('#FFB060', 5, 5, 1.6); barGlow.position.set(0, 2.3, .05); scene.add(barGlow);
const tenderKey = new THREE.SpotLight('#FFD2A0', 40, 8, .6, .7, 1.5); tenderKey.position.set(0, 3.2, 1.2); tenderKey.target.position.set(0, 1.2, -.8); scene.add(tenderKey, tenderKey.target);

// ---- faceless figures ----
function capsule(r, len, mat) { const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 6, 16), mat); m.castShadow = true; m.receiveShadow = true; return m; }
function figure(color, h = 1) {
  const mat = std(color, { roughness: .45, metalness: .04 });
  const J = () => new THREE.Group();
  const root = J(), pelvis = J(), spine = J(), neck = J();
  root.scale.setScalar(h); scene.add(root); root.add(pelvis); pelvis.add(spine);
  const hip = new THREE.Mesh(new THREE.SphereGeometry(.1, 20, 14), mat); hip.castShadow = true; pelvis.add(hip);
  const torso = capsule(.1, .4, mat); torso.position.y = .29; torso.scale.set(1.15, 1, .8); spine.add(torso);
  neck.position.y = .6; spine.add(neck);
  const head = new THREE.Mesh(new THREE.SphereGeometry(.12, 28, 20), mat); head.position.y = .15; head.scale.set(.92, 1.06, .98); head.castShadow = true; neck.add(head);
  const limb = (parent, x, y, r1, l1, r2, l2) => { const a = J(), b = J(), end = J(); a.position.set(x, y, 0); parent.add(a);
    const u = capsule(r1, l1, mat); u.position.y = -l1 / 2 - .02; a.add(u); b.position.y = -l1 - .04; a.add(b);
    const f = capsule(r2, l2, mat); f.position.y = -l2 / 2 - .02; b.add(f); end.position.y = -l2 - .06; b.add(end); return [a, b, end]; };
  const [lSh, lEl, lHand] = limb(spine, .19, .54, .048, .24, .042, .22);
  const [rSh, rEl, rHand] = limb(spine, -.19, .54, .048, .24, .042, .22);
  const [lHip, lKnee, lFoot] = limb(pelvis, .095, 0, .06, .36, .052, .36);
  const [rHip, rKnee, rFoot] = limb(pelvis, -.095, 0, .06, .36, .052, .36);
  for (const f of [lFoot, rFoot]) { const s = new THREE.Mesh(new THREE.SphereGeometry(.06, 12, 8), mat); s.scale.set(1, .6, 1.8); s.position.z = .05; s.castShadow = true; f.add(s); }
  for (const hd of [lHand, rHand]) { const s = new THREE.Mesh(new THREE.SphereGeometry(.05, 12, 8), mat); s.castShadow = true; hd.add(s); }
  return { root, pelvis, spine, neck, lSh, lEl, lHand, rSh, rEl, rHand, lHip, lKnee, rHip, rKnee };
}
const P0 = () => ({ x: 0, z: 0, ry: 0, bob: 0, lean: 0, side: 0, twist: 0, hx: 0, hy: 0, la: .08, lsz: .12, le: .2, ra: .08, rsz: .12, re: .2, lh: 0, lk: 0, rh: 0, rk: 0 });
function apply(f, p) {
  f.root.position.set(p.x, 0, p.z); f.root.rotation.y = p.ry; f.pelvis.position.y = .95 + p.bob;
  f.spine.rotation.set(p.lean, p.twist, p.side); f.neck.rotation.set(p.hx, p.hy, 0);
  f.lSh.rotation.set(-p.la, 0, p.lsz); f.lEl.rotation.set(-p.le, 0, 0); f.rSh.rotation.set(-p.ra, 0, -p.rsz); f.rEl.rotation.set(-p.re, 0, 0);
  f.lHip.rotation.set(-p.lh, 0, .03); f.lKnee.rotation.set(p.lk, 0, 0); f.rHip.rotation.set(-p.rh, 0, -.03); f.rKnee.rotation.set(p.rk, 0, 0);
}
const breathe = (p, t, k) => { p.lean += .02 * Math.sin(t * 1.7 + k); p.hy += .1 * Math.sin(t * .7 + k * 2); p.side += .015 * Math.sin(t * .9 + k); return p; };
const wave = (p, t, k, arm = 'r', big = 1) => { const w = Math.sin(t * 9 + k);
  if (arm === 'r') { p.ra = 2.7; p.rsz = .3 + .1 * w * big; p.re = .4 + .35 * w * big; } else { p.la = 2.7; p.lsz = .3 + .1 * w * big; p.le = .4 + .35 * w * big; }
  p.bob += .02 * Math.abs(Math.sin(t * 4.5 + k)) * big; p.lean -= .05; return p; };
const crossed = p => { p.la = .8; p.lsz = -.45; p.le = 1.9; p.ra = .8; p.rsz = -.45; p.re = 1.9; return p; };
const phoneUp = (p, a = 1) => { p.ra = lerp(p.ra, 1.25, a); p.re = lerp(p.re, 1.0, a); p.hx = .3 * a; return p; };

const CROWD = ['#8E95B0', '#8A80B8', '#9AA0A8', '#B0A69A', '#7F8FB5', '#B08AA0', '#A0A8C0', '#8C9A96', '#9C94B8', '#B09A90', '#8792AC', '#A296B0', '#909CB0'];
// Five deep: x, z, behaviour. The hero guest (cyan) is in the second row, left of centre.
const SPOTS = [[-2.1, .78, 'wave'], [-1.05, .8, 'lean'], [1.15, .8, 'wave'], [2.2, .82, 'cross'],
  [-1.6, 1.42, 'cross'], [.5, 1.45, 'wave'], [1.7, 1.42, 'phone'],
  [-2.4, 2.05, 'phone'], [-.6, 2.1, 'wave'], [1.05, 2.05, 'cross'],
  [-1.5, 2.7, 'lean'], [.25, 2.75, 'phone'], [2.0, 2.7, 'wave']];
const crowd = SPOTS.map((s, i) => figure(CROWD[i], .95 + ((i * 37) % 9) / 100));
const hero = figure('#5EE6F0', 1.0); const HERO = [-.15, .8];
const tender = figure('#F2B23A', 1.02);
const scanner = figure('#5EE6F0', 1.0);   // a5's guest, pointing a phone at the stand
const phoneMat = glowMat('#ffffff');
const vc = document.createElement('canvas'); vc.width = 256; vc.height = 512;
const vtex = new THREE.CanvasTexture(vc); vtex.colorSpace = THREE.SRGBColorSpace;
const sphone = new THREE.Group(); { const b = box(.075, .15, .01, std('#0A0D18', { roughness: .3, metalness: .5 })); sphone.add(b);
  const m = new THREE.MeshBasicMaterial({ map: vtex }); m.toneMapped = false; const s = new THREE.Mesh(new THREE.PlaneGeometry(.068, .14), m); s.position.z = .0056; sphone.add(s); scene.add(sphone); }
function drawViewfinder(lock) {
  const g = vc.getContext('2d'); g.fillStyle = '#1a1f2e'; g.fillRect(0, 0, 256, 512);
  g.fillStyle = '#2a3150'; g.fillRect(0, 300, 256, 212);
  g.fillStyle = '#fff'; g.fillRect(58, 150, 140, 175); g.drawImage(qrImg, 66, 158, 124, 124);
  const col = lock ? '#3DDC97' : '#F2D04A'; g.strokeStyle = col; g.lineWidth = 7;
  for (const [x, y, dx, dy] of [[48, 140, 1, 1], [208, 140, -1, 1], [48, 296, 1, -1], [208, 296, -1, -1]]) { g.beginPath(); g.moveTo(x, y + dy * 30); g.lineTo(x, y); g.lineTo(x + dx * 30, y); g.stroke(); }
  vtex.needsUpdate = true;
}

function pose(t) {
  SPOTS.forEach(([x, z, kind], i) => { const p = P0(); p.x = x + .04 * Math.sin(t * .5 + i); p.z = z; p.ry = Math.PI + .12 * Math.sin(i * 1.7); breathe(p, t, i);
    if (kind === 'wave') wave(p, t, i * 1.3, i % 2 ? 'r' : 'l', .8);
    else if (kind === 'cross') { crossed(p); p.hy = .3 * Math.sin(t * 1.3 + i); }
    else if (kind === 'phone') { phoneUp(p, .9); }
    else { p.lean += .14; p.hy = .35 * Math.sin(t * 1.1 + i); }
    apply(crowd[i], p); });
  { const p = P0(); p.x = HERO[0]; p.z = HERO[1]; p.ry = Math.PI - .08; breathe(p, t, 9); wave(p, t, 0, 'r', 1.3); p.la = 2.3; p.le = .9; p.lsz = .5 + .1 * Math.sin(t * 9); p.bob += .03 * Math.abs(Math.sin(t * 6)); apply(hero, p); }
  { // the bartender: hurrying along the bar, reaching, looking from shout to shout
    const p = P0(); const cyc = t * .9; p.x = -.75 + .75 * Math.sin(cyc) + .15 * Math.sin(cyc * 2.7); p.z = -.75;
    const v = Math.cos(cyc); p.ry = .35 * Math.sin(t * 2.4);
    const s = Math.sin(t * 11); p.lh += .4 * s * Math.abs(v); p.rh -= .4 * s * Math.abs(v); p.lk += .3 * Math.max(0, -Math.cos(t * 11)) * Math.abs(v); p.rk += .3 * Math.max(0, Math.cos(t * 11)) * Math.abs(v);
    p.ra = 1.2 + .5 * Math.sin(t * 3.1); p.re = .5 + .4 * Math.sin(t * 4.3); p.la = .9 + .6 * Math.sin(t * 2.3 + 1); p.le = 1.1 + .3 * Math.sin(t * 3.7);
    p.lean = .12; p.hy = .6 * Math.sin(t * 3.3); p.hx = .1 * Math.sin(t * 5); apply(tender, p); }
}

const shots = {
  a1: t => { const p = sine(t / 5.0); camera.position.set(lerp(1.6, .9, p), lerp(2.95, 2.55, p), lerp(9.6, 7.6, p)); camera.lookAt(lerp(.1, -.05, p), 1.25, lerp(.6, .5, p)); camera.fov = 30; },
  a2: t => { const p = sine(t / 4.6); camera.position.set(lerp(1.05, .9, p), lerp(1.78, 1.74, p), lerp(3.4, 3.0, p)); camera.lookAt(lerp(-.25, -.2, p), 1.5, lerp(-.1, -.2, p)); camera.fov = 36; },
  a5: t => { const p = sine(t / 2.2); camera.position.set(lerp(-.25, -.32, p), lerp(1.72, 1.68, p), lerp(1.75, 1.55, p)); camera.lookAt(lerp(-.62, -.6, p), 1.3, .35); camera.fov = 34; },
};
window.render = (name, t) => {
  const isA5 = name === 'a5';
  scanner.root.visible = sphone.visible = isA5; hero.root.visible = !isA5;
  crowd.forEach((f, i) => f.root.visible = isA5 ? false : name === 'a2' ? ![2, 5, 6, 9, 11].includes(i) : true);
  pose(isA5 ? 2 + t : name === 'a2' ? 5 + t : t);
  if (isA5) {
    const p = P0(); p.x = -.95; p.z = .85; p.ry = Math.PI - .45; breathe(p, t, 3);
    const up = 1; p.ra = lerp(.4, 1.45, up); p.re = lerp(.6, .25, up); p.rsz = lerp(.1, .15, up); p.hx = .35; p.lean = .1; apply(scanner, p);
    scanner.root.updateMatrixWorld(true);
    const hp = new THREE.Vector3(); scanner.rHand.getWorldPosition(hp);
    sphone.position.copy(hp).add(new THREE.Vector3(0, .07, -.02)); sphone.lookAt(new THREE.Vector3(-.55, 1.26, .2)); sphone.rotateY(Math.PI);
    drawViewfinder(t > 1.15);
  }
  shots[name](t); camera.updateProjectionMatrix(); composer.render(); return true;
};
window.ready = true;
</script></body></html>`;

const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  if (path === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(page); }
  try { const file = normalize(join(dir, 'node_modules', path)); if (!file.startsWith(join(dir, 'node_modules'))) throw 0;
    const body = await readFile(file); res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const pages = await Promise.all([...Array(workers).keys()].map(async () => {
  const p = await browser.newPage({ viewport: { width: W, height: H } });
  p.on('pageerror', e => console.error('page error', e.message));
  await p.goto(base); await p.waitForFunction(() => window.ready); return p;
}));
const started = Date.now();
for (const name of want) {
  const out = join(dir, 'plates', name);
  if (!process.env.FRAMES) await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const todo = process.env.FRAMES ? process.env.FRAMES.split(',').map(Number) : [...Array(Math.round(SHOTS[name] * FPS)).keys()];
  await Promise.all(pages.map(async (p, w) => {
    for (let j = w; j < todo.length; j += workers) {
      const f = todo[j];
      await p.evaluate(([n, t]) => window.render(n, t), [name, f / FPS]);
      await p.screenshot({ path: join(out, String(f).padStart(4, '0') + '.jpg'), type: 'jpeg', quality: 93 });
    }
  }));
  console.log(name, todo.length, 'frames', ((Date.now() - started) / 1000).toFixed(0) + 's');
}
await browser.close(); server.close();
