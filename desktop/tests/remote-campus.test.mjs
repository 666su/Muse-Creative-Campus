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

const SYNTHETIC_PREFIX = 'synthetic-safe:v1:';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-remote-campus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fakeSafeStorage({ available = true, encryptFails = false, decryptFails = false, shouldReEncrypt = false } = {}) {
  const state = { available, encryptFails, decryptFails, shouldReEncrypt, encryptCalls: 0, decryptCalls: 0 };
  return {
    state,
    isAsyncEncryptionAvailable: async () => state.available,
    encryptStringAsync: async (plainText) => {
      state.encryptCalls += 1;
      if (state.encryptFails) throw new Error('synthetic encryption failure');
      return Buffer.from(`${SYNTHETIC_PREFIX}${plainText}`, 'utf8');
    },
    decryptStringAsync: async (encrypted) => {
      state.decryptCalls += 1;
      if (state.decryptFails) throw new Error('synthetic decryption failure');
      const text = Buffer.from(encrypted).toString('utf8');
      if (!text.startsWith(SYNTHETIC_PREFIX)) throw new Error('synthetic decryption failure');
      return { result: text.slice(SYNTHETIC_PREFIX.length), shouldReEncrypt: state.shouldReEncrypt };
    },
  };
}

function legacyFiles(userData) {
  return {
    config: path.join(userData, REMOTE_CAMPUS_CONFIG_FILE),
    token: path.join(userData, REMOTE_CAMPUS_TOKEN_FILE),
  };
}

function writeLegacyConfig(userData, backendUrl, ownerToken) {
  const files = legacyFiles(userData);
  fs.writeFileSync(files.config, `${JSON.stringify({ version: 1, backendUrl }, null, 2)}\n`);
  fs.writeFileSync(files.token, `${ownerToken}\n`);
}

function writeEncryptedPayload(userData, payload) {
  const ciphertext = Buffer.from(`${SYNTHETIC_PREFIX}${JSON.stringify(payload)}`, 'utf8');
  fs.writeFileSync(
    path.join(userData, REMOTE_CAMPUS_CONFIG_FILE),
    `${JSON.stringify({ version: 2, protection: 'safeStorage', ciphertext: ciphertext.toString('base64') }, null, 2)}\n`,
  );
}

function remainingTempFiles(dir) {
  return fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));
}

test('remote environment config resolves and is persisted as one encrypted v2 record', async (t) => {
  const userData = tempDir(t);
  const storage = fakeSafeStorage();
  const config = await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test/',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'synthetic-owner-token',
  }, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(config.backendUrl, 'https://mcc.example.test');
  assert.equal(config.backendOrigin, 'https://mcc.example.test');
  assert.equal(config.ownerToken, 'synthetic-owner-token');
  assert.equal(config.persistence, 'saved');

  assert.deepEqual(fs.readdirSync(userData), [REMOTE_CAMPUS_CONFIG_FILE]);
  assert.equal(fs.existsSync(path.join(userData, REMOTE_CAMPUS_TOKEN_FILE)), false, 'new saves must not create a plaintext token file');
  const rawText = fs.readFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), 'utf8');
  assert.doesNotMatch(rawText, /synthetic-owner-token|mcc\.example\.test/);
  const record = JSON.parse(rawText);
  assert.equal(record.version, 2);
  assert.equal(record.protection, 'safeStorage');
  assert.equal(typeof record.ciphertext, 'string');
  assert.ok(record.ciphertext.length > 0);

  const second = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(second.backendUrl, config.backendUrl);
  assert.equal(second.backendOrigin, config.backendOrigin);
  assert.equal(second.ownerToken, config.ownerToken);
  assert.equal(second.persistence, 'loaded');
  assert.equal(storage.state.encryptCalls, 1);
});

test('owner token file form is read, encrypted, and reused without environment', async (t) => {
  const userData = tempDir(t);
  const tokenDir = tempDir(t);
  const tokenFile = path.join(tokenDir, 'owner-token.txt');
  fs.writeFileSync(tokenFile, 'synthetic-file-token\n');
  const storage = fakeSafeStorage();

  const first = await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE: tokenFile,
  }, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(first.ownerToken, 'synthetic-file-token');
  assert.equal(first.persistence, 'saved');
  assert.equal(fs.readFileSync(tokenFile, 'utf8'), 'synthetic-file-token\n');

  const second = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(second.ownerToken, first.ownerToken);
  assert.equal(second.backendUrl, first.backendUrl);
});

test('loopback HTTP remote backend is accepted and saved, and sync safeStorage backends still work', async (t) => {
  const userData = tempDir(t);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (plainText) => Buffer.from(`${SYNTHETIC_PREFIX}${plainText}`, 'utf8'),
    decryptString: (encrypted) => {
      const text = Buffer.from(encrypted).toString('utf8');
      if (!text.startsWith(SYNTHETIC_PREFIX)) throw new Error('synthetic decryption failure');
      return text.slice(SYNTHETIC_PREFIX.length);
    },
  };
  const config = await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'http://127.0.0.1:47962',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'loopback-token',
  }, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(config.backendUrl, 'http://127.0.0.1:47962');
  assert.equal(config.persistence, 'saved');
  const loaded = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(loaded.ownerToken, 'loopback-token');
});

test('no environment and no saved config resolves to local mode', async (t) => {
  const userData = tempDir(t);
  assert.equal(await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: fakeSafeStorage() }), null);
});

test('invalid or incomplete environment configuration still fails clearly without echoing secrets', async () => {
  await assert.rejects(
    () => resolveRemoteCampusConfig({ MUSE_CAMPUS_REMOTE_BACKEND_URL: 'not a url', MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'synthetic-secret' }),
    (error) => /must be a valid URL/.test(error.message) && !error.message.includes('synthetic-secret'),
  );
  await assert.rejects(
    () => resolveRemoteCampusConfig({ MUSE_CAMPUS_REMOTE_BACKEND_URL: 'http://example.test', MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'synthetic-secret' }),
    (error) => /must use HTTPS/.test(error.message) && !error.message.includes('synthetic-secret'),
  );
  await assert.rejects(
    () => resolveRemoteCampusConfig({ MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test' }),
    /is required for remote campus mode/,
  );
  await assert.rejects(
    () => resolveRemoteCampusConfig({
      MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test',
      MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE: 'C:/synthetic-missing-token-file',
    }),
    (error) => /cannot read MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE/.test(error.message) && !error.message.includes('C:/synthetic'),
  );
});

test('legacy v1 pair is readable read-only and a v2 save becomes the exclusively read configuration', async (t) => {
  const userData = tempDir(t);
  const storage = fakeSafeStorage();
  writeLegacyConfig(userData, 'https://legacy.example.test', 'legacy-synthetic-token');
  const files = legacyFiles(userData);
  const legacyConfigBytes = fs.readFileSync(files.config, 'utf8');
  const legacyTokenBytes = fs.readFileSync(files.token, 'utf8');

  const legacy = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(legacy.backendUrl, 'https://legacy.example.test');
  assert.equal(legacy.ownerToken, 'legacy-synthetic-token');
  assert.equal(legacy.persistence, 'legacy-v1');
  assert.equal(fs.readFileSync(files.config, 'utf8'), legacyConfigBytes, 'v1 read must not rewrite the config');
  assert.equal(fs.readFileSync(files.token, 'utf8'), legacyTokenBytes, 'v1 read must not rewrite the token file');
  assert.equal(storage.state.encryptCalls, 0);

  const saved = await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://new.example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'new-synthetic-token',
  }, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(saved.persistence, 'saved');
  assert.equal(JSON.parse(fs.readFileSync(files.config, 'utf8')).version, 2);
  assert.equal(fs.readFileSync(files.token, 'utf8'), legacyTokenBytes, 'the app-written legacy token file is left untouched');
  assert.doesNotMatch(fs.readFileSync(files.config, 'utf8'), /new-synthetic-token|new\.example\.test/);

  // Once v2 exists, even a changed legacy token file is irrelevant.
  fs.writeFileSync(files.token, 'stale-legacy-token\n');
  const loaded = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: storage });
  assert.equal(loaded.backendUrl, 'https://new.example.test');
  assert.equal(loaded.ownerToken, 'new-synthetic-token');
  assert.equal(loaded.persistence, 'loaded');
});

test('failed encrypted save leaves old v1 pair intact and never activates the old token for the new endpoint', async (t) => {
  const userData = tempDir(t);
  writeLegacyConfig(userData, 'https://old.example.test', 'old-synthetic-token');
  const files = legacyFiles(userData);
  const oldConfigBytes = fs.readFileSync(files.config, 'utf8');
  const oldTokenBytes = fs.readFileSync(files.token, 'utf8');

  const cases = [
    {
      name: 'secure storage unavailable',
      expected: 'storage-unavailable',
      storage: fakeSafeStorage({ available: false }),
      options: {},
    },
    {
      name: 'encryption throws',
      expected: 'storage-unavailable',
      storage: fakeSafeStorage({ encryptFails: true }),
      options: {},
    },
    {
      name: 'atomic replace fails',
      expected: 'write-failed',
      storage: fakeSafeStorage(),
      options: { renameSync() { throw new Error('synthetic rename failure'); } },
    },
    {
      name: 'directory creation fails',
      expected: 'write-failed',
      storage: fakeSafeStorage(),
      options: { mkdirSync() { throw new Error('synthetic mkdir failure'); } },
    },
  ];

  for (const item of cases) {
    const config = await resolveRemoteCampusConfig({
      MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://new.example.test',
      MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'new-synthetic-token',
    }, undefined, {
      userDataDir: userData,
      safeStorage: item.storage,
      ...item.options,
    });
    assert.equal(config.backendUrl, 'https://new.example.test', item.name);
    assert.equal(config.ownerToken, 'new-synthetic-token', item.name);
    assert.equal(config.persistence, item.expected, item.name);
    assert.equal(fs.readFileSync(files.config, 'utf8'), oldConfigBytes, `${item.name}: old endpoint config must stay intact`);
    assert.equal(fs.readFileSync(files.token, 'utf8'), oldTokenBytes, `${item.name}: old token must stay intact`);
    assert.deepEqual(remainingTempFiles(userData), [], `${item.name}: temporary file must be cleaned`);
    assert.deepEqual(fs.readdirSync(userData).sort(), [REMOTE_CAMPUS_CONFIG_FILE, REMOTE_CAMPUS_TOKEN_FILE].sort(), item.name);
  }

  const nextLaunch = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: fakeSafeStorage() });
  assert.equal(nextLaunch.backendUrl, 'https://old.example.test');
  assert.equal(nextLaunch.ownerToken, 'old-synthetic-token');
  assert.equal(nextLaunch.persistence, 'legacy-v1');
});

test('corrupt or undecryptable v2 never falls back to valid legacy v1 credentials', async (t) => {
  const scenarios = [
    ['broken json', (userData) => fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), '{broken')],
    ['missing ciphertext', (userData) => fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), JSON.stringify({ version: 2, protection: 'safeStorage' }))],
    ['wrong protection', (userData) => fs.writeFileSync(path.join(userData, REMOTE_CAMPUS_CONFIG_FILE), JSON.stringify({ version: 2, protection: 'plaintext', ciphertext: 'ZmFrZQ==' }))],
    ['tampered ciphertext', (userData) => {
      const file = path.join(userData, REMOTE_CAMPUS_CONFIG_FILE);
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      record.ciphertext = Buffer.from('corrupt', 'utf8').toString('base64');
      fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
    }],
    ['decrypt throws', (userData, storage) => { storage.state.decryptFails = true; }],
    ['storage unavailable', (userData, storage) => { storage.state.available = false; }],
    ['invalid decrypted kind', (userData) => writeEncryptedPayload(userData, {
      version: 2,
      kind: 'wrong-kind',
      backendUrl: 'https://new.example.test',
      ownerToken: 'new-synthetic-token',
    })],
    ['unsafe URL inside ciphertext', (userData) => writeEncryptedPayload(userData, {
      version: 2,
      kind: 'muse-remote-campus',
      backendUrl: 'http://example.test',
      ownerToken: 'new-synthetic-token',
    })],
  ];

  for (const [name, mutate] of scenarios) {
    const userData = tempDir(t);
    const storage = fakeSafeStorage();
    writeLegacyConfig(userData, 'https://old.example.test', 'old-synthetic-token');
    await resolveRemoteCampusConfig({
      MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://new.example.test',
      MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'new-synthetic-token',
    }, undefined, { userDataDir: userData, safeStorage: storage });
    const files = legacyFiles(userData);
    mutate(userData, storage);
    const v2Bytes = fs.readFileSync(files.config, 'utf8');
    const legacyTokenBytes = fs.readFileSync(files.token, 'utf8');
    const loaded = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: storage });
    assert.equal(loaded, null, `${name}: must not use v1 fallback or accept invalid v2`);
    assert.equal(fs.readFileSync(files.config, 'utf8'), v2Bytes, `${name}: failed read must not rewrite the v2 record`);
    assert.equal(fs.readFileSync(files.token, 'utf8'), legacyTokenBytes, `${name}: legacy token file must stay untouched`);
  }
});

test('legacy v1 corrupt, incomplete, or unsafe configuration falls back to local mode', async (t) => {
  const cases = [
    ['broken json', (files) => fs.writeFileSync(files.config, '{broken')],
    ['missing token', (files) => {
      fs.writeFileSync(files.config, JSON.stringify({ version: 1, backendUrl: 'https://mcc.example.test' }));
      try { fs.unlinkSync(files.token); } catch { /* absent */ }
    }],
    ['empty token', (files) => fs.writeFileSync(files.token, ' \n')],
    ['unsafe saved URL', (files) => fs.writeFileSync(files.config, JSON.stringify({ version: 1, backendUrl: 'http://example.test' }))],
    ['wrong version', (files) => fs.writeFileSync(files.config, JSON.stringify({ version: 3, backendUrl: 'https://mcc.example.test' }))],
    ['unencrypted v2-shaped record', (files) => fs.writeFileSync(files.config, JSON.stringify({ version: 2, backendUrl: 'https://mcc.example.test' }))],
  ];

  for (const [name, mutate] of cases) {
    const userData = tempDir(t);
    writeLegacyConfig(userData, 'https://mcc.example.test', 'synthetic-token');
    mutate(legacyFiles(userData));
    const loaded = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: fakeSafeStorage() });
    assert.equal(loaded, null, name);
  }
});

test('non-packaged explicit configuration connects without writing v2 or touching saved configuration', async (t) => {
  const userData = tempDir(t);
  writeLegacyConfig(userData, 'https://old.example.test', 'old-synthetic-token');
  const files = legacyFiles(userData);
  const oldConfigBytes = fs.readFileSync(files.config, 'utf8');
  const oldTokenBytes = fs.readFileSync(files.token, 'utf8');

  const config = await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://new.example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'new-synthetic-token',
  }, undefined, { userDataDir: userData, safeStorage: fakeSafeStorage(), persist: false });
  assert.equal(config.backendUrl, 'https://new.example.test');
  assert.equal(config.ownerToken, 'new-synthetic-token');
  assert.equal(config.persistence, 'skipped');
  assert.equal(fs.readFileSync(files.config, 'utf8'), oldConfigBytes);
  assert.equal(fs.readFileSync(files.token, 'utf8'), oldTokenBytes);

  const emptyUserData = tempDir(t);
  const transient = await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://new.example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'new-synthetic-token',
  }, undefined, { userDataDir: emptyUserData, safeStorage: fakeSafeStorage(), persist: false });
  assert.equal(transient.persistence, 'skipped');
  assert.deepEqual(fs.readdirSync(emptyUserData), []);

  const reloaded = await resolveRemoteCampusConfig({}, undefined, { userDataDir: userData, safeStorage: fakeSafeStorage() });
  assert.equal(reloaded.backendUrl, 'https://old.example.test');
  assert.equal(reloaded.ownerToken, 'old-synthetic-token');

  // The development wiring passes an empty userDataDir, so a plain development
  // launch must not read the packaged configuration even when it exists on disk.
  const developmentWithoutEnv = await resolveRemoteCampusConfig({}, undefined, {
    userDataDir: '',
    safeStorage: fakeSafeStorage(),
    persist: false,
  });
  assert.equal(developmentWithoutEnv, null);
  const developmentWithEnv = await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://new.example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'new-synthetic-token',
  }, undefined, {
    userDataDir: '',
    safeStorage: fakeSafeStorage(),
    persist: false,
  });
  assert.equal(developmentWithEnv.backendUrl, 'https://new.example.test');
  assert.equal(developmentWithEnv.ownerToken, 'new-synthetic-token');
  assert.equal(developmentWithEnv.persistence, 'skipped');
});

test('main process awaits secure remote config, gates persistence to packaged builds, and warns without secrets', () => {
  const main = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../main.mjs'), 'utf8');
  assert.match(main, /import \{ resolveDesktopUserData \} from '\.\/userdata-path\.mjs'/);
  assert.match(main, /if \(app\.isPackaged\) \{/);
  assert.match(main, /resolveDesktopUserData\(\{/);
  assert.match(main, /await resolveRemoteCampusConfig\(process\.env, undefined, \{[\s\S]*?userDataDir: app\.isPackaged \? userData : '',[\s\S]*?safeStorage,[\s\S]*?persist: app\.isPackaged,[\s\S]*?\}\);/);
  assert.match(main, /remoteConfig\.persistence === 'storage-unavailable' \|\| remoteConfig\.persistence === 'write-failed'/);
  assert.match(main, /console\.warn\('\[desktop\] remote configuration is active for this launch, but secure persistence was not updated; existing saved configuration was left unchanged\.'\)/);
  assert.doesNotMatch(main, /remote configuration is active for this launch[^\n]*(ownerToken|backendUrl)/);
});
