import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const KEY_BYTES = 32;
const IV_BYTES = 12;

/** AAD values bind ciphertext to its owning row, so ciphertext cannot be swapped between rows. */
export function stationConfigAad(stationId) {
  return `station:${stationId}:config:v1`;
}

export function leaseTokenAad(leaseId) {
  return `lease:${leaseId}:token:v1`;
}

/**
 * Load the 32-byte vault key, creating it atomically on first run.
 * The key lives in <dataDir>/vault.key. Creation uses O_EXCL so two processes
 * cannot overwrite each other's key. Existing keys are never replaced: a missing
 * or malformed key file is a hard error rather than silent data loss.
 */
export function loadOrCreateKey(keyPath) {
  fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  try {
    return readKey(keyPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }

  let fd;
  try {
    fd = fs.openSync(keyPath, 'wx', 0o600);
  } catch (err) {
    if (err?.code === 'EEXIST') return readKey(keyPath);
    throw err;
  }
  try {
    const key = randomBytes(KEY_BYTES);
    fs.writeSync(fd, key);
    fs.fsyncSync(fd);
    try {
      fs.fchmodSync(fd, 0o600);
    } catch {
      // Windows does not implement POSIX mode bits; ACLs below are best-effort.
    }
    fs.closeSync(fd);
    fd = undefined;
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      /* ignore */
    }
    restrictKeyAclWindows(keyPath);
    return key;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function readKey(keyPath) {
  const key = fs.readFileSync(keyPath);
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `Refusing to use vault key "${keyPath}": expected ${KEY_BYTES} bytes, found ${key.length}. ` +
        'Restore the original key or use a fresh data directory; do not regenerate over existing data.',
    );
  }
  return key;
}

/**
 * Best-effort Windows ACL hardening: disable inheritance and grant only the
 * current user full control on the vault key. Failure is non-fatal (e.g. the
 * tool may not be on PATH, or the process may lack SeSecurityPrivilege), but the
 * data directory should still be protected with OS permissions.
 */
function restrictKeyAclWindows(keyPath) {
  if (process.platform !== 'win32') return;
  const user = process.env.USERNAME || process.env.USER;
  if (!user) return;
  try {
    spawnSync('icacls', [keyPath, '/inheritance:r', '/grant:r', `${user}:F`], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000,
    });
  } catch {
    /* ignore */
  }
}

/** AES-256-GCM vault. Ciphertext, IV and tag are stored as separate base64 strings. */
export class Vault {
  constructor(keyPath) {
    this.key = loadOrCreateKey(keyPath);
  }

  encrypt(plaintext, aad = '') {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  }

  decrypt(bundle, aad = '') {
    if (!bundle || typeof bundle.iv !== 'string' || typeof bundle.tag !== 'string' || typeof bundle.ciphertext !== 'string') {
      throw new Error('Vault payload is malformed.');
    }
    const iv = Buffer.from(bundle.iv, 'base64');
    const tag = Buffer.from(bundle.tag, 'base64');
    const ciphertext = Buffer.from(bundle.ciphertext, 'base64');
    if (iv.length !== IV_BYTES || tag.length !== 16) throw new Error('Vault payload has invalid parameters.');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  encryptJson(value, aad = '') {
    return this.encrypt(JSON.stringify(value), aad);
  }

  decryptJson(bundle, aad = '') {
    const text = this.decrypt(bundle, aad);
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Vault JSON payload must be an object.');
    }
    return parsed;
  }
}
