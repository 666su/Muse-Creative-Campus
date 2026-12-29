/**
 * Pure helpers for the two navigable 3D shared meeting rooms.
 *
 * This module has no DOM, Three.js, storage or network dependency so the
 * routing, public occupancy, pagination and meeting-permission presentation
 * rules can be regression-tested without a browser.
 */

export const MEETING_ROOM_PATH = '/campus-meeting-room.html';

export const MEETING_ROOM_IDS = Object.freeze(['shared-a', 'shared-b']);

export const MEETING_ROOM_DEFS = Object.freeze({
  'shared-a': Object.freeze({
    id: 'shared-a',
    name: '共享会议室 A',
    shortName: 'A',
    theme: '暖木 · 青绿',
    blurb: '长桌会议 · 屏幕墙 · 主持位在长桌尽头',
  }),
  'shared-b': Object.freeze({
    id: 'shared-b',
    name: '共享会议室 B',
    shortName: 'B',
    theme: '浅橡 · 琥珀',
    blurb: '临窗会议 · 侧边洽谈角 · 主持位在窗侧尽头',
  }),
});

export const PHASE_LABELS = Object.freeze({
  opening: '主持开场',
  report: '成员汇报',
  discussion: '成员讨论',
  minutes: '主持人纪要',
});

export const MEETING_STATE_LABELS = Object.freeze({
  active: '进行中',
  finished: '已结束',
  interrupted: '已中止',
});

export const TURN_STATE_LABELS = Object.freeze({
  waiting: '等待中',
  queued: '排队中',
  leased: '已分配',
  running: '发言中',
  uncertain: '待核实',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
});

export function isValidRoomId(value) {
  return typeof value === 'string' && MEETING_ROOM_IDS.includes(value);
}

export function meetingRoomHref(roomId) {
  return `${MEETING_ROOM_PATH}?room=${encodeURIComponent(roomId)}`;
}

export function parseRoomQuery(search = '') {
  let params;
  if (search instanceof URLSearchParams) params = search;
  else if (typeof search === 'string') {
    params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  } else {
    params = new URLSearchParams();
  }
  const raw = params.get('room');
  if (raw === null || raw === '') {
    return { mode: 'select', roomId: null, raw: raw ?? '', message: '' };
  }
  if (!isValidRoomId(raw)) {
    const shown = raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
    return {
      mode: 'invalid',
      roomId: null,
      raw,
      message: `未找到会议室「${shown}」。仅支持 shared-a 或 shared-b，请重新选择。`,
    };
  }
  return { mode: 'room', roomId: raw, raw, message: '' };
}

export function resolveRoomFromLocation(locationLike) {
  return parseRoomQuery(locationLike?.search ?? '');
}

function nonNegativeNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function occupancyState(value) {
  if (value === 'occupied' || value === 'busy' || value === 'in_use') return true;
  if (value === 'available' || value === 'free' || value === 'vacant' || value === 'idle') return false;
  return null;
}

/**
 * Read per-room public occupancy defensively. The page works with the current
 * minimal `/meeting-rooms` response and automatically picks up occupancy when
 * the public projection provides `occupied`, `activeMeetingCount` or `state`.
 */
export function occupancyFromRoom(room) {
  if (!room || typeof room !== 'object') {
    return { known: false, occupied: null, activeMeetingCount: null };
  }
  const nested = room.occupancy && typeof room.occupancy === 'object' ? room.occupancy : null;
  const activeMeetingCount = nonNegativeNumber(
    room.activeMeetingCount ?? room.activeMeetings
      ?? nested?.activeMeetingCount ?? nested?.activeMeetings,
  );
  let occupied = null;
  if (typeof room.occupied === 'boolean') occupied = room.occupied;
  else if (typeof nested?.occupied === 'boolean') occupied = nested.occupied;
  else if (occupancyState(room.state) !== null) occupied = occupancyState(room.state);
  else if (occupancyState(room.status) !== null) occupied = occupancyState(room.status);
  if (occupied === null && activeMeetingCount !== null) occupied = activeMeetingCount > 0;
  return { known: occupied !== null, occupied, activeMeetingCount };
}

export function normalizeRoomsPayload(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.rooms)) {
    throw new Error('会议室列表响应格式无效');
  }
  const apiRooms = new Map();
  for (const item of payload.rooms) {
    if (!item || typeof item !== 'object' || !isValidRoomId(item.id)) continue;
    apiRooms.set(item.id, item);
  }
  return MEETING_ROOM_IDS.map((id) => {
    const def = MEETING_ROOM_DEFS[id];
    const item = apiRooms.get(id) || {};
    const occupancy = occupancyFromRoom(item);
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : def.name;
    return {
      ...def,
      name,
      occupied: occupancy.occupied,
      activeMeetingCount: occupancy.activeMeetingCount,
      occupancyKnown: occupancy.known,
    };
  });
}

export function sourceInfo(overview) {
  const source = overview?.source && typeof overview.source === 'object' ? overview.source : {};
  const dataKind = ['demo', 'real'].includes(source.dataKind) ? source.dataKind : 'unconfigured';
  const connectors = Number.isFinite(Number(source.realMuseConnectors)) ? Number(source.realMuseConnectors) : 0;
  if (dataKind === 'demo') {
    return {
      dataKind,
      demo: true,
      real: false,
      label: '演示数据（合成）',
      tone: 'demo',
      description: '当前为本地合成演示数据，不代表真实账号或真实会议；3D 场景和镜头动画仅作演示。',
    };
  }
  if (dataKind === 'real') {
    return {
      dataKind,
      demo: false,
      real: true,
      label: '真实来源声明',
      tone: 'real',
      description: `真实来源声明（CAMPUS_ORG_SOURCE=real），已绑定 Muse 连接器 ${connectors} 位（在线状态见成员列表）；全部离线也不会自动降级为演示。`,
    };
  }
  return {
    dataKind,
    demo: false,
    real: false,
    label: '未声明来源（本地）',
    tone: 'unconfigured',
    description: '未声明数据来源：当前是本地隔离链路，可能是合成/演示数据；不代表真实账号已接入。',
  };
}

export function totalActiveMeetings(overview) {
  return nonNegativeNumber(overview?.totals?.activeMeetings);
}

/**
 * Public availability for one room. Precedence:
 *   1. public `/meeting-rooms` occupancy fields (no meeting content);
 *   2. an active meeting visible to the authenticated viewer in this room;
 *   3. public organization total when it is exactly zero;
 *   4. explicit "unknown" (never guess that a busy room is free).
 */
export function deriveRoomAvailability(rooms, overview, visibleMeetings, roomId) {
  const room = (Array.isArray(rooms) ? rooms : []).find((item) => item && item.id === roomId);
  const occupancy = room
    ? (typeof room.occupancyKnown === 'boolean'
      ? { known: room.occupancyKnown, occupied: room.occupied, activeMeetingCount: room.activeMeetingCount }
      : occupancyFromRoom(room))
    : { known: false, occupied: null, activeMeetingCount: null };
  if (occupancy.known) {
    return occupancy.occupied
      ? {
        state: 'occupied',
        label: '占用中',
        source: 'meeting-rooms',
        known: true,
        occupied: true,
        activeMeetingCount: occupancy.activeMeetingCount,
      }
      : {
        state: 'available',
        label: '空闲 · 可预订',
        source: 'meeting-rooms',
        known: true,
        occupied: false,
        activeMeetingCount: occupancy.activeMeetingCount ?? 0,
      };
  }
  const visibleActive = (Array.isArray(visibleMeetings) ? visibleMeetings : [])
    .filter((meeting) => meeting && meeting.state === 'active' && meeting.roomId === roomId);
  if (visibleActive.length > 0) {
    return {
      state: 'occupied',
      label: '占用中（你可见本场会议）',
      source: 'authorized-meetings',
      known: true,
      occupied: true,
      activeMeetingCount: visibleActive.length,
    };
  }
  const total = totalActiveMeetings(overview);
  if (total === 0) {
    return {
      state: 'available',
      label: '空闲 · 可预订',
      source: 'overview-total',
      known: true,
      occupied: false,
      activeMeetingCount: 0,
    };
  }
  return {
    state: 'unknown',
    label: '占用状态待确认',
    source: total === null ? 'unavailable' : 'overview-total',
    known: false,
    occupied: null,
    activeMeetingCount: null,
    totalActiveMeetings: total,
  };
}

export function availabilityNote(availability) {
  if (!availability) return '公开占用状态读取中…';
  if (availability.state === 'available' && availability.source === 'meeting-rooms') {
    return '公开占用接口显示本房间当前空闲；实际占用以服务端召开会议时的校验为准。';
  }
  if (availability.state === 'available' && availability.source === 'overview-total') {
    return '组织总览当前进行中会议为 0 场，本房间空闲；实际占用以服务端召开会议时的校验为准。';
  }
  if (availability.state === 'occupied' && availability.source === 'meeting-rooms') {
    return '公开占用接口显示本房间占用中。未获授权时只显示公开占用状态，不显示会议标题、议程、参会人、发言或纪要。';
  }
  if (availability.state === 'occupied' && availability.source === 'authorized-meetings') {
    return '你可见的一场进行中会议正在使用本房间；标题、议程、参会人、发言和纪要来自本人 Worker Token 授权的会议数据。';
  }
  if (availability.state === 'unknown') {
    if (Number.isFinite(availability.totalActiveMeetings)) {
      return `当前组织共有 ${availability.totalActiveMeetings} 场进行中会议，公开接口暂未提供逐房占用；最终占用以服务端召开会议时的校验为准，页面不会猜测为空闲。`;
    }
    return '公开占用状态暂不可用；最终占用以服务端召开会议时的校验为准，页面不会猜测为空闲。';
  }
  return '实际占用以服务端召开会议时的校验为准。';
}

export function normalizeSelf(payload) {
  if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string' || !payload.id
    || typeof payload.name !== 'string' || !payload.name) {
    throw new Error('成员身份响应格式无效');
  }
  return {
    id: payload.id,
    name: payload.name,
    role: payload.role === 'manager' ? 'manager' : 'employee',
    providerId: typeof payload.providerId === 'string' && payload.providerId ? payload.providerId : 'muse',
    inTalentPool: Boolean(payload.inTalentPool),
    departmentId: typeof payload.departmentId === 'string' && payload.departmentId ? payload.departmentId : null,
    officeKey: typeof payload.officeKey === 'string' ? payload.officeKey : null,
    enabled: payload.enabled !== false,
  };
}

export function identityLabel(self) {
  if (!self) return '未提供成员令牌';
  const role = self.role === 'manager' ? '经理' : '员工';
  return `${self.name}（${role}${self.inTalentPool ? ' · 待聘' : ''}）`;
}

export function canHostMeeting(self) {
  return Boolean(
    self
    && self.enabled !== false
    && self.role === 'manager'
    && !self.inTalentPool
    && self.providerId === 'muse',
  );
}

export function normalizeMeeting(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  const participants = Array.isArray(raw.participants)
    ? raw.participants
      .filter((person) => person && typeof person.memberId === 'string' && person.memberId)
      .map((person) => ({
        memberId: person.memberId,
        role: person.role === 'chair' ? 'chair' : 'invitee',
        displayName: typeof person.displayName === 'string' && person.displayName
          ? person.displayName : person.memberId,
        departmentId: typeof person.departmentId === 'string' ? person.departmentId : null,
        providerId: typeof person.providerId === 'string' ? person.providerId : 'muse',
      }))
    : [];
  const turns = Array.isArray(raw.turns)
    ? raw.turns
      .filter((turn) => turn && typeof turn.memberId === 'string' && turn.memberId)
      .map((turn) => ({
        memberId: turn.memberId,
        phase: Object.prototype.hasOwnProperty.call(PHASE_LABELS, turn.phase) ? turn.phase : 'report',
        jobId: typeof turn.jobId === 'string' ? turn.jobId : null,
        state: typeof turn.state === 'string' && turn.state ? turn.state : 'waiting',
        text: typeof turn.text === 'string' ? turn.text : '',
        departmentId: typeof turn.departmentId === 'string' ? turn.departmentId : null,
      }))
    : [];
  return {
    id: raw.id,
    departmentId: typeof raw.departmentId === 'string' ? raw.departmentId : null,
    scope: raw.scope === 'cross_org' ? 'cross_org' : 'department',
    roomId: isValidRoomId(raw.roomId) ? raw.roomId : null,
    invitationMode: typeof raw.invitationMode === 'string' && raw.invitationMode
      ? raw.invitationMode : 'auto_accept',
    chairId: typeof raw.chairId === 'string' ? raw.chairId : null,
    title: typeof raw.title === 'string' ? raw.title : '',
    agenda: typeof raw.agenda === 'string' ? raw.agenda : '',
    state: ['active', 'finished', 'interrupted'].includes(raw.state) ? raw.state : 'active',
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : 0,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
    participants,
    turns,
  };
}

export function normalizeMeetingList(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.meetings)) {
    throw new Error('会议列表响应格式无效');
  }
  return payload.meetings.map(normalizeMeeting).filter(Boolean);
}

export function normalizeMeetingDetail(payload) {
  if (!payload || typeof payload !== 'object' || !payload.meeting) {
    throw new Error('会议详情响应格式无效');
  }
  const meeting = normalizeMeeting(payload.meeting);
  if (!meeting) throw new Error('会议详情响应格式无效');
  return meeting;
}

function sortMeetings(meetings) {
  return [...meetings].sort((left, right) => {
    const leftActive = left.state === 'active' ? 0 : 1;
    const rightActive = right.state === 'active' ? 0 : 1;
    if (leftActive !== rightActive) return leftActive - rightActive;
    if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;
    return left.id.localeCompare(right.id);
  });
}

export function meetingsForRoom(meetings, roomId) {
  return sortMeetings((Array.isArray(meetings) ? meetings : []).filter((meeting) => meeting && meeting.roomId === roomId));
}

export function otherMeetings(meetings, roomId) {
  return sortMeetings((Array.isArray(meetings) ? meetings : []).filter((meeting) => meeting && meeting.roomId !== roomId));
}

export function activeMeetingInRoom(meetings, roomId) {
  return (Array.isArray(meetings) ? meetings : [])
    .find((meeting) => meeting && meeting.state === 'active' && meeting.roomId === roomId) || null;
}

export function currentTurnInfo(meeting) {
  const turns = Array.isArray(meeting?.turns) ? meeting.turns : [];
  const index = turns.findIndex((turn) => turn.state !== 'succeeded' || !String(turn.text || '').trim());
  if (index < 0) {
    return {
      index: -1,
      turn: null,
      state: meeting?.state === 'finished' ? 'complete' : 'none',
    };
  }
  return { index, turn: turns[index], state: meeting?.state === 'active' ? 'current' : 'recorded' };
}

export function invitationModeLabel(mode) {
  if (mode === 'auto_accept') return '邀请自动接受（暂无意愿/批准界面）';
  return typeof mode === 'string' && mode ? mode : '未知';
}

export function scopeLabel(scope) {
  return scope === 'cross_org' ? '跨组织' : '部门内';
}

export function phaseLabel(phase) {
  return PHASE_LABELS[phase] || phase || '发言';
}

export function meetingStateLabel(state) {
  return MEETING_STATE_LABELS[state] || state || '未知';
}

export function turnStateLabel(state) {
  return TURN_STATE_LABELS[state] || state || '未知';
}

export function formatTime(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) return '—';
  try {
    return new Date(value).toLocaleString('zh-CN', {
      hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
  } catch {
    return '—';
  }
}

/**
 * Build the five visible seats (one host + up to four invitees). Seat 0 is the
 * host chair; invitee seats follow the real report-turn order so the 3D scene
 * and the authorized turn list agree on who sits where.
 */
export function seatAssignments(meeting) {
  const seats = [0, 1, 2, 3, 4].map((index) => ({
    index,
    role: index === 0 ? 'chair' : 'invitee',
    roleLabel: index === 0 ? '主持位' : `参会位 ${index}`,
    memberId: null,
    displayName: index === 0 ? '等待主持人' : '空位',
    empty: true,
  }));
  if (!meeting) return seats;
  const participants = Array.isArray(meeting.participants) ? meeting.participants : [];
  const names = new Map(participants.map((person) => [person.memberId, person.displayName]));
  const chair = participants.find((person) => person.role === 'chair')
    || participants.find((person) => person.memberId === meeting.chairId);
  if (chair) {
    seats[0] = {
      index: 0,
      role: 'chair',
      roleLabel: '主持位',
      memberId: chair.memberId,
      displayName: chair.displayName,
      empty: false,
    };
  }
  const reportOrder = (Array.isArray(meeting.turns) ? meeting.turns : [])
    .filter((turn) => turn.phase === 'report')
    .map((turn) => turn.memberId);
  const inviteeIds = [];
  const add = (memberId) => {
    if (!memberId || memberId === chair?.memberId || inviteeIds.includes(memberId)) return;
    inviteeIds.push(memberId);
  };
  reportOrder.forEach(add);
  participants.filter((person) => person.role === 'invitee').forEach((person) => add(person.memberId));
  inviteeIds.slice(0, 4).forEach((memberId, offset) => {
    seats[offset + 1] = {
      index: offset + 1,
      role: 'invitee',
      roleLabel: `参会位 ${offset + 1}`,
      memberId,
      displayName: names.get(memberId) || memberId,
      empty: false,
    };
  });
  return seats;
}

export function speakerSeatIndex(meeting) {
  if (!meeting || meeting.state !== 'active') return null;
  const current = currentTurnInfo(meeting);
  if (!current.turn) return null;
  const seat = seatAssignments(meeting).find((item) => item.memberId === current.turn.memberId);
  return seat ? seat.index : null;
}

export function isCurrentTurnRunning(meeting) {
  if (!meeting || meeting.state !== 'active') return false;
  const current = currentTurnInfo(meeting);
  return Boolean(current.turn && current.turn.jobId && current.turn.state === 'running');
}

export function departmentsFromOverview(overview) {
  const rows = [];
  for (const company of Array.isArray(overview?.companies) ? overview.companies : []) {
    for (const department of Array.isArray(company?.departments) ? company.departments : []) {
      if (!department?.id) continue;
      rows.push({
        id: department.id,
        name: department.name || '未命名部门',
        companyId: company.id || null,
        companyName: company.name || '未命名公司',
        kind: 'brand',
      });
    }
  }
  for (const department of Array.isArray(overview?.direct?.departments) ? overview.direct.departments : []) {
    if (!department?.id) continue;
    rows.push({
      id: department.id,
      name: department.name || '未命名部门',
      companyId: null,
      companyName: '集团直属',
      kind: 'direct',
    });
  }
  return rows;
}

export function departmentNameMap(overview) {
  const map = new Map();
  for (const department of departmentsFromOverview(overview)) {
    map.set(department.id, department.kind === 'direct'
      ? `集团直属 / ${department.name}`
      : `${department.companyName} / ${department.name}`);
  }
  return map;
}

export function eligibleInvitees(members, { self, scope = 'cross_org', departmentId = null } = {}) {
  const selfId = self?.id || null;
  const targetDepartmentId = departmentId || self?.departmentId || null;
  const seen = new Set();
  const result = [];
  for (const member of Array.isArray(members) ? members : []) {
    if (!member || typeof member.memberId !== 'string' || !member.memberId) continue;
    if (seen.has(member.memberId) || member.memberId === selfId) continue;
    if (member.enabled === false || member.inTalentPool) continue;
    const executable = member.capabilities && typeof member.capabilities.execute === 'boolean'
      ? member.capabilities.execute
      : member.providerId === 'muse';
    if (!executable) continue;
    if (scope === 'department') {
      if (!targetDepartmentId) continue;
      if (member.effectiveDepartmentId !== targetDepartmentId) continue;
    }
    seen.add(member.memberId);
    result.push(member);
  }
  return result.sort((left, right) => {
    const leftKey = `${left.companyName || ''}\u0000${left.departmentName || ''}\u0000${left.displayName || ''}\u0000${left.memberId}`;
    const rightKey = `${right.companyName || ''}\u0000${right.departmentName || ''}\u0000${right.displayName || ''}\u0000${right.memberId}`;
    return leftKey.localeCompare(rightKey, 'zh-CN');
  });
}

export function inviteeOptionLabel(member) {
  const company = member.companyName || '集团直属';
  const department = member.departmentName || '未命名部门';
  return `${member.displayName || member.memberId} · ${company} / ${department}`;
}

/**
 * Follow keyset pagination until hasMore is false. Duplicate member IDs across
 * pages are ignored, a non-advancing cursor fails loudly, and a hard page cap
 * prevents an accidental infinite loop.
 */
export async function loadAllPages(fetchPage, { limit = 50, maxPages = 100 } = {}) {
  if (typeof fetchPage !== 'function') throw new Error('缺少分页读取函数');
  const items = [];
  const seen = new Set();
  let cursor = '';
  let pages = 0;
  let total = null;
  while (pages < maxPages) {
    const page = await fetchPage({ cursor: cursor || undefined, limit });
    if (!page || typeof page !== 'object' || !Array.isArray(page.items)) {
      throw new Error('分页响应格式无效');
    }
    if (Number.isFinite(Number(page.total))) total = Number(page.total);
    for (const item of page.items) {
      const key = item && typeof item.memberId === 'string' ? item.memberId : null;
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    pages += 1;
    if (!page.hasMore) return { items, pages, total };
    if (typeof page.nextCursor !== 'string' || !page.nextCursor || page.nextCursor === cursor) {
      throw new Error('分页游标无效或未前进');
    }
    cursor = page.nextCursor;
  }
  throw new Error('分页超过上限');
}

/**
 * Load eligible invitees from existing department directory pages. Every
 * department under brand companies and direct departments is scanned; no
 * second organization dataset is created.
 */
export async function collectEligibleMembers({
  overview, self, scope = 'cross_org', departmentId = null, fetchPage, limit = 50, maxPages = 100,
}) {
  if (typeof fetchPage !== 'function') throw new Error('缺少成员目录分页读取函数');
  const targetDepartmentId = departmentId || self?.departmentId || null;
  const departments = departmentsFromOverview(overview).filter((department) => (
    scope !== 'department' || department.id === targetDepartmentId
  ));
  const all = [];
  const pagesByDepartment = [];
  let pages = 0;
  for (const department of departments) {
    const result = await loadAllPages(async ({ cursor, limit: pageLimit }) => {
      const page = await fetchPage({
        departmentId: department.id, cursor, limit: pageLimit,
      });
      if (!page || typeof page !== 'object' || !Array.isArray(page.items)) {
        throw new Error(`部门「${department.name}」成员分页响应格式无效`);
      }
      if (page.id && page.id !== department.id) {
        throw new Error(`部门「${department.name}」分页响应与请求不匹配`);
      }
      if (page.scope && page.scope !== 'department') {
        throw new Error(`部门「${department.name}」分页响应范围不匹配`);
      }
      return page;
    }, { limit, maxPages });
    pages += result.pages;
    pagesByDepartment.push({
      departmentId: department.id, pages: result.pages, total: result.total,
    });
    for (const member of result.items) {
      all.push({
        ...member,
        companyId: member.companyId ?? department.companyId,
        companyName: member.companyName ?? department.companyName,
        departmentId: member.departmentId ?? department.id,
        departmentName: member.departmentName ?? department.name,
      });
    }
  }
  return {
    items: eligibleInvitees(all, { self, scope, departmentId: targetDepartmentId }),
    pages,
    pagesByDepartment,
    departmentsScanned: departments.length,
    fetched: all.length,
  };
}

export function buildMeetingDraft(input) {
  const scope = input?.scope === 'department' ? 'department'
    : input?.scope === 'cross_org' ? 'cross_org' : null;
  if (!scope) throw new Error('请选择会议范围（跨组织或本部门）');
  const chairId = String(input.chairId ?? '').trim();
  if (!chairId) throw new Error('缺少主持经理身份');
  const title = String(input.title ?? '').trim();
  if (!title) throw new Error('请填写会议主题');
  if (title.length > 90) throw new Error('会议主题不能超过 90 个字符');
  const agenda = String(input.agenda ?? '').trim();
  if (!agenda) throw new Error('请填写会议议程');
  if (agenda.length > 2500) throw new Error('会议议程不能超过 2500 个字符');
  const participantIds = [...new Set(
    (Array.isArray(input.participantIds) ? input.participantIds : [])
      .map((value) => String(value ?? '').trim())
      .filter(Boolean),
  )];
  if (!participantIds.length) throw new Error('请至少邀请一位成员');
  if (participantIds.length > 4) throw new Error('最多邀请 4 位成员');
  if (participantIds.includes(chairId)) throw new Error('受邀成员不能包含主持人本人');
  const rawRoomId = input.roomId == null ? '' : String(input.roomId).trim();
  if (rawRoomId && !isValidRoomId(rawRoomId)) {
    throw new Error('会议室无效，仅支持 shared-a 或 shared-b');
  }
  if (scope === 'cross_org' && !rawRoomId) {
    throw new Error('跨组织会议必须选择共享会议室 A 或 B');
  }
  let departmentId = null;
  if (scope === 'department') {
    departmentId = String(input.departmentId ?? '').trim();
    if (!departmentId) throw new Error('本部门会议缺少部门信息');
  }
  return {
    scope,
    chairId,
    participantIds,
    title,
    agenda,
    roomId: rawRoomId || null,
    departmentId,
  };
}

export function meetingRequestBody(draft, requestId) {
  const id = String(requestId ?? '').trim();
  if (!id) throw new Error('缺少会议请求 ID');
  const body = {
    scope: draft.scope,
    chairId: draft.chairId,
    participantIds: [...draft.participantIds],
    title: draft.title,
    agenda: draft.agenda,
    requestId: id,
  };
  if (draft.roomId) body.roomId = draft.roomId;
  if (draft.scope === 'department') body.departmentId = draft.departmentId;
  return body;
}

export function draftFingerprint(draft) {
  return JSON.stringify([
    draft.scope,
    draft.roomId || null,
    draft.departmentId || null,
    draft.chairId,
    draft.participantIds,
    draft.title,
    draft.agenda,
  ]);
}

export function newRequestId() {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
  return `mr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function summarizeMeetingsForRoom(meetings, roomId) {
  const inRoom = meetingsForRoom(meetings, roomId);
  const others = otherMeetings(meetings, roomId);
  return {
    roomMeetings: inRoom,
    otherMeetings: others,
    activeRoomMeeting: activeMeetingInRoom(meetings, roomId),
  };
}
