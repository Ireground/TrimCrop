// Reads an AVI's own index: exact frame times, keyframes, and where each frame sits in the file.
// Like mp4.js, it never reads the picture data, so even a huge file opens instantly.
'use strict';
const fs = require('fs');

function readIndex(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const read = (pos, n) => { const b = Buffer.alloc(Math.max(0, Math.min(n, total - pos))); let g = 0; while (g < b.length) { const r = fs.readSync(fd, b, g, b.length - g, pos + g); if (!r) break; g += r; } return b.subarray(0, g); };
    const cc = (b, p) => b.toString('latin1', p, p + 4);
    const top = read(0, 12);
    if (top.length < 12 || cc(top, 0) !== 'RIFF' || cc(top, 8) !== 'AVI ') return null;
    // top level of the first RIFF part: header list, movie data, old-style index
    let hdrl = null, movi = -1, idx1 = null;
    for (let p = 12; p + 8 <= total;) {
      const h = read(p, 12), id = cc(h, 0), size = h.readUInt32LE(4), kind = id === 'LIST' && h.length === 12 ? cc(h, 8) : '';
      if (id === 'RIFF') break;
      if (kind === 'hdrl' && size < 64e6) hdrl = read(p + 12, size - 4);
      else if (kind === 'movi') movi = p + 8;
      else if (id === 'idx1' && size < 512e6) { idx1 = read(p + 8, size); break; }
      p += 8 + size + (size & 1);
    }
    if (!hdrl || movi < 0) return null;
    // streams
    let vid = null, n = 0;
    const walk = (s, e, fn) => { for (let p = s; p + 8 <= e;) { const size = hdrl.readUInt32LE(p + 4); fn(cc(hdrl, p), p + 8, Math.min(e, p + 8 + size)); p += 8 + size + (size & 1); } };
    walk(0, hdrl.length, (id, s, e) => {
      if (id !== 'LIST' || cc(hdrl, s) !== 'strl') return;
      const st = { n: n++ };
      walk(s + 4, e, (t, a, b) => {
        if (t === 'strh') Object.assign(st, { type: cc(hdrl, a), scale: hdrl.readUInt32LE(a + 20), rate: hdrl.readUInt32LE(a + 24), start: hdrl.readUInt32LE(a + 28) });
        if (t === 'strf' && st.type === 'vids') st.tag = cc(hdrl, a + 16);
        if (t === 'indx') st.indx = hdrl.subarray(a, b);
      });
      if (st.type === 'vids' && !vid) vid = st;
    });
    if (!vid || !vid.scale || !vid.rate || vid.start) return null;
    const fps = vid.rate / vid.scale;
    if (!(fps > 0.5 && fps < 1000)) return null;

    const pos = [], len = [], key = [];
    const add = (p, l, k) => { pos.push(p); len.push(l); key.push(k && l > 0); };
    const own = id => +id.slice(0, 2) === vid.n && /^d[cb]$/i.test(id.slice(2));
    if (vid.indx && vid.indx.length >= 24 && vid.indx[3] === 0 && vid.indx.readUInt32LE(4)) {
      // new-style index (files that can pass 1-2 GB): a list of smaller indexes
      for (let i = 0, c = vid.indx.readUInt32LE(4); i < c && 24 + i * 16 + 16 <= vid.indx.length; i++) {
        const at = Number(vid.indx.readBigUInt64LE(24 + i * 16)), h = read(at, 32);
        if (h.length < 32 || h[11] !== 1 || h.readUInt16LE(8) !== 2) return null;
        const m = h.readUInt32LE(12), base = Number(h.readBigUInt64LE(20)), b = read(at + 32, m * 8);
        if (b.length < m * 8) return null;
        for (let j = 0; j < m; j++) { const z = b.readUInt32LE(j * 8 + 4); add(base + b.readUInt32LE(j * 8), z & 0x7fffffff, !(z & 0x80000000)); }
      }
    } else if (idx1) {
      let base = null;
      for (let p = 0; p + 16 <= idx1.length; p += 16) {
        const id = cc(idx1, p); if (!own(id)) continue;
        const off = idx1.readUInt32LE(p + 8);
        if (base == null) { // offsets count from the movie data in most files, from the start of the file in some
          base = [movi, 0].find(b => { const h = read(b + off, 4); return h.length === 4 && cc(h, 0) === id; });
          if (base == null) return null;
        }
        add(base + off + 8, idx1.readUInt32LE(p + 12), !!(idx1.readUInt32LE(p + 4) & 0x10));
      }
    }
    if (!pos.length || pos[pos.length - 1] + len[len.length - 1] > total) return null;
    const mjpeg = /^(mjpg|jpeg|avrn|dmb1)$/i.test(vid.tag);
    const frames = pos.map((_, i) => i / fps);
    const keys = frames.filter((_, i) => mjpeg ? len[i] > 0 : key[i]);
    return keys.length ? { fps, frames, keys, startTime: 0, mjpeg, pos, len } : null;
  } finally { fs.closeSync(fd); }
}

// Many cameras leave out the standard JPEG tables to save space. Browsers need them, so put them back.
const DHT = (() => {
  const dc = [[0, 1, 5, 1, 1, 1, 1, 1, 1], [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1]].map(c => Buffer.from([...c, ...Array(16 - c.length).fill(0), 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]));
  const lumN = '0002010303020403050504040000017d', chrN = '00020102040403040705040400010277';
  const lum = '01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa';
  const chr = '000102031104052131061241510761711322328108144291a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa';
  const hex = s => Buffer.from(s, 'hex');
  const body = Buffer.concat([Buffer.from([0x00]), dc[0], Buffer.from([0x10]), hex(lumN + lum), Buffer.from([0x01]), dc[1], Buffer.from([0x11]), hex(chrN + chr)]);
  return Buffer.concat([Buffer.from([0xff, 0xc4, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
})();
function completeJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  for (let p = 2; p + 4 <= b.length;) {
    if (b[p] !== 0xff || b[p + 1] === 0xff || b[p + 1] === 0) { p++; continue; } // stray padding some cameras leave between parts
    if (b[p + 1] === 0xc4) return b;
    if (b[p + 1] === 0xda) return Buffer.concat([b.subarray(0, p), DHT, b.subarray(p)]);
    p += 2 + b.readUInt16BE(p + 2);
  }
  return b;
}

module.exports = { readIndex, completeJpeg, DHT };
