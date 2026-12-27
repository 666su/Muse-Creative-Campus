import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Windows uses DPAPI (CurrentUser). Other platforms (the Linux VPS deployment)
// use AES-256-GCM with a 32-byte key from MCC_VAULT_KEY or a 0600 key file.
const DPAPI_SCRIPT = `param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('protect', 'unprotect')]
  [string]$Action
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$inputText = [Console]::In.ReadToEnd()
if ([string]::IsNullOrWhiteSpace($inputText)) { throw 'empty input' }
$bytes = [Convert]::FromBase64String($inputText.Trim())
if ($Action -eq 'protect') {
  $out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
} else {
  $out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
}
[Console]::Out.Write([Convert]::ToBase64String($out))
`;

let cachedScript = null;
let cachedKeyFile = null;
// A process has one global vault key context. App factories (root server and
// campus backend) claim their key file explicitly so two differently-keyed
// instances can never silently share or overwrite each other's vault. Direct
// `setVaultKeyFile` remains the low-level compatibility hook used by tests.
const vaultClaims = new Map();
// DPAPI is a PowerShell process per call. The cloud-office page refreshes the
// full snapshot every few seconds, so re-decrypting the same ciphertext (job
// titles, finished results, audit messages) would spawn dozens of processes per
// refresh. Keep a bounded in-process LRU cache of decrypted strings.
const UNPROTECT_CACHE_MAX = 1024;
const unprotectCache = new Map();

function cachedUnprotect(cipherText) {
  const hit = unprotectCache.get(cipherText);
  if (hit !== undefined) {
    unprotectCache.delete(cipherText);
    unprotectCache.set(cipherText, hit);
    return hit;
  }
  const base64 = runDpapi('unprotect', cipherText);
  const plain = Buffer.from(base64, 'base64').toString('utf8');
  if (unprotectCache.size >= UNPROTECT_CACHE_MAX) {
    unprotectCache.delete(unprotectCache.keys().next().value);
  }
  unprotectCache.set(cipherText, plain);
  return plain;
}

export function setVaultKeyFile(filePath) {
  cachedKeyFile = filePath;
}

export function claimVaultKeyFile(filePath, owner) {
  if (typeof owner !== 'string' || !owner) throw new Error('vault claim owner is required');
  const resolved = path.resolve(filePath);
  for (const [existingOwner, existingPath] of vaultClaims) {
    if (existingOwner !== owner && existingPath !== resolved) {
      throw new Error(`vault key file is already claimed by ${existingOwner}; refusing to mix vaults in one process`);
    }
  }
  vaultClaims.set(owner, resolved);
  cachedKeyFile = resolved;
  return resolved;
}

export function releaseVaultKeyFile(owner) {
  vaultClaims.delete(owner);
}

function scriptPath() {
  const dir = path.join(os.tmpdir(), 'multi-agent-command-center');
  // Per-process file name: several MCC processes (tests, a second instance)
  // may start at the same time, and rewriting one shared helper while another
  // process is executing it fails with EBUSY on Windows.
  const file = path.join(dir, `dpapi-${process.pid}.ps1`);
  // Windows disk cleanup / temp cleaners can remove the helper while the
  // long-running server is still alive. Re-create it when it is missing
  // instead of failing every later encrypt/decrypt call.
  if (cachedScript === file) {
    try { if (fs.existsSync(file)) return file; } catch { /* re-create below */ }
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, DPAPI_SCRIPT, 'utf8');
  cachedScript = file;
  return file;
}

function runDpapi(action, base64Input) {
  const res = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath(), '-Action', action,
  ], {
    input: base64Input,
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
  if (res.error) throw new Error(`DPAPI helper failed: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`DPAPI helper exited ${res.status}: ${String(res.stderr || '').trim().slice(0, 400)}`);
  }
  const out = String(res.stdout || '').trim();
  if (!out) throw new Error('DPAPI helper returned empty output');
  return out;
}

function loadAesKey({ create = true } = {}) {
  const envKey = process.env.MCC_VAULT_KEY;
  if (envKey) {
    const buf = Buffer.from(envKey, 'base64');
    if (buf.length !== 32) throw new Error('MCC_VAULT_KEY must be 32 bytes, base64 encoded');
    return buf;
  }
  const file = cachedKeyFile || path.join(os.homedir(), '.config', 'multi-agent-command-center', 'vault.key');
  try {
    const buf = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    if (buf.length === 32) return buf;
    throw new Error('invalid vault key file; restore the original key');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    if (!create) throw new Error('vault key is missing; restore the original key');
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, key.toString('base64'), { mode: 0o600, encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    if (err?.code === 'EEXIST') return loadAesKey({ create: false });
    throw err;
  }
  try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
  return key;
}

function protectAes(plainText) {
  const key = loadAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `aesgcm:${Buffer.concat([iv, tag, ciphertext]).toString('base64')}`;
}

function unprotectAes(payload) {
  const raw = Buffer.from(payload, 'base64');
  if (raw.length < 12 + 16 + 1) throw new Error('invalid AES-GCM payload');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', loadAesKey({ create: false }), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** Encrypt a UTF-8 string. Returns a prefixed ciphertext string. */
export function protectSecret(plainText) {
  if (process.platform === 'win32') {
    const base64 = Buffer.from(String(plainText), 'utf8').toString('base64');
    return `dpapi:${runDpapi('protect', base64)}`;
  }
  return protectAes(plainText);
}

/** Decrypt a ciphertext produced by protectSecret (or a legacy DPAPI value on Windows). */
export function unprotectSecret(cipherText) {
  const value = String(cipherText ?? '');
  if (value.startsWith('aesgcm:')) return unprotectAes(value.slice('aesgcm:'.length));
  if (value.startsWith('dpapi:')) {
    if (process.platform !== 'win32') throw new Error('DPAPI ciphertext can only be decrypted on Windows');
    return cachedUnprotect(value.slice('dpapi:'.length));
  }
  // Legacy unprefixed DPAPI value.
  if (process.platform !== 'win32') throw new Error('unsupported ciphertext format');
  return cachedUnprotect(value);
}

// Mark encrypted text fields separately so old rows remain readable without a destructive migration.
const FIELD_PREFIX = 'mcc-field-v1:';
export function protectField(value) {
  return value == null ? null : FIELD_PREFIX + protectSecret(String(value));
}
export function isProtectedField(value) {
  return typeof value === 'string' && value.startsWith(FIELD_PREFIX);
}
export function unprotectField(value) {
  return isProtectedField(value) ? unprotectSecret(value.slice(FIELD_PREFIX.length)) : value;
}
