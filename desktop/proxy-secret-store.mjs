// Local encrypted storage for per-account fixed-node proxy credentials.
//
// Only proxy credentials (username/password) are written here, encrypted with
// Electron's OS-backed safeStorage (DPAPI on Windows). accounts.json keeps only
// non-secret node metadata (protocol/host/port/hasAuth). No method in this
// module logs, returns diagnostics containing, or writes plaintext credentials
// to disk; failures surface actionable messages without ciphertext.
import fs from 'node:fs';
import path from 'node:path';
import { normalizeAccountId } from './accounts-store.mjs';

function requireAccountId(raw) {
  const id = normalizeAccountId(raw);
  if (!id) throw new Error('账号 UUID 无效。');
  return id;
}

function normalizeSecret(secret) {
  if (!secret || typeof secret !== 'object') throw new Error('代理认证信息无效。');
  const username = String(secret.username ?? '');
  const password = String(secret.password ?? '');
  if (!username) throw new Error('代理认证信息无效：用户名不能为空。');
  if (username.length > 255 || password.length > 512) throw new Error('代理认证信息过长。');
  if (/[\u0000-\u001f\u007f]/.test(username) || /[\u0000-\u001f\u007f]/.test(password)) {
    throw new Error('代理认证信息包含不可用的控制字符。');
  }
  if (username.includes(':')) throw new Error('代理用户名不能包含英文冒号（:）。');
  return { username, password };
}

export class ProxySecretStore {
  constructor(file, safeStorageBackend) {
    if (!file) throw new Error('代理凭据存储路径缺失。');
    if (!safeStorageBackend) throw new Error('系统安全存储不可用。');
    this.file = path.resolve(file);
    this.backend = safeStorageBackend;
    this.data = this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = parsed && typeof parsed.entries === 'object' && parsed.entries ? parsed.entries : {};
      const clean = {};
      for (const [id, entry] of Object.entries(entries)) {
        const key = normalizeAccountId(id);
        const ciphertext = typeof entry === 'string' ? entry : entry?.ciphertext;
        if (!key || typeof ciphertext !== 'string' || !ciphertext) continue;
        clean[key] = ciphertext;
      }
      return { version: 1, entries: clean };
    } catch {
      return { version: 1, entries: {} };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  has(accountId) {
    const key = normalizeAccountId(accountId);
    return Boolean(key && this.data.entries[key]);
  }

  rawEntry(accountId) {
    const key = normalizeAccountId(accountId);
    return key ? this.data.entries[key] || null : null;
  }

  restoreEntry(accountId, raw) {
    const key = requireAccountId(accountId);
    if (typeof raw === 'string' && raw) this.data.entries[key] = raw;
    else delete this.data.entries[key];
    this.save();
  }

  async isAvailable() {
    try {
      if (typeof this.backend.isAsyncEncryptionAvailable === 'function') {
        return Boolean(await this.backend.isAsyncEncryptionAvailable());
      }
      if (typeof this.backend.isEncryptionAvailable === 'function') {
        return Boolean(this.backend.isEncryptionAvailable());
      }
      return typeof this.backend.encryptStringAsync === 'function' || typeof this.backend.encryptString === 'function';
    } catch {
      return false;
    }
  }

  async encryptString(plainText) {
    if (typeof this.backend.encryptStringAsync === 'function') {
      return this.backend.encryptStringAsync(plainText);
    }
    if (typeof this.backend.encryptString === 'function') {
      return this.backend.encryptString(plainText);
    }
    throw new Error('系统安全存储缺少加密接口');
  }

  async decryptString(encrypted) {
    if (typeof this.backend.decryptStringAsync === 'function') {
      const result = await this.backend.decryptStringAsync(encrypted);
      if (typeof result === 'string') return { text: result, shouldReEncrypt: false };
      return { text: String(result?.result ?? ''), shouldReEncrypt: Boolean(result?.shouldReEncrypt) };
    }
    if (typeof this.backend.decryptString === 'function') {
      return { text: this.backend.decryptString(encrypted), shouldReEncrypt: false };
    }
    throw new Error('系统安全存储缺少解密接口');
  }

  requireAvailableError() {
    return new Error('系统安全存储当前不可用，无法安全保存带认证的固定节点。请改用无认证节点，或检查系统凭据服务后重试（不会以明文保存代理凭据）。');
  }

  async set(accountId, secret) {
    const key = requireAccountId(accountId);
    const clean = normalizeSecret(secret);
    if (!(await this.isAvailable())) throw this.requireAvailableError();
    let buffer;
    try {
      buffer = await this.encryptString(JSON.stringify(clean));
    } catch {
      throw this.requireAvailableError();
    }
    if (!buffer || !buffer.length) throw this.requireAvailableError();
    const previous = this.rawEntry(key);
    this.data.entries[key] = Buffer.from(buffer).toString('base64');
    try {
      this.save();
    } catch (error) {
      if (previous) this.data.entries[key] = previous;
      else delete this.data.entries[key];
      throw new Error(`保存加密代理凭据失败：${error?.message || '本地磁盘写入失败'}`);
    }
    return true;
  }

  async get(accountId) {
    const key = requireAccountId(accountId);
    const raw = this.rawEntry(key);
    if (!raw) return null;
    if (!(await this.isAvailable())) {
      throw new Error('无法读取该账号的代理认证信息：系统安全存储当前不可用。请到账号管理 →「节点与浏览器环境」重新填写代理认证或清除认证（不会改用直连）。');
    }
    let encrypted;
    try {
      encrypted = Buffer.from(raw, 'base64');
    } catch {
      throw new Error('无法解密该账号的代理认证信息（凭据数据损坏）。请到账号管理 →「节点与浏览器环境」重新填写代理认证或清除认证（不会改用直连）。');
    }
    try {
      const { text, shouldReEncrypt } = await this.decryptString(encrypted);
      const parsed = JSON.parse(text);
      const clean = normalizeSecret(parsed);
      if (shouldReEncrypt) {
        try {
          await this.set(key, clean);
        } catch { /* re-encryption is best effort; keep usable credential */ }
      }
      return clean;
    } catch (error) {
      if (error instanceof Error && /代理认证信息|系统安全存储/.test(error.message)) {
        if (/代理认证信息无效/.test(error.message)) {
          throw new Error('已保存的代理认证信息格式无效。请到账号管理 →「节点与浏览器环境」重新填写代理认证或清除认证（不会改用直连）。');
        }
        throw error;
      }
      throw new Error('无法解密该账号的代理认证信息（系统安全存储不可用或凭据已损坏）。请到账号管理 →「节点与浏览器环境」重新填写代理认证或清除认证（不会改用直连）。');
    }
  }

  async remove(accountId) {
    const key = normalizeAccountId(accountId);
    if (!key || !this.data.entries[key]) return false;
    delete this.data.entries[key];
    this.save();
    return true;
  }
}
