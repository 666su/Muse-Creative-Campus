/**
 * Isolated browser lifecycle for one station.
 *
 * - One dedicated `--user-data-dir` (profileDir) per station, guarded by a
 *   sibling lock file so only one runner/browser can own the profile.
 * - The browser is forced through the local pinned relay:
 *     --proxy-server=http://127.0.0.1:<relayPort>
 *     --proxy-bypass-list=<-loopback>   (nothing bypasses the relay)
 * - QUIC, WebRTC non-proxied UDP, DNS-over-HTTPS, DNS prefetch, sync,
 *   background networking and extensions are disabled (see buildBrowserArgs).
 * - The CDP endpoint listens on 127.0.0.1:<remoteDebuggingPort> only.
 * - No login/2FA automation: the runner only starts/stops the browser.
 *
 * Residual leaks that browser flags cannot fully close are documented in the
 * runner README (IPv6/OS-level traffic, Chrome updater, etc.).
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * Build the Chrome/Edge argument list. Pure function (exported for tests).
 * The proxy, profile and debugging arguments are always present and cannot be
 * overridden by extraBrowserArgs (validated in config.js).
 */
export function buildBrowserArgs(config, relayPort) {
  const args = [
    `--user-data-dir=${config.profileDir}`,
    `--remote-debugging-port=${config.remoteDebuggingPort}`,
    '--remote-debugging-address=127.0.0.1',
    `--proxy-server=http://127.0.0.1:${relayPort}`,
    '--proxy-bypass-list=<-loopback>',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-features=Quic,DnsOverHttps,Translate,MediaRouter,OptimizationHints,InterestFeedContentSuggestions,AutofillServerCommunication',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-domain-reliability',
    '--disable-client-side-phishing-detection',
    '--disable-breakpad',
    '--disable-extensions',
    '--no-pings',
    '--metrics-recording-only',
    '--dns-prefetch-disable',
  ];
  if (config.headless) args.push('--headless=new');
  if (Array.isArray(config.extraBrowserArgs) && config.extraBrowserArgs.length > 0) {
    args.push(...config.extraBrowserArgs);
  }
  if (config.initialUrl) args.push(config.initialUrl);
  return args;
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Acquire the exclusive profile lock. Refuses when another live process (or
 * another manager in this process) already holds it; removes stale locks left
 * by dead processes.
 */
export function acquireProfileLock(lockPath, { stationId, pid = process.pid, now = Date.now } = {}) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeFileSync(
          fd,
          JSON.stringify({ stationId, pid, startedAt: new Date(now()).toISOString() }),
          'utf8',
        );
      } finally {
        fs.closeSync(fd);
      }
      return { acquired: true, pid };
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        throw makeError(`profile lock could not be created (${err?.code || 'error'})`, 'profile_lock_failed');
      }
      let existing = null;
      try {
        existing = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      } catch {
        existing = null;
      }
      const existingPid = existing && Number.isInteger(existing.pid) ? existing.pid : null;
      if (existingPid !== null && (existingPid === pid || isProcessAlive(existingPid))) {
        throw makeError('profile is already in use by another runner or browser', 'profile_in_use');
      }
      // Stale or corrupt lock: remove and retry.
      try {
        fs.unlinkSync(lockPath);
      } catch (unlinkErr) {
        if (unlinkErr?.code !== 'ENOENT') {
          throw makeError('stale profile lock could not be removed', 'profile_lock_failed');
        }
      }
    }
  }
  throw makeError('profile lock could not be acquired', 'profile_in_use');
}

/** Release the profile lock if this process owns it (or the lock is unreadable). */
export function releaseProfileLock(lockPath, { pid = process.pid } = {}) {
  try {
    const text = fs.readFileSync(lockPath, 'utf8');
    let owner = null;
    try {
      owner = JSON.parse(text);
    } catch {
      owner = null;
    }
    if (owner && Number.isInteger(owner.pid) && owner.pid !== pid) return;
  } catch (err) {
    if (err?.code === 'ENOENT') return;
  }
  try {
    fs.unlinkSync(lockPath);
  } catch {
    /* ignore */
  }
}

function defaultKill(pid, child) {
  if (process.platform === 'win32' && pid) {
    try {
      const killer = nodeSpawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on('error', () => {});
      killer.unref?.();
    } catch {
      /* ignore */
    }
  }
  try {
    child?.kill?.();
  } catch {
    /* ignore */
  }
}

/** True when nothing is listening on 127.0.0.1:<port> (used before spawning Chrome). */
function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => {
      probe.close(() => resolve(true));
    });
  });
}

async function probeCdp(port, fetchImpl, timeoutMs = 800) {
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}/json/version`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const json = await response.json();
    return Boolean(json && (json.webSocketDebuggerUrl || json.Browser));
  } catch {
    return false;
  }
}

/**
 * @param {object} options
 * @param {object} options.config normalized runner config
 * @param {number} options.relayPort actual local relay port
 * @param {object} [options.logger]
 * @param {Function} [options.spawnImpl] child_process.spawn replacement (tests)
 * @param {(pid: number, child: any) => void} [options.killImpl] process killer (tests)
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.cdpPollIntervalMs]
 * @param {() => number} [options.now]
 * @param {(info: {code: number|null, signal: string|null, expected: boolean}) => void} [options.onExit]
 * @param {boolean} [options.verifyDebugPortFree] refuse to launch when the
 *   remote debugging port is already bound by another process (default true;
 *   tests that simulate CDP with a local mock server pass false).
 */
export function createBrowserManager({
  config,
  relayPort,
  logger = null,
  spawnImpl = nodeSpawn,
  killImpl = defaultKill,
  fetchImpl = globalThis.fetch,
  cdpPollIntervalMs = 100,
  now = Date.now,
  onExit = null,
  verifyDebugPortFree = true,
} = {}) {
  if (!config) throw new Error('createBrowserManager requires a normalized config.');
  if (!Number.isInteger(relayPort) || relayPort < 1 || relayPort > 65535) {
    throw new Error('createBrowserManager requires the actual local relay port.');
  }

  const state = {
    child: null,
    running: false,
    cdpReady: false,
    pid: null,
    lockHeld: false,
    expectedExit: false,
    lastExit: null,
  };
  let queue = Promise.resolve();
  let exitWaiters = [];

  function enqueue(fn) {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function releaseLock() {
    if (!state.lockHeld) return;
    state.lockHeld = false;
    releaseProfileLock(config.lockPath);
  }

  function currentInfo() {
    return {
      running: state.running && Boolean(state.child),
      pid: state.pid,
      cdpEndpoint: state.running ? `http://127.0.0.1:${config.remoteDebuggingPort}` : null,
      profileDir: config.profileDir,
      lockPath: config.lockPath,
    };
  }

  function handleExit(child, code, signal) {
    if (state.child !== child) return;
    const expected = state.expectedExit;
    state.child = null;
    state.running = false;
    state.cdpReady = false;
    state.pid = null;
    state.lastExit = { code: code ?? null, signal: signal ?? null, at: now() };
    releaseLock();
    const waiters = exitWaiters;
    exitWaiters = [];
    for (const waiter of waiters) waiter({ code: code ?? null, signal: signal ?? null });
    logger?.info('browser.process_exited', { code: code ?? null, signal: signal ?? null, expected });
    if (!expected) onExit?.({ code: code ?? null, signal: signal ?? null, expected: false });
  }

  async function killAndWait(child, pid) {
    state.expectedExit = true;
    const exited = new Promise((resolve) => exitWaiters.push(resolve));
    try {
      killImpl(pid, child);
    } catch (err) {
      logger?.warn('browser.kill_failed', { code: err?.code || 'error' });
    }
    const timeout = new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ timeout: true }), config.browserStopTimeoutMs);
      timer.unref?.();
    });
    const result = await Promise.race([exited, timeout]);
    if (result && result.timeout) {
      logger?.warn('browser.stop_timeout', { timeoutMs: config.browserStopTimeoutMs });
      if (state.child === child) {
        state.child = null;
        state.running = false;
        state.cdpReady = false;
        state.pid = null;
        state.lastExit = { code: null, signal: 'SIGKILL', at: now() };
        releaseLock();
        exitWaiters = [];
      }
    }
  }

  async function doLaunch() {
    if (state.running && state.child) return currentInfo();
    if (!config.browserPath) throw makeError('browserPath is not configured', 'browser_not_found');
    try {
      fs.accessSync(config.browserPath, fs.constants.F_OK);
    } catch {
      throw makeError('browser executable was not found at browserPath', 'browser_not_found');
    }
    if (verifyDebugPortFree && !(await isPortFree(config.remoteDebuggingPort))) {
      // Another process (possibly a stale Chrome) owns the debugging port.
      // Never probe/reuse a foreign CDP endpoint as if it were this station.
      throw makeError('remote debugging port is already in use on 127.0.0.1', 'remote_debugging_port_in_use');
    }
    acquireProfileLock(config.lockPath, { stationId: config.stationId, now });
    state.lockHeld = true;
    state.lastExit = null;
    state.expectedExit = false;
    try {
      fs.mkdirSync(config.profileDir, { recursive: true, mode: 0o700 });
      const args = buildBrowserArgs(config, relayPort);
      let child;
      try {
        child = spawnImpl(config.browserPath, args, { stdio: 'ignore', windowsHide: false });
      } catch (err) {
        throw makeError(`browser process could not be started (${err?.code || 'spawn_error'})`, 'browser_spawn_failed');
      }
      if (!child || typeof child.once !== 'function') {
        throw makeError('browser process could not be started', 'browser_spawn_failed');
      }
      state.child = child;
      state.pid = Number.isInteger(child.pid) ? child.pid : null;
      state.running = false;
      state.cdpReady = false;
      child.once('exit', (code, signal) => handleExit(child, code, signal));
      child.once('error', (err) => {
        logger?.warn('browser.spawn_error', { code: err?.code || 'error' });
        handleExit(child, null, null);
      });

      const deadline = now() + config.browserStartTimeoutMs;
      let ready = false;
      for (;;) {
        if (state.child !== child || state.lastExit) {
          throw makeError('browser exited before the CDP endpoint became ready', 'browser_exited_before_ready');
        }
        if (await probeCdp(config.remoteDebuggingPort, fetchImpl)) {
          ready = true;
          break;
        }
        if (state.child !== child || state.lastExit) {
          throw makeError('browser exited before the CDP endpoint became ready', 'browser_exited_before_ready');
        }
        const remaining = deadline - now();
        if (remaining <= 0) break;
        await sleep(Math.min(cdpPollIntervalMs, remaining));
      }
      if (!ready) {
        await killAndWait(child, state.pid);
        throw makeError('browser CDP endpoint did not become ready before timeout', 'browser_start_timeout');
      }
      state.running = true;
      state.cdpReady = true;
      logger?.info('browser.launched', {
        pid: state.pid,
        cdpEndpoint: `http://127.0.0.1:${config.remoteDebuggingPort}`,
        relayPort,
      });
      return currentInfo();
    } catch (err) {
      // Clean up any half-started process and the lock before propagating.
      const child = state.child;
      if (child) {
        try {
          await killAndWait(child, state.pid);
        } catch {
          /* ignore */
        }
      }
      if (state.child === child) {
        state.child = null;
        state.running = false;
        state.cdpReady = false;
        state.pid = null;
      }
      releaseLock();
      throw err;
    }
  }

  async function doStop() {
    const child = state.child;
    if (!child) {
      releaseLock();
      return { stopped: false };
    }
    await killAndWait(child, state.pid);
    return { stopped: true };
  }

  async function doWipe() {
    if (state.child || state.running) {
      throw makeError('cannot wipe the profile while the browser is running', 'browser_running');
    }
    fs.rmSync(config.profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return { wiped: true };
  }

  return {
    launch: () => enqueue(doLaunch),
    stop: () => enqueue(doStop),
    wipeProfile: () => enqueue(doWipe),
    info: currentInfo,
    get lockPath() {
      return config.lockPath;
    },
    get cdpEndpoint() {
      return state.running ? `http://127.0.0.1:${config.remoteDebuggingPort}` : null;
    },
  };
}

/**
 * Atomically write the local session descriptor consumed by the desktop app.
 * The file contains lease metadata and the CDP endpoint, never credentials.
 */
export function writeSessionDescriptor(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      /* ignore */
    }
    fs.renameSync(tmp, filePath);
  }
}

export function removeSessionDescriptor(filePath) {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    /* ignore */
  }
}
