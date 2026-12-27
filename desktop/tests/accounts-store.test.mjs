import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AccountStore, normalizeAccountId, normalizeAlias } from '../accounts-store.mjs';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-desktop-accounts-'));
  const file = path.join(dir, 'accounts.json');
  return { dir, file, store: new AccountStore(file), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('account store persists generated UUIDs, aliases and survives reload', () => {
  const { file, store, cleanup } = tempStore();
  try {
    assert.deepEqual(store.list(), []);
    const first = store.add('demo-muse-account');
    assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(first.providerId, 'muse');
    assert.equal(first.alias, 'demo-muse-account');
    const second = store.add('');
    assert.equal(second.alias, 'Muse 账号 2');
    assert.notEqual(first.id, second.id);

    // UUID lookup is case-insensitive and never guesses by alias.
    assert.equal(store.find(first.id.toUpperCase())?.id, first.id);
    assert.equal(store.find('demo-muse-account'), null);
    assert.equal(store.find('not-a-uuid'), null);

    store.rename(first.id, ' 财经号  ');
    assert.equal(store.find(first.id)?.alias, '财经号');

    const reloaded = new AccountStore(file);
    assert.equal(reloaded.list().length, 2);
    assert.equal(reloaded.find(first.id)?.alias, '财经号');
    assert.equal(reloaded.find(second.id)?.alias, 'Muse 账号 2');

    assert.equal(store.remove(first.id), true);
    assert.equal(store.remove(first.id), false);
    assert.equal(store.list().length, 1);
    assert.equal(new AccountStore(file).list().length, 1);
    assert.throws(() => store.rename(second.id, '   '), /alias is required/);
    assert.throws(() => store.rename('00000000-0000-4000-8000-000000000000', 'x'), /account not found/);
  } finally {
    cleanup();
  }
});

test('account store rejects malformed persisted records and normalizes input', () => {
  const { file, cleanup } = tempStore();
  try {
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      accounts: [
        { id: '11111111-1111-4111-8111-111111111111', alias: '保留', providerId: 'muse' },
        { id: '11111111-1111-4111-8111-111111111111', alias: '重复', providerId: 'muse' },
        { id: 'bad-id', alias: '坏了', providerId: 'muse' },
        { id: '22222222-2222-4222-8222-222222222222', alias: '别的厂商', providerId: 'hark' },
      ],
    }));
    const store = new AccountStore(file);
    const list = store.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].alias, '保留');
    assert.equal(normalizeAccountId(' 11111111-1111-4111-8111-111111111111 '), '11111111-1111-4111-8111-111111111111');
    assert.equal(normalizeAccountId('not-a-uuid'), null);
    assert.equal(normalizeAlias(' a\u0000b\nc '), 'abc');
    assert.equal(normalizeAlias('x'.repeat(80)).length, 60);
  } finally {
    cleanup();
  }
});
