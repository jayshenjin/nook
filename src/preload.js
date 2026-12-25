const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nook', {
  // overlay
  select: (rect) => ipcRenderer.send('overlay:selection', rect),
  cancelOverlay: () => ipcRenderer.send('overlay:cancel'),

  // panel
  onPanelInit: (cb) => ipcRenderer.on('panel:init', (e, data) => cb(data)),
  save: (payload) => ipcRenderer.send('panel:save', payload),
  cancelPanel: () => ipcRenderer.send('panel:cancel'),
  fetchUrl: () => ipcRenderer.invoke('panel:fetch-url'),
  ocr: (dataUrl) => ipcRenderer.invoke('panel:ocr', dataUrl),
  translate: (text, target) => ipcRenderer.invoke('panel:translate', { text, target }),
  getAutoLaunch: () => ipcRenderer.invoke('app:get-autolaunch'),
  setAutoLaunch: (enabled) => ipcRenderer.invoke('app:set-autolaunch', enabled),

  // collection
  onItems: (cb) => ipcRenderer.on('collection:items', (e, items) => cb(items)),
  onMode: (cb) => ipcRenderer.on('collection:mode', (e, data) => cb(data)),
  getItems: () => ipcRenderer.invoke('collection:get-items'),
  getSettings: () => ipcRenderer.invoke('collection:get-settings'),
  toggle: () => ipcRenderer.send('collection:toggle'),
  collapse: () => ipcRenderer.send('collection:collapse'),
  expand: () => ipcRenderer.send('collection:expand'),
  newCapture: () => ipcRenderer.send('collection:new'),
  resize: (size) => ipcRenderer.send('collection:resize', size),
  deleteItem: (id) => ipcRenderer.send('collection:delete', id),
  updateItem: (payload) => ipcRenderer.send('collection:update', payload),
  setDetail: (open) => ipcRenderer.send('collection:detail', !!open),
  getItemImage: (imageFile) => ipcRenderer.invoke('item:image', imageFile),
  openUrl: (url) => ipcRenderer.send('open-url', url),
  revealImage: (imageFile) => ipcRenderer.send('reveal-image', imageFile),
  startDrag: () => ipcRenderer.send('pill:start-drag'),
  endDrag: () => ipcRenderer.send('pill:end-drag'),
  pillMenu: () => ipcRenderer.send('pill:menu'),
  quit: () => ipcRenderer.send('app:quit')
});
