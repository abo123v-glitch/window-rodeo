const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, payload) => fn(payload));

contextBridge.exposeInMainWorld('ws', {
  list: () => ipcRenderer.invoke('list'),
  act: (cmd, ids) => ipcRenderer.invoke('act', cmd, ids),
  arrange: (ids) => ipcRenderer.invoke('arrange', ids),
  saveGroups: (groups) => ipcRenderer.invoke('groups:save', groups),
  hide: () => ipcRenderer.invoke('hide'),
  focusMe: () => ipcRenderer.invoke('focus-me'),
  thumbs: () => ipcRenderer.invoke('thumbs'),
  place: (items) => ipcRenderer.invoke('place', items),
  x: (what, arg) => ipcRenderer.invoke('x', what, arg),
  tabsGrant: (id) => ipcRenderer.invoke('tabs:grant', id),
  onX: on('x'),
  sharp: (wid) => ipcRenderer.invoke('sharp', wid),
  grantScreen: () => ipcRenderer.invoke('screen:grant'),
  grant: () => ipcRenderer.invoke('grant'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  onMode: on('mode'),
  onLeave: on('leave'),
  onSettings: on('settings'),
  onGroups: on('groups'),
  onThumbs: on('thumbs'),
});
