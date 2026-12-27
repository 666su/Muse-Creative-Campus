import { badRequest } from './errors.js';
import { isPublicIPv4, normalizeService } from './security.js';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function trimmedText(value, field, { min = 1, max = 100, code = `invalid_${field}` } = {}) {
  if (typeof value !== 'string') throw badRequest(code, `${field} must be a string.`);
  const text = value.trim();
  if (text.length < min || text.length > max) {
    throw badRequest(code, `${field} must be between ${min} and ${max} characters.`);
  }
  if (CONTROL_CHARS_RE.test(value)) {
    throw badRequest(code, `${field} must not contain control characters.`);
  }
  return text;
}

export function validateName(value) {
  return trimmedText(value, 'name', { max: 100, code: 'invalid_name' });
}

export function validateLabel(value) {
  return trimmedText(value, 'label', { max: 100, code: 'invalid_label' });
}

export function validateAccountLabel(value) {
  return trimmedText(value, 'accountLabel', { max: 200, code: 'invalid_account_label' });
}

export function validatePurpose(value) {
  return trimmedText(value, 'purpose', { max: 500, code: 'invalid_purpose' });
}

export function validateService(value) {
  const service = normalizeService(value);
  if (!service) {
    throw badRequest(
      'invalid_service',
      'service must match ^[a-z0-9][a-z0-9_-]{0,31}$ (for example google, microsoft, github).',
    );
  }
  return service;
}

export function validateExpectedIp(value) {
  if (typeof value !== 'string') throw badRequest('invalid_expected_ip', 'expectedIp must be a public IPv4 address.');
  const ip = value.trim();
  if (!isPublicIPv4(ip)) {
    throw badRequest('invalid_expected_ip', 'expectedIp must be a public IPv4 address (private/loopback/reserved ranges are rejected).');
  }
  return ip;
}

/**
 * A non-empty string is accepted here even if it is not a syntactically valid
 * address: the engine compares it to expectedIp and blocks the station on any
 * mismatch. That keeps a garbled heartbeat fail-closed instead of silently
 * leaving the station's previous verification in place.
 */
export function validateObservedIp(value) {
  if (typeof value !== 'string') throw badRequest('invalid_observed_ip', 'observedIp must be a string.');
  const observed = value.trim();
  if (observed.length < 1 || observed.length > 64) {
    throw badRequest('invalid_observed_ip', 'observedIp must be between 1 and 64 characters.');
  }
  return observed;
}

export function validateAgentVersion(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw badRequest('invalid_agent_version', 'agentVersion must be a string.');
  const version = value.trim();
  if (version.length === 0) return undefined;
  if (version.length > 100 || CONTROL_CHARS_RE.test(value)) {
    throw badRequest('invalid_agent_version', 'agentVersion must be at most 100 characters without control characters.');
  }
  return version;
}

/**
 * accountSecret may be a non-empty string (e.g. a password/cookie blob) or a
 * JSON object holding several credential fields. It is never echoed in errors
 * or responses; only an encrypted copy is stored.
 */
export function validateAccountSecret(value) {
  if (typeof value === 'string') {
    if (value.length === 0 || value.length > 4096 || value.trim().length === 0) {
      throw badRequest('invalid_account_secret', 'accountSecret must be a non-empty string of at most 4096 characters, or a JSON object.');
    }
    return value;
  }
  if (isPlainObject(value)) {
    let serialized;
    try {
      serialized = JSON.stringify(value);
    } catch {
      throw badRequest('invalid_account_secret', 'accountSecret object must be JSON-serializable.');
    }
    if (serialized.length > 8192) {
      throw badRequest('invalid_account_secret', 'accountSecret object is too large (maximum 8192 serialized characters).');
    }
    return value;
  }
  throw badRequest('invalid_account_secret', 'accountSecret must be a non-empty string or a JSON object.');
}

const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:', 'socks5h:', 'socks4:', 'socks4a:']);

/** Validate a static proxy endpoint URL. Error messages never include the URL (it may contain credentials). */
export function validateProxyUrl(value) {
  if (typeof value !== 'string') {
    throw badRequest('invalid_proxy_url', 'proxyUrl must be a proxy URL string.');
  }
  const text = value.trim();
  if (text.length === 0 || text.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(text)) {
    throw badRequest('invalid_proxy_url', 'proxyUrl must be a URL of at most 2048 characters without whitespace or control characters.');
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw badRequest('invalid_proxy_url', 'proxyUrl must be a valid http(s) or socks proxy URL.');
  }
  if (!PROXY_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    throw badRequest('invalid_proxy_url', 'proxyUrl must use http, https, socks5, socks5h, socks4, or socks4a and include a hostname.');
  }
  return text;
}

export function parseMemberCreate(body) {
  return { name: validateName(body.name) };
}

export function parseMemberPatch(body) {
  const patch = {};
  if ('name' in body) patch.name = validateName(body.name);
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') throw badRequest('invalid_enabled', 'enabled must be a boolean.');
    patch.enabled = body.enabled;
  }
  if (Object.keys(patch).length === 0) throw badRequest('empty_patch', 'Provide at least one of name or enabled.');
  return patch;
}

export function parseStationCreate(body) {
  if (!('expectedIp' in body)) throw badRequest('invalid_expected_ip', 'expectedIp is required.');
  return {
    label: validateLabel(body.label),
    service: validateService(body.service),
    accountLabel: body.accountLabel === undefined || body.accountLabel === null ? null : validateAccountLabel(body.accountLabel),
    expectedIp: validateExpectedIp(body.expectedIp),
    accountSecret: body.accountSecret === undefined || body.accountSecret === null ? null : validateAccountSecret(body.accountSecret),
    proxyUrl: body.proxyUrl === undefined || body.proxyUrl === null ? null : validateProxyUrl(body.proxyUrl),
  };
}

export function parseStationPatch(body) {
  const patch = {};
  if ('label' in body) patch.label = validateLabel(body.label);
  if ('accountLabel' in body) {
    patch.accountLabel = body.accountLabel === null ? null : validateAccountLabel(body.accountLabel);
  }
  if ('expectedIp' in body) patch.expectedIp = validateExpectedIp(body.expectedIp);
  if ('accountSecret' in body) {
    patch.accountSecret = body.accountSecret === null ? null : validateAccountSecret(body.accountSecret);
  }
  if ('proxyUrl' in body) patch.proxyUrl = body.proxyUrl === null ? null : validateProxyUrl(body.proxyUrl);
  const hasStatus = 'status' in body;
  const hasEnabled = 'enabled' in body;
  if (hasStatus && hasEnabled) {
    throw badRequest('invalid_status', 'Provide either status or enabled, not both.');
  }
  if (hasEnabled) {
    if (typeof body.enabled !== 'boolean') throw badRequest('invalid_enabled', 'enabled must be a boolean.');
    // Convenience alias handled by the engine: false -> disabled; true -> keep an
    // active station active, otherwise reset to unconfigured (fresh heartbeat needed).
    patch.enabled = body.enabled;
  }
  if (hasStatus) {
    if (body.status !== 'disabled' && body.status !== 'unconfigured') {
      throw badRequest(
        'invalid_status',
        'status may only be set by an administrator to "disabled" or "unconfigured" (reset/unblock). "active" is set only by a verified heartbeat.',
      );
    }
    patch.status = body.status;
  }
  if (Object.keys(patch).length === 0) {
    throw badRequest('empty_patch', 'Provide at least one of label, accountLabel, expectedIp, accountSecret, proxyUrl, status, enabled.');
  }
  return patch;
}

export function parseLeaseRequest(body, req) {
  const rawKey = req.headers['idempotency-key'];
  if (typeof rawKey !== 'string' || rawKey.trim().length === 0) {
    throw badRequest('idempotency_key_required', 'The Idempotency-Key header is required.');
  }
  const idempotencyKey = rawKey.trim();
  if (idempotencyKey.length > 200) {
    throw badRequest('invalid_idempotency_key', 'The Idempotency-Key header must be at most 200 characters.');
  }
  return {
    service: validateService(body.service),
    purpose: validatePurpose(body.purpose),
    idempotencyKey,
  };
}

export function parseHeartbeat(body) {
  return {
    observedIp: validateObservedIp(body.observedIp),
    agentVersion: validateAgentVersion(body.agentVersion),
  };
}
