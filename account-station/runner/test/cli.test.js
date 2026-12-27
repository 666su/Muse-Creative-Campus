import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeTempDir,
  removeDir,
  startMockControlPlane,
  startMockIpCheck,
  startMockUpstreamProxy,
} from '../test-support/helpers.js';
import { runCli } from '../src/cli.js';

const TOKEN = 'test-station-token-not-a-real-credential';
const PROXY_USER = 'proxyuser';
const PROXY_PASS = 'proxypass-super-secret';
const EXPECTED_IP = '203.0.113.10';

function writeConfig(dir, upstream, ipCheck, overrides = {}) {
  const configPath = path.join(dir, 'runner.config.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      stationId: 'stn_11111111-2222-3333-4444-555555555555',
      stationToken: TOKEN,
      controlPlaneUrl: 'http://127.0.0.1:9',
      profileDir: path.join(dir, 'profile'),
      localRelayPort: 0,
      upstreamProxyUrl: `http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:${upstream.port}`,
      expectedIp: EXPECTED_IP,
      ipCheckUrl: ipCheck.url,
      verifyTimeoutMs: 1500,
      ...overrides,
    }),
    'utf8',
  );
  return configPath;
}

async function run(args) {
  const out = [];
  const err = [];
  const code = await runCli(args, {}, { out: (line) => out.push(line), err: (line) => err.push(line) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('cli: help and version print usage without requiring config', async () => {
  const help = await run(['help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /muse-station-runner/);
  assert.match(help.out, /verify-ip/);
  assert.equal(help.err, '');
  const version = await run(['--version']);
  assert.equal(version.code, 0);
  assert.match(version.out, /^muse-station-runner \d+\.\d+\.\d+$/);
});

test('cli: verify-ip returns 0 on match and prints no secrets', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  const ipCheck = await startMockIpCheck({ ip: EXPECTED_IP });
  t.after(async () => {
    await ipCheck.close();
    await upstream.close();
  });
  const configPath = writeConfig(dir, upstream, ipCheck);
  const result = await run(['verify-ip', '--config', configPath]);
  assert.equal(result.code, 0, result.err);
  const printed = JSON.parse(result.out);
  assert.equal(printed.outcome, 'match');
  assert.equal(printed.observedIp, EXPECTED_IP);
  assert.equal(printed.expectedIp, EXPECTED_IP);
  assert.equal(printed.upstreamProxy, `http://[redacted]@127.0.0.1:${upstream.port}`);
  const combined = result.out + result.err;
  assert.equal(combined.includes(TOKEN), false);
  assert.equal(combined.includes(PROXY_USER), false);
  assert.equal(combined.includes(PROXY_PASS), false);
  assert.equal(upstream.stats.httpRequests, 1);
  assert.equal(ipCheck.stats.requests.length, 1);
});

test('cli: verify-ip returns 3 on IP mismatch', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  const ipCheck = await startMockIpCheck({ ip: '198.51.100.77' });
  t.after(async () => {
    await ipCheck.close();
    await upstream.close();
  });
  const configPath = writeConfig(dir, upstream, ipCheck);
  const result = await run(['verify-ip', '--config', configPath]);
  assert.equal(result.code, 3, result.err);
  const printed = JSON.parse(result.out);
  assert.equal(printed.outcome, 'mismatch');
  assert.equal(printed.observedIp, '198.51.100.77');
  assert.equal(printed.reason, 'ip_mismatch');
});

test('cli: verify-ip returns 1 when the upstream proxy is down and never goes direct', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  const ipCheck = await startMockIpCheck({ ip: EXPECTED_IP });
  t.after(async () => {
    await ipCheck.close();
    await upstream.close();
  });
  const configPath = writeConfig(dir, upstream, ipCheck);
  await upstream.close();
  const result = await run(['verify-ip', '--config', configPath]);
  assert.equal(result.code, 1);
  const printed = JSON.parse(result.out);
  assert.equal(printed.outcome, 'error');
  assert.equal(printed.observedIp, null);
  assert.equal(ipCheck.stats.connections, 0);
  const combined = result.out + result.err;
  assert.equal(combined.includes(TOKEN), false);
  assert.equal(combined.includes(PROXY_PASS), false);
});

test('cli: start exits 3 on egress IP mismatch without heartbeating, logging secrets or launching Chrome', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  const ipCheck = await startMockIpCheck({ ip: '198.51.100.77' });
  const cp = await startMockControlPlane();
  t.after(async () => {
    await cp.close();
    await ipCheck.close();
    await upstream.close();
  });
  const fakeBrowser = path.join(dir, 'fake-chrome.exe');
  fs.writeFileSync(fakeBrowser, 'dummy-not-a-browser', 'utf8');
  const configPath = writeConfig(dir, upstream, ipCheck, {
    browserPath: fakeBrowser,
    remoteDebuggingPort: 9333,
    heartbeatIntervalMs: 50,
    controlPlaneUrl: cp.url,
  });
  const logLines = [];
  const out = [];
  const err = [];
  const code = await runCli(
    ['start', '--config', configPath],
    {},
    { out: (l) => out.push(l), err: (l) => err.push(l), logSink: (lvl, line) => logLines.push(line) },
  );
  assert.equal(code, 3, err.join('\n'));
  assert.equal(cp.requests.length, 0, 'mismatch must not touch the control plane');
  assert.equal(ipCheck.stats.requests.length, 1);
  const logs = logLines.join('\n');
  assert.equal(logs.includes(TOKEN), false);
  assert.equal(logs.includes(PROXY_USER), false);
  assert.equal(logs.includes(PROXY_PASS), false);
  assert.ok(logs.includes('ip.mismatch'));
  assert.ok(logs.includes('runner.halted'));
  assert.ok(logs.includes('runner.exiting'));
});

test('cli: start exits 5 when the control plane reports the station blocked', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  const ipCheck = await startMockIpCheck({ ip: EXPECTED_IP });
  const cp = await startMockControlPlane({
    heartbeat: () => ({ status: 409, body: { error: 'station_blocked', message: 'Station is blocked.' } }),
  });
  t.after(async () => {
    await cp.close();
    await ipCheck.close();
    await upstream.close();
  });
  const fakeBrowser = path.join(dir, 'fake-chrome.exe');
  fs.writeFileSync(fakeBrowser, 'dummy-not-a-browser', 'utf8');
  const configPath = writeConfig(dir, upstream, ipCheck, {
    browserPath: fakeBrowser,
    remoteDebuggingPort: 9333,
    heartbeatIntervalMs: 50,
    controlPlaneUrl: cp.url,
  });
  const logLines = [];
  const code = await runCli(
    ['start', '--config', configPath],
    {},
    { out: () => {}, err: () => {}, logSink: (lvl, line) => logLines.push(line) },
  );
  assert.equal(code, 5);
  assert.equal(cp.heartbeatRequests().length, 1);
  const logs = logLines.join('\n');
  assert.equal(logs.includes(TOKEN), false);
  assert.equal(logs.includes(PROXY_PASS), false);
  assert.ok(logs.includes('heartbeat.rejected'));
  assert.ok(logs.includes('runner.halted'));
});

test('cli: verify-ip config errors are sanitized and exit 1', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const configPath = path.join(dir, 'bad.config.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      stationId: 'stn_x',
      stationToken: TOKEN,
      controlPlaneUrl: 'http://127.0.0.1:47820',
      upstreamProxyUrl: 'socks5://someone:supersecretvalue@127.0.0.1:1080',
      expectedIp: EXPECTED_IP,
    }),
    'utf8',
  );
  const result = await run(['verify-ip', '--config', configPath]);
  assert.equal(result.code, 1);
  assert.match(result.err, /not supported yet/);
  assert.equal((result.out + result.err).includes('supersecretvalue'), false);
  assert.equal((result.out + result.err).includes(TOKEN), false);

  const unknown = await run(['start', '--definitely-unknown', 'x']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /unknown option/);
});
