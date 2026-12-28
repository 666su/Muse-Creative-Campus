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
import {
  defaultAccountSettings,
  normalizeStoredBrowser,
  normalizeStoredNetwork,
  tryNormalizeTimezone,
} from './account-environment.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALIAS_MAX = 60;

function cloneAccount(account) {
  return {
    ...account,
    network: account.network
      ? { ...account.network, node: account.network.node ? { ...account.network.node } : null }
      : { mode: 'default', node: null },
    browser: account.browser
      ? { ...account.browser, screen: { ...(account.browser.screen || {}) } }
      : undefined,
  };
}

function buildAccountRecord(raw) {
  const id = normalizeAccountId(raw?.id);
  if (!id) return null;
  const alias = normalizeAlias(raw?.alias, `Muse 账号 1`);
  const createdAt = Number.isFinite(raw?.createdAt) ? raw.createdAt : Date.now();
  const providerId = 'muse';
  const timezone = tryNormalizeTimezone(raw?.timezone) ?? tryNormalizeTimezone(raw?.timeZone) ?? null;
  const defaults = defaultAccountSettings(id, providerId);
  const network = normalizeStoredNetwork(raw?.network ?? defaults.network);
  const browser = normalizeStoredBrowser(raw?.browser ?? defaults.browser, { accountId: id, providerId, timezone });
  const settingsRevision = Number.isFinite(raw?.settingsRevision)
    ? Math.max(0, Math.floor(raw.settingsRevision))
    : 0;
  return { id, providerId, alias, createdAt, network, timezone, browser, settingsRevision };
}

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
        const record = buildAccountRecord({
          ...item,
          id,
          alias: normalizeAlias(item?.alias, `Muse 账号 ${accounts.length + 1}`),
        });
        if (record) accounts.push(record);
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
    return this.data.accounts.map(cloneAccount);
  }

  find(id) {
    const key = normalizeAccountId(id);
    if (!key) return null;
    const found = this.data.accounts.find((account) => account.id === key);
    return found ? cloneAccount(found) : null;
  }

  add(alias, fields = {}, options = {}) {
    const requestedId = options?.id === undefined ? randomUUID() : normalizeAccountId(options.id);
    if (!requestedId) throw new Error('account id is invalid');
    if (this.data.accounts.some((item) => item.id === requestedId)) throw new Error('account id already exists');
    const providerId = 'muse';
    const defaults = defaultAccountSettings(requestedId, providerId);
    const timezone = tryNormalizeTimezone(fields?.timezone) ?? null;
    const account = {
      id: requestedId,
      providerId,
      alias: normalizeAlias(alias, `Muse 账号 ${this.data.accounts.length + 1}`),
      createdAt: Date.now(),
      network: normalizeStoredNetwork(fields?.network ?? defaults.network),
      timezone,
      browser: normalizeStoredBrowser(fields?.browser ?? defaults.browser, { accountId: requestedId, providerId, timezone }),
      settingsRevision: 0,
    };
    this.data.accounts.push(account);
    this.save();
    return cloneAccount(account);
  }

  rename(id, alias) {
    const key = normalizeAccountId(id);
    const account = key ? this.data.accounts.find((item) => item.id === key) : null;
    if (!account) throw new Error('account not found');
    const clean = normalizeAlias(alias);
    if (!clean) throw new Error('alias is required');
    account.alias = clean;
    this.save();
    return cloneAccount(account);
  }

  updateSettings(id, fields = {}) {
    const key = normalizeAccountId(id);
    const account = key ? this.data.accounts.find((item) => item.id === key) : null;
    if (!account) throw new Error('account not found');
    const timezone = fields?.timezone === undefined
      ? account.timezone
      : tryNormalizeTimezone(fields.timezone);
    account.network = normalizeStoredNetwork(fields?.network === undefined ? account.network : fields.network);
    account.timezone = timezone;
    account.browser = normalizeStoredBrowser(
      fields?.browser === undefined ? account.browser : fields.browser,
      { accountId: account.id, providerId: 'muse', timezone },
    );
    account.settingsRevision = (Number.isFinite(account.settingsRevision) ? account.settingsRevision : 0) + 1;
    this.save();
    return cloneAccount(account);
  }

  move(id, move) {
    const key = normalizeAccountId(id);
    const index = key ? this.data.accounts.findIndex((item) => item.id === key) : -1;
    if (index < 0) throw new Error('account not found');
    const last = this.data.accounts.length - 1;
    let target;
    if (typeof move === 'number' && Number.isInteger(move)) target = move;
    else if (move === 'up') target = index - 1;
    else if (move === 'down') target = index + 1;
    else if (move === 'top') target = 0;
    else if (move === 'bottom') target = last;
    else throw new Error('invalid move');
    target = Math.max(0, Math.min(last, target));
    if (target === index) return this.list();
    const [account] = this.data.accounts.splice(index, 1);
    this.data.accounts.splice(target, 0, account);
    this.save();
    return this.list();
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
