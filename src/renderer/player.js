'use strict';
// One player for the whole app. It acts like a <video> element, whichever way the picture is shown:
//  - normal files play in the real <video>
//  - Motion JPEG files (hunting cams, older cameras) are drawn frame by frame straight from the original
class Player extends EventTarget {
  constructor(video, canvas) {
    super();
    this.video = video; this.canvas = canvas; this.jpeg = null; this._vol = 1; this._muted = false; this._rate = 1;
    for (const t of ['seeked', 'ended', 'play', 'pause']) video.addEventListener(t, () => { if (!this.jpeg) this.dispatchEvent(new Event(t)); });
  }
  _use(jpeg) {
    if (this.jpeg) this.jpeg.close();
    this.video.pause(); this.jpeg = jpeg; this.video.hidden = !!jpeg; this.canvas.hidden = !jpeg;
  }
  openVideo(url) {
    this._use(null);
    const v = this.video;
    return new Promise(res => {
      const end = ok => { v.onloadeddata = v.onerror = null; res(ok); };
      v.onloadeddata = () => end(v.videoWidth > 0); v.onerror = () => end(false); v.src = url;
    });
  }
  async openJpeg(info, getFrame) {
    const j = new JpegPlayer(info, getFrame, this.canvas, t => { if (this.jpeg === j) this.dispatchEvent(new Event(t)); });
    j.rate = this._rate; j.setVolume(this._vol, this._muted);
    this._use(j); this.video.removeAttribute('src'); this.video.load();
    return j.start();
  }
  get _p() { return this.jpeg || this.video; }
  get currentTime() { return this._p.currentTime; } set currentTime(t) { this._p.currentTime = t; }
  get seeking() { return this._p.seeking; } get paused() { return this._p.paused; }
  play() { return this._p.play(); } pause() { this._p.pause(); }
  get playbackRate() { return this._rate; } set playbackRate(r) { this._rate = r; if (this.jpeg) this.jpeg.setRate(r); this.video.playbackRate = r; }
  get volume() { return this._vol; } set volume(x) { this._vol = x; this._sound(); }
  get muted() { return this._muted; } set muted(x) { this._muted = x; this._sound(); }
  _sound() { this.video.volume = this._vol; this.video.muted = this._muted; if (this.jpeg) this.jpeg.setVolume(this._vol, this._muted); }
}

class JpegPlayer {
  constructor(info, getFrame, canvas, fire) {
    Object.assign(this, { info, getFrame, canvas, fire, paused: true, seeking: false, rate: 1, t: 0, closed: false, shown: -1, audio: null, vol: 1, muted: false });
    this.cx = canvas.getContext('2d', { alpha: false });
    this.cache = new Map(); // frame number -> decoded picture, or a promise of one
    this.loop = this.loop.bind(this);
  }
  index(t) { const a = this.info.frames; let l = 0, h = a.length - 1; while (l < h) { const m = (l + h + 1) >> 1; if (a[m] <= t + 1e-4) l = m; else h = m - 1; } return l; }
  async decode(i, opt) {
    const b = await this.getFrame(i);
    return b && b.length ? createImageBitmap(new Blob([b], { type: 'image/jpeg' }), opt) : null;
  }
  want(i) {
    let e = this.cache.get(i);
    if (e) return e;
    e = { bmp: null, done: false };
    e.ready = this.decode(i).catch(() => null).then(b => { e.done = true; if (this.closed || this.cache.get(i) !== e) { if (b) b.close(); } else e.bmp = b; return e; });
    this.cache.set(i, e);
    return e;
  }
  drop(keep) { for (const [i, e] of this.cache) if (!keep(i)) { this.cache.delete(i); if (e.bmp) e.bmp.close(); } }
  paint(i, e) { if (e.bmp) this.cx.drawImage(e.bmp, 0, 0); this.shown = i; }
  async start() { // true when the first picture decodes at the right size
    const e = await this.want(0).ready;
    if (this.closed || !e.bmp || e.bmp.width !== this.info.width || e.bmp.height !== this.info.height) return false;
    this.canvas.width = this.info.width; this.canvas.height = this.info.height; this.paint(0, e);
    return true;
  }
  async thumb(i, height) {
    const b = await this.decode(i, { resizeHeight: height, resizeWidth: Math.round(height * this.info.width / this.info.height), resizeQuality: 'medium' });
    if (!b) return null;
    const c = document.createElement('canvas'); c.width = b.width; c.height = b.height; c.getContext('2d').drawImage(b, 0, 0); b.close();
    return c.toDataURL('image/jpeg', 0.8);
  }

  // The sound arrives a moment later, as a separate small file.
  setAudio(url) {
    if (this.closed) return;
    const a = this.audio = new Audio(); a.preload = 'auto'; a.src = url; this.setVolume(this.vol, this.muted); this.syncAudio();
  }
  setVolume(v, m) { this.vol = v; this.muted = m; if (this.audio) { this.audio.volume = v; this.audio.muted = m; } }
  syncAudio() {
    const a = this.audio; if (!a) return;
    a.playbackRate = this.rate;
    if (this.paused) return a.pause();
    a.currentTime = this.t; a.play().catch(() => {});
  }

  get currentTime() { return this.t; }
  set currentTime(t) {
    this.t = Math.max(0, Math.min(this.info.duration, t)); this.seeking = true;
    const token = this.token = {}, i = this.index(this.t);
    if (!this.paused) { this.last = performance.now(); this.syncAudio(); }
    const e = this.want(i);
    this.drop(k => Math.abs(k - i) <= 6);
    e.ready.then(() => {
      if (this.closed || this.token !== token) return;
      this.paint(i, e); this.seeking = false; this.fire('seeked');
    });
  }
  setRate(r) { if (r === this.rate) return; this.rate = r; if (this.audio) this.audio.playbackRate = r; }
  play() {
    if (this.paused) { this.paused = false; this.last = performance.now(); this.syncAudio(); requestAnimationFrame(this.loop); this.fire('play'); }
    return Promise.resolve();
  }
  pause() { if (this.paused) return; this.paused = true; if (this.audio) this.audio.pause(); this.fire('pause'); }
  loop(ts) {
    if (this.paused || this.closed) return;
    const n = performance.now(); let dt = (n - this.last) / 1000 * this.rate; this.last = n;
    if (!this.seeking) {
      this.t += dt;
      const a = this.audio;
      if (a && !a.paused && !a.seeking && !a.ended && a.readyState > 2) { // follow the sound, so the two never drift apart
        const off = a.currentTime - this.t;
        if (Math.abs(off) > 0.25) a.currentTime = this.t; else this.t += off * 0.08;
      }
      if (this.t >= this.info.duration) { this.t = this.info.duration; this.pause(); this.fire('ended'); return; }
      const i = this.index(this.t), step = Math.max(1, Math.round(this.rate * this.info.fps / 60)), first = i - i % step;
      for (let k = 0; k < 8; k++) { const q = first + k * step; if (q < this.info.frames.length) this.want(q); }
      // newest finished picture that is due; if the computer falls behind, it skips instead of slowing down
      let best = -1; for (const [k, e] of this.cache) if (k <= i && k > best && e.done) best = k;
      if (best >= 0 && best !== this.shown) this.paint(best, this.cache.get(best));
      this.drop(k => (k >= first && k <= first + 8 * step) || k === best || (k < first && k > best && !this.cache.get(k).done));
    }
    requestAnimationFrame(this.loop);
  }
  close() { this.closed = true; this.paused = true; this.drop(() => false); if (this.audio) { this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); this.audio = null; } }
}
