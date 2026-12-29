import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  REMOTE_CAMPUS_CONFIG_FILE,
  REMOTE_CAMPUS_TOKEN_FILE,
  resolveRemoteCampusConfig,
} from '../remote-campus.mjs';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-remote-campus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('remote environment config resolves and is persisted inside userData', (t) => {
  const userData = tempDir(t);
  const config = resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test/',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'synthetic-owner-token',
  }, undefined, { userDataDir: userData });
  assert.equal(config.backendUrl, 'https://mcc.example.test');
  assert.equal(config.backendOrigin, 'https://mcc.example.test');
  assert.equal(config.ownerToken, 'synthetic-owner-token');
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), 'utf8')),
    { version: 1, backendUrl: 'https://mcc.example.test' },
  );
  assert.equal(
    fs.readFileSync(path.join(userData, REMOTE_CAMPUS_TOKEN_FILE), 'utf8').trim(),
    'synthetic-owner-token',
  );
});

test('owner token file form is read, persisted, and reused without environment', (t) => {
  const userData = tempDir(t);
  const tokenDir = tempDir(t);
  const tokenFile = path.join(tokenDir, 'owner-token.txt');
  fs.writeFileSync(tokenFile, 'synthetic-file-token\n');

  const first = resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE: tokenFile,
  }, undefined, { userDataDir: userData });
  assert.equal(first.ownerToken, 'synthetic-file-token');

  // Installer/auto-update shortcut: no launcher env, only userData remains.
  const second = resolveRemoteCampusConfig({}, undefined, { userDataDir: userData });
  assert.deepEqual(second, first);
});

test('loopback HTTP remote backend is accepted and saved', (t) => {
  const userData = tempDir(t);
  const config = resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'http://127.0.0.1:47962',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'loopback-token',
  }, undefined, { userDataDir: userData });
  assert.equal(config.backendUrl, 'http://127.0.0.1:47962');
  assert.equal(resolveRemoteCampusConfig({}, undefined, { userDataDir: userData }).ownerToken, 'loopback-token');
});

test('no environment and no saved config resolves to local mode', (t) => {
  const userData = tempDir(t);
  assert.equal(resolveRemoteCampusConfig({}, undefined, { userDataDir: userData }), null);
});

test('invalid or incomplete environment configuration still fails clearly', () => {
  assert.throws(
    () => resolveRemoteCampusConfig({ MUSE_CAMPUS_REMOTE_BACKEND_URL: 'not a url', MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'x' }),
    /must be a valid URL/,
  );
  assert.throws(
    () => resolveRemoteCampusConfig({ MUSE_CAMPUS_REMOTE_BACKEND_URL: 'http://example.test', MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'x' }),
    /must use HTTPS/,
  );
  assert.throws(
    () => resolveRemoteCampusConfig({ MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test' }),
    /is required for remote campus mode/,
  );
  assert.throws(
    () => resolveRemoteCampusConfig({ MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test', MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE: 'C:/missing-token-file' }),
    /cannot read MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE/,
  );
});

test('corrupt, incomplete, or unsafe saved config falls back to local mode', (t) => {
  const userData = tempDir(t);
  fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), '{broken');
  assert.equal(resolveRemoteCampusConfig({}, undefined, { userDataDir: userData }), null);

  fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), JSON.stringify({ version: 1, backendUrl: 'https://mcc.example.test' }));
  assert.equal(resolveRemoteCampusConfig({}, undefined, { userDataDir: userData }), null, 'missing token');

  fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_TOKEN_FILE), 'synthetic-token');
  fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), JSON.stringify({ version: 1, backendUrl: 'http://example.test' }));
  assert.equal(resolveRemoteCampusConfig({}, undefined, { userDataDir: userData }), null, 'stored config must also be HTTPS or loopback');

  fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), JSON.stringify({ version: 2, backendUrl: 'https://mcc.example.test' }));
  assert.equal(resolveRemoteCampusConfig({}, undefined, { userDataDir: userData }), null, 'wrong version');
});

test('main process wires the packaged userData pointer and persisted remote config', () => {
  const main = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../main.mjs'), 'utf8');
  assert.match(main, /import \{ resolveDesktopUserData \} from '\.\/userdata-path\.mjs'/);
  assert.match(main, /if \(app\.isPackaged\) \{/);
  assert.match(main, /resolveDesktopUserData\(\{/);
  assert.match(main, /resolveRemoteCampusConfig\(process\.env, undefined, \{ userDataDir: userData \}\)/);
});

test('persistence failure never blocks an explicitly configured remote start', (t) => {
  const userData = tempDir(t);
  const config = resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'synthetic-token',
  }, undefined, {
    userDataDir: userData,
    mkdirSync() { throw new Error('read only'); },
  });
  assert.equal(config.backendUrl, 'https://mcc.example.test');
  assert.equal(config.ownerToken, 'synthetic-token');
});
