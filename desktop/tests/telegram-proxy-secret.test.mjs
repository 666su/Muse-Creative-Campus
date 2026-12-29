import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TelegramProxyAuthStore,
  createTelegramNotifier,
  migrateLegacyTelegramProxy,
  parseTelegramProxyUrl,
  resolveTelegramProxyEndpoint,
  resolveTelegramProxyUrl,
} from '../telegram-notify.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function fakeSafeStorage({ available = true, shouldReEncrypt = false } = {}) {
  return {
    available,
    async isAsyncEncryptionAvailable() {
      return this.available;
    },
    async encryptStringAsync(plainText) {
      return Buffer.from(`FAKE-ENC:${Buffer.from(String(plainText), 'utf8').toString('base64')}`, 'utf8');
    },
    async decryptStringAsync(buffer) {
      const text = Buffer.from(buffer).toString('utf8');
      if (!text.startsWith('FAKE-ENC:')) throw new Error('bad ciphertext');
      return {
        result: Buffer.from(text.slice('FAKE-ENC:'.length), 'base64').toString('utf8'),
        shouldReEncrypt,
      };
    },
  };
}

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Telegram proxy parsing keeps the endpoint userinfo-free and validates auth', () => {
  const parsed = parseTelegramProxyUrl('http://proxyuser:p%40ss@127.0.0.1:7890/path/');
  assert.equal(parsed.endpoint, 'http://127.0.0.1:7890/path');
  assert.equal(parsed.hasAuth, true);
  assert.equal(parsed.username, 'proxyuser');
  assert.equal(parsed.password, 'p@ss');
  assert.equal(resolveTelegramProxyEndpoint('http://proxyuser:proxypass@127.0.0.1:7890/'), 'http://127.0.0.1:7890');
  assert.equal(resolveTelegramProxyEndpoint('http://127.0.0.1:7890/'), 'http://127.0.0.1:7890');
  assert.equal(resolveTelegramProxyUrl('http://proxyuser:p%40ss@127.0.0.1:7890'), 'http://proxyuser:p%40ss@127.0.0.1:7890');
  assert.throws(() => parseTelegramProxyUrl('http://:proxypass@127.0.0.1:7890'), /缺少用户名/);
  assert.throws(() => parseTelegramProxyUrl('http://proxyuser:%E0%A4%A@127.0.0.1:7890'), /格式无效/);
});

test('Telegram proxy auth store encrypts credentials and never writes plaintext', async () => {
  const dir = tempDir('campus-telegram-proxy-');
  try {
    const file = path.join(dir, 'telegram-proxy-auth.json');
    const backend = fakeSafeStorage();
    const store = new TelegramProxyAuthStore(file, backend);
    await store.set({ username: 'proxyuser-marker', password: 'proxypass-marker' });
    assert.equal(store.has(), true);
    const raw = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(raw, /proxyuser-marker|proxypass-marker/);
    const reopened = new TelegramProxyAuthStore(file, backend);
    assert.deepEqual(await reopened.get(), { username: 'proxyuser-marker', password: 'proxypass-marker' });

    const unavailableDir = tempDir('campus-telegram-proxy-unavailable-');
    try {
      const unavailableFile = path.join(unavailableDir, 'telegram-proxy-auth.json');
      const unavailable = new TelegramProxyAuthStore(unavailableFile, fakeSafeStorage({ available: false }));
      await assert.rejects(() => unavailable.set({ username: 'proxyuser-marker', password: 'proxypass-marker' }), /系统安全存储当前不可用/);
      assert.equal(fs.existsSync(unavailableFile), false);
    } finally {
      fs.rmSync(unavailableDir, { recursive: true, force: true });
    }

    await reopened.remove();
    assert.equal(reopened.has(), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('notifier keeps proxy credentials out of settings and public state but sends with them', async () => {
  const dir = tempDir('campus-telegram-notifier-proxy-');
  const settings = {
    telegramNotifyEnabled: false,
    telegramChatIds: '',
    telegramApiBase: '',
    telegramProxyUrl: '',
    telegramIncludePreview: true,
  };
  const tokenState = { token: '' };
  const tokenStore = {
    has: () => Boolean(tokenState.token),
    set: async (value) => { tokenState.token = value; return true; },
    get: async () => tokenState.token || null,
  };
  const proxyAuthStore = new TelegramProxyAuthStore(path.join(dir, 'telegram-proxy-auth.json'), fakeSafeStorage());
  const sent = [];
  const transport = async (request) => {
    sent.push(request);
    return { status: 200, text: '{"ok":true}' };
  };
  const notifier = createTelegramNotifier({
    tokenStore,
    proxyAuthStore,
    getSettings: () => settings,
    saveSettings: () => {},
    transport,
    retryDelaysMs: [],
  });
  try {
    const state = await notifier.saveConfig({
      enabled: true,
      botToken: '123456:SyntheticToken-ABC',
      chatIds: '42',
      apiBase: '',
      proxyUrl: 'http://proxyuser-marker:proxypass-marker@127.0.0.1:7890/',
      includePreview: true,
    });
    assert.equal(settings.telegramProxyUrl, 'http://127.0.0.1:7890');
    assert.doesNotMatch(JSON.stringify(settings), /proxyuser-marker|proxypass-marker/);
    assert.equal(proxyAuthStore.has(), true);
    assert.doesNotMatch(fs.readFileSync(proxyAuthStore.file, 'utf8'), /proxyuser-marker|proxypass-marker/);
    assert.equal(state.proxyUrl, 'http://127.0.0.1:7890');
    assert.equal(state.proxyAuthSet, true);
    assert.doesNotMatch(JSON.stringify(state), /proxyuser-marker|proxypass-marker/);

    const pending = [{
      accountId: 'account-a',
      alias: 'Synthetic Account',
      prompts: [{ id: 'p1', type: 'choice', title: 'Synthetic choice', options: [{ label: 'A' }] }],
    }];
    await notifier.sync(pending);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].proxyUrl, 'http://proxyuser-marker:proxypass-marker@127.0.0.1:7890');

    // Saving other Telegram settings with the same endpoint and no userinfo keeps the stored auth.
    const kept = await notifier.saveConfig({
      enabled: true,
      chatIds: '42, 43',
      apiBase: '',
      proxyUrl: 'http://127.0.0.1:7890',
      includePreview: false,
    });
    assert.equal(kept.proxyAuthSet, true);
    assert.equal(settings.telegramProxyUrl, 'http://127.0.0.1:7890');

    // A typed proxy URL with auth is usable for an explicit test without being persisted.
    await notifier.test({
      chatIds: '42',
      apiBase: '',
      proxyUrl: 'http://typed-user:typed-pass@127.0.0.1:7891/',
      includePreview: true,
    });
    assert.equal(sent.at(-1).proxyUrl, 'http://typed-user:typed-pass@127.0.0.1:7891');
    assert.equal(settings.telegramProxyUrl, 'http://127.0.0.1:7890');

    // Changing the endpoint without new auth clears the old credentials.
    const moved = await notifier.saveConfig({
      enabled: true,
      chatIds: '42',
      apiBase: '',
      proxyUrl: 'http://127.0.0.1:7891',
      includePreview: false,
    });
    assert.equal(moved.proxyUrl, 'http://127.0.0.1:7891');
    assert.equal(moved.proxyAuthSet, false);
    assert.equal(proxyAuthStore.has(), false);

    // Clearing the proxy clears both endpoint and any credentials.
    await notifier.saveConfig({
      enabled: true,
      botToken: '123456:SyntheticToken-ABC',
      chatIds: '42',
      apiBase: '',
      proxyUrl: 'http://again-user:again-pass@127.0.0.1:7892',
      includePreview: false,
    });
    assert.equal(proxyAuthStore.has(), true);
    const cleared = await notifier.saveConfig({
      enabled: false,
      chatIds: '42',
      apiBase: '',
      proxyUrl: '',
      includePreview: false,
    });
    assert.equal(cleared.proxyUrl, '');
    assert.equal(cleared.proxyAuthSet, false);
    assert.equal(settings.telegramProxyUrl, '');
    assert.equal(proxyAuthStore.has(), false);
  } finally {
    notifier.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy plaintext Telegram proxy settings migrate in-process to endpoint + encrypted auth', async () => {
  const dir = tempDir('campus-telegram-migration-');
  try {
    const proxyAuthStore = new TelegramProxyAuthStore(path.join(dir, 'telegram-proxy-auth.json'), fakeSafeStorage());
    const settings = {
      telegramProxyUrl: 'http://legacy-user:legacy-pass@proxy.example:8080/',
      telegramNotifyEnabled: false,
    };
    let savedText = '';
    const result = await migrateLegacyTelegramProxy({
      settings,
      proxyAuthStore,
      saveSettings: () => { savedText = JSON.stringify(settings); },
    });
    assert.equal(result.migrated, true);
    assert.equal(result.pending, false);
    assert.equal(settings.telegramProxyUrl, 'http://proxy.example:8080');
    assert.doesNotMatch(savedText, /legacy-user|legacy-pass/);
    assert.equal(proxyAuthStore.has(), true);
    assert.deepEqual(await proxyAuthStore.get(), { username: 'legacy-user', password: 'legacy-pass' });

    const pendingSettings = {
      telegramProxyUrl: 'http://legacy-user:legacy-pass@proxy.example:8080/',
      telegramNotifyEnabled: false,
    };
    const unavailable = new TelegramProxyAuthStore(path.join(dir, 'unavailable.json'), fakeSafeStorage({ available: false }));
    let saved = false;
    const pending = await migrateLegacyTelegramProxy({
      settings: pendingSettings,
      proxyAuthStore: unavailable,
      saveSettings: () => { saved = true; },
    });
    assert.equal(pending.migrated, false);
    assert.equal(pending.pending, true);
    assert.equal(saved, false);
    assert.equal(pendingSettings.telegramProxyUrl, 'http://legacy-user:legacy-pass@proxy.example:8080/');
    assert.doesNotMatch(pending.error, /legacy-user|legacy-pass/);

    const endpointOnly = { telegramProxyUrl: 'http://127.0.0.1:7890' };
    const noop = await migrateLegacyTelegramProxy({ settings: endpointOnly, proxyAuthStore, saveSettings: () => {} });
    assert.equal(noop.migrated, false);
    assert.equal(noop.pending, false);
    assert.equal(endpointOnly.telegramProxyUrl, 'http://127.0.0.1:7890');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('migration pending reports a safe endpoint, blocks silent saves and allows an explicit replacement', async () => {
  const dir = tempDir('campus-telegram-migration-pending-');
  try {
    const proxyAuthStore = new TelegramProxyAuthStore(path.join(dir, 'telegram-proxy-auth.json'), fakeSafeStorage());
    const settings = {
      telegramNotifyEnabled: false,
      telegramChatIds: '42',
      telegramProxyUrl: 'http://legacy-user:legacy-pass@proxy.example:8080',
    };
    const notifier = createTelegramNotifier({
      tokenStore: { has: () => true, get: async () => '123:Synthetic', set: async () => true },
      proxyAuthStore,
      getSettings: () => settings,
      saveSettings: () => {},
      getProxyMigrationState: () => ({ pending: true, error: '系统安全存储当前不可用' }),
      transport: async () => ({ status: 200, text: '{"ok":true}' }),
      retryDelaysMs: [],
    });
    try {
      const state = notifier.getPublicState();
      assert.equal(state.proxyUrl, 'http://proxy.example:8080');
      assert.equal(state.proxyAuthSet, false);
      assert.equal(state.proxyMigrationPending, true);
      assert.doesNotMatch(JSON.stringify(state), /legacy-user|legacy-pass/);
      await assert.rejects(
        () => notifier.saveConfig({ enabled: false, chatIds: '42' }),
        /系统安全存储当前不可用/,
      );
      const replaced = await notifier.saveConfig({
        enabled: false,
        chatIds: '42',
        proxyUrl: 'http://new-user:new-pass@127.0.0.1:7890',
      });
      assert.equal(settings.telegramProxyUrl, 'http://127.0.0.1:7890');
      assert.equal(replaced.proxyUrl, 'http://127.0.0.1:7890');
      assert.equal(proxyAuthStore.has(), true);
      assert.deepEqual(await proxyAuthStore.get(), { username: 'new-user', password: 'new-pass' });
    } finally {
      notifier.dispose();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Telegram push and new settings IPC stay off by default and trust only the settings window', () => {
  const main = read('desktop/main.mjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');

  for (const handler of [
    'settings:choose-download-dir',
    'settings:set-download-dir',
    'settings:open-download-dir',
    'settings:set-background-auto-approve',
    'settings:list-accounts',
    'settings:send-group-message',
    'telegram:get-state',
    'telegram:save',
    'telegram:test',
  ]) {
    const pattern = new RegExp(`ipcMain\\.handle\\('${handler}'[\\s\\S]{0,220}?isTrustedSettingsSender\\(event\\)`);
    assert.match(main, pattern, `${handler} must reject untrusted renderers`);
  }
  assert.match(main, /backgroundAutoApprove: raw\?\.backgroundAutoApprove === true/);
  assert.match(main, /telegramNotifyEnabled: raw\?\.telegramNotifyEnabled === true/);
  assert.match(main, /backgroundAutoApprove: false/);
  assert.match(main, /museAutoApprove: raw\?\.museAutoApprove === true/);
  assert.match(main, /new TelegramProxyAuthStore\([\s\S]*telegram-proxy-auth\.json/);
  assert.match(main, /migrateLegacyTelegramProxy\(/);
  assert.match(main, /proxyAuthStore: telegramProxyAuthStore/);
  assert.match(main, /getProxyMigrationState:/);

  assert.match(settingsHtml, /id="telegram-proxy-auth-note"/);
  assert.match(settingsJs, /proxy\.value = state\.proxyUrl \|\| ''/);
  assert.match(settingsJs, /state\?\.proxyAuthSet/);
  assert.doesNotMatch(settingsJs, /proxy\.value\s*=\s*state\.proxyAuth/);
});
