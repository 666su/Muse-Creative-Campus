// Pure view helpers for the workstation cloud bubble (no DOM / network).
//
// The Electron main process is the only producer of synced assistant messages;
// this module merely formats a validated state for the 3D overlay and the
// in-campus full-text modal. "cloud-assistant" and "campus-task-receipt" are
// distinct sources and must never be presented as the same thing.

import { campusPick, normalizeCampusLang } from './campus-i18n.js';

export const CLOUD_STATUS = Object.freeze({
  READY: 'ready',
  NOT_SYNCED: 'not_synced',
  LOGIN_REQUIRED: 'login_required',
  UNBOUND: 'unbound',
  LOADING: 'loading',
});

export const CLOUD_STATUS_LABELS = Object.freeze({
  ready: '最近已同步的助手消息',
  not_synced: '尚未同步助手消息',
  login_required: '需登录 Muse 账号',
  unbound: '未绑定 Muse 账号',
  loading: '正在读取最近同步的助手消息…',
});

export const CLOUD_SOURCE_LABELS = Object.freeze({
  'cloud-assistant': 'Muse 云端助手消息（只读同步）',
  'campus-task-receipt': '园区任务回执（独立来源，非云端聊天）',
});

const CLOUD_STATUS_LABELS_EN = Object.freeze({
  ready: 'Latest synced assistant message',
  not_synced: 'Assistant message not synced yet',
  login_required: 'Sign in to the Muse account',
  unbound: 'No Muse account linked',
  loading: 'Reading the latest synced assistant message…',
});

const CLOUD_SOURCE_LABELS_EN = Object.freeze({
  'cloud-assistant': 'Muse cloud assistant message (read-only sync)',
  'campus-task-receipt': 'Campus task receipt (separate source, not cloud chat)',
});

const STATUS_VALUES = new Set(Object.values(CLOUD_STATUS));
const SOURCE_VALUES = new Set(Object.keys(CLOUD_SOURCE_LABELS));

export function cloudSourceLabel(source, lang = 'zh-CN') {
  const en = normalizeCampusLang(lang) === 'en';
  const labels = en ? CLOUD_SOURCE_LABELS_EN : CLOUD_SOURCE_LABELS;
  return labels[source] || campusPick(lang, '未知来源（不是云端聊天）', 'Unknown source (not cloud chat)');
}

export function cloudStatusLabel(status, lang = 'zh-CN') {
  const en = normalizeCampusLang(lang) === 'en';
  const labels = en ? CLOUD_STATUS_LABELS_EN : CLOUD_STATUS_LABELS;
  return labels[status] || campusPick(lang, '尚未同步助手消息', 'Assistant message not synced yet');
}

export function previewCloudText(raw, maxChars = 220) {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const limit = Math.max(20, Number(maxChars) || 220);
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

function normalizeTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

export function normalizeCloudAssistantState(raw, { lang = 'zh-CN' } = {}) {
  if (!raw || typeof raw !== 'object') {
    return { status: CLOUD_STATUS.NOT_SYNCED, reason: 'no_state', message: null, loading: false };
  }
  let status = STATUS_VALUES.has(raw.status) ? raw.status : CLOUD_STATUS.NOT_SYNCED;
  const reason = typeof raw.reason === 'string' ? raw.reason.slice(0, 120) : null;
  let message = null;
  if (raw.message && typeof raw.message === 'object') {
    const text = String(raw.message.text ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .trim();
    if (text) {
      const source = SOURCE_VALUES.has(raw.message.source) ? raw.message.source : 'cloud-assistant';
      message = {
        text: text.slice(0, 8000),
        source,
        sourceLabel: cloudSourceLabel(source, lang),
        messageAt: normalizeTimestamp(raw.message.messageAt),
        syncedAt: normalizeTimestamp(raw.message.syncedAt),
      };
    }
  }
  if (status === CLOUD_STATUS.READY && !message) status = CLOUD_STATUS.NOT_SYNCED;
  return {
    status,
    reason,
    message,
    loading: raw.loading === true,
    loginRequired: raw.loginRequired === true || status === CLOUD_STATUS.LOGIN_REQUIRED,
    checkedAt: normalizeTimestamp(raw.checkedAt),
  };
}

export function cloudAssistantView(person, rawState, { lang = 'zh-CN' } = {}) {
  const pick = (zh, value) => campusPick(lang, zh, value);
  const linked = !person || person.accountLinked !== false;
  if (!linked) {
    return {
      status: CLOUD_STATUS.UNBOUND,
      statusLabel: cloudStatusLabel(CLOUD_STATUS.UNBOUND, lang),
      detail: pick('该成员尚未绑定 Muse 账号 UUID。', 'This member has no Muse account UUID linked yet.'),
      preview: cloudStatusLabel(CLOUD_STATUS.UNBOUND, lang),
      isMessage: false,
      source: null,
      sourceLabel: '',
      message: null,
      loginRequired: false,
    };
  }
  const state = normalizeCloudAssistantState(rawState);
  if (state.loading) {
    return {
      status: CLOUD_STATUS.LOADING,
      statusLabel: cloudStatusLabel(CLOUD_STATUS.LOADING, lang),
      detail: pick('正在读取该成员最近一次实际同步的助手消息。', 'Reading the latest assistant message actually synced for this member.'),
      preview: cloudStatusLabel(CLOUD_STATUS.LOADING, lang),
      isMessage: false,
      source: null,
      sourceLabel: '',
      message: null,
      loginRequired: false,
    };
  }
  if (state.status === CLOUD_STATUS.READY && state.message) {
    return {
      status: CLOUD_STATUS.READY,
      statusLabel: cloudStatusLabel(CLOUD_STATUS.READY, lang),
      detail: state.loginRequired
        ? pick('当前账号页面需登录；以下为上次实际同步的消息。', 'The account page now requires sign-in; below is the last actually synced message.')
        : '',
      preview: previewCloudText(state.message.text),
      isMessage: true,
      source: state.message.source,
      sourceLabel: cloudSourceLabel(state.message.source, lang),
      message: state.message,
      loginRequired: state.loginRequired === true,
    };
  }
  if (state.status === CLOUD_STATUS.LOGIN_REQUIRED) {
    const detail = state.reason === 'account_not_found'
      ? pick('本机账号管理中未找到该账号，请先添加并登录该 Muse 账号。', 'This account was not found in the local account manager; add and sign in to that Muse account first.')
      : state.reason === 'login_page'
        ? pick('Muse 页面当前显示登录入口，请先在该账号窗口登录后再同步。', 'The Muse page is showing a sign-in screen; sign in inside that account window, then sync again.')
        : pick('请先在该账号的云端 Muse 页面登录。', 'Sign in on that account\'s Muse cloud page first.');
    return {
      status: CLOUD_STATUS.LOGIN_REQUIRED,
      statusLabel: cloudStatusLabel(CLOUD_STATUS.LOGIN_REQUIRED, lang),
      detail,
      preview: cloudStatusLabel(CLOUD_STATUS.LOGIN_REQUIRED, lang),
      isMessage: false,
      source: null,
      sourceLabel: '',
      message: null,
      loginRequired: true,
    };
  }
  const detail = state.reason === 'no_visible_assistant_message'
    ? pick('已读取页面，但没有可见的助手消息。', 'The page was read, but no visible assistant message was found.')
    : state.reason === 'never_synced'
      ? pick('尚未同步；点击「同步最近助手消息」会在该账号自己的会话中短暂只读读取（不弹出可见窗口）。', 'Not synced yet; clicking "Sync latest assistant message" briefly opens a hidden read-only view in that account\'s own session (no visible cloud window).')
      : state.reason === 'desktop_required'
        ? pick('需在 Muse Creative Campus 桌面端中读取本机账号的同步消息。', 'Read synced messages for local accounts in the Muse Creative Campus desktop app.')
        : state.reason === 'operator_required'
          ? pick('验证园区所有者凭证后可读取该成员的账号绑定。', 'Verify the campus owner credential to read this member\'s account binding.')
          : state.reason === 'binding_failed'
            ? pick('无法读取该成员的账号绑定。', 'Could not read this member\'s account binding.')
            : state.reason === 'ipc_failed' || state.reason === 'sync_failed'
              ? pick('桌面端读取同步消息失败；不会伪造消息。', 'The desktop app failed to read the synced message; no message is fabricated.')
              : state.reason === 'window_unavailable'
                ? pick('该账号窗口当前不可用，请先打开并登录该账号的云端 Muse 页面。', 'That account window is unavailable; open and sign in to its Muse cloud page first.')
                : state.reason === 'window_closed'
                  ? pick('只读视图已关闭或不可用，未读取到消息；请重试。', 'The read-only view was closed or unavailable and no message was read; try again.')
                  : state.reason === 'account_deleted'
                    ? pick('账号已删除，未写入消息缓存。', 'The account was deleted; no message was cached.')
                    : state.reason === 'stale_sync'
                      ? pick('已有更新的同步请求，已忽略本次旧结果。', 'A newer sync request exists; this older result was ignored.')
                      : state.reason === 'prepare_failed' || state.reason === 'open_failed'
                        ? pick('无法准备该账号的隐藏只读视图；未打开可见云端窗口。', 'Could not prepare a hidden read-only view for the account; no visible cloud window was opened.')
      : pick('尚未同步助手消息。', 'Assistant message not synced yet.');
  return {
    status: CLOUD_STATUS.NOT_SYNCED,
    statusLabel: cloudStatusLabel(CLOUD_STATUS.NOT_SYNCED, lang),
    detail,
    preview: cloudStatusLabel(CLOUD_STATUS.NOT_SYNCED, lang),
    isMessage: false,
    source: null,
    sourceLabel: '',
    message: null,
    loginRequired: false,
  };
}
