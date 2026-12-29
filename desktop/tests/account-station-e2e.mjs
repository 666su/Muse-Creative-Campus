#!/usr/bin/env node
// Real Electron E2E for the shared account-station admin console and runner.
//
//   node desktop/tests/account-station-e2e.mjs
//
// Safety / isolation: copies the app source and Electron runtime to a local
// temp directory (the project lives on a virtual disk where Electron crashes),
// launches with an isolated userData directory, and uses only a local mock
// upstream HTTP proxy that answers the egress-IP check with the documentation
// IP 203.0.113.10. No real proxy, account, credential or external network is
// used. Chrome is launched by the real station runner against about:blank.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect } from '../../campus/frontend/test/cdp-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_DIR = process.env.MUSE_STATION_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-station-e2e');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const APP_DIR = path.join(BASE_DIR, 'app');
const RUN_ID = `${Date.now()}-${process.pid}`;
const USER_DATA = path.join(BASE_DIR, `userdata-${RUN_ID}`);
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'docs', 'evidence', 'account-station-2026-12-29');
const EXPECTED_IP = '203.0.113.10';
const SECRET_PROXY_PASSWORD = 'e2epass-not-real';
const SECRET_ACCOUNT = 'e2e-account-secret-not-real';

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail: String(detail || '') });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  - ${detail}` : ''}`);
  return Boolean(ok);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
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
  copyFiltered('desktop', ['tests', 'preview']);
  copyFiltered('account-station', ['test', 'runner/test', 'runner/test-support', 'runner/config.json', 'data']);
  copyFiltered('campus/backend', ['test']);
  copyFiltered('campus/host');
  copyFiltered('campus/frontend', ['screenshots', 'test']);
  copyFiltered('src');
  copyFiltered('scripts');
  copyFiltered('public');
  copyFiltered('build');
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

async function listPages(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new Error(`CDP list HTTP ${res.status}`);
  return res.json();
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
  async screenshot(file) {
    const result = await this.cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
  }
  close() {
    try { this.cdp.close(); } catch { /* ignore */ }
  }
}

async function startMockProxy() {
  const server = http.createServer((req, res) => {
    // The runner's IP check goes through the pinned relay -> this upstream
    // proxy as an absolute-form HTTP request. Answer it directly with the
    // documentation IP so no external network is touched.
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ip: EXPECTED_IP }));
  });
  server.on('connect', (req, clientSocket) => {
    try { clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch { /* ignore */ }
    try { clientSocket.end(); } catch { /* ignore */ }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, port: server.address().port };
}

async function launchElectron() {
  const port = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = USER_DATA;
  env.NODE_PATH = path.join(PROJECT_ROOT, 'node_modules');
  const child = spawn(ELECTRON_EXE, [APP_DIR, `--remote-debugging-port=${port}`, '--disable-gpu'], {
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
  const target = await waitUntil(async () => {
    const pages = await listPages(port);
    return pages.find((t) => t.url.includes('campus-overview.html'));
  }, 45000, 250);
  if (!target) throw new Error(`Electron main window did not appear (logs: ${log.slice(-1200)})`);
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const main = new CdpPage(cdp);
  await main.waitFor('Boolean(window.campusDesktop)', 15000);
  return { port, child, main, target, getLog: () => log };
}

async function stopElectron(app) {
  try { app.main.close(); } catch { /* ignore */ }
  try {
    const pages = await listPages(app.port);
    for (const target of pages) {
      try {
        const cdp = await connect(target.webSocketDebuggerUrl);
        await cdp.send('Runtime.evaluate', { expression: 'window.close()' });
        cdp.close();
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  await waitUntil(() => app.child.exitCode !== null, 6000, 100);
  if (app.child.exitCode === null) {
    try { app.child.kill(); } catch { /* ignore */ }
    await waitUntil(() => app.child.exitCode !== null, 4000, 100);
  }
}

async function main() {
  fs.mkdirSync(BASE_DIR, { recursive: true });
  copyAppToLocal();
  ensureElectronRuntime();
  const proxy = await startMockProxy();
  let app = null;
  let stationId = '';
  try {
    app = await launchElectron();
    const origin = new URL(app.target.url).origin;
    await app.main.cdp.send('Page.navigate', { url: `${origin}/campus-account-station.html` });
    const mounted = await app.main.waitFor(
      `document.readyState === 'complete' && Boolean(window.campusDesktop?.station) && Boolean(document.querySelector('#admin-console .cas-admin'))`,
      20000,
    );
    check('desktop account-station page mounts the admin console through the preload bridge', mounted);

    const connectedEmpty = await app.main.waitFor(`document.body.dataset.state === 'unconfigured'`, 15000);
    const stateInfo = await app.main.evaluate(`({
      state: document.body.dataset.state,
      badge: document.getElementById('station-badge')?.textContent || '',
      title: document.getElementById('state-title')?.textContent || '',
      connection: document.getElementById('connection')?.textContent || '',
      unconnectedHidden: document.getElementById('unconnected-state')?.hidden,
      admin: Boolean(document.querySelector('#admin-console .cas-admin')),
      log: ${JSON.stringify(app.getLog().slice(-3000))},
    })`);
    check('in-process control plane is connected (no 站点未连接)', connectedEmpty && !stateInfo.badge.includes('未连接') && stateInfo.unconnectedHidden === true, JSON.stringify({ state: stateInfo.state, badge: stateInfo.badge, title: stateInfo.title }));
    check('connected empty state is honest (未配置任何号机)', stateInfo.title.includes('未配置任何号机') && stateInfo.badge.includes('站点已连接'), stateInfo.badge);

    const member = await app.main.evaluate(`window.campusDesktop.station.createMember('E2E 成员')`);
    check('admin bridge creates a member and returns a one-time token', member?.ok === true && /^mbr_/.test(member?.token || ''), member?.error || '');

    const created = await app.main.evaluate(`window.campusDesktop.station.createStation({
      label: 'E2E Google 号机',
      service: 'google',
      accountLabel: 'e2e@example.com',
      expectedIp: ${JSON.stringify(EXPECTED_IP)},
      proxyUrl: 'http://e2euser:${SECRET_PROXY_PASSWORD}@127.0.0.1:${proxy.port}',
      accountSecret: ${JSON.stringify(SECRET_ACCOUNT)},
      ipCheckUrl: 'http://127.0.0.1:${proxy.port}/ip',
      initialUrl: 'about:blank'
    })`);
    stationId = created?.station?.id || '';
    check('admin bridge creates a station and starts the runner process', created?.ok === true && Boolean(stationId) && created?.runner?.running === true, created?.error || created?.runner?.error || '');

    const active = await waitUntil(async () => {
      const overview = await app.main.evaluate(`window.campusDesktop.station.overview()`);
      const station = overview?.stations?.find((entry) => entry.id === stationId);
      if (station?.status === 'active' && station?.heartbeatFresh) return { overview, station };
      return null;
    }, 30000, 400);
    const stationInfo = active?.station || null;
    check('runner verifies the fixed egress IP through the proxy and heartbeats active', Boolean(active), stationInfo ? JSON.stringify({ status: stationInfo.status, heartbeatFresh: stationInfo.heartbeatFresh, lastEvent: stationInfo.runner?.lastEvent, lastLine: stationInfo.runner?.lastLine, error: stationInfo.runner?.error }) : app.getLog().slice(-1500));

    const summary = await app.main.evaluate(`fetch('/api/campus/account-station', { cache: 'no-store' }).then((r) => r.json())`);
    check('public sanitized summary reports a free Google station', summary?.available === true && summary?.services?.google?.stations?.[0]?.state === 'free', JSON.stringify(summary));

    await app.main.evaluate(`document.getElementById('refresh-status').click()`);
    const live = await app.main.waitFor(`document.body.dataset.state === 'available' && document.getElementById('service-list').textContent.includes('E2E Google')`, 12000);
    check('status page refreshes to 有可用号机 with the real station', live, await app.main.evaluate(`document.getElementById('station-badge')?.textContent || ''`));

    const stationCard = await app.main.waitFor(`document.querySelectorAll('#admin-console [data-station-id]').length === 1 && document.querySelector('#admin-console [data-station-id]').textContent.includes('E2E Google 号机')`, 10000);
    check('admin console renders the station card', stationCard);
    await app.main.screenshot(path.join(EVIDENCE_DIR, 'station-admin.png'));

    const borrowed = await app.main.evaluate(`window.campusDesktop.station.borrow({ service: 'google', purpose: 'E2E 借用' })`);
    check('local operator can borrow the free station', borrowed?.ok === true && Boolean(borrowed?.lease?.id), borrowed?.error || '');
    const browserReady = await waitUntil(async () => {
      const status = await app.main.evaluate(`window.campusDesktop.station.borrowStatus()`);
      return status?.lease?.runner?.session?.cdpEndpoint ? status : null;
    }, 35000, 500);
    check('runner launches the isolated browser and publishes a CDP session descriptor', Boolean(browserReady), browserReady ? browserReady.lease.runner.session.cdpEndpoint : 'no session descriptor within 35s');
    const borrowPanel = await app.main.waitFor(`document.querySelector('#admin-console [data-admin-borrow]')?.textContent.includes('正在使用')`, 10000);
    check('admin console shows the active lease and browser session', borrowPanel);
    await app.main.screenshot(path.join(EVIDENCE_DIR, 'station-borrowing.png'));

    const released = await app.main.evaluate(`window.campusDesktop.station.release(${JSON.stringify(borrowed?.lease?.id || '')})`);
    check('local operator can release the lease', released?.ok === true && released?.released === true, released?.error || '');
    const freed = await waitUntil(async () => {
      const status = await app.main.evaluate(`window.campusDesktop.station.borrowStatus()`);
      return status?.ok === true && !status.lease;
    }, 10000, 300);
    check('borrow status returns to idle after release', Boolean(freed));

    const overviewJson = await app.main.evaluate(`window.campusDesktop.station.overview().then((o) => JSON.stringify(o))`);
    check('admin overview never leaks station token, proxy password or account secret', !overviewJson.includes(SECRET_PROXY_PASSWORD) && !overviewJson.includes(SECRET_ACCOUNT) && !overviewJson.includes(created?.stationToken || 'stn_never'), 'overview redaction');

    const disabled = await app.main.evaluate(`window.campusDesktop.station.updateStation(${JSON.stringify(stationId)}, { status: 'disabled' })`);
    check('admin bridge can disable the station', disabled?.ok === true && disabled?.station?.status === 'disabled', disabled?.error || '');
    const stopped = await waitUntil(async () => {
      const overview = await app.main.evaluate(`window.campusDesktop.station.overview()`);
      const station = overview?.stations?.find((entry) => entry.id === stationId);
      return station && station.status === 'disabled' && station.runner && station.runner.running === false ? station : null;
    }, 12000, 300);
    check('disabling stops the runner process', Boolean(stopped));
  } catch (error) {
    check('E2E completed without an unexpected exception', false, error?.message || String(error));
    if (app) console.error('--- Electron log tail ---\n' + app.getLog().slice(-4000));
  } finally {
    if (app) await stopElectron(app);
    try { proxy.server.closeAllConnections?.(); } catch { /* ignore */ }
    await new Promise((resolve) => proxy.server.close(resolve));
    try { fs.rmSync(USER_DATA, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* ignore */ }
  }

  console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${results.filter((r) => r.ok).length}/${results.length}`);
  if (failed > 0) process.exitCode = 1;
}

await main();
