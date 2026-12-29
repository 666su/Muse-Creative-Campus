// Minimal, dependency-free i18n for the 3D staff overview demo entry.
//
// Chinese remains the default so the existing Chinese README and deep links
// stay unchanged. `?lang=en` switches the overview chrome, generated floor /
// room labels, status taxonomy and demo hints to English. Organization and
// member names that come from the directory are always rendered verbatim.

export const CAMPUS_LANGS = Object.freeze(['zh-CN', 'en']);

export function normalizeCampusLang(value, fallback = 'zh-CN') {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'en' || raw.startsWith('en-') || raw.startsWith('en_')) return 'en';
  if (raw === 'zh' || raw.startsWith('zh-') || raw.startsWith('zh_')) return 'zh-CN';
  return fallback;
}

export function resolveCampusLang(search, fallback = 'zh-CN') {
  try {
    const params = search instanceof URLSearchParams
      ? search
      : new URLSearchParams(String(search ?? '').replace(/^\?/, ''));
    return normalizeCampusLang(params.get('lang') || params.get('language'), fallback);
  } catch {
    return fallback;
  }
}

export function campusPick(lang, zh, en) {
  return normalizeCampusLang(lang) === 'en' ? en : zh;
}

export function createCampusI18n(lang) {
  const normalized = normalizeCampusLang(lang);
  const isEnglish = normalized === 'en';
  return {
    lang: normalized,
    isEnglish,
    pick(zh, en) { return isEnglish ? en : zh; },
  };
}

// Static overview chrome. Keys are attached to the existing Chinese HTML with
// data-i18n / data-i18n-attr so Chinese stays the no-JS fallback and the
// existing Chinese contract tests remain meaningful.
export const CAMPUS_OVERVIEW_STATIC_EN = Object.freeze({
  backToOrg: '← Organization',
  pageTitle: '3D Staff Overview',
  loadingSubtitle: 'Loading all members and zones…',
  connecting: 'Connecting',
  readingDirectory: 'Reading organization directory…',
  finderToggle: 'Find Studio',
  finderToggleTitle: 'Find members in the loaded directory by name or display name (including open candidates)',
  finderLabel: 'Find a studio: filter the loaded directory by name or display name (including open candidates; no extra member data is stored)',
  finderPlaceholder: 'e.g. Muse 009 or Manager',
  finderInputAria: 'Find a member name or display name',
  finderResultsAria: 'Matching members',
  refresh: 'Refresh',
  refreshTitle: 'Refresh the current zone and selected member',
  autoRefreshPause: 'Pause auto-refresh',
  autoRefreshTitle: 'Pause or resume auto-refresh',
  pendingLabel: 'Pending',
  promptsLinkTitle: 'View pending choices or approvals in Muse accounts',
  accountStation: 'Shared Account Station',
  accountStationTitle: 'Shared Account Station: shared public accounts such as Google (separate from personal Muse account management)',
  accountManager: 'Account Manager',
  accountManagerTitle: 'Manage local Muse accounts',
  settings: 'Settings',
  settingsTitle: 'Desktop settings',
  backToOrgPage: 'Back to Organization',
  stageAria: '3D Staff Overview',
  floorNavAria: 'Floor navigation',
  quickRosterAria: 'Current zone member roster',
  canvasAria: 'All-members 3D overview canvas',
  panelTogglesAria: 'Left and right sidebar visibility',
  toggleNav: 'Hide navigation',
  toggleNavTitle: 'Hide or show overview navigation',
  toggleDetail: 'Hide member panel',
  toggleDetailTitle: 'Hide or show member operations panel and current zone roster',
  cloudLayerAria: 'Workstation assistant message clouds',
  sceneToolsAria: 'View controls',
  rotateLeft: 'Rotate left',
  rotateRight: 'Rotate right',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  resetCamera: 'Reset view',
  resetCameraTitle: 'Reset current zone view',
  sceneHint: 'Drag to rotate · Scroll to zoom · Shift-drag to pan · Click a person/workstation to open the operations panel first',
  loadingTitle: 'Loading 3D Staff Overview',
  loadingText: 'Reading organization overview…',
  errorTitle: 'Overview failed to load',
  retryLoad: 'Reload',
  errorNote: 'No fabricated members are shown; check that the campus service and organization data are available, then retry.',
  emptyTitle: 'This organization has no members yet',
  goToOrg: 'Go to Organization',
  fallbackTitle: '3D scene could not start',
  fallbackText: 'This browser has no usable WebGL rendering environment. Floor navigation and member lists still work; click a member to open the operations panel first, then enter the 3D studio.',
  scopeTitle: 'All Staff Overview',
  navPaneAria: 'Overview and zone navigation',
  navTitle: 'Overview Navigation',
  navHome: 'Back to Overview (All Staff)',
  navLoading: 'Loading…',
  navAria: 'Zone navigation',
  meetingLinksAria: 'Shared meeting area entrance',
  meetingTitle: 'Shared Meeting Area',
  meetingEntry: 'Open the Shared Meeting Area',
  meetingRoomA: 'Shared Meeting Room A',
  meetingRoomB: 'Shared Meeting Room B',
  legendTitle: 'Status Legend (Directory / Task Data)',
  legendOnline: 'Online / Idle (available for work)',
  legendBusy: 'Busy / Running (assigned or executing)',
  legendUncertain: 'Needs verification (paused)',
  legendOffline: 'Offline / Unknown',
  legendDisabled: 'Disabled',
  legendTalent: 'Open Candidate (applying, not staffed)',
  legendNote: '3D character animations are illustrative and do not represent live work.',
  markersTitle: 'Overview Markers',
  markerEmployee: 'Staffed member',
  markerTalent: 'Talent Market · applying (not staffed)',
  markerDetail: '3D character (lightweight markers for overflow over 40)',
  detailPaneAria: 'Member and zone details',
  operationsTitle: 'Member Operations Panel',
  operationsEmpty: 'Click a person, workstation, or member in the current zone list to open the operations panel first, then choose Chat, Dispatch, or Enter 3D Studio (the member profile page is a secondary Member Profile entry).',
  rosterTitle: 'Current Zone Members',
  footnote: 'Minimal organization projection and minimal task summary: no account UUIDs, private chats, task bodies/results, or owner token. Status comes from the existing organization directory and task state; 3D character animations are illustrative and no second member-state store is created. Chat requests are validated and sent by the local desktop bridge using the member\'s own Worker Token; this page embeds no admin token.',
  cloudDetailAria: 'Assistant message full text and source',
  uiPrefsAria: 'Interface language and theme',
  langToggleTitle: 'Switch to English',
  themeToggleTitle: 'Switch to light mode',
});

const STATIC_ATTRS = Object.freeze({
  title: 'title',
  'aria-label': 'aria-label',
  placeholder: 'placeholder',
});

function parseI18nAttrs(raw) {
  const attrs = [];
  for (const part of String(raw ?? '').split(';')) {
    const item = part.trim();
    if (!item) continue;
    const eq = item.indexOf('=');
    if (eq <= 0) continue;
    const attr = item.slice(0, eq).trim();
    const key = item.slice(eq + 1).trim();
    if (!STATIC_ATTRS[attr] || !key) continue;
    attrs.push([STATIC_ATTRS[attr], key]);
  }
  return attrs;
}

/**
 * Apply English static copy to the real DOM. Safe to call in tests with a
 * minimal document stub (missing querySelectorAll is simply skipped).
 */
export function applyCampusOverviewStaticI18n(i18n, doc = globalThis.document) {
  if (!i18n?.isEnglish || !doc) return;
  try {
    const root = doc.documentElement;
    if (root?.setAttribute) root.setAttribute('lang', 'en');
    if (doc.body?.setAttribute) doc.body.setAttribute('data-lang', 'en');
    doc.title = '3D Staff Overview · Muse Creative Campus';
    const description = doc.querySelector?.('meta[name="description"]');
    if (description?.setAttribute) {
      description.setAttribute(
        'content',
        'Muse Creative Campus 3D staff overview: see every synthetic Muse, brand company / department, group direct team and talent market on one screen.',
      );
    }
    for (const el of doc.querySelectorAll?.('[data-i18n]') || []) {
      const key = el.getAttribute?.('data-i18n');
      if (!key) continue;
      const value = CAMPUS_OVERVIEW_STATIC_EN[key];
      if (typeof value === 'string') el.textContent = value;
    }
    for (const el of doc.querySelectorAll?.('[data-i18n-attr]') || []) {
      for (const [attr, key] of parseI18nAttrs(el.getAttribute?.('data-i18n-attr'))) {
        const value = CAMPUS_OVERVIEW_STATIC_EN[key];
        if (typeof value === 'string') el.setAttribute(attr, value);
      }
    }
  } catch {
    // Static copy is best-effort; the controller still renders dynamic copy.
  }
}
