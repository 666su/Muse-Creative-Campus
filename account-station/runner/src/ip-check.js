/**
 * Egress IP verification through the pinned relay.
 *
 * The check request itself is sent to the local relay (127.0.0.1:<relayPort>),
 * never directly to the IP-check service. Since the relay only forwards to the
 * configured upstream static proxy (and never falls back to direct), a
 * successful response reflects the actual egress IP of the station's static
 * proxy. Any network/proxy/parse error is reported as `outcome: "error"` and
 * the caller must NOT heartbeat in that case.
 *
 * ipCheckUrl may be http:// or https://. HTTPS requests are tunnelled with a
 * CONNECT request through the relay and validated with normal TLS certificate
 * verification (`rejectUnauthorized: true`).
 */
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { RUNNER_VERSION } from './config.js';

const MAX_BODY_BYTES = 64 * 1024;
const USER_AGENT = `muse-station-runner/${RUNNER_VERSION}`;

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function decodeChunked(buffer) {
  const chunks = [];
  let offset = 0;
  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', offset);
    if (lineEnd === -1) return null;
    const sizeText = buffer.subarray(offset, lineEnd).toString('latin1').split(';')[0].trim();
    if (!/^[0-9a-fA-F]+$/.test(sizeText)) return null;
    const size = parseInt(sizeText, 16);
    offset = lineEnd + 2;
    if (size === 0) return Buffer.concat(chunks);
    if (offset + size > buffer.length) return null;
    chunks.push(buffer.subarray(offset, offset + size));
    offset += size + 2;
  }
  return Buffer.concat(chunks);
}

/** Parse a raw HTTP/1.x response (used for the TLS-tunnelled IP check). */
export function parseRawHttpResponse(raw) {
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), 'utf8');
  const separator = buffer.indexOf('\r\n\r\n');
  if (separator === -1) return null;
  const head = buffer.subarray(0, separator).toString('latin1');
  let body = buffer.subarray(separator + 4);
  const lines = head.split('\r\n');
  const statusMatch = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0] || '');
  if (!statusMatch) return null;
  const headers = {};
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
  }
  if (typeof headers['transfer-encoding'] === 'string' && headers['transfer-encoding'].toLowerCase().includes('chunked')) {
    const decoded = decodeChunked(body);
    if (!decoded) return null;
    body = decoded;
  }
  return { statusCode: Number(statusMatch[1]), headers, body: body.toString('utf8') };
}

/**
 * Parse the IP-check service response. Supports JSON (`{"ip":"1.2.3.4"}` or
 * `{"origin":"1.2.3.4, ..."}`) and plain text (`1.2.3.4`).
 * Returns the observed IP string or null when the body is not an IP literal.
 */
export function parseIpResponse(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) return null;
  let candidate = null;
  if (trimmed.startsWith('{')) {
    let json;
    try {
      json = JSON.parse(trimmed);
    } catch {
      return null;
    }
    if (!json || typeof json !== 'object') return null;
    if (typeof json.ip === 'string') candidate = json.ip.trim();
    else if (typeof json.origin === 'string') candidate = json.origin.split(',')[0].trim();
  } else {
    candidate = trimmed.split(/\r?\n/)[0].trim();
  }
  if (!candidate || candidate.length > 64) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(candidate)) return null;
  // Only IP-literal characters, and must contain a dot (IPv4) or colon (IPv6).
  if (!/^[0-9a-fA-F:.]+$/.test(candidate)) return null;
  if (!candidate.includes('.') && !candidate.includes(':')) return null;
  return candidate;
}

/**
 * Perform a GET request to `url` through the local relay.
 * @returns {Promise<{statusCode: number, headers: Record<string, string>, body: string}>}
 */
export function requestViaRelay({ relayPort, url, timeoutMs = 10_000 }) {
  let target;
  try {
    target = url instanceof URL ? url : new URL(String(url));
  } catch {
    return Promise.reject(makeError('invalid ipCheckUrl', 'invalid_url'));
  }
  if (target.protocol === 'http:') return requestHttpViaRelay({ relayPort, target, timeoutMs });
  if (target.protocol === 'https:') return requestHttpsViaRelay({ relayPort, target, timeoutMs });
  return Promise.reject(makeError('unsupported ipCheckUrl protocol', 'unsupported_protocol'));
}

function requestHttpViaRelay({ relayPort, target, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const fail = (err) => finish(reject, err);

    const req = http.request(
      {
        host: '127.0.0.1',
        port: relayPort,
        method: 'GET',
        path: target.href,
        headers: {
          Host: target.host,
          Accept: 'application/json, text/plain;q=0.9, */*;q=0.1',
          'User-Agent': USER_AGENT,
          Connection: 'close',
        },
        agent: false,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            req.destroy(makeError('ip check response too large', 'response_too_large'));
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          finish(resolve, {
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (err) => fail(err));
      },
    );
    timer = setTimeout(() => {
      req.destroy(makeError('ip check timeout', 'ETIMEDOUT'));
    }, timeoutMs);
    req.on('error', (err) => fail(err));
    req.end();
  });
}

function requestHttpsViaRelay({ relayPort, target, timeoutMs }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let tlsSocket = null;
    let connectReq = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try {
        tlsSocket?.destroy();
      } catch {
        /* ignore */
      }
      try {
        connectReq?.destroy();
      } catch {
        /* ignore */
      }
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const fail = (err) => finish(reject, err);

    const host = target.hostname.replace(/^\[|\]$/g, '');
    const port = target.port || 443;
    const hostForHeader = host.includes(':') ? `[${host}]` : host;
    const connectTarget = `${hostForHeader}:${port}`;

    timer = setTimeout(() => fail(makeError('ip check timeout', 'ETIMEDOUT')), timeoutMs);
    connectReq = http.request({
      host: '127.0.0.1',
      port: relayPort,
      method: 'CONNECT',
      path: connectTarget,
      headers: { Host: connectTarget },
      agent: false,
    });
    connectReq.on('error', (err) => fail(err));
    connectReq.on('response', (res) => {
      res.resume();
      fail(makeError('relay CONNECT failed', `connect_status_${res.statusCode}`));
    });
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(makeError('relay CONNECT failed', `connect_status_${res.statusCode}`));
        return;
      }
      // SNI is only valid for DNS hostnames, not IP literals.
      tlsSocket = tls.connect({
        socket,
        ...(net.isIP(host) ? {} : { servername: host }),
        rejectUnauthorized: true,
      });
      tlsSocket.on('error', (err) => fail(err));
      tlsSocket.on('secureConnect', () => {
        const requestPath = `${target.pathname || '/'}${target.search}`;
        tlsSocket.write(
          `GET ${requestPath} HTTP/1.1\r\n` +
            `Host: ${target.host}\r\n` +
            `User-Agent: ${USER_AGENT}\r\n` +
            `Accept: application/json, text/plain;q=0.9, */*;q=0.1\r\n` +
            'Connection: close\r\n\r\n',
        );
      });
      const chunks = [];
      let size = 0;
      tlsSocket.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          fail(makeError('ip check response too large', 'response_too_large'));
          return;
        }
        chunks.push(chunk);
      });
      const complete = () => {
        const raw = Buffer.concat(chunks);
        const parsed = raw.length > 0 ? parseRawHttpResponse(raw) : null;
        if (!parsed) {
          fail(makeError('malformed HTTPS response', 'malformed_response'));
          return;
        }
        finish(resolve, parsed);
      };
      tlsSocket.on('end', complete);
      tlsSocket.on('close', () => {
        if (!settled) complete();
      });
    });
    connectReq.end();
  });
}

/**
 * Verify the station's egress IP through the relay.
 *
 * @returns {Promise<{
 *   outcome: 'match'|'mismatch'|'error',
 *   observedIp: string|null,
 *   expectedIp: string,
 *   reason: 'ip_mismatch'|'egress_check_failed'|null,
 *   detail: string|null
 * }>}
 */
export async function checkEgressIp({ relayPort, ipCheckUrl, expectedIp, timeoutMs = 10_000 }) {
  const base = { observedIp: null, expectedIp, detail: null };
  let target;
  try {
    target = new URL(String(ipCheckUrl));
  } catch {
    return { outcome: 'error', reason: 'egress_check_failed', ...base, detail: 'invalid_ip_check_url' };
  }
  let response;
  try {
    response = await requestViaRelay({ relayPort, url: target, timeoutMs });
  } catch (err) {
    return {
      outcome: 'error',
      reason: 'egress_check_failed',
      ...base,
      detail: err?.code || err?.name || 'network_error',
    };
  }
  if (response.statusCode !== 200) {
    return {
      outcome: 'error',
      reason: 'egress_check_failed',
      ...base,
      detail: `http_${response.statusCode}`,
    };
  }
  const observedIp = parseIpResponse(response.body);
  if (!observedIp) {
    return {
      outcome: 'error',
      reason: 'egress_check_failed',
      ...base,
      detail: 'unparseable_response',
    };
  }
  if (observedIp === expectedIp) {
    return { outcome: 'match', reason: null, observedIp, expectedIp, detail: null };
  }
  return {
    outcome: 'mismatch',
    reason: 'ip_mismatch',
    observedIp,
    expectedIp,
    detail: 'observed_ip_differs',
  };
}
