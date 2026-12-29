// Preload for the settings window.
const { contextBridge, ipcRenderer } = require('electron');

const readUiPrefsSync = () => {
  try {
    const prefs = ipcRenderer.sendSync('ui:get-prefs-sync');
    return {
      language: prefs?.language === 'en' ? 'en' : 'zh-CN',
      theme: prefs?.theme === 'light' ? 'light' : 'dark',
    };
  } catch {
    return { language: 'zh-CN', theme: 'dark' };
  }
};

contextBridge.exposeInMainWorld('campusSettings', {
  uiPrefs: readUiPrefsSync(),
  getUiPrefs: () => ipcRenderer.invoke('ui:get-prefs').catch(() => readUiPrefsSync()),
  setUiPrefs: (patch) => ipcRenderer.invoke('ui:set-prefs', patch),
  onUiPrefsChanged: (callback) => {
    const listener = (_event, prefs) => {
      try { callback(prefs); } catch { /* ignore */ }
    };
    ipcRenderer.on('ui:prefs-changed', listener);
    return () => ipcRenderer.removeListener('ui:prefs-changed', listener);
  },
  info: () => ipcRenderer.invoke('settings:info'),
  openDataDir: () => ipcRenderer.invoke('settings:open-data-dir'),
  openCampusBrowser: () => ipcRenderer.invoke('settings:open-campus-browser'),
  setAutoApprove: (enabled) => ipcRenderer.invoke('settings:set-auto-approve', enabled),
  setBackgroundAutoApprove: (enabled) => ipcRenderer.invoke('settings:set-background-auto-approve', enabled),
  chooseDownloadDir: () => ipcRenderer.invoke('settings:choose-download-dir'),
  setDownloadDir: (dir) => ipcRenderer.invoke('settings:set-download-dir', dir),
  openDownloadDir: () => ipcRenderer.invoke('settings:open-download-dir'),
  listAccounts: () => ipcRenderer.invoke('settings:list-accounts'),
  sendGroupMessage: (payload) => ipcRenderer.invoke('settings:send-group-message', payload),
  getTelegramState: () => ipcRenderer.invoke('telegram:get-state'),
  saveTelegramConfig: (payload) => ipcRenderer.invoke('telegram:save', payload),
  testTelegram: (payload) => ipcRenderer.invoke('telegram:test', payload),
  getTaskApprovalState: () => ipcRenderer.invoke('task-approval:get-state'),
  addTaskApprovalRule: (payload) => ipcRenderer.invoke('task-approval:add-rule', payload),
  removeTaskApprovalRule: (payload) => ipcRenderer.invoke('task-approval:remove-rule', payload),
  getUpdateState: () => ipcRenderer.invoke('updates:state'),
  checkForUpdates: () => ipcRenderer.invoke('updates:check'),
  downloadUpdate: () => ipcRenderer.invoke('updates:download'),
  installUpdate: () => ipcRenderer.invoke('updates:install'),
  onUpdateState: (callback) => {
    const listener = (_event, state) => {
      try { callback(state); } catch { /* ignore */ }
    };
    ipcRenderer.on('updates:changed', listener);
    return () => ipcRenderer.removeListener('updates:changed', listener);
  },
});
