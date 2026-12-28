import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OfficeScheduler } from '../src/office-scheduler.js';
import { officeKeyForMemberId } from '../src/office-scheduler.js';
import { setVaultKeyFile } from '../src/vault.js';
import { claimConnectorTask, completeConnectorTask } from '../src/office-cloud-connector.js';
import { accountBinding } from '../src/office-collaboration.js';
import {
  applyMerge, dryRunMerge, emitMappingTemplate, historyDigest, inspectOfficeDb,
} from '../src/office-merge.js';

const sha256 = value => createHash('sha256').update(value).digest('hex');

function fileDigest(file) {
  return sha256(fs.readFileSync(file));
}

function stateDigest(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const inventory = inspectOfficeDb(db, 'test');
    const org = {
      companies: inventory.companies,
      departments: inventory.departments,
      members: inventory.members,
      companyManagers: inventory.companyManagers,
    };
    return sha256(JSON.stringify(org) + JSON.stringify(historyDigest(db)));
  } finally {
    db.close();
  }
}

function buildFixture(base) {
  setVaultKeyFile(path.join(base, 'vault.key'));
  const sourcePath = path.join(base, 'source.sqlite3');
  const targetPath = path.join(base, 'target.sqlite3');

  // Target = VPS-like legacy database: 0 companies, 1 department, 2 members,
  // existing Worker Tokens and connection records + task history.
  const targetDb = new DatabaseSync(targetPath);
  targetDb.exec('PRAGMA foreign_keys=ON');
  const targetOffice = new OfficeScheduler(targetDb, { clock: () => 1000 });
  const targetDept = targetOffice.addDepartment({ name: '旧部门', maxOpenTasks: 20 });
  const targetA = targetOffice.addMember({
    departmentId: targetDept.id, name: 'Muse 10', role: 'employee', museUuid: randomUUID(),
  });
  const targetB = targetOffice.addMember({
    departmentId: targetDept.id, name: 'Muse 13', role: 'employee', museUuid: randomUUID(),
  });
  const connectorB = 'mcc-muse-connector:' + targetB.id;
  targetOffice.heartbeat(targetB.id, { instanceId: connectorB, presence: 'ready' });
  const legacyJob = targetOffice.submit('owner', {
    departmentId: targetDept.id, title: 'legacy task', prompt: 'legacy prompt', requestId: 'legacy-1',
  });
  const claimed = targetOffice.claim(targetB.id, { instanceId: connectorB }).job;
  assert.equal(claimed.id, legacyJob.id);
  targetOffice.transition(targetB.id, claimed.id, {
    instanceId: connectorB, leaseId: claimed.leaseId, leaseVersion: claimed.leaseVersion,
  }, 'start');
  targetOffice.transition(targetB.id, claimed.id, {
    instanceId: connectorB, leaseId: claimed.leaseId, leaseVersion: claimed.leaseVersion,
    state: 'succeeded', result: 'legacy result',
  }, 'complete');
  const connectorA = 'mcc-muse-connector:' + targetA.id;
  targetOffice.heartbeat(targetA.id, { instanceId: connectorA, presence: 'ready' });
  targetOffice.heartbeat(targetB.id, { instanceId: connectorB, presence: 'ready' });
  targetDb.close();

  // Source = local 20-member organization: 3 companies, 8 departments,
  // 13 staff + 7 talent pool, 3 company managers.
  const sourceDb = new DatabaseSync(sourcePath);
  sourceDb.exec('PRAGMA foreign_keys=ON');
  const sourceOffice = new OfficeScheduler(sourceDb, { clock: () => 2000 });
  const companies = ['TechCircuit', 'TechCypress', 'TechBalsam'].map(name => sourceOffice.addCompany({ name }));
  const companyDepts = companies.map(company => [
    sourceOffice.addDepartment({ name: '内容运营部', companyId: company.id, maxOpenTasks: 20 }),
    sourceOffice.addDepartment({ name: '品牌运营部', companyId: company.id, maxOpenTasks: 20 }),
  ]);
  const directDepts = [
    sourceOffice.addDepartment({ name: '短视频切片', maxOpenTasks: 20 }),
    sourceOffice.addDepartment({ name: '社交平台运营', maxOpenTasks: 20 }),
  ];
  const depts = [...companyDepts.flat(), ...directDepts];

  const members = [];
  const addMember = (departmentId, name, role, museUuid = randomUUID()) => {
    const created = sourceOffice.addMember({
      departmentId, name, role, museUuid,
    });
    members.push({ id: created.id, name, role, departmentId, museUuid });
  };
  addMember(directDepts[0].id, 'Muse 10', 'employee', targetA.museUuid);
  addMember(directDepts[0].id, 'Muse 13', 'employee', targetB.museUuid);
  for (let i = 0; i < 3; i += 1) {
    addMember(companyDepts[i][0].id, `Manager ${i + 1}`, 'manager');
  }
  for (let i = 0; i < 8; i += 1) {
    addMember(depts[i % 6].id, `Staff ${i + 1}`, 'employee');
  }
  for (let i = 0; i < 7; i += 1) {
    const created = sourceOffice.registerTalentMember({
      name: `Talent ${i + 1}`, role: 'employee', museUuid: randomUUID(),
    });
    members.push({
      id: created.id, name: created.name, role: created.role,
      departmentId: sourceOffice.talentPoolId, museUuid: created.museUuid,
    });
  }
  for (let i = 0; i < 3; i += 1) {
    sourceOffice.setCompanyManager(companies[i].id, members[2 + i].id);
  }
  assert.equal(members.length, 20);
  sourceDb.close();

  // Explicit mapping: no name/alias/UUID inference.
  const mapping = {
    version: 1,
    companies: Object.fromEntries(companies.map((company, index) => [company.id, { targetId: `t-co-${index}` }])),
    departments: Object.fromEntries(depts.map((department, index) => [
      department.id,
      { targetId: index === 6 ? targetDept.id : `t-dept-${index}` },
    ])),
    members: Object.fromEntries(members.map((member, index) => [
      member.id,
      { targetId: index === 0 ? targetA.id : index === 1 ? targetB.id : `t-mem-${index}` },
    ])),
    preserve: { companies: [], departments: [], members: [] },
  };
  return {
    sourcePath,
    targetPath,
    mapping,
    targetDept,
    targetA,
    targetB,
    companies,
    depts,
    members,
  };
}

test('dry-run plans an explicit two-database merge without writing either database', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-merge-dry-'));
  try {
    const fixture = buildFixture(base);
    const beforeSource = stateDigest(fixture.sourcePath);
    const beforeTarget = stateDigest(fixture.targetPath);
    const report = dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
    });
    assert.equal(report.mode, 'dry-run');
    assert.equal(report.applied, false);
    assert.equal(report.repeated, false);
    assert.deepEqual(report.changes, {
      companies: 3, departments: 7, members: 18, memberUpdates: 0, companyManagers: 3,
    });
    assert.equal(report.preserved.members.includes(fixture.targetA.id), false);
    assert.equal(report.preserved.departments.includes(fixture.targetDept.id), false);
    assert.equal(stateDigest(fixture.sourcePath), beforeSource);
    assert.equal(stateDigest(fixture.targetPath), beforeTarget);
    assert.ok(!JSON.stringify(report).includes(fixture.targetA.workerToken));
    assert.ok(!JSON.stringify(report).includes(fixture.targetB.workerToken));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('apply preserves existing members, tokens, connector state and task history; rerun is idempotent', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-merge-apply-'));
  try {
    const fixture = buildFixture(base);
    const targetBefore = (() => {
      const db = new DatabaseSync(fixture.targetPath, { readOnly: true });
      try {
        const rows = db.prepare('SELECT * FROM office_members ORDER BY id').all();
        return { rows, history: historyDigest(db) };
      } finally { db.close(); }
    })();
    const backup1 = path.join(base, 'backup-1.sqlite3');
    const tokens1 = path.join(base, 'tokens-1.json');
    const report = applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
      backupPath: backup1,
      tokensOutPath: tokens1,
    });
    assert.equal(report.mode, 'apply');
    assert.equal(report.applied, true);
    assert.equal(report.repeated, false);
    assert.equal(report.generatedTokens, 18);
    assert.equal(report.tokensOut, tokens1);
    assert.equal(report.verification.existingMembersPreserved, true);
    assert.equal(report.verification.historyUnchanged, true);
    assert.ok(fs.existsSync(backup1));
    assert.ok(fs.existsSync(tokens1));

    const backupDb = new DatabaseSync(backup1, { readOnly: true });
    try {
      assert.equal(backupDb.prepare('SELECT COUNT(*) AS n FROM office_companies').get().n, 0);
      assert.equal(backupDb.prepare("SELECT COUNT(*) AS n FROM office_departments WHERE kind='normal'").get().n, 1);
      assert.equal(backupDb.prepare('SELECT COUNT(*) AS n FROM office_members').get().n, 2);
      assert.deepEqual(backupDb.prepare('SELECT * FROM office_members ORDER BY id').all(), targetBefore.rows);
      assert.deepEqual(historyDigest(backupDb), targetBefore.history);
    } finally { backupDb.close(); }

    const targetDb = new DatabaseSync(fixture.targetPath, { readOnly: true });
    let targetAfter;
    try {
      const companies = targetDb.prepare('SELECT * FROM office_companies ORDER BY id').all();
      const departments = targetDb.prepare("SELECT * FROM office_departments WHERE kind='normal' ORDER BY id").all();
      const members = targetDb.prepare('SELECT * FROM office_members ORDER BY id').all();
      const managers = targetDb.prepare('SELECT * FROM office_company_managers ORDER BY company_id').all();
      const history = historyDigest(targetDb);
      assert.equal(companies.length, 3);
      assert.equal(departments.length, 8);
      assert.equal(members.length, 20);
      assert.equal(managers.length, 3);
      assert.deepEqual(history, targetBefore.history);
      const byId = new Map(members.map(member => [member.id, member]));
      for (const before of targetBefore.rows) {
        assert.deepEqual(byId.get(before.id), before, 'existing target member row must be byte-identical');
      }
      const tokens = JSON.parse(fs.readFileSync(tokens1, 'utf8'));
      assert.equal(Object.keys(tokens.members).length, 18);
      assert.equal(new Set(Object.values(tokens.members)).size, 18);
      for (const [memberId, token] of Object.entries(tokens.members)) {
        assert.match(token, /^[a-f0-9]{64}$/);
        assert.equal(byId.get(memberId).token_hash, sha256(token));
        assert.equal(byId.get(memberId).presence, 'offline');
        assert.equal(byId.get(memberId).last_seen, null);
        assert.equal(byId.get(memberId).instance_id, null);
      }
      assert.ok(!JSON.stringify(report).includes(Object.values(tokens.members)[0]));
      const managerRows = new Map(managers.map(row => [row.company_id, row.member_id]));
      assert.equal(managerRows.get('t-co-0'), 't-mem-2');
      assert.equal(managerRows.get('t-co-1'), 't-mem-3');
      assert.equal(managerRows.get('t-co-2'), 't-mem-4');
      targetAfter = {
        companies, departments, members, managers, history,
      };
    } finally { targetDb.close(); }

    const backup2 = path.join(base, 'backup-2.sqlite3');
    const tokensBeforeRerun = fs.readFileSync(tokens1, 'utf8');
    const rerun = applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
      backupPath: backup2,
      tokensOutPath: tokens1,
    });
    assert.equal(rerun.repeated, true);
    assert.equal(rerun.generatedTokens, 0);
    assert.equal(rerun.tokensOut, null);
    assert.deepEqual(rerun.changes, {
      companies: 0, departments: 0, members: 0, memberUpdates: 0, companyManagers: 0,
    });
    assert.equal(fs.readFileSync(tokens1, 'utf8'), tokensBeforeRerun);
    const afterRerunDb = new DatabaseSync(fixture.targetPath, { readOnly: true });
    try {
      assert.deepEqual(afterRerunDb.prepare('SELECT * FROM office_companies ORDER BY id').all(), targetAfter.companies);
      assert.deepEqual(afterRerunDb.prepare("SELECT * FROM office_departments WHERE kind='normal' ORDER BY id").all(), targetAfter.departments);
      assert.deepEqual(afterRerunDb.prepare('SELECT * FROM office_members ORDER BY id').all(), targetAfter.members);
      assert.deepEqual(afterRerunDb.prepare('SELECT * FROM office_company_managers ORDER BY company_id').all(), targetAfter.managers);
      assert.deepEqual(historyDigest(afterRerunDb), targetAfter.history);
    } finally { afterRerunDb.close(); }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('apply rolls back all writes when a mid-transaction insert fails, and refuses an existing backup path', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-merge-rollback-'));
  try {
    const fixture = buildFixture(base);
    const failingTarget = path.join(base, 'target-failing.sqlite3');
    fs.copyFileSync(fixture.targetPath, failingTarget);
    const setup = new DatabaseSync(failingTarget);
    setup.exec(`CREATE TRIGGER fail_boom BEFORE INSERT ON office_members
      WHEN NEW.id='t-mem-15' BEGIN SELECT RAISE(ABORT,'injected failure'); END`);
    setup.close();
    const before = stateDigest(failingTarget);
    const backup = path.join(base, 'backup-failing.sqlite3');
    const tokens = path.join(base, 'tokens-failing.json');
    assert.throws(() => applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: failingTarget,
      mapping: fixture.mapping,
      backupPath: backup,
      tokensOutPath: tokens,
    }), /injected failure/);
    assert.equal(stateDigest(failingTarget), before);
    assert.ok(fs.existsSync(backup));
    assert.ok(!fs.existsSync(tokens));

    const existingBackup = path.join(base, 'existing-backup.sqlite3');
    fs.writeFileSync(existingBackup, 'keep');
    const beforeRefusal = stateDigest(fixture.targetPath);
    assert.throws(() => applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
      backupPath: existingBackup,
      tokensOutPath: path.join(base, 'tokens-refused.json'),
    }), /backup path already exists/);
    assert.equal(fs.readFileSync(existingBackup, 'utf8'), 'keep');
    assert.equal(stateDigest(fixture.targetPath), beforeRefusal);
    assert.ok(!fs.existsSync(path.join(base, 'tokens-refused.json')));

    // Token file write failure after DB inserts must also roll back the transaction.
    const blockedParent = path.join(base, 'blocked-parent');
    fs.writeFileSync(blockedParent, 'not a directory');
    const tokensBlocked = path.join(blockedParent, 'tokens.json');
    const beforeTokenFailure = stateDigest(fixture.targetPath);
    const backupTokenFailure = path.join(base, 'backup-token-failure.sqlite3');
    assert.throws(() => applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
      backupPath: backupTokenFailure,
      tokensOutPath: tokensBlocked,
    }), /ENOTDIR|not a directory|EEXIST|EACCES/i);
    assert.equal(stateDigest(fixture.targetPath), beforeTokenFailure);
    assert.ok(fs.existsSync(backupTokenFailure));

    // Apply without a backup is refused before any write.
    assert.throws(() => applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
      tokensOutPath: path.join(base, 'tokens-no-backup.json'),
    }), /requires an explicit --backup/);
    assert.equal(stateDigest(fixture.targetPath), beforeTokenFailure);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('mapping validation refuses unaccounted target rows, UUID mismatches and missing explicit mappings', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-merge-validate-'));
  try {
    const fixture = buildFixture(base);
    const missingMember = structuredClone(fixture.mapping);
    delete missingMember.members[fixture.members[5].id];
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: missingMember,
    }), /missing source member/);

    const unaccounted = structuredClone(fixture.mapping);
    const extraTarget = path.join(base, 'target-extra.sqlite3');
    fs.copyFileSync(fixture.targetPath, extraTarget);
    const extraDb = new DatabaseSync(extraTarget);
    const extraDept = extraDb.prepare("SELECT id FROM office_departments WHERE kind='normal' LIMIT 1").get().id;
    extraDb.prepare(
      `INSERT INTO office_members
       (id,provider_id,muse_uuid,name,home_department,role,token_hash,enabled,presence,last_seen,instance_id)
       VALUES(?,?,?,?,?,?,?,1,'offline',NULL,NULL)`,
    ).run('target-extra-member', 'muse', randomUUID(), 'Extra', extraDept, 'employee', sha256('extra-token'));
    extraDb.close();
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: extraTarget,
      mapping: unaccounted,
    }), /preserve\.members/);

    const uuidMismatch = structuredClone(fixture.mapping);
    uuidMismatch.members[fixture.members[0].id] = { targetId: fixture.targetB.id };
    uuidMismatch.members[fixture.members[1].id] = { targetId: fixture.targetA.id };
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: uuidMismatch,
    }), /account UUID mismatch/);

    const templatePath = path.join(base, 'mapping-template.json');
    const emitted = emitMappingTemplate({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      outputPath: templatePath,
    });
    assert.equal(emitted.written, templatePath);
    const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
    assert.equal(Object.keys(template.members).length, 20);
    assert.equal(Object.keys(template.companies).length, 3);
    assert.equal(Object.keys(template.departments).length, 8);
    assert.ok(template._targetInventory.members.some(member => member.id === fixture.targetA.id));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('mapping file can be loaded from disk by dry-run and apply', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-merge-file-'));
  try {
    const fixture = buildFixture(base);
    const mappingPath = path.join(base, 'mapping.json');
    fs.writeFileSync(mappingPath, JSON.stringify(fixture.mapping, null, 2));
    const beforeTarget = fileDigest(fixture.targetPath);
    const report = dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: mappingPath,
    });
    assert.equal(report.changes.members, 18);
    assert.equal(fileDigest(fixture.targetPath), beforeTarget);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

function buildRebindFixture(base) {
  setVaultKeyFile(path.join(base, 'vault-rebind.key'));
  const sourcePath = path.join(base, 'source-rebind.sqlite3');
  const targetPath = path.join(base, 'target-rebind.sqlite3');

  // Target: legacy pilot department with two members whose account UUIDs are
  // different from the desktop/source account UUIDs.
  const targetDb = new DatabaseSync(targetPath);
  targetDb.exec('PRAGMA foreign_keys=ON');
  const targetOffice = new OfficeScheduler(targetDb, { clock: () => 1000 });
  const pilot = targetOffice.addDepartment({ name: '试点部门', maxOpenTasks: 20 });
  const oldUuidA = randomUUID();
  const oldUuidB = randomUUID();
  const targetA = targetOffice.addMember({
    departmentId: pilot.id, name: 'Muse 10', role: 'employee', museUuid: oldUuidA,
  });
  const targetB = targetOffice.addMember({
    departmentId: pilot.id, name: 'Muse 13', role: 'manager', museUuid: oldUuidB,
  });
  const connectorA = 'mcc-muse-connector:' + targetA.id;
  const connectorB = 'mcc-muse-connector:' + targetB.id;
  targetOffice.heartbeat(targetA.id, { instanceId: connectorA, presence: 'ready' });
  targetOffice.heartbeat(targetB.id, { instanceId: connectorB, presence: 'ready' });
  const legacyJob = targetOffice.submit('owner', {
    departmentId: pilot.id, title: 'legacy task', prompt: 'legacy prompt', requestId: 'legacy-1',
  });
  const claimed = targetOffice.claim(targetA.id, { instanceId: connectorA }).job;
  assert.equal(claimed.id, legacyJob.id);
  targetOffice.transition(targetA.id, claimed.id, {
    instanceId: connectorA, leaseId: claimed.leaseId, leaseVersion: claimed.leaseVersion,
  }, 'start');
  targetOffice.transition(targetA.id, claimed.id, {
    instanceId: connectorA, leaseId: claimed.leaseId, leaseVersion: claimed.leaseVersion,
    state: 'succeeded', result: 'legacy result',
  }, 'complete');
  const legacyMeeting = targetOffice.createMeeting('owner', {
    departmentId: pilot.id, chairId: targetB.id, participantIds: [targetA.id],
    title: 'legacy meeting', agenda: 'legacy agenda', requestId: 'legacy-meeting-1',
  });
  targetOffice.cancelMeeting('owner', legacyMeeting.id);
  targetOffice.heartbeat(targetA.id, { instanceId: connectorA, presence: 'ready' });
  targetOffice.heartbeat(targetB.id, { instanceId: connectorB, presence: 'ready' });
  targetDb.close();

  // Source: the 20-member desktop organization (three companies).
  const sourceDb = new DatabaseSync(sourcePath);
  sourceDb.exec('PRAGMA foreign_keys=ON');
  const sourceOffice = new OfficeScheduler(sourceDb, { clock: () => 2000 });
  const companies = ['TechCircuit', 'TechCypress', 'TechBalsam'].map(name => sourceOffice.addCompany({ name }));
  const companyDepts = companies.map(company => [
    sourceOffice.addDepartment({ name: '内容运营部', companyId: company.id, maxOpenTasks: 20 }),
    sourceOffice.addDepartment({ name: '品牌运营部', companyId: company.id, maxOpenTasks: 20 }),
  ]);
  const directDepts = [
    sourceOffice.addDepartment({ name: '短视频切片', maxOpenTasks: 20 }),
    sourceOffice.addDepartment({ name: '社交平台运营', maxOpenTasks: 20 }),
  ];
  const depts = [...companyDepts.flat(), ...directDepts];
  const sourceMembers = [];
  const addSourceMember = (departmentId, name, role, museUuid = randomUUID()) => {
    const created = sourceOffice.addMember({
      departmentId, name, role, museUuid,
    });
    sourceMembers.push({
      id: created.id, name, role, departmentId, museUuid,
    });
  };
  addSourceMember(companyDepts[0][0].id, 'Muse 10', 'manager');
  addSourceMember(companyDepts[1][0].id, 'Muse 13', 'manager');
  addSourceMember(companyDepts[2][0].id, 'Manager 3', 'manager');
  for (let i = 0; i < 10; i += 1) {
    addSourceMember(depts[i % 6].id, `Staff ${i + 1}`, 'employee');
  }
  for (let i = 0; i < 7; i += 1) {
    const created = sourceOffice.registerTalentMember({
      name: `Talent ${i + 1}`, role: 'employee', museUuid: randomUUID(),
    });
    sourceMembers.push({
      id: created.id, name: created.name, role: created.role,
      departmentId: sourceOffice.talentPoolId, museUuid: created.museUuid,
    });
  }
  for (let i = 0; i < 3; i += 1) {
    sourceOffice.setCompanyManager(companies[i].id, sourceMembers[i].id);
  }
  sourceDb.close();

  const mapping = {
    version: 1,
    companies: Object.fromEntries(companies.map((company, index) => [company.id, { targetId: `t-co-${index}` }])),
    departments: Object.fromEntries(depts.map((department, index) => [department.id, { targetId: `t-dept-${index}` }])),
    members: Object.fromEntries(sourceMembers.map((member, index) => {
      if (index === 0) {
        return [member.id, {
          targetId: targetA.id,
          rebindAccountUuid: member.museUuid,
          confirmRebind: true,
          departmentId: 't-dept-0',
          confirmTransfer: true,
          role: 'manager',
          confirmRole: true,
        }];
      }
      if (index === 1) {
        return [member.id, {
          targetId: targetB.id,
          rebindAccountUuid: member.museUuid,
          confirmRebind: true,
          departmentId: 't-dept-2',
          confirmTransfer: true,
        }];
      }
      return [member.id, { targetId: `t-mem-${index}` }];
    })),
    preserve: { companies: [], departments: [pilot.id], members: [] },
  };
  return {
    sourcePath, targetPath, mapping, pilot, targetA, targetB,
    oldUuidA, oldUuidB, connectorA, connectorB, companies, depts, sourceMembers,
  };
}

test('explicit per-member rebind and transfer preserves member ID/token/connector/history and old workers still work', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-merge-rebind-'));
  try {
    const fixture = buildRebindFixture(base);
    // Keep an untouched pre-apply copy for fail-closed mapping validation.
    const preApplyTarget = path.join(base, 'target-before-apply.sqlite3');
    fs.copyFileSync(fixture.targetPath, preApplyTarget);
    const targetBefore = (() => {
      const db = new DatabaseSync(fixture.targetPath, { readOnly: true });
      try {
        return {
          members: db.prepare('SELECT * FROM office_members ORDER BY id').all(),
          history: historyDigest(db),
        };
      } finally { db.close(); }
    })();
    const report = dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
    });
    assert.deepEqual(report.changes, {
      companies: 3, departments: 8, members: 18, memberUpdates: 2, companyManagers: 3,
    });
    assert.equal(report.actions.memberUpdates.length, 2);
    assert.ok(!JSON.stringify(report).includes(fixture.oldUuidA));
    assert.ok(!JSON.stringify(report).includes(fixture.sourceMembers[0].museUuid));

    const backup = path.join(base, 'backup.sqlite3');
    const tokensOut = path.join(base, 'tokens.json');
    const applied = applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
      backupPath: backup,
      tokensOutPath: tokensOut,
    });
    assert.equal(applied.generatedTokens, 18);
    assert.equal(applied.verification.explicitMemberUpdatesVerified, true);
    assert.ok(!JSON.stringify(applied).includes(fixture.oldUuidA));
    assert.ok(!JSON.stringify(applied).includes(fixture.sourceMembers[0].museUuid));
    assert.ok(!JSON.stringify(applied).includes(fixture.targetA.workerToken));

    const db = new DatabaseSync(fixture.targetPath, { readOnly: true });
    let rows;
    try {
      rows = db.prepare('SELECT * FROM office_members ORDER BY id').all();
      assert.deepEqual(historyDigest(db), targetBefore.history);
    } finally { db.close(); }
    const byId = new Map(rows.map(row => [row.id, row]));
    const beforeById = new Map(targetBefore.members.map(row => [row.id, row]));
    const afterA = byId.get(fixture.targetA.id);
    const afterB = byId.get(fixture.targetB.id);
    assert.equal(afterA.muse_uuid, fixture.sourceMembers[0].museUuid);
    assert.equal(afterA.home_department, 't-dept-0');
    assert.equal(afterA.role, 'manager');
    assert.equal(afterB.muse_uuid, fixture.sourceMembers[1].museUuid);
    assert.equal(afterB.home_department, 't-dept-2');
    assert.equal(afterB.role, 'manager');
    for (const [id, after] of [[fixture.targetA.id, afterA], [fixture.targetB.id, afterB]]) {
      const before = beforeById.get(id);
      assert.equal(after.id, before.id);
      assert.equal(after.token_hash, before.token_hash);
      assert.equal(after.enabled, before.enabled);
      assert.equal(after.presence, before.presence);
      assert.equal(after.last_seen, before.last_seen);
      assert.equal(after.instance_id, before.instance_id);
      assert.equal(after.name, before.name);
      assert.equal(after.provider_id, before.provider_id);
    }
    assert.equal(rows.length, 20);
    const managers = new DatabaseSync(fixture.targetPath, { readOnly: true });
    try {
      const rowsManagers = managers.prepare('SELECT company_id,member_id FROM office_company_managers ORDER BY company_id').all()
        .map(row => ({ company_id: row.company_id, member_id: row.member_id }));
      assert.deepEqual(rowsManagers, [
        { company_id: 't-co-0', member_id: fixture.targetA.id },
        { company_id: 't-co-1', member_id: fixture.targetB.id },
        { company_id: 't-co-2', member_id: 't-mem-2' },
      ]);
    } finally { managers.close(); }

    // Old Worker Tokens, old connector instance IDs/sessions and desktop binding.
    const verifyDb = new DatabaseSync(fixture.targetPath);
    verifyDb.exec('PRAGMA foreign_keys=ON');
    const verifyOffice = new OfficeScheduler(verifyDb, { clock: () => 3000 });
    try {
      assert.equal(verifyOffice.authenticate('Bearer ' + fixture.targetA.workerToken), fixture.targetA.id);
      assert.equal(verifyOffice.authenticate('Bearer ' + fixture.targetB.workerToken), fixture.targetB.id);
      const selfA = verifyOffice.workerSelf(fixture.targetA.id);
      assert.equal(selfA.id, fixture.targetA.id);
      assert.equal(selfA.accountUuid, fixture.sourceMembers[0].museUuid);
      assert.equal(selfA.departmentId, 't-dept-0');
      assert.equal(selfA.role, 'manager');
      assert.equal(selfA.officeKey, officeKeyForMemberId(fixture.targetA.id));
      const binding = accountBinding(verifyOffice, 'owner', officeKeyForMemberId(fixture.targetA.id));
      assert.equal(binding.memberId, fixture.targetA.id);
      assert.equal(binding.accountUuid, fixture.sourceMembers[0].museUuid);

      const idle = claimConnectorTask(verifyOffice, fixture.targetA.id);
      assert.equal(idle.job, null);
      const job = verifyOffice.submit('owner', {
        departmentId: 't-dept-0',
        title: 'post-merge task',
        prompt: 'post-merge prompt',
        requestId: 'post-merge-1',
        targetMemberId: fixture.targetA.id,
      });
      const claimed = claimConnectorTask(verifyOffice, fixture.targetA.id);
      assert.equal(claimed.job.id, job.id);
      const completed = completeConnectorTask(verifyOffice, fixture.targetA.id, claimed.job.id, {
        leaseId: claimed.job.leaseId,
        leaseVersion: claimed.job.leaseVersion,
        state: 'succeeded',
        result: 'post-merge result',
      });
      assert.equal(completed.state, 'succeeded');
      assert.equal(claimConnectorTask(verifyOffice, fixture.targetB.id).state, 'idle');
      const snapshot = verifyOffice.snapshot();
      assert.ok(snapshot.jobs.some(item => item.title === 'legacy task' && item.state === 'succeeded'));
      assert.ok(snapshot.meetings.some(item => item.title === 'legacy meeting'));
    } finally {
      verifyDb.close();
    }

    // Explicit confirmation is mandatory; no implicit rebind/transfer/role changes.
    const withoutRebind = structuredClone(fixture.mapping);
    delete withoutRebind.members[fixture.sourceMembers[0].id].rebindAccountUuid;
    delete withoutRebind.members[fixture.sourceMembers[0].id].confirmRebind;
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath, targetPath: preApplyTarget, mapping: withoutRebind,
    }), /account UUID mismatch/);
    const noConfirmRebind = structuredClone(fixture.mapping);
    delete noConfirmRebind.members[fixture.sourceMembers[0].id].confirmRebind;
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath, targetPath: preApplyTarget, mapping: noConfirmRebind,
    }), /confirmRebind/);
    const wrongRebind = structuredClone(fixture.mapping);
    wrongRebind.members[fixture.sourceMembers[0].id].rebindAccountUuid = randomUUID();
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath, targetPath: preApplyTarget, mapping: wrongRebind,
    }), /must equal its source account UUID/);
    const noTransfer = structuredClone(fixture.mapping);
    delete noTransfer.members[fixture.sourceMembers[0].id].departmentId;
    delete noTransfer.members[fixture.sourceMembers[0].id].confirmTransfer;
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath, targetPath: preApplyTarget, mapping: noTransfer,
    }), /needs explicit departmentId and confirmTransfer/);
    const noConfirmTransfer = structuredClone(fixture.mapping);
    delete noConfirmTransfer.members[fixture.sourceMembers[0].id].confirmTransfer;
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath, targetPath: preApplyTarget, mapping: noConfirmTransfer,
    }), /confirmTransfer/);
    const noRole = structuredClone(fixture.mapping);
    delete noRole.members[fixture.sourceMembers[0].id].role;
    delete noRole.members[fixture.sourceMembers[0].id].confirmRole;
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath, targetPath: preApplyTarget, mapping: noRole,
    }), /must have role manager/);
    const noConfirmRole = structuredClone(fixture.mapping);
    delete noConfirmRole.members[fixture.sourceMembers[0].id].confirmRole;
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath, targetPath: preApplyTarget, mapping: noConfirmRole,
    }), /confirmRole/);

    // Idempotent rerun with the same explicit mapping and existing tokens path.
    const rerun = applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping: fixture.mapping,
      backupPath: path.join(base, 'backup-2.sqlite3'),
      tokensOutPath: tokensOut,
    });
    assert.equal(rerun.repeated, true);
    assert.equal(rerun.generatedTokens, 0);
    assert.deepEqual(rerun.changes, {
      companies: 0, departments: 0, members: 0, memberUpdates: 0, companyManagers: 0,
    });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('explicit rename of an existing target member requires confirmRename and preserves identity/token/history', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'office-merge-rename-'));
  try {
    const fixture = buildRebindFixture(base);
    const sourceMember = fixture.sourceMembers[0];
    const mapping = structuredClone(fixture.mapping);
    mapping.members[sourceMember.id].name = 'TechCypress';
    mapping.members[sourceMember.id].confirmRename = false;
    assert.throws(() => dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping,
    }), /confirmRename/);

    mapping.members[sourceMember.id].confirmRename = true;
    const beforeDb = new DatabaseSync(fixture.targetPath, { readOnly: true });
    const before = beforeDb.prepare('SELECT * FROM office_members WHERE id=?').get(fixture.targetA.id);
    const beforeHistory = historyDigest(beforeDb);
    beforeDb.close();
    const report = dryRunMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping,
    });
    const update = report.actions.memberUpdates.find(item => item.targetId === fixture.targetA.id);
    assert.equal(update.nameChanged, true);
    assert.equal(update.name, 'TechCypress');

    const applied = applyMerge({
      sourcePath: fixture.sourcePath,
      targetPath: fixture.targetPath,
      mapping,
      backupPath: path.join(base, 'backup.sqlite3'),
      tokensOutPath: path.join(base, 'tokens.json'),
    });
    assert.equal(applied.verification.explicitMemberUpdatesVerified, true);
    const afterDb = new DatabaseSync(fixture.targetPath, { readOnly: true });
    try {
      const after = afterDb.prepare('SELECT * FROM office_members WHERE id=?').get(fixture.targetA.id);
      assert.equal(after.name, 'TechCypress');
      for (const column of ['id', 'provider_id', 'token_hash',
        'enabled', 'presence', 'last_seen', 'instance_id']) {
        assert.equal(after[column], before[column], `${column} must be preserved`);
      }
      assert.deepEqual(historyDigest(afterDb), beforeHistory);
    } finally {
      afterDb.close();
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
