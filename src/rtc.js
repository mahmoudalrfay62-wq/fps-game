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
    // voice: the audio track rides the same peer connection as the game data, so there is
    // still no server anywhere. The m-line is created up front (sendrecv) and the real mic
    // track is swapped in later with replaceTrack, which needs no renegotiation.
    this.audioSender = null; this.remoteStream = null; this.onstream = null; this.micTrack = null;
  }

  _setDc(dc) { this.dc = dc; this._dcResolve(dc); }

  _peer() {
    const pc = new RTCPeerConnection(RTC_CFG);
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') this.state = 'failed'; };
    pc.ontrack = e => {
      this.remoteStream = (e.streams && e.streams[0]) || new MediaStream([e.track]);
      if (this.onstream) this.onstream(this.remoteStream);
    };
    this.pc = pc;
    return pc;
  }

  /** the audio sender on this connection, or null if the peer never offered audio */
  _audioSender() {
    if (this.audioSender) return this.audioSender;
    if (!this.pc) return null;
    const t = this.pc.getTransceivers().find(t => t.receiver && t.receiver.track && t.receiver.track.kind === 'audio');
    if (t) { try { t.direction = 'sendrecv'; } catch (e) {} this.audioSender = t.sender; }
    return this.audioSender;
  }

  /** put a microphone track on the connection (no renegotiation needed) */
  async setMic(track) {
    this.micTrack = track;
    const s = this._audioSender();
    if (!s) throw new Error('no-audio-line');
    await s.replaceTrack(track);
    if (track) track.enabled = true;
    return true;
  }

  muteMic(off) { if (this.micTrack) this.micTrack.enabled = !off; }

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
    this.audioSender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender;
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
    this._audioSender();          // the offer's audio line, ready for the guest's own mic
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

  close() {
    try { this.micTrack && this.micTrack.stop(); } catch (e) {}
    this.micTrack = null;
    try { this.dc && this.dc.close(); } catch (e) {}
    try { this.pc && this.pc.close(); } catch (e) {}
  }
}
