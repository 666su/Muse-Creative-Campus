// Desktop-side supervisor for shared account-station runner processes.
//
// One station = one runner process = one isolated Chromium profile pinned to
// one static upstream HTTP proxy. The desktop app writes a NON-SECRET runner
// config (station id, control plane URL, browser path, profile dir, expected
// IP, ports, initial URL) and passes the station token and the upstream proxy
// URL (which may contain credentials) only through the child process
// environment. Both secrets are persisted encrypted via StationSecretStore.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StationSecretStore } from './station-secrets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_RUNNER_CLI = path.resolve(__dirname, '..', 'account-station', 'runner', 'src', 'cli.js');

const SERVICE_INITIAL_URL = Object.freeze({
  google: 'https://accounts.google.com/',
  microsoft: 'https://login.microsoftonline.com/',
  github: 'https://github.com/login',
});

export function defaultInitialUrlFor(service) {
  return SERVICE_INITIAL_URL[String(service || '').toLowerCase()] || 'about:blank';
}

export function detectBrowserPath({ env = process.env, platform = process.platform, existsSync = fs.existsSync } = {}) {
  const candidates = [];
  if (env.MUSE_CAMPUS_BROWSER_PATH) candidates.push(env.MUSE_CAMPUS_BROWSER_PATH);
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/microsoft-edge',
    );
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try { if (existsSync(candidate)) return candidate; } catch { /* next */ }
  }
  return null;
}

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('could not allocate a loopback port'))));
    });
  });
}

function childEnv(baseEnv, extra) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (/^(MCC_|MAS_|ACCOUNT_STATION_)/.test(key)) continue;
    if (key === 'ELECTRON_RUN_AS_NODE') continue;
    env[key] = value;
  }
  // The packaged desktop executable doubles as a Node 24 runtime when this
  // flag is set; the runner only uses built-in modules.
  env.ELECTRON_RUN_AS_NODE = '1';
  return { ...env, ...extra };
}

function sanitizeLogLine(line) {
  return String(line)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@"']+)@/gi, '$1***@')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .slice(0, 600);
}

function parseRunnerLine(line) {
  const text = String(line || '');
  const match = /^\[station-runner\]\s*(\{.*\})\s*$/.exec(text);
  if (!match) return null;
  try {
    const record = JSON.parse(match[1]);
    if (!record || typeof record !== 'object') return null;
    return {
      ts: typeof record.ts === 'string' ? record.ts : null,
      level: typeof record.level === 'string' ? record.level : 'info',
      event: typeof record.event === 'string' ? record.event : '',
      message: typeof record.message === 'string' ? record.message : '',
      code: typeof record.code === 'string' ? record.code : '',
      reason: typeof record.reason === 'string' ? record.reason : '',
      outcome: typeof record.outcome === 'string' ? record.outcome : '',
      observedIp: typeof record.observedIp === 'string' ? record.observedIp : '',
    };
  } catch {
    return null;
  }
}

export function createRunnerSupervisor({
  userData,
  controlPlaneUrl,
  safeStorage,
  runnerCliPath = DEFAULT_RUNNER_CLI,
  spawnImpl = spawn,
  spawnSyncImpl = spawnSync,
  processExecPath = process.execPath,
  env = process.env,
  platform = process.platform,
  existsSync = fs.existsSync,
  now = () => Date.now(),
} = {}) {
  const root = path.resolve(String(userData || ''));
  if (!root) throw new Error('runner supervisor requires a userData directory');
  const secrets = new StationSecretStore(path.join(root, 'account-station-runner-secrets.json'), safeStorage);
  const settingsFile = path.join(root, 'account-station-runners.json');
  const baseUrl = String(controlPlaneUrl || '').replace(/\/+$/, '');
  const runners = new Map();

  function loadSettingsFile() {
    try {
      const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      const stations = parsed && typeof parsed.stations === 'object' && parsed.stations ? parsed.stations : {};
      return { version: 1, stations };
    } catch {
      return { version: 1, stations: {} };
    }
  }

  let settingsData = loadSettingsFile();

  function saveSettingsFile() {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    const tmp = `${settingsFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(settingsData, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, settingsFile);
  }

  function getSettings(stationId) {
    const raw = settingsData.stations[stationId];
    return raw && typeof raw === 'object' ? { ...raw } : {};
  }

  function setSettings(stationId, patch) {
    const next = { ...getSettings(stationId) };
    for (const [key, value] of Object.entries(patch || {})) {
      if (value === undefined || value === null || value === '') delete next[key];
      else next[key] = value;
    }
    settingsData.stations[stationId] = next;
    saveSettingsFile();
    return next;
  }

  function runnerDir(stationId) {
    return path.join(root, 'account-station', 'runner', stationId);
  }

  function descriptorPath(stationId) {
    return path.join(runnerDir(stationId), 'session.json');
  }

  function readDescriptor(stationId) {
    try {
      const parsed = JSON.parse(fs.readFileSync(descriptorPath(stationId), 'utf8'));
      if (!parsed || typeof parsed !== 'object') return null;
      if (parsed.stationId !== stationId) return null;
      return {
        leaseId: typeof parsed.leaseId === 'string' ? parsed.leaseId : null,
        memberId: typeof parsed.memberId === 'string' ? parsed.memberId : null,
        memberName: typeof parsed.memberName === 'string' ? parsed.memberName : null,
        purpose: typeof parsed.purpose === 'string' ? parsed.purpose : null,
        expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt : null,
        cdpEndpoint: typeof parsed.cdpEndpoint === 'string' ? parsed.cdpEndpoint : null,
        browserPid: Number.isInteger(parsed.browserPid) ? parsed.browserPid : null,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      };
    } catch {
      return null;
    }
  }

  function blankState(stationId) {
    return {
      stationId,
      running: false,
      pid: null,
      exitCode: null,
      signal: null,
      startedAt: null,
      stoppedAt: null,
      lastEvent: null,
      lastLine: '',
      error: null,
      logPath: path.join(runnerDir(stationId), 'runner.log'),
      configPath: path.join(runnerDir(stationId), 'config.json'),
    };
  }

  function stateFor(stationId) {
    if (!runners.has(stationId)) runners.set(stationId, blankState(stationId));
    return runners.get(stationId);
  }

  function publicStatus(stationId) {
    const state = stateFor(stationId);
    const alive = Boolean(state.child && state.running);
    return {
      stationId,
      running: alive,
      pid: alive ? state.pid : null,
      exitCode: state.running ? null : state.exitCode,
      signal: state.running ? null : state.signal,
      startedAt: state.startedAt,
      stoppedAt: state.stoppedAt,
      lastEvent: state.lastEvent,
      lastLine: state.lastLine,
      error: state.error,
      logPath: state.logPath,
      configPath: state.configPath,
      session: readDescriptor(stationId),
      settings: getSettings(stationId),
    };
  }

  function killTree(pid, child, { sync = false } = {}) {
    if (!pid) return;
    if (platform === 'win32') {
      const args = ['/pid', String(pid), '/T', '/F'];
      try {
        if (sync) spawnSyncImpl('taskkill', args, { windowsHide: true, stdio: 'ignore' });
        else spawnImpl('taskkill', args, { windowsHide: true, stdio: 'ignore' });
      } catch { /* fall through to child.kill */ }
    }
    try {
      if (child && typeof child.kill === 'function') child.kill('SIGTERM');
      else if (platform !== 'win32') process.kill(pid, 'SIGTERM');
    } catch { /* already gone */ }
  }

  async function stop(stationId, { sync = false } = {}) {
    const state = stateFor(stationId);
    const child = state.child;
    const pid = state.pid;
    state.running = false;
    state.child = null;
    state.pid = null;
    state.stoppedAt = new Date(now()).toISOString();
    if (pid) killTree(pid, child, { sync });
    return publicStatus(stationId);
  }

  async function start({ station, proxyUrl, stationToken, settings } = {}) {
    const stationId = station?.id;
    if (!stationId) throw new Error('缺少号机 ID。');
    await stop(stationId);
    const state = stateFor(stationId);
    state.exitCode = null;
    state.signal = null;
    state.error = null;
    state.lastEvent = null;
    state.lastLine = '';
    if (!stationToken || !proxyUrl) {
      state.error = '缺少号机令牌或静态代理，无法启动号机进程。';
      return publicStatus(stationId);
    }
    if (!station.expectedIp) {
      state.error = '号机缺少固定出口 IP。';
      return publicStatus(stationId);
    }
    const mergedSettings = { ...getSettings(stationId), ...(settings || {}) };
    const browserPath = mergedSettings.browserPath || detectBrowserPath({ env, platform, existsSync });
    if (!browserPath) {
      state.error = '未找到 Chrome 或 Edge 浏览器；请在号机设置中填写浏览器路径。';
      return publicStatus(stationId);
    }
    try {
      if (!existsSync(browserPath)) throw new Error('browser_missing');
    } catch {
      state.error = '浏览器路径不存在，请检查号机设置。';
      return publicStatus(stationId);
    }

    const dir = runnerDir(stationId);
    fs.mkdirSync(dir, { recursive: true });
    const profileDir = path.join(dir, 'profile');
    let relayPort;
    let cdpPort;
    try {
      relayPort = await pickFreePort();
      do { cdpPort = await pickFreePort(); } while (cdpPort === relayPort);
    } catch (error) {
      state.error = `无法分配本机端口：${error?.message || '未知错误'}`;
      return publicStatus(stationId);
    }

    const config = {
      stationId,
      controlPlaneUrl: baseUrl,
      browserPath,
      profileDir,
      localRelayPort: relayPort,
      expectedIp: station.expectedIp,
      ipCheckUrl: mergedSettings.ipCheckUrl || 'https://api.ipify.org?format=json',
      heartbeatIntervalMs: 30000,
      sessionPollIntervalMs: 3000,
      remoteDebuggingPort: cdpPort,
      browserMode: mergedSettings.browserMode === 'always' ? 'always' : 'on-demand',
      onReleaseProfile: mergedSettings.onReleaseProfile === 'wipe' ? 'wipe' : 'retain',
      headless: mergedSettings.headless === true,
      initialUrl: mergedSettings.initialUrl || defaultInitialUrlFor(station.service),
      browserStartTimeoutMs: 15000,
      browserStopTimeoutMs: 5000,
      verifyTimeoutMs: 10000,
      requestTimeoutMs: 5000,
      logLevel: 'info',
    };
    const configPath = path.join(dir, 'config.json');
    const tmp = `${configPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, configPath);
    setSettings(stationId, {
      browserPath: mergedSettings.browserPath || '',
      initialUrl: mergedSettings.initialUrl || '',
      ipCheckUrl: mergedSettings.ipCheckUrl || '',
      browserMode: config.browserMode,
      onReleaseProfile: config.onReleaseProfile,
      headless: config.headless ? true : '',
    });

    const logPath = path.join(dir, 'runner.log');
    let child;
    try {
      child = spawnImpl(processExecPath, [runnerCliPath, 'start', '--config', configPath], {
        cwd: dir,
        env: childEnv(env, {
          MCC_STATION_TOKEN: stationToken,
          MCC_UPSTREAM_PROXY_URL: proxyUrl,
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      state.error = `无法启动号机进程：${error?.message || '未知错误'}`;
      return publicStatus(stationId);
    }

    state.child = child;
    state.pid = Number.isInteger(child.pid) ? child.pid : null;
    state.running = true;
    state.startedAt = new Date(now()).toISOString();
    state.exitCode = null;

    let buffer = '';
    const handleChunk = (chunk) => {
      buffer += String(chunk);
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        const safe = sanitizeLogLine(line);
        state.lastLine = safe;
        const parsed = parseRunnerLine(line);
        if (parsed) state.lastEvent = parsed;
        try { fs.appendFileSync(logPath, `${safe}\n`, { mode: 0o600 }); } catch { /* ignore */ }
      }
    };
    try {
      child.stdout?.on?.('data', handleChunk);
      child.stderr?.on?.('data', handleChunk);
      child.on?.('error', (error) => {
        state.running = false;
        state.error = `号机进程启动失败：${error?.message || '未知错误'}`;
        state.lastLine = state.error;
        state.child = null;
        state.pid = null;
      });
      child.on?.('exit', (code, signal) => {
        if (state.child === child) {
          state.running = false;
          state.child = null;
          state.pid = null;
          state.exitCode = code;
          state.signal = signal || null;
          state.stoppedAt = new Date(now()).toISOString();
          if (!state.error && code !== 0 && code !== null) {
            state.error = `号机进程已退出（退出码 ${code}）`;
          }
        }
      });
    } catch { /* ignore listener attach errors in fakes */ }

    return publicStatus(stationId);
  }

  async function saveSecret(stationId, patch) {
    let current = null;
    try { current = await secrets.get(stationId); } catch { current = null; }
    const next = { ...(current || {}), ...(patch || {}) };
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'proxyUrl') && !patch.proxyUrl) next.proxyUrl = '';
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'stationToken') && !patch.stationToken) next.stationToken = '';
    if (!next.stationToken && !next.proxyUrl) {
      await secrets.remove(stationId);
      return null;
    }
    return secrets.set(stationId, next);
  }

  async function getSecret(stationId) {
    try { return await secrets.get(stationId); } catch { return null; }
  }

  async function hasCompleteSecret(stationId) {
    const secret = await getSecret(stationId);
    return Boolean(secret && secret.stationToken && secret.proxyUrl);
  }

  async function restart(args) {
    await stop(args?.station?.id);
    return start(args);
  }

  async function stopAll({ sync = false } = {}) {
    const ids = [...runners.keys()];
    for (const id of ids) {
      try { await stop(id, { sync }); } catch { /* ignore */ }
    }
  }

  return {
    secrets,
    start,
    stop,
    restart,
    stopAll,
    status: publicStatus,
    getSettings,
    setSettings,
    saveSecret,
    getSecret,
    hasCompleteSecret,
    runnerDir,
    descriptorPath,
    detectBrowserPath: () => detectBrowserPath({ env, platform, existsSync }),
  };
}
