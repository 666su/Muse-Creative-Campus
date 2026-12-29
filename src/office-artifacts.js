import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

function positiveIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function artifactMaxBytes() {
  return positiveIntEnv('MCC_ARTIFACT_MAX_BYTES', 200 * 1024 * 1024);
}

export function artifactTtlMs() {
  return positiveIntEnv('MCC_ARTIFACT_TTL_MS', 24 * 60 * 60 * 1000);
}

export function artifactRoot(dataDir) {
  return path.join(dataDir, 'office-artifacts');
}

export function ensureArtifactSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS office_artifacts (
    id TEXT PRIMARY KEY,
    uploader_id TEXT NOT NULL REFERENCES office_members(id),
    task_id TEXT,
    filename TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    downloaded_at INTEGER,
    downloaded_by TEXT,
    deleted_at INTEGER
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS office_artifacts_expiry ON office_artifacts(deleted_at, expires_at)');
}

function safeFilename(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/'));
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180);
  return clean || 'artifact.bin';
}

function deleteArtifactFile(db, root, row, now, downloadedBy = null) {
  try { fs.rmSync(path.join(root, row.id + '.bin'), { force: true }); } catch { /* ignore */ }
  db.prepare(`UPDATE office_artifacts
    SET deleted_at=?, downloaded_at=COALESCE(downloaded_at,?), downloaded_by=COALESCE(downloaded_by,?)
    WHERE id=?`).run(now, now, downloadedBy, row.id);
}

export function sweepExpiredArtifacts(db, root, now = Date.now()) {
  const rows = db.prepare('SELECT * FROM office_artifacts WHERE deleted_at IS NULL AND expires_at<=?').all(now);
  for (const row of rows) deleteArtifactFile(db, root, row, now);
  const deleted = db.prepare('SELECT id FROM office_artifacts WHERE deleted_at IS NOT NULL').all();
  for (const row of deleted) {
    try { fs.rmSync(path.join(root, row.id + '.bin'), { force: true }); } catch { /* ignore */ }
  }
  return rows.length;
}

export async function receiveArtifact({ req, office, dataDir, actor, query }) {
  const root = artifactRoot(dataDir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  office.member(actor);
  const filename = safeFilename(query.name || req.headers['x-artifact-name']);
  const taskId = query.taskId ? String(query.taskId).trim().slice(0, 128) : null;
  if (taskId) {
    const job = office.db.prepare('SELECT requester,assigned_member,target_member FROM office_jobs WHERE id=?').get(taskId);
    if (!job) throw Object.assign(new Error('task not found'), { status: 404 });
    if (![job.requester, job.assigned_member, job.target_member].includes(actor)) {
      throw Object.assign(new Error('task permission denied'), { status: 403 });
    }
  }
  const declared = Number(req.headers['content-length']);
  const max = artifactMaxBytes();
  if (!Number.isFinite(declared) || declared <= 0) {
    throw Object.assign(new Error('Content-Length is required and must be positive'), { status: 411 });
  }
  if (declared > max) throw Object.assign(new Error('artifact too large'), { status: 413 });
  const id = randomUUID();
  const tmp = path.join(root, '.' + id + '.tmp');
  const final = path.join(root, id + '.bin');
  const hash = createHash('sha256');
  const out = fs.createWriteStream(tmp, { mode: 0o600 });
  let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > max || size > declared) throw Object.assign(new Error('artifact too large'), { status: 413 });
      hash.update(chunk);
      if (!out.write(chunk)) {
        await new Promise((resolve, reject) => {
          out.once('drain', resolve);
          out.once('error', reject);
        });
      }
    }
    if (size !== declared) throw Object.assign(new Error('incomplete upload'), { status: 400 });
    await new Promise((resolve, reject) => out.end(err => err ? reject(err) : resolve()));
  } catch (error) {
    out.destroy();
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
  const now = office.clock();
  const expiresAt = now + artifactTtlMs();
  const sha256 = hash.digest('hex');
  fs.renameSync(tmp, final);
  try {
    office.db.prepare(`INSERT INTO office_artifacts
      (id,uploader_id,task_id,filename,size,sha256,created_at,expires_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(id, actor, taskId, filename, size, sha256, now, expiresAt);
  } catch (error) {
    try { fs.rmSync(final, { force: true }); } catch { /* ignore */ }
    throw error;
  }
  office.event(actor, 'artifact.uploaded', id);
  return {
    id,
    uploaderId: actor,
    filename,
    size,
    sha256,
    taskId,
    createdAt: now,
    expiresAt,
    url: '/api/office/worker/connector/artifacts/' + id,
  };
}

export function canAccessArtifact(office, actor, row) {
  if (row.uploader_id === actor) return true;
  if (row.task_id) {
    const job = office.db.prepare('SELECT requester,assigned_member,target_member FROM office_jobs WHERE id=?').get(row.task_id);
    if (job && [job.requester, job.assigned_member, job.target_member].includes(actor)) return true;
    // Task-bound artifacts stay with the manager who dispatched the task and
    // the task's participants. Other managers in the same department must not
    // be able to consume or delete another manager's employee upload.
    return false;
  }
  try {
    const actorMember = office.member(actor);
    const uploader = office.db.prepare('SELECT * FROM office_members WHERE id=?').get(row.uploader_id);
    if (actorMember.role === 'manager' && uploader && office.managedEmployee(actorMember, uploader)) return true;
  } catch { /* not a manager or disabled */ }
  return false;
}

export function listAccessibleArtifacts(office, actor, query = {}) {
  office.member(actor);
  const taskId = query.taskId ? String(query.taskId).trim().slice(0, 128) : null;
  const now = office.clock();
  const rows = taskId
    ? office.db.prepare('SELECT * FROM office_artifacts WHERE deleted_at IS NULL AND expires_at>? AND task_id=? ORDER BY created_at DESC, id DESC LIMIT 100').all(now, taskId)
    : office.db.prepare('SELECT * FROM office_artifacts WHERE deleted_at IS NULL AND expires_at>? ORDER BY created_at DESC, id DESC LIMIT 100').all(now);
  return rows.filter(row => canAccessArtifact(office, actor, row)).map(row => ({
    id: row.id,
    filename: row.filename,
    size: row.size,
    sha256: row.sha256,
    uploaderId: row.uploader_id,
    taskId: row.task_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    downloadedAt: row.downloaded_at,
    downloadedBy: row.downloaded_by,
    url: '/api/office/worker/connector/artifacts/' + row.id,
  }));
}

export function openArtifactForDownload({ office, dataDir, actor, id }) {
  const root = artifactRoot(dataDir);
  const row = office.db.prepare('SELECT * FROM office_artifacts WHERE id=?').get(id);
  if (!row || row.deleted_at != null) throw Object.assign(new Error('artifact not found'), { status: 404 });
  const now = office.clock();
  if (row.expires_at <= now) {
    deleteArtifactFile(office.db, root, row, now);
    throw Object.assign(new Error('artifact expired'), { status: 404 });
  }
  if (!canAccessArtifact(office, actor, row)) throw Object.assign(new Error('artifact permission denied'), { status: 403 });
  const absPath = path.join(root, row.id + '.bin');
  let stat;
  try { stat = fs.statSync(absPath); } catch { throw Object.assign(new Error('artifact file missing'), { status: 404 }); }
  if (!stat.isFile() || stat.size !== row.size) throw Object.assign(new Error('artifact file invalid'), { status: 500 });
  const deleteAfterSend = row.uploader_id !== actor;
  if (deleteAfterSend) {
    // Claim the artifact before the first byte is sent so a concurrent or
    // immediate retry cannot receive the same file twice. The physical file
    // is removed when this response finishes (or by the orphan sweep).
    const now = office.clock();
    const claimed = office.db.prepare(`UPDATE office_artifacts
      SET deleted_at=?, downloaded_at=COALESCE(downloaded_at,?), downloaded_by=COALESCE(downloaded_by,?)
      WHERE id=? AND deleted_at IS NULL`).run(now, now, actor, row.id);
    if (claimed.changes !== 1) throw Object.assign(new Error('artifact already received'), { status: 404 });
  }
  return {
    row,
    absPath,
    size: stat.size,
    filename: row.filename,
    deleteAfterSend,
  };
}

export function finishArtifactDownload({ office, dataDir, row, actor, deleteAfterSend }) {
  const root = artifactRoot(dataDir);
  const now = office.clock();
  if (deleteAfterSend) {
    try { fs.rmSync(path.join(root, row.id + '.bin'), { force: true }); } catch { /* ignore */ }
    office.event(actor, 'artifact.received', row.id);
  } else {
    office.db.prepare(`UPDATE office_artifacts
      SET downloaded_at=COALESCE(downloaded_at,?), downloaded_by=COALESCE(downloaded_by,?)
      WHERE id=?`).run(now, actor, row.id);
  }
}
