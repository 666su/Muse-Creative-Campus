import {
  ACCOUNT_STATION_ENDPOINTS,
  buildAccountStationView,
  formatTimestamp,
  isPlainObject,
  renderDiagnosticItemsHtml,
  renderServiceCardsHtml,
  renderWiringWarningHtml,
} from './campus-account-station-core.js';
import { mountStationAdmin } from './campus-account-station-admin.js';

// Static copy for /campus-account-station.html. Keys match data-i18n /
// data-i18n-attr attributes in the HTML; Chinese stays the default there.
const STATIC_I18N = {
  title: 'Shared Account Station · Muse Creative Campus',
  metaDescription: 'Status and desktop admin console of the Muse Creative Campus shared account station: truthfully shows connected, unconfigured, available, and queued states for shared Google / Microsoft / GitHub stations; credentials are never shown in the page.',
  navAria: 'Campus navigation',
  backOverview: '← 3D Staff Overview',
  orgPreview: 'Organization',
  kicker: 'Shared Account Station · Status & management',
  pageTitle: 'Shared Account Station',
  subtitle: 'Shared Google / Microsoft / GitHub account status; desktop app adds the admin console',
  badgeLoading: 'Loading…',
  connectionLoading: 'Reading shared account station read-only status…',
  refreshStatus: 'Refresh status',
  currentState: 'Current status',
  stateLoading: 'Reading shared account station status…',
  sourceLoading: 'Source: Loading…',
  emptyLine: 'No shared public accounts are currently available for borrowing; they will appear here after an administrator configures stations and they pass verification.',
  emptyPersonal: 'Manage personal Muse accounts in "Account Manager" on the desktop app.',
  unconnectedTitle: 'Unable to confirm shared account station status',
  unconnectedDetail: 'No stations or queue are shown.',
  techDetails: 'Technical details',
  servicesKicker: 'Shared services',
  servicesTitle: 'Google / Microsoft / GitHub station status',
  servicesHelp: 'Shows only the services and stations actually returned; when there is no data, no fabricated 0, demo stations, or queue are shown.',
  techNotesSummary: 'Technical notes & security configuration',
  notesReadonlyTitle: 'Read-only status endpoints:',
  notesReadonlyBody: 'The page prefers the same-origin GET /api/campus/account-station (backend-sanitized summary) and falls back to GET /api/account-station/status (Host read-only proxy). The browser page only projects and escapes generatedAt, queueLength, id, label and state; it never sends tokens and never displays accounts, passwords, cookies, proxies or credentials. In the Muse Creative Campus desktop app the same page also mounts an admin console whose privileged actions go through the Electron preload bridge to the main process (admin token and secrets stay in the main process / OS secure storage).',
  notesBoundaryTitle: 'Real-station boundaries:',
  notesBoundaryBody: '1 account ↔ 1 station ↔ 1 fixed egress IP is the product configuration goal (still pending real-machine verification); an early review confirmed the prototype has not yet proven cross-site uniqueness or immediate lease revocation after disconnect on real hardware. Availability is subject to site verification, and real stations are still awaiting live testing; this page does not present it as an availability guarantee. Administrators must configure stations, static proxies, and encrypted credentials through the controlled account-station management flow, and the station runner must report/complete site verification.',
  notesPersonalTitle: 'Personal Muse accounts:',
  notesPersonalBody: 'Add, sign in, rename, or delete them from "Account Manager" in the Muse Creative Campus desktop top bar; each account uses its own Chromium session partition. This page does not display, sign in to, or manage personal Muse accounts, nor does it read their cookies or sign-in state.',
  notesActionsTitle: 'Status and action boundaries:',
  notesActionsBody: 'When the status is empty, the page truthfully shows "No stations configured"; when it cannot be read, it shows "Station not connected"; "Available" / "Queue waiting" appear only when the API actually returns stations or queued requests. A normal browser stays read-only; only the desktop app adds station/member management and local borrowing through the main-process bridge, and never simulates stations or queues.',
  footer: 'Muse Creative Campus · Shared Account Station',
};

const T = (zh, en) => (
  typeof window !== 'undefined' && window.CampusUi && typeof window.CampusUi.t === 'function'
    ? window.CampusUi.t(zh, en)
    : zh
);

if (typeof window !== 'undefined' && window.CampusUi && typeof window.CampusUi.applyStaticI18n === 'function') {
  // The collapsed technical-notes <summary> is asserted verbatim by the page
  // contract test, so mark it here instead of changing its HTML markup.
  if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
    const notesSummary = document.querySelector('.cas-details-panel > summary');
    if (notesSummary) notesSummary.setAttribute('data-i18n', 'techNotesSummary');
  }
  window.CampusUi.applyStaticI18n(STATIC_I18N);
}

const REQUEST_TIMEOUT_MS = 6000;
const MAX_RESPONSE_CHARS = 256 * 1024;
const ALLOWED_READ_PATHS = new Set(Object.values(ACCOUNT_STATION_ENDPOINTS));

/**
 * Read-only same-origin GET helper. Never sends credentials or auth headers.
 */
export async function requestJson(fetchImpl, url, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (!ALLOWED_READ_PATHS.has(url)) {
    return { ok: false, status: 0, json: null, error: 'disallowed_target' };
  }
  if (typeof fetchImpl !== 'function') {
    return { ok: false, status: 0, json: null, error: 'fetch_unavailable' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    });
    let text = '';
    try {
      text = await res.text();
    } catch {
      text = '';
    }
    if (text.length > MAX_RESPONSE_CHARS) {
      return { ok: false, status: Number(res.status) || 0, json: null, error: 'response_too_large' };
    }
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return {
      ok: Boolean(res.ok),
      status: Number(res.status) || 0,
      json,
      error: res.ok ? (json === null ? 'invalid_json' : null) : 'http_error',
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      json: null,
      error: String(error?.name || error?.message || 'network_error'),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch the sanitized campus summary first. Only when it is not available do
 * we ask the Host's read-only proxy to distinguish "unconfigured but connected"
 * from "account station unreachable / not wired".
 */
export async function loadAccountStationData(fetchImpl = globalThis.fetch) {
  const summary = await requestJson(fetchImpl, ACCOUNT_STATION_ENDPOINTS.summary);
  let hostStatus = null;
  const summaryUsable = Boolean(
    summary.ok && summary.json && summary.json.available === true && isPlainObject(summary.json.services),
  );
  if (!summaryUsable) {
    hostStatus = await requestJson(fetchImpl, ACCOUNT_STATION_ENDPOINTS.hostStatus);
  }
  return { summary, hostStatus };
}

export function bootAccountStation({ document = globalThis.document, fetchImpl = globalThis.fetch } = {}) {
  const byId = (id) => (document?.getElementById ? document.getElementById(id) : null);
  const nodes = {
    badge: byId('station-badge'),
    connection: byId('connection'),
    banner: byId('state-banner'),
    stateTitle: byId('state-title'),
    stateDetail: byId('state-detail'),
    sourceDetail: byId('source-detail'),
    generatedAt: byId('generated-at'),
    wiringWarning: byId('wiring-warning'),
    emptyState: byId('empty-state'),
    unconnectedState: byId('unconnected-state'),
    diagnostics: byId('diagnostics'),
    servicesSection: byId('services-section'),
    serviceList: byId('service-list'),
    refreshButton: byId('refresh-status'),
  };
  let lastView = buildAccountStationView({ phase: 'loading' });
  let loading = false;

  function render(view) {
    lastView = view;
    if (document?.body?.dataset) document.body.dataset.state = view.state;
    if (nodes.badge) {
      nodes.badge.textContent = view.badgeText;
      nodes.badge.dataset.tone = view.badgeTone;
    }
    if (nodes.connection) nodes.connection.textContent = view.connectionText;
    if (nodes.banner) {
      nodes.banner.dataset.state = view.state;
      nodes.banner.dataset.tone = view.badgeTone;
    }
    if (nodes.stateTitle) nodes.stateTitle.textContent = view.stateTitle;
    if (nodes.stateDetail) {
      nodes.stateDetail.textContent = view.stateDetail;
      nodes.stateDetail.hidden = !view.stateDetail;
    }
    if (nodes.sourceDetail) nodes.sourceDetail.textContent = `${T('数据来源：', 'Source: ')}${view.sourceLabel}`;
    if (nodes.generatedAt) {
      nodes.generatedAt.textContent = view.generatedAt
        ? `${T('状态生成时间：', 'Generated at: ')}${formatTimestamp(view.generatedAt)}`
        : '';
    }
    if (nodes.wiringWarning) {
      nodes.wiringWarning.innerHTML = renderWiringWarningHtml(view);
      nodes.wiringWarning.hidden = !view.wiringWarning;
    }
    if (nodes.emptyState) nodes.emptyState.hidden = !view.emptyState;
    if (nodes.unconnectedState) nodes.unconnectedState.hidden = !view.showUnconnected;
    if (nodes.diagnostics) {
      nodes.diagnostics.innerHTML = renderDiagnosticItemsHtml(view);
      nodes.diagnostics.hidden = !view.showUnconnected;
    }
    if (nodes.servicesSection) nodes.servicesSection.hidden = !view.showServices;
    if (nodes.serviceList) {
      nodes.serviceList.innerHTML = renderServiceCardsHtml(view);
      nodes.serviceList.hidden = !view.showServices;
    }
    if (nodes.refreshButton) {
      nodes.refreshButton.disabled = Boolean(view.loading);
      nodes.refreshButton.textContent = view.loading
        ? T('刷新中…', 'Refreshing…')
        : T('刷新状态', 'Refresh status');
    }
  }

  async function refresh() {
    if (loading) return lastView;
    loading = true;
    render(buildAccountStationView({ phase: 'loading' }));
    try {
      const data = await loadAccountStationData(fetchImpl);
      render(buildAccountStationView(data));
    } catch (error) {
      render(buildAccountStationView({
        summary: { ok: false, status: 0, json: null, error: String(error?.name || error?.message || 'boot_error') },
        hostStatus: null,
      }));
    } finally {
      loading = false;
      if (nodes.refreshButton) {
        nodes.refreshButton.disabled = false;
        nodes.refreshButton.textContent = T('刷新状态', 'Refresh status');
      }
    }
    return lastView;
  }

  if (nodes.refreshButton) {
    nodes.refreshButton.addEventListener('click', () => { void refresh(); });
  }
  const ready = refresh();
  return { refresh, ready, getView: () => lastView, render };
}

if (typeof document !== 'undefined' && document.getElementById && document.getElementById('account-station-page')) {
  const start = () => {
    void bootAccountStation();
    if (window.campusDesktop && window.campusDesktop.station) {
      try { mountStationAdmin({ bridge: window.campusDesktop.station }); } catch (error) {
        console.error('[account-station] admin console failed to mount', error);
      }
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
