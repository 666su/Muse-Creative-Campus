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
  formatTime, identityLabel, invitationModeLabel, inviteeOptionLabel, isCurrentTurnRunning,
  meetingRequestBody, meetingRoomHref, meetingStateLabel, newRequestId,
  normalizeMeetingDetail, normalizeMeetingList, normalizeRoomsPayload, normalizeSelf,
  phaseLabel, resolveRoomFromLocation, scopeLabel, sourceInfo, summarizeMeetingsForRoom,
  turnStateLabel,
} from './src/meeting-room-core.js';

const $ = (id) => document.getElementById(id);
const TOKEN_KEY = 'campus.org.memberToken';
const ROOM_NAMES = {
  'shared-a': '共享会议室 A',
  'shared-b': '共享会议室 B',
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

function notice(message = '', tone = '') {
  const el = $('notice');
  if (!el) return;
  el.textContent = message;
  el.className = `mr-notice${tone ? ` is-${tone}` : ''}`;
}

function friendlyError(error) {
  if (!error) return '操作失败，请稍后重试。';
  const status = error.status;
  const raw = String(error.message || '');
  if (error.network) return raw || '无法连接园区服务，请确认 49623 Host 正在运行。';
  if (status === 401) return 'Worker Token 无效或已失效（401）；请重新输入成员自己的 office Worker Token。';
  if (status === 403) {
    if (/manager token|office manager/i.test(raw)) return '需要主持经理自己的 office Worker Token（403），不能使用员工令牌或园区管理员令牌。';
    return `当前成员身份无权执行该操作（403）：${raw}`;
  }
  if (status === 404) return `未找到对应资源（404）：${raw}`;
  if (status === 409) {
    if (/already occupied/i.test(raw)) return '该共享会议室当前已被占用（409），请选择另一间或稍后重试。';
    if (/request ID is already used/i.test(raw)) return '同一请求 ID 已用于不同的会议内容（409），请检查或修改后重试。';
    if (/department active meeting limit/i.test(raw)) return '主办部门进行中会议已达上限（409）。';
    if (/talent pool/i.test(raw)) return '待聘成员不能参会（409）。';
    if (/no cloud execution path/i.test(raw)) return '该成员不具备 Muse 执行能力，不能参会（409）。';
    return `操作冲突（409）：${raw}`;
  }
  if (status === 400) return `请求参数有误（400）：${raw}`;
  return raw || '操作失败，请稍后重试。';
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
    const failure = new Error('无法连接园区服务，请确认 49623 Host 正在运行。');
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
    const failure = new Error(data?.message || data?.error || `请求失败（HTTP ${response.status}）`);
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
  if (!roomId) return '未指定共享会议室（部门内旧流程）';
  return roomDef(roomId).name || ROOM_NAMES[roomId] || roomId;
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
  let text = '已连接 · 公开占用状态可用';
  let error = false;
  if (state.publicError) {
    text = '公开接口连接异常，页面会保留上次可用信息';
    error = true;
  } else if (state.token && state.identityError) {
    text = '已连接 · 成员身份待核对';
    error = true;
  } else if (state.token && state.self) {
    text = `已连接 · ${identityLabel(state.self)}`;
  } else if (state.view.mode === 'room') {
    text = '已连接 · 公开占用状态可用（未授权会议正文）';
  }
  el.textContent = text;
  el.classList.toggle('is-error', error);
}

function renderSource() {
  const source = state.source;
  const badge = $('source-badge');
  badge.className = `mr-badge is-${source.tone}`;
  badge.textContent = source.label;
  const banner = $('source-banner');
  if (state.publicError && !state.overview) {
    banner.hidden = false;
    banner.className = 'mr-banner is-error';
    banner.textContent = `公开接口暂时不可用：${state.publicError} 页面不会显示虚构的会议内容或成员。`;
    return;
  }
  banner.hidden = false;
  banner.className = `mr-banner is-${source.tone}`;
  const totals = state.overview?.totals;
  const totalsText = totals
    ? ` 组织总览：在岗 ${Number(totals.members) || 0} 人、待聘 ${Number(totals.talentPool) || 0} 位、进行中会议 ${Number(totals.activeMeetings) || 0} 场。`
    : '';
  banner.textContent = `${source.description}${totalsText}`;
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
        <span class="mr-mini-tag">3D 演示预览</span>
      </div>
      <div class="mr-room-card-body">
        <div class="mr-room-card-head">
          <h3>${escapeHtml(room.name)}</h3>
          <span class="mr-status-pill ${statusClass}">${escapeHtml(availability.label)}</span>
        </div>
        <p class="mr-room-card-sub">${escapeHtml(room.id)} · ${escapeHtml(room.theme)}</p>
        <p>${escapeHtml(room.blurb)}</p>
        <p class="mr-help">${escapeHtml(availabilityNote(availability))}</p>
        <div class="mr-room-card-foot">
          <span>进入 3D 会议空间 →</span>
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
    $('room-title').textContent = '路径无效';
    $('room-subtitle').textContent = '仅支持 shared-a 或 shared-b 两个会议室入口。';
    $('invalid-detail').textContent = message;
    document.title = '会议室路径无效 | Muse Creative Campus';
  } else if (mode === 'select') {
    $('room-title').textContent = '选择会议室';
    $('room-subtitle').textContent = '从会议区选择共享会议室 A 或 B，进入可导航的 3D 会议空间。';
    document.title = '共享会议室 · 选择会议室 | Muse Creative Campus';
  } else if (mode === 'room') {
    const def = roomDef(roomId);
    $('room-title').textContent = def.name || ROOM_NAMES[roomId] || roomId;
    $('room-subtitle').textContent = `${roomId} · ${def.theme || '3D 会议空间'} · ${def.blurb || ''}`;
    document.title = `${def.name || ROOM_NAMES[roomId] || roomId} · 3D 共享会议室 | Muse Creative Campus`;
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
    tab.textContent = roomDef(id).name || ROOM_NAMES[id];
  }
}

function updateSceneFlag() {
  const flag = $('scene-demo-flag');
  if (!flag) return;
  flag.textContent = state.autoTour
    ? '3D 演示场景 · 演示环绕中（仅镜头动画）'
    : '3D 演示场景 · 非真实监控画面';
}

function updateRoomAvailabilityUi() {
  if (state.view.mode !== 'room') return;
  const availability = computeAvailability();
  state.availability = availability;
  const chip = $('room-status');
  chip.textContent = availability.label;
  chip.className = `mr-status-chip ${availability.state === 'available' ? 'is-available'
    : availability.state === 'occupied' ? 'is-occupied' : 'is-unknown'}`;
  $('public-status-note').textContent = availabilityNote(availability);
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
    $('room-title').textContent = def.name || ROOM_NAMES[state.view.roomId] || state.view.roomId;
    $('room-subtitle').textContent = `${state.view.roomId} · ${def.theme || '3D 会议空间'} · ${def.blurb || ''}`;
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
      state.overviewError = '组织总览响应格式无效';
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
    if (!overview || typeof overview !== 'object' || !overview.totals) throw new Error('组织总览响应格式无效');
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
    badge.textContent = '核对中';
    badge.className = 'mr-mini-badge';
    stateEl.textContent = '正在使用本人 Worker Token 核对成员身份与可见会议…';
    stateEl.classList.remove('is-error');
    return;
  }
  if (state.identityError) {
    badge.textContent = '身份未通过';
    badge.className = 'mr-mini-badge is-error';
    stateEl.textContent = state.identityError;
    stateEl.classList.add('is-error');
    return;
  }
  if (state.self) {
    badge.textContent = state.self.inTalentPool ? '待聘' : '身份已核对';
    badge.className = `mr-mini-badge ${state.self.inTalentPool ? 'is-warn' : 'is-ok'}`;
    stateEl.classList.remove('is-error');
    stateEl.textContent = state.self.inTalentPool
      ? `${identityLabel(state.self)} · 待聘成员不参与会议，也没有会议查看权限。`
      : `${identityLabel(state.self)} · 仅显示本人主持或受邀的会议。`;
    return;
  }
  badge.textContent = '未授权';
  badge.className = 'mr-mini-badge';
  stateEl.classList.remove('is-error');
  stateEl.textContent = '未提供成员令牌 · 仅查看公开占用状态';
}

function meetingMetaLine(meeting) {
  return `${scopeLabel(meeting.scope)} · ${currentRoomName(meeting.roomId)} · ${meetingStateLabel(meeting.state)}`;
}

function renderMeetingEntry(meeting) {
  const selected = state.selectedMeetingId === meeting.id;
  return `<button type="button" class="mr-entry${selected ? ' is-selected' : ''}" data-meeting-id="${escapeHtml(meeting.id)}" aria-pressed="${selected ? 'true' : 'false'}">
    <span class="mr-entry-title">${escapeHtml(meeting.title || '未命名会议')}</span>
    <span class="mr-entry-meta">${escapeHtml(meetingMetaLine(meeting))} · 参会 ${meeting.participants.length} 人</span>
    <p class="mr-entry-agenda">${escapeHtml(meeting.agenda || '未填写议程')}</p>
  </button>`;
}

function renderMeetingList() {
  const listEl = $('meeting-list');
  const noteEl = $('meeting-list-note');
  if (!listEl || !noteEl) return;
  if (!state.token) {
    noteEl.textContent = '提供 Worker Token 后，仅加载本人主持或受邀的会议；未受邀者与待聘成员看不到会议列表。';
    listEl.innerHTML = '';
    return;
  }
  if (state.identityLoading) {
    noteEl.textContent = '正在读取本人可见会议…';
    listEl.innerHTML = '<p class="mr-empty">正在核对成员身份与会议可见性…</p>';
    return;
  }
  if (state.identityError) {
    noteEl.textContent = '会议列表未加载：成员身份未通过。';
    listEl.innerHTML = `<p class="mr-empty">${escapeHtml(state.identityError)}</p>`;
    return;
  }
  if (!state.self) {
    noteEl.textContent = '尚未核对成员身份。';
    listEl.innerHTML = '';
    return;
  }
  if (state.self.inTalentPool) {
    noteEl.textContent = '待聘成员不参与会议，也没有会议查看权限。';
    listEl.innerHTML = '<p class="mr-empty">当前为待聘成员：不参与会议，也没有会议查看权限。</p>';
    return;
  }
  if (state.meetingsError) {
    noteEl.textContent = '会议列表读取失败。';
    listEl.innerHTML = `<p class="mr-empty">${escapeHtml(state.meetingsError)}</p>`;
    return;
  }
  const summary = summarizeMeetingsForRoom(state.meetings, state.view.roomId);
  noteEl.textContent = `只显示本人主持或受邀的会议（共 ${state.meetings.length} 场）；本会议室 ${summary.roomMeetings.length} 场，其他可见会议 ${summary.otherMeetings.length} 场。`;
  if (!state.meetings.length) {
    listEl.innerHTML = '<p class="mr-empty">当前没有可见会议（只有主持或受邀成员可见）。未受邀者看不到会议标题、议程、参会人、发言或纪要。</p>';
    return;
  }
  const parts = [];
  parts.push(`<p class="mr-group-title">本会议室（${escapeHtml(currentRoomName(state.view.roomId))}）</p>`);
  if (summary.roomMeetings.length) {
    parts.push(summary.roomMeetings.map(renderMeetingEntry).join(''));
  } else {
    parts.push('<p class="mr-empty">本会议室暂无你可见的会议。</p>');
  }
  if (summary.otherMeetings.length) {
    parts.push(`<p class="mr-group-title">我的其他可见会议（含部门内旧流程）</p>`);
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
      const role = person.role === 'chair' ? '主持' : '受邀';
      const dept = person.departmentId ? departments.get(person.departmentId) : '';
      return `<div class="mr-participant">
        <strong>${escapeHtml(person.displayName)}</strong>
        <span class="mr-participant-role${person.role === 'chair' ? '' : ' is-invitee'}">${role}</span>
        ${dept ? `<span class="mr-participant-dept">${escapeHtml(dept)}</span>` : ''}
      </div>`;
    }).join('')
    : '<p class="mr-empty">暂无参会人信息。</p>';
  const turnsHtml = meeting.turns.length
    ? meeting.turns.map((turn, index) => {
      const isCurrent = meeting.state === 'active' && current.index === index;
      const waiting = turn.state !== 'succeeded' || !turn.text.trim();
      const speaker = names.get(turn.memberId) || turn.memberId;
      const dept = turn.departmentId ? departments.get(turn.departmentId) : '';
      const text = turn.text.trim()
        ? escapeHtml(turn.text)
        : (waiting
          ? (isCurrent ? '等待真实发言数据（在真实发言产生前不会自动播放模拟发言）' : '尚无可见发言正文')
          : '已完成，无可见发言正文');
      return `<article class="mr-turn${isCurrent ? ' is-current' : ''}">
        <div class="mr-turn-head">
          <span class="mr-turn-index">第 ${index + 1} 轮</span>
          <strong class="mr-turn-name">${escapeHtml(speaker)}</strong>
          <span class="mr-turn-phase">${escapeHtml(phaseLabel(turn.phase))}</span>
          <span class="mr-turn-state">${escapeHtml(turnStateLabel(turn.state))}</span>
        </div>
        ${dept ? `<p class="mr-detail-meta">${escapeHtml(dept)}</p>` : ''}
        <p class="mr-turn-text${waiting ? ' is-waiting' : ''}">${text}</p>
      </article>`;
    }).join('')
    : '<p class="mr-empty">暂无发言轮次。</p>';
  container.innerHTML = `
    <div class="mr-detail-block">
      <h3 class="mr-detail-title">${escapeHtml(meeting.title || '未命名会议')}</h3>
      <div class="mr-chip-row">
        <span class="mr-chip ${stateClass}">${escapeHtml(meetingStateLabel(meeting.state))}</span>
        <span class="mr-chip">${escapeHtml(scopeLabel(meeting.scope))}</span>
        <span class="mr-chip">${escapeHtml(currentRoomName(meeting.roomId))}</span>
      </div>
      <p class="mr-detail-meta">创建 ${escapeHtml(formatTime(meeting.createdAt))} · 更新 ${escapeHtml(formatTime(meeting.updatedAt))}</p>
      <p class="mr-detail-meta">邀请模式：${escapeHtml(invitationModeLabel(meeting.invitationMode))}</p>
      ${meeting.state === 'active' && current.turn
        ? `<p class="mr-detail-meta">当前轮次：${escapeHtml(phaseLabel(current.turn.phase))} · ${escapeHtml(names.get(current.turn.memberId) || current.turn.memberId)} · ${escapeHtml(turnStateLabel(current.turn.state))}${isCurrentTurnRunning(meeting) ? '（真实发言执行中）' : ''}</p>`
        : ''}
      <p class="mr-refresh-hint">每约 5 秒读取本人可见会议数据；只展示服务端返回的真实轮次与正文。</p>
    </div>
    <div class="mr-detail-block">
      <h3>会议议程</h3>
      <p class="mr-agenda-text">${escapeHtml(meeting.agenda || '未填写议程')}</p>
    </div>
    <div class="mr-detail-block">
      <h3>参会人（${meeting.participants.length}）</h3>
      <div class="mr-participants">${participantsHtml}</div>
    </div>
    <div class="mr-detail-block">
      <h3>发言轮次（${meeting.turns.length}）</h3>
      <div class="mr-turns">${turnsHtml}</div>
    </div>
    <div class="mr-detail-block">
      <h3>会议纪要</h3>
      <div class="mr-minutes">
        ${minutesText
          ? `<p class="mr-minutes-text">${escapeHtml(minutesText)}</p>`
          : '<p class="mr-minutes-empty">纪要尚未生成；需主持人纪要轮次产生真实正文后显示。</p>'}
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
  if (scope === 'department') options.push(['', '不使用共享会议室（部门内旧流程）']);
  for (const id of MEETING_ROOM_IDS) options.push([id, `${roomDef(id).name}（${id}）`]);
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
    stateEl.textContent = '正在按页加载有资格成员…';
    submit.disabled = true;
    return;
  }
  if (state.candidatesError) {
    stateEl.textContent = `候选成员加载失败：${state.candidatesError}`;
    stateEl.classList.add('is-error');
    submit.disabled = true;
    return;
  }
  stateEl.classList.remove('is-error');
  if (!state.candidatesLoaded) {
    stateEl.textContent = '展开后将按页加载有资格成员。';
    submit.disabled = true;
    return;
  }
  select.innerHTML = state.candidates.length
    ? state.candidates.map((member) => `<option value="${escapeHtml(member.memberId)}">${escapeHtml(inviteeOptionLabel(member))}</option>`).join('')
    : '<option value="" disabled>当前范围没有有资格成员</option>';
  for (const option of select.options) {
    if (selected.has(option.value)) option.selected = true;
  }
  const meta = state.candidatesMeta || { departments: 0, pages: 0, fetched: 0 };
  const scope = form.elements.namedItem('scope').value === 'department' ? '本部门' : '跨组织';
  stateEl.textContent = state.candidates.length
    ? `${scope}范围：从 ${meta.departments} 个部门、${meta.pages} 页目录加载 ${state.candidates.length} 位有资格成员（原始 ${meta.fetched} 位；已过滤本人、待聘、停用和非执行者）。最多选 4 位。`
    : `${scope}范围没有可邀请的有资格成员（已过滤本人、待聘、停用和非执行者）。`;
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
        notice(initial ? '已核对成员身份；只显示本人主持或受邀的会议。' : '已刷新本人可见会议。');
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
      if (!silent) notice('该会议当前不可见或已不存在（仅主持人与受邀成员可查看）。', 'error');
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
    notice('已清除成员 Worker Token，仅保留公开占用状态。');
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
  notice('一次会议最多邀请 4 位成员，已保留前 4 位。', 'error');
}

async function submitHostForm(event) {
  event.preventDefault();
  if (state.hostSubmitting) return;
  if (!state.self || !state.token || !canHostMeeting(state.self)) {
    notice('只有主持经理使用本人 Worker Token 才能召开会议。', 'error');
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
    notice(error.message || '会议信息不完整。', 'error');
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
  submit.textContent = '正在召开…';
  notice('正在召开会议，请稍候…');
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
        ? '同一请求的会议已存在，未重复创建；只有主持人与受邀成员可见。'
        : '会议已召开；邀请自动接受，只有主持人与受邀成员可见。',
      'ok',
    );
    await loadMemberMeetings({ initial: false, silent: true, preferId: createdId });
    if (createdId) await refreshSelectedDetail({ silent: true });
    if (createdRoomId && createdRoomId !== state.view.roomId) {
      notice(`会议已召开在 ${currentRoomName(createdRoomId)}（${createdRoomId}）。当前页面仍是 ${currentRoomName(state.view.roomId)}，可切换上方会议室查看。`, 'ok');
    }
  } catch (error) {
    if (error.network) {
      notice(`网络中断，会议可能已创建；页面保留同一请求 ID，重试不会重复创建。${friendlyError(error)}`, 'error');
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
    submit.textContent = '召开会议';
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
    if (state.reducedMotion) $('toggle-tour').title = '系统已启用减少动态效果';
    state.scene.setSource(state.source);
    state.scene.setAvailability(computeAvailability());
    state.scene.setMeeting(activeMeetingInRoom(state.meetings, state.view.roomId));
  } catch (error) {
    state.sceneReady = false;
    state.sceneError = String(error?.message || error || 'WebGL 初始化失败');
    state.scene = null;
    $('scene-fallback').hidden = false;
    $('scene-fallback-text').textContent = '当前浏览器没有可用的 WebGL 渲染环境。右侧会议身份、会议列表、详情和召开会议仍可使用；页面不会伪造发言或会议内容。';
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
    button.textContent = state.autoTour ? '停止演示环绕' : '演示环绕';
    updateSceneFlag();
    notice(state.autoTour
      ? '已开启演示环绕：仅镜头缓慢移动，属于 3D 演示场景，不代表真实会议动画。'
      : '已停止演示环绕。');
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
    connection.textContent = '页面初始化失败，请刷新重试';
    connection.classList.add('is-error');
  }
  notice('页面初始化失败，请刷新重试；未显示任何虚构会议内容。', 'error');
});
