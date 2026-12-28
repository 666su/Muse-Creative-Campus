// Read-only cloud assistant message sync for the 3D campus workstation clouds.
//
// Security boundary:
//   * Message text never leaves Electron through an HTTP API. It is stored in
//     the desktop userData directory and returned only over IPC to the trusted
//     local campus window after validating its origin and the Muse account UUID.
//   * The cloud-window preload only reads visible DOM nodes on an already
//     authorized Muse page (or an explicit local mock/test page). It never
//     calls a private API, reads credentials, clicks, sends, enables
//     auto-approve, or changes the account's proxy/timezone environment.
//   * "cloud-assistant" is the only source produced by DOM sync. Campus task
//     receipts are a separate source and are labelled as such in the UI; they
//     must never be presented as cloud chat.

export const CLOUD_ASSISTANT_SOURCE = 'cloud-assistant';
export const CAMPUS_TASK_RECEIPT_SOURCE = 'campus-task-receipt';
export const CLOUD_ASSISTANT_SOURCES = Object.freeze([
  CLOUD_ASSISTANT_SOURCE,
  CAMPUS_TASK_RECEIPT_SOURCE,
]);
export const CLOUD_ASSISTANT_STATUS = Object.freeze({
  READY: 'ready',
  NOT_SYNCED: 'not_synced',
  LOGIN_REQUIRED: 'login_required',
  UNBOUND: 'unbound',
});
export const CLOUD_ASSISTANT_SOURCE_LABELS = Object.freeze({
  [CLOUD_ASSISTANT_SOURCE]: 'Muse 云端助手消息（只读同步）',
  [CAMPUS_TASK_RECEIPT_SOURCE]: '园区任务回执（独立来源，非云端聊天）',
});
export const CLOUD_ASSISTANT_MAX_TEXT = 8000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS_VALUES = new Set(Object.values(CLOUD_ASSISTANT_STATUS));

export function normalizeCloudAccountId(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  return UUID_RE.test(value) ? value : null;
}

/**
 * Normalize text for plain-text display. Control characters are removed except
 * newline and tab; no HTML is ever generated from message content.
 */
export function normalizePlainText(raw, maxLength = CLOUD_ASSISTANT_MAX_TEXT) {
  const value = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (!value) return '';
  return value.slice(0, Math.max(1, Number(maxLength) || CLOUD_ASSISTANT_MAX_TEXT));
}

export function sourceLabel(source) {
  return CLOUD_ASSISTANT_SOURCE_LABELS[source] || '未知来源（不是云端聊天）';
}

function normalizeTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value > 1e9 ? value * 1000 : value;
    return Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d{10,13}$/.test(trimmed)) return normalizeTimestamp(Number(trimmed));
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export function normalizeMessage(raw, { source = CLOUD_ASSISTANT_SOURCE, syncedAt = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const text = normalizePlainText(raw.text);
  if (!text) return null;
  const safeSource = CLOUD_ASSISTANT_SOURCES.includes(source) ? source : CLOUD_ASSISTANT_SOURCE;
  return {
    text,
    source: safeSource,
    sourceLabel: sourceLabel(safeSource),
    messageAt: normalizeTimestamp(raw.messageAt),
    syncedAt: normalizeTimestamp(raw.syncedAt) || normalizeTimestamp(syncedAt) || Date.now(),
  };
}

function normalizeStoredRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = STATUS_VALUES.has(raw.status) ? raw.status : CLOUD_ASSISTANT_STATUS.NOT_SYNCED;
  const message = normalizeMessage(raw.message, {
    source: raw.message?.source,
    syncedAt: raw.message?.syncedAt ?? raw.syncedAt,
  });
  const record = {
    status,
    reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 120) : null,
    message,
    checkedAt: normalizeTimestamp(raw.checkedAt),
    syncedAt: normalizeTimestamp(raw.syncedAt) || message?.syncedAt || null,
  };
  return record;
}

/**
 * Merge a fresh read-only sync result with the previous record. A login page
 * or an empty page does not erase the last message that was actually synced;
 * the view still surfaces the login/empty reason honestly.
 */
export function mergeSyncResult(previous, result, now = Date.now()) {
  const prev = normalizeStoredRecord(previous);
  const status = result?.status === CLOUD_ASSISTANT_STATUS.READY
    ? CLOUD_ASSISTANT_STATUS.READY
    : result?.status === CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED
      ? CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED
      : CLOUD_ASSISTANT_STATUS.NOT_SYNCED;
  const reason = typeof result?.reason === 'string' ? result.reason.slice(0, 120) : null;
  const freshMessage = status === CLOUD_ASSISTANT_STATUS.READY
    ? normalizeMessage({
      text: result?.text,
      messageAt: result?.messageAt,
      syncedAt: result?.syncedAt ?? now,
    }, { source: CLOUD_ASSISTANT_SOURCE, syncedAt: now })
    : null;
  const message = freshMessage || prev?.message || null;
  return {
    status,
    reason: freshMessage ? null : (reason || null),
    message,
    checkedAt: now,
    syncedAt: message?.syncedAt || null,
  };
}

export function buildCloudAssistantView({ accountExists = true, record = null } = {}) {
  if (!accountExists) {
    return {
      status: CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED,
      reason: 'account_not_found',
      message: null,
      checkedAt: null,
    };
  }
  const normalized = normalizeStoredRecord(record);
  if (!normalized) {
    return {
      status: CLOUD_ASSISTANT_STATUS.NOT_SYNCED,
      reason: 'never_synced',
      message: null,
      checkedAt: null,
    };
  }
  if (normalized.message) {
    return {
      status: CLOUD_ASSISTANT_STATUS.READY,
      reason: normalized.status === CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED ? (normalized.reason || 'login_page') : null,
      message: { ...normalized.message, sourceLabel: sourceLabel(normalized.message.source) },
      checkedAt: normalized.checkedAt,
      loginRequired: normalized.status === CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED,
    };
  }
  if (normalized.status === CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED) {
    return {
      status: CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED,
      reason: normalized.reason || 'login_page',
      message: null,
      checkedAt: normalized.checkedAt,
    };
  }
  return {
    status: CLOUD_ASSISTANT_STATUS.NOT_SYNCED,
    reason: normalized.reason || 'no_visible_assistant_message',
    message: null,
    checkedAt: normalized.checkedAt,
  };
}

/**
 * Process-memory-only cache of the latest synced assistant message per Muse
 * account UUID. Plain-text cloud messages are deliberately NOT written to the
 * desktop userData directory (which may live on a synced/aDrive folder and
 * where Windows mode 0600 is not an effective confidentiality boundary).
 * Restarting the desktop app clears the cache; the user can explicitly sync
 * again from the already-open account page.
 */
export class CloudAssistantStore {
  constructor() {
    this.data = { version: 1, records: {} };
  }

  get(accountId) {
    const id = normalizeCloudAccountId(accountId);
    return id ? normalizeStoredRecord(this.data.records[id]) : null;
  }

  set(accountId, record) {
    const id = normalizeCloudAccountId(accountId);
    if (!id) throw new Error('invalid account UUID');
    const clean = normalizeStoredRecord(record);
    if (!clean) throw new Error('invalid cloud assistant record');
    this.data.records[id] = clean;
    return clean;
  }

  remove(accountId) {
    const id = normalizeCloudAccountId(accountId);
    if (!id || !this.data.records[id]) return false;
    delete this.data.records[id];
    return true;
  }
}

export function validateSyncRequest(payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, reason: 'invalid_payload' };
  const providerId = String(payload.providerId ?? '');
  if (providerId !== 'muse') return { ok: false, reason: 'unsupported_provider' };
  const accountUuid = normalizeCloudAccountId(payload.accountUuid);
  if (!accountUuid) return { ok: false, reason: 'invalid_account_uuid' };
  return { ok: true, providerId, accountUuid };
}

function sanitizeSyncError(error) {
  const message = String(error?.message || error || 'read failed');
  return message.replace(/[\r\n\t]+/g, ' ').slice(0, 200);
}

async function readCloudAssistantFromWindow(win, { attempts = 3, delayMs = 300 } = {}) {
  if (!win || win.isDestroyed?.()) return { ok: false, reason: 'window_closed' };
  const wc = win.webContents;
  if (!wc || wc.isDestroyed?.()) return { ok: false, reason: 'window_closed' };
  const script = `(() => {
    try {
      const bridge = window.__museCampusAssistantBridge;
      if (!bridge || typeof bridge.readLatest !== 'function') {
        return { ok: false, reason: 'bridge_unavailable' };
      }
      return bridge.readLatest();
    } catch (error) {
      return { ok: false, reason: 'bridge_error' };
    }
  })()`;
  let last = { ok: false, reason: 'read_failed' };
  for (let i = 0; i < Math.max(1, attempts); i += 1) {
    try {
      const raw = await wc.executeJavaScript(script, true);
      if (raw && typeof raw === 'object') {
        last = raw;
        if (raw.ok === true && (raw.status === 'ready' || raw.status === 'login_required')) break;
        if (raw.ok === true && raw.status === 'no_message' && i === attempts - 1) break;
      }
    } catch (error) {
      last = { ok: false, reason: 'execute_failed', error: sanitizeSyncError(error) };
    }
    if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return last;
}

function toSyncResult(raw, now = Date.now()) {
  if (!raw || raw.ok !== true) {
    return {
      ok: false,
      reason: raw?.reason || 'read_failed',
      error: raw?.error || '无法读取页面可见消息。',
    };
  }
  if (raw.status === 'ready') {
    const text = normalizePlainText(raw.text);
    if (!text) {
      return { ok: true, result: { status: CLOUD_ASSISTANT_STATUS.NOT_SYNCED, reason: 'empty_message', text: '' } };
    }
    return {
      ok: true,
      result: {
        status: CLOUD_ASSISTANT_STATUS.READY,
        reason: null,
        text,
        messageAt: normalizeTimestamp(raw.messageAt),
        syncedAt: now,
      },
    };
  }
  if (raw.status === 'login_required') {
    return {
      ok: true,
      result: {
        status: CLOUD_ASSISTANT_STATUS.LOGIN_REQUIRED,
        reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 120) : 'login_page',
      },
    };
  }
  return {
    ok: true,
    result: {
      status: CLOUD_ASSISTANT_STATUS.NOT_SYNCED,
      reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 120) : 'no_visible_assistant_message',
    },
  };
}

async function waitForCloudPageLoad(win, timeoutMs = 12000) {
  if (!win || win.isDestroyed?.()) return false;
  const wc = win.webContents;
  if (!wc || wc.isDestroyed?.()) return false;
  if (!wc.isLoading?.()) return true;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { wc.removeListener('did-finish-load', onLoad); } catch { /* ignore */ }
      try { wc.removeListener('did-fail-load', onFail); } catch { /* ignore */ }
      resolve(value);
    };
    const onLoad = () => finish(true);
    const onFail = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      wc.once('did-finish-load', onLoad);
      wc.once('did-fail-load', onFail);
    } catch {
      finish(false);
    }
  });
}

/**
 * Register the minimal Electron IPC hook. The caller passes existing main
 * process capabilities; this module does not modify tray events or startup.
 */
export function registerCloudAssistantIpc({
  ipcMain,
  accountsStore,
  cloudWindows,
  getMainWindow,
  getCampusOrigin,
  createHiddenReadOnlyCloudWindow,
} = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return null;
  const store = new CloudAssistantStore();
  const inFlightSyncs = new Map();

  // Strict sender check for the new cloud reply IPC: only the main campus
  // window's top frame on the exact configured campus origin and the overview
  // path may ask for message state. A mere URL prefix match is not enough.
  const isTrustedSender = (event) => {
    try {
      const mainWindow = typeof getMainWindow === 'function' ? getMainWindow() : null;
      if (!mainWindow || mainWindow.isDestroyed?.()) return false;
      const wc = mainWindow.webContents;
      if (!wc || wc.isDestroyed?.()) return false;
      if (!event || event.sender !== wc) return false;
      if (!event.senderFrame || event.senderFrame !== wc.mainFrame) return false;
      const rawOrigin = String(typeof getCampusOrigin === 'function' ? (getCampusOrigin() || '') : '');
      if (!rawOrigin) return false;
      const expected = new URL(rawOrigin);
      const frameUrl = new URL(String(event.senderFrame.url || ''));
      if (frameUrl.protocol !== 'http:') return false;
      if (frameUrl.username || frameUrl.password) return false;
      if (frameUrl.origin !== expected.origin) return false;
      if (frameUrl.pathname !== '/campus-overview.html') return false;
      return true;
    } catch {
      return false;
    }
  };
  const rejectUntrusted = (event) => !isTrustedSender(event);

  const viewFor = (accountUuid, account) => buildCloudAssistantView({
    accountExists: Boolean(account),
    record: account ? store.get(accountUuid) : null,
  });

  ipcMain.handle('campus:cloud-assistant-get', (event, payload) => {
    if (rejectUntrusted(event)) return { ok: false, reason: 'untrusted_caller' };
    const request = validateSyncRequest(payload);
    if (!request.ok) return { ok: false, reason: request.reason };
    const account = accountsStore?.find(request.accountUuid) || null;
    if (!account) store.remove(request.accountUuid);
    return { ok: true, state: viewFor(request.accountUuid, account) };
  });

  async function performSync(account, request) {
    let win = cloudWindows?.get(account.id) || null;
    let hiddenWindow = false;
    if (!win || win.isDestroyed?.()) {
      // Explicit user click: open a short-lived hidden read-only window in the
      // account's own session (same proxy auth/timezone/UA/login cookies). It
      // never shows, denies popups/off-site navigation, disables approval
      // preloads, and is destroyed in finally. A visible cloud window is never
      // opened from sync.
      if (typeof createHiddenReadOnlyCloudWindow !== 'function') {
        return {
          ok: false,
          reason: 'window_unavailable',
          error: '隐藏只读视图不可用，未打开可见云端窗口。',
          state: viewFor(request.accountUuid, account),
        };
      }
      let created;
      try {
        created = await createHiddenReadOnlyCloudWindow(account);
      } catch (error) {
        return {
          ok: false,
          reason: 'open_failed',
          error: sanitizeSyncError(error),
          state: viewFor(request.accountUuid, account),
        };
      }
      if (!created?.ok || !created.window) {
        return {
          ok: false,
          reason: created?.reason || 'open_failed',
          error: created?.error || '无法打开隐藏只读视图。',
          state: viewFor(request.accountUuid, account),
        };
      }
      win = created.window;
      hiddenWindow = true;
    }
    try {
      if (hiddenWindow) await waitForCloudPageLoad(win, 12000);
      const raw = await readCloudAssistantFromWindow(win, { attempts: 3, delayMs: 300 });
      // The account may have been deleted while the page read was in flight:
      // never write a result back after deletion.
      if (!accountsStore?.find(account.id)) {
        store.remove(account.id);
        return { ok: false, reason: 'account_deleted', error: '账号已删除，未写入消息缓存。' };
      }
      const normalized = toSyncResult(raw, Date.now());
      if (!normalized.ok) {
        return {
          ok: false,
          reason: normalized.reason,
          error: normalized.error,
          state: viewFor(request.accountUuid, account),
        };
      }
      const previous = store.get(request.accountUuid);
      const merged = mergeSyncResult(previous, normalized.result, Date.now());
      store.set(request.accountUuid, merged);
      const currentAccount = accountsStore.find(account.id);
      const state = viewFor(request.accountUuid, currentAccount);
      try {
        const mainWindow = typeof getMainWindow === 'function' ? getMainWindow() : null;
        if (mainWindow && !mainWindow.isDestroyed?.()) {
          mainWindow.webContents.send('cloud-assistant:changed', { accountUuid: request.accountUuid, state });
        }
      } catch { /* ignore broadcast failure */ }
      return { ok: true, state };
    } finally {
      if (hiddenWindow) {
        try { win?.destroy?.(); } catch { /* ignore */ }
      }
    }
  }

  ipcMain.handle('campus:cloud-assistant-sync', (event, payload) => {
    if (rejectUntrusted(event)) return { ok: false, reason: 'untrusted_caller' };
    const request = validateSyncRequest(payload);
    if (!request.ok) return { ok: false, reason: request.reason };
    const account = accountsStore?.find(request.accountUuid) || null;
    if (!account) {
      return {
        ok: true,
        state: buildCloudAssistantView({ accountExists: false }),
      };
    }
    const existing = inFlightSyncs.get(account.id);
    if (existing) return existing;
    let task;
    task = performSync(account, request).finally(() => {
      if (inFlightSyncs.get(account.id) === task) inFlightSyncs.delete(account.id);
    });
    inFlightSyncs.set(account.id, task);
    return task;
  });

  return { store };
}
