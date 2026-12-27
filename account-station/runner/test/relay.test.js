import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  createCaptureLogger,
  sleep,
  startMockHttpTarget,
  startMockUpstreamProxy,
  startRawEchoTarget,
  waitFor,
} from '../test-support/helpers.js';
import { parseUpstreamProxyUrl } from '../src/config.js';
import { createPinnedRelay } from '../src/relay.js';

const PROXY_USER = 'proxyuser';
const PROXY_PASS = 'proxypass-super-secret';

function relayHttp(relayPort, targetUrl, { method = 'GET', headers = {}, body = null } = {}) {
  let hostHeader = 'relay-test';
  try {
    hostHeader = new URL(targetUrl).host;
  } catch {
    /* relative (origin-form) request target for negative tests */
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: relayPort,
        method,
        path: targetUrl,
        headers: { Host: hostHeader, ...headers },
        agent: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function openConnectTunnel(relayPort, targetHostPort) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = http.request({
      host: '127.0.0.1',
      port: relayPort,
      method: 'CONNECT',
      path: targetHostPort,
      headers: { Host: targetHostPort },
      agent: false,
    });
    req.on('connect', (res, socket) => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      resolve({ status: res.statusCode, socket, headers: res.headers });
    });
    req.on('response', (res) => {
      res.resume();
      if (!settled) {
        settled = true;
        resolve({ status: res.statusCode, socket: null });
      }
    });
    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    req.end();
  });
}

async function makeHarness({ relayPassword = PROXY_PASS, mode = 'ok' } = {}) {
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  if (mode !== 'ok') upstream.setMode(mode);
  const target = await startMockHttpTarget({ body: '{"hello":"world"}' });
  const echo = await startRawEchoTarget();
  const upstreamProxy = parseUpstreamProxyUrl(`http://${PROXY_USER}:${relayPassword}@127.0.0.1:${upstream.port}`);
  const capture = createCaptureLogger([PROXY_USER, PROXY_PASS, upstreamProxy.authorization]);
  const relay = createPinnedRelay({
    upstreamProxy,
    listenPort: 0,
    logger: capture.logger,
    requestTimeoutMs: 1500,
  });
  await relay.start();
  const close = async () => {
    await relay.close();
    await target.close();
    await echo.close();
    await upstream.close();
  };
  return { upstream, target, echo, relay, capture, upstreamProxy, close };
}

test('relay: HTTP GET is forwarded through the upstream proxy with Proxy-Authorization', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const res = await relayHttp(h.relay.port, `${h.target.url}/hello?x=1`);
  assert.equal(res.status, 200);
  assert.equal(res.body, '{"hello":"world"}');
  assert.equal(res.headers['x-mock-target'], 'yes');
  assert.equal(h.target.stats.requests.length, 1);
  assert.equal(h.target.stats.requests[0].url, '/hello?x=1');
  assert.equal(h.target.stats.requests[0].headers['proxy-authorization'], undefined);
  assert.equal(h.upstream.stats.httpRequests, 1);
  assert.equal(h.upstream.stats.authHeaders[0], h.upstreamProxy.authorization);
  assert.equal(h.upstream.stats.httpTargets[0], `${h.target.url}/hello?x=1`);
  assert.equal(h.relay.stats.httpRequests, 1);
  assert.equal(h.relay.stats.upstreamFailures, 0);
  // Bound to loopback only.
  assert.equal(h.relay.server.address().address, '127.0.0.1');
});

test('relay: HTTP request bodies are streamed through the upstream proxy', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const body = JSON.stringify({ payload: 'relay-post-body' });
  const res = await relayHttp(h.relay.port, `${h.target.url}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
    body,
  });
  assert.equal(res.status, 200);
  assert.equal(h.target.stats.requests.length, 1);
  assert.equal(h.target.stats.requests[0].method, 'POST');
  assert.equal(h.target.stats.requests[0].body, body);
  assert.equal(h.upstream.stats.httpRequests, 1);
});

test('relay: browser-supplied Proxy-Authorization is replaced by the configured upstream credential', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const attacker = `Basic ${Buffer.from('attacker:attacker').toString('base64')}`;
  const res = await relayHttp(h.relay.port, `${h.target.url}/auth-check`, {
    headers: { 'Proxy-Authorization': attacker, 'Proxy-Connection': 'keep-alive' },
  });
  assert.equal(res.status, 200);
  assert.equal(h.upstream.stats.authHeaders[0], h.upstreamProxy.authorization);
  assert.notEqual(h.upstream.stats.authHeaders[0], attacker);
  assert.equal(h.target.stats.requests[0].headers['proxy-authorization'], undefined);
  assert.equal(h.target.stats.requests[0].headers['proxy-connection'], undefined);
});

test('relay: CONNECT tunnels are established through the upstream proxy with auth', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const targetHostPort = `127.0.0.1:${h.echo.port}`;
  const tunnel = await openConnectTunnel(h.relay.port, targetHostPort);
  assert.equal(tunnel.status, 200);
  assert.ok(tunnel.socket);
  assert.equal(h.upstream.stats.connectRequests, 1);
  assert.equal(h.upstream.stats.authHeaders[0], h.upstreamProxy.authorization);
  assert.deepEqual(h.upstream.stats.connectTargets, [targetHostPort]);
  assert.equal(h.echo.stats.connections, 1);

  const received = new Promise((resolve, reject) => {
    let buffer = '';
    tunnel.socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.includes('echo:ping-through-tunnel')) resolve(buffer);
    });
    tunnel.socket.on('error', reject);
    setTimeout(() => reject(new Error('tunnel echo timed out')), 1500).unref?.();
  });
  tunnel.socket.write('ping-through-tunnel');
  const echoed = await received;
  assert.match(echoed, /echo:ping-through-tunnel/);
  assert.equal(h.relay.stats.connectTunnels, 1);
  tunnel.socket.destroy();
});

test('relay: upstream authentication rejection never reaches the target', async (t) => {
  const h = await makeHarness({ relayPassword: 'wrong-proxy-password' });
  t.after(h.close);
  const httpRes = await relayHttp(h.relay.port, `${h.target.url}/should-not-arrive`);
  assert.equal(httpRes.status, 407, 'upstream 407 is relayed transparently for HTTP requests');
  assert.equal(h.target.stats.connections, 0);
  assert.equal(h.target.stats.requests.length, 0);

  const tunnel = await openConnectTunnel(h.relay.port, `127.0.0.1:${h.echo.port}`);
  assert.equal(tunnel.status, 502, 'rejected CONNECT becomes 502, never a direct tunnel');
  tunnel.socket?.destroy();
  assert.equal(h.echo.stats.connections, 0);
  assert.ok(h.upstream.stats.rejected >= 2);
  assert.ok(h.relay.stats.upstreamFailures >= 1);
  assert.equal(h.capture.text().includes(PROXY_PASS), false);
  assert.equal(h.capture.text().includes('wrong-proxy-password'), false);
});

test('relay: upstream down fails with 502 and never falls back to direct connections', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  await h.upstream.close();

  const httpRes = await relayHttp(h.relay.port, `${h.target.url}/direct-attempt`);
  assert.equal(httpRes.status, 502);
  assert.equal(h.target.stats.connections, 0, 'target must not be contacted directly');
  assert.equal(h.target.stats.requests.length, 0);

  const tunnel = await openConnectTunnel(h.relay.port, `127.0.0.1:${h.echo.port}`);
  assert.equal(tunnel.status, 502);
  tunnel.socket?.destroy();
  assert.equal(h.echo.stats.connections, 0, 'echo target must not be contacted directly');
  assert.ok(h.relay.stats.upstreamFailures >= 2);
  assert.ok(h.capture.events().includes('relay.upstream_failed'));
  const logs = h.capture.text();
  assert.equal(logs.includes(PROXY_USER), false);
  assert.equal(logs.includes(PROXY_PASS), false);
  assert.equal(logs.includes(h.upstreamProxy.authorization), false);
  assert.equal(logs.includes(Buffer.from(`${PROXY_USER}:${PROXY_PASS}`).toString('base64')), false);
});

test('relay: upstream 502 mode is relayed for HTTP and mapped to 502 for CONNECT, target untouched', async (t) => {
  const h = await makeHarness({ mode: 'badGateway' });
  t.after(h.close);
  const httpRes = await relayHttp(h.relay.port, `${h.target.url}/x`);
  assert.equal(httpRes.status, 502);
  assert.equal(h.target.stats.connections, 0);
  const tunnel = await openConnectTunnel(h.relay.port, `127.0.0.1:${h.echo.port}`);
  assert.equal(tunnel.status, 502);
  tunnel.socket?.destroy();
  assert.equal(h.echo.stats.connections, 0);
});

test('relay: upstream 500 responses are relayed transparently (not confused with relay failure)', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  h.target.setBody('target failure body', 500);
  const res = await relayHttp(h.relay.port, `${h.target.url}/boom`);
  assert.equal(res.status, 500);
  assert.equal(res.body, 'target failure body');
  assert.equal(h.target.stats.connections, 1);
  assert.equal(h.relay.stats.upstreamFailures, 0);
});

test('relay: origin-form requests are rejected and never forwarded', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const res = await relayHttp(h.relay.port, '/relative-path');
  assert.equal(res.status, 400);
  assert.equal(h.target.stats.connections, 0);
  assert.equal(h.upstream.stats.httpRequests, 0);
  assert.equal(h.relay.stats.rejectedRequests, 1);
});

test('relay: close() tears down active tunnels and stops listening', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const tunnel = await openConnectTunnel(h.relay.port, `127.0.0.1:${h.echo.port}`);
  assert.equal(tunnel.status, 200);
  const closed = new Promise((resolve) => tunnel.socket.once('close', resolve));
  await h.relay.close();
  await Promise.race([
    closed,
    sleep(1000).then(() => {
      throw new Error('tunnel socket was not closed by relay.close()');
    }),
  ]);
  await waitFor(() => h.relay.server.listening === false);
  await assert.rejects(relayHttp(h.relay.port, `${h.target.url}/after-close`));
});
