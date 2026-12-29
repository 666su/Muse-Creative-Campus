// Shared UI shell for the campus sub-pages (organization preview, meeting
// rooms, account station, prompts, 3D studio, ...).
//
// Loaded as a classic script in <head> BEFORE the page's own scripts so that:
//   - <html lang> / <html data-theme> are correct before first paint;
//   - window.CampusUi is available to page scripts (language + theme helpers);
//   - language / theme toggle buttons are mounted into any element carrying
//     `data-ui-prefs` (or a floating group is added if the page has none).
//
// Preferences follow the same priority as the overview page:
//   desktop preload > URL (?lang= / ?theme=) > localStorage > defaults.
// Desktop windows persist through `window.campusDesktop.setUiPrefs`; browser
// visitors get localStorage persistence plus URL overrides.
(function () {
  var STORAGE_KEY = 'campus-ui-prefs';
  var state = { language: 'zh-CN', theme: 'dark' };

  function normLang(value) {
    var raw = String(value == null ? '' : value).trim().toLowerCase();
    if (raw === 'en' || raw.indexOf('en-') === 0 || raw.indexOf('en_') === 0) return 'en';
    return 'zh-CN';
  }

  function normTheme(value) {
    var raw = String(value == null ? '' : value).trim().toLowerCase();
    return (raw === 'light' || raw === 'day') ? 'light' : 'dark';
  }

  function readStored() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
    } catch (e) {
      return {};
    }
  }

  function desktopApi() {
    try {
      if (window.campusDesktop && window.campusDesktop.isDesktop === true) return window.campusDesktop;
    } catch (e) { /* ignore */ }
    return null;
  }

  function desktopPrefs() {
    try {
      return (window.campusDesktop && window.campusDesktop.uiPrefs) || {};
    } catch (e) {
      return {};
    }
  }

  function resolvePrefs() {
    var params = new URLSearchParams(location.search || '');
    var stored = readStored();
    var desktop = desktopPrefs();
    var urlLang = params.get('lang') || params.get('language');
    var urlTheme = params.get('theme');
    var language = desktop.language
      ? normLang(desktop.language)
      : (urlLang ? normLang(urlLang) : normLang(stored.language));
    var theme = desktop.theme
      ? normTheme(desktop.theme)
      : (urlTheme ? normTheme(urlTheme) : normTheme(stored.theme));
    return { language: language, theme: theme };
  }

  state = resolvePrefs();

  function applyRoot() {
    try {
      var root = document.documentElement;
      root.lang = state.language;
      root.dataset.theme = state.theme;
      root.style.colorScheme = state.theme;
    } catch (e) { /* ignore */ }
  }
  applyRoot();

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ language: state.language, theme: state.theme }));
    } catch (e) { /* ignore */ }
    var api = desktopApi();
    if (api && typeof api.setUiPrefs === 'function') {
      try { void api.setUiPrefs({ language: state.language, theme: state.theme }); } catch (e) { /* ignore */ }
    }
  }

  function isEnglish() { return state.language === 'en'; }

  function t(zh, en) { return isEnglish() ? en : zh; }

  function themeLabel() {
    if (state.theme === 'light') return t('☾ 夜间', '☾ Dark');
    return t('☀ 日间', '☀ Light');
  }

  function langLabel() {
    return isEnglish() ? '中文' : 'EN';
  }

  var STYLE_ID = 'campus-ui-shell-style';
  function ensureStyle() {
    try {
      if (document.getElementById(STYLE_ID)) return;
      var style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = [
        '.campus-ui-prefs{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}',
        '.campus-ui-floating{position:fixed;right:12px;bottom:12px;z-index:2147483000;display:inline-flex;gap:6px;padding:4px;border-radius:12px;background:rgba(13,26,36,.72);border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(6px);box-shadow:0 6px 20px rgba(0,0,0,.28)}',
        'html[data-theme="light"] .campus-ui-floating{background:rgba(255,255,255,.86);border-color:#c3d3dc;box-shadow:0 6px 20px rgba(23,43,58,.16)}',
        '.campus-ui-pref-btn{font:inherit;font-size:12px;line-height:1.3;padding:4px 9px;border-radius:8px;cursor:pointer;border:1px solid #4d6e80;background:#1d3443;color:#dcebf1;white-space:nowrap}',
        '.campus-ui-pref-btn:hover{background:#2a4d61}',
        'html[data-theme="light"] .campus-ui-pref-btn{border-color:#a9c4d0;background:#f4f8fa;color:#1c303c}',
        'html[data-theme="light"] .campus-ui-pref-btn:hover{background:#e1edf3}',
      ].join('\n');
      (document.head || document.documentElement).appendChild(style);
    } catch (e) { /* ignore */ }
  }

  function updateToggles() {
    try {
      var langButtons = document.querySelectorAll('[data-campus-lang-toggle]');
      for (var i = 0; i < langButtons.length; i += 1) {
        var lb = langButtons[i];
        lb.textContent = langLabel();
        var lt = t('切换到英文界面', 'Switch to Chinese');
        lb.title = lt;
        lb.setAttribute('aria-label', lt);
      }
      var themeButtons = document.querySelectorAll('[data-campus-theme-toggle]');
      for (var j = 0; j < themeButtons.length; j += 1) {
        var tb = themeButtons[j];
        tb.textContent = themeLabel();
        var tt = state.theme === 'light'
          ? t('切换到夜间模式', 'Switch to dark mode')
          : t('切换到日间模式', 'Switch to light mode');
        tb.title = tt;
        tb.setAttribute('aria-label', tt);
      }
    } catch (e) { /* ignore */ }
  }

  function makeButton(kind, label) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'campus-ui-pref-btn';
    button.setAttribute(kind === 'lang' ? 'data-campus-lang-toggle' : 'data-campus-theme-toggle', '');
    button.textContent = label;
    return button;
  }

  var togglesMounted = false;
  function mountToggles() {
    if (togglesMounted) { updateToggles(); return; }
    togglesMounted = true;
    try {
      ensureStyle();
      var hosts = document.querySelectorAll('[data-ui-prefs]');
      if (hosts.length) {
        for (var i = 0; i < hosts.length; i += 1) {
          var host = hosts[i];
          if (!host.classList.contains('campus-ui-prefs')) host.classList.add('campus-ui-prefs');
          if (host.querySelector('[data-campus-lang-toggle]')) continue;
          host.appendChild(makeButton('lang', langLabel()));
          host.appendChild(makeButton('theme', themeLabel()));
        }
      } else {
        var floating = document.createElement('div');
        floating.className = 'campus-ui-floating';
        floating.setAttribute('role', 'group');
        floating.setAttribute('aria-label', t('界面语言与主题', 'Interface language and theme'));
        floating.appendChild(makeButton('lang', langLabel()));
        floating.appendChild(makeButton('theme', themeLabel()));
        document.body.appendChild(floating);
      }
      updateToggles();
    } catch (e) { /* ignore */ }
  }

  function setTheme(theme) {
    var next = normTheme(theme);
    if (next === state.theme) return;
    state.theme = next;
    applyRoot();
    savePrefs();
    updateToggles();
  }

  function toggleTheme() {
    setTheme(state.theme === 'light' ? 'dark' : 'light');
  }

  function setLanguage(language) {
    var next = normLang(language);
    if (next === state.language) return;
    state.language = next;
    savePrefs();
    try { location.reload(); } catch (e) { /* ignore */ }
  }

  function toggleLanguage() {
    setLanguage(state.language === 'en' ? 'zh-CN' : 'en');
  }

  function applyStaticI18n(dictionary) {
    if (!dictionary || !isEnglish()) return;
    try {
      document.documentElement.lang = 'en';
      if (typeof dictionary.title === 'string') document.title = dictionary.title;
      var els = document.querySelectorAll('[data-i18n]');
      for (var i = 0; i < els.length; i += 1) {
        var key = els[i].getAttribute('data-i18n');
        var value = dictionary[key];
        if (typeof value === 'string') els[i].textContent = value;
      }
      var attrEls = document.querySelectorAll('[data-i18n-attr]');
      for (var j = 0; j < attrEls.length; j += 1) {
        var raw = attrEls[j].getAttribute('data-i18n-attr') || '';
        var parts = raw.split(';');
        for (var k = 0; k < parts.length; k += 1) {
          var eq = parts[k].indexOf('=');
          if (eq <= 0) continue;
          var attr = parts[k].slice(0, eq).trim();
          var attrKey = parts[k].slice(eq + 1).trim();
          var attrValue = dictionary[attrKey];
          if (attr && attrKey && typeof attrValue === 'string') attrEls[j].setAttribute(attr, attrValue);
        }
      }
    } catch (e) { /* ignore */ }
  }

  // Delegated click handling works for toggles mounted before or after load.
  try {
    document.addEventListener('click', function (event) {
      var target = event.target && event.target.closest ? event.target.closest('[data-campus-lang-toggle],[data-campus-theme-toggle]') : null;
      if (!target) return;
      event.preventDefault();
      if (target.hasAttribute('data-campus-lang-toggle')) toggleLanguage();
      else toggleTheme();
    });
  } catch (e) { /* ignore */ }

  // React to preference changes made in another desktop window.
  try {
    var api = desktopApi();
    if (api && typeof api.onUiPrefsChanged === 'function') {
      api.onUiPrefsChanged(function (prefs) {
        if (!prefs) return;
        var nextLang = normLang(prefs.language);
        var nextTheme = normTheme(prefs.theme);
        if (nextLang !== state.language) {
          state.language = nextLang;
          try { location.reload(); } catch (e) { /* ignore */ }
          return;
        }
        if (nextTheme !== state.theme) {
          state.theme = nextTheme;
          applyRoot();
          updateToggles();
        }
      });
    }
  } catch (e) { /* ignore */ }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountToggles, { once: true });
  } else {
    mountToggles();
  }

  window.CampusUi = {
    get language() { return state.language; },
    get theme() { return state.theme; },
    get isEnglish() { return isEnglish(); },
    t: t,
    normLang: normLang,
    normTheme: normTheme,
    setLanguage: setLanguage,
    toggleLanguage: toggleLanguage,
    setTheme: setTheme,
    toggleTheme: toggleTheme,
    applyStaticI18n: applyStaticI18n,
    refreshToggles: updateToggles,
  };
})();
