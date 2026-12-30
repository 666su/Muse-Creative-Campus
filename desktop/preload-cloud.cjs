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
  const TASK_UPLOAD_QUESTION_RE = /Allow\s+.+?\s+to\s+upload\s+this\s+file\s+and\s+create\s+a\s+public\s+link/i;
  const TASK_UPLOAD_QUESTION_ZH_RE = /允许\s*.+?\s*上传(?:此|这个|该)?文件.*(?:创建|生成).*公开链接/;

  // The two-stage "A task needs review" delivery flow is owned by the
  // independent task-approval preload. The legacy global Allow clicker must
  // never click an Allow button inside that region, including cards that do
  // not match an authorized task rule. The upload-question checks cover cards
  // whose review heading is absent or rendered outside the ancestor scan.
  function isTaskReviewRegion(el) {
    let node = el;
    for (let depth = 0; depth < 8 && node && node !== document.body && node !== document.documentElement; depth += 1, node = node.parentElement) {
      const text = String(node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 5000) continue;
      if (/A\s+task\s+needs\s+(?:your\s+)?review|Needs\s+review/i.test(text)) return true;
      if (/(?:scheduled\s+task|计划任务|定时任务)/i.test(text)
        && /(?:upload\s+this\s+file|上传(?:此|这个|该)?文件)/i.test(text)
        && /(?:public\s+link|公开链接)/i.test(text)) return true;
      if (TASK_UPLOAD_QUESTION_RE.test(text) || TASK_UPLOAD_QUESTION_ZH_RE.test(text)) return true;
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

  function tick() {
    if (!wanted || !PAGE_SCAN_ENABLED) return;
    if (process.argv.includes('--muse-readonly-observer') || process.argv.includes('--muse-hidden-background')) return;
    const now = Date.now();
    if (now - lastClickAt < 1200) return;
    if (!document.body) return;
    const button = findApproveButton();
    if (!button) return;
    lastClickAt = now;
    try {
      button.click();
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
  const PAGE_ID = (() => {
    try {
      if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return `p-${globalThis.crypto.randomUUID()}`;
      }
    } catch { /* ignore */ }
    return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  })();
  const REPORT_HEARTBEAT_MS = 5000;
  const ANSWERED_ATTR_STATE_RE = /^(?:selected|checked|answered|submitted|completed|done|confirmed)$/i;
  const domPromptTokens = new WeakMap();
  let domPromptTokenSeq = 0;
  let lastElements = { prompts: [], elements: [] };
  let lastPayload = null;
  let lastSentAt = 0;
  let scanSeq = 0;
  let reportTimer = null;
  let reportForce = false;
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

  // "Rendered" deliberately includes disabled controls. A disabled, grey,
  // historical option is not an active choice, but it may still be the same
  // item that carries an explicit selected/completed marker. Never remove all
  // disabled buttons globally; only use their own semantic state as evidence.
  function isRendered(el) {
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

  function isActiveClickable(el) {
    if (!isRendered(el)) return false;
    try {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      if (window.getComputedStyle(el).pointerEvents === 'none') return false;
    } catch {
      return false;
    }
    return true;
  }

  function isVisible(el) {
    return isActiveClickable(el);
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
    if (text) return text.slice(0, 1000);
    return String(el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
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

  function explicitOptionState(el) {
    try {
      for (const attr of ['data-answered', 'data-submitted', 'data-completed']) {
        if (String(el.getAttribute(attr) || '').toLowerCase() === 'true') return { state: 'completed', terminal: true };
      }
      for (const attr of ['data-state', 'data-status', 'data-answer-state']) {
        const value = String(el.getAttribute(attr) || '').trim();
        if (!ANSWERED_ATTR_STATE_RE.test(value)) continue;
        return {
          state: /^(?:completed|done|confirmed|submitted|answered)$/i.test(value) ? 'completed' : 'selected',
          terminal: /^(?:completed|done|confirmed|submitted|answered)$/i.test(value),
        };
      }
      for (const attr of ['aria-checked', 'aria-selected', 'aria-pressed']) {
        if (String(el.getAttribute(attr) || '').toLowerCase() === 'true') return { state: 'selected', terminal: false };
      }
      for (const attr of ['data-selected', 'data-checked']) {
        if (String(el.getAttribute(attr) || '').toLowerCase() === 'true') return { state: 'selected', terminal: false };
      }
    } catch { /* ignore */ }
    return null;
  }

  function isSinglePromptScope(scope, ownParent) {
    try {
      if (!scope || !ownParent) return false;
      const parents = new Set();
      for (const el of scope.querySelectorAll(CLICKABLE)) {
        if (!(el instanceof HTMLElement) || !isRendered(el) || !isDashed(el) || !el.parentElement) continue;
        parents.add(el.parentElement);
      }
      return parents.size === 1 && parents.has(ownParent);
    } catch {
      return false;
    }
  }

  function containerHasTerminalState(parent) {
    const terminalRe = /^(?:submitted|answered|completed|done|confirmed)$/i;
    const attrs = ['data-state', 'data-status', 'data-prompt-state', 'data-answer-state'];
    const nodes = [parent, parent?.parentElement].filter(Boolean);
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      if (!node || node === document.body) continue;
      // A shared conversation/main container's completed state must never speak
      // for this card. Only this group row or a nearby container holding this
      // one choice group is eligible.
      if (index > 0 && !isSinglePromptScope(node, parent)) continue;
      try {
        for (const attr of attrs) {
          if (terminalRe.test(String(node.getAttribute(attr) || '').trim())) return true;
        }
      } catch { /* ignore */ }
    }
    return false;
  }

  function completionStateOf(parent, group) {
    const selected = [];
    let optionTerminal = false;
    for (let index = 0; index < group.length; index += 1) {
      const state = explicitOptionState(group[index].el);
      if (!state) continue;
      selected.push({ index, state: state.state });
      if (state.terminal) optionTerminal = true;
    }
    if (selected.length > 1) return { ambiguous: true };
    if (selected.length !== 1) return null;
    // aria-pressed / aria-checked alone can be a temporary selection waiting for
    // a manual submit. Keep the card pending while any option is still operable.
    if (!group.every((item) => !isActiveClickable(item.el))) return null;
    // Completion also needs an independent terminal marker on the chosen option
    // or on this card (never merely a shared ancestor's historical state).
    if (!optionTerminal && !containerHasTerminalState(parent)) return null;
    return { index: selected[0].index, state: 'completed' };
  }

  function contextBefore(el) {
    try {
      const card = el.closest?.('[data-muse-task-approval="pending"]');
      if (card) {
        const task = String(card.getAttribute('data-muse-task-approval-task') || '').replace(/\s+/g, ' ').trim();
        if (task) return `任务交付待核对：${task}`.slice(0, 2000);
      }
    } catch { /* ignore */ }
    let node = el;
    for (let depth = 0; depth < 4 && node; depth += 1) {
      let sibling = node.previousElementSibling;
      let steps = 0;
      while (sibling && steps < 3) {
        const text = String(sibling.innerText || '').replace(/\s+/g, ' ').trim();
        if (text.length >= 6) return text.slice(0, 2000);
        sibling = sibling.previousElementSibling;
        steps += 1;
      }
      node = node.parentElement;
    }
    return '';
  }

  function promptItemIdentity(el) {
    // No verified source-site stable card identity is available yet. Scope the
    // identity to this DOM group in this page lifecycle; never borrow a shared
    // ancestor id and never confirm across page instances.
    let token = domPromptTokens.get(el);
    if (!token) {
      domPromptTokenSeq += 1;
      token = String(domPromptTokenSeq);
      domPromptTokens.set(el, token);
    }
    return { key: `dom:${PAGE_ID}:${token}`, kind: 'page' };
  }

  function collectPrompts() {
    const prompts = [];
    const elements = [];
    const confirmations = [];
    const records = [];
    let activeClickables = [];
    let renderedClickables = [];
    try {
      const all = [...document.querySelectorAll(CLICKABLE)]
        .filter((el) => el instanceof HTMLElement && !isAutoApprovedTaskCard(el));
      renderedClickables = all.filter((el) => isRendered(el));
      activeClickables = renderedClickables.filter((el) => isActiveClickable(el));
    } catch {
      return { prompts: [], elements: [], confirmations: [] };
    }

    // Approval button groups (same parent row): Allow once / Deny ...
    const approvals = new Map();
    for (const el of activeClickables) {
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
      const identity = promptItemIdentity(parent);
      const id = 'a' + hashText(`approval|${identity.key}|${labels.join('|')}|${context}`);
      records.push({
        prompt: {
          id,
          type: 'approval',
          title: context || '等待你授权',
          options: labels.map((label) => ({ label, available: true })),
          identity: identity.kind,
        },
        els: group.buttons.map((item) => item.el),
        confirmation: null,
      });
    }

    // Multiple-choice options: visible dashed-border buttons stacked under the
    // same parent (the chat's ask-user question chips).
    const choices = new Map();
    for (const el of renderedClickables) {
      if (!isDashed(el)) continue;
      const label = labelOf(el);
      if (!label || label.length > 1000) continue;
      if (ALLOW_PATTERNS.some((re) => re.test(label)) && !DENY_PATTERN.test(label)) continue;
      const parent = el.parentElement;
      if (!parent) continue;
      let group = choices.get(parent);
      if (!group) {
        group = [];
        choices.set(parent, group);
      }
      if (group.some((item) => item.el === el)) continue;
      group.push({ el, label, active: isActiveClickable(el) });
    }
    for (const [parent, group] of choices) {
      if (group.length < 1 || group.length > 10) continue;
      const labels = group.map((item) => item.label);
      const context = contextBefore(parent);
      const identity = promptItemIdentity(parent);
      const id = 'c' + hashText(`choice|${identity.key}|${labels.join('|')}|${context}`);
      const completion = completionStateOf(parent, group);
      if (completion && !completion.ambiguous) {
        const selected = group[completion.index];
        records.push({
          prompt: null,
          els: [],
          confirmation: {
            promptId: id,
            state: completion.state,
            optionIndex: completion.index,
            optionLabel: selected.label,
          },
        });
        continue;
      }
      if (completion && completion.ambiguous) continue;
      const activeGroup = group.filter((item) => item.active);
      if (activeGroup.length < 1) continue;
      const prompt = {
        id,
        type: 'choice',
        title: context || 'Muse 在等你选择选项',
        options: group.map((item) => ({ label: item.label, available: item.active })),
        identity: identity.kind,
      };
      records.push({
        prompt,
        // Keep one element slot per option label. Disabled/unavailable options
        // stay at their original index instead of shifting later indices left.
        els: group.map((item) => (item.active ? item.el : null)),
        confirmation: null,
      });
    }

    // Dedupe identical ids (same text group rendered twice): suffix by index.
    const seen = new Map();
    const finalPrompts = [];
    const finalElements = [];
    for (const record of records) {
      const originalId = record.prompt ? record.prompt.id : record.confirmation.promptId;
      const count = seen.get(originalId) || 0;
      seen.set(originalId, count + 1);
      const id = count === 0 ? originalId : `${originalId}${count}`;
      if (record.prompt) {
        finalPrompts.push({ ...record.prompt, id });
        finalElements.push({ id, els: record.els });
      } else if (record.confirmation) {
        confirmations.push({ ...record.confirmation, promptId: id });
      }
    }
    return {
      prompts: finalPrompts.slice(0, 12),
      elements: finalElements.slice(0, 12),
      confirmations: confirmations.slice(0, 24),
    };
  }

  function scanAndReport(force = false) {
    let result;
    try {
      result = collectPrompts();
    } catch {
      result = { prompts: [], elements: [], confirmations: [] };
    }
    lastElements = result;
    const capturedAt = Date.now();
    const payload = JSON.stringify({ prompts: result.prompts, confirmations: result.confirmations });
    if (!force && payload === lastPayload && capturedAt - lastSentAt < REPORT_HEARTBEAT_MS) {
      return null;
    }
    lastPayload = payload;
    lastSentAt = capturedAt;
    scanSeq += 1;
    const snapshot = {
      pageId: PAGE_ID,
      seq: scanSeq,
      capturedAt,
      pageActive: true,
      prompts: result.prompts,
      confirmations: result.confirmations,
    };
    try {
      ipcRenderer.send('muse:prompts-state', snapshot);
    } catch { /* ignore */ }
    return snapshot;
  }

  function scheduleReport(delay = 180, force = false) {
    reportForce = reportForce || force;
    if (reportTimer) return;
    reportTimer = setTimeout(() => {
      reportTimer = null;
      const shouldForce = reportForce;
      reportForce = false;
      scanAndReport(shouldForce);
    }, delay);
  }

  function choosePrompt(promptId, optionIndex, expectedLabel) {
    const id = String(promptId || '');
    const index = Number(optionIndex);
    if (!id || !Number.isInteger(index) || index < 0) return { ok: false, error: '无效的选项。' };
    const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
    const expected = norm(expectedLabel);
    const fail = (message) => {
      scheduleReport(0);
      return { ok: false, error: message };
    };
    // Always collect the current DOM; lastElements is only a cache for the
    // scanner. A navigation, re-render or second approval card must never make
    // an old cached element or option index get clicked.
    let fresh;
    try {
      fresh = collectPrompts();
    } catch {
      fresh = { prompts: [], elements: [], confirmations: [] };
    }
    lastElements = fresh;
    const prompt = fresh.prompts.find((item) => item.id === id);
    const entry = fresh.elements.find((item) => item.id === id);
    const option = prompt?.options?.[index];
    const target = entry?.els?.[index];
    if (!prompt || !entry || !option) {
      return fail('这个选择已经不在页面上了，请刷新后重试。');
    }
    if (!target || option.available === false) {
      return fail('这个选项当前在页面上不可用，请使用其他可用选项或到原窗口核对。');
    }
    const optionLabel = norm(option.label);
    if (!optionLabel || (expected && expected !== optionLabel)) {
      return fail('选项内容已变化，请使用最新消息或刷新后重试。');
    }
    let targetLabel = '';
    try { targetLabel = norm(labelOf(target)); } catch { targetLabel = ''; }
    if (targetLabel !== optionLabel) {
      return fail('选项内容已变化，请使用最新消息或刷新后重试。');
    }
    let clickable = false;
    try {
      clickable = target instanceof HTMLElement
        && target.isConnected
        && target.matches(CLICKABLE)
        && !target.disabled
        && target.getAttribute('aria-disabled') !== 'true'
        && isVisible(target)
        && window.getComputedStyle(target).pointerEvents !== 'none';
    } catch {
      clickable = false;
    }
    if (!clickable) return fail('选项按钮已失效，请刷新后重试。');
    try {
      target.click();
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) };
    }
    scheduleReport(0, true);
    setTimeout(() => scanAndReport(true), 700);
    // This only records the DOM click. Muse business completion is confirmed
    // later when the pending item disappears from the page.
    return {
      ok: true,
      clicked: true,
      pendingConfirmation: true,
      promptId: id,
      optionIndex: index,
      label: optionLabel,
      observedSeq: scanSeq,
    };
  }

  try {
    contextBridge.exposeInMainWorld('__museCampusPromptBridge', {
      choose: (promptId, optionIndex, expectedLabel) => choosePrompt(promptId, optionIndex, expectedLabel),
      list: () => lastElements.prompts,
      rescan: () => scanAndReport(true),
    });
  } catch { /* ignore */ }

  function startScanning() {
    if (scanInterval) return;
    scanInterval = setInterval(scanAndReport, 1500);
    try {
      observer = new MutationObserver(() => scheduleReport());
      const target = document.documentElement || document;
      observer.observe(target, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: [
          'disabled', 'aria-disabled', 'aria-checked', 'aria-selected', 'aria-pressed',
          'hidden', 'style', 'class', 'data-state', 'data-status', 'data-prompt-state',
          'data-answer-state', 'data-selected', 'data-checked', 'data-answered', 'data-submitted', 'data-completed',
        ],
      });
    } catch { /* ignore */ }
    scanAndReport();
  }

  try {
    let reportedInactive = false;
    const reportInactive = () => {
      if (reportedInactive) return;
      reportedInactive = true;
      scanSeq += 1;
      try {
        ipcRenderer.send('muse:prompts-state', {
          pageId: PAGE_ID,
          seq: scanSeq,
          capturedAt: Date.now(),
          pageActive: false,
          prompts: [],
          confirmations: [],
        });
      } catch { /* ignore */ }
    };
    window.addEventListener('pagehide', reportInactive);
    window.addEventListener('beforeunload', reportInactive);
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
