/**
 * Browserless boot contract for /campus-meeting-room.html.
 *
 * Copies the real page controller and pure core module into a scratch folder,
 * installs a tiny DOM/session/fetch stub, and verifies path routing, public
 * occupancy, Worker Token authorization and "no meeting content without a
 * successful authorized response". No browser, WebGL, real token or network
 * is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');
const scratchRoot = path.join(projectRoot, '.tmp/campus-meeting-room-boot');
const scratchSrc = path.join(scratchRoot, 'src');
const SYNTHETIC_TOKEN = 'synthetic-member-worker-token-0123456789abcdef';

fs.rmSync(scratchRoot, { recursive: true, force: true });
fs.mkdirSync(scratchSrc, { recursive: true });
fs.copyFileSync(path.join(frontendDir, 'campus-meeting-room.js'), path.join(scratchRoot, 'campus-meeting-room.js'));
fs.copyFileSync(path.join(frontendDir, 'src/meeting-room-core.js'), path.join(scratchSrc, 'meeting-room-core.js'));

test.after(() => {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
  try { fs.rmdirSync(path.dirname(scratchRoot)); } catch { /* ignore */ }
});

const IDS = [
  'app', 'candidate-state', 'clear-token', 'close-detail', 'connection', 'create-meeting',
  'detail-title', 'host-form', 'host-panel', 'host-participants', 'host-room', 'host-scope',
  'identity-badge', 'identity-panel', 'identity-state', 'invalid-detail', 'invalid-title',
  'invalid-view', 'meeting-canvas', 'meeting-detail', 'meeting-detail-panel', 'meeting-list',
  'meeting-list-note', 'meeting-list-panel', 'member-token', 'notice', 'public-status-note',
  'refresh-meetings', 'reload-candidates', 'reset-view', 'room-cards', 'room-status',
  'room-subtitle', 'room-title', 'room-view', 'scene-demo-flag', 'scene-fallback',
  'scene-fallback-text', 'scene-labels', 'scene-wrap', 'selection-title', 'selection-view',
  'source-badge', 'source-banner', 'switch-a', 'switch-b', 'toggle-tour', 'token-form',
];

function makeElement(id, initial = {}) {
  const listeners = new Map();
  const classes = new Set();
  const element = {
    id,
    hidden: Boolean(initial.hidden),
    disabled: Boolean(initial.disabled),
    required: false,
    textContent: initial.textContent ?? '',
    innerHTML: '',
    value: '',
    dataset: {},
    style: {},
    options: [],
    selectedOptions: [],
    elements: null,
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); },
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
    _listeners: listeners,
  };
  let classNameValue = '';
  Object.defineProperty(element, 'className', {
    get() { return classNameValue; },
    set(value) {
      classNameValue = String(value ?? '');
      classes.clear();
      for (const name of classNameValue.split(/\s+/).filter(Boolean)) classes.add(name);
    },
  });
  return element;
}

function installDom() {
  const elements = new Map();
  for (const id of IDS) {
    const initial = {};
    if (['selection-view', 'invalid-view', 'room-view', 'source-banner',
      'meeting-detail-panel', 'host-panel', 'scene-fallback'].includes(id)) initial.hidden = true;
    if (id === 'refresh-meetings') initial.disabled = true;
    elements.set(id, makeElement(id, initial));
  }
  const formElements = {
    scope: elements.get('host-scope'),
    roomId: elements.get('host-room'),
    participantIds: elements.get('host-participants'),
    title: makeElement('host-title'),
    agenda: makeElement('host-agenda'),
  };
  formElements.scope.value = 'cross_org';
  elements.get('host-form').elements = {
    namedItem(name) { return formElements[name] || null; },
  };
  const docListeners = new Map();
  const document = {
    hidden: false,
    title: '',
    body: { dataset: {} },
    getElementById(id) { return elements.get(id) || null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  const windowListeners = new Map();
  const storage = new Map();
  const window = {
    location: { href: 'http://127.0.0.1:49623/campus-meeting-room.html', search: '' },
    devicePixelRatio: 1,
    innerWidth: 1440,
    innerHeight: 900,
    matchMedia() { return { matches: false, addEventListener() {}, removeEventListener() {} }; },
    setInterval() { return 1; },
    clearInterval() {},
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };
  const sessionStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
  };
  globalThis.document = document;
  globalThis.window = window;
  globalThis.sessionStorage = sessionStorage;
  return { document, window, elements, storage };
}

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

const DEMO_OVERVIEW = {
  source: { kind: 'office-sqlite', dataKind: 'demo', realMuseConnectors: 0, demo: true },
  totals: { companies: 1, departments: 2, members: 4, talentPool: 1, online: 0, openJobs: 0, activeMeetings: 0 },
  companies: [{ id: 'co-1', name: '演示品牌甲（占位）', departments: [{ id: 'dept-a', name: '内容运营部' }] }],
  direct: { departments: [{ id: 'dept-d', name: '短视频切片' }] },
};

const PUBLIC_ROOMS = {
  rooms: [
    { id: 'shared-a', name: '共享会议室 A', occupied: false, activeMeetingCount: 0, state: 'available' },
    { id: 'shared-b', name: '共享会议室 B', occupied: false, activeMeetingCount: 0, state: 'available' },
  ],
};

function routeFetch(calls, { rooms = PUBLIC_ROOMS, overview = DEMO_OVERVIEW, token = null } = {}) {
  return async (url, options = {}) => {
    const pathname = String(url);
    const auth = options.headers?.Authorization || options.headers?.authorization || null;
    if (pathname === '/api/campus/org/meeting-rooms') return jsonResponse(200, rooms);
    if (pathname === '/api/campus/org/overview') return jsonResponse(200, overview);
    if (pathname === '/api/office/worker/self') {
      if (!auth) return jsonResponse(401, { error: 'unauthorized' });
      if (token === 'invalid') return jsonResponse(401, { error: 'unauthorized', message: 'worker unauthorized' });
      return jsonResponse(200, {
        id: 'member-invitee', providerId: 'muse', accountUuid: 'must-not-render-uuid',
        name: '受邀员工（合成）', role: 'employee', departmentId: 'dept-a',
        inTalentPool: false, officeKey: 'muse_0123456789abcdef01234567',
      });
    }
    if (pathname === '/api/campus/org/meetings') {
      if (!auth) return jsonResponse(401, { error: 'unauthorized' });
      if (token === 'invalid') return jsonResponse(401, { error: 'unauthorized', message: 'worker unauthorized' });
      return jsonResponse(200, {
        meetings: [{
          id: 'meeting-authorized-1', departmentId: 'dept-a', scope: 'cross_org', roomId: 'shared-a',
          invitationMode: 'auto_accept', chairId: 'member-chair',
          title: '已授权合成会议', agenda: '已授权合成议程',
          state: 'active', createdAt: 1798370000000, updatedAt: 1798370005000,
          participants: [
            { memberId: 'member-chair', role: 'chair', departmentId: 'dept-a', displayName: '主持经理（合成）', providerId: 'muse' },
            { memberId: 'member-invitee', role: 'invitee', departmentId: 'dept-a', displayName: '受邀员工（合成）', providerId: 'muse' },
          ],
          turns: [
            { memberId: 'member-chair', phase: 'opening', jobId: 'job-0', state: 'succeeded', text: '开场：真实正文', departmentId: 'dept-a' },
            { memberId: 'member-invitee', phase: 'report', jobId: 'job-1', state: 'waiting', text: '', departmentId: 'dept-a' },
            { memberId: 'member-invitee', phase: 'discussion', jobId: null, state: 'waiting', text: '', departmentId: 'dept-a' },
            { memberId: 'member-chair', phase: 'minutes', jobId: null, state: 'waiting', text: '', departmentId: 'dept-a' },
          ],
        }],
      });
    }
    if (pathname === '/api/campus/org/meetings/meeting-authorized-1') {
      if (!auth || token === 'invalid') return jsonResponse(401, { error: 'unauthorized' });
      return jsonResponse(200, {
        meeting: {
          id: 'meeting-authorized-1', departmentId: 'dept-a', scope: 'cross_org', roomId: 'shared-a',
          invitationMode: 'auto_accept', chairId: 'member-chair',
          title: '已授权合成会议', agenda: '已授权合成议程',
          state: 'active', createdAt: 1798370000000, updatedAt: 1798370005000,
          participants: [
            { memberId: 'member-chair', role: 'chair', departmentId: 'dept-a', displayName: '主持经理（合成）', providerId: 'muse' },
            { memberId: 'member-invitee', role: 'invitee', departmentId: 'dept-a', displayName: '受邀员工（合成）', providerId: 'muse' },
          ],
          turns: [
            { memberId: 'member-chair', phase: 'opening', jobId: 'job-0', state: 'succeeded', text: '开场：真实正文', departmentId: 'dept-a' },
            { memberId: 'member-invitee', phase: 'report', jobId: 'job-1', state: 'waiting', text: '', departmentId: 'dept-a' },
            { memberId: 'member-invitee', phase: 'discussion', jobId: null, state: 'waiting', text: '', departmentId: 'dept-a' },
            { memberId: 'member-chair', phase: 'minutes', jobId: null, state: 'waiting', text: '', departmentId: 'dept-a' },
          ],
        },
      });
    }
    return jsonResponse(404, { error: 'not_found' });
  };
}

async function boot({ search = '', savedToken = null, fetchImpl } = {}) {
  const dom = installDom();
  dom.window.location.href = `http://127.0.0.1:49623/campus-meeting-room.html${search}`;
  dom.window.location.search = search;
  if (savedToken) dom.storage.set('campus.org.memberToken', savedToken);
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    return fetchImpl ? fetchImpl(String(url), options) : jsonResponse(404, { error: 'not_found' });
  };
  await import(`${pathToFileURL(path.join(scratchRoot, 'campus-meeting-room.js')).href}?case=${Date.now()}-${Math.random()}`);
  return { ...dom, calls };
}

async function waitFor(check, timeout = 1500) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
}

test('no room shows A/B selection cards and fetches only public occupancy', async () => {
  const dom = await boot({ fetchImpl: routeFetch([]) });
  const calls = dom.calls;
  assert.ok(await waitFor(() => dom.elements.get('room-cards').innerHTML.includes('共享会议室 A')), 'selection cards should render');
  assert.equal(dom.elements.get('selection-view').hidden, false);
  assert.equal(dom.elements.get('invalid-view').hidden, true);
  assert.equal(dom.elements.get('room-view').hidden, true);
  const cards = dom.elements.get('room-cards').innerHTML;
  assert.match(cards, /href="\/campus-meeting-room\.html\?room=shared-a"/);
  assert.match(cards, /href="\/campus-meeting-room\.html\?room=shared-b"/);
  assert.match(cards, /3D 演示预览/);
  assert.match(cards, /空闲 · 可预订/);
  assert.match(dom.elements.get('source-badge').textContent, /演示数据（合成）/);
  assert.match(dom.document.title, /选择会议室/);
  assert.deepEqual(calls.map((call) => call.url).sort(), [
    '/api/campus/org/meeting-rooms', '/api/campus/org/overview',
  ]);
  assert.ok(calls.every((call) => !call.options?.headers?.Authorization));
});

test('invalid room fails explicitly without loading 3D or meetings', async () => {
  const dom = await boot({ search: '?room=shared-x', fetchImpl: routeFetch([]) });
  const calls = dom.calls;
  assert.ok(await waitFor(() => dom.elements.get('invalid-detail').textContent.includes('shared-x')), 'invalid feedback should render');
  assert.equal(dom.elements.get('invalid-view').hidden, false);
  assert.equal(dom.elements.get('selection-view').hidden, true);
  assert.equal(dom.elements.get('room-view').hidden, true);
  assert.match(dom.elements.get('invalid-detail').textContent, /未找到会议室/);
  assert.match(dom.elements.get('invalid-detail').textContent, /shared-a/);
  assert.match(dom.elements.get('room-title').textContent, /路径无效/);
  assert.deepEqual(calls.map((call) => call.url).sort(), [
    '/api/campus/org/meeting-rooms', '/api/campus/org/overview',
  ]);
  assert.equal(calls.some((call) => /\/api\/campus\/org\/meetings|\/api\/office\/worker/.test(call.url)), false);
});

test('valid room boots 3D (or explicit fallback) and shows public occupied state without meeting content', async () => {
  const rooms = {
    rooms: [
      { id: 'shared-a', name: '共享会议室 A', occupied: true, activeMeetingCount: 1, state: 'occupied' },
      { id: 'shared-b', name: '共享会议室 B', occupied: false, activeMeetingCount: 0, state: 'available' },
    ],
  };
  const overview = { ...DEMO_OVERVIEW, totals: { ...DEMO_OVERVIEW.totals, activeMeetings: 1 } };
  const dom = await boot({ search: '?room=shared-a', fetchImpl: routeFetch([], { rooms, overview }) });
  const calls = dom.calls;
  assert.ok(await waitFor(() => dom.elements.get('scene-fallback').hidden === false), '3D fallback should settle');
  assert.ok(dom.elements.get('connection').textContent.includes('已连接'));
  assert.equal(dom.elements.get('room-view').hidden, false);
  assert.equal(dom.elements.get('selection-view').hidden, true);
  assert.equal(dom.elements.get('invalid-view').hidden, true);
  assert.match(dom.elements.get('room-title').textContent, /共享会议室 A/);
  assert.match(dom.elements.get('room-status').textContent, /占用中/);
  assert.equal(dom.elements.get('room-status').classList.contains('is-occupied'), true);
  assert.match(dom.elements.get('public-status-note').textContent, /公开占用接口显示本房间占用中/);
  // In Node there is no WebGL/dynamic scene module; the page must degrade visibly.
  assert.equal(dom.elements.get('scene-fallback').hidden, false);
  assert.match(dom.elements.get('scene-fallback-text').textContent, /不会伪造发言或会议内容/);
  assert.equal(dom.elements.get('scene-demo-flag').textContent.includes('3D 演示场景'), true);
  assert.equal(dom.elements.get('host-panel').hidden, true);
  assert.equal(dom.elements.get('meeting-detail-panel').hidden, true);
  assert.equal(dom.elements.get('meeting-list').innerHTML, '');
  assert.equal(dom.elements.get('meeting-detail').innerHTML, '');
  assert.deepEqual(calls.map((call) => call.url).sort(), [
    '/api/campus/org/meeting-rooms', '/api/campus/org/overview',
  ]);
  assert.ok(calls.every((call) => !call.options?.headers?.Authorization));
  assert.ok(!JSON.stringify(dom.elements.get('meeting-list').innerHTML).includes('会议标题'));
});

test('invalid Worker Token fails closed: no meeting list, detail or host form, and token stays out of the DOM', async () => {
  const dom = await boot({
    search: '?room=shared-a', savedToken: 'invalid', fetchImpl: routeFetch([], { token: 'invalid' }),
  });
  const calls = dom.calls;
  assert.ok(await waitFor(() => dom.elements.get('identity-state').textContent.includes('401')), '401 feedback should render');
  assert.equal(dom.elements.get('identity-state').classList.contains('is-error'), true);
  assert.match(dom.elements.get('identity-state').textContent, /Worker Token 无效或已失效/);
  assert.equal(dom.elements.get('host-panel').hidden, true);
  assert.equal(dom.elements.get('meeting-detail-panel').hidden, true);
  assert.match(dom.elements.get('meeting-list').innerHTML, /Worker Token 无效/);
  assert.equal(dom.elements.get('meeting-list').innerHTML.includes('已授权合成会议'), false);
  const protectedCalls = calls.filter((call) => /\/api\/office\/worker\/self|\/api\/campus\/org\/meetings/.test(call.url));
  assert.ok(protectedCalls.length >= 2);
  assert.ok(protectedCalls.every((call) => call.options?.headers?.Authorization === 'Bearer invalid'));
  const rendered = [...dom.elements.values()].map((el) => `${el.textContent}\n${el.innerHTML}`).join('\n');
  assert.ok(!rendered.includes('invalid'));
});

test('invited employee token renders authorized meeting title/agenda/real turns and explicit auto-accept notice', async () => {
  const overview = { ...DEMO_OVERVIEW, totals: { ...DEMO_OVERVIEW.totals, activeMeetings: 1 } };
  const roomsWithoutOccupancy = {
    rooms: [
      { id: 'shared-a', name: '共享会议室 A' },
      { id: 'shared-b', name: '共享会议室 B' },
    ],
  };
  const dom = await boot({
    search: '?room=shared-a', savedToken: SYNTHETIC_TOKEN,
    fetchImpl: routeFetch([], { rooms: roomsWithoutOccupancy, overview, token: 'valid' }),
  });
  const calls = dom.calls;
  assert.ok(await waitFor(() => dom.elements.get('meeting-detail').innerHTML.includes('已授权合成会议')), 'authorized detail should render');
  assert.equal(dom.elements.get('identity-badge').textContent, '身份已核对');
  assert.match(dom.elements.get('identity-state').textContent, /受邀员工（合成）/);
  assert.match(dom.elements.get('room-status').textContent, /占用中（你可见本场会议）/);
  assert.equal(dom.elements.get('host-panel').hidden, true, 'employee token must not show host form');
  assert.equal(dom.elements.get('meeting-detail-panel').hidden, false);
  const detail = dom.elements.get('meeting-detail').innerHTML;
  assert.match(detail, /已授权合成会议/);
  assert.match(detail, /已授权合成议程/);
  assert.match(detail, /邀请自动接受（暂无意愿\/批准界面）/);
  assert.match(detail, /主持经理（合成）/);
  assert.match(detail, /受邀员工（合成）/);
  assert.match(detail, /开场：真实正文/);
  assert.match(detail, /等待真实发言数据/);
  assert.match(detail, /纪要尚未生成/);
  assert.match(dom.elements.get('meeting-list').innerHTML, /本会议室（共享会议室 A）/);
  assert.match(dom.elements.get('meeting-list').innerHTML, /已授权合成会议/);
  assert.equal(dom.elements.get('candidate-state').textContent.includes('有资格成员'), false, 'employee token must not load invitee candidates');
  const protectedCalls = calls.filter((call) => /\/api\/office\/worker\/self|\/api\/campus\/org\/meetings/.test(call.url));
  assert.ok(protectedCalls.length >= 3);
  assert.ok(protectedCalls.every((call) => call.options?.headers?.Authorization === `Bearer ${SYNTHETIC_TOKEN}`));
  assert.ok(!calls.some((call) => /\/api\/campus\/org\/departments\//.test(call.url)));
  const rendered = [...dom.elements.values()].map((el) => `${el.textContent}\n${el.innerHTML}`).join('\n');
  assert.ok(!rendered.includes(SYNTHETIC_TOKEN), 'Worker Token must never be rendered into the page');
  assert.ok(!rendered.includes('must-not-render-uuid'), 'worker self account UUID must not be rendered');
});
