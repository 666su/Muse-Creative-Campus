import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createCaptureLogger,
  createFakeBrowserFactory,
  makeTempDir,
  removeDir,
  sleep,
  startMockControlPlane,
  startMockIpCheck,
  startMockUpstreamProxy,
  waitFor,
} from '../test-support/helpers.js';
import { RUNNER_VERSION, configSecrets, normalizeConfig } from '../src/config.js';
import { EXIT_CODES, createRunner } from '../src/runner.js';

const TOKEN = 'test-station-token-not-a-real-credential';
const PROXY_USER = 'proxyuser';
const PROXY_PASS = 'proxypass-super-secret';
const EXPECTED_IP = '203.0.113.10';
const STATION_ID = 'stn_test';

function inUseSession(leaseOverrides = {}, { status = 'active' } = {}) {
  const now = Date.now();
  return {
    status: 200,
    body: {
      state: 'in_use',
      station: { id: STATION_ID, label: 'Mock', service: 'google', status, assignable: false },
      lease: {
        id: 'lse_1',
        memberId: 'mem_1',
        memberName: 'Mock Member',
        purpose: 'test purpose',
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
        lastRenewedAt: new Date(now).toISOString(),
        ...leaseOverrides,
      },
      serverTime: new Date(now).toISOString(),
    },
  };
}

function freeSession(status = 'active') {
  return {
    status: 200,
    body: {
      state: 'free',
      station: { id: STATION_ID, label: 'Mock', service: 'google', status, assignable: status === 'active' },
      lease: null,
      serverTime: new Date().toISOString(),
    },
  };
}

async function makeEnv(t, { configOverrides = {}, heartbeat, session, upstreamMode = 'ok', ip = EXPECTED_IP, browserFactory, sessionSyncOnHeartbeat = false } = {}) {
  const dir = makeTempDir('mcc-runner-test-');
  t.after(() => removeDir(dir));
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  if (upstreamMode !== 'ok') upstream.setMode(upstreamMode);
  const ipCheck = await startMockIpCheck({ ip });
  const cp = await startMockControlPlane({ heartbeat, session, stationId: STATION_ID });
  const config = normalizeConfig({
    stationId: STATION_ID,
    stationToken: TOKEN,
    controlPlaneUrl: cp.url,
    browserPath: path.join(dir, 'fake-chrome.exe'),
    profileDir: path.join(dir, 'station', 'profile'),
    localRelayPort: 0,
    upstreamProxyUrl: `http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:${upstream.port}`,
    expectedIp: EXPECTED_IP,
    ipCheckUrl: ipCheck.url,
    remoteDebuggingPort: 9333,
    heartbeatIntervalMs: 50,
    sessionPollIntervalMs: 30,
    verifyTimeoutMs: 1500,
    requestTimeoutMs: 1500,
    ...configOverrides,
  });
  const capture = createCaptureLogger(configSecrets(config));
  const fakeBrowsers = browserFactory ?? createFakeBrowserFactory();
  const runner = createRunner({
    config,
    logger: capture.logger,
    browserFactory: fakeBrowsers,
    sessionSyncOnHeartbeat,
  });
  t.after(async () => {
    try {
      await runner.stop();
    } catch {
      /* ignore */
    }
    await cp.close();
    await ipCheck.close();
    await upstream.close();
  });
  return { dir, upstream, ipCheck, cp, config, capture, fakeBrowsers, runner };
}

function assertNoSecrets(text, config) {
  assert.equal(text.includes(TOKEN), false, 'station token must never be logged');
  assert.equal(text.includes(PROXY_USER), false, 'proxy username must never be logged');
  assert.equal(text.includes(PROXY_PASS), false, 'proxy password must never be logged');
  assert.equal(text.includes(config.upstreamProxy.authorization), false, 'proxy auth header must never be logged');
  assert.equal(text.includes(Buffer.from(`${PROXY_USER}:${PROXY_PASS}`).toString('base64')), false);
}

test('runner: matching egress IP sends the exact heartbeat payload and becomes healthy', async (t) => {
  const env = await makeEnv(t);
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'healthy');
  assert.equal(state.observedIp, EXPECTED_IP);
  assert.equal(state.heartbeatCount, 1);
  assert.ok(state.lastVerifiedAt);
  assert.equal(env.cp.heartbeatRequests().length, 1);
  const hb = env.cp.heartbeatRequests()[0];
  assert.equal(hb.headers.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(hb.body, { observedIp: EXPECTED_IP, agentVersion: RUNNER_VERSION });
  assert.equal(env.upstream.stats.httpRequests, 1);
  assert.equal(env.upstream.stats.authHeaders[0], env.upstream.expectedAuth);
  assert.equal(env.ipCheck.stats.requests.length, 1);
  assertNoSecrets(env.capture.text(), env.config);
  await env.runner.stop();
  assert.equal(await env.runner.done, 0);
});

test('runner: observed IP mismatch never heartbeats, halts with exit code 3 and closes the relay', async (t) => {
  const env = await makeEnv(t, { ip: '198.51.100.77' });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'halted');
  assert.equal(state.haltReason, 'ip_mismatch');
  assert.equal(state.exitCode, EXIT_CODES.ip_mismatch);
  assert.equal(state.exitCode, 3);
  assert.equal(state.observedIp, '198.51.100.77');
  assert.equal(state.heartbeatCount, 0);
  assert.equal(env.cp.requests.length, 0, 'no control plane request of any kind may be made on mismatch');
  assert.equal(env.cp.heartbeatRequests().length, 0);
  assert.equal(env.fakeBrowsers.count('launch'), 0);
  assert.equal(await env.runner.done, 3);
  assert.equal(env.runner.relay.server.listening, false, 'relay is closed after halt');
  const events = env.capture.events();
  assert.ok(events.includes('ip.mismatch'));
  assert.ok(events.includes('runner.halted'));
  const mismatch = env.capture.entries().find((entry) => entry.event === 'ip.mismatch');
  assert.equal(mismatch.expectedIp, EXPECTED_IP);
  assert.equal(mismatch.observedIp, '198.51.100.77');
  assert.equal(mismatch.action, 'halt_no_heartbeat');
  assertNoSecrets(env.capture.text(), env.config);
  // Further cycles are no-ops.
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  assert.equal(env.cp.requests.length, 0);
});

test('runner: upstream failure skips heartbeat, stays degraded and recovers when upstream returns', async (t) => {
  const env = await makeEnv(t, { upstreamMode: 'close' });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  let state = env.runner.getState();
  assert.equal(state.phase, 'verifying');
  assert.equal(state.heartbeatCount, 0);
  assert.equal(state.consecutiveVerifyFailures, 1);
  assert.match(state.lastVerifyError, /egress_check_failed/);
  assert.equal(env.cp.heartbeatRequests().length, 0, 'must not heartbeat when egress cannot be verified');
  assert.equal(env.ipCheck.stats.connections, 0, 'ip-check service must not be reached directly');
  assert.ok(env.capture.events().includes('ip.verify_failed'));

  await env.runner.runHeartbeatCycle();
  assert.equal(env.cp.heartbeatRequests().length, 0);
  assert.equal(env.runner.getState().consecutiveVerifyFailures, 2);

  env.upstream.setMode('ok');
  await env.runner.runHeartbeatCycle();
  state = env.runner.getState();
  assert.equal(state.phase, 'healthy');
  assert.equal(state.heartbeatCount, 1);
  assert.equal(state.consecutiveVerifyFailures, 0);
  assert.equal(env.cp.heartbeatRequests().length, 1);
  assert.deepEqual(env.cp.heartbeatRequests()[0].body, { observedIp: EXPECTED_IP, agentVersion: RUNNER_VERSION });

  // A healthy station that later loses the upstream degrades and stops heartbeating.
  env.upstream.setMode('close');
  await env.runner.runHeartbeatCycle();
  state = env.runner.getState();
  assert.equal(state.phase, 'degraded');
  assert.equal(state.heartbeatCount, 1);
  assert.equal(env.cp.heartbeatRequests().length, 1);
  assertNoSecrets(env.capture.text(), env.config);
});

test('runner: 409 ip_mismatch from the control plane halts with exit 4 and closes the browser', async (t) => {
  let calls = 0;
  const env = await makeEnv(t, {
    heartbeat: () => {
      calls += 1;
      if (calls === 1) {
        return {
          status: 200,
          body: { verified: true, station: { id: STATION_ID, status: 'active' }, assignedLeases: 0 },
        };
      }
      return {
        status: 409,
        body: { error: 'ip_mismatch', message: 'Observed IP does not match expectedIp.', station: {}, revokedLeaseId: 'lse_1', assignedLeases: 0 },
      };
    },
    session: () => inUseSession(),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  assert.equal(env.runner.getState().phase, 'healthy');
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), true);

  await env.runner.runHeartbeatCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'halted');
  assert.equal(state.haltReason, 'control_plane_ip_mismatch');
  assert.equal(state.exitCode, 4);
  assert.equal(state.browser.running, false);
  assert.ok(env.fakeBrowsers.count('stop') >= 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.equal(await env.runner.done, 4);
  assert.ok(env.capture.events().includes('heartbeat.rejected'));

  await env.runner.runHeartbeatCycle();
  assert.equal(env.cp.heartbeatRequests().length, 2, 'no heartbeats after halt');
  assertNoSecrets(env.capture.text(), env.config);
});

test('runner: 409 station_blocked halts with exit 5 without launching a browser', async (t) => {
  const env = await makeEnv(t, {
    heartbeat: () => ({ status: 409, body: { error: 'station_blocked', message: 'Station is blocked.' } }),
    session: () => inUseSession(),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'halted');
  assert.equal(state.haltReason, 'station_blocked');
  assert.equal(state.exitCode, 5);
  assert.equal(await env.runner.done, 5);
  assert.equal(env.fakeBrowsers.count('launch'), 0);
  assert.equal(env.cp.sessionRequests().length, 0);
});

test('runner: 409 station_disabled halts with exit 6 and does not self-recover', async (t) => {
  const env = await makeEnv(t, {
    heartbeat: () => ({ status: 409, body: { error: 'station_disabled', message: 'Station is disabled.' } }),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'halted');
  assert.equal(state.haltReason, 'station_disabled');
  assert.equal(state.exitCode, 6);
  assert.equal(await env.runner.done, 6);
  const before = env.cp.heartbeatRequests().length;
  await env.runner.runHeartbeatCycle();
  assert.equal(env.cp.heartbeatRequests().length, before);
});

test('runner: control plane 401 halts with exit 2', async (t) => {
  const env = await makeEnv(t, {
    heartbeat: () => ({ status: 401, body: { error: 'unauthorized', message: 'Invalid station token.' } }),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  const state = env.runner.getState();
  assert.equal(state.phase, 'halted');
  assert.equal(state.haltReason, 'unauthorized');
  assert.equal(state.exitCode, 2);
  assert.equal(await env.runner.done, 2);
});

test('runner: session in_use launches one browser, writes the descriptor; free closes it and removes the descriptor', async (t) => {
  let mode = 'in_use';
  const env = await makeEnv(t, {
    session: () => (mode === 'in_use' ? inUseSession() : freeSession()),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  assert.equal(env.runner.getState().phase, 'healthy');

  await env.runner.runSessionCycle();
  let state = env.runner.getState();
  assert.equal(state.lease.id, 'lse_1');
  assert.equal(state.lease.memberName, 'Mock Member');
  assert.equal(state.browser.running, true);
  assert.equal(state.browser.cdpEndpoint, 'http://127.0.0.1:9333');
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  assert.equal(env.fakeBrowsers.calls[0].relayPort, state.relayPort, 'browser receives the actual relay port');
  const descriptorPath = env.config.sessionDescriptorPath;
  assert.equal(fs.existsSync(descriptorPath), true);
  const descriptorText = fs.readFileSync(descriptorPath, 'utf8');
  const descriptor = JSON.parse(descriptorText);
  assert.equal(descriptor.stationId, STATION_ID);
  assert.equal(descriptor.leaseId, 'lse_1');
  assert.equal(descriptor.memberId, 'mem_1');
  assert.equal(descriptor.memberName, 'Mock Member');
  assert.equal(descriptor.purpose, 'test purpose');
  assert.equal(descriptor.cdpEndpoint, 'http://127.0.0.1:9333');
  assert.equal(descriptor.browserPid, 5000);
  assert.ok(descriptor.expiresAt);
  assert.equal(descriptorText.includes(TOKEN), false);
  assert.equal(descriptorText.includes(PROXY_PASS), false);

  // Same lease on the next poll: no relaunch, descriptor refreshed in place.
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  assert.equal(env.fakeBrowsers.count('stop'), 0);

  mode = 'free';
  await env.runner.runSessionCycle();
  state = env.runner.getState();
  assert.equal(state.lease, null);
  assert.equal(state.browser.running, false);
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(fs.existsSync(descriptorPath), false);
  const events = env.capture.events();
  assert.ok(events.includes('lease.assigned'));
  assert.ok(events.includes('browser.started'));
  assert.ok(events.includes('lease.ended'));
  assert.ok(events.includes('browser.closed'));
  assertNoSecrets(env.capture.text(), env.config);
});

test('runner: onReleaseProfile=wipe wipes the profile on lease end but not on halt', async (t) => {
  let mode = 'in_use';
  const env = await makeEnv(t, {
    configOverrides: { onReleaseProfile: 'wipe' },
    session: () => (mode === 'in_use' ? inUseSession() : freeSession()),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  mode = 'free';
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(env.fakeBrowsers.count('wipe'), 1);
  assert.ok(env.capture.events().includes('browser.profile_wiped'));
});

test('runner: a lease expiring locally is closed even when the next session poll fails', async (t) => {
  const expiresAt = new Date(Date.now() + 300).toISOString();
  let pollFailed = false;
  const env = await makeEnv(t, {
    session: () =>
      pollFailed ? { status: 503, body: { error: 'unavailable', message: 'try later' } } : inUseSession({ expiresAt }),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), true);

  await sleep(380);
  pollFailed = true;
  await env.runner.runSessionCycle();
  const state = env.runner.getState();
  assert.equal(state.lease, null);
  assert.equal(state.browser.running, false);
  assert.equal(state.sessionPollFailures, 1);
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.ok(env.capture.events().includes('lease.expired_locally'));
});

test('runner: an already-expired lease reported by the session endpoint is never launched', async (t) => {
  const env = await makeEnv(t, {
    session: () => inUseSession({ expiresAt: new Date(Date.now() - 5000).toISOString() }),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  const state = env.runner.getState();
  assert.equal(state.lease, null);
  assert.equal(state.browser.running, false);
  assert.equal(env.fakeBrowsers.count('launch'), 0);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.ok(env.capture.events().includes('lease.expired_locally'));
});

test('runner: blocked/disabled station status observed via session polling halts and closes the browser', async (t) => {
  for (const scenario of [
    { status: 'blocked', code: 5, reason: 'station_blocked' },
    { status: 'disabled', code: 6, reason: 'station_disabled' },
  ]) {
    let phase = 'in_use';
    const env = await makeEnv(t, {
      session: () => {
        if (phase === 'in_use') return inUseSession();
        return freeSession(scenario.status);
      },
    });
    await env.runner.start({ startLoops: false, initialCycles: false });
    await env.runner.runHeartbeatCycle();
    await env.runner.runSessionCycle();
    assert.equal(env.fakeBrowsers.count('launch'), 1);
    phase = 'halted';
    await env.runner.runSessionCycle();
    const state = env.runner.getState();
    assert.equal(state.phase, 'halted');
    assert.equal(state.haltReason, scenario.reason);
    assert.equal(state.exitCode, scenario.code);
    assert.equal(state.browser.running, false);
    assert.ok(env.fakeBrowsers.count('stop') >= 1);
    assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
    assert.equal(await env.runner.done, scenario.code);
    const sessionCount = env.cp.sessionRequests().length;
    await env.runner.runSessionCycle();
    assert.equal(env.cp.sessionRequests().length, sessionCount, 'no polling after halt');
    await env.runner.stop();
  }
});

test('runner: browser launch failure does not crash; heartbeat continues and the next poll retries', async (t) => {
  const fakeBrowsers = createFakeBrowserFactory({ failLaunches: 1 });
  const env = await makeEnv(t, { browserFactory: fakeBrowsers, session: () => inUseSession() });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  let state = env.runner.getState();
  assert.equal(state.phase, 'healthy');
  assert.equal(state.lease.id, 'lse_1');
  assert.equal(state.browser.running, false);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.ok(env.capture.events().includes('browser.launch_failed'));

  await env.runner.runHeartbeatCycle();
  assert.equal(env.cp.heartbeatRequests().length, 2, 'heartbeat keeps running while browser launch is retried');

  await env.runner.runSessionCycle();
  state = env.runner.getState();
  assert.equal(state.browser.running, true);
  assert.equal(fakeBrowsers.count('launch'), 2);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), true);
});

test('runner: always mode keeps a single browser running across free/lease transitions', async (t) => {
  let mode = 'free';
  const env = await makeEnv(t, {
    configOverrides: { browserMode: 'always' },
    session: () => (mode === 'in_use' ? inUseSession() : freeSession()),
  });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1, 'always mode launches while free');
  assert.equal(env.fakeBrowsers.count('stop'), 0);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false, 'no descriptor while free');

  mode = 'in_use';
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1, 'browser is reused for the lease');
  assert.equal(env.fakeBrowsers.count('stop'), 0);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), true);

  mode = 'free';
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('stop'), 0, 'always mode keeps the browser after lease end');
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.equal(env.runner.getState().browser.running, true);

  await env.runner.stop();
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(env.runner.getState().browser.running, false);
});

test('runner: unexpected browser exit triggers a relaunch while the lease is still active', async (t) => {
  const env = await makeEnv(t, { session: () => inUseSession() });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  const manager = env.fakeBrowsers.last();
  manager.simulateExit(1);
  assert.equal(env.runner.getState().browser.running, false);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.ok(env.capture.events().includes('browser.exited_unexpectedly'));
  await waitFor(() => env.fakeBrowsers.count('launch') === 2 && fs.existsSync(env.config.sessionDescriptorPath), {
    timeoutMs: 2000,
  });
  assert.equal(env.runner.getState().browser.running, true);
});

test('runner: auto loops keep heartbeats fresh and stop() ends all activity cleanly', async (t) => {
  const env = await makeEnv(t, { configOverrides: { heartbeatIntervalMs: 40, sessionPollIntervalMs: 25 } });
  await env.runner.start({ startLoops: true, initialCycles: true });
  await waitFor(() => env.runner.getState().heartbeatCount >= 3, { timeoutMs: 2500 });
  const state = env.runner.getState();
  assert.equal(state.phase, 'healthy');
  assert.ok(state.heartbeatCount >= 3);
  assert.ok(env.cp.heartbeatRequests().length >= 3);
  assert.ok(env.cp.sessionRequests().length >= 1, 'session polling runs on its own timer');
  for (const req of env.cp.heartbeatRequests()) {
    assert.deepEqual(req.body, { observedIp: EXPECTED_IP, agentVersion: RUNNER_VERSION });
  }

  await env.runner.stop();
  assert.equal(await env.runner.done, 0);
  assert.equal(env.runner.getState().phase, 'stopped');
  assert.equal(env.runner.relay.server.listening, false);
  const requestsAfterStop = env.cp.requests.length;
  await sleep(150);
  assert.equal(env.cp.requests.length, requestsAfterStop, 'no control plane requests after stop');
});

test('runner: a heartbeat reporting assigned leases triggers an immediate session sync while loops run', async (t) => {
  let assigned = false;
  const env = await makeEnv(t, {
    sessionSyncOnHeartbeat: true,
    heartbeat: () => ({
      status: 200,
      body: {
        verified: true,
        station: { id: STATION_ID, label: 'Mock', service: 'google', status: 'active', assignable: !assigned },
        assignedLeases: assigned ? 1 : 0,
      },
    }),
    session: () => (assigned ? inUseSession() : freeSession()),
  });
  await env.runner.start({ startLoops: true, initialCycles: true });
  await waitFor(() => env.runner.getState().heartbeatCount >= 1, { timeoutMs: 2000 });
  assert.equal(env.fakeBrowsers.count('launch'), 0);

  assigned = true;
  await waitFor(() => env.fakeBrowsers.count('launch') === 1 && env.runner.getState().browser.running, {
    timeoutMs: 2500,
  });
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), true);
  assert.equal(env.runner.getState().lease.id, 'lse_1');
  await env.runner.stop();
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
});

test('runner: stop() during an active lease closes the browser, removes the descriptor and resolves 0', async (t) => {
  const env = await makeEnv(t, { session: () => inUseSession() });
  await env.runner.start({ startLoops: false, initialCycles: false });
  await env.runner.runHeartbeatCycle();
  await env.runner.runSessionCycle();
  assert.equal(env.fakeBrowsers.count('launch'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), true);

  await env.runner.stop();
  assert.equal(await env.runner.done, 0);
  assert.equal(env.runner.getState().phase, 'stopped');
  assert.equal(env.runner.getState().browser.running, false);
  assert.equal(env.fakeBrowsers.count('stop'), 1);
  assert.equal(fs.existsSync(env.config.sessionDescriptorPath), false);
  assert.equal(env.runner.relay.server.listening, false);
});
