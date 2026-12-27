import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OfficeScheduler } from '../src/office-scheduler.js';
import { setVaultKeyFile } from '../src/vault.js';

const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-org-test-'));
  setVaultKeyFile(path.join(base, 'key'));
  const file = path.join(base, 'office.db');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON');
  const office = new OfficeScheduler(db, { clock: () => 100000 });
  try { return fn({ office, db }); }
  finally { db.close(); fs.rmSync(base, { recursive: true, force: true }); }
}

test('legacy office department UNIQUE is rebuilt without losing ids, members or tokens', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-org-migrate-'));
  setVaultKeyFile(path.join(base, 'key'));
  const file = path.join(base, 'office.db');
  const db = new DatabaseSync(file);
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
  const legacyToken = 'a'.repeat(64);
  const legacyDepartmentId = 'legacy-department';
  const legacyMemberId = 'legacy-member';
  db.prepare("INSERT INTO office_departments(id,name,max_open_tasks) VALUES(?,?,?)").run(legacyDepartmentId, '运营部', 20);
  db.prepare('INSERT INTO office_members(id,muse_uuid,name,home_department,role,token_hash) VALUES(?,?,?,?,?,?)')
    .run(legacyMemberId, randomUUID(), '旧成员', legacyDepartmentId, 'employee', digest(legacyToken));
  db.close();

  const reopened = new DatabaseSync(file);
  reopened.exec('PRAGMA foreign_keys=ON');
  const office = new OfficeScheduler(reopened);
  try {
    assert.equal(office.authenticate('Bearer ' + legacyToken), legacyMemberId);
    assert.equal(office.snapshot().departments.find(d => d.id === legacyDepartmentId).companyId, null);
    const company = office.addCompany({ name: '星图品牌公司' });
    const sameName = office.addDepartment({ name: '运营部', companyId: company.id });
    assert.equal(sameName.name, '运营部');
    assert.equal(sameName.companyId, company.id);
    assert.throws(() => office.addDepartment({ name: '运营部', companyId: company.id }), /already exists/);
    const costs = reopened.prepare('PRAGMA foreign_key_check').all();
    assert.deepEqual(costs, []);
    assert.equal(reopened.prepare('SELECT home_department FROM office_members WHERE id=?').get(legacyMemberId).home_department, legacyDepartmentId);
    const metadata = reopened.prepare('PRAGMA table_info(office_departments)').all().map(column => column.name);
    assert.ok(metadata.includes('company_id') && metadata.includes('kind'));
  } finally {
    reopened.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('companies scope department names and changing ownership requires explicit null for direct', () => fixture(({ office, db }) => {
  const a = office.addCompany({ name: '子公司甲' });
  const b = office.addCompany({ name: '子公司乙' });
  const aOps = office.addDepartment({ name: '运营部', companyId: a.id });
  const bOps = office.addDepartment({ name: '运营部', companyId: b.id });
  const direct = office.addDepartment({ name: '集团短视频运营' });
  assert.equal(aOps.companyId, a.id);
  assert.equal(direct.companyId, null);
  assert.throws(() => office.addDepartment({ name: '运营部', companyId: a.id }), /already exists/);
  assert.throws(() => office.setDepartmentCompany(bOps.id, {}), /companyId is required/);
  assert.throws(() => office.setDepartmentCompany(bOps.id), /companyId is required/);
  assert.throws(() => office.setDepartmentCompany(bOps.id, { companyId: a.id }), /already exists/);
  const moved = office.setDepartmentCompany(bOps.id, { companyId: null });
  assert.equal(moved.companyId, null);
  assert.throws(() => office.addDepartment({ name: '运营部' }), /already exists/);
  const snapshot = office.snapshot();
  assert.equal(snapshot.companies.length, 2);
  assert.equal(snapshot.departments.find(d => d.id === aOps.id).companyId, a.id);
  assert.equal(snapshot.departments.find(d => d.id === direct.id).companyId, null);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
}));

test('talent pool is isolated from departments and hiring preserves member identity and token', () => fixture(({ office, db }) => {
  const company = office.addCompany({ name: '子公司甲' });
  const target = office.addDepartment({ name: '产品研发', companyId: company.id });
  const other = office.addDepartment({ name: '品牌运营', companyId: company.id });
  const manager = office.addMember({ departmentId: target.id, name: '经理', role: 'manager', museUuid: randomUUID() });
  const applicant = office.registerTalentMember({ name: '待聘 Muse', accountUuid: randomUUID() });
  const managerCandidate = office.registerTalentMember({ name: '待聘经理', accountUuid: randomUUID(), role: 'manager' });
  assert.equal(applicant.inTalentPool, true);
  assert.equal(applicant.departmentId, null);
  const self = office.workerSelf(applicant.id);
  assert.equal(self.inTalentPool, true);
  assert.equal(self.departmentId, null);
  assert.throws(() => office.manager(managerCandidate.id), /department permission denied/);
  office.heartbeat(applicant.id, { instanceId: 'talent-device', presence: 'ready' });
  assert.equal(office.claim(applicant.id, { instanceId: 'talent-device' }).job, null);
  const state = office.snapshot();
  assert.ok(state.talentPool.some(member => member.id === applicant.id));
  assert.ok(!state.members.some(member => member.id === applicant.id));
  assert.ok(!JSON.stringify(state).includes(applicant.workerToken));
  const managerView = office.managerSnapshot(manager.id);
  const advertised = managerView.talentPool.find(member => member.id === applicant.id);
  assert.ok(advertised);
  assert.deepEqual(Object.keys(advertised).sort(), ['id', 'name', 'providerId', 'role', 'status']);
  assert.ok(!('lastSeen' in advertised) && !('accountUuid' in advertised) && !('museUuid' in advertised));

  // Manager may hire into its own department only.
  assert.throws(() => office.hireMember(manager.id, applicant.id, other.id), /permission/);
  const hired = office.hireMember(manager.id, applicant.id, target.id);
  assert.equal(hired.departmentId, target.id);
  assert.equal(office.workerSelf(applicant.id).id, applicant.id);
  assert.equal(office.workerSelf(applicant.id).departmentId, target.id);
  assert.ok(!office.snapshot().talentPool.some(member => member.id === applicant.id));

  // A second concurrent hire is refused because the conditional update sees one row.
  const secondApplicant = office.registerTalentMember({ name: '待聘 Muse 二', accountUuid: randomUUID() });
  const results = [];
  for (const departmentId of [target.id, other.id]) {
    try { results.push({ ok: true, value: office.hireMember('owner', secondApplicant.id, departmentId) }); }
    catch (error) { results.push({ ok: false, error }); }
  }
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.match(results.find(result => !result.ok).error.message, /not in the talent pool/);

  // Disabled accounts stay in the pool and cannot be hired.
  const disabled = office.registerTalentMember({ name: '停用待聘', accountUuid: randomUUID() });
  office.setMemberEnabled(disabled.id, false);
  assert.throws(() => office.hireMember('owner', disabled.id, target.id), /disabled/);

  // Returning to the pool is refused while work, a transfer or a meeting is active.
  const job = office.submit('owner', { departmentId: target.id, targetMemberId: applicant.id, title: '任务', prompt: '合成测试', requestId: randomUUID() });
  assert.throws(() => office.returnMemberToTalentPool('owner', applicant.id), /unfinished tasks/);
  office.cancelQueued('owner', job.id);
  const transfer = office.requestTransfer('owner', { memberId: applicant.id, destinationId: other.id, durationMinutes: 30 });
  assert.throws(() => office.returnMemberToTalentPool('owner', applicant.id), /transfer/);
  office.decideTransfer('owner', transfer.id, { decision: 'deny' });
  office.createMeeting('owner', { departmentId: target.id, chairId: manager.id, participantIds: [applicant.id], title: '会议', agenda: '合成会议', requestId: 'meeting-return' });
  assert.throws(() => office.returnMemberToTalentPool('owner', applicant.id), /active meeting/);
  office.cancelMeeting('owner', office.snapshot().meetings[0].id);
  const returned = office.returnMemberToTalentPool('owner', applicant.id);
  assert.equal(returned.inTalentPool, true);
  assert.equal(office.authenticate('Bearer ' + applicant.workerToken), applicant.id);
  assert.equal(office.workerSelf(applicant.id).id, applicant.id);
  assert.equal(office.workerSelf(applicant.id).inTalentPool, true);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
}));
