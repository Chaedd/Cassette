'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cassette', {
  checkTools: () => ipcRenderer.invoke('tools:check'),
  load: (url) => ipcRenderer.invoke('source:load', url),
  cancel: () => ipcRenderer.invoke('job:cancel'),
  exportClip: (opts) => ipcRenderer.invoke('clip:export', opts),
  reveal: (filePath) => ipcRenderer.invoke('file:reveal', filePath),
  onProgress: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on('progress', h);
    return () => ipcRenderer.removeListener('progress', h);
  },
});
