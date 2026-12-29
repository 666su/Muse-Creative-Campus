// Windows NSIS update service, IPC guard, settings wiring and view-model tests.
//   node --test desktop/tests/updater.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  UPDATE_CHANNEL,
  UPDATE_FEED,
  UPDATE_FEED_URL,
  UPDATE_IPC,
  UPDATE_MANIFEST_FILE,
  UPDATE_PRODUCT_NAME,
  createUpdateService,
  detectUpdateInstallMode,
  expectedUpdateArtifactName,
  isValidSha512Base64,
  normalizeReleaseNotes,
  registerUpdateIpc,
  sanitizeUpdateError,
  validateUpdateInfo,
} from '../updater.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const rootDir = path.resolve(desktopDir, '..');
const readDesktop = (name) => fs.readFileSync(path.join(desktopDir, name), 'utf8');
const readRoot = (name) => fs.readFileSync(path.join(rootDir, name), 'utf8');
const pkg = JSON.parse(readRoot('package.json'));

const SHA512 = Buffer.alloc(64, 7).toString('base64');
const VALID_INFO = {
  version: '0.3.0',
  releaseDate: '2026-12-29T00:00:00.000Z',
  releaseNotes: '<p>Hello &amp; welcome</p>',
  path: 'Muse-Creative-Campus-0.3.0-setup.exe',
  files: [{
    url: 'Muse-Creative-Campus-0.3.0-setup.exe',
    sha512: SHA512,
  }],
  sha512: SHA512,
};

function makeFakeUpdater() {
  const emitter = new EventEmitter();
  const calls = {
    setFeedURL: [],
    check: 0,
    download: 0,
    quitAndInstall: [],
  };
  const updater = Object.assign(emitter, {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    autoRunAppAfterInstall: true,
    allowPrerelease: true,
    disableWebInstaller: false,
    disableDifferentialDownload: false,
    forceDevUpdateConfig: true,
    allowDowngrade: true,
    verifyUpdateCodeSignature: 'DEFAULT_SENTINEL',
    publisherName: undefined,
    checkResult: null,
    downloadResult: [],
    onCheck: null,
    onDownload: null,
    onQuitAndInstall: null,
    setFeedURL(options) {
      calls.setFeedURL.push(options);
    },
    async checkForUpdates() {
      calls.check += 1;
      if (this.onCheck) return await this.onCheck(this);
      return this.checkResult;
    },
    async downloadUpdate() {
      calls.download += 1;
      if (this.onDownload) return await this.onDownload(this);
      return this.downloadResult;
    },
    quitAndInstall(...args) {
      calls.quitAndInstall.push(args);
      if (this.onQuitAndInstall) this.onQuitAndInstall(this, ...args);
    },
  });
  return { updater, calls };
}

function installedOptions(overrides = {}) {
  const fake = overrides.fake || makeFakeUpdater();
  return {
    fake,
    options: {
      autoUpdater: fake.updater,
      app: { getVersion: () => '0.2.0' },
      platform: 'win32',
      isPackaged: true,
      env: {},
      execPath: 'C:\\Users\\Synthetic\\AppData\\Local\\Programs\\MuseCreativeCampus\\Muse Creative Campus.exe',
      existsSync: (file) => path.basename(String(file)) === 'Uninstall Muse Creative Campus.exe',
      currentVersion: '0.2.0',
      now: () => 1700000000000,
      ...overrides.options,
    },
  };
}

test('update constants, package version and builder publish config stay pinned to Muse channel', () => {
  assert.equal(UPDATE_PRODUCT_NAME, 'Muse Creative Campus');
  assert.equal(UPDATE_FEED_URL, 'https://github.com/666su/Muse-Creative-Campus/releases/latest/download');
  assert.equal(UPDATE_CHANNEL, 'campus-win');
  assert.equal(UPDATE_MANIFEST_FILE, 'campus-win.yml');
  assert.deepEqual(UPDATE_FEED, {
    provider: 'generic',
    url: UPDATE_FEED_URL,
    channel: UPDATE_CHANNEL,
  });
  assert.equal(expectedUpdateArtifactName('0.3.0'), 'Muse-Creative-Campus-0.3.0-setup.exe');

  assert.equal(pkg.version, '0.3.0');
  assert.equal(pkg.main, 'desktop/main.mjs');
  assert.equal(pkg.dependencies['electron-updater'], '6.8.11');
  assert.equal(pkg.devDependencies['electron-builder'], '26.18.0');
  assert.equal(pkg.build.appId, 'com.ldjx.musecampus');
  assert.deepEqual(pkg.build.publish, [{
    provider: 'generic',
    url: UPDATE_FEED_URL,
    channel: UPDATE_CHANNEL,
  }]);
  const targets = pkg.build.win.target.map((entry) => entry.target);
  assert.ok(targets.includes('nsis'));
  assert.ok(targets.includes('portable'));
  assert.equal(pkg.build.nsis.artifactName, 'Muse-Creative-Campus-${version}-setup.exe');
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.equal(pkg.build.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(pkg.scripts['build:desktop'], 'electron-builder --win --x64 --publish never');
  assert.equal(pkg.scripts['verify:desktop-update'], 'node scripts/verify-desktop-update-artifacts.mjs');
});

test('install mode distinguishes installed NSIS from dev, portable and unpacked builds', () => {
  const installed = detectUpdateInstallMode({
    platform: 'win32',
    isPackaged: true,
    env: {},
    execPath: 'C:\\Apps\\Muse\\Muse Creative Campus.exe',
    existsSync: (file) => path.basename(String(file)) === 'Uninstall Muse Creative Campus.exe',
  });
  assert.equal(installed.supported, true);
  assert.equal(installed.mode, 'nsis');
  assert.match(installed.uninstallerPath, /Uninstall Muse Creative Campus\.exe$/);

  assert.deepEqual(detectUpdateInstallMode({
    platform: 'win32',
    isPackaged: true,
    env: {},
    execPath: 'C:\\Apps\\Muse\\Muse Creative Campus.exe',
    existsSync: () => false,
  }), { supported: false, mode: 'unpacked' });

  assert.deepEqual(detectUpdateInstallMode({
    platform: 'win32',
    isPackaged: true,
    env: { PORTABLE_EXECUTABLE_DIR: 'C:\\Temp\\muse' },
    execPath: 'C:\\Temp\\muse\\Muse Creative Campus.exe',
    existsSync: () => true,
  }), { supported: false, mode: 'portable' });

  for (const key of ['PORTABLE_EXECUTABLE_FILE', 'PORTABLE_EXECUTABLE_APP_FILENAME']) {
    assert.equal(detectUpdateInstallMode({
      platform: 'win32',
      isPackaged: true,
      env: { [key]: 'x' },
      existsSync: () => true,
    }).mode, 'portable');
  }

  assert.deepEqual(detectUpdateInstallMode({
    platform: 'win32',
    isPackaged: false,
    env: {},
    existsSync: () => true,
  }), { supported: false, mode: 'dev' });

  assert.deepEqual(detectUpdateInstallMode({
    platform: 'linux',
    isPackaged: true,
    env: {},
    existsSync: () => true,
  }), { supported: false, mode: 'unsupported-platform' });

  assert.equal(detectUpdateInstallMode({
    platform: 'win32',
    isPackaged: true,
    env: {},
    execPath: 'C:\\Apps\\Muse\\Muse Creative Campus.exe',
    existsSync: () => { throw new Error('access denied'); },
  }).mode, 'unpacked');
});

test('manifest validation accepts only the matching Muse NSIS setup and rejects unsafe entries', () => {
  assert.equal(SHA512.length, 88);
  assert.equal(isValidSha512Base64(SHA512), true);
  assert.deepEqual(validateUpdateInfo(VALID_INFO), {
    ok: true,
    version: '0.3.0',
    file: { url: 'Muse-Creative-Campus-0.3.0-setup.exe', sha512: SHA512 },
  });
  const cases = [
    [null, 'invalid_manifest'],
    [{ ...VALID_INFO, version: 'v0.3.0' }, 'invalid_version'],
    [{ ...VALID_INFO, files: [] }, 'missing_files'],
    [{ ...VALID_INFO, files: [...VALID_INFO.files, VALID_INFO.files[0]] }, 'unexpected_files'],
    [{ ...VALID_INFO, files: [{ ...VALID_INFO.files[0], url: 'https://evil.example/update.exe' }] }, 'unexpected_artifact'],
    [{ ...VALID_INFO, files: [{ ...VALID_INFO.files[0], url: '../Muse-Creative-Campus-0.3.0-setup.exe' }] }, 'unexpected_artifact'],
    [{ ...VALID_INFO, files: [{ ...VALID_INFO.files[0], url: 'Muse-Creative-Campus-0.2.0-setup.exe' }] }, 'unexpected_artifact'],
    [{ ...VALID_INFO, files: [{ ...VALID_INFO.files[0], url: 'Muse-Creative-Campus-0.3.0-setup.exe', sha512: '' }] }, 'invalid_sha512'],
    [{ ...VALID_INFO, path: 'other.exe' }, 'path_mismatch'],
  ];
  for (const [info, reason] of cases) {
    assert.equal(validateUpdateInfo(info).reason, reason);
  }
});

test('SHA-512 manifest field must be canonical 88-character standard Base64', () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lastIndex = alphabet.indexOf(SHA512[85]);
  assert.ok(lastIndex >= 0);
  const nonCanonical = `${SHA512.slice(0, 85)}${alphabet[lastIndex ^ 1]}==`;
  assert.equal(Buffer.from(nonCanonical, 'base64').length, 64);
  assert.equal(isValidSha512Base64(nonCanonical), false);
  const badValues = [
    '',
    SHA512.slice(0, 87),
    `${SHA512}A`,
    SHA512.slice(0, 86),
    ` ${SHA512}`,
    `${SHA512} `,
    SHA512.replace(/=+$/, ''),
    `${SHA512.slice(0, 10)}-${SHA512.slice(11)}`,
    `${SHA512.slice(0, 10)}_${SHA512.slice(11)}`,
    'a'.repeat(128),
    `${'!'.repeat(86)}==`,
    Buffer.alloc(32, 7).toString('base64'),
    null,
    123,
  ];
  for (const value of badValues) {
    assert.equal(isValidSha512Base64(value), false, `expected invalid SHA-512: ${String(value)}`);
    if (typeof value === 'string') {
      assert.equal(
        validateUpdateInfo({ ...VALID_INFO, files: [{ ...VALID_INFO.files[0], sha512: value }] }).reason,
        'invalid_sha512',
      );
    }
  }
});

test('release notes and errors are sanitized for display', () => {
  assert.equal(normalizeReleaseNotes('<p>Hello &amp; welcome</p>'), 'Hello & welcome');
  assert.equal(normalizeReleaseNotes('<script>alert(1)</script><p>Safe</p>'), 'Safe');
  assert.equal(normalizeReleaseNotes(''), null);
  assert.equal(normalizeReleaseNotes([{ version: '0.3.0', note: 'Fix A<br/>Fix B' }]), 'v0.3.0\nFix A\nFix B');
  const long = normalizeReleaseNotes('x'.repeat(3000));
  assert.equal(long.length, 2001);
  assert.ok(long.endsWith('…'));
  const error = sanitizeUpdateError({ code: 'ERR_UPDATER_NETWORK', message: 'line1\nline2\t' + 'y'.repeat(600) }, 'fallback');
  assert.equal(error.code, 'ERR_UPDATER_NETWORK');
  assert.ok(!error.message.includes('\n'));
  assert.ok(error.message.length <= 401);
  assert.deepEqual(sanitizeUpdateError('boom', 'fallback'), { code: 'fallback', message: 'boom' });
});

test('initialize pins feed, disables automation/downgrade and keeps signature defaults', () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  assert.equal(service.supported, true);
  assert.equal(service.getState().status, 'idle');
  service.initialize();
  service.initialize();

  assert.equal(fake.calls.setFeedURL.length, 1);
  assert.deepEqual(fake.calls.setFeedURL[0], UPDATE_FEED);
  assert.equal(fake.updater.autoDownload, false);
  assert.equal(fake.updater.autoInstallOnAppQuit, false);
  assert.equal(fake.updater.autoRunAppAfterInstall, true);
  assert.equal(fake.updater.allowPrerelease, false);
  assert.equal(fake.updater.disableWebInstaller, true);
  assert.equal(fake.updater.disableDifferentialDownload, true);
  assert.equal(fake.updater.forceDevUpdateConfig, false);
  assert.equal(fake.updater.allowDowngrade, false);
  assert.equal(fake.updater.verifyUpdateCodeSignature, 'DEFAULT_SENTINEL');
  assert.equal(fake.updater.publisherName, undefined);
  assert.equal(fake.calls.check, 0);
  assert.equal(fake.calls.download, 0);
  assert.equal(fake.calls.quitAndInstall.length, 0);
});

test('explicit check -> download -> explicit install reports real states and versions', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  const seen = [];
  service.subscribe((state) => seen.push({ status: state.status, version: state.availableVersion }));
  fake.updater.onCheck = async (updater) => {
    updater.emit('checking-for-update');
    updater.emit('update-available', VALID_INFO);
    return { isUpdateAvailable: true, updateInfo: VALID_INFO };
  };
  const checked = await service.check();
  assert.equal(checked.ok, true);
  assert.equal(fake.calls.check, 1);
  assert.equal(fake.calls.download, 0);
  assert.equal(fake.calls.quitAndInstall.length, 0);
  let state = service.getState();
  assert.equal(state.status, 'available');
  assert.equal(state.availableVersion, '0.3.0');
  assert.equal(state.releaseNotes, 'Hello & welcome');
  assert.equal(state.releaseDate, '2026-12-29T00:00:00.000Z');
  assert.ok(seen.some((entry) => entry.status === 'checking'));
  assert.ok(seen.some((entry) => entry.status === 'available' && entry.version === '0.3.0'));

  assert.equal(service.install().code, 'not_downloaded');
  assert.equal(fake.calls.quitAndInstall.length, 0);

  fake.updater.onDownload = async (updater) => {
    updater.emit('download-progress', { percent: 42.5, transferred: 1024, total: 2048, bytesPerSecond: 512 });
    updater.emit('update-downloaded', { version: '0.3.0' });
    return ['C:\\synthetic\\Muse-Creative-Campus-0.3.0-setup.exe'];
  };
  const downloaded = await service.download();
  assert.equal(downloaded.ok, true);
  assert.equal(fake.calls.download, 1);
  assert.equal(fake.calls.quitAndInstall.length, 0);
  state = service.getState();
  assert.equal(state.status, 'downloaded');
  assert.equal(state.progress.percent, 100);
  assert.equal(state.downloadedAt, 1700000000000);

  const installed = service.install();
  assert.equal(installed.ok, true);
  assert.equal(service.getState().status, 'installing');
  assert.deepEqual(fake.calls.quitAndInstall, [[false, true]]);
  assert.equal(service.install().code, 'busy');
  assert.equal(fake.calls.quitAndInstall.length, 1);
});

test('up-to-date check stays idle without download or install', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  fake.updater.onCheck = async (updater) => {
    updater.emit('checking-for-update');
    updater.emit('update-not-available', { version: '0.2.0' });
    return { isUpdateAvailable: false, updateInfo: { version: '0.2.0' } };
  };
  const result = await service.check();
  assert.equal(result.ok, true);
  const state = service.getState();
  assert.equal(state.status, 'not-available');
  assert.equal(state.availableVersion, null);
  assert.equal(state.checkedAt, 1700000000000);
  assert.equal(fake.calls.download, 0);
  assert.equal(fake.calls.quitAndInstall.length, 0);
});

test('invalid or foreign manifest is refused before any download', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  const badInfo = {
    ...VALID_INFO,
    files: [{ url: 'https://evil.example/Muse-Creative-Campus-0.3.0-setup.exe', sha512: SHA512 }],
  };
  fake.updater.onCheck = async (updater) => {
    updater.emit('update-available', badInfo);
    return { isUpdateAvailable: true, updateInfo: badInfo };
  };
  const result = await service.check();
  assert.equal(result.ok, false);
  assert.equal(service.getState().status, 'error');
  assert.equal(service.getState().error.code, 'invalid_manifest');
  assert.equal(service.getState().error.retry, 'check');
  const downloaded = await service.download();
  assert.equal(downloaded.ok, false);
  assert.equal(downloaded.code, 'not_available');
  assert.equal(fake.calls.download, 0);
});

test('check errors are reported with retry and a later check can succeed', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  fake.updater.onCheck = async (updater) => {
    const error = Object.assign(new Error('offline\nnetwork'), { code: 'ERR_UPDATER_NETWORK' });
    updater.emit('error', error);
    throw error;
  };
  const failed = await service.check();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'ERR_UPDATER_NETWORK');
  let state = service.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.error.retry, 'check');
  assert.equal(state.error.message, 'offline network');

  fake.updater.onCheck = async (updater) => {
    updater.emit('update-available', VALID_INFO);
    return { isUpdateAvailable: true, updateInfo: VALID_INFO };
  };
  const retried = await service.check();
  assert.equal(retried.ok, true);
  state = service.getState();
  assert.equal(state.status, 'available');
  assert.equal(state.availableVersion, '0.3.0');
  assert.equal(fake.calls.check, 2);
});

test('download failure keeps manifest and offers a working download retry', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  fake.updater.onCheck = async (updater) => {
    updater.emit('update-available', VALID_INFO);
    return { isUpdateAvailable: true, updateInfo: VALID_INFO };
  };
  await service.check();
  fake.updater.onDownload = async (updater) => {
    const error = Object.assign(new Error('signature mismatch'), { code: 'ERR_UPDATER_INVALID_SIGNATURE' });
    updater.emit('download-progress', { percent: 10, transferred: 10, total: 100 });
    updater.emit('error', error);
    throw error;
  };
  const failed = await service.download();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'ERR_UPDATER_INVALID_SIGNATURE');
  let state = service.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.error.retry, 'download');
  assert.equal(service.install().code, 'not_downloaded');

  fake.updater.onDownload = async (updater) => {
    updater.emit('update-downloaded', { version: '0.3.0' });
    return ['C:\\synthetic\\Muse-Creative-Campus-0.3.0-setup.exe'];
  };
  const retried = await service.download();
  assert.equal(retried.ok, true);
  state = service.getState();
  assert.equal(state.status, 'downloaded');
  assert.equal(fake.calls.download, 2);
  assert.equal(service.install().ok, true);
  assert.deepEqual(fake.calls.quitAndInstall, [[false, true]]);
});

test('install failure keeps verified download and allows explicit install retry', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  fake.updater.onCheck = async (updater) => {
    updater.emit('update-available', VALID_INFO);
    return { isUpdateAvailable: true, updateInfo: VALID_INFO };
  };
  await service.check();
  fake.updater.onDownload = async (updater) => {
    updater.emit('update-downloaded', { version: '0.3.0' });
    return ['C:\\synthetic\\Muse-Creative-Campus-0.3.0-setup.exe'];
  };
  await service.download();
  let attempts = 0;
  fake.updater.onQuitAndInstall = (updater) => {
    attempts += 1;
    if (attempts === 1) {
      updater.emit('error', Object.assign(new Error('spawn failed'), { code: 'ERR_UPDATER_INSTALL_FAILED' }));
    }
  };
  const failed = service.install();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'ERR_UPDATER_INSTALL_FAILED');
  let state = service.getState();
  assert.equal(state.status, 'error');
  assert.equal(state.error.retry, 'install');

  const retried = service.install();
  assert.equal(retried.ok, true);
  state = service.getState();
  assert.equal(state.status, 'installing');
  assert.equal(fake.calls.quitAndInstall.length, 2);
});

test('concurrent checks/downloads are coalesced and unsupported builds never touch the updater', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  let releaseCheck;
  fake.updater.onCheck = () => new Promise((resolve) => {
    releaseCheck = () => resolve({ isUpdateAvailable: false, updateInfo: { version: '0.2.0' } });
  });
  const first = service.check();
  const second = service.check();
  assert.equal(first, second);
  assert.equal(fake.calls.check, 1);
  assert.equal((await service.download()).code, 'busy');
  releaseCheck();
  await first;

  let releaseDownload;
  fake.updater.onCheck = async (updater) => {
    updater.emit('update-available', VALID_INFO);
    return { isUpdateAvailable: true, updateInfo: VALID_INFO };
  };
  await service.check();
  fake.updater.onDownload = () => new Promise((resolve) => {
    releaseDownload = () => resolve(['C:\\synthetic\\setup.exe']);
  });
  const d1 = service.download();
  const d2 = service.download();
  assert.equal(d1, d2);
  assert.equal(fake.calls.download, 1);
  releaseDownload();
  await d1;
  assert.equal(service.getState().status, 'downloaded');

  const portableFake = makeFakeUpdater();
  const portable = createUpdateService({
    ...installedOptions().options,
    autoUpdater: portableFake.updater,
    env: { PORTABLE_EXECUTABLE_DIR: 'C:\\Temp\\muse' },
  });
  portable.initialize();
  assert.equal(portable.getState().mode, 'portable');
  assert.equal(portable.getState().status, 'unsupported');
  assert.equal((await portable.check()).code, 'unsupported');
  assert.equal((await portable.download()).code, 'unsupported');
  assert.equal(portable.install().code, 'unsupported');
  assert.equal(portableFake.calls.setFeedURL.length, 0);
  assert.equal(portableFake.calls.check, 0);
  assert.equal(portableFake.calls.download, 0);
  assert.equal(portableFake.calls.quitAndInstall.length, 0);
  assert.equal(portableFake.updater.autoDownload, true);
});

test('synchronous check/download throws clear in-flight state and allow retry', async () => {
  const { fake, options } = installedOptions();
  const service = createUpdateService(options);
  let checkCalls = 0;
  fake.updater.checkForUpdates = () => {
    checkCalls += 1;
    if (checkCalls === 1) {
      throw Object.assign(new Error('synchronous check failure'), { code: 'ERR_SYNC_CHECK' });
    }
    fake.updater.emit('update-available', VALID_INFO);
    return Promise.resolve({ isUpdateAvailable: true, updateInfo: VALID_INFO });
  };
  const firstCheck = await service.check();
  assert.equal(firstCheck.ok, false);
  assert.equal(firstCheck.code, 'ERR_SYNC_CHECK');
  assert.equal(service.getState().status, 'error');
  assert.equal(service.getState().error.retry, 'check');
  await Promise.resolve();
  const secondCheck = await service.check();
  assert.equal(secondCheck.ok, true);
  assert.equal(checkCalls, 2);
  assert.equal(service.getState().status, 'available');

  let downloadCalls = 0;
  fake.updater.downloadUpdate = () => {
    downloadCalls += 1;
    if (downloadCalls === 1) {
      throw Object.assign(new Error('synchronous download failure'), { code: 'ERR_SYNC_DOWNLOAD' });
    }
    fake.updater.emit('update-downloaded', { version: '0.3.0' });
    return Promise.resolve(['C:\\synthetic\\Muse-Creative-Campus-0.3.0-setup.exe']);
  };
  const firstDownload = await service.download();
  assert.equal(firstDownload.ok, false);
  assert.equal(firstDownload.code, 'ERR_SYNC_DOWNLOAD');
  assert.equal(service.getState().status, 'error');
  assert.equal(service.getState().error.retry, 'download');
  await Promise.resolve();
  const secondDownload = await service.download();
  assert.equal(secondDownload.ok, true);
  assert.equal(downloadCalls, 2);
  assert.equal(service.getState().status, 'downloaded');
  assert.equal(service.install().ok, true);
});

test('update IPC accepts only trusted settings main-frame senders and ignores renderer payloads', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) };
  const calls = { check: [], download: [], install: [], state: 0 };
  const state = { supported: true, status: 'idle', currentVersion: '0.2.0' };
  const service = {
    getState: () => { calls.state += 1; return { ...state }; },
    check: (...args) => { calls.check.push(args); return { ok: true, state: { ...state, status: 'checking' } }; },
    download: (...args) => { calls.download.push(args); return { ok: true, state: { ...state, status: 'downloading' } }; },
    install: (...args) => { calls.install.push(args); return { ok: true, state: { ...state, status: 'installing' } }; },
  };
  const trustedEvents = new WeakSet();
  registerUpdateIpc({
    ipcMain,
    service,
    isTrustedSender: (event) => trustedEvents.has(event),
  });
  for (const channel of Object.values(UPDATE_IPC).filter((value) => value !== UPDATE_IPC.changed)) {
    assert.equal(typeof handlers.get(channel), 'function', `missing handler ${channel}`);
  }
  const untrusted = { trusted: false };
  for (const channel of [UPDATE_IPC.state, UPDATE_IPC.check, UPDATE_IPC.download, UPDATE_IPC.install]) {
    const result = await handlers.get(channel)(untrusted, { url: 'https://evil.example', version: '9.9.9' });
    assert.deepEqual(result, { ok: false, code: 'untrusted_caller' });
  }
  assert.equal(calls.check.length, 0);
  assert.equal(calls.download.length, 0);
  assert.equal(calls.install.length, 0);
  assert.equal(calls.state, 0);

  const trusted = { trusted: true };
  trustedEvents.add(trusted);
  assert.deepEqual(await handlers.get(UPDATE_IPC.state)(trusted), { ok: true, state });
  assert.equal((await handlers.get(UPDATE_IPC.check)(trusted, { url: 'https://evil.example' })).ok, true);
  assert.equal((await handlers.get(UPDATE_IPC.download)(trusted, { url: 'https://evil.example' })).ok, true);
  assert.equal((await handlers.get(UPDATE_IPC.install)(trusted, { url: 'https://evil.example' })).ok, true);
  assert.equal(calls.check.length, 1);
  assert.equal(calls.check[0].length, 0);
  assert.equal(calls.download.length, 1);
  assert.equal(calls.download[0].length, 0);
  assert.equal(calls.install.length, 1);
  assert.equal(calls.install[0].length, 0);

  const throwing = {
    ...service,
    check: () => { throw new Error('boom'); },
  };
  registerUpdateIpc({
    ipcMain,
    service: throwing,
    isTrustedSender: (event) => trustedEvents.has(event),
  });
  const errorResult = await handlers.get(UPDATE_IPC.check)(trusted);
  assert.equal(errorResult.ok, false);
  assert.equal(errorResult.code, 'update_error');
});

test('main/preload/settings wiring keeps updates on the settings main window and manual-only', () => {
  const main = readDesktop('main.mjs');
  assert.match(main, /import \{ createUpdateService, registerUpdateIpc \} from '\.\/updater\.mjs'/);
  assert.match(main, /const \{ autoUpdater \} = require\('electron-updater'\)/);
  assert.match(main, /registerUpdateIpc\(\{[\s\S]*?isTrustedSender: isTrustedSettingsSender/);
  assert.match(main, /updaterService = createUpdateService\(\{/);
  assert.match(main, /updaterService\.initialize\(\)/);
  assert.doesNotMatch(main, /updaterService\.(check|download|install)\(/);
  assert.doesNotMatch(main, /autoUpdater\.(checkForUpdates|downloadUpdate|quitAndInstall)\(/);
  assert.match(main, /before-quit[\s\S]*?stopCampusChain\(\)/);
  assert.doesNotMatch(main, /deleteAppData|rmSync\([^)]*userData|rm\([^)]*userData/);

  const preloadSettings = readDesktop('preload-settings.cjs');
  for (const [method, channel] of [
    ['getUpdateState', 'updates:state'],
    ['checkForUpdates', 'updates:check'],
    ['downloadUpdate', 'updates:download'],
    ['installUpdate', 'updates:install'],
  ]) {
    assert.match(preloadSettings, new RegExp(`${method}: \\(\\) => ipcRenderer\\.invoke\\('${channel}'\\)`));
  }
  assert.match(preloadSettings, /ipcRenderer\.on\('updates:changed', listener\)/);
  for (const name of ['preload-campus.cjs', 'preload-accounts.cjs']) {
    assert.doesNotMatch(readDesktop(name), /updates:|checkForUpdates|downloadUpdate|installUpdate/);
  }

  const settings = readDesktop('settings.js');
  assert.equal((settings.match(/api\.checkForUpdates\(/g) || []).length, 1);
  assert.equal((settings.match(/api\.downloadUpdate\(/g) || []).length, 1);
  assert.equal((settings.match(/api\.installUpdate\(/g) || []).length, 1);
  assert.equal((settings.match(/api\.getUpdateState\(/g) || []).length, 1);
  assert.match(settings, /api\.onUpdateState\(/);
  assert.match(settings, /window\.confirm\(/);
  assert.match(settings, /更新请求来源不受信任/);
  const html = readDesktop('settings.html');
  assert.match(html, /id="update-card"/);
  assert.match(html, /id="update-action"/);
  assert.match(html, /<progress id="update-progress"/);
  assert.match(html, /<script src="update-view\.js"><\/script>/);
});

test('update view-model maps every state to honest status copy and explicit actions', () => {
  const context = { window: {} };
  vm.runInNewContext(readDesktop('update-view.js'), context);
  const { buildUpdateView } = context.window.CampusUpdateView;

  const portable = buildUpdateView({
    supported: false, mode: 'portable', status: 'unsupported', currentVersion: '0.2.0',
  }, false);
  assert.equal(portable.action, null);
  assert.equal(portable.supported, false);
  assert.match(portable.detail, /便携版/);
  assert.match(buildUpdateView({ supported: false, mode: 'portable' }, true).detail, /Portable/);
  assert.match(buildUpdateView({ supported: false, mode: 'unpacked' }, false).detail, /解压版/);
  assert.match(buildUpdateView({ supported: false, mode: 'dev' }, false).detail, /开发模式/);

  const idle = buildUpdateView({
    supported: true, mode: 'nsis', status: 'idle', currentVersion: '0.2.0',
  }, false);
  assert.equal(idle.action.type, 'check');
  assert.equal(idle.action.label, '检查更新');

  const upToDate = buildUpdateView({
    supported: true, mode: 'nsis', status: 'not-available', currentVersion: '0.2.0',
  }, false);
  assert.match(upToDate.statusText, /已是最新版本/);
  assert.equal(upToDate.action.type, 'check');
  assert.equal(upToDate.action.label, '重新检查');

  const available = buildUpdateView({
    supported: true,
    mode: 'nsis',
    status: 'available',
    currentVersion: '0.2.0',
    availableVersion: '0.3.0',
    releaseNotes: 'Fixes',
  }, false);
  assert.equal(available.action.type, 'download');
  assert.equal(available.action.label, '下载更新');
  assert.equal(available.showAvailable, true);
  assert.equal(available.showNotes, true);
  assert.match(available.statusText, /0\.3\.0/);

  const downloading = buildUpdateView({
    supported: true,
    mode: 'nsis',
    status: 'downloading',
    currentVersion: '0.2.0',
    availableVersion: '0.3.0',
    progress: { percent: 150, transferred: 1024 * 1024, total: 2 * 1024 * 1024 },
  }, false);
  assert.equal(downloading.action.type, null);
  assert.equal(downloading.busy, true);
  assert.equal(downloading.showProgress, true);
  assert.equal(downloading.percent, 100);
  assert.match(downloading.progressText, /100\.0% · 1\.0 MB \/ 2\.0 MB/);

  const downloaded = buildUpdateView({
    supported: true, mode: 'nsis', status: 'downloaded', currentVersion: '0.2.0', availableVersion: '0.3.0',
  }, true);
  assert.equal(downloaded.action.type, 'install');
  assert.equal(downloaded.action.label, 'Restart and Install');
  assert.equal(downloaded.canConfirmInstall, true);
  assert.match(downloaded.statusText, /integrity-verified/i);

  const installing = buildUpdateView({
    supported: true, mode: 'nsis', status: 'installing', currentVersion: '0.2.0', availableVersion: '0.3.0',
  }, false);
  assert.equal(installing.action.type, null);
  assert.equal(installing.busy, true);

  const downloadError = buildUpdateView({
    supported: true,
    mode: 'nsis',
    status: 'error',
    currentVersion: '0.2.0',
    availableVersion: '0.3.0',
    error: { code: 'ERR_UPDATER_INVALID_SIGNATURE', message: 'bad signature', retry: 'download' },
  }, false);
  assert.equal(downloadError.action.type, 'download');
  assert.equal(downloadError.action.label, '重试下载');
  assert.match(downloadError.detail, /签名校验失败/);
  assert.match(downloadError.detail, /bad signature/);

  const installError = buildUpdateView({
    supported: true,
    mode: 'nsis',
    status: 'error',
    currentVersion: '0.2.0',
    availableVersion: '0.3.0',
    error: { code: 'install_failed', message: 'spawn failed', retry: 'install' },
  }, false);
  assert.equal(installError.action.type, 'install');
  assert.equal(installError.action.label, '重试安装');

  const checkError = buildUpdateView({
    supported: true,
    mode: 'nsis',
    status: 'error',
    currentVersion: '0.2.0',
    error: { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', message: '404', retry: 'check' },
  }, true);
  assert.equal(checkError.action.type, 'check');
  assert.equal(checkError.action.label, 'Retry Check');
  assert.match(checkError.detail, /campus-win\.yml/);
});
