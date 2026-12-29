// Early, dependency-free boot for the shared UI preferences. Included in the
// <head> of campus pages so <html data-theme> and <html lang> are correct before
// the first paint (no dark/light or language flash).
(function () {
  try {
    var params = new URLSearchParams(location.search || '');
    var stored = {};
    try { stored = JSON.parse(localStorage.getItem('campus-ui-prefs') || '{}') || {}; } catch (e) { stored = {}; }
    var desktop = (window.campusDesktop && window.campusDesktop.uiPrefs)
      || (window.campusSettings && window.campusSettings.uiPrefs)
      || (window.campusAccounts && window.campusAccounts.uiPrefs)
      || {};
    function normLang(value) {
      var raw = String(value == null ? '' : value).trim().toLowerCase();
      if (raw === 'en' || raw.indexOf('en-') === 0 || raw.indexOf('en_') === 0) return 'en';
      return 'zh-CN';
    }
    function normTheme(value) {
      var raw = String(value == null ? '' : value).trim().toLowerCase();
      return (raw === 'light' || raw === 'day') ? 'light' : 'dark';
    }
    var urlLang = params.get('lang') || params.get('language');
    var urlTheme = params.get('theme');
    var language = desktop.language ? normLang(desktop.language) : (urlLang ? normLang(urlLang) : normLang(stored.language));
    var theme = desktop.theme ? normTheme(desktop.theme) : (urlTheme ? normTheme(urlTheme) : normTheme(stored.theme));
    var root = document.documentElement;
    root.lang = language;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  } catch (e) { /* best effort: defaults remain in the HTML */ }
})();
