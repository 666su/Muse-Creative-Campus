import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OfficeScheduler, officeKeyForMemberId } from '../src/office-scheduler.js';
import { directoryMembers, directoryOverview, officeSummary } from '../src/office-directory.js';
import { setVaultKeyFile } from '../src/vault.js';

function fixture(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-directory-test-'));
  const keyFile = path.join(base, 'key');
  setVaultKeyFile(keyFile);
  const file = path.join(base, 'office.db');
  let db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON');
  let office = new OfficeScheduler(db, { clock: () => 100000 });
  const context = {
    get office() { return office; },
    get db() { return db; },
    file,
    keyFile,
    base,
    reopen() {
      db.close();
      db = new DatabaseSync(file);
      db.exec('PRAGMA foreign_keys=ON');
      office = new OfficeScheduler(db, { clock: () => 100000 });
      return office;
    },
  };
  try { return fn(context); }
  finally { try { db.close(); } catch { /* ignore */ } fs.rmSync(base, { recursive: true, force: true }); }
}

async function asyncFixture(fn) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-directory-test-'));
  const keyFile = path.join(base, 'key');
  setVaultKeyFile(keyFile);
  const file = path.join(base, 'office.db');
  let db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON');
  let office = new OfficeScheduler(db, { clock: () => 100000 });
  const context = {
    get office() { return office; },
    get db() { return db; },
    file,
    keyFile,
    base,
    reopen() {
      db.close();
      db = new DatabaseSync(file);
      db.exec('PRAGMA foreign_keys=ON');
      office = new OfficeScheduler(db, { clock: () => 100000 });
      return office;
    },
  };
  try { return await fn(context); }
  finally { try { db.close(); } catch { /* ignore */ } fs.rmSync(base, { recursive: true, force: true }); }
}

function seedOrganization(office) {
  const companyA = office.addCompany({ name: '演示品牌甲（占位）' });
  const companyB = office.addCompany({ name: '演示品牌乙（占位）' });
  const a1 = office.addDepartment({ name: '内容运营部', companyId: companyA.id });
  const a2 = office.addDepartment({ name: '品牌运营部', companyId: companyA.id });
  const b1 = office.addDepartment({ name: '内容运营部', companyId: companyB.id });
  const direct1 = office.addDepartment({ name: '短视频切片' });
  const direct2 = office.addDepartment({ name: '社交平台运营' });
  const aHead = office.addMember({ departmentId: a1.id, name: '甲部门负责人', role: 'manager', museUuid: randomUUID() });
  const aCompanyManager = office.addMember({ departmentId: a1.id, name: '甲公司经理', role: 'manager', museUuid: randomUUID() });
  const a2Head = office.addMember({ departmentId: a2.id, name: '甲二部负责人', role: 'manager', museUuid: randomUUID() });
  const bHead = office.addMember({ departmentId: b1.id, name: '乙部门负责人', role: 'manager', museUuid: randomUUID() });
  const directHead = office.addMember({ departmentId: direct1.id, name: '直属切片负责人', role: 'manager', museUuid: randomUUID() });
  const direct2Head = office.addMember({ departmentId: direct2.id, name: '直属社交负责人', role: 'manager', museUuid: randomUUID() });
  office.setCompanyManager(companyA.id, aCompanyManager.id);
  return {
    companyA, companyB, a1, a2, b1, direct1, direct2,
    aHead, aCompanyManager, a2Head, bHead, directHead, direct2Head,
  };
}

function talent(office, name) {
  return office.registerTalentMember({ name, providerId: 'muse', accountUuid: randomUUID(), role: 'employee' });
}

test('company manager and department head have distinct, verifiable management scopes', () => fixture(({ office }) => {
  const org = seedOrganization(office);
  const headCandidate = talent(office, '待聘甲');
  const companyCandidate = talent(office, '待聘乙');
  const directCandidate = talent(office, '待聘丙');
  const otherCompanyCandidate = talent(office, '待聘丁');

  // Department head: only the home department.
  assert.throws(() => office.hireMember(org.aHead.id, headCandidate.id, org.a2.id), /permission/);
  assert.throws(() => office.hireMember(org.aHead.id, headCandidate.id, org.b1.id), /permission/);
  assert.throws(() => office.hireMember(org.aHead.id, headCandidate.id, org.direct1.id), /permission/);
  assert.equal(office.hireMember(org.aHead.id, headCandidate.id, org.a1.id).departmentId, org.a1.id);

  // Company manager: every department in their own company, never another company/direct.
  assert.throws(() => office.hireMember(org.aCompanyManager.id, companyCandidate.id, org.b1.id), /permission/);
  assert.throws(() => office.hireMember(org.aCompanyManager.id, companyCandidate.id, org.direct1.id), /permission/);
  assert.equal(office.hireMember(org.aCompanyManager.id, companyCandidate.id, org.a2.id).departmentId, org.a2.id);

  // Group-direct head: only the direct department.
  assert.throws(() => office.hireMember(org.directHead.id, directCandidate.id, org.a1.id), /permission/);
  assert.equal(office.hireMember(org.directHead.id, directCandidate.id, org.direct1.id).departmentId, org.direct1.id);
  assert.throws(() => office.hireMember(org.directHead.id, otherCompanyCandidate.id, org.a2.id), /permission/);

  // Cross-organization contact is allowed between managers and is not authority.
  const message = office.sendManagerMessage(org.aHead.id, {
    recipientId: org.bHead.id, content: '跨公司联系：请确认排期', requestId: 'cross-org-message',
  });
  assert.ok(message.id);
  assert.throws(() => office.hireMember(org.aHead.id, otherCompanyCandidate.id, org.b1.id), /permission/);
  const employee = office.addMember({ departmentId: org.a1.id, name: '普通员工', role: 'employee', museUuid: randomUUID() });
  assert.throws(() => office.sendManagerMessage(employee.id, {
    recipientId: org.bHead.id, content: '不应允许', requestId: 'employee-message',
  }), /manager role required/);

  // Company manager scope is visible and does not leak other companies.
  const companyView = office.managerSnapshot(org.aCompanyManager.id);
  assert.deepEqual(companyView.managedDepartmentIds.sort(), [org.a1.id, org.a2.id].sort());
  assert.equal(companyView.companyId, org.companyA.id);
  assert.deepEqual(companyView.departments.map(d => d.id).sort(), [org.a1.id, org.a2.id].sort());
  const headView = office.managerSnapshot(org.aHead.id);
  assert.deepEqual(headView.managedDepartmentIds, [org.a1.id]);
  assert.equal(headView.companyId, null);
  assert.ok(headView.jobs.every(job => job.departmentId === org.a1.id));

  // Existing meeting rule stays department-scoped: no cross-org participant.
  assert.throws(() => office.createMeeting('owner', {
    departmentId: org.a1.id, chairId: org.aHead.id, participantIds: [org.bHead.id],
    title: '跨组织会议', agenda: '尚未接入', requestId: 'cross-org-meeting',
  }), /authorized department/);
  assert.throws(() => office.createMeeting('owner', {
    departmentId: org.a1.id, chairId: org.bHead.id, participantIds: [org.aHead.id],
    title: '跨组织主持', agenda: '尚未接入', requestId: 'cross-org-chair',
  }), /authorized department/);
}));

test('office key is stable across hire, transfer, return and reopen; projections hide account UUIDs', () => fixture(({ office, reopen }) => {
  const company = office.addCompany({ name: '演示品牌甲（占位）' });
  const deptA = office.addDepartment({ name: '内容运营部', companyId: company.id });
  const deptB = office.addDepartment({ name: '品牌运营部', companyId: company.id });
  const manager = office.addMember({ departmentId: deptA.id, name: '部门负责人', role: 'manager', museUuid: randomUUID() });
  const accountUuid = randomUUID();
  const applicant = office.registerTalentMember({ name: '待聘 Muse', providerId: 'muse', accountUuid, role: 'employee' });
  const key = officeKeyForMemberId(applicant.id);
  assert.match(key, /^muse_[0-9a-f]{24}$/);
  assert.equal(officeKeyForMemberId(applicant.id), key);
  assert.notEqual(officeKeyForMemberId(applicant.id), officeKeyForMemberId(manager.id));

  const pool = directoryMembers(office, { scope: 'talent_pool', limit: 20 });
  assert.ok(pool.items.some(item => item.memberId === applicant.id && item.officeKey === key && item.inTalentPool));
  const poolOffice = officeSummary(office, key);
  assert.equal(poolOffice.memberId, applicant.id);
  assert.equal(poolOffice.inTalentPool, true);
  assert.equal(poolOffice.affiliation.type, 'talent_pool');
  assert.ok(!JSON.stringify(poolOffice).includes(accountUuid));
  assert.ok(!JSON.stringify(pool).includes(accountUuid));
  assert.equal(officeSummary(office, accountUuid), null, 'bare account UUID is not an office identity');

  office.hireMember('owner', applicant.id, deptA.id);
  assert.equal(officeKeyForMemberId(applicant.id), key);
  assert.equal(officeSummary(office, key).affiliation.type, 'brand');
  assert.equal(officeSummary(office, key).affiliation.departmentId, deptA.id);
  const departmentPage = directoryMembers(office, { scope: 'department', id: deptA.id, limit: 20 });
  const listed = departmentPage.items.find(item => item.memberId === applicant.id);
  assert.ok(listed);
  assert.equal(listed.officeKey, key);
  assert.ok(!JSON.stringify(departmentPage).includes(accountUuid));
  assert.ok(!('accountUuid' in listed) && !('museUuid' in listed) && !('workerToken' in listed));

  office.heartbeat(applicant.id, { instanceId: 'device-a', presence: 'ready' });
  const transfer = office.requestTransfer('owner', { memberId: applicant.id, destinationId: deptB.id, durationMinutes: 30 });
  office.decideTransfer('owner', transfer.id, { decision: 'approve' });
  assert.equal(office.snapshot().members.find(m => m.id === applicant.id).effectiveDepartmentId, deptB.id);
  assert.equal(officeKeyForMemberId(applicant.id), key);
  assert.equal(officeSummary(office, key).officeKey, key);
  office.decideTransfer('owner', transfer.id, { decision: 'return' });

  office.returnMemberToTalentPool('owner', applicant.id);
  assert.equal(officeKeyForMemberId(applicant.id), key);
  assert.equal(officeSummary(office, key).inTalentPool, true);
  assert.equal(office.authenticate('Bearer ' + applicant.workerToken), applicant.id);
  assert.equal(office.workerSelf(applicant.id).officeKey, key);

  const reopened = reopen();
  assert.equal(officeKeyForMemberId(applicant.id), key);
  assert.equal(officeSummary(reopened, key).memberId, applicant.id);
  assert.equal(reopened.authenticate('Bearer ' + applicant.workerToken), applicant.id);
}));

test('100 synthetic Muse members: 20/50-page on-demand directory, office lookup and hire flow', () => fixture(({ office }) => {
  const org = seedOrganization(office);
  const initial = [];
  for (let i = 1; i <= 20; i += 1) initial.push(talent(office, `合成 Muse ${String(i).padStart(3, '0')}`));
  let overview = directoryOverview(office, { dataKind: 'demo' });
  assert.equal(overview.source.dataKind, 'demo');
  assert.equal(overview.source.demo, true);
  assert.equal(overview.totals.companies, 2);
  assert.equal(overview.totals.departments, 5);
  assert.equal(overview.totals.talentPool, 20);
  assert.ok(!('members' in overview));
  assert.ok(!('talentPoolMembers' in overview));
  assert.ok(!JSON.stringify(overview).includes('合成 Muse 001'));
  assert.ok(!JSON.stringify(overview).includes('accountUuid'));
  assert.equal(overview.companies.find(c => c.id === org.companyA.id).manager.memberId, org.aCompanyManager.id);
  const a1Summary = overview.companies.find(c => c.id === org.companyA.id).departments.find(d => d.id === org.a1.id);
  assert.ok(a1Summary.heads.some(person => person.memberId === org.aHead.id));
  assert.ok(a1Summary.heads.some(person => person.memberId === org.aCompanyManager.id));
  assert.equal(overview.direct.departments.find(d => d.id === org.direct1.id).head.memberId, org.directHead.id);

  // Hire 5 into a brand department, 5 into a group-direct department, 5 into another brand.
  for (let i = 0; i < 5; i += 1) office.hireMember('owner', initial[i].id, org.a1.id);
  for (let i = 5; i < 10; i += 1) office.hireMember('owner', initial[i].id, org.direct1.id);
  for (let i = 10; i < 15; i += 1) office.hireMember('owner', initial[i].id, org.b1.id);
  overview = directoryOverview(office, { dataKind: 'demo' });
  assert.equal(overview.totals.talentPool, 5);
  assert.equal(overview.companies.find(c => c.id === org.companyA.id).departments.find(d => d.id === org.a1.id).stats.people, 7);
  assert.equal(overview.direct.departments.find(d => d.id === org.direct1.id).stats.people, 6);

  // Expand to 100 synthetic members.
  for (let i = 21; i <= 100; i += 1) initial.push(talent(office, `合成 Muse ${String(i).padStart(3, '0')}`));
  for (let i = 15; i < 31; i += 1) {
    const targets = [org.a2, org.b1, org.direct2, org.a1];
    office.hireMember('owner', initial[i].id, targets[i % targets.length].id);
  }
  overview = directoryOverview(office, { dataKind: 'demo' });
  assert.equal(overview.totals.members, 6 + 31);
  assert.equal(overview.totals.talentPool, 100 - 31);
  assert.equal(overview.totals.companies, 2);
  assert.equal(overview.totals.departments, 5);
  assert.ok(JSON.stringify(overview).length < 20000);
  assert.ok(!JSON.stringify(overview).includes('合成 Muse 001'));

  // Paginate the talent pool with limit 20 and no duplicates.
  const seen = new Set();
  let cursor;
  let pages = 0;
  for (;;) {
    const page = directoryMembers(office, { scope: 'talent_pool', limit: 20, cursor });
    pages += 1;
    for (const item of page.items) {
      assert.ok(!seen.has(item.memberId), 'duplicate member across pages');
      seen.add(item.memberId);
      assert.ok(item.officeKey && item.officeRoute === `/office/${item.officeKey}`);
    }
    assert.ok(page.items.length <= 20);
    if (!page.hasMore) break;
    assert.ok(page.nextCursor);
    cursor = page.nextCursor;
    assert.ok(pages < 20);
  }
  assert.equal(seen.size, overview.totals.talentPool);
  assert.ok(pages >= 4);
  assert.throws(() => directoryMembers(office, { scope: 'talent_pool', limit: 51 }), /limit/);

  // Department, company and direct scopes paginate too.
  const companyPage = directoryMembers(office, { scope: 'company', id: org.companyA.id, limit: 20 });
  assert.ok(companyPage.total >= 8);
  assert.ok(companyPage.items.every(item => item.companyId === org.companyA.id));
  const directPage = directoryMembers(office, { scope: 'direct', limit: 20 });
  assert.ok(directPage.items.every(item => item.companyId === null));

  // Every synthetic member has a distinct stable office and no account UUID leaks.
  const allKeys = new Set();
  for (const member of initial) {
    const key = officeKeyForMemberId(member.id);
    assert.ok(!allKeys.has(key));
    allKeys.add(key);
    const summary = officeSummary(office, key);
    assert.equal(summary.memberId, member.id);
    assert.equal(summary.officeKey, key);
    assert.ok(!JSON.stringify(summary).includes(member.accountUuid));
    assert.ok(!JSON.stringify(summary).includes(member.workerToken));
  }
  assert.equal(allKeys.size, 100);

  // Pending members cannot claim; hired members can claim a department task.
  const pending = initial.find(member => office.workerSelf(member.id).inTalentPool);
  office.heartbeat(pending.id, { instanceId: 'pending-device', presence: 'ready' });
  assert.equal(office.claim(pending.id, { instanceId: 'pending-device' }).job, null);
  assert.throws(() => office.submit('owner', {
    departmentId: office.talentPoolId, title: '不应投递', prompt: '待聘不领任务', requestId: randomUUID(),
  }), /department not found/);

  const hired = initial[0];
  office.heartbeat(hired.id, { instanceId: 'hired-device', presence: 'ready' });
  const job = office.submit('owner', {
    departmentId: org.a1.id, targetMemberId: hired.id, title: '派单验证', prompt: '按已有安全权限执行', requestId: randomUUID(),
  });
  const claimed = office.claim(hired.id, { instanceId: 'hired-device' }).job;
  assert.equal(claimed.id, job.id);
  assert.equal(claimed.departmentId, org.a1.id);
}));

test('simultaneous hire of the same Muse across two SQLite connections has exactly one winner', async () => {
  const { Worker } = await import('node:worker_threads');
  await asyncFixture(async ({ office, db, file, keyFile }) => {
    const company = office.addCompany({ name: '演示品牌甲（占位）' });
    const deptA = office.addDepartment({ name: '内容运营部', companyId: company.id });
    const deptB = office.addDepartment({ name: '品牌运营部', companyId: company.id });
    const applicant = talent(office, '竞争雇佣 Muse');
    // Close the main connection so both workers use independent connections.
    db.close();
    const sab = new SharedArrayBuffer(8);
    const signal = new Int32Array(sab);
    const schedulerUrl = new URL('../src/office-scheduler.js', import.meta.url).href;
    const vaultUrl = new URL('../src/vault.js', import.meta.url).href;
    const workerCode = `
      const { workerData, parentPort } = require('node:worker_threads');
      (async () => {
        const { DatabaseSync } = await import('node:sqlite');
        const { OfficeScheduler } = await import(workerData.schedulerUrl);
        const { setVaultKeyFile } = await import(workerData.vaultUrl);
        setVaultKeyFile(workerData.vaultKeyFile);
        const db = new DatabaseSync(workerData.dbPath);
        db.exec('PRAGMA foreign_keys=ON');
        db.exec('PRAGMA busy_timeout=5000');
        const office = new OfficeScheduler(db, { clock: () => 100000 });
        const signal = new Int32Array(workerData.sab);
        Atomics.add(signal, 0, 1);
        Atomics.notify(signal, 0);
        Atomics.wait(signal, 1, 0, 5000);
        let result;
        try {
          office.hireMember('owner', workerData.memberId, workerData.departmentId);
          result = { ok: true };
        } catch (error) {
          result = { ok: false, message: String(error.message || error) };
        }
        db.close();
        parentPort.postMessage(result);
      })().catch(error => parentPort.postMessage({ ok: false, message: String(error.message || error) }));
    `;
    const run = departmentId => new Promise((resolve, reject) => {
      const worker = new Worker(workerCode, {
        eval: true,
        workerData: { schedulerUrl, vaultUrl, dbPath: file, vaultKeyFile: keyFile, memberId: applicant.id, departmentId, sab },
      });
      worker.once('message', resolve);
      worker.once('error', reject);
    });
    const first = run(deptA.id);
    const second = run(deptB.id);
    const started = Date.now();
    while (Atomics.load(signal, 0) < 2 && Date.now() - started < 5000) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(Atomics.load(signal, 0), 2, 'both workers reached the barrier');
    Atomics.store(signal, 1, 1);
    Atomics.notify(signal, 1);
    const results = await Promise.all([first, second]);
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.match(results.find(result => !result.ok).message, /not in the talent pool|no longer unassigned/);
  });
});

test('legacy office database upgrades without losing history, tokens or office keys', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-directory-legacy-'));
  const keyFile = path.join(base, 'key');
  setVaultKeyFile(keyFile);
  const file = path.join(base, 'office.db');
  const legacyToken = 'c'.repeat(64);
  const legacyManagerId = 'legacy-manager';
  const legacyDepartmentId = 'legacy-department';
  const digest = value => createHash('sha256').update(value).digest('hex');
  let db = new DatabaseSync(file);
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
    db.prepare('INSERT INTO office_departments(id,name,max_open_tasks) VALUES(?,?,?)')
      .run(legacyDepartmentId, '旧运营部', 20);
    db.prepare('INSERT INTO office_members(id,muse_uuid,name,home_department,role,token_hash) VALUES(?,?,?,?,?,?)')
      .run(legacyManagerId, randomUUID(), '旧经理', legacyDepartmentId, 'manager', digest(legacyToken));
    db.close();

    db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys=ON');
    let office = new OfficeScheduler(db, { clock: () => 100000 });
    assert.equal(office.authenticate('Bearer ' + legacyToken), legacyManagerId);
    const legacyKey = officeKeyForMemberId(legacyManagerId);
    let overview = directoryOverview(office, { dataKind: 'real' });
    assert.equal(overview.source.demo, false);
    assert.equal(overview.companies.length, 0);
    assert.equal(overview.direct.departments.length, 1);
    assert.equal(overview.direct.departments[0].id, legacyDepartmentId);
    assert.ok(overview.direct.departments[0].heads.some(person => person.memberId === legacyManagerId));
    let summary = officeSummary(office, legacyKey);
    assert.equal(summary.memberId, legacyManagerId);
    assert.equal(summary.affiliation.type, 'direct');

    // A legacy group-direct department can be moved into a newly configured brand.
    const company = office.addCompany({ name: '迁移品牌（占位）' });
    office.setDepartmentCompany(legacyDepartmentId, { companyId: company.id });
    office.setCompanyManager(company.id, legacyManagerId);
    assert.equal(officeKeyForMemberId(legacyManagerId), legacyKey);
    summary = officeSummary(office, legacyKey);
    assert.equal(summary.affiliation.type, 'brand');
    assert.equal(summary.isCompanyManager, true);
    assert.equal(summary.isDepartmentHead, true);
    assert.equal(office.managerSnapshot(legacyManagerId).companyId, company.id);

    // Historical tasks and manager messages remain readable after the upgrade.
    const secondManager = office.addMember({
      departmentId: legacyDepartmentId, name: '新经理', role: 'manager', museUuid: randomUUID(),
    });
    office.sendManagerMessage(legacyManagerId, {
      recipientId: secondManager.id, content: '历史经理消息', requestId: 'legacy-message',
    });
    office.submit('owner', {
      departmentId: legacyDepartmentId, title: '历史任务', prompt: '历史任务正文', requestId: 'legacy-job',
    });
    db.close();

    db = new DatabaseSync(file);
    db.exec('PRAGMA foreign_keys=ON');
    office = new OfficeScheduler(db, { clock: () => 100000 });
    assert.equal(office.authenticate('Bearer ' + legacyToken), legacyManagerId);
    assert.equal(officeKeyForMemberId(legacyManagerId), legacyKey);
    const view = office.snapshot();
    assert.ok(view.jobs.some(job => job.title === '历史任务'));
    assert.ok(view.messages.some(message => message.content === '历史经理消息'));
    assert.equal(view.departments.find(department => department.id === legacyDepartmentId).companyId, company.id);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    try { db.close(); } catch { /* ignore */ }
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('legacy global UNIQUE(muse_uuid) remains the compatibility baseline for multi-vendor migration', () => fixture(({ office }) => {
  const department = office.addDepartment({ name: '兼容基线部门' });
  const sharedUuid = randomUUID();
  const muse = office.addMember({
    departmentId: department.id, name: 'Muse 绑定', role: 'employee',
    providerId: 'muse', accountUuid: sharedUuid,
  });
  assert.match(officeKeyForMemberId(muse.id), /^muse_[0-9a-f]{24}$/);
  // The current schema still rejects the same bare UUID for another provider.
  // This is deliberately recorded as a migration item, not a new dependency.
  assert.throws(() => office.addMember({
    departmentId: department.id, name: 'Hark 同 UUID', role: 'employee',
    providerId: 'hark', accountUuid: sharedUuid,
  }), /already bound/);
}));
