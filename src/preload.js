const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ws', {
  list: () => ipcRenderer.invoke('list'),
  act: (cmd, ids) => ipcRenderer.invoke('act', cmd, ids),
  arrange: (ids) => ipcRenderer.invoke('arrange', ids),
  saveGroups: (groups) => ipcRenderer.invoke('groups:save', groups),
  hide: () => ipcRenderer.invoke('hide'),
  thumbs: (wids) => ipcRenderer.invoke('thumbs', wids),
  grantScreen: () => ipcRenderer.invoke('screen:grant'),
  grant: () => ipcRenderer.invoke('grant'),
  onMode: (fn) => ipcRenderer.on('mode', (_e, m) => fn(m)),
});
