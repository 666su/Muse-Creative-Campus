import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OfficeScheduler } from '../src/office-scheduler.js';
import { setVaultKeyFile } from '../src/vault.js';

function fixture(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-cross-org-meeting-'));
  const keyFile = path.join(base, 'key');
  setVaultKeyFile(keyFile);
  const file = path.join(base, 'office.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON');
  const office = new OfficeScheduler(db, { clock: () => 100000 });
  try { return fn({ office, db, file }); }
  finally { db.close(); fs.rmSync(base, { recursive: true, force: true }); }
}

function seedOrg(office) {
  const companyA = office.addCompany({ name: '演示品牌甲（占位）' });
  const companyB = office.addCompany({ name: '演示品牌乙（占位）' });
  const a1 = office.addDepartment({ name: '内容运营部', companyId: companyA.id });
  const a2 = office.addDepartment({ name: '品牌运营部', companyId: companyA.id });
  const b1 = office.addDepartment({ name: '内容运营部', companyId: companyB.id });
  const d1 = office.addDepartment({ name: '短视频切片' });
  const member = (departmentId, name, role = 'employee', providerId = 'muse') => office.addMember({
    departmentId, name, role, providerId, accountUuid: randomUUID(),
  });
  const chair = member(a1.id, '甲主持经理', 'manager');
  const aCompanyManager = member(a1.id, '甲公司经理', 'manager');
  const aOther = member(a1.id, '甲其他员工');
  const bManager = member(b1.id, '乙部门负责人', 'manager');
  const bEmployee = member(b1.id, '乙员工');
  const bOther = member(b1.id, '乙未受邀员工');
  const dHead = member(d1.id, '直属负责人', 'manager');
  const dEmployee = member(d1.id, '直属员工');
  const hark = member(b1.id, 'Hark 绑定成员', 'employee', 'hark');
  const pending = office.registerTalentMember({
    name: '待聘 Muse', providerId: 'muse', accountUuid: randomUUID(), role: 'employee',
  });
  office.setCompanyManager(companyA.id, aCompanyManager.id);
  return {
    companyA, companyB, a1, a2, b1, d1, chair, aCompanyManager, aOther,
    bManager, bEmployee, bOther, dHead, dEmployee, hark, pending,
  };
}

function leaseFor(job, device) {
  return { leaseId: job.leaseId, leaseVersion: job.leaseVersion, instanceId: device };
}

test('cross-organization meeting: explicit invite, rooms, visibility and per-speaker department flow', () => fixture(({ office, db }) => {
  const org = seedOrg(office);
  const device = member => 'device-' + member.id;
  const ready = member => office.heartbeat(member.id, { instanceId: device(member), presence: 'ready' });
  const meetingBody = {
    scope: 'cross_org',
    roomId: 'shared-a',
    chairId: org.chair.id,
    participantIds: [org.bEmployee.id, org.dEmployee.id],
    title: '跨组织内容协作会',
    agenda: '确认跨公司排期与直属团队配合',
    requestId: 'cross-org-meeting-1',
  };

  // Explicit room and invitation validation.
  assert.throws(() => office.createMeeting(org.chair.id, { ...meetingBody, roomId: undefined }), /requires roomId/);
  assert.throws(() => office.createMeeting(org.chair.id, { ...meetingBody, roomId: 'room-unknown' }), /unknown meeting room/);
  assert.throws(() => office.createMeeting(org.aOther.id, meetingBody), /owner or the meeting chair/);
  assert.throws(() => office.createMeeting(org.bManager.id, meetingBody), /owner or the meeting chair/);
  assert.throws(() => office.createMeeting(org.chair.id, {
    ...meetingBody, participantIds: [org.pending.id],
  }), /talent pool members cannot be invited/);
  assert.throws(() => office.createMeeting(org.chair.id, {
    ...meetingBody, participantIds: [org.hark.id],
  }), /no cloud execution path/);

  const created = office.createMeeting(org.chair.id, meetingBody);
  assert.equal(created.state, 'active');
  assert.equal(created.scope, 'cross_org');
  assert.equal(created.roomId, 'shared-a');
  const retry = office.createMeeting(org.chair.id, meetingBody);
  assert.equal(retry.id, created.id);
  assert.equal(retry.repeated, true);
  assert.throws(() => office.createMeeting(org.chair.id, { ...meetingBody, agenda: '改过的议程' }), /already used/);

  // Two logical shared rooms: occupied room is refused, the other room works.
  assert.throws(() => office.createMeeting(org.dHead.id, {
    ...meetingBody, chairId: org.dHead.id, participantIds: [org.aOther.id], requestId: 'room-conflict',
  }), /already occupied/);
  const roomB = office.createMeeting(org.dHead.id, {
    ...meetingBody, roomId: 'shared-b', chairId: org.dHead.id,
    participantIds: [org.aOther.id], requestId: 'cross-org-room-b',
  });
  assert.equal(roomB.roomId, 'shared-b');
  assert.equal(office.cancelMeeting('owner', roomB.id).state, 'interrupted');

  // Only the owner or the chair can cancel.
  assert.throws(() => office.cancelMeeting(org.chair.id, created.id), /only the owner/);

  // Visibility is explicit: owner + chair + invitees only; pending and uninvited
  // employees/managers do not see the meeting.
  const ownerView = office.meetingFor('owner', created.id);
  assert.equal(ownerView.id, created.id);
  assert.equal(ownerView.scope, 'cross_org');
  assert.equal(ownerView.roomId, 'shared-a');
  assert.deepEqual(ownerView.participants.map(p => [p.memberId, p.role]).sort(), [
    [org.bEmployee.id, 'invitee'], [org.chair.id, 'chair'], [org.dEmployee.id, 'invitee'],
  ].sort());
  assert.ok(office.meetingFor(org.chair.id, created.id));
  assert.ok(office.meetingFor(org.bEmployee.id, created.id));
  assert.ok(office.meetingFor(org.dEmployee.id, created.id));
  assert.equal(office.meetingFor(org.aOther.id, created.id), null);
  assert.equal(office.meetingFor(org.bManager.id, created.id), null);
  assert.equal(office.meetingFor(org.bOther.id, created.id), null);
  assert.equal(office.meetingFor(org.pending.id, created.id), null);
  assert.deepEqual(office.meetingsFor(org.pending.id), []);
  assert.ok(!office.meetingsFor(org.bManager.id).some(meeting => meeting.id === created.id));
  const memberViewJson = JSON.stringify(office.meetingFor(org.bEmployee.id, created.id));
  assert.ok(!memberViewJson.includes(org.bEmployee.accountUuid));
  assert.ok(!memberViewJson.includes(org.bEmployee.workerToken));

  // A department meeting keeps the old scope/room behavior and explicit invite visibility.
  const legacy = office.createMeeting(org.bManager.id, {
    departmentId: org.b1.id,
    chairId: org.bManager.id,
    participantIds: [org.bOther.id],
    title: '部门内部例会',
    agenda: '沿用同部门旧流程',
    requestId: 'legacy-department-meeting',
  });
  const legacyView = office.meetingFor('owner', legacy.id);
  assert.equal(legacyView.scope, 'department');
  assert.equal(legacyView.roomId, null);
  assert.ok(office.meetingFor(org.bManager.id, legacy.id));
  assert.ok(office.meetingFor(org.bOther.id, legacy.id));
  assert.equal(office.meetingFor(org.bEmployee.id, legacy.id), null);
  assert.equal(office.meetingFor(org.pending.id, legacy.id), null);

  // Run the full cross-org meeting turn by turn. Each speaker's meeting-turn job
  // lands in that speaker's own department, never in a single host department.
  const results = [];
  const runTurn = (speaker, expectedDepartmentId, text) => {
    office.sweep();
    ready(speaker);
    const job = office.claim(speaker.id, { instanceId: device(speaker) }).job;
    assert.ok(job, `expected a turn for ${speaker.name}`);
    assert.equal(job.departmentId, expectedDepartmentId);
    office.transition(speaker.id, job.id, leaseFor(job, device(speaker)), 'start');
    office.transition(speaker.id, job.id, {
      ...leaseFor(job, device(speaker)), state: 'succeeded', result: text,
    }, 'complete');
    results.push(text);
    return job;
  };

  runTurn(org.chair, org.a1.id, '开场：确认跨组织目标');
  office.sweep();
  ready(org.bOther);
  assert.equal(office.claim(org.bOther.id, { instanceId: device(org.bOther) }).job, null, 'non-invited colleague cannot claim');
  const queuedTurn = db.prepare(
    'SELECT job_id FROM office_meeting_turns WHERE meeting_id=? AND position=1',
  ).get(created.id);
  assert.ok(queuedTurn?.job_id);
  assert.throws(() => office.cancelQueued(org.bManager.id, queuedTurn.job_id), /meeting turn tasks/);
  const bManagerView = office.managerSnapshot(org.bManager.id);
  assert.ok(!JSON.stringify(bManagerView).includes('跨组织内容协作会'));
  assert.ok(!JSON.stringify(bManagerView).includes('成员汇报'));
  assert.ok(!bManagerView.meetings.some(meeting => meeting.id === created.id));
  assert.ok(!bManagerView.jobs.some(job => /成员汇报|跨组织内容协作会/.test(`${job.title}`)));
  runTurn(org.bEmployee, org.b1.id, '乙品牌汇报：排期已确认');
  runTurn(org.dEmployee, org.d1.id, '直属汇报：切片素材就绪');
  runTurn(org.bEmployee, org.b1.id, '乙品牌讨论：需要直属补充二次剪辑');
  runTurn(org.dEmployee, org.d1.id, '直属讨论：今天下午可交付');
  runTurn(org.chair, org.a1.id, '纪要：乙品牌确认排期，直属今天下午交付二次剪辑');

  office.sweep();
  const finished = office.meetingFor(org.bEmployee.id, created.id);
  assert.equal(finished.state, 'finished');
  assert.deepEqual(finished.turns.map(turn => turn.text), results);
  assert.equal(finished.turns.at(-1).phase, 'minutes');
  assert.ok(finished.turns.every(turn => turn.jobId));
  assert.deepEqual(finished.turns.map(turn => turn.departmentId), [
    org.a1.id, org.b1.id, org.d1.id, org.b1.id, org.d1.id, org.a1.id,
  ]);
  assert.ok(office.meetingFor(org.dEmployee.id, created.id));
  assert.equal(office.meetingFor(org.aOther.id, created.id), null);
  assert.equal(office.meetingFor(org.bOther.id, created.id), null);
  assert.equal(office.meetingFor(org.pending.id, created.id), null);
  assert.ok(office.meetingFor('owner', created.id).turns.every(turn => turn.text));
  const bManagerAfter = office.managerSnapshot(org.bManager.id);
  assert.ok(!JSON.stringify(bManagerAfter).includes('乙品牌汇报'));
  assert.ok(!JSON.stringify(bManagerAfter).includes('纪要'));
  assert.ok(!bManagerAfter.jobs.some(job => finished.turns.some(turn => turn.jobId === job.id)));

  // A meeting never becomes a general cross-department dispatch channel.
  assert.throws(() => office.submit(org.chair.id, {
    departmentId: org.b1.id, targetMemberId: org.bEmployee.id,
    title: '普通跨公司派单', prompt: '不应允许', requestId: randomUUID(),
  }), /permission/);
  assert.throws(() => office.submit(org.chair.id, {
    departmentId: org.d1.id, targetMemberId: org.dEmployee.id,
    title: '普通跨直属派单', prompt: '不应允许', requestId: randomUUID(),
  }), /permission/);

  // Pending Muse stays unable to claim tasks after the cross-org meeting.
  ready(org.pending);
  assert.equal(office.claim(org.pending.id, { instanceId: device(org.pending) }).job, null);

  // managerSnapshot includes only meetings the manager participates in.
  assert.ok(office.managerSnapshot(org.bManager.id).meetings.some(meeting => meeting.id === legacy.id));
  assert.ok(!office.managerSnapshot(org.bManager.id).meetings.some(meeting => meeting.id === created.id));
  assert.ok(office.managerSnapshot(org.chair.id).meetings.some(meeting => meeting.id === created.id));
  assert.ok(db.prepare('PRAGMA foreign_key_check').all().length === 0);
}));

test('a cross-org turn queued in a borrowed department is not stuck after the loan returns', () => fixture(({ office, db }) => {
  const org = seedOrg(office);
  const borrowedDepartment = org.a2;
  const device = member => 'loan-device-' + member.id;
  const ready = member => office.heartbeat(member.id, { instanceId: device(member), presence: 'ready' });
  ready(org.bEmployee);
  const transfer = office.requestTransfer('owner', {
    memberId: org.bEmployee.id, destinationId: borrowedDepartment.id, durationMinutes: 30,
  });
  office.decideTransfer('owner', transfer.id, { decision: 'approve' });
  assert.equal(office.effectiveDepartment(office.member(org.bEmployee.id)), borrowedDepartment.id);

  const created = office.createMeeting(org.chair.id, {
    scope: 'cross_org', roomId: 'shared-b', chairId: org.chair.id,
    participantIds: [org.bEmployee.id],
    title: '借调期跨组织会议', agenda: '验证旧部门排队发言不会永久挂起',
    requestId: 'loan-cross-meeting',
  });
  const completeTurn = (member, expectedDepartmentId, text) => {
    office.sweep();
    ready(member);
    const job = office.claim(member.id, { instanceId: device(member) }).job;
    assert.ok(job, `expected a turn for ${member.name}`);
    assert.equal(job.departmentId, expectedDepartmentId);
    office.transition(member.id, job.id, leaseFor(job, device(member)), 'start');
    office.transition(member.id, job.id, {
      ...leaseFor(job, device(member)), state: 'succeeded', result: text,
    }, 'complete');
    return job;
  };

  completeTurn(org.chair, org.a1.id, '开场：借调期开始');
  office.sweep();
  const queued = db.prepare(
    'SELECT job_id FROM office_meeting_turns WHERE meeting_id=? AND position=1',
  ).get(created.id);
  assert.ok(queued?.job_id);
  const queuedJob = db.prepare('SELECT department_id, state FROM office_jobs WHERE id=?').get(queued.job_id);
  assert.equal(queuedJob.department_id, borrowedDepartment.id);
  assert.equal(queuedJob.state, 'queued');

  // Returning the loan changes the speaker's effective department while the
  // turn job is still queued in the borrowed department.
  office.decideTransfer('owner', transfer.id, { decision: 'return' });
  assert.equal(office.effectiveDepartment(office.member(org.bEmployee.id)), org.b1.id);
  office.sweep();
  assert.equal(office.meetingFor(org.bEmployee.id, created.id).state, 'active');
  ready(org.bEmployee);
  const claimed = office.claim(org.bEmployee.id, { instanceId: device(org.bEmployee) }).job;
  assert.ok(claimed, 'the explicitly invited speaker can still claim the queued turn');
  assert.equal(claimed.id, queued.job_id);
  assert.equal(claimed.departmentId, borrowedDepartment.id);
  office.transition(org.bEmployee.id, claimed.id, leaseFor(claimed, device(org.bEmployee)), 'start');
  office.transition(org.bEmployee.id, claimed.id, {
    ...leaseFor(claimed, device(org.bEmployee)), state: 'succeeded', result: '借调前排队发言',
  }, 'complete');

  // The next turn is submitted to the speaker's current (home) department.
  completeTurn(org.bEmployee, org.b1.id, '回到本部门后的讨论');
  completeTurn(org.chair, org.a1.id, '纪要：借调变化后仍完成会议');
  office.sweep();
  const finished = office.meetingFor(org.chair.id, created.id);
  assert.equal(finished.state, 'finished');
  assert.deepEqual(finished.turns.map(turn => turn.departmentId), [
    org.a1.id, borrowedDepartment.id, org.b1.id, org.a1.id,
  ]);
}));

test('legacy meetings migrate to department scope with backfilled participants', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-meeting-legacy-'));
  const keyFile = path.join(base, 'key');
  setVaultKeyFile(keyFile);
  const file = path.join(base, 'office.db');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys=ON');
    db.exec(`CREATE TABLE office_departments (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
      max_open_tasks INTEGER NOT NULL CHECK(max_open_tasks BETWEEN 1 AND 100)
    )`);
    db.exec(`CREATE TABLE office_members (
      id TEXT PRIMARY KEY, muse_uuid TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      home_department TEXT NOT NULL REFERENCES office_departments(id),
      role TEXT NOT NULL CHECK(role IN ('manager','employee')),
      token_hash TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1,
      presence TEXT NOT NULL DEFAULT 'offline' CHECK(presence IN ('ready','busy','offline')),
      last_seen INTEGER, instance_id TEXT
    )`);
    db.exec(`CREATE TABLE office_meetings (
      id TEXT PRIMARY KEY, department_id TEXT NOT NULL REFERENCES office_departments(id),
      chair_id TEXT NOT NULL REFERENCES office_members(id), requester TEXT NOT NULL,
      request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, title TEXT NOT NULL, agenda TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('active','finished','interrupted')),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE(requester, request_id)
    )`);
    db.exec(`CREATE TABLE office_meeting_turns (
      meeting_id TEXT NOT NULL REFERENCES office_meetings(id),
      position INTEGER NOT NULL, member_id TEXT NOT NULL REFERENCES office_members(id),
      phase TEXT NOT NULL CHECK (phase IN ('opening','report','discussion','minutes')),
      job_id TEXT UNIQUE,
      PRIMARY KEY(meeting_id, position)
    )`);
    db.prepare('INSERT INTO office_departments(id,name,max_open_tasks) VALUES(?,?,?)').run('legacy-dept', '旧部门', 20);
    db.prepare('INSERT INTO office_members(id,muse_uuid,name,home_department,role,token_hash) VALUES(?,?,?,?,?,?)')
      .run('legacy-chair', randomUUID(), '旧主持', 'legacy-dept', 'manager', 'a'.repeat(64));
    db.prepare('INSERT INTO office_members(id,muse_uuid,name,home_department,role,token_hash) VALUES(?,?,?,?,?,?)')
      .run('legacy-invitee', randomUUID(), '旧参会', 'legacy-dept', 'employee', 'b'.repeat(64));
    db.prepare('INSERT INTO office_members(id,muse_uuid,name,home_department,role,token_hash) VALUES(?,?,?,?,?,?)')
      .run('legacy-outsider', randomUUID(), '旧未受邀', 'legacy-dept', 'employee', 'c'.repeat(64));
    db.prepare(`INSERT INTO office_meetings
      (id,department_id,chair_id,requester,request_id,fingerprint,title,agenda,state,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      'legacy-meeting', 'legacy-dept', 'legacy-chair', 'owner', 'legacy-request', 'legacy-fingerprint',
      '旧会议', '旧议程', 'finished', 1000, 2000,
    );
    db.prepare('INSERT INTO office_meeting_turns(meeting_id,position,member_id,phase) VALUES(?,?,?,?)')
      .run('legacy-meeting', 0, 'legacy-chair', 'opening');
    db.prepare('INSERT INTO office_meeting_turns(meeting_id,position,member_id,phase) VALUES(?,?,?,?)')
      .run('legacy-meeting', 1, 'legacy-invitee', 'report');
    db.prepare('INSERT INTO office_meeting_turns(meeting_id,position,member_id,phase) VALUES(?,?,?,?)')
      .run('legacy-meeting', 2, 'legacy-chair', 'minutes');
    db.close();

    const reopened = new DatabaseSync(file);
    reopened.exec('PRAGMA foreign_keys=ON');
    const office = new OfficeScheduler(reopened, { clock: () => 100000 });
    try {
      const columns = reopened.prepare('PRAGMA table_info(office_meetings)').all().map(column => column.name);
      assert.ok(columns.includes('scope') && columns.includes('room_id'));
      const participants = reopened.prepare('SELECT member_id, role, department_id FROM office_meeting_participants WHERE meeting_id=? ORDER BY member_id').all('legacy-meeting')
        .map(row => ({ member_id: row.member_id, role: row.role, department_id: row.department_id }));
      assert.deepEqual(participants, [
        { member_id: 'legacy-chair', role: 'chair', department_id: 'legacy-dept' },
        { member_id: 'legacy-invitee', role: 'invitee', department_id: 'legacy-dept' },
      ]);
      const ownerView = office.meetingFor('owner', 'legacy-meeting');
      assert.equal(ownerView.scope, 'department');
      assert.equal(ownerView.roomId, null);
      assert.equal(ownerView.title, '旧会议');
      assert.ok(office.meetingFor('legacy-chair', 'legacy-meeting'));
      assert.ok(office.meetingFor('legacy-invitee', 'legacy-meeting'));
      assert.equal(office.meetingFor('legacy-outsider', 'legacy-meeting'), null);
      assert.ok(office.meetingsFor('legacy-invitee').some(meeting => meeting.id === 'legacy-meeting'));
      assert.ok(!office.meetingsFor('legacy-outsider').some(meeting => meeting.id === 'legacy-meeting'));
      assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
    } finally {
      reopened.close();
    }
  } finally {
    try { db.close(); } catch { /* ignore */ }
    fs.rmSync(base, { recursive: true, force: true });
  }
});
