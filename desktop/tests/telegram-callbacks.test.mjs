import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TELEGRAM_CALLBACK_TTL_MS,
  buildPromptReplyMarkup,
  createTelegramNotifier,
  getTelegramUpdates,
  isTelegramCallbackApiBaseSecure,
  sendTelegramText,
} from '../telegram-notify.mjs';

const TOKEN = '123456:SyntheticToken-ABC';
const TITLE = 'Synthetic choice title';

function prompt(overrides = {}) {
  return {
    id: 'p1',
    type: 'choice',
    title: TITLE,
    options: [{ label: '版本 A' }, { label: '版本 B' }],
    ...overrides,
  };
}

function pendingList(promptOverrides = {}) {
  return [{
    accountId: 'account-a',
    alias: '合成账号甲',
    prompts: [prompt(promptOverrides)],
  }];
}

function callbackQuery({
  id = 'cb',
  data,
  chatId = '42',
  chatType = 'private',
  fromId = 42,
  messageId = 101,
} = {}) {
  return {
    callback_query: {
      id,
      from: { id: fromId },
      data,
      message: {
        message_id: messageId,
        chat: { id: chatId, type: chatType },
      },
    },
  };
}

const flush = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

function createHarness({
  settings: initialSettings = {},
  onChoosePrompt = async () => ({ ok: true, clicked: true, pendingConfirmation: true, label: '版本 A' }),
  makeCallbackToken,
  now = () => Date.now(),
  transportOverride = null,
  setTimeoutFn,
  clearTimeoutFn,
} = {}) {
  const settings = {
    telegramNotifyEnabled: true,
    telegramChatIds: '42',
    telegramApiBase: 'http://127.0.0.1:9999',
    telegramProxyUrl: '',
    telegramIncludePreview: true,
    ...initialSettings,
  };
  const calls = [];
  const sent = [];
  const edits = [];
  const answers = [];
  const getUpdates = [];
  const transport = transportOverride || (async (request) => {
    const method = request.url.split('/').pop();
    const body = JSON.parse(request.body || '{}');
    calls.push({ method, body, url: request.url, proxyUrl: request.proxyUrl });
    if (method === 'sendMessage') {
      const messageId = 1000 + sent.length;
      sent.push({ body, messageId, chatId: String(body.chat_id) });
      return {
        status: 200,
        text: JSON.stringify({ ok: true, result: { message_id: messageId, chat: { id: Number(body.chat_id) } } }),
      };
    }
    if (method === 'editMessageText') {
      edits.push(body);
      return { status: 200, text: '{"ok":true,"result":true}' };
    }
    if (method === 'answerCallbackQuery') {
      answers.push(body);
      return { status: 200, text: '{"ok":true,"result":true}' };
    }
    if (method === 'getUpdates') {
      getUpdates.push(body);
      return { status: 200, text: '{"ok":true,"result":[]}' };
    }
    return { status: 200, text: '{"ok":true,"result":true}' };
  });
  let generated = 0;
  const notifier = createTelegramNotifier({
    tokenStore: {
      has: () => true,
      get: async () => TOKEN,
      set: async () => true,
    },
    getSettings: () => settings,
    saveSettings: () => {},
    transport,
    onChoosePrompt,
    makeCallbackToken: makeCallbackToken || (() => `tok${++generated}`),
    now,
    retryDelaysMs: [],
    pollTimeoutSec: 0,
    pollErrorDelaysMs: [10],
    ...(setTimeoutFn ? { setTimeoutFn } : {}),
    ...(clearTimeoutFn ? { clearTimeoutFn } : {}),
  });
  return { notifier, settings, calls, sent, edits, answers, getUpdates };
}

test('Telegram buttons use real option labels only in configured private chats; group/channel members cannot act', async () => {
  const chosen = [];
  const h = createHarness({
    settings: { telegramChatIds: '42, -1001234567890, @synthetic_channel' },
    onChoosePrompt: async (payload) => {
      chosen.push(payload);
      return { ok: true, clicked: true, pendingConfirmation: true, label: '版本 A' };
    },
  });
  try {
    await h.notifier.sync(pendingList());
    const privateMessage = h.sent.find((item) => item.chatId === '42');
    const groupMessage = h.sent.find((item) => item.chatId === '-1001234567890');
    const channelMessage = h.sent.find((item) => item.chatId === '@synthetic_channel');
    assert.ok(privateMessage && groupMessage && channelMessage);
    const keyboard = privateMessage.body.reply_markup.inline_keyboard;
    assert.deepEqual(keyboard.map((row) => row[0].text), ['版本 A', '版本 B']);
    assert.equal(keyboard[0].length, 1);
    assert.ok(keyboard.every((row) => /^mcc:[A-Za-z0-9_-]+:\d+$/.test(row[0].callback_data)));
    assert.ok(keyboard.every((row) => Buffer.byteLength(row[0].callback_data) <= 64));

    assert.equal(groupMessage.body.reply_markup, undefined, 'group recipients get no inline buttons');
    assert.equal(channelMessage.body.reply_markup, undefined, 'channel recipients get no inline buttons');
    assert.match(groupMessage.body.text, /合成账号甲/);
    assert.match(groupMessage.body.text, /Synthetic choice title/);

    const data = keyboard[0][0].callback_data;
    const groupClick = await h.notifier.handleUpdate(callbackQuery({
      id: 'cb-group',
      data,
      chatId: '-1001234567890',
      chatType: 'supergroup',
      fromId: 31337,
      messageId: groupMessage.messageId,
    }));
    assert.equal(groupClick.ok, false);
    assert.equal(chosen.length, 0);
    assert.match(h.answers.at(-1).text, /私聊/);

    const channelClick = await h.notifier.handleUpdate(callbackQuery({
      id: 'cb-channel',
      data,
      chatId: '@synthetic_channel',
      chatType: 'channel',
      fromId: 31337,
      messageId: channelMessage.messageId,
    }));
    assert.equal(channelClick.ok, false);
    assert.equal(chosen.length, 0);
  } finally {
    h.notifier.dispose();
  }
});

test('group/channel-only recipients receive text notifications and never start getUpdates polling', async () => {
  const h = createHarness({
    settings: { telegramChatIds: '-1001234567890, @synthetic_channel' },
  });
  try {
    assert.equal(await h.notifier.ensurePolling(), false);
    await flush();
    assert.equal(h.getUpdates.length, 0, 'group/channel-only reminders must not claim the Bot polling slot');
    await h.notifier.sync(pendingList());
    assert.equal(h.sent.length, 2);
    for (const message of h.sent) {
      assert.equal(message.body.reply_markup, undefined);
      assert.match(message.body.text, /选项：版本 A \/ 版本 B/);
    }
    assert.equal(h.notifier.getPublicState().polling, false);
  } finally {
    h.notifier.dispose();
  }
});

test('callback validation requires configured private chat, matching from.id, original message_id and current option', async () => {
  const chosen = [];
  const h = createHarness({
    onChoosePrompt: async (payload) => {
      chosen.push(payload);
      return { ok: true, clicked: true, pendingConfirmation: true, label: '版本 A' };
    },
  });
  try {
    await h.notifier.sync(pendingList());
    const sent = h.sent[0];
    const data = sent.body.reply_markup.inline_keyboard[0][0].callback_data;
    const base = {
      data,
      chatId: '42',
      chatType: 'private',
      fromId: 42,
      messageId: sent.messageId,
    };

    assert.equal((await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'wrong-from', fromId: 43 }))).ok, false);
    assert.match(h.answers.at(-1).text, /发送者与当前私聊不匹配/);
    assert.equal((await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'wrong-chat', chatId: '777', fromId: 777 }))).ok, false);
    assert.equal((await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'wrong-type', chatType: 'supergroup' }))).ok, false);
    assert.equal((await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'wrong-message', messageId: sent.messageId + 1 }))).ok, false);
    assert.match(h.answers.at(-1).text, /原消息/);
    assert.equal((await h.notifier.handleUpdate(callbackQuery({
      ...base,
      id: 'wrong-option',
      data: data.replace(/:0$/, ':9'),
    }))).ok, false);
    assert.match(h.answers.at(-1).text, /选项无效/);
    assert.equal(chosen.length, 0);

    const accepted = await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'valid-1' }));
    assert.equal(accepted.ok, true);
    assert.equal(accepted.clicked, true);
    assert.equal(accepted.pendingConfirmation, true);
    assert.equal(chosen.length, 1);
    assert.deepEqual(chosen[0], {
      accountId: 'account-a',
      promptId: 'p1',
      optionIndex: 0,
      optionLabel: '版本 A',
    });
    assert.match(h.answers.at(-1).text, /已点击「版本 A」，等待 Muse 页面确认/);
    assert.equal(h.edits.length, 0, 'a bridge click acknowledgement must not update/clear the Telegram message');

    const duplicate = await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'valid-2' }));
    assert.equal(duplicate.ok, false);
    assert.equal(chosen.length, 1, 'duplicate click must not execute the page handler again');
    assert.match(h.answers.at(-1).text, /等待 Muse 页面确认；请勿重复点击/);

    await h.notifier.sync([]);
    await flush();
    const retired = h.edits.find((edit) => edit.message_id === sent.messageId);
    assert.ok(retired);
    assert.equal(retired.chat_id, '42');
    assert.deepEqual(retired.reply_markup, { inline_keyboard: [] });
    assert.match(retired.text, /已点击「版本 A」/);
    assert.match(retired.text, /Muse 页面已不再显示该事项/);

    const stale = await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'valid-3' }));
    assert.equal(stale.ok, false);
    assert.equal(chosen.length, 1);
  } finally {
    h.notifier.dispose();
  }
});

test('concurrent callbacks execute once; definite failure keeps buttons and allows retry; uncertain click blocks duplicates', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let chosen = 0;
  const h = createHarness({
    onChoosePrompt: async () => {
      chosen += 1;
      await gate;
      return { ok: true, clicked: true, pendingConfirmation: true, label: '版本 A' };
    },
  });
  try {
    await h.notifier.sync(pendingList());
    const sent = h.sent[0];
    const data = sent.body.reply_markup.inline_keyboard[0][0].callback_data;
    const base = { data, chatId: '42', messageId: sent.messageId };
    const first = h.notifier.handleUpdate(callbackQuery({ ...base, id: 'first' }));
    await flush(5);
    const second = await h.notifier.handleUpdate(callbackQuery({ ...base, id: 'second' }));
    assert.equal(second.ok, false);
    assert.equal(second.error, 'in_flight');
    assert.equal(chosen, 1);
    assert.match(h.answers.find((item) => item.callback_query_id === 'second').text, /正在处理中/);
    release();
    const result = await first;
    assert.equal(result.ok, true);
    assert.equal(result.pendingConfirmation, true);
    assert.equal(h.edits.length, 0);
  } finally {
    h.notifier.dispose();
  }

  let attempts = 0;
  const retry = createHarness({
    onChoosePrompt: async () => {
      attempts += 1;
      if (attempts === 1) return { ok: false, error: '页面桥不可用（可能不是 Muse 页面）。' };
      return { ok: true, clicked: true, pendingConfirmation: true, label: '版本 A' };
    },
  });
  try {
    await retry.notifier.sync(pendingList());
    const sent = retry.sent[0];
    const data = sent.body.reply_markup.inline_keyboard[0][0].callback_data;
    const base = { data, chatId: '42', messageId: sent.messageId };
    const failed = await retry.notifier.handleUpdate(callbackQuery({ ...base, id: 'fail-1' }));
    assert.equal(failed.ok, false);
    assert.equal(attempts, 1);
    assert.match(retry.answers.at(-1).text, /处理失败：页面桥不可用/);
    assert.equal(retry.answers.at(-1).show_alert, true);
    assert.equal(retry.edits.length, 0, 'failure must not update or clear the message');
    assert.equal(retry.sent.length, 1, 'failure must not resend a duplicate message');

    const retried = await retry.notifier.handleUpdate(callbackQuery({ ...base, id: 'fail-2' }));
    assert.equal(retried.ok, true);
    assert.equal(attempts, 2, 'definite failure leaves the button usable for a retry');
    assert.equal(retry.edits.length, 0);
    await retry.notifier.sync([]);
    await flush();
    assert.equal(retry.edits.length, 1);
    assert.match(retry.edits[0].text, /已点击「版本 A」/);
  } finally {
    retry.notifier.dispose();
  }

  let uncertainAttempts = 0;
  const uncertain = createHarness({
    onChoosePrompt: async () => {
      uncertainAttempts += 1;
      return { ok: false, pendingConfirmation: true, uncertain: true, error: '页面执行结果不确定。' };
    },
  });
  try {
    await uncertain.notifier.sync(pendingList());
    const sent = uncertain.sent[0];
    const data = sent.body.reply_markup.inline_keyboard[0][0].callback_data;
    const base = { data, chatId: '42', messageId: sent.messageId };
    const first = await uncertain.notifier.handleUpdate(callbackQuery({ ...base, id: 'u1' }));
    assert.equal(first.ok, false);
    assert.equal(first.uncertain, true);
    assert.match(uncertain.answers.at(-1).text, /结果不确定/);
    assert.equal(uncertain.edits.length, 0);
    const second = await uncertain.notifier.handleUpdate(callbackQuery({ ...base, id: 'u2' }));
    assert.equal(second.ok, false);
    assert.equal(second.error, 'already_clicked');
    assert.equal(uncertainAttempts, 1, 'an uncertain click must still block duplicate execution');
    assert.match(uncertain.answers.at(-1).text, /结果待确认；请勿重复点击/);
  } finally {
    uncertain.notifier.dispose();
  }
});

test('expired tokens are rejected and retired; configuration changes invalidate old tokens and reappearance uses a new token', async () => {
  let currentNow = 1_000_000;
  let chosen = 0;
  const tokens = ['tok1', 'tok2', 'tok3', 'tok4'];
  let tokenIndex = 0;
  const h = createHarness({
    now: () => currentNow,
    makeCallbackToken: () => tokens[Math.min(tokenIndex++, tokens.length - 1)],
    onChoosePrompt: async () => {
      chosen += 1;
      return { ok: false, error: 'Synthetic failure' };
    },
  });
  try {
    await h.notifier.sync(pendingList());
    const first = h.sent[0];
    const firstData = first.body.reply_markup.inline_keyboard[0][0].callback_data;
    assert.equal(firstData, 'mcc:tok1:0');
    currentNow += TELEGRAM_CALLBACK_TTL_MS + 1;
    const expired = await h.notifier.handleUpdate(callbackQuery({
      id: 'expired',
      data: firstData,
      messageId: first.messageId,
    }));
    assert.equal(expired.ok, false);
    assert.equal(expired.error, 'expired');
    assert.equal(chosen, 0);
    await flush();
    assert.ok(h.edits.some((edit) => /已过期/.test(edit.text)
      && edit.reply_markup?.inline_keyboard?.length === 0));
  } finally {
    h.notifier.dispose();
  }

  let changedChosen = 0;
  const changedTokens = ['ctok1', 'ctok2', 'ctok3'];
  let changedIndex = 0;
  const changed = createHarness({
    makeCallbackToken: () => changedTokens[Math.min(changedIndex++, changedTokens.length - 1)],
    onChoosePrompt: async () => {
      changedChosen += 1;
      return { ok: false, error: 'Synthetic failure' };
    },
  });
  try {
    await changed.notifier.sync(pendingList());
    const first = changed.sent[0];
    const firstData = first.body.reply_markup.inline_keyboard[0][0].callback_data;
    assert.equal(firstData, 'mcc:ctok1:0');

    // Same chat/api base, changed preview setting: the old button must be invalid.
    await changed.notifier.saveConfig({
      enabled: true,
      chatIds: '42',
      apiBase: 'http://127.0.0.1:9999',
      proxyUrl: '',
      includePreview: false,
    });
    await flush();
    const oldClick = await changed.notifier.handleUpdate(callbackQuery({
      id: 'old-token',
      data: firstData,
      messageId: first.messageId,
    }));
    assert.equal(oldClick.ok, false);
    assert.equal(changedChosen, 0, 'a token from the previous configuration must not execute');
    assert.ok(changed.edits.some((edit) => /配置已变更/.test(edit.text)
      && edit.reply_markup?.inline_keyboard?.length === 0));

    await changed.notifier.sync(pendingList());
    const second = changed.sent.at(-1);
    const secondData = second.body.reply_markup.inline_keyboard[0][0].callback_data;
    assert.equal(secondData, 'mcc:ctok2:0');
    assert.notEqual(secondData, firstData);
    assert.doesNotMatch(second.body.text, /Synthetic choice title/);

    await changed.notifier.sync([]);
    await changed.notifier.sync(pendingList());
    const third = changed.sent.at(-1);
    const thirdData = third.body.reply_markup.inline_keyboard[0][0].callback_data;
    assert.notEqual(thirdData, secondData, 'a prompt that disappeared and reappeared gets a new token');
  } finally {
    changed.notifier.dispose();
  }
});

test('webhook/multiple-poller conflict surfaces pollError without calling setWebhook or deleteWebhook', async () => {
  const calls = [];
  const timers = [];
  const settings = {
    telegramNotifyEnabled: true,
    telegramChatIds: '42',
    telegramApiBase: 'http://127.0.0.1:9999',
    telegramProxyUrl: '',
    telegramIncludePreview: true,
  };
  const transport = async (request) => {
    const method = request.url.split('/').pop();
    const body = JSON.parse(request.body || '{}');
    calls.push({ method, body });
    if (method === 'getUpdates') {
      return {
        status: 409,
        text: JSON.stringify({ ok: false, description: "Conflict: can't use getUpdates method while webhook is active" }),
      };
    }
    return { status: 200, text: '{"ok":true,"result":true}' };
  };
  const notifier = createTelegramNotifier({
    tokenStore: { has: () => true, get: async () => TOKEN, set: async () => true },
    getSettings: () => settings,
    transport,
    retryDelaysMs: [],
    pollTimeoutSec: 0,
    pollErrorDelaysMs: [10],
    setTimeoutFn: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer) => { timer.cleared = true; },
  });
  try {
    assert.equal(await notifier.ensurePolling(), true);
    await flush(10);
    const state = notifier.getPublicState();
    assert.equal(state.polling, true);
    assert.match(state.pollError, /409|Conflict|webhook/i);
    assert.ok(calls.length >= 1);
    assert.equal(calls.some((call) => call.method === 'setWebhook' || call.method === 'deleteWebhook'), false);
    const pollCall = calls.find((call) => call.method === 'getUpdates');
    assert.deepEqual(Object.keys(pollCall.body).sort(), ['allowed_updates', 'limit', 'offset', 'timeout']);
    assert.equal(pollCall.body.limit, 10);
    assert.deepEqual(pollCall.body.allowed_updates, ['callback_query']);
    const retryTimer = timers.find((timer) => !timer.cleared);
    assert.ok(retryTimer, 'polling should schedule a bounded retry');
  } finally {
    notifier.dispose();
  }
});

test('Telegram long polling asks for a small batch, handles one callback, and advances update offset', async () => {
  const requests = [];
  const timers = [];
  let served = false;
  let messageId = 1000;
  const chosen = [];
  const settings = {
    telegramNotifyEnabled: true,
    telegramChatIds: '42',
    telegramApiBase: 'http://127.0.0.1:9999',
    telegramProxyUrl: '',
    telegramIncludePreview: true,
  };
  const transport = async (request) => {
    const method = request.url.split('/').pop();
    const body = JSON.parse(request.body || '{}');
    requests.push({ method, body });
    if (method === 'sendMessage') {
      messageId = 1000 + requests.filter((item) => item.method === 'sendMessage').length;
      return {
        status: 200,
        text: JSON.stringify({ ok: true, result: { message_id: messageId, chat: { id: 42 } } }),
      };
    }
    if (method === 'getUpdates') {
      if (!served) {
        served = true;
        const send = requests.find((item) => item.method === 'sendMessage');
        const data = send.body.reply_markup.inline_keyboard[0][0].callback_data;
        return {
          status: 200,
          text: JSON.stringify({
            ok: true,
            result: [{
              update_id: 10,
              callback_query: {
                id: 'poll-callback',
                from: { id: 42 },
                data,
                message: { message_id: messageId, chat: { id: 42, type: 'private' } },
              },
            }],
          }),
        };
      }
      return { status: 200, text: '{"ok":true,"result":[]}' };
    }
    return { status: 200, text: '{"ok":true,"result":true}' };
  };
  const notifier = createTelegramNotifier({
    tokenStore: { has: () => true, get: async () => TOKEN, set: async () => true },
    getSettings: () => settings,
    transport,
    onChoosePrompt: async (payload) => {
      chosen.push(payload);
      return { ok: true, clicked: true, pendingConfirmation: true, label: '版本 A' };
    },
    makeCallbackToken: () => 'polltok',
    retryDelaysMs: [],
    pollTimeoutSec: 0,
    pollErrorDelaysMs: [10],
    setTimeoutFn: (fn, delay) => {
      const timer = { fn, delay, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimeoutFn: (timer) => { timer.cleared = true; },
  });
  try {
    await notifier.sync(pendingList());
    assert.equal(await notifier.ensurePolling(), true);
    await flush(25);
    const firstPolls = requests.filter((item) => item.method === 'getUpdates');
    assert.ok(firstPolls.length >= 1);
    assert.equal(firstPolls[0].body.offset, 0);
    assert.equal(firstPolls[0].body.limit, 10);
    assert.deepEqual(firstPolls[0].body.allowed_updates, ['callback_query']);
    assert.equal(chosen.length, 1);
    assert.deepEqual(chosen[0], {
      accountId: 'account-a',
      promptId: 'p1',
      optionIndex: 0,
      optionLabel: '版本 A',
    });
    assert.ok(requests.some((item) => item.method === 'answerCallbackQuery'
      && /已点击「版本 A」，等待 Muse 页面确认/.test(item.body.text)));
    assert.equal(timers.length >= 1, true);
    assert.equal(timers[0].delay, 0);
    timers[0].fn();
    await flush(25);
    const secondPolls = requests.filter((item) => item.method === 'getUpdates');
    assert.ok(secondPolls.length >= 2);
    assert.equal(secondPolls[1].body.offset, 11);
    assert.equal(secondPolls[1].body.limit, 10);
    assert.deepEqual(secondPolls[1].body.allowed_updates, ['callback_query']);
  } finally {
    notifier.dispose();
  }
  assert.equal(notifier.getPublicState().polling, false);
});

test('long option labels use numbered buttons and keep the full text in the message', async () => {
  const common = '共同前缀-'.repeat(14);
  const longA = `${common}A`;
  const longB = `${common}B`;
  const markup = buildPromptReplyMarkup({ options: [{ label: longA }, { label: longB }] }, 'tok');
  assert.deepEqual(markup.inline_keyboard.map((row) => row[0].text), ['选项 1', '选项 2']);
  const h = createHarness();
  try {
    await h.notifier.sync([{
      accountId: 'account-a',
      alias: '合成账号甲',
      prompts: [prompt({
        options: [{ label: longA }, { label: longB }],
      })],
    }]);
    assert.equal(h.sent.length, 1);
    const sentMarkup = h.sent[0].body.reply_markup;
    assert.ok(sentMarkup, 'numbered buttons are sent for long option labels');
    assert.deepEqual(sentMarkup.inline_keyboard.map((row) => row[0].text), ['选项 1', '选项 2']);
    assert.ok(h.sent[0].body.text.includes(longA), 'full first option stays in message text');
    assert.ok(h.sent[0].body.text.includes(longB), 'full second option stays in message text');
    assert.match(h.sent[0].body.text, /1\. 共同前缀/);
  } finally {
    h.notifier.dispose();
  }
});

test('remote HTTP Bot API bases remain one-way notification/test compatible but disable callbacks and polling', async () => {
  assert.equal(isTelegramCallbackApiBaseSecure('http://bot.internal.example:8080'), false);
  const h = createHarness({
    settings: { telegramApiBase: 'http://bot.internal.example:8080' },
  });
  try {
    assert.equal(await h.notifier.ensurePolling(), false);
    await flush();
    assert.equal(h.getUpdates.length, 0);
    await h.notifier.sync(pendingList());
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].body.reply_markup, undefined);
    assert.match(h.sent[0].body.text, /请打开桌面端的「待处理」页处理/);
    const state = h.notifier.getPublicState();
    assert.equal(state.buttonBaseSecure, false);
    assert.equal(state.polling, false);
    assert.match(state.buttonNotice, /按钮回传已禁用/);
    const rejected = await h.notifier.handleUpdate(callbackQuery({ data: 'mcc:tok1:0' }));
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error, 'insecure_api_base');
  } finally {
    h.notifier.dispose();
  }

  const transport = async () => {
    throw new Error('transport must not be called');
  };
  await assert.rejects(() => sendTelegramText({
    token: TOKEN,
    chatIds: '42',
    apiBase: 'http://bot.internal.example:8080',
  }, 'hello', {
    transport,
    replyMarkup: { inline_keyboard: [[{ text: 'A', callback_data: 'mcc:tok:0' }]] },
  }), /HTTPS/);
  await assert.rejects(() => getTelegramUpdates({
    token: TOKEN,
    apiBase: 'http://bot.internal.example:8080',
    transport,
  }), /HTTPS/);
});
