// world.js — downloads, map assembly, collision. Every visible asset is a downloaded,
// authored file (see assets/manifest.json for URL + licence of each one).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const A = './assets/';
const MODELS = {
  mpx: 'models/gun-mpx.glb',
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
};

export const SPAWNS = [
  new THREE.Vector3(0, 0, 26), new THREE.Vector3(-9, 0, 22), new THREE.Vector3(9, 0, 22),
  new THREE.Vector3(-21, 0, -22), new THREE.Vector3(21, 0, -22), new THREE.Vector3(0, 0, -24),
  new THREE.Vector3(-26, 0, 0), new THREE.Vector3(26, 0, 0),
];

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
  const hdri = await new Promise(r => new RGBELoader().load(A + 'sky/sky-1k.hdr',
    t => { t.mapping = THREE.EquirectangularReflectionMapping; r(t); }, undefined, () => r(null)));
  return { gltf: out, tex, hdri };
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

function ground(size, tex, quality) {
  const g = new THREE.PlaneGeometry(size, size, 1, 1);
  g.rotateZ(0.41);
  const rep = 17.3;
  const m = new THREE.MeshStandardMaterial({
    map: tex.groundD, normalMap: tex.groundN, roughnessMap: tex.groundR,
    roughness: 1, metalness: 0, color: 0xa8a49e,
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

export function buildWorld(scene, assets, renderer, quality) {
  const low = !!(quality && quality.low);   // weak-phone profile: fewer lights, props, effects
  const { gltf, tex, hdri } = assets;
  const statics = [];
  const containers0mark = (arr) => { arr.forEach(c => { if (c) c.__isContainer = true; }); return arr; };
  const add = o => { scene.add(o); o.traverse(n => { if (n.isMesh) statics.push(n); }); return o; };

  // ---- sky + light
  if (hdri) {
    scene.background = hdri;
    scene.backgroundIntensity = 0.34;
    scene.environment = hdri;
    scene.environmentIntensity = 0.55;
  } else {
    scene.background = new THREE.Color(0x2a2b33);
  }
  scene.fog = new THREE.Fog(0x4a3d33, 34, 120);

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

  return { statics, sun, groundMesh: g };
}
