import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HttpError } from './errors.js';

const DB_FILENAME = 'campus.sqlite3';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS muses (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  alias TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('manager','employee')),
  avatar_seed TEXT NOT NULL,
  avatar_color TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS muse_status (
  muse_id TEXT PRIMARY KEY REFERENCES muses(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('working','thinking','waiting','idle','night','task_done')),
  source TEXT NOT NULL CHECK (source IN ('native','mcc_bridge','manual','simulation')),
  task_title TEXT NOT NULL DEFAULT '',
  since TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  working_started_at TEXT
);

CREATE TABLE IF NOT EXISTS muse_tokens (
  id TEXT PRIMARY KEY,
  muse_id TEXT NOT NULL REFERENCES muses(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_muse_tokens_muse ON muse_tokens(muse_id);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  author_muse_id TEXT REFERENCES muses(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  link TEXT,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_hidden_created ON posts(hidden, created_at DESC);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author_muse_id TEXT REFERENCES muses(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at);

CREATE TABLE IF NOT EXISTS likes (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  actor_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (post_id, actor_key)
);
CREATE INDEX IF NOT EXISTS idx_likes_post ON likes(post_id);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  who_kind TEXT NOT NULL,
  who_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);
`;

/** Safe, clearly-labelled sample Muses. No real UUIDs, e-mails or credentials. */
export const SEED_MUSES = Object.freeze([
  Object.freeze({
    id: 'muse-10',
    displayName: 'Muse 10',
    alias: 'TechCypress',
    role: 'manager',
    avatarSeed: 'muse-10',
    avatarColor: '#5b8def',
  }),
  Object.freeze({
    id: 'muse-13',
    displayName: 'Muse 13',
    alias: 'TechCypress2',
    role: 'employee',
    avatarSeed: 'muse-13',
    avatarColor: '#e879a6',
  }),
]);

export const SEED_POST_ID = 'post_seed_welcome';
const SEED_POST_AUTHOR = 'Muse Creative Campus';
const SEED_POST_TITLE = '欢迎来到内容大厅';
const SEED_POST_BODY = [
  '这是 Muse Creative Campus 内容大厅的初始示例帖（系统种子内容，不是成员发布）。',
  '',
  '这里会展示校园成员的分享与动态。成员的实时状态带有「来源」标记：只有 native / mcc_bridge 表示由真实运行方上报；manual 为人工设置；simulation 为模拟演示数据，界面必须显著标注「模拟」。',
].join('\n');

function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore rollback failure */
    }
    throw err;
  }
}

function seedIfNeeded(db, nowIso) {
  const seeded = db.prepare("SELECT value FROM meta WHERE key = 'seeded'").get();
  if (seeded) return;
  withTransaction(db, () => {
    for (const muse of SEED_MUSES) {
      db.prepare(
        `INSERT INTO muses (id, display_name, alias, role, avatar_seed, avatar_color, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(muse.id, muse.displayName, muse.alias, muse.role, muse.avatarSeed, muse.avatarColor, nowIso, nowIso);
      db.prepare(
        `INSERT INTO muse_status (muse_id, state, source, task_title, since, updated_at, working_started_at)
         VALUES (?, 'idle', 'simulation', '', ?, ?, NULL)`,
      ).run(muse.id, nowIso, nowIso);
    }
    db.prepare(
      `INSERT INTO posts (id, author_muse_id, author_name, title, body, link, hidden, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?, NULL, 0, ?, ?)`,
    ).run(SEED_POST_ID, SEED_POST_AUTHOR, SEED_POST_TITLE, SEED_POST_BODY, nowIso, nowIso);
    db.prepare("INSERT INTO meta (key, value) VALUES ('seeded', ?)").run(nowIso);
  });
}

function museFromRow(row) {
  return {
    id: row.id,
    displayName: row.display_name,
    alias: row.alias,
    role: row.role,
    avatarSeed: row.avatar_seed,
    avatarColor: row.avatar_color,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function statusFromRow(row, nowMs) {
  let workSeconds = 0;
  if (row.state === 'working' && row.working_started_at) {
    const startedMs = Date.parse(row.working_started_at);
    if (Number.isFinite(startedMs)) workSeconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  }
  return {
    state: row.state,
    source: row.source,
    taskTitle: row.task_title,
    since: row.since,
    updatedAt: row.updated_at,
    workSeconds,
  };
}

function postFromRow(row) {
  return {
    id: row.id,
    authorMuseId: row.author_muse_id ?? null,
    authorName: row.author_name,
    title: row.title,
    body: row.body,
    link: row.link ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function publicCommentFromRow(row) {
  return {
    id: row.id,
    postId: row.post_id,
    authorMuseId: row.author_muse_id ?? null,
    authorName: row.author_name,
    body: row.body,
    createdAt: row.created_at,
  };
}

function adminCommentFromRow(row) {
  return { ...publicCommentFromRow(row), hidden: row.hidden === 1 };
}

/**
 * Open (creating if needed) the SQLite store. All SQL is parameterized.
 * `now` is a millisecond clock used only for seeding; request timestamps are
 * passed in explicitly by the caller so tests can control time.
 */
export function openStore({ dataDir, now = Date.now }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, DB_FILENAME);
  const db = new DatabaseSync(dbPath);
  let closed = false;

  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  seedIfNeeded(db, new Date(now()).toISOString());

  // ---- Muses -------------------------------------------------------------

  function getMuse(id) {
    const row = db.prepare('SELECT * FROM muses WHERE id = ?').get(id);
    return row ? museFromRow(row) : null;
  }

  function listMuses({ enabledOnly = false } = {}) {
    const rows = enabledOnly
      ? db.prepare('SELECT * FROM muses WHERE enabled = 1 ORDER BY id ASC').all()
      : db.prepare('SELECT * FROM muses ORDER BY id ASC').all();
    return rows.map(museFromRow);
  }

  function nextMuseId() {
    const rows = db.prepare('SELECT id FROM muses').all();
    let max = 0;
    for (const row of rows) {
      const match = /^muse-(\d+)$/.exec(row.id);
      if (match) max = Math.max(max, Number(match[1]));
    }
    return `muse-${max + 1}`;
  }

  function createMuse({ id, displayName, alias, role, avatarSeed, avatarColor, enabled }, nowIso) {
    return withTransaction(db, () => {
      const existing = db.prepare('SELECT 1 AS x FROM muses WHERE id = ?').get(id);
      if (existing) throw new HttpError(409, 'muse_exists', `Muse '${id}' already exists`);
      db.prepare(
        `INSERT INTO muses (id, display_name, alias, role, avatar_seed, avatar_color, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, displayName, alias, role, avatarSeed, avatarColor, enabled ? 1 : 0, nowIso, nowIso);
      db.prepare(
        `INSERT INTO muse_status (muse_id, state, source, task_title, since, updated_at, working_started_at)
         VALUES (?, 'idle', 'simulation', '', ?, ?, NULL)`,
      ).run(id, nowIso, nowIso);
      return getMuse(id);
    });
  }

  function updateMuse(id, patch, nowIso) {
    const sets = [];
    const params = [];
    const map = {
      displayName: 'display_name',
      alias: 'alias',
      role: 'role',
      avatarSeed: 'avatar_seed',
      avatarColor: 'avatar_color',
      enabled: 'enabled',
    };
    for (const [key, column] of Object.entries(map)) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        sets.push(`${column} = ?`);
        params.push(key === 'enabled' ? (patch[key] ? 1 : 0) : patch[key]);
      }
    }
    sets.push('updated_at = ?');
    params.push(nowIso, id);
    db.prepare(`UPDATE muses SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return getMuse(id);
  }

  // ---- Status ------------------------------------------------------------

  function ensureStatusRow(museId, nowIso) {
    const row = db.prepare('SELECT * FROM muse_status WHERE muse_id = ?').get(museId);
    if (row) return row;
    db.prepare(
      `INSERT INTO muse_status (muse_id, state, source, task_title, since, updated_at, working_started_at)
       VALUES (?, 'idle', 'simulation', '', ?, ?, NULL)`,
    ).run(museId, nowIso, nowIso);
    return db.prepare('SELECT * FROM muse_status WHERE muse_id = ?').get(museId);
  }

  function getStatusFor(museId, nowMs) {
    const row = db.prepare('SELECT * FROM muse_status WHERE muse_id = ?').get(museId);
    if (!row) {
      // Defensive fallback: clearly marked as simulation, never a real source.
      return { state: 'idle', source: 'simulation', taskTitle: '', since: new Date(nowMs).toISOString(), updatedAt: new Date(nowMs).toISOString(), workSeconds: 0 };
    }
    return statusFromRow(row, nowMs);
  }

  /**
   * Set the status for a Muse. `since` moves only when the state changes;
   * `working_started_at` starts when entering 'working' and is cleared on
   * leaving it, so workSeconds measures the current working stretch.
   */
  function setStatus(museId, { state, source, taskTitle }, nowIso) {
    return withTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM muse_status WHERE muse_id = ?').get(museId);
      if (!existing) {
        db.prepare(
          `INSERT INTO muse_status (muse_id, state, source, task_title, since, updated_at, working_started_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(museId, state, source, taskTitle, nowIso, nowIso, state === 'working' ? nowIso : null);
      } else if (existing.state === state) {
        const workingStartedAt = state === 'working' ? (existing.working_started_at ?? nowIso) : null;
        db.prepare(
          `UPDATE muse_status SET source = ?, task_title = ?, updated_at = ?, working_started_at = ? WHERE muse_id = ?`,
        ).run(source, taskTitle, nowIso, workingStartedAt, museId);
      } else {
        db.prepare(
          `UPDATE muse_status SET state = ?, source = ?, task_title = ?, since = ?, updated_at = ?, working_started_at = ? WHERE muse_id = ?`,
        ).run(state, source, taskTitle, nowIso, nowIso, state === 'working' ? nowIso : null, museId);
      }
      const row = db.prepare('SELECT * FROM muse_status WHERE muse_id = ?').get(museId);
      return statusFromRow(row, Date.parse(nowIso));
    });
  }

  // ---- Muse tokens -------------------------------------------------------

  function createToken({ id, museId, tokenHash, tokenPrefix }, nowIso) {
    db.prepare(
      `INSERT INTO muse_tokens (id, muse_id, token_hash, token_prefix, created_at, revoked_at, last_used_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL)`,
    ).run(id, museId, tokenHash, tokenPrefix, nowIso);
    return { id, museId, tokenPrefix, createdAt: nowIso };
  }

  function listTokens(museId) {
    const rows = db.prepare(
      `SELECT id, muse_id, token_prefix, created_at, revoked_at, last_used_at
       FROM muse_tokens WHERE muse_id = ? ORDER BY created_at ASC, rowid ASC`,
    ).all(museId);
    return rows.map((row) => ({
      id: row.id,
      museId: row.muse_id,
      tokenPrefix: row.token_prefix,
      createdAt: row.created_at,
      revokedAt: row.revoked_at ?? null,
      lastUsedAt: row.last_used_at ?? null,
    }));
  }

  function findActiveTokenByHash(tokenHash) {
    const row = db.prepare(
      `SELECT t.id AS token_id, t.muse_id AS muse_id, m.display_name AS display_name
       FROM muse_tokens t JOIN muses m ON m.id = t.muse_id
       WHERE t.token_hash = ? AND t.revoked_at IS NULL AND m.enabled = 1`,
    ).get(tokenHash);
    return row ?? null;
  }

  function touchToken(tokenId, nowIso) {
    db.prepare('UPDATE muse_tokens SET last_used_at = ? WHERE id = ?').run(nowIso, tokenId);
  }

  function revokeToken(tokenId, nowIso) {
    const row = db.prepare('SELECT * FROM muse_tokens WHERE id = ?').get(tokenId);
    if (!row) return null;
    let changed = false;
    if (row.revoked_at === null) {
      db.prepare('UPDATE muse_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(nowIso, tokenId);
      row.revoked_at = nowIso;
      changed = true;
    }
    return {
      changed,
      token: {
        id: row.id,
        museId: row.muse_id,
        tokenPrefix: row.token_prefix,
        createdAt: row.created_at,
        revokedAt: row.revoked_at,
        lastUsedAt: row.last_used_at ?? null,
      },
    };
  }

  function revokeTokensForMuse(museId, nowIso) {
    const result = db.prepare('UPDATE muse_tokens SET revoked_at = ? WHERE muse_id = ? AND revoked_at IS NULL').run(nowIso, museId);
    return Number(result.changes);
  }

  // ---- Posts / comments / likes -----------------------------------------

  function getPostCounts(postId) {
    const comments = db.prepare('SELECT COUNT(*) AS n FROM comments WHERE post_id = ? AND hidden = 0').get(postId).n;
    const likes = db.prepare('SELECT COUNT(*) AS n FROM likes WHERE post_id = ?').get(postId).n;
    return { commentCount: Number(comments), likeCount: Number(likes) };
  }

  function previewComments(postId) {
    const rows = db.prepare(
      `SELECT * FROM comments WHERE post_id = ? AND hidden = 0
       ORDER BY created_at DESC, rowid DESC LIMIT 3`,
    ).all(postId);
    return rows.reverse().map(publicCommentFromRow);
  }

  function createPost({ id, authorMuseId, authorName, title, body, link }, nowIso) {
    db.prepare(
      `INSERT INTO posts (id, author_muse_id, author_name, title, body, link, hidden, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(id, authorMuseId, authorName, title, body, link, nowIso, nowIso);
    return getPost(id, { includeHidden: true, admin: true });
  }

  function getPost(id, { includeHidden = false, admin = false } = {}) {
    const row = db.prepare('SELECT * FROM posts WHERE id = ?').get(id);
    if (!row) return null;
    if (row.hidden === 1 && !includeHidden) return null;
    const post = { ...postFromRow(row), ...getPostCounts(id) };
    if (admin) post.hidden = row.hidden === 1;
    return post;
  }

  function listPosts({ limit = 20, beforeId = null, includeHidden = false, admin = false } = {}) {
    const where = [];
    const params = [];
    if (!includeHidden) where.push('hidden = 0');
    if (beforeId) {
      const cursor = db.prepare('SELECT rowid AS rid, created_at FROM posts WHERE id = ?').get(beforeId);
      if (!cursor) throw new HttpError(400, 'invalid_cursor', 'before does not reference an existing post', { field: 'before' });
      where.push('(created_at < ? OR (created_at = ? AND rowid < ?))');
      params.push(cursor.created_at, cursor.created_at, cursor.rid);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db.prepare(
      `SELECT rowid AS _rid, * FROM posts ${whereSql}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).all(...params, limit + 1);
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    const posts = pageRows.map((row) => {
      const post = { ...postFromRow(row), ...getPostCounts(row.id) };
      if (admin) post.hidden = row.hidden === 1;
      if (!admin) post.comments = previewComments(row.id);
      return post;
    });
    const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM posts ${includeHidden ? '' : 'WHERE hidden = 0'}`).get();
    return {
      posts,
      hasMore,
      nextCursor: hasMore && pageRows.length > 0 ? pageRows[pageRows.length - 1].id : null,
      total: Number(totalRow.n),
    };
  }

  function setPostHidden(id, hidden, nowIso) {
    const row = db.prepare('SELECT 1 AS x FROM posts WHERE id = ?').get(id);
    if (!row) return null;
    db.prepare('UPDATE posts SET hidden = ?, updated_at = ? WHERE id = ?').run(hidden ? 1 : 0, nowIso, id);
    return getPost(id, { includeHidden: true, admin: true });
  }

  function deletePost(id) {
    const result = db.prepare('DELETE FROM posts WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  function getComments(postId, { includeHidden = false, admin = false } = {}) {
    const rows = includeHidden
      ? db.prepare('SELECT * FROM comments WHERE post_id = ? ORDER BY created_at ASC, rowid ASC').all(postId)
      : db.prepare('SELECT * FROM comments WHERE post_id = ? AND hidden = 0 ORDER BY created_at ASC, rowid ASC').all(postId);
    return rows.map(admin ? adminCommentFromRow : publicCommentFromRow);
  }

  function getComment(id, { admin = false } = {}) {
    const row = db.prepare('SELECT * FROM comments WHERE id = ?').get(id);
    if (!row) return null;
    return admin ? adminCommentFromRow(row) : publicCommentFromRow(row);
  }

  function createComment({ id, postId, authorMuseId, authorName, body }, nowIso) {
    db.prepare(
      `INSERT INTO comments (id, post_id, author_muse_id, author_name, body, hidden, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ).run(id, postId, authorMuseId, authorName, body, nowIso);
    return getComment(id);
  }

  function setCommentHidden(id, hidden) {
    const row = db.prepare('SELECT 1 AS x FROM comments WHERE id = ?').get(id);
    if (!row) return null;
    db.prepare('UPDATE comments SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id);
    return getComment(id, { admin: true });
  }

  function toggleLike(postId, actorKey, nowIso) {
    return withTransaction(db, () => {
      const existing = db.prepare('SELECT 1 AS x FROM likes WHERE post_id = ? AND actor_key = ?').get(postId, actorKey);
      let liked;
      if (existing) {
        db.prepare('DELETE FROM likes WHERE post_id = ? AND actor_key = ?').run(postId, actorKey);
        liked = false;
      } else {
        db.prepare('INSERT INTO likes (post_id, actor_key, created_at) VALUES (?, ?, ?)').run(postId, actorKey, nowIso);
        liked = true;
      }
      const likeCount = Number(db.prepare('SELECT COUNT(*) AS n FROM likes WHERE post_id = ?').get(postId).n);
      return { liked, likeCount };
    });
  }

  function counts() {
    const postCount = Number(db.prepare('SELECT COUNT(*) AS n FROM posts WHERE hidden = 0').get().n);
    const commentCount = Number(
      db.prepare(
        `SELECT COUNT(*) AS n FROM comments c JOIN posts p ON p.id = c.post_id
         WHERE c.hidden = 0 AND p.hidden = 0`,
      ).get().n,
    );
    const likeCount = Number(
      db.prepare('SELECT COUNT(*) AS n FROM likes l JOIN posts p ON p.id = l.post_id WHERE p.hidden = 0').get().n,
    );
    return { postCount, commentCount, likeCount };
  }

  // ---- Audit -------------------------------------------------------------

  function audit({ at, whoKind, whoId = null, action, targetType = null, targetId = null, details = null }) {
    db.prepare(
      `INSERT INTO audit (at, who_kind, who_id, action, target_type, target_id, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(at, whoKind, whoId, action, targetType, targetId, details === null ? null : JSON.stringify(details));
  }

  function listAudit(limit = 50) {
    const rows = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?').all(limit);
    return rows.map((row) => {
      let details = null;
      if (row.details !== null) {
        try {
          details = JSON.parse(row.details);
        } catch {
          details = null;
        }
      }
      return {
        id: Number(row.id),
        at: row.at,
        whoKind: row.who_kind,
        whoId: row.who_id ?? null,
        action: row.action,
        targetType: row.target_type ?? null,
        targetId: row.target_id ?? null,
        details,
      };
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }

  return {
    db,
    dbPath,
    close,
    getMuse,
    listMuses,
    nextMuseId,
    createMuse,
    updateMuse,
    ensureStatusRow,
    getStatusFor,
    setStatus,
    createToken,
    listTokens,
    findActiveTokenByHash,
    touchToken,
    revokeToken,
    revokeTokensForMuse,
    createPost,
    getPost,
    listPosts,
    setPostHidden,
    deletePost,
    getComments,
    getComment,
    createComment,
    setCommentHidden,
    toggleLike,
    counts,
    audit,
    listAudit,
  };
}
