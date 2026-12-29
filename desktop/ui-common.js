// Shared language + day/night helper for the desktop shell windows
// (settings.html / accounts.html). Preferences live in the main process
// (desktop-settings.json) and are synced across windows via `ui:prefs-changed`.
(function () {
  const api = window.campusSettings || window.campusAccounts || null;
  const initial = api?.uiPrefs || { language: 'zh-CN', theme: 'dark' };
  const state = {
    language: initial.language === 'en' ? 'en' : 'zh-CN',
    theme: initial.theme === 'light' ? 'light' : 'dark',
  };
  const listeners = [];

  function isEnglish() {
    return state.language === 'en';
  }

  function t(zh, en) {
    return isEnglish() ? en : zh;
  }

  function themeLabel() {
    if (state.theme === 'light') return t('☾ 夜间', '☾ Dark');
    return t('☀ 日间', '☀ Light');
  }

  function langLabel() {
    return isEnglish() ? '中文' : 'EN';
  }

  function updateButtons() {
    for (const button of document.querySelectorAll('[data-ui-lang-toggle]')) {
      button.textContent = langLabel();
      button.title = t('切换到英文界面', 'Switch to Chinese');
      button.setAttribute('aria-label', t('切换到英文界面', 'Switch to Chinese'));
    }
    for (const button of document.querySelectorAll('[data-ui-theme-toggle]')) {
      button.textContent = themeLabel();
      button.title = state.theme === 'light' ? t('切换到夜间模式', 'Switch to dark mode') : t('切换到日间模式', 'Switch to light mode');
      button.setAttribute('aria-label', button.title);
    }
    for (const button of document.querySelectorAll('[data-ui-set-lang]')) {
      const active = button.getAttribute('data-ui-set-lang') === state.language;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    for (const button of document.querySelectorAll('[data-ui-set-theme]')) {
      const active = button.getAttribute('data-ui-set-theme') === state.theme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    const root = document.documentElement;
    root.dataset.theme = state.theme;
    root.style.colorScheme = state.theme;
    updateButtons();
  }

  function applyStaticI18n(dictionary) {
    if (!dictionary || !isEnglish()) return;
    document.documentElement.lang = 'en';
    if (typeof dictionary.title === 'string') document.title = dictionary.title;
    for (const el of document.querySelectorAll('[data-i18n]')) {
      const key = el.getAttribute('data-i18n');
      const value = dictionary[key];
      if (typeof value === 'string') el.textContent = value;
    }
    for (const el of document.querySelectorAll('[data-i18n-attr]')) {
      for (const part of String(el.getAttribute('data-i18n-attr') || '').split(';')) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        const attr = part.slice(0, eq).trim();
        const key = part.slice(eq + 1).trim();
        const value = dictionary[key];
        if (attr && key && typeof value === 'string') el.setAttribute(attr, value);
      }
    }
  }

  async function setPrefs(patch) {
    if (!patch || typeof patch !== 'object') return;
    const languageChanged = Boolean(patch.language && patch.language !== state.language);
    if (patch.theme) applyTheme(patch.theme);
    try {
      await api?.setUiPrefs?.(patch);
    } catch { /* ignore transient IPC errors */ }
    if (languageChanged) {
      // Re-render all copy in the new language; saved prefs are re-read by the
      // preload before first paint after reload.
      try { location.reload(); } catch { /* ignore */ }
      return;
    }
    updateButtons();
  }

  function bind() {
    for (const button of document.querySelectorAll('[data-ui-lang-toggle]')) {
      button.addEventListener('click', () => {
        void setPrefs({ language: state.language === 'en' ? 'zh-CN' : 'en' });
      });
    }
    for (const button of document.querySelectorAll('[data-ui-theme-toggle]')) {
      button.addEventListener('click', () => {
        void setPrefs({ theme: state.theme === 'light' ? 'dark' : 'light' });
      });
    }
    for (const button of document.querySelectorAll('[data-ui-set-lang]')) {
      button.addEventListener('click', () => {
        const next = button.getAttribute('data-ui-set-lang') === 'en' ? 'en' : 'zh-CN';
        if (next !== state.language) void setPrefs({ language: next });
      });
    }
    for (const button of document.querySelectorAll('[data-ui-set-theme]')) {
      button.addEventListener('click', () => {
        const next = button.getAttribute('data-ui-set-theme') === 'light' ? 'light' : 'dark';
        if (next !== state.theme) void setPrefs({ theme: next });
      });
    }
    updateButtons();
  }

  try {
    api?.onUiPrefsChanged?.((prefs) => {
      if (!prefs) return;
      const nextLanguage = prefs.language === 'en' ? 'en' : 'zh-CN';
      const nextTheme = prefs.theme === 'light' ? 'light' : 'dark';
      if (nextLanguage !== state.language) {
        try { location.reload(); } catch { /* ignore */ }
        return;
      }
      if (nextTheme !== state.theme) {
        applyTheme(nextTheme);
        for (const listener of listeners) {
          try { listener(); } catch { /* ignore */ }
        }
      }
    });
  } catch { /* ignore */ }

  applyTheme(state.theme);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind, { once: true });
  } else {
    bind();
  }

  window.CampusUi = {
    get language() { return state.language; },
    get theme() { return state.theme; },
    get isEnglish() { return isEnglish(); },
    t,
    applyTheme,
    applyStaticI18n,
    setPrefs,
    updateButtons,
    onChange(listener) {
      if (typeof listener === 'function') listeners.push(listener);
    },
  };
})();
