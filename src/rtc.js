// rtc.js — LAN play with no server and no internet.
// Two phones on the same hotspot connect straight to each other over WebRTC; the only
// thing that has to travel between them is two short codes the players paste across
// (any app will do: Telegram, WhatsApp, the clipboard). No STUN, no TURN, no worker:
// both ends are on the same subnet, so the browser's own host candidates are enough.
const RTC_CFG = { iceServers: [], iceCandidatePoolSize: 0 };

const enc = sdp => btoa(unescape(encodeURIComponent(sdp)));
const dec = code => decodeURIComponent(escape(atob(code.replace(/\s+/g, ''))));

export class Lan {
  constructor() {
    this.pc = null; this.dc = null; this.role = null; this.state = 'idle';
    this._dcp = new Promise(res => { this._dcResolve = res; });
  }

  _setDc(dc) { this.dc = dc; this._dcResolve(dc); }

  _peer() {
    const pc = new RTCPeerConnection(RTC_CFG);
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') this.state = 'failed'; };
    this.pc = pc;
    return pc;
  }

  /** wait until the offer/answer carries every candidate it is going to get */
  _gathered(pc) {
    return new Promise(res => {
      if (pc.iceGatheringState === 'complete') return res();
      let done = false;
      const fin = () => { if (!done) { done = true; res(); } };
      pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') fin(); });
      pc.addEventListener('icecandidate', e => { if (!e.candidate) fin(); });
      setTimeout(fin, 4000);          // some browsers never fire the empty candidate
    });
  }

  async offer() {
    this.role = 'host';
    const pc = this._peer();
    this._setDc(pc.createDataChannel('fps', { ordered: true }));
    await pc.setLocalDescription(await pc.createOffer());
    await this._gathered(pc);
    this.state = 'offered';
    return enc(pc.localDescription.sdp);
  }

  async answer(code) {
    this.role = 'guest';
    const pc = this._peer();
    pc.addEventListener('datachannel', e => this._setDc(e.channel));
    await pc.setRemoteDescription({ type: 'offer', sdp: dec(code) });
    await pc.setLocalDescription(await pc.createAnswer());
    await this._gathered(pc);
    this.state = 'answered';
    return enc(pc.localDescription.sdp);
  }

  async accept(code) {
    await this.pc.setRemoteDescription({ type: 'answer', sdp: dec(code) });
    this.state = 'accepted';
  }

  /** resolves when the data channel is actually open (or rejects on timeout) */
  open(ms = 20000) {
    return new Promise(async (res, rej) => {
      const guard = setTimeout(() => rej(new Error('no channel')), ms);
      const dc = this.dc || await this._dcp;
      clearTimeout(guard);
      if (!dc) return rej(new Error('no channel'));
      if (dc.readyState === 'open') return res(dc);
      const t = setTimeout(() => rej(new Error('timeout')), ms);
      dc.addEventListener('open', () => { clearTimeout(t); this.state = 'open'; res(dc); });
    });
  }

  close() { try { this.dc && this.dc.close(); } catch (e) {} try { this.pc && this.pc.close(); } catch (e) {} }
}
