import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  DEFAULT_IP_FRESH_MS,
  DEFAULT_LEASE_MAX_TTL_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_SWEEP_INTERVAL_MS,
  envConfig,
  parsePositiveInt,
} from './config.js';
import { Engine } from './engine.js';
import { HttpError, badRequest } from './errors.js';
import { bearerFromRequest, hashToken, secureEqual } from './security.js';
import { openStore } from './store.js';
import * as V from './validation.js';
import { Vault } from './vault.js';

const MAX_BODY_BYTES = 64 * 1024;

function sendJson(res, status, payload, extraHeaders = undefined) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders || {}),
  });
  res.end(body);
}

function sendError(res, err) {
  if (err instanceof HttpError) {
    sendJson(
      res,
      err.status,
      { error: err.code, message: err.message, ...(err.details || {}) },
      err.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : undefined,
    );
    return;
  }
  // Never dump request bodies, headers, tokens or stack traces into logs.
  console.error(`[muse-station] internal error: ${err?.name || 'Error'}${err?.code ? ` (${err.code})` : ''}`);
  sendJson(res, 500, { error: 'internal_error', message: 'Internal server error.' });
}

/** Read a JSON object body with a hard size limit. */
function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      reject(new HttpError(413, 'payload_too_large', 'Request body is too large.'));
      return;
    }
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) {
        reject(new HttpError(413, 'payload_too_large', 'Request body is too large.'));
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim().length === 0) {
        resolve({});
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        reject(new HttpError(400, 'invalid_json', 'Request body must be valid JSON.'));
        return;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        reject(new HttpError(400, 'invalid_body', 'Request body must be a JSON object.'));
        return;
      }
      resolve(parsed);
    });
    req.on('error', () => reject(new HttpError(400, 'request_error', 'Failed to read request body.')));
  });
}

function requireAdmin(req, adminToken) {
  const token = bearerFromRequest(req);
  if (!token || !secureEqual(token, adminToken)) {
    throw new HttpError(401, 'unauthorized', 'Valid admin bearer token required.');
  }
}

function requireMember(req, store) {
  const token = bearerFromRequest(req);
  if (!token) throw new HttpError(401, 'unauthorized', 'Bearer member token required.');
  const member = store.getMemberByTokenHash(hashToken(token));
  if (!member) throw new HttpError(401, 'unauthorized', 'Invalid member token.');
  if (!member.enabled) throw new HttpError(403, 'member_disabled', 'Member is disabled.');
  return member;
}

function requireStation(req, store, stationId) {
  const token = bearerFromRequest(req);
  if (!token) throw new HttpError(401, 'unauthorized', 'Bearer station token required.');
  const station = store.getStationByTokenHash(hashToken(token));
  if (!station || station.id !== stationId) {
    throw new HttpError(401, 'unauthorized', 'Invalid station token for this station.');
  }
  return station;
}

function sanitizePathForLog(pathname) {
  return pathname
    .split('/')
    .map((segment) => (/^(mem|stn|tkt|lse)_[A-Za-z0-9-]+$/.test(segment) ? ':id' : segment))
    .join('/');
}

function buildRoutes({ engine, store, adminToken, config }) {
  const readBody = (req) => readJsonBody(req, config.maxBodyBytes ?? MAX_BODY_BYTES);

  return [
    // ------------------------------------------------------------- admin: members
    {
      method: 'POST',
      pattern: /^\/api\/admin\/members$/,
      auth: 'admin',
      handler: async ({ req, res }) => {
        const input = V.parseMemberCreate(await readBody(req));
        sendJson(res, 201, engine.createMember(input.name));
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/admin\/members$/,
      auth: 'admin',
      handler: async ({ res }) => {
        sendJson(res, 200, engine.listMembersAdmin());
      },
    },
    {
      method: 'PATCH',
      pattern: /^\/api\/admin\/members\/([^/]+)$/,
      auth: 'admin',
      handler: async ({ req, res, params }) => {
        const input = V.parseMemberPatch(await readBody(req));
        sendJson(res, 200, { member: engine.updateMember(params[0], input) });
      },
    },
    {
      method: 'DELETE',
      pattern: /^\/api\/admin\/members\/([^/]+)$/,
      auth: 'admin',
      handler: async ({ res, params }) => {
        const member = engine.updateMember(params[0], { enabled: false });
        sendJson(res, 200, { member, disabled: true });
      },
    },

    // ------------------------------------------------------------ admin: stations
    {
      method: 'POST',
      pattern: /^\/api\/admin\/stations$/,
      auth: 'admin',
      handler: async ({ req, res }) => {
        const input = V.parseStationCreate(await readBody(req));
        sendJson(res, 201, engine.createStation(input));
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/admin\/stations$/,
      auth: 'admin',
      handler: async ({ res }) => {
        sendJson(res, 200, engine.listStationsAdmin());
      },
    },
    {
      method: 'PATCH',
      pattern: /^\/api\/admin\/stations\/([^/]+)$/,
      auth: 'admin',
      handler: async ({ req, res, params }) => {
        const input = V.parseStationPatch(await readBody(req));
        sendJson(res, 200, engine.updateStation(params[0], input));
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/admin\/stations\/([^/]+)\/rotate-token$/,
      auth: 'admin',
      handler: async ({ res, params }) => {
        sendJson(res, 200, engine.rotateStationToken(params[0]));
      },
    },

    // -------------------------------------------------------- admin: queue/leases/audit
    {
      method: 'GET',
      pattern: /^\/api\/admin\/queue$/,
      auth: 'admin',
      handler: async ({ res }) => {
        sendJson(res, 200, engine.getQueueAdmin());
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/admin\/leases$/,
      auth: 'admin',
      handler: async ({ res, url }) => {
        const state = url.searchParams.get('state');
        if (state !== null && state !== 'all' && !['active', 'released', 'expired', 'revoked'].includes(state)) {
          throw badRequest('invalid_state', 'state must be active, released, expired, revoked, or all.');
        }
        sendJson(res, 200, engine.getLeasesAdmin(state === 'all' ? null : state));
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/admin\/leases\/([^/]+)\/force-release$/,
      auth: 'admin',
      handler: async ({ res, params }) => {
        const result = engine.forceReleaseLease(params[0]);
        sendJson(res, result.status, result.body);
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/admin\/audit$/,
      auth: 'admin',
      handler: async ({ res, url }) => {
        const raw = url.searchParams.get('limit');
        let limit = 100;
        if (raw !== null) {
          if (!/^\d+$/.test(raw)) throw badRequest('invalid_limit', 'limit must be an integer between 1 and 500.');
          limit = Number(raw);
          if (limit < 1 || limit > 500) throw badRequest('invalid_limit', 'limit must be an integer between 1 and 500.');
        }
        sendJson(res, 200, engine.getAuditAdmin(limit));
      },
    },

    // ------------------------------------------------------------ member: leases
    {
      method: 'POST',
      pattern: /^\/api\/leases$/,
      auth: 'member',
      handler: async ({ req, res, url, member }) => {
        const input = V.parseLeaseRequest(await readBody(req), req);
        const result = engine.requestLease(member.id, input);
        sendJson(res, result.status, result.body);
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/leases\/me$/,
      auth: 'member',
      handler: async ({ res, member }) => {
        sendJson(res, 200, engine.getMemberOverview(member.id));
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/leases\/ticket\/([^/]+)$/,
      auth: 'member',
      handler: async ({ res, params, member }) => {
        sendJson(res, 200, engine.getTicketForMember(member.id, params[0]));
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/leases\/([^/]+)\/renew$/,
      auth: 'member',
      handler: async ({ res, params, member }) => {
        const result = engine.renewLease(member.id, params[0]);
        sendJson(res, result.status, result.body);
      },
    },
    {
      method: 'POST',
      pattern: /^\/api\/leases\/([^/]+)\/release$/,
      auth: 'member',
      handler: async ({ res, params, member }) => {
        const result = engine.releaseLease(member.id, params[0]);
        sendJson(res, result.status, result.body);
      },
    },

    // ------------------------------------------------------------ station runner
    {
      method: 'POST',
      pattern: /^\/api\/stations\/([^/]+)\/heartbeat$/,
      auth: 'station',
      handler: async ({ req, res, station }) => {
        const input = V.parseHeartbeat(await readBody(req));
        const result = engine.heartbeat(station.id, input.observedIp, input.agentVersion);
        sendJson(res, result.status, result.body);
      },
    },
    {
      method: 'GET',
      pattern: /^\/api\/stations\/([^/]+)\/session$/,
      auth: 'station',
      handler: async ({ res, station }) => {
        sendJson(res, 200, engine.getStationSession(station.id));
      },
    },

    // ---------------------------------------------------------------- public feed
    {
      method: 'GET',
      pattern: /^\/api\/status$/,
      auth: 'public',
      handler: async ({ res }) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        sendJson(res, 200, engine.getPublicStatus());
      },
    },
  ];
}

async function dispatch(ctx, routes) {
  const { req, res, url } = ctx;
  const allowed = new Set();
  for (const route of routes) {
    const match = route.pattern.exec(url.pathname);
    if (!match) continue;
    if (route.method !== req.method) {
      allowed.add(route.method);
      continue;
    }
    ctx.params = match.slice(1).map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        throw badRequest('invalid_path', 'Malformed URL encoding in path.');
      }
    });
    if (route.auth === 'admin') requireAdmin(req, ctx.adminToken);
    else if (route.auth === 'member') ctx.member = requireMember(req, ctx.store);
    else if (route.auth === 'station') ctx.station = requireStation(req, ctx.store, ctx.params[0]);
    await route.handler(ctx);
    return;
  }
  if (allowed.size > 0) {
    res.setHeader('Allow', [...allowed].join(', '));
    sendJson(res, 405, { error: 'method_not_allowed', message: 'Method not allowed for this route.' });
    return;
  }
  sendJson(res, 404, { error: 'not_found', message: 'Route not found.' });
}

/**
 * Build a self-contained prototype service. Returns the pieces (engine, store,
 * vault, handler, close) so tests can inject a fake clock and temp data dir.
 */
export function createApp(options = {}) {
  const env = envConfig(process.env);
  const pick = (key) => (options[key] !== undefined ? options[key] : env[key]);

  const adminToken = typeof pick('adminToken') === 'string' ? pick('adminToken') : '';
  if (adminToken.trim().length === 0) {
    throw new Error('MAS_ADMIN_TOKEN (or options.adminToken) is required; refusing to start without admin authentication.');
  }

  const dataDir = path.resolve(String(options.dataDir ?? env.dataDir));
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const sweepIntervalMs = parsePositiveInt(pick('sweepIntervalMs'), DEFAULT_SWEEP_INTERVAL_MS, {
    allowZero: true,
    name: 'sweepIntervalMs',
  });
  const leaseTtlMs = parsePositiveInt(pick('leaseTtlMs'), DEFAULT_LEASE_TTL_MS, { name: 'leaseTtlMs' });
  const leaseMaxTtlMs = parsePositiveInt(pick('leaseMaxTtlMs'), DEFAULT_LEASE_MAX_TTL_MS, { name: 'leaseMaxTtlMs' });
  const ipFreshMs = parsePositiveInt(pick('ipFreshMs'), DEFAULT_IP_FRESH_MS, { name: 'ipFreshMs' });
  if (leaseMaxTtlMs < leaseTtlMs) throw new Error('leaseMaxTtlMs must be greater than or equal to leaseTtlMs.');

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const vault = new Vault(path.join(dataDir, 'vault.key'));
  const store = openStore(path.join(dataDir, 'station.sqlite3'));

  let engine;
  try {
    engine = new Engine({ store, vault, now, leaseTtlMs, leaseMaxTtlMs, ipFreshMs });
    engine.sweep(); // settle anything that expired while the process was down
  } catch (err) {
    store.close();
    throw err;
  }

  const config = {
    dataDir,
    leaseTtlMs,
    leaseMaxTtlMs,
    ipFreshMs,
    sweepIntervalMs,
    logRequests: Boolean(options.logRequests ?? env.logRequests),
    maxBodyBytes: MAX_BODY_BYTES,
  };

  let sweepTimer = null;
  if (sweepIntervalMs > 0) {
    sweepTimer = setInterval(() => {
      try {
        engine.sweep();
      } catch (err) {
        // No request data or secrets here. Engine/background failures are operational errors.
        console.error(`[muse-station] background sweep failed: ${err?.code || err?.name || 'Error'}`);
      }
    }, sweepIntervalMs);
    sweepTimer.unref?.();
  }

  const routes = buildRoutes({ engine, store, adminToken, config });
  let closed = false;

  async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname; // for logs (never query string)
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      if (config.logRequests) {
        res.on('finish', () => {
          console.log(`[muse-station] ${req.method} ${sanitizePathForLog(pathname)} ${res.statusCode}`);
        });
      }

      // The public dashboard endpoint is the only CORS-enabled route.
      if (req.method === 'OPTIONS' && pathname === '/api/status') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      // Expiry/promotion sweep on every request (and via the background timer).
      engine.sweep();

      await dispatch(
        {
          req,
          res,
          url,
          params: [],
          store,
          engine,
          adminToken,
          member: null,
          station: null,
        },
        routes,
      );
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      sendError(res, err);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = null;
    }
    store.close();
  }

  return { handler, engine, store, vault, config, adminToken, close };
}

/**
 * createServer(options) -> http.Server (not listening yet). The attached
 * `server.app` exposes engine/store/vault/close for tests and operations.
 * Calling server.close() also closes the app's timer and SQLite handle.
 */
export function createServer(options = {}) {
  const app = createApp(options);
  const server = http.createServer(app.handler);
  server.app = app;
  server.on('close', () => app.close());
  return server;
}

export default createServer;
