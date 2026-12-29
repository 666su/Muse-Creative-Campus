import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('pending Muse prompts (choices/approvals) are reported, listed, and choices are sent back to the page', () => {
  const main = read('desktop/main.mjs');
  const preloadCloud = read('desktop/preload-cloud.cjs');
  const preloadCampus = read('desktop/preload-campus.cjs');
  const overviewHtml = read('campus/frontend/campus-overview.html');
  const overviewJs = read('campus/frontend/campus-overview.js');
  const pageHtml = read('campus/frontend/campus-prompts.html');
  const pageJs = read('campus/frontend/campus-prompts.js');

  // Cloud preload: scan approvals + dashed-border choice groups, report state, expose choose bridge.
  assert.match(preloadCloud, /PAGE_SCAN_ENABLED = \/\(\^\|\\\.\)muse\\\.ai\$\/i\.test/);
  assert.match(preloadCloud, /ipcRenderer\.send\('muse:prompts-state', \{ prompts: result\.prompts \}\)/);
  assert.match(preloadCloud, /style\.borderTopStyle/);
  assert.match(preloadCloud, /value === 'dashed'/);
  assert.match(preloadCloud, /type: 'approval'/);
  assert.match(preloadCloud, /type: 'choice'/);
  assert.match(preloadCloud, /contextBridge\.exposeInMainWorld\('__museCampusPromptBridge'/);
  assert.match(preloadCloud, /choose: \(promptId, optionIndex, expectedLabel\) => choosePrompt\(promptId, optionIndex, expectedLabel\)/);
  assert.match(preloadCloud, /fresh = collectPrompts\(\)/);
  assert.match(preloadCloud, /pendingConfirmation: true/);
  assert.match(preloadCloud, /targetLabel !== optionLabel/);
  assert.match(preloadCloud, /pointerEvents !== 'none'/);
  assert.match(preloadCloud, /target\.click\(\)/);
  assert.match(preloadCloud, /window\.addEventListener\('pagehide'/);

  // Main process: track cloud webContents, normalize prompts, broadcast, choose/focus IPC.
  assert.match(main, /const pendingPromptsByAccount = new Map\(\)/);
  assert.match(main, /ipcMain\.on\('muse:prompts-state'/);
  assert.match(main, /ipcMain\.handle\('prompts:list'/);
  assert.match(main, /ipcMain\.handle\('prompts:choose'/);
  assert.match(main, /ipcMain\.handle\('prompts:focus'/);
  assert.match(main, /window\.__museCampusPromptBridge/);
  assert.match(main, /webContents\.fromId\(entry\.senderId\)/);
  assert.match(main, /webContentsAccount\.get\(senderId\) !== accountId/);
  assert.match(main, /bridge\.choose\(\$\{JSON\.stringify\(promptId\)\}, \$\{optionIndex\}, \$\{JSON\.stringify\(currentLabel\)\}\)/);
  assert.match(main, /optionLabel/);
  assert.match(main, /Never report "completed" from the bridge's click acknowledgement/);
  assert.match(main, /trackCloudWebContents\(win\.webContents, account\.id\)/);
  assert.match(main, /trackCloudWebContents\(child\.webContents, account\.id\)/);
  assert.match(main, /webContents\.send\('prompts:changed', list\)/);
  assert.match(main, /clearAccountPrompts\(account\.id\)/);

  // Campus preload bridge.
  assert.match(preloadCampus, /listPrompts: \(\) => ipcRenderer\.invoke\('prompts:list'\)/);
  assert.match(preloadCampus, /choosePrompt: \(payload\) => ipcRenderer\.invoke\('prompts:choose', payload\)/);
  assert.match(preloadCampus, /focusPromptAccount: \(accountId\) => ipcRenderer\.invoke\('prompts:focus', accountId\)/);
  assert.match(preloadCampus, /ipcRenderer\.on\('prompts:changed'/);

  // Overview: header link/badge + banner; dedicated page files wired.
  assert.match(overviewHtml, /id="ov-prompts-link"[^>]*href="\/campus-prompts\.html"/);
  assert.match(overviewHtml, /id="ov-prompt-banner"/);
  assert.match(overviewJs, /updatePendingPromptBanner/);
  assert.match(overviewJs, /desktop\.onPromptsChanged/);
  assert.match(overviewJs, /campus-prompts\.html/);
  assert.match(pageHtml, /campus-prompts\.js/);
  assert.match(pageJs, /desktop\.choosePrompt\(\{ accountId, promptId, optionIndex \}\)/);
  assert.match(pageJs, /desktop\.listPrompts\(\)/);
  assert.match(pageJs, /desktop\.focusPromptAccount/);
});
