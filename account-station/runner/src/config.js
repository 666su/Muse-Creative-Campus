/**
 * Configuration loading and validation for the Muse account station runner.
 *
 * Sources, lowest to highest precedence:
 *   1. built-in defaults
 *   2. JSON config file (--config / MCC_RUNNER_CONFIG)
 *   3. environment variables (MCC_*)
 *   4. CLI flags (--station-id, --upstream-proxy-url, ...)
 *
 * Secrets (stationToken, upstream proxy credentials) are never echoed in error
 * messages or in the redacted config summary.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeEndpointUrl } from './log.js';

export const RUNNER_VERSION = '0.1.0';
export const DEFAULT_IP_CHECK_URL = 'https://api.ipify.org?format=json';
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
export const DEFAULT_SESSION_POLL_INTERVAL_MS = 3_000;
export const DEFAULT_LOCAL_RELAY_PORT = 0;
export const DEFAULT_REMOTE_DEBUGGING_PORT = 9222;
export const DEFAULT_BROWSER_START_TIMEOUT_MS = 15_000;
export const DEFAULT_BROWSER_STOP_TIMEOUT_MS = 5_000;
export const DEFAULT_VERIFY_TIMEOUT_MS = 10_000;
export const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;
/** Control-plane freshness window is 5 minutes; leave a full minute of margin. */
export const MAX_HEARTBEAT_INTERVAL_MS = 240_000;

export class ConfigError extends Error {
  constructor(message, field = null) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'config_error';
    this.field = field;
  }
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * Public IPv4 check mirroring the control plane's `expectedIp` rule. Rejects
 * loopback, RFC1918, CGNAT, link-local, multicast and reserved ranges;
 * documentation ranges (192.0.2/24, 198.51.100/24, 203.0.113/24) are accepted
 * so dummy station data works offline.
 */
export function isPublicIPv4(value) {
  if (typeof value !== 'string' || !IPV4_RE.test(value)) return false;
  const [a, b, c] = value.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127) return false;
  if (a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

/**
 * Parse a static upstream proxy URL. Only plain HTTP proxies
 * (`http://[user:pass@]host:port`) are supported in this prototype; HTTPS and
 * SOCKS proxies are rejected with an explicit "not supported yet" error.
 * Error messages never include the URL because it may contain credentials.
 */
export function parseUpstreamProxyUrl(raw) {
  const field = 'upstreamProxyUrl';
  if (typeof raw !== 'string') {
    throw new ConfigError('upstreamProxyUrl is required: a static HTTP proxy URL such as http://user:pass@host:port.', field);
  }
  const text = raw.trim();
  if (text.length === 0) {
    throw new ConfigError('upstreamProxyUrl is required: a static HTTP proxy URL such as http://user:pass@host:port.', field);
  }
  if (text.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(text)) {
    throw new ConfigError('upstreamProxyUrl must be at most 2048 characters without whitespace or control characters.', field);
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigError('upstreamProxyUrl is not a valid URL (value not echoed; it may contain credentials).', field);
  }
  if (url.protocol === 'https:') {
    throw new ConfigError(
      'upstreamProxyUrl: HTTPS proxies are not supported yet; use a static HTTP proxy (http://user:pass@host:port).',
      field,
    );
  }
  if (['socks5:', 'socks5h:', 'socks4:', 'socks4a:'].includes(url.protocol)) {
    throw new ConfigError(
      `upstreamProxyUrl: ${url.protocol.slice(0, -1).toUpperCase()} proxies are not supported yet; use a static HTTP proxy (http://user:pass@host:port).`,
      field,
    );
  }
  if (url.protocol !== 'http:') {
    throw new ConfigError('upstreamProxyUrl must use the http: scheme (static HTTP proxy).', field);
  }
  if (!url.hostname) {
    throw new ConfigError('upstreamProxyUrl must include a hostname.', field);
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new ConfigError('upstreamProxyUrl must not contain a path, query or fragment.', field);
  }
  const port = url.port ? Number(url.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('upstreamProxyUrl port must be between 1 and 65535.', field);
  }
  let username = '';
  let password = '';
  try {
    username = decodeURIComponent(url.username || '');
    password = decodeURIComponent(url.password || '');
  } catch {
    throw new ConfigError('upstreamProxyUrl contains invalid percent-encoding in credentials.', field);
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const hasAuth = Boolean(url.username || url.password);
  const authorization = hasAuth
    ? `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`
    : null;
  const display = `http://${hasAuth ? '[redacted]@' : ''}${url.hostname}:${port}`;
  return { protocol: 'http:', host, port, username, password, hasAuth, authorization, display };
}

function defaultProfileDir(stationId, env = process.env) {
  if (env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, 'Muse-Account-Station', 'runner', stationId, 'profile');
  }
  return path.join(os.homedir(), '.muse-account-station', 'runner', stationId, 'profile');
}

function parseIntInRange(value, field, { min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  let n;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    n = Number(value.trim());
  } else {
    throw new ConfigError(`${field} must be an integer between ${min} and ${max}.`, field);
  }
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new ConfigError(`${field} must be an integer between ${min} and ${max}.`, field);
  }
  return n;
}

function parseBoolean(value, field, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['1', 'true', 'yes', 'on'].includes(text)) return true;
    if (['0', 'false', 'no', 'off'].includes(text)) return false;
  }
  throw new ConfigError(`${field} must be a boolean (true/false).`, field);
}

function requireString(value, field, { max = 2048, secret = false } = {}) {
  if (typeof value !== 'string') {
    throw new ConfigError(`${field} is required and must be a string.`, field);
  }
  const text = value.trim();
  if (text.length === 0) throw new ConfigError(`${field} must not be empty.`, field);
  if (text.length > max) throw new ConfigError(`${field} must be at most ${max} characters.`, field);
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new ConfigError(`${field} must not contain control characters.`, field);
  }
  if (secret && /\s/.test(text)) {
    throw new ConfigError(`${field} must not contain whitespace.`, field);
  }
  return text;
}

function validateControlPlaneUrl(raw) {
  const field = 'controlPlaneUrl';
  const text = requireString(raw, field);
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigError('controlPlaneUrl is not a valid URL.', field);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('controlPlaneUrl must use http: or https:.', field);
  }
  if (url.username || url.password) {
    throw new ConfigError('controlPlaneUrl must not contain credentials.', field);
  }
  if (!url.hostname) throw new ConfigError('controlPlaneUrl must include a hostname.', field);
  if (url.search || url.hash) {
    throw new ConfigError('controlPlaneUrl must not contain a query string or fragment.', field);
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${pathname}`;
}

function validateIpCheckUrl(raw) {
  const field = 'ipCheckUrl';
  const text = requireString(raw, field);
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigError('ipCheckUrl is not a valid URL.', field);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('ipCheckUrl must use http: or https:.', field);
  }
  if (url.username || url.password) {
    throw new ConfigError('ipCheckUrl must not contain credentials in the URL.', field);
  }
  if (!url.hostname) throw new ConfigError('ipCheckUrl must include a hostname.', field);
  if (url.hash) throw new ConfigError('ipCheckUrl must not contain a fragment.', field);
  return url.href;
}

const PIN_BYPASS_PREFIXES = [
  '--proxy-server',
  '--proxy-pac-url',
  '--proxy-bypass-list',
  '--no-proxy-server',
  '--user-data-dir',
  '--remote-debugging-port',
  '--remote-debugging-address',
  '--remote-debugging-pipe',
  '--host-resolver-rules',
  '--disable-features',
  '--enable-features',
];

function validateExtraBrowserArgs(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new ConfigError('extraBrowserArgs must be an array of strings.', 'extraBrowserArgs');
  const out = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') {
      throw new ConfigError('extraBrowserArgs entries must be strings.', 'extraBrowserArgs');
    }
    const arg = entry.trim();
    if (arg.length === 0 || arg.length > 500 || /[\u0000-\u001f\u007f]/.test(arg)) {
      throw new ConfigError('extraBrowserArgs entries must be 1-500 characters without control characters.', 'extraBrowserArgs');
    }
    const lowered = arg.toLowerCase();
    if (PIN_BYPASS_PREFIXES.some((prefix) => lowered === prefix || lowered.startsWith(`${prefix}=`))) {
      throw new ConfigError(
        `extraBrowserArgs must not override pinned egress/profile/debugging flags (${prefixListPreview(lowered)}).`,
        'extraBrowserArgs',
      );
    }
    out.push(arg);
  }
  return out;
}

function prefixListPreview(arg) {
  const prefix = PIN_BYPASS_PREFIXES.find((p) => arg === p || arg.startsWith(`${p}=`));
  return prefix || arg;
}

/**
 * Validate and normalize a raw config object into the runner's runtime config.
 * @param {object} raw
 * @param {{ requireBrowser?: boolean, cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 */
export function normalizeConfig(raw, { requireBrowser = true, cwd = process.cwd(), env = process.env } = {}) {
  if (!isPlainObject(raw)) throw new ConfigError('config must be a JSON object.', 'config');

  const stationIdRaw = requireString(raw.stationId, 'stationId', { max: 128 });
  if (!/^stn_[A-Za-z0-9-]{1,120}$/.test(stationIdRaw)) {
    throw new ConfigError('stationId must look like stn_<id> (letters, digits, hyphens).', 'stationId');
  }
  const stationId = stationIdRaw;

  const stationToken = requireString(raw.stationToken, 'stationToken', { max: 512, secret: true });

  const controlPlaneUrl = validateControlPlaneUrl(raw.controlPlaneUrl);

  let browserPath = null;
  if (raw.browserPath !== undefined && raw.browserPath !== null && String(raw.browserPath).trim() !== '') {
    browserPath = requireString(raw.browserPath, 'browserPath', { max: 1024 });
  } else if (requireBrowser) {
    throw new ConfigError('browserPath is required (path to Chrome or Edge).', 'browserPath');
  }

  const profileDirRaw =
    raw.profileDir !== undefined && raw.profileDir !== null && String(raw.profileDir).trim() !== ''
      ? requireString(raw.profileDir, 'profileDir', { max: 1024 })
      : defaultProfileDir(stationId, env);
  const profileDir = path.resolve(cwd, profileDirRaw);
  if (profileDir === path.parse(profileDir).root) {
    throw new ConfigError('profileDir must not be a filesystem root.', 'profileDir');
  }

  const localRelayPort = parseIntInRange(raw.localRelayPort, 'localRelayPort', {
    min: 0,
    max: 65535,
    fallback: DEFAULT_LOCAL_RELAY_PORT,
  });
  const remoteDebuggingPort = parseIntInRange(raw.remoteDebuggingPort, 'remoteDebuggingPort', {
    min: 1,
    max: 65535,
    fallback: DEFAULT_REMOTE_DEBUGGING_PORT,
  });
  if (localRelayPort !== 0 && localRelayPort === remoteDebuggingPort) {
    throw new ConfigError('remoteDebuggingPort must differ from localRelayPort.', 'remoteDebuggingPort');
  }

  const upstreamProxyUrl = requireString(raw.upstreamProxyUrl, 'upstreamProxyUrl', { max: 2048 });
  const upstreamProxy = parseUpstreamProxyUrl(upstreamProxyUrl);

  const expectedIpRaw = requireString(raw.expectedIp, 'expectedIp', { max: 64 });
  if (!isPublicIPv4(expectedIpRaw)) {
    throw new ConfigError('expectedIp must be a public IPv4 address (private/loopback/reserved ranges are rejected).', 'expectedIp');
  }
  const expectedIp = expectedIpRaw;

  const ipCheckUrl =
    raw.ipCheckUrl === undefined || raw.ipCheckUrl === null || String(raw.ipCheckUrl).trim() === ''
      ? DEFAULT_IP_CHECK_URL
      : validateIpCheckUrl(raw.ipCheckUrl);

  const heartbeatIntervalMs = parseIntInRange(raw.heartbeatIntervalMs, 'heartbeatIntervalMs', {
    min: 10,
    max: MAX_HEARTBEAT_INTERVAL_MS,
    fallback: DEFAULT_HEARTBEAT_INTERVAL_MS,
  });
  const sessionPollIntervalMs = parseIntInRange(raw.sessionPollIntervalMs, 'sessionPollIntervalMs', {
    min: 10,
    max: 60_000,
    fallback: DEFAULT_SESSION_POLL_INTERVAL_MS,
  });

  const browserModeRaw = raw.browserMode === undefined || raw.browserMode === null ? 'on-demand' : String(raw.browserMode).trim();
  if (!['on-demand', 'always'].includes(browserModeRaw)) {
    throw new ConfigError('browserMode must be "on-demand" or "always".', 'browserMode');
  }
  const browserMode = browserModeRaw;

  const headless = parseBoolean(raw.headless, 'headless', false);

  const initialUrlRaw = raw.initialUrl === undefined || raw.initialUrl === null ? 'about:blank' : String(raw.initialUrl).trim();
  if (initialUrlRaw.length === 0 || initialUrlRaw.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(initialUrlRaw)) {
    throw new ConfigError('initialUrl must be 1-2048 characters without whitespace or control characters.', 'initialUrl');
  }
  const initialUrl = initialUrlRaw;

  const onReleaseProfileRaw =
    raw.onReleaseProfile === undefined || raw.onReleaseProfile === null ? 'retain' : String(raw.onReleaseProfile).trim();
  if (!['retain', 'wipe'].includes(onReleaseProfileRaw)) {
    throw new ConfigError('onReleaseProfile must be "retain" or "wipe".', 'onReleaseProfile');
  }
  const onReleaseProfile = onReleaseProfileRaw;

  const browserStartTimeoutMs = parseIntInRange(raw.browserStartTimeoutMs, 'browserStartTimeoutMs', {
    min: 100,
    max: 120_000,
    fallback: DEFAULT_BROWSER_START_TIMEOUT_MS,
  });
  const browserStopTimeoutMs = parseIntInRange(raw.browserStopTimeoutMs, 'browserStopTimeoutMs', {
    min: 100,
    max: 60_000,
    fallback: DEFAULT_BROWSER_STOP_TIMEOUT_MS,
  });
  const verifyTimeoutMs = parseIntInRange(raw.verifyTimeoutMs, 'verifyTimeoutMs', {
    min: 100,
    max: 60_000,
    fallback: DEFAULT_VERIFY_TIMEOUT_MS,
  });
  const requestTimeoutMs = parseIntInRange(raw.requestTimeoutMs, 'requestTimeoutMs', {
    min: 100,
    max: 60_000,
    fallback: DEFAULT_REQUEST_TIMEOUT_MS,
  });

  const logLevelRaw = raw.logLevel === undefined || raw.logLevel === null ? 'info' : String(raw.logLevel).trim();
  if (!['debug', 'info', 'warn', 'error'].includes(logLevelRaw)) {
    throw new ConfigError('logLevel must be debug, info, warn or error.', 'logLevel');
  }
  const logLevel = logLevelRaw;

  const extraBrowserArgs = validateExtraBrowserArgs(raw.extraBrowserArgs);

  const lockPath =
    raw.lockPath !== undefined && raw.lockPath !== null && String(raw.lockPath).trim() !== ''
      ? path.resolve(cwd, requireString(raw.lockPath, 'lockPath', { max: 1024 }))
      : `${profileDir}.lock`;
  const sessionDescriptorPath =
    raw.sessionDescriptorPath !== undefined && raw.sessionDescriptorPath !== null && String(raw.sessionDescriptorPath).trim() !== ''
      ? path.resolve(cwd, requireString(raw.sessionDescriptorPath, 'sessionDescriptorPath', { max: 1024 }))
      : path.join(path.dirname(profileDir), 'session.json');

  return {
    stationId,
    stationToken,
    controlPlaneUrl,
    browserPath,
    profileDir,
    localRelayPort,
    remoteDebuggingPort,
    upstreamProxyUrl,
    upstreamProxy,
    expectedIp,
    ipCheckUrl,
    heartbeatIntervalMs,
    sessionPollIntervalMs,
    browserMode,
    headless,
    initialUrl,
    onReleaseProfile,
    browserStartTimeoutMs,
    browserStopTimeoutMs,
    verifyTimeoutMs,
    requestTimeoutMs,
    logLevel,
    extraBrowserArgs,
    lockPath,
    sessionDescriptorPath,
  };
}

const ENV_MAP = {
  MCC_STATION_ID: 'stationId',
  MCC_STATION_TOKEN: 'stationToken',
  MCC_STATION_TOKEN_FILE: 'stationTokenFile',
  MCC_CONTROL_PLANE_URL: 'controlPlaneUrl',
  MCC_BROWSER_PATH: 'browserPath',
  MCC_PROFILE_DIR: 'profileDir',
  MCC_LOCAL_RELAY_PORT: 'localRelayPort',
  MCC_UPSTREAM_PROXY_URL: 'upstreamProxyUrl',
  MCC_EXPECTED_IP: 'expectedIp',
  MCC_IP_CHECK_URL: 'ipCheckUrl',
  MCC_HEARTBEAT_INTERVAL_MS: 'heartbeatIntervalMs',
  MCC_SESSION_POLL_INTERVAL_MS: 'sessionPollIntervalMs',
  MCC_REMOTE_DEBUGGING_PORT: 'remoteDebuggingPort',
  MCC_BROWSER_MODE: 'browserMode',
  MCC_HEADLESS: 'headless',
  MCC_INITIAL_URL: 'initialUrl',
  MCC_ON_RELEASE_PROFILE: 'onReleaseProfile',
  MCC_BROWSER_START_TIMEOUT_MS: 'browserStartTimeoutMs',
  MCC_BROWSER_STOP_TIMEOUT_MS: 'browserStopTimeoutMs',
  MCC_VERIFY_TIMEOUT_MS: 'verifyTimeoutMs',
  MCC_REQUEST_TIMEOUT_MS: 'requestTimeoutMs',
  MCC_LOG_LEVEL: 'logLevel',
  MCC_LOCK_PATH: 'lockPath',
  MCC_SESSION_DESCRIPTOR_PATH: 'sessionDescriptorPath',
};

export function envLayer(env = process.env) {
  const out = {};
  for (const [envKey, field] of Object.entries(ENV_MAP)) {
    const value = env[envKey];
    if (value !== undefined && value !== '') out[field] = value;
  }
  if (env.MCC_EXTRA_BROWSER_ARGS !== undefined && env.MCC_EXTRA_BROWSER_ARGS !== '') {
    try {
      out.extraBrowserArgs = JSON.parse(env.MCC_EXTRA_BROWSER_ARGS);
    } catch {
      throw new ConfigError('MCC_EXTRA_BROWSER_ARGS must be a JSON array of strings.', 'extraBrowserArgs');
    }
  }
  return out;
}

const CLI_FLAGS = {
  'station-id': 'stationId',
  'station-token': 'stationToken',
  'station-token-file': 'stationTokenFile',
  'control-plane-url': 'controlPlaneUrl',
  'browser-path': 'browserPath',
  'profile-dir': 'profileDir',
  'local-relay-port': 'localRelayPort',
  'upstream-proxy-url': 'upstreamProxyUrl',
  'expected-ip': 'expectedIp',
  'ip-check-url': 'ipCheckUrl',
  'heartbeat-interval-ms': 'heartbeatIntervalMs',
  'session-poll-interval-ms': 'sessionPollIntervalMs',
  'remote-debugging-port': 'remoteDebuggingPort',
  'browser-mode': 'browserMode',
  headless: 'headless',
  'initial-url': 'initialUrl',
  'on-release-profile': 'onReleaseProfile',
  'browser-start-timeout-ms': 'browserStartTimeoutMs',
  'browser-stop-timeout-ms': 'browserStopTimeoutMs',
  'verify-timeout-ms': 'verifyTimeoutMs',
  'request-timeout-ms': 'requestTimeoutMs',
  'log-level': 'logLevel',
  'lock-path': 'lockPath',
  'session-descriptor-path': 'sessionDescriptorPath',
};

const COMMANDS = new Set(['start', 'check-config', 'verify-ip', 'help']);

/**
 * Parse CLI arguments into `{ command, configPath, options }`.
 * Supported commands: start (default), check-config, verify-ip, help.
 */
export function parseCliArgs(argv = []) {
  const args = [...argv];
  const result = { command: 'start', configPath: null, options: {} };
  let i = 0;
  if (args.length > 0 && COMMANDS.has(args[0])) {
    result.command = args[0];
    i = 1;
  }
  for (; i < args.length; i++) {
    const token = args[i];
    if (token === '--help' || token === '-h') {
      result.command = 'help';
      continue;
    }
    if (token === '--version' || token === '-V') {
      result.command = 'version';
      continue;
    }
    if (!token.startsWith('--')) {
      throw new ConfigError(`unexpected positional argument: ${String(token).slice(0, 40)}`);
    }
    let name = token.slice(2);
    let value;
    let hasInline = false;
    const eq = name.indexOf('=');
    if (eq >= 0) {
      value = name.slice(eq + 1);
      name = name.slice(0, eq);
      hasInline = true;
    }
    if (name === 'no-headless') {
      result.options.headless = false;
      continue;
    }
    if (name === 'config') {
      if (!hasInline) {
        value = args[++i];
        if (value === undefined) throw new ConfigError('--config requires a path.');
      }
      result.configPath = value;
      continue;
    }
    const key = CLI_FLAGS[name];
    if (!key) throw new ConfigError(`unknown option: --${String(name).slice(0, 40)}`);
    if (name === 'headless') {
      if (!hasInline) {
        if (args[i + 1] !== undefined && !args[i + 1].startsWith('--')) value = args[++i];
        else value = 'true';
      }
      result.options.headless = parseBoolean(value, 'headless', true);
      continue;
    }
    if (!hasInline) {
      value = args[++i];
      if (value === undefined || value.startsWith('--')) {
        throw new ConfigError(`--${name} requires a value.`);
      }
    }
    result.options[key] = value;
  }
  return result;
}

/**
 * Load and validate configuration from JSON file, environment and CLI flags.
 * Returns `{ command, config, configPath }`; for help/version commands the
 * config is null.
 */
export function loadConfig({ argv = [], env = process.env, cwd = process.cwd(), requireBrowser = true } = {}) {
  const parsed = parseCliArgs(argv);
  if (parsed.command === 'help' || parsed.command === 'version') {
    return { command: parsed.command, config: null, configPath: null };
  }

  let fileConfig = {};
  let configPath = parsed.configPath;
  if (!configPath && typeof env.MCC_RUNNER_CONFIG === 'string' && env.MCC_RUNNER_CONFIG.trim() !== '') {
    configPath = env.MCC_RUNNER_CONFIG.trim();
  }
  if (configPath) {
    configPath = path.resolve(cwd, configPath);
    let text;
    try {
      text = fs.readFileSync(configPath, 'utf8');
    } catch (err) {
      throw new ConfigError(`config file could not be read (${err.code || 'read_error'}).`, 'config');
    }
    let parsedJson;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      throw new ConfigError('config file is not valid JSON.', 'config');
    }
    if (!isPlainObject(parsedJson)) {
      throw new ConfigError('config file must contain a JSON object.', 'config');
    }
    fileConfig = parsedJson;
  }

  const merged = { ...fileConfig, ...envLayer(env), ...parsed.options };

  if (merged.stationToken === undefined || merged.stationToken === null || merged.stationToken === '') {
    if (typeof merged.stationTokenFile === 'string' && merged.stationTokenFile.trim() !== '') {
      const tokenPath = path.resolve(cwd, merged.stationTokenFile.trim());
      let tokenText;
      try {
        tokenText = fs.readFileSync(tokenPath, 'utf8');
      } catch (err) {
        throw new ConfigError(`stationTokenFile could not be read (${err.code || 'read_error'}).`, 'stationTokenFile');
      }
      merged.stationToken = tokenText.trim();
      if (merged.stationToken.length === 0) {
        throw new ConfigError('stationTokenFile is empty.', 'stationTokenFile');
      }
    }
  }

  const config = normalizeConfig(merged, { requireBrowser, cwd, env });
  return { command: parsed.command, config, configPath };
}

/** Known secret values for the logger redactor. */
export function configSecrets(config) {
  if (!config) return [];
  return [
    config.stationToken,
    config.upstreamProxyUrl,
    config.upstreamProxy?.username,
    config.upstreamProxy?.password,
    config.upstreamProxy?.authorization,
  ].filter((value) => typeof value === 'string' && value.length >= 3);
}

/** Safe config summary for logs and `check-config` output. Never includes secrets. */
export function redactedConfig(config) {
  return {
    stationId: config.stationId,
    stationToken: config.stationToken ? '[redacted]' : null,
    controlPlaneUrl: config.controlPlaneUrl,
    browserPath: config.browserPath,
    profileDir: config.profileDir,
    localRelayPort: config.localRelayPort,
    remoteDebuggingPort: config.remoteDebuggingPort,
    upstreamProxyUrl: config.upstreamProxy?.display ?? '[redacted]',
    expectedIp: config.expectedIp,
    ipCheckUrl: sanitizeEndpointUrl(config.ipCheckUrl),
    heartbeatIntervalMs: config.heartbeatIntervalMs,
    sessionPollIntervalMs: config.sessionPollIntervalMs,
    browserMode: config.browserMode,
    headless: config.headless,
    initialUrl: config.initialUrl,
    onReleaseProfile: config.onReleaseProfile,
    browserStartTimeoutMs: config.browserStartTimeoutMs,
    browserStopTimeoutMs: config.browserStopTimeoutMs,
    verifyTimeoutMs: config.verifyTimeoutMs,
    requestTimeoutMs: config.requestTimeoutMs,
    logLevel: config.logLevel,
    extraBrowserArgs: config.extraBrowserArgs,
    lockPath: config.lockPath,
    sessionDescriptorPath: config.sessionDescriptorPath,
  };
}
