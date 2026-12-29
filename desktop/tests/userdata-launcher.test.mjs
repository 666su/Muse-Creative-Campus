// Synthetic assertions for the local no-copy compatibility launcher.
// The real installed app, real local profile and local remote config are never
// executed or read: a temporary copy of the launcher uses a fake .cmd program,
// a fake config reference and synthetic directories under the OS temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '../..');
const launcherPath = path.join(projectRoot, '.campus-runtime', 'launch-muse-installed-compatible.cmd');
const launcherExists = process.platform === 'win32' && fs.existsSync(launcherPath);
const skipReason = process.platform !== 'win32'
  ? 'Windows-only launcher test'
  : (!launcherExists ? 'local ignored launcher is not present' : false);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(80);
  }
  return false;
}

function runLauncher(launcher, env) {
  return spawnSync('cmd.exe', ['/d', '/c', launcher], {
    env,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
}

test('local compatibility launcher starts the installed app with the old profile and trusted local config, without copying', { skip: skipReason }, async (t) => {
  const original = fs.readFileSync(launcherPath, 'utf8');
  assert.match(original, /D:\\app\\Muse Creative Campus\\Muse Creative Campus\.exe/);
  assert.match(original, /%ROOT%local\\userdata\\muse-creative-campus/);
  assert.match(original, /%ROOT%local\\remote-campus-env\.cmd/);
  assert.match(original, /if not "%ROOT:~-1%"=="\\" set "ROOT=%ROOT%\\"/);
  const commandLines = original.split(/\r?\n/).filter((line) => !/^\s*rem\b/i.test(line)).join('\n');
  assert.doesNotMatch(commandLines, /\b(robocopy|xcopy|taskkill|tskill)\b/i);
  assert.doesNotMatch(commandLines, /\b(copy|move|del)\s+\//i);
  assert.doesNotMatch(commandLines, /\.lnk\b/i);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-userdata-launcher-'));
  let fakeProcess = null;
  t.after(async () => {
    if (fakeProcess && fakeProcess.exitCode === null) {
      const exited = new Promise((resolve) => { fakeProcess.once('exit', resolve); });
      try { fakeProcess.kill(); } catch { /* ignore */ }
      await Promise.race([exited, sleep(2000)]);
    }
    fs.rmSync(temp, { recursive: true, force: true });
  });

  const runtimeDir = path.join(temp, '.campus-runtime');
  const oldUserData = path.join(temp, 'local', 'userdata', 'muse-creative-campus');
  const remoteConfig = path.join(temp, 'local', 'remote-campus-env.cmd');
  const fakeApp = path.join(temp, 'fake-muse-program.cmd');
  const logFile = path.join(temp, 'launcher-test.log');
  // tasklist's image-name column truncates long names; keep the synthetic
  // process name short enough to be matched exactly by the launcher.
  const imageName = `MuseFake-${process.pid}.exe`;
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(path.join(oldUserData, 'Partitions'), { recursive: true });
  fs.writeFileSync(path.join(oldUserData, 'accounts.json'), '{"accounts":[]}\n', 'utf8');
  fs.mkdirSync(path.dirname(remoteConfig), { recursive: true });
  fs.writeFileSync(path.join(temp, 'local', 'root-shape.marker'), 'synthetic marker\n', 'utf8');

  // The temp launcher copy keeps the real script logic, but its compiled-in
  // app/image defaults are replaced so the real installed app can never launch
  // even if an environment override were accidentally ignored.
  const syntheticLauncher = original
    .replaceAll('D:\\app\\Muse Creative Campus\\Muse Creative Campus.exe', fakeApp)
    .replace('set "MUSE_CAMPUS_LAUNCH_IMAGE=Muse Creative Campus.exe"', `set "MUSE_CAMPUS_LAUNCH_IMAGE=${imageName}"`);
  const launcherCopy = path.join(runtimeDir, 'launch-muse-installed-compatible.cmd');
  fs.writeFileSync(launcherCopy, syntheticLauncher, 'ascii');
  assert.doesNotMatch(syntheticLauncher, /D:\\app\\Muse Creative Campus\\Muse Creative Campus\.exe/);

  fs.writeFileSync(fakeApp, [
    '@echo off',
    '>>"%MUSE_LAUNCH_TEST_LOG%" echo app-called',
    '>>"%MUSE_LAUNCH_TEST_LOG%" echo USERDATA=%MUSE_CAMPUS_DESKTOP_USERDATA%',
    '>>"%MUSE_LAUNCH_TEST_LOG%" echo REMOTE=%MUSE_CAMPUS_REMOTE_BACKEND_URL%',
    '>>"%MUSE_LAUNCH_TEST_LOG%" echo ELECTRON_RUN_AS_NODE=%ELECTRON_RUN_AS_NODE%',
    'exit /b 0',
    '',
  ].join('\r\n'), 'ascii');
  fs.writeFileSync(remoteConfig, [
    '@echo off',
    'if not exist "%ROOT%local\\root-shape.marker" (',
    '  >>"%MUSE_LAUNCH_TEST_LOG%" echo config-root-broken ROOT=%ROOT%',
    '  exit /b 9',
    ')',
    '>>"%MUSE_LAUNCH_TEST_LOG%" echo config-called ROOT=%ROOT%',
    'set "MUSE_CAMPUS_REMOTE_BACKEND_URL=https://example.invalid"',
    'set "MUSE_CAMPUS_DESKTOP_USERDATA=C:\\synthetic-wrong-profile"',
    'exit /b 0',
    '',
  ].join('\r\n'), 'ascii');

  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    MUSE_LAUNCH_TEST_LOG: logFile,
  };
  delete env.MUSE_CAMPUS_LAUNCH_APP;
  delete env.MUSE_CAMPUS_LAUNCH_ROOT;
  delete env.MUSE_CAMPUS_LAUNCH_IMAGE;

  const result = runLauncher(launcherCopy, env);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.ok(await waitFor(() => fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('ELECTRON_RUN_AS_NODE=')), 'fake app did not run');
  const log = fs.readFileSync(logFile, 'utf8');
  assert.match(log, /config-called/);
  assert.match(log, /config-called ROOT=.*\\\r?\n/);
  assert.doesNotMatch(log, /config-root-broken/);
  assert.match(log, /app-called/);
  assert.match(log, new RegExp(`USERDATA=${oldUserData.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.doesNotMatch(log, /synthetic-wrong-profile/);
  assert.match(log, /REMOTE=https:\/\/example\.invalid/);
  assert.match(log, /ELECTRON_RUN_AS_NODE=\r?\n/);
  assert.equal(fs.readFileSync(path.join(oldUserData, 'accounts.json'), 'utf8'), '{"accounts":[]}\n');

  // A second run while the synthetic installed-app image is alive must stop
  // with a reminder and must not call the fake app or kill that process.
  fs.rmSync(logFile, { force: true });
  const systemRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const fakeRunningExe = path.join(temp, imageName);
  fs.copyFileSync(path.join(systemRoot, 'System32', 'ping.exe'), fakeRunningExe);
  fakeProcess = spawn(fakeRunningExe, ['-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
  const processVisible = await waitFor(() => {
    const listing = spawnSync('tasklist.exe', ['/FI', `IMAGENAME eq ${imageName}`, '/NH'], { encoding: 'utf8', windowsHide: true });
    return String(listing.stdout || '').toLowerCase().includes(imageName.toLowerCase());
  });
  assert.ok(processVisible, 'synthetic fake running process was not visible to tasklist');
  const busy = runLauncher(launcherCopy, env);
  assert.equal(busy.status, 5, `${busy.stdout}\n${busy.stderr}`);
  assert.match(busy.stdout, /already running/i);
  assert.match(busy.stdout, /No process was stopped/i);
  assert.equal(fs.existsSync(logFile), false, 'launcher called the app or config while already running');
  assert.equal(fakeProcess.exitCode, null, 'launcher killed the synthetic running process');
});
