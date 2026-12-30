// Muse Creative Campus — Electron (Chromium) desktop shell.
//
// Main window: 3D 园区 served by the local campus host.
// Account manager: add / edit / open / rename / remove Muse accounts.
// Every Muse account keeps its own stable UUID, Chromium session partition
// (persist:muse-<uuid>), proxy routing, timezone and browser environment.
//
// Per-account fixed-node proxy credentials are encrypted through Electron
// safeStorage (see proxy-secret-store.mjs); accounts.json only stores
// non-secret protocol/host/port/hasAuth metadata. A fixed node is applied as
// Chromium fixed_servers and never falls back to a direct connection.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer } from '../campus/backend/src/app.js';
import { createCampusHost } from '../campus/host/server.mjs';
import { inspectDemoDatabase, seedDemoDatabase } from '../scripts/seed-campus-org-demo.mjs';
import { resolveRemoteCampusConfig } from './remote-campus.mjs';
import { resolveDesktopUserData } from './userdata-path.mjs';
import { AccountStore, normalizeAccountId } from './accounts-store.mjs';
import { closeAccountStationServer, readOrCreateStationAdminToken, startAccountStationServer } from './account-station-host.mjs';
import { createStationService } from './station-service.mjs';
import { attachMinimizeToTray, createTrayController } from './tray.mjs';
import {
  AUTO_PROXY_PROTOCOL,
  CLOUD_URL_DEFAULT,
  LOCALE_OPTIONS,
  PROXY_PROTOCOL_CHOICES,
  SCREEN_PRESETS,
  TIMEZONE_PRESETS,
  buildAccountErrorPage,
  buildAcceptLanguages,
  buildCloudEnvironment,
  buildLoadErrorMessage,
  buildSessionProxyConfig,
  formatNodeAddress,
  normalizeStoredNetwork,
  parseProxyNodePaste,
  resolveCloudUrl,
  resolveEffectiveSettings,
  sanitizeErrorText,
  stripElectronUserAgent,
} from './account-environment.mjs';
import { ProxySecretStore } from './proxy-secret-store.mjs';
import { detectFastestProtocol, PROTOCOL_DETECTION_TTL_MS } from './proxy-detect.mjs';
import {
  PROXY_TEST_MAX_BODY_BYTES,
  PROXY_TEST_TIMEOUT_MS,
  PROXY_TEST_USER_AGENT,
  describeProxyTestFailure,
  isAllowedProxyTestUrl,
  parseIpEchoResponse,
  proxyTestServiceLabel,
  resolveProxyTestDraft,
  resolveProxyTestEchoUrl,
} from './proxy-test.mjs';
import { registerCloudAssistantIpc } from './cloud-assistant.mjs';
import { createHiddenReadOnlyCloudWindow } from './cloud-assistant-window.mjs';
import { createTaskDeliveryApproval } from './task-delivery-approval.mjs';
import { createUpdateService, registerUpdateIpc } from './updater.mjs';
import {
  createTelegramNotifier,
  migrateLegacyTelegramProxy,
  TelegramProxyAuthStore,
  TelegramTokenStore,
} from './telegram-notify.mjs';
import { createElectronTelegramTransport } from './telegram-transport.mjs';
import { dedupeGroupAccountIds, sendGroupMessageToAccount, summarizeGroupSendResults } from './group-send.mjs';
import { createDownloadPathReservations } from './download-paths.mjs';
import { attachDownloadHandler } from './download-save.mjs';
import { createPromptCenter, normalizePromptOptionLabel } from './prompt-sync.mjs';

const require = createRequire(import.meta.url);
const electron = require('electron');
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeTheme, net, session, shell, safeStorage, webContents } = electron;
const { autoUpdater } = require('electron-updater');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const CLOUD_URL = resolveCloudUrl(process.env.MUSE_CAMPUS_CLOUD_URL || CLOUD_URL_DEFAULT);
const PRELOAD_CLOUD = path.join(__dirname, 'preload-cloud.cjs');
const PROXY_TEST_CONFIG = (() => {
  try {
    const url = resolveProxyTestEchoUrl(process.env.MUSE_CAMPUS_PROXY_TEST_ECHO_URL);
    return { url, label: proxyTestServiceLabel(url), error: null };
  } catch (error) {
    return {
      url: null,
      label: '',
      error: sanitizeErrorText(error?.message || 'IP 回显探测地址配置无效。'),
    };
  }
})();

// ---- auto protocol detection (protocol === "auto") -------------------------

const protocolDetectionCache = new Map(); // accountId|host:port|credHash -> { protocol, latencyMs, detectedAt }

function protocolCacheKey(_accountId, node, credentials) {
  const credHash = credentials
    ? createHash('sha256').update(`${credentials.username || ''}\u0000${credentials.password || ''}`).digest('hex').slice(0, 16)
    : 'noauth';
  // The detected protocol depends only on the node endpoint + credentials, so
  // accounts sharing the same gateway node and login reuse one detection.
  return `${String(node.host).toLowerCase()}:${node.port}|${credHash}`;
}

function targetFromUrl(url, fallbackHost = 'api64.ipify.org', fallbackPort = 443) {
  try {
    const parsed = new URL(String(url));
    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
    return { host: parsed.hostname.replace(/^\[|\]$/g, ''), port };
  } catch {
    return { host: fallbackHost, port: fallbackPort };
  }
}

async function resolveFastestProtocol({ accountId = '', node, credentials, targetHost, targetPort }) {
  const key = protocolCacheKey(accountId, node, credentials);
  const now = Date.now();
  const cached = protocolDetectionCache.get(key);
  if (cached && now - cached.detectedAt < PROTOCOL_DETECTION_TTL_MS) {
    return { protocol: cached.protocol, latencyMs: cached.latencyMs, cached: true, results: cached.results };
  }
  const result = await detectFastestProtocol({
    host: node.host,
    port: node.port,
    credentials,
    targetHost,
    targetPort,
  });
  if (!result.ok) {
    const error = new Error(`${result.error}（不会改用直连）`);
    error.detectResults = result.results;
    throw error;
  }
  protocolDetectionCache.set(key, {
    protocol: result.protocol,
    latencyMs: result.latencyMs,
    detectedAt: Date.now(),
    results: result.results,
  });
  return { protocol: result.protocol, latencyMs: result.latencyMs, cached: false, results: result.results };
}

// Tests / portable runs may point the app at an isolated data directory.
// Packaged builds also remember a non-default override in the standard
// %APPDATA%/muse-creative-campus directory, so an installer/auto-update that
// recreates shortcuts to the executable still opens the same real data.
if (app.isPackaged) {
  const resolvedUserData = resolveDesktopUserData({
    env: process.env,
    appDataPath: app.getPath('appData'),
  });
  if (resolvedUserData) app.setPath('userData', resolvedUserData);
} else if (process.env.MUSE_CAMPUS_DESKTOP_USERDATA) {
  app.setPath('userData', path.resolve(process.env.MUSE_CAMPUS_DESKTOP_USERDATA));
}

let mainWindow = null;
let accountsWindow = null;
let settingsWindow = null;
let trayController = null;
const cloudWindows = new Map(); // accountId -> BrowserWindow
const cloudWindowSignatures = new Map(); // accountId -> applied env signature
const backgroundAutoApproveIds = new Set();
let backgroundAutoApproveTimer = null;
const webContentsAccount = new Map(); // webContents.id -> accountId (cloud windows + popups)
const promptCenter = createPromptCenter(); // fresh page snapshots + click-attempt ledger
const accountErrors = new Map(); // accountId -> last actionable load/setup error
const proxyAuthBySession = new WeakMap(); // Session -> fixed-node credentials
const sessionEnvBySession = new WeakMap(); // Session -> non-secret applied env
const managedSessions = new WeakSet(); // sessions with webRequest UA/Accept-Language guard
const taskApprovalAllowedWebContents = new WeakSet(); // visible user windows allowed to ask for task rules
const openQueues = new Map(); // accountId -> promise chain (serializes opens)
let accountsStore = null;
let secretStore = null;
let proxyLoginInstalled = false;
let baseCloudUserAgent = '';
let adminToken = '';
let campusHostOrigin = '';
let backendServer = null;
let hostServer = null;
let stationServer = null;
let stationService = null;
let accountStationOrigin = '';
let updaterService = null;
let telegramNotifier = null;
let telegramProxyAuthStore = null;
let telegramProxyMigrationPending = false;
let telegramProxyMigrationError = '';
const UI_LANGUAGES = Object.freeze(['zh-CN', 'en']);
const UI_THEMES = Object.freeze(['dark', 'light']);
const UI_DEFAULTS = Object.freeze({ language: 'zh-CN', theme: 'dark' });
const UI_WINDOW_BACKGROUND = Object.freeze({ dark: '#0f1720', light: '#eef3f6' });
const UI_MENU_LABELS = Object.freeze({
  'zh-CN': Object.freeze({
    file: '文件', openCampus: '打开 3D 园区', accounts: '账号管理', settings: '设置', quit: '退出',
    view: '视图', reload: '重新加载园区', devtools: '切换开发者工具', fullscreen: '全屏',
  }),
  en: Object.freeze({
    file: 'File', openCampus: 'Open 3D Campus', accounts: 'Account Manager', settings: 'Settings', quit: 'Quit',
    view: 'View', reload: 'Reload Campus', devtools: 'Toggle Developer Tools', fullscreen: 'Fullscreen',
  }),
});
let appSettings = { museAutoApprove: false, backgroundAutoApprove: false, downloadDir: '', language: UI_DEFAULTS.language, theme: UI_DEFAULTS.theme };
let appSettingsFile = '';

function normalizeUiLanguage(value) {
  return value === 'en' ? 'en' : 'zh-CN';
}

function normalizeUiTheme(value) {
  return value === 'light' ? 'light' : 'dark';
}

function normalizeTelegramSettings(raw) {
  return {
    telegramNotifyEnabled: raw?.telegramNotifyEnabled === true,
    telegramChatIds: typeof raw?.telegramChatIds === 'string' ? raw.telegramChatIds.slice(0, 1000) : '',
    telegramApiBase: typeof raw?.telegramApiBase === 'string' ? raw.telegramApiBase.slice(0, 2048) : '',
    telegramProxyUrl: typeof raw?.telegramProxyUrl === 'string' ? raw.telegramProxyUrl.slice(0, 2048) : '',
    telegramIncludePreview: raw?.telegramIncludePreview !== false,
  };
}

function uiPrefsPayload() {
  return {
    language: normalizeUiLanguage(appSettings.language),
    theme: normalizeUiTheme(appSettings.theme),
  };
}

function uiWindowBackground() {
  return UI_WINDOW_BACKGROUND[appSettings.theme === 'light' ? 'light' : 'dark'];
}

function uiMenuLabels() {
  return UI_MENU_LABELS[appSettings.language === 'en' ? 'en' : 'zh-CN'];
}

function applyNativeUiTheme() {
  try {
    nativeTheme.themeSource = appSettings.theme === 'light' ? 'light' : 'dark';
  } catch { /* ignore */ }
  const background = uiWindowBackground();
  for (const win of [mainWindow, accountsWindow, settingsWindow]) {
    try {
      if (win && !win.isDestroyed()) win.setBackgroundColor(background);
    } catch { /* ignore */ }
  }
}

function loadAppSettings() {
  appSettingsFile = path.join(app.getPath('userData'), 'desktop-settings.json');
  try {
    const raw = JSON.parse(fs.readFileSync(appSettingsFile, 'utf8').replace(/^\uFEFF/, ''));
    appSettings = {
      museAutoApprove: raw?.museAutoApprove === true,
      backgroundAutoApprove: raw?.backgroundAutoApprove === true,
      downloadDir: typeof raw?.downloadDir === 'string' ? raw.downloadDir.trim() : '',
      language: normalizeUiLanguage(raw?.language),
      theme: normalizeUiTheme(raw?.theme),
      ...normalizeTelegramSettings(raw),
    };
  } catch {
    appSettings = {
      museAutoApprove: false,
      backgroundAutoApprove: false,
      downloadDir: '',
      language: UI_DEFAULTS.language,
      theme: UI_DEFAULTS.theme,
      ...normalizeTelegramSettings(null),
    };
  }
}

function saveAppSettings() {
  if (!appSettingsFile) return;
  if (telegramProxyMigrationPending) {
    throw new Error(telegramProxyMigrationError || 'Telegram 代理凭据尚未迁移到系统安全存储，设置暂不可保存。');
  }
  fs.mkdirSync(path.dirname(appSettingsFile), { recursive: true });
  const tmp = `${appSettingsFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(appSettings, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, appSettingsFile);
}

function broadcastAutoApproveSetting() {
  for (const win of cloudWindows.values()) {
    try {
      if (win && !win.isDestroyed()) win.webContents.send('muse:auto-approve', appSettings.museAutoApprove === true);
    } catch { /* ignore */ }
  }
}

function broadcastBackgroundAutoApproveSetting() {
  const enabled = appSettings.museAutoApprove === true && appSettings.backgroundAutoApprove === true;
  for (const [accountId, win] of cloudWindows) {
    try {
      if (!win || win.isDestroyed()) continue;
      const trueBackground = backgroundAutoApproveIds.has(accountId) && !win.isVisible();
      if (enabled && trueBackground) win.webContents.send('muse:background-auto-approve', true);
      else win.webContents.send('muse:background-auto-approve', false);
    } catch { /* ignore */ }
  }
}

function resolvedDownloadDir() {
  const configured = String(appSettings.downloadDir || '').trim();
  return configured || app.getPath('downloads');
}

const downloadSessions = new WeakSet();
const downloadPathReservations = createDownloadPathReservations();
function registerDownloadHandler(ses) {
  attachDownloadHandler(ses, {
    sessions: downloadSessions,
    reservations: downloadPathReservations,
    resolveDirectory: resolvedDownloadDir,
  });
}

function broadcastUiPrefs(exceptWebContentsId = null) {
  const prefs = uiPrefsPayload();
  for (const win of [mainWindow, accountsWindow, settingsWindow]) {
    try {
      if (!win || win.isDestroyed()) continue;
      if (exceptWebContentsId != null && win.webContents.id === exceptWebContentsId) continue;
      win.webContents.send('ui:prefs-changed', prefs);
    } catch { /* ignore */ }
  }
}

// ---- pending Muse prompts (choices / approvals) from cloud windows --------

function buildPendingPromptList() {
  const accounts = accountsStore ? accountsStore.list() : [];
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const out = promptCenter.buildAccountList(byId);
  for (const entry of out) {
    const accountId = entry.accountId;
    const win = cloudWindows.get(accountId);
    entry.windowOpen = Boolean(win && !win.isDestroyed());
  }
  return out;
}

// Shared by the desktop "Pending" page and Telegram buttons. A successful
// bridge result means the DOM button was clicked, not that Muse confirmed the
// choice. Only a later fresh snapshot with explicit selected/completed evidence
// for this same account, prompt and option retires the attempt.
async function choosePendingPrompt(payload) {
  const accountId = normalizeAccountId(payload?.accountId);
  const promptId = String(payload?.promptId || '');
  try {
    if (!accountId) return { ok: false, error: '账号标识无效。' };
    const optionIndex = Number(payload?.optionIndex);
    if (!promptId || !Number.isInteger(optionIndex) || optionIndex < 0) return { ok: false, error: '选项无效。' };
    let expectedLabel = null;
    if (payload && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'optionLabel')) {
      expectedLabel = normalizePromptOptionLabel(payload.optionLabel);
      if (!expectedLabel) return { ok: false, error: '选项内容已变化，请使用最新消息或刷新后重试。' };
    }
    const claimed = promptCenter.beginChoose({ accountId, promptId, optionIndex, expectedLabel });
    if (!claimed.ok) {
      return {
        ok: false,
        error: claimed.error,
        ...(claimed.busy || claimed.alreadyClicked ? { pendingConfirmation: true } : {}),
        ...(claimed.busy ? { busy: true } : {}),
        ...(claimed.alreadyClicked ? { alreadyClicked: true } : {}),
        ...(claimed.alreadyConfirmed ? { alreadyConfirmed: true } : {}),
        ...(claimed.unavailableOption ? { unavailableOption: true } : {}),
        ...(claimed.locallyDismissed ? { locallyDismissed: true } : {}),
      };
    }
    const senderId = claimed.senderId;
    if (!senderId || webContentsAccount.get(senderId) !== accountId) {
      promptCenter.failChoose(accountId, promptId);
      return { ok: false, error: '账号页面已切换或失效，请重新打开该账号窗口。' };
    }
    let wc = null;
    try { wc = webContents.fromId(senderId); } catch { /* ignore */ }
    if (!wc || wc.isDestroyed()) {
      promptCenter.markChooseUncertain(accountId, promptId, 'window_disconnected');
      return { ok: false, error: '该账号的 Muse 窗口已断开，选择是否送出未知；请到原窗口核对，勿重复操作。', pendingConfirmation: true, uncertain: true };
    }
    const currentLabel = claimed.attempt.label;
    const script = `(() => {
      const bridge = window.__museCampusPromptBridge;
      if (!bridge || typeof bridge.choose !== 'function') return { ok: false, error: '页面桥不可用（可能不是 Muse 页面）。' };
      return bridge.choose(${JSON.stringify(promptId)}, ${optionIndex}, ${JSON.stringify(currentLabel)});
    })()`;
    let result;
    try {
      result = await wc.executeJavaScript(script);
    } catch (error) {
      promptCenter.markChooseUncertain(accountId, promptId, 'bridge_execute_failed');
      return {
        ok: false,
        error: sanitizeErrorText(error?.message || error),
        pendingConfirmation: true,
        uncertain: true,
      };
    }
    if (!result || typeof result !== 'object') {
      promptCenter.markChooseUncertain(accountId, promptId, 'bridge_result_unavailable');
      return {
        ok: false,
        error: '页面没有返回结果；请到桌面端核对，勿重复点击。',
        pendingConfirmation: true,
        uncertain: true,
      };
    }
    if (result.ok === true && result.clicked !== false) {
      const observedSeq = Number(result.observedSeq);
      promptCenter.markChooseClicked(accountId, promptId, {
        uncertain: result.uncertain === true || result.clicked !== true,
        clickSeq: Number.isSafeInteger(observedSeq) ? observedSeq : null,
      });
      // Never report "completed" from the bridge's click acknowledgement.
      return {
        ok: true,
        clicked: true,
        pendingConfirmation: true,
        uncertain: result.uncertain === true || result.clicked !== true,
        optionIndex,
        label: currentLabel,
        accountId,
        promptId,
      };
    }
    if (result.pendingConfirmation) {
      promptCenter.markChooseUncertain(accountId, promptId, 'bridge_pending_confirmation');
      return {
        ok: false,
        error: String(result.error || '结果待页面确认'),
        pendingConfirmation: true,
        uncertain: result.uncertain === true,
      };
    }
    promptCenter.failChoose(accountId, promptId);
    return {
      ok: false,
      error: String(result.error || '处理失败'),
    };
  } catch (error) {
    if (accountId && promptId && promptCenter.attemptInfo(accountId, promptId)?.status === 'in_flight') {
      promptCenter.markChooseUncertain(accountId, promptId, 'choose_internal_error');
    }
    return { ok: false, error: sanitizeErrorText(error?.message || error) };
  }
}

function dismissPendingPromptLocally(payload) {
  const accountId = normalizeAccountId(payload?.accountId);
  const promptId = String(payload?.promptId || '');
  if (!accountId || !promptId) return { ok: false, error: '待处理事项标识无效。' };
  const result = promptCenter.dismissLocally({ accountId, promptId });
  if (result.ok) notifyPromptsChanged();
  return result;
}

function restorePendingPromptLocally(payload) {
  const accountId = normalizeAccountId(payload?.accountId);
  const promptId = String(payload?.promptId || '');
  if (!accountId || !promptId) return { ok: false, error: '待处理事项标识无效。' };
  const result = promptCenter.restoreLocally(accountId, promptId);
  if (result.ok) notifyPromptsChanged();
  return result;
}

function buildDismissedPromptList() {
  const accounts = accountsStore ? accountsStore.list() : [];
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const out = promptCenter.buildDismissedList(byId);
  for (const entry of out) {
    const win = cloudWindows.get(entry.accountId);
    entry.windowOpen = Boolean(win && !win.isDestroyed());
  }
  return out;
}

async function refreshPendingPromptsFromPages() {
  const targets = promptCenter.pageSenders();
  let refreshed = 0;
  let failed = 0;
  for (const target of targets) {
    let wc = null;
    try { wc = webContents.fromId(target.senderId); } catch { /* ignore */ }
    if (!wc || wc.isDestroyed() || webContentsAccount.get(target.senderId) !== target.accountId) {
      failed += 1;
      promptCenter.removePage(target.senderId, 'refresh_source_unavailable');
      continue;
    }
    try {
      const snapshot = await wc.executeJavaScript(`(() => {
        const bridge = window.__museCampusPromptBridge;
        if (!bridge || typeof bridge.rescan !== 'function') return { ok: false, error: '页面桥不可用（可能已切换或关闭）。' };
        return bridge.rescan();
      })()`);
      if (!snapshot || typeof snapshot !== 'object') {
        failed += 1;
        continue;
      }
      const accepted = promptCenter.acceptSnapshot({ accountId: target.accountId, senderId: target.senderId, payload: snapshot });
      if (accepted.accepted || accepted.reason === 'out_of_order_snapshot') refreshed += 1;
      else failed += 1;
    } catch {
      failed += 1;
    }
  }
  const liveAccounts = new Set(targets.map((target) => target.accountId));
  const disconnected = new Set(
    promptCenter.unresolvedActions()
      .filter((action) => !liveAccounts.has(action.accountId))
      .map((action) => action.accountId),
  );
  failed += disconnected.size;
  notifyPromptsChanged();
  return { ok: failed === 0, refreshed, failed, list: buildPendingPromptList(), dismissed: buildDismissedPromptList() };
}

function notifyPromptsChanged() {
  const list = buildPendingPromptList();
  for (const target of [mainWindow, accountsWindow]) {
    try {
      if (target && !target.isDestroyed()) target.webContents.send('prompts:changed', list);
    } catch { /* ignore */ }
  }
  if (telegramNotifier) void telegramNotifier.sync(list);
}

function sendToAccountWebContents(accountId, channel, payload) {
  let all = [];
  try {
    all = webContents.getAllWebContents();
  } catch {
    all = [];
  }
  for (const wc of all) {
    try {
      if (webContentsAccount.get(wc.id) !== accountId) continue;
      if (wc.isDestroyed && wc.isDestroyed()) continue;
      wc.send(channel, payload);
    } catch { /* ignore one window's failure */ }
  }
}

function trackCloudWebContents(wc, accountId) {
  if (!wc || !accountId) return;
  webContentsAccount.set(wc.id, accountId);
  wc.once('destroyed', () => {
    webContentsAccount.delete(wc.id);
    if (promptCenter.removePage(wc.id, 'window_disconnected')) notifyPromptsChanged();
  });
}

function clearAccountPrompts(accountId) {
  // Closing a window is not confirmation. Drop live page snapshots, keep any
  // attempted item as "unconfirmed/source lost" so reopening cannot re-click it.
  if (promptCenter.detachAccount(accountId, 'window_closed')) notifyPromptsChanged();
}

function openExternalUrl(url) {
  try {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  } catch { /* ignore */ }
}

function focusedWindowForDialog() {
  return BrowserWindow.getFocusedWindow() || mainWindow || accountsWindow || undefined;
}

// ---- campus chain (in-process backend + host) ------------------------------

function listenFirstFree(server, startPort, attempts = 20) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const tryListen = () => {
      const onError = (error) => {
        server.removeListener('listening', onListening);
        if (error && error.code === 'EADDRINUSE' && attempts > 1) {
          attempts -= 1;
          port += 1;
          setTimeout(tryListen, 30);
        } else {
          reject(error);
        }
      };
      const onListening = () => {
        server.removeListener('error', onError);
        const address = server.address();
        resolve(address && typeof address === 'object' ? address.port : port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    };
    tryListen();
  });
}

function readOrCreateAdminToken(userData) {
  const file = path.join(userData, 'campus-admin-token.txt');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (/^[a-f0-9]{64}$/i.test(existing)) return existing;
  } catch { /* create below */ }
  const token = randomBytes(32).toString('hex');
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}

async function startCampusChain() {
  const userData = app.getPath('userData');
  accountsStore = new AccountStore(path.join(userData, 'accounts.json'));
  secretStore = new ProxySecretStore(path.join(userData, 'account-proxy-secrets.json'), safeStorage);
  baseCloudUserAgent = stripElectronUserAgent(session.defaultSession.getUserAgent());
  adminToken = readOrCreateAdminToken(userData);
  // Shared account station control plane: start it in-process so the station
  // page and the admin console are reachable whenever the desktop app runs.
  // The admin token and vault key stay in the main process / userData.
  try {
    const stationAdminToken = readOrCreateStationAdminToken(userData);
    const started = await startAccountStationServer({
      adminToken: stationAdminToken,
      dataDir: path.join(userData, 'account-station'),
    });
    stationServer = started.server;
    accountStationOrigin = started.origin;
    stationService = createStationService({
      controlPlaneUrl: accountStationOrigin,
      adminToken: stationAdminToken,
      userData,
      safeStorage,
      env: process.env,
    });
    await stationService.start();
    console.log(`[desktop] account station: ${accountStationOrigin}`);
  } catch (error) {
    console.error('[desktop] failed to start shared account station:', error?.message || error);
    stationService = null;
    accountStationOrigin = '';
  }
  const stationUrl = accountStationOrigin || 'http://127.0.0.1:47820';
  const remoteConfig = await resolveRemoteCampusConfig(process.env, undefined, {
    // Development runs may explicitly connect to a remote backend, but only
    // packaged builds read or write the saved configuration in userData.
    userDataDir: app.isPackaged ? userData : '',
    safeStorage,
    persist: app.isPackaged,
  });
  if (remoteConfig) {
    if (remoteConfig.persistence === 'storage-unavailable' || remoteConfig.persistence === 'write-failed') {
      console.warn('[desktop] remote configuration is active for this launch, but secure persistence was not updated; existing saved configuration was left unchanged.');
    }
    // Remote authority mode: no local campus backend, no local OfficeScheduler
    // and no second office.sqlite3 writer. The VPS owner token stays in the
    // main process; the renderer only sees the local desktop operator token,
    // which the loopback host swaps server-side when proxying.
    hostServer = createCampusHost({
      frontendDir: path.join(APP_ROOT, 'campus', 'frontend'),
      publicDir: path.join(APP_ROOT, 'public'),
      backendUrl: remoteConfig.backendUrl,
      backendToken: remoteConfig.ownerToken,
      localOperatorToken: adminToken,
      stationUrl,
      remoteAuthority: true,
    });
    const remoteHostPort = await listenFirstFree(hostServer, 47962);
    campusHostOrigin = `http://127.0.0.1:${remoteHostPort}`;
    console.log(`[desktop] campus host: ${campusHostOrigin} (remote authority: ${remoteConfig.backendOrigin})`);
    return;
  }
  const dataRoot = path.join(userData, 'campus-data');
  fs.mkdirSync(dataRoot, { recursive: true });
  const officeDb = path.join(dataRoot, 'campus', 'office.sqlite3');
  let officeSource = 'unconfigured';
  if (!fs.existsSync(officeDb)) {
    try {
      seedDemoDatabase({ dbPath: officeDb, total: 100 });
      officeSource = 'demo';
    } catch (error) {
      console.error('[desktop] demo seed failed:', error?.message || error);
      officeSource = 'unconfigured';
    }
  } else {
    try {
      officeSource = inspectDemoDatabase(officeDb).demo ? 'demo' : 'real';
    } catch {
      officeSource = 'unconfigured';
    }
  }
  backendServer = createServer({
    adminToken,
    dataDir: dataRoot,
    officeDbPath: officeDb,
    officeSource,
    accountStationUrl: stationUrl,
    stationCacheMs: 0,
    env: {},
    logRequests: false,
  });
  const backendPort = await listenFirstFree(backendServer, 47961);
  hostServer = createCampusHost({
    frontendDir: path.join(APP_ROOT, 'campus', 'frontend'),
    publicDir: path.join(APP_ROOT, 'public'),
    backendUrl: `http://127.0.0.1:${backendPort}`,
    stationUrl,
  });
  const hostPort = await listenFirstFree(hostServer, 47962);
  campusHostOrigin = `http://127.0.0.1:${hostPort}`;
  console.log(`[desktop] campus host: ${campusHostOrigin}`);
}

function stopCampusChain() {
  try { stationService?.shutdown?.({ sync: true }); } catch { /* ignore */ }
  stationService = null;
  closeAccountStationServer(stationServer);
  stationServer = null;
  accountStationOrigin = '';
  for (const srv of [hostServer, backendServer]) {
    try {
      srv?.closeAllConnections?.();
      srv?.close?.();
    } catch { /* ignore */ }
  }
  hostServer = null;
  backendServer = null;
}

// ---- windows ---------------------------------------------------------------

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: 'Muse Creative Campus',
    backgroundColor: uiWindowBackground(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-campus.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`--campus-origin=${campusHostOrigin}`],
    },
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(campusHostOrigin)) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  attachMinimizeToTray(mainWindow, trayController);
  void mainWindow.loadURL(`${campusHostOrigin}/campus-overview.html`);
  return mainWindow;
}

function restoreMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }
  if (app.isReady() && campusHostOrigin) {
    const win = createMainWindow();
    win.show();
    win.focus();
    return win;
  }
  return null;
}

function openAccountsWindow() {
  if (accountsWindow && !accountsWindow.isDestroyed()) {
    accountsWindow.show();
    accountsWindow.focus();
    return accountsWindow;
  }
  accountsWindow = new BrowserWindow({
    width: 900,
    height: 760,
    minWidth: 680,
    minHeight: 520,
    title: '账号管理 · Muse Creative Campus',
    backgroundColor: uiWindowBackground(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-accounts.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  accountsWindow.on('closed', () => { accountsWindow = null; });
  void accountsWindow.loadFile(path.join(__dirname, 'accounts.html'));
  return accountsWindow;
}

function notifyAccountsChanged() {
  if (accountsWindow && !accountsWindow.isDestroyed()) {
    accountsWindow.webContents.send('accounts:changed');
  }
}

function notifyAccountError(accountId, error) {
  if (accountsWindow && !accountsWindow.isDestroyed()) {
    accountsWindow.webContents.send('accounts:open-error', { accountId, error });
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return settingsWindow;
  }
  settingsWindow = new BrowserWindow({
    width: 640,
    height: 560,
    minWidth: 560,
    minHeight: 440,
    title: '设置 · Muse Creative Campus',
    backgroundColor: uiWindowBackground(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-settings.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWindow.on('closed', () => { settingsWindow = null; });
  void settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  return settingsWindow;
}

function settingsInfo() {
  return {
    appName: 'Muse Creative Campus',
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    dataDir: app.getPath('userData'),
    campusUrl: campusHostOrigin ? `${campusHostOrigin}/campus-overview.html` : '',
    accounts: accountsStore ? accountsStore.list().length : 0,
    museAutoApprove: appSettings.museAutoApprove === true,
    backgroundAutoApprove: appSettings.backgroundAutoApprove === true,
    downloadDir: resolvedDownloadDir(),
    language: uiPrefsPayload().language,
    theme: uiPrefsPayload().theme,
  };
}

function accountPartition(accountId) {
  return `persist:muse-${accountId}`;
}

// ---- per-account environment ----------------------------------------------

function decorateAccount(account) {
  const env = buildCloudEnvironment(account, baseCloudUserAgent, CLOUD_URL);
  return {
    ...account,
    nodeLabel: formatNodeAddress(account.network?.node),
    environment: {
      locale: env.locale,
      timezone: env.timezone,
      screen: env.screen,
      hardwareConcurrency: env.hardwareConcurrency,
      deviceMemory: env.deviceMemory,
      userAgent: env.userAgent,
    },
    lastError: accountErrors.get(account.id) || null,
  };
}

function environmentPreloadArg(env) {
  const payload = {
    timezone: env.timezone,
    locale: env.locale,
    userAgent: env.userAgent,
    screen: env.screen,
    hardwareConcurrency: env.hardwareConcurrency,
    deviceMemory: env.deviceMemory,
  };
  return `--muse-env=${encodeURIComponent(JSON.stringify(payload))}`;
}

function cloudPreloadArgs(env, accountId, options = {}) {
  const autoApproveArg = options.autoApprove === false
    ? '--muse-auto-approve=0'
    : `--muse-auto-approve=${appSettings.museAutoApprove === true ? '1' : '0'}`;
  const args = [
    environmentPreloadArg(env),
    autoApproveArg,
    `--muse-account-id=${accountId}`,
    // Visible user account windows opt into the independent task-review
    // approval module; read-only observer / hidden background callers must
    // pass false or the explicit observer flag so it never auto-approves.
    `--muse-task-approval=${options.taskApproval === false ? '0' : '1'}`,
  ];
  if (options.readonlyObserver === true) args.push('--muse-readonly-observer');
  if (options.hiddenBackground === true) args.push('--muse-hidden-background');
  if (options.background === true && options.autoApprove !== false
    && options.readonlyObserver !== true && options.hiddenBackground !== true) {
    args.push('--muse-background-auto-approve=1');
  }
  // A local mock cloud target is only used by isolated preview/E2E runs.
  // Real https://muse.ai pages never receive this test-scan flag.
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(CLOUD_URL)) args.push('--muse-test-scan');
  return args;
}

function popupPreloadArgs(preloadArgs) {
  if (!Array.isArray(preloadArgs)) return preloadArgs;
  return preloadArgs.filter((arg) => typeof arg !== 'string' || !arg.startsWith('--muse-background-auto-approve='));
}

function preloadArgsAllowTaskApproval(preloadArgs) {
  return Array.isArray(preloadArgs)
    && preloadArgs.includes('--muse-task-approval=1')
    && !preloadArgs.includes('--muse-readonly-observer')
    && !preloadArgs.includes('--muse-hidden-background');
}

function ensureSessionRequestHeaderGuard(ses) {
  if (managedSessions.has(ses)) return;
  managedSessions.add(ses);
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const env = sessionEnvBySession.get(ses);
    if (!env) {
      callback({ requestHeaders: details.requestHeaders });
      return;
    }
    const headers = { ...details.requestHeaders };
    for (const key of Object.keys(headers)) {
      const lower = key.toLowerCase();
      if (lower === 'user-agent' || lower === 'accept-language') delete headers[key];
    }
    headers['User-Agent'] = env.userAgent;
    headers['Accept-Language'] = buildAcceptLanguages(env.locale);
    callback({ requestHeaders: headers });
  });
}

function accountWindowSignature(account) {
  return JSON.stringify({
    revision: account.settingsRevision,
    network: normalizeStoredNetwork(account.network),
    timezone: account.timezone || null,
    browser: account.browser || null,
    userAgent: baseCloudUserAgent,
    cloudUrl: CLOUD_URL,
  });
}

async function resolveAccountNetwork(account) {
  const network = normalizeStoredNetwork(account.network);
  if (network.mode !== 'fixed') return { network, credentials: null };
  if (!network.node) {
    throw new Error('固定节点配置无效或缺失，已阻止打开窗口（不会改用直连）。请在账号管理 →「节点与浏览器环境」重新填写固定节点，或明确切换为默认/直连。');
  }
  let credentials = null;
  if (network.node.hasAuth) {
    if (!secretStore || !secretStore.has(account.id)) {
      throw new Error('该账号固定节点的代理认证信息缺失或已丢失（不会改用直连）。请在账号管理 →「节点与浏览器环境」重新填写用户名/密码，或勾选清除认证。');
    }
    try {
      credentials = await secretStore.get(account.id);
    } catch (error) {
      throw new Error(sanitizeErrorText(error?.message || error));
    }
    if (!credentials) {
      throw new Error('该账号固定节点的代理认证信息缺失（不会改用直连）。请在账号管理 →「节点与浏览器环境」重新填写代理认证或清除认证。');
    }
  }
  let effectiveNetwork = network;
  let autoProtocol = null;
  if (network.node.protocol === AUTO_PROXY_PROTOCOL) {
    const target = targetFromUrl(CLOUD_URL, 'muse.ai', 443);
    try {
      const detected = await resolveFastestProtocol({
        accountId: account.id,
        node: network.node,
        credentials,
        targetHost: target.host,
        targetPort: target.port,
      });
      autoProtocol = { protocol: detected.protocol, latencyMs: detected.latencyMs, cached: detected.cached };
      effectiveNetwork = { mode: 'fixed', node: { ...network.node, protocol: detected.protocol } };
    } catch {
      // Probe failure can be transient on gateways that drop probe connections;
      // fall back to HTTP (CONNECT also carries HTTPS sites) instead of
      // blocking the window. If HTTP is wrong, the normal load error appears.
      effectiveNetwork = { mode: 'fixed', node: { ...network.node, protocol: 'http' } };
      autoProtocol = { protocol: 'http', latencyMs: null, cached: false, fallback: true };
    }
  }
  return { network: effectiveNetwork, credentials, autoProtocol };
}

const taskApprovalPreloadSessions = new WeakSet();

function ensureTaskApprovalPreload(ses) {
  if (!ses || taskApprovalPreloadSessions.has(ses)) return;
  taskApprovalPreloadSessions.add(ses);
  const analysisPath = path.join(__dirname, 'preload-task-delivery-analysis.cjs');
  const filePath = path.join(__dirname, 'preload-task-approval.cjs');
  try {
    const matches = ['https://muse.ai/*', 'https://*.muse.ai/*'];
    try {
      const cloud = new URL(CLOUD_URL);
      if (/^https?:$/.test(cloud.protocol)) {
        const hostPattern = `${cloud.protocol}//${cloud.hostname}/*`;
        if (!matches.includes(hostPattern)) matches.push(hostPattern);
      }
      if (/^(127\.0\.0\.1|localhost)$/i.test(cloud.hostname)) {
        matches.push('http://127.0.0.1/*', 'http://localhost/*');
      }
    } catch { /* keep the Muse patterns */ }
    ses.registerPreloadScript({
      id: 'muse-task-delivery-analysis',
      type: 'frame',
      filePath: analysisPath,
      matches,
    });
    ses.registerPreloadScript({
      id: 'muse-task-delivery-approval',
      type: 'frame',
      filePath,
      matches,
    });
  } catch {
    // Older Electron builds only expose setPreloads. Register the shared
    // analysis first so the approval preload can read it from the isolated
    // world at document start.
    try {
      const existing = typeof ses.getPreloads === 'function' ? ses.getPreloads() : [];
      const missing = [analysisPath, filePath].filter((item) => !existing.includes(item));
      if (missing.length) ses.setPreloads([...existing, ...missing]);
    } catch { /* ignore */ }
  }
}

async function prepareAccountSession(account, ses) {
  registerDownloadHandler(ses);
  const { network, credentials, autoProtocol } = await resolveAccountNetwork(account);
  let proxyConfig;
  try {
    proxyConfig = buildSessionProxyConfig(network, credentials);
  } catch (error) {
    throw new Error(sanitizeErrorText(error?.message || error));
  }
  try {
    await ses.setProxy(proxyConfig);
  } catch (error) {
    const secrets = credentials ? [credentials.username, credentials.password] : [];
    throw new Error(`无法应用节点网络设置（${sanitizeErrorText(error?.message || error, secrets)}）。窗口未打开，也不会改用直连；请到账号管理 →「节点与浏览器环境」检查节点配置。`);
  }
  try {
    await ses.closeAllConnections?.();
  } catch { /* best effort */ }
  if (network.mode === 'fixed' && network.node?.hasAuth && credentials) {
    proxyAuthBySession.set(ses, {
      host: network.node.host,
      port: network.node.port,
      username: credentials.username,
      password: credentials.password,
    });
  } else {
    proxyAuthBySession.delete(ses);
  }
  const env = buildCloudEnvironment(account, baseCloudUserAgent, CLOUD_URL);
  ses.setUserAgent(env.userAgent, buildAcceptLanguages(env.locale));
  sessionEnvBySession.set(ses, env);
  ensureSessionRequestHeaderGuard(ses);
  ensureTaskApprovalPreload(ses);
  return { env, network, node: network.node || null, autoProtocol };
}

function makeProxyTestError(message, code = 'PROXY_TEST_FAILED') {
  const error = new Error(message);
  error.code = code;
  error.safeMessage = message;
  return error;
}

// Perform one GET against the single configured IP echo endpoint using a
// disposable in-memory Electron Session. The session uses the same
// fixed_servers proxy config (no direct fallback) as real account windows, and
// proxy auth is answered only from the request's own login callback.
async function runProxyTestRequest({ proxyConfig, credentials, node, endpoint, timeoutMs }) {
  const partition = `muse-proxy-test-${randomUUID()}`;
  const ses = session.fromPartition(partition, { cache: false });
  let activeRequest = null;
  let timer = null;
  let cleanedUp = false;
  const cleanup = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (timer) clearTimeout(timer);
    try { activeRequest?.abort(); } catch { /* ignore */ }
    try { await ses.closeAllConnections(); } catch { /* ignore */ }
    try { await ses.clearStorageData(); } catch { /* ignore */ }
  };
  try {
    await ses.setProxy(proxyConfig);
    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      callback({ cancel: !isAllowedProxyTestUrl(details.url, endpoint) });
    });
    const started = Date.now();
    try {
      const result = await new Promise((resolve, reject) => {
        let settled = false;
        let loginAttempts = 0;
        let size = 0;
        const chunks = [];
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          try { clearTimeout(timer); } catch { /* ignore */ }
          fn(value);
        };
        const fail = (error) => finish(reject, error);
        const request = net.request({
          url: endpoint,
          method: 'GET',
          session: ses,
          redirect: 'manual',
          cache: 'no-store',
          useSessionCookies: false,
          headers: {
            Accept: 'application/json, text/plain;q=0.9, */*;q=0.1',
            'User-Agent': PROXY_TEST_USER_AGENT,
          },
        });
        activeRequest = request;
        request.on('login', (authInfo, callback) => {
          loginAttempts += 1;
          const authHost = String(authInfo?.host || '').replace(/^\[|\]$/g, '').toLowerCase();
          if (
            credentials
            && loginAttempts <= 2
            && authInfo?.isProxy
            && authHost === String(node.host).toLowerCase()
            && Number(authInfo.port) === Number(node.port)
          ) {
            callback(credentials.username || '', credentials.password || '');
          } else {
            callback();
          }
        });
        request.on('redirect', () => {
          fail(makeProxyTestError('探测服务返回了重定向，已阻止跟随。', 'PROXY_TEST_REDIRECT_BLOCKED'));
          try { request.abort(); } catch { /* ignore */ }
        });
        request.on('response', (response) => {
          const status = response.statusCode || 0;
          response.on('data', (chunk) => {
            size += chunk.length;
            if (size > PROXY_TEST_MAX_BODY_BYTES) {
              fail(makeProxyTestError('探测服务返回内容过大，已停止读取。', 'PROXY_TEST_RESPONSE_TOO_LARGE'));
              try { request.abort(); } catch { /* ignore */ }
              return;
            }
            chunks.push(chunk);
          });
          response.on('error', (error) => fail(error));
          response.on('end', () => {
            if (settled) return;
            if (status === 407) {
              fail(makeProxyTestError('代理认证失败：请检查用户名和密码（不会改用直连）。', 'PROXY_TEST_AUTH_FAILED'));
              return;
            }
            if (status >= 300 && status < 400) {
              fail(makeProxyTestError('探测服务返回了重定向，已阻止跟随。', 'PROXY_TEST_REDIRECT_BLOCKED'));
              return;
            }
            if (status !== 200) {
              fail(makeProxyTestError(`探测服务返回 HTTP ${status}。`, 'PROXY_TEST_HTTP_STATUS'));
              return;
            }
            const exitIp = parseIpEchoResponse(Buffer.concat(chunks).toString('utf8'));
            if (!exitIp) {
              fail(makeProxyTestError('探测服务返回了无法识别的出口 IP。', 'PROXY_TEST_BAD_RESPONSE'));
              return;
            }
            finish(resolve, {
              exitIp,
              latencyMs: Math.max(0, Date.now() - started),
            });
          });
        });
        request.on('error', (error) => fail(error));
        timer = setTimeout(() => {
          fail(makeProxyTestError(`测试超时（${Math.round(timeoutMs / 1000)} 秒）：请检查节点地址、端口与网络（不会改用直连）。`, 'PROXY_TEST_TIMEOUT'));
          try { request.abort(); } catch { /* ignore */ }
        }, timeoutMs);
        request.end();
      });
      return result;
    } finally {
      activeRequest = null;
    }
  } finally {
    await cleanup();
  }
}

async function handleProxyTestConnection(payload) {
  if (!PROXY_TEST_CONFIG.url) {
    return { ok: false, error: PROXY_TEST_CONFIG.error || 'IP 回显探测服务配置无效。' };
  }
  const raw = payload && typeof payload === 'object' ? payload : {};
  const rawAccountId = raw.accountId;
  let account = null;
  if (rawAccountId !== null && rawAccountId !== undefined && rawAccountId !== '') {
    const accountId = normalizeAccountId(rawAccountId);
    if (!accountId) return { ok: false, error: '账号标识无效。' };
    account = accountsStore?.find(accountId) || null;
    if (!account) return { ok: false, error: '账号不存在或已被删除。' };
  }
  const draftNode = raw.node && typeof raw.node === 'object' ? raw.node : {};
  const clearCredentials = raw.clearCredentials === true || draftNode.clearCredentials === true;
  let draft;
  try {
    draft = resolveProxyTestDraft({ draftNode, clearCredentials, existingAccount: account });
  } catch (error) {
    return {
      ok: false,
      error: sanitizeErrorText(error?.message || error, [draftNode.password, draftNode.username]),
    };
  }
  let credentials = draft.credentials;
  let reusedSavedAuth = false;
  if (draft.reuseSavedAuth) {
    if (!secretStore || !secretStore.has(account.id)) {
      return {
        ok: false,
        error: '该账号固定节点的已保存认证信息缺失（不会改用直连或无认证测试）。请重新填写代理认证或勾选清除认证。',
      };
    }
    try {
      credentials = await secretStore.get(account.id);
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
    if (!credentials) {
      return {
        ok: false,
        error: '该账号固定节点的已保存认证信息缺失（不会改用直连或无认证测试）。请重新填写代理认证或勾选清除认证。',
      };
    }
    reusedSavedAuth = true;
  }
  const authNote = reusedSavedAuth
    ? '已使用该账号已保存的代理认证（不回显）。'
    : draft.savedAuthSkipped
      ? '节点已变更，未复用该账号已保存的代理认证。'
      : null;
  let autoProtocol = null;
  let candidates = [];
  if (draft.network.mode === 'fixed' && draft.network.node?.protocol === AUTO_PROXY_PROTOCOL) {
    const target = targetFromUrl(PROXY_TEST_CONFIG.url, 'api64.ipify.org', 443);
    try {
      const detected = await resolveFastestProtocol({
        accountId: account?.id || '',
        node: draft.node,
        credentials,
        targetHost: target.host,
        targetPort: target.port,
      });
      autoProtocol = { cached: detected.cached };
      const working = (Array.isArray(detected.results) ? detected.results : [])
        .filter((item) => item && item.ok)
        .sort((a, b) => a.latencyMs - b.latencyMs);
      candidates = working.length
        ? working.map((item) => ({ protocol: item.protocol, latencyMs: item.latencyMs }))
        : [{ protocol: detected.protocol, latencyMs: detected.latencyMs }];
    } catch {
      // Transient probe failures must not block usage: fall back to HTTP and
      // let the actual Electron test request decide success/failure.
      autoProtocol = { cached: false, fallback: true };
      candidates = [{ protocol: 'http', latencyMs: null }];
    }
  } else {
    candidates = [{ protocol: draft.network?.node?.protocol, latencyMs: null }];
  }
  let lastError = null;
  for (const candidate of candidates) {
    const network = {
      mode: 'fixed',
      node: { ...draft.node, protocol: candidate.protocol },
    };
    let proxyConfig;
    try {
      proxyConfig = buildSessionProxyConfig(network, credentials);
    } catch (error) {
      lastError = error;
      continue;
    }
    try {
      const result = await runProxyTestRequest({
        proxyConfig,
        credentials,
        node: draft.node,
        endpoint: PROXY_TEST_CONFIG.url,
        timeoutMs: PROXY_TEST_TIMEOUT_MS,
      });
      return {
        ok: true,
        exitIp: result.exitIp,
        latencyMs: result.latencyMs,
        reusedSavedAuth,
        authNote,
        autoProtocol: autoProtocol ? {
          protocol: candidate.protocol,
          latencyMs: candidate.latencyMs,
          cached: Boolean(autoProtocol.cached),
          fallback: Boolean(autoProtocol.fallback),
        } : null,
      };
    } catch (error) {
      lastError = error;
    }
  }
  const message = lastError?.safeMessage || describeProxyTestFailure(lastError);
  return {
    ok: false,
    error: sanitizeErrorText(message, [credentials?.username, credentials?.password, draftNode.password, draftNode.username]),
    authNote,
  };
}

function attachAccountLoadErrorHandler(webContents, { account, network, node }) {
  let showingErrorPage = false;
  webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    if (showingErrorPage || (typeof validatedURL === 'string' && validatedURL.startsWith('data:text/html'))) return;
    const message = buildLoadErrorMessage({ code: errorCode, description: errorDescription, network, node });
    accountErrors.set(account.id, message);
    notifyAccountError(account.id, message);
    showingErrorPage = true;
    const html = buildAccountErrorPage({ alias: account.alias, error: message, network, node });
    try {
      const pending = webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch { /* ignore */ }
    try {
      const win = BrowserWindow.fromWebContents(webContents);
      win?.setTitle(`Muse · ${account.alias}（连接失败）`);
    } catch { /* ignore */ }
  });
}

function popupWebPreferences(partition, preloadArgs) {
  return {
    partition,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    preload: PRELOAD_CLOUD,
    additionalArguments: preloadArgs,
  };
}

function configureAccountPopup(child, { account, env, network, node, partition, preloadArgs }) {
  const childPreloadArgs = popupPreloadArgs(preloadArgs);
  trackCloudWebContents(child.webContents, account.id);
  if (preloadArgsAllowTaskApproval(childPreloadArgs)) taskApprovalAllowedWebContents.add(child.webContents);
  try {
    child.webContents.setUserAgent(env.userAgent);
  } catch { /* session UA already applies */ }
  attachAccountLoadErrorHandler(child.webContents, { account, network, node });
  child.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 980,
          height: 760,
          autoHideMenuBar: true,
          webPreferences: popupWebPreferences(partition, childPreloadArgs),
        },
      };
    }
    return { action: 'deny' };
  });
  child.webContents.on('did-create-window', (grandchild) => {
    configureAccountPopup(grandchild, { account, env, network, node, partition, preloadArgs: childPreloadArgs });
  });
}

async function openAccountWindowLocked(account, options = {}) {
  const background = options.background === true;
  const fresh = accountsStore?.find(account.id);
  if (!fresh) return { ok: false, reason: 'not_found', error: '账号不存在或已被删除。' };
  account = fresh;
  const signature = accountWindowSignature(account);
  const existing = cloudWindows.get(account.id);
  if (existing && !existing.isDestroyed() && cloudWindowSignatures.get(account.id) === signature && !accountErrors.has(account.id)) {
    if (background) return { ok: true, existing: true, window: existing };
    if (backgroundAutoApproveIds.has(account.id)) {
      // Promote the same hidden window/page/task without reloading it. Revoke
      // the background-only approval capability before it becomes visible.
      backgroundAutoApproveIds.delete(account.id);
      try { existing.webContents.send('muse:background-auto-approve', false); } catch { /* ignore */ }
    }
    existing.show();
    existing.focus();
    return { ok: true, existing: true, window: existing };
  }
  if (existing && !existing.isDestroyed()) {
    existing.destroy();
    cloudWindows.delete(account.id);
    cloudWindowSignatures.delete(account.id);
  }
  accountErrors.delete(account.id);
  const partition = accountPartition(account.id);
  const ses = session.fromPartition(partition);
  let prepared;
  try {
    prepared = await prepareAccountSession(account, ses);
  } catch (error) {
    const message = sanitizeErrorText(error?.message || error);
    accountErrors.set(account.id, message);
    notifyAccountError(account.id, message);
    return { ok: false, reason: 'open_failed', error: message };
  }
  const { env, network, node } = prepared;
  const preloadArgs = cloudPreloadArgs(env, account.id, background ? { taskApproval: false, background: true } : {});
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: `Muse · ${account.alias}`,
    autoHideMenuBar: true,
    show: !background,
    skipTaskbar: background,
    backgroundColor: '#ffffff',
    webPreferences: { ...popupWebPreferences(partition, preloadArgs), ...(background ? { backgroundThrottling: false } : {}) },
  });
  cloudWindows.set(account.id, win);
  if (background) backgroundAutoApproveIds.add(account.id);
  cloudWindowSignatures.set(account.id, signature);
  trackCloudWebContents(win.webContents, account.id);
  if (preloadArgsAllowTaskApproval(preloadArgs)) taskApprovalAllowedWebContents.add(win.webContents);
  try {
    win.webContents.setUserAgent(env.userAgent);
  } catch { /* session UA already applies */ }
  win.on('page-title-updated', (event) => event.preventDefault());
  win.on('show', () => {
    if (!background) return;
    backgroundAutoApproveIds.delete(account.id);
    try { win.webContents.send('muse:background-auto-approve', false); } catch { /* ignore */ }
  });
  win.webContents.on('did-finish-load', () => {
    if (!background) return;
    const allowed = backgroundAutoApproveIds.has(account.id)
      && !win.isVisible()
      && appSettings.museAutoApprove === true
      && appSettings.backgroundAutoApprove === true;
    try { win.webContents.send('muse:background-auto-approve', allowed); } catch { /* ignore */ }
  });
  win.on('closed', () => {
    if (cloudWindows.get(account.id) === win) {
      cloudWindows.delete(account.id);
      cloudWindowSignatures.delete(account.id);
      backgroundAutoApproveIds.delete(account.id);
      clearAccountPrompts(account.id);
      if (background && appSettings.museAutoApprove === true && appSettings.backgroundAutoApprove === true) scheduleBackgroundAutoApprove();
    }
  });
  attachAccountLoadErrorHandler(win.webContents, { account, network, node });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 980,
          height: 760,
          autoHideMenuBar: true,
          webPreferences: popupWebPreferences(partition, popupPreloadArgs(preloadArgs)),
        },
      };
    }
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => {
    configureAccountPopup(child, { account, env, network, node, partition, preloadArgs });
  });
  try {
    const pending = win.loadURL(CLOUD_URL);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (error) {
    const message = sanitizeErrorText(`无法加载云端页面：${error?.message || error}`);
    accountErrors.set(account.id, message);
    notifyAccountError(account.id, message);
  }
  return { ok: true, existing: false, window: win };
}

// Serialize opens per account. Without this, two simultaneous opens for the
// same account can both pass the cloudWindows check while awaiting
// prepareAccountSession and create two windows. The second caller waits for
// the first result, then focuses the existing window (same env signature).
function openAccountWindow(account, options = {}) {
  const id = account?.id;
  if (!id) return Promise.resolve({ ok: false, reason: 'not_found', error: '账号不存在或已被删除。' });
  const previous = openQueues.get(id) || Promise.resolve();
  const run = previous.catch(() => {}).then(() => openAccountWindowLocked(account, options));
  const tail = run.catch(() => {});
  openQueues.set(id, tail);
  void tail.finally(() => {
    if (openQueues.get(id) === tail) openQueues.delete(id);
  });
  return run;
}

function scheduleBackgroundAutoApprove(delay = 1500) {
  if (backgroundAutoApproveTimer) clearTimeout(backgroundAutoApproveTimer);
  backgroundAutoApproveTimer = setTimeout(() => {
    backgroundAutoApproveTimer = null;
    void ensureBackgroundAutoApproveWindows();
  }, delay);
  backgroundAutoApproveTimer.unref?.();
}

async function ensureBackgroundAutoApproveWindows() {
  if (appSettings.museAutoApprove !== true || appSettings.backgroundAutoApprove !== true) return;
  if (!accountsStore) return;
  for (const account of accountsStore.list()) {
    const existing = cloudWindows.get(account.id);
    if (existing && !existing.isDestroyed()) continue;
    try { await openAccountWindow(account, { background: true }); } catch { /* keep trying other accounts */ }
  }
}

function stopBackgroundAutoApproveWindows() {
  for (const id of [...backgroundAutoApproveIds]) {
    const win = cloudWindows.get(id);
    try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* ignore */ }
    backgroundAutoApproveIds.delete(id);
  }
}

async function sendCloudChatMessage(account, text) {
  return sendGroupMessageToAccount(account, text, { openAccountWindow });
}

function installProxyLoginHandler() {
  if (proxyLoginInstalled) return;
  proxyLoginInstalled = true;
  app.on('login', (event, webContents, _details, authInfo, callback) => {
    if (!authInfo?.isProxy) return;
    let auth = null;
    try {
      auth = webContents?.session ? proxyAuthBySession.get(webContents.session) : null;
    } catch {
      auth = null;
    }
    event.preventDefault();
    if (
      auth
      && String(auth.host).toLowerCase() === String(authInfo.host).toLowerCase()
      && Number(auth.port) === Number(authInfo.port)
    ) {
      callback(auth.username || '', auth.password || '');
    } else {
      callback();
    }
  });
}

// ---- account mutations -----------------------------------------------------

async function createConfiguredAccount(payload) {
  const input = payload && typeof payload === 'object' ? payload : { alias: payload };
  const id = randomUUID();
  const { settings, secretAction } = resolveEffectiveSettings(input, null, {
    accountId: id,
    providerId: 'muse',
    hasStoredSecret: false,
  });
  if (secretAction.type === 'set') {
    try {
      await secretStore.set(id, secretAction.credentials);
    } catch (error) {
      throw new Error(sanitizeErrorText(error?.message || error));
    }
  }
  let account;
  try {
    account = accountsStore.add(input.alias, settings, { id });
  } catch (error) {
    try { await secretStore.remove(id); } catch { /* ignore */ }
    throw error;
  }
  const opened = await openAccountWindow(account);
  if (!opened.ok) {
    try { accountsStore.remove(id); } catch { /* ignore */ }
    try { await secretStore.remove(id); } catch { /* ignore */ }
    accountErrors.delete(id);
    notifyAccountsChanged();
    return { ok: false, error: opened.error || '无法打开账号窗口' };
  }
  return { ok: true, account: decorateAccount(account) };
}

async function updateConfiguredAccount(id, config) {
  const key = normalizeAccountId(id);
  const existing = key ? accountsStore.find(key) : null;
  if (!existing) return { ok: false, error: '账号不存在或已被删除。' };
  const prevSecretRaw = secretStore.rawEntry(key);
  const { settings, secretAction } = resolveEffectiveSettings(config, existing, {
    accountId: key,
    providerId: 'muse',
    hasStoredSecret: secretStore.has(key),
  });
  if (secretAction.type === 'set') {
    try {
      await secretStore.set(key, secretAction.credentials);
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  }
  let updated;
  try {
    updated = accountsStore.updateSettings(key, settings);
  } catch (error) {
    if (secretAction.type === 'set') {
      try { secretStore.restoreEntry(key, prevSecretRaw); } catch { /* ignore */ }
    }
    return { ok: false, error: sanitizeErrorText(error?.message || error) };
  }
  if (secretAction.type === 'clear') {
    try { await secretStore.remove(key); } catch { /* stale encrypted entry is never used once hasAuth=false */ }
  }
  accountErrors.delete(key);
  notifyAccountsChanged();
  return { ok: true, account: decorateAccount(updated) };
}

// ---- IPC -------------------------------------------------------------------

function isTrustedCampusSender(event) {
  try {
    const url = event.senderFrame?.url || '';
    return Boolean(campusHostOrigin) && url.startsWith(campusHostOrigin);
  } catch {
    return false;
  }
}

function isAccountsMainFrameSender(event) {
  try {
    if (!accountsWindow || accountsWindow.isDestroyed()) return false;
    if (!event || event.sender !== accountsWindow.webContents) return false;
    if (!event.senderFrame || event.senderFrame !== accountsWindow.webContents.mainFrame) return false;
    const url = String(event.senderFrame.url || '');
    return url.startsWith('file://') && /\/accounts\.html(?:[?#].*)?$/.test(url);
  } catch {
    return false;
  }
}

function isTrustedSettingsSender(event) {
  try {
    if (!settingsWindow || settingsWindow.isDestroyed()) return false;
    if (!event || event.sender !== settingsWindow.webContents) return false;
    if (!event.senderFrame || event.senderFrame !== settingsWindow.webContents.mainFrame) return false;
    const url = String(event.senderFrame.url || '');
    return url.startsWith('file://') && /\/settings\.html(?:[?#].*)?$/.test(url);
  } catch {
    return false;
  }
}

function isTrustedUiPrefsSender(event) {
  try {
    if (!event || !event.sender) return false;
    // The preload reads prefs synchronously at document start, before the
    // frame URL may be available; the three shell windows are trusted by identity.
    if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) return true;
    if (accountsWindow && !accountsWindow.isDestroyed() && event.sender === accountsWindow.webContents) return true;
    if (settingsWindow && !settingsWindow.isDestroyed() && event.sender === settingsWindow.webContents) return true;
    return isTrustedCampusSender(event) || isAccountsMainFrameSender(event) || isTrustedSettingsSender(event);
  } catch {
    return false;
  }
}

function updateUiPrefs(patch) {
  const before = uiPrefsPayload();
  const next = { ...before };
  if (patch && typeof patch === 'object') {
    if (Object.prototype.hasOwnProperty.call(patch, 'language')) next.language = normalizeUiLanguage(patch.language);
    if (Object.prototype.hasOwnProperty.call(patch, 'theme')) next.theme = normalizeUiTheme(patch.theme);
  }
  appSettings = { ...appSettings, language: next.language, theme: next.theme };
  saveAppSettings();
  applyNativeUiTheme();
  return { before, prefs: uiPrefsPayload() };
}

function registerIpc() {
  telegramNotifier = createTelegramNotifier({
    tokenStore: new TelegramTokenStore(
      path.join(app.getPath('userData'), 'telegram-bot-token.json'),
      safeStorage,
    ),
    proxyAuthStore: telegramProxyAuthStore,
    getSettings: () => appSettings,
    saveSettings: () => saveAppSettings(),
    getProxyMigrationState: () => ({
      pending: telegramProxyMigrationPending,
      error: telegramProxyMigrationError,
    }),
    transport: createElectronTelegramTransport({ net, session, randomUUID }),
    onChoosePrompt: (payload) => choosePendingPrompt(payload),
    getCampusUrl: () => (campusHostOrigin ? `${campusHostOrigin}/campus-prompts.html` : ''),
  });
  void telegramNotifier.ensurePolling();

  const taskApproval = createTaskDeliveryApproval({
    app,
    accountsStore,
    webContentsAccount,
    broadcastToAccount: sendToAccountWebContents,
    isTrustedSettingsSender,
    isTaskApprovalAllowed: (wc) => Boolean(wc && taskApprovalAllowedWebContents.has(wc)),
  });
  taskApproval.register(ipcMain);

  // Campus window -> desktop
  ipcMain.handle('campus:operator-token', (event) => {
    if (!isTrustedCampusSender(event)) return null;
    return adminToken;
  });
  ipcMain.handle('campus:open-accounts', (event) => {
    if (!isTrustedCampusSender(event)) return false;
    openAccountsWindow();
    return true;
  });
  ipcMain.handle('campus:open-settings', (event) => {
    if (!isTrustedCampusSender(event)) return false;
    openSettingsWindow();
    return true;
  });
  ipcMain.handle('campus:open-cloud-chat', async (event, payload) => {
    if (!isTrustedCampusSender(event)) return { ok: false, reason: 'untrusted_caller' };
    const providerId = String(payload?.providerId ?? '');
    const accountUuid = normalizeAccountId(payload?.accountUuid);
    if (providerId !== 'muse' || !accountUuid) return { ok: false, reason: 'invalid_binding' };
    const account = accountsStore?.find(accountUuid);
    if (!account) return { ok: false, reason: 'account_not_found' };
    const opened = await openAccountWindow(account);
    if (!opened.ok) {
      return { ok: false, reason: 'open_failed', error: opened.error || '无法打开账号窗口' };
    }
    return { ok: true, accountId: account.id, alias: account.alias };
  });

  // Shared account station admin / local borrow bridge. Only the trusted
  // campus renderer may call these; all tokens and proxy secrets stay in the
  // main process and are never returned except one-time station/member tokens.
  const stationDenied = (event) => {
    if (!isTrustedCampusSender(event)) return { ok: false, error: 'untrusted_caller' };
    if (!stationService) return { ok: false, error: '共享账号站控制面未启动。' };
    return null;
  };
  const stationFailure = (error) => ({
    ok: false,
    error: sanitizeErrorText(error?.message || error, [accountStationOrigin]),
  });
  const stationHandler = (channel, handler) => {
    ipcMain.handle(channel, async (event, ...args) => {
      const denied = stationDenied(event);
      if (denied) return denied;
      try {
        return await handler(event, ...args);
      } catch (error) {
        return stationFailure(error);
      }
    });
  };
  stationHandler('station:overview', () => stationService.overview());
  stationHandler('station:create', (_event, payload) => stationService.createStation(
    payload && typeof payload === 'object' ? payload : {},
  ));
  stationHandler('station:update', (_event, payload) => stationService.updateStation(
    String(payload?.id || ''),
    payload?.patch && typeof payload.patch === 'object' ? payload.patch : {},
  ));
  stationHandler('station:rotate-token', (_event, id) => stationService.rotateStationToken(String(id || '')));
  stationHandler('station:restart-runner', (_event, id) => stationService.restartRunner(String(id || '')));
  stationHandler('station:create-member', (_event, name) => stationService.createMember(String(name || '')));
  stationHandler('station:update-member', (_event, payload) => stationService.updateMember(
    String(payload?.id || ''),
    payload?.patch && typeof payload.patch === 'object' ? payload.patch : {},
  ));
  stationHandler('station:force-release', (_event, leaseId) => stationService.forceRelease(String(leaseId || '')));
  stationHandler('station:borrow-status', () => stationService.borrowStatus());
  stationHandler('station:borrow', (_event, payload) => stationService.borrow(
    payload && typeof payload === 'object' ? payload : {},
  ));
  stationHandler('station:renew', (_event, leaseId) => stationService.renew(String(leaseId || '')));
  stationHandler('station:release', (_event, leaseId) => stationService.release(String(leaseId || '')));

  // Accounts manager window
  ipcMain.handle('accounts:list', () => {
    const host = campusHostOrigin;
    return {
      accounts: accountsStore ? accountsStore.list().map(decorateAccount) : [],
      campusUrl: host ? `${host}/campus-overview.html` : '',
      options: {
        timezones: TIMEZONE_PRESETS,
        locales: LOCALE_OPTIONS,
        screens: SCREEN_PRESETS,
        protocols: PROXY_PROTOCOL_CHOICES,
        proxyTest: {
          endpoint: PROXY_TEST_CONFIG.url,
          label: PROXY_TEST_CONFIG.label,
          error: PROXY_TEST_CONFIG.error,
          timeoutMs: PROXY_TEST_TIMEOUT_MS,
        },
      },
    };
  });
  ipcMain.handle('accounts:parse-proxy-node', (event, raw) => {
    if (!isAccountsMainFrameSender(event)) {
      return { ok: false, error: '仅允许从账号管理窗口粘贴/识别节点地址。' };
    }
    try {
      return { ok: true, result: parseProxyNodePaste(raw) };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error, [String(raw ?? '')]) };
    }
  });
  ipcMain.handle('accounts:test-connection', async (event, payload) => {
    if (!isAccountsMainFrameSender(event)) {
      return { ok: false, error: '仅允许从账号管理窗口发起连接测试。' };
    }
    try {
      return await handleProxyTestConnection(payload);
    } catch (error) {
      return {
        ok: false,
        error: sanitizeErrorText(error?.message || error, [payload?.node?.password, payload?.node?.username]),
      };
    }
  });
  ipcMain.handle('accounts:create', async (_event, payload) => {
    try {
      return await createConfiguredAccount(payload);
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('accounts:add', async (_event, payload) => {
    const result = await createConfiguredAccount(payload);
    if (!result.ok) throw new Error(result.error);
    return result.account;
  });
  ipcMain.handle('accounts:update-settings', async (_event, id, config) => {
    try {
      return await updateConfiguredAccount(id, config);
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('accounts:rename', (_event, id, alias) => {
    const account = accountsStore.rename(id, alias);
    notifyAccountsChanged();
    return account;
  });
  ipcMain.handle('accounts:move', (_event, id, move) => {
    try {
      accountsStore.move(id, move);
      notifyAccountsChanged();
      return { ok: true, accounts: accountsStore.list().map(decorateAccount) };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('accounts:remove', async (_event, id) => {
    const account = accountsStore.find(id);
    if (!account) return { ok: false, reason: 'not_found' };
    const choice = await dialog.showMessageBox(focusedWindowForDialog(), {
      type: 'warning',
      buttons: ['取消', '删除账号'],
      defaultId: 0,
      cancelId: 0,
      title: '删除 Muse 账号',
      message: `删除账号「${account.alias}」？`,
      detail: '将关闭该账号的云端窗口、清除它在本机的独立 Chromium 会话数据（Cookie / 存储）以及加密保存的代理认证信息。Muse 云端账号本身不受影响。',
    });
    if (choice.response !== 1) return { ok: false, reason: 'cancelled' };
    const win = cloudWindows.get(account.id);
    if (win && !win.isDestroyed()) win.destroy();
    cloudWindows.delete(account.id);
    cloudWindowSignatures.delete(account.id);
    accountErrors.delete(account.id);
    try {
      const ses = session.fromPartition(accountPartition(account.id));
      await ses.clearStorageData();
      await ses.clearCache();
    } catch { /* best effort */ }
    try { await secretStore?.remove(account.id); } catch { /* best effort */ }
    accountsStore.remove(account.id);
    try { taskApproval.removeAccount(account.id); } catch { /* best effort */ }
    notifyAccountsChanged();
    return { ok: true };
  });
  ipcMain.handle('accounts:open', async (_event, id) => {
    const account = accountsStore.find(id);
    if (!account) return { ok: false, reason: 'not_found' };
    const opened = await openAccountWindow(account);
    return opened.ok ? { ok: true } : { ok: false, reason: 'open_failed', error: opened.error };
  });
  ipcMain.handle('accounts:runtime-status', () => accountsStore.list().map((account) => {
    const win = cloudWindows.get(account.id);
    const open = Boolean(win && !win.isDestroyed());
    return {
      accountId: account.id,
      open,
      windowId: open ? win.id : null,
      settingsRevision: account.settingsRevision,
      lastError: accountErrors.get(account.id) || null,
    };
  }));
  ipcMain.handle('accounts:open-campus', () => {
    restoreMainWindow();
    return true;
  });

  // Settings window
  ipcMain.handle('settings:info', () => settingsInfo());

  // Shared UI preferences (language + day/night theme) for the campus window,
  // account manager and settings window. Synchronous read lets preloads expose
  // the saved values before the first paint (no theme/language flash).
  ipcMain.on('ui:get-prefs-sync', (event) => {
    event.returnValue = isTrustedUiPrefsSender(event) ? uiPrefsPayload() : { ...UI_DEFAULTS };
  });
  ipcMain.handle('ui:get-prefs', (event) => (
    isTrustedUiPrefsSender(event) ? uiPrefsPayload() : { ...UI_DEFAULTS }
  ));
  ipcMain.handle('ui:set-prefs', (event, patch) => {
    if (!isTrustedUiPrefsSender(event)) return { ok: false, error: 'untrusted_caller' };
    try {
      const { before, prefs } = updateUiPrefs(patch);
      if (prefs.language !== before.language) applyUiLanguageToNativeMenus();
      broadcastUiPrefs(event.sender?.id);
      return { ok: true, prefs };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('settings:open-data-dir', async () => {
    const error = await shell.openPath(app.getPath('userData'));
    return { ok: !error, error: error || undefined };
  });
  ipcMain.handle('settings:open-campus-browser', () => {
    if (!campusHostOrigin) return { ok: false, reason: 'not_ready' };
    void shell.openExternal(`${campusHostOrigin}/campus-overview.html`);
    return { ok: true };
  });
  ipcMain.handle('settings:set-auto-approve', (_event, enabled) => {
    try {
      appSettings = { ...appSettings, museAutoApprove: enabled === true };
      saveAppSettings();
      broadcastAutoApproveSetting();
      broadcastBackgroundAutoApproveSetting();
      if (appSettings.museAutoApprove && appSettings.backgroundAutoApprove) scheduleBackgroundAutoApprove();
      else stopBackgroundAutoApproveWindows();
      return { ok: true, museAutoApprove: appSettings.museAutoApprove === true };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('telegram:get-state', (event) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller' };
    try {
      return { ok: true, state: telegramNotifier.getPublicState() };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('telegram:save', async (event, draft) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller' };
    const hadPendingMigration = telegramProxyMigrationPending;
    const previousMigrationError = telegramProxyMigrationError;
    const hasProxyInput = Boolean(draft && typeof draft === 'object' && Object.prototype.hasOwnProperty.call(draft, 'proxyUrl'));
    try {
      if (hadPendingMigration && hasProxyInput) {
        telegramProxyMigrationPending = false;
        telegramProxyMigrationError = '';
      }
      await telegramNotifier.saveConfig(draft);
      void telegramNotifier.sync(buildPendingPromptList());
      void telegramNotifier.ensurePolling();
      return { ok: true, state: telegramNotifier.getPublicState() };
    } catch (error) {
      if (hadPendingMigration && hasProxyInput) {
        telegramProxyMigrationPending = true;
        telegramProxyMigrationError = previousMigrationError;
      }
      return {
        ok: false,
        error: sanitizeErrorText(error?.message || error, [draft?.botToken, draft?.proxyUrl]),
      };
    }
  });
  ipcMain.handle('telegram:test', async (event, draft) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller' };
    try {
      await telegramNotifier.test(draft);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: sanitizeErrorText(error?.message || error, [draft?.botToken, draft?.proxyUrl]),
      };
    }
  });
  ipcMain.handle('settings:choose-download-dir', async (event) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller' };
    try {
      const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
      if (result.canceled || !result.filePaths?.[0]) return { ok: false, canceled: true };
      const downloadDir = path.resolve(result.filePaths[0]);
      fs.mkdirSync(downloadDir, { recursive: true });
      appSettings = { ...appSettings, downloadDir };
      saveAppSettings();
      return { ok: true, downloadDir };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('settings:set-download-dir', (event, dir) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller' };
    try {
      const downloadDir = String(dir || '').trim() ? path.resolve(String(dir).trim()) : '';
      if (downloadDir) fs.mkdirSync(downloadDir, { recursive: true });
      appSettings = { ...appSettings, downloadDir };
      saveAppSettings();
      return { ok: true, downloadDir: resolvedDownloadDir() };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('settings:open-download-dir', async (event) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller' };
    try {
      const dir = resolvedDownloadDir();
      fs.mkdirSync(dir, { recursive: true });
      const error = await shell.openPath(dir);
      return { ok: !error, error: error || undefined };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('settings:set-background-auto-approve', (event, enabled) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller' };
    try {
      appSettings = { ...appSettings, backgroundAutoApprove: enabled === true };
      saveAppSettings();
      broadcastBackgroundAutoApproveSetting();
      if (appSettings.museAutoApprove && appSettings.backgroundAutoApprove) scheduleBackgroundAutoApprove();
      else stopBackgroundAutoApproveWindows();
      return { ok: true, backgroundAutoApprove: appSettings.backgroundAutoApprove === true };
    } catch (error) {
      return { ok: false, error: sanitizeErrorText(error?.message || error) };
    }
  });
  ipcMain.handle('settings:list-accounts', (event) => {
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller', accounts: [] };
    try {
      return { ok: true, accounts: (accountsStore?.list() || []).map((a) => ({ id: a.id, alias: a.alias })) };
    } catch (error) { return { ok: false, error: sanitizeErrorText(error?.message || error), accounts: [] }; }
  });
  ipcMain.handle('settings:send-group-message', async (event, payload) => {
    const emptySummary = { confirmed: 0, attempted: 0, failed: 0, total: 0, ok: false };
    if (!isTrustedSettingsSender(event)) return { ok: false, error: 'untrusted_caller', results: [], summary: emptySummary };
    try {
      const ids = dedupeGroupAccountIds(payload?.accountIds);
      const text = String(payload?.text || '').trim();
      if (!text) return { ok: false, error: 'message required', results: [], summary: emptySummary };
      if (text.length > 4000) return { ok: false, error: 'message too long', results: [], summary: emptySummary };
      if (!ids.length) return { ok: false, error: 'no_accounts', results: [], summary: emptySummary };
      const results = [];
      for (const id of ids) {
        const account = accountsStore?.find(id);
        if (!account) { results.push({ id, ok: false, status: 'failed', error: 'not_found' }); continue; }
        const result = await sendCloudChatMessage(account, text);
        results.push({ id, alias: account.alias, ...result });
      }
      const summary = summarizeGroupSendResults(results);
      return { ok: summary.ok, results, summary };
    } catch (error) {
      return {
        ok: false,
        error: sanitizeErrorText(error?.message || error),
        results: [],
        summary: emptySummary,
      };
    }
  });

  // Application updates: settings main window only; the service never
  // auto-checks, auto-downloads or auto-installs.
  registerUpdateIpc({
    ipcMain,
    service: updaterService,
    isTrustedSender: isTrustedSettingsSender,
  });

  // Pending Muse prompts (choices / approvals) reported by cloud-window preloads
  ipcMain.on('muse:prompts-state', (event, payload) => {
    const accountId = webContentsAccount.get(event.sender?.id);
    if (!accountId) return;
    const accepted = promptCenter.acceptSnapshot({ accountId, senderId: event.sender.id, payload });
    if (accepted.accepted && accepted.changed) notifyPromptsChanged();
  });
  ipcMain.handle('prompts:list', () => buildPendingPromptList());
  ipcMain.handle('prompts:list-dismissed', (event) => (
    isTrustedCampusSender(event) ? buildDismissedPromptList() : []
  ));
  ipcMain.handle('prompts:choose', async (_event, payload) => choosePendingPrompt(payload));
  ipcMain.handle('prompts:dismiss', (event, payload) => (
    isTrustedCampusSender(event) ? dismissPendingPromptLocally(payload) : { ok: false, error: 'untrusted_caller' }
  ));
  ipcMain.handle('prompts:restore', (event, payload) => (
    isTrustedCampusSender(event) ? restorePendingPromptLocally(payload) : { ok: false, error: 'untrusted_caller' }
  ));
  ipcMain.handle('prompts:refresh', async (event) => (
    isTrustedCampusSender(event) ? refreshPendingPromptsFromPages() : { ok: false, error: 'untrusted_caller', refreshed: 0, failed: 1, list: [], dismissed: [] }
  ));
  ipcMain.handle('prompts:focus', async (_event, accountId) => {
    const id = normalizeAccountId(accountId);
    const account = id && accountsStore ? accountsStore.find(id) : null;
    if (!account) return { ok: false, error: '账号不存在或已被删除。' };
    const opened = await openAccountWindow(account);
    return opened.ok ? { ok: true } : { ok: false, error: opened.error || '无法打开账号窗口' };
  });
  // Read-only workstation cloud sync. The IPC handler validates the trusted
  // local campus page and account UUID; message text never goes over HTTP.
  registerCloudAssistantIpc({
    ipcMain,
    accountsStore,
    cloudWindows,
    getMainWindow: () => mainWindow,
    getCampusOrigin: () => campusHostOrigin,
    createHiddenReadOnlyCloudWindow: (account) => createHiddenReadOnlyCloudWindow(account, {
      BrowserWindow,
      session,
      prepareAccountSession,
      popupWebPreferences,
      cloudPreloadArgs,
      accountPartition,
      cloudUrl: CLOUD_URL,
    }),
  });
}

// ---- app lifecycle ---------------------------------------------------------

function buildMenu() {
  const labels = uiMenuLabels();
  const template = [
    {
      label: labels.file,
      submenu: [
        { label: labels.openCampus, accelerator: 'CmdOrCtrl+1', click: () => restoreMainWindow() },
        { label: labels.accounts, accelerator: 'CmdOrCtrl+2', click: () => openAccountsWindow() },
        { label: labels.settings, accelerator: 'CmdOrCtrl+,', click: () => openSettingsWindow() },
        { type: 'separator' },
        { label: labels.quit, role: 'quit' },
      ],
    },
    {
      label: labels.view,
      submenu: [
        { label: labels.reload, accelerator: 'CmdOrCtrl+R', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); } },
        { type: 'separator' },
        { label: labels.devtools, role: 'toggleDevTools' },
        { label: labels.fullscreen, role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function trayLabels() {
  return appSettings.language === 'en'
    ? {
      restore: 'Open Campus',
      accounts: 'Account Manager',
      quit: 'Quit',
      hint: 'Minimized to the system tray. Click the tray icon, or open the desktop shortcut again, to restore.',
    }
    : {
      restore: '打开园区',
      accounts: '账号管理',
      quit: '退出',
      hint: '已最小化到系统托盘。点击托盘图标，或再次打开桌面快捷方式即可恢复。',
    };
}

function applyUiLanguageToNativeMenus() {
  try { buildMenu(); } catch { /* ignore */ }
  try { trayController?.updateLabels?.(trayLabels()); } catch { /* ignore */ }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    restoreMainWindow();
  });
  app.whenReady().then(async () => {
    loadAppSettings();
    try {
      telegramProxyAuthStore = new TelegramProxyAuthStore(
        path.join(app.getPath('userData'), 'telegram-proxy-auth.json'),
        safeStorage,
      );
      const migration = await migrateLegacyTelegramProxy({
        settings: appSettings,
        proxyAuthStore: telegramProxyAuthStore,
        saveSettings: () => saveAppSettings(),
      });
      telegramProxyMigrationPending = migration.pending === true;
      telegramProxyMigrationError = migration.error || '';
    } catch {
      telegramProxyMigrationPending = true;
      telegramProxyMigrationError = 'Telegram 代理凭据迁移失败（不会以明文保存）。请检查系统凭据服务后重启。';
    }
    applyNativeUiTheme();
    try {
      await startCampusChain();
    } catch (error) {
      console.error('[desktop] failed to start campus chain:', error);
      dialog.showErrorBox('Muse Creative Campus', `无法启动本地园区服务：${error?.message || error}`);
      app.quit();
      return;
    }
    installProxyLoginHandler();
    updaterService = createUpdateService({
      autoUpdater,
      app,
      platform: process.platform,
      isPackaged: app.isPackaged,
      env: process.env,
      execPath: process.execPath,
      productName: 'Muse Creative Campus',
      onStateChange: (state) => {
        if (settingsWindow && !settingsWindow.isDestroyed()) {
          try { settingsWindow.webContents.send('updates:changed', state); } catch { /* ignore */ }
        }
      },
    });
    updaterService.initialize();
    registerIpc();
    buildMenu();
    trayController = createTrayController({
      Tray,
      Menu,
      labels: trayLabels(),
      onRestore: () => restoreMainWindow(),
      onOpenAccounts: () => openAccountsWindow(),
      onQuit: () => app.quit(),
    });
    createMainWindow();
    if (appSettings.museAutoApprove && appSettings.backgroundAutoApprove) scheduleBackgroundAutoApprove(2000);
    app.on('activate', () => {
      restoreMainWindow();
    });
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  app.on('before-quit', () => {
    try { telegramNotifier?.dispose?.(); } catch { /* ignore */ }
    stopCampusChain();
  });
  app.on('will-quit', () => {
    trayController?.destroy();
    trayController = null;
  });
}
