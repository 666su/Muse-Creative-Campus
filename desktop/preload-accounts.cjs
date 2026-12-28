// Preload for the account manager window.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('campusAccounts', {
  list: () => ipcRenderer.invoke('accounts:list'),
  create: (payload) => ipcRenderer.invoke('accounts:create', payload),
  add: (alias) => ipcRenderer.invoke('accounts:add', alias),
  updateSettings: (id, config) => ipcRenderer.invoke('accounts:update-settings', id, config),
  parseProxyNode: (raw) => ipcRenderer.invoke('accounts:parse-proxy-node', raw),
  testConnection: (payload) => ipcRenderer.invoke('accounts:test-connection', payload),
  rename: (id, alias) => ipcRenderer.invoke('accounts:rename', id, alias),
  moveAccount: (id, move) => ipcRenderer.invoke('accounts:move', id, move),
  remove: (id) => ipcRenderer.invoke('accounts:remove', id),
  open: (id) => ipcRenderer.invoke('accounts:open', id),
  runtimeStatus: () => ipcRenderer.invoke('accounts:runtime-status'),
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
  onOpenError: (callback) => {
    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch {
        /* ignore */
      }
    };
    ipcRenderer.on('accounts:open-error', listener);
    return () => ipcRenderer.removeListener('accounts:open-error', listener);
  },
});
