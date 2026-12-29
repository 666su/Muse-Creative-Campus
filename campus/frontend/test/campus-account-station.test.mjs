/**
 * Standalone shared account-station page contract tests.
 *
 * Run directly:
 *   node --test campus/frontend/test/campus-account-station.test.mjs
 *
 * Uses only the two read-only status endpoints, synthetic loopback servers and
 * a browserless DOM/fetch stub. No real accounts, credentials, admin APIs or
 * browser/debug permissions are involved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCOUNT_STATION_ENDPOINTS,
  buildAccountStationView,
  describeEndpointResult,
  escapeHtml,
  formatTimestamp,
  parseServicesPayload,
  renderDiagnosticItemsHtml,
  renderServiceCardsHtml,
  renderWiringWarningHtml,
} from '../campus-account-station-core.js';
import {
  bootAccountStation,
  loadAccountStationData,
  requestJson,
} from '../campus-account-station.js';
import { createServer as createCampusBackend } from '../../backend/src/app.js';
import { createCampusHost } from '../../host/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');
const ADMIN = 'test-admin-account-station-0123456789abcdef';

function endpointResult(status, json, error = null) {
  const ok = status >= 200 && status < 300;
  return { ok, status, json, error: error ?? (ok ? null : 'http_error') };
}

test('static page contract: standalone, read-only, no credentials or dead action buttons', () => {
  const html = fs.readFileSync(path.join(frontendDir, 'campus-account-station.html'), 'utf8');
  const css = fs.readFileSync(path.join(frontendDir, 'campus-account-station.css'), 'utf8');
  const js = fs.readFileSync(path.join(frontendDir, 'campus-account-station.js'), 'utf8');
  const core = fs.readFileSync(path.join(frontendDir, 'campus-account-station-core.js'), 'utf8');

  assert.match(html, /<title>共享账号站 · Muse Creative Campus<\/title>/);
  assert.match(html, /data-account-station/);
  assert.match(html, /href="\/campus-account-station\.css"/);
  assert.match(html, /src="\/campus-account-station\.js"/);
  for (const id of [
    'account-station-page', 'station-badge', 'connection', 'refresh-status', 'state-banner',
    'state-title', 'state-detail', 'source-detail', 'generated-at', 'wiring-warning',
    'empty-state', 'unconnected-state', 'diagnostics', 'services-section', 'service-list',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  }
  assert.equal(
    (html.match(/暂无可借用的公共账号，管理员配置号机并通过校验后会显示在这里/g) || []).length,
    1,
    'empty state sentence should appear once',
  );
  assert.match(html, /个人 Muse 账号请在桌面端「账号管理」中管理。/);
  assert.match(html, /<details class="cas-panel cas-details cas-details-panel">/);
  assert.match(html, /<summary>技术说明与安全配置<\/summary>/);
  assert.match(html, /未配置任何号机/);
  assert.match(html, /站点未连接/);
  assert.match(html, /Google \/ Microsoft \/ GitHub/);
  assert.match(html, /1 账号 ↔ 1 号机 ↔ 1 固定出口 IP/);
  assert.match(html, /产品配置目标/);
  assert.match(html, /可用状态以站点校验为准/);
  assert.match(html, /不会回退直连/);
  assert.match(html, /backend 已清洗的摘要/);
  assert.match(html, /只投影并转义必要字段/);
  assert.match(html, /不发送令牌/);
  assert.doesNotMatch(html, /自动下线|不会自动切换到其他 IP/);
  const detailsIndex = html.indexOf('<details');
  assert.ok(detailsIndex > 0);
  assert.ok(html.indexOf('/api/campus/account-station') > detailsIndex, 'API path belongs in collapsed details');
  assert.ok(html.indexOf('/api/account-station/status') > detailsIndex, 'fallback API path belongs in collapsed details');
  const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
  assert.doesNotMatch(footer, /\/api\//);
  assert.match(html, /id="state-detail"><\/p>/);
  assert.match(html, /普通浏览器中本页保持只读/);

  // The static page stays read-only: only the refresh button and no forms,
  // inputs, passwords or admin/borrow buttons in the HTML itself. The desktop
  // admin console is mounted dynamically from the preload bridge module.
  assert.equal((html.match(/<button\b/g) || []).length, 1, 'page must only expose the refresh button');
  assert.match(html, /<button id="refresh-status"/);
  assert.doesNotMatch(html, /<input\b|<form\b|type="password"/i);
  assert.doesNotMatch(html, /<button[^>]*(?:data-panel|data-action|借用|登录)/i);

  assert.match(css, /\.cas-service/);
  assert.match(css, /@media \(max-width: 760px\)/);
  assert.match(js, /credentials: 'omit'/);
  assert.match(js, /redirect: 'error'/);
  assert.match(js, /method: 'GET'/);
  assert.doesNotMatch(js, /\/api\/admin|Authorization|Bearer|localStorage|sessionStorage|document\.cookie/i);
  assert.doesNotMatch(core, /fetch\s*\(|XMLHttpRequest/);

  const admin = fs.readFileSync(path.join(frontendDir, 'campus-account-station-admin.js'), 'utf8');
  assert.match(admin, /window\.campusDesktop\?\.station/);
  assert.doesNotMatch(admin, /\/api\/admin|Authorization|Bearer|ipcRenderer|require\(|localStorage|sessionStorage|document\.cookie/i);
  assert.doesNotMatch(admin, /adminToken|operator\.token|proxyUrl\s*=\s*['"]http/i);
});

test('parseServicesPayload validates, sanitizes, sorts known services and drops unsafe entries', () => {
  const payload = JSON.parse(
    '{"available":true,"generatedAt":"2026-12-27T15:13:09.775Z","secret":"drop-me","services":{'
    + '"github":{"queueLength":0,"stations":[{"id":"stn_gh","label":"GitHub 号机","state":"offline","ip":"203.0.113.5"}]},'
    + '"google":{"queueLength":2,"extra":"drop","stations":['
    + '{"id":"stn_g1","label":"Google 号机 1","state":"free","accountSecret":"nope"},'
    + '{"id":"stn_g2","label":"Google 号机 2","state":"in_use"},'
    + '{"bad":true}]},'
    + '"microsoft":{"queueLength":1,"stations":[]},'
    + '"__proto__":{"queueLength":1,"stations":[]},'
    + '"bad name!":{"queueLength":1,"stations":[]},'
    + '"zeta":{"queueLength":0,"stations":[{"id":"stn_z","label":"Z","state":"free"}]}}}',
  );
  const parsed = parseServicesPayload(payload, { requireAvailable: true });
  assert.equal(parsed.generatedAt, '2026-12-27T15:13:09.775Z');
  assert.deepEqual(parsed.services.map((s) => s.key), ['google', 'microsoft', 'github', 'zeta']);
  assert.deepEqual(parsed.services[0], {
    key: 'google',
    label: 'Google',
    queueLength: 2,
    stations: [
      { id: 'stn_g1', label: 'Google 号机 1', state: 'free' },
      { id: 'stn_g2', label: 'Google 号机 2', state: 'in_use' },
    ],
  });
  assert.equal(parsed.services[1].label, 'Microsoft');
  assert.equal(parsed.services[2].label, 'GitHub');
  assert.equal(parsed.services[3].label, 'zeta');
  assert.ok(!JSON.stringify(parsed).includes('drop-me'));
  assert.ok(!JSON.stringify(parsed).includes('203.0.113.5'));
  assert.ok(!JSON.stringify(parsed).includes('nope'));

  assert.equal(parseServicesPayload({ available: false, services: {} }, { requireAvailable: true }), null);
  assert.equal(parseServicesPayload(null), null);
  assert.equal(parseServicesPayload({ available: true, services: [] }), null);
  assert.deepEqual(parseServicesPayload({ services: {} }), { generatedAt: null, services: [] });
  assert.equal(escapeHtml('<img src=x onerror="a&b">'), '&lt;img src=x onerror=&quot;a&amp;b&quot;&gt;');
});

test('view distinguishes connected-empty, summary-unwired fallback, station-down and real data', () => {
  // 49623: /api/campus/account-station returns available:true, services:{}.
  const connectedEmpty = buildAccountStationView({
    summary: endpointResult(200, {
      available: true,
      generatedAt: '2026-12-27T15:13:09.775Z',
      services: {},
    }),
    hostStatus: null,
  });
  assert.equal(connectedEmpty.state, 'unconfigured');
  assert.equal(connectedEmpty.stateTitle, '未配置任何号机');
  assert.equal(connectedEmpty.badgeText, '站点已连接 · 未配置号机');
  assert.equal(connectedEmpty.emptyState, true);
  assert.equal(connectedEmpty.showServices, false);
  assert.equal(connectedEmpty.showUnconnected, false);
  assert.equal(connectedEmpty.wiringWarning, null);
  assert.equal(connectedEmpty.sourceLabel, '园区汇总摘要');
  assert.equal(connectedEmpty.stateDetail, '');

  // 47964-like: summary is available:false but Host proxy returns 200 empty.
  const summaryUnwired = buildAccountStationView({
    summary: endpointResult(200, { available: false }),
    hostStatus: endpointResult(200, { generatedAt: '2026-12-27T15:13:09.775Z', services: {} }),
  });
  assert.equal(summaryUnwired.state, 'unconfigured');
  assert.equal(summaryUnwired.emptyState, true);
  assert.equal(summaryUnwired.wiringWarning?.code, 'summary_unwired');
  assert.equal(summaryUnwired.sourceLabel, 'Host 只读代理');
  assert.doesNotMatch(summaryUnwired.wiringWarning.detail, /\/api\//);
  assert.match(renderWiringWarningHtml(summaryUnwired), /园区汇总接口未接线/);

  // Station down: summary unavailable + Host proxy 502.
  const down = buildAccountStationView({
    summary: endpointResult(200, { available: false }),
    hostStatus: endpointResult(502, { error: 'campus service unavailable', detail: 'ECONNREFUSED' }),
  });
  assert.equal(down.state, 'unconnected');
  assert.equal(down.stateTitle, '站点未连接');
  assert.equal(down.emptyState, false);
  assert.equal(down.showUnconnected, true);
  assert.ok(down.diagnosticLines.some((line) => line.includes('available:false')));
  assert.ok(down.diagnosticLines.some((line) => line.includes('502') && line.includes('ECONNREFUSED')));
  assert.match(renderDiagnosticItemsHtml(down), /ECONNREFUSED/);

  // Missing routes are reported as unavailable, not as an empty connected station.
  const missing = buildAccountStationView({
    summary: endpointResult(404, { error: 'not found' }),
    hostStatus: endpointResult(404, { error: 'not found' }),
  });
  assert.equal(missing.state, 'interface_missing');
  assert.equal(missing.stateTitle, '状态接口不可用');
  assert.equal(missing.emptyState, false);

  // 200 with a non-status payload is not treated as connected.
  const invalid = buildAccountStationView({
    summary: endpointResult(200, { available: false }),
    hostStatus: endpointResult(200, { services: [] }),
  });
  assert.equal(invalid.state, 'invalid_status');
  assert.equal(invalid.stateTitle, '站点状态无法识别');

  // Both read-only endpoints unreachable at the network level.
  const networkDown = buildAccountStationView({
    summary: { ok: false, status: 0, json: null, error: 'TypeError' },
    hostStatus: { ok: false, status: 0, json: null, error: 'TypeError' },
  });
  assert.equal(networkDown.state, 'unconnected');
  assert.match(renderDiagnosticItemsHtml(networkDown), /请求失败/);

  const loading = buildAccountStationView({ phase: 'loading' });
  assert.equal(loading.state, 'loading');
  assert.equal(loading.showServices, false);
  assert.equal(describeEndpointResult(endpointResult(200, { available: false })), 'HTTP 200（available:false）');
  assert.equal(formatTimestamp(null), '未提供');
});

test('service cards show Google/Microsoft/GitHub availability and queue only when data exists', () => {
  const view = buildAccountStationView({
    summary: endpointResult(200, {
      available: true,
      generatedAt: '2026-12-27T15:13:09.775Z',
      services: {
        google: {
          queueLength: 2,
          stations: [
            { id: 'g1', label: 'Google 号机 1', state: 'free' },
            { id: 'g2', label: 'Google 号机 2', state: 'in_use' },
          ],
        },
        microsoft: {
          queueLength: 1,
          stations: [{ id: 'm1', label: 'Microsoft 号机 1', state: 'queued' }],
        },
        github: {
          queueLength: 0,
          stations: [
            { id: 'h1', label: 'GitHub 号机 1', state: 'blocked' },
            { id: 'h2', label: 'GitHub 号机 2', state: 'offline' },
          ],
        },
      },
    }),
    hostStatus: null,
  });
  assert.equal(view.state, 'available');
  assert.equal(view.stateTitle, '有可用号机 · 另有排队');
  assert.equal(view.badgeText, '站点已连接 · 有可用');
  assert.equal(view.showServices, true);
  assert.equal(view.emptyState, false);
  assert.deepEqual(view.serviceCards.map((card) => card.key), ['google', 'microsoft', 'github']);
  assert.equal(view.serviceCards[0].availableCount, 1);
  assert.equal(view.serviceCards[0].queueLength, 2);
  assert.equal(view.serviceCards[0].inUseCount, 1);
  assert.equal(view.serviceCards[0].totalCount, 2);
  assert.equal(view.serviceCards[1].statusCode, 'queue');
  assert.equal(view.serviceCards[2].statusCode, 'no_available');

  const html = renderServiceCardsHtml(view);
  assert.match(html, /Google/);
  assert.match(html, /Microsoft/);
  assert.match(html, /GitHub/);
  assert.match(html, /空闲可用/);
  assert.match(html, /使用中/);
  assert.match(html, /已阻断（IP 不匹配）/);
  assert.match(html, /排队/);

  const queueOnly = buildAccountStationView({
    summary: endpointResult(200, {
      available: true,
      generatedAt: null,
      services: { google: { queueLength: 3, stations: [] } },
    }),
  });
  assert.equal(queueOnly.state, 'queue');
  assert.equal(queueOnly.stateTitle, '排队中 · 暂无可用号机');
  assert.equal(queueOnly.serviceCards[0].statusCode, 'queue');
  assert.equal(queueOnly.serviceCards[0].availableCount, 0);
  assert.match(renderServiceCardsHtml(queueOnly), /尚未配置号机/);

  const inUseOnly = buildAccountStationView({
    summary: endpointResult(200, {
      available: true,
      services: { microsoft: { queueLength: 0, stations: [{ id: 'm1', label: 'M1', state: 'in_use' }] } },
    }),
  });
  assert.equal(inUseOnly.state, 'in_use');
  assert.equal(inUseOnly.stateTitle, '号机使用中 · 暂无可用');

  const offlineOnly = buildAccountStationView({
    summary: endpointResult(200, {
      available: true,
      services: { github: { queueLength: 0, stations: [{ id: 'h1', label: 'H1', state: 'offline' }] } },
    }),
  });
  assert.equal(offlineOnly.state, 'no_available');
  assert.equal(offlineOnly.stateTitle, '已配置号机 · 暂无可用');

  const escaped = buildAccountStationView({
    summary: endpointResult(200, {
      available: true,
      services: {
        google: {
          queueLength: 0,
          stations: [{ id: 'g1', label: '<script>alert(1)</script>', state: 'free' }],
        },
      },
    }),
  });
  const escapedHtml = renderServiceCardsHtml(escaped);
  assert.ok(!escapedHtml.includes('<script>'));
  assert.match(escapedHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

function makeElement(id, initial = {}) {
  const listeners = new Map();
  const element = {
    id,
    hidden: Boolean(initial.hidden),
    disabled: Boolean(initial.disabled),
    textContent: initial.textContent ?? '',
    innerHTML: '',
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener() {},
    click() {
      for (const fn of listeners.get('click') || []) fn({ preventDefault() {} });
    },
    _listeners: listeners,
  };
  return element;
}

function installDom() {
  const hiddenIds = new Set(['wiring-warning', 'empty-state', 'unconnected-state', 'diagnostics', 'services-section', 'service-list']);
  const ids = [
    'station-badge', 'connection', 'state-banner', 'state-title', 'state-detail',
    'source-detail', 'generated-at', 'wiring-warning', 'empty-state', 'unconnected-state',
    'diagnostics', 'services-section', 'service-list', 'refresh-status',
  ];
  const elements = new Map(ids.map((id) => [id, makeElement(id, { hidden: hiddenIds.has(id) })]));
  const body = { dataset: {} };
  const document = {
    body,
    getElementById(id) { return elements.get(id) || null; },
    addEventListener() {},
  };
  return { document, elements, body };
}

function makeFetch(routes, calls) {
  return async (url, init = {}) => {
    calls.push({ url, init });
    const route = routes[url];
    if (route === undefined) {
      return { ok: false, status: 404, text: async () => JSON.stringify({ error: 'not found' }) };
    }
    const out = typeof route === 'function' ? await route(url, init) : route;
    if (out.throw) throw out.throw;
    return {
      ok: out.status >= 200 && out.status < 300,
      status: out.status,
      text: async () => (typeof out.body === 'string' ? out.body : JSON.stringify(out.body)),
    };
  };
}

test('browserless boot renders the 49623 connected-empty state without requesting the fallback', async () => {
  const { document, elements, body } = installDom();
  const calls = [];
  const fetchImpl = makeFetch({
    [ACCOUNT_STATION_ENDPOINTS.summary]: {
      status: 200,
      body: { available: true, generatedAt: '2026-12-27T15:13:09.775Z', services: {} },
    },
  }, calls);
  const controller = bootAccountStation({ document, fetchImpl });
  await controller.ready;

  assert.equal(body.dataset.state, 'unconfigured');
  assert.equal(elements.get('state-title').textContent, '未配置任何号机');
  assert.equal(elements.get('station-badge').textContent, '站点已连接 · 未配置号机');
  assert.equal(elements.get('empty-state').hidden, false);
  assert.equal(elements.get('services-section').hidden, true);
  assert.equal(elements.get('wiring-warning').hidden, true);
  assert.equal(elements.get('unconnected-state').hidden, true);
  assert.equal(elements.get('diagnostics').hidden, true);
  assert.equal(elements.get('state-detail').textContent, '');
  assert.equal(elements.get('state-detail').hidden, true);
  assert.match(elements.get('source-detail').textContent, /园区汇总摘要/);
  assert.doesNotMatch(elements.get('source-detail').textContent, /\/api\//);
  assert.match(elements.get('generated-at').textContent, /2026-12-27/);
  assert.equal(elements.get('refresh-status').disabled, false);
  assert.equal(elements.get('refresh-status').textContent, '刷新状态');
  assert.equal(elements.get('refresh-status')._listeners.get('click').length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/campus/account-station');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.redirect, 'error');
  assert.equal(calls[0].init.headers.authorization, undefined);
});

test('browserless boot distinguishes the old-wiring fallback, station down and live data', async () => {
  // 47964-like: summary available:false + Host proxy 200 empty.
  {
    const { document, elements, body } = installDom();
    const calls = [];
    const fetchImpl = makeFetch({
      [ACCOUNT_STATION_ENDPOINTS.summary]: { status: 200, body: { available: false } },
      [ACCOUNT_STATION_ENDPOINTS.hostStatus]: {
        status: 200,
        body: { generatedAt: '2026-12-27T15:13:09.775Z', services: {} },
      },
    }, calls);
    const controller = bootAccountStation({ document, fetchImpl });
    await controller.ready;
    assert.equal(calls.length, 2);
    assert.equal(calls[1].url, '/api/account-station/status');
    assert.equal(body.dataset.state, 'unconfigured');
    assert.equal(elements.get('state-title').textContent, '未配置任何号机');
    assert.notEqual(elements.get('state-title').textContent, '站点未连接');
    assert.equal(elements.get('empty-state').hidden, false);
    assert.equal(elements.get('wiring-warning').hidden, false);
    assert.match(elements.get('wiring-warning').innerHTML, /园区汇总接口未接线/);
    assert.match(elements.get('source-detail').textContent, /Host 只读代理/);
    assert.doesNotMatch(elements.get('source-detail').textContent, /\/api\//);
  }

  // Station control plane down.
  {
    const { document, elements, body } = installDom();
    const calls = [];
    const fetchImpl = makeFetch({
      [ACCOUNT_STATION_ENDPOINTS.summary]: { status: 200, body: { available: false } },
      [ACCOUNT_STATION_ENDPOINTS.hostStatus]: {
        status: 502,
        body: { error: 'campus service unavailable', detail: 'ECONNREFUSED' },
      },
    }, calls);
    const controller = bootAccountStation({ document, fetchImpl });
    await controller.ready;
    assert.equal(body.dataset.state, 'unconnected');
    assert.equal(elements.get('state-title').textContent, '站点未连接');
    assert.equal(elements.get('empty-state').hidden, true);
    assert.equal(elements.get('unconnected-state').hidden, false);
    assert.equal(elements.get('diagnostics').hidden, false);
    assert.match(elements.get('diagnostics').innerHTML, /502/);
    assert.match(elements.get('diagnostics').innerHTML, /ECONNREFUSED/);
    assert.equal(elements.get('station-badge').textContent, '站点未连接');
  }

  // Fallback projection only keeps required fields and escapes station labels.
  {
    const { document, elements, body } = installDom();
    const calls = [];
    const fetchImpl = makeFetch({
      [ACCOUNT_STATION_ENDPOINTS.summary]: {
        status: 200,
        body: { available: false, secret: 'summary-secret' },
      },
      [ACCOUNT_STATION_ENDPOINTS.hostStatus]: {
        status: 200,
        body: {
          generatedAt: '2026-12-27T15:13:09.775Z',
          secret: 'host-secret',
          services: {
            google: {
              queueLength: 1,
              extra: 'drop-me',
              stations: [{
                id: 'g1',
                label: '<img src=x onerror=alert(1)>',
                state: 'free',
                accountSecret: 'nope',
                proxyUrl: 'http://should-not-appear.example',
              }],
            },
          },
        },
      },
    }, calls);
    const controller = bootAccountStation({ document, fetchImpl });
    await controller.ready;
    assert.equal(calls.length, 2);
    assert.equal(body.dataset.state, 'available');
    assert.equal(elements.get('wiring-warning').hidden, false);
    const cardsHtml = elements.get('service-list').innerHTML;
    assert.match(cardsHtml, /&lt;img src=x onerror=alert\(1\)&gt;/);
    assert.ok(!cardsHtml.includes('<img'));
    assert.ok(!cardsHtml.includes('nope'));
    assert.ok(!cardsHtml.includes('proxyUrl'));
    assert.ok(!cardsHtml.includes('host-secret'));
    assert.ok(!cardsHtml.includes('summary-secret'));
    assert.ok(!cardsHtml.includes('drop-me'));
  }

  // Real data appears only when the API returns it, and refresh re-reads it.
  {
    const { document, elements, body } = installDom();
    const calls = [];
    const routes = {
      [ACCOUNT_STATION_ENDPOINTS.summary]: {
        status: 200,
        body: { available: true, generatedAt: '2026-12-27T15:13:09.775Z', services: {} },
      },
    };
    const fetchImpl = makeFetch(routes, calls);
    const controller = bootAccountStation({ document, fetchImpl });
    await controller.ready;
    assert.equal(body.dataset.state, 'unconfigured');
    assert.equal(elements.get('services-section').hidden, true);

    routes[ACCOUNT_STATION_ENDPOINTS.summary] = {
      status: 200,
      body: {
        available: true,
        generatedAt: '2026-12-27T15:14:00.000Z',
        services: {
          google: {
            queueLength: 1,
            stations: [
              { id: 'g1', label: 'Google 号机 1', state: 'free' },
              { id: 'g2', label: 'Google 号机 2', state: 'in_use' },
            ],
          },
          microsoft: { queueLength: 0, stations: [{ id: 'm1', label: 'Microsoft 号机 1', state: 'offline' }] },
          github: { queueLength: 0, stations: [{ id: 'h1', label: 'GitHub 号机 1', state: 'blocked' }] },
        },
      },
    };
    await controller.refresh();
    assert.equal(calls.length, 2);
    assert.equal(body.dataset.state, 'available');
    assert.equal(elements.get('state-title').textContent, '有可用号机 · 另有排队');
    assert.equal(elements.get('services-section').hidden, false);
    assert.equal(elements.get('service-list').hidden, false);
    assert.equal(elements.get('empty-state').hidden, true);
    assert.match(elements.get('service-list').innerHTML, /Google/);
    assert.match(elements.get('service-list').innerHTML, /Microsoft/);
    assert.match(elements.get('service-list').innerHTML, /GitHub/);
    assert.match(elements.get('service-list').innerHTML, /空闲可用/);
    assert.match(elements.get('service-list').innerHTML, /已阻断（IP 不匹配）/);
  }

  // Network failures never become an empty/available station.
  {
    const { document, elements, body } = installDom();
    const calls = [];
    const fetchImpl = makeFetch({
      [ACCOUNT_STATION_ENDPOINTS.summary]: { throw: new TypeError('fetch failed') },
      [ACCOUNT_STATION_ENDPOINTS.hostStatus]: { throw: new TypeError('fetch failed') },
    }, calls);
    const controller = bootAccountStation({ document, fetchImpl });
    await controller.ready;
    assert.equal(body.dataset.state, 'unconnected');
    assert.equal(elements.get('state-title').textContent, '站点未连接');
    assert.equal(elements.get('empty-state').hidden, true);
    assert.match(elements.get('diagnostics').innerHTML, /请求失败/);
  }
});

test('requestJson and loadAccountStationData only use same-origin read-only GET endpoints', async () => {
  const calls = [];
  const fetchImpl = makeFetch({
    [ACCOUNT_STATION_ENDPOINTS.summary]: { status: 200, body: { available: true, services: {} } },
  }, calls);
  const data = await loadAccountStationData(fetchImpl);
  assert.equal(data.summary.ok, true);
  assert.equal(data.hostStatus, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
  assert.deepEqual(calls[0].init.headers, { accept: 'application/json' });

  const bad = await requestJson(
    async () => ({ ok: true, status: 200, text: async () => 'not-json' }),
    ACCOUNT_STATION_ENDPOINTS.summary,
  );
  assert.equal(bad.ok, true);
  assert.equal(bad.json, null);
  assert.equal(bad.error, 'invalid_json');
  const missing = await requestJson(undefined, '/x');
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'disallowed_target');

  // Only the two fixed same-origin read-only endpoints are allowed.
  let disallowedCalls = 0;
  const disallowedFetch = async () => { disallowedCalls += 1; return { ok: true, status: 200, text: async () => '{}' }; };
  for (const target of [
    'http://evil.example/api/status',
    '//evil.example/api/status',
    '/api/admin/stations',
    '/api/campus/account-station?url=http://evil.example',
    '/api/account-station/status/extra',
  ]) {
    const res = await requestJson(disallowedFetch, target);
    assert.equal(res.ok, false, target);
    assert.equal(res.error, 'disallowed_target', target);
  }
  assert.equal(disallowedCalls, 0);
});

test('running host/backend wiring serves the page and distinguishes connected-empty from station down', async () => {
  const mockStation = http.createServer((req, res) => {
    if (req.url !== '/api/status') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ generatedAt: '2026-12-27T15:13:09.775Z', services: {} }));
  });
  await new Promise((resolve) => mockStation.listen(0, '127.0.0.1', resolve));
  const stationUrl = `http://127.0.0.1:${mockStation.address().port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-account-station-test-'));
  const backend = createCampusBackend({
    adminToken: ADMIN,
    dataDir,
    accountStationUrl: stationUrl,
    stationCacheMs: 0,
    env: {},
    officeSource: 'unconfigured',
  });
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve));
  const backendUrl = `http://127.0.0.1:${backend.address().port}`;
  const host = createCampusHost({
    frontendDir,
    publicDir: path.join(projectRoot, 'public'),
    backendUrl,
    stationUrl,
  });
  await new Promise((resolve) => host.listen(0, '127.0.0.1', resolve));
  const hostUrl = `http://127.0.0.1:${host.address().port}`;

  try {
    const page = await fetch(`${hostUrl}/campus-account-station.html`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') || '', /text\/html/);
    const pageText = await page.text();
    assert.match(pageText, /共享账号站/);
    assert.match(pageText, /暂无可借用的公共账号，管理员配置号机并通过校验后会显示在这里/);
    assert.match(pageText, /个人 Muse 账号请在桌面端「账号管理」中管理。/);

    const summaryUp = await fetch(`${hostUrl}/api/campus/account-station`);
    assert.equal(summaryUp.status, 200);
    const summaryUpJson = await summaryUp.json();
    assert.deepEqual(summaryUpJson.services, {});
    assert.equal(summaryUpJson.available, true);
    assert.equal(buildAccountStationView({ summary: endpointResult(200, summaryUpJson) }).state, 'unconfigured');

    const hostStatusUp = await fetch(`${hostUrl}/api/account-station/status`);
    assert.equal(hostStatusUp.status, 200);
    const hostStatusUpJson = await hostStatusUp.json();
    assert.deepEqual(hostStatusUpJson.services, {});

    // The Host station-status route is read-only; non-GET methods are rejected.
    const post = await fetch(`${hostUrl}/api/account-station/status`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.deepEqual(await post.json(), { error: 'method not allowed' });

    // Stop the account station control plane.
    mockStation.closeAllConnections?.();
    await new Promise((resolve) => mockStation.close(resolve));

    const summaryDown = await fetch(`${hostUrl}/api/campus/account-station`);
    assert.equal(summaryDown.status, 200);
    assert.deepEqual(await summaryDown.json(), { available: false });

    const hostStatusDown = await fetch(`${hostUrl}/api/account-station/status`);
    assert.equal(hostStatusDown.status, 502);
    const hostStatusDownJson = await hostStatusDown.json();
    assert.equal(hostStatusDownJson.error, 'campus service unavailable');
    assert.ok(typeof hostStatusDownJson.detail === 'string' && hostStatusDownJson.detail.length > 0);

    const downView = buildAccountStationView({
      summary: endpointResult(200, { available: false }),
      hostStatus: endpointResult(502, hostStatusDownJson),
    });
    assert.equal(downView.state, 'unconnected');
    assert.equal(downView.stateTitle, '站点未连接');
    assert.equal(downView.emptyState, false);
  } finally {
    host.closeAllConnections?.();
    await new Promise((resolve) => host.close(resolve));
    backend.closeAllConnections?.();
    await new Promise((resolve) => backend.close(resolve));
    if (mockStation.listening) {
      mockStation.closeAllConnections?.();
      await new Promise((resolve) => mockStation.close(resolve));
    }
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
