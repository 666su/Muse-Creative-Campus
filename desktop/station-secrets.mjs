// Encrypted local storage for per-station runner credentials.
//
// The desktop app needs the station token and the static upstream proxy URL to
// spawn/restart a station runner. Those two values are stored encrypted with
// Electron safeStorage (DPAPI on Windows), never in the runner config file
// (which only holds non-secret settings) and never returned to the renderer.
// The control plane keeps its own encrypted copy for station config/audit.
import fs from 'node:fs';
import path from 'node:path';

const STATION_ID_RE = /^stn_[A-Za-z0-9-]{6,80}$/;

function normalizeStationId(raw) {
  const id = typeof raw === 'string' ? raw.trim() : '';
  return STATION_ID_RE.test(id) ? id : null;
}

function normalizeSecret(secret) {
  if (!secret || typeof secret !== 'object' || Array.isArray(secret)) {
    throw new Error('号机凭据格式无效。');
  }
  const stationToken = typeof secret.stationToken === 'string' ? secret.stationToken.trim() : '';
  const proxyUrl = typeof secret.proxyUrl === 'string' ? secret.proxyUrl.trim() : '';
  if (stationToken && (stationToken.length > 512 || /[\u0000-\u001f\u007f\s]/.test(stationToken))) {
    throw new Error('号机令牌格式无效。');
  }
  if (proxyUrl && (proxyUrl.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(proxyUrl))) {
    throw new Error('静态代理地址格式无效。');
  }
  if (!stationToken && !proxyUrl) return null;
  return { stationToken, proxyUrl };
}

export class StationSecretStore {
  constructor(file, safeStorageBackend) {
    if (!file) throw new Error('号机凭据存储路径缺失。');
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
        const key = normalizeStationId(id);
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
      if (typeof result === 'string') return result;
      return String(result?.result ?? '');
    }
    if (typeof this.backend.decryptString === 'function') {
      return String(this.backend.decryptString(encrypted));
    }
    throw new Error('系统安全存储缺少解密接口');
  }

  async set(stationId, secret) {
    const key = normalizeStationId(stationId);
    if (!key) throw new Error('号机 ID 无效。');
    const clean = normalizeSecret(secret);
    if (!clean) {
      await this.remove(key);
      return null;
    }
    if (!(await this.isAvailable())) {
      throw new Error('系统安全存储当前不可用，无法安全保存号机令牌或静态代理凭据（不会以明文保存）。');
    }
    let buffer;
    try {
      buffer = await this.encryptString(JSON.stringify(clean));
    } catch {
      throw new Error('系统安全存储当前不可用，无法安全保存号机令牌或静态代理凭据（不会以明文保存）。');
    }
    if (!buffer || !buffer.length) {
      throw new Error('系统安全存储当前不可用，无法安全保存号机令牌或静态代理凭据（不会以明文保存）。');
    }
    const previous = this.data.entries[key];
    this.data.entries[key] = Buffer.from(buffer).toString('base64');
    try {
      this.save();
    } catch (error) {
      if (previous) this.data.entries[key] = previous;
      else delete this.data.entries[key];
      throw new Error(`保存加密号机凭据失败：${error?.message || '本地磁盘写入失败'}`);
    }
    return clean;
  }

  async get(stationId) {
    const key = normalizeStationId(stationId);
    if (!key) return null;
    const raw = this.data.entries[key];
    if (!raw) return null;
    if (!(await this.isAvailable())) {
      throw new Error('无法读取号机凭据：系统安全存储当前不可用。');
    }
    let encrypted;
    try {
      encrypted = Buffer.from(raw, 'base64');
    } catch {
      throw new Error('无法读取号机凭据：已保存的数据损坏，请重新轮换号机令牌并填写静态代理。');
    }
    try {
      const text = await this.decryptString(encrypted);
      return normalizeSecret(JSON.parse(text));
    } catch {
      throw new Error('无法解密号机凭据：系统安全存储不可用或凭据已损坏，请重新轮换号机令牌并填写静态代理。');
    }
  }

  has(stationId) {
    const key = normalizeStationId(stationId);
    return Boolean(key && this.data.entries[key]);
  }

  async remove(stationId) {
    const key = normalizeStationId(stationId);
    if (!key || !this.data.entries[key]) return false;
    delete this.data.entries[key];
    this.save();
    return true;
  }
}
