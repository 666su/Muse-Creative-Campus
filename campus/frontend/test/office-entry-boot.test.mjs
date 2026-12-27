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

async function bootOffice({ key = null, fetchImpl, payload } = {}) {
  const dom = installDom();
  const calls = [];
  const search = key === null ? '' : `?officeKey=${encodeURIComponent(key)}`;
  dom.window.location.href = `http://127.0.0.1/office3d.html${search}`;
  dom.window.location.reload = () => {};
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

  // Opening the chat handoff from the member office stays on the member's
  // unlinked desktop path and does not fetch the sample studio roster.
  boot.elements.get('chatEntryBtn').click();
  await new Promise((resolve) => setTimeout(resolve, 15));
  const chatHtml = boot.elements.get('chatContent').innerHTML;
  assert.match(chatHtml, /data-chat-mode="office"/);
  assert.match(chatHtml, /data-chat-studio="[^"]+"/);
  assert.match(chatHtml, /data-office-chat-unlinked="true"/);
  assert.ok(chatHtml.includes(key));
  assert.ok(chatHtml.includes('测试成员甲（合成）'));
  assert.ok(chatHtml.includes('不会回落到 Muse 10/13'));
  assert.ok(chatHtml.includes('已登记组织账号，桌面单聊尚未验证/连接'));
  assert.ok(chatHtml.includes('已登记组织账号不等于桌面单聊已连接'));
  assert.ok(!chatHtml.includes('服务端标记已绑定'));
  assert.ok(!chatHtml.includes('Muse 10 的'));
  assert.equal(boot.elements.get('chatEntryBtn').disabled, false);
  assert.equal(boot.calls.length, 1, 'opening the member chat handoff must not fetch the sample overview');
  assert.ok(!boot.calls.some((call) => call.url.includes('/api/campus/overview')));
});
