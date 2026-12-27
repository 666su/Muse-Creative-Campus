import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  createFakeSpawn,
  getFreePort,
  makeTempDir,
  removeDir,
  startMockCdpServer,
} from '../test-support/helpers.js';
import { normalizeConfig } from '../src/config.js';
import {
  acquireProfileLock,
  buildBrowserArgs,
  createBrowserManager,
  releaseProfileLock,
  removeSessionDescriptor,
  writeSessionDescriptor,
} from '../src/browser.js';

const RELAY_PORT = 51234;

function baseRaw(dir, overrides = {}) {
  return {
    stationId: 'stn_test',
    stationToken: 'test-station-token-not-a-real-credential',
    controlPlaneUrl: 'http://127.0.0.1:47820',
    browserPath: path.join(dir, 'fake-chrome.exe'),
    profileDir: path.join(dir, 'station', 'profile'),
    localRelayPort: 0,
    upstreamProxyUrl: 'http://proxyuser:proxypass@127.0.0.1:8888',
    expectedIp: '203.0.113.10',
    remoteDebuggingPort: 9333,
    browserStartTimeoutMs: 800,
    browserStopTimeoutMs: 300,
    ...overrides,
  };
}

test('browser: buildBrowserArgs pins proxy, profile, debugging and leak-reduction flags', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const config = normalizeConfig(
    baseRaw(dir, {
      headless: true,
      extraBrowserArgs: ['--window-size=1280,900'],
      initialUrl: 'about:blank',
    }),
  );
  const args = buildBrowserArgs(config, RELAY_PORT);
  const has = (flag) => args.includes(flag);
  assert.ok(has(`--proxy-server=http://127.0.0.1:${RELAY_PORT}`));
  assert.ok(has('--proxy-bypass-list=<-loopback>'));
  assert.ok(has(`--user-data-dir=${config.profileDir}`));
  assert.ok(has(`--remote-debugging-port=${config.remoteDebuggingPort}`));
  assert.ok(has('--remote-debugging-address=127.0.0.1'));
  assert.ok(has('--no-first-run'));
  assert.ok(has('--no-default-browser-check'));
  assert.ok(has('--disable-quic'));
  assert.ok(has('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(has('--disable-background-networking'));
  assert.ok(has('--disable-component-update'));
  assert.ok(has('--disable-sync'));
  assert.ok(has('--disable-extensions'));
  assert.ok(has('--dns-prefetch-disable'));
  assert.ok(has('--headless=new'));
  assert.ok(has('--window-size=1280,900'));
  assert.equal(args[args.length - 1], 'about:blank', 'initial URL is the last argument');
  const features = args.find((a) => a.startsWith('--disable-features='));
  assert.ok(features && features.includes('Quic') && features.includes('DnsOverHttps'));
  assert.equal(args.filter((a) => a.startsWith('--proxy-server=')).length, 1);
  assert.equal(args.some((a) => a === '--no-proxy-server'), false);
});

test('browser: launch waits for CDP, spawns with pinned flags, holds the profile lock; stop releases it', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const cdp = await startMockCdpServer();
  t.after(cdp.close);
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: cdp.port }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const spawnImpl = createFakeSpawn();
  const exits = [];
  const manager = createBrowserManager({
    config,
    verifyDebugPortFree: false,
    relayPort: RELAY_PORT,
    spawnImpl,
    killImpl: (pid, child) => child.kill(),
    onExit: (info) => exits.push(info),
  });

  const info = await manager.launch();
  assert.equal(info.running, true);
  assert.equal(info.pid, spawnImpl.children[0].pid);
  assert.equal(info.cdpEndpoint, `http://127.0.0.1:${cdp.port}`);
  assert.equal(spawnImpl.calls.length, 1);
  const call = spawnImpl.calls[0];
  assert.equal(call.cmd, config.browserPath);
  assert.ok(call.args.includes(`--proxy-server=http://127.0.0.1:${RELAY_PORT}`));
  assert.ok(call.args.includes(`--user-data-dir=${config.profileDir}`));
  assert.ok(fs.existsSync(config.profileDir));
  const lock = JSON.parse(fs.readFileSync(config.lockPath, 'utf8'));
  assert.equal(lock.pid, process.pid);
  assert.equal(lock.stationId, 'stn_test');
  assert.ok(cdp.stats.versionRequests >= 1);

  // Idempotent while running: no second process.
  const again = await manager.launch();
  assert.equal(again.pid, info.pid);
  assert.equal(spawnImpl.calls.length, 1);

  await manager.stop();
  assert.equal(manager.info().running, false);
  assert.equal(fs.existsSync(config.lockPath), false, 'lock is released on stop');
  assert.equal(spawnImpl.children[0].killCalls, 1);
  assert.deepEqual(exits, [], 'clean stop must not be reported as an unexpected exit');
});

test('browser: a second manager cannot launch on the same profile while the lock is held', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const cdp = await startMockCdpServer();
  t.after(cdp.close);
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: cdp.port }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const spawn1 = createFakeSpawn();
  const spawn2 = createFakeSpawn({ pid: 8000 });
  const manager1 = createBrowserManager({ config, relayPort: RELAY_PORT, verifyDebugPortFree: false, spawnImpl: spawn1, killImpl: (p, c) => c.kill() });
  const manager2 = createBrowserManager({ config, relayPort: RELAY_PORT, verifyDebugPortFree: false, spawnImpl: spawn2, killImpl: (p, c) => c.kill() });

  await manager1.launch();
  await assert.rejects(
    () => manager2.launch(),
    (err) => err.code === 'profile_in_use',
  );
  assert.equal(spawn2.calls.length, 0, 'second browser must not be spawned');
  assert.equal(spawn1.calls.length, 1);

  await manager1.stop();
  const info2 = await manager2.launch();
  assert.equal(info2.running, true);
  assert.equal(spawn2.calls.length, 1);
  await manager2.stop();
});

test('browser: stale locks from dead processes are cleaned up', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const cdp = await startMockCdpServer();
  t.after(cdp.close);
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: cdp.port }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  fs.mkdirSync(path.dirname(config.lockPath), { recursive: true });
  fs.writeFileSync(config.lockPath, JSON.stringify({ stationId: 'stn_test', pid: 999999, startedAt: new Date(0).toISOString() }));
  const spawnImpl = createFakeSpawn();
  const manager = createBrowserManager({ config, relayPort: RELAY_PORT, verifyDebugPortFree: false, spawnImpl, killImpl: (p, c) => c.kill() });
  const info = await manager.launch();
  assert.equal(info.running, true);
  assert.equal(JSON.parse(fs.readFileSync(config.lockPath, 'utf8')).pid, process.pid);
  await manager.stop();
});

test('browser: refuses to launch when the remote debugging port is already occupied', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const cdp = await startMockCdpServer();
  t.after(cdp.close);
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: cdp.port }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const spawnImpl = createFakeSpawn();
  // Default verifyDebugPortFree: true — the mock CDP server occupies the port.
  const manager = createBrowserManager({ config, relayPort: RELAY_PORT, spawnImpl, killImpl: (p, c) => c.kill() });
  await assert.rejects(
    () => manager.launch(),
    (err) => err.code === 'remote_debugging_port_in_use',
  );
  assert.equal(spawnImpl.calls.length, 0);
  assert.equal(fs.existsSync(config.lockPath), false);
  assert.equal(cdp.stats.versionRequests, 0, 'a foreign CDP endpoint must never be probed/accepted');
});

test('browser: missing executable fails without spawning or taking the lock', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const config = normalizeConfig(baseRaw(dir, { browserPath: path.join(dir, 'does-not-exist.exe') }));
  const spawnImpl = createFakeSpawn();
  const manager = createBrowserManager({ config, relayPort: RELAY_PORT, verifyDebugPortFree: false, spawnImpl, killImpl: (p, c) => c.kill() });
  await assert.rejects(
    () => manager.launch(),
    (err) => err.code === 'browser_not_found',
  );
  assert.equal(spawnImpl.calls.length, 0);
  assert.equal(fs.existsSync(config.lockPath), false);
});

test('browser: process exiting before CDP is ready rejects and releases the lock', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const port = await getFreePort();
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: port, browserStartTimeoutMs: 600 }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const baseSpawn = createFakeSpawn();
  const spawnImpl = (cmd, args, opts) => {
    const child = baseSpawn(cmd, args, opts);
    setImmediate(() => child.emit('exit', 7, null));
    return child;
  };
  const exits = [];
  const manager = createBrowserManager({
    config,
    verifyDebugPortFree: false,
    relayPort: RELAY_PORT,
    spawnImpl,
    killImpl: (p, c) => c.kill(),
    onExit: (info) => exits.push(info),
  });
  await assert.rejects(
    () => manager.launch(),
    (err) => err.code === 'browser_exited_before_ready',
  );
  assert.equal(manager.info().running, false);
  assert.equal(fs.existsSync(config.lockPath), false);
  assert.equal(exits.length, 1, 'unexpected early exit is reported to the runner');
  assert.equal(exits[0].code, 7);
});

test('browser: CDP readiness timeout kills the process and releases the lock', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const port = await getFreePort();
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: port, browserStartTimeoutMs: 150 }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const spawnImpl = createFakeSpawn();
  const manager = createBrowserManager({ config, relayPort: RELAY_PORT, verifyDebugPortFree: false, spawnImpl, killImpl: (p, c) => c.kill() });
  await assert.rejects(
    () => manager.launch(),
    (err) => err.code === 'browser_start_timeout',
  );
  assert.ok(spawnImpl.children[0].killCalls >= 1, 'timed-out browser must be killed');
  assert.equal(manager.info().running, false);
  assert.equal(fs.existsSync(config.lockPath), false);
});

test('browser: unexpected exit releases the lock and notifies onExit; stop on a dead process is a no-op', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const cdp = await startMockCdpServer();
  t.after(cdp.close);
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: cdp.port }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const spawnImpl = createFakeSpawn();
  const exits = [];
  const manager = createBrowserManager({
    config,
    verifyDebugPortFree: false,
    relayPort: RELAY_PORT,
    spawnImpl,
    killImpl: (p, c) => c.kill(),
    onExit: (info) => exits.push(info),
  });
  await manager.launch();
  spawnImpl.children[0].emit('exit', 137, null);
  assert.equal(manager.info().running, false);
  assert.equal(fs.existsSync(config.lockPath), false);
  assert.equal(exits.length, 1);
  assert.equal(exits[0].code, 137);
  assert.equal(exits[0].expected, false);
  await manager.stop();
  assert.equal(manager.info().running, false);
});

test('browser: stop timeout still releases the lock and clears state', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const cdp = await startMockCdpServer();
  t.after(cdp.close);
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: cdp.port, browserStopTimeoutMs: 120 }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const spawnImpl = createFakeSpawn({ autoExitOnKill: false });
  const manager = createBrowserManager({
    config,
    verifyDebugPortFree: false,
    relayPort: RELAY_PORT,
    spawnImpl,
    killImpl: (pid, child) => {
      child.killCalls += 1; // process ignores SIGTERM in this simulation
    },
  });
  await manager.launch();
  const started = Date.now();
  await manager.stop();
  assert.ok(Date.now() - started >= 100);
  assert.equal(manager.info().running, false);
  assert.equal(fs.existsSync(config.lockPath), false);
});

test('browser: wipeProfile removes the profile only while stopped; retain keeps it', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const cdp = await startMockCdpServer();
  t.after(cdp.close);
  const config = normalizeConfig(baseRaw(dir, { remoteDebuggingPort: cdp.port }));
  fs.writeFileSync(config.browserPath, 'fake-binary', 'utf8');
  const spawnImpl = createFakeSpawn();
  const manager = createBrowserManager({ config, relayPort: RELAY_PORT, verifyDebugPortFree: false, spawnImpl, killImpl: (p, c) => c.kill() });
  await manager.launch();
  fs.writeFileSync(path.join(config.profileDir, 'Cookies'), 'dummy-cookie-jar', 'utf8');
  await assert.rejects(
    () => manager.wipeProfile(),
    (err) => err.code === 'browser_running',
  );
  await manager.stop();
  assert.ok(fs.existsSync(path.join(config.profileDir, 'Cookies')), 'profile retained after stop by default');
  await manager.wipeProfile();
  assert.equal(fs.existsSync(config.profileDir), false, 'profile removed by wipeProfile');
});

test('browser: session descriptor write/overwrite/remove', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const descriptorPath = path.join(dir, 'station', 'session.json');
  const data = {
    stationId: 'stn_test',
    leaseId: 'lse_test',
    memberId: 'mem_test',
    memberName: 'Mock Member',
    purpose: 'test purpose',
    expiresAt: '2026-01-01T00:10:00.000Z',
    cdpEndpoint: 'http://127.0.0.1:9333',
    browserPid: 1234,
    profileDir: path.join(dir, 'station', 'profile'),
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  writeSessionDescriptor(descriptorPath, data);
  assert.deepEqual(JSON.parse(fs.readFileSync(descriptorPath, 'utf8')), data);
  writeSessionDescriptor(descriptorPath, { ...data, expiresAt: '2026-01-01T00:20:00.000Z' });
  assert.equal(JSON.parse(fs.readFileSync(descriptorPath, 'utf8')).expiresAt, '2026-01-01T00:20:00.000Z');
  const leftovers = fs.readdirSync(path.dirname(descriptorPath)).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'atomic write leaves no temp files');
  removeSessionDescriptor(descriptorPath);
  assert.equal(fs.existsSync(descriptorPath), false);
  removeSessionDescriptor(descriptorPath); // idempotent
});

test('browser: profile lock helpers refuse live owners and remove stale locks', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const lockPath = path.join(dir, 'profile.lock');
  acquireProfileLock(lockPath, { stationId: 'stn_test' });
  assert.equal(fs.existsSync(lockPath), true);
  assert.throws(() => acquireProfileLock(lockPath, { stationId: 'stn_test' }), (err) => err.code === 'profile_in_use');
  // A different owner pid that is dead -> stale lock is cleaned.
  fs.writeFileSync(lockPath, JSON.stringify({ stationId: 'stn_test', pid: 999999 }));
  acquireProfileLock(lockPath, { stationId: 'stn_test' });
  releaseProfileLock(lockPath);
  assert.equal(fs.existsSync(lockPath), false);
  releaseProfileLock(lockPath); // idempotent
});
