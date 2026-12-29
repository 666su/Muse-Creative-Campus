// Per-account allow rules + metadata-only audit report for the two-stage
// Muse "task needs review" ZIP delivery approval flow.
//
// Security boundary:
//   * Rules are bound to one Muse account UUID and one exact scheduled-task
//     name. A rule from account A is never returned to account B.
//   * The page preload may only ask for the rules of the account mapped to its
//     own webContents; the main process verifies that mapping.
//   * Persisted reports contain metadata only (task name, file type, public
//     visibility, expiry, decision, reason, time). File names, page text,
//     public links and credentials are never written.
import fs from 'node:fs';
import path from 'node:path';

export const TASK_DELIVERY_SCOPE = 'zip-public-link-48h';
export const TASK_DELIVERY_MAX_HOURS = 48;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECISIONS = new Set(['auto_approved', 'needs_user_review', 'blocked']);
const FILE_TYPES = new Set(['zip', 'other']);
const VISIBILITIES = new Set(['anyone_with_link', 'other']);
const REASON_RE = /^[a-z0-9_]{1,64}$/;

export function normalizeTaskName(raw) {
  return String(raw ?? '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function taskKey(raw) {
  return normalizeTaskName(raw).toLowerCase();
}

function cleanReason(raw) {
  const value = String(raw ?? '').trim();
  return REASON_RE.test(value) ? value : 'unknown';
}

function cleanNumber(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100) / 100;
}

function normalizeMeta(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const taskName = normalizeTaskName(raw.taskName);
  if (!taskName) return null;
  return {
    taskName,
    fileType: FILE_TYPES.has(raw.fileType) ? raw.fileType : 'other',
    visibility: VISIBILITIES.has(raw.visibility) ? raw.visibility : 'other',
    expiresInHours: cleanNumber(raw.expiresInHours),
    reason: cleanReason(raw.reason),
  };
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class TaskDeliveryApprovalStore {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = path.resolve(file);
    this.now = now;
    this.data = { version: 1, rules: {} };
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const source = raw && typeof raw.rules === 'object' && raw.rules ? raw.rules : {};
      const rules = {};
      for (const [rawId, list] of Object.entries(source)) {
        const accountId = String(rawId || '').trim().toLowerCase();
        if (!UUID_RE.test(accountId) || !Array.isArray(list)) continue;
        const clean = [];
        const seen = new Set();
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const taskName = normalizeTaskName(item.taskName);
          if (!taskName || item.scope !== TASK_DELIVERY_SCOPE) continue;
          const key = taskKey(taskName);
          if (seen.has(key)) continue;
          seen.add(key);
          clean.push({
            taskName,
            scope: TASK_DELIVERY_SCOPE,
            createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : this.now(),
          });
        }
        if (clean.length) rules[accountId] = clean.slice(0, 200);
      }
      this.data = { version: 1, rules };
    } catch {
      this.data = { version: 1, rules: {} };
    }
  }

  save() {
    atomicWrite(this.file, this.data);
  }

  list(accountId) {
    const id = String(accountId || '').trim().toLowerCase();
    if (!UUID_RE.test(id)) return [];
    return (this.data.rules[id] || []).map((rule) => ({ ...rule }));
  }

  listAll() {
    const out = [];
    for (const [accountId, list] of Object.entries(this.data.rules)) {
      for (const rule of list) out.push({ ...rule, accountId });
    }
    return out;
  }

  add(accountId, taskName) {
    const id = String(accountId || '').trim().toLowerCase();
    if (!UUID_RE.test(id)) throw new Error('invalid account UUID');
    const cleanName = normalizeTaskName(taskName);
    if (!cleanName) throw new Error('invalid task name');
    const list = this.data.rules[id] || [];
    const key = taskKey(cleanName);
    const existing = list.find((rule) => taskKey(rule.taskName) === key && rule.scope === TASK_DELIVERY_SCOPE);
    if (existing) return { ...existing };
    const rule = { taskName: cleanName, scope: TASK_DELIVERY_SCOPE, createdAt: this.now() };
    this.data.rules[id] = [...list, rule].slice(-200);
    this.save();
    return { ...rule };
  }

  remove(accountId, taskName) {
    const id = String(accountId || '').trim().toLowerCase();
    const key = taskKey(taskName);
    const list = this.data.rules[id];
    if (!UUID_RE.test(id) || !Array.isArray(list) || !key) return false;
    const next = list.filter((rule) => taskKey(rule.taskName) !== key);
    if (next.length === list.length) return false;
    if (next.length) this.data.rules[id] = next;
    else delete this.data.rules[id];
    this.save();
    return true;
  }

  removeAccount(accountId) {
    const id = String(accountId || '').trim().toLowerCase();
    if (!this.data.rules[id]) return false;
    delete this.data.rules[id];
    this.save();
    return true;
  }
}

export class TaskDeliveryApprovalReportStore {
  constructor(file, { limit = 200, now = () => Date.now() } = {}) {
    this.file = path.resolve(file);
    this.limit = Math.max(1, Number(limit) || 200);
    this.now = now;
    this.data = { version: 1, entries: [] };
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const entries = [];
      for (const item of Array.isArray(raw?.entries) ? raw.entries : []) {
        const entry = this.normalizeEntry(item);
        if (entry) entries.push(entry);
      }
      this.data = { version: 1, entries: entries.slice(-this.limit) };
    } catch {
      this.data = { version: 1, entries: [] };
    }
  }

  normalizeEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const accountId = String(raw.accountId || '').trim().toLowerCase();
    if (!UUID_RE.test(accountId)) return null;
    const meta = normalizeMeta(raw);
    if (!meta) return null;
    const decision = DECISIONS.has(raw.decision) ? raw.decision : null;
    if (!decision) return null;
    return {
      at: Number.isFinite(Number(raw.at)) ? Number(raw.at) : this.now(),
      accountId,
      taskName: meta.taskName,
      fileType: meta.fileType,
      visibility: meta.visibility,
      expiresInHours: meta.expiresInHours,
      decision,
      reason: meta.reason,
    };
  }

  append(raw) {
    const entry = this.normalizeEntry(raw);
    if (!entry) return null;
    this.data.entries.push(entry);
    if (this.data.entries.length > this.limit) {
      this.data.entries = this.data.entries.slice(-this.limit);
    }
    atomicWrite(this.file, this.data);
    return entry;
  }

  list(limit = 50) {
    const count = Math.max(1, Number(limit) || 50);
    return this.data.entries.slice(-count).reverse().map((entry) => ({ ...entry }));
  }
}

function normalizePendingCards(raw, now) {
  const list = Array.isArray(raw) ? raw.slice(0, 20) : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const meta = normalizeMeta(item);
    if (!meta) continue;
    const key = `${taskKey(meta.taskName)}|${meta.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      taskName: meta.taskName,
      fileType: meta.fileType,
      visibility: meta.visibility,
      expiresInHours: meta.expiresInHours,
      reason: meta.reason,
      rememberable: item.rememberable === true,
      detectedAt: now(),
    });
  }
  return out;
}

/**
 * Wire the approval rules and metadata report into an existing Electron main
 * process. The caller passes existing account/session maps so this module does
 * not duplicate account storage or window management.
 */
export function createTaskDeliveryApproval({
  app,
  accountsStore,
  webContentsAccount,
  broadcastToAccount,
  isTrustedSettingsSender,
  isTaskApprovalAllowed,
  now = () => Date.now(),
} = {}) {
  if (!app || typeof app.getPath !== 'function') throw new Error('app is required');
  const userData = app.getPath('userData');
  const rules = new TaskDeliveryApprovalStore(
    path.join(userData, 'task-delivery-approval-rules.json'),
    { now },
  );
  const report = new TaskDeliveryApprovalReportStore(
    path.join(userData, 'task-delivery-approval-report.json'),
    { now },
  );
  const pendingByAccount = new Map();

  function senderAccountId(event) {
    try {
      const id = webContentsAccount?.get(event?.sender?.id);
      return typeof id === 'string' && UUID_RE.test(id) ? id.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  function trustedSettings(event) {
    try {
      return typeof isTrustedSettingsSender === 'function' && isTrustedSettingsSender(event) === true;
    } catch {
      return false;
    }
  }

  function allowedSender(event) {
    try {
      return typeof isTaskApprovalAllowed === 'function' && isTaskApprovalAllowed(event?.sender) === true;
    } catch {
      return false;
    }
  }

  function rulesFor(accountId) {
    const id = String(accountId || '').trim().toLowerCase();
    if (!UUID_RE.test(id)) return [];
    return rules.list(id).map((rule) => ({ taskName: rule.taskName, scope: rule.scope }));
  }

  function broadcastRules(accountId) {
    if (typeof broadcastToAccount !== 'function') return;
    try {
      broadcastToAccount(accountId, 'muse:task-approval-rules-changed', {
        accountId,
        rules: rulesFor(accountId),
      });
    } catch { /* ignore broadcast failure */ }
  }

  function removeAccount(accountId) {
    const id = String(accountId || '').trim().toLowerCase();
    if (!UUID_RE.test(id)) return;
    pendingByAccount.delete(id);
    rules.removeAccount(id);
    broadcastRules(id);
  }

  function stateSnapshot() {
    const accounts = accountsStore ? accountsStore.list() : [];
    const aliasById = new Map(accounts.map((account) => [account.id, account.alias]));
    const pending = [];
    for (const [accountId, entry] of pendingByAccount) {
      if (!aliasById.has(accountId)) continue;
      for (const card of entry.cards) {
        pending.push({
          ...card,
          accountId,
          alias: aliasById.get(accountId) || accountId,
        });
      }
    }
    pending.sort((a, b) => (b.detectedAt || 0) - (a.detectedAt || 0));
    const savedRules = rules.listAll()
      .filter((rule) => aliasById.has(rule.accountId))
      .map((rule) => ({
        ...rule,
        alias: aliasById.get(rule.accountId) || rule.accountId,
      }));
    const entries = report.list(50)
      .filter((entry) => aliasById.has(entry.accountId))
      .map((entry) => ({
        ...entry,
        alias: aliasById.get(entry.accountId) || entry.accountId,
      }));
    return { pending, rules: savedRules, report: entries };
  }

  function register(ipcMain) {
    if (!ipcMain) return;
    ipcMain.handle('task-approval:get-state', (event) => {
      if (!trustedSettings(event)) return { ok: false, reason: 'untrusted_caller' };
      return { ok: true, ...stateSnapshot() };
    });

    ipcMain.handle('task-approval:add-rule', (event, payload) => {
      if (!trustedSettings(event)) return { ok: false, reason: 'untrusted_caller' };
      const accountId = String(payload?.accountId || '').trim().toLowerCase();
      const account = UUID_RE.test(accountId) && accountsStore ? accountsStore.find(accountId) : null;
      if (!account) return { ok: false, reason: 'account_not_found' };
      const taskName = normalizeTaskName(payload?.taskName);
      if (!taskName) return { ok: false, reason: 'invalid_task_name' };
      try {
        const rule = rules.add(accountId, taskName);
        broadcastRules(accountId);
        return { ok: true, rule };
      } catch (error) {
        return { ok: false, reason: 'save_failed', error: String(error?.message || error).slice(0, 160) };
      }
    });

    ipcMain.handle('task-approval:remove-rule', (event, payload) => {
      if (!trustedSettings(event)) return { ok: false, reason: 'untrusted_caller' };
      const accountId = String(payload?.accountId || '').trim().toLowerCase();
      const taskName = normalizeTaskName(payload?.taskName);
      if (!UUID_RE.test(accountId) || !taskName) return { ok: false, reason: 'invalid_rule' };
      try {
        const removed = rules.remove(accountId, taskName);
        if (removed) broadcastRules(accountId);
        return { ok: true, removed };
      } catch (error) {
        return { ok: false, reason: 'save_failed', error: String(error?.message || error).slice(0, 160) };
      }
    });

    // Cloud-window preload asks only for its own account's rules.
    ipcMain.handle('muse:task-approval-rules', (event, payload) => {
      const accountId = senderAccountId(event);
      const requested = String(payload?.accountId || '').trim().toLowerCase();
      if (!accountId || !allowedSender(event) || requested !== accountId) {
        return { ok: false, reason: 'account_mismatch', rules: [] };
      }
      return { ok: true, accountId, rules: rulesFor(accountId) };
    });

    // Pending cards are metadata only; account identity comes from the sender
    // mapping, never from page-provided values.
    ipcMain.on('muse:task-approval-state', (event, payload) => {
      const accountId = senderAccountId(event);
      if (!accountId || !allowedSender(event)) return;
      const claimed = String(payload?.accountId || '').trim().toLowerCase();
      if (claimed && claimed !== accountId) return;
      const cards = normalizePendingCards(payload?.pending, now);
      if (cards.length) pendingByAccount.set(accountId, { cards, updatedAt: now() });
      else pendingByAccount.delete(accountId);
    });

    ipcMain.on('muse:task-approval-decision', (event, payload) => {
      const accountId = senderAccountId(event);
      if (!accountId || !allowedSender(event)) return;
      const claimed = String(payload?.accountId || '').trim().toLowerCase();
      if (claimed && claimed !== accountId) return;
      const meta = normalizeMeta(payload);
      const decision = DECISIONS.has(payload?.decision) ? payload.decision : null;
      if (!meta || !decision) return;
      report.append({
        accountId,
        taskName: meta.taskName,
        fileType: meta.fileType,
        visibility: meta.visibility,
        expiresInHours: meta.expiresInHours,
        decision,
        reason: meta.reason,
        at: now(),
      });
      if (decision === 'auto_approved') {
        const entry = pendingByAccount.get(accountId);
        if (entry) {
          const key = taskKey(meta.taskName);
          const next = entry.cards.filter((card) => taskKey(card.taskName) !== key);
          if (next.length) pendingByAccount.set(accountId, { ...entry, cards: next, updatedAt: now() });
          else pendingByAccount.delete(accountId);
        }
      }
    });
  }

  return {
    register,
    rulesFor,
    broadcastRules,
    removeAccount,
    stateSnapshot,
    rulesStore: rules,
    reportStore: report,
  };
}
