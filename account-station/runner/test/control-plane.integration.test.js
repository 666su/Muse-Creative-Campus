/**
 * End-to-end tests against the REAL account-station control plane
 * (`../../src/app.js`), with local mock upstream proxy / IP-check target and a
 * fake browser manager. No real network, no real Chrome, no real credentials.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from '../../src/app.js';
import {
  createCaptureLogger,
  createFakeBrowserFactory,
  makeTempDir,
  removeDir,
  startMockIpCheck,
  startMockUpstreamProxy,
  waitFor,
} from '../test-support/helpers.js';
import { RUNNER_VERSION, configSecrets, normalizeConfig } from '../src/config.js';
import { createRunner } from '../src/runner.js';

const ADMIN_TOKEN = 'test-admin-token-not-a-real-credential';
const PROXY_USER = 'proxyuser';
const PROXY_PASS = 'proxypass-super-secret';
const ACCOUNT_SECRET = 'dummy-account-secret-not-real';
const EXPECTED_IP = '203.0.113.10';
const MEMBER_NAME = 'Integration Member';

async function startControlPlane(dataDir) {
  const server = createServer({
    dataDir,
    adminToken: ADMIN_TOKEN,
    sweepIntervalMs: 0,
    leaseTtlMs: 60_000,
    leaseMaxTtlMs: 120_000,
    ipFreshMs: 300_000,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    base,
    async req(method, pathname, { token, body, headers } = {}) {
      const requestHeaders = { ...(headers || {}) };
      if (token !== undefined && token !== null) requestHeaders.Authorization = `Bearer ${token}`;
      if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';
      const response = await fetch(base + pathname, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let json = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return { status: response.status, body: json, text };
    },
    admin(method, pathname, body) {
      return this.req(method, pathname, { token: ADMIN_TOKEN, body });
    },
    close: async () => {
      if (!server.listening) return;
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

async function makeIntegrationEnv(t, { ip = EXPECTED_IP, upstreamMode = 'ok', configOverrides = {}, loops = false } = {}) {
  const dir = makeTempDir('mcc-integration-');
  const cp = await startControlPlane(path.join(dir, 'control-data'));
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  if (upstreamMode !== 'ok') upstream.setMode(upstreamMode);
  const ipCheck = await startMockIpCheck({ ip });

  const stationRes = await cp.admin('POST', '/api/admin/stations', {
    label: 'Google Station 1',
    service: 'google',
    accountLabel: 'google-shared-1@example.invalid',
    expectedIp: EXPECTED_IP,
    accountSecret: ACCOUNT_SECRET,
    proxyUrl: `http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:1`,
  });
  assert.equal(stationRes.status, 201, stationRes.text);
  const station = stationRes.body.station;
  const stationToken = stationRes.body.stationToken;

  const memberRes = await cp.admin('POST', '/api/admin/members', { name: MEMBER_NAME });
  assert.equal(memberRes.status, 201, memberRes.text);
  const memberToken = memberRes.body.token;

  const config = normalizeConfig({
    stationId: station.id,
    stationToken,
    controlPlaneUrl: cp.base,
    browserPath: path.join(dir, 'fake-chrome.exe'),
    profileDir: path.join(dir, 'station', 'profile'),
    localRelayPort: 0,
    upstreamProxyUrl: `http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:${upstream.port}`,
    expectedIp: EXPECTED_IP,
    ipCheckUrl: ipCheck.url,
    remoteDebuggingPort: 9333,
    heartbeatIntervalMs: 60,
    sessionPollIntervalMs: 40,
    verifyTimeoutMs: 2000,
    requestTimeoutMs: 2000,
    ...configOverrides,
  });
  const capture = createCaptureLogger(configSecrets(config));
  const fakeBrowsers = createFakeBrowserFactory();
  const runner = createRunner({
    config,
    logger: capture.logger,
    browserFactory: fakeBrowsers,
    sessionSyncOnHeartbeat: false,
  });

  t.after(async () => {
    try {
      await runner.stop();
    } catch {
      /* ignore */
    }
    await ipCheck.close();
    await upstream.close();
    await cp.close();
    removeDir(dir);
  });

  return { dir, cp, upstream, ipCheck, station, stationToken, memberToken, config, capture, fakeBrowsers, runner };
}

function assertRunnerLogsClean(capture) {
  const text = capture.text();
  assert.equal(text.includes(PROXY_USER), false, 'proxy username must not be logged');
  assert.equal(text.includes(PROXY_PASS), false, 'proxy password must not be logged');
  assert.equal(text.includes(ACCOUNT_SECRET), false, 'account secret must not be logged');
  assert.equal(text.includes(ADMIN_TOKEN), false, 'admin token must not be logged');
}

test('integration: real control plane full lease lifecycle (heartbeat -> lease -> browser -> release)', async (t) => {
  const env = await makeIntegrationEnv(t);
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  assert.equal(env.runner.getState().phase, 'healthy');
  assert.equal(env.runner.getState().heartbeatCount, 1);

  // Heartbeat made the station active with a fresh matching IP.
  const stationsRes = await env.cp.admin('GET', '/api/admin/stations');
  assert.equal(stationsRes.status, 200);
  const view = stationsRes.body.stations.find((s) => s.id === env.station.id);
  assert.equal(view.status, 'active');
  assert.equal(view.observedIp, EXPECTED_IP);
  assert.ok(view.ipVerifiedAt);
  assert.equal(view.heartbeatFresh, true);
  assert.equal(view.assignable, true);
  assert.equal(JSON.stringify(stationsRes.body).includes(ACCOUNT_SECRET), false);
  assert.equal(JSON.stringify(stationsRes.body).includes(PROXY_PASS), false);
  assert.equal(JSON.stringify(stationsRes.body).includes(env.stationToken), false);

  // Member gets a direct grant because the station is verified and free.
  const leaseRes = await env.cp.req('POST', '/api/leases', {
    token: env.memberToken,
    headers: { 'Idempotency-Key': 'integration-key-1' },
    body: { service: 'google', purpose: 'integration test purpose' },
  });
  assert.equal(leaseRes.status, 201, leaseRes.text);
  const lease = leaseRes.body.lease;
  assert.equal(leaseRes.body.station.id, env.station.id);
  assert.ok(lease.id);

  // Runner polls the session, sees the lease and starts the browser for it.
  await env.runner.runSessionCycle();
  let state = env.runner.getState();
  assert.equal(state.lease.id, lease.id);
  assert.equal(state.lease.memberName, MEMBER_NAME);
  assert.equal(state.lease.purpose, 'integration test purpose');
  assert.equal(state.browser.running, true);
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  const descriptorPath = env.config.sessionDescriptorPath;
  assert.equal(fs.existsSync(descriptorPath), true);
  const descriptorText = fs.readFileSync(descriptorPath, 'utf8');
  const descriptor = JSON.parse(descriptorText);
  assert.equal(descriptor.leaseId, lease.id);
  assert.equal(descriptor.memberName, MEMBER_NAME);
  assert.equal(descriptor.cdpEndpoint, 'http://127.0.0.1:9333');
  assert.equal(descriptorText.includes(env.stationToken), false);
  assert.equal(descriptorText.includes(PROXY_PASS), false);

  // Same lease poll is idempotent for the browser.
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);

  // Audit trail reflects verified heartbeat and assignment.
  let audit = await env.cp.admin('GET', '/api/admin/audit?limit=50');
  let actions = audit.body.entries.map((e) => e.action);
  assert.ok(actions.includes('station.heartbeat_verified'));
  assert.ok(actions.includes('lease.assigned'));

  // Member releases; next poll closes the browser and removes the descriptor.
  const releaseRes = await env.cp.req('POST', `/api/leases/${lease.id}/release`, { token: env.memberToken });
  assert.equal(releaseRes.status, 200, releaseRes.text);
  assert.equal(releaseRes.body.released, true);
  await env.runner.runSessionCycle();
  state = env.runner.getState();
  assert.equal(state.lease, null);
  assert.equal(state.browser.running, false);
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(fs.existsSync(descriptorPath), false);

  audit = await env.cp.admin('GET', '/api/admin/audit?limit=50');
  actions = audit.body.entries.map((e) => e.action);
  assert.ok(actions.includes('lease.released'));

  // The station is free and still verified for the next member.
  const session = await env.cp.req('GET', `/api/stations/${env.station.id}/session`, { token: env.stationToken });
  assert.equal(session.status, 200);
  assert.equal(session.body.state, 'free');
  assert.equal(session.body.station.status, 'active');
  assert.equal(session.text.includes(env.stationToken), false);
  assert.equal(session.text.includes(PROXY_PASS), false);
  assert.equal(session.text.includes(ACCOUNT_SECRET), false);

  assertRunnerLogsClean(env.capture);
  assert.equal(env.capture.text().includes(env.stationToken), false, 'station token must never be logged');
  assert.ok(env.capture.events().includes('heartbeat.ok'));
  assert.ok(env.capture.events().includes('browser.started'));
  assert.ok(env.capture.events().includes('browser.closed'));

  await env.runner.stop();
  assert.equal(await env.runner.done, 0);
});

test('integration: egress IP mismatch leaves the real station unconfigured and never grants a lease', async (t) => {
  const env = await makeIntegrationEnv(t, { ip: '198.51.100.77' });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'halted');
  assert.equal(state.haltReason, 'ip_mismatch');
  assert.equal(state.exitCode, 3);
  assert.equal(await env.runner.done, 3);

  const stationsRes = await env.cp.admin('GET', '/api/admin/stations');
  const view = stationsRes.body.stations.find((s) => s.id === env.station.id);
  assert.equal(view.status, 'unconfigured');
  assert.equal(view.observedIp, null);
  assert.equal(view.lastHeartbeatAt, null);
  assert.equal(view.assignable, false);

  // A member asking for google is queued (202), not granted a station.
  const leaseRes = await env.cp.req('POST', '/api/leases', {
    token: env.memberToken,
    headers: { 'Idempotency-Key': 'integration-key-mismatch' },
    body: { service: 'google', purpose: 'should queue' },
  });
  assert.equal(leaseRes.status, 202, leaseRes.text);
  assert.equal(leaseRes.body.state, 'waiting');

  const audit = await env.cp.admin('GET', '/api/admin/audit?limit=100');
  const actions = audit.body.entries.map((e) => e.action);
  assert.equal(actions.includes('station.heartbeat_verified'), false);
  assert.equal(actions.includes('station.ip_mismatch'), false, 'runner must not send a mismatched heartbeat');
});

test('integration: upstream failure produces no heartbeat; recovery verifies the real station', async (t) => {
  const env = await makeIntegrationEnv(t, { upstreamMode: 'close' });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  let state = env.runner.getState();
  assert.equal(state.phase, 'verifying');
  assert.equal(state.heartbeatCount, 0);

  let stationsRes = await env.cp.admin('GET', '/api/admin/stations');
  let view = stationsRes.body.stations.find((s) => s.id === env.station.id);
  assert.equal(view.status, 'unconfigured');
  assert.equal(view.lastHeartbeatAt, null);

  env.upstream.setMode('ok');
  await env.runner.runHeartbeatCycle();
  state = env.runner.getState();
  assert.equal(state.phase, 'healthy');
  assert.equal(state.heartbeatCount, 1);
  stationsRes = await env.cp.admin('GET', '/api/admin/stations');
  view = stationsRes.body.stations.find((s) => s.id === env.station.id);
  assert.equal(view.status, 'active');
  assert.equal(view.observedIp, EXPECTED_IP);
  assert.equal(view.assignable, true);

  const audit = await env.cp.admin('GET', '/api/admin/audit?limit=100');
  const verified = audit.body.entries.filter((e) => e.action === 'station.heartbeat_verified');
  assert.equal(verified.length, 1);
  assertRunnerLogsClean(env.capture);
});

test('integration: admin disabling the station halts the runner on the next session poll (exit 6)', async (t) => {
  const env = await makeIntegrationEnv(t);
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  assert.equal(env.runner.getState().phase, 'healthy');

  const leaseRes = await env.cp.req('POST', '/api/leases', {
    token: env.memberToken,
    headers: { 'Idempotency-Key': 'integration-key-disable' },
    body: { service: 'google', purpose: 'disable test' },
  });
  assert.equal(leaseRes.status, 201, leaseRes.text);
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), true);

  const disableRes = await env.cp.admin('PATCH', `/api/admin/stations/${env.station.id}`, { status: 'disabled' });
  assert.equal(disableRes.status, 200, disableRes.text);
  assert.equal(disableRes.body.station.status, 'disabled');

  await env.runner.runSessionCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'halted');
  assert.equal(state.haltReason, 'station_disabled');
  assert.equal(state.exitCode, 6);
  assert.equal(state.browser.running, false);
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.equal(await env.runner.done, 6);

  const before = env.capture.events().filter((e) => e === 'heartbeat.ok').length;
  await env.runner.runHeartbeatCycle();
  const after = env.capture.events().filter((e) => e === 'heartbeat.ok').length;
  assert.equal(after, before, 'no heartbeat after observing disabled status');
});

test('integration: timer loops keep the real station heartbeat fresh', async (t) => {
  const env = await makeIntegrationEnv(t, { configOverrides: { heartbeatIntervalMs: 50, sessionPollIntervalMs: 40 } });
  await env.runner.start({ startLoops: true, initialCycles: true });
  await waitFor(() => env.runner.getState().heartbeatCount >= 3, { timeoutMs: 3000 });
  const state = env.runner.getState();
  assert.equal(state.phase, 'healthy');
  assert.equal(state.observedIp, EXPECTED_IP);
  assert.ok(state.heartbeatCount >= 3);
  assert.ok(state.sessionPollFailures === 0);

  const audit = await env.cp.admin('GET', '/api/admin/audit?limit=100');
  const verified = audit.body.entries.filter((e) => e.action === 'station.heartbeat_verified');
  assert.ok(verified.length >= 3, `expected >= 3 verified heartbeats, got ${verified.length}`);

  const stationsRes = await env.cp.admin('GET', '/api/admin/stations');
  const view = stationsRes.body.stations.find((s) => s.id === env.station.id);
  assert.equal(view.status, 'active');
  assert.equal(view.heartbeatFresh, true);
  assert.equal(view.agentVersion, RUNNER_VERSION);

  await env.runner.stop();
  assert.equal(await env.runner.done, 0);
  assert.equal(env.runner.getState().phase, 'stopped');
  assertRunnerLogsClean(env.capture);
});
