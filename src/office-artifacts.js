import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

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

function artifactClaimTtlMs() {
  return positiveIntEnv('MCC_ARTIFACT_CLAIM_TTL_MS', 30 * 60 * 1000);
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
  // A download claim is intentionally separate from deletion state. A failed or
  // aborted HTTP transfer releases the claim and leaves the artifact retryable;
  // only a complete server-side transfer commits deleted_at/downloaded_at.
  db.exec(`CREATE TABLE IF NOT EXISTS office_artifact_downloads (
    artifact_id TEXT PRIMARY KEY REFERENCES office_artifacts(id),
    claim_id TEXT NOT NULL,
    claimed_by TEXT NOT NULL,
    claimed_at INTEGER NOT NULL
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS office_artifact_downloads_claim ON office_artifact_downloads(claimed_at)');
}

function safeFilename(name) {
  const base = path.basename(String(name || '').replace(/\\/g, '/'));
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 180);
  return clean || 'artifact.bin';
}

function releaseStaleClaims(db, now) {
  db.prepare('DELETE FROM office_artifact_downloads WHERE claimed_at<=?').run(now - artifactClaimTtlMs());
}

function deleteArtifactFile(db, root, row, now, downloadedBy = null) {
  db.prepare('DELETE FROM office_artifact_downloads WHERE artifact_id=?').run(row.id);
  db.prepare(`UPDATE office_artifacts
    SET deleted_at=?, downloaded_at=COALESCE(downloaded_at,?), downloaded_by=COALESCE(downloaded_by,?)
    WHERE id=?`).run(now, now, downloadedBy, row.id);
  try { fs.rmSync(path.join(root, row.id + '.bin'), { force: true }); } catch { /* ignore */ }
}

export function sweepExpiredArtifacts(db, root, now = Date.now()) {
  releaseStaleClaims(db, now);
  const rows = db.prepare(`SELECT * FROM office_artifacts
    WHERE deleted_at IS NULL AND expires_at<=?
      AND NOT EXISTS (SELECT 1 FROM office_artifact_downloads d WHERE d.artifact_id=office_artifacts.id)`).all(now);
  for (const row of rows) deleteArtifactFile(db, root, row, now);
  const deleted = db.prepare('SELECT id FROM office_artifacts WHERE deleted_at IS NOT NULL').all();
  for (const row of deleted) {
    try { fs.rmSync(path.join(root, row.id + '.bin'), { force: true }); } catch { /* ignore */ }
  }
  return rows.length;
}

export async function receiveArtifact({ req, office, dataDir, actor, query }) {
  const root = artifactRoot(dataDir);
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
  try {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  } catch {
    throw Object.assign(new Error('artifact storage unavailable'), { status: 500 });
  }
  const id = randomUUID();
  const tmp = path.join(root, '.' + id + '.tmp');
  const final = path.join(root, id + '.bin');
  let finalWritten = false;
  let rowInserted = false;
  try {
    const hash = createHash('sha256');
    let size = 0;
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length;
        if (size > max || size > declared) {
          callback(Object.assign(new Error('artifact too large'), { status: 413 }));
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    const out = fs.createWriteStream(tmp, { mode: 0o600 });
    // pipeline owns errors on the request, the limiter and the disk stream, so
    // open/write failures cannot become unhandled 'error' events and the temp
    // file is closed before cleanup below.
    await pipeline(req, limiter, out);
    if (size !== declared) throw Object.assign(new Error('incomplete upload'), { status: 400 });
    const now = office.clock();
    const expiresAt = now + artifactTtlMs();
    const sha256 = hash.digest('hex');
    try {
      fs.renameSync(tmp, final);
      finalWritten = true;
    } catch {
      throw Object.assign(new Error('artifact storage unavailable'), { status: 500 });
    }
    try {
      office.db.prepare(`INSERT INTO office_artifacts
        (id,uploader_id,task_id,filename,size,sha256,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(id, actor, taskId, filename, size, sha256, now, expiresAt);
      rowInserted = true;
    } catch {
      throw Object.assign(new Error('artifact storage unavailable'), { status: 500 });
    }
    try { office.event(actor, 'artifact.uploaded', id); } catch { /* metadata is already durable */ }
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
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    if (finalWritten && !rowInserted) {
      try { fs.rmSync(final, { force: true }); } catch { /* ignore */ }
    }
    if (error?.status) throw error;
    // Never expose filesystem paths or OS error details to the caller.
    throw Object.assign(new Error('artifact upload failed'), { status: 500 });
  }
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
  const now = office.clock();
  releaseStaleClaims(office.db, now);
  const row = office.db.prepare('SELECT * FROM office_artifacts WHERE id=?').get(id);
  if (!row || row.deleted_at != null) throw Object.assign(new Error('artifact not found'), { status: 404 });
  if (row.expires_at <= now) {
    const active = office.db.prepare('SELECT 1 AS present FROM office_artifact_downloads WHERE artifact_id=?').get(row.id);
    if (!active) deleteArtifactFile(office.db, root, row, now);
    throw Object.assign(new Error('artifact expired'), { status: 404 });
  }
  if (!canAccessArtifact(office, actor, row)) throw Object.assign(new Error('artifact permission denied'), { status: 403 });
  const absPath = path.join(root, row.id + '.bin');
  let stat;
  try { stat = fs.statSync(absPath); } catch { throw Object.assign(new Error('artifact file missing'), { status: 404 }); }
  if (!stat.isFile() || stat.size !== row.size) throw Object.assign(new Error('artifact file invalid'), { status: 500 });
  const deleteAfterSend = row.uploader_id !== actor;
  let claimId = null;
  if (deleteAfterSend) {
    // Claim without changing deletion state. Only one non-uploader can be in
    // flight; an aborted transfer releases this row so the same manager can
    // retry and the artifact remains until TTL or a complete transfer.
    claimId = randomUUID();
    const claimed = office.db.prepare(`INSERT OR IGNORE INTO office_artifact_downloads
      (artifact_id,claim_id,claimed_by,claimed_at) VALUES(?,?,?,?)`).run(row.id, claimId, actor, now);
    if (claimed.changes !== 1) throw Object.assign(new Error('artifact already being received'), { status: 404 });
  }
  return {
    row,
    absPath,
    size: stat.size,
    filename: row.filename,
    deleteAfterSend,
    claimId,
  };
}

export function releaseArtifactDownload({ office, row, actor, claimId }) {
  if (!claimId) return false;
  const released = office.db.prepare(`DELETE FROM office_artifact_downloads
    WHERE artifact_id=? AND claim_id=? AND claimed_by=?`).run(row.id, claimId, actor);
  return released.changes === 1;
}

export function completeArtifactDownload({ office, dataDir, row, actor, deleteAfterSend, claimId }) {
  const root = artifactRoot(dataDir);
  const now = office.clock();
  if (deleteAfterSend) {
    const consumed = office.tx(() => {
      const current = office.db.prepare('SELECT id,deleted_at FROM office_artifacts WHERE id=?').get(row.id);
      if (!current || current.deleted_at != null) return false;
      const claim = office.db.prepare(`SELECT claim_id FROM office_artifact_downloads
        WHERE artifact_id=? AND claim_id=? AND claimed_by=?`).get(row.id, claimId, actor);
      if (!claim) return false;
      const updated = office.db.prepare(`UPDATE office_artifacts
        SET deleted_at=?, downloaded_at=COALESCE(downloaded_at,?), downloaded_by=COALESCE(downloaded_by,?)
        WHERE id=? AND deleted_at IS NULL`).run(now, now, actor, row.id);
      if (updated.changes !== 1) return false;
      office.db.prepare('DELETE FROM office_artifact_downloads WHERE artifact_id=? AND claim_id=?').run(row.id, claimId);
      return true;
    });
    if (!consumed) throw Object.assign(new Error('artifact claim lost'), { status: 409 });
    try { fs.rmSync(path.join(root, row.id + '.bin'), { force: true }); } catch { /* orphan sweep retries */ }
    try { office.event(actor, 'artifact.received', row.id); } catch { /* consumption is already durable */ }
    return { consumed: true };
  }
  office.db.prepare(`UPDATE office_artifacts
    SET downloaded_at=COALESCE(downloaded_at,?), downloaded_by=COALESCE(downloaded_by,?)
    WHERE id=? AND deleted_at IS NULL`).run(now, actor, row.id);
  return { consumed: false };
}
