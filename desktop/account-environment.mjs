// Per-account network, timezone and browser environment helpers.
//
// This module is intentionally free of Electron imports so the validation and
// deterministic profile derivation can be unit-tested with plain Node.
//
// Historical reference (read-only): app/src-tauri/src/platform.rs implements
// the legacy 叠号 fingerprint profile from a stable FNV-1a hash of
// `providerId:accountUuid` (screens / CPU / memory / locale-from-timezone) and
// its timezone override init script. The Electron desktop shell keeps the
// honest, verifiable subset (IANA timezone, language, screen dimensions,
// hardwareConcurrency, deviceMemory, plain-Chrome UA) and does not claim to
// reproduce a full canvas/WebGL/audio fingerprint.
import { isIP } from 'node:net';

export const NETWORK_MODES = ['default', 'direct', 'fixed'];
export const PROXY_PROTOCOLS = ['http', 'https', 'socks5'];
// "auto" is a virtual choice: at use/test time the app probes the node and
// picks the working protocol with the lowest tunnel-setup latency.
export const AUTO_PROXY_PROTOCOL = 'auto';
export const PROXY_PROTOCOL_CHOICES = [AUTO_PROXY_PROTOCOL, ...PROXY_PROTOCOLS];
export const CLOUD_URL_DEFAULT = 'https://muse.ai/';

export const TIMEZONE_PRESETS = [
  { label: '跟随系统', value: '' },
  { label: '纽约', value: 'America/New_York' },
  { label: '洛杉矶', value: 'America/Los_Angeles' },
  { label: '伦敦', value: 'Europe/London' },
  { label: '东京', value: 'Asia/Tokyo' },
  { label: '新加坡', value: 'Asia/Singapore' },
  { label: '上海', value: 'Asia/Shanghai' },
  { label: 'UTC', value: 'UTC' },
];

export const LOCALE_OPTIONS = [
  { label: '自动（按所选时区，同叠号映射）', value: 'auto' },
  { label: '简体中文 zh-CN', value: 'zh-CN' },
  { label: '繁體中文 zh-TW', value: 'zh-TW' },
  { label: 'English (US) en-US', value: 'en-US' },
  { label: 'English (UK) en-GB', value: 'en-GB' },
  { label: '日本語 ja-JP', value: 'ja-JP' },
  { label: '한국어 ko-KR', value: 'ko-KR' },
  { label: 'Deutsch de-DE', value: 'de-DE' },
  { label: 'Français fr-FR', value: 'fr-FR' },
  { label: 'Español (MX) es-MX', value: 'es-MX' },
  { label: 'Português (BR) pt-BR', value: 'pt-BR' },
];

// Presets used by the legacy fingerprint profile (platform.rs).
const LOW_SCREENS = [
  [1366, 768, 728],
  [1280, 720, 680],
  [1600, 900, 860],
  [1440, 900, 860],
  [1280, 800, 760],
];
const MID_SCREENS = [
  [1920, 1080, 1040],
  [1920, 1200, 1160],
  [1680, 1050, 1010],
  [1600, 900, 860],
];
const HIGH_SCREENS = [
  [1920, 1080, 1040],
  [2560, 1440, 1400],
  [2560, 1600, 1560],
  [3440, 1440, 1400],
  [3840, 2160, 2120],
  [3840, 1600, 1560],
];
const LOW_HW = [4, 4, 4, 2];
const MID_HW = [6, 8, 8];
const HIGH_HW = [12, 16, 20, 24];

export const SCREEN_PRESETS = (() => {
  const seen = new Map();
  for (const [width, height, availHeight] of [...LOW_SCREENS, ...MID_SCREENS, ...HIGH_SCREENS]) {
    const id = `${width}x${height}`;
    if (!seen.has(id)) seen.set(id, { id, width, height, availHeight: Math.min(availHeight, height), colorDepth: 24 });
  }
  return [...seen.values()].sort((a, b) => a.width - b.width || a.height - b.height);
})();

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function fnv1a64(text) {
  let hash = 0xcbf29ce484222325n;
  const bytes = Buffer.from(String(text), 'utf8');
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

export function normalizeTimezone(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const invalid = () => new Error('时区格式无效，请填写 IANA 时区名称（例如 Asia/Tokyo、America/New_York）或留空跟随系统。');
  if (value.length > 64 || !/^[A-Za-z0-9_+/\-]+$/.test(value)) throw invalid();
  if (value.startsWith('/') || value.endsWith('/') || value.includes('//') || value.includes('..')) throw invalid();
  if (value.toUpperCase() === 'UTC' || value.toUpperCase() === 'GMT') return value.toUpperCase();
  if (!value.includes('/')) throw invalid();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
  } catch {
    throw invalid();
  }
  return value;
}

export function tryNormalizeTimezone(raw) {
  try {
    return normalizeTimezone(raw);
  } catch {
    return null;
  }
}

// Mirrors platform.rs fingerprint_locale_for_timezone / the legacy timezone preset map.
export function localeForTimezone(timezone) {
  const tz = String(timezone ?? '').trim();
  switch (tz) {
    case 'Europe/London': return 'en-GB';
    case 'Europe/Berlin': return 'de-DE';
    case 'Europe/Paris': return 'fr-FR';
    case 'Asia/Tokyo': return 'ja-JP';
    case 'Asia/Shanghai':
    case 'Asia/Chongqing':
    case 'Asia/Harbin':
    case 'Asia/Urumqi': return 'zh-CN';
    case 'Asia/Hong_Kong': return 'zh-HK';
    case 'Asia/Taipei': return 'zh-TW';
    case 'Asia/Singapore': return 'en-SG';
    case 'Australia/Sydney':
    case 'Australia/Melbourne': return 'en-AU';
    case 'America/Mexico_City': return 'es-MX';
    case 'America/Sao_Paulo': return 'pt-BR';
    default: return 'en-US';
  }
}

export function normalizeLocale(raw) {
  const value = String(raw ?? '').trim();
  if (!value) throw new Error('语言格式无效，请选择支持的语言（例如 zh-CN、en-US、ja-JP）。');
  if (value.length > 35 || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(value)) {
    throw new Error('语言格式无效，请选择支持的语言（例如 zh-CN、en-US、ja-JP）。');
  }
  try {
    return Intl.getCanonicalLocales(value)[0] || value;
  } catch {
    throw new Error('语言格式无效，请选择支持的语言（例如 zh-CN、en-US、ja-JP）。');
  }
}

function normalizeScreenCandidate(raw) {
  let width;
  let height;
  let availHeight;
  if (typeof raw === 'string') {
    const preset = SCREEN_PRESETS.find((item) => item.id === raw.trim());
    if (!preset) throw new Error('显示尺寸无效，请选择列表中的稳定尺寸或「自动（按账号稳定生成）」。');
    return { ...preset };
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('显示尺寸无效，请选择列表中的稳定尺寸或「自动（按账号稳定生成）」。');
  }
  width = Number(raw.width);
  height = Number(raw.height);
  availHeight = raw.availHeight === undefined || raw.availHeight === null ? height : Number(raw.availHeight);
  if (!Number.isInteger(width) || !Number.isInteger(height) || !Number.isInteger(availHeight)) {
    throw new Error('显示尺寸无效，请选择列表中的稳定尺寸或「自动（按账号稳定生成）」。');
  }
  if (width < 800 || width > 7680 || height < 600 || height > 4320 || availHeight < 400 || availHeight > height) {
    throw new Error('显示尺寸超出支持范围（宽 800–7680、高 600–4320）。');
  }
  return { id: `${width}x${height}`, width, height, availHeight, colorDepth: 24 };
}

export function screenPresetId(screen) {
  if (!screen || typeof screen !== 'object') return 'auto';
  return `${Number(screen.width)}x${Number(screen.height)}`;
}

// Stable per-account profile derived from the legacy FNV-1a seed
// (`providerId:uuid`). Same UUID always yields the same values.
export function deriveBrowserProfile(accountId, providerId = 'muse') {
  const h = fnv1a64(`${providerId}:${accountId}`);
  const tierPick = Number((h >> 1n) % 10n);
  let screens;
  let hws;
  let mem;
  if (tierPick <= 1) {
    screens = LOW_SCREENS;
    hws = LOW_HW;
    mem = 4;
  } else if (tierPick <= 7) {
    screens = MID_SCREENS;
    hws = MID_HW;
    mem = 8;
  } else {
    screens = HIGH_SCREENS;
    hws = HIGH_HW;
    mem = 8;
  }
  const screenIdx = Number((h >> 8n) % BigInt(screens.length));
  const screen = screens[screenIdx];
  const hwIdx = Number((h >> 28n) % BigInt(hws.length));
  return {
    screen: {
      width: screen[0],
      height: screen[1],
      availHeight: Math.min(screen[2], screen[1]),
      colorDepth: 24,
    },
    hardwareConcurrency: hws[hwIdx],
    deviceMemory: mem,
  };
}

export function normalizeBrowserConfig(input, context) {
  const { accountId, providerId = 'muse', timezone = null, existing = null } = context || {};
  const derived = deriveBrowserProfile(accountId, providerId);
  const prev = existing && typeof existing === 'object' ? existing : {};
  const next = input && typeof input === 'object' ? input : {};

  let localeAuto = true;
  let locale = '';
  if (Object.prototype.hasOwnProperty.call(next, 'locale')) {
    if (next.locale === 'auto' || next.locale === null || next.locale === undefined || next.locale === '') {
      localeAuto = true;
    } else {
      try {
        locale = normalizeLocale(next.locale);
        localeAuto = false;
      } catch (error) {
        throw new Error(errorMessage(error));
      }
    }
  } else if (prev.localeAuto === false && prev.locale) {
    try {
      locale = normalizeLocale(prev.locale);
      localeAuto = false;
    } catch {
      localeAuto = true;
    }
  } else if (prev.localeAuto === undefined && prev.locale) {
    // A record persisted only with a resolved locale is honoured.
    try {
      locale = normalizeLocale(prev.locale);
      localeAuto = false;
    } catch {
      localeAuto = true;
    }
  }
  if (localeAuto) locale = localeForTimezone(timezone);

  let screenMode = 'auto';
  let screen = null;
  if (Object.prototype.hasOwnProperty.call(next, 'screen')) {
    if (next.screen === 'auto' || next.screen === null || next.screen === undefined || next.screen === '') {
      screenMode = 'auto';
    } else {
      screen = normalizeScreenCandidate(next.screen);
      screenMode = 'fixed';
    }
  } else if (prev.screenMode === 'fixed' && prev.screen) {
    try {
      screen = normalizeScreenCandidate(prev.screen);
      screenMode = 'fixed';
    } catch {
      screenMode = 'auto';
    }
  }
  if (screenMode === 'auto' || !screen) {
    screen = { ...derived.screen };
    screenMode = 'auto';
  }

  const safeHw = Number.isInteger(prev.hardwareConcurrency) && prev.hardwareConcurrency >= 1 && prev.hardwareConcurrency <= 64
    ? prev.hardwareConcurrency
    : derived.hardwareConcurrency;
  const safeMem = Number.isInteger(prev.deviceMemory) && prev.deviceMemory >= 1 && prev.deviceMemory <= 64
    ? prev.deviceMemory
    : derived.deviceMemory;

  return {
    locale,
    localeAuto,
    screen: {
      width: screen.width,
      height: screen.height,
      availHeight: screen.availHeight,
      colorDepth: 24,
    },
    screenMode,
    hardwareConcurrency: safeHw,
    deviceMemory: safeMem,
    userAgentMode: 'chrome-stripped',
  };
}

export function normalizeStoredBrowser(raw, context) {
  const { accountId, providerId = 'muse', timezone = null } = context || {};
  const browser = normalizeBrowserConfig({}, {
    accountId,
    providerId,
    timezone,
    existing: raw && typeof raw === 'object' ? raw : null,
  });
  return browser;
}

export function normalizeProxyProtocol(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  const normalized = value === 'socks5h' || value === 'socks' || value === 'socket5' ? 'socks5' : value;
  if (normalized === AUTO_PROXY_PROTOCOL) return AUTO_PROXY_PROTOCOL;
  if (!PROXY_PROTOCOLS.includes(normalized)) {
    const shown = value ? value.slice(0, 24) : '空';
    throw new Error(`不支持的节点协议「${shown}」：Electron 桌面端固定节点目前仅支持 自动 / HTTP / HTTPS / SOCKS5（不支持 VMess / VLESS / Shadowsocks / Trojan / Hysteria2 / TUIC / AnyTLS 等订阅或 sing-box 协议）。`);
  }
  return normalized;
}

function normalizeProxyHost(raw) {
  let host = String(raw ?? '').trim();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host || host.length > 253) throw new Error('节点主机无效：请填写 IP 或域名（不要包含协议、路径或空格）。');
  if (isIP(host) === 6) return host.toLowerCase();
  if (isIP(host) === 4) return host;
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$/.test(host) || host.includes('..')) {
    throw new Error('节点主机无效：请填写 IP 或域名（不要包含协议、路径或空格）。');
  }
  return host.toLowerCase();
}

function normalizeProxyPort(raw) {
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (value === '' || value === null || value === undefined) throw new Error('节点端口无效：请填写 1–65535 的端口。');
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('节点端口无效：请填写 1–65535 的端口。');
  return port;
}

function normalizeCredentialPart(raw, label, maxLength) {
  const value = String(raw ?? '');
  if (value.length > maxLength) throw new Error(`节点${label}过长（上限 ${maxLength} 字符）。`);
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`节点${label}包含不可用的控制字符。`);
  return value;
}

function parseProxyNodeString(text) {
  const raw = text.trim();
  if (!raw || /\s/.test(raw)) throw new Error('节点地址无效：请检查协议、主机、端口（以及可选的用户名和密码）。');
  const sep = raw.indexOf('://');
  if (sep < 1) throw new Error('节点地址无效：请包含协议，例如 http://host:port 或 socks5://host:port。');
  const protocol = normalizeProxyProtocol(raw.slice(0, sep));
  let rest = raw.slice(sep + 3);
  if (rest.endsWith('/')) rest = rest.slice(0, -1);
  if (!rest || rest.includes('/') || rest.includes('?') || rest.includes('#')) {
    throw new Error('节点地址无效：固定节点只接受 scheme://[user:pass@]host:port，不接受路径、查询参数或片段。');
  }
  let userinfo = '';
  let authority = rest;
  const at = rest.lastIndexOf('@');
  if (at >= 0) {
    userinfo = rest.slice(0, at);
    authority = rest.slice(at + 1);
  }
  let hostRaw;
  let portRaw;
  if (authority.startsWith('[')) {
    const m = authority.match(/^\[([^\]]+)\]:([^:]+)$/);
    if (!m) throw new Error('节点地址无效：IPv6 主机需写成 [地址]:端口。');
    hostRaw = m[1];
    portRaw = m[2];
  } else {
    const colon = authority.lastIndexOf(':');
    if (colon <= 0 || authority.indexOf(':') !== colon) {
      throw new Error('节点地址无效：请显式填写端口，例如 http://127.0.0.1:8080。');
    }
    hostRaw = authority.slice(0, colon);
    portRaw = authority.slice(colon + 1);
  }
  const host = normalizeProxyHost(hostRaw);
  const port = normalizeProxyPort(portRaw);
  let credentials = null;
  if (userinfo) {
    const colon = userinfo.indexOf(':');
    let username;
    let password;
    try {
      if (colon >= 0) {
        username = decodeURIComponent(userinfo.slice(0, colon));
        password = decodeURIComponent(userinfo.slice(colon + 1));
      } else {
        username = decodeURIComponent(userinfo);
        password = '';
      }
    } catch {
      throw new Error('节点地址中的用户名或密码编码无效。');
    }
    username = normalizeCredentialPart(username, '用户名', 255);
    password = normalizeCredentialPart(password, '密码', 512);
    if (!username) throw new Error('节点认证信息无效：填写密码时用户名不能为空。');
    if (username.includes(':')) throw new Error('节点用户名不能包含英文冒号（:）。');
    credentials = { username, password };
  }
  return { node: { protocol, host, port }, credentials };
}

export function parseProxyNode(input) {
  if (typeof input === 'string') {
    return parseProxyNodeString(input);
  }
  if (!input || typeof input !== 'object') {
    throw new Error('固定节点配置缺失：请填写协议、主机和端口。');
  }
  const protocol = normalizeProxyProtocol(input.protocol ?? input.scheme);
  const host = normalizeProxyHost(input.host);
  const port = normalizeProxyPort(input.port);
  let username = normalizeCredentialPart(input.username ?? '', '用户名', 255);
  const password = normalizeCredentialPart(input.password ?? '', '密码', 512);
  if (username.includes(':')) throw new Error('节点用户名不能包含英文冒号（:）。');
  let credentials = null;
  if (username || password) {
    if (!username) throw new Error('节点认证信息无效：填写密码时用户名不能为空。');
    credentials = { username, password };
  }
  return { node: { protocol, host, port }, credentials };
}

function pasteIpv6Error() {
  return new Error('IPv6 节点地址无效：带端口的 IPv6 主机需写成 [地址]:端口。');
}

function pasteUnrecognizedError() {
  return new Error('无法识别的节点地址格式：请粘贴完整 URL、用户名:密码@主机:端口，或 主机:端口:用户名:密码（IPv6 含端口需写成 [地址]:端口；无协议地址会自动按「自动协议」填入）。');
}

function pasteAmbiguousError() {
  return new Error('节点地址格式存在歧义：请使用完整 URL，或将用户名/密码中的特殊字符做 URL 编码（例如 @ 写成 %40）。');
}

function parsePastedCredentials(userRaw, passRaw) {
  let username;
  let password;
  try {
    username = decodeURIComponent(userRaw);
    password = decodeURIComponent(passRaw ?? '');
  } catch {
    throw new Error('节点地址中的用户名或密码编码无效。');
  }
  username = normalizeCredentialPart(username, '用户名', 255);
  password = normalizeCredentialPart(password, '密码', 512);
  if (username.includes(':')) throw new Error('节点用户名不能包含英文冒号（:）。');
  if (!username) {
    throw new Error(password
      ? '节点认证信息无效：填写密码时用户名不能为空。'
      : '节点认证信息无效：用户名不能为空。');
  }
  return { username, password };
}

function makePasteResult(host, port, credentials, format) {
  const missing = ['protocol'];
  if (port === null) missing.push('port');
  return {
    kind: 'bare',
    complete: false,
    format,
    node: { protocol: null, host, port },
    credentials: credentials || null,
    fields: {
      protocol: null,
      host,
      port: port === null ? '' : String(port),
      username: credentials ? credentials.username : '',
      password: credentials ? credentials.password : '',
    },
    hasCredentials: Boolean(credentials),
    missing,
  };
}

function looksLikeIpv6Attempt(text) {
  if (text.includes('::')) return true;
  const tokens = text.split(':');
  if (tokens.length < 3) return false;
  if (isIP(tokens[0]) === 4 || tokens[0].includes('.')) return false;
  let hasHex = false;
  for (const token of tokens) {
    if (!token) continue;
    if (/^[0-9a-fA-F]{1,4}$/.test(token)) {
      hasHex = true;
      continue;
    }
    if (isIP(token) === 4) continue;
    return false;
  }
  return hasHex;
}

function splitBracketedHost(raw) {
  const match = raw.match(/^\[([^\]]+)\](.*)$/);
  if (!match || isIP(match[1]) !== 6) throw pasteIpv6Error();
  return { host: normalizeProxyHost(match[1]), tail: match[2] || '' };
}

function parseBracketedBareAddress(raw) {
  const { host, tail } = splitBracketedHost(raw);
  if (tail === '') return makePasteResult(host, null, null, 'ipv6-host-only');
  if (!tail.startsWith(':')) throw pasteIpv6Error();
  const rest = tail.slice(1);
  if (!rest) throw new Error('节点地址缺少端口：请填写 1–65535 的端口。');
  const parts = rest.split(':');
  if (parts.length === 1) {
    return makePasteResult(host, normalizeProxyPort(parts[0]), null, 'ipv6-host-port');
  }
  if (parts.length < 3) throw pasteUnrecognizedError();
  const port = normalizeProxyPort(parts[0]);
  const credentials = parsePastedCredentials(parts[1], parts.slice(2).join(':'));
  return makePasteResult(host, port, credentials, 'ipv6-host-port-credentials');
}

function parseUserinfoCandidate(raw) {
  const at = raw.indexOf('@');
  if (at <= 0 || at !== raw.lastIndexOf('@') || at === raw.length - 1) return null;
  const credentialsRaw = raw.slice(0, at);
  const hostRaw = raw.slice(at + 1);
  if (!hostRaw) return null;
  let host;
  let port;
  if (hostRaw.startsWith('[')) {
    const { host: bracketHost, tail } = splitBracketedHost(hostRaw);
    if (!tail.startsWith(':')) {
      if (tail === '') throw new Error('节点地址缺少端口：请填写 1–65535 的端口。');
      throw pasteIpv6Error();
    }
    const portRaw = tail.slice(1);
    if (!portRaw) throw new Error('节点地址缺少端口：请填写 1–65535 的端口。');
    if (portRaw.includes(':')) return null;
    host = bracketHost;
    port = normalizeProxyPort(portRaw);
  } else {
    const colons = (hostRaw.match(/:/g) || []).length;
    if (colons !== 1) {
      if (colons === 0) return null;
      if (looksLikeIpv6Attempt(hostRaw)) throw pasteIpv6Error();
      return null;
    }
    const idx = hostRaw.indexOf(':');
    const hostPart = hostRaw.slice(0, idx);
    const portPart = hostRaw.slice(idx + 1);
    if (!hostPart || !portPart) throw new Error('节点地址缺少端口：请填写 1–65535 的端口。');
    host = normalizeProxyHost(hostPart);
    port = normalizeProxyPort(portPart);
  }
  const colon = credentialsRaw.indexOf(':');
  const userRaw = colon < 0 ? credentialsRaw : credentialsRaw.slice(0, colon);
  const passRaw = colon < 0 ? '' : credentialsRaw.slice(colon + 1);
  const credentials = parsePastedCredentials(userRaw, passRaw);
  return makePasteResult(host, port, credentials, 'userinfo-host-port');
}

function parseHostPortCredentialsCandidate(raw) {
  const colons = (raw.match(/:/g) || []).length;
  if (colons < 3) return null;
  const first = raw.indexOf(':');
  const hostRaw = raw.slice(0, first);
  if (!hostRaw || hostRaw.startsWith('[')) return null;
  const restAfterHost = raw.slice(first + 1);
  const second = restAfterHost.indexOf(':');
  if (second < 0) return null;
  const portRaw = restAfterHost.slice(0, second);
  const restAfterPort = restAfterHost.slice(second + 1);
  const third = restAfterPort.indexOf(':');
  if (third < 0) return null;
  const userRaw = restAfterPort.slice(0, third);
  const passRaw = restAfterPort.slice(third + 1);
  const host = normalizeProxyHost(hostRaw);
  const port = normalizeProxyPort(portRaw);
  const credentials = parsePastedCredentials(userRaw, passRaw);
  return makePasteResult(host, port, credentials, 'host-port-credentials');
}

// Parse a pasted node address for the fixed-node draft form.
//
// Accepted forms:
// - complete HTTP/HTTPS/SOCKS5 URLs via the same parseProxyNode path used on save;
// - bare host / host:port (IPv6 literal or [IPv6]:port);
// - provider-style host:port:user:pass (IPv4/domain host; IPv6 host must be bracketed);
// - provider-style user:pass@host:port (host:port required; IPv6 bracketed).
// Bare forms never guess a protocol and never fall back to direct. Credentials
// present in the pasted text are returned as draft credentials; a host-only bare
// address carries none. Error messages never echo the pasted address or secrets.
export function parseProxyNodePaste(input) {
  const raw = String(input ?? '');
  if (!raw.trim()) throw new Error('请粘贴节点地址，例如 http://user:pass@host:port、用户名:密码@主机:端口 或 主机:端口:用户名:密码。');
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new Error('节点地址不能包含控制字符，请检查后重试。');
  if (/\s/.test(raw)) throw new Error('节点地址不能包含空白字符，请检查后重试。');
  if (raw.length > 4096) throw new Error('节点地址过长，请检查后重试。');
  if (raw.includes('://')) {
    const parsed = parseProxyNode(raw);
    const credentials = parsed.credentials;
    return {
      kind: 'url',
      complete: true,
      node: parsed.node,
      credentials,
      fields: {
        protocol: parsed.node.protocol,
        host: parsed.node.host,
        port: String(parsed.node.port),
        username: credentials ? credentials.username : '',
        password: credentials ? credentials.password : '',
      },
      hasCredentials: Boolean(credentials),
      missing: [],
    };
  }
  if (/[/?#]/.test(raw)) throw pasteUnrecognizedError();
  if (raw.startsWith('[')) return parseBracketedBareAddress(raw);
  if (raw.includes('@')) {
    let userinfoResult = null;
    let userinfoError = null;
    let hostPortResult = null;
    let hostPortError = null;
    try {
      userinfoResult = parseUserinfoCandidate(raw);
    } catch (error) {
      userinfoError = error;
    }
    try {
      hostPortResult = parseHostPortCredentialsCandidate(raw);
    } catch (error) {
      hostPortError = error;
    }
    if (userinfoResult && hostPortResult) throw pasteAmbiguousError();
    if (userinfoResult) return userinfoResult;
    if (hostPortResult) return hostPortResult;
    if (userinfoError) throw userinfoError;
    if (hostPortError) throw hostPortError;
    throw pasteUnrecognizedError();
  }
  if (isIP(raw) === 6) return makePasteResult(normalizeProxyHost(raw), null, null, 'ipv6-host-only');
  const colons = (raw.match(/:/g) || []).length;
  if (colons === 0) return makePasteResult(normalizeProxyHost(raw), null, null, 'host-only');
  if (colons === 1) {
    const idx = raw.indexOf(':');
    const hostRaw = raw.slice(0, idx);
    const portRaw = raw.slice(idx + 1);
    if (!portRaw) throw new Error('节点地址缺少端口：请填写 1–65535 的端口。');
    const host = normalizeProxyHost(hostRaw);
    const port = normalizeProxyPort(portRaw);
    return makePasteResult(host, port, null, 'host-port');
  }
  if (looksLikeIpv6Attempt(raw)) throw pasteIpv6Error();
  const result = parseHostPortCredentialsCandidate(raw);
  if (result) return result;
  throw pasteUnrecognizedError();
}

// Whether two proxy node descriptors identify the exact same protocol, host and
// port after normalization. Credentials/flags are intentionally ignored.
export function sameProxyNode(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    const left = parseProxyNode({ protocol: a.protocol ?? a.scheme, host: a.host, port: a.port });
    const right = parseProxyNode({ protocol: b.protocol ?? b.scheme, host: b.host, port: b.port });
    return left.node.protocol === right.node.protocol
      && left.node.host === right.node.host
      && left.node.port === right.node.port;
  } catch {
    return false;
  }
}

export function formatProxyHost(host) {
  return isIP(host) === 6 ? `[${host}]` : host;
}

export function formatNodeAddress(node) {
  if (!node) return '';
  if (node.protocol === AUTO_PROXY_PROTOCOL) {
    return `自动（按延迟选协议） ${formatProxyHost(node.host)}:${node.port}`;
  }
  return `${node.protocol}://${formatProxyHost(node.host)}:${node.port}`;
}

export function normalizeStoredNetwork(raw) {
  if (raw === undefined || raw === null) return { mode: 'default', node: null };
  if (typeof raw === 'string') {
    if (raw === 'default' || raw === 'direct' || raw === 'fixed') {
      return raw === 'fixed' ? { mode: 'fixed', node: null, broken: true } : { mode: raw, node: null };
    }
    return { mode: 'default', node: null };
  }
  if (typeof raw !== 'object') return { mode: 'default', node: null };
  const mode = NETWORK_MODES.includes(raw.mode) ? raw.mode : 'default';
  if (mode !== 'fixed') return { mode, node: null };
  const node = raw.node;
  if (!node || typeof node !== 'object') return { mode: 'fixed', node: null, broken: true };
  try {
    const protocol = normalizeProxyProtocol(node.protocol);
    const host = normalizeProxyHost(node.host);
    const port = normalizeProxyPort(node.port);
    return {
      mode: 'fixed',
      node: { protocol, host, port, hasAuth: Boolean(node.hasAuth) },
    };
  } catch {
    return { mode: 'fixed', node: null, broken: true };
  }
}

export function buildSessionProxyConfig(network, credentials = null) {
  const normalized = normalizeStoredNetwork(network);
  if (normalized.mode === 'default') return { mode: 'system' };
  if (normalized.mode === 'direct') return { mode: 'direct' };
  if (!normalized.node) {
    throw new Error('固定节点配置无效或缺失，已阻止打开窗口（不会改用直连）。请在账号管理 →「节点与浏览器环境」重新填写固定节点，或明确切换为默认/直连。');
  }
  const node = normalized.node;
  if (node.protocol === AUTO_PROXY_PROTOCOL) {
    throw new Error('固定节点协议为「自动」，需要先检测出实际可用的最快协议后再应用（不会改用直连）。');
  }
  const config = {
    mode: 'fixed_servers',
    proxyRules: `${node.protocol}://${formatProxyHost(node.host)}:${node.port}`,
    // Chromium implicitly bypasses loopback destinations. The legacy proxy
    // bridge did not bypass anything, so make the fixed-node route explicit.
    proxyBypassRules: '<-loopback>',
  };
  // Credentials are intentionally NOT embedded in proxyRules. Electron/Chromium
  // supplies them through the app 'login' event so they stay out of persisted
  // proxy strings and diagnostics. This argument is validated for consistency.
  if (node.hasAuth && credentials) {
    if (!credentials.username) throw new Error('固定节点认证信息无效：缺少用户名，请在「节点与浏览器环境」重新填写。');
  }
  return config;
}

export function resolveEffectiveSettings(patch, existing, options) {
  const { accountId, providerId = 'muse', hasStoredSecret = false } = options || {};
  const current = existing || {};
  const rawPatch = patch && typeof patch === 'object' ? patch : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(rawPatch, key);

  const timezone = has('timezone') ? normalizeTimezone(rawPatch.timezone) : (tryNormalizeTimezone(current.timezone) ?? null);

  const currentNetwork = normalizeStoredNetwork(current.network);
  let network = currentNetwork;
  let secretAction = { type: 'none' };
  if (has('network')) {
    const rawNetwork = rawPatch.network;
    if (!rawNetwork || typeof rawNetwork !== 'object') throw new Error('节点设置无效。');
    const mode = rawNetwork.mode;
    if (!NETWORK_MODES.includes(mode)) throw new Error('节点方式无效：请选择「默认」「直连」或「固定节点」。');
    if (mode === 'default' || mode === 'direct') {
      network = { mode, node: null };
      if (hasStoredSecret) secretAction = { type: 'clear' };
    } else {
      const rawNode = rawNetwork.node;
      const clearCredentials = rawNetwork.clearCredentials === true || rawNode?.clearCredentials === true;
      let parsed = null;
      let keepExistingNode = false;
      if (typeof rawNode === 'string' && rawNode.trim()) {
        parsed = parseProxyNode(rawNode);
      } else if (rawNode && typeof rawNode === 'object') {
        const hasFields = ['protocol', 'scheme', 'host', 'port'].some((key) => rawNode[key] !== undefined && rawNode[key] !== null && String(rawNode[key]).trim() !== '');
        if (hasFields) parsed = parseProxyNode(rawNode);
        else if (currentNetwork.mode === 'fixed' && currentNetwork.node) keepExistingNode = true;
      } else if (rawNode === undefined || rawNode === null) {
        keepExistingNode = true;
      } else if (typeof rawNode === 'string') {
        // Empty node string: keep an existing fixed node when editing, otherwise invalid.
        keepExistingNode = true;
      }
      if (!parsed) {
        if (!keepExistingNode || currentNetwork.mode !== 'fixed' || !currentNetwork.node) {
          throw new Error('固定节点配置缺失：请填写协议、主机和端口（或先明确切换为默认/直连）。');
        }
        const keepAuth = currentNetwork.node.hasAuth && !clearCredentials;
        if (keepAuth && !hasStoredSecret) {
          throw new Error('该账号原固定节点的认证信息缺失：请重新填写代理用户名/密码，或勾选「清除认证」。');
        }
        network = {
          mode: 'fixed',
          node: { ...currentNetwork.node, hasAuth: keepAuth },
        };
        if (clearCredentials && hasStoredSecret) secretAction = { type: 'clear' };
      } else {
        const inputCredentials = parsed.credentials;
        const existingAuth = currentNetwork.mode === 'fixed' && currentNetwork.node?.hasAuth && hasStoredSecret;
        const previousRequiresAuth = currentNetwork.mode === 'fixed' && Boolean(currentNetwork.node?.hasAuth);
        let hasAuth = false;
        if (clearCredentials) {
          if (inputCredentials) throw new Error('不能同时填写新的代理认证并勾选清除认证。');
          hasAuth = false;
          if (hasStoredSecret) secretAction = { type: 'clear' };
        } else if (inputCredentials) {
          hasAuth = true;
          secretAction = { type: 'set', credentials: inputCredentials };
        } else if (existingAuth) {
          // Saved credentials are bound to the saved node's protocol/host/port.
          // Never silently carry them over when the node changes.
          if (!sameProxyNode(parsed.node, currentNetwork.node)) {
            throw new Error('固定节点已变更，已保存的代理认证不会自动沿用到新节点。请填写新节点的代理用户名/密码，或勾选「清除已保存的代理认证」后再保存（旧认证不会发送到新节点）。');
          }
          hasAuth = true;
        } else if (previousRequiresAuth || (rawNode && typeof rawNode === 'object' && rawNode.hasAuth)) {
          // Caller claims auth exists but the vault does not have it.
          throw new Error('该账号原固定节点的认证信息缺失：请重新填写代理用户名/密码，或勾选「清除认证」。');
        } else {
          hasAuth = false;
        }
        network = {
          mode: 'fixed',
          node: { protocol: parsed.node.protocol, host: parsed.node.host, port: parsed.node.port, hasAuth },
        };
      }
      // If mode fixed and the input had blank node on an account with old mode
      // default, the branch above throws before reaching here.
      if (network.mode === 'fixed' && !network.node) {
        throw new Error('固定节点配置缺失：请填写协议、主机和端口。');
      }
    }
  }

  const browserExisting = current.browser && typeof current.browser === 'object' ? current.browser : null;
  const browserInput = has('browser') ? rawPatch.browser : {};
  const browser = normalizeBrowserConfig(browserInput, {
    accountId,
    providerId,
    timezone,
    existing: browserExisting,
  });

  return {
    settings: { network, timezone, browser },
    secretAction,
  };
}

export function defaultAccountSettings(accountId, providerId = 'muse') {
  return {
    network: { mode: 'default', node: null },
    timezone: null,
    browser: normalizeStoredBrowser(null, { accountId, providerId, timezone: null }),
    settingsRevision: 0,
  };
}

export function stripElectronUserAgent(raw) {
  return String(raw ?? '')
    .replace(/\sElectron\/[\d.]+/g, '')
    .replace(/\smuse-creative-campus\/[\d.]+/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildAcceptLanguages(locale) {
  let canonical;
  try {
    canonical = normalizeLocale(locale);
  } catch {
    canonical = 'en-US';
  }
  const parts = [canonical];
  const base = canonical.split('-')[0];
  if (base && base !== canonical) parts.push(`${base};q=0.9`);
  if (!parts.some((part) => part.startsWith('en-US'))) parts.push('en-US;q=0.8');
  if (base !== 'en') parts.push('en;q=0.7');
  return parts.join(',');
}

export function buildCloudEnvironment(account, baseUserAgent, cloudUrl = CLOUD_URL_DEFAULT) {
  return {
    timezone: account.timezone || null,
    locale: account.browser?.locale || 'en-US',
    screen: {
      width: account.browser?.screen?.width || 1920,
      height: account.browser?.screen?.height || 1080,
      availHeight: account.browser?.screen?.availHeight || 1040,
      colorDepth: 24,
    },
    hardwareConcurrency: account.browser?.hardwareConcurrency || 8,
    deviceMemory: account.browser?.deviceMemory || 8,
    userAgent: stripElectronUserAgent(baseUserAgent),
    cloudUrl,
  };
}

export function resolveCloudUrl(raw) {
  const text = String(raw ?? '').trim() || CLOUD_URL_DEFAULT;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('云端窗口地址无效。');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('云端窗口地址只支持无凭据的 HTTP/HTTPS 地址。');
  }
  return url.toString();
}

export function sanitizeErrorText(raw, secrets = []) {
  let text = String(raw ?? '');
  for (const secret of secrets) {
    if (!secret) continue;
    const value = String(secret);
    if (!value) continue;
    text = text.split(value).join('***');
    try {
      const encoded = encodeURIComponent(value);
      if (encoded !== value) text = text.split(encoded).join('***');
    } catch { /* ignore */ }
  }
  text = text.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g, '$1***@');
  text = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > 400) text = `${text.slice(0, 397)}...`;
  return text || '未知错误';
}

export function buildLoadErrorMessage({ code, description, network, node }) {
  const desc = String(description || `错误 ${code ?? ''}`).replace(/^ERR_/, '');
  const fixed = network?.mode === 'fixed';
  if (fixed) {
    const nodeLabel = node ? formatNodeAddress(node) : '固定节点';
    return `无法通过固定节点 ${nodeLabel} 加载页面（${desc}）。固定节点不可用时不会改用直连。请到账号管理 →「节点与浏览器环境」检查节点地址、端口与认证，或明确切换为默认/直连后重试。`;
  }
  const hints = {
    CONNECTION_REFUSED: '目标服务器拒绝连接',
    NAME_NOT_RESOLVED: '域名无法解析',
    INTERNET_DISCONNECTED: '本机网络未连接',
    CONNECTION_TIMED_OUT: '连接超时',
    PROXY_CONNECTION_FAILED: '系统代理连接失败',
    TUNNEL_CONNECTION_FAILED: '代理隧道连接失败',
  };
  const hint = hints[desc] || '网络请求失败';
  return `页面加载失败：${hint}（${desc}）。请检查本机网络/系统代理后重试；如使用固定节点请到「节点与浏览器环境」检查节点。`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function buildAccountErrorPage({ alias, error, network, node }) {
  const fixed = network?.mode === 'fixed';
  const nodeLabel = node ? formatNodeAddress(node) : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>Muse 连接失败</title><style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1720;color:#e6edf5;font:14px/1.65 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;padding:24px;box-sizing:border-box}
    .card{max-width:680px;width:100%;background:#131e29;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:22px 24px}
    h1{margin:0 0 8px;font-size:18px;color:#fff}
    .alias{color:#9fb4c8;font-size:13px;margin-bottom:14px}
    .reason{background:#0b131b;border:1px solid rgba(255,255,255,.08);border-radius:8px;padding:12px 14px;color:#ffd0d0;word-break:break-word;white-space:pre-wrap}
    .hint{margin-top:14px;color:#9fb4c8;font-size:13px}
    code{color:#a9c3d8}
    ul{margin:8px 0 0 18px;padding:0}
  </style></head><body><div class="card">
    <h1>无法打开 Muse 账号窗口</h1>
    <div class="alias">账号：${escapeHtml(alias)}</div>
    <div class="reason">${escapeHtml(error)}</div>
    <div class="hint">
      ${fixed
        ? `固定节点：<code>${escapeHtml(nodeLabel)}</code>（已阻止直连回退）。`
        : '当前网络方式：默认/直连。'}
      <ul>
        <li>打开桌面端「账号管理」→ 该账号卡片「节点与浏览器环境」修改节点/认证或切换网络方式。</li>
        <li>保存后关闭本窗口，再从账号管理、园区对话或同账号弹窗重新打开；新配置将在下次打开生效。</li>
      </ul>
    </div>
  </div></body></html>`;
}
