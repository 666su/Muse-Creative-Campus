import os from 'node:os';
import path from 'node:path';
import { normalizeStationBaseUrl } from './station.js';

export const DEFAULT_PORT = 47961;
export const DEFAULT_HOST = '127.0.0.1';

const ORIGIN_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/]+$/;

/** Default runtime data directory, outside the repository. */
export function defaultDataDir(env = process.env) {
  if (process.platform === 'win32') {
    const base = typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim() !== ''
      ? env.LOCALAPPDATA
      : path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'Muse-Creative-Campus', 'campus-data');
  }
  return path.join(os.homedir(), '.muse-creative-campus', 'campus-data');
}

function parseInteger(value, fallback, { min, max, name }) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function normalizeOrigins(input) {
  if (input === undefined || input === null || input === '') return [];
  const parts = Array.isArray(input) ? input : String(input).split(',');
  const origins = [];
  for (const part of parts) {
    const origin = String(part).trim();
    if (origin === '') continue;
    if (origin.length > 200 || !ORIGIN_RE.test(origin)) {
      throw new Error('CAMPUS_ALLOWED_ORIGIN must be a comma-separated list of origins like https://app.example (no path)');
    }
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

/**
 * Resolve runtime configuration from explicit options and/or environment
 * variables. Explicit options win over env. Throws when the admin token is
 * missing/blank (fail closed) or a URL/origin is malformed.
 */
export function resolveConfig(options = {}) {
  const env = options.env ?? process.env;
  const pick = (envKey, optKey) => (Object.prototype.hasOwnProperty.call(options, optKey) ? options[optKey] : env[envKey]);

  const adminToken = pick('CAMPUS_ADMIN_TOKEN', 'adminToken');
  if (typeof adminToken !== 'string' || adminToken.trim() === '') {
    throw new Error('CAMPUS_ADMIN_TOKEN is required and must be non-empty; refusing to start');
  }

  const dataDirRaw = pick('CAMPUS_DATA_DIR', 'dataDir');
  const dataDir = typeof dataDirRaw === 'string' && dataDirRaw.trim() !== ''
    ? path.resolve(dataDirRaw)
    : defaultDataDir(env);

  const officeDbRaw = pick('CAMPUS_OFFICE_DB', 'officeDbPath');
  const officeDbPath = typeof officeDbRaw === 'string' && officeDbRaw.trim() !== ''
    ? path.resolve(officeDbRaw)
    : path.join(dataDir, 'office.sqlite3');

  const officeSourceRaw = pick('CAMPUS_ORG_SOURCE', 'officeSource');
  const officeSource = officeSourceRaw === undefined || officeSourceRaw === null || officeSourceRaw === ''
    ? 'unconfigured'
    : String(officeSourceRaw).trim();
  if (!['demo', 'real', 'unconfigured'].includes(officeSource)) {
    throw new Error('CAMPUS_ORG_SOURCE must be demo, real or unconfigured');
  }

  const stationUrlRaw = pick('ACCOUNT_STATION_URL', 'accountStationUrl');
  const accountStationUrl = stationUrlRaw === undefined || stationUrlRaw === null
    ? null
    : normalizeStationBaseUrl(String(stationUrlRaw));

  const stationTimeoutMs = parseInteger(pick('CAMPUS_STATION_TIMEOUT_MS', 'stationTimeoutMs'), 1500, {
    min: 50, max: 10000, name: 'CAMPUS_STATION_TIMEOUT_MS',
  });
  const stationCacheMs = parseInteger(pick('CAMPUS_STATION_CACHE_MS', 'stationCacheMs'), 1500, {
    min: 0, max: 60000, name: 'CAMPUS_STATION_CACHE_MS',
  });
  const allowedOrigins = normalizeOrigins(pick('CAMPUS_ALLOWED_ORIGIN', 'allowedOrigins'));
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const logRequests = options.logRequests !== undefined ? Boolean(options.logRequests) : env.CAMPUS_LOG_REQUESTS === '1';

  return {
    adminToken,
    dataDir,
    officeDbPath,
    officeSource,
    accountStationUrl,
    stationTimeoutMs,
    stationCacheMs,
    allowedOrigins,
    now,
    logRequests,
  };
}
