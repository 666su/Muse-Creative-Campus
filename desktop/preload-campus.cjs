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
  contextBridge.exposeInMainWorld('campusDesktop', {
    isDesktop: true,
    openCloudChat: (payload) => ipcRenderer.invoke('campus:open-cloud-chat', payload),
    openAccountManager: () => ipcRenderer.invoke('campus:open-accounts'),
    openSettings: () => ipcRenderer.invoke('campus:open-settings'),
    operatorToken: () => ipcRenderer.invoke('campus:operator-token'),
  });
}
