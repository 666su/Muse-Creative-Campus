import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolveConfig } from './config.js';
import { HttpError, isPlainObject } from './errors.js';
import { createStationClient } from './station.js';
import { openStore } from './store.js';
import { createOfficeAdapter, openOfficeStore } from './office.js';
import { extractBearer, generateMuseToken, newId, safeEqual, sanitizePathForLog, sha256Hex } from './security.js';
import {
  validateActorKey,
  validateAlias,
  validateAuthorName,
  validateAvatarColor,
  validateAvatarSeed,
  validateCommentBody,
  validateCursor,
  validateDisplayName,
  validateEnabled,
  validateHidden,
  validateLimit,
  validateLink,
  validateMuseId,
  validatePostBody,
  validateRole,
  validateSource,
  validateState,
  validateTaskTitle,
  validateTitle,
  resolveAuthor,
} from './validation.js';

export const MAX_BODY_BYTES = 64 * 1024;

function iso(ms) {
  return new Date(ms).toISOString();
}

function decodeParam(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, 'invalid_path', 'Malformed URL path parameter');
  }
}

function sendJson(res, status, payload, extraHeaders = null) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  const text = JSON.stringify(payload);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(text)),
  };
  if (extraHeaders) Object.assign(headers, extraHeaders);
  res.writeHead(status, headers);
  res.end(text);
}

function handleError(res, err) {
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
    return;
  }
  if (err instanceof HttpError) {
    sendJson(res, err.status, { ...(err.extra || {}), error: err.code, message: err.message }, err.headers);
    return;
  }
  // Never leak stack traces or request contents to clients or logs.
  const summary = err && err.message ? String(err.message).slice(0, 200) : 'unknown';
  console.error(`[campus-api] internal error: ${summary}`);
  sendJson(res, 500, { error: 'internal_error', message: 'Internal server error' });
}

/**
 * Read the raw request body with a hard size cap. Rejects with 413 as soon as
 * the declared Content-Length or the streamed byte count exceeds the limit.
 */
function readRawBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = req.headers['content-length'];
    if (declared !== undefined) {
      const n = Number(declared);
      if (!Number.isFinite(n) || n < 0) {
        reject(new HttpError(400, 'bad_request', 'Invalid Content-Length header'));
        return;
      }
      if (n > limit) {
        // Drain without buffering; the connection is closed after the 413.
        req.resume();
        reject(new HttpError(413, 'payload_too_large', 'Request body exceeds the 64 KB limit', null, { Connection: 'close' }));
        return;
      }
    }

    const chunks = [];
    let size = 0;
    let settled = false;

    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
    };
    const onData = (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        cleanup();
        // Keep draining so the client can finish sending and read the 413.
        req.on('data', () => {});
        req.resume();
        reject(new HttpError(413, 'payload_too_large', 'Request body exceeds the 64 KB limit', null, { Connection: 'close' }));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new HttpError(400, 'bad_request', 'Request stream error'));
    };
    const onAborted = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new HttpError(400, 'bad_request', 'Request aborted'));
    };

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (raw.length === 0) return {};
  const mediaType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    throw new HttpError(415, 'unsupported_media_type', 'Content-Type must be application/json');
  }
  let text = raw.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body is not valid JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, 'invalid_body', 'Request body must be a JSON object');
  }
  return parsed;
}

/**
 * Build the campus HTTP server. The returned server is not listening yet and
 * exposes `server.app = { store, config, stationClient, close }`.
 *
 * Options (all optional except a non-empty admin token via option or env):
 *   adminToken, dataDir, accountStationUrl, stationTimeoutMs, stationCacheMs,
 *   allowedOrigins, now, logRequests, env
 */
export function createServer(options = {}) {
  const config = resolveConfig(options);
  const store = openStore({ dataDir: config.dataDir, now: config.now });
  let officeStore;
  let officeAdapter;
  try {
    officeStore = openOfficeStore({
      dataDir: config.dataDir,
      dbPath: config.officeDbPath,
      clock: config.now,
    });
    officeAdapter = createOfficeAdapter({ office: officeStore.office, dataKind: config.officeSource });
  } catch (error) {
    // Do not leak the already-open campus roster store when the canonical
    // office database cannot be initialized (bad path, locked file, vault
    // claim conflict, ...). A later retry in the same process must be clean.
    try { store.close(); } catch { /* ignore */ }
    try { officeStore?.close(); } catch { /* ignore */ }
    throw error;
  }
  const stationClient = createStationClient({
    baseUrl: config.accountStationUrl,
    timeoutMs: config.stationTimeoutMs,
    cacheMs: config.stationCacheMs,
  });
  const now = () => config.now();

  // ---- Authentication ----------------------------------------------------

  function authenticate(req) {
    const token = extractBearer(req);
    if (!token) return null;
    if (safeEqual(token, config.adminToken)) return { kind: 'admin', id: null };
    const row = store.findActiveTokenByHash(sha256Hex(token));
    if (!row) return null;
    store.touchToken(row.token_id, iso(now()));
    return { kind: 'muse', id: row.muse_id, tokenId: row.token_id, displayName: row.display_name };
  }

  function requireAuth(req) {
    const auth = authenticate(req);
    if (!auth) {
      throw new HttpError(401, 'unauthorized', 'A valid Bearer token is required', null, { 'WWW-Authenticate': 'Bearer' });
    }
    return auth;
  }

  function requireAdmin(req) {
    const auth = requireAuth(req);
    if (auth.kind !== 'admin') throw new HttpError(403, 'forbidden', 'Admin token required');
    return auth;
  }

  function requireWrite(req) {
    return requireAuth(req);
  }

  function officeCall(fn) {
    try {
      return fn();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const status = Number.isInteger(err?.status)
        ? err.status
        : /not found/i.test(String(err?.message)) ? 404 : 400;
      throw new HttpError(status, 'office_error', String(err?.message || err));
    }
  }

  // Office write routes accept either the campus admin token (owner scope) or
  // a real office worker token. The scheduler itself enforces department /
  // company scope, so a manager token can never hire outside its authority.
  function officeWriteActor(req) {
    const auth = authenticate(req);
    if (auth?.kind === 'admin') return 'owner';
    if (auth) throw new HttpError(403, 'forbidden', 'Office manager token required');
    const token = extractBearer(req);
    if (!token) {
      throw new HttpError(401, 'unauthorized', 'A valid admin or office worker token is required', null, {
        'WWW-Authenticate': 'Bearer',
      });
    }
    return officeCall(() => officeAdapter.authenticateWorker(`Bearer ${token}`));
  }

  // ---- Handlers ----------------------------------------------------------

  async function handleHealth({ res }) {
    sendJson(res, 200, { ok: true, serverTime: iso(now()) });
  }

  async function handleOverview({ res }) {
    const nowMs = now();
    const muses = store.listMuses({ enabledOnly: true }).map((muse) => ({
      ...muse,
      status: store.getStatusFor(muse.id, nowMs),
    }));
    const content = store.counts();
    const station = await stationClient.getStatus();
    sendJson(res, 200, { serverTime: iso(nowMs), muses, content, station });
  }

  async function handleAccountStation({ res }) {
    sendJson(res, 200, await stationClient.getStatus());
  }

  // ---- Organization directory (minimal projection) -----------------------

  async function handleOrgOverview({ res }) {
    sendJson(res, 200, officeCall(() => officeAdapter.overview()));
  }

  function orgMembersHandler(scope, { fromParam = false } = {}) {
    return async ({ res, url, params }) => {
      const id = fromParam ? decodeParam(params[0]) : undefined;
      const result = officeCall(() => officeAdapter.members({
        scope,
        id,
        cursor: url.searchParams.get('cursor') ?? undefined,
        limit: url.searchParams.get('limit') ?? undefined,
      }));
      sendJson(res, 200, result);
    };
  }

  async function handleOrgOffice({ res, params }) {
    const officeKey = decodeParam(params[0]);
    const result = officeCall(() => officeAdapter.officeByKey(officeKey));
    if (!result) throw new HttpError(404, 'not_found', 'Office not found');
    sendJson(res, 200, result);
  }

  async function handleOrgOfficeAccountBinding({ req, res, params }) {
    const actor = officeWriteActor(req);
    const officeKey = decodeParam(params[0]);
    sendJson(res, 200, officeCall(() => officeAdapter.accountBinding(actor, officeKey)));
  }

  async function handleOrgCreateCompany({ req, res }) {
    requireAdmin(req);
    const body = await readJsonBody(req);
    sendJson(res, 201, officeCall(() => officeAdapter.addCompany(body)));
  }

  async function handleOrgCreateDepartment({ req, res }) {
    requireAdmin(req);
    const body = await readJsonBody(req);
    sendJson(res, 201, officeCall(() => officeAdapter.addDepartment(body)));
  }

  async function handleOrgPatchDepartment({ req, res, params }) {
    requireAdmin(req);
    const departmentId = decodeParam(params[0]);
    const body = await readJsonBody(req);
    sendJson(res, 200, officeCall(() => officeAdapter.setDepartmentCompany(departmentId, body)));
  }

  async function handleOrgSetCompanyManager({ req, res, params }) {
    requireAdmin(req);
    const companyId = decodeParam(params[0]);
    const body = await readJsonBody(req);
    sendJson(res, 200, officeCall(() => officeAdapter.setCompanyManager(companyId, body.memberId)));
  }

  async function handleOrgClearCompanyManager({ req, res, params }) {
    requireAdmin(req);
    const companyId = decodeParam(params[0]);
    sendJson(res, 200, officeCall(() => officeAdapter.clearCompanyManager(companyId)));
  }

  async function handleOrgRegisterTalent({ req, res }) {
    requireAdmin(req);
    const body = await readJsonBody(req);
    sendJson(res, 201, officeCall(() => officeAdapter.registerTalent(body)));
  }

  async function handleOrgAddMember({ req, res }) {
    requireAdmin(req);
    const body = await readJsonBody(req);
    sendJson(res, 201, officeCall(() => officeAdapter.addMember(body)));
  }

  async function handleOrgHire({ req, res, params }) {
    const actor = officeWriteActor(req);
    const memberId = decodeParam(params[0]);
    const body = await readJsonBody(req);
    const result = officeCall(() => officeAdapter.hire(actor, memberId, body.departmentId));
    sendJson(res, 200, {
      ok: true,
      memberId: result.id,
      departmentId: result.departmentId,
      companyId: result.companyId ?? null,
    });
  }

  async function handleOrgSubmitJob({ req, res }) {
    const actor = officeWriteActor(req);
    const body = await readJsonBody(req);
    const result = officeCall(() => officeAdapter.submit(actor, {
      ...body,
      requestId: body.requestId || randomUUID(),
    }));
    sendJson(res, 200, { id: result.id, state: result.state, repeated: Boolean(result.repeated) });
  }

  // ---- Authenticated member actions (minimal projections) -----------------

  function officeWorkerActor(req) {
    return officeCall(() => officeAdapter.authenticateWorker(req.headers.authorization));
  }

  async function handleOrgOperator({ req, res }) {
    const actor = officeWriteActor(req);
    sendJson(res, 200, officeCall(() => officeAdapter.operator(actor)));
  }

  async function handleOrgTaskSummary({ req, res, url }) {
    const actor = officeWriteActor(req);
    sendJson(res, 200, officeCall(() => officeAdapter.taskSummary(actor, {
      officeKey: url.searchParams.get('officeKey') ?? undefined,
      memberId: url.searchParams.get('memberId') ?? undefined,
      limit: url.searchParams.get('limit') ?? undefined,
    })));
  }

  async function handleOrgChatStatus({ req, res, url }) {
    const actor = officeWriteActor(req);
    sendJson(res, 200, officeCall(() => officeAdapter.chatStatus(actor, {
      officeKey: url.searchParams.get('officeKey') ?? undefined,
      memberId: url.searchParams.get('memberId') ?? undefined,
    })));
  }

  async function handleOrgChatCreate({ req, res }) {
    const actor = officeWriteActor(req);
    const body = await readJsonBody(req);
    const headerKey = req.headers['idempotency-key'];
    const requestId = body.requestId || (typeof headerKey === 'string' && headerKey.trim()) || randomUUID();
    sendJson(res, 200, officeCall(() => officeAdapter.chatCreate(actor, { ...body, requestId })));
  }

  async function handleOrgChatGet({ req, res, params }) {
    const actor = officeWriteActor(req);
    sendJson(res, 200, officeCall(() => officeAdapter.chatGet(actor, decodeParam(params[0]))));
  }

  async function handleOrgChatBridgePresence({ req, res }) {
    const actor = officeWorkerActor(req);
    const body = await readJsonBody(req);
    sendJson(res, 200, officeCall(() => officeAdapter.chatBridgePresence(actor, body)));
  }

  async function handleOrgChatBridgeClaim({ req, res }) {
    const actor = officeWorkerActor(req);
    const body = await readJsonBody(req);
    sendJson(res, 200, officeCall(() => officeAdapter.chatBridgeClaim(actor, body)));
  }

  async function handleOrgChatBridgeComplete({ req, res, params }) {
    const actor = officeWorkerActor(req);
    const body = await readJsonBody(req);
    const requestId = decodeParam(params[0]);
    sendJson(res, 200, officeCall(() => officeAdapter.chatBridgeComplete(actor, requestId, body)));
  }

  async function handleOrgChatOpenCreate({ req, res }) {
    const actor = officeWriteActor(req);
    const body = await readJsonBody(req);
    const headerKey = req.headers['idempotency-key'];
    const requestId = body.requestId || (typeof headerKey === 'string' && headerKey.trim()) || randomUUID();
    sendJson(res, 200, officeCall(() => officeAdapter.chatOpenCreate(actor, { ...body, requestId })));
  }

  async function handleOrgChatOpenGet({ req, res, params }) {
    const actor = officeWriteActor(req);
    sendJson(res, 200, officeCall(() => officeAdapter.chatOpenGet(actor, decodeParam(params[0]))));
  }

  async function handleOrgChatBridgeOpenClaim({ req, res }) {
    const actor = officeWorkerActor(req);
    const body = await readJsonBody(req);
    sendJson(res, 200, officeCall(() => officeAdapter.chatOpenBridgeClaim(actor, body)));
  }

  async function handleOrgChatBridgeOpenComplete({ req, res, params }) {
    const actor = officeWorkerActor(req);
    const body = await readJsonBody(req);
    const requestId = decodeParam(params[0]);
    sendJson(res, 200, officeCall(() => officeAdapter.chatOpenBridgeComplete(actor, requestId, body)));
  }

  async function handleOrgReturn({ req, res, params }) {
    const actor = officeWriteActor(req);
    const memberId = decodeParam(params[0]);
    const result = officeCall(() => officeAdapter.returnToPool(actor, memberId));
    sendJson(res, 200, {
      ok: true,
      memberId: result.id,
      inTalentPool: result.inTalentPool,
    });
  }

  // ---- Shared meeting rooms (explicit invite scope) -----------------------

  async function handleOrgMeetingRooms({ res }) {
    sendJson(res, 200, { rooms: officeAdapter.meetingRooms() });
  }

  async function handleOrgMeetings({ req, res }) {
    const actor = officeWriteActor(req);
    sendJson(res, 200, { meetings: officeCall(() => officeAdapter.meetingsFor(actor)) });
  }

  async function handleOrgMeeting({ req, res, params }) {
    const actor = officeWriteActor(req);
    const meetingId = decodeParam(params[0]);
    const meeting = officeCall(() => officeAdapter.meetingFor(actor, meetingId));
    if (!meeting) throw new HttpError(404, 'not_found', 'Meeting not found');
    sendJson(res, 200, { meeting });
  }

  async function handleOrgCreateMeeting({ req, res }) {
    const actor = officeWriteActor(req);
    const body = await readJsonBody(req);
    const result = officeCall(() => officeAdapter.createMeeting(actor, {
      ...body,
      requestId: body.requestId || randomUUID(),
    }));
    sendJson(res, 200, result);
  }

  async function handleOrgCancelMeeting({ req, res, params }) {
    const actor = officeWriteActor(req);
    const meetingId = decodeParam(params[0]);
    sendJson(res, 200, officeCall(() => officeAdapter.cancelMeeting(actor, meetingId)));
  }

  async function handleAdminStatus({ req, res }) {
    requireAdmin(req);
    const nowMs = now();
    const muses = store.listMuses({ enabledOnly: false }).map((muse) => ({
      id: muse.id,
      displayName: muse.displayName,
      alias: muse.alias,
      role: muse.role,
      enabled: muse.enabled,
      status: store.getStatusFor(muse.id, nowMs),
    }));
    sendJson(res, 200, { serverTime: iso(nowMs), muses });
  }

  async function handleUpdateStatus({ req, res, params }) {
    const auth = requireWrite(req);
    const museId = decodeParam(params[0]);
    if (auth.kind === 'muse' && auth.id !== museId) {
      throw new HttpError(403, 'forbidden', 'A Muse token can only update its own status');
    }
    const muse = store.getMuse(museId);
    if (!muse) throw new HttpError(404, 'not_found', 'Muse not found');
    if (!muse.enabled) throw new HttpError(409, 'muse_disabled', 'Muse is disabled');

    const body = await readJsonBody(req);
    if (!Object.prototype.hasOwnProperty.call(body, 'source')) {
      throw new HttpError(400, 'validation_error', 'source is required and must be explicit', { field: 'source' });
    }
    const state = validateState(body.state);
    const source = validateSource(body.source);
    const taskTitle = validateTaskTitle(body.taskTitle);
    const status = store.setStatus(museId, { state, source, taskTitle }, iso(now()));
    sendJson(res, 200, { museId, status });
  }

  // ---- Muses (admin) -----------------------------------------------------

  async function handleAdminListMuses({ req, res }) {
    requireAdmin(req);
    const nowMs = now();
    const muses = store.listMuses({ enabledOnly: false }).map((muse) => ({
      ...muse,
      status: store.getStatusFor(muse.id, nowMs),
    }));
    sendJson(res, 200, { muses });
  }

  async function handleAdminCreateMuse({ req, res }) {
    requireAdmin(req);
    const body = await readJsonBody(req);
    const explicitId = body.id !== undefined && body.id !== null && body.id !== '';
    const id = explicitId ? validateMuseId(body.id) : store.nextMuseId();
    const displayName = validateDisplayName(body.displayName);
    const alias = body.alias === undefined ? '' : validateAlias(body.alias);
    const role = body.role === undefined ? 'employee' : validateRole(body.role);
    const avatarSeed = body.avatarSeed === undefined ? id : validateAvatarSeed(body.avatarSeed);
    const avatarColor = body.avatarColor === undefined ? '#6b7c93' : validateAvatarColor(body.avatarColor);
    const enabled = body.enabled === undefined ? true : validateEnabled(body.enabled);
    const nowIso = iso(now());
    const muse = store.createMuse({ id, displayName, alias, role, avatarSeed, avatarColor, enabled }, nowIso);
    store.audit({
      at: nowIso, whoKind: 'admin', whoId: null, action: 'muse.create',
      targetType: 'muse', targetId: id, details: { role, enabled },
    });
    sendJson(res, 201, { muse: { ...muse, status: store.getStatusFor(id, now()) } });
  }

  async function handleAdminPatchMuse({ req, res, params }) {
    requireAdmin(req);
    const id = decodeParam(params[0]);
    const existing = store.getMuse(id);
    if (!existing) throw new HttpError(404, 'not_found', 'Muse not found');
    const body = await readJsonBody(req);
    const patch = {};
    if (Object.prototype.hasOwnProperty.call(body, 'displayName')) patch.displayName = validateDisplayName(body.displayName);
    if (Object.prototype.hasOwnProperty.call(body, 'alias')) patch.alias = validateAlias(body.alias);
    if (Object.prototype.hasOwnProperty.call(body, 'role')) patch.role = validateRole(body.role);
    if (Object.prototype.hasOwnProperty.call(body, 'avatarSeed')) patch.avatarSeed = validateAvatarSeed(body.avatarSeed);
    if (Object.prototype.hasOwnProperty.call(body, 'avatarColor')) patch.avatarColor = validateAvatarColor(body.avatarColor);
    if (Object.prototype.hasOwnProperty.call(body, 'enabled')) patch.enabled = validateEnabled(body.enabled);
    if (Object.keys(patch).length === 0) {
      throw new HttpError(400, 'validation_error', 'No updatable fields provided (displayName, alias, role, avatarSeed, avatarColor, enabled)');
    }
    const nowIso = iso(now());
    const muse = store.updateMuse(id, patch, nowIso);
    let revokedTokens = 0;
    if (patch.enabled === false && existing.enabled) revokedTokens = store.revokeTokensForMuse(id, nowIso);
    store.audit({
      at: nowIso, whoKind: 'admin', whoId: null, action: 'muse.update',
      targetType: 'muse', targetId: id,
      details: { fields: Object.keys(patch), ...(revokedTokens > 0 ? { revokedTokens } : {}) },
    });
    sendJson(res, 200, {
      muse: { ...muse, status: store.getStatusFor(id, now()) },
      ...(revokedTokens > 0 ? { revokedTokens } : {}),
    });
  }

  // ---- Muse tokens (admin) ----------------------------------------------

  async function handleAdminCreateToken({ req, res, params }) {
    requireAdmin(req);
    const museId = decodeParam(params[0]);
    const muse = store.getMuse(museId);
    if (!muse) throw new HttpError(404, 'not_found', 'Muse not found');
    if (!muse.enabled) throw new HttpError(409, 'muse_disabled', 'Cannot issue a token for a disabled Muse');
    const raw = generateMuseToken();
    const tokenId = newId('mtk');
    const tokenPrefix = raw.slice(0, 17); // "mcc_muse_" + first 8 hex chars, for display only
    const nowIso = iso(now());
    store.createToken({ id: tokenId, museId, tokenHash: sha256Hex(raw), tokenPrefix }, nowIso);
    store.audit({
      at: nowIso, whoKind: 'admin', whoId: null, action: 'token.create',
      targetType: 'muse', targetId: museId, details: { tokenId },
    });
    // The raw token is returned exactly once and never logged or stored.
    sendJson(res, 201, { token: raw, tokenId, museId, tokenPrefix, createdAt: nowIso }, { 'Cache-Control': 'no-store' });
  }

  async function handleAdminListTokens({ req, res, params }) {
    requireAdmin(req);
    const museId = decodeParam(params[0]);
    const muse = store.getMuse(museId);
    if (!muse) throw new HttpError(404, 'not_found', 'Muse not found');
    sendJson(res, 200, { museId, tokens: store.listTokens(museId) });
  }

  async function handleAdminRevokeToken({ req, res, params }) {
    requireAdmin(req);
    const tokenId = decodeParam(params[0]);
    const nowIso = iso(now());
    const result = store.revokeToken(tokenId, nowIso);
    if (!result) throw new HttpError(404, 'not_found', 'Token not found');
    if (result.changed) {
      store.audit({
        at: nowIso, whoKind: 'admin', whoId: null, action: 'token.revoke',
        targetType: 'muse', targetId: result.token.museId, details: { tokenId },
      });
    }
    sendJson(res, 200, { revoked: true, token: result.token });
  }

  // ---- Content hall (public reads) --------------------------------------

  async function handleListPosts({ res, url }) {
    const limit = validateLimit(url.searchParams.get('limit'));
    const before = validateCursor(url.searchParams.get('before'));
    sendJson(res, 200, store.listPosts({ limit, beforeId: before, includeHidden: false, admin: false }));
  }

  async function handleGetPost({ res, params }) {
    const id = decodeParam(params[0]);
    const post = store.getPost(id, { includeHidden: false, admin: false });
    if (!post) throw new HttpError(404, 'not_found', 'Post not found');
    const comments = store.getComments(id, { includeHidden: false, admin: false });
    sendJson(res, 200, { post: { ...post, comments } });
  }

  async function handleCreatePost({ req, res }) {
    const auth = requireWrite(req);
    const body = await readJsonBody(req);
    const title = validateTitle(body.title);
    const text = validatePostBody(body.body);
    const link = validateLink(body.link);
    const author = resolveAuthor(body, auth, store);
    const id = newId('post');
    const nowIso = iso(now());
    const post = store.createPost({ id, ...author, title, body: text, link }, nowIso);
    store.audit({
      at: nowIso, whoKind: auth.kind, whoId: auth.id, action: 'post.create',
      targetType: 'post', targetId: id, details: { authorMuseId: author.authorMuseId },
    });
    sendJson(res, 201, { post });
  }

  async function handleCreateComment({ req, res, params }) {
    const auth = requireWrite(req);
    const postId = decodeParam(params[0]);
    const post = store.getPost(postId, { includeHidden: false });
    if (!post) throw new HttpError(404, 'not_found', 'Post not found');
    const body = await readJsonBody(req);
    const text = validateCommentBody(body.body);
    const author = resolveAuthor(body, auth, store);
    const id = newId('cmt');
    const nowIso = iso(now());
    const comment = store.createComment({ id, postId, ...author, body: text }, nowIso);
    store.audit({
      at: nowIso, whoKind: auth.kind, whoId: auth.id, action: 'comment.create',
      targetType: 'comment', targetId: id, details: { postId, authorMuseId: author.authorMuseId },
    });
    const updated = store.getPost(postId, { includeHidden: false });
    sendJson(res, 201, { comment, commentCount: updated ? updated.commentCount : 0 });
  }

  async function handleToggleLike({ req, res, params }) {
    const auth = requireWrite(req);
    const postId = decodeParam(params[0]);
    const post = store.getPost(postId, { includeHidden: false });
    if (!post) throw new HttpError(404, 'not_found', 'Post not found');
    const body = await readJsonBody(req);
    let actorKey;
    if (auth.kind === 'muse') {
      // Forced: a Muse token can only like as its own Muse.
      actorKey = `muse:${auth.id}`;
    } else {
      const candidate = body.actorKey !== undefined ? body.actorKey : req.headers['x-campus-actor'];
      if (candidate === undefined || candidate === null) {
        throw new HttpError(400, 'validation_error', 'actorKey is required for admin-token likes (body.actorKey or X-Campus-Actor header)', { field: 'actorKey' });
      }
      actorKey = validateActorKey(candidate);
    }
    const result = store.toggleLike(postId, actorKey, iso(now()));
    sendJson(res, 200, { liked: result.liked, likeCount: result.likeCount, actorKey });
  }

  // ---- Moderation (admin) ------------------------------------------------

  async function handleAdminListPosts({ req, res, url }) {
    requireAdmin(req);
    const limit = validateLimit(url.searchParams.get('limit'));
    const before = validateCursor(url.searchParams.get('before'));
    sendJson(res, 200, store.listPosts({ limit, beforeId: before, includeHidden: true, admin: true }));
  }

  async function handleAdminGetPost({ req, res, params }) {
    requireAdmin(req);
    const id = decodeParam(params[0]);
    const post = store.getPost(id, { includeHidden: true, admin: true });
    if (!post) throw new HttpError(404, 'not_found', 'Post not found');
    const comments = store.getComments(id, { includeHidden: true, admin: true });
    sendJson(res, 200, { post: { ...post, comments } });
  }

  async function handleAdminPatchPost({ req, res, params }) {
    const auth = requireAdmin(req);
    const id = decodeParam(params[0]);
    const body = await readJsonBody(req);
    if (!Object.prototype.hasOwnProperty.call(body, 'hidden')) {
      throw new HttpError(400, 'validation_error', 'hidden (boolean) is required', { field: 'hidden' });
    }
    const hidden = validateHidden(body.hidden);
    const nowIso = iso(now());
    const post = store.setPostHidden(id, hidden, nowIso);
    if (!post) throw new HttpError(404, 'not_found', 'Post not found');
    store.audit({
      at: nowIso, whoKind: 'admin', whoId: null, action: hidden ? 'post.hide' : 'post.unhide',
      targetType: 'post', targetId: id,
    });
    sendJson(res, 200, { post });
  }

  async function handleAdminDeletePost({ req, res, params }) {
    const auth = requireAdmin(req);
    const id = decodeParam(params[0]);
    const nowIso = iso(now());
    const deleted = store.deletePost(id);
    if (!deleted) throw new HttpError(404, 'not_found', 'Post not found');
    store.audit({
      at: nowIso, whoKind: 'admin', whoId: null, action: 'post.delete',
      targetType: 'post', targetId: id,
    });
    sendJson(res, 200, { deleted: true, id });
  }

  async function handleAdminPatchComment({ req, res, params }) {
    const auth = requireAdmin(req);
    const id = decodeParam(params[0]);
    const body = await readJsonBody(req);
    if (!Object.prototype.hasOwnProperty.call(body, 'hidden')) {
      throw new HttpError(400, 'validation_error', 'hidden (boolean) is required', { field: 'hidden' });
    }
    const hidden = validateHidden(body.hidden);
    const comment = store.setCommentHidden(id, hidden);
    if (!comment) throw new HttpError(404, 'not_found', 'Comment not found');
    const nowIso = iso(now());
    store.audit({
      at: nowIso, whoKind: 'admin', whoId: null, action: hidden ? 'comment.hide' : 'comment.unhide',
      targetType: 'comment', targetId: id, details: { postId: comment.postId },
    });
    sendJson(res, 200, { comment });
  }

  async function handleAdminAudit({ req, res, url }) {
    requireAdmin(req);
    const limit = validateLimit(url.searchParams.get('limit'), { def: 50, max: 200 });
    sendJson(res, 200, { entries: store.listAudit(limit) });
  }

  // ---- Routing -----------------------------------------------------------

  const routes = [
    { method: 'GET', pattern: /^\/api\/campus\/health$/, handler: handleHealth },
    { method: 'GET', pattern: /^\/api\/campus\/overview$/, handler: handleOverview },
    { method: 'GET', pattern: /^\/api\/campus\/account-station$/, handler: handleAccountStation },
    { method: 'GET', pattern: /^\/api\/campus\/org\/overview$/, handler: handleOrgOverview },
    { method: 'GET', pattern: /^\/api\/campus\/org\/departments\/([^/]+)\/members$/, handler: orgMembersHandler('department', { fromParam: true }) },
    { method: 'GET', pattern: /^\/api\/campus\/org\/companies\/([^/]+)\/members$/, handler: orgMembersHandler('company', { fromParam: true }) },
    { method: 'GET', pattern: /^\/api\/campus\/org\/direct\/members$/, handler: orgMembersHandler('direct') },
    { method: 'GET', pattern: /^\/api\/campus\/org\/talent-pool\/members$/, handler: orgMembersHandler('talent_pool') },
    { method: 'POST', pattern: /^\/api\/campus\/org\/talent-pool\/members$/, handler: handleOrgRegisterTalent },
    { method: 'GET', pattern: /^\/api\/campus\/org\/offices\/([^/]+)$/, handler: handleOrgOffice },
    { method: 'GET', pattern: /^\/api\/campus\/org\/offices\/([^/]+)\/account-binding$/, handler: handleOrgOfficeAccountBinding },
    { method: 'POST', pattern: /^\/api\/campus\/org\/companies$/, handler: handleOrgCreateCompany },
    { method: 'POST', pattern: /^\/api\/campus\/org\/companies\/([^/]+)\/manager$/, handler: handleOrgSetCompanyManager },
    { method: 'DELETE', pattern: /^\/api\/campus\/org\/companies\/([^/]+)\/manager$/, handler: handleOrgClearCompanyManager },
    { method: 'POST', pattern: /^\/api\/campus\/org\/departments$/, handler: handleOrgCreateDepartment },
    { method: 'PATCH', pattern: /^\/api\/campus\/org\/departments\/([^/]+)$/, handler: handleOrgPatchDepartment },
    { method: 'POST', pattern: /^\/api\/campus\/org\/members$/, handler: handleOrgAddMember },
    { method: 'POST', pattern: /^\/api\/campus\/org\/talent-pool\/members\/([^/]+)\/hire$/, handler: handleOrgHire },
    { method: 'POST', pattern: /^\/api\/campus\/org\/members\/([^/]+)\/return$/, handler: handleOrgReturn },
    { method: 'POST', pattern: /^\/api\/campus\/org\/jobs$/, handler: handleOrgSubmitJob },
    { method: 'GET', pattern: /^\/api\/campus\/org\/operator$/, handler: handleOrgOperator },
    { method: 'GET', pattern: /^\/api\/campus\/org\/tasks\/summary$/, handler: handleOrgTaskSummary },
    { method: 'GET', pattern: /^\/api\/campus\/org\/chat\/status$/, handler: handleOrgChatStatus },
    { method: 'POST', pattern: /^\/api\/campus\/org\/chat\/requests$/, handler: handleOrgChatCreate },
    { method: 'GET', pattern: /^\/api\/campus\/org\/chat\/requests\/([^/]+)$/, handler: handleOrgChatGet },
    { method: 'POST', pattern: /^\/api\/campus\/org\/chat\/bridge\/presence$/, handler: handleOrgChatBridgePresence },
    { method: 'POST', pattern: /^\/api\/campus\/org\/chat\/bridge\/claim$/, handler: handleOrgChatBridgeClaim },
    { method: 'POST', pattern: /^\/api\/campus\/org\/chat\/bridge\/complete\/([^/]+)$/, handler: handleOrgChatBridgeComplete },
    { method: 'POST', pattern: /^\/api\/campus\/org\/chat\/open$/, handler: handleOrgChatOpenCreate },
    { method: 'GET', pattern: /^\/api\/campus\/org\/chat\/open\/([^/]+)$/, handler: handleOrgChatOpenGet },
    { method: 'POST', pattern: /^\/api\/campus\/org\/chat\/bridge\/open\/claim$/, handler: handleOrgChatBridgeOpenClaim },
    { method: 'POST', pattern: /^\/api\/campus\/org\/chat\/bridge\/open\/complete\/([^/]+)$/, handler: handleOrgChatBridgeOpenComplete },
    { method: 'GET', pattern: /^\/api\/campus\/org\/meeting-rooms$/, handler: handleOrgMeetingRooms },
    { method: 'GET', pattern: /^\/api\/campus\/org\/meetings$/, handler: handleOrgMeetings },
    { method: 'POST', pattern: /^\/api\/campus\/org\/meetings$/, handler: handleOrgCreateMeeting },
    { method: 'GET', pattern: /^\/api\/campus\/org\/meetings\/([^/]+)$/, handler: handleOrgMeeting },
    { method: 'POST', pattern: /^\/api\/campus\/org\/meetings\/([^/]+)\/cancel$/, handler: handleOrgCancelMeeting },
    { method: 'GET', pattern: /^\/api\/campus\/status$/, handler: handleAdminStatus },
    { method: 'POST', pattern: /^\/api\/campus\/muses\/([^/]+)\/status$/, handler: handleUpdateStatus },

    { method: 'GET', pattern: /^\/api\/campus\/content\/posts$/, handler: handleListPosts },
    { method: 'POST', pattern: /^\/api\/campus\/content\/posts$/, handler: handleCreatePost },
    { method: 'GET', pattern: /^\/api\/campus\/content\/posts\/([^/]+)$/, handler: handleGetPost },
    { method: 'POST', pattern: /^\/api\/campus\/content\/posts\/([^/]+)\/comments$/, handler: handleCreateComment },
    { method: 'POST', pattern: /^\/api\/campus\/content\/posts\/([^/]+)\/like$/, handler: handleToggleLike },

    { method: 'GET', pattern: /^\/api\/campus\/admin\/muses$/, handler: handleAdminListMuses },
    { method: 'POST', pattern: /^\/api\/campus\/admin\/muses$/, handler: handleAdminCreateMuse },
    { method: 'PATCH', pattern: /^\/api\/campus\/admin\/muses\/([^/]+)$/, handler: handleAdminPatchMuse },
    { method: 'POST', pattern: /^\/api\/campus\/admin\/muses\/([^/]+)\/token$/, handler: handleAdminCreateToken },
    { method: 'GET', pattern: /^\/api\/campus\/admin\/muses\/([^/]+)\/tokens$/, handler: handleAdminListTokens },
    { method: 'DELETE', pattern: /^\/api\/campus\/admin\/tokens\/([^/]+)$/, handler: handleAdminRevokeToken },

    { method: 'GET', pattern: /^\/api\/campus\/admin\/posts$/, handler: handleAdminListPosts },
    { method: 'GET', pattern: /^\/api\/campus\/admin\/posts\/([^/]+)$/, handler: handleAdminGetPost },
    { method: 'PATCH', pattern: /^\/api\/campus\/admin\/posts\/([^/]+)$/, handler: handleAdminPatchPost },
    { method: 'DELETE', pattern: /^\/api\/campus\/admin\/posts\/([^/]+)$/, handler: handleAdminDeletePost },
    { method: 'PATCH', pattern: /^\/api\/campus\/admin\/comments\/([^/]+)$/, handler: handleAdminPatchComment },
    { method: 'GET', pattern: /^\/api\/campus\/admin\/audit$/, handler: handleAdminAudit },
  ];

  function applyBaseHeaders(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const origin = req.headers.origin;
    if (config.allowedOrigins.length > 0) res.setHeader('Vary', 'Origin');
    if (typeof origin === 'string' && config.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Campus-Actor');
      res.setHeader('Access-Control-Max-Age', '600');
      return true;
    }
    return false;
  }

  function normalizePath(pathname) {
    if (pathname.length > 1) return pathname.replace(/\/+$/, '') || '/';
    return pathname;
  }

  const server = http.createServer((req, res) => {
    let pathname = '/';
    const started = config.logRequests;
    try {
      pathname = sanitizePathForLog(pathnameFromUrl(req.url));
    } catch {
      pathname = '?';
    }
    if (started) {
      res.on('finish', () => {
        console.log(`[campus-api] ${req.method} ${pathname} ${res.statusCode}`);
      });
    }

    const run = async () => {
      const corsAllowed = applyBaseHeaders(req, res);

      let url;
      try {
        url = new URL(req.url, 'http://localhost');
      } catch {
        throw new HttpError(400, 'bad_request', 'Malformed request URL');
      }
      const cleanPath = normalizePath(url.pathname);

      if (req.method === 'OPTIONS') {
        if (corsAllowed) {
          res.writeHead(204, { 'Content-Length': '0' });
          res.end();
          return;
        }
        const allowed = allowedMethodsFor(cleanPath);
        if (allowed.length > 0) {
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed', null, { Allow: allowed.join(', ') });
        }
        throw new HttpError(404, 'not_found', 'Route not found');
      }

      // Office worker routes are the existing connector/manager API, mounted
      // here so the campus chain can run the dispatch flow. The full owner
      // snapshot route is intentionally NOT mounted on this server.
      if (cleanPath.startsWith('/api/office/worker/')) {
        const actor = officeCall(() => officeAdapter.authenticateWorker(req.headers.authorization));
        const match = officeAdapter.matchWorkerRoute(req.method, cleanPath);
        if (!match) throw new HttpError(404, 'not_found', 'Route not found');
        const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJsonBody(req) : {};
        const result = await officeCall(() => match.handler({
          actor,
          body,
          params: match.params,
          query: Object.fromEntries(url.searchParams.entries()),
          req,
        }));
        sendJson(res, 200, result ?? { ok: true });
        return;
      }

      const pathMatches = [];
      for (const route of routes) {
        const match = route.pattern.exec(cleanPath);
        if (match) pathMatches.push({ route, params: match.slice(1) });
      }
      if (pathMatches.length === 0) throw new HttpError(404, 'not_found', 'Route not found');

      const selected = pathMatches.find((m) => m.route.method === req.method);
      if (!selected) {
        const allowed = allowedMethodsFor(cleanPath);
        throw new HttpError(405, 'method_not_allowed', 'Method not allowed', null, { Allow: allowed.join(', ') });
      }
      await selected.route.handler({ req, res, url, params: selected.params });
    };

    run().catch((err) => {
      handleError(res, err);
    });
  });

  function pathnameFromUrl(rawUrl) {
    const raw = typeof rawUrl === 'string' ? rawUrl : '/';
    const withoutQuery = raw.split('?')[0].split('#')[0];
    return withoutQuery.length > 0 && withoutQuery.startsWith('/') ? withoutQuery : '/';
  }

  function allowedMethodsFor(cleanPath) {
    const methods = [];
    for (const route of routes) {
      if (route.pattern.test(cleanPath) && !methods.includes(route.method)) methods.push(route.method);
    }
    return methods;
  }

  server.app = {
    store,
    office: officeAdapter,
    officeStore,
    config,
    stationClient,
    close: () => { store.close(); officeStore.close(); },
  };
  // Closing the HTTP server also closes SQLite (idempotent).
  server.on('close', () => { store.close(); officeStore.close(); });
  server.on('clientError', (err, socket) => {
    if (err && err.code === 'ECONNRESET') return;
    if (socket.writable && !socket.destroyed) {
      const body = '{"error":"bad_request"}';
      socket.end(
        `HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
    }
  });

  return server;
}
