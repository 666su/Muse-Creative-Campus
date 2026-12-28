import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProxySecretStore } from '../proxy-secret-store.mjs';

function fakeBackend({ available = true, shouldReEncrypt = false } = {}) {
  return {
    available,
    encryptCalls: 0,
    decryptCalls: 0,
    async isAsyncEncryptionAvailable() {
      return this.available;
    },
    async encryptStringAsync(plainText) {
      this.encryptCalls += 1;
      return Buffer.from(`FAKE-ENC:${Buffer.from(String(plainText), 'utf8').toString('base64')}`, 'utf8');
    },
    async decryptStringAsync(buffer) {
      this.decryptCalls += 1;
      const text = Buffer.from(buffer).toString('utf8');
      if (!text.startsWith('FAKE-ENC:')) throw new Error('bad ciphertext');
      return {
        result: Buffer.from(text.slice('FAKE-ENC:'.length), 'base64').toString('utf8'),
        shouldReEncrypt: shouldReEncrypt,
      };
    },
  };
}

function tempStore(backend) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-proxy-secrets-'));
  const file = path.join(dir, 'account-proxy-secrets.json');
  return {
    dir,
    file,
    store: new ProxySecretStore(file, backend),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const UUID = '11111111-1111-4111-8111-111111111111';

test('proxy secret store encrypts, reloads, re-encrypts and removes without plaintext on disk', async () => {
  const markerUser = 'synthetic-proxy-user-marker';
  const markerPass = 'SyntheticProxyPass-Marker-91';
  const backend = fakeBackend({ shouldReEncrypt: true });
  const { file, store, cleanup } = tempStore(backend);
  try {
    assert.equal(store.has(UUID), false);
    assert.equal(await store.get(UUID), null);
    await store.set(UUID, { username: markerUser, password: markerPass });
    assert.equal(store.has(UUID), true);
    const rawFile = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(rawFile, new RegExp(markerUser));
    assert.doesNotMatch(rawFile, new RegExp(markerPass));
    assert.equal(backend.encryptCalls, 1);

    const reloaded = new ProxySecretStore(file, backend);
    assert.deepEqual(await reloaded.get(UUID), { username: markerUser, password: markerPass });
    // shouldReEncrypt triggers a best-effort re-encryption.
    assert.equal(backend.encryptCalls, 2);
    assert.equal(await reloaded.remove(UUID), true);
    assert.equal(await reloaded.remove(UUID), false);
    assert.equal(reloaded.has(UUID), false);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), new RegExp(markerPass));
  } finally {
    cleanup();
  }
});

test('proxy secret store refuses unavailable storage and reports actionable corruption errors', async () => {
  const marker = 'HiddenPassMarker-77';
  const backend = fakeBackend({ available: false });
  const { file, store, cleanup } = tempStore(backend);
  try {
    await assert.rejects(() => store.set(UUID, { username: 'u', password: marker }), /系统安全存储当前不可用[\s\S]*不会以明文保存/);
    assert.equal(fs.existsSync(file), false);
    assert.equal(store.has(UUID), false);
  } finally {
    cleanup();
  }

  const good = fakeBackend();
  const second = tempStore(good);
  try {
    await second.store.set(UUID, { username: 'u', password: marker });
    const data = JSON.parse(fs.readFileSync(second.file, 'utf8'));
    data.entries[UUID] = Buffer.from('not-a-valid-ciphertext').toString('base64');
    fs.writeFileSync(second.file, JSON.stringify(data));
    const broken = new ProxySecretStore(second.file, good);
    let caught;
    try {
      await broken.get(UUID);
    } catch (error) {
      caught = error;
    }
    assert.match(caught.message, /无法解密该账号的代理认证信息[\s\S]*重新填写代理认证或清除认证[\s\S]*不会改用直连/);
    assert.doesNotMatch(caught.message, new RegExp(marker));
    assert.doesNotMatch(caught.message, /not-a-valid-ciphertext/);
  } finally {
    second.cleanup();
  }

  const third = tempStore(fakeBackend());
  try {
    await assert.rejects(() => third.store.set('not-a-uuid', { username: 'u', password: 'p' }), /账号 UUID 无效/);
    await assert.rejects(() => third.store.set(UUID, { username: 'u:x', password: 'p' }), /不能包含英文冒号/);
    const previous = 'ZXhpc3Rpbmc=';
    third.store.restoreEntry(UUID, previous);
    assert.equal(third.store.rawEntry(UUID), previous);
    third.store.restoreEntry(UUID, null);
    assert.equal(third.store.rawEntry(UUID), null);
  } finally {
    third.cleanup();
  }
});
