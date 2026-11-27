const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('printer', {
  info: () => ipcRenderer.invoke('printer:info'),
  refresh: () => ipcRenderer.invoke('printer:refresh'),
  canSell: () => ipcRenderer.invoke('printer:canSell'),
  onUpdate: (cb) => ipcRenderer.on('printer:update', (_e, v) => cb(v)),
  onMediaOut: (cb) => ipcRenderer.on('printer:mediaOut', (_e, v) => cb(v)),
  onLowMedia: (cb) => ipcRenderer.on('printer:lowMedia', (_e, v) => cb(v)),
});
