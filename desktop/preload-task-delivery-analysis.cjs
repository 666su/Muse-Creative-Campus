// Shared, side-effect-free analysis for Muse two-stage task-delivery cards.
//
// This file is registered as a sandboxed session preload before
// preload-task-approval.cjs and before each window's preload-cloud.cjs. Because
// sandboxed preloads cannot require local files, it exposes a frozen API on
// the isolated world's globalThis (`__museTaskDeliveryAnalysis`). It performs
// no DOM access, IPC or clicks; callers pass card text and act on the result.
//
// Safety invariants:
//   * The upload question and the explicit scheduled-task detail must come
//     from the same card text and name the same task.
//   * Exactly one file label/token is accepted. The legacy visible flow only
//     allows ZIP; the background-safe flow allows video or ZIP.
//   * Visibility must explicitly be anyone-with-the-link and must not include
//     a restricted wording.
//   * Expiry must be finite, positive, <= 48 hours, and not expired/unlimited.
//   * Sensitive categories are checked on the raw text and on a separator-
//     normalized copy, so underscore/hyphen/dot names such as
//     account_password.zip cannot bypass word boundaries.
(function initTaskDeliveryAnalysis(root) {
  'use strict';

  const MAX_HOURS = 48;
  const SCOPE = 'zip-public-link-48h';
  const ALLOW_LABEL_RE = /^(?:allow(?:\s+once)?|允许(?:一次|本次)?|批准(?:一次)?|同意)$/i;
  const DENY_LABEL_RE = /^(?:deny|reject|decline|cancel|拒绝(?:并取消)?|不允许|取消|不同意)$/i;
  const REVIEW_LABEL_RE = /^(?:review(?:\s+task)?|查看(?:任务)?|审核(?:任务)?|审阅(?:任务)?|复核(?:任务)?|审查(?:任务)?)$/i;
  const SENSITIVE_EN_RE = /\b(?:finance|financial|payment|pay|billing|invoice|refund|bank|credit\s+card|debit|transfer|withdraw|salary|payroll|tax|password|passcode|token|credential|credentials|api\s*key|secret|login|sign\s*in|account|accounts|username|auth|authenticate|authentication|authorization|account\s+settings|permission|permissions|role|roles|admin|administrator|2fa|two-factor|verification\s+code|security\s+key|delete|remove|share\s+your\s+screen|read\s+your\s+files|access\s+your)\b/i;
  const SENSITIVE_ZH_RE = /(?:财务|付款|支付|银行|发票|退款|账单|转账|提现|工资|薪资|税|密码|口令|令牌|凭据|密钥|登录|账号|账户|帐号|账号设置|权限|角色|管理员|验证码|双重验证|删除|移除|读取你的文件|共享你的屏幕)/;
  const PUBLIC_VISIBILITY_EN_RE = /Anyone\s+with\s+the\s+link\s+can\s+access\s+this\s+file/i;
  const PUBLIC_VISIBILITY_ZH_RE = /(?:任何(?:拥有|有|拿到|获得)?链接的人(?:都)?(?:可以|能)访问(?:此|该|这个)?文件|拥有链接的任何人(?:都)?(?:可以|能)访问(?:此|该|这个)?文件)/;
  const RESTRICTED_VISIBILITY_EN_RE = /\b(?:only\s+you|private|restricted|specific\s+people|selected\s+people|organization\s+only|not\s+public|non-public)\b/i;
  const RESTRICTED_VISIBILITY_ZH_RE = /(?:仅你|只有你|仅自己|私有|指定人员|特定人员|仅组织内|组织内可见|仅限本人|不公开|非公开)/;
  const NEVER_EXPIRES_RE = /(?:never|no\s+expir\w*|does\s+not\s+expire|doesn't\s+expire|non-expiring|not\s+expire|\bunlimited\b|永不过期|永久有效|无期限|不限时间)/i;
  const EXPIRED_RE = /\b(?:expired|already\s+expired|no\s+longer\s+valid|invalid|not\s+valid|not\s+active|inactive|revoked|cancelled|canceled|disabled|unavailable|void)\b|(?:已过期|过期了|已失效|已到期|无效|不可用|未生效|已撤销|已取消|不可访问)/i;
  const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'mkv', 'm4v']);
  const ZIP_EXTENSIONS = new Set(['zip']);
  const BACKGROUND_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, ...ZIP_EXTENSIONS]);

  const QUESTION_PATTERNS = [
    {
      re: /Allow\s+([^?\n]+?)\s+to\s+upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link\s+for\s+([^?\n]+?)\s*\?/i,
      actor: 1,
      task: 2,
    },
    {
      re: /允许\s*([^?？\n]+?)\s*上传(?:此|这个|该)?文件[，,]?\s*并(?:为|给)?\s*([^?？\n]+?)\s*(?:创建|生成)(?:一个)?公开链接\s*[?？]/i,
      actor: 1,
      task: 2,
    },
    {
      re: /允许\s*([^?？\n]+?)\s*上传(?:此|这个|该)?文件[，,]?\s*并(?:创建|生成)(?:一个)?公开链接[，,]?\s*(?:用于|为|给)?\s*([^?？\n]+?)\s*[?？]/i,
      actor: 1,
      task: 2,
    },
  ];

  const TASK_DETAIL_PATTERNS = [
    /This\s+is\s+for\s+the\s+scheduled\s+task\s*[:：]?\s*(?:[“"']([^”"']+)[”"']|([^.。\n]+?))(?:\s*[.。]|\s|$)/gi,
    /(?:这是|此任务)(?:为|针对|用于)?\s*(?:计划任务|定时任务)\s*[:：]?\s*(?:[“"']([^”"']+)[”"']|([^。.?？\n]+?))(?:\s*[。.]|\s|$)/g,
    /(?:scheduled\s+task|计划任务|定时任务)\s*[:：]?\s*[“"']([^”"']+)[”"']/gi,
  ];

  const EXPIRY_PATTERNS = [
    /(?:Expires?\s*(?:In|in)?|Expiration)\s*[:：]?\s*(?:不超过|最长|最多)?\s*(\d+(?:\.\d+)?)\s*(hrs?|hours?|h|mins?|minutes?|days?|d|小时|分钟|天)(?![a-z])/gi,
    /(?:有效期|过期时间|到期时间)\s*[:：]?\s*(?:不超过|最长|最多)?\s*(\d+(?:\.\d+)?)\s*(小时|分钟|天|hrs?|hours?|mins?|minutes?|days?|d)(?![a-z])/gi,
  ];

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

  function globalPattern(pattern) {
    return new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  }

  function extractUploadQuestions(text) {
    const source = normText(text);
    const hits = [];
    const seen = new Set();
    for (const spec of QUESTION_PATTERNS) {
      const pattern = globalPattern(spec.re);
      let match;
      while ((match = pattern.exec(source))) {
        const index = match.index;
        if (!seen.has(index)) {
          const taskName = cleanName(match[spec.task]);
          if (taskName) {
            seen.add(index);
            hits.push({ index, actor: cleanName(match[spec.actor]), taskName });
          }
        }
        if (pattern.lastIndex === match.index) pattern.lastIndex += 1;
      }
    }
    hits.sort((a, b) => a.index - b.index);
    return hits.map(({ actor, taskName }) => ({ actor, taskName }));
  }

  function extractQuestion(text) {
    return extractUploadQuestions(text)[0] || null;
  }

  function extractScheduledTasks(text) {
    const source = normText(text);
    const names = new Map();
    const ordered = [];
    for (const spec of TASK_DETAIL_PATTERNS) {
      const pattern = globalPattern(spec);
      let match;
      while ((match = pattern.exec(source))) {
        const name = cleanName(match[1] || match[2] || '');
        const key = normTaskKey(name);
        if (key && !names.has(key)) {
          names.set(key, name);
          ordered.push({ index: match.index, taskName: name });
        }
        if (pattern.lastIndex === match.index) pattern.lastIndex += 1;
      }
    }
    ordered.sort((a, b) => a.index - b.index);
    return ordered.map((item) => item.taskName);
  }

  function extractScheduledTask(text) {
    return extractScheduledTasks(text)[0] || '';
  }

  function stripFileName(raw) {
    return String(raw ?? '')
      .replace(/^[\s"'“”‘’(\[（]+/g, '')
      .replace(/[\s"'“”‘’，,。；;:：!?！？）)\]}]+$/g, '')
      .trim();
  }

  function extractFiles(text) {
    const source = normText(text);
    const names = new Map();
    const add = (raw) => {
      const name = stripFileName(raw);
      if (!/^.+\.([a-z0-9]{1,8})$/i.test(name)) return;
      const key = name.toLowerCase();
      if (!names.has(key)) names.set(key, name);
    };
    const labelPattern = /(?:^|\s)(?:Files?|文件)\s*[:：]?\s*([^\s,，;；]+)/gi;
    let match;
    while ((match = labelPattern.exec(source))) add(match[1]);
    // Also scan whitespace-delimited tokens so a second file or a mixed type
    // elsewhere in the card cannot hide behind a single File: label.
    for (const raw of source.split(/\s+/)) {
      const token = stripFileName(raw);
      if (!token || /^https?:\/\//i.test(token) || /^www\./i.test(token)) continue;
      if (token.includes('/') || token.includes('\\')) continue;
      if (!token.includes('.')) continue;
      const fileMatch = /^(.+)\.([a-z0-9]{2,8})$/i.exec(token);
      if (!fileMatch || !/[a-z]/i.test(fileMatch[2])) continue;
      add(token);
    }
    return [...names.values()];
  }

  function fileExtension(name) {
    const match = /\.([a-z0-9]{1,8})$/i.exec(String(name ?? '').trim());
    return match ? match[1].toLowerCase() : '';
  }

  function hasPublicAnyoneVisibility(text) {
    const source = normText(text);
    return PUBLIC_VISIBILITY_EN_RE.test(source) || PUBLIC_VISIBILITY_ZH_RE.test(source);
  }

  function hasRestrictedVisibility(text) {
    const source = normText(text);
    const normalized = normalizeSeparators(source);
    return [source, normalized].some((value) => (
      RESTRICTED_VISIBILITY_EN_RE.test(value) || RESTRICTED_VISIBILITY_ZH_RE.test(value)
    ));
  }

  function normalizeSeparators(text) {
    return normText(text).normalize('NFKC').replace(/[_\-./\\:@?&=%]+/g, ' ');
  }

  function hasSensitiveRequest(text) {
    const raw = normText(text);
    const normalized = normalizeSeparators(raw);
    return [raw, normalized].some((value) => (
      SENSITIVE_EN_RE.test(value) || SENSITIVE_ZH_RE.test(value)
    ));
  }

  function toHours(value, unit) {
    if (!Number.isFinite(value)) return null;
    if (/^(?:h|hr|hrs|hour|hours|小时)$/.test(unit)) return value;
    if (/^(?:min|mins|minute|minutes|分钟)$/.test(unit)) return value / 60;
    if (/^(?:d|day|days|天)$/.test(unit)) return value * 24;
    return null;
  }

  function extractExpiryHours(text) {
    const source = normText(text);
    if (EXPIRED_RE.test(source)) return { hours: null, expired: true };
    if (NEVER_EXPIRES_RE.test(source)) return { hours: null, unlimited: true };
    const values = [];
    for (const spec of EXPIRY_PATTERNS) {
      const pattern = globalPattern(spec);
      let match;
      while ((match = pattern.exec(source))) {
        const parsed = toHours(Number(match[1]), String(match[2]).toLowerCase());
        if (Number.isFinite(parsed)) values.push(parsed);
        if (pattern.lastIndex === match.index) pattern.lastIndex += 1;
      }
    }
    if (!values.length) return { hours: null, missing: true };
    // Keep the exact value for the <= 48h security comparison. Rounding is
    // applied only when the display/report metadata is built by the caller.
    const unique = [...new Set(values)];
    if (unique.length > 1) return { hours: null, ambiguous: true };
    return { hours: unique[0] };
  }

  function analyzeTaskCardText(rawText, options = {}) {
    const text = normText(rawText);
    const background = options.mode === 'background';
    const questions = extractUploadQuestions(text);
    const question = questions[0] || null;
    if (!question) return null;
    const scheduledTasks = extractScheduledTasks(text);
    const detailTask = scheduledTasks[0] || '';
    const files = extractFiles(text);
    const extension = files.length === 1 ? fileExtension(files[0]) : '';
    const fileType = files.length === 1 && extension === 'zip'
      ? 'zip'
      : (files.length ? 'other' : 'missing');
    const visibility = hasPublicAnyoneVisibility(text) && !hasRestrictedVisibility(text)
      ? 'anyone_with_link'
      : 'other';
    const expiry = extractExpiryHours(text);
    const expiresInHours = Number.isFinite(expiry.hours)
      ? Math.round(expiry.hours * 100) / 100
      : null;
    const taskName = cleanName(detailTask || question.taskName);
    let reason = 'ok';
    if (hasSensitiveRequest(text)) reason = 'sensitive_request';
    else if (!detailTask) reason = 'missing_task_detail';
    else if (background && scheduledTasks.length > 1) reason = 'ambiguous_task_detail';
    else if (background && questions.length > 1) reason = 'ambiguous_upload_question';
    else if (normTaskKey(detailTask) !== normTaskKey(question.taskName)) reason = 'task_name_mismatch';
    else if (files.length === 0) reason = 'missing_file';
    else if (files.length > 1) reason = 'multiple_files';
    else if (background && !BACKGROUND_EXTENSIONS.has(extension)) reason = 'file_not_supported';
    else if (!background && extension !== 'zip') reason = 'file_not_zip';
    else if (visibility !== 'anyone_with_link') reason = 'visibility_not_public';
    else if (!Number.isFinite(expiry.hours)) {
      if (expiry.expired) reason = 'expiry_expired';
      else if (expiry.ambiguous) reason = 'expiry_ambiguous';
      else reason = 'expiry_missing_or_unlimited';
    } else if (expiry.hours <= 0) reason = 'expiry_invalid';
    else if (expiry.hours > MAX_HOURS) reason = 'expiry_exceeds_48h';
    return {
      question,
      detailTask,
      files,
      fileExtension: extension,
      fileType,
      visibility,
      expiry,
      questionCount: questions.length,
      scheduledTaskCount: scheduledTasks.length,
      constraintsOk: reason === 'ok',
      reason,
      meta: {
        taskName,
        fileType: fileType === 'zip' ? 'zip' : 'other',
        visibility: visibility === 'anyone_with_link' ? 'anyone_with_link' : 'other',
        expiresInHours,
        reason,
        rememberable: reason === 'ok' && (background ? true : false),
      },
    };
  }

  const api = Object.freeze({
    MAX_HOURS,
    SCOPE,
    ALLOW_LABEL_RE,
    DENY_LABEL_RE,
    REVIEW_LABEL_RE,
    VIDEO_EXTENSIONS,
    ZIP_EXTENSIONS,
    BACKGROUND_EXTENSIONS,
    normText,
    normTaskKey,
    cleanName,
    extractUploadQuestions,
    extractQuestion,
    extractScheduledTasks,
    extractScheduledTask,
    extractFiles,
    fileExtension,
    hasPublicAnyoneVisibility,
    hasRestrictedVisibility,
    extractExpiryHours,
    hasSensitiveRequest,
    analyzeTaskCardText,
  });

  try {
    Object.defineProperty(root, '__museTaskDeliveryAnalysis', {
      value: api,
      configurable: false,
      writable: false,
      enumerable: false,
    });
  } catch {
    try { root.__museTaskDeliveryAnalysis = api; } catch { /* ignore */ }
  }
  try {
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
  } catch { /* ignore */ }
})(typeof globalThis !== 'undefined' ? globalThis : this);
