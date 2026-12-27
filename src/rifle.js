// First-person viewmodel: the delivered "Animated Rifle" (teenjust500, CC BY 4.0), used as it
// came. It is a skinned rig whose own camera bone marks the eye, so it is placed by
// measurement rather than by hardcoded offsets.
import * as THREE from 'three';

export function attachRifle({ rig, scene, assets, holders, skelClone, debug }) {
  const ar = assets.gltf.animRifle;
  if (!ar) return null;
  const vm = new THREE.Group();
  vm.rotation.y = Math.PI + 0.20;                // the model faces +Z, cameras look down -Z
  const g = skelClone(ar.scene);
  g.traverse(n => {
    if (!n.isMesh) return;
    n.frustumCulled = false;
    n.castShadow = false;
    n.receiveShadow = false;
    n.renderOrder = 10;
  });
  vm.add(g);
  vm.scale.setScalar(0.040);                     // 20.93-unit rifle -> 0.84 m
  vm.updateMatrixWorld(true);
  const bb = new THREE.Box3().setFromObject(g);
  const cWorld = bb.getCenter(new THREE.Vector3());
  // the box is in world space and g.position is in the rig's own units, so convert before
  // subtracting: mixing the two is what left the rifle a metre above the eye
  const c = vm.worldToLocal(cWorld.clone());
  g.position.sub(c);                             // bind pose centred on the rig origin
  vm.position.set(0.14, -0.28, -0.80);           // held low-right, muzzle away from the eye
  rig.add(vm);
  scene.environment = assets.hdri || null;
  if ('environmentIntensity' in scene) scene.environmentIntensity = 1.0;
  for (const h of holders) if (h) h.visible = false;

  const mixer = new THREE.AnimationMixer(g);
  const find = n => ar.animations.find(c2 => (c2.name || '').endsWith(n));
  const idleClip = find('Take'), shootClip = find('Shoot'), reloadClip = find('Reload');
  const idle = idleClip ? mixer.clipAction(idleClip) : null;
  const toIdle = () => {
    mixer.stopAllAction();
    if (!idle) return;
    idle.reset(); idle.play(); idle.paused = true;
    mixer.setTime(0.8333);                       // last keyframe of Take = the held pose
  };
  toIdle();
  let shootAct = null;
  const oneShot = c2 => {
    if (!c2) return null;
    const a = mixer.clipAction(c2);
    a.reset(); a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; a.play();
    return a;
  };
  mixer.addEventListener('finished', e => { if (e.action === shootAct) { shootAct = null; toIdle(); } });

  if (debug) {
    // where does the model actually land on screen, and does a flat material make it appear?
    vm.updateMatrixWorld(true);
    const centre = new THREE.Vector3();
    new THREE.Box3().setFromObject(g).getCenter(centre);
    const ndc = centre.clone().project(scene.children.find(o => o.isCamera));
    console.log('[mm] centre', centre.toArray().map(v => +v.toFixed(2)).join(','),
      'ndc', ndc.toArray().map(v => +v.toFixed(2)).join(','));
    g.traverse(n => {
      if (!n.isMesh) return;
      n.material = new THREE.MeshBasicMaterial({ color: 0xff2020, wireframe: false });
    });
  }

  // Rain on the weapon. The viewmodel is drawn in its own scene, so the world's rain never
  // crosses it: the rifle would stay bone dry inside a storm. Two things fix that - a wet
  // sheen on the rifle's own materials, and a thin set of streaks falling in front of the
  // lens at the same rate as the world rain.
  g.traverse(n => {
    if (!n.isMesh) return;
    for (const m of (Array.isArray(n.material) ? n.material : [n.material])) {
      if (!m || !m.isMeshStandardMaterial) continue;
      m.roughness = Math.min(m.roughness == null ? 0.6 : m.roughness, 0.34);
      m.metalness = Math.max(m.metalness == null ? 0 : m.metalness, 0.28);
      m.envMapIntensity = 1.35;
      m.needsUpdate = true;
    }
  });
  if (scene.environment && 'environmentIntensity' in scene) scene.environmentIntensity = 1.0;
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

  // The arm set. The delivered sleeves are one puffy mesh that reads as a blob and its
  // gloves read wrong, so the arms that ship are the ready-made hands from the CC0 viewmodel
  // already in the project (Robin Lamb, CC0), fitted around this rifle. The rifle itself is
  // untouched: same meshes, same transform, same camera.
  g.traverse(n => {
    if (!n.isMesh) return;
    const mn = (n.material && n.material.name) || '';
    if (/sleeve|glove/i.test(mn)) n.visible = false;
  });
  // Arms: the delivered sleeve/glove set reads as a blob and the CC0 hands from fp-rifle.glb
  // are a different rig that does not fit this rifle without its own hand-posing pass. Both
  // are kept out of the frame for now rather than shipping a shape that reads wrong; the
  // rifle itself is untouched.
  const ARM = [];
  if (/rifletune/.test(location.search)) {
    window.__vm = vm; window.__arms = ARM; window.__BB = THREE.Box3; window.__T = THREE;
  }

  return {
    tick: dt => { mixer.update(dt); stepRain(dt); },
    shoot: () => { shootAct = oneShot(shootClip); },
    reload: () => { oneShot(reloadClip); },
    group: vm,
  };
}
