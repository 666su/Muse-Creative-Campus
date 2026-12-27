import os from 'node:os';
import path from 'node:path';

export const DEFAULT_PORT = 47820;
export const DEFAULT_SWEEP_INTERVAL_MS = 15_000;
export const DEFAULT_LEASE_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_LEASE_MAX_TTL_MS = 60 * 60 * 1000;
export const DEFAULT_IP_FRESH_MS = 5 * 60 * 1000;

/**
 * Parse a positive integer from an env string or an options number.
 * allowZero is only used for MAS_SWEEP_INTERVAL_MS (0 disables the timer).
 */
export function parsePositiveInt(value, fallback, { allowZero = false, name = 'value' } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const text = typeof value === 'number' ? String(value) : String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new Error(`${name} must be an integer (got a non-numeric value).`);
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n)) throw new Error(`${name} is out of range.`);
  if (allowZero ? n < 0 : n <= 0) {
    throw new Error(`${name} must be ${allowZero ? 'zero or greater' : 'greater than zero'}.`);
  }
  return n;
}

/**
 * Default data dir for the real app lives OUTSIDE the repository:
 *   %LOCALAPPDATA%\Muse-Creative-Campus\account-station  (Windows)
 *   ~/.muse-account-station              (fallback)
 * Tests and development must pass an explicit temp dataDir.
 */
export function defaultDataDir(env = process.env) {
  if (env.MAS_DATA_DIR) return path.resolve(env.MAS_DATA_DIR);
  if (env.LOCALAPPDATA) return path.join(env.LOCALAPPDATA, 'Muse-Creative-Campus', 'account-station');
  return path.join(os.homedir(), '.muse-account-station');
}

/** Read runtime configuration from environment variables (defaults are production-safe). */
export function envConfig(env = process.env) {
  const port = parsePositiveInt(env.PORT, DEFAULT_PORT, { name: 'PORT' });
  if (port > 65535) throw new Error('PORT must be between 1 and 65535.');
  return {
    port,
    host: '127.0.0.1',
    adminToken: typeof env.MAS_ADMIN_TOKEN === 'string' ? env.MAS_ADMIN_TOKEN : '',
    dataDir: defaultDataDir(env),
    sweepIntervalMs: parsePositiveInt(env.MAS_SWEEP_INTERVAL_MS, DEFAULT_SWEEP_INTERVAL_MS, {
      allowZero: true,
      name: 'MAS_SWEEP_INTERVAL_MS',
    }),
    leaseTtlMs: parsePositiveInt(env.MAS_LEASE_TTL_MS, DEFAULT_LEASE_TTL_MS, {
      name: 'MAS_LEASE_TTL_MS',
    }),
    leaseMaxTtlMs: parsePositiveInt(env.MAS_LEASE_MAX_TTL_MS, DEFAULT_LEASE_MAX_TTL_MS, {
      name: 'MAS_LEASE_MAX_TTL_MS',
    }),
    ipFreshMs: parsePositiveInt(env.MAS_IP_FRESH_MS, DEFAULT_IP_FRESH_MS, {
      name: 'MAS_IP_FRESH_MS',
    }),
    logRequests: env.MAS_LOG_REQUESTS === '1',
  };
}
