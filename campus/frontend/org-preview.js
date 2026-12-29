import {
  orgEscape as esc,
  orgStatsText,
  orgDeptRowMarkup,
  orgPersonName,
  orgMemberRoleLabel,
} from '/preview/office-org-view.js';
import { officeStudioHref } from '/src/office-identity.js';

const $ = id => document.getElementById(id);
const TOKEN_KEY = 'campus.org.adminToken';
const statusLabels = {
  ready: '确认可用', busy: '忙碌', offline: '离线/未知', disabled: '停用',
  queued: '排队', leased: '已分配', running: '执行中', uncertain: '待核实',
  succeeded: '完成', failed: '失败', cancelled: '取消',
};
const capabilityLabels = {
  execute: '云端执行', claim: '领取任务', dispatch: '可被派单', meeting: '可参会', chat: '绑定账号会话',
};
const phaseLabels = { opening: '开场', report: '汇报', discussion: '讨论', minutes: '纪要' };
const meetingStateLabels = { active: '进行中', finished: '已结束', interrupted: '已中止' };
const state = {
  overview: null,
  selection: { type: 'overview' },
  detail: null,
  officeKey: null,
  office: null,
  token: '',
  memberToken: '',
  memberSelf: null,
  rooms: [],
  meetings: [],
  meetingCandidates: [],
  meetingsError: '',
};
let actionBusy = false;

try { state.token = sessionStorage.getItem(TOKEN_KEY) || ''; } catch { /* ignore */ }
try { state.memberToken = sessionStorage.getItem('campus.org.memberToken') || ''; } catch { /* ignore */ }

function notice(message, error = false) {
  const el = $('org-notice');
  el.textContent = message;
  el.classList.toggle('error', error);
}

function sourceInfo() {
  const source = state.overview?.source || {};
  const dataKind = ['demo', 'real'].includes(source.dataKind) ? source.dataKind : 'unconfigured';
  return {
    dataKind,
    demo: dataKind === 'demo',
    connectors: Number(source.realMuseConnectors) || 0,
  };
}

function renderSource() {
  const { dataKind, connectors } = sourceInfo();
  const badge = $('org-source-badge');
  badge.className = 'org-badge is-' + dataKind;
  badge.textContent = dataKind === 'demo' ? '演示数据（合成）'
    : dataKind === 'real' ? '真实来源声明' : '未声明来源';
  const banner = $('org-banner');
  banner.className = 'org-banner is-' + dataKind;
  const lead = dataKind === 'demo'
    ? '本地演示数据：当前成员是合成 Muse，不代表真实账号；真实 Muse 连接器尚未接入。'
    : dataKind === 'real'
      ? `真实来源声明（CAMPUS_ORG_SOURCE=real）。已绑定 Muse 连接器 ${connectors} 位（在线状态见成员列表）；全部离线仍按真实来源显示，不会自动降级为演示。`
      : '未声明数据来源：当前是本地隔离链路，可能是合成/演示数据。请在启动时设置 CAMPUS_ORG_SOURCE=real 或 demo。';
  banner.textContent = `${lead} 本页只读取最小组织投影，不含账号 UUID、私聊正文、任务正文、结果或 owner token。`;
}

function renderSummary() {
  const el = $('org-summary');
  const overview = state.overview;
  if (!overview) {
    el.innerHTML = '<p class="help">加载组织计数中…</p>';
    return;
  }
  const t = overview.totals;
  const directCount = overview.direct?.departments?.length ?? 0;
  el.innerHTML = `<div class="org-totals">
    <span>品牌子公司 <strong>${t.companies}</strong> 家</span>
    <span>集团直属部门 <strong>${directCount}</strong> 个</span>
    <span>在岗 <strong>${t.members}</strong> 人</span>
    <span>待聘 <strong>${t.talentPool}</strong> 位</span>
    <span>在线 <strong>${t.online}</strong> 位</span>
    <span>未完结任务 <strong>${t.openJobs}</strong></span>
    <span>进行中会议 <strong>${t.activeMeetings}</strong></span>
  </div>
  <p class="help">总览接口只返回计数与部门摘要；进入部门才按页加载成员，进入 3D 工作室才加载单个成员。</p>`;
}

function allDepartments() {
  const overview = state.overview;
  if (!overview) return [];
  const rows = [];
  for (const company of overview.companies || []) {
    for (const dept of company.departments || []) {
      rows.push({ id: dept.id, name: dept.name, companyName: company.name });
    }
  }
  for (const dept of overview.direct?.departments || []) {
    rows.push({ id: dept.id, name: dept.name, companyName: '集团直属' });
  }
  return rows;
}

function findCompany(id) {
  return (state.overview?.companies || []).find(company => company.id === id) || null;
}

function findDepartment(id) {
  for (const company of state.overview?.companies || []) {
    const dept = (company.departments || []).find(item => item.id === id);
    if (dept) return { department: dept, company };
  }
  const direct = (state.overview?.direct?.departments || []).find(item => item.id === id);
  return direct ? { department: direct, company: null } : null;
}

function deptRowMarkup(dept, companyName) {
  const heads = (Array.isArray(dept.heads) ? dept.heads : dept.head ? [dept.head] : [])
    .map(orgPersonName).filter(Boolean);
  return orgDeptRowMarkup({
    department: dept,
    companyName,
    stats: dept.stats,
    canManage: false,
    companies: [],
    headName: heads.join('、'),
    esc,
  });
}

function managerLine(company) {
  const manager = company.manager;
  if (!manager) return '<small class="org-manager org-manager-missing">公司经理：未指定</small>';
  const studio = officeStudioHref({
    officeKey: manager.officeKey,
    zone: `company:${company.id}`,
    memberKey: manager.officeKey,
  }) || `/office3d.html?officeKey=${encodeURIComponent(manager.officeKey)}`;
  return `<small class="org-manager">公司经理：${esc(manager.displayName)}
    <a class="org-studio-link" href="${esc(studio)}" data-enter-studio3d="${esc(manager.officeKey)}">进入 3D 工作室</a>
    <a class="org-manager-link" href="/office/${encodeURIComponent(manager.officeKey)}" data-open-office="${esc(manager.officeKey)}">成员资料</a>
  </small>`;
}

function renderOverviewCards() {
  const overview = state.overview;
  const el = $('org-overview');
  if (!overview) {
    el.innerHTML = '';
    return;
  }
  const companyCards = (overview.companies || []).map(company => {
    const departments = company.departments || [];
    return `<article class="org-card">
      <button type="button" class="org-card-title" data-org-open-company="${esc(company.id)}">${esc(company.name)}</button>
      ${managerLine(company)}
      <small>${departments.length} 个部门 · ${orgStatsText(company.stats)}</small>
      <div class="org-dept-list">${departments.map(dept => deptRowMarkup(dept, company.name)).join('') || '<p class="help">该品牌子公司暂无部门。</p>'}</div>
    </article>`;
  }).join('');
  const direct = overview.direct || { departments: [], stats: { people: 0, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 } };
  const directCard = `<article class="org-card">
    <button type="button" class="org-card-title" data-org-open-direct ${direct.departments.length ? '' : 'disabled'}>集团直属</button>
    <small>不归属任何品牌子公司 · ${direct.departments.length} 个部门 · ${orgStatsText(direct.stats)}</small>
    <div class="org-dept-list">${direct.departments.map(dept => deptRowMarkup(dept, '集团直属')).join('') || '<p class="help">暂无集团直属部门。</p>'}</div>
  </article>`;
  const poolCount = overview.talentPool?.memberCount ?? 0;
  const poolCard = `<article class="org-card org-pool">
    <button type="button" class="org-card-title" data-org-open-pool>人才招聘市场</button>
    <small>${poolCount} 位未分配 Muse · 不参与普通派单、借调或会议</small>
    <p class="help">待聘 Muse 保留专属办公室身份与个人历史，但未分配前不能领取任务，也不具备经理权限。</p>
  </article>`;
  el.innerHTML = (companyCards || '<p class="org-empty">暂无品牌子公司。可在下方管理区创建。</p>')
    + directCard + poolCard;
}

function memberRowMarkup(member, department) {
  const company = member.companyId ? findCompany(member.companyId) : null;
  const companyManagerId = company?.manager?.memberId ?? null;
  const roleLabel = orgMemberRoleLabel(member, {
    departmentId: department?.id ?? null,
    companyManagerId,
  });
  const statusLabel = statusLabels[member.status] || member.status || '未知';
  let homeNote = '';
  if (member.inTalentPool) homeNote = '待聘（无派单/会议权限）';
  else if (department && member.departmentId !== department.id) {
    homeNote = `来自 ${member.departmentName || '—'}${member.effectiveDepartmentId === department.id ? '（借调中）' : ''}`;
  }
  const providerNote = member.providerId !== 'muse' ? ` · ${member.providerId}（本批仅 Muse 可执行）` : '';
  let zone = 'all';
  if (member.inTalentPool) zone = 'talent';
  else if (department?.id) zone = `department:${department.id}`;
  else if (member.effectiveDepartmentId || member.departmentId) zone = `department:${member.effectiveDepartmentId || member.departmentId}`;
  else if (member.companyId) zone = `company:${member.companyId}`;
  const studio = officeStudioHref({ officeKey: member.officeKey, zone, memberKey: member.officeKey })
    || `/office3d.html?officeKey=${encodeURIComponent(member.officeKey)}`;
  const actions = [
    `<a class="org-studio-link" href="${esc(studio)}" data-enter-studio3d="${esc(member.officeKey)}">进入 3D 工作室</a>`,
    `<a class="org-office-link" href="/office/${encodeURIComponent(member.officeKey)}" data-open-office="${esc(member.officeKey)}">成员资料</a>`,
  ];
  if (state.token && member.role === 'manager' && member.companyId) {
    if (member.isCompanyManager) {
      actions.push(`<button type="button" data-clear-company-manager="${esc(member.companyId)}">取消公司经理</button>`);
    } else {
      actions.push(`<button type="button" data-set-company-manager="${esc(member.memberId)}" data-company-id="${esc(member.companyId)}">设为公司经理</button>`);
    }
  }
  return `<div class="entry org-person">
    <strong>${esc(member.displayName)}</strong>
    <small>${esc(roleLabel)} · ${esc(statusLabel)} · ${member.enabled ? '已启用' : '已停用'}${homeNote ? ` · ${esc(homeNote)}` : ''}${providerNote}</small>
    <div class="org-person-actions">${actions.join('')}</div>
  </div>`;
}

function loadMoreMarkup() {
  const detail = state.detail;
  if (!detail) return '';
  if (!detail.hasMore) return `<p class="help">已显示全部 ${detail.total} 位成员。</p>`;
  return `<button type="button" class="org-load-more" data-load-more>加载更多（已显示 ${detail.items.length} / ${detail.total}）</button>`;
}

function poolHireFormMarkup() {
  if (!state.token) return '<p class="help">雇佣/退回等写操作需要本地管理员令牌。</p>';
  const departments = allDepartments();
  const items = state.detail?.items || [];
  return `<form id="org-pool-hire-form" class="org-inline">
    <h3>从人才市场雇佣</h3>
    <label>目标部门（品牌子公司或集团直属）
      <select name="departmentId" required>${departments.map(dept =>
        `<option value="${esc(dept.id)}">${esc(dept.companyName)} / ${esc(dept.name)}</option>`).join('')}</select>
    </label>
    <label>待聘 Muse
      <select name="memberId" required>${items.filter(member => member.inTalentPool && member.enabled)
        .map(member => `<option value="${esc(member.memberId)}">${esc(member.displayName)}</option>`).join('')}</select>
    </label>
    <button type="submit" ${items.some(member => member.inTalentPool && member.enabled) ? '' : 'disabled'}>雇佣到所选部门</button>
    <p class="help">雇佣只改变归属部门；内部成员 ID、办公室 key、Worker Token 与历史保持不变。</p>
  </form>`;
}

function renderDetail() {
  const detailEl = $('org-detail');
  const overviewEl = $('org-overview');
  if (state.selection.type === 'overview') {
    overviewEl.hidden = false;
    detailEl.hidden = true;
    detailEl.innerHTML = '';
    return;
  }
  overviewEl.hidden = true;
  detailEl.hidden = false;
  const selection = state.selection;
  if (selection.type === 'company') {
    const company = findCompany(selection.id);
    if (!company) { state.selection = { type: 'overview' }; render(); return; }
    detailEl.innerHTML = `<div><h3>${esc(company.name)}</h3>
      ${managerLine(company)}
      <p>品牌子公司 · ${company.departments.length} 个部门 · ${orgStatsText(company.stats)}</p></div>
      <div class="org-dept-list">${company.departments.map(dept => deptRowMarkup(dept, company.name)).join('') || '<p class="help">该品牌子公司暂无部门。</p>'}</div>`;
    return;
  }
  if (selection.type === 'direct') {
    const direct = state.overview.direct;
    detailEl.innerHTML = `<div><h3>集团直属部门</h3>
      <p>不归属任何品牌子公司 · ${direct.departments.length} 个部门 · ${orgStatsText(direct.stats)}</p></div>
      <div class="org-dept-list">${direct.departments.map(dept => deptRowMarkup(dept, '集团直属')).join('') || '<p class="help">暂无集团直属部门。</p>'}</div>`;
    return;
  }
  if (selection.type === 'department') {
    const found = findDepartment(selection.id);
    if (!found) { state.selection = { type: 'overview' }; render(); return; }
    const { department, company } = found;
    const heads = (Array.isArray(department.heads) ? department.heads : department.head ? [department.head] : [])
      .map(orgPersonName).filter(Boolean);
    const companyName = company?.name ?? '集团直属';
    const items = state.detail?.items || [];
    const membersMarkup = state.detail
      ? (items.map(member => memberRowMarkup(member, department)).join('') || '<p class="org-empty">该部门暂无成员。</p>') + loadMoreMarkup()
      : '<p class="help">加载成员中…</p>';
    detailEl.innerHTML = `<div><h3>${esc(department.name)}</h3>
      <p>${esc(companyName)} · ${orgStatsText(department.stats)}</p>
      <p>部门负责人：${esc(heads.join('、') || '未指定')}</p></div>
      <div class="entries">${membersMarkup}</div>`;
    return;
  }
  if (selection.type === 'talentPool') {
    const count = state.overview.talentPool?.memberCount ?? 0;
    const items = state.detail?.items || [];
    const membersMarkup = state.detail
      ? (items.map(member => memberRowMarkup(member, null)).join('') || '<p class="org-empty">暂无未分配的 Muse。</p>') + loadMoreMarkup()
      : '<p class="help">加载待聘 Muse 中…</p>';
    detailEl.innerHTML = `<div><h3>人才招聘市场</h3>
      <p>未分配 Muse · ${count} 位 · 不参与普通部门派单</p></div>
      ${poolHireFormMarkup()}
      <div class="entries">${membersMarkup}</div>`;
  }
}

function renderOffice() {
  const el = $('office-view');
  if (!state.office) {
    el.innerHTML = '<p class="help">加载专属办公室…</p>';
    return;
  }
  const office = state.office;
  const roleLabel = orgMemberRoleLabel(office, {
    departmentId: office.departmentId,
    companyManagerId: office.isCompanyManager ? office.memberId : null,
  });
  const statusLabel = statusLabels[office.status] || office.status || '未知';
  const affiliation = office.affiliation || {};
  const affiliationLabel = affiliation.type === 'brand' ? '品牌子公司'
    : affiliation.type === 'direct' ? '集团直属' : '人才招聘市场（待聘）';
  const affiliationDetail = affiliation.type === 'talent_pool'
    ? '尚未分配部门；不能领取任务、借调或参会，也不具备经理权限。'
    : `${affiliation.companyName ?? '集团直属'} / ${affiliation.departmentName ?? '—'}`;
  const managed = (office.managedDepartments || []).map(dept => dept.name).join('、') || '无';
  const caps = Object.entries(office.capabilities || {}).map(([key, value]) =>
    `<span class="capability ${value ? '' : 'is-off'}">${esc(capabilityLabels[key] || key)}：${value ? '可用' : '不可用'}</span>`).join('');
  let officeZone = 'all';
  if (office.inTalentPool || affiliation.type === 'talent_pool') officeZone = 'talent';
  else if (office.effectiveDepartmentId || office.departmentId || affiliation.departmentId) {
    officeZone = `department:${office.effectiveDepartmentId || office.departmentId || affiliation.departmentId}`;
  } else if (office.companyId || affiliation.companyId) {
    officeZone = `company:${office.companyId || affiliation.companyId}`;
  }
  const studioHref = officeStudioHref({ officeKey: office.officeKey, zone: officeZone, memberKey: office.officeKey })
    || `/office3d.html?officeKey=${encodeURIComponent(office.officeKey)}`;
  const enter3d = `<a data-enter-office3d="${esc(office.officeKey)}" href="${esc(studioHref)}" style="display:inline-block;padding:6px 11px;border:1px solid #68a99b;border-radius:8px;background:#246b60;color:#eef8f4;text-decoration:none;font-weight:600">进入 3D 工作室</a>`;
  const actions = [];
  if (state.token) {
    if (office.inTalentPool) {
      const departments = allDepartments();
      actions.push(`<form id="org-office-hire-form" class="org-inline">
        <label>雇佣到目标部门（品牌子公司或集团直属）
          <select name="departmentId" required>${departments.map(dept =>
            `<option value="${esc(dept.id)}">${esc(dept.companyName)} / ${esc(dept.name)}</option>`).join('')}</select>
        </label>
        <button type="submit">雇佣该 Muse</button>
      </form>`);
    } else {
      actions.push(`<button type="button" data-return-member="${esc(office.memberId)}">退回人才市场</button>`);
    }
  } else {
    actions.push('<p class="help">写操作（雇佣/退回）需要本地管理员令牌；当前只读。</p>');
  }
  el.innerHTML = `<div class="org-head">
      <div><h2>${esc(office.displayName)} 的专属办公室</h2>
        <p class="help">${esc(roleLabel)} · ${esc(statusLabel)} · ${office.enabled ? '已启用' : '已停用'} · 提供者 ${esc(office.providerId)}</p></div>
      <span class="org-key office-key">${esc(office.officeKey)}</span>
    </div>
    <div class="office-meta">
      <div class="entry"><strong>归属</strong><small>${esc(affiliationLabel)}</small><p>${esc(affiliationDetail)}</p></div>
      <div class="entry"><strong>管理范围</strong><small>公司经理：${office.isCompanyManager ? '是' : '否'} · 部门负责人：${office.isDepartmentHead ? '是' : '否'}</small><p>管理部门：${esc(managed)}</p></div>
      <div class="entry"><strong>能力（现有厂商适配点）</strong><div class="capabilities">${caps}</div></div>
    </div>
    <p class="help">办公室路由契约：<code>/office/${esc(office.officeKey)}</code> · API：<code>/api/campus/org/offices/${esc(office.officeKey)}</code>。该 key 由内部成员 ID 派生，雇佣、换岗、借调、退回人才市场都不改变。账号映射只在服务端按 providerId + accountUuid 使用，本投影不返回账号 UUID。</p>
    <div class="office-actions">${enter3d}${actions.join('')}</div>
    <p class="help">派单、单聊、共享会议室 UI 属于第二阶段接入；本页只展示能力标记，不展示不可用/失效按钮。</p>`;
}

function renderAuth() {
  const hasToken = Boolean(state.token);
  $('org-auth-state').textContent = hasToken ? '已提供本地管理员令牌（仅当前标签页）' : '当前只读';
  const admin = $('org-admin');
  admin.hidden = !hasToken || Boolean(state.officeKey);
  if (hasToken) {
    const select = $('org-dept-company');
    const companies = state.overview?.companies || [];
    const current = select.value;
    select.innerHTML = '<option value="">集团直属（不归属子公司）</option>'
      + companies.map(company => `<option value="${esc(company.id)}">${esc(company.name)}</option>`).join('');
    if ([...select.options].some(option => option.value === current)) select.value = current;
  }
}

function render() {
  const isOffice = Boolean(state.officeKey);
  $('org-view').hidden = isOffice;
  $('office-view').hidden = !isOffice;
  $('org-back').textContent = isOffice ? '← 返回集团组织' : '← 集团总览';
  renderSource();
  renderSummary();
  if (isOffice) {
    $('org-admin').hidden = true;
    renderOffice();
  } else {
    renderOverviewCards();
    renderDetail();
    renderAuth();
  }
}

async function api(path, { method = 'GET', body, admin = false, member = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (admin) {
    if (!state.token) throw new Error('需要本地管理员令牌');
    headers.Authorization = 'Bearer ' + state.token;
  }
  if (member) {
    if (!state.memberToken) throw new Error('需要成员 Worker Token');
    headers.Authorization = 'Bearer ' + state.memberToken;
  }
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  let data = {};
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) {
    if (res.status === 401 && admin) throw new Error('管理员令牌未通过验证');
    if (res.status === 401 && member) throw new Error('成员 Worker Token 未通过验证');
    throw new Error(data.message || data.error || `请求失败 ${res.status}`);
  }
  return data;
}

async function loadOverview() {
  const overview = await api('/api/campus/org/overview');
  state.overview = overview;
  $('org-connection').textContent = '已连接';
  $('org-connection').classList.remove('error');
  render();
}

async function loadMemberPage(scope, id, cursor) {
  const query = new URLSearchParams({ limit: '20' });
  if (cursor) query.set('cursor', cursor);
  const path = scope === 'department'
    ? `/api/campus/org/departments/${encodeURIComponent(id)}/members`
    : '/api/campus/org/talent-pool/members';
  const page = await api(path + '?' + query.toString());
  if (!state.detail || state.detail.scope !== scope || state.detail.id !== id) {
    state.detail = {
      scope, id, items: [], total: page.total, hasMore: page.hasMore, nextCursor: page.nextCursor,
    };
  }
  const seen = new Set(state.detail.items.map(member => member.memberId));
  state.detail.items.push(...page.items.filter(member => !seen.has(member.memberId)));
  state.detail.total = page.total;
  state.detail.hasMore = page.hasMore;
  state.detail.nextCursor = page.nextCursor;
}

async function reloadSelection() {
  if (state.selection.type === 'department') {
    state.detail = null;
    await loadMemberPage('department', state.selection.id);
  } else if (state.selection.type === 'talentPool') {
    state.detail = null;
    await loadMemberPage('talent_pool', null);
  }
  render();
}

async function selectDepartment(id) {
  state.officeKey = null;
  state.office = null;
  state.selection = { type: 'department', id };
  state.detail = null;
  history.pushState({}, '', '/org-preview.html');
  render();
  try {
    await loadMemberPage('department', id);
  } catch (error) {
    notice(error.message, true);
  }
  render();
}

async function selectPool() {
  state.officeKey = null;
  state.office = null;
  state.selection = { type: 'talentPool' };
  state.detail = null;
  history.pushState({}, '', '/org-preview.html');
  render();
  try {
    await loadMemberPage('talent_pool', null);
  } catch (error) {
    notice(error.message, true);
  }
  render();
}

function selectCompany(id) {
  state.officeKey = null;
  state.office = null;
  state.selection = { type: 'company', id };
  state.detail = null;
  history.pushState({}, '', '/org-preview.html');
  render();
}

function selectDirect() {
  state.officeKey = null;
  state.office = null;
  state.selection = { type: 'direct' };
  state.detail = null;
  history.pushState({}, '', '/org-preview.html');
  render();
}

function goHome(push = true) {
  state.officeKey = null;
  state.office = null;
  state.selection = { type: 'overview' };
  state.detail = null;
  if (push) history.pushState({}, '', '/org-preview.html');
  render();
}

function officeKeyFromLocation() {
  const pathMatch = location.pathname.match(/^\/office\/(muse_[0-9a-f]{24})\/?$/);
  if (pathMatch) return pathMatch[1];
  const hashMatch = location.hash.match(/^#\/office\/(muse_[0-9a-f]{24})$/);
  return hashMatch ? hashMatch[1] : null;
}

async function loadOffice() {
  if (!state.officeKey) return;
  try {
    state.office = await api('/api/campus/org/offices/' + encodeURIComponent(state.officeKey));
    notice('');
  } catch (error) {
    state.office = null;
    notice(error.message, true);
  }
  render();
}

async function openOffice(officeKey, push = true) {
  state.officeKey = officeKey;
  state.office = null;
  if (push) history.pushState({ officeKey }, '', '/office/' + officeKey);
  render();
  await loadOffice();
}

async function loadMore() {
  if (actionBusy || !state.detail?.hasMore || !state.detail.nextCursor) return;
  actionBusy = true;
  try {
    await loadMemberPage(state.detail.scope, state.detail.id, state.detail.nextCursor);
    render();
  } catch (error) {
    notice(error.message, true);
  } finally {
    actionBusy = false;
  }
}

async function runAction(fn, successMessage) {
  if (actionBusy) return;
  actionBusy = true;
  try {
    await fn();
    notice(successMessage);
    await loadOverview();
    if (state.officeKey) await loadOffice();
    else await reloadSelection();
  } catch (error) {
    notice(error.message, true);
  } finally {
    actionBusy = false;
  }
}

async function runMemberAction(fn, successMessage) {
  if (actionBusy) return;
  actionBusy = true;
  try {
    await fn();
    notice(successMessage);
    await loadMeetings();
  } catch (error) {
    notice(error.message, true);
  } finally {
    actionBusy = false;
  }
}

function formFields(form) {
  return Object.fromEntries(new FormData(form));
}

async function handleSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (!['org-company-form', 'org-department-form', 'org-talent-form', 'org-pool-hire-form', 'org-office-hire-form', 'org-meeting-create'].includes(form.id)) return;
  event.preventDefault();
  const fields = formFields(form);
  if (form.id === 'org-company-form') {
    const name = String(fields.name ?? '').trim();
    if (!name) return;
    await runAction(async () => {
      await api('/api/campus/org/companies', { method: 'POST', body: { name }, admin: true });
      form.reset();
    }, '已创建品牌子公司。');
    return;
  }
  if (form.id === 'org-department-form') {
    const name = String(fields.name ?? '').trim();
    if (!name) return;
    await runAction(async () => {
      await api('/api/campus/org/departments', {
        method: 'POST',
        body: { name, companyId: fields.companyId || null, maxOpenTasks: Number(fields.maxOpenTasks) },
        admin: true,
      });
      form.reset();
    }, '已创建部门。');
    return;
  }
  if (form.id === 'org-talent-form') {
    const name = String(fields.name ?? '').trim();
    const accountUuid = String(fields.accountUuid ?? '').trim();
    if (!name || !accountUuid) return;
    await runAction(async () => {
      const result = await api('/api/campus/org/talent-pool/members', {
        method: 'POST',
        body: {
          name, providerId: 'muse', accountUuid, museUuid: accountUuid,
          role: fields.role === 'manager' ? 'manager' : 'employee',
        },
        admin: true,
      });
      $('org-worker-token').value = result.workerToken || '';
      $('org-token-panel').hidden = false;
      form.reset();
    }, '已登记到人才市场；Worker Token 只显示一次。');
    return;
  }
  if (form.id === 'org-pool-hire-form') {
    const memberId = String(fields.memberId ?? '');
    const departmentId = String(fields.departmentId ?? '');
    if (!memberId || !departmentId) return;
    await runAction(async () => {
      await api(`/api/campus/org/talent-pool/members/${encodeURIComponent(memberId)}/hire`, {
        method: 'POST', body: { departmentId }, admin: true,
      });
    }, '已雇佣到所选部门；办公室 key 与历史保持不变。');
    return;
  }
  if (form.id === 'org-office-hire-form') {
    const departmentId = String(fields.departmentId ?? '');
    if (!departmentId || !state.office) return;
    await runAction(async () => {
      await api(`/api/campus/org/talent-pool/members/${encodeURIComponent(state.office.memberId)}/hire`, {
        method: 'POST', body: { departmentId }, admin: true,
      });
    }, '已雇佣到所选部门；办公室 key 与历史保持不变。');
    return;
  }
  if (form.id === 'org-meeting-create') {
    if (!state.memberSelf || state.memberSelf.role !== 'manager') return;
    const scope = fields.scope === 'department' ? 'department' : 'cross_org';
    const participantIds = new FormData(form).getAll('participantIds').map(String).filter(Boolean);
    if (!participantIds.length) {
      notice('请至少邀请一位成员。', true);
      return;
    }
    const body = {
      scope,
      chairId: state.memberSelf.id,
      participantIds,
      title: fields.title,
      agenda: fields.agenda,
      requestId: crypto.randomUUID(),
    };
    if (fields.roomId) body.roomId = fields.roomId;
    if (scope === 'department') body.departmentId = state.memberSelf.departmentId;
    await runMemberAction(async () => {
      await api('/api/campus/org/meetings', { method: 'POST', body, member: true });
      form.reset();
    }, '已召开会议；只有主持人与受邀成员可见。');
  }
}

async function handleClick(event) {
  const officeLink = event.target.closest('[data-open-office]');
  if (officeLink) {
    event.preventDefault();
    await openOffice(officeLink.dataset.openOffice);
    return;
  }
  const department = event.target.closest('[data-org-open-department]');
  if (department) {
    await selectDepartment(department.dataset.orgOpenDepartment);
    return;
  }
  const company = event.target.closest('[data-org-open-company]');
  if (company) { selectCompany(company.dataset.orgOpenCompany); return; }
  if (event.target.closest('[data-org-open-direct]')) { selectDirect(); return; }
  if (event.target.closest('[data-org-open-pool]')) { await selectPool(); return; }
  if (event.target.closest('#org-home, [data-org-home], #org-back')) {
    event.preventDefault();
    goHome();
    return;
  }
  if (event.target.closest('[data-load-more]')) { await loadMore(); return; }
  const returnButton = event.target.closest('[data-return-member]');
  if (returnButton) {
    const memberId = returnButton.dataset.returnMember;
    if (!confirm('确认将该成员退回人才市场？其历史、令牌与办公室 key 保持不变。')) return;
    await runAction(() => api(`/api/campus/org/members/${encodeURIComponent(memberId)}/return`, {
      method: 'POST', body: {}, admin: true,
    }), '已退回人才市场；办公室 key 不变。');
    return;
  }
  const setManager = event.target.closest('[data-set-company-manager]');
  if (setManager) {
    const memberId = setManager.dataset.setCompanyManager;
    const companyId = setManager.dataset.companyId;
    await runAction(() => api(`/api/campus/org/companies/${encodeURIComponent(companyId)}/manager`, {
      method: 'POST', body: { memberId }, admin: true,
    }), '已指定公司经理（仅管理本公司部门）。');
    return;
  }
  const clearManager = event.target.closest('[data-clear-company-manager]');
  if (clearManager) {
    const companyId = clearManager.dataset.clearCompanyManager;
    await runAction(() => api(`/api/campus/org/companies/${encodeURIComponent(companyId)}/manager`, {
      method: 'DELETE', admin: true,
    }), '已取消公司经理。');
  }
}

function renderMeetings() {
  const roomsEl = $('org-meeting-rooms');
  roomsEl.innerHTML = state.rooms.length
    ? state.rooms.map(room => `<span class="org-room">${esc(room.name)}<small>${esc(room.id)}</small></span>`).join('')
    : '<span class="help">会议室列表未加载</span>';
  const stateEl = $('org-member-state');
  if (!state.memberToken) {
    stateEl.textContent = '未提供成员令牌';
  } else if (state.memberSelf) {
    stateEl.textContent = `成员：${state.memberSelf.name}（${state.memberSelf.role === 'manager' ? '经理' : '员工'}${state.memberSelf.inTalentPool ? '·待聘' : ''}）`;
  } else {
    stateEl.textContent = '已提供成员 Worker Token（仅当前标签页）';
  }
  const createForm = $('org-meeting-create');
  const canHost = Boolean(state.memberToken && state.memberSelf
    && state.memberSelf.role === 'manager' && !state.memberSelf.inTalentPool);
  createForm.hidden = !canHost;
  if (canHost) renderMeetingFormChoices();
  const listEl = $('org-meeting-list');
  if (!state.memberToken) {
    listEl.innerHTML = '<p class="help">提供成员 Worker Token 后加载本人受邀/主持的会议；未受邀者与待聘成员看不到会议。</p>';
    return;
  }
  if (state.meetingsError) {
    listEl.innerHTML = `<p class="org-empty">${esc(state.meetingsError)}</p>`;
    return;
  }
  if (state.memberSelf?.inTalentPool) {
    listEl.innerHTML = '<p class="org-empty">当前为待聘成员：不参与会议，也没有会议查看权限。</p>';
    return;
  }
  if (!state.meetings.length) {
    listEl.innerHTML = '<p class="org-empty">当前没有可见会议（只有主持或受邀成员可见）。</p>';
    return;
  }
  listEl.innerHTML = state.meetings.map(meeting => {
    const room = state.rooms.find(item => item.id === meeting.roomId)?.name || meeting.roomId || '未指定会议室';
    const scope = meeting.scope === 'cross_org' ? '跨组织' : '部门内';
    const names = new Map((meeting.participants || []).map(person => [person.memberId, person.displayName]));
    const invitation = meeting.invitationMode === 'auto_accept'
      ? '自动接受（暂无意愿/批准界面）' : (meeting.invitationMode || '未知');
    const turns = (meeting.turns || []).map(turn => `<div class="meeting-turn"><small>${esc(names.get(turn.memberId) || turn.memberId)} · ${esc(phaseLabels[turn.phase] || turn.phase)} · ${esc(statusLabels[turn.state] || turn.state)}</small>${turn.text ? `<p>${esc(turn.text)}</p>` : ''}</div>`).join('');
    return `<article class="entry org-meeting">
      <strong>${esc(meeting.title)}</strong>
      <small>${esc(scope)} · ${esc(room)} · ${esc(meetingStateLabels[meeting.state] || meeting.state)} · 邀请模式：${esc(invitation)}</small>
      <p>${esc(meeting.agenda)}</p>
      <small>参会：${esc((meeting.participants || []).map(person => `${person.displayName}（${person.role === 'chair' ? '主持' : '受邀'}）`).join('、'))}</small>
      ${turns || '<p class="help">暂无发言。</p>'}
    </article>`;
  }).join('');
}

function renderMeetingFormChoices() {
  const form = $('org-meeting-create');
  if (!form || form.hidden || !state.memberSelf) return;
  const scope = form.elements.scope.value === 'department' ? 'department' : 'cross_org';
  const roomSelect = form.elements.roomId;
  const currentRoom = roomSelect.value;
  const roomOptions = [];
  if (scope === 'department') roomOptions.push(['', '不使用共享会议室（部门内旧流程）']);
  for (const room of state.rooms) roomOptions.push([room.id, `${room.name}（${room.id}）`]);
  roomSelect.innerHTML = roomOptions.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('');
  if ([...roomSelect.options].some(option => option.value === currentRoom)) roomSelect.value = currentRoom;
  roomSelect.required = scope === 'cross_org';
  const participantSelect = form.elements.participantIds;
  const selected = new Set(Array.from(participantSelect.selectedOptions, option => option.value));
  const candidates = (state.meetingCandidates || []).filter(member =>
    scope !== 'department' || member.effectiveDepartmentId === state.memberSelf.departmentId);
  participantSelect.innerHTML = candidates.map(member =>
    `<option value="${esc(member.memberId)}">${esc(member.displayName)} · ${esc(member.companyName || '集团直属')} / ${esc(member.departmentName || '')}</option>`).join('');
  for (const option of participantSelect.options) {
    if (selected.has(option.value)) option.selected = true;
  }
}

async function loadMeetingCandidates() {
  if (!state.memberSelf || state.memberSelf.role !== 'manager' || state.memberSelf.inTalentPool) {
    state.meetingCandidates = [];
    return;
  }
  const items = [];
  const seen = new Set();
  for (const dept of allDepartments()) {
    let cursor = '';
    do {
      const query = new URLSearchParams({ limit: '50' });
      if (cursor) query.set('cursor', cursor);
      const page = await api(`/api/campus/org/departments/${encodeURIComponent(dept.id)}/members?${query.toString()}`);
      for (const member of page.items || []) {
        if (member.memberId === state.memberSelf.id || !member.enabled || member.inTalentPool || seen.has(member.memberId)) continue;
        seen.add(member.memberId);
        items.push({ ...member, companyName: dept.companyName, departmentName: dept.name });
      }
      cursor = page.hasMore ? page.nextCursor : '';
    } while (cursor);
  }
  state.meetingCandidates = items;
}

async function loadRooms() {
  try {
    const data = await api('/api/campus/org/meeting-rooms');
    state.rooms = Array.isArray(data.rooms) ? data.rooms : [];
  } catch {
    state.rooms = [];
  }
  renderMeetings();
}

async function loadMeetings() {
  if (!state.memberToken) {
    state.meetings = [];
    state.memberSelf = null;
    state.meetingsError = '';
    renderMeetings();
    return;
  }
  try {
    const [list, self] = await Promise.all([
      api('/api/campus/org/meetings', { member: true }),
      api('/api/office/worker/self', { member: true }).catch(() => null),
    ]);
    state.meetings = Array.isArray(list.meetings) ? list.meetings : [];
    state.memberSelf = self;
    state.meetingsError = '';
    await loadMeetingCandidates().catch(() => { state.meetingCandidates = []; });
  } catch (error) {
    state.meetings = [];
    state.memberSelf = null;
    state.meetingCandidates = [];
    state.meetingsError = error.message;
  }
  renderMeetings();
}

function applyToken(token) {
  state.token = token;
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch { /* ignore */ }
  render();
}

async function init() {
  const input = $('org-admin-token');
  if (state.token) input.value = state.token;
  try {
    const desktop = window.campusDesktop;
    if (!state.token && desktop && desktop.isDesktop === true && typeof desktop.operatorToken === 'function') {
      const desktopToken = String((await desktop.operatorToken()) || '').trim();
      if (/^[a-f0-9]{64}$/i.test(desktopToken)) {
        state.token = desktopToken;
        input.value = desktopToken;
      }
    }
  } catch { /* ignore */ }
  const memberInput = $('org-member-token');
  if (state.memberToken) memberInput.value = state.memberToken;
  $('org-token-apply').addEventListener('click', () => {
    applyToken(input.value.trim());
    notice(state.token ? '已应用本地管理员令牌（仅当前标签页）。' : '已清除本地管理员令牌。');
  });
  $('org-token-clear').addEventListener('click', () => {
    input.value = '';
    applyToken('');
    notice('已清除本地管理员令牌。');
  });
  $('org-token-hide').addEventListener('click', () => {
    $('org-worker-token').value = '';
    $('org-token-panel').hidden = true;
  });
  $('org-member-load').addEventListener('click', async () => {
    state.memberToken = memberInput.value.trim();
    try {
      if (state.memberToken) sessionStorage.setItem('campus.org.memberToken', state.memberToken);
      else sessionStorage.removeItem('campus.org.memberToken');
    } catch { /* ignore */ }
    notice(state.memberToken ? '已应用成员 Worker Token（仅当前标签页）。' : '已清除成员 Worker Token。');
    await loadMeetings();
  });
  $('org-member-clear').addEventListener('click', () => {
    memberInput.value = '';
    state.memberToken = '';
    state.meetings = [];
    state.memberSelf = null;
    state.meetingCandidates = [];
    state.meetingsError = '';
    try { sessionStorage.removeItem('campus.org.memberToken'); } catch { /* ignore */ }
    renderMeetings();
    notice('已清除成员 Worker Token。');
  });
  $('org-meeting-create').elements.scope.addEventListener('change', () => {
    renderMeetingFormChoices();
  });
  document.addEventListener('click', (event) => { void handleClick(event); });
  document.addEventListener('submit', (event) => { void handleSubmit(event); });
  window.addEventListener('popstate', () => {
    const key = officeKeyFromLocation();
    if (key) void openOffice(key, false);
    else goHome(false);
  });
  render();
  await loadRooms();
  try {
    await loadOverview();
    const key = officeKeyFromLocation();
    if (key) await openOffice(key, false);
    else await reloadSelection();
  } catch (error) {
    $('org-connection').textContent = '连接失败';
    $('org-connection').classList.add('error');
    notice(error.message, true);
  }
  if (state.memberToken) await loadMeetings();
  else renderMeetings();
}

void init();
