/**
 * Headless boot contract for the workstation cloud bubble with 100 synthetic
 * members. Uses the real campus-overview.js controller, a geometry-only scene
 * stub, synthetic HTTP directory data and a mock Electron preload bridge.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');
const scratchRoot = path.join(projectRoot, '.tmp/cloud-assistant-boot');
const scratchDir = path.join(scratchRoot, 'controller');

function officeKey(index) {
  return `muse_${String(index).padStart(24, '0')}`;
}
function accountUuid(index) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function makeElement(id, initial = {}) {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  const el = {
    id,
    hidden: Boolean(initial.hidden),
    textContent: initial.textContent ?? '',
    innerHTML: '',
    value: '',
    title: '',
    tabIndex: 0,
    dataset: {},
    style: { setProperty(name, value) { this[name] = value; } },
    classList: {
      add(...names) { names.forEach(name => classes.add(name)); },
      remove(...names) { names.forEach(name => classes.delete(name)); },
      toggle(name, force) {
        const next = force === undefined ? !classes.has(name) : Boolean(force);
        if (next) classes.add(name); else classes.delete(name);
        return next;
      },
      contains(name) { return classes.has(name); },
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    setAttribute(name, value) { attrs.set(name, String(value)); },
    removeAttribute(name) { attrs.delete(name); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    append(...children) { this.children = [...(this.children || []), ...children]; },
    replaceChildren(...children) { this.children = [...children]; },
    contains() { return false; },
    focus() {},
    getBoundingClientRect() { return { x: 0, y: 0, width: 1200, height: 800, left: 0, top: 0, right: 1200, bottom: 800 }; },
    _listeners: listeners,
    _fire(type, event) {
      for (const fn of listeners.get(type) || []) fn(event);
    },
  };
  return el;
}

function installDom() {
  const ids = [
    'world', 'scene', 'labels', 'cloud-layer', 'cloud-detail', 'ov-banner', 'ov-source-badge', 'ov-subtitle',
    'ov-connection', 'ov-updated', 'ov-refresh', 'ov-auto-toggle', 'rotate-left', 'rotate-right', 'zoom-in',
    'zoom-out', 'reset-camera', 'loading', 'loading-text', 'loading-bar', 'loading-detail', 'error', 'error-text',
    'empty', 'empty-text', 'fallback', 'ov-nav-home', 'ov-nav-summary', 'ov-nav', 'ov-roster-title',
    'ov-roster-count', 'ov-roster-note', 'ov-roster', 'ov-selected', 'ov-scope-title', 'ov-scope-note',
    'retry-load', 'ov-layout', 'ov-nav-pane', 'ov-detail-pane', 'ov-toggle-nav', 'ov-toggle-detail',
    'ov-floor-nav', 'ov-quick-roster', 'ov-finder', 'ov-finder-toggle', 'ov-finder-panel', 'ov-finder-input',
    'ov-finder-results', 'ov-finder-note', 'ov-account-station-link', 'ov-accounts-btn', 'ov-settings-btn',
    'cloud-detail-body', 'cloud-detail-source', 'cloud-detail-synced', 'cloud-detail-synced-row',
    'cloud-detail-message-time-row', 'cloud-detail-message-at', 'cloud-detail-detail',
  ];
  const elements = new Map(ids.map(id => [id, makeElement(id)]));
  elements.get('ov-finder-panel').hidden = true;
  elements.get('cloud-detail').hidden = true;
  elements.get('scene').clientWidth = 1000;
  elements.get('scene').clientHeight = 640;
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(String(key)) ? storage.get(String(key)) : null; },
    setItem(key, value) { storage.set(String(key), String(value)); },
    removeItem(key) { storage.delete(String(key)); },
  };
  const docListeners = new Map();
  const winListeners = new Map();
  const location = { pathname: '/campus-overview.html', search: '', href: 'http://127.0.0.1:49623/campus-overview.html' };
  const history = {
    pushState(_state, _title, url) {
      const parsed = new URL(url, 'http://127.0.0.1:49623');
      location.pathname = parsed.pathname;
      location.search = parsed.search;
      location.href = parsed.href;
    },
    replaceState(_state, _title, url) { this.pushState(null, '', url); },
  };
  const document = {
    hidden: false,
    activeElement: null,
    body: makeElement('body'),
    getElementById(id) { return elements.get(id) || null; },
    createElement(tag) { return makeElement(String(tag || 'div')); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
    _fire(type, event) { for (const fn of docListeners.get(type) || []) fn(event); },
  };
  const window = {
    location,
    history,
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    matchMedia(query) {
      return { matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    _fire(type, event) { for (const fn of winListeners.get(type) || []) fn(event); },
  };
  class ResizeObserverStub {
    constructor(callback) { this.callback = callback; }
    observe() {}
    disconnect() {}
  }
  globalThis.document = document;
  globalThis.window = window;
  globalThis.location = location;
  globalThis.history = history;
  globalThis.matchMedia = window.matchMedia.bind(window);
  globalThis.ResizeObserver = ResizeObserverStub;
  globalThis.localStorage = localStorage;
  return { document, window, elements, localStorage };
}

function memberRecord(index, overrides = {}) {
  const key = officeKey(index);
  return {
    memberId: `member-${String(index).padStart(3, '0')}`,
    officeKey: key,
    officeRoute: `/office/${key}`,
    displayName: `合成 Muse ${String(index).padStart(3, '0')}`,
    providerId: 'muse',
    role: 'employee',
    enabled: true,
    status: 'offline',
    statusUpdatedAt: 1000,
    available: false,
    inTalentPool: false,
    departmentId: null,
    departmentName: null,
    effectiveDepartmentId: null,
    companyId: null,
    companyName: null,
    isCompanyManager: false,
    isDepartmentHead: false,
    managedDepartments: [],
    capabilities: { execute: true, claim: true, dispatch: true, meeting: true, chat: true },
    accountLinked: true,
    ...overrides,
  };
}

function makeFixture() {
  const companies = [];
  const departments = [];
  const byDept = new Map();
  const byCompany = new Map();
  const all = [];
  let index = 1;
  for (let ci = 0; ci < 3; ci += 1) {
    const company = { id: `c${ci + 1}`, name: `合成品牌 ${ci + 1}` };
    const depts = [];
    for (let di = 0; di < 2; di += 1) {
      const dept = {
        id: `d-c${ci + 1}-${di + 1}`,
        name: `合成部门 ${ci + 1}-${di + 1}`,
        companyId: company.id,
        companyName: company.name,
        kind: 'brand',
      };
      const items = [];
      for (let i = 0; i < 16; i += 1) {
        const item = memberRecord(index, {
          role: i === 0 ? 'manager' : 'employee',
          isDepartmentHead: i === 0,
          departmentId: dept.id,
          departmentName: dept.name,
          effectiveDepartmentId: dept.id,
          companyId: company.id,
          companyName: company.name,
          isCompanyManager: ci === 0 && di === 0 && i === 0,
          managedDepartments: i === 0 ? [{ id: dept.id, name: dept.name }] : [],
          accountLinked: index !== 5,
          status: i === 0 ? 'ready' : 'offline',
          available: i === 0,
          statusUpdatedAt: 1700000000000 + index,
        });
        items.push(item);
        all.push(item);
        index += 1;
      }
      byDept.set(dept.id, items);
      depts.push(dept);
      departments.push(dept);
    }
    const companyItems = depts.flatMap(dept => byDept.get(dept.id));
    byCompany.set(company.id, companyItems);
    companies.push({ ...company, departments: depts });
  }
  const directDepts = [];
  for (let di = 0; di < 2; di += 1) {
    const dept = { id: `d-direct-${di + 1}`, name: `直属部门 ${di + 1}`, companyId: null, companyName: null, kind: 'direct' };
    const items = [];
    for (let i = 0; i < 2; i += 1) {
      const item = memberRecord(index, {
        role: i === 0 ? 'manager' : 'employee',
        isDepartmentHead: i === 0,
        departmentId: dept.id,
        departmentName: dept.name,
        effectiveDepartmentId: dept.id,
        accountLinked: index !== 5,
        status: 'offline',
        statusUpdatedAt: 1700000000000 + index,
      });
      items.push(item);
      all.push(item);
      index += 1;
    }
    byDept.set(dept.id, items);
    directDepts.push(dept);
    departments.push(dept);
  }
  const personRef = item => ({ memberId: item.memberId, officeKey: item.officeKey, officeRoute: item.officeRoute, displayName: item.displayName, providerId: 'muse' });
  const statsFor = items => ({
    people: items.length, online: items.filter(item => item.status === 'ready').length, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0,
  });
  const overview = {
    generatedAt: 1700000000000,
    source: { kind: 'office-sqlite', dataKind: 'demo', demo: true, realMuseConnectors: 0 },
    totals: { companies: 3, departments: 8, members: 100, talentPool: 0, online: 3, openJobs: 0, activeMeetings: 0 },
    companies: companies.map((company) => {
      const companyItems = byCompany.get(company.id);
      return {
        ...company,
        manager: personRef(companyItems[0]),
        stats: statsFor(companyItems),
        departments: company.departments.map(dept => {
          const items = byDept.get(dept.id);
          return { ...dept, maxOpenTasks: 20, stats: statsFor(items), head: personRef(items[0]), heads: [personRef(items[0])] };
        }),
      };
    }),
    direct: {
      stats: statsFor(directDepts.flatMap(dept => byDept.get(dept.id))),
      departments: directDepts.map(dept => {
        const items = byDept.get(dept.id);
        return { ...dept, maxOpenTasks: 20, stats: statsFor(items), head: personRef(items[0]), heads: [personRef(items[0])] };
      }),
    },
    talentPool: { memberCount: 0 },
  };
  return { overview, byDept, byCompany, all, departments };
}

function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout = 2500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await sleep(5);
  }
  return false;
}

test('cloud bubbles: 100 members, zone/department/account switching, hover-only names, full-text modal and no cross-talk', async () => {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
  fs.mkdirSync(scratchDir, { recursive: true });
  const stub = path.join(scratchDir, 'scene-stub.mjs');
  fs.writeFileSync(stub, `
    export function createOfficeScene(canvas) {
      return {
        draw(layout, camera, width, height, ratio, now, reduced, presentation = {}) {
          const total = layout.people.length;
          const avatars = presentation.selected ? 1 : 0;
          canvas.dataset.markerCount = String(total - avatars);
          canvas.dataset.poolMarkerCount = String(layout.people.filter(person => person.inTalentPool).length);
          canvas.dataset.detailedCount = String(avatars);
          canvas.dataset.renderedPeople = String(total);
          canvas.dataset.totalPeople = String(total);
          canvas.dataset.poolPeople = String(layout.people.filter(person => person.inTalentPool).length);
          canvas.dataset.sceneMode = presentation.overview === false ? 'focus' : 'overview';
        },
        dispose() {},
      };
    }
  `, 'utf8');
  const toUrl = file => pathToFileURL(file).href;
  const source = fs.readFileSync(path.join(frontendDir, 'campus-overview.js'), 'utf8')
    .replace("from '/preview/office-geometry.js'", `from '${toUrl(path.join(projectRoot, 'public/office-geometry.js'))}'`)
    .replace("from '/preview/office-org-view.js'", `from '${toUrl(path.join(projectRoot, 'public/office-org-view.js'))}'`)
    .replace("from './campus-overview-core.js'", `from '${toUrl(path.join(frontendDir, 'campus-overview-core.js'))}'`)
    .replace("from './cloud-assistant-core.js'", `from '${toUrl(path.join(frontendDir, 'cloud-assistant-core.js'))}'`)
    .replace("from './campus-i18n.js'", `from '${toUrl(path.join(frontendDir, 'campus-i18n.js'))}'`)
    .replace("from './ui-prefs.js'", `from '${toUrl(path.join(frontendDir, 'ui-prefs.js'))}'`)
    .replace("import('/preview/office-scene.js')", `import('${toUrl(stub)}')`);
  const controllerPath = path.join(scratchDir, 'campus-overview.js');
  fs.writeFileSync(controllerPath, source, 'utf8');

  const fixture = makeFixture();
  const dom = installDom();
  const calls = [];
  const cloudCalls = [];
  const syncCalls = [];
  const bindingCalls = [];
  let promptListener = null;
  const operatorCredential = 'a'.repeat(64);
  const desktop = {
    isDesktop: true,
    operatorToken: async () => operatorCredential,
    listPrompts: async () => [],
    onPromptsChanged: () => () => {},
    onCloudAssistantChanged: (cb) => { promptListener = cb; return () => {}; },
    openCloudChat: async () => ({ ok: true }),
    openAccountManager: async () => true,
    openSettings: async () => true,
    getCloudAssistant: async (payload) => {
      cloudCalls.push(payload);
      const uuid = String(payload.accountUuid || '');
      const match = uuid.match(/^00000000-0000-4000-8000-(\d{12})$/);
      const index = match ? Number(match[1]) : 0;
      if (index === 1) {
        await sleep(45);
        return { ok: true, state: {
          status: 'ready',
          message: {
            text: '账号 A 的助手消息：第一行说明。\n第二行包含 <img src=x onerror=alert(1)> 纯文本。'
              + '这是一段用于验证气泡只显示有限预览、而园区内全文弹层保留完整内容的补充说明。'.repeat(6),
            source: 'cloud-assistant', syncedAt: 1700000001000, messageAt: 1700000000000,
          },
        } };
      }
      if (index === 2) {
        return { ok: true, state: {
          status: 'ready',
          message: { text: '账号 B 的助手消息，不应出现在 A 的云朵里。', source: 'cloud-assistant', syncedAt: 1700000002000 },
        } };
      }
      if (index === 3) return { ok: true, state: { status: 'login_required', reason: 'login_page' } };
      if (index === 6) {
        return { ok: true, state: {
          status: 'ready',
          message: { text: '园区任务回执：合成任务已完成（独立来源）。', source: 'campus-task-receipt', syncedAt: 1700000006000 },
        } };
      }
      return { ok: true, state: { status: 'not_synced', reason: 'never_synced' } };
    },
    syncCloudAssistant: async (payload) => {
      syncCalls.push(payload);
      return { ok: true, state: {
        status: 'ready',
        message: { text: '用户点击同步后读到的新助手消息。', source: 'cloud-assistant', syncedAt: 1700000009000 },
      } };
    },
  };
  dom.window.campusDesktop = desktop;

  const personByKey = new Map(fixture.all.map(item => [item.officeKey, item]));
  globalThis.fetch = async (rawUrl, options = {}) => {
    const url = new URL(String(rawUrl), 'http://127.0.0.1:49623');
    const method = options.method || 'GET';
    calls.push({ method, path: url.pathname + url.search, authorization: options.headers?.Authorization || '' });
    if (url.pathname === '/api/campus/org/overview') return jsonResponse(fixture.overview);
    const deptMatch = url.pathname.match(/^\/api\/campus\/org\/departments\/([^/]+)\/members$/);
    if (deptMatch) {
      const items = fixture.byDept.get(decodeURIComponent(deptMatch[1])) || [];
      return jsonResponse({ items, limit: 50, total: items.length, hasMore: false, nextCursor: null, generatedAt: 1700000001000 });
    }
    if (url.pathname === '/api/campus/org/talent-pool/members') {
      return jsonResponse({ items: [], limit: 50, total: 0, hasMore: false, nextCursor: null, generatedAt: 1700000001000 });
    }
    const bindingMatch = url.pathname.match(/^\/api\/campus\/org\/offices\/([^/]+)\/account-binding$/);
    if (bindingMatch) {
      const key = decodeURIComponent(bindingMatch[1]);
      const person = personByKey.get(key);
      bindingCalls.push({ key, authorization: options.headers?.Authorization || '' });
      if (!person || person.accountLinked === false) return jsonResponse({ error: 'not_found' }, 404);
      const index = Number(person.memberId.split('-')[1]);
      return jsonResponse({
        memberId: person.memberId,
        officeKey: key,
        providerId: 'muse',
        accountUuid: accountUuid(index),
        enabled: true,
        inTalentPool: false,
      });
    }
    const officeMatch = url.pathname.match(/^\/api\/campus\/org\/offices\/([^/]+)$/);
    if (officeMatch) {
      const person = personByKey.get(decodeURIComponent(officeMatch[1]));
      return person ? jsonResponse(person) : jsonResponse({ error: 'not_found' }, 404);
    }
    if (url.pathname === '/api/campus/org/operator') {
      return options.headers?.Authorization === `Bearer ${operatorCredential}`
        ? jsonResponse({ kind: 'owner', displayName: '合成园区所有者', canDispatch: true, canDispatchAll: true, managedDepartments: [] })
        : jsonResponse({ error: 'unauthorized' }, 401);
    }
    if (url.pathname === '/api/campus/org/tasks/summary') {
      return jsonResponse({ generatedAt: 1700000002000, target: {}, jobs: [] });
    }
    if (url.pathname === '/api/campus/org/chat/status') {
      return jsonResponse({ generatedAt: 1700000002000, target: {}, bridgeConnected: false, eligible: false, reason: 'bridge_offline' });
    }
    return jsonResponse({ error: 'not_found' }, 404);
  };

  try {
    await import(`${pathToFileURL(controllerPath).href}?case=${Date.now()}`);
    const ready = await waitFor(() => dom.window.__CAMPUS_OVERVIEW__?.snapshot().state === 'ready');
    assert.equal(ready, true);
    const overview = dom.window.__CAMPUS_OVERVIEW__;
    const snap = () => overview.snapshot();
    assert.equal(snap().counts.total, 100);
    assert.equal(snap().counts.employees, 100);
    assert.equal(snap().counts.visiblePeople, 100);
    assert.equal(dom.elements.get('cloud-layer').children.length, 100);
    assert.equal(snap().cloudRender.focused, false);
    assert.equal(snap().cloudRender.visibleIcons, 0);
    assert.equal(snap().cloudRender.visibleBubbles, 0);
    assert.equal(snap().cloudRender.bubble, null);

    // Enter company c1: only current zone's 32 people get clouds; no bubble until selected.
    dom.elements.get('ov-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'company:c1' } } : null },
      preventDefault() {},
    });
    assert.equal(snap().zone, 'company:c1');
    assert.equal(snap().counts.visiblePeople, 32);
    assert.equal(snap().cloudRender.focused, true);
    assert.equal(snap().cloudRender.visibleIcons, 0);
    assert.equal(snap().cloudRender.visibleBubbles, 0);
    assert.equal(dom.elements.get('cloud-layer').children.filter(el => !el.hidden).length, 0, 'unselected workstations show no persistent cloud icons');

    const labelEls = dom.elements.get('labels').children || [];
    const visibleLabelCount = () => labelEls.filter(el => el.classList.contains('is-visible')).length;
    const bubbleTextFor = (memberId) => {
      const anchor = dom.elements.get('cloud-layer').children.find(el => el.dataset.memberId === memberId);
      const bubble = anchor?.children.find(el => el.dataset.cloudBubbleMemberId === memberId);
      const text = bubble?.children.find(el => el.className === 'cloud-bubble-text');
      return text?.textContent || '';
    };
    assert.equal(visibleLabelCount(), 0, 'hover-only names stay hidden by default');

    // Select member 1 (account A): its bubble appears; only one bubble exists.
    const selectMember = (memberId) => {
      dom.elements.get('ov-roster')._fire('click', {
        target: { closest: selector => selector === '[data-member-id]' ? { dataset: { memberId } } : null },
        preventDefault() {},
      });
    };
    selectMember('member-001');
    assert.equal(snap().selectedMemberId, 'member-001');
    await waitFor(() => snap().cloudAssistant?.status === 'ready' && snap().cloudAssistant?.hasMessage && bubbleTextFor('member-001').includes('账号 A 的助手消息'));
    assert.equal(snap().cloudAssistant.officeKey, officeKey(1));
    assert.equal(bubbleTextFor('member-001').includes('账号 A 的助手消息'), true);
    assert.equal(bubbleTextFor('member-001').includes('账号 B'), false);
    assert.equal(snap().cloudRender.visibleBubbles, 1);
    assert.equal(snap().cloudRender.bubble.memberId, 'member-001');
    assert.equal(snap().cloudRender.visibleIcons, 0);
    assert.equal(dom.elements.get('cloud-layer').children.filter(el => !el.hidden).length, 1, 'only the selected member anchor is visible');
    assert.ok(Number.isFinite(snap().cloudRender.bubble.tail.x));
    assert.ok(Number.isFinite(snap().cloudRender.bubble.avatar.y));
    assert.ok(snap().cloudRender.bubble.textLength > bubbleTextFor('member-001').length);
    assert.equal('preview' in snap().cloudAssistant, false);
    assert.equal('sourceLabel' in snap().cloudAssistant, false);
    assert.equal('preview' in snap().cloudRender.bubble, false);
    assert.equal(JSON.stringify(snap()).includes('账号 A 的助手消息'), false, 'debug snapshot must not expose reply text or preview');
    const anchor1 = dom.elements.get('cloud-layer').children.find(el => el.dataset.memberId === 'member-001');
    assert.equal(anchor1.style.left, `${snap().cloudRender.bubble.tail.x}px`);
    assert.equal(anchor1.style.top, `${snap().cloudRender.bubble.tail.y}px`);
    assert.equal(anchor1.children.find(el => el.dataset.cloudBubbleMemberId === 'member-001').dataset.source, 'cloud-assistant');

    // Tail follows avatar projection when the camera rotates.
    const tailBefore = { ...snap().cloudRender.bubble.tail };
    dom.elements.get('rotate-left')._fire('click', {});
    const tailAfter = { ...snap().cloudRender.bubble.tail };
    assert.notDeepEqual(tailAfter, tailBefore, 'bubble tail must follow the projected avatar after camera movement');
    assert.ok(Number.isFinite(tailAfter.x) && Number.isFinite(tailAfter.y));

    // Hover-only names still show exactly one label on hover and zero on leave.
    const targetLabel = labelEls.find(el => el.dataset.memberId === 'member-001');
    const tx = parseFloat(targetLabel.style.left);
    const ty = parseFloat(targetLabel.style.top);
    dom.elements.get('world')._fire('pointermove', { clientX: tx, clientY: ty, pointerType: 'mouse' });
    assert.equal(snap().hoverMemberId, 'member-001');
    assert.equal(visibleLabelCount(), 1);
    dom.elements.get('world')._fire('pointermove', { clientX: 1, clientY: 1, pointerType: 'mouse' });
    assert.equal(snap().hoverMemberId, null);
    assert.equal(visibleLabelCount(), 0);

    // Click the selected bubble: full text/source/time in campus modal (plain text).
    dom.elements.get('cloud-layer')._fire('click', {
      target: { closest: selector => selector === '[data-cloud-bubble-member-id]' ? { dataset: { cloudBubbleMemberId: 'member-001' } } : null },
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(dom.elements.get('cloud-detail').hidden, false);
    assert.equal(snap().cloudDetailMemberId, 'member-001');
    const fullBody = dom.elements.get('cloud-detail-body').textContent;
    assert.ok(fullBody.includes('账号 A 的助手消息'));
    assert.ok(fullBody.includes('<img src=x onerror=alert(1)>'), 'full text must be literal plain text, not interpreted HTML');
    assert.equal(dom.elements.get('cloud-detail-source').textContent, 'Muse 云端助手消息（只读同步）');
    assert.notEqual(dom.elements.get('cloud-detail-synced').textContent, '—');
    assert.equal(dom.elements.get('cloud-detail').innerHTML.includes('<img src=x'), false, 'modal must not inject message HTML');
    dom.elements.get('cloud-detail')._fire('click', {
      target: { closest: selector => selector === '[data-close-cloud-detail]' ? {} : null },
      preventDefault() {},
    });
    assert.equal(dom.elements.get('cloud-detail').hidden, true);
    assert.equal(snap().cloudDetailMemberId, null);

    // Click sync in member panel: updates only the selected member's cloud.
    dom.elements.get('ov-selected')._fire('click', {
      target: { closest: selector => selector === '[data-sync-cloud-assistant]' ? {} : null },
      preventDefault() {},
    });
    await waitFor(() => bubbleTextFor('member-001').includes('用户点击同步后'));
    assert.equal(syncCalls.length, 1);
    assert.equal(syncCalls[0].accountUuid, accountUuid(1));
    assert.equal(snap().cloudRender.bubble.memberId, 'member-001');
    assert.ok(bubbleTextFor('member-001').includes('用户点击同步后'));

    // Account switching/race: member 1 has a delayed response; selecting member 2
    // immediately must show B only, even after A's old request resolves.
    selectMember('member-001');
    selectMember('member-002');
    await waitFor(() => snap().cloudAssistant?.officeKey === officeKey(2) && bubbleTextFor('member-002').includes('账号 B'));
    await sleep(80);
    assert.equal(snap().selectedMemberId, 'member-002');
    assert.equal(snap().cloudRender.bubble.memberId, 'member-002');
    assert.ok(bubbleTextFor('member-002').includes('账号 B 的助手消息'));
    assert.equal(bubbleTextFor('member-002').includes('账号 A'), false);
    assert.equal(snap().cloudRender.visibleBubbles, 1);

    // Select account A again: its own message returns (no cross-talk).
    selectMember('member-001');
    await waitFor(() => snap().cloudAssistant?.officeKey === officeKey(1) && bubbleTextFor('member-001').includes('账号 A'));
    assert.ok(bubbleTextFor('member-001').includes('账号 A 的助手消息'));
    assert.equal(bubbleTextFor('member-001').includes('账号 B'), false);

    // Login-required member 3 and unbound member 5 distinguish no-message states.
    selectMember('member-003');
    await waitFor(() => snap().cloudAssistant?.officeKey === officeKey(3) && snap().cloudAssistant?.status === 'login_required');
    assert.equal(snap().cloudRender.bubble.status, 'login_required');
    assert.ok(bubbleTextFor('member-003').includes('需登录'));
    const bindingCallsBeforeUnbound = bindingCalls.length;
    selectMember('member-005');
    await waitFor(() => snap().cloudAssistant?.officeKey === officeKey(5) && snap().cloudAssistant?.status === 'unbound');
    assert.equal(snap().cloudRender.bubble.status, 'unbound');
    assert.ok(bubbleTextFor('member-005').includes('未绑定'));
    assert.equal(bindingCalls.length, bindingCallsBeforeUnbound, 'unbound member must not call account-binding');

    // Task receipt is an independent source and must be labelled as such.
    selectMember('member-006');
    await waitFor(() => snap().cloudAssistant?.officeKey === officeKey(6) && snap().cloudAssistant?.hasMessage);
    assert.equal(snap().cloudAssistant.source, 'campus-task-receipt');
    assert.ok(dom.elements.get('ov-selected').innerHTML.includes('园区任务回执'));
    assert.ok(dom.elements.get('ov-selected').innerHTML.includes('非云端聊天'));
    dom.elements.get('cloud-layer')._fire('click', {
      target: { closest: selector => selector === '[data-cloud-bubble-member-id]' ? { dataset: { cloudBubbleMemberId: 'member-006' } } : null },
      preventDefault() {},
      stopPropagation() {},
    });
    assert.equal(dom.elements.get('cloud-detail-source').textContent, '园区任务回执（独立来源，非云端聊天）');
    dom.elements.get('cloud-detail')._fire('click', {
      target: { closest: selector => selector === '[data-close-cloud-detail]' ? {} : null },
      preventDefault() {},
    });

    // Department close-up switch clears selection/bubble and shows only that department's icons.
    dom.elements.get('ov-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'department:d-c1-2' } } : null },
      preventDefault() {},
    });
    assert.equal(snap().zone, 'department:d-c1-2');
    assert.equal(snap().selectedMemberId, null);
    assert.equal(snap().cloudRender.visibleBubbles, 0);
    assert.equal(snap().cloudRender.visibleIcons, 0);
    assert.equal(dom.elements.get('cloud-layer').children.filter(el => !el.hidden).length, 0);
    assert.equal(snap().cloudRender.bubble, null);

    // Switch to another company floor and then the overview: no stale bubble/icons leak.
    dom.elements.get('ov-floor-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'company:c2' } } : null },
      preventDefault() {},
    });
    assert.equal(snap().zone, 'company:c2');
    assert.equal(snap().cloudRender.visibleIcons, 0);
    assert.equal(snap().cloudRender.visibleBubbles, 0);
    dom.elements.get('ov-floor-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'direct' } } : null },
      preventDefault() {},
    });
    assert.equal(snap().zone, 'direct');
    assert.equal(snap().cloudRender.visibleIcons, 0);
    assert.equal(snap().cloudRender.visibleBubbles, 0);
    dom.elements.get('ov-nav-home')._fire('click', {});
    assert.equal(snap().zone, 'all');
    assert.equal(snap().cloudRender.focused, false);
    assert.equal(snap().cloudRender.visibleIcons, 0);
    assert.equal(snap().cloudRender.visibleBubbles, 0);
    assert.equal(snap().cloudRender.bubble, null);
    assert.equal(snap().cloudDetailMemberId, null);

    // All HTTP calls only used the existing public directory/owner binding routes;
    // no message text was sent to or fetched from an HTTP API.
    const allowed = [
      '/api/campus/org/overview', '/api/campus/org/operator', '/api/campus/org/tasks/summary',
      '/api/campus/org/chat/status',
    ];
    for (const call of calls) {
      const pathOnly = call.path.split('?')[0];
      assert.ok(
        allowed.includes(pathOnly)
        || /^\/api\/campus\/org\/departments\/[^/]+\/members$/.test(pathOnly)
        || /^\/api\/campus\/org\/talent-pool\/members$/.test(pathOnly)
        || /^\/api\/campus\/org\/offices\/[^/]+$/.test(pathOnly)
        || /^\/api\/campus\/org\/offices\/[^/]+\/account-binding$/.test(pathOnly),
        `unexpected HTTP path: ${pathOnly}`,
      );
      assert.equal(call.path.includes('cloud-assistant'), false);
    }
    dom.window._fire('pagehide', {});
  } finally {
    try { dom.window._fire('pagehide', {}); } catch { /* ignore */ }
    fs.rmSync(scratchRoot, { recursive: true, force: true });
    try { fs.rmdirSync(path.dirname(scratchRoot)); } catch { /* ignore */ }
  }
});
