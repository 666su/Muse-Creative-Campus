// Fixed-endpoint egress IP probe helpers for the account manager's
// "测试连接" action.
//
// The account-station runner already verifies station egress through
// account-station/runner/src/ip-check.js with a fixed ipify default
// (`https://api.ipify.org?format=json`) and accepts JSON `{ip}` / `{origin}`
// or plain-text IP responses. The desktop app does not have the runner's local
// relay, so it performs the equivalent request through a dedicated in-memory
// Electron Session configured with the same fixed-node `fixed_servers` proxy
// rules. This module keeps the pure endpoint validation / response parsing and
// auth-reuse decision unit-testable without Electron.
import { isIP } from 'node:net';
import {
  normalizeStoredNetwork,
  parseProxyNode,
  sameProxyNode,
} from './account-environment.mjs';

// Official ipify dual-stack endpoint: returns an IPv4 address or, when the
// fixed node egress is IPv6-only, an IPv6 address. It is a single fixed URL;
// the renderer can never supply or override it.
export const DEFAULT_PROXY_TEST_ECHO_URL = 'https://api64.ipify.org?format=json';
// Residential / gateway fixed nodes can take ~7-10 s for CONNECT + TLS + GET
// (observed on the real the fixed-proxy gateway nodes); 5 s timed out healthy nodes.
export const PROXY_TEST_TIMEOUT_MS = 20000;
export const PROXY_TEST_MAX_BODY_BYTES = 64 * 1024;
export const PROXY_TEST_USER_AGENT = 'muse-creative-campus-proxy-test/0.1.0';

function isLoopbackHostname(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Resolve and validate the single configured probe endpoint. Defaults to
 * ipify; an explicit local executable/test override may point at a loopback
 * mock (plain HTTP is allowed only for loopback). Credentials, fragments,
 * whitespace/control characters and non-HTTP(S) schemes are rejected.
 */
export function resolveProxyTestEchoUrl(raw) {
  const override = String(raw ?? '').trim();
  const text = override || DEFAULT_PROXY_TEST_ECHO_URL;
  if (text.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(text)) {
    throw new Error('IP 回显探测地址配置无效。');
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('IP 回显探测地址配置无效。');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('IP 回显探测地址只支持 HTTP/HTTPS。');
  }
  if (url.username || url.password) {
    throw new Error('IP 回显探测地址不能包含凭据。');
  }
  if (url.hash) {
    throw new Error('IP 回显探测地址不能包含片段。');
  }
  if (!url.hostname) throw new Error('IP 回显探测地址缺少主机。');
  if (url.protocol !== 'https:' && !isLoopbackHostname(url.hostname)) {
    throw new Error('IP 回显探测地址必须使用 HTTPS（本机回环模拟地址除外）。');
  }
  return url.toString();
}

export function isAllowedProxyTestUrl(candidate, endpoint) {
  try {
    return new URL(String(candidate)).href === new URL(String(endpoint)).href;
  } catch {
    return false;
  }
}

export function proxyTestServiceLabel(endpoint) {
  try {
    const url = new URL(String(endpoint));
    if (/(^|\.)ipify\.org$/i.test(url.hostname)) return `ipify（${url.href}）`;
    return url.href;
  } catch {
    return '已配置的 IP 回显探测服务';
  }
}

/**
 * Parse the fixed echo service response. Accepts the same shapes as
 * account-station/runner/src/ip-check.js parseIpResponse: JSON `{ip}`,
 * JSON `{origin}`, or a plain-text IP on the first line. Only a real IP
 * literal (IPv4 or IPv6) is accepted.
 */
export function parseIpEchoResponse(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 1024) return null;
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
  if (isIP(candidate) === 0) return null;
  return candidate;
}

/**
 * Resolve the draft node the user is about to test.
 *
 * Saved auth is reused ONLY when the draft node's normalized protocol, host
 * and port exactly match the same account's saved fixed node, no new
 * credentials were typed/pasted into the draft, and clear-credentials is not
 * checked. A newly imported/changed node never receives the old credentials.
 */
export function resolveProxyTestDraft({ draftNode, clearCredentials = false, existingAccount = null } = {}) {
  const input = draftNode && typeof draftNode === 'object' ? draftNode : {};
  if (clearCredentials && (input.username || input.password)) {
    throw new Error('不能同时填写代理认证并勾选清除认证。');
  }
  const parsed = parseProxyNode({
    protocol: input.protocol ?? input.scheme,
    host: input.host,
    port: input.port,
    username: input.username ?? '',
    password: input.password ?? '',
  });
  const existingNetwork = existingAccount
    ? normalizeStoredNetwork(existingAccount.network)
    : { mode: 'default', node: null };
  const savedNode = existingNetwork.mode === 'fixed' && existingNetwork.node?.hasAuth
    ? existingNetwork.node
    : null;
  const sameAsSaved = Boolean(savedNode && sameProxyNode(parsed.node, savedNode));
  const reuseSavedAuth = Boolean(savedNode && !parsed.credentials && !clearCredentials && sameAsSaved);
  const savedAuthSkipped = Boolean(savedNode && !parsed.credentials && !clearCredentials && !sameAsSaved);
  const network = {
    mode: 'fixed',
    node: {
      ...parsed.node,
      hasAuth: Boolean(parsed.credentials || reuseSavedAuth),
    },
  };
  return {
    node: parsed.node,
    credentials: parsed.credentials,
    reuseSavedAuth,
    savedAuthSkipped,
    network,
  };
}

/**
 * Map network errors to short, secret-free, actionable messages. Never include
 * the raw error message (which may contain internal URLs) or credentials.
 */
export function describeProxyTestFailure(error) {
  if (error && typeof error === 'object' && typeof error.safeMessage === 'string') {
    return error.safeMessage;
  }
  const rawCode = String(error?.code || error?.errno || '');
  const message = String(error?.message || '');
  const messageCode = message.match(/\b(ERR_[A-Z0-9_]+)\b/)?.[1] || '';
  const code = /^ERR_[A-Z0-9_]+$/.test(rawCode) ? rawCode : messageCode;
  const hints = {
    ERR_PROXY_AUTH_REQUESTED: '代理认证失败：请检查用户名和密码（不会改用直连）。',
    ERR_PROXY_AUTH_UNSUPPORTED: '代理要求的认证方式不受支持，请检查节点协议与认证信息（不会改用直连）。',
    ERR_PROXY_CONNECTION_FAILED: '无法连接固定节点：请检查协议、主机、端口与本机网络（不会改用直连）。',
    ERR_TUNNEL_CONNECTION_FAILED: '固定节点隧道建立失败：请检查节点协议与认证（不会改用直连）。',
    ERR_CONNECTION_REFUSED: '固定节点拒绝连接：请检查主机和端口（不会改用直连）。',
    ERR_NAME_NOT_RESOLVED: '固定节点主机无法解析：请检查主机名（不会改用直连）。',
    ERR_NAME_RESOLUTION_FAILED: '固定节点主机无法解析：请检查主机名（不会改用直连）。',
    ERR_INTERNET_DISCONNECTED: '本机网络未连接，无法测试固定节点（不会改用直连）。',
    ERR_TIMED_OUT: '测试超时：请检查节点地址、端口与网络（不会改用直连）。',
    ERR_CONNECTION_TIMED_OUT: '测试超时：请检查节点地址、端口与网络（不会改用直连）。',
    ERR_UNSAFE_REDIRECT: '探测服务返回了重定向，已阻止跟随。',
    ERR_INVALID_REDIRECT: '探测服务返回了重定向，已阻止跟随。',
    ERR_TOO_MANY_REDIRECTS: '探测服务返回了重定向，已阻止跟随。',
  };
  if (hints[code]) return hints[code];
  return `无法经固定节点完成探测请求（不会改用直连）${code ? `（${code}）` : ''}。`;
}
