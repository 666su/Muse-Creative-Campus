/**
 * Headless boot contract for the campus overview controller.
 *
 * The real campus-overview.js is copied to a scratch directory with its
 * /preview/* imports rewritten to local file URLs and office-scene.js replaced
 * by a tiny geometry-only stub. A small DOM stub and stubbed fetch let the
 * actual controller run loadAll -> zone close-up -> member panel -> operator
 * verify -> real POST /api/campus/org/jobs -> task summary without a browser,
 * WebGL, real credentials or network.
 *
 * Run directly:
 *   node campus/frontend/test/campus-overview-boot.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');
const scratchRoot = path.join(projectRoot, '.tmp/campus-overview-boot');
const scratchDir = path.join(scratchRoot, 'controller');

function officeKey(index) {
  return `muse_${String(index).padStart(24, '0')}`;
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

function installDom({ search = '' } = {}) {
  const ids = [
    'world', 'scene', 'labels', 'ov-banner', 'ov-source-badge', 'ov-subtitle', 'ov-connection', 'ov-updated',
    'ov-refresh', 'ov-auto-toggle', 'rotate-left', 'rotate-right', 'zoom-in', 'zoom-out', 'reset-camera',
    'loading', 'loading-text', 'loading-bar', 'loading-detail', 'error', 'error-text', 'empty', 'empty-text',
    'fallback', 'ov-nav-home', 'ov-nav-summary', 'ov-nav', 'ov-roster-title', 'ov-roster-count', 'ov-roster-note',
    'ov-roster', 'ov-selected', 'ov-scope-title', 'ov-scope-note', 'retry-load',
    'ov-layout', 'ov-nav-pane', 'ov-detail-pane', 'ov-toggle-nav', 'ov-toggle-detail',
    'ov-floor-nav', 'ov-quick-roster',
    'ov-finder', 'ov-finder-toggle', 'ov-finder-panel', 'ov-finder-input', 'ov-finder-results', 'ov-finder-note',
    'ov-account-station-link', 'ov-accounts-btn', 'ov-settings-btn',
    'cloud-layer', 'cloud-detail',
  ];
  const elements = new Map(ids.map(id => [id, makeElement(id)]));
  elements.get('ov-finder-panel').hidden = true;
  elements.get('scene').clientWidth = 800;
  elements.get('scene').clientHeight = 520;
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(String(key)) ? storage.get(String(key)) : null; },
    setItem(key, value) { storage.set(String(key), String(value)); },
    removeItem(key) { storage.delete(String(key)); },
  };
  const docListeners = new Map();
  const winListeners = new Map();
  const location = { pathname: '/campus-overview.html', search, href: 'http://127.0.0.1:49623/campus-overview.html' + search };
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
      return {
        matches: query.includes('prefers-reduced-motion'),
        addEventListener() {},
        removeEventListener() {},
      };
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener() {},
    _fire(type, event) { for (const fn of winListeners.get(type) || []) fn(event); },
  };
  const resizeCallbacks = [];
  class ResizeObserverStub {
    constructor(callback) { resizeCallbacks.push(callback); }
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
  return {
    document,
    window,
    elements,
    localStorage,
    triggerResize: () => { for (const callback of resizeCallbacks) callback([]); },
  };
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
  const company = { id: 'c1', name: '演示品牌甲（占位）' };
  const depts = [
    { id: 'd1', name: '内容运营部', companyId: 'c1', companyName: company.name, kind: 'brand' },
    { id: 'd2', name: '品牌运营部', companyId: 'c1', companyName: company.name, kind: 'brand' },
    { id: 'd3', name: '短视频切片', companyId: null, companyName: null, kind: 'direct' },
  ];
  const byDept = new Map();
  const employees = [];
  let index = 1;
  for (const dept of depts) {
    const items = [];
    for (let i = 0; i < 2; i += 1) {
      const item = memberRecord(index, {
        role: i === 0 ? 'manager' : 'employee',
        isDepartmentHead: i === 0,
        departmentId: dept.id,
        departmentName: dept.name,
        effectiveDepartmentId: dept.id,
        companyId: dept.companyId,
        companyName: dept.companyName,
        isCompanyManager: dept.id === 'd1' && i === 0,
        managedDepartments: dept.id === 'd1' && i === 0
          ? [{ id: 'd1', name: '内容运营部' }, { id: 'd2', name: '品牌运营部' }]
          : (i === 0 ? [{ id: dept.id, name: dept.name }] : []),
        status: i === 0 ? 'ready' : 'offline',
        available: i === 0,
        statusUpdatedAt: 1700000000000 + index,
      });
      items.push(item);
      employees.push(item);
      index += 1;
    }
    byDept.set(dept.id, items);
  }
  const pool = [memberRecord(index, {
    inTalentPool: true,
    capabilities: { execute: true, claim: false, dispatch: false, meeting: false, chat: true },
  }), memberRecord(index + 1, {
    inTalentPool: true,
    capabilities: { execute: true, claim: false, dispatch: false, meeting: false, chat: true },
  })];
  const stats = { people: 2, online: 1, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 };
  const personRef = item => ({
    memberId: item.memberId,
    officeKey: item.officeKey,
    officeRoute: item.officeRoute,
    displayName: item.displayName,
    providerId: 'muse',
  });
  const overview = {
    generatedAt: 1700000000000,
    source: { kind: 'office-sqlite', dataKind: 'demo', demo: true, realMuseConnectors: 0 },
    totals: { companies: 1, departments: 3, members: 6, talentPool: 2, online: 0, openJobs: 0, activeMeetings: 0 },
    companies: [{
      ...company,
      manager: personRef(employees[0]),
      stats: { ...stats, people: 4, online: 2 },
      departments: depts.filter(d => d.companyId).map(d => ({ ...d, maxOpenTasks: 20, stats, head: null, heads: [] })),
    }],
    direct: {
      stats: { ...stats, people: 2, online: 1 },
      departments: depts.filter(d => !d.companyId).map(d => ({
        ...d, maxOpenTasks: 20, stats,
        head: personRef(employees[4]), heads: [personRef(employees[4])],
      })),
    },
    talentPool: { memberCount: 2 },
  };
  const all = [...employees, ...pool];
  return { overview, byDept, pool, all, depts };
}

function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
}

test('real overview controller boots, enters a zone close-up, opens the member panel, verifies an operator and dispatches a job', async () => {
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
          canvas.dataset.overviewCap = String(presentation.overviewCap ?? '');
          canvas.dataset.lastFocusIds = (presentation.focusIds || []).join(',');
          canvas.dataset.lastLayoutRoomIds = layout.rooms.map(room => room.id).join(',');
          canvas.dataset.lastPeopleCount = String(total);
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
  const jobs = [];
  const requests = new Map();
  const target = fixture.byDept.get('d1')[1];
  const operator = {
    kind: 'member', memberId: 'mgr-1', officeKey: officeKey(90), displayName: '测试经理', role: 'manager',
    enabled: true, inTalentPool: false, canDispatch: true, canDispatchAll: false, isCompanyManager: true,
    managedDepartments: [{ id: 'd1', name: '内容运营部' }, { id: 'd2', name: '品牌运营部' }],
  };
  globalThis.fetch = async (rawUrl, options = {}) => {
    const url = new URL(String(rawUrl), 'http://127.0.0.1:49623');
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ method, path: url.pathname + url.search, body, authorization: options.headers?.Authorization || '' });
    if (url.pathname === '/api/campus/org/overview') return jsonResponse(fixture.overview);
    const deptMatch = url.pathname.match(/^\/api\/campus\/org\/departments\/([^/]+)\/members$/);
    if (deptMatch) {
      const items = fixture.byDept.get(decodeURIComponent(deptMatch[1])) || [];
      return jsonResponse({ items, limit: 50, total: items.length, hasMore: false, nextCursor: null, generatedAt: 1700000001000 });
    }
    if (url.pathname === '/api/campus/org/talent-pool/members') {
      return jsonResponse({ items: fixture.pool, limit: 50, total: fixture.pool.length, hasMore: false, nextCursor: null, generatedAt: 1700000001000 });
    }
    const officeMatch = url.pathname.match(/^\/api\/campus\/org\/offices\/([^/]+)$/);
    if (officeMatch) {
      const person = fixture.all.find(item => item.officeKey === decodeURIComponent(officeMatch[1]));
      return person ? jsonResponse(person) : jsonResponse({ error: 'not_found' }, 404);
    }
    if (url.pathname === '/api/campus/org/operator') {
      return options.headers?.Authorization === 'Bearer local-operator-credential'
        ? jsonResponse(operator)
        : jsonResponse({ error: 'unauthorized', message: 'bad credential' }, 401);
    }
    if (url.pathname === '/api/campus/org/tasks/summary') {
      const officeKeyParam = url.searchParams.get('officeKey');
      const list = jobs.filter(job => job.officeKey === officeKeyParam).map(job => ({
        jobId: job.id, state: job.state, departmentId: job.departmentId, targetMemberId: job.targetMemberId,
        assignedMemberId: job.assignedMemberId, createdAt: job.createdAt, updatedAt: job.updatedAt,
        progressAt: job.progressAt, isMeeting: false,
      }));
      return jsonResponse({
        generatedAt: 1700000002000,
        target: { memberId: target.memberId, officeKey: target.officeKey, displayName: target.displayName },
        jobs: list,
      });
    }
    if (url.pathname === '/api/campus/org/chat/status') {
      return jsonResponse({
        generatedAt: 1700000002000,
        target: { memberId: target.memberId, officeKey: target.officeKey, displayName: target.displayName, providerId: 'muse', enabled: true, inTalentPool: false, capabilityChat: true, self: false },
        bridgeConnected: false, bridgeLastSeenAt: null, eligible: false, reason: 'bridge_offline',
      });
    }
    if (url.pathname === '/api/campus/org/jobs' && method === 'POST') {
      if (!body || body.targetMemberId !== target.memberId || body.departmentId !== 'd1') {
        return jsonResponse({ error: 'validation_error', message: 'bad target' }, 400);
      }
      const old = requests.get(body.requestId);
      if (old) {
        if (old.prompt !== body.prompt || old.title !== body.title) return jsonResponse({ error: 'office_error', message: 'request ID already used for different task' }, 409);
        return jsonResponse({ id: old.id, state: old.state, repeated: true });
      }
      const job = {
        id: `job-${jobs.length + 1}`, officeKey: target.officeKey, departmentId: body.departmentId,
        targetMemberId: body.targetMemberId, state: 'queued', createdAt: 1700000003000, updatedAt: 1700000003000,
        progressAt: null, prompt: body.prompt, title: body.title,
      };
      jobs.push(job);
      requests.set(body.requestId, job);
      job.state = 'running';
      job.updatedAt = 1700000004000;
      job.progressAt = 1700000004000;
      return jsonResponse({ id: job.id, state: 'queued', repeated: false });
    }
    return jsonResponse({ error: 'not_found' }, 404);
  };

  try {
    await import(`${pathToFileURL(controllerPath).href}?case=${Date.now()}`);
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && dom.window.__CAMPUS_OVERVIEW__?.snapshot().state !== 'ready') {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const overview = dom.window.__CAMPUS_OVERVIEW__;
    assert.equal(overview.snapshot().state, 'ready');
    assert.equal(overview.snapshot().counts.total, 8);
    assert.equal(overview.snapshot().counts.employees, 6);
    assert.equal(overview.snapshot().counts.talentPool, 2);
    assert.equal(overview.snapshot().zone, 'all');
    assert.equal(overview.snapshot().counts.visiblePeople, 8);
    assert.deepEqual(overview.snapshot().floors.map(floor => floor.code), ['1F', '2F', '3F']);
    assert.deepEqual(overview.snapshot().floors.map(floor => floor.kind), ['public', 'brand', 'direct']);
    assert.equal(overview.snapshot().floors[0].name, '公共层');
    assert.equal(overview.snapshot().floors[1].name, '演示品牌甲（占位）');
    assert.equal(overview.snapshot().floors[2].name, '集团直属层');
    assert.equal(overview.snapshot().floors[1].managerVacant, false);
    assert.equal(overview.snapshot().floors[1].managerName, '合成 Muse 001');
    assert.equal(overview.snapshot().floors[2].managerVacant, false);
    assert.deepEqual(overview.snapshot().floors[2].managerLinks, [officeKey(5)]);
    assert.ok(dom.elements.get('ov-nav').innerHTML.includes(`data-manager-office="${officeKey(1)}"`));
    assert.ok(dom.elements.get('ov-nav').innerHTML.includes(`data-manager-office="${officeKey(5)}"`));
    assert.ok(dom.elements.get('ov-nav').innerHTML.includes('个人办公室'));
    assert.ok(dom.elements.get('ov-nav').innerHTML.includes(`/office3d.html?officeKey=${officeKey(1)}`));
    assert.ok(overview.snapshot().floorNavHtml.includes('1F'));
    assert.ok(overview.snapshot().floorNavHtml.includes('2F'));
    assert.ok(overview.snapshot().floorNavHtml.includes('3F'));
    assert.ok(overview.snapshot().floorNavHtml.includes('公共层'));
    assert.ok(overview.snapshot().floorNavHtml.includes('集团直属层'));
    assert.equal(dom.elements.get('ov-quick-roster').hidden, false);
    assert.ok(dom.elements.get('ov-quick-roster').innerHTML.includes('data-member-id'));
    assert.equal(overview.snapshot().currentFloor, null);
    assert.equal(dom.elements.get('ov-banner').textContent.includes('演示数据'), true);
    assert.equal(dom.elements.get('ov-banner').textContent.includes('3D 人物动作仅作展示'), true);
    assert.ok(dom.elements.get('ov-updated').textContent.includes('目录生成'));
    assert.ok(dom.elements.get('ov-updated').textContent.includes('自动刷新'));

    // The all-campus overview keeps full 3D characters at every zoom level:
    // zooming out never demotes people back to capsule markers.
    assert.equal(dom.elements.get('world').dataset.overviewCap, '40', 'far overview keeps a 40-avatar budget');
    assert.ok(dom.elements.get('world').dataset.lastFocusIds.includes('member-007'), 'talent-pool members are characters even when zoomed out');
    for (let i = 0; i < 4; i += 1) dom.elements.get('zoom-in')._fire('click', {});
    assert.equal(dom.elements.get('world').dataset.overviewCap, '40', 'zoomed-in overview keeps a 40-avatar budget');
    assert.ok(dom.elements.get('world').dataset.lastFocusIds.includes('member-007'), 'talent-pool members stay detailed when zoomed in');
    dom.elements.get('reset-camera')._fire('click', {});

    // Enter the brand-company close-up: only the company's 4 people and 2 rooms are drawn.
    dom.elements.get('ov-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'company:c1' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().zone, 'company:c1');
    assert.equal(overview.snapshot().counts.visiblePeople, 4);
    assert.equal(overview.snapshot().counts.visibleRooms, 3);
    assert.equal(dom.elements.get('world').dataset.lastLayoutRoomIds, 'manager:floor:brand:c1,d1,d2');
    assert.equal(dom.elements.get('world').dataset.sceneMode, 'focus');
    assert.ok(dom.elements.get('ov-scope-note').textContent.includes('只突出本分区'));
    assert.equal(dom.elements.get('ov-quick-roster').hidden, false);
    assert.ok(dom.elements.get('ov-quick-roster').innerHTML.includes('合成 Muse 001'));
    const labelEls = dom.elements.get('labels').children || [];
    const visibleLabelCount = () => labelEls.filter(el => el.classList && el.classList.contains('is-visible')).length;
    assert.equal(visibleLabelCount(), 0, 'floating member labels must be hidden by default in floor close-up');
    dom.elements.get('zoom-in')._fire('click', {});
    dom.elements.get('zoom-in')._fire('click', {});
    dom.elements.get('zoom-in')._fire('click', {});
    dom.elements.get('zoom-in')._fire('click', {});
    assert.equal(visibleLabelCount(), 0, 'zooming never opens floating labels by itself');
    dom.elements.get('reset-camera')._fire('click', {});
    assert.equal(visibleLabelCount(), 0, 'resetting to fitted view stays label-free');

    // Clicking a roster member opens the operation panel first, not the office route.
    dom.elements.get('ov-roster')._fire('click', {
      target: { closest: selector => selector === '[data-member-id]' ? { dataset: { memberId: target.memberId } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().selectedOfficeKey, target.officeKey);
    assert.equal(overview.snapshot().selectedMemberId, target.memberId);
    assert.equal(overview.snapshot().panelView, 'summary');
    assert.equal(visibleLabelCount(), 0, 'selection alone never opens a floating label');
    assert.ok(dom.elements.get('ov-roster').innerHTML.includes('<button'), 'accessible roster stays visible in the detail panel');
    const summaryHtml = dom.elements.get('ov-selected').innerHTML;
    for (const text of ['对话', '派活', '进入 3D 工作室', '成员资料', '离线 / 未知', '演示数据（合成）']) {
      assert.ok(summaryHtml.includes(text), `panel missing ${text}`);
    }
    assert.ok(summaryHtml.includes('data-enter-studio'));
    assert.ok(summaryHtml.includes(`/office3d.html?officeKey=${target.officeKey}`));
    assert.ok(summaryHtml.includes('data-open-profile'));
    assert.ok(summaryHtml.includes(`href="/office/${target.officeKey}"`));
    const decodedSummary = decodeURIComponent(decodeURIComponent(summaryHtml));
    assert.ok(decodedSummary.includes('zone=company:c1'), 'studio link must carry current zone for return');
    assert.ok(decodedSummary.includes(`member=${target.officeKey}`), 'studio link must carry selected member for return');

    // Hover-only labels: true hover shows exactly one label, moving away/wheel/
    // pointerleave/click/touch all return to zero.
    const canvasEl = dom.elements.get('world');
    const targetLabel = labelEls.find(el => el.dataset && el.dataset.memberId === target.memberId);
    assert.ok(targetLabel, 'target member label exists');
    const tx = parseFloat(targetLabel.style.left);
    const ty = parseFloat(targetLabel.style.top);
    assert.ok(Number.isFinite(tx) && Number.isFinite(ty), 'target label has projected coordinates');
    canvasEl._fire('pointermove', { clientX: tx, clientY: ty, pointerType: 'mouse' });
    assert.equal(overview.snapshot().hoverMemberId, target.memberId);
    assert.equal(visibleLabelCount(), 1, 'true hover shows exactly one member label');
    canvasEl._fire('pointermove', { clientX: 1, clientY: 1, pointerType: 'mouse' });
    assert.equal(overview.snapshot().hoverMemberId, null);
    assert.equal(visibleLabelCount(), 0, 'moving away hides the hover label immediately');
    canvasEl._fire('pointermove', { clientX: tx, clientY: ty, pointerType: 'mouse' });
    assert.equal(visibleLabelCount(), 1);
    canvasEl._fire('wheel', { preventDefault() {}, deltaY: -120 });
    assert.equal(visibleLabelCount(), 0, 'wheel zoom clears the hover label');
    canvasEl._fire('pointermove', { clientX: tx, clientY: ty, pointerType: 'mouse' });
    assert.equal(visibleLabelCount(), 1);
    canvasEl._fire('pointerleave', { pointerType: 'mouse' });
    assert.equal(visibleLabelCount(), 0, 'leaving the canvas clears the hover label');
    canvasEl._fire('pointerdown', { clientX: tx, clientY: ty, pointerType: 'mouse', pointerId: 1 });
    assert.equal(visibleLabelCount(), 0, 'pointerdown clears hover before a click');
    canvasEl._fire('pointerup', { clientX: tx, clientY: ty, pointerType: 'mouse', pointerId: 1 });
    assert.equal(overview.snapshot().selectedMemberId, target.memberId);
    assert.equal(visibleLabelCount(), 0, 'a click selects without leaving a floating label');
    canvasEl._fire('pointerdown', { clientX: tx, clientY: ty, pointerType: 'touch', pointerId: 2 });
    canvasEl._fire('pointerup', { clientX: tx, clientY: ty, pointerType: 'touch', pointerId: 2 });
    assert.equal(visibleLabelCount(), 0, 'a touch tap never leaves a hover label');

    // Open dispatch, enter a credential, verify only when asked, then submit the real POST path.
    dom.elements.get('ov-selected')._fire('click', {
      target: { closest: selector => selector === '[data-panel-view]' ? { dataset: { panelView: 'job' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().panelView, 'job');
    const jobTabHtml = dom.elements.get('ov-selected').innerHTML;
    assert.ok(jobTabHtml.includes('id="ov-job-form"'));
    assert.ok(jobTabHtml.includes('data-enter-studio'), 'studio action must stay fixed on every panel tab');
    assert.ok(jobTabHtml.includes('进入 3D 工作室'));
    assert.ok(jobTabHtml.includes('成员资料'));
    const verifyCallsBefore = calls.filter(call => call.path === '/api/campus/org/operator').length;
    assert.equal(verifyCallsBefore, 0, 'no credential verification before it is needed');
    dom.elements.get('ov-selected')._fire('input', { target: { id: 'ov-operator-token', value: 'local-operator-credential' } });
    dom.elements.get('ov-selected')._fire('input', { target: { id: 'ov-job-title', value: '合成派活标题' } });
    dom.elements.get('ov-selected')._fire('input', { target: { id: 'ov-job-prompt', value: '合成派活正文，仅提交到同源后端' } });
    dom.elements.get('ov-selected')._fire('submit', {
      preventDefault() {},
      target: { id: 'ov-job-form', dataset: { targetOfficeKey: target.officeKey, targetMemberId: target.memberId, targetDeptId: 'd1' } },
    });
    const jobDeadline = Date.now() + 2000;
    while (Date.now() < jobDeadline && jobs.length === 0) await new Promise(resolve => setTimeout(resolve, 5));
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(jobs.length, 1);
    const jobCall = calls.find(call => call.method === 'POST' && call.path === '/api/campus/org/jobs');
    assert.ok(jobCall, 'controller must POST /api/campus/org/jobs');
    assert.equal(jobCall.authorization, 'Bearer local-operator-credential');
    assert.equal(jobCall.body.departmentId, 'd1');
    assert.equal(jobCall.body.targetMemberId, target.memberId);
    assert.equal(jobCall.body.title, '合成派活标题');
    assert.equal(jobCall.body.prompt, '合成派活正文，仅提交到同源后端');
    assert.ok(jobCall.body.requestId);
    assert.ok(calls.some(call => call.path === '/api/campus/org/operator'));
    const jobHtml = dom.elements.get('ov-selected').innerHTML;
    assert.ok(jobHtml.includes('已创建任务'));
    assert.ok(jobHtml.includes('执行中'), 'task summary progress must be visible');
    assert.ok(jobHtml.includes('测试经理'), 'verified operator identity should be shown');
    assert.ok(!jobHtml.includes('合成派活正文，仅提交到同源后端'), 'task prompt must not be rendered back in progress');
    assert.ok(!jobHtml.includes('local-operator-credential'), 'credential must never be rendered as text');

    // Whole-group finder filters the already loaded directory and supports keyboard selection
    // (including talent-pool members), without fetching a second roster.
    const callsBeforeFinder = calls.length;
    dom.elements.get('ov-finder-toggle')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().finder.open, true);
    assert.equal(dom.elements.get('ov-finder-panel').hidden, false);
    assert.equal(dom.elements.get('ov-finder-toggle').getAttribute('aria-expanded'), 'true');
    dom.elements.get('ov-finder-input').value = '合成 Muse 002';
    dom.elements.get('ov-finder-input')._fire('input', { preventDefault() {} });
    assert.equal(overview.snapshot().finder.total, 1);
    assert.ok(dom.elements.get('ov-finder-results').innerHTML.includes('合成 Muse 002'));
    assert.ok(!dom.elements.get('ov-finder-results').innerHTML.includes('合成 Muse 001'));
    dom.elements.get('ov-finder-input')._fire('keydown', { key: 'Enter', preventDefault() {} });
    assert.equal(overview.snapshot().finder.open, false);
    assert.equal(overview.snapshot().selectedMemberId, 'member-002');
    assert.equal(overview.snapshot().selectedOfficeKey, officeKey(2));
    assert.equal(overview.snapshot().panelView, 'summary');
    const finderPanelHtml = dom.elements.get('ov-selected').innerHTML;
    assert.ok(finderPanelHtml.includes('data-enter-studio'));
    assert.ok(finderPanelHtml.includes(officeKey(2)));
    dom.elements.get('ov-finder-toggle')._fire('click', { preventDefault() {} });
    dom.elements.get('ov-finder-input').value = '合成 Muse 007';
    dom.elements.get('ov-finder-input')._fire('input', { preventDefault() {} });
    assert.equal(overview.snapshot().finder.total, 1);
    dom.elements.get('ov-finder-input')._fire('keydown', { key: 'ArrowDown', preventDefault() {} });
    dom.elements.get('ov-finder-input')._fire('keydown', { key: 'ArrowUp', preventDefault() {} });
    dom.elements.get('ov-finder-input')._fire('keydown', { key: 'Enter', preventDefault() {} });
    assert.equal(overview.snapshot().selectedOfficeKey, officeKey(7), 'talent-pool member must be findable');
    assert.equal(overview.snapshot().selectedMemberId, 'member-007');
    assert.equal(overview.snapshot().zone, 'talent');
    const poolPanelHtml = dom.elements.get('ov-selected').innerHTML;
    assert.ok(poolPanelHtml.includes('进入 3D 工作室'));
    assert.ok(decodeURIComponent(poolPanelHtml).includes('zone=talent'));
    assert.ok(decodeURIComponent(poolPanelHtml).includes(`member=${officeKey(7)}`));
    assert.equal(calls.length, callsBeforeFinder, 'finder must only use the already loaded directory');
    assert.equal(visibleLabelCount(), 0, 'talent market: selecting a member opens no floating label');
    for (let i = 0; i < 4; i += 1) dom.elements.get('zoom-in')._fire('click', {});
    assert.equal(visibleLabelCount(), 0, 'talent market: zooming opens no floating labels in bulk');
    dom.elements.get('reset-camera')._fire('click', {});
    const talentLabel = labelEls.find(el => el.dataset && el.dataset.memberId === 'member-007');
    const ttx = parseFloat(talentLabel.style.left);
    const tty = parseFloat(talentLabel.style.top);
    canvasEl._fire('pointermove', { clientX: ttx, clientY: tty, pointerType: 'mouse' });
    assert.equal(overview.snapshot().hoverMemberId, 'member-007');
    assert.equal(visibleLabelCount(), 1, 'talent market: true hover shows exactly one label');
    canvasEl._fire('pointermove', { clientX: 1, clientY: 1, pointerType: 'mouse' });
    assert.equal(visibleLabelCount(), 0, 'talent market: moving away hides the label');

    // Side panels collapse/restore independently or together, preserve zone/member,
    // resize the scene for the camera, save local prefs, and a member click reopens detail.
    const zoneBeforePanels = overview.snapshot().zone;
    const selectedBeforePanels = overview.snapshot().selectedOfficeKey;
    dom.elements.get('scene').clientWidth = 920;
    dom.elements.get('scene').clientHeight = 560;
    dom.elements.get('ov-toggle-nav')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().panels.nav, false);
    assert.equal(overview.snapshot().panels.detail, true);
    assert.ok(dom.elements.get('ov-layout').classList.contains('is-nav-collapsed'));
    assert.equal(dom.elements.get('ov-nav-pane').hidden, true);
    assert.equal(dom.elements.get('ov-toggle-nav').getAttribute('aria-expanded'), 'false');
    assert.equal(dom.elements.get('ov-toggle-nav').textContent, '显示导航');
    assert.equal(overview.snapshot().zone, zoneBeforePanels);
    assert.equal(overview.snapshot().selectedOfficeKey, selectedBeforePanels);
    assert.equal(overview.snapshot().sceneSize.drawnWidth, 920);
    assert.ok(dom.localStorage.getItem('mcc.campusOverview.panels.v1').includes('"nav":false'));

    dom.elements.get('scene').clientWidth = 1237;
    dom.elements.get('ov-toggle-detail')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().panels.detail, false);
    assert.equal(overview.snapshot().panels.nav, false);
    assert.ok(dom.elements.get('ov-layout').classList.contains('is-detail-collapsed'));
    assert.equal(dom.elements.get('ov-detail-pane').hidden, true);
    assert.equal(dom.elements.get('ov-toggle-detail').getAttribute('aria-expanded'), 'false');
    assert.equal(overview.snapshot().sceneSize.drawnWidth, 1237);
    assert.equal(overview.snapshot().zone, zoneBeforePanels);
    assert.equal(overview.snapshot().selectedOfficeKey, selectedBeforePanels);

    // restore nav only, then clicking a roster member must re-open the hidden detail panel.
    dom.elements.get('ov-toggle-nav')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().panels.nav, true);
    assert.equal(overview.snapshot().panels.detail, false);
    assert.equal(dom.elements.get('ov-nav-pane').hidden, false);
    dom.elements.get('ov-roster')._fire('click', {
      target: { closest: selector => selector === '[data-member-id]' ? { dataset: { memberId: 'member-008' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().selectedMemberId, 'member-008');
    assert.equal(overview.snapshot().panels.detail, true);
    assert.equal(dom.elements.get('ov-detail-pane').hidden, false);
    assert.equal(dom.elements.get('ov-toggle-detail').getAttribute('aria-expanded'), 'true');
    assert.equal(dom.elements.get('ov-toggle-detail').textContent, '隐藏成员面板');
    assert.ok(dom.elements.get('ov-selected').innerHTML.includes('合成 Muse 008'));

    // Collapse both, then restore both: zone/member stay intact and scene dimensions update.
    dom.elements.get('ov-toggle-nav')._fire('click', { preventDefault() {} });
    dom.elements.get('ov-toggle-detail')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().panels.nav, false);
    assert.equal(overview.snapshot().panels.detail, false);
    dom.elements.get('scene').clientWidth = 657;
    dom.elements.get('scene').clientHeight = 500;
    dom.elements.get('ov-toggle-nav')._fire('click', { preventDefault() {} });
    dom.elements.get('ov-toggle-detail')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().panels.nav, true);
    assert.equal(overview.snapshot().panels.detail, true);
    assert.equal(dom.elements.get('ov-nav-pane').hidden, false);
    assert.equal(dom.elements.get('ov-detail-pane').hidden, false);
    assert.equal(overview.snapshot().zone, zoneBeforePanels);
    assert.equal(overview.snapshot().selectedMemberId, 'member-008');

    // ResizeObserver path: scene size change redraws/refits without resetting selection/zone.
    dom.elements.get('scene').clientWidth = 700;
    dom.elements.get('scene').clientHeight = 440;
    dom.triggerResize();
    assert.equal(overview.snapshot().sceneSize.drawnWidth, 700);
    assert.equal(overview.snapshot().sceneSize.drawnHeight, 440);
    assert.equal(overview.snapshot().zone, zoneBeforePanels);
    assert.equal(overview.snapshot().selectedMemberId, 'member-008');

    // Fixed floor navigation: enter the public floor feature view and the direct floor.
    dom.elements.get('ov-floor-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'public' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().zone, 'public');
    assert.equal(overview.snapshot().currentFloor, '1F');
    assert.equal(overview.snapshot().selectedMemberId, null);
    assert.ok(dom.elements.get('ov-scope-title').textContent.includes('公共层'));
    assert.ok(dom.elements.get('ov-roster').innerHTML.includes('共享账号站'));
    assert.ok(dom.elements.get('ov-roster').innerHTML.includes('人才市场'));
    assert.ok(dom.elements.get('ov-floor-nav').innerHTML.includes('aria-pressed="true"'));
    dom.elements.get('ov-floor-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'direct' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().zone, 'direct');
    assert.equal(overview.snapshot().currentFloor, '3F');
    assert.ok(dom.elements.get('ov-scope-title').textContent.includes('集团直属层'));
    assert.ok(dom.elements.get('ov-nav').innerHTML.includes('直属统筹办公室'));
    dom.elements.get('ov-floor-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'all' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().zone, 'all');
    assert.equal(overview.snapshot().currentFloor, null);

    // Stop auto refresh; pagehide clears any remaining timers.
    dom.elements.get('ov-auto-toggle')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().autoRefresh, false);
    assert.ok(dom.elements.get('ov-updated').textContent.includes('自动刷新已停止'));
    dom.window._fire('pagehide', {});
  } finally {
    try { dom.window._fire('pagehide', {}); } catch { /* ignore */ }
    fs.rmSync(scratchRoot, { recursive: true, force: true });
    try { fs.rmdirSync(path.dirname(scratchRoot)); } catch { /* ignore */ }
  }
});
