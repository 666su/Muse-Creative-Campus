// Shared UI preferences for the campus pages: interface language (zh-CN / en)
// and day/night theme (dark / light).
//
// Priority when resolving: desktop app preference exposed by the preload >
// explicit URL parameter (?lang= / ?theme=) > localStorage > defaults.
// The desktop preference wins over URL parameters because the overview page
// writes its current language into canonical deep links (`?lang=en`); if the
// user changes the language from another desktop window, that stale URL
// parameter must not override the saved preference. In a plain browser (no
// desktop preload) URL parameters still win over localStorage.
// The desktop shell stores the preference in desktop-settings.json and exposes
// it to pages through `window.campusDesktop.uiPrefs`; browser-only visitors get
// the same toggles through localStorage and URL parameters.

export const UI_LANGS = Object.freeze(['zh-CN', 'en']);
export const UI_THEMES = Object.freeze(['dark', 'light']);
export const UI_PREFS_STORAGE_KEY = 'campus-ui-prefs';

export function normalizeUiLanguage(value, fallback = 'zh-CN') {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'en' || raw.startsWith('en-') || raw.startsWith('en_')) return 'en';
  if (raw === 'zh' || raw.startsWith('zh-') || raw.startsWith('zh_')) return 'zh-CN';
  return fallback;
}

export function normalizeUiTheme(value, fallback = 'dark') {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'light' || raw === 'day') return 'light';
  if (raw === 'dark' || raw === 'night') return 'dark';
  return fallback;
}

export function readStoredUiPrefs(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage?.getItem?.(UI_PREFS_STORAGE_KEY) || '{}');
    return {
      language: raw?.language ? normalizeUiLanguage(raw.language) : undefined,
      theme: raw?.theme ? normalizeUiTheme(raw.theme) : undefined,
    };
  } catch {
    return {};
  }
}

export function writeStoredUiPrefs(prefs, storage = globalThis.localStorage) {
  try {
    const current = readStoredUiPrefs(storage);
    const next = {
      language: normalizeUiLanguage(prefs?.language ?? current.language ?? 'zh-CN'),
      theme: normalizeUiTheme(prefs?.theme ?? current.theme ?? 'dark'),
    };
    storage?.setItem?.(UI_PREFS_STORAGE_KEY, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

export function resolveUiPrefs({ search = '', desktopPrefs = null, stored = null } = {}) {
  let params = new URLSearchParams('');
  try {
    params = search instanceof URLSearchParams
      ? search
      : new URLSearchParams(String(search ?? '').replace(/^\?/, ''));
  } catch { /* keep empty params */ }
  const urlLang = params.get('lang') || params.get('language');
  const urlTheme = params.get('theme');
  const fromUrl = {
    language: urlLang ? normalizeUiLanguage(urlLang) : undefined,
    theme: urlTheme ? normalizeUiTheme(urlTheme) : undefined,
  };
  const desktop = desktopPrefs || {};
  const local = stored || {};
  return {
    language: (desktop.language ? normalizeUiLanguage(desktop.language) : undefined)
      ?? fromUrl.language
      ?? (local.language ? normalizeUiLanguage(local.language) : undefined)
      ?? 'zh-CN',
    theme: (desktop.theme ? normalizeUiTheme(desktop.theme) : undefined)
      ?? fromUrl.theme
      ?? (local.theme ? normalizeUiTheme(local.theme) : undefined)
      ?? 'dark',
  };
}

export function applyUiTheme(theme, doc = globalThis.document) {
  const normalized = normalizeUiTheme(theme);
  const root = doc?.documentElement;
  if (!root) return normalized;
  try {
    root.dataset.theme = normalized;
    root.style.colorScheme = normalized;
  } catch { /* ignore */ }
  return normalized;
}

export function nextUiTheme(theme) {
  return normalizeUiTheme(theme) === 'light' ? 'dark' : 'light';
}

export function nextUiLanguage(language) {
  return normalizeUiLanguage(language) === 'en' ? 'zh-CN' : 'en';
}
