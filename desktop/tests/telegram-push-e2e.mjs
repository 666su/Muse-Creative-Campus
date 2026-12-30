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
  counts: { A: 0, B: 0 },
  lastChoice: '',
  autoClear: true,
  renderChoice() {
    document.getElementById('stage').innerHTML = '<section class="chat-thread">'
      + '<p>${CHOICE_TITLE}</p>'
      + '<div class="choice-row">'
      + '<button type="button" data-choice="A" style="border: 1px dashed #888;">版本 A</button>'
      + '<button type="button" data-choice="B" style="border: 1px dashed #888;">版本 B</button>'
      + '</div></section>';
    return true;
  },
  finishChoice() {
    const stage = document.getElementById('stage');
    const selected = stage.querySelector('button[data-choice="' + (this.lastChoice === '版本 B' ? 'B' : 'A') + '"]');
    for (const button of stage.querySelectorAll('button[data-choice]')) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
      button.removeAttribute('aria-pressed');
      button.removeAttribute('aria-checked');
    }
    if (selected) {
      selected.setAttribute('aria-pressed', 'true');
      selected.setAttribute('aria-checked', 'true');
    }
    const card = stage.querySelector('.chat-thread');
    if (card) card.setAttribute('data-state', 'submitted');
    return true;
  },
  clear() {
    return this.finishChoice();
  },
};
document.addEventListener('click', (event) => {
  const button = event.target && event.target.closest && event.target.closest('button[data-choice]');
  if (!button) return;
  window.__mock.counts[button.dataset.choice] += 1;
  window.__mock.lastChoice = button.textContent;
  if (window.__mock.autoClear) window.__mock.finishChoice();
});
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
  const messages = [];
  const apiCalls = [];
  const pendingUpdates = [];
  const waiters = new Set();
  let messageSeq = 0;
  let updateSeq = 1;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
      const method = String(req.url || '').split('/').pop().split('?')[0];
      apiCalls.push({ method, url: req.url, body });
      const respond = (payload) => {
        if (res.writableEnded || res.destroyed) return;
        try {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(payload));
        } catch { /* client went away */ }
      };
      if (method === 'sendMessage') {
        messageSeq += 1;
        messages.push({ messageId: messageSeq, url: req.url, body, chatId: body?.chat_id });
        respond({ ok: true, result: { message_id: messageSeq, chat: { id: Number(body?.chat_id) } } });
        return;
      }
      if (method === 'getUpdates') {
        if (pendingUpdates.length) {
          respond({ ok: true, result: pendingUpdates.splice(0) });
          return;
        }
        let settled = false;
        let timer = null;
        const waiter = {
          finish: () => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            waiters.delete(waiter);
            respond({ ok: true, result: pendingUpdates.splice(0) });
          },
        };
        waiters.add(waiter);
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          waiters.delete(waiter);
          respond({ ok: true, result: [] });
        }, 1500);
        return;
      }
      respond({ ok: true, result: true });
    });
  });
  return {
    server,
    messages,
    apiCalls,
    injectCallback(callbackQuery) {
      pendingUpdates.push({ update_id: updateSeq++, callback_query: callbackQuery });
      for (const waiter of [...waiters]) waiter.finish();
    },
    close() {
      for (const waiter of [...waiters]) waiter.finish();
    },
  };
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
            // Do not await this evaluation: closing the page can drop the CDP
            // WebSocket before its response arrives, which would hang the test.
            void cdp.send('Runtime.evaluate', { expression: 'window.close()' }).catch(() => {});
            await sleep(100);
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
    const testMessage = await waitUntil(() => telegram.messages[0] || null, 10000, 150);
    requireCheck('test button sends a Telegram Bot API request', Boolean(testMessage), '');
    requireCheck(
      'test request uses the configured token, chat id and mock endpoint',
      testMessage?.url === `/bot${BOT_TOKEN}/sendMessage`
        && testMessage?.body?.chat_id === CHAT_ID
        && /测试/.test(testMessage?.body?.text || ''),
      '',
    );
    requireCheck(
      'settings status reports a successful push',
      await settings.waitFor("document.getElementById('telegram-status').textContent.includes('最近推送成功')", 8000),
      await settings.evaluate("document.getElementById('telegram-status').textContent"),
    );

    // Pending choice in the Muse mock page -> automatic push.
    const answerCalls = () => telegram.apiCalls.filter((call) => call.method === 'answerCallbackQuery');
    const editsFor = (messageId) => telegram.apiCalls.filter((call) => (
      call.method === 'editMessageText' && call.body?.message_id === messageId
    ));
    await pageA.evaluate('window.__mock.renderChoice()');
    const pending = await waitUntil(async () => {
      const list = await app.main.evaluate('window.campusDesktop.listPrompts()');
      return Array.isArray(list) && list.some((item) => item.accountId === ID_A && item.prompts?.length) ? list : null;
    }, 10000, 150);
    requireCheck('pending choice reaches the desktop pending list', Boolean(pending), '');
    const pushMessage = await waitUntil(() => telegram.messages[1] || null, 10000, 150);
    requireCheck('new pending choice triggers a Telegram push', Boolean(pushMessage), '');
    const pushText = pushMessage?.body?.text || '';
    requireCheck(
      'push contains the account, decision title and pending-confirmation hint',
      pushText.includes(ALIAS)
        && pushText.includes(CHOICE_TITLE)
        && pushText.includes('等待你选择')
        && pushText.includes('点击下方按钮')
        && pushText.includes('等待 Muse 页面确认'),
      '',
    );
    const keyboard = pushMessage?.body?.reply_markup?.inline_keyboard;
    requireCheck(
      'push carries real inline option labels',
      Array.isArray(keyboard)
        && keyboard.length === 2
        && keyboard[0]?.[0]?.text === '版本 A'
        && keyboard[1]?.[0]?.text === '版本 B'
        && keyboard.every((row) => /^mcc:[A-Za-z0-9_-]+:\d+$/.test(row[0].callback_data)
          && Buffer.byteLength(row[0].callback_data) <= 64),
      JSON.stringify(keyboard || null),
    );
    const firstData = keyboard[0][0].callback_data;

    await sleep(1500);
    requireCheck('same pending choice is not pushed twice', telegram.messages.length === 2, `count=${telegram.messages.length}`);

    // Keep the option in the page after the click to observe the pending-confirmation state.
    await pageA.evaluate('window.__mock.autoClear = false');

    // A callback whose from.id does not match the configured private Chat ID is rejected.
    const answersBeforeBad = answerCalls().length;
    telegram.injectCallback({
      id: 'cb-e2e-bad-from',
      from: { id: 999999 },
      data: firstData,
      message: { message_id: pushMessage.messageId, chat: { id: Number(CHAT_ID), type: 'private' } },
    });
    const badFrom = await waitUntil(() => {
      const answers = answerCalls();
      return answers.length > answersBeforeBad && /发送者与当前私聊不匹配/.test(answers.at(-1)?.body?.text || '')
        ? answers.at(-1)
        : null;
    }, 8000, 150);
    requireCheck('mismatched Telegram sender is rejected without touching Muse', Boolean(badFrom), '');
    requireCheck(
      'rejected sender did not click the Muse page',
      (await pageA.evaluate('window.__mock.counts.A')) === 0
        && (await pageA.evaluate('window.__mock.counts.B')) === 0,
      JSON.stringify(await pageA.evaluate('window.__mock.counts')),
    );

    // Click the first Telegram inline button: real getUpdates -> choose -> Muse click.
    telegram.injectCallback({
      id: 'cb-e2e-1',
      from: { id: Number(CHAT_ID) },
      data: firstData,
      message: { message_id: pushMessage.messageId, chat: { id: Number(CHAT_ID), type: 'private' } },
    });
    const clickedA = await pageA.waitFor('window.__mock.counts.A === 1 && window.__mock.counts.B === 0', 10000, 150);
    requireCheck(
      'Telegram button click applies option A to the Muse page',
      clickedA,
      JSON.stringify(await pageA.evaluate('window.__mock.counts')),
    );
    const answerPendingA = await waitUntil(
      () => answerCalls().find((call) => /已点击「版本 A」，等待 Muse 页面确认/.test(call.body?.text || '')) || null,
      8000,
      150,
    );
    requireCheck(
      'Telegram acknowledges the click as waiting for Muse page confirmation (not completed)',
      Boolean(answerPendingA),
      '',
    );
    requireCheck(
      'click acknowledgement does not yet edit or remove the Telegram buttons',
      editsFor(pushMessage.messageId).length === 0,
      JSON.stringify(editsFor(pushMessage.messageId)),
    );

    // A second tap while the item is still shown must not click Muse again.
    const answersBeforeDup = answerCalls().length;
    telegram.injectCallback({
      id: 'cb-e2e-dup-pending',
      from: { id: Number(CHAT_ID) },
      data: firstData,
      message: { message_id: pushMessage.messageId, chat: { id: Number(CHAT_ID), type: 'private' } },
    });
    const duplicatePending = await waitUntil(() => {
      const answers = answerCalls();
      return answers.length > answersBeforeDup
        && /等待 Muse 页面确认；请勿重复点击/.test(answers.at(-1)?.body?.text || '')
        ? answers.at(-1)
        : null;
    }, 8000, 150);
    requireCheck('duplicate pending click is rejected without re-executing Muse', Boolean(duplicatePending), '');
    requireCheck(
      'duplicate pending click leaves the Muse counts unchanged',
      (await pageA.evaluate('window.__mock.counts.A')) === 1
        && (await pageA.evaluate('window.__mock.counts.B')) === 0,
      JSON.stringify(await pageA.evaluate('window.__mock.counts')),
    );

    // Only after the item disappears from the page is the message updated and retired.
    await pageA.evaluate('window.__mock.clear()');
    const clearedAfterClick = await waitUntil(async () => {
      const list = await app.main.evaluate('window.campusDesktop.listPrompts()');
      return Array.isArray(list) && list.every((item) => !item.prompts?.length);
    }, 8000, 150);
    requireCheck('pending choice clears when the Muse page removes it', Boolean(clearedAfterClick));
    const editA = await waitUntil(
      () => editsFor(pushMessage.messageId).find((call) => (
        /已点击「版本 A」/.test(call.body?.text || '')
        && /Muse 页面已不再显示该事项/.test(call.body?.text || '')
      )) || null,
      8000,
      150,
    );
    requireCheck(
      'Telegram message is updated and buttons removed only after page confirmation',
      Boolean(editA)
        && Array.isArray(editA?.body?.reply_markup?.inline_keyboard)
        && editA.body.reply_markup.inline_keyboard.length === 0,
      '',
    );
    requireCheck('handling does not send an extra push', telegram.messages.length === 2, `count=${telegram.messages.length}`);

    // Clicking the retired button again must be rejected without touching Muse.
    const answersBeforeStale = answerCalls().length;
    telegram.injectCallback({
      id: 'cb-e2e-dup',
      from: { id: Number(CHAT_ID) },
      data: firstData,
      message: { message_id: pushMessage.messageId, chat: { id: Number(CHAT_ID), type: 'private' } },
    });
    const duplicateAnswer = await waitUntil(() => {
      const answers = answerCalls();
      return answers.length > answersBeforeStale && /已处理或已失效/.test(answers.at(-1)?.body?.text || '')
        ? answers.at(-1)
        : null;
    }, 8000, 150);
    requireCheck('stale Telegram button is rejected after page confirmation', Boolean(duplicateAnswer), '');
    requireCheck(
      'stale button does not click the Muse page again',
      (await pageA.evaluate('window.__mock.counts.A')) === 1
        && (await pageA.evaluate('window.__mock.counts.B')) === 0,
      JSON.stringify(await pageA.evaluate('window.__mock.counts')),
    );

    // Re-open the same choice: it must be a new decision with fresh buttons.
    await pageA.evaluate('window.__mock.renderChoice()');
    const secondPush = await waitUntil(() => telegram.messages[2] || null, 10000, 150);
    requireCheck('reappearing choice is pushed again', Boolean(secondPush), `count=${telegram.messages.length}`);
    const secondKeyboard = secondPush?.body?.reply_markup?.inline_keyboard;
    requireCheck(
      'second push carries a fresh callback token',
      Array.isArray(secondKeyboard)
        && secondKeyboard.length === 2
        && secondKeyboard[0][0].callback_data !== firstData,
      '',
    );
    telegram.injectCallback({
      id: 'cb-e2e-2',
      from: { id: Number(CHAT_ID) },
      data: secondKeyboard[1][0].callback_data,
      message: { message_id: secondPush.messageId, chat: { id: Number(CHAT_ID), type: 'private' } },
    });
    const clickedB = await pageA.waitFor('window.__mock.counts.B === 1', 10000, 150);
    requireCheck(
      'second Telegram button click applies option B',
      clickedB,
      JSON.stringify(await pageA.evaluate('window.__mock.counts')),
    );
    const answerPendingB = await waitUntil(
      () => answerCalls().find((call) => /已点击「版本 B」，等待 Muse 页面确认/.test(call.body?.text || '')) || null,
      8000,
      150,
    );
    requireCheck('second click is also acknowledged as waiting for page confirmation', Boolean(answerPendingB), '');
    await pageA.evaluate('window.__mock.clear()');
    const editB = await waitUntil(
      () => editsFor(secondPush.messageId).find((call) => (
        /已点击「版本 B」/.test(call.body?.text || '')
        && /Muse 页面已不再显示该事项/.test(call.body?.text || '')
      )) || null,
      8000,
      150,
    );
    requireCheck(
      'second message is updated and retired only after its item disappears',
      Boolean(editB)
        && Array.isArray(editB?.body?.reply_markup?.inline_keyboard)
        && editB.body.reply_markup.inline_keyboard.length === 0,
      '',
    );
    requireCheck(
      'Bot API test never calls setWebhook or deleteWebhook',
      !telegram.apiCalls.some((call) => call.method === 'setWebhook' || call.method === 'deleteWebhook'),
      '',
    );
    requireCheck(
      'getUpdates asks only for callback queries in a bounded batch',
      telegram.apiCalls.filter((call) => call.method === 'getUpdates')
        .every((call) => call.body?.limit === 10
          && Array.isArray(call.body?.allowed_updates)
          && call.body.allowed_updates.length === 1
          && call.body.allowed_updates[0] === 'callback_query'),
      JSON.stringify(telegram.apiCalls.filter((call) => call.method === 'getUpdates').map((call) => call.body)),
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
    telegram.close();
    await new Promise((resolve) => {
      muse.server.close(resolve);
      muse.server.closeAllConnections?.();
    });
    await new Promise((resolve) => {
      telegram.server.close(resolve);
      telegram.server.closeAllConnections?.();
    });
    try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch { /* ignore */ }
    if (failed === 0 && !process.env.MUSE_TELEGRAM_E2E_BASE) {
      try { fs.rmSync(BASE_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
  if (failed > 0) process.exitCode = 1;
}

void main();
