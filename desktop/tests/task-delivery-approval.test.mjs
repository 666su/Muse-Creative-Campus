import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TASK_DELIVERY_SCOPE,
  TaskDeliveryApprovalReportStore,
  TaskDeliveryApprovalStore,
  createTaskDeliveryApproval,
  normalizeTaskName,
} from '../task-delivery-approval.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const ID_A = 'a1111111-1111-4111-8111-111111111111';
const ID_B = 'b2222222-2222-4222-8222-222222222222';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'muse-task-approval-'));
}

test('task delivery rules are normalized, deduped, and isolated per account', () => {
  const dir = tempDir();
  const store = new TaskDeliveryApprovalStore(path.join(dir, 'rules.json'), { now: () => 1700000000000 });
  const ruleA = store.add(ID_A, '  Breaking   Cn Clips Watch  ');
  assert.equal(ruleA.taskName, 'Breaking Cn Clips Watch');
  assert.equal(ruleA.scope, TASK_DELIVERY_SCOPE);
  assert.equal(store.add(ID_A, 'breaking cn clips watch').taskName, 'Breaking Cn Clips Watch');
  assert.equal(store.list(ID_A).length, 1);
  assert.equal(store.list(ID_B).length, 0);
  store.add(ID_B, 'Other Task');
  assert.deepEqual(store.list(ID_A).map((r) => r.taskName), ['Breaking Cn Clips Watch']);
  assert.deepEqual(store.list(ID_B).map((r) => r.taskName), ['Other Task']);
  assert.equal(store.remove(ID_A, 'Breaking Cn Clips Watch'), true);
  assert.equal(store.list(ID_A).length, 0);
  assert.equal(store.list(ID_B).length, 1);
  assert.equal(normalizeTaskName('  A\u0000 B  '), 'A B');

  // Reload keeps only valid per-account rules.
  const reloaded = new TaskDeliveryApprovalStore(path.join(dir, 'rules.json'));
  assert.deepEqual(reloaded.list(ID_B).map((r) => r.taskName), ['Other Task']);
  assert.equal(reloaded.list(ID_A).length, 0);
});

test('task delivery report stores metadata only and never file names, links, or content', () => {
  const dir = tempDir();
  const file = path.join(dir, 'report.json');
  const store = new TaskDeliveryApprovalReportStore(file, { now: () => 1700000001000, limit: 10 });
  const entry = store.append({
    accountId: ID_A,
    taskName: 'Breaking Cn Clips Watch',
    fileType: 'zip',
    visibility: 'anyone_with_link',
    expiresInHours: 48,
    decision: 'auto_approved',
    reason: 'rule_matched',
    // Hostile/extra fields that must be dropped:
    fileName: '20261228_CST_secret_CN.zip',
    publicLink: 'https://example.invalid/public/secret',
    content: 'private message body',
    credentials: 'token-value',
    actor: 'Jason',
  });
  assert.ok(entry);
  assert.deepEqual(Object.keys(entry).sort(), [
    'accountId', 'at', 'decision', 'expiresInHours', 'fileType', 'reason', 'taskName', 'visibility',
  ]);
  const raw = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(raw, /secret_CN\.zip|example\.invalid|private message body|token-value|Jason/);
  assert.match(raw, /Breaking Cn Clips Watch/);
  assert.equal(store.list(5)[0].decision, 'auto_approved');
});

test('main approval manager enforces account mapping, observer denial, and metadata-only reports', () => {
  const dir = tempDir();
  const handlers = new Map();
  const listeners = new Map();
  const ipcMain = {
    handle: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => listeners.set(channel, fn),
  };
  const app = { getPath: () => dir };
  const accounts = [
    { id: ID_A, alias: '账号 A' },
    { id: ID_B, alias: '账号 B' },
  ];
  const accountsStore = { list: () => accounts, find: (id) => accounts.find((a) => a.id === id) || null };
  const wcA = { id: 1 };
  const wcB = { id: 2 };
  const wcObserver = { id: 3 };
  const webContentsAccount = new Map([[1, ID_A], [2, ID_B], [3, ID_A]]);
  const allowed = new Set([wcA, wcB]);
  const broadcasts = [];
  const manager = createTaskDeliveryApproval({
    app,
    accountsStore,
    webContentsAccount,
    broadcastToAccount: (accountId, channel, payload) => broadcasts.push({ accountId, channel, payload }),
    isTrustedSettingsSender: (event) => event?.sender === 'settings',
    isTaskApprovalAllowed: (wc) => allowed.has(wc),
  });
  manager.register(ipcMain);

  const settingsEvent = { sender: 'settings' };
  const addA = handlers.get('task-approval:add-rule')(settingsEvent, { accountId: ID_A, taskName: 'Breaking Cn Clips Watch' });
  assert.equal(addA.ok, true);
  assert.equal(handlers.get('task-approval:add-rule')({ sender: 'cloud' }, { accountId: ID_A, taskName: 'x' }).reason, 'untrusted_caller');
  assert.equal(handlers.get('task-approval:add-rule')(settingsEvent, { accountId: ID_B, taskName: 'Other Task' }).ok, true);
  assert.equal(broadcasts.length, 2);

  const rulesA = handlers.get('muse:task-approval-rules')({ sender: wcA }, { accountId: ID_A });
  assert.deepEqual(rulesA.rules.map((r) => r.taskName), ['Breaking Cn Clips Watch']);
  const rulesB = handlers.get('muse:task-approval-rules')({ sender: wcB }, { accountId: ID_B });
  assert.deepEqual(rulesB.rules.map((r) => r.taskName), ['Other Task']);
  assert.equal(handlers.get('muse:task-approval-rules')({ sender: wcB }, { accountId: ID_A }).ok, false);
  assert.equal(handlers.get('muse:task-approval-rules')({ sender: wcObserver }, { accountId: ID_A }).ok, false);

  // Observer / hidden background events are ignored even if they claim an account.
  listeners.get('muse:task-approval-state')({ sender: wcObserver }, {
    accountId: ID_A,
    pending: [{ taskName: 'Breaking Cn Clips Watch', fileType: 'zip', visibility: 'anyone_with_link', expiresInHours: 48, reason: 'rule_not_authorized', rememberable: true }],
  });
  listeners.get('muse:task-approval-decision')({ sender: wcObserver }, {
    accountId: ID_A, taskName: 'Breaking Cn Clips Watch', fileType: 'zip', visibility: 'anyone_with_link', expiresInHours: 48, decision: 'auto_approved', reason: 'rule_matched',
  });
  assert.equal(manager.stateSnapshot().pending.length, 0);
  assert.equal(manager.stateSnapshot().report.length, 0);

  listeners.get('muse:task-approval-state')({ sender: wcA }, {
    accountId: ID_A,
    pending: [{ taskName: 'Breaking Cn Clips Watch', fileType: 'zip', visibility: 'anyone_with_link', expiresInHours: 48, reason: 'rule_not_authorized', rememberable: true, fileName: 'leak.zip', publicLink: 'https://leak.invalid' }],
  });
  const pending = manager.stateSnapshot().pending;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].accountId, ID_A);
  assert.equal(pending[0].fileName, undefined);
  assert.equal(pending[0].publicLink, undefined);

  listeners.get('muse:task-approval-decision')({ sender: wcA }, {
    accountId: ID_A, taskName: 'Breaking Cn Clips Watch', fileType: 'zip', visibility: 'anyone_with_link', expiresInHours: 48, decision: 'auto_approved', reason: 'rule_matched',
    fileName: '20261228_CST_secret_CN.zip', publicLink: 'https://example.invalid/x',
  });
  const reportFile = path.join(dir, 'task-delivery-approval-report.json');
  const reportRaw = fs.readFileSync(reportFile, 'utf8');
  assert.doesNotMatch(reportRaw, /secret_CN\.zip|example\.invalid/);
  assert.equal(manager.stateSnapshot().pending.length, 0);
  assert.equal(manager.stateSnapshot().report.length, 1);
  assert.equal(manager.stateSnapshot().report[0].decision, 'auto_approved');

  const remove = handlers.get('task-approval:remove-rule')(settingsEvent, { accountId: ID_A, taskName: 'Breaking Cn Clips Watch' });
  assert.equal(remove.removed, true);
  assert.equal(handlers.get('muse:task-approval-rules')({ sender: wcA }, { accountId: ID_A }).rules.length, 0);
});

test('independent preload guards observer/hidden windows, validates Chinese visibility, and only clicks a matched card Allow', () => {
  const preload = read('desktop/preload-task-approval.cjs');
  assert.match(preload, /--muse-task-approval=/);
  assert.match(preload, /--muse-readonly-observer/);
  assert.match(preload, /--muse-hidden-background/);
  assert.match(preload, /if \(!PAGE_SCAN_ENABLED \|\| !TASK_APPROVAL_ENABLED \|\| READONLY_OBSERVER \|\| HIDDEN_BACKGROUND/);
  assert.match(preload, /SCOPE = 'zip-public-link-48h'/);
  assert.match(preload, /MAX_HOURS = 48/);
  assert.match(preload, /RESTRICTED_VISIBILITY_EN_RE/);
  assert.match(preload, /RESTRICTED_VISIBILITY_ZH_RE/);
  assert.match(preload, /return RESTRICTED_VISIBILITY_EN_RE\.test\(text\) \|\| RESTRICTED_VISIBILITY_ZH_RE\.test\(text\)/);
  assert.match(preload, /SENSITIVE_EN_RE\.test\(text\) \|\| SENSITIVE_ZH_RE\.test\(text\)/);
  assert.match(preload, /to\\s\+upload\\s\+this\\s\+file\\s\+and\\s\+create\\s\+a\\s\+public\\s\+link\\s\+for/);
  assert.match(preload, /允许\\s\*\(\[\^\?？\\n\]\+/);
  assert.match(preload, /data-muse-task-approval/);
  assert.match(preload, /autoApprovedCards/);
  assert.match(preload, /clickedAllowButtons/);
  assert.match(preload, /if \(canClick\)/);
  assert.match(preload, /rulesSet\.has\(normTaskKey\(info\.meta\.taskName\)\)/);
  assert.doesNotMatch(preload, /fileName:\s*info|publicLink:|content:/);
});

test('legacy global Allow skips the whole Needs review region and observer/hidden windows', () => {
  const legacy = read('desktop/preload-cloud.cjs');
  assert.match(legacy, /function isTaskReviewRegion\(el\)/);
  assert.match(legacy, /if \(isTaskReviewRegion\(el\)\) continue;/);
  assert.match(legacy, /A\\s\+task\\s\+needs\\s\+\(\?:your\\s\+\)\?review\|Needs\\s\+review/i);
  assert.match(legacy, /scheduled\\s\+task\|计划任务\|定时任务/);
  assert.match(legacy, /upload\\s\+this\\s\+file\|上传\(\?:此\|这个\|该\)\?文件/);
  assert.match(legacy, /public\\s\+link\|公开链接/);
  assert.match(legacy, /--muse-readonly-observer/);
  assert.match(legacy, /--muse-hidden-background/);
  assert.match(legacy, /process\.argv\.includes\('--muse-readonly-observer'\) \|\| process\.argv\.includes\('--muse-hidden-background'\)/);
  assert.match(legacy, /isAutoApprovedTaskCard/);
});

test('main process wires the independent preload and settings IPC without replacing legacy hooks', () => {
  const main = read('desktop/main.mjs');
  assert.match(main, /import \{ createTaskDeliveryApproval \} from '\.\/task-delivery-approval\.mjs'/);
  assert.match(main, /preload-task-approval\.cjs/);
  assert.match(main, /ses\.registerPreloadScript\(/);
  assert.match(main, /--muse-task-approval=/);
  assert.match(main, /taskApprovalAllowedWebContents/);
  assert.match(main, /isTaskApprovalAllowed: \(wc\) => Boolean\(wc && taskApprovalAllowedWebContents\.has\(wc\)\)/);
  assert.match(main, /function isTrustedSettingsSender\(event\)/);
  assert.match(main, /taskApproval\.register\(ipcMain\)/);
  assert.match(main, /taskApproval\.removeAccount\(account\.id\)/);

  const settingsPreload = read('desktop/preload-settings.cjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');
  assert.match(settingsPreload, /getTaskApprovalState: \(\) => ipcRenderer\.invoke\('task-approval:get-state'\)/);
  assert.match(settingsPreload, /addTaskApprovalRule: \(payload\) => ipcRenderer\.invoke\('task-approval:add-rule', payload\)/);
  assert.match(settingsPreload, /removeTaskApprovalRule: \(payload\) => ipcRenderer\.invoke\('task-approval:remove-rule', payload\)/);
  assert.match(settingsHtml, /id="task-approval-card"/);
  assert.match(settingsHtml, /id="task-approval-pending"/);
  assert.match(settingsHtml, /id="task-approval-rules"/);
  assert.match(settingsHtml, /id="task-approval-report"/);
  assert.match(settingsJs, /data-remember-account/);
  assert.match(settingsJs, /addTaskApprovalRule\(/);
  assert.match(settingsJs, /removeTaskApprovalRule\(/);
});
