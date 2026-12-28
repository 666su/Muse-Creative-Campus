/**
 * Failure/success paths for the independent /office3d.html boot contract,
 * without a browser or WebGL.
 *
 * The real main.js is copied to a scratch directory, its vendored Three import
 * is rewritten to the local bundle, and a tiny DOM stub lets boot() run up to
 * the office lookup / identity application point. No credentials or network
 * are used; fetch is stubbed.
 *
 * Run directly:
 *   node campus/frontend/test/office-entry-boot.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const srcDir = path.join(projectRoot, 'campus/frontend/src');
const vendorFile = path.join(projectRoot, 'public/vendor/office-three.js');
const scratchRoot = path.join(projectRoot, '.tmp/office-entry-boot');
const scratchSrc = path.join(scratchRoot, 'src');

fs.rmSync(scratchRoot, { recursive: true, force: true });
fs.mkdirSync(scratchSrc, { recursive: true });
for (const name of fs.readdirSync(srcDir)) {
  if (!name.endsWith('.js')) continue;
  const relativeVendor = path.relative(scratchSrc, vendorFile).replaceAll('\\', '/');
  const vendorSpecifier = relativeVendor.startsWith('.') ? relativeVendor : `./${relativeVendor}`;
  const source = fs.readFileSync(path.join(srcDir, name), 'utf8')
    .replaceAll('/vendor/office-three.js', vendorSpecifier);
  fs.writeFileSync(path.join(scratchSrc, name), source);
}

test.after(() => {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
  try { fs.rmdirSync(path.dirname(scratchRoot)); } catch {}
});

function makeElement(id, initial = {}) {
  const listeners = new Map();
  const element = {
    id,
    hidden: Boolean(initial.hidden),
    disabled: Boolean(initial.disabled),
    textContent: initial.textContent ?? '',
    innerHTML: '',
    value: '',
    style: {},
    dataset: {},
    classList: {
      add() {}, remove() {}, toggle() {}, contains() { return false; },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {},
    getBoundingClientRect() { return { x: 0, y: 0, width: 100, height: 32, right: 100, bottom: 32, left: 0, top: 0 }; },
    click() {
      for (const fn of listeners.get('click') || []) fn({ target: element, preventDefault() {}, stopPropagation() {} });
    },
    _listeners: listeners,
    _fire(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
  };
  return element;
}

function installDom() {
  const ids = [
    'app', 'stage', 'brandStudio', 'roleText', 'dateText', 'clockText', 'weatherIcon', 'weatherText',
    'currentStateLabel', 'workTimer', 'mobileStateLabel', 'mobileWorkTimer', 'statePills',
    'studioSeg', 'weatherSeg', 'lightSeg', 'bubble', 'hoverTag', 'toast',
    'sheet', 'sheetScrim', 'sheetBody', 'sheetClose', 'loading', 'fallback', 'fallbackText',
    'resetViewBtn', 'panoramaBtn', 'infoCard', 'mobileMoreBtn',
    'chatEntryBtn', 'chatEntryLabel', 'chatEntryShortLabel',
    'officeDoorplate', 'doorplateName', 'doorplateMeta', 'doorplateKey',
    'officeFailure', 'officeFailureTitle', 'officeFailureText', 'officeFailureRetry',
    'officeReturnBtn', 'officeJobLink', 'officeFailureReturn',
  ];
  const elements = new Map();
  for (const id of ids) {
    const initial = {};
    if (id === 'officeDoorplate' || id === 'officeFailure' || id === 'fallback') initial.hidden = true;
    if (id === 'chatEntryBtn') initial.disabled = true;
    if (id === 'brandStudio') initial.textContent = '正在读取成员…';
    if (id === 'roleText') initial.textContent = '正在核对 officeKey';
    if (id === 'chatEntryLabel') initial.textContent = '与成员对话';
    elements.set(id, makeElement(id, initial));
  }
  const sheetBody = elements.get('sheetBody');
  let sheetBodyHtml = '';
  Object.defineProperty(sheetBody, 'innerHTML', {
    get() { return sheetBodyHtml; },
    set(value) {
      sheetBodyHtml = String(value);
      if (sheetBodyHtml.includes('id="chatContent"')) {
        elements.set('chatContent', makeElement('chatContent'));
        elements.set('chatBadge', makeElement('chatBadge'));
      }
    },
  });
  const loadingSub = makeElement('loading-sub', { textContent: '正在核对成员办公室…' });
  const docListeners = new Map();
  const documentElement = { dataset: { officeEntry: 'true' }, style: {} };
  const document = {
    readyState: 'complete',
    title: '成员办公室 | Muse Creative Campus',
    documentElement,
    body: makeElement('body'),
    getElementById(id) { return elements.get(id) || null; },
    querySelector(selector) {
      if (selector === '.loading-sub') return loadingSub;
      if (selector.startsWith('#')) return elements.get(selector.slice(1)) || null;
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) {
      return {
        tagName: String(tag || 'div').toUpperCase(),
        style: {},
        getContext() { return null; },
        appendChild() {},
        setAttribute() {},
        remove() {},
      };
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  const windowListeners = new Map();
  const window = {
    location: { href: 'http://127.0.0.1/office3d.html', reload() {} },
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {} }; },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  globalThis.document = document;
  globalThis.window = window;
  return { document, window, elements, loadingSub };
}

async function bootOffice({ key = null, search = null, fetchImpl, payload, desktop = null } = {}) {
  const dom = installDom();
  const calls = [];
  const query = search !== null ? search : (key === null ? '' : `?officeKey=${encodeURIComponent(key)}`);
  dom.window.location.href = `http://127.0.0.1/office3d.html${query}`;
  dom.window.location.reload = () => {};
  if (desktop) dom.window.campusDesktop = desktop;
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return fetchImpl ? fetchImpl(String(url), options) : {
      ok: false,
      status: 404,
      json: async () => ({ error: 'not_found' }),
    };
  };
  // main.js has no exports; importing with a cache-busting query executes boot().
  await import(`${pathToFileURL(path.join(scratchSrc, 'main.js')).href}?case=${Date.now()}-${Math.random()}`);
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (dom.window.__MUSE_OFFICE_FAILED__ || dom.window.__MUSE_FALLBACK__ || dom.document.documentElement.dataset.officeReady === 'ready') break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { ...dom, calls, payload };
}

test('invalid/missing officeKey fails closed without fetching or showing sample identity', async () => {
  for (const key of [null, 'muse_bad', 'muse_ABCDEF']) {
    const boot = await bootOffice({ key, fetchImpl: async () => { throw new Error('should not fetch'); } });
    assert.equal(boot.window.__MUSE_OFFICE_FAILED__, true);
    assert.equal(boot.window.__MUSE_READY__, undefined);
    assert.equal(boot.calls.length, 0, 'invalid target must not fetch any API');
    assert.equal(boot.elements.get('officeDoorplate').hidden, true);
    assert.equal(boot.elements.get('brandStudio').textContent, '正在读取成员…');
    assert.equal(boot.elements.get('chatEntryBtn').disabled, true);
    assert.ok(!boot.elements.get('brandStudio').textContent.includes('Muse 10'));
    assert.ok(!boot.elements.get('brandStudio').textContent.includes('Muse 13'));
    assert.equal(boot.elements.get('officeFailure').hidden, false);
    assert.match(boot.elements.get('officeFailureText').textContent, /officeKey/);
    assert.match(boot.elements.get('officeFailureText').textContent, /不会回落到 Muse 10\/13/);
    assert.equal(boot.document.documentElement.dataset.officeReady, 'error');
  }
});

test('valid officeKey with 404 or mismatched payload fails visibly and never falls back to sample', async () => {
  const key = `muse_${'a'.repeat(24)}`;
  const missing = await bootOffice({ key });
  assert.equal(missing.window.__MUSE_OFFICE_FAILED__, true);
  assert.equal(missing.calls.length, 1);
  assert.equal(missing.calls[0].url, `/api/campus/org/offices/${key}`);
  assert.ok(!missing.calls.some((call) => call.url.includes('/api/campus/overview')));
  assert.match(missing.elements.get('officeFailureText').textContent, /未找到办公室/);
  assert.match(missing.elements.get('officeFailureText').textContent, /不会回落到 Muse 10\/13/);
  assert.equal(missing.elements.get('officeDoorplate').hidden, true);
  assert.equal(missing.elements.get('brandStudio').textContent, '正在读取成员…');
  assert.equal(missing.elements.get('chatEntryBtn').disabled, true);

  const otherKey = `muse_${'b'.repeat(24)}`;
  const mismatch = await bootOffice({
    key,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        officeKey: otherKey,
        memberId: 'member-1',
        displayName: '错误成员',
        providerId: 'muse',
      }),
    }),
  });
  assert.equal(mismatch.window.__MUSE_OFFICE_FAILED__, true);
  assert.equal(mismatch.calls.length, 1);
  assert.match(mismatch.elements.get('officeFailureText').textContent, /标识与地址不一致/);
  assert.match(mismatch.elements.get('officeFailureText').textContent, /不会回落到 Muse 10\/13/);
  assert.ok(!mismatch.elements.get('brandStudio').textContent.includes('错误成员'));
  assert.equal(mismatch.elements.get('officeDoorplate').hidden, true);
});

test('valid single-member office payload sets doorplate, member title and chat target before WebGL', async () => {
  const key = `muse_${'c'.repeat(24)}`;
  const payload = {
    officeKey: key,
    memberId: 'member-test-1',
    displayName: '测试成员甲（合成）',
    providerId: 'muse',
    role: 'employee',
    enabled: true,
    status: 'offline',
    available: false,
    inTalentPool: false,
    departmentId: 'dept-1',
    departmentName: '测试部门',
    isCompanyManager: false,
    isDepartmentHead: false,
    managedDepartments: [],
    capabilities: {},
    accountLinked: true,
    affiliation: { type: 'brand', companyId: 'co-1', companyName: '测试品牌（合成）', departmentId: 'dept-1', departmentName: '测试部门' },
  };
  const boot = await bootOffice({
    key,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }),
  });
  assert.equal(boot.calls.length, 1);
  assert.equal(boot.calls[0].url, `/api/campus/org/offices/${key}`);
  assert.ok(!boot.calls.some((call) => call.url.includes('/api/campus/overview')));
  assert.equal(boot.window.__MUSE_OFFICE_FAILED__, undefined);
  assert.equal(boot.document.documentElement.dataset.officeReady, 'ready');
  assert.equal(boot.elements.get('brandStudio').textContent, '测试成员甲（合成）');
  assert.match(boot.elements.get('roleText').textContent, /成员/);
  assert.match(boot.elements.get('roleText').textContent, /测试品牌（合成）/);
  assert.equal(boot.elements.get('officeDoorplate').hidden, false);
  assert.equal(boot.elements.get('doorplateName').textContent, '测试成员甲（合成）');
  assert.match(boot.elements.get('doorplateMeta').textContent, /测试部门/);
  assert.equal(boot.elements.get('doorplateKey').textContent, key);
  assert.match(boot.document.title, /测试成员甲（合成）/);
  assert.match(boot.document.title, /专属办公室/);
  assert.match(boot.elements.get('chatEntryLabel').textContent, /与 测试成员甲（合成） 对话/);
  assert.equal(boot.elements.get('app').dataset.officeKey, key);
  assert.equal(boot.elements.get('app').dataset.mode, 'office');
  assert.equal(boot.elements.get('brandStudio').textContent.includes('Muse 10'), false);
  assert.equal(boot.elements.get('brandStudio').textContent.includes('Muse 13'), false);
  assert.equal(boot.elements.get('officeReturnBtn').href, `/campus-overview.html?zone=department%3Adept-1&member=${key}`);
  assert.equal(boot.elements.get('officeReturnBtn').dataset.returnSource, 'fallback');
  assert.equal(boot.elements.get('officeJobLink').href, `/campus-overview.html?zone=department%3Adept-1&member=${key}&panel=job`);
  assert.equal(boot.elements.get('officeFailureReturn').href, `/campus-overview.html?zone=department%3Adept-1&member=${key}`);

  // Opening the chat handoff from the member office stays on the member's
  // plain-browser path (clear feedback + member-panel links) and does not
  // fetch the sample studio roster or read account bindings.
  boot.elements.get('chatEntryBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 15));
  const chatHtml = boot.elements.get('chatContent').innerHTML;
  assert.match(chatHtml, /data-chat-mode="office"/);
  assert.match(chatHtml, /data-chat-studio="[^"]+"/);
  assert.match(chatHtml, /data-office-chat-unlinked="true"/);
  assert.ok(chatHtml.includes(key));
  assert.ok(chatHtml.includes('测试成员甲（合成）'));
  assert.ok(chatHtml.includes('不会回落到 Muse 10/13'));
  assert.ok(chatHtml.includes('已登记组织账号不等于桌面单聊已连接'));
  assert.ok(chatHtml.includes('普通浏览器'));
  assert.ok(chatHtml.includes('回到同一成员对话页签'));
  assert.ok(chatHtml.includes('去同一成员派活页签'));
  assert.ok(chatHtml.includes('data-office-panel-link="chat"'));
  assert.ok(chatHtml.includes('data-office-panel-link="job"'));
  assert.ok(chatHtml.includes('zone=department%3Adept-1&amp;member=' + key + '&amp;panel=chat') || chatHtml.includes('zone=department%3Adept-1&member=' + key + '&panel=chat'));
  assert.ok(!chatHtml.includes('data-office-cloud-chat'), 'plain browser cannot invoke desktop IPC directly');
  assert.ok(!chatHtml.includes('「消息」'), 'outdated desktop 消息 guidance must be removed');
  assert.ok(!chatHtml.includes('服务端标记已绑定'));
  assert.ok(!chatHtml.includes('Muse 10 的'));
  assert.equal(boot.elements.get('chatEntryBtn').disabled, false);
  assert.equal(boot.calls.length, 1, 'opening the member chat handoff must not fetch the sample overview');
  assert.ok(!boot.calls.some((call) => call.url.includes('/api/campus/overview')));
  assert.ok(!boot.calls.some((call) => call.url.includes('/account-binding')));
});

function makeOfficePayload(key, overrides = {}) {
  return {
    officeKey: key,
    memberId: overrides.memberId || `member-${key.slice(-6)}`,
    displayName: overrides.displayName || '测试成员（合成）',
    providerId: 'muse',
    role: 'employee',
    enabled: true,
    status: 'offline',
    available: false,
    inTalentPool: false,
    departmentId: 'dept-1',
    departmentName: '测试部门',
    effectiveDepartmentId: 'dept-1',
    companyId: 'co-1',
    companyName: '测试品牌（合成）',
    isCompanyManager: false,
    isDepartmentHead: false,
    managedDepartments: [],
    capabilities: {},
    accountLinked: true,
    affiliation: {
      type: 'brand',
      companyId: 'co-1',
      companyName: '测试品牌（合成）',
      departmentId: 'dept-1',
      departmentName: '测试部门',
    },
    ...overrides,
  };
}

test('two Muse offices open their own doorplate and return link without mixing', async () => {
  const keyA = `muse_${'1'.repeat(24)}`;
  const keyB = `muse_${'2'.repeat(24)}`;
  const payloadA = makeOfficePayload(keyA, {
    displayName: '成员甲（合成）',
    affiliation: { type: 'brand', companyId: 'co-1', departmentId: 'dept-a' },
    departmentId: 'dept-a',
    effectiveDepartmentId: 'dept-a',
  });
  const payloadB = makeOfficePayload(keyB, {
    displayName: '成员乙（合成）',
    affiliation: { type: 'direct', departmentId: 'dept-b' },
    departmentId: 'dept-b',
    effectiveDepartmentId: 'dept-b',
    companyId: null,
    companyName: null,
  });
  const bootA = await bootOffice({
    key: keyA,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => payloadA }),
  });
  const bootB = await bootOffice({
    key: keyB,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => payloadB }),
  });
  assert.equal(bootA.elements.get('doorplateName').textContent, '成员甲（合成）');
  assert.equal(bootB.elements.get('doorplateName').textContent, '成员乙（合成）');
  assert.equal(bootA.elements.get('doorplateKey').textContent, keyA);
  assert.equal(bootB.elements.get('doorplateKey').textContent, keyB);
  assert.ok(!bootA.elements.get('doorplateName').textContent.includes('成员乙'));
  assert.ok(!bootB.elements.get('doorplateName').textContent.includes('成员甲'));
  assert.equal(bootA.elements.get('officeReturnBtn').href, `/campus-overview.html?zone=department%3Adept-a&member=${keyA}`);
  assert.equal(bootB.elements.get('officeReturnBtn').href, `/campus-overview.html?zone=department%3Adept-b&member=${keyB}`);
  assert.equal(bootA.elements.get('officeJobLink').href, `/campus-overview.html?zone=department%3Adept-a&member=${keyA}&panel=job`);
  assert.equal(bootB.elements.get('officeJobLink').href, `/campus-overview.html?zone=department%3Adept-b&member=${keyB}&panel=job`);
  assert.ok(!bootA.elements.get('officeReturnBtn').href.includes(keyB));
  assert.ok(!bootB.elements.get('officeReturnBtn').href.includes(keyA));
});

test('return parameter restores a valid source site and rejects arbitrary/invalid targets', async () => {
  const key = `muse_${'3'.repeat(24)}`;
  const payload = makeOfficePayload(key);
  const validReturn = `/campus-overview.html?zone=company%3Aco-1&member=${key}`;
  const bootValid = await bootOffice({
    search: `?officeKey=${key}&return=${encodeURIComponent(`/campus-overview.html?zone=company:co-1&member=${key}`)}`,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }),
  });
  assert.equal(bootValid.elements.get('officeReturnBtn').href, validReturn);
  assert.equal(bootValid.elements.get('officeReturnBtn').dataset.returnSource, 'return');
  assert.equal(bootValid.elements.get('officeJobLink').href, `/campus-overview.html?zone=department%3Adept-1&member=${key}&panel=job`);
  for (const evil of [
    'https://evil.example/campus-overview.html',
    '//evil.example/campus-overview.html',
    '/campus-overview.html?token=secret',
    `/campus-overview.html?zone=company:co-1&member=bad`,
    `/campus-overview.html?zone=company:co-1&member=${key}&panel=job`,
  ]) {
    const boot = await bootOffice({
      search: `?officeKey=${key}&return=${encodeURIComponent(evil)}`,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }),
    });
    assert.equal(boot.elements.get('officeReturnBtn').dataset.returnSource, 'fallback');
    assert.equal(boot.elements.get('officeReturnBtn').href, `/campus-overview.html?zone=department%3Adept-1&member=${key}`);
    assert.ok(!boot.elements.get('officeReturnBtn').href.includes('evil'));
    assert.ok(!boot.elements.get('officeReturnBtn').href.includes('token'));
  }
  const direct = await bootOffice({
    key,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }),
  });
  assert.equal(direct.elements.get('officeReturnBtn').dataset.returnSource, 'fallback');
  assert.equal(direct.elements.get('officeReturnBtn').href, `/campus-overview.html?zone=department%3Adept-1&member=${key}`);
  assert.equal(direct.elements.get('officeFailureReturn').href, `/campus-overview.html?zone=department%3Adept-1&member=${key}`);

  const bad = await bootOffice({
    search: `?officeKey=bad&return=${encodeURIComponent('https://evil.example/steal')}`,
  });
  assert.equal(bad.window.__MUSE_OFFICE_FAILED__, true);
  assert.equal(bad.elements.get('officeFailureReturn').href, '/campus-overview.html');
  assert.ok(!bad.elements.get('officeFailureReturn').href.includes('evil'));
  assert.match(bad.elements.get('officeFailureText').textContent, /officeKey/);
});

test('desktop cloud chat uses owner account-binding + IPC for the exact member and keeps identity boundaries', async () => {
  const key = `muse_${'4'.repeat(24)}`;
  const uuid = '123e4567-e89b-12d3-a456-426614174000';
  const token = 'a'.repeat(64);
  const payload = makeOfficePayload(key, { displayName: '桌面成员（合成）', accountLinked: true });
  const bindingCalls = [];
  const opened = [];
  const desktop = {
    isDesktop: true,
    operatorToken: async () => token,
    openCloudChat: async (arg) => {
      opened.push(arg);
      return { ok: true, alias: '成员账号' };
    },
  };
  const boot = await bootOffice({
    key,
    desktop,
    fetchImpl: async (url, options) => {
      if (url === `/api/campus/org/offices/${key}`) {
        return { ok: true, status: 200, json: async () => payload };
      }
      if (url === `/api/campus/org/offices/${key}/account-binding`) {
        bindingCalls.push({ auth: options?.headers?.Authorization });
        return { ok: true, status: 200, json: async () => ({ officeKey: key, providerId: 'muse', accountUuid: uuid }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
    },
  });
  boot.elements.get('chatEntryBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 15));
  let chatHtml = boot.elements.get('chatContent').innerHTML;
  assert.match(chatHtml, /data-office-chat-handoff="desktop"/);
  assert.match(chatHtml, /data-office-cloud-chat/);
  assert.ok(chatHtml.includes('打开云端 Muse 对话页'));
  assert.ok(!chatHtml.includes('「消息」'));
  const button = { dataset: { officeCloudChat: '' } };
  boot.elements.get('sheetBody')._fire('click', {
    target: { closest: (selector) => (selector === 'button' ? button : null) },
  });
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && opened.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(bindingCalls.length, 1);
  assert.equal(bindingCalls[0].auth, 'Bearer ' + token);
  assert.deepEqual(opened, [{ providerId: 'muse', accountUuid: uuid }]);
  chatHtml = boot.elements.get('chatContent').innerHTML;
  assert.ok(chatHtml.includes('已打开该成员的云端 Muse 对话页'));
  assert.ok(chatHtml.includes('成员账号'));
  assert.ok(!chatHtml.includes(uuid), 'account UUID must not be rendered in the page');
  assert.ok(!boot.calls.some((call) => call.url.includes('/api/campus/overview')));
  assert.ok(!boot.calls.some((call) => call.url.includes('/chat/requests')), 'cloud chat must not submit page text');

  // 403 keeps the identity boundary: no IPC call, explicit owner-only feedback.
  const opened403 = [];
  const boot403 = await bootOffice({
    key,
    desktop: { isDesktop: true, operatorToken: async () => token, openCloudChat: async (arg) => { opened403.push(arg); return { ok: true }; } },
    fetchImpl: async (url) => {
      if (url === `/api/campus/org/offices/${key}`) return { ok: true, status: 200, json: async () => payload };
      if (url === `/api/campus/org/offices/${key}/account-binding`) {
        return { ok: false, status: 403, json: async () => ({ error: 'forbidden', message: 'only the campus owner may read the account binding' }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
    },
  });
  boot403.elements.get('chatEntryBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 15));
  boot403.elements.get('sheetBody')._fire('click', { target: { closest: (selector) => (selector === 'button' ? button : null) } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(opened403.length, 0);
  assert.match(boot403.elements.get('chatContent').innerHTML, /owner|所有者/);
  assert.match(boot403.elements.get('chatContent').innerHTML, /403|无法打开云端 Muse 对话页/);

  // Unbound member: explicit feedback, no account-binding fetch, no IPC button.
  const unlinkedPayload = makeOfficePayload(key, { accountLinked: false });
  let unlinkedBindingFetches = 0;
  const bootUnlinked = await bootOffice({
    key,
    desktop,
    fetchImpl: async (url) => {
      if (url === `/api/campus/org/offices/${key}`) return { ok: true, status: 200, json: async () => unlinkedPayload };
      if (url === `/api/campus/org/offices/${key}/account-binding`) {
        unlinkedBindingFetches += 1;
        return { ok: true, status: 200, json: async () => ({ officeKey: key, providerId: 'muse', accountUuid: uuid }) };
      }
      return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
    },
  });
  bootUnlinked.elements.get('chatEntryBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 15));
  const unlinkedHtml = bootUnlinked.elements.get('chatContent').innerHTML;
  assert.ok(unlinkedHtml.includes('尚未登记组织账号'));
  assert.ok(!unlinkedHtml.includes('data-office-cloud-chat'));
  assert.equal(unlinkedBindingFetches, 0);
});
