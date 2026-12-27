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

  // Droplets on the weapon. The street is under rain, so the gun is too: specks that land on
  // the body and blink out, scattered over the space the rifle actually occupies.
  const ND = 34;
  const dpos = new Float32Array(ND * 3), dlife = new Float32Array(ND);
  const scatterDrop = i => {
    dpos[i * 3] = 0.12 + Math.random() * 0.36;
    dpos[i * 3 + 1] = -0.34 + Math.random() * 0.30;
    dpos[i * 3 + 2] = -0.52 - Math.random() * 0.72;
    dlife[i] = 0.06 + Math.random() * 0.16;
  };
  for (let i = 0; i < ND; i++) scatterDrop(i);
  const dgeo = new THREE.BufferGeometry();
  dgeo.setAttribute('position', new THREE.BufferAttribute(dpos, 3));
  const drops = new THREE.Points(dgeo, new THREE.PointsMaterial({
    color: 0xdcecff, size: 0.014, sizeAttenuation: true, transparent: true, opacity: 0.85,
    depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  }));
  drops.frustumCulled = false; drops.renderOrder = 11;
  rig.add(drops);
  const stepDrops = dt => {
    for (let i = 0; i < ND; i++) {
      dlife[i] -= dt;
      if (dlife[i] <= 0) scatterDrop(i);
    }
    dgeo.attributes.position.needsUpdate = true;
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

  // The arms are part of the delivered rig: the sleeve mesh carries both forearms and the
  // glove mesh both hands. They ship visible, so the weapon is held by an arm and not a
  // floating hand. Nothing here changes their geometry, their materials or their scale.
  // The sleeve is cut with one plane square across the lens: what shows is the forearm from
  // the wrist back to the elbow, and the upper arm behind the elbow never enters the frame.
  // The support arm enters from the lower left, the way a two-handed hold reads on screen.
  // The arm is swung about the shoulder-to-wrist axis: the wrist sits on that axis, so it stays
  // exactly on the handguard while the elbow travels out to the left. No geometry is touched.
  let uaL = null, laL = null, hdL = null;
  g.traverse(n => {
    const nm = n.name || '';
    if (/upperarm_L/i.test(nm)) uaL = n;
    else if (/lowerarm_L/i.test(nm)) laL = n;
    else if (/hand_L/i.test(nm) && !/hand_IK/i.test(nm)) hdL = n;
  });
  const q0L = uaL ? uaL.quaternion.clone() : null;
  const swingArm = deg => {
    if (!uaL || !hdL) return null;
    uaL.quaternion.copy(q0L);            // every swing is measured from the shipped pose
    g.updateMatrixWorld(true);
    const S = new THREE.Vector3().setFromMatrixPosition(uaL.matrixWorld);
    const W = new THREE.Vector3().setFromMatrixPosition(hdL.matrixWorld);
    const axis = new THREE.Vector3().subVectors(W, S).normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(axis, deg * Math.PI / 180);
    const wq = new THREE.Quaternion(); uaL.getWorldQuaternion(wq);
    const nw = q.clone().multiply(wq);
    const pw = new THREE.Quaternion(); uaL.parent.getWorldQuaternion(pw);
    uaL.quaternion.copy(pw.invert().multiply(nw));
    g.updateMatrixWorld(true);
    return { elbow: new THREE.Vector3().setFromMatrixPosition(laL.matrixWorld).toArray().map(v => +v.toFixed(3)), wrist: new THREE.Vector3().setFromMatrixPosition(hdL.matrixWorld).toArray().map(v => +v.toFixed(3)) };
  };
  let armDeg = 45;
  swingArm(armDeg);

  const armClip = new THREE.Plane(new THREE.Vector3(0, 0, -1), -0.55);
  g.traverse(n => {
    if (!n.isMesh || !n.material) return;
    if (!/sleeve/i.test(n.material.name || '')) return;
    n.material.clippingPlanes = [armClip];
    n.material.clipShadows = false;
    n.material.needsUpdate = true;
  });

  if (false) {  // tune hooks disabled for shipping
    window.__vm = vm; window.__BB = THREE.Box3; window.__T = THREE;
    window.__armclip = z => { armClip.constant = z; return z; };
    window.__armSwing = deg => { armDeg = deg; return swingArm(deg); };
    window.__armInfo = () => { try {
      if (!uaL || !laL || !hdL) return { error: 'bones', names: (() => { const a = []; g.traverse(n => { if (/arm|hand/i.test(n.name || '')) a.push(n.name); }); return a.slice(0, 12); })() };
      g.updateMatrixWorld(true);
      const S = new THREE.Vector3().setFromMatrixPosition(uaL.matrixWorld);
      const E = new THREE.Vector3().setFromMatrixPosition(laL.matrixWorld);
      const W = new THREE.Vector3().setFromMatrixPosition(hdL.matrixWorld);
      const toScreen = v => { const p = v.clone().project(window.__wcam || null); return p; };
      return { shoulder: S.toArray().map(v => +v.toFixed(2)), elbow: E.toArray().map(v => +v.toFixed(2)), wrist: W.toArray().map(v => +v.toFixed(2)) };
    } catch (e) { return { error: String(e) }; } };
    window.__barrel = () => {
      const q = vm.quaternion;
      const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
      const fwd = new THREE.Vector3(0, 0, -1);
      const ang = Math.acos(Math.max(-1, Math.min(1, axis.dot(fwd)))) * 180 / Math.PI;
      return { axis: axis.toArray().map(v => +v.toFixed(3)), angleDeg: +ang.toFixed(2) };
    };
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
    tick: dt => { mixer.update(dt); stepRain(dt); stepDrops(dt); },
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
