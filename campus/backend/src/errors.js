/**
 * HttpError: an error that is safe to serialize to an API client.
 * `extra` holds non-sensitive structured details (currently only `field`).
 * `headers` holds extra response headers (e.g. WWW-Authenticate, Connection).
 */
export class HttpError extends Error {
  constructor(status, code, message, extra = null, headers = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.extra = extra;
    this.headers = headers;
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
