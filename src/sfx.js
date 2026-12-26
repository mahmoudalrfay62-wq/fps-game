// sfx.js — WebAudio playback of downloaded sound files (Kenney CC0 + OpenGameArt CC-BY).
export class Sfx {
  constructor() {
    this.ctx = null;
    this.buf = {};
    this.last = 0;
    this.stepT = 0;
    this.paths = {
      shot1: './assets/audio/shot1.ogg',
      shot2: './assets/audio/shot_4.ogg',
      shot3: './assets/audio/shot_7.ogg',
      shot4: './assets/audio/shot_9.ogg',
      step1: './assets/audio/footstep_concrete_000.ogg',
      step2: './assets/audio/footstep_concrete_001.ogg',
      step3: './assets/audio/footstep_concrete_002.ogg',
      hit: './assets/audio/impactSoft_medium_000.ogg',
      kill: './assets/audio/impactBell_heavy_000.ogg',
      reload: './assets/audio/impactPlank_medium_000.ogg',
    };
  }

  resume() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
      for (const [k, p] of Object.entries(this.paths)) {
        fetch(p).then(r => r.arrayBuffer()).then(b => this.ctx.decodeAudioData(b))
          .then(d => { this.buf[k] = d; }).catch(() => {});
      }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  play(name, { gain = 1, rate = 1, pan = 0 } = {}) {
    if (!this.ctx || !this.buf[name]) return;
    const s = this.ctx.createBufferSource();
    s.buffer = this.buf[name];
    s.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    const p = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
    if (p) { p.pan.value = pan; s.connect(g); g.connect(p); p.connect(this.master); }
    else { s.connect(g); g.connect(this.master); }
    s.start(0);
  }

  shot() {
    const n = ['shot1', 'shot2', 'shot3', 'shot4'][Math.floor(Math.random() * 4)];
    this.play(n, { gain: 0.9, rate: 0.94 + Math.random() * 0.12 });
  }

  hit(killed) { this.play(killed ? 'kill' : 'hit', { gain: killed ? 0.6 : 0.35, rate: 1.05 }); }

  reload() { this.play('reload', { gain: 0.4, rate: 1.6 }); }

  footstep(dt, sprint) {
    this.stepT -= dt;
    if (this.stepT > 0) return;
    this.stepT = sprint ? 0.32 : 0.46;
    const n = ['step1', 'step2', 'step3'][Math.floor(Math.random() * 3)];
    this.play(n, { gain: 0.18, rate: 0.95 + Math.random() * 0.1 });
  }
}
