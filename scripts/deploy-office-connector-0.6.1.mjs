#!/usr/bin/env node
// Safe, auditable deployment helper for the MCC Office connector 0.6.0 -> 0.6.1
// message-inbox candidate. Runs on the target host only; it never opens an SSH
// connection, never reads credentials, and only changes the four allowlisted
// connector files plus the additive office_manager_messages.read_at migration.
//
// Default mode is read-only preflight. apply/rollback require --confirm.
// Production DB path is pinned to the known company-cloud database unless
// --allow-custom-db-path is explicitly supplied (or --synthetic is used).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BASELINE_VERSION = '0.6.0';
export const CANDIDATE_VERSION = '0.7.0';
export const KNOWN_DB_PATH = '/var/lib/mcc-company-cloud/data/command-center.db';
export const DEFAULT_PUBLIC_SPEC_URL = 'https://mcc.techcircuit.site/mcc-office-connector.openapi.json';

// LF-normalized SHA-256 of the deployed snapshot in
// .campus-runtime/deploy-connector-lease/ (the three runtime files and schema).
export const BASELINE_FILES = {
  'src/office-cloud-connector.js': '3a37d8a18a35d7c26def4710ab8fe1ad18ca3171cb6629891916e37a945c9da1',
  'src/office-routes.js': 'b532f1ad18b2f29d87934c4f232d533724f65aa499530f0fcbe9530a00140cc2',
  'src/office-scheduler.js': '115249626bfc540d615e1e5bf5691f1851e9620b345ef5f7b9ae4aa29b353a9a',
  'public/mcc-office-connector.openapi.json': '1b646f7722a58ca30d82d119485af9378a70179a191a37941a53bbce75f65380',
};

// LF-normalized SHA-256 of the candidate files in this worktree.
export const CANDIDATE_FILES = {
  'src/office-cloud-connector.js': '7680c61b32baae0e6369633f1656a5784ac4e8e88188ba94854b5f46b77d62a7',
  'src/office-routes.js': 'ca496e9d49e8c242ef3997031a1ea34145fa023cb086193279521475fc387702',
  'src/office-scheduler.js': '24a034b46bd9e4621a80e0cd376e5afd2f7ea11bc78dbade6b77fdaf133f75cc',
  'public/mcc-office-connector.openapi.json': '77be85f032a3d70fcb0b563a3c5a6a18f3aab4c3c6e2450b7056b866d9da9793',
};

export const BASELINE_OPERATIONS = {
  '/api/office/worker/self': { get: 'checkOfficeConnectorIdentity' },
  '/api/office/worker/connector/claim': { post: 'claimOfficeTask' },
  '/api/office/worker/connector/jobs/{id}/complete': { post: 'completeOfficeTask' },
  '/api/office/worker/manager': { get: 'getManagerOfficeScope' },
  '/api/office/worker/manager/jobs': { post: 'createManagedOfficeTask' },
  '/api/office/worker/manager/jobs/{id}/cancel': { post: 'cancelManagedOfficeTask' },
  '/api/office/worker/manager/members/{id}/dismiss': { post: 'dismissManagedMember' },
};

export const CANDIDATE_OPERATIONS = {
  ...BASELINE_OPERATIONS,
  '/api/office/worker/connector/messages': { get: 'readOfficeMessages', post: 'sendOfficeMessage' },
  '/api/office/worker/connector/messages/{id}/read': { post: 'markOfficeMessageRead' },
  '/api/office/worker/connector/artifacts': { get: 'listOfficeArtifacts', post: 'uploadOfficeArtifact' },
  '/api/office/worker/connector/artifacts/{id}': { get: 'downloadOfficeArtifact' },
};

const REQUIRED_TABLES = ['office_companies', 'office_departments', 'office_members', 'office_jobs', 'office_manager_messages'];
const ACTIVE_JOB_STATES = ['leased', 'running', 'uncertain'];

function fail(message, code = 'deploy_error') {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function lfHash(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  const normalized = Buffer.from(buffer.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  return createHash('sha256').update(normalized).digest('hex');
}

function fileLfHash(file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail(`missing file: ${file}`, 'missing_file');
  return lfHash(fs.readFileSync(file));
}

function rawHash(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function operationsOf(spec) {
  const result = {};
  for (const [route, item] of Object.entries(spec?.paths ?? {})) {
    const methods = {};
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (operation && typeof operation === 'object' && 'operationId' in operation) {
        methods[method.toLowerCase()] = operation.operationId;
      }
    }
    result[route] = methods;
  }
  return result;
}

function sortedOperations(operations) {
  const out = {};
  for (const route of Object.keys(operations).sort()) {
    out[route] = {};
    for (const method of Object.keys(operations[route]).sort()) {
      out[route][method] = operations[route][method];
    }
  }
  return out;
}

function verifySpec(spec, expectedVersion, expectedOperations, label) {
  if (!spec || typeof spec !== 'object') fail(`${label}: invalid OpenAPI JSON`, 'bad_spec');
  if (spec.info?.version !== expectedVersion) {
    fail(`${label}: expected OpenAPI version ${expectedVersion}, got ${spec.info?.version}`, 'bad_spec');
  }
  const actual = sortedOperations(operationsOf(spec));
  const expected = sortedOperations(expectedOperations);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: operation contract mismatch; expected ${Object.keys(expected).length} paths, got ${Object.keys(actual).length}`, 'bad_spec');
  }
  return actual;
}

async function readPublicSpec(opts) {
  if (opts.publicSpecFile) {
    const file = path.resolve(opts.publicSpecFile);
    if (!fs.existsSync(file)) fail(`missing public spec file: ${file}`, 'bad_spec');
    const text = fs.readFileSync(file, 'utf8');
    return { spec: JSON.parse(text), hash: lfHash(text), source: file };
  }
  const url = opts.publicSpecUrl || DEFAULT_PUBLIC_SPEC_URL;
  let lastError = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      const response = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'follow' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      return { spec: JSON.parse(text), hash: lfHash(text), source: url };
    } catch (error) {
      lastError = error;
      if (attempt < 5) await sleep(800);
    }
  }
  fail(`cannot read public OpenAPI from ${url}: ${lastError?.message || lastError}`, 'public_spec_unreachable');
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function verifyFiles(root, expectedFiles, label) {
  const result = {};
  for (const [relative, expected] of Object.entries(expectedFiles)) {
    const file = path.join(root, relative);
    const actual = fileLfHash(file);
    if (actual !== expected) fail(`${label}: hash mismatch for ${relative}: expected ${expected}, got ${actual}`, 'hash_mismatch');
    result[relative] = { sha256: actual, bytes: fs.statSync(file).size };
  }
  return result;
}

function serviceCtl(opts, args, { allowFailure = false } = {}) {
  const ctl = opts.serviceCtl;
  let command = 'systemctl';
  let commandArgs = args;
  if (ctl) {
    if (/\.(?:mjs|js|cjs)$/i.test(ctl)) {
      command = process.execPath;
      commandArgs = [ctl, ...args];
    } else {
      command = ctl;
    }
  }
  const result = spawnSync(command, commandArgs, { encoding: 'utf8' });
  if (result.error) fail(`service control failed: ${result.error.message}`, 'service_control');
  if (!allowFailure && result.status !== 0) {
    fail(`service control "${args.join(' ')}" failed (${result.status}): ${(result.stderr || result.stdout || '').trim()}`, 'service_control');
  }
  return result;
}

function serviceShow(opts) {
  const result = serviceCtl(opts, ['show', opts.service, '-p', 'LoadState', '-p', 'ActiveState', '-p', 'SubState', '-p', 'WorkingDirectory', '-p', 'ExecStart', '--no-pager']);
  const fields = {};
  for (const line of String(result.stdout || '').split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index > 0) fields[line.slice(0, index)] = line.slice(index + 1);
  }
  return fields;
}

function serviceIsActive(opts) {
  const result = serviceCtl(opts, ['is-active', '--quiet', opts.service], { allowFailure: true });
  return result.status === 0;
}

async function waitService(opts, active, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (serviceIsActive(opts) === active) return;
    if (Date.now() >= deadline) fail(`service ${opts.service} did not become ${active ? 'active' : 'inactive'} within ${timeoutMs}ms`, 'service_control');
    await sleep(500);
  }
}

function verifyServiceIdentity(opts) {
  if (opts.skipServiceCheck) {
    if (!opts.synthetic) fail('--skip-service-check is only allowed with --synthetic', 'service_identity');
    return { skipped: true };
  }
  if (!opts.service) fail('--service is required unless --synthetic --skip-service-check is used', 'service_identity');
  const fields = serviceShow(opts);
  if (fields.LoadState !== 'loaded') fail(`service ${opts.service} is not loaded (${fields.LoadState || 'unknown'})`, 'service_identity');
  if (fields.ActiveState !== 'active') fail(`service ${opts.service} is not active (${fields.ActiveState || 'unknown'}/${fields.SubState || 'unknown'})`, 'service_identity');
  const workingDirectory = (fields.WorkingDirectory || '').replace(/\/+$/, '');
  const deployDir = path.resolve(opts.deployDir);
  if (workingDirectory) {
    if (workingDirectory !== deployDir) fail(`service WorkingDirectory ${workingDirectory} does not match --deploy-dir ${deployDir}`, 'service_identity');
  } else if (!String(fields.ExecStart || '').includes(deployDir)) {
    fail(`cannot verify service ${opts.service} uses --deploy-dir ${deployDir}`, 'service_identity');
  }
  return { skipped: false, workingDirectory: workingDirectory || null };
}

function openDb(dbPath, { readOnly = false } = {}) {
  if (!fs.existsSync(dbPath)) fail(`database does not exist: ${dbPath}`, 'db_missing');
  const db = new DatabaseSync(dbPath, readOnly ? { readOnly: true } : {});
  db.exec('PRAGMA busy_timeout=5000');
  db.exec('PRAGMA foreign_keys=ON');
  return db;
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info("${table}")`).all().map(row => row.name);
}

function inspectDb(db) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  for (const table of REQUIRED_TABLES) if (!tables.has(table)) fail(`database is missing required table ${table}`, 'wrong_db');
  const members = db.prepare('SELECT * FROM office_members ORDER BY id').all();
  const jobs = db.prepare('SELECT * FROM office_jobs ORDER BY id').all();
  if (members.length === 0) fail('office_members is empty; refusing to treat this as the active Muse company database', 'wrong_db');
  const companyCount = db.prepare('SELECT COUNT(*) AS n FROM office_companies').get().n;
  const departmentCount = db.prepare('SELECT COUNT(*) AS n FROM office_departments').get().n;
  if (companyCount === 0 || departmentCount === 0) {
    fail('office_companies/office_departments is empty; refusing to treat this as the active Muse company database', 'wrong_db');
  }
  const active = {};
  for (const row of db.prepare(`SELECT state, COUNT(*) AS n FROM office_jobs WHERE state IN (${ACTIVE_JOB_STATES.map(() => '?').join(',')}) GROUP BY state`).all(...ACTIVE_JOB_STATES)) {
    active[row.state] = row.n;
  }
  const queued = db.prepare("SELECT COUNT(*) AS n FROM office_jobs WHERE state='queued'").get().n;
  const messages = db.prepare('SELECT COUNT(*) AS n FROM office_manager_messages').get().n;
  const messageColumns = tableColumns(db, 'office_manager_messages');
  const messageRows = db.prepare('SELECT * FROM office_manager_messages ORDER BY id').all();
  const messageIds = messageRows.map(row => row.id);
  const messageDigest = createHash('sha256')
    .update(JSON.stringify(messageRows.map(row => ({
      id: row.id, sender_id: row.sender_id, recipient_id: row.recipient_id,
      dedupe_key: row.dedupe_key, request_hash: row.request_hash,
      content: row.content, created_at: row.created_at,
    })))).digest('hex');
  const readReceiptCount = messageColumns.includes('read_at')
    ? db.prepare('SELECT COUNT(*) AS n FROM office_manager_messages WHERE read_at IS NOT NULL').get().n
    : 0;
  const identityDigest = createHash('sha256')
    .update(JSON.stringify(members.map(member => ({
      id: member.id, provider_id: member.provider_id, muse_uuid: member.muse_uuid,
      name: member.name, home_department: member.home_department, role: member.role,
      token_hash: member.token_hash, enabled: member.enabled,
    })))).digest('hex');
  const jobIds = jobs.map(job => job.id);
  const jobStates = Object.fromEntries(jobs.map(job => [job.id, job.state]));
  return {
    tables: [...tables].sort(),
    memberCount: members.length,
    companyCount,
    departmentCount,
    jobCount: jobs.length,
    jobIds,
    jobStates,
    queued,
    active,
    messageCount: messages,
    messageIds,
    messageDigest,
    readReceiptCount,
    messageColumns,
    identityDigest,
  };
}

function activeTotal(summary) {
  return Object.values(summary.active).reduce((sum, n) => sum + n, 0);
}

function assertIdle(summary, opts = {}) {
  if (activeTotal(summary) > 0 && !opts.allowActive) {
    fail(`active office tasks exist (${JSON.stringify(summary.active)}); refusing to stop service. Reconcile leased/running/uncertain tasks first.`, 'active_tasks');
  }
}

function lockAndCheckIdle(opts) {
  const db = openDb(opts.dbPath);
  try {
    db.exec('BEGIN IMMEDIATE');
    const summary = inspectDb(db);
    assertIdle(summary, opts);
    return { db, summary };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
}

function releaseLock(lock, { commit = false } = {}) {
  try { lock.db.exec(commit ? 'COMMIT' : 'ROLLBACK'); } catch { /* ignore */ }
  try { lock.db.close(); } catch { /* ignore */ }
}

function backupDatabase(dbPath, backupPath) {
  if (fs.existsSync(backupPath)) fail(`backup path already exists: ${backupPath}`, 'backup_exists');
  fs.mkdirSync(path.dirname(backupPath), { recursive: true, mode: 0o700 });
  const db = openDb(dbPath);
  try {
    const escaped = backupPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}'`);
  } finally {
    db.close();
  }
  const backup = openDb(backupPath, { readOnly: true });
  try {
    const check = backup.prepare('PRAGMA integrity_check').get();
    const value = check?.integrity_check ?? Object.values(check ?? {})[0];
    if (value !== 'ok') fail(`backup integrity_check failed: ${value}`, 'backup_invalid');
    const summary = inspectDb(backup);
    return { path: backupPath, sha256: rawHash(backupPath), bytes: fs.statSync(backupPath).size, summary };
  } finally {
    backup.close();
  }
}

function copyFileAtomic(source, target) {
  if (!fs.existsSync(source)) fail(`source file missing: ${source}`, 'missing_file');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const mode = fs.existsSync(target) ? fs.statSync(target).mode & 0o777 : 0o644;
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    fs.writeFileSync(temp, fs.readFileSync(source), { mode });
    fs.chmodSync(temp, mode);
    fs.renameSync(temp, target);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

function verifySyntax(deployDir) {
  for (const relative of ['src/office-cloud-connector.js', 'src/office-routes.js', 'src/office-scheduler.js']) {
    const result = spawnSync(process.execPath, ['--check', path.join(deployDir, relative)], { encoding: 'utf8' });
    if (result.status !== 0) fail(`syntax check failed for ${relative}: ${(result.stderr || result.stdout || '').trim()}`, 'syntax_check');
  }
  JSON.parse(fs.readFileSync(path.join(deployDir, 'public/mcc-office-connector.openapi.json'), 'utf8'));
}

function syncPublicSpecAliases(deployDir) {
  const source = path.join(deployDir, 'public/mcc-office-connector.openapi.json');
  const aliasDir = path.join(deployDir, 'domain-specs');
  if (!fs.existsSync(aliasDir)) return;
  for (const relative of ['domain-specs/mcc.techcircuit.site.json', 'domain-specs/company.techcircuit.site.json']) {
    const target = path.join(deployDir, relative);
    if (fs.existsSync(target)) copyFileAtomic(source, target);
  }
}

function installFiles(deployDir, sourceRoot, expectedFiles, label) {
  const verified = verifyFiles(sourceRoot, expectedFiles, label);
  for (const relative of Object.keys(expectedFiles)) {
    copyFileAtomic(path.join(sourceRoot, relative), path.join(deployDir, relative));
  }
  verifyFiles(deployDir, expectedFiles, `${label} installed`);
  syncPublicSpecAliases(deployDir);
  verifySyntax(deployDir);
  return verified;
}

// 0.6.0 uses an unnamed seven-value INSERT, which fails once 0.6.1 adds the
// read_at column. The rollback variant keeps 0.6.0 semantics but names the
// seven columns explicitly, so it can run against the retained 8-column table
// without dropping read_at or any message accepted by 0.6.1.
export const LEGACY_MESSAGE_INSERT = "this.db.prepare('INSERT INTO office_manager_messages VALUES(?,?,?,?,?,?,?)').run(";
export const COMPAT_MESSAGE_INSERT = "this.db.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at) VALUES(?,?,?,?,?,?,?)').run(";

export function patchRollbackScheduler(deployDir) {
  const file = path.join(deployDir, 'src/office-scheduler.js');
  const source = fs.readFileSync(file, 'utf8');
  const occurrences = source.split(LEGACY_MESSAGE_INSERT).length - 1;
  if (occurrences !== 1) {
    fail(`rollback patch expected exactly one legacy unnamed message INSERT, found ${occurrences}`, 'rollback_patch');
  }
  const patched = source.replace(LEGACY_MESSAGE_INSERT, COMPAT_MESSAGE_INSERT);
  if (patched.includes(LEGACY_MESSAGE_INSERT)) fail('rollback patch left an unnamed message INSERT', 'rollback_patch');
  fs.writeFileSync(file, patched, { mode: fs.statSync(file).mode & 0o777 });
  verifySyntax(deployDir);
  return {
    file: 'src/office-scheduler.js',
    changed: true,
    patchedSha256: fileLfHash(file),
    explicitColumns: 'id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at',
  };
}

function assertNoNewWrites(current, backup) {
  const changed = current.identityDigest !== backup.identityDigest
    || current.memberCount !== backup.memberCount
    || JSON.stringify(current.jobIds) !== JSON.stringify(backup.jobIds)
    || JSON.stringify(current.jobStates) !== JSON.stringify(backup.jobStates)
    || current.messageCount !== backup.messageCount
    || JSON.stringify(current.messageIds) !== JSON.stringify(backup.messageIds)
    || current.messageDigest !== backup.messageDigest
    || current.readReceiptCount > 0;
  if (changed) {
    fail('0.6.1 accepted new writes or state changes after the backup; refusing to restore the old DB backup because it would swallow new messages/tasks. Use column-name compatible rollback or restore only before writes reopen.', 'new_writes_present');
  }
}

function verifyPostStartDb(opts, before, expectedVersion, { allowReadAt = false, keepReadAt = false } = {}) {
  const db = openDb(opts.dbPath, { readOnly: true });
  try {
    const after = inspectDb(db);
    if (after.memberCount !== before.memberCount || after.identityDigest !== before.identityDigest) {
      fail('member identities changed during deployment', 'post_check');
    }
    for (const id of before.jobIds) {
      if (!after.jobIds.includes(id)) fail(`existing job disappeared during deployment: ${id}`, 'post_check');
    }
    if (after.jobCount < before.jobCount) fail(`job count decreased during deployment: ${before.jobCount} -> ${after.jobCount}`, 'post_check');
    if (expectedVersion === CANDIDATE_VERSION) {
      if (!after.messageColumns.includes('read_at')) fail('0.6.1 schema migration did not add read_at', 'post_check');
      const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='office_manager_messages'").all().map(row => row.name));
      for (const index of ['office_manager_messages_recipient_read', 'office_manager_messages_sender_created']) {
        if (!indexes.has(index)) fail(`missing message index ${index}`, 'post_check');
      }
      if (after.messageCount < before.messageCount) fail('message count decreased during deployment', 'post_check');
    } else {
      if (after.messageColumns.includes('read_at')) {
        if (!allowReadAt && !keepReadAt) fail('rollback did not restore the seven-column message table', 'post_check');
      } else if (keepReadAt) {
        fail('compatible rollback unexpectedly removed read_at', 'post_check');
      }
      if (after.messageCount < before.messageCount) fail('message count decreased during rollback', 'post_check');
    }
    return after;
  } finally {
    db.close();
  }
}

async function verifyPublicSpec(opts, expectedVersion, expectedOperations, expectedHash, label) {
  const deadline = Date.now() + 15000;
  let lastError = null;
  for (;;) {
    try {
      const result = await readPublicSpec(opts);
      verifySpec(result.spec, expectedVersion, expectedOperations, label);
      if (result.hash !== expectedHash) fail(`${label}: public spec hash ${result.hash} does not match ${expectedHash}`, 'bad_spec');
      return { source: result.source, sha256: result.hash };
    } catch (error) {
      lastError = error;
      if (Date.now() >= deadline) throw error;
      await sleep(1000);
    }
  }
}

function backupRuntimeFiles(opts, backupDir) {
  const filesDir = path.join(backupDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });
  for (const relative of Object.keys(BASELINE_FILES)) {
    copyFileAtomic(path.join(opts.deployDir, relative), path.join(filesDir, relative));
  }
  verifyFiles(filesDir, BASELINE_FILES, 'baseline backup');
  return filesDir;
}

function restoreRuntimeFiles(deployDir, sourceRoot, expectedFiles, label) {
  return installFiles(deployDir, sourceRoot, expectedFiles, label);
}

async function preflight(opts, { expectVersion = BASELINE_VERSION } = {}) {
  if (!opts.deployDir) fail('--deploy-dir is required', 'args');
  const targetExpected = expectVersion === BASELINE_VERSION ? BASELINE_FILES : CANDIDATE_FILES;
  const targetFiles = verifyFiles(opts.deployDir, targetExpected, `${expectVersion} target`);
  const staging = verifyFiles(opts.stagingDir, CANDIDATE_FILES, 'candidate staging');
  const publicSpec = await readPublicSpec(opts);
  verifySpec(publicSpec.spec, expectVersion,
    expectVersion === BASELINE_VERSION ? BASELINE_OPERATIONS : CANDIDATE_OPERATIONS,
    `${expectVersion} public spec`);
  if (publicSpec.hash !== targetExpected['public/mcc-office-connector.openapi.json']) {
    fail(`${expectVersion} public spec hash mismatch: ${publicSpec.hash}`, 'bad_spec');
  }
  const service = verifyServiceIdentity(opts);
  const db = openDb(opts.dbPath, { readOnly: true });
  let summary;
  try {
    summary = inspectDb(db);
  } finally {
    db.close();
  }
  if (expectVersion === BASELINE_VERSION) {
    if (summary.messageColumns.includes('read_at')) fail('office_manager_messages already has read_at; refusing to re-apply 0.6.1', 'already_migrated');
    assertIdle(summary, opts);
  } else {
    assertIdle(summary, opts);
  }
  return { version: expectVersion, targetFiles, staging, publicSpec: { source: publicSpec.source, sha256: publicSpec.hash }, service, summary };
}

function ensureBackupDir(backupDir) {
  if (!backupDir) fail('--backup-dir is required', 'args');
  if (fs.existsSync(backupDir)) {
    if (!fs.statSync(backupDir).isDirectory() || fs.readdirSync(backupDir).length > 0) fail(`backup dir must be new or empty: ${backupDir}`, 'backup_exists');
  } else {
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  }
}

async function apply(opts) {
  if (!opts.confirm) fail('apply requires --confirm', 'confirm');
  ensureBackupDir(opts.backupDir);
  const pre = await preflight(opts, { expectVersion: BASELINE_VERSION });
  const lock = lockAndCheckIdle(opts);
  let stopped = false;
  try {
    // Keep the SQLite write lock held while stopping the service so no worker
    // can claim/transition a task between the idle check and service shutdown.
    serviceCtl(opts, ['stop', opts.service]);
    await waitService(opts, false);
    stopped = true;
    releaseLock(lock);
  } catch (error) {
    if (!stopped) releaseLock(lock);
    throw error;
  }
  let backup = null;
  let installed = false;
  try {
    const filesDir = backupRuntimeFiles(opts, opts.backupDir);
    backup = backupDatabase(opts.dbPath, path.join(opts.backupDir, 'command-center.before-0.6.1.sqlite3'));
    if (backup.summary.memberCount !== pre.summary.memberCount || backup.summary.identityDigest !== pre.summary.identityDigest) {
      fail('backup member summary does not match preflight summary', 'backup_invalid');
    }
    installFiles(opts.deployDir, opts.stagingDir, CANDIDATE_FILES, 'candidate install');
    installed = true;
    serviceCtl(opts, ['start', opts.service]);
    await waitService(opts, true);
    const publicSpec = await verifyPublicSpec(opts, CANDIDATE_VERSION, CANDIDATE_OPERATIONS, CANDIDATE_FILES['public/mcc-office-connector.openapi.json'], '0.6.1 public spec');
    // `systemctl start` returns as soon as the process is spawned; the additive
    // read_at migration runs inside the Node startup path. Wait for it instead
    // of racing the first post-start DB inspection.
    const dbDeadline = Date.now() + 20000;
    let after;
    for (;;) {
      try {
        after = verifyPostStartDb(opts, pre.summary, CANDIDATE_VERSION);
        break;
      } catch (error) {
        if (Date.now() >= dbDeadline) throw error;
        await sleep(500);
      }
    }
    const manifest = {
      deployedAt: new Date().toISOString(),
      version: CANDIDATE_VERSION,
      deployDir: opts.deployDir,
      service: opts.service,
      dbPath: opts.dbPath,
      backupDir: opts.backupDir,
      baselineFiles: BASELINE_FILES,
      candidateFiles: CANDIDATE_FILES,
      backup: { file: backup.path, sha256: backup.sha256, bytes: backup.bytes },
      preflight: pre.summary,
      allowActive: opts.allowActive === true,
      after,
      publicSpec,
      status: 'applied',
    };
    fs.writeFileSync(path.join(opts.backupDir, 'deployment.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    return manifest;
  } catch (error) {
    // Best-effort recovery: put the baseline files back with an explicit-column
    // message INSERT so old code can keep writing without dropping read_at or
    // any message accepted by 0.6.1.
    let recoveryError = null;
    try {
      if (serviceIsActive(opts)) {
        serviceCtl(opts, ['stop', opts.service]);
        await waitService(opts, false);
      }
      restoreRuntimeFiles(opts.deployDir, path.join(opts.backupDir, 'files'), BASELINE_FILES, 'baseline restore');
      patchRollbackScheduler(opts.deployDir);
      serviceCtl(opts, ['start', opts.service]);
      await waitService(opts, true);
      await verifyPublicSpec(opts, BASELINE_VERSION, BASELINE_OPERATIONS, BASELINE_FILES['public/mcc-office-connector.openapi.json'], '0.6.0 public spec');
      verifyPostStartDb(opts, pre.summary, BASELINE_VERSION, { allowReadAt: true });
    } catch (recoverFailure) {
      recoveryError = recoverFailure;
    }
    const message = `${error.message}${recoveryError ? `; recovery also failed: ${recoveryError.message}` : '; baseline restored'}`;
    fail(message, error.code || 'apply_failed');
  }
}

async function rollback(opts) {
  if (!opts.confirm) fail('rollback requires --confirm', 'confirm');
  if (!opts.backupDir || !fs.existsSync(path.join(opts.backupDir, 'files'))) fail('rollback requires --backup-dir from a previous apply', 'args');
  if (!['compatible', 'restore-backup'].includes(opts.rollbackMode)) fail('invalid --rollback-mode', 'args');
  const pre = await preflight(opts, { expectVersion: CANDIDATE_VERSION });
  verifyFiles(path.join(opts.backupDir, 'files'), BASELINE_FILES, 'baseline backup');
  const backupDbFile = path.join(opts.backupDir, 'command-center.before-0.6.1.sqlite3');
  let restoreBackupSummary = null;
  if (opts.rollbackMode === 'restore-backup') {
    if (!fs.existsSync(backupDbFile)) fail('restore-backup requires the pre-apply DB backup', 'args');
    const backupDb = openDb(backupDbFile, { readOnly: true });
    try { restoreBackupSummary = inspectDb(backupDb); } finally { backupDb.close(); }
  }
  const lock = lockAndCheckIdle(opts);
  try {
    if (opts.rollbackMode === 'restore-backup') assertNoNewWrites(lock.summary, restoreBackupSummary);
    serviceCtl(opts, ['stop', opts.service]);
    await waitService(opts, false);
    releaseLock(lock);
  } catch (error) {
    releaseLock(lock);
    throw error;
  }
  const rollbackBackup = path.join(opts.backupDir, `command-center.before-rollback-${Date.now()}.sqlite3`);
  const currentDbBackup = backupDatabase(opts.dbPath, rollbackBackup);
  const currentFilesDir = path.join(opts.backupDir, `candidate-files-${Date.now()}`);
  fs.mkdirSync(currentFilesDir, { recursive: true, mode: 0o700 });
  for (const relative of Object.keys(CANDIDATE_FILES)) {
    copyFileAtomic(path.join(opts.deployDir, relative), path.join(currentFilesDir, relative));
  }
  let restored = false;
  try {
    restoreRuntimeFiles(opts.deployDir, path.join(opts.backupDir, 'files'), BASELINE_FILES, 'baseline rollback');
    restored = true;
    let patch = null;
    if (opts.rollbackMode === 'restore-backup') {
      copyFileAtomic(backupDbFile, opts.dbPath);
      for (const suffix of ['-wal', '-shm']) {
        try { fs.rmSync(opts.dbPath + suffix, { force: true }); } catch { /* ignore */ }
      }
    } else {
      patch = patchRollbackScheduler(opts.deployDir);
    }
    serviceCtl(opts, ['start', opts.service]);
    await waitService(opts, true);
    const publicSpec = await verifyPublicSpec(opts, BASELINE_VERSION, BASELINE_OPERATIONS, BASELINE_FILES['public/mcc-office-connector.openapi.json'], '0.6.0 public spec');
    const after = verifyPostStartDb(opts, pre.summary, BASELINE_VERSION, {
      keepReadAt: opts.rollbackMode === 'compatible' && pre.summary.messageColumns.includes('read_at'),
    });
    const manifest = {
      rolledBackAt: new Date().toISOString(),
      version: BASELINE_VERSION,
      rollbackMode: opts.rollbackMode,
      deployDir: opts.deployDir,
      service: opts.service,
      dbPath: opts.dbPath,
      backupDir: opts.backupDir,
      preRollbackDbBackup: { file: currentDbBackup.path, sha256: currentDbBackup.sha256 },
      candidateFilesBackup: currentFilesDir,
      rollbackPatch: patch,
      restoredDbBackup: opts.rollbackMode === 'restore-backup' ? { file: backupDbFile, sha256: rawHash(backupDbFile) } : null,
      after,
      publicSpec,
      status: 'rolled_back',
    };
    fs.writeFileSync(path.join(opts.backupDir, `rollback-${Date.now()}.json`), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    return manifest;
  } catch (error) {
    let recoveryError = null;
    try {
      if (serviceIsActive(opts)) {
        serviceCtl(opts, ['stop', opts.service]);
        await waitService(opts, false);
      }
      restoreRuntimeFiles(opts.deployDir, currentFilesDir, CANDIDATE_FILES, 'candidate restore');
      serviceCtl(opts, ['start', opts.service]);
      await waitService(opts, true);
    } catch (recoverFailure) { recoveryError = recoverFailure; }
    fail(`${error.message}${recoveryError ? `; re-start failed: ${recoveryError.message}` : ''}`, error.code || 'rollback_failed');
  }
}

function parseArgs(argv) {
  const opts = {
    mode: 'preflight',
    rollbackMode: 'compatible',
    synthetic: false,
    skipServiceCheck: false,
    allowActive: false,
    confirm: false,
    allowCustomDbPath: false,
    publicSpecUrl: DEFAULT_PUBLIC_SPEC_URL,
    dbPath: KNOWN_DB_PATH,
    stagingDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) fail(`missing value for ${arg}`, 'args');
      return argv[++i];
    };
    if (arg === '--mode') opts.mode = value();
    else if (arg === '--service') opts.service = value();
    else if (arg === '--deploy-dir') opts.deployDir = path.resolve(value());
    else if (arg === '--db-path') opts.dbPath = value();
    else if (arg === '--staging-dir') opts.stagingDir = path.resolve(value());
    else if (arg === '--backup-dir') opts.backupDir = path.resolve(value());
    else if (arg === '--public-spec-url') opts.publicSpecUrl = value();
    else if (arg === '--public-spec-file') opts.publicSpecFile = path.resolve(value());
    else if (arg === '--service-ctl') opts.serviceCtl = path.resolve(value());
    else if (arg === '--rollback-mode') opts.rollbackMode = value();
    else if (arg === '--synthetic') opts.synthetic = true;
    else if (arg === '--skip-service-check') opts.skipServiceCheck = true;
    else if (arg === '--allow-active') opts.allowActive = true;
    else if (arg === '--confirm') opts.confirm = true;
    else if (arg === '--allow-custom-db-path') opts.allowCustomDbPath = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else fail(`unknown argument: ${arg}`, 'args');
  }
  if (!['preflight', 'apply', 'rollback'].includes(opts.mode)) fail(`invalid --mode: ${opts.mode}`, 'args');
  if (!['compatible', 'restore-backup'].includes(opts.rollbackMode)) fail(`invalid --rollback-mode: ${opts.rollbackMode}`, 'args');
  if (!opts.synthetic && !opts.allowCustomDbPath && path.resolve(opts.dbPath) !== KNOWN_DB_PATH) {
    fail(`production DB path must be ${KNOWN_DB_PATH} unless --allow-custom-db-path is explicitly supplied`, 'wrong_db');
  }
  return opts;
}

function usage() {
  return [
    'Usage: node scripts/deploy-office-connector-0.6.1.mjs [options]',
    '  --mode preflight|apply|rollback   default preflight (read-only)',
    '  --service <systemd-unit>          required (except synthetic skip-service-check)',
    '  --deploy-dir <dir>                remote app directory containing src/ and public/',
    '  --db-path <file>                  default /var/lib/mcc-company-cloud/data/command-center.db',
    '  --staging-dir <dir>               candidate root (default: this worktree)',
    '  --backup-dir <dir>                new/empty directory for backup and manifest',
    '  --public-spec-url <url>           default https://mcc.techcircuit.site/mcc-office-connector.openapi.json',
    '  --public-spec-file <file>         use a local schema file instead of HTTPS (still hash-checked)',
    '  --service-ctl <file>              override systemctl for isolated tests',
    '  --rollback-mode compatible|restore-backup  default compatible (explicit-column 0.6.0 scheduler; keeps read_at/new messages)',
    '  --synthetic --skip-service-check  isolated DB/file precheck only; never for production',
    '  --allow-custom-db-path            explicitly allow a non-default DB path (not recommended)',
    '  --allow-active                    allow apply/rollback while leased/running/uncertain tasks exist (explicit override; backup and service stop still run)',
    '  --confirm                         required for apply and rollback',
  ].join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(usage()); return; }
  if (opts.mode === 'preflight') {
    const result = await preflight(opts, { expectVersion: BASELINE_VERSION });
    console.log(JSON.stringify({ mode: 'preflight', ok: true, ...result }, null, 2));
    return;
  }
  if (opts.mode === 'apply') {
    const result = await apply(opts);
    console.log(JSON.stringify({ mode: 'apply', ok: true, ...result }, null, 2));
    return;
  }
  const result = await rollback(opts);
  console.log(JSON.stringify({ mode: 'rollback', ok: true, ...result }, null, 2));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch(error => {
    console.error(JSON.stringify({ ok: false, code: error.code || 'error', error: error.message }, null, 2));
    process.exitCode = 1;
  });
}
