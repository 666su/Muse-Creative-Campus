// Muse Creative Campus — Electron (Chromium) desktop shell.
//
// Rebuilt from scratch as the new desktop app:
//   - main window: 3D 园区 (campus overview served by the local campus host)
//   - account manager window: add / open / rename / remove Muse accounts
//   - every Muse account gets its own Chromium session partition
//     (persist:muse-<accountUuid>) and its own cloud chat window (muse.ai)
//   - clicking a member's "打开云端 Muse 对话页" in the campus page calls
//     window.campusDesktop.openCloudChat() -> switches to that account window.
//
// The old 叠号 features (通讯录/代理池/笔记本/特别感谢/更新/登录/团队分组/协议
// 抓包/浏览器插件/本地 MCP 等) are intentionally NOT part of this shell.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer } from '../campus/backend/src/app.js';
import { createCampusHost } from '../campus/host/server.mjs';
import { seedDemoDatabase } from '../scripts/seed-campus-org-demo.mjs';
import { AccountStore, normalizeAccountId } from './accounts-store.mjs';

const require = createRequire(import.meta.url);
const electron = require('electron');
const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = electron;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');
const CLOUD_URL = 'https://muse.ai/';

// Tests / portable runs may point the app at an isolated data directory.
if (process.env.MUSE_CAMPUS_DESKTOP_USERDATA) {
  app.setPath('userData', path.resolve(process.env.MUSE_CAMPUS_DESKTOP_USERDATA));
}

let mainWindow = null;
let accountsWindow = null;
let settingsWindow = null;
const cloudWindows = new Map(); // accountId -> BrowserWindow
let accountsStore = null;
let adminToken = '';
let campusHostOrigin = '';
let backendServer = null;
let hostServer = null;
const uaPatched = new Set();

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
  const dataRoot = path.join(userData, 'campus-data');
  fs.mkdirSync(dataRoot, { recursive: true });
  const officeDb = path.join(dataRoot, 'campus', 'office.sqlite3');
  if (!fs.existsSync(officeDb)) {
    try {
      seedDemoDatabase({ dbPath: officeDb, total: 100 });
    } catch (error) {
      console.error('[desktop] demo seed failed:', error?.message || error);
    }
  }
  adminToken = readOrCreateAdminToken(userData);
  backendServer = createServer({
    adminToken,
    dataDir: dataRoot,
    officeDbPath: officeDb,
    officeSource: 'demo',
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    logRequests: false,
  });
  const backendPort = await listenFirstFree(backendServer, 47961);
  hostServer = createCampusHost({
    frontendDir: path.join(APP_ROOT, 'campus', 'frontend'),
    publicDir: path.join(APP_ROOT, 'public'),
    backendUrl: `http://127.0.0.1:${backendPort}`,
    stationUrl: 'http://127.0.0.1:47820',
  });
  const hostPort = await listenFirstFree(hostServer, 47962);
  campusHostOrigin = `http://127.0.0.1:${hostPort}`;
  console.log(`[desktop] campus host: ${campusHostOrigin}`);
}

function stopCampusChain() {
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
    backgroundColor: '#0f1720',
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
  void mainWindow.loadURL(`${campusHostOrigin}/campus-overview.html`);
}

function openAccountsWindow() {
  if (accountsWindow && !accountsWindow.isDestroyed()) {
    accountsWindow.show();
    accountsWindow.focus();
    return accountsWindow;
  }
  accountsWindow = new BrowserWindow({
    width: 780,
    height: 640,
    minWidth: 620,
    minHeight: 480,
    title: '账号管理 · Muse Creative Campus',
    backgroundColor: '#0f1720',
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
    backgroundColor: '#0f1720',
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
  };
}

function accountPartition(accountId) {
  return `persist:muse-${accountId}`;
}

function openAccountWindow(account) {
  const existing = cloudWindows.get(account.id);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return existing;
  }
  const partition = accountPartition(account.id);
  const ses = session.fromPartition(partition);
  if (!uaPatched.has(partition)) {
    // Present a plain Chrome UA (strip Electron/app tokens) so the Muse cloud
    // page sees the normal Chromium browser it actually is.
    const ua = ses.getUserAgent()
      .replace(/\sElectron\/[\d.]+/g, '')
      .replace(/\smuse-creative-campus\/[\d.]+/gi, '');
    ses.setUserAgent(ua);
    uaPatched.add(partition);
  }
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: `Muse · ${account.alias}`,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setUserAgent(ses.getUserAgent());
  cloudWindows.set(account.id, win);
  win.on('page-title-updated', (event) => event.preventDefault());
  win.on('closed', () => {
    if (cloudWindows.get(account.id) === win) cloudWindows.delete(account.id);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 980,
          height: 760,
          autoHideMenuBar: true,
          webPreferences: {
            partition,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    return { action: 'deny' };
  });
  void win.loadURL(CLOUD_URL);
  return win;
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

function registerIpc() {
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
  ipcMain.handle('campus:open-cloud-chat', (event, payload) => {
    if (!isTrustedCampusSender(event)) return { ok: false, reason: 'untrusted_caller' };
    const providerId = String(payload?.providerId ?? '');
    const accountUuid = normalizeAccountId(payload?.accountUuid);
    if (providerId !== 'muse' || !accountUuid) return { ok: false, reason: 'invalid_binding' };
    const account = accountsStore?.find(accountUuid);
    if (!account) return { ok: false, reason: 'account_not_found' };
    openAccountWindow(account);
    return { ok: true, accountId: account.id, alias: account.alias };
  });

  // Accounts manager window
  ipcMain.handle('accounts:list', () => {
    const host = campusHostOrigin;
    return {
      accounts: accountsStore ? accountsStore.list() : [],
      campusUrl: host ? `${host}/campus-overview.html` : '',
    };
  });
  ipcMain.handle('accounts:add', (_event, alias) => {
    const account = accountsStore.add(alias);
    openAccountWindow(account);
    notifyAccountsChanged();
    return account;
  });
  ipcMain.handle('accounts:rename', (_event, id, alias) => {
    const account = accountsStore.rename(id, alias);
    notifyAccountsChanged();
    return account;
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
      detail: '将关闭该账号的云端窗口并清除它在本机的独立 Chromium 会话数据（Cookie / 存储）。Muse 云端账号本身不受影响。',
    });
    if (choice.response !== 1) return { ok: false, reason: 'cancelled' };
    const win = cloudWindows.get(account.id);
    if (win && !win.isDestroyed()) win.destroy();
    cloudWindows.delete(account.id);
    try {
      const ses = session.fromPartition(accountPartition(account.id));
      await ses.clearStorageData();
      await ses.clearCache();
    } catch { /* best effort */ }
    accountsStore.remove(account.id);
    notifyAccountsChanged();
    return { ok: true };
  });
  ipcMain.handle('accounts:open', (_event, id) => {
    const account = accountsStore.find(id);
    if (!account) return { ok: false, reason: 'not_found' };
    openAccountWindow(account);
    return { ok: true };
  });
  ipcMain.handle('accounts:open-campus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
    return true;
  });

  // Settings window
  ipcMain.handle('settings:info', () => settingsInfo());
  ipcMain.handle('settings:open-data-dir', async () => {
    const error = await shell.openPath(app.getPath('userData'));
    return { ok: !error, error: error || undefined };
  });
  ipcMain.handle('settings:open-campus-browser', () => {
    if (!campusHostOrigin) return { ok: false, reason: 'not_ready' };
    void shell.openExternal(`${campusHostOrigin}/campus-overview.html`);
    return { ok: true };
  });
}

// ---- app lifecycle ---------------------------------------------------------

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开 3D 园区', accelerator: 'CmdOrCtrl+1', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } } },
        { label: '账号管理', accelerator: 'CmdOrCtrl+2', click: () => openAccountsWindow() },
        { label: '设置', accelerator: 'CmdOrCtrl+,', click: () => openSettingsWindow() },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载园区', accelerator: 'CmdOrCtrl+R', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); } },
        { type: 'separator' },
        { label: '切换开发者工具', role: 'toggleDevTools' },
        { label: '全屏', role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.whenReady().then(async () => {
    try {
      await startCampusChain();
    } catch (error) {
      console.error('[desktop] failed to start campus chain:', error);
      dialog.showErrorBox('Muse Creative Campus', `无法启动本地园区服务：${error?.message || error}`);
      app.quit();
      return;
    }
    registerIpc();
    buildMenu();
    createMainWindow();
    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) createMainWindow();
    });
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  app.on('before-quit', () => {
    stopCampusChain();
  });
}
