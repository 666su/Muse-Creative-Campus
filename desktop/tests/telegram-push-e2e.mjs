#!/usr/bin/env node
// Real Electron E2E for Telegram pending-decision pushes.
//
// Safety: synthetic account, synthetic bot token, local mock Muse page and
// local mock Telegram Bot API; isolated userData under the OS temp directory;
// app source copied to a local temp dir. No real Telegram, Muse account, or
// production settings are touched.
//
//   node desktop/tests/telegram-push-e2e.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect } from '../../campus/frontend/test/cdp-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_DIR = process.env.MUSE_TELEGRAM_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-telegram-e2e');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const APP_DIR = path.join(BASE_DIR, 'app-telegram');
const RUN_ID = `${Date.now()}-${process.pid}`;
const USER_DATA = path.join(BASE_DIR, `userdata-telegram-${RUN_ID}`);
const ID_A = 'c3333333-3333-4333-8333-333333333333';
const ALIAS = '合成账号 TG E2E';
const BOT_TOKEN = '123456:E2E-SyntheticToken-Marker';
const CHAT_ID = '424242';
const CHOICE_TITLE = '请选择发布哪个版本';

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  const safeDetail = detail == null ? '' : String(detail).replace(/[\r\n\t]+/g, ' ').slice(0, 220);
  results.push({ name, ok: Boolean(ok), detail: safeDetail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${safeDetail ? ` — ${safeDetail}` : ''}`);
  return Boolean(ok);
}
function requireCheck(name, ok, detail = '') {
  if (!check(name, ok, detail)) throw new Error(`check failed: ${name}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function copyAppToLocal() {
  fs.rmSync(APP_DIR, { recursive: true, force: true });
  fs.mkdirSync(APP_DIR, { recursive: true });
  const copyFiltered = (rel, skip = []) => {
    const src = path.join(PROJECT_ROOT, rel);
    const dest = path.join(APP_DIR, rel);
    fs.cpSync(src, dest, {
      recursive: true,
      filter: (item) => {
        const relItem = path.relative(src, item).split(path.sep).join('/');
        return !skip.some((part) => relItem === part || relItem.startsWith(`${part}/`));
      },
    });
  };
  copyFiltered('desktop', ['tests']);
  copyFiltered('campus/backend');
  copyFiltered('campus/host');
  copyFiltered('campus/frontend', ['screenshots', 'test']);
  copyFiltered('account-station');
  copyFiltered('src');
  copyFiltered('scripts');
  copyFiltered('public');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'package.json'), path.join(APP_DIR, 'package.json'));
  // Only the runtime dependency closure is needed (electron-updater + deps);
  // the Electron binary and dev tooling are launched from BASE_DIR instead.
  const copied = new Set();
  const copyPackage = (name) => {
    if (copied.has(name)) return;
    copied.add(name);
    const src = path.join(PROJECT_ROOT, 'node_modules', name);
    if (!fs.existsSync(src)) return;
    fs.cpSync(src, path.join(APP_DIR, 'node_modules', name), { recursive: true });
    const pkgFile = path.join(src, 'package.json');
    if (!fs.existsSync(pkgFile)) return;
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    for (const dep of Object.keys(pkg.dependencies || {})) copyPackage(dep);
  };
  const rootPkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  for (const dep of Object.keys(rootPkg.dependencies || {})) copyPackage(dep);
}

function ensureElectronRuntime() {
  if (fs.existsSync(ELECTRON_EXE)) return;
  fs.mkdirSync(path.dirname(ELECTRON_EXE), { recursive: true });
  fs.cpSync(path.join(PROJECT_ROOT, 'node_modules', 'electron', 'dist'), path.dirname(ELECTRON_EXE), { recursive: true });
}

class CdpPage {
  constructor(cdp) { this.cdp = cdp; }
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
  async waitFor(expression, timeout = 15000, interval = 120) {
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
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!res.ok) return [];
    const raw = await res.json();
    return raw.filter((t) => t.type === 'page');
  } catch {
    return [];
  }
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

function mockMuseHtml() {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>muse-telegram-mock</title>
<style>body { font: 14px sans-serif; padding: 18px; } button { margin: 4px; padding: 6px 12px; }</style>
</head><body>
<div id="stage"></div>
<script>
window.__mock = {
  renderChoice() {
    document.getElementById('stage').innerHTML = '<section class="chat-thread">'
      + '<p>${CHOICE_TITLE}</p>'
      + '<div class="choice-row">'
      + '<button type="button" style="border: 1px dashed #888;">版本 A</button>'
      + '<button type="button" style="border: 1px dashed #888;">版本 B</button>'
      + '</div></section>';
    return true;
  },
  clear() {
    document.getElementById('stage').innerHTML = '';
    return true;
  },
};
</script></body></html>`;
}

function makeMuseServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(mockMuseHtml());
  });
  return { server };
}

function makeTelegramServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
      requests.push({ method: req.method, url: req.url, body });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, result: { message_id: requests.length } }));
    });
  });
  return { server, requests };
}

async function launchElectron({ userData, targetUrl }) {
  const port = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = userData;
  env.MUSE_CAMPUS_CLOUD_URL = targetUrl;
  env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
  env.NODE_PATH = path.join(PROJECT_ROOT, 'node_modules');
  const child = spawn(
    ELECTRON_EXE,
    [APP_DIR, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', '--disable-gpu'],
    { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false },
  );
  let log = '';
  const capture = (chunk) => {
    log += chunk.toString('utf8');
    if (log.length > 120000) log = log.slice(-100000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const mainTarget = await waitUntil(async () => {
    const pages = await listPages(port);
    return pages.find((t) => t.url.includes('campus-overview.html'));
  }, 30000, 200);
  if (!mainTarget) {
    try { child.kill(); } catch { /* ignore */ }
    throw new Error(`Electron main window did not appear (logs: ${log.slice(-1200)})`);
  }
  const main = await connectPage(mainTarget);
  await main.waitFor('Boolean(window.campusDesktop)', 15000);
  return {
    port,
    child,
    main,
    getLog: () => log,
    async stop() {
      try { main.close(); } catch { /* ignore */ }
      try {
        const pages = await listPages(port);
        for (const target of pages) {
          try {
            const cdp = await connect(target.webSocketDebuggerUrl);
            await cdp.send('Runtime.evaluate', { expression: 'window.close()' });
            cdp.close();
          } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
      await waitUntil(() => child.exitCode !== null, 5000, 100);
      if (child.exitCode === null) {
        child.kill();
        await waitUntil(() => child.exitCode !== null, 5000, 100);
      }
    },
  };
}

async function openAccountsWindow(app) {
  await app.main.evaluate('window.campusDesktop.openAccountManager()');
  const target = await waitUntil(async () => {
    const pages = await listPages(app.port);
    return pages.find((t) => t.url.includes('accounts.html'));
  }, 15000, 150);
  if (!target) throw new Error('account manager window did not appear');
  const page = await connectPage(target);
  await page.waitFor('Boolean(window.campusAccounts)', 10000);
  return page;
}

async function openSettingsWindow(app) {
  await app.main.evaluate('window.campusDesktop.openSettings()');
  const target = await waitUntil(async () => {
    const pages = await listPages(app.port);
    return pages.find((t) => t.url.includes('settings.html'));
  }, 15000, 150);
  if (!target) throw new Error('settings window did not appear');
  const page = await connectPage(target);
  await page.waitFor('Boolean(window.campusSettings)', 10000);
  return page;
}

async function waitCloudTarget(app, exclude = new Set()) {
  return waitUntil(async () => {
    const pages = await listPages(app.port);
    return pages.find((t) => t.type === 'page' && t.url.includes('/cloud') && !exclude.has(t.id));
  }, 15000, 200);
}

async function main() {
  console.log('Muse Telegram pending-push E2E (local mocks, synthetic account)');
  ensureElectronRuntime();
  copyAppToLocal();
  fs.mkdirSync(USER_DATA, { recursive: true });
  requireCheck(
    'isolation: test userData is under the OS temp directory, not production',
    path.resolve(USER_DATA).startsWith(path.resolve(os.tmpdir())),
    USER_DATA,
  );

  const muse = makeMuseServer();
  const musePort = await listen(muse.server);
  const targetUrl = `http://127.0.0.1:${musePort}/cloud`;
  const telegram = makeTelegramServer();
  const telegramPort = await listen(telegram.server);
  const telegramBase = `http://127.0.0.1:${telegramPort}`;

  const envModule = await import(pathToFileURL(path.join(APP_DIR, 'desktop', 'account-environment.mjs')).href);
  const settingsA = envModule.resolveEffectiveSettings({
    network: { mode: 'direct' },
    timezone: 'Asia/Shanghai',
    browser: { locale: 'auto', screen: 'auto' },
  }, null, { accountId: ID_A }).settings;
  fs.writeFileSync(path.join(USER_DATA, 'accounts.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: ID_A,
      providerId: 'muse',
      alias: ALIAS,
      createdAt: 1700000001000,
      ...settingsA,
      settingsRevision: 1,
    }],
  }, null, 2), { mode: 0o600 });
  fs.writeFileSync(path.join(USER_DATA, 'desktop-settings.json'), JSON.stringify({ museAutoApprove: false }, null, 2), { mode: 0o600 });

  let app = null;
  const clients = [];
  try {
    app = await launchElectron({ userData: USER_DATA, targetUrl });
    const accounts = await openAccountsWindow(app);
    clients.push(accounts);
    const opened = await accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(ID_A)})`);
    requireCheck('synthetic account opens in the isolated cloud window', Boolean(opened?.ok), JSON.stringify(opened));
    const targetA = await waitCloudTarget(app);
    requireCheck('cloud window uses the local mock Muse page', Boolean(targetA), targetA?.url || 'missing');
    const pageA = await connectPage(targetA);
    clients.push(pageA);
    await pageA.waitFor('Boolean(window.__mock)', 10000);

    const settings = await openSettingsWindow(app);
    clients.push(settings);
    await settings.waitFor(
      `document.getElementById('telegram-status') && document.getElementById('telegram-status').textContent !== '—'`,
      8000,
    );

    const saveResult = await settings.evaluate(`(async () => {
      const setValue = (id, value) => {
        const el = document.getElementById(id);
        el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setValue('telegram-token', ${JSON.stringify(BOT_TOKEN)});
      setValue('telegram-chat-ids', ${JSON.stringify(CHAT_ID)});
      setValue('telegram-api-base', ${JSON.stringify(telegramBase)});
      setValue('telegram-proxy', '');
      document.getElementById('telegram-enabled').checked = true;
      document.getElementById('telegram-preview').checked = true;
      document.getElementById('telegram-save').click();
      return true;
    })()`);
    requireCheck('settings UI triggers Telegram save', saveResult === true);

    const saved = await waitUntil(async () => {
      const state = await settings.evaluate('window.campusSettings.getTelegramState()');
      return state?.ok && state.state?.enabled === true && state.state?.configured === true ? state : null;
    }, 10000, 150);
    requireCheck('saved state is enabled and configured', Boolean(saved), JSON.stringify(saved?.state || null));
    requireCheck(
      'renderer state never exposes the bot token',
      !JSON.stringify(saved || {}).includes(BOT_TOKEN),
      '',
    );

    const tokenFile = path.join(USER_DATA, 'telegram-bot-token.json');
    const settingsFile = path.join(USER_DATA, 'desktop-settings.json');
    const tokenRaw = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8') : '';
    const settingsRaw = fs.readFileSync(settingsFile, 'utf8');
    requireCheck('encrypted token file exists', Boolean(tokenRaw) && tokenRaw.includes('"token"'), '');
    requireCheck('token plaintext is not on disk', !tokenRaw.includes(BOT_TOKEN) && !settingsRaw.includes(BOT_TOKEN), '');
    const savedSettings = JSON.parse(settingsRaw);
    requireCheck(
      'non-secret Telegram settings persist',
      savedSettings.telegramNotifyEnabled === true
        && savedSettings.telegramChatIds === CHAT_ID
        && savedSettings.telegramApiBase === telegramBase
        && savedSettings.telegramIncludePreview === true,
      JSON.stringify({
        telegramNotifyEnabled: savedSettings.telegramNotifyEnabled,
        telegramChatIds: savedSettings.telegramChatIds,
        telegramApiBase: savedSettings.telegramApiBase,
        telegramIncludePreview: savedSettings.telegramIncludePreview,
      }),
    );

    // Test button: real Electron net.request -> local mock Bot API.
    await settings.waitFor(
      "!document.getElementById('telegram-save').disabled && !document.getElementById('telegram-test').disabled",
      5000,
    );
    await settings.evaluate("document.getElementById('telegram-test').click()");
    const testRequest = await waitUntil(() => telegram.requests[0] || null, 10000, 150);
    requireCheck('test button sends a Telegram Bot API request', Boolean(testRequest), '');
    requireCheck(
      'test request uses the configured token, chat id and mock endpoint',
      testRequest?.method === 'POST'
        && testRequest?.url === `/bot${BOT_TOKEN}/sendMessage`
        && testRequest?.body?.chat_id === CHAT_ID
        && /测试/.test(testRequest?.body?.text || ''),
      '',
    );
    requireCheck(
      'settings status reports a successful push',
      await settings.waitFor("document.getElementById('telegram-status').textContent.includes('最近推送成功')", 8000),
      await settings.evaluate("document.getElementById('telegram-status').textContent"),
    );

    // Pending choice in the Muse mock page -> automatic push.
    await pageA.evaluate('window.__mock.renderChoice()');
    const pending = await waitUntil(async () => {
      const list = await app.main.evaluate('window.campusDesktop.listPrompts()');
      return Array.isArray(list) && list.some((item) => item.accountId === ID_A && item.prompts?.length) ? list : null;
    }, 10000, 150);
    requireCheck('pending choice reaches the desktop pending list', Boolean(pending), '');
    const pushRequest = await waitUntil(() => telegram.requests[1] || null, 10000, 150);
    requireCheck('new pending choice triggers a Telegram push', Boolean(pushRequest), '');
    const pushText = pushRequest?.body?.text || '';
    requireCheck(
      'push contains the account, decision title and options',
      pushText.includes(ALIAS)
        && pushText.includes(CHOICE_TITLE)
        && pushText.includes('版本 A')
        && pushText.includes('版本 B')
        && pushText.includes('等待你选择'),
      '',
    );

    await sleep(2000);
    requireCheck('same pending choice is not pushed twice', telegram.requests.length === 2, `count=${telegram.requests.length}`);

    // Resolve then re-open the same choice: it must be treated as a new decision.
    await pageA.evaluate('window.__mock.clear()');
    const cleared = await waitUntil(async () => {
      const list = await app.main.evaluate('window.campusDesktop.listPrompts()');
      return Array.isArray(list) && list.every((item) => !item.prompts?.length);
    }, 8000, 150);
    requireCheck('pending choice clears when the page removes it', Boolean(cleared));
    await sleep(300);
    await pageA.evaluate('window.__mock.renderChoice()');
    const secondPush = await waitUntil(() => telegram.requests[2] || null, 10000, 150);
    requireCheck('reappearing choice is pushed again', Boolean(secondPush), `count=${telegram.requests.length}`);
    requireCheck(
      'second push still carries the decision preview',
      (secondPush?.body?.text || '').includes(CHOICE_TITLE) && (secondPush?.body?.text || '').includes(ALIAS),
      '',
    );

    // Cleanup before reporting, so no background Electron/test server is left behind.
    console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
  } catch (error) {
    console.error(`\nE2E failed: ${error?.message || error}`);
    if (app) {
      try {
        const log = app.getLog();
        if (log) console.error(`Electron log tail:\n${log.slice(-1200)}`);
      } catch { /* ignore */ }
    }
    failed += 1;
  } finally {
    for (const page of clients) {
      try { page.close(); } catch { /* ignore */ }
    }
    if (app) await app.stop();
    await new Promise((resolve) => muse.server.close(resolve));
    await new Promise((resolve) => telegram.server.close(resolve));
    try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  if (failed > 0) process.exitCode = 1;
}

void main();
