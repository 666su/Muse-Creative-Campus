import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

function remainingTempFiles(dir) {
  return fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));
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

test('switching from a custom directory to an explicit standard directory resets the pointer', (t) => {
  const appData = tempDir(t);
  const custom = path.join(tempDir(t), 'custom-data');
  const fallback = defaultUserDataDir(appData);
  fs.mkdirSync(custom, { recursive: true });

  assert.equal(resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: custom },
    appDataPath: appData,
  }), path.resolve(custom));
  assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), path.resolve(custom), 'valid custom pointer stays effective');

  assert.equal(resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: fallback },
    appDataPath: appData,
  }), path.resolve(fallback));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(userDataPointerFile(appData), 'utf8')),
    { version: 1, userDataDir: path.resolve(fallback) },
  );
  assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), '', 'a pointer to the standard directory is equivalent to no override');
  assert.equal(
    path.resolve(resolveDesktopUserData({ env: {}, appDataPath: appData }) || fallback),
    path.resolve(fallback),
  );
});

test('pointer replacement faults keep the old valid pointer, clean temporary files, and a retry converges', (t) => {
  const faults = [
    ['rename failure', { renameSync() { throw new Error('synthetic rename failure'); } }],
    ['write failure', {
      writeFile(file, text) {
        fs.writeFileSync(file, 'partial-synthetic-pointer');
        throw new Error('synthetic write failure');
      },
    }],
  ];

  for (const [name, fault] of faults) {
    const appData = tempDir(t);
    const firstCustom = path.join(tempDir(t), 'first-data');
    const secondCustom = path.join(tempDir(t), 'second-data');
    fs.mkdirSync(firstCustom, { recursive: true });
    fs.mkdirSync(secondCustom, { recursive: true });
    const pointerFile = userDataPointerFile(appData);

    assert.equal(resolveDesktopUserData({
      env: { MUSE_CAMPUS_DESKTOP_USERDATA: firstCustom },
      appDataPath: appData,
    }), path.resolve(firstCustom));
    const oldPointer = fs.readFileSync(pointerFile, 'utf8');

    const effective = resolveDesktopUserData({
      env: { MUSE_CAMPUS_DESKTOP_USERDATA: secondCustom },
      appDataPath: appData,
      ...fault,
    });
    assert.equal(effective, path.resolve(secondCustom), `${name}: explicit directory still starts`);
    assert.equal(fs.readFileSync(pointerFile, 'utf8'), oldPointer, `${name}: old valid pointer stays untouched`);
    assert.deepEqual(remainingTempFiles(defaultUserDataDir(appData)), [], `${name}: temporary pointer is cleaned up`);
    assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), path.resolve(firstCustom), `${name}: plain launch follows the preserved valid pointer`);

    assert.equal(resolveDesktopUserData({
      env: { MUSE_CAMPUS_DESKTOP_USERDATA: secondCustom },
      appDataPath: appData,
    }), path.resolve(secondCustom));
    assert.deepEqual(
      JSON.parse(fs.readFileSync(pointerFile, 'utf8')),
      { version: 1, userDataDir: path.resolve(secondCustom) },
      `${name}: retry replaces the pointer atomically`,
    );
    assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), path.resolve(secondCustom));
  }
});

test('a failed standard-directory reset preserves the old valid pointer and retry makes plain launches standard', (t) => {
  const appData = tempDir(t);
  const custom = path.join(tempDir(t), 'custom-data');
  const fallback = defaultUserDataDir(appData);
  fs.mkdirSync(custom, { recursive: true });

  assert.equal(resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: custom },
    appDataPath: appData,
  }), path.resolve(custom));
  const pointerFile = userDataPointerFile(appData);
  const oldPointer = fs.readFileSync(pointerFile, 'utf8');

  assert.equal(resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: fallback },
    appDataPath: appData,
    renameSync() { throw new Error('synthetic rename failure'); },
  }), path.resolve(fallback));
  assert.equal(fs.readFileSync(pointerFile, 'utf8'), oldPointer, 'failed reset keeps the previous valid pointer');
  assert.deepEqual(remainingTempFiles(defaultUserDataDir(appData)), []);
  assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), path.resolve(custom));

  assert.equal(resolveDesktopUserData({
    env: { MUSE_CAMPUS_DESKTOP_USERDATA: fallback },
    appDataPath: appData,
  }), path.resolve(fallback));
  assert.equal(resolveDesktopUserData({ env: {}, appDataPath: appData }), '');
  assert.equal(
    path.resolve(resolveDesktopUserData({ env: {}, appDataPath: appData }) || fallback),
    path.resolve(fallback),
  );
});

test('development launches keep env-only isolation and do not resolve the packaged pointer', () => {
  const main = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../main.mjs'), 'utf8');
  assert.match(main, /if \(app\.isPackaged\) \{[\s\S]*?resolveDesktopUserData\(\{/);
  assert.match(
    main,
    /resolveDesktopUserData\(\{[\s\S]*?\}\);\s*if \(resolvedUserData\) app\.setPath\('userData', resolvedUserData\);\s*\} else if \(process\.env\.MUSE_CAMPUS_DESKTOP_USERDATA\) \{\s*app\.setPath\('userData', path\.resolve\(process\.env\.MUSE_CAMPUS_DESKTOP_USERDATA\)\);/,
  );
});
