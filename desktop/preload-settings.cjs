// Preload for the settings window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('campusSettings', {
  info: () => ipcRenderer.invoke('settings:info'),
  openDataDir: () => ipcRenderer.invoke('settings:open-data-dir'),
  openCampusBrowser: () => ipcRenderer.invoke('settings:open-campus-browser'),
  setAutoApprove: (enabled) => ipcRenderer.invoke('settings:set-auto-approve', enabled),
});
