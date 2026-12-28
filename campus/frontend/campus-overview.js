import { cameraMatrix, project, clamp, hitPerson, fitCameraDistance } from '/preview/office-geometry.js';
import { orgEscape as esc, orgMemberRoleLabel } from '/preview/office-org-view.js';
import {
  ALL_ZONE,
  DIRECT_ZONE,
  PUBLIC_ZONE,
  TALENT_ZONE,
  MEETING_ZONE,
  DIRECTORY_PAGE_LIMIT,
  MEMBER_STATUS_LEGEND,
  memberStatusInfo,
  loadCampusDirectory,
  fetchZoneMembers,
  buildCampusLayout,
  floorForZone,
  sceneLayoutForZone,
  parseCampusDeepLink,
  buildCampusDeepLink,
  resolveCampusZone,
  zoneForMember,
  findMemberByOfficeKey,
  findCampusMembers,
  officeRouteForMember,
  officeStudioHref,
  zoneCameraSpec,
} from './campus-overview-core.js';
import {
  CLOUD_STATUS,
  cloudAssistantView,
  cloudSourceLabel,
  cloudStatusLabel,
  normalizeCloudAssistantState,
} from './cloud-assistant-core.js';

const $ = id => document.getElementById(id);
const AUTO_REFRESH_MS = 20000;
const CHAT_POLL_MS = 2000;
const CHAT_POLL_MAX = 20;
const PANEL_PREFS_KEY = 'mcc.campusOverview.panels.v1';
const jobStateLabels = {
  queued: '排队中', leased: '已接单', running: '执行中', uncertain: '待核实',
  succeeded: '已完成', failed: '失败', cancelled: '已取消',
};
const jobStateTones = {
  queued: 'offline', leased: 'busy', running: 'busy', uncertain: 'uncertain',
  succeeded: 'online', failed: 'disabled', cancelled: 'offline',
};
const state = {
  directory: null,
  layout: null,
  zoneKey: ALL_ZONE,
  activeZone: null,
  selectedId: null,
  hoverId: null,
  loading: true,
  error: null,
  webglError: null,
  avatarError: false,
  notice: '',
  noticeKind: '',
  loadVersion: 0,
  viewVersion: 0,
  memberById: new Map(),
  memberByOfficeKey: new Map(),
  directoryGeneratedAt: null,
  zoneGeneratedAt: null,
  lastRefreshAt: null,
  lastRefreshError: '',
  autoRefresh: true,
  refreshTimer: null,
  nextRefreshAt: null,
  refreshInFlight: false,
  refreshController: null,
  panelView: 'summary',
  sidePanels: { nav: true, detail: true },
  finder: { open: false, query: '', activeIndex: 0 },
  jobDrafts: new Map(),
  chatDrafts: new Map(),
  operator: { token: '', verified: false, legacy: false, identity: null, checking: false, error: '' },
  taskSummaries: new Map(),
  chatStatuses: new Map(),
  chatPoll: null,
  cloudChats: new Map(),
  cloudAssistantByOfficeKey: new Map(),
  cloudAssistantVersions: new Map(),
  cloudAccountByOfficeKey: new Map(),
  cloudDetailMemberId: null,
  cloudRender: null,
};

const canvas = $('world');
const scene = $('scene');
const labels = $('labels');
const cloudLayer = $('cloud-layer') || null;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const narrowViewport = matchMedia('(max-width: 920px)');
const camera = { yaw: .55, pitch: .60, distance: 40, target: [0, 0, 0] };
let officeScene = null;
let animationTimer = null;
let cameraAutomatic = true;
let fitDistance = 40;
let projected = [];
let drag = null;
let memberLabels = new Map();
let cloudAnchors = new Map();
let regionLabels = new Map();
let floorHotspots = [];
let managerHotspots = [];

function newRequestId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* fall through */ }
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

function formatTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
  } catch {
    return '—';
  }
}

function setNotice(message = '', kind = '') {
  state.notice = message;
  state.noticeKind = kind;
  renderBanner();
}

function setBanner(message, kind = 'info') {
  const el = $('ov-banner');
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'ov-banner';
    return;
  }
  el.hidden = false;
  el.className = 'ov-banner' + (kind === 'demo' ? ' is-demo' : kind === 'warning' ? ' is-warning' : kind === 'error' ? ' is-error' : '');
  el.textContent = message;
}

function sourceInfo() {
  const source = state.directory?.source || {};
  const dataKind = ['demo', 'real'].includes(source.dataKind) ? source.dataKind : 'unconfigured';
  return { dataKind, connectors: Number(source.realMuseConnectors) || 0 };
}

function evidenceTime() {
  return state.zoneGeneratedAt || state.directoryGeneratedAt || state.directory?.generatedAt || null;
}

function renderBanner() {
  if (state.error) {
    setBanner(`总景加载失败：${state.error.message || state.error}`, 'error');
    return;
  }
  if (!state.directory) {
    setBanner('');
    return;
  }
  const { dataKind, connectors } = sourceInfo();
  const t = state.directory.totals;
  const evidence = `状态来源：组织目录 status/available 与任务状态（目录生成 ${formatTime(evidenceTime())}）。3D 人物动作仅作展示，不代表实时工作。`;
  const base = dataKind === 'demo'
    ? `本地演示数据：${t.members} 位成员均为合成 Muse，不代表真实账号。在岗 ${t.employees} 人；人才市场 ${t.talentPool} 位（应聘中，不按在岗员工计）。${evidence} 本页只读取最小组织投影、分页目录与最小任务摘要。`
    : dataKind === 'real'
      ? `真实来源声明（CAMPUS_ORG_SOURCE=real）。当前在线 Muse 连接器 ${connectors} 位；全部离线仍按真实来源显示。在岗 ${t.employees} 人；人才市场 ${t.talentPool} 位（应聘中，不按在岗员工计）。${evidence}`
      : `未声明数据来源：当前是本地隔离链路，可能是合成/演示数据。在岗 ${t.employees} 人；人才市场 ${t.talentPool} 位（应聘中，不按在岗员工计）。${evidence}`;
  const extra = [state.notice, state.avatarError ? '部分高细节角色模型加载失败；轻量标记与导航仍可用。' : ''].filter(Boolean).join(' ');
  const kind = state.noticeKind === 'error' ? 'error' : state.noticeKind === 'warning' ? 'warning' : dataKind === 'demo' ? 'demo' : 'info';
  setBanner(extra ? `${base} ${extra}` : base, kind);
}

function renderSource() {
  const badge = $('ov-source-badge');
  const subtitle = $('ov-subtitle');
  if (state.error) {
    badge.className = 'ov-badge is-unconfigured';
    badge.textContent = '加载失败';
    subtitle.textContent = '组织目录未加载';
    renderBanner();
    return;
  }
  if (!state.directory) {
    badge.className = 'ov-badge';
    badge.textContent = '连接中';
    subtitle.textContent = '正在读取全部成员与区域…';
    renderBanner();
    return;
  }
  const { dataKind } = sourceInfo();
  badge.className = 'ov-badge is-' + dataKind;
  badge.textContent = dataKind === 'demo' ? '演示数据（合成）'
    : dataKind === 'real' ? '真实来源声明' : '未声明来源';
  const t = state.directory.totals;
  subtitle.textContent = `${t.members} 位成员 · 在岗 ${t.employees} 人 · 人才市场 ${t.talentPool} 位（应聘中） · ${t.companies} 品牌 · ${t.departments} 部门 · ${state.directory.pages.total} 页目录`;
  renderBanner();
}

function updateAutoRefreshButton() {
  const button = $('ov-auto-toggle');
  if (!button) return;
  button.textContent = state.autoRefresh ? '暂停自动刷新' : '恢复自动刷新';
  button.setAttribute('aria-pressed', String(state.autoRefresh));
}

function renderUpdated() {
  const el = $('ov-updated');
  if (!el) return;
  if (!state.directory) {
    el.textContent = state.error ? '数据未加载' : '';
    return;
  }
  const parts = [];
  parts.push(`目录生成 ${formatTime(evidenceTime())}`);
  if (state.lastRefreshAt) parts.push(`本页刷新 ${formatTime(state.lastRefreshAt)}`);
  if (state.autoRefresh) {
    parts.push(`自动刷新 ${AUTO_REFRESH_MS / 1000}s`);
    if (state.nextRefreshAt) parts.push(`下次 ${formatTime(state.nextRefreshAt)}`);
  } else {
    parts.push('自动刷新已停止（无后台轮询）');
  }
  if (state.lastRefreshError) parts.push(`刷新失败：${state.lastRefreshError}`);
  el.textContent = parts.join(' · ');
}

function setLoadingProgress(progress) {
  const expected = Math.max(0, Number(progress.expected) || 0);
  const loaded = Math.max(0, Number(progress.loaded) || 0);
  const pct = expected > 0 ? Math.min(100, Math.round(loaded / expected * 100)) : 0;
  $('loading-bar').style.width = pct + '%';
  if (progress.phase === 'overview') {
    $('loading-text').textContent = '读取组织总览…';
    $('loading-detail').textContent = '组织总览只返回计数与部门摘要，随后逐页读取成员目录。';
  } else if (progress.phase === 'done') {
    $('loading-text').textContent = '目录读取完成';
    $('loading-detail').textContent = `已读取 ${loaded} / ${expected} 位成员 · 共 ${progress.pages} 页目录`;
  } else {
    $('loading-text').textContent = `加载 ${progress.label}…`;
    $('loading-detail').textContent = `已读取 ${loaded} / ${expected} 位成员 · 已请求 ${progress.pages} 页目录`;
  }
}

async function api(path, { method = 'GET', headers = {}, body, signal = null, timeout = 15000 } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  let requestSignal = signal;
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    const timeoutSignal = AbortSignal.timeout(timeout);
    if (signal && typeof AbortSignal.any === 'function') requestSignal = AbortSignal.any([signal, timeoutSignal]);
    else if (!signal) requestSignal = timeoutSignal;
  }
  const response = await fetch(path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: requestSignal,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* reported below */ }
  if (!response.ok) {
    const error = new Error(data?.message || data?.error || `请求失败 HTTP ${response.status}`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  if (!data || typeof data !== 'object') throw new Error(`接口返回空或非 JSON 响应（HTTP ${response.status}）`);
  return data;
}

function apiAuth(path, token, options = {}) {
  return api(path, { ...options, headers: { ...(options.headers || {}), Authorization: 'Bearer ' + token } });
}

function companyForMember(member) {
  if (!member?.companyId) return null;
  return (state.directory?.companies || []).find(company => company.id === member.companyId) || null;
}

function roleLabelFor(member) {
  if (member.inTalentPool) return '待聘（未分配，无经理权限）';
  const company = companyForMember(member);
  return orgMemberRoleLabel(member, {
    departmentId: member.departmentId ?? null,
    companyManagerId: company?.manager?.memberId ?? null,
  });
}

function statusInfoFor(member) {
  return memberStatusInfo(member);
}

function statusLabelFor(member) {
  return statusInfoFor(member).label;
}

function affiliationFor(member) {
  if (member.inTalentPool) return '人才市场（应聘中 / 待聘）';
  if (member.companyId) return `${member.companyName || companyForMember(member)?.name || '品牌公司'} / ${member.departmentName || '—'}`;
  return `集团直属 / ${member.departmentName || '—'}`;
}

function memberMeta(person) {
  if (person.inTalentPool) return '待聘 · 应聘中 · 非在岗';
  return `${roleLabelFor(person)} · ${statusInfoFor(person).label}`;
}

function memberContext(person) {
  if (person.inTalentPool) return '人才市场 · 应聘中（非在岗）';
  if (person.companyId) return `${person.companyName || '品牌公司'} / ${person.departmentName || '—'}`;
  return `集团直属 / ${person.departmentName || '—'}`;
}

function activeZone() {
  return state.activeZone || resolveCampusZone(state.layout, state.zoneKey) || resolveCampusZone(state.layout, ALL_ZONE);
}

function selectedMember() {
  return state.selectedId ? state.memberById.get(state.selectedId) || null : null;
}

function urlWithEmbedHash(url) {
  // Keep the desktop embed fragment (officeParentOrigin) intact across URL updates.
  const hash = String(location.hash || '').includes('officeParentOrigin=') ? location.hash : '';
  return url + hash;
}

function updateUrl({ replace = false } = {}) {
  const selected = selectedMember();
  const url = buildCampusDeepLink({
    zone: state.zoneKey,
    memberKey: selected?.officeKey || null,
    panel: selected ? state.panelView : 'summary',
  });
  const target = urlWithEmbedHash(url);
  if (location.pathname + location.search + String(location.hash || '') === target) return;
  if (replace) history.replaceState({}, '', target);
  else history.pushState({}, '', target);
}

// ---- Side panel preference + expand/collapse (never touches member data) ----

function readSidePanelPrefs() {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.getItem !== 'function') return null;
    const raw = storage.getItem(PANEL_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return { nav: parsed.nav !== false, detail: parsed.detail !== false };
  } catch {
    return null;
  }
}

function saveSidePanelPrefs() {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.setItem !== 'function') return;
    storage.setItem(PANEL_PREFS_KEY, JSON.stringify({
      nav: state.sidePanels.nav !== false,
      detail: state.sidePanels.detail !== false,
    }));
  } catch { /* local preference only */ }
}

function applySidePanelsDom() {
  const layout = $('ov-layout');
  const navPane = $('ov-nav-pane');
  const detailPane = $('ov-detail-pane');
  const navBtn = $('ov-toggle-nav');
  const detailBtn = $('ov-toggle-detail');
  const navOpen = state.sidePanels.nav !== false;
  const detailOpen = state.sidePanels.detail !== false;
  if (layout && layout.classList) {
    layout.classList.toggle('is-nav-collapsed', !navOpen);
    layout.classList.toggle('is-detail-collapsed', !detailOpen);
  }
  if (navPane) navPane.hidden = !navOpen;
  if (detailPane) detailPane.hidden = !detailOpen;
  if (navBtn) {
    navBtn.setAttribute('aria-expanded', String(navOpen));
    navBtn.textContent = navOpen ? '隐藏导航' : '显示导航';
    navBtn.title = navOpen ? '隐藏总景导航' : '显示总景导航';
  }
  if (detailBtn) {
    detailBtn.setAttribute('aria-expanded', String(detailOpen));
    detailBtn.textContent = detailOpen ? '隐藏成员面板' : '显示成员面板';
    detailBtn.title = detailOpen ? '隐藏成员操作面板与当前分区名单' : '显示成员操作面板与当前分区名单';
  }
}

function resizeSceneForLayout() {
  if (!state.layout) return;
  if (cameraAutomatic) fitCameraForZone(state.zoneKey);
  else draw();
}

function setSidePanel(which, open, { persist = true, resize = true } = {}) {
  if (which !== 'nav' && which !== 'detail') return false;
  const next = Boolean(open);
  if (state.sidePanels[which] === next) return false;
  state.sidePanels[which] = next;
  applySidePanelsDom();
  if (persist) saveSidePanelPrefs();
  if (resize) resizeSceneForLayout();
  return true;
}

function toggleSidePanel(which) {
  setSidePanel(which, !state.sidePanels[which]);
}

function ensureDetailPanelVisible() {
  if (state.sidePanels.detail !== false) return false;
  state.sidePanels.detail = true;
  applySidePanelsDom();
  saveSidePanelPrefs();
  return true;
}

function restoreSidePanelPrefs() {
  const prefs = readSidePanelPrefs();
  if (prefs) state.sidePanels = { nav: prefs.nav, detail: prefs.detail };
  applySidePanelsDom();
}

// ---- Whole-group studio finder (filters already-loaded directory only) ------

function finderMembers() {
  return findCampusMembers(state.directory, state.finder.query, { limit: 20 });
}

function renderFinderResults() {
  const resultsEl = $('ov-finder-results');
  const note = $('ov-finder-note');
  const input = $('ov-finder-input');
  if (!resultsEl) return;
  if (!state.directory) {
    resultsEl.innerHTML = '';
    if (note) note.textContent = state.error ? '目录未加载，暂时无法查找成员。' : '正在加载组织目录…';
    if (input) input.setAttribute('aria-expanded', String(state.finder.open));
    return;
  }
  const { total, items } = finderMembers();
  if (state.finder.activeIndex >= items.length) state.finder.activeIndex = Math.max(0, items.length - 1);
  if (state.finder.activeIndex < 0) state.finder.activeIndex = 0;
  resultsEl.innerHTML = items.map((person, index) => {
    const info = statusInfoFor(person);
    const active = index === state.finder.activeIndex;
    return `<button type="button" class="ov-finder-result${active ? ' is-active' : ''}${person.inTalentPool ? ' is-talent' : ''}" id="ov-finder-option-${index}" role="option" aria-selected="${active}" data-finder-member="${esc(person.id)}" data-office-key="${esc(person.officeKey || '')}">
      <strong>${esc(person.name)}</strong>
      <small>${esc(roleLabelFor(person))} · ${esc(memberContext(person))} · ${esc(info.label)}</small>
    </button>`;
  }).join('');
  if (note) {
    note.textContent = total
      ? `共 ${total} 位匹配${total > items.length ? `，显示前 ${items.length} 位，请继续输入缩小范围` : ''} · 回车打开成员面板，再点「进入 3D 工作室」`
      : '没有匹配的成员（仅在已加载目录内按姓名/显示名称过滤，包含待聘）';
  }
  if (input) {
    input.setAttribute('aria-expanded', String(state.finder.open));
    if (items.length) input.setAttribute('aria-activedescendant', `ov-finder-option-${state.finder.activeIndex}`);
    else input.removeAttribute('aria-activedescendant');
  }
}

function openFinder() {
  state.finder.open = true;
  const panel = $('ov-finder-panel');
  const toggle = $('ov-finder-toggle');
  if (panel) panel.hidden = false;
  if (toggle) toggle.setAttribute('aria-expanded', 'true');
  renderFinderResults();
  const input = $('ov-finder-input');
  if (input) {
    try { input.focus(); } catch { /* ignore */ }
  }
}

function closeFinder({ focusToggle = false } = {}) {
  state.finder.open = false;
  const panel = $('ov-finder-panel');
  const toggle = $('ov-finder-toggle');
  if (panel) panel.hidden = true;
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
  const input = $('ov-finder-input');
  if (input) input.setAttribute('aria-expanded', 'false');
  if (focusToggle && toggle) {
    try { toggle.focus(); } catch { /* ignore */ }
  }
}

function chooseFinderMember(memberId) {
  closeFinder();
  if (!state.memberById.has(memberId)) return;
  selectMember(memberId, { push: true });
}

function managerStudioHref(floor, person) {
  if (!floor || !person || !person.officeKey) return null;
  return officeStudioHref({
    officeKey: person.officeKey,
    zone: floor.zoneKey,
    memberKey: person.officeKey,
  }) || person.officeRoute || `/office/${encodeURIComponent(person.officeKey)}`;
}

// ---- Member drafts and authenticated operator ------------------------------

function jobDraft(officeKey) {
  let draft = state.jobDrafts.get(officeKey);
  if (!draft) {
    draft = { title: '', prompt: '', requestId: newRequestId(), lastSubmittedFingerprint: null, submitting: false, result: null };
    state.jobDrafts.set(officeKey, draft);
  }
  return draft;
}

function chatDraft(officeKey) {
  let draft = state.chatDrafts.get(officeKey);
  if (!draft) {
    draft = { content: '', requestId: newRequestId(), lastSubmittedFingerprint: null, submitting: false, result: null };
    state.chatDrafts.set(officeKey, draft);
  }
  return draft;
}

function jobFingerprint(draft, person) {
  return [person.memberId, person.effectiveDepartmentId || person.departmentId || '', draft.title.trim(), draft.prompt.trim()].join('\u0001');
}

function operatorToken() {
  return state.operator.token.trim();
}

function operatorStateText() {
  const op = state.operator;
  if (op.checking) return '正在验证…';
  if (op.error) return op.error;
  if (op.verified) {
    if (op.legacy) return '旧版后端未提供身份接口；提交时由服务端校验凭证';
    return '已验证：' + operatorLabel(op.identity);
  }
  return op.token.trim() ? '未验证（点击验证或在提交时验证）' : '未填写凭证';
}

function operatorLabel(identity) {
  if (!identity) return '未知';
  if (identity.kind === 'owner') return '园区所有者（owner，可跨部门派活）';
  const role = identity.role === 'manager' ? '经理/负责人' : '普通成员';
  const company = identity.isCompanyManager ? ' · 公司经理' : '';
  const managed = (identity.managedDepartments || []).map(d => d.name).join('、');
  return `${identity.displayName || '成员'} · ${role}${company} · 可管理部门：${managed || '无'}${identity.inTalentPool ? ' · 待聘' : ''}`;
}

function operatorScopeNote(person) {
  const identity = state.operator.identity;
  if (!state.operator.verified || state.operator.legacy || !identity || identity.kind === 'owner' || identity.canDispatchAll) return '';
  const dept = person.effectiveDepartmentId || person.departmentId || null;
  const managed = (identity.managedDepartments || []).some(item => item.id === dept);
  if (!identity.canDispatch || !managed) {
    return '当前操作者不在该成员当前部门的管理范围内；提交将由服务端拒绝，且不会创建任务。';
  }
  return '';
}

function resetOperatorVerification() {
  state.operator.verified = false;
  state.operator.legacy = false;
  state.operator.identity = null;
  state.operator.error = '';
}

async function verifyOperator({ silent = false } = {}) {
  const token = operatorToken();
  if (!token) {
    state.operator.verified = false;
    state.operator.legacy = false;
    state.operator.identity = null;
    state.operator.error = '请先填写操作者凭证（经理/负责人 Worker Token；owner 可填本地管理员令牌）';
    if (!silent) renderSelected();
    return false;
  }
  if (state.operator.checking) return false;
  state.operator.checking = true;
  state.operator.error = '';
  if (!silent) renderSelected();
  try {
    const identity = await apiAuth('/api/campus/org/operator', token, { timeout: 12000 });
    if (operatorToken() !== token) return false;
    state.operator.verified = true;
    state.operator.legacy = false;
    state.operator.identity = identity;
    state.operator.error = '';
    if (!silent) setNotice('操作者凭证已通过同源园区后端验证。', '');
    if (state.selectedId) {
      void refreshTaskSummary(state.selectedId, { silent: true });
      if (state.panelView === 'chat') void refreshChatStatus(state.selectedId, { silent: true });
      void refreshCloudAssistantForMember(state.selectedId, { silent: true });
    }
    return true;
  } catch (error) {
    if (operatorToken() !== token) return false;
    if (error.status === 404) {
      // Older running backend without the new minimal identity route: the
      // actual job POST still carries the credential and is enforced server-side.
      state.operator.verified = true;
      state.operator.legacy = true;
      state.operator.identity = null;
      state.operator.error = '';
      if (!silent) setNotice('当前后端未提供身份校验接口；提交时由服务端校验凭证。', 'warning');
      return true;
    }
    state.operator.verified = false;
    state.operator.legacy = false;
    state.operator.identity = null;
    state.operator.error = error.status === 401 ? '凭证未通过验证（401）'
      : error.status === 403 ? '该凭证没有组织操作权限（403）'
        : `验证失败：${error.message || error}`;
    return false;
  } finally {
    state.operator.checking = false;
    if (state.selectedId) renderSelected();
  }
}

async function ensureOperator() {
  if (state.operator.verified && !state.operator.checking) return true;
  return verifyOperator();
}

// ---- Navigation, roster and member operation panel -------------------------

function renderNav() {
  const summary = $('ov-nav-summary');
  const nav = $('ov-nav');
  if (!state.directory || !state.layout) {
    summary.textContent = state.error ? '目录未加载' : '加载中…';
    nav.innerHTML = state.error ? '<p class="ov-empty">组织目录不可用，未显示任何成员。</p>' : '';
    renderFloorNav();
    return;
  }
  const t = state.directory.totals;
  summary.innerHTML = `<strong>${t.members}</strong> 位成员 · 在岗 <strong>${t.employees}</strong> 人<br>
    <span class="talent-count">${t.talentPool} 位应聘中（非在岗）</span><br>
    ${t.companies} 品牌 · ${t.departments} 部门 · ${state.layout.floors?.length || 0} 层 · ${state.directory.pages.total} 页目录`;
  const zoneCount = key => state.layout.zones.get(key)?.memberIds.length ?? 0;
  const button = (key, label, { sub = false, talent = false, meeting = false } = {}) => {
    const active = state.zoneKey === key;
    const classes = ['ov-nav-btn', sub ? 'is-sub' : '', talent ? 'is-talent' : '', meeting ? 'is-meeting' : '', active ? 'is-active' : ''].filter(Boolean).join(' ');
    const count = meeting ? '导航' : `${zoneCount(key)} 人`;
    return `<button type="button" class="${classes}" data-zone="${esc(key)}" aria-pressed="${active}">
      <span class="nav-label">${esc(label)}</span><span class="nav-count">${esc(count)}</span></button>`;
  };
  const floorButton = floor => {
    const active = state.zoneKey === floor.zoneKey;
    const count = floor.kind === 'public' ? `${floor.memberCount} 位待聘` : `${floor.memberCount} 人`;
    return `<button type="button" class="ov-nav-btn ov-floor-row-btn${active ? ' is-active' : ''}" data-zone="${esc(floor.zoneKey)}" data-floor-id="${esc(floor.id)}" aria-pressed="${active}">
      <span class="nav-label">${esc(floor.code)} · ${esc(floor.name)}</span><span class="nav-count">${esc(count)}</span></button>`;
  };
  const parts = [];
  const floors = state.layout.floors || [];
  for (const floor of floors) {
    parts.push(`<div class="ov-nav-floor" data-floor-id="${esc(floor.id)}">`);
    parts.push(floorButton(floor));
    if (floor.kind === 'public') {
      parts.push(`<p class="ov-nav-floor-note">${esc(floor.subtitle || '')}</p>`);
      parts.push('<div class="ov-nav-floor-sub">');
      parts.push(button(TALENT_ZONE, '人才市场（待聘）', { sub: true, talent: true }));
      parts.push(button(MEETING_ZONE, '共享会议区', { sub: true, meeting: true }));
      parts.push('</div>');
      parts.push('<a class="ov-nav-floor-link" href="/campus-account-station.html">共享账号站入口 →</a>');
    } else {
      const manager = floor.managerRoom;
      if (!manager || manager.vacant) {
        parts.push(`<p class="ov-nav-manager is-vacant">${esc(manager?.title || '经理室')} · ${esc(manager?.note || '未指定（空置）')}</p>`);
      } else if (manager.kind === 'direct_coordination') {
        parts.push(`<div class="ov-nav-manager"><span>${esc(manager.title)} · ${esc(manager.subtitle || '现有部门负责人入口')}</span>${(manager.links || []).map(link => `<a href="${esc(managerStudioHref(floor, link))}" data-manager-office="${esc(link.officeKey)}">${esc(link.displayName)}${link.departmentName ? `（${esc(link.departmentName)}）` : ''} · 个人办公室 →</a>`).join('')}</div>`);
      } else {
        parts.push(`<div class="ov-nav-manager"><span>${esc(manager.title)}</span><a href="${esc(managerStudioHref(floor, manager))}" data-manager-office="${esc(manager.officeKey)}">${esc(manager.displayName)} · 个人办公室 →</a></div>`);
      }
      parts.push('<div class="ov-nav-floor-sub">');
      for (const department of floor.departments || []) {
        parts.push(button(`department:${department.id}`, department.name, { sub: true }));
      }
      parts.push('</div>');
    }
    parts.push('</div>');
  }
  nav.innerHTML = parts.join('');
  $('ov-nav-home').classList.toggle('is-active', state.zoneKey === ALL_ZONE);
  renderFloorNav();
}

function renderFloorNav() {
  const el = $('ov-floor-nav');
  if (!el) return;
  if (!state.directory || !state.layout?.floors?.length) {
    el.innerHTML = '';
    return;
  }
  const activeFloor = floorForZone(state.layout, state.zoneKey);
  const parts = [
    `<button type="button" class="ov-floor-btn${state.zoneKey === ALL_ZONE ? ' is-active' : ''}" data-zone="${ALL_ZONE}" aria-pressed="${state.zoneKey === ALL_ZONE}"><strong>总景</strong><span>全部 ${state.layout.floors.length} 层</span></button>`,
  ];
  for (const floor of state.layout.floors) {
    const active = Boolean(activeFloor && activeFloor.id === floor.id);
    const count = floor.kind === 'public' ? `${floor.memberCount} 位待聘` : `${floor.memberCount} 人`;
    parts.push(`<button type="button" class="ov-floor-btn${active ? ' is-active' : ''}" data-zone="${esc(floor.zoneKey)}" data-floor-id="${esc(floor.id)}" aria-pressed="${active}" title="${esc(floor.subtitle || floor.name)}"><strong>${esc(floor.code)}</strong><span>${esc(floor.name)}</span><em>${esc(count)}</em></button>`);
  }
  el.innerHTML = parts.join('');
}

function rosterMembers() {
  const zone = activeZone();
  if (!zone) return [];
  return zone.memberIds.map(id => state.memberById.get(id)).filter(Boolean);
}

function renderRoster() {
  const title = $('ov-roster-title');
  const count = $('ov-roster-count');
  const note = $('ov-roster-note');
  const roster = $('ov-roster');
  if (!state.directory || !state.layout) {
    title.textContent = '当前分区成员';
    count.textContent = '';
    note.textContent = '';
    roster.innerHTML = '';
    return;
  }
  const zone = activeZone();
  const members = rosterMembers();
  renderQuickRoster(zone, members);
  const floor = floorForZone(state.layout, state.zoneKey);
  title.textContent = floor ? `${floor.code} · ${zone.name}` : zone.name;
  count.textContent = zone.kind === 'public'
    ? `${floor?.memberCount ?? 0} 位待聘`
    : zone.kind === 'talent'
      ? `${members.length} 位应聘中`
      : zone.kind === 'meeting'
        ? '入口'
        : `${members.length} 人`;
  if (zone.kind === 'all') {
    note.textContent = `全部 ${members.length} 位成员：在岗 ${state.directory.totals.employees} 人，人才市场 ${state.directory.totals.talentPool} 位（应聘中，不按在岗员工计）。点击成员打开操作面板。`;
  } else if (zone.kind === 'public') {
    note.textContent = '1F 公共层：人才市场（待聘，非在岗）、共享会议区（shared-a / shared-b）与共享账号站入口；点击楼层导航进入品牌层或集团直属层。';
  } else if (zone.kind === 'company') {
    note.textContent = `${floor?.code || ''} 品牌公司层 · ${floor?.departments?.length ?? 0} 个部门 + 经理室 · ${members.length} 人。当前近景只突出本层成员与工位。`;
  } else if (zone.kind === 'department') {
    note.textContent = `${floor?.code || ''} ${zone.companyName || '集团直属'} / ${zone.name} · 当前部门 ${members.length} 人。当前近景只突出本部门成员与工位。`;
  } else if (zone.kind === 'direct') {
    note.textContent = `${floor?.code || ''} 集团直属层 · ${floor?.departments?.length ?? 0} 个部门 + 统筹办公室 · ${members.length} 人。当前近景只突出本层成员与工位。`;
  } else if (zone.kind === 'talent') {
    note.textContent = '应聘中 · 非在岗 · 未分配部门；不参与普通派单、借调或会议，也不具备经理权限。';
  } else if (zone.kind === 'meeting') {
    note.textContent = `共享会议区导航；当前进行中会议 ${Number(state.directory.overview?.totals?.activeMeetings) || 0} 场（按组织总览计数）。`;
  }
  if (zone.kind === 'meeting') {
    roster.innerHTML = `<div class="ov-empty ov-meeting-roster">
      <p>共享会议区总入口与两间会议室由独立页面提供：</p>
      <p><a class="ov-meeting-link" href="/campus-meeting-room.html">进入共享会议区</a></p>
      <div class="ov-meeting-room-links">
        <a href="/campus-meeting-room.html?room=shared-a">共享会议室 A</a>
        <a href="/campus-meeting-room.html?room=shared-b">共享会议室 B</a>
      </div>
    </div>`;
    return;
  }
  if (zone.kind === 'public') {
    const features = floor?.features || [];
    roster.innerHTML = `<div class="ov-public-links">${features.map(feature => feature.zoneKey
      ? `<button type="button" class="ov-nav-btn" data-roster-zone="${esc(feature.zoneKey)}"><span class="nav-label">${esc(feature.label)}</span><span class="nav-count">${esc(feature.detail || '')}</span></button>`
      : `<a class="ov-nav-btn" href="${esc(feature.href)}"><span class="nav-label">${esc(feature.label)}</span><span class="nav-count">${esc(feature.detail || '')}</span></a>`).join('')}</div>`;
    return;
  }
  if (!members.length) {
    roster.innerHTML = '<div class="ov-empty">当前分区没有成员。</div>';
    return;
  }
  roster.innerHTML = members.map(person => {
    const info = statusInfoFor(person);
    const classes = ['ov-roster-item', person.inTalentPool ? 'is-talent' : '', `is-status-${info.tone}`, state.selectedId === person.id ? 'is-selected' : ''].filter(Boolean).join(' ');
    return `<button type="button" class="${classes}" data-member-id="${esc(person.id)}" data-office-key="${esc(person.officeKey || '')}">
      <span class="ov-roster-line"><strong>${esc(person.name)}</strong><span class="status-pill is-${esc(info.tone)}">${esc(info.label)}</span></span>
      <small>${esc(roleLabelFor(person))}${zone.kind === 'all' ? ` · ${esc(memberContext(person))}` : ''}</small>
    </button>`;
  }).join('');
}

function renderQuickRoster(zone, members) {
  const host = $('ov-quick-roster');
  if (!host) return;
  if (!state.directory || !state.layout || zone.kind === 'public' || zone.kind === 'meeting' || !members.length) {
    host.innerHTML = '';
    host.hidden = true;
    return;
  }
  host.hidden = false;
  host.innerHTML = `<span class="ov-quick-label">${zone.kind === 'all' ? '全部名单' : '名单'}</span>${members.map(person => {
    const info = statusInfoFor(person);
    return `<button type="button" class="ov-quick-member${state.selectedId === person.id ? ' is-selected' : ''}" data-member-id="${esc(person.id)}" data-office-key="${esc(person.officeKey || '')}" title="${esc(person.name)} · ${esc(info.label)}"><span class="ov-quick-dot is-${esc(info.tone)}"></span>${esc(person.name)}</button>`;
  }).join('')}`;
}

function capturePanelFocus() {
  const active = document.activeElement;
  if (!active || !$('ov-selected').contains(active) || !active.id) return null;
  const hasSelection = typeof active.selectionStart === 'number' && typeof active.selectionEnd === 'number';
  return {
    id: active.id,
    start: hasSelection ? active.selectionStart : null,
    end: hasSelection ? active.selectionEnd : null,
  };
}

function restorePanelFocus(focus) {
  if (!focus) return;
  const el = document.getElementById(focus.id);
  if (!el) return;
  try { el.focus({ preventScroll: true }); } catch { try { el.focus(); } catch { /* ignore */ } }
  if (focus.start != null && typeof el.setSelectionRange === 'function') {
    try { el.setSelectionRange(focus.start, focus.end); } catch { /* ignore */ }
  }
}

function resultMarkup(result) {
  if (!result?.message) return '';
  const tone = ['success', 'warning', 'error'].includes(result.tone) ? result.tone : '';
  return `<div class="ov-result${tone ? ' is-' + tone : ''}" role="status">${esc(result.message)}</div>`;
}

function operatorBoxMarkup() {
  const op = state.operator;
  const stateClass = op.error ? 'ov-block' : op.verified ? 'ov-ok' : 'ov-hint';
  return `<div class="ov-operator">
    <label>操作者凭证（经理/负责人 Worker Token；owner 可填本地管理员令牌）
      <input id="ov-operator-token" type="password" autocomplete="off" spellcheck="false" placeholder="仅在需要时发送到同源园区后端验证" />
    </label>
    <div class="ov-operator-row">
      <button type="button" id="ov-operator-verify" ${op.checking ? 'disabled' : ''}>${op.checking ? '验证中…' : '验证身份'}</button>
      <span class="${stateClass}" data-operator-state>${esc(operatorStateText())}</span>
    </div>
    <p class="ov-hint">凭证只保存在本页内存，不写入 URL/日志，不传给第三方；页面不内置管理员令牌。普通操作优先使用经理或成员自己的 Worker Token，仅在需要时验证。</p>
  </div>`;
}

function renderTaskSummary(person) {
  if (!state.operator.verified) {
    return '<p class="ov-hint">验证操作者凭证后可读取该成员的最小任务摘要（仅状态与时间，不含任务标题、正文、结果或可见回复）。</p>';
  }
  const summary = state.taskSummaries.get(person.officeKey);
  const refreshButton = '<button type="button" class="ov-inline-btn" data-refresh-tasks>刷新进度</button>';
  if (!summary) return `<p class="ov-hint">尚未读取任务摘要。 ${refreshButton}</p>`;
  if (summary.loading) return '<p class="ov-hint">正在读取最小任务摘要…</p>';
  if (summary.error) return `<div class="ov-warn">${esc(summary.error)} ${refreshButton}</div>`;
  if (!summary.jobs.length) return `<p class="ov-hint">暂无任务摘要（只显示以该成员为实际目标或已领取的任务状态）。 ${refreshButton}</p>`;
  const items = summary.jobs.map(job => {
    const label = jobStateLabels[job.state] || job.state || '未知';
    const tone = jobStateTones[job.state] || 'offline';
    const shortId = String(job.jobId || '').slice(0, 8);
    const updated = job.updatedAt ? `更新 ${formatTime(job.updatedAt)}` : '更新时间未知';
    const progress = job.progressAt ? ` · 最近进展 ${formatTime(job.progressAt)}` : '';
    return `<div class="ov-task-item">
      <span class="status-pill is-${tone}">${esc(label)}</span>
      <span>任务摘要 #${esc(shortId)}${job.isMeeting ? ' · 会议轮次' : ''}</span>
      <small>${esc(updated)}${esc(progress)} · 仅状态与时间，不显示任务正文/结果</small>
    </div>`;
  }).join('');
  return `<div class="ov-task-list">${items}</div>
    <p class="ov-hint">摘要生成 ${esc(formatTime(summary.generatedAt))} · 本页读取 ${esc(formatTime(summary.fetchedAt))} ${refreshButton}</p>`;
}

function jobBlockedReason(person, info) {
  if (person.inTalentPool) return '待聘（非在岗）：不能派活。请先由 owner 或经理雇佣到部门后再派发任务。';
  if (person.enabled === false || info.key === 'disabled') return '成员已停用：不能派活。';
  if ((person.capabilities && person.capabilities.execute === false) || (person.providerId && person.providerId !== 'muse')) {
    return '该成员的提供者不支持云端执行，不能派活。';
  }
  if (!(person.effectiveDepartmentId || person.departmentId)) return '成员缺少当前部门，不能派活。';
  return '';
}

function renderJobSection(person, info) {
  const draft = jobDraft(person.officeKey);
  const deptId = person.effectiveDepartmentId || person.departmentId || null;
  const blocked = jobBlockedReason(person, info);
  const scopeNote = operatorScopeNote(person);
  return `<div class="ov-section">
    <h3>派活给 ${esc(person.name)}</h3>
    <p class="ov-hint">实际目标：<code>${esc(person.officeKey)}</code> · 当前部门 <code>${esc(deptId || '—')}</code> · 状态：${esc(info.label)}。提交到 <code>POST /api/campus/org/jobs</code>，复用经理/公司负责人/直属部门/owner 权限与现有任务状态。</p>
    ${blocked ? `<div class="ov-block">${esc(blocked)}</div>` : ''}
    ${operatorBoxMarkup()}
    ${scopeNote ? `<div class="ov-warn">${esc(scopeNote)}</div>` : ''}
    <form id="ov-job-form" class="ov-form" data-target-member-id="${esc(person.memberId)}" data-target-office-key="${esc(person.officeKey)}" data-target-dept-id="${esc(deptId || '')}">
      <label>任务标题（最多 120 字）
        <input id="ov-job-title" name="title" type="text" maxlength="120" autocomplete="off" value="${esc(draft.title)}" ${blocked ? 'disabled' : ''} placeholder="给该成员的任务标题" />
      </label>
      <label>任务说明（最多 20000 字；仅发送到同源园区后端，不在详情或摘要中回显）
        <textarea id="ov-job-prompt" name="prompt" maxlength="20000" ${blocked ? 'disabled' : ''} placeholder="描述要完成的交付与验收标准">${esc(draft.prompt)}</textarea>
      </label>
      <div class="ov-form-row">
        <button type="submit" class="ov-primary" id="ov-job-submit" ${blocked || draft.submitting ? 'disabled' : ''}>${draft.submitting ? '提交中…' : '提交派活'}</button>
        <button type="button" class="ov-secondary" data-refresh-tasks>刷新任务进度</button>
        <span class="ov-hint">同一请求编号自动防重复；网络失败重试不会重复新建。</span>
      </div>
    </form>
    ${resultMarkup(draft.result)}
    <h3>任务进度（最小摘要）</h3>
    ${renderTaskSummary(person)}
  </div>`;
}

function chatReasonText(reason, person) {
  if (reason === 'bridge_offline') return '本机桌面端尚未绑定该成员，或对话桥未运行。';
  if (reason === 'target_disabled') return '该成员已停用，不能发起对话。';
  if (reason === 'self_target') return '不能给自己发单聊。';
  if (reason === 'unsupported_provider') return '该成员提供者暂不支持园区对话桥（当前仅支持 Muse 桌面单聊）。';
  return `当前不可发送${person ? `（${person.name}）` : ''}。`;
}

/** Only an explicit desktop origin from the fragment is accepted as postMessage target. */
function officeParentOrigin() {
  try {
    const raw = new URLSearchParams(String(location.hash || '').replace(/^#/, '')).get('officeParentOrigin');
    if (!raw) return null;
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== '/' && url.pathname !== '') return null;
    if (url.origin === 'null') return null;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function embeddedParentOrigin() {
  try {
    if (!window.parent || window.parent === window) return null;
  } catch {
    return null;
  }
  return officeParentOrigin();
}

function electronDesktop() {
  try {
    const api = window.campusDesktop;
    if (api && api.isDesktop === true) return api;
  } catch { /* ignore */ }
  return null;
}

// ---- Read-only workstation cloud assistant messages -----------------------
//
// The message text is read from the Electron main process over the trusted
// preload IPC bridge (account UUID validated there). It is never fetched from
// the campus HTTP API. Each office key keeps its own state so switching floors,
// departments, members or accounts cannot show another account's message.

function cloudAssistantState(person) {
  if (!person) return null;
  const stored = state.cloudAssistantByOfficeKey.get(person.officeKey);
  if (stored) return stored;
  if (person.accountLinked === false || (person.providerId && person.providerId !== 'muse')) {
    return { status: CLOUD_STATUS.UNBOUND, reason: 'unbound', message: null, loading: false };
  }
  return { status: CLOUD_STATUS.NOT_SYNCED, reason: 'never_synced', message: null, loading: false };
}

function cloudAssistantFor(person) {
  return cloudAssistantView(person, cloudAssistantState(person));
}

function setCloudAssistantState(officeKey, nextState) {
  if (!officeKey) return;
  const normalized = normalizeCloudAssistantState(nextState);
  state.cloudAssistantByOfficeKey.set(officeKey, normalized);
  const detailPerson = state.cloudDetailMemberId ? state.memberById.get(state.cloudDetailMemberId) : null;
  if (detailPerson?.officeKey === officeKey) renderCloudDetail();
  const selected = selectedMember();
  if (selected?.officeKey === officeKey) renderSelected({ preserveFocus: true });
  if (state.layout) draw();
}

function bumpCloudAssistantVersion(officeKey) {
  const next = (state.cloudAssistantVersions.get(officeKey) || 0) + 1;
  state.cloudAssistantVersions.set(officeKey, next);
  return next;
}

function cloudAssistantVersion(officeKey) {
  return state.cloudAssistantVersions.get(officeKey) || 0;
}

function cloudAccountUuidFromBinding(binding, person) {
  if (!binding || typeof binding !== 'object') return null;
  if (String(binding.providerId || '') !== 'muse') return null;
  if (binding.memberId && person?.memberId && binding.memberId !== person.memberId) return null;
  if (binding.officeKey && person?.officeKey && binding.officeKey !== person.officeKey) return null;
  const raw = String(binding.accountUuid || '').trim().toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw) ? raw : null;
}

async function resolveCloudAccountUuid(person) {
  if (!person) return { ok: false, reason: 'no_member' };
  if (person.accountLinked === false) return { ok: false, reason: 'unbound' };
  if (person.providerId && person.providerId !== 'muse') return { ok: false, reason: 'unbound' };
  if (!(await ensureOperator())) return { ok: false, reason: 'operator_required' };
  const token = operatorToken();
  try {
    const binding = await apiAuth(
      `/api/campus/org/offices/${encodeURIComponent(person.officeKey)}/account-binding`,
      token,
      { timeout: 12000 },
    );
    if (operatorToken() !== token) return { ok: false, reason: 'operator_required' };
    const accountUuid = cloudAccountUuidFromBinding(binding, person);
    if (!accountUuid) return { ok: false, reason: 'unbound' };
    state.cloudAccountByOfficeKey.set(person.officeKey, accountUuid);
    return { ok: true, accountUuid };
  } catch (error) {
    if (error?.name === 'AbortError') return { ok: false, reason: 'aborted' };
    if (error?.status === 401 || error?.status === 403) {
      if (error.status === 401) resetOperatorVerification();
      return { ok: false, reason: 'operator_required' };
    }
    return { ok: false, reason: 'binding_failed' };
  }
}

async function refreshCloudAssistantForMember(memberId, { silent = false, force = false } = {}) {
  const person = state.memberById.get(memberId);
  if (!person) return null;
  const officeKey = person.officeKey;
  if (person.accountLinked === false || (person.providerId && person.providerId !== 'muse')) {
    const unbound = { status: CLOUD_STATUS.UNBOUND, reason: 'unbound', message: null, loading: false };
    state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState(unbound));
    if (state.layout) draw();
    return cloudAssistantFor(person);
  }
  const desktop = electronDesktop();
  if (!desktop || typeof desktop.getCloudAssistant !== 'function') {
    const offline = { status: CLOUD_STATUS.NOT_SYNCED, reason: 'desktop_required', message: null, loading: false };
    state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState(offline));
    if (state.layout) draw();
    return cloudAssistantFor(person);
  }
  const current = state.cloudAssistantByOfficeKey.get(officeKey);
  if (!force && current?.loading) return cloudAssistantFor(person);
  const version = bumpCloudAssistantVersion(officeKey);
  const loading = { ...(current || {}), loading: true };
  state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState(loading));
  if (!silent) {
    const selected = selectedMember();
    if (selected?.officeKey === officeKey) renderSelected({ preserveFocus: true });
    if (state.cloudDetailMemberId && state.memberById.get(state.cloudDetailMemberId)?.officeKey === officeKey) renderCloudDetail();
  }
  if (state.layout) draw();
  try {
    const binding = await resolveCloudAccountUuid(person);
    if (cloudAssistantVersion(officeKey) !== version) return cloudAssistantFor(person);
    if (!binding.ok) {
      if (binding.reason === 'unbound') {
        state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
          status: CLOUD_STATUS.UNBOUND, reason: 'unbound', message: null, loading: false,
        }));
      } else {
        state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
          status: CLOUD_STATUS.NOT_SYNCED, reason: binding.reason || 'binding_failed', message: null, loading: false,
        }));
      }
    } else {
      const result = await desktop.getCloudAssistant({ providerId: 'muse', accountUuid: binding.accountUuid });
      if (cloudAssistantVersion(officeKey) !== version) return cloudAssistantFor(person);
      if (result?.ok && result.state) {
        state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState(result.state));
      } else {
        state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
          status: CLOUD_STATUS.NOT_SYNCED, reason: result?.reason || 'ipc_failed', message: null, loading: false,
        }));
      }
    }
  } catch (error) {
    if (cloudAssistantVersion(officeKey) !== version) return cloudAssistantFor(person);
    state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
      status: CLOUD_STATUS.NOT_SYNCED, reason: error?.status === 401 ? 'operator_required' : 'ipc_failed', message: null, loading: false,
    }));
  }
  const selected = selectedMember();
  if (selected?.officeKey === officeKey) renderSelected({ preserveFocus: true });
  if (state.cloudDetailMemberId && state.memberById.get(state.cloudDetailMemberId)?.officeKey === officeKey) renderCloudDetail();
  if (state.layout) draw();
  return cloudAssistantFor(person);
}

async function syncCloudAssistantForMember(memberId) {
  const person = state.memberById.get(memberId);
  if (!person) return null;
  const officeKey = person.officeKey;
  if (person.accountLinked === false || (person.providerId && person.providerId !== 'muse')) {
    setNotice('该成员尚未绑定 Muse 账号，无法同步助手消息。', 'warning');
    return cloudAssistantFor(person);
  }
  const desktop = electronDesktop();
  if (!desktop || typeof desktop.syncCloudAssistant !== 'function') {
    setNotice('需在 Muse Creative Campus 桌面端中同步该账号的助手消息。', 'warning');
    return cloudAssistantFor(person);
  }
  if (!(await ensureOperator())) {
    setNotice(state.operator.error || '操作者凭证未通过验证，未同步助手消息。', 'warning');
    return cloudAssistantFor(person);
  }
  const version = bumpCloudAssistantVersion(officeKey);
  state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
    ...(state.cloudAssistantByOfficeKey.get(officeKey) || {}), loading: true,
  }));
  if (selectedMember()?.officeKey === officeKey) renderSelected({ preserveFocus: true });
  if (state.cloudDetailMemberId && state.memberById.get(state.cloudDetailMemberId)?.officeKey === officeKey) renderCloudDetail();
  if (state.layout) draw();
  try {
    const binding = await resolveCloudAccountUuid(person);
    if (cloudAssistantVersion(officeKey) !== version) return cloudAssistantFor(person);
    if (!binding.ok) {
      const reason = binding.reason === 'unbound' ? 'unbound' : (binding.reason || 'binding_failed');
      state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
        status: reason === 'unbound' ? CLOUD_STATUS.UNBOUND : CLOUD_STATUS.NOT_SYNCED,
        reason,
        message: null,
        loading: false,
      }));
      setNotice(reason === 'unbound' ? '该成员尚未绑定 Muse 账号。' : '未能读取该成员的账号绑定，未同步助手消息。', 'warning');
    } else {
      const result = await desktop.syncCloudAssistant({ providerId: 'muse', accountUuid: binding.accountUuid });
      if (cloudAssistantVersion(officeKey) !== version) return cloudAssistantFor(person);
      if (result?.state) {
        state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState(result.state));
      } else {
        state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
          status: CLOUD_STATUS.NOT_SYNCED,
          reason: result?.reason || 'sync_failed',
          message: null,
          loading: false,
        }));
      }
      if (!result?.ok) {
        setNotice(result?.error || '未能读取该账号页面上的可见助手消息；未伪造消息。', 'warning');
      } else if (state.cloudAssistantByOfficeKey.get(officeKey)?.status === CLOUD_STATUS.LOGIN_REQUIRED) {
        setNotice('该账号页面当前需要登录，尚未读取到助手消息。', 'warning');
      } else if (state.cloudAssistantByOfficeKey.get(officeKey)?.status === CLOUD_STATUS.READY) {
        setNotice('已同步最近一条可见助手消息（只读）。', '');
      }
    }
  } catch (error) {
    if (cloudAssistantVersion(officeKey) !== version) return cloudAssistantFor(person);
    state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState({
      status: CLOUD_STATUS.NOT_SYNCED, reason: 'sync_failed', message: null, loading: false,
    }));
    setNotice('同步助手消息失败；未伪造消息。', 'warning');
  }
  if (selectedMember()?.officeKey === officeKey) renderSelected({ preserveFocus: true });
  if (state.cloudDetailMemberId && state.memberById.get(state.cloudDetailMemberId)?.officeKey === officeKey) renderCloudDetail();
  if (state.layout) draw();
  return cloudAssistantFor(person);
}

function openCloudDetailForMember(memberId) {
  const person = state.memberById.get(memberId);
  if (!person) return;
  if (state.selectedId !== memberId) {
    selectMember(memberId, { push: true });
  }
  state.cloudDetailMemberId = memberId;
  renderCloudDetail();
  void refreshCloudAssistantForMember(memberId, { silent: true });
  try { $('cloud-detail')?.querySelector?.('[data-close-cloud-detail]')?.focus?.(); } catch { /* ignore */ }
}

function closeCloudDetail() {
  if (!state.cloudDetailMemberId) return;
  state.cloudDetailMemberId = null;
  renderCloudDetail();
}

function renderCloudDetail() {
  const modal = $('cloud-detail');
  if (!modal) return;
  const person = state.cloudDetailMemberId ? state.memberById.get(state.cloudDetailMemberId) : null;
  if (!person) {
    modal.hidden = true;
    modal.innerHTML = '';
    return;
  }
  const view = cloudAssistantFor(person);
  const desktop = Boolean(electronDesktop()?.syncCloudAssistant);
  const canSync = desktop && person.providerId === 'muse' && person.accountLinked !== false;
  const statusTone = view.status === CLOUD_STATUS.READY ? 'ready' : view.status;
  modal.hidden = false;
  modal.innerHTML = `<div class="ov-cloud-dialog" role="document">
    <div class="ov-cloud-dialog-head">
      <div>
        <span class="ov-cloud-kicker">工位云朵 · 园区内只读查看</span>
        <h2>${esc(person.name)}</h2>
      </div>
      <button type="button" class="ov-cloud-close" data-close-cloud-detail aria-label="关闭全文与来源">×</button>
    </div>
    <div class="ov-cloud-status is-${esc(statusTone)}">${esc(view.statusLabel)}</div>
    <div id="cloud-detail-body" class="ov-cloud-fulltext"></div>
    <div class="ov-cloud-meta">
      <div>来源：<strong id="cloud-detail-source"></strong></div>
      <div id="cloud-detail-synced-row">同步时间：<span id="cloud-detail-synced"></span></div>
      <div id="cloud-detail-message-time-row">消息时间：<span id="cloud-detail-message-at"></span></div>
      <div id="cloud-detail-detail" class="ov-muted"></div>
    </div>
    <div class="ov-cloud-actions">
      <button type="button" class="ov-primary" data-sync-cloud-assistant ${canSync ? '' : 'disabled'}>${desktop ? '同步最近助手消息' : '需在桌面端同步'}</button>
      <button type="button" class="ov-secondary" data-close-cloud-detail>关闭</button>
    </div>
    <p class="ov-hint">点击同步时会在该账号自己的会话中短暂打开隐藏只读视图，读取已登录页面中可见的助手消息，完成后立即销毁；不会弹出可见云端窗口，不发送、不点击、不调用私有接口、不读取凭据。未登录会提示去登录。园区任务回执是独立来源，不会被标成云端聊天。</p>
  </div>`;
  const body = $('cloud-detail-body');
  if (body) body.textContent = view.isMessage ? view.message.text : view.detail;
  const sourceEl = $('cloud-detail-source');
  if (sourceEl) sourceEl.textContent = view.isMessage ? view.sourceLabel : '无消息';
  const syncedRow = $('cloud-detail-synced-row');
  const syncedEl = $('cloud-detail-synced');
  if (syncedEl) syncedEl.textContent = view.isMessage ? formatTime(view.message.syncedAt) : '—';
  if (syncedRow) syncedRow.hidden = !view.isMessage;
  const messageTimeRow = $('cloud-detail-message-time-row');
  const messageAtEl = $('cloud-detail-message-at');
  if (messageAtEl) messageAtEl.textContent = view.isMessage && view.message.messageAt ? formatTime(view.message.messageAt) : '页面未提供';
  if (messageTimeRow) messageTimeRow.hidden = !view.isMessage;
  const detailEl = $('cloud-detail-detail');
  if (detailEl) detailEl.textContent = view.detail || '';
}

function renderCloudAssistantSection(person) {
  const view = cloudAssistantFor(person);
  const desktop = Boolean(electronDesktop()?.syncCloudAssistant);
  const canSync = desktop && person.providerId === 'muse' && person.accountLinked !== false;
  const sourceLine = view.isMessage
    ? `来源：${esc(view.sourceLabel)} · 同步时间：${esc(formatTime(view.message.syncedAt))}${view.message.messageAt ? ` · 消息时间：${esc(formatTime(view.message.messageAt))}` : ''}`
    : '';
  const loginNote = view.isMessage && view.loginRequired
    ? '<div class="ov-warn">该账号页面当前需要登录；以上为上次实际同步的消息。</div>'
    : '';
  return `<div class="ov-section ov-cloud-assistant">
    <h3>工位云朵 · 最近助手消息</h3>
    <div class="ov-cloud-summary is-${esc(view.status)}">
      <span class="ov-cloud-badge">${esc(view.statusLabel)}</span>
      ${view.isMessage ? `<p class="ov-cloud-preview">${esc(view.preview)}</p>` : `<p class="ov-hint">${esc(view.detail)}</p>`}
      ${loginNote}
      ${sourceLine ? `<p class="ov-hint">${sourceLine}</p>` : ''}
    </div>
    <div class="ov-form-row">
      <button type="button" class="ov-secondary" data-open-cloud-detail ${person.accountLinked === false ? 'disabled' : ''}>查看全文 / 来源 / 时间</button>
      <button type="button" class="ov-secondary" data-sync-cloud-assistant ${canSync ? '' : 'disabled'}>${desktop ? '同步最近助手消息' : '需在桌面端同步'}</button>
    </div>
    <p class="ov-hint">点击同步会在该账号自己的会话中短暂打开隐藏只读视图，读取已登录页面中可见的助手消息，完成后立即销毁；不会弹出可见云端窗口，不发送、不点击、不读取凭据。未登录会提示去登录。园区任务回执若作为来源会单独标注，绝不冒充云端聊天。</p>
  </div>`;
}

function hasCloudBubbleFor(person) {
  if (!person) return false;
  const zone = activeZone();
  return Boolean(focusedEmployeeZone(zone) && !person.inTalentPool && person.id === state.selectedId);
}

function clearCloudLayer() {
  cloudAnchors = new Map();
  state.cloudRender = null;
  try { cloudLayer?.replaceChildren(); } catch { /* ignore */ }
}

function initCloudLayer() {
  clearCloudLayer();
  if (!cloudLayer || !state.layout) return;
  for (const person of state.layout.people) {
    if (person.inTalentPool) continue;
    const anchor = document.createElement('div');
    anchor.className = 'work-cloud-anchor';
    anchor.dataset.memberId = person.id;
    anchor.dataset.officeKey = person.officeKey || '';
    anchor.hidden = true;
    const bubble = document.createElement('button');
    bubble.type = 'button';
    bubble.className = 'cloud-bubble';
    bubble.dataset.cloudBubbleMemberId = person.id;
    bubble.hidden = true;
    const bubbleText = document.createElement('span');
    bubbleText.className = 'cloud-bubble-text';
    bubble.append(bubbleText);
    anchor.append(bubble);
    cloudLayer.append(anchor);
    cloudAnchors.set(person.id, { anchor, bubble, bubbleText, person });
  }
}

function drawCloudLayer(matrix, width, height, visibleLayout) {
  const focused = focusedEmployeeZone(activeZone());
  const visibleIds = new Set(visibleLayout.people.map(person => person.id));
  // Only the currently selected member shows a cloud bubble. Unselected
  // workstations and the all-campus overview never stack persistent icons.
  const snapshot = { focused, visibleIcons: 0, visibleBubbles: 0, bubble: null };
  for (const [id, entry] of cloudAnchors) {
    const person = entry.person;
    const selected = person.id === state.selectedId;
    if (!focused || !visibleIds.has(id) || person.inTalentPool || !selected) {
      entry.anchor.hidden = true;
      entry.bubble.hidden = true;
      continue;
    }
    const ax = person.avatarX ?? person.x;
    const az = person.avatarZ ?? person.z;
    const tail = project(matrix, [ax, 1.95, az], width, height);
    if (!tail) {
      entry.anchor.hidden = true;
      entry.bubble.hidden = true;
      continue;
    }
    entry.anchor.hidden = false;
    entry.anchor.style.left = tail.x + 'px';
    entry.anchor.style.top = tail.y + 'px';
    const view = cloudAssistantFor(person);
    entry.bubble.hidden = false;
    entry.bubble.className = `cloud-bubble is-${view.status}`;
    entry.bubble.dataset.status = view.status;
    entry.bubble.dataset.source = view.source || '';
    entry.bubbleText.textContent = view.preview;
    entry.bubble.title = view.isMessage ? `${view.statusLabel} · 点击在园区读全文、来源与时间` : `${view.statusLabel} · 点击查看详情`;
    entry.bubble.setAttribute('aria-label', `${person.name}，${view.statusLabel}${view.isMessage ? '，点击读全文、来源与时间' : '，点击查看详情'}`);
    snapshot.visibleBubbles += 1;
    const avatar = project(matrix, [ax, 1.85, az], width, height);
    snapshot.bubble = {
      memberId: person.id,
      officeKey: person.officeKey,
      status: view.status,
      source: view.source || null,
      textLength: view.isMessage ? view.message.text.length : 0,
      tail: { x: tail.x, y: tail.y },
      avatar: avatar ? { x: avatar.x, y: avatar.y } : null,
    };
  }
  state.cloudRender = snapshot;
  return snapshot;
}

function cloudChatState(officeKey) {
  if (!state.cloudChats.has(officeKey)) state.cloudChats.set(officeKey, { loading: false, result: null });
  return state.cloudChats.get(officeKey);
}

function renderCloudChatSection(person) {
  const entry = cloudChatState(person.officeKey);
  const embedded = Boolean(embeddedParentOrigin());
  const desktop = Boolean(electronDesktop());
  const isMuse = !person.providerId || person.providerId === 'muse';
  const guidance = desktop
    ? '当前在 Muse Creative Campus 桌面端（Chromium 内核）内：点击后会打开该成员绑定的 Muse 账号自己的云端对话页窗口（muse.ai，独立会话）。本机还没有该账号时会提示到「账号管理」新增并登录。'
    : embedded
      ? '当前页面已嵌入 Muse Creative Campus 桌面端：验证操作者凭证后点击，会在桌面端切换到该成员绑定的 Muse 账号并打开它的云端对话页（muse.ai）。'
      : '当前页面不在桌面端中：独立浏览器不能直接打开桌面端账号窗口。可在桌面端主窗口（3D 园区）里点击，或为该成员启动「Muse 执行端」后通过桌面桥请求打开。';
  return `<div class="ov-section ov-cloud-chat">
    <h3>云端 Muse 对话页</h3>
    <p class="ov-hint">对话在 Muse 自己的云端页面里进行，不是在园区里直接给它发命令。点击后只切换到该成员绑定的 Muse 账号并打开它的云端对话页。</p>
    ${isMuse ? '' : `<div class="ov-block">该成员的提供者为 ${esc(person.providerId)}，当前只支持打开 Muse 账号的云端对话页。</div>`}
    <div class="ov-form-row">
      <button type="button" class="ov-primary" data-open-cloud-chat ${entry.loading || !isMuse ? 'disabled' : ''}>${entry.loading ? '正在请求打开…' : '打开云端 Muse 对话页'}</button>
      <span class="ov-hint">${esc(guidance)}</span>
    </div>
    ${resultMarkup(entry.result)}
  </div>`;
}

function renderChatSection(person, info) {
  const draft = chatDraft(person.officeKey);
  const entry = state.chatStatuses.get(person.officeKey);
  let bridgeBlock = '';
  if (!state.operator.verified) {
    bridgeBlock = '<p class="ov-hint">验证操作者凭证后可检测该成员的桌面对话桥。未验证前不会发送凭证，也不会登记请求。</p>';
  } else if (!entry || entry.loading) {
    bridgeBlock = '<p class="ov-hint">正在检测桌面对话桥…</p>';
  } else if (entry.error) {
    bridgeBlock = `<div class="ov-warn">${esc(entry.error)} <button type="button" class="ov-inline-btn" data-chat-recheck>重新检测</button></div>`;
  } else if (entry.data?.eligible) {
    bridgeBlock = `<div class="ov-ok"><strong>已连接</strong>：本机桌面端已用该成员自己的 Worker Token 完成 providerId + account UUID 绑定校验。可以登记对话请求；发送结果由桌面端现有单聊通道回执确认。</div>`;
  } else {
    bridgeBlock = `<div class="ov-warn"><strong>未连接</strong>：${esc(chatReasonText(entry.data?.reason, person))} 未连接时不会登记或假装发送。 <button type="button" class="ov-inline-btn" data-chat-recheck>重新检测</button></div>`;
  }
  const canSend = Boolean(state.operator.verified && entry?.data?.eligible && !draft.submitting);
  const pendingNote = person.inTalentPool
    ? '<div class="ov-warn">待聘（非在岗）：可以检测桌面桥；派活不可用，需先雇佣到部门。</div>'
    : '';
  return `<div class="ov-section">
    <h3>对话 ${esc(person.name)}</h3>
    ${pendingNote}
    ${operatorBoxMarkup()}
    ${renderCloudChatSection(person)}
    ${renderCloudAssistantSection(person)}
    <details class="ov-chat-optional">
      <summary>通过桌面单聊发送文字（可选，不是云端对话页）</summary>
      ${bridgeBlock}
      <ol class="ov-chat-steps">
        <li>打开本机 Muse Creative Campus 桌面端 →「指挥中心 / 本地扩展」→「Muse 执行端」，选择该成员对应的本机 Muse 账号，填入该成员自己的 Worker Token 并启动。</li>
        <li>桌面桥通过 <code>/api/office/worker/self</code> 校验 providerId + account UUID 与本机账号一致后，才会用现有单聊通道（sendOfficeDirectMessage / 直接单聊）领取并发送。</li>
        <li>本页只登记经认证的请求，不读取凭据、不跨域调用桌面端、不按显示名猜账号；只有桌面端回执 delivered 才显示已发送，pending / failed / uncertain 都不会伪装成成功。</li>
      </ol>
      <form id="ov-chat-form" class="ov-form" data-target-member-id="${esc(person.memberId)}" data-target-office-key="${esc(person.officeKey)}">
        <label>消息内容（最多 4000 字）
          <textarea id="ov-chat-content" maxlength="4000" ${canSend ? '' : 'disabled'} placeholder="先验证操作者凭证并等待桌面桥连接">${esc(draft.content)}</textarea>
        </label>
        <div class="ov-form-row">
          <button type="submit" class="ov-primary" id="ov-chat-send" ${canSend ? '' : 'disabled'}>${draft.submitting ? '登记中…' : '登记并等待桌面发送'}</button>
          <button type="button" class="ov-secondary" data-chat-recheck>重新检测桌面桥</button>
          <span class="ov-hint">本页不会生成模拟回复或临时成功提示。</span>
        </div>
      </form>
      ${resultMarkup(draft.result)}
    </details>
  </div>`;
}

function renderSummarySection(person, info) {
  const statusAt = Number.isFinite(person.statusUpdatedAt) ? formatTime(person.statusUpdatedAt) : '未提供';
  const generated = formatTime(evidenceTime());
  return `<div class="ov-section">
    <div class="ov-key-row">
      <span class="status-pill is-${esc(info.tone)}">${esc(info.label)}</span>
      <span class="ov-muted">${esc(info.detail)}</span>
    </div>
    <div class="ov-selected-meta">
      <div>归属：${esc(affiliationFor(person))}</div>
      <div>身份：${esc(roleLabelFor(person))}</div>
      <div>状态证据：组织目录 status / available${person.statusUpdatedAt ? ` · 状态时间 ${esc(statusAt)}` : ''}${person.available ? ' · 当前可接单' : ' · 当前不可接单'}</div>
      <div>提供者：${esc(person.providerId || '—')} · 已登记组织账号：${person.accountLinked ? '是（不代表桌面绑定）' : '否'}</div>
      <div>${person.inTalentPool ? '应聘中成员不参与普通派单、借调或会议；可进入 3D 工作室。' : '状态来自现有组织目录与任务状态，不由 3D 动作推断。'}</div>
      <div class="ov-key">officeKey：${esc(person.officeKey || '—')}</div>
    </div>
    <p class="ov-hint">目录生成 ${esc(generated)} · 本页刷新 ${esc(formatTime(state.lastRefreshAt))} · 自动刷新${state.autoRefresh ? '开启' : '已停止'}。任务正文、其他成员私聊、账号 UUID 与凭据不会在本面板显示。</p>
    <div class="ov-form-row">
      <button type="button" class="ov-secondary" data-focus-member>在 3D 中聚焦</button>
      <button type="button" class="ov-secondary" data-close-selected>关闭选择</button>
    </div>
    ${renderCloudAssistantSection(person)}
  </div>`;
}

function renderSelected({ preserveFocus = true } = {}) {
  const el = $('ov-selected');
  const focus = preserveFocus ? capturePanelFocus() : null;
  const person = selectedMember();
  if (!person) {
    el.innerHTML = '<h2>成员操作面板</h2><p class="ov-muted">单击人物、工位或当前分区列表中的成员，先打开操作面板，再选择「对话」「派活」或「进入 3D 工作室」（原资料页作为「成员资料」次级入口）。</p>';
    return;
  }
  const info = statusInfoFor(person);
  const profileRoute = officeRouteForMember(person);
  const studioHref = officeStudioHref({
    officeKey: person.officeKey,
    zone: state.zoneKey,
    memberKey: person.officeKey,
  });
  const view = state.panelView;
  const tabs = [
    { key: 'summary', label: '详情' },
    { key: 'chat', label: '对话' },
    { key: 'job', label: '派活' },
  ];
  const tabButtons = tabs.map(tab =>
    `<button type="button" class="${view === tab.key ? 'is-active' : ''}" data-panel-view="${tab.key}" aria-pressed="${view === tab.key}">${tab.label}</button>`).join('');
  const primaryAction = studioHref
    ? `<a class="ov-primary ov-enter-studio" data-enter-studio href="${esc(studioHref)}">进入 3D 工作室</a>`
    : '<span class="ov-block">缺少稳定办公室地址</span>';
  const secondaryAction = profileRoute
    ? `<a class="ov-secondary ov-member-profile" data-open-profile href="${esc(profileRoute)}">成员资料</a>`
    : '';
  const body = view === 'chat' ? renderChatSection(person, info)
    : view === 'job' ? renderJobSection(person, info)
      : renderSummarySection(person, info);
  el.innerHTML = `<h2>成员操作面板</h2>
    <div class="ov-panel-target">
      <p class="ov-selected-name">${esc(person.name)}</p>
      <div class="ov-panel-badges">
        <span class="status-pill is-${esc(info.tone)}">${esc(info.label)}</span>
        <span class="ov-demo-tag">${sourceInfo().dataKind === 'demo' ? '演示数据（合成）' : sourceInfo().dataKind === 'real' ? '真实来源声明' : '未声明来源'}</span>
        ${person.inTalentPool ? '<span class="ov-selected-badge">应聘中 · 非在岗</span>' : ''}
      </div>
    </div>
    <div class="ov-selected-actions ov-panel-actions">
      <div class="ov-panel-tabs" role="tablist" aria-label="成员面板页签">${tabButtons}</div>
      <div class="ov-panel-cta">${primaryAction}${secondaryAction}</div>
    </div>
    <div class="ov-panel-body">${body}</div>`;
  // Keep the typed credential only in the live password input / in-memory state,
  // never as a serialized HTML attribute.
  const tokenInput = document.getElementById('ov-operator-token');
  if (tokenInput && state.operator.token) tokenInput.value = state.operator.token;
  restorePanelFocus(focus);
}

function renderScope() {
  const title = $('ov-scope-title');
  const note = $('ov-scope-note');
  if (!state.directory || !state.layout) {
    title.textContent = state.error ? '总景加载失败' : '全部员工总景';
    note.textContent = state.error ? '请重新加载。' : '正在加载…';
    document.body.dataset.zone = state.zoneKey;
    return;
  }
  const zone = activeZone();
  const count = zone.memberIds.length;
  const floor = floorForZone(state.layout, state.zoneKey);
  document.body.dataset.zone = zone.key;
  applyRegionLabelVisibility();
  if (zone.kind === 'all') {
    title.textContent = `全部员工总景 · ${state.directory.totals.members} 位成员 · ${state.layout.floors?.length || 0} 层`;
    note.textContent = `在岗 ${state.directory.totals.employees} 人 · 人才市场 ${state.directory.totals.talentPool} 位应聘中（非在岗） · 每层含经理室/统筹办公室与部门，品牌层与直属层分开；总景显示全部楼层与轻量标记，进入楼层或部门后只突出当前分区的人与工位`;
  } else if (zone.kind === 'public') {
    title.textContent = `${floor?.code || '1F'} ${floor?.name || '公共层'} · 人才市场 ${state.directory.totals.talentPool} 位待聘 · 共享会议区 · 共享账号站`;
    note.textContent = '公共层：人才市场（待聘，非在岗）、共享会议区（shared-a / shared-b）与共享账号站入口（/campus-account-station.html）；点击楼层导航进入品牌层或集团直属层';
  } else if (zone.kind === 'talent') {
    title.textContent = `${floor?.code || '1F'} 人才市场 · ${count} 位应聘中（非在岗）`;
    note.textContent = '公共层 · 只显示待聘成员与工位；显眼琥珀标记 · 未分配部门，不按在岗员工计';
  } else if (zone.kind === 'meeting') {
    title.textContent = `${floor?.code || '1F'} 共享会议区 · 导航`;
    note.textContent = '公共层 · 仅定位到中央共享会议区；可进入 /campus-meeting-room.html 总入口与 shared-a / shared-b 会议室（由独立会议页提供）';
  } else {
    title.textContent = `${floor?.code ? floor.code + ' · ' : ''}${floor?.kind === 'direct' ? floor.name : zone.name} · ${count} 人`;
    note.textContent = zone.kind === 'department'
      ? `${floor?.code ? floor.code + ' · ' : ''}${zone.companyName || '集团直属'} / ${zone.name} · 部门近景：只突出本部门 ${count} 位成员与工位；同层经理室与部门工位区在楼层视图区分`
      : `${floor?.code ? floor.code + ' · ' : ''}${zone.kind === 'direct' ? '集团直属层' : '品牌公司层'}近景：含经理室与 ${floor?.departments?.length ?? 0} 个部门；只突出本分区 ${count} 位成员与工位；其他分区不在当前场景显示`;
  }
}

function clearOverlayLabels() {
  labels.replaceChildren();
  memberLabels = new Map();
  regionLabels = new Map();
  clearCloudLayer();
}

function createRegionLabel({ zoneKey, text, point, kind, level = 'group', parentZoneKey = null, title = '' }) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `zone-label is-${kind}${level === 'department' ? ' is-dept-label' : ''}`;
  el.dataset.zoneKey = zoneKey;
  el.dataset.level = level;
  el.textContent = text;
  if (title) el.title = title;
  el.addEventListener('click', event => {
    event.preventDefault();
    setZone(zoneKey, { push: true, clearMember: true });
  });
  labels.append(el);
  regionLabels.set(zoneKey, { el, point, zoneKey, kind, level, parentZoneKey, visible: true });
}

function applyRegionLabelVisibility() {
  if (!regionLabels.size) return;
  const narrow = narrowViewport.matches;
  const zoneKey = state.zoneKey;
  let groupKey = null;
  if (zoneKey.startsWith('company:') || zoneKey === DIRECT_ZONE || zoneKey === TALENT_ZONE || zoneKey === MEETING_ZONE) {
    groupKey = zoneKey;
  } else if (zoneKey.startsWith('department:')) {
    const zone = resolveCampusZone(state.layout, zoneKey);
    groupKey = zone?.companyId ? `company:${zone.companyId}` : DIRECT_ZONE;
  }
  for (const region of regionLabels.values()) {
    let visible = true;
    if (zoneKey === ALL_ZONE) {
      visible = region.level === 'department' ? !narrow : true;
    } else if (region.level === 'department') {
      visible = zoneKey.startsWith('department:')
        ? region.zoneKey === zoneKey
        : region.parentZoneKey === groupKey;
    } else {
      visible = region.zoneKey === groupKey;
    }
    region.visible = visible;
    region.el.classList.toggle('is-zone-hidden', !visible);
    region.el.tabIndex = visible ? 0 : -1;
    if (visible) region.el.removeAttribute('aria-hidden');
    else region.el.setAttribute('aria-hidden', 'true');
  }
}

function initOverlayLabels() {
  clearOverlayLabels();
  if (!state.layout || !state.directory) return;
  const layout = state.layout;
  // Region names live on 3D wall / floor / standing signs in the scene; the
  // fixed floor nav and selected detail carry counts, so no floating region
  // text overlays cover workstations by default.

  for (const person of layout.people) {
    const info = statusInfoFor(person);
    const el = document.createElement('button');
    el.type = 'button';
    el.tabIndex = -1;
    el.className = `member-label${person.inTalentPool ? ' is-talent' : ''} is-status-${info.tone}`;
    el.dataset.memberId = person.id;
    el.dataset.officeKey = person.officeKey || '';
    el.dataset.zoneKey = person.zoneKey || '';
    el.dataset.talentPool = String(Boolean(person.inTalentPool));
    el.dataset.statusKey = info.key;
    const title = document.createElement('strong');
    title.textContent = person.name;
    const meta = document.createElement('small');
    meta.textContent = person.inTalentPool ? '待聘 · 应聘中' : info.label;
    el.append(title, meta);
    el.title = `${person.name} · ${memberContext(person)} · ${info.label}（${info.detail}）`;
    el.setAttribute('aria-label', `${person.name}，${memberContext(person)}，${info.label}`);
    labels.append(el);
    memberLabels.set(person.id, { el, person });
  }
  applyRegionLabelVisibility();
  initCloudLayer();
}

function syncSceneDatasets() {
  const ds = canvas.dataset;
  const body = document.body.dataset;
  body.markerCount = ds.markerCount || '0';
  body.poolMarkerCount = ds.poolMarkerCount || '0';
  body.detailedCount = ds.detailedCount || '0';
  body.renderedPeople = ds.renderedPeople || '0';
  body.totalPeople = ds.totalPeople || '0';
  body.poolPeople = ds.poolPeople || '0';
  body.sceneMode = ds.sceneMode || '';
}

function hitRadius() {
  if (narrowViewport.matches) return 42;
  return state.zoneKey !== ALL_ZONE || camera.distance < fitDistance * .64 ? 40 : 28;
}

function focusedEmployeeZone(zone = activeZone()) {
  return Boolean(zone && ['company', 'department', 'direct'].includes(zone.kind));
}

function projectSignRect(matrix, sign, width, height) {
  if (!sign) return null;
  const leftTop = project(matrix, [sign.x - sign.width / 2, sign.y + sign.height / 2, sign.z], width, height);
  const rightBottom = project(matrix, [sign.x + sign.width / 2, sign.y - sign.height / 2, sign.z], width, height);
  if (!leftTop || !rightBottom) return null;
  return {
    x0: Math.min(leftTop.x, rightBottom.x),
    x1: Math.max(leftTop.x, rightBottom.x),
    y0: Math.min(leftTop.y, rightBottom.y),
    y1: Math.max(leftTop.y, rightBottom.y),
  };
}

function hitHotspot(list, x, y) {
  for (const item of list) {
    const rect = item.rect;
    if (x >= rect.x0 - 4 && x <= rect.x1 + 4 && y >= rect.y0 - 4 && y <= rect.y1 + 4) return item;
  }
  return null;
}

function openManagerRoom(floor, room) {
  const info = room?.managerRoom;
  if (!floor || !info) return;
  if (info.vacant) {
    setNotice(`${info.title}：${info.note || '未指定负责人（空置）'}`, 'warning');
    return;
  }
  if (info.kind === 'direct_coordination') {
    const links = info.links || [];
    if (links.length === 1) {
      const href = managerStudioHref(floor, links[0]);
      if (href) window.location.assign(href);
      return;
    }
    if (links.length > 1) {
      setNotice('直属层含多位部门负责人：请在左侧楼层导航选择具体负责人的个人办公室入口。', 'warning');
      return;
    }
    setNotice(`${info.title}：未指定负责人（空置）`, 'warning');
    return;
  }
  const href = managerStudioHref(floor, info);
  if (href) window.location.assign(href);
}

function drawOverlay(width, height) {
  if (!state.layout) return;
  const matrix = cameraMatrix(camera, width, height);
  for (const region of regionLabels.values()) {
    if (region.visible === false) {
      region.el.classList.add('is-offscreen');
      continue;
    }
    const p = project(matrix, region.point, width, height);
    if (!p) {
      region.el.classList.add('is-offscreen');
      continue;
    }
    region.el.classList.remove('is-offscreen');
    region.el.style.left = p.x + 'px';
    region.el.style.top = p.y + 'px';
    const active = state.zoneKey === region.zoneKey
      || (region.parentZoneKey && state.zoneKey === region.parentZoneKey)
      || (region.parentZoneKey && state.zoneKey === region.zoneKey);
    region.el.classList.toggle('is-active', Boolean(active));
  }
  const visibleLayout = sceneLayoutForZone(state.layout, state.zoneKey);
  floorHotspots = [];
  managerHotspots = [];
  for (const floor of visibleLayout.floors || []) {
    const rect = projectSignRect(matrix, floor.sign, width, height);
    if (rect) floorHotspots.push({ rect, floor });
  }
  for (const room of visibleLayout.rooms || []) {
    if (room.roomType !== 'manager' || !room.sign) continue;
    const rect = projectSignRect(matrix, room.sign, width, height);
    const floor = state.layout.floorById?.get?.(room.floorId)
      || (state.layout.floors || []).find(item => item.id === room.floorId);
    if (rect && floor) managerHotspots.push({ rect, room, floor });
  }
  const visibleIds = new Set(visibleLayout.people.map(person => person.id));
  labels.classList.toggle('is-dense', visibleLayout.people.length > 24);
  for (const [id, label] of memberLabels) {
    if (!visibleIds.has(id)) {
      label.el.classList.add('is-zone-hidden');
      label.el.classList.remove('is-visible');
      label.el.style.setProperty('--lift', '0px');
    }
  }
  const zone = activeZone();
  // Floating name/status labels are hover-only. Selection, zoom level, touch
  // taps and view changes never open them; the accessible roster in the
  // detail panel (and the narrow-screen quick roster) carry the names instead.
  const shown = [];
  for (const person of visibleLayout.people) {
    const ax = person.avatarX ?? person.x;
    const az = person.avatarZ ?? person.z;
    const labelY = person.inTalentPool ? 2.05 : 2.25;
    const p = project(matrix, [ax, labelY, az], width, height);
    const label = memberLabels.get(person.id);
    if (!label) continue;
    label.el.classList.remove('is-zone-hidden');
    if (!p) {
      label.el.classList.remove('is-visible');
      continue;
    }
    label.el.style.left = p.x + 'px';
    label.el.style.top = p.y + 'px';
    const want = person.id === state.hoverId;
    if (want) shown.push({ person, label, p, info: statusInfoFor(person) });
    else {
      label.el.classList.remove('is-visible');
      label.el.style.setProperty('--lift', '0px');
    }
  }
  // Greedy vertical lift keeps names readable when a large team is shown at once.
  const lifts = [0, -26, -52, -78, -104, -130, -156, -182];
  const placed = [];
  shown.sort((a, b) => a.p.y - b.p.y || a.p.x - b.p.x);
  for (const item of shown) {
    const textWidth = Math.max(String(item.person.name || '').length, String(item.info.label || '').length * 1.1) * 7.2 + 18;
    const w = Math.min(176, Math.max(78, textWidth));
    const h = visibleLayout.people.length > 24 ? 27 : 34;
    let chosen = lifts[lifts.length - 1];
    for (const lift of lifts) {
      const rect = { x: item.p.x - w / 2, y: item.p.y - h - 2 + lift, w, h };
      const overlap = placed.some(other => !(rect.x + rect.w + 2 < other.x || other.x + other.w + 2 < rect.x
        || rect.y + rect.h + 2 < other.y || other.y + other.h + 2 < rect.y));
      if (!overlap) { chosen = lift; placed.push(rect); break; }
    }
    const bubbleLift = hasCloudBubbleFor(item.person) ? -96 : 0;
    item.label.el.style.setProperty('--lift', (chosen + bubbleLift) + 'px');
    item.label.el.classList.add('is-visible');
  }
  projected = [];
  for (const person of visibleLayout.people) {
    const ax = person.avatarX ?? person.x;
    const az = person.avatarZ ?? person.z;
    for (const y of [2.05, 1.75, 1.45, 1.15, .85, .55, .25]) {
      const hp = project(matrix, [ax, y, az], width, height);
      if (hp) projected.push({ ...hp, id: person.id, kind: 'avatar' });
    }
    if (!person.inTalentPool) {
      for (const [x, y, z] of [[person.x, 1.0, person.z], [person.x, .55, person.z], [person.x + .34, 1.1, person.z - .18]]) {
        const hp = project(matrix, [x, y, z], width, height);
        if (hp) projected.push({ ...hp, id: person.id, kind: 'desk' });
      }
    }
  }
  drawCloudLayer(matrix, width, height, visibleLayout);
}

function nearbyFocusIds() {
  if (!state.layout) return [];
  const radius = Math.max(5, camera.distance * .55);
  return sceneLayoutForZone(state.layout, state.zoneKey).people
    .map(person => ({
      id: person.id,
      distance: Math.hypot((person.avatarX ?? person.x) - camera.target[0], (person.avatarZ ?? person.z) - camera.target[2]),
    }))
    .filter(item => item.distance <= radius)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 12)
    .map(item => item.id);
}

function drawModels() {
  if (!officeScene || !state.layout || document.hidden) return;
  const bounds = scene.getBoundingClientRect();
  if (bounds.bottom < 0 || bounds.top > window.innerHeight) return;
  const width = Math.max(1, scene.clientWidth);
  const height = Math.max(1, scene.clientHeight);
  canvas.dataset.drawWidth = String(width);
  canvas.dataset.drawHeight = String(height);
  const visibleLayout = sceneLayoutForZone(state.layout, state.zoneKey);
  const zone = activeZone();
  const focused = focusedEmployeeZone(zone);
  const activeId = state.selectedId;
  const near = state.zoneKey !== ALL_ZONE || camera.distance < fitDistance * .64;
  const presentation = { overview: true, overviewCap: 0, selected: activeId, focusIds: [] };
  if (zone?.kind === 'meeting') {
    presentation.overviewCap = 0;
  } else if (focused) {
    presentation.overview = false;
    presentation.maxAvatars = Math.min(12, Math.max(1, visibleLayout.people.length));
    presentation.focusIds = zone.memberIds.slice();
  } else if (zone?.kind === 'talent') {
    presentation.overviewCap = activeId ? 1 : 0;
  } else if (near) {
    presentation.overviewCap = activeId ? Math.max(1, 10) : 10;
    presentation.focusIds = nearbyFocusIds();
  } else if (activeId) {
    presentation.overviewCap = 1;
  }
  officeScene.draw(
    visibleLayout,
    camera,
    width,
    height,
    Math.min(1.5, window.devicePixelRatio || 1),
    performance.now(),
    reducedMotion.matches,
    presentation,
  );
  syncSceneDatasets();
  drawOverlay(width, height);
}

function draw() {
  if (!state.layout) return;
  drawModels();
}

function syncAnimation() {
  clearInterval(animationTimer);
  animationTimer = null;
  if (!document.hidden && !reducedMotion.matches) animationTimer = setInterval(draw, 1000 / 24);
  draw();
}

// ---- Camera, zone, selection, deep links ----------------------------------

function fitCameraForZone(zoneKey) {
  if (!state.layout) return;
  state.hoverId = null;
  const spec = zoneCameraSpec(state.layout, zoneKey);
  camera.yaw = spec.yaw;
  camera.pitch = spec.pitch;
  let target = spec.target;
  if (!target) {
    if (spec.rooms.length) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const room of spec.rooms) {
        minX = Math.min(minX, room.x - room.width / 2);
        maxX = Math.max(maxX, room.x + room.width / 2);
        minZ = Math.min(minZ, room.z - room.depth / 2);
        maxZ = Math.max(maxZ, room.z + room.depth / 2);
      }
      target = [(minX + maxX) / 2, 0, (minZ + maxZ) / 2];
    } else {
      target = state.layout.center;
    }
  }
  camera.target = [...target];
  const width = Math.max(1, scene.clientWidth);
  const height = Math.max(1, scene.clientHeight);
  camera.distance = fitCameraDistance(
    { rooms: spec.rooms, includeLobby: spec.includeLobby, floors: spec.floors },
    { ...camera, distance: state.layout.extent * 2 },
    width,
    height,
    spec.margin,
  );
  fitDistance = camera.distance;
  cameraAutomatic = true;
  draw();
}

function focusMember(person) {
  if (!person) return;
  state.hoverId = null;
  cameraAutomatic = false;
  const x = person.avatarX ?? person.x;
  const z = person.avatarZ ?? person.z;
  camera.target = [x, .95, z];
  camera.yaw = .42;
  camera.pitch = .30;
  camera.distance = 6.8;
  draw();
}

function setZone(zoneKey, { push = true, clearMember = true } = {}) {
  if (!state.layout) return;
  const zone = resolveCampusZone(state.layout, zoneKey);
  if (!zone) {
    setNotice(`未找到分区：${zoneKey}`, 'warning');
    return;
  }
  state.viewVersion += 1;
  stopChatPoll();
  abortRefresh();
  closeCloudDetail();
  state.zoneKey = zone.key;
  state.activeZone = zone;
  if (clearMember) state.selectedId = null;
  state.panelView = 'summary';
  state.hoverId = null;
  state.notice = '';
  state.noticeKind = '';
  if (push) updateUrl();
  renderSource();
  renderNav();
  renderRoster();
  renderSelected();
  renderScope();
  fitCameraForZone(zone.key);
  if (state.autoRefresh) scheduleRefresh();
}

function selectMember(memberId, { push = true, focusCamera = null } = {}) {
  if (!state.layout) return false;
  const person = state.memberById.get(memberId);
  if (!person) return false;
  const reopenedDetail = ensureDetailPanelVisible();
  state.viewVersion += 1;
  stopChatPoll();
  if (state.cloudDetailMemberId && state.cloudDetailMemberId !== person.id) closeCloudDetail();
  state.hoverId = null;
  state.selectedId = person.id;
  state.panelView = 'summary';
  const current = activeZone();
  let zoneChanged = false;
  if (current && current.kind !== 'all' && !current.memberIds.includes(person.id)) {
    const targetZone = resolveCampusZone(state.layout, zoneForMember(state.layout, person));
    if (targetZone) {
      state.zoneKey = targetZone.key;
      state.activeZone = targetZone;
      zoneChanged = true;
    }
  }
  state.notice = '';
  state.noticeKind = '';
  if (push) updateUrl();
  renderSource();
  renderNav();
  renderRoster();
  renderSelected();
  renderScope();
  if (focusCamera === true || (focusCamera == null && state.zoneKey === ALL_ZONE)) {
    focusMember(person);
  } else if (zoneChanged || (reopenedDetail && cameraAutomatic)) {
    fitCameraForZone(state.zoneKey);
  } else {
    draw();
  }
  void refreshCloudAssistantForMember(person.id, { silent: true });
  return true;
}

function clearSelected({ push = true, refit = false } = {}) {
  state.viewVersion += 1;
  stopChatPoll();
  closeCloudDetail();
  state.selectedId = null;
  state.hoverId = null;
  state.panelView = 'summary';
  if (push) updateUrl();
  renderSource();
  renderRoster();
  renderSelected();
  renderScope();
  if (refit) fitCameraForZone(state.zoneKey);
  else draw();
}

function setHover(memberId) {
  const next = memberId && state.memberById.has(memberId) ? memberId : null;
  if (next === state.hoverId) return;
  state.hoverId = next;
  if (state.layout) drawOverlay(Math.max(1, scene.clientWidth), Math.max(1, scene.clientHeight));
}

function hoverAt(x, y) {
  const hit = hitPerson(projected, x, y, hitRadius());
  if (hit) {
    setHover(hit.id);
    canvas.style.cursor = 'pointer';
  } else if (hitHotspot(managerHotspots, x, y) || hitHotspot(floorHotspots, x, y)) {
    setHover(null);
    canvas.style.cursor = 'pointer';
  } else {
    setHover(null);
    canvas.style.cursor = '';
  }
}

function openMemberOffice(person) {
  const route = officeRouteForMember(person);
  if (!route) {
    setNotice('该成员缺少稳定办公室地址，未跳转。', 'error');
    return;
  }
  window.location.assign(route);
}

function applyDeepLinkFromLocation({ initial = false } = {}) {
  if (!state.layout) return;
  state.viewVersion += 1;
  stopChatPoll();
  closeCloudDetail();
  const parsed = parseCampusDeepLink(location.search);
  const notices = [];
  let zoneKey = ALL_ZONE;
  if (parsed.zoneError) {
    notices.push(`${parsed.zoneError}，已回到全部总景。`);
  } else {
    const zone = resolveCampusZone(state.layout, parsed.zone);
    if (zone) zoneKey = zone.key;
    else notices.push(`未找到分区「${parsed.rawZone}」，已回到全部总景。`);
  }
  let member = null;
  if (parsed.memberError) {
    notices.push(`${parsed.memberError}，已忽略成员参数。`);
  } else if (parsed.memberKey) {
    member = findMemberByOfficeKey(state.layout, parsed.memberKey);
    if (!member) notices.push(`未找到成员 ${parsed.memberKey}，已回到全部总景。`);
  }
  if (parsed.panelError) notices.push(`${parsed.panelError}，已回到详情页签。`);
  if (member) {
    const requestedZone = resolveCampusZone(state.layout, zoneKey);
    const inZone = requestedZone?.memberIds?.includes(member.id);
    if (zoneKey === ALL_ZONE || !inZone) {
      if (zoneKey !== ALL_ZONE && !inZone) notices.push('该成员不在指定分区，已切换到其所在分区。');
      zoneKey = zoneForMember(state.layout, member);
    }
  }
  state.zoneKey = zoneKey;
  state.activeZone = resolveCampusZone(state.layout, zoneKey) || resolveCampusZone(state.layout, ALL_ZONE);
  state.selectedId = member ? member.id : null;
  state.panelView = member ? (parsed.panel || 'summary') : 'summary';
  if (member) ensureDetailPanelVisible();
  state.hoverId = null;
  state.notice = notices.join(' ');
  state.noticeKind = notices.length ? 'warning' : '';
  renderSource();
  renderNav();
  renderRoster();
  renderSelected();
  renderScope();
  if (member && state.zoneKey === ALL_ZONE) focusMember(member);
  else fitCameraForZone(zoneKey);
  if (member) void refreshCloudAssistantForMember(member.id, { silent: true });
  const canonical = urlWithEmbedHash(buildCampusDeepLink({
    zone: state.zoneKey,
    memberKey: member?.officeKey || null,
    panel: member ? state.panelView : 'summary',
  }));
  if (location.pathname + location.search + String(location.hash || '') !== canonical) history.replaceState({}, '', canonical);
}

// ---- Refresh, polling, task summaries and chat status ----------------------

function clearRefreshTimer() {
  if (state.refreshTimer) clearTimeout(state.refreshTimer);
  state.refreshTimer = null;
  state.nextRefreshAt = null;
}

function abortRefresh() {
  if (state.refreshController) state.refreshController.abort();
  state.refreshController = null;
  state.refreshInFlight = false;
}

function scheduleRefresh() {
  clearRefreshTimer();
  if (!state.autoRefresh || !state.layout || state.loading || state.error || document.hidden) {
    renderUpdated();
    return;
  }
  state.nextRefreshAt = Date.now() + AUTO_REFRESH_MS;
  state.refreshTimer = setTimeout(() => {
    state.refreshTimer = null;
    state.nextRefreshAt = null;
    void refreshCurrent({ manual: false });
  }, AUTO_REFRESH_MS);
  renderUpdated();
}

function stopChatPoll({ note = false } = {}) {
  const poll = state.chatPoll;
  if (!poll) return;
  state.chatPoll = null;
  if (poll.timer) clearTimeout(poll.timer);
  poll.controller.abort();
  if (note) {
    const draft = chatDraft(poll.officeKey);
    if (draft.result?.requestId === poll.requestId) {
      draft.result = { tone: 'warning', message: '自动刷新已停止，已停止对话回执轮询；发送结果待核实，可点击「重新检测桌面桥」或手动刷新。', requestId: poll.requestId, state: 'pending' };
    }
  }
}

function setAutoRefresh(enabled) {
  const next = Boolean(enabled);
  if (next === state.autoRefresh) return;
  state.autoRefresh = next;
  if (!next) {
    clearRefreshTimer();
    const hadPoll = Boolean(state.chatPoll);
    stopChatPoll({ note: hadPoll });
    abortRefresh();
    state.notice = '自动刷新已停止；不再后台轮询当前分区、任务进度或对话回执。';
    state.noticeKind = 'warning';
  } else {
    state.notice = '';
    state.noticeKind = '';
    scheduleRefresh();
    if (state.layout) void refreshCurrent({ manual: false, silent: true });
  }
  updateAutoRefreshButton();
  renderBanner();
  renderUpdated();
  if (state.selectedId) renderSelected();
}

function mergeMemberItem(person, item) {
  if (!person || !item || item.memberId !== person.memberId) return false;
  if (Boolean(item.inTalentPool) !== Boolean(person.inTalentPool)) return false;
  const preserved = {
    id: person.id,
    memberId: person.memberId,
    name: person.name,
    placement: person.placement,
    placementDepartmentId: person.placementDepartmentId,
    zoneKey: person.zoneKey,
    departmentZoneKey: person.departmentZoneKey,
    companyZoneKey: person.companyZoneKey,
    roomId: person.roomId,
    x: person.x,
    z: person.z,
    avatarX: person.avatarX,
    avatarZ: person.avatarZ,
  };
  const displayName = item.displayName ?? person.displayName;
  Object.assign(person, item, preserved, {
    displayName,
    name: displayName,
    officeKey: item.officeKey ?? person.officeKey,
    status: item.status ?? person.status,
    statusUpdatedAt: item.statusUpdatedAt ?? person.statusUpdatedAt ?? null,
    available: item.available ?? person.available,
  });
  return true;
}

function applyOfficeProjection(person, office) {
  if (!person || !office) return false;
  if (office.memberId !== person.memberId || office.officeKey !== person.officeKey) return false;
  if (Boolean(office.inTalentPool) !== Boolean(person.inTalentPool)) return false;
  return mergeMemberItem(person, office);
}

async function refreshTaskSummary(memberId, { silent = false, signal = null } = {}) {
  if (!state.operator.verified) return;
  const person = state.memberById.get(memberId);
  if (!person) return;
  const officeKey = person.officeKey;
  const token = operatorToken();
  if (!token) return;
  const previous = state.taskSummaries.get(officeKey) || { jobs: [], generatedAt: null, fetchedAt: null, loading: false, error: '' };
  state.taskSummaries.set(officeKey, { ...previous, loading: true });
  if (!silent && state.selectedId === memberId && state.panelView === 'job') renderSelected();
  try {
    const data = await apiAuth(`/api/campus/org/tasks/summary?officeKey=${encodeURIComponent(officeKey)}&limit=10`, token, { signal, timeout: 12000 });
    if (operatorToken() !== token) return;
    state.taskSummaries.set(officeKey, {
      jobs: Array.isArray(data.jobs) ? data.jobs : [],
      generatedAt: data.generatedAt ?? null,
      fetchedAt: Date.now(),
      loading: false,
      error: '',
    });
  } catch (error) {
    if (error?.name === 'AbortError') return;
    if (operatorToken() !== token) return;
    let message;
    if (error.status === 401) {
      resetOperatorVerification();
      state.operator.error = '凭证未通过验证或已失效（401）';
      message = '凭证未通过验证或已失效，请重新验证操作者凭证。';
    } else if (error.status === 403) {
      message = '越权：当前操作者无权查看该成员的任务摘要（403）。';
    } else if (error.status === 404) {
      message = '当前后端未提供最小任务摘要接口（需要重启后端以加载新路由）。';
    } else {
      message = `读取任务摘要失败：${error.message || error}`;
    }
    state.taskSummaries.set(officeKey, { ...previous, loading: false, error: message });
  }
  if (state.selectedId === memberId && state.panelView === 'job') renderSelected();
}

async function refreshChatStatus(memberId, { silent = false, force = false } = {}) {
  if (!state.operator.verified) return null;
  const person = state.memberById.get(memberId);
  if (!person) return null;
  const officeKey = person.officeKey;
  const token = operatorToken();
  if (!token) return null;
  const previous = state.chatStatuses.get(officeKey);
  if (!force && previous?.fetchedAt && Date.now() - previous.fetchedAt < 4000 && !previous.error) return previous.data;
  if (!silent) state.chatStatuses.set(officeKey, { ...(previous || {}), loading: true, error: '' });
  if (!silent && state.selectedId === memberId && state.panelView === 'chat') renderSelected();
  try {
    const data = await apiAuth(`/api/campus/org/chat/status?officeKey=${encodeURIComponent(officeKey)}`, token, { timeout: 12000 });
    if (operatorToken() !== token) return null;
    state.chatStatuses.set(officeKey, { data, fetchedAt: Date.now(), loading: false, error: '' });
    if (state.selectedId === memberId && state.panelView === 'chat') renderSelected();
    return data;
  } catch (error) {
    if (error?.name === 'AbortError') return null;
    if (operatorToken() !== token) return null;
    let message;
    if (error.status === 401) {
      resetOperatorVerification();
      state.operator.error = '凭证未通过验证或已失效（401）';
      message = '凭证未通过验证或已失效，请重新验证操作者凭证。';
    } else if (error.status === 404) {
      message = '未连接：当前后端未提供对话桥接口（需要重启后端以加载新路由）。';
    } else {
      message = `检测桌面对话桥失败：${error.message || error}`;
    }
    state.chatStatuses.set(officeKey, { ...(previous || {}), loading: false, error: message });
    if (state.selectedId === memberId && state.panelView === 'chat') renderSelected();
    return null;
  }
}

function applyChatRequestStatus(officeKey, requestId, data) {
  if (!data) return;
  const draft = chatDraft(officeKey);
  let tone = 'warning';
  let message = `请求状态：${data.state}`;
  if (data.state === 'pending') {
    message = '已登记待发送，等待本机桌面端领取（尚未发送）。';
  } else if (data.state === 'delivering') {
    message = '本机桌面端已领取，正在通过现有单聊通道发送，等待回执。';
  } else if (data.state === 'delivered') {
    tone = 'success';
    message = `已由本机桌面端确认发送（桌面通道回执${data.deliveredAt ? ' · ' + formatTime(data.deliveredAt) : ''}）。`;
  } else if (data.state === 'failed') {
    tone = 'error';
    message = `桌面端发送失败，未送达${data.errorCode ? '（' + data.errorCode + '）' : ''}。`;
  } else if (data.state === 'uncertain') {
    tone = 'warning';
    message = '发送状态待核实：桌面端领取后未回执，不会自动重发；请到桌面单聊核对。';
  }
  draft.result = { tone, message, requestId, state: data.state };
  if (state.selectedId && state.memberById.get(state.selectedId)?.officeKey === officeKey) renderSelected();
}

async function refreshChatRequest(requestId, officeKey, { signal = null } = {}) {
  const token = operatorToken();
  if (!token) return null;
  try {
    const data = await apiAuth(`/api/campus/org/chat/requests/${encodeURIComponent(requestId)}`, token, { signal, timeout: 12000 });
    if (operatorToken() !== token) return null;
    applyChatRequestStatus(officeKey, requestId, data);
    return data;
  } catch (error) {
    if (error?.name === 'AbortError') return null;
    if (error.status === 401) {
      resetOperatorVerification();
      state.operator.error = '凭证未通过验证或已失效（401）';
      if (state.selectedId) renderSelected();
    }
    return null;
  }
}

function pollCloudChatOpen(requestId, officeKey) {
  if (!requestId) return;
  const entry = cloudChatState(officeKey);
  const token = operatorToken();
  let attempts = 0;
  const schedule = () => {
    if (attempts >= 8) {
      if (selectedMember()?.officeKey === officeKey && entry.result?.tone !== 'error') {
        entry.result = { tone: 'warning', message: '等待桌面端确认超时；如果桌面端已切换账号并显示该 Muse 的页面，说明已打开。' };
        renderSelected();
      }
      return;
    }
    attempts += 1;
    setTimeout(() => {
      if (!state.autoRefresh || document.hidden || operatorToken() !== token) return;
      if (selectedMember()?.officeKey !== officeKey) return;
      void (async () => {
        try {
          const view = await apiAuth(`/api/campus/org/chat/open/${encodeURIComponent(requestId)}`, token, { timeout: 8000 });
          if (selectedMember()?.officeKey !== officeKey) return;
          if (view.state === 'opened') {
            entry.result = { tone: 'success', message: '桌面端已打开该成员的云端 Muse 对话页。' };
            renderSelected();
            return;
          }
          if (view.state === 'failed' || view.state === 'expired') {
            const reason = view.errorCode === 'local_account_unavailable'
              ? '本机该 Muse 账号未登录或不可用。'
              : view.errorCode === 'open_unsupported'
                ? '桌面端版本暂不支持打开云端对话页。'
                : view.errorCode === 'binding_mismatch'
                  ? '桌面端账号与该成员绑定不一致。'
                  : view.errorCode === 'open_request_expired'
                    ? '桌面端未及时响应，请求已过期；请重新点击。'
                    : '桌面端未能打开该成员的云端对话页。';
            entry.result = { tone: 'error', message: reason };
            renderSelected();
            return;
          }
          schedule();
        } catch {
          schedule();
        }
      })();
    }, 2000);
  };
  schedule();
}

async function openCloudChatForSelected() {
  const person = selectedMember();
  if (!person) return;
  const officeKey = person.officeKey;
  const entry = cloudChatState(officeKey);
  if (entry.loading) return;
  if (!(await ensureOperator())) {
    if (selectedMember()?.officeKey === officeKey) {
      entry.result = { tone: 'error', message: state.operator.error || '操作者凭证未通过验证，未请求打开云端对话页。' };
      renderSelected();
    }
    return;
  }
  entry.loading = true;
  entry.result = null;
  renderSelected();
  try {
    const binding = await apiAuth(
      `/api/campus/org/offices/${encodeURIComponent(officeKey)}/account-binding`,
      operatorToken(),
      { timeout: 12000 },
    );
    if (selectedMember()?.officeKey !== officeKey) return;
    const providerId = String(binding?.providerId || '');
    const accountUuid = String(binding?.accountUuid || '');
    if (providerId !== 'muse' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountUuid)) {
      entry.result = { tone: 'error', message: '该成员缺少可打开的 Muse 账号绑定。' };
      return;
    }
    const desktop = electronDesktop();
    if (desktop && typeof desktop.openCloudChat === 'function') {
      const opened = await desktop.openCloudChat({ providerId, accountUuid });
      if (opened?.ok) {
        entry.result = { tone: 'success', message: `已在桌面端打开该成员的云端 Muse 对话页${opened.alias ? `（${opened.alias}）` : ''}。` };
      } else if (opened?.reason === 'account_not_found') {
        entry.result = { tone: 'warning', message: '本机桌面端还没有这个 Muse 账号：请打开桌面端「账号管理」新增并登录该账号（它的账号 UUID 需与该成员的账号绑定一致）。' };
      } else {
        entry.result = { tone: 'error', message: '桌面端未能打开该成员的云端 Muse 对话页。' };
      }
      return;
    }
    const parentOrigin = embeddedParentOrigin();
    if (parentOrigin) {
      window.parent.postMessage({ type: 'mcc:open-account', providerId, accountUuid }, parentOrigin);
      entry.result = { tone: 'success', message: '已请求桌面端切换到该成员的 Muse 账号并打开云端对话页。如未跳转，请确认桌面端已添加并登录这个账号。' };
      return;
    }
    const created = await apiAuth('/api/campus/org/chat/open', operatorToken(), {
      method: 'POST',
      timeout: 12000,
      body: { officeKey, requestId: newRequestId() },
    });
    entry.result = { tone: 'success', message: '已通知桌面端（Muse 执行端）打开该成员的云端 Muse 对话页，等待桌面端确认…' };
    pollCloudChatOpen(created?.id, officeKey);
  } catch (error) {
    if (selectedMember()?.officeKey !== officeKey) return;
    if (error?.status === 403) {
      entry.result = { tone: 'error', message: '越权：只有园区所有者凭证可以读取账号绑定并打开云端对话页。' };
    } else if (error?.status === 409 && /bridge offline/i.test(error.message || '')) {
      entry.result = { tone: 'warning', message: '桌面端未连接：请在 Muse Creative Campus 桌面端「指挥中心 → 本地扩展 → 3D 园区」中打开本页后点击，或先在「Muse 执行端」为该成员启动对话桥。' };
    } else if (error?.status === 401) {
      resetOperatorVerification();
      entry.result = { tone: 'error', message: '操作者凭证已失效（401），请重新验证。' };
    } else {
      entry.result = { tone: 'error', message: `无法打开云端对话页：${error?.message || error}` };
    }
  } finally {
    entry.loading = false;
    if (selectedMember()?.officeKey === officeKey) renderSelected();
  }
}

function pollChatRequest(requestId, officeKey, memberId) {
  stopChatPoll();
  if (!state.autoRefresh || document.hidden) {
    const draft = chatDraft(officeKey);
    if (draft.result?.requestId === requestId) {
      draft.result = {
        tone: 'warning',
        message: '已登记发送请求（尚未确认送达）。自动刷新已停止，不会后台轮询回执；可手动刷新或恢复自动刷新后重新检测。',
        requestId,
        state: 'pending',
      };
    }
    if (state.selectedId === memberId) renderSelected();
    return;
  }
  const poll = { requestId, officeKey, memberId, attempts: 0, timer: null, controller: new AbortController() };
  state.chatPoll = poll;
  const schedule = () => {
    if (state.chatPoll !== poll) return;
    if (!state.autoRefresh || document.hidden) {
      state.chatPoll = null;
      return;
    }
    if (poll.attempts >= CHAT_POLL_MAX) {
      state.chatPoll = null;
      const draft = chatDraft(officeKey);
      if (draft.result?.requestId === requestId && draft.result.state === 'pending') {
        draft.result = { ...draft.result, message: '发送回执仍在等待桌面端；已停止自动轮询，可点击「重新检测桌面桥」查看最新回执。' };
      }
      if (state.selectedId === memberId) renderSelected();
      return;
    }
    poll.timer = setTimeout(async () => {
      if (state.chatPoll !== poll) return;
      poll.attempts += 1;
      const data = await refreshChatRequest(requestId, officeKey, { signal: poll.controller.signal });
      if (state.chatPoll !== poll) return;
      if (data && ['delivered', 'failed', 'uncertain', 'cancelled'].includes(data.state)) {
        state.chatPoll = null;
        return;
      }
      schedule();
    }, CHAT_POLL_MS);
  };
  schedule();
}

async function reloadPreservingView(zoneKey, officeKey) {
  state.refreshInFlight = false;
  state.refreshController = null;
  await loadAll({ preserve: { zoneKey, officeKey }, fromRefresh: true });
}

async function refreshCurrent({ manual = false, silent = false } = {}) {
  if (!state.layout || state.loading || state.error) return;
  if (!state.autoRefresh && !manual) return;
  if (state.refreshInFlight) return;
  state.refreshInFlight = true;
  clearRefreshTimer();
  const controller = new AbortController();
  state.refreshController = controller;
  const version = state.loadVersion;
  const viewVersion = state.viewVersion;
  const zoneAtStart = state.zoneKey;
  const selectedAtStart = selectedMember();
  const selectedKey = selectedAtStart?.officeKey || null;
  const selectedIdAtStart = selectedAtStart?.id || null;
  const zone = activeZone();
  let reloaded = false;
  try {
    if (zone && ['department', 'company', 'direct', 'talent'].includes(zone.kind)) {
      const result = await fetchZoneMembers(path => api(path, { signal: controller.signal }), zone, { limit: DIRECTORY_PAGE_LIMIT });
      if (version !== state.loadVersion || state.viewVersion !== viewVersion || state.zoneKey !== zoneAtStart) return;
      const expectedIds = new Set(zone.memberIds);
      const fetchedIds = new Set(result.items.map(item => item.memberId));
      const sameSet = expectedIds.size === fetchedIds.size && [...expectedIds].every(id => fetchedIds.has(id));
      if (!sameSet) {
        reloaded = true;
        await reloadPreservingView(zoneAtStart, selectedKey);
        return;
      }
      for (const item of result.items) {
        const person = state.memberById.get(item.memberId);
        if (person) mergeMemberItem(person, item);
      }
      if (Number.isFinite(result.generatedAt)) {
        state.zoneGeneratedAt = result.generatedAt;
        state.directoryGeneratedAt = Math.max(state.directoryGeneratedAt || 0, result.generatedAt);
      }
    } else if (zone && zone.kind === 'all') {
      let directory;
      try {
        directory = await loadCampusDirectory(path => api(path, { signal: controller.signal }), { limit: DIRECTORY_PAGE_LIMIT });
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        if (/不一致|不完整/.test(String(error?.message || ''))) {
          reloaded = true;
          await reloadPreservingView(zoneAtStart, selectedKey);
          return;
        }
        throw error;
      }
      if (version !== state.loadVersion || state.viewVersion !== viewVersion || state.zoneKey !== zoneAtStart) return;
      const currentIds = new Set(state.layout.people.map(person => person.id));
      const nextIds = new Set(directory.members.map(item => item.memberId));
      const sameSet = currentIds.size === nextIds.size && [...currentIds].every(id => nextIds.has(id));
      const samePlacement = sameSet && directory.members.every(item => {
        const person = state.memberById.get(item.memberId);
        return person && Boolean(item.inTalentPool) === Boolean(person.inTalentPool);
      });
      if (!samePlacement) {
        reloaded = true;
        await reloadPreservingView(zoneAtStart, selectedKey);
        return;
      }
      for (const item of directory.members) {
        const person = state.memberById.get(item.memberId);
        if (person) mergeMemberItem(person, item);
      }
      state.directory.overview = directory.overview;
      state.directory.source = directory.source;
      state.directory.generatedAt = directory.generatedAt;
      state.directory.directoryGeneratedAt = directory.directoryGeneratedAt;
      state.directory.pages = directory.pages;
      state.directory.totals = directory.totals;
      state.directoryGeneratedAt = directory.directoryGeneratedAt || directory.generatedAt || state.directoryGeneratedAt;
      state.zoneGeneratedAt = state.directoryGeneratedAt;
      renderSource();
      renderNav();
    }
    if (selectedIdAtStart && selectedKey) {
      const person = state.memberById.get(selectedIdAtStart);
      if (person) {
        const office = await api(`/api/campus/org/offices/${encodeURIComponent(selectedKey)}`, { signal: controller.signal });
        if (version !== state.loadVersion || state.viewVersion !== viewVersion) return;
        if (!applyOfficeProjection(person, office)) {
          reloaded = true;
          await reloadPreservingView(zoneAtStart, selectedKey);
          return;
        }
      }
    }
    if (selectedIdAtStart && state.operator.verified && state.memberById.has(selectedIdAtStart)) {
      await refreshTaskSummary(selectedIdAtStart, { silent: true, signal: controller.signal });
      if (version !== state.loadVersion || state.viewVersion !== viewVersion) return;
      if (state.panelView === 'chat' && !state.chatPoll) {
        await refreshChatStatus(selectedIdAtStart, { silent: true, force: true });
      }
    }
    if (version !== state.loadVersion) return;
    state.lastRefreshAt = Date.now();
    state.lastRefreshError = '';
    if (selectedIdAtStart && state.selectedId === selectedIdAtStart) {
      renderSelected({ preserveFocus: true });
    }
    renderRoster();
    renderNav();
    renderSource();
    renderScope();
    draw();
  } catch (error) {
    if (error?.name === 'AbortError' || version !== state.loadVersion) return;
    state.lastRefreshError = error?.message || String(error);
    if (!silent && manual) setNotice(`刷新失败：${state.lastRefreshError}`, 'error');
  } finally {
    if (state.refreshController === controller) state.refreshController = null;
    if (version === state.loadVersion) {
      state.refreshInFlight = false;
      if (!reloaded) {
        if (state.autoRefresh) scheduleRefresh();
        else renderUpdated();
      }
    }
  }
}

// ---- Canvas and controls ---------------------------------------------------

function initCanvasEvents() {
  canvas.addEventListener('pointerdown', event => {
    try { canvas.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    drag = { x: event.clientX, y: event.clientY, moved: false, pointerType: event.pointerType };
    setHover(null);
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag) {
      if (event.pointerType === 'touch') return;
      const rect = canvas.getBoundingClientRect();
      hoverAt(event.clientX - rect.left, event.clientY - rect.top);
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!dx && !dy) return;
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
    cameraAutomatic = false;
    if (event.shiftKey) {
      camera.target[0] -= dx * camera.distance / 900;
      camera.target[2] += dy * camera.distance / 900;
    } else {
      camera.yaw -= dx * .008;
      camera.pitch = clamp(camera.pitch + dy * .008, .18, 1.50);
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    draw();
  });
  canvas.addEventListener('pointerup', event => {
    const wasDrag = drag;
    drag = null;
    if (wasDrag && !wasDrag.moved) {
      const rect = canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const hit = hitPerson(projected, x, y, hitRadius());
      if (hit) {
        const person = state.memberById.get(hit.id);
        // Single click always opens the member operation panel first. Navigation
        // happens only from the explicit "进入 3D 工作室" action.
        if (person) selectMember(person.id, { push: true, focusCamera: state.zoneKey === ALL_ZONE });
      } else {
        const managerHit = hitHotspot(managerHotspots, x, y);
        const floorHit = managerHit ? null : hitHotspot(floorHotspots, x, y);
        if (managerHit) {
          openManagerRoom(managerHit.floor, managerHit.room);
        } else if (floorHit) {
          setZone(floorHit.floor.zoneKey, { push: true, clearMember: true });
        } else if (state.selectedId) {
          clearSelected({ push: true, refit: false });
        }
      }
    }
    // A click/tap selects but never opens a floating label by itself. The next
    // deliberate mouse move re-evaluates true hover.
    setHover(null);
    canvas.style.cursor = '';
  });
  canvas.addEventListener('pointercancel', () => {
    drag = null;
    setHover(null);
    canvas.style.cursor = '';
  });
  canvas.addEventListener('lostpointercapture', () => {
    drag = null;
    setHover(null);
    canvas.style.cursor = '';
  });
  canvas.addEventListener('pointerleave', () => {
    if (drag) return;
    setHover(null);
    canvas.style.cursor = '';
  });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    setHover(null);
    cameraAutomatic = false;
    camera.distance = clamp(camera.distance * (event.deltaY > 0 ? 1.12 : .89), 3, 3000);
    draw();
  }, { passive: false });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    officeScene?.dispose();
    officeScene = null;
    clearOverlayLabels();
    document.body.dataset.webgl = 'lost';
    $('fallback').hidden = false;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    document.body.dataset.webgl = 'restoring';
    state.webglError = null;
    void ensureScene().then(ok => {
      if (!ok) return;
      $('fallback').hidden = true;
      initOverlayLabels();
      fitCameraForZone(state.zoneKey);
      syncAnimation();
    });
  });
  canvas.addEventListener('office-avatar-error', () => {
    if (state.avatarError) return;
    state.avatarError = true;
    renderBanner();
  });
}

function handlePanelClick(event) {
  const viewButton = event.target.closest('[data-panel-view]');
  if (viewButton) {
    event.preventDefault();
    const next = viewButton.dataset.panelView;
    if (!['summary', 'chat', 'job'].includes(next)) return;
    const previous = state.panelView;
    if (previous === 'chat' && next !== 'chat') stopChatPoll();
    state.panelView = next;
    updateUrl({ replace: true });
    renderSelected({ preserveFocus: false });
    const memberId = state.selectedId;
    if (!memberId) return;
    if (next === 'job' && state.operator.verified) void refreshTaskSummary(memberId, { silent: false });
    if (next === 'chat' && state.operator.verified) void refreshChatStatus(memberId, { silent: false });
    return;
  }
  if (event.target.closest('#ov-operator-verify')) {
    event.preventDefault();
    void verifyOperator();
    return;
  }
  if (event.target.closest('[data-refresh-tasks]')) {
    event.preventDefault();
    const memberId = state.selectedId;
    if (!memberId) return;
    void (async () => {
      if (!(await ensureOperator())) return;
      await refreshTaskSummary(memberId, { silent: false });
    })();
    return;
  }
  if (event.target.closest('[data-open-cloud-chat]')) {
    event.preventDefault();
    void openCloudChatForSelected();
    return;
  }
  if (event.target.closest('[data-open-cloud-detail]')) {
    event.preventDefault();
    if (state.selectedId) openCloudDetailForMember(state.selectedId);
    return;
  }
  if (event.target.closest('[data-sync-cloud-assistant]')) {
    event.preventDefault();
    const memberId = state.cloudDetailMemberId || state.selectedId;
    if (memberId) void syncCloudAssistantForMember(memberId);
    return;
  }
  if (event.target.closest('[data-chat-recheck]')) {
    event.preventDefault();
    const memberId = state.selectedId;
    if (!memberId) return;
    void (async () => {
      if (!(await ensureOperator())) return;
      const data = await refreshChatStatus(memberId, { silent: false, force: true });
      const officeKey = state.memberById.get(memberId)?.officeKey;
      if (!officeKey) return;
      const draft = chatDraft(officeKey);
      if (data?.eligible && draft.result?.requestId) {
        const latest = await refreshChatRequest(draft.result.requestId, officeKey);
        if (!latest || !['delivered', 'failed', 'uncertain', 'cancelled'].includes(latest.state)) {
          pollChatRequest(draft.result.requestId, officeKey, memberId);
        }
      }
    })();
    return;
  }
  if (event.target.closest('[data-close-selected]')) {
    event.preventDefault();
    clearSelected({ push: true, refit: false });
    return;
  }
  if (event.target.closest('[data-focus-zone]')) {
    event.preventDefault();
    fitCameraForZone(state.zoneKey);
    return;
  }
  if (event.target.closest('[data-focus-member]')) {
    event.preventDefault();
    const person = selectedMember();
    if (person) focusMember(person);
  }
}

function handlePanelInput(event) {
  const target = event.target;
  if (!target || !target.id) return;
  if (target.id === 'ov-operator-token') {
    state.operator.token = target.value;
    resetOperatorVerification();
    const panel = $('ov-selected');
    if (typeof panel.querySelector === 'function') {
      const status = panel.querySelector('[data-operator-state]');
      if (status) {
        status.textContent = operatorStateText();
        status.className = 'ov-hint';
      }
    }
    return;
  }
  const person = selectedMember();
  if (!person) return;
  if (target.id === 'ov-job-title' || target.id === 'ov-job-prompt') {
    const draft = jobDraft(person.officeKey);
    if (target.id === 'ov-job-title') draft.title = target.value;
    else draft.prompt = target.value;
    const fingerprint = jobFingerprint(draft, person);
    if (draft.lastSubmittedFingerprint && fingerprint !== draft.lastSubmittedFingerprint) {
      draft.requestId = newRequestId();
      draft.lastSubmittedFingerprint = null;
    }
    return;
  }
  if (target.id === 'ov-chat-content') {
    const draft = chatDraft(person.officeKey);
    draft.content = target.value;
    const fingerprint = [person.memberId, draft.content.trim()].join('\u0001');
    if (draft.lastSubmittedFingerprint && fingerprint !== draft.lastSubmittedFingerprint) {
      draft.requestId = newRequestId();
      draft.lastSubmittedFingerprint = null;
    }
  }
}

async function submitJob(form) {
  const person = selectedMember();
  if (!person) return;
  const officeKey = form.dataset.targetOfficeKey;
  const memberId = form.dataset.targetMemberId;
  if (!officeKey || officeKey !== person.officeKey || memberId !== person.memberId) {
    setNotice('目标成员已切换，未提交派活；请重新确认对象。', 'warning');
    return;
  }
  const draft = jobDraft(person.officeKey);
  if (draft.submitting) return;
  const info = statusInfoFor(person);
  const blocked = jobBlockedReason(person, info);
  if (blocked) {
    draft.result = { tone: 'error', message: blocked };
    renderSelected();
    return;
  }
  const title = draft.title.trim();
  const prompt = draft.prompt.trim();
  if (!title || !prompt) {
    draft.result = { tone: 'error', message: '请填写任务标题与任务说明后再提交；未发送请求。' };
    renderSelected();
    return;
  }
  if (!(await ensureOperator())) {
    draft.result = { tone: 'error', message: state.operator.error || '操作者凭证未通过验证，未提交任务。' };
    if (state.selectedId === memberId) renderSelected();
    return;
  }
  if (state.selectedId !== memberId || state.memberById.get(memberId)?.officeKey !== officeKey) {
    draft.result = { tone: 'warning', message: '操作期间已切换成员，本次提交未发出；请回到原成员面板重试。' };
    return;
  }
  const token = operatorToken();
  const departmentId = person.effectiveDepartmentId || person.departmentId;
  if (!departmentId) {
    draft.result = { tone: 'error', message: '成员缺少当前部门，未提交任务。' };
    renderSelected();
    return;
  }
  const fingerprint = jobFingerprint(draft, person);
  draft.lastSubmittedFingerprint = fingerprint;
  draft.submitting = true;
  draft.result = null;
  renderSelected({ preserveFocus: false });
  try {
    const data = await apiAuth('/api/campus/org/jobs', token, {
      method: 'POST',
      timeout: 15000,
      body: {
        departmentId,
        targetMemberId: memberId,
        title,
        prompt,
        priority: 0,
        requestId: draft.requestId,
      },
    });
    if (data.repeated) {
      draft.result = { tone: 'warning', message: '重复提交：服务端返回同一任务，未新建。' };
    } else {
      draft.result = { tone: 'success', message: '已创建任务（排队中），等待成员领取。任务正文不会在详情或任务摘要中显示。' };
    }
    draft.title = '';
    draft.prompt = '';
    draft.requestId = newRequestId();
    draft.lastSubmittedFingerprint = null;
    await refreshTaskSummary(memberId, { silent: true });
  } catch (error) {
    if (error?.name === 'AbortError') {
      draft.result = { tone: 'warning', message: '提交超时：结果未知，可能已到达服务端。请先刷新任务进度，或用同一请求编号重试（不会重复新建）。' };
    } else if (error.status === 401) {
      resetOperatorVerification();
      state.operator.error = '凭证未通过验证或已失效（401）';
      draft.result = { tone: 'error', message: '凭证未通过验证或已失效（401），未创建任务。请重新验证操作者凭证。' };
    } else if (error.status === 403) {
      draft.result = { tone: 'error', message: '越权：当前操作者无权给该成员所在部门派活，服务端已拒绝，未创建任务。' };
    } else if (error.status === 409 && /request ID already used/i.test(error.message)) {
      draft.requestId = newRequestId();
      draft.lastSubmittedFingerprint = null;
      draft.result = { tone: 'error', message: '请求编号冲突：同一请求编号被用于不同内容，未新建任务；已生成新请求编号，请重新提交。' };
    } else if (error.status === 409) {
      draft.result = { tone: 'error', message: `服务端拒绝（409）：${error.message || '任务限制或重复冲突'}；未新建任务。` };
    } else if (error.status === 404) {
      draft.result = { tone: 'error', message: '成员或部门不存在（404），未创建任务。' };
    } else if (error.status === 400) {
      draft.result = { tone: 'error', message: `请求格式或目标无效（400）：${error.message || ''}；未创建任务。` };
    } else {
      draft.result = { tone: 'warning', message: `结果未知：请求可能已到达服务端，但未收到确认（${error.message || error}）。请先刷新任务进度，或用同一请求编号重试；不会重复新建。` };
    }
  } finally {
    draft.submitting = false;
    if (state.selectedId === memberId) {
      renderSelected({ preserveFocus: false });
      renderRoster();
    }
  }
}

async function submitChat(form) {
  const person = selectedMember();
  if (!person) return;
  const officeKey = form.dataset.targetOfficeKey;
  const memberId = form.dataset.targetMemberId;
  if (!officeKey || officeKey !== person.officeKey || memberId !== person.memberId) {
    setNotice('目标成员已切换，未发送对话请求；请重新确认对象。', 'warning');
    return;
  }
  const draft = chatDraft(person.officeKey);
  if (draft.submitting) return;
  const content = draft.content.trim();
  if (!content) {
    draft.result = { tone: 'error', message: '请填写消息内容后再登记；未发送请求。' };
    renderSelected();
    return;
  }
  if (!(await ensureOperator())) {
    draft.result = { tone: 'error', message: state.operator.error || '操作者凭证未通过验证，未登记对话请求。' };
    if (state.selectedId === memberId) renderSelected();
    return;
  }
  if (state.selectedId !== memberId || state.memberById.get(memberId)?.officeKey !== officeKey) {
    draft.result = { tone: 'warning', message: '操作期间已切换成员，本次对话请求未发出。' };
    return;
  }
  const token = operatorToken();
  draft.submitting = true;
  draft.result = null;
  renderSelected({ preserveFocus: false });
  try {
    const status = await refreshChatStatus(memberId, { silent: true, force: true });
    if (!status?.eligible) {
      draft.submitting = false;
      const detail = state.chatStatuses.get(officeKey)?.error || chatReasonText(status?.reason, person);
      draft.result = { tone: 'error', message: `未连接或不可发送：${detail} 未登记请求。` };
      if (state.selectedId === memberId) renderSelected();
      return;
    }
    const fingerprint = [memberId, content].join('\u0001');
    draft.lastSubmittedFingerprint = fingerprint;
    const data = await apiAuth('/api/campus/org/chat/requests', token, {
      method: 'POST',
      timeout: 15000,
      body: { officeKey, memberId, content, requestId: draft.requestId },
    });
    draft.content = '';
    draft.requestId = newRequestId();
    draft.lastSubmittedFingerprint = null;
    draft.submitting = false;
    draft.result = {
      tone: data.repeated ? 'warning' : 'warning',
      message: data.repeated ? '重复提交：服务端返回同一请求，未重复发送。' : '已登记发送请求（尚未发送），等待本机桌面端领取并回执。',
      requestId: data.id,
      state: data.state || 'pending',
    };
    if (state.selectedId === memberId) renderSelected({ preserveFocus: false });
    const current = await refreshChatRequest(data.id, officeKey);
    if (!current || !['delivered', 'failed', 'uncertain', 'cancelled'].includes(current.state)) {
      pollChatRequest(data.id, officeKey, memberId);
    }
  } catch (error) {
    draft.submitting = false;
    if (error?.name === 'AbortError') {
      draft.result = { tone: 'warning', message: '登记超时：结果未知，可能已登记。请重新检测回执，不要用新请求编号重复发送。' };
    } else if (error.status === 401) {
      resetOperatorVerification();
      state.operator.error = '凭证未通过验证或已失效（401）';
      draft.result = { tone: 'error', message: '凭证未通过验证或已失效（401），未登记对话请求。请重新验证操作者凭证。' };
    } else if (error.status === 403) {
      draft.result = { tone: 'error', message: '当前操作者身份不能向该成员发起对话（403），未登记请求。' };
    } else if (error.status === 409 && /chat bridge offline/i.test(error.message)) {
      draft.result = { tone: 'error', message: '未连接：桌面对话桥离线，未登记请求。请先在本机桌面端完成该成员的绑定并启动执行端。' };
      void refreshChatStatus(memberId, { silent: true, force: true });
    } else if (error.status === 409 && /request ID already used/i.test(error.message)) {
      draft.requestId = newRequestId();
      draft.lastSubmittedFingerprint = null;
      draft.result = { tone: 'error', message: '请求编号冲突：同一请求编号被用于不同消息，未登记新请求；已生成新请求编号，请重新提交。' };
    } else if (error.status === 409) {
      draft.result = { tone: 'error', message: `服务端拒绝（409）：${error.message || '请求限制'}；未登记请求。` };
    } else {
      draft.result = { tone: 'warning', message: `结果未知：请求可能已登记，但未收到确认（${error.message || error}）。请重新检测回执，不要新建重复请求。` };
    }
    if (state.selectedId === memberId) renderSelected({ preserveFocus: false });
  } finally {
    draft.submitting = false;
    if (state.selectedId === memberId) renderSelected({ preserveFocus: false });
  }
}

function initControls() {
  $('rotate-left').addEventListener('click', () => {
    setHover(null);
    cameraAutomatic = false;
    camera.yaw -= .3;
    draw();
  });
  $('rotate-right').addEventListener('click', () => {
    setHover(null);
    cameraAutomatic = false;
    camera.yaw += .3;
    draw();
  });
  $('zoom-in').addEventListener('click', () => {
    setHover(null);
    cameraAutomatic = false;
    camera.distance = clamp(camera.distance * .8, 3, 3000);
    draw();
  });
  $('zoom-out').addEventListener('click', () => {
    setHover(null);
    cameraAutomatic = false;
    camera.distance = clamp(camera.distance * 1.25, 3, 3000);
    draw();
  });
  $('reset-camera').addEventListener('click', () => fitCameraForZone(state.zoneKey));
  $('ov-nav-home').addEventListener('click', () => setZone(ALL_ZONE, { push: true, clearMember: true }));
  $('ov-refresh').addEventListener('click', () => { void refreshCurrent({ manual: true }); });
  $('ov-auto-toggle').addEventListener('click', () => setAutoRefresh(!state.autoRefresh));
  $('ov-nav').addEventListener('click', event => {
    const button = event.target.closest('[data-zone]');
    if (!button) return;
    setZone(button.dataset.zone, { push: true, clearMember: true });
  });
  const floorNav = $('ov-floor-nav');
  if (floorNav) {
    floorNav.addEventListener('click', event => {
      const button = event.target.closest('[data-zone]');
      if (!button) return;
      setZone(button.dataset.zone, { push: true, clearMember: true });
    });
  }
  $('ov-roster').addEventListener('click', event => {
    const zoneButton = event.target.closest('[data-roster-zone]');
    if (zoneButton) {
      setZone(zoneButton.dataset.rosterZone, { push: true, clearMember: true });
      return;
    }
    const button = event.target.closest('[data-member-id]');
    if (!button) return;
    selectMember(button.dataset.memberId, { push: true });
  });
  const quickRoster = $('ov-quick-roster');
  if (quickRoster) {
    quickRoster.addEventListener('click', event => {
      const button = event.target.closest('[data-member-id]');
      if (!button) return;
      selectMember(button.dataset.memberId, { push: true });
    });
  }
  $('ov-selected').addEventListener('click', handlePanelClick);
  $('ov-selected').addEventListener('input', handlePanelInput);
  $('ov-selected').addEventListener('submit', event => {
    if (event.target.id === 'ov-job-form') {
      event.preventDefault();
      void submitJob(event.target);
    } else if (event.target.id === 'ov-chat-form') {
      event.preventDefault();
      void submitChat(event.target);
    }
  });
  if (cloudLayer) {
    cloudLayer.addEventListener('click', event => {
      const cloud = event.target.closest?.('[data-cloud-member-id]');
      const bubble = event.target.closest?.('[data-cloud-bubble-member-id]');
      const target = cloud || bubble;
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      const memberId = cloud?.dataset.cloudMemberId || bubble?.dataset.cloudBubbleMemberId;
      if (memberId) openCloudDetailForMember(memberId);
    });
  }
  const cloudModal = $('cloud-detail');
  if (cloudModal) {
    cloudModal.addEventListener('click', event => {
      if (event.target === cloudModal || event.target.closest?.('[data-close-cloud-detail]')) {
        event.preventDefault();
        closeCloudDetail();
        return;
      }
      if (event.target.closest?.('[data-sync-cloud-assistant]')) {
        event.preventDefault();
        const memberId = state.cloudDetailMemberId || state.selectedId;
        if (memberId) void syncCloudAssistantForMember(memberId);
      }
    });
  }
  const toggleNav = $('ov-toggle-nav');
  if (toggleNav) toggleNav.addEventListener('click', () => toggleSidePanel('nav'));
  const toggleDetail = $('ov-toggle-detail');
  if (toggleDetail) toggleDetail.addEventListener('click', () => toggleSidePanel('detail'));
  const finderToggle = $('ov-finder-toggle');
  if (finderToggle) {
    finderToggle.addEventListener('click', () => {
      if (state.finder.open) closeFinder();
      else openFinder();
    });
  }
  const finderInput = $('ov-finder-input');
  if (finderInput) {
    finderInput.addEventListener('input', () => {
      state.finder.query = finderInput.value;
      state.finder.activeIndex = 0;
      renderFinderResults();
    });
    finderInput.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeFinder({ focusToggle: true });
        return;
      }
      const { items } = finderMembers();
      if (!items.length) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        state.finder.activeIndex = (state.finder.activeIndex + 1) % items.length;
        renderFinderResults();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        state.finder.activeIndex = (state.finder.activeIndex - 1 + items.length) % items.length;
        renderFinderResults();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const person = items[state.finder.activeIndex];
        if (person) chooseFinderMember(person.id);
      }
    });
  }
  const finderResults = $('ov-finder-results');
  if (finderResults) {
    finderResults.addEventListener('click', event => {
      const item = event.target.closest('[data-finder-member]');
      if (!item) return;
      event.preventDefault();
      chooseFinderMember(item.dataset.finderMember);
    });
  }
  document.addEventListener('click', event => {
    if (!state.finder.open) return;
    const finder = $('ov-finder');
    if (finder && typeof finder.contains === 'function' && !finder.contains(event.target)) closeFinder();
  });
  $('retry-load').addEventListener('click', () => { void loadAll(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (state.cloudDetailMemberId) {
        closeCloudDetail();
        return;
      }
      if (state.finder.open) {
        closeFinder({ focusToggle: true });
        return;
      }
      if (state.hoverId) setHover(null);
      else if (state.selectedId) clearSelected({ push: true, refit: false });
    }
  });
  window.addEventListener('popstate', () => {
    if (state.layout) applyDeepLinkFromLocation({ initial: false });
  });
  reducedMotion.addEventListener('change', syncAnimation);
  narrowViewport.addEventListener('change', () => {
    applyRegionLabelVisibility();
    if (state.layout) draw();
  });
  document.addEventListener('visibilitychange', () => {
    setHover(null);
    syncAnimation();
    if (document.hidden) {
      clearRefreshTimer();
      stopChatPoll({ note: Boolean(state.chatPoll) });
    } else if (state.autoRefresh && state.layout) {
      scheduleRefresh();
      if (Date.now() - (state.lastRefreshAt || 0) >= AUTO_REFRESH_MS) void refreshCurrent({ manual: false, silent: true });
    }
  });
  const stopBackground = () => {
    clearRefreshTimer();
    stopChatPoll();
    abortRefresh();
  };
  window.addEventListener('pagehide', stopBackground);
  window.addEventListener('beforeunload', stopBackground);
  window.addEventListener('pageshow', () => {
    setHover(null);
    if (state.layout) draw();
  });
  window.addEventListener('blur', () => setHover(null));
  window.addEventListener('resize', () => setHover(null));
  window.addEventListener('scroll', () => setHover(null), true);
  restoreSidePanelPrefs();
  new ResizeObserver(() => {
    if (!state.layout) return;
    if (cameraAutomatic) fitCameraForZone(state.zoneKey);
    else draw();
  }).observe(scene);
}

async function ensureScene() {
  if (officeScene) return true;
  if (state.webglError) return false;
  try {
    const { createOfficeScene } = await import('/preview/office-scene.js');
    officeScene = createOfficeScene(canvas, () => {
      if (state.layout) draw();
    });
    $('fallback').hidden = true;
    document.body.dataset.webgl = 'ready';
    return true;
  } catch (error) {
    console.warn('Could not initialize campus overview 3D scene', error);
    state.webglError = error?.message || String(error);
    officeScene = null;
    $('fallback').hidden = false;
    document.body.dataset.webgl = 'unavailable';
    return false;
  }
}

async function loadAll({ preserve = null, fromRefresh = false } = {}) {
  const version = ++state.loadVersion;
  state.viewVersion += 1;
  stopChatPoll();
  clearRefreshTimer();
  abortRefresh();
  state.loading = true;
  state.error = null;
  state.notice = '';
  state.noticeKind = '';
  state.avatarError = false;
  state.webglError = null;
  state.selectedId = null;
  state.hoverId = null;
  state.panelView = 'summary';
  state.taskSummaries = new Map();
  state.chatStatuses = new Map();
  state.zoneGeneratedAt = null;
  state.directoryGeneratedAt = null;
  document.body.dataset.state = 'loading';
  $('loading').hidden = false;
  $('error').hidden = true;
  $('empty').hidden = true;
  $('fallback').hidden = true;
  $('loading-bar').style.width = '0%';
  $('loading-text').textContent = '读取组织总览…';
  $('loading-detail').textContent = '';
  $('ov-connection').textContent = '正在读取组织目录…';
  $('ov-connection').classList.remove('is-error');
  $('ov-source-badge').className = 'ov-badge';
  $('ov-source-badge').textContent = '连接中';
  updateAutoRefreshButton();
  renderUpdated();
  renderBanner();
  try {
    const directory = await loadCampusDirectory(api, {
      limit: DIRECTORY_PAGE_LIMIT,
      onProgress: progress => { if (version === state.loadVersion) setLoadingProgress(progress); },
    });
    if (version !== state.loadVersion) return;
    const layout = buildCampusLayout(directory);
    state.directory = directory;
    state.layout = layout;
    state.memberById = new Map(layout.people.map(person => [person.id, person]));
    state.memberByOfficeKey = new Map(layout.people.map(person => [person.officeKey, person]));
    renderFinderResults();
    state.directoryGeneratedAt = directory.directoryGeneratedAt || directory.generatedAt || null;
    state.zoneGeneratedAt = state.directoryGeneratedAt;
    state.lastRefreshAt = Date.now();
    state.lastRefreshError = '';
    state.loading = false;
    state.zoneKey = ALL_ZONE;
    state.activeZone = resolveCampusZone(layout, ALL_ZONE);
    document.body.dataset.state = layout.people.length ? 'ready' : 'empty';
    document.body.dataset.memberCount = String(layout.people.length);
    document.body.dataset.employeeCount = String(directory.employees.length);
    document.body.dataset.talentCount = String(directory.talentPool.length);
    $('loading').hidden = true;
    $('ov-connection').textContent = '已连接';
    renderSource();
    renderNav();
    renderRoster();
    renderSelected();
    renderScope();
    const sceneReady = await ensureScene();
    if (version !== state.loadVersion) return;
    if (!layout.people.length) {
      $('empty-text').textContent = '组织总览与分页目录均为 0 位成员；未显示任何虚构角色或占位员工。';
      $('empty').hidden = false;
      if (sceneReady) {
        initOverlayLabels();
        fitCameraForZone(ALL_ZONE);
      }
      syncAnimation();
      scheduleRefresh();
      return;
    }
    if (sceneReady) initOverlayLabels();
    if (preserve?.officeKey) {
      const member = state.memberByOfficeKey.get(preserve.officeKey) || null;
      const zone = (preserve.zoneKey && resolveCampusZone(layout, preserve.zoneKey))
        || (member ? resolveCampusZone(layout, zoneForMember(layout, member)) : resolveCampusZone(layout, ALL_ZONE));
      state.zoneKey = zone?.key || ALL_ZONE;
      state.activeZone = zone || resolveCampusZone(layout, ALL_ZONE);
      state.selectedId = member ? member.id : null;
      state.panelView = 'summary';
      if (member) ensureDetailPanelVisible();
      state.notice = '';
      state.noticeKind = '';
      renderSource();
      renderNav();
      renderRoster();
      renderSelected();
      renderScope();
      if (member && state.zoneKey === ALL_ZONE) focusMember(member);
      else fitCameraForZone(state.zoneKey);
      const canonical = urlWithEmbedHash(buildCampusDeepLink({
        zone: state.zoneKey,
        memberKey: member?.officeKey || null,
        panel: member ? state.panelView : 'summary',
      }));
      if (location.pathname + location.search + String(location.hash || '') !== canonical) history.replaceState({}, '', canonical);
    } else {
      applyDeepLinkFromLocation({ initial: true });
    }
    syncAnimation();
    scheduleRefresh();
  } catch (error) {
    if (version !== state.loadVersion) return;
    state.loading = false;
    state.error = error;
    state.directory = null;
    state.layout = null;
    state.memberById = new Map();
    state.memberByOfficeKey = new Map();
    renderFinderResults();
    state.lastRefreshError = '';
    document.body.dataset.state = 'error';
    document.body.dataset.memberCount = '0';
    document.body.dataset.employeeCount = '0';
    document.body.dataset.talentCount = '0';
    $('loading').hidden = true;
    $('error').hidden = false;
    $('empty').hidden = true;
    $('error-text').textContent = error?.message || String(error);
    $('ov-connection').textContent = '连接失败';
    $('ov-connection').classList.add('is-error');
    renderSource();
    renderNav();
    renderRoster();
    renderSelected();
    renderScope();
    renderUpdated();
  }
}

window.__CAMPUS_OVERVIEW__ = {
  snapshot() {
    const selected = selectedMember();
    const zone = state.layout ? activeZone() : null;
    return {
      state: document.body.dataset.state,
      zone: state.zoneKey,
      zoneKind: zone?.kind || null,
      selectedOfficeKey: selected?.officeKey || null,
      selectedMemberId: selected?.memberId || null,
      hoverMemberId: state.hoverId || null,
      hoverOfficeKey: state.hoverId ? (state.memberById.get(state.hoverId)?.officeKey || null) : null,
      panelView: state.panelView,
      panels: { nav: state.sidePanels.nav !== false, detail: state.sidePanels.detail !== false },
      floors: (state.layout?.floors || []).map(floor => ({
        id: floor.id,
        code: floor.code,
        name: floor.name,
        kind: floor.kind,
        zoneKey: floor.zoneKey,
        memberCount: floor.memberCount,
        managerTitle: floor.managerRoom?.title || null,
        managerName: floor.managerRoom?.displayName || null,
        managerVacant: floor.managerRoom?.vacant === true,
        managerLinks: (floor.managerRoom?.links || []).map(link => link.officeKey),
        departments: (floor.departments || []).map(dept => dept.name),
      })),
      currentFloor: floorForZone(state.layout || { floors: [] }, state.zoneKey)?.code || null,
      floorNavHtml: $('ov-floor-nav')?.innerHTML || '',
      finder: {
        open: state.finder.open,
        query: state.finder.query,
        activeIndex: state.finder.activeIndex,
        total: finderMembers().total,
        shown: finderMembers().items.length,
      },
      sceneSize: {
        width: Number(scene.clientWidth) || 0,
        height: Number(scene.clientHeight) || 0,
        drawnWidth: Number(canvas.dataset.drawWidth) || 0,
        drawnHeight: Number(canvas.dataset.drawHeight) || 0,
      },
      autoRefresh: state.autoRefresh,
      lastRefreshAt: state.lastRefreshAt,
      operatorKind: state.operator.verified ? (state.operator.identity?.kind || (state.operator.legacy ? 'legacy' : 'unknown')) : null,
      counts: state.layout ? {
        total: state.layout.people.length,
        employees: state.layout.people.filter(person => !person.inTalentPool).length,
        talentPool: state.layout.people.filter(person => person.inTalentPool).length,
        visiblePeople: sceneLayoutForZone(state.layout, state.zoneKey).people.length,
        visibleRooms: sceneLayoutForZone(state.layout, state.zoneKey).rooms.length,
        markers: Number(canvas.dataset.markerCount || 0),
        poolMarkers: Number(canvas.dataset.poolMarkerCount || 0),
        detailed: Number(canvas.dataset.detailedCount || 0),
        rendered: Number(canvas.dataset.renderedPeople || 0),
      } : null,
      pages: state.directory?.pages || null,
      taskSummaryCount: selected ? (state.taskSummaries.get(selected.officeKey)?.jobs?.length ?? 0) : 0,
      cloudRender: state.cloudRender,
      cloudDetailMemberId: state.cloudDetailMemberId || null,
      cloudAssistant: selected ? (() => {
        const view = cloudAssistantFor(selected);
        return {
          officeKey: selected.officeKey,
          status: view.status,
          source: view.source || null,
          textLength: view.isMessage ? view.message.text.length : 0,
          hasMessage: view.isMessage,
          loginRequired: view.loginRequired === true,
        };
      })() : null,
      error: state.error ? String(state.error.message || state.error) : null,
    };
  },
};

updateAutoRefreshButton();
initCanvasEvents();
initControls();

function updatePendingPromptBanner(list) {
  const items = Array.isArray(list) ? list.filter((item) => item && Array.isArray(item.prompts) && item.prompts.length) : [];
  const total = items.reduce((sum, item) => sum + item.prompts.length, 0);
  const link = document.getElementById('ov-prompts-link');
  const count = document.getElementById('ov-prompts-count');
  const banner = document.getElementById('ov-prompt-banner');
  if (link) link.hidden = total === 0;
  if (count) count.textContent = String(total);
  if (!banner) return;
  if (!total) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }
  const names = items.slice(0, 4).map((item) => item.alias).join('、');
  banner.hidden = false;
  banner.innerHTML = `<strong>待你处理：</strong>${esc(names)}${items.length > 4 ? ` 等 ${items.length} 个账号` : ''} 有 ${total} 个选择/授权在等您 → <a href="/campus-prompts.html">查看并选择</a>`;
}

async function initElectronDesktop() {
  const desktop = electronDesktop();
  if (!desktop) return;
  document.body.dataset.desktop = 'electron';
  if (typeof desktop.listPrompts === 'function') {
    const refreshPrompts = async (list) => {
      let data = list;
      if (!Array.isArray(data)) {
        try { data = await desktop.listPrompts(); } catch { data = []; }
      }
      updatePendingPromptBanner(data);
    };
    if (typeof desktop.onPromptsChanged === 'function') desktop.onPromptsChanged((list) => { void refreshPrompts(list); });
    void refreshPrompts();
  }
  if (typeof desktop.onCloudAssistantChanged === 'function') {
    desktop.onCloudAssistantChanged((payload) => {
      const accountUuid = String(payload?.accountUuid || '').trim().toLowerCase();
      if (!accountUuid || !payload?.state) return;
      for (const [officeKey, boundUuid] of state.cloudAccountByOfficeKey) {
        if (boundUuid !== accountUuid) continue;
        state.cloudAssistantByOfficeKey.set(officeKey, normalizeCloudAssistantState(payload.state));
        if (selectedMember()?.officeKey === officeKey) renderSelected({ preserveFocus: true });
        if (state.cloudDetailMemberId && state.memberById.get(state.cloudDetailMemberId)?.officeKey === officeKey) renderCloudDetail();
        if (state.layout) draw();
      }
    });
  }
  const button = document.getElementById('ov-accounts-btn');
  if (button) {
    button.hidden = false;
    button.addEventListener('click', () => { void desktop.openAccountManager(); });
  }
  const settingsButton = document.getElementById('ov-settings-btn');
  if (settingsButton) {
    settingsButton.hidden = false;
    settingsButton.addEventListener('click', () => { void desktop.openSettings?.(); });
  }
  if (!state.operator.token && typeof desktop.operatorToken === 'function') {
    try {
      const token = String((await desktop.operatorToken()) || '').trim();
      if (/^[a-f0-9]{64}$/i.test(token)) {
        state.operator.token = token;
        void verifyOperator({ silent: true });
      }
    } catch { /* ignore */ }
  }
}

void initElectronDesktop();
void loadAll();
