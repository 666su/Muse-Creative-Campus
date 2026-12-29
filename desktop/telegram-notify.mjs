// Telegram push notifications for pending Muse choices / approvals.
//
// This module is intentionally free of Electron imports so validation,
// message formatting, token storage and notification de-duplication can be
// unit-tested with plain Node. The Electron main process injects safeStorage
// (for the bot token) and an HTTP transport.
//
// The bot token is never written to desktop-settings.json, returned to a
// renderer, or included in error text. Only the encrypted blob lives in
// telegram-bot-token.json, protected by the OS credential store.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
export const TELEGRAM_MAX_MESSAGE_CHARS = 4000;
export const TELEGRAM_MAX_CHAT_IDS = 10;
export const TELEGRAM_MAX_TOKEN_LENGTH = 256;
export const TELEGRAM_DEFAULT_RETRY_DELAYS_MS = Object.freeze([15000, 60000, 180000]);

const TELEGRAM_WEB_HOSTS = new Set([
  'web.telegram.org',
  't.me',
  'telegram.me',
  'telegram.dog',
]);

export function normalizeTelegramToken(raw) {
  const token = String(raw ?? '').trim();
  if (!token) return '';
  if (token.length > TELEGRAM_MAX_TOKEN_LENGTH || /[\s\u0000-\u001f\u007f]/.test(token)) {
    throw new Error('Telegram Bot Token 格式无效（不能包含空白或控制字符）。');
  }
  return token;
}

export function parseChatIds(raw) {
  const source = Array.isArray(raw) ? raw.join(',') : String(raw ?? '');
  const ids = source
    .split(/[,;，；\s]+/)
    .map((value) => value.trim())
    .filter(Boolean);
  if (ids.length > TELEGRAM_MAX_CHAT_IDS) {
    throw new Error(`Chat ID 最多填写 ${TELEGRAM_MAX_CHAT_IDS} 个。`);
  }
  for (const id of ids) {
    if (id.length > 128 || /[\u0000-\u001f\u007f]/.test(id)) {
      throw new Error('Chat ID 格式无效。');
    }
  }
  return [...new Set(ids)];
}

export function resolveTelegramApiBase(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return DEFAULT_TELEGRAM_API_BASE;
  if (text.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(text)) {
    throw new Error('Telegram API 地址格式无效。');
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('Telegram API 地址格式无效。');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Telegram API 地址必须以 http:// 或 https:// 开头。');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Telegram API 地址不能包含用户名或密码。');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Telegram API 地址不能包含查询参数或片段。');
  }
  const host = parsed.hostname.toLowerCase();
  if (TELEGRAM_WEB_HOSTS.has(host) || host.endsWith('.t.me')) {
    throw new Error('这里要填 Bot API 地址（默认 https://api.telegram.org），不是 Telegram 网页地址。');
  }
  if (!parsed.hostname) throw new Error('Telegram API 地址缺少主机。');
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

export function resolveTelegramProxyUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(text)) {
    throw new Error('Telegram 代理地址格式无效。');
  }
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error('Telegram 代理地址格式无效。');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Telegram 代理只支持 http:// 或 https://（例如 http://127.0.0.1:7890）。');
  }
  if (!parsed.hostname) throw new Error('Telegram 代理地址缺少主机。');
  if (parsed.search || parsed.hash) {
    throw new Error('Telegram 代理地址不能包含查询参数或片段。');
  }
  const auth = parsed.username
    ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ''}@`
    : '';
  return `${parsed.protocol}//${auth}${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    const value = String(secret ?? '').trim();
    if (value) out = out.split(value).join('***');
  }
  return out;
}

function cleanInlineText(value, maxLength) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function formatTelegramPromptMessage({ alias, prompt, includePreview = true } = {}) {
  const typeLabel = prompt?.type === 'approval' ? '等待你授权' : '等待你选择';
  const lines = [
    '🔔 Muse Creative Campus 需要你处理',
    `账号：${cleanInlineText(alias, 120) || 'Muse 账号'}`,
    `类型：${typeLabel}`,
  ];
  if (includePreview !== false) {
    const title = cleanInlineText(prompt?.title, 300);
    if (title) lines.push(`事项：${title}`);
    const options = Array.isArray(prompt?.options)
      ? prompt.options
        .slice(0, 10)
        .map((option) => cleanInlineText(option?.label, 200))
        .filter(Boolean)
      : [];
    if (options.length) lines.push(`选项：${options.join(' / ')}`);
  }
  lines.push('请打开桌面端的「待处理」页处理；此推送只提醒，不会替你选择或授权。');
  return lines.join('\n');
}

export function formatTelegramTestMessage(includePreview = true) {
  const lines = ['🧪 Muse Creative Campus · Telegram 推送测试'];
  if (includePreview !== false) {
    lines.push('Telegram 待处理推送已连通。当 Muse 账号出现等待你选择或授权的事项时，会向这里发送提醒。');
  } else {
    lines.push('推送已连通。');
  }
  return lines.join('\n');
}

export function splitTextChunks(text, maxChars = TELEGRAM_MAX_MESSAGE_CHARS) {
  const limit = Math.max(1, Number(maxChars) || TELEGRAM_MAX_MESSAGE_CHARS);
  const chars = [...String(text ?? '')];
  if (chars.length <= limit) return [chars.join('')];
  const chunks = [];
  for (let index = 0; index < chars.length; index += limit) {
    chunks.push(chars.slice(index, index + limit).join(''));
  }
  return chunks;
}

export async function sendTelegramText(config, text, { transport, timeoutMs = 15000 } = {}) {
  const token = normalizeTelegramToken(config?.token);
  if (!token) throw new Error('请填写 Telegram Bot Token。');
  const chatIds = Array.isArray(config?.chatIds)
    ? parseChatIds(config.chatIds)
    : parseChatIds(config?.chatIds);
  if (!chatIds.length) throw new Error('请填写 Telegram Chat ID。');
  if (typeof transport !== 'function') throw new Error('Telegram 发送通道不可用。');
  const apiBase = resolveTelegramApiBase(config?.apiBase);
  const proxyUrl = resolveTelegramProxyUrl(config?.proxyUrl);
  const chunks = splitTextChunks(text, TELEGRAM_MAX_MESSAGE_CHARS);
  const proxySecret = proxyUrl ? proxyUrl.replace(/^https?:\/\//i, '').split('@')[0] : '';
  const secrets = [token, proxyUrl, proxySecret];
  const errors = [];
  let sent = 0;
  for (const chatId of chatIds) {
    for (const chunk of chunks) {
      const url = `${apiBase}/bot${token}/sendMessage`;
      const body = JSON.stringify({
        chat_id: chatId,
        text: chunk,
        disable_web_page_preview: true,
      });
      try {
        const response = await transport({
          url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'MuseCampus-Notify/2.0',
          },
          body,
          proxyUrl,
          timeoutMs,
        });
        const status = Number(response?.status) || 0;
        const responseText = String(response?.text ?? '');
        let parsed = null;
        try { parsed = JSON.parse(responseText); } catch { /* non-JSON response */ }
        if (status >= 200 && status < 300 && parsed?.ok !== false) {
          sent += 1;
          continue;
        }
        const description = parsed && typeof parsed.description === 'string'
          ? parsed.description
          : responseText.slice(0, 240);
        errors.push(redactSecrets(
          `Telegram 返回 HTTP ${status}（${chatId}）: ${description || '未知错误'}`,
          secrets,
        ));
      } catch (error) {
        errors.push(redactSecrets(
          `Telegram 请求失败（${chatId}）: ${error?.message || error}`,
          secrets,
        ));
      }
    }
  }
  if (errors.length) throw new Error(errors.join('；'));
  return { sent };
}

// Encrypted single-token storage. Mirrors ProxySecretStore's OS-backed
// safeStorage handling but keeps only the Telegram bot token.
export class TelegramTokenStore {
  constructor(file, safeStorageBackend) {
    if (!file) throw new Error('Telegram Token 存储路径缺失。');
    if (!safeStorageBackend) throw new Error('系统安全存储不可用。');
    this.file = path.resolve(file);
    this.backend = safeStorageBackend;
    this.data = this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const token = typeof parsed?.token === 'string' && parsed.token ? parsed.token : '';
      return { version: 1, token };
    } catch {
      return { version: 1, token: '' };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  has() {
    return Boolean(this.data.token);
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
    return new Error('系统安全存储当前不可用，无法安全保存 Telegram Bot Token（不会以明文保存）。请检查系统凭据服务后重试。');
  }

  async set(rawToken) {
    const token = normalizeTelegramToken(rawToken);
    if (!token) throw new Error('请填写 Telegram Bot Token。');
    if (!(await this.isAvailable())) throw this.requireAvailableError();
    let buffer;
    try {
      buffer = await this.encryptString(token);
    } catch {
      throw this.requireAvailableError();
    }
    if (!buffer || !buffer.length) throw this.requireAvailableError();
    const previous = this.data.token;
    this.data.token = Buffer.from(buffer).toString('base64');
    try {
      this.save();
    } catch (error) {
      this.data.token = previous;
      throw new Error(`保存加密 Telegram Bot Token 失败：${error?.message || '本地磁盘写入失败'}`);
    }
    return true;
  }

  async get() {
    const raw = this.data.token;
    if (!raw) return null;
    if (!(await this.isAvailable())) {
      throw new Error('无法读取 Telegram Bot Token：系统安全存储当前不可用。请到设置窗口重新填写 Token。');
    }
    let encrypted;
    try {
      encrypted = Buffer.from(raw, 'base64');
    } catch {
      throw new Error('无法解密 Telegram Bot Token（凭据数据损坏）。请到设置窗口重新填写 Token。');
    }
    try {
      const { text, shouldReEncrypt } = await this.decryptString(encrypted);
      const token = normalizeTelegramToken(text);
      if (!token) throw new Error('empty');
      if (shouldReEncrypt) {
        try { await this.set(token); } catch { /* best effort */ }
      }
      return token;
    } catch {
      throw new Error('无法解密 Telegram Bot Token（系统安全存储不可用或凭据已损坏）。请到设置窗口重新填写 Token。');
    }
  }

  async remove() {
    if (!this.data.token) return false;
    this.data.token = '';
    this.save();
    return true;
  }
}

function promptKey(accountId, promptId) {
  return `${accountId}\u0000${promptId}`;
}

export function createTelegramNotifier({
  tokenStore,
  getSettings,
  saveSettings = () => {},
  transport,
  getCampusUrl = () => '',
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  retryDelaysMs = TELEGRAM_DEFAULT_RETRY_DELAYS_MS,
  logger = console,
  now = () => Date.now(),
} = {}) {
  if (!tokenStore) throw new Error('Telegram Token 存储未初始化。');
  if (typeof getSettings !== 'function') throw new Error('Telegram 设置读取器未初始化。');
  if (typeof transport !== 'function') throw new Error('Telegram 发送通道未初始化。');

  const notifiedKeys = new Set();
  const pendingEntries = new Map(); // key -> { accountId, alias, prompt }
  const retryStates = new Map(); // key -> { attempts, timer }
  let queue = Promise.resolve();
  let disposed = false;
  let lastSentAt = 0;
  let lastAttemptAt = 0;
  let lastError = '';
  let lastErrorAt = 0;

  function currentConfig() {
    const raw = getSettings() || {};
    let chatIds = [];
    try { chatIds = parseChatIds(raw.telegramChatIds || ''); } catch { chatIds = []; }
    return {
      enabled: raw.telegramNotifyEnabled === true,
      chatIds,
      apiBase: typeof raw.telegramApiBase === 'string' ? raw.telegramApiBase : '',
      proxyUrl: typeof raw.telegramProxyUrl === 'string' ? raw.telegramProxyUrl : '',
      includePreview: raw.telegramIncludePreview !== false,
    };
  }

  function isReady() {
    const config = currentConfig();
    return Boolean(config.enabled && config.chatIds.length && tokenStore.has());
  }

  function getPublicState() {
    const config = currentConfig();
    const hasToken = tokenStore.has();
    return {
      enabled: config.enabled,
      hasToken,
      configured: Boolean(hasToken && config.chatIds.length),
      chatIds: config.chatIds.join(', '),
      apiBase: config.apiBase,
      proxyUrl: config.proxyUrl,
      includePreview: config.includePreview,
      lastSentAt,
      lastAttemptAt,
      lastError,
      lastErrorAt,
      pendingCount: pendingEntries.size,
    };
  }

  function cancelRetry(key) {
    const state = retryStates.get(key);
    if (!state) return;
    if (state.timer) clearTimeoutFn(state.timer);
    retryStates.delete(key);
  }

  function scheduleRetry(key) {
    if (disposed || !pendingEntries.has(key)) return;
    let state = retryStates.get(key);
    if (!state) {
      state = { attempts: 0, timer: null };
      retryStates.set(key, state);
    }
    if (state.timer) return;
    if (state.attempts >= retryDelaysMs.length) return;
    const delay = retryDelaysMs[state.attempts];
    state.attempts += 1;
    state.timer = setTimeoutFn(() => {
      const current = retryStates.get(key);
      if (current) current.timer = null;
      if (disposed || !pendingEntries.has(key) || notifiedKeys.has(key)) return;
      notifiedKeys.add(key);
      enqueue(key);
    }, delay);
    if (typeof state.timer?.unref === 'function') state.timer.unref();
  }

  async function deliver(key) {
    const entry = pendingEntries.get(key);
    if (!entry) return;
    if (!isReady()) {
      notifiedKeys.delete(key);
      return;
    }
    const config = currentConfig();
    let token;
    try {
      token = await tokenStore.get();
      if (!token) {
        notifiedKeys.delete(key);
        lastError = '未保存 Telegram Bot Token。';
        lastErrorAt = now();
        return;
      }
      const text = formatTelegramPromptMessage({
        alias: entry.alias,
        prompt: entry.prompt,
        includePreview: config.includePreview,
      });
      lastAttemptAt = now();
      await sendTelegramText({
        token,
        chatIds: config.chatIds,
        apiBase: config.apiBase,
        proxyUrl: config.proxyUrl,
      }, text, { transport });
      lastSentAt = now();
      lastError = '';
      lastErrorAt = 0;
      cancelRetry(key);
    } catch (error) {
      notifiedKeys.delete(key);
      lastError = redactSecrets(error?.message || error, [token]);
      lastErrorAt = now();
      try {
        logger?.warn?.(`[telegram] push failed: ${lastError}`);
      } catch { /* ignore logging failures */ }
      scheduleRetry(key);
    }
  }

  function enqueue(key) {
    queue = queue
      .then(() => (disposed ? undefined : deliver(key)))
      .catch(() => { /* deliver already records errors */ });
    return queue;
  }

  async function saveConfig(draft = {}) {
    const raw = draft && typeof draft === 'object' ? draft : {};
    const current = getSettings() || {};
    const enabled = raw.enabled === true;
    const chatIds = parseChatIds(raw.chatIds ?? current.telegramChatIds ?? '');
    const apiBase = resolveTelegramApiBase(raw.apiBase ?? current.telegramApiBase ?? '');
    const proxyUrl = resolveTelegramProxyUrl(raw.proxyUrl ?? current.telegramProxyUrl ?? '');
    const includePreview = raw.includePreview !== false;
    const newToken = normalizeTelegramToken(raw.botToken ?? '');
    if (enabled && !chatIds.length) throw new Error('启用前请填写至少一个 Telegram Chat ID。');
    if (enabled && !newToken && !tokenStore.has()) throw new Error('启用前请填写 Telegram Bot Token。');
    if (newToken) await tokenStore.set(newToken);
    const target = getSettings();
    target.telegramNotifyEnabled = enabled;
    target.telegramChatIds = chatIds.join(', ');
    target.telegramApiBase = apiBase === DEFAULT_TELEGRAM_API_BASE ? '' : apiBase;
    target.telegramProxyUrl = proxyUrl;
    target.telegramIncludePreview = includePreview;
    try {
      saveSettings();
    } catch (error) {
      throw new Error(`保存 Telegram 设置失败：${error?.message || '本地磁盘写入失败'}`);
    }
    return getPublicState();
  }

  async function test(draft = {}) {
    const raw = draft && typeof draft === 'object' ? draft : {};
    const current = getSettings() || {};
    const typedToken = normalizeTelegramToken(raw.botToken ?? '');
    const token = typedToken || await tokenStore.get();
    if (!token) throw new Error('请先填写 Telegram Bot Token。');
    const chatIds = parseChatIds(raw.chatIds ?? current.telegramChatIds ?? '');
    if (!chatIds.length) throw new Error('请填写至少一个 Telegram Chat ID。');
    const apiBase = resolveTelegramApiBase(raw.apiBase ?? current.telegramApiBase ?? '');
    const proxyUrl = resolveTelegramProxyUrl(raw.proxyUrl ?? current.telegramProxyUrl ?? '');
    const includePreview = raw.includePreview !== false;
    lastAttemptAt = now();
    try {
      await sendTelegramText({ token, chatIds, apiBase, proxyUrl }, formatTelegramTestMessage(includePreview), { transport });
      lastSentAt = now();
      lastError = '';
      lastErrorAt = 0;
    } catch (error) {
      lastError = redactSecrets(error?.message || error, [token, proxyUrl]);
      lastErrorAt = now();
      throw new Error(lastError);
    }
    return { ok: true };
  }

  function sync(pendingList = []) {
    const nextPending = new Map();
    const accounts = Array.isArray(pendingList) ? pendingList : [];
    for (const account of accounts) {
      if (!account || typeof account !== 'object') continue;
      const accountId = String(account.accountId || '');
      const alias = typeof account.alias === 'string' ? account.alias : '';
      const prompts = Array.isArray(account.prompts) ? account.prompts : [];
      for (const prompt of prompts) {
        if (!prompt || typeof prompt !== 'object' || !prompt.id) continue;
        const key = promptKey(accountId, String(prompt.id));
        nextPending.set(key, { accountId, alias, prompt });
      }
    }
    for (const key of [...pendingEntries.keys()]) {
      if (!nextPending.has(key)) {
        pendingEntries.delete(key);
        notifiedKeys.delete(key);
        cancelRetry(key);
      }
    }
    for (const [key, entry] of nextPending) pendingEntries.set(key, entry);
    if (disposed || !isReady()) return queue;
    for (const key of pendingEntries.keys()) {
      if (notifiedKeys.has(key) || retryStates.get(key)?.timer) continue;
      notifiedKeys.add(key);
      enqueue(key);
    }
    return queue;
  }

  function dispose() {
    disposed = true;
    for (const key of [...retryStates.keys()]) cancelRetry(key);
    notifiedKeys.clear();
    pendingEntries.clear();
  }

  return {
    getPublicState,
    saveConfig,
    test,
    sync,
    dispose,
    getCampusUrl,
  };
}
