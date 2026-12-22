// TrimCrop engine: everything that reads or writes video goes through ffmpeg here.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const mp4 = require('./mp4');
const avi = require('./avi');

function ffmpegPath() {
  if (process.env.TRIMCROP_FFMPEG) return process.env.TRIMCROP_FFMPEG;
  // Inside the installed app, ffmpeg.exe lives outside the asar archive.
  return require('ffmpeg-static').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

function run(args, { onLine, onErrLine, signal, binary } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), args, { windowsHide: true });
    let err = '', buf = '', ebuf = '';
    const chunks = [];
    proc.stdin.end();
    proc.stdout.on('data', d => {
      if (binary) return chunks.push(d);
      if (!onLine) return;
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); }
    });
    proc.stderr.on('data', d => {
      err += d; if (err.length > 200000) err = err.slice(-100000);
      if (onErrLine) { ebuf += d; let i; while ((i = ebuf.indexOf('\n')) >= 0) { onErrLine(ebuf.slice(0, i)); ebuf = ebuf.slice(i + 1); } }
    });
    const kill = () => { try { proc.kill('SIGKILL'); } catch (_) {} };
    if (signal) { if (signal.aborted) kill(); else signal.addEventListener('abort', kill, { once: true }); }
    proc.on('error', reject);
    proc.on('close', code => {
      if (signal) signal.removeEventListener('abort', kill);
      if (signal && signal.aborted) return reject(new Error('Cancelled'));
      resolve({ code, stderr: err, stdout: binary ? Buffer.concat(chunks) : null });
    });
  });
}

const T = s => Math.max(0, s).toFixed(6);

async function probe(file) {
  const { stderr } = await run(['-hide_banner', '-i', file]);
  const lines = stderr.split('\n');
  const v = lines.find(l => /Stream #.*Video:/.test(l) && !/attached pic/.test(l));
  if (!v) throw new Error('There is no video in this file.');
  const a = lines.find(l => /Stream #.*Audio:/.test(l));
  const size = /, (\d{2,5})x(\d{2,5})[ ,\[]/.exec(v);
  const fps = /, (\d+(?:\.\d+)?) fps/.exec(v) || /, (\d+(?:\.\d+)?) tbr/.exec(v);
  const dur = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const rot = /rotation of (-?\d+(?:\.\d+)?) degrees/.exec(stderr);
  let width = size ? +size[1] : 0, height = size ? +size[2] : 0;
  if (rot && Math.abs(Math.abs(+rot[1]) - 90) < 1) [width, height] = [height, width];
  const st = fs.statSync(file);
  const info = {
    file, name: path.basename(file), bytes: st.size, mtime: st.mtimeMs, width, height,
    fps: fps ? +fps[1] : 30,
    duration: dur ? +dur[1] * 3600 + +dur[2] * 60 + +dur[3] : 0,
    codec: (/Video: (\w+)/.exec(v) || [])[1] || '?',
    tenBit: /p10|10le|p12/.test(v),
    fullRange: /yuvj|\(pc/.test(v),
    audio: a ? (/Audio: (\w+)/.exec(a) || [])[1] : null,
    startTime: 0
  };
  let ix = null;
  try { ix = mp4.readIndex(file); } catch (_) {}
  if (!ix) {
    try { ix = avi.readIndex(file); } catch (_) {}
    if (ix) {
      info.fps = ix.fps;
      if (ix.mjpeg && info.codec === 'mjpeg') {
        info.mjpeg = true;
        // Stays on this side: where each frame sits in the file.
        Object.defineProperty(info, 'packets', { value: { pos: ix.pos, len: ix.len }, enumerable: false });
      }
    }
  }
  info.avi = /^Input #0, avi/m.test(stderr);
  if (ix) {
    info.frames = Array.from(ix.frames); info.keys = ix.keys; info.startTime = ix.startTime;
  } else {
    // Unusual file without a normal index: work out frame times and have ffmpeg find the keyframes.
    info.frames = []; info.keys = [];
    for (let i = 0, n = Math.round(info.duration * info.fps); i < n; i++) info.frames.push(i / info.fps);
    {
      await run(['-hide_banner', '-copyts', '-skip_frame', 'nokey', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough', '-vf', 'scale=32:-2,showinfo', '-f', 'null', '-'], {
        onErrLine: l => { const m = /pts_time:(-?[\d.]+)/.exec(l); if (m) info.keys.push(+m[1]); }
      });
    }
    if (!info.keys.length) info.keys = [0];
    info.startTime = Math.max(0, info.frames[0] || 0);
  }
  info.duration = Math.max(info.frames[info.frames.length - 1] + 1 / info.fps, 0.01);
  return info;
}

// The size that comes out: fits in the chosen box (turned upright for vertical crops), never stretched, never enlarged.
function outputSize(info, crop, box) {
  const w = crop ? crop.w : info.width, h = crop ? crop.h : info.height;
  const even = n => Math.max(2, Math.round(n / 2) * 2);
  const down = n => Math.max(2, Math.floor(n / 2) * 2);
  if (!box) return { w: down(w), h: down(h), scaled: false };
  let [bw, bh] = [box.w, box.h];
  if (h > w) [bw, bh] = [bh, bw];
  const s = Math.min(bw / w, bh / h);
  if (s >= 1) return { w: down(w), h: down(h), scaled: false };
  return { w: Math.min(bw, even(w * s)), h: Math.min(bh, even(h * s)), scaled: true };
}

function filters(info, crop, box) {
  const f = [];
  const out = outputSize(info, crop, box);
  if (crop) f.push(`crop=${out.scaled ? crop.w : out.w}:${out.scaled ? crop.h : out.h}:${crop.x}:${crop.y}`);
  if (out.scaled) f.push(`scale=${out.w}:${out.h}:flags=lanczos`, 'setsar=1');
  else if (!crop && (info.width % 2 || info.height % 2)) f.push(`crop=${out.w}:${out.h}:0:0`);
  return f;
}

function keyBefore(info, t) {
  let k = info.keys[0];
  for (const x of info.keys) { if (x > t + 0.002) break; k = x; }
  return k;
}

// One original picture of a Motion JPEG file, exactly as the camera wrote it.
async function jpegFrame(info, i) {
  const { pos, len } = info.packets;
  while (i > 0 && !len[i]) i--; // an empty frame means "same picture as before"
  const b = Buffer.alloc(len[i]);
  const fh = info.packets.fh || (info.packets.fh = fs.promises.open(info.file, 'r'));
  await (await fh).read(b, 0, b.length, pos[i]);
  return avi.completeJpeg(b);
}
function closeFrames(info) { const p = info && info.packets; if (p && p.fh) { p.fh.then(h => h.close()).catch(() => {}); p.fh = null; } }

// Just the sound, for playing next to those pictures.
async function sound(info, out, signal) {
  const r = await run(['-hide_banner', '-y', '-i', info.file, '-map', '0:a:0', '-vn', '-af', 'aresample=async=1:first_pts=0', '-c:a', 'pcm_s16le', '-f', 'wav', out], { signal });
  if (r.code !== 0) throw new Error('The sound could not be read.');
  return out;
}

/** One clip. o = {info, out, start, end (null = whole file), crop, box, mp4 (re-encode an AVI to MP4)} */
async function exportClip(o, { onProgress, signal } = {}) {
  const { info } = o;
  if (path.resolve(o.out).toLowerCase() === path.resolve(info.file).toLowerCase()) throw new Error('That is the original file. Please pick another name: TrimCrop never overwrites your original.');
  const lossless = !o.crop && !o.box && !o.mp4;
  const asAvi = lossless && info.avi; // a lossless AVI clip stays an AVI
  const whole = o.start == null;
  const half = 0.5 / info.fps;
  // A lossless clip can only begin on a keyframe, so it starts at the last one before the in point.
  const start = whole ? 0 : lossless ? keyBefore(info, o.start) : o.start, end = whole ? info.duration : o.end;
  const args = ['-hide_banner', '-nostats', '-progress', 'pipe:1', '-y'];
  // Aim a hair after the wanted frame so rounding can't land on the one before it.
  const seek = start - info.startTime;
  const atStart = seek <= 1e-4;
  const eps = Math.min(half * 0.5, 0.002);
  if (!atStart) args.push('-ss', lossless ? T(seek + eps) : T(seek - eps));
  args.push('-i', info.file);
  args.push('-map', '0:v:0', '-map', '0:a?', '-map_metadata', '0', '-dn', '-sn');
  let out = o.out;
  if (lossless) {
    args.push('-t', T(end - start - half * 0.5), '-c', 'copy', '-copypriorss:a', '0', '-avoid_negative_ts', 'make_zero');
    // AVI sound comes in big blocks. Unpacking it to plain samples (nothing is lost) lets it be cut exactly with the picture.
    if (asAvi) args.push('-c:a', /^pcm_(u8|s16le|s24le|s32le)$/.test(info.audio || '') ? info.audio : 'pcm_s16le');
    // Some cameras put a few frames before a keyframe that need the previous part of the video to decode.
    // After a cut they can only show garbage, so leave them out.
    if (!atStart && !asAvi && /^(h264|hevc)$/.test(info.codec)) args.push('-bsf:v', "noise=drop='lt(pts,startpts)'");
    if (info.codec === 'hevc' && !asAvi) args.push('-tag:v', 'hvc1');
  } else {
    args.push('-t', T(end - start - half * 0.5));
    const vf = filters(info, o.crop, o.box);
    // Motion JPEG uses still-photo colours. Convert them to normal HD video colours, or editors show them slightly off.
    const photo = info.codec === 'mjpeg';
    if (photo) vf.push('scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv', 'format=yuv420p');
    if (vf.length) args.push('-vf', vf.join(','));
    if (photo) args.push('-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv');
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', info.fullRange && !photo ? 'yuvj420p' : 'yuv420p', '-profile:v', 'high', '-bf', '2', '-g', String(Math.max(1, Math.round(info.fps))));
    args.push(...(info.audio === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '320k']));
  }
  if (asAvi) out = out.replace(/\.(mp4|mov)$/i, '.avi');
  else if (/^pcm_/.test(info.audio || '') && lossless) out = out.replace(/\.mp4$/i, '.mov'); // MP4 can't hold uncompressed sound properly
  if (!asAvi) args.push('-movflags', '+faststart');
  const tmp = out + '.part';
  args.push('-f', asAvi ? 'avi' : /\.mov$/i.test(out) ? 'mov' : 'mp4', tmp);
  const drop = () => { try { fs.unlinkSync(tmp); } catch (_) {} };
  let r;
  try {
    r = await run(args, {
      signal, onLine: l => { const m = /^out_time_(?:us|ms)=(\d+)/.exec(l); if (m && onProgress) onProgress(Math.min(1, m[1] / 1e6 / (end - start))); }
    });
  } catch (e) { drop(); throw e; }
  if (r.code !== 0) {
    drop();
    const why = r.stderr.trim().split('\n').slice(-3).join('\n');
    throw new Error(/No space left/i.test(r.stderr) ? 'The disk is full.' : 'ffmpeg could not write this clip:\n' + why);
  }
  fs.renameSync(tmp, out);
  return { out, bytes: fs.statSync(out).size };
}

async function thumb(info, t, height, signal) {
  const s = t - info.startTime;
  const r = await run(['-hide_banner', '-loglevel', 'error', '-ss', T(s + 0.001), '-skip_frame', 'nokey', '-noaccurate_seek', '-i', info.file,
    '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=-2:${height}:flags=fast_bilinear`, '-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-strict', '-1', '-q:v', '4', '-f', 'image2pipe', '-'], { binary: true, signal });
  return r.stdout.length ? 'data:image/jpeg;base64,' + r.stdout.toString('base64') : null;
}

async function snapshot(o) {
  const vf = filters(o.info, o.crop, o.box);
  const s = o.t - o.info.startTime - 0.25 / o.info.fps;
  const args = ['-hide_banner', '-y'];
  if (s > 0) args.push('-ss', T(s));
  args.push('-i', o.info.file, '-map', '0:v:0', '-frames:v', '1');
  if (vf.length) args.push('-vf', vf.join(','));
  args.push('-update', '1', '-f', 'image2', '-c:v', 'png', o.out);
  const r = await run(args);
  if (r.code !== 0) throw new Error('Could not save this frame.\n' + r.stderr.trim().split('\n').slice(-2).join('\n'));
}

// A light stand-in for playback when the computer can't play the original directly (some H.265 files).
async function makeProxy(info, out, { onProgress, signal } = {}) {
  const r = await run(['-hide_banner', '-nostats', '-progress', 'pipe:1', '-y', '-copyts', '-i', info.file, '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', 'scale=-2:540:flags=bilinear', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-g', '15', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-f', 'mp4', out], {
    signal, onLine: l => { const m = /^out_time_(?:us|ms)=(\d+)/.exec(l); if (m && onProgress) onProgress(Math.min(1, m[1] / 1e6 / info.duration)); }
  });
  if (r.code !== 0) throw new Error('This video could not be decoded.');
  return out;
}

module.exports = { probe, exportClip, thumb, snapshot, makeProxy, jpegFrame, closeFrames, sound, outputSize, ffmpegPath, run };
