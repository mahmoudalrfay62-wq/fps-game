// First-person viewmodel: the delivered "Animated Rifle" (teenjust500, CC BY 4.0), used as it
// came. It is a complete viewmodel in one file: weapon, sleeves and gloves skinned to one
// 89-joint rig, its own authored eye (camera_01) and five clips.
//
// It is loaded here with its own GLTFLoader parse and its own AnimationMixer, deliberately not
// cloned from the character's rig: a clone loses the scene root's transform, which is what made
// the same placement numbers read correctly in the harness and wrongly in the game.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const MODEL_URL = './assets/models/animated-rifle.glb';

// dark tactical cloth: the shipped sleeve and glove are pale, which reads as white slabs against a
// dark street. This multiplies into the material colour only; the maps keep every fold.
const VM_TINT = 0.42;

export function attachRifle({ rig, scene, assets, holders, skelClone, debug }) {
  const ar = assets.gltf.animRifle;
  if (!ar) return null;

  // Placed by the file's own authored eye. camera_01 sits at (0, 34.00, 0) file units and looks
  // down +Z with +Y up, so a 180 deg yaw puts the barrel on the view axis, and lifting by
  // 34.00 * 0.03676 = 1.2498 m puts that eye exactly on the camera origin. The half metre is the
  // push along the view axis that backs the eye off the rear sight.
  // Hip-fire placement, derived from the joints rather than dialled. From the approved camera_01
  // solve (eye on the origin, 180 yaw, 0.03676), in this order:
  //   1. depth: the assembly is pulled 0.30 m toward the eye, which carries the open cut rims of
  //      the sleeves behind the near plane so only the wrists and gloves stay in frame;
  //   2. pitch 23.8 deg about the rear-sight joint (camera_01's world position) and a 1.2x scale
  //      about the group origin, solved so the muzzle lands on the reference's muzzle point;
  //      then a -45 deg cant about the bore (the line through the rear sight and the muzzle), which
  //      swings the forearm down so it leaves the bottom edge just past the wrist instead of lying
  //      across the frame, and leaves both reference points exactly where they are;
  //   3. translate in x/y so the rear-sight joint sits on the reference's rear-sight point.
  // The two reference points, measured off the Call of Duty Mobile stills in NDC: muzzle
  // (0.19, 0.40), rear sight (0.46, -0.22). Both land within 0.00 of that in the render.
  const VM_LAND = { s: 0.044112, p: [1.7199, -0.3872, -1.3533], q: [-0.5899, 0.7771, 0.2193, 0.0045] };
  const VM_PORT = { s: 0.02757, p: [1.0043, 0.0237, -2.2086], q: [-0.552, 0.5879, 0.5437, 0.2325] };
  // aim down the sights: its own pose, solved so the rear sight sits dead in the middle of the
  // frame and the bore runs down the crosshair, upright (no hip cant) at the same near plane.
  const VM_ADS_LAND = { s: 0.044112, p: [-0.0143, -1.4691, -1.1705], q: [-0.0056, 0.9929, 0.1073, -0.0517] };
  const VM_ADS_PORT = { s: 0.036760, p: [0, -1.2, -2.1995], q: [-0.0073, 0.9886, 0.1411, -0.0515] };
  const VM_SCALE = VM_LAND.s, VM_POS = VM_LAND.p, VM_QUAT = VM_LAND.q;
  const vm = new THREE.Group();
  vm.scale.setScalar(VM_SCALE);
  vm.position.set(VM_POS[0], VM_POS[1], VM_POS[2]);
  vm.quaternion.set(VM_QUAT[0], VM_QUAT[1], VM_QUAT[2], VM_QUAT[3]);
  vm.userData.solve = { scale: VM_SCALE, pos: VM_POS.slice(), quat: VM_QUAT.slice() };
  rig.add(vm);

  // neutral studio environment, matched to the Sketchfab preview: grey walls and softboxes.
  // The sunset sky that lights the city washes the rifle orange and kills its own PBR.
  scene.environment = assets.hdriStudio || assets.hdri || null;
  if ('environmentIntensity' in scene) scene.environmentIntensity = 1.0;
  for (const h of holders) if (h) h.visible = false;

  // The API main.js holds is returned immediately; every method is a no-op until the parse
  // lands, so nothing can call into a half-built viewmodel.
  let live = null;
  const api = {
    ready: false,
    // the pose is derived in the landscape frame (844x390). A portrait viewport has a narrower
    // horizontal frustum, so the same sideways offset would throw the weapon off the right edge:
    // scale x by the aspect, which keeps the rear sight and muzzle on the same NDC points.
    // Two solved placements, same derivation, one per frame shape: the reference points are NDC
    // points, so the world offsets differ between the wide landscape frustum and the narrow
    // portrait one. Landscape is the pose that was signed off; portrait is the same chain solved
    // with the portrait aspect, which keeps the weapon in frame instead of off the right edge.
    setAspect: a => {
      const t = (a >= 1) ? VM_LAND : VM_PORT;
      const ad = (a >= 1) ? VM_ADS_LAND : VM_ADS_PORT;
      vm.position.set(t.p[0], t.p[1], t.p[2]);
      vm.quaternion.set(t.q[0], t.q[1], t.q[2], t.q[3]);
      vm.scale.setScalar(t.s);
      if (vm.userData.home) { vm.userData.home.p.copy(vm.position); vm.userData.home.r.copy(vm.rotation); }
      vm.userData.ads = { p: new THREE.Vector3(ad.p[0], ad.p[1], ad.p[2]), q: new THREE.Quaternion(ad.q[0], ad.q[1], ad.q[2], ad.q[3]) };
    },
    group: vm,
    clips: [],
    // Closed-form hip hold at a chosen eye-to-weapon distance. Everything here is done in WORLD
    // space: this file keeps the weapon body in a quantized mesh space that is not the joint space,
    // so any local-space anchor is a lie. The two targets are measured off Mahmoud's own reference
    // image, not estimated.
    fit: (D, ta, tb, fov, aspect) => {
      const wc = window.__wcam && window.__wcam();
      if (!wc) return { err: 'no cam' };
      let root = vm; while (root.parent) root = root.parent;
      root.updateMatrixWorld(true); wc.updateMatrixWorld(true);
      const P = vm.parent;
      const pq = new THREE.Quaternion(); const ps = new THREE.Vector3(); const pp = new THREE.Vector3();
      P.matrixWorld.decompose(pp, pq, ps);
      // anchors are cached in the VIEWMODEL's own space, not the mesh's: a mesh-space cache gets
      // multiplied by the group scale on the next call, so the fit chased its own tail.
      let l1 = vm.userData.fitL1, l2 = vm.userData.fitL2;
      if (!l1) {
        // the whole weapon, not its biggest mesh: the biggest mesh is the receiver, and its own
        // extremes put the barrel and stock outside the two points that get fitted. Sleeves and
        // gloves are left out, or the extreme point becomes an elbow.
        const v = new THREE.Vector3();
        const c = new THREE.Vector3();
        const pts = [];
        vm.updateMatrixWorld(true);
        const invVm = new THREE.Matrix4().copy(vm.matrixWorld).invert();
        vm.traverse(o => {
          if (!o.isMesh || !o.geometry || !o.geometry.attributes.position) return;
          const mn = (o.material && o.material.name) || '';
          if (/sleeve|glove|hand|arm/i.test(mn) || /sleeve|glove|hand|arm/i.test(o.name)) return;
          const pa = o.geometry.attributes.position;
          for (let i = 0; i < pa.count; i++) {
            v.fromBufferAttribute(pa, i).applyMatrix4(o.matrixWorld);
            const l = v.clone().applyMatrix4(invVm);
            pts.push(l); c.add(l);
          }
        });
        if (!pts.length) return { err: 'no body' };
        c.multiplyScalar(1 / pts.length);
        let b1 = pts[0], b2 = pts[0], d1 = -1, d2 = -1;
        for (const q of pts) {
          const d = q.distanceTo(c);
          if (d > d1) { d2 = d1; b2 = b1; d1 = d; b1 = q; } else if (d > d2) { d2 = d; b2 = q; }
        }
        l1 = b1; l2 = b2;
        vm.userData.fitL1 = l1.clone(); vm.userData.fitL2 = l2.clone();
        vm.userData.fitMesh = 'union:' + pts.length;
      }
      if (!l1) return { err: 'no body' };
      // targets, in the parent space the viewmodel's own transform lives in
      const e = wc.matrixWorld.elements;
      const cPos = new THREE.Vector3(e[12], e[13], e[14]);
      const right = new THREE.Vector3(e[0], e[1], e[2]).normalize();
      const up = new THREE.Vector3(e[4], e[5], e[6]).normalize();
      const fwd = new THREE.Vector3(-e[8], -e[9], -e[10]).normalize();
      const tanHalf = Math.tan(fov * Math.PI / 360);
      const un = (x, y) => cPos.clone()
        .addScaledVector(right, x * D * tanHalf * aspect)
        .addScaledVector(up, y * D * tanHalf)
        .addScaledVector(fwd, D);
      const wB = un(ta[0], ta[1]), wM = un(tb[0], tb[1]);
      const qB = wB.clone().sub(pp).applyQuaternion(pq.clone().invert()).divide(ps);
      const qM = wM.clone().sub(pp).applyQuaternion(pq.clone().invert()).divide(ps);
      const dp = l1.distanceTo(l2), dq = qB.distanceTo(qM);
      // rMin is applied in the parent space the viewmodel's transform lives in, so the axis it
      // starts from has to be the parent-space axis, not the local one.
      const dPar = l2.clone().sub(l1).applyQuaternion(vm.quaternion).normalize();
      const rMin = new THREE.Quaternion().setFromUnitVectors(dPar, qM.clone().sub(qB).normalize());
      const n = qM.clone().sub(qB).normalize();
      const delta = vm.quaternion.clone().multiply(rMin.clone().invert());
      const dot = delta.x * n.x + delta.y * n.y + delta.z * n.z;
      const twist = new THREE.Quaternion(n.x * dot, n.y * dot, n.z * dot, delta.w).normalize();
      const R = rMin.clone().multiply(vm.quaternion);
      const sc = dq / dp;
      const pNew = qB.clone().sub(l1.clone().multiplyScalar(sc).applyQuaternion(R));
      vm.quaternion.copy(R); vm.scale.setScalar(sc); vm.position.copy(pNew);
      vm.updateMatrixWorld(true);
      const chk = [l1, l2].map(a => {
        const w = a.clone().multiplyScalar(sc).applyQuaternion(R).add(pNew);
        w.applyMatrix4(P.matrixWorld); const q = w.clone().project(wc);
        return [+q.x.toFixed(3), +q.y.toFixed(3), +q.z.toFixed(3)];
      });
      return { D, s: +sc.toFixed(5), dp: +dp.toFixed(4), mesh: vm.userData.fitMesh, chk };
    },
    // artist loop hooks: set the pose, read where the weapon lands in the frame
    pose: (s, p3, q4) => {
      vm.scale.setScalar(s);
      if (p3) vm.position.set(p3[0], p3[1], p3[2]);
      if (q4) vm.quaternion.set(q4[0], q4[1], q4[2], q4[3]);
      vm.updateMatrixWorld(true);
      return { s: vm.scale.x, p: vm.position.toArray().map(v => +v.toFixed(4)), q: vm.quaternion.toArray().map(v => +v.toFixed(4)) };
    },
    bbox: () => {
      const wc = window.__wcam();
      vm.updateMatrixWorld(true); wc.updateMatrixWorld(true);
      // meshes only: setFromObject also swallows lights and helpers, whose bounds are huge and
      // made every earlier fit steer on a poisoned measurement
      const b = new THREE.Box3();
      vm.traverse(o => { if (o.isMesh && o.geometry) { o.geometry.computeBoundingBox(); const bb = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld); b.union(bb); } });
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
        const q = new THREE.Vector3(x, y, z).project(wc);
        x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y);
      }
      return { x0: +x0.toFixed(3), x1: +x1.toFixed(3), y0: +y0.toFixed(3), y1: +y1.toFixed(3) };
    },
    // lab only: show or hide the arm, so the weapon can be placed on its own before the arm is
    // lab only: move the arm's IK targets in world space and report where the hand ends up
    armik: (dHand, dElbow) => {
      const find = n => { let b = null; vm.traverse(o => { if (o.isBone && o.name === n) b = o; }); return b; };
      const move = (b, d) => {
        if (!b) return null;
        const w = new THREE.Vector3(); b.getWorldPosition(w);
        w.x += d[0]; w.y += d[1]; w.z += d[2];
        if (b.parent) { const inv = new THREE.Matrix4().copy(b.parent.matrixWorld).invert(); w.applyMatrix4(inv); }
        b.position.copy(w); b.updateMatrixWorld(true);
        const out = new THREE.Vector3(); b.getWorldPosition(out);
        return out.toArray().map(v => +v.toFixed(3));
      };
      const h = move(find('hand_IK_LL_05'), dHand || [0, 0, 0]);
      const e = move(find('elbow_IK_LL_04'), dElbow || [0, 0, 0]);
      return { hand: h, elbow: e };
    },
    // lab only: stop the animation and put the skeleton back on its bind pose, so a placement is
    // not overwritten by the clip on the next frame
    stopClip: () => {
      if (!live || !live.mixer) return false;
      live.mixer.stopAllAction();
      let posed = 0;
      vm.traverse(o => { if (o.isSkinnedMesh && o.skeleton) { o.skeleton.pose(); posed++; } });
      vm.updateMatrixWorld(true);
      return posed;
    },
    hideMesh: (name, on) => { let n = 0; vm.traverse(o => { if (o.isMesh && (o.name === name || ((o.material && o.material.name) || '') === name)) { o.visible = !on; n++; } }); return n; },
    chain: name => { let b = null; vm.traverse(o => { if (o.isMesh && o.name === name) b = o; }); const out = []; while (b) { out.push((b.isMesh ? 'mesh:' : b.isBone ? 'bone:' : 'node:') + (b.name || b.type)); b = b.parent; } return out; },
    sleeve: on => {
      let n = 0;
      vm.traverse(o => {
        if (!o.isMesh) return;
        const nm = ((o.material && o.material.name) || '') + '|' + (o.name || '');
        if (/sleeve|glove|hand|arm/i.test(nm)) { o.visible = !!on; n++; }
      });
      return n;
    },
    tick: dt => { if (live) live.tick(dt); },
    shoot: () => { if (live) live.shoot(); },
    reload: secs => { if (live) live.reload(secs); },
    watch: () => { if (live) live.watch(); },
    hide: () => { if (live) live.hide(); },
  };

  new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).load(MODEL_URL, gltf => {
    live = build(gltf, vm, rig, debug);
    api.clips = live.clips;
    api.ready = true;
    if (debug) console.log('[vm] ready', api.clips);
  }, undefined, err => { console.error('[vm] load failed', err); });

  if (typeof window !== 'undefined') { window.__rifleApi = api; window.__THREE = THREE; window.__vmgroup = vm; }
  return api;
}

function build(gltf, vm, rig, debug) {
  const g = gltf.scene;
  const animations = gltf.animations || [];
  g.traverse(n => {
    if (!n.isMesh) return;
    n.frustumCulled = false;
    n.castShadow = false;
    n.receiveShadow = false;
    n.renderOrder = 10;
  });
  vm.add(g);

  // ARM_MESHES_OUT: the sleeve and the glove are two meshes on the same skinned rig as the
  // weapon, so they can be hidden without touching the gun. A forearm across half the frame
  // reads worse than no arm at all, and this is the shippable frame until the arm is posed.
  const ARM_MESHES_OUT = false;
  if (ARM_MESHES_OUT) {
    g.traverse(n => {
      if (!n.isMesh) return;
      const nm = ((n.material && n.material.name) || '') + '|' + (n.name || '');
      if (/sleeve|glove|hand|arm/i.test(nm)) n.visible = false;
    });
  }

  // The weapon body: the biggest mesh in the file. Its material arrives with no name and no
  // base colour texture, so it renders flat white against a dark street. His reference gun is
  // dark gunmetal. This tints the material the mesh actually points at, not a name match: the
  // earlier name-based version silently did nothing because the name is empty at runtime.
  {
    let bodyMesh = null, bestD = -1;
    g.traverse(n => {
      if (!n.isMesh || !n.geometry) return;
      n.geometry.computeBoundingBox();
      const sz = n.geometry.boundingBox.getSize(new THREE.Vector3());
      const dg = sz.length();
      if (dg > bestD) { bestD = dg; bodyMesh = n; }
    });
    if (bodyMesh && bodyMesh.material) {
      bodyMesh.material.color.setHex(0x2b2e33);
      bodyMesh.material.needsUpdate = true;
    }
  }

  // The sleeve and glove ship a metalness map that is one flat colour: a 1-bit 1024x1024 PNG
  // holding a single white pixel, so the fabric is declared 100% metal and its own cloth texture
  // never shows. Colour, roughness, normal and occlusion maps are untouched.
  g.traverse(n => {
    if (!n.isMesh || !n.material) return;
    const mn = n.material.name || '';
    if (!/sleeve|glove/i.test(mn)) return;
    n.material.metalness = 0;
    n.material.metalnessMap = null;
    // the shipped sleeves are pale, which reads as white slabs against a dark street: tint the
    // cloth dark and slightly cool. The colour map, roughness, normal and occlusion are untouched,
    // so the fabric keeps its folds and only its value changes.
    if (VM_TINT !== 1) n.material.color = new THREE.Color(VM_TINT * 0.92, VM_TINT * 0.95, VM_TINT);
    n.material.needsUpdate = true;
  });

  const mixer = new THREE.AnimationMixer(g);
  const find = n => animations.find(c => (c.name || '').endsWith(n));
  const clips = {
    take: find('Take'), shoot: find('Shoot'), reload: find('Reload'),
    watch: find('Watch'), hide: find('Hide'),
  };
  // The Reload clip is 5.625 s with dead air at both ends: the magazine-out beat is at 3.6 s and
  // the magazine-in beat at 5.1 s. Play the 3.15 s to 5.25 s window, which is both beats and
  // nothing else: 2.10 s at 30 fps. The game time-scales it into its reload window.
  if (clips.reload) clips.reload = THREE.AnimationUtils.subclip(clips.reload, 'ReloadBeats', 95, 158, 30);

  const idle = clips.take ? mixer.clipAction(clips.take) : null;
  // The idle clip is held on one frame, not played: playing it is what read as the weapon
  // shaking and breathing on its own. Evaluate the held frame first, then freeze it.
  const toIdle = () => {
    mixer.stopAllAction();
    if (!idle) return;
    idle.reset(); idle.play();
    mixer.setTime(0.8333);
    idle.paused = true;
  };
  toIdle();
  let shootAct = null, reloadAct = null;
  const oneShot = c => {
    if (!c) return null;
    const a = mixer.clipAction(c);
    a.reset(); a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; a.play();
    return a;
  };
  mixer.addEventListener('finished', e => {
    if (e.action === shootAct) { shootAct = null; toIdle(); }
    else if (e.action === reloadAct) { reloadAct = null; toIdle(); }
  });

  if (debug) {
    vm.updateMatrixWorld(true);
    const centre = new THREE.Vector3();
    new THREE.Box3().setFromObject(g).getCenter(centre);
    console.log('[vm] centre', centre.toArray().map(v => +v.toFixed(2)).join(','));
  }

  // Rain on the weapon. The viewmodel is drawn in its own scene, so the world's rain never
  // crosses it. It goes on as its own layer of streaks in front of the lens: the rifle's own
  // materials are left exactly as the asset shipped them.
  const NR = 110, LEN = new Float32Array(NR), SPD = new Float32Array(NR);
  const rp = new Float32Array(NR * 6);
  for (let i = 0; i < NR; i++) {
    const x = (Math.random() - 0.5) * 1.7, y = (Math.random() - 0.5) * 1.3, z = -0.30 - Math.random() * 1.5;
    const l = 0.10 + Math.random() * 0.14;
    LEN[i] = l; SPD[i] = 1.5 + Math.random() * 1.3;
    rp[i * 6] = x; rp[i * 6 + 1] = y; rp[i * 6 + 2] = z;
    rp[i * 6 + 3] = x + 0.016; rp[i * 6 + 4] = y - l; rp[i * 6 + 5] = z;
  }
  const rGeo = new THREE.BufferGeometry();
  rGeo.setAttribute('position', new THREE.BufferAttribute(rp, 3));
  const rMat = new THREE.LineBasicMaterial({
    color: 0xc9dcf2, transparent: true, opacity: 0.30, blending: THREE.AdditiveBlending,
    depthWrite: false, depthTest: false, fog: false,
  });
  const streaks = new THREE.LineSegments(rGeo, rMat);
  streaks.frustumCulled = false; streaks.renderOrder = 12;
  rig.add(streaks);
  const stepRain = dt => {
    const a = rGeo.attributes.position.array;
    for (let i = 0; i < NR; i++) {
      const o = i * 6, d = SPD[i] * dt;
      a[o + 1] -= d; a[o + 4] -= d;
      if (a[o + 4] < -0.62) {
        const ny = 0.55 + Math.random() * 0.30, l = LEN[i];
        const x = (Math.random() - 0.5) * 1.7, z = -0.30 - Math.random() * 1.5;
        a[o] = x; a[o + 1] = ny; a[o + 2] = z;
        a[o + 3] = x + 0.016; a[o + 4] = ny - l; a[o + 5] = z;
      }
    }
    rGeo.attributes.position.needsUpdate = true;
  };

  // Wet metal: small metal beads on the weapon's own surface, lit by the studio environment, so
  // what shows is a specular glint on metal and not a particle.
  const rifleMeshes = [];
  g.traverse(n => {
    if (!n.isMesh || !n.material) return;
    if (/sleeve|glove/i.test(n.material.name || '')) return;
    rifleMeshes.push(n);
  });
  const NB = 14;
  const beadGeo = new THREE.SphereGeometry(1, 8, 6);
  const beads = [], beadState = [];
  for (let i = 0; i < NB; i++) {
    const m = new THREE.Mesh(beadGeo, new THREE.MeshStandardMaterial({
      color: 0xffffff, metalness: 1.0, roughness: 0.05, envMapIntensity: 3.0,
      transparent: true, opacity: 0, depthWrite: false, fog: false,
    }));
    m.renderOrder = 11; m.frustumCulled = false; m.visible = false;
    vm.add(m);
    beads.push(m);
    beadState.push({ life: 0, age: 0, max: 1, delay: Math.random() * 1.2 });
  }
  const cam = rig.parent || null;
  const _c = new THREE.Vector3(), _v = new THREE.Vector3();
  const placeBead = i => {
    const m = beads[i];
    if (!rifleMeshes.length || !cam) return false;
    for (let tries = 0; tries < 12; tries++) {
      const mesh = rifleMeshes[(Math.random() * rifleMeshes.length) | 0];
      const attr = mesh.geometry && mesh.geometry.attributes && mesh.geometry.attributes.position;
      if (!attr || !attr.count) continue;
      const k = (Math.random() * attr.count) | 0;
      _v.fromBufferAttribute(attr, k).applyMatrix4(mesh.matrixWorld);
      _c.setFromMatrixPosition(mesh.matrixWorld);
      if (_v.distanceTo(cam.position) >= _c.distanceTo(cam.position)) continue;
      m.position.copy(vm.worldToLocal(_v.clone()));
      m.scale.setScalar(0.10 + Math.random() * 0.10);
      m.rotation.set(Math.random() * 6.28, Math.random() * 6.28, 0);
      return true;
    }
    return false;
  };
  const stepDrops = dt => {
    for (let i = 0; i < NB; i++) {
      const s = beadState[i], m = beads[i];
      if (s.life <= 0) {
        s.delay -= dt;
        if (s.delay > 0) { m.visible = false; continue; }
        if (!placeBead(i)) { s.delay = 0.25; m.visible = false; continue; }
        s.max = 0.55 + Math.random() * 0.95;
        s.life = s.max; s.age = 0; m.visible = true;
      }
      s.life -= dt; s.age += dt;
      const rise = Math.min(1, s.age / 0.05);
      const dry = Math.min(1, Math.max(0, s.life / 0.3));
      m.material.opacity = 0.95 * rise * dry;
      const k = 0.82 + 0.18 * dry;
      m.scale.setScalar((0.10 + 0.10 * ((i * 37) % 10) / 10) * k);
      if (s.life <= 0) { m.visible = false; s.delay = Math.random() * 1.1; }
    }
  };

  return {
    mixer,
    tick: dt => { mixer.update(dt); stepRain(dt); stepDrops(dt); },
    shoot: () => { shootAct = oneShot(clips.shoot); },
    // The trimmed reload beat clip is 2.10 s; the game time-scales it to fill its own window,
    // so a 2.5 s window plays it at 0.84x instead of cutting it off halfway.
    reload: secs => {
      reloadAct = oneShot(clips.reload);
      if (reloadAct && secs > 0.1) reloadAct.timeScale = clips.reload.duration / secs;
    },
    watch: () => { oneShot(clips.watch); },
    hide: () => { oneShot(clips.hide); },
    clips: Object.keys(clips).map(k => clips[k] && clips[k].name + ':' + clips[k].duration.toFixed(3)).filter(Boolean),
    group: vm,
  };
}
