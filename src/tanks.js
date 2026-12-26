// tanks.js — drivable tanks for the war mode.
// Models: Quaternius "Animated Tanks" (CC0), downloaded — see SOURCES.md.
// Flags: flagcdn.com (public-domain flag artwork), downloaded — see SOURCES.md.
import * as THREE from 'three';
import { clone as skelClone } from 'three/addons/utils/SkeletonUtils.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrapPi = a => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };

export const TANK = {
  length: 6.6,          // metres, hull length after normalising the model
  maxSpeed: 9.2,        // m/s forward (a real MBT is faster; this reads heavy on a phone screen)
  reverse: 4.2,
  accel: 4.6,
  brake: 7.5,
  turnRate: 0.95,       // rad/s at full speed
  turretRate: 1.55,     // rad/s the turret swings toward the aim
  armour: 220,
  shellSpeed: 62,
  shellGravity: 8.5,
  reload: 4.2,
  shells: 24,
  splash: 7.0,
};

export class Tank {
  constructor(src, { team = 0, flagTex = null, name = '', colliders = null, size = TANK.length } = {}) {
    this.team = team;
    this.name = name;
    this.colliders = colliders;
    this.group = new THREE.Group();

    // one tank per model can use the loaded scene itself; extras get a skeleton-aware clone
    let root;
    if (!src.__used) { src.__used = true; root = src.scene; }
    else {
      // the first tank moved and scaled the loaded scene itself, so a clone has to start clean
      root = skelClone(src.scene);
      root.position.set(0, 0, 0);
      root.rotation.set(0, 0, 0);
      root.scale.set(1, 1, 1);
    }
    root.traverse(n => {
      if (n.isMesh) {
        n.castShadow = true; n.receiveShadow = true;
        n.frustumCulled = false;
        if (n.material) n.material = n.material.clone();
      }
    });
    const b0 = new THREE.Box3().setFromObject(root);
    const s0 = b0.getSize(new THREE.Vector3());
    // these models are authored with the hull length along X; the game drives along +Z
    if (s0.x > s0.z) { root.rotation.y = Math.PI / 2; root.updateMatrixWorld(true); }
    const b0b = new THREE.Box3().setFromObject(root);
    const s0b = b0b.getSize(new THREE.Vector3());
    const k = size / Math.max(s0b.x, s0b.z, 0.001);
    root.scale.setScalar(k);
    root.updateMatrixWorld(true);
    const b1 = new THREE.Box3().setFromObject(root);
    const c1 = b1.getCenter(new THREE.Vector3());
    root.position.set(-c1.x, -b1.min.y, -c1.z);
    this.group.add(root);
    this.root = root;
    const sz = b1.getSize(new THREE.Vector3());
    this.halfLen = Math.max(sz.x, sz.z) / 2;
    this.halfWid = Math.min(sz.x, sz.z) / 2;
    this.height = size * 0.40;      // the rig's own bounds are inflated; a real hull is ~2.6m on 6.6m

    this.turret = root.getObjectByName('Tank_Turret') || null;
    this.gun = root.getObjectByName('Tank_Gun') || null;
    this.turretRest = this.turret ? this.turret.rotation.y : 0;
    this.gunRest = this.gun ? this.gun.rotation.x : 0;

    // team flag on a short pole at the turret rear: the only way to tell the two sides apart at range
    if (flagTex) {
      const holder = new THREE.Group();
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.045, 0.045, 2.0, 6),
        new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.5, metalness: 0.8 }));
      pole.position.y = 1.0;
      holder.add(pole);
      const cloth = new THREE.Mesh(
        new THREE.PlaneGeometry(1.5, 0.95),
        new THREE.MeshStandardMaterial({ map: flagTex, side: THREE.DoubleSide, roughness: 0.85, metalness: 0 }));
      cloth.position.set(0.78, 1.45, 0);
      holder.add(cloth);
      holder.position.set(0, sz.y * 0.92, -this.halfLen * 0.30);
      this.group.add(holder);
      this.flag = holder;
    }

    this.mixer = new THREE.AnimationMixer(root);
    const clip = re => src.animations.find(a => re.test(a.name));
    this.act = {};
    for (const [key, re] of [['fwd', /Forward/i], ['back', /Backwards/i], ['left', /TurningLeft/i], ['right', /TurningRight/i]]) {
      const c = clip(re);
      if (c) {
        const a = this.mixer.clipAction(c);
        a.setLoop(THREE.LoopRepeat, Infinity);
        a.weight = 0;
        a.play();
        this.act[key] = a;
      }
    }

    this.pos = new THREE.Vector3();
    this.yaw = 0;
    this.speed = 0;
    this.turretYaw = 0;
    this.gunPitch = 0;
    this.armour = TANK.armour;
    this.alive = true;
    this.cool = 0;
    this.shells = TANK.shells;
    this.hitFlash = 0;
  }

  place(x, z, yaw) {
    this.pos.set(x, 0, z);
    this.yaw = yaw;
    this.speed = 0;
    this.sync();
  }

  sync() {
    this.group.position.copy(this.pos);
    this.group.rotation.y = this.yaw;
    if (this.turret) this.turret.rotation.y = this.turretRest + this.turretYaw;
    if (this.gun) this.gun.rotation.x = this.gunRest + this.gunPitch;
  }

  /** turret direction in world space */
  aimDir(out = new THREE.Vector3()) {
    const a = this.yaw + this.turretYaw;
    const p = this.gunPitch;
    return out.set(-Math.sin(a) * Math.cos(p), Math.sin(p), -Math.cos(a) * Math.cos(p)).normalize();
  }

  /** muzzle world position: ahead of the turret, at gun height */
  muzzlePos(out = new THREE.Vector3()) {
    const a = this.yaw + this.turretYaw;
    const fwd = this.halfLen * 0.85;
    return out.set(
      this.pos.x - Math.sin(a) * fwd,
      this.pos.y + this.height * 0.72,
      this.pos.z - Math.cos(a) * fwd);
  }

  /** throttle -1..1, steer -1..1 (positive = turn right) */
  drive(dt, thr, steer) {
    if (!this.alive) { this.speed *= Math.exp(-dt * 3); this.sync(); this.mixer.update(dt); return; }
    const t = clamp(thr, -1, 1);
    const target = t > 0 ? t * TANK.maxSpeed : t * TANK.reverse;
    const rate = Math.abs(target) > Math.abs(this.speed) ? TANK.accel : TANK.brake;
    this.speed += clamp(target - this.speed, -rate * dt, rate * dt);
    if (Math.abs(this.speed) < 0.06) this.speed = 0;

    const grip = 0.30 + 0.70 * Math.min(1, Math.abs(this.speed) / 4.5);
    this.yaw -= clamp(steer, -1, 1) * TANK.turnRate * dt * grip;

    // the hull does not drive through containers: probe ahead with the same BVH ray the player uses
    if (this.speed !== 0) {
      const dirX = -Math.sin(this.yaw) * Math.sign(this.speed);
      const dirZ = -Math.cos(this.yaw) * Math.sign(this.speed);
      let blocked = false;
      if (this.colliders && this.colliders.length) {
        const ray = this._ray || (this._ray = new THREE.Raycaster());
        ray.firstHitOnly = true;
        ray.set(new THREE.Vector3(this.pos.x, this.pos.y + 1.2, this.pos.z), new THREE.Vector3(dirX, 0, dirZ));
        ray.far = this.halfLen + 0.6;
        blocked = ray.intersectObjects(this.colliders, false).length > 0;
      }
      if (blocked) this.speed *= -0.22;
      else {
        this.pos.x += dirX * Math.abs(this.speed) * dt;
        this.pos.z += dirZ * Math.abs(this.speed) * dt;
      }
      const B = 78;
      this.pos.x = clamp(this.pos.x, -B, B);
      this.pos.z = clamp(this.pos.z, -B, B);
    }

    // track animation: forward/back drive, turning spins the near track faster
    const sp = Math.abs(this.speed) / TANK.maxSpeed;
    const setW = (a, w) => { if (a) a.weight += (w - a.weight) * Math.min(1, dt * 8); };
    setW(this.act.fwd, this.speed > 0.15 ? sp : 0);
    setW(this.act.back, this.speed < -0.15 ? sp : 0);
    setW(this.act.left, steer < -0.1 && Math.abs(this.speed) > 0.2 ? Math.abs(steer) : 0);
    setW(this.act.right, steer > 0.1 && Math.abs(this.speed) > 0.2 ? Math.abs(steer) : 0);
    if (this.act.fwd) this.act.fwd.timeScale = clamp(sp * 1.4, 0.25, 1.6);
    if (this.act.back) this.act.back.timeScale = clamp(sp * 1.4, 0.25, 1.6);
    this.mixer.update(dt);

    if (this.cool > 0) this.cool = Math.max(0, this.cool - dt);
    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt * 2.2);
    this.sync();
  }

  /** swing the turret toward a world direction, guns elevate toward it */
  aimAt(dir, dt, rate = TANK.turretRate) {
    const want = Math.atan2(-dir.x, -dir.z) - this.yaw;
    const d = wrapPi(want - this.turretYaw);
    const step = rate * dt;
    this.turretYaw = wrapPi(this.turretYaw + clamp(d, -step, step));
    const wantPitch = Math.asin(clamp(dir.y, -1, 1));
    this.gunPitch += clamp(wantPitch - this.gunPitch, -step, step);
    this.gunPitch = clamp(this.gunPitch, -0.16, 0.30);
  }

  hurt(dmg) {
    if (!this.alive) return false;
    this.armour -= dmg;
    this.hitFlash = 1;
    if (this.armour <= 0) {
      this.armour = 0;
      this.alive = false;
      this.root.traverse(n => {
        if (n.isMesh && n.material) {
          n.material.color && n.material.color.multiplyScalar(0.25);
          n.material.emissive && n.material.emissive.setHex(0x140a06);
        }
      });
      this.group.rotation.z = 0.06;
      return true;
    }
    return false;
  }
}

/** the war match: player tank, enemy tanks, shells, explosions */
export class War {
  constructor(root, assets, colliders, hooks = {}) {
    this.root = root;
    this.assets = assets;
    this.colliders = colliders;
    this.hooks = hooks;
    this.tanks = [];
    this.shells = [];
    this.player = null;
    this.enemies = [];
    this.allies = [];
    this.mode = 'assault';
  }

  make(team, name) {
    const src = team === 0 ? this.assets.gltf.tankA : this.assets.gltf.tankB;
    if (!src) return null;
    const flagTex = team === 0 ? this.assets.tex.flagEG : this.assets.tex.flagAR;
    const t = new Tank(src, { team, flagTex, name, colliders: this.colliders });
    this.root.add(t.group);
    this.tanks.push(t);
    return t;
  }

  setup(playerName = 'أنت', side = 0) {
    for (const t of this.tanks) { this.root.remove(t.group); }
    this.tanks.length = 0;
    this.shells.length = 0;
    this.playerSide = side;
    const enemySide = 1 - side;
    const solo = !(this.hooks.peerPresent && this.hooks.peerPresent());
    // side 0 = Egypt (south end), side 1 = Argentina (north end). The local player always
    // drives his own side and faces the other base.
    this.player = this.make(side, playerName);
    this.player.place(0, side === 0 ? 46 : -46, side === 0 ? 0 : Math.PI);
    this.player.turretYaw = 0;
    this.enemies = [];
    this.allies = [];
    const ez = enemySide === 0 ? 46 : -54;
    const ey = enemySide === 0 ? 0 : Math.PI;
    const spots = [[-14, ez, ey], [14, ez, ey], [0, ez + (enemySide === 0 ? 10 : -8), ey]];
    if (solo) spots.forEach((sp, i) => {
      const t = this.make(enemySide, (enemySide === 1 ? 'الأرجنتين ' : 'مصر ') + (i + 1));
      if (!t) return;
      t.place(sp[0], sp[1], sp[2]);
      t.ai = { fire: 1.5 + i * 0.9, hold: false };
      this.enemies.push(t);
    });
    const ally = solo ? this.make(side, 'معاك') : null;
    if (ally) {
      ally.place(side === 0 ? -11 : 11, side === 0 ? 50 : -50, side === 0 ? 0 : Math.PI);
      ally.ai = { follow: true };
      this.allies.push(ally);
    }
    this.player.sync();
    return this.player;
  }

  fire(tank, dir, spread = 0.008) {
    if (!tank || !tank.alive || tank.cool > 0 || tank.shells <= 0) return null;
    tank.cool = TANK.reload;
    tank.shells--;
    const d = dir.clone().normalize();
    d.x += (Math.random() - 0.5) * spread * 2;
    d.y += (Math.random() - 0.5) * spread * 2;
    d.z += (Math.random() - 0.5) * spread * 2;
    d.normalize();
    const p = tank.muzzlePos(new THREE.Vector3());
    const sh = {
      pos: p.clone(),
      vel: d.clone().multiplyScalar(TANK.shellSpeed),
      team: tank.team,
      owner: tank,
      life: 5,
      mesh: null,
      trail: 0,
    };
    const geo = this._shellGeo || (this._shellGeo = new THREE.SphereGeometry(0.16, 6, 5));
    const mat = new THREE.MeshBasicMaterial({ color: 0xffd08a, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
    sh.mesh = new THREE.Mesh(geo, mat);
    sh.mesh.position.copy(p);
    this.root.add(sh.mesh);
    this.shells.push(sh);
    if (this.hooks.onFire) this.hooks.onFire(tank, p, d);
    return sh;
  }

  /** a shell fired by the other player: picture only, his HIT event carries the damage */
  remoteShell(at, dir, team = 1) {
    const geo = this._shellGeo || (this._shellGeo = new THREE.SphereGeometry(0.16, 6, 5));
    const mat = new THREE.MeshBasicMaterial({ color: 0xffd08a, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false });
    const sh = { pos: at.clone(), vel: dir.clone().multiplyScalar(TANK.shellSpeed), team, owner: null, life: 5, mesh: new THREE.Mesh(geo, mat), trail: 0, visual: true };
    sh.mesh.position.copy(at);
    this.root.add(sh.mesh);
    this.shells.push(sh);
    return sh;
  }

  update(dt, playerTank) {
    if (!playerTank) return;
    const P = playerTank;
    // --- enemy AI: advance, stop at range, swing the turret, fire on a timer
    for (const e of this.enemies) {
      if (!e || !e.alive) { e && e.drive(dt, 0, 0); continue; }
      const to = new THREE.Vector3().subVectors(P.pos, e.pos);
      const dist = to.length();
      to.y = 0;
      const wantYaw = Math.atan2(-to.x, -to.z);
      const diff = wrapPi(wantYaw - e.yaw);
      const thr = dist > 40 ? 1 : (dist < 22 ? -0.5 : 0);
      const steer = clamp(diff * 1.6, -1, 1);
      e.drive(dt, thr, Math.abs(diff) > 0.5 ? steer : steer * 0.35);
      // turret leads a moving player a little, so it feels like it is tracking him
      const lead = P.pos.clone().addScaledVector(P._vel || new THREE.Vector3(), clamp(dist / TANK.shellSpeed, 0, 1.2));
      const aim = lead.sub(e.pos.clone().setY(e.pos.y + e.height * 0.7)).normalize();
      e.aimAt(aim, dt, TANK.turretRate * 0.85);
      e.ai.fire -= dt;
      const aligned = Math.abs(wrapPi(Math.atan2(-aim.x, -aim.z) - (e.yaw + e.turretYaw))) < 0.16;
      if (e.ai.fire <= 0 && dist < 70 && aligned && e.cool <= 0) {
        e.ai.fire = 4.2 + Math.random() * 2.4;
        this.fire(e, aim, 0.026);
      }
    }
    // the second Egyptian tank follows the player and shoots at whatever it sees
    for (const a of this.allies) {
      if (!a || !a.alive) { a && a.drive(dt, 0, 0); continue; }
      const tgt = this.enemies.find(x => x.alive);
      if (!tgt) { a.drive(dt, 0, 0); continue; }
      const to = new THREE.Vector3().subVectors(tgt.pos, a.pos); const dist = to.length();
      const wantYaw = Math.atan2(-to.x, -to.z);
      const diff = wrapPi(wantYaw - a.yaw);
      a.drive(dt, dist > 34 ? 0.85 : -0.3, Math.abs(diff) > 0.6 ? clamp(diff * 1.5, -1, 1) : 0);
      const aim = tgt.pos.clone().setY(tgt.pos.y + tgt.height * 0.7).sub(a.pos).normalize();
      a.aimAt(aim, dt, TANK.turretRate * 0.8);
      a.ai.fire = (a.ai.fire ?? 2) - dt;
      if (a.ai.fire <= 0 && a.cool <= 0) { a.ai.fire = 5.5 + Math.random() * 2; this.fire(a, aim, 0.03); }
    }

    // --- shells
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i];
      s.life -= dt;
      s.vel.y -= TANK.shellGravity * dt;
      s.pos.addScaledVector(s.vel, dt);
      s.mesh.position.copy(s.pos);
      s.trail -= dt;
      if (s.trail <= 0) { s.trail = 0.045; if (this.hooks.onTrail) this.hooks.onTrail(s.pos); }
      let done = false, hitTank = null, hitRemote = null;
      if (s.pos.y <= 0.25) done = true;
      if (!done && !s.visual) {
        // the friend's tank is not in this.tanks: it lives on the network, so it is offered here
        for (const rt of (this.hooks.remoteTanks ? this.hooks.remoteTanks() : [])) {
          if (!rt || !rt.pos) continue;
          // a forgiving cylinder test on the hull: the shell is fast and the peer's tank is
          // only a network position, so a sphere test misses at range
          const dx = s.pos.x - rt.pos.x, dz = s.pos.z - rt.pos.z;
          if (Math.hypot(dx, dz) < (rt.halfLen || 3.3) + 1.6 && s.pos.y < 7.5) { hitRemote = rt; done = true; break; }
        }
      }
      if (!done && !s.visual) {
        for (const t of this.tanks) {
          if (!t.alive || t.team === s.team) continue;
          const c = t.pos.clone().setY(t.pos.y + t.height * 0.55);
          if (s.pos.distanceTo(c) < t.halfLen + 1.1) { hitTank = t; done = true; break; }
        }
      }
      if (done) {
        this.root.remove(s.mesh);
        s.mesh.material.dispose();
        this.shells.splice(i, 1);
        if (this.hooks.onExplode) this.hooks.onExplode(s.pos.clone(), hitTank ? 1 : 0.7);
        if (hitTank && !s.visual) this.blast(hitTank, s.pos, s.owner);
        if (hitRemote && this.hooks.onRemoteBlast) this.hooks.onRemoteBlast(hitRemote, s.pos);
      } else if (s.life <= 0) {
        this.root.remove(s.mesh); s.mesh.material.dispose(); this.shells.splice(i, 1);
      }
    }
  }

  /** splash damage from one shell; the direct hit takes most of it */
  blast(tank, at, owner) {
    for (const t of this.tanks) {
      if (!t.alive || t.team === tank.team) continue;
      const d = t.pos.clone().setY(t.pos.y + t.height * 0.5).distanceTo(at);
      if (d > TANK.splash) continue;
      const direct = t === tank;
      const dmg = direct ? 120 : 70 * (1 - d / TANK.splash);
      const dead = t.hurt(dmg);
      if (this.hooks.onDamage) this.hooks.onDamage(t, dmg, dead, owner);
    }
  }
}
