const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  pathOf: (file) => webUtils.getPathForFile(file),
  pickFile: (options) => ipcRenderer.invoke('pick-file', options),
  pickFolder: (options) => ipcRenderer.invoke('pick-folder', options),
  write: (token, bytes, name) => ipcRenderer.invoke('write', token, bytes, name),
  openSaved: (token) => ipcRenderer.invoke('open-saved', token),
  showSaved: (token) => ipcRenderer.invoke('show-saved', token),
  version: () => ipcRenderer.invoke('version'),
  onUpdate: (callback) => ipcRenderer.on('update', (_event, update) => callback(update)),
  searchUpdate: () => ipcRenderer.invoke('update-search'),
  updateNow: () => ipcRenderer.invoke('update-now'),
  report: (state) => ipcRenderer.invoke('report', state),
  onFiles: (callback) => ipcRenderer.on('files', () => callback()),
  takeFiles: () => ipcRenderer.invoke('take-files'),
  openMore: () => ipcRenderer.invoke('open-more'),
  openLink: (url) => ipcRenderer.invoke('open-link', url),
});
