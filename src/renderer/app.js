'use strict';
const $ = id => document.getElementById(id);
const v = new Player($('v'), $('jv')), tl = $('tl'), cx2 = tl.getContext('2d');
const COLORS = ['#5cc4ff', '#ff8fb3', '#7be08a', '#c4a2ff', '#ffd45c', '#3df0d8', '#ff9d66', '#a9c4ff'];
const RATIOS = [['Free', 0], ['16:9', 16 / 9], ['9:16', 9 / 16], ['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4], ['4:5', 4 / 5], ['21:9', 21 / 9]];
const SIZES = [[2560, 1440], [1920, 1080], [1280, 720], [854, 480], [720, 480]];

let info = null, st = null, pending = null, sel = null, regionsOnly = false, rev = null, loadId = 0;
let view = { a: 0, b: 1 };
const fresh = () => ({ regions: [], next: 1, crop: { on: false, ratio: 0, x: 0, y: 0, w: info.width, h: info.height }, size: { on: false, w: 1920, h: 1080 }, mp4: likesMp4() });
const likesMp4 = () => { try { return localStorage.aviMp4 === '1'; } catch (_) { return false; } }; // last choice for AVI files
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tcode = (t, ms = true) => { t = Math.max(0, t) + 1e-6; const p = n => String(Math.floor(n)).padStart(2, '0'); return `${p(t / 3600)}:${p(t / 60 % 60)}:${p(t % 60)}` + (ms ? '.' + String(Math.floor(t * 1000 % 1000)).padStart(3, '0') : ''); };
const short = t => t < 60 ? t.toFixed(1) + ' s' : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// ---------- undo ----------
let hist = [], hpos = -1, saveT;
function commit() {
  const s = JSON.stringify(st);
  if (hist[hpos] === s) return refresh();
  hist = hist.slice(0, hpos + 1); hist.push(s); if (hist.length > 200) hist.shift(); hpos = hist.length - 1;
  persist(); refresh();
}
function persist() { clearTimeout(saveT); saveT = setTimeout(() => tcApi.saveSession(st), 300); }
function travel(d) {
  if (!info || hpos + d < 0 || hpos + d >= hist.length) return;
  hpos += d; st = JSON.parse(hist[hpos]);
  if (!st.regions.some(r => r.id === sel)) sel = null;
  pending = null; persist(); refresh();
}
const tcApi = window.tc;

// ---------- frames and keyframes ----------
function floorIdx(a, t) { let l = 0, h = a.length - 1; while (l < h) { const m = (l + h + 1) >> 1; if (a[m] <= t) l = m; else h = m - 1; } return l; }
const half = () => 0.5 / info.fps;
const frameAt = t => floorIdx(info.frames, t + 0.002);
const lead = r => reenc() ? 0 : Math.max(0, r.start - keyAt(r.start)); // extra a lossless clip carries before the in point
const keyAt = t => info.keys[floorIdx(info.keys, t + 0.002)];
let target = null; // where the playhead is heading while the picture catches up
const now = () => target ?? v.currentTime;
function seek(t) {
  if (!info) return;
  t = clamp(t, 0, info.duration - 0.001);
  target = t;
  if (!v.seeking) v.currentTime = t;
  draw();
}
v.addEventListener('seeked', () => { if (target != null && Math.abs(v.currentTime - target) > 1e-3) v.currentTime = target; else target = null; draw(); if (rev) stepReverse(); });
const seekFrame = i => { i = clamp(i, 0, info.frames.length - 1); seek(info.frames[i] + Math.min(0.004, half() / 2)); };
function stepKey(d) { const i = floorIdx(info.keys, now() + 0.002), t = info.keys[i]; stop(); const j = d < 0 ? (now() - t > 0.02 ? i : i - 1) : (now() < t - 0.002 ? i : i + 1); seek(info.keys[clamp(j, 0, info.keys.length - 1)] + 0.002); }

// ---------- playback ----------
function stop() { rev = null; v.pause(); v.playbackRate = 1; draw(); buttons(); }
function play(rate = 1) {
  rev = null;
  if (regionsOnly) {
    const rs = ordered();
    if (!rs.length) regionsOnly = false;
    else if (!rs.some(r => now() >= r.start - 0.002 && now() < r.end - half())) seek((rs.find(r => r.start > now()) || rs[0]).start + 0.002);
  } else if (now() >= info.duration - 2 * half() - 0.01) seek(0);
  v.playbackRate = rate; v.play().catch(() => {}); buttons();
}
const playing = () => !v.paused || !!rev;
function reverse() {
  const sp = rev ? Math.min(8, rev.sp * 2) : 1;
  v.pause(); rev = { sp, t0: performance.now(), from: now() }; stepReverse(); buttons();
}
function stepReverse() {
  if (!rev) return;
  requestAnimationFrame(() => {
    if (!rev || v.seeking) return;
    const t = rev.from - (performance.now() - rev.t0) / 1000 * rev.sp;
    if (t <= 0) { stop(); return seek(0); }
    seek(t); if (!v.seeking) stepReverse();
  });
}
const ordered = () => [...st.regions].sort((a, b) => a.start - b.start);
function tick() {
  if (info && !v.paused) {
    if (regionsOnly && !v.seeking) {
      const t = v.currentTime, rs = ordered();
      if (!rs.some(r => t >= r.start - 0.05 && t < r.end - half() * 0.5)) {
        const n = rs.find(r => r.start > t - 0.05 && r.end > t + half());
        if (n) seek(n.start + 0.002); else { stop(); if (rs.length) seekFrame(frameAt(rs[rs.length - 1].end - half())); }
      }
    }
    const t = now(), w = view.b - view.a;
    if (!dragging && (t > view.b || t < view.a) && w < info.duration) setView(t - w * 0.1, t + w * 0.9);
    draw();
  }
  requestAnimationFrame(tick);
}
v.addEventListener('ended', () => stop()); v.addEventListener('play', buttons); v.addEventListener('pause', buttons);

// ---------- regions ----------
let warnT;
function warn(t) { $('hint').className = 'warn'; $('hint').textContent = t; clearTimeout(warnT); warnT = setTimeout(hint, 3200); }
const cur = () => st && st.regions.find(r => r.id === sel);
function setIn() {
  if (!info) return;
  const k = info.frames[frameAt(now())], r = cur(); // exactly the frame you see
  if (r) { if (k >= r.end - half()) return warn('The in point has to be before the out point.'); r.start = k; r.thumb = null; commit(); }
  else { pending = k; refresh(); }
}
function setOut() {
  if (!info) return;
  const i = frameAt(now()) + 1, e = i < info.frames.length ? info.frames[i] : info.duration, r = cur(); // the frame you see is the last one kept
  if (r) { if (e <= r.start + half()) return warn('The out point has to be after the in point.'); r.end = e; return commit(); }
  if (pending == null) return warn('Press i first to start a region.');
  if (e <= pending + half()) return warn('The out point has to be after the in point.');
  const n = st.next++;
  st.regions.push({ id: n, name: `Region ${n}`, start: pending, end: e, color: COLORS[(n - 1) % COLORS.length] });
  pending = null; commit();
}
function select(id) { sel = id; if (id != null) pending = null; refresh(); }
function removeRegion(id) { st.regions = st.regions.filter(r => r.id !== id); if (sel === id) sel = null; if (!st.regions.length) st.next = 1; commit(); }

function refresh() {
  if (!info) return;
  list(); layoutCrop(); sizes(); saveAs(); exportLabel(); hint(); buttons(); draw(); wantThumbs();
}
function hint() {
  clearTimeout(warnT);
  const h = $('hint'), r = cur(); h.className = '';
  if (!info) return void (h.textContent = '');
  h.innerHTML = r ? `Editing <b style="color:${r.color}">${esc(r.name)}</b>: <b>i</b> and <b>o</b> move its edges. Press <b>Esc</b> when you're done.${lead(r) > half() ? ` Lossless: the clip will start ${lead(r).toFixed(2)} s before your in point (striped part).` : ''}`
    : pending != null ? `In point set at <b>${tcode(pending)}</b>. Now press <b>o</b> where the region ends.`
    : `<b>i</b> starts ${st.regions.length ? 'the next' : 'a'} region, <b>o</b> ends it. Click a region's bar to change it. Mouse wheel zooms, Shift + wheel scrolls.`;
}
let listSig = '';
function list() {
  const el = $('rlist'), rs = ordered();
  $('rcount').textContent = rs.length ? `${rs.length} · ${short(rs.reduce((a, r) => a + r.end - r.start, 0))} total` : '';
  const sig = JSON.stringify([rs, sel]); if (sig === listSig) return; listSig = sig;
  if (!rs.length) { el.innerHTML = `<div class="none"><kbd>i</kbd> sets the in point<br><kbd>o</kbd> sets the out point<br>Repeat for as many clips as you like.</div>`; return; }
  el.innerHTML = '';
  for (const r of rs) {
    const d = document.createElement('div'); d.className = 'reg' + (r.id === sel ? ' sel' : ''); d.style.setProperty('--c', r.color);
    d.innerHTML = `<img class="th" alt=""><div><input maxlength="120" aria-label="Region name"><small>${tcode(r.start, false)} · ${short(r.end - r.start)}</small></div><button title="Delete region" aria-label="Delete region">✕</button>`;
    const img = d.querySelector('img'), k = thumbs.get(thumbKey(r.start)); if (k) img.src = k.src; else { img.style.visibility = 'hidden'; needThumb(r.start); }
    const inp = d.querySelector('input'); inp.value = r.name;
    inp.onclick = e => e.stopPropagation(); inp.onfocus = () => inp.select();
    inp.onchange = () => { r.name = inp.value.trim() || `Region ${r.id}`; commit(); };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') inp.blur(); };
    d.querySelector('button').onclick = e => { e.stopPropagation(); removeRegion(r.id); };
    d.onclick = () => { if (sel === r.id) select(null); else { select(r.id); stop(); seek(r.start + 0.002); show(r); } };
    el.append(d);
  }
}
function show(r) { if (r.start < view.a || r.end > view.b) { const p = (r.end - r.start) * 0.5; setView(Math.min(view.a, r.start - p), Math.max(view.b, r.end + p)); } }

// ---------- thumbnails ----------
const thumbs = new Map(); let queue = [], busy = 0;
const thumbKey = t => floorIdx(info.keys, t + 0.002);
function needThumb(t) { const k = thumbKey(t); if (!thumbs.has(k) && !queue.includes(k)) { queue.push(k); pump(); } }
async function pump() {
  if (busy >= 3 || !queue.length) return;
  const k = queue.shift(), id = loadId; if (thumbs.has(k)) return pump();
  thumbs.set(k, null); busy++;
  const u = await (v.jpeg ? v.jpeg.thumb(frameAt(info.keys[k]), 108).catch(() => null) : tcApi.thumb(info.keys[k], 108)); busy--;
  if (id === loadId && u) { const im = new Image(); im.src = u; await im.decode().catch(() => {}); if (id === loadId) { thumbs.set(k, im); listSig = ''; if (!document.activeElement.closest?.('.reg')) list(); draw(); } }
  pump();
}
let wantT;
function wantThumbs() {
  clearTimeout(wantT);
  wantT = setTimeout(() => { if (!info) return; const w = tl.clientWidth, tw = 50 * info.width / info.height; queue = queue.filter(k => st.regions.some(r => thumbKey(r.start) === k)); eachTile(w, tw, (x, t) => needThumb(t)); }, 120);
}
function eachTile(w, tw, fn) { // tiles stick to the timeline, so they don't swim while scrolling
  const step = (view.b - view.a) * tw / w; for (let i = Math.floor(view.a / step); i * step < view.b; i++) fn(xOf(i * step), clamp((i + 0.5) * step, 0, info.duration), tw);
}

// ---------- timeline ----------
const RUL = 20, FILM = 50, LANE = 30; // ruler, film strip, then keyframe ticks, then region bars
const yFilm = RUL, yKeys = RUL + FILM, yLane = RUL + FILM + 16;
const xOf = t => (t - view.a) / (view.b - view.a) * tl.clientWidth;
const tOf = x => view.a + x / tl.clientWidth * (view.b - view.a);
function setView(a, b) {
  const w = clamp(b - a, Math.min(info.duration, 20 / info.fps), info.duration);
  a = clamp(a, 0, info.duration - w); view = { a, b: a + w }; draw(); wantThumbs();
}
let drawQ = false;
function draw() { if (!drawQ) { drawQ = true; requestAnimationFrame(() => { drawQ = false; paint(); }); } }
function paint() {
  const W = tl.clientWidth, H = tl.clientHeight, d = devicePixelRatio || 1, c = cx2;
  if (tl.width !== Math.round(W * d) || tl.height !== Math.round(H * d)) { tl.width = Math.round(W * d); tl.height = Math.round(H * d); }
  c.setTransform(d, 0, 0, d, 0, 0); c.clearRect(0, 0, W, H);
  $('time').textContent = tcode(info ? now() : 0);
  if (!info) return;
  c.font = '11px "Segoe UI",sans-serif'; c.textBaseline = 'middle';
  // ruler
  const span = view.b - view.a, step = [1 / info.fps, .1, .25, .5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find(s => s / span * W > 78) || 7200;
  c.fillStyle = '#b4c4d2'; c.strokeStyle = '#3f5466'; c.lineWidth = 1;
  for (let i = Math.ceil(view.a / step - 1e-6); i * step <= view.b; i++) {
    const x = Math.round(xOf(i * step)) + .5; c.beginPath(); c.moveTo(x, 12); c.lineTo(x, RUL); c.stroke();
    c.fillText(tcode(i * step, step < 1).replace(/^00:/, ''), x + 4, 9);
  }
  // film strip
  const tw = FILM * info.width / info.height, done = [...thumbs.entries()].filter(e => e[1]).sort((a, b) => a[0] - b[0]);
  c.save(); c.beginPath(); c.rect(0, yFilm, W, FILM); c.clip(); c.fillStyle = '#0f171f'; c.fillRect(0, yFilm, W, FILM);
  if (done.length) { const ks = done.map(e => e[0]); eachTile(W, tw, (x, t) => { const k = thumbKey(t), i = floorIdx(ks, k), im = thumbs.get(k) || (i + 1 < ks.length && ks[i + 1] - k < k - ks[i] ? done[i + 1] : done[i])[1]; c.drawImage(im, x, yFilm, tw + .5, FILM); }); }
  c.restore();
  // keyframe ticks (thinned out only when they'd touch)
  c.fillStyle = '#7f97ab'; let lx = -9;
  if (info.keys.length < info.frames.length) for (let i = floorIdx(info.keys, view.a); i < info.keys.length && info.keys[i] <= view.b; i++) { const x = xOf(info.keys[i]); if (x - lx >= 3) { c.fillRect(Math.round(x), yKeys + 4, 1, 9); lx = x; } }
  // regions
  const bar = (a, b, col, on, name) => {
    const x = xOf(a), w = Math.max(3, xOf(b) - x);
    c.globalAlpha = on ? .42 : .26; c.fillStyle = col; c.fillRect(x, yFilm, w, FILM + 16);
    c.globalAlpha = 1; c.fillRect(x, yFilm, 2, FILM + 16); c.fillRect(x + w - 2, yFilm, 2, FILM + 16);
    c.beginPath(); c.roundRect(x, yLane, w, LANE - 4, 5); c.fill();
    if (on) { c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke(); }
    c.save(); c.beginPath(); c.rect(x, yLane, w, LANE); c.clip(); c.fillStyle = '#16212c'; c.font = '600 13px "Segoe UI",sans-serif'; c.fillText(name, Math.max(x, 0) + (on ? 14 : 8), yLane + 13); c.restore();
    if (on) for (const q of [x, x + w]) { c.beginPath(); c.arc(q, yLane + 13, 8, 0, 7); c.fillStyle = '#fff'; c.fill(); c.strokeStyle = col; c.lineWidth = 3; c.stroke(); }
  };
  for (const r of ordered()) if (lead(r) > half()) { // striped: the bit a lossless clip includes before the in point
    const x = xOf(keyAt(r.start)), w = xOf(r.start) - x;
    c.save(); c.beginPath(); c.rect(x, yLane + 4, w, LANE - 12); c.clip(); c.strokeStyle = r.color; c.globalAlpha = .75; c.lineWidth = 2;
    c.beginPath(); for (let q = Math.floor(Math.max(x, 0) / 7) * 7 - 28; q < Math.min(x + w, W); q += 7) { c.moveTo(q, yLane + LANE); c.lineTo(q + 26, yLane); } c.stroke(); c.restore();
  }
  for (const r of ordered()) if (r.id !== sel) bar(r.start, r.end, r.color, false, r.name);
  if (cur()) bar(cur().start, cur().end, cur().color, true, cur().name);
  if (pending != null) { const x = xOf(pending), e = Math.max(xOf(now()), x + 3), col = COLORS[(st.next - 1) % COLORS.length]; c.globalAlpha = .3; c.fillStyle = col; c.fillRect(x, yFilm, e - x, FILM + 16 + LANE - 4); c.globalAlpha = 1; c.fillRect(x - 1, yFilm, 3, FILM + 16 + LANE - 4); }
  // playhead
  const px = xOf(now()); c.fillStyle = '#ffb84d'; c.fillRect(px - 1, 6, 2, H); c.beginPath(); c.arc(px, 8, 6, 0, 7); c.fill();
}
let dragging = null, moved = false;
function hit(e) {
  const b = tl.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, r = cur();
  if (y >= yLane - 3) {
    if (r) { const a = Math.abs(x - xOf(r.start)), z = Math.abs(x - xOf(r.end)); if (Math.min(a, z) < 11) return { x, k: a < z ? 'in' : 'out', r }; }
    const m = ordered().reverse().find(q => x >= xOf(q.start) - 2 && x <= Math.max(xOf(q.end), xOf(q.start) + 3) + 2);
    return m ? { x, k: 'bar', r: m } : { x, k: 'lane' };
  }
  return { x, k: 'scrub' };
}
tl.onpointerdown = e => {
  if (!info || e.button) return;
  const h = hit(e); tl.setPointerCapture(e.pointerId); moved = false; stop();
  if (document.activeElement) document.activeElement.blur();
  if (h.k === 'bar') { select(h.r.id); return; }
  if (h.k === 'lane') select(null);
  dragging = h.k === 'lane' ? { k: 'scrub' } : h;
  if (dragging.k === 'scrub') seek(tOf(h.x));
};
tl.onpointermove = e => {
  if (!info) return;
  const h = hit(e);
  if (!dragging) { tl.style.cursor = { in: 'ew-resize', out: 'ew-resize', bar: 'pointer' }[h.k] || 'default'; return; }
  const t = clamp(tOf(h.x), 0, info.duration);
  if (dragging.k === 'scrub') return seek(t);
  const r = cur(); if (!r) return; moved = true;
  if (dragging.k === 'in') { const i = frameAt(t), k = info.frames[i]; if (k < r.end - half()) { r.start = k; seekFrame(i); } }
  else { const i = frameAt(t), en = i + 1 < info.frames.length ? info.frames[i + 1] : info.duration; if (en > r.start + half()) { r.end = en; seekFrame(i); } }
  draw();
};
tl.onpointerup = tl.onpointercancel = () => { if (moved && dragging) commit(); dragging = null; };
tl.ondblclick = e => { if (!info) return; const h = hit(e); if (h.k === 'bar') { seek(h.r.start + 0.002); play(); } };
tl.addEventListener('wheel', e => {
  if (!info) return; e.preventDefault();
  const w = view.b - view.a, x = e.clientX - tl.getBoundingClientRect().left;
  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { const m = (e.deltaX || e.deltaY) / 800 * w; return setView(view.a + m, view.b + m); }
  const f = Math.exp(clamp(e.deltaY, -120, 120) * 0.0022), t = tOf(x), nw = clamp(w * f, 20 / info.fps, info.duration);
  setView(t - x / tl.clientWidth * nw, t + (1 - x / tl.clientWidth) * nw);
}, { passive: false });

// ---------- crop ----------
const even = n => Math.round(n / 2) * 2;
function fitFrame() {
  if (!info) return;
  const s = $('stage'), pad = 18, W = s.clientWidth - pad * 2, H = s.clientHeight - pad * 2, k = Math.min(W / info.width, H / info.height), f = $('frame');
  f.style.width = info.width * k + 'px'; f.style.height = info.height * k + 'px'; f.style.left = pad + (W - info.width * k) / 2 + 'px'; f.style.top = pad + (H - info.height * k) / 2 + 'px';
}
function largest(ratio) { let w = info.width, h = info.height; if (ratio) { if (w / h > ratio) w = h * ratio; else h = w / ratio; } return { w: Math.floor(w / 2) * 2, h: Math.floor(h / 2) * 2 }; }
function setRatio(r, on = true) {
  const c = st.crop, m = r ? largest(r) : { w: c.w, h: c.h }, mx = c.x + c.w / 2, my = c.y + c.h / 2;
  Object.assign(c, { on, ratio: r, ...m }); c.x = even(clamp(mx - m.w / 2, 0, info.width - m.w)); c.y = even(clamp(my - m.h / 2, 0, info.height - m.h)); commit();
}
const ratioIs = (a, b) => Math.abs(a - b) < 1e-6;
function layoutCrop() {
  const c = st.crop, b = $('cropbox'); $('cropsec').classList.toggle('on', c.on); b.hidden = !c.on;
  b.style.left = c.x / info.width * 100 + '%'; b.style.top = c.y / info.height * 100 + '%'; b.style.width = c.w / info.width * 100 + '%'; b.style.height = c.h / info.height * 100 + '%';
  $('croplabel').textContent = `${c.w} × ${c.h}`; $('cropinfo').textContent = c.on ? `${c.w} × ${c.h}` : 'Off';
  for (const k of 'xywh') { const i = $('c' + k); if (document.activeElement !== i) i.value = c[k]; }
  [...$('ratios').children].forEach((e, i) => e.classList.toggle('on', c.on && ratioIs(RATIOS[i][1], c.ratio)));
}
RATIOS.forEach(([n, r]) => { const b = document.createElement('button'); b.textContent = n; b.onclick = () => info && setRatio(r); $('ratios').append(b); });
$('cropon').onclick = () => { if (!info) return; st.crop.on = !st.crop.on; commit(); };
$('ccenter').onclick = () => { if (!info) return; const c = st.crop; c.on = true; c.x = even((info.width - c.w) / 2); c.y = even((info.height - c.h) / 2); commit(); };
$('cmax').onclick = () => { if (!info) return; const c = st.crop, m = largest(c.ratio); Object.assign(c, m, { on: true, x: even((info.width - m.w) / 2), y: even((info.height - m.h) / 2) }); commit(); };
for (const k of 'xywh') $('c' + k).onchange = e => {
  if (!info) return; const c = st.crop; let n = even(+e.target.value || 0); c.on = true;
  if (k === 'x') c.x = clamp(n, 0, info.width - c.w); else if (k === 'y') c.y = clamp(n, 0, info.height - c.h);
  else {
    let w = k === 'w' ? n : c.ratio ? n * c.ratio : c.w, h = k === 'h' ? n : c.ratio ? n / c.ratio : c.h;
    const q = Math.min(1, info.width / w, info.height / h); if (c.ratio) { w *= q; h *= q; }
    c.w = clamp(even(w), 16, Math.floor(info.width / 2) * 2); c.h = clamp(even(h), 16, Math.floor(info.height / 2) * 2); c.x = clamp(c.x, 0, info.width - c.w); c.y = clamp(c.y, 0, info.height - c.h);
  }
  e.target.blur(); commit();
};
let cd = null;
$('cropbox').onpointerdown = e => { if (e.button) return; e.preventDefault(); $('cropbox').setPointerCapture(e.pointerId); cd = { h: e.target.dataset.h || '', x: e.clientX, y: e.clientY, c: { ...st.crop }, k: info.width / $('frame').clientWidth }; };
$('cropbox').onpointermove = e => {
  if (!cd) return;
  const dx = (e.clientX - cd.x) * cd.k, dy = (e.clientY - cd.y) * cd.k, o = cd.c, c = st.crop, IW = info.width, IH = info.height, h = cd.h, r = o.ratio;
  if (!h) { c.x = even(clamp(o.x + dx, 0, IW - o.w)); c.y = even(clamp(o.y + dy, 0, IH - o.h)); return layoutCrop(); }
  const L = h.includes('w'), R = h.includes('e'), U = h.includes('n'), D = h.includes('s');
  // the opposite side (or the middle, for a ratio-locked side handle) stays put
  const ax = L ? o.x + o.w : R ? o.x : o.x + o.w / 2, ay = U ? o.y + o.h : D ? o.y : o.y + o.h / 2;
  const mw = L ? ax : R ? IW - ax : r ? 2 * Math.min(ax, IW - ax) : o.w, mh = U ? ay : D ? IH - ay : r ? 2 * Math.min(ay, IH - ay) : o.h;
  let w = L ? o.w - dx : R ? o.w + dx : o.w, hh = U ? o.h - dy : D ? o.h + dy : o.h;
  if (r) { if ((L || R) && (U || D)) w = Math.max(w, hh * r); else if (U || D) w = hh * r; w = clamp(w, 32 * Math.max(1, r), Math.min(mw, mh * r)); hh = w / r; }
  else { w = clamp(w, 32, mw); hh = clamp(hh, 32, mh); }
  c.w = Math.min(even(w), Math.floor(IW / 2) * 2); c.h = Math.min(even(hh), Math.floor(IH / 2) * 2);
  c.x = clamp(even(L ? ax - c.w : R ? ax : ax - c.w / 2), 0, IW - c.w); c.y = clamp(even(U ? ay - c.h : D ? ay : ay - c.h / 2), 0, IH - c.h);
  layoutCrop(); sizes(); saveAs(); exportLabel();
};
$('cropbox').onpointerup = $('cropbox').onpointercancel = () => { if (cd) { cd = null; commit(); } };

// ---------- downscale ----------
function outSize(box) { // mirrors engine.outputSize
  const w = st.crop.on ? st.crop.w : info.width, h = st.crop.on ? st.crop.h : info.height, dn = n => Math.max(2, Math.floor(n / 2) * 2), up = n => Math.max(2, even(n));
  if (!box) return { w: dn(w), h: dn(h), scaled: false };
  const [bw, bh] = h > w ? [box[1], box[0]] : box, s = Math.min(bw / w, bh / h);
  return s >= 1 ? { w: dn(w), h: dn(h), scaled: false } : { w: Math.min(bw, up(w * s)), h: Math.min(bh, up(h * s)), scaled: true };
}
SIZES.forEach(([w, h]) => { const b = document.createElement('button'); b.textContent = `${w} × ${h}`; b.onclick = () => { if (!info) return; Object.assign(st.size, { on: true, w, h }); commit(); }; $('sizes').append(b); });
$('sizeon').onclick = () => {
  if (!info) return; const s = st.size;
  if (!s.on && !outSize([s.w, s.h]).scaled) { const f = SIZES.find(x => outSize(x).scaled); if (!f) return warn('This picture is already smaller than every preset. TrimCrop only makes videos smaller.'); [s.w, s.h] = f; }
  s.on = !s.on; commit();
};
const boxOn = () => st.size.on && outSize([st.size.w, st.size.h]).scaled;
function sizes() {
  const s = st.size; $('sizesec').classList.toggle('on', s.on);
  [...$('sizes').children].forEach((b, i) => { const o = outSize(SIZES[i]); b.disabled = !o.scaled; b.title = o.scaled ? `Comes out at ${o.w} × ${o.h}` : 'Not smaller than the picture you have now'; b.classList.toggle('on', s.on && s.w === SIZES[i][0] && s.h === SIZES[i][1]); });
  const o = outSize([s.w, s.h]); $('sizeinfo').textContent = !s.on ? 'Off' : o.scaled ? `→ ${o.w} × ${o.h}` : 'Already smaller';
}

// ---------- export ----------
const cropOn = () => st.crop.on && (st.crop.w < Math.floor(info.width / 2) * 2 || st.crop.h < Math.floor(info.height / 2) * 2);
const mustReenc = () => cropOn() || boxOn();
const reenc = () => mustReenc() || (info.avi && !!st.mp4);
function saveAs() { // only AVI files have a choice; crop and downscale always make an MP4
  $('savesec').hidden = !info.avi; if (!info.avi) return;
  const must = mustReenc(), m = reenc();
  $('asavi').classList.toggle('on', !m); $('asmp4').classList.toggle('on', m); $('asavi').disabled = must;
  $('asavi').title = must ? 'Crop and downscale need a re-encode, and those are saved as MP4' : 'Copies the original picture untouched';
  $('asmp4').title = 'High-quality H.264 MP4: much smaller, plays everywhere';
  $('saveinfo').textContent = must ? 'MP4 (re-encode)' : m ? 'Re-encode' : 'Original quality';
}
for (const [id, on] of [['asavi', false], ['asmp4', true]]) $(id).onclick = () => { if (!info) return; st.mp4 = on; try { localStorage.aviMp4 = on ? '1' : '0'; } catch (_) {} commit(); };
function exportLabel() {
  const n = st.regions.length, b = $('export'), r = reenc(); b.disabled = !n && !r; b.classList.toggle('lossless', !r);
  b.firstChild.textContent = n > 1 ? `Export ${n} clips` : n ? 'Export 1 clip' : r ? 'Export whole video' : 'Export';
  $('exmode').textContent = r ? 'Re-encode' : 'Lossless';
  b.title = r ? 'Re-encode: high-quality H.264 MP4, same frame rate, sound kept (Ctrl+E)' : 'Copies the original picture and sound untouched (Ctrl+E)';
}
const opts = () => ({ crop: cropOn() ? { x: st.crop.x, y: st.crop.y, w: st.crop.w, h: st.crop.h } : null, box: boxOn() ? { w: st.size.w, h: st.size.h } : null, mp4: info.avi && !!st.mp4 });
const base = () => info.name.replace(/\.[^.]+$/, '');
let exp = null;
async function doExport() {
  if (!info || exp || $('export').disabled) return;
  if (pending != null) return warn('One region is still open. Press o to end it, or Esc to drop it.');
  stop();
  const o = opts(), sz = outSize(o.box && [o.box.w, o.box.h]);
  const clips = st.regions.length ? ordered().map(r => ({ start: r.start, end: r.end, title: r.name, file: /^Region \d+$/.test(r.name) ? `${base()} - ${r.name}` : r.name }))
    : [{ start: null, end: null, title: info.name, file: mustReenc() ? `${base()} - ${sz.w}x${sz.h}` : base() }];
  const outs = await tcApi.chooseOutput(clips, info.avi && !reenc() ? 'avi' : 'mp4'); if (!outs) return;
  exp = { t0: Date.now(), files: [], p: clips.map(() => 0), d: clips.map(c => c.start == null ? info.duration : c.end - c.start) };
  $('mtitle').textContent = reenc() ? `Re-encoding to ${sz.w} × ${sz.h}…` : 'Saving without re-encoding…';
  $('mlist').innerHTML = clips.map(c => `<div class="it"><span>${esc(c.title)}</span><div class="bar"><i></i></div></div>`).join('');
  $('mmsg').textContent = ''; $('mshow').hidden = true; $('mclose').textContent = 'Cancel'; $('modal').hidden = false; $('mclose').focus();
  const r = await tcApi.runExport(clips.map((c, i) => ({ start: c.start, end: c.end, out: outs[i] })), o);
  exp = null; const n = r.done.length;
  if (r.error) { const c = r.error === 'Cancelled'; $('mtitle').textContent = c ? 'Export cancelled' : 'Something went wrong'; $('mmsg').textContent = (c ? '' : r.error + '\n') + (n ? `${n} finished clip${n > 1 ? 's were' : ' was'} kept.` : ''); }
  else { $('mtitle').textContent = n > 1 ? `${n} clips saved` : 'Clip saved'; $('mmsg').textContent = r.done.some(f => /\.mov$/i.test(f)) && !outs.some(f => /\.mov$/i.test(f)) ? 'Saved as .mov, because this camera records uncompressed sound that MP4 files can\'t hold without converting it.' : ''; }
  $('mclose').textContent = 'Close'; $('mshow').hidden = !n; $('mshow').onclick = () => tcApi.show(r.done[0]);
}
tcApi.on('export-progress', ({ i, p, file }) => {
  if (!exp) return; exp.p[i] = p; const el = $('mlist').children[i]; el.querySelector('i').style.width = p * 100 + '%'; if (file) el.querySelector('span').textContent = file;
  const tot = exp.d.reduce((a, b) => a + b, 0), done = exp.p.reduce((a, q, j) => a + q * exp.d[j], 0) / tot, el2 = (Date.now() - exp.t0) / 1000;
  $('mmsg').textContent = el2 > 4 && done > .02 && done < 1 ? `About ${short(el2 / done * (1 - done))} left` : '';
});
$('mclose').onclick = () => { if (exp) tcApi.cancelExport(); else $('modal').hidden = true; };
async function snapshot() {
  if (!info) return; stop(); const t = info.frames[frameAt(now())];
  try { const f = await tcApi.snapshot(t, `${base()} - ${tcode(t).replace(/:/g, '-')}`, opts()); if (f) warn('Frame saved: ' + f.split(/[\\/]/).pop()); } catch (e) { warn(e.message.replace(/^.*?Error: /, '')); }
}

// ---------- opening ----------
async function open(file) {
  if (!file || exp) return;
  const id = ++loadId; if (info) { clearTimeout(saveT); await tcApi.saveSession(st); }
  busyMsg('Opening…', 0);
  let r; try { r = await tcApi.openFile(file); } catch (e) { busyMsg(null); return warn(e.message.replace(/^.*?Error: /, '')); }
  if (id !== loadId) return;
  stop(); info = r.info; thumbs.clear(); queue = []; sel = pending = target = null; regionsOnly = false; listSig = '';
  st = r.session ? Object.assign(fresh(), r.session) : fresh(); hist = [JSON.stringify(st)]; hpos = 0; view = { a: 0, b: info.duration };
  const codec = { h264: 'H.264', hevc: 'H.265', mjpeg: 'Motion JPEG' }[info.codec] || info.codec;
  $('fileinfo').innerHTML = `<b>${esc(info.name)}</b>${info.width} × ${info.height} · ${+info.fps.toFixed(2)} fps · ${codec} · ${short(info.duration)} · ${info.bytes > 1e9 ? (info.bytes / 1e9).toFixed(1) + ' GB' : Math.ceil(info.bytes / 1e6) + ' MB'}`;
  $('empty').hidden = true; $('frame').hidden = false; fitFrame(); refresh();
  let ok = false;
  if (info.mjpeg) { // drawn straight from the original, so there is nothing to wait for
    const file = info.file; ok = await v.openJpeg(info, i => tcApi.frame(file, i));
    if (id !== loadId) return;
    if (ok && info.audio) { const j = v.jpeg; tcApi.openSound().then(u => j.setAudio(u)).catch(() => { if (id === loadId) warn("The sound couldn't be read for playback. Exports still try to keep it."); }); }
  } else ok = await v.openVideo(r.url);
  if (!ok && id === loadId) {
    busyMsg("Your computer can't play this video directly, so I'm making a light preview copy. Exports still use the original.", 0);
    try { const u = await tcApi.makeProxy(); if (id !== loadId) return; ok = await v.openVideo(u); } catch (e) { if (id === loadId) warn(e.message.replace(/^.*?Error: /, '')); }
  }
  if (id === loadId) { busyMsg(null); if (r.session && st.regions.length) warn('Your regions from last time are back.'); draw(); }
}
function busyMsg(t, p) { $('busy').hidden = t == null; if (t != null) { $('busytext').textContent = t; $('busybar').style.width = (p || 0) * 100 + '%'; } }
tcApi.on('proxy-progress', p => { $('busybar').style.width = p * 100 + '%'; });
tcApi.on('open-file', open);
const pick = async () => open(await tcApi.openDialog());
$('open').onclick = $('open2').onclick = pick;
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drag'); const f = e.dataTransfer.files[0]; if (f) open(tcApi.pathForFile(f)); });

// ---------- buttons and keys ----------
function buttons() {
  $('play').textContent = playing() ? '❚❚' : '▶'; $('ponly').classList.toggle('on', regionsOnly);
  $('undo').disabled = hpos <= 0; $('redo').disabled = hpos >= hist.length - 1;
  for (const b of document.querySelectorAll('#transport button')) b.disabled = !info; if (info) $('ponly').disabled = !st.regions.length;
}
const act = {
  toggle: () => playing() ? stop() : play(), pfr: () => { stop(); seekFrame(frameAt(now()) - 1); }, nfr: () => { stop(); seekFrame(frameAt(now()) + 1); },
  only: () => { if (!st.regions.length) return warn('Make a region first.'); regionsOnly = !regionsOnly; if (regionsOnly) { seek(ordered()[0].start + 0.002); play(); } else stop(); }
};
$('play').onclick = act.toggle; $('pfr').onclick = act.pfr; $('nfr').onclick = act.nfr; $('pkey').onclick = () => stepKey(-1); $('nkey').onclick = () => stepKey(1);
$('bin').onclick = setIn; $('bout').onclick = setOut; $('ponly').onclick = act.only; $('snap').onclick = snapshot; $('undo').onclick = () => travel(-1); $('redo').onclick = () => travel(1); $('export').onclick = doExport;
const vol = () => { v.volume = +$('vol').value; $('mute').textContent = v.muted || !v.volume ? '🔇' : '🔊'; try { localStorage.vol = v.volume; } catch (_) {} };
try { if (localStorage.vol) $('vol').value = localStorage.vol; } catch (_) {}
$('vol').oninput = () => { v.muted = false; vol(); }; $('mute').onclick = () => { v.muted = !v.muted; vol(); };
addEventListener('click', e => { const b = e.target.closest?.('button'); if (b && !b.closest('#modal')) b.blur(); }); // so Space always means play
addEventListener('keydown', e => {
  if (!$('modal').hidden) { if (e.key === 'Escape' && !exp) $('modal').hidden = true; return; }
  if (e.target.matches('input[type=number],.reg input')) { if (e.key === 'Enter') e.target.blur(); return; }
  // Letters follow the key's position when the keyboard is switched to another alphabet.
  const k = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : /^Key[A-Z]$/.test(e.code) ? e.code[3].toLowerCase() : e.key;
  if (e.ctrlKey || e.metaKey) {
    if (k === 'o') pick(); else if (k === 'e') doExport(); else if (k === 'z') travel(e.shiftKey ? 1 : -1); else if (k === 'y') travel(1); else return;
    return e.preventDefault();
  }
  if (!info || e.altKey) return;
  const m = {
    ' ': act.toggle, k: stop, l: () => play(!v.paused ? Math.min(8, v.playbackRate * 2) : 1), j: reverse, i: setIn, o: setOut, p: act.only, s: snapshot, m: $('mute').onclick,
    ArrowLeft: () => e.shiftKey ? stepKey(-1) : act.pfr(), ArrowRight: () => e.shiftKey ? stepKey(1) : act.nfr(), Home: () => { stop(); seek(0); }, End: () => { stop(); seekFrame(info.frames.length - 1); },
    Escape: () => { pending = null; select(null); }, Delete: () => sel != null && removeRegion(sel), Backspace: () => sel != null && removeRegion(sel)
  }[k];
  if (m) { e.preventDefault(); if (e.repeat && 'ijklops m'.includes(k)) return; m(); }
});
new ResizeObserver(() => { fitFrame(); draw(); wantThumbs(); }).observe($('stage'));
new ResizeObserver(() => draw()).observe(tl);
tcApi.version().then(x => { $('ver').textContent = 'v' + x; });
vol(); buttons(); draw(); tick();
