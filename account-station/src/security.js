import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

/** Issue a high-entropy bearer token. The plaintext is returned to the caller exactly once. */
export function issueToken(prefix) {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}

export function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** Hash a bearer token for at-rest storage. Plaintext tokens are never persisted. */
export function hashToken(token) {
  return sha256Hex(token);
}

/** Constant-time comparison of two strings (hashing first keeps equal lengths). */
export function secureEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = Buffer.from(sha256Hex(a), 'hex');
  const hb = Buffer.from(sha256Hex(b), 'hex');
  return timingSafeEqual(ha, hb);
}

/** Extract a Bearer token from the Authorization header. Returns null when absent/malformed. */
export function bearerFromRequest(req) {
  const header = req.headers?.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1];
  return token.length > 0 && token.length <= 512 ? token : null;
}

/** Generate a prefixed resource id. UUIDs are unguessable enough for route identifiers. */
export function newId(prefix) {
  return `${prefix}_${randomUUID()}`;
}

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * Public IPv4 check used for expectedIp (and, for reference, observed IP values).
 * Rejects loopback, RFC1918 private, CGNAT, link-local, multicast, reserved and
 * unspecified ranges. Documentation ranges (192.0.2/24, 198.51.100/24, 203.0.113/24)
 * are intentionally accepted so tests can use dummy public-looking addresses offline.
 */
export function isPublicIPv4(value) {
  if (typeof value !== 'string' || !IPV4_RE.test(value)) return false;
  const [a, b, c] = value.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127) return false;
  if (a >= 224) return false; // multicast + reserved + broadcast
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 168) return false; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmarking
  return true;
}

const SERVICE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Normalize/validate a service name. Services are open-ended (google, microsoft, github, ...). */
export function normalizeService(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return SERVICE_RE.test(normalized) ? normalized : null;
}

/** Redact sensitive-looking keys and truncate long strings before audit persistence. */
const REDACT_KEY_RE = /(secret|token|password|passwd|authorization|proxy|credential|cookie)/i;

export function sanitizeForAudit(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= 5) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 25).map((entry) => sanitizeForAudit(entry, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = REDACT_KEY_RE.test(key) ? '[redacted]' : sanitizeForAudit(entry, depth + 1);
    }
    return out;
  }
  return null;
}
