/**
 * Regression tests for the two navigable 3D shared meeting rooms.
 *
 * Uses only synthetic local identities and a temporary SQLite office DB.
 * Covers stable path parsing, public occupancy, paginated eligible-member
 * loading, Worker Token permissions, idempotent meeting creation, real turn
 * visibility/minutes, legacy department meetings and static entry assets.
 *
 * Run:
 *   node --import ./tests/support/aes-vault-preload.mjs --test --test-isolation=none campus/frontend/test/campus-meeting-room.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../backend/src/app.js';
import * as core from '../src/meeting-room-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');
const ADMIN = 'test-admin-meeting-room-0123456789abcdef';

async function startApp() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-meeting-room-'));
  const server = createServer({
    adminToken: ADMIN,
    dataDir,
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    officeSource: 'demo',
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = async (method, urlPath, { token, body } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(base + urlPath, { method, headers, body: payload });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json, text, headers: res.headers };
  };
  const close = async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
  return { base, client, close, scheduler: server.app.officeStore.office };
}

async function seedOrg(app) {
  const create = async (urlPath, body, expected = 201) => {
    const res = await app.client('POST', urlPath, { token: ADMIN, body });
    assert.equal(res.status, expected, `${urlPath}: ${res.text}`);
    return res.json;
  };
  const companyA = await create('/api/campus/org/companies', { name: '演示品牌甲（占位）' });
  const companyB = await create('/api/campus/org/companies', { name: '演示品牌乙（占位）' });
  const a1 = await create('/api/campus/org/departments', { name: '内容运营部', companyId: companyA.id });
  const b1 = await create('/api/campus/org/departments', { name: '内容运营部', companyId: companyB.id });
  const d1 = await create('/api/campus/org/departments', { name: '短视频切片', companyId: null });
  const addMember = async (departmentId, name, role = 'employee', providerId = 'muse') => create(
    '/api/campus/org/members',
    {
      departmentId, name, role, providerId,
      accountUuid: crypto.randomUUID(),
    },
  );
  const chair = await addMember(a1.id, '甲主持经理', 'manager');
  const aEmployee = await addMember(a1.id, '甲员工（未受邀）');
  const bManager = await addMember(b1.id, '乙部门负责人', 'manager');
  const bEmployee = await addMember(b1.id, '乙员工（受邀）');
  const bOther = await addMember(b1.id, '乙员工（未受邀）');
  const dHead = await addMember(d1.id, '直属负责人', 'manager');
  const dEmployee = await addMember(d1.id, '直属员工（受邀）');
  const hark = await addMember(b1.id, 'Hark 绑定成员', 'employee', 'hark');
  // Extra synthetic colleagues make limit=2 directory requests span multiple pages.
  for (let index = 1; index <= 4; index += 1) {
    await addMember(a1.id, `甲额外员工 ${index}（合成）`);
  }
  for (let index = 1; index <= 3; index += 1) {
    await addMember(b1.id, `乙额外员工 ${index}（合成）`);
  }
  for (let index = 1; index <= 3; index += 1) {
    await addMember(d1.id, `直属额外员工 ${index}（合成）`);
  }
  const pending = await create('/api/campus/org/talent-pool/members', {
    name: '待聘 Muse（合成）', providerId: 'muse',
    accountUuid: crypto.randomUUID(), role: 'employee',
  });
  return {
    companyA, companyB, a1, b1, d1, chair, aEmployee, bManager, bEmployee, bOther,
    dHead, dEmployee, hark, pending,
  };
}

test('room path contract: selection without room, stable A/B URLs, explicit invalid feedback', () => {
  assert.equal(core.MEETING_ROOM_PATH, '/campus-meeting-room.html');
  assert.deepEqual(core.parseRoomQuery(''), { mode: 'select', roomId: null, raw: '', message: '' });
  assert.deepEqual(core.parseRoomQuery('?'), { mode: 'select', roomId: null, raw: '', message: '' });
  assert.equal(core.parseRoomQuery('?room=').mode, 'select');
  assert.equal(core.resolveRoomFromLocation({ search: '?room=shared-a' }).roomId, 'shared-a');
  assert.equal(core.resolveRoomFromLocation({ search: '?room=shared-b' }).roomId, 'shared-b');
  assert.equal(core.meetingRoomHref('shared-a'), '/campus-meeting-room.html?room=shared-a');
  assert.equal(core.meetingRoomHref('shared-b'), '/campus-meeting-room.html?room=shared-b');
  for (const bad of ['shared-c', 'SHARED-A', 'shared-a ', 'all', 'A']) {
    const parsed = core.parseRoomQuery(`?room=${encodeURIComponent(bad)}`);
    assert.equal(parsed.mode, 'invalid', bad);
    assert.equal(parsed.roomId, null);
    assert.match(parsed.message, /未找到会议室/);
    assert.match(parsed.message, /shared-a/);
    assert.match(parsed.message, /shared-b/);
  }
  assert.equal(core.isValidRoomId('shared-a'), true);
  assert.equal(core.isValidRoomId('shared-b'), true);
  assert.equal(core.isValidRoomId('shared-c'), false);
});

test('public occupancy precedence and source labels never guess a busy room is free', () => {
  const roomsWithOccupancy = core.normalizeRoomsPayload({
    rooms: [
      { id: 'shared-a', name: '共享会议室 A', occupied: true, activeMeetingCount: 1, state: 'occupied' },
      { id: 'shared-b', name: '共享会议室 B', occupied: false, activeMeetingCount: 0, state: 'available' },
    ],
  });
  assert.equal(roomsWithOccupancy.length, 2);
  assert.equal(roomsWithOccupancy[0].occupancyKnown, true);
  assert.equal(roomsWithOccupancy[0].occupied, true);
  assert.equal(roomsWithOccupancy[1].occupied, false);
  const overviewBusy = { source: { dataKind: 'demo', realMuseConnectors: 0 }, totals: { activeMeetings: 2 } };
  const a = core.deriveRoomAvailability(roomsWithOccupancy, overviewBusy, [], 'shared-a');
  assert.equal(a.state, 'occupied');
  assert.equal(a.source, 'meeting-rooms');
  assert.match(core.availabilityNote(a), /公开占用接口/);
  assert.doesNotMatch(core.availabilityNote(a), /跨组织内容协作会|确认排期|乙员工/);
  const b = core.deriveRoomAvailability(roomsWithOccupancy, overviewBusy, [], 'shared-b');
  assert.equal(b.state, 'available');
  assert.equal(b.source, 'meeting-rooms');

  const minimalRooms = core.normalizeRoomsPayload({
    rooms: [{ id: 'shared-a', name: '共享会议室 A' }, { id: 'shared-b', name: '共享会议室 B' }],
  });
  assert.equal(minimalRooms[0].occupancyKnown, false);
  const zero = core.deriveRoomAvailability(minimalRooms, { totals: { activeMeetings: 0 } }, [], 'shared-a');
  assert.equal(zero.state, 'available');
  assert.equal(zero.source, 'overview-total');
  const unknown = core.deriveRoomAvailability(minimalRooms, overviewBusy, [], 'shared-a');
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.known, false);
  assert.match(core.availabilityNote(unknown), /不会猜测为空闲/);
  const visibleActive = [{
    id: 'm1', state: 'active', roomId: 'shared-a', title: '已授权会议',
  }];
  const occupiedByVisible = core.deriveRoomAvailability(minimalRooms, overviewBusy, visibleActive, 'shared-a');
  assert.equal(occupiedByVisible.state, 'occupied');
  assert.equal(occupiedByVisible.source, 'authorized-meetings');
  const stillUnknownForOtherRoom = core.deriveRoomAvailability(minimalRooms, overviewBusy, visibleActive, 'shared-b');
  assert.equal(stillUnknownForOtherRoom.state, 'unknown');
  const source = core.sourceInfo({ source: { dataKind: 'demo', realMuseConnectors: 0 } });
  assert.equal(source.demo, true);
  assert.match(source.label, /演示数据/);
  assert.match(source.description, /合成演示数据/);
  assert.equal(core.sourceInfo({ source: { dataKind: 'real', realMuseConnectors: 0 } }).demo, false);
  assert.equal(core.sourceInfo(null).dataKind, 'unconfigured');
});

test('pagination, candidate filtering, seat mapping and idempotent draft helpers', async () => {
  // Generic keyset pagination: duplicates ignored, bad cursor fails closed.
  const pages = [
    { items: [{ memberId: 'a' }, { memberId: 'b' }], hasMore: true, nextCursor: 'c1', total: 3 },
    { items: [{ memberId: 'b' }, { memberId: 'c' }], hasMore: false, nextCursor: null, total: 3 },
  ];
  let calls = 0;
  const loaded = await core.loadAllPages(async ({ cursor }) => {
    assert.equal(cursor, calls === 0 ? undefined : 'c1');
    return pages[calls++];
  }, { limit: 2 });
  assert.deepEqual(loaded.items.map((item) => item.memberId), ['a', 'b', 'c']);
  assert.equal(loaded.pages, 2);
  assert.equal(loaded.total, 3);
  await assert.rejects(() => core.loadAllPages(async () => ({
    items: [], hasMore: true, nextCursor: 'same',
  }), { limit: 2 }), /分页游标无效|未前进/);
  await assert.rejects(() => core.loadAllPages(async () => ({
    items: [{ memberId: 'a' }], hasMore: true, nextCursor: 'again',
  }), { limit: 1, maxPages: 1 }), /分页超过上限/);

  // Directory pagination across brand-company and direct departments.
  const overview = {
    companies: [
      { id: 'co-a', name: '演示品牌甲（占位）', departments: [{ id: 'dept-a', name: '内容运营部' }] },
    ],
    direct: { departments: [{ id: 'dept-d', name: '短视频切片' }] },
  };
  const members = [
    { memberId: 'self', displayName: '主持经理', role: 'manager', enabled: true, inTalentPool: false, providerId: 'muse', capabilities: { execute: true }, effectiveDepartmentId: 'dept-a' },
    { memberId: 'a1', displayName: '甲员工', enabled: true, inTalentPool: false, providerId: 'muse', capabilities: { execute: true }, effectiveDepartmentId: 'dept-a' },
    { memberId: 'a2', displayName: '甲员工 2', enabled: true, inTalentPool: false, providerId: 'muse', capabilities: { execute: true }, effectiveDepartmentId: 'dept-a' },
    { memberId: 'a3', displayName: '甲停用', enabled: false, inTalentPool: false, providerId: 'muse', capabilities: { execute: true }, effectiveDepartmentId: 'dept-a' },
    { memberId: 'a4', displayName: '甲 Hark', enabled: true, inTalentPool: false, providerId: 'hark', capabilities: { execute: false }, effectiveDepartmentId: 'dept-a' },
    { memberId: 'd1', displayName: '直属员工', enabled: true, inTalentPool: false, providerId: 'muse', capabilities: { execute: true }, effectiveDepartmentId: 'dept-d' },
  ];
  const byDept = {
    'dept-a': [members[0], members[1], members[2], members[3], members[4]],
    'dept-d': [members[5]],
  };
  const fetchPage = async ({ departmentId, cursor, limit }) => {
    const all = byDept[departmentId];
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + limit);
    const hasMore = start + limit < all.length;
    return {
      scope: 'department', id: departmentId, items: page, limit, total: all.length,
      hasMore, nextCursor: hasMore ? String(start + limit) : null,
    };
  };
  const self = { id: 'self', role: 'manager', providerId: 'muse', inTalentPool: false, departmentId: 'dept-a', enabled: true };
  const cross = await core.collectEligibleMembers({
    overview, self, scope: 'cross_org', fetchPage, limit: 2,
  });
  assert.equal(cross.departmentsScanned, 2);
  assert.ok(cross.pages >= 3, 'limit=2 must span multiple pages');
  assert.deepEqual(cross.items.map((member) => member.memberId).sort(), ['a1', 'a2', 'd1']);
  assert.ok(cross.items.every((member) => member.capabilities.execute && !member.inTalentPool));
  const departmentOnly = await core.collectEligibleMembers({
    overview, self, scope: 'department', departmentId: 'dept-a', fetchPage, limit: 2,
  });
  assert.equal(departmentOnly.departmentsScanned, 1);
  assert.deepEqual(departmentOnly.items.map((member) => member.memberId).sort(), ['a1', 'a2']);
  assert.equal(core.canHostMeeting(self), true);
  assert.equal(core.canHostMeeting({ ...self, role: 'employee' }), false);
  assert.equal(core.canHostMeeting({ ...self, inTalentPool: true }), false);
  assert.equal(core.canHostMeeting({ ...self, providerId: 'hark' }), false);
  const normalizedSelf = core.normalizeSelf({
    id: 'self', name: '主持经理', role: 'manager', providerId: 'muse',
    inTalentPool: false, departmentId: 'dept-a', accountUuid: 'secret-account-uuid',
  });
  assert.ok(!('accountUuid' in normalizedSelf));
  assert.ok(!('workerToken' in normalizedSelf));

  // Seat order follows real report turns; host is seat 0 and current speaker is highlighted.
  const meeting = core.normalizeMeeting({
    id: 'meeting-1', scope: 'cross_org', roomId: 'shared-a', state: 'active',
    chairId: 'chair', title: '合成会议', agenda: '合成议程',
    participants: [
      { memberId: 'chair', role: 'chair', displayName: '主持经理' },
      { memberId: 'guest-2', role: 'invitee', displayName: '受邀乙' },
      { memberId: 'guest-1', role: 'invitee', displayName: '受邀甲' },
    ],
    turns: [
      { memberId: 'chair', phase: 'opening', state: 'succeeded', text: '开场正文' },
      { memberId: 'guest-1', phase: 'report', state: 'running', jobId: 'job-1', text: '' },
      { memberId: 'guest-2', phase: 'report', state: 'waiting', text: '' },
      { memberId: 'guest-1', phase: 'discussion', state: 'waiting', text: '' },
      { memberId: 'guest-2', phase: 'discussion', state: 'waiting', text: '' },
      { memberId: 'chair', phase: 'minutes', state: 'waiting', text: '' },
    ],
  });
  assert.equal(core.invitationModeLabel(meeting.invitationMode), '邀请自动接受（暂无意愿/批准界面）');
  const seats = core.seatAssignments(meeting);
  assert.equal(seats.length, 5);
  assert.equal(seats[0].memberId, 'chair');
  assert.equal(seats[0].roleLabel, '主持位');
  assert.equal(seats[1].memberId, 'guest-1');
  assert.equal(seats[1].roleLabel, '参会位 1');
  assert.equal(seats[2].memberId, 'guest-2');
  assert.equal(seats[3].empty, true);
  assert.equal(seats[4].empty, true);
  const current = core.currentTurnInfo(meeting);
  assert.equal(current.index, 1);
  assert.equal(current.turn.memberId, 'guest-1');
  assert.equal(core.speakerSeatIndex(meeting), 1);
  assert.equal(core.isCurrentTurnRunning(meeting), true);
  const finished = {
    ...meeting,
    state: 'finished',
    turns: meeting.turns.map((turn, index) => ({
      ...turn, state: 'succeeded', text: `真实正文 ${index + 1}`,
    })),
  };
  assert.equal(core.currentTurnInfo(finished).state, 'complete');
  assert.equal(core.speakerSeatIndex(finished), null);
  assert.equal(core.isCurrentTurnRunning(finished), false);
  assert.equal(core.otherMeetings([meeting, { ...meeting, id: 'legacy', roomId: null }], 'shared-a')[0].id, 'legacy');

  // Draft validation and body construction; request ID is supplied by the caller.
  const draft = core.buildMeetingDraft({
    scope: 'cross_org', chairId: 'chair', roomId: 'shared-a',
    participantIds: ['guest-1', 'guest-1', 'guest-2'], title: ' 主题 ', agenda: ' 议程 ',
  });
  assert.deepEqual(draft.participantIds, ['guest-1', 'guest-2']);
  assert.equal(draft.title, '主题');
  assert.equal(draft.agenda, '议程');
  const body = core.meetingRequestBody(draft, 'request-1');
  assert.deepEqual(body, {
    scope: 'cross_org', chairId: 'chair', participantIds: ['guest-1', 'guest-2'],
    title: '主题', agenda: '议程', requestId: 'request-1', roomId: 'shared-a',
  });
  assert.throws(() => core.buildMeetingDraft({ ...draft, roomId: '' }), /跨组织会议必须选择共享会议室/);
  assert.throws(() => core.buildMeetingDraft({ ...draft, participantIds: ['a', 'b', 'c', 'd', 'e'] }), /最多邀请 4 位/);
  assert.throws(() => core.buildMeetingDraft({ ...draft, participantIds: ['chair'] }), /不能包含主持人本人/);
  assert.throws(() => core.buildMeetingDraft({ ...draft, roomId: 'shared-x' }), /会议室无效/);
  const legacyDraft = core.buildMeetingDraft({
    scope: 'department', chairId: 'chair', departmentId: 'dept-a', roomId: '',
    participantIds: ['guest-1'], title: '部门会', agenda: '旧流程',
  });
  const legacyBody = core.meetingRequestBody(legacyDraft, 'request-legacy');
  assert.equal(legacyBody.scope, 'department');
  assert.equal(legacyBody.departmentId, 'dept-a');
  assert.ok(!('roomId' in legacyBody));
});

test('shared meeting rooms HTTP: public occupancy, token permissions, idempotent creation, real turns/minutes and pagination', async () => {
  const app = await startApp();
  try {
    const org = await seedOrg(app);
    const listFor = (token) => app.client('GET', '/api/campus/org/meetings', { token });
    const detailFor = (token, id) => app.client('GET', `/api/campus/org/meetings/${id}`, { token });

    // Public room discovery and occupancy projection: no meeting content.
    let rooms = await app.client('GET', '/api/campus/org/meeting-rooms');
    assert.equal(rooms.status, 200);
    assert.deepEqual(rooms.json.rooms.map((room) => room.id), ['shared-a', 'shared-b']);
    assert.ok(rooms.json.rooms.every((room) => room.occupied === false
      && room.activeMeetingCount === 0 && room.state === 'available'));
    assert.ok(!/agenda|participants|turns|minutes/.test(rooms.text));
    assert.equal((await app.client('GET', '/api/campus/org/meetings')).status, 401);

    const selfRes = await app.client('GET', '/api/office/worker/self', { token: org.chair.workerToken });
    assert.equal(selfRes.status, 200, selfRes.text);
    assert.equal(selfRes.json.role, 'manager');
    assert.ok(!selfRes.text.includes('workerToken'));
    const self = core.normalizeSelf(selfRes.json);

    // Real HTTP pagination: limit=2 spans multiple pages across brand + direct departments.
    const overview = (await app.client('GET', '/api/campus/org/overview')).json;
    assert.equal(overview.source.dataKind, 'demo');
    const collected = await core.collectEligibleMembers({
      overview, self, scope: 'cross_org', limit: 2,
      fetchPage: async ({ departmentId, cursor, limit }) => {
        const query = new URLSearchParams({ limit: String(limit) });
        if (cursor) query.set('cursor', cursor);
        const page = await app.client('GET', `/api/campus/org/departments/${departmentId}/members?${query.toString()}`);
        assert.equal(page.status, 200, page.text);
        return page.json;
      },
    });
    assert.equal(collected.departmentsScanned, 3);
    assert.ok(collected.pages > collected.departmentsScanned, 'limit=2 must page beyond one page per department');
    const eligibleIds = collected.items.map((member) => member.memberId);
    assert.equal(new Set(eligibleIds).size, eligibleIds.length);
    assert.ok(!eligibleIds.includes(org.chair.memberId));
    assert.ok(!eligibleIds.includes(org.pending.memberId));
    assert.ok(!eligibleIds.includes(org.hark.memberId));
    assert.ok(eligibleIds.includes(org.bEmployee.memberId));
    assert.ok(eligibleIds.includes(org.dEmployee.memberId));
    assert.ok(collected.items.every((member) => member.enabled && !member.inTalentPool
      && member.capabilities?.execute === true));
    const companyPage = await app.client('GET', `/api/campus/org/companies/${org.companyA.id}/members?limit=2`);
    assert.equal(companyPage.status, 200);
    assert.equal(companyPage.json.items.length, 2);
    assert.equal(companyPage.json.hasMore, true);
    assert.ok(companyPage.json.nextCursor);
    const directPage = await app.client('GET', '/api/campus/org/direct/members?limit=2');
    assert.equal(directPage.status, 200);
    assert.equal(directPage.json.items.length, 2);
    assert.equal(directPage.json.hasMore, true);

    const meetingBody = {
      scope: 'cross_org',
      roomId: 'shared-a',
      chairId: org.chair.memberId,
      participantIds: [org.bEmployee.memberId, org.dEmployee.memberId],
      title: '跨组织内容协作会（合成）',
      agenda: '确认合成排期与直属团队配合',
      requestId: 'meeting-room-http-cross-org-1',
    };
    // Permission checks before a valid meeting exists.
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.aEmployee.workerToken, body: { ...meetingBody, requestId: 'employee-attempt' },
    })).status, 403);
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.bManager.workerToken, body: { ...meetingBody, requestId: 'non-chair-manager' },
    })).status, 403);
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken,
      body: { ...meetingBody, requestId: 'pending-invite', participantIds: [org.pending.memberId] },
    })).status, 403);
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken,
      body: { ...meetingBody, requestId: 'hark-invite', participantIds: [org.hark.memberId] },
    })).status, 409);
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken,
      body: { ...meetingBody, requestId: 'no-room', roomId: undefined },
    })).status, 400);
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken,
      body: { ...meetingBody, requestId: 'bad-room', roomId: 'shared-x' },
    })).status, 400);

    // Chair convenes with own Worker Token; duplicate retry is idempotent.
    const created = await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken, body: meetingBody,
    });
    assert.equal(created.status, 200, created.text);
    assert.equal(created.json.roomId, 'shared-a');
    assert.equal(created.json.scope, 'cross_org');
    assert.equal(created.json.invitationMode, 'auto_accept');
    const retry = await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken, body: meetingBody,
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.json.id, created.json.id);
    assert.equal(retry.json.repeated, true);
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken, body: { ...meetingBody, agenda: '改过的议程' },
    })).status, 409);

    // Room occupancy is public; same room refused, other room works.
    assert.equal((await app.client('POST', '/api/campus/org/meetings', {
      token: org.dHead.workerToken,
      body: {
        ...meetingBody, chairId: org.dHead.memberId,
        participantIds: [org.aEmployee.memberId], requestId: 'room-conflict',
      },
    })).status, 409);
    const roomB = await app.client('POST', '/api/campus/org/meetings', {
      token: org.dHead.workerToken,
      body: {
        ...meetingBody, roomId: 'shared-b', chairId: org.dHead.memberId,
        title: '直属与甲员工协调会（合成）', agenda: '共享会议室 B 的合成议程',
        participantIds: [org.aEmployee.memberId], requestId: 'room-b',
      },
    });
    assert.equal(roomB.status, 200, roomB.text);
    assert.equal(roomB.json.roomId, 'shared-b');
    rooms = await app.client('GET', '/api/campus/org/meeting-rooms');
    assert.deepEqual(rooms.json.rooms.map((room) => [room.id, room.occupied, room.activeMeetingCount, room.state]), [
      ['shared-a', true, 1, 'occupied'],
      ['shared-b', true, 1, 'occupied'],
    ]);
    assert.ok(!rooms.text.includes(meetingBody.title));
    assert.ok(!rooms.text.includes(meetingBody.agenda));
    assert.ok(!rooms.text.includes('乙员工（受邀）'));
    assert.equal((await app.client('POST', `/api/campus/org/meetings/${roomB.json.id}/cancel`, {
      token: org.dHead.workerToken, body: {},
    })).status, 403);
    assert.equal((await app.client('POST', `/api/campus/org/meetings/${roomB.json.id}/cancel`, {
      token: ADMIN, body: {},
    })).status, 200);
    rooms = await app.client('GET', '/api/campus/org/meeting-rooms');
    assert.equal(rooms.json.rooms.find((room) => room.id === 'shared-b').occupied, false);
    assert.equal(rooms.json.rooms.find((room) => room.id === 'shared-a').occupied, true);

    // Explicit visibility: owner + chair + invitees only.
    for (const token of [org.chair.workerToken, org.bEmployee.workerToken, org.dEmployee.workerToken]) {
      const list = await listFor(token);
      assert.equal(list.status, 200, list.text);
      assert.ok(list.json.meetings.some((meeting) => meeting.id === created.json.id));
      const detail = await detailFor(token, created.json.id);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.json.meeting.title, meetingBody.title);
      assert.equal(detail.json.meeting.agenda, meetingBody.agenda);
      assert.equal(detail.json.meeting.invitationMode, 'auto_accept');
    }
    for (const [label, token] of [
      ['同部门未受邀员工', org.aEmployee.workerToken],
      ['同部门未受邀经理', org.bManager.workerToken],
      ['跨公司未受邀员工', org.bOther.workerToken],
      ['待聘成员', org.pending.workerToken],
    ]) {
      const list = await listFor(token);
      assert.equal(list.status, 200, `${label}: ${list.text}`);
      assert.ok(!list.json.meetings.some((meeting) => meeting.id === created.json.id), label);
      assert.ok(!list.text.includes(meetingBody.title), `${label} must not see the meeting title; response=${list.text.slice(0, 600)}`);
      assert.ok(!list.text.includes(meetingBody.agenda), `${label} must not see the agenda`);
      assert.equal((await detailFor(token, created.json.id)).status, 404);
    }
    const ownerList = await listFor(ADMIN);
    assert.ok(ownerList.json.meetings.some((meeting) => meeting.id === created.json.id));
    const bManagerView = await app.client('GET', '/api/office/worker/manager', { token: org.bManager.workerToken });
    assert.equal(bManagerView.status, 200);
    assert.ok(!bManagerView.json.meetings.some((meeting) => meeting.id === created.json.id));
    assert.ok(!bManagerView.text.includes(meetingBody.title));
    assert.equal((await app.client('POST', '/api/campus/org/jobs', {
      token: org.chair.workerToken,
      body: {
        departmentId: org.b1.id, targetMemberId: org.bEmployee.memberId,
        title: '普通跨公司派单', prompt: '不应允许', requestId: 'cross-dispatch',
      },
    })).status, 403);

    // Drive the real meeting turns through worker HTTP routes; each speaker runs
    // in their own department, and text only appears after a real completion.
    const device = (member) => `http-device-${member.memberId}`;
    const runTurn = async (member, expectedDepartmentId, text) => {
      app.scheduler.sweep();
      const heartbeat = await app.client('POST', '/api/office/worker/heartbeat', {
        token: member.workerToken, body: { instanceId: device(member), presence: 'ready' },
      });
      assert.equal(heartbeat.status, 200, heartbeat.text);
      const claimed = await app.client('POST', '/api/office/worker/claim', {
        token: member.workerToken, body: { instanceId: device(member) },
      });
      assert.equal(claimed.status, 200, claimed.text);
      assert.ok(claimed.json.job, 'expected a real meeting turn job');
      assert.equal(claimed.json.job.departmentId, expectedDepartmentId);
      const lease = {
        leaseId: claimed.json.job.leaseId,
        leaseVersion: claimed.json.job.leaseVersion,
        instanceId: device(member),
      };
      assert.equal((await app.client('POST', `/api/office/worker/jobs/${claimed.json.job.id}/start`, {
        token: member.workerToken, body: lease,
      })).status, 200);
      assert.equal((await app.client('POST', `/api/office/worker/jobs/${claimed.json.job.id}/complete`, {
        token: member.workerToken, body: { ...lease, state: 'succeeded', result: text },
      })).status, 200);
    };
    const expectedTurns = [
      [org.chair, org.a1.id, '开场：确认真实议题与议程'],
      [org.bEmployee, org.b1.id, '乙品牌汇报：合成排期已确认'],
      [org.dEmployee, org.d1.id, '直属汇报：合成素材就绪'],
      [org.bEmployee, org.b1.id, '乙品牌讨论：需要直属补充二次剪辑'],
      [org.dEmployee, org.d1.id, '直属讨论：今天下午可交付'],
      [org.chair, org.a1.id, '纪要：确认排期，直属今天下午交付二次剪辑'],
    ];
    await runTurn(...expectedTurns[0]);
    // The office scheduler's background tick may legally create the next
    // turn's internal job (waiting -> queued) before this read. Advance the
    // scheduler explicitly so the assertion is deterministic; the next turn
    // must still have no speech and must be queued, not running or finished.
    app.scheduler.sweep();
    const afterOpening = await detailFor(org.bEmployee.workerToken, created.json.id);
    assert.equal(afterOpening.status, 200);
    assert.equal(afterOpening.json.meeting.turns[0].text, expectedTurns[0][2]);
    const nextTurn = afterOpening.json.meeting.turns[1];
    assert.equal(nextTurn.text, '', 'no fake speech before real completion');
    assert.equal(nextTurn.state, 'queued');
    assert.ok(nextTurn.jobId, 'next turn has a queued internal job');
    for (const turn of expectedTurns.slice(1)) await runTurn(...turn);
    app.scheduler.sweep();
    const finished = await detailFor(org.bEmployee.workerToken, created.json.id);
    assert.equal(finished.status, 200, finished.text);
    assert.equal(finished.json.meeting.state, 'finished');
    assert.deepEqual(finished.json.meeting.turns.map((turn) => turn.text), expectedTurns.map((turn) => turn[2]));
    assert.equal(finished.json.meeting.turns.at(-1).phase, 'minutes');
    assert.deepEqual(finished.json.meeting.turns.map((turn) => turn.departmentId), [
      org.a1.id, org.b1.id, org.d1.id, org.b1.id, org.d1.id, org.a1.id,
    ]);
    assert.ok(finished.json.meeting.turns.every((turn) => turn.jobId));
    assert.ok((await detailFor(org.dEmployee.workerToken, created.json.id)).json.meeting.turns.at(-1).text.includes('纪要'));
    assert.equal((await detailFor(org.bOther.workerToken, created.json.id)).status, 404);
    assert.ok(!(await listFor(org.bOther.workerToken)).text.includes('纪要：确认排期'));

    // Finished meeting frees shared-a; a new meeting can use it.
    rooms = await app.client('GET', '/api/campus/org/meeting-rooms');
    assert.equal(rooms.json.rooms.find((room) => room.id === 'shared-a').occupied, false);
    assert.equal(rooms.json.rooms.find((room) => room.id === 'shared-a').activeMeetingCount, 0);
    const reused = await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken,
      body: { ...meetingBody, requestId: 'shared-a-after-finish' },
    });
    assert.equal(reused.status, 200, reused.text);
    assert.equal((await app.client('POST', `/api/campus/org/meetings/${reused.json.id}/cancel`, {
      token: ADMIN, body: {},
    })).status, 200);

    // Legacy department meeting stays no-room and keeps explicit invite visibility.
    const legacy = await app.client('POST', '/api/campus/org/meetings', {
      token: org.bManager.workerToken,
      body: {
        departmentId: org.b1.id, chairId: org.bManager.memberId,
        participantIds: [org.bOther.memberId],
        title: '部门内部例会（合成）', agenda: '沿用旧部门内流程', requestId: 'legacy-department',
      },
    });
    assert.equal(legacy.status, 200, legacy.text);
    assert.equal(legacy.json.scope, 'department');
    assert.equal(legacy.json.roomId, null);
    const legacyView = await detailFor(org.bOther.workerToken, legacy.json.id);
    assert.equal(legacyView.status, 200);
    assert.equal(legacyView.json.meeting.roomId, null);
    assert.equal((await detailFor(org.bEmployee.workerToken, legacy.json.id)).status, 404);
    const bOtherList = await listFor(org.bOther.workerToken);
    const normalizedList = core.normalizeMeetingList(bOtherList.json);
    assert.ok(core.otherMeetings(normalizedList, 'shared-a').some((meeting) => meeting.id === legacy.json.id));
    const stillAvailable = await app.client('GET', '/api/campus/org/meeting-rooms');
    assert.equal(stillAvailable.json.rooms.find((room) => room.id === 'shared-a').occupied, false);
  } finally {
    await app.close();
  }
});

test('static entry assets and page contract keep room paths, demo labels and authorization boundaries', () => {
  const files = [
    'campus-meeting-room.html', 'campus-meeting-room.js', 'campus-meeting-room.css',
    'src/meeting-room-core.js', 'src/meeting-room-scene.js',
  ];
  for (const relative of files) {
    const file = path.join(frontendDir, relative);
    assert.equal(fs.existsSync(file), true, `${relative} should exist`);
    assert.ok(fs.statSync(file).size > 0, `${relative} should be non-empty`);
  }
  assert.equal(fs.existsSync(path.join(projectRoot, 'public/vendor/office-three.js')), true);
  const html = fs.readFileSync(path.join(frontendDir, 'campus-meeting-room.html'), 'utf8');
  for (const marker of [
    'id="selection-view"', 'id="invalid-view"', 'id="room-view"', 'id="meeting-canvas"',
    'id="scene-fallback"', 'id="token-form"', 'id="host-form"', 'id="meeting-detail"',
    'id="member-token"', 'id="host-participants"', 'id="create-meeting"',
    '邀请自动接受（暂无意愿/批准界面）', '3D 演示场景', 'Worker Token',
    '/campus-meeting-room.html?room=shared-a', '/campus-meeting-room.html?room=shared-b',
    'src="/campus-meeting-room.js"', 'href="/campus-meeting-room.css"',
  ]) {
    assert.ok(html.includes(marker), `HTML should include ${marker}`);
  }
  const js = fs.readFileSync(path.join(frontendDir, 'campus-meeting-room.js'), 'utf8');
  assert.match(js, /from '\.\/src\/meeting-room-core\.js'/);
  assert.match(js, /import\('\.\/src\/meeting-room-scene\.js'\)/);
  assert.doesNotMatch(js, /\/api\/office\/snapshot|\/api\/campus\/admin\/|campusAdmin|adminToken/);
  assert.doesNotMatch(js, /localStorage/);
  assert.match(js, /sessionStorage/);
  assert.match(js, /Authorization/);
  assert.match(js, /\/api\/campus\/org\/meetings/);
  assert.match(js, /\/api\/office\/worker\/self/);
  assert.match(js, /\/api\/campus\/org\/departments\//);
  assert.match(js, /邀请自动接受/);
  assert.match(js, /不会自动播放模拟发言|不会伪造发言/);
  const coreSource = fs.readFileSync(path.join(frontendDir, 'src/meeting-room-core.js'), 'utf8');
  assert.match(coreSource, /MEETING_ROOM_PATH = '\/campus-meeting-room\.html'/);
  assert.match(coreSource, /invitationModeLabel/);
  assert.match(coreSource, /邀请自动接受（暂无意愿\/批准界面）/);
  const sceneSource = fs.readFileSync(path.join(frontendDir, 'src/meeting-room-scene.js'), 'utf8');
  assert.match(sceneSource, /from '\/vendor\/office-three\.js'/);
  assert.match(sceneSource, /export const SEAT_LAYOUT = Object\.freeze\(\[/);
  assert.equal((sceneSource.match(/host: true/g) || []).length, 1, 'exactly one host seat');
  assert.equal((sceneSource.match(/host: false/g) || []).length, 4, 'exactly four participant seats');
  assert.match(sceneSource, /3D 演示场景/);
  assert.match(sceneSource, /非真实监控画面/);
  assert.match(sceneSource, /currentMeeting/);
  assert.match(sceneSource, /setMeeting\(meeting\)/);
  assert.doesNotMatch(sceneSource, /fetch\(|XMLHttpRequest|WebSocket/);
  const css = fs.readFileSync(path.join(frontendDir, 'campus-meeting-room.css'), 'utf8');
  assert.match(css, /\.mr-seat-label/);
  assert.match(css, /\.mr-fallback/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /@media \(max-width: 720px\)/);
});
