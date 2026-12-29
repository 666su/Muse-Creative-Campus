import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('background auto-approval is opt-in, requires both switches and uses hidden background windows', () => {
  const main = read('desktop/main.mjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');
  const preloadSettings = read('desktop/preload-settings.cjs');

  assert.match(main, /backgroundAutoApprove: raw\?\.backgroundAutoApprove === true/);
  assert.match(main, /backgroundAutoApprove: false/);
  assert.match(main, /if \(appSettings\.museAutoApprove !== true \|\| appSettings\.backgroundAutoApprove !== true\) return;/);
  assert.match(main, /if \(appSettings\.museAutoApprove && appSettings\.backgroundAutoApprove\) scheduleBackgroundAutoApprove\(/);
  assert.match(main, /openAccountWindow\(account, \{ background: true \}\)/);
  assert.match(main, /show: !background/);
  assert.match(main, /skipTaskbar: background/);
  assert.match(main, /backgroundThrottling: false/);
  assert.match(main, /background \? \{ taskApproval: false, background: true \} : \{\}/);
  assert.match(main, /--muse-background-auto-approve=1/);
  assert.match(main, /function popupPreloadArgs\(preloadArgs\)/);
  assert.match(main, /function broadcastBackgroundAutoApproveSetting\(\)/);
  assert.match(main, /function stopBackgroundAutoApproveWindows\(\)/);
  assert.match(settingsHtml, /id="background-auto-approve-toggle" type="checkbox"/);
  assert.match(settingsHtml, /公开视频\/ZIP 交付/);
  assert.match(settingsHtml, /48 小时/);
  assert.match(settingsJs, /can approve qualifying public video\/ZIP deliveries/);
  assert.match(settingsJs, /api\.setBackgroundAutoApprove\(next\)/);
  assert.match(preloadSettings, /setBackgroundAutoApprove: \(enabled\) => ipcRenderer\.invoke\('settings:set-background-auto-approve', enabled\)/);
});

test('account downloads use the unified directory, unique names and content checks', () => {
  const main = read('desktop/main.mjs');
  const downloadSave = read('desktop/download-save.mjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');
  const preloadSettings = read('desktop/preload-settings.cjs');
  const downloadPaths = read('desktop/download-paths.mjs');

  assert.match(main, /function resolvedDownloadDir\(\)/);
  assert.match(main, /return configured \|\| app\.getPath\('downloads'\)/);
  assert.match(main, /function registerDownloadHandler\(ses\)/);
  assert.match(downloadSave, /ses\.on\('will-download'/);
  assert.match(main, /registerDownloadHandler\(ses\)/);
  assert.match(main, /attachDownloadHandler\(ses, \{/);
  assert.match(downloadSave, /item\.setSavePath\(partPath\)/);
  assert.match(downloadSave, /const clean = raw\.replace\(\/\[/);
  assert.match(downloadSave, /slice\(0, 180\) \|\| 'download'/);
  assert.match(downloadSave, /reservations\.choose\(dir, clean\)/);
  assert.match(downloadSave, /reservations\.release/);
  assert.match(downloadPaths, /existsSync\(savePath\) \|\| reserved\.has\(keyFor\(savePath\)\)/);
  assert.match(downloadPaths, /platform === 'win32' \? resolved\.toLowerCase\(\) : resolved/);
  assert.match(downloadSave, /item\.getTotalBytes\(\)/);
  assert.match(downloadSave, /type === 'ftyp'/);
  assert.match(downloadSave, /head\[0\] === 0x50 && head\[1\] === 0x4b/);
  assert.match(settingsHtml, /id="download-dir"/);
  assert.match(settingsHtml, /id="choose-download-dir"/);
  assert.match(settingsHtml, /id="open-download-dir"/);
  assert.match(settingsJs, /api\.chooseDownloadDir\(\)/);
  assert.match(settingsJs, /api\.openDownloadDir\(\)/);
  assert.match(preloadSettings, /chooseDownloadDir: \(\) => ipcRenderer\.invoke\('settings:choose-download-dir'\)/);
  assert.match(preloadSettings, /openDownloadDir: \(\) => ipcRenderer\.invoke\('settings:open-download-dir'\)/);
});

test('group-send picker stays searchable and compact with multi-select', () => {
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');
  const preloadSettings = read('desktop/preload-settings.cjs');

  assert.match(settingsHtml, /id="group-search"/);
  assert.match(settingsHtml, /id="group-accounts" class="group-grid"/);
  assert.match(settingsHtml, /grid-template-columns: repeat\(auto-fill, minmax\(170px, 1fr\)\)/);
  assert.match(settingsHtml, /max-height: 224px/);
  assert.match(settingsHtml, /id="group-select-visible"/);
  assert.match(settingsHtml, /id="group-clear"/);
  assert.match(settingsJs, /function filteredGroupAccounts\(\)/);
  assert.match(settingsJs, /account\.alias \|\| ''\)\.toLowerCase\(\)\.includes\(query\)/);
  assert.match(settingsJs, /for \(const account of filteredGroupAccounts\(\)\) groupSelected\.add\(account\.id\)/);
  assert.match(preloadSettings, /listAccounts: \(\) => ipcRenderer\.invoke\('settings:list-accounts'\)/);
  assert.match(preloadSettings, /sendGroupMessage: \(payload\) => ipcRenderer\.invoke\('settings:send-group-message', payload\)/);
});

test('Telegram push is default-off and its settings UI exposes the safe proxy marker', () => {
  const main = read('desktop/main.mjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');

  assert.match(main, /telegramNotifyEnabled: raw\?\.telegramNotifyEnabled === true/);
  assert.match(settingsHtml, /id="telegram-enabled" type="checkbox"/);
  assert.match(settingsHtml, /id="telegram-proxy-auth-note"/);
  assert.match(settingsJs, /state\?\.proxyAuthSet/);
  assert.match(settingsJs, /telegramProxyDirty/);
  assert.match(settingsJs, /if \(telegramProxyDirty\) draft\.proxyUrl =/);
});
