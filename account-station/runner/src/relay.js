/**
 * Pinned egress relay.
 *
 * A local HTTP proxy bound to 127.0.0.1 that forwards EVERY request through the
 * configured upstream static HTTP proxy:
 *
 *   browser / runner ip-check  ->  127.0.0.1:<relayPort>  ->  upstream static proxy  ->  target
 *
 * Fixed-IP guarantees enforced here:
 *   - The relay has no direct-connection code path at all. The only outbound
 *     TCP connections it opens are to the upstream proxy host:port.
 *   - Upstream failures never fall back to a direct connection: HTTP requests
 *     get 502 Bad Gateway; CONNECT tunnels get 502 and both sockets are closed.
 *   - The relay adds the upstream `Proxy-Authorization` header itself (from the
 *     configured proxy URL) and replaces/removes any browser-supplied value.
 *   - The relay only accepts clients from loopback addresses.
 *
 * Supported: absolute-form HTTP forwarding and CONNECT tunnels (HTTPS / wss).
 * Not supported: plain ws:// HTTP Upgrade (501), HTTPS upstream proxies, SOCKS.
 */
import http from 'node:http';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function isLoopbackAddress(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Parse a CONNECT request target (`host:port` or `[ipv6]:port`).
 * Returns `{ host, port, hostPort }` or null when malformed.
 */
export function parseConnectTarget(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length === 0 || text.length > 300 || /[\u0000-\u001f\u007f\s/]/.test(text)) return null;
  let host;
  let port = 443;
  const bracketed = /^\[([0-9a-fA-F:]+)\](?::(\d{1,5}))?$/.exec(text);
  if (bracketed) {
    host = bracketed[1];
    if (bracketed[2] !== undefined) port = Number(bracketed[2]);
  } else {
    const match = /^([A-Za-z0-9._-]+)(?::(\d{1,5}))?$/.exec(text);
    if (!match) return null;
    host = match[1];
    if (match[2] !== undefined) port = Number(match[2]);
  }
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const hostForHeader = host.includes(':') ? `[${host}]` : host;
  return { host, port, hostPort: `${hostForHeader}:${port}` };
}

/**
 * @param {object} options
 * @param {{host: string, port: number, authorization: string|null, display?: string}} options.upstreamProxy
 *   Parsed upstream proxy from config.js (`parseUpstreamProxyUrl`).
 * @param {number} [options.listenPort] 0 picks an ephemeral loopback port.
 * @param {object} [options.logger]
 * @param {number} [options.requestTimeoutMs] upstream response/tunnel timeout.
 */
export function createPinnedRelay({ upstreamProxy, listenPort = 0, logger = null, requestTimeoutMs = 30_000 } = {}) {
  if (!upstreamProxy || !upstreamProxy.host || !upstreamProxy.port) {
    throw new Error('createPinnedRelay requires a parsed upstreamProxy (host, port).');
  }
  const host = '127.0.0.1';
  const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 128, keepAliveMsecs: 30_000 });
  const activeSockets = new Set();
  const stats = {
    httpRequests: 0,
    connectRequests: 0,
    connectTunnels: 0,
    upstreamFailures: 0,
    rejectedClients: 0,
    rejectedRequests: 0,
  };
  let started = false;
  let closed = false;
  let actualPort = null;

  function track(socket) {
    if (!socket) return socket;
    activeSockets.add(socket);
    socket.once('close', () => activeSockets.delete(socket));
    socket.on('error', () => {});
    return socket;
  }

  function logUpstreamFailure(kind, code, targetHost) {
    logger?.warn('relay.upstream_failed', { kind, code: code || 'ERR', targetHost: targetHost || null });
  }

  function sendSimple(res, status, message) {
    if (res.headersSent || res.destroyed) {
      res.destroy();
      return;
    }
    const body = Buffer.from(message || '', 'utf8');
    res.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    res.end(body);
  }

  function handleHttpRequest(req, res) {
    stats.httpRequests++;
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      stats.rejectedClients++;
      sendSimple(res, 403, 'relay only accepts loopback clients');
      return;
    }
    const rawUrl = typeof req.url === 'string' ? req.url : '';
    if (!/^http:\/\//i.test(rawUrl)) {
      // The relay is a forward proxy, not a reverse proxy: origin-form requests
      // are rejected and never forwarded anywhere.
      stats.rejectedRequests++;
      sendSimple(res, 400, 'relay requires an absolute-form http:// request target');
      return;
    }
    let target;
    try {
      target = new URL(rawUrl);
    } catch {
      stats.rejectedRequests++;
      sendSimple(res, 400, 'malformed request URL');
      return;
    }
    if (target.protocol !== 'http:' || !target.hostname) {
      stats.rejectedRequests++;
      sendSimple(res, 400, 'unsupported request target');
      return;
    }

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (HOP_BY_HOP.has(name.toLowerCase())) continue;
      headers[name] = value;
    }
    headers.host = target.host;
    if (upstreamProxy.authorization) {
      headers['proxy-authorization'] = upstreamProxy.authorization;
    } else {
      delete headers['proxy-authorization'];
    }

    let upstreamReq;
    try {
      // Strip any userinfo from the request target before forwarding it upstream.
      const forwardUrl = `${target.protocol}//${target.host}${target.pathname}${target.search}`;
      upstreamReq = http.request(
        {
          host: upstreamProxy.host,
          port: upstreamProxy.port,
          method: req.method,
          path: forwardUrl,
          headers,
          agent: upstreamAgent,
        },
        (upstreamRes) => {
          const outHeaders = {};
          for (const [name, value] of Object.entries(upstreamRes.headers)) {
            if (value === undefined) continue;
            if (HOP_BY_HOP.has(name.toLowerCase())) continue;
            outHeaders[name] = value;
          }
          res.writeHead(upstreamRes.statusCode || 502, outHeaders);
          upstreamRes.on('error', () => res.destroy());
          upstreamRes.pipe(res);
        },
      );
    } catch (err) {
      stats.upstreamFailures++;
      logUpstreamFailure('http', err?.code || err?.name, target.hostname);
      sendSimple(res, 502, 'upstream proxy unavailable');
      return;
    }

    upstreamReq.setTimeout(requestTimeoutMs, () => {
      upstreamReq.destroy(makeError('upstream proxy timeout', 'ETIMEDOUT'));
    });
    upstreamReq.on('error', (err) => {
      stats.upstreamFailures++;
      logUpstreamFailure('http', err?.code || err?.name, target.hostname);
      sendSimple(res, 502, 'upstream proxy unavailable');
    });
    req.on('error', () => upstreamReq.destroy());
    res.on('close', () => {
      if (!res.writableEnded) upstreamReq.destroy();
    });
    req.pipe(upstreamReq);
  }

  function handleConnect(req, clientSocket, head) {
    stats.connectRequests++;
    track(clientSocket);
    clientSocket.pause();
    if (!isLoopbackAddress(clientSocket.remoteAddress)) {
      stats.rejectedClients++;
      clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const target = parseConnectTarget(req.url);
    if (!target) {
      stats.rejectedRequests++;
      clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }

    const upstreamReq = http.request({
      host: upstreamProxy.host,
      port: upstreamProxy.port,
      method: 'CONNECT',
      path: target.hostPort,
      headers: {
        Host: target.hostPort,
        ...(upstreamProxy.authorization ? { 'Proxy-Authorization': upstreamProxy.authorization } : {}),
      },
      agent: false,
    });

    let settled = false;
    const fail = (code, detail) => {
      if (settled) return;
      settled = true;
      stats.upstreamFailures++;
      logUpstreamFailure('connect', code, target.host);
      if (clientSocket.writable && !clientSocket.destroyed) {
        clientSocket.end(`HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\nX-Relay-Error: ${detail}\r\n\r\n`);
      } else {
        clientSocket.destroy();
      }
    };

    upstreamReq.setTimeout(requestTimeoutMs, () => {
      upstreamReq.destroy(makeError('upstream proxy timeout', 'ETIMEDOUT'));
    });
    upstreamReq.on('error', (err) => {
      fail(err?.code || err?.name || 'ERR', 'upstream');
    });
    upstreamReq.on('response', (upstreamRes) => {
      // A CONNECT request that receives a normal HTTP response (e.g. 407 from
      // the upstream proxy) must never be treated as an established tunnel.
      upstreamRes.resume();
      fail(`upstream_status_${upstreamRes.statusCode}`, 'upstream_rejected');
    });
    upstreamReq.on('connect', (upstreamRes, upstreamSocket, upstreamHead) => {
      track(upstreamSocket);
      if (settled) {
        upstreamSocket.destroy();
        return;
      }
      if (upstreamRes.statusCode !== 200) {
        upstreamSocket.destroy();
        fail(`upstream_status_${upstreamRes.statusCode}`, 'upstream_rejected');
        return;
      }
      settled = true;
      stats.connectTunnels++;
      // Established tunnels are long-lived; only the upstream handshake is timed.
      upstreamReq.setTimeout(0);
      upstreamSocket.setTimeout(0);
      clientSocket.write('HTTP/1.1 200 Connection Established\r\nProxy-Agent: muse-station-relay\r\n\r\n');
      if (upstreamHead && upstreamHead.length > 0) clientSocket.write(upstreamHead);
      if (head && head.length > 0) upstreamSocket.write(head);
      upstreamSocket.on('error', () => clientSocket.destroy());
      upstreamSocket.on('close', () => clientSocket.destroy());
      clientSocket.on('close', () => upstreamSocket.destroy());
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
      clientSocket.resume();
    });
    clientSocket.on('close', () => {
      if (!settled) upstreamReq.destroy();
    });
    upstreamReq.end();
  }

  const server = http.createServer();
  server.on('request', handleHttpRequest);
  server.on('connect', handleConnect);
  server.on('upgrade', (req, socket) => {
    stats.rejectedRequests++;
    socket.end('HTTP/1.1 501 Not Implemented\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  server.on('connection', (socket) => track(socket));

  async function start() {
    if (started) return { host, port: actualPort };
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(makeError(`relay failed to listen on 127.0.0.1:${listenPort} (${err?.code || 'error'})`, err?.code || 'relay_listen_failed'));
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(listenPort, host);
    });
    started = true;
    const address = server.address();
    actualPort = address && typeof address === 'object' ? address.port : listenPort;
    server.on('error', (err) => logger?.error('relay.server_error', { code: err?.code || 'error' }));
    return { host, port: actualPort };
  }

  async function close() {
    if (closed) return;
    closed = true;
    for (const socket of [...activeSockets]) {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
    activeSockets.clear();
    upstreamAgent.destroy();
    if (!server.listening) return;
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return {
    server,
    host,
    get port() {
      return actualPort;
    },
    stats,
    start,
    close,
  };
}
