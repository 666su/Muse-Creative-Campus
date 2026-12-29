// Shared language + day/night preference tests for the campus overview.
//   node campus/frontend/test/ui-prefs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  applyUiTheme,
  nextUiLanguage,
  nextUiTheme,
  normalizeUiLanguage,
  normalizeUiTheme,
  readStoredUiPrefs,
  resolveUiPrefs,
  writeStoredUiPrefs,
} from '../ui-prefs.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');

test('language and theme normalizers accept documented values only', () => {
  assert.equal(normalizeUiLanguage('en'), 'en');
  assert.equal(normalizeUiLanguage('en-US'), 'en');
  assert.equal(normalizeUiLanguage('zh'), 'zh-CN');
  assert.equal(normalizeUiLanguage('zh-CN'), 'zh-CN');
  assert.equal(normalizeUiLanguage('fr'), 'zh-CN');
  assert.equal(normalizeUiLanguage(''), 'zh-CN');
  assert.equal(normalizeUiTheme('light'), 'light');
  assert.equal(normalizeUiTheme('day'), 'light');
  assert.equal(normalizeUiTheme('dark'), 'dark');
  assert.equal(normalizeUiTheme('night'), 'dark');
  assert.equal(normalizeUiTheme('sepia'), 'dark');
  assert.equal(nextUiTheme('dark'), 'light');
  assert.equal(nextUiTheme('light'), 'dark');
  assert.equal(nextUiLanguage('zh-CN'), 'en');
  assert.equal(nextUiLanguage('en'), 'zh-CN');
});

test('prefs priority is desktop > URL > localStorage > defaults', () => {
  assert.deepEqual(resolveUiPrefs(), { language: 'zh-CN', theme: 'dark' });
  assert.deepEqual(
    resolveUiPrefs({ stored: { language: 'en', theme: 'light' } }),
    { language: 'en', theme: 'light' },
  );
  assert.deepEqual(
    resolveUiPrefs({ desktopPrefs: { language: 'zh-CN', theme: 'light' }, stored: { language: 'en', theme: 'dark' } }),
    { language: 'zh-CN', theme: 'light' },
  );
  assert.deepEqual(
    resolveUiPrefs({ search: '?lang=en&theme=light', desktopPrefs: { language: 'zh-CN', theme: 'dark' } }),
    { language: 'zh-CN', theme: 'dark' },
  );
  assert.deepEqual(
    resolveUiPrefs({ search: '?language=en&theme=dark', stored: { language: 'zh-CN', theme: 'light' } }),
    { language: 'en', theme: 'dark' },
  );
  // In a plain browser (no desktop prefs) URL parameters still win over storage.
  assert.deepEqual(
    resolveUiPrefs({ search: '?lang=en&theme=light', stored: { language: 'zh-CN', theme: 'dark' } }),
    { language: 'en', theme: 'light' },
  );
});

test('stored prefs round-trip through localStorage and stay independent', () => {
  const store = new Map();
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
  };
  assert.deepEqual(writeStoredUiPrefs({ theme: 'light' }, storage), { language: 'zh-CN', theme: 'light' });
  assert.deepEqual(readStoredUiPrefs(storage), { language: 'zh-CN', theme: 'light' });
  assert.deepEqual(writeStoredUiPrefs({ language: 'en' }, storage), { language: 'en', theme: 'light' });
  assert.deepEqual(readStoredUiPrefs(storage), { language: 'en', theme: 'light' });
  store.set('campus-ui-prefs', 'not-json');
  assert.deepEqual(readStoredUiPrefs(storage), {});
});

test('applyUiTheme marks the document root with data-theme and color-scheme', () => {
  const root = { dataset: {}, style: {} };
  const doc = { documentElement: root };
  assert.equal(applyUiTheme('light', doc), 'light');
  assert.equal(root.dataset.theme, 'light');
  assert.equal(root.style.colorScheme, 'light');
  assert.equal(applyUiTheme('dark', doc), 'dark');
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(root.style.colorScheme, 'dark');
});

test('overview HTML ships the toggles, early boot script and light stylesheet', () => {
  const html = fs.readFileSync(path.join(frontendDir, 'campus-overview.html'), 'utf8');
  assert.match(html, /id="ov-lang-toggle"/);
  assert.match(html, /id="ov-theme-toggle"/);
  assert.match(html, /<script src="\/ui-boot\.js"><\/script>/);
  assert.match(html, /href="\/campus-overview-light\.css"/);
  const css = fs.readFileSync(path.join(frontendDir, 'campus-overview-light.css'), 'utf8');
  assert.match(css, /html\[data-theme="light"\]/);
  for (const selector of ['.ov-top', '.ov-nav', '.ov-detail', '.ov-head-btn', '.ov-scene', '.ov-cloud-dialog']) {
    assert.ok(css.includes(`html[data-theme="light"] ${selector}`), `light theme should restyle ${selector}`);
  }
});

test('ui-boot applies saved or URL prefs before first paint', () => {
  const boot = fs.readFileSync(path.join(frontendDir, 'ui-boot.js'), 'utf8');
  const run = ({ search = '', desktop = null, stored = null }) => {
    const root = { lang: 'zh-CN', dataset: {}, style: {} };
    const context = {
      location: { search },
      URLSearchParams,
      localStorage: { getItem: () => (stored ? JSON.stringify(stored) : null) },
      document: { documentElement: root },
      window: desktop ? { campusDesktop: { uiPrefs: desktop } } : {},
    };
    vm.runInNewContext(boot, context);
    return root;
  };
  assert.deepEqual(
    { lang: run({}).lang, theme: run({}).dataset.theme },
    { lang: 'zh-CN', theme: 'dark' },
  );
  const fromDesktop = run({ desktop: { language: 'en', theme: 'light' }, stored: { language: 'zh-CN', theme: 'dark' } });
  assert.equal(fromDesktop.lang, 'en');
  assert.equal(fromDesktop.dataset.theme, 'light');
  assert.equal(fromDesktop.style.colorScheme, 'light');
  const desktopWins = run({ search: '?lang=zh-CN&theme=dark', desktop: { language: 'en', theme: 'light' } });
  assert.equal(desktopWins.lang, 'en');
  assert.equal(desktopWins.dataset.theme, 'light');
  const fromUrl = run({ search: '?lang=zh-CN&theme=dark', stored: { language: 'en', theme: 'light' } });
  assert.equal(fromUrl.lang, 'zh-CN');
  assert.equal(fromUrl.dataset.theme, 'dark');
  const fromStored = run({ stored: { language: 'en', theme: 'light' } });
  assert.equal(fromStored.lang, 'en');
  assert.equal(fromStored.dataset.theme, 'light');
});
