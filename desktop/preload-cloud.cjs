// Preload for each Muse account cloud window and its popups.
//
// Receives only NON-SECRET browser-environment fields through
// `--muse-env=<encodeURIComponent(JSON)>` (proxy credentials stay in the main
// process / encrypted vault and are never passed here). The patches are
// injected into the page's main world before page scripts run.
//
// The timezone override script is ported from the legacy 叠号 Tauri
// implementation (app/src-tauri/src/platform.rs build_timezone_override_init_js).
// One compatibility fix was required for Chromium 156: do not read
// Intl.DateTimeFormat.prototype.format (it is an accessor that throws when
// invoked on the prototype), since the value was unused.
const { webFrame, ipcRenderer, contextBridge } = require('electron');

// Page automation (auto-approve + pending prompt/choice reporting) is limited
// to Muse pages; login popups on other origins must never be touched. The
// explicit test flag lets local mock pages exercise the same code paths.
const PAGE_SCAN_ENABLED = /(^|\.)muse\.ai$/i.test(String(location.hostname || ''))
  || process.argv.includes('--muse-test-scan');

const rawArg = process.argv.find((arg) => typeof arg === 'string' && arg.startsWith('--muse-env=')) || '';
let env = null;
try {
  env = JSON.parse(decodeURIComponent(rawArg.slice('--muse-env='.length)));
} catch {
  env = null;
}

if (env && typeof env === 'object') {
  const safe = {
    timezone: typeof env.timezone === 'string' && env.timezone.trim() ? env.timezone.trim() : null,
    locale: typeof env.locale === 'string' ? env.locale : 'en-US',
    userAgent: typeof env.userAgent === 'string' ? env.userAgent : '',
    screen: {
      width: Number(env.screen?.width) || 1920,
      height: Number(env.screen?.height) || 1080,
      availHeight: Number(env.screen?.availHeight) || 1040,
      colorDepth: 24,
    },
    hardwareConcurrency: Number(env.hardwareConcurrency) || 8,
    deviceMemory: Number(env.deviceMemory) || 8,
  };
  const basePatch = `(() => {
  const ENV = ${JSON.stringify(safe)};
  const defineGetter = (obj, prop, getter) => {
    try { Object.defineProperty(obj, prop, { get: getter, configurable: true }); } catch (_) {}
  };
  defineGetter(Navigator.prototype, 'language', () => ENV.locale);
  defineGetter(Navigator.prototype, 'languages', () => Object.freeze([ENV.locale, ENV.locale.split('-')[0]]));
  if (ENV.userAgent) {
    defineGetter(Navigator.prototype, 'userAgent', () => ENV.userAgent);
    defineGetter(Navigator.prototype, 'appVersion', () => ENV.userAgent.replace(/^Mozilla\\//, ''));
  }
  defineGetter(Navigator.prototype, 'hardwareConcurrency', () => ENV.hardwareConcurrency);
  defineGetter(Navigator.prototype, 'deviceMemory', () => ENV.deviceMemory);
  defineGetter(Screen.prototype, 'width', () => ENV.screen.width);
  defineGetter(Screen.prototype, 'height', () => ENV.screen.height);
  defineGetter(Screen.prototype, 'availWidth', () => ENV.screen.width);
  defineGetter(Screen.prototype, 'availHeight', () => ENV.screen.availHeight);
  defineGetter(Screen.prototype, 'availLeft', () => 0);
  defineGetter(Screen.prototype, 'availTop', () => 0);
  defineGetter(Screen.prototype, 'colorDepth', () => ENV.screen.colorDepth);
  defineGetter(Screen.prototype, 'pixelDepth', () => ENV.screen.colorDepth);
})();`;
  let script = basePatch;
  if (safe.timezone) {
    const TZ_SOURCE = "(() => {\r\n  const TZ = \"%TZ%\";\r\n  if (!TZ || window.__maamTimezoneOverride === TZ) return;\r\n  const NativeDate = window.Date;\r\n  const NativeIntl = window.Intl;\r\n  if (!NativeDate || !NativeIntl || !NativeIntl.DateTimeFormat) return;\r\n  const NativeDTF = NativeIntl.DateTimeFormat;\r\n  try {\r\n    new NativeDTF('en-US', { timeZone: TZ });\r\n  } catch (_) {\r\n    return;\r\n  }\r\n  window.__maamTimezoneOverride = TZ;\r\n\r\n  const nativeResolvedOptions = NativeDTF.prototype.resolvedOptions;\r\n  const nativeFormat = null;\n  const nativeFormatToParts = NativeDTF.prototype.formatToParts;\r\n  const nativeValueOf = NativeDate.prototype.valueOf;\r\n  const nativeGetUTCFullYear = NativeDate.prototype.getUTCFullYear;\r\n  const nativeGetUTCMonth = NativeDate.prototype.getUTCMonth;\r\n  const nativeGetUTCDate = NativeDate.prototype.getUTCDate;\r\n  const nativeGetUTCDay = NativeDate.prototype.getUTCDay;\r\n  const nativeGetUTCHours = NativeDate.prototype.getUTCHours;\r\n  const nativeGetUTCMinutes = NativeDate.prototype.getUTCMinutes;\r\n  const nativeGetUTCSeconds = NativeDate.prototype.getUTCSeconds;\r\n  const nativeGetUTCMilliseconds = NativeDate.prototype.getUTCMilliseconds;\r\n  const nativeSetTime = NativeDate.prototype.setTime;\r\n  const nativeToLocaleString = NativeDate.prototype.toLocaleString;\r\n  const nativeToLocaleDateString = NativeDate.prototype.toLocaleDateString;\r\n  const nativeToLocaleTimeString = NativeDate.prototype.toLocaleTimeString;\r\n\r\n  const partsFmt = new NativeDTF('en-US', {\r\n    timeZone: TZ,\r\n    year: 'numeric',\r\n    month: '2-digit',\r\n    day: '2-digit',\r\n    hour: '2-digit',\r\n    minute: '2-digit',\r\n    second: '2-digit',\r\n    hourCycle: 'h23'\r\n  });\r\n\r\n  let longNameFmt = null;\r\n  try {\r\n    longNameFmt = new NativeDTF('en-US', { timeZone: TZ, timeZoneName: 'long' });\r\n  } catch (_) {}\r\n\r\n  const getOffsetMinutes = (ms) => {\r\n    if (!Number.isFinite(ms)) return 0;\r\n    const parts = nativeFormatToParts.call(partsFmt, new NativeDate(ms));\r\n    let y = 1970, mo = 1, d = 1, h = 0, mi = 0, s = 0;\r\n    for (let i = 0; i < parts.length; i++) {\r\n      const p = parts[i];\r\n      if (p.type === 'year') y = Number(p.value);\r\n      else if (p.type === 'month') mo = Number(p.value);\r\n      else if (p.type === 'day') d = Number(p.value);\r\n      else if (p.type === 'hour') h = Number(p.value) % 24;\r\n      else if (p.type === 'minute') mi = Number(p.value);\r\n      else if (p.type === 'second') s = Number(p.value);\r\n    }\r\n    const wallUtc = NativeDate.UTC(y, mo - 1, d, h, mi, s);\r\n    const realSec = Math.floor(ms / 1000) * 1000;\r\n    return Math.round((realSec - wallUtc) / 60000);\r\n  };\r\n\r\n  const shiftedUtcDate = (dateObj) => {\r\n    const ms = nativeValueOf.call(dateObj);\r\n    if (!Number.isFinite(ms)) return null;\r\n    const offsetMin = getOffsetMinutes(ms);\r\n    return new NativeDate(ms - offsetMin * 60000);\r\n  };\r\n\r\n  const injectTzOpt = (options) => {\r\n    if (!options || typeof options !== 'object') return { timeZone: TZ };\r\n    if (options.timeZone === undefined) return Object.assign({}, options, { timeZone: TZ });\r\n    return options;\r\n  };\r\n\r\n  const WrappedDTF = function DateTimeFormat(locales, options) {\r\n    const nextOpts = injectTzOpt(options);\r\n    if (new.target) {\r\n      return new NativeDTF(locales, nextOpts);\r\n    }\r\n    return NativeDTF(locales, nextOpts);\r\n  };\r\n  WrappedDTF.prototype = NativeDTF.prototype;\r\n  WrappedDTF.supportedLocalesOf = NativeDTF.supportedLocalesOf.bind(NativeDTF);\r\n  try {\r\n    Object.defineProperty(NativeIntl, 'DateTimeFormat', {\r\n      configurable: true,\r\n      writable: true,\r\n      value: WrappedDTF\r\n    });\r\n  } catch (_) {}\r\n\r\n  const pad2 = (n) => (n < 10 ? '0' + n : String(n));\r\n  const pad4 = (n) => {\r\n    const sign = n < 0 ? '-' : '';\r\n    const abs = String(Math.abs(n)).padStart(4, '0');\r\n    return sign + abs;\r\n  };\r\n  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];\r\n  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];\r\n\r\n  const formatGmtSuffix = (ms) => {\r\n    const offsetMin = getOffsetMinutes(ms);\r\n    const west = offsetMin;\r\n    const total = Math.abs(west);\r\n    const hh = pad2(Math.floor(total / 60));\r\n    const mm = pad2(total % 60);\r\n    const sign = west <= 0 ? '+' : '-';\r\n    let tzLabel = TZ;\r\n    if (longNameFmt) {\r\n      try {\r\n        const ps = nativeFormatToParts.call(longNameFmt, new NativeDate(ms));\r\n        const tn = ps.find((x) => x.type === 'timeZoneName');\r\n        if (tn && tn.value) tzLabel = tn.value;\r\n      } catch (_) {}\r\n    }\r\n    return 'GMT' + sign + hh + mm + ' (' + tzLabel + ')';\r\n  };\r\n\r\n  const dp = NativeDate.prototype;\r\n  dp.getTimezoneOffset = function () {\r\n    const ms = nativeValueOf.call(this);\r\n    if (!Number.isFinite(ms)) return NaN;\r\n    return getOffsetMinutes(ms);\r\n  };\r\n  dp.getFullYear = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCFullYear.call(s) : NaN; };\r\n  dp.getMonth = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCMonth.call(s) : NaN; };\r\n  dp.getDate = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCDate.call(s) : NaN; };\r\n  dp.getDay = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCDay.call(s) : NaN; };\r\n  dp.getHours = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCHours.call(s) : NaN; };\r\n  dp.getMinutes = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCMinutes.call(s) : NaN; };\r\n  dp.getSeconds = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCSeconds.call(s) : NaN; };\r\n  dp.getMilliseconds = function () { const s = shiftedUtcDate(this); return s ? nativeGetUTCMilliseconds.call(s) : NaN; };\r\n\r\n  const applyWallUpdate = (targetDate, y, m, d, h, mi, sec, msPart) => {\r\n    const guess = NativeDate.UTC(y, m, d, h, mi, sec, msPart);\r\n    if (!Number.isFinite(guess)) return nativeSetTime.call(targetDate, NaN);\r\n    const off1 = getOffsetMinutes(guess);\r\n    const utc1 = guess + off1 * 60000;\r\n    const off2 = getOffsetMinutes(utc1);\r\n    return nativeSetTime.call(targetDate, guess + off2 * 60000);\r\n  };\r\n  dp.setFullYear = function (y, m, d) {\r\n    const s = shiftedUtcDate(this);\r\n    if (!s) return NaN;\r\n    return applyWallUpdate(\r\n      this,\r\n      y,\r\n      m === undefined ? nativeGetUTCMonth.call(s) : m,\r\n      d === undefined ? nativeGetUTCDate.call(s) : d,\r\n      nativeGetUTCHours.call(s),\r\n      nativeGetUTCMinutes.call(s),\r\n      nativeGetUTCSeconds.call(s),\r\n      nativeGetUTCMilliseconds.call(s)\r\n    );\r\n  };\r\n  dp.setMonth = function (m, d) {\r\n    const s = shiftedUtcDate(this);\r\n    if (!s) return NaN;\r\n    return applyWallUpdate(\r\n      this,\r\n      nativeGetUTCFullYear.call(s),\r\n      m,\r\n      d === undefined ? nativeGetUTCDate.call(s) : d,\r\n      nativeGetUTCHours.call(s),\r\n      nativeGetUTCMinutes.call(s),\r\n      nativeGetUTCSeconds.call(s),\r\n      nativeGetUTCMilliseconds.call(s)\r\n    );\r\n  };\r\n  dp.setDate = function (d) {\r\n    const s = shiftedUtcDate(this);\r\n    if (!s) return NaN;\r\n    return applyWallUpdate(\r\n      this,\r\n      nativeGetUTCFullYear.call(s),\r\n      nativeGetUTCMonth.call(s),\r\n      d,\r\n      nativeGetUTCHours.call(s),\r\n      nativeGetUTCMinutes.call(s),\r\n      nativeGetUTCSeconds.call(s),\r\n      nativeGetUTCMilliseconds.call(s)\r\n    );\r\n  };\r\n  dp.setHours = function (h, mi, sec, msPart) {\r\n    const s = shiftedUtcDate(this);\r\n    if (!s) return NaN;\r\n    return applyWallUpdate(\r\n      this,\r\n      nativeGetUTCFullYear.call(s),\r\n      nativeGetUTCMonth.call(s),\r\n      nativeGetUTCDate.call(s),\r\n      h,\r\n      mi === undefined ? nativeGetUTCMinutes.call(s) : mi,\r\n      sec === undefined ? nativeGetUTCSeconds.call(s) : sec,\r\n      msPart === undefined ? nativeGetUTCMilliseconds.call(s) : msPart\r\n    );\r\n  };\r\n  dp.setMinutes = function (mi, sec, msPart) {\r\n    const s = shiftedUtcDate(this);\r\n    if (!s) return NaN;\r\n    return applyWallUpdate(\r\n      this,\r\n      nativeGetUTCFullYear.call(s),\r\n      nativeGetUTCMonth.call(s),\r\n      nativeGetUTCDate.call(s),\r\n      nativeGetUTCHours.call(s),\r\n      mi,\r\n      sec === undefined ? nativeGetUTCSeconds.call(s) : sec,\r\n      msPart === undefined ? nativeGetUTCMilliseconds.call(s) : msPart\r\n    );\r\n  };\r\n\r\n  dp.toDateString = function () {\r\n    const s = shiftedUtcDate(this);\r\n    if (!s) return 'Invalid Date';\r\n    return WEEKDAYS[nativeGetUTCDay.call(s)] + ' ' + MONTHS[nativeGetUTCMonth.call(s)] + ' ' + pad2(nativeGetUTCDate.call(s)) + ' ' + pad4(nativeGetUTCFullYear.call(s));\r\n  };\r\n  dp.toTimeString = function () {\r\n    const ms = nativeValueOf.call(this);\r\n    const s = shiftedUtcDate(this);\r\n    if (!s || !Number.isFinite(ms)) return 'Invalid Date';\r\n    return pad2(nativeGetUTCHours.call(s)) + ':' + pad2(nativeGetUTCMinutes.call(s)) + ':' + pad2(nativeGetUTCSeconds.call(s)) + ' ' + formatGmtSuffix(ms);\r\n  };\r\n  dp.toString = function () {\r\n    const s = shiftedUtcDate(this);\r\n    if (!s) return 'Invalid Date';\r\n    return dp.toDateString.call(this) + ' ' + dp.toTimeString.call(this);\r\n  };\r\n  dp.toLocaleString = function (locales, options) {\r\n    return nativeToLocaleString.call(this, locales, injectTzOpt(options));\r\n  };\r\n  dp.toLocaleDateString = function (locales, options) {\r\n    return nativeToLocaleDateString.call(this, locales, injectTzOpt(options));\r\n  };\r\n  dp.toLocaleTimeString = function (locales, options) {\r\n    return nativeToLocaleTimeString.call(this, locales, injectTzOpt(options));\r\n  };\r\n\r\n  const _origResolved = nativeResolvedOptions;\r\n  if (typeof _origResolved === 'function') {\r\n    NativeDTF.prototype.resolvedOptions = function () {\r\n      return _origResolved.call(this);\r\n    };\r\n  }\r\n  void nativeFormat;\r\n})();";
    script += '\n' + TZ_SOURCE.replace('"%TZ%"', JSON.stringify(safe.timezone));
  }
  try {
    Promise.resolve(webFrame.executeJavaScript(script)).catch(() => {});
  } catch {
    /* ignore: page keeps its native environment if injection is unavailable */
  }
}

// ---- optional Muse page auto-approve (Allow once / Allow / 允许…) -----------
// Disabled by default. Toggled in Settings (persisted by the main process and
// broadcast over IPC). Only clicks visible allow/approve buttons; deny/cancel
// buttons are never matched. Any data-sharing/upload prompt in a Muse page is
// approved automatically while this is on — enable it only for trusted tasks.
(() => {
  const ALLOW_ARG = '--muse-auto-approve=';
  const VALUE = String(process.argv.find((arg) => typeof arg === 'string' && arg.startsWith(ALLOW_ARG)) || '').slice(ALLOW_ARG.length);
  let wanted = VALUE === '1';
  let timer = null;
  let observer = null;
  let lastClickAt = 0;

  const ALLOW_PATTERNS = [
    /^allow once$/i,
    /^allow$/i,
    /^approve$/i,
    /^approve once$/i,
    /^always allow\b/i,
    /^allow always\b/i,
    /^allow for this\b/i,
    /^允许(一次|本次)?$/,
    /^始终允许/,
    /^批准(一次)?$/,
    /^同意$/,
  ];
  const DENY_PATTERN = /deny|reject|decline|cancel|never|block|拒绝|取消|不允许|不批准|禁止/i;
  const TASK_REVIEW_LABEL_RE = /^(?:review(?:\s+task)?|查看(?:任务)?|审核(?:任务)?|审阅(?:任务)?|复核(?:任务)?|审查(?:任务)?)$/i;
  const TASK_UPLOAD_QUESTION_RE = /Allow\s+.+?\s+to\s+upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link/i;
  const TASK_UPLOAD_QUESTION_ZH_RE = /允许\s*.+?\s*上传(?:此|这个|该)?文件.*(?:创建|生成).*公开链接/;
  const TASK_PUBLIC_VISIBILITY_RE = /Anyone\s+with\s+the\s+link\s+can\s+access\s+this\s+file|任何(?:拥有|有|拿到|获得)?链接的人(?:都)?(?:可以|能)访问(?:此|该|这个)?文件|拥有链接的任何人(?:都)?(?:可以|能)访问(?:此|该|这个)?文件/i;
  const TASK_RESTRICTED_VISIBILITY_RE = /\b(?:only\s+you|private|restricted|specific\s+people|selected\s+people|organization\s+only)\b|(?:仅你|只有你|仅自己|私有|指定人员|特定人员|仅组织内|组织内可见|仅限本人)/i;
  const TASK_SENSITIVE_RE = /\b(?:finance|financial|payment|pay|billing|invoice|refund|bank|credit\s+card|debit|transfer|withdraw|salary|payroll|tax|password|passcode|token|credential|credentials|api\s*key|secret|login|sign\s*in|account\s+settings|permission|permissions|role|roles|admin|administrator|2fa|two-factor|verification\s+code|security\s+key|delete|remove|share\s+your\s+screen|read\s+your\s+files|access\s+your)\b|(?:财务|付款|支付|银行|发票|退款|账单|转账|提现|工资|薪资|税|密码|口令|令牌|凭据|密钥|登录|账号设置|权限|角色|管理员|验证码|双重验证|删除|移除|读取你的文件|共享你的屏幕)/i;
  const TASK_DELIVERY_FILE_RE = /(?:^|[\s"'(\[（])([^\s"'()\[\]（）]+\.(?:mp4|mov|webm|mkv|m4v|zip))(?=$|[\s"'.,;:!?）)\]])/i;
  const TASK_EXPIRY_RE = /(?:Expires?\s*[:：]?\s*(?:In|in)?|Expiration)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(hrs?|hours?|h|mins?|minutes?|days?|d|小时|分钟|天)/i;
  const taskReviewHandled = new WeakSet();
  const taskUploadApproved = new WeakSet();
  const taskUploadAllowClicked = new WeakSet();

  // The two-stage "A task needs review" delivery flow is owned by the
  // independent task-approval preload. The legacy global Allow clicker must
  // never click an Allow button inside that region, including cards that do
  // not match an authorized task rule.
  function isTaskReviewRegion(el) {
    let node = el;
    for (let depth = 0; depth < 8 && node && node !== document.body && node !== document.documentElement; depth += 1, node = node.parentElement) {
      const text = String(node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 5000) continue;
      if (/A\s+task\s+needs\s+(?:your\s+)?review|Needs\s+review/i.test(text)) return true;
      if (/(?:scheduled\s+task|计划任务|定时任务)/i.test(text)
        && /(?:upload\s+this\s+file|上传(?:此|这个|该)?文件)/i.test(text)
        && /(?:public\s+link|公开链接)/i.test(text)) return true;
      if (/Allow\s+.+?\s+to\s+upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link/i.test(text)) return true;
      if (/允许\s*.+?\s*上传(?:此|这个|该)?文件.*(?:创建|生成).*公开链接/.test(text)) return true;
      if (/(?:有)?任务(?:需要|待)(?:你|您)?(?:审核|审阅|复核|审查)/.test(text)) return true;
    }
    return false;
  }

  function isVisible(el) {
    try {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return false;
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
      return true;
    } catch {
      return false;
    }
  }

  function matchesAllow(text) {
    if (!text || DENY_PATTERN.test(text)) return false;
    return ALLOW_PATTERNS.some((re) => re.test(text));
  }

  function findApproveButton() {
    let nodes;
    try {
      nodes = document.querySelectorAll('button, [role="button"]');
    } catch {
      return null;
    }
    for (const el of nodes) {
      if (!(el instanceof HTMLElement)) continue;
      if (!isVisible(el)) continue;
      if (isTaskReviewRegion(el)) continue;
      const raw = `${el.getAttribute('aria-label') || ''}\n${el.innerText || ''}`;
      const lines = raw.split(/\r?\n/).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
      for (const line of lines) {
        if (matchesAllow(line)) return el;
      }
    }
    return null;
  }

  function taskCardText(el) {
    return String(el?.innerText || el?.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function taskCardExpiryHours(text) {
    const match = TASK_EXPIRY_RE.exec(text);
    if (!match) return null;
    const value = Number(match[1]);
    const unit = String(match[2]).toLowerCase();
    if (!Number.isFinite(value)) return null;
    if (/^(?:h|hr|hrs|hour|hours|小时)$/.test(unit)) return value;
    if (/^(?:min|mins|minute|minutes|分钟)$/.test(unit)) return value / 60;
    if (/^(?:d|day|days|天)$/.test(unit)) return value * 24;
    return null;
  }

  function findTaskReviewTrigger() {
    let nodes;
    try {
      nodes = document.querySelectorAll('button, [role="button"]');
    } catch {
      return null;
    }
    for (const el of nodes) {
      if (!(el instanceof HTMLElement) || !isVisible(el)) continue;
      const label = String(el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      if (!TASK_REVIEW_LABEL_RE.test(label) || taskReviewHandled.has(el)) continue;
      let node = el;
      for (let depth = 0; depth < 6 && node && node !== document.body && node !== document.documentElement; depth += 1, node = node.parentElement) {
        const text = taskCardText(node);
        if (!text || text.length > 1600) continue;
        if (/A\s+task\s+needs\s+(?:your\s+)?review|Needs\s+review/i.test(text)
          || /(?:有)?任务(?:需要|待)(?:你|您)?(?:审核|审阅|复核|审查)/.test(text)) {
          taskReviewHandled.add(el);
          return el;
        }
      }
    }
    return null;
  }

  function findTaskUploadCard() {
    let nodes;
    try {
      nodes = document.querySelectorAll('button, [role="button"]');
    } catch {
      return null;
    }
    for (const allowButton of nodes) {
      if (!(allowButton instanceof HTMLElement) || !isVisible(allowButton)) continue;
      const allowLabel = String(allowButton.innerText || allowButton.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      if (!matchesAllow(allowLabel) || taskUploadAllowClicked.has(allowButton)) continue;
      let node = allowButton.parentElement;
      for (let depth = 0; depth < 12 && node && node !== document.body && node !== document.documentElement; depth += 1, node = node.parentElement) {
        const text = taskCardText(node);
        if (!text || text.length > 7000) continue;
        if (!TASK_UPLOAD_QUESTION_RE.test(text) && !TASK_UPLOAD_QUESTION_ZH_RE.test(text)) continue;
        if (taskUploadApproved.has(node)) continue;
        const clickables = [...node.querySelectorAll('button, [role="button"]')].filter((el) => el instanceof HTMLElement && isVisible(el));
        const allowButtons = clickables.filter((el) => {
          const label = String(el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
          return matchesAllow(label);
        });
        const denyButtons = clickables.filter((el) => {
          const label = String(el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
          return DENY_PATTERN.test(label);
        });
        if (allowButtons.length !== 1 || denyButtons.length !== 1) continue;
        if (!TASK_PUBLIC_VISIBILITY_RE.test(text) || TASK_RESTRICTED_VISIBILITY_RE.test(text)) continue;
        if (TASK_SENSITIVE_RE.test(text)) continue;
        if (!TASK_DELIVERY_FILE_RE.test(text)) continue;
        const hours = taskCardExpiryHours(text);
        if (!(Number.isFinite(hours) && hours > 0 && hours <= 48)) continue;
        return { card: node, allowButton };
      }
    }
    return null;
  }

  function tick() {
    if (!wanted || !PAGE_SCAN_ENABLED) return;
    if (process.argv.includes('--muse-readonly-observer') || process.argv.includes('--muse-hidden-background')) return;
    const now = Date.now();
    if (now - lastClickAt < 1200) return;
    if (!document.body) return;
    const button = findApproveButton();
    if (button) {
      lastClickAt = now;
      try {
        button.click();
      } catch { /* ignore */ }
      return;
    }
    // Hidden background windows have taskApproval disabled. For those windows
    // only, open the two-stage review card and approve narrow, non-sensitive
    // public-link file deliveries (video/archive, <=48h). Visible windows keep
    // the stricter per-task ZIP rules in preload-task-approval.cjs.
    if (!process.argv.includes('--muse-task-approval=0')) return;
    const trigger = findTaskReviewTrigger();
    if (trigger) {
      lastClickAt = now;
      try { trigger.click(); } catch { /* ignore */ }
      return;
    }
    const upload = findTaskUploadCard();
    if (!upload) return;
    lastClickAt = now;
    taskUploadApproved.add(upload.card);
    taskUploadAllowClicked.add(upload.allowButton);
    try {
      upload.card.setAttribute('data-muse-task-upload-auto-approved', '1');
      upload.allowButton.click();
    } catch { /* ignore */ }
  }

  function setAutoApprove(enabled) {
    wanted = enabled === true;
    if (wanted) {
      if (!timer) timer = setInterval(tick, 800);
      if (observer) {
        try { observer.disconnect(); } catch { /* ignore */ }
      }
      try {
        observer = new MutationObserver(() => tick());
        observer.observe(document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['disabled', 'aria-disabled', 'hidden', 'style', 'class'],
        });
      } catch { /* ignore */ }
      tick();
    } else {
      if (timer) { clearInterval(timer); timer = null; }
      if (observer) {
        try { observer.disconnect(); } catch { /* ignore */ }
        observer = null;
      }
    }
  }

  try {
    ipcRenderer.on('muse:auto-approve', (_event, enabled) => {
      try { setAutoApprove(enabled === true); } catch { /* ignore */ }
    });
  } catch { /* ignore */ }

  if (wanted) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => { try { setAutoApprove(true); } catch { /* ignore */ } }, { once: true });
    } else {
      try { setAutoApprove(true); } catch { /* ignore */ }
    }
  }
})();

// ---- pending prompt / choice reporting + choosing from campus UI ----------
// Reports visible approval prompts (Allow once / Deny …) and Muse multiple-
// choice option buttons (dashed-border stacked buttons in the chat thread) to
// the desktop main process so the campus UI can list them per account and
// send the user's chosen option back by clicking the matching button here.
(() => {
  if (!PAGE_SCAN_ENABLED) return;

  const CLICKABLE = 'button, [role="button"], [role="option"], [role="radio"], [tabindex="0"]';
  const ALLOW_PATTERNS = [
    /^allow once$/i,
    /^allow$/i,
    /^approve$/i,
    /^approve once$/i,
    /^always allow\b/i,
    /^allow always\b/i,
    /^allow for this\b/i,
    /^允许(一次|本次)?$/,
    /^始终允许/,
    /^批准(一次)?$/,
    /^同意$/,
  ];
  const DENY_PATTERN = /deny|reject|decline|cancel|never|block|拒绝|取消|不允许|不批准|禁止/i;
  let lastElements = { prompts: [], elements: [] };
  let lastPayload = null;
  let reportTimer = null;
  let scanInterval = null;
  let observer = null;

  function hashText(text) {
    let hash = 2166136261;
    const value = String(text || '');
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  }

  function isVisible(el) {
    try {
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

  function isAutoApprovedTaskCard(el) {
    try {
      return Boolean(el.closest('[data-muse-task-approval="auto-approved"]'));
    } catch {
      return false;
    }
  }

  function labelOf(el) {
    const text = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 400);
    return String(el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  }

  function isDashed(el) {
    try {
      const style = window.getComputedStyle(el);
      return [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle]
        .some((value) => value === 'dashed');
    } catch {
      return false;
    }
  }

  function contextBefore(el) {
    try {
      const card = el.closest?.('[data-muse-task-approval="pending"]');
      if (card) {
        const task = String(card.getAttribute('data-muse-task-approval-task') || '').replace(/\s+/g, ' ').trim();
        if (task) return `任务交付待核对：${task}`.slice(0, 220);
      }
    } catch { /* ignore */ }
    let node = el;
    for (let depth = 0; depth < 4 && node; depth += 1) {
      let sibling = node.previousElementSibling;
      let steps = 0;
      while (sibling && steps < 3) {
        const text = String(sibling.innerText || '').replace(/\s+/g, ' ').trim();
        if (text.length >= 6) return text.slice(0, 220);
        sibling = sibling.previousElementSibling;
        steps += 1;
      }
      node = node.parentElement;
    }
    return '';
  }

  function collectPrompts() {
    const prompts = [];
    const elements = [];
    let clickables = [];
    try {
      clickables = [...document.querySelectorAll(CLICKABLE)]
        .filter((el) => el instanceof HTMLElement && isVisible(el) && !isAutoApprovedTaskCard(el));
    } catch {
      return { prompts: [], elements: [] };
    }

    // Approval button groups (same parent row): Allow once / Deny ...
    const approvals = new Map();
    for (const el of clickables) {
      const label = labelOf(el);
      if (!label) continue;
      const allow = ALLOW_PATTERNS.some((re) => re.test(label)) && !DENY_PATTERN.test(label);
      const deny = DENY_PATTERN.test(label);
      if (!allow && !deny) continue;
      const parent = el.parentElement;
      if (!parent) continue;
      let group = approvals.get(parent);
      if (!group) {
        group = { buttons: [], hasAllow: false };
        approvals.set(parent, group);
      }
      if (group.buttons.some((item) => item.el === el)) continue;
      group.buttons.push({ el, label: label.slice(0, 120) });
      if (allow) group.hasAllow = true;
    }
    for (const [parent, group] of approvals) {
      if (!group.hasAllow || group.buttons.length > 8) continue;
      const labels = group.buttons.map((item) => item.label);
      const context = contextBefore(parent);
      const id = 'a' + hashText(`approval|${labels.join('|')}|${context}`);
      prompts.push({ id, type: 'approval', title: context || '等待你授权', options: labels.map((label) => ({ label })) });
      elements.push({ id, els: group.buttons.map((item) => item.el) });
    }

    // Multiple-choice options: visible dashed-border buttons stacked under the
    // same parent (the chat's ask-user question chips).
    const choices = new Map();
    for (const el of clickables) {
      if (!isDashed(el)) continue;
      const label = labelOf(el);
      if (!label || label.length > 400) continue;
      if (ALLOW_PATTERNS.some((re) => re.test(label)) && !DENY_PATTERN.test(label)) continue;
      const parent = el.parentElement;
      if (!parent) continue;
      let group = choices.get(parent);
      if (!group) {
        group = [];
        choices.set(parent, group);
      }
      if (group.some((item) => item.el === el)) continue;
      group.push({ el, label });
    }
    for (const [parent, group] of choices) {
      if (group.length < 2 || group.length > 10) continue;
      const labels = group.map((item) => item.label);
      const context = contextBefore(parent);
      const id = 'c' + hashText(`choice|${labels.join('|')}|${context}`);
      prompts.push({ id, type: 'choice', title: context || 'Muse 在等你选择选项', options: labels.map((label) => ({ label })) });
      elements.push({ id, els: group.map((item) => item.el) });
    }

    // Dedupe identical ids (same text group rendered twice): suffix by index.
    const seen = new Map();
    const finalPrompts = [];
    const finalElements = [];
    prompts.forEach((prompt, index) => {
      const count = seen.get(prompt.id) || 0;
      seen.set(prompt.id, count + 1);
      const id = count === 0 ? prompt.id : `${prompt.id}${count}`;
      finalPrompts.push({ ...prompt, id });
      finalElements.push({ ...elements[index], id });
    });
    return { prompts: finalPrompts.slice(0, 12), elements: finalElements.slice(0, 12) };
  }

  function scanAndReport() {
    let result;
    try {
      result = collectPrompts();
    } catch {
      result = { prompts: [], elements: [] };
    }
    lastElements = result;
    const payload = JSON.stringify(result.prompts);
    if (payload === lastPayload) return;
    lastPayload = payload;
    try {
      ipcRenderer.send('muse:prompts-state', { prompts: result.prompts });
    } catch { /* ignore */ }
  }

  function scheduleReport(delay = 180) {
    if (reportTimer) return;
    reportTimer = setTimeout(() => {
      reportTimer = null;
      scanAndReport();
    }, delay);
  }

  function choosePrompt(promptId, optionIndex) {
    const id = String(promptId || '');
    const index = Number(optionIndex);
    if (!id || !Number.isInteger(index) || index < 0) return { ok: false, error: '无效的选项。' };
    let entry = lastElements.elements.find((item) => item.id === id);
    if (!entry) {
      try {
        const fresh = collectPrompts();
        lastElements = fresh;
        entry = fresh.elements.find((item) => item.id === id);
      } catch { /* ignore */ }
    }
    if (!entry) return { ok: false, error: '这个选择已经不在页面上了，请刷新后重试。' };
    const target = entry.els[index];
    if (!target || !target.isConnected) return { ok: false, error: '选项按钮已失效，请刷新后重试。' };
    try {
      target.click();
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
    scheduleReport(120);
    setTimeout(scanAndReport, 700);
    return { ok: true };
  }

  try {
    contextBridge.exposeInMainWorld('__museCampusPromptBridge', {
      choose: (promptId, optionIndex) => choosePrompt(promptId, optionIndex),
      list: () => lastElements.prompts,
    });
  } catch { /* ignore */ }

  function startScanning() {
    if (scanInterval) return;
    scanInterval = setInterval(scanAndReport, 1500);
    try {
      observer = new MutationObserver(() => scheduleReport());
      const target = document.documentElement || document;
      observer.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'hidden', 'style', 'class'] });
    } catch { /* ignore */ }
    scanAndReport();
  }

  try {
    window.addEventListener('pagehide', () => {
      try { ipcRenderer.send('muse:prompts-state', { prompts: [] }); } catch { /* ignore */ }
    });
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startScanning, { once: true });
    } else {
      startScanning();
    }
  } catch { /* ignore */ }
})();

// ---- read-only assistant message bridge (user-triggered sync) --------------
// Only reads the latest visible assistant message from the already-authorized
// account page DOM. It never calls a private API, reads cookies/credentials,
// clicks, sends, enables auto-approve or changes the account environment. The main
// process invokes readLatest() only from the trusted local campus page after
// validating that page origin and the account UUID.
(() => {
  if (!PAGE_SCAN_ENABLED) return;
  const ACCOUNT_ARG = '--muse-account-id=';
  const ACCOUNT_ID = String(process.argv.find((arg) => typeof arg === 'string' && arg.startsWith(ACCOUNT_ARG)) || '')
    .slice(ACCOUNT_ARG.length)
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ACCOUNT_ID)) return;

  // Selectors carried over from the legacy Muse site adapter (visible DOM
  // only; no private endpoints). A local mock page may use the same attributes.
  const ASSISTANT_SELECTORS = [
    '[data-message-author-role="assistant"]',
    '[data-testid*="assistant" i]',
  ];
  const TRANSIENT_STATUS_WORDS = [
    '正在预热', '预热中', '空闲中', '已连接', '连接中', '正在连接', '仍在发送中', '发送中',
    '努力工作中', '工作中', '努力思考中', '检索中', '正在检索', '正在回复', '回复中',
    '正在分析', '分析中', '正在查询', '查询中', '正在处理', '处理中', '正在生成', '生成中',
    '正在准备', '准备中', '搜索中', '正在搜索', '正在搜索网页', '正在联网搜索',
    'Researching channels', 'Researching', 'Searching', '加载中', '待命中',
  ];
  const TRANSIENT_SET = new Set(TRANSIENT_STATUS_WORDS.map((word) => word.toLowerCase()));

  function elementVisible(el) {
    try {
      if (!(el instanceof HTMLElement)) return false;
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

  function plainText(value) {
    return String(value ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u0000/g, '')
      .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .trim();
  }

  function isTransientOnly(text) {
    const value = plainText(text).toLowerCase();
    if (!value) return true;
    if (TRANSIENT_SET.has(value)) return true;
    const lines = value.split(/\n+/).map((line) => line.trim()).filter(Boolean);
    return lines.length > 0 && lines.every((line) => TRANSIENT_SET.has(line));
  }

  function messageTimestamp(el) {
    const nodes = [el, ...el.querySelectorAll('[datetime], [data-timestamp], [data-message-at], time')];
    for (const node of nodes) {
      const raw = node.getAttribute?.('datetime')
        || node.getAttribute?.('data-timestamp')
        || node.getAttribute?.('data-message-at')
        || '';
      if (!raw) continue;
      const trimmed = String(raw).trim();
      let ms = NaN;
      if (/^\d{10,13}$/.test(trimmed)) ms = Number(trimmed) > 1e12 ? Number(trimmed) : Number(trimmed) * 1000;
      else ms = Date.parse(trimmed);
      if (Number.isFinite(ms) && ms > 0) return Math.floor(ms);
    }
    return null;
  }

  function visibleLoginPrompt() {
    try {
      if (/^\/(login|signin|sign-in)(\/|$)/i.test(String(window.location.pathname || ''))) return true;
    } catch { /* ignore */ }
    try {
      const password = document.querySelector('input[type="password"]');
      if (password && elementVisible(password)) return true;
    } catch { /* ignore */ }
    try {
      const candidates = document.querySelectorAll('a, button, [role="button"], [role="link"]');
      for (const el of candidates) {
        if (!elementVisible(el)) continue;
        const label = `${el.getAttribute('aria-label') || ''} ${el.innerText || el.textContent || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        if (/^(log\s*in|login|sign\s*in|signin|登录|登入)$/i.test(label)) return true;
      }
    } catch { /* ignore */ }
    return false;
  }

  function collectLatestAssistantMessage() {
    const seen = new Set();
    let latest = null;
    for (const selector of ASSISTANT_SELECTORS) {
      let nodes = [];
      try { nodes = [...document.querySelectorAll(selector)]; } catch { nodes = []; }
      for (const el of nodes) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (!elementVisible(el)) continue;
        const text = plainText(el.innerText || el.textContent || '');
        if (!text || isTransientOnly(text)) continue;
        latest = { el, text };
      }
    }
    return latest;
  }

  function readLatestAssistantMessage() {
    try {
      const found = collectLatestAssistantMessage();
      if (found) {
        return {
          ok: true,
          status: 'ready',
          text: found.text,
          messageAt: messageTimestamp(found.el),
          source: 'cloud-assistant',
          syncedAt: Date.now(),
        };
      }
      if (visibleLoginPrompt()) {
        return { ok: true, status: 'login_required', reason: 'login_page' };
      }
      return { ok: true, status: 'no_message', reason: 'no_visible_assistant_message' };
    } catch {
      return { ok: false, reason: 'read_failed' };
    }
  }

  try {
    contextBridge.exposeInMainWorld('__museCampusAssistantBridge', Object.freeze({
      readonly: true,
      readLatest: () => readLatestAssistantMessage(),
    }));
  } catch { /* ignore */ }
})();
