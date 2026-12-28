/**
 * Pure state/view helpers for the standalone shared account-station page.
 *
 * This module never talks to the network and never reads credentials. It turns
 * the two existing read-only status payloads into an honest view model:
 *   - /api/campus/account-station  (sanitized summary: {available, ...})
 *   - /api/account-station/status  (Host read-only proxy: {services, ...})
 *
 * States are intentionally explicit so the page can distinguish:
 *   unconfigured  connected, no station/queue configured
 *   available     connected, at least one free station
 *   queue         connected, waiting tickets but no free station
 *   in_use / no_available  connected stations exist but none free/queued
 *   unconnected   account-station control plane unreachable
 *   interface_missing / invalid_status / unavailable  status could not be verified
 */

export const ACCOUNT_STATION_ENDPOINTS = Object.freeze({
  summary: '/api/campus/account-station',
  hostStatus: '/api/account-station/status',
});

export const KNOWN_SERVICES = Object.freeze({
  google: 'Google',
  microsoft: 'Microsoft',
  github: 'GitHub',
});
const KNOWN_SERVICE_ORDER = Object.freeze(['google', 'microsoft', 'github']);

export const STATION_STATE_LABELS = Object.freeze({
  free: '空闲可用',
  in_use: '使用中',
  queued: '空闲（有排队）',
  waiting: '等待校验',
  blocked: '已阻断（IP 不匹配）',
  offline: '离线',
  unconfigured: '待配置',
  disabled: '已停用',
});

const STATION_STATE_TONES = Object.freeze({
  free: 'ok',
  in_use: 'info',
  queued: 'warn',
  waiting: 'muted',
  blocked: 'danger',
  offline: 'muted',
  unconfigured: 'muted',
  disabled: 'muted',
});

const SERVICE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MAX_SERVICES = 50;
const MAX_STATIONS = 200;

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clip(text, max) {
  return text.length > max ? text.slice(0, max) : text;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Validate and reduce a read-only status payload. Returns null when the payload
 * is not shaped like a status object; invalid services/stations are dropped.
 */
export function parseServicesPayload(payload, { requireAvailable = false } = {}) {
  if (!isPlainObject(payload)) return null;
  if (requireAvailable && payload.available !== true) return null;
  if (!isPlainObject(payload.services)) return null;

  const services = [];
  let count = 0;
  for (const name of Object.keys(payload.services)) {
    if (count >= MAX_SERVICES) break;
    if (!SERVICE_NAME_RE.test(name)) continue;
    const raw = payload.services[name];
    if (!isPlainObject(raw)) continue;
    const queueLength = Number.isInteger(raw.queueLength) && raw.queueLength >= 0 ? raw.queueLength : 0;
    const stations = [];
    if (Array.isArray(raw.stations)) {
      for (const station of raw.stations.slice(0, MAX_STATIONS)) {
        if (!isPlainObject(station)) continue;
        if (typeof station.id !== 'string' || typeof station.state !== 'string') continue;
        stations.push({
          id: clip(station.id, 128),
          label: typeof station.label === 'string' ? clip(station.label, 128) : '',
          state: clip(station.state, 32),
        });
      }
    }
    services.push({
      key: name,
      label: KNOWN_SERVICES[name] || name,
      queueLength,
      stations,
    });
    count += 1;
  }

  services.sort((a, b) => {
    const ai = KNOWN_SERVICE_ORDER.indexOf(a.key);
    const bi = KNOWN_SERVICE_ORDER.indexOf(b.key);
    if (ai !== -1 || bi !== -1) {
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    }
    return a.key.localeCompare(b.key);
  });

  return {
    generatedAt: typeof payload.generatedAt === 'string' ? clip(payload.generatedAt, 64) : null,
    services,
  };
}

export function describeEndpointResult(result) {
  if (!result) return '未请求';
  if (result.status === 0) return `请求失败（${result.error || 'network_error'}）`;
  const detail = result.json && typeof result.json.detail === 'string' ? `，${clip(result.json.detail, 80)}` : '';
  if (result.ok) {
    if (result.error === 'invalid_json') return `HTTP ${result.status}（返回不是 JSON）`;
    if (isPlainObject(result.json) && result.json.available === false) return `HTTP ${result.status}（available:false）`;
    return `HTTP ${result.status}`;
  }
  return `HTTP ${result.status}${detail}`;
}

/**
 * Build the page view model from the two read-only endpoint results.
 * `summary` / `hostStatus` are { ok, status, json, error } objects (or null).
 */
export function buildAccountStationView({ summary = null, hostStatus = null, phase = 'ready' } = {}) {
  if (phase === 'loading') {
    return {
      state: 'loading',
      loading: true,
      badgeText: '读取中…',
      badgeTone: 'muted',
      connectionText: '正在读取共享账号站只读状态…',
      stateTitle: '正在读取共享账号站状态…',
      stateDetail: '',
      sourceLabel: '读取中…',
      generatedAt: null,
      showServices: false,
      serviceCards: [],
      emptyState: false,
      showUnconnected: false,
      diagnosticLines: [],
      wiringWarning: null,
    };
  }

  const summaryAvailableTrue = Boolean(
    summary && summary.ok && isPlainObject(summary.json) && summary.json.available === true,
  );
  let parsed = null;
  let source = null;
  let wiringWarning = null;

  if (summaryAvailableTrue) {
    parsed = parseServicesPayload(summary.json, { requireAvailable: true });
    if (parsed) source = 'summary';
  }

  if (!parsed) {
    const hostParsed = hostStatus && hostStatus.ok ? parseServicesPayload(hostStatus.json) : null;
    if (hostParsed) {
      parsed = hostParsed;
      source = 'host';
      if (summary && summary.ok && isPlainObject(summary.json) && summary.json.available === false) {
        wiringWarning = {
          code: 'summary_unwired',
          title: '园区汇总接口未接线',
          detail: '园区汇总摘要返回 available:false，当前状态来自 Host 只读代理。请核对园区后端与 Host 使用同一授权本机回环账号站地址。',
        };
      } else if (summary && summary.ok) {
        wiringWarning = {
          code: 'summary_invalid',
          title: '园区汇总接口返回无法识别',
          detail: '园区汇总接口返回了 200，但不是可识别的号机状态摘要；当前状态来自 Host 只读代理。',
        };
      } else if (summary) {
        wiringWarning = {
          code: 'summary_unavailable',
          title: '园区汇总接口不可用',
          detail: '园区汇总接口读取失败，当前状态来自 Host 只读代理。',
        };
      }
    }
  }

  if (parsed) {
    const serviceCards = [];
    let totalStations = 0;
    let totalQueue = 0;
    let availableCount = 0;
    let inUseCount = 0;

    for (const service of parsed.services) {
      const counts = {
        free: 0,
        in_use: 0,
        queued: 0,
        waiting: 0,
        blocked: 0,
        offline: 0,
        unconfigured: 0,
        disabled: 0,
        other: 0,
      };
      for (const station of service.stations) {
        if (Object.prototype.hasOwnProperty.call(counts, station.state)) counts[station.state] += 1;
        else counts.other += 1;
      }
      const stationCount = service.stations.length;
      totalStations += stationCount;
      totalQueue += service.queueLength;
      availableCount += counts.free;
      inUseCount += counts.in_use;

      if (stationCount === 0 && service.queueLength === 0) continue;

      let statusCode;
      let statusLabel;
      let statusTone;
      if (counts.free > 0) {
        statusCode = 'available';
        statusLabel = service.queueLength > 0 ? '有可用 · 有排队' : '有可用';
        statusTone = 'ok';
      } else if (service.queueLength > 0) {
        statusCode = 'queue';
        statusLabel = '排队中';
        statusTone = 'warn';
      } else if (stationCount === 0) {
        statusCode = 'unconfigured';
        statusLabel = '未配置号机';
        statusTone = 'muted';
      } else if (counts.in_use > 0) {
        statusCode = 'in_use';
        statusLabel = '使用中';
        statusTone = 'info';
      } else {
        statusCode = 'no_available';
        statusLabel = '暂无可用';
        statusTone = 'muted';
      }

      serviceCards.push({
        key: service.key,
        label: service.label,
        queueLength: service.queueLength,
        availableCount: counts.free,
        inUseCount: counts.in_use,
        totalCount: stationCount,
        statusCode,
        statusLabel,
        statusTone,
        stations: service.stations.map((station, index) => ({
          key: `${service.key}-${index}`,
          label: station.label || station.id || '号机',
          state: station.state,
          stateLabel: STATION_STATE_LABELS[station.state] || `未知状态（${station.state}）`,
          stateTone: STATION_STATE_TONES[station.state] || 'muted',
        })),
      });
    }

    let state;
    let stateTitle;
    let stateDetail;
    let badgeText;
    let badgeTone;
    let connectionText;

    if (totalStations === 0 && totalQueue === 0) {
      state = 'unconfigured';
      stateTitle = '未配置任何号机';
      stateDetail = '';
      badgeText = '站点已连接 · 未配置号机';
      badgeTone = 'muted';
      connectionText = '站点已连接，尚未配置任何号机';
    } else if (availableCount > 0) {
      state = 'available';
      stateTitle = totalQueue > 0 ? '有可用号机 · 另有排队' : '有可用号机';
      stateDetail = `${availableCount} 台空闲可用号机${totalQueue > 0 ? `，${totalQueue} 个排队请求` : '，当前没有排队'}。本页只读展示。`;
      badgeText = '站点已连接 · 有可用';
      badgeTone = 'ok';
      connectionText = `站点已连接，${availableCount} 台空闲可用号机${totalQueue > 0 ? `，${totalQueue} 个排队` : ''}`;
    } else if (totalQueue > 0) {
      state = 'queue';
      stateTitle = '排队中 · 暂无可用号机';
      stateDetail = `${totalQueue} 个排队请求，当前没有空闲可用号机。本页只读展示。`;
      badgeText = '站点已连接 · 排队中';
      badgeTone = 'warn';
      connectionText = `站点已连接，${totalQueue} 个排队请求，暂无可用号机`;
    } else if (inUseCount > 0) {
      state = 'in_use';
      stateTitle = '号机使用中 · 暂无可用';
      stateDetail = `已配置 ${totalStations} 台号机，${inUseCount} 台使用中，暂无空闲可用号机。`;
      badgeText = '站点已连接 · 使用中';
      badgeTone = 'info';
      connectionText = `站点已连接，${inUseCount} 台使用中，暂无可用号机`;
    } else {
      state = 'no_available';
      stateTitle = '已配置号机 · 暂无可用';
      stateDetail = `已配置 ${totalStations} 台号机，当前没有空闲可用号机。`;
      badgeText = '站点已连接 · 暂无可用';
      badgeTone = 'info';
      connectionText = `站点已连接，已配置 ${totalStations} 台号机，暂无可用`;
    }

    return {
      state,
      loading: false,
      badgeText,
      badgeTone,
      connectionText,
      stateTitle,
      stateDetail,
      sourceLabel: source === 'summary' ? '园区汇总摘要' : 'Host 只读代理',
      generatedAt: parsed.generatedAt,
      showServices: serviceCards.length > 0,
      serviceCards,
      emptyState: state === 'unconfigured',
      showUnconnected: false,
      diagnosticLines: [],
      wiringWarning,
    };
  }

  const diagnosticLines = [
    `园区汇总接口 ${ACCOUNT_STATION_ENDPOINTS.summary}：${describeEndpointResult(summary)}`,
    `Host 只读代理 ${ACCOUNT_STATION_ENDPOINTS.hostStatus}：${describeEndpointResult(hostStatus)}`,
  ];
  const hostFailed502 = Boolean(hostStatus && !hostStatus.ok && hostStatus.status === 502);
  const endpoint404 = Boolean((hostStatus && hostStatus.status === 404) || (summary && summary.status === 404));
  const hostOkButInvalid = Boolean(hostStatus && hostStatus.ok);
  const bothNetworkFail = Boolean(
    (!hostStatus || hostStatus.status === 0) && (!summary || summary.status === 0),
  );

  let state;
  let stateTitle;
  let stateDetail;
  let badgeText;
  let badgeTone;
  let connectionText;

  if (hostFailed502) {
    state = 'unconnected';
    stateTitle = '站点未连接';
    stateDetail = '账号站控制面未启动或不可达。未显示任何号机或排队。';
    badgeText = '站点未连接';
    badgeTone = 'danger';
    connectionText = '无法读取账号站只读状态';
  } else if (endpoint404) {
    state = 'interface_missing';
    stateTitle = '状态接口不可用';
    stateDetail = '当前未提供共享账号站只读状态接口，无法确认号机状态。';
    badgeText = '状态接口不可用';
    badgeTone = 'danger';
    connectionText = '共享账号站状态接口不可用';
  } else if (hostOkButInvalid) {
    state = 'invalid_status';
    stateTitle = '站点状态无法识别';
    stateDetail = 'Host 只读代理返回了无法识别的状态摘要；未显示任何号机或排队。';
    badgeText = '站点状态无法识别';
    badgeTone = 'warn';
    connectionText = '账号站返回了无法识别的状态';
  } else if (bothNetworkFail) {
    state = 'unconnected';
    stateTitle = '站点未连接';
    stateDetail = '无法读取共享账号站只读状态。未显示任何号机或排队。';
    badgeText = '站点未连接';
    badgeTone = 'danger';
    connectionText = '无法读取共享账号站状态';
  } else {
    state = 'unavailable';
    stateTitle = '状态读取失败';
    stateDetail = '只读接口返回异常，无法确认号机状态；未显示任何号机或排队。';
    badgeText = '状态读取失败';
    badgeTone = 'danger';
    connectionText = '共享账号站状态读取失败';
  }

  return {
    state,
    loading: false,
    badgeText,
    badgeTone,
    connectionText,
    stateTitle,
    stateDetail,
    sourceLabel: '无（未读取到有效状态）',
    generatedAt: null,
    showServices: false,
    serviceCards: [],
    emptyState: false,
    showUnconnected: true,
    diagnosticLines,
    wiringWarning: null,
  };
}

export function renderServiceCardsHtml(view) {
  if (!view || !view.showServices || !Array.isArray(view.serviceCards)) return '';
  return view.serviceCards.map((card) => {
    const stationsHtml = card.stations.length
      ? `<ul class="cas-stations">${card.stations.map((station) => `
          <li class="cas-station">
            <span class="cas-station-name">${escapeHtml(station.label)}</span>
            <span class="cas-state cas-state--${escapeHtml(station.stateTone)}">${escapeHtml(station.stateLabel)}</span>
          </li>`).join('')}</ul>`
      : '<p class="cas-service-note">该服务有排队记录，但尚未配置号机。</p>';
    return `
      <article class="cas-service" data-service="${escapeHtml(card.key)}" data-status="${escapeHtml(card.statusCode)}">
        <header class="cas-service-head">
          <div class="cas-service-title">
            <h3>${escapeHtml(card.label)}</h3>
            <code>${escapeHtml(card.key)}</code>
          </div>
          <span class="cas-chip cas-chip--${escapeHtml(card.statusTone)}">${escapeHtml(card.statusLabel)}</span>
        </header>
        <dl class="cas-metrics">
          <div><dt>可用</dt><dd>${Number(card.availableCount) || 0}</dd></div>
          <div><dt>排队</dt><dd>${Number(card.queueLength) || 0}</dd></div>
          <div><dt>使用中</dt><dd>${Number(card.inUseCount) || 0}</dd></div>
          <div><dt>号机</dt><dd>${Number(card.totalCount) || 0}</dd></div>
        </dl>
        ${stationsHtml}
      </article>`;
  }).join('');
}

export function renderDiagnosticItemsHtml(view) {
  if (!view || !Array.isArray(view.diagnosticLines) || view.diagnosticLines.length === 0) return '';
  return view.diagnosticLines.map((line) => `<li>${escapeHtml(line)}</li>`).join('');
}

export function renderWiringWarningHtml(view) {
  const warning = view?.wiringWarning;
  if (!warning) return '';
  return `<div class="cas-warning-card" role="status"><strong>${escapeHtml(warning.title)}</strong><p>${escapeHtml(warning.detail)}</p></div>`;
}

export function formatTimestamp(value) {
  if (!value) return '未提供';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
