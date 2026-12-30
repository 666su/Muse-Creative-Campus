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

  // Cloud preload: scan approvals + dashed-border choice groups, report a
  // sequenced fresh snapshot plus explicit completion evidence, expose choose bridge.
  assert.match(preloadCloud, /PAGE_SCAN_ENABLED = \/\(\^\|\\\.\)muse\\\.ai\$\/i\.test/);
  assert.match(preloadCloud, /ipcRenderer\.send\('muse:prompts-state', snapshot\)/);
  assert.match(preloadCloud, /pageId: PAGE_ID/);
  assert.match(preloadCloud, /seq: scanSeq/);
  assert.match(preloadCloud, /capturedAt/);
  assert.match(preloadCloud, /confirmations: result\.confirmations/);
  assert.match(preloadCloud, /pageActive: false/);
  assert.match(preloadCloud, /style\.borderTopStyle/);
  assert.match(preloadCloud, /value === 'dashed'/);
  assert.match(preloadCloud, /isRendered/);
  assert.match(preloadCloud, /data-answer-state/);
  assert.match(preloadCloud, /completionStateOf/);
  assert.match(preloadCloud, /promptItemIdentity/);
  assert.match(preloadCloud, /domPromptTokens/);
  assert.doesNotMatch(preloadCloud, /sourceItemKey/);
  assert.doesNotMatch(preloadCloud, /data-message-id|data-turn-id/);
  assert.match(preloadCloud, /isSinglePromptScope/);
  assert.match(preloadCloud, /containerHasTerminalState/);
  assert.match(preloadCloud, /aria-pressed/);
  assert.match(preloadCloud, /group\.every\(\(item\) => !isActiveClickable\(item\.el\)\)/);
  assert.match(preloadCloud, /els: group\.map\(\(item\) => \(item\.active \? item\.el : null\)\)/);
  assert.match(preloadCloud, /available: item\.active/);
  assert.doesNotMatch(preloadCloud, /findNativeCancel|NATIVE_CANCEL_LABEL_RE|nativeCancelLabel|data-mcc-cancel-prompt/);
  assert.match(preloadCloud, /type: 'approval'/);
  assert.match(preloadCloud, /type: 'choice'/);
  assert.match(preloadCloud, /contextBridge\.exposeInMainWorld\('__museCampusPromptBridge'/);
  assert.match(preloadCloud, /choose: \(promptId, optionIndex, expectedLabel\) => choosePrompt\(promptId, optionIndex, expectedLabel\)/);
  assert.doesNotMatch(preloadCloud, /cancel: \(promptId\)|function cancelPrompt/);
  assert.match(preloadCloud, /rescan: \(\) => scanAndReport\(true\)/);
  assert.match(preloadCloud, /fresh = collectPrompts\(\)/);
  assert.match(preloadCloud, /pendingConfirmation: true/);
  assert.match(preloadCloud, /observedSeq: scanSeq/);
  assert.match(preloadCloud, /targetLabel !== optionLabel/);
  assert.match(preloadCloud, /pointerEvents !== 'none'/);
  assert.match(preloadCloud, /target\.click\(\)/);
  assert.match(preloadCloud, /window\.addEventListener\('pagehide'/);

  // Main process: central store rejects stale/out-of-order snapshots, keeps
  // failed attempts locked, and requires explicit page evidence to retire them.
  assert.match(main, /createPromptCenter/);
  assert.match(main, /const promptCenter = createPromptCenter\(\)/);
  assert.match(main, /ipcMain\.on\('muse:prompts-state'/);
  assert.match(main, /promptCenter\.acceptSnapshot\(\{ accountId, senderId: event\.sender\.id, payload \}\)/);
  assert.match(main, /ipcMain\.handle\('prompts:list'/);
  assert.match(main, /ipcMain\.handle\('prompts:list-dismissed'/);
  assert.match(main, /ipcMain\.handle\('prompts:choose'/);
  assert.match(main, /ipcMain\.handle\('prompts:dismiss'/);
  assert.match(main, /ipcMain\.handle\('prompts:restore'/);
  assert.match(main, /ipcMain\.handle\('prompts:refresh'/);
  assert.match(main, /ipcMain\.handle\('prompts:focus'/);
  assert.match(main, /window\.__museCampusPromptBridge/);
  assert.match(main, /promptCenter\.beginChoose/);
  assert.match(main, /webContentsAccount\.get\(senderId\) !== accountId/);
  assert.match(main, /bridge\.choose\(\$\{JSON\.stringify\(promptId\)\}, \$\{optionIndex\}, \$\{JSON\.stringify\(currentLabel\)\}\)/);
  assert.match(main, /promptCenter\.markChooseClicked/);
  assert.match(main, /promptCenter\.markChooseUncertain/);
  assert.match(main, /promptCenter\.dismissLocally/);
  assert.match(main, /promptCenter\.restoreLocally/);
  assert.match(main, /isTrustedCampusSender\(event\) \? buildDismissedPromptList\(\)/);
  assert.match(main, /isTrustedCampusSender\(event\) \? dismissPendingPromptLocally\(payload\)/);
  assert.match(main, /isTrustedCampusSender\(event\) \? restorePendingPromptLocally\(payload\)/);
  assert.match(main, /isTrustedCampusSender\(event\) \? refreshPendingPromptsFromPages\(\)/);
  assert.doesNotMatch(main, /prompts:cancel-native|cancelPendingPrompt|beginCancel/);
  assert.match(main, /Never report "completed" from the bridge's click acknowledgement/);
  assert.match(main, /refreshPendingPromptsFromPages/);
  assert.match(main, /bridge\.rescan\(\)/);
  assert.match(main, /promptCenter\.detachAccount\(accountId, 'window_closed'\)/);
  assert.match(main, /trackCloudWebContents\(win\.webContents, account\.id\)/);
  assert.match(main, /trackCloudWebContents\(child\.webContents, account\.id\)/);
  assert.match(main, /webContents\.send\('prompts:changed', list\)/);
  assert.match(main, /clearAccountPrompts\(account\.id\)/);

  // Campus preload bridge.
  assert.match(preloadCampus, /listPrompts: \(\) => ipcRenderer\.invoke\('prompts:list'\)/);
  assert.match(preloadCampus, /listDismissedPrompts: \(\) => ipcRenderer\.invoke\('prompts:list-dismissed'\)/);
  assert.match(preloadCampus, /refreshPrompts: \(\) => ipcRenderer\.invoke\('prompts:refresh'\)/);
  assert.match(preloadCampus, /choosePrompt: \(payload\) => ipcRenderer\.invoke\('prompts:choose', payload\)/);
  assert.match(preloadCampus, /dismissPromptLocal: \(payload\) => ipcRenderer\.invoke\('prompts:dismiss', payload\)/);
  assert.match(preloadCampus, /restorePromptLocal: \(payload\) => ipcRenderer\.invoke\('prompts:restore', payload\)/);
  assert.doesNotMatch(preloadCampus, /cancelNativePrompt|prompts:cancel-native/);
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
  assert.match(pageJs, /desktop\.refreshPrompts\(\)/);
  assert.match(pageJs, /选择已送出，还未确认/);
  assert.match(pageJs, /confirmationState === 'unconfirmed'/);
  assert.match(pageJs, /dismiss-btn/);
  assert.match(pageJs, /restore-btn/);
  assert.match(pageJs, /仅从园区待处理列表收起，Muse 仍在等待/);
  assert.match(pageJs, /Hidden from the local pending list/);
  assert.match(pageJs, /不能用本机收起掩盖或撤回/);
  assert.match(pageJs, /页面暂不可用/);
  assert.match(pageJs, /approval/);
  assert.match(pageJs, /没有可观测的成功证据/);
  assert.match(pageJs, /超时后仍未获得确认/);
  assert.doesNotMatch(pageJs, /cancel-native-btn|cancelNativePrompt|取消已送出/);
  assert.match(pageJs, /desktop\.focusPromptAccount/);
});
