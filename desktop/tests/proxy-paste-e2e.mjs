#!/usr/bin/env node
// Real Electron E2E for account-manager proxy node paste + connection test.
//
//   node desktop/tests/proxy-paste-e2e.mjs
//
// Safety: synthetic accounts only; local mock HTTP auth proxies + local mock
// IP echo/cloud/redirect targets; isolated Electron userData under the OS temp
// directory; app source copied to a local disk temp dir. Never touches real
// AppData, real Muse accounts/logins, old 叠号 data, or the installed app.
// The isolated test Electron instance uses an ephemeral loopback-only CDP port
// (never a public/fixed debug port); the visible preview launcher uses none.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect } from '../../campus/frontend/test/cdp-client.mjs';
import { checkElectronMainDependencies, copyRuntimeDependencies } from './e2e-runtime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_DIR = process.env.MUSE_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-desktop-env-test');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const APP_DIR = path.join(BASE_DIR, 'app-proxy-paste');
const RUN_ID = `${Date.now()}-${process.pid}`;
const USER_DATA = path.join(BASE_DIR, `userdata-proxy-paste-${RUN_ID}`);
const ID_A = 'a1111111-1111-4111-8111-111111111111';
const ID_B = 'b2222222-2222-4222-8222-222222222222';
const TEST_IP = '203.0.113.77';

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  const safeDetail = detail == null ? '' : String(detail).replace(/[\r\n\t]+/g, ' ').slice(0, 200);
  results.push({ name, ok: Boolean(ok), detail: safeDetail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${safeDetail ? ` — ${safeDetail}` : ''}`);
  return Boolean(ok);
}
function requireCheck(name, ok, detail = '') {
  if (!check(name, ok, detail)) throw new Error(`check failed: ${name}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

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

function sanitizeForOutput(text) {
  return String(text ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 220);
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

function makeCloudServer() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push({
      path: req.url,
      proxy: typeof req.headers['x-e2e-proxy'] === 'string' ? req.headers['x-e2e-proxy'] : null,
      at: Date.now(),
    });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>muse-e2e-cloud</title></head><body>muse-e2e-cloud</body></html>');
  });
  return { server, hits };
}

function makeEchoServer() {
  const state = {
    mode: 'ok',
    delayMs: 0,
    redirectTarget: '',
    hits: [],
  };
  const server = http.createServer((req, res) => {
    state.hits.push({
      path: req.url,
      proxy: typeof req.headers['x-e2e-proxy'] === 'string' ? req.headers['x-e2e-proxy'] : null,
      at: Date.now(),
    });
    const respond = () => {
      if (state.mode === 'redirect') {
        res.writeHead(302, {
          location: state.redirectTarget,
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        });
        res.end('');
        return;
      }
      if (state.mode === 'error') {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('synthetic echo error');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ip: TEST_IP }));
    };
    if (state.delayMs > 0 && state.mode === 'delay') {
      setTimeout(respond, state.delayMs);
    } else {
      respond();
    }
  });
  return { server, state };
}

function makeRedirectCounter() {
  const state = { hits: [] };
  const server = http.createServer((req, res) => {
    state.hits.push({ path: req.url, at: Date.now() });
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('redirect-target-should-not-be-fetched');
  });
  return { server, state };
}

function makeAuthHttpProxy({ id, user, pass, allowedPorts }) {
  const expectedAuth = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  const state = { hits: 0, challenges: 0, authorized: 0, routes: [], unauthorizedWithAuth: 0 };
  const server = http.createServer((req, res) => {
    state.hits += 1;
    if (req.headers['proxy-authorization'] !== expectedAuth) {
      state.challenges += 1;
      if (req.headers['proxy-authorization']) state.unauthorizedWithAuth += 1;
      res.writeHead(407, {
        'proxy-authenticate': 'Basic realm="muse-proxy-paste-e2e"',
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
    if (targetUrl.hostname !== '127.0.0.1' || !allowedPorts.includes(Number(targetUrl.port))) {
      res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('mock proxy only routes to local allowed targets');
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    headers.host = `127.0.0.1:${targetUrl.port}`;
    headers['x-e2e-proxy'] = id;
    state.routes.push(`${targetUrl.pathname}${targetUrl.search}`);
    const upstream = http.request({
      host: '127.0.0.1',
      port: Number(targetUrl.port),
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
  // CONNECT support (same auth + allowed target ports) so auto protocol
  // detection and real HTTPS-style tunneling can be exercised locally.
  server.on('connect', (req, clientSocket, head) => {
    state.hits += 1;
    if (req.headers['proxy-authorization'] !== expectedAuth) {
      state.challenges += 1;
      if (req.headers['proxy-authorization']) state.unauthorizedWithAuth += 1;
      clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="muse-proxy-paste-e2e"\r\nContent-Length: 0\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    state.authorized += 1;
    let targetHost;
    let targetPort;
    try {
      const targetUrl = new URL(`http://${req.url}`);
      targetHost = targetUrl.hostname;
      targetPort = Number(targetUrl.port);
    } catch {
      clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    if (targetHost !== '127.0.0.1' || !allowedPorts.includes(targetPort)) {
      clientSocket.write('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
      clientSocket.destroy();
      return;
    }
    const upstream = net.connect(targetPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
    upstream.on('error', () => { try { clientSocket.destroy(); } catch { /* ignore */ } });
    clientSocket.on('error', () => { try { upstream.destroy(); } catch { /* ignore */ } });
  });
  return { server, state };
}

function makeSocks5Proxy(targetPort) {
  const state = { connections: 0, handshakes: 0, forwarded: 0 };
  const server = net.createServer((socket) => {
    state.connections += 1;
    let buffer = Buffer.alloc(0);
    let phase = 'greeting';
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
      if (phase !== 'request') return;
      if (buffer.length < 4) return;
      if (buffer[0] !== 5 || buffer[1] !== 1) { fail(); return; }
      const atyp = buffer[3];
      let addrEnd;
      if (atyp === 1) addrEnd = 8;
      else if (atyp === 3) {
        if (buffer.length < 5) return;
        addrEnd = 5 + buffer[4];
      } else if (atyp === 4) addrEnd = 20;
      else { fail(); return; }
      if (buffer.length < addrEnd + 2) return;
      const reqPort = buffer.readUInt16BE(addrEnd);
      const extra = buffer.subarray(addrEnd + 2);
      buffer = Buffer.alloc(0);
      if (reqPort !== targetPort) {
        socket.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
        return;
      }
      phase = 'connecting';
      const upstream = net.connect(targetPort, '127.0.0.1', () => {
        state.forwarded += 1;
        socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (extra?.length) upstream.write(extra);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      upstream.on('error', fail);
      socket.on('close', () => { try { upstream.destroy(); } catch { /* ignore */ } });
    });
  });
  return { server, state };
}

async function launchElectron({ userData, targetUrl, echoUrl }) {
  const port = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = userData;
  env.MUSE_CAMPUS_CLOUD_URL = targetUrl;
  env.MUSE_CAMPUS_PROXY_TEST_ECHO_URL = echoUrl;
  env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
  checkElectronMainDependencies(APP_DIR);
  const child = spawn(
    ELECTRON_EXE,
    [APP_DIR, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', '--disable-gpu'],
    { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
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
  if (!mainTarget) throw new Error(`Electron main window did not appear (logs: ${sanitizeForOutput(log.slice(-800))})`);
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
  await page.waitFor('document.querySelectorAll(".card").length === 2', 10000);
  return page;
}

function readFileIfExists(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}
function accountFilesSnapshot() {
  const accounts = path.join(USER_DATA, 'accounts.json');
  const secrets = path.join(USER_DATA, 'account-proxy-secrets.json');
  const accountsText = readFileIfExists(accounts);
  const secretsText = readFileIfExists(secrets);
  return {
    accountsText,
    secretsText,
    hash: sha256(`${accountsText ?? '<missing>'}\0${secretsText ?? '<missing>'}`),
  };
}
async function listAccountState(accounts) {
  return accounts.evaluate('window.campusAccounts.list()');
}
async function runtimeStatus(accounts) {
  return accounts.evaluate('window.campusAccounts.runtimeStatus()');
}
async function openAccount(accounts, id) {
  return accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(id)})`);
}
async function waitCloudTarget(app, predicate = () => true) {
  return waitUntil(async () => {
    const pages = await listPages(app.port);
    return pages.find((t) => t.type === 'page' && t.url.startsWith('http://127.0.0.1:') && t.url.includes('/cloud') && predicate(t));
  }, 15000, 200);
}
async function formValues(accounts, id) {
  return accounts.evaluate(`(() => {
    const scope = document.querySelector('[data-env-form="${id}"]');
    const pick = (sel) => scope.querySelector(sel)?.value ?? null;
    return {
      protocol: pick('[data-env-protocol]'),
      protocolText: scope.querySelector('[data-env-protocol]')?.selectedOptions?.[0]?.textContent || '',
      host: pick('[data-env-host]'),
      port: pick('[data-env-port]'),
      username: pick('[data-env-username]'),
      password: pick('[data-env-password]'),
      clearAuth: Boolean(scope.querySelector('[data-env-clear-auth]')?.checked),
      pasteInput: pick('[data-env-paste-input]'),
      pasteStatus: scope.querySelector('[data-env-paste-status]')?.textContent || '',
      pasteStatusHidden: Boolean(scope.querySelector('[data-env-paste-status]')?.hidden),
      testResult: scope.querySelector('[data-env-test-result]')?.textContent || '',
      testResultHidden: Boolean(scope.querySelector('[data-env-test-result]')?.hidden),
      testHint: scope.querySelector('[data-env-test-hint]')?.textContent || '',
      envError: scope.querySelector('[data-env-error]')?.textContent || '',
      envErrorHidden: Boolean(scope.querySelector('[data-env-error]')?.hidden),
      savedNode: scope.querySelector('.env-node-fields')?.dataset.envSavedNode || '',
      hasAuth: scope.querySelector('.env-node-fields')?.dataset.envHasAuth || '',
    };
  })()`);
}
async function pasteViaEvent(accounts, id, text) {
  return accounts.evaluate(`(() => {
    const scope = document.querySelector('[data-env-form="${id}"]');
    const input = scope.querySelector('[data-env-paste-input]');
    const status = scope.querySelector('[data-env-paste-status]');
    status.textContent = ''; status.hidden = true;
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('paste', { bubbles: true }));
    return true;
  })()`);
}
async function pasteViaButton(accounts, id, text) {
  return accounts.evaluate(`(() => {
    const scope = document.querySelector('[data-env-form="${id}"]');
    const input = scope.querySelector('[data-env-paste-input]');
    const status = scope.querySelector('[data-env-paste-status]');
    status.textContent = ''; status.hidden = true;
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    scope.querySelector('[data-env-paste-parse]').click();
    return true;
  })()`);
}
async function clickTest(accounts, id) {
  return accounts.evaluate(`document.querySelector('[data-env-form="${id}"] [data-env-test]').click()`);
}
async function clickSave(accounts, id) {
  return accounts.evaluate(`document.querySelector('[data-env-form="${id}"] [data-env-save]').click()`);
}
async function setCookie(page, url, name, value) {
  await page.cdp.send('Network.enable');
  await page.cdp.send('Network.setCookie', { name, value, url, path: '/' });
}
async function cookieValues(page, url, name) {
  await page.cdp.send('Network.enable');
  const result = await page.cdp.send('Network.getCookies', { urls: [url] });
  return (result.cookies || []).filter((cookie) => cookie.name === name).map((cookie) => cookie.value);
}
async function waitTestDone(accounts, id, previous = '') {
  return waitUntil(async () => {
    const values = await formValues(accounts, id);
    if (values.testResultHidden) return null;
    if (values.testResult === previous) return null;
    if (values.testResult.includes('正在测试')) return null;
    return values.testResult;
  }, 20000, 100);
}
async function waitPasteStatus(accounts, id, contains) {
  return waitUntil(async () => {
    const values = await formValues(accounts, id);
    if (values.pasteStatusHidden) return null;
    return values.pasteStatus.includes(contains) ? values.pasteStatus : null;
  }, 8000, 80);
}
async function setField(accounts, id, selector, value, eventName = 'input') {
  return accounts.evaluate(`(() => {
    const scope = document.querySelector('[data-env-form="${id}"]');
    const el = scope.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('missing ${selector}');
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event(${JSON.stringify(eventName)}, { bubbles: true }));
    return true;
  })()`);
}

async function main() {
  console.log('Muse account proxy paste/test E2E (2 synthetic accounts + local mock proxy/echo)');
  ensureElectronRuntime();
  copyAppToLocal();
  fs.mkdirSync(USER_DATA, { recursive: true });

  const envModule = await import(pathToFileURL(path.join(APP_DIR, 'desktop', 'account-environment.mjs')).href);

  const target = makeCloudServer();
  const targetPort = await listen(target.server);
  const echo = makeEchoServer();
  const echoPort = await listen(echo.server);
  const redirect = makeRedirectCounter();
  const redirectPort = await listen(redirect.server);
  const p1User = 'p1user';
  const p1Secret = `P1Secret-${RUN_ID}`;
  const p2User = 'p2user';
  const p2Secret = `P2 Secret@${RUN_ID}`;
  const p2SecretEncoded = encodeURIComponent(p2Secret);
  const proxy1 = makeAuthHttpProxy({ id: 'proxy-p1', user: p1User, pass: p1Secret, allowedPorts: [echoPort, targetPort] });
  const p1Port = await listen(proxy1.server);
  const proxy2 = makeAuthHttpProxy({ id: 'proxy-p2', user: p2User, pass: p2Secret, allowedPorts: [echoPort, targetPort] });
  const p2Port = await listen(proxy2.server);
  const socks = makeSocks5Proxy(echoPort);
  const socksPort = await listen(socks.server);
  const deadServer = net.createServer();
  const deadPort = await listen(deadServer);
  await new Promise((resolve) => deadServer.close(resolve));
  echo.state.redirectTarget = `http://127.0.0.1:${redirectPort}/should-not-be-followed`;
  const targetUrl = `http://127.0.0.1:${targetPort}/cloud`;
  const echoUrl = `http://127.0.0.1:${echoPort}/ip`;

  // Seed two synthetic accounts (A fixed HTTP node at p1 without auth yet; B direct NY).
  const settingsA = envModule.resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: p1Port } },
    timezone: 'Asia/Tokyo',
    browser: { locale: 'auto', screen: 'auto' },
  }, null, { accountId: ID_A }).settings;
  const settingsB = envModule.resolveEffectiveSettings({
    network: { mode: 'direct' },
    timezone: 'America/New_York',
    browser: { locale: 'auto', screen: '1920x1080' },
  }, null, { accountId: ID_B }).settings;
  fs.writeFileSync(path.join(USER_DATA, 'accounts.json'), JSON.stringify({
    version: 1,
    accounts: [
      { id: ID_A, providerId: 'muse', alias: '合成账号 A · 固定节点（E2E）', createdAt: 1700000001000, ...settingsA, settingsRevision: 1 },
      { id: ID_B, providerId: 'muse', alias: '合成账号 B · 直连（E2E）', createdAt: 1700000002000, ...settingsB, settingsRevision: 1 },
    ],
  }, null, 2), { mode: 0o600 });

  let app = null;
  let accounts = null;
  const clients = [];
  try {
    app = await launchElectron({ userData: USER_DATA, targetUrl, echoUrl });
    accounts = await openAccountsWindow(app);

    const initial = await listAccountState(accounts);
    const initA = initial.accounts.find((a) => a.id === ID_A);
    const initB = initial.accounts.find((a) => a.id === ID_B);
    requireCheck(
      'seed: two synthetic accounts only, A fixed node/Asia/Tokyo and B direct/America/New_York',
      initial.accounts.length === 2
        && initA?.network?.mode === 'fixed' && initA.network.node.port === p1Port && initA.timezone === 'Asia/Tokyo'
        && initB?.network?.mode === 'direct' && initB.timezone === 'America/New_York'
        && initial.options?.proxyTest?.endpoint === echoUrl,
      `accounts=${initial.accounts.length} A=${initA?.network?.mode}/${initA?.timezone} B=${initB?.network?.mode}/${initB?.timezone}`,
    );
    await accounts.evaluate(`document.querySelector('[data-env-panel="${ID_A}"]').open = true`);
    const hint = await accounts.evaluate(`document.querySelector('[data-env-form="${ID_A}"] [data-env-test-hint]').textContent`);
    check('UI states configured IP echo probe endpoint next to test button', hint.includes(echoUrl), hint.slice(0, 120));

    // Open direct B window early; it must keep routing directly and stay open.
    const openB = await openAccount(accounts, ID_B);
    const targetB = await waitCloudTarget(app, (t) => t.url.includes('/cloud'));
    const directB = await waitUntil(() => target.hits.find((h) => h.proxy === null), 8000);
    const statusB1 = (await runtimeStatus(accounts)).find((s) => s.accountId === ID_B);
    requireCheck(
      'synthetic direct account B opens directly (no proxy) before draft tests',
      openB?.ok === true && Boolean(targetB) && directB?.proxy === null && statusB1?.open === true,
      directB ? `proxy=${String(directB.proxy)}` : 'no direct cloud hit',
    );
    const pageB = await connectPage(targetB);
    clients.push(pageB);
    await setCookie(pageB, targetUrl, 'e2e_login_probe', 'synthetic-b-login');
    const targetHitsBefore = target.hits.length;

    // 1) Paste full URL draft (p2 + encoded auth) into A; no save, no request, no file change.
    const beforePaste = accountFilesSnapshot();
    await pasteViaEvent(accounts, ID_A, `http://${p2User}:${p2SecretEncoded}@127.0.0.1:${p2Port}/`);
    const pasteFull = await waitPasteStatus(accounts, ID_A, '已识别为 HTTP');
    requireCheck('paste full URL fills scheme/host/port/decoded auth and clears paste input', Boolean(pasteFull), pasteFull || 'no status');
    const fullValues = await formValues(accounts, ID_A);
    check(
      'full URL auto-extracts scheme/host/port/credentials without guessing',
      fullValues.protocol === 'http' && fullValues.host === '127.0.0.1' && fullValues.port === String(p2Port)
        && fullValues.username === p2User && fullValues.password === p2Secret && fullValues.pasteInput === ''
        && /\/\//.test(fullValues.protocolText) === false,
      `protocol=${fullValues.protocol} port=${fullValues.port} userFilled=${fullValues.username === p2User} passFilled=${fullValues.password === p2Secret}`,
    );
    const afterPaste = accountFilesSnapshot();
    const stateAfterPaste = await listAccountState(accounts);
    const aAfterPaste = stateAfterPaste.accounts.find((a) => a.id === ID_A);
    const bAfterPaste = stateAfterPaste.accounts.find((a) => a.id === ID_B);
    check(
      'paste draft changes no account files, saved node/timezone or other account',
      afterPaste.hash === beforePaste.hash
        && aAfterPaste.network.mode === 'fixed' && aAfterPaste.network.node.port === p1Port && aAfterPaste.network.node.hasAuth === false
        && aAfterPaste.timezone === 'Asia/Tokyo' && bAfterPaste.timezone === 'America/New_York'
        && bAfterPaste.network.mode === 'direct',
      `hashSame=${afterPaste.hash === beforePaste.hash}`,
    );
    const noHitsOnPaste = echo.state.hits.length === 0 && proxy1.state.hits === 0 && proxy2.state.hits === 0;
    check('paste alone sends no network request (only explicit test click triggers probe)', noHitsOnPaste, `echo=${echo.state.hits.length} p1=${proxy1.state.hits} p2=${proxy2.state.hits}`);

    // 2) Click test once: p2 auth via draft, actual exit IP/latency, no persistence.
    await clickTest(accounts, ID_A);
    const test1 = await waitTestDone(accounts, ID_A, '');
    check(
      'test connection uses draft fixed node p2 with draft auth and shows actual exit IP + latency',
      Boolean(test1) && test1.includes(`实际出口 IP：${TEST_IP}`) && /\d+ ms/.test(test1)
        && proxy2.state.authorized >= 1 && echo.state.hits.some((h) => h.proxy === 'proxy-p2')
        && proxy1.state.hits === 0,
      `${sanitizeForOutput(test1)} p2auth=${proxy2.state.authorized}`,
    );
    const afterTest1 = accountFilesSnapshot();
    const stateAfterTest1 = await listAccountState(accounts);
    const aSaved = stateAfterTest1.accounts.find((a) => a.id === ID_A);
    check(
      'test draft does not write accounts/secrets and leaves saved node/timezone unchanged',
      afterTest1.hash === beforePaste.hash && aSaved.network.node.port === p1Port
        && aSaved.network.node.hasAuth === false && aSaved.timezone === 'Asia/Tokyo',
      `hashSame=${afterTest1.hash === beforePaste.hash}`,
    );
    const bodyTextAfterTest = await accounts.evaluate('document.body.innerText');
    check(
      'pasted draft password never appears in UI result/status/DOM text or process logs',
      !test1.includes(p2Secret) && !bodyTextAfterTest.includes(p2Secret)
        && !fullValues.pasteStatus.includes(p2Secret) && !app.getLog().includes(p2Secret),
      `domLeak=${bodyTextAfterTest.includes(p2Secret)} logLeak=${app.getLog().includes(p2Secret)}`,
    );

    // 3) Bare host:port after an authenticated URL: must clear draft auth, auto-select protocol "auto",
    //    never send old draft auth, and auto-detection fails without any authenticated request.
    const echoHitsBeforeBare = echo.state.hits.length;
    const p2AuthorizedBeforeBare = proxy2.state.authorized;
    const p2ChallengesBeforeBare = proxy2.state.challenges;
    await pasteViaButton(accounts, ID_A, `127.0.0.1:${p2Port}`);
    const bareStatus = await waitPasteStatus(accounts, ID_A, '已识别为仅地址');
    const bareValues = await formValues(accounts, ID_A);
    requireCheck('bare host:port paste status shown', Boolean(bareStatus), bareStatus || 'no bare status');
    check(
      'bare paste clears earlier draft username/password and auto-selects protocol=auto',
      bareValues.protocol === 'auto' && bareValues.protocolText.includes('自动')
        && bareValues.host === '127.0.0.1' && bareValues.port === String(p2Port)
        && bareValues.username === '' && bareValues.password === '' && bareValues.pasteInput === ''
        && bareStatus.includes('协议已自动选择「自动') && bareStatus.includes('清空草稿'),
      `protocol=${JSON.stringify(bareValues.protocol)} text=${bareValues.protocolText} user=${JSON.stringify(bareValues.username)} pass=${JSON.stringify(bareValues.password)}`,
    );
    check(
      'bare paste itself sends no network request',
      echo.state.hits.length === echoHitsBeforeBare && proxy2.state.authorized === p2AuthorizedBeforeBare,
      `echo=${echo.state.hits.length} p2auth=${proxy2.state.authorized}`,
    );
    await clickTest(accounts, ID_A);
    const bareAutoTest = await waitTestDone(accounts, ID_A, '');
    check(
      'auto protocol detection without auth fails closed (HTTP fallback also rejected), challenges p2, never sends old draft password or probes direct',
      Boolean(bareAutoTest) && bareAutoTest.includes('测试失败')
        && bareAutoTest.includes('代理认证失败')
        && echo.state.hits.length === echoHitsBeforeBare
        && proxy2.state.authorized === p2AuthorizedBeforeBare
        && proxy2.state.challenges > p2ChallengesBeforeBare
        && proxy2.state.unauthorizedWithAuth === 0,
      sanitizeForOutput(bareAutoTest),
    );
    check('no saved writes during bare/test-rejected flow', accountFilesSnapshot().hash === beforePaste.hash, '');
    const afterBareState = await listAccountState(accounts);
    const aBareSaved = afterBareState.accounts.find((a) => a.id === ID_A);
    check(
      'bare draft/test keeps saved account node/timezone and other account untouched',
      aBareSaved.network.mode === 'fixed' && aBareSaved.network.node.port === p1Port
        && aBareSaved.network.node.hasAuth === false && aBareSaved.timezone === 'Asia/Tokyo'
        && afterBareState.accounts.find((a) => a.id === ID_B).timezone === 'America/New_York',
      '',
    );

    // 3b) Provider formats without scheme: host:port:user:pass and user:pass@host:port.
    //     Credentials from the pasted text belong to the draft node; protocol auto-detects
    //     (the mock HTTP proxy only speaks HTTP, so HTTP should be the winning protocol).
    const p2AuthBeforeColonFormat = proxy2.state.authorized;
    await pasteViaButton(accounts, ID_A, `127.0.0.1:${p2Port}:${p2User}:${encodeURIComponent(p2Secret)}`);
    const colonFormatStatus = await waitPasteStatus(accounts, ID_A, '本次输入中的认证');
    const colonFormatValues = await formValues(accounts, ID_A);
    check(
      'host:port:user:pass recognized (encoded auth retained in draft, protocol auto-selected)',
      Boolean(colonFormatStatus)
        && colonFormatValues.protocol === 'auto' && colonFormatValues.protocolText.includes('自动')
        && colonFormatValues.host === '127.0.0.1' && colonFormatValues.port === String(p2Port)
        && colonFormatValues.username === p2User && colonFormatValues.password === p2Secret
        && colonFormatValues.pasteInput === ''
        && !colonFormatValues.pasteStatus.includes(p2Secret),
      `protocol=${JSON.stringify(colonFormatValues.protocol)} user=${colonFormatValues.username === p2User} pass=${colonFormatValues.password === p2Secret}`,
    );
    await clickTest(accounts, ID_A);
    const colonFormatResult = await waitTestDone(accounts, ID_A, bareAutoTest);
    check(
      'host:port:user:pass auto-detects fastest protocol and tests through p2 without saving',
      Boolean(colonFormatResult) && colonFormatResult.includes(`实际出口 IP：${TEST_IP}`)
        && colonFormatResult.includes('自动选择协议：HTTP')
        && proxy2.state.authorized > p2AuthBeforeColonFormat
        && accountFilesSnapshot().hash === beforePaste.hash,
      sanitizeForOutput(colonFormatResult),
    );
    const p2AuthBeforeAtFormat = proxy2.state.authorized;
    await pasteViaEvent(accounts, ID_A, `${p2User}:${encodeURIComponent(p2Secret)}@127.0.0.1:${p2Port}`);
    const atFormatStatus = await waitPasteStatus(accounts, ID_A, '本次输入中的认证');
    const atFormatValues = await formValues(accounts, ID_A);
    check(
      'user:pass@host:port recognized (encoded auth retained, protocol auto-selected)',
      Boolean(atFormatStatus)
        && atFormatValues.protocol === 'auto' && atFormatValues.protocolText.includes('自动')
        && atFormatValues.host === '127.0.0.1' && atFormatValues.port === String(p2Port)
        && atFormatValues.username === p2User && atFormatValues.password === p2Secret
        && atFormatValues.pasteInput === '',
      `protocol=${JSON.stringify(atFormatValues.protocol)} user=${atFormatValues.username === p2User} pass=${atFormatValues.password === p2Secret}`,
    );
    await clickTest(accounts, ID_A);
    const atFormatResult = await waitTestDone(accounts, ID_A, colonFormatResult);
    check(
      'user:pass@host:port auto-detects fastest protocol and tests through p2 without saving',
      Boolean(atFormatResult) && atFormatResult.includes(`实际出口 IP：${TEST_IP}`)
        && atFormatResult.includes('自动选择协议：HTTP')
        && proxy2.state.authorized > p2AuthBeforeAtFormat
        && accountFilesSnapshot().hash === beforePaste.hash,
      sanitizeForOutput(atFormatResult),
    );
    await pasteViaEvent(accounts, ID_A, '192.0.2.20:8080:demo-user');
    const badProviderStatus = await waitUntil(async () => {
      const values = await formValues(accounts, ID_A);
      return values.pasteStatus.includes('无法识别') ? values.pasteStatus : null;
    }, 5000);
    check(
      'unrecognized provider format shows generic error without echoing pasted content',
      Boolean(badProviderStatus) && !badProviderStatus.includes('192.0.2.20') && !badProviderStatus.includes('demo-user'),
      sanitizeForOutput(badProviderStatus),
    );
    await pasteViaButton(accounts, ID_A, '192.0.2.20:99999:u:p');
    const badPortStatus = await waitUntil(async () => {
      const values = await formValues(accounts, ID_A);
      return values.pasteStatus.includes('端口无效') ? values.pasteStatus : null;
    }, 5000);
    check(
      'bad port in provider format is rejected with a generic port message',
      Boolean(badPortStatus) && !badPortStatus.includes('99999') && !badPortStatus.includes(':u:p'),
      sanitizeForOutput(badPortStatus),
    );

    // 4) Explicit save of A's own node with auth (synthetic), then saved-auth reuse on exact node.
    await pasteViaEvent(accounts, ID_A, `http://${p1User}:${p1Secret}@127.0.0.1:${p1Port}/`);
    await waitPasteStatus(accounts, ID_A, '已识别为 HTTP');
    await clickSave(accounts, ID_A);
    const savedAuthAccount = await waitUntil(async () => {
      const state = await listAccountState(accounts);
      const a = state.accounts.find((x) => x.id === ID_A);
      return a && a.network.node.hasAuth === true && a.network.node.port === p1Port && a.settingsRevision > 1 ? a : null;
    }, 8000, 120);
    requireCheck(
      'explicit save persists A fixed node auth (encrypted, synthetic)',
      Boolean(savedAuthAccount),
      savedAuthAccount ? `revision=${savedAuthAccount.settingsRevision} hasAuth=${savedAuthAccount.network.node.hasAuth}` : 'not saved',
    );
    const afterSave = accountFilesSnapshot();
    const accountsJsonSaved = fs.readFileSync(path.join(USER_DATA, 'accounts.json'), 'utf8');
    const secretsSaved = fs.readFileSync(path.join(USER_DATA, 'account-proxy-secrets.json'), 'utf8');
    const savedDom = await accounts.evaluate('document.body.innerText');
    check(
      'saved proxy credentials are encrypted/never echoed in accounts.json, plaintext vault, list, DOM or logs',
      !accountsJsonSaved.includes(p1Secret) && !accountsJsonSaved.includes(p1User)
        && !secretsSaved.includes(p1Secret) && !secretsSaved.includes(p1User)
        && secretsSaved.includes(ID_A)
        && !JSON.stringify(await listAccountState(accounts)).includes(p1Secret)
        && !savedDom.includes(p1Secret) && !savedDom.includes(p1User)
        && !app.getLog().includes(p1Secret) && !app.getLog().includes(p1User),
      `vaultHasAccount=${secretsSaved.includes(ID_A)}`,
    );
    // Wait for refreshed form and test blank auth -> saved auth reused on exact node.
    await accounts.evaluate(`document.querySelector('[data-env-panel="${ID_A}"]').open = true`);
    await accounts.waitFor(`document.querySelector('[data-env-form="${ID_A}"] .env-node-fields')?.dataset.envHasAuth === '1'`, 5000);
    const p1AuthorizedBeforeReuse = proxy1.state.authorized;
    const echoHitsBeforeReuse = echo.state.hits.length;
    await clickTest(accounts, ID_A);
    const reuseResult = await waitTestDone(accounts, ID_A, '');
    check(
      'blank auth test reuses same-account saved auth only when protocol/host/port match exactly, without echoing it',
      Boolean(reuseResult) && reuseResult.includes(`实际出口 IP：${TEST_IP}`)
        && reuseResult.includes('已使用该账号已保存的代理认证')
        && !reuseResult.includes(p1Secret) && !reuseResult.includes(p1User)
        && proxy1.state.authorized > p1AuthorizedBeforeReuse
        && echo.state.hits.length === echoHitsBeforeReuse + 1,
      `${sanitizeForOutput(reuseResult)} p1auth=${proxy1.state.authorized}`,
    );
    check('saved-auth reuse test does not write account/secret files', accountFilesSnapshot().hash === afterSave.hash, '');

    // Keep A's existing session open; later draft tests must not disturb it.
    const targetIdsBeforeA = (await listPages(app.port))
      .filter((t) => t.type === 'page' && t.url.startsWith(targetUrl))
      .map((t) => t.id);
    const openA = await openAccount(accounts, ID_A);
    const targetA = await waitUntil(() => target.hits.find((h) => h.proxy === 'proxy-p1' && h.path === '/cloud'), 10000);
    const targetATarget = await waitUntil(async () => {
      const pages = await listPages(app.port);
      return pages.find((t) => t.type === 'page' && t.url.startsWith(targetUrl) && !targetIdsBeforeA.includes(t.id));
    }, 10000, 150);
    const statusA1 = (await runtimeStatus(accounts)).find((s) => s.accountId === ID_A);
    requireCheck('A cloud window opens through fixed proxy p1 with saved auth', openA?.ok === true && Boolean(targetA) && Boolean(targetATarget) && statusA1?.open === true, '');
    let pageA = null;
    if (targetATarget) {
      pageA = await connectPage(targetATarget);
      clients.push(pageA);
      await setCookie(pageA, targetUrl, 'e2e_login_probe', 'synthetic-a-login');
    }
    const targetHitsWithA = target.hits.length;

    // 5) New imported node (p2 URL without auth) must not borrow saved p1 auth; draft auth then works and does not persist.
    const p2AuthBefore = proxy2.state.authorized;
    await pasteViaEvent(accounts, ID_A, `http://127.0.0.1:${p2Port}/`);
    const newNoAuthStatus = await waitPasteStatus(accounts, ID_A, '已识别为 HTTP');
    const newNoAuthValues = await formValues(accounts, ID_A);
    check(
      'new node URL without auth auto-checks clear saved auth in draft (not persisted yet)',
      Boolean(newNoAuthStatus) && newNoAuthValues.port === String(p2Port)
        && newNoAuthValues.username === '' && newNoAuthValues.password === ''
        && newNoAuthValues.clearAuth === true,
      `clearAuth=${newNoAuthValues.clearAuth}`,
    );
    await clickTest(accounts, ID_A);
    const changedNodeResult = await waitTestDone(accounts, ID_A, reuseResult);
    check(
      'changed node never carries saved p1 auth (fails auth at p2, no valid old credentials sent)',
      Boolean(changedNodeResult) && changedNodeResult.includes('测试失败')
        && proxy2.state.authorized === p2AuthBefore
        && proxy2.state.unauthorizedWithAuth === 0,
      `${sanitizeForOutput(changedNodeResult)} p2auth=${proxy2.state.authorized}`,
    );
    check('changed-node failed test leaves files unchanged', accountFilesSnapshot().hash === afterSave.hash, '');
    await pasteViaEvent(accounts, ID_A, `http://${p2User}:${p2SecretEncoded}@127.0.0.1:${p2Port}/`);
    const p2Status = await waitPasteStatus(accounts, ID_A, '已识别为 HTTP');
    await clickTest(accounts, ID_A);
    const newCredsResult = await waitTestDone(accounts, ID_A, changedNodeResult);
    check(
      'draft credentials for the new node work for test without saving or echoing into files',
      Boolean(p2Status) && Boolean(newCredsResult) && newCredsResult.includes(`实际出口 IP：${TEST_IP}`)
        && proxy2.state.authorized > p2AuthBefore
        && accountFilesSnapshot().hash === afterSave.hash,
      sanitizeForOutput(newCredsResult),
    );
    const stateAfterAllTestsA = (await listAccountState(accounts)).accounts.find((a) => a.id === ID_A);
    check(
      'existing open session and saved node/timezone remain unchanged after draft tests',
      (await runtimeStatus(accounts)).find((s) => s.accountId === ID_A)?.windowId === statusA1.windowId
        && stateAfterAllTestsA.network.node.port === p1Port && stateAfterAllTestsA.network.node.hasAuth === true
        && stateAfterAllTestsA.timezone === 'Asia/Tokyo'
        && target.hits.length === targetHitsWithA,
      `windowSame=${(await runtimeStatus(accounts)).find((s) => s.accountId === ID_A)?.windowId === statusA1.windowId}`,
    );

    // 5b) SOCKS5 draft test through the same fixed-node no-direct request path.
    await pasteViaEvent(accounts, ID_A, `socks5://127.0.0.1:${socksPort}`);
    const socksStatus = await waitPasteStatus(accounts, ID_A, '已识别为 SOCKS5');
    const socksForwardedBefore = socks.state.forwarded;
    await clickTest(accounts, ID_A);
    const socksResult = await waitTestDone(accounts, ID_A, '');
    check(
      'SOCKS5 draft node test tunnels through local mock SOCKS5 to fixed echo endpoint and displays exit IP',
      Boolean(socksStatus) && Boolean(socksResult) && socksResult.includes(`实际出口 IP：${TEST_IP}`)
        && socks.state.forwarded > socksForwardedBefore
        && accountFilesSnapshot().hash === afterSave.hash,
      `${sanitizeForOutput(socksResult)} forwarded=${socks.state.forwarded}`,
    );

    // 6) Edit during in-flight test discards stale result.
    await pasteViaEvent(accounts, ID_A, `http://127.0.0.1:${p1Port}/`);
    await waitPasteStatus(accounts, ID_A, '已识别为 HTTP');
    // Same node URL no auth restores exact saved node, but clear-auth checkbox is reset false by URL paste.
    await accounts.evaluate(`(() => {
      const scope = document.querySelector('[data-env-form="${ID_A}"]');
      const cb = scope.querySelector('[data-env-clear-auth]');
      if (cb) cb.checked = false;
      return true;
    })()`);
    echo.state.mode = 'delay';
    echo.state.delayMs = 1100;
    const echoBeforeStale = echo.state.hits.length;
    await clickTest(accounts, ID_A);
    await accounts.evaluate(`(() => {
      const scope = document.querySelector('[data-env-form="${ID_A}"]');
      const host = scope.querySelector('[data-env-host]');
      host.value = '127.0.0.2';
      host.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    const afterEditNotice = await formValues(accounts, ID_A);
    check('editing draft node during test immediately drops/announces stale result', /旧测试结果已丢弃/.test(afterEditNotice.testResult), afterEditNotice.testResult);
    await sleep(1500);
    const afterStaleWindow = await formValues(accounts, ID_A);
    const echoAfterStale = echo.state.hits.length;
    check(
      'late response from pre-edit test is discarded and no new request is auto-sent',
      !afterStaleWindow.testResult.includes(TEST_IP)
        && afterStaleWindow.testResult.includes('旧测试结果已丢弃')
        && echoAfterStale === echoBeforeStale + 1,
      `result=${sanitizeForOutput(afterStaleWindow.testResult)} hits=${echoAfterStale - echoBeforeStale}`,
    );
    echo.state.mode = 'ok';
    echo.state.delayMs = 0;

    // 7) Redirect blocked; dead fixed node never falls back to direct.
    await pasteViaEvent(accounts, ID_A, `http://127.0.0.1:${p1Port}/`);
    await waitPasteStatus(accounts, ID_A, '已识别为 HTTP');
    await accounts.evaluate(`(() => { const cb = document.querySelector('[data-env-form="${ID_A}"] [data-env-clear-auth]'); if (cb) cb.checked = false; return true; })()`);
    echo.state.mode = 'redirect';
    const redirectHitsBefore = redirect.state.hits.length;
    const echoHitsBeforeRedirect = echo.state.hits.length;
    await clickTest(accounts, ID_A);
    const redirectResult = await waitTestDone(accounts, ID_A, '');
    check(
      'fixed echo endpoint redirects are blocked and never followed',
      Boolean(redirectResult) && redirectResult.includes('测试失败')
        && redirectResult.includes('重定向')
        && !redirectResult.includes('测试失败：测试失败')
        && redirect.state.hits.length === redirectHitsBefore
        && echo.state.hits.length === echoHitsBeforeRedirect + 1,
      `${sanitizeForOutput(redirectResult)} redirectHits=${redirect.state.hits.length - redirectHitsBefore}`,
    );
    echo.state.mode = 'ok';

    await pasteViaButton(accounts, ID_A, `127.0.0.1:${deadPort}`);
    await waitPasteStatus(accounts, ID_A, '已识别为仅地址');
    await setField(accounts, ID_A, '[data-env-protocol]', 'http', 'change');
    await accounts.evaluate(`(() => { const cb = document.querySelector('[data-env-form="${ID_A}"] [data-env-clear-auth]'); if (cb) cb.checked = true; return true; })()`);
    const echoHitsBeforeDead = echo.state.hits.length;
    await clickTest(accounts, ID_A);
    const deadResult = await waitTestDone(accounts, ID_A, '');
    check(
      'dead fixed node fails closed with no direct request to echo endpoint',
      Boolean(deadResult) && deadResult.includes('测试失败')
        && !deadResult.includes('测试失败：测试失败')
        && echo.state.hits.length === echoHitsBeforeDead,
      `${sanitizeForOutput(deadResult)} echoDelta=${echo.state.hits.length - echoHitsBeforeDead}`,
    );
    check('no direct fallback persisted any data change', accountFilesSnapshot().hash === afterSave.hash, '');

    // 8) Renderer-supplied arbitrary URL/endpoint is ignored by IPC.
    await pasteViaEvent(accounts, ID_A, `http://127.0.0.1:${p1Port}/`);
    await waitPasteStatus(accounts, ID_A, '已识别为 HTTP');
    await accounts.evaluate(`(() => { const cb = document.querySelector('[data-env-form="${ID_A}"] [data-env-clear-auth]'); if (cb) cb.checked = false; return true; })()`);
    const redirectHitsBeforeIpc = redirect.state.hits.length;
    const echoHitsBeforeIpc = echo.state.hits.length;
    const ipcResult = await accounts.evaluate(`window.campusAccounts.testConnection({
      accountId: ${JSON.stringify(ID_A)},
      node: { protocol: 'http', host: '127.0.0.1', port: ${p1Port}, username: '', password: '' },
      url: ${JSON.stringify(`http://127.0.0.1:${redirectPort}/hijack`)},
      endpoint: ${JSON.stringify(`http://127.0.0.1:${redirectPort}/hijack`)},
      echoUrl: ${JSON.stringify(`http://127.0.0.1:${redirectPort}/hijack`)}
    })`);
    check(
      'renderer-provided arbitrary URL/endpoint fields are ignored; fixed configured echo endpoint is used',
      ipcResult?.ok === true && ipcResult.exitIp === TEST_IP
        && redirect.state.hits.length === redirectHitsBeforeIpc
        && echo.state.hits.length === echoHitsBeforeIpc + 1,
      `ok=${ipcResult?.ok} exit=${ipcResult?.exitIp} redirectHits=${redirect.state.hits.length - redirectHitsBeforeIpc}`,
    );

    // 9) Existing open sessions still work; default/direct route unchanged; files unchanged; no test partition persisted.
    const openB2 = await openAccount(accounts, ID_B);
    const statusB2 = (await runtimeStatus(accounts)).find((s) => s.accountId === ID_B);
    const statusA2 = (await runtimeStatus(accounts)).find((s) => s.accountId === ID_A);
    check(
      'existing A/B windows/sessions unaffected and direct account B still routes directly (no app-level proxy)',
      openB2?.ok === true && statusB2?.windowId === statusB1.windowId && statusA2?.windowId === statusA1.windowId
        && target.hits.some((h) => h.proxy === null && h.path === '/cloud')
        && target.hits.some((h) => h.proxy === 'proxy-p1' && h.path === '/cloud'),
      `BwindowSame=${statusB2?.windowId === statusB1?.windowId} AwindowSame=${statusA2?.windowId === statusA1?.windowId}`,
    );
    const finalState = await listAccountState(accounts);
    const finalA = finalState.accounts.find((a) => a.id === ID_A);
    const finalB = finalState.accounts.find((a) => a.id === ID_B);
    check(
      'final saved nodes/timezones unchanged: A fixed p1 (auth) Asia/Tokyo, B direct America/New_York',
      finalState.accounts.length === 2
        && finalA.network.mode === 'fixed' && finalA.network.node.port === p1Port && finalA.network.node.hasAuth === true
        && finalA.timezone === 'Asia/Tokyo'
        && finalB.network.mode === 'direct' && finalB.timezone === 'America/New_York'
        && accountFilesSnapshot().hash === afterSave.hash,
      `A=${finalA.network.mode}:${finalA.network.node?.port}/${finalA.timezone} B=${finalB.network.mode}/${finalB.timezone}`,
    );
    const userDataEntries = fs.readdirSync(USER_DATA);
    const partitionDir = path.join(USER_DATA, 'Partitions');
    const partitionNames = fs.existsSync(partitionDir) ? fs.readdirSync(partitionDir) : [];
    check(
      'no persistent test session/partition directory was created for probe sessions',
      !userDataEntries.some((name) => /muse-proxy-test/i.test(name))
        && !partitionNames.some((name) => /muse-proxy-test/i.test(name)),
      `entries=${userDataEntries.filter((n) => /proxy|Partitions/i.test(n)).join(',')}`,
    );
    const allLogs = app.getLog();
    check(
      'synthetic proxy passwords never appear in Electron logs',
      !allLogs.includes(p1Secret) && !allLogs.includes(p2Secret) && !allLogs.includes(p2SecretEncoded),
      '',
    );
    const finalVisibleText = await accounts.evaluate('document.body.innerText');
    check(
      'final UI text contains no pasted or saved proxy password',
      !finalVisibleText.includes(p1Secret) && !finalVisibleText.includes(p2Secret)
        && !finalVisibleText.includes(p1User) && !finalVisibleText.includes(p2User),
      '',
    );
    const cookiesA = pageA ? await cookieValues(pageA, targetUrl, 'e2e_login_probe') : [];
    const cookiesB = await cookieValues(pageB, targetUrl, 'e2e_login_probe');
    check(
      'synthetic login partition cookies remain unchanged after paste/test drafts',
      cookiesA.join('|') === 'synthetic-a-login' && cookiesB.join('|') === 'synthetic-b-login',
      `A=${cookiesA.join('|')} B=${cookiesB.join('|')}`,
    );
  } finally {
    for (const client of clients) {
      try { client.close(); } catch { /* ignore */ }
    }
    try { if (accounts) accounts.close(); } catch { /* ignore */ }
    try { if (app) await app.stop(); } catch { /* ignore */ }
    for (const server of [target.server, echo.server, redirect.server, proxy1.server, proxy2.server, socks.server]) {
      try { server.close(); } catch { /* ignore */ }
    }
    if (!process.env.MUSE_E2E_KEEP) {
      try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${passed}/${results.length} checks passed`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('FAIL  E2E crashed:', error?.message || error);
  process.exit(1);
});
