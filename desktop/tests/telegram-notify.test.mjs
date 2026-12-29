import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TELEGRAM_API_BASE,
  TELEGRAM_CALLBACK_TTL_MS,
  TelegramTokenStore,
  buildPromptReplyMarkup,
  createTelegramNotifier,
  formatTelegramPromptMessage,
  formatTelegramTestMessage,
  isTelegramCallbackApiBaseSecure,
  isTelegramPrivateChatId,
  normalizeTelegramToken,
  parseChatIds,
  redactSecrets,
  resolveTelegramApiBase,
  resolveTelegramProxyUrl,
  sendTelegramText,
  splitTextChunks,
} from '../telegram-notify.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function fakeSafeStorage({ available = true, shouldReEncrypt = false } = {}) {
  return {
    available,
    encryptCalls: 0,
    decryptCalls: 0,
    async isAsyncEncryptionAvailable() {
      return this.available;
    },
    async encryptStringAsync(plainText) {
      this.encryptCalls += 1;
      return Buffer.from(`FAKE-ENC:${Buffer.from(String(plainText), 'utf8').toString('base64')}`, 'utf8');
    },
    async decryptStringAsync(buffer) {
      this.decryptCalls += 1;
      const text = Buffer.from(buffer).toString('utf8');
      if (!text.startsWith('FAKE-ENC:')) throw new Error('bad ciphertext');
      return {
        result: Buffer.from(text.slice('FAKE-ENC:'.length), 'base64').toString('utf8'),
        shouldReEncrypt,
      };
    },
  };
}

function tempTokenStore(backend) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-telegram-token-'));
  const file = path.join(dir, 'telegram-bot-token.json');
  return {
    dir,
    file,
    store: new TelegramTokenStore(file, backend),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('Telegram config validation parses chat ids, API base, proxy and chunks', () => {
  assert.deepEqual(
    parseChatIds('123456, -1001234567890；@my_channel\n123456'),
    ['123456', '-1001234567890', '@my_channel'],
  );
  assert.deepEqual(parseChatIds('  , ;  '), []);
  assert.throws(() => parseChatIds(Array.from({ length: 11 }, (_, index) => String(index)).join(',')), /最多填写 10 个/);

  assert.equal(resolveTelegramApiBase(''), DEFAULT_TELEGRAM_API_BASE);
  assert.equal(resolveTelegramApiBase('https://api.telegram.org/'), 'https://api.telegram.org');
  assert.equal(resolveTelegramApiBase('http://127.0.0.1:8081/proxy/'), 'http://127.0.0.1:8081/proxy');
  assert.throws(() => resolveTelegramApiBase('https://t.me/example_bot'), /Bot API 地址/);
  assert.throws(() => resolveTelegramApiBase('https://web.telegram.org/k/'), /Bot API 地址/);
  assert.throws(() => resolveTelegramApiBase('ftp://api.telegram.org'), /http:\/\/ 或 https:\/\//);
  assert.throws(() => resolveTelegramApiBase('https://user:pass@api.telegram.org'), /不能包含用户名或密码/);
  assert.throws(() => resolveTelegramApiBase('https://api.telegram.org/?x=1'), /查询参数或片段/);
  assert.equal(isTelegramPrivateChatId('42'), true);
  assert.equal(isTelegramPrivateChatId(42), true);
  assert.equal(isTelegramPrivateChatId('-1001234567890'), false);
  assert.equal(isTelegramPrivateChatId('@my_channel'), false);
  assert.equal(isTelegramPrivateChatId('0'), false);
  assert.equal(isTelegramCallbackApiBaseSecure('https://api.telegram.org'), true);
  assert.equal(isTelegramCallbackApiBaseSecure('https://bot-api.example'), true);
  assert.equal(isTelegramCallbackApiBaseSecure('http://127.0.0.1:8081/proxy'), true);
  assert.equal(isTelegramCallbackApiBaseSecure('http://localhost:8081'), true);
  assert.equal(isTelegramCallbackApiBaseSecure('http://[::1]:8081'), true);
  assert.equal(isTelegramCallbackApiBaseSecure('http://192.168.1.10:8081'), false);
  assert.equal(isTelegramCallbackApiBaseSecure('http://example.com'), false);
  assert.equal(isTelegramCallbackApiBaseSecure('http://127.0.0.1.example.com'), false);

  assert.equal(resolveTelegramProxyUrl(''), '');
  assert.equal(resolveTelegramProxyUrl('http://127.0.0.1:7890/'), 'http://127.0.0.1:7890');
  assert.equal(resolveTelegramProxyUrl('http://user:pass@127.0.0.1:7890'), 'http://user:pass@127.0.0.1:7890');
  assert.throws(() => resolveTelegramProxyUrl('socks5://127.0.0.1:1080'), /只支持 http:\/\/ 或 https:\/\//);
  assert.throws(() => normalizeTelegramToken('123:abc def'), /格式无效/);
  assert.equal(normalizeTelegramToken('  123:abc  '), '123:abc');
  assert.equal(redactSecrets('POST /bot123:abc/sendMessage failed', ['123:abc']), 'POST /bot***/sendMessage failed');

  const text = 'x'.repeat(5000);
  const chunks = splitTextChunks(text, 4000);
  assert.equal(chunks.length, 2);
  assert.equal(chunks.map((chunk) => [...chunk].length).reduce((sum, count) => sum + count, 0), 5000);
  assert.ok(chunks.every((chunk) => [...chunk].length <= 4000));
});

test('Telegram prompt message includes decision context only when preview is enabled', () => {
  const prompt = {
    type: 'choice',
    title: '请选择发布哪个版本',
    options: [{ label: '版本 A' }, { label: '版本 B' }],
  };
  const full = formatTelegramPromptMessage({ alias: '账号甲', prompt, includePreview: true });
  assert.match(full, /账号甲/);
  assert.match(full, /等待你选择/);
  assert.match(full, /请选择发布哪个版本/);
  assert.doesNotMatch(full, /版本 A/);
  assert.match(full, /点击下方按钮/);
  assert.match(full, /等待 Muse 页面确认/);

  const markup = buildPromptReplyMarkup(prompt, 'abc123');
  assert.deepEqual(markup.inline_keyboard, [
    [{ text: '版本 A', callback_data: 'mcc:abc123:0' }],
    [{ text: '版本 B', callback_data: 'mcc:abc123:1' }],
  ]);
  assert.ok(Buffer.byteLength(markup.inline_keyboard[0][0].callback_data) <= 64);

  const approval = formatTelegramPromptMessage({
    alias: '账号乙',
    prompt: { type: 'approval', title: '允许任务上传文件', options: [{ label: 'Allow once' }, { label: 'Deny' }] },
    includePreview: true,
  });
  assert.match(approval, /等待你授权/);
  assert.doesNotMatch(approval, /Allow once \/ Deny/);
  assert.deepEqual(
    buildPromptReplyMarkup({
      options: [{ label: 'Allow once' }, { label: 'Deny' }],
    }, 'tok').inline_keyboard.map((row) => row[0].text),
    ['Allow once', 'Deny'],
  );

  const minimal = formatTelegramPromptMessage({ alias: '账号甲', prompt, includePreview: false });
  assert.match(minimal, /账号甲/);
  assert.doesNotMatch(minimal, /请选择发布哪个版本/);
  assert.doesNotMatch(minimal, /版本 A/);
  assert.match(minimal, /点击下方按钮/);
  const plain = formatTelegramPromptMessage({ alias: '账号甲', prompt, includePreview: true, actionable: false });
  assert.match(plain, /版本 A \/ 版本 B/);
  assert.match(plain, /请打开桌面端的「待处理」页处理/);
  assert.match(plain, /不会替你选择或授权/);
  const longTitle = '这是很长的事项说明'.repeat(40);
  const longOption = '把09号v2成片上传到artifact relay并通知douyin，同时更新09号计划任务提示词、回执模板和后续交付说明，并同步相关经理与成员';
  assert.ok([...longOption].length > 64);
  const longPrompt = {
    type: 'choice',
    title: longTitle,
    options: [{ label: longOption }, { label: '只更新计划任务提示词' }],
  };
  const longText = formatTelegramPromptMessage({ alias: '账号丙', prompt: longPrompt, includePreview: true });
  assert.ok(longText.includes(longTitle), 'long title must not be truncated');
  assert.ok(longText.includes(longOption), 'long option must be written in full in the message body');
  assert.match(longText, /1\. 把09号v2成片/);
  const longMarkup = buildPromptReplyMarkup(longPrompt, 'tok');
  assert.deepEqual(longMarkup.inline_keyboard.map((row) => row[0].text), ['选项 1', '选项 2']);
  assert.ok(longMarkup.inline_keyboard.every((row) => [...row[0].text].length <= 64));

  assert.match(formatTelegramTestMessage(true), /已连通/);
  assert.doesNotMatch(formatTelegramTestMessage(false), /等待你选择或授权/);
});

test('sendTelegramText posts to each chat and chunk, and redacts the bot token on errors', async () => {
  const calls = [];
  const transport = async (request) => {
    calls.push(request);
    return { status: 200, text: '{"ok":true,"result":{}}' };
  };
  const result = await sendTelegramText({
    token: '123456:SyntheticToken-ABC',
    chatIds: '42, 43',
    apiBase: 'http://127.0.0.1:9999',
    proxyUrl: '',
  }, 'hello', { transport });
  assert.equal(result.sent, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'http://127.0.0.1:9999/bot123456:SyntheticToken-ABC/sendMessage');
  assert.equal(JSON.parse(calls[0].body).chat_id, '42');
  assert.equal(JSON.parse(calls[1].body).chat_id, '43');
  assert.equal(JSON.parse(calls[0].body).disable_web_page_preview, true);

  const failing = async (request) => {
    if (request.url.includes('/bot123456:SyntheticToken-ABC/')) {
      throw new Error(`connect failed for ${request.url}`);
    }
    return { status: 200, text: '{"ok":true}' };
  };
  let caught;
  try {
    await sendTelegramText({
      token: '123456:SyntheticToken-ABC',
      chatIds: '42',
      apiBase: 'http://127.0.0.1:9999',
    }, 'hello', { transport: failing });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught);
  assert.doesNotMatch(caught.message, /SyntheticToken-ABC/);
  assert.match(caught.message, /\/bot\*\*\*\//);

  const rejected = async () => ({
    status: 400,
    text: '{"ok":false,"description":"Bad Request: chat not found"}',
  });
  await assert.rejects(() => sendTelegramText({
    token: '123456:SyntheticToken-ABC',
    chatIds: '42',
    apiBase: 'http://127.0.0.1:9999',
  }, 'hello', { transport: rejected }), /HTTP 400.*chat not found/);
});

test('TelegramTokenStore encrypts, reloads, re-encrypts and removes without plaintext on disk', async () => {
  const marker = '123456:SyntheticTelegramToken-Marker-91';
  const backend = fakeSafeStorage({ shouldReEncrypt: true });
  const { file, store, cleanup } = tempTokenStore(backend);
  try {
    assert.equal(store.has(), false);
    assert.equal(await store.get(), null);
    await store.set(marker);
    assert.equal(store.has(), true);
    const rawFile = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(rawFile, /SyntheticTelegramToken-Marker-91/);
    assert.equal(backend.encryptCalls, 1);

    const reloaded = new TelegramTokenStore(file, backend);
    assert.equal(await reloaded.get(), marker);
    assert.equal(backend.encryptCalls, 2);
    assert.equal(await reloaded.remove(), true);
    assert.equal(await reloaded.remove(), false);
    assert.equal(reloaded.has(), false);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /SyntheticTelegramToken-Marker-91/);
  } finally {
    cleanup();
  }

  const unavailable = fakeSafeStorage({ available: false });
  const second = tempTokenStore(unavailable);
  try {
    await assert.rejects(() => second.store.set(marker), /系统安全存储当前不可用[\s\S]*不会以明文保存/);
    assert.equal(fs.existsSync(second.file), false);
    assert.equal(second.store.has(), false);
  } finally {
    second.cleanup();
  }

  const good = fakeSafeStorage();
  const third = tempTokenStore(good);
  try {
    await third.store.set(marker);
    const data = JSON.parse(fs.readFileSync(third.file, 'utf8'));
    data.token = Buffer.from('not-a-valid-ciphertext').toString('base64');
    fs.writeFileSync(third.file, JSON.stringify(data));
    const broken = new TelegramTokenStore(third.file, good);
    let caught;
    try { await broken.get(); } catch (error) { caught = error; }
    assert.match(caught.message, /无法解密 Telegram Bot Token[\s\S]*重新填写 Token/);
    assert.doesNotMatch(caught.message, /SyntheticTelegramToken-Marker-91/);
    assert.doesNotMatch(caught.message, /not-a-valid-ciphertext/);
  } finally {
    third.cleanup();
  }
});

test('notifier sends each new pending prompt once, prunes resolved prompts, and suppresses previews when asked', async () => {
  const settings = {
    telegramNotifyEnabled: true,
    telegramChatIds: '42',
    telegramApiBase: '',
    telegramProxyUrl: '',
    telegramIncludePreview: true,
  };
  const sent = [];
  const edited = [];
  const transport = async (request) => {
    const method = request.url.split('/').pop();
    const body = JSON.parse(request.body || '{}');
    if (method === 'sendMessage') {
      sent.push(body);
      return {
        status: 200,
        text: JSON.stringify({ ok: true, result: { message_id: 100 + sent.length, chat: { id: Number(body.chat_id) } } }),
      };
    }
    if (method === 'editMessageText') {
      edited.push(body);
      return { status: 200, text: '{"ok":true,"result":true}' };
    }
    return { status: 200, text: '{"ok":true,"result":true}' };
  };
  const tokenStore = {
    has: () => true,
    get: async () => '123456:SyntheticToken-ABC',
    set: async () => true,
  };
  const notifier = createTelegramNotifier({
    tokenStore,
    getSettings: () => settings,
    transport,
    retryDelaysMs: [],
  });
  const list = [{
    accountId: 'account-a',
    alias: '账号甲',
    prompts: [{
      id: 'p1',
      type: 'choice',
      title: '请选择发布哪个版本',
      options: [{ label: '版本 A' }, { label: '版本 B' }],
    }],
  }];
  try {
    await notifier.sync(list);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /账号甲/);
    assert.match(sent[0].text, /请选择发布哪个版本/);
    assert.doesNotMatch(sent[0].text, /版本 A/);
    assert.deepEqual(
      sent[0].reply_markup.inline_keyboard.map((row) => row[0].text),
      ['版本 A', '版本 B'],
    );

    await notifier.sync(list);
    assert.equal(sent.length, 1, 'same pending prompt must not be pushed twice');

    await notifier.sync([]);
    await notifier.sync(list);
    assert.equal(sent.length, 2, 'a prompt that disappeared and reappeared is a new decision');
    assert.notEqual(sent[0].reply_markup.inline_keyboard[0][0].callback_data, sent[1].reply_markup.inline_keyboard[0][0].callback_data);

    const withSecond = [{
      accountId: 'account-a',
      alias: '账号甲',
      prompts: [
        ...list[0].prompts,
        {
          id: 'p2',
          type: 'approval',
          title: '允许任务上传文件',
          options: [{ label: 'Allow once' }, { label: 'Deny' }],
        },
      ],
    }];
    await notifier.sync(withSecond);
    assert.equal(sent.length, 3, 'only the newly added prompt is pushed');
    assert.match(sent[2].text, /等待你授权/);
    assert.deepEqual(
      sent[2].reply_markup.inline_keyboard.map((row) => row[0].text),
      ['Allow once', 'Deny'],
    );
    assert.equal(notifier.getPublicState().pendingCount, 2);

    settings.telegramIncludePreview = false;
    await notifier.sync([]);
    await notifier.sync(withSecond);
    assert.equal(sent.length, 5);
    assert.doesNotMatch(sent[3].text, /允许任务上传文件/);
    assert.doesNotMatch(sent[4].text, /请选择发布哪个版本/);
    assert.equal(sent[3].reply_markup.inline_keyboard.length, 2);
    assert.equal(sent[4].reply_markup.inline_keyboard.length, 2);
    assert.ok(edited.some((edit) => Array.isArray(edit.reply_markup?.inline_keyboard) && edit.reply_markup.inline_keyboard.length === 0));
  } finally {
    notifier.dispose();
  }
});

test('notifier saveConfig encrypts the token, never puts it in settings, and test sends a test message', async () => {
  const settings = {
    telegramNotifyEnabled: false,
    telegramChatIds: '',
    telegramApiBase: '',
    telegramProxyUrl: '',
    telegramIncludePreview: true,
  };
  const tokenState = { token: '' };
  const tokenStore = {
    has: () => Boolean(tokenState.token),
    set: async (value) => { tokenState.token = value; return true; },
    get: async () => tokenState.token || null,
  };
  const sent = [];
  const transport = async (request) => {
    sent.push(request);
    return { status: 200, text: '{"ok":true}' };
  };
  const notifier = createTelegramNotifier({
    tokenStore,
    getSettings: () => settings,
    saveSettings: () => {},
    transport,
    retryDelaysMs: [],
  });
  try {
    await assert.rejects(() => notifier.saveConfig({ enabled: true, chatIds: '42' }), /Bot Token/);
    await assert.rejects(() => notifier.saveConfig({
      enabled: true,
      botToken: '123456:SyntheticToken-ABC',
      chatIds: '',
    }), /Chat ID/);
    const state = await notifier.saveConfig({
      enabled: true,
      botToken: '123456:SyntheticToken-ABC',
      chatIds: '42, 43',
      apiBase: 'https://api.telegram.org/',
      proxyUrl: 'http://127.0.0.1:7890',
      includePreview: false,
    });
    assert.equal(tokenState.token, '123456:SyntheticToken-ABC');
    assert.equal(JSON.stringify(settings).includes('SyntheticToken-ABC'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(settings, 'botToken'), false);
    assert.equal(state.hasToken, true);
    assert.equal(state.configured, true);
    assert.equal(state.chatIds, '42, 43');
    assert.equal(state.apiBase, '');
    assert.equal(state.proxyUrl, 'http://127.0.0.1:7890');
    assert.equal(state.includePreview, false);
    assert.equal(settings.telegramNotifyEnabled, true);
    assert.equal(settings.telegramIncludePreview, false);

    await notifier.test({
      botToken: '999999:TypedToken-XYZ',
      chatIds: '42',
      apiBase: '',
      proxyUrl: '',
      includePreview: true,
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /\/bot999999:TypedToken-XYZ\/sendMessage$/);
    assert.match(JSON.parse(sent[0].body).text, /测试/);

    await notifier.test({ chatIds: '42', apiBase: '', proxyUrl: '', includePreview: false });
    assert.equal(sent.length, 2);
    assert.match(sent[1].url, /\/bot123456:SyntheticToken-ABC\/sendMessage$/);

    const failing = createTelegramNotifier({
      tokenStore,
      getSettings: () => settings,
      transport: async (request) => { throw new Error(`failed ${request.url}`); },
      retryDelaysMs: [],
    });
    try {
      await assert.rejects(() => failing.test({
        botToken: '777777:SecretToken-Marker',
        chatIds: '42',
        apiBase: '',
        proxyUrl: '',
      }), (error) => {
        assert.doesNotMatch(error.message, /SecretToken-Marker/);
        assert.match(error.message, /\/bot\*\*\*\//);
        return true;
      });
    } finally {
      failing.dispose();
    }
  } finally {
    notifier.dispose();
  }
});

test('notifier retries a failed push and clears the error after success', async () => {
  const settings = {
    telegramNotifyEnabled: true,
    telegramChatIds: '42',
    telegramApiBase: '',
    telegramProxyUrl: '',
    telegramIncludePreview: true,
  };
  let attempts = 0;
  const timers = [];
  const transport = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('temporary network failure');
    return { status: 200, text: '{"ok":true}' };
  };
  const notifier = createTelegramNotifier({
    tokenStore: {
      has: () => true,
      get: async () => '123456:SyntheticToken-ABC',
    },
    getSettings: () => settings,
    transport,
    retryDelaysMs: [1000, 5000],
    setTimeoutFn: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer) => { timer.cleared = true; },
  });
  const list = [{
    accountId: 'account-a',
    alias: '账号甲',
    prompts: [{ id: 'p1', type: 'choice', title: '选择', options: [{ label: 'A' }, { label: 'B' }] }],
  }];
  try {
    await notifier.sync(list);
    assert.equal(attempts, 1);
    assert.match(notifier.getPublicState().lastError, /temporary network failure/);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].delay, 1000);
    assert.equal(timers[0].cleared, false);

    timers[0].fn();
    await notifier.sync(list);
    assert.equal(attempts, 2);
    assert.equal(notifier.getPublicState().lastError, '');
    assert.ok(notifier.getPublicState().lastSentAt > 0);
    assert.equal(timers.length, 1);
  } finally {
    notifier.dispose();
  }
});

test('Telegram push is wired into the Electron shell and settings window', () => {
  const main = read('desktop/main.mjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');
  const preloadSettings = read('desktop/preload-settings.cjs');
  const transport = read('desktop/telegram-transport.mjs');

  assert.match(main, /import \{[\s\S]*?createTelegramNotifier,[\s\S]*?TelegramTokenStore,[\s\S]*?\} from '\.\/telegram-notify\.mjs'/);
  assert.match(main, /import \{ createElectronTelegramTransport \} from '\.\/telegram-transport\.mjs'/);
  assert.match(main, /new TelegramTokenStore\([\s\S]*telegram-bot-token\.json/);
  assert.match(main, /ipcMain\.handle\('telegram:get-state'/);
  assert.match(main, /ipcMain\.handle\('telegram:save'/);
  assert.match(main, /ipcMain\.handle\('telegram:test'/);
  assert.match(main, /telegramNotifier\.sync\(list\)/);
  assert.match(main, /telegramNotifier\.sync\(buildPendingPromptList\(\)\)/);
  assert.match(main, /onChoosePrompt: \(payload\) => choosePendingPrompt\(payload\)/);
  assert.match(main, /telegramNotifier\.ensurePolling\(\)/);
  assert.match(main, /telegramNotifier\?\.dispose\?\.\(\)/);

  assert.match(settingsHtml, /id="telegram-card"/);
  assert.match(settingsHtml, /id="telegram-enabled" type="checkbox"/);
  assert.match(settingsHtml, /id="telegram-token"[^>]*type="password"/);
  assert.match(settingsHtml, /id="telegram-chat-ids"/);
  assert.match(settingsHtml, /id="telegram-api-base"/);
  assert.match(settingsHtml, /id="telegram-proxy"/);
  assert.match(settingsHtml, /id="telegram-save"/);
  assert.match(settingsHtml, /id="telegram-test"/);
  assert.match(settingsJs, /api\.saveTelegramConfig\(readTelegramDraft\(\)\)/);
  assert.match(settingsJs, /api\.testTelegram\(readTelegramDraft\(\)\)/);
  assert.match(settingsJs, /api\.getTelegramState\(\)/);
  assert.match(settingsJs, /state\.pollError/);
  assert.match(settingsJs, /state\.buttonBaseSecure === false/);
  assert.match(settingsHtml, /仅数字私聊 Chat ID 会附带真实选项按钮/);
  assert.match(preloadSettings, /getTelegramState: \(\) => ipcRenderer\.invoke\('telegram:get-state'\)/);
  assert.match(preloadSettings, /saveTelegramConfig: \(payload\) => ipcRenderer\.invoke\('telegram:save', payload\)/);
  assert.match(preloadSettings, /testTelegram: \(payload\) => ipcRenderer\.invoke\('telegram:test', payload\)/);

  assert.match(transport, /session\.fromPartition\(partition/);
  assert.match(transport, /ses\.setProxy/);
  assert.match(transport, /proxyRules/);
  assert.match(transport, /request\.on\('login'/);
  assert.match(transport, /net\.request\(/);
});
