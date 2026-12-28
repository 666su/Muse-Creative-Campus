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

export { officeStudioHref, buildCampusLayout, PUBLIC_ZONE, floorForZone };

export const DIRECTORY_PAGE_LIMIT = 50;
export const MAX_DIRECTORY_PAGES = 200;
export const ALL_ZONE = 'all';
export const DIRECT_ZONE = 'direct';
export const TALENT_ZONE = 'talent';
export const MEETING_ZONE = 'meeting';

export const MEMBER_STATUS_LEGEND = [
  { key: 'idle', label: '在线 · 空闲', tone: 'online', detail: '连接器就绪且当前可接单' },
  { key: 'online', label: '在线', tone: 'online', detail: '连接器在线，但当前暂不可接单' },
  { key: 'busy', label: '忙碌 / 执行中', tone: 'busy', detail: '已接单、排队或正在执行任务' },
  { key: 'uncertain', label: '待核实', tone: 'uncertain', detail: '任务状态待核实，暂停接单' },
  { key: 'offline', label: '离线 / 未知', tone: 'offline', detail: '无有效心跳或状态未知' },
  { key: 'disabled', label: '停用', tone: 'disabled', detail: '成员已停用' },
  { key: 'talent', label: '待聘', tone: 'talent', detail: '应聘中 · 非在岗 · 未分配部门' },
];

/**
 * Map the existing directory/task status fields to user-facing presence
 * categories. This is a pure presentation mapping; it creates no new status
 * store and never infers live work from 3D animation.
 */
export function memberStatusInfo(member) {
  if (!member) {
    return { key: 'unknown', label: '未知', tone: 'offline', detail: '缺少成员状态数据' };
  }
  if (member.inTalentPool || member.placement === 'talent') {
    return { key: 'talent', label: '待聘', tone: 'talent', detail: '应聘中 · 非在岗 · 未分配部门；不可派活' };
  }
  const status = String(member.status ?? '').trim().toLowerCase();
  if (member.enabled === false || status === 'disabled') {
    return { key: 'disabled', label: '停用', tone: 'disabled', detail: '成员已停用，不可派活' };
  }
  if (status === 'running') {
    return { key: 'busy', label: '执行中', tone: 'busy', detail: '正在执行已接取的任务' };
  }
  if (status === 'leased') {
    return { key: 'busy', label: '忙碌 · 已接单', tone: 'busy', detail: '任务已分配，等待执行' };
  }
  if (status === 'busy') {
    return { key: 'busy', label: '忙碌', tone: 'busy', detail: '连接器报告忙碌或已有进行中任务' };
  }
  if (status === 'queued') {
    return { key: 'busy', label: '排队中', tone: 'busy', detail: '任务已排队，等待成员领取' };
  }
  if (status === 'uncertain') {
    return { key: 'uncertain', label: '待核实', tone: 'uncertain', detail: '任务状态待核实，暂停接单' };
  }
  if (status === 'ready' && member.available === true) {
    return { key: 'idle', label: '在线 · 空闲', tone: 'online', detail: '连接器就绪且当前可接单' };
  }
  if (status === 'ready') {
    return { key: 'online', label: '在线', tone: 'online', detail: '连接器在线，但当前暂不可接单（可能处于借调或任务收尾）' };
  }
  if (!status || status === 'offline' || status === 'unknown') {
    return { key: 'offline', label: '离线 / 未知', tone: 'offline', detail: '无有效心跳或状态未知' };
  }
  return { key: 'unknown', label: '未知', tone: 'offline', detail: `未识别的目录状态：${status}` };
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

function normalizeZone(raw) {
  const value = String(raw ?? '').trim();
  const normalized = normalizeCampusZoneKey(value);
  if (!normalized) return { zone: ALL_ZONE, error: `未知分区：${value}` };
  return { zone: normalized, error: '' };
}

export function parseCampusDeepLink(input) {
  let params;
  if (input instanceof URLSearchParams) params = input;
  else {
    const text = String(input ?? '');
    params = new URLSearchParams(text.startsWith('?') ? text.slice(1) : text);
  }
  const rawZone = params.get('zone') ?? ALL_ZONE;
  const normalized = normalizeZone(rawZone);
  const rawMember = (params.get('member') ?? params.get('officeKey') ?? '').trim();
  let memberKey = rawMember || null;
  let memberError = '';
  if (memberKey && !OFFICE_KEY_RE.test(memberKey)) {
    memberError = '成员链接格式无效';
    memberKey = null;
  }
  const rawPanel = (params.get('panel') ?? '').trim();
  const normalizedPanel = normalizeCampusPanel(rawPanel);
  let panel = 'summary';
  let panelError = '';
  if (rawPanel) {
    if (normalizedPanel) panel = normalizedPanel;
    else panelError = '面板页签参数无效';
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

export function buildCampusDeepLink({ zone = ALL_ZONE, memberKey = null, panel = 'summary' } = {}) {
  const params = new URLSearchParams();
  const normalized = normalizeZone(zone).zone;
  if (normalized !== ALL_ZONE) params.set('zone', normalized);
  if (memberKey && OFFICE_KEY_RE.test(memberKey)) params.set('member', memberKey);
  const normalizedPanel = normalizeCampusPanel(panel);
  if (normalizedPanel && normalizedPanel !== 'summary') params.set('panel', normalizedPanel);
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

export function pageMembersPath(scope, id, cursor, limit = DIRECTORY_PAGE_LIMIT) {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  if (scope === 'department') {
    return `/api/campus/org/departments/${encodeURIComponent(id)}/members?${query.toString()}`;
  }
  if (scope === 'talent_pool') return `/api/campus/org/talent-pool/members?${query.toString()}`;
  throw new Error(`不支持的目录范围：${scope}`);
}

/**
 * Follow every nextCursor until hasMore is false. The caller supplies one page
 * request function; the cursor is checked so a broken API cannot loop forever.
 */
export async function fetchAllPages(fetchPage, {
  limit = DIRECTORY_PAGE_LIMIT,
  maxPages = MAX_DIRECTORY_PAGES,
  onPage = null,
} = {}) {
  const items = [];
  const seen = new Set();
  let cursor = null;
  let pages = 0;
  let total = null;
  let generatedAt = null;
  for (;;) {
    if (pages >= maxPages) throw new Error(`目录分页超过安全上限（${maxPages} 页）`);
    const page = await fetchPage({ cursor, limit });
    if (!page || typeof page !== 'object' || !Array.isArray(page.items)) {
      throw new Error('目录分页响应格式无效');
    }
    pages += 1;
    if (Number.isFinite(page.total)) total = page.total;
    if (Number.isFinite(page.generatedAt)) generatedAt = Math.max(generatedAt ?? 0, page.generatedAt);
    for (const item of page.items) {
      if (!item || typeof item.memberId !== 'string' || item.memberId.trim() === '') {
        throw new Error('目录成员缺少 memberId');
      }
      if (!seen.has(item.memberId)) {
        seen.add(item.memberId);
        items.push(item);
      }
    }
    onPage?.(page, { pages, loaded: items.length, total });
    if (!page.hasMore) break;
    if (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor === cursor) {
      throw new Error('目录分页游标无效，已停止加载');
    }
    cursor = page.nextCursor;
  }
  return { items, pages, total: total ?? items.length, generatedAt };
}

function normalizeDepartment(department, { companyId, companyName, kind, carpetIndex }) {
  return {
    ...department,
    id: String(department.id),
    name: String(department.name ?? '未命名部门'),
    companyId: companyId ?? null,
    companyName,
    kind,
    carpetIndex,
  };
}

async function callApi(api, path, label) {
  try {
    return await api(path);
  } catch (error) {
    throw new Error(`${label}加载失败：${error?.message || error}`);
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
} = {}) {
  if (typeof api !== 'function') throw new Error('缺少只读 API 客户端');
  const overview = await callApi(api, '/api/campus/org/overview', '组织总览');
  if (!overview || typeof overview !== 'object' || !overview.totals || typeof overview.totals !== 'object') {
    throw new Error('组织总览响应格式无效');
  }
  if (overview.companies != null && !Array.isArray(overview.companies)) {
    throw new Error('组织总览的品牌列表格式无效');
  }
  if (overview.direct != null && overview.direct.departments != null && !Array.isArray(overview.direct.departments)) {
    throw new Error('组织总览的集团直属部门格式无效');
  }

  const companies = (overview.companies || []).map((company, index) => {
    if (!company || company.id == null || typeof company.name !== 'string' || !company.name.trim()) {
      throw new Error('组织总览包含无效的品牌记录');
    }
    const departments = (Array.isArray(company.departments) ? company.departments : [])
      .filter(department => department && department.id != null)
      .map(department => normalizeDepartment(department, {
        companyId: company.id,
        companyName: company.name,
        kind: 'brand',
        carpetIndex: index % 6,
      }));
    return { ...company, departments };
  });
  const directDepartments = (Array.isArray(overview.direct?.departments) ? overview.direct.departments : [])
    .filter(department => department && department.id != null)
    .map(department => normalizeDepartment(department, {
      companyId: null,
      companyName: '集团直属',
      kind: 'direct',
      carpetIndex: 5,
    }));
  const departments = [...companies.flatMap(company => company.departments), ...directDepartments];

  const expectedMembers = Number(overview.totals.members ?? 0);
  const expectedTalent = Number(overview.totals.talentPool ?? 0);
  const expectedCompanies = Number(overview.totals.companies ?? companies.length);
  const expectedDepartments = Number(overview.totals.departments ?? departments.length);
  if (!Number.isFinite(expectedMembers) || !Number.isFinite(expectedTalent)
    || !Number.isFinite(expectedCompanies) || !Number.isFinite(expectedDepartments)) {
    throw new Error('组织总览的计数格式无效');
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
  onProgress?.({ phase: 'overview', label: '组织总览', loaded: 0, expected: expectedMembers + expectedTalent, pages: 0 });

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
        pageMembersPath('department', department.id, cursor, pageLimit),
        `${department.companyName} / ${department.name} 目录`,
      ),
      { limit, onPage: (page, info) => onProgress?.({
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
      throw new Error(`${department.companyName} / ${department.name} 目录数量与总览不一致：已读取 ${result.total} / 总览 ${expectedDept}`);
    }
    if (Number.isFinite(expectedDept) && result.items.length !== expectedDept) {
      throw new Error(`${department.companyName} / ${department.name} 目录不完整：已读取 ${result.items.length} / 总览 ${expectedDept}`);
    }
    departmentPages += result.pages;
    for (const member of result.items) {
      if (member.inTalentPool) {
        throw new Error(`${department.companyName} / ${department.name} 目录返回了待聘成员，已停止加载`);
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
    label: '人才市场',
    loaded: employees.length,
    expected: expectedMembers + expectedTalent,
    pages: departmentPages,
  });
  const poolResult = await fetchAllPages(
    ({ cursor, limit: pageLimit }) => callApi(
      api,
      pageMembersPath('talent_pool', null, cursor, pageLimit),
      '人才市场目录',
    ),
    { limit, onPage: (page, info) => onProgress?.({
      phase: 'talent',
      label: '人才市场',
      loaded: employees.length + (info?.loaded ?? page.items?.length ?? 0),
      expected: expectedMembers + expectedTalent,
      pages: departmentPages + 1,
    }) },
  );
  rememberGeneratedAt(poolResult);
  if (poolResult.total !== expectedTalent) {
    throw new Error(`人才市场目录数量与总览不一致：已读取 ${poolResult.total} / 总览 ${expectedTalent}`);
  }
  if (poolResult.items.length !== expectedTalent) {
    throw new Error(`人才市场目录不完整：已读取 ${poolResult.items.length} / 总览 ${expectedTalent}`);
  }
  for (const member of poolResult.items) {
    if (!member.inTalentPool) {
      throw new Error('人才市场目录返回了非待聘成员，已停止加载');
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
    throw new Error(`在岗成员目录不完整：已读取 ${employees.length} / 总览 ${expectedMembers}`);
  }
  if (talentPool.length !== expectedTalent) {
    throw new Error(`人才市场目录不完整：已读取 ${talentPool.length} / 总览 ${expectedTalent}`);
  }
  if (departments.length !== expectedDepartments) {
    throw new Error(`部门目录数量与总览不一致：已读取 ${departments.length} / 总览 ${expectedDepartments}`);
  }
  if (companies.length !== expectedCompanies) {
    throw new Error(`品牌数量与总览不一致：已读取 ${companies.length} / 总览 ${expectedCompanies}`);
  }

  onProgress?.({
    phase: 'done',
    label: '全部目录',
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
export async function fetchZoneMembers(api, zone, { limit = DIRECTORY_PAGE_LIMIT, onProgress = null } = {}) {
  if (!zone || typeof zone !== 'object') throw new Error('缺少分区');
  if (zone.kind === 'meeting') {
    return { items: [], pages: 0, total: 0, generatedAt: null };
  }
  if (zone.kind === 'all') throw new Error('全部分区需要完整目录刷新');
  const makePath = (cursor, pageLimit) => {
    const query = new URLSearchParams({ limit: String(pageLimit) });
    if (cursor) query.set('cursor', cursor);
    if (zone.kind === 'department') {
      const departmentId = zone.roomIds?.[0];
      if (!departmentId) throw new Error('分区缺少部门 ID');
      return `/api/campus/org/departments/${encodeURIComponent(departmentId)}/members?${query.toString()}`;
    }
    if (zone.kind === 'company') {
      if (!zone.companyId) throw new Error('分区缺少公司 ID');
      return `/api/campus/org/companies/${encodeURIComponent(zone.companyId)}/members?${query.toString()}`;
    }
    if (zone.kind === 'direct') return `/api/campus/org/direct/members?${query.toString()}`;
    if (zone.kind === 'talent') return pageMembersPath('talent_pool', null, cursor, pageLimit);
    throw new Error(`不支持的分区类型：${zone.kind}`);
  };
  return fetchAllPages(
    ({ cursor, limit: pageLimit }) => callApi(api, makePath(cursor, pageLimit), `${zone.name || '分区'} 目录`),
    { limit, onPage: onProgress },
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
      margin: .9,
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
      margin: .86,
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
      margin: .86,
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
    margin: zone.kind === 'department' ? .84 : .82,
  };
}
