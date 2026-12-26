// main.js — game loop, player, weapon, HUD wiring.
import * as THREE from 'three';
import { loadAssets, buildWorld, SPAWNS } from './world.js';
import { Bots } from './bots.js';
import { Sfx } from './sfx.js';
import { Net } from './net.js';
import { Lan } from './rtc.js';
import { clone as skelClone } from 'three/addons/utils/SkeletonUtils.js';

const $ = id => document.getElementById(id);
const W = () => WEAPONS[state.weapon];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const CFG = {
  eye: 1.68, eyeCrouch: 1.15, radius: 0.34,
  walk: 5.4, sprint: 8.2, crouchSpeed: 2.6,
  jump: 6.6, gravity: 22,
  magSize: 30, reserve: 150, rpm: 750, damage: 26, headMul: 2.4,
  reloadTime: 2.05, matchTime: 300, scoreToWin: 30,
};

const WEAPONS = [
  { id:'mpx',    name:'MPX',    glb:'mpx',       len:0.47, pos:[0.175,-0.215,-0.54], dmg:26,  rpm:750, mag:30, reserve:150, reload:2.05, kick:1.00, spread:0.0042, recoil:0.9 },
  { id:'p320',   name:'P320',   glb:'p320',      len:0.30, pos:[0.170,-0.215,-0.46], dmg:34,  rpm:430, mag:17, reserve:102, reload:1.55, kick:1.15, spread:0.0060, recoil:1.1, vs:0.62 },
  { id:'prec',   name:'M4',     glb:'precision', len:0.62, pos:[0.168,-0.190,-0.52], dmg:40,  rpm:520, mag:20, reserve:120, reload:2.35, kick:1.25, spread:0.0035, recoil:1.2, vs:1.55 },
];
const STANCE = {
  stand:  { eye: 1.68, speed: 5.4, sprint: 8.2 },
  crouch: { eye: 1.15, speed: 2.6, sprint: 2.6 },
  prone:  { eye: 0.55, speed: 1.15, sprint: 1.15 },
};

const state = {
  phase: 'load', hp: 100, alive: true,
  score: { you: 0, them: 0 }, timeLeft: CFG.matchTime,
  ammo: WEAPONS[0].mag, reserve: WEAPONS[0].reserve, reloading: false,
  weapon: 0, stance: 'stand', raise: 0,
  kills: 0, deaths: 0, streak: 0, bestStreak: 0,
  online: null, paused: false,
};

let renderer, scene, camera, world, assets, bots, sfx;
let player, weaponRig, weaponScene, weaponCam, muzzle, tracerPool = [], clock;
const keys = Object.create(null);
const colliders = [];
const ray = new THREE.Raycaster();
const downRay = new THREE.Raycaster();
downRay.far = 6;
let aimHeld = false;
let mouseDown = false, lastShot = 0, recoil = 0, recoilKick = 0, spread = 0, bobT = 0, shake = 0;
let pointerLocked = false;
let net = null;
const remotes = new Map();   // peerId -> {group, mixer, pos, ry, hp, name}

const isTouch = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

// The game is landscape-only. If the viewport is portrait (phone held upright) we present
// landscape ourselves: the OS orientation lock is tried first, and when the browser refuses,
// #app is rotated so the player never sees an upright, half-drawn scene and is never told
// to rotate the device.
function viewport() {
  const rot = innerHeight > innerWidth * 1.02;
  return { rot, w: rot ? innerHeight : innerWidth, h: rot ? innerWidth : innerHeight };
}   // peerId -> {group, mixer, pos, ry, hp, name}

// ------------------------------------------------------------------ boot
async function boot() {
  const Q = new URLSearchParams(location.search);
  const mobile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  // weak-phone profile (Galaxy S8 class): the hard constraint on this build. ?hq=1 / ?low=1 override it.
  const LOW = Q.has('hq') ? false : (Q.has('low') ? true : mobile);
  renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: !LOW, powerPreference: 'high-performance' });
  // 0.7 render scale on a phone: ~half the pixels of 1.0, upscaled by the browser
  renderer.setPixelRatio(Q.has('capture') ? 1 : (LOW ? 0.8 : Math.min(devicePixelRatio || 1, 1.5)));
  const vp0 = viewport();
  document.documentElement.classList.toggle('rot', vp0.rot);
  renderer.setSize(vp0.w, vp0.h);
  renderer.shadowMap.enabled = !Q.has('capture') && !LOW;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(74, vp0.w / vp0.h, 0.04, 400);
  camera.rotation.order = 'YXZ';
  scene.add(camera);

  assets = await loadAssets(p => {
    const pc = Math.round(p * 100);
    $('loadBar').style.width = pc + '%';
    $('loadTxt').textContent = `بنحمّل الأصول… ${pc}%`;
  });
  console.log('boot: assets ok');
  world = buildWorld(scene, assets, renderer, { low: LOW });
  console.log('boot: world ok');
  colliders.push(...world.statics);

  sfx = new Sfx();
  buildWeapon();
  console.log('boot: weapon ok');
  bots = new Bots(scene, assets, colliders, { onKill: onBotKilled, onPlayerHit: onPlayerHit, sfx, count: LOW ? 3 : 5 });
  bots.mountGuns(() => gunModelForBot('mpx'));
  console.log('boot: bots ok');
  resetMatch();
  console.log('boot: match ok');
  wireUI();
  wireTouch();
  console.log('boot: ui ok');
  state.phase = 'menu';
  $('loader').style.opacity = '0';
  setTimeout(() => $('loader').classList.add('hidden'), 420);
  $('menuBg').style.backgroundImage = 'none';
  console.log('boot: rooms start');
  refreshRooms();
  console.log('boot: rooms called');
  clock = new THREE.Clock();
  addEventListener('resize', layout);
  addEventListener('orientationchange', () => setTimeout(layout, 120));
  try { if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', () => setTimeout(layout, 150)); } catch (e) {}
  // offline shell: on a hotspot with no internet the guest must still load the game
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    // updateViaCache:'none' — never let the phone's HTTP cache hide a new sw.js,
    // otherwise a published build never reaches him.
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(r => { const u = () => r.update().catch(() => {}); setTimeout(u, 1500);
        addEventListener('visibilitychange', () => { if (!document.hidden) u(); }); })
      .catch(() => {});
  }
  wireSettings();
  wireLan();
  layout();
  requestAnimationFrame(loop);

  // --- headless / screenshot hooks (no effect for normal play)
  window.__game = { state, get player(){return player}, camera, scene, bots, renderer, startMatch, setPos,
    fire: (ms = 260) => { mouseDown = true; setTimeout(() => { mouseDown = false; }, ms); },
    end: w => endMatch(w),
    hurt: d => onPlayerHit(d),
    reload: () => reload(),
    stance: s => setStance(s),
    weapon: i => switchWeapon(i),
    weapons: () => WEAPONS.map((w, i) => ({ id: w.id, name: w.name, equipped: i === state.weapon, mag: i === state.weapon ? state.ammo : (state.mags ? state.mags[i].mag : w.mag) })),
    flash: () => { muzzle.material.opacity = 1; weaponRig.userData.flashLight.intensity = 9; },
    holdFlash: true,
    tick: (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) simulate(dt); return state.frames; },
    draw: () => { renderer.autoClear = true; renderer.render(scene, camera); renderer.autoClear = false; renderer.clearDepth(); renderer.render(weaponScene, weaponCam); renderer.autoClear = true; },
    host: () => hostRoom(),
    lanHost: () => lanHost(),
    lanJoin: () => lanJoin(),
    lanGo: () => lanGo(),
    lanCode: () => ($('lanCode') ? $('lanCode').value : ''),
    lanSet: c => { const e = $('lanCode'); if (e) e.value = c; },
    lanStat: () => ($('lanStat') ? $('lanStat').textContent : ''),
    lanObj: () => lan,
    netObj: () => net,
    feed: t => feed(t),
    join: c => joinRoom(c),
    get net() { return net; },
    remotes: () => remotes.size,
    info: () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles, frames: state.frames }),
    quality: { low: LOW, pixelRatio: renderer.getPixelRatio(), bots: bots.list.length },
    rig: () => ({ holders: weaponRig.userData.holders }),
    rigBase: (k, v) => { const h = weaponRig.userData.holders[k]; if (!h) return;
      h.position.set(0.17, -0.21, v.z);
      weaponRig.userData.base.set(0.17, -0.21, v.z);
      weaponRig.userData.baseRot.copy(h.rotation);
      const sc = h.children[0]; if (sc && v.vs) { /* scale handled in build */ } },
    sceneInfo: () => { renderer.autoClear = true; renderer.render(scene, camera); return { calls: renderer.info.render.calls, tris: renderer.info.render.triangles }; },
    view: () => ({ w: renderer.domElement.clientWidth, h: renderer.domElement.clientHeight, rot: document.documentElement.classList.contains('rot'), iw: innerWidth, ih: innerHeight }),
    touch: { move: tMove, look: tLook },
    camPose: () => ({ x: camera.position.x, y: camera.position.y, z: camera.position.z,
      rx: camera.rotation.x, ry: camera.rotation.y, rz: camera.rotation.z, fov: camera.fov }),
    weaponPose: () => { const h = weaponRig.userData.holder;
      return { x: h.position.x, y: h.position.y, z: h.position.z, rx: h.rotation.x, ry: h.rotation.y, rz: h.rotation.z }; },
    dbg: () => ({ mouseDown, phase: state.phase, reloading: state.reloading, ammo: state.ammo, alive: state.alive, lastShot }) };
  const q = new URLSearchParams(location.search);
  if (q.has('auto')) {
    startMatch('solo', true);
    if (q.has('pos')) {
      const [x, y, z, yaw, pitch] = q.get('pos').split(',').map(Number);
      player.pos.set(x, y, z); player.yaw = yaw; player.pitch = pitch || 0;
    }
  }
}

// ---------------------------------------------------------------- on-screen button layout
const BTN_IDS = ['btnFire', 'btnAim', 'btnReload', 'btnCrouch', 'btnProne', 'btnWeapon'];
const BTN_LABEL = { btnFire: 'ضرب', btnAim: 'سكوب', btnReload: 'تعبئة', btnCrouch: 'توطي', btnProne: 'نوم', btnWeapon: 'سلاح' };
let btnCfg = null, btnDefaults = null, selBtn = 'btnFire';

const appBox = () => ({ w: $('app').clientWidth || innerWidth, h: $('app').clientHeight || innerHeight });

/** where the buttons sit out of the box, in % of the play area, read from the CSS once */
function readDefaults() {
  if (btnDefaults && Object.keys(btnDefaults).length === BTN_IDS.length) return btnDefaults;
  const { w, h } = appBox(), next = {};
  BTN_IDS.forEach(id => {
    const el = $(id); if (!el) return;
    const sz = el.offsetWidth;
    if (!sz) return;                       // hidden on desktop: read them the first time they show
    next[id] = { x: (el.offsetLeft + sz / 2) / w * 100, y: (el.offsetTop + sz / 2) / h * 100, s: sz };
  });
  if (Object.keys(next).length === BTN_IDS.length) btnDefaults = next;
  return next;
}

function loadBtnCfg() {
  if (btnCfg) return btnCfg;
  try { btnCfg = JSON.parse(localStorage.getItem('fpsBtnCfg') || 'null') || {}; } catch (e) { btnCfg = {}; }
  return btnCfg;
}

function applyBtnCfg() {
  if (!document.body.classList.contains('touch')) return;
  const cfg = loadBtnCfg(), def = readDefaults(), { w, h } = appBox();
  BTN_IDS.forEach(id => {
    const el = $(id); if (!el) return;
    const c = cfg[id] || def[id]; if (!c) return;
    el.style.right = 'auto'; el.style.bottom = 'auto';
    el.style.left = (c.x / 100 * w - c.s / 2) + 'px';
    el.style.top = (c.y / 100 * h - c.s / 2) + 'px';
    el.style.width = c.s + 'px'; el.style.height = c.s + 'px';
  });
}

function syncSettings() {
  const cfg = loadBtnCfg(), def = readDefaults();
  const c = cfg[selBtn] || def[selBtn] || { x: 50, y: 50, s: 60 };
  $('setSize').value = c.s; $('setSizeV').textContent = Math.round(c.s) + 'px';
  $('setX').value = c.x; $('setXV').textContent = Math.round(c.x) + '%';
  $('setY').value = c.y; $('setYV').textContent = Math.round(c.y) + '%';
  [...$('setList').children].forEach(b => b.classList.toggle('on', b.dataset.id === selBtn));
}

function saveSettings(k, v) {
  const cfg = loadBtnCfg(), def = readDefaults();
  const c = Object.assign({}, cfg[selBtn] || def[selBtn]);
  c[k] = v; cfg[selBtn] = c;
  try { localStorage.setItem('fpsBtnCfg', JSON.stringify(cfg)); } catch (e) {}
  applyBtnCfg(); syncSettings();
}

function openSettings() {
  const list = $('setList'); list.innerHTML = '';
  BTN_IDS.forEach(id => {
    const b = document.createElement('button');
    b.className = 'setChip'; b.dataset.id = id; b.textContent = BTN_LABEL[id];
    b.onclick = () => { selBtn = id; syncSettings(); };
    list.appendChild(b);
  });
  syncSettings();
  $('settings').classList.remove('hidden');
}
function closeSettings() { $('settings').classList.add('hidden'); }

function wireSettings() {
  applyBtnCfg();
  $('setSize').oninput = e => saveSettings('s', Number(e.target.value));
  $('setX').oninput = e => saveSettings('x', Number(e.target.value));
  $('setY').oninput = e => saveSettings('y', Number(e.target.value));
  $('setReset').onclick = () => {
    const cfg = loadBtnCfg(); delete cfg[selBtn];
    try { localStorage.setItem('fpsBtnCfg', JSON.stringify(cfg)); } catch (e) {}
    applyBtnCfg(); syncSettings();
  };
  $('setDone').onclick = closeSettings;
  $('setClose').onclick = closeSettings;
}


// ---------------------------------------------------------------- LAN: hotspot, no internet
let lan = null, lanRole = null, lanStep = null;

const lanStat = t => { const e = $('lanStat'); if (e) e.textContent = t || ''; };
const lanShow = (step, code, editable) => {
  $('lanBox').classList.remove('hidden');
  $('lanStep').textContent = step;
  const c = $('lanCode');
  c.value = code || '';
  c.readOnly = !editable;
  showQR(code || '');
  if (code) { c.focus(); c.select(); }
  else if (editable) c.focus();
};

/** put the LAN connection behind the same interface the room socket has */
function lanBind() {
  const dc = lan.dc;
  const shim = {
    readyState: 1,
    send: str => { try { dc.send(str); } catch (e) {} },
    close: () => { try { dc.close(); } catch (e) {} },
  };
  const net2 = net || (net = new Net());
  if (!net.__hooked) hookNet();
  net.ws = shim;
  net.name = lanRole === 'host' ? 'صاحب الهوت سبوت' : 'لاعب';
  net.me = { id: lanRole === 'host' ? 'h1' : 'j1', name: net.name };
  net.players.clear();
  net.players.set(net.me.id, { id: net.me.id, name: net.name });
  dc.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (lanRole === 'host' && m.t === 'hello') {
      net.players.set('j1', { id: 'j1', name: m.name || 'لاعب' });
      const all = [...net.players.values()];
      shim.send(JSON.stringify({ t: 'welcome', you: { id: 'j1', name: m.name || 'لاعب' }, players: all }));
      net.handle(JSON.stringify({ t: 'welcome', you: net.me, players: all }));
    } else {
      if (m.t === 'pos' && !m.id) m.id = lanRole === 'host' ? 'j1' : 'h1';
      net.handle(JSON.stringify(m));
    }
  };
  dc.onclose = () => lanStat('انقطع الاتصال');
  // the host's own welcome, so both sides have a roster
  net.handle(JSON.stringify({ t: 'welcome', you: net.me, players: [...net.players.values()] }));
  if (lanRole === 'guest') shim.send(JSON.stringify({ t: 'hello', name: net.name }));
}

async function lanWaitOpen() {
  try {
    lanStat('بفتح الاتصال…');
    await lan.open();
    try { lanBind(); } catch (err) { console.warn('lanBind: ' + (err && err.message)); }
    lanStat('متصل — الغرفة جاهزة');
    $('lanBox').classList.add('hidden');
    startMatch('solo');
    feed('متصلين على نفس الشبكة — يلا نلعب');
  } catch (e) {
    console.warn('lan open failed: ' + (e && e.message) + ' dc=' + (lan && lan.dc && lan.dc.readyState) + ' st=' + (lan && lan.state));
    lanStat('الاتصال ما فتحش. جرّب تاني واتأكد إن التليفونين على نفس الهوت سبوت.');
  }
}

async function lanHost() {
  lan = new Lan(); lanRole = 'host'; lanStep = 'host-offer';
  lanStat('بجهز الكود…');
  try {
    const code = await lan.offer();
    lanStep = 'host-wait-answer';
    lanShow('١) اعرض الكود ده للتليفون التاني عشان يمسحه بكاميرا اللعبة. ٢) الضيف هيعرض كود رد — اضغط «امسح QR بالكاميرا» هنا وامسحه. اللعبة هتبدأ لوحدها.', code, false);
    lanStat('مستني التليفون التاني');
  } catch (e) { lanStat('مش قادر أجهز الاتصال'); }
}

async function lanJoin() {
  lan = new Lan(); lanRole = 'guest'; lanStep = 'guest-input';
  lanShow('امسح الـQR اللي على شاشة التليفون التاني بزرار «امسح QR بالكاميرا». لو الكاميرا مش شغالة، الصق الكود في الخانة اللي تحت واضغط «كمّل».', '', true);
  lanStat('مستني تمسح الكود');
}

async function lanGo() {
  const val = ($('lanCode').value || '').trim();
  try {
    if (lanStep === 'guest-input') {
      if (val.length < 40) { lanStat('الكود ناقص'); return; }
      lanStat('بجهز كود الرد…');
      const ans = await lan.answer(val);
      lanStep = 'guest-wait-open';
      lanShow('دلوقتي اعرض الكود ده للتليفون الأول يمسحه بكاميرا اللعبة. أول ما يمسحه، اللعبة هتبدأ لوحدها.', ans, false);
      lanStat('مستني التليفون الأول يمسح الكود');
      lanWaitOpen();
    } else if (lanStep === 'host-wait-answer') {
      if (val.length < 40) { lanStat('الصق كود الرد في الخانة الأول'); return; }
      lanStat('بكمّل الاتصال…');
      await lan.accept(val);
      lanWaitOpen();
    }
  } catch (e) {
    lanStat('الكود مش مفهوم. اتأكد إنك ناسخه كله.');
  }
}

const loadScript = src => new Promise((res, rej) => {
  const have = document.querySelector(`script[data-src="${src}"]`);
  if (have) return res();
  const el = document.createElement('script');
  el.src = src; el.dataset.src = src;
  el.onload = res; el.onerror = () => rej(new Error('script ' + src));
  document.head.appendChild(el);
});

/** draw a code as a QR the other phone can just point at */
async function showQR(text) {
  const box = $('lanQR');
  if (!box) return;
  box.innerHTML = '';
  if (!text) return;
  try {
    await loadScript('./assets/lib/qr/qrcode.js');
    const q = window.qrcode(0, 'L');
    q.addData(text); q.make();
    box.innerHTML = q.createSvgTag({ cellSize: 3, margin: 1 });
  } catch (e) { /* the text code below is the fallback */ }
}

let scanStream = null;
function stopScan() {
  try { scanStream && scanStream.getTracks().forEach(t => t.stop()); } catch (e) {}
  scanStream = null;
  const ov = $('scanOv'); if (ov) ov.classList.add('hidden');
}

async function scanQR() {
  const ov = $('scanOv'), video = $('scanVid');
  try {
    await loadScript('./assets/lib/qr/jsQR.js');
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (e) { lanStat('مش قادر أفتح الكاميرا — الصق الكود يدوي'); return; }
  ov.classList.remove('hidden');
  video.srcObject = scanStream;
  try { await video.play(); } catch (e) {}
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const tick = () => {
    if (!scanStream) return;
    if (video.videoWidth) {
      cv.width = video.videoWidth; cv.height = video.videoHeight;
      ctx.drawImage(video, 0, 0);
      const d = ctx.getImageData(0, 0, cv.width, cv.height);
      const r = window.jsQR && window.jsQR(d.data, cv.width, cv.height, { inversionAttempts: 'dontInvert' });
      if (r && r.data) {
        stopScan();
        $('lanCode').value = r.data;
        lanStat('اتقرأ الكود');
        lanGo();
        return;
      }
    }
    requestAnimationFrame(tick);
  };
  tick();
}

function wireLan() {
  const h = $('btnLanHost'), j = $('btnLanJoin');
  if (h) h.onclick = () => lanHost();
  if (j) j.onclick = () => lanJoin();
  const c = $('lanCopy'), g = $('lanGo'), x = $('lanCancel');
  if (c) c.onclick = async () => {
    const v = $('lanCode').value;
    try { await navigator.clipboard.writeText(v); lanStat('اتنسخ — ابعته للتليفون التاني'); }
    catch (e) { $('lanCode').select(); lanStat('اضغط نسخ من لوحة المفاتيح'); }
  };
  if (g) g.onclick = () => lanGo();
  const sc = $('lanScan'), sx = $('scanCancel');
  if (sc) sc.onclick = () => scanQR();
  if (sx) sx.onclick = () => stopScan();
  if (x) x.onclick = () => { $('lanBox').classList.add('hidden'); lanStat(''); stopScan(); if (lan) lan.close(); };
}

function layout() {
  const vp = viewport();
  document.documentElement.classList.toggle('rot', vp.rot);
  if (renderer) renderer.setSize(vp.w, vp.h);
  if (camera) { camera.aspect = vp.w / vp.h; camera.updateProjectionMatrix(); }
  if (weaponCam) { weaponCam.aspect = vp.w / vp.h; weaponCam.updateProjectionMatrix(); }
  try { if (btnDefaults) applyBtnCfg(); } catch (e) {}
}

// Take the orientation over on a phone: fullscreen, then lock landscape. Every step is
// best-effort and silent; when the browser refuses, the CSS rotation in layout() already
// presents the game landscape, so the player is never asked to turn the device.
function enterImmersive() {
  if (!isTouch) return;
  const lockLandscape = () => {
    try {
      const o = screen.orientation;
      if (o && o.lock) { const p = o.lock('landscape'); if (p && p.catch) p.catch(() => {}); }
    } catch (e) {}
  };
  try {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
      const p = el.requestFullscreen({ navigationUI: 'hide' });
      if (p && p.then) p.then(lockLandscape).catch(lockLandscape); else lockLandscape();
    } else lockLandscape();
  } catch (e) { lockLandscape(); }
  setTimeout(layout, 260);
}

// ------------------------------------------------------------------ weapon
/** a clean copy of the equipped-weapon model, already normalised and centred, barrel along +Z */
function gunModelForBot(id) {
  const i = WEAPONS.findIndex(w => w.id === id);
  const h = i >= 0 && weaponRig.userData.holders ? weaponRig.userData.holders[i] : null;
  const src = h && h.children[0];
  if (!src) return null;
  const g = src.clone(true);
  g.position.set(0, 0, 0);
  g.rotation.set(0, 0, 0);
  g.traverse(o => { if (o.isMesh) { o.castShadow = false; o.frustumCulled = false; if (o.material) o.material = o.material.clone(); } });
  return g;
}

function buildWeapon() {
  weaponRig = new THREE.Group();
  weaponScene = new THREE.Scene();
  const vpw = viewport();
  weaponCam = new THREE.PerspectiveCamera(52, vpw.w / vpw.h, 0.01, 8);
  weaponScene.add(weaponCam);
  weaponScene.add(new THREE.HemisphereLight(0xdcebff, 0x5a4632, 3.4));
  weaponScene.add(new THREE.AmbientLight(0xffffff, 0.3));
  const wd = new THREE.DirectionalLight(0xffd0a0, 4.6); wd.position.set(-1.4, 2.2, 1.2); weaponScene.add(wd);
  const wd3 = new THREE.DirectionalLight(0xffffff, 2.2); wd3.position.set(0.6, 0.8, 1.6); weaponScene.add(wd3);
  const wd2 = new THREE.DirectionalLight(0x9fc0ff, 0.9); wd2.position.set(2, -0.5, -1.5); weaponScene.add(wd2);
  weaponCam.add(weaponRig);

  // one holder per weapon; only the equipped one is visible
  const holders = [];
  WEAPONS.forEach((w, i) => {
    const src = assets.gltf[w.glb];
    if (!src) { holders.push(null); return; }
    const gun = src.scene.clone(true);
    gun.traverse(n => { if (n.isMesh) { n.castShadow = false; n.receiveShadow = false; n.renderOrder = 10; n.material = n.material.clone(); n.material.depthTest = true; } });
    // normalise: centre the model and scale its longest axis to the weapon's length
    const b = new THREE.Box3().setFromObject(gun);
    const sz = b.getSize(new THREE.Vector3());
    const k = (w.len * (w.vs || 1)) / Math.max(sz.x, sz.y, sz.z);
    gun.scale.setScalar(k);
    const c = new THREE.Box3().setFromObject(gun).getCenter(new THREE.Vector3());
    gun.position.sub(c);
    const holder = new THREE.Group();
    holder.add(gun);
    holder.position.set(w.pos[0], w.pos[1], w.pos[2]);
    const r = w.rot || [0, 0, 0];
    holder.rotation.set(0.025 + r[0], -0.085 + r[1], 0.02 + r[2]);   // barrel toward -Z (models are authored barrel-first on -Z)
    holder.visible = i === 0;
    weaponRig.add(holder);
    holders.push(holder);
  });
  weaponRig.userData.holders = holders;

  // muzzle flash sprite from the Kenney particle pack
  const flashTex = new THREE.TextureLoader().load('./assets/ui/particles/flare_01.png');
  const mat = new THREE.SpriteMaterial({ map: flashTex, color: 0xffd9a0, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0 });
  muzzle = new THREE.Sprite(mat);
  muzzle.scale.setScalar(0.14);
  weaponRig.add(muzzle);
  const flashLight = new THREE.PointLight(0xffc070, 0, 9, 2);
  weaponRig.add(flashLight);
  weaponRig.userData.flashLight = flashLight;

  applyWeaponBase(state.weapon || 0);
  $('wname').textContent = W().name;
}

/** point the rig at weapon i: rest pose, muzzle position, flash light */
function applyWeaponBase(i) {
  const w = WEAPONS[i], h = weaponRig.userData.holders[i];
  if (!h) return;
  weaponRig.userData.holder = h;
  weaponRig.userData.base = new THREE.Vector3(w.pos[0], w.pos[1], w.pos[2]);
  const r = w.rot || [0, 0, 0];
  weaponRig.userData.baseRot = new THREE.Euler(0.025 + r[0], -0.085 + r[1], 0.02 + r[2]);
  if (muzzle) muzzle.position.set(w.pos[0] + 0.004, w.pos[1] + 0.035, w.pos[2] - w.len * 0.62);
  const fl = weaponRig.userData.flashLight;
  if (fl && muzzle) fl.position.copy(muzzle.position);
}

function switchWeapon(i) {
  if (i === state.weapon || state.reloading || !state.alive || !WEAPONS[i]) return;
  if (!state.mags) state.mags = WEAPONS.map(w => ({ mag: w.mag, res: w.reserve }));
  state.mags[state.weapon] = { mag: state.ammo, res: state.reserve };
  state.weapon = i;
  state.ammo = state.mags[i].mag; state.reserve = state.mags[i].res;
  weaponRig.userData.holders.forEach((h, k) => { if (h) h.visible = k === i; });
  applyWeaponBase(i);
  state.raise = 1;                       // the new gun comes up into view
  $('wname').textContent = WEAPONS[i].name;
  if (sfx && sfx.play) sfx.play('reload', { gain: 0.35, rate: 1.4 });
  updateHud();
}

function makeTracer() {
  const geo = new THREE.CylinderGeometry(0.008, 0.008, 1, 4, 1, true);
  geo.rotateX(Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
  const m = new THREE.Mesh(geo, mat);
  m.visible = false;
  scene.add(m);
  return m;
}

function fireTracer(from, to) {
  let t = tracerPool.find(x => !x.visible);
  if (!t) { if (tracerPool.length > 24) return; t = makeTracer(); tracerPool.push(t); }
  t.visible = true;
  t.position.copy(from).add(to).multiplyScalar(0.5);
  t.lookAt(to);
  t.scale.set(1, 1, from.distanceTo(to));
  t.material.opacity = 0.85;
  t.userData.life = 0.06;
}

function impact(at, normal, kind) {
  // dust puff from the Kenney particle pack
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: assets.gltf.__dustTex || null, color: kind === 'blood' ? 0x9b1414 : 0xb9a98d,
    transparent: true, opacity: 0.55, depthWrite: false,
  }));
  spr.position.copy(at);
  spr.scale.setScalar(0.22 + Math.random() * 0.14);
  scene.add(spr);
  const t0 = performance.now();
  const anim = () => {
    const t = (performance.now() - t0) / 320;
    if (t >= 1) { scene.remove(spr); spr.material.dispose(); return; }
    spr.material.opacity = 0.55 * (1 - t);
    spr.scale.setScalar(0.22 + t * 0.5);
    requestAnimationFrame(anim);
  };
  requestAnimationFrame(anim);
}

// ------------------------------------------------------------------ player
function resetPlayer() {
  player = {
    pos: SPAWNS[0].clone(), vel: new THREE.Vector3(),
    yaw: Math.PI, pitch: 0, onGround: true, crouch: false, sprinting: false,
    eye: CFG.eye, step: 0, moveAmt: 0, dip: 0, dipV: 0,
  };
  camera.position.copy(player.pos).setY(CFG.eye);
}

function resetMatch() {
  resetPlayer();
  state.hp = 100; state.alive = true; state.reloading = false;
  state.stance = 'stand';
  state.mags = WEAPONS.map(w => ({ mag: w.mag, res: w.reserve }));
  state.weapon = 0;
  state.ammo = WEAPONS[0].mag; state.reserve = WEAPONS[0].reserve;
  if (weaponRig && weaponRig.userData.holders) {
    weaponRig.userData.holders.forEach((h, k) => { h.visible = k === 0; });
    applyWeaponBase(0);
  }
  updateStanceUI(); state.timeLeft = CFG.matchTime;
  state.score.you = 0; state.score.them = 0; state.kills = 0; state.deaths = 0;
  state.streak = 0; state.bestStreak = 0;
  bots && bots.reset();
  updateHud();
}

// ------------------------------------------------------------------ stance
function setStance(s) {
  state.stance = (state.stance === s) ? 'stand' : s;
  updateStanceUI();
}
function updateStanceUI() {
  const c = $('btnCrouch'), p = $('btnProne');
  if (c) c.classList.toggle('on', state.stance === 'crouch');
  if (p) p.classList.toggle('on', state.stance === 'prone');
}

// ------------------------------------------------------------------ touch input
const tMove = { id: null, ox: 0, oy: 0, x: 0, y: 0 };   // left thumb stick (game coords)
const tLook = { id: null, lx: 0, ly: 0 };               // right thumb look/aim

// Screen point -> game point. With #app rotated 90° in a portrait viewport the mapping is
// screenX = gameHeight - gameY and screenY = gameX, so a thumb drag keeps turning the view
// the same way the world looks, whichever way the phone is held.
function toGame(sx, sy) {
  const vp = viewport();
  if (!vp.rot) return { x: sx, y: sy, w: vp.w, h: vp.h };
  return { x: sy, y: vp.h - sx, w: vp.w, h: vp.h };
}

function wireTouch() {
  if (!isTouch) return;
  document.body.classList.add('touch');
  const canvas = $('c');
  const base = $('stickBase'), knob = $('stickKnob');
  const R = 52;
  const stickHome = () => {
    base.classList.remove('on');
    base.style.left = 'calc(26px + var(--cl))';
    base.style.top = 'calc(100% - 158px - var(--cb))';
    knob.style.transform = '';
  };

  canvas.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse' || state.phase !== 'play') return;
    const g = toGame(e.clientX, e.clientY);
    const fh = fireHit(e);
    if (fh) {
      firePtr = e.pointerId; fireMode = fh;
      mouseDown = true; if (fh === 'aim') aimHeld = true;
      const el = $(fh === 'aim' ? 'btnAim' : 'btnFire');
      if (el) el.classList.add('on');
      tLook.id = e.pointerId; tLook.lx = e.clientX; tLook.ly = e.clientY;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
      return;
    }
    if (g.x < g.w * 0.46) {                       // left thumb zone: movement stick
      tMove.id = e.pointerId; tMove.ox = g.x; tMove.oy = g.y; tMove.x = 0; tMove.y = 0;
      base.style.left = (g.x - 66) + 'px'; base.style.top = (g.y - 66) + 'px';
      base.classList.add('on'); knob.style.transform = '';
    } else {                                      // right side: look / aim
      tLook.id = e.pointerId; tLook.lx = e.clientX; tLook.ly = e.clientY;
    }
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    e.preventDefault();
  }, { passive: false });

  canvas.addEventListener('pointermove', e => {
    if (e.pointerType === 'mouse') return;
    if (e.pointerId === tMove.id) {
      const g = toGame(e.clientX, e.clientY);
      let dx = g.x - tMove.ox, dy = g.y - tMove.oy;
      const m = Math.hypot(dx, dy);
      if (m > R) { dx *= R / m; dy *= R / m; }
      tMove.x = dx / R; tMove.y = dy / R;
      knob.style.transform = `translate(${dx}px,${dy}px)`;
    } else if (e.pointerId === tLook.id) {
      const vp = viewport();
      const dsx = e.clientX - tLook.lx, dsy = e.clientY - tLook.ly;
      tLook.lx = e.clientX; tLook.ly = e.clientY;
      const dgx = vp.rot ? dsy : dsx, dgy = vp.rot ? -dsx : dsy;
      const s = 0.0032;
      player.yaw -= dgx * s;
      player.pitch = clamp(player.pitch - dgy * s, -1.45, 1.45);
    }
    e.preventDefault();
  }, { passive: false });

  const endLook = e => {
    if (e.pointerId === firePtr) fireUp();
    if (e.pointerId === tMove.id) { tMove.id = null; tMove.x = 0; tMove.y = 0; stickHome(); }
    if (e.pointerId === tLook.id) tLook.id = null;
  };
  canvas.addEventListener('pointerup', endLook);
  canvas.addEventListener('pointercancel', endLook);

  // A held button tracks its own pointer id, so lifting the other thumb (the look finger)
  // never releases fire, and a lift the button itself misses still releases it.
  const hold = (el, on, off) => {
    let pid = null;
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      pid = e.pointerId;
      el.classList.add('on');
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      on();
    }, { passive: false });
    const up = e => {
      if (pid !== null && e.pointerId !== pid) return;
      pid = null;
      el.classList.remove('on');
      off();
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', up, true);
  };
  const tap = (el, fn) => {
    if (!el) return;
    el.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      el.classList.add('hit');
      setTimeout(() => el.classList.remove('hit'), 130);
      fn();
    }, { passive: false });
  };
  // fire buttons: holding one also feeds the look drag, so the same thumb can spin while firing
  const lookFrom = el => {
    let pid = null, lx = 0, ly = 0;
    el.addEventListener('pointerdown', e => { pid = e.pointerId; lx = e.clientX; ly = e.clientY; }, true);
    // listen on the window: a captured pointer still bubbles there, and some browsers retarget the moves
    addEventListener('pointermove', e => {
      if (pid === null || e.pointerId !== pid) return;
      const vp = viewport();
      const dsx = e.clientX - lx, dsy = e.clientY - ly;
      lx = e.clientX; ly = e.clientY;
      const dgx = vp.rot ? dsy : dsx, dgy = vp.rot ? -dsx : dsy;
      const s2 = 0.0032;
      player.yaw -= dgx * s2;
      player.pitch = clamp(player.pitch - dgy * s2, -1.45, 1.45);
      e.preventDefault();
    }, { passive: false });
    const stop = e => { if (pid !== null && e.pointerId === pid) pid = null; };
    addEventListener('pointerup', stop);
    addEventListener('pointercancel', stop);
  };
  // The two fire buttons are drawn but do not take pointer events: the canvas owns every touch, so a
  // thumb that lands on fire is also a look thumb and can drag to spin while it keeps firing.
  let firePtr = null, fireMode = null;
  const fireHit = e => {
    const inR = r => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    const a = $('btnAim'), b = $('btnFire');
    if (a && inR(a.getBoundingClientRect())) return 'aim';
    if (b && inR(b.getBoundingClientRect())) return 'fire';
    return null;
  };
  const fireUp = () => {
    if (firePtr === null) return;
    const el = $(fireMode === 'aim' ? 'btnAim' : 'btnFire');
    if (el) el.classList.remove('on');
    firePtr = null; fireMode = null;
    mouseDown = false; aimHeld = false;
  };
  addEventListener('pointerup', fireUp);
  addEventListener('pointercancel', fireUp);
  hold($('btnReload'), () => reload(), () => {});
  tap($('btnCrouch'), () => setStance('crouch'));
  tap($('btnProne'), () => setStance('prone'));
  tap($('btnWeapon'), () => switchWeapon((state.weapon + 1) % WEAPONS.length));
  tap($('btnGear'), () => openSettings());
}

// ------------------------------------------------------------------ input
function wireUI() {
  $('btnSolo').onclick = () => startMatch('solo');
  $('btnHost').onclick = () => hostRoom();
  $('btnAgain').onclick = () => { $('endScreen').classList.add('hidden'); resetMatch(); startMatch('solo'); };
  $('btnRefresh').onclick = () => refreshRooms();
  addEventListener('keydown', e => {
    keys[e.code] = true;
    if (e.code === 'KeyR') reload();
    if (e.code === 'KeyC') setStance('crouch');
    if (e.code === 'KeyZ') setStance('prone');
    if (e.code === 'KeyQ') switchWeapon((state.weapon + 1) % WEAPONS.length);
    if (/^Digit[1-4]$/.test(e.code)) switchWeapon(Number(e.code.slice(5)) - 1);
    if (e.code === 'Escape' && state.phase === 'play') pause();
  });
  addEventListener('keyup', e => { keys[e.code] = false; });
  const canvas = $('c');
  canvas.addEventListener('mousedown', e => {
    if (isTouch || state.phase !== 'play') return;
    if (!pointerLocked && !isTouch) { canvas.requestPointerLock && canvas.requestPointerLock(); return; }
    if (e.button === 0) mouseDown = true;
    if (e.button === 2) aimHeld = true;
  });
  addEventListener('contextmenu', e => { if (state.phase === 'play') e.preventDefault(); });
  addEventListener('mouseup', e => { if (e.button === 0) mouseDown = false; if (e.button === 2) aimHeld = false; });
  addEventListener('mousemove', e => {
    if (!pointerLocked || state.phase !== 'play') return;
    const s = 0.0022;
    player.yaw -= e.movementX * s;
    player.pitch = clamp(player.pitch - e.movementY * s, -1.45, 1.45);
  });
  document.addEventListener('pointerlockchange', () => {
    pointerLocked = document.pointerLockElement === $('c');
    if (!pointerLocked && state.phase === 'play') pause();
  });
}

function pause() {
  state.paused = true;
  state.phase = 'menu';
  $('menu').classList.remove('hidden');
  $('hud').classList.add('hidden');
  $('btnSolo').textContent = 'كمّل اللعب';
  $('btnSolo').onclick = () => { $('menu').classList.add('hidden'); $('hud').classList.remove('hidden'); state.phase = 'play'; state.paused = false; enterImmersive(); if (!isTouch) $('c').requestPointerLock && $('c').requestPointerLock(); };
}

function setPos(x, y, z, yaw, pitch) {
  player.pos.set(x, y, z); player.yaw = yaw; player.pitch = pitch || 0;
}

function startMatch(mode, noLock) {
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('endScreen').classList.add('hidden');
  state.phase = 'play';
  state.paused = false;
  if (mode !== 'resume') resetMatch();
  if (mode === 'host') { /* net hook */ }
  enterImmersive();
  if (!noLock && !isTouch) $('c').requestPointerLock && $('c').requestPointerLock();
  if (sfx) sfx.resume();
}

// ------------------------------------------------------------------ shooting
function reload() {
  const w = W();
  if (state.reloading || state.ammo >= w.mag || state.reserve === 0) return;
  state.reloading = true;
  $('reloadHint').classList.remove('hidden');
  if (sfx) sfx.reload();
  const wi = state.weapon;
  setTimeout(() => {
    if (state.weapon !== wi) { state.reloading = false; $('reloadHint').classList.add('hidden'); return; }
    const need = w.mag - state.ammo;
    const take = Math.min(need, state.reserve);
    state.ammo += take; state.reserve -= take;
    state.reloading = false;
    $('reloadHint').classList.add('hidden');
    updateHud();
  }, w.reload * 1000);
}

function shoot(now) {
  state.shotsEntered = (state.shotsEntered || 0) + 1;
  if (state.reloading || !state.alive) return;
  const w = W();
  if (now - lastShot < 60000 / w.rpm) return;
  if (state.ammo <= 0) { reload(); return; }
  lastShot = now;
  state.ammo--;
  updateHud();
  recoilKick = w.kick;
  shake = Math.min(shake + 0.65 * w.kick, 1.6 * w.kick);
  recoil = Math.min(recoil + w.recoil, 6.5);
  spread = Math.min(spread + w.spread * (aimHeld ? 0.30 : 1), 0.03);
  muzzle.material.opacity = 1;
  muzzle.material.rotation = Math.random() * 6.28;
  muzzle.scale.setScalar(0.11 + Math.random() * 0.05);
  weaponRig.userData.flashLight.intensity = 9;
  if (sfx) sfx.shot();

  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3();
  camera.getWorldPosition(origin);
  camera.getWorldDirection(dir);
  const sp = spread;
  dir.x += (Math.random() - 0.5) * sp;
  dir.y += (Math.random() - 0.5) * sp;
  dir.z += (Math.random() - 0.5) * sp;
  dir.normalize();

  // 1) bots
  const hitBot = bots.raycast(origin, dir, 120);
  let hitRemote = null;
  for (const r of remotes.values()) {
    const c = r.pos.clone().setY(r.pos.y + 1.15);
    const t = sphereDist(origin, dir, c, 0.45);
    if (t !== null && t < 120 && (!hitRemote || t < hitRemote.dist)) hitRemote = { r, dist: t, point: origin.clone().add(dir.clone().multiplyScalar(t)) };
  }
  ray.set(origin, dir);
  ray.far = 160;
  ray.firstHitOnly = true;
  const hits = ray.intersectObjects(colliders, false);
  const wallDist = hits.length ? hits[0].distance : 999;
  if (hitRemote && hitRemote.dist < wallDist && (!hitBot || hitRemote.dist < hitBot.dist)) {
    impact(hitRemote.point, dir.clone().negate(), 'blood');
    fireTracer(origin.clone().add(dir.clone().multiplyScalar(0.6)), hitRemote.point);
    hitmarker(false);
    if (sfx) sfx.hit(false);
    if (net) net.sendEvent(`HIT|${hitRemote.r.name}|${w.dmg}`);
    if (hitRemote.r.hp === undefined) hitRemote.r.hp = 100;
    hitRemote.r.hp -= w.dmg;
    if (hitRemote.r.hp <= 0) {
      hitRemote.r.hp = 100;
      state.score.you++; state.kills++; feed(`<b>أنت</b> <i>✕</i> ${hitRemote.r.name}`);
      if (net) net.sendEvent(`KILL|${net.me ? net.me.name : 'أنت'}|${hitRemote.r.name}`);
      updateHud();
    }
    return;
  }
  if (hitBot && hitBot.dist < wallDist) {
    const dmg = w.dmg * (hitBot.head ? CFG.headMul : 1);
    const killed = bots.damage(hitBot.bot, dmg, origin);
    hitmarker(hitBot.head);
    impact(hitBot.point, dir.clone().negate(), 'blood');
    fireTracer(origin.clone().add(dir.clone().multiplyScalar(0.6)), hitBot.point);
    if (sfx) sfx.hit(killed);
  } else if (hits.length) {
    const h = hits[0];
    impact(h.point, h.face ? h.face.normal : dir.clone().negate(), 'dust');
    fireTracer(origin.clone().add(dir.clone().multiplyScalar(0.6)), h.point);
  } else {
    fireTracer(origin.clone().add(dir.clone().multiplyScalar(0.6)), origin.clone().add(dir.clone().multiplyScalar(60)));
  }
}

function sphereDist(origin, dir, center, radius) {
  const oc = new THREE.Vector3().subVectors(center, origin);
  const t = oc.dot(dir);
  if (t < 0) return null;
  const d2 = oc.lengthSq() - t * t;
  if (d2 > radius * radius) return null;
  return t - Math.sqrt(radius * radius - d2);
}

function hitmarker(head) {
  const el = $('hitmarker');
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  el.style.filter = head ? 'hue-rotate(150deg)' : 'none';
}

function onBotKilled(bot) {
  state.score.you++;
  state.kills++;
  state.streak++;
  state.bestStreak = Math.max(state.bestStreak, state.streak);
  feed(`<b>أنت</b> <i>✕</i> ${bot.name}`);
  updateHud();
  if (state.score.you >= CFG.scoreToWin) endMatch(true);
}

function onPlayerHit(dmg) {
  if (!state.alive) return;
  state.hp = Math.max(0, state.hp - dmg);
  const f = $('dmgFlash');
  f.style.opacity = String(clamp(dmg / 45, 0.25, 0.85));
  setTimeout(() => { f.style.opacity = '0'; }, 160);
  if (state.hp <= 0) die();
  updateHud();
}

function die() {
  state.alive = false;
  state.deaths++;
  state.streak = 0;
  state.score.them++;
  feed(`<b>${'عدو'}</b> <i>✕</i> أنت`);
  updateHud();
  setTimeout(() => {
    if (state.phase !== 'play') return;
    resetPlayer();
    state.hp = 100; state.alive = true;
    state.ammo = W().mag; state.reserve = W().reserve;
    if (state.mags) state.mags[state.weapon] = { mag: state.ammo, res: state.reserve };
    updateHud();
  }, 1800);
}

function endMatch(win) {
  state.phase = 'end';
  document.exitPointerLock && document.exitPointerLock();
  $('endScreen').classList.remove('hidden');
  const t = $('endTitle');
  t.textContent = win ? 'فزت' : 'خسرت';
  t.className = win ? 'win' : 'lose';
  $('endStats').innerHTML =
    `قتل <b>${state.kills}</b> · موت <b>${state.deaths}</b><br>` +
    `أطول سلسلة <b>${state.bestStreak}</b><br>` +
    `النتيجة <b>${state.score.you}</b> : <b>${state.score.them}</b>`;
}

// ------------------------------------------------------------------ hud
function feed(html) {
  const d = document.createElement('div');
  d.className = 'kf';
  d.innerHTML = html;
  $('killfeed').prepend(d);
  setTimeout(() => d.remove(), 4200);
  while ($('killfeed').children.length > 5) $('killfeed').lastChild.remove();
}

function updateHud() {
  $('hpVal').textContent = Math.round(state.hp);
  const bar = $('hpBar');
  bar.style.width = clamp(state.hp, 0, 100) + '%';
  bar.classList.toggle('low', state.hp <= 35);
  $('ammoMag').textContent = state.ammo;
  $('ammoRes').textContent = state.reserve;
  $('wname').textContent = W().name;
  $('scoreYou').textContent = state.score.you;
  $('scoreThem').textContent = state.score.them;
  const m = Math.floor(state.timeLeft / 60), s = Math.floor(state.timeLeft % 60);
  $('timer').textContent = `${m}:${String(s).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ loop
function movePlayer(dt) {
  const p = player;
  const st = STANCE[state.stance] || STANCE.stand;
  p.crouch = state.stance !== 'stand';
  p.sprinting = (keys.ShiftLeft || keys.ShiftRight) && state.stance === 'stand';
  const speed = p.sprinting ? st.sprint : st.speed;
  const fwd = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
  const right = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
  const wish = new THREE.Vector3();
  if (keys.KeyW || keys.ArrowUp) wish.add(fwd);
  if (keys.KeyS || keys.ArrowDown) wish.sub(fwd);
  if (keys.KeyD || keys.ArrowRight) wish.add(right);
  if (keys.KeyA || keys.ArrowLeft) wish.sub(right);
  if (wish.lengthSq() > 0) wish.normalize().multiplyScalar(speed);
  else if (tMove.id !== null && (tMove.x || tMove.y)) {
    const mag = Math.min(1, Math.hypot(tMove.x, tMove.y));
    if (mag > 0.12) {
      wish.copy(fwd).multiplyScalar(-tMove.y).addScaledVector(right, tMove.x)
        .normalize().multiplyScalar(speed * Math.min(1, mag * 1.2));
      if (mag > 0.85) p.sprinting = true;         // push the stick all the way -> sprint
    }
  }

  // ground stick + gravity
  p.vel.x = wish.x; p.vel.z = wish.z;
  p.vel.y -= CFG.gravity * dt;
  if (p.onGround && keys.Space && state.stance === 'stand') { p.vel.y = CFG.jump; p.onGround = false; }

  const chest = p.pos.clone().setY(p.pos.y + 0.95);
  const tryMove = (axis, amount) => {
    if (Math.abs(amount) < 1e-5) return;
    const d = new THREE.Vector3();
    d[axis] = Math.sign(amount);
    downRay.set(chest, d);
    downRay.far = Math.abs(amount) + CFG.radius;
    downRay.firstHitOnly = true;
    const hit = downRay.intersectObjects(colliders, false);
    if (hit.length) return; // blocked on this axis
    p.pos[axis] += amount;
  };
  tryMove('x', p.vel.x * dt);
  tryMove('z', p.vel.z * dt);

  // vertical
  p.pos.y += p.vel.y * dt;
  const groundRay = new THREE.Raycaster(new THREE.Vector3(p.pos.x, p.pos.y + 2.2, p.pos.z), new THREE.Vector3(0, -1, 0), 0, 6);
  groundRay.firstHitOnly = true;
  const gh = groundRay.intersectObjects(colliders, false);
  const floorY = gh.length ? gh[0].point.y : 0;
  if (p.pos.y <= floorY + 0.02) {
    if (p.vel.y < -3.5) p.dipV -= Math.min(9, -p.vel.y) * 0.075;   // landing dip
    p.pos.y = floorY; p.vel.y = 0; p.onGround = true;
  }
  else p.onGround = false;

  // head room when crouching
  p.eye += (st.eye - p.eye) * Math.min(1, dt * 11);

  // ---- movement feel: bob driven by real speed, landing dip, fire shake, sprint fov
  const speedNow = Math.hypot(p.vel.x, p.vel.z);
  p.sprintAmt = clamp((speedNow - CFG.walk) / (CFG.sprint - CFG.walk), 0, 1);
  const moving = speedNow > 0.6 && p.onGround;
  const target = moving ? clamp(speedNow / CFG.walk, 0, 1.35) : 0;
  p.moveAmt += (target - p.moveAmt) * Math.min(1, dt * 9);
  if (p.moveAmt > 0.02) p.step += dt * (p.sprinting ? 12.6 : 9.2);
  const bA = p.moveAmt * (p.sprinting ? 1.5 : 1);
  const bobY = Math.sin(p.step * 2) * 0.030 * bA;
  const bobX = Math.cos(p.step) * 0.024 * bA;
  const roll = Math.cos(p.step) * 0.009 * bA;

  p.dipV += (-p.dip * 120 - p.dipV * 15) * dt;
  p.dip += p.dipV * dt;

  shake *= Math.exp(-dt * 11);
  const shX = (Math.random() - 0.5) * shake * 0.028;
  const shY = (Math.random() - 0.5) * shake * 0.028;

  const fovTarget = aimHeld ? 30 : 74 + (p.sprinting && moving ? 4.5 : 0);
  if (Math.abs(camera.fov - fovTarget) > 0.05) {
    camera.fov += (fovTarget - camera.fov) * Math.min(1, dt * 7);
    camera.updateProjectionMatrix();
  }

  camera.position.set(p.pos.x + bobX * 0.55, p.pos.y + p.eye + bobY + p.dip, p.pos.z);
  camera.rotation.set(p.pitch + recoil * 0.012 + shY, p.yaw + shX, roll);
  if (sfx && moving) sfx.footstep(dt, p.sprinting);
}

function updateWeapon(dt) {
  recoil = Math.max(0, recoil - dt * 9);
  recoilKick = Math.max(0, recoilKick - dt * 9);
  spread = Math.max(0, spread - dt * 0.045);
  const h = weaponRig.userData.holder;
  const base = weaponRig.userData.base;
  const br = weaponRig.userData.baseRot;
  const ud = weaponRig.userData;
  const p = player;
  // the gun lags a beat behind the view when you swing it
  const dYaw = p.yaw - (ud.ly ?? p.yaw), dPitch = p.pitch - (ud.lp ?? p.pitch);
  ud.ly = p.yaw; ud.lp = p.pitch;
  ud.swayX = (ud.swayX || 0) + (clamp(dYaw * 3.4, -0.06, 0.06) - (ud.swayX || 0)) * Math.min(1, dt * 10);
  ud.swayY = (ud.swayY || 0) + (clamp(dPitch * 2.8, -0.045, 0.045) - (ud.swayY || 0)) * Math.min(1, dt * 10);
  // carried bob, in counter-phase to the head
  const m = p.moveAmt || 0, sp = p.sprintAmt || 0;
  // walk = small carried bob; sprint = big left/right swing, the way CoD swings the gun
  const wbx = Math.cos(p.step + 1.1) * (0.011 + 0.026 * sp) * m;
  const wby = Math.sin((p.step + 1.1) * 2) * (0.009 + 0.018 * sp) * m;
  const swing = Math.sin(p.step * 0.5) * 0.050 * sp;
  const sway = Math.sin(performance.now() * 0.0016) * 0.004;
  state.raise = Math.max(0, (state.raise || 0) - dt * 3.5);
  const raise = state.raise;
  h.position.set(
    base.x + sway + ud.swayX + wbx + swing + recoil * 0.0022,
    base.y + Math.cos(performance.now() * 0.0013) * 0.003 + ud.swayY + wby - raise * 0.30 + recoilKick * 0.012,
    base.z + recoilKick * 0.055
  );
  h.rotation.set(
    br.x - recoilKick * 0.16 + raise * 0.55,
    br.y + ud.swayY * 2.4 + swing * 1.3,
    br.z + wbx * 1.6 + ud.swayX * 1.2 + swing * 2.4
  );
  // aim down the sights: bring the weapon to the middle and shrink the sway to nothing
  const ud2 = weaponRig.userData;
  ud2.aimAmt = (ud2.aimAmt || 0) + ((aimHeld ? 1 : 0) - (ud2.aimAmt || 0)) * Math.min(1, dt * 13);
  const aa = ud2.aimAmt;
  if (aa > 0.001) {
    const ax = 0.0, ay = -0.128, az = base.z + 0.10;
    h.position.x += (ax - h.position.x) * aa;
    h.position.y += (ay - h.position.y) * aa;
    h.position.z += (az - h.position.z) * aa;
    h.rotation.x *= 1 - aa * 0.88;
    h.rotation.y *= 1 - aa * 0.88;
    h.rotation.z *= 1 - aa * 0.88;
  }
  const sc = $('scope');
  if (sc) sc.classList.toggle('on', aimHeld && aa > 0.55 && state.phase === 'play');
  weaponRig.userData.flashLight.intensity *= 0.72;
  if (!window.__holdFlash) muzzle.material.opacity *= 0.55;
  if (muzzle.material.opacity < 0.02) muzzle.material.opacity = 0;

  const ch = $('crosshair');
  const sz = 42 + spread * 900;
  ch.style.width = ch.style.height = sz + 'px';
}

function updateTracers(dt) {
  for (const t of tracerPool) {
    if (!t.visible) continue;
    t.userData.life -= dt;
    t.material.opacity = Math.max(0, t.userData.life / 0.06) * 0.85;
    if (t.userData.life <= 0) t.visible = false;
  }
}

function simulate(dt) {
  state.frames = (state.frames || 0) + 1;
  if (state.phase === 'play') {
    movePlayer(dt);
    if (mouseDown) shoot(performance.now());
    bots.update(dt, player.pos, state.phase === 'play');
    if (net && net.ws && net.ws.readyState === 1) net.sendPos(player.pos.x, player.pos.y, player.pos.z, player.yaw);
    for (const r of remotes.values()) { r.mixer.update(dt); }
    state.timeLeft -= dt;
    if (state.timeLeft <= 0) { state.timeLeft = 0; endMatch(state.score.you > state.score.them); }
    if (Math.floor(state.timeLeft) !== Math.floor(state.timeLeft + dt)) updateHud();
  }
  updateWeapon(dt);
  updateTracers(dt);
}

function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.05);
  simulate(dt);
  renderer.autoClear = true;
  renderer.render(scene, camera);
  if (state.phase === 'play') {
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(weaponScene, weaponCam);
    renderer.autoClear = true;
  }
}

// ------------------------------------------------------------------ online
function makeRemoteAvatar(name) {
  const src = assets.gltf.swat;
  if (!src) return null;
  const g = skelClone(src.scene);
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
  const mixer = new THREE.AnimationMixer(g);
  const clip = src.animations.find(c => /idle_gun|idle/i.test(c.name));
  const act = clip ? mixer.clipAction(clip) : null;
  if (act) act.play();
  scene.add(g);
  return { group: g, mixer, act, name, pos: new THREE.Vector3(0, -99, 0), ry: 0, hp: 100 };
}

function ensureRemote(p) {
  let r = remotes.get(p.id);
  if (!r) {
    r = makeRemoteAvatar(p.name || 'لاعب');
    if (!r) return null;
    remotes.set(p.id, r);
  }
  if (p.x !== undefined) r.pos.set(p.x, p.y, p.z);
  if (p.ry !== undefined) r.ry = p.ry;
  r.group.position.copy(r.pos);
  r.group.rotation.y = r.ry;
  return r;
}

async function refreshRooms() {
  const box = $('rooms');
  box.innerHTML = '<div class="roomEmpty">بنشوف الغرف…</div>';
  try {
    if (!net) { net = new Net(); hookNet(); }
    const n = net;
    const rooms = await n.list();
    if (!rooms.length) { box.innerHTML = '<div class="roomEmpty">مفيش غرف مفتوحة دلوقتي — افتح واحدة</div>'; return; }
    box.innerHTML = '';
    for (const r of rooms) {
      const d = document.createElement('div');
      d.className = 'room';
      d.innerHTML = `<span>${r.name || 'غرفة صاحبك'}</span><span class="pl">${r.players}/8</span>`;
      d.onclick = () => joinRoom(r.code);
      box.appendChild(d);
    }
  } catch (e) {
    box.innerHTML = '<div class="roomEmpty">مش قادر أوصل للسيرفر — العب لوحدك</div>';
  }
}

function hookNet() {
  if (net.__hooked) return;
  net.__hooked = true;
  net.on('welcome', m => {
    // on a hotspot there is no room code — only the online rooms have one
    const where = m && m.room && m.room.code ? `الغرفة ${m.room.code}` : 'التليفون التاني';
    const n = (m && m.players && m.players.length) || 1;
    $('netStat').textContent = `متصل بـ${where} — ${n} لاعب`;
  });
  net.on('players', ps => {
    $('netStat').textContent = `${ps.size} لاعب في الغرفة`;
    for (const p of ps.values()) if (!net.me || p.id !== net.me.id) ensureRemote(p);
    for (const id of [...remotes.keys()]) if (!ps.has(id)) { const r = remotes.get(id); scene.remove(r.group); remotes.delete(id); }
  });
  net.on('pos', p => { ensureRemote(p); });
  net.on('event', ev => {
    const parts = String(ev.payload).split('|');
    if (parts[0] === 'HIT') {
      const [_, target, dmg] = parts;
      if (net.me && target === net.me.name) onPlayerHit(Number(dmg) || 12);
    } else if (parts[0] === 'KILL') {
      const [_, killer, victim] = parts;
      if (net.me && killer === net.me.name) { state.score.you++; state.kills++; feed(`<b>أنت</b> <i>✕</i> ${victim}`); }
      else if (net.me && victim === net.me.name) { state.score.them++; die(); }
      updateHud();
    }
  });
  net.on('closed', () => { $('netStat').textContent = 'انقطع الاتصال'; });
}

async function hostRoom() {
  if (!net) { net = new Net(); hookNet(); }
  else if (!net.__hooked) hookNet();
  const name = 'غرفة ' + (Math.floor(Math.random() * 90) + 10);
  try {
    await net.create(name);
    startMatch('solo');
    feed('فتحت غرفة — صاحبك هيشوفها في القائمة');
  } catch (e) { $('netStat').textContent = 'مش قادر أفتح غرفة'; }
}

async function joinRoom(code) {
  if (!net) { net = new Net(); hookNet(); }
  else if (!net.__hooked) hookNet();
  try {
    await net.join(code);
    startMatch('solo');
    feed('دخلت الغرفة');
  } catch (e) { $('netStat').textContent = 'مش قادر أدخل الغرفة'; }
}

boot().catch(e => {
  console.error(e);
  $('loadTxt').textContent = 'حصل خطأ في التحميل: ' + e.message;
});
