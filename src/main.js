// main.js — game loop, player, weapon, HUD wiring.
import * as THREE from 'three';
import { loadAssets, buildWorld, buildWarWorld, buildMapWorld, MAPS, SPAWNS, mapAssetLoaded, ensureMapAssets, prefetchMapFiles, cachedSpawn } from './world.js';
import { findBone, isMixamo, clipBelow } from './rig.js';
import { War, Tank, TANK } from './tanks.js';
import { Bots } from './bots.js';
import { Sfx } from './sfx.js';
import { Net } from './net.js';
import { Lan } from './rtc.js';
import { clone as skelClone } from 'three/addons/utils/SkeletonUtils.js';
import { attachRifle } from './rifle.js';
import { attachDeviceMotion } from './motion.js';

const $ = id => document.getElementById(id);
const W = () => WEAPONS[state.weapon];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const CFG = {
  eye: 1.68, eyeCrouch: 1.15, radius: 0.34,
  walk: 5.4, sprint: 8.2, crouchSpeed: 2.6,
  jump: 6.6, gravity: 22, coyote: 0.12, jumpBuf: 0.15,
  magSize: 30, reserve: 150, rpm: 750, damage: 26, headMul: 2.4,
  reloadTime: 2.50, matchTime: 300, scoreToWin: 30,
};

// near/far/minMul: damage falls off between near and far metres, down to minMul of the base.
// auto:false means one shot per press. zoom: scope field of view when aiming.
const WEAPONS = [
  { id:'mpx',    name:'RIFLE',  hands:true, glb:'mpx',       len:0.47, pos:[0.180,-0.225,-0.60], rot:[0, -Math.PI/2, 0], vs:0.74, dmg:24, rpm:750, mag:30, reserve:150, reload:2.50, kick:1.00, spread:0.0042, recoil:0.9,
    near:16, far:48, minMul:0.45, headMul:2.2, auto:true,  zoom:30, sfx:'smg' },
  { id:'p320',   name:'P320', glb:'p320',      len:0.30, pos:[0.170,-0.215,-0.46], rot:[0, -Math.PI/2, 0], dmg:32, rpm:430, mag:17, reserve:102, reload:1.55, kick:1.15, spread:0.0060, recoil:1.1, vs:0.62,
    near:12, far:40, minMul:0.50, headMul:2.6, auto:false, zoom:32, sfx:'pistol' },
  { id:'prec',   name:'M4',   hands:true, glb:'precision', len:0.62, pos:[0.168,-0.190,-0.52], rot:[0, -Math.PI/2, 0], vs:0.72, dmg:34, rpm:520, mag:20, reserve:120, reload:2.35, kick:1.25, spread:0.0035, recoil:1.2,
    near:35, far:95, minMul:0.55, headMul:2.4, auto:true,  zoom:26, sfx:'rifle' },
  // the sniper: one shot kills on a body hit, slow bolt, tiny spread, deep zoom
  { id:'sniper', name:'AWM',  glb:'sniper',    len:0.60, pos:[0.165,-0.135,-0.52], rot:[0, -Math.PI/2, 0], vs:1.15, dmg:135, rpm:46, mag:5, reserve:25, reload:3.10, kick:2.30, spread:0.0020, recoil:2.6,
    near:300, far:300, minMul:1.0, headMul:3.0, auto:false, zoom:13, sfx:'sniper' },
];
const STANCE = {
  stand:  { eye: 1.68, walk: 3.2, speed: 5.4, sprint: 8.6 },
  crouch: { eye: 1.15, walk: 1.7, speed: 2.6, sprint: 2.6 },
  prone:  { eye: 0.55, walk: 0.8, speed: 1.15, sprint: 1.15 },
};

const state = {
  phase: 'load', hp: 100, alive: true,
  score: { you: 0, them: 0 }, timeLeft: CFG.matchTime,
  ammo: WEAPONS[0].mag, reserve: WEAPONS[0].reserve, reloading: false,
  weapon: 0, stance: 'stand', raise: 0,
  kills: 0, deaths: 0, streak: 0, bestStreak: 0,
  online: null, paused: false,
  mode: 'yard',            // 'yard' = on foot, 'war' = Egypt vs Argentina in tanks
  map: 'yard',             // which of the MAPS is loaded
  inTank: false,
};

let renderer, scene, camera, world, assets, bots, sfx;
let LOWP = false;                 // weak-phone profile, decided once in boot
let worldGroup = null;            // every map lives in its own group so a mode change can swap it
let war = null;                   // the tank match (war mode only)
let playerTank = null;
let player, weaponRig, weaponScene, weaponCam, muzzle, tracerPool = [], clock, devMotion;
let weaponExposure = 0.55;   // viewmodel pass; the studio recipe at 1.25 blew the fabric to white
const keys = Object.create(null);
const colliders = [];
const ray = new THREE.Raycaster();
const downRay = new THREE.Raycaster();
downRay.far = 6;
let aimHeld = false;
let mouseDown = false, lastShot = 0, nextShotAt = 0, recoil = 0, recoilKick = 0, spread = 0, bobT = 0, shake = 0;
let HANDS = null;   // first-person hands transform, tuned in buildHands
let pickedMap = 'tokyo';   // the map the picker row names; Solo and Replay always start this one
let pointerLocked = false;
let net = null;
const remotes = new Map();   // peerId -> {group, mixer, pos, ry, hp, name}

const isTouch = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);

// The game lays out for the real viewport, in either orientation. Nothing is rotated: a phone
// held upright gets a portrait canvas at its own aspect ratio with a portrait HUD, and a phone
// held sideways gets exactly the landscape layout it always had. `rot` stays in the shape for
// the input mapping below, which is now a straight pass-through.
function viewport() {
  return { rot: false, w: innerWidth, h: innerHeight };
}   // peerId -> {group, mixer, pos, ry, hp, name}

// ------------------------------------------------------------------ boot
async function boot() {
  const Q = new URLSearchParams(location.search);
  const mobile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  // weak-phone profile (Galaxy S8 class): the hard constraint on this build. ?hq=1 / ?low=1 override it.
  const LOW = Q.has('hq') ? false : (Q.has('low') ? true : mobile);
  renderer = new THREE.WebGLRenderer({ canvas: $('c'), antialias: !LOW, powerPreference: 'high-performance' });
  // ?perf=1 exposes a read-only snapshot of what the frame actually costs. Used by the
  // measurement harness; it changes nothing about how the game draws.
  // ?perf=1 also exposes three throwaway render modes used to find what a map actually
  // spends its frame on: flat shading, no textures, or back to normal.
  if (new URLSearchParams(location.search).has('perf')) {
    window.__diag = (mode) => {
      let n = 0;
      const flat = new THREE.MeshBasicMaterial({ color: 0x8a8f98 });
      scene.traverse(o => {
        if (!o.isMesh || o.name === 'city-proxy') return;
        if (!o.userData.__om) o.userData.__om = o.material;
        if (mode === 'flat') { o.material = flat; n++; }
        else if (mode === 'notex') {
          const m = o.userData.__om;
          const mats = Array.isArray(m) ? m : [m];
          for (const mm of mats) { if (mm && mm.map) { mm.map = null; mm.needsUpdate = true; } }
          n++;
        } else if (mode === 'off') { o.material = o.userData.__om; n++; }
        else if (mode === 'half') { if (o.name !== 'city-proxy' && (n++ % 2)) o.visible = false; }
        else if (mode === 'lambert') {
          const m = o.userData.__om; const mats = Array.isArray(m) ? m : [m];
          const lm = mats.map(mm => {
            const l = new THREE.MeshLambertMaterial({ color: mm && mm.color ? mm.color : 0xffffff, map: mm && mm.map ? mm.map : null });
            return l;
          });
          o.material = Array.isArray(m) ? lm : lm[0]; n++;
        }
      });
      return n;
    };
    window.__diagRes = (k) => {
      renderer.setPixelRatio(k);
      const vp = viewport();
      renderer.setSize(vp.w, vp.h);
      return k;
    };
  }
  if (new URLSearchParams(location.search).has('perf')) {
    window.__perf = () => {
      const tex = new Set(); let texBytes = 0;
      scene.traverse(o => {
        const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
        for (const m of mats) for (const k in m) {
          const v = m[k];
          if (v && v.isTexture && !tex.has(v)) {
            tex.add(v);
            const im = v.image;
            if (im && im.width && im.height) texBytes += im.width * im.height * 4;
          }
        }
      });
      // the last render of the frame is the viewmodel pass, so take a fresh main-scene
      // sample: render once with autoReset off, read it, then hand the renderer back
      const auto = renderer.info.autoReset;
      renderer.info.autoReset = false;
      renderer.info.reset();
      renderer.render(scene, camera);
      const snap = { calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
      renderer.info.autoReset = auto;
      return {
        calls: snap.calls,
        tris: snap.tris,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        texMB: +(texBytes / 1048576).toFixed(1),
        colliders: (typeof colliders !== 'undefined' && colliders.length) || 0,
        map: state.map,
        player: player && player.pos ? [ +player.pos.x.toFixed(1), +player.pos.y.toFixed(1), +player.pos.z.toFixed(1) ] : null,
        camY: +camera.position.y.toFixed(1),
        camPos: [ +camera.position.x.toFixed(1), +camera.position.z.toFixed(1) ],
      };
    };
  }
  // 0.7 render scale on a phone: ~half the pixels of 1.0, upscaled by the browser
  renderer.setPixelRatio(Q.has('capture') ? 1 : (LOW ? 0.8 : Math.min(devicePixelRatio || 1, 1.5)));
  const vp0 = viewport();
  document.documentElement.classList.remove('rot');
  renderer.setSize(vp0.w, vp0.h);
  // Shadows were off on the phone path, which is the path Mahmoud actually plays: no contact
  // darkening under a single prop, so everything floated and the maps read as flat cardboard.
  // They are on for every path now; the low profile pays for it with a smaller shadow map and a
  // tighter shadow camera instead of no shadows at all.
  renderer.shadowMap.enabled = !Q.has('capture');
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
  LOWP = LOW;
  await loadWorld('yard');
  console.log('boot: world ok');

  sfx = new Sfx();
  buildWeapon();
  buildImpactFx();
  console.log('boot: weapon ok');
  bots = new Bots(scene, assets, colliders, { onKill: onBotKilled, onPlayerHit: onPlayerHit, sfx, count: LOW ? 3 : 5 });
  bots.mountGuns(() => gunModelForBot('mpx'));
  console.log('boot: bots ok');
  resetMatch();
  console.log('boot: match ok');
  wireUI();
  wireTouch();
  initCharPreview();
  console.log('boot: ui ok');
  state.phase = 'menu';
  $('loader').style.opacity = '0';
  setTimeout(() => $('loader').classList.add('hidden'), 420);
  $('menuBg').style.backgroundImage = "url('./assets/ui/menu-bg.jpg')";
  console.log('boot: rooms start');
  refreshRooms();
  console.log('boot: rooms called');
  clock = new THREE.Clock();
  addEventListener('resize', layout);
  addEventListener('orientationchange', () => setTimeout(layout, 120));
  // the phone's browser chrome slides away and back without a window resize on some builds, and
  // an orientation flip can land before the new size is reported: relayout on both, twice, so
  // the canvas is never left at the old size
  try { if (window.visualViewport) visualViewport.addEventListener('resize', layout); } catch (e) {}
  const relayout = () => { layout(); setTimeout(layout, 120); setTimeout(layout, 400); };
  addEventListener('orientationchange', relayout);
  try { if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', relayout); } catch (e) {}
  try { if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', () => setTimeout(layout, 150)); } catch (e) {}
  // offline shell: on a hotspot with no internet the guest must still load the game
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    // updateViaCache:'none' — never let the phone's HTTP cache hide a new sw.js,
    // otherwise a published build never reaches him.
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(r => { const u = () => r.update().catch(() => {}); setTimeout(u, 1500);
        addEventListener('visibilitychange', () => { if (!document.hidden) u(); }); })
      .catch(() => {});
    // an update can leave the page running one build's JS against another build's cache:
    // when the new worker takes over, reload once so everything on screen is one build
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      location.reload();
    });
    // background: cache the city maps after the menu is up, so offline still has every map
    navigator.serviceWorker.ready.then(() => {
      const go = () => setTimeout(() => { prefetchMapFiles(); }, 2500);
      if (navigator.serviceWorker.controller) go();
      else navigator.serviceWorker.addEventListener('controllerchange', go, { once: true });
    }).catch(() => {});
  }
  wireSettings();
  wireLan();
  layout();
  requestAnimationFrame(loop);

  const q = new URLSearchParams(location.search);
  if (q.has('auto')) {
    startMatch('solo', true, q.get('map') || undefined);
    if (q.has('pos')) {
      const [x, y, z, yaw, pitch] = q.get('pos').split(',').map(Number);
      player.pos.set(x, y, z); player.yaw = yaw; player.pitch = pitch || 0;
    }
  }
}

// ---------------------------------------------------------------- on-screen button layout
const BTN_IDS = ['btnFire', 'btnAim', 'btnReload', 'btnCrouch', 'btnProne', 'btnJump'];
const BTN_LABEL = { btnFire: 'ضرب', btnAim: 'سكوب', btnReload: 'تعبئة', btnCrouch: 'توطي', btnProne: 'نوم', btnJump: 'نطة' };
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
  // Saved settings can put a button anywhere, including off the screen: the live page had the aim
  // button 140 px wide with its bottom edge 4 px past the 390 px viewport. Every button is clamped
  // inside the app box with an 8 px margin, and the size is capped so one control cannot grow into
  // a different family from the rest.
  const M = 8;
  BTN_IDS.forEach(id => {
    const el = $(id); if (!el) return;
    const c = cfg[id] || def[id]; if (!c) return;
    const cap = id === 'btnAim' ? 96 : 120;
    const s = Math.round(Math.max(44, Math.min(c.s, cap, Math.min(w, h) - 2 * M)));
    const left = Math.max(M, Math.min(w - s - M, c.x / 100 * w - s / 2));
    const top = Math.max(M, Math.min(h - s - M, c.y / 100 * h - s / 2));
    el.style.right = 'auto'; el.style.bottom = 'auto';
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    el.style.width = s + 'px'; el.style.height = s + 'px';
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

// A slider drag fires an input event per pixel. Doing the full job on every one of them - a
// synchronous localStorage write plus a layout pass over six buttons - is what makes the panel
// feel like it has frozen on a phone. The layout now runs at most once a frame, and the write to
// storage happens once the finger has been still for a moment.
let cfgPersistT = 0, cfgPersistPending = false, cfgApplyRaf = 0;

function persistBtnCfg() {
  cfgPersistPending = false;
  try { localStorage.setItem('fpsBtnCfg', JSON.stringify(loadBtnCfg())); } catch (e) {}
}

function schedulePersist() {
  if (cfgPersistPending) { clearTimeout(cfgPersistT); }
  cfgPersistPending = true;
  cfgPersistT = setTimeout(persistBtnCfg, 160);
}

function scheduleCfgApply() {
  if (cfgApplyRaf) return;
  cfgApplyRaf = requestAnimationFrame(() => { cfgApplyRaf = 0; applyBtnCfg(); syncSettings(); });
}

function saveSettings(k, v) {
  const cfg = loadBtnCfg(), def = readDefaults();
  const c = Object.assign({}, cfg[selBtn] || def[selBtn]);
  c[k] = v; cfg[selBtn] = c;
  // the number next to the slider follows the finger immediately: it is two DOM writes, and a
  // readout that lags behind the drag is exactly what makes a panel feel stuck
  const lab = k === 's' ? 'setSizeV' : k === 'x' ? 'setXV' : 'setYV';
  const el = $(lab);
  if (el) el.textContent = (k === 's' ? Math.round(v) + 'px' : Math.round(v) + '%');
  scheduleCfgApply();
  schedulePersist();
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
  // While the panel is up, the six touch controls stop using backdrop-filter: each of them
  // re-blurs the live WebGL canvas behind it every frame, and with a panel over them the
  // compositor repaints that whole area. That blur is a per-frame cost with nothing to show
  // for it while the panel is open.
  document.body.classList.add('cfgOpen');
  $('settings').classList.remove('hidden');
}
function closeSettings() {
  $('settings').classList.add('hidden');
  document.body.classList.remove('cfgOpen');
  if (cfgPersistPending) { clearTimeout(cfgPersistT); persistBtnCfg(); }
}

/** out of the match and back to the menu — the way out he was missing */
// ------------------------------------------------------------------ character preview
// The player is first person, so his own body is never on screen while he plays. The menu
// shows it instead: the downloaded Velikan model on its own small canvas, slowly turning.
let pvState = null;
function initCharPreview() {
  const cv = document.getElementById('charPreview');
  const src = assets.gltf.hero;
  if (!cv || !src || pvState) return;
  let r;
  try { r = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true }); } catch (e) { return; }
  r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.15;
  const sc = new THREE.Scene();
  sc.add(new THREE.HemisphereLight(0xcfdcf0, 0x1b1f26, 1.05));
  const key = new THREE.DirectionalLight(0xfff2df, 1.9); key.position.set(1.6, 3.2, 2.4); sc.add(key);
  const rim = new THREE.DirectionalLight(0x6f9fe0, 1.15); rim.position.set(-2.4, 1.8, -2.0); sc.add(rim);
  const model = skelClone(src.scene);
  // The delivered hero model ships a multicoloured kit: pink, green, yellow and blue armour
  // plates. The menu shows one soldier, so every mesh gets a clone of its own material with the
  // colour map dropped and a single military palette applied. Shape, pose and position unchanged.
  const pal = [0x4a5140, 0x6b6a52, 0x3a3d3a, 0x55584a, 0x2f3230, 0x60634f];
  let pk = 0;
  model.traverse(o => {
    if (!o.isMesh) return;
    o.frustumCulled = false; o.castShadow = false; o.receiveShadow = false;
    const one = mat => {
      const mm = mat.clone();
      mm.map = null; mm.color = new THREE.Color(pal[pk++ % pal.length]);
      mm.roughness = 0.92; mm.metalness = 0.06;
      if (mm.emissive) mm.emissive.setHex(0x000000);
      mm.needsUpdate = true;
      return mm;
    };
    o.material = Array.isArray(o.material) ? o.material.map(one) : one(o.material);
  });
  model.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(model);
  const sz = b.getSize(new THREE.Vector3());
  model.scale.setScalar(1.85 / Math.max(sz.y, 0.001));
  const b2 = new THREE.Box3().setFromObject(model);
  model.position.set(-(b2.min.x + b2.max.x) / 2, -b2.min.y, -(b2.min.z + b2.max.z) / 2);
  const pivot = new THREE.Group();
  pivot.add(model);
  sc.add(pivot);
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 40);
  cam.position.set(0, 1.35, 4.6); cam.lookAt(0, 0.92, 0);
  pvState = { r, sc, cam, pivot };
  const fit = () => {
    const w = cv.clientWidth || 132, h = cv.clientHeight || 330;
    r.setSize(w, h, false);
    cam.aspect = w / h; cam.updateProjectionMatrix();
  };
  fit();
  window.addEventListener('resize', fit);
  const loop = () => {
    if (!pvState) return;
    requestAnimationFrame(loop);
    const menu = document.getElementById('menu');
    if (!menu || menu.classList.contains('hidden')) return;
    pivot.rotation.y += 0.008;
    r.render(sc, cam);
  };
  requestAnimationFrame(loop);
}

function exitToMenu() {
  closeSettings();
  showMic(false);
  stopMic();
  state.paused = false;
  state.phase = 'menu';
  document.exitPointerLock && document.exitPointerLock();
  $('endScreen').classList.add('hidden');
  $('hud').classList.add('hidden');
  $('menu').classList.remove('hidden');
  $('btnSolo').textContent = 'ابدأ اللعب';
  $('btnSolo').onclick = () => startMatch('solo');
}

function wireSettings() {
  applyBtnCfg();
  $('setSize').oninput = e => saveSettings('s', Number(e.target.value));
  $('setX').oninput = e => saveSettings('x', Number(e.target.value));
  $('setY').oninput = e => saveSettings('y', Number(e.target.value));
  $('setReset').onclick = () => {
    const cfg = loadBtnCfg(); delete cfg[selBtn];
    scheduleCfgApply();
    schedulePersist();
  };
  $('setDone').onclick = closeSettings;
  $('setClose').onclick = closeSettings;
  $('setExit').onclick = () => exitToMenu();
  // keep panel touches inside the panel: the canvas look-drag must not steal a slider
  ['pointerdown','pointermove','pointerup','touchstart','touchmove'].forEach(ev =>
    $('settings').addEventListener(ev, e => e.stopPropagation(), { passive: true }));
}


// ---------------------------------------------------------------- voice chat
// The mic rides the same WebRTC peer connection the hotspot game data uses: no server, no
// extra library. One button, the same behaviour in every multiplayer room.
let micStream = null, micLive = false;

function showMic(on) { const w = $('micWrap'); if (w) w.classList.toggle('hidden', !on); }

function setMicUI(state, msg) {
  const b = $('btnMic'), t = $('micStat');
  if (b) { b.classList.toggle('live', state === 'live'); b.classList.toggle('muted', state === 'muted'); }
  if (t) { t.textContent = msg; t.classList.toggle('live', state === 'live'); t.classList.toggle('warn', state === 'err'); }
}

function stopMic() {
  if (micStream) { try { micStream.getTracks().forEach(t => t.stop()); } catch (e) {} micStream = null; }
  if (lan) lan.muteMic(true);
  micLive = false;
}

/** the mic is offered wherever there is a live multiplayer connection */
function micAvailable() {
  if (lan && lan.pc) return 'lan';
  if (net && net.ws && net.ws.readyState === 1) return 'server';
  return null;
}

function updateMic() {
  const where = micAvailable();
  showMic(!!where && state.phase === 'play');
  if (!where) return;
  if (where === 'lan') setMicUI(micLive ? 'live' : 'muted', micLive ? 'المايك شغال' : 'المايك مقفول');
  else setMicUI('muted', 'الصوت في غرفة الهوت سبوت');
}

async function toggleMic() {
  const where = micAvailable();
  if (!where) { setMicUI('err', 'المايك في الغرفة لما تكون متصل بلاعب'); return; }
  if (where !== 'lan') { setMicUI('err', 'الصوت بيشتغل في غرفة الهوت سبوت'); return; }
  if (micLive) { micLive = false; lan.muteMic(true); setMicUI('muted', 'المايك مقفول'); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setMicUI('err', 'المتصفح مش بيسمح بالمايك هنا'); return;
  }
  setMicUI('muted', 'بنطلب صلاحية المايك…');
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    const track = micStream.getAudioTracks()[0];
    if (!track) throw new Error('no-track');
    await lan.setMic(track);
    track.onended = () => { micLive = false; setMicUI('muted', 'المايك مقفول'); };
    micLive = true;
    setMicUI('live', 'المايك شغال');
    feed('المايك شغال — صاحبك هيسمعك');
  } catch (e) {
    micLive = false;
    const n = (e && (e.name || e.message)) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') {
      setMicUI('err', 'المتصفح رفض المايك — افتح الصلاحية وجرب تاني');
      feed('المايك محتاج صلاحية من المتصفح: دوس على علامة القفل جنب اللينك واسمح بالمايك');
    } else if (n === 'NotFoundError' || n === 'DevicesNotFoundError') {
      setMicUI('err', 'مفيش مايك في الجهاز');
    } else if (n === 'NotReadableError' || n === 'TrackStartError') {
      setMicUI('err', 'المايك مشغول بتطبيق تاني');
    } else if (n === 'no-audio-line') {
      setMicUI('err', 'الاتصال مش حامل خط صوت — اعمل غرفة جديدة');
    } else {
      setMicUI('err', 'المايك مش شغال');
    }
    stopMic();
  }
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
      // a LAN room has no server to announce the room's map, so the host says it here
      setTimeout(() => { try { if (state.map) net.sendEvent('MAP|' + state.map); } catch (e) {} }, 350);
      setTimeout(maybeDuel, 900);
      const all = [...net.players.values()];
      shim.send(JSON.stringify({ t: 'welcome', you: { id: 'j1', name: m.name || 'لاعب' }, players: all }));
      net.handle(JSON.stringify({ t: 'welcome', you: net.me, players: all }));
    } else if (m.t === 'say' && typeof m.text === 'string') {
      // On the online server a 'say' is turned into a 'system' broadcast; a LAN room has no
      // server, so that translation happens here or the events are silently dropped.
      const payload = m.text.startsWith('@fps|') ? m.text.slice(5) : m.text;
      const who = lanRole === 'host' ? (m.name || 'لاعب') : 'صاحب الهوت سبوت';
      net.handle(JSON.stringify({ t: 'system', text: who + ' @fps|' + payload }));
    } else {
      if (m.t === 'pos' && !m.id) m.id = lanRole === 'host' ? 'j1' : 'h1';
      net.handle(JSON.stringify(m));
    }
  };
  dc.onclose = () => lanStat('انقطع الاتصال');
  // the friend's voice, straight from the same connection
  lan.onstream = st => { const a = $('peerAudio'); if (a) { a.srcObject = st; a.play().catch(() => {}); } };
  if (lan.remoteStream) lan.onstream(lan.remoteStream);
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
    updateMic();
    setMicUI('muted', 'المايك مقفول — دوس عشان تتكلم');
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
  document.documentElement.classList.remove('rot');
  if (renderer) renderer.setSize(vp.w, vp.h);
  if (camera) { camera.aspect = vp.w / vp.h; camera.fov = 74; camera.updateProjectionMatrix(); }
  if (weaponCam) { weaponCam.aspect = vp.w / vp.h; weaponCam.updateProjectionMatrix(); }
  if (weaponRig && weaponRig.userData.rifle && weaponRig.userData.rifle.setAspect && camera)
    weaponRig.userData.rifle.setAspect(camera.aspect);
  // the on-screen controls are clamped into the app box, so they have to be re-clamped on every
  // relayout, not only when a match starts: an orientation change mid-match used to leave the aim
  // button at its portrait position, off the landscape screen. Re-run now, next frame, and again
  // after the browser has settled, because the app box is not always final on the first pass.
  const clampButtons = () => {
    try { applyBtnCfg(); } catch (e) {}
    requestAnimationFrame(() => { try { applyBtnCfg(); } catch (e) {} });
    setTimeout(() => { try { applyBtnCfg(); } catch (e) {} }, 180);
  };
  clampButtons();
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
  const want = () => { try { return screen.orientation && /^landscape/.test(screen.orientation.type); } catch (e) { return false; } };
  try {
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) {
      const p = el.requestFullscreen({ navigationUI: 'hide' });
      if (p && p.then) p.then(lockLandscape).catch(lockLandscape); else lockLandscape();
    } else lockLandscape();
  } catch (e) { lockLandscape(); }
  // The lock is only granted from a user gesture and only once fullscreen is real, and some
  // phones refuse the first attempt. Keep asking on the next few taps until the screen
  // reports landscape; each attempt is silent and harmless.
  if (!want() && !enterImmersive.__retry) {
    enterImmersive.__retry = 0;
    const again = () => {
      enterImmersive.__retry++;
      if (!document.fullscreenElement) { try { const p = document.documentElement.requestFullscreen({ navigationUI: 'hide' }); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
      lockLandscape();
      setTimeout(layout, 260);
      if (want() || enterImmersive.__retry > 6) {
        removeEventListener('touchend', again); removeEventListener('click', again);
      }
    };
    addEventListener('touchend', again); addEventListener('click', again);
  }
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

// viewmodel hands (Robin Lamb CC0 rifle+hands): parked OFF until it passes the look test
const FP_HANDS = false;

// The held weapon sits in the lower right of the frame, in the right hand, with the muzzle
// pointing away into the screen so the barrel recedes toward the centre of the view. Pulled
// back and down so the forearm does not eat half the screen. No roll on the rig.
function placeRifleForward(vm) {
  if (vm.parent) vm.parent.rotation.z = 0;
  // The barrel was measured hanging 19 deg below the eye line, which is what read as aiming at
  // the floor. Pitching the rig up 0.26 rad (14.9 deg of barrel elevation) puts the barrel line
  // through the crosshair while the body stays where the user drew it.
  // the viewmodel is placed by its own authored eye in src/rifle.js; this only records home

  vm.userData.home = { p: vm.position.clone(), r: vm.rotation.clone() };
}

/** Where the barrel actually ends: the forward-most point of the gun geometry, measured in the
 *  rig's own space, so the flash cannot drift off the barrel again. The sleeve and the glove are
 *  left out of it; the barrel axis is the viewmodel's own +Z turned into the rig. */
function measureMuzzle(vm, rig) {
  const dir = new THREE.Vector3(0, 0, 1).applyQuaternion(vm.quaternion).normalize();
  vm.updateMatrixWorld(true); rig.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(rig.matrixWorld).invert();
  const M = new THREE.Matrix4(), v = new THREE.Vector3();
  let best = -Infinity; const pts = [];
  vm.traverse(n => {
    if (!n.isMesh || !n.geometry || !n.geometry.attributes.position) return;
    const mn = (n.material && n.material.name) || '';
    if (/sleeve|glove|crosshair/i.test(mn)) return;
    const pos = n.geometry.attributes.position;
    M.multiplyMatrices(inv, n.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      if (n.isSkinnedMesh && n.applyBoneTransform) n.applyBoneTransform(i, v);
      v.applyMatrix4(M);
      const d = v.dot(dir);
      if (d > best) best = d;
      pts.push(v.x, v.y, v.z, d);
    }
  });
  if (!pts.length) return null;
  // the muzzle face: everything sitting in the last 2 cm of the barrel
  let sx = 0, sy = 0, sz = 0, c = 0;
  for (let i = 0; i < pts.length; i += 4) {
    if (pts[i + 3] > best - 0.02) { sx += pts[i]; sy += pts[i + 1]; sz += pts[i + 2]; c++; }
  }
  return { p: new THREE.Vector3(sx / c, sy / c, sz / c), dir };
}

function buildWeapon() {
  devMotion = attachDeviceMotion();
  weaponRig = new THREE.Group();
  weaponScene = new THREE.Scene();
  const vpw = viewport();
  // the viewmodel pass has its own near plane, well in front of the main camera's: everything
  // nearer than this is clipped, which is what removes the open cut rim of the sleeves instead of
  // pushing the whole assembly forward to hide it. The wrist and the glove sit past it.
  weaponCam = new THREE.PerspectiveCamera(44, vpw.w / vpw.h, 0.55, 8);
  weaponScene.add(weaponCam);
  // Viewmodel lighting: the studio recipe the user specified, and nothing else. Physical
  // intensities (r155+ units), no shadow maps, exposure 1.25 on the weapon pass only.
  if ('useLegacyLights' in renderer) renderer.useLegacyLights = false;
  weaponScene.add(new THREE.HemisphereLight(0xfff3e4, 0x5a6470, 2.6));
  const wKey = new THREE.DirectionalLight(0xffeedd, 3.0); wKey.position.set(0.6, 1.4, 0.8); weaponScene.add(wKey);
  const wFill = new THREE.DirectionalLight(0xbcd3ff, 0.9); wFill.position.set(-1.2, 0.6, 0.4); weaponScene.add(wFill);
  // the rim picks out the receiver underside and the sleeve edge
  const wRim = new THREE.DirectionalLight(0xffd9b0, 1.0); wRim.position.set(0.2, -0.8, -0.6); weaponScene.add(wRim);
  for (const l of [wKey, wFill, wRim]) { l.target.position.set(0, 0, 0); weaponScene.add(l.target); }
  weaponCam.add(weaponRig);

  // one holder per weapon; only the equipped one is visible
  const holders = [];
  const fpSrc = assets.gltf.fpRifle;      // CC0 viewmodel: a rifle with both hands already gripping it
  // the downloaded low-poly weapons pack carries 30 guns as separate nodes; each slot picks
  // the closest one instead of shipping a separate glb per weapon
  const PACK = { mpx: 'ThirdPersonMiniUzi', p320: 'ThirdPersonG18', prec: 'ThirdPersonM4A1', sniper: 'ThirdPersonAWP' };
  const packGun = (id) => {
    const pack = assets.gltf.weaponsPack;
    if (!pack || !PACK[id]) return null;
    let found = null;
    pack.scene.traverse(n => { if (!found && n.name === PACK[id]) found = n; });
    if (!found) return null;
    const g = new THREE.Group();
    g.add(found.clone(true));
    return g;
  };
  WEAPONS.forEach((w, i) => {
    const src = (w.hands && FP_HANDS && fpSrc) ? fpSrc : assets.gltf[w.glb];
    const fromPack = packGun(w.id);
    if (!fromPack && !src) { holders.push(null); return; }
    const gun = fromPack || skelClone(src.scene);
    gun.traverse(n => { if (n.isMesh) { n.castShadow = false; n.receiveShadow = false; n.renderOrder = 10; n.material = n.material.clone(); n.material.depthTest = true;
      // the CC0 viewmodel ships as raw metal: with no environment map it renders black in game
      if (w.hands && FP_HANDS && n.material.metalness !== undefined) { n.material.metalness = Math.min(n.material.metalness, 0.25); n.material.roughness = Math.max(n.material.roughness || 0.5, 0.55); n.material.needsUpdate = true; } } });
    // measure the model before it is parented, so the numbers are the model's own
    gun.updateMatrixWorld(true);
    const b0 = new THREE.Box3().setFromObject(gun);
    if (w.hands && FP_HANDS) {
      // the viewmodel is authored barrel-first on -Z with the hands at the back, so it needs
      // no turning: park it so the hands sit low-right and the muzzle runs away from the eye
      // numbers from the projected-bbox fit: the model fills the lower right and runs off the
      // bottom edge, muzzle away from the eye (see NOTES-tanks-maps.md)
      gun.rotation.set(0, 0.55, 0);
      gun.scale.setScalar(0.055);
      gun.position.set(0.16, -0.04, 0.06);
    } else {
      // normalise: centre the model and scale its longest axis to the weapon's length
      const sz = b0.getSize(new THREE.Vector3());
      const k = (w.len * (w.vs || 1)) / Math.max(sz.x, sz.y, sz.z);
      gun.scale.setScalar(k);
      const c = b0.getCenter(new THREE.Vector3()).multiplyScalar(k);
      gun.position.set(-c.x, -c.y, -c.z);
    }
    const holder = new THREE.Group();
    holder.add(gun);
    holder.position.set(w.pos[0], w.pos[1], w.pos[2]);
    const r = w.rot || [0, 0, 0];
    holder.rotation.set(0.025 + r[0], -0.085 + r[1], 0.02 + r[2]);   // barrel toward -Z (models are authored barrel-first on -Z)
    if (w.hands && FP_HANDS) holder.userData.fpHands = true;
    holder.visible = i === 0;
    weaponRig.add(holder);
    holders.push(holder);
  });
  weaponRig.userData.holders = holders;
  const rifleVm = attachRifle({
    rig: weaponRig, scene: weaponScene, assets, holders, skelClone,
    debug: new URLSearchParams(location.search).has('rifledbg'),
  });
  if (rifleVm) {
    weaponRig.userData.rifle = rifleVm;
    placeRifleForward(rifleVm.group);
    if (rifleVm.setAspect && camera) rifleVm.setAspect(camera.aspect);
    const mz = measureMuzzle(rifleVm.group, weaponRig);
    if (mz) weaponRig.userData.muzzle = mz;
    // the viewmodel is parsed in its own loader, so it is not in the scene yet when the muzzle is
    // first measured: measure again once its parse lands, or the flash sits at the rig origin
    const waitVm = setInterval(() => {
      if (!rifleVm.ready) return;
      clearInterval(waitVm);
      placeRifleForward(rifleVm.group);
      if (rifleVm.setAspect && camera) rifleVm.setAspect(camera.aspect);
      const m2 = measureMuzzle(rifleVm.group, weaponRig);
      if (m2) weaponRig.userData.muzzle = m2;
    }, 100);
    if (new URLSearchParams(location.search).has('rifletune')) {
      window.__wexp = v => { weaponExposure = v; };
      window.__envI = v => { if ('environmentIntensity' in weaponScene) weaponScene.environmentIntensity = v; };
    }
  }

  // muzzle flash sprite from the Kenney particle pack
  const flashTex = new THREE.TextureLoader().load('./assets/ui/particles/flare_01.png');
  if (assets && assets.tex) assets.tex.flare = flashTex;   // impacts reuse the same downloaded sprite
  // dust_01.png is flare_01.png with its glow converted to alpha, so a puff reads as dust instead of a black card
  const dustTex = new THREE.TextureLoader().load('./assets/ui/particles/dust_01.png');
  if (assets && assets.tex) assets.tex.dust = dustTex;
  const markTex = new THREE.TextureLoader().load('./assets/ui/particles/hitmark_01.png');
  const holeTex = new THREE.TextureLoader().load('./assets/ui/particles/hole_01.png');
  const splashTex = new THREE.TextureLoader().load('./assets/ui/particles/splash_ring.png');
  if (assets && assets.tex) { assets.tex.hitmark = markTex; assets.tex.hole = holeTex; assets.tex.splash = splashTex; }
  const mat = new THREE.SpriteMaterial({ map: flashTex, color: 0xffd9a0, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, depthTest: false, opacity: 0 });
  muzzle = new THREE.Sprite(mat);
  muzzle.scale.setScalar(0.14);
  weaponRig.add(muzzle);
  // a second, wider sprite at right angles: reads as a star instead of a blob
  const mat2 = new THREE.SpriteMaterial({ map: flashTex, color: 0xfff0c8, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, depthTest: false, opacity: 0 });
  const flash2 = new THREE.Sprite(mat2);
  flash2.scale.setScalar(0.2);
  weaponRig.add(flash2);
  weaponRig.userData.flash2 = flash2;
  const flashLight = new THREE.PointLight(0xffc070, 0, 9, 2);
  weaponRig.add(flashLight);
  weaponRig.userData.flashLight = flashLight;
  if (weaponRig.userData.rifle) {
    flash2.position.copy(muzzle.position);
    flashLight.position.copy(muzzle.position);
  }

  // first-person hands: the CC0 FPS arms rig, posed on the grip and the handguard
  buildHands();

  applyWeaponBase(state.weapon || 0);
  $('wname').textContent = W().name;
}

// ---------------------------------------------------------------- first-person hands
// One downloaded CC0 rig (OpenGameArt "fps arms"), posed once and parented under the weapon
// rig, so the hands move, sway and kick with the gun instead of floating beside it.
// the arms rig is posed on the weapon: the group transform puts the two hands at the
// handguard and the grip, and the two upper-arm bones swing them forward and inward
const HANDS_ENABLED = false;   // the bare-arm rig stays out; the viewmodel arms below are a different build
const FP_ARMS = false;         // the SWAT character is not a viewmodel (its hands sit against the chest)
let fpArms = null, fpMixer = null, fpHandR = null, fpHandL = null;
const HANDS_POSE = { upper_armR: [-15, 0, -8], upper_armL: [-15, 0, -28] };

function buildHands() {
  if (!HANDS_ENABLED) return;
  const src = assets && assets.gltf && (assets.gltf.arms2 || assets.gltf.arms);
  if (!src) return;
  const H = HANDS || { s: 0.05, p: [0.17, -0.06, -0.46], r: [0, Math.PI, 0] };
  HANDS = H;
  const g = src.scene;   // a cloned skinned mesh keeps the old skeleton and collapses
  const mat = new THREE.MeshStandardMaterial({
    map: (assets.tex && (assets.tex.arms2D || assets.tex.armsD)) || null,
    roughness: 0.62, metalness: 0.02, color: 0xffffff, side: THREE.DoubleSide,
  });
  g.traverse(n => {
    if (n.isMesh) { n.material = mat; n.frustumCulled = false; n.renderOrder = 11; n.castShadow = false; n.receiveShadow = false; }
  });
  g.scale.setScalar(H.s);
  g.position.set(H.p[0], H.p[1], H.p[2]);
  g.rotation.set(H.r[0], H.r[1], H.r[2]);
  // swing the upper arms forward/inward so the hands close on the weapon
  const q = new THREE.Quaternion();
  for (const [bone, r] of Object.entries(HANDS_POSE)) {
    const b = g.getObjectByName(bone); if (!b) continue;
    if (r[0]) { q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), r[0] * Math.PI / 180); b.quaternion.premultiply(q); }
    if (r[1]) { q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r[1] * Math.PI / 180); b.quaternion.premultiply(q); }
    if (r[2]) { q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), r[2] * Math.PI / 180); b.quaternion.premultiply(q); }
  }
  weaponRig.add(g);
  weaponRig.userData.hands = g;
}

// Put the two hands exactly on the weapon: the right hand on the grip, the left on the
// handguard. Solves the group transform from the bone rest positions, so it is not eyeballed.
/** First-person arms: the SWAT character (Quaternius, CC0, already in the build) posed by its own
 *  gun-hold clip, so the hands grip by construction instead of being posed by us. Only the arms are
 *  in frame: the body sits behind the camera, which is why nothing of the torso or head is visible. */
function buildFpArms() {
  const src = assets.gltf.swat;
  if (!src || !FP_ARMS) return;
  const root = skelClone(src.scene);
  root.traverse(o => {
    if (o.isMesh) {
      o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; o.renderOrder = 9;
      if (o.material) { o.material = o.material.clone(); o.material.depthTest = true; o.material.envMapIntensity = 1.6; }
    }
  });
  fpMixer = new THREE.AnimationMixer(root);
  const clip = src.animations.find(a => /idle_gun/i.test(a.name)) || src.animations.find(a => /idle/i.test(a.name));
  if (clip) { const a = fpMixer.clipAction(clip); a.play(); }
  fpMixer.update(0.1);
  root.updateMatrixWorld(true);
  fpHandR = findBone(root, 'handR');
  fpHandL = findBone(root, 'handL');
  const g = new THREE.Group();
  g.add(root);
  g.scale.setScalar(0.92);
  g.position.set(0, -1.28, 0.30);     // shoulders just behind and below the camera: arms reach into frame
  weaponRig.add(g);
  fpArms = g;
  fpArms.userData.root = root;
  return g;
}

/** line the right hand up with the weapon's grip; called whenever the weapon changes */
function alignFpArms() {
  if (!fpArms || !fpHandR) return;
  const target = new THREE.Vector3(0.115, -0.235, -0.40);
  fpArms.updateMatrixWorld(true);
  const hand = fpHandR.getWorldPosition(new THREE.Vector3());
  fpArms.position.sub(hand.sub(target));
  fpArms.updateMatrixWorld(true);
}

function fitHands(gripZ = 0.10, guardZ = -0.20) {
  const g = weaponRig && weaponRig.userData.hands;
  const h = weaponRig && weaponRig.userData.holder;
  if (!g || !h) return null;
  const R = g.getObjectByName('handR'), L = g.getObjectByName('handL');
  if (!R || !L) return null;
  weaponRig.updateMatrixWorld(true);
  const grip = h.localToWorld(new THREE.Vector3(0.0, -0.030, gripZ));
  const guard = h.localToWorld(new THREE.Vector3(0.0, -0.020, guardZ));
  // hand bones in the model's own space (the group is reset to identity first)
  const saved = { p: g.position.clone(), r: g.rotation.clone(), s: g.scale.x };
  g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); g.scale.setScalar(1);
  weaponRig.updateMatrixWorld(true);
  const rw = new THREE.Vector3(), lw = new THREE.Vector3();
  R.getWorldPosition(rw); L.getWorldPosition(lw);
  const rigInv = new THREE.Matrix4().copy(weaponRig.matrixWorld).invert();
  rw.applyMatrix4(rigInv); lw.applyMatrix4(rigInv);      // rig space, same frame as the holder
  const spanLocal = new THREE.Vector3().subVectors(lw, rw);
  const spanTarget = new THREE.Vector3().subVectors(guard, grip);
  const s = spanTarget.length() / Math.max(0.0001, spanLocal.length());
  const angLocal = Math.atan2(spanLocal.x, spanLocal.z);
  const angTarget = Math.atan2(spanTarget.x, spanTarget.z);
  const ry = angTarget - angLocal;
  const mid = new THREE.Vector3().addVectors(rw, lw).multiplyScalar(0.5);
  const midTarget = new THREE.Vector3().addVectors(grip, guard).multiplyScalar(0.5);
  const rot = new THREE.Matrix4().makeRotationY(ry);
  const pos = midTarget.clone().sub(mid.applyMatrix4(rot).multiplyScalar(s));
  g.scale.setScalar(s); g.position.copy(pos); g.rotation.set(0, ry, 0);
  g.position.set(saved.p.x, saved.p.y, saved.p.z);
  g.position.copy(pos);
  HANDS = { s, p: [pos.x, pos.y, pos.z], r: [0, ry, 0] };
  return { s: +s.toFixed(4), ry: +ry.toFixed(3), pos: [+pos.x.toFixed(3), +pos.y.toFixed(3), +pos.z.toFixed(3)], grip: grip.toArray().map(v=>+v.toFixed(3)), guard: guard.toArray().map(v=>+v.toFixed(3)) };
}

function setHands(s, px, py, pz, rx, ry, rz) {
  const g = weaponRig && weaponRig.userData.hands; if (!g) return false;
  g.scale.setScalar(s); g.position.set(px, py, pz); g.rotation.set(rx, ry, rz);
  return true;
}

/** point the rig at weapon i: rest pose, muzzle position, flash light */
function applyWeaponBase(i) {
  if (fpArms) setTimeout(alignFpArms, 0);
  const w = WEAPONS[i], h = weaponRig.userData.holders[i];
  if (!h) return;
  weaponRig.userData.holder = h;
  weaponRig.userData.base = new THREE.Vector3(w.pos[0], w.pos[1], w.pos[2]);
  const r = w.rot || [0, 0, 0];
  weaponRig.userData.baseRot = new THREE.Euler(0.025 + r[0], -0.085 + r[1], 0.02 + r[2]);
  if (muzzle) muzzle.position.set(w.pos[0] + 0.004, w.pos[1] + 0.035, w.pos[2] - w.len * 0.62);
  const mzp = weaponRig.userData.muzzle;
  if (mzp && muzzle) muzzle.position.copy(mzp.p);   // the rifle's own muzzle, measured off the rig
  const fl = weaponRig.userData.flashLight;
  if (fl && muzzle) fl.position.copy(muzzle.position);
}

function switchWeapon(i) {
  if (state.mode === 'war') return;
  if (i === state.weapon || state.reloading || !state.alive || !WEAPONS[i]) return;
  if (!state.mags) state.mags = WEAPONS.map(w => ({ mag: w.mag, res: w.reserve }));
  state.mags[state.weapon] = { mag: state.ammo, res: state.reserve };
  state.weapon = i;
  state.ammo = state.mags[i].mag; state.reserve = state.mags[i].res;
  nextShotAt = 0;
  const onlyRifle = !!(weaponRig.userData && weaponRig.userData.rifle);
  weaponRig.userData.holders.forEach((h, k) => { if (h) h.visible = !onlyRifle && k === i; });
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

// ---------------------------------------------------------------- bullet impacts
// A ground splash where the round lands: a dust puff and a handful of chips that bounce once,
// or a short spray of sparks on metal. Every sprite and every chip is created once and reused,
// so a firefight allocates nothing and a phone does not stutter while the collector catches up.
const IMP_N = 16, DEB_N = 64, DEC_N = 14, FL_N = 12, SPL_N = 14;
const impPool = [];
let impNext = 0, debris = null, debPos = null, debCol = null, debVel = null, debLife = null, debNext = 0;
const decPool = []; let decNext = 0;
const flPool = []; let flNext = 0;   // a short bright core: what makes a hit read at a glance
const splPool = []; let splNext = 0; // a ring running out over the wet ground: what a round in water looks like
const _zAxis = new THREE.Vector3(0, 0, 1);
const IMP_COL = { dust: 0xe8ddc2, spark: 0xffc46a, blood: 0x9c1414 };
const _in = new THREE.Vector3();

function buildImpactFx() {
  const texDust = (assets.tex && assets.tex.dust) || null;
  const texFlare = (assets.tex && assets.tex.flare) || null;
  const texHole = (assets.tex && assets.tex.hole) || null;
  const quad = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < IMP_N; i++) {
    const matDust = new THREE.MeshBasicMaterial({
      map: texDust, color: 0xfff0d4, transparent: true, opacity: 0,
      depthWrite: false, depthTest: false, fog: false, blending: THREE.AdditiveBlending,
    });
    const matSpark = new THREE.MeshBasicMaterial({
      map: texFlare, color: 0xffc46a, transparent: true, opacity: 0,
      depthWrite: false, depthTest: false, fog: false, blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(quad, matDust);
    mesh.visible = false; mesh.renderOrder = 6; mesh.frustumCulled = false;
    scene.add(mesh);
    impPool.push({ mesh, mat: matDust, matDust, matSpark, t: 1, life: 0.4, s0: 0.2, grow: 2 });
  }
  debPos = new Float32Array(DEB_N * 3);
  debCol = new Float32Array(DEB_N * 3);
  debVel = new Float32Array(DEB_N * 3);
  debLife = new Float32Array(DEB_N);
  for (let i = 0; i < DEB_N; i++) debPos[i * 3 + 1] = -999;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(debPos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(debCol, 3));
  // chips and droplets are drawn with the flare sprite, not as bare points: an untextured point
  // renders as a hard square on a phone and reads as a bug, not as debris.
  debris = new THREE.Points(geo, new THREE.PointsMaterial({
    size: 0.05, sizeAttenuation: true, vertexColors: true, transparent: true, opacity: 1, depthWrite: false,
    map: texFlare, alphaTest: 0.02, blending: THREE.AdditiveBlending,
  }));
  debris.frustumCulled = false; debris.renderOrder = 6;
  scene.add(debris);
  // the impact core: a tight additive flare, gone in about a tenth of a second
  for (let i = 0; i < FL_N; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: texFlare, color: 0xffe2b4, transparent: true, opacity: 0,
      depthWrite: false, depthTest: false, fog: false, blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(quad, mat);
    mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 7;
    scene.add(mesh);
    flPool.push({ mesh, mat, t: 1, life: 0.14 });
  }
  // Water takes a round differently from a wall: a ring runs out across the wet surface and the
  // water it throws comes straight back up. No mark is left, because water closes over.
  const texRing = (assets.tex && assets.tex.splash) || null;
  for (let i = 0; i < SPL_N; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: texRing, color: 0xcfe6ff, transparent: true, opacity: 0,
      depthWrite: false, depthTest: false, fog: false, blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 5;
    scene.add(mesh);
    splPool.push({ mesh, mat, t: 1, life: 0.55, s0: 0.14, grow: 1.55 });
  }
  // the mark a round leaves: a dark hole with a chipped light rim. It is what still reads at 6-8 m,
  // where a puff is only a few pixels, so it is drawn a little larger than life on purpose.
  const mq = new THREE.PlaneGeometry(1, 1);
  for (let i = 0; i < DEC_N; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: texHole, color: 0xffffff, transparent: true, opacity: 0,
      depthWrite: false, depthTest: false, fog: false,
    });
    const mesh = new THREE.Mesh(mq, mat);
    mesh.visible = false; mesh.frustumCulled = false; mesh.renderOrder = 4;
    scene.add(mesh);
    decPool.push({ mesh, mat, op: 1.0, t: 1, life: 9 });
  }
}

/** Which surface the round landed on. The ground normal is the reliable tell: a wet street
 *  takes a round as water, a wall takes it as a hole. */
function surfaceKind(normal, obj) {
  if (normal && normal.y > 0.72) return 'water';
  return impactKindFor(obj);
}

/** metal throws sparks, everything else throws dust: read from the surface that was hit */
function impactKindFor(obj) {
  const mn = ((obj && obj.material && obj.material.name) || '') + ' ' + ((obj && obj.name) || '');
  return /container|metal|steel|barrel|pipe|lamp|gate|tank|car|iron/i.test(mn) ? 'spark' : 'dust';
}

function emitChip(at, n, metal, water) {
  const i = debNext; debNext = (debNext + 1) % DEB_N;
  const k = i * 3;
  debPos[k] = at.x + n.x * 0.03; debPos[k + 1] = at.y + n.y * 0.03; debPos[k + 2] = at.z + n.z * 0.03;
  const sp = water ? 1.2 : metal ? 3.4 : 1.5;
  debVel[k] = n.x * sp + (Math.random() - 0.5) * (water ? 1.1 : 1.7);
  debVel[k + 1] = (water ? 1.7 : n.y * sp) + Math.random() * (water ? 1.1 : 1.8) + 0.4;
  debVel[k + 2] = n.z * sp + (Math.random() - 0.5) * (water ? 1.1 : 1.7);
  debLife[i] = water ? 0.28 + Math.random() * 0.16 : metal ? 0.26 : 0.8 + Math.random() * 0.4;
  debCol[k] = water ? 0.82 : 1;
  debCol[k + 1] = water ? 0.92 : metal ? 0.78 : 0.93;
  debCol[k + 2] = water ? 1 : metal ? 0.38 : 0.74;
  debris.geometry.attributes.color.needsUpdate = true;
}

function impact(at, normal, kind) {
  if (!impPool.length) return;
  if (window.__fx) window.__fx.impact++;
  if (window.__impCount !== undefined) window.__impCount++;
  const metal = kind === 'spark';
  _in.set(normal ? normal.x : 0, normal ? normal.y : 0, normal ? normal.z : 0);
  if (_in.lengthSq() < 0.01) _in.set(0, 1, 0); else _in.normalize();
  const e = impPool[impNext]; impNext = (impNext + 1) % IMP_N;
  e.mesh.position.copy(at).addScaledVector(_in, 0.04);
  e.mesh.quaternion.copy(camera.quaternion);
  // a wall hit is a hole with chips, not a smoke ball: the puff stays small and thin so the
  // dark mark under it reads. Water keeps a slightly bigger one for the ring to sit in.
  e.s0 = metal ? 0.09 : kind === 'blood' ? 0.14 : kind === 'water' ? 0.20 : 0.10 + Math.random() * 0.03;
  e.grow = metal ? 1.3 : kind === 'water' ? 1.8 : 1.5;
  e.life = metal ? 0.18 : kind === 'blood' ? 0.22 : kind === 'water' ? 0.34 : 0.26;
  e.t = 0;
  e.mat = metal ? e.matSpark : e.matDust;
  e.mesh.material = e.mat;
  e.mat.color.setHex(metal ? IMP_COL.spark : kind === 'blood' ? 0xb03030 : 0xfff0d4);
  e.mat.opacity = 1;
  e.op0 = metal ? 0.8 : kind === 'water' ? 0.34 : 0.30;
  e.mat.rotation = Math.random() * 6.28;
  e.mesh.scale.setScalar(e.s0);
  e.mesh.visible = true;
  if (kind === 'water' && splPool.length) {
    const s = splPool[splNext]; splNext = (splNext + 1) % SPL_N;
    s.life = 0.62; s.grow = 2.1; s.s0 = 0.18;
    s.mesh.position.copy(at).addScaledVector(_in, 0.02);
    s.mesh.rotation.set(-Math.PI / 2, 0, Math.random() * 6.28);
    s.mesh.scale.setScalar(s.s0);
    s.mat.opacity = 1.0;
    s.mesh.visible = true;
    s.t = 0;
    for (let i = 0; i < 7; i++) emitChip(at, _in, false, true);
    return;                                   // no hole, no flash, no chips of masonry
  }
  if (kind !== 'blood' && decPool.length) {
    const d = decPool[decNext]; decNext = (decNext + 1) % DEC_N;
    const size = metal ? 0.26 : 0.58 + Math.random() * 0.07;
    d.mesh.position.copy(at).addScaledVector(_in, 0.015);
    d.mesh.quaternion.setFromUnitVectors(_zAxis, _in);
    d.mesh.rotateZ(Math.random() * 6.28);
    d.mesh.scale.setScalar(size);
    d.mat.opacity = d.op;
    d.mesh.visible = true;
    d.t = 0;
    if (window.__fx) window.__fx.decal++;
  }
  if (kind !== 'blood' && flPool.length) {
    const f = flPool[flNext]; flNext = (flNext + 1) % FL_N;
    f.mesh.position.copy(at).addScaledVector(_in, 0.05);
    f.mesh.quaternion.copy(camera.quaternion);
    f.mesh.scale.setScalar(metal ? 0.24 : 0.30);
    f.mat.opacity = 1.0;
    f.t = 0; f.mesh.visible = true;
  }
  const chips = metal ? 8 : kind === 'blood' ? 0 : 6;
  for (let i = 0; i < chips; i++) emitChip(at, _in, metal);
}

/** advance every live puff and chip; called once a frame, never per impact */
function updateImpacts(dt) {
  for (const e of impPool) {
    if (!e.mesh.visible) continue;
    e.t += dt / e.life;
    if (e.t >= 1) { e.mesh.visible = false; e.mat.opacity = 0; continue; }
    e.mat.opacity = (e.op0 == null ? 0.85 : e.op0) * Math.pow(1 - e.t, 1.1);
    e.mesh.scale.setScalar(e.s0 * (1 + e.t * e.grow));
    e.mesh.quaternion.copy(camera.quaternion);
  }
  for (const s of splPool) {
    if (!s.mesh.visible) continue;
    s.t += dt / s.life;
    if (s.t >= 1) { s.mesh.visible = false; s.mat.opacity = 0; continue; }
    s.mat.opacity = Math.pow(1 - s.t, 1.5);
    s.mesh.scale.setScalar(s.s0 + s.t * (s.grow || 1.55));
  }
  for (const f of flPool) {
    if (!f.mesh.visible) continue;
    f.t += dt / f.life;
    if (f.t >= 1) { f.mesh.visible = false; f.mat.opacity = 0; continue; }
    f.mat.opacity = (1 - f.t);
    f.mesh.scale.setScalar((f.mesh.scale.x) * (1 + f.t * 0.06));
    f.mesh.quaternion.copy(camera.quaternion);
  }
  for (const d of decPool) {
    if (!d.mesh.visible) continue;
    d.t += dt / d.life;
    if (d.t >= 1) { d.mesh.visible = false; d.mat.opacity = 0; continue; }
    d.mat.opacity = d.op * (d.t < 0.8 ? 1 : (1 - d.t) / 0.2);
  }
  if (!debris) return;
  let live = 0;
  for (let i = 0; i < DEB_N; i++) {
    if (debLife[i] <= 0) continue;
    debLife[i] -= dt;
    const k = i * 3;
    if (debLife[i] <= 0) { debPos[k + 1] = -999; continue; }
    live++;
    debVel[k + 1] -= 9.8 * dt;
    debPos[k] += debVel[k] * dt;
    debPos[k + 1] += debVel[k + 1] * dt;
    debPos[k + 2] += debVel[k + 2] * dt;
    if (debPos[k + 1] < 0.02) {          // one small bounce, then it lies down
      debPos[k + 1] = 0.02;
      debVel[k + 1] *= -0.26; debVel[k] *= 0.55; debVel[k + 2] *= 0.55;
    }
  }
  if (live) debris.geometry.attributes.position.needsUpdate = true;
}

// ------------------------------------------------------------------ tank fx
// every puff reuses the downloaded flare sprite; the light is what sells the flash on a phone
function muzzleFlash(at, dir, size = 1.6) {
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: (assets.tex && assets.tex.flare) || null, color: 0xffd8a0,
    transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  spr.position.copy(at);
  spr.scale.setScalar(size);
  scene.add(spr);
  const light = new THREE.PointLight(0xffc070, 26 * size, 26, 2);
  light.position.copy(at);
  scene.add(light);
  const t0 = performance.now();
  const anim = () => {
    const t = (performance.now() - t0) / 220;
    if (t >= 1) { scene.remove(spr); scene.remove(light); spr.material.dispose(); return; }
    spr.material.opacity = 1 - t;
    spr.scale.setScalar(size * (1 + t * 0.8));
    light.intensity = 26 * size * (1 - t);
    requestAnimationFrame(anim);
  };
  requestAnimationFrame(anim);
}

function smokePuff(at, size = 0.6, color = 0x8a8378, life = 0.5) {
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({
    map: (assets.tex && assets.tex.flare) || null, color, transparent: true, opacity: 0.5, depthWrite: false,
  }));
  spr.position.copy(at);
  spr.scale.setScalar(size);
  scene.add(spr);
  const t0 = performance.now();
  const anim = () => {
    const t = (performance.now() - t0) / (life * 1000);
    if (t >= 1) { scene.remove(spr); spr.material.dispose(); return; }
    spr.material.opacity = 0.45 * (1 - t);
    spr.scale.setScalar(size * (1 + t * 2.2));
    spr.position.y += 0.008;
    requestAnimationFrame(anim);
  };
  requestAnimationFrame(anim);
}

// A compact Call-of-Duty-style landing cue: a ground ring and a few low dust kicks.
// Reuses the existing particle texture and keeps each burst short and inexpensive.
function landingBurst(at, strength = 1) {
  const n = LOWP ? 3 : 5;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.35;
    const r = 0.28 + Math.random() * 0.28;
    const p = at.clone().add(new THREE.Vector3(Math.cos(a) * r, 0.04, Math.sin(a) * r));
    smokePuff(p, (0.28 + Math.random() * 0.18) * strength, 0xaeb8c2, 0.32 + Math.random() * 0.12);
  }
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.24, 24),
    new THREE.MeshBasicMaterial({ color: 0xb7c8d8, transparent: true, opacity: 0.48, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.copy(at); ring.position.y += 0.035;
  scene.add(ring);
  const t0 = performance.now();
  // __landSlow only exists for the capture harness: the ring lives 260 ms, which no screenshot
  // in a software renderer can catch. It defaults to 1 and is not set in the game.
  const life = 260 * (window.__landSlow || 1);
  const animate = () => {
    const t = Math.min(1, (performance.now() - t0) / life);
    ring.scale.setScalar(1 + t * (2.8 + strength));
    ring.material.opacity = 0.48 * (1 - t);
    if (t >= 1) { scene.remove(ring); ring.geometry.dispose(); ring.material.dispose(); }
    else requestAnimationFrame(animate);
  };
  requestAnimationFrame(animate);
}

function explosion(at, size = 1) {
  if (sfx) { sfx.play('shot1', { gain: 1.0 * size, rate: 0.42 }); sfx.play('kill', { gain: 0.5, rate: 0.6 }); }
  muzzleFlash(at, new THREE.Vector3(0, 1, 0), 5.2 * size);
  for (let i = 0; i < (LOWP ? 4 : 7); i++) {
    const p = at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2.4, Math.random() * 1.6, (Math.random() - 0.5) * 2.4));
    smokePuff(p, 1.1 + Math.random() * 1.2, 0x6d665c, 0.9 + Math.random() * 0.5);
  }
  const d = at.distanceTo(camera.position);
  shake = Math.min(2.2, shake + clamp(9 / Math.max(4, d), 0.2, 2.0) * size);
}

// ------------------------------------------------------------------ player
// ------------------------------------------------------------------ maps
async function loadWorld(kind) {
  const TL0 = performance.now();
  console.log('[t] loadWorld start', kind);
  // a city map is downloaded on first pick: never build the world before its model is here,
  // otherwise the match starts on an empty plate with the HUD up
  if (!mapAssetLoaded(assets, kind)) {
    const ld = $('loader');
    if (ld) { ld.classList.remove('hidden'); ld.style.opacity = '1'; }
    await ensureMapAssets(assets, kind);
    if (ld) { ld.style.opacity = '0'; setTimeout(() => ld.classList.add('hidden'), 320); }
  }
  if (!assets) return;
  if (worldGroup) {
    scene.remove(worldGroup);
    // geometries are shared with the loaded source models, so only the per-instance
    // materials and the map's own ground/plane geometries are thrown away here
    const keepGeo = new Set();
    for (const g of Object.values(assets.gltf || {})) {
      const sc = g && g.scene;
      if (sc) sc.traverse(n => { if (n.isMesh && n.geometry) keepGeo.add(n.geometry); });
    }
    worldGroup.traverse(o => {
      if (!o.isMesh) return;
      if (o.geometry) {
        o.geometry.disposeBoundsTree && o.geometry.disposeBoundsTree();
        if (!keepGeo.has(o.geometry)) o.geometry.dispose();
      }
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) {
        for (const k of ['map', 'normalMap', 'roughnessMap', 'emissiveMap']) if (m[k] && m[k].isTexture && !m[k].__shared) { /* shared downloaded textures stay */ }
        m.dispose();
      }
    });
    worldGroup = null;
  }
  if (war) { war = null; playerTank = null; }
  // avatars belong to the old map: a soldier on the war map has to come back as a tank
  for (const r of remotes.values()) { if (r.group) scene.remove(r.group); }
  remotes.clear();
  console.log('[t] world group', Math.round(performance.now()-TL0));
  worldGroup = new THREE.Group();
  scene.add(worldGroup);
  colliders.length = 0;
  world = (kind === 'war')
    ? buildWarWorld(worldGroup, assets, renderer, { low: LOWP })
    : (kind === 'yard' ? buildWorld(worldGroup, assets, renderer, { low: LOWP })
      : buildMapWorld(worldGroup, assets, renderer, { low: LOWP }, kind));
  console.log('[t] build done', Math.round(performance.now()-TL0));
  scene.background = world.sky || assets.hdri || new THREE.Color(0x2a2b33);
  scene.environment = assets.hdri || null;
  if ('backgroundIntensity' in scene) scene.backgroundIntensity = 1;
  if ('environmentIntensity' in scene) scene.environmentIntensity = world.envI != null ? world.envI : (kind === 'war' ? 0.50 : 0.55);
  scene.fog = world.fog || new THREE.Fog(0x4a3d33, 34, 120);
  // draw no further than the fog: on a software renderer every extra triangle past the
  // fog wall costs a frame it never earns back
  if (rain) { scene.remove(rain.lines); rain.geometry && rain.geometry.dispose(); rain = null; }
  if (camera && scene.fog && scene.fog.isFog) {
    camera.far = Math.max(80, scene.fog.far + 15);
    camera.updateProjectionMatrix();
  }
  colliders.push(...world.statics);
  state.edgeR = world.edgeR || 0;
  state.spawnNote = world.spawnNote || null;
  state.spawnTop = world.spawnTop || null;
  if (kind === 'tokyo' || kind === 'desert') { wetCity(); wetGround(world.groundMesh); addRain(); }
  // the player collides with the map through the BVH collider list, so rebuild it after a swap
  if (bots) { bots.colliders = colliders; }
}

/** which side this device plays: the hotspot guest takes Argentina, everyone else Egypt */
function mySide() { return lanRole === 'guest' ? 1 : 0; }

async function startWar() {
  state.mode = 'war';
  state.map = 'war';
  if (!world || !world.flags) await loadWorld('war');
  war = new War(worldGroup, assets, colliders, {
    peerPresent: () => !!(net && net.me && net.players && net.players.size > 1),
    onFire: (tank, at, dir) => {
      if (sfx) { sfx.play('shot4', { gain: tank === playerTank ? 1.0 : 0.55, rate: 0.55 }); }
      if (tank === playerTank) {
        shake = Math.min(1.5, shake + 1.1);
        recoilKick = 1;
        muzzleFlash(at, dir, 2.4);
      } else muzzleFlash(at, dir, 1.6);
      if (net && net.ws && net.ws.readyState === 1 && tank === playerTank) {
        state.boomSent = (state.boomSent || 0) + 1;
        net.sendEvent(`BOOM|${at.x.toFixed(1)}|${at.y.toFixed(1)}|${at.z.toFixed(1)}|${dir.x.toFixed(2)}|${dir.y.toFixed(2)}|${dir.z.toFixed(2)}`);
      }
    },
    onTrail: at => smokePuff(at, 0.5, 0x8a8378, 0.35),
    onExplode: (at, size) => {
      state.explosions = (state.explosions || 0) + 1;
      state.lastBoomAt = [+at.x.toFixed(1), +at.y.toFixed(1), +at.z.toFixed(1)];
      explosion(at, size);
      if (!net || !net.ws || net.ws.readyState !== 1) return;
      for (const r of remotes.values()) {
        if (!r.tank || !r.alive) continue;
        const d = r.tank.pos.clone().setY(1.4).distanceTo(at);
        if (d > TANK.splash) continue;
        hitRemote(r, Math.round(110 * (1 - d / TANK.splash)) + 20);
      }
    },
    remoteTanks: () => [...remotes.values()].filter(r => r.tank && r.alive).map(r => ({ pos: r.tank.pos, halfLen: r.tank.halfLen, r })),
    onRemoteBlast: (rt, at) => { if (rt && rt.r) hitRemote(rt.r, 130); },
    onDamage: (tank, dmg, dead, owner) => {
      if (dead) {
        const mine = owner === playerTank;
        if (net && net.ws && net.ws.readyState === 1 && mine && tank.name && tank.team !== 0) net.sendEvent(`KILL|${net.me && net.me.name}|${tank.name}`);
        if (tank.team === 1) { state.score.you++; state.kills++; feed(`<b>أنت</b> <i>✕</i> ${tank.name}`); }
        else { state.score.them++; feed(`<b>${tank.name}</b> <i>✕</i> دُمرت`); }
        updateHud();
        if (tank === playerTank) tankDeath();
      } else if (tank === playerTank) {
        state.hp = Math.round((tank.armour / TANK.armour) * 100);
        $('dmgFlash').classList.add('on');
        setTimeout(() => $('dmgFlash').classList.remove('on'), 180);
        if (sfx) sfx.hit(false);
        updateHud();
      }
    },
  });
  if (net && net.ws && net.ws.readyState === 1) net.sendEvent('MAP|war');
  war.setup(net && net.me && net.me.name ? net.me.name : 'أنت', mySide());
  playerTank = war.player;
  state.inTank = true;
  state.hp = 100;
  $('statLbl').textContent = 'درع الدبابة';
  $('wname').textContent = 'مدفع ١٢٠';
  $('scoreBox').querySelector('.lbl').textContent = 'مصر / الأرجنتين';
}

/** damage dealt to a friend's tank: his own game applies it through the existing HIT event */
function hitRemote(r, dmg) {
  if (!r || !r.alive || !net || !net.ws || net.ws.readyState !== 1) return;
  r.armour -= dmg;
  state.hitSent = (state.hitSent || 0) + 1;
  net.sendEvent(`HIT|${r.name}|${dmg}`);
  if (r.armour <= 0) {
    r.alive = false;
    net.sendEvent(`KILL|${net.me && net.me.name}|${r.name}`);
    state.score.you++; state.kills++;
    feed(`<b>أنت</b> <i>✕</i> ${r.name}`);
    updateHud();
  }
}

/** a war room with a friend in it is a duel: drop the bot tanks once the peer is known */
function maybeDuel() {
  if (state.mode !== 'war' || !war) return;
  const peers = net && net.players ? net.players.size : 1;
  if (peers > 1 && war.enemies && war.enemies.length && !war.__duel) {
    war.__duel = true;
    resetMatch();
  }
}

function tankDeath() {
  state.deaths++;
  state.alive = false;
  setTimeout(() => {
    if (state.mode !== 'war' || !war) return;
    const side = mySide();
    const fresh = war.make(side, net && net.me && net.me.name ? net.me.name : 'أنت');
    if (!fresh) return;
    fresh.place(0, side === 0 ? 46 : -46, side === 0 ? 0 : Math.PI);
    war.player = fresh; playerTank = fresh;
    state.hp = 100; state.alive = true;
    updateHud();
  }, 4200);
}

function resetPlayer() {
  // prefer the spawn a build with the map's model actually verified: a city map can be built
  // before its download lands, and that build's spawn can sit inside a building
  const cached = cachedSpawn(state.map);
  const src = cached || (world && world.spawn) || null;
  let sp = src ? new THREE.Vector3(src[0], src[1] || 0, src[2]) : SPAWNS[0].clone();
  const sy = (src && src.length > 3) ? src[3] : Math.PI;
  // Never start inside geometry. This runs on every respawn as well as the first spawn, against
  // the same collider list the movement code uses, and it does not trust the map's spawn point:
  // Tokyo was handing out a point 0.23 m from a building's collision box, which is what "the
  // respawn puts me inside the houses" is.
  if (colliders && colliders.length) {
    const rc0 = new THREE.Raycaster(); rc0.firstHitOnly = true;
    const clearAt = (x, z) => {
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
        rc0.set(new THREE.Vector3(x, sp.y + 0.95, z), new THREE.Vector3(Math.sin(a), 0, Math.cos(a)));
        rc0.far = 1.3;
        if (rc0.intersectObjects(colliders, false).length) return false;
      }
      return true;
    };
    if (!clearAt(sp.x, sp.z)) {
      let fixed = null;
      for (let r = 1.2; r <= 18 && !fixed; r += 1.2) {
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
          const x = sp.x + Math.sin(a) * r, z = sp.z + Math.cos(a) * r;
          if (clearAt(x, z)) { fixed = [x, sp.y, z]; break; }
        }
      }
      if (fixed) sp = new THREE.Vector3(fixed[0], fixed[1], fixed[2]);
    }
  }
  player = {
    pos: sp.clone(), vel: new THREE.Vector3(),
    yaw: sy, pitch: 0, onGround: true, crouch: false, sprinting: false,
    eye: CFG.eye, step: 0, moveAmt: 0, dip: 0, dipV: 0, lean: 0, tilt: 0,
  };
  camera.position.copy(player.pos).setY(CFG.eye);
  // ?rifletune=1 exposes the player so the movement harness can watch a jump
  if (/rifletune/.test(location.search)) window.__pl = () => ({ y: +player.pos.y.toFixed(2), vy: +player.vel.y.toFixed(2), ground: player.onGround });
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
  if (state.mode === 'war') {
    if (!war) startWar();
    else { war.setup(net && net.me && net.me.name ? net.me.name : 'أنت', mySide()); playerTank = war.player; state.inTank = true; state.hp = 100; }
    if (bots) bots.list.forEach(b => { b.mesh.visible = false; });
    if (weaponRig) weaponRig.visible = false;
    updateHud();
    return;
  }
  if (bots) { bots.reset(); bots.list.forEach(b => { b.mesh.visible = true; }); }
  if (weaponRig) weaponRig.visible = true;
  state.inTank = false;
  const sl = $('statLbl'); if (sl) sl.textContent = 'صحة';
  const lbl = $('scoreBox') && $('scoreBox').querySelector('.lbl'); if (lbl) lbl.textContent = 'أنت / الأعداء';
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
    if (fh === 'aim') {                        // scope only: look through it, no shot
      aimPtr = e.pointerId; aimHeld = true; markBtn('btnAim', true);
      tLook.id = e.pointerId; tLook.lx = e.clientX; tLook.ly = e.clientY;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      e.preventDefault();
      return;
    }
    if (fh === 'fire') {                       // fire only: the scope state is left alone
      firePtr = e.pointerId; markBtn('btnFire', true);
      if (W().auto === false) shoot(performance.now());   // one shot per press
      else mouseDown = true;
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
    endPtr(e);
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
  let firePtr = null, aimPtr = null;
  const fireHit = e => {
    const inR = r => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    const a = $('btnAim'), b = $('btnFire');
    if (a && inR(a.getBoundingClientRect())) return 'aim';
    if (b && inR(b.getBoundingClientRect())) return 'fire';
    return null;
  };
  const markBtn = (id, on) => { const el = $(id); if (el) el.classList.toggle('on', on); };
  // scope and fire are two different actions on two different fingers: holding the scope
  // never shoots, and lifting the fire thumb never drops the scope.
  const fireUp = () => { if (firePtr === null) return; firePtr = null; mouseDown = false; markBtn('btnFire', false); };
  const aimUp = () => { if (aimPtr === null) return; aimPtr = null; aimHeld = false; markBtn('btnAim', false); };
  const endPtr = e => {
    if (e && e.pointerId !== undefined) {
      if (e.pointerId === firePtr) fireUp();
      if (e.pointerId === aimPtr) aimUp();
    } else { fireUp(); aimUp(); }
  };
  addEventListener('pointerup', endPtr);
  addEventListener('pointercancel', endPtr);
  hold($('btnReload'), () => reload(), () => {});
  tap($('btnCrouch'), () => setStance('crouch'));
  tap($('btnProne'), () => setStance('prone'));
  tap($('btnJump'), () => doJump());
  tap($('btnGear'), () => openSettings());
}

// One jump per press, and only from standing on the ground. The touch button and the
// space bar share this so both feel the same.
// The press is remembered for a moment and the ground is still jumpable for a moment after the
// feet leave it. A tap and a frame never line up on a phone: at 30 fps a press lands up to 33 ms
// away from the frame that could act on it, and walking off a 0.5 m ledge takes 200 ms to fall.
function requestJump() {
  if (state.phase !== 'play' || !state.alive || !player) return;
  player.jumpBuf = CFG.jumpBuf;
}

function doJump() {
  requestJump();
}

/** the jump itself, once per frame, after gravity and before the body moves */
function stepJump(dt) {
  const p = player;
  if (!p) return;
  if (p.onGround) p.coyote = CFG.coyote;
  else p.coyote = Math.max(0, (p.coyote || 0) - dt);
  p.jumpBuf = Math.max(0, (p.jumpBuf || 0) - dt);
  if (p.jumpBuf > 0 && p.coyote > 0 && state.stance === 'stand') {
    p.vel.y = CFG.jump;
    p.onGround = false; p.coyote = 0; p.jumpBuf = 0;
    if (sfx && sfx.play) sfx.play('step', { gain: 0.25, rate: 1.5 });
  }
}

// ------------------------------------------------------------------ input
function wireUI() {
  // credits: CC BY requires the attribution to be visible in the game, not only in the files
  const credBox = $('credits');
  if ($('btnCredits') && credBox) $('btnCredits').onclick = () => credBox.classList.remove('hidden');
  for (const id of ['credClose', 'credDone']) if ($(id)) $(id).onclick = () => credBox && credBox.classList.add('hidden');
  $('btnSolo').onclick = () => startMatch('solo', false, pickedMap);
  const bw = $('btnWar');
  if (bw) bw.onclick = () => startMatch('solo', false, 'war');
  const mp = $('mapPick');
  if (mp) {
    mp.innerHTML = '';
    for (const m of MAPS.filter(m => m.id === 'tokyo')) {
      const b = document.createElement('button');
      b.className = 'mapBtn' + (m.id === 'war' ? ' war' : '');
      b.textContent = m.name;
      b.onclick = () => startMatch('solo', false, m.id);
      mp.appendChild(b);
    }
  }
  // CoD-style list: one selected row, driven by pointer, touch and keyboard focus.
  const rows = Array.from(document.querySelectorAll('#menuList .row'));
  const setSel = i => rows.forEach((r, k) => r.classList.toggle('sel', k === i));
  rows.forEach((r, i) => {
    r.addEventListener('pointerenter', () => setSel(i));
    r.addEventListener('focus', () => setSel(i));
    r.addEventListener('touchstart', () => setSel(i), { passive: true });
  });
  setSel(0);
  const bm = $('btnMap');
  try {
    const sm = localStorage.getItem('fps.map');
    const mm = sm && MAPS.find(m => m.id === sm && m.id !== 'war' && m.id !== 'desert');
    if (mm) { pickedMap = mm.id; const l0 = $('mapName'); if (l0) l0.textContent = mm.name; }
  } catch (e) {}
  if (bm) bm.onclick = () => {
    // the row is a picker: each tap names the next playable map, and the label is what Solo loads.
    setSel(2);
    // desert ships without its model (build.sh drops map-desert.glb to keep the archive under
    // 18 MB), so it is not offered: picking it drops the player on an empty plane.
    const list = MAPS.filter(m => m.id !== 'war' && m.id !== 'desert');
    const cur = list.findIndex(m => m.id === pickedMap);
    const nx = list[(cur + 1) % list.length];
    pickedMap = nx.id;
    const lbl = $('mapName'); if (lbl) lbl.textContent = nx.name;
    try { localStorage.setItem('fps.map', pickedMap); } catch (e) {}
  };
  $('btnHost').onclick = () => hostRoom();
  $('btnAgain').onclick = () => { $('endScreen').classList.add('hidden'); resetMatch(); startMatch('solo', false, pickedMap); };
  $('btnRefresh').onclick = () => refreshRooms();
  const mic = $('btnMic');
  if (mic) {
    const hitMic = e => { e.preventDefault(); e.stopPropagation(); toggleMic(); };
    mic.addEventListener('pointerdown', hitMic, { passive: false });
    mic.addEventListener('click', e => e.preventDefault());
  }
  // some browsers hold the first play() until a gesture — retry on the next tap
  addEventListener('pointerdown', () => {
    const a = $('peerAudio');
    if (a && a.srcObject && a.paused) a.play().catch(() => {});
  }, { passive: true });
  addEventListener('keydown', e => {
    keys[e.code] = true;
    if (e.code === 'Space' && !e.repeat) requestJump();
    if (e.code === 'KeyR') reload();
    if (e.code === 'KeyC') setStance('crouch');
    if (e.code === 'KeyZ') setStance('prone');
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

  window.__wcam = () => weaponCam;
  window.__vm = () => {
    const num = a => Array.isArray(a) ? a.map(v => +(+v).toFixed(4)) : null;
    const out = [];
    weaponRig.traverse(o => {
      const h = o.userData && o.userData.home; if (!h) return;
      const hr = h.r, hq = h.q;
      out.push({ name: o.name, p: num(o.position.toArray()), q: num(o.quaternion.toArray()), s: +o.scale.x.toFixed(6),
        hp: num(h.p.toArray()), hr: hr && hr.isEuler ? num([hr.x, hr.y, hr.z]) : null, hq: hq && hq.isQuaternion ? num(hq.toArray()) : null });
    });
    return { wc: { fov: weaponCam.fov, aspect: +weaponCam.aspect.toFixed(4), near: weaponCam.near },
      mainAspect: +camera.aspect.toFixed(4), rigPos: num(weaponRig.position.toArray()), rigRot: num([weaponRig.rotation.x, weaponRig.rotation.y, weaponRig.rotation.z]), nodes: out };
  };

  window.__aim = on => { aimHeld = !!on; return aimHeld; };
  // spawn sanity probe: is the player standing inside geometry? eight horizontal rays at chest
  // height plus one down and one up, against the same collider list the movement code uses.
  // chest-height clearance, the way an open street is judged: 16 directions plus the view forward
  window.__clearprobe = () => {
    if (!player) return null;
    const rc = new THREE.Raycaster(); rc.firstHitOnly = true;
    const o = new THREE.Vector3(player.pos.x, player.pos.y + 1.45, player.pos.z);
    const dirs = [];
    let min = 1e9;
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
      rc.set(o, new THREE.Vector3(Math.sin(a), 0, Math.cos(a))); rc.far = 45;
      const h = rc.intersectObjects(colliders, false);
      const d = h.length ? h[0].distance : 45;
      if (d < min) min = d;
      dirs.push(+d.toFixed(1));
    }
    const yaw = player.yaw || 0;
    rc.set(o, new THREE.Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))); rc.far = 45;
    const hf = rc.intersectObjects(colliders, false);
    return {
      pos: [+player.pos.x.toFixed(2), +player.pos.y.toFixed(2), +player.pos.z.toFixed(2)],
      yaw: +yaw.toFixed(3), min: +min.toFixed(2), dirs,
      forward: hf.length ? +hf[0].distance.toFixed(2) : 45,
      forwardName: hf.length ? (hf[0].object.name || hf[0].object.type) : null,
      note: state.spawnNote || null, top: state.spawnTop || null,
    };
  };
  window.__spawnprobe = () => {
    if (!player) return null;
    const rc = new THREE.Raycaster();
    rc.firstHitOnly = true;
    const o = new THREE.Vector3(player.pos.x, player.pos.y + 0.95, player.pos.z);
    const hits = {};
    for (const [name, d] of [['f', [0,0,-1]], ['b', [0,0,1]], ['l', [-1,0,0]], ['r', [1,0,0]], ['fl', [0.7,0,-0.7]], ['fr', [0.7,0,0.7]], ['bl', [-0.7,0,0.7]], ['br', [-0.7,0,-0.7]]]) {
      rc.set(o, new THREE.Vector3(d[0], d[1], d[2]).normalize()); rc.far = 1.0;
      const h = rc.intersectObjects(colliders, false);
      hits[name] = h.length ? (+h[0].distance.toFixed(2) + ':' + (h[0].object.name || h[0].object.type)) : null;
    }
    rc.set(o, new THREE.Vector3(0, -1, 0)); rc.far = 3;
    const dn = rc.intersectObjects(colliders, false);
    rc.set(o, new THREE.Vector3(0, 1, 0)); rc.far = 3;
    const up = rc.intersectObjects(colliders, false);
    const inside = Object.values(hits).filter(v => v !== null).length;
    return { pos: [+player.pos.x.toFixed(2), +player.pos.y.toFixed(2), +player.pos.z.toFixed(2)], hits, inside, down: dn.length ? +dn[0].distance.toFixed(2) : null, up: up.length ? +up[0].distance.toFixed(2) : null };
  };
  window.__probe = () => ({
    map: state.map,
    p: [+player.pos.x.toFixed(2), +player.pos.y.toFixed(2), +player.pos.z.toFixed(2)],
    ground: !!player.onGround,
    alive: !!state.alive,
    bots: (bots ? bots.list : []).map(b => ({ p: [+b.pos.x.toFixed(1), +b.pos.y.toFixed(1), +b.pos.z.toFixed(1)], s: b.state })),
  });
  window.__move = (x, y) => { tMove.id = (x || y) ? 1 : null; tMove.x = x || 0; tMove.y = y || 0; return [tMove.x, tMove.y]; };
  window.__end = win => { endMatch(!!win); return true; };
  window.__map = id => { pickedMap = id; return startMatch('solo', false, id); };


/** verification hooks only: find a wall and stand in front of it (never shipped) */

if (false) {  // verification hooks disabled for shipping
  window.__mo = () => { const s = devMotion && devMotion.state; return s ? { live: s.live, rx: +s.rx.toFixed(4), rz: +s.rz.toFixed(4), px: +s.px.toFixed(4), py: +s.py.toFixed(4) } : null; };
  window.__dev = (b, g) => { const e = new Event('deviceorientation'); Object.defineProperty(e, 'beta', { value: b }); Object.defineProperty(e, 'gamma', { value: g }); window.dispatchEvent(e); return true; };
  window.__bbox = () => {
    const rv = weaponRig.userData.rifle && weaponRig.userData.rifle.group;
    if (!rv) return null;
    rv.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(rv);
    const v = new THREE.Vector3(); let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    const W = window.innerWidth, H = window.innerHeight;
    for (let i = 0; i < 8; i++) {
      v.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(weaponCam);
      const px = (v.x * 0.5 + 0.5) * W, py = (-v.y * 0.5 + 0.5) * H;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
    return { x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
  };
  window.__hideW = on => { weaponRig.visible = !on; return true; };
  window.__pp = () => player ? { p: [+player.pos.x.toFixed(2), +player.pos.y.toFixed(2), +player.pos.z.toFixed(2)],
    v: [+player.vel.x.toFixed(2), +player.vel.y.toFixed(2), +player.vel.z.toFixed(2)], onGround: player.onGround } : null;
  window.__stick = () => ({ phase: state.phase, alive: state.alive, moveId: tMove.id, mx: +tMove.x.toFixed(2), my: +tMove.y.toFixed(2), lookId: tLook.id });
  window.__doReload = () => { state.ammo = 4; updateHud(); reload(); return { ammo: state.ammo, reloading: state.reloading }; };
  window.__end = win => { endMatch(!!win); return true; };
  window.__rs = () => ({ ammo: state.ammo, reserve: state.reserve, reloading: !!state.reloading, phase: state.phase });
  window.__clips = () => { const rv = weaponRig.userData.rifle; return rv && rv.clips ? rv.clips : null; };
  window.__look = (yaw, pitch) => { if (yaw != null) player.yaw = yaw; if (pitch != null) player.pitch = pitch; return [+player.yaw.toFixed(2), +player.pitch.toFixed(2)]; };
  window.__proj = (x, y, z) => {
    const v = new THREE.Vector3(x, y, z).project(weaponCam);
    return [Math.round((v.x * 0.5 + 0.5) * window.innerWidth), Math.round((-v.y * 0.5 + 0.5) * window.innerHeight)];
  };
  window.__muzzleInfo = () => { try {
    const rv = weaponRig.userData.rifle && weaponRig.userData.rifle.group;
    const m = weaponRig.userData.muzzle;
    if (!rv || !m) return null;
    rv.updateMatrixWorld(true);
    const q = new THREE.Quaternion(); rv.getWorldQuaternion(q);
    const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
    const ang = Math.acos(Math.max(-1, Math.min(1, axis.dot(new THREE.Vector3(0, 0, -1))))) * 180 / Math.PI;
    const w = (m.p ? m.p.clone() : m.getWorldPosition(new THREE.Vector3()));
    w.applyMatrix4(weaponRig.matrixWorld);
    const p = w.clone().project(weaponCam);
    return {
      angleDeg: +ang.toFixed(2), axis: axis.toArray().map(v => +v.toFixed(3)),
      muzzleRig: w.toArray().map(v => +v.toFixed(2)),
      muzzlePx: [Math.round((p.x * 0.5 + 0.5) * window.innerWidth), Math.round((-p.y * 0.5 + 0.5) * window.innerHeight)],
    };
    } catch (e) { return { error: String(e) }; }
  };
  window.__mask = on => {
    weaponScene.traverse(n => {
      if (on && (n.isLine || n.isPoints)) n.visible = false;
      if (!n.isMesh || !n.material) return;
      const nm = (n.material.name || '');
      if (on) {
        if (!n.userData.m0) n.userData.m0 = n.material;
        n.material = new THREE.MeshBasicMaterial({ color: /sleeve/i.test(nm) ? 0xff00ff : (/glove/i.test(nm) ? 0x00ffff : 0x00ff00), clippingPlanes: (n.userData.m0 && n.userData.m0.clippingPlanes) || null });
      } else if (n.userData.m0) { n.material = n.userData.m0; }
      if (!on && (n.isLine || n.isPoints)) n.visible = true;
    });
    return true;
  };
}

function setPos(x, y, z, yaw, pitch) {
  player.pos.set(x, y, z); player.yaw = yaw; player.pitch = pitch || 0;
}

async function startMatch(mode, noLock, kind) {
  console.log('[t] startMatch', kind);
  // a city map that has not been picked before downloads now, behind the loading screen
  const wantFirst = kind || state.map || 'tokyo';
  if (wantFirst !== state.map && !mapAssetLoaded(assets, wantFirst)) {
    const ld = $('loader');
    if (ld) { ld.classList.remove('hidden'); ld.style.opacity = '1'; }
    await ensureMapAssets(assets, wantFirst);
    if (ld) { ld.style.opacity = '0'; setTimeout(() => ld.classList.add('hidden'), 320); }
  }
  $('menu').classList.add('hidden');
  $('hud').classList.remove('hidden');
  $('endScreen').classList.add('hidden');
  state.phase = 'play';
  state.paused = false;
  const want = kind || state.map || 'yard';
  if (want !== state.map) {
    state.map = want;
    state.mode = want === 'war' ? 'war' : 'yard';
    await loadWorld(want);
  }
  if (mode !== 'resume') resetMatch();
  updateMic();
  if (mode === 'host') { /* net hook */ }
  enterImmersive();
  if (!noLock && !isTouch) $('c').requestPointerLock && $('c').requestPointerLock();
  if (sfx) sfx.resume();
}

// ------------------------------------------------------------------ shooting
function reload() {
  if (state.mode === 'war') return;      // the cannon reloads itself
  const w = W();
  if (state.reloading || state.ammo >= w.mag || state.reserve === 0) return;
  state.reloading = true;
  if (weaponRig.userData.rifle) weaponRig.userData.rifle.reload(w.reload);
  $('reloadHint').classList.remove('hidden');
  if (sfx) sfx.reload();
  const wi = state.weapon;
  setTimeout(() => {
    if (state.weapon !== wi) { state.reloading = false; $('reloadHint').classList.add('hidden'); return; }
    const need = w.mag - state.ammo;
    const take = Math.min(need, state.reserve);
    state.ammo += take; state.reserve -= take;
    state.reloading = false;
    nextShotAt = 0;                      // the first round after a reload leaves on the frame it ends
    $('reloadHint').classList.add('hidden');
    updateHud();
  }, w.reload * 1000);
}

function shoot(now) {
  if (state.mode === 'war') {
    if (!state.alive) return;
    if (now - (lastShot || 0) < 250) return;
    lastShot = now;
    fireTank();
    return;
  }
  state.shotsEntered = (state.shotsEntered || 0) + 1;
  if (state.reloading || !state.alive) return;
  const w = W();
  if (state.ammo <= 0) { reload(); return; }
  // The shot is scheduled off the weapon's own rate, not off the frame that happened to arrive.
  const interval = 60000 / w.rpm;
  if (now < nextShotAt) return;
  nextShotAt = nextShotAt > 0 ? nextShotAt + interval : now + interval;
  if (nextShotAt < now) nextShotAt = now + interval;
  lastShot = now;
  state.ammo--;
  updateHud();
  recoilKick = w.kick;
  shake = Math.min(shake + 0.65 * w.kick, 1.6 * w.kick);
  recoil = Math.min(recoil + w.recoil, 6.5);
  spread = Math.min(spread + w.spread * (aimHeld ? 0.30 : 1), 0.03);
  if (weaponRig.userData.rifle) weaponRig.userData.rifle.shoot();
  const fl2 = weaponRig.userData.flame;
  if (fl2) {
    fl2.visible = true;
    fl2.userData.t = 0.40;                       // the delivered clip is 0.567 s; the shot reads for 0.40
    if (fl2.userData.act) { const a = fl2.userData.act; a.reset(); a.setLoop(THREE.LoopOnce, 1); a.play(); }
  }
  muzzle.material.opacity = 1;
  muzzle.material.rotation = Math.random() * 6.28;
  muzzle.scale.setScalar((0.22 + Math.random() * 0.08) * (w.flash || 1));
  const fl = weaponRig.userData.flashLight;
  fl.intensity = 13 * (w.flash || 1);
  fl.distance = 10;
  if (weaponRig.userData.flash2) {
    const f2 = weaponRig.userData.flash2;
    f2.material.opacity = 0.85;
    f2.material.rotation = Math.random() * 6.28;
    f2.scale.setScalar((0.32 + Math.random() * 0.12) * (w.flash || 1));
  }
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
    const rdmg = dmgAt(w, hitRemote.dist);
    if (net) net.sendEvent(`HIT|${hitRemote.r.name}|${Math.round(rdmg)}`);
    if (hitRemote.r.hp === undefined) hitRemote.r.hp = 100;
    hitRemote.r.hp -= rdmg;
    if (hitRemote.r.hp <= 0) {
      hitRemote.r.hp = 100;
      state.score.you++; state.kills++; feed(`<b>أنت</b> <i>✕</i> ${hitRemote.r.name}`);
      if (net) net.sendEvent(`KILL|${net.me ? net.me.name : 'أنت'}|${hitRemote.r.name}`);
      updateHud();
    }
    return;
  }
  if (hitBot && hitBot.dist < wallDist) {
    const dmg = dmgAt(w, hitBot.dist) * zoneMul(w, hitBot.bot, hitBot.point, hitBot.head);
    const killed = bots.damage(hitBot.bot, dmg, origin, w);
    hitmarker(hitBot.head);
    impact(hitBot.point, dir.clone().negate(), 'blood');
    fireTracer(origin.clone().add(dir.clone().multiplyScalar(0.6)), hitBot.point);
    if (sfx) sfx.hit(killed);
  } else if (hits.length) {
    const h = hits[0];
    const wn = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : dir.clone().negate();
    impact(h.point, wn, surfaceKind(wn, h.object));
    fireTracer(origin.clone().add(dir.clone().multiplyScalar(0.6)), h.point);
  } else {
    fireTracer(origin.clone().add(dir.clone().multiplyScalar(0.6)), origin.clone().add(dir.clone().multiplyScalar(60)));
  }
}

// damage of weapon w at distance d, after the range falloff
function dmgAt(w, d) {
  const near = w.near || 20, far = w.far || 60, mul = w.minMul === undefined ? 0.5 : w.minMul;
  if (d <= near) return w.dmg;
  if (d >= far) return w.dmg * mul;
  return w.dmg * (1 - (d - near) / (far - near) * (1 - mul));
}

// head / body / legs multiplier for a bot hit
function zoneMul(w, bot, point, head) {
  if (head) return w.headMul || CFG.headMul;
  const above = point.y - bot.pos.y;              // metres above the bot's feet
  if (above < 0.85) return 0.75;                  // legs
  return 1;                                       // torso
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
  if (state.mode === 'war') {
    if (!playerTank || !playerTank.alive) return;
    const dead = playerTank.hurt(dmg);
    state.hp = Math.round((playerTank.armour / TANK.armour) * 100);
    if (dead) { state.score.them++; tankDeath(); }
    updateHud();
    return;
  }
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
  if (state.mode === 'war' && playerTank) {
    $('ammoMag').textContent = playerTank.cool > 0 ? '0' : '1';
    $('ammoRes').textContent = playerTank.shells;
    $('reloadHint').classList.toggle('hidden', playerTank.cool <= 0);
    if (playerTank.cool > 0) $('reloadHint').textContent = 'بنجهّز القذيفة… ' + playerTank.cool.toFixed(1);
    else $('reloadHint').textContent = 'إعادة تعبئة…';
  } else {
    $('ammoMag').textContent = state.ammo;
    $('ammoRes').textContent = state.reserve;
    $('wname').textContent = W().name;
  }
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
  const fwd = new THREE.Vector3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
  const right = new THREE.Vector3(Math.cos(p.yaw), 0, -Math.sin(p.yaw));
  const wish = new THREE.Vector3();          // direction only
  let wishSpeed = 0, sprintTier = false;
  if (keys.KeyW || keys.ArrowUp) wish.add(fwd);
  if (keys.KeyS || keys.ArrowDown) wish.sub(fwd);
  if (keys.KeyD || keys.ArrowRight) wish.add(right);
  if (keys.KeyA || keys.ArrowLeft) wish.sub(right);
  if (wish.lengthSq() > 0) {
    wish.normalize();
    sprintTier = !!(keys.ShiftLeft || keys.ShiftRight) && state.stance === 'stand';
    wishSpeed = sprintTier ? st.sprint : ((keys.AltLeft || keys.AltRight) ? st.walk : st.speed);
  } else if (tMove.id !== null && (tMove.x || tMove.y)) {
    const mag = Math.min(1, Math.hypot(tMove.x, tMove.y));
    if (mag > 0.12) {
      wish.copy(fwd).multiplyScalar(-tMove.y).addScaledVector(right, tMove.x).normalize();
      // the stick is the throttle: ease out of a walk, push past three quarters to run,
      // hold it at the edge to sprint. No extra button, the thumb never leaves the look area.
      const k = Math.min(1, (mag - 0.12) / 0.66);
      wishSpeed = st.walk + (st.speed - st.walk) * k;
      if (mag > 0.9 && state.stance === 'stand') { sprintTier = true; wishSpeed = st.sprint; }
    }
  }
  p.sprinting = sprintTier;
  const sb = document.getElementById('stickBase');
  if (sb) sb.classList.toggle('sprint', sprintTier);

  // real acceleration instead of snapping to top speed: firm on the ground, light in the air
  const accel = p.onGround ? (wishSpeed > 0.1 ? 11 : 15) : 2.6;
  const kAcc = 1 - Math.exp(-accel * dt);
  p.vel.x += (wish.x * wishSpeed - p.vel.x) * kAcc;
  p.vel.z += (wish.z * wishSpeed - p.vel.z) * kAcc;
  if (wishSpeed < 0.1 && Math.hypot(p.vel.x, p.vel.z) < 0.06) { p.vel.x = 0; p.vel.z = 0; }
  p.vel.y -= CFG.gravity * dt;
  stepJump(dt);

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
  // the fence is the real edge; this only stops a body slipping through a seam
  if (state.edgeR > 0) {
    const r = Math.hypot(p.pos.x, p.pos.z);
    if (r > state.edgeR) { p.pos.x *= state.edgeR / r; p.pos.z *= state.edgeR / r; p.vel.x *= 0.2; p.vel.z *= 0.2; }
  }

  // vertical
  p.pos.y += p.vel.y * dt;
  const groundRay = new THREE.Raycaster(new THREE.Vector3(p.pos.x, p.pos.y + 2.2, p.pos.z), new THREE.Vector3(0, -1, 0), 0, 6);
  groundRay.firstHitOnly = true;
  const gh = groundRay.intersectObjects(colliders, false);
  // no floor under him at all: the river under the viaduct, or past the edge of a big map
  const floorY = gh.length ? gh[0].point.y : -60;
  if (p.pos.y <= floorY + 0.02) {
    if (!p.onGround && p.vel.y < -3.5) {
      p.dipV -= Math.min(9, -p.vel.y) * 0.075;   // landing dip
      const impact = clamp((-p.vel.y - 3.5) / 5.5, 0.45, 1.25);
      landingBurst(new THREE.Vector3(p.pos.x, floorY, p.pos.z), impact);
    }
    p.pos.y = floorY; p.vel.y = 0; p.onGround = true;
  }
  else p.onGround = false;
  // fell off the map: put him back at the spawn instead of dropping him into the void
  if (p.pos.y < -40) { resetPlayer(); return; }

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
  const bobY = Math.sin(p.step * 2) * (p.sprinting ? 0.044 : 0.032) * bA;
  const bobX = Math.cos(p.step) * (p.sprinting ? 0.032 : 0.024) * bA;
  const roll = Math.cos(p.step) * (p.sprinting ? 0.014 : 0.009) * bA;

  p.dipV += (-p.dip * 120 - p.dipV * 15) * dt;
  p.dip += p.dipV * dt;

  shake *= Math.exp(-dt * 11);
  const shX = (Math.random() - 0.5) * shake * 0.028;
  const shY = (Math.random() - 0.5) * shake * 0.028;

  // lean into a strafe and tilt forward at sprint, so the camera reads the movement
  const lat = moving ? (p.vel.x * right.x + p.vel.z * right.z) / Math.max(1, speedNow) : 0;
  p.lean += ((moving ? -lat * 0.030 : 0) - p.lean) * Math.min(1, dt * 8);
  p.tilt += (((p.sprinting && moving ? 0.014 : 0) + (p.sprinting && moving ? 0 : 0)) - p.tilt) * Math.min(1, dt * 6);
  const fovTarget = aimHeld ? (W().zoom || 30) : 74 + (moving ? p.sprintAmt * 4.5 + p.moveAmt * 1.2 : 0);
  if (Math.abs(camera.fov - fovTarget) > 0.05) {
    camera.fov += (fovTarget - camera.fov) * Math.min(1, dt * 7);
    camera.updateProjectionMatrix();
  }

  camera.position.set(p.pos.x + bobX * 0.55, p.pos.y + p.eye + bobY + p.dip, p.pos.z);
  camera.rotation.set(p.pitch + recoil * 0.012 + shY - p.tilt, p.yaw + shX, roll + p.lean);
  if (sfx && moving) sfx.footstep(dt, p.sprinting);
}

function moveTank(dt) {
  const p = player;
  const t = playerTank;
  if (!t) { movePlayer(dt); return; }
  // drive with the same inputs the soldier walks with: stick/keys = throttle + steer
  let thr = 0, steer = 0;
  if (keys.KeyW || keys.ArrowUp) thr += 1;
  if (keys.KeyS || keys.ArrowDown) thr -= 1;
  if (keys.KeyA || keys.ArrowLeft) steer -= 1;
  if (keys.KeyD || keys.ArrowRight) steer += 1;
  if (tMove.id !== null && (tMove.x || tMove.y)) {
    thr -= tMove.y;
    steer += tMove.x;
    thr = clamp(thr, -1, 1); steer = clamp(steer, -1, 1);
  }
  t.drive(dt, thr, steer);

  // the turret swings toward wherever he is looking; the camera then rides the turret
  const wantYaw = p.yaw;
  let d = wantYaw - (t.yaw + t.turretYaw);
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  const step = TANK.turretRate * dt * 1.35;
  t.turretYaw = t.turretYaw + clamp(d, -step, step);
  t.gunPitch += clamp(clamp(p.pitch, -0.14, 0.28) - t.gunPitch, -step, step);
  t.sync();

  // camera sits on the turret roof looking down the barrel
  const a = t.yaw + t.turretYaw;
  const fwd = new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a));
  const bob = Math.sin(performance.now() * 0.006) * 0.02 * Math.min(1, Math.abs(t.speed) / 4);
  shake *= Math.exp(-dt * 9);
  const shX = (Math.random() - 0.5) * shake * 0.03;
  const shY = (Math.random() - 0.5) * shake * 0.03;
  camera.position.set(
    t.pos.x + fwd.x * 0.15,
    t.pos.y + t.height * 0.80 + bob,
    t.pos.z + fwd.z * 0.15);
  camera.rotation.set(t.gunPitch * 0.55 + shY, a + shX, (Math.random() - 0.5) * shake * 0.01);
  const fovT = aimHeld ? 22 : 62;
  if (Math.abs(camera.fov - fovT) > 0.1) { camera.fov += (fovT - camera.fov) * Math.min(1, dt * 8); camera.updateProjectionMatrix(); }
  p.pos.set(t.pos.x, 0, t.pos.z);
  p.yaw = a; p.pitch = t.gunPitch;
  if (sfx && Math.abs(t.speed) > 0.5) sfx.play('step1', { gain: 0.05, rate: 0.35 });
}

function fireTank() {
  const t = playerTank;
  if (!t || !t.alive || t.cool > 0 || t.shells <= 0) return;
  war.fire(t, t.aimDir(new THREE.Vector3()), 0.006);
  updateHud();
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
  // The delivered rifle viewmodel is held dead still: no lag, no carried bob, no breathing,
  // no sprint swing, no landing dip. It answers his input (aim, recoil) and nothing else.
  const still = !!ud.rifle;
  if (still) { ud.swayX = 0; ud.swayY = 0; }
  // walk = small carried bob; sprint = big left/right swing, the way CoD swings the gun
  const wbx = still ? 0 : Math.cos(p.step + 1.1) * (0.011 + 0.026 * sp) * m;
  const wby = still ? 0 : Math.sin((p.step + 1.1) * 2) * (0.009 + 0.018 * sp) * m;
  const swing = still ? 0 : Math.sin(p.step * 0.5) * 0.050 * sp;
  const sway = still ? 0 : Math.sin(performance.now() * 0.0016) * 0.004;
  state.raise = Math.max(0, (state.raise || 0) - dt * 3.5);
  const raise = still ? 0 : state.raise;
  // stance and landing feed the gun too: crouch/prone drop it, a landing makes it dip
  const st = state.stance;
  const stanceDrop = still ? 0 : (st === 'crouch' ? 0.012 : st === 'prone' ? 0.035 : 0);
  const landDip = still ? 0 : (p.dip || 0) * 0.55;
  const breathe = still ? 0 : Math.cos(performance.now() * 0.0013) * 0.003;
  h.position.set(
    base.x + sway + ud.swayX + wbx + swing + recoil * 0.0022,
    base.y + breathe + ud.swayY + wby - raise * 0.30 + recoilKick * 0.012 - stanceDrop + landDip,
    base.z + recoilKick * 0.055
  );
  h.rotation.set(
    br.x + raise * 0.55 + sp * 0.10 - landDip * 1.6,   // no recoil pitch: the weapon keeps the asset's pose
    br.y + ud.swayY * 2.4 + swing * 1.3 - sp * 0.18,
    br.z + wbx * 1.6 + ud.swayX * 1.2 + swing * 2.4 + sp * 0.10
  );
  // The delivered rifle has no self-motion at all: it answers the phone's own orientation,
  // damped so it trails his hand, and is dead still when the phone is still.
  const rv = ud.rifle && ud.rifle.group;
  if (rv && rv.userData.home) {
    const mo = devMotion ? devMotion.tick(dt) : { rx: 0, rz: 0, px: 0, py: 0 };
    const hp = rv.userData.home.p, hr = rv.userData.home.r;
    rv.position.set(hp.x + mo.px, hp.y + mo.py, hp.z);
    rv.rotation.set(hr.x + mo.rx, hr.y, hr.z + mo.rz);
    ud.mo = mo;
  }
  // aim down the sights: bring the weapon to the middle and shrink the sway to nothing
  const ud2 = weaponRig.userData;
  ud2.aimAmt = (ud2.aimAmt || 0) + ((aimHeld ? 1 : 0) - (ud2.aimAmt || 0)) * Math.min(1, dt * 13);
  const aa = ud2.aimAmt;
  if (aa > 0.001) {
    // The rifle carries its own solved aim pose (rear sight in the middle of the frame, bore down
    // the crosshair). Blend the viewmodel to it; do not recentre the holder, or the hip pose is
    // added on top and the gun stays off to the right of the scope.
    const ads = rv && rv.userData.ads;
    if (ads) {
      rv.position.lerp(ads.p, aa);
      rv.quaternion.slerp(ads.q, aa);
    }
  }
  // The scope mask belongs to the sniper only. Every other weapon gets the sight picture:
  // a thin ring, a soft edge darkening and one crisp reticle at the centre.
  const aiming = aimHeld && aa > 0.55 && state.phase === 'play';
  const scoped = (W().zoom || 30) <= 16;
  const flm = weaponRig.userData.flame;
  if (flm && flm.visible) {
    flm.userData.t -= dt;
    if (flm.userData.mixer) flm.userData.mixer.update(dt);
    if (flm.userData.t <= 0) flm.visible = false;
  }
  const sc = $('scope');
  if (sc) sc.classList.toggle('on', aiming && scoped);
  const am = $('aim');
  if (am) am.classList.toggle('on', aiming && !scoped);
  const chA = $('crosshair');            // one reticle at a time, never two on top of each other
  if (chA) chA.style.opacity = (aiming && !scoped) ? '0' : '';
  weaponRig.userData.flashLight.intensity *= 0.72;
  muzzle.material.opacity *= 0.55;
  const f2 = ud.flash2;
  if (f2) { f2.material.opacity *= 0.45; f2.position.copy(muzzle.position); }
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
    if (state.mode === 'war') {
      moveTank(dt);
      if (war) { war.update(dt, playerTank); }
      if (mouseDown) shoot(performance.now());
    } else {
      movePlayer(dt);
      if (mouseDown) shoot(performance.now());
      bots.update(dt, player.pos, state.phase === 'play');
    }
    if (net && net.ws && net.ws.readyState === 1) net.sendPos(player.pos.x, player.pos.y, player.pos.z, player.yaw);
    for (const r of remotes.values()) {
      r.mixer.update(dt);
      if (r.tank && player) {
        r.tank.pos.set(r.pos.x, 0, r.pos.z);
        r.tank.yaw = r.ry;
        const aim = new THREE.Vector3().subVectors(player.pos, r.pos).setY(0.2).normalize();
        r.tank.aimAt(aim, dt, 2.2);
        r.tank.sync();
      }
    }
    state.timeLeft -= dt;
    if (state.timeLeft <= 0) { state.timeLeft = 0; endMatch(state.score.you > state.score.them); }
    if (Math.floor(state.timeLeft) !== Math.floor(state.timeLeft + dt)) updateHud();
  }
  updateWeapon(dt);
  if (weaponRig && weaponRig.userData.rifle) {
    weaponRig.userData.rifle.tick(dt);
    for (const h of weaponRig.userData.holders || []) if (h && h.visible) h.visible = false;
  }
  updateTracers(dt);
}

// ------------------------------------------------------------------ rain
// A cheap rain volume that rides with the camera: line streaks recycled in a box around the
// player, plus a wet pass over the city materials so the asphalt and facades pick up the
// neon instead of reading like dry concrete.
let rain = null;
function addRain() {
  if (rain) return;
  // Rain reads as rain when the streaks are short, slanted by the wind and not all the same:
  // the old sheet of long bright lines looked like scratches on the lens, not weather.
  const N = 3000;
  const pos = new Float32Array(N * 6);
  const vel = new Float32Array(N);
  const SLANT = 0.14;                       // wind lean, x drift per unit of fall
  for (let i = 0; i < N; i++) {
    const x = (Math.random() - 0.5) * 36, y = Math.random() * 24, z = (Math.random() - 0.5) * 36;
    const len = 0.30 + Math.random() * 0.55;
    pos[i * 6] = x; pos[i * 6 + 1] = y; pos[i * 6 + 2] = z;
    pos[i * 6 + 3] = x + len * SLANT; pos[i * 6 + 4] = y - len; pos[i * 6 + 5] = z;
    vel[i] = 30 + Math.random() * 16;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.LineBasicMaterial({ color: 0xc8dcf0, transparent: true, opacity: 0.34,
    blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, fog: true });
  const lines = new THREE.LineSegments(g, m);
  lines.frustumCulled = false;
  lines.renderOrder = 2;
  scene.add(lines);
  rain = { lines, pos, vel, N };
  console.log('[r] rain on', N);
}
let rainRing = 0;
/** a raindrop landing, not a round: a small ring that closes in a third of a second */
function rainSplash() {
  if (!splPool.length || !camera) return;
  const s = splPool[splNext]; splNext = (splNext + 1) % SPL_N;
  const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * 8.5;
  s.mesh.position.set(camera.position.x + Math.sin(a) * r, 0.03, camera.position.z + Math.cos(a) * r);
  s.mesh.rotation.set(-Math.PI / 2, 0, Math.random() * 6.28);
  s.s0 = 0.05; s.grow = 0.38; s.life = 0.30;
  s.mesh.scale.setScalar(s.s0);
  s.mat.opacity = 0.55;
  s.mesh.visible = true;
  s.t = 0;
}

function updateRain(dt) {
  if (!rain) return;
  const { pos, vel, N, lines } = rain;
  for (let i = 0; i < N; i++) {
    let y = pos[i * 6 + 1] - vel[i] * dt;
    if (y < 0) y += 24;
    const len = 0.30 + (vel[i] - 30) / 16 * 0.55;
    pos[i * 6 + 1] = y;
    pos[i * 6 + 4] = y - len;
    pos[i * 6] = pos[i * 6 + 3] - len * 0.14;
  }
  lines.position.set(camera.position.x, 0, camera.position.z);
  lines.geometry.attributes.position.needsUpdate = true;
  rainRing += dt;
  while (rainRing > 0.055) { rainRing -= 0.055; rainSplash(); }
}
/** The street after rain: dark, low roughness and enough metalness to carry the sky, so the
 *  sunset lands on it as a sheen instead of the flat grey plate it was. */
function wetGround(g) {
  if (!g) return 0;
  let n = 0;
  g.traverse(o => {
    if (!o.isMesh || !o.material) return;
    const m = o.material;
    if (m.roughness == null) return;
    if (!m.userData || !m.userData.wet0) {
      m.userData = m.userData || {};
      m.userData.wet0 = { r: m.roughness, mt: m.metalness, c: m.color ? m.color.clone() : null, e: m.envMapIntensity };
    }
    if (o.parent === g && o.material === m && m.transparent) { m.opacity = 0.42; m.roughness = 0.18; m.metalness = 0.55; m.envMapIntensity = 2.2; n++; return; }
    m.roughness = 0.16; m.metalness = 0.6; m.envMapIntensity = 2.2;
    if (m.color) m.color.multiplyScalar(0.62);
    m.needsUpdate = true; n++;
  });
  return n;
}

function wetCity() {
  if (!worldGroup) return 0;
  let n = 0;
  worldGroup.traverse(o => {
    if (!o.isMesh || o.name === 'city-proxy') return;
    const m = o.material;
    if (!m) return;
    for (const mm of (Array.isArray(m) ? m : [m])) {
      if (!mm) continue;
      if (mm.roughness != null) { mm.roughness = Math.min(mm.roughness, 0.22); mm.metalness = Math.max(mm.metalness || 0, 0.35); mm.envMapIntensity = 1.6; mm.needsUpdate = true; n++; }
      else if (mm.shininess != null) { mm.shininess = 80; mm.specular = new THREE.Color(0x46525e); mm.needsUpdate = true; n++; }
    }
  });
  return n;
}

// ------------------------------------------------------------------ quality governor
// Measured on a software renderer: Tokyo's frame time is per-pixel shading, not triangles
// (hiding half the city changed nothing; halving the resolution and simplifying materials
// changed everything). So the game steps itself down until the frame holds: render scale
// first, then a cheaper material path, then the floor of the render scale.
let qStep = 0, qFrames = 0, qTime = 0;
const Q_STEPS = ['full', 'render 0.7', 'simple materials', 'render 0.5'];
function applyQualityStep(step) {
  const vp = viewport();
  if (step === 1) { renderer.setPixelRatio(0.7); renderer.setSize(vp.w, vp.h); }
  if (step === 2) simplifyWorldMaterials();
  if (step === 3) { renderer.setPixelRatio(0.6); renderer.setSize(vp.w, vp.h); }
  console.log('[q] step', step, Q_STEPS[step] || '');
}
function simplifyWorldMaterials() {
  // Phong, not Lambert: it keeps a specular highlight, so wet asphalt and glass still catch
  // the street lights, at a fraction of the per-pixel cost of the standard PBR path. Base
  // colour and emissive maps stay, which is what carries the neon.
  const cache = new Map();
  let n = 0;
  if (!worldGroup) return 0;
  worldGroup.traverse(o => {
    if (!o.isMesh || o.name === 'city-proxy') return;
    const m = o.material;
    if (!m) return;
    const conv = (Array.isArray(m) ? m : [m]).map(mm => {
      if (!mm || mm.isMeshPhongMaterial || mm.isMeshBasicMaterial || mm.isMeshLambertMaterial) return mm;
      if (cache.has(mm)) return cache.get(mm);
      const glossy = mm.roughness != null ? 1 - mm.roughness : 0.4;
      const l = new THREE.MeshPhongMaterial({
        color: mm.color ? mm.color.clone() : 0xffffff,
        map: mm.map || null,
        emissive: mm.emissive ? mm.emissive.clone() : 0x000000,
        emissiveMap: mm.emissiveMap || null,
        emissiveIntensity: Math.min(2.2, (mm.emissiveIntensity != null ? mm.emissiveIntensity : 1) * 1.35),
        specular: new THREE.Color(0x2a3038).multiplyScalar(0.4 + glossy * 0.9),
        shininess: 18 + glossy * 70,
        transparent: !!mm.transparent,
        opacity: mm.opacity != null ? mm.opacity : 1,
        side: mm.side,
        alphaTest: mm.alphaTest || 0,
      });
      cache.set(mm, l); n++;
      return l;
    });
    o.material = Array.isArray(m) ? conv : conv[0];
  });
  // the environment map only lights standard materials, so put the light back by hand
  scene.traverse(o => { if (o.isHemisphereLight) o.intensity *= 1.25; if (o.isDirectionalLight) o.intensity *= 1.12; });
  return n;
}
const Q_FORCE = new URLSearchParams(location.search).get('q');
let qLast = 0;
function qualityTick() {
  if (Q_FORCE !== null && qStep < 99) { qStep = 99; const n = Number(Q_FORCE) || 0; if (n) applyQualityStep(n); return; }
  if (qStep >= 3 || state.phase !== 'play' || state.mode === 'war') return;
  const now = performance.now();
  if (!qLast) { qLast = now; return; }
  qFrames++;
  const el = (now - qLast) / 1000;
  if (el < 2.5) return;
  const fps = qFrames / el;
  qFrames = 0; qLast = now;
  if (fps >= 24) { qStep = 3; return; }        // holding: stop sampling
  qStep++;
  applyQualityStep(qStep);
}

function loop() {
  requestAnimationFrame(loop);
  if (state.freeze) { clock.getDelta(); return; }   // a manual render is on screen (screenshots)
  const dt = Math.min(clock.getDelta(), 0.05);
  qualityTick();
  updateRain(dt);
  updateImpacts(dt);
  simulate(dt);
  renderer.localClippingEnabled = true;
  renderer.autoClear = true;
  renderer.render(scene, camera);
  if (state.phase === 'play' && state.mode !== 'war') {
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.toneMappingExposure = weaponExposure;   // the studio recipe is calibrated at 1.25
    renderer.render(weaponScene, weaponCam);
    renderer.toneMappingExposure = 1.05;      // the city is calibrated at 1.05
    renderer.autoClear = true;
  }
}

// ------------------------------------------------------------------ online
function makeRemoteAvatar(name) {
  if (state.mode === 'war') return makeRemoteTank(name);
  const src = assets.gltf.hero || assets.gltf.swat;   // his own model: the other player sees Velikan
  if (!src) return null;
  const g = skelClone(src.scene);
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false; } });
  g.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(g);
  const bs = bb.getSize(new THREE.Vector3());
  if (bs.y > 0.001) {
    g.scale.setScalar(1.85 / bs.y);
    const bb2 = new THREE.Box3().setFromObject(g);
    g.position.y = -bb2.min.y;
  }
  const mixer = new THREE.AnimationMixer(g);
  const clip = src.animations.find(c => /idle_gun|idle/i.test(c.name));
  const act = clip ? mixer.clipAction(clip) : null;
  if (act) act.play();
  scene.add(g);
  return { group: g, mixer, act, name, pos: new THREE.Vector3(0, -99, 0), ry: 0, hp: 100 };
}

/** a friend in a war room drives a tank, not a soldier: same model, his own flag, turret on you */
function makeRemoteTank(name) {
  const team = 1 - mySide();                      // the friend is always the other flag
  const src = (team === 0 ? assets.gltf.tankA : assets.gltf.tankB) || assets.gltf.tankA;
  if (!src) return null;
  const t = new Tank(src, { team, flagTex: team === 0 ? assets.tex.flagEG : assets.tex.flagAR, name, colliders: null });
  t.group.position.set(0, -99, 0);
  worldGroup ? worldGroup.add(t.group) : scene.add(t.group);
  return { group: t.group, tank: t, mixer: t.mixer, name, pos: new THREE.Vector3(0, -99, 0), ry: 0, hp: 100, armour: TANK.armour, alive: true, isTank: true };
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
  if (r.tank) { r.tank.pos.set(r.pos.x, 0, r.pos.z); r.tank.yaw = r.ry; r.tank.sync(); }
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
    setTimeout(maybeDuel, 900);
    const where = m && m.room && m.room.code ? `الغرفة ${m.room.code}` : 'التليفون التاني';
    const n = (m && m.players && m.players.length) || 1;
    $('netStat').textContent = `متصل بـ${where} — ${n} لاعب`;
  });
  net.on('players', ps => {
    $('netStat').textContent = `${ps.size} لاعب في الغرفة`;
    // a room plays one map: tell the guest which one, so a war room puts both players in tanks
    if (ps.size > 1 && state.map && net.ws && net.ws.readyState === 1) {
      const now = performance.now();
      if (now - (net.__mapSent || 0) > 2500) { net.__mapSent = now; net.sendEvent('MAP|' + state.map); }
      // a friend is here: the war becomes a duel, so the bot tanks go away
      if (state.mode === 'war' && war && war.enemies && war.enemies.length && !war.__duel) {
        war.__duel = true;
        resetMatch();
      }
    }
    for (const p of ps.values()) if (!net.me || p.id !== net.me.id) ensureRemote(p);
    for (const id of [...remotes.keys()]) if (!ps.has(id)) { const r = remotes.get(id); scene.remove(r.group); remotes.delete(id); }
  });
  net.on('pos', p => { ensureRemote(p); });
  net.on('event', ev => {
    const parts = String(ev.payload).split('|');
    if (parts[0] === 'HIT') {
      state.hitRecv = (state.hitRecv || 0) + 1;
      const [_, target, dmg] = parts;
      if (net.me && target === net.me.name) onPlayerHit(Number(dmg) || 12);
    } else if (parts[0] === 'BOOM') {
      // a friend's shell: the blast that hurts is his own HIT event, this one is the picture
      const [_, x, y, z, dx, dy, dz] = parts;
      const at = new THREE.Vector3(+x, +y, +z);
      const dir = new THREE.Vector3(+dx, +dy, +dz).normalize();
      state.boomRecv = (state.boomRecv || 0) + 1;
      if (war) war.remoteShell(at, dir, 1);
      if (sfx) sfx.play('shot4', { gain: 0.6, rate: 0.6 });
    } else if (parts[0] === 'MAP') {
      const id = parts[1];
      if (id && MAPS.some(m => m.id === id) && state.map !== id) startMatch('solo', false, id);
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
