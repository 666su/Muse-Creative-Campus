import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeChildEnv, resolveCampusLaunchEnv } from '../scripts/start-campus.mjs';
import { claimVaultKeyFile, releaseVaultKeyFile } from '../src/vault.js';
import { createServer as createCampusServer } from '../campus/backend/src/app.js';
import { createApp as createRootApp } from '../src/server.js';

test('campus launcher strips legacy MCC and re-supplies campus/station env explicitly', () => {
  const source = {
    PATH: 'C:\\Windows\\System32',
    LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
    CHROME_PATH: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    MCC_DATA_DIR: 'D:\\legacy\\data',
    MCC_WORKSPACE: 'D:\\legacy\\workspace',
    MCC_TOKEN: 'legacy-token',
    MCC_PORT: '47321',
    MCC_VAULT_KEY: 'legacy-vault-key',
    MCC_CAMPUS_DATA: 'D:\\legacy\\campus',
    CAMPUS_DATA_ROOT: 'D:\\campus-demo-root',
    CAMPUS_ADMIN_TOKEN: 'stale-admin-token',
    CAMPUS_ORG_SOURCE: 'demo',
    CAMPUS_OFFICE_DB: 'D:\\legacy\\office.sqlite3',
    MAS_ADMIN_TOKEN: 'stale-station-token',
    MAS_PORT: '47820',
    ACCOUNT_STATION_URL: 'http://legacy.invalid:1234',
  };
  const env = sanitizeChildEnv(source);
  assert.equal(env.PATH, source.PATH);
  assert.equal(env.LOCALAPPDATA, source.LOCALAPPDATA);
  assert.equal(env.CHROME_PATH, source.CHROME_PATH);
  for (const key of [
    'MCC_DATA_DIR', 'MCC_WORKSPACE', 'MCC_TOKEN', 'MCC_PORT', 'MCC_VAULT_KEY', 'MCC_CAMPUS_DATA',
    'CAMPUS_DATA_ROOT', 'CAMPUS_ADMIN_TOKEN', 'CAMPUS_ORG_SOURCE', 'CAMPUS_OFFICE_DB',
    'MAS_ADMIN_TOKEN', 'MAS_PORT', 'ACCOUNT_STATION_URL',
  ]) {
    assert.ok(!(key in env), `${key} must not be inherited`);
  }
  const launch = resolveCampusLaunchEnv(source);
  assert.equal(launch.dataRoot, path.resolve('D:\\campus-demo-root'));
  assert.equal(launch.officeSource, 'demo');
  assert.equal(launch.stationPort, 47820);
  assert.equal(launch.campusPort, 47961);
  assert.equal(launch.hostPort, 47962);

  // The old MCC_CAMPUS_DATA variable is ignored; CAMPUS_DATA_ROOT is the only override.
  const legacyOnly = resolveCampusLaunchEnv({
    LOCALAPPDATA: source.LOCALAPPDATA,
    MCC_CAMPUS_DATA: 'D:\\legacy\\campus',
  });
  assert.notEqual(legacyOnly.dataRoot, path.resolve('D:\\legacy\\campus'));
  assert.match(legacyOnly.dataRoot, /Muse-Creative-Campus/);
  assert.equal(legacyOnly.officeSource, 'unconfigured');
});

test('vault claims fail closed across differently-keyed owners and release cleanly', () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-claim-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-claim-b-'));
  try {
    const keyA = path.join(dirA, 'vault.key');
    const keyB = path.join(dirB, 'vault.key');
    claimVaultKeyFile(keyA, 'owner-a');
    assert.throws(() => claimVaultKeyFile(keyB, 'owner-b'), /already claimed/);
    // Same key file is allowed for multiple owners sharing one data directory.
    assert.doesNotThrow(() => claimVaultKeyFile(keyA, 'owner-c'));
    releaseVaultKeyFile('owner-a');
    releaseVaultKeyFile('owner-c');
    assert.doesNotThrow(() => claimVaultKeyFile(keyB, 'owner-b'));
    releaseVaultKeyFile('owner-b');
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    fs.rmSync(dirB, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('root service and campus backend cannot silently mix vaults in one process', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-root-campus-'));
  const rootData = path.join(base, 'root-data');
  const rootWorkspace = path.join(base, 'root-work');
  const campusData = path.join(base, 'campus-data');
  fs.mkdirSync(campusData, { recursive: true });
  const rootApp = await createRootApp({
    dataDir: rootData,
    workspaceRoot: rootWorkspace,
    token: 'root-test-token',
    dshPath: path.join(base, 'missing-dsh'),
  });
  let campusServer = null;
  try {
    assert.throws(() => createCampusServer({
      adminToken: 'campus-admin-token-0123456789abcdef',
      dataDir: campusData,
      accountStationUrl: null,
      env: {},
    }), /already claimed/);
    await rootApp.close();
    campusServer = createCampusServer({
      adminToken: 'campus-admin-token-0123456789abcdef',
      dataDir: campusData,
      accountStationUrl: null,
      env: {},
    });
    await new Promise((resolve, reject) => {
      campusServer.once('error', reject);
      campusServer.listen(0, '127.0.0.1', resolve);
    });
    assert.ok(campusServer.address().port > 0);
  } finally {
    if (campusServer) {
      campusServer.closeAllConnections?.();
      await new Promise(resolve => campusServer.close(resolve));
    } else {
      try { await rootApp.close(); } catch { /* ignore */ }
    }
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('root createApp releases its vault claim when initialization or shutdown fails', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-root-failure-'));
  const dataDir = path.join(base, 'root-data');
  const workspaceRoot = path.join(base, 'root-work');
  fs.mkdirSync(dataDir, { recursive: true });
  const blocker = path.join(dataDir, 'command-center.db');
  fs.mkdirSync(blocker);
  try {
    await assert.rejects(() => createRootApp({
      dataDir,
      workspaceRoot,
      token: 'root-test-token',
      dshPath: path.join(base, 'missing-dsh'),
    }));
    fs.rmdirSync(blocker);
    const app = await createRootApp({
      dataDir,
      workspaceRoot,
      token: 'root-test-token',
      dshPath: path.join(base, 'missing-dsh'),
    });
    // A throwing engine shutdown must not prevent the vault claim release.
    const originalShutdown = app.engine.shutdown.bind(app.engine);
    app.engine.shutdown = async () => {
      await originalShutdown();
      throw new Error('simulated shutdown failure');
    };
    await assert.rejects(() => app.close(), /simulated shutdown failure/);

    // The claim is gone, so a differently-keyed campus instance can start.
    const campusData = path.join(base, 'campus-data');
    const campusServer = createCampusServer({
      adminToken: 'campus-admin-token-0123456789abcdef',
      dataDir: campusData,
      accountStationUrl: null,
      env: {},
    });
    try {
      await new Promise((resolve, reject) => {
        campusServer.once('error', reject);
        campusServer.listen(0, '127.0.0.1', resolve);
      });
      assert.ok(campusServer.address().port > 0);
    } finally {
      campusServer.closeAllConnections?.();
      await new Promise(resolve => campusServer.close(resolve));
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
