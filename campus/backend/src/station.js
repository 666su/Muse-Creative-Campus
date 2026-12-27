/**
 * Read-only client for the shared account-station status endpoint.
 *
 * SSRF guard: the upstream URL comes ONLY from configuration
 * (ACCOUNT_STATION_URL / createServer({ accountStationUrl })). No request
 * header, query parameter or body can influence which URL is fetched.
 * Redirects are not followed; the response is size-capped and sanitized down
 * to the public status shape: { available, generatedAt, services }.
 */

const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_SERVICES = 50;
const MAX_STATIONS = 200;
const SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const UNAVAILABLE = Object.freeze({ available: false });

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clip(text, max) {
  return text.length > max ? text.slice(0, max) : text;
}

/**
 * Validate and normalize the configured base URL. Returns null for empty
 * input; throws for anything that is not a plain http(s) base URL.
 */
export function normalizeStationBaseUrl(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'string') throw new Error('ACCOUNT_STATION_URL must be a string');
  const raw = input.trim();
  if (raw === '') return null;
  if (raw.length > 2048) throw new Error('ACCOUNT_STATION_URL is too long');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('ACCOUNT_STATION_URL must be a valid http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('ACCOUNT_STATION_URL must use http or https');
  }
  if (url.username || url.password) throw new Error('ACCOUNT_STATION_URL must not contain credentials');
  if (url.search || url.hash) throw new Error('ACCOUNT_STATION_URL must not contain a query string or fragment');
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/**
 * Reduce the account-station /api/status payload to the fields the campus
 * needs. Everything else (IPs, secrets, account labels, tokens, extra fields)
 * is dropped. Returns null when the payload is not shaped like a status.
 */
export function sanitizeStationStatus(raw) {
  if (!isPlainObject(raw) || !isPlainObject(raw.services)) return null;
  const services = {};
  let count = 0;
  for (const name of Object.keys(raw.services)) {
    if (count >= MAX_SERVICES) break;
    if (!SERVICE_NAME_RE.test(name)) continue;
    const svc = raw.services[name];
    if (!isPlainObject(svc)) continue;
    const queueLength = Number.isInteger(svc.queueLength) && svc.queueLength >= 0 ? svc.queueLength : 0;
    const stations = [];
    if (Array.isArray(svc.stations)) {
      for (const station of svc.stations.slice(0, MAX_STATIONS)) {
        if (!isPlainObject(station)) continue;
        if (typeof station.id !== 'string' || typeof station.state !== 'string') continue;
        stations.push({
          id: clip(station.id, 128),
          label: typeof station.label === 'string' ? clip(station.label, 128) : '',
          state: clip(station.state, 32),
        });
      }
    }
    services[name] = { queueLength, stations };
    count += 1;
  }
  return {
    available: true,
    generatedAt: typeof raw.generatedAt === 'string' ? clip(raw.generatedAt, 64) : null,
    services,
  };
}

async function readLimitedText(res, maxBytes) {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        return null;
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {object} opts
 * @param {string|null} [opts.baseUrl] configured account-station base URL
 * @param {number} [opts.timeoutMs] per-request timeout (default 1500)
 * @param {number} [opts.cacheMs] cache TTL in ms; 0 disables caching
 * @param {typeof fetch} [opts.fetchImpl] injectable fetch (tests)
 */
export function createStationClient({
  baseUrl = null,
  timeoutMs = 1500,
  cacheMs = 1500,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeStationBaseUrl(baseUrl);
  const target = base ? `${base}/api/status` : null;
  let cached = null; // { at, value }

  async function fetchStatus() {
    if (!target || typeof fetchImpl !== 'function') return UNAVAILABLE;
    try {
      const res = await fetchImpl(target, {
        method: 'GET',
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status !== 200) {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        return UNAVAILABLE;
      }
      const text = await readLimitedText(res, MAX_RESPONSE_BYTES);
      if (text === null) return UNAVAILABLE;
      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        return UNAVAILABLE;
      }
      return sanitizeStationStatus(raw) ?? UNAVAILABLE;
    } catch {
      // Timeout, connection refused, DNS failure, redirect, malformed URL...
      return UNAVAILABLE;
    }
  }

  async function getStatus() {
    const now = Date.now();
    if (cached && cacheMs > 0 && now - cached.at < cacheMs) return structuredClone(cached.value);
    const value = await fetchStatus();
    cached = { at: Date.now(), value };
    return structuredClone(value);
  }

  return { getStatus, target, enabled: Boolean(base) };
}
