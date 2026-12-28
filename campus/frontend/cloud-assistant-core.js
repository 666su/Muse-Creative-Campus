// Pure view helpers for the workstation cloud bubble (no DOM / network).
//
// The Electron main process is the only producer of synced assistant messages;
// this module merely formats a validated state for the 3D overlay and the
// in-campus full-text modal. "cloud-assistant" and "campus-task-receipt" are
// distinct sources and must never be presented as the same thing.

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

const STATUS_VALUES = new Set(Object.values(CLOUD_STATUS));
const SOURCE_VALUES = new Set(Object.keys(CLOUD_SOURCE_LABELS));

export function cloudSourceLabel(source) {
  return CLOUD_SOURCE_LABELS[source] || '未知来源（不是云端聊天）';
}

export function cloudStatusLabel(status) {
  return CLOUD_STATUS_LABELS[status] || '尚未同步助手消息';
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

export function normalizeCloudAssistantState(raw) {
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
        sourceLabel: cloudSourceLabel(source),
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

export function cloudAssistantView(person, rawState) {
  const linked = !person || person.accountLinked !== false;
  if (!linked) {
    return {
      status: CLOUD_STATUS.UNBOUND,
      statusLabel: CLOUD_STATUS_LABELS.unbound,
      detail: '该成员尚未绑定 Muse 账号 UUID。',
      preview: CLOUD_STATUS_LABELS.unbound,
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
      statusLabel: CLOUD_STATUS_LABELS.loading,
      detail: '正在读取该成员最近一次实际同步的助手消息。',
      preview: CLOUD_STATUS_LABELS.loading,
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
      statusLabel: CLOUD_STATUS_LABELS.ready,
      detail: state.loginRequired ? '当前账号页面需登录；以下为上次实际同步的消息。' : '',
      preview: previewCloudText(state.message.text),
      isMessage: true,
      source: state.message.source,
      sourceLabel: state.message.sourceLabel || cloudSourceLabel(state.message.source),
      message: state.message,
      loginRequired: state.loginRequired === true,
    };
  }
  if (state.status === CLOUD_STATUS.LOGIN_REQUIRED) {
    const detail = state.reason === 'account_not_found'
      ? '本机账号管理中未找到该账号，请先添加并登录该 Muse 账号。'
      : state.reason === 'login_page'
        ? 'Muse 页面当前显示登录入口，请先在该账号窗口登录后再同步。'
        : '请先在该账号的云端 Muse 页面登录。';
    return {
      status: CLOUD_STATUS.LOGIN_REQUIRED,
      statusLabel: CLOUD_STATUS_LABELS.login_required,
      detail,
      preview: CLOUD_STATUS_LABELS.login_required,
      isMessage: false,
      source: null,
      sourceLabel: '',
      message: null,
      loginRequired: true,
    };
  }
  const detail = state.reason === 'no_visible_assistant_message'
    ? '已读取页面，但没有可见的助手消息。'
    : state.reason === 'never_synced'
      ? '尚未同步；点击「同步最近助手消息」会在该账号自己的会话中短暂只读读取（不弹出可见窗口）。'
      : state.reason === 'desktop_required'
        ? '需在 Muse Creative Campus 桌面端中读取本机账号的同步消息。'
        : state.reason === 'operator_required'
          ? '验证园区所有者凭证后可读取该成员的账号绑定。'
          : state.reason === 'binding_failed'
            ? '无法读取该成员的账号绑定。'
            : state.reason === 'ipc_failed' || state.reason === 'sync_failed'
              ? '桌面端读取同步消息失败；不会伪造消息。'
              : state.reason === 'window_unavailable'
                ? '该账号窗口当前不可用，请先打开并登录该账号的云端 Muse 页面。'
                : state.reason === 'window_closed'
                  ? '只读视图已关闭或不可用，未读取到消息；请重试。'
                  : state.reason === 'account_deleted'
                    ? '账号已删除，未写入消息缓存。'
                    : state.reason === 'stale_sync'
                      ? '已有更新的同步请求，已忽略本次旧结果。'
                      : state.reason === 'prepare_failed' || state.reason === 'open_failed'
                        ? '无法准备该账号的隐藏只读视图；未打开可见云端窗口。'
      : '尚未同步助手消息。';
  return {
    status: CLOUD_STATUS.NOT_SYNCED,
    statusLabel: CLOUD_STATUS_LABELS.not_synced,
    detail,
    preview: CLOUD_STATUS_LABELS.not_synced,
    isMessage: false,
    source: null,
    sourceLabel: '',
    message: null,
    loginRequired: false,
  };
}
