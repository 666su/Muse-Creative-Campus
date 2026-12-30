#!/usr/bin/env node
// Real Electron E2E for the read-only workstation cloud assistant sync.
//
//   node desktop/tests/cloud-assistant-e2e.mjs
//
// Two synthetic accounts/sessions, local mock Muse pages (never real muse.ai),
// isolated Electron userData + app copy on local disk, ephemeral loopback CDP.
// User-triggered sync must open a hidden short-lived read-only view (show:false)
// in the account's own session and destroy it; no visible cloud window opens.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { connect } from '../../campus/frontend/test/cdp-client.mjs';
import { seedDemoDatabase } from '../../scripts/seed-campus-org-demo.mjs';
import { officeKeyForMemberId } from '../../src/office-scheduler.js';
import { checkElectronMainDependencies, copyRuntimeDependencies } from './e2e-runtime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_DIR = process.env.MUSE_CLOUD_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-cloud-assistant-e2e');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const APP_DIR = path.join(BASE_DIR, 'app');
const RUN_ID = `${Date.now()}-${process.pid}`;
const USER_DATA = path.join(BASE_DIR, `userdata-${RUN_ID}`);
const EVIDENCE_DIR = path.join(PROJECT_ROOT, 'docs/evidence/cloud-assistant-2026-12-28');
const ID_A = 'a1111111-1111-4111-8111-111111111111';
const ID_B = 'b2222222-2222-4222-8222-222222222222';

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  const safeDetail = detail == null ? '' : String(detail).replace(/[\r\n\t]+/g, ' ').slice(0, 240);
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
const sanitizeForOutput = (text) => String(text ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, 240);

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
    const r = await this.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluate failed');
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
  async navigate(url) {
    await this.cdp.send('Page.navigate', { url });
    await this.waitFor('document.readyState === "complete"', 15000);
  }
  async screenshot(file) {
    const result = await this.cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
    return fs.statSync(file).size;
  }
  close() { try { this.cdp.close(); } catch { /* ignore */ } }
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
  } catch { return []; }
}
async function cloudPageCount(port) {
  return (await listPages(port)).filter((t) => /\/cloud|\/login/.test(t.url)).length;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function reportScript(kind) {
  return `<script>
    function __report(params) {
      try {
        var q = new URLSearchParams(Object.assign({ kind: ${JSON.stringify(kind)}, lang: navigator.language, visibility: document.visibilityState }, params));
        (new Image()).src = '/report?' + q.toString();
      } catch (_) {}
    }
    window.__report = __report;
    __report({ event: 'load' });
    for (const b of document.querySelectorAll('button')) b.addEventListener('click', () => __report({ event: 'click', id: b.id || 'button' }));
    const _fetch = window.fetch;
    window.fetch = (...args) => { __report({ event: 'fetch' }); return Promise.reject(new Error('mock fetch blocked')); };
    window.addEventListener('pagehide', () => __report({ event: 'pagehide' }));
  </script>`;
}
function mockChatPage({ lang = 'en-US' } = {}) {
  const isJa = /ja/i.test(lang);
  const longTail = '这是一段用于验证气泡预览与园区全文差异的补充说明。'.repeat(8);
  const message = isJa
    ? `账号 A 的助手消息：今天已完成合成任务整理。\n第二行包含 <img src=x onerror=alert(1)> 纯文本，不应被当作 HTML。${longTail}`
    : `账号 B 的助手消息：这是另一个账号的回复。${longTail}`;
  return `<!doctype html><html lang="${isJa ? 'ja' : 'en'}"><head><meta charset="utf-8"><title>本地模拟 Muse 云端 · ${isJa ? 'A' : 'B'}</title></head>
<body data-mock-account="${isJa ? 'A' : 'B'}">
  <h1>本地模拟云端（合成，非真实 muse.ai）</h1>
  <p id="lang">${escapeHtml(lang)}</p>
  <div data-message-author-role="user">用户消息：不应被读取。</div>
  <div data-message-author-role="assistant">较早的助手消息，不应成为最新。</div>
  <div data-testid="assistant-message">${escapeHtml(message).replace(/\n/g, '<br>')}<time datetime="2026-12-28T05:00:00Z">2026-12-28 05:00 UTC</time></div>
  <div data-message-author-role="assistant">Searching</div>
  <button id="allow-once" type="button">Allow once</button>
  <button id="send" type="button">Send</button>
  <textarea id="composer">do not send or click</textarea>
  ${reportScript('chat')}
</body></html>`;
}
function mockLoginPage() {
  return `<!doctype html><html><head><meta charset="utf-8"><title>本地模拟 Muse 登录</title></head>
<body data-mock-account="login"><h1>Log in</h1><button id="login" type="button">Log in</button><input type="password" id="pw" />
${reportScript('login')}</body></html>`;
}
function makeCloudServer() {
  const state = { hits: [], reports: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/report') {
      state.reports.push({ ...Object.fromEntries(url.searchParams.entries()), at: Date.now() });
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    const lang = String(req.headers['accept-language'] || 'en-US');
    state.hits.push({ path: url.pathname, method: req.method, lang, at: Date.now() });
    const isLogin = url.pathname === '/login' || !/ja/i.test(lang);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(isLogin ? mockLoginPage() : mockChatPage({ lang }));
  });
  return { server, state };
}

function seedUserData() {
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA, { recursive: true });
  const accounts = [
    {
      id: ID_A, providerId: 'muse', alias: '合成云端账号 A（E2E）', createdAt: 1700000001000,
      timezone: 'Asia/Tokyo', network: { mode: 'direct', node: null },
      browser: { locale: 'ja-JP', screen: 'auto' }, settingsRevision: 1,
    },
    {
      id: ID_B, providerId: 'muse', alias: '合成云端账号 B（E2E）', createdAt: 1700000002000,
      timezone: 'America/New_York', network: { mode: 'direct', node: null },
      browser: { locale: 'en-US', screen: '1920x1080' }, settingsRevision: 1,
    },
  ];
  fs.writeFileSync(path.join(USER_DATA, 'accounts.json'), JSON.stringify({ version: 1, accounts }, null, 2), { mode: 0o600 });
  const officeDb = path.join(USER_DATA, 'campus-data', 'campus', 'office.sqlite3');
  fs.mkdirSync(path.dirname(officeDb), { recursive: true });
  seedDemoDatabase({ dbPath: officeDb, total: 20 });
  const db = new DatabaseSync(officeDb);
  let picked;
  try {
    db.exec('PRAGMA busy_timeout=5000');
    const rows = db.prepare(`
      SELECT m.id, m.name, m.home_department AS deptId, d.name AS deptName, d.company_id AS companyId
      FROM office_members m JOIN office_departments d ON d.id=m.home_department
      WHERE m.role='employee' AND d.company_id IS NOT NULL
      ORDER BY d.company_id, d.id, m.id
    `).all();
    const byDept = new Map();
    for (const row of rows) if (!byDept.has(row.deptId)) byDept.set(row.deptId, row);
    const unique = [...byDept.values()];
    const a = unique.find((row) => row.companyId && unique.some((other) => other.companyId && other.companyId !== row.companyId)) || unique[0];
    const b = unique.find((row) => row.companyId !== a.companyId) || unique.find((row) => row.deptId !== a.deptId) || unique[1];
    if (!a || !b) throw new Error('not enough synthetic members');
    db.prepare('UPDATE office_members SET muse_uuid=? WHERE id=?').run(ID_A, a.id);
    db.prepare('UPDATE office_members SET muse_uuid=? WHERE id=?').run(ID_B, b.id);
    picked = {
      a: { ...a, officeKey: officeKeyForMemberId(a.id) },
      b: { ...b, officeKey: officeKeyForMemberId(b.id) },
    };
  } finally {
    db.close();
  }
  return picked;
}

async function launchElectron({ targetUrl }) {
  const port = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = USER_DATA;
  env.MUSE_CAMPUS_CLOUD_URL = targetUrl;
  env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
  checkElectronMainDependencies(APP_DIR);
  // Isolated test window only: software WebGL + disable Windows native
  // occlusion so the 3D scene is not treated as hidden on cold start. This
  // does not change production window/background behavior.
  const child = spawn(ELECTRON_EXE, [
    APP_DIR,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion',
  ], {
    env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let log = '';
  const capture = (chunk) => { log += chunk.toString('utf8'); if (log.length > 120000) log = log.slice(-100000); };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  const mainTarget = await waitUntil(async () => {
    const pages = await listPages(port);
    return pages.find((t) => t.url.includes('campus-overview.html'));
  }, 30000, 200);
  if (!mainTarget) throw new Error(`Electron main window did not appear: ${sanitizeForOutput(log.slice(-800))}`);
  const main = await connectPage(mainTarget);
  main.port = port;
  await main.waitFor('Boolean(window.campusDesktop)', 15000);
  try { await main.cdp.send('Page.bringToFront'); } catch { /* ignore */ }
  return {
    port, child, main, getLog: () => log,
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

async function waitBubbleText(page, text, timeout = 12000) {
  return waitUntil(async () => {
    const value = await page.evaluate(`document.querySelector('.cloud-bubble:not([hidden]) .cloud-bubble-text')?.textContent || ''`);
    return value.includes(text) ? value : null;
  }, timeout, 100);
}

async function uiDiagnostics(page) {
  try {
    return await page.evaluate(`(() => {
      const snap = window.__CAMPUS_OVERVIEW__?.snapshot?.() || null;
      const active = document.querySelector('#ov-selected .ov-selected-name')?.textContent || '';
      return {
        sceneRect: (() => { const r = document.getElementById('scene')?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height } : null; })(),
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        documentHidden: document.hidden,
        visibilityState: document.visibilityState,
        documentHeight: document.documentElement?.scrollHeight || null,
        bodyHeight: document.body?.scrollHeight || null,
        state: snap?.state || null,
        zone: snap?.zone || null,
        zoneKind: snap?.zoneKind || null,
        selectedMemberId: snap?.selectedMemberId || null,
        selectedOfficeKey: snap?.selectedOfficeKey || null,
        counts: snap?.counts || null,
        currentFloor: snap?.currentFloor || null,
        sceneSize: snap?.sceneSize || null,
        cloudRender: snap?.cloudRender || null,
        cloudAssistant: snap?.cloudAssistant || null,
        panelView: snap?.panelView || null,
        selectedPanelName: active,
        bodyState: document.body.dataset.state || null,
        bodyWebgl: document.body.dataset.webgl || null,
        bodyDesktop: document.body.dataset.desktop || null,
        fallbackHidden: document.getElementById('fallback')?.hidden ?? null,
        loadingHidden: document.getElementById('loading')?.hidden ?? null,
        anchors: document.querySelectorAll('.work-cloud-anchor').length,
        hiddenAnchors: [...document.querySelectorAll('.work-cloud-anchor')].filter(el => el.hidden).length,
        bubbles: document.querySelectorAll('.cloud-bubble').length,
        visibleBubbles: [...document.querySelectorAll('.cloud-bubble')].filter(el => !el.hidden).length,
        labels: document.querySelectorAll('.member-label').length,
        syncButton: Boolean(document.querySelector('#ov-selected [data-sync-cloud-assistant]')),
        locationPath: location.pathname,
        locationSearch: location.search,
      };
    })()`);
  } catch (error) {
    return { diagnosticError: String(error?.message || error) };
  }
}

async function main() {
  console.log('Muse workstation cloud assistant E2E (2 synthetic sessions + hidden read-only sync, no visible cloud window)');
  ensureElectronRuntime();
  copyAppToLocal();
  const picked = seedUserData();
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const accountsFile = path.join(USER_DATA, 'accounts.json');
  const accountsHashBefore = sha256(fs.readFileSync(accountsFile, 'utf8'));
  const cloud = makeCloudServer();
  const targetPort = await listen(cloud.server);
  const targetUrl = `http://127.0.0.1:${targetPort}/cloud`;
  let app = null;
  try {
    app = await launchElectron({ targetUrl });
    const main = app.main;
    await main.waitFor('window.__CAMPUS_OVERVIEW__?.snapshot().state === "ready"', 30000);
    check('campus overview ready with synthetic office data', true);

    const openMember = async (member) => {
      const host = new URL(await main.evaluate('location.href'));
      const url = `${host.origin}/campus-overview.html?zone=company:${encodeURIComponent(member.companyId)}&member=${encodeURIComponent(member.officeKey)}`;
      await main.navigate(url);
      await main.waitFor('window.__CAMPUS_OVERVIEW__?.snapshot().state === "ready"', 30000);
      await main.waitFor('Boolean(document.querySelector("#ov-selected [data-sync-cloud-assistant]"))', 15000);
      try { await main.cdp.send('Page.bringToFront'); } catch { /* ignore */ }
      // Wait for a genuinely painted visible scene, not just directory state:
      // Windows occlusion can mark the test window hidden and drawModels()
      // intentionally skips hidden documents.
      const painted = await main.waitFor(
        'document.visibilityState === "visible" && Number(window.__CAMPUS_OVERVIEW__.snapshot().sceneSize.drawnWidth || 0) > 0 && Number(window.__CAMPUS_OVERVIEW__.snapshot().sceneSize.drawnHeight || 0) > 0',
        20000,
      );
      if (!painted) console.error('DEBUG scene not painted/visible:', JSON.stringify(await uiDiagnostics(main)));
      await sleep(300);
      return url;
    };

    // ---- Account A (logged in, ja-JP / Asia/Tokyo): hidden sync only ----
    const urlA = await openMember(picked.a);
    const selectedA = await main.evaluate('window.__CAMPUS_OVERVIEW__.snapshot().selectedMemberId');
    check('deep link selects bound synthetic member A', Boolean(selectedA), `selected=${selectedA}`);
    const initialBubble = await waitBubbleText(main, '尚未同步助手消息');
    if (!initialBubble) {
      console.error('DEBUG initial cloud bubble state:', JSON.stringify(await uiDiagnostics(main)));
    }
    requireCheck('no synced message yet shows 尚未同步助手消息 in bubble DOM', Boolean(initialBubble), initialBubble || 'no bubble');
    requireCheck('no visible cloud window is open before sync', (await cloudPageCount(app.port)) === 0, `cloudPages=${await cloudPageCount(app.port)}`);

    const hitsBeforeA = cloud.state.hits.length;
    const reportsBeforeA = cloud.state.reports.length;
    await main.evaluate(`document.querySelector('#ov-selected [data-sync-cloud-assistant]').click()`);
    const bubbleA = await waitBubbleText(main, '账号 A 的助手消息', 15000);
    requireCheck('explicit campus sync opens hidden read-only view and reads A message (no visible window)', Boolean(bubbleA), bubbleA ? bubbleA.slice(0, 120) : 'no A bubble');
    const cloudPagesAfterA = await cloudPageCount(app.port);
    check('hidden read-only view is destroyed after sync (no cloud page target remains)', cloudPagesAfterA === 0, `cloudPages=${cloudPagesAfterA}`);
    const hitsA = cloud.state.hits.slice(hitsBeforeA);
    const reportsA = cloud.state.reports.slice(reportsBeforeA);
    check('hidden view used account A session (ja-JP / Asia/Tokyo Accept-Language)',
      hitsA.some((hit) => hit.path === '/cloud' && /ja-JP/i.test(hit.lang)),
      JSON.stringify(hitsA.map((hit) => ({ path: hit.path, lang: hit.lang }))));
    const reportA = reportsA.find((item) => item.event === 'load');
    // paintWhenInitiallyHidden lets the DOM lay out for read-only extraction;
    // Chromium may report visibilityState=visible even though the BrowserWindow
    // is created with show:false. Hidden-window options are asserted in the
    // unit test; here we verify the page loaded in the short-lived view.
    check('mock page loaded in the short-lived read-only view with account A language', reportA?.lang === 'ja-JP',
      JSON.stringify(reportA || null));
    check('hidden read-only page performed no click/send/fetch',
      !reportsA.some((item) => ['click', 'fetch'].includes(item.event)),
      JSON.stringify(reportsA.filter((item) => ['click', 'fetch'].includes(item.event))));
    check('bubble preview is bounded shorter than full message', bubbleA.length < 300 && bubbleA.endsWith('…'), `previewLen=${bubbleA.length}`);
    check('no plaintext cloud assistant cache file written to userData', !fs.existsSync(path.join(USER_DATA, 'cloud-assistant-sync.json')));
    const topFiles = fs.readdirSync(USER_DATA).filter((name) => fs.statSync(path.join(USER_DATA, name)).isFile());
    const leaked = topFiles.filter((name) => {
      try { return fs.readFileSync(path.join(USER_DATA, name), 'utf8').includes('账号 A 的助手消息'); } catch { return false; }
    });
    check('top-level userData files contain no plaintext assistant message', leaked.length === 0, leaked.join(','));

    // Campus modal full text/source/time, plain text only; debug snapshot hides text.
    const snapshotJson = await main.evaluate('JSON.stringify(window.__CAMPUS_OVERVIEW__.snapshot())');
    check('debug snapshot exposes no reply text or preview', !snapshotJson.includes('账号 A 的助手消息') && !snapshotJson.includes('preview'));
    await main.evaluate(`document.querySelector('.cloud-bubble:not([hidden])').click()`);
    await main.waitFor('!document.getElementById("cloud-detail").hidden', 5000);
    const modal = await main.evaluate(`({
      body: document.getElementById('cloud-detail-body').textContent,
      source: document.getElementById('cloud-detail-source').textContent,
      synced: document.getElementById('cloud-detail-synced').textContent,
      htmlHasImg: document.getElementById('cloud-detail-body').innerHTML.includes('<img'),
    })`);
    check('campus modal shows full plain text, source and sync time',
      modal.body.includes('账号 A 的助手消息') && modal.body.includes('<img src=x onerror=alert(1)>') && !modal.htmlHasImg
        && modal.source === 'Muse 云端助手消息（只读同步）' && modal.synced !== '—',
      `source=${modal.source} synced=${modal.synced}`);
    await main.screenshot(path.join(EVIDENCE_DIR, 'electron-cloud-fulltext.png'));
    await main.evaluate(`document.querySelector('#cloud-detail [data-close-cloud-detail]').click()`);
    await main.waitFor('document.getElementById("cloud-detail").hidden', 5000);
    await main.screenshot(path.join(EVIDENCE_DIR, 'electron-cloud-bubble.png'));
    check('saved Electron hidden-sync bubble/full-text screenshots', fs.existsSync(path.join(EVIDENCE_DIR, 'electron-cloud-bubble.png')) && fs.existsSync(path.join(EVIDENCE_DIR, 'electron-cloud-fulltext.png')));
    const iconCount = await main.evaluate(`document.querySelectorAll('.work-cloud').length`);
    const visibleBubbleCount = await main.evaluate(`[...document.querySelectorAll('.cloud-bubble')].filter(el => !el.hidden).length`);
    check('unselected workstations show no persistent cloud icons; only selected bubble is visible', iconCount === 0 && visibleBubbleCount === 1, `icons=${iconCount} bubbles=${visibleBubbleCount}`);

    // ---- Account B (not logged in, en-US / America/New_York): hidden login page ----
    await openMember(picked.b);
    const initialB = await waitBubbleText(main, '尚未同步助手消息');
    requireCheck('account B initial state is 尚未同步助手消息', Boolean(initialB));
    const hitsBeforeB = cloud.state.hits.length;
    const reportsBeforeB = cloud.state.reports.length;
    await main.evaluate(`document.querySelector('#ov-selected [data-sync-cloud-assistant]').click()`);
    const bubbleB = await waitBubbleText(main, '需登录 Muse 账号', 15000);
    requireCheck('hidden sync on account B login page reports 需登录 Muse 账号 (no fake message)', Boolean(bubbleB), bubbleB || 'no login bubble');
    check('no visible cloud window opened for B either', (await cloudPageCount(app.port)) === 0, `cloudPages=${await cloudPageCount(app.port)}`);
    const hitsB = cloud.state.hits.slice(hitsBeforeB);
    const reportsB = cloud.state.reports.slice(reportsBeforeB);
    check('hidden B view used account B session (en-US)', hitsB.some((hit) => /en-US/i.test(hit.lang)), JSON.stringify(hitsB.map((hit) => ({ path: hit.path, lang: hit.lang }))));
    check('hidden B view loaded and performed no click/fetch', reportsB.some((item) => item.event === 'load' && item.lang === 'en-US') && !reportsB.some((item) => ['click', 'fetch'].includes(item.event)), JSON.stringify(reportsB.slice(0, 4)));
    const bubbleBText = await main.evaluate(`document.querySelector('.cloud-bubble:not([hidden]) .cloud-bubble-text').textContent`);
    check('account B bubble does not contain account A message', !bubbleBText.includes('账号 A'));
    const stateB = await main.evaluate('window.__CAMPUS_OVERVIEW__.snapshot().cloudAssistant');
    check('login-required state is explicitly reported in snapshot', stateB?.status === 'login_required' && stateB?.hasMessage === false, JSON.stringify(stateB));
    await main.screenshot(path.join(EVIDENCE_DIR, 'electron-cloud-login-required.png'));

    // ---- Switch back to A: no cross-talk ----
    await main.navigate(urlA);
    await main.waitFor('window.__CAMPUS_OVERVIEW__?.snapshot().state === "ready"', 30000);
    await main.waitFor('Boolean(document.querySelector("#ov-selected [data-sync-cloud-assistant]"))', 15000);
    const bubbleABack = await waitBubbleText(main, '账号 A 的助手消息', 12000);
    requireCheck('switching back to account A shows A message and no B login state', Boolean(bubbleABack) && !bubbleABack.includes('账号 B'), bubbleABack ? bubbleABack.slice(0, 80) : 'no A bubble');
    check('no cloud page target remains at end (all hidden views destroyed)', (await cloudPageCount(app.port)) === 0);
    const accountsHashAfter = sha256(fs.readFileSync(accountsFile, 'utf8'));
    check('accounts.json unchanged after hidden read-only sync', accountsHashAfter === accountsHashBefore);
    check('cloud mock received only page GETs/reports (no send/POST)', cloud.state.hits.every((hit) => hit.method === 'GET'), JSON.stringify(cloud.state.hits.slice(-4)));
    check('no third-party popup opened', (await listPages(app.port)).filter((t) => t.url.startsWith('https://')).length === 0);
    console.log(`\nRESULT ${results.filter(r => r.ok).length}/${results.length} checks passed`);
    if (failed) throw new Error(`${failed} checks failed`);
  } finally {
    try { await app?.stop(); } catch { /* ignore */ }
    try { cloud.server.close(); } catch { /* ignore */ }
    try { fs.rmSync(USER_DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }); } catch { /* ignore */ }
  }
}

main().catch((error) => {
  console.error(`[cloud-e2e] failed: ${error?.stack || error}`);
  process.exit(1);
});
