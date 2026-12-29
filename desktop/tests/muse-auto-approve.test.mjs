import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('Muse page auto-approve is wired as an opt-in setting (off by default) and only clicks allow buttons', () => {
  const main = read('desktop/main.mjs');
  const preloadCloud = read('desktop/preload-cloud.cjs');
  const settingsHtml = read('desktop/settings.html');
  const settingsJs = read('desktop/settings.js');
  const preloadSettings = read('desktop/preload-settings.cjs');

  // Main process: persisted per-user setting + IPC + broadcast + preload arg.
assert.match(main, /let appSettings = \{ museAutoApprove: false,[^}]*language: UI_DEFAULTS\.language, theme: UI_DEFAULTS\.theme \}/);
  assert.match(main, /desktop-settings\.json/);
  assert.match(main, /--muse-auto-approve=\$\{appSettings\.museAutoApprove === true \? '1' : '0'\}/);
  assert.match(main, /ipcMain\.handle\('settings:set-auto-approve'/);
  assert.match(main, /webContents\.send\('muse:auto-approve', appSettings\.museAutoApprove === true\)/);
  assert.match(main, /museAutoApprove: appSettings\.museAutoApprove === true/);
  assert.match(main, /popupWebPreferences\(partition, preloadArgs\)/);
  const settingsWindow = main.slice(main.indexOf('function openSettingsWindow'), main.indexOf('function settingsInfo'));
  assert.match(settingsWindow, /preload-settings\.cjs/);
  assert.match(settingsWindow, /loadFile\(path\.join\(__dirname, 'settings\.html'\)\)/);

  // Preload: opt-in flag, IPC toggle, allow-only matching (deny/cancel never matched), click only visible buttons.
  assert.match(preloadCloud, /--muse-auto-approve=/);
  assert.match(preloadCloud, /ipcRenderer\.on\('muse:auto-approve'/);
  assert.match(preloadCloud, /\^allow once\$/i);
  assert.match(preloadCloud, /\^allow\$/i);
  assert.match(preloadCloud, /\^允许\(一次\|本次\)\?\$/);
  assert.match(preloadCloud, /DENY_PATTERN = \/deny\|reject\|decline\|cancel\|never\|block\|拒绝\|取消\|不允许\|不批准\|禁止\/i/);
  assert.match(preloadCloud, /if \(text && DENY_PATTERN\.test\(text\)\) return false|if \(!text \|\| DENY_PATTERN\.test\(text\)\) return false/);
  assert.match(preloadCloud, /el\.disabled \|\| el\.getAttribute\('aria-disabled'\) === 'true'/);
  assert.match(preloadCloud, /button\.click\(\)/);
  assert.match(preloadCloud, /setInterval\(tick, 800\)/);
  assert.match(preloadCloud, /new MutationObserver\(\(\) => tick\(\)\)/);

  // Settings UI exposes the toggle and calls the IPC; default unchecked unless persisted true.
  assert.match(settingsHtml, /id="auto-approve-toggle" type="checkbox"/);
  assert.match(settingsJs, /api\.setAutoApprove\(next\)/);
  assert.match(settingsJs, /info\.museAutoApprove === true/);
  assert.match(preloadSettings, /setAutoApprove: \(enabled\) => ipcRenderer\.invoke\('settings:set-auto-approve', enabled\)/);
});
