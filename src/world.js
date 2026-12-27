// world.js — downloads, map assembly, collision. Every visible asset is a downloaded,
// authored file (see assets/manifest.json for URL + licence of each one).
import * as THREE from 'three';
import { BAKED_SPAWNS } from './spawns.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const A = './assets/';
const MODELS = {
  mpx: 'models/gun-mpx.glb',
  animRifle: 'models/animated-rifle.glb',
  sniper: 'models/sniper-ph.glb',
  p320: 'models/gun-p320.glb',
  precision: 'models/gun-precision.glb',
  swat: 'models/char-swat.glb',
  chainlink: 'models/chainlink.glb',
  barrier: 'models/barrier-1.glb',
  barrier2: 'models/barrier-2.glb',
  crate: 'models/crate-wood.glb',
  crateOld: 'models/crate-old.glb',
  ammoBox: 'models/ammo-box.glb',
  barrel: 'models/barrel-1.glb',
  barrel3: 'models/barrel-3.glb',
  jerrycan: 'models/jerrycan.glb',
  pipes: 'models/pipes.glb',
  lamp: 'models/street-lamp.glb',
  wallLamp: 'models/wall-lamp.glb',
  gate: 'models/iron-gate.glb',
  containerRed: 'models/container-red.glb',
  containerGreen: 'models/container-green.glb',
  containerBlue: 'models/container-blue.glb',
  grenade: 'models/grenade.glb',
  sandbag: 'models/prop-sandbag.glb',
  fpRifle: 'models/fp-rifle.glb',
  fortWall: 'models/fort-wall.glb',
  tankA: 'models/tank-leopard.glb',
  weaponsPack: 'models/weapons-pack.glb',
  hero: 'models/player-velikan.glb',
  tankB: 'models/tank-b.glb',
};

// bot spawn ring, in the units of the map that is loaded: a city map scaled to real size
// needs its bots spread over the whole block, not stacked around the middle
const BASE_SPAWNS = [
  new THREE.Vector3(0, 0, 26), new THREE.Vector3(-9, 0, 22), new THREE.Vector3(9, 0, 22),
  new THREE.Vector3(-21, 0, -22), new THREE.Vector3(21, 0, -22), new THREE.Vector3(0, 0, -24),
  new THREE.Vector3(-26, 0, 0), new THREE.Vector3(26, 0, 0),
];
export const SPAWNS = BASE_SPAWNS.map(v => v.clone());
export function setSpawnRing(k) {
  for (let i = 0; i < BASE_SPAWNS.length; i++) SPAWNS[i].copy(BASE_SPAWNS[i]).multiplyScalar(k);
}

// The two city maps are 9 MB between them, and a phone on mobile data should not have to
// download a map it never picks. They load the first time that map is chosen, not at boot.
// One map ships now: Tokyo. The desert city stays in the repo (assets/models/map-desert.glb)
// but it is neither prefetched nor in the archive, so nothing may ask for it.
const LAZY_MAPS = {
  tokyo: ['tokyoCity', 'models/map-tokyo.glb'],
  highway: ['highwayMap', 'models/map-highway.glb'],
};
let lazyLoader = null;
export function mapAssetLoaded(assets, id) {
  const e = LAZY_MAPS[id];
  return !e || !!(assets.gltf && assets.gltf[e[0]]);
}
// Once the menu is up and the phone is idle, pull the city maps down in the background so
// the service worker has them cached: a hotspot guest with no internet still gets every map.
export function prefetchMapFiles() {
  const paths = Object.values(LAZY_MAPS).map(e => A + e[1]);
  return Promise.all(paths.map(p => fetch(p, { cache: 'force-cache' })
    .then(r => (r && r.ok ? r.arrayBuffer() : null))
    .catch(() => null)));
}

export async function ensureMapAssets(assets, id) {
  const e = LAZY_MAPS[id];
  if (!e) return;
  const [key, path] = e;
  if (assets.gltf[key]) return;
  if (!lazyLoader) {
    lazyLoader = new GLTFLoader();
    lazyLoader.setMeshoptDecoder(MeshoptDecoder);
    lazyLoader.setDRACOLoader(new DRACOLoader().setDecoderPath(A + 'lib/jsm/libs/draco/gltf/'));
  }
  await new Promise(res => lazyLoader.load(A + path,
    g => { assets.gltf[key] = g; console.log('[t] map parsed', id); res(); },
    undefined,
    err => { console.warn('map asset failed', path, (err && (err.message || err.type || err)) + ' ' + (err && err.target && err.target.status)); res(); }));
}

export async function loadAssets(onProgress) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const entries = Object.entries(MODELS);
  const out = {};
  let done = 0;
  await Promise.all(entries.map(([k, p]) => new Promise((res, rej) => {
    loader.load(A + p, g => {
      out[k] = g;
      done++;
      onProgress && onProgress(done / entries.length);
      res();
    }, undefined, e => { console.warn('asset failed', p, e); done++; res(); });
  })));
  const tex = {};
  const tl = new THREE.TextureLoader();
  const loadTex = (p, srgb) => new Promise(r => tl.load(A + p, t => {
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    r(t);
  }, undefined, () => r(null)));
  tex.groundD = await loadTex('tex/ground_diffuse.jpg', true);
  tex.groundN = await loadTex('tex/ground_nor_gl.jpg', false);
  tex.groundR = await loadTex('tex/ground_rough.jpg', false);
  tex.asphaltD = await loadTex('tex/asphalt_diffuse.jpg', true);
  tex.asphaltN = await loadTex('tex/asphalt_nor_gl.jpg', false);
  tex.asphaltR = await loadTex('tex/asphalt_rough.jpg', false);
  tex.concreteD = await loadTex('tex/concrete_diffuse.jpg', true);
  tex.concreteN = await loadTex('tex/concrete_nor_gl.jpg', false);
  tex.concreteR = await loadTex('tex/concrete_rough.jpg', false);
  tex.flagEG = await loadTex('tex/flags/egypt.png', true);
  tex.flagAR = await loadTex('tex/flags/argentina.png', true);
  for (const f of [tex.flagEG, tex.flagAR]) if (f) f.wrapS = f.wrapT = THREE.ClampToEdgeWrapping;
  const hdri = await new Promise(r => new RGBELoader().load(A + 'sky/sky-1k.hdr',
    t => { t.mapping = THREE.EquirectangularReflectionMapping; r(t); }, undefined, () => r(null)));
  // a neutral photo-studio probe for the held weapon: the sunset sky above is the city's light,
  // not a studio, and it paints the rifle orange instead of showing its own materials
  const hdriStudio = await new Promise(r => new RGBELoader().load(A + 'env/studio-1k.hdr',
    t => { t.mapping = THREE.EquirectangularReflectionMapping; r(t); }, undefined, () => r(null)));
  return { gltf: out, tex, hdri, hdriStudio };
}

const box = new THREE.Box3();
const tmpV = new THREE.Vector3();

/** clone a loaded model, normalise it to a target size on its largest horizontal axis */
function place(src, { x, y, z, ry = 0, size = null, yAlign = 'bottom', stretch = null }) {
  const root = src && src.scene ? src.scene : src;
  const o = root.clone(true);
  const isContainer = /container/i.test(o.name) || (src && src.__isContainer);
  o.traverse(n => {
    if (n.isMesh) {
      n.castShadow = !isContainer; n.receiveShadow = true;
      n.frustumCulled = true;
      if (n.material) { n.material = n.material.clone(); }
    }
  });
  const b = new THREE.Box3().setFromObject(o);
  const s = b.getSize(new THREE.Vector3());
  let k = 1;
  if (size) {
    const horiz = Math.max(s.x, s.z) || 1;
    k = size / horiz;
  }
  o.scale.setScalar(k);
  if (stretch) o.scale.set(k * stretch[0], k * stretch[1], k * stretch[2]);
  // recompute after scaling to align
  o.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(o);
  const yOff = yAlign === 'bottom' ? -b2.min.y : -b2.min.y - (b2.getSize(tmpV).y * 0) ;
  o.position.set(x, y + yOff, z);
  o.rotation.y = ry;
  return o;
}

function ground(size, tex, quality, tint = 0xa8a49e) {
  const g = new THREE.PlaneGeometry(size, size, 1, 1);
  g.rotateZ(0.41);
  const rep = 17.3;
  const m = new THREE.MeshStandardMaterial({
    map: tex.groundD, normalMap: tex.groundN, roughnessMap: tex.groundR,
    roughness: 1, metalness: 0, color: tint,
  });
  const aniso = quality && quality.low ? 2 : 8;
  for (const t of [m.map, m.normalMap, m.roughnessMap]) if (t) { t.repeat.set(rep, rep); t.anisotropy = aniso; t.needsUpdate = true; }
  const mesh = new THREE.Mesh(g, m);
  mesh.rotation.x = -Math.PI / 2;
  mesh.receiveShadow = true;
  // second downloaded texture at a different scale breaks the visible tiling of the first
  const m2 = new THREE.MeshStandardMaterial({
    map: tex.asphaltD, normalMap: tex.asphaltN, roughnessMap: tex.asphaltR,
    transparent: true, opacity: 0.3, roughness: 1, metalness: 0, depthWrite: false, color: 0x8d8a85,
  });
  for (const t of [m2.map, m2.normalMap, m2.roughnessMap]) if (t) { t.repeat.set(6.7, 6.7); t.needsUpdate = true; }
  if (!(quality && quality.low)) {          // second ground layer costs a full extra ground pass
    const overlay = new THREE.Mesh(new THREE.PlaneGeometry(size, size), m2);
    overlay.rotation.x = -Math.PI / 2;
    overlay.rotation.z = 1.1;
    overlay.position.y = 0.012;
    overlay.receiveShadow = true;
    mesh.add(overlay);
  }
  return mesh;
}


// Contact darkening, baked once per map at build time: a soft dark decal under every prop that
// stands on the ground, merged into ONE mesh with ONE material, so it costs a single draw call
// and nothing per frame. Shadows alone still leave props looking pasted on, and a screen-space AO
// pass is not something a Galaxy S8 can pay for. The decal uses a downloaded particle texture
// (dust_01.png) tinted black, so the shape is authored, not generated.
// One validated spawn per map id. A city map can be built before its downloaded model is in
// memory, and that build cannot run the street scan, so it hands out a fallback point that can
// sit inside a building. The cache only ever stores a spawn from a build that had the model, so
// the player is placed from the same point the spawn scan actually verified.
const MAP_SPAWN = {};
export function cachedSpawn(id) { return MAP_SPAWN[id] || null; }

let contactTex = null;
function bakeContactShadows(root, statics, opacity = 0.42) {
  if (!contactTex) {
    contactTex = new THREE.TextureLoader().load('./assets/ui/particles/dust_01.png');
    contactTex.colorSpace = THREE.SRGBColorSpace;
  }
  const geos = [];
  const bb = new THREE.Box3();
  for (const o of statics) {
    if (!o || !o.isMesh || o.name === 'city-proxy') continue;
    bb.setFromObject(o);
    if (!isFinite(bb.min.y) || !isFinite(bb.max.y)) continue;
    const sz = bb.getSize(new THREE.Vector3());
    const foot = Math.max(sz.x, sz.z);
    if (sz.y < 0.5 || foot < 0.7 || foot > 30) continue;   // skip the ground plate and the sky
    if (bb.min.y > 1.6) continue;                          // must actually stand on the ground
    const q = new THREE.PlaneGeometry(foot * 1.5, foot * 1.5);
    q.rotateX(-Math.PI / 2);
    q.translate((bb.min.x + bb.max.x) / 2, 0.015, (bb.min.z + bb.max.z) / 2);
    geos.push(q);
  }
  if (!geos.length) return null;
  const merged = mergeGeometries(geos, false);
  geos.forEach(g => g.dispose());
  if (!merged) return null;
  const m = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({
    map: contactTex, color: 0x000000, transparent: true, opacity,
    depthWrite: false, toneMapped: false,
  }));
  m.renderOrder = 1;
  m.frustumCulled = false;
  root.add(m);
  return m;
}

export function buildWorld(scene, assets, renderer, quality) {
  setSpawnRing(1);   // the hand-built maps are already at human scale
  const low = !!(quality && quality.low);   // weak-phone profile: fewer lights, props, effects
  const S = scene.isScene ? scene : null;   // a plain Group means the caller owns background/fog
  const { gltf, tex, hdri } = assets;
  const statics = [];
  const containers0mark = (arr) => { arr.forEach(c => { if (c) c.__isContainer = true; }); return arr; };
  const add = o => { scene.add(o); o.traverse(n => { if (n.isMesh) statics.push(n); }); return o; };

  // ---- sky + light
  if (hdri && S) {
    S.background = hdri;
    S.backgroundIntensity = 0.34;
    S.environment = hdri;
    S.environmentIntensity = 0.55;
  } else if (S) {
    S.background = new THREE.Color(0x2a2b33);
  }
  const fog = new THREE.Fog(0x4a3d33, 34, 120);
  if (S) S.fog = fog;

  const sun = new THREE.DirectionalLight(0xffb070, 3.1);
  sun.position.set(-38, 26, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(low ? 512 : 1024, low ? 512 : 1024);
  const d = 46;
  sun.shadow.camera.left = -d; sun.shadow.camera.right = d;
  sun.shadow.camera.top = d; sun.shadow.camera.bottom = -d;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 140;
  sun.shadow.bias = -0.0009;
  sun.shadow.normalBias = 0.03;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);
  const hemi = new THREE.HemisphereLight(0x9db4d4, 0x3a2c1e, 0.95);
  scene.add(hemi);
  // rim light from behind the player's shoulder line so characters separate from the boxes
  // (the low profile folds these into the hemisphere light: every extra light is per-pixel cost)
  const rim = new THREE.DirectionalLight(0x9fc4ff, low ? 1.9 : 1.5);
  rim.position.set(18, 12, 26);
  scene.add(rim);                       // kept on phones: it is what separates the bots from the boxes
  if (!low) {
    const fill = new THREE.DirectionalLight(0xffd9b0, 0.7);
    fill.position.set(-10, 6, 10);
    scene.add(fill);
  } else {
    hemi.intensity = 1.25;
  }

  // ---- ground
  const G = 84;
  const g = ground(G, tex, quality);
  scene.add(g); statics.push(g);
  g.children.forEach(c => { if (c.isMesh) c.raycast = () => {}; });

  // ---- perimeter: a wall of stacked containers (the yard's outer wall)
  const containers0 = containers0mark([gltf.containerRed, gltf.containerGreen, gltf.containerBlue]);
  const CWALL = 6.15;
  const ring = [];
  for (let i = -4.5; i <= 4.5; i++) {
    if (i === 0) continue;                     // gate gap on the north side
    ring.push([i * CWALL, -30.5, 0]);
    ring.push([i * CWALL, 30.5, 0]);
    ring.push([-30.5, i * CWALL, Math.PI / 2]);
    ring.push([30.5, i * CWALL, Math.PI / 2]);
  }
  let ri = 0;
  for (const [x, z, ry] of ring) {
    for (let lvl = 0; lvl < 2; lvl++) {
      const o = place(containers0[(ri + lvl) % 3], { x, y: lvl * 2.6, z, ry, size: CWALL * 1.02 });
      o.scale.y *= (2.6 / Math.max(0.01, new THREE.Box3().setFromObject(o).getSize(tmpV).y)) * 1.0;
      o.scale.y = Math.min(o.scale.y, o.scale.y);
      add(o);
    }
    ri++;
  }
  // gate leaves at the north opening
  add(place(gltf.gate, { x: -3.4, y: 0, z: -30.5, ry: 0, size: 3.4 }));
  add(place(gltf.gate, { x: 3.4, y: 0, z: -30.5, ry: 0, size: 3.4 }));

  // ---- container yard: two stacked clusters per quadrant + long alleys
  const containers = [gltf.containerRed, gltf.containerGreen, gltf.containerBlue];
  const CL = 6.1, CW = 2.44, CH = 2.6;
  const stack = (x, z, ry, level, ci, tilt = 0) => {
    const o = place(containers[ci % 3], { x, y: level * CH, z, ry, size: CL });
    o.traverse(n => {
      if (n.isMesh && n.material) {
        n.material.color.multiplyScalar(0.40 + Math.random() * 0.14);
        n.material.color.lerp(new THREE.Color(0x6b6f74), 0.22);
        n.material.roughness = Math.min(1, (n.material.roughness ?? 0.8) + 0.12);
        n.material.metalness = 0.25;
      }
    });
    o.scale.y *= CH / Math.max(0.001, new THREE.Box3().setFromObject(o).getSize(tmpV).y) * (new THREE.Box3().setFromObject(o).getSize(tmpV).y / CH);
    o.rotation.z = tilt;
    add(o);
    return o;
  };
  const layout = [
    // central block (two rows of containers, a narrow gap between them)
    [-3.2, -3.4, 0, 0], [-3.2, -3.4, 0, 2],
    [3.2, -3.4, 0, 1], [3.2, -3.4, 0, 0],
    [0, -9.6, Math.PI / 2, 2], [0, -9.6, Math.PI / 2, 1],
    // north cluster
    [-14, -15, 0, 1], [-14, -15, 0, 0], [-20.4, -15, 0, 2],
    [14, -15, 0, 0], [14, -15, 0, 2], [20.4, -15, 0, 1],
    // south cluster (flanks the spawn, leaves the middle open)
    [-16, 14, Math.PI / 2, 2], [-16, 14, Math.PI / 2, 1],
    [16, 14, Math.PI / 2, 0], [16, 14, Math.PI / 2, 2],
    // side walls
    [-24, 2, Math.PI / 2, 1], [-24, 2, Math.PI / 2, 0],
    [24, 2, Math.PI / 2, 2], [24, 2, Math.PI / 2, 1],
    [-24, 8.2, Math.PI / 2, 0], [24, 8.2, Math.PI / 2, 1],
  ];
  const levelCount = {};
  for (const [x, z, ry, ci] of layout) {
    const key = `${x},${z}`;
    const lvl = levelCount[key] = (levelCount[key] ?? -1) + 1;
    stack(x, z, ry, lvl, ci);
  }

  // ---- cover: concrete barriers, crates, barrels
  const cover = [
    // central block edges
    [gltf.barrier, -6.6, -6.6, 0.2, 2.2], [gltf.barrier2, -6.2, -4.2, 0.2, 2.2],
    [gltf.barrier, 6.6, -6.6, -0.2, 2.2], [gltf.barrier2, 6.2, -4.2, -0.2, 2.2],
    [gltf.crate, 0, -5.0, 0.3, 1.2], [gltf.crateOld, 1.3, -5.2, -0.4, 1.2],
    // alley cover
    [gltf.barrier, -10, 4, 1.2, 2.2], [gltf.barrier2, 10, 4, -1.2, 2.2],
    [gltf.barrier, 0, 8.5, 0.05, 2.2], [gltf.barrier2, 1.9, 8.7, 0.05, 2.2],
    [gltf.barrier, -19, -6, 0.4, 2.2], [gltf.barrier2, 19, -6, -0.4, 2.2],
    [gltf.barrier, -8, -20, 0.9, 2.2], [gltf.barrier2, 8, -20, -0.9, 2.2],
    // crates
    [gltf.crate, -9, 12, 0.3, 1.2], [gltf.crate, -10.3, 12.3, -0.2, 1.2], [gltf.crateOld, -9.6, 13.4, 0.6, 1.2],
    [gltf.crate, 11, -8, 1.0, 1.2], [gltf.crateOld, 12.2, -8.4, 0.4, 1.2],
    [gltf.crateOld, -20, 20, 0.4, 1.2], [gltf.crate, -21.2, 19.6, 0.9, 1.2],
    [gltf.crate, 20, 22, 0.2, 1.2], [gltf.crateOld, 21.1, 22.4, 0.7, 1.2],
    // barrels + jerrycans
    [gltf.barrel, 4, 12, 0, 0.62], [gltf.barrel3, 4.9, 12.4, 0, 0.62], [gltf.barrel, 4.4, 13.3, 0, 0.62],
    [gltf.barrel3, -12, -9, 0, 0.62], [gltf.barrel, -12.9, -9.3, 0, 0.62],
    [gltf.barrel, 21, 16, 0, 0.62], [gltf.barrel3, 21.7, 16.6, 0, 0.62],
    [gltf.barrel, -4, -16, 0, 0.62], [gltf.barrel3, -4.8, -16.4, 0, 0.62],
    [gltf.jerrycan, 6.6, -18, 0.4, 0.5], [gltf.jerrycan, 7.2, -18.4, 1.1, 0.5],
    [gltf.ammoBox, -2, 14, 0.7, 0.6], [gltf.ammoBox, -2.6, 14.4, 0.2, 0.6],
    [gltf.ammoBox, 8, 0.5, 0.2, 0.6], [gltf.ammoBox, -8, -1.5, 0.9, 0.6],
  ];
  let ci = 0;
  for (const [m, x, z, ry, s] of cover) {
    // the low profile keeps every other small prop: same cover rhythm, half the draw calls
    if (low && (ci++ % 2)) continue;
    add(place(m, { x, y: 0, z, ry, size: s }));
  }

  // ---- props: pipes, lamps, gate
  add(place(gltf.pipes, { x: -26, y: 0, z: 2, ry: Math.PI / 2, size: 6 }));
  add(place(gltf.pipes, { x: 25, y: 0, z: -2, ry: -Math.PI / 2, size: 5 }));
  // warm practical lights hanging over the yard (light objects are not art assets)
  if (!low) for (const [x, z] of [[-14, 14], [14, 14], [-14, -18], [14, -18]]) {
    const p = new THREE.PointLight(0xffb066, 18, 22, 2.0);
    p.position.set(x, 5.4, z);
    scene.add(p);
  }

  // ---- BVH for every static mesh (bullets + player collision)
  for (const m of statics) {
    if (m.geometry && !m.geometry.boundsTree) {
      try { m.geometry.computeBoundsTree(); } catch (e) { /* non-indexed fallback */ }
    }
  }

  try { const cs = bakeContactShadows(scene, statics); console.log('[t] contact shadows yard', cs ? 'ok' : 'none'); } catch (e) { console.warn('[t] contact shadows yard failed', e && e.message); }
  return { statics, sun, groundMesh: g, fog, env: hdri };
}

/** flag on a pole: the two sides are Egypt and Argentina, so each base carries its flag */
function flagPole(tex, x, z, h = 9) {
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, h, 8),
    new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.45, metalness: 0.75 }));
  pole.position.y = h / 2;
  pole.castShadow = true;
  g.add(pole);
  if (tex) {
    const cloth = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.2, 12, 6),
      new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.9, metalness: 0 }));
    cloth.position.set(1.75, h - 1.5, 0);
    cloth.castShadow = true;
    g.add(cloth);
    g.userData.cloth = cloth;
  }
  g.position.set(x, 0, z);
  return g;
}

/** WAR MAP — an open desert field, a base at each end, cover in the middle. */
export function buildWarWorld(root, assets, renderer, quality) {
  setSpawnRing(1);
  const low = !!(quality && quality.low);
  const S = root.isScene ? root : null;
  const { gltf, tex, hdri } = assets;
  const statics = [];
  const add = o => { root.add(o); o.traverse(n => { if (n.isMesh) statics.push(n); }); return o; };

  if (hdri && S) {
    S.background = hdri;
    S.backgroundIntensity = 0.30;
    S.environment = hdri;
    S.environmentIntensity = 0.50;
  } else if (S) S.background = new THREE.Color(0x6d5a3c);
  const fog = new THREE.Fog(0x9c8258, 70, 230);
  if (S) S.fog = fog;

  const sun = new THREE.DirectionalLight(0xffd0a0, 3.4);
  sun.position.set(52, 40, -34);
  sun.castShadow = true;
  sun.shadow.mapSize.set(low ? 512 : 1024, low ? 512 : 1024);
  const d = 80;
  sun.shadow.camera.left = -d; sun.shadow.camera.right = d;
  sun.shadow.camera.top = d; sun.shadow.camera.bottom = -d;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 240;
  sun.shadow.bias = -0.0009;
  sun.shadow.normalBias = 0.04;
  sun.shadow.camera.updateProjectionMatrix();
  root.add(sun);
  root.add(new THREE.HemisphereLight(0xc9d8f0, 0x8a6a3c, low ? 1.15 : 0.9));

  // ---- desert floor: the downloaded ground texture tinted sand, plus the asphalt overlay for grit
  const G = 170;
  const g = ground(G, tex, quality, 0xd9b487);
  root.add(g); statics.push(g);
  g.children.forEach(c => { if (c.isMesh) c.raycast = () => {}; });

  // ---- the two bases (south = Egypt, north = Argentina)
  const flags = [];
  for (const [z, flagTex, side] of [[56, tex.flagEG, 0], [-56, tex.flagAR, 1]]) {
    const f = flagPole(flagTex, side ? -13 : 13, z + (side ? -8 : 8), 9.5);
    add(f);
    flags.push(f);
    // sandbag ring and a wall of fort pieces shielding the spawn
    for (let i = -4; i <= 4; i++) {
      if (Math.abs(i) < 2) continue;             // a gap to drive through
      const x = i * 5.2;
      const zz = z + (side ? -11 : 11);
      if (gltf.barrier) add(place(i % 2 ? gltf.barrier : gltf.barrier2, { x, y: 0, z: zz, ry: side ? 0 : Math.PI, size: 4.6 }));
      if (gltf.propSandbag || gltf.sandbag) add(place(gltf.sandbag || gltf.propSandbag, { x: x + 2.2, y: 0, z: zz + (side ? -1 : 1), ry: 0.2, size: 1.6 }));
    }
    if (gltf.fortWall) for (let i = -3; i <= 3; i++) {
      if (Math.abs(i) < 2) continue;
      add(place(gltf.fortWall, { x: i * 9.5, y: 0, z: z + (side ? -20 : 20), ry: side ? 0 : Math.PI, size: 8.5 }));
    }
  }

  // ---- midfield cover: container clusters, crates, barrels, a fenced compound
  const containers = [gltf.containerRed, gltf.containerGreen, gltf.containerBlue];
  const cluster = (x, z, ry, n = 2, level = 1) => {
    for (let l = 0; l < level; l++) for (let i = 0; i < n; i++) {
      const o = place(containers[(i + l) % 3], { x: x + i * 6.2 * Math.cos(ry), y: l * 2.6, z: z - i * 6.2 * Math.sin(ry), ry, size: 6.15 });
      o.traverse(nn => { if (nn.isMesh && nn.material) { nn.material.color.multiplyScalar(0.5 + Math.random() * 0.2); nn.material.metalness = 0.2; } });
      add(o);
    }
  };
  cluster(-22, 18, 0, 2, 1);
  cluster(20, 12, Math.PI / 2, 2, 1);
  cluster(-16, -20, 0, 3, 1);
  cluster(24, -26, Math.PI / 2, 2, 1);
  cluster(2, 0, Math.PI / 2, 2, 1);

  const mid = [
    [gltf.barrier, -6, 26, 0.2, 2.4], [gltf.barrier2, 6, 24, -0.3, 2.4],
    [gltf.barrier, -10, -6, 1.1, 2.4], [gltf.barrier2, 12, -8, -1.0, 2.4],
    [gltf.barrier, 30, 34, 0.5, 2.4], [gltf.barrier2, -30, 30, -0.5, 2.4],
    [gltf.crate, -3, 34, 0.3, 1.3], [gltf.crateOld, -4.3, 34.5, -0.4, 1.3],
    [gltf.crate, 15, 30, 0.8, 1.3], [gltf.crateOld, 16.2, 29.4, 0.2, 1.3],
    [gltf.barrel, 8, 40, 0, 0.66], [gltf.barrel3, 8.8, 40.5, 0, 0.66], [gltf.barrel, -8, 42, 0, 0.66],
    [gltf.barrel3, -34, -12, 0, 0.66], [gltf.barrel, 34, 6, 0, 0.66],
    [gltf.jerrycan, -14, 44, 0.4, 0.55], [gltf.jerrycan, 20, 44, 1.1, 0.55],
    [gltf.ammoBox, 4, 46, 0.7, 0.65], [gltf.ammoBox, -4, 46.4, 0.2, 0.65],
    [gltf.ammoBox, 6, -44, 0.7, 0.65], [gltf.ammoBox, -6, -44.4, 0.2, 0.65],
  ];
  let ci = 0;
  for (const [m, x, z, ry, s] of mid) {
    if (!m) continue;
    if (low && (ci++ % 2)) continue;
    add(place(m, { x, y: 0, z, ry, size: s }));
  }
  // a chain-link compound wall on the east side, and pipes on the west
  if (gltf.chainlink) for (let i = -2; i <= 2; i++) add(place(gltf.chainlink, { x: 40, y: 0, z: i * 8, ry: Math.PI / 2, size: 8 }));
  if (gltf.pipes) { add(place(gltf.pipes, { x: -40, y: 0, z: -4, ry: Math.PI / 2, size: 7 })); add(place(gltf.pipes, { x: 40, y: 0, z: -30, ry: -Math.PI / 2, size: 6 })); }
  if (gltf.lamp) for (const [x, z] of [[-14, 30], [14, -30], [-38, -34], [38, 30]]) add(place(gltf.lamp, { x, y: 0, z, ry: 0, size: 5.4 }));

  for (const m of statics) {
    if (m.geometry && !m.geometry.boundsTree) {
      try { m.geometry.computeBoundsTree(); } catch (e) { /* non-indexed fallback */ }
    }
  }

  return { statics, sun, groundMesh: g, fog, env: hdri, flags, bases: [{ z: 52, team: 0 }, { z: -54, team: 1 }] };
}

// ------------------------------------------------------------------ the map set
// Each map is the same downloaded prop kit rearranged, with its own palette, ground
// tint and light: that is what makes the layouts read as different places without
// adding megabytes to the download.
export const MAPS = [
  { id: 'yard',      name: 'ساحة الحاويات', kind: 'yard' },
  { id: 'warehouse', name: 'المستودع',      kind: 'map' },
  { id: 'market',    name: 'السوق القديم',   kind: 'map' },
  { id: 'port',      name: 'الميناء',        kind: 'map' },
  { id: 'fort',      name: 'القلعة',         kind: 'map' },
  { id: 'garage',    name: 'الموقف',         kind: 'map' },
  { id: 'desert',    name: 'المدينة الصحراوية', kind: 'map' },
  { id: 'tokyo',     name: 'طوكيو',          kind: 'map' },
  { id: 'highway',   name: 'الطريق السريع',   kind: 'map' },
  { id: 'war',       name: 'حرب الدبابات',   kind: 'war' },
];

const PALETTE = {
  // sky/fog/sun per map: the place has to read differently at a glance, not just in the layout
  warehouse: { sky: 0x121a26, fog: [0x141c28, 12, 88], sun: [0xb6cbe8, 2.1], hemi: [0x4a5d78, 0x1a140e, 1.9], ground: 0x7b7f83, night: true,  bg: 0.12, envI: 0.35, spawn: [0, 0, 32, 0] },
  market:    { sky: 0x7a4222, fog: [0x6b3a1e, 22, 96], sun: [0xff9a4a, 2.4],  hemi: [0xd8a878, 0x3a2a1c, 0.8],  ground: 0xb08a5c, night: false, bg: 0.20, envI: 0.35, spawn: [0, 0, 30, 0] },
  port:      { sky: 0x9fb6cc, fog: [0x9db2c6, 40, 155], sun: [0xffe0bc, 3.0], hemi: [0xc4d6ea, 0x4a4030, 0.95], ground: 0x8f8f88, night: false, bg: 0.26, envI: 0.45, spawn: [0, 0, 34, 0] },
  desert:    { sky: 0xd8b98c, fog: [0xdcc39a, 40, 190], sun: [0xfff0d0, 4.4], hemi: [0xf0dcb8, 0x8a6a3c, 0.9], ground: 0xc8a878, night: false, bg: 0.28, envI: 0.5, spawn: [0, 0, 30, 0] },
  tokyo:     { sky: 0x101a2b, fog: [0x17243a, 8, 112], sun: [0xb3c2dc, 1.55], hemi: [0x9dc0f0, 0x1a1a22, 1.95], ground: 0x3c4657, night: true,  bg: 0.12, envI: 0.52, spawn: [0, 0, 30, 0], sunPos: [-72, 15, -30] },
  garage:    { sky: 0x0c1512, fog: [0x0e1a16, 12, 80], sun: [0xb9e6cc, 2.7], hemi: [0x3a6a56, 0x17110b, 2.4], ground: 0x787b74, night: true, bg: 0.13, envI: 0.34, spawn: [0, 0, 28, 0] },
  highway:   { sky: 0x9fb3c8, fog: [0x9fb3c8, 120, 520], sun: [0xfff2dc, 3.0], hemi: [0xcfe0f2, 0x4a4a44, 1.0], ground: 0x6f7276, night: false, bg: 0.30, envI: 0.50, spawn: [0, 0, 30, 0], sunPos: [-120, 95, 40] },
  fort:      { sky: 0xc4d6e8, fog: [0xd6c6a4, 55, 190], sun: [0xfff4dc, 4.2], hemi: [0xd6e4f5, 0x8a6a3c, 0.85], ground: 0xd2ab7c, night: false, bg: 0.30, envI: 0.50, spawn: [0, 0, 26, 0] },
};

/** maps 3..6: same yard footprint, four different places */
export function buildMapWorld(root, assets, renderer, quality, id) {
  const low = !!(quality && quality.low);
  // the two downloaded cities are built at real-world size, so the bot ring has to follow
  setSpawnRing(id === 'desert' ? 131 / 80 : id === 'tokyo' ? 228 / 80 : id === 'highway' ? 170 / 80 : 1);
  const S = root.isScene ? root : null;
  const P = PALETTE[id] || PALETTE.market;
  const { gltf, tex, hdri } = assets;
  const statics = [];
  const add = o => { root.add(o); o.traverse(n => { if (n.isMesh) statics.push(n); }); return o; };

  if (S) {
    // the sky colour is the map's own; the HDRI only lights it (a night yard lit by a sunset
    // HDRI reads as daytime no matter what the lamps do)
    S.background = new THREE.Color(P.sky);
    if (hdri) { S.environment = hdri; S.environmentIntensity = P.envI; }
  }
  const fog = new THREE.Fog(P.fog[0], P.fog[1], P.fog[2]);
  if (S) S.fog = fog;

  const sun = new THREE.DirectionalLight(P.sun[0], P.sun[1]);
  const sp = P.sunPos || [P.night ? -30 : -38, P.night ? 40 : 26, 20];
  sun.position.set(sp[0], sp[1], sp[2]);
  sun.castShadow = true;
  sun.shadow.mapSize.set(low ? 512 : 1024, low ? 512 : 1024);
  const d = 46;
  sun.shadow.camera.left = -d; sun.shadow.camera.right = d;
  sun.shadow.camera.top = d; sun.shadow.camera.bottom = -d;
  sun.shadow.camera.near = 1; sun.shadow.camera.far = 150;
  sun.shadow.bias = -0.0009;
  sun.shadow.normalBias = 0.03;
  sun.shadow.camera.updateProjectionMatrix();
  root.add(sun);
  root.add(new THREE.HemisphereLight(P.hemi[0], P.hemi[1], P.hemi[2]));

  // the ground has to reach the edge of the map: a 131- or 228-unit city on an 84-unit
  // plate leaves him standing on nothing at the edges
  const G = Math.max(84, (id === 'desert' ? 131 : id === 'tokyo' ? 228 : id === 'highway' ? 1010 : 84) * 1.1);
  const g = ground(G, tex, quality, P.ground);
  root.add(g); statics.push(g);
  g.children.forEach(c => { if (c.isMesh) c.raycast = () => {}; });

  const CL = 6.15;
  const cont = [gltf.containerRed, gltf.containerGreen, gltf.containerBlue];
  const placed = [];      // cover: what the spawn should look at
  const blockers = [];    // everything solid, poles included: what the spawn must not stand in
  let forcedSpawn = null; // a map made of one downloaded model picks its own spawn by ray
  // the spawn this map was baked with at build time; the scan below is the safety net only
  const baked = BAKED_SPAWNS[id] || null;
  let SPAWN_NOTE = '';
  let SPAWN_TOP = [];
  let edgeR = 0;          // the walled edge of a fenced map, 0 when the map has none
  let cityBB = null;      // the block's footprint, for the street-spawn scan
  let proxyCells = [];    // solid proxy cells, for a containment test the raycast cannot do
  const box = (m, x, z, ry, size, y = 0) => {
    if (!m) return;
    blockers.push([x, z]);
    if (m !== gltf.lamp && m !== gltf.pipes && m !== gltf.wallLamp) placed.push([x, z]);
    add(place(m, { x, y, z, ry, size }));
  };

  // A map that is one downloaded model (Desert City, Tokyo): scale it to a fixed footprint,
  // set it down on the surface the player actually walks on rather than its lowest vertex
  // (both dioramas carry rock or terrain under the streets), and measure a street spawn.
  const fitModel = (src, footprint, spawnConst, measure) => {
    if (!src) return null;
    const c = src.scene.clone(true);
    const b0 = new THREE.Box3().setFromObject(c);
    const s0 = b0.getSize(new THREE.Vector3());
    c.scale.setScalar(footprint / Math.max(s0.x, s0.z, 0.001));
    const b1 = new THREE.Box3().setFromObject(c);
    c.position.x = -(b1.min.x + b1.max.x) / 2;
    c.position.z = -(b1.min.z + b1.max.z) / 2;
    c.updateMatrixWorld(true);
    const meshes = [];
    c.traverse(n => { if (n.isMesh) meshes.push(n); });
    for (const m of meshes) {
      if (m.geometry && !m.geometry.boundsTree) { try { m.geometry.computeBoundsTree(); } catch (e) { /* ignore */ } }
    }
    // A city model is 200k-500k triangles. Building a BVH over that and raycasting it every
    // frame is what killed weak devices. Collide off a coarse box proxy instead: sample the
    // block on a grid, keep the cells that are solid above street level, merge them into one
    // small mesh. The city itself is then render-only.
    const proxyOf = (bb, cell) => {
      const rc2 = new THREE.Raycaster();
      const geos = [];
      const top = bb.max.y + 4;
      for (let x = bb.min.x + cell * 0.5; x <= bb.max.x; x += cell) {
        for (let z = bb.min.z + cell * 0.5; z <= bb.max.z; z += cell) {
          rc2.set(new THREE.Vector3(x, top, z), new THREE.Vector3(0, -1, 0)); rc2.far = top - bb.min.y + 8;
          rc2.firstHitOnly = true;
          const h = rc2.intersectObjects(meshes, false);
          if (!h.length) continue;
          const y = h[0].point.y;
          if (y < 1.2) continue;                       // street, walkable
          const hh = Math.max(1.4, y);
          const g2 = new THREE.BoxGeometry(cell, hh, cell);
          g2.translate(x, hh * 0.5, z);
          geos.push(g2);
          proxyCells.push({ x, z, half: cell * 0.5, top: hh });
        }
      }
      if (!geos.length) return null;
      const merged = mergeGeometries(geos, false);
      geos.forEach(g2 => g2.dispose());
      if (!merged) return null;
      const m = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ visible: false }));
      m.name = 'city-proxy';
      return m;
    };

    const rc = new THREE.Raycaster();
    let CLR = 3.2;                    // chest-height clearance the spawn scan demands
    // Sample the height field across the WHOLE block, not a 60 m patch in the middle. The
    // old window sat inside one cluster of buildings, so the "street level" it found was a
    // roof: the whole city was shifted down until that roof was y=0 and the player spawned
    // on top of it, looking down at the street.
    const bbS = new THREE.Box3().setFromObject(c);
    const stepS = Math.max(2, footprint / 48);
    const hits = [];
    for (let gx = bbS.min.x; gx <= bbS.max.x; gx += stepS) {
      for (let gz = bbS.min.z; gz <= bbS.max.z; gz += stepS) {
        rc.set(new THREE.Vector3(gx, bbS.max.y + 40, gz), new THREE.Vector3(0, -1, 0));
        rc.far = (bbS.max.y - bbS.min.y) + 80;
        const h = rc.intersectObjects(meshes, false);
        if (h.length) hits.push(h[0].point.y);
      }
    }
    hits.sort((p, q) => p - q);
    const floorY = hits.length ? hits[Math.floor(hits.length * 0.12)] : b1.min.y;
    c.position.y = -floorY + 0.04;
    // city meshes: no shadow work and normal frustum culling. Both were off before, which
    // meant every triangle of the block was drawn and shadowed every frame on every device.
    c.traverse(n => { if (n.isMesh) { n.castShadow = false; n.receiveShadow = false; n.frustumCulled = true; } });
    // render the city, but collide against the coarse proxy and free the heavy BVH
    root.add(c);
    const bb = new THREE.Box3().setFromObject(c);
    const cell = footprint > 160 ? 5 : 4;
    const proxy = proxyOf(bb, cell);
    if (proxy) { statics.push(proxy); try { proxy.geometry.computeBoundsTree(); } catch (e) {} }
    // A block ends somewhere. Close the street ends with containers he can see, so the edge
    // is a wall of freight rather than an invisible one: only where the city leaves a gap.
    if (id === 'tokyo') {
      const R = footprint * 0.47;
      const rc3 = new THREE.Raycaster(); rc3.firstHitOnly = true;
      const probe = proxy ? [proxy] : meshes;
      let k = 0;
      for (let a = 0; a < Math.PI * 2; a += Math.PI * 2 / 200) {
        const x = Math.sin(a) * R, z = Math.cos(a) * R;
        rc3.set(new THREE.Vector3(x, 1.7, z), new THREE.Vector3(-Math.sin(a), 0, -Math.cos(a)));
        rc3.far = 10;
        if (rc3.intersectObjects(probe, false).length) continue;   // a building already walls it
        add(place(cont[k % 3], { x, y: 0, z, ry: a, size: CL }));
        k++;
      }
      edgeR = R - 3.4;
    }
    const colMeshes = proxy ? [proxy, g] : meshes;   // the plate is the floor under him
    if (spawnConst) { forcedSpawn = spawnConst; return c; }
    if (!measure) return c;   // city maps measure a street spawn
    // measure a street spawn: open space at chest height, floor underfoot, facing the
    // longest sight line down the street
    const dir = (x, y, z) => new THREE.Vector3(x, y, z);
    const openAt = (x, z) => {
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
        rc.set(dir(x, 1.2, z), dir(Math.sin(a), 0, Math.cos(a))); rc.far = CLR;
        if (rc.intersectObjects(colMeshes, false).length) return false;
      }
      rc.set(dir(x, 9, z), dir(0, -1, 0)); rc.far = 14;
      const dn = rc.intersectObjects(colMeshes, false);
      // street level only: a +-2.5 m window let the scan stand him on a low rooftop
      return dn.length > 0 && dn[0].point.y > -0.8 && dn[0].point.y < 0.8;
    };
    // stand in the street, not in an alley: collect every open point, then keep the one
    // that sees furthest down a lane (that is what makes a city map read as a city)
    const far = Math.max(40, footprint * 0.35);
    const spaceAt = (x, z) => {          // how much room around him, capped at 7 m
      let m = 7;
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
        rc.set(dir(x, 1.5, z), dir(Math.sin(a), 0, Math.cos(a))); rc.far = 7;
        const h = rc.intersectObjects(colMeshes, false);
        const d2 = h.length ? h[0].distance : 7;
        if (d2 < m) m = d2;
      }
      return m;
    };
    const walls = (x, z) => {
      let n = 0;
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
        rc.set(dir(x, 1.5, z), dir(Math.sin(a), 0, Math.cos(a))); rc.far = 22;
        if (rc.intersectObjects(colMeshes, false).length) n++;
      }
      return n;
    };
    // A real medina has 3-metre alleys, so a boolean "is there room" test puts him in a
    // doorway. Measure the room instead: keep every open point inside the block, score it by
    // the space around him and the sight line down the street, and stand him at the best one.
    CLR = 0.9;
    const cand = [];
    const rMax = Math.max(26, footprint * 0.30);
    for (let r = 3; r <= rMax; r += 2) {
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 36) {
        const x = Math.sin(a) * r, z = Math.cos(a) * r;
        if (x < bb.min.x + 1.5 || x > bb.max.x - 1.5 || z < bb.min.z + 1.5 || z > bb.max.z - 1.5) continue;
        if (!openAt(x, z)) continue;
        if (walls(x, z) < 2) continue;
        const sp = spaceAt(x, z);
        if (sp < 1.6) continue;
        cand.push({ x, z, sp });
      }
    }
    cand.sort((p, q) => q.sp - p.sp);
    const top = cand.slice(0, 14);
    // What makes a city read as a city is a street: walls close on both sides and a long
    // view straight ahead. A point with a long sight line across an open plaza fails that.
    const shot = (x, z, ang, cap) => {
      rc.set(dir(x, 1.5, z), dir(-Math.sin(ang), 0, -Math.cos(ang))); rc.far = cap;
      const h = rc.intersectObjects(colMeshes, false);
      return h.length ? h[0].distance : cap;
    };
    // A street is bounded by buildings, which are vertical. Rock outcrops give sloped hits, so
    // a hit whose normal tilts away from horizontal is scenery, not a facade.
    const facade = (x, z, ang, cap) => {
      rc.set(dir(x, 1.5, z), dir(-Math.sin(ang), 0, -Math.cos(ang))); rc.far = cap;
      const h = rc.intersectObjects(meshes, false);
      if (!h.length) return cap;
      const n = h[0].face ? h[0].face.normal : null;
      if (!n) return h[0].distance;
      return Math.abs(n.y) < 0.45 ? h[0].distance : cap;
    };
    let best = null;
    for (const c2 of top) {
      for (let y = 0; y < Math.PI * 2; y += Math.PI / 12) {
        const fwd = shot(c2.x, c2.z, y, far);
        if (fwd < 9) continue;                       // nose against a wall
        const left = facade(c2.x, c2.z, y + Math.PI / 2, 10);
        const right = facade(c2.x, c2.z, y - Math.PI / 2, 10);
        if (left > 9 || right > 9) continue;         // open ground or rock on a side, not a street
        const bl = shot(c2.x, c2.z, y + Math.PI / 2, 10), br = shot(c2.x, c2.z, y - Math.PI / 2, 10);
        if (Math.min(bl, br) < 2.2) continue;        // no facade close on either side
        if (facade(c2.x, c2.z, y, far) >= far) continue;   // the street has to end in a building, not open desert
        if (shot(c2.x, c2.z, y, 4) < 3.4) continue;        // nothing (pole, corner, sign) right in his face
        const sc = Math.min(fwd, 60) + Math.min(left, right) * 1.5 + c2.sp;
        if (!best || sc > best.s) best = { x: c2.x, z: c2.z, yaw: y, d: fwd, s: sc, sp: c2.sp, l: left, r: right };
      }
    }
    if (!best) {                                     // no corridor anywhere: fall back to the roomiest point
      for (const c2 of top) {
        for (let y = 0; y < Math.PI * 2; y += Math.PI / 12) {
          const fwd = shot(c2.x, c2.z, y, far);
          const sc = Math.min(fwd, 60) + c2.sp * 2;
          if (!best || sc > best.s) best = { x: c2.x, z: c2.z, yaw: y, d: fwd, s: sc, sp: c2.sp, l: -1, r: -1 };
        }
      }
    }
    for (const m of meshes) { if (m.geometry && m.geometry.boundsTree) m.geometry.disposeBoundsTree(); }
    if (best) forcedSpawn = [best.x, 0, best.z, best.yaw];
    return c;
  };

  // Tokyo is 500k triangles of dense skyline. Everything whose centre is beyond the fog
  // wall is invisible from inside the map, so it never needs to reach the GPU.
  const cullFar = (c, radius) => {
    if (!c) return 0;
    let n = 0; const box = new THREE.Box3();
    c.traverse(o => {
      if (!o.isMesh || !o.visible) return;
      box.setFromObject(o);
      const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
      const dmin = Math.max(Math.abs(cx), Math.abs(cz)) - Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2;
      if (dmin > radius) { o.visible = false; n++; }
    });
    return n;
  };

  // deterministic scatter: the same map every time he loads it
  let seed = 987654321;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = arr => arr[Math.floor(rnd() * arr.length)];
  const SMALL = [gltf.crate, gltf.crateOld, gltf.barrel, gltf.barrel3, gltf.jerrycan, gltf.ammoBox, gltf.sandbag];
  const smallSize = m => (m === gltf.jerrycan ? 0.55 : (m === gltf.ammoBox ? 0.6 : (m === gltf.barrel || m === gltf.barrel3 ? 0.64 : (m === gltf.sandbag ? 1.7 : 1.25))));
  // a run of props along a line: rows of containers, fences, barriers
  const run = (m, x0, z0, x1, z1, n, ry, size, level = 0) => {
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? 0.5 : i / (n - 1);
      box(m, x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, ry, size, level);
    }
  };
  // a scatter of small cover, kept inside the yard and out of the spawn lanes
  const scatter = (n, xr, zr, avoid = []) => {
    for (let i = 0; i < n; i++) {
      const x = xr[0] + rnd() * (xr[1] - xr[0]);
      const z = zr[0] + rnd() * (zr[1] - zr[0]);
      if (avoid.some(a => Math.hypot(x - a[0], z - a[1]) < a[2])) continue;
      box(pick(SMALL), x, z, rnd() * 6.28, smallSize(pick(SMALL)));
    }
  };

  if (id === 'warehouse') {
    // containers are the cheap prop in this kit (1-2k tris each); chain-link and crates are not
    for (let row = 0; row < 4; row++) {
      const z = -22 + row * 14;
      for (let i = -4; i <= 3; i++) {
        if (row === 1 && i === -1) continue;                        // a door between rows
        box(cont[(row * 3 + i + 9) % 3], i * CL, z, 0, CL);
        if (!low && (row === 0 || row === 3) && i < 2) box(cont[(row + i + 7) % 3], i * CL, z, 0, CL, 2.6);
      }
    }
    run(gltf.chainlink, -20, -30, 20, -30, 1, 0, 8);
    run(gltf.chainlink, -20, 30, 20, 30, 1, 0, 8);
    for (const [x, z] of [[-4, 0], [4, 0], [-4, -14], [4, 14]]) box(gltf.lamp, x, z, 0, 5.6);
    for (const [x, z] of [[-4, 0], [4, 0], [-4, -14], [4, 14], [-4, 24], [4, -24], [-18, 6], [18, -6]]) {
      const pl = new THREE.PointLight(0xffc98a, low ? 24 : 18, 32, 2.0);
      pl.position.set(x, 5.2, z);
      root.add(pl);
    }
    run(gltf.sandbag, -22, 6, 22, 6, 10, 0, 1.7);
    run(gltf.sandbag, -22, -6, 22, -6, 10, 0, 1.7);
    scatter(26, [-25, 25], [-30, 30], [[0, 30, 6], [0, -30, 6]]);
    run(gltf.barrier2, -20, 12, 20, 12, 3, 0, 2.3);
    run(gltf.barrier2, -20, -12, 20, -12, 3, Math.PI, 2.3);
    for (let i = 0; i < 4; i++) box(i % 2 ? gltf.crate : gltf.crateOld, -12 + i * 8, 26, i * 0.5, 1.25);
  } else if (id === 'market') {
    // stalls of cheap props in a broken spiral, a container block in the middle
    const R = [];
    for (let i = 0; i < 32; i++) { const a = i * 0.40, r = 4 + i * 0.80; R.push([Math.cos(a) * r, Math.sin(a) * r]); }
    R.forEach(([x, z], i) => {
      if (i % 3 === 0) box(cont[i % 3], x, z, i * 0.6, CL);
      else if (i % 5 === 1) box(i % 2 ? gltf.crate : gltf.crateOld, x, z, i * 0.9, 1.28);
      else if (i % 2 === 0) box(i % 4 === 0 ? gltf.barrel : gltf.barrel3, x, z, 0, 0.64);
      else box(gltf.sandbag, x, z, i * 0.4, 1.7);
    });
    run(gltf.fortWall, -27, -30, 27, -30, 5, 0, 8.3);
    run(gltf.fortWall, -27, 30, 27, 30, 5, Math.PI, 8.3);
    run(gltf.fortWall, -30, -12, -30, 12, 3, Math.PI / 2, 8.3);
    run(gltf.fortWall, 30, -12, 30, 12, 3, -Math.PI / 2, 8.3);
    box(cont[0], 0, 0, 0.3, CL);
    box(cont[1], 2.4, 3.4, 1.5, CL);
    box(cont[2], -3.6, 1.2, -0.6, CL);
    for (let i = 0; i < 8; i++) { const a = i * 0.78; box(i % 2 ? gltf.barrel : gltf.sandbag, Math.cos(a) * 2.6, Math.sin(a) * 2.6, a, i % 2 ? 0.64 : 1.7); }
    for (const [x, z] of [[-18, 8], [18, -8], [0, 26]]) box(gltf.lamp, x, z, 0, 5.4);
    scatter(24, [-26, 26], [-27, 27], [[0, 30, 5]]);
  } else if (id === 'port') {
    for (let row = 0; row < 4; row++) {
      const z = -24 + row * 16;
      for (let i = -4; i <= 3; i++) {
        if (row === 1 && Math.abs(i) < 2) continue;                 // a gap to drive through
        box(cont[(row * 2 + i + 10) % 3], i * CL, z, 0, CL);
        if (!low && row % 2 === 0 && i > -2) box(cont[(row + i + 11) % 3], i * CL, z, 0, CL, 2.6);
      }
    }
    run(gltf.chainlink, -28, -32, 28, -32, 2, 0, 8);
    run(gltf.chainlink, -28, 32, 28, 32, 2, 0, 8);
    for (const [x, z] of [[-30, 7], [30, -7]]) box(gltf.pipes, x, z, Math.PI / 2, 6.2);
    for (const [x, z] of [[-8, 0], [8, 0], [0, 20], [0, -20]]) box(gltf.lamp, x, z, 0, 5.6);
    run(gltf.sandbag, -24, 24, 24, 24, 10, 0, 1.7);
    run(gltf.barrier2, -24, -24, 24, -24, 5, Math.PI, 2.3);
    scatter(34, [-31, 31], [-31, 31], [[0, 32, 6]]);
  } else if (id === 'fort') {
    run(gltf.fortWall, -33, -31, 33, -31, 5, 0, 8.4);
    run(gltf.fortWall, -33, 31, 33, 31, 5, Math.PI, 8.4);
    run(gltf.fortWall, -31, -14, -31, 14, 3, Math.PI / 2, 8.4);
    run(gltf.fortWall, 31, -14, 31, 14, 3, -Math.PI / 2, 8.4);
    for (const [x, z] of [[-20, -18], [20, -18], [-20, 18], [20, 18]]) {
      for (let i = -2; i <= 2; i++) box(gltf.sandbag, x + i * 2.5, z + (i % 2 ? 1.2 : -1.2), 0, 1.8);
      for (let i = -1; i <= 1; i++) box(gltf.sandbag, x + i * 2.4, z + 3.4, 0, 1.8);
    }
    for (let i = 0; i < 8; i++) box(cont[i % 3], -14 + i * 4.2, 0, i * 0.35, CL);
    for (const [x, z] of [[-24, 0], [24, 0], [0, -24], [0, 24]]) box(gltf.lamp, x, z, 0, 5.4);
    scatter(26, [-28, 28], [-28, 28], [[0, 30, 6]]);
    run(gltf.jerrycan, -6, 14, 6, 14, 5, 0.4, 0.55);
  } else if (id === 'garage') {
    // a parking level: long container walls make corridors, cross walls close the ends,
    // lamps hang over the lanes. Corridors are what makes this one play differently
    for (const x of [-22, -8, 8, 22]) {
      for (let i = 0; i < 5; i++) box(cont[(i + (x > 0 ? 1 : 0)) % 3], x, -28 + i * 14, Math.PI / 2, CL);
    }
    for (const z of [-30, 30]) {
      for (const x of [-26, -13, 13, 26]) box(cont[(z > 0 ? 2 : 0)], x, z, 0, CL);
    }
    // stacked pair in the middle of the hall: the thing everyone fights around
    box(cont[1], 0, 0, 0, CL);
    box(cont[2], 0, 0, Math.PI / 2, CL, 2.6);
    for (const [x, z] of [[-15, -14], [15, -14], [-15, 14], [15, 14], [0, -22], [0, 22]]) box(gltf.lamp, x, z, 0, 5.2);
    for (const [x, z] of [[-15, 0], [15, 0], [0, -14], [0, 14]]) box(gltf.sandbag, x, z, 0, 1.8);
    scatter(20, [-30, 30], [-30, 30], [[0, 28, 9], [0, 0, 7]]);
  } else if (id === 'desert') {
    const dc = fitModel(assets.gltf.desertCity, 131, null, true);   // door 0.030u = 2 m, town 1.97u wide
    if (dc) cityBB = new THREE.Box3().setFromObject(dc);
    blockers.push([0, 0]);
    scatter(12, [-56, 56], [-56, 56], [[0, 0, 40]]);
  } else if (id === 'tokyo') {
    const tc = fitModel(assets.gltf.tokyoCity, 228, null, true);   // shopfront 2.4u = 3.1 m, block 175u wide
    if (tc) cityBB = new THREE.Box3().setFromObject(tc);
    blockers.push([0, 0]);
    scatter(14, [-100, 100], [-100, 100], [[0, 0, 60]]);

    // Neon-night city treatment: warm street lamps mixed with cyan and magenta signage.
    // These are deliberately unshadowed and sparse so the effect remains phone-friendly.
    const neon = [0x35c9ff, 0xff3fa4, 0xffbd62, 0x6c7dff, 0x42ffd0];
    const lampSpots = [[-72,-38],[-48,42],[-18,-68],[18,66],[48,-42],[72,30],[-6,18],[34,4]];
    lampSpots.forEach(([x,z], i) => {
      const col = neon[i % neon.length];
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.09, 5.2, 6),
        new THREE.MeshStandardMaterial({ color: 0x182333, metalness: 0.72, roughness: 0.38 }));
      pole.position.set(x, 2.6, z); pole.castShadow = false; pole.receiveShadow = false; root.add(pole);
      const glow = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6),
        new THREE.MeshBasicMaterial({ color: col }));
      glow.position.set(x, 5.25, z); root.add(glow);
      // On the phone profile only the first four lamps carry a real light: eight point lights
      // halved the frame time on the low path in testing. The poles and glows stay, so the
      // street still reads neon.
      if (!low || i < 4) {
        const light = new THREE.PointLight(col, low ? 7 : 13, low ? 13 : 21, 2);
        light.position.set(x, 5.0, z); root.add(light);
      }
    });
    if (!low) {
      const signSpots = [[-56,12,0],[56,-12,Math.PI],[0,-76,Math.PI/2],[0,76,-Math.PI/2],[-78,-8,0],[78,8,Math.PI]];
      signSpots.forEach(([x,z,ry], i) => {
        const col = neon[(i + 1) % neon.length];
        const sign = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.0, 0.12),
          new THREE.MeshBasicMaterial({ color: col }));
        sign.position.set(x, 6.6 + (i % 2) * 2.0, z); sign.rotation.y = ry; root.add(sign);
        const glow = new THREE.PointLight(col, 5.5, 12, 2);
        glow.position.copy(sign.position); root.add(glow);
      });
    }
  } else if (id === 'highway') {
    // The New York highway (99.Miles, Free Standard). It ships with no collision, no LODs and
    // no spawn, and it is baked at scale 0.25 with its road level at y=0 and centred on X/Z.
    // Collision here is the model itself: a BVH per mesh, 47 of them, which costs one downward
    // ray and a handful of horizontal ones per frame. It is 112k triangles, not a 500k city,
    // so it does not need the coarse box proxy the cities use.
    const hw = assets.gltf.highwayMap;
    if (hw) {
      const c = hw.scene.clone(true);
      const ms = [];
      c.traverse(n => {
        if (!n.isMesh) return;
        n.castShadow = false; n.receiveShadow = true; n.frustumCulled = true;
        if (n.geometry && !n.geometry.boundsTree) { try { n.geometry.computeBoundsTree(); } catch (e) {} }
        ms.push(n);
      });
      add(c);
      cityBB = new THREE.Box3().setFromObject(c);
      // The model carries its own road, grass and water. The game's tiled ground plate is a
      // 1010 m plane at y=0, and this model's road sits below zero, so the plate was floating
      // above the asphalt and filling the bottom half of the frame with a flat dark surface.
      // Park it under the water instead: it still catches a fall, but nothing draws it.
      g.position.y = -60;
      // The block ends where the model ends. A clamp at the real extent, not an invisible wall
      // at 40 m: this map is 925 x 693 m and the fog reaches 520, so the far edge is mist.
      edgeR = Math.max(120, Math.min(cityBB.max.x - cityBB.min.x, cityBB.max.z - cityBB.min.z) * 0.5 - 8);

      // Spawn on the road, facing the longest clear run down it. Road level means the ray
      // lands within a metre of y=0, which excludes the viaduct deck and every rooftop.
      const rc = new THREE.Raycaster(); rc.firstHitOnly = true;
      const mid = cityBB.getCenter(new THREE.Vector3());
      const roadAt = (x, z) => {
        rc.set(new THREE.Vector3(x, cityBB.max.y + 8, z), new THREE.Vector3(0, -1, 0));
        rc.far = (cityBB.max.y - cityBB.min.y) + 24;
        const h = rc.intersectObjects(ms, false);
        return h.length ? h[0].point.y : null;
      };
      const sight = (x, z, ang, cap) => {
        rc.set(new THREE.Vector3(x, 1.6, z), new THREE.Vector3(-Math.sin(ang), 0, -Math.cos(ang)));
        rc.far = cap;
        const h = rc.intersectObjects(ms, false);
        return h.length ? h[0].distance : cap;
      };
      // standing room: a point on the road with three metres of air around him at chest height.
      // Without this the scan happily picked a spot hard against a barrier, which is what the
      // first still showed: a wall filling the bottom half of the frame.
      const roomy = (x, z, y) => {
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
          rc.set(new THREE.Vector3(x, y + 1.5, z), new THREE.Vector3(Math.sin(a), 0, Math.cos(a)));
          rc.far = 3.0;
          if (rc.intersectObjects(ms, false).length) return false;
        }
        return true;
      };
      let pick = null;
      const stepH = Math.max(8, Math.round(Math.max(cityBB.max.x - cityBB.min.x, cityBB.max.z - cityBB.min.z) / 26));
      for (let x = cityBB.min.x + stepH; x <= cityBB.max.x - stepH; x += stepH) {
        for (let z = cityBB.min.z + stepH; z <= cityBB.max.z - stepH; z += stepH) {
          if (Math.hypot(x - mid.x, z - mid.z) > 300) continue;    // keep him inside the map
          const fy = roadAt(x, z);
          if (fy === null || Math.abs(fy) > 3.5) continue;         // near the road, not a tower
          if (!roomy(x, z, fy)) continue;
          // flat ground: a wall or a barrier top is a narrow ledge, and standing on one is what
          // put the camera against a wall the first time
          let flat = true;
          for (const [dx, dz] of [[4, 0], [-4, 0], [0, 4], [0, -4]]) {
            const ny = roadAt(x + dx, z + dz);
            if (ny === null || Math.abs(ny - fy) > 0.6) { flat = false; break; }
          }
          if (!flat) continue;
          for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
            const d = sight(x, z, a, 110);
            if (!pick || d > pick.d) pick = { x, z, yaw: a, d, y: fy };
          }
        }
      }
      if (pick) forcedSpawn = [pick.x, pick.y + 0.05, pick.z, pick.yaw];   // on the road, not at y=0
    }
  }

  // one draw call of contact darkening for the whole map, from the props already placed
  try { const cs = bakeContactShadows(root, statics); console.log('[t] contact shadows', id, cs ? 'ok' : 'none'); } catch (e) { console.warn('[t] contact shadows failed', e && e.message); }

  // Pick the spawn by looking through it: stand clear of every prop, then choose the
  // facing that sees the most cover down a lane (a clear point facing empty ground is
  // exactly what made these maps read as plains).
  let best = { x: 0, z: 24, yaw: 0, score: -1e9 };
  for (let r = 26; r >= 12; r -= 2) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 16) {
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      let clear = 1e9;
      for (const [bx, bz] of blockers) { const dd = Math.hypot(bx - x, bz - z); if (dd < clear) clear = dd; }
      if (clear < 5.5) continue;
      for (let y = 0; y < Math.PI * 2; y += Math.PI / 12) {
        const fx = -Math.sin(y), fz = -Math.cos(y);
        let score = 0, blocked = 0;
        for (const [px, pz] of placed) {
          const dx = px - x, dz = pz - z, d = Math.hypot(dx, dz);
          if (d > 36 || d < 0.5) continue;
          const dot = (dx * fx + dz * fz) / d;
          if (dot > 0.55) score += 1 / (1 + d * 0.10);
          if (d < 7 && dot > 0.35) blocked += 1;
        }
        const total = score - blocked * 2.5 - (r < 16 ? 1.5 : 0);
        if (total > best.score) best = { x, z, yaw: y, score: total };
      }
    }
    if (best.score > 2.2) break;
  }
  // A city map must never fall back to the prop-only ring scan: that scan knows nothing about
  // the buildings, so it happily picks a point on top of one and the player spawns on a roof
  // looking down at the street. Scan the block itself for a point whose floor is street level.
  let spawn = forcedSpawn || (baked ? baked.slice() : null);
  if (!spawn && cityBB) {
    const colM = statics.filter(s2 => s2 && s2.name === 'city-proxy').concat([g]);
    const rcs = new THREE.Raycaster();
    const downY = (x, z) => {
      rcs.set(new THREE.Vector3(x, cityBB.max.y + 6, z), new THREE.Vector3(0, -1, 0));
      rcs.far = (cityBB.max.y - cityBB.min.y) + 20; rcs.firstHitOnly = true;
      const h = rcs.intersectObjects(colM, false);
      return h.length ? h[0].point.y : null;
    };
    const roomy = (x, z) => {
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
        rcs.set(new THREE.Vector3(x, 1.4, z), new THREE.Vector3(Math.sin(a), 0, Math.cos(a)));
        rcs.far = 2.2; rcs.firstHitOnly = true;
        if (rcs.intersectObjects(colM, false).length) return false;
      }
      return true;
    };
    const sight = (x, z, ang, cap) => {
      rcs.set(new THREE.Vector3(x, 1.5, z), new THREE.Vector3(-Math.sin(ang), 0, -Math.cos(ang)));
      rcs.far = cap; rcs.firstHitOnly = true;
      const h = rcs.intersectObjects(colM, false);
      return h.length ? h[0].distance : cap;
    };
    // An open street, not merely a point outside geometry. The old scan asked for 2.2 m of room
    // and then picked the longest sight line, so a gap between two buildings won on sight length
    // while the player stood in a corridor with walls on both sides. The bar now is a wide clear
    // circle at chest height plus a long view down the street, relaxed in a fixed order.
    const CHEST = 1.45;
    const insideCell = (x, z) => proxyCells.some(c => Math.abs(x - c.x) <= c.half + 0.6 && Math.abs(z - c.z) <= c.half + 0.6);
    const nearCell = (x, z) => {
      let m = 1e9;
      for (const c of proxyCells) {
        const dx = Math.max(0, Math.abs(x - c.x) - c.half), dz = Math.max(0, Math.abs(z - c.z) - c.half);
        const d = Math.hypot(dx, dz);
        if (d < m) m = d;
      }
      return m;
    };
    const rayHit = (x, z, dx, dz, cap) => {
      rcs.set(new THREE.Vector3(x, CHEST, z), new THREE.Vector3(dx, 0, dz).normalize());
      rcs.far = cap; rcs.firstHitOnly = true;
      const h = rcs.intersectObjects(statics, false);
      return h.length ? h[0].distance : cap;
    };
    const clear8 = (x, z, cap) => {
      let m = cap;
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 4) {
        const d = rayHit(x, z, Math.sin(a), Math.cos(a), cap);
        if (d < m) m = d;
      }
      return m;
    };
    const bestYaw = (x, z, cap) => {
      let by = 0, bd = -1;
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 24) {
        const d = rayHit(x, z, -Math.sin(a), -Math.cos(a), cap);
        if (d > bd) { bd = d; by = a; }
      }
      return { yaw: by, d: bd };
    };
    // candidates, measured once each in grid order: clear circle at chest height and the best
    // street view out of the point. Grid order matters: the first point that reaches the best
    // score wins, so the pick is stable from run to run.
    const cands = [];
    const stepG = Math.max(4, Math.round(Math.max(cityBB.max.x - cityBB.min.x, cityBB.max.z - cityBB.min.z) / 60));
    for (let x = cityBB.min.x + 6; x <= cityBB.max.x - 6; x += stepG) {
      for (let z = cityBB.min.z + 6; z <= cityBB.max.z - 6; z += stepG) {
        if (edgeR > 0 && Math.hypot(x, z) > edgeR - 6) continue;
        if (insideCell(x, z)) continue;
        if (nearCell(x, z) < 4.5) continue;                    // cheap reject before any ray
        const fy = downY(x, z);
        if (fy === null || Math.abs(fy) > 0.8) continue;        // street level only, never a roof
        const c8 = clear8(x, z, 12.6);
        if (c8 < 5) continue;
        const by = bestYaw(x, z, 40);
        cands.push({ x, z, yaw: by.yaw, d: by.d, c8, score: c8 * 2 + by.d * 0.5 });
      }
    }
    // relax in a stated order and record which bar had to give
    const tiers = [
      { rad: 10.0, sight: 30, label: '10 m clear + 30 m view' },
      { rad: 8.0, sight: 30, label: '8 m clear + 30 m view' },
      { rad: 8.0, sight: 25, label: '8 m clear + 25 m view' },
      { rad: 6.5, sight: 20, label: '6.5 m clear + 20 m view' },
    ];
    let pick = null;
    for (const t of tiers) {
      for (const c of cands) {
        if (c.c8 < t.rad || c.d < t.sight) continue;
        if (!pick || c.score > pick.score) pick = { x: c.x, z: c.z, yaw: c.yaw, d: c.d, c8: c.c8, score: c.score, tier: t.label };
      }
      if (pick) break;
    }
    if (!pick && cands.length) {
      cands.sort((a, b) => b.score - a.score);
      pick = Object.assign({ tier: 'best available (no tier passed)' }, cands[0]);
    }
    cands.sort((a, b) => (b.score - a.score) || (b.d - a.d) || (b.nc - a.nc));
    SPAWN_TOP = cands.slice(0, 6).map(c => ({ x: +c.x.toFixed(1), z: +c.z.toFixed(1), c8: +c.c8.toFixed(1), d: +c.d.toFixed(1) }));
    SPAWN_NOTE = pick ? pick.tier : 'no candidate';
    if (pick) spawn = [pick.x, 0, pick.z, pick.yaw];
    if (pick) spawn = [pick.x, 0, pick.z, pick.yaw];
  }
  if (!spawn) spawn = [best.x, 0, best.z, best.yaw];
  // Final check against the same collider list the player will walk into. Tokyo was spawning
  // with three of eight chest-height rays already inside geometry, which is what "respawn puts
  // me inside the houses" looks like: the street scan judged the point by sight lines and floor
  // height, and never asked whether the player capsule itself had room.
  {
    const rcS = new THREE.Raycaster(); rcS.firstHitOnly = true;
    // inside a proxy box: a ray from within a front-faced box never reports a hit, so the box
    // list is tested directly instead
    const insideBox = (x, z) => proxyCells.some(c => Math.abs(x - c.x) <= c.half && Math.abs(z - c.z) <= c.half);
    const blockedAt = (x, z) => {
      if (insideBox(x, z)) return true;
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
        rcS.set(new THREE.Vector3(x, 0.95, z), new THREE.Vector3(Math.sin(a), 0, Math.cos(a)));
        rcS.far = 1.6;
        if (rcS.intersectObjects(statics, false).length) return true;
      }
      return false;
    };
    if (blockedAt(spawn[0], spawn[2])) {
      let fixed = null;
      for (let r = 1.2; r <= 16 && !fixed; r += 1.2) {
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
          const x = spawn[0] + Math.sin(a) * r, z = spawn[2] + Math.cos(a) * r;
          if (!blockedAt(x, z)) { fixed = [x, spawn[1] || 0, z, spawn[3]]; break; }
        }
      }
      if (fixed) spawn = fixed;
    }
    // last resort: keep the final spawn inside the clamp
    if (edgeR > 0) {
      const rr = Math.hypot(spawn[0], spawn[2]);
      if (rr > edgeR - 2) {
        const k = (edgeR - 2) / rr;
        spawn = [spawn[0] * k, spawn[1] || 0, spawn[2] * k, spawn[3]];
      }
    }
  }
  // only cache a spawn from a build that actually had the map's model in memory
  if (spawn && (!LAZY_MAPS[id] || mapAssetLoaded(assets, id))) MAP_SPAWN[id] = spawn.slice();
  return { statics, sun, groundMesh: g, fog, env: hdri, sky: new THREE.Color(P.sky), envI: P.envI, spawn, edgeR, spawnNote: SPAWN_NOTE, spawnTop: SPAWN_TOP };
}
