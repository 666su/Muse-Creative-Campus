import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_USER_DATA_DIR_NAME,
  defaultUserDataDir,
  resolveDesktopUserData,
  userDataPointerFile,
} from '../userdata-path.mjs';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-userdata-path-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('packaged override remembers a custom userData directory in the default APPDATA location', (t) => {
  const appData = tempDir(t);
  const custom = path.join(tempDir(t), 'real-data');
  fs.mkdirSync(custom, { recursive: true });

  const first = resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: custom },
    appDataPath: appData,
  });
  assert.equal(first, path.resolve(custom));

  const pointerFile = userDataPointerFile(appData);
  const pointer = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
  assert.deepEqual(pointer, { version: 1, userDataDir: custom });

  // A later installer/auto-update launch starts the exe without the launcher
  // environment; the remembered directory must still be used.
  const second = resolveDesktopUserData({ env: {}, appDataPath: appData });
  assert.equal(second, path.resolve(custom));
});

test('no override and no pointer leaves the standard default directory in place', (t) => {
  const appData = tempDir(t);
  assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), '');
  assert.equal(defaultUserDataDir(appData), path.join(path.resolve(appData), DEFAULT_USER_DATA_DIR_NAME));
  assert.equal(fs.existsSync(userDataPointerFile(appData)), false);
});

test('a pointer to a missing directory is ignored', (t) => {
  const appData = tempDir(t);
  const custom = path.join(tempDir(t), 'removed-data');
  fs.mkdirSync(defaultUserDataDir(appData), { recursive: true });
  fs.writeFileSync(userDataPointerFile(appData), JSON.stringify({ version: 1, userDataDir: custom }));
  assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), '');
});

test('corrupt, wrong-version or relative pointers are ignored', (t) => {
  const appData = tempDir(t);
  fs.mkdirSync(defaultUserDataDir(appData), { recursive: true });
  for (const text of ['{broken', JSON.stringify({ version: 2, userDataDir: 'C:/somewhere' }), JSON.stringify({ version: 1, userDataDir: 'relative/data' })]) {
    fs.writeFileSync(userDataPointerFile(appData), text);
    assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), '');
  }
});

test('an explicit override equal to the default directory does not create a pointer', (t) => {
  const appData = tempDir(t);
  const fallback = defaultUserDataDir(appData);
  const resolved = resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: fallback },
    appDataPath: appData,
  });
  assert.equal(resolved, path.resolve(fallback));
  assert.equal(fs.existsSync(userDataPointerFile(appData)), false);
});

test('an explicit override still wins even when the pointer file cannot be written', (t) => {
  const appData = tempDir(t);
  const custom = path.join(tempDir(t), 'real-data');
  fs.mkdirSync(custom, { recursive: true });
  const resolved = resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: custom },
    appDataPath: appData,
    mkdirSync() { throw new Error('read only'); },
  });
  assert.equal(resolved, path.resolve(custom));
});
