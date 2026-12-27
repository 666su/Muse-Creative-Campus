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
  ];
  const elements = new Map(ids.map(id => [id, makeElement(id)]));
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
  class ResizeObserverStub { observe() {} disconnect() {} }
  globalThis.document = document;
  globalThis.window = window;
  globalThis.location = location;
  globalThis.history = history;
  globalThis.matchMedia = window.matchMedia.bind(window);
  globalThis.ResizeObserver = ResizeObserverStub;
  return { document, window, elements };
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
  const overview = {
    generatedAt: 1700000000000,
    source: { kind: 'office-sqlite', dataKind: 'demo', demo: true, realMuseConnectors: 0 },
    totals: { companies: 1, departments: 3, members: 6, talentPool: 2, online: 0, openJobs: 0, activeMeetings: 0 },
    companies: [{
      ...company,
      manager: null,
      stats: { ...stats, people: 4, online: 2 },
      departments: depts.filter(d => d.companyId).map(d => ({ ...d, maxOpenTasks: 20, stats, head: null, heads: [] })),
    }],
    direct: {
      stats: { ...stats, people: 2, online: 1 },
      departments: depts.filter(d => !d.companyId).map(d => ({ ...d, maxOpenTasks: 20, stats, head: null, heads: [] })),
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
    assert.equal(dom.elements.get('ov-banner').textContent.includes('演示数据'), true);
    assert.equal(dom.elements.get('ov-banner').textContent.includes('3D 人物动作仅作展示'), true);
    assert.ok(dom.elements.get('ov-updated').textContent.includes('目录生成'));
    assert.ok(dom.elements.get('ov-updated').textContent.includes('自动刷新'));

    // Enter the brand-company close-up: only the company's 4 people and 2 rooms are drawn.
    dom.elements.get('ov-nav')._fire('click', {
      target: { closest: selector => selector === '[data-zone]' ? { dataset: { zone: 'company:c1' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().zone, 'company:c1');
    assert.equal(overview.snapshot().counts.visiblePeople, 4);
    assert.equal(overview.snapshot().counts.visibleRooms, 2);
    assert.equal(dom.elements.get('world').dataset.lastLayoutRoomIds, 'd1,d2');
    assert.equal(dom.elements.get('world').dataset.sceneMode, 'focus');
    assert.ok(dom.elements.get('ov-scope-note').textContent.includes('只突出本分区'));

    // Clicking a roster member opens the operation panel first, not the office route.
    dom.elements.get('ov-roster')._fire('click', {
      target: { closest: selector => selector === '[data-member-id]' ? { dataset: { memberId: target.memberId } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().selectedOfficeKey, target.officeKey);
    assert.equal(overview.snapshot().selectedMemberId, target.memberId);
    assert.equal(overview.snapshot().panelView, 'summary');
    const summaryHtml = dom.elements.get('ov-selected').innerHTML;
    for (const text of ['对话', '派活', '进入专属办公室', '离线 / 未知', '演示数据（合成）']) {
      assert.ok(summaryHtml.includes(text), `panel missing ${text}`);
    }

    // Open dispatch, enter a credential, verify only when asked, then submit the real POST path.
    dom.elements.get('ov-selected')._fire('click', {
      target: { closest: selector => selector === '[data-panel-view]' ? { dataset: { panelView: 'job' } } : null },
      preventDefault() {},
    });
    assert.equal(overview.snapshot().panelView, 'job');
    assert.ok(dom.elements.get('ov-selected').innerHTML.includes('id="ov-job-form"'));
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

    // Stop auto refresh; pagehide clears any remaining timers.
    dom.elements.get('ov-auto-toggle')._fire('click', { preventDefault() {} });
    assert.equal(overview.snapshot().autoRefresh, false);
    assert.ok(dom.elements.get('ov-updated').textContent.includes('自动刷新已停止'));
    dom.window._fire('pagehide', {});
  } finally {
    fs.rmSync(scratchRoot, { recursive: true, force: true });
    try { fs.rmdirSync(path.dirname(scratchRoot)); } catch { /* ignore */ }
  }
});
