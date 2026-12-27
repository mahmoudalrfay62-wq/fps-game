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
  // neutral studio environment, matched to the Sketchfab preview: grey walls and softboxes.
  // The sunset sky that lights the city washes the rifle orange and kills its own PBR.
  scene.environment = assets.hdriStudio || assets.hdri || null;
  if ('environmentIntensity' in scene) scene.environmentIntensity = 1.0;
  for (const h of holders) if (h) h.visible = false;

  const mixer = new THREE.AnimationMixer(g);
  const find = n => ar.animations.find(c2 => (c2.name || '').endsWith(n));
  const clips = {
    take: find('Take'), shoot: find('Shoot'), reload: find('Reload'),
    watch: find('Watch'), hide: find('Hide'),
  };
  // All five clips the GLB ships are wired. Take is the held/idle loop, Shoot and Reload are
  // one-shots that hand back to it, Watch and Hide are exposed for the win and loss states.
  const idle = clips.take ? mixer.clipAction(clips.take) : null;
  // The idle clip is held on one frame, not played: playing it is what read as the weapon
  // shaking and breathing on its own. The last frame of Take is the settled hold pose.
  const toIdle = () => {
    mixer.stopAllAction();
    if (!idle) return;
    idle.reset(); idle.play(); idle.paused = true;
    mixer.setTime(0.8333);
  };
  toIdle();
  let shootAct = null, reloadAct = null;
  const oneShot = c2 => {
    if (!c2) return null;
    const a = mixer.clipAction(c2);
    a.reset(); a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; a.play();
    return a;
  };
  mixer.addEventListener('finished', e => {
    if (e.action === shootAct) { shootAct = null; toIdle(); }
    else if (e.action === reloadAct) { reloadAct = null; toIdle(); }
  });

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
  // crosses it. It goes on as its own layer of streaks in front of the lens: the rifle's own
  // materials are left exactly as the asset shipped them, no roughness, metalness or gloss.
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

  // The delivered sleeve and glove draw exactly as they shipped: they are the arm of the asset
  // the user pointed at, and with a studio environment on the scene they read as fabric.
  // The sleeve and glove ship a metalness map that is one flat colour: a 1-bit 1024x1024 PNG
  // holding a single white pixel, so the fabric is declared 100% metal and its own dark cloth
  // texture never shows. The Sketchfab preview of this same asset draws matte fabric, so the
  // metal flag is switched off for these two materials only. Colour, roughness, normal and
  // occlusion maps are untouched.
  g.traverse(n => {
    if (!n.isMesh || !n.material) return;
    const mn = n.material.name || '';
    if (!/sleeve|glove/i.test(mn)) return;
    n.material.metalness = 0;
    n.material.metalnessMap = null;
    n.material.needsUpdate = true;
  });

  // The support arm's sleeve lies across the muzzle: it hid the barrel tip, and with it every
  // flash fired at the tip. The glove stays on the grip, so the weapon is still held by a hand
  // and the arm is a suggestion at the edge of the frame instead of a mass over the barrel.
  g.traverse(n => {
    if (!n.isMesh || !n.material) return;
    if (/sleeve/i.test(n.material.name || '')) n.visible = false;
  });

  if (/rifletune/.test(location.search)) {
    window.__vm = vm; window.__BB = THREE.Box3; window.__T = THREE;
    // freeze the viewmodel on one clip frame, so two builds can be compared pixel for pixel
    window.__pose = (nm, t) => {
      const c2 = find(nm);
      if (!c2) return 'noclip';
      mixer.stopAllAction();
      const a = mixer.clipAction(c2);
      a.reset(); a.play(); a.paused = true;
      mixer.setTime(t || 0);
      return c2.name;
    };
  }

  return {
    tick: dt => { mixer.update(dt); stepRain(dt); },
    shoot: () => { shootAct = oneShot(clips.shoot); },
    // The reload clip is 5.625 s and the game's reload window is shorter, so the clip is
    // time-scaled to finish exactly inside it instead of being cut off halfway.
    reload: (secs) => {
      reloadAct = oneShot(clips.reload);
      if (reloadAct && secs > 0.1) reloadAct.timeScale = clips.reload.duration / secs;
    },
    watch: () => { oneShot(clips.watch); },
    hide: () => { oneShot(clips.hide); },
    clips: Object.keys(clips).map(k => clips[k] && clips[k].name + ':' + clips[k].duration.toFixed(3)).filter(Boolean),
    group: vm,
  };
}
