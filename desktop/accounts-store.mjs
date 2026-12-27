// Persistent Muse account list for the Electron desktop shell.
//
// Each account gets a stable UUID that is ALSO the office member accountUuid
// used for campus binding (providerId + accountUuid), so clicking an employee
// in the 3D campus opens exactly this account's cloud chat window. The UUID is
// generated locally; the Muse login session itself lives in the account's own
// Chromium session partition (persist:muse-<uuid>), never in this file.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALIAS_MAX = 60;

export function normalizeAccountId(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  return UUID_RE.test(value) ? value : null;
}

export function normalizeAlias(raw, fallback = '') {
  const value = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!value) return fallback;
  return value.slice(0, ALIAS_MAX);
}

export class AccountStore {
  constructor(file) {
    this.file = path.resolve(file);
    this.data = this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const list = Array.isArray(raw?.accounts) ? raw.accounts : [];
      const accounts = [];
      const seen = new Set();
      for (const item of list) {
        const id = normalizeAccountId(item?.id);
        if (!id || seen.has(id)) continue;
        if ((item?.providerId ?? 'muse') !== 'muse') continue;
        seen.add(id);
        accounts.push({
          id,
          providerId: 'muse',
          alias: normalizeAlias(item?.alias, `Muse 账号 ${accounts.length + 1}`),
          createdAt: Number.isFinite(item?.createdAt) ? item.createdAt : Date.now(),
        });
      }
      return { version: 1, accounts };
    } catch {
      return { version: 1, accounts: [] };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  list() {
    return this.data.accounts.map((account) => ({ ...account }));
  }

  find(id) {
    const key = normalizeAccountId(id);
    if (!key) return null;
    const found = this.data.accounts.find((account) => account.id === key);
    return found ? { ...found } : null;
  }

  add(alias) {
    const account = {
      id: randomUUID(),
      providerId: 'muse',
      alias: normalizeAlias(alias, `Muse 账号 ${this.data.accounts.length + 1}`),
      createdAt: Date.now(),
    };
    this.data.accounts.push(account);
    this.save();
    return { ...account };
  }

  rename(id, alias) {
    const key = normalizeAccountId(id);
    const account = key ? this.data.accounts.find((item) => item.id === key) : null;
    if (!account) throw new Error('account not found');
    const clean = normalizeAlias(alias);
    if (!clean) throw new Error('alias is required');
    account.alias = clean;
    this.save();
    return { ...account };
  }

  remove(id) {
    const key = normalizeAccountId(id);
    const index = key ? this.data.accounts.findIndex((item) => item.id === key) : -1;
    if (index < 0) return false;
    this.data.accounts.splice(index, 1);
    this.save();
    return true;
  }
}
