import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLOUD_SOURCE_LABELS,
  CLOUD_STATUS,
  CLOUD_STATUS_LABELS,
  cloudAssistantView,
  cloudSourceLabel,
  cloudStatusLabel,
  normalizeCloudAssistantState,
  previewCloudText,
} from '../cloud-assistant-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('cloud assistant view distinguishes unbound, not-synced, login-required and ready', () => {
  assert.equal(cloudAssistantView({ accountLinked: false }, null).status, CLOUD_STATUS.UNBOUND);
  assert.equal(cloudAssistantView({ accountLinked: true }, null).status, CLOUD_STATUS.NOT_SYNCED);
  const login = cloudAssistantView({ accountLinked: true }, { status: 'login_required', reason: 'login_page' });
  assert.equal(login.status, CLOUD_STATUS.LOGIN_REQUIRED);
  assert.equal(login.statusLabel, CLOUD_STATUS_LABELS.login_required);
  assert.match(login.detail, /登录/);
  const ready = cloudAssistantView({ accountLinked: true }, {
    status: 'ready',
    message: { text: '第一行\n第二行 <b>纯文本</b>', source: 'cloud-assistant', syncedAt: 1700000000000, messageAt: 1699999990000 },
  });
  assert.equal(ready.status, CLOUD_STATUS.READY);
  assert.equal(ready.isMessage, true);
  assert.equal(ready.sourceLabel, CLOUD_SOURCE_LABELS['cloud-assistant']);
  assert.equal(ready.message.text.includes('<b>纯文本</b>'), true);
  assert.equal(ready.message.syncedAt, 1700000000000);
});

test('campus task receipts remain a separate, clearly labelled source', () => {
  const receipt = cloudAssistantView({ accountLinked: true }, {
    status: 'ready',
    message: { text: '任务完成回执', source: 'campus-task-receipt', syncedAt: 1700000000000 },
  });
  assert.equal(receipt.source, 'campus-task-receipt');
  assert.match(receipt.sourceLabel, /园区任务回执/);
  assert.match(receipt.sourceLabel, /非云端聊天/);
  assert.notEqual(receipt.sourceLabel, cloudSourceLabel('cloud-assistant'));
  assert.equal(cloudSourceLabel('unknown'), '未知来源（不是云端聊天）');
  assert.equal(cloudStatusLabel('login_required'), '需登录 Muse 账号');
});

test('preview text is bounded plain text and login state never turns into a fake message', () => {
  const long = '甲'.repeat(300);
  const preview = previewCloudText(long, 80);
  assert.ok(preview.length <= 80);
  assert.ok(preview.endsWith('…'));
  assert.equal(previewCloudText('  a\n\n b  '), 'a b');
  assert.equal(normalizeCloudAssistantState({ status: 'ready', message: null }).status, 'not_synced');
  assert.equal(normalizeCloudAssistantState({ status: 'login_required', message: { text: '不应显示', source: 'cloud-assistant' } }).status, 'login_required');
});

test('source files keep message text on the trusted Electron IPC path, not an HTTP endpoint', () => {
  const overview = read('campus/frontend/campus-overview.js');
  const core = read('campus/frontend/cloud-assistant-core.js');
  const html = read('campus/frontend/campus-overview.html');
  const css = read('campus/frontend/campus-overview.css');
  const preloadCampus = read('desktop/preload-campus.cjs');
  const preloadCloud = read('desktop/preload-cloud.cjs');
  const main = read('desktop/main.mjs');
  const cloudModule = read('desktop/cloud-assistant.mjs');
  const backend = read('campus/backend/src/app.js');

  assert.match(html, /id="cloud-layer"/);
  assert.match(html, /id="cloud-detail"/);
  assert.match(css, /\.cloud-bubble-text/);
  assert.match(css, /-webkit-line-clamp:\s*3/);
  assert.equal(/\.work-cloud\s*\{/.test(css), false, 'unselected workstations must not render persistent cloud icons');
  assert.match(overview, /desktop\.getCloudAssistant\(/);
  assert.match(overview, /desktop\.syncCloudAssistant\(/);
  assert.match(overview, /function drawCloudLayer\(/);
  assert.match(overview, /function cloudAssistantFor\(/);
  assert.equal(/api\/campus\/org\/[^`'"\s]*cloud-assistant/.test(overview + core + main + backend), false);
  assert.equal(/cloud-assistant/.test(backend), false, 'backend HTTP API must not expose cloud assistant messages');
  assert.match(preloadCampus, /getCloudAssistant: \(payload\) => ipcRenderer\.invoke\('campus:cloud-assistant-get', payload\)/);
  assert.match(preloadCampus, /syncCloudAssistant: \(payload\) => ipcRenderer\.invoke\('campus:cloud-assistant-sync', payload\)/);
  assert.match(preloadCampus, /onCloudAssistantChanged/);
  assert.match(cloudModule, /untrusted_caller/);
  assert.match(cloudModule, /invalid_account_uuid/);
  assert.match(cloudModule, /window_closed/);
  assert.equal(/openAccountWindow\(/.test(cloudModule), false, 'sync must not open a normal cloud window');
  assert.equal(/writeFile|appendFile|createWriteStream/.test(cloudModule), false, 'message cache is memory-only');
  assert.match(main, /registerCloudAssistantIpc/);
  assert.match(main, /--muse-account-id=\$\{accountId\}/);

  // Extract only the new read-only assistant block from the cloud preload.
  const start = preloadCloud.indexOf('// ---- read-only assistant message bridge');
  assert.ok(start > 0);
  const block = preloadCloud.slice(start);
  assert.match(block, /__museCampusAssistantBridge/);
  assert.match(block, /data-message-author-role="assistant"/);
  assert.match(block, /data-testid\*="assistant"/);
  assert.match(block, /login_required/);
  assert.equal(/\bfetch\s*\(/.test(block), false);
  assert.equal(/XMLHttpRequest/.test(block), false);
  assert.equal(/\.click\s*\(/.test(block), false);
  assert.equal(/localStorage|document\.cookie|safeStorage/.test(block), false);
  assert.equal(/timezone|setProxy/i.test(block), false);
});
