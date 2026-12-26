// net.js — open room list + relay, on the user's existing Cloudflare room worker
// (dum-rooms). No codes to type: rooms are listed, one tap joins.
const API = 'https://dum-rooms.mahmoudalrfay62.workers.dev';
const WS = 'wss://dum-rooms.mahmoudalrfay62.workers.dev';

export class Net {
  constructor() {
    this.ws = null;
    this.code = null;
    this.me = null;          // {id, name, host}
    this.players = new Map(); // id -> {id,name,x,y,z,ry}
    this.handlers = {};
    this.beat = null;
    this.lastPos = 0;
    this.name = 'لاعب';
  }

  on(k, fn) { this.handlers[k] = fn; }
  emit(k, ...a) { this.handlers[k] && this.handlers[k](...a); }

  async list() {
    const r = await fetch(API + '/api/rooms', { cache: 'no-store' });
    const j = await r.json();
    return (j.rooms || []).filter(x => x.players > 0 && x.players < 8);
  }

  async create(name) {
    this.name = name || this.name;
    const r = await fetch(API + '/api/newroom', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: this.name, players: 1 }),
    });
    const j = await r.json();
    if (!j.ok || !j.code) throw new Error('room create failed');
    this.code = j.code;
    await this.register(1);
    await this.connect();
    return this.code;
  }

  async register(players) {
    try {
      await fetch(API + '/api/register', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: this.code, name: this.name, players }),
      });
    } catch (e) { /* the list is best-effort */ }
  }

  async join(code, name) {
    this.code = code;
    this.name = name || this.name;
    await this.connect();
  }

  connect() {
    return new Promise((res, rej) => {
      const url = `${WS}/ws?room=${this.code}&name=${encodeURIComponent(this.name)}&role=player`;
      const ws = new WebSocket(url);
      this.ws = ws;
      let opened = false;
      ws.onopen = () => { opened = true; res(); };
      ws.onerror = () => { if (!opened) rej(new Error('ws failed')); };
      ws.onclose = () => { this.emit('closed'); clearInterval(this.beat); };
      ws.onmessage = ev => this.handle(ev.data);
    });
  }

  /** one parser for both transports: the room websocket and a LAN data channel */
  handle(data) {
        let m; try { m = JSON.parse(data); } catch { return; }
        if (m.t === 'welcome') {
          this.me = m.you;
          this.players.clear();
          for (const p of m.players || []) this.players.set(p.id, p);
          this.emit('welcome', m);
          this.beat = setInterval(() => this.register(Math.max(1, this.players.size)), 12000);
        } else if (m.t === 'players') {
          const seen = new Set();
          for (const p of m.players || []) {
            seen.add(p.id);
            const cur = this.players.get(p.id) || {};
            this.players.set(p.id, Object.assign(cur, p));
          }
          for (const id of [...this.players.keys()]) if (!seen.has(id)) this.players.delete(id);
          this.emit('players', this.players);
        } else if (m.t === 'pos' && m.id !== (this.me && this.me.id)) {
          const p = this.players.get(m.id) || { id: m.id, name: 'لاعب' };
          p.x = m.x; p.y = m.y; p.z = m.z; p.ry = m.ry;
          p.t = performance.now();
          this.players.set(m.id, p);
          this.emit('pos', p);
        } else if (m.t === 'system' && typeof m.text === 'string') {
          const i = m.text.indexOf('@fps|');
          if (i > 0) {
            const who = m.text.slice(0, i - 2).trim();
            this.emit('event', { who, payload: m.text.slice(i + 5) });
          } else {
            this.emit('chat', m.text);
          }
        } else if (m.t === 'start') {
          this.emit('start', m);
        }
  }

  sendPos(x, y, z, ry) {
    const now = performance.now();
    if (!this.ws || this.ws.readyState !== 1 || now - this.lastPos < 66) return;
    this.lastPos = now;
    this.ws.send(JSON.stringify({ t: 'pos', x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2), ry: +ry.toFixed(2) }));
  }

  sendEvent(payload) {
    if (!this.ws || this.ws.readyState !== 1) return;
    // the name rides along: a LAN room has no server to stamp the sender
    this.ws.send(JSON.stringify({ t: 'say', text: '@fps|' + payload, name: (this.me && this.me.name) || this.name }));
  }

  close() {
    clearInterval(this.beat);
    if (this.ws) { try { this.ws.close(); } catch (e) {} this.ws = null; }
  }
}
