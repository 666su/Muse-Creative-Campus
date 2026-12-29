import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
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
const require = createRequire(import.meta.url);
const taskCardAnalysis = require(path.join(root, 'desktop/preload-task-delivery-analysis.cjs'));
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
  const analysis = read('desktop/preload-task-delivery-analysis.cjs');
  assert.match(preload, /--muse-task-approval=/);
  assert.match(preload, /--muse-background-auto-approve=/);
  assert.match(preload, /--muse-readonly-observer/);
  assert.match(preload, /--muse-hidden-background/);
  assert.match(preload, /__museTaskDeliveryAnalysis/);
  assert.match(preload, /if \(!PAGE_SCAN_ENABLED \|\| READONLY_OBSERVER \|\| HIDDEN_BACKGROUND/);
  assert.match(preload, /BACKGROUND_MODE_ELIGIBLE/);
  assert.match(preload, /window\.top === window && !window\.opener/);
  assert.match(preload, /autoApproveEnabled/);
  assert.match(preload, /backgroundSettingEnabled/);
  assert.match(analysis, /SCOPE = 'zip-public-link-48h'/);
  assert.match(analysis, /MAX_HOURS = 48/);
  assert.match(analysis, /RESTRICTED_VISIBILITY_EN_RE/);
  assert.match(analysis, /RESTRICTED_VISIBILITY_ZH_RE/);
  assert.match(analysis, /RESTRICTED_VISIBILITY_EN_RE\.test\(value\) \|\| RESTRICTED_VISIBILITY_ZH_RE\.test\(value\)/);
  assert.match(analysis, /SENSITIVE_EN_RE\.test\(value\) \|\| SENSITIVE_ZH_RE\.test\(value\)/);
  assert.match(analysis, /to\\s\+upload\\s\+this\\s\+file\\s\+and\\s\+create\\s\+a\\s\+public\\s\+link\\s\+for/);
  assert.match(analysis, /允许\\s\*\(\[\^\?？\\n\]\+/);
  assert.match(analysis, /normalizeSeparators/);
  assert.match(analysis, /account\|accounts/);
  assert.match(analysis, /VIDEO_EXTENSIONS/);
  assert.match(analysis, /BACKGROUND_EXTENSIONS/);
  assert.match(preload, /data-muse-task-approval/);
  assert.match(preload, /data-muse-task-upload-auto-approved/);
  assert.match(preload, /autoApprovedCards/);
  assert.match(preload, /clickedAllowButtons/);
  assert.match(preload, /if \(canClick\)/);
  assert.match(preload, /rulesSet\.has\(normTaskKey\(info\.meta\.taskName\)\)/);
  assert.doesNotMatch(preload, /fileName:\s*info|publicLink:|content:/);
});

test('shared card analysis accepts only one matching public video/ZIP and rejects sensitive or ambiguous cards', () => {
  const TASK = 'Breaking Cn Clips Watch';
  const base = (overrides = {}) => {
    const values = Object.assign({
      questionTask: TASK,
      detailTask: TASK,
      question: `Allow Jason to upload this file and create a public link for ${TASK}?`,
      detail: `This is for the scheduled task “${TASK}”.`,
      file: 'runway10-full.mp4',
      visibility: 'Anyone with the link can access this file',
      expiry: 'Expires In 48 hr',
    }, overrides);
    return `Needs review ${values.question} ${values.detail} File ${values.file} Size 12.4 MB Visibility ${values.visibility} ${values.expiry} Allow Deny`;
  };
  const reason = (text, mode = 'background') => {
    const result = taskCardAnalysis.analyzeTaskCardText(text, { mode });
    return result ? result.reason : null;
  };

  assert.equal(reason(base()), 'ok');
  assert.equal(reason(base({ file: 'archive.zip' })), 'ok');
  assert.equal(reason(base({ file: 'archive.zip' }), 'visible'), 'ok');
  assert.equal(reason(base(), 'visible'), 'file_not_zip');

  // Sensitive words must still match when a file name uses separators such as
  // account_password.zip (the old \bpassword\b check missed the underscore).
  assert.equal(reason(base({ file: 'account_password.zip' })), 'sensitive_request');
  assert.equal(reason(base({ file: 'account-password.mp4' })), 'sensitive_request');
  assert.equal(reason(base({ file: 'account.settings.zip' })), 'sensitive_request');
  assert.equal(reason(base({ detail: `This is for the scheduled task “${TASK}”. Pay the finance invoice.` })), 'sensitive_request');
  assert.equal(reason(base({ detail: `This is for the scheduled task “${TASK}”. 删除文件` })), 'sensitive_request');

  assert.equal(reason(base({ file: 'report.pdf' })), 'file_not_supported');
  assert.equal(reason(base({ file: 'clip.mp4 notes.pdf' })), 'multiple_files');
  assert.equal(reason(base({ file: 'clip.mp4 archive.zip' })), 'multiple_files');
  assert.equal(reason(base({ file: 'unknown' })), 'missing_file');
  assert.equal(reason(base({ detailTask: 'Other Task', detail: 'This is for the scheduled task “Other Task”.' })), 'task_name_mismatch');
  assert.equal(reason(base({ detail: '' })), 'missing_task_detail');
  assert.equal(reason(base({ visibility: 'Anyone with the link can access this file (Only you can access)' })), 'visibility_not_public');
  assert.equal(reason(base({ visibility: 'Only you can access this file' })), 'visibility_not_public');
  assert.equal(reason(base({ expiry: 'Expires In 48.5 hr' })), 'expiry_exceeds_48h');
  // Compare the unrounded value: 48.004 must not round down to 48 and pass.
  assert.equal(reason(base({ expiry: 'Expires In 48.004 hr' })), 'expiry_exceeds_48h');
  assert.equal(reason(base({ expiry: 'Expires In 48.001 hours' })), 'expiry_exceeds_48h');
  assert.equal(reason(base({ expiry: 'Expires In 2881 min' })), 'expiry_exceeds_48h');
  assert.equal(reason(base({ expiry: 'Expires In 72 hr' })), 'expiry_exceeds_48h');
  assert.equal(reason(base({ expiry: 'Expires In 0 hr' })), 'expiry_invalid');
  assert.equal(reason(base({ expiry: 'Expires In 48 hx' })), 'expiry_missing_or_unlimited');
  assert.equal(reason(base({ expiry: 'Expires In 48 hr (Expired)' })), 'expiry_expired');
  assert.equal(reason(base({ expiry: 'Expires In 48 hr, not valid' })), 'expiry_expired');
  assert.equal(reason(base({ expiry: 'Expires In 48 hr, 已过期' })), 'expiry_expired');
  assert.equal(reason(base({ expiry: 'Expires In 48 hr, but Expiration: 72 hr' })), 'expiry_ambiguous');
  assert.equal(reason(base({ expiry: 'Expires In 48 hr / Never expires' })), 'expiry_missing_or_unlimited');
  assert.equal(reason(base({ expiry: 'Never' })), 'expiry_missing_or_unlimited');
  assert.equal(reason(base({ expiry: '' })), 'expiry_missing_or_unlimited');
  assert.equal(reason(base({ visibility: 'Anyone with the link can access this file, not public' })), 'visibility_not_public');
  assert.equal(reason(base({ visibility: 'Anyone with the link can access this file, 不公开' })), 'visibility_not_public');
  assert.equal(taskCardAnalysis.analyzeTaskCardText(base({ expiry: 'Expires In 48.004 hr' }), { mode: 'background' }).meta.expiresInHours, 48);
  assert.equal(reason(base({ question: `Allow Jason to upload this file and create a public link for ${TASK}? Allow Jason to upload this file and create a public link for Other Task?` })), 'ambiguous_upload_question');
  assert.equal(reason(`${base()} This is for the scheduled task “Other Task”.`), 'ambiguous_task_detail');
  assert.equal(reason('Allow Jason to upload this file and create a public link for Breaking Watch? This is for the scheduled task “Breaking Watch”. 财务 invoice. File x.zip Visibility Anyone with the link can access this file Expires In 48 hr'), 'sensitive_request');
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
  assert.match(main, /preload-task-delivery-analysis\.cjs/);
  assert.match(main, /ses\.registerPreloadScript\(/);
  assert.match(main, /--muse-task-approval=/);
  assert.match(main, /options\.background === true && options\.autoApprove !== false/);
  assert.match(main, /function popupPreloadArgs\(preloadArgs\)/);
  assert.match(main, /backgroundAutoApproveIds\.has\(accountId\) && !win\.isVisible\(\)/);
  assert.match(main, /backgroundAutoApproveIds\.delete\(account\.id\)/);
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
