// Conservative synchronization for pending Muse choices/approvals.
//
// A DOM click is only an attempt. A pending item is retired only when a fresh
// snapshot from the same account both stops listing it as pending and carries
// an explicit selected/completed marker for the same prompt and option. Empty
// snapshots, stale sequences, closed windows and pages that merely hide or
// disable buttons never confirm an attempt.

export const PROMPT_SNAPSHOT_MAX_AGE_MS = 15_000;
export const AWAITING_CONFIRMATION_TIMEOUT_MS = 15_000;
const MAX_FUTURE_SKEW_MS = 5_000;
const COMPLETED_STATES = new Set(['selected', 'checked', 'answered', 'submitted', 'completed', 'done', 'confirmed']);
const MAX_RESOLVED = 500;
const MAX_DISMISSALS = 500;
const RESOLVED_TTL_MS = 24 * 60 * 60 * 1000;
const DISMISSAL_TTL_MS = 24 * 60 * 60 * 1000;

function normalizeText(value, maxLength = 1000) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function normalizePromptOptionLabel(raw) {
  return normalizeText(raw, 1000);
}

export function normalizePromptsPayload(raw) {
  const list = Array.isArray(raw?.prompts) ? raw.prompts.slice(0, 12) : [];
  const clean = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.slice(0, 80) : '';
    const type = item.type === 'approval' ? 'approval' : 'choice';
    const title = typeof item.title === 'string' ? item.title.slice(0, 2000) : '';
    const options = Array.isArray(item.options)
      ? item.options.slice(0, 10)
        .map((option) => ({
          label: typeof option?.label === 'string' ? option.label.slice(0, 1000) : '',
          available: option?.available !== false,
        }))
        .filter((option) => option.label)
      : [];
    if (!id || !options.length) continue;
    clean.push({ id, type, title, options, identity: 'page' });
  }
  return clean;
}

function normalizeConfirmations(raw) {
  const list = Array.isArray(raw?.confirmations) ? raw.confirmations.slice(0, 24) : [];
  const clean = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const promptId = typeof item.promptId === 'string' ? item.promptId.slice(0, 80) : '';
    const state = normalizeText(item.state, 32).toLowerCase();
    const optionLabel = normalizePromptOptionLabel(item.optionLabel);
    const optionIndex = Number(item.optionIndex);
    if (!promptId || !optionLabel) continue;
    if (!COMPLETED_STATES.has(state)) continue;
    if (!Number.isInteger(optionIndex) || optionIndex < 0) continue;
    clean.push({ promptId, state: state === 'completed' || state === 'done' || state === 'confirmed' ? 'completed' : 'selected', optionLabel, optionIndex });
  }
  return clean;
}

export function normalizePromptSnapshot(raw, now = Date.now(), { maxAgeMs = PROMPT_SNAPSHOT_MAX_AGE_MS } = {}) {
  if (!raw || typeof raw !== 'object') return { valid: false, reason: 'invalid_snapshot' };
  const pageId = typeof raw.pageId === 'string' ? raw.pageId.slice(0, 120) : '';
  const seq = Number(raw.seq);
  const capturedAt = Number(raw.capturedAt);
  if (!pageId || !Number.isSafeInteger(seq) || seq < 1) return { valid: false, reason: 'missing_snapshot_identity' };
  if (!Number.isFinite(capturedAt) || capturedAt <= 0) return { valid: false, reason: 'missing_capture_time' };
  if (now - capturedAt > maxAgeMs) return { valid: false, reason: 'stale_snapshot' };
  if (capturedAt > now + MAX_FUTURE_SKEW_MS) return { valid: false, reason: 'future_snapshot' };
  const pageActive = raw.pageActive !== false;
  return {
    valid: true,
    pageId,
    seq,
    capturedAt,
    pageActive,
    prompts: pageActive ? normalizePromptsPayload(raw) : [],
    confirmations: pageActive ? normalizeConfirmations(raw) : [],
  };
}

function actionKey(accountId, promptId) {
  return `${accountId}\u0000${promptId}`;
}

function clonePrompt(prompt) {
  return {
    id: prompt.id,
    type: prompt.type === 'approval' ? 'approval' : 'choice',
    title: typeof prompt.title === 'string' ? prompt.title.slice(0, 2000) : '',
    options: Array.isArray(prompt.options)
      ? prompt.options.slice(0, 10).map((option) => ({
        label: String(option?.label || '').slice(0, 1000),
        available: option?.available !== false,
      })).filter((option) => option.label)
      : [],
    identity: 'page',
  };
}

function actionView(action, nowMs) {
  const timedOut = action.status === 'clicked'
    && action.confirmation !== 'unconfirmed'
    && nowMs - (action.clickedAt || action.startedAt || nowMs) >= AWAITING_CONFIRMATION_TIMEOUT_MS;
  const unconfirmed = action.confirmation === 'unconfirmed' || timedOut;
  return {
    actionState: action.status === 'in_flight' ? 'in_flight' : 'clicked',
    actionOptionIndex: action.optionIndex,
    actionLabel: action.label,
    actionUncertain: action.uncertain === true || unconfirmed,
    confirmationState: action.status === 'in_flight' ? 'sending' : (unconfirmed ? 'unconfirmed' : 'awaiting'),
    actionDetail: unconfirmed ? (timedOut ? 'confirmation_timeout' : action.detail) : '',
  };
}

export function createPromptCenter({
  now = Date.now,
  maxAgeMs = PROMPT_SNAPSHOT_MAX_AGE_MS,
} = {}) {
  const pages = new Map(); // senderId -> accepted page snapshot
  const attempts = new Map(); // accountId\0promptId -> attempt / retained unconfirmed prompt
  const resolved = new Map(); // accountId\0promptId -> confirmed tombstone
  const dismissals = new Map(); // accountId\0promptId -> local-only "hide campus card"

  function trimMap(map, limit) {
    while (map.size > limit) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  function pruneResolved() {
    const cutoff = now() - RESOLVED_TTL_MS;
    for (const [key, item] of [...resolved]) {
      if (item.confirmedAt < cutoff) resolved.delete(key);
    }
    trimMap(resolved, MAX_RESOLVED);
  }

  function pruneDismissals() {
    const cutoff = now() - DISMISSAL_TTL_MS;
    for (const [key, item] of [...dismissals]) {
      if (item.dismissedAt < cutoff || attempts.has(key) || resolved.has(key)) dismissals.delete(key);
    }
    trimMap(dismissals, MAX_DISMISSALS);
  }

  function dropPageScopedDismissals(accountId, { senderId = null, accountWide = false } = {}) {
    for (const [key, dismissal] of [...dismissals]) {
      if (dismissal.accountId !== accountId) continue;
      if (accountWide || dismissal.senderId === senderId) dismissals.delete(key);
    }
  }

  function samePrompt(left, right) {
    return left.id === right.id
      && left.type === right.type
      && left.title === right.title
      && left.options.length === right.options.length
      && left.options.every((option, index) => option.label === right.options[index]?.label);
  }

  function pagesForAccount(accountId) {
    return [...pages.values()]
      .filter((page) => page.accountId === accountId && page.pageActive)
      .sort((a, b) => b.receivedAt - a.receivedAt || b.capturedAt - a.capturedAt || b.seq - a.seq);
  }

  function livePromptFor(accountId, promptId) {
    for (const page of pagesForAccount(accountId)) {
      if (now() - page.receivedAt > maxAgeMs) continue;
      const prompt = page.prompts.find((item) => item.id === promptId);
      if (prompt) return { page, prompt };
    }
    return null;
  }

  function markSourceLostForAccount(accountId, detail, senderId = null) {
    let changed = false;
    for (const action of attempts.values()) {
      if (action.accountId !== accountId) continue;
      if (senderId && action.senderIdAtClick !== senderId) continue;
      if (action.status === 'in_flight') {
        action.status = 'clicked';
        action.inFlight = false;
        action.clicked = true;
        action.uncertain = true;
        action.clickedAt = action.clickedAt || now();
      }
      if (action.status === 'clicked' && (action.confirmation !== 'unconfirmed' || action.detail !== detail)) {
        action.confirmation = 'unconfirmed';
        action.detail = detail;
        action.uncertain = true;
        changed = true;
      }
    }
    return changed;
  }

  function acceptSnapshot({ accountId, senderId, payload }) {
    pruneResolved();
    pruneDismissals();
    const snapshot = normalizePromptSnapshot(payload, now(), { maxAgeMs });
    if (!snapshot.valid) return { accepted: false, reason: snapshot.reason, changed: false };
    const previous = pages.get(senderId);
    if (previous
      && previous.accountId === accountId
      && previous.pageId === snapshot.pageId
      && snapshot.seq <= previous.seq) {
      return { accepted: false, reason: 'out_of_order_snapshot', changed: false };
    }

    if (!snapshot.pageActive) {
      const previous = pages.get(senderId);
      pages.delete(senderId);
      dropPageScopedDismissals(accountId, { senderId });
      const changed = markSourceLostForAccount(accountId, 'page_unloading', senderId)
        || Boolean(previous && previous.accountId === accountId && previous.prompts.length);
      return { accepted: true, changed, sourceInactive: true };
    }

    if (previous && previous.accountId === accountId && previous.pageId !== snapshot.pageId) {
      // Page-scoped cards belong to one DOM/page lifecycle. After a reload we
      // cannot tell whether identical text is the same or a new question, so
      // drop the old local hide state and let the still-pending card reappear.
      dropPageScopedDismissals(accountId, { senderId });
    }
    const page = {
      accountId,
      senderId,
      pageId: snapshot.pageId,
      seq: snapshot.seq,
      capturedAt: snapshot.capturedAt,
      receivedAt: now(),
      pageActive: true,
      prompts: snapshot.prompts,
      confirmations: snapshot.confirmations,
    };
    pages.set(senderId, page);
    // Accepted snapshots are authoritative for this sender's current page.
    // Any page-scoped local hide from an older pageId is stale even if its
    // pagehide was missed; attempts are deliberately left untouched.
    for (const [key, dismissal] of [...dismissals]) {
      if (dismissal.accountId === accountId && dismissal.senderId === senderId && dismissal.pageId !== page.pageId) {
        dismissals.delete(key);
      }
    }

    let changed = true; // a new accepted snapshot may change freshness/list metadata
    const activeIds = new Set(page.prompts.map((prompt) => prompt.id));
    for (const confirmation of page.confirmations) {
      if (activeIds.has(confirmation.promptId)) continue;
      const key = actionKey(accountId, confirmation.promptId);
      const action = attempts.get(key);
      if (!action) continue;
      if (action.label !== confirmation.optionLabel) continue;
      if (confirmation.optionIndex !== action.optionIndex) continue;
      const samePage = action.senderIdAtClick === senderId && action.pageIdAtClick === page.pageId;
      // No verified persistent conversation-item identity exists yet. Only the
      // exact page instance that received the click may confirm it; a popup or
      // reopened page with the same visible prompt text cannot retire it.
      if (!samePage) continue;
      if (page.seq <= action.seqAtClick) continue;
      attempts.delete(key);
      resolved.set(key, {
        accountId,
        promptId: confirmation.promptId,
        optionIndex: confirmation.optionIndex,
        optionLabel: confirmation.optionLabel,
        confirmedAt: now(),
        pageId: page.pageId,
        seq: page.seq,
        state: confirmation.state,
      });
      pruneResolved();
      changed = true;
    }

    // A newer snapshot from the page that received the click may stop showing
    // the item, but without explicit selected/completed evidence that is only
    // "unconfirmed", never success. Other pages (for example a popup) cannot
    // alter the original page's attempt state.
    for (const action of attempts.values()) {
      if (action.accountId !== accountId) continue;
      if (action.senderIdAtClick !== senderId) continue;
      if (action.status !== 'clicked' && action.status !== 'in_flight') continue;
      if (samePrompt(page.pageId, action.pageIdAtClick) && page.seq <= action.seqAtClick) continue;
      if (activeIds.has(action.promptId)) {
        if (action.confirmation === 'unconfirmed' && action.detail === 'page_no_longer_pending_without_evidence') {
          action.confirmation = 'awaiting';
          action.detail = '';
          action.uncertain = action.uncertain === true;
          changed = true;
        }
        continue;
      }
      // A matching confirmation that passed the page/sequence checks above has
      // already deleted this attempt. Any confirmation still present here was
      // rejected, so it must not suppress the honest "unconfirmed" state.
      if (action.status === 'in_flight') continue; // the bridge result will decide whether a click was sent
      const detail = page.pageId === action.pageIdAtClick
        ? 'page_no_longer_pending_without_evidence'
        : 'page_reloaded_without_evidence';
      if (action.confirmation !== 'unconfirmed' || action.detail !== detail) {
        action.confirmation = 'unconfirmed';
        action.detail = detail;
        action.uncertain = true;
        changed = true;
      }
    }
    return { accepted: true, changed, confirmed: [...resolved.values()].some((item) => item.accountId === accountId && page.confirmations.some((confirmation) => confirmation.promptId === item.promptId)) };
  }

  function samePrompt(pageId, actionPageId) {
    return pageId === actionPageId;
  }

  function removePage(senderId, detail = 'window_disconnected') {
    const page = pages.get(senderId);
    if (!page) return false;
    pages.delete(senderId);
    dropPageScopedDismissals(page.accountId, { senderId });
    const changed = markSourceLostForAccount(page.accountId, detail, senderId);
    return changed || page.prompts.length > 0;
  }

  function detachAccount(accountId, detail = 'window_closed') {
    let changed = false;
    for (const [senderId, page] of [...pages]) {
      if (page.accountId !== accountId) continue;
      pages.delete(senderId);
      changed = changed || page.prompts.length > 0;
    }
    dropPageScopedDismissals(accountId, { accountWide: true });
    return markSourceLostForAccount(accountId, detail) || changed;
  }

  function beginChoose({ accountId, promptId, optionIndex, expectedLabel, optionLabel = null }) {
    const key = actionKey(accountId, promptId);
    const existing = attempts.get(key);
    if (existing) {
      if (existing.status === 'in_flight') {
        return { ok: false, busy: true, pendingConfirmation: true, error: '该事项正在处理中，请稍候。' };
      }
      return {
        ok: false,
        alreadyClicked: true,
        pendingConfirmation: true,
        error: existing.confirmation === 'unconfirmed'
          ? '选择已送出，但还未确认；请勿重复操作，可到原 Muse 窗口核对。'
          : '选择已送出，还未确认；请勿重复操作。',
      };
    }
    if (resolved.has(key)) {
      return { ok: false, alreadyConfirmed: true, error: '该事项已有页面确认，请勿重复操作。' };
    }
    if (dismissals.has(key)) {
      return { ok: false, locallyDismissed: true, error: '该卡片已从本机待处理列表收起，请先恢复显示。' };
    }
    const live = livePromptFor(accountId, promptId);
    if (!live) return { ok: false, error: '页面状态不够新或该选择已不在页面上，请刷新后到原窗口核对。' };
    const liveOption = live.prompt.options[optionIndex];
    if (!liveOption || liveOption.available === false) {
      return { ok: false, unavailableOption: true, error: '这个选项当前在页面上不可用，请使用其他可用选项或到原窗口核对。' };
    }
    const currentLabel = normalizePromptOptionLabel(liveOption.label);
    if (!currentLabel || (optionLabel != null && currentLabel !== optionLabel)) {
      return { ok: false, error: '选项内容已变化，请使用最新消息或刷新后重试。' };
    }
    if (expectedLabel != null && normalizePromptOptionLabel(expectedLabel) !== currentLabel) {
      return { ok: false, error: '选项内容已变化，请使用最新消息或刷新后重试。' };
    }
    const action = {
      key,
      accountId,
      promptId,
      prompt: clonePrompt(live.prompt),
      identity: 'page',
      status: 'in_flight',
      inFlight: true,
      clicked: false,
      clickedAt: 0,
      startedAt: now(),
      optionIndex,
      label: currentLabel,
      uncertain: false,
      confirmation: 'awaiting',
      detail: '',
      senderIdAtClick: live.page.senderId,
      pageIdAtClick: live.page.pageId,
      seqAtClick: live.page.seq,
    };
    attempts.set(key, action);
    return { ok: true, attempt: { ...action }, senderId: live.page.senderId };
  }

  function dismissLocally({ accountId, promptId }) {
    const key = actionKey(accountId, promptId);
    if (attempts.has(key)) {
      return {
        ok: false,
        cannotWithdraw: true,
        error: '当前操作已送出或正在处理，不能用本机收起掩盖或撤回；请到原 Muse 窗口核对。',
      };
    }
    if (dismissals.has(key)) {
      return { ok: false, alreadyDismissed: true, error: '该卡片已从本机待处理列表收起。' };
    }
    const live = livePromptFor(accountId, promptId);
    if (!live) return { ok: false, error: '这个提示已经失效；请刷新后到原 Muse 窗口核对。' };
    if (live.prompt.type !== 'choice') {
      return { ok: false, error: '仅“等待你选择”卡片支持本机收起；授权请在 Muse 页面处理。' };
    }
    dismissals.set(key, {
      accountId,
      promptId,
      prompt: clonePrompt(live.prompt),
      identity: 'page',
      senderId: live.page.senderId,
      pageId: live.page.pageId,
      dismissedAt: now(),
    });
    pruneDismissals();
    return { ok: true, localOnly: true };
  }

  function restoreLocally(accountId, promptId) {
    const key = actionKey(accountId, promptId);
    if (!dismissals.has(key)) return { ok: false, error: '这个卡片当前没有从本机收起。' };
    dismissals.delete(key);
    return { ok: true };
  }

  function markChooseClicked(accountId, promptId, { uncertain = false, clickSeq = null } = {}) {
    const key = actionKey(accountId, promptId);
    const action = attempts.get(key);
    if (!action) return false;
    action.status = 'clicked';
    action.inFlight = false;
    action.clicked = true;
    action.clickedAt = action.clickedAt || now();
    if (uncertain) {
      action.uncertain = true;
      action.confirmation = 'unconfirmed';
      action.detail = 'bridge_result_uncertain';
    }
    if (Number.isSafeInteger(clickSeq) && clickSeq > action.seqAtClick) action.seqAtClick = clickSeq;
    return true;
  }

  function markChooseUncertain(accountId, promptId, detail = 'bridge_result_unavailable') {
    const key = actionKey(accountId, promptId);
    const action = attempts.get(key);
    if (!action) return false;
    action.status = 'clicked';
    action.inFlight = false;
    action.clicked = true;
    action.clickedAt = action.clickedAt || now();
    action.uncertain = true;
    action.confirmation = 'unconfirmed';
    action.detail = detail;
    return true;
  }

  function failChoose(accountId, promptId) {
    const key = actionKey(accountId, promptId);
    const action = attempts.get(key);
    if (!action || action.status !== 'in_flight' || action.clicked) return false;
    attempts.delete(key);
    return true;
  }

  function hasAttempt(accountId, promptId) {
    return attempts.has(actionKey(accountId, promptId));
  }

  function attemptInfo(accountId, promptId) {
    return attempts.get(actionKey(accountId, promptId)) || null;
  }

  function buildAccountList(accountsById = new Map()) {
    const accountIds = new Set();
    for (const page of pages.values()) {
      if (page.pageActive) accountIds.add(page.accountId);
    }
    for (const action of attempts.values()) accountIds.add(action.accountId);
    const out = [];
    for (const accountId of accountIds) {
      const account = accountsById.get(accountId);
      if (accountsById.size && !account) continue;
      const prompts = [];
      const byPrompt = new Map();
      for (const page of pagesForAccount(accountId)) {
        for (const prompt of page.prompts) {
          const key = actionKey(accountId, prompt.id);
          if (resolved.has(key) || dismissals.has(key) || byPrompt.has(prompt.id)) continue;
          const copy = clonePrompt(prompt);
          byPrompt.set(prompt.id, copy);
          const action = attempts.get(key);
          prompts.push(action ? { ...copy, ...actionView(action, now()) } : copy);
        }
      }
      for (const action of attempts.values()) {
        if (action.accountId !== accountId) continue;
        if (byPrompt.has(action.promptId) || resolved.has(actionKey(accountId, action.promptId))) continue;
        const copy = clonePrompt(action.prompt);
        byPrompt.set(action.promptId, copy);
        prompts.push({ ...copy, ...actionView(action, now()) });
      }
      if (!prompts.length) continue;
      let updatedAt = 0;
      for (const page of pagesForAccount(accountId)) updatedAt = Math.max(updatedAt, page.receivedAt);
      for (const action of attempts.values()) {
        if (action.accountId !== accountId) continue;
        updatedAt = Math.max(updatedAt, action.clickedAt || action.startedAt || 0);
      }
      out.push({
        accountId,
        alias: account?.alias,
        providerId: account?.providerId,
        prompts,
        updatedAt,
      });
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  function pageSenders() {
    return [...pages.values()].map((page) => ({
      accountId: page.accountId,
      senderId: page.senderId,
      pageId: page.pageId,
      seq: page.seq,
    }));
  }

  function buildDismissedList(accountsById = new Map()) {
    const byAccount = new Map();
    for (const [key, dismissal] of dismissals) {
      const account = accountsById.get(dismissal.accountId);
      if (accountsById.size && !account) continue;
      if (attempts.has(key) || resolved.has(key)) continue;
      const live = livePromptFor(dismissal.accountId, dismissal.promptId);
      const prompt = clonePrompt(live?.prompt || dismissal.prompt);
      if (!byAccount.has(dismissal.accountId)) {
        byAccount.set(dismissal.accountId, {
          accountId: dismissal.accountId,
          alias: account?.alias,
          providerId: account?.providerId,
          prompts: [],
          updatedAt: dismissal.dismissedAt,
        });
      }
      const entry = byAccount.get(dismissal.accountId);
      entry.prompts.push({
        ...prompt,
        localDismissed: true,
        dismissedAt: dismissal.dismissedAt,
        stillPendingOnPage: Boolean(live),
      });
      entry.updatedAt = Math.max(entry.updatedAt, dismissal.dismissedAt);
    }
    return [...byAccount.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function unresolvedActions() {
    return [...attempts.values()].map((action) => ({ ...action }));
  }

  function stateSizes() {
    return { attempts: attempts.size, resolved: resolved.size, dismissals: dismissals.size };
  }

  return {
    acceptSnapshot,
    removePage,
    detachAccount,
    beginChoose,
    dismissLocally,
    restoreLocally,
    markChooseClicked,
    markChooseUncertain,
    failChoose,
    hasAttempt,
    attemptInfo,
    buildAccountList,
    buildDismissedList,
    pageSenders,
    unresolvedActions,
    stateSizes,
  };
}
