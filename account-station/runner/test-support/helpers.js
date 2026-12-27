/**
 * Shared local-only test doubles for the runner test suite.
 * No external network, no real Chrome, no real credentials.
 */
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createLogger } from '../src/log.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let value = false;
    try {
      value = await predicate();
    } catch {
      value = false;
    }
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await sleep(intervalMs);
  }
}

export function makeTempDir(prefix = 'mcc-runner-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    /* ignore temp cleanup errors */
  }
}

export function createCaptureLogger(secrets = [], level = 'debug') {
  const lines = [];
  const logger = createLogger({
    level,
    secrets,
    sink: (lvl, line) => {
      lines.push(line);
    },
  });
  return {
    logger,
    lines,
    text: () => lines.join('\n'),
    entries: () =>
      lines.map((line) => {
        try {
          return JSON.parse(line.replace(/^\[station-runner\]\s*/, ''));
        } catch {
          return { raw: line };
        }
      }),
    events: () => {
      const out = [];
      for (const line of lines) {
        const match = /"event":"([^"]+)"/.exec(line);
        if (match) out.push(match[1]);
      }
      return out;
    },
  };
}

export async function listen(server) {
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
  return server.address().port;
}

export async function closeServer(server, sockets = []) {
  if (!server) return;
  for (const socket of sockets) {
    try {
      socket.destroy();
    } catch {
      /* ignore */
    }
  }
  if (!server.listening) return;
  await new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

export async function getFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * Mock static upstream HTTP proxy. Handles absolute-form HTTP requests and
 * CONNECT tunnels, validates Proxy-Authorization, and can simulate failures.
 * Modes: ok | reject (407) | badGateway (502) | close (socket destroy) | hang.
 */
export async function startMockUpstreamProxy({ username = 'proxyuser', password = 'proxypass' } = {}) {
  const expectedAuth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const stats = {
    httpRequests: 0,
    connectRequests: 0,
    authHeaders: [],
    httpTargets: [],
    connectTargets: [],
    rejected: 0,
  };
  let mode = 'ok';
  const tunnelSockets = new Set();
  const clientSockets = new Set();
  const server = http.createServer((req, res) => {
    stats.httpRequests += 1;
    stats.authHeaders.push(req.headers['proxy-authorization'] || null);
    if (mode === 'hang') {
      req.resume();
      return;
    }
    if (mode === 'close') {
      req.socket.destroy();
      return;
    }
    if (mode === 'reject' || req.headers['proxy-authorization'] !== expectedAuth) {
      stats.rejected += 1;
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="mock-upstream"', 'Content-Type': 'text/plain' });
      res.end('proxy authentication required');
      return;
    }
    if (mode === 'badGateway') {
      res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('mock upstream bad gateway');
      return;
    }
    let target;
    try {
      target = new URL(req.url);
    } catch {
      res.writeHead(400);
      res.end('mock upstream expects absolute-form requests');
      return;
    }
    stats.httpTargets.push(target.href);
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    headers.host = target.host;
    const upstreamReq = http.request(
      {
        host: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || 80,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
        agent: false,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('mock upstream target error');
    });
    req.pipe(upstreamReq);
  });

  server.on('connect', (req, clientSocket, head) => {
    stats.connectRequests += 1;
    stats.authHeaders.push(req.headers['proxy-authorization'] || null);
    clientSockets.add(clientSocket);
    clientSocket.on('close', () => clientSockets.delete(clientSocket));
    clientSocket.on('error', () => {});
    if (mode === 'hang') return;
    if (mode === 'close') {
      clientSocket.destroy();
      return;
    }
    if (mode === 'reject' || req.headers['proxy-authorization'] !== expectedAuth) {
      stats.rejected += 1;
      clientSocket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="mock-upstream"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      );
      return;
    }
    if (mode === 'badGateway') {
      clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    let host;
    let port;
    const bracketed = /^\[([0-9a-fA-F:]+)\]:(\d+)$/.exec(req.url);
    if (bracketed) {
      host = bracketed[1];
      port = Number(bracketed[2]);
    } else {
      const idx = req.url.lastIndexOf(':');
      host = req.url.slice(0, idx);
      port = Number(req.url.slice(idx + 1));
    }
    stats.connectTargets.push(req.url);
    const targetSocket = net.connect({ host, port }, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length > 0) targetSocket.write(head);
      targetSocket.pipe(clientSocket);
      clientSocket.pipe(targetSocket);
    });
    tunnelSockets.add(targetSocket);
    targetSocket.on('close', () => tunnelSockets.delete(targetSocket));
    clientSocket.on('close', () => targetSocket.destroy());
    targetSocket.on('close', () => clientSocket.destroy());
    targetSocket.on('error', () => {
      try {
        clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      } catch {
        /* ignore */
      }
    });
  });

  const port = await listen(server);
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    stats,
    expectedAuth,
    setMode(next) {
      mode = next;
    },
    close: () => closeServer(server, [...tunnelSockets, ...clientSockets]),
  };
}

/** Mock HTTP target server (counts connections and requests). */
export async function startMockHttpTarget({ body = '{"ok":true}', status = 200, hang = false, contentType = 'application/json' } = {}) {
  const stats = { requests: [], connections: 0, hang };
  let currentBody = body;
  let currentStatus = status;
  let currentHang = hang;
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      stats.requests.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (currentHang) return;
      res.writeHead(currentStatus, { 'Content-Type': contentType, 'X-Mock-Target': 'yes' });
      res.end(currentBody);
    });
  });
  server.on('connection', (socket) => {
    stats.connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const port = await listen(server);
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    stats,
    setBody(nextBody, nextStatus = currentStatus) {
      currentBody = nextBody;
      currentStatus = nextStatus;
    },
    setHang(value) {
      currentHang = Boolean(value);
      stats.hang = currentHang;
    },
    close: () => closeServer(server, [...sockets]),
  };
}

/** Mock IP-check service (JSON `{ip}` or plain text). */
export async function startMockIpCheck({ ip = '203.0.113.10', format = 'json', status = 200 } = {}) {
  const stats = { requests: [], connections: 0 };
  let currentIp = ip;
  let currentFormat = format;
  let currentStatus = status;
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    stats.requests.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    if (currentStatus !== 200) {
      res.writeHead(currentStatus, { 'Content-Type': 'text/plain' });
      res.end('mock ip check failure');
      return;
    }
    res.writeHead(200, { 'Content-Type': currentFormat === 'json' ? 'application/json' : 'text/plain' });
    res.end(currentFormat === 'json' ? JSON.stringify({ ip: currentIp }) : currentIp);
  });
  server.on('connection', (socket) => {
    stats.connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const port = await listen(server);
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}/ip`,
    stats,
    setIp(next) {
      currentIp = next;
    },
    setFormat(next) {
      currentFormat = next;
    },
    setStatus(next) {
      currentStatus = next;
    },
    close: () => closeServer(server, [...sockets]),
  };
}

/** Raw TCP echo target for CONNECT tunnel tests. */
export async function startRawEchoTarget() {
  const stats = { connections: 0 };
  const sockets = new Set();
  const server = net.createServer((socket) => {
    stats.connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.on('data', (chunk) => socket.write(Buffer.concat([Buffer.from('echo:'), chunk])));
  });
  const port = await listen(server);
  return {
    server,
    port,
    stats,
    close: () => closeServer(server, [...sockets]),
  };
}

/**
 * Mock control plane implementing the two station endpoints with configurable
 * handlers. Records every request (method, url, headers, body).
 */
export async function startMockControlPlane({ heartbeat, session, stationId = 'stn_test' } = {}) {
  const requests = [];
  let heartbeatHandler =
    heartbeat ??
    (() => ({
      status: 200,
      body: {
        verified: true,
        station: { id: stationId, label: 'Mock', service: 'google', status: 'active', assignable: true },
        assignedLeases: 0,
      },
    }));
  let sessionHandler =
    session ??
    (() => ({
      status: 200,
      body: {
        state: 'free',
        station: { id: stationId, label: 'Mock', service: 'google', status: 'active', assignable: true },
        lease: null,
        serverTime: new Date().toISOString(),
      },
    }));

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    const entry = { method: req.method, url: req.url, headers: { ...req.headers }, body, rawBody: text };
    requests.push(entry);
    let out;
    try {
      if (req.method === 'POST' && /^\/api\/stations\/[^/]+\/heartbeat$/.test(req.url)) {
        out = await heartbeatHandler(body, entry);
      } else if (req.method === 'GET' && /^\/api\/stations\/[^/]+\/session$/.test(req.url)) {
        out = await sessionHandler(entry);
      } else {
        out = { status: 404, body: { error: 'not_found', message: 'Route not found.' } };
      }
    } catch {
      out = { status: 500, body: { error: 'mock_error', message: 'mock handler failed' } };
    }
    const payload = JSON.stringify(out.body ?? {});
    res.writeHead(out.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(payload)),
      'Cache-Control': 'no-store',
    });
    res.end(payload);
  });
  const port = await listen(server);
  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    requests,
    heartbeatRequests: () => requests.filter((r) => r.method === 'POST' && r.url.endsWith('/heartbeat')),
    sessionRequests: () => requests.filter((r) => r.method === 'GET' && r.url.endsWith('/session')),
    setHeartbeat(fn) {
      heartbeatHandler = fn;
    },
    setSession(fn) {
      sessionHandler = fn;
    },
    close: () => closeServer(server),
  };
}

/** Mock Chrome DevTools HTTP endpoint for readiness probes. */
export async function startMockCdpServer() {
  const stats = { versionRequests: 0 };
  const server = http.createServer((req, res) => {
    if (req.url === '/json/version') {
      stats.versionRequests += 1;
      const payload = JSON.stringify({
        Browser: 'Chrome/999.0.0.0',
        'Protocol-Version': '1.3',
        webSocketDebuggerUrl: 'ws://127.0.0.1/devtools/browser/mock',
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(payload);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"error":"not found"}');
  });
  const port = await listen(server);
  return { server, port, url: `http://127.0.0.1:${port}`, stats, close: () => closeServer(server) };
}

/** Fake browser manager factory injected into StationRunner tests. */
export function createFakeBrowserFactory({ failLaunches = 0 } = {}) {
  const calls = [];
  const managers = [];
  let launchAttempts = 0;
  const factory = ({ config, relayPort, onExit }) => {
    const index = managers.length;
    let running = false;
    let pid = null;
    const manager = {
      index,
      async launch() {
        launchAttempts += 1;
        calls.push({ type: 'launch', index, relayPort, profileDir: config.profileDir });
        if (launchAttempts <= failLaunches) {
          const err = new Error('fake browser launch failure');
          err.code = 'browser_start_timeout';
          throw err;
        }
        running = true;
        pid = 5000 + index;
        return {
          pid,
          cdpEndpoint: `http://127.0.0.1:${config.remoteDebuggingPort}`,
          profileDir: config.profileDir,
        };
      },
      async stop() {
        calls.push({ type: 'stop', index });
        running = false;
        pid = null;
      },
      async wipeProfile() {
        calls.push({ type: 'wipe', index });
      },
      info() {
        return {
          running,
          pid,
          cdpEndpoint: running ? `http://127.0.0.1:${config.remoteDebuggingPort}` : null,
          profileDir: config.profileDir,
          lockPath: config.lockPath,
        };
      },
      simulateExit(code = 1) {
        running = false;
        pid = null;
        onExit?.({ code, signal: null, expected: false });
      },
    };
    managers.push(manager);
    return manager;
  };
  factory.calls = calls;
  factory.managers = managers;
  factory.count = (type) => calls.filter((call) => call.type === type).length;
  factory.last = () => managers[managers.length - 1] ?? null;
  return factory;
}

/** Fake child_process.spawn for browser lifecycle tests. */
export function createFakeSpawn({ pid = 7000, autoExitOnKill = true } = {}) {
  const calls = [];
  const children = [];
  const spawnImpl = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = pid + children.length;
    child.cmd = cmd;
    child.args = args;
    child.opts = opts;
    child.killCalls = 0;
    child.kill = () => {
      child.killCalls += 1;
      if (autoExitOnKill) setImmediate(() => child.emit('exit', null, 'SIGTERM'));
      return true;
    };
    calls.push({ cmd, args, opts, child });
    children.push(child);
    return child;
  };
  spawnImpl.calls = calls;
  spawnImpl.children = children;
  return spawnImpl;
}
