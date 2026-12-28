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
const { webFrame, ipcRenderer } = require('electron');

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
      const raw = `${el.getAttribute('aria-label') || ''}\n${el.innerText || ''}`;
      const lines = raw.split(/\r?\n/).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
      for (const line of lines) {
        if (matchesAllow(line)) return el;
      }
    }
    return null;
  }

  function tick() {
    if (!wanted) return;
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
