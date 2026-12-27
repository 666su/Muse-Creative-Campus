import { createHash, randomUUID } from 'node:crypto';
import { protectField, unprotectField } from './vault.js';
import { memberCapabilities, officeKeyForMemberId } from './office-scheduler.js';

// Minimal, authenticated member-action projections over the canonical office
// database. These helpers never return account UUIDs, Worker Tokens, task
// titles/prompts/results or private message history. The full owner snapshot
// stays unmounted on the campus chain.

export const CHAT_BRIDGE_TTL_MS = 30_000;
export const CHAT_LEASE_MS = 30_000;
export const CHAT_MAX_CONTENT = 4_000;
export const CHAT_OPEN_TTL_MS = 60_000;
export const CHAT_OPEN_LEASE_MS = 30_000;
const MAX_TASK_SUMMARY = 20;
const OFFICE_KEY_RE = /^muse_[0-9a-f]{24}$/;
const schemaReady = new WeakSet();

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function clip(value, name, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(`invalid ${name}`, 400);
  return value.trim();
}

function integer(value, name, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) fail(`invalid ${name}`, 400);
  return n;
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function ensureSchema(db) {
  if (schemaReady.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS office_chat_requests (
      id TEXT PRIMARY KEY,
      requester_member_id TEXT NOT NULL,
      target_member_id TEXT NOT NULL REFERENCES office_members(id),
      dedupe_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      content TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','delivering','delivered','failed','uncertain','cancelled')),
      error_code TEXT,
      bridge_instance TEXT,
      lease_until INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      delivered_at INTEGER,
      UNIQUE(requester_member_id, dedupe_key)
    );
    CREATE INDEX IF NOT EXISTS office_chat_requests_target
      ON office_chat_requests(target_member_id, state, created_at);
    CREATE INDEX IF NOT EXISTS office_chat_requests_requester
      ON office_chat_requests(requester_member_id, created_at);
    CREATE TABLE IF NOT EXISTS office_chat_bridge_presence (
      member_id TEXT PRIMARY KEY REFERENCES office_members(id),
      instance_id TEXT,
      last_seen INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS office_chat_open_requests (
      id TEXT PRIMARY KEY,
      requester_member_id TEXT NOT NULL,
      target_member_id TEXT NOT NULL REFERENCES office_members(id),
      dedupe_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending','claimed','opened','failed','expired')),
      error_code TEXT,
      bridge_instance TEXT,
      lease_until INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      opened_at INTEGER,
      UNIQUE(requester_member_id, dedupe_key)
    );
    CREATE INDEX IF NOT EXISTS office_chat_open_requests_target
      ON office_chat_open_requests(target_member_id, state, created_at);
  `);
  schemaReady.add(db);
}

function memberRow(office, memberId) {
  if (typeof memberId !== 'string' || !memberId) return null;
  return office.db.prepare('SELECT * FROM office_members WHERE id=?').get(memberId) ?? null;
}

function resolveMember(office, query = {}) {
  const { officeKey, memberId } = query;
  if (officeKey !== undefined && officeKey !== null && officeKey !== '') {
    if (typeof officeKey !== 'string' || !OFFICE_KEY_RE.test(officeKey)) fail('invalid officeKey', 400);
    const rows = office.db.prepare('SELECT * FROM office_members').all();
    const row = rows.find(candidate => officeKeyForMemberId(candidate.id) === officeKey);
    if (!row) fail('member not found', 404);
    if (memberId !== undefined && memberId !== null && memberId !== '' && memberId !== row.id) {
      fail('member target mismatch', 409);
    }
    return row;
  }
  if (memberId !== undefined && memberId !== null && memberId !== '') {
    if (typeof memberId !== 'string' || memberId.length > 128) fail('invalid memberId', 400);
    const row = memberRow(office, memberId);
    if (!row) fail('member not found', 404);
    return row;
  }
  fail('officeKey or memberId is required', 400);
}

function bridgePresence(office, memberId, now) {
  const row = office.db.prepare(
    'SELECT instance_id, last_seen FROM office_chat_bridge_presence WHERE member_id=?',
  ).get(memberId);
  const lastSeenAt = row?.last_seen ?? null;
  return {
    connected: lastSeenAt != null && now - lastSeenAt <= CHAT_BRIDGE_TTL_MS,
    lastSeenAt,
    instanceId: row?.instance_id ?? null,
  };
}

function touchBridgePresence(office, memberId, instanceId, now) {
  office.db.prepare(`
    INSERT INTO office_chat_bridge_presence(member_id, instance_id, last_seen, updated_at)
    VALUES(?,?,?,?)
    ON CONFLICT(member_id) DO UPDATE SET
      instance_id=excluded.instance_id,
      last_seen=excluded.last_seen,
      updated_at=excluded.updated_at
  `).run(memberId, instanceId, now, now);
}

function chatActor(office, actor) {
  if (actor === 'owner') return { kind: 'owner', id: 'owner' };
  const row = memberRow(office, actor);
  if (!row || !row.enabled) fail('member not found or disabled', 404);
  if (office.isTalentPoolHome(row.home_department)) {
    fail('talent pool members cannot initiate chat', 403);
  }
  return { kind: 'member', id: row.id, row };
}

function requestView(office, row) {
  return {
    id: row.id,
    state: row.state,
    errorCode: row.error_code ?? null,
    targetOfficeKey: officeKeyForMemberId(row.target_member_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deliveredAt: row.delivered_at ?? null,
  };
}

/** Safe operator identity for the authenticated Worker Token or owner token. */
export function operatorSummary(office, actor) {
  ensureSchema(office.db);
  if (actor === 'owner') {
    return {
      kind: 'owner',
      displayName: '园区所有者',
      canDispatchAll: true,
      canDispatch: true,
      managedDepartments: [],
    };
  }
  const row = memberRow(office, actor);
  if (!row || !row.enabled) fail('member not found or disabled', 404);
  const inTalentPool = office.isTalentPoolHome(row.home_department);
  const managedDepartments = row.role === 'manager' && !inTalentPool
    ? office.managedDepartments(actor).map(department => ({ id: department.id, name: department.name }))
    : [];
  return {
    kind: 'member',
    memberId: row.id,
    officeKey: officeKeyForMemberId(row.id),
    displayName: row.name,
    providerId: row.provider_id ?? 'muse',
    role: row.role,
    enabled: !!row.enabled,
    inTalentPool,
    canDispatch: row.role === 'manager' && !inTalentPool,
    canDispatchAll: false,
    isCompanyManager: office.companyManagerOf(row.id) != null,
    managedDepartments,
  };
}

/**
 * Minimal job progress projection: state and timestamps only. No task title,
 * prompt, result, visible reply or private meeting text leaves this endpoint.
 * Owner sees all; a manager sees managed departments; a member sees self.
 */
export function taskSummary(office, actor, query = {}) {
  ensureSchema(office.db);
  const target = resolveMember(office, query);
  const limit = integer(query.limit, 'limit', 1, MAX_TASK_SUMMARY, 10);
  const actorRow = actor === 'owner' ? null : memberRow(office, actor);
  if (actor !== 'owner') {
    if (!actorRow || !actorRow.enabled) fail('member not found or disabled', 404);
    if (actor !== target.id) {
      const targetInTalentPool = office.isTalentPoolHome(target.home_department);
      let allowed = false;
      if (!targetInTalentPool && actorRow.role === 'manager' && !office.isTalentPoolHome(actorRow.home_department)) {
        try {
          allowed = office.canManageDepartment(actor, office.effectiveDepartment(target));
        } catch {
          allowed = false;
        }
      }
      if (!allowed) fail('department permission denied', 403);
    }
  }
  const select = `
    SELECT j.id, j.state, j.department_id, j.target_member, j.assigned_member,
           j.created_at, j.updated_at, j.progress_at, (t.job_id IS NOT NULL) AS is_meeting
    FROM office_jobs j
    LEFT JOIN office_meeting_turns t ON t.job_id=j.id
  `;
  let rows;
  if (actor === 'owner') {
    rows = office.db.prepare(`${select}
      WHERE (j.target_member=? OR j.assigned_member=?)
      ORDER BY j.updated_at DESC, j.id DESC LIMIT ?`).all(target.id, target.id, limit);
  } else {
    // Meeting turn jobs remain hidden from bystander managers unless the actor
    // is an explicit participant of that meeting.
    rows = office.db.prepare(`${select}
      LEFT JOIN office_meeting_participants p
        ON p.meeting_id=t.meeting_id AND p.member_id=?
      WHERE (j.target_member=? OR j.assigned_member=?)
        AND (t.job_id IS NULL OR p.member_id IS NOT NULL)
      ORDER BY j.updated_at DESC, j.id DESC LIMIT ?`).all(actor, target.id, target.id, limit);
  }
  return {
    generatedAt: office.clock(),
    target: {
      memberId: target.id,
      officeKey: officeKeyForMemberId(target.id),
      displayName: target.name,
    },
    jobs: rows.map(row => ({
      jobId: row.id,
      state: row.state,
      departmentId: row.department_id,
      targetMemberId: row.target_member,
      assignedMemberId: row.assigned_member,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      progressAt: row.progress_at ?? null,
      isMeeting: !!row.is_meeting,
    })),
  };
}

/** Check whether the target member has a verified, currently polling desktop bridge. */
export function chatStatus(office, actor, query = {}) {
  ensureSchema(office.db);
  const requester = chatActor(office, actor);
  const target = resolveMember(office, query);
  const now = office.clock();
  const inTalentPool = office.isTalentPoolHome(target.home_department);
  const providerId = target.provider_id ?? 'muse';
  const capabilities = memberCapabilities(target, { inTalentPool });
  const self = requester.kind === 'member' && requester.id === target.id;
  const bridge = bridgePresence(office, target.id, now);
  let eligible = true;
  let reason = null;
  if (!target.enabled) {
    eligible = false;
    reason = 'target_disabled';
  } else if (self) {
    eligible = false;
    reason = 'self_target';
  } else if (providerId !== 'muse' || !capabilities.chat) {
    eligible = false;
    reason = 'unsupported_provider';
  } else if (!bridge.connected) {
    eligible = false;
    reason = 'bridge_offline';
  }
  return {
    generatedAt: now,
    target: {
      memberId: target.id,
      officeKey: officeKeyForMemberId(target.id),
      displayName: target.name,
      providerId,
      enabled: !!target.enabled,
      inTalentPool,
      capabilityChat: capabilities.chat,
      self,
    },
    bridgeConnected: bridge.connected,
    bridgeLastSeenAt: bridge.lastSeenAt,
    eligible,
    reason,
  };
}

/**
 * Register one authenticated chat request. The request is only accepted when
 * the target's desktop bridge has recently verified its Worker Token binding;
 * it is never reported as delivered here.
 */
export function chatCreate(office, actor, body = {}) {
  ensureSchema(office.db);
  const requester = chatActor(office, actor);
  const target = resolveMember(office, { officeKey: body.officeKey, memberId: body.memberId });
  const content = clip(body.content, 'message', CHAT_MAX_CONTENT);
  const requestId = clip(body.requestId, 'request ID', 128);
  const now = office.clock();
  if (requester.kind === 'member' && requester.id === target.id) {
    fail('cannot send a direct message to yourself', 400);
  }
  if (!target.enabled) fail('target member is disabled', 409);
  const inTalentPool = office.isTalentPoolHome(target.home_department);
  const providerId = target.provider_id ?? 'muse';
  const capabilities = memberCapabilities(target, { inTalentPool });
  if (providerId !== 'muse' || !capabilities.chat) fail('member provider does not support chat', 409);
  const fingerprint = digest(JSON.stringify([target.id, content]));
  return office.tx(() => {
    const old = office.db.prepare(
      'SELECT * FROM office_chat_requests WHERE requester_member_id=? AND dedupe_key=?',
    ).get(requester.id, requestId);
    if (old) {
      if (old.request_hash !== fingerprint) fail('request ID already used for different message', 409);
      return { ...requestView(office, old), repeated: true };
    }
    const bridge = bridgePresence(office, target.id, now);
    if (!bridge.connected) {
      fail('chat bridge offline: desktop bridge has not been verified for this member', 409);
    }
    const recent = office.db.prepare(
      'SELECT COUNT(*) AS n FROM office_chat_requests WHERE requester_member_id=? AND created_at>=?',
    ).get(requester.id, now - 86_400_000).n;
    if (recent >= 200) fail('chat rolling 24-hour request limit reached', 409);
    const requestRowId = randomUUID();
    office.db.prepare(`
      INSERT INTO office_chat_requests(
        id, requester_member_id, target_member_id, dedupe_key, request_hash, content,
        state, error_code, bridge_instance, lease_until, created_at, updated_at, delivered_at
      ) VALUES(?,?,?,?,?,?,'pending',NULL,NULL,NULL,?,?,NULL)
    `).run(requestRowId, requester.id, target.id, requestId, fingerprint, protectField(content), now, now);
    office.event(requester.id, 'chat.requested', requestRowId);
    return {
      id: requestRowId,
      state: 'pending',
      errorCode: null,
      targetOfficeKey: officeKeyForMemberId(target.id),
      createdAt: now,
      updatedAt: now,
      deliveredAt: null,
      repeated: false,
    };
  });
}

/** Requester/owner-only status read; other members get 404, not existence leaks. */
export function chatGet(office, actor, requestId) {
  ensureSchema(office.db);
  if (typeof requestId !== 'string' || !requestId || requestId.length > 128) fail('invalid request ID', 400);
  const row = office.db.prepare('SELECT * FROM office_chat_requests WHERE id=?').get(requestId);
  if (!row) fail('chat request not found', 404);
  if (actor !== 'owner' && row.requester_member_id !== actor) fail('chat request not found', 404);
  return requestView(office, row);
}

/** Desktop bridge heartbeat using the target member's own Worker Token. */
export function chatBridgePresence(office, actor, body = {}) {
  ensureSchema(office.db);
  const member = office.member(actor);
  const instanceId = clip(body.instanceId, 'instance ID', 128);
  const now = office.clock();
  touchBridgePresence(office, member.id, instanceId, now);
  const pending = office.db.prepare(
    "SELECT COUNT(*) AS n FROM office_chat_requests WHERE target_member_id=? AND state='pending'",
  ).get(member.id).n;
  return {
    ok: true,
    generatedAt: now,
    memberId: member.id,
    officeKey: officeKeyForMemberId(member.id),
    providerId: member.provider_id ?? 'muse',
    pending,
  };
}

/**
 * Atomically lease pending requests to the target's own Worker Token holder.
 * A delivering lease that expires without a receipt becomes 'uncertain' and is
 * never automatically re-sent, avoiding duplicate external messages.
 */
export function chatBridgeClaim(office, actor, body = {}) {
  ensureSchema(office.db);
  const member = office.member(actor);
  const instanceId = clip(body.instanceId, 'instance ID', 128);
  const limit = integer(body.limit, 'limit', 1, 10, 4);
  const now = office.clock();
  return office.tx(() => {
    touchBridgePresence(office, member.id, instanceId, now);
    office.db.prepare(`
      UPDATE office_chat_requests
      SET state='uncertain', error_code='delivery_receipt_missing', updated_at=?
      WHERE target_member_id=? AND state='delivering' AND lease_until IS NOT NULL AND lease_until<=?
    `).run(now, member.id, now);
    const rows = office.db.prepare(`
      SELECT * FROM office_chat_requests
      WHERE target_member_id=? AND state='pending'
      ORDER BY created_at, id LIMIT ?
    `).all(member.id, limit);
    const items = [];
    for (const row of rows) {
      const updated = office.db.prepare(`
        UPDATE office_chat_requests
        SET state='delivering', bridge_instance=?, lease_until=?, updated_at=?
        WHERE id=? AND state='pending'
      `).run(instanceId, now + CHAT_LEASE_MS, now, row.id);
      if (updated.changes !== 1) continue;
      const requester = memberRow(office, row.requester_member_id);
      items.push({
        id: row.id,
        memberId: member.id,
        providerId: member.provider_id ?? 'muse',
        requesterName: row.requester_member_id === 'owner' ? '园区所有者' : (requester?.name ?? '未知成员'),
        requesterOfficeKey: requester ? officeKeyForMemberId(requester.id) : null,
        content: unprotectField(row.content),
        createdAt: row.created_at,
      });
    }
    return { items, generatedAt: now, leaseUntil: now + CHAT_LEASE_MS };
  });
}

/** Desktop bridge confirms whether the existing direct-message send succeeded. */
export function chatBridgeComplete(office, actor, requestId, body = {}) {
  ensureSchema(office.db);
  const member = office.member(actor);
  if (typeof requestId !== 'string' || !requestId || requestId.length > 128) fail('invalid request ID', 400);
  const instanceId = clip(body.instanceId, 'instance ID', 128);
  const state = body.state;
  if (!['delivered', 'failed'].includes(state)) fail('invalid chat delivery state', 400);
  let errorCode = null;
  if (state === 'failed') {
    errorCode = body.errorCode == null || body.errorCode === '' ? 'desktop_send_failed' : String(body.errorCode);
    if (!/^[a-z0-9_]{1,64}$/.test(errorCode)) fail('invalid error code', 400);
  }
  const now = office.clock();
  return office.tx(() => {
    const row = office.db.prepare(
      'SELECT * FROM office_chat_requests WHERE id=? AND target_member_id=?',
    ).get(requestId, member.id);
    if (!row) fail('chat request not found', 404);
    if (row.state === state && row.bridge_instance === instanceId) {
      return { ok: true, id: row.id, state, repeated: true, updatedAt: row.updated_at };
    }
    if (row.state !== 'delivering' || row.bridge_instance !== instanceId) {
      fail('chat delivery lease mismatch or already finalized', 409);
    }
    // Delivered content is cleared so the queue does not retain message text.
    office.db.prepare(`
      UPDATE office_chat_requests
      SET state=?, error_code=?, content=?, delivered_at=?, updated_at=?
      WHERE id=?
    `).run(
      state,
      errorCode,
      state === 'delivered' ? '' : row.content,
      state === 'delivered' ? now : null,
      now,
      row.id,
    );
    office.event(member.id, state === 'delivered' ? 'chat.delivered' : 'chat.failed', row.id);
    return { ok: true, id: row.id, state, repeated: false, updatedAt: now };
  });
}

// ---- Cloud chat page jump -------------------------------------------------
//
// "Open cloud chat" asks the local Muse Creative Campus desktop app to switch
// to the member's already logged-in Muse account and show its cloud chat page
// (https://muse.ai). The public directory/office projections still never
// return the account UUID; only an authenticated campus owner can read the
// exact binding, and the desktop app resolves the account by UUID, never by
// display name.

function openRequestView(office, row) {
  return {
    id: row.id,
    state: row.state,
    errorCode: row.error_code ?? null,
    targetOfficeKey: officeKeyForMemberId(row.target_member_id),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    openedAt: row.opened_at ?? null,
  };
}

/** Owner-only exact account binding used to switch the desktop to that Muse. */
export function accountBinding(office, actor, officeKey) {
  ensureSchema(office.db);
  chatActor(office, actor);
  if (actor !== 'owner') fail('only the campus owner may read the account binding', 403);
  if (typeof officeKey !== 'string' || !OFFICE_KEY_RE.test(officeKey)) fail('invalid officeKey', 400);
  const target = resolveMember(office, { officeKey });
  return {
    memberId: target.id,
    officeKey,
    providerId: target.provider_id ?? 'muse',
    accountUuid: target.muse_uuid,
    enabled: !!target.enabled,
    inTalentPool: office.isTalentPoolHome(target.home_department),
  };
}

/**
 * Register an authenticated request to open the target member's cloud chat
 * page through the target's own verified desktop bridge. Only accepted while
 * that bridge has recently reported presence; the page never claims success
 * before the desktop confirms `opened`.
 */
export function chatOpenCreate(office, actor, body = {}) {
  ensureSchema(office.db);
  const requester = chatActor(office, actor);
  const target = resolveMember(office, { officeKey: body.officeKey, memberId: body.memberId });
  const requestId = clip(body.requestId, 'request ID', 128);
  const now = office.clock();
  if (requester.kind === 'member' && requester.id === target.id) {
    fail('cannot open your own cloud chat from the campus page', 400);
  }
  if (!target.enabled) fail('target member is disabled', 409);
  const providerId = target.provider_id ?? 'muse';
  if (providerId !== 'muse') fail('member provider does not support cloud chat', 409);
  const fingerprint = digest(JSON.stringify([target.id]));
  return office.tx(() => {
    const old = office.db.prepare(
      'SELECT * FROM office_chat_open_requests WHERE requester_member_id=? AND dedupe_key=?',
    ).get(requester.id, requestId);
    if (old) {
      if (old.request_hash !== fingerprint) fail('request ID already used for a different member', 409);
      return { ...openRequestView(office, old), repeated: true };
    }
    const bridge = bridgePresence(office, target.id, now);
    if (!bridge.connected) {
      fail('chat bridge offline: start the Muse 执行端 for this member or open this page inside the desktop 3D 园区 view', 409);
    }
    const recent = office.db.prepare(
      'SELECT COUNT(*) AS n FROM office_chat_open_requests WHERE requester_member_id=? AND created_at>=?',
    ).get(requester.id, now - 86_400_000).n;
    if (recent >= 200) fail('open-request rolling 24-hour limit reached', 409);
    const requestRowId = randomUUID();
    office.db.prepare(`
      INSERT INTO office_chat_open_requests(
        id, requester_member_id, target_member_id, dedupe_key, request_hash,
        state, error_code, bridge_instance, lease_until, created_at, updated_at, opened_at
      ) VALUES(?,?,?,?,?,'pending',NULL,NULL,NULL,?,?,NULL)
    `).run(requestRowId, requester.id, target.id, requestId, fingerprint, now, now);
    office.event(requester.id, 'chat.open_requested', requestRowId);
    return {
      id: requestRowId,
      state: 'pending',
      errorCode: null,
      targetOfficeKey: officeKeyForMemberId(target.id),
      createdAt: now,
      updatedAt: now,
      openedAt: null,
      repeated: false,
    };
  });
}

/** Requester/owner-only status read; other members get 404. */
export function chatOpenGet(office, actor, requestId) {
  ensureSchema(office.db);
  if (typeof requestId !== 'string' || !requestId || requestId.length > 128) fail('invalid request ID', 400);
  const row = office.db.prepare('SELECT * FROM office_chat_open_requests WHERE id=?').get(requestId);
  if (!row) fail('open request not found', 404);
  if (actor !== 'owner' && row.requester_member_id !== actor) fail('open request not found', 404);
  return openRequestView(office, row);
}

/**
 * Desktop bridge leases pending open requests for its own verified member.
 * Expired or unacknowledged leases are finalized as expired and never retried
 * automatically (a second click is an explicit new request).
 */
export function chatOpenBridgeClaim(office, actor, body = {}) {
  ensureSchema(office.db);
  const member = office.member(actor);
  const instanceId = clip(body.instanceId, 'instance ID', 128);
  const limit = integer(body.limit, 'limit', 1, 10, 2);
  const now = office.clock();
  return office.tx(() => {
    touchBridgePresence(office, member.id, instanceId, now);
    office.db.prepare(`
      UPDATE office_chat_open_requests
      SET state='expired', error_code='open_request_expired', updated_at=?
      WHERE target_member_id=? AND state='pending' AND created_at<=?
    `).run(now, member.id, now - CHAT_OPEN_TTL_MS);
    office.db.prepare(`
      UPDATE office_chat_open_requests
      SET state='expired', error_code='open_receipt_missing', updated_at=?
      WHERE target_member_id=? AND state='claimed' AND lease_until IS NOT NULL AND lease_until<=?
    `).run(now, member.id, now);
    const rows = office.db.prepare(`
      SELECT * FROM office_chat_open_requests
      WHERE target_member_id=? AND state='pending'
      ORDER BY created_at, id LIMIT ?
    `).all(member.id, limit);
    const items = [];
    for (const row of rows) {
      const updated = office.db.prepare(`
        UPDATE office_chat_open_requests
        SET state='claimed', bridge_instance=?, lease_until=?, updated_at=?
        WHERE id=? AND state='pending'
      `).run(instanceId, now + CHAT_OPEN_LEASE_MS, now, row.id);
      if (updated.changes !== 1) continue;
      const requester = memberRow(office, row.requester_member_id);
      items.push({
        id: row.id,
        memberId: member.id,
        providerId: member.provider_id ?? 'muse',
        requesterName: row.requester_member_id === 'owner' ? '园区所有者' : (requester?.name ?? '未知成员'),
        requesterOfficeKey: requester ? officeKeyForMemberId(requester.id) : null,
        createdAt: row.created_at,
      });
    }
    return { items, generatedAt: now, leaseUntil: now + CHAT_OPEN_LEASE_MS };
  });
}

/** Desktop bridge confirms whether the account switch / cloud page open worked. */
export function chatOpenBridgeComplete(office, actor, requestId, body = {}) {
  ensureSchema(office.db);
  const member = office.member(actor);
  if (typeof requestId !== 'string' || !requestId || requestId.length > 128) fail('invalid request ID', 400);
  const instanceId = clip(body.instanceId, 'instance ID', 128);
  const state = body.state;
  if (!['opened', 'failed'].includes(state)) fail('invalid open state', 400);
  let errorCode = null;
  if (state === 'failed') {
    errorCode = body.errorCode == null || body.errorCode === '' ? 'desktop_open_failed' : String(body.errorCode);
    if (!/^[a-z0-9_]{1,64}$/.test(errorCode)) fail('invalid error code', 400);
  }
  const now = office.clock();
  return office.tx(() => {
    const row = office.db.prepare(
      'SELECT * FROM office_chat_open_requests WHERE id=? AND target_member_id=?',
    ).get(requestId, member.id);
    if (!row) fail('open request not found', 404);
    if (row.state === state && row.bridge_instance === instanceId) {
      return { ok: true, id: row.id, state, repeated: true, updatedAt: row.updated_at };
    }
    if (row.state !== 'claimed' || row.bridge_instance !== instanceId) {
      fail('open request lease mismatch or already finalized', 409);
    }
    office.db.prepare(`
      UPDATE office_chat_open_requests
      SET state=?, error_code=?, opened_at=?, updated_at=?
      WHERE id=?
    `).run(state, errorCode, state === 'opened' ? now : null, now, row.id);
    office.event(member.id, state === 'opened' ? 'chat.opened' : 'chat.open_failed', row.id);
    return { ok: true, id: row.id, state, repeated: false, updatedAt: now };
  });
}
