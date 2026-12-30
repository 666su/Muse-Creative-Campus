import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * Resolve optional remote-authority mode for the desktop main process.
 *
 * When MUSE_CAMPUS_REMOTE_BACKEND_URL is set, the desktop does not start a
 * local campus backend or a second OfficeScheduler. Instead its loopback host
 * proxies the new `/api/campus/org/*` routes to the VPS and swaps the local
 * desktop operator token for the remote owner token in the main process.
 *
 * The remote owner token is read from MUSE_CAMPUS_REMOTE_OWNER_TOKEN or
 * MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE and is never logged or returned to the
 * renderer. Errors never include the token value.
 *
 * New saves store the endpoint and owner token together as one encrypted
 * `remote-campus.json` v2 record using Electron's OS-backed safeStorage
 * (DPAPI on Windows). The record is replaced atomically, so a failed save can
 * never pair a newly written endpoint with an older token. Values from the
 * legacy 0.3.2 `remote-campus.json` v1 + `remote-owner-token.txt` pair remain
 * readable without being modified; an explicitly configured launch migrates
 * them to v2. Once v2 exists, the legacy pair is never read again, including
 * when v2 is corrupt or cannot be decrypted.
 */
export const REMOTE_CAMPUS_CONFIG_FILE = 'remote-campus.json';
export const REMOTE_CAMPUS_TOKEN_FILE = 'remote-owner-token.txt';
export const REMOTE_CAMPUS_CONFIG_VERSION = 2;
const REMOTE_CAMPUS_PAYLOAD_KIND = 'muse-remote-campus';

function normalizeRemoteBackendUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('MUSE_CAMPUS_REMOTE_BACKEND_URL must be a valid URL');
  }
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname);
  if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback))) {
    throw new Error('MUSE_CAMPUS_REMOTE_BACKEND_URL must use HTTPS (or HTTP only for loopback)');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function defaultReadFile(file) {
  return fs.readFileSync(file, 'utf8');
}

function defaultWriteFile(file, text) {
  fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 });
}

function normalizeOwnerToken(raw) {
  return String(raw ?? '').trim();
}

function fileWriter(options = {}) {
  return {
    mkdirSync: options.mkdirSync || fs.mkdirSync,
    writeFile: options.writeFile || defaultWriteFile,
    renameSync: options.renameSync || fs.renameSync,
    unlinkSync: options.unlinkSync || fs.unlinkSync,
  };
}

function atomicWriteJson(file, data, options) {
  const { mkdirSync, writeFile, renameSync, unlinkSync } = fileWriter(options);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  try {
    writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup; the old file is untouched */ }
    throw error;
  }
}

async function safeStorageAvailable(backend) {
  if (!backend) return false;
  try {
    if (typeof backend.isAsyncEncryptionAvailable === 'function') {
      return Boolean(await backend.isAsyncEncryptionAvailable());
    }
    if (typeof backend.isEncryptionAvailable === 'function') {
      return Boolean(backend.isEncryptionAvailable());
    }
    return typeof backend.encryptStringAsync === 'function' || typeof backend.encryptString === 'function';
  } catch {
    return false;
  }
}

async function safeStorageEncrypt(backend, plainText) {
  if (typeof backend.encryptStringAsync === 'function') {
    return backend.encryptStringAsync(plainText);
  }
  if (typeof backend.encryptString === 'function') {
    return backend.encryptString(plainText);
  }
  throw new Error('系统安全存储缺少加密接口');
}

async function safeStorageDecrypt(backend, encrypted) {
  if (typeof backend.decryptStringAsync === 'function') {
    const result = await backend.decryptStringAsync(encrypted);
    if (typeof result === 'string') return { text: result, shouldReEncrypt: false };
    return {
      text: String(result?.result ?? ''),
      shouldReEncrypt: Boolean(result?.shouldReEncrypt),
    };
  }
  if (typeof backend.decryptString === 'function') {
    return { text: String(backend.decryptString(encrypted)), shouldReEncrypt: false };
  }
  throw new Error('系统安全存储缺少解密接口');
}

function encryptedBuffer(raw) {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  if (raw instanceof ArrayBuffer) return Buffer.from(new Uint8Array(raw));
  return null;
}

async function saveSecureConfig({ userDataDir, backendUrl, ownerToken, safeStorage, options }) {
  if (!(await safeStorageAvailable(safeStorage))) {
    return { state: 'storage-unavailable' };
  }
  let ciphertext = null;
  try {
    const plaintext = JSON.stringify({
      version: REMOTE_CAMPUS_CONFIG_VERSION,
      kind: REMOTE_CAMPUS_PAYLOAD_KIND,
      backendUrl,
      ownerToken,
    });
    ciphertext = encryptedBuffer(await safeStorageEncrypt(safeStorage, plaintext));
  } catch {
    ciphertext = null;
  }
  if (!ciphertext || ciphertext.length === 0) {
    return { state: 'storage-unavailable' };
  }
  const record = {
    version: REMOTE_CAMPUS_CONFIG_VERSION,
    protection: 'safeStorage',
    ciphertext: ciphertext.toString('base64'),
  };
  try {
    atomicWriteJson(path.join(userDataDir, REMOTE_CAMPUS_CONFIG_FILE), record, options);
  } catch {
    return { state: 'write-failed' };
  }
  return { state: 'saved' };
}

async function readSecureConfig(record, safeStorage) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if (record.version !== REMOTE_CAMPUS_CONFIG_VERSION) return null;
  if (record.protection !== 'safeStorage' || typeof record.ciphertext !== 'string' || !record.ciphertext) return null;
  if (!(await safeStorageAvailable(safeStorage))) return null;
  let encrypted;
  try {
    encrypted = Buffer.from(record.ciphertext, 'base64');
  } catch {
    return null;
  }
  if (!encrypted.length) return null;
  let decrypted;
  try {
    decrypted = await safeStorageDecrypt(safeStorage, encrypted);
  } catch {
    return null;
  }
  let payload;
  try {
    payload = JSON.parse(decrypted.text);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.version !== REMOTE_CAMPUS_CONFIG_VERSION || payload.kind !== REMOTE_CAMPUS_PAYLOAD_KIND) return null;
  if (typeof payload.backendUrl !== 'string' || typeof payload.ownerToken !== 'string') return null;
  let backendUrl;
  try {
    backendUrl = normalizeRemoteBackendUrl(payload.backendUrl.trim());
  } catch {
    return null;
  }
  const ownerToken = normalizeOwnerToken(payload.ownerToken);
  if (!ownerToken) return null;
  return { backendUrl, ownerToken, shouldReEncrypt: decrypted.shouldReEncrypt };
}

async function loadPersistedConfig({ userDataDir, readFile, safeStorage, options }) {
  let stored;
  try {
    stored = JSON.parse(readFile(path.join(userDataDir, REMOTE_CAMPUS_CONFIG_FILE)));
  } catch {
    return null;
  }

  if (stored?.version === REMOTE_CAMPUS_CONFIG_VERSION) {
    const secure = await readSecureConfig(stored, safeStorage);
    if (!secure) return null;
    if (secure.shouldReEncrypt && options.persist !== false) {
      try {
        await saveSecureConfig({
          userDataDir,
          backendUrl: secure.backendUrl,
          ownerToken: secure.ownerToken,
          safeStorage,
          options,
        });
      } catch { /* best effort; the readable configuration stays active */ }
    }
    return {
      backendUrl: secure.backendUrl,
      backendOrigin: new URL(secure.backendUrl).origin,
      ownerToken: secure.ownerToken,
      persistence: 'loaded',
    };
  }

  if (stored?.version !== 1) return null;
  try {
    if (typeof stored.backendUrl !== 'string' || !stored.backendUrl.trim()) return null;
    const backendUrl = normalizeRemoteBackendUrl(stored.backendUrl.trim());
    const ownerToken = normalizeOwnerToken(readFile(path.join(userDataDir, REMOTE_CAMPUS_TOKEN_FILE)));
    if (!ownerToken) return null;
    return {
      backendUrl,
      backendOrigin: new URL(backendUrl).origin,
      ownerToken,
      persistence: 'legacy-v1',
    };
  } catch {
    // Missing, unreadable or invalid saved configuration falls back to local mode.
    return null;
  }
}

export async function resolveRemoteCampusConfig(
  env = process.env,
  readFile = defaultReadFile,
  options = {},
) {
  const { userDataDir = '' } = options;
  const read = typeof options.readFile === 'function' ? options.readFile : readFile;
  const sourceEnv = env && typeof env === 'object' ? env : {};
  const rawUrl = String(sourceEnv.MUSE_CAMPUS_REMOTE_BACKEND_URL || '').trim();

  if (rawUrl) {
    const backendUrl = normalizeRemoteBackendUrl(rawUrl);
    const tokenFile = String(sourceEnv.MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE || '').trim();
    let ownerToken = normalizeOwnerToken(sourceEnv.MUSE_CAMPUS_REMOTE_OWNER_TOKEN);
    if (!ownerToken && tokenFile) {
      try {
        ownerToken = normalizeOwnerToken(read(tokenFile));
      } catch {
        throw new Error('cannot read MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE');
      }
    }
    if (!ownerToken) {
      throw new Error('MUSE_CAMPUS_REMOTE_OWNER_TOKEN or MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE is required for remote campus mode');
    }
    let persistence = 'skipped';
    if (userDataDir && options.persist !== false) {
      const saved = await saveSecureConfig({
        userDataDir,
        backendUrl,
        ownerToken,
        safeStorage: options.safeStorage,
        options,
      });
      persistence = saved.state;
    }
    const parsed = new URL(backendUrl);
    return {
      backendUrl,
      backendOrigin: parsed.origin,
      ownerToken,
      persistence,
    };
  }

  if (!userDataDir) return null;
  return loadPersistedConfig({
    userDataDir,
    readFile: read,
    safeStorage: options.safeStorage,
    options,
  });
}
