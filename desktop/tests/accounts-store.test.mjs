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

test('legacy account records load naturally with deterministic per-account defaults', () => {
  const { file, cleanup } = tempStore();
  try {
    const legacyId = '33333333-3333-4333-8333-333333333333';
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      accounts: [
        { id: legacyId, providerId: 'muse', alias: '旧记录', createdAt: 1700000000000 },
      ],
    }));
    const store = new AccountStore(file);
    const loaded = store.find(legacyId);
    assert.equal(loaded.id, legacyId);
    assert.equal(loaded.alias, '旧记录');
    assert.equal(loaded.providerId, 'muse');
    assert.equal(loaded.createdAt, 1700000000000);
    assert.deepEqual(loaded.network, { mode: 'default', node: null });
    assert.equal(loaded.timezone, null);
    assert.equal(loaded.settingsRevision, 0);
    assert.equal(loaded.browser.localeAuto, true);
    assert.equal(loaded.browser.locale, 'en-US');
    assert.equal(loaded.browser.screenMode, 'auto');
    assert.ok(loaded.browser.screen.width > 0 && loaded.browser.hardwareConcurrency > 0);
    // Deterministic across reloads; no rewrite needed just to read old data.
    const reloaded = new AccountStore(file);
    assert.deepEqual(reloaded.find(legacyId).browser, loaded.browser);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).accounts[0], {
      id: legacyId, providerId: 'muse', alias: '旧记录', createdAt: 1700000000000,
    });
  } finally {
    cleanup();
  }
});

test('account store persists network/timezone/browser settings without credentials and bumps revision', () => {
  const { file, store, cleanup } = tempStore();
  try {
    const account = store.add('环境测试', {
      network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 8080, hasAuth: true } },
      timezone: 'Asia/Tokyo',
      browser: { locale: 'ja-JP', localeAuto: false, screen: { width: 1920, height: 1200, availHeight: 1160, colorDepth: 24 }, screenMode: 'fixed', hardwareConcurrency: 8, deviceMemory: 8 },
      // Unknown/secret-looking keys must never be persisted by the store.
      password: 'should-not-persist',
      username: 'should-not-persist',
    });
    assert.equal(account.settingsRevision, 0);
    assert.equal(account.network.node.hasAuth, true);
    assert.equal(account.browser.locale, 'ja-JP');
    const raw = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(raw, /should-not-persist/);
    assert.doesNotMatch(raw, /"password"|"username"/);

    const updated = store.updateSettings(account.id, {
      network: { mode: 'direct', node: null },
      timezone: 'Europe/London',
      browser: { ...account.browser, locale: 'auto', localeAuto: true, screenMode: 'auto', screen: null },
    });
    assert.equal(updated.settingsRevision, 1);
    assert.deepEqual(updated.network, { mode: 'direct', node: null });
    assert.equal(updated.timezone, 'Europe/London');
    assert.equal(updated.browser.locale, 'en-GB');
    assert.equal(updated.browser.localeAuto, true);
    const reloaded = new AccountStore(file).find(account.id);
    assert.equal(reloaded.settingsRevision, 1);
    assert.equal(reloaded.timezone, 'Europe/London');
    assert.equal(reloaded.browser.locale, 'en-GB');
    assert.equal(reloaded.network.mode, 'direct');
  } finally {
    cleanup();
  }
});

test('corrupted persisted fixed-node config stays fixed/broken instead of silently becoming default/direct', () => {
  const { file, cleanup } = tempStore();
  try {
    const id = '44444444-4444-4444-8444-444444444444';
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      accounts: [
        { id, providerId: 'muse', alias: '损坏节点', createdAt: 1, network: { mode: 'fixed', node: { protocol: 'vmess', host: 'x', port: 1 } } },
      ],
    }));
    const store = new AccountStore(file);
    const loaded = store.find(id);
    assert.equal(loaded.network.mode, 'fixed');
    assert.equal(loaded.network.node, null);
    assert.equal(loaded.network.broken, true);
    assert.equal(loaded.browser.locale, 'en-US');
  } finally {
    cleanup();
  }
});

test('account store moves accounts up/down/top/bottom and persists the order', () => {
  const { file, store, cleanup } = tempStore();
  try {
    const a = store.add('A');
    const b = store.add('B');
    const c = store.add('C');
    const aliases = () => store.list().map((item) => item.alias).join(',');
    assert.equal(aliases(), 'A,B,C');
    store.move(c.id, 'up');
    assert.equal(aliases(), 'A,C,B');
    store.move(a.id, 'down');
    assert.equal(aliases(), 'C,A,B');
    store.move(b.id, 'top');
    assert.equal(aliases(), 'B,C,A');
    store.move(b.id, 'bottom');
    assert.equal(aliases(), 'C,A,B');
    store.move(a.id, 'up');
    assert.equal(aliases(), 'A,C,B');
    store.move(c.id, 0);
    assert.equal(aliases(), 'C,A,B');
    assert.equal(new AccountStore(file).list().map((item) => item.alias).join(','), 'C,A,B');
    // Boundary moves are no-ops; invalid input throws and never corrupts order.
    assert.deepEqual(store.move(c.id, 'up'), store.list());
    assert.equal(aliases(), 'C,A,B');
    assert.throws(() => store.move('00000000-0000-4000-8000-000000000000', 'up'), /account not found/);
    assert.throws(() => store.move(a.id, 'sideways'), /invalid move/);
    assert.equal(aliases(), 'C,A,B');
  } finally {
    cleanup();
  }
});
