#!/usr/bin/env node
// Real Electron E2E for the desktop tray: minimize-to-tray, restore via tray
// click/menu, single-instance shortcut restore, explicit quit, close-button
// convention, tray failure fallback, and the packaged app.asar icon path.
//
//   node desktop/tests/tray-e2e.mjs
//
// Safety: synthetic accounts only, local mock cloud target, isolated userData
// under the OS temp directory, and an isolated copy of the app/Electron runtime
// on the local disk (running Electron directly from aDrive crashes). It never
// touches the installed app, real AppData, real Muse accounts/logins, or the
// old 叠号 data directory. CDP/inspector ports are ephemeral loopback ports.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPackage, listPackage } from '@electron/asar';
import { connect } from '../../campus/frontend/test/cdp-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_DIR = process.env.MUSE_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-desktop-env-test');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const RUN_ID = `${Date.now()}-${process.pid}`;
const APP_DIR = path.join(BASE_DIR, `app-tray-${RUN_ID}`);
const APP_NO_ICON = path.join(BASE_DIR, `app-tray-no-icon-${RUN_ID}`);
const APP_ASAR = path.join(BASE_DIR, `app-tray-${RUN_ID}.asar`);
const ACCOUNT_ID = 'c3333333-3333-4333-8333-333333333333';
const DEBUG = process.env.MUSE_E2E_DEBUG === '1';

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  const safeDetail = detail == null ? '' : String(detail).replace(/[\r\n\t]+/g, ' ').slice(0, 260);
  results.push({ name, ok: Boolean(ok), detail: safeDetail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${safeDetail ? ` — ${safeDetail}` : ''}`);
  return Boolean(ok);
}
function info(name, detail = '') {
  const safeDetail = detail == null ? '' : String(detail).replace(/[\r\n\t]+/g, ' ').slice(0, 260);
  console.log(`INFO  ${name}${safeDetail ? ` — ${safeDetail}` : ''}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256File = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sanitize = (text) => String(text ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 240);

async function listen(server, host = '127.0.0.1') {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve());
  });
  return server.address().port;
}

async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitUntil(fn, timeout = 15000, interval = 120) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch { /* retry */ }
    await sleep(interval);
  }
  return null;
}

function copyApp(dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  const copyFiltered = (rel, skip = []) => {
    const src = path.join(PROJECT_ROOT, rel);
    const target = path.join(dest, rel);
    fs.cpSync(src, target, {
      recursive: true,
      filter: (item) => {
        const relItem = path.relative(src, item).split(path.sep).join('/');
        return !skip.some((part) => relItem === part || relItem.startsWith(`${part}/`));
      },
    });
  };
  copyFiltered('desktop', ['tests', 'preview']);
  copyFiltered('account-station', ['test', 'runner/test', 'runner/test-support', 'runner/config.json', 'data']);
  copyFiltered('campus/backend');
  copyFiltered('campus/host');
  copyFiltered('campus/frontend', ['screenshots', 'test']);
  copyFiltered('src');
  copyFiltered('scripts');
  copyFiltered('public');
  copyFiltered('build');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'package.json'), path.join(dest, 'package.json'));
}

function ensureElectronRuntime() {
  if (fs.existsSync(ELECTRON_EXE)) return;
  fs.mkdirSync(path.dirname(ELECTRON_EXE), { recursive: true });
  fs.cpSync(path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist'), path.dirname(ELECTRON_EXE), { recursive: true });
}

class CdpPage {
  constructor(cdp) {
    this.cdp = cdp;
  }
  async evaluate(expression) {
    const r = await this.cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluate failed');
    }
    return r.result?.value;
  }
  async waitFor(expression, timeout = 20000, interval = 120) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (await this.evaluate(`Boolean(${expression})`)) return true;
      } catch { /* retry */ }
      await sleep(interval);
    }
    return false;
  }
  close() {
    try { this.cdp.close(); } catch { /* ignore */ }
  }
}

async function connectPage(target) {
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return new CdpPage(cdp);
}

async function listPages(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return [];
    const raw = await res.json();
    return raw.filter((t) => t.type === 'page');
  } catch {
    return [];
  }
}

class Inspector {
  constructor(cdp) {
    this.cdp = cdp;
  }
  async evaluate(expression, timeoutMs = 10000) {
    let timer = null;
    try {
      const r = await Promise.race([
        this.cdp.send('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`inspector evaluate timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'inspector evaluate failed');
      }
      return r.result?.value;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  async close(timeoutMs = 2500) {
    try { this.cdp.close(); } catch { /* ignore */ }
    const ws = this.cdp.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED) return;
    await Promise.race([
      new Promise((resolve) => {
        try { ws.addEventListener('close', resolve, { once: true }); } catch { resolve(); }
      }),
      sleep(timeoutMs),
    ]);
  }
}

async function connectInspector(port) {
  const target = await waitUntil(async () => {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    const raw = await res.json();
    return raw.find((t) => t.webSocketDebuggerUrl) || null;
  }, 20000, 200);
  if (!target) throw new Error('main-process inspector did not appear');
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  return new Inspector(cdp);
}

function makeCloudServer() {
  const state = { hits: 0, cookies: [] };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    if (req.url === '/cloud') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'set-cookie': 'tray_probe=alive; Path=/; Max-Age=3600',
      });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>muse-tray-cloud</title></head><body>
<div id="cloud">muse-tray-cloud</div>
<script>
window.__trayCloud = { ticks: 0 };
setInterval(() => { window.__trayCloud.ticks += 1; }, 100);
</script></body></html>`);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });
  return { server, state };
}

async function seedSyntheticAccount(userData) {
  const { AccountStore } = await import(pathToFileURL(path.join(PROJECT_ROOT, 'desktop', 'accounts-store.mjs')).href);
  const store = new AccountStore(path.join(userData, 'accounts.json'));
  return store.add('合成托盘测试账号（E2E）', {
    network: { mode: 'direct' },
    timezone: 'Asia/Tokyo',
  }, { id: ACCOUNT_ID });
}

async function launchElectron({ appPath, userData, cloudUrl }) {
  const port = await freePort();
  const inspectPort = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = userData;
  env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
  if (cloudUrl) env.MUSE_CAMPUS_CLOUD_URL = cloudUrl;
  const args = [
    appPath,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    `--inspect=127.0.0.1:${inspectPort}`,
    '--disable-gpu',
  ];
  const child = spawn(ELECTRON_EXE, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: false,
  });
  let log = '';
  const capture = (chunk) => {
    log += chunk.toString('utf8');
    if (log.length > 160000) log = log.slice(-120000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const mainTarget = await waitUntil(async () => {
    const pages = await listPages(port);
    return pages.find((t) => t.url.includes('campus-overview.html'));
  }, 35000, 200);
  if (!mainTarget) {
    throw new Error(`Electron main window did not appear (logs: ${sanitize(log.slice(-900))})`);
  }
  const main = await connectPage(mainTarget);
  const ready = await main.waitFor(`Boolean(window.campusDesktop)`, 15000);
  if (!ready) throw new Error('campusDesktop preload bridge did not appear');
  const inspector = await connectInspector(inspectPort);
  return {
    port,
    inspectPort,
    child,
    main,
    mainTarget,
    inspector,
    getLog: () => log,
    async stop() {
      try { main.close(); } catch { /* ignore */ }
      try { await inspector.close(); } catch { /* ignore */ }
      await terminateChild(child);
    },
  };
}

async function terminateChild(child) {
  if (!child || child.exitCode !== null) return;
  try { child.kill(); } catch { /* ignore */ }
  const exited = await waitForExit(child, 4000);
  if (!exited && process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    } catch { /* ignore */ }
  }
}

function waitForExit(child, timeout = 10000) {
  if (!child) return Promise.resolve(true);
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.removeListener('exit', onExit); } catch { /* ignore */ }
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeout);
    child.once('exit', onExit);
  });
}

function mainInspectorPrelude() {
  return `
    const { createRequire } = process.getBuiltinModule('module');
    const req = createRequire(process.cwd() + '/inspector.cjs');
    const electron = req('electron');
    const { BrowserWindow } = electron;
  `;
}

async function windowStates(app) {
  return app.inspector.evaluate(`(async () => {
    ${mainInspectorPrelude()}
    return BrowserWindow.getAllWindows().map((win) => ({
      id: win.id,
      url: win.webContents.getURL(),
      title: win.getTitle(),
      visible: win.isVisible(),
      minimized: win.isMinimized(),
      destroyed: win.isDestroyed(),
      focused: win.isFocused(),
    }));
  })()`);
}

async function mainWindowState(app) {
  const wins = await windowStates(app);
  const mains = wins.filter((win) => win.url.includes('campus-overview.html'));
  return { main: mains[0] || null, count: mains.length, all: wins };
}

async function minimizeMain(app) {
  return app.inspector.evaluate(`(async () => {
    ${mainInspectorPrelude()}
    const win = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('campus-overview.html'));
    if (!win) return false;
    win.minimize();
    return true;
  })()`);
}

async function closeMain(app) {
  return app.inspector.evaluate(`(async () => {
    ${mainInspectorPrelude()}
    const win = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('campus-overview.html'));
    if (!win) return false;
    win.close();
    return true;
  })()`);
}

async function scheduleCloseMain(app, delayMs = 250) {
  return app.inspector.evaluate(`(async () => {
    ${mainInspectorPrelude()}
    const win = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('campus-overview.html'));
    if (!win) return false;
    setTimeout(() => { try { win.close(); } catch { /* ignore */ } }, ${delayMs});
    return true;
  })()`);
}

async function trayState(app, trayModulePath) {
  return app.inspector.evaluate(`(async () => {
    ${mainInspectorPrelude()}
    const mod = req(${JSON.stringify(trayModulePath)});
    const controller = mod.getActiveTrayController();
    if (!controller) return null;
    let bounds = null;
    try {
      bounds = controller.tray?.getBounds?.() ?? null;
    } catch { /* ignore */ }
    return {
      available: controller.available,
      iconPath: controller.iconPath,
      trayDestroyed: controller.tray?.isDestroyed?.() ?? null,
      bounds,
      menu: controller.menu?.items?.map((item) => (item.type === 'separator' ? '---' : item.label)) ?? [],
    };
  })()`);
}

async function clickTrayMenu(app, trayModulePath, label) {
  return app.inspector.evaluate(`(async () => {
    const { createRequire } = process.getBuiltinModule('module');
    const req = createRequire(process.cwd() + '/inspector.cjs');
    const mod = req(${JSON.stringify(trayModulePath)});
    const controller = mod.getActiveTrayController();
    const item = controller?.menu?.items?.find((entry) => entry.label === ${JSON.stringify(label)});
    if (!item || typeof item.click !== 'function') return false;
    item.click({}, null, {});
    return true;
  })()`);
}

async function scheduleTrayMenuClick(app, trayModulePath, label, delayMs = 250) {
  return app.inspector.evaluate(`(() => {
    const { createRequire } = process.getBuiltinModule('module');
    const req = createRequire(process.cwd() + '/inspector.cjs');
    const mod = req(${JSON.stringify(trayModulePath)});
    const controller = mod.getActiveTrayController();
    const item = controller?.menu?.items?.find((entry) => entry.label === ${JSON.stringify(label)});
    if (!item || typeof item.click !== 'function') return false;
    setTimeout(() => { try { item.click({}, null, {}); } catch { /* ignore */ } }, ${delayMs});
    return true;
  })()`);
}

async function emitTrayClick(app, trayModulePath) {
  return app.inspector.evaluate(`(async () => {
    const { createRequire } = process.getBuiltinModule('module');
    const req = createRequire(process.cwd() + '/inspector.cjs');
    const mod = req(${JSON.stringify(trayModulePath)});
    const controller = mod.getActiveTrayController();
    if (!controller?.tray) return false;
    controller.tray.emit('click', {}, {});
    return true;
  })()`);
}

async function waitHidden(app, timeout = 6000) {
  return waitUntil(async () => {
    const state = await mainWindowState(app);
    // Electron's minimize event fires after the native minimize; hide() then
    // removes the window from the taskbar. A hidden window may still report
    // isMinimized() === true on Windows, so hidden visibility is the signal.
    return Boolean(state.main && state.main.visible === false);
  }, timeout, 100);
}

async function waitVisible(app, timeout = 6000) {
  return waitUntil(async () => {
    const state = await mainWindowState(app);
    return Boolean(state.main && state.main.visible === true && state.main.minimized === false);
  }, timeout, 100);
}

async function fetchCampus(campusOrigin) {
  try {
    const res = await fetch(`${campusOrigin}/api/campus/org/overview`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.status;
  } catch {
    return 0;
  }
}

async function runDevScenario({ cloudUrl }) {
  const userData = path.join(BASE_DIR, `userdata-tray-dev-${RUN_ID}`);
  fs.mkdirSync(userData, { recursive: true });
  await seedSyntheticAccount(userData);
  const accountsFile = path.join(userData, 'accounts.json');
  const accountsHash = sha256File(accountsFile);
  const trayModulePath = path.join(APP_DIR, 'desktop', 'tray.mjs');
  let app = null;
  try {
    app = await launchElectron({ appPath: APP_DIR, userData, cloudUrl });
    const campusOrigin = new URL(app.mainTarget.url).origin;
    const campusReady = await app.main.waitFor(
      `window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot().state === 'ready'`,
      45000,
    );
    check('dev: main campus window is ready', campusReady, app.mainTarget.url);

    const tray = await trayState(app, trayModulePath);
    check(
      'dev: Electron Tray created from build/icon.ico with restore/accounts/quit menu',
      tray?.available === true
        && tray.iconPath === path.join(APP_DIR, 'build', 'icon.ico')
        && tray.trayDestroyed === false
        && tray.menu.join('|') === '打开园区|账号管理|---|退出',
      JSON.stringify({ available: tray?.available, icon: tray?.iconPath, menu: tray?.menu, bounds: tray?.bounds }),
    );

    const openedAccounts = await clickTrayMenu(app, trayModulePath, '账号管理');
    const accountsTarget = await waitUntil(async () => {
      const pages = await listPages(app.port);
      return pages.find((t) => t.url.includes('accounts.html'));
    }, 15000, 150);
    check('dev: tray menu 账号管理 opens the account manager', openedAccounts && Boolean(accountsTarget), accountsTarget?.url || 'missing');
    const accounts = await connectPage(accountsTarget);
    await accounts.waitFor('Boolean(window.campusAccounts)', 10000);

    const openResult = await accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(ACCOUNT_ID)})`);
    const cloudTarget = await waitUntil(async () => {
      const pages = await listPages(app.port);
      return pages.find((t) => t.url.startsWith(cloudUrl));
    }, 25000, 200);
    check('dev: synthetic cloud account window opens against local mock', openResult?.ok === true && Boolean(cloudTarget), cloudTarget?.url || 'missing');
    const cloud = await connectPage(cloudTarget);
    const cloudAlive = await cloud.waitFor(`Boolean(window.__trayCloud)`, 10000);
    const cloudBefore = cloudAlive ? await cloud.evaluate(`({ ticks: window.__trayCloud.ticks, cookie: document.cookie })`) : null;
    check('dev: cloud session has its own cookie before minimize', Boolean(cloudBefore?.cookie?.includes('tray_probe=alive')), cloudBefore?.cookie || 'none');

    const minimized = await minimizeMain(app);
    const hidden = minimized && await waitHidden(app);
    check('dev: main window minimize hides to tray instead of taskbar minimize', Boolean(hidden), JSON.stringify((await mainWindowState(app)).main));
    const campusWhileHidden = await fetchCampus(campusOrigin);
    await sleep(700);
    const cloudAfter = cloudAlive ? await cloud.evaluate(`({ ticks: window.__trayCloud.ticks, cookie: document.cookie })`) : null;
    const cloudStillListed = (await listPages(app.port)).some((t) => t.id === cloudTarget.id);
    check(
      'dev: hiding keeps campus backend/host and existing cloud session running',
      campusWhileHidden === 200
        && cloudStillListed
        && cloudAfter?.ticks > cloudBefore?.ticks
        && cloudAfter?.cookie?.includes('tray_probe=alive'),
      `campus=${campusWhileHidden} ticks=${cloudBefore?.ticks}->${cloudAfter?.ticks} listed=${cloudStillListed}`,
    );
    const trayHidden = await trayState(app, trayModulePath);
    check('dev: tray object stays alive while main window is hidden', trayHidden?.available === true && trayHidden.trayDestroyed === false, '');

    await emitTrayClick(app, trayModulePath);
    await waitVisible(app, 5000);
    check('dev: tray click event restores the hidden main window', (await mainWindowState(app)).main?.visible === true, 'mode=tray-event');

    // Minimize again and restore through the tray context menu item.
    await minimizeMain(app);
    const hidden2 = await waitHidden(app);
    await clickTrayMenu(app, trayModulePath, '打开园区');
    await waitVisible(app, 5000);
    check('dev: tray menu 打开园区 restores the hidden main window', Boolean(hidden2) && (await mainWindowState(app)).main?.visible === true, 'mode=menu-item-click');

    // Second launch of the same app path/userData (shortcut) must restore the
    // hidden main window through the single-instance lock, not open another.
    await minimizeMain(app);
    const hidden3 = await waitHidden(app);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    env.MUSE_CAMPUS_DESKTOP_USERDATA = userData;
    env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
    if (cloudUrl) env.MUSE_CAMPUS_CLOUD_URL = cloudUrl;
    const second = spawn(ELECTRON_EXE, [APP_DIR], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    let secondLog = '';
    second.stdout.on('data', (c) => { secondLog += c.toString('utf8'); });
    second.stderr.on('data', (c) => { secondLog += c.toString('utf8'); });
    const secondExited = await waitForExit(second, 10000);
    const restoredByShortcut = await waitVisible(app, 6000);
    const mainStateAfterShortcut = await mainWindowState(app);
    check(
      'dev: relaunching the shortcut restores the hidden window and reuses the single instance',
      hidden3 && Boolean(secondExited) && restoredByShortcut && mainStateAfterShortcut.count === 1,
      `secondExit=${second.exitCode} mains=${mainStateAfterShortcut.count} log=${sanitize(secondLog.slice(-120))}`,
    );

    // Closing the main window keeps the existing convention: it destroys the
    // window (does not hide), the app stays alive while other windows exist,
    // and the tray can recreate the campus window.
    const mainIdBeforeClose = mainStateAfterShortcut.main?.id;
    await closeMain(app);
    const mainClosed = await waitUntil(async () => (await mainWindowState(app)).count === 0, 5000, 100);
    const stillRunning = app.child.exitCode === null;
    const trayAfterClose = await trayState(app, trayModulePath);
    check(
      'dev: close button closes the main window instead of hiding it; app stays alive with other windows',
      Boolean(mainClosed) && stillRunning && trayAfterClose?.available === true,
      `closed=${Boolean(mainClosed)} running=${stillRunning} tray=${trayAfterClose?.available}`,
    );
    await clickTrayMenu(app, trayModulePath, '打开园区');
    const recreated = await waitUntil(async () => {
      const state = await mainWindowState(app);
      return state.main && state.main.visible === true && state.main.id !== mainIdBeforeClose ? state : null;
    }, 10000, 150);
    check('dev: tray 打开园区 recreates the campus window after the close button', Boolean(recreated), recreated ? `newId=${recreated.main.id}` : 'not recreated');

    const beforeQuit = await mainWindowState(app);
    const windowsBeforeQuit = beforeQuit.all.length;
    const quitClicked = await scheduleTrayMenuClick(app, trayModulePath, '退出', 300);
    info('dev: tray 退出 click dispatched', `clicked=${quitClicked} windows=${windowsBeforeQuit}`);
    // The test inspector is attached to the Electron main process; detach the
    // debugger before the scheduled menu quit fires so it cannot hold the
    // shutdown open. The production app has no inspector attached.
    await app.inspector.close();
    const exited = await waitForExit(app.child, 10000);
    if (!exited) {
      info('dev: after 退出 attempt', `child still running; log=${sanitize(app.getLog().slice(-400))}`);
    }
    info('dev: tray 退出 exit observed', `exit=${app.child.exitCode} signal=${app.child.signalCode}`);
    check('dev: tray 退出 exits the app cleanly', quitClicked && Boolean(exited) && app.child.exitCode === 0, `exit=${app.child.exitCode} signal=${app.child.signalCode} windowsBeforeQuit=${windowsBeforeQuit}`);
    const campusAfterQuit = await waitUntil(async () => (await fetchCampus(campusOrigin)) === 0, 5000, 200);
    const pagesAfterQuit = await listPages(app.port);
    check(
      'dev: explicit quit closes all windows and stops local background services',
      Boolean(campusAfterQuit) && pagesAfterQuit.length === 0,
      `campusClosed=${Boolean(campusAfterQuit)} pages=${pagesAfterQuit.length}`,
    );
    check('dev: account/session config file is unchanged by tray operations', sha256File(accountsFile) === accountsHash, '');
    cloud.close();
    accounts.close();
  } finally {
    await app?.stop();
  }
}

async function runAsarScenario({ cloudUrl }) {
  const userData = path.join(BASE_DIR, `userdata-tray-asar-${RUN_ID}`);
  fs.mkdirSync(userData, { recursive: true });
  const trayModulePath = path.join(APP_ASAR, 'desktop', 'tray.mjs');
  let app = null;
  try {
    app = await launchElectron({ appPath: APP_ASAR, userData, cloudUrl });
    const campusOrigin = new URL(app.mainTarget.url).origin;
    const campusReady = await app.main.waitFor(
      `window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot().state === 'ready'`,
      45000,
    );
    check('asar: packaged app.asar launches the campus main window', campusReady, app.mainTarget.url);

    const tray = await trayState(app, trayModulePath);
    const expectedIcon = path.join(APP_ASAR, 'build', 'icon.ico');
    check(
      'asar: Windows native Tray reads build/icon.ico from inside app.asar',
      tray?.available === true
        && tray.iconPath === expectedIcon
        && tray.iconPath.includes('.asar')
        && tray.trayDestroyed === false
        && tray.menu.join('|') === '打开园区|账号管理|---|退出'
        && tray.bounds && tray.bounds.width > 0 && tray.bounds.height > 0,
      JSON.stringify({ available: tray?.available, icon: tray?.iconPath, bounds: tray?.bounds }),
    );

    await minimizeMain(app);
    const hidden = await waitHidden(app);
    check('asar: minimize hides the main window to tray', Boolean(hidden), JSON.stringify((await mainWindowState(app)).main));
    await emitTrayClick(app, trayModulePath);
    await waitVisible(app, 5000);
    check('asar: tray click event restores the hidden main window', (await mainWindowState(app)).main?.visible === true, 'mode=tray-event');

    // Existing close-button convention: with no other windows, closing the main
    // window must quit the app (the tray must not keep it alive).
    const closeDispatched = await scheduleCloseMain(app, 250);
    await app.inspector.close();
    const exited = await waitForExit(app.child, 10000);
    const campusClosed = await waitUntil(async () => (await fetchCampus(campusOrigin)) === 0, 5000, 200);
    check(
      'asar: close button still quits when it is the last window (tray is cleaned up)',
      closeDispatched && Boolean(exited) && app.child.exitCode === 0 && Boolean(campusClosed),
      `exit=${app.child.exitCode} signal=${app.child.signalCode} campusClosed=${Boolean(campusClosed)}`,
    );
  } finally {
    await app?.stop();
  }
}

async function runFallbackScenario({ cloudUrl }) {
  const userData = path.join(BASE_DIR, `userdata-tray-noicon-${RUN_ID}`);
  fs.mkdirSync(userData, { recursive: true });
  const trayModulePath = path.join(APP_NO_ICON, 'desktop', 'tray.mjs');
  let app = null;
  try {
    app = await launchElectron({ appPath: APP_NO_ICON, userData, cloudUrl });
    const campusOrigin = new URL(app.mainTarget.url).origin;
    await app.main.waitFor(`Boolean(window.campusDesktop)`, 15000);
    const tray = await trayState(app, trayModulePath);
    check(
      'fallback: missing icon leaves tray unavailable without crashing',
      tray === null && /tray unavailable; minimize stays in taskbar/.test(app.getLog()),
      `controller=${tray === null ? 'none' : 'unexpected'}`,
    );

    await minimizeMain(app);
    const minimized = await waitUntil(async () => {
      const state = await mainWindowState(app);
      return state.main?.minimized === true;
    }, 5000, 100);
    check('fallback: minimize uses normal taskbar minimize when tray is unavailable', Boolean(minimized), JSON.stringify((await mainWindowState(app)).main));

    await app.inspector.evaluate(`(async () => {
      ${mainInspectorPrelude()}
      const win = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('campus-overview.html'));
      if (win) win.restore();
      return true;
    })()`);
    await waitVisible(app, 4000);
    const closeDispatched = await scheduleCloseMain(app, 250);
    await app.inspector.close();
    const exited = await waitForExit(app.child, 10000);
    const campusClosed = await waitUntil(async () => (await fetchCampus(campusOrigin)) === 0, 5000, 200);
    check(
      'fallback: close button still quits normally and stops background services',
      closeDispatched && Boolean(exited) && app.child.exitCode === 0 && Boolean(campusClosed),
      `exit=${app.child.exitCode} signal=${app.child.signalCode} campusClosed=${Boolean(campusClosed)}`,
    );
  } finally {
    await app?.stop();
  }
}

async function main() {
  console.log('Muse Creative Campus tray E2E (synthetic profile + isolated Electron + packaged app.asar)');
  ensureElectronRuntime();
  copyApp(APP_DIR);
  fs.cpSync(APP_DIR, APP_NO_ICON, { recursive: true });
  fs.rmSync(path.join(APP_NO_ICON, 'build', 'icon.ico'), { force: true });
  await createPackage(APP_DIR, APP_ASAR);
  const asarEntries = listPackage(APP_ASAR);
  const hasAsarIcon = asarEntries.some((entry) => /(^|[\\/])build[\\/]icon\.ico$/.test(entry));
  check('setup: isolated app.asar contains build/icon.ico', hasAsarIcon, `entries=${asarEntries.length}`);

  const cloud = makeCloudServer();
  const cloudPort = await listen(cloud.server);
  const cloudUrl = `http://127.0.0.1:${cloudPort}/cloud`;
  const only = process.env.MUSE_E2E_ONLY || '';
  try {
    if (!only || only === 'dev') await runDevScenario({ cloudUrl });
    if (!only || only === 'asar') await runAsarScenario({ cloudUrl });
    if (!only || only === 'fallback') await runFallbackScenario({ cloudUrl });
  } finally {
    await new Promise((resolve) => {
      try { cloud.server.closeAllConnections?.(); } catch { /* ignore */ }
      cloud.server.close(() => resolve());
      setTimeout(resolve, 1000);
    });
    if (!process.env.MUSE_E2E_KEEP) {
      for (const dir of [APP_DIR, APP_NO_ICON, APP_ASAR]) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      for (const entry of fs.readdirSync(BASE_DIR)) {
        if (entry.startsWith(`userdata-tray-`) && entry.endsWith(`-${RUN_ID}`)) {
          try { fs.rmSync(path.join(BASE_DIR, entry), { recursive: true, force: true }); } catch { /* ignore */ }
        }
      }
    } else {
      console.log(`kept temp files under ${BASE_DIR}`);
    }
  }

  console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${results.filter((r) => r.ok).length}/${results.length}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('FAIL  E2E crashed:', error?.stack || error);
  process.exit(1);
});
