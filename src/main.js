// TrimCrop - Electron main process: window, file dialogs, and the bridge to the ffmpeg engine.
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const engine = require('./engine');

const VIDEO = /\.(mp4|m4v|mov|avi)$/i;
let win = null, exporting = null, proxyAbort = null, info = null;
const tmpRoot = path.join(os.tmpdir(), 'TrimCrop', String(process.pid));
const fileFromArgs = argv => argv.slice(1).find(a => VIDEO.test(a) && fs.existsSync(a));
const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); };

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', (e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const f = fileFromArgs(argv);
    if (f) send('open-file', f);
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 1440, height: 900, minWidth: 980, minHeight: 640, backgroundColor: '#223240', title: 'TrimCrop',
      icon: path.join(__dirname, 'renderer', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.once('did-finish-load', () => { const f = fileFromArgs(process.argv); if (f) send('open-file', f); });
    win.on('close', e => {
      if (!exporting) return;
      const r = dialog.showMessageBoxSync(win, { type: 'question', title: 'TrimCrop', buttons: ['Keep exporting', 'Stop and close'], defaultId: 0, cancelId: 0, message: 'An export is still running.' });
      if (r === 0) e.preventDefault(); else exporting.abort();
    });
  });
}
app.on('window-all-closed', () => { if (proxyAbort) proxyAbort.abort(); try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {} app.quit(); });

// ---------- remembered regions, per video ----------
const sessFile = () => path.join(app.getPath('userData'), 'sessions.json');
const readSess = () => { try { return JSON.parse(fs.readFileSync(sessFile(), 'utf8')); } catch (_) { return {}; } };
const sessKey = i => `${i.name}|${i.bytes}`;
ipcMain.handle('session:save', (e, state) => {
  if (!info) return;
  const s = readSess();
  delete s[sessKey(info)];
  if (state) s[sessKey(info)] = state;
  const keys = Object.keys(s);
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete s[k];
  const tmp = sessFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s)); fs.renameSync(tmp, sessFile());
});

// ---------- opening ----------
ipcMain.handle('open:dialog', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4', 'm4v', 'mov', 'avi'] }, { name: 'All files', extensions: ['*'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('open:file', async (e, file) => {
  if (proxyAbort) { proxyAbort.abort(); proxyAbort = null; }
  const next = await engine.probe(file);
  engine.closeFrames(info);
  info = next;
  win.setTitle(`${info.name} - TrimCrop`);
  return { info, url: pathToFileURL(file).href, session: readSess()[sessKey(info)] || null };
});
ipcMain.handle('open:proxy', async () => {
  const ac = proxyAbort = new AbortController();
  fs.mkdirSync(tmpRoot, { recursive: true });
  const out = path.join(tmpRoot, `play-${Date.now()}.mp4`);
  await engine.makeProxy(info, out, { signal: ac.signal, onProgress: p => send('proxy-progress', p) });
  return pathToFileURL(out).href;
});
// Motion JPEG files: pictures come one by one from the original, sound as a small separate file.
ipcMain.handle('frame', (e, file, i) => info && info.packets && info.file === file ? engine.jpegFrame(info, i).catch(() => null) : null);
ipcMain.handle('open:sound', async () => {
  const ac = proxyAbort = new AbortController();
  fs.mkdirSync(tmpRoot, { recursive: true });
  return pathToFileURL(await engine.sound(info, path.join(tmpRoot, `sound-${Date.now()}.wav`), ac.signal)).href;
});
ipcMain.handle('thumb', (e, t, h) => info ? engine.thumb(info, t, h).catch(() => null) : null);

// ---------- saving ----------
let lastDir = null, lastDirFor = null;
const startDir = () => (lastDirFor === info.file && lastDir) || path.dirname(info.file);
const remember = d => { lastDir = d; lastDirFor = info.file; };
const clean = n => {
  n = n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 150) || 'Clip';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n) ? n + '_' : n;
};
const free = (dir, name, ext, taken) => {
  for (let i = 1; ; i++) {
    const f = path.join(dir, `${name}${i > 1 ? ` (${i})` : ''}.${ext}`);
    const alt = f.replace(/\.mp4$/, '.mov');
    if (!taken.has(f.toLowerCase()) && !fs.existsSync(f) && !fs.existsSync(alt)) { taken.add(f.toLowerCase()); return f; }
  }
};

ipcMain.handle('export:choose', async (e, clips, ext) => { // ext: 'mp4', or 'avi' for lossless clips from an AVI
  if (clips.length === 1) {
    const r = await dialog.showSaveDialog(win, { title: 'Save clip as', defaultPath: path.join(startDir(), `${clean(clips[0].file)}.${ext}`), filters: [{ name: `${ext.toUpperCase()} video`, extensions: [ext] }] });
    if (r.canceled) return null;
    let f = r.filePath;
    if (!(ext === 'avi' ? /\.avi$/i : /\.(mp4|mov)$/i).test(f)) f = free(path.dirname(f), path.basename(f).replace(/\.(mp4|mov|avi)$/i, ''), ext, new Set());
    if (path.resolve(f).toLowerCase() === path.resolve(info.file).toLowerCase()) {
      dialog.showErrorBox('TrimCrop', "That's your original video, and TrimCrop never overwrites it. Please pick another name.");
      return null;
    }
    remember(path.dirname(f));
    return [f];
  }
  const r = await dialog.showOpenDialog(win, { title: `Choose a folder for the ${clips.length} clips`, buttonLabel: 'Save clips here', defaultPath: startDir(), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled) return null;
  remember(r.filePaths[0]);
  const taken = new Set();
  return clips.map(c => free(r.filePaths[0], clean(c.file), ext, taken));
});

ipcMain.handle('export:run', async (e, clips, opts) => {
  if (exporting) throw new Error('An export is already running.');
  const ac = exporting = new AbortController(), src = info, done = [];
  try {
    for (let i = 0; i < clips.length; i++) {
      send('export-progress', { i, p: 0 });
      const r = await engine.exportClip({ info: src, ...clips[i], ...opts }, { signal: ac.signal, onProgress: p => { send('export-progress', { i, p }); } });
      done.push(r.out);
      send('export-progress', { i, p: 1, file: path.basename(r.out) });
    }
    return { done };
  } catch (err) {
    return { done, error: err.message };
  } finally { exporting = null; }
});
ipcMain.handle('export:cancel', () => { if (exporting) exporting.abort(); });
ipcMain.handle('show', (e, f) => shell.showItemInFolder(f));

ipcMain.handle('snapshot', async (e, t, name, opts) => {
  const r = await dialog.showSaveDialog(win, { title: 'Save this frame as', defaultPath: path.join(startDir(), clean(name) + '.png'), filters: [{ name: 'PNG picture', extensions: ['png'] }] });
  if (r.canceled) return null;
  await engine.snapshot({ info, t, out: r.filePath, ...opts });
  return r.filePath;
});
ipcMain.handle('version', () => app.getVersion());
