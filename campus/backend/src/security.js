import crypto from 'node:crypto';

/** SHA-256 hex digest, used for Muse token hashes at rest. */
export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * Constant-time string comparison (hashing both sides hides the length too).
 */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Extract a bearer token from the Authorization header.
 * Returns null when the header is absent or malformed.
 */
export function extractBearer(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/** Generate a random opaque identifier such as `post_<16 hex>`. */
export function newId(prefix, bytes = 8) {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
}

/** Generate a raw per-Muse API token. Only the SHA-256 hash is stored. */
export function generateMuseToken() {
  return `mcc_muse_${crypto.randomBytes(24).toString('hex')}`;
}

/**
 * Sanitize a request path for minimal logging: no query string, no control
 * characters, bounded length. Tokens are never accepted in URLs anyway.
 */
export function sanitizePathForLog(pathname) {
  if (typeof pathname !== 'string') return '?';
  const cleaned = pathname.replace(/[^A-Za-z0-9/_\-.%]/g, '?');
  return cleaned.length > 200 ? `${cleaned.slice(0, 200)}...` : cleaned;
}
