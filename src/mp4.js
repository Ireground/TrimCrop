// Reads an MP4/MOV's own index (the "moov" box): exact frame times, keyframes, size, rotation.
// Only the index is read, never the picture data, so even a huge file opens instantly.
'use strict';
const fs = require('fs');

function boxes(buf, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p), head = 8;
    const type = buf.toString('latin1', p + 4, p + 8);
    if (size === 1) { size = Number(buf.readBigUInt64BE(p + 8)); head = 16; }
    else if (size === 0) size = end - p;
    if (size < head || p + size > end) break;
    out.push({ type, s: p + head, e: p + size });
    p += size;
  }
  return out;
}
const child = (buf, b, ...path) => {
  for (const t of path) { if (!b) return null; b = boxes(buf, b.s, b.e).find(x => x.type === t); }
  return b || null;
};

function readMoov(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const h = Buffer.alloc(16);
    let p = 0;
    while (p + 8 <= total) {
      const n = fs.readSync(fd, h, 0, 16, p);
      if (n < 8) return null;
      let size = h.readUInt32BE(0), head = 8;
      const type = h.toString('latin1', 4, 8);
      if (size === 1) { size = Number(h.readBigUInt64BE(8)); head = 16; } else if (size === 0) size = total - p;
      if (size < head) return null;
      if (type === 'moov') {
        if (size > 512e6) return null;
        const buf = Buffer.alloc(size - head);
        fs.readSync(fd, buf, 0, buf.length, p + head);
        return buf;
      }
      p += size;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

// Returns null when the file isn't a plain MP4 with a full index (the engine then asks ffmpeg instead).
function readIndex(file) {
  const m = readMoov(file);
  if (!m) return null;
  const top = boxes(m, 0, m.length);
  if (top.some(b => b.type === 'mvex')) return null; // fragmented file
  const mvhd = top.find(b => b.type === 'mvhd');
  const movieScale = m[mvhd.s] === 1 ? m.readUInt32BE(mvhd.s + 20) : m.readUInt32BE(mvhd.s + 12);
  let video = null, startTime = Infinity;
  for (const trak of top.filter(b => b.type === 'trak')) {
    const hdlr = child(m, trak, 'mdia', 'hdlr');
    const kind = hdlr ? m.toString('latin1', hdlr.s + 8, hdlr.s + 12) : '';
    if (kind !== 'vide' && kind !== 'soun') continue;
    const mdhd = child(m, trak, 'mdia', 'mdhd');
    const scale = m[mdhd.s] === 1 ? m.readUInt32BE(mdhd.s + 20) : m.readUInt32BE(mdhd.s + 12);
    // edit list: where the track really starts
    let mediaTime = 0, empty = 0;
    const elst = child(m, trak, 'edts', 'elst');
    if (elst) {
      const v1 = m[elst.s] === 1, n = m.readUInt32BE(elst.s + 4), step = v1 ? 20 : 12;
      let real = 0;
      for (let i = 0; i < n; i++) {
        const q = elst.s + 8 + i * step;
        const dur = v1 ? Number(m.readBigUInt64BE(q)) : m.readUInt32BE(q);
        const mt = v1 ? Number(m.readBigInt64BE(q + 8)) : m.readInt32BE(q + 4);
        if (mt < 0) empty += dur / movieScale; else { if (!real++) mediaTime = mt; }
      }
      if (real > 1) return null; // spliced file: let ffmpeg work it out
    }
    if (kind === 'soun') { startTime = Math.min(startTime, empty); continue; }
    if (video) continue;
    const stbl = child(m, trak, 'mdia', 'minf', 'stbl');
    const get = t => child(m, stbl, t);
    const stts = get('stts'), ctts = get('ctts'), stss = get('stss'), stsd = get('stsd');
    if (!stts || !stsd) return null;
    const codecTag = m.toString('latin1', stsd.s + 12, stsd.s + 16);
    if (/^(jpeg|png |mjp)/.test(codecTag)) continue; // cover art
    const pts = [];
    let dts = 0;
    for (let i = 0, n = m.readUInt32BE(stts.s + 4); i < n; i++) {
      const c = m.readUInt32BE(stts.s + 8 + i * 8), d = m.readUInt32BE(stts.s + 12 + i * 8);
      for (let k = 0; k < c; k++) { pts.push(dts); dts += d; }
    }
    if (!pts.length) return null;
    if (ctts) {
      let j = 0;
      for (let i = 0, n = m.readUInt32BE(ctts.s + 4); i < n; i++) {
        const c = m.readUInt32BE(ctts.s + 8 + i * 8), o = m.readInt32BE(ctts.s + 12 + i * 8);
        for (let k = 0; k < c && j < pts.length; k++) pts[j++] += o;
      }
    }
    for (let i = 0; i < pts.length; i++) pts[i] = (pts[i] - mediaTime) / scale + empty;
    let keys;
    if (stss) {
      keys = [];
      for (let i = 0, n = m.readUInt32BE(stss.s + 4); i < n; i++) keys.push(pts[m.readUInt32BE(stss.s + 8 + i * 4) - 1]);
    } else keys = pts.slice(); // every frame is a keyframe (ProRes, All-Intra)
    const tkhd = child(m, trak, 'tkhd');
    const mat = tkhd.s + (m[tkhd.s] === 1 ? 52 : 40);
    const a = m.readInt32BE(mat), b = m.readInt32BE(mat + 4);
    const rotated = Math.abs(b) > Math.abs(a);
    const cw = m.readUInt16BE(stsd.s + 8 + 8 + 24), ch = m.readUInt16BE(stsd.s + 8 + 8 + 26);
    const frames = Float64Array.from(pts).sort();
    video = {
      codecTag, frames, keys: keys.filter(k => k >= frames[0] - 1e-6 && k > -1e-6).sort((x, y) => x - y),
      duration: dts / scale, width: rotated ? ch : cw, height: rotated ? cw : ch
    };
    startTime = Math.min(startTime, Math.max(0, frames[0]));
  }
  if (!video || !video.keys.length) return null;
  video.startTime = isFinite(startTime) ? startTime : 0;
  return video;
}

module.exports = { readIndex };
