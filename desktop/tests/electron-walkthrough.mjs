/**
 * Electron desktop walkthrough (Chromium kernel verification).
 *
 *   ELECTRON_CDP_PORT=9336 node desktop/tests/electron-walkthrough.mjs
 *
 * Requires the Electron app running with `--remote-debugging-port=9336`
 * (e.g. `electron . --remote-debugging-port=9336`). It drives the real main
 * window (3D 园区), opens the account manager, adds two Muse accounts, checks
 * the two account cloud windows use isolated Chromium sessions, binds a demo
 * member to account 1 and verifies clicking "打开云端 Muse 对话页" opens that
 * account window. Only synthetic accounts are created; no Muse login is done.
 */
import { connect } from '../../campus/frontend/test/cdp-client.mjs';

const CDP = `http://127.0.0.1:${Number(process.env.ELECTRON_CDP_PORT || 9336)}`;
const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function listPages() {
  const raw = await (await fetch(`${CDP}/json/list`)).json();
  return raw.filter((t) => t.type === 'page');
}
async function waitForTarget(predicate, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const pages = await listPages();
    const hit = pages.find(predicate);
    if (hit) return hit;
    await sleep(300);
  }
  return null;
}
async function connectPage(target) {
  const cdp = await connect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  };
  const waitFor = async (expression, timeout = 20000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try { if (await evaluate(`Boolean(${expression})`)) return true; } catch { /* retry */ }
      await sleep(200);
    }
    return false;
  };
  return { cdp, evaluate, waitFor, close: () => cdp.close() };
}

const pages = await listPages();
const mainTarget = pages.find((t) => t.url.includes('campus-overview.html'));
check('electron: main window loads the 3D campus overview', Boolean(mainTarget), mainTarget?.url || 'not found');
if (!mainTarget) process.exit(1);
const main = await connectPage(mainTarget);
const cryptoAudio = await main.evaluate(`navigator.userAgent`);
check('electron: Chromium kernel (Chrome UA, not WebView2/Edge GUI)', /Chrome\/\d+/.test(cryptoAudio) && /Electron\//.test(cryptoAudio), cryptoAudio.slice(0, 120));
const ready = await main.waitFor(`window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot().state === 'ready' && window.__CAMPUS_OVERVIEW__.snapshot().counts.rendered > 0`, 40000);
check('electron: campus ready with 100 synthetic members', ready && (await main.evaluate(`window.__CAMPUS_OVERVIEW__.snapshot().counts.total === 100`)), '');
const desktop = await main.evaluate(`JSON.stringify({ isDesktop: window.campusDesktop?.isDesktop === true, operatorKind: window.__CAMPUS_OVERVIEW__.snapshot().operatorKind, accountsBtn: !document.getElementById('ov-accounts-btn')?.hidden, legacyUi: /通讯录|代理池|笔记本|特别感谢|更新/.test(document.body.innerText) })`);
const desktopState = JSON.parse(desktop);
check('electron: preload exposes desktop API and auto-verifies local owner', desktopState.isDesktop && desktopState.operatorKind === 'owner' && desktopState.accountsBtn, desktop);
check('electron: main window has no legacy 叠号 UI (通讯录/代理池/笔记本/特别感谢/更新)', desktopState.legacyUi === false, '');
const campusOrigin = new URL(mainTarget.url).origin;
const adminToken = await main.evaluate(`window.campusDesktop.operatorToken()`);

// Open the account manager window.
await main.evaluate(`window.campusDesktop.openAccountManager()`);
const accountsTarget = await waitForTarget((t) => t.url.includes('accounts.html'));
check('electron: account manager window opens', Boolean(accountsTarget), accountsTarget?.url || 'missing');
const accounts = await connectPage(accountsTarget);
await accounts.waitFor(`Boolean(window.campusAccounts)`, 10000);
const before = await accounts.evaluate(`window.campusAccounts.list()`);
check('electron: account store starts clean (no legacy accounts)', Array.isArray(before.accounts) && before.accounts.length === 0, `accounts=${before.accounts?.length}`);
const acc1 = await accounts.evaluate(`window.campusAccounts.add('E2E 测试 Muse 1')`);
const acc2 = await accounts.evaluate(`window.campusAccounts.add('E2E 测试 Muse 2')`);
check('electron: two Muse accounts created with stable UUIDs', /^[0-9a-f-]{36}$/.test(acc1.id) && /^[0-9a-f-]{36}$/.test(acc2.id) && acc1.id !== acc2.id, `${acc1.alias}=${acc1.id.slice(0, 8)} ${acc2.alias}=${acc2.id.slice(0, 8)}`);

// Both accounts open their own cloud window on muse.ai.
const cloudTargets = [];
for (const account of [acc1, acc2]) {
  const target = await waitForTarget((t) => t.url.startsWith('https://muse.ai') && t.title !== mainTarget.title, 25000);
  // Find by window title containing the alias (best effort) or by count.
  cloudTargets.push(target);
}
const allMuse = (await listPages()).filter((t) => t.url.startsWith('https://muse.ai'));
check('electron: each account opens its own muse.ai cloud window', allMuse.length >= 2, `muse targets=${allMuse.length}`);
const listed = await accounts.evaluate(`window.campusAccounts.list()`);
check('electron: account manager lists both accounts with UUIDs', listed.accounts.length === 2 && listed.accounts.every((a) => a.id === acc1.id || a.id === acc2.id), JSON.stringify(listed.accounts.map((a) => ({ alias: a.alias, id: a.id.slice(0, 8) }))));

// The cloud windows present a plain Chrome UA (no Electron token) and isolated sessions.
const musePageA = await connectPage(allMuse[0]);
const musePageB = await connectPage(allMuse[1]);
await musePageA.waitFor(`location.href.startsWith('https://muse.ai') && document.readyState !== 'loading'`, 25000);
await musePageB.waitFor(`location.href.startsWith('https://muse.ai') && document.readyState !== 'loading'`, 25000);
const uaA = await musePageA.evaluate(`navigator.userAgent`);
check('electron: cloud account window hides Electron token in UA', /Chrome\/\d+/.test(uaA) && !/Electron\//.test(uaA), uaA.slice(0, 110));
await musePageA.cdp.send('Network.enable');
await musePageA.cdp.send('Network.setCookie', { name: 'e2e_partition_probe', value: 'account-one', url: 'https://muse.ai/', path: '/' });
await musePageB.cdp.send('Network.enable');
const cookiesA = (await musePageA.cdp.send('Network.getCookies', { urls: ['https://muse.ai/'] })).cookies || [];
const cookiesB = (await musePageB.cdp.send('Network.getCookies', { urls: ['https://muse.ai/'] })).cookies || [];
check('electron: account sessions are isolated (cookie in account 1 absent in account 2)', cookiesA.some((c) => c.name === 'e2e_partition_probe') && !cookiesB.some((c) => c.name === 'e2e_partition_probe'), '');
musePageA.close();
musePageB.close();

// Bind a fresh campus member to account 1 and open its cloud chat from the campus page.
const overview = await (await fetch(`${campusOrigin}/api/campus/org/overview`)).json();
const dept = overview.companies[0].departments[0];
const memberRes = await fetch(`${campusOrigin}/api/campus/org/members`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ providerId: 'muse', accountUuid: acc1.id, name: 'E2E 云端对话成员（合成）', role: 'employee', departmentId: dept.id }),
});
const member = await memberRes.json();
check('electron: campus member bound to account UUID 1 created', memberRes.status === 201 && member.officeKey && member.memberId, JSON.stringify({ officeKey: member.officeKey }));
await main.cdp.send('Page.enable');
await main.cdp.send('Page.navigate', { url: `${campusOrigin}/campus-overview.html?zone=department:${dept.id}&member=${member.officeKey}` });
const deepReady = await main.waitFor(`window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot().state === 'ready' && window.__CAMPUS_OVERVIEW__.snapshot().counts.rendered > 0 && window.__CAMPUS_OVERVIEW__.snapshot().selectedOfficeKey === ${JSON.stringify(member.officeKey)}`, 40000);
check('electron: deep link opens bound member panel (owner auto-verified)', deepReady && (await main.evaluate(`window.__CAMPUS_OVERVIEW__.snapshot().operatorKind === 'owner'`)), '');
await main.evaluate(`document.querySelector('[data-panel-view="chat"]').click()`);
await main.waitFor(`Boolean(document.querySelector('[data-open-cloud-chat]'))`, 10000);
const cloudBefore = (await listPages()).filter((t) => t.url.startsWith('https://muse.ai')).length;
await main.evaluate(`document.querySelector('[data-open-cloud-chat]').click()`);
await main.waitFor(`/已在桌面端打开该成员的云端 Muse 对话页/.test(document.getElementById('ov-selected').textContent)`, 15000);
const cloudText = await main.evaluate(`document.getElementById('ov-selected').textContent`);
check('electron: clicking 打开云端 Muse 对话页 opens the bound account cloud window', /已在桌面端打开该成员的云端 Muse 对话页（E2E 测试 Muse 1）/.test(cloudText), cloudText.match(/已在桌面端打开[^。]*/)?.[0] || 'no message');
const cloudAfter = (await listPages()).filter((t) => t.url.startsWith('https://muse.ai')).length;
check('electron: existing account window is focused/opened without creating extra windows', cloudAfter === cloudBefore, `before=${cloudBefore} after=${cloudAfter}`);

// Unknown account (demo member with a synthetic UUID) gives explicit guidance.
await main.cdp.send('Page.navigate', { url: `${campusOrigin}/campus-overview.html` });
await main.waitFor(`window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot().state === 'ready' && window.__CAMPUS_OVERVIEW__.snapshot().counts.rendered > 0`, 40000);
await main.evaluate(`document.querySelector('#ov-roster [data-member-id]').click()`);
await main.waitFor(`Boolean(document.querySelector('[data-panel-view="chat"]'))`, 10000);
await main.evaluate(`document.querySelector('[data-panel-view="chat"]').click()`);
await main.waitFor(`Boolean(document.querySelector('[data-open-cloud-chat]'))`, 10000);
await main.evaluate(`document.querySelector('[data-open-cloud-chat]').click()`);
await main.waitFor(`/本机桌面端还没有这个 Muse 账号/.test(document.getElementById('ov-selected').textContent)`, 15000);
check('electron: demo member without a local account gets explicit guidance (no fake open)', await main.evaluate(`/本机桌面端还没有这个 Muse 账号/.test(document.getElementById('ov-selected').textContent)`), '');

// Basic settings window.
check('electron: settings button visible in main window', await main.evaluate(`!document.getElementById('ov-settings-btn')?.hidden`), '');
await main.evaluate(`window.campusDesktop.openSettings()`);
const settingsTarget = await waitForTarget((t) => t.url.includes('settings.html'));
check('electron: settings window opens from the campus page', Boolean(settingsTarget), settingsTarget?.url || 'missing');
const settings = await connectPage(settingsTarget);
await settings.waitFor(`Boolean(window.campusSettings)`, 10000);
const settingsInfo = await settings.evaluate(`window.campusSettings.info()`);
check('electron: settings reports Chromium kernel, data dir and campus url', /^\d+\.\d+/.test(String(settingsInfo.chrome)) && Boolean(settingsInfo.electron) && Boolean(settingsInfo.dataDir) && String(settingsInfo.campusUrl).includes('campus-overview.html'), JSON.stringify({ electron: settingsInfo.electron, chrome: settingsInfo.chrome, accounts: settingsInfo.accounts }));
await settings.waitFor(`document.getElementById('kernel')?.textContent.includes('Chromium')`, 8000);
const settingsText = await settings.evaluate(`document.body.innerText`);
check('electron: settings window shows kernel, data dir and campus address', /Chromium/.test(settingsText) && settingsText.includes(settingsInfo.dataDir) && settingsText.includes(settingsInfo.campusUrl), '');
settings.close();

main.close();
accounts.close();
console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${results.filter((r) => r.ok).length}/${results.length}`);
process.exit(failed === 0 ? 0 : 1);
