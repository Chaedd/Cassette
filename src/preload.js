'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cassette', {
  checkTools: () => ipcRenderer.invoke('tools:check'),
  load: (url, quality) => ipcRenderer.invoke('source:load', url, quality),
  cancel: () => ipcRenderer.invoke('job:cancel'),
  exportClip: (opts) => ipcRenderer.invoke('clip:export', opts),
  reveal: (filePath) => ipcRenderer.invoke('file:reveal', filePath),
  authState: () => ipcRenderer.invoke('auth:state'),
  login: (provider) => ipcRenderer.invoke('auth:login', provider),
  logout: () => ipcRenderer.invoke('auth:logout'),
  listHistory: () => ipcRenderer.invoke('history:list'),
  deleteHistory: (id) => ipcRenderer.invoke('history:delete', id),
  downloadHistory: (id) => ipcRenderer.invoke('history:download', id),
  historyLimits: () => ipcRenderer.invoke('history:limits'),
  onAuth: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on('auth', h);
    return () => ipcRenderer.removeListener('auth', h);
  },
  version: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on('update', h);
    return () => ipcRenderer.removeListener('update', h);
  },
  onProgress: (cb) => {
    const h = (_e, data) => cb(data);
    ipcRenderer.on('progress', h);
    return () => ipcRenderer.removeListener('progress', h);
  },
});
