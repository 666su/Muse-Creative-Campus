import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAMPUS_TASK_RECEIPT_SOURCE,
  CLOUD_ASSISTANT_SOURCE,
  CLOUD_ASSISTANT_STATUS,
  CloudAssistantStore,
  buildCloudAssistantView,
  mergeSyncResult,
  normalizeCloudAccountId,
  normalizePlainText,
  registerCloudAssistantIpc,
  sourceLabel,
  validateSyncRequest,
} from '../cloud-assistant.mjs';
import { createHiddenReadOnlyCloudWindow, isAllowedReadOnlyCloudUrl } from '../cloud-assistant-window.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const ID_A = 'a1111111-1111-4111-8111-111111111111';
const ID_B = 'b2222222-2222-4222-8222-222222222222';

function makeIpcHarness({ accounts, windows, mainWindow, createHidden } = {}) {
  const handlers = new Map();
  const ipcMain = {
    handle(channel, fn) { handlers.set(channel, fn); },
  };
  const accountList = accounts || [
    { id: ID_A, alias: '合成账号 A' },
    { id: ID_B, alias: '合成账号 B' },
  ];
  const accountsStore = {
    find(id) { return accountList.find((item) => item.id === id) || null; },
  };
  const cloudWindows = windows || new Map();
  let broadcast = [];
  const mainFrame = { url: 'http://127.0.0.1:47962/campus-overview.html?zone=company:c1' };
  const wc = {
    id: 1,
    isDestroyed: () => false,
    mainFrame,
    send: (channel, payload) => broadcast.push({ channel, payload }),
  };
  const targetWindow = mainWindow || { isDestroyed: () => false, webContents: wc };
  const trustedEvent = { sender: wc, senderFrame: mainFrame };
  const service = registerCloudAssistantIpc({
    ipcMain,
    accountsStore,
    cloudWindows,
    getMainWindow: () => targetWindow,
    getCampusOrigin: () => 'http://127.0.0.1:47962',
    createHiddenReadOnlyCloudWindow: createHidden,
  });
  return {
    service,
    call: (channel, event, payload) => {
      const actual = event?.trusted === true ? trustedEvent : event?.trusted === false ? { sender: {}, senderFrame: null } : event;
      return handlers.get(channel)(actual, payload);
    },
    broadcast: () => broadcast,
    trustedEvent,
    wc,
    mainFrame,
    setAccounts(list) { accountList.length = 0; accountList.push(...list); },
  };
}

function fakeWindow(execute, { onDestroy } = {}) {
  const win = {
    _destroyed: false,
    isDestroyed: () => win._destroyed,
    webContents: {
      isDestroyed: () => win._destroyed,
      executeJavaScript: execute,
    },
    destroy() {
      win._destroyed = true;
      if (typeof onDestroy === 'function') onDestroy(win);
    },
  };
  return win;
}

test('plain text normalization and source labels never turn receipts into cloud chat', () => {
  assert.equal(normalizePlainText('  <img src=x onerror=alert(1)>\n第二行\u0000  '), '<img src=x onerror=alert(1)>\n第二行');
  assert.equal(normalizePlainText('a\u0007b\u001bc'), 'abc');
  assert.equal(sourceLabel(CLOUD_ASSISTANT_SOURCE), 'Muse 云端助手消息（只读同步）');
  assert.equal(sourceLabel(CAMPUS_TASK_RECEIPT_SOURCE), '园区任务回执（独立来源，非云端聊天）');
  assert.match(sourceLabel('unknown-source'), /未知来源/);
  assert.notEqual(sourceLabel(CLOUD_ASSISTANT_SOURCE), sourceLabel(CAMPUS_TASK_RECEIPT_SOURCE));
  assert.equal(normalizeCloudAccountId(ID_A.toUpperCase()), ID_A);
  assert.equal(normalizeCloudAccountId('not-a-uuid'), null);
  assert.deepEqual(validateSyncRequest({ providerId: 'hark', accountUuid: ID_A }), { ok: false, reason: 'unsupported_provider' });
  assert.deepEqual(validateSyncRequest({ providerId: 'muse', accountUuid: 'bad' }), { ok: false, reason: 'invalid_account_uuid' });
});

test('cloud assistant store is process-memory-only and isolates account UUIDs', () => {
  const store = new CloudAssistantStore();
  assert.deepEqual(store.get(ID_A), null);
  store.set(ID_A, { status: 'ready', message: { text: '账号 A 的消息', source: 'cloud-assistant', syncedAt: 1000 } });
  store.set(ID_B, { status: 'ready', message: { text: '账号 B 的消息', source: 'cloud-assistant', syncedAt: 2000 } });
  assert.equal(store.get(ID_A).message.text, '账号 A 的消息');
  assert.equal(store.get(ID_B).message.text, '账号 B 的消息');
  assert.equal(store.get(ID_A).message.text.includes('B'), false);
  assert.throws(() => store.set('bad', { status: 'ready' }), /invalid account UUID/);
  store.remove(ID_A);
  assert.equal(store.get(ID_A), null);
  assert.ok(store.get(ID_B));
  const source = fs.readFileSync(path.join(root, 'desktop/cloud-assistant.mjs'), 'utf8');
  assert.equal(/writeFile|appendFile|createWriteStream/.test(source), false, 'cloud assistant cache must not write plaintext messages to disk');
  assert.equal(/from 'node:fs'|from "node:fs"/.test(source), false);
});

test('view distinguishes unbound/not-synced/login-required and preserves the last actually synced message', () => {
  assert.equal(buildCloudAssistantView({ accountExists: false }).status, 'login_required');
  assert.equal(buildCloudAssistantView({ accountExists: false }).reason, 'account_not_found');
  assert.equal(buildCloudAssistantView({ accountExists: true, record: null }).status, 'not_synced');
  const loginOnly = mergeSyncResult(null, { status: 'login_required', reason: 'login_page' }, 1000);
  const loginView = buildCloudAssistantView({ accountExists: true, record: loginOnly });
  assert.equal(loginView.status, 'login_required');
  assert.equal(loginView.message, null);
  assert.equal(loginView.reason, 'login_page');

  const ready = mergeSyncResult(null, { status: 'ready', text: '旧消息仍然真实已同步', messageAt: 900, syncedAt: 1000 }, 1000);
  assert.equal(buildCloudAssistantView({ accountExists: true, record: ready }).status, 'ready');
  const afterLogin = mergeSyncResult(ready, { status: 'login_required', reason: 'login_page' }, 2000);
  const view = buildCloudAssistantView({ accountExists: true, record: afterLogin });
  assert.equal(view.status, 'ready');
  assert.equal(view.message.text, '旧消息仍然真实已同步');
  assert.equal(view.loginRequired, true);
  assert.equal(view.reason, 'login_page');
});

test('IPC rejects untrusted callers and invalid account UUIDs; missing local account is login-required', async () => {
  const harness = makeIpcHarness();
  assert.deepEqual(await harness.call('campus:cloud-assistant-get', { trusted: false }, { providerId: 'muse', accountUuid: ID_A }), { ok: false, reason: 'untrusted_caller' });
  assert.deepEqual(await harness.call('campus:cloud-assistant-sync', { trusted: false }, { providerId: 'muse', accountUuid: ID_A }), { ok: false, reason: 'untrusted_caller' });
  assert.deepEqual(await harness.call('campus:cloud-assistant-get', { trusted: true }, { providerId: 'muse', accountUuid: 'not-a-uuid' }), { ok: false, reason: 'invalid_account_uuid' });
  const missing = await harness.call('campus:cloud-assistant-get', { trusted: true }, { providerId: 'muse', accountUuid: 'c3333333-3333-4333-8333-333333333333' });
  assert.equal(missing.ok, true);
  assert.equal(missing.state.status, 'login_required');
  assert.equal(missing.state.reason, 'account_not_found');
  const never = await harness.call('campus:cloud-assistant-get', { trusted: true }, { providerId: 'muse', accountUuid: ID_A });
  assert.equal(never.state.status, 'not_synced');

  // Strict sender checks: exact main-window webContents, exact main frame,
  // exact origin and the campus overview path (not a URL prefix match).
  const payload = { providerId: 'muse', accountUuid: ID_A };
  const wrongSender = { sender: { id: 2 }, senderFrame: harness.mainFrame };
  const wrongFrame = { sender: harness.wc, senderFrame: { url: harness.mainFrame.url } };
  assert.deepEqual(await harness.call('campus:cloud-assistant-get', wrongSender, payload), { ok: false, reason: 'untrusted_caller' });
  assert.deepEqual(await harness.call('campus:cloud-assistant-get', wrongFrame, payload), { ok: false, reason: 'untrusted_caller' });
  assert.deepEqual(await harness.call('campus:cloud-assistant-sync', wrongSender, payload), { ok: false, reason: 'untrusted_caller' });
  assert.deepEqual(await harness.call('campus:cloud-assistant-sync', wrongFrame, payload), { ok: false, reason: 'untrusted_caller' });
  for (const badUrl of [
    'https://evil.example/campus-overview.html',
    'http://127.0.0.1:47962.evil.example/campus-overview.html',
    'http://127.0.0.1:47962/other.html',
    'http://127.0.0.1:47962/campus-overview.html.evil',
    'http://user:pass@127.0.0.1:47962/campus-overview.html',
  ]) {
    harness.mainFrame.url = badUrl;
    assert.deepEqual(await harness.call('campus:cloud-assistant-get', harness.trustedEvent, payload), { ok: false, reason: 'untrusted_caller' }, badUrl);
    assert.deepEqual(await harness.call('campus:cloud-assistant-sync', harness.trustedEvent, payload), { ok: false, reason: 'untrusted_caller' }, badUrl);
  }
  harness.mainFrame.url = 'http://127.0.0.1:47962/campus-overview.html?zone=all#x';
  const trustedAgain = await harness.call('campus:cloud-assistant-get', harness.trustedEvent, payload);
  assert.equal(trustedAgain.ok, true);
});

test('sync reuses an already-open account window and never opens a visible cloud window', async () => {
  let executeCalls = 0;
  const windows = new Map();
  const harness = makeIpcHarness({ windows });
  const closed = await harness.call('campus:cloud-assistant-sync', { trusted: true }, { providerId: 'muse', accountUuid: ID_A });
  assert.equal(closed.ok, false);
  assert.equal(closed.reason, 'window_unavailable');
  assert.match(closed.error, /未打开可见云端窗口/);
  assert.equal(executeCalls, 0);

  const win = fakeWindow(async () => {
    executeCalls += 1;
    return { ok: true, status: 'ready', text: '实际同步到的助手消息', messageAt: '2026-12-28T05:00:00Z', source: 'cloud-assistant' };
  });
  windows.set(ID_A, win);
  const synced = await harness.call('campus:cloud-assistant-sync', { trusted: true }, { providerId: 'muse', accountUuid: ID_A });
  assert.equal(synced.ok, true);
  assert.equal(synced.state.status, 'ready');
  assert.equal(synced.state.message.text, '实际同步到的助手消息');
  assert.equal(synced.state.message.source, 'cloud-assistant');
  assert.equal(synced.state.message.sourceLabel, 'Muse 云端助手消息（只读同步）');
  assert.equal(synced.state.message.messageAt, Date.parse('2026-12-28T05:00:00Z'));
  assert.equal(executeCalls, 1);
  assert.equal(harness.broadcast().length, 1);
  assert.equal(harness.broadcast()[0].channel, 'cloud-assistant:changed');
  assert.equal(harness.broadcast()[0].payload.accountUuid, ID_A);

  const fetched = await harness.call('campus:cloud-assistant-get', { trusted: true }, { providerId: 'muse', accountUuid: ID_A });
  assert.equal(fetched.state.message.text, '实际同步到的助手消息');
  const other = await harness.call('campus:cloud-assistant-get', { trusted: true }, { providerId: 'muse', accountUuid: ID_B });
  assert.equal(other.state.status, 'not_synced');
});

test('no visible window: sync creates one short-lived hidden read-only window and destroys it', async () => {
  const windows = new Map();
  const destroyed = [];
  let created = 0;
  const hidden = fakeWindow(async () => ({
    ok: true, status: 'ready', text: '隐藏只读视图读到的助手消息', source: 'cloud-assistant',
  }), { onDestroy: (win) => destroyed.push(win) });
  const harness = makeIpcHarness({
    windows,
    createHidden: async (account) => {
      created += 1;
      assert.equal(account.id, ID_A);
      return { ok: true, window: hidden };
    },
  });
  const synced = await harness.call('campus:cloud-assistant-sync', { trusted: true }, { providerId: 'muse', accountUuid: ID_A });
  assert.equal(synced.ok, true);
  assert.equal(synced.state.message.text, '隐藏只读视图读到的助手消息');
  assert.equal(created, 1);
  assert.equal(destroyed.length, 1);
  assert.equal(hidden.isDestroyed(), true);
  assert.equal(windows.has(ID_A), false, 'sync must not register or open a visible cloud window');
});

test('hidden read-only window is show:false, denies popups/off-site navigation and disables approvals', async () => {
  const created = [];
  class FakeBrowserWindow {
    constructor(options) {
      this.options = options;
      this.handlers = new Map();
      this.destroyed = false;
      this.loaded = [];
      this.openHandler = null;
      this.webContents = {
        setWindowOpenHandler: (fn) => { this.openHandler = fn; },
        on: (event, fn) => {
          if (!this.handlers.has(event)) this.handlers.set(event, []);
          this.handlers.get(event).push(fn);
        },
      };
      created.push(this);
    }
    loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
    destroy() { this.destroyed = true; }
  }
  const prepared = [];
  const preloadCalls = [];
  const result = await createHiddenReadOnlyCloudWindow({ id: ID_A }, {
    BrowserWindow: FakeBrowserWindow,
    session: { fromPartition: (partition) => ({ partition }) },
    prepareAccountSession: async (account, ses) => {
      prepared.push({ accountId: account.id, partition: ses.partition });
      return { env: { timezone: 'Asia/Tokyo', locale: 'ja-JP', userAgent: 'Chrome' } };
    },
    popupWebPreferences: (partition, args) => ({ partition, preload: 'preload-cloud.cjs', additionalArguments: args }),
    cloudPreloadArgs: (env, accountId, options) => {
      preloadCalls.push({ env, accountId, options });
      return [
        '--muse-auto-approve=0',
        '--muse-task-approval=0',
        '--muse-readonly-observer',
        '--muse-hidden-background',
        `--muse-account-id=${accountId}`,
      ];
    },
    accountPartition: (id) => `persist:muse-${id}`,
    cloudUrl: 'https://muse.ai/',
  });
  assert.equal(result.ok, true);
  const win = created[0];
  assert.equal(win.options.show, false);
  assert.equal(win.options.skipTaskbar, true);
  assert.equal(win.options.paintWhenInitiallyHidden, true);
  assert.equal(win.options.webPreferences.backgroundThrottling, false);
  assert.equal(win.options.webPreferences.partition, `persist:muse-${ID_A}`);
  assert.deepEqual(prepared, [{ accountId: ID_A, partition: `persist:muse-${ID_A}` }]);
  assert.deepEqual(preloadCalls[0].options, {
    taskApproval: false, readonlyObserver: true, hiddenBackground: true, autoApprove: false,
  });
  const args = win.options.webPreferences.additionalArguments;
  assert.ok(args.includes('--muse-auto-approve=0'));
  assert.ok(args.includes('--muse-task-approval=0'));
  assert.ok(args.includes('--muse-readonly-observer'));
  assert.ok(args.includes('--muse-hidden-background'));
  assert.deepEqual(win.openHandler(), { action: 'deny' });
  assert.deepEqual(win.loaded, ['https://muse.ai/']);
  const navigate = win.handlers.get('will-navigate')[0];
  const redirect = win.handlers.get('will-redirect')[0];
  let allowedPrevented = false;
  navigate({ preventDefault: () => { allowedPrevented = true; } }, 'https://muse.ai/chat');
  assert.equal(allowedPrevented, false);
  let evilPrevented = false;
  navigate({ preventDefault: () => { evilPrevented = true; } }, 'https://evil.example/');
  assert.equal(evilPrevented, true);
  let redirectPrevented = false;
  redirect({ preventDefault: () => { redirectPrevented = true; } }, 'http://127.0.0.1:1/evil');
  assert.equal(redirectPrevented, true);
  assert.equal(isAllowedReadOnlyCloudUrl('https://muse.ai/chat', 'https://muse.ai/'), true);
  assert.equal(isAllowedReadOnlyCloudUrl('https://app.muse.ai/chat', 'https://muse.ai/'), true);
  assert.equal(isAllowedReadOnlyCloudUrl('http://127.0.0.1:47872/cloud', 'http://127.0.0.1:47872/cloud'), true);
  assert.equal(isAllowedReadOnlyCloudUrl('https://evil.example/', 'https://muse.ai/'), false);
  assert.equal(isAllowedReadOnlyCloudUrl('https://user:pass@muse.ai/', 'https://muse.ai/'), false);
  assert.equal(isAllowedReadOnlyCloudUrl('http://muse.ai/', 'https://muse.ai/'), false);
});

test('same account UUID has only one sync in flight; a deleted account is never written back', async () => {
  const resolvers = [];
  const windows = new Map();
  let created = 0;
  let executeCalls = 0;
  const harness = makeIpcHarness({
    windows,
    createHidden: async () => {
      created += 1;
      return {
        ok: true,
        window: fakeWindow(() => {
          executeCalls += 1;
          return new Promise((resolve) => { resolvers.push(resolve); });
        }),
      };
    },
  });
  const first = harness.call('campus:cloud-assistant-sync', { trusted: true }, { providerId: 'muse', accountUuid: ID_A });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const second = harness.call('campus:cloud-assistant-sync', { trusted: true }, { providerId: 'muse', accountUuid: ID_A });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(created, 1, 'concurrent syncs for the same UUID share one hidden view');
  assert.equal(executeCalls, 1, 'concurrent syncs for the same UUID share one read');
  assert.equal(resolvers.length, 1);
  resolvers[0]({ ok: true, status: 'ready', text: '唯一的同步结果', source: 'cloud-assistant' });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(a.state.message.text, '唯一的同步结果');
  assert.equal(b.state.message.text, '唯一的同步结果');

  // Delete account B while its hidden sync is in flight.
  let slowResolve;
  let destroyed = 0;
  const harness2 = makeIpcHarness({
    windows,
    createHidden: async () => ({
      ok: true,
      window: fakeWindow(() => new Promise((resolve) => { slowResolve = resolve; }), { onDestroy: () => { destroyed += 1; } }),
    }),
  });
  const pending = harness2.call('campus:cloud-assistant-sync', { trusted: true }, { providerId: 'muse', accountUuid: ID_B });
  await new Promise((resolve) => setTimeout(resolve, 5));
  harness2.setAccounts([{ id: ID_A, alias: '合成账号 A' }]);
  slowResolve({ ok: true, status: 'ready', text: '删除后的消息不应缓存', source: 'cloud-assistant' });
  const deleted = await pending;
  assert.equal(deleted.ok, false);
  assert.equal(deleted.reason, 'account_deleted');
  assert.equal(destroyed, 1, 'hidden window is destroyed even when the account was deleted');
  const afterDelete = await harness2.call('campus:cloud-assistant-get', { trusted: true }, { providerId: 'muse', accountUuid: ID_B });
  assert.equal(afterDelete.state.status, 'login_required');
  assert.equal(afterDelete.state.reason, 'account_not_found');
});
