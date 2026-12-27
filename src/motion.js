// The weapon answers the phone, not the clock.
// With the device still it is perfectly still: every offset here comes from the device's own
// orientation, damped so the gun trails the hand by a beat instead of snapping with it.
export function attachDeviceMotion() {
  const st = { live: false, b0: null, g0: null, rx: 0, rz: 0, px: 0, py: 0, tx: 0, tz: 0 };
  const MAX = 0.16;        // 9 degrees either way: a swing, not a flail
  const GAIN = 0.30;
  const POSK = 0.05;       // metres of travel at full swing
  const D2R = Math.PI / 180;

  const on = e => {
    if (e.beta == null || e.gamma == null) return;
    if (st.b0 === null) { st.b0 = e.beta; st.g0 = e.gamma; st.live = true; return; }
    let db = e.beta - st.b0;
    if (db > 180) db -= 360; else if (db < -180) db += 360;
    const dg = e.gamma - st.g0;
    st.tx = Math.max(-MAX, Math.min(MAX, db * D2R * GAIN));
    st.tz = Math.max(-MAX, Math.min(MAX, -dg * D2R * GAIN));
    st.live = true;
  };
  window.addEventListener('deviceorientation', on, true);

  // iOS hands out no readings until the user taps; Android needs no prompt. A tap on the
  // start screen is the first thing that happens, so the ask rides on it.
  const ask = () => {
    const D = window.DeviceOrientationEvent;
    if (D && typeof D.requestPermission === 'function') {
      try { const p = D.requestPermission(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* older iOS */ }
    }
    window.removeEventListener('pointerdown', ask, true);
    window.removeEventListener('touchstart', ask, true);
  };
  window.addEventListener('pointerdown', ask, true);
  window.addEventListener('touchstart', ask, true);

  return {
    get live() { return st.live; },
    // no sensors, no readings: the offsets stay at zero and the weapon stays still
    tick(dt) {
      const k = 1 - Math.exp(-6.5 * dt);          // the lag: gun trails the hand
      st.rx += (st.tx - st.rx) * k;
      st.rz += (st.tz - st.rz) * k;
      st.px += (st.tz * POSK - st.px) * k;
      st.py += (-st.tx * POSK - st.py) * k;
      return st;
    },
    state: st,
  };
}
