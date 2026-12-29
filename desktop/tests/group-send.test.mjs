import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dedupeGroupAccountIds,
  sendGroupMessageToAccount,
  summarizeGroupSendResults,
} from '../group-send.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function fakeWebContents({ composerReady = true } = {}) {
  const calls = { execute: 0, inserted: [], events: [] };
  return {
    calls,
    async executeJavaScript() {
      calls.execute += 1;
      return composerReady;
    },
    insertText(text) {
      calls.inserted.push(text);
    },
    sendInputEvent(event) {
      calls.events.push(event);
    },
  };
}

test('group send dedupes account ids before submitting', () => {
  assert.deepEqual(
    dedupeGroupAccountIds(['A-1', ' a-1 ', 'b-2', 'B-2', '', null, 'c-3']),
    ['a-1', 'b-2', 'c-3'],
  );
  assert.deepEqual(dedupeGroupAccountIds(null), []);
  assert.deepEqual(dedupeGroupAccountIds(['  ', '']), []);
});

test('group send summary never counts attempted or pending as sent', () => {
  const summary = summarizeGroupSendResults([
    { status: 'attempted', pending: true, ok: false },
    { status: 'pending', ok: false },
    { status: 'failed', ok: false },
    { ok: false, error: 'not_found' },
  ]);
  assert.equal(summary.confirmed, 0);
  assert.equal(summary.attempted, 2);
  assert.equal(summary.failed, 2);
  assert.equal(summary.total, 4);
  assert.equal(summary.ok, false);

  const partial = summarizeGroupSendResults([
    { status: 'confirmed', ok: true },
    { status: 'attempted', ok: false },
  ]);
  assert.equal(partial.confirmed, 1);
  assert.equal(partial.attempted, 1);
  assert.equal(partial.ok, false);

  assert.equal(summarizeGroupSendResults([{ status: 'confirmed', ok: true }]).ok, true);
  assert.equal(summarizeGroupSendResults([]).ok, false);
});

test('fake environment without delivery evidence returns attempted, not sent, and does not retry', async () => {
  const wc = fakeWebContents();
  const opened = [];
  const result = await sendGroupMessageToAccount(
    { id: 'account-a', alias: 'Synthetic A' },
    'synthetic message',
    {
      openAccountWindow: async (account, options) => {
        opened.push({ account, options });
        return { ok: true, window: { webContents: wc } };
      },
      wait: async () => {},
      now: () => 0,
      timeoutMs: 1,
      pollMs: 1,
      settleMs: 1,
    },
  );
  assert.deepEqual(opened, [{ account: { id: 'account-a', alias: 'Synthetic A' }, options: { background: true } }]);
  assert.equal(wc.calls.execute, 1);
  assert.deepEqual(wc.calls.inserted, ['synthetic message']);
  assert.deepEqual(wc.calls.events.map((event) => `${event.type}:${event.keyCode}`), ['keyDown:Enter', 'keyUp:Enter']);
  assert.equal(result.status, 'attempted');
  assert.equal(result.ok, false);
  assert.equal(result.pending, true);
  assert.equal(result.confirmed, false);
  assert.equal(result.error, 'confirmation_unavailable');

  const summary = summarizeGroupSendResults([{ id: 'account-a', ...result }]);
  assert.equal(summary.confirmed, 0);
  assert.equal(summary.attempted, 1);
  assert.equal(summary.failed, 0);
  assert.equal(summary.ok, false);
  // A single attempt only: no automatic retry after an uncertain receipt.
  assert.equal(wc.calls.inserted.length, 1);
  assert.equal(wc.calls.events.length, 2);
});

test('group send reports failed when the composer or window is unavailable', async () => {
  const noComposer = fakeWebContents({ composerReady: false });
  let tick = 0;
  const missing = await sendGroupMessageToAccount({ id: 'account-a' }, 'hello', {
    openAccountWindow: async () => ({ ok: true, window: { webContents: noComposer } }),
    wait: async () => {},
    now: () => {
      tick += 1;
      return tick <= 2 ? 0 : 2;
    },
    timeoutMs: 1,
    pollMs: 1,
  });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.ok, false);
  assert.equal(missing.error, 'composer_not_found');
  assert.equal(noComposer.calls.inserted.length, 0);

  const noWindow = await sendGroupMessageToAccount({ id: 'account-a' }, 'hello', {
    openAccountWindow: async () => ({ ok: false, error: 'open_failed' }),
  });
  assert.equal(noWindow.status, 'failed');
  assert.equal(noWindow.error, 'open_failed');

  const broken = fakeWebContents();
  broken.insertText = () => { throw new Error('synthetic insert failure'); };
  const failedInsert = await sendGroupMessageToAccount({ id: 'account-a' }, 'hello', {
    openAccountWindow: async () => ({ ok: true, window: { webContents: broken } }),
    wait: async () => {},
    now: () => 0,
    timeoutMs: 1,
    pollMs: 1,
    settleMs: 1,
  });
  assert.equal(failedInsert.status, 'failed');
  assert.equal(failedInsert.ok, false);
});

test('confirmed is used only when explicit correlatable evidence is returned', async () => {
  const wc = fakeWebContents();
  const confirmed = await sendGroupMessageToAccount({ id: 'account-a' }, 'hello', {
    openAccountWindow: async () => ({ ok: true, window: { webContents: wc } }),
    confirmDelivery: async () => true,
    wait: async () => {},
    now: () => 0,
    timeoutMs: 1,
    pollMs: 1,
    settleMs: 1,
  });
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.confirmed, true);

  const wc2 = fakeWebContents();
  const uncertain = await sendGroupMessageToAccount({ id: 'account-a' }, 'hello', {
    openAccountWindow: async () => ({ ok: true, window: { webContents: wc2 } }),
    confirmDelivery: async () => false,
    wait: async () => {},
    now: () => 0,
    timeoutMs: 1,
    pollMs: 1,
    settleMs: 1,
  });
  assert.equal(uncertain.status, 'attempted');
  assert.equal(uncertain.ok, false);

  const wc3 = fakeWebContents();
  const failedEvidence = await sendGroupMessageToAccount({ id: 'account-a' }, 'hello', {
    openAccountWindow: async () => ({ ok: true, window: { webContents: wc3 } }),
    confirmDelivery: async () => { throw new Error('synthetic probe failure'); },
    wait: async () => {},
    now: () => 0,
    timeoutMs: 1,
    pollMs: 1,
    settleMs: 1,
  });
  assert.equal(failedEvidence.status, 'attempted');
  assert.equal(failedEvidence.ok, false);
});

test('main and settings copy wire the attempted/pending accounting honestly', () => {
  const main = read('desktop/main.mjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');
  const groupSend = read('desktop/group-send.mjs');

  assert.match(main, /dedupeGroupAccountIds\(payload\?\.accountIds\)/);
  assert.match(main, /summarizeGroupSendResults\(results\)/);
  assert.match(main, /sendGroupMessageToAccount\(account, text, \{ openAccountWindow \}\)/);
  assert.match(groupSend, /status: 'attempted'/);
  assert.match(groupSend, /confirmation_unavailable/);
  assert.match(settingsHtml, /id="group-status"/);
  assert.match(settingsHtml, /已尝试待确认/);
  assert.match(settingsJs, /attempted awaiting confirmation/);
  assert.match(settingsJs, /已确认 \$\{summary\.confirmed\} 个，已尝试待确认 \$\{summary\.attempted\} 个/);
  assert.doesNotMatch(settingsJs, /已发送到 \$\{okCount\}/);
  assert.doesNotMatch(settingsJs, /Sent to \$\{okCount\}/);
});
