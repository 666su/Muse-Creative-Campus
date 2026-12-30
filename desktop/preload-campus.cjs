// Preload for the main campus window. Exposes a tiny desktop API ONLY when the
// page actually runs on the local campus host origin passed by the main
// process (never on external navigations).
const { contextBridge, ipcRenderer } = require('electron');

function argumentValue(name) {
  const prefix = `--${name}=`;
  const hit = (process.argv || []).find((arg) => typeof arg === 'string' && arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

const allowedOrigin = argumentValue('campus-origin');
let currentOrigin = '';
try {
  currentOrigin = String(window.location.origin || '');
} catch {
  currentOrigin = '';
}

const trusted = allowedOrigin
  ? currentOrigin === allowedOrigin
  : /^http:\/\/127\.0\.0\.1:\d+$/.test(currentOrigin);
if (trusted) {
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
  const uiPrefs = readUiPrefsSync();
  function showDesktopNotice(message) {
    try {
      if (!message || !document || !document.body) return;
      let node = document.getElementById('mcc-desktop-notice');
      if (!node) {
        node = document.createElement('div');
        node.id = 'mcc-desktop-notice';
        node.setAttribute('role', 'alert');
        node.style.cssText = [
          'position:fixed', 'left:50%', 'bottom:22px', 'transform:translateX(-50%)',
          'z-index:2147483647', 'max-width:min(720px,86vw)', 'padding:12px 16px',
          'border-radius:10px', 'background:#3a1f24', 'color:#ffe4e4',
          'border:1px solid rgba(255,140,140,.55)', 'font:13px/1.55 sans-serif',
          'box-shadow:0 8px 28px rgba(0,0,0,.45)', 'white-space:pre-wrap',
        ].join(';');
        document.body.appendChild(node);
      }
      node.textContent = message;
      clearTimeout(showDesktopNotice._timer);
      showDesktopNotice._timer = setTimeout(() => {
        try { node.remove(); } catch { /* ignore */ }
      }, 9000);
    } catch { /* ignore */ }
  }
  contextBridge.exposeInMainWorld('campusDesktop', {
    isDesktop: true,
    uiPrefs,
    getUiPrefs: () => ipcRenderer.invoke('ui:get-prefs').catch(() => readUiPrefsSync()),
    setUiPrefs: (patch) => ipcRenderer.invoke('ui:set-prefs', patch),
    onUiPrefsChanged: (callback) => {
      const listener = (_event, prefs) => {
        try { callback(prefs); } catch { /* ignore */ }
      };
      ipcRenderer.on('ui:prefs-changed', listener);
      return () => ipcRenderer.removeListener('ui:prefs-changed', listener);
    },
    openCloudChat: async (payload) => {
      const result = await ipcRenderer.invoke('campus:open-cloud-chat', payload);
      if (!result?.ok && result?.error) showDesktopNotice(result.error);
      return result;
    },
    openAccountManager: () => ipcRenderer.invoke('campus:open-accounts'),
    openSettings: () => ipcRenderer.invoke('campus:open-settings'),
    operatorToken: () => ipcRenderer.invoke('campus:operator-token'),
    listPrompts: () => ipcRenderer.invoke('prompts:list'),
    listDismissedPrompts: () => ipcRenderer.invoke('prompts:list-dismissed'),
    refreshPrompts: () => ipcRenderer.invoke('prompts:refresh'),
    choosePrompt: (payload) => ipcRenderer.invoke('prompts:choose', payload),
    dismissPromptLocal: (payload) => ipcRenderer.invoke('prompts:dismiss', payload),
    restorePromptLocal: (payload) => ipcRenderer.invoke('prompts:restore', payload),
    focusPromptAccount: (accountId) => ipcRenderer.invoke('prompts:focus', accountId),
    onPromptsChanged: (callback) => {
      const listener = (_event, list) => {
        try { callback(list); } catch { /* ignore */ }
      };
      ipcRenderer.on('prompts:changed', listener);
      return () => ipcRenderer.removeListener('prompts:changed', listener);
    },
    getCloudAssistant: (payload) => ipcRenderer.invoke('campus:cloud-assistant-get', payload),
    syncCloudAssistant: (payload) => ipcRenderer.invoke('campus:cloud-assistant-sync', payload),
    onCloudAssistantChanged: (callback) => {
      const listener = (_event, payload) => {
        try { callback(payload); } catch { /* ignore */ }
      };
      ipcRenderer.on('cloud-assistant:changed', listener);
      return () => ipcRenderer.removeListener('cloud-assistant:changed', listener);
    },
    // Shared account station: admin console + local borrow bridge. The main
    // process holds the admin/operator tokens and runner secrets; this bridge
    // only forwards high-level operations and never exposes credentials.
    station: {
      overview: () => ipcRenderer.invoke('station:overview'),
      createStation: (input) => ipcRenderer.invoke('station:create', input),
      updateStation: (id, patch) => ipcRenderer.invoke('station:update', { id, patch }),
      rotateStationToken: (id) => ipcRenderer.invoke('station:rotate-token', id),
      restartRunner: (id) => ipcRenderer.invoke('station:restart-runner', id),
      createMember: (name) => ipcRenderer.invoke('station:create-member', name),
      updateMember: (id, patch) => ipcRenderer.invoke('station:update-member', { id, patch }),
      forceRelease: (leaseId) => ipcRenderer.invoke('station:force-release', leaseId),
      borrowStatus: () => ipcRenderer.invoke('station:borrow-status'),
      borrow: (input) => ipcRenderer.invoke('station:borrow', input),
      renew: (leaseId) => ipcRenderer.invoke('station:renew', leaseId),
      release: (leaseId) => ipcRenderer.invoke('station:release', leaseId),
    },
  });
}
