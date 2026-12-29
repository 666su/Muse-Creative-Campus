// Telegram push notifications for pending Muse choices / approvals.
//
// This module is intentionally free of Electron imports so validation,
// message formatting, token storage and notification de-duplication can be
// unit-tested with plain Node. The Electron main process injects safeStorage
// (for the bot token) and an HTTP transport.
//
// The bot token and proxy credentials are never written to desktop-settings.json,
// returned to a renderer, or included in error text. Only encrypted blobs live
// in telegram-bot-token.json / telegram-proxy-auth.json, protected by the OS
// credential store. desktop-settings.json stores only the userinfo-free proxy
// endpoint.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
export const TELEGRAM_MAX_MESSAGE_CHARS = 4000;
export const TELEGRAM_MAX_CHAT_IDS = 10;
export const TELEGRAM_MAX_TOKEN_LENGTH = 256;
export const TELEGRAM_DEFAULT_RETRY_DELAYS_MS = Object.freeze([15000, 60000, 180000]);
export const TELEGRAM_CALLBACK_PREFIX = 'mcc';
export const TELEGRAM_CALLBACK_TTL_MS = 24 * 60 * 60 * 1000;
export const TELEGRAM_POLL_TIMEOUT_SEC = 25;
export const TELEGRAM_POLL_LIMIT = 10;
export const TELEGRAM_POLL_ERROR_DELAYS_MS = Object.freeze([5000, 15000, 30000]);
export const TELEGRAM_BUTTON_TEXT_MAX = 64;
export const TELEGRAM_TITLE_MAX = 2000;
export const TELEGRAM_OPTION_TEXT_MAX = 1000;
const TELEGRAM_PRIVATE_CHAT_ID_RE = /^[1-9]\d*$/;
const TELEGRAM_CALLBACK_TOKEN_RE = /^[A-Za-z0-9_-]{1,32}$/;
const TELEGRAM_CALLBACK_OPTION_RE = /^(?:0|[1-9]\d*)$/;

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

// A private Telegram chat has a positive numeric Chat ID; group, supergroup and
// channel IDs are negative (or use @usernames). Only these private chats may
// receive actionable inline buttons. Other configured recipients still receive
// the notification text without any button.
export function isTelegramPrivateChatId(raw) {
  return TELEGRAM_PRIVATE_CHAT_ID_RE.test(String(raw ?? '').trim());
}

// Button callbacks are control input for Muse. Only allow them to be fetched
// or acknowledged over HTTPS, or over HTTP to a strict loopback address used
// by local debug/mock servers. One-way notifications and the test message keep
// supporting a user-configured remote HTTP Bot API endpoint.
export function isTelegramCallbackApiBaseSecure(raw) {
  try {
    const parsed = new URL(resolveTelegramApiBase(raw));
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === '127.0.0.1' || host === '::1' || host === 'localhost';
  } catch {
    return false;
  }
}

export function assertTelegramCallbackApiBase(raw) {
  const base = resolveTelegramApiBase(raw);
  if (!isTelegramCallbackApiBaseSecure(base)) {
    throw new Error('Telegram 按钮回传仅支持 HTTPS，或本机回环地址（127.0.0.1 / ::1 / localhost）的 HTTP 调试端点。');
  }
  return base;
}

export function parseTelegramProxyUrl(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { endpoint: '', hasAuth: false, username: '', password: '' };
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
  let username = '';
  let password = '';
  try {
    username = parsed.username ? decodeURIComponent(parsed.username) : '';
    password = parsed.password ? decodeURIComponent(parsed.password) : '';
  } catch {
    throw new Error('Telegram 代理认证信息格式无效。');
  }
  const hasAuth = Boolean(username || password);
  if (hasAuth && !username) throw new Error('Telegram 代理认证缺少用户名。');
  return {
    endpoint: `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`,
    hasAuth,
    username,
    password,
  };
}

export function normalizeTelegramProxyAuth(auth) {
  const username = String(auth?.username ?? '');
  const password = String(auth?.password ?? '');
  if (!username) throw new Error('Telegram 代理认证缺少用户名。');
  if (username.length > 255 || password.length > 512) {
    throw new Error('Telegram 代理认证信息过长。');
  }
  if (/[\u0000-\u001f\u007f]/.test(username) || /[\u0000-\u001f\u007f]/.test(password)) {
    throw new Error('Telegram 代理认证信息包含不可用的控制字符。');
  }
  if (username.includes(':')) throw new Error('Telegram 代理用户名不能包含英文冒号（:）。');
  return { username, password };
}

export function resolveTelegramProxyEndpoint(raw) {
  return parseTelegramProxyUrl(raw).endpoint;
}

function composeTelegramProxyUrl(endpoint, auth) {
  if (!endpoint) return '';
  if (!auth) return endpoint;
  const clean = normalizeTelegramProxyAuth(auth);
  const separator = endpoint.indexOf('://');
  if (separator < 0) throw new Error('Telegram 代理地址格式无效。');
  const split = separator + 3;
  const authText = `${encodeURIComponent(clean.username)}${clean.password ? `:${encodeURIComponent(clean.password)}` : ''}@`;
  return `${endpoint.slice(0, split)}${authText}${endpoint.slice(split)}`;
}

function safeTelegramProxyEndpoint(raw) {
  try {
    return resolveTelegramProxyEndpoint(raw);
  } catch {
    return '';
  }
}

export function resolveTelegramProxyUrl(raw) {
  const parsed = parseTelegramProxyUrl(raw);
  if (!parsed.endpoint) return '';
  if (!parsed.hasAuth) return parsed.endpoint;
  return composeTelegramProxyUrl(parsed.endpoint, { username: parsed.username, password: parsed.password });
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
  return Array.from(String(value ?? '').replace(/\s+/g, ' ').trim())
    .slice(0, maxLength)
    .join('');
}

function buttonCaption(label) {
  return cleanInlineText(label, TELEGRAM_BUTTON_TEXT_MAX).toLowerCase();
}

function hasDuplicateButtonCaptions(optionLabels) {
  const seen = new Set();
  for (const label of optionLabels) {
    const key = buttonCaption(label);
    if (!key) continue;
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

export function formatTelegramPromptMessage({
  alias,
  prompt,
  includePreview = true,
  actionable = true,
} = {}) {
  const typeLabel = prompt?.type === 'approval' ? '等待你授权' : '等待你选择';
  const lines = [
    '🔔 Muse Creative Campus 需要你处理',
    `账号：${cleanInlineText(alias, 120) || 'Muse 账号'}`,
    `类型：${typeLabel}`,
  ];
  const optionLabels = Array.isArray(prompt?.options)
    ? prompt.options
      .slice(0, 10)
      .map((option) => cleanInlineText(option?.label, TELEGRAM_OPTION_TEXT_MAX))
      .filter(Boolean)
    : [];
  if (includePreview !== false) {
    const title = cleanInlineText(prompt?.title, TELEGRAM_TITLE_MAX);
    if (title) lines.push(`事项：${title}`);
  }
  const needsTextOptions = optionLabels.some((label) => [...label].length > TELEGRAM_BUTTON_TEXT_MAX)
    || hasDuplicateButtonCaptions(optionLabels);
  if (!actionable) {
    if (optionLabels.length) lines.push(`选项：${optionLabels.join(' / ')}`);
  } else if (needsTextOptions && optionLabels.length) {
    lines.push('选项：');
    optionLabels.forEach((label, index) => lines.push(`${index + 1}. ${label}`));
  }
  lines.push(actionable
    ? '私聊消息可点击下方按钮把选择送回 Muse，点击后需等待 Muse 页面确认；也可以打开桌面端的「待处理」页处理。'
    : '请打开桌面端的「待处理」页处理；此推送只提醒，不会替你选择或授权。');
  return lines.join('\n');
}

function promptOptionLabels(prompt) {
  return Array.isArray(prompt?.options)
    ? prompt.options.slice(0, 10).map((option) => cleanInlineText(option?.label, TELEGRAM_OPTION_TEXT_MAX))
    : [];
}

function promptSnapshot(prompt) {
  return {
    type: prompt?.type === 'approval' ? 'approval' : 'choice',
    title: cleanInlineText(prompt?.title, TELEGRAM_TITLE_MAX),
    optionLabels: promptOptionLabels(prompt),
  };
}

function samePromptSnapshot(a, b) {
  return Boolean(a && b)
    && a.type === b.type
    && a.title === b.title
    && a.optionLabels.length === b.optionLabels.length
    && a.optionLabels.every((label, index) => label === b.optionLabels[index]);
}

function telegramButtonLabels(prompt) {
  const options = Array.isArray(prompt?.options) ? prompt.options.slice(0, 10) : [];
  if (!options.length) return null;
  const labels = options.map((option, index) => ({
    index,
    label: cleanInlineText(option?.label, TELEGRAM_OPTION_TEXT_MAX) || `选项 ${index + 1}`,
  }));
  // Telegram caps button captions at 64 characters. Long or colliding labels
  // would become indistinguishable, so switch every button to a numbered
  // caption and put the full option text in the message body instead.
  const useNumbered = labels.some(({ label }) => [...label].length > TELEGRAM_BUTTON_TEXT_MAX)
    || hasDuplicateButtonCaptions(labels.map(({ label }) => label));
  if (useNumbered) {
    return labels.map(({ index }) => ({ index, label: `选项 ${index + 1}` }));
  }
  return labels;
}

export function buildPromptReplyMarkup(prompt, token) {
  const cleanToken = String(token ?? '');
  if (!TELEGRAM_CALLBACK_TOKEN_RE.test(cleanToken)) return null;
  const labels = telegramButtonLabels(prompt);
  if (!labels) return null;
  return {
    inline_keyboard: labels.map(({ index, label }) => [{
      text: label,
      callback_data: `${TELEGRAM_CALLBACK_PREFIX}:${cleanToken}:${index}`,
    }]),
  };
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

export async function callTelegramApi({
  token,
  apiBase = '',
  proxyUrl = '',
  method,
  params = {},
  transport,
  timeoutMs = 15000,
  secrets = [],
  signal = null,
} = {}) {
  const normalizedToken = normalizeTelegramToken(token);
  if (!normalizedToken) throw new Error('请填写 Telegram Bot Token。');
  if (!method || !/^[A-Za-z][A-Za-z0-9_]*$/.test(String(method))) {
    throw new Error('Telegram API 方法无效。');
  }
  if (typeof transport !== 'function') throw new Error('Telegram 发送通道不可用。');
  const base = resolveTelegramApiBase(apiBase);
  const proxy = resolveTelegramProxyUrl(proxyUrl);
  const proxySecret = proxy ? proxy.replace(/^https?:\/\//i, '').split('@')[0] : '';
  const allSecrets = [normalizedToken, proxy, proxySecret, ...(Array.isArray(secrets) ? secrets : [])];
  const url = `${base}/bot${normalizedToken}/${method}`;
  const body = params && typeof params === 'object' && Object.keys(params).length
    ? JSON.stringify(params)
    : '';
  let response;
  try {
    response = await transport({
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'MuseCampus-Notify/2.0',
      },
      body,
      proxyUrl: proxy,
      timeoutMs,
      signal,
    });
  } catch (error) {
    throw new Error(redactSecrets(error?.message || error, allSecrets));
  }
  const status = Number(response?.status) || 0;
  const responseText = String(response?.text ?? '');
  let parsed = null;
  try { parsed = JSON.parse(responseText); } catch { /* non-JSON response */ }
  if (status >= 200 && status < 300 && parsed?.ok !== false) {
    return parsed?.result ?? null;
  }
  const description = parsed && typeof parsed.description === 'string'
    ? parsed.description
    : responseText.slice(0, 240);
  throw new Error(redactSecrets(
    `Telegram 返回 HTTP ${status}: ${description || '未知错误'}`,
    allSecrets,
  ));
}

export async function sendTelegramText(config, text, {
  transport,
  timeoutMs = 15000,
  replyMarkup = null,
  replyMarkupChatIds = null,
} = {}) {
  const token = normalizeTelegramToken(config?.token);
  if (!token) throw new Error('请填写 Telegram Bot Token。');
  const chatIds = parseChatIds(config?.chatIds);
  if (!chatIds.length) throw new Error('请填写 Telegram Chat ID。');
  if (typeof transport !== 'function') throw new Error('Telegram 发送通道不可用。');
  const apiBase = resolveTelegramApiBase(config?.apiBase);
  if (replyMarkup && !isTelegramCallbackApiBaseSecure(apiBase)) {
    throw new Error('Telegram 按钮回传仅支持 HTTPS，或本机回环地址（127.0.0.1 / ::1 / localhost）的 HTTP 调试端点。');
  }
  const eligibleChatIds = replyMarkupChatIds == null ? null : new Set(parseChatIds(replyMarkupChatIds));
  const proxyUrl = resolveTelegramProxyUrl(config?.proxyUrl);
  const chunks = splitTextChunks(text, TELEGRAM_MAX_MESSAGE_CHARS);
  const proxySecret = proxyUrl ? proxyUrl.replace(/^https?:\/\//i, '').split('@')[0] : '';
  let proxyAuth = null;
  try { proxyAuth = parseTelegramProxyUrl(proxyUrl); } catch { proxyAuth = null; }
  const secrets = [token, proxyUrl, proxySecret, proxyAuth?.username, proxyAuth?.password];
  const errors = [];
  const messages = [];
  let sent = 0;
  for (const chatId of chatIds) {
    for (let index = 0; index < chunks.length; index += 1) {
      const chunk = chunks[index];
      const actionable = Boolean(
        replyMarkup
        && index === chunks.length - 1
        && (eligibleChatIds === null || eligibleChatIds.has(String(chatId))),
      );
      const params = {
        chat_id: chatId,
        text: chunk,
        disable_web_page_preview: true,
      };
      if (actionable) params.reply_markup = replyMarkup;
      try {
        const result = await callTelegramApi({
          token,
          apiBase,
          proxyUrl,
          method: 'sendMessage',
          params,
          transport,
          timeoutMs,
          secrets,
        });
        sent += 1;
        messages.push({
          chatId,
          messageId: Number.isInteger(result?.message_id) ? result.message_id : null,
          text: chunk,
          actionable,
        });
      } catch (error) {
        errors.push(redactSecrets(
          `Telegram 请求失败（${chatId}）: ${error?.message || error}`,
          secrets,
        ));
      }
    }
  }
  if (errors.length) {
    const error = new Error(errors.join('；'));
    error.sent = sent;
    error.messages = messages;
    throw error;
  }
  return { sent, messages };
}

export async function getTelegramUpdates({
  token,
  apiBase = '',
  proxyUrl = '',
  offset = 0,
  timeoutSec = TELEGRAM_POLL_TIMEOUT_SEC,
  limit = TELEGRAM_POLL_LIMIT,
  transport,
  signal = null,
} = {}) {
  const base = assertTelegramCallbackApiBase(apiBase);
  const waitSec = Math.max(0, Number(timeoutSec) || 0);
  const batchLimit = Math.min(100, Math.max(1, Number(limit) || TELEGRAM_POLL_LIMIT));
  // Never call setWebhook/deleteWebhook here. If the bot already has a webhook
  // or another poller, Telegram answers getUpdates with 409 and the UI shows
  // the error; the existing webhook configuration is left untouched.
  const result = await callTelegramApi({
    token,
    apiBase: base,
    proxyUrl,
    method: 'getUpdates',
    params: {
      offset: Math.max(0, Number(offset) || 0),
      timeout: waitSec,
      // Keep each getUpdates response well below the transport's 64 KiB cap
      // even when callback updates carry their original message object.
      limit: batchLimit,
      allowed_updates: ['callback_query'],
    },
    transport,
    timeoutMs: (waitSec + 10) * 1000,
    signal,
  });
  return Array.isArray(result) ? result : [];
}

export async function answerTelegramCallback({
  token,
  apiBase = '',
  proxyUrl = '',
  callbackQueryId,
  text = '',
  showAlert = false,
  transport,
} = {}) {
  const base = assertTelegramCallbackApiBase(apiBase);
  return callTelegramApi({
    token,
    apiBase: base,
    proxyUrl,
    method: 'answerCallbackQuery',
    params: {
      callback_query_id: String(callbackQueryId || ''),
      text: cleanInlineText(text, 200),
      show_alert: showAlert === true,
    },
    transport,
  });
}

export async function editTelegramMessage({
  token,
  apiBase = '',
  proxyUrl = '',
  chatId,
  messageId,
  text,
  replyMarkup = null,
  transport,
} = {}) {
  const base = assertTelegramCallbackApiBase(apiBase);
  const params = {
    chat_id: chatId,
    message_id: messageId,
    text: String(text ?? ''),
  };
  if (replyMarkup) params.reply_markup = replyMarkup;
  return callTelegramApi({
    token,
    apiBase: base,
    proxyUrl,
    method: 'editMessageText',
    params,
    transport,
  });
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

// Encrypted storage for Telegram proxy authentication. The settings file keeps
// only the userinfo-free endpoint; username/password are encrypted with the OS
// credential store and never returned to renderers or written to logs.
export class TelegramProxyAuthStore {
  constructor(file, safeStorageBackend) {
    if (!file) throw new Error('Telegram 代理认证存储路径缺失。');
    if (!safeStorageBackend) throw new Error('系统安全存储不可用。');
    this.file = path.resolve(file);
    this.backend = safeStorageBackend;
    this.data = this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const auth = typeof parsed?.auth === 'string' && parsed.auth ? parsed.auth : '';
      return { version: 1, auth };
    } catch {
      return { version: 1, auth: '' };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  has() {
    return Boolean(this.data.auth);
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
    return new Error('系统安全存储当前不可用，无法安全保存 Telegram 代理认证（不会以明文保存）。请检查系统凭据服务后重试。');
  }

  async set(auth) {
    const clean = normalizeTelegramProxyAuth(auth);
    if (!(await this.isAvailable())) throw this.requireAvailableError();
    let buffer;
    try {
      buffer = await this.encryptString(JSON.stringify(clean));
    } catch {
      throw this.requireAvailableError();
    }
    if (!buffer || !buffer.length) throw this.requireAvailableError();
    const previous = this.data.auth;
    this.data.auth = Buffer.from(buffer).toString('base64');
    try {
      this.save();
    } catch (error) {
      this.data.auth = previous;
      throw new Error(`保存加密 Telegram 代理认证失败：${error?.message || '本地磁盘写入失败'}`);
    }
    return true;
  }

  async get() {
    const raw = this.data.auth;
    if (!raw) return null;
    if (!(await this.isAvailable())) {
      throw new Error('无法读取 Telegram 代理认证：系统安全存储当前不可用。请到设置窗口重新填写代理地址。');
    }
    let encrypted;
    try {
      encrypted = Buffer.from(raw, 'base64');
    } catch {
      throw new Error('无法解密 Telegram 代理认证（凭据数据损坏）。请到设置窗口重新填写代理地址。');
    }
    try {
      const { text, shouldReEncrypt } = await this.decryptString(encrypted);
      const auth = normalizeTelegramProxyAuth(JSON.parse(text));
      if (shouldReEncrypt) {
        try { await this.set(auth); } catch { /* best effort */ }
      }
      return auth;
    } catch (error) {
      if (error instanceof Error && /Telegram 代理认证/.test(error.message)) throw error;
      throw new Error('无法解密 Telegram 代理认证（系统安全存储不可用或凭据已损坏）。请到设置窗口重新填写代理地址。');
    }
  }

  async remove() {
    if (!this.data.auth) return false;
    this.data.auth = '';
    this.save();
    return true;
  }
}

// One-time, in-process migration for settings written by earlier builds that
// stored the full proxy URL (including userinfo) in desktop-settings.json.
// The caller persists only the userinfo-free endpoint after the encrypted auth
// has been written. If secure storage is unavailable the legacy file is left
// untouched and a visible pending state blocks Telegram settings saves.
export async function migrateLegacyTelegramProxy({ settings, proxyAuthStore, saveSettings = () => {} } = {}) {
  const raw = typeof settings?.telegramProxyUrl === 'string' ? settings.telegramProxyUrl : '';
  if (!raw.trim()) return { migrated: false, pending: false };
  let parsed;
  try {
    parsed = parseTelegramProxyUrl(raw);
  } catch {
    return {
      migrated: false,
      pending: true,
      error: '已保存的 Telegram 代理地址格式无效，请在设置中重新填写代理端点与代理认证。',
    };
  }
  if (!parsed.hasAuth) return { migrated: false, pending: false };
  if (!proxyAuthStore) {
    return {
      migrated: false,
      pending: true,
      error: '系统安全存储未初始化，无法迁移 Telegram 代理认证（不会以明文保存）。',
    };
  }
  try {
    await proxyAuthStore.set({ username: parsed.username, password: parsed.password });
  } catch {
    return {
      migrated: false,
      pending: true,
      error: '系统安全存储当前不可用，无法迁移已保存的 Telegram 代理认证（不会以明文保存或删除原设置）。请检查系统凭据服务后重启。',
    };
  }
  const previous = settings.telegramProxyUrl;
  settings.telegramProxyUrl = parsed.endpoint;
  try {
    saveSettings();
  } catch {
    settings.telegramProxyUrl = previous;
    try { await proxyAuthStore.remove(); } catch { /* best effort */ }
    return {
      migrated: false,
      pending: true,
      error: '无法写入迁移后的 Telegram 代理设置（不会以明文保存）。请检查设置文件权限后重启。',
    };
  }
  return { migrated: true, pending: false };
}

function promptKey(accountId, promptId) {
  return `${accountId}\u0000${promptId}`;
}

function makeConfigSnapshot(config) {
  return {
    enabled: config.enabled === true,
    chatIds: [...config.chatIds],
    apiBase: config.apiBase,
    proxyUrl: safeTelegramProxyEndpoint(config.proxyUrl),
  };
}

function sameConfigSnapshot(a, b) {
  return Boolean(a && b)
    && a.enabled === b.enabled
    && a.apiBase === b.apiBase
    && a.proxyUrl === b.proxyUrl
    && a.chatIds.length === b.chatIds.length
    && a.chatIds.every((chatId, index) => chatId === b.chatIds[index]);
}

export function createTelegramNotifier({
  tokenStore,
  proxyAuthStore = null,
  getSettings,
  saveSettings = () => {},
  getProxyMigrationState = () => ({ pending: false, error: '' }),
  transport,
  onChoosePrompt = null,
  getCampusUrl = () => '',
  makeCallbackToken = () => randomBytes(6).toString('base64url'),
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  retryDelaysMs = TELEGRAM_DEFAULT_RETRY_DELAYS_MS,
  pollTimeoutSec = TELEGRAM_POLL_TIMEOUT_SEC,
  pollErrorDelaysMs = TELEGRAM_POLL_ERROR_DELAYS_MS,
  logger = console,
  now = () => Date.now(),
} = {}) {
  if (!tokenStore) throw new Error('Telegram Token 存储未初始化。');
  if (typeof getSettings !== 'function') throw new Error('Telegram 设置读取器未初始化。');
  if (typeof transport !== 'function') throw new Error('Telegram 发送通道未初始化。');

  const notifiedKeys = new Set();
  const pendingEntries = new Map(); // key -> { accountId, alias, prompt }
  const retryStates = new Map(); // key -> { attempts, timer }
  const callbackEntries = new Map(); // token -> record
  const callbackTokenByKey = new Map(); // key -> token (active button message)
  let queue = Promise.resolve();
  let disposed = false;
  let lastSentAt = 0;
  let lastAttemptAt = 0;
  let lastError = '';
  let lastErrorAt = 0;
  let pollGeneration = 0;
  let pollingActive = false;
  let pollToken = '';
  let pollIdentity = '';
  let pollOffset = 0;
  let pollTimer = null;
  let pollError = '';
  let pollErrorAt = 0;
  let pollErrorAttempts = 0;
  let activePollAbort = null;

  function currentConfig() {
    const raw = getSettings() || {};
    let chatIds = [];
    try { chatIds = parseChatIds(raw.telegramChatIds || ''); } catch { chatIds = []; }
    const apiBase = typeof raw.telegramApiBase === 'string' ? raw.telegramApiBase : '';
    return {
      enabled: raw.telegramNotifyEnabled === true,
      chatIds,
      apiBase,
      proxyUrl: typeof raw.telegramProxyUrl === 'string' ? raw.telegramProxyUrl : '',
      includePreview: raw.telegramIncludePreview !== false,
      callbackBaseSecure: isTelegramCallbackApiBaseSecure(apiBase),
      privateChatIds: chatIds.filter((chatId) => isTelegramPrivateChatId(chatId)),
    };
  }

  function hasProxyAuth() {
    return Boolean(proxyAuthStore && typeof proxyAuthStore.has === 'function' && proxyAuthStore.has());
  }

  function proxyMigrationState() {
    const state = typeof getProxyMigrationState === 'function' ? getProxyMigrationState() : null;
    return {
      pending: state?.pending === true,
      error: typeof state?.error === 'string' ? state.error : '',
    };
  }

  async function resolveProxyUrlForSend(endpoint, authOverride = null) {
    const safeEndpoint = safeTelegramProxyEndpoint(endpoint);
    if (!safeEndpoint) return '';
    if (authOverride) return composeTelegramProxyUrl(safeEndpoint, authOverride);
    if (!hasProxyAuth()) return safeEndpoint;
    let auth;
    try {
      auth = await proxyAuthStore.get();
    } catch {
      throw new Error('无法读取 Telegram 代理认证：系统安全存储当前不可用或凭据已损坏。请到设置窗口重新填写代理地址（不会改用直连）。');
    }
    if (!auth) return safeEndpoint;
    return composeTelegramProxyUrl(safeEndpoint, auth);
  }

  function isReady() {
    const config = currentConfig();
    return Boolean(config.enabled && config.chatIds.length && tokenStore.has() && !proxyMigrationState().pending);
  }

  function getPublicState() {
    const config = currentConfig();
    const hasToken = tokenStore.has();
    const migration = proxyMigrationState();
    const safeEndpoint = safeTelegramProxyEndpoint(config.proxyUrl);
    return {
      enabled: config.enabled,
      hasToken,
      configured: Boolean(hasToken && config.chatIds.length),
      chatIds: config.chatIds.join(', '),
      apiBase: config.apiBase,
      proxyUrl: safeEndpoint,
      proxyAuthSet: Boolean(safeEndpoint && hasProxyAuth()),
      proxyMigrationPending: migration.pending,
      proxyMigrationError: migration.error,
      includePreview: config.includePreview,
      lastSentAt,
      lastAttemptAt,
      lastError,
      lastErrorAt,
      pendingCount: pendingEntries.size,
      polling: pollingActive,
      pollError,
      pollErrorAt,
      buttonBaseSecure: config.callbackBaseSecure,
      buttonNotice: config.enabled && !config.callbackBaseSecure
        ? '按钮回传已禁用：Telegram API 地址需使用 HTTPS，或本机回环地址的 HTTP 调试端点；当前仍会发送文字通知。'
        : '',
    };
  }

  function stopPolling() {
    pollGeneration += 1;
    pollingActive = false;
    if (activePollAbort) {
      try { activePollAbort.abort(); } catch { /* ignore */ }
      activePollAbort = null;
    }
    if (pollTimer) {
      clearTimeoutFn(pollTimer);
      pollTimer = null;
    }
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

  function deleteCallbackRecord(token) {
    const record = callbackEntries.get(token);
    if (!record) return null;
    callbackEntries.delete(token);
    if (callbackTokenByKey.get(record.key) === token) callbackTokenByKey.delete(record.key);
    return record;
  }

  function callbackRecordForKey(key) {
    const token = callbackTokenByKey.get(key);
    if (!token) return null;
    return callbackEntries.get(token) || null;
  }

  function makeCallbackEntry(key, entry, config) {
    const existingToken = callbackTokenByKey.get(key);
    if (existingToken) {
      const existing = callbackEntries.get(existingToken);
      if (existing) {
        const samePrompt = samePromptSnapshot(existing.prompt, promptSnapshot(entry.prompt));
        const sameConfig = sameConfigSnapshot(existing.config, makeConfigSnapshot(config));
        if (!existing.invalidated && !existing.inFlight && !existing.clicked && samePrompt && sameConfig) {
          return existing;
        }
        deleteCallbackRecord(existingToken);
      } else {
        callbackTokenByKey.delete(key);
      }
    }
    let token = '';
    for (let guard = 0; guard < 20; guard += 1) {
      const candidate = String(makeCallbackToken() || '');
      if (TELEGRAM_CALLBACK_TOKEN_RE.test(candidate) && !callbackEntries.has(candidate)) {
        token = candidate;
        break;
      }
    }
    if (!token) return null;
    const snapshot = promptSnapshot(entry.prompt);
    const record = {
      token,
      key,
      accountId: entry.accountId,
      promptId: entry.prompt.id,
      prompt: snapshot,
      optionLabels: snapshot.optionLabels,
      createdAt: now(),
      messages: [],
      text: '',
      config: makeConfigSnapshot(config),
      inFlight: null,
      clicked: null,
      goneDuringFlight: false,
      invalidated: false,
    };
    callbackEntries.set(token, record);
    callbackTokenByKey.set(key, token);
    return record;
  }

  async function editCallbackMessages(record, suffix = '') {
    if (!record?.messages?.length) return;
    let token;
    try {
      token = await tokenStore.get();
    } catch {
      return;
    }
    if (!token) return;
    const config = currentConfig();
    if (!config.callbackBaseSecure) return;
    let proxyUrl = '';
    try {
      proxyUrl = await resolveProxyUrlForSend(config.proxyUrl);
    } catch {
      return;
    }
    const text = suffix ? `${record.text}\n\n${suffix}` : record.text;
    for (const message of record.messages) {
      if (!message || !Number.isInteger(message.messageId) || message.chatId == null) continue;
      try {
        await editTelegramMessage({
          token,
          apiBase: config.apiBase,
          proxyUrl,
          chatId: message.chatId,
          messageId: message.messageId,
          text,
          replyMarkup: { inline_keyboard: [] },
          transport,
        });
      } catch { /* best effort: the button mapping is already gone */ }
    }
  }

  async function retireCallbackToken(token, { resolutionText = '' } = {}) {
    const record = callbackEntries.get(token);
    if (!record) return;
    record.invalidated = true;
    deleteCallbackRecord(token);
    await editCallbackMessages(record, resolutionText);
  }

  async function retireCallbackByKey(key, options = {}) {
    const token = callbackTokenByKey.get(key);
    if (!token) return;
    await retireCallbackToken(token, options);
  }

  function invalidateAllCallbacks(reasonText) {
    const records = [...callbackEntries.values()];
    callbackEntries.clear();
    callbackTokenByKey.clear();
    for (const record of records) {
      record.invalidated = true;
      record.inFlight = null;
      if (record.messages.length) {
        void editCallbackMessages(record, reasonText).catch(() => {});
      }
    }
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
    let proxyUrl = '';
    let callback = null;
    let text = '';
    try {
      token = await tokenStore.get();
      if (!token) {
        notifiedKeys.delete(key);
        lastError = '未保存 Telegram Bot Token。';
        lastErrorAt = now();
        return;
      }
      const snapshot = promptSnapshot(entry.prompt);
      const buttonLabels = telegramButtonLabels(entry.prompt);
      const actionable = Boolean(
        config.callbackBaseSecure
        && config.privateChatIds.length
        && buttonLabels
      );
      text = formatTelegramPromptMessage({
        alias: entry.alias,
        prompt: entry.prompt,
        includePreview: config.includePreview,
        actionable,
      });
      callback = actionable ? makeCallbackEntry(key, entry, config) : null;
      let replyMarkup = null;
      if (callback) {
        replyMarkup = buildPromptReplyMarkup(entry.prompt, callback.token);
        if (!replyMarkup) {
          deleteCallbackRecord(callback.token);
          callback = null;
        } else {
          callback.text = text;
        }
      }
      const currentEntry = pendingEntries.get(key);
      if (!currentEntry || !samePromptSnapshot(snapshot, promptSnapshot(currentEntry.prompt))) {
        notifiedKeys.delete(key);
        if (callback) deleteCallbackRecord(callback.token);
        return;
      }
      proxyUrl = await resolveProxyUrlForSend(config.proxyUrl);
      lastAttemptAt = now();
      const result = await sendTelegramText({
        token,
        chatIds: config.chatIds,
        apiBase: config.apiBase,
        proxyUrl,
      }, text, {
        transport,
        replyMarkup,
        replyMarkupChatIds: callback ? config.privateChatIds : null,
      });
      if (callback) {
        const delivered = (Array.isArray(result?.messages) ? result.messages : [])
          .filter((message) => message?.actionable === true
            && Number.isInteger(message?.messageId)
            && message?.chatId != null);
        callback.messages = delivered;
        callback.text = text;
        const stillMapped = callbackEntries.get(callback.token) === callback;
        if (!stillMapped) {
          if (delivered.length) {
            void editCallbackMessages(callback, '（配置已变更或事项已更新，请打开桌面端处理）').catch(() => {});
          }
        } else if (!delivered.length) {
          deleteCallbackRecord(callback.token);
        } else {
          const latest = pendingEntries.get(key);
          if (!latest || !samePromptSnapshot(snapshot, promptSnapshot(latest.prompt))) {
            deleteCallbackRecord(callback.token);
            void editCallbackMessages(callback, '（事项已从 Muse 页面消失，请打开桌面端处理）').catch(() => {});
          }
        }
      }
      lastSentAt = now();
      lastError = '';
      lastErrorAt = 0;
      cancelRetry(key);
    } catch (error) {
      notifiedKeys.delete(key);
      if (callback) {
        callback.text = text;
        const partial = (Array.isArray(error?.messages) ? error.messages : [])
          .filter((message) => message?.actionable === true
            && Number.isInteger(message?.messageId)
            && message?.chatId != null);
        deleteCallbackRecord(callback.token);
        if (partial.length) {
          callback.messages = partial;
          void editCallbackMessages(callback, '（推送未完成，这些按钮已失效；请在桌面端处理）').catch(() => {});
        }
      }
      lastError = redactSecrets(error?.message || error, [token, proxyUrl]);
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

  async function handleCallbackQuery(callbackQuery, config) {
    const callbackId = String(callbackQuery?.id || '');
    const message = callbackQuery?.message || {};
    const chat = message.chat || {};
    const chatId = chat.id;
    const messageId = Number(message.message_id);
    const from = callbackQuery?.from;
    const data = String(callbackQuery?.data || '');
    const answer = async (text, showAlert = false) => {
      if (!callbackId) return;
      let tokenForAnswer = pollToken;
      if (!tokenForAnswer) {
        try { tokenForAnswer = await tokenStore.get() || ''; } catch { tokenForAnswer = ''; }
      }
      if (!tokenForAnswer) return;
      try {
        const proxyUrl = await resolveProxyUrlForSend(config.proxyUrl);
        await answerTelegramCallback({
          token: tokenForAnswer,
          apiBase: config.apiBase,
          proxyUrl,
          callbackQueryId: callbackId,
          text,
          showAlert,
          transport,
        });
      } catch { /* answering is best effort */ }
    };

    if (!config.enabled) {
      return { ok: false, error: 'disabled' };
    }
    if (!config.callbackBaseSecure) {
      return { ok: false, error: 'insecure_api_base' };
    }
    // Only a configured positive numeric Chat ID in a private chat may control
    // Muse, and in that chat Telegram's from.id must equal the Chat ID. Groups,
    // supergroups, channels and mismatched senders are always rejected.
    if (!isTelegramPrivateChatId(chatId) || String(chat.type || '') !== 'private') {
      await answer('这个按钮不在已配置的私聊中，已拒绝。', true);
      return { ok: false, error: 'unconfigured_chat' };
    }
    if (!from || from.is_bot === true || String(from.id) !== String(chatId)) {
      await answer('发送者与当前私聊不匹配，已拒绝。', true);
      return { ok: false, error: 'sender_mismatch' };
    }
    const configuredChatId = config.chatIds.find((id) => id === String(chatId));
    if (!configuredChatId) {
      await answer('这个按钮不属于当前配置的 Chat。', true);
      return { ok: false, error: 'unconfigured_chat' };
    }
    const parts = data.split(':');
    if (parts.length !== 3 || parts[0] !== TELEGRAM_CALLBACK_PREFIX) {
      await answer('这个按钮已失效，请打开桌面端处理。', true);
      return { ok: false, error: 'invalid_callback' };
    }
    const token = parts[1];
    const optionText = parts[2];
    if (!TELEGRAM_CALLBACK_TOKEN_RE.test(token) || !TELEGRAM_CALLBACK_OPTION_RE.test(optionText)) {
      await answer('这个按钮已失效，请打开桌面端处理。', true);
      return { ok: false, error: 'invalid_callback' };
    }
    const optionIndex = Number(optionText);
    const record = callbackEntries.get(token);
    if (!record) {
      await answer('这个事项已处理或已失效。');
      return { ok: false, error: 'expired' };
    }
    if (now() - record.createdAt > TELEGRAM_CALLBACK_TTL_MS) {
      await retireCallbackToken(token, { resolutionText: '（已过期，请在桌面端处理）' });
      await answer('这个事项已过期，请打开桌面端处理。', true);
      return { ok: false, error: 'expired' };
    }
    if (!Number.isInteger(messageId) || messageId <= 0) {
      await answer('原消息已失效，请打开桌面端处理。', true);
      return { ok: false, error: 'message_mismatch' };
    }
    const matchedMessage = record.messages.some((item) => (
      item && String(item.chatId) === String(chatId) && item.messageId === messageId
    ));
    if (!matchedMessage) {
      await answer('这个按钮不属于原消息，已拒绝。', true);
      return { ok: false, error: 'message_mismatch' };
    }
    if (!sameConfigSnapshot(record.config, makeConfigSnapshot(config))) {
      await retireCallbackToken(token, { resolutionText: '（Telegram 配置已变更，请打开桌面端处理）' });
      await answer('Telegram 配置已变更，这个按钮已失效。', true);
      return { ok: false, error: 'config_changed' };
    }
    const pendingEntry = pendingEntries.get(record.key);
    if (!pendingEntry
      || pendingEntry.accountId !== record.accountId
      || pendingEntry.prompt.id !== record.promptId) {
      await retireCallbackToken(token, { resolutionText: '（事项已在桌面端处理或已从页面消失）' });
      await answer('这个事项已处理或已失效。');
      return { ok: false, error: 'no_longer_pending' };
    }
    if (!samePromptSnapshot(record.prompt, promptSnapshot(pendingEntry.prompt))) {
      await retireCallbackToken(token, { resolutionText: '（事项已更新，请打开桌面端或使用最新消息处理）' });
      await answer('这个事项已更新，请打开桌面端处理。', true);
      return { ok: false, error: 'prompt_changed' };
    }
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= record.optionLabels.length) {
      await answer('选项无效。', true);
      return { ok: false, error: 'invalid_option' };
    }
    const label = record.optionLabels[optionIndex];
    if (!label) {
      await answer('选项无效。', true);
      return { ok: false, error: 'invalid_option' };
    }
    if (record.inFlight) {
      await answer('这个事项正在处理中，请勿重复点击。');
      return { ok: false, error: 'in_flight', pendingConfirmation: true };
    }
    if (record.clicked) {
      const clickedLabel = record.clicked.label || label;
      await answer(record.clicked.uncertain
        ? `已尝试点击「${clickedLabel}」，结果待确认；请勿重复点击，可到桌面端核对。`
        : `已点击「${clickedLabel}」，等待 Muse 页面确认；请勿重复点击。`);
      return {
        ok: false,
        error: 'already_clicked',
        pendingConfirmation: true,
        alreadyClicked: true,
        label: clickedLabel,
      };
    }
    if (typeof onChoosePrompt !== 'function') {
      await answer('桌面端暂时无法处理这个选择。', true);
      return { ok: false, error: 'no_handler' };
    }

    // Claim the lock synchronously before awaiting the page handler. A second
    // click for this item can never execute the Muse page handler concurrently.
    record.inFlight = { optionIndex, label, startedAt: now() };
    let result;
    try {
      result = await onChoosePrompt({
        accountId: record.accountId,
        promptId: record.promptId,
        optionIndex,
        optionLabel: label,
      });
    } catch (error) {
      result = { ok: false, error: error?.message || String(error) };
    }
    if (callbackEntries.get(token) !== record || record.invalidated) {
      record.inFlight = null;
      await answer('这个按钮已失效或配置已变更，请打开桌面端核对处理结果。', true);
      return { ok: false, error: 'invalidated', pendingConfirmation: true };
    }
    record.inFlight = null;

    const resultOk = result?.ok === true && result?.clicked !== false;
    if (resultOk) {
      const clickedLabel = cleanInlineText(result?.label || label, 100) || label;
      record.clicked = {
        optionIndex,
        label: clickedLabel,
        clickedAt: now(),
        uncertain: result?.uncertain === true,
      };
      if (record.goneDuringFlight) {
        record.goneDuringFlight = false;
        const suffix = record.clicked.uncertain
          ? `（已尝试点击「${clickedLabel}」，结果待确认；Muse 页面已不再显示该事项，请到桌面端核对）`
          : `✅ 已点击「${clickedLabel}」，Muse 页面已不再显示该事项。`;
        await answer(record.clicked.uncertain
          ? '已尝试点击，Muse 页面已不再显示该事项；请到桌面端核对。'
          : `已点击「${clickedLabel}」，Muse 页面已不再显示该事项。`, record.clicked.uncertain);
        await retireCallbackToken(token, { resolutionText: suffix });
        return {
          ok: true,
          clicked: true,
          confirmed: !record.clicked.uncertain,
          label: clickedLabel,
        };
      }
      await answer(record.clicked.uncertain
        ? `已尝试点击「${clickedLabel}」，结果待确认；请勿重复点击，可到桌面端核对。`
        : `已点击「${clickedLabel}」，等待 Muse 页面确认；请勿重复点击。`);
      return {
        ok: true,
        clicked: true,
        pendingConfirmation: true,
        uncertain: record.clicked.uncertain,
        label: clickedLabel,
      };
    }

    const error = String(result?.error || '处理失败');
    const uncertain = result?.uncertain === true || result?.pendingConfirmation === true;
    if (uncertain) {
      record.clicked = {
        optionIndex,
        label,
        clickedAt: now(),
        uncertain: true,
      };
      if (record.goneDuringFlight) {
        record.goneDuringFlight = false;
        await answer(`结果不确定：${error}；Muse 页面已不再显示该事项，请到桌面端核对。`, true);
        await retireCallbackToken(token, {
          resolutionText: `（已尝试处理「${label}」，结果待确认；Muse 页面已不再显示该事项，请到桌面端核对）`,
        });
        return { ok: false, error, pendingConfirmation: true, uncertain: true, gone: true };
      }
      await answer(`结果不确定：${error}；请到桌面端「待处理」页核对，勿重复点击。`, true);
      return { ok: false, error, pendingConfirmation: true, uncertain: true };
    }

    if (record.goneDuringFlight) {
      record.goneDuringFlight = false;
      await answer(`处理失败：${error}；Muse 页面已不再显示该事项，请到桌面端核对。`, true);
      await retireCallbackToken(token, {
        resolutionText: `（处理失败；Muse 页面已不再显示该事项，请到桌面端核对）`,
      });
      return { ok: false, error, gone: true };
    }
    // Definite failure: keep the buttons as they were and allow a retry. Do not
    // edit the message or claim completion.
    await answer(`处理失败：${error}`, true);
    return { ok: false, error };
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== 'object') return { ok: false, error: 'invalid_update' };
    if (!update.callback_query) return { ok: true, skipped: true };
    const config = currentConfig();
    if (!config.enabled) return { ok: false, error: 'disabled' };
    if (!config.callbackBaseSecure) return { ok: false, error: 'insecure_api_base' };
    return handleCallbackQuery(update.callback_query, config);
  }

  async function ensurePolling() {
    if (disposed) return false;
    if (!isReady()) {
      stopPolling();
      pollError = '';
      pollErrorAt = 0;
      return false;
    }
    const config = currentConfig();
    if (!config.callbackBaseSecure || !config.privateChatIds.length) {
      stopPolling();
      pollError = '';
      pollErrorAt = 0;
      return false;
    }
    let token;
    try {
      token = await tokenStore.get();
    } catch (error) {
      stopPolling();
      pollError = redactSecrets(error?.message || error, []);
      pollErrorAt = now();
      return false;
    }
    if (!token) {
      stopPolling();
      return false;
    }
    const identity = `${token}\u0000${config.apiBase}\u0000${safeTelegramProxyEndpoint(config.proxyUrl)}`;
    if (pollingActive && identity === pollIdentity) return true;
    const identityChanged = identity !== pollIdentity;
    stopPolling();
    pollToken = token;
    if (identityChanged) {
      pollIdentity = identity;
      pollOffset = 0;
      pollErrorAttempts = 0;
    }
    const generation = pollGeneration;
    pollingActive = true;
    const schedule = (delay) => {
      if (disposed || !pollingActive || generation !== pollGeneration) return;
      if (pollTimer) clearTimeoutFn(pollTimer);
      pollTimer = setTimeoutFn(() => {
        pollTimer = null;
        void run();
      }, delay);
      if (typeof pollTimer?.unref === 'function') pollTimer.unref();
    };
    const run = async () => {
      if (disposed || !pollingActive || generation !== pollGeneration) return;
      let updates;
      const controller = new AbortController();
      activePollAbort = controller;
      try {
        const configNow = currentConfig();
        if (!configNow.enabled
          || !configNow.chatIds.length
          || !configNow.privateChatIds.length
          || !pollToken
          || !configNow.callbackBaseSecure) {
          if (activePollAbort === controller) activePollAbort = null;
          stopPolling();
          return;
        }
        const proxyUrl = await resolveProxyUrlForSend(configNow.proxyUrl);
        updates = await getTelegramUpdates({
          token: pollToken,
          apiBase: configNow.apiBase,
          proxyUrl,
          offset: pollOffset,
          timeoutSec: pollTimeoutSec,
          transport,
          signal: controller.signal,
        });
        if (activePollAbort === controller) activePollAbort = null;
        pollError = '';
        pollErrorAt = 0;
        pollErrorAttempts = 0;
      } catch (error) {
        if (activePollAbort === controller) activePollAbort = null;
        if (disposed || !pollingActive || generation !== pollGeneration) return;
        pollError = redactSecrets(error?.message || error, [pollToken]);
        pollErrorAt = now();
        try { logger?.warn?.(`[telegram] poll failed: ${pollError}`); } catch { /* ignore */ }
        const delay = pollErrorDelaysMs[Math.min(pollErrorAttempts, pollErrorDelaysMs.length - 1)] ?? 5000;
        pollErrorAttempts += 1;
        schedule(delay);
        return;
      }
      if (disposed || !pollingActive || generation !== pollGeneration) return;
      const list = Array.isArray(updates) ? updates : [];
      for (const update of list) {
        if (!update || typeof update !== 'object') continue;
        if (typeof update.update_id === 'number') pollOffset = Math.max(pollOffset, update.update_id + 1);
        if (!update.callback_query) continue;
        try {
          await handleUpdate(update);
        } catch (error) {
          try {
            logger?.warn?.(`[telegram] callback failed: ${redactSecrets(error?.message || error, [pollToken])}`);
          } catch { /* ignore */ }
        }
      }
      if (disposed || !pollingActive || generation !== pollGeneration) return;
      schedule(list.length ? 0 : 250);
    };
    void run();
    return true;
  }

  async function saveConfig(draft = {}) {
    const raw = draft && typeof draft === 'object' ? draft : {};
    const current = getSettings() || {};
    const migration = proxyMigrationState();
    const hasProxyInput = Object.prototype.hasOwnProperty.call(raw, 'proxyUrl');
    if (migration.pending && !hasProxyInput) {
      throw new Error(migration.error || 'Telegram 代理凭据尚未迁移到系统安全存储，暂不能保存设置。');
    }
    const previousEnabled = current.telegramNotifyEnabled === true;
    const previousIncludePreview = current.telegramIncludePreview !== false;
    let previousChatIds = [];
    try { previousChatIds = parseChatIds(current.telegramChatIds || ''); } catch { previousChatIds = []; }
    let previousApiBase = '';
    try { previousApiBase = resolveTelegramApiBase(current.telegramApiBase ?? ''); } catch { previousApiBase = String(current.telegramApiBase ?? ''); }
    const previousEndpoint = safeTelegramProxyEndpoint(current.telegramProxyUrl);
    const enabled = raw.enabled === true;
    const chatIds = parseChatIds(raw.chatIds ?? current.telegramChatIds ?? '');
    const apiBase = resolveTelegramApiBase(raw.apiBase ?? current.telegramApiBase ?? '');
    const includePreview = raw.includePreview !== false;
    const newToken = normalizeTelegramToken(raw.botToken ?? '');
    const previousEndpointValue = safeTelegramProxyEndpoint(current.telegramProxyUrl);
    let currentParsed = null;
    try { currentParsed = parseTelegramProxyUrl(current.telegramProxyUrl); } catch { currentParsed = null; }
    let endpoint = previousEndpointValue;
    let auth = null;
    if (hasProxyInput) {
      const parsed = parseTelegramProxyUrl(raw.proxyUrl);
      endpoint = parsed.endpoint;
      if (parsed.hasAuth) auth = { username: parsed.username, password: parsed.password };
    } else if (currentParsed?.hasAuth) {
      auth = { username: currentParsed.username, password: currentParsed.password };
    }
    if (enabled && !chatIds.length) throw new Error('启用前请填写至少一个 Telegram Chat ID。');
    if (enabled && !newToken && !tokenStore.has()) throw new Error('启用前请填写 Telegram Bot Token。');
    let authAction = 'keep';
    if (auth) authAction = 'set';
    else if (!endpoint) authAction = hasProxyAuth() ? 'remove' : 'keep';
    else if (endpoint !== previousEndpointValue) authAction = hasProxyAuth() ? 'remove' : 'keep';
    if (authAction === 'set' && !proxyAuthStore) {
      throw new Error('系统安全存储未初始化，无法安全保存 Telegram 代理认证（不会以明文保存）。');
    }
    if (authAction === 'set' && !(await proxyAuthStore.isAvailable())) {
      throw new Error('系统安全存储当前不可用，无法安全保存 Telegram 代理认证（不会以明文保存）。请检查系统凭据服务后重试。');
    }
    let previousAuth = null;
    if (authAction !== 'keep' && hasProxyAuth()) {
      try { previousAuth = await proxyAuthStore.get(); } catch { previousAuth = null; }
    }
    if (newToken) await tokenStore.set(newToken);
    let authChanged = false;
    try {
      if (authAction === 'set') {
        await proxyAuthStore.set(auth);
        authChanged = true;
      } else if (authAction === 'remove') {
        await proxyAuthStore.remove();
        authChanged = true;
      }
    } catch (error) {
      throw new Error(error?.message || '无法保存 Telegram 代理认证。');
    }
    const target = getSettings();
    const previousFields = {
      telegramNotifyEnabled: target.telegramNotifyEnabled,
      telegramChatIds: target.telegramChatIds,
      telegramApiBase: target.telegramApiBase,
      telegramProxyUrl: target.telegramProxyUrl,
      telegramIncludePreview: target.telegramIncludePreview,
    };
    target.telegramNotifyEnabled = enabled;
    target.telegramChatIds = chatIds.join(', ');
    target.telegramApiBase = apiBase === DEFAULT_TELEGRAM_API_BASE ? '' : apiBase;
    target.telegramProxyUrl = endpoint;
    target.telegramIncludePreview = includePreview;
    try {
      saveSettings();
    } catch (error) {
      Object.assign(target, previousFields);
      if (authChanged) {
        try {
          if (previousAuth) await proxyAuthStore.set(previousAuth);
          else await proxyAuthStore.remove();
        } catch { /* best effort rollback */ }
      }
      throw new Error(`保存 Telegram 设置失败：${error?.message || '本地磁盘写入失败'}`);
    }
    const configChanged = previousEnabled !== enabled
      || previousIncludePreview !== includePreview
      || previousChatIds.join('\u0000') !== chatIds.join('\u0000')
      || previousApiBase !== apiBase
      || previousEndpoint !== endpoint
      || Boolean(newToken)
      || authChanged;
    if (configChanged) {
      invalidateAllCallbacks('（Telegram 配置已变更，请打开桌面端处理）');
      notifiedKeys.clear();
      for (const key of [...retryStates.keys()]) cancelRetry(key);
    }
    if (!enabled) stopPolling();
    return getPublicState();
  }

  async function test(draft = {}) {
    const raw = draft && typeof draft === 'object' ? draft : {};
    const current = getSettings() || {};
    const migration = proxyMigrationState();
    const typedToken = normalizeTelegramToken(raw.botToken ?? '');
    const token = typedToken || await tokenStore.get();
    if (!token) throw new Error('请先填写 Telegram Bot Token。');
    const chatIds = parseChatIds(raw.chatIds ?? current.telegramChatIds ?? '');
    if (!chatIds.length) throw new Error('请填写至少一个 Telegram Chat ID。');
    const apiBase = resolveTelegramApiBase(raw.apiBase ?? current.telegramApiBase ?? '');
    const hasProxyInput = Object.prototype.hasOwnProperty.call(raw, 'proxyUrl');
    let endpoint = safeTelegramProxyEndpoint(current.telegramProxyUrl);
    let typedAuth = null;
    let endpointChanged = false;
    if (hasProxyInput) {
      const parsed = parseTelegramProxyUrl(raw.proxyUrl);
      endpointChanged = parsed.endpoint !== endpoint;
      endpoint = parsed.endpoint;
      if (parsed.hasAuth) typedAuth = { username: parsed.username, password: parsed.password };
    } else {
      if (migration.pending) {
        throw new Error(migration.error || 'Telegram 代理凭据尚未迁移到系统安全存储，暂不能发送测试消息。');
      }
      let currentParsed = null;
      try { currentParsed = parseTelegramProxyUrl(current.telegramProxyUrl); } catch { currentParsed = null; }
      if (currentParsed?.hasAuth) {
        endpoint = currentParsed.endpoint;
        typedAuth = { username: currentParsed.username, password: currentParsed.password };
      }
    }
    let proxyUrl = '';
    const includePreview = raw.includePreview !== false;
    lastAttemptAt = now();
    try {
      if (!endpoint) proxyUrl = '';
      else if (typedAuth) proxyUrl = composeTelegramProxyUrl(endpoint, typedAuth);
      else if (endpointChanged) proxyUrl = endpoint;
      else proxyUrl = await resolveProxyUrlForSend(endpoint);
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
        const token = callbackTokenByKey.get(key);
        const record = token ? callbackEntries.get(token) : null;
        if (record) {
          if (record.inFlight) {
            record.goneDuringFlight = true;
            if (callbackTokenByKey.get(key) === token) callbackTokenByKey.delete(key);
          } else {
            const suffix = record.clicked
              ? (record.clicked.uncertain
                ? `（已尝试点击「${record.clicked.label}」，结果待确认；Muse 页面已不再显示该事项，请到桌面端核对）`
                : `✅ 已点击「${record.clicked.label}」，Muse 页面已不再显示该事项。`)
              : '（事项已从 Muse 页面消失）';
            void retireCallbackToken(token, { resolutionText: suffix }).catch(() => {});
          }
        }
      } else {
        const entry = nextPending.get(key);
        const record = callbackRecordForKey(key);
        if (record && !samePromptSnapshot(record.prompt, promptSnapshot(entry.prompt))) {
          const token = record.token;
          if (token) {
            void retireCallbackToken(token, {
              resolutionText: '（事项已更新，旧按钮已失效；请打开桌面端或使用最新消息处理）',
            }).catch(() => {});
          }
          notifiedKeys.delete(key);
          cancelRetry(key);
        }
      }
    }
    for (const [key, entry] of nextPending) pendingEntries.set(key, entry);
    for (const [token, record] of [...callbackEntries.entries()]) {
      if (now() - record.createdAt > TELEGRAM_CALLBACK_TTL_MS) {
        void retireCallbackToken(token, { resolutionText: '（已过期，请在桌面端处理）' }).catch(() => {});
      }
    }
    if (disposed || !isReady()) return queue;
    for (const key of pendingEntries.keys()) {
      if (notifiedKeys.has(key) || retryStates.get(key)?.timer) continue;
      if (callbackRecordForKey(key)) continue;
      notifiedKeys.add(key);
      enqueue(key);
    }
    return queue;
  }

  function dispose() {
    disposed = true;
    stopPolling();
    for (const key of [...retryStates.keys()]) cancelRetry(key);
    notifiedKeys.clear();
    pendingEntries.clear();
    for (const record of callbackEntries.values()) record.invalidated = true;
    callbackEntries.clear();
    callbackTokenByKey.clear();
  }

  return {
    getPublicState,
    saveConfig,
    test,
    sync,
    ensurePolling,
    handleUpdate,
    dispose,
    getCampusUrl,
  };
}
