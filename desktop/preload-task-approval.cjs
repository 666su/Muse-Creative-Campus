// Independent preload for Muse's two-stage "A task needs review" delivery
// approval flow. It is registered per account session by the main process and
// only activates for normal visible Muse account windows (or the explicit
// local mock flag) with the task-approval argument.
//
// Stage 1: click the Review button next to "A task needs review" once so the
//          approval card becomes readable.
// Stage 2: read the card conservatively. Only a scheduled-task ZIP delivery
//          to a public link expiring in <= 48 hours whose task name is
//          explicitly authorized for THIS account may click that card's own
//          Allow button. Everything else stays pending for the user.
//
// Read-only observers and hidden background windows never run this module.
(function () {
  const { ipcRenderer } = require('electron');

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
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (!PAGE_SCAN_ENABLED || !TASK_APPROVAL_ENABLED || READONLY_OBSERVER || HIDDEN_BACKGROUND || !UUID_RE.test(ACCOUNT_ID)) {
    return;
  }

  const SCOPE = 'zip-public-link-48h';
  const MAX_HOURS = 48;
  const ALLOW_LABEL_RE = /^(?:allow(?:\s+once)?|允许(?:一次|本次)?|批准(?:一次)?|同意)$/i;
  const DENY_LABEL_RE = /^(?:deny|reject|decline|cancel|拒绝(?:并取消)?|不允许|取消|不同意)$/i;
  const REVIEW_LABEL_RE = /^(?:review(?:\s+task)?|查看(?:任务)?|审核(?:任务)?|审阅(?:任务)?|复核(?:任务)?|审查(?:任务)?)$/i;
  const SENSITIVE_EN_RE = /\b(?:finance|financial|payment|pay|billing|invoice|refund|bank|credit\s+card|debit|transfer|withdraw|salary|payroll|tax|password|passcode|token|credential|credentials|api\s*key|secret|login|sign\s*in|account\s+settings|permission|permissions|role|roles|admin|administrator|2fa|two-factor|verification\s+code|security\s+key|delete|remove|share\s+your\s+screen|read\s+your\s+files|access\s+your)\b/i;
  const SENSITIVE_ZH_RE = /(?:财务|付款|支付|银行|发票|退款|账单|转账|提现|工资|薪资|税|密码|口令|令牌|凭据|密钥|登录|账号设置|权限|角色|管理员|验证码|双重验证|删除|移除|读取你的文件|共享你的屏幕)/;
  const RESTRICTED_VISIBILITY_EN_RE = /\b(?:only\s+you|private|restricted|specific\s+people|selected\s+people|organization\s+only)\b/i;
  const RESTRICTED_VISIBILITY_ZH_RE = /(?:仅你|只有你|仅自己|私有|指定人员|特定人员|仅组织内|组织内可见|仅限本人)/;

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

  function normText(value) {
    return String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function normTaskKey(value) {
    return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function cleanName(value) {
    return String(value ?? '')
      .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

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

  function extractQuestion(text) {
    let match = /Allow\s+([^?\n]+?)\s+to\s+upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link\s+for\s+([^?\n]+?)\s*\?/i.exec(text);
    if (match) return { actor: cleanName(match[1]), taskName: cleanName(match[2]) };
    const patterns = [
      /允许\s*([^?？\n]+?)\s*上传(?:此|这个|该)?文件[，,]?\s*并(?:为|给)?\s*([^?？\n]+?)\s*(?:创建|生成)(?:一个)?公开链接\s*[?？]/,
      /允许\s*([^?？\n]+?)\s*上传(?:此|这个|该)?文件[，,]?\s*并(?:创建|生成)(?:一个)?公开链接[，,]?\s*(?:用于|为|给)?\s*([^?？\n]+?)\s*[?？]/,
    ];
    for (const pattern of patterns) {
      match = pattern.exec(text);
      if (match) return { actor: cleanName(match[1]), taskName: cleanName(match[2]) };
    }
    return null;
  }

  function extractScheduledTask(text) {
    let match = /This\s+is\s+for\s+the\s+scheduled\s+task\s*[:：]?\s*(?:[“"']([^”"']+)[”"']|([^.。\n]+?))(?:\s*[.。]|\s|$)/i.exec(text);
    if (match) return cleanName(match[1] || match[2]);
    match = /(?:这是|此任务)(?:为|针对|用于)?\s*(?:计划任务|定时任务)\s*[:：]?\s*(?:[“"']([^”"']+)[”"']|([^。.?？\n]+?))(?:\s*[。.]|\s|$)/.exec(text);
    if (match) return cleanName(match[1] || match[2]);
    match = /(?:scheduled\s+task|计划任务|定时任务)\s*[:：]?\s*[“"']([^”"']+)[”"']/i.exec(text);
    return match ? cleanName(match[1]) : '';
  }

  function extractFiles(text) {
    const files = [];
    const pattern = /(?:^|\s)(?:File|文件)\s*[:：]?\s*([^\s]+)/g;
    let match;
    while ((match = pattern.exec(text))) {
      const name = String(match[1] || '')
        .replace(/^["'“”‘’]+|["'“”‘’，,。；;）)]+$/g, '')
        .trim();
      // A real file label carries a dot/extension. This avoids treating
      // "File size ..." as a second file while still rejecting unknown types
      // such as report.pdf (no dotless names are auto-approved either).
      if (name && name.includes('.')) files.push(name);
    }
    return files;
  }

  function hasPublicAnyoneVisibility(text) {
    if (/Anyone\s+with\s+the\s+link\s+can\s+access\s+this\s+file/i.test(text)) return true;
    return /(?:任何(?:拥有|有|拿到|获得)?链接的人(?:都)?(?:可以|能)访问(?:此|该|这个)?文件|拥有链接的任何人(?:都)?(?:可以|能)访问(?:此|该|这个)?文件)/.test(text);
  }

  function extractExpiryHours(text) {
    if (/(?:never|no\s+expir|永不过期|永久有效|无期限|不限时间)/i.test(text)) {
      return { hours: null, unlimited: true };
    }
    let match = /(?:Expires?\s*(?:In|in)?|Expiration)\s*[:：]?\s*(?:不超过|最长|最多)?\s*(\d+(?:\.\d+)?)\s*(hrs?|hours?|h|mins?|minutes?|days?|d|小时|分钟|天)/i.exec(text);
    if (!match) {
      match = /(?:有效期|过期时间|到期时间)\s*[:：]?\s*(?:不超过|最长|最多)?\s*(\d+(?:\.\d+)?)\s*(小时|分钟|天|hrs?|hours?|mins?|minutes?|days?|d)/i.exec(text);
    }
    if (!match) return { hours: null, missing: true };
    const value = Number(match[1]);
    const unit = String(match[2]).toLowerCase();
    let hours;
    if (/^(?:h|hr|hrs|hour|hours|小时)$/.test(unit)) hours = value;
    else if (/^(?:min|mins|minute|minutes|分钟)$/.test(unit)) hours = value / 60;
    else if (/^(?:d|day|days|天)$/.test(unit)) hours = value * 24;
    else return { hours: null, missing: true };
    return { hours };
  }

  function hasSensitiveRequest(text) {
    return SENSITIVE_EN_RE.test(text) || SENSITIVE_ZH_RE.test(text);
  }

  function hasRestrictedVisibility(text) {
    return RESTRICTED_VISIBILITY_EN_RE.test(text) || RESTRICTED_VISIBILITY_ZH_RE.test(text);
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
      let node = allowButton.parentElement;
      for (let depth = 0; depth < 10 && node && node !== document.body && node !== document.documentElement; depth += 1, node = node.parentElement) {
        const text = cardText(node);
        if (!text || text.length > 7000) continue;
        if (!extractQuestion(text)) continue;
        const hasDeny = visibleClickables(node).some((el) => hasLabel(el, DENY_LABEL_RE));
        if (hasDeny) {
          cards.add(node);
          break;
        }
      }
    }
    return [...cards];
  }

  function analyzeCard(card) {
    const text = cardText(card);
    const question = extractQuestion(text);
    if (!question) return null;
    const buttons = visibleClickables(card);
    const allowButtons = buttons.filter((el) => hasLabel(el, ALLOW_LABEL_RE) && !hasLabel(el, DENY_LABEL_RE));
    const denyButtons = buttons.filter((el) => hasLabel(el, DENY_LABEL_RE));
    const detailTask = extractScheduledTask(text);
    const files = extractFiles(text);
    const fileType = files.length === 1 && /\.zip$/i.test(files[0]) ? 'zip' : (files.length ? 'other' : 'missing');
    const visibility = hasPublicAnyoneVisibility(text) && !hasRestrictedVisibility(text)
      ? 'anyone_with_link'
      : 'other';
    const expiry = extractExpiryHours(text);
    const expiresInHours = Number.isFinite(expiry.hours) ? Math.round(expiry.hours * 100) / 100 : null;
    const taskName = cleanName(detailTask || question.taskName);
    let reason = 'ok';
    if (allowButtons.length === 0 || denyButtons.length === 0) reason = 'missing_buttons';
    else if (allowButtons.length > 1 || denyButtons.length > 1) reason = 'ambiguous_buttons';
    else if (hasSensitiveRequest(text)) reason = 'sensitive_request';
    else if (!detailTask) reason = 'missing_task_detail';
    else if (normTaskKey(detailTask) !== normTaskKey(question.taskName)) reason = 'task_name_mismatch';
    else if (files.length === 0) reason = 'missing_file';
    else if (files.length > 1) reason = 'multiple_files';
    else if (fileType !== 'zip') reason = 'file_not_zip';
    else if (visibility !== 'anyone_with_link') reason = 'visibility_not_public';
    else if (!Number.isFinite(expiry.hours)) reason = 'expiry_missing_or_unlimited';
    else if (expiry.hours <= 0) reason = 'expiry_invalid';
    else if (expiry.hours > MAX_HOURS) reason = 'expiry_exceeds_48h';

    const constraintsOk = reason === 'ok';
    const ruleMatched = constraintsOk && rulesSet.has(normTaskKey(detailTask));
    if (constraintsOk && !ruleMatched) reason = 'rule_not_authorized';
    if (ruleMatched) reason = 'rule_matched';
    return {
      allowButton: allowButtons.length === 1 ? allowButtons[0] : null,
      ruleMatched,
      meta: {
        taskName,
        fileType: fileType === 'zip' ? 'zip' : 'other',
        visibility,
        expiresInHours,
        reason,
        rememberable: constraintsOk && !ruleMatched,
      },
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

    for (const trigger of findReviewTriggers()) {
      if (handledTriggers.has(trigger)) continue;
      handledTriggers.add(trigger);
      try { trigger.click(); } catch { /* ignore */ }
      scheduleScan(350);
    }

    const pending = [];
    for (const card of findReviewCards()) {
      const info = analyzeCard(card);
      if (!info) continue;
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
    sendPending(pending);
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
  } catch { /* ignore */ }

  function start() {
    if (started) return;
    started = true;
    loadRules();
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
      ipcRenderer.send('muse:task-approval-state', { accountId: ACCOUNT_ID, pending: [] });
    } catch { /* ignore */ }
  });
})();
