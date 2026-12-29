// Pure data, layout and deep-link helpers for the campus-wide 3D staff overview.
//
// The overview is a read-only projection over the existing organization APIs:
//   GET /api/campus/org/overview
//   GET /api/campus/org/departments/:id/members?limit=&cursor=
//   GET /api/campus/org/talent-pool/members?limit=&cursor=
//
// It deliberately creates no second member-state store: every member comes
// from those scoped directory pages, and the only derived fields are placement
// metadata needed to lay out the 3D campus.

import { normalizeCampusPanel, normalizeCampusZoneKey, officeStudioHref } from './src/office-identity.js';
import { buildCampusLayout } from './campus-floor-layout.js';
import { PUBLIC_ZONE, floorForZone } from './campus-floors.js';
import { campusPick, normalizeCampusLang } from './campus-i18n.js';

export { officeStudioHref, buildCampusLayout, PUBLIC_ZONE, floorForZone };

export const DIRECTORY_PAGE_LIMIT = 50;
export const MAX_DIRECTORY_PAGES = 200;
export const ALL_ZONE = 'all';
export const DIRECT_ZONE = 'direct';
export const TALENT_ZONE = 'talent';
export const MEETING_ZONE = 'meeting';

const STATUS_LEGEND_DEFS = [
  {
    key: 'idle', tone: 'online',
    zh: { label: '在线 · 空闲', detail: '连接器就绪且当前可接单' },
    en: { label: 'Online · Idle', detail: 'Connector ready and available for work' },
  },
  {
    key: 'online', tone: 'online',
    zh: { label: '在线', detail: '连接器在线，但当前暂不可接单' },
    en: { label: 'Online', detail: 'Connector online but not currently available for work' },
  },
  {
    key: 'busy', tone: 'busy',
    zh: { label: '忙碌 / 执行中', detail: '已接单、排队或正在执行任务' },
    en: { label: 'Busy / Running', detail: 'Assigned, queued or executing a task' },
  },
  {
    key: 'uncertain', tone: 'uncertain',
    zh: { label: '待核实', detail: '任务状态待核实，暂停接单' },
    en: { label: 'Needs verification', detail: 'Task state needs verification; work is paused' },
  },
  {
    key: 'offline', tone: 'offline',
    zh: { label: '离线 / 未知', detail: '无有效心跳或状态未知' },
    en: { label: 'Offline / Unknown', detail: 'No valid heartbeat or state is unknown' },
  },
  {
    key: 'disabled', tone: 'disabled',
    zh: { label: '停用', detail: '成员已停用' },
    en: { label: 'Disabled', detail: 'Member is disabled' },
  },
  {
    key: 'talent', tone: 'talent',
    zh: { label: '待聘', detail: '应聘中 · 非在岗 · 未分配部门' },
    en: { label: 'Open Candidate', detail: 'Applying · not staffed · no department assigned' },
  },
];

export function memberStatusLegend(lang = 'zh-CN') {
  const locale = normalizeCampusLang(lang);
  return STATUS_LEGEND_DEFS.map(item => ({
    key: item.key,
    tone: item.tone,
    ...item[locale === 'en' ? 'en' : 'zh'],
  }));
}

export const MEMBER_STATUS_LEGEND = memberStatusLegend('zh-CN');

/**
 * Map the existing directory/task status fields to user-facing presence
 * categories. This is a pure presentation mapping; it creates no new status
 * store and never infers live work from 3D animation.
 */
export function memberStatusInfo(member, lang = 'zh-CN') {
  const en = normalizeCampusLang(lang) === 'en';
  if (!member) {
    return {
      key: 'unknown',
      label: campusPick(lang, '未知', 'Unknown'),
      tone: 'offline',
      detail: campusPick(lang, '缺少成员状态数据', 'Member status data is missing'),
    };
  }
  if (member.inTalentPool || member.placement === 'talent') {
    return {
      key: 'talent',
      label: campusPick(lang, '待聘', 'Open Candidate'),
      tone: 'talent',
      detail: campusPick(lang, '应聘中 · 非在岗 · 未分配部门；不可派活', 'Applying · not staffed · no department assigned; cannot dispatch work'),
    };
  }
  const status = String(member.status ?? '').trim().toLowerCase();
  if (member.enabled === false || status === 'disabled') {
    return {
      key: 'disabled',
      label: campusPick(lang, '停用', 'Disabled'),
      tone: 'disabled',
      detail: campusPick(lang, '成员已停用，不可派活', 'Member is disabled; cannot dispatch work'),
    };
  }
  if (status === 'running') {
    return {
      key: 'busy',
      label: campusPick(lang, '执行中', 'Running'),
      tone: 'busy',
      detail: campusPick(lang, '正在执行已接取的任务', 'Executing a claimed task'),
    };
  }
  if (status === 'leased') {
    return {
      key: 'busy',
      label: campusPick(lang, '忙碌 · 已接单', 'Busy · Assigned'),
      tone: 'busy',
      detail: campusPick(lang, '任务已分配，等待执行', 'Task assigned and waiting to run'),
    };
  }
  if (status === 'busy') {
    return {
      key: 'busy',
      label: campusPick(lang, '忙碌', 'Busy'),
      tone: 'busy',
      detail: campusPick(lang, '连接器报告忙碌或已有进行中任务', 'Connector reports busy or a task is already in progress'),
    };
  }
  if (status === 'queued') {
    return {
      key: 'busy',
      label: campusPick(lang, '排队中', 'Queued'),
      tone: 'busy',
      detail: campusPick(lang, '任务已排队，等待成员领取', 'Task queued and waiting for the member to claim it'),
    };
  }
  if (status === 'uncertain') {
    return {
      key: 'uncertain',
      label: campusPick(lang, '待核实', 'Needs verification'),
      tone: 'uncertain',
      detail: campusPick(lang, '任务状态待核实，暂停接单', 'Task state needs verification; work is paused'),
    };
  }
  if (status === 'ready' && member.available === true) {
    return {
      key: 'idle',
      label: campusPick(lang, '在线 · 空闲', 'Online · Idle'),
      tone: 'online',
      detail: campusPick(lang, '连接器就绪且当前可接单', 'Connector ready and available for work'),
    };
  }
  if (status === 'ready') {
    return {
      key: 'online',
      label: campusPick(lang, '在线', 'Online'),
      tone: 'online',
      detail: campusPick(lang, '连接器在线，但当前暂不可接单（可能处于借调或任务收尾）', 'Connector online but not currently available for work (possibly seconded or finishing a task)'),
    };
  }
  if (!status || status === 'offline' || status === 'unknown') {
    return {
      key: 'offline',
      label: campusPick(lang, '离线 / 未知', 'Offline / Unknown'),
      tone: 'offline',
      detail: campusPick(lang, '无有效心跳或状态未知', 'No valid heartbeat or state is unknown'),
    };
  }
  return {
    key: 'unknown',
    label: campusPick(lang, '未知', 'Unknown'),
    tone: 'offline',
    detail: en ? `Unrecognized directory status: ${status}` : `未识别的目录状态：${status}`,
  };
}

const OFFICE_KEY_RE = /^muse_[0-9a-f]{24}$/;
const ROOM_WIDTH = 11.6;
const ROOM_DEPTH = 8.4;
const ROOM_GAP = 2.8;
const ROOM_COLUMNS = 4;
const STAFF_PER_ROW = 4;
const STAFF_COL_STEP = 2.35;
const STAFF_ROW_STEP = 2.7;
const POOL_COLUMNS = 20;
const POOL_COL_STEP = 2.55;
const POOL_ROW_STEP = 1.95;
const LOBBY_BOUNDS = { x0: -9, x1: 9, z0: -10, z1: 0 };

function normalizeZone(raw, lang = 'zh-CN') {
  const value = String(raw ?? '').trim();
  const normalized = normalizeCampusZoneKey(value);
  if (!normalized) {
    return {
      zone: ALL_ZONE,
      error: normalizeCampusLang(lang) === 'en' ? `Unknown zone: ${value}` : `未知分区：${value}`,
    };
  }
  return { zone: normalized, error: '' };
}

export function parseCampusDeepLink(input, { lang = 'zh-CN' } = {}) {
  let params;
  if (input instanceof URLSearchParams) params = input;
  else {
    const text = String(input ?? '');
    params = new URLSearchParams(text.startsWith('?') ? text.slice(1) : text);
  }
  const rawZone = params.get('zone') ?? ALL_ZONE;
  const normalized = normalizeZone(rawZone, lang);
  const rawMember = (params.get('member') ?? params.get('officeKey') ?? '').trim();
  let memberKey = rawMember || null;
  let memberError = '';
  if (memberKey && !OFFICE_KEY_RE.test(memberKey)) {
    memberError = campusPick(lang, '成员链接格式无效', 'Invalid member link format');
    memberKey = null;
  }
  const rawPanel = (params.get('panel') ?? '').trim();
  const normalizedPanel = normalizeCampusPanel(rawPanel);
  let panel = 'summary';
  let panelError = '';
  if (rawPanel) {
    if (normalizedPanel) panel = normalizedPanel;
    else panelError = campusPick(lang, '面板页签参数无效', 'Invalid panel tab parameter');
  }
  return {
    zone: normalized.zone,
    rawZone: String(rawZone ?? '').trim(),
    zoneError: normalized.error,
    memberKey,
    rawMember,
    memberError,
    panel,
    rawPanel,
    panelError,
  };
}

export function buildCampusDeepLink({ zone = ALL_ZONE, memberKey = null, panel = 'summary', lang = 'zh-CN' } = {}) {
  const params = new URLSearchParams();
  const normalized = normalizeZone(zone, lang).zone;
  if (normalized !== ALL_ZONE) params.set('zone', normalized);
  if (memberKey && OFFICE_KEY_RE.test(memberKey)) params.set('member', memberKey);
  const normalizedPanel = normalizeCampusPanel(panel);
  if (normalizedPanel && normalizedPanel !== 'summary') params.set('panel', normalizedPanel);
  if (normalizeCampusLang(lang) === 'en') params.set('lang', 'en');
  const query = params.toString();
  return '/campus-overview.html' + (query ? '?' + query : '');
}

/**
 * Filter the already-loaded organization directory by member name/display
 * name. This is a derived view only: no second member store is created.
 */
export function findCampusMembers(directory, query, { limit = 20 } = {}) {
  const members = Array.isArray(directory?.members) ? directory.members : [];
  const needle = String(query ?? '').trim().toLowerCase();
  const matched = members.filter(person => {
    if (!person) return false;
    const names = [person.displayName, person.name]
      .filter(value => typeof value === 'string' && value.trim())
      .map(value => value.toLowerCase());
    return !needle || names.some(name => name.includes(needle));
  });
  return { total: matched.length, items: matched.slice(0, Math.max(1, limit)) };
}

export function pageMembersPath(scope, id, cursor, limit = DIRECTORY_PAGE_LIMIT, lang = 'zh-CN') {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  if (scope === 'department') {
    return `/api/campus/org/departments/${encodeURIComponent(id)}/members?${query.toString()}`;
  }
  if (scope === 'talent_pool') return `/api/campus/org/talent-pool/members?${query.toString()}`;
  throw new Error(campusPick(lang, `不支持的目录范围：${scope}`, `Unsupported directory scope: ${scope}`));
}

/**
 * Follow every nextCursor until hasMore is false. The caller supplies one page
 * request function; the cursor is checked so a broken API cannot loop forever.
 */
export async function fetchAllPages(fetchPage, {
  limit = DIRECTORY_PAGE_LIMIT,
  maxPages = MAX_DIRECTORY_PAGES,
  onPage = null,
  lang = 'zh-CN',
} = {}) {
  const items = [];
  const seen = new Set();
  let cursor = null;
  let pages = 0;
  let total = null;
  let generatedAt = null;
  for (;;) {
    if (pages >= maxPages) {
      throw new Error(campusPick(
        lang,
        `目录分页超过安全上限（${maxPages} 页）`,
        `Directory pagination exceeded the safety limit (${maxPages} pages)`,
      ));
    }
    const page = await fetchPage({ cursor, limit });
    if (!page || typeof page !== 'object' || !Array.isArray(page.items)) {
      throw new Error(campusPick(lang, '目录分页响应格式无效', 'Invalid directory pagination response'));
    }
    pages += 1;
    if (Number.isFinite(page.total)) total = page.total;
    if (Number.isFinite(page.generatedAt)) generatedAt = Math.max(generatedAt ?? 0, page.generatedAt);
    for (const item of page.items) {
      if (!item || typeof item.memberId !== 'string' || item.memberId.trim() === '') {
        throw new Error(campusPick(lang, '目录成员缺少 memberId', 'Directory member is missing memberId'));
      }
      if (!seen.has(item.memberId)) {
        seen.add(item.memberId);
        items.push(item);
      }
    }
    onPage?.(page, { pages, loaded: items.length, total });
    if (!page.hasMore) break;
    if (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor === cursor) {
      throw new Error(campusPick(lang, '目录分页游标无效，已停止加载', 'Invalid directory pagination cursor; loading stopped'));
    }
    cursor = page.nextCursor;
  }
  return { items, pages, total: total ?? items.length, generatedAt };
}

function normalizeDepartment(department, { companyId, companyName, kind, carpetIndex, lang = 'zh-CN' }) {
  return {
    ...department,
    id: String(department.id),
    name: String(department.name ?? campusPick(lang, '未命名部门', 'Unnamed Department')),
    companyId: companyId ?? null,
    companyName,
    kind,
    carpetIndex,
  };
}

async function callApi(api, path, label, lang = 'zh-CN') {
  try {
    return await api(path);
  } catch (error) {
    const detail = error?.message || error;
    throw new Error(campusPick(lang, `${label}加载失败：${detail}`, `${label} failed to load: ${detail}`));
  }
}

/**
 * Load the whole organization from the minimal overview plus paginated scoped
 * directories. Counts are checked against the overview so partial results are
 * reported as an error instead of being shown as a complete campus.
 */
export async function loadCampusDirectory(api, {
  limit = DIRECTORY_PAGE_LIMIT,
  onProgress = null,
  lang = 'zh-CN',
} = {}) {
  if (typeof api !== 'function') throw new Error(campusPick(lang, '缺少只读 API 客户端', 'Missing read-only API client'));
  const overview = await callApi(
    api,
    '/api/campus/org/overview',
    campusPick(lang, '组织总览', 'Organization overview'),
    lang,
  );
  if (!overview || typeof overview !== 'object' || !overview.totals || typeof overview.totals !== 'object') {
    throw new Error(campusPick(lang, '组织总览响应格式无效', 'Invalid organization overview response'));
  }
  if (overview.companies != null && !Array.isArray(overview.companies)) {
    throw new Error(campusPick(lang, '组织总览的品牌列表格式无效', 'Invalid company list in organization overview'));
  }
  if (overview.direct != null && overview.direct.departments != null && !Array.isArray(overview.direct.departments)) {
    throw new Error(campusPick(lang, '组织总览的集团直属部门格式无效', 'Invalid group-direct department list in organization overview'));
  }

  const companies = (overview.companies || []).map((company, index) => {
    if (!company || company.id == null || typeof company.name !== 'string' || !company.name.trim()) {
      throw new Error(campusPick(lang, '组织总览包含无效的品牌记录', 'Organization overview contains an invalid company record'));
    }
    const departments = (Array.isArray(company.departments) ? company.departments : [])
      .filter(department => department && department.id != null)
      .map(department => normalizeDepartment(department, {
        companyId: company.id,
        companyName: company.name,
        kind: 'brand',
        carpetIndex: index % 6,
        lang,
      }));
    return { ...company, departments };
  });
  const directDepartments = (Array.isArray(overview.direct?.departments) ? overview.direct.departments : [])
    .filter(department => department && department.id != null)
    .map(department => normalizeDepartment(department, {
      companyId: null,
      companyName: campusPick(lang, '集团直属', 'Group Direct'),
      kind: 'direct',
      carpetIndex: 5,
      lang,
    }));
  const departments = [...companies.flatMap(company => company.departments), ...directDepartments];

  const expectedMembers = Number(overview.totals.members ?? 0);
  const expectedTalent = Number(overview.totals.talentPool ?? 0);
  const expectedCompanies = Number(overview.totals.companies ?? companies.length);
  const expectedDepartments = Number(overview.totals.departments ?? departments.length);
  if (!Number.isFinite(expectedMembers) || !Number.isFinite(expectedTalent)
    || !Number.isFinite(expectedCompanies) || !Number.isFinite(expectedDepartments)) {
    throw new Error(campusPick(lang, '组织总览的计数格式无效', 'Invalid counts in organization overview'));
  }

  const employees = [];
  const talentPool = [];
  let departmentPages = 0;
  let directoryGeneratedAt = null;
  const rememberGeneratedAt = result => {
    if (Number.isFinite(result?.generatedAt)) {
      directoryGeneratedAt = Math.max(directoryGeneratedAt ?? 0, result.generatedAt);
    }
  };
  onProgress?.({
    phase: 'overview',
    label: campusPick(lang, '组织总览', 'Organization overview'),
    loaded: 0,
    expected: expectedMembers + expectedTalent,
    pages: 0,
  });

  for (const department of departments) {
    onProgress?.({
      phase: 'department',
      label: `${department.companyName} / ${department.name}`,
      loaded: employees.length,
      expected: expectedMembers + expectedTalent,
      pages: departmentPages,
    });
    const result = await fetchAllPages(
      ({ cursor, limit: pageLimit }) => callApi(
        api,
        pageMembersPath('department', department.id, cursor, pageLimit, lang),
        campusPick(lang, `${department.companyName} / ${department.name} 目录`, `${department.companyName} / ${department.name} directory`),
        lang,
      ),
      { limit, lang, onPage: (page, info) => onProgress?.({
        phase: 'department',
        label: `${department.companyName} / ${department.name}`,
        loaded: employees.length + (info?.loaded ?? page.items?.length ?? 0),
        expected: expectedMembers + expectedTalent,
        pages: departmentPages + 1,
      }) },
    );
    rememberGeneratedAt(result);
    const expectedDept = Number(department.stats?.people);
    if (Number.isFinite(expectedDept) && result.total !== expectedDept) {
      throw new Error(campusPick(
        lang,
        `${department.companyName} / ${department.name} 目录数量与总览不一致：已读取 ${result.total} / 总览 ${expectedDept}`,
        `${department.companyName} / ${department.name} directory count does not match the overview: read ${result.total} / overview ${expectedDept}`,
      ));
    }
    if (Number.isFinite(expectedDept) && result.items.length !== expectedDept) {
      throw new Error(campusPick(
        lang,
        `${department.companyName} / ${department.name} 目录不完整：已读取 ${result.items.length} / 总览 ${expectedDept}`,
        `${department.companyName} / ${department.name} directory is incomplete: read ${result.items.length} / overview ${expectedDept}`,
      ));
    }
    departmentPages += result.pages;
    for (const member of result.items) {
      if (member.inTalentPool) {
        throw new Error(campusPick(
          lang,
          `${department.companyName} / ${department.name} 目录返回了待聘成员，已停止加载`,
          `${department.companyName} / ${department.name} directory returned an open candidate; loading stopped`,
        ));
      }
      employees.push({
        ...member,
        id: member.memberId,
        name: member.displayName,
        placement: 'employee',
        placementDepartmentId: department.id,
        zoneKey: `department:${department.id}`,
        departmentZoneKey: `department:${department.id}`,
        companyZoneKey: department.companyId ? `company:${department.companyId}` : DIRECT_ZONE,
      });
    }
  }

  onProgress?.({
    phase: 'talent',
    label: campusPick(lang, '人才市场', 'Talent Market'),
    loaded: employees.length,
    expected: expectedMembers + expectedTalent,
    pages: departmentPages,
  });
  const poolResult = await fetchAllPages(
    ({ cursor, limit: pageLimit }) => callApi(
      api,
      pageMembersPath('talent_pool', null, cursor, pageLimit, lang),
      campusPick(lang, '人才市场目录', 'Talent Market directory'),
      lang,
    ),
    { limit, lang, onPage: (page, info) => onProgress?.({
      phase: 'talent',
      label: campusPick(lang, '人才市场', 'Talent Market'),
      loaded: employees.length + (info?.loaded ?? page.items?.length ?? 0),
      expected: expectedMembers + expectedTalent,
      pages: departmentPages + 1,
    }) },
  );
  rememberGeneratedAt(poolResult);
  if (poolResult.total !== expectedTalent) {
    throw new Error(campusPick(
      lang,
      `人才市场目录数量与总览不一致：已读取 ${poolResult.total} / 总览 ${expectedTalent}`,
      `Talent Market directory count does not match the overview: read ${poolResult.total} / overview ${expectedTalent}`,
    ));
  }
  if (poolResult.items.length !== expectedTalent) {
    throw new Error(campusPick(
      lang,
      `人才市场目录不完整：已读取 ${poolResult.items.length} / 总览 ${expectedTalent}`,
      `Talent Market directory is incomplete: read ${poolResult.items.length} / overview ${expectedTalent}`,
    ));
  }
  for (const member of poolResult.items) {
    if (!member.inTalentPool) {
      throw new Error(campusPick(lang, '人才市场目录返回了非待聘成员，已停止加载', 'Talent Market directory returned a non-candidate member; loading stopped'));
    }
    talentPool.push({
      ...member,
      id: member.memberId,
      name: member.displayName,
      placement: 'talent',
      placementDepartmentId: null,
      zoneKey: TALENT_ZONE,
      departmentZoneKey: null,
      companyZoneKey: null,
    });
  }

  if (employees.length !== expectedMembers) {
    throw new Error(campusPick(
      lang,
      `在岗成员目录不完整：已读取 ${employees.length} / 总览 ${expectedMembers}`,
      `Staffed member directory is incomplete: read ${employees.length} / overview ${expectedMembers}`,
    ));
  }
  if (talentPool.length !== expectedTalent) {
    throw new Error(campusPick(
      lang,
      `人才市场目录不完整：已读取 ${talentPool.length} / 总览 ${expectedTalent}`,
      `Talent Market directory is incomplete: read ${talentPool.length} / overview ${expectedTalent}`,
    ));
  }
  if (departments.length !== expectedDepartments) {
    throw new Error(campusPick(
      lang,
      `部门目录数量与总览不一致：已读取 ${departments.length} / 总览 ${expectedDepartments}`,
      `Department directory count does not match the overview: read ${departments.length} / overview ${expectedDepartments}`,
    ));
  }
  if (companies.length !== expectedCompanies) {
    throw new Error(campusPick(
      lang,
      `品牌数量与总览不一致：已读取 ${companies.length} / 总览 ${expectedCompanies}`,
      `Company count does not match the overview: read ${companies.length} / overview ${expectedCompanies}`,
    ));
  }

  onProgress?.({
    phase: 'done',
    label: campusPick(lang, '全部目录', 'All directories'),
    loaded: employees.length + talentPool.length,
    expected: expectedMembers + expectedTalent,
    pages: departmentPages + poolResult.pages,
  });

  return {
    overview,
    source: overview.source || {},
    generatedAt: overview.generatedAt ?? null,
    directoryGeneratedAt,
    companies,
    directDepartments,
    departments,
    employees,
    talentPool,
    members: [...employees, ...talentPool],
    pages: {
      total: departmentPages + poolResult.pages,
      departments: departmentPages,
      talentPool: poolResult.pages,
    },
    totals: {
      members: employees.length + talentPool.length,
      employees: employees.length,
      talentPool: talentPool.length,
      companies: companies.length,
      departments: departments.length,
    },
    expected: {
      members: expectedMembers + expectedTalent,
      employees: expectedMembers,
      talentPool: expectedTalent,
      companies: expectedCompanies,
      departments: expectedDepartments,
    },
  };
}

/**
 * Refresh only the visible zone using the existing scoped directory endpoints.
 * The caller decides whether changed membership requires a full rebuild.
 */
export async function fetchZoneMembers(api, zone, { limit = DIRECTORY_PAGE_LIMIT, onProgress = null, lang = 'zh-CN' } = {}) {
  if (!zone || typeof zone !== 'object') throw new Error(campusPick(lang, '缺少分区', 'Missing zone'));
  if (zone.kind === 'meeting') {
    return { items: [], pages: 0, total: 0, generatedAt: null };
  }
  if (zone.kind === 'all') throw new Error(campusPick(lang, '全部分区需要完整目录刷新', 'The all-campus zone requires a full directory refresh'));
  const makePath = (cursor, pageLimit) => {
    const query = new URLSearchParams({ limit: String(pageLimit) });
    if (cursor) query.set('cursor', cursor);
    if (zone.kind === 'department') {
      const departmentId = zone.roomIds?.[0];
      if (!departmentId) throw new Error(campusPick(lang, '分区缺少部门 ID', 'Zone is missing a department ID'));
      return `/api/campus/org/departments/${encodeURIComponent(departmentId)}/members?${query.toString()}`;
    }
    if (zone.kind === 'company') {
      if (!zone.companyId) throw new Error(campusPick(lang, '分区缺少公司 ID', 'Zone is missing a company ID'));
      return `/api/campus/org/companies/${encodeURIComponent(zone.companyId)}/members?${query.toString()}`;
    }
    if (zone.kind === 'direct') return `/api/campus/org/direct/members?${query.toString()}`;
    if (zone.kind === 'talent') return pageMembersPath('talent_pool', null, cursor, pageLimit, lang);
    throw new Error(campusPick(lang, `不支持的分区类型：${zone.kind}`, `Unsupported zone type: ${zone.kind}`));
  };
  return fetchAllPages(
    ({ cursor, limit: pageLimit }) => callApi(
      api,
      makePath(cursor, pageLimit),
      campusPick(lang, `${zone.name || '分区'} 目录`, `${zone.name || 'Zone'} directory`),
      lang,
    ),
    { limit, lang, onPage: onProgress },
  );
}

function sortStaff(a, b) {
  const roleOrder = (a.role === 'manager' ? 0 : 1) - (b.role === 'manager' ? 0 : 1);
  if (roleOrder) return roleOrder;
  return String(a.displayName ?? '').localeCompare(String(b.displayName ?? ''), 'zh-CN')
    || String(a.memberId ?? '').localeCompare(String(b.memberId ?? ''));
}

function boundsOfRooms(rooms, includeLobby = false) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const room of rooms) {
    minX = Math.min(minX, room.x - room.width / 2);
    maxX = Math.max(maxX, room.x + room.width / 2);
    minZ = Math.min(minZ, room.z - room.depth / 2);
    maxZ = Math.max(maxZ, room.z + room.depth / 2);
  }
  if (includeLobby || !rooms.length) {
    minX = Math.min(minX, LOBBY_BOUNDS.x0);
    maxX = Math.max(maxX, LOBBY_BOUNDS.x1);
    minZ = Math.min(minZ, LOBBY_BOUNDS.z0);
    maxZ = Math.max(maxZ, LOBBY_BOUNDS.z1);
  }
  return { minX, maxX, minZ, maxZ };
}

/**
 * Lay out all loaded members in one campus: brand/department rooms, direct
 * departments, a distinct talent-market hall and the shared meeting lobby.
 */
export function resolveCampusZone(layout, zoneKey) {
  const normalized = normalizeZone(zoneKey);
  if (normalized.error) return null;
  return layout?.zones?.get?.(normalized.zone) ?? null;
}

/**
 * Scene-only projection for a zone close-up: keep the existing rooms and
 * people at their original coordinates but draw only the active zone's staff
 * and workstations. The full layout remains the single source of placement.
 */
export function sceneLayoutForZone(layout, zoneKey) {
  const zone = resolveCampusZone(layout, zoneKey) || resolveCampusZone(layout, ALL_ZONE);
  if (!zone) return layout;
  if (zone.kind === 'all') return layout;
  const floors = Array.isArray(layout.floors) ? layout.floors : [];
  const publicFloor = floors.find(floor => floor.kind === 'public') || null;
  if (zone.kind === 'meeting') {
    return {
      ...layout,
      rooms: [],
      people: [],
      floors: publicFloor ? [publicFloor] : [],
      includeLobby: true,
      autoFill: false,
    };
  }
  const roomIds = new Set(zone.roomIds || []);
  const rooms = layout.rooms.filter(room => roomIds.has(room.id));
  const people = layout.people.filter(person => roomIds.has(person.roomId));
  const floorIds = new Set(rooms.map(room => room.floorId).filter(Boolean));
  const visibleFloors = floors.filter(floor => floorIds.has(floor.id));
  return {
    ...layout,
    rooms,
    people,
    floors: visibleFloors,
    includeLobby: zone.kind === 'public',
    autoFill: false,
  };
}

export function zoneForMember(layout, member) {
  if (!member) return ALL_ZONE;
  if (member.inTalentPool || member.placement === 'talent' || member.zoneKey === TALENT_ZONE) return TALENT_ZONE;
  const zoneKey = member.zoneKey;
  if (zoneKey && layout?.zones?.has?.(zoneKey)) return zoneKey;
  if (member.companyId) return `company:${member.companyId}`;
  return member.departmentId ? `department:${member.departmentId}` : DIRECT_ZONE;
}

export function findMemberByOfficeKey(layout, officeKey) {
  if (!officeKey || !layout?.people) return null;
  return layout.people.find(person => person.officeKey === officeKey) || null;
}

export function officeRouteForMember(member) {
  if (member && typeof member.officeRoute === 'string' && /^\/office\/muse_[0-9a-f]{24}$/.test(member.officeRoute)) {
    return member.officeRoute;
  }
  if (member && typeof member.officeKey === 'string' && OFFICE_KEY_RE.test(member.officeKey)) {
    return `/office/${member.officeKey}`;
  }
  return null;
}

export function office3dUrlForMember(member) {
  if (!member || typeof member.officeKey !== 'string' || !OFFICE_KEY_RE.test(member.officeKey)) return null;
  return `/office3d.html?officeKey=${encodeURIComponent(member.officeKey)}`;
}

/**
 * Camera intent for a zone. The caller still uses fitCameraDistance() with the
 * real viewport size; this returns the rooms/lobby that must be framed.
 */
export function zoneCameraSpec(layout, zoneKey) {
  const zone = resolveCampusZone(layout, zoneKey) || resolveCampusZone(layout, ALL_ZONE);
  if (!zone) return { zone: null, rooms: [], includeLobby: true, yaw: .55, pitch: .60, margin: .9 };
  if (zone.kind === 'all') {
    return {
      zone,
      rooms: layout.rooms,
      floors: layout.floors || [],
      includeLobby: true,
      target: layout.center || [0, 0, 0],
      yaw: .42,
      pitch: .70,
      margin: .86,
    };
  }
  if (zone.kind === 'public') {
    const floor = layout.floorById?.get?.(zone.floorId) || (layout.floors || []).find(item => item.kind === 'public');
    const rooms = (zone.roomIds || []).map(id => layout.roomById.get(id)).filter(Boolean);
    return {
      zone,
      rooms,
      floors: floor ? [floor] : [],
      includeLobby: true,
      target: floor ? [floor.x, 0, floor.z] : [0, 0, 0],
      yaw: .26,
      pitch: .58,
      margin: .80,
    };
  }
  if (zone.kind === 'meeting') {
    return {
      zone,
      rooms: [],
      floors: [],
      includeLobby: true,
      target: [0, 0, -5.7],
      yaw: .22,
      pitch: .48,
      margin: .82,
    };
  }
  const rooms = zone.roomIds.map(id => layout.roomById.get(id)).filter(Boolean);
  const bounds = boundsOfRooms(rooms, false);
  const target = [Number.isFinite(bounds.minX) ? (bounds.minX + bounds.maxX) / 2 : 0, 0,
    Number.isFinite(bounds.minZ) ? (bounds.minZ + bounds.maxZ) / 2 : 0];
  const floor = floorForZone(layout, zone.key);
  return {
    zone,
    rooms: rooms.length ? rooms : layout.rooms,
    floors: floor && (zone.kind === 'company' || zone.kind === 'direct') ? [floor] : [],
    includeLobby: false,
    target,
    yaw: zone.kind === 'talent' ? .22 : .36,
    pitch: zone.kind === 'talent' ? .66 : .56,
    margin: zone.kind === 'department' ? .80 : .78,
  };
}
