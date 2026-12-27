// Preload for the account manager window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('campusAccounts', {
  list: () => ipcRenderer.invoke('accounts:list'),
  add: (alias) => ipcRenderer.invoke('accounts:add', alias),
  rename: (id, alias) => ipcRenderer.invoke('accounts:rename', id, alias),
  remove: (id) => ipcRenderer.invoke('accounts:remove', id),
  open: (id) => ipcRenderer.invoke('accounts:open', id),
  openCampus: () => ipcRenderer.invoke('accounts:open-campus'),
  onChanged: (callback) => {
    const listener = () => {
      try {
        callback();
      } catch {
        /* ignore */
      }
    };
    ipcRenderer.on('accounts:changed', listener);
    return () => ipcRenderer.removeListener('accounts:changed', listener);
  },
});
