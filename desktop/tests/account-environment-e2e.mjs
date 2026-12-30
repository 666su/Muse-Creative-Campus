#!/usr/bin/env node
// Real Electron E2E for per-account node / timezone / browser environment.
//
//   node desktop/tests/account-environment-e2e.mjs
//
// Safety: uses ONLY synthetic accounts, a local mock target, a local mock HTTP
// proxy (with synthetic auth) and a local mock SOCKS5 proxy, plus isolated
// Electron userData under the OS temp directory. It never touches real Muse
// accounts, real AppData, old 叠号 data, or the installed app. Because running
// Electron directly from an aDrive virtual disk crashes (0xc0000005), the app
// source is copied to a local temp directory and launched with a temp copy of
// node_modules/electron/dist (cached under the temp base), matching the
// project's documented local-disk requirement.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { connect } from '../../campus/frontend/test/cdp-client.mjs';
import { deriveBrowserProfile } from '../account-environment.mjs';
import { checkElectronMainDependencies, copyRuntimeDependencies } from './e2e-runtime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_DIR = process.env.MUSE_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-desktop-env-test');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const APP_DIR = path.join(BASE_DIR, 'app');
const RUN_ID = `${Date.now()}-${process.pid}`;
const USER_DATA = path.join(BASE_DIR, `userdata-${RUN_ID}`);
const DEBUG = process.env.MUSE_E2E_DEBUG === '1';

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  const safeDetail = detail == null ? '' : String(detail);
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

function renderTargetHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>muse-e2e-target</title></head><body>
  <div id="target">muse-e2e-target</div>
  <script>
  (function(){
    var summer = new Date('2026-07-01T12:00:00Z');
    var winter = new Date('2026-01-15T12:00:00Z');
    window.__early = {
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      offsetSummer: summer.getTimezoneOffset(),
      offsetWinter: winter.getTimezoneOffset(),
      hourSummer: summer.getHours(),
      hourWinter: winter.getHours(),
      lang: navigator.language,
      langs: Array.from(navigator.languages || []),
      ua: navigator.userAgent,
      sw: screen.width, sh: screen.height,
      aw: screen.availWidth, ah: screen.availHeight,
      hc: navigator.hardwareConcurrency,
      dm: navigator.deviceMemory,
      query: location.search
    };
  })();
  </script>
  </body></html>`;
}

function sanitizeForOutput(text) {
  return String(text ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 180);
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
  copyFiltered('account-station', ['test', 'runner/test', 'runner/test-support', 'runner/config.json', 'data']);
  copyFiltered('campus/backend');
  copyFiltered('campus/host');
  copyFiltered('campus/frontend', ['screenshots', 'test']);
  copyFiltered('src');
  copyFiltered('scripts');
  copyFiltered('public');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'package.json'), path.join(APP_DIR, 'package.json'));
  copyRuntimeDependencies({ projectRoot: PROJECT_ROOT, appDir: APP_DIR });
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
  async waitFor(expression, timeout = 20000, interval = 150) {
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

async function closeCdpTarget(port, targetId) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${targetId}`);
  } catch { /* ignore */ }
}

async function waitUntil(fn, timeout = 15000, interval = 150) {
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

function makeTargetServer() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push({
      path: req.url,
      proxy: typeof req.headers['x-e2e-proxy'] === 'string' ? req.headers['x-e2e-proxy'] : null,
      acceptLanguage: String(req.headers['accept-language'] || ''),
      userAgent: String(req.headers['user-agent'] || ''),
      hasCookie: Boolean(req.headers.cookie),
      at: Date.now(),
    });
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(renderTargetHtml());
  });
  return { server, hits };
}

function makeAuthHttpProxy({ id, user, pass, targetPort }) {
  const expectedAuth = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  const state = { hits: 0, challenges: 0, authorized: 0, routes: [] };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    if (req.headers['proxy-authorization'] !== expectedAuth) {
      state.challenges += 1;
      res.writeHead(407, {
        'proxy-authenticate': 'Basic realm="muse-e2e-proxy"',
        'content-type': 'text/plain; charset=utf-8',
        'content-length': '0',
      });
      res.end();
      return;
    }
    state.authorized += 1;
    let targetUrl;
    try {
      targetUrl = new URL(req.url);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }
    if (targetUrl.hostname !== '127.0.0.1' || Number(targetUrl.port) !== targetPort) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('mock proxy only routes to the local target');
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    headers.host = `127.0.0.1:${targetPort}`;
    headers['x-e2e-proxy'] = id;
    state.routes.push(`${targetUrl.pathname}${targetUrl.search}`);
    const upstream = http.request({
      host: '127.0.0.1',
      port: targetPort,
      method: req.method,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      headers,
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('mock proxy upstream error');
    });
    req.pipe(upstream);
  });
  return { server, state };
}

function makeSocks5Proxy(targetPort) {
  const state = { connections: 0, handshakes: 0, forwarded: 0 };
  const server = net.createServer((socket) => {
    state.connections += 1;
    let buffer = Buffer.alloc(0);
    let phase = 'greeting';
    let connected = false;
    const fail = () => { try { socket.destroy(); } catch { /* ignore */ } };
    socket.on('error', fail);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (phase === 'greeting') {
        if (buffer.length < 2) return;
        const methods = buffer[1];
        if (buffer.length < 2 + methods) return;
        const offered = [...buffer.subarray(2, 2 + methods)];
        buffer = buffer.subarray(2 + methods);
        if (!offered.includes(0)) { socket.write(Buffer.from([5, 0xff])); fail(); return; }
        socket.write(Buffer.from([5, 0]));
        state.handshakes += 1;
        phase = 'request';
      }
      if (phase === 'request' || (phase === 'connecting' && buffer.length)) {
        if (phase === 'connecting') return;
        if (buffer.length < 4) return;
        if (buffer[0] !== 5 || buffer[1] !== 1) { fail(); return; }
        const atyp = buffer[3];
        let addrEnd;
        if (atyp === 1) addrEnd = 4 + 4;
        else if (atyp === 3) {
          if (buffer.length < 5) return;
          addrEnd = 4 + 1 + buffer[4];
        } else if (atyp === 4) addrEnd = 4 + 16;
        else { fail(); return; }
        if (buffer.length < addrEnd + 2) return;
        const reqPort = buffer.readUInt16BE(addrEnd);
        const extra = buffer.subarray(addrEnd + 2);
        if (reqPort !== targetPort) {
          socket.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
          return;
        }
        phase = 'connecting';
        buffer = Buffer.alloc(0);
        connected = true;
        const upstream = net.connect(targetPort, '127.0.0.1', () => {
          state.forwarded += 1;
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          if (extra?.length) upstream.write(extra);
          socket.pipe(upstream);
          upstream.pipe(socket);
        });
        upstream.on('error', fail);
        socket.on('close', () => { try { upstream.destroy(); } catch { /* ignore */ } });
      }
    });
    socket.on('close', () => { if (!connected) { /* ignore */ } });
  });
  return { server, state };
}

async function launchElectron({ userData, targetUrl }) {
  const port = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = userData;
  env.MUSE_CAMPUS_CLOUD_URL = targetUrl;
  env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
  checkElectronMainDependencies(APP_DIR);
  const child = spawn(ELECTRON_EXE, [APP_DIR, `--remote-debugging-port=${port}`, '--disable-gpu'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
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
  }, 30000, 250);
  if (!mainTarget) {
    throw new Error(`Electron main window did not appear (logs: ${sanitizeForOutput(log.slice(-800))})`);
  }
  const main = await connectPage(mainTarget);
  await main.waitFor(`Boolean(window.campusDesktop)`, 15000);
  return {
    port,
    child,
    main,
    mainTarget,
    getLog: () => log,
  async stop() {
    try { main.close(); } catch { /* ignore */ }
    // Close all windows through the page so Electron exits through its normal
    // window-all-closed -> app.quit path (safeStorage persists its key on a
    // clean exit; an abrupt kill can leave the key unavailable next launch).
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
  await app.main.evaluate(`window.campusDesktop.openAccountManager()`);
  const target = await waitUntil(async () => {
    const pages = await listPages(app.port);
    return pages.find((t) => t.url.includes('accounts.html'));
  }, 15000, 150);
  if (!target) throw new Error('account manager window did not appear');
  const page = await connectPage(target);
  await page.waitFor(`Boolean(window.campusAccounts)`, 10000);
  await page.waitFor(`document.querySelectorAll('.card').length > 0 || Boolean(document.querySelector('.empty'))`, 10000);
  return { target, page };
}

async function cloudTargets(app, targetUrl) {
  const pages = await listPages(app.port);
  return pages.filter((t) => t.type === 'page' && t.url.startsWith(targetUrl));
}

async function waitNewCloudTarget(app, targetUrl, excludeIds = [], predicate = null, timeout = 20000) {
  return waitUntil(async () => {
    const pages = await cloudTargets(app, targetUrl);
    for (const page of pages) {
      if (excludeIds.includes(page.id)) continue;
      if (predicate && !predicate(page)) continue;
      return page;
    }
    return null;
  }, timeout, 200);
}

async function listAccountState(accountsPage) {
  return accountsPage.evaluate(`window.campusAccounts.list()`);
}

async function runtimeStatus(accountsPage) {
  return accountsPage.evaluate(`window.campusAccounts.runtimeStatus()`);
}

async function readEarly(page) {
  const ok = await page.waitFor(`window.__early && window.__early.tz`, 20000);
  if (!ok) throw new Error('target page did not expose window.__early');
  return page.evaluate(`window.__early`);
}

async function cookiesFor(page, url) {
  await page.cdp.send('Network.enable');
  const result = await page.cdp.send('Network.getCookies', { urls: [url] });
  return result.cookies || [];
}

async function setCookieFor(page, url, name, value) {
  await page.cdp.send('Network.enable');
  await page.cdp.send('Network.setCookie', { name, value, url, path: '/' });
}

async function main() {
  console.log('Muse account environment E2E (synthetic accounts + isolated local mock servers)');
  ensureElectronRuntime();
  copyAppToLocal();
  fs.mkdirSync(USER_DATA, { recursive: true });

  const legacyId = randomUUID();
  const legacyCreatedAt = 1700000000000;
  fs.writeFileSync(path.join(USER_DATA, 'accounts.json'), JSON.stringify({
    version: 1,
    accounts: [{ id: legacyId, providerId: 'muse', alias: '旧记录（合成）', createdAt: legacyCreatedAt }],
  }, null, 2), { mode: 0o600 });

  const proxyUser = 'synthetic-proxy-user';
  const proxySecret = `SyntheticProxyPass-${randomUUID()}`;
  const target = makeTargetServer();
  const targetPort = await listen(target.server);
  const proxy = makeAuthHttpProxy({ id: 'http-auth-e2e', user: proxyUser, pass: proxySecret, targetPort });
  const proxyPort = await listen(proxy.server);
  const socks = makeSocks5Proxy(targetPort);
  const socksPort = await listen(socks.server);
  const deadServer = net.createServer();
  const deadPort = await listen(deadServer);
  await new Promise((resolve) => deadServer.close(resolve));
  const targetUrl = `http://127.0.0.1:${targetPort}/cloud`;
  const targetOrigin = new URL(targetUrl).origin + '/';
  let app = null;
  let accounts = null;
  const clients = [];
  const processLogs = [];

  try {
    app = await launchElectron({ userData: USER_DATA, targetUrl });
    const opened = await openAccountsWindow(app);
    accounts = opened.page;
    clients.push(accounts);
    const initial = await listAccountState(accounts);
    const legacy = initial.accounts.find((a) => a.id === legacyId);
    check(
      'legacy accounts.json record loads with deterministic defaults and preserved UUID/alias',
      legacy && legacy.alias === '旧记录（合成）' && legacy.createdAt === legacyCreatedAt
        && legacy.network.mode === 'default' && legacy.timezone === null
        && legacy.browser?.locale === 'en-US' && legacy.browser?.screen?.width > 0
        && legacy.environment?.userAgent && !/Electron\//.test(legacy.environment.userAgent),
      `uuid=${legacyId.slice(0, 8)} default=${legacy?.network?.mode} locale=${legacy?.browser?.locale}`,
    );
    const cardHasEnv = await accounts.evaluate(`/节点与浏览器环境/.test(document.querySelector('details[data-env-panel="${legacyId}"] summary')?.textContent || '')`);
    check('account card exposes 节点与浏览器环境 panel', cardHasEnv, '');

    // 1) Edit legacy account: direct network, New York timezone, explicit display size.
    await accounts.evaluate(`(() => {
      const f = document.querySelector('[data-env-form="${legacyId}"]');
      const set = (sel, val, evt) => { const el = f.querySelector(sel); if (!el) throw new Error('missing ' + sel); el.value = val; if (evt) el.dispatchEvent(new Event(evt, { bubbles: true })); };
      set('[data-env-mode]', 'direct', 'change');
      set('[data-env-timezone-preset]', '', 'change');
      const tz = f.querySelector('[data-env-timezone]');
      tz.value = 'America/New_York';
      tz.dispatchEvent(new Event('input', { bubbles: true }));
      set('[data-env-locale]', 'auto', 'change');
      set('[data-env-screen]', '1920x1080', 'change');
      return true;
    })()`);
    const nodeFieldsHidden = await accounts.evaluate(`document.querySelector('[data-env-form="${legacyId}"] .env-node-fields').hidden`);
    check('direct mode hides fixed-node fields', nodeFieldsHidden === true, '');
    await accounts.evaluate(`document.querySelector('[data-env-save="${legacyId}"]').click()`);
    const legacyUpdated = await waitUntil(async () => {
      const state = await listAccountState(accounts);
      const a = state.accounts.find((x) => x.id === legacyId);
      return a && a.timezone === 'America/New_York' && a.settingsRevision === 1 && a.network.mode === 'direct' ? a : null;
    }, 10000);
    requireCheck(
      'legacy account editable via UI and preserves UUID/alias/createdAt',
      Boolean(legacyUpdated) && legacyUpdated.alias === '旧记录（合成）' && legacyUpdated.createdAt === legacyCreatedAt
        && legacyUpdated.browser.locale === 'en-US' && legacyUpdated.browser.localeAuto === true
        && legacyUpdated.browser.screenMode === 'fixed' && legacyUpdated.browser.screen.width === 1920 && legacyUpdated.browser.screen.height === 1080,
      legacyUpdated ? `locale=${legacyUpdated.browser.locale} screen=${legacyUpdated.browser.screen.width}x${legacyUpdated.browser.screen.height}` : 'not updated',
    );

    // Open legacy account from the account manager.
    await accounts.evaluate(`document.querySelector('[data-open="${legacyId}"]').click()`);
    const legacyTarget = await waitNewCloudTarget(app, targetUrl);
    requireCheck('legacy account cloud window opens', Boolean(legacyTarget), legacyTarget?.url || 'missing');
    const legacyPage = await connectPage(legacyTarget);
    clients.push(legacyPage);
    const legacyEarly = await readEarly(legacyPage);
    check(
      'legacy account gets actual JS America/New_York timezone with DST offsets',
      legacyEarly.tz === 'America/New_York' && legacyEarly.offsetSummer === 240 && legacyEarly.offsetWinter === 300
        && legacyEarly.hourSummer === 8 && legacyEarly.hourWinter === 7,
      `tz=${legacyEarly.tz} offsets=${legacyEarly.offsetSummer}/${legacyEarly.offsetWinter} hours=${legacyEarly.hourSummer}/${legacyEarly.hourWinter}`,
    );
    check(
      'legacy account gets locale, UA, screen and hardware fields',
      legacyEarly.lang === 'en-US' && /Chrome\/\d+/.test(legacyEarly.ua) && !/Electron\//.test(legacyEarly.ua)
        && legacyEarly.sw === 1920 && legacyEarly.sh === 1080 && legacyEarly.aw === 1920 && legacyEarly.ah === legacyUpdated.browser.screen.availHeight
        && legacyEarly.hc === legacyUpdated.browser.hardwareConcurrency && legacyEarly.dm === legacyUpdated.browser.deviceMemory,
      `lang=${legacyEarly.lang} screen=${legacyEarly.sw}x${legacyEarly.sh} hc=${legacyEarly.hc} dm=${legacyEarly.dm}`,
    );
    const legacyRequest = await waitUntil(() => target.hits.find((h) => h.path.startsWith('/cloud') && h.proxy === null && h.userAgent.includes('Chrome/')), 5000);
    check(
      'direct account routes directly to target (no proxy header, no proxy hit) and sends Accept-Language/UA',
      Boolean(legacyRequest) && proxy.state.hits === 0 && /^en-US/.test(legacyRequest.acceptLanguage) && !/Electron\//.test(legacyRequest.userAgent),
      legacyRequest ? `proxyHits=${proxy.state.hits} accept=${legacyRequest.acceptLanguage.split(',')[0]}` : 'no direct request',
    );
    await setCookieFor(legacyPage, targetOrigin, 'e2e_partition_probe', 'legacy-l-only');

    // 2) Create account A through the new-account UI: fixed HTTP proxy with auth, Tokyo timezone, auto env.
    await accounts.evaluate(`(() => {
      document.getElementById('new-alias').value = '合成账号 A（固定节点）';
      const f = document.getElementById('new-env-fields');
      const set = (sel, val, evt) => { const el = f.querySelector(sel); if (!el) throw new Error('missing ' + sel); el.value = val; if (evt) el.dispatchEvent(new Event(evt, { bubbles: true })); };
      set('[data-env-mode]', 'fixed', 'change');
      set('[data-env-protocol]', 'http', 'change');
      set('[data-env-host]', '127.0.0.1', 'input');
      set('[data-env-port]', ${JSON.stringify(String(proxyPort))}, 'input');
      set('[data-env-username]', ${JSON.stringify(proxyUser)}, 'input');
      set('[data-env-password]', ${JSON.stringify(proxySecret)}, 'input');
      set('[data-env-timezone-preset]', 'Asia/Tokyo', 'change');
      set('[data-env-locale]', 'auto', 'change');
      set('[data-env-screen]', 'auto', 'change');
      return true;
    })()`);
    await accounts.evaluate(`document.getElementById('add-account').click()`);
    const accountA = await waitUntil(async () => {
      const state = await listAccountState(accounts);
      return state.accounts.find((a) => a.alias === '合成账号 A（固定节点）') || null;
    }, 15000);
    if (!accountA) {
      const addErr = await accounts.evaluate(`document.getElementById('add-error')?.textContent || ''`);
      throw new Error(`account A creation failed: ${sanitizeForOutput(addErr)}`);
    }
    await accounts.waitFor(`Boolean(document.querySelector('[data-env-form="${accountA.id}"]'))`, 8000);
    const aInitial = (await listAccountState(accounts)).accounts.find((a) => a.id === accountA.id);
    const derivedA = deriveBrowserProfile(accountA.id);
    check(
      'new account is configured before login opens; fixed node saved with auth metadata only',
      aInitial.network.mode === 'fixed' && aInitial.network.node.protocol === 'http'
        && aInitial.network.node.host === '127.0.0.1' && aInitial.network.node.port === proxyPort
        && aInitial.network.node.hasAuth === true && aInitial.timezone === 'Asia/Tokyo'
        && aInitial.browser.locale === 'ja-JP' && aInitial.browser.localeAuto === true
        && aInitial.browser.screen.width === derivedA.screen.width && aInitial.browser.screen.height === derivedA.screen.height
        && aInitial.environment.locale === 'ja-JP' && aInitial.environment.screen.width === derivedA.screen.width,
      `node=${aInitial.network.node.protocol}://${aInitial.network.node.host}:${aInitial.network.node.port} hasAuth=${aInitial.network.node.hasAuth} locale=${aInitial.environment.locale} screen=${aInitial.environment.screen.width}x${aInitial.environment.screen.height}`,
    );
    const targetA = await waitNewCloudTarget(app, targetUrl, [legacyTarget.id]);
    requireCheck('new account opens its cloud window', Boolean(targetA), targetA?.url || 'missing');
    const pageA = await connectPage(targetA);
    clients.push(pageA);
    const earlyA = await readEarly(pageA);
    const proxyAuthReady = await waitUntil(() => proxy.state.authorized >= 1, 8000);
    check(
      'fixed HTTP proxy with encrypted auth is actually used (auth challenge answered, target got proxy marker)',
      Boolean(proxyAuthReady) && proxy.state.challenges >= 1 && proxy.state.authorized >= 1 && proxy.state.routes.includes('/cloud')
        && target.hits.some((h) => h.path === '/cloud' && h.proxy === 'http-auth-e2e'),
      `challenges=${proxy.state.challenges} authorized=${proxy.state.authorized} routes=${proxy.state.routes.join(',')}`,
    );
    check(
      'account A gets actual JS Asia/Tokyo timezone (no DST drift), ja-JP locale, per-account screen/hardware fields',
      earlyA.tz === 'Asia/Tokyo' && earlyA.offsetSummer === -540 && earlyA.offsetWinter === -540
        && earlyA.hourSummer === 21 && earlyA.hourWinter === 21
        && earlyA.lang === 'ja-JP' && Array.isArray(earlyA.langs) && earlyA.langs[0] === 'ja-JP'
        && earlyA.sw === aInitial.environment.screen.width && earlyA.sh === aInitial.environment.screen.height
        && earlyA.aw === aInitial.environment.screen.width && earlyA.ah === aInitial.environment.screen.availHeight
        && earlyA.hc === aInitial.environment.hardwareConcurrency && earlyA.dm === aInitial.environment.deviceMemory
        && /Chrome\/\d+/.test(earlyA.ua) && !/Electron\//.test(earlyA.ua),
      `tz=${earlyA.tz} offsets=${earlyA.offsetSummer}/${earlyA.offsetWinter} lang=${earlyA.lang} screen=${earlyA.sw}x${earlyA.sh} hc=${earlyA.hc} dm=${earlyA.dm}`,
    );
    const aRequest = await waitUntil(() => target.hits.findLast((h) => h.path === '/cloud' && h.proxy === 'http-auth-e2e'), 5000);
    check(
      'account A request carries ja-JP Accept-Language and plain Chrome UA through proxy',
      Boolean(aRequest) && /^ja-JP/.test(aRequest.acceptLanguage) && /Chrome\/\d+/.test(aRequest.userAgent) && !/Electron\//.test(aRequest.userAgent),
      aRequest ? `accept=${aRequest.acceptLanguage.split(',')[0]}` : 'no proxied request',
    );
    await setCookieFor(pageA, targetOrigin, 'e2e_partition_probe', 'account-a-only');
    const cookiesA1 = await cookiesFor(pageA, targetOrigin);
    const cookiesL1 = await cookiesFor(legacyPage, targetOrigin);
    check(
      'two accounts keep isolated login partitions (persist:muse-<uuid> cookies do not cross)',
      cookiesA1.some((c) => c.name === 'e2e_partition_probe' && c.value === 'account-a-only')
        && !cookiesA1.some((c) => c.value === 'legacy-l-only')
        && cookiesL1.some((c) => c.name === 'e2e_partition_probe' && c.value === 'legacy-l-only')
        && !cookiesL1.some((c) => c.value === 'account-a-only'),
      `A=${cookiesA1.filter((c) => c.name === 'e2e_partition_probe').map((c) => c.value).join('|')} L=${cookiesL1.filter((c) => c.name === 'e2e_partition_probe').map((c) => c.value).join('|')}`,
    );

    // Secret handling: no plaintext in accounts.json, encrypted vault, renderer list/DOM or logs.
    const accountsJsonText = fs.readFileSync(path.join(USER_DATA, 'accounts.json'), 'utf8');
    const secretsPath = path.join(USER_DATA, 'account-proxy-secrets.json');
    const secretsText = fs.readFileSync(secretsPath, 'utf8');
    const listJson = JSON.stringify(await listAccountState(accounts));
    const accountsDom = await accounts.evaluate(`document.body.innerText`);
    check(
      'proxy credentials never appear in accounts.json, plaintext secret store, IPC list, DOM or process logs',
      !accountsJsonText.includes(proxySecret) && !accountsJsonText.includes(proxyUser)
        && !secretsText.includes(proxySecret) && !secretsText.includes(proxyUser)
        && !listJson.includes(proxySecret) && !listJson.includes(proxyUser)
        && !accountsDom.includes(proxySecret) && !accountsDom.includes(proxyUser)
        && !app.getLog().includes(proxySecret) && !app.getLog().includes(proxyUser)
        && secretsText.includes(accountA.id),
      `secretStoreEncrypted=${secretsText.includes(accountA.id)} listHasHasAuth=${JSON.parse(listJson).accounts.find((a) => a.id === accountA.id)?.network?.node?.hasAuth === true}`,
    );

    // Campus bridge opens/focuses the same account window and preserves env.
    const statusA1 = (await runtimeStatus(accounts)).find((s) => s.accountId === accountA.id);
    const campusOpenExisting = await app.main.evaluate(`window.campusDesktop.openCloudChat({ providerId: 'muse', accountUuid: ${JSON.stringify(accountA.id)} })`);
    const statusA2 = (await runtimeStatus(accounts)).find((s) => s.accountId === accountA.id);
    check(
      'campus dialogue bridge opens/focuses the same account window without changing env',
      campusOpenExisting?.ok === true && statusA1?.windowId === statusA2?.windowId && statusA1?.open === true
        && (await pageA.evaluate(`window.__early.tz`)) === 'Asia/Tokyo',
      `windowId=${statusA1?.windowId}`,
    );

    // 3) Settings change while open: current window unchanged, next open recreates with new env + proxy + same partition.
    await accounts.evaluate(`(() => {
      const f = document.querySelector('[data-env-form="${accountA.id}"]');
      const tz = f.querySelector('[data-env-timezone]');
      tz.value = 'Europe/London';
      tz.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await accounts.evaluate(`document.querySelector('[data-env-save="${accountA.id}"]').click()`);
    const aUpdated = await waitUntil(async () => {
      const a = (await listAccountState(accounts)).accounts.find((x) => x.id === accountA.id);
      return a && a.timezone === 'Europe/London' && a.settingsRevision === 1 ? a : null;
    }, 10000);
    requireCheck(
      'editing existing account timezone while keeping blank auth preserves hasAuth and bumps revision',
      Boolean(aUpdated) && aUpdated.network.mode === 'fixed' && aUpdated.network.node.hasAuth === true
        && aUpdated.browser.locale === 'en-GB' && aUpdated.browser.localeAuto === true
        && aUpdated.browser.screen.width === derivedA.screen.width && aUpdated.browser.screen.height === derivedA.screen.height,
      aUpdated ? `locale=${aUpdated.browser.locale} revision=${aUpdated.settingsRevision}` : 'not updated',
    );
    const statusBeforeNext = (await runtimeStatus(accounts)).find((s) => s.accountId === accountA.id);
    check(
      'settings change does not alter the currently open account window (applies next open)',
      statusBeforeNext?.windowId === statusA1?.windowId && statusBeforeNext?.open === true
        && (await pageA.evaluate(`window.__early.tz`)) === 'Asia/Tokyo',
      `windowId=${statusBeforeNext?.windowId} currentTz=${await pageA.evaluate(`window.__early.tz`)}`,
    );
    const oldATargetId = targetA.id;
    const reopenCampus = await app.main.evaluate(`window.campusDesktop.openCloudChat({ providerId: 'muse', accountUuid: ${JSON.stringify(accountA.id)} })`);
    const targetA2 = await waitNewCloudTarget(app, targetUrl, [legacyTarget.id, oldATargetId], null, 20000);
    await waitUntil(async () => !(await listPages(app.port)).some((t) => t.id === oldATargetId), 8000);
    requireCheck('next open from campus bridge recreates account window with new settings', Boolean(reopenCampus?.ok) && Boolean(targetA2), `target=${targetA2?.id?.slice(0, 8)}`);
    const pageA2 = await connectPage(targetA2);
    clients.push(pageA2);
    const earlyA2 = await readEarly(pageA2);
    const targetAIdAfter = targetA2.id;
    const statusAfterReopen = (await runtimeStatus(accounts)).find((s) => s.accountId === accountA.id);
    check(
      'next open applies Europe/London timezone + en-GB locale + same stable screen via fixed node with auth',
      earlyA2.tz === 'Europe/London' && earlyA2.offsetSummer === -60 && earlyA2.offsetWinter === 0
        && earlyA2.hourSummer === 13 && earlyA2.hourWinter === 12
        && earlyA2.lang === 'en-GB' && earlyA2.langs[0] === 'en-GB'
        && earlyA2.sw === aUpdated.browser.screen.width && earlyA2.sh === aUpdated.browser.screen.height
        && earlyA2.hc === aUpdated.browser.hardwareConcurrency && earlyA2.dm === aUpdated.browser.deviceMemory
        && target.hits.some((h) => h.path === '/cloud' && h.proxy === 'http-auth-e2e' && /^en-GB/.test(h.acceptLanguage))
        && statusAfterReopen?.windowId !== statusA1?.windowId,
      `tz=${earlyA2.tz} lang=${earlyA2.lang} windowId=${statusAfterReopen?.windowId}`,
    );
    const cookiesA2 = await cookiesFor(pageA2, targetOrigin);
    check(
      'login partition persists across settings change and window recreation',
      cookiesA2.some((c) => c.name === 'e2e_partition_probe' && c.value === 'account-a-only'),
      cookiesA2.filter((c) => c.name === 'e2e_partition_probe').map((c) => c.value).join('|'),
    );

    // Reopen from account manager after closing the window.
    await closeCdpTarget(app.port, targetAIdAfter);
    await waitUntil(async () => !(await listPages(app.port)).some((t) => t.id === targetAIdAfter), 8000);
    await accounts.waitFor(`Boolean(document.querySelector('[data-open="${accountA.id}"]'))`, 5000);
    const pagesBeforeRace = new Set((await listPages(app.port)).map((t) => t.id));
    const raceOpen = await accounts.evaluate(`Promise.all([
      window.campusAccounts.open(${JSON.stringify(accountA.id)}),
      window.campusAccounts.open(${JSON.stringify(accountA.id)})
    ])`);
    const targetA3 = await waitNewCloudTarget(app, targetUrl, [...pagesBeforeRace]);
    requireCheck('account manager reopens account A', Boolean(targetA3), targetA3?.url || 'missing');
    await sleep(700);
    const raceNewCloudTargets = (await cloudTargets(app, targetUrl)).filter((t) => !pagesBeforeRace.has(t.id));
    const raceStatus = (await runtimeStatus(accounts)).find((s) => s.accountId === accountA.id);
    check(
      'concurrent open requests for one account are serialized to a single window',
      Array.isArray(raceOpen) && raceOpen.every((r) => r?.ok === true)
        && raceNewCloudTargets.length === 1 && raceStatus?.open === true,
      `newTargets=${raceNewCloudTargets.length} windowId=${raceStatus?.windowId}`,
    );
    const pageA3 = await connectPage(targetA3);
    clients.push(pageA3);
    const earlyA3 = await readEarly(pageA3);
    const cookiesA3 = await cookiesFor(pageA3, targetOrigin);
    check(
      'account manager reopen is consistent (Europe/London, en-GB, proxy route, partition cookie)',
      earlyA3.tz === 'Europe/London' && earlyA3.lang === 'en-GB'
        && target.hits.some((h) => h.path === '/cloud' && h.proxy === 'http-auth-e2e')
        && cookiesA3.some((c) => c.name === 'e2e_partition_probe' && c.value === 'account-a-only'),
      `tz=${earlyA3.tz} lang=${earlyA3.lang}`,
    );

    // 4) Same-account popup inherits proxy, timezone, language, screen and login partition.
    await pageA3.evaluate(`window.open(location.href + '?popup=1', 'muse-e2e-popup'); true`);
    const popupTarget = await waitUntil(async () => {
      const pages = await listPages(app.port);
      return pages.find((t) => t.url.startsWith(targetUrl) && t.url.includes('?popup=1'));
    }, 15000);
    requireCheck('same-account popup opens', Boolean(popupTarget), popupTarget?.url || 'missing');
    const popupPage = await connectPage(popupTarget);
    clients.push(popupPage);
    const earlyPopup = await readEarly(popupPage);
    const popupRequest = await waitUntil(() => target.hits.find((h) => h.path === '/cloud?popup=1' && h.proxy === 'http-auth-e2e'), 8000);
    const cookiesPopup = await cookiesFor(popupPage, targetOrigin);
    check(
      'popup gets the same timezone/locale/screen/UA and proxy route as its account window',
      earlyPopup.tz === 'Europe/London' && earlyPopup.lang === 'en-GB'
        && earlyPopup.sw === aUpdated.browser.screen.width && earlyPopup.sh === aUpdated.browser.screen.height
        && earlyPopup.hc === aUpdated.browser.hardwareConcurrency && earlyPopup.dm === aUpdated.browser.deviceMemory
        && /Chrome\/\d+/.test(earlyPopup.ua) && !/Electron\//.test(earlyPopup.ua)
        && Boolean(popupRequest) && /^en-GB/.test(popupRequest.acceptLanguage)
        && /Chrome\/\d+/.test(popupRequest.userAgent) && !/Electron\//.test(popupRequest.userAgent)
        && cookiesPopup.some((c) => c.name === 'e2e_partition_probe' && c.value === 'account-a-only'),
      `tz=${earlyPopup.tz} lang=${earlyPopup.lang} screen=${earlyPopup.sw}x${earlyPopup.sh} hc=${earlyPopup.hc} dm=${earlyPopup.dm} accept=${popupRequest?.acceptLanguage?.split(',')[0] || ''} cookie=${cookiesPopup.some((c) => c.value === 'account-a-only')} ua=${earlyPopup.ua}`,
    );
    await closeCdpTarget(app.port, popupTarget.id);

    // 5) SOCKS5 fixed node protocol E2E (no auth).
    const socksBefore = socks.state.forwarded;
    const targetBeforeS = target.hits.length;
    const createS = await accounts.evaluate(`window.campusAccounts.create({
      alias: '合成账号 S（SOCKS5）',
      network: { mode: 'fixed', node: { protocol: 'socks5', host: '127.0.0.1', port: ${socksPort} } },
      timezone: 'UTC',
      browser: { locale: 'auto', screen: 'auto' }
    })`);
    requireCheck('SOCKS5 fixed-node account created', createS?.ok === true, createS?.ok ? '' : sanitizeForOutput(createS?.error));
    const accountS = createS.account;
    const targetS = await waitNewCloudTarget(app, targetUrl, [legacyTarget.id, targetAIdAfter, targetA3.id]);
    requireCheck('SOCKS5 account cloud window opens', Boolean(targetS), targetS?.url || 'missing');
    const pageS = await connectPage(targetS);
    clients.push(pageS);
    const earlyS = await readEarly(pageS);
    const targetSWait = await waitUntil(() => target.hits.length > targetBeforeS, 5000);
    check(
      'SOCKS5 fixed node actually tunnels traffic (handshake/forward) and applies UTC timezone/environment',
      socks.state.forwarded > socksBefore && Boolean(targetSWait)
        && earlyS.tz === 'UTC' && earlyS.offsetSummer === 0 && earlyS.offsetWinter === 0
        && earlyS.lang === 'en-US'
        && earlyS.sw === accountS.environment.screen.width && earlyS.sh === accountS.environment.screen.height,
      `socksHandshakes=${socks.state.handshakes} forwarded=${socks.state.forwarded} tz=${earlyS.tz} lang=${earlyS.lang}`,
    );
    await closeCdpTarget(app.port, targetS.id);

    // 6) Invalid config via UI shows actionable reason and creates no account/window.
    const accountsBeforeInvalid = (await listAccountState(accounts)).accounts.length;
    const cloudIdsBeforeInvalid = new Set((await listPages(app.port)).map((t) => t.id));
    await accounts.evaluate(`(() => {
      document.getElementById('new-alias').value = '配置错误（合成）';
      const f = document.getElementById('new-env-fields');
      const set = (sel, val, evt) => { const el = f.querySelector(sel); if (!el) throw new Error('missing ' + sel); el.value = val; if (evt) el.dispatchEvent(new Event(evt, { bubbles: true })); };
      set('[data-env-mode]', 'fixed', 'change');
      set('[data-env-protocol]', 'http', 'change');
      set('[data-env-host]', '127.0.0.1', 'input');
      set('[data-env-port]', '', 'input');
      return true;
    })()`);
    await accounts.evaluate(`document.getElementById('add-account').click()`);
    const invalidShown = await accounts.waitFor(`Boolean(document.getElementById('add-error') && !document.getElementById('add-error').hidden && /固定节点|端口|协议|无效/.test(document.getElementById('add-error').textContent))`, 8000);
    const invalidText = await accounts.evaluate(`document.getElementById('add-error')?.textContent || ''`);
    const accountsAfterInvalid = (await listAccountState(accounts)).accounts.length;
    const cloudIdsAfterInvalid = (await listPages(app.port)).map((t) => t.id);
    check(
      'invalid node config fails closed with actionable reason (no account, no window opened)',
      invalidShown && accountsAfterInvalid === accountsBeforeInvalid
        && cloudIdsAfterInvalid.every((id) => cloudIdsBeforeInvalid.has(id)),
      `${sanitizeForOutput(invalidText)} accounts=${accountsBeforeInvalid}->${accountsAfterInvalid}`,
    );

    // 7) Fixed node failure: browser must not fall back to direct; error page and UI reason are actionable.
    const targetHitsBeforeDead = target.hits.length;
    const createC = await accounts.evaluate(`window.campusAccounts.create({
      alias: '合成账号 C（代理故障）',
      network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: ${deadPort} } },
      timezone: 'Asia/Tokyo',
      browser: { locale: 'auto', screen: 'auto' }
    })`);
    requireCheck('dead-node account saved and window setup starts', createC?.ok === true, createC?.ok ? '' : sanitizeForOutput(createC?.error));
    const accountC = createC.account;
    const cError = await waitUntil(async () => {
      const status = (await runtimeStatus(accounts)).find((s) => s.accountId === accountC.id);
      return status && status.lastError ? status.lastError : null;
    }, 15000);
    check(
      'dead fixed node yields actionable error, no direct target request',
      Boolean(cError) && /固定节点/.test(cError) && /不会改用直连/.test(cError) && /节点与浏览器环境/.test(cError),
      sanitizeForOutput(cError || 'no error recorded'),
    );
    await sleep(900);
    const deadTargetHits = target.hits.slice(targetHitsBeforeDead).filter((h) => h.path.startsWith('/cloud'));
    const errorTarget = await waitUntil(async () => {
      const pages = await listPages(app.port);
      return pages.find((t) => t.url.startsWith('data:text/html'));
    }, 8000);
    let errorPageText = '';
    if (errorTarget) {
      const errorPage = await connectPage(errorTarget);
      clients.push(errorPage);
      await errorPage.waitFor(`Boolean(document.body && document.body.innerText)`, 5000);
      errorPageText = await errorPage.evaluate(`document.body.innerText`);
    }
    const errorInUi = await accounts.waitFor(`/不会改用直连/.test(document.querySelector('[data-id="${accountC.id}"] [data-account-last-error]')?.textContent || '') || /不会改用直连/.test(document.querySelector('[data-id="${accountC.id}"] [data-account-last-error]')?.textContent || '')`, 8000);
    check(
      'fixed-node failure renders actionable local error page and account card reason; zero direct hits',
      deadTargetHits.length === 0 && Boolean(errorTarget)
        && /固定节点/.test(errorPageText) && /不会改用直连|已阻止直连/.test(errorPageText) && /节点与浏览器环境/.test(errorPageText)
        && Boolean(errorInUi),
      `directHits=${deadTargetHits.length} errorPage=${Boolean(errorTarget)} ui=${Boolean(errorInUi)}`,
    );
    if (errorTarget) await closeCdpTarget(app.port, errorTarget.id);

    // 8) Restart app with same isolated userData: configs/vault persist and decrypt after restart.
    processLogs.push(app.getLog());
    await app.stop();
    app = null;
    for (const client of clients.splice(0)) {
      try { client.close(); } catch { /* ignore */ }
    }
    accounts = null;
    proxy.state.hits = 0;
    proxy.state.challenges = 0;
    proxy.state.authorized = 0;
    proxy.state.routes = [];
    app = await launchElectron({ userData: USER_DATA, targetUrl });
    const reopened = await openAccountsWindow(app);
    accounts = reopened.page;
    clients.push(accounts);
    const afterRestart = await listAccountState(accounts);
    const aRestart = afterRestart.accounts.find((a) => a.id === accountA.id);
    const lRestart = afterRestart.accounts.find((a) => a.id === legacyId);
    check(
      'restart keeps legacy/new accounts, network/timezone/browser settings and hasAuth flags',
      aRestart?.timezone === 'Europe/London' && aRestart?.network?.node?.hasAuth === true
        && aRestart?.browser?.locale === 'en-GB' && aRestart?.browser?.screen?.width === derivedA.screen.width
        && lRestart?.network?.mode === 'direct' && lRestart?.timezone === 'America/New_York'
        && lRestart?.browser?.screen?.width === 1920 && lRestart?.browser?.locale === 'en-US',
      `A=${aRestart?.timezone}/${aRestart?.browser?.locale} L=${lRestart?.timezone}/${lRestart?.network?.mode}`,
    );
    const targetHitsBeforeRestartOpen = target.hits.length;
    await accounts.evaluate(`document.querySelector('[data-open="${accountA.id}"]').click()`);
    const targetARestart = await waitNewCloudTarget(app, targetUrl);
    if (!targetARestart) {
      const statusDebug = await runtimeStatus(accounts);
      const listDebug = await listAccountState(accounts);
      const directOpenDebug = await accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(accountA.id)})`);
      console.error('RESTART_DEBUG', JSON.stringify({
        status: statusDebug.find((s) => s.accountId === accountA.id),
        lastError: listDebug.accounts.find((a) => a.id === accountA.id)?.lastError,
        directOpenDebug,
      }));
    }
    requireCheck('account A reopens after restart with persisted encrypted auth', Boolean(targetARestart), targetARestart?.url || 'missing');
    const pageARestart = await connectPage(targetARestart);
    clients.push(pageARestart);
    const earlyARestart = await readEarly(pageARestart);
    const proxyAuthAfterRestart = await waitUntil(() => proxy.state.authorized >= 1, 8000);
    check(
      'after restart fixed-node auth decrypts from OS secure storage, proxy route works, env stays stable',
      Boolean(proxyAuthAfterRestart) && earlyARestart.tz === 'Europe/London' && earlyARestart.lang === 'en-GB'
        && earlyARestart.sw === derivedA.screen.width && earlyARestart.sh === derivedA.screen.height
        && target.hits.slice(targetHitsBeforeRestartOpen).some((h) => h.path === '/cloud' && h.proxy === 'http-auth-e2e')
        && proxy.state.challenges >= 1,
      `authorized=${proxy.state.authorized} tz=${earlyARestart.tz} lang=${earlyARestart.lang} screen=${earlyARestart.sw}x${earlyARestart.sh}`,
    );

    // 9) Corrupted encrypted credential (after restart): open fails closed with actionable reason and zero direct fallback.
    await closeCdpTarget(app.port, targetARestart.id);
    await waitUntil(async () => {
      const status = (await runtimeStatus(accounts)).find((s) => s.accountId === accountA.id);
      return status && !status.open;
    }, 8000);
    processLogs.push(app.getLog());
    await app.stop();
    app = null;
    for (const client of clients.splice(0)) {
      try { client.close(); } catch { /* ignore */ }
    }
    accounts = null;
    const secretsRaw = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    secretsRaw.entries[accountA.id] = Buffer.from('corrupted-synthetic-ciphertext').toString('base64');
    fs.writeFileSync(secretsPath, JSON.stringify(secretsRaw, null, 2), { mode: 0o600 });
    app = await launchElectron({ userData: USER_DATA, targetUrl });
    const corruptOpened = await openAccountsWindow(app);
    accounts = corruptOpened.page;
    clients.push(accounts);
    const hitsBeforeCorrupt = target.hits.length;
    const proxyHitsBeforeCorrupt = proxy.state.hits;
    const corruptOpen = await accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(accountA.id)})`);
    await sleep(900);
    const corruptStatus = (await runtimeStatus(accounts)).find((s) => s.accountId === accountA.id);
    check(
      'missing/corrupted encrypted proxy auth fails closed with actionable reason and no window/direct fallback',
      corruptOpen?.ok === false && /代理认证|无法解密|重新填写|不会改用直连/.test(corruptOpen?.error || '')
        && corruptStatus?.open === false
        && target.hits.length === hitsBeforeCorrupt && proxy.state.hits === proxyHitsBeforeCorrupt,
      sanitizeForOutput(corruptOpen?.error || ''),
    );
    const campusCorrupt = await app.main.evaluate(`window.campusDesktop.openCloudChat({ providerId: 'muse', accountUuid: ${JSON.stringify(accountA.id)} })`);
    const campusNoticeShown = await app.main.waitFor(`Boolean(document.getElementById('mcc-desktop-notice') && /代理认证|无法解密|不会改用直连/.test(document.getElementById('mcc-desktop-notice').textContent))`, 5000);
    const campusNoticeText = await app.main.evaluate(`document.getElementById('mcc-desktop-notice')?.textContent || ''`);
    check(
      'campus dialogue bridge failure shows actionable reason in the campus page and opens no window',
      campusCorrupt?.ok === false && /代理认证|无法解密|重新填写|不会改用直连/.test(campusCorrupt?.error || '')
        && Boolean(campusNoticeShown) && target.hits.length === hitsBeforeCorrupt && proxy.state.hits === proxyHitsBeforeCorrupt,
      sanitizeForOutput(campusNoticeText || campusCorrupt?.error || ''),
    );

    const finalLog = app.getLog();
    const combinedLogs = [...processLogs, finalLog].join('\n');
    check(
      'synthetic proxy credential never printed to Electron stdout/stderr',
      !combinedLogs.includes(proxySecret) && !combinedLogs.includes(proxyUser),
      `logBytes=${combinedLogs.length}`,
    );
  } catch (error) {
    failed += 1;
    console.error(`\nE2E aborted: ${error?.stack || error}`);
    if (DEBUG && app) console.error(app.getLog().slice(-3000));
  } finally {
    for (const client of clients) {
      try { client.close(); } catch { /* ignore */ }
    }
    if (app) {
      try { await app.stop(); } catch { /* ignore */ }
    }
    for (const server of [target.server, proxy.server, socks.server]) {
      try { server.close(); } catch { /* ignore */ }
    }
    if (!DEBUG) {
      try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.rmSync(APP_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
    } else {
      console.log(`kept temp dirs under ${BASE_DIR} (userData=${ USER_DATA })`);
    }
  }
  console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${results.filter((r) => r.ok).length}/${results.length}`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
