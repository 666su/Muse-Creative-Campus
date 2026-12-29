// Shared account-station desktop integration tests.
//
// Run directly:
//   node --test desktop/tests/account-station-service.test.mjs
//
// Uses the real in-process control plane with a temporary data directory and
// injected fake safeStorage / fake runner supervisor / fake child process.
// No real network, browser, proxy or credentials are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  closeAccountStationServer,
  readOrCreateStationAdminToken,
  startAccountStationServer,
} from '../account-station-host.mjs';
import { StationSecretStore } from '../station-secrets.mjs';
import { createRunnerSupervisor, detectBrowserPath } from '../station-runner.mjs';
import { createStationService } from '../station-service.mjs';

const ADMIN = 'a'.repeat(64);
const STATION_ID = 'stn_12345678-1234-1234-1234-1234567890ab';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`enc:${text}`, 'utf8'),
    decryptString: (buffer) => buffer.toString('utf8').slice(4),
  };
}

test('in-process account-station host starts on a free loopback port and fails closed without admin token', async () => {
  const dataDir = tempDir('campus-station-host-');
  const tokenDir = tempDir('campus-station-token-');
  const token = readOrCreateStationAdminToken(tokenDir);
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(readOrCreateStationAdminToken(tokenDir), token);
  assert.equal(fs.readFileSync(path.join(tokenDir, 'account-station-admin-token.txt'), 'utf8').trim(), token);

  await assert.rejects(
    () => startAccountStationServer({ adminToken: '  ', dataDir }),
    /admin token is required/,
  );

  const started = await startAccountStationServer({ adminToken: token, dataDir, port: 0 });
  try {
    assert.ok(started.port > 0);
    assert.equal(started.origin, `http://127.0.0.1:${started.port}`);
    const status = await fetch(`${started.origin}/api/status`);
    assert.equal(status.status, 200);
    assert.deepEqual((await status.json()).services, {});
    const denied = await fetch(`${started.origin}/api/admin/stations`);
    assert.equal(denied.status, 401);
    const allowed = await fetch(`${started.origin}/api/admin/stations`, {
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(allowed.status, 200);
    assert.deepEqual((await allowed.json()).stations, []);
    assert.ok(fs.existsSync(path.join(dataDir, 'station.sqlite3')));
    assert.ok(fs.existsSync(path.join(dataDir, 'vault.key')));
  } finally {
    closeAccountStationServer(started.server);
  }
  await assert.rejects(() => fetch(`${started.origin}/api/status`));
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(tokenDir, { recursive: true, force: true });
});

test('station secret store encrypts runner secrets and never writes plaintext', async () => {
  const dir = tempDir('campus-station-secret-');
  const file = path.join(dir, 'secrets.json');
  const store = new StationSecretStore(file, fakeSafeStorage());
  const secret = {
    stationToken: 'stn_token_do_not_leak',
    proxyUrl: 'http://proxyuser:proxypass@proxy.example:8080',
  };
  await store.set(STATION_ID, secret);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('stn_token_do_not_leak'));
  assert.ok(!raw.includes('proxypass'));
  assert.ok(!raw.includes('proxy.example'));
  assert.deepEqual(await store.get(STATION_ID), secret);
  assert.equal(store.has(STATION_ID), true);

  const reopened = new StationSecretStore(file, fakeSafeStorage());
  assert.deepEqual(await reopened.get(STATION_ID), secret);
  assert.equal(await reopened.remove(STATION_ID), true);
  assert.equal(await reopened.get(STATION_ID), null);
  assert.equal(reopened.has(STATION_ID), false);

  const unavailable = new StationSecretStore(file, {
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  });
  await assert.rejects(() => unavailable.set(STATION_ID, secret), /系统安全存储当前不可用/);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('proxypass'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runner supervisor writes a secret-free config, passes secrets via env and tracks process state', async () => {
  const userData = tempDir('campus-runner-supervisor-');
  const spawned = [];
  const killed = [];
  const fakeChild = () => {
    const child = new EventEmitter();
    child.pid = 4242;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { child.killed = true; };
    return child;
  };
  const supervisor = createRunnerSupervisor({
    userData,
    controlPlaneUrl: 'http://127.0.0.1:47820',
    safeStorage: fakeSafeStorage(),
    spawnImpl: (command, args, options) => {
      const child = fakeChild();
      spawned.push({ command, args, options, child });
      return child;
    },
    spawnSyncImpl: (command, args, options) => { killed.push({ command, args, options }); return { status: 0 }; },
    processExecPath: 'C:/fake/electron.exe',
    env: { PATH: 'x', MCC_STATION_TOKEN: 'leak', MAS_ADMIN_TOKEN: 'leak' },
    platform: 'win32',
    existsSync: () => true,
  });

  await supervisor.saveSecret(STATION_ID, {
    stationToken: 'stn_secret_token_value',
    proxyUrl: 'http://proxyuser:proxypass@proxy.example:8080',
  });
  assert.equal(await supervisor.hasCompleteSecret(STATION_ID), true);

  const station = { id: STATION_ID, expectedIp: '203.0.113.10', service: 'google' };
  const status = await supervisor.start({
    station,
    stationToken: 'stn_secret_token_value',
    proxyUrl: 'http://proxyuser:proxypass@proxy.example:8080',
    settings: { browserPath: 'C:/fake/chrome.exe', initialUrl: 'https://accounts.google.com/' },
  });
  assert.equal(status.running, true);
  assert.equal(status.pid, 4242);
  assert.equal(spawned.length, 1);
  const { command, args, options } = spawned[0];
  assert.equal(command, 'C:/fake/electron.exe');
  assert.equal(args[0], path.resolve('account-station/runner/src/cli.js'));
  assert.equal(args[1], 'start');
  assert.equal(args[2], '--config');
  const configPath = args[3];
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const configText = fs.readFileSync(configPath, 'utf8');
  assert.equal(config.stationId, STATION_ID);
  assert.equal(config.expectedIp, '203.0.113.10');
  assert.equal(config.initialUrl, 'https://accounts.google.com/');
  assert.equal(config.browserPath, 'C:/fake/chrome.exe');
  assert.ok(config.localRelayPort > 0);
  assert.ok(config.remoteDebuggingPort > 0);
  assert.notEqual(config.localRelayPort, config.remoteDebuggingPort);
  assert.ok(!configText.includes('stn_secret_token_value'));
  assert.ok(!configText.includes('proxypass'));
  assert.ok(!configText.includes('proxy.example'));
  assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(options.env.MCC_STATION_TOKEN, 'stn_secret_token_value');
  assert.equal(options.env.MCC_UPSTREAM_PROXY_URL, 'http://proxyuser:proxypass@proxy.example:8080');
  assert.equal(options.env.MAS_ADMIN_TOKEN, undefined);

  spawned[0].child.stdout.write('[station-runner] {"ts":"2026-12-29T00:00:00.000Z","level":"info","event":"heartbeat.ok","message":"verified"}\n');
  const afterLog = supervisor.status(STATION_ID);
  assert.equal(afterLog.lastEvent.event, 'heartbeat.ok');
  assert.equal(afterLog.lastEvent.message, 'verified');
  assert.ok(fs.readFileSync(afterLog.logPath, 'utf8').includes('heartbeat.ok'));

  const sessionFile = supervisor.descriptorPath(STATION_ID);
  fs.writeFileSync(sessionFile, JSON.stringify({
    stationId: STATION_ID,
    leaseId: 'lse_1',
    cdpEndpoint: 'http://127.0.0.1:9222',
    browserPid: 99,
    updatedAt: '2026-12-29T00:00:01.000Z',
  }));
  assert.equal(supervisor.status(STATION_ID).session.cdpEndpoint, 'http://127.0.0.1:9222');

  await supervisor.stop(STATION_ID, { sync: true });
  assert.ok(killed.some((call) => call.command === 'taskkill' && call.args.includes('/T') && call.args.includes('/F')));
  assert.equal(supervisor.status(STATION_ID).running, false);
  assert.ok(!JSON.stringify(supervisor.status(STATION_ID)).includes('proxypass'));

  const second = await supervisor.start({
    station,
    stationToken: 'stn_secret_token_value',
    proxyUrl: 'http://proxyuser:proxypass@proxy.example:8080',
    settings: { browserPath: 'C:/fake/chrome.exe' },
  });
  assert.equal(second.running, true);
  spawned[1].child.emit('exit', 0, null);
  const exited = supervisor.status(STATION_ID);
  assert.equal(exited.running, false);
  assert.equal(exited.exitCode, 0);
  fs.rmSync(userData, { recursive: true, force: true });
});

test('browser detection and missing browser produce an actionable error', async () => {
  const win = detectBrowserPath({
    platform: 'win32',
    env: { ProgramFiles: 'C:/PF', 'ProgramFiles(x86)': 'C:/PF86', LOCALAPPDATA: 'C:/L' },
    existsSync: (candidate) => candidate === path.join('C:/PF', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  });
  assert.equal(win, path.join('C:/PF', 'Google', 'Chrome', 'Application', 'chrome.exe'));
  assert.equal(detectBrowserPath({ platform: 'win32', env: {}, existsSync: () => false }), null);

  const userData = tempDir('campus-runner-nobrowser-');
  const supervisor = createRunnerSupervisor({
    userData,
    controlPlaneUrl: 'http://127.0.0.1:47820',
    safeStorage: fakeSafeStorage(),
    env: {},
    platform: 'win32',
    existsSync: () => false,
    spawnImpl: () => { throw new Error('must not spawn'); },
  });
  const status = await supervisor.start({
    station: { id: STATION_ID, expectedIp: '203.0.113.10', service: 'google' },
    stationToken: 'tok',
    proxyUrl: 'http://proxy.example:8080',
  });
  assert.equal(status.running, false);
  assert.match(status.error, /未找到 Chrome 或 Edge/);
  fs.rmSync(userData, { recursive: true, force: true });
});

test('station service: admin overview, borrow queue, renew/release/force-release and no secret leakage', async () => {
  const dataDir = tempDir('campus-station-service-');
  const userData = tempDir('campus-station-userdata-');
  const tokenDir = tempDir('campus-station-service-token-');
  const adminToken = readOrCreateStationAdminToken(tokenDir);
  const started = await startAccountStationServer({ adminToken, dataDir, port: 0 });
  const secretMap = new Map();
  const settingsMap = new Map();
  const calls = [];
  let running = false;
  const fakeRunner = {
    status: (id) => ({
      running,
      pid: running ? 4321 : null,
      exitCode: null,
      lastEvent: null,
      lastLine: '',
      error: null,
      session: null,
      settings: { ...(settingsMap.get(id) || {}) },
    }),
    start: async ({ station }) => { calls.push(['start', station.id]); running = true; return fakeRunner.status(station.id); },
    stop: async (id) => { calls.push(['stop', id]); running = false; return fakeRunner.status(id); },
    restart: async ({ station }) => { calls.push(['restart', station.id]); running = true; return fakeRunner.status(station.id); },
    stopAll: async () => { calls.push(['stopAll']); running = false; },
    getSettings: (id) => ({ ...(settingsMap.get(id) || {}) }),
    setSettings: (id, patch) => {
      const next = { ...(settingsMap.get(id) || {}) };
      for (const [key, value] of Object.entries(patch)) {
        if (value === '' || value === null || value === undefined) delete next[key];
        else next[key] = value;
      }
      settingsMap.set(id, next);
      calls.push(['settings', id]);
    },
    saveSecret: async (id, secret) => {
      const current = secretMap.get(id) || {};
      const next = { ...current };
      for (const [key, value] of Object.entries(secret)) {
        if (value === '' || value === null || value === undefined) delete next[key];
        else next[key] = value;
      }
      if (Object.keys(next).length === 0) secretMap.delete(id);
      else secretMap.set(id, next);
      return next;
    },
    getSecret: async (id) => secretMap.get(id) || null,
    hasCompleteSecret: async (id) => {
      const s = secretMap.get(id);
      return Boolean(s && s.stationToken && s.proxyUrl);
    },
    detectBrowserPath: () => 'C:/fake/chrome.exe',
  };
  const service = createStationService({
    controlPlaneUrl: started.origin,
    adminToken,
    userData,
    safeStorage: fakeSafeStorage(),
    runner: fakeRunner,
  });

  try {
    await service.start();
    const initial = await service.overview();
    assert.equal(initial.ok, true);
    assert.deepEqual(initial.stations, []);
    assert.equal(initial.members.length, 1);
    assert.equal(initial.members[0].name, '本机操作员');
    assert.equal(initial.operator.memberId, initial.members[0].id);
    assert.equal(initial.browserPath, 'C:/fake/chrome.exe');

    const created = await service.createStation({
      label: 'Google 号机 1',
      service: 'google',
      accountLabel: 'shared-google@example.com',
      expectedIp: '203.0.113.10',
      proxyUrl: 'http://proxyuser:proxypass@proxy.example:8080',
      accountSecret: 'super-secret-account-password',
    });
    assert.equal(created.ok, true);
    assert.match(created.stationToken, /^stn_/);
    assert.equal(created.station.status, 'unconfigured');
    assert.equal(created.runner.running, true);
    assert.ok(calls.some(([kind, id]) => kind === 'start' && id === created.station.id));
    assert.equal(secretMap.get(created.station.id).proxyUrl, 'http://proxyuser:proxypass@proxy.example:8080');

    const overview = await service.overview();
    assert.equal(overview.stations.length, 1);
    assert.equal(overview.stations[0].status, 'unconfigured');
    assert.equal(overview.stations[0].configStatus.accountSecretSet, true);
    assert.equal(overview.stations[0].configStatus.proxyUrlSet, true);
    const overviewText = JSON.stringify(overview);
    for (const secret of ['super-secret-account-password', 'proxypass', 'proxyuser', created.stationToken]) {
      assert.ok(!overviewText.includes(secret), `overview must not contain ${secret}`);
    }

    const member = await service.createMember('Muse 016');
    assert.equal(member.ok, true);
    assert.match(member.token, /^mbr_/);
    const overviewAfterMember = await service.overview();
    assert.ok(!JSON.stringify(overviewAfterMember).includes(member.token));

    // No verified station yet: the request queues.
    const queued = await service.borrow({ service: 'google', purpose: '写周报' });
    assert.equal(queued.ok, true);
    assert.equal(queued.status, 202);
    assert.equal(queued.state, 'waiting');
    assert.equal(queued.position, 1);

    // Simulate the runner's matching heartbeat through the real station API.
    const heartbeat = await fetch(`${started.origin}/api/stations/${created.station.id}/heartbeat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${created.stationToken}` },
      body: JSON.stringify({ observedIp: '203.0.113.10', agentVersion: '0.1.0' }),
    });
    assert.equal(heartbeat.status, 200);
    assert.equal((await heartbeat.json()).verified, true);

    const borrowed = await service.borrowStatus();
    assert.equal(borrowed.ok, true);
    assert.ok(borrowed.lease);
    assert.equal(borrowed.lease.station.id, created.station.id);
    assert.equal(borrowed.lease.runner.running, true);
    assert.ok(!JSON.stringify(borrowed).includes('proxypass'));

    const renewed = await service.renew(borrowed.lease.id);
    assert.equal(renewed.ok, true);
    assert.equal(renewed.extended, true);
    const released = await service.release(borrowed.lease.id);
    assert.equal(released.ok, true);
    assert.equal(released.released, true);

    const second = await service.borrow({ service: 'google', purpose: '第二次借用' });
    assert.equal(second.ok, true);
    assert.equal(second.status, 201);
    assert.ok(second.lease?.id);
    const forced = await service.forceRelease(second.lease.id);
    assert.equal(forced.ok, true);
    assert.equal(forced.released, true);

    const rotated = await service.rotateStationToken(created.station.id);
    assert.equal(rotated.ok, true);
    assert.notEqual(rotated.stationToken, created.stationToken);
    assert.equal(secretMap.get(created.station.id).stationToken, rotated.stationToken);
    assert.ok(calls.some(([kind, id]) => kind === 'restart' && id === created.station.id));

    const edited = await service.updateStation(created.station.id, {
      label: 'Google 号机 1（已编辑）',
      runnerSettings: { initialUrl: 'https://example.test/start', browserPath: '' },
    });
    assert.equal(edited.ok, true);
    assert.equal(edited.station.label, 'Google 号机 1（已编辑）');
    assert.equal(settingsMap.get(created.station.id).initialUrl, 'https://example.test/start');
    assert.ok(calls.some(([kind, id]) => kind === 'settings' && id === created.station.id));
    assert.ok(calls.some(([kind, id]) => kind === 'restart' && id === created.station.id));

    const disabled = await service.updateStation(created.station.id, { status: 'disabled' });
    assert.equal(disabled.ok, true);
    assert.equal(disabled.station.status, 'disabled');
    assert.ok(calls.some(([kind, id]) => kind === 'stop' && id === created.station.id));

    const audit = await service.overview();
    assert.ok(audit.audit.length > 0);
    assert.ok(audit.audit.some((entry) => entry.action === 'station.created'));
    assert.ok(!JSON.stringify(audit.audit).includes('super-secret-account-password'));
    assert.ok(!JSON.stringify(audit.audit).includes('proxypass'));
  } finally {
    await service.shutdown();
    closeAccountStationServer(started.server);
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(tokenDir, { recursive: true, force: true });
  }
});
