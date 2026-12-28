// Fixed-node protocol auto-detection.
//
// When a node is configured with protocol "auto", probe the supported
// protocols (HTTP / HTTPS / SOCKS5) on the same host:port with the node's
// credentials, measure how long each tunnel takes to establish, and return the
// fastest working protocol. Failures are mapped to short, secret-free reasons.
// Everything uses only node:net / node:tls so it is testable without Electron.
import net from 'node:net';
import tls from 'node:tls';

export const AUTO_DETECT_PROTOCOLS = ['http', 'https', 'socks5'];
export const DEFAULT_PROTOCOL_PROBE_TIMEOUT_MS = 15000;
// Re-check the fastest protocol at most this often per account/node/credentials.
export const PROTOCOL_DETECTION_TTL_MS = 10 * 60 * 1000;

function errorLabel(error) {
  const code = String(error?.code || '');
  if (!code) return '连接失败';
  if (code === 'ECONNREFUSED') return '拒绝连接';
  if (code === 'ECONNRESET' || code === 'EPIPE') return '连接被重置';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '主机无法解析';
  if (code === 'ETIMEDOUT') return '超时';
  if (/^ERR_TLS|^CERT_|^UNABLE_TO_|^ERR_SSL|^EPROTO/.test(code)) return 'TLS 握手失败';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '网络不可达';
  return '连接失败';
}

function basicAuthHeader(credentials) {
  const username = credentials?.username || '';
  const password = credentials?.password || '';
  if (!username && !password) return null;
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function connectTcp(host, port) {
  return net.connect({ host, port });
}

function probeHttpLike({ protocol, host, port, credentials, targetHost, targetPort, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let socket = null;
    let buf = '';
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.destroy(); } catch { /* ignore */ }
      resolve(ok
        ? { protocol, ok: true, latencyMs: Date.now() - started }
        : { protocol, ok: false, error: error || '连接失败' });
    };
    const timer = setTimeout(() => finish(false, '超时'), timeoutMs);
    const onConnected = () => {
      const auth = basicAuthHeader(credentials);
      const lines = [
        `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
        `Host: ${targetHost}:${targetPort}`,
      ];
      if (auth) lines.push(`Proxy-Authorization: ${auth}`);
      lines.push('Proxy-Connection: keep-alive', '', '');
      try { socket.write(lines.join('\r\n')); } catch (error) { finish(false, errorLabel(error)); }
    };
    const wire = (sock) => {
      socket = sock;
      sock.setNoDelay?.(true);
      sock.on('data', (chunk) => {
        buf += chunk.toString('latin1');
        const end = buf.indexOf('\r\n\r\n');
        if (end < 0) {
          if (buf.length > 8192) finish(false, '响应异常');
          return;
        }
        const statusLine = buf.split('\r\n')[0] || '';
        const code = Number(statusLine.split(' ')[1]);
        if (code === 200) finish(true);
        else if (code === 407) finish(false, '代理认证失败');
        else if (Number.isFinite(code) && code > 0) finish(false, `HTTP ${code}`);
        else finish(false, '响应异常');
      });
      sock.on('error', (error) => finish(false, errorLabel(error)));
      sock.on('close', () => finish(false, '连接被关闭'));
    };
    try {
      if (protocol === 'https') {
        const sock = tls.connect({
          host,
          port,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: true,
        }, onConnected);
        wire(sock);
      } else {
        const sock = connectTcp(host, port);
        sock.once('connect', onConnected);
        wire(sock);
      }
    } catch (error) {
      finish(false, errorLabel(error));
    }
  });
}

function encodeSocksTarget(host, port) {
  const version = net.isIP(host);
  let address;
  if (version === 4) {
    address = Buffer.from([0x01, ...host.split('.').map((part) => Number(part))]);
  } else if (version === 6) {
    // Expand IPv6 into 16 bytes.
    const full = host.split(':');
    const groups = [];
    const zeroIndex = full.indexOf('');
    let expanded = full;
    if (zeroIndex >= 0) {
      const left = full.slice(0, zeroIndex);
      const right = full.slice(zeroIndex + 1).filter(Boolean);
      expanded = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    }
    const bytes = [];
    for (const group of expanded) {
      const value = parseInt(group || '0', 16);
      bytes.push((value >> 8) & 0xff, value & 0xff);
    }
    address = Buffer.from([0x04, ...bytes]);
  } else {
    const name = Buffer.from(host, 'utf8');
    if (name.length > 255) throw new Error('domain too long');
    address = Buffer.concat([Buffer.from([0x03, name.length]), name]);
  }
  return Buffer.concat([address, Buffer.from([(port >> 8) & 0xff, port & 0xff])]);
}

function probeSocks5({ host, port, credentials, targetHost, targetPort, timeoutMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let socket = null;
    let stage = 'greeting';
    let buf = Buffer.alloc(0);
    // Chromium/Electron does not supply user/password for SOCKS5 proxies
    // (app 'login' is not fired; verified: ERR_SOCKS_CONNECTION_FAILED), so
    // an auth-required SOCKS5 endpoint can never be used by an account window.
    // Only offer "no authentication" (0x00); auth-required proxies are
    // rejected as not Electron-compatible instead of being wrongly selected.
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.destroy(); } catch { /* ignore */ }
      resolve(ok
        ? { protocol: 'socks5', ok: true, latencyMs: Date.now() - started }
        : { protocol: 'socks5', ok: false, error: error || '连接失败' });
    };
    const timer = setTimeout(() => finish(false, '超时'), timeoutMs);
    try {
      socket = connectTcp(host, port);
      socket.setNoDelay?.(true);
      socket.once('connect', () => {
        socket.write(Buffer.from([0x05, 0x01, 0x00]));
      });
      socket.on('error', (error) => finish(false, errorLabel(error)));
      socket.on('close', () => finish(false, stage === 'greeting' ? 'SOCKS5 握手被关闭' : '连接被关闭'));
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (stage === 'greeting') {
          if (buf.length < 2) return;
          const method = buf[1];
          buf = buf.subarray(2);
          if (method === 0x00) {
            stage = 'connect';
            sendConnect();
          } else if (method === 0xff || method === 0x02) {
            finish(false, '需要用户名密码认证（Electron 不支持 SOCKS5 认证）');
            return;
          } else {
            finish(false, '握手被拒绝');
            return;
          }
        }
        if (stage === 'connect') {
          if (buf.length < 2) return;
          const rep = buf[1];
          if (rep === 0x00) finish(true);
          else finish(false, rep === 0x02 ? '连接规则拒绝' : `连接失败（${rep}）`);
        }
      });
      function sendConnect() {
        try {
          socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), encodeSocksTarget(targetHost, targetPort)]));
        } catch (error) {
          finish(false, errorLabel(error));
        }
      }
    } catch (error) {
      finish(false, errorLabel(error));
    }
  });
}

/**
 * Probe one protocol against host:port with optional Basic/userpass credentials.
 * `latencyMs` measures how long the proxy tunnel took to establish (CONNECT 200
 * for HTTP/HTTPS proxies, RFC1928 CONNECT reply 0x00 for SOCKS5).
 */
export function probeProxyProtocol({
  protocol,
  host,
  port,
  credentials = null,
  targetHost = 'api64.ipify.org',
  targetPort = 443,
  timeoutMs = DEFAULT_PROTOCOL_PROBE_TIMEOUT_MS,
} = {}) {
  const proto = String(protocol || '').toLowerCase();
  const safeTimeout = Math.max(500, Number(timeoutMs) || DEFAULT_PROTOCOL_PROBE_TIMEOUT_MS);
  if (proto === 'http' || proto === 'https') {
    return probeHttpLike({
      protocol: proto, host, port: Number(port), credentials,
      targetHost, targetPort: Number(targetPort) || 443, timeoutMs: safeTimeout,
    });
  }
  if (proto === 'socks5') {
    return probeSocks5({
      host, port: Number(port), credentials,
      targetHost, targetPort: Number(targetPort) || 443, timeoutMs: safeTimeout,
    });
  }
  return Promise.resolve({ protocol: proto, ok: false, error: '不支持的协议' });
}

/**
 * Sequentially probe HTTP / HTTPS / SOCKS5 (a gateway often allows one
 * concurrent login per node, so parallel probes can all time out) and pick the
 * successful protocol with the lowest tunnel-setup latency.
 */
export async function detectFastestProtocol({
  host,
  port,
  credentials = null,
  targetHost = 'api64.ipify.org',
  targetPort = 443,
  timeoutMs = DEFAULT_PROTOCOL_PROBE_TIMEOUT_MS,
  protocols = AUTO_DETECT_PROTOCOLS,
} = {}) {
  const results = [];
  for (const protocol of protocols) {
    // eslint-disable-next-line no-await-in-loop
    let result = await probeProxyProtocol({ protocol, host, port, credentials, targetHost, targetPort, timeoutMs });
    if (!result.ok && (result.error === '超时' || result.error === '连接被关闭')) {
      // Some residential gateways drop the first connection after a previous
      // probe; retry transient failures once after a short pause.
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, 400));
      // eslint-disable-next-line no-await-in-loop
      result = await probeProxyProtocol({ protocol, host, port, credentials, targetHost, targetPort, timeoutMs });
    }
    results.push(result);
  }
  const working = results.filter((item) => item.ok).sort((a, b) => a.latencyMs - b.latencyMs);
  if (!working.length) {
    const detail = results.map((item) => `${String(item.protocol).toUpperCase()} ${item.error || '不可用'}`).join('；');
    return { ok: false, error: `自动检测协议失败：${detail}`, results };
  }
  return {
    ok: true,
    protocol: working[0].protocol,
    latencyMs: working[0].latencyMs,
    results,
  };
}
