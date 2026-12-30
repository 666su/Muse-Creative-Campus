#!/usr/bin/env node
// Real Electron E2E for pending-choice confirmation and cancel/local-dismiss.
//
// Safety: synthetic account, synthetic prompt text, local mock Muse page,
// isolated userData and copied app under the OS temp directory. No real Muse
// account/window, network service, upload, release or production settings.
//
//   node desktop/tests/muse-prompts-e2e.mjs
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
const BASE_DIR = process.env.MUSE_PROMPTS_E2E_BASE || path.join(os.tmpdir(), 'muse-campus-prompts-e2e');
const ELECTRON_EXE = path.join(BASE_DIR, 'electron-dist', 'electron.exe');
const APP_DIR = path.join(BASE_DIR, 'app-prompts');
const RUN_ID = `${Date.now()}-${process.pid}`;
const USER_DATA = path.join(BASE_DIR, `userdata-prompts-${RUN_ID}`);
const ID_A = 'd4444444-4444-4444-8444-444444444444';
const ALIAS = '合成账号 Prompts E2E';

let failed = 0;
const results = [];
function check(name, ok, detail = '') {
  const safe = detail == null ? '' : String(detail).replace(/[\r\n\t]+/g, ' ').slice(0, 220);
  results.push({ name, ok: Boolean(ok), detail: safe });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${safe ? ` — ${safe}` : ''}`);
  return Boolean(ok);
}
function requireCheck(name, ok, detail = '') {
  if (!check(name, ok, detail)) throw new Error(`check failed: ${name}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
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

async function reloadMockPage(page) {
  const before = await page.evaluate('performance.timeOrigin');
  await page.cdp.send('Page.reload');
  const loaded = await waitUntil(async () => {
    try {
      return Boolean(await page.evaluate(`Boolean(window.__mock) && performance.timeOrigin !== ${JSON.stringify(before)}`));
    } catch {
      return false;
    }
  }, 10000, 150);
  if (!loaded) throw new Error('mock page did not reload into a new document with window.__mock');
  return loaded;
}

function mockMuseHtml() {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>muse-prompts-mock</title>
<style>
  body { font: 14px sans-serif; padding: 18px; }
  button { margin: 4px; padding: 6px 12px; }
  .choice-row button { border: 1px dashed #888; }
  [aria-disabled="true"] { opacity: .5; }
</style></head><body>
<div id="shared-main"><div id="stage"></div></div>
<script>
window.__mock = {
  counts: { A: 0, B: 0, allow: 0, deny: 0 },
  renderChoice(options = {}) {
    const title = options.title || '合成待选事项';
    document.getElementById('stage').innerHTML = '<section class="card" data-synthetic-card="1" data-message-id="shared-turn">'
      + '<p class="question">' + title + '</p>'
      + '<div class="choice-row">'
      + '<button type="button" data-choice="A">方案甲</button>'
      + '<button type="button" data-choice="B">方案乙</button>'
      + '</div>'
      + '</section>';
    return true;
  },
  renderApproval(title) {
    document.getElementById('stage').innerHTML = '<section class="card" data-synthetic-card="1">'
      + '<p class="question">' + title + '</p>'
      + '<div class="approval-row">'
      + '<button type="button" data-approval="allow">Allow</button>'
      + '<button type="button" data-approval="deny">Deny</button>'
      + '</div></section>';
    return true;
  },
  markPressedPending(choice = 'A') {
    const button = document.querySelector('button[data-choice="' + choice + '"]');
    if (!button) return false;
    button.setAttribute('aria-pressed', 'true');
    return true;
  },
  markSubmitted(choice = 'A') {
    const card = document.querySelector('.card');
    if (!card) return false;
    const selected = card.querySelector('button[data-choice="' + choice + '"]');
    if (!selected) return false;
    for (const button of card.querySelectorAll('button[data-choice]')) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
      button.removeAttribute('aria-pressed');
      button.removeAttribute('aria-checked');
    }
    selected.setAttribute('aria-pressed', 'true');
    selected.setAttribute('aria-checked', 'true');
    card.setAttribute('data-state', 'submitted');
    return true;
  },
  clearStage() {
    document.getElementById('stage').innerHTML = '';
    return true;
  },
};
document.addEventListener('click', (event) => {
  const button = event.target && event.target.closest && event.target.closest('button');
  if (!button) return;
  if (button.dataset.choice) {
    window.__mock.counts[button.dataset.choice] += 1;
    return;
  }
  if (button.dataset.approval) window.__mock.counts[button.dataset.approval] += 1;
});
</script></body></html>`;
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

async function waitCloudTarget(app, exclude = new Set()) {
  return waitUntil(async () => {
    const pages = await listPages(app.port);
    return pages.find((t) => t.type === 'page' && t.url.includes('/cloud') && !exclude.has(t.id));
  }, 15000, 200);
}

async function main() {
  console.log('Muse pending-choice confirmation/cancel E2E (local mocks, synthetic account)');
  ensureElectronRuntime();
  copyAppToLocal();
  fs.mkdirSync(USER_DATA, { recursive: true });
  requireCheck(
    'isolation: userData is under the OS temp directory',
    path.resolve(USER_DATA).startsWith(path.resolve(os.tmpdir())),
    USER_DATA,
  );

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(mockMuseHtml());
  });
  const musePort = await listen(server);
  const targetUrl = `http://127.0.0.1:${musePort}/cloud`;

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
  const list = () => app.main.evaluate('window.campusDesktop.listPrompts()');
  const dismissed = () => app.main.evaluate('window.campusDesktop.listDismissedPrompts()');
  const refresh = () => app.main.evaluate('window.campusDesktop.refreshPrompts()');
  const allPrompts = async () => (await list()).flatMap((item) => item.prompts || []);
  const findPrompt = async (title) => (await allPrompts()).find((prompt) => prompt.title === title);
  try {
    app = await launchElectron({ userData: USER_DATA, targetUrl });
    const accounts = await openAccountsWindow(app);
    clients.push(accounts);
    const opened = await accounts.evaluate(`window.campusAccounts.open(${JSON.stringify(ID_A)})`);
    requireCheck('synthetic account opens in an isolated cloud window', Boolean(opened?.ok), JSON.stringify(opened));
    const targetA = await waitCloudTarget(app);
    requireCheck('cloud window uses the local mock Muse page', Boolean(targetA), targetA?.url || 'missing');
    const pageA = await connectPage(targetA);
    clients.push(pageA);
    await pageA.waitFor('Boolean(window.__mock)', 10000);

    const findPromptById = async (id) => (await allPrompts()).find((prompt) => prompt.id === id);
    const waitPromptByTitle = async (title, excludeId = null) => waitUntil(async () => {
      const match = (await allPrompts()).find((prompt) => prompt.title === title && prompt.id !== excludeId);
      return match || null;
    }, 10000, 150);
    requireCheck(
      'no guessed native cancel bridge or IPC is exposed',
      await pageA.evaluate("typeof window.__museCampusPromptBridge.cancel === 'undefined'")
        && await app.main.evaluate("typeof window.campusDesktop.cancelNativePrompt === 'undefined'"),
    );

    // 1) Click -> delayed terminal evidence -> retire once; duplicates never execute; no local cover-up.
    const title1 = '合成选择：延迟确认';
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(title1)} })`);
    const p1 = await waitUntil(() => findPrompt(title1), 10000, 150);
    requireCheck('pending choice reaches the desktop list', Boolean(p1), JSON.stringify(p1));
    const choose1 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p1.id)}, optionIndex: 0 })`);
    requireCheck('bridge click returns attempted/unconfirmed, not success', choose1?.ok === true && choose1?.pendingConfirmation === true, JSON.stringify(choose1));
    requireCheck('page received exactly one click', await pageA.evaluate('window.__mock.counts.A === 1 && window.__mock.counts.B === 0'));
    const duplicate1 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p1.id)}, optionIndex: 1 })`);
    requireCheck('immediate duplicate is rejected without a second click', duplicate1?.alreadyClicked === true && await pageA.evaluate('window.__mock.counts.A === 1 && window.__mock.counts.B === 0'), JSON.stringify(duplicate1));
    const hideDuring1 = await app.main.evaluate(`window.campusDesktop.dismissPromptLocal({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p1.id)} })`);
    requireCheck('clicked-unconfirmed item cannot be hidden locally', hideDuring1?.cannotWithdraw === true && await pageA.evaluate('window.__mock.counts.A === 1 && window.__mock.counts.B === 0'), JSON.stringify(hideDuring1));
    const refreshed1 = await refresh();
    const pending1 = refreshed1.list.flatMap((item) => item.prompts).find((prompt) => prompt.id === p1.id);
    requireCheck('still-pending page remains locked after refresh', pending1?.actionState === 'clicked' && pending1?.confirmationState === 'awaiting', JSON.stringify(pending1));
    await pageA.evaluate("window.__mock.markSubmitted('A')");
    const cleared1 = await waitUntil(async () => !(await findPromptById(p1.id)), 10000, 150);
    requireCheck('independent terminal marker plus all options inoperable retires the card', Boolean(cleared1));
    const duplicateAfter1 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p1.id)}, optionIndex: 0 })`);
    requireCheck('confirmed item cannot execute again', duplicateAfter1?.ok === false && await pageA.evaluate('window.__mock.counts.A === 1 && window.__mock.counts.B === 0'), JSON.stringify(duplicateAfter1));

    // 2) aria-pressed=true while another option is still operable / waiting for submit stays pending.
    const title2 = '合成选择：预选仍待提交';
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(title2)} })`);
    const p2 = await waitUntil(() => findPrompt(title2), 10000, 150);
    await pageA.evaluate("window.__mock.markPressedPending('A')");
    const pressedList2 = (await refresh()).list.flatMap((item) => item.prompts);
    const pressed2 = pressedList2.find((prompt) => prompt.id === p2.id);
    requireCheck('aria-pressed alone with another active option remains pending, not confirmed', Boolean(pressed2) && pressed2.actionState === undefined, JSON.stringify(pressed2));
    const choose2 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p2.id)}, optionIndex: 1 })`);
    requireCheck('a preselected-but-unsubmitted card still accepts an explicit choice attempt', choose2?.ok === true && await pageA.evaluate('window.__mock.counts.B === 1'), JSON.stringify(choose2));
    const still2 = (await refresh()).list.flatMap((item) => item.prompts).find((prompt) => prompt.id === p2.id);
    requireCheck('preselection is not accepted as completion', still2?.actionState === 'clicked' && still2?.confirmationState === 'awaiting', JSON.stringify(still2));
    await pageA.evaluate("window.__mock.markSubmitted('B')");
    const cleared2 = await waitUntil(async () => !(await findPromptById(p2.id)), 10000, 150);
    requireCheck('explicit submission clears the attempted card', Boolean(cleared2));

    // 3) Never confirms: absence and reload never turn the attempt into success; a new page card is a new lifecycle item.
    const title3 = '合成选择：一直未确认';
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(title3)} })`);
    const p3 = await waitUntil(() => findPrompt(title3), 10000, 150);
    const choose3 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p3.id)}, optionIndex: 1 })`);
    requireCheck('never-confirming choice click is only attempted', choose3?.ok === true && choose3?.pendingConfirmation === true, JSON.stringify(choose3));
    await pageA.evaluate('window.__mock.clearStage()');
    const unconfirmed3 = await waitUntil(async () => {
      const prompt = await findPromptById(p3.id);
      return prompt?.confirmationState === 'unconfirmed' ? prompt : null;
    }, 10000, 150);
    requireCheck('page removal without terminal evidence stays unconfirmed', unconfirmed3?.actionState === 'clicked', JSON.stringify(unconfirmed3));
    const countsBeforeDup3Now = JSON.parse(await pageA.evaluate('JSON.stringify(window.__mock.counts)'));
    const dup3 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p3.id)}, optionIndex: 0 })`);
    requireCheck('unconfirmed old attempt cannot be retried', dup3?.alreadyClicked === true && JSON.stringify(countsBeforeDup3Now) === await pageA.evaluate('JSON.stringify(window.__mock.counts)'), JSON.stringify({ dup3, countsBeforeDup3Now }));

    requireCheck('first reload enters a new document before evaluating the mock', Boolean(await reloadMockPage(pageA)));
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(title3)} })`);
    const p3new = await waitPromptByTitle(title3, p3.id);
    const oldAfterReload = await findPromptById(p3.id);
    requireCheck(
      'reload never auto-confirms the old attempt and creates a distinct new DOM card',
      oldAfterReload?.actionState === 'clicked' && oldAfterReload?.confirmationState === 'unconfirmed' && p3new?.id !== p3.id && p3new?.actionState === undefined,
      JSON.stringify({ oldAfterReload, p3new }),
    );
    const countsBeforeDup3 = await pageA.evaluate('JSON.stringify(window.__mock.counts)');
    const dupOld3 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p3.id)}, optionIndex: 0 })`);
    requireCheck('old page attempt still rejects duplicate without clicking the new page', dupOld3?.alreadyClicked === true && countsBeforeDup3 === await pageA.evaluate('JSON.stringify(window.__mock.counts)'), JSON.stringify(dupOld3));
    const chooseNew3 = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(p3new.id)}, optionIndex: 0 })`);
    requireCheck('new DOM card can be attempted separately', chooseNew3?.ok === true && await pageA.evaluate('window.__mock.counts.A === 1'), JSON.stringify(chooseNew3));
    await pageA.evaluate("window.__mock.markSubmitted('A')");
    const clearedNew3 = await waitUntil(async () => !(await findPromptById(p3new.id)), 10000, 150);
    requireCheck('only the new card is cleared by its own evidence; old attempt remains explicitly unconfirmed', Boolean(clearedNew3) && (await findPromptById(p3.id))?.confirmationState === 'unconfirmed');

    // 4) Partially disabled options keep indices and cannot be claimed or shifted.
    const titlePartial = '合成选择：部分选项禁用';
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(titlePartial)} })`);
    const ppart = await waitUntil(() => findPrompt(titlePartial), 10000, 150);
    await pageA.evaluate("(() => { const b = document.querySelector('button[data-choice=A]'); b.disabled = true; b.setAttribute('aria-disabled', 'true'); return true; })()");
    const partial = (await refresh()).list.flatMap((item) => item.prompts).find((prompt) => prompt.id === ppart.id);
    requireCheck('partial disabled option keeps its label/index and marks only itself unavailable', partial?.options?.[0]?.label === '方案甲' && partial?.options?.[0]?.available === false && partial?.options?.[1]?.label === '方案乙' && partial?.options?.[1]?.available === true, JSON.stringify(partial));
    const countsBeforePartial = JSON.parse(await pageA.evaluate('JSON.stringify(window.__mock.counts)'));
    const deniedPartial = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(ppart.id)}, optionIndex: 0 })`);
    requireCheck('unavailable first option is rejected without clicking', deniedPartial?.ok === false && deniedPartial?.unavailableOption === true && JSON.parse(await pageA.evaluate('JSON.stringify(window.__mock.counts)')).A === countsBeforePartial.A, JSON.stringify(deniedPartial));
    const allowedPartial = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(ppart.id)}, optionIndex: 1 })`);
    requireCheck('second option still maps to index 1 and clicks only B', allowedPartial?.ok === true && await pageA.evaluate('window.__mock.counts.B === 1'), JSON.stringify(allowedPartial));
    await pageA.evaluate("window.__mock.markSubmitted('B')");
    requireCheck('partially disabled card clears only on complete submitted evidence', Boolean(await waitUntil(async () => !(await findPromptById(ppart.id)), 10000, 150)));

    // 5) Approval card has no observable success evidence and no local hide.
    const titleApproval = '合成授权：无成功证据';
    await pageA.evaluate(`window.__mock.renderApproval(${JSON.stringify(titleApproval)})`);
    const pa = await waitUntil(() => findPrompt(titleApproval), 10000, 150);
    requireCheck('approval card is listed as approval', pa?.type === 'approval', JSON.stringify(pa));
    const approvalDismiss = await app.main.evaluate(`window.campusDesktop.dismissPromptLocal({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(pa.id)} })`);
    requireCheck('approval card cannot be locally hidden', approvalDismiss?.ok === false && /授权/.test(approvalDismiss?.error || ''), JSON.stringify(approvalDismiss));
    const chooseApproval = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(pa.id)}, optionIndex: 0 })`);
    requireCheck('approval click is sent once and waits for evidence', chooseApproval?.ok === true && chooseApproval?.pendingConfirmation === true && await pageA.evaluate('window.__mock.counts.allow === 1'), JSON.stringify(chooseApproval));
    await pageA.evaluate('window.__mock.clearStage()');
    const approvalAfter = await waitUntil(async () => {
      const prompt = await findPromptById(pa.id);
      return prompt?.confirmationState === 'unconfirmed' ? prompt : null;
    }, 10000, 150);
    requireCheck('approval disappearance is honestly unconfirmed without observable success evidence', approvalAfter?.type === 'approval' && approvalAfter?.actionState === 'clicked', JSON.stringify(approvalAfter));
    const approvalDup = await app.main.evaluate(`window.campusDesktop.choosePrompt({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(pa.id)}, optionIndex: 0 })`);
    requireCheck('approval unconfirmed attempt cannot retry', approvalDup?.alreadyClicked === true && await pageA.evaluate('window.__mock.counts.allow === 1'), JSON.stringify(approvalDup));

    // 6) Local hide is page/card-lifecycle scoped: same card refresh hidden; new DOM card with identical text/shared ids visible; reload conservatively reappears.
    const titleHide = '合成选择：本地收起同内容新卡';
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(titleHide)} })`);
    const ph = await waitUntil(() => findPrompt(titleHide), 10000, 150);
    const hide = await app.main.evaluate(`window.campusDesktop.dismissPromptLocal({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(ph.id)} })`);
    requireCheck('local hide succeeds only for choice and does not touch page', hide?.ok === true && hide?.localOnly === true && await pageA.evaluate('window.__mock.counts.A === 1 && window.__mock.counts.B === 1'), JSON.stringify(hide));
    requireCheck('hidden card leaves active list but remains restorable', !(await findPromptById(ph.id)) && (await dismissed()).some((item) => item.prompts?.some((prompt) => prompt.id === ph.id)));
    const sameScan = await refresh();
    requireCheck('same-card rescan/refresh keeps the card hidden (no pop-back)', !sameScan.list.some((item) => item.prompts?.some((prompt) => prompt.id === ph.id)));
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(titleHide)} })`);
    const phNew = await waitPromptByTitle(titleHide, ph.id);
    requireCheck('same text/options on a new DOM card in shared container id stays visible with a distinct prompt id', Boolean(phNew) && phNew.id !== ph.id && phNew.actionState === undefined, JSON.stringify({ old: ph.id, new: phNew }));
    const restoreOld = await app.main.evaluate(`window.campusDesktop.restorePromptLocal({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(ph.id)} })`);
    const afterRestore = await refresh();
    requireCheck('restore clears the hidden record; old absent card does not replace the new visible card', restoreOld?.ok === true && !afterRestore.dismissed.some((item) => item.prompts?.some((prompt) => prompt.id === ph.id)) && afterRestore.list.some((item) => item.prompts?.some((prompt) => prompt.id === phNew.id)), JSON.stringify(restoreOld));
    await app.main.evaluate(`window.campusDesktop.dismissPromptLocal({ accountId: ${JSON.stringify(ID_A)}, promptId: ${JSON.stringify(phNew.id)} })`);
    requireCheck('second reload enters a new document before evaluating the mock', Boolean(await reloadMockPage(pageA)));
    await pageA.evaluate(`window.__mock.renderChoice({ title: ${JSON.stringify(titleHide)} })`);
    const phReload = await waitPromptByTitle(titleHide, phNew.id);
    requireCheck('reload without verified persistent identity conservatively shows the card again and drops old local hide', Boolean(phReload) && phReload.id !== phNew.id && !(await dismissed()).some((item) => item.prompts?.some((prompt) => prompt.id === phNew.id)), JSON.stringify(phReload));
    console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
  } catch (error) {
    check('E2E finished without an unexpected exception', false, error?.message || String(error));
  } finally {
    for (const client of clients) { try { client.close(); } catch { /* ignore */ } }
    if (app) {
      if (failed && process.env.MUSE_PROMPTS_E2E_LOGS === '1') console.log(app.getLog().slice(-4000));
      await app.stop();
    }
    try { await new Promise((resolve) => server.close(resolve)); } catch { /* ignore */ }
  }
  if (failed) process.exitCode = 1;
}

await main();
