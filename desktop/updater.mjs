// Muse Creative Campus — Windows NSIS application updates.
//
// Policy:
// - Only an installed NSIS build on Windows is supported. Dev runs, portable
//   builds (PORTABLE_EXECUTABLE_* environment) and unpacked builds (no NSIS
//   uninstaller next to the executable) are detected and refused.
// - Updates are never checked, downloaded or installed automatically. The
//   user must click each step in Settings; installation happens only after
//   electron-updater has downloaded and validated the package and the user
//   explicitly confirms "Restart and Install".
// - The feed is pinned in code to the Muse repository's HTTPS Release
//   channel (generic provider + campus-win.yml). No renderer input is used
//   to select a feed, channel or package.
// - electron-updater's default integrity/signature options are kept. We do
//   not set verifyUpdateCodeSignature or publisherName and never enable
//   downgrades. electron-updater verifies the manifest SHA-512 and runs
//   Authenticode verification automatically when app-update.yml carries a
//   publisherName from a signed build.
import fs from 'node:fs';
import path from 'node:path';

export const UPDATE_PRODUCT_NAME = 'Muse Creative Campus';
export const UPDATE_REPOSITORY = '666su/Muse-Creative-Campus';
export const UPDATE_FEED_URL = 'https://github.com/666su/Muse-Creative-Campus/releases/latest/download';
export const UPDATE_CHANNEL = 'campus-win';
export const UPDATE_MANIFEST_FILE = 'campus-win.yml';
export const UPDATE_FEED = Object.freeze({
  provider: 'generic',
  url: UPDATE_FEED_URL,
  channel: UPDATE_CHANNEL,
});
export const UPDATE_IPC = Object.freeze({
  state: 'updates:state',
  check: 'updates:check',
  download: 'updates:download',
  install: 'updates:install',
  changed: 'updates:changed',
});

export function expectedUpdateArtifactName(version) {
  return `Muse-Creative-Campus-${version}-setup.exe`;
}

export function isValidSha512Base64(value) {
  if (typeof value !== 'string' || value.length !== 88) return false;
  if (!/^[A-Za-z0-9+/]{86}==$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === 64 && decoded.toString('base64') === value;
}

export function detectUpdateInstallMode({
  platform = process.platform,
  isPackaged = false,
  env = process.env,
  execPath = process.execPath,
  productName = UPDATE_PRODUCT_NAME,
  existsSync = fs.existsSync,
} = {}) {
  if (platform !== 'win32') {
    return { supported: false, mode: 'unsupported-platform' };
  }
  if (!isPackaged) {
    return { supported: false, mode: 'dev' };
  }
  const portable = Boolean(
    env?.PORTABLE_EXECUTABLE_DIR
    || env?.PORTABLE_EXECUTABLE_FILE
    || env?.PORTABLE_EXECUTABLE_APP_FILENAME,
  );
  if (portable) {
    return { supported: false, mode: 'portable' };
  }
  const exe = typeof execPath === 'string' ? execPath.trim() : '';
  if (!exe) {
    return { supported: false, mode: 'unpacked' };
  }
  const uninstallerPath = path.join(path.dirname(exe), `Uninstall ${productName}.exe`);
  let installed = false;
  try {
    installed = Boolean(existsSync(uninstallerPath));
  } catch {
    installed = false;
  }
  if (!installed) {
    return { supported: false, mode: 'unpacked' };
  }
  return { supported: true, mode: 'nsis', uninstallerPath };
}

export function validateUpdateInfo(info) {
  if (!info || typeof info !== 'object' || Array.isArray(info)) {
    return { ok: false, reason: 'invalid_manifest' };
  }
  const version = typeof info.version === 'string' ? info.version.trim() : '';
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    return { ok: false, reason: 'invalid_version' };
  }
  const files = Array.isArray(info.files) ? info.files : [];
  if (files.length !== 1) {
    return { ok: false, reason: files.length ? 'unexpected_files' : 'missing_files' };
  }
  const file = files[0];
  const url = typeof file?.url === 'string' ? file.url : '';
  const expectedName = expectedUpdateArtifactName(version);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.exe$/i.test(url) || url !== expectedName) {
    return { ok: false, reason: 'unexpected_artifact' };
  }
  if (typeof info.path === 'string' && info.path !== url) {
    return { ok: false, reason: 'path_mismatch' };
  }
  const sha512 = typeof file?.sha512 === 'string' ? file.sha512 : '';
  if (!isValidSha512Base64(sha512)) {
    return { ok: false, reason: 'invalid_sha512' };
  }
  return { ok: true, version, file: { url, sha512 } };
}

export function normalizeReleaseNotes(value) {
  let text = '';
  if (typeof value === 'string') {
    text = value;
  } else if (Array.isArray(value)) {
    text = value.map((entry) => {
      if (typeof entry === 'string') return entry;
      if (!entry || typeof entry !== 'object') return '';
      const version = typeof entry.version === 'string' && entry.version.trim() ? `v${entry.version.trim()}\n` : '';
      return `${version}${typeof entry.note === 'string' ? entry.note : ''}`;
    }).filter(Boolean).join('\n\n');
  } else if (value && typeof value === 'object' && typeof value.note === 'string') {
    text = value.note;
  }
  if (!text.trim()) return null;
  text = text
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return null;
  if (text.length > 2000) text = `${text.slice(0, 2000).trimEnd()}…`;
  return text;
}

function normalizeReleaseDate(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text.slice(0, 64) : null;
}

export function sanitizeUpdateError(error, fallbackCode = 'update_error') {
  let code = fallbackCode;
  try {
    if (typeof error?.code === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(error.code)) {
      code = error.code;
    }
  } catch { /* keep fallback */ }
  let message = '';
  try {
    message = String(error?.message ?? error ?? '');
  } catch {
    message = '';
  }
  message = message
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (message.length > 400) message = `${message.slice(0, 400)}…`;
  return { code, message };
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function createUpdateService(options = {}) {
  const {
    autoUpdater,
    app = null,
    platform = process.platform,
    isPackaged = false,
    env = process.env,
    execPath = process.execPath,
    productName = UPDATE_PRODUCT_NAME,
    existsSync = fs.existsSync,
    currentVersion = app?.getVersion?.() ?? '0.0.0',
    onStateChange = null,
    now = () => Date.now(),
  } = options;

  const installMode = detectUpdateInstallMode({
    platform,
    isPackaged,
    env,
    execPath,
    productName,
    existsSync,
  });
  const supported = installMode.supported;
  let state = {
    supported,
    mode: installMode.mode,
    status: supported ? 'idle' : 'unsupported',
    currentVersion: String(currentVersion),
    channel: UPDATE_CHANNEL,
    manifest: UPDATE_MANIFEST_FILE,
    availableVersion: null,
    releaseDate: null,
    releaseNotes: null,
    progress: null,
    error: null,
    checkedAt: null,
    downloadedAt: null,
  };
  let initialized = false;
  let handlers = null;
  let manifestAccepted = false;
  let downloadedReady = false;
  let checkInFlight = null;
  let downloadInFlight = null;
  const listeners = new Set();

  function getState() {
    return {
      ...state,
      progress: state.progress ? { ...state.progress } : null,
      error: state.error ? { ...state.error } : null,
    };
  }

  function emitState() {
    for (const listener of listeners) {
      try {
        listener(getState());
      } catch { /* ignore listener failures */ }
    }
    if (typeof onStateChange === 'function') {
      try {
        onStateChange(getState());
      } catch { /* ignore broadcast failures */ }
    }
  }

  function setState(patch) {
    state = { ...state, ...patch };
    emitState();
  }

  function setError(error, retry, fallbackCode) {
    setState({
      status: 'error',
      error: { ...sanitizeUpdateError(error, fallbackCode), retry },
    });
  }

  function handleChecking() {
    if (!supported) return;
    if (['checking', 'downloading', 'downloaded', 'installing'].includes(state.status)) return;
    manifestAccepted = false;
    downloadedReady = false;
    setState({
      status: 'checking',
      availableVersion: null,
      releaseDate: null,
      releaseNotes: null,
      progress: null,
      error: null,
      checkedAt: null,
      downloadedAt: null,
    });
  }

  function handleUpdateAvailable(info) {
    if (!supported) return;
    const validation = validateUpdateInfo(info);
    if (!validation.ok) {
      manifestAccepted = false;
      downloadedReady = false;
      setState({
        status: 'error',
        availableVersion: null,
        releaseDate: null,
        releaseNotes: null,
        progress: null,
        error: {
          code: 'invalid_manifest',
          message: `manifest_rejected:${validation.reason}`,
          retry: 'check',
        },
      });
      return;
    }
    manifestAccepted = true;
    downloadedReady = false;
    setState({
      status: 'available',
      availableVersion: validation.version,
      releaseDate: normalizeReleaseDate(info?.releaseDate),
      releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
      progress: null,
      error: null,
      downloadedAt: null,
    });
  }

  function handleUpdateNotAvailable() {
    if (!supported) return;
    manifestAccepted = false;
    downloadedReady = false;
    setState({
      status: 'not-available',
      availableVersion: null,
      releaseDate: null,
      releaseNotes: null,
      progress: null,
      error: null,
      checkedAt: now(),
      downloadedAt: null,
    });
  }

  function handleDownloadProgress(progress) {
    if (!supported || state.status !== 'downloading') return;
    const rawPercent = Number(progress?.percent);
    const percent = Number.isFinite(rawPercent) ? Math.max(0, Math.min(100, rawPercent)) : 0;
    setState({
      progress: {
        percent: Math.round(percent * 10) / 10,
        transferred: finiteNumber(progress?.transferred),
        total: finiteNumber(progress?.total),
        bytesPerSecond: finiteNumber(progress?.bytesPerSecond),
      },
    });
  }

  function handleUpdateDownloaded() {
    if (!supported) return;
    downloadedReady = true;
    const previousProgress = state.progress;
    setState({
      status: 'downloaded',
      progress: previousProgress
        ? { ...previousProgress, percent: 100 }
        : { percent: 100, transferred: null, total: null, bytesPerSecond: null },
      error: null,
      downloadedAt: now(),
    });
  }

  function handleUpdaterError(error) {
    if (!supported || state.status === 'error') return;
    const previous = state.status;
    let retry = 'check';
    if (previous === 'downloading') retry = 'download';
    else if (previous === 'installing' || previous === 'downloaded') retry = downloadedReady ? 'install' : 'check';
    const fallback = retry === 'download'
      ? 'download_failed'
      : retry === 'install' ? 'install_failed' : 'check_failed';
    setError(error, retry, fallback);
  }

  function initialize() {
    if (initialized) return;
    if (!supported || !autoUpdater) {
      initialized = true;
      return;
    }

    // Never auto-check, auto-download, auto-install on quit, or downgrade.
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.autoRunAppAfterInstall = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.disableWebInstaller = true;
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.forceDevUpdateConfig = false;

    // Pin the source and channel. The channel is part of the generic feed
    // configuration (not the `autoUpdater.channel` setter, which would turn
    // allowDowngrade on). Keep downgrade explicitly locked off afterwards.
    autoUpdater.setFeedURL({ ...UPDATE_FEED });
    autoUpdater.allowDowngrade = false;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.autoRunAppAfterInstall = true;

    // Deliberately do not touch verifyUpdateCodeSignature or publisherName:
    // unsigned builds keep the default SHA-512-only verification, signed
    // builds keep electron-updater's Authenticode check.
    handlers = {
      checking: () => handleChecking(),
      available: (info) => handleUpdateAvailable(info),
      notAvailable: () => handleUpdateNotAvailable(),
      progress: (progress) => handleDownloadProgress(progress),
      downloaded: () => handleUpdateDownloaded(),
      error: (error) => handleUpdaterError(error),
    };
    if (typeof autoUpdater.on === 'function') {
      autoUpdater.on('checking-for-update', handlers.checking);
      autoUpdater.on('update-available', handlers.available);
      autoUpdater.on('update-not-available', handlers.notAvailable);
      autoUpdater.on('download-progress', handlers.progress);
      autoUpdater.on('update-downloaded', handlers.downloaded);
      autoUpdater.on('error', handlers.error);
    }
    initialized = true;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function check() {
    if (!supported) return { ok: false, code: 'unsupported', state: getState() };
    if (!autoUpdater) return { ok: false, code: 'unavailable', state: getState() };
    initialize();
    if (checkInFlight) return checkInFlight;
    if (state.status === 'downloaded') return { ok: false, code: 'downloaded', state: getState() };
    if (state.status === 'installing') return { ok: false, code: 'busy', state: getState() };
    if (state.status === 'checking' || state.status === 'downloading') {
      return { ok: false, code: 'busy', state: getState() };
    }

    manifestAccepted = false;
    downloadedReady = false;
    setState({
      status: 'checking',
      availableVersion: null,
      releaseDate: null,
      releaseNotes: null,
      progress: null,
      error: null,
      checkedAt: null,
      downloadedAt: null,
    });
    const run = (async () => {
      try {
        const result = await autoUpdater.checkForUpdates();
        if (state.status === 'checking') {
          if (result && result.isUpdateAvailable === true) {
            handleUpdateAvailable(result.updateInfo || result.versionInfo);
          } else if (result && result.isUpdateAvailable === false) {
            handleUpdateNotAvailable();
          } else {
            setError(new Error('Update check returned no result'), 'check', 'check_failed');
          }
        }
        if (state.status === 'error') {
          return { ok: false, code: state.error?.code || 'check_failed', error: state.error, state: getState() };
        }
        return { ok: true, state: getState() };
      } catch (error) {
        if (state.status !== 'error') setError(error, 'check', 'check_failed');
        return { ok: false, code: state.error?.code || 'check_failed', error: state.error, state: getState() };
      }
    })();
    checkInFlight = run;
    const clearCheck = () => {
      if (checkInFlight === run) checkInFlight = null;
    };
    run.then(clearCheck, clearCheck);
    return run;
  }

  function download() {
    if (!supported) return { ok: false, code: 'unsupported', state: getState() };
    if (!autoUpdater) return { ok: false, code: 'unavailable', state: getState() };
    initialize();
    if (downloadInFlight) return downloadInFlight;
    if (state.status === 'checking' || state.status === 'downloading' || state.status === 'installing') {
      return { ok: false, code: 'busy', state: getState() };
    }
    if (state.status === 'downloaded') return { ok: false, code: 'downloaded', state: getState() };
    const retryDownload = state.status === 'error'
      && state.error?.retry === 'download'
      && manifestAccepted
      && Boolean(state.availableVersion);
    if ((state.status !== 'available' && !retryDownload) || !manifestAccepted) {
      return { ok: false, code: 'not_available', state: getState() };
    }

    downloadedReady = false;
    setState({
      status: 'downloading',
      progress: { percent: 0, transferred: 0, total: null, bytesPerSecond: 0 },
      error: null,
      downloadedAt: null,
    });
    const run = (async () => {
      try {
        const files = await autoUpdater.downloadUpdate();
        if (state.status === 'downloading') {
          if (Array.isArray(files) && files.length > 0) handleUpdateDownloaded();
          else setError(new Error('Update download returned no package'), 'download', 'download_failed');
        }
        if (state.status === 'error') {
          return { ok: false, code: state.error?.code || 'download_failed', error: state.error, state: getState() };
        }
        return { ok: true, state: getState() };
      } catch (error) {
        if (state.status !== 'error') setError(error, 'download', 'download_failed');
        return { ok: false, code: state.error?.code || 'download_failed', error: state.error, state: getState() };
      }
    })();
    downloadInFlight = run;
    const clearDownload = () => {
      if (downloadInFlight === run) downloadInFlight = null;
    };
    run.then(clearDownload, clearDownload);
    return run;
  }

  function install() {
    if (!supported) return { ok: false, code: 'unsupported', state: getState() };
    if (!autoUpdater) return { ok: false, code: 'unavailable', state: getState() };
    initialize();
    if (state.status === 'installing') return { ok: false, code: 'busy', state: getState() };
    const retryInstall = state.status === 'error'
      && state.error?.retry === 'install'
      && downloadedReady;
    if ((state.status !== 'downloaded' && !retryInstall) || !downloadedReady) {
      return { ok: false, code: 'not_downloaded', state: getState() };
    }
    setState({ status: 'installing', error: null });
    try {
      autoUpdater.quitAndInstall(false, true);
      if (state.status === 'error') {
        return { ok: false, code: state.error?.code || 'install_failed', error: state.error, state: getState() };
      }
      return { ok: true, state: getState() };
    } catch (error) {
      setError(error, 'install', 'install_failed');
      return { ok: false, code: state.error?.code || 'install_failed', error: state.error, state: getState() };
    }
  }

  function dispose() {
    if (autoUpdater && handlers && typeof autoUpdater.removeListener === 'function') {
      autoUpdater.removeListener('checking-for-update', handlers.checking);
      autoUpdater.removeListener('update-available', handlers.available);
      autoUpdater.removeListener('update-not-available', handlers.notAvailable);
      autoUpdater.removeListener('download-progress', handlers.progress);
      autoUpdater.removeListener('update-downloaded', handlers.downloaded);
      autoUpdater.removeListener('error', handlers.error);
    }
    handlers = null;
    initialized = false;
    listeners.clear();
  }

  return {
    initialize,
    getState,
    subscribe,
    check,
    download,
    install,
    dispose,
    supported,
    installMode: Object.freeze({ ...installMode }),
  };
}

export function registerUpdateIpc({ ipcMain, service, isTrustedSender }) {
  const trusted = (event) => {
    try {
      return typeof isTrustedSender === 'function' && isTrustedSender(event) === true;
    } catch {
      return false;
    }
  };
  const handle = (channel, run) => {
    ipcMain.handle(channel, async (event) => {
      if (!trusted(event)) return { ok: false, code: 'untrusted_caller' };
      if (!service) return { ok: false, code: 'unavailable' };
      try {
        return await run();
      } catch (error) {
        return {
          ok: false,
          code: 'update_error',
          error: sanitizeUpdateError(error, 'update_error'),
          state: typeof service.getState === 'function' ? service.getState() : null,
        };
      }
    });
  };
  handle(UPDATE_IPC.state, () => ({ ok: true, state: service.getState() }));
  handle(UPDATE_IPC.check, () => service.check());
  handle(UPDATE_IPC.download, () => service.download());
  handle(UPDATE_IPC.install, () => service.install());
}
