// Speed-driven locomotion: one blend shared by every character on the SWAT rig.
//
// The delivered clips carry no root motion, so ground speed is not baked into them. Measured from
// the asset itself: the Walk clip's foot travels 0.876 m per step over 1.333 s, which is 2 x 0.876
// of ground per cycle, so Walk covers 1.31 m/s at its authored cadence; Run's foot travels 1.003 m
// per step over 0.792 s, so Run covers 2.53 m/s. Those two speeds are where each clip looks right
// with a timeScale of 1.
//
// Both actions therefore run the whole time and only their weights and their rates change. Each
// rate is set so the stride stays the authored stride at any speed (rate = speed / natural speed),
// which is what stops the feet sliding; the weights are what stops the pop.
import * as THREE from 'three';

export const WALK_NAT = 1.31;   // m/s covered by the Walk clip at timeScale 1
export const RUN_NAT = 2.53;    // m/s covered by the Run clip at timeScale 1
// The crossover is the geometric mean of the two natural speeds: the one speed where both clips
// are stretched away from their authored cadence by the same ratio, so neither is the odd one out.
export const CROSSOVER = Math.sqrt(WALK_NAT * RUN_NAT);   // 1.82 m/s

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function makeLocomotion(mesh, clips, opts = {}) {
  const pick = (re) => (clips || []).find(c => re.test(c.name || '')) || null;
  // the regexes take the Quaternius names (CharacterArmature|Walk) and the Mixamo ones (Walk,
  // mixamorig:Walk, Running) so the blend survives the character swap without being rewritten
  const walkClip = opts.walk || pick(/\|walk$/i) || pick(/^walk$/i) || pick(/walk/i);
  const runClip = opts.run || pick(/\|run$/i) || pick(/^run(ning)?$/i) || pick(/run(ning)?/i);
  const idleClip = opts.idle || pick(/idle_gun/i) || pick(/rifle ?idle/i) || pick(/idle/i);
  // ground speed each clip covers at timeScale 1. Defaults are measured from the Quaternius
  // clips; the Mixamo Walk is 1.653 m per 1.367 s cycle, so 1.21 m/s, passed in when that rig is
  // the one on screen.
  const walkNat = opts.walkNat || WALK_NAT;
  const runNat = opts.runNat || RUN_NAT;

  const mixer = new THREE.AnimationMixer(mesh);
  const A = {};
  if (idleClip) {
    A.idle = mixer.clipAction(idleClip);
    A.idle.setLoop(THREE.LoopRepeat, Infinity);
    A.idle.setEffectiveWeight(1).play();
  }
  if (walkClip && runClip) {
    A.walk = mixer.clipAction(walkClip);
    A.run = mixer.clipAction(runClip);
    for (const a of [A.walk, A.run]) {
      a.setLoop(THREE.LoopRepeat, Infinity);
      a.setEffectiveWeight(0);
      a.play();
    }
  }

  const loco = {
    mixer, acts: A, walkClip, runClip, idleClip,
    _idleW: 1,
    speed: 0,
    update(dt, speed) {
      const v = Math.max(0, speed || 0);
      this.speed = v;
      if (!A.walk || !A.run) return;
      const moving = v > 0.06;
      // idle hands over quickly when the character starts moving, and takes the weight back
      // slowly when it stops, so a bot that stutters on cover does not flicker
      this._idleW += ((moving ? 0 : 1) - this._idleW) * Math.min(1, dt * (moving ? 14 : 6));
      const t = clamp((v - walkNat) / (runNat - walkNat), 0, 1);
      // biased toward Run: above the walk range the run clip takes over fast, so the hand-pose
      // difference between the two clips cannot sit half-and-half on screen
      const wRun = Math.pow(t, 0.72);
      const g = 1 - this._idleW;
      A.walk.setEffectiveWeight(g * (1 - wRun));
      A.run.setEffectiveWeight(g * wRun);
      if (A.idle) A.idle.setEffectiveWeight(this._idleW);
      A.walk.timeScale = clamp(v / walkNat, 0.55, 1.9);
      A.run.timeScale = clamp(v / runNat, 0.65, 1.75);
    },
    // the numbers a verification pass needs: weights sum to 1 and the cycle length follows speed
    state() {
      const w = A.walk, r = A.run;
      return {
        speed: +this.speed.toFixed(2),
        walk: w ? +w.getEffectiveWeight().toFixed(3) : 0,
        run: r ? +r.getEffectiveWeight().toFixed(3) : 0,
        idle: A.idle ? +A.idle.getEffectiveWeight().toFixed(3) : 0,
        walkTS: w ? +w.timeScale.toFixed(3) : 0,
        runTS: r ? +r.timeScale.toFixed(3) : 0,
        walkCycle: w ? +(this.walkClip.duration / w.timeScale).toFixed(3) : 0,
        runCycle: r ? +(this.runClip.duration / r.timeScale).toFixed(3) : 0,
      };
    },
  };
  return loco;
}
