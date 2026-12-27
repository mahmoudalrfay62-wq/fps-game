// bots.js — enemy soldiers (Quaternius SWAT, CC0) with a small state machine.
import * as THREE from 'three';
import { clone as skelClone } from 'three/addons/utils/SkeletonUtils.js';
import { SPAWNS } from './world.js';
import { findBone } from './rig.js';

const NAMES = ['أحمد', 'كريم', 'سمير', 'طارق', 'يوسف', 'حسن', 'باسم', 'رامي'];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// the rifle a bot carries in its right hand (tunable from the URL while building)
const _P = new URLSearchParams(location.search);
const GUN_ROT = (_P.get('gunrot') || '0.10,2.59,0.14').split(',').map(Number);
const GUN_POS = (_P.get('gunpos') || '-0.21,1.09,0.24').split(',').map(Number);
const GUN_LEN = Number(_P.get('gunlen') || 0.68);
const rayDown = new THREE.Vector3(0, -1, 0);

function sphereHit(origin, dir, center, radius) {
  const oc = new THREE.Vector3().subVectors(center, origin);
  const t = oc.dot(dir);
  if (t < 0) return null;
  const d2 = oc.lengthSq() - t * t;
  if (d2 > radius * radius) return null;
  const th = Math.sqrt(radius * radius - d2);
  return t - th;
}

/** three sanitises glTF node names ('Wrist.R' -> 'WristR'), so try both spellings */
function bone(root, name) {
  return root.getObjectByName(name) || root.getObjectByName(name.replace(/\./g, '')) || root.getObjectByName(name.replace(/\./g, '_')) || null;
}

export class Bots {
  constructor(scene, assets, colliders, hooks) {
    this.scene = scene;
    this.assets = assets;
    this.colliders = colliders;
    this.hooks = hooks;
    this.list = [];
    this.rayc = new THREE.Raycaster();
    this.rayc.firstHitOnly = true;
    this.rayc.far = 60;
    this.src = assets.gltf.swat;
    this.clips = this.src ? this.src.animations : [];
    this.names = this.clips.map(c => c.name);
    console.log('SWAT clips:', this.names.join(' | '));
    this.pick = (re, fallback) => {
      const c = this.clips.find(x => re.test(x.name));
      return c ? c.name : fallback;
    };
    this.A = {
      idle: this.pick(/idle_gun/i, this.pick(/idle/i, null)),
      run: this.pick(/^.*\|run$/i, this.pick(/walk/i, this.pick(/run/i, null))),
      walk: this.pick(/\|walk$/i, null),
      runShoot: this.pick(/run_shoot/i, null),
      shoot: this.pick(/gun_shoot/i, this.pick(/shoot/i, null)),
      death: this.pick(/death/i, null),
      hit: this.pick(/hitrecieve_2|hitrecieve/i, null),
    };
    console.log('bot clips chosen', this.A);
    this.build((hooks && hooks.count) || 5);
  }

  build(n) {
    for (let i = 0; i < n; i++) {
      const mesh = this.src ? skelClone(this.src.scene) : new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.2, 4, 8), new THREE.MeshStandardMaterial({ color: 0x556 }));
      mesh.traverse(o => {
        if (o.isMesh) {
          o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
          if (o.material) {
            o.material = o.material.clone();
            o.material.envMapIntensity = 2.2;
            if (o.material.color) o.material.color.multiplyScalar(1.55);
            if (o.material.emissive) o.material.emissive.setHex(0x101418);
          }
        }
      });
      // rifle carried at the chest, in the bot's own space: the arm poses in the gun clips
      // already hold the hands out front, so the gun sits where the hands are
      this.scene.add(mesh);
      const mixer = new THREE.AnimationMixer(mesh);
      const acts = {};
      for (const [k, name] of Object.entries(this.A)) {
        const clip = this.clips.find(c => c.name === name);
        if (clip) { acts[k] = mixer.clipAction(clip); acts[k].setLoop(k === 'death' ? THREE.LoopOnce : THREE.LoopRepeat); }
      }
      const hips = findBone(mesh, 'hips');
      const bot = {
        mesh, mixer, acts, name: NAMES[i % NAMES.length], hp: 100, alive: true,
        pos: new THREE.Vector3(), state: 'idle', fireT: 1 + Math.random(), respawnT: 0,
        strafe: Math.random() < 0.5 ? 1 : -1, strafeT: 0, speed: 3.1 + Math.random() * 0.9,
        cur: null, deathT: 0, crouch: false, crouchT: 1 + Math.random() * 3, crouchAmt: 0,
        hips, hipsY: hips ? hips.position.y : 0,
        ulL: findBone(mesh, 'upperLegL'), ulR: findBone(mesh, 'upperLegR'),
        llL: findBone(mesh, 'lowerLegL'), llR: findBone(mesh, 'lowerLegR'),
        baseRot: { ulL: 0, ulR: 0, llL: 0, llR: 0 },
      };
      this.list.push(bot);
    }
    this.reset();
  }

  reset() {
    for (let i = 0; i < this.list.length; i++) {
      const b = this.list[i];
      b.hp = 100; b.alive = true; b.state = 'idle'; b.deathT = 0;
      const sp = SPAWNS[(i + 2) % SPAWNS.length];
      b.pos.copy(sp).add(new THREE.Vector3((Math.random() - 0.5) * 3, 0, (Math.random() - 0.5) * 3));
      b.mesh.position.copy(b.pos);
      b.mesh.rotation.set(0, Math.random() * 6.28, 0);
      b.mesh.visible = true;
      this.play(b, 'idle');
    }
  }

  /** give every bot a rifle in its hands: the model comes from the weapon rig, already normalised */
  mountGuns(makeGun) {
    for (const b of this.list) {
      const src = makeGun();
      if (!src) continue;
      const gh = new THREE.Group();
      gh.name = 'botgun';
      gh.add(src);
      gh.scale.setScalar(GUN_LEN / 0.47);          // the rig's MPX is 0.47 m long
      gh.rotation.set(GUN_ROT[0], GUN_ROT[1], GUN_ROT[2]);
      gh.position.set(GUN_POS[0], GUN_POS[1], GUN_POS[2]);
      b.mesh.add(gh);
      b.gh = gh;
    }
  }

  play(b, key) {
    if (!b.acts[key] || b.cur === key) return;
    const prev = b.acts[b.cur];
    if (prev) prev.fadeOut(0.22);
    const a = b.acts[key];
    a.reset().fadeIn(0.22).play();
    b.cur = key;
  }

  /** ray vs every live bot: chest + head spheres */
  raycast(origin, dir, maxDist = 120) {
    let best = null;
    for (const b of this.list) {
      if (!b.alive) continue;
      const base = b.mesh.position;
      const duck = 0.42 * (b.crouchAmt || 0);
      const chest = new THREE.Vector3(base.x, base.y + 1.1 - duck, base.z);
      const head = new THREE.Vector3(base.x, base.y + 1.62 - duck, base.z);
      const hc = sphereHit(origin, dir, chest, 0.42);
      const hh = sphereHit(origin, dir, head, 0.24);
      for (const [t, isHead] of [[hc, false], [hh, true]]) {
        if (t === null || t > maxDist) continue;
        if (!best || t < best.dist) {
          best = { bot: b, dist: t, head: isHead, point: origin.clone().add(dir.clone().multiplyScalar(t)) };
        }
      }
    }
    return best;
  }

  damage(b, dmg, from, w) {
    if (!b.alive) return false;
    b.hp -= dmg;
    // how hard the hit lands decides how the body goes down: a sniper round throws the bot
    // back and drops it, a burst from the SMG only staggers it
    if (from && b.pos) {
      const d = new THREE.Vector3().subVectors(b.pos, from); d.y = 0;
      if (d.lengthSq() > 0.0001) d.normalize();
      b.knock = { x: d.x, z: d.z, t: 0, power: Math.min(2.4, dmg / 42) };
    }
    if (b.hp <= 0) {
      b.alive = false; b.hp = 0; b.state = 'dead'; b.deathT = 0;
      this.play(b, 'death');
      this.hooks.onKill && this.hooks.onKill(b);
      return true;
    }
    if (b.acts.hit) {
      const a = b.acts.hit;
      a.reset(); a.setLoop(THREE.LoopOnce); a.play();
      setTimeout(() => { if (b.alive) this.play(b, b.state === 'run' ? 'run' : 'idle'); }, 320);
    }
    b.state = 'engage';
    return false;
  }

  /** crouch: shorten the legs and drop the body, so the bot really changes height */
  poseCrouch(b, dt) {
    const want = b.crouch ? 1 : 0;
    b.crouchAmt += (want - b.crouchAmt) * Math.min(1, dt * 7);
    const a = b.crouchAmt;
    b.crouchDrop = 0.42 * a;
    const k = 1 - 0.28 * a;
    for (const bn of [b.ulL, b.ulR, b.llL, b.llR]) if (bn) bn.scale.y = k;
  }

  hasLos(a, b) {
    const dir = new THREE.Vector3().subVectors(b, a);
    const d = dir.length();
    if (d < 0.5) return true;
    dir.normalize();
    this.rayc.set(a.clone().setY(a.y + 1.2), dir);
    this.rayc.far = d - 0.4;
    const hits = this.rayc.intersectObjects(this.colliders, false);
    return hits.length === 0;
  }

  update(dt, playerPos, active) {
    for (const b of this.list) {
      b.mixer.update(dt);
      this.poseCrouch(b, dt);
      if (!b.alive) {
        b.deathT += dt;
        if (b.knock) {
          b.knock.t += dt;
          const k = Math.max(0, 1 - b.knock.t / 0.5) * b.knock.power;
          b.mesh.position.x += b.knock.x * k * dt * 4.5;
          b.mesh.position.z += b.knock.z * k * dt * 4.5;
        }
        if (b.deathT > 3.4) {
          // respawn away from the player
          let sp = SPAWNS[0], bestD = -1;
          for (const s of SPAWNS) {
            const d = s.distanceTo(playerPos);
            if (d > bestD) { bestD = d; sp = s; }
          }
          b.pos.copy(sp).add(new THREE.Vector3((Math.random() - 0.5) * 4, 0, (Math.random() - 0.5) * 4));
          b.mesh.position.copy(b.pos);
          b.mesh.rotation.set(0, 0, 0);
          b.hp = 100; b.alive = true; b.state = 'idle'; b.deathT = 0; b.cur = null; b.knock = null;
          this.play(b, 'idle');
        }
        continue;
      }
      if (!active) continue;

      const toP = new THREE.Vector3().subVectors(playerPos, b.pos);
      const dist = toP.length();
      const flat = new THREE.Vector3(toP.x, 0, toP.z).normalize();
      b.mesh.rotation.y = Math.atan2(flat.x, flat.z);
      const los = dist < 55 && this.hasLos(b.pos, playerPos);

      // move: close in when far or no LOS, strafe when engaged
      let move = new THREE.Vector3();
      if (!los || dist > 22) {
        move.copy(flat);
        b.state = 'run';
        b.crouch = false;
        // wall check
        this.rayc.set(b.pos.clone().setY(1.0), flat);
        this.rayc.far = 1.3;
        if (this.rayc.intersectObjects(this.colliders, false).length) {
          move.set(-flat.z, 0, flat.x).multiplyScalar(b.strafe);
        }
      } else {
        b.state = 'engage';
        b.strafeT -= dt;
        if (b.strafeT <= 0) { b.strafeT = 1.2 + Math.random() * 1.6; b.strafe *= -1; }
        // duck behind cover between bursts instead of standing in the open
        b.crouchT -= dt;
        if (b.crouchT <= 0) { b.crouchT = 2.0 + Math.random() * 3.5; b.crouch = Math.random() < 0.55; }
        const side = new THREE.Vector3(-flat.z, 0, flat.x).multiplyScalar(b.strafe);
        move.copy(side).multiplyScalar(b.crouch ? 0.25 : 0.8);
        if (dist < 8) move.addScaledVector(flat, -0.7);
        if (dist > 26) move.addScaledVector(flat, 0.8);
      }
      // walk / run cycle matched to the ground speed, so the legs stop gliding
      const spd = b.speed * (b.crouch ? 0.45 : 1);
      const moving = move.lengthSq() > 0.01;
      const shooting = b.fireT < 0.30;
      let anim = 'idle';
      if (moving) anim = (b.acts.runShoot && spd > 2.2) ? 'runShoot' : (spd > 2.2 ? 'run' : 'walk');
      if (b.crouch && moving) anim = 'walk';
      this.play(b, anim);
      const act = b.acts[anim];
      if (act && (anim === 'run' || anim === 'walk' || anim === 'runShoot')) {
        act.timeScale = clamp((spd * Math.min(1, move.length())) / (anim === 'walk' ? 2.0 : 4.2), 0.55, 1.9);
      }
      const next = b.pos.clone().addScaledVector(move, spd * dt);
      this.rayc.set(b.pos.clone().setY(1.0), move.clone().normalize());
      this.rayc.far = spd * dt + 0.45;
      if (!this.rayc.intersectObjects(this.colliders, false).length) b.pos.copy(next);
      b.pos.x = Math.max(-30, Math.min(30, b.pos.x));
      b.pos.z = Math.max(-30, Math.min(30, b.pos.z));
      b.mesh.position.copy(b.pos);
      b.mesh.position.y -= (b.crouchDrop || 0);

      // shooting
      if (los && dist < 46) {
        b.fireT -= dt;
        if (b.fireT <= 0) {
          b.fireT = 0.85 + Math.random() * 0.9;
          if (b.acts.shoot) {
            const a = b.acts.shoot;
            a.reset(); a.setLoop(THREE.LoopOnce); a.play();
          }
          this.hooks.sfx && this.hooks.sfx.play('shot2', { gain: Math.max(0.12, 0.5 - dist / 90), rate: 0.9 });
          const acc = Math.max(0.16, 0.62 - dist / 90);
          if (Math.random() < acc) this.hooks.onPlayerHit && this.hooks.onPlayerHit(7 + Math.random() * 6);
        }
      }
    }
  }
}
