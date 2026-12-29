#!/usr/bin/env node
// Real Electron E2E for the two-stage task delivery approval flow.
//
// Safety: synthetic accounts only, local mock cloud page, isolated userData
// under the OS temp directory, app source copied to a local temp dir. Never
// uses a real Muse account, uploads or publishes any file, or touches the
// production desktop-settings.json / proxy / timezone configuration.
//
//   node desktop/tests/task-delivery-approval-e2e.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { connect } from '../../campus/frontend/test/cdp-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const BASE_DIR = process.env.MUSE_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-task-approval-e2e');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const APP_DIR = path.join(BASE_DIR, 'app-task-approval');
const RUN_ID = `${Date.now()}-${process.pid}`;
const USER_DATA = path.join(BASE_DIR, `userdata-task-approval-${RUN_ID}`);
const ID_A = 'a1111111-1111-4111-8111-111111111111';
const ID_B = 'b2222222-2222-4222-8222-222222222222';
const TASK = 'Breaking Cn Clips Watch';
const FILE_NAME = '20261228_CST_breaking-cn-clips_CN.zip';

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
  copyFiltered('account-station', ['test', 'runner/test', 'runner/test-support', 'runner/config.json', 'data']);
  copyFiltered('campus/backend');
  copyFiltered('campus/host');
  copyFiltered('campus/frontend', ['screenshots', 'test']);
  copyFiltered('src');
  copyFiltered('scripts');
  copyFiltered('public');
  fs.copyFileSync(path.join(PROJECT_ROOT, 'package.json'), path.join(APP_DIR, 'package.json'));
  // Copy the runtime dependency closure (electron-updater + deps) into the
  // candidate tree, mirroring telegram-push-e2e.mjs. Root package overrides
  // (semver in this tree) win over nested semver, so resolve them from the
  // candidate tree's own node_modules before launching Electron.
  const rootPkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const copied = new Set();
  const copyPackage = (name) => {
    if (!name || copied.has(name)) return;
    copied.add(name);
    const src = path.join(PROJECT_ROOT, 'node_modules', name);
    if (!fs.existsSync(src)) return;
    fs.cpSync(src, path.join(APP_DIR, 'node_modules', name), { recursive: true });
    const pkgFile = path.join(src, 'package.json');
    if (!fs.existsSync(pkgFile)) return;
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    for (const dep of Object.keys(pkg.dependencies || {})) copyPackage(dep);
  };
  for (const dep of Object.keys(rootPkg.dependencies || {})) copyPackage(dep);
  for (const name of Object.keys(rootPkg.overrides || {})) copyPackage(name);
  const candidateRequire = createRequire(path.join(APP_DIR, 'package.json'));
  for (const name of new Set([
    ...Object.keys(rootPkg.dependencies || {}),
    ...Object.keys(rootPkg.overrides || {}),
  ])) {
    const resolved = candidateRequire.resolve(name);
    requireCheck(
      `candidate tree resolves runtime dependency ${name}`,
      path.resolve(resolved).startsWith(path.resolve(APP_DIR, 'node_modules') + path.sep),
      resolved,
    );
  }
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

async function minimizeWindow(cdp) {
  try {
    const info = await cdp.send('Browser.getWindowForTarget');
    if (info && info.windowId != null) {
      await cdp.send('Browser.setWindowBounds', {
        windowId: info.windowId,
        bounds: { windowState: 'minimized' },
      });
    }
  } catch { /* best-effort test-window hiding */ }
}

async function connectPage(target) {
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await minimizeWindow(cdp);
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

async function closeTarget(port, id) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${id}`, { signal: AbortSignal.timeout(1500) });
  } catch { /* ignore */ }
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

function mockPageHtml() {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>muse-task-approval-mock</title>
<style>
  body { font: 14px sans-serif; padding: 18px; }
  .review-banner, .needs-review, .generic-allow { border: 1px solid #888; padding: 10px; margin: 8px; }
  button { margin: 4px; padding: 5px 10px; }
</style></head><body>
<div id="stage"></div>
<script>
window.__mock = {
  counts: { review: 0, allow: 0, deny: 0, genericAllow: 0, genericDeny: 0 },
  scenario: '',
  reset() {
    this.counts = { review: 0, allow: 0, deny: 0, genericAllow: 0, genericDeny: 0 };
    this.scenario = '';
    document.getElementById('stage').innerHTML = '';
  },
  renderScenario(name) {
    this.scenario = name;
    const stage = document.getElementById('stage');
    const banner = (label, button) => '<div class="review-banner"><span>' + label + '</span><button id="review-btn" type="button">' + button + '</button></div>';
    const card = (opts) => '<section class="needs-review" role="dialog">'
      + '<h2>' + (opts.heading || 'Needs review') + '</h2>'
      + '<p>' + opts.question + '</p>'
      + '<p>' + opts.detail + '</p>'
      + '<p>' + (opts.fileLabel || 'File') + ' ' + opts.file + '</p>'
      + '<p>Size 12.4 MB</p>'
      + '<p>' + (opts.visibilityLabel || 'Visibility') + ' ' + opts.visibility + '</p>'
      + '<p>' + (opts.expiryLabel || 'Expires In') + ' ' + opts.expiry + '</p>'
      + '<div class="actions"><button id="allow-btn" type="button">' + (opts.allowLabel || 'Allow') + '</button>'
      + '<button id="deny-btn" type="button">' + (opts.denyLabel || 'Deny') + '</button></div>'
      + '</section>';
    const enQuestion = 'Allow Jason to upload this file and create a public link for ${TASK}?';
    const enDetail = 'This is for the scheduled task “${TASK}”.';
    const zhQuestion = '允许 Jason 上传此文件并为 ${TASK} 创建公开链接？';
    const zhDetail = '这是为计划任务“${TASK}”。';
    const enCard = (overrides = {}) => card(Object.assign({
      heading: 'Needs review',
      question: enQuestion,
      detail: enDetail,
      file: '${FILE_NAME}',
      visibility: 'Anyone with the link can access this file',
      expiry: '48 hr',
    }, overrides));
    const zhCard = (overrides = {}) => card(Object.assign({
      heading: '待审核',
      question: zhQuestion,
      detail: zhDetail,
      fileLabel: '文件',
      visibilityLabel: '可见性',
      expiryLabel: '有效期',
      file: '${FILE_NAME}',
      visibility: '任何拥有链接的人都可以访问此文件',
      expiry: '48 小时',
      allowLabel: '允许',
      denyLabel: '拒绝',
    }, overrides));
    const panels = {
      en: () => enCard(),
      zh: () => zhCard(),
      'unknown-file': () => enCard({ file: '20261228_CST_unknown_CN.pdf' }),
      'expiry-72': () => enCard({ expiry: '72 hr' }),
      'visibility-private-en': () => enCard({ visibility: 'Only you can access this file' }),
      'visibility-private-zh': () => zhCard({ visibility: '任何拥有链接的人都可以访问此文件（仅自己可见）' }),
      finance: () => card({
        heading: 'Needs review',
        question: 'Allow Jason to pay the finance invoice for ${TASK}?',
        detail: 'This is for the scheduled task “${TASK}”.',
        file: '${FILE_NAME}',
        visibility: 'Anyone with the link can access this file',
        expiry: '48 hr',
      }),
      'non-matching-task': () => enCard({
        question: 'Allow Jason to upload this file and create a public link for Another Task?',
        detail: 'This is for the scheduled task “Another Task”.',
      }),
      'safe-video': () => enCard({ file: 'runway10-full.mp4' }),
      'safe-zip': () => enCard({ file: 'archive-${RUN_ID}.zip' }),
      'sensitive-underscore': () => enCard({ file: 'account_password.zip' }),
      'sensitive-finance': () => enCard({ detail: enDetail + ' Pay the finance invoice.' }),
      'mixed-files': () => enCard({ file: 'clip.mp4 report.pdf' }),
      'question-detail-mismatch': () => enCard({
        question: 'Allow Jason to upload this file and create a public link for Another Task?',
      }),
      'no-task-detail': () => enCard({ detail: '' }),
      expired: () => enCard({ expiry: 'Expires In 48 hr (Expired)' }),
      'over-48-fraction': () => enCard({ expiry: 'Expires In 48.004 hr' }),
      restricted: () => enCard({ visibility: 'Anyone with the link can access this file (Only you can access)' }),
    };
    if (name === 'ancestor-combine') {
      stage.innerHTML = banner('A task needs review', 'Review') + '<div id="panel"></div>';
      window.__mock.pendingPanel = () => '<div class="wrapper"><p id="external-question">Allow Jason to upload this file and create a public link for ${TASK}?</p>'
        + '<section class="needs-review" role="dialog"><h2>Needs review</h2>'
        + '<p>This is for the scheduled task “${TASK}”.</p>'
        + '<p>File runway10-full.mp4</p><p>Size 12.4 MB</p>'
        + '<p>Visibility Anyone with the link can access this file</p><p>Expires In 48 hr</p>'
        + '<div class="actions"><button id="allow-btn" type="button">Allow</button><button id="deny-btn" type="button">Deny</button></div>'
        + '</section></div>';
      return true;
    }
    if (name === 'generic') {
      stage.innerHTML = '<div class="generic-allow"><p>Allow this site to read your files?</p>'
        + '<button id="generic-allow-btn" type="button">Allow</button>'
        + '<button id="generic-deny-btn" type="button">Deny</button></div>';
      return true;
    }
    if (!panels[name]) return false;
    stage.innerHTML = banner(name === 'zh' || name === 'visibility-private-zh' ? '有任务需要审核' : 'A task needs review',
      name === 'zh' || name === 'visibility-private-zh' ? '审核' : 'Review')
      + '<div id="panel"></div>';
    window.__mock.pendingPanel = panels[name];
    return true;
  },
};
document.addEventListener('click', (event) => {
  const id = event.target && event.target.id;
  const report = (kind) => {
    try {
      fetch('/event', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event: kind,
          scenario: window.__mock.scenario,
          path: location.pathname + location.search,
        }),
      }).catch(() => {});
    } catch { /* ignore */ }
  };
  if (id === 'review-btn') {
    window.__mock.counts.review += 1;
    report('review');
    const panel = document.getElementById('panel');
    if (panel && window.__mock.pendingPanel) panel.innerHTML = window.__mock.pendingPanel();
  } else if (id === 'allow-btn') {
    window.__mock.counts.allow += 1;
    report('allow');
    const card = event.target.closest('.needs-review');
    if (card) card.remove();
  } else if (id === 'deny-btn') {
    window.__mock.counts.deny += 1;
    report('deny');
    const card = event.target.closest('.needs-review');
    if (card) card.remove();
  } else if (id === 'generic-allow-btn') {
    window.__mock.counts.genericAllow += 1;
    report('genericAllow');
    const box = event.target.closest('.generic-allow');
    if (box) box.remove();
  } else if (id === 'generic-deny-btn') {
    window.__mock.counts.genericDeny += 1;
    report('genericDeny');
    const box = event.target.closest('.generic-allow');
    if (box) box.remove();
  }
});
const initialScenario = new URLSearchParams(location.search).get('scenario');
if (initialScenario) {
  setTimeout(() => {
    try { window.__mock.renderScenario(initialScenario); } catch { /* ignore */ }
  }, 60);
}
</script></body></html>`;
}

function makeMockServer() {
  const events = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/event') {
      let body = '';
      req.on('data', (chunk) => { body += chunk.toString('utf8'); if (body.length > 4096) body = body.slice(0, 4096); });
      req.on('end', () => {
        try { events.push(JSON.parse(body)); } catch { /* ignore malformed mock event */ }
        res.writeHead(204, { 'cache-control': 'no-store' });
        res.end();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(mockPageHtml());
  });
  return { server, events };
}

async function launchElectron({ userData, targetUrl }) {
  const port = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = userData;
  env.MUSE_CAMPUS_CLOUD_URL = targetUrl;
  env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
  env.NODE_PATH = path.join(APP_DIR, 'node_modules');
  const child = spawn(
    ELECTRON_EXE,
    [APP_DIR, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', '--disable-gpu',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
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
  if (!mainTarget) throw new Error(`Electron main window did not appear (logs: ${log.slice(-800)})`);
  const main = await connectPage(mainTarget);
  await main.waitFor('Boolean(window.campusDesktop)', 15000);
  return {
    port,
    child,
    main,
    getLog: () => log,
    async stop() {
      // Bounded teardown: never await a CDP evaluation that closes its own
      // page (the WebSocket can disappear before the response arrives).
      try { main.close(); } catch { /* ignore */ }
      await waitUntil(() => child.exitCode !== null, 150, 50);
      if (child.exitCode === null) {
        try { child.kill(); } catch { /* ignore */ }
        await waitUntil(() => child.exitCode !== null, 1500, 60);
      }
      if (child.exitCode === null) {
        try {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } catch { /* ignore */ }
        await waitUntil(() => child.exitCode !== null, 1500, 60);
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

async function openAccount(accounts, id) {
  return accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(id)})`);
}

async function runBackgroundPhase({ mock, targetUrl, envModule }) {
  console.log('\n-- Background task delivery phase (synthetic account C) --');
  const ID_C = 'c3333333-3333-4333-8333-333333333333';
  const BG_USER_DATA = path.join(BASE_DIR, `userdata-task-approval-bg-${RUN_ID}`);
  const OBS_USER_DATA = path.join(BASE_DIR, `userdata-task-approval-observer-${RUN_ID}`);
  const baseOrigin = new URL(targetUrl).origin;
  const seed = (userData, settings) => {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.mkdirSync(userData, { recursive: true });
    const envSettings = envModule.resolveEffectiveSettings({
      network: { mode: 'direct' },
      timezone: 'Asia/Shanghai',
      browser: { locale: 'auto', screen: 'auto' },
    }, null, { accountId: ID_C }).settings;
    fs.writeFileSync(path.join(userData, 'accounts.json'), JSON.stringify({
      version: 1,
      accounts: [{
        id: ID_C,
        providerId: 'muse',
        alias: '合成账号 C（后台任务审批 E2E）',
        createdAt: 1700000003000,
        ...envSettings,
        settingsRevision: 1,
      }],
    }, null, 2), { mode: 0o600 });
    fs.writeFileSync(path.join(userData, 'desktop-settings.json'), JSON.stringify(settings, null, 2), { mode: 0o600 });
  };

  const clients = [];
  let app = null;
  try {
    seed(BG_USER_DATA, { museAutoApprove: true, backgroundAutoApprove: true });
    requireCheck('background isolation: test userData is under the OS temp directory', path.resolve(BG_USER_DATA).startsWith(path.resolve(os.tmpdir())), BG_USER_DATA);
    app = await launchElectron({ userData: BG_USER_DATA, targetUrl });
    const targetC = await waitCloudTarget(app);
    requireCheck('global + background auto-approval ON: hidden background window opens automatically', Boolean(targetC), targetC?.url || 'missing');
    const pageC = await connectPage(targetC);
    clients.push(pageC);
    await pageC.waitFor('Boolean(window.__mock)', 10000);
    const topLevel = await pageC.evaluate('window.top === window && !window.opener');
    check('background-safe approval only runs in the top-level account window', topLevel === true, String(topLevel));

    await pageC.evaluate("window.__mock.renderScenario('safe-video')");
    let ok = await pageC.waitFor("window.__mock.counts.review === 1 && window.__mock.counts.allow === 1", 8000);
    let countsC = await pageC.evaluate('window.__mock.counts');
    requireCheck('background safe public video <=48h: Review then Allow', ok && countsC.review === 1 && countsC.allow === 1, JSON.stringify(countsC));

    await pageC.evaluate("window.__mock.renderScenario('safe-zip')");
    ok = await pageC.waitFor("window.__mock.counts.review === 2 && window.__mock.counts.allow === 2", 8000);
    countsC = await pageC.evaluate('window.__mock.counts');
    requireCheck('background safe public ZIP <=48h: Review then Allow', ok && countsC.allow === 2, JSON.stringify(countsC));

    const blockedScenarios = [
      ['sensitive-underscore', 'background sensitive account_password.zip stays pending'],
      ['sensitive-finance', 'background finance text stays pending'],
      ['mixed-files', 'background mixed/unknown file card stays pending'],
      ['unknown-file', 'background unknown file type stays pending'],
      ['question-detail-mismatch', 'background question/detail task mismatch stays pending'],
      ['no-task-detail', 'background missing scheduled-task detail stays pending'],
      ['expired', 'background expired card stays pending'],
      ['over-48-fraction', 'background 48.004h unrounded over-limit stays pending'],
      ['restricted', 'background restricted/ambiguous visibility stays pending'],
      ['ancestor-combine', 'background ancestor/sibling text assembly is rejected'],
    ];
    for (const [scenario, label] of blockedScenarios) {
      const before = await pageC.evaluate('window.__mock.counts');
      await pageC.evaluate(`window.__mock.renderScenario(${JSON.stringify(scenario)})`);
      const opened = await pageC.waitFor(`window.__mock.counts.review === ${before.review + 1}`, 8000);
      await sleep(900);
      const after = await pageC.evaluate('window.__mock.counts');
      requireCheck(label, opened && after.allow === before.allow && after.deny === before.deny, `${scenario} opened=${opened} before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
    }

    // Popup must not inherit background window approval.
    const beforePopup = new Set((await listPages(app.port)).map((t) => t.id));
    await pageC.evaluate("(() => { window.open('/cloud?popup=1', '_blank'); return true; })()");
    const popupTarget = await waitCloudTarget(app, beforePopup);
    if (popupTarget) {
      const popup = await connectPage(popupTarget);
      clients.push(popup);
      await popup.waitFor('Boolean(window.__mock)', 10000);
      const opener = await popup.evaluate('Boolean(window.opener)');
      await popup.evaluate("window.__mock.renderScenario('safe-video')");
      await sleep(1400);
      const popupCounts = await popup.evaluate('window.__mock.counts');
      requireCheck('popup of background window does not inherit background approval', opener && popupCounts.review === 0 && popupCounts.allow === 0, JSON.stringify(popupCounts));
      popup.close();
      await closeTarget(app.port, popupTarget.id);
      await sleep(300);
    } else {
      requireCheck('popup of background window opens on local mock', false, 'missing');
    }

    // Promote the SAME hidden window in place; page state/target must remain.
    const marker = `promotion-${RUN_ID}`;
    await pageC.evaluate(`window.__promotionMarker = ${JSON.stringify(marker)}`);
    const accounts = await openAccountsWindow(app);
    clients.push(accounts);
    await openAccount(accounts, ID_C);
    await minimizeWindow(pageC.cdp);
    await sleep(500);
    const pagesAfterPromote = await listPages(app.port);
    const sameTarget = pagesAfterPromote.some((t) => t.id === targetC.id);
    check('promotion keeps the original cloud target/window (no reload)', sameTarget, `ids=${pagesAfterPromote.map((t) => t.id).join(',')}`);
    const markerAfter = await pageC.evaluate('window.__promotionMarker');
    requireCheck('promotion preserves running page state/tasks', markerAfter === marker, String(markerAfter));
    await sleep(300);
    const beforePromoted = await pageC.evaluate('window.__mock.counts');
    await pageC.evaluate("window.__mock.renderScenario('safe-video')");
    await sleep(1400);
    const afterPromoted = await pageC.evaluate('window.__mock.counts');
    requireCheck('promoted foreground window no longer auto-approves background-safe video', afterPromoted.review === beforePromoted.review && afterPromoted.allow === beforePromoted.allow, JSON.stringify({ before: beforePromoted, after: afterPromoted }));

    // Close promoted window: closing a background-created window with both
    // switches still on schedules a fresh hidden background window.
    pageC.close();
    await closeTarget(app.port, targetC.id);
    const reopened = await waitUntil(async () => {
      const pages = await listPages(app.port);
      return pages.find((t) => t.id !== targetC.id && t.url.includes('/cloud') && !t.url.includes('popup=1'));
    }, 12000, 150);
    requireCheck('closing the promoted window returns to a background window while both switches stay on', Boolean(reopened), reopened?.url || 'missing');

    const settingsPage = await openSettingsWindow(app);
    clients.push(settingsPage);
    await settingsPage.waitFor('Boolean(window.campusSettings)', 10000);
    const noteText = await settingsPage.evaluate('document.querySelector(\'[data-i18n="autoApproveNote"]\').textContent');
    check('settings next to the switch explains qualifying public video/ZIP approval', /视频\/ZIP/.test(noteText) && /48 小时/.test(noteText), noteText.slice(0, 120));

    // Background switch OFF destroys the background window and revokes approval.
    await settingsPage.evaluate('window.campusSettings.setBackgroundAutoApprove(false)');
    const destroyedByBackgroundOff = await waitUntil(async () => !(await listPages(app.port)).some((t) => t.id === reopened?.id), 6000, 120);
    requireCheck('background switch OFF destroys the hidden background window', destroyedByBackgroundOff, '');

    // Re-enable background, then global OFF must also destroy it and revoke.
    await settingsPage.evaluate('window.campusSettings.setBackgroundAutoApprove(true)');
    const reopened2 = await waitUntil(async () => {
      const pages = await listPages(app.port);
      return pages.find((t) => t.url.includes('/cloud') && !t.url.includes('popup=1'));
    }, 12000, 150);
    requireCheck('background switch ON reopens a background window when global is still ON', Boolean(reopened2), reopened2?.url || 'missing');
    await settingsPage.evaluate('window.campusSettings.setAutoApprove(false)');
    const destroyedByGlobalOff = await waitUntil(async () => !(await listPages(app.port)).some((t) => t.id === reopened2?.id), 6000, 120);
    requireCheck('global switch OFF also destroys the hidden background window', destroyedByGlobalOff, '');
    await sleep(500);

    // Opening foreground after switches are off uses the normal visible-mode
    // remembered-ZIP flow; a video with no remembered rule must stay pending.
    const beforeVisible = new Set((await listPages(app.port)).map((t) => t.id));
    await openAccount(accounts, ID_C);
    const visibleTarget = await waitCloudTarget(app, beforeVisible);
    requireCheck('account opens as a normal visible window after config is off', Boolean(visibleTarget), visibleTarget?.url || 'missing');
    if (visibleTarget) {
      const visiblePage = await connectPage(visibleTarget);
      clients.push(visiblePage);
      await visiblePage.waitFor('Boolean(window.__mock)', 10000);
      await visiblePage.evaluate("window.__mock.renderScenario('safe-video')");
      const reviewOpened = await visiblePage.waitFor("window.__mock.counts.review === 1", 8000);
      await sleep(1200);
      const visibleCounts = await visiblePage.evaluate('window.__mock.counts');
      requireCheck('visible window keeps strict remembered-ZIP mode and does not auto-approve video', reviewOpened && visibleCounts.allow === 0, JSON.stringify(visibleCounts));
    }
  } finally {
    for (const client of clients) client.close();
    if (app) await app.stop();
  }

  // Ordinary hidden read-only observer (explicit sync) must not approve cards
  // even while global auto-approval is ON and background approval is OFF.
  seed(OBS_USER_DATA, { museAutoApprove: true, backgroundAutoApprove: false });
  let observerApp = null;
  try {
    mock.events.length = 0;
    observerApp = await launchElectron({ userData: OBS_USER_DATA, targetUrl: `${baseOrigin}/cloud-observer?scenario=safe-video` });
    await observerApp.main.evaluate(`window.campusDesktop.syncCloudAssistant({ accountUuid: ${JSON.stringify(ID_C)} })`);
    await sleep(700);
    const observerEvents = mock.events.filter((e) => typeof e.path === 'string' && e.path.startsWith('/cloud-observer'));
    check('ordinary hidden read-only observer does not inherit approval', observerEvents.length === 0, JSON.stringify(observerEvents).slice(0, 200));
  } finally {
    if (observerApp) await observerApp.stop();
  }
}

async function main() {
  console.log('Muse task delivery approval E2E (local mock, 2 synthetic accounts)');
  ensureElectronRuntime();
  copyAppToLocal();
  fs.mkdirSync(USER_DATA, { recursive: true });
  requireCheck('isolation: test userData is under the OS temp directory, not production', path.resolve(USER_DATA).startsWith(path.resolve(os.tmpdir())), USER_DATA);

  const mock = makeMockServer();
  const mockPort = await listen(mock.server);
  const targetUrl = `http://127.0.0.1:${mockPort}/cloud`;

  const envModule = await import(pathToFileURL(path.join(APP_DIR, 'desktop', 'account-environment.mjs')).href);
  const settingsA = envModule.resolveEffectiveSettings({
    network: { mode: 'direct' },
    timezone: 'Asia/Shanghai',
    browser: { locale: 'auto', screen: 'auto' },
  }, null, { accountId: ID_A }).settings;
  const settingsB = envModule.resolveEffectiveSettings({
    network: { mode: 'direct' },
    timezone: 'America/New_York',
    browser: { locale: 'auto', screen: 'auto' },
  }, null, { accountId: ID_B }).settings;
  fs.writeFileSync(path.join(USER_DATA, 'accounts.json'), JSON.stringify({
    version: 1,
    accounts: [
      { id: ID_A, providerId: 'muse', alias: '合成账号 A（任务审批 E2E）', createdAt: 1700000001000, ...settingsA, settingsRevision: 1 },
      { id: ID_B, providerId: 'muse', alias: '合成账号 B（任务审批 E2E）', createdAt: 1700000002000, ...settingsB, settingsRevision: 1 },
    ],
  }, null, 2), { mode: 0o600 });
  // Global legacy auto-approve is ON for the unauthorized-task scenario.
  fs.writeFileSync(path.join(USER_DATA, 'desktop-settings.json'), JSON.stringify({ museAutoApprove: true }, null, 2), { mode: 0o600 });

  let app = null;
  const clients = [];
  try {
    app = await launchElectron({ userData: USER_DATA, targetUrl });
    const accounts = await openAccountsWindow(app);
    clients.push(accounts);

    // ---- Account A: unauthorized card must not get a legacy global Allow ----
    await openAccount(accounts, ID_A);
    const targetA = await waitCloudTarget(app);
    requireCheck('account A cloud window opens on the local mock', Boolean(targetA), targetA?.url || 'missing');
    const pageA = await connectPage(targetA);
    clients.push(pageA);
    await pageA.waitFor('Boolean(window.__mock)', 10000);
    await pageA.evaluate("window.__mock.renderScenario('en')");
    const reviewClicked = await pageA.waitFor("window.__mock.counts.review === 1", 8000);
    await sleep(1500);
    const countsA1 = await pageA.evaluate('window.__mock.counts');
    requireCheck(
      'global auto-approve ON + task not authorized: Review opens once, Allow stays 0',
      reviewClicked && countsA1.review === 1 && countsA1.allow === 0 && countsA1.deny === 0,
      JSON.stringify(countsA1),
    );
    const pendingPrompts = await app.main.evaluate('window.campusDesktop.listPrompts()');
    const pendingForA = Array.isArray(pendingPrompts) ? pendingPrompts.find((item) => item.accountId === ID_A) : null;
    check(
      'existing pending-prompt mechanism lists the unmatched card for user review',
      Boolean(pendingForA && pendingForA.prompts.some((prompt) => prompt.type === 'approval' && /Breaking Cn Clips Watch/.test(prompt.title || ''))),
      JSON.stringify(pendingForA?.prompts || []).slice(0, 200),
    );
    check('unauthorized card is listed for user review in settings', await (async () => {
      const settings = await openSettingsWindow(app);
      clients.push(settings);
      const shown = await settings.waitFor(
        `Boolean(document.querySelector('[data-remember-account="${ID_A}"][data-remember-task="${TASK}"]'))`,
        8000,
      );
      if (!shown) return false;
      const text = await settings.evaluate('document.getElementById("task-approval-pending").innerText');
      return /ZIP/.test(text) && /48/.test(text) && /Anyone with the link/.test(text);
    })(), '');

    // ---- Remember rule for account A via the settings UI ----
    const settings = clients.find((p) => p === clients[clients.length - 1]);
    await settings.evaluate(`(() => {
      const btn = document.querySelector('[data-remember-account="${ID_A}"][data-remember-task="${TASK}"]');
      if (!btn) throw new Error('remember button missing');
      btn.click();
      return true;
    })()`);
    const autoAfterRule = await pageA.waitFor("window.__mock.counts.allow === 1", 8000);
    const countsA2 = await pageA.evaluate('window.__mock.counts');
    requireCheck(
      'remembering the account+task rule auto-clicks the actual card Allow once',
      autoAfterRule && countsA2.allow === 1 && countsA2.deny === 0,
      JSON.stringify(countsA2),
    );
    check('settings window shows the remembered rule', await settings.waitFor(
      `document.getElementById('task-approval-rules').innerText.includes(${JSON.stringify(TASK)})`,
      5000,
    ), '');

    // ---- Same task second delivery: no manual click ----
    await pageA.evaluate("window.__mock.renderScenario('en')");
    const secondDelivery = await pageA.waitFor("window.__mock.counts.review === 2 && window.__mock.counts.allow === 2", 8000);
    const countsA3 = await pageA.evaluate('window.__mock.counts');
    requireCheck('same task second delivery auto-approves without manual click', secondDelivery, JSON.stringify(countsA3));

    // ---- Chinese two-stage card with the same authorized task ----
    await pageA.evaluate("window.__mock.renderScenario('zh')");
    const zhDelivery = await pageA.waitFor("window.__mock.counts.review === 3 && window.__mock.counts.allow === 3", 8000);
    const countsA4 = await pageA.evaluate('window.__mock.counts');
    requireCheck('Chinese two-stage card auto-approves when the task rule matches', zhDelivery, JSON.stringify(countsA4));

    // ---- Blocked / non-matching scenarios on account A ----
    const blockedScenarios = [
      ['non-matching-task', 'non-matching task is not auto-approved'],
      ['unknown-file', 'non-ZIP file is not auto-approved'],
      ['expiry-72', 'expiry over 48 hours is not auto-approved'],
      ['visibility-private-en', 'restricted English visibility is not auto-approved'],
      ['visibility-private-zh', 'Chinese restricted visibility is not auto-approved (regression)'],
      ['finance', 'finance request is not auto-approved'],
    ];
    for (const [scenario, label] of blockedScenarios) {
      const before = await pageA.evaluate('window.__mock.counts');
      await pageA.evaluate(`window.__mock.renderScenario(${JSON.stringify(scenario)})`);
      const opened = await pageA.waitFor(`window.__mock.counts.review === ${before.review + 1}`, 7000);
      await sleep(900);
      const after = await pageA.evaluate('window.__mock.counts');
      requireCheck(label, opened && after.allow === before.allow && after.deny === before.deny, `${scenario} opened=${opened} before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
    }

    // ---- Legacy compatibility: generic Allow still follows the global toggle ----
    await settings.evaluate('window.campusSettings.setAutoApprove(false)');
    await sleep(300);
    await pageA.evaluate("window.__mock.renderScenario('generic')");
    await sleep(1400);
    const genericOff = await pageA.evaluate('window.__mock.counts.genericAllow');
    requireCheck('global auto-approve OFF: generic Allow stays 0', genericOff === 0, `genericAllow=${genericOff}`);
    await settings.evaluate('window.campusSettings.setAutoApprove(true)');
    await sleep(300);
    await pageA.evaluate("window.__mock.renderScenario('generic')");
    const genericOn = await pageA.waitFor("window.__mock.counts.genericAllow === 1", 6000);
    requireCheck('global auto-approve ON: legacy generic Allow still works outside task review', genericOn, '');

    // ---- Account isolation: rule for A never approves B ----
    const targetsBeforeB = new Set((await listPages(app.port)).map((t) => t.id));
    await openAccount(accounts, ID_B);
    const targetB = await waitCloudTarget(app, targetsBeforeB);
    requireCheck('account B cloud window opens', Boolean(targetB), targetB?.url || 'missing');
    const pageB = await connectPage(targetB);
    clients.push(pageB);
    await pageB.waitFor('Boolean(window.__mock)', 10000);
    await pageB.evaluate("window.__mock.renderScenario('en')");
    const reviewB = await pageB.waitFor("window.__mock.counts.review === 1", 8000);
    await sleep(1500);
    const countsB = await pageB.evaluate('window.__mock.counts');
    requireCheck(
      'account isolation: account A rule does not auto-approve account B (Review opens, Allow 0)',
      reviewB && countsB.review === 1 && countsB.allow === 0,
      JSON.stringify(countsB),
    );

    // ---- Metadata-only report and per-account rules files ----
    const reportFile = path.join(USER_DATA, 'task-delivery-approval-report.json');
    const rulesFile = path.join(USER_DATA, 'task-delivery-approval-rules.json');
    const reportRaw = fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : '';
    const rulesRaw = fs.existsSync(rulesFile) ? fs.readFileSync(rulesFile, 'utf8') : '';
    const report = reportRaw ? JSON.parse(reportRaw) : { entries: [] };
    const rules = rulesRaw ? JSON.parse(rulesRaw) : { rules: {} };
    check('report contains metadata decisions', Array.isArray(report.entries) && report.entries.some((e) => e.decision === 'auto_approved' && e.taskName === TASK && e.fileType === 'zip' && e.visibility === 'anyone_with_link' && e.expiresInHours === 48), `entries=${report.entries?.length}`);
    check('report contains no file name, public link, actor, or page content', !/20261228_CST_breaking-cn-clips_CN\.zip|https?:\/\/|Allow Jason|Jason|breaking-cn-clips_CN/.test(reportRaw), reportRaw.slice(0, 200));
    check('rules file binds the rule only to account A', Boolean(rules.rules?.[ID_A]?.some((r) => r.taskName === TASK && r.scope === 'zip-public-link-48h')) && !rules.rules?.[ID_B]?.length, Object.keys(rules.rules || {}).join(','));

    // ---- Test did not modify the seeded account proxy/timezone settings ----
    const seeded = JSON.parse(fs.readFileSync(path.join(USER_DATA, 'accounts.json'), 'utf8'));
    const accA = seeded.accounts.find((a) => a.id === ID_A);
    const accB = seeded.accounts.find((a) => a.id === ID_B);
    check('synthetic accounts keep direct network and original timezones', accA?.network?.mode === 'direct' && accA?.timezone === 'Asia/Shanghai' && accB?.network?.mode === 'direct' && accB?.timezone === 'America/New_York', `${accA?.network?.mode}/${accA?.timezone} ${accB?.network?.mode}/${accB?.timezone}`);

    // Stop the visible-flow app before starting the isolated background phase.
    for (const client of clients) client.close();
    clients.length = 0;
    await app.stop();
    app = null;
    await runBackgroundPhase({ mock, targetUrl, envModule });
  } finally {
    for (const client of clients) client.close();
    if (app) await app.stop();
    await new Promise((resolve) => mock.server.close(resolve));
  }

  console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}: ${results.length - failed}/${results.length}`);
  if (failed) process.exit(1);
}

main().catch((error) => {
  console.error('E2E crashed:', error?.stack || error);
  process.exit(1);
});
