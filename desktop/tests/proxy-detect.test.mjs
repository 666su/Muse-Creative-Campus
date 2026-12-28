import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { detectFastestProtocol, probeProxyProtocol } from '../proxy-detect.mjs';

const USER = 'detect-user';
const PASS = 'detect-secret';
const EXPECTED_AUTH = `Basic ${Buffer.from(`${USER}:${PASS}`).toString('base64')}`;

// Hybrid local proxy on ONE port speaking plain HTTP CONNECT and SOCKS5
// (with user/pass auth) so protocol detection runs against a realistic node.
function makeHybridProxy({ httpDelayMs = 0, socksDelayMs = 0 } = {}) {
  const state = { http: 0, socks: 0 };
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    let mode = null;
    let stage = null;
    let authBuf = Buffer.alloc(0);
    let socksTimer = null;
    const close = () => { if (socksTimer) clearTimeout(socksTimer); try { socket.destroy(); } catch { /* ignore */ } };
    socket.on('error', close);
    const handleSocks = () => {
      if (stage === 'greeting') {
        if (buf.length < 2) return;
        const nmethods = buf[1];
        if (buf.length < 2 + nmethods) return;
        const offered = [...buf.subarray(2, 2 + nmethods)];
        buf = buf.subarray(2 + nmethods);
        if (!offered.includes(0x02)) { socket.write(Buffer.from([5, 0xff])); close(); return; }
        socket.write(Buffer.from([5, 0x02]));
        stage = 'auth';
        state.socks += 1;
      }
      if (stage === 'auth') {
        if (buf.length < 2) return;
        const ulen = buf[1];
        if (buf.length < 2 + ulen + 1) return;
        const plen = buf[2 + ulen];
        if (buf.length < 2 + ulen + 1 + plen) return;
        const user = buf.subarray(2, 2 + ulen).toString('utf8');
        const pass = buf.subarray(2 + ulen + 1, 2 + ulen + 1 + plen).toString('utf8');
        buf = buf.subarray(2 + ulen + 1 + plen);
        if (user !== USER || pass !== PASS) { socket.write(Buffer.from([1, 1])); close(); return; }
        socket.write(Buffer.from([1, 0]));
        stage = 'connect';
      }
      if (stage === 'connect') {
        if (buf.length < 10) return;
        // CONNECT request (ATYP ipv4/domain + port) already fully read in tests.
        stage = 'done';
        socksTimer = setTimeout(() => {
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          // Keep the tunnel open briefly; the probe destroys the socket on success.
        }, socksDelayMs);
      }
    };
    socket.on('data', (chunk) => {
      if (mode === null) {
        if (chunk[0] === 0x05) {
          mode = 'socks5';
          stage = 'greeting';
          buf = Buffer.from(chunk);
          handleSocks();
          return;
        }
        const text = chunk.toString('latin1');
        if (/^CONNECT\s/.test(text)) {
          mode = 'http';
          const end = text.indexOf('\r\n\r\n');
          const headers = (end >= 0 ? text.slice(0, end) : text);
          const authLine = headers.split('\r\n').find((line) => /^proxy-authorization:/i.test(line)) || '';
          const authValue = authLine.split(':').slice(1).join(':').trim();
          if (authValue !== EXPECTED_AUTH) {
            socket.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\nContent-Length: 0\r\n\r\n');
            socket.end();
            return;
          }
          state.http += 1;
          setTimeout(() => {
            try { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); } catch { /* ignore */ }
          }, httpDelayMs);
          return;
        }
        // TLS ClientHello or anything else: close so https probe fails fast.
        close();
        return;
      }
      if (mode === 'socks5') {
        buf = Buffer.concat([buf, chunk]);
        handleSocks();
      }
    });
  });
  return { server, state };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

test('probeProxyProtocol speaks HTTP CONNECT and SOCKS5 user/pass auth, maps failures without secrets', async () => {
  const { server, state } = makeHybridProxy();
  const port = await listen(server);
  try {
    const creds = { username: USER, password: PASS };
    const http = await probeProxyProtocol({ protocol: 'http', host: '127.0.0.1', port, credentials: creds, targetHost: 'api64.ipify.org', targetPort: 443, timeoutMs: 3000 });
    assert.equal(http.ok, true);
    assert.ok(Number.isFinite(http.latencyMs));
    const socks = await probeProxyProtocol({ protocol: 'socks5', host: '127.0.0.1', port, credentials: creds, targetHost: 'api64.ipify.org', targetPort: 443, timeoutMs: 3000 });
    assert.equal(socks.ok, true);
    const https = await probeProxyProtocol({ protocol: 'https', host: '127.0.0.1', port, credentials: creds, targetHost: 'api64.ipify.org', targetPort: 443, timeoutMs: 3000 });
    assert.equal(https.ok, false);
    assert.ok(!String(https.error || '').includes(PASS));
    const badAuth = await probeProxyProtocol({ protocol: 'http', host: '127.0.0.1', port, credentials: { username: USER, password: 'wrong-secret' }, targetHost: 'api64.ipify.org', targetPort: 443, timeoutMs: 3000 });
    assert.equal(badAuth.ok, false);
    assert.equal(badAuth.error, '代理认证失败');
    assert.ok(!String(badAuth.error).includes('wrong-secret'));
    const badSocks = await probeProxyProtocol({ protocol: 'socks5', host: '127.0.0.1', port, credentials: { username: USER, password: 'wrong-secret' }, targetHost: 'api64.ipify.org', targetPort: 443, timeoutMs: 3000 });
    assert.equal(badSocks.ok, false);
    assert.equal(badSocks.error, '认证失败');
    assert.ok(state.http >= 1 && state.socks >= 2);
  } finally {
    server.close();
  }
});

test('detectFastestProtocol probes all protocols and picks the lowest-latency working one', async () => {
  const { server } = makeHybridProxy({ httpDelayMs: 260, socksDelayMs: 20 });
  const port = await listen(server);
  try {
    const result = await detectFastestProtocol({
      host: '127.0.0.1',
      port,
      credentials: { username: USER, password: PASS },
      targetHost: 'api64.ipify.org',
      targetPort: 443,
      timeoutMs: 3000,
    });
    assert.equal(result.ok, true);
    assert.equal(result.protocol, 'socks5');
    const byProto = Object.fromEntries(result.results.map((item) => [item.protocol, item]));
    assert.equal(byProto.http.ok, true);
    assert.equal(byProto.socks5.ok, true);
    assert.equal(byProto.https.ok, false);
    assert.ok(byProto.http.latencyMs >= 200, `http latency ${byProto.http.latencyMs}`);
    assert.ok(byProto.socks5.latencyMs < byProto.http.latencyMs);
    assert.equal(result.latencyMs, byProto.socks5.latencyMs);
  } finally {
    server.close();
  }
});

test('detectFastestProtocol reports every failed protocol without leaking credentials', async () => {
  const { server } = makeHybridProxy();
  const port = await listen(server);
  try {
    const wrong = 'wrong-secret-value';
    const result = await detectFastestProtocol({
      host: '127.0.0.1',
      port,
      credentials: { username: USER, password: wrong },
      targetHost: 'api64.ipify.org',
      targetPort: 443,
      timeoutMs: 2500,
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /自动检测协议失败/);
    assert.match(result.error, /HTTP 代理认证失败/);
    assert.match(result.error, /SOCKS5 认证失败/);
    assert.ok(!result.error.includes(wrong));
    assert.equal(result.results.length, 3);
  } finally {
    server.close();
  }
});
