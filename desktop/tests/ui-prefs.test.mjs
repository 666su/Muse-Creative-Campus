// Desktop shell language + theme preference wiring tests.
//   node desktop/tests/ui-prefs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const read = (name) => fs.readFileSync(path.join(desktopDir, name), 'utf8');

function keysFromHtml(html) {
  const keys = new Set();
  for (const match of html.matchAll(/data-i18n="([^"]+)"/g)) keys.add(match[1]);
  for (const match of html.matchAll(/data-i18n-attr="([^"]+)"/g)) {
    for (const part of match[1].split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) keys.add(part.slice(eq + 1).trim());
    }
  }
  return keys;
}

function keysFromStaticEn(js) {
  const start = js.indexOf('const STATIC_EN = {');
  assert.ok(start >= 0, 'STATIC_EN dictionary should exist');
  const end = js.indexOf('};', start);
  assert.ok(end > start, 'STATIC_EN dictionary should end');
  const body = js.slice(start, end);
  const keys = new Set();
  for (const match of body.matchAll(/^\s{4}([a-zA-Z0-9_]+):/gm)) keys.add(match[1]);
  return keys;
}

test('main process persists and broadcasts language + theme prefs', () => {
  const main = read('main.mjs');
  assert.match(main, /const UI_DEFAULTS = Object\.freeze\(\{ language: 'zh-CN', theme: 'dark' \}\)/);
  assert.match(main, /language: normalizeUiLanguage\(raw\?\.language\)/);
  assert.match(main, /theme: normalizeUiTheme\(raw\?\.theme\)/);
  assert.match(main, /ipcMain\.on\('ui:get-prefs-sync'/);
  assert.match(main, /ipcMain\.handle\('ui:set-prefs'/);
  assert.match(main, /win\.webContents\.send\('ui:prefs-changed', prefs\)/);
  assert.match(main, /nativeTheme\.themeSource = appSettings\.theme === 'light' \? 'light' : 'dark'/);
  assert.match(main, /applyUiLanguageToNativeMenus\(\)/);
});

test('preloads expose uiPrefs before first paint and forward changes', () => {
  for (const name of ['preload-campus.cjs', 'preload-settings.cjs', 'preload-accounts.cjs']) {
    const source = read(name);
    assert.match(source, /sendSync\('ui:get-prefs-sync'\)/, `${name} reads prefs synchronously`);
    assert.match(source, /^\s*uiPrefs[,:]/m, `${name} exposes initial prefs`);
    assert.match(source, /setUiPrefs: \(patch\) => ipcRenderer\.invoke\('ui:set-prefs', patch\)/, `${name} can save prefs`);
    assert.match(source, /onUiPrefsChanged: \(callback\)/, `${name} can subscribe to changes`);
  }
});

test('settings and accounts pages translate every static key and ship toggles', () => {
  for (const [htmlName, jsName] of [['settings.html', 'settings.js'], ['accounts.html', 'accounts.js']]) {
    const html = read(htmlName);
    const js = read(jsName);
    assert.match(html, /data-ui-lang-toggle/);
    assert.match(html, /data-ui-theme-toggle/);
    assert.match(html, /<script src="ui-common\.js"><\/script>/);
    const htmlKeys = keysFromHtml(html);
    const dictKeys = keysFromStaticEn(js);
    assert.ok(htmlKeys.size > 5, `${htmlName} should carry static i18n keys`);
    for (const key of htmlKeys) {
      assert.ok(dictKeys.has(key), `${htmlName} static key "${key}" missing from STATIC_EN in ${jsName}`);
    }
  }
});

test('settings page ships language and theme segmented controls', () => {
  const html = read('settings.html');
  assert.match(html, /data-ui-set-lang="zh-CN"/);
  assert.match(html, /data-ui-set-lang="en"/);
  assert.match(html, /data-ui-set-theme="dark"/);
  assert.match(html, /data-ui-set-theme="light"/);
  assert.match(html, /html\[data-theme="light"\]/);
  assert.match(read('accounts.html'), /html\[data-theme="light"\]/);
});

test('tray controller supports localized labels', () => {
  const tray = read('tray.mjs');
  assert.match(tray, /labels = TRAY_MENU_LABELS/);
  assert.match(tray, /updateLabels\(nextLabels\)/);
});
