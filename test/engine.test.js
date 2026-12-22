// Makes small test videos, cuts them, and compares every decoded frame with the original.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const E = require('../src/engine');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trimcrop-test-'));
const P = n => path.join(dir, n);
const ff = async (...a) => { const r = await E.run(['-hide_banner', '-y', ...a]); if (r.code) throw new Error(r.stderr.slice(-800)); return r; };
const src = (size, rate, d) => ['-f', 'lavfi', '-i', `testsrc2=s=${size}:r=${rate}:d=${d}`, '-f', 'lavfi', '-i', `aevalsrc=0.5*sin(2*PI*(200*t+150*t*t)):s=48000:d=${d}`, '-pix_fmt', 'yuv420p'];
async function hashes(file) {
  const r = await E.run(['-loglevel', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'framemd5', '-'], { binary: true });
  return r.stdout.toString().split('\n').filter(l => l && l[0] !== '#').map(l => l.split(',').pop().trim());
}
async function lens(file) { // length and start of picture and sound
  const o = {};
  for (const t of ['v', 'a']) {
    const r = await E.run(['-loglevel', 'error', '-copyts', '-i', file, '-map', `0:${t}:0`, '-c', 'copy', '-f', 'framecrc', '-'], { binary: true });
    const tb = /#tb 0: (\d+)\/(\d+)/.exec(r.stdout.toString());
    const rows = r.stdout.toString().split('\n').filter(l => l && l[0] !== '#').map(l => l.split(',').map(s => +s));
    if (rows.length) o[t] = [Math.min(...rows.map(x => x[2])) * tb[1] / tb[2], Math.max(...rows.map(x => x[2] + x[3])) * tb[1] / tb[2]];
  }
  return o;
}

const pcm = async f => { const b = (await E.run(['-loglevel', 'error', '-copyts', '-i', f, '-map', '0:a:0', '-af', 'aresample=48000:async=1:min_hard_comp=0.01:first_pts=0', '-ac', '1', '-ar', '48000', '-f', 's16le', '-'], { binary: true })).stdout; return new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length - b.length % 2)); };
// How far the sound sits from where it should be (seconds), found by matching a piece of the cut with the original.
async function syncError(orig, origL, cut, cutL, start) {
  const A = await pcm(orig), B = await pcm(cut), at = 24000, N = 3000;
  const expect = Math.round((start + at / 48000 - cutL.v[0]) * 48000);
  let best = -Infinity, lag = 0;
  for (let d = -7200; d <= 7200; d++) { let c = 0; for (let i = 0; i < N; i += 3) c += (A[expect + d + i] || 0) * (B[at + i] || 0); if (c > best) { best = c; lag = d; } }
  return lag / 48000;
}

(async () => {
  await ff(...src('640x360', '30000/1001', 12), '-c:v', 'libx264', '-g', '60', '-bf', '3', '-c:a', 'aac', P('h264.mp4'));
  await ff(...src('640x360', '60', 8), '-c:v', 'libx264', '-g', '50', '-bf', '2', '-x264-params', 'open-gop=1', '-c:a', 'aac', P('opengop.mp4'));
  await ff(...src('640x360', '25', 8), '-c:v', 'libx264', '-g', '12', '-bf', '0', '-an', P('nobf_silent.mp4'));
  await ff(...src('640x360', '30', 8), '-c:v', 'libx264', '-g', '30', '-bf', '2', '-c:a', 'pcm_s16be', '-f', 'mov', P('pcm.mp4'));
  await ff(...src('640x360', '24', 8), '-c:v', 'libx264', '-g', '24', '-use_editlist', '0', '-c:a', 'aac', P('noedit.mp4'));
  const files = ['h264.mp4', 'opengop.mp4', 'nobf_silent.mp4', 'pcm.mp4', 'noedit.mp4'];
  try { await ff(...src('640x360', '30', 6), '-c:v', 'libx265', '-x265-params', 'keyint=40:log-level=error', '-c:a', 'aac', P('hevc.mp4')); files.push('hevc.mp4'); } catch (_) { console.log('(no H.265 encoder here, skipping that file)'); }
  await ff('-display_rotation', '90', '-i', P('h264.mp4'), '-c', 'copy', P('phone.mp4')); files.push('phone.mp4');

  let bad = 0;
  for (const f of files) {
    const info = await E.probe(P(f));
    const all = await hashes(P(f)), oL = await lens(P(f));
    if (all.length !== info.frames.length) { console.log('FAIL', f, 'frame count', all.length, info.frames.length); bad++; }
    const k = info.keys, tests = [[k[0], info.frames[40]], [k[2], info.frames[info.frames.indexOf(k[2]) + 71 < info.frames.length ? info.frames.indexOf(k[2]) + 71 : info.frames.length - 1]], [k[1], info.duration]];
    for (const [a, b] of tests) {
      const r = await E.exportClip({ info, out: P('cut_' + f), start: a, end: b });
      const got = await hashes(r.out);
      const i0 = info.frames.findIndex(x => Math.abs(x - a) < 1e-4);
      let i1 = info.frames.findIndex(x => x >= b - 1e-4); if (i1 < 0) i1 = info.frames.length;
      const want = all.slice(i0, i1);
      const firstOk = got[0] === want[0], covers = want.every((h, i) => got[i] === h);
      const L = await lens(r.out);
      const off = L.a ? L.a[0] - L.v[0] : 0;
      const sync = L.a ? await syncError(P(f), oL, r.out, L, a) : 0;
      const ok = Math.abs(sync) < 0.03 && firstOk && covers && got.length - want.length <= 4 && Math.abs(off) < 0.05;
      if (!ok) bad++;
      console.log(ok ? 'ok  ' : 'FAIL', f, `[${a.toFixed(3)} - ${b.toFixed(3)}]`, `want ${want.length} got ${got.length}`, 'first', firstOk, 'all', covers, 'sound offset', off.toFixed(3), 'sync error', sync.toFixed(3), path.extname(r.out));
    }
    // in point between keyframes: lossless starts on the keyframe before it, re-encode on the exact frame
    const j = info.frames.indexOf(k[1]) + 7, mid = info.frames[j], stop = info.frames[j + 30];
    const x1 = await hashes((await E.exportClip({ info, out: P('mid_' + f), start: mid, end: stop })).out);
    const okMid = all.slice(j - 7, j + 30).every((h, i) => x1[i] === h);
    const gray = async (file, n) => (await E.run(['-loglevel', 'error', '-i', file, '-vf', `select=eq(n\\,${n}),scale=160:90`, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { binary: true })).stdout;
    const rx = (await E.exportClip({ info, out: P('midre_' + f), start: mid, end: stop, crop: { x: 0, y: 0, w: info.width - 2, h: info.height } })).out, g = await gray(rx, 0);
    const diff = async n => { const b = await gray(P(f), n); let s = 0; for (let i = 0; i < b.length; i++) s += Math.abs(b[i] - g[i]); return s; };
    const ds = [await diff(j - 1), await diff(j), await diff(j + 1)], okRe = ds[1] < ds[0] && ds[1] < ds[2] && (await E.probe(rx)).frames.length === 30;
    if (!okMid || !okRe) bad++;
    console.log(okMid && okRe ? 'ok  ' : 'FAIL', f, 'in point between keyframes', 'lossless', okMid, 're-encode exact', okRe, ds.join('/'));
    // re-encode: crop + downscale, right number of frames
    const r = await E.exportClip({ info, out: P('re_' + f), start: k[1], end: info.frames[info.frames.findIndex(x => x >= k[1] - 1e-4) + 50], crop: { x: 10, y: 20, w: 300, h: 200 }, box: { w: 160, h: 160 } });
    const q = await E.probe(r.out), sy = info.audio ? await syncError(P(f), oL, r.out, await lens(r.out), k[1]) : 0;
    const ok = Math.abs(sy) < 0.03 && q.width === 160 && q.height === 106 && q.frames.length === 50 && Math.abs(q.fps - info.fps) < 0.02;
    if (!ok) bad++;
    console.log(ok ? 'ok  ' : 'FAIL', f, 're-encode', q.width, q.height, q.frames.length, q.fps, 'sync error', sy.toFixed(3));
  }
  // AVI: hunting-cam style Motion JPEG, old and new index, several kinds of sound
  const avi = require('../src/avi');
  for (const [f, rate, ...args] of [
    ['cam.avi', '30', '-c:v', 'mjpeg', '-q:v', '3', '-pix_fmt', 'yuvj420p', '-c:a', 'pcm_s16le'],
    ['cam_ntsc.avi', '30000/1001', '-c:v', 'mjpeg', '-q:v', '3', '-pix_fmt', 'yuvj420p', '-c:a', 'adpcm_ima_wav', '-ar', '48000'],
    ['cam_silent.avi', '25', '-c:v', 'mjpeg', '-q:v', '3', '-pix_fmt', 'yuvj420p', '-an'],
    ['xvid.avi', '25', '-c:v', 'mpeg4', '-vtag', 'XVID', '-q:v', '3', '-g', '40', '-c:a', 'pcm_s16le']]) {
    await ff(...src('640x360', rate, 8), ...args, P(f));
    const info = await E.probe(P(f)), all = await hashes(P(f)), oL = await lens(P(f)), jpg = f.startsWith('cam');
    let ok = info.avi && all.length === info.frames.length && !!info.mjpeg === jpg && (!jpg || info.keys.length === all.length);
    if (jpg) for (const i of [0, 57, all.length - 1]) { // the pictures shown in the app are the real ones
      fs.writeFileSync(P('one.jpg'), await E.jpegFrame(info, i));
      if ((await hashes(P('one.jpg')))[0] !== all[i]) { ok = false; console.log('wrong picture', i); }
    }
    E.closeFrames(info);
    // the old-style index has to give the same answer as the new one
    const raw = fs.readFileSync(P(f)); for (let p; (p = raw.indexOf('indx')) >= 0;) raw.write('JUNK', p, 'latin1');
    fs.writeFileSync(P('old.avi'), raw);
    const A = avi.readIndex(P(f)), B = avi.readIndex(P('old.avi'));
    if (!B || JSON.stringify([A.pos, A.len, A.keys]) !== JSON.stringify([B.pos, B.len, B.keys])) { ok = false; console.log('old index differs'); }
    if (!ok) bad++;
    console.log(ok ? 'ok  ' : 'FAIL', f, 'opening', info.frames.length, 'frames', info.keys.length, 'keyframes');
    const k = jpg ? 77 : info.frames.indexOf(info.keys[2]), a = info.frames[k], b = info.frames[k + 60];
    const r = await E.exportClip({ info, out: P('cut.mp4'), start: a, end: b }), got = await hashes(r.out);
    const same = got.length >= 60 && got.length <= 62 && all.slice(k, k + 60).every((h, i) => got[i] === h);
    const sy = info.audio ? await syncError(P(f), oL, r.out, await lens(r.out), a) : 0;
    const m = await E.exportClip({ info, out: P('conv.mp4'), start: a, end: b, mp4: true }), q = await E.probe(m.out);
    const sm = info.audio ? await syncError(P(f), oL, m.out, await lens(m.out), a) : 0;
    const good = same && /\.avi$/.test(r.out) && Math.abs(sy) < 0.03 && q.codec === 'h264' && q.frames.length === 60 && Math.abs(sm) < 0.03 && !!q.audio === !!info.audio;
    if (!good) bad++;
    console.log(good ? 'ok  ' : 'FAIL', f, 'lossless', same, got.length, 'sync', sy.toFixed(4), '| MP4', q.codec, q.frames.length, 'sync', sm.toFixed(4));
  }
  const o = (w, h, c, b) => { const x = E.outputSize({ width: w, height: h }, c, b); return `${x.w}x${x.h}`; };
  assert.equal(o(3840, 2160, null, { w: 1920, h: 1080 }), '1920x1080');
  assert.equal(o(3840, 2160, { w: 1215, h: 2160 }, { w: 1920, h: 1080 }), '1080x1920');
  assert.equal(o(1280, 720, null, { w: 1920, h: 1080 }), '1280x720');
  await assert.rejects(E.exportClip({ info: await E.probe(P('h264.mp4')), out: P('h264.mp4'), start: 0, end: 1 }), /original/);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(bad ? `${bad} problem(s)` : 'All good');
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
