// bots.js — enemy soldiers (Quaternius SWAT, CC0) with a small state machine.
import * as THREE from 'three';
import { clone as skelClone } from 'three/addons/utils/SkeletonUtils.js';
import { SPAWNS } from './world.js';

const NAMES = ['أحمد', 'كريم', 'سمير', 'طارق', 'يوسف', 'حسن', 'باسم', 'رامي'];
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
      this.scene.add(mesh);
      const mixer = new THREE.AnimationMixer(mesh);
      const acts = {};
      for (const [k, name] of Object.entries(this.A)) {
        const clip = this.clips.find(c => c.name === name);
        if (clip) { acts[k] = mixer.clipAction(clip); acts[k].setLoop(k === 'death' ? THREE.LoopOnce : THREE.LoopRepeat); }
      }
      const bot = {
        mesh, mixer, acts, name: NAMES[i % NAMES.length], hp: 100, alive: true,
        pos: new THREE.Vector3(), state: 'idle', fireT: 1 + Math.random(), respawnT: 0,
        strafe: Math.random() < 0.5 ? 1 : -1, strafeT: 0, speed: 3.1 + Math.random() * 0.9,
        cur: null, deathT: 0,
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

  play(b, key) {
    if (!b.acts[key] || b.cur === key) return;
    const prev = b.acts[b.cur];
    if (prev) prev.fadeOut(0.16);
    const a = b.acts[key];
    a.reset().fadeIn(0.16).play();
    b.cur = key;
  }

  /** ray vs every live bot: chest + head spheres */
  raycast(origin, dir, maxDist = 120) {
    let best = null;
    for (const b of this.list) {
      if (!b.alive) continue;
      const base = b.mesh.position;
      const chest = new THREE.Vector3(base.x, base.y + 1.1, base.z);
      const head = new THREE.Vector3(base.x, base.y + 1.62, base.z);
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

  damage(b, dmg, from) {
    if (!b.alive) return false;
    b.hp -= dmg;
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
      if (!b.alive) {
        b.deathT += dt;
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
          b.hp = 100; b.alive = true; b.state = 'idle'; b.deathT = 0; b.cur = null;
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
        this.play(b, 'run');
        // wall check
        this.rayc.set(b.pos.clone().setY(1.0), flat);
        this.rayc.far = 1.3;
        if (this.rayc.intersectObjects(this.colliders, false).length) {
          move.set(-flat.z, 0, flat.x).multiplyScalar(b.strafe);
        }
      } else {
        b.state = 'engage';
        this.play(b, 'idle');
        b.strafeT -= dt;
        if (b.strafeT <= 0) { b.strafeT = 1.2 + Math.random() * 1.6; b.strafe *= -1; }
        const side = new THREE.Vector3(-flat.z, 0, flat.x).multiplyScalar(b.strafe);
        move.copy(side).multiplyScalar(0.8);
        if (dist < 8) move.addScaledVector(flat, -0.7);
        if (dist > 26) move.addScaledVector(flat, 0.8);
      }
      const next = b.pos.clone().addScaledVector(move, b.speed * dt);
      this.rayc.set(b.pos.clone().setY(1.0), move.clone().normalize());
      this.rayc.far = b.speed * dt + 0.45;
      if (!this.rayc.intersectObjects(this.colliders, false).length) b.pos.copy(next);
      b.pos.x = Math.max(-30, Math.min(30, b.pos.x));
      b.pos.z = Math.max(-30, Math.min(30, b.pos.z));
      b.mesh.position.copy(b.pos);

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
