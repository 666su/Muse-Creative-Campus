// Independent preload for Muse's two-stage "A task needs review" delivery
// approval flow. It is registered per account session by the main process.
//
// Two mutually exclusive modes:
//   * Visible account windows (--muse-task-approval=1): the existing strict
//     remembered-ZIP flow. Stage 1 opens Review; Stage 2 only approves a
//     scheduled-task ZIP public-link card whose task name is explicitly
//     remembered for THIS account. Flow, scope and behavior are unchanged.
//   * Hidden background auto-approval windows (explicit background flag, no
//     task-approval=1): Stage 1 opens Review and Stage 2 approves only a
//     current one-off public video/ZIP delivery when global auto-approval and
//     background auto-approval are both enabled, the window is still a
//     top-level account window, and the shared card analysis accepts every
//     strict condition. Otherwise the card stays pending for manual review.
//
// Read-only observers and generic hidden read-only windows never run either
// approval mode. Pure parsing/safety analysis is shared with preload-cloud via
// preload-task-delivery-analysis.cjs so the rules cannot drift.
(function () {
  const { ipcRenderer } = require('electron');

  const shared = globalThis.__museTaskDeliveryAnalysis;
  if (!shared) return;

  const {
    MAX_HOURS,
    SCOPE,
    ALLOW_LABEL_RE,
    DENY_LABEL_RE,
    REVIEW_LABEL_RE,
    normText,
    normTaskKey,
    extractQuestion,
    extractUploadQuestions,
    extractScheduledTask,
    extractScheduledTasks,
    extractFiles,
    hasPublicAnyoneVisibility,
    hasRestrictedVisibility,
    extractExpiryHours,
    hasSensitiveRequest,
    analyzeTaskCardText,
  } = shared;

  const PAGE_SCAN_ENABLED = /(^|\.)muse\.ai$/i.test(String(location.hostname || ''))
    || process.argv.includes('--muse-test-scan');

  function argValue(prefix) {
    const hit = process.argv.find((arg) => typeof arg === 'string' && arg.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : '';
  }

  const ACCOUNT_ID = argValue('--muse-account-id=').trim().toLowerCase();
  const TASK_APPROVAL_ENABLED = argValue('--muse-task-approval=') === '1';
  const READONLY_OBSERVER = process.argv.includes('--muse-readonly-observer');
  const HIDDEN_BACKGROUND = process.argv.includes('--muse-hidden-background');
  const BACKGROUND_FLAG = argValue('--muse-background-auto-approve=') === '1';
  let autoApproveEnabled = argValue('--muse-auto-approve=') === '1';
  // A static flag only marks this window as a background candidate. The main
  // process must explicitly authorize it after load and only while the window
  // is still tracked as background and not visible. A promoted/reloaded window
  // therefore never regains background approval from stale argv flags.
  let backgroundSettingEnabled = false;
  const TOP_LEVEL_WINDOW = (() => {
    try {
      return window.top === window && !window.opener;
    } catch {
      return false;
    }
  })();
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (!PAGE_SCAN_ENABLED || READONLY_OBSERVER || HIDDEN_BACKGROUND || !UUID_RE.test(ACCOUNT_ID)) return;

  const VISIBLE_MODE = TASK_APPROVAL_ENABLED;
  const BACKGROUND_MODE_ELIGIBLE = !VISIBLE_MODE && BACKGROUND_FLAG && TOP_LEVEL_WINDOW;
  if (!VISIBLE_MODE && !BACKGROUND_MODE_ELIGIBLE) return;

  function backgroundModeActive() {
    if (VISIBLE_MODE || !BACKGROUND_MODE_ELIGIBLE) return false;
    return autoApproveEnabled
      && backgroundSettingEnabled
      && TOP_LEVEL_WINDOW
      && !READONLY_OBSERVER
      && !HIDDEN_BACKGROUND;
  }

  let rulesSet = new Set();
  let started = false;
  let timer = null;
  let observer = null;
  let scanTimer = null;
  let lastPendingPayload = '';
  const handledTriggers = new WeakSet();
  const autoApprovedCards = new WeakSet();
  const clickedAllowButtons = new WeakSet();
  const reportedDecisions = new WeakMap();

  function isVisible(el) {
    try {
      if (!el || !(el instanceof HTMLElement)) return false;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      if (el.closest('[hidden]')) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return false;
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
      return true;
    } catch {
      return false;
    }
  }

  function labelsOf(el) {
    const labels = [];
    const inner = String(el.innerText || el.textContent || '').trim();
    if (inner) {
      for (const line of inner.split(/\r?\n/)) {
        const label = normText(line);
        if (label) labels.push(label);
      }
    }
    const aria = normText(el.getAttribute?.('aria-label') || '');
    if (aria) labels.push(aria);
    const value = normText(el.value || '');
    if (value) labels.push(value);
    return labels;
  }

  function hasLabel(el, pattern) {
    return labelsOf(el).some((label) => pattern.test(label));
  }

  function visibleClickables(root) {
    let nodes = [];
    try {
      nodes = [...root.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"]')];
    } catch {
      return [];
    }
    return nodes.filter((el) => isVisible(el));
  }

  function cardText(card) {
    return normText(card.innerText || card.textContent || '');
  }

  function cardFieldScore(text) {
    let score = 0;
    if (extractScheduledTasks(text).length > 0 || extractScheduledTask(text)) score += 1;
    if (extractFiles(text).length > 0) score += 1;
    if (hasPublicAnyoneVisibility(text) || /Anyone\s+with\s+the\s+link|任何(?:拥有|有|拿到|获得)?链接的人|Expires?\s|Expiration|有效期|过期时间|到期时间/i.test(text)) score += 1;
    return score;
  }

  function hasQuestionlessCardBlock(node) {
    let descendants = [];
    try {
      descendants = [...node.querySelectorAll('section, article, [role="dialog"], div')];
    } catch {
      return false;
    }
    for (const el of descendants) {
      if (el === node) continue;
      const text = cardText(el);
      if (!text || text.length > 7000) continue;
      if (extractUploadQuestions(text).length > 0) continue;
      if (cardFieldScore(text) < 2) continue;
      const clickables = visibleClickables(el);
      const hasAllow = clickables.some((item) => hasLabel(item, ALLOW_LABEL_RE) && !hasLabel(item, DENY_LABEL_RE));
      const hasDeny = clickables.some((item) => hasLabel(item, DENY_LABEL_RE));
      if (hasAllow && hasDeny) return true;
    }
    return false;
  }

  function findReviewTriggers() {
    const triggers = [];
    for (const el of visibleClickables(document)) {
      if (!hasLabel(el, REVIEW_LABEL_RE)) continue;
      let node = el;
      let matched = false;
      for (let depth = 0; depth < 5 && node && node !== document.body && node !== document.documentElement; depth += 1, node = node.parentElement) {
        const text = normText(node.innerText || node.textContent || '');
        if (!text || text.length > 1600) continue;
        if (/(?:A\s+)?task\s+needs\s+(?:your\s+)?review/i.test(text)
          || /(?:有)?任务(?:需要|待)(?:你|您)?(?:审核|审阅|复核|审查)/.test(text)
          || /待审核任务/.test(text)) {
          matched = true;
          break;
        }
      }
      if (matched) triggers.push(el);
    }
    return triggers;
  }

  function findReviewCards() {
    const cards = new Set();
    for (const allowButton of visibleClickables(document)) {
      if (!hasLabel(allowButton, ALLOW_LABEL_RE) || hasLabel(allowButton, DENY_LABEL_RE)) continue;
      let buttonBox = allowButton.parentElement;
      let boxDepth = 0;
      while (buttonBox && buttonBox !== document.body && buttonBox !== document.documentElement
        && !visibleClickables(buttonBox).some((el) => hasLabel(el, DENY_LABEL_RE))) {
        buttonBox = buttonBox.parentElement;
        boxDepth += 1;
        if (boxDepth > 6) {
          buttonBox = null;
          break;
        }
      }
      if (!buttonBox) continue;
      let node = buttonBox;
      for (let depth = 0; depth < 10 && node && node !== document.body && node !== document.documentElement; depth += 1, node = node.parentElement) {
        const text = cardText(node);
        if (!text || text.length > 7000) continue;
        if (extractUploadQuestions(text).length === 0) continue;
        if (hasQuestionlessCardBlock(node)) break;
        const hasDeny = visibleClickables(node).some((el) => hasLabel(el, DENY_LABEL_RE));
        if (hasDeny) {
          cards.add(node);
          break;
        }
      }
    }
    return [...cards];
  }

  function analyzeCard(card, options = {}) {
    const background = options.mode === 'background';
    const parsed = analyzeTaskCardText(cardText(card), { mode: background ? 'background' : 'visible' });
    if (!parsed) return null;
    const buttons = visibleClickables(card);
    const allowButtons = buttons.filter((el) => hasLabel(el, ALLOW_LABEL_RE) && !hasLabel(el, DENY_LABEL_RE));
    const denyButtons = buttons.filter((el) => hasLabel(el, DENY_LABEL_RE));
    let reason = parsed.reason;
    if (allowButtons.length === 0 || denyButtons.length === 0) reason = 'missing_buttons';
    else if (allowButtons.length > 1 || denyButtons.length > 1) reason = 'ambiguous_buttons';
    const constraintsOk = reason === 'ok';
    const meta = {
      ...parsed.meta,
      reason,
    };
    if (background) {
      meta.rememberable = constraintsOk;
      return {
        allowButton: allowButtons.length === 1 ? allowButtons[0] : null,
        allowed: constraintsOk,
        meta,
      };
    }
    const ruleMatched = constraintsOk && rulesSet.has(normTaskKey(meta.taskName));
    if (constraintsOk && !ruleMatched) meta.reason = 'rule_not_authorized';
    if (ruleMatched) meta.reason = 'rule_matched';
    meta.rememberable = constraintsOk && !ruleMatched;
    return {
      allowButton: allowButtons.length === 1 ? allowButtons[0] : null,
      ruleMatched,
      meta,
    };
  }

  function reportDecision(card, meta, decision, reason) {
    const key = `${decision}|${reason}`;
    if (reportedDecisions.get(card) === key) return;
    reportedDecisions.set(card, key);
    try {
      ipcRenderer.send('muse:task-approval-decision', {
        accountId: ACCOUNT_ID,
        taskName: meta.taskName,
        fileType: meta.fileType,
        visibility: meta.visibility,
        expiresInHours: meta.expiresInHours,
        decision,
        reason,
      });
    } catch { /* ignore */ }
  }

  function sendPending(pending) {
    const payload = JSON.stringify(pending);
    if (payload === lastPendingPayload) return;
    lastPendingPayload = payload;
    try {
      ipcRenderer.send('muse:task-approval-state', { accountId: ACCOUNT_ID, pending });
    } catch { /* ignore */ }
  }

  function scheduleScan(delay = 120) {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan();
    }, delay);
  }

  function scan() {
    if (!started) return;
    if (READONLY_OBSERVER || HIDDEN_BACKGROUND) return;
    const backgroundMode = backgroundModeActive();
    if (!VISIBLE_MODE && !backgroundMode) return;

    for (const trigger of findReviewTriggers()) {
      if (handledTriggers.has(trigger)) continue;
      handledTriggers.add(trigger);
      try { trigger.click(); } catch { /* ignore */ }
      scheduleScan(350);
    }

    const pending = [];
    for (const card of findReviewCards()) {
      const info = analyzeCard(card, backgroundMode ? { mode: 'background' } : { mode: 'visible' });
      if (!info) continue;

      if (backgroundMode) {
        const canClick = info.allowed
          && info.allowButton
          && !autoApprovedCards.has(card)
          && !clickedAllowButtons.has(info.allowButton);
        if (canClick) {
          autoApprovedCards.add(card);
          clickedAllowButtons.add(info.allowButton);
          try {
            card.setAttribute('data-muse-task-approval', 'auto-approved');
            card.setAttribute('data-muse-task-upload-auto-approved', '1');
          } catch { /* ignore */ }
          try { info.allowButton.click(); } catch { /* ignore */ }
          scheduleScan(300);
          continue;
        }
        if (!autoApprovedCards.has(card)) {
          try {
            card.setAttribute('data-muse-task-approval', 'pending');
            card.setAttribute('data-muse-task-approval-task', info.meta.taskName || '');
          } catch { /* ignore */ }
        }
        continue;
      }

      const canClick = info.ruleMatched
        && info.allowButton
        && !autoApprovedCards.has(card)
        && !clickedAllowButtons.has(info.allowButton)
        && rulesSet.has(normTaskKey(info.meta.taskName));
      if (canClick) {
        autoApprovedCards.add(card);
        clickedAllowButtons.add(info.allowButton);
        try { card.setAttribute('data-muse-task-approval', 'auto-approved'); } catch { /* ignore */ }
        reportDecision(card, info.meta, 'auto_approved', 'rule_matched');
        try { info.allowButton.click(); } catch { /* ignore */ }
        scheduleScan(300);
        continue;
      }
      if (!autoApprovedCards.has(card)) {
        try {
          if (card.getAttribute('data-muse-task-approval') !== 'auto-approved') {
            card.setAttribute('data-muse-task-approval', 'pending');
            card.setAttribute('data-muse-task-approval-task', info.meta.taskName || '');
          }
        } catch { /* ignore */ }
        pending.push({
          taskName: info.meta.taskName,
          fileType: info.meta.fileType,
          visibility: info.meta.visibility,
          expiresInHours: info.meta.expiresInHours,
          reason: info.meta.reason,
          rememberable: info.meta.rememberable === true,
        });
        reportDecision(card, info.meta, 'needs_user_review', info.meta.reason);
      }
    }
    if (VISIBLE_MODE) sendPending(pending);
  }

  function applyRules(list) {
    const next = new Set();
    for (const rule of Array.isArray(list) ? list : []) {
      if (!rule || rule.scope !== SCOPE) continue;
      const key = normTaskKey(rule.taskName);
      if (key) next.add(key);
    }
    rulesSet = next;
    scheduleScan(30);
  }

  function loadRules() {
    try {
      const pending = ipcRenderer.invoke('muse:task-approval-rules', { accountId: ACCOUNT_ID });
      if (pending && typeof pending.then === 'function') {
        pending.then((result) => {
          if (result && result.ok) applyRules(result.rules);
        }).catch(() => {});
      }
    } catch { /* ignore */ }
  }

  try {
    ipcRenderer.on('muse:task-approval-rules-changed', (_event, payload) => {
      if (!payload || String(payload.accountId || '').toLowerCase() !== ACCOUNT_ID) return;
      applyRules(payload.rules);
    });
    ipcRenderer.on('muse:auto-approve', (_event, enabled) => {
      autoApproveEnabled = enabled === true;
      scheduleScan(30);
    });
    ipcRenderer.on('muse:background-auto-approve', (_event, enabled) => {
      backgroundSettingEnabled = enabled === true;
      scheduleScan(30);
    });
  } catch { /* ignore */ }

  function start() {
    if (started) return;
    started = true;
    if (VISIBLE_MODE) loadRules();
    timer = setInterval(scan, 700);
    try {
      observer = new MutationObserver(() => scheduleScan());
      observer.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['disabled', 'aria-disabled', 'hidden', 'style', 'class'],
      });
    } catch { /* ignore */ }
    try {
      document.addEventListener('visibilitychange', () => scheduleScan(60));
    } catch { /* ignore */ }
    scan();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  window.addEventListener('pagehide', () => {
    try {
      if (timer) clearInterval(timer);
      if (observer) observer.disconnect();
      if (scanTimer) clearTimeout(scanTimer);
      if (VISIBLE_MODE) ipcRenderer.send('muse:task-approval-state', { accountId: ACCOUNT_ID, pending: [] });
    } catch { /* ignore */ }
  });
})();
