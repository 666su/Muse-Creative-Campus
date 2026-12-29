/**
 * Shared 3D meeting rooms: stable room paths, public occupancy, authorized
 * meeting reads and host convening using the existing campus org APIs.
 *
 * No admin token is requested or used here. A member's own office Worker Token
 * is kept only in this tab's sessionStorage and sent as a Bearer token to the
 * existing endpoints. Meeting content is never rendered without a successful
 * authorized response.
 */
import {
  MEETING_ROOM_DEFS, MEETING_ROOM_IDS, activeMeetingInRoom,
  availabilityNote, buildMeetingDraft, canHostMeeting, collectEligibleMembers,
  currentTurnInfo, departmentNameMap, deriveRoomAvailability, draftFingerprint,
  formatTime, identityLabel, invitationModeLabel, isCurrentTurnRunning,
  meetingRequestBody, meetingRoomHref, meetingStateLabel, newRequestId,
  normalizeMeetingDetail, normalizeMeetingList, normalizeRoomsPayload, normalizeSelf,
  phaseLabel, resolveRoomFromLocation, scopeLabel, sourceInfo, summarizeMeetingsForRoom,
  turnStateLabel,
} from './src/meeting-room-core.js';

const T = (zh, en) => (window.CampusUi ? window.CampusUi.t(zh, en) : zh);
const isEnglishUi = () => Boolean(window.CampusUi && window.CampusUi.isEnglish);

// English copy for the static HTML (data-i18n / data-i18n-attr). The Chinese
// text stays in the HTML as the default; ui-shell swaps it when English is on.
const STATIC_EN = {
  title: 'Shared Meeting Rooms · Muse Creative Campus',
  metaDescription: 'Muse Creative Campus: two enterable 3D shared meeting rooms. View public occupancy, and use your own Worker Token to see authorized meetings, speaking turns and minutes.',
  navAria: 'Campus navigation',
  navOverview: '← 3D Staff Overview',
  navOrg: 'Organization',
  navMeetingRooms: 'Meeting rooms',
  pageTitle: 'Shared Meeting Rooms',
  roomTitleSelect: 'Choose a meeting room',
  subtitleSelect: 'Choose Shared Meeting Room A or B from the meeting area to enter the navigable 3D meeting space.',
  sourceLoading: 'Reading data source…',
  connecting: 'Connecting to the campus service…',
  uiPrefsAria: 'Interface language and theme',
  selectionKicker: '3D meeting space entrance',
  selectionTitle: 'Choose a shared meeting room',
  selectionIntro: 'Each of the two meeting rooms has a stable path that can be bookmarked or refreshed. Choose A or B here first; once inside you can see the long table, the host seat and four participant seats.',
  selectionHelpPublic: 'The public view shows only whether the room is occupied or free; it does not show meeting titles, agendas, participants, speech or minutes. Meeting content requires your own office Worker Token.',
  selectionHelpInvite: 'Invitations are auto-accepted (no accept/decline UI yet); uninvited members cannot see the meeting. Cancelling a meeting is still limited to the campus owner.',
  invalidKicker: 'Invalid meeting room path',
  invalidTitle: 'Meeting room not found',
  reselectRoom: 'Choose another meeting room',
  enterRoomA: 'Enter Shared Meeting Room A',
  enterRoomB: 'Enter Shared Meeting Room B',
  backOverview: 'Back to 3D Staff Overview',
  invalidHelpLead: 'Only valid paths are',
  invalidHelpMid: 'and',
  invalidHelpTail: '. This page will not load the 3D scene or meeting data with an unknown room parameter.',
  stageAria: '3D shared meeting room',
  roomSwitchAria: 'Switch shared meeting room',
  roomAName: 'Shared Meeting Room A',
  roomBName: 'Shared Meeting Room B',
  resetView: 'Reset view',
  toggleTour: 'Demo tour',
  canvasAria: '3D shared meeting room scene: long table, host seat and four participant seats',
  sceneDemoFlag: '3D demo scene · Not a real surveillance feed',
  statusLoading: 'Reading public status…',
  fallbackTitle: '3D scene cannot start right now',
  fallbackText: 'This browser has no usable WebGL rendering environment. Meeting identity, meeting list and convening on the right remain usable; the page will not fabricate speech or meeting content.',
  sceneHint: 'Drag to rotate · Scroll to zoom · Double-click to reset · Arrow keys also rotate',
  legendAria: 'Seat legend',
  legendHost: 'Host seat (end of the long table)',
  legendGuest: 'Participant seats (up to 4)',
  legendEmpty: 'Vacant when not authorized',
  publicStatusLoading: 'Reading public occupancy…',
  sideAria: 'Meeting identity, list and actions',
  identityHeading: 'Member identity',
  badgeUnauthorized: 'Not authorized',
  identityHelp: 'Only the meeting host, invited members or the campus owner can see meeting content. Use the member\'s own office Worker Token; the token is kept only in this tab, never written to the URL, and admin tokens are never used as a substitute.',
  tokenLabel: 'Member Worker Token',
  tokenPlaceholder: 'office Worker Token of a synthetic/local member',
  loadMyMeetings: 'Load my meetings',
  clearToken: 'Clear token',
  identityNoToken: 'No member token provided · Public occupancy only',
  myMeetingsHeading: 'My visible meetings',
  refresh: 'Refresh',
  meetingListNote: 'After a Worker Token is provided, only meetings you host or are invited to are loaded; uninvited members and talent-pool members cannot see the meeting list.',
  detailHeading: 'Meeting details',
  closeDetail: 'Collapse',
  hostHeading: 'Convene a meeting',
  hostBadge: 'Hosting manager',
  hostInviteNote: 'Invitations are auto-accepted (no accept/decline UI yet); uninvited members cannot see the meeting, speech or minutes. Cancelling is still limited to the campus owner.',
  scopeLabel: 'Meeting scope',
  scopeCrossOrgOption: 'Cross-organization (brand subsidiaries / group direct departments)',
  scopeDepartmentOption: 'This department (legacy intra-department flow)',
  hostRoomLabel: 'Shared meeting room',
  participantsLabel: 'Invited members (1–4, multi-select)',
  candidatesIdle: 'Eligible members will be loaded page by page once expanded.',
  titleLabel: 'Meeting topic',
  titlePlaceholder: 'e.g. Cross-organization content collaboration meeting',
  agendaLabel: 'Meeting agenda',
  agendaPlaceholder: 'Describe what needs to be confirmed, the reporting scope and the expected minutes',
  createMeeting: 'Convene meeting',
  reloadCandidates: 'Reload candidate members',
  hostHelp: 'The host is the manager matching the current Worker Token; candidates include only enabled, non-talent-pool members with Muse execution capability, paged from the existing department directory API. Department meetings can keep the legacy flow without selecting a shared meeting room.',
};

if (window.CampusUi && typeof window.CampusUi.applyStaticI18n === 'function') {
  window.CampusUi.applyStaticI18n(STATIC_EN);
}

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'campus.org.memberToken';
const ROOM_NAMES = {
  'shared-a': '共享会议室 A',
  'shared-b': '共享会议室 B',
};

// The two shared rooms are fixed UI definitions (their names/descriptions are
// not meeting data), so their default copy is translated. Any custom room name
// coming from the API is treated as data and passes through unchanged.
const ROOM_NAME_EN = {
  '共享会议室 A': 'Shared Meeting Room A',
  '共享会议室 B': 'Shared Meeting Room B',
};
const ROOM_THEME_EN = {
  '暖木 · 青绿': 'Warm wood · Teal',
  '浅橡 · 琥珀': 'Light oak · Amber',
  '3D 会议空间': '3D meeting space',
};
const ROOM_BLURB_EN = {
  '长桌会议 · 屏幕墙 · 主持位在长桌尽头': 'Long-table meeting · Screen wall · Host seat at the far end of the table',
  '临窗会议 · 侧边洽谈角 · 主持位在窗侧尽头': 'Window-side meeting · Side lounge corner · Host seat at the window end',
};
const AVAILABILITY_LABEL_EN = {
  '占用中': 'Occupied',
  '空闲 · 可预订': 'Available · Bookable',
  '占用中（你可见本场会议）': 'Occupied (you can see this meeting)',
  '占用状态待确认': 'Occupancy pending confirmation',
};
const AVAILABILITY_NOTE_EN = {
  '公开占用状态读取中…': 'Reading public occupancy…',
  '公开占用接口显示本房间当前空闲；实际占用以服务端召开会议时的校验为准。': 'The public occupancy API shows this room is currently free; actual occupancy is validated by the server when a meeting is convened.',
  '组织总览当前进行中会议为 0 场，本房间空闲；实际占用以服务端召开会议时的校验为准。': 'The organization overview shows 0 active meetings, so this room is free; actual occupancy is validated by the server when a meeting is convened.',
  '公开占用接口显示本房间占用中。未获授权时只显示公开占用状态，不显示会议标题、议程、参会人、发言或纪要。': 'The public occupancy API shows this room is occupied. Without authorization, only public occupancy is shown; meeting titles, agendas, participants, speech and minutes are not shown.',
  '你可见的一场进行中会议正在使用本房间；标题、议程、参会人、发言和纪要来自本人 Worker Token 授权的会议数据。': 'An active meeting visible to you is using this room; its title, agenda, participants, speech and minutes come from meeting data authorized by your own Worker Token.',
  '公开占用状态暂不可用；最终占用以服务端召开会议时的校验为准，页面不会猜测为空闲。': 'Public occupancy is temporarily unavailable; final occupancy is validated by the server when a meeting is convened, and this page will not guess that a room is free.',
  '实际占用以服务端召开会议时的校验为准。': 'Actual occupancy is validated by the server when a meeting is convened.',
};
const SOURCE_LABEL_EN = {
  '演示数据（合成）': 'Demo data (synthetic)',
  '真实来源声明': 'Real source declaration',
  '未声明来源（本地）': 'Source not declared (local)',
};
const SCOPE_EN = { '跨组织': 'Cross-organization', '部门内': 'Department' };
const MEETING_STATE_EN = { '进行中': 'Active', '已结束': 'Finished', '已中止': 'Interrupted', '未知': 'Unknown' };
const PHASE_EN = {
  '主持开场': 'Host opening',
  '成员汇报': 'Member report',
  '成员讨论': 'Member discussion',
  '主持人纪要': 'Host minutes',
  '发言': 'Speech',
};
const TURN_STATE_EN = {
  '等待中': 'Waiting',
  '排队中': 'Queued',
  '已分配': 'Assigned',
  '发言中': 'Speaking',
  '待核实': 'Pending verification',
  '已完成': 'Completed',
  '失败': 'Failed',
  '已取消': 'Cancelled',
  '未知': 'Unknown',
};
const INVITATION_EN = {
  '邀请自动接受（暂无意愿/批准界面）': 'Invitations auto-accepted (no accept/decline UI yet)',
  '未知': 'Unknown',
};
const CORE_MESSAGE_EN = {
  '会议室列表响应格式无效': 'Invalid meeting room list response format',
  '组织总览响应格式无效': 'Invalid organization overview response format',
  '成员身份响应格式无效': 'Invalid member identity response format',
  '会议列表响应格式无效': 'Invalid meeting list response format',
  '会议详情响应格式无效': 'Invalid meeting detail response format',
  '缺少分页读取函数': 'Missing paginated fetch function',
  '分页响应格式无效': 'Invalid pagination response format',
  '分页游标无效或未前进': 'Pagination cursor is invalid or did not advance',
  '分页超过上限': 'Pagination exceeded the page limit',
  '缺少成员目录分页读取函数': 'Missing member directory paginated fetch function',
  '请选择会议范围（跨组织或本部门）': 'Please choose a meeting scope (cross-organization or this department)',
  '缺少主持经理身份': 'Missing host manager identity',
  '请填写会议主题': 'Please fill in the meeting topic',
  '会议主题不能超过 90 个字符': 'The meeting topic cannot exceed 90 characters',
  '请填写会议议程': 'Please fill in the meeting agenda',
  '会议议程不能超过 2500 个字符': 'The meeting agenda cannot exceed 2500 characters',
  '请至少邀请一位成员': 'Please invite at least one member',
  '最多邀请 4 位成员': 'At most 4 members can be invited',
  '受邀成员不能包含主持人本人': 'Invited members cannot include the host',
  '会议室无效，仅支持 shared-a 或 shared-b': 'Invalid meeting room; only shared-a or shared-b is supported',
  '跨组织会议必须选择共享会议室 A 或 B': 'Cross-organization meetings must select Shared Meeting Room A or B',
  '本部门会议缺少部门信息': 'This department meeting is missing department information',
  '缺少会议请求 ID': 'Missing meeting request ID',
};
const SCENE_LABEL_EN = {
  '主持位': 'Chair',
  '参会位 1': 'Seat 1',
  '参会位 2': 'Seat 2',
  '参会位 3': 'Seat 3',
  '参会位 4': 'Seat 4',
  '等待主持人': 'Waiting for host',
  '空位': 'Vacant',
};

const state = {
  view: { mode: 'loading', roomId: null, raw: '', message: '' },
  rooms: normalizeRoomsPayload({ rooms: [] }),
  overview: null,
  source: sourceInfo(null),
  roomsError: '',
  overviewError: '',
  publicError: '',
  token: '',
  self: null,
  identityError: '',
  identityLoading: false,
  meetings: [],
  meetingsError: '',
  meetingsBusy: false,
  meetingsPromise: null,
  selectedMeetingId: null,
  selectedMeeting: null,
  userDismissedDetail: false,
  availability: null,
  activeRoomMeeting: null,
  localRoomOverride: null,
  candidates: [],
  candidatesKey: '',
  candidatesMeta: null,
  candidatesLoading: false,
  candidatesLoaded: false,
  candidatesError: '',
  hostSubmitting: false,
  hostDraftRequestId: newRequestId(),
  hostDraftFingerprint: null,
  scene: null,
  sceneReady: false,
  sceneError: '',
  sceneLabelObserver: null,
  autoTour: false,
  reducedMotion: false,
  publicTimer: null,
  meetingsTimer: null,
  disposed: false,
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function translateRoomName(name) {
  if (!isEnglishUi() || !name) return name;
  return ROOM_NAME_EN[name] || name;
}

function roomThemeText(theme) {
  if (!isEnglishUi() || !theme) return theme;
  return ROOM_THEME_EN[theme] || theme;
}

function roomBlurbText(blurb) {
  if (!isEnglishUi() || !blurb) return blurb;
  return ROOM_BLURB_EN[blurb] || blurb;
}

function availabilityLabelText(availability) {
  const label = availability?.label || '';
  return isEnglishUi() ? (AVAILABILITY_LABEL_EN[label] || label) : label;
}

function availabilityText(availability) {
  const note = availabilityNote(availability);
  if (!isEnglishUi()) return note;
  if (AVAILABILITY_NOTE_EN[note]) return AVAILABILITY_NOTE_EN[note];
  const counted = note.match(/^当前组织共有 (\d+) 场进行中会议/);
  if (counted) {
    return `There are currently ${counted[1]} active meetings in the organization, and the public API does not yet provide per-room occupancy; final occupancy is validated by the server when a meeting is convened, and this page will not guess that a room is free.`;
  }
  return note;
}

function localizeCoreMessage(message) {
  if (!isEnglishUi() || !message) return message;
  if (CORE_MESSAGE_EN[message]) return CORE_MESSAGE_EN[message];
  const invalidPage = message.match(/^部门「(.+)」成员分页响应格式无效$/);
  if (invalidPage) return `Department "${invalidPage[1]}" member pagination response is invalid`;
  const mismatchedPage = message.match(/^部门「(.+)」分页响应与请求不匹配$/);
  if (mismatchedPage) return `Department "${mismatchedPage[1]}" pagination response does not match the request`;
  const wrongScope = message.match(/^部门「(.+)」分页响应范围不匹配$/);
  if (wrongScope) return `Department "${wrongScope[1]}" pagination response scope does not match`;
  return message;
}

function scopeText(scope) {
  const label = scopeLabel(scope);
  return isEnglishUi() ? (SCOPE_EN[label] || label) : label;
}

function meetingStateText(stateName) {
  const label = meetingStateLabel(stateName);
  return isEnglishUi() ? (MEETING_STATE_EN[label] || label) : label;
}

function phaseText(phase) {
  const label = phaseLabel(phase);
  return isEnglishUi() ? (PHASE_EN[label] || label) : label;
}

function turnStateText(turnState) {
  const label = turnStateLabel(turnState);
  return isEnglishUi() ? (TURN_STATE_EN[label] || label) : label;
}

function invitationText(mode) {
  const label = invitationModeLabel(mode);
  return isEnglishUi() ? (INVITATION_EN[label] || label) : label;
}

function identityText(self) {
  if (!self) return T('未提供成员令牌', 'No member token provided');
  const roleZh = self.role === 'manager' ? '经理' : '员工';
  const roleEn = self.role === 'manager' ? 'Manager' : 'Employee';
  return T(
    `${self.name}（${roleZh}${self.inTalentPool ? ' · 待聘' : ''}）`,
    `${self.name} (${roleEn}${self.inTalentPool ? ' · Talent pool' : ''})`,
  );
}

function orgPathText(value) {
  if (!isEnglishUi() || !value) return value;
  return String(value)
    .replace(/^集团直属 \/ /, 'Group Direct / ')
    .replace(/未命名部门/g, 'Unnamed department')
    .replace(/未命名公司/g, 'Unnamed company');
}

function inviteeLabel(member) {
  const company = member.companyName || T('集团直属', 'Group Direct');
  const department = member.departmentName || T('未命名部门', 'Unnamed department');
  return `${member.displayName || member.memberId} · ${company} / ${department}`;
}

function sourceLabelText(source) {
  return isEnglishUi() ? (SOURCE_LABEL_EN[source.label] || source.label) : source.label;
}

function sourceDescriptionText(source) {
  if (!isEnglishUi()) return source.description;
  if (source.dataKind === 'demo') {
    return 'Local synthetic demo data; it does not represent real accounts or real meetings. The 3D scene and camera animation are for demonstration only.';
  }
  if (source.dataKind === 'real') {
    const connectors = Number(state.overview?.source?.realMuseConnectors) || 0;
    return `Real data source (CAMPUS_ORG_SOURCE=real); ${connectors} Muse connectors bound (see member list for online status). Being fully offline never falls back to demo data.`;
  }
  return 'Data source not declared: this is a local isolated pipeline and may be synthetic/demo data; it does not mean real accounts are connected.';
}

function invalidDetailText(message) {
  if (!isEnglishUi()) return message;
  const raw = state.view.raw || '';
  const shown = raw.length > 80 ? `${raw.slice(0, 80)}…` : raw;
  return `Meeting room "${shown}" was not found. Only shared-a or shared-b is supported; please choose again.`;
}

function translateSceneLabels() {
  if (!isEnglishUi()) return;
  const root = $('scene-labels');
  if (!root || typeof root.querySelectorAll !== 'function') return;
  for (const node of root.querySelectorAll('.mr-seat-role, .mr-seat-name')) {
    const translated = SCENE_LABEL_EN[node.textContent];
    if (translated && node.textContent !== translated) node.textContent = translated;
  }
}

function watchSceneLabels() {
  if (!isEnglishUi()) return;
  const root = $('scene-labels');
  if (!root) return;
  translateSceneLabels();
  if (typeof MutationObserver === 'undefined') return;
  try {
    state.sceneLabelObserver = new MutationObserver(() => translateSceneLabels());
    state.sceneLabelObserver.observe(root, { childList: true, subtree: true, characterData: true });
  } catch { /* best effort: labels stay as rendered by the scene */ }
}

function notice(message = '', tone = '') {
  const el = $('notice');
  if (!el) return;
  el.textContent = message;
  el.className = `mr-notice${tone ? ` is-${tone}` : ''}`;
}

function friendlyError(error) {
  if (!error) return T('操作失败，请稍后重试。', 'Operation failed. Please try again later.');
  const status = error.status;
  const raw = String(error.message || '');
  if (error.network) return raw || T('无法连接园区服务，请确认 49623 Host 正在运行。', 'Cannot reach the campus service. Make sure the 49623 host is running.');
  if (status === 401) return T('Worker Token 无效或已失效（401）；请重新输入成员自己的 office Worker Token。', 'The Worker Token is invalid or has expired (401). Please re-enter the member\'s own office Worker Token.');
  if (status === 403) {
    if (/manager token|office manager/i.test(raw)) return T('需要主持经理自己的 office Worker Token（403），不能使用员工令牌或园区管理员令牌。', 'The hosting manager\'s own office Worker Token is required (403); employee tokens or campus admin tokens cannot be used.');
    return T(`当前成员身份无权执行该操作（403）：${raw}`, `The current member identity is not allowed to perform this action (403): ${raw}`);
  }
  if (status === 404) return T(`未找到对应资源（404）：${raw}`, `Resource not found (404): ${raw}`);
  if (status === 409) {
    if (/already occupied/i.test(raw)) return T('该共享会议室当前已被占用（409），请选择另一间或稍后重试。', 'This shared meeting room is already occupied (409); please choose the other room or try again later.');
    if (/request ID is already used/i.test(raw)) return T('同一请求 ID 已用于不同的会议内容（409），请检查或修改后重试。', 'The same request ID was already used for different meeting content (409); please review or edit and try again.');
    if (/department active meeting limit/i.test(raw)) return T('主办部门进行中会议已达上限（409）。', 'The hosting department has reached its active meeting limit (409).');
    if (/talent pool/i.test(raw)) return T('待聘成员不能参会（409）。', 'Talent-pool members cannot attend meetings (409).');
    if (/no cloud execution path/i.test(raw)) return T('该成员不具备 Muse 执行能力，不能参会（409）。', 'This member has no Muse execution capability and cannot attend meetings (409).');
    return T(`操作冲突（409）：${raw}`, `Operation conflict (409): ${raw}`);
  }
  if (status === 400) return T(`请求参数有误（400）：${raw}`, `Invalid request parameters (400): ${raw}`);
  return localizeCoreMessage(raw) || T('操作失败，请稍后重试。', 'Operation failed. Please try again later.');
}

async function api(path, { method = 'GET', token = null, body, timeout = 12000 } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(timeout) : undefined,
    });
  } catch (error) {
    const failure = new Error(T('无法连接园区服务，请确认 49623 Host 正在运行。', 'Cannot reach the campus service. Make sure the 49623 host is running.'));
    failure.network = true;
    failure.cause = error;
    throw failure;
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!response.ok) {
    const failure = new Error(data?.message || data?.error || T(`请求失败（HTTP ${response.status}）`, `Request failed (HTTP ${response.status})`));
    failure.status = response.status;
    failure.code = data?.error || null;
    throw failure;
  }
  return data;
}

function roomDef(roomId) {
  return state.rooms.find((room) => room.id === roomId)
    || { ...(MEETING_ROOM_DEFS[roomId] || { id: roomId, name: ROOM_NAMES[roomId] || roomId, theme: '', blurb: '' }), occupancyKnown: false };
}

function currentRoomName(roomId) {
  if (!roomId) return T('未指定共享会议室（部门内旧流程）', 'No shared meeting room selected (legacy department flow)');
  return translateRoomName(roomDef(roomId).name || ROOM_NAMES[roomId] || roomId);
}

function roomDisplayName(roomId) {
  return translateRoomName(roomDef(roomId).name || ROOM_NAMES[roomId] || roomId);
}

function effectiveRooms() {
  const override = state.localRoomOverride;
  if (!override || override.roomId !== state.view.roomId) return state.rooms;
  return state.rooms.map((room) => (room.id === override.roomId
    ? { ...room, occupied: override.occupied, activeMeetingCount: override.activeMeetingCount, occupancyKnown: true }
    : room));
}

function computeAvailability() {
  return deriveRoomAvailability(effectiveRooms(), state.overview, state.meetings, state.view.roomId);
}

function updateConnection() {
  const el = $('connection');
  if (!el) return;
  let text = T('已连接 · 公开占用状态可用', 'Connected · Public occupancy available');
  let error = false;
  if (state.publicError) {
    text = T('公开接口连接异常，页面会保留上次可用信息', 'Public API connection error; the page keeps the last known information');
    error = true;
  } else if (state.token && state.identityError) {
    text = T('已连接 · 成员身份待核对', 'Connected · Member identity pending verification');
    error = true;
  } else if (state.token && state.self) {
    text = T(`已连接 · ${identityLabel(state.self)}`, `Connected · ${identityText(state.self)}`);
  } else if (state.view.mode === 'room') {
    text = T('已连接 · 公开占用状态可用（未授权会议正文）', 'Connected · Public occupancy available (meeting content not authorized)');
  }
  el.textContent = text;
  el.classList.toggle('is-error', error);
}

function renderSource() {
  const source = state.source;
  const badge = $('source-badge');
  badge.className = `mr-badge is-${source.tone}`;
  badge.textContent = sourceLabelText(source);
  const banner = $('source-banner');
  if (state.publicError && !state.overview) {
    banner.hidden = false;
    banner.className = 'mr-banner is-error';
    banner.textContent = T(`公开接口暂时不可用：${state.publicError} 页面不会显示虚构的会议内容或成员。`, `Public API temporarily unavailable: ${state.publicError} This page will not show fabricated meeting content or members.`);
    return;
  }
  banner.hidden = false;
  banner.className = `mr-banner is-${source.tone}`;
  const totals = state.overview?.totals;
  const totalsText = totals
    ? T(` 组织总览：在岗 ${Number(totals.members) || 0} 人、待聘 ${Number(totals.talentPool) || 0} 位、进行中会议 ${Number(totals.activeMeetings) || 0} 场。`, ` Organization overview: ${Number(totals.members) || 0} on duty, ${Number(totals.talentPool) || 0} in talent pool, ${Number(totals.activeMeetings) || 0} active meetings.`)
    : '';
  banner.textContent = `${sourceDescriptionText(source)}${totalsText}`;
}

function renderSelection() {
  const cards = $('room-cards');
  if (!cards) return;
  cards.innerHTML = MEETING_ROOM_IDS.map((id) => {
    const room = roomDef(id);
    const availability = deriveRoomAvailability(effectiveRooms(), state.overview, [], id);
    const themeClass = id === 'shared-a' ? 'is-theme-a' : 'is-theme-b';
    const statusClass = availability.state === 'available' ? 'is-available'
      : availability.state === 'occupied' ? 'is-occupied' : 'is-unknown';
    return `<a class="mr-room-card ${themeClass}" href="${escapeHtml(meetingRoomHref(id))}" data-room-card="${escapeHtml(id)}">
      <div class="mr-room-preview" aria-hidden="true">
        <span class="mr-mini-wall"></span>
        <span class="mr-mini-screen"></span>
        <span class="mr-mini-rug"></span>
        <span class="mr-mini-table"></span>
        <span class="mr-mini-chair host"></span>
        <span class="mr-mini-chair c1"></span>
        <span class="mr-mini-chair c2"></span>
        <span class="mr-mini-chair c3"></span>
        <span class="mr-mini-chair c4"></span>
        <span class="mr-mini-plant"></span>
        <span class="mr-mini-tag">${T('3D 演示预览', '3D demo preview')}</span>
      </div>
      <div class="mr-room-card-body">
        <div class="mr-room-card-head">
          <h3>${escapeHtml(translateRoomName(room.name))}</h3>
          <span class="mr-status-pill ${statusClass}">${escapeHtml(availabilityLabelText(availability))}</span>
        </div>
        <p class="mr-room-card-sub">${escapeHtml(room.id)} · ${escapeHtml(roomThemeText(room.theme))}</p>
        <p>${escapeHtml(roomBlurbText(room.blurb))}</p>
        <p class="mr-help">${escapeHtml(availabilityText(availability))}</p>
        <div class="mr-room-card-foot">
          <span>${T('进入 3D 会议空间 →', 'Enter 3D meeting room →')}</span>
          <span class="mr-room-id">${escapeHtml(meetingRoomHref(id))}</span>
        </div>
      </div>
    </a>`;
  }).join('');
}

function applyViewVisibility() {
  const { mode, roomId, message } = state.view;
  $('app').dataset.mode = mode;
  $('app').dataset.room = roomId || '';
  $('selection-view').hidden = mode !== 'select';
  $('invalid-view').hidden = mode !== 'invalid';
  $('room-view').hidden = mode !== 'room';
  if (mode === 'invalid') {
    $('room-title').textContent = T('路径无效', 'Invalid path');
    $('room-subtitle').textContent = T('仅支持 shared-a 或 shared-b 两个会议室入口。', 'Only the shared-a and shared-b meeting room entries are supported.');
    $('invalid-detail').textContent = invalidDetailText(message);
    document.title = T('会议室路径无效 | Muse Creative Campus', 'Invalid meeting room path | Muse Creative Campus');
  } else if (mode === 'select') {
    $('room-title').textContent = T('选择会议室', 'Choose a meeting room');
    $('room-subtitle').textContent = T('从会议区选择共享会议室 A 或 B，进入可导航的 3D 会议空间。', 'Choose Shared Meeting Room A or B from the meeting area to enter the navigable 3D meeting space.');
    document.title = T('共享会议室 · 选择会议室 | Muse Creative Campus', 'Shared Meeting Rooms · Choose a room | Muse Creative Campus');
  } else if (mode === 'room') {
    const def = roomDef(roomId);
    const name = def.name || ROOM_NAMES[roomId] || roomId;
    $('room-title').textContent = translateRoomName(name);
    $('room-subtitle').textContent = `${roomId} · ${roomThemeText(def.theme || '3D 会议空间')} · ${roomBlurbText(def.blurb || '')}`;
    document.title = T(`${name} · 3D 共享会议室 | Muse Creative Campus`, `${translateRoomName(name)} · 3D Shared Meeting Room | Muse Creative Campus`);
  }
  document.body.dataset.state = mode === 'room' ? 'room' : mode;
}

function renderRoomTabs() {
  for (const id of MEETING_ROOM_IDS) {
    const tab = $(`switch-${id === 'shared-a' ? 'a' : 'b'}`);
    if (!tab) continue;
    const active = state.view.mode === 'room' && state.view.roomId === id;
    tab.classList.toggle('is-active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
    tab.textContent = translateRoomName(roomDef(id).name || ROOM_NAMES[id]);
  }
}

function updateSceneFlag() {
  const flag = $('scene-demo-flag');
  if (!flag) return;
  flag.textContent = state.autoTour
    ? T('3D 演示场景 · 演示环绕中（仅镜头动画）', '3D demo scene · Demo tour running (camera animation only)')
    : T('3D 演示场景 · 非真实监控画面', '3D demo scene · Not a real surveillance feed');
}

function updateRoomAvailabilityUi() {
  if (state.view.mode !== 'room') return;
  const availability = computeAvailability();
  state.availability = availability;
  const chip = $('room-status');
  chip.textContent = availabilityLabelText(availability);
  chip.className = `mr-status-chip ${availability.state === 'available' ? 'is-available'
    : availability.state === 'occupied' ? 'is-occupied' : 'is-unknown'}`;
  $('public-status-note').textContent = availabilityText(availability);
  const active = activeMeetingInRoom(state.meetings, state.view.roomId);
  state.activeRoomMeeting = active;
  if (state.scene) {
    state.scene.setAvailability(availability);
    state.scene.setMeeting(active);
  }
}

function updatePublicUi() {
  renderSource();
  renderRoomTabs();
  if (state.view.mode === 'select') {
    renderSelection();
  } else if (state.view.mode === 'room') {
    const def = roomDef(state.view.roomId);
    $('room-title').textContent = translateRoomName(def.name || ROOM_NAMES[state.view.roomId] || state.view.roomId);
    $('room-subtitle').textContent = `${state.view.roomId} · ${roomThemeText(def.theme || '3D 会议空间')} · ${roomBlurbText(def.blurb || '')}`;
    updateRoomAvailabilityUi();
    renderHostRoomOptions({ resetRoom: false });
  }
  updateConnection();
}

async function refreshPublic({ silent = false } = {}) {
  const [roomsResult, overviewResult] = await Promise.allSettled([
    api('/api/campus/org/meeting-rooms'),
    api('/api/campus/org/overview'),
  ]);
  if (roomsResult.status === 'fulfilled') {
    try {
      state.rooms = normalizeRoomsPayload(roomsResult.value);
      state.roomsError = '';
    } catch (error) {
      state.roomsError = friendlyError(error);
    }
  } else {
    state.roomsError = friendlyError(roomsResult.reason);
    if (!state.rooms.length) state.rooms = normalizeRoomsPayload({ rooms: [] });
  }
  if (overviewResult.status === 'fulfilled') {
    const overview = overviewResult.value;
    if (overview && typeof overview === 'object' && overview.totals) {
      state.overview = overview;
      state.overviewError = '';
      state.source = sourceInfo(overview);
    } else {
      state.overviewError = T('组织总览响应格式无效', 'Invalid organization overview response format');
    }
  } else {
    state.overviewError = friendlyError(overviewResult.reason);
  }
  state.publicError = state.roomsError || state.overviewError || '';
  updatePublicUi();
  if (!silent && state.publicError) notice(state.publicError, 'error');
}

async function loadPublicOverviewOnly() {
  try {
    const overview = await api('/api/campus/org/overview');
    if (!overview || typeof overview !== 'object' || !overview.totals) throw new Error(T('组织总览响应格式无效', 'Invalid organization overview response format'));
    state.overview = overview;
    state.overviewError = '';
    state.source = sourceInfo(overview);
    state.publicError = state.roomsError || '';
    renderSource();
    return overview;
  } catch (error) {
    state.overviewError = friendlyError(error);
    state.publicError = state.roomsError || state.overviewError;
    renderSource();
    throw new Error(state.overviewError);
  }
}

function renderIdentity() {
  const badge = $('identity-badge');
  const stateEl = $('identity-state');
  const refresh = $('refresh-meetings');
  const clear = $('clear-token');
  if (!badge || !stateEl) return;
  refresh.disabled = !state.token || state.identityLoading || state.meetingsBusy;
  clear.disabled = !state.token && !$('member-token').value;
  if (state.identityLoading) {
    badge.textContent = T('核对中', 'Verifying');
    badge.className = 'mr-mini-badge';
    stateEl.textContent = T('正在使用本人 Worker Token 核对成员身份与可见会议…', 'Verifying member identity and visible meetings with your own Worker Token…');
    stateEl.classList.remove('is-error');
    return;
  }
  if (state.identityError) {
    badge.textContent = T('身份未通过', 'Identity not verified');
    badge.className = 'mr-mini-badge is-error';
    stateEl.textContent = state.identityError;
    stateEl.classList.add('is-error');
    return;
  }
  if (state.self) {
    badge.textContent = state.self.inTalentPool ? T('待聘', 'Talent pool') : T('身份已核对', 'Identity verified');
    badge.className = `mr-mini-badge ${state.self.inTalentPool ? 'is-warn' : 'is-ok'}`;
    stateEl.classList.remove('is-error');
    stateEl.textContent = state.self.inTalentPool
      ? T(`${identityLabel(state.self)} · 待聘成员不参与会议，也没有会议查看权限。`, `${identityText(state.self)} · Talent-pool members do not participate in meetings and have no permission to view them.`)
      : T(`${identityLabel(state.self)} · 仅显示本人主持或受邀的会议。`, `${identityText(state.self)} · Only meetings you host or are invited to are shown.`);
    return;
  }
  badge.textContent = T('未授权', 'Not authorized');
  badge.className = 'mr-mini-badge';
  stateEl.classList.remove('is-error');
  stateEl.textContent = T('未提供成员令牌 · 仅查看公开占用状态', 'No member token provided · Public occupancy only');
}

function meetingMetaLine(meeting) {
  return `${scopeText(meeting.scope)} · ${currentRoomName(meeting.roomId)} · ${meetingStateText(meeting.state)}`;
}

function renderMeetingEntry(meeting) {
  const selected = state.selectedMeetingId === meeting.id;
  return `<button type="button" class="mr-entry${selected ? ' is-selected' : ''}" data-meeting-id="${escapeHtml(meeting.id)}" aria-pressed="${selected ? 'true' : 'false'}">
    <span class="mr-entry-title">${escapeHtml(meeting.title || T('未命名会议', 'Untitled meeting'))}</span>
    <span class="mr-entry-meta">${escapeHtml(meetingMetaLine(meeting))}${T(` · 参会 ${meeting.participants.length} 人`, ` · ${meeting.participants.length} participants`)}</span>
    <p class="mr-entry-agenda">${escapeHtml(meeting.agenda || T('未填写议程', 'No agenda provided'))}</p>
  </button>`;
}

function renderMeetingList() {
  const listEl = $('meeting-list');
  const noteEl = $('meeting-list-note');
  if (!listEl || !noteEl) return;
  if (!state.token) {
    noteEl.textContent = T('提供 Worker Token 后，仅加载本人主持或受邀的会议；未受邀者与待聘成员看不到会议列表。', 'After a Worker Token is provided, only meetings you host or are invited to are loaded; uninvited members and talent-pool members cannot see the meeting list.');
    listEl.innerHTML = '';
    return;
  }
  if (state.identityLoading) {
    noteEl.textContent = T('正在读取本人可见会议…', 'Loading meetings visible to you…');
    listEl.innerHTML = `<p class="mr-empty">${T('正在核对成员身份与会议可见性…', 'Verifying member identity and meeting visibility…')}</p>`;
    return;
  }
  if (state.identityError) {
    noteEl.textContent = T('会议列表未加载：成员身份未通过。', 'Meeting list not loaded: member identity was not verified.');
    listEl.innerHTML = `<p class="mr-empty">${escapeHtml(state.identityError)}</p>`;
    return;
  }
  if (!state.self) {
    noteEl.textContent = T('尚未核对成员身份。', 'Member identity has not been verified yet.');
    listEl.innerHTML = '';
    return;
  }
  if (state.self.inTalentPool) {
    noteEl.textContent = T('待聘成员不参与会议，也没有会议查看权限。', 'Talent-pool members do not participate in meetings and have no permission to view them.');
    listEl.innerHTML = `<p class="mr-empty">${T('当前为待聘成员：不参与会议，也没有会议查看权限。', 'Currently a talent-pool member: you do not participate in meetings and have no permission to view them.')}</p>`;
    return;
  }
  if (state.meetingsError) {
    noteEl.textContent = T('会议列表读取失败。', 'Failed to load the meeting list.');
    listEl.innerHTML = `<p class="mr-empty">${escapeHtml(state.meetingsError)}</p>`;
    return;
  }
  const summary = summarizeMeetingsForRoom(state.meetings, state.view.roomId);
  noteEl.textContent = T(
    `只显示本人主持或受邀的会议（共 ${state.meetings.length} 场）；本会议室 ${summary.roomMeetings.length} 场，其他可见会议 ${summary.otherMeetings.length} 场。`,
    `Showing only meetings you host or are invited to (${state.meetings.length} total); ${summary.roomMeetings.length} in this room, ${summary.otherMeetings.length} other visible meetings.`,
  );
  if (!state.meetings.length) {
    listEl.innerHTML = `<p class="mr-empty">${T('当前没有可见会议（只有主持或受邀成员可见）。未受邀者看不到会议标题、议程、参会人、发言或纪要。', 'No visible meetings (only hosts and invitees can see them). Uninvited members cannot see meeting titles, agendas, participants, turns or minutes.')}</p>`;
    return;
  }
  const parts = [];
  parts.push(`<p class="mr-group-title">${T(`本会议室（${escapeHtml(currentRoomName(state.view.roomId))}）`, `This room (${escapeHtml(currentRoomName(state.view.roomId))})`)}</p>`);
  if (summary.roomMeetings.length) {
    parts.push(summary.roomMeetings.map(renderMeetingEntry).join(''));
  } else {
    parts.push(`<p class="mr-empty">${T('本会议室暂无你可见的会议。', 'No meetings visible to you in this room yet.')}</p>`);
  }
  if (summary.otherMeetings.length) {
    parts.push(`<p class="mr-group-title">${T('我的其他可见会议（含部门内旧流程）', 'My other visible meetings (including legacy department flow)')}</p>`);
    parts.push(summary.otherMeetings.map(renderMeetingEntry).join(''));
  }
  listEl.innerHTML = parts.join('');
}

function renderDetail() {
  const panel = $('meeting-detail-panel');
  const container = $('meeting-detail');
  const meeting = state.selectedMeeting;
  if (!meeting || !state.self || state.self.inTalentPool || state.identityError) {
    panel.hidden = true;
    container.innerHTML = '';
    return;
  }
  panel.hidden = false;
  const departments = departmentNameMap(state.overview);
  const names = new Map(meeting.participants.map((person) => [person.memberId, person.displayName]));
  const current = currentTurnInfo(meeting);
  const stateClass = meeting.state === 'active' ? 'is-active'
    : meeting.state === 'finished' ? 'is-finished' : 'is-interrupted';
  const minutesTurn = [...meeting.turns].reverse().find((turn) => turn.phase === 'minutes');
  const minutesText = minutesTurn && minutesTurn.text.trim() ? minutesTurn.text.trim() : '';
  const participantsHtml = meeting.participants.length
    ? meeting.participants.map((person) => {
      const role = person.role === 'chair' ? T('主持', 'Chair') : T('受邀', 'Invitee');
      const dept = person.departmentId ? departments.get(person.departmentId) : '';
      return `<div class="mr-participant">
        <strong>${escapeHtml(person.displayName)}</strong>
        <span class="mr-participant-role${person.role === 'chair' ? '' : ' is-invitee'}">${role}</span>
        ${dept ? `<span class="mr-participant-dept">${escapeHtml(orgPathText(dept))}</span>` : ''}
      </div>`;
    }).join('')
    : `<p class="mr-empty">${T('暂无参会人信息。', 'No participant information yet.')}</p>`;
  const turnsHtml = meeting.turns.length
    ? meeting.turns.map((turn, index) => {
      const isCurrent = meeting.state === 'active' && current.index === index;
      const waiting = turn.state !== 'succeeded' || !turn.text.trim();
      const speaker = names.get(turn.memberId) || turn.memberId;
      const dept = turn.departmentId ? departments.get(turn.departmentId) : '';
      const text = turn.text.trim()
        ? escapeHtml(turn.text)
        : (waiting
          ? (isCurrent
            ? T('等待真实发言数据（在真实发言产生前不会自动播放模拟发言）', 'Waiting for real speech data (no simulated speech is played before real speech is produced)')
            : T('尚无可见发言正文', 'No visible speech text yet'))
          : T('已完成，无可见发言正文', 'Completed with no visible speech text'));
      return `<article class="mr-turn${isCurrent ? ' is-current' : ''}">
        <div class="mr-turn-head">
          <span class="mr-turn-index">${T(`第 ${index + 1} 轮`, `Turn ${index + 1}`)}</span>
          <strong class="mr-turn-name">${escapeHtml(speaker)}</strong>
          <span class="mr-turn-phase">${escapeHtml(phaseText(turn.phase))}</span>
          <span class="mr-turn-state">${escapeHtml(turnStateText(turn.state))}</span>
        </div>
        ${dept ? `<p class="mr-detail-meta">${escapeHtml(orgPathText(dept))}</p>` : ''}
        <p class="mr-turn-text${waiting ? ' is-waiting' : ''}">${text}</p>
      </article>`;
    }).join('')
    : `<p class="mr-empty">${T('暂无发言轮次。', 'No speaking turns yet.')}</p>`;
  container.innerHTML = `
    <div class="mr-detail-block">
      <h3 class="mr-detail-title">${escapeHtml(meeting.title || T('未命名会议', 'Untitled meeting'))}</h3>
      <div class="mr-chip-row">
        <span class="mr-chip ${stateClass}">${escapeHtml(meetingStateText(meeting.state))}</span>
        <span class="mr-chip">${escapeHtml(scopeText(meeting.scope))}</span>
        <span class="mr-chip">${escapeHtml(currentRoomName(meeting.roomId))}</span>
      </div>
      <p class="mr-detail-meta">${T(`创建 ${escapeHtml(formatTime(meeting.createdAt))} · 更新 ${escapeHtml(formatTime(meeting.updatedAt))}`, `Created ${escapeHtml(formatTime(meeting.createdAt))} · Updated ${escapeHtml(formatTime(meeting.updatedAt))}`)}</p>
      <p class="mr-detail-meta">${T(`邀请模式：${escapeHtml(invitationModeLabel(meeting.invitationMode))}`, `Invitation mode: ${escapeHtml(invitationText(meeting.invitationMode))}`)}</p>
      ${meeting.state === 'active' && current.turn
        ? `<p class="mr-detail-meta">${T(`当前轮次：${escapeHtml(phaseLabel(current.turn.phase))} · ${escapeHtml(names.get(current.turn.memberId) || current.turn.memberId)} · ${escapeHtml(turnStateLabel(current.turn.state))}${isCurrentTurnRunning(meeting) ? '（真实发言执行中）' : ''}`, `Current turn: ${escapeHtml(phaseText(current.turn.phase))} · ${escapeHtml(names.get(current.turn.memberId) || current.turn.memberId)} · ${escapeHtml(turnStateText(current.turn.state))}${isCurrentTurnRunning(meeting) ? ' (real speech in progress)' : ''}`)}</p>`
        : ''}
      <p class="mr-refresh-hint">${T('每约 5 秒读取本人可见会议数据；只展示服务端返回的真实轮次与正文。', 'Visible meetings are refreshed about every 5 seconds; only real turns and speech text returned by the server are shown.')}</p>
    </div>
    <div class="mr-detail-block">
      <h3>${T('会议议程', 'Agenda')}</h3>
      <p class="mr-agenda-text">${escapeHtml(meeting.agenda || T('未填写议程', 'No agenda provided'))}</p>
    </div>
    <div class="mr-detail-block">
      <h3>${T(`参会人（${meeting.participants.length}）`, `Participants (${meeting.participants.length})`)}</h3>
      <div class="mr-participants">${participantsHtml}</div>
    </div>
    <div class="mr-detail-block">
      <h3>${T(`发言轮次（${meeting.turns.length}）`, `Speaking turns (${meeting.turns.length})`)}</h3>
      <div class="mr-turns">${turnsHtml}</div>
    </div>
    <div class="mr-detail-block">
      <h3>${T('会议纪要', 'Minutes')}</h3>
      <div class="mr-minutes">
        ${minutesText
          ? `<p class="mr-minutes-text">${escapeHtml(minutesText)}</p>`
          : `<p class="mr-minutes-empty">${T('纪要尚未生成；需主持人纪要轮次产生真实正文后显示。', 'Minutes have not been generated yet; they appear once the host minutes turn produces real text.')}</p>`}
      </div>
    </div>
  `;
}

function renderHostRoomOptions({ resetRoom = false } = {}) {
  const form = $('host-form');
  if (!form || $('host-panel').hidden) return;
  const scopeEl = form.elements.namedItem('scope');
  const roomEl = form.elements.namedItem('roomId');
  const scope = scopeEl.value === 'department' ? 'department' : 'cross_org';
  const previous = roomEl.value;
  const options = [];
  if (scope === 'department') options.push(['', T('不使用共享会议室（部门内旧流程）', 'No shared meeting room (legacy department flow)')]);
  for (const id of MEETING_ROOM_IDS) {
    const name = roomDef(id).name;
    options.push([id, T(`${name}（${id}）`, `${translateRoomName(name)} (${id})`)]);
  }
  roomEl.innerHTML = options.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join('');
  let next = resetRoom ? '' : previous;
  if (scope === 'cross_org' && resetRoom) next = state.view.roomId;
  if (scope === 'cross_org' && !MEETING_ROOM_IDS.includes(next)) next = state.view.roomId;
  if (scope === 'department' && next && !MEETING_ROOM_IDS.includes(next)) next = '';
  if (options.some(([value]) => value === next)) roomEl.value = next;
  roomEl.required = scope === 'cross_org';
}

function renderCandidates() {
  const form = $('host-form');
  if (!form || $('host-panel').hidden) return;
  const select = form.elements.namedItem('participantIds');
  const stateEl = $('candidate-state');
  const submit = $('create-meeting');
  const selected = new Set(Array.from(select.selectedOptions, (option) => option.value));
  if (state.candidatesLoading) {
    stateEl.textContent = T('正在按页加载有资格成员…', 'Loading eligible members page by page…');
    submit.disabled = true;
    return;
  }
  if (state.candidatesError) {
    stateEl.textContent = T(`候选成员加载失败：${state.candidatesError}`, `Failed to load candidate members: ${state.candidatesError}`);
    stateEl.classList.add('is-error');
    submit.disabled = true;
    return;
  }
  stateEl.classList.remove('is-error');
  if (!state.candidatesLoaded) {
    stateEl.textContent = T('展开后将按页加载有资格成员。', 'Eligible members will be loaded page by page once expanded.');
    submit.disabled = true;
    return;
  }
  select.innerHTML = state.candidates.length
    ? state.candidates.map((member) => `<option value="${escapeHtml(member.memberId)}">${escapeHtml(inviteeLabel(member))}</option>`).join('')
    : `<option value="" disabled>${T('当前范围没有有资格成员', 'No eligible members in the current scope')}</option>`;
  for (const option of select.options) {
    if (selected.has(option.value)) option.selected = true;
  }
  const meta = state.candidatesMeta || { departments: 0, pages: 0, fetched: 0 };
  const scope = form.elements.namedItem('scope').value === 'department' ? T('本部门', 'This department') : T('跨组织', 'Cross-organization');
  stateEl.textContent = state.candidates.length
    ? T(
      `${scope}范围：从 ${meta.departments} 个部门、${meta.pages} 页目录加载 ${state.candidates.length} 位有资格成员（原始 ${meta.fetched} 位；已过滤本人、待聘、停用和非执行者）。最多选 4 位。`,
      `${scope} scope: loaded ${state.candidates.length} eligible members from ${meta.departments} departments and ${meta.pages} directory pages (${meta.fetched} raw entries; you, talent-pool, disabled and non-executing members were filtered out). Select up to 4.`,
    )
    : T(
      `${scope}范围没有可邀请的有资格成员（已过滤本人、待聘、停用和非执行者）。`,
      `No eligible members can be invited in the ${scope} scope (you, talent-pool, disabled and non-executing members were filtered out).`,
    );
  submit.disabled = state.hostSubmitting || state.candidates.length === 0;
}

function hostCandidatesKey() {
  if (!state.self) return '';
  const form = $('host-form');
  const scope = form?.elements.namedItem('scope')?.value === 'department' ? 'department' : 'cross_org';
  return `${scope}:${state.self.id}:${scope === 'department' ? state.self.departmentId || '' : 'all'}`;
}

async function loadCandidates({ force = false } = {}) {
  if (!state.self || !canHostMeeting(state.self) || state.identityError) return;
  const key = hostCandidatesKey();
  if (!force && state.candidatesKey === key && (state.candidatesLoaded || state.candidatesLoading)) return;
  if (state.candidatesLoading && state.candidatesKey === key) return;
  state.candidatesKey = key;
  state.candidatesLoading = true;
  state.candidatesLoaded = false;
  state.candidatesError = '';
  state.candidates = [];
  state.candidatesMeta = null;
  renderCandidates();
  try {
    if (!state.overview) await loadPublicOverviewOnly();
    const form = $('host-form');
    const scope = form.elements.namedItem('scope').value === 'department' ? 'department' : 'cross_org';
    const result = await collectEligibleMembers({
      overview: state.overview,
      self: state.self,
      scope,
      departmentId: scope === 'department' ? state.self.departmentId : null,
      limit: 50,
      fetchPage: async ({ departmentId, cursor, limit }) => {
        const query = new URLSearchParams({ limit: String(limit) });
        if (cursor) query.set('cursor', cursor);
        return api(`/api/campus/org/departments/${encodeURIComponent(departmentId)}/members?${query.toString()}`);
      },
    });
    if (state.candidatesKey !== key) return;
    state.candidates = result.items;
    state.candidatesMeta = {
      departments: result.departmentsScanned,
      pages: result.pages,
      fetched: result.fetched,
    };
    state.candidatesLoaded = true;
    state.candidatesError = '';
  } catch (error) {
    if (state.candidatesKey !== key) return;
    state.candidates = [];
    state.candidatesLoaded = false;
    state.candidatesError = friendlyError(error);
  } finally {
    if (state.candidatesKey === key) {
      state.candidatesLoading = false;
      renderCandidates();
    }
  }
}

function renderHostPanel() {
  const panel = $('host-panel');
  const canHost = Boolean(state.self && !state.identityError && canHostMeeting(state.self));
  panel.hidden = !canHost;
  if (!canHost) {
    state.candidates = [];
    state.candidatesLoaded = false;
    state.candidatesLoading = false;
    state.candidatesError = '';
    state.candidatesKey = '';
    return;
  }
  renderHostRoomOptions({ resetRoom: false });
  renderCandidates();
  const key = hostCandidatesKey();
  if (state.candidatesKey !== key || (!state.candidatesLoaded && !state.candidatesLoading && !state.candidatesError)) {
    void loadCandidates();
  }
}

function ensureSelectionAfterRefresh({ initial = false, preferId = null } = {}) {
  const visible = new Map(state.meetings.map((meeting) => [meeting.id, meeting]));
  if (preferId && visible.has(preferId)) {
    state.selectedMeetingId = preferId;
    state.selectedMeeting = visible.get(preferId);
    state.userDismissedDetail = false;
    return;
  }
  if (state.selectedMeetingId && visible.has(state.selectedMeetingId)) {
    state.selectedMeeting = visible.get(state.selectedMeetingId);
    return;
  }
  if (state.selectedMeetingId && !visible.has(state.selectedMeetingId)) {
    state.selectedMeetingId = null;
    state.selectedMeeting = null;
  }
  if (initial || state.selectedMeetingId === null) {
    if (state.userDismissedDetail) return;
    const summary = summarizeMeetingsForRoom(state.meetings, state.view.roomId);
    const pick = summary.activeRoomMeeting || summary.roomMeetings[0] || null;
    if (pick) {
      state.selectedMeetingId = pick.id;
      state.selectedMeeting = pick;
    }
  }
}

function clearMemberState() {
  state.self = null;
  state.identityError = '';
  state.identityLoading = false;
  state.meetings = [];
  state.meetingsError = '';
  state.selectedMeetingId = null;
  state.selectedMeeting = null;
  state.candidates = [];
  state.candidatesKey = '';
  state.candidatesLoaded = false;
  state.candidatesLoading = false;
  state.candidatesError = '';
  state.localRoomOverride = null;
}

function renderAllMemberUi() {
  renderIdentity();
  renderMeetingList();
  renderDetail();
  renderHostPanel();
  updateRoomAvailabilityUi();
  updateConnection();
}

async function loadMemberMeetings({ initial = false, silent = false, preferId = null, afterBusy = false } = {}) {
  if (!state.token) {
    clearMemberState();
    renderAllMemberUi();
    return;
  }
  if (state.meetingsPromise) {
    await state.meetingsPromise;
    if (!afterBusy && state.token && preferId && !state.meetings.some((meeting) => meeting.id === preferId)) {
      return loadMemberMeetings({ initial: false, silent, preferId, afterBusy: true });
    }
    return;
  }
  const run = (async () => {
    state.meetingsBusy = true;
    if (!silent) {
      state.identityLoading = true;
      state.identityError = '';
      renderIdentity();
      renderMeetingList();
    }
    const tokenUsed = state.token;
    try {
      const [selfRaw, listRaw] = await Promise.all([
        api('/api/office/worker/self', { token: tokenUsed }),
        api('/api/campus/org/meetings', { token: tokenUsed }),
      ]);
      if (state.token !== tokenUsed) return;
      const self = normalizeSelf(selfRaw);
      const meetings = normalizeMeetingList(listRaw);
      state.self = self;
      state.identityError = '';
      state.identityLoading = false;
      state.meetings = self.inTalentPool ? [] : meetings;
      state.meetingsError = '';
      state.localRoomOverride = null;
      ensureSelectionAfterRefresh({ initial, preferId });
      renderAllMemberUi();
      if (state.selectedMeetingId) void refreshSelectedDetail({ silent: true });
      if (!silent) {
        notice(initial
          ? T('已核对成员身份；只显示本人主持或受邀的会议。', 'Member identity verified; only meetings you host or are invited to are shown.')
          : T('已刷新本人可见会议。', 'Refreshed the meetings visible to you.'));
      }
    } catch (error) {
      if (state.token !== tokenUsed) return;
      state.identityLoading = false;
      if (error.network && silent && state.self) {
        // Keep the last authorized view during a transient poll failure.
        updateConnection();
        return;
      }
      state.identityError = friendlyError(error);
      state.self = null;
      state.meetings = [];
      state.meetingsError = state.identityError;
      state.selectedMeetingId = null;
      state.selectedMeeting = null;
      state.candidates = [];
      state.candidatesKey = '';
      state.candidatesLoaded = false;
      state.candidatesError = '';
      state.localRoomOverride = null;
      renderAllMemberUi();
      if (!silent) notice(state.identityError, 'error');
    }
  })();
  state.meetingsPromise = run;
  try {
    await run;
  } finally {
    if (state.meetingsPromise === run) state.meetingsPromise = null;
    state.meetingsBusy = false;
    renderIdentity();
    $('refresh-meetings').disabled = !state.token || state.identityLoading || state.meetingsBusy;
  }
}

async function refreshSelectedDetail({ silent = false } = {}) {
  const id = state.selectedMeetingId;
  const tokenUsed = state.token;
  if (!id || !tokenUsed) return;
  try {
    const raw = await api(`/api/campus/org/meetings/${encodeURIComponent(id)}`, { token: tokenUsed });
    if (state.token !== tokenUsed || state.selectedMeetingId !== id) return;
    const meeting = normalizeMeetingDetail(raw);
    state.selectedMeeting = meeting;
    const index = state.meetings.findIndex((item) => item.id === id);
    if (index >= 0) state.meetings[index] = meeting;
    renderMeetingList();
    renderDetail();
    updateRoomAvailabilityUi();
  } catch (error) {
    if (state.token !== tokenUsed || state.selectedMeetingId !== id) return;
    if (error.status === 404) {
      state.selectedMeetingId = null;
      state.selectedMeeting = null;
      renderMeetingList();
      renderDetail();
      updateRoomAvailabilityUi();
      if (!silent) notice(T('该会议当前不可见或已不存在（仅主持人与受邀成员可查看）。', 'This meeting is no longer visible or no longer exists (only hosts and invitees can view it).'), 'error');
    } else if (!silent) {
      notice(friendlyError(error), 'error');
    }
  }
}

function selectMeeting(meetingId) {
  const meeting = state.meetings.find((item) => item.id === meetingId);
  if (!meeting) return;
  state.selectedMeetingId = meeting.id;
  state.selectedMeeting = meeting;
  state.userDismissedDetail = false;
  renderMeetingList();
  renderDetail();
  updateRoomAvailabilityUi();
  void refreshSelectedDetail({ silent: false });
}

function applyMemberToken(token) {
  const trimmed = String(token ?? '').trim();
  state.token = trimmed;
  try {
    if (trimmed) sessionStorage.setItem(TOKEN_KEY, trimmed);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch { /* storage may be unavailable in hardened contexts */ }
  if (!trimmed) {
    clearMemberState();
    renderAllMemberUi();
    notice(T('已清除成员 Worker Token，仅保留公开占用状态。', 'Cleared the member Worker Token; only public occupancy remains.'));
    return;
  }
  state.identityError = '';
  void loadMemberMeetings({ initial: true });
}

function enforceParticipantLimit() {
  const select = $('host-form').elements.namedItem('participantIds');
  const selected = Array.from(select.selectedOptions);
  if (selected.length <= 4) return;
  for (const option of selected.slice(4)) option.selected = false;
  notice(T('一次会议最多邀请 4 位成员，已保留前 4 位。', 'A meeting can invite at most 4 members; the first 4 were kept.'), 'error');
}

async function submitHostForm(event) {
  event.preventDefault();
  if (state.hostSubmitting) return;
  if (!state.self || !state.token || !canHostMeeting(state.self)) {
    notice(T('只有主持经理使用本人 Worker Token 才能召开会议。', 'Only a hosting manager using their own Worker Token can convene a meeting.'), 'error');
    return;
  }
  const form = $('host-form');
  const field = (name) => form.elements.namedItem(name);
  const scope = field('scope').value === 'department' ? 'department' : 'cross_org';
  let draft;
  try {
    draft = buildMeetingDraft({
      scope,
      chairId: state.self.id,
      departmentId: state.self.departmentId,
      roomId: field('roomId').value,
      participantIds: Array.from(field('participantIds').selectedOptions, (option) => option.value),
      title: field('title').value,
      agenda: field('agenda').value,
    });
  } catch (error) {
    notice(localizeCoreMessage(error.message) || T('会议信息不完整。', 'Meeting information is incomplete.'), 'error');
    return;
  }
  const fingerprint = draftFingerprint(draft);
  if (state.hostDraftFingerprint !== fingerprint) {
    state.hostDraftFingerprint = fingerprint;
    state.hostDraftRequestId = newRequestId();
  }
  const body = meetingRequestBody(draft, state.hostDraftRequestId);
  state.hostSubmitting = true;
  const submit = $('create-meeting');
  submit.disabled = true;
  submit.textContent = T('正在召开…', 'Convening…');
  notice(T('正在召开会议，请稍候…', 'Convening the meeting, please wait…'));
  try {
    const result = await api('/api/campus/org/meetings', { method: 'POST', token: state.token, body });
    const createdId = result?.id || null;
    const createdRoomId = result?.roomId || null;
    if (createdRoomId === state.view.roomId) {
      state.localRoomOverride = {
        roomId: state.view.roomId,
        occupied: true,
        activeMeetingCount: 1,
      };
    }
    state.hostDraftFingerprint = null;
    state.hostDraftRequestId = newRequestId();
    field('title').value = '';
    field('agenda').value = '';
    for (const option of field('participantIds').options) option.selected = false;
    state.userDismissedDetail = false;
    notice(
      result?.repeated
        ? T('同一请求的会议已存在，未重复创建；只有主持人与受邀成员可见。', 'A meeting for the same request already exists and was not created again; only the host and invitees can see it.')
        : T('会议已召开；邀请自动接受，只有主持人与受邀成员可见。', 'The meeting has been convened; invitations are auto-accepted and only the host and invitees can see it.'),
      'ok',
    );
    await loadMemberMeetings({ initial: false, silent: true, preferId: createdId });
    if (createdId) await refreshSelectedDetail({ silent: true });
    if (createdRoomId && createdRoomId !== state.view.roomId) {
      notice(T(
        `会议已召开在 ${currentRoomName(createdRoomId)}（${createdRoomId}）。当前页面仍是 ${currentRoomName(state.view.roomId)}，可切换上方会议室查看。`,
        `The meeting was convened in ${currentRoomName(createdRoomId)} (${createdRoomId}). This page is still showing ${currentRoomName(state.view.roomId)}; switch rooms above to view it.`,
      ), 'ok');
    }
  } catch (error) {
    if (error.network) {
      notice(T(
        `网络中断，会议可能已创建；页面保留同一请求 ID，重试不会重复创建。${friendlyError(error)}`,
        `Network interrupted; the meeting may have been created. The page keeps the same request ID, so retrying will not create a duplicate. ${friendlyError(error)}`,
      ), 'error');
    } else {
      notice(friendlyError(error), 'error');
    }
    if (error.status === 409) {
      state.localRoomOverride = null;
      void refreshPublic({ silent: true });
      void loadMemberMeetings({ initial: false, silent: true });
    }
  } finally {
    state.hostSubmitting = false;
    submit.textContent = T('召开会议', 'Convene meeting');
    renderCandidates();
  }
}

async function initScene() {
  const canvas = $('meeting-canvas');
  const labels = $('scene-labels');
  try {
    const module = await import('./src/meeting-room-scene.js');
    state.scene = module.createMeetingRoomScene(canvas, {
      roomId: state.view.roomId,
      labelsRoot: labels,
      reducedMotion: state.reducedMotion,
      source: state.source,
    });
    state.sceneReady = true;
    state.sceneError = '';
    $('scene-fallback').hidden = true;
    $('toggle-tour').disabled = state.reducedMotion;
    if (state.reducedMotion) $('toggle-tour').title = T('系统已启用减少动态效果', 'Reduced motion is enabled in the system');
    state.scene.setSource(state.source);
    state.scene.setAvailability(computeAvailability());
    state.scene.setMeeting(activeMeetingInRoom(state.meetings, state.view.roomId));
    watchSceneLabels();
  } catch (error) {
    state.sceneReady = false;
    state.sceneError = String(error?.message || error || T('WebGL 初始化失败', 'WebGL initialization failed'));
    state.scene = null;
    $('scene-fallback').hidden = false;
    $('scene-fallback-text').textContent = T('当前浏览器没有可用的 WebGL 渲染环境。右侧会议身份、会议列表、详情和召开会议仍可使用；页面不会伪造发言或会议内容。', 'This browser has no usable WebGL rendering environment. Meeting identity, meeting list, details and convening on the right remain usable; the page will not fabricate speech or meeting content.');
    $('toggle-tour').disabled = true;
    $('reset-view').disabled = true;
    if (labels) labels.innerHTML = '';
  }
}

function bindEvents() {
  $('token-form').addEventListener('submit', (event) => {
    event.preventDefault();
    applyMemberToken($('member-token').value);
  });
  $('clear-token').addEventListener('click', () => {
    $('member-token').value = '';
    applyMemberToken('');
  });
  $('refresh-meetings').addEventListener('click', () => {
    if (!state.token) return;
    void loadMemberMeetings({ initial: false, silent: false });
  });
  $('close-detail').addEventListener('click', () => {
    state.userDismissedDetail = true;
    state.selectedMeetingId = null;
    state.selectedMeeting = null;
    renderMeetingList();
    renderDetail();
    updateRoomAvailabilityUi();
  });
  $('meeting-list').addEventListener('click', (event) => {
    const entry = event.target.closest('[data-meeting-id]');
    if (entry) selectMeeting(entry.dataset.meetingId);
  });
  const hostForm = $('host-form');
  hostForm.elements.namedItem('scope').addEventListener('change', () => {
    renderHostRoomOptions({ resetRoom: true });
    renderCandidates();
    void loadCandidates({ force: true });
  });
  hostForm.elements.namedItem('participantIds').addEventListener('change', enforceParticipantLimit);
  hostForm.addEventListener('submit', (event) => { void submitHostForm(event); });
  $('reload-candidates').addEventListener('click', () => {
    void loadCandidates({ force: true });
  });
  $('reset-view').addEventListener('click', () => {
    state.scene?.resetView();
  });
  $('toggle-tour').addEventListener('click', () => {
    if (state.reducedMotion || !state.scene) return;
    state.autoTour = !state.autoTour;
    state.scene.setAutoTour(state.autoTour);
    const button = $('toggle-tour');
    button.setAttribute('aria-pressed', state.autoTour ? 'true' : 'false');
    button.textContent = state.autoTour ? T('停止演示环绕', 'Stop demo tour') : T('演示环绕', 'Demo tour');
    updateSceneFlag();
    notice(state.autoTour
      ? T('已开启演示环绕：仅镜头缓慢移动，属于 3D 演示场景，不代表真实会议动画。', 'Demo tour enabled: only the camera moves slowly; this is a 3D demo scene and does not represent real meeting animation.')
      : T('已停止演示环绕。', 'Demo tour stopped.'));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || state.disposed) return;
    if (state.view.mode !== 'invalid') void refreshPublic({ silent: true });
    if (state.view.mode === 'room' && state.token) {
      void loadMemberMeetings({ initial: false, silent: true });
      if (state.selectedMeetingId) void refreshSelectedDetail({ silent: true });
    }
  });
  window.addEventListener('pagehide', () => {
    state.disposed = true;
    if (state.publicTimer) window.clearInterval(state.publicTimer);
    if (state.meetingsTimer) window.clearInterval(state.meetingsTimer);
    state.sceneLabelObserver?.disconnect?.();
    state.scene?.dispose?.();
  });
}

function startTimers() {
  if (state.publicTimer) window.clearInterval(state.publicTimer);
  if (state.meetingsTimer) window.clearInterval(state.meetingsTimer);
  if (state.view.mode !== 'invalid') {
    state.publicTimer = window.setInterval(() => {
      if (!document.hidden && !state.disposed) void refreshPublic({ silent: true });
    }, 12000);
  }
  if (state.view.mode === 'room') {
    state.meetingsTimer = window.setInterval(() => {
      if (document.hidden || state.disposed || !state.token) return;
      void loadMemberMeetings({ initial: false, silent: true });
      if (state.selectedMeetingId) void refreshSelectedDetail({ silent: true });
    }, 5000);
  }
}

async function init() {
  state.reducedMotion = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  state.view = resolveRoomFromLocation(window.location);
  try {
    const saved = sessionStorage.getItem(TOKEN_KEY);
    if (saved) state.token = saved;
  } catch { /* ignore */ }
  applyViewVisibility();
  bindEvents();
  if (state.token) $('member-token').value = state.token;
  renderIdentity();
  updateSceneFlag();
  await refreshPublic({ silent: false });
  if (state.view.mode === 'room') {
    renderRoomTabs();
    await initScene();
    updateRoomAvailabilityUi();
    if (state.token) await loadMemberMeetings({ initial: true });
    else renderAllMemberUi();
  } else if (state.view.mode === 'select') {
    renderSelection();
  }
  updateConnection();
  startTimers();
}

void init().catch((error) => {
  console.error('[campus-meeting-room] init failed:', error);
  const connection = $('connection');
  if (connection) {
    connection.textContent = T('页面初始化失败，请刷新重试', 'Page initialization failed; please refresh and try again');
    connection.classList.add('is-error');
  }
  notice(T('页面初始化失败，请刷新重试；未显示任何虚构会议内容。', 'Page initialization failed; please refresh and try again. No fabricated meeting content is shown.'), 'error');
});
