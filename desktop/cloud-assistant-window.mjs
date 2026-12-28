// Short-lived hidden read-only cloud window used by an explicit user-triggered
// sync from the campus UI. It reuses the account's own persistent session
// partition (proxy auth, timezone, locale, UA and login cookies) and never
// shows a window. Popups and off-site navigation are denied; the window is
// destroyed by the caller after the read or on any error.
export function isAllowedReadOnlyCloudUrl(rawUrl, cloudUrl) {
  try {
    const target = new URL(String(rawUrl || ''));
    const base = new URL(String(cloudUrl || ''));
    if (!/^https?:$/.test(target.protocol)) return false;
    if (target.username || target.password) return false;
    if (target.origin === base.origin) return true;
    const host = target.hostname.toLowerCase();
    if (target.protocol === 'https:' && (host === 'muse.ai' || host.endsWith('.muse.ai'))) return true;
    return false;
  } catch {
    return false;
  }
}

export async function createHiddenReadOnlyCloudWindow(account, {
  BrowserWindow,
  session,
  prepareAccountSession,
  popupWebPreferences,
  cloudPreloadArgs,
  accountPartition,
  cloudUrl,
} = {}) {
  if (!account?.id) return { ok: false, reason: 'not_found', error: '账号不存在或已被删除。' };
  if (typeof BrowserWindow !== 'function' || !session || typeof session.fromPartition !== 'function') {
    return { ok: false, reason: 'window_unavailable', error: '隐藏只读视图不可用。' };
  }
  const partition = accountPartition(account.id);
  const ses = session.fromPartition(partition);
  let prepared;
  try {
    prepared = await prepareAccountSession(account, ses);
  } catch (error) {
    return { ok: false, reason: 'prepare_failed', error: String(error?.message || error).slice(0, 200) };
  }
  const preloadArgs = cloudPreloadArgs(prepared.env, account.id, {
    taskApproval: false,
    readonlyObserver: true,
    hiddenBackground: true,
    autoApprove: false,
  });
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    autoHideMenuBar: true,
    skipTaskbar: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      ...popupWebPreferences(partition, preloadArgs),
      backgroundThrottling: false,
    },
  });
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const blockOffSite = (event, url) => {
      if (!isAllowedReadOnlyCloudUrl(url, cloudUrl)) event.preventDefault();
    };
    win.webContents.on('will-navigate', blockOffSite);
    win.webContents.on('will-redirect', blockOffSite);
    win.webContents.on('will-attach-webview', (event) => event.preventDefault());
    const pending = win.loadURL(cloudUrl);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (error) {
    try { win.destroy?.(); } catch { /* ignore */ }
    return { ok: false, reason: 'open_failed', error: String(error?.message || error).slice(0, 200) };
  }
  return { ok: true, window: win, partition };
}
