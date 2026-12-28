import {
  ACCOUNT_STATION_ENDPOINTS,
  buildAccountStationView,
  formatTimestamp,
  isPlainObject,
  renderDiagnosticItemsHtml,
  renderServiceCardsHtml,
  renderWiringWarningHtml,
} from './campus-account-station-core.js';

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
    if (nodes.sourceDetail) nodes.sourceDetail.textContent = `数据来源：${view.sourceLabel}`;
    if (nodes.generatedAt) {
      nodes.generatedAt.textContent = view.generatedAt ? `状态生成时间：${formatTimestamp(view.generatedAt)}` : '';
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
      nodes.refreshButton.textContent = view.loading ? '刷新中…' : '刷新状态';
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
        nodes.refreshButton.textContent = '刷新状态';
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
  const start = () => { void bootAccountStation(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}
