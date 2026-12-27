import { HttpError, isPlainObject } from './errors.js';

export const MUSES_ROLES = Object.freeze(['manager', 'employee']);
export const STATUS_STATES = Object.freeze(['working', 'thinking', 'waiting', 'idle', 'night', 'task_done']);
export const STATUS_SOURCES = Object.freeze(['native', 'mcc_bridge', 'manual', 'simulation']);

const CONTROL_ANY = /[\u0000-\u001f\u007f]/;
const CONTROL_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const MUSE_ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
const AVATAR_SEED_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const AVATAR_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ACTOR_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

/** Count user-visible characters as Unicode code points. */
export function charLength(value) {
  return Array.from(value).length;
}

function bad(field, message) {
  return new HttpError(400, 'validation_error', message, { field });
}

/**
 * Validate a required single-line string: trims, checks length in code points
 * and rejects control characters.
 */
export function requireString(value, field, { min = 1, max, pattern = null } = {}) {
  if (typeof value !== 'string') throw bad(field, `${field} must be a string`);
  const text = value.trim();
  if (charLength(text) < min) {
    throw bad(field, min <= 1 ? `${field} must not be empty` : `${field} must be at least ${min} characters`);
  }
  if (charLength(text) > max) throw bad(field, `${field} must be at most ${max} characters`);
  if (CONTROL_ANY.test(text)) throw bad(field, `${field} contains control characters`);
  if (pattern && !pattern.test(text)) throw bad(field, `${field} has an invalid format`);
  return text;
}

/** Validate a required multi-line text block (newlines/tabs allowed). */
export function requireText(value, field, { min = 1, max }) {
  if (typeof value !== 'string') throw bad(field, `${field} must be a string`);
  const text = value.trim();
  if (charLength(text) < min) throw bad(field, `${field} must not be empty`);
  if (charLength(text) > max) throw bad(field, `${field} must be at most ${max} characters`);
  if (CONTROL_TEXT.test(text)) throw bad(field, `${field} contains control characters`);
  return text;
}

export function validateMuseId(value) {
  return requireString(value, 'id', { min: 2, max: 48, pattern: MUSE_ID_RE });
}

export function validateDisplayName(value) {
  return requireString(value, 'displayName', { min: 1, max: 80 });
}

export function validateAlias(value) {
  if (typeof value !== 'string') throw bad('alias', 'alias must be a string');
  const text = value.trim();
  if (charLength(text) > 80) throw bad('alias', 'alias must be at most 80 characters');
  if (CONTROL_ANY.test(text)) throw bad('alias', 'alias contains control characters');
  return text;
}

export function validateRole(value) {
  if (typeof value !== 'string' || !MUSES_ROLES.includes(value)) {
    throw bad('role', `role must be one of: ${MUSES_ROLES.join(', ')}`);
  }
  return value;
}

export function validateAvatarSeed(value) {
  return requireString(value, 'avatarSeed', { min: 1, max: 80, pattern: AVATAR_SEED_RE });
}

export function validateAvatarColor(value) {
  if (typeof value !== 'string' || !AVATAR_COLOR_RE.test(value)) {
    throw bad('avatarColor', 'avatarColor must be a hex color like #5b8def');
  }
  return value.toLowerCase();
}

export function validateEnabled(value) {
  if (typeof value !== 'boolean') throw bad('enabled', 'enabled must be a boolean');
  return value;
}

export function validateState(value) {
  if (typeof value !== 'string' || !STATUS_STATES.includes(value)) {
    throw bad('state', `state must be one of: ${STATUS_STATES.join(', ')}`);
  }
  return value;
}

export function validateSource(value) {
  if (typeof value !== 'string' || !STATUS_SOURCES.includes(value)) {
    throw bad('source', `source must be one of: ${STATUS_SOURCES.join(', ')}`);
  }
  return value;
}

export function validateTaskTitle(value) {
  if (value === undefined || value === null) return '';
  return requireString(value, 'taskTitle', { min: 0, max: 200 });
}

export function validateTitle(value) {
  return requireString(value, 'title', { min: 1, max: 120 });
}

export function validatePostBody(value) {
  return requireText(value, 'body', { min: 1, max: 5000 });
}

export function validateCommentBody(value) {
  return requireText(value, 'body', { min: 1, max: 1000 });
}

export function validateAuthorName(value) {
  return requireString(value, 'authorName', { min: 1, max: 60 });
}

/**
 * Optional link: null/empty -> null; otherwise a credential-free http(s) URL.
 * Returns the normalized URL string.
 */
export function validateLink(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw bad('link', 'link must be a string');
  const raw = value.trim();
  if (raw === '') return null;
  if (charLength(raw) > 2048) throw bad('link', 'link must be at most 2048 characters');
  if (/[\u0000-\u0020\u007f]/.test(raw)) throw bad('link', 'link must be a valid http(s) URL');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw bad('link', 'link must be a valid http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw bad('link', 'link must use http or https');
  }
  if (url.username || url.password) throw bad('link', 'link must not contain credentials');
  if (charLength(url.href) > 2048) throw bad('link', 'link must be at most 2048 characters');
  return url.href;
}

export function validateActorKey(value) {
  if (typeof value !== 'string') throw bad('actorKey', 'actorKey must be a string');
  const text = value.trim();
  if (!ACTOR_KEY_RE.test(text)) {
    throw bad('actorKey', 'actorKey must be 1-80 characters of letters, digits, _ . : -');
  }
  return text;
}

export function validateHidden(value) {
  if (typeof value !== 'boolean') throw bad('hidden', 'hidden must be a boolean');
  return value;
}

/** Validate an optional boolean query/body flag. */
export function validateLimit(value, { def = 20, max = 50 } = {}) {
  if (value === undefined || value === null || value === '') return def;
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw bad('limit', `limit must be an integer between 1 and ${max}`);
    }
    return value;
  }
  if (typeof value !== 'string' || !/^\d{1,4}$/.test(value)) {
    throw bad('limit', `limit must be an integer between 1 and ${max}`);
  }
  const n = Number(value);
  if (n < 1 || n > max) throw bad('limit', `limit must be an integer between 1 and ${max}`);
  return n;
}

export function validateCursor(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 128 || CONTROL_ANY.test(value)) {
    throw bad('before', 'before must be a post id');
  }
  return value;
}

/** Resolve the body for an admin/muse write, enforcing author rules. */
export function resolveAuthor(body, auth, store) {
  if (auth.kind === 'muse') {
    if (body.authorMuseId !== undefined && body.authorMuseId !== null && body.authorMuseId !== '') {
      if (body.authorMuseId !== auth.id) {
        throw new HttpError(403, 'author_mismatch', 'A Muse token can only author content as its own Muse');
      }
    }
    const muse = store.getMuse(auth.id);
    if (!muse || !muse.enabled) {
      throw new HttpError(401, 'unauthorized', 'The Muse for this token is no longer available', null, {
        'WWW-Authenticate': 'Bearer',
      });
    }
    return { authorMuseId: muse.id, authorName: muse.displayName };
  }

  // Admin token: either reference an enabled Muse or provide a human/team display name.
  const rawMuseId = body.authorMuseId;
  if (rawMuseId !== undefined && rawMuseId !== null && rawMuseId !== '') {
    if (typeof rawMuseId !== 'string') throw bad('authorMuseId', 'authorMuseId must be a string');
    const muse = store.getMuse(rawMuseId.trim());
    if (!muse) throw bad('authorMuseId', 'authorMuseId does not reference an existing Muse');
    if (!muse.enabled) throw bad('authorMuseId', 'authorMuseId references a disabled Muse');
    const hasName = typeof body.authorName === 'string' && body.authorName.trim() !== '';
    return {
      authorMuseId: muse.id,
      authorName: hasName ? validateAuthorName(body.authorName) : muse.displayName,
    };
  }
  if (body.authorName === undefined || body.authorName === null) {
    throw bad('authorName', 'authorName is required when authorMuseId is not provided');
  }
  return { authorMuseId: null, authorName: validateAuthorName(body.authorName) };
}

export { isPlainObject };
