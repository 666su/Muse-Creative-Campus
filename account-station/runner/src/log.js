/**
 * Sanitized structured logger for the station runner.
 *
 * Every string that reaches a log line passes through a redactor that removes:
 *   - known secret values (station token, upstream proxy credentials, raw proxy URL),
 *   - URL userinfo (`scheme://user:pass@host` -> `scheme://[redacted]@host`),
 *   - Bearer / Basic credential values,
 *   - `Proxy-Authorization` header values.
 *
 * Metadata keys that look like credentials are dropped before serialization.
 * A final redaction pass runs over the complete serialized line so a secret
 * embedded inside a message or an error string cannot slip through.
 */

const SECRET_KEY_RE = /(token|secret|password|passwd|authorization|credential|cookie)/i;
const MAX_STRING = 600;
const MAX_DEPTH = 6;

export const REDACTED = '[redacted]';

/**
 * Build a redaction function bound to a set of known secret values.
 * Values shorter than 3 characters are ignored to avoid mangling unrelated
 * log text; tokens and proxy passwords are expected to be longer.
 */
export function createRedactor({ secrets = [] } = {}) {
  const known = [...new Set(secrets.filter((s) => typeof s === 'string' && s.length >= 3))].sort(
    (a, b) => b.length - a.length,
  );

  return function redact(value) {
    let text = typeof value === 'string' ? value : String(value ?? '');
    for (const secret of known) {
      if (text.includes(secret)) text = text.split(secret).join(REDACTED);
    }
    // URL userinfo, e.g. http://user:pass@host:port
    text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@"']+)@/gi, `$1${REDACTED}@`);
    // Authorization header values.
    text = text.replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`);
    text = text.replace(/\b(Basic)\s+[A-Za-z0-9+/=]+/gi, `$1 ${REDACTED}`);
    text = text.replace(/(proxy-authorization\s*[:=]\s*)\S+/gi, `$1${REDACTED}`);
    return text;
  };
}

function sanitizeMeta(value, redact, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redact(value).slice(0, MAX_STRING);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      code: value.code ?? null,
      message: redact(value.message || '').slice(0, MAX_STRING),
    };
  }
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((entry) => sanitizeMeta(entry, redact, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = SECRET_KEY_RE.test(key) ? REDACTED : sanitizeMeta(entry, redact, depth + 1);
    }
    return out;
  }
  return undefined;
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Create a logger.
 *
 * @param {object} [options]
 * @param {'debug'|'info'|'warn'|'error'} [options.level]
 * @param {(level: string, line: string) => void} [options.sink] receives the fully
 *   redacted JSON line. Defaults to stdout/stderr.
 * @param {string[]} [options.secrets] known secret values to redact.
 */
export function createLogger({ level = 'info', sink, secrets = [] } = {}) {
  const redact = createRedactor({ secrets });
  const threshold = LEVELS[level] ?? LEVELS.info;
  const write =
    sink ??
    ((lvl, line) => {
      if (lvl === 'error') console.error(line);
      else if (lvl === 'warn') console.warn(line);
      else console.log(line);
    });

  function emit(lvl, event, meta) {
    if (LEVELS[lvl] < threshold) return;
    const safeMeta = meta && typeof meta === 'object' ? sanitizeMeta(meta, redact) : {};
    const record = {
      ts: new Date().toISOString(),
      level: lvl,
      event: redact(String(event)),
      ...safeMeta,
    };
    let line;
    try {
      line = redact(`[station-runner] ${JSON.stringify(record)}`);
    } catch {
      line = `[station-runner] {"level":"${lvl}","event":"log_serialization_failed"}`;
    }
    write(lvl, line);
  }

  return {
    level,
    redact,
    debug: (event, meta) => emit('debug', event, meta),
    info: (event, meta) => emit('info', event, meta),
    warn: (event, meta) => emit('warn', event, meta),
    error: (event, meta) => emit('error', event, meta),
  };
}

/**
 * Display a URL without credentials, query string or hash. Used for
 * `ipCheckUrl` in config summaries and logs: an operator-supplied IP-check
 * URL may contain an API key in its query string.
 */
export function sanitizeEndpointUrl(raw) {
  try {
    const url = new URL(String(raw));
    const port = url.port ? `:${url.port}` : '';
    return `${url.protocol}//${url.hostname}${port}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}
