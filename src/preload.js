'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const inv = ch => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('tc', {
  openDialog: inv('open:dialog'), openFile: inv('open:file'), makeProxy: inv('open:proxy'), thumb: inv('thumb'),
  frame: inv('frame'), openSound: inv('open:sound'),
  saveSession: inv('session:save'), chooseOutput: inv('export:choose'), runExport: inv('export:run'), cancelExport: inv('export:cancel'),
  show: inv('show'), snapshot: inv('snapshot'), version: inv('version'),
  pathForFile: f => webUtils.getPathForFile(f),
  on: (ch, fn) => { if (['open-file', 'proxy-progress', 'export-progress'].includes(ch)) ipcRenderer.on(ch, (e, ...a) => fn(...a)); }
});
