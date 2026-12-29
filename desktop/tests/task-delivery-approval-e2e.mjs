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
import { spawn } from 'node:child_process';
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
    };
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
  if (id === 'review-btn') {
    window.__mock.counts.review += 1;
    const panel = document.getElementById('panel');
    if (panel && window.__mock.pendingPanel) panel.innerHTML = window.__mock.pendingPanel();
  } else if (id === 'allow-btn') {
    window.__mock.counts.allow += 1;
    const card = event.target.closest('.needs-review');
    if (card) card.remove();
  } else if (id === 'deny-btn') {
    window.__mock.counts.deny += 1;
    const card = event.target.closest('.needs-review');
    if (card) card.remove();
  } else if (id === 'generic-allow-btn') {
    window.__mock.counts.genericAllow += 1;
    const box = event.target.closest('.generic-allow');
    if (box) box.remove();
  } else if (id === 'generic-deny-btn') {
    window.__mock.counts.genericDeny += 1;
    const box = event.target.closest('.generic-allow');
    if (box) box.remove();
  }
});
</script></body></html>`;
}

function makeMockServer() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(mockPageHtml());
  });
  return { server };
}

async function launchElectron({ userData, targetUrl }) {
  const port = await freePort();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.MUSE_CAMPUS_DESKTOP_USERDATA = userData;
  env.MUSE_CAMPUS_CLOUD_URL = targetUrl;
  env.MUSE_CAMPUS_E2E_RUN = RUN_ID;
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
  if (!mainTarget) throw new Error(`Electron main window did not appear (logs: ${log.slice(-800)})`);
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

async function openAccount(accounts, id) {
  return accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(id)})`);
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
