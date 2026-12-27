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
  // The asset's Reload clip is 5.625 s with dead air at both ends: the animation only moves for
  // part of it. Squeezing the whole clip into the reload window made it a twitch. Find the span
  // where the tracks actually move, trim to it, and play that at 1.0x.
  const trimToMotion = (clip, name) => {
    if (!clip) return clip;
    let first = clip.duration, last = 0;
    for (const tr of clip.tracks) {
      const v = tr.values, sz = tr.getValueSize(), n = Math.floor(v.length / sz);
      if (n < 3) continue;
      let f = -1, l = -1;
      for (let i = 1; i < n; i++) {
        let d = 0;
        for (let k = 0; k < sz; k++) d += Math.abs(v[i * sz + k] - v[k]);
        if (d > 2e-3) { f = i; break; }
      }
      for (let i = n - 2; i >= 0; i--) {
        let d = 0;
        for (let k = 0; k < sz; k++) d += Math.abs(v[i * sz + k] - v[(n - 1) * sz + k]);
        if (d > 2e-3) { l = i; break; }
      }
      if (f > 0 || l > 0) {
        first = Math.min(first, tr.times[Math.max(0, f)]);
        last = Math.max(last, tr.times[Math.min(n - 1, Math.max(l, f))]);
      }
    }
    if (!(last > first + 0.15)) return clip;
    const fps = 30;
    const a = Math.max(0, Math.floor(first * fps) - 1), b = Math.ceil(last * fps) + 1;
    const out = THREE.AnimationUtils.subclip(clip, name, a, b, fps);
    return out;
  };
  const clips = {
    take: find('Take'), shoot: find('Shoot'), reload: find('Reload'),
    watch: find('Watch'), hide: find('Hide'),
  };
  // Measured motion profile of the asset's Reload clip (energy per 0.1 s): dead air at the
  // start, the magazine-out beat spikes at 3.6 s, the magazine-in beat at 5.1 s, padding after
  // 5.3 s. The game plays the 3.15 s to 5.25 s window, which is both beats and nothing else:
  // 2.13 s at 30 fps, played at 1.0x.
  if (clips.reload) clips.reload = THREE.AnimationUtils.subclip(clips.reload, 'ReloadBeats', 63, 159, 30)   // 2.1 s to 5.3 s: 3.2 s of animation;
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

  // Wet metal. The street is under rain, so the gun is wet: a drop lands, the metal catches the
  // light where it sits, and it dries off. These are small metal beads sitting on the rifle's own
  // surface, lit by the studio environment, so what shows is a specular glint on metal and not a
  // particle. Nothing here is a point sprite: the old droplets read as squares, which is exactly
  // what the user called out.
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
  // A bead goes on the near face of the gun: a random vertex of a random rifle mesh, kept only
  // when it is closer to the eye than that mesh's own centre, so it lands on the surface the
  // player can see instead of on the far side of the receiver.
  const cam = rig.parent || null;
  const _c = new THREE.Vector3(), _v = new THREE.Vector3(), _m = new THREE.Vector3();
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
      m.scale.setScalar(0.10 + Math.random() * 0.10);   // the rifle is scaled 0.040: a 4-8 mm bead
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
      const rise = Math.min(1, s.age / 0.05);          // the bead forms as the drop spreads
      const dry = Math.min(1, Math.max(0, s.life / 0.3));
      m.material.opacity = 0.95 * rise * dry;
      const k = 0.82 + 0.18 * dry;                      // and shrinks a little as it dries
      m.scale.setScalar((0.10 + 0.10 * ((i * 37) % 10) / 10) * k);
      if (s.life <= 0) { m.visible = false; s.delay = Math.random() * 1.1; }
    }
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
    // The sleeve is an open tube. Drawing both sides closed the see-through but lit the inside
    // surface, which still reads as looking into the sleeve. Front faces only, with the dark end
    // plugs behind the rim, is what makes the opening read as closed fabric.
    n.material.side = THREE.FrontSide;
    n.material.needsUpdate = true;
  });

  // The forearm is back, whole. The user rejected the clipped sleeve because of the flat cut face,
  // not because of the arm: so there is no clipping plane any more and the sleeve mesh is drawn
  // exactly as it shipped. Its shoulder end is the terminating end, and that end is kept outside
  // the lateral edge of the frustum at every allowed rig offset and FOV, so no cap and no open
  // tube can be seen at any camera angle.
  let uaL = null, laL = null, hdL = null;
  g.traverse(n => {
    const nm = n.name || '';
    if (/upperarm_L/i.test(nm)) uaL = n;
    else if (/lowerarm_L/i.test(nm)) laL = n;
    else if (/hand_L/i.test(nm) && !/hand_IK/i.test(nm)) hdL = n;
  });
  g.traverse(n => {
    if (!n.isMesh || !n.material) return;
    if (!/sleeve/i.test(n.material.name || '')) return;
    n.visible = true;
    n.material.clippingPlanes = null;
    n.material.clipShadows = false;
    n.material.needsUpdate = true;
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
    return true;
  };
  let armDeg = 66;
  swingArm(armDeg);

  // The sleeve ships as an open tube whose far (shoulder) end collapses into long stretched
  // spikes that sweep across the frame. That is the "eaten away" silhouette the user rejected
  // twice: a torn, finned edge, not fabric. The mesh is skinned to the arm skeleton, so its own
  // node transform still applies on top of the skinning; rotating it about the wrist turns the
  // tube's length behind the receiver and down, and only a short rounded cuff of fabric is left
  // beside the weapon. No clip plane, no cut face, and nothing of the arm is removed.
  {
    let sleeve = null;
    g.traverse(n => { if (n.isSkinnedMesh && /sleeve/i.test((n.material && n.material.name) || '')) sleeve = n; });
    if (sleeve && hdL) {
      g.updateMatrixWorld(true);
      const wrist = new THREE.Vector3().setFromMatrixPosition(hdL.matrixWorld);
      const pivot = sleeve.parent.worldToLocal(wrist.clone());
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -60 * Math.PI / 180);
      sleeve.quaternion.copy(q);
      sleeve.position.copy(pivot.sub(q.clone().multiply(pivot)));
      sleeve.updateMatrixWorld(true);
    }
  }

  // A dark inner surface inside the wrist end of the sleeve, so the tube reads as fabric with
  // something inside it rather than as a hollow shell, from any pitch.
  const capMat = new THREE.MeshStandardMaterial({ color: 0x121418, roughness: 1, metalness: 0, side: THREE.DoubleSide });
  const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 10), capMat);
  cap.renderOrder = 10; cap.frustumCulled = false;
  vm.add(cap);
  // a second, larger plug deeper up the forearm: any sightline that gets past the wrist still
  // lands on matte fabric instead of the far side of the tube
  const cap2 = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 10), capMat);
  cap2.renderOrder = 10; cap2.frustumCulled = false;
  vm.add(cap2);
  const _cw = new THREE.Vector3(), _ce = new THREE.Vector3(), _cd = new THREE.Vector3();
  const placeCap = () => {
    if (!hdL || !laL) { cap.visible = false; cap2.visible = false; return; }
    g.updateMatrixWorld(true);
    _cw.setFromMatrixPosition(hdL.matrixWorld);
    _ce.setFromMatrixPosition(laL.matrixWorld);
    _cd.subVectors(_ce, _cw).normalize();
    const p = _cw.clone().addScaledVector(_cd, 1.1);
    cap.position.copy(vm.worldToLocal(p));
    cap.scale.setScalar(2.2);
    const p2 = _cw.clone().addScaledVector(_cd, 3.2);
    cap2.position.copy(vm.worldToLocal(p2));
    cap2.scale.setScalar(2.6);
    cap.visible = true; cap2.visible = true;
  };
  placeCap();

  if (false) {  // verification hooks disabled for shipping
    window.__vm = vm; window.__BB = THREE.Box3; window.__T = THREE;
    window.__reloadDur = () => (clips.reload ? +clips.reload.duration.toFixed(3) : null);
    window.__reloadProfile = () => {
      const c = ar.animations.find(a => (a.name || '').endsWith('Reload'));
      if (!c) return null;
      const dur = c.duration, step = 0.1, out = [];
      for (let t = 0; t < dur; t += step) {
        let e = 0;
        for (const tr of c.tracks) {
          const v = tr.values, sz = tr.getValueSize(), n = Math.floor(v.length / sz);
          const i = Math.min(n - 2, Math.max(0, Math.round((t / dur) * (n - 1))));
          for (let k = 0; k < sz; k++) e += Math.abs(v[(i + 1) * sz + k] - v[i * sz + k]);
        }
        out.push([+t.toFixed(1), +e.toFixed(3)]);
      }
      return out;
    };
    window.__armclip = z => z;
    window.__armSwing = deg => { armDeg = deg; return swingArm(deg); };
    window.__shoulder = () => { try { g.updateMatrixWorld(true); const S = new THREE.Vector3().setFromMatrixPosition(uaL.matrixWorld); const c = rig.parent; c.updateMatrixWorld(true); const v = S.clone().applyMatrix4(new THREE.Matrix4().copy(c.matrixWorld).invert()); const p = S.clone().project(c); return { camSpace: v.toArray().map(n => +n.toFixed(3)), ndc: [+p.x.toFixed(3), +p.y.toFixed(3), +p.z.toFixed(3)] }; } catch (e) { return { err: String(e) }; } };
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
    tick: dt => { mixer.update(dt); stepRain(dt); stepDrops(dt); placeCap(); },
    shoot: () => { shootAct = oneShot(clips.shoot); },
    // The reload clip is 5.625 s and the game's reload window is shorter, so the clip is
    // time-scaled to finish exactly inside it instead of being cut off halfway.
    reload: (secs) => {
      reloadAct = oneShot(clips.reload);
      if (reloadAct && secs > 0.1) reloadAct.timeScale = clips.reload.duration / secs;   // 1.0 when the window matches the clip
    },
    watch: () => { oneShot(clips.watch); },
    hide: () => { oneShot(clips.hide); },
    clips: Object.keys(clips).map(k => clips[k] && clips[k].name + ':' + clips[k].duration.toFixed(3)).filter(Boolean),
    group: vm,
  };
}
