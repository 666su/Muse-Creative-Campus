import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/app.js';

const ADMIN = 'test-admin-token-0123456789abcdef';
const SERVER_JS = fileURLToPath(new URL('../src/server.js', import.meta.url));

/**
 * Start an app on an ephemeral loopback port with a temp data dir.
 * No external network is used; account-station proxying is disabled unless
 * the test passes `accountStationUrl`.
 */
async function startApp(overrides = {}) {
  const dataDir = overrides.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'campus-api-test-'));
  const server = createServer({
    adminToken: ADMIN,
    dataDir,
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    ...overrides,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const client = async (method, urlPath, { token, body, headers = {}, rawBody, contentType } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    let payload;
    if (rawBody !== undefined) {
      payload = rawBody;
      if (contentType) h['content-type'] = contentType;
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      h['content-type'] = contentType ?? 'application/json';
    } else if (contentType) {
      h['content-type'] = contentType;
    }
    const res = await fetch(base + urlPath, { method, headers: h, body: payload });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text, headers: res.headers };
  };

  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  };
  const cleanup = async () => {
    await close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };

  return { server, base, dataDir, client, close, cleanup };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------

test('seeds two safe sample Muses and serves the public overview shape', async () => {
  const app = await startApp();
  try {
    const res = await app.client('GET', '/api/campus/overview');
    assert.equal(res.status, 200);
    const ov = res.json;
    assert.ok(!Number.isNaN(Date.parse(ov.serverTime)));
    assert.equal(ov.muses.length, 2);
    const m10 = ov.muses.find((m) => m.id === 'muse-10');
    const m13 = ov.muses.find((m) => m.id === 'muse-13');
    assert.equal(m10.displayName, 'Muse 10');
    assert.equal(m10.alias, 'TechCypress');
    assert.equal(m10.role, 'manager');
    assert.equal(m10.enabled, true);
    assert.equal(m13.displayName, 'Muse 13');
    assert.equal(m13.alias, 'TechCypress2');
    assert.equal(m13.role, 'employee');
    for (const muse of ov.muses) {
      assert.equal(muse.status.state, 'idle');
      assert.equal(muse.status.source, 'simulation');
      assert.equal(muse.status.taskTitle, '');
      assert.equal(muse.status.workSeconds, 0);
      assert.ok(!Number.isNaN(Date.parse(muse.status.since)));
      assert.ok(!Number.isNaN(Date.parse(muse.status.updatedAt)));
    }
    assert.equal(ov.content.postCount, 1);
    assert.equal(ov.content.commentCount, 0);
    assert.equal(ov.content.likeCount, 0);
    assert.deepEqual(ov.station, { available: false });

    // No real identifiers or secrets leak into the public payload.
    assert.doesNotMatch(res.text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    assert.doesNotMatch(res.text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    assert.ok(!res.text.includes(ADMIN));

    // Seed welcome post is clearly attributed to the system, not to a Muse.
    const posts = await app.client('GET', '/api/campus/content/posts');
    assert.equal(posts.status, 200);
    assert.equal(posts.json.posts.length, 1);
    assert.equal(posts.json.total, 1);
    const welcome = posts.json.posts[0];
    assert.equal(welcome.id, 'post_seed_welcome');
    assert.equal(welcome.authorMuseId, null);
    assert.equal(welcome.authorName, 'Muse Creative Campus');
    assert.equal(welcome.title, '欢迎来到内容大厅');
    assert.equal(welcome.link, null);
    assert.equal(welcome.commentCount, 0);
    assert.equal(welcome.likeCount, 0);
    assert.deepEqual(welcome.comments, []);

    const health = await app.client('GET', '/api/campus/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
  } finally {
    await app.cleanup();
  }
});

test('admin can list, add, patch and disable Muses; public overview shows only enabled Muses', async () => {
  const app = await startApp();
  try {
    assert.equal((await app.client('GET', '/api/campus/admin/muses')).status, 401);
    assert.equal((await app.client('GET', '/api/campus/admin/muses', { token: 'wrong-token' })).status, 401);

    const list = await app.client('GET', '/api/campus/admin/muses', { token: ADMIN });
    assert.equal(list.status, 200);
    assert.equal(list.json.muses.length, 2);
    assert.ok(list.json.muses.every((m) => typeof m.enabled === 'boolean' && m.status && m.status.source === 'simulation'));
    assert.ok(!list.text.includes(ADMIN));

    // Add with explicit id.
    const created = await app.client('POST', '/api/campus/admin/muses', {
      token: ADMIN,
      body: { id: 'muse-14', displayName: 'Muse 14', alias: 'Tester', role: 'employee', avatarSeed: 'seed-14', avatarColor: '#112233' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.muse.id, 'muse-14');
    assert.equal(created.json.muse.enabled, true);
    assert.equal(created.json.muse.role, 'employee');
    assert.equal(created.json.muse.avatarColor, '#112233');
    assert.equal(created.json.muse.status.state, 'idle');
    assert.equal(created.json.muse.status.source, 'simulation');

    // Duplicate id → 409.
    const dup = await app.client('POST', '/api/campus/admin/muses', { token: ADMIN, body: { id: 'muse-14', displayName: 'Dup' } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error, 'muse_exists');

    // Auto id continues after the highest numeric suffix.
    const auto = await app.client('POST', '/api/campus/admin/muses', { token: ADMIN, body: { displayName: 'Auto Muse' } });
    assert.equal(auto.status, 201);
    assert.equal(auto.json.muse.id, 'muse-15');
    assert.equal(auto.json.muse.role, 'employee');
    assert.equal(auto.json.muse.alias, '');
    assert.equal(auto.json.muse.enabled, true);
    assert.equal(auto.json.muse.avatarSeed, 'muse-15');

    // Validation.
    const badBodies = [
      { id: 'Bad Id!', displayName: 'X' },
      { id: 'muse-16', displayName: '   ' },
      { id: 'muse-16', displayName: 'x'.repeat(81) },
      { id: 'muse-16', displayName: 'Ok', role: 'boss' },
      { id: 'muse-16', displayName: 'Ok', enabled: 'yes' },
      { id: 'muse-16', displayName: 'Ok', avatarColor: 'red' },
      { id: 'muse-16', displayName: 'Ok', avatarSeed: 'has space' },
      { displayName: 42 },
    ];
    for (const bad of badBodies) {
      const r = await app.client('POST', '/api/campus/admin/muses', { token: ADMIN, body: bad });
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.json.error, 'validation_error');
    }
    assert.equal((await app.client('POST', '/api/campus/admin/muses', { body: { displayName: 'No auth' } })).status, 401);

    // Patch.
    const patched = await app.client('PATCH', '/api/campus/admin/muses/muse-14', {
      token: ADMIN,
      body: { displayName: 'Muse 14 Renamed', alias: 'Renamed', role: 'manager', enabled: false },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.muse.displayName, 'Muse 14 Renamed');
    assert.equal(patched.json.muse.alias, 'Renamed');
    assert.equal(patched.json.muse.role, 'manager');
    assert.equal(patched.json.muse.enabled, false);
    assert.equal((await app.client('PATCH', '/api/campus/admin/muses/muse-14', { token: ADMIN, body: {} })).status, 400);
    assert.equal((await app.client('PATCH', '/api/campus/admin/muses/muse-14', { token: ADMIN, body: { role: 'boss' } })).status, 400);
    assert.equal((await app.client('PATCH', '/api/campus/admin/muses/nope', { token: ADMIN, body: { alias: 'x' } })).status, 404);
    assert.equal((await app.client('PATCH', '/api/campus/admin/muses/muse-14', { body: { alias: 'x' } })).status, 401);

    // Public overview only lists enabled Muses.
    const ov = await app.client('GET', '/api/campus/overview');
    assert.deepEqual(ov.json.muses.map((m) => m.id).sort(), ['muse-10', 'muse-13', 'muse-15']);

    // Admin status view lists all Muses including disabled ones.
    assert.equal((await app.client('GET', '/api/campus/status')).status, 401);
    const status = await app.client('GET', '/api/campus/status', { token: ADMIN });
    assert.equal(status.status, 200);
    assert.equal(status.json.muses.length, 4);
    const m14 = status.json.muses.find((m) => m.id === 'muse-14');
    assert.equal(m14.enabled, false);
    assert.equal(m14.status.source, 'simulation');
    assert.ok(!Number.isNaN(Date.parse(status.json.serverTime)));
  } finally {
    await app.cleanup();
  }
});

test('status updates require auth and an explicit source; workSeconds accumulates and state persists across restart', async () => {
  let t = Date.parse('2026-12-27T10:00:00.000Z');
  const clock = () => t;
  let app = await startApp({ now: clock });
  try {
    // Authentication.
    assert.equal((await app.client('POST', '/api/campus/muses/muse-10/status', { body: { state: 'working', source: 'manual' } })).status, 401);
    assert.equal((await app.client('POST', '/api/campus/muses/muse-10/status', { token: 'nope', body: { state: 'working', source: 'manual' } })).status, 401);

    // Source is required and must be a known enum value.
    let r = await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'working' } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'validation_error');
    assert.equal(r.json.field, 'source');
    r = await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'working', source: 'real' } });
    assert.equal(r.status, 400);
    assert.equal(r.json.field, 'source');
    r = await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'dancing', source: 'manual' } });
    assert.equal(r.status, 400);
    assert.equal(r.json.field, 'state');
    r = await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'working', source: 'manual', taskTitle: 'x'.repeat(201) } });
    assert.equal(r.status, 400);
    assert.equal(r.json.field, 'taskTitle');
    r = await app.client('POST', '/api/campus/muses/muse-999/status', { token: ADMIN, body: { state: 'working', source: 'manual' } });
    assert.equal(r.status, 404);

    // Admin sets working / mcc_bridge; taskTitle is trimmed; source is stored verbatim.
    const t0 = new Date(t).toISOString();
    r = await app.client('POST', '/api/campus/muses/muse-10/status', {
      token: ADMIN,
      body: { state: 'working', source: 'mcc_bridge', taskTitle: '  Building the hall  ' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.museId, 'muse-10');
    assert.equal(r.json.status.state, 'working');
    assert.equal(r.json.status.source, 'mcc_bridge');
    assert.equal(r.json.status.taskTitle, 'Building the hall');
    assert.equal(r.json.status.since, t0);
    assert.equal(r.json.status.workSeconds, 0);

    // 5 s later the overview reflects state/source and accumulating workSeconds.
    t += 5000;
    let ov = await app.client('GET', '/api/campus/overview');
    let m10 = ov.json.muses.find((m) => m.id === 'muse-10');
    assert.equal(m10.status.state, 'working');
    assert.equal(m10.status.source, 'mcc_bridge');
    assert.equal(m10.status.taskTitle, 'Building the hall');
    assert.equal(m10.status.workSeconds, 5);
    const m13 = ov.json.muses.find((m) => m.id === 'muse-13');
    assert.equal(m13.status.state, 'idle');
    assert.equal(m13.status.source, 'simulation');

    // Same state again: since is kept, workSeconds keeps counting, omitted taskTitle clears it.
    t += 1000;
    r = await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'working', source: 'native' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.status.since, t0);
    assert.equal(r.json.status.taskTitle, '');
    assert.equal(r.json.status.source, 'native');
    assert.equal(r.json.status.workSeconds, 6);

    // Muse token: own status allowed, other Muse forbidden.
    const tok = await app.client('POST', '/api/campus/admin/muses/muse-13/token', { token: ADMIN });
    assert.equal(tok.status, 201);
    r = await app.client('POST', '/api/campus/muses/muse-13/status', {
      token: tok.json.token,
      body: { state: 'thinking', source: 'native', taskTitle: 'Reading' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.status.state, 'thinking');
    assert.equal(r.json.status.source, 'native');
    assert.equal(r.json.status.taskTitle, 'Reading');
    r = await app.client('POST', '/api/campus/muses/muse-10/status', {
      token: tok.json.token,
      body: { state: 'idle', source: 'native' },
    });
    assert.equal(r.status, 403);

    // Leaving 'working' resets workSeconds and moves since.
    t += 2000;
    r = await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'waiting', source: 'manual' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.status.state, 'waiting');
    assert.equal(r.json.status.workSeconds, 0);
    assert.equal(r.json.status.since, new Date(t).toISOString());

    // Restart on the same data dir: state persists, seeds are not duplicated.
    await app.close();
    app = await startApp({ now: clock, dataDir: app.dataDir });
    ov = await app.client('GET', '/api/campus/overview');
    assert.equal(ov.json.muses.length, 2);
    m10 = ov.json.muses.find((m) => m.id === 'muse-10');
    assert.equal(m10.status.state, 'waiting');
    assert.equal(m10.status.source, 'manual');
    assert.equal(m10.status.since, new Date(t).toISOString());
    assert.equal(ov.json.muses.find((m) => m.id === 'muse-13').status.state, 'thinking');
    assert.equal(ov.json.muses.find((m) => m.id === 'muse-13').status.source, 'native');
    assert.equal(ov.json.content.postCount, 1);

    // working_started_at persists: workSeconds keeps counting after a restart.
    r = await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'working', source: 'simulation' } });
    assert.equal(r.status, 200);
    await app.close();
    t += 7000;
    app = await startApp({ now: clock, dataDir: app.dataDir });
    ov = await app.client('GET', '/api/campus/overview');
    m10 = ov.json.muses.find((m) => m.id === 'muse-10');
    assert.equal(m10.status.state, 'working');
    assert.equal(m10.status.source, 'simulation');
    assert.equal(m10.status.workSeconds, 7);
  } finally {
    await app.cleanup();
  }
});

test('per-Muse tokens are hashed at rest, force authorship, and can be revoked', async () => {
  const app = await startApp();
  try {
    // Token creation is admin-only and requires an existing enabled Muse.
    assert.equal((await app.client('POST', '/api/campus/admin/muses/nope/token', { token: ADMIN })).status, 404);
    assert.equal((await app.client('POST', '/api/campus/admin/muses/muse-13/token')).status, 401);

    const t1 = await app.client('POST', '/api/campus/admin/muses/muse-13/token', { token: ADMIN });
    assert.equal(t1.status, 201);
    assert.match(t1.json.token, /^mcc_muse_[0-9a-f]{48}$/);
    assert.equal(t1.json.museId, 'muse-13');
    assert.ok(t1.json.token.startsWith(t1.json.tokenPrefix));
    assert.equal(t1.headers.get('cache-control'), 'no-store');

    // Stored hashed only; raw token and hash never appear in DB rows or listings.
    const rows = app.server.app.store.db.prepare('SELECT * FROM muse_tokens').all();
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].token_hash, t1.json.token);
    assert.equal(rows[0].token_hash, crypto.createHash('sha256').update(t1.json.token).digest('hex'));
    assert.ok(!JSON.stringify(rows).includes(t1.json.token));

    const listed = await app.client('GET', '/api/campus/admin/muses/muse-13/tokens', { token: ADMIN });
    assert.equal(listed.status, 200);
    assert.equal(listed.json.tokens.length, 1);
    assert.equal(listed.json.tokens[0].id, t1.json.tokenId);
    assert.ok(!listed.text.includes(t1.json.token));
    assert.ok(!listed.text.includes(rows[0].token_hash));

    // Multiple active tokens (rotation) both work.
    const t2 = await app.client('POST', '/api/campus/admin/muses/muse-13/token', { token: ADMIN });
    assert.equal(t2.status, 201);
    assert.notEqual(t2.json.token, t1.json.token);

    // Post via Muse token: author is forced to the token's Muse.
    let r = await app.client('POST', '/api/campus/content/posts', {
      token: t1.json.token,
      body: { title: 'From Muse 13', body: 'Hello from a token.', authorName: 'Spoofed Human' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.post.authorMuseId, 'muse-13');
    assert.equal(r.json.post.authorName, 'Muse 13');

    // Spoofing another Muse id is rejected; the same id is accepted.
    r = await app.client('POST', '/api/campus/content/posts', {
      token: t1.json.token,
      body: { title: 'Spoof', body: 'x', authorMuseId: 'muse-10' },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'author_mismatch');
    r = await app.client('POST', '/api/campus/content/posts', {
      token: t1.json.token,
      body: { title: 'Same id', body: 'x', authorMuseId: 'muse-13' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.post.authorMuseId, 'muse-13');

    // Comments via Muse token.
    r = await app.client('POST', '/api/campus/content/posts/post_seed_welcome/comments', {
      token: t2.json.token,
      body: { body: 'Nice to be here', authorMuseId: 'muse-10' },
    });
    assert.equal(r.status, 403);
    r = await app.client('POST', '/api/campus/content/posts/post_seed_welcome/comments', {
      token: t2.json.token,
      body: { body: 'Nice to be here', authorName: 'Somebody Else' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.comment.authorMuseId, 'muse-13');
    assert.equal(r.json.comment.authorName, 'Muse 13');

    // Likes via Muse token: actorKey is forced.
    r = await app.client('POST', '/api/campus/content/posts/post_seed_welcome/like', {
      token: t1.json.token,
      body: { actorKey: 'evil-actor' },
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.liked, true);
    assert.equal(r.json.likeCount, 1);
    assert.equal(r.json.actorKey, 'muse:muse-13');

    // Muse tokens cannot use admin endpoints.
    assert.equal((await app.client('GET', '/api/campus/admin/muses', { token: t1.json.token })).status, 403);
    assert.equal((await app.client('PATCH', '/api/campus/admin/posts/post_seed_welcome', { token: t1.json.token, body: { hidden: true } })).status, 403);
    assert.equal((await app.client('GET', '/api/campus/status', { token: t1.json.token })).status, 403);

    // Revoke t1; t2 still works.
    const rev = await app.client('DELETE', `/api/campus/admin/tokens/${t1.json.tokenId}`, { token: ADMIN });
    assert.equal(rev.status, 200);
    assert.equal(rev.json.revoked, true);
    assert.ok(rev.json.token.revokedAt);
    r = await app.client('POST', '/api/campus/content/posts', { token: t1.json.token, body: { title: 'After revoke', body: 'x' } });
    assert.equal(r.status, 401);
    r = await app.client('POST', '/api/campus/content/posts', { token: t2.json.token, body: { title: 'Still valid', body: 'x' } });
    assert.equal(r.status, 201);

    // Revoke is idempotent; unknown token id → 404.
    assert.equal((await app.client('DELETE', `/api/campus/admin/tokens/${t1.json.tokenId}`, { token: ADMIN })).status, 200);
    assert.equal((await app.client('DELETE', '/api/campus/admin/tokens/mtk_missing', { token: ADMIN })).status, 404);
    assert.equal((await app.client('DELETE', `/api/campus/admin/tokens/${t1.json.tokenId}`)).status, 401);

    // Disabling a Muse revokes its tokens; re-enabling does not resurrect them.
    const dis = await app.client('PATCH', '/api/campus/admin/muses/muse-13', { token: ADMIN, body: { enabled: false } });
    assert.equal(dis.status, 200);
    assert.equal(dis.json.muse.enabled, false);
    assert.ok(dis.json.revokedTokens >= 1);
    r = await app.client('POST', '/api/campus/content/posts', { token: t2.json.token, body: { title: 'Disabled muse', body: 'x' } });
    assert.equal(r.status, 401);
    const en = await app.client('PATCH', '/api/campus/admin/muses/muse-13', { token: ADMIN, body: { enabled: true } });
    assert.equal(en.status, 200);
    r = await app.client('POST', '/api/campus/content/posts', { token: t2.json.token, body: { title: 'Resurrected?', body: 'x' } });
    assert.equal(r.status, 401);

    // Disabled Muse cannot receive new tokens; re-enabled Muse can.
    await app.client('PATCH', '/api/campus/admin/muses/muse-13', { token: ADMIN, body: { enabled: false } });
    r = await app.client('POST', '/api/campus/admin/muses/muse-13/token', { token: ADMIN });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'muse_disabled');
    await app.client('PATCH', '/api/campus/admin/muses/muse-13', { token: ADMIN, body: { enabled: true } });
    const t3 = await app.client('POST', '/api/campus/admin/muses/muse-13/token', { token: ADMIN });
    assert.equal(t3.status, 201);
    r = await app.client('POST', '/api/campus/content/posts', { token: t3.json.token, body: { title: 'Fresh token', body: 'x' } });
    assert.equal(r.status, 201);
  } finally {
    await app.cleanup();
  }
});

test('content hall: admin and Muse writes, comments, likes, counts, cursor pagination', async () => {
  let t = Date.parse('2026-12-27T12:00:00.000Z');
  const app = await startApp({ now: () => t });
  try {
    // Admin must identify an author.
    let r = await app.client('POST', '/api/campus/content/posts', { token: ADMIN, body: { title: 'No author', body: 'x' } });
    assert.equal(r.status, 400);
    assert.equal(r.json.field, 'authorName');

    // Human/team author with link.
    r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'Human post', body: 'Written by a human.', authorName: 'Guest Writer', link: 'https://example.com/a?b=1' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.post.authorMuseId, null);
    assert.equal(r.json.post.authorName, 'Guest Writer');
    assert.equal(r.json.post.link, 'https://example.com/a?b=1');
    assert.equal(r.json.post.hidden, false);
    const humanPostId = r.json.post.id;
    assert.match(humanPostId, /^post_[0-9a-f]{16}$/);

    // Muse-authored post created by admin.
    t += 1000;
    r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'Muse 10 notes', body: 'Line one\nLine two', authorMuseId: 'muse-10' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.post.authorMuseId, 'muse-10');
    assert.equal(r.json.post.authorName, 'Muse 10');
    assert.equal(r.json.post.link, null);
    const musePostId = r.json.post.id;

    // Explicit authorName snapshot together with a Muse id.
    t += 1000;
    r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'Snapshot', body: 'x', authorMuseId: 'muse-13', authorName: 'Muse 13 (team)' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.post.authorName, 'Muse 13 (team)');

    // Unknown or disabled Muse author rejected.
    r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'x', body: 'x', authorMuseId: 'muse-999' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.field, 'authorMuseId');

    // Comments on the Muse post.
    t += 1000;
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/comments`, {
      token: ADMIN,
      body: { body: 'First comment', authorName: 'Reader One' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.comment.postId, musePostId);
    assert.equal(r.json.comment.authorName, 'Reader One');
    assert.equal(r.json.comment.authorMuseId, null);
    assert.equal(r.json.commentCount, 1);
    const c1 = r.json.comment.id;

    t += 1000;
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/comments`, {
      token: ADMIN,
      body: { body: 'Second comment', authorMuseId: 'muse-13' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.comment.authorName, 'Muse 13');
    assert.equal(r.json.commentCount, 2);

    t += 1000;
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/comments`, {
      token: ADMIN,
      body: { body: 'Third comment', authorName: 'Reader Two' },
    });
    const c3 = r.json.comment.id;

    t += 1000;
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/comments`, {
      token: ADMIN,
      body: { body: 'Fourth comment', authorName: 'Reader Three' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.json.commentCount, 4);

    // Likes: toggle per actor; header actor; Muse token forces its own actor.
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/like`, { token: ADMIN, body: { actorKey: 'browser-abc' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.liked, true);
    assert.equal(r.json.likeCount, 1);
    assert.equal(r.json.actorKey, 'browser-abc');
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/like`, { token: ADMIN, body: { actorKey: 'browser-abc' } });
    assert.equal(r.json.liked, false);
    assert.equal(r.json.likeCount, 0);
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/like`, { token: ADMIN, headers: { 'x-campus-actor': 'browser-header' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.liked, true);
    assert.equal(r.json.actorKey, 'browser-header');
    assert.equal(r.json.likeCount, 1);
    const tok = (await app.client('POST', '/api/campus/admin/muses/muse-13/token', { token: ADMIN })).json.token;
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/like`, { token: tok, body: { actorKey: 'spoof' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.actorKey, 'muse:muse-13');
    assert.equal(r.json.likeCount, 2);
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/like`, { token: tok });
    assert.equal(r.json.liked, false);
    assert.equal(r.json.likeCount, 1);
    r = await app.client('POST', `/api/campus/content/posts/${musePostId}/like`, { token: ADMIN });
    assert.equal(r.status, 400);
    assert.equal(r.json.field, 'actorKey');

    // Public list: newest first, preview of the latest 3 comments (oldest first), counts.
    let list = await app.client('GET', '/api/campus/content/posts');
    assert.equal(list.status, 200);
    assert.equal(list.json.total, 4); // seed + 3 created
    assert.deepEqual(list.json.posts.map((p) => p.title), ['Snapshot', 'Muse 10 notes', 'Human post', '欢迎来到内容大厅']);
    const mp = list.json.posts.find((p) => p.id === musePostId);
    assert.equal(mp.commentCount, 4);
    assert.equal(mp.likeCount, 1);
    assert.equal(mp.comments.length, 3);
    assert.deepEqual(mp.comments.map((c) => c.body), ['Second comment', 'Third comment', 'Fourth comment']);
    assert.ok(mp.comments.every((c) => c.hidden === undefined && c.postId === musePostId));
    assert.equal(mp.hidden, undefined);
    const hp = list.json.posts.find((p) => p.id === humanPostId);
    assert.equal(hp.commentCount, 0);
    assert.deepEqual(hp.comments, []);

    // Detail: all non-hidden comments ascending, counts, no moderation fields.
    let detail = await app.client('GET', `/api/campus/content/posts/${musePostId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.post.commentCount, 4);
    assert.equal(detail.json.post.likeCount, 1);
    assert.deepEqual(detail.json.post.comments.map((c) => c.body), ['First comment', 'Second comment', 'Third comment', 'Fourth comment']);
    assert.equal(detail.json.post.comments[0].id, c1);
    assert.equal(detail.json.post.comments[2].id, c3);
    assert.equal(detail.json.post.hidden, undefined);

    // Cursor pagination: no gaps, no duplicates, hasMore/nextCursor correct.
    const page1 = await app.client('GET', '/api/campus/content/posts?limit=2');
    assert.equal(page1.json.posts.length, 2);
    assert.equal(page1.json.hasMore, true);
    assert.equal(page1.json.nextCursor, page1.json.posts[1].id);
    assert.equal(page1.json.total, 4);
    const page2 = await app.client('GET', `/api/campus/content/posts?limit=2&before=${page1.json.nextCursor}`);
    assert.equal(page2.json.posts.length, 2);
    assert.equal(page2.json.hasMore, false);
    assert.equal(page2.json.nextCursor, null);
    assert.deepEqual([...page1.json.posts, ...page2.json.posts].map((p) => p.id), list.json.posts.map((p) => p.id));
    const page3 = await app.client('GET', `/api/campus/content/posts?limit=50&before=${page2.json.posts[1].id}`);
    assert.equal(page3.json.posts.length, 0);
    assert.equal(page3.json.hasMore, false);
    assert.equal(page3.json.nextCursor, null);

    // Invalid pagination inputs.
    assert.equal((await app.client('GET', '/api/campus/content/posts?limit=0')).status, 400);
    assert.equal((await app.client('GET', '/api/campus/content/posts?limit=51')).status, 400);
    assert.equal((await app.client('GET', '/api/campus/content/posts?limit=abc')).status, 400);
    assert.equal((await app.client('GET', '/api/campus/content/posts?before=post_missing')).status, 400);
    assert.equal((await app.client('GET', '/api/campus/content/posts/post_missing')).status, 404);

    // Overview content summary.
    const ov = await app.client('GET', '/api/campus/overview');
    assert.equal(ov.json.content.postCount, 4);
    assert.equal(ov.json.content.commentCount, 4);
    assert.equal(ov.json.content.likeCount, 1);

    // Writes need a token; missing posts are 404.
    assert.equal((await app.client('POST', '/api/campus/content/posts', { body: { title: 'x', body: 'y', authorName: 'z' } })).status, 401);
    assert.equal((await app.client('POST', `/api/campus/content/posts/${musePostId}/comments`, { body: { body: 'x', authorName: 'z' } })).status, 401);
    assert.equal((await app.client('POST', `/api/campus/content/posts/${musePostId}/like`, { body: { actorKey: 'x' } })).status, 401);
    assert.equal((await app.client('POST', '/api/campus/content/posts/post_missing/comments', { token: ADMIN, body: { body: 'x', authorName: 'z' } })).status, 404);
    assert.equal((await app.client('POST', '/api/campus/content/posts/post_missing/like', { token: ADMIN, body: { actorKey: 'x' } })).status, 404);
  } finally {
    await app.cleanup();
  }
});

test('moderation hides content from public views and counts; delete cascades', async () => {
  let t = Date.parse('2026-12-27T13:00:00.000Z');
  const app = await startApp({ now: () => t });
  try {
    t += 1000;
    let r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'Moderated post', body: 'Body', authorName: 'Author' },
    });
    assert.equal(r.status, 201);
    const post = r.json.post;

    t += 1000;
    r = await app.client('POST', `/api/campus/content/posts/${post.id}/comments`, { token: ADMIN, body: { body: 'Visible comment', authorName: 'C1' } });
    const c1 = r.json.comment.id;
    t += 1000;
    r = await app.client('POST', `/api/campus/content/posts/${post.id}/comments`, { token: ADMIN, body: { body: 'Hidden comment', authorName: 'C2' } });
    const c2 = r.json.comment.id;
    await app.client('POST', `/api/campus/content/posts/${post.id}/like`, { token: ADMIN, body: { actorKey: 'liker-1' } });

    // Hide comment c2.
    r = await app.client('PATCH', `/api/campus/admin/comments/${c2}`, { token: ADMIN, body: { hidden: true } });
    assert.equal(r.status, 200);
    assert.equal(r.json.comment.hidden, true);
    assert.equal(r.json.comment.id, c2);
    assert.equal(r.json.comment.postId, post.id);
    let detail = await app.client('GET', `/api/campus/content/posts/${post.id}`);
    assert.deepEqual(detail.json.post.comments.map((c) => c.id), [c1]);
    assert.equal(detail.json.post.commentCount, 1);
    assert.ok(!detail.text.includes('Hidden comment'));

    // Admin detail still shows the hidden comment.
    const adminDetail = await app.client('GET', `/api/campus/admin/posts/${post.id}`, { token: ADMIN });
    assert.equal(adminDetail.status, 200);
    assert.equal(adminDetail.json.post.comments.length, 2);
    assert.equal(adminDetail.json.post.comments.find((c) => c.id === c2).hidden, true);
    assert.equal(adminDetail.json.post.comments.find((c) => c.id === c1).hidden, false);
    assert.equal(adminDetail.json.post.hidden, false);

    // Unhide comment.
    r = await app.client('PATCH', `/api/campus/admin/comments/${c2}`, { token: ADMIN, body: { hidden: false } });
    assert.equal(r.json.comment.hidden, false);
    detail = await app.client('GET', `/api/campus/content/posts/${post.id}`);
    assert.equal(detail.json.post.comments.length, 2);
    assert.equal(detail.json.post.commentCount, 2);

    // Hide post.
    r = await app.client('PATCH', `/api/campus/admin/posts/${post.id}`, { token: ADMIN, body: { hidden: true } });
    assert.equal(r.status, 200);
    assert.equal(r.json.post.hidden, true);
    let list = await app.client('GET', '/api/campus/content/posts');
    assert.ok(!list.json.posts.some((p) => p.id === post.id));
    assert.equal(list.json.total, 1);
    assert.equal((await app.client('GET', `/api/campus/content/posts/${post.id}`)).status, 404);

    // Hidden posts cannot receive comments or likes.
    t += 1000;
    assert.equal((await app.client('POST', `/api/campus/content/posts/${post.id}/comments`, { token: ADMIN, body: { body: 'Late', authorName: 'C3' } })).status, 404);
    assert.equal((await app.client('POST', `/api/campus/content/posts/${post.id}/like`, { token: ADMIN, body: { actorKey: 'liker-2' } })).status, 404);

    // Admin list includes hidden posts with flags and counts.
    const adminList = await app.client('GET', '/api/campus/admin/posts', { token: ADMIN });
    assert.equal(adminList.status, 200);
    const hiddenEntry = adminList.json.posts.find((p) => p.id === post.id);
    assert.equal(hiddenEntry.hidden, true);
    assert.equal(hiddenEntry.commentCount, 2);
    assert.equal(hiddenEntry.likeCount, 1);
    assert.equal(adminList.json.total, 2);

    // Overview counts exclude the hidden post, its comments and likes.
    let ov = await app.client('GET', '/api/campus/overview');
    assert.equal(ov.json.content.postCount, 1);
    assert.equal(ov.json.content.commentCount, 0);
    assert.equal(ov.json.content.likeCount, 0);

    // Audit trail recorded moderation actions; no secrets in it.
    const audit = await app.client('GET', '/api/campus/admin/audit?limit=50', { token: ADMIN });
    assert.equal(audit.status, 200);
    const actions = audit.json.entries.map((e) => e.action);
    for (const action of ['post.create', 'comment.create', 'comment.hide', 'comment.unhide', 'post.hide']) {
      assert.ok(actions.includes(action), action);
    }
    assert.ok(!audit.text.includes(ADMIN));
    assert.equal((await app.client('GET', '/api/campus/admin/audit?limit=201', { token: ADMIN })).status, 400);

    // Unhide post → visible again with counts intact.
    r = await app.client('PATCH', `/api/campus/admin/posts/${post.id}`, { token: ADMIN, body: { hidden: false } });
    assert.equal(r.status, 200);
    assert.equal(r.json.post.hidden, false);
    detail = await app.client('GET', `/api/campus/content/posts/${post.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.post.commentCount, 2);
    assert.equal(detail.json.post.likeCount, 1);

    // Delete post → comments and likes cascade.
    r = await app.client('DELETE', `/api/campus/admin/posts/${post.id}`, { token: ADMIN });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { deleted: true, id: post.id });
    assert.equal((await app.client('GET', `/api/campus/content/posts/${post.id}`)).status, 404);
    assert.equal((await app.client('GET', `/api/campus/admin/posts/${post.id}`, { token: ADMIN })).status, 404);
    const leftovers = app.server.app.store.db
      .prepare('SELECT (SELECT COUNT(*) FROM comments WHERE post_id = ?) AS comments, (SELECT COUNT(*) FROM likes WHERE post_id = ?) AS likes')
      .get(post.id, post.id);
    assert.equal(leftovers.comments, 0);
    assert.equal(leftovers.likes, 0);
    assert.equal((await app.client('DELETE', `/api/campus/admin/posts/${post.id}`, { token: ADMIN })).status, 404);

    // Unknown targets, bad bodies, missing auth.
    assert.equal((await app.client('PATCH', '/api/campus/admin/posts/nope', { token: ADMIN, body: { hidden: true } })).status, 404);
    assert.equal((await app.client('PATCH', '/api/campus/admin/comments/nope', { token: ADMIN, body: { hidden: true } })).status, 404);
    assert.equal((await app.client('PATCH', `/api/campus/admin/posts/${post.id}`, { token: ADMIN, body: { hidden: 'yes' } })).status, 400);
    assert.equal((await app.client('PATCH', `/api/campus/admin/posts/${post.id}`, { token: ADMIN, body: {} })).status, 400);
    assert.equal((await app.client('PATCH', `/api/campus/admin/comments/${c1}`, { token: ADMIN, body: {} })).status, 400);
    assert.equal((await app.client('DELETE', '/api/campus/admin/posts/post_seed_welcome')).status, 401);
    assert.equal((await app.client('GET', '/api/campus/admin/posts')).status, 401);
    assert.equal((await app.client('GET', '/api/campus/admin/audit')).status, 401);
    assert.equal((await app.client('GET', '/api/campus/admin/posts/post_seed_welcome')).status, 401);

    // The seed post is ordinary moderatable content.
    assert.equal((await app.client('PATCH', '/api/campus/admin/posts/post_seed_welcome', { token: ADMIN, body: { hidden: true } })).status, 200);
    assert.equal((await app.client('PATCH', '/api/campus/admin/posts/post_seed_welcome', { token: ADMIN, body: { hidden: false } })).status, 200);
  } finally {
    await app.cleanup();
  }
});

test('input validation: sizes, links, identities, JSON handling, 404/405', async () => {
  const app = await startApp();
  try {
    const post = (body) => app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'T', body: 'B', authorName: 'A', ...body },
    });

    // Title.
    assert.equal((await post({ title: '' })).status, 400);
    assert.equal((await post({ title: '   ' })).status, 400);
    assert.equal((await post({ title: 'x'.repeat(121) })).status, 400);
    assert.equal((await post({ title: 'x'.repeat(120) })).status, 201);
    assert.equal((await post({ title: 42 })).status, 400);
    assert.equal((await post({ title: 'bad\u0000title' })).status, 400);
    assert.equal((await post({ title: 'line\nbreak' })).status, 400);

    // Body.
    assert.equal((await post({ body: '' })).status, 400);
    assert.equal((await post({ body: 'x'.repeat(5001) })).status, 400);
    assert.equal((await post({ body: 'x'.repeat(5000) })).status, 201);
    assert.equal((await post({ body: 'bad\u0000null' })).status, 400);
    assert.equal((await post({ body: 'ok\nnew\tlines' })).status, 201);

    // Author name.
    assert.equal((await post({ authorName: 'x'.repeat(61) })).status, 400);
    assert.equal((await post({ authorName: '' })).status, 400);
    assert.equal((await post({ authorName: 'x'.repeat(60) })).status, 201);

    // Links.
    const badLinks = [
      'javascript:alert(1)', 'ftp://example.com/x', 'http://', 'not a url',
      'https://user:pass@example.com/x', '//example.com/x', 'data:text/html,hi',
      `https://example.com/${'a'.repeat(2050)}`, 123, { url: 'https://example.com' }, 'https://exa mple.com/x',
    ];
    for (const link of badLinks) {
      const r = await post({ link });
      assert.equal(r.status, 400, `link ${String(link).slice(0, 40)}`);
      assert.equal(r.json.field, 'link');
    }
    for (const link of ['http://example.com', 'https://example.com/a/b?c=d#e', '']) {
      const r = await post({ link });
      assert.equal(r.status, 201, `link ${link}`);
      assert.equal(r.json.post.link, link === '' ? null : new URL(link).href);
    }

    // Comments.
    const cpost = (body) => app.client('POST', '/api/campus/content/posts/post_seed_welcome/comments', {
      token: ADMIN,
      body: { body: 'C', authorName: 'A', ...body },
    });
    assert.equal((await cpost({ body: '' })).status, 400);
    assert.equal((await cpost({ body: 'x'.repeat(1001) })).status, 400);
    assert.equal((await cpost({ body: 'x'.repeat(1000) })).status, 201);
    assert.equal((await cpost({ body: 'C', authorName: 'x'.repeat(61) })).status, 400);
    assert.equal((await cpost({ body: 'C', authorName: 'A', authorMuseId: 'muse-999' })).status, 400);
    assert.equal((await app.client('POST', '/api/campus/content/posts/post_seed_welcome/comments', { token: ADMIN, body: { body: 'C' } })).status, 400);

    // Status validation.
    const st = (body) => app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body });
    assert.equal((await st({ state: 'idle' })).status, 400);
    assert.equal((await st({ state: 'idle', source: 'guess' })).status, 400);
    assert.equal((await st({ state: 'idle', source: 'manual', taskTitle: 7 })).status, 400);
    assert.equal((await st({ source: 'manual' })).status, 400);

    // actorKey.
    const like = (body, headers) => app.client('POST', '/api/campus/content/posts/post_seed_welcome/like', { token: ADMIN, body, headers });
    assert.equal((await like({ actorKey: '' })).status, 400);
    assert.equal((await like({ actorKey: 'has space' })).status, 400);
    assert.equal((await like({ actorKey: 'x'.repeat(81) })).status, 400);
    assert.equal((await like({ actorKey: 12 })).status, 400);
    assert.equal((await like({ actorKey: 'ok-key_1:two' })).status, 200);

    // Malformed JSON, non-object JSON, wrong content type.
    let r = await app.client('POST', '/api/campus/content/posts', { token: ADMIN, rawBody: '{not json', contentType: 'application/json' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'invalid_json');
    r = await app.client('POST', '/api/campus/content/posts', { token: ADMIN, rawBody: '[1,2,3]', contentType: 'application/json' });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'invalid_body');
    r = await app.client('POST', '/api/campus/content/posts', { token: ADMIN, rawBody: 'null', contentType: 'application/json' });
    assert.equal(r.status, 400);
    r = await app.client('POST', '/api/campus/content/posts', { token: ADMIN, rawBody: 'title=x', contentType: 'text/plain' });
    assert.equal(r.status, 415);
    assert.equal(r.json.error, 'unsupported_media_type');
    r = await app.client('POST', '/api/campus/content/posts', { token: ADMIN, rawBody: '{"title":"x"}' });
    assert.equal(r.status, 415);
    r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      rawBody: JSON.stringify({ title: 'Charset', body: 'ok', authorName: 'A' }),
      contentType: 'application/json; charset=utf-8',
    });
    assert.equal(r.status, 201);

    // 64 KB body limit (declared Content-Length path).
    r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'Big', body: 'x'.repeat(70 * 1024), authorName: 'A' },
    });
    assert.equal(r.status, 413);
    assert.equal(r.json.error, 'payload_too_large');
    // Just under the byte limit but over a field limit → validation error, not 413.
    r = await app.client('POST', '/api/campus/content/posts', {
      token: ADMIN,
      body: { title: 'Big2', body: 'x'.repeat(60000), authorName: 'A' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'validation_error');

    // 404 / 405 JSON errors with Allow header.
    r = await app.client('GET', '/api/campus/nope');
    assert.equal(r.status, 404);
    assert.equal(r.json.error, 'not_found');
    assert.match(r.headers.get('content-type'), /^application\/json/);
    r = await app.client('DELETE', '/api/campus/overview');
    assert.equal(r.status, 405);
    assert.equal(r.json.error, 'method_not_allowed');
    assert.match(r.headers.get('allow'), /GET/);
    r = await app.client('PUT', '/api/campus/content/posts');
    assert.equal(r.status, 405);
    assert.match(r.headers.get('allow'), /GET/);
    assert.match(r.headers.get('allow'), /POST/);
    r = await app.client('POST', '/api/campus/content/posts/post_seed_welcome/like');
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'unauthorized');
    assert.equal(r.headers.get('www-authenticate'), 'Bearer');
    r = await app.client('GET', '/api/campus/overview/');
    assert.equal(r.status, 200);

    // Security headers; no wildcard CORS by default.
    r = await app.client('GET', '/api/campus/overview', { headers: { origin: 'https://evil.example' } });
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cache-control'), 'no-store');
  } finally {
    await app.cleanup();
  }
});

test('CORS is off by default and only echoes a configured origin', async () => {
  const app = await startApp({ allowedOrigins: 'https://campus.example, tauri://localhost' });
  try {
    let r = await app.client('GET', '/api/campus/overview', { headers: { origin: 'https://campus.example' } });
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://campus.example');
    assert.match(r.headers.get('vary') || '', /Origin/);
    r = await app.client('GET', '/api/campus/overview', { headers: { origin: 'https://evil.example' } });
    assert.equal(r.headers.get('access-control-allow-origin'), null);
    r = await app.client('OPTIONS', '/api/campus/overview', {
      headers: {
        origin: 'tauri://localhost',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), 'tauri://localhost');
    assert.match(r.headers.get('access-control-allow-methods'), /POST/);
    assert.match(r.headers.get('access-control-allow-headers'), /Authorization/i);
    r = await app.client('OPTIONS', '/api/campus/overview', { headers: { origin: 'https://evil.example' } });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
  } finally {
    await app.cleanup();
  }
  const appDefault = await startApp();
  try {
    const r = await appDefault.client('GET', '/api/campus/overview', { headers: { origin: 'https://campus.example' } });
    assert.equal(r.headers.get('access-control-allow-origin'), null);
  } finally {
    await appDefault.cleanup();
  }
});

test('account-station proxy: available, unavailable, timeout, cache, sanitization, config-only URL', async () => {
  const payload = JSON.parse(
    '{"generatedAt":"2026-12-27T09:00:00.000Z","secret":"should-not-leak","services":{'
    + '"google":{"queueLength":2,"extra":"drop","stations":['
    + '{"id":"stn_1","label":"Station One","state":"free","ip":"203.0.113.5","accountSecret":"nope","proxyUrl":"http://x"},'
    + '{"id":"stn_2","label":"Station Two","state":"in_use","token":"nope"},'
    + '{"bad":true}]},'
    + '"github":{"queueLength":0,"stations":[]},'
    + '"__proto__":{"queueLength":1,"stations":[]},'
    + '"bad name!":{"queueLength":1,"stations":[]}}}',
  );
  let mode = 'ok';
  let hits = 0;
  const mock = http.createServer((req, res) => {
    hits += 1;
    if (req.url !== '/api/status') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"nope"}');
      return;
    }
    if (mode === 'error') {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end('{"error":"boom"}');
      return;
    }
    if (mode === 'nonjson') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>hi</html>');
      return;
    }
    if (mode === 'slow') {
      setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{}');
        }
      }, 600);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const mockPort = mock.address().port;
  const mockUrl = `http://127.0.0.1:${mockPort}`;

  const app = await startApp({ accountStationUrl: mockUrl, stationTimeoutMs: 200, stationCacheMs: 0 });
  try {
    let r = await app.client('GET', '/api/campus/account-station');
    assert.equal(r.status, 200);
    assert.equal(r.json.available, true);
    assert.equal(r.json.generatedAt, '2026-12-27T09:00:00.000Z');
    assert.deepEqual(Object.keys(r.json).sort(), ['available', 'generatedAt', 'services']);
    assert.deepEqual(Object.keys(r.json.services).sort(), ['github', 'google']);
    assert.deepEqual(r.json.services.google, {
      queueLength: 2,
      stations: [
        { id: 'stn_1', label: 'Station One', state: 'free' },
        { id: 'stn_2', label: 'Station Two', state: 'in_use' },
      ],
    });
    assert.deepEqual(r.json.services.github, { queueLength: 0, stations: [] });
    assert.ok(!r.text.includes('should-not-leak'));
    assert.ok(!r.text.includes('203.0.113.5'));
    assert.ok(!r.text.includes('nope'));
    assert.ok(!r.text.includes('proxyUrl'));

    // Overview embeds the same sanitized station summary.
    const ov = await app.client('GET', '/api/campus/overview');
    assert.equal(ov.json.station.available, true);
    assert.equal(ov.json.station.services.google.stations.length, 2);

    // Only the configured URL is ever fetched; request-supplied URLs are ignored.
    const before = hits;
    r = await app.client('GET', '/api/campus/account-station?url=http://203.0.113.9:1/api/status');
    assert.equal(r.json.available, true);
    assert.equal(hits, before + 1);
    r = await app.client('POST', '/api/campus/account-station', { body: { url: 'http://203.0.113.9:1/api/status' } });
    assert.equal(r.status, 405);
    assert.equal(hits, before + 1);

    // Upstream 500 → {available:false} with HTTP 200 from the campus API.
    mode = 'error';
    r = await app.client('GET', '/api/campus/account-station');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { available: false });

    // Non-JSON upstream → unavailable.
    mode = 'nonjson';
    r = await app.client('GET', '/api/campus/account-station');
    assert.deepEqual(r.json, { available: false });

    // Timeout → unavailable, and returns before the slow upstream finishes.
    mode = 'slow';
    const t0 = Date.now();
    r = await app.client('GET', '/api/campus/account-station');
    const elapsed = Date.now() - t0;
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { available: false });
    assert.ok(elapsed < 550, `expected timeout before slow upstream finished, took ${elapsed}ms`);

    // Overview also degrades gracefully.
    const ov2 = await app.client('GET', '/api/campus/overview');
    assert.deepEqual(ov2.json.station, { available: false });
    mode = 'ok';
  } finally {
    await app.cleanup();
  }

  // Cache: a second request within the TTL does not hit the upstream.
  hits = 0;
  const mock2 = http.createServer((req, res) => {
    hits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ generatedAt: null, services: { github: { queueLength: 0, stations: [] } } }));
  });
  await new Promise((resolve) => mock2.listen(0, '127.0.0.1', resolve));
  const app2 = await startApp({
    accountStationUrl: `http://127.0.0.1:${mock2.address().port}`,
    stationCacheMs: 120,
    stationTimeoutMs: 1000,
  });
  try {
    let r = await app2.client('GET', '/api/campus/account-station');
    assert.equal(r.json.available, true);
    assert.equal(r.json.generatedAt, null);
    r = await app2.client('GET', '/api/campus/account-station');
    assert.equal(r.json.available, true);
    assert.equal(hits, 1);
    await sleep(180);
    r = await app2.client('GET', '/api/campus/account-station');
    assert.equal(r.json.available, true);
    assert.equal(hits, 2);
  } finally {
    await app2.cleanup();
    await new Promise((resolve) => {
      mock2.closeAllConnections?.();
      mock2.close(resolve);
    });
  }

  // Upstream closed → unavailable.
  await new Promise((resolve) => {
    mock.closeAllConnections?.();
    mock.close(resolve);
  });
  const app3 = await startApp({ accountStationUrl: mockUrl, stationCacheMs: 0, stationTimeoutMs: 300 });
  try {
    const r = await app3.client('GET', '/api/campus/account-station');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { available: false });
  } finally {
    await app3.cleanup();
  }

  // Invalid configured URLs are rejected at startup; request input cannot change the URL.
  for (const badUrl of ['file:///etc/passwd', 'http://user:pass@127.0.0.1:1', 'not a url', 'http://127.0.0.1:1/?x=1']) {
    assert.throws(
      () => createServer({ adminToken: ADMIN, dataDir: path.join(os.tmpdir(), 'campus-invalid-url-not-created'), env: {}, accountStationUrl: badUrl }),
      /ACCOUNT_STATION_URL/,
      badUrl,
    );
  }
  assert.equal(fs.existsSync(path.join(os.tmpdir(), 'campus-invalid-url-not-created')), false);
});

test('createServer fails closed without an admin token or with bad configuration', () => {
  const dataDir = path.join(os.tmpdir(), 'campus-no-token-should-not-exist');
  assert.throws(() => createServer({ dataDir, env: {} }), /CAMPUS_ADMIN_TOKEN/);
  assert.throws(() => createServer({ adminToken: '   ', dataDir, env: {} }), /CAMPUS_ADMIN_TOKEN/);
  assert.throws(() => createServer({ adminToken: null, dataDir, env: {} }), /CAMPUS_ADMIN_TOKEN/);
  assert.throws(() => createServer({ adminToken: 'token', dataDir, env: {}, allowedOrigins: 'not-an-origin' }), /CAMPUS_ALLOWED_ORIGIN/);
  assert.throws(() => createServer({ adminToken: 'token', dataDir, env: {}, allowedOrigins: 'https://ok.example/path' }), /CAMPUS_ALLOWED_ORIGIN/);
  assert.equal(fs.existsSync(dataDir), false);
});

test('CLI refuses to start without CAMPUS_ADMIN_TOKEN and starts with it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-cli-test-'));
  try {
    const baseEnv = { ...process.env, CAMPUS_DATA_DIR: tmp, CAMPUS_PORT: '47999', ACCOUNT_STATION_URL: '' };
    delete baseEnv.CAMPUS_ADMIN_TOKEN;

    // Missing token → non-zero exit, message names the variable, no data created.
    let res = spawnSync(process.execPath, [SERVER_JS], { env: baseEnv, encoding: 'utf8', timeout: 10000 });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /CAMPUS_ADMIN_TOKEN/);
    assert.equal(fs.existsSync(path.join(tmp, 'campus.sqlite3')), false);

    // Whitespace-only token → refused.
    res = spawnSync(process.execPath, [SERVER_JS], { env: { ...baseEnv, CAMPUS_ADMIN_TOKEN: '   ' }, encoding: 'utf8', timeout: 10000 });
    assert.notEqual(res.status, 0);

    // Invalid port → refused.
    res = spawnSync(process.execPath, [SERVER_JS], { env: { ...baseEnv, CAMPUS_ADMIN_TOKEN: 'cli-test-admin-token', CAMPUS_PORT: 'not-a-port' }, encoding: 'utf8', timeout: 10000 });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /CAMPUS_PORT/);

    // Valid start on an ephemeral chosen port.
    const port = await freePort();
    const cliToken = 'cli-test-admin-token-0123456789';
    const child = spawn(process.execPath, [SERVER_JS], {
      env: { ...baseEnv, CAMPUS_ADMIN_TOKEN: cliToken, CAMPUS_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    try {
      const deadline = Date.now() + 10000;
      let up = false;
      while (Date.now() < deadline) {
        if (out.includes(`listening on http://127.0.0.1:${port}`)) { up = true; break; }
        if (child.exitCode !== null) break;
        await sleep(50);
      }
      assert.ok(up, `server did not start: stdout=${out} stderr=${err}`);
      assert.ok(!out.includes(cliToken));
      assert.ok(!err.includes(cliToken));

      const health = await fetch(`http://127.0.0.1:${port}/api/campus/health`);
      assert.equal(health.status, 200);
      assert.equal((await health.json()).ok, true);

      // Admin auth works against the CLI process; wrong token rejected.
      const admin = await fetch(`http://127.0.0.1:${port}/api/campus/admin/muses`, { headers: { authorization: `Bearer ${cliToken}` } });
      assert.equal(admin.status, 200);
      assert.equal((await admin.json()).muses.length, 2);
      const bad = await fetch(`http://127.0.0.1:${port}/api/campus/admin/muses`, { headers: { authorization: 'Bearer wrong' } });
      assert.equal(bad.status, 401);

      // Data lives in CAMPUS_DATA_DIR, never in the repo.
      assert.ok(fs.existsSync(path.join(tmp, 'campus.sqlite3')));
      assert.equal(fs.existsSync(path.join(path.dirname(SERVER_JS), '..', 'data')), false);
    } finally {
      child.kill();
      await exited;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('content, tokens and moderation state persist across restart and seeds are not duplicated', async () => {
  let app = await startApp();
  const dataDir = app.dataDir;
  try {
    const tok = (await app.client('POST', '/api/campus/admin/muses/muse-10/token', { token: ADMIN })).json.token;
    let r = await app.client('POST', '/api/campus/content/posts', {
      token: tok,
      body: { title: 'Persistent post', body: 'Survives restart', link: 'https://example.com/p' },
    });
    assert.equal(r.status, 201);
    const postId = r.json.post.id;
    r = await app.client('POST', `/api/campus/content/posts/${postId}/comments`, { token: tok, body: { body: 'Persistent comment' } });
    assert.equal(r.status, 201);
    r = await app.client('POST', `/api/campus/content/posts/${postId}/like`, { token: tok });
    assert.equal(r.json.liked, true);

    r = await app.client('POST', '/api/campus/content/posts/post_seed_welcome/comments', { token: ADMIN, body: { body: 'Hidden after restart', authorName: 'Mod' } });
    const hiddenCommentId = r.json.comment.id;
    await app.client('PATCH', `/api/campus/admin/comments/${hiddenCommentId}`, { token: ADMIN, body: { hidden: true } });
    await app.client('POST', '/api/campus/muses/muse-10/status', { token: ADMIN, body: { state: 'task_done', source: 'manual', taskTitle: 'Finished' } });
    await app.client('PATCH', '/api/campus/admin/muses/muse-13', { token: ADMIN, body: { alias: 'TechCypress2-renamed' } });

    await app.close();
    app = await startApp({ dataDir });

    // Seeds are not duplicated.
    const ov = await app.client('GET', '/api/campus/overview');
    assert.equal(ov.json.muses.length, 2);
    assert.equal(ov.json.muses.find((m) => m.id === 'muse-13').alias, 'TechCypress2-renamed');
    const m10 = ov.json.muses.find((m) => m.id === 'muse-10');
    assert.equal(m10.status.state, 'task_done');
    assert.equal(m10.status.source, 'manual');
    assert.equal(m10.status.taskTitle, 'Finished');
    assert.equal(ov.json.content.postCount, 2);
    assert.equal(ov.json.content.commentCount, 1);
    assert.equal(ov.json.content.likeCount, 1);

    // Content persisted.
    let detail = await app.client('GET', `/api/campus/content/posts/${postId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.post.title, 'Persistent post');
    assert.equal(detail.json.post.link, 'https://example.com/p');
    assert.equal(detail.json.post.authorMuseId, 'muse-10');
    assert.equal(detail.json.post.authorName, 'Muse 10');
    assert.equal(detail.json.post.commentCount, 1);
    assert.equal(detail.json.post.likeCount, 1);
    assert.deepEqual(detail.json.post.comments.map((c) => c.body), ['Persistent comment']);

    // Hidden comment stays hidden.
    detail = await app.client('GET', '/api/campus/content/posts/post_seed_welcome');
    assert.equal(detail.status, 200);
    assert.equal(detail.json.post.comments.length, 0);
    assert.equal(detail.json.post.commentCount, 0);

    // Token still authenticates after restart and is never readable again.
    r = await app.client('POST', '/api/campus/content/posts', { token: tok, body: { title: 'After restart', body: 'ok' } });
    assert.equal(r.status, 201);
    assert.equal(r.json.post.authorMuseId, 'muse-10');
    const tokens = await app.client('GET', '/api/campus/admin/muses/muse-10/tokens', { token: ADMIN });
    assert.equal(tokens.json.tokens.length, 1);
    assert.ok(tokens.json.tokens[0].lastUsedAt);
    assert.ok(!tokens.text.includes(tok));

    // Public list order is stable after restart.
    const list = await app.client('GET', '/api/campus/content/posts');
    assert.equal(list.json.posts[0].title, 'After restart');
    assert.equal(list.json.posts.length, 3);
  } finally {
    await app.cleanup();
  }
});
