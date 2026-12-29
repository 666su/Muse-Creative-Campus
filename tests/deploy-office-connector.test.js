import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  COMPAT_MESSAGE_INSERT,
  LEGACY_MESSAGE_INSERT,
  patchRollbackScheduler,
} from '../scripts/deploy-office-connector-0.6.1.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'deploy-office-connector-0.6.1.mjs');
const baselineRoot = path.join(root, 'tests', 'fixtures', 'office-connector-0.6.0');

function setupSandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-deploy-test-'));
  const deployDir = path.join(base, 'deploy');
  fs.cpSync(baselineRoot, deployDir, { recursive: true });
  const dbPath = path.join(base, 'data', 'command-center.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(`
    CREATE TABLE office_companies (id TEXT PRIMARY KEY);
    CREATE TABLE office_departments (id TEXT PRIMARY KEY);
    CREATE TABLE office_members (
      id TEXT PRIMARY KEY, provider_id TEXT, muse_uuid TEXT, name TEXT,
      home_department TEXT, role TEXT, token_hash TEXT, enabled INTEGER
    );
    CREATE TABLE office_jobs (id TEXT PRIMARY KEY, state TEXT);
    CREATE TABLE office_manager_messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL REFERENCES office_members(id),
      recipient_id TEXT NOT NULL REFERENCES office_members(id),
      dedupe_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(sender_id, dedupe_key)
    );
  `);
  db.prepare('INSERT INTO office_companies VALUES(?)').run('c1');
  db.prepare('INSERT INTO office_departments VALUES(?)').run('d1');
  db.prepare('INSERT INTO office_members VALUES(?,?,?,?,?,?,?,?)').run('m1', 'muse', 'uuid1', 'Manager', 'd1', 'manager', 'hash1', 1);
  db.prepare('INSERT INTO office_members VALUES(?,?,?,?,?,?,?,?)').run('m2', 'muse', 'uuid2', 'Employee', 'd1', 'employee', 'hash2', 1);
  db.prepare('INSERT INTO office_jobs VALUES(?,?)').run('job-queued', 'queued');
  db.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at) VALUES(?,?,?,?,?,?,?)')
    .run('msg1', 'm1', 'm2', 'k1', 'h1', 'hello', 1000);
  db.close();
  return { base, deployDir, dbPath, publicSpec: path.join(deployDir, 'public', 'mcc-office-connector.openapi.json') };
}

function runScript(args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...env },
  });
}

function cleanup(base) {
  try {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // A failed assertion can leave a SQLite handle open on Windows; the test
    // failure itself is more useful than cleanup noise.
  }
}

function writeFakeService(base) {
  const file = path.join(base, 'fake-service.mjs');
  fs.writeFileSync(file, [
    "import fs from 'node:fs';",
    "import { DatabaseSync } from 'node:sqlite';",
    'const args = process.argv.slice(2);',
    'const stateFile = process.env.FAKE_SERVICE_STATE;',
    'const deployDir = process.env.FAKE_DEPLOY_DIR;',
    'const dbPath = process.env.FAKE_DB_PATH;',
    "const readState = () => fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8').trim() : 'active';",
    "const writeState = value => fs.writeFileSync(stateFile, value);",
    'const cmd = args[0];',
    "if (cmd === 'is-active') process.exit(readState() === 'active' ? 0 : 3);",
    "if (cmd === 'show') {",
    "  const active = readState() === 'active';",
    "  console.log('LoadState=loaded');",
    "  console.log('ActiveState=' + (active ? 'active' : 'inactive'));",
    "  console.log('SubState=' + (active ? 'running' : 'dead'));",
    "  console.log('WorkingDirectory=' + deployDir);",
    "  console.log('ExecStart=/usr/bin/node ' + deployDir + '/src/server.js');",
    '  process.exit(0);',
    '}',
    "if (cmd === 'stop') { writeState('inactive'); process.exit(0); }",
    "if (cmd === 'start') {",
    "  writeState('active');",
    "  const spec = JSON.parse(fs.readFileSync(deployDir + '/public/mcc-office-connector.openapi.json', 'utf8'));",
    "  if (spec.info.version === '0.7.0') {",
    '    const db = new DatabaseSync(dbPath);',
    "    const cols = db.prepare('PRAGMA table_info(office_manager_messages)').all().map(c => c.name);",
    "    if (!cols.includes('read_at')) db.exec('ALTER TABLE office_manager_messages ADD COLUMN read_at INTEGER');",
    "    db.exec('CREATE INDEX IF NOT EXISTS office_manager_messages_recipient_read ON office_manager_messages(recipient_id, read_at)');",
    "    db.exec('CREATE INDEX IF NOT EXISTS office_manager_messages_sender_created ON office_manager_messages(sender_id, created_at)');",
    '    db.close();',
    '  }',
    '  process.exit(0);',
    '}',
    'process.exit(2);',
  ].join('\n'));
  return file;
}

test('deploy preflight accepts a synthetic idle queue and refuses running, leased or uncertain tasks', () => {
  const sandbox = setupSandbox();
  try {
    const args = [
      '--mode', 'preflight', '--synthetic', '--skip-service-check',
      '--deploy-dir', sandbox.deployDir, '--db-path', sandbox.dbPath,
      '--staging-dir', root, '--public-spec-file', sandbox.publicSpec,
    ];
    const idle = runScript(args);
    assert.equal(idle.status, 0, idle.stderr || idle.stdout);
    const parsed = JSON.parse(idle.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.summary.queued, 1);
    assert.deepEqual(parsed.summary.active, {});
    for (const state of ['running', 'leased', 'uncertain']) {
      const db = new DatabaseSync(sandbox.dbPath);
      db.prepare("UPDATE office_jobs SET state=? WHERE id='job-queued'").run(state);
      db.close();
      const active = runScript(args);
      assert.notEqual(active.status, 0, `${state} must be refused`);
      const failure = JSON.parse(active.stderr);
      assert.equal(failure.code, 'active_tasks');
      assert.match(failure.error, new RegExp(state));
      const reset = new DatabaseSync(sandbox.dbPath);
      reset.prepare("UPDATE office_jobs SET state='queued' WHERE id='job-queued'").run();
      reset.close();
    }
  } finally {
    cleanup(sandbox.base);
  }
});

test('compatible rollback patch names message columns so old 0.6.0 code works with read_at and keeps new messages', () => {
  const sandbox = setupSandbox();
  try {
    const db = new DatabaseSync(sandbox.dbPath);
    db.exec('PRAGMA foreign_keys=ON');
    db.exec('ALTER TABLE office_manager_messages ADD COLUMN read_at INTEGER');
    db.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at,read_at) VALUES(?,?,?,?,?,?,?,?)')
      .run('msg2', 'm2', 'm1', 'k2', 'h2', 'new after 0.6.1', 2000, 3000);
    db.prepare('UPDATE office_manager_messages SET read_at=? WHERE id=?').run(4000, 'msg1');
    const result = patchRollbackScheduler(sandbox.deployDir);
    assert.equal(result.changed, true);
    assert.equal(result.explicitColumns, 'id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at');
    const patchedSource = fs.readFileSync(path.join(sandbox.deployDir, 'src', 'office-scheduler.js'), 'utf8');
    assert.ok(patchedSource.includes(COMPAT_MESSAGE_INSERT));
    assert.ok(!patchedSource.includes(LEGACY_MESSAGE_INSERT));
    const columns = db.prepare('PRAGMA table_info(office_manager_messages)').all().map(c => c.name);
    assert.ok(columns.includes('read_at'));
    const rows = db.prepare('SELECT id,content,read_at FROM office_manager_messages ORDER BY id').all()
      .map(row => ({ id: row.id, content: row.content, read_at: row.read_at }));
    assert.deepEqual(rows, [
      { id: 'msg1', content: 'hello', read_at: 4000 },
      { id: 'msg2', content: 'new after 0.6.1', read_at: 3000 },
    ]);
    db.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at) VALUES(?,?,?,?,?,?,?)')
      .run('msg3', 'm1', 'm2', 'k3', 'h3', 'old compatible insert', 5000);
    assert.throws(() => db.prepare('INSERT INTO office_manager_messages VALUES(?,?,?,?,?,?,?)').run('msg4', 'm1', 'm2', 'k4', 'h4', 'unnamed insert', 6000));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM office_manager_messages').get().n, 3);
    db.close();
  } finally {
    cleanup(sandbox.base);
  }
});

test('synthetic apply then rollback with fake service preserves new writes and restores the 0.6.0 contract', () => {
  const sandbox = setupSandbox();
  try {
    const fakeService = writeFakeService(sandbox.base);
    const env = {
      FAKE_SERVICE_STATE: path.join(sandbox.base, 'service-state.txt'),
      FAKE_DEPLOY_DIR: sandbox.deployDir,
      FAKE_DB_PATH: sandbox.dbPath,
    };
    fs.writeFileSync(env.FAKE_SERVICE_STATE, 'active');
    const backupDir = path.join(sandbox.base, 'backup');
    const common = [
      '--synthetic', '--service', 'mcc-test.service',
      '--deploy-dir', sandbox.deployDir, '--db-path', sandbox.dbPath,
      '--staging-dir', root, '--public-spec-file', sandbox.publicSpec,
      '--service-ctl', fakeService,
    ];
    const applied = runScript(['--mode', 'apply', '--confirm', '--backup-dir', backupDir, ...common], env);
    assert.equal(applied.status, 0, applied.stderr || applied.stdout);
    const applyResult = JSON.parse(applied.stdout);
    assert.equal(applyResult.status, 'applied');
    assert.equal(JSON.parse(fs.readFileSync(sandbox.publicSpec, 'utf8')).info.version, '0.7.0');
    assert.ok(fs.existsSync(path.join(backupDir, 'deployment.json')));
    assert.ok(fs.existsSync(path.join(backupDir, 'command-center.before-0.6.1.sqlite3')));

    // Simulate a new message accepted and read after 0.6.1 went live.
    const db = new DatabaseSync(sandbox.dbPath);
    db.exec('PRAGMA foreign_keys=ON');
    db.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at,read_at) VALUES(?,?,?,?,?,?,?,?)')
      .run('msg2', 'm2', 'm1', 'k2', 'h2', 'accepted by 0.6.1', 2000, 3000);
    db.prepare('UPDATE office_manager_messages SET read_at=? WHERE id=?').run(4000, 'msg1');
    db.close();

    const rolled = runScript(['--mode', 'rollback', '--confirm', '--backup-dir', backupDir, ...common], env);
    assert.equal(rolled.status, 0, rolled.stderr || rolled.stdout);
    const rollbackResult = JSON.parse(rolled.stdout);
    assert.equal(rollbackResult.status, 'rolled_back');
    assert.equal(JSON.parse(fs.readFileSync(sandbox.publicSpec, 'utf8')).info.version, '0.6.0');
    assert.equal(fs.readFileSync(env.FAKE_SERVICE_STATE, 'utf8').trim(), 'active');

    const check = new DatabaseSync(sandbox.dbPath);
    const columns = check.prepare('PRAGMA table_info(office_manager_messages)').all().map(c => c.name);
    assert.equal(columns.length, 8);
    assert.ok(columns.includes('read_at'));
    const rows = check.prepare('SELECT id,content,read_at FROM office_manager_messages ORDER BY id').all()
      .map(row => ({ id: row.id, content: row.content, read_at: row.read_at }));
    assert.deepEqual(rows, [
      { id: 'msg1', content: 'hello', read_at: 4000 },
      { id: 'msg2', content: 'accepted by 0.6.1', read_at: 3000 },
    ]);
    const patchedSource = fs.readFileSync(path.join(sandbox.deployDir, 'src', 'office-scheduler.js'), 'utf8');
    assert.ok(patchedSource.includes(COMPAT_MESSAGE_INSERT));
    assert.ok(!patchedSource.includes(LEGACY_MESSAGE_INSERT));
    check.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at) VALUES(?,?,?,?,?,?,?)')
      .run('msg3', 'm1', 'm2', 'k3', 'h3', 'compatible old insert', 5000);
    assert.throws(() => check.prepare('INSERT INTO office_manager_messages VALUES(?,?,?,?,?,?,?)').run('msg4', 'm1', 'm2', 'k4', 'h4', 'unnamed insert', 6000));
    assert.equal(check.prepare('SELECT COUNT(*) AS n FROM office_manager_messages').get().n, 3);
    check.close();
  } finally {
    cleanup(sandbox.base);
  }
});

test('restore-backup rollback succeeds only when no writes occurred after the backup', () => {
  const sandbox = setupSandbox();
  try {
    const fakeService = writeFakeService(sandbox.base);
    const env = {
      FAKE_SERVICE_STATE: path.join(sandbox.base, 'service-state.txt'),
      FAKE_DEPLOY_DIR: sandbox.deployDir,
      FAKE_DB_PATH: sandbox.dbPath,
    };
    fs.writeFileSync(env.FAKE_SERVICE_STATE, 'active');
    const backupDir = path.join(sandbox.base, 'backup');
    const common = [
      '--synthetic', '--service', 'mcc-test.service',
      '--deploy-dir', sandbox.deployDir, '--db-path', sandbox.dbPath,
      '--staging-dir', root, '--public-spec-file', sandbox.publicSpec,
      '--service-ctl', fakeService,
    ];
    const applied = runScript(['--mode', 'apply', '--confirm', '--backup-dir', backupDir, ...common], env);
    assert.equal(applied.status, 0, applied.stderr || applied.stdout);
    const rolled = runScript(['--mode', 'rollback', '--confirm', '--rollback-mode', 'restore-backup', '--backup-dir', backupDir, ...common], env);
    assert.equal(rolled.status, 0, rolled.stderr || rolled.stdout);
    const result = JSON.parse(rolled.stdout);
    assert.equal(result.status, 'rolled_back');
    assert.equal(result.rollbackMode, 'restore-backup');
    assert.equal(JSON.parse(fs.readFileSync(sandbox.publicSpec, 'utf8')).info.version, '0.6.0');
    const db = new DatabaseSync(sandbox.dbPath);
    const columns = db.prepare('PRAGMA table_info(office_manager_messages)').all().map(c => c.name);
    assert.equal(columns.length, 7);
    assert.ok(!columns.includes('read_at'));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM office_manager_messages').get().n, 1);
    db.close();
  } finally {
    cleanup(sandbox.base);
  }
});

test('restore-backup rollback refuses after 0.6.1 accepted new writes', () => {
  const sandbox = setupSandbox();
  try {
    const fakeService = writeFakeService(sandbox.base);
    const env = {
      FAKE_SERVICE_STATE: path.join(sandbox.base, 'service-state.txt'),
      FAKE_DEPLOY_DIR: sandbox.deployDir,
      FAKE_DB_PATH: sandbox.dbPath,
    };
    fs.writeFileSync(env.FAKE_SERVICE_STATE, 'active');
    const backupDir = path.join(sandbox.base, 'backup');
    const common = [
      '--synthetic', '--service', 'mcc-test.service',
      '--deploy-dir', sandbox.deployDir, '--db-path', sandbox.dbPath,
      '--staging-dir', root, '--public-spec-file', sandbox.publicSpec,
      '--service-ctl', fakeService,
    ];
    const applied = runScript(['--mode', 'apply', '--confirm', '--backup-dir', backupDir, ...common], env);
    assert.equal(applied.status, 0, applied.stderr || applied.stdout);
    const db = new DatabaseSync(sandbox.dbPath);
    db.exec('PRAGMA foreign_keys=ON');
    db.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at,read_at) VALUES(?,?,?,?,?,?,?,?)')
      .run('msg2', 'm2', 'm1', 'k2', 'h2', 'new write after 0.6.1', 2000, 3000);
    db.close();
    const blocked = runScript(['--mode', 'rollback', '--confirm', '--rollback-mode', 'restore-backup', '--backup-dir', backupDir, ...common], env);
    assert.notEqual(blocked.status, 0);
    const failure = JSON.parse(blocked.stderr);
    assert.equal(failure.code, 'new_writes_present');
    assert.equal(JSON.parse(fs.readFileSync(sandbox.publicSpec, 'utf8')).info.version, '0.7.0');
    assert.equal(fs.readFileSync(env.FAKE_SERVICE_STATE, 'utf8').trim(), 'active');
    const check = new DatabaseSync(sandbox.dbPath);
    assert.equal(check.prepare("SELECT COUNT(*) AS n FROM office_manager_messages WHERE id='msg2'").get().n, 1);
    check.close();
  } finally {
    cleanup(sandbox.base);
  }
});
