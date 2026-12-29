// Shared UI shell tests (classic script used by the campus sub-pages).
//   node campus/frontend/test/ui-shell.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');
const shellSource = fs.readFileSync(path.join(frontendDir, 'ui-shell.js'), 'utf8');

function makeElement(tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [],
    attributes: {},
    dataset: {},
    style: {},
    textContent: '',
    className: '',
    id: '',
    classList: {
      _set: new Set(),
      add(...names) { names.forEach((n) => this._set.add(n)); },
      contains(name) { return this._set.has(name); },
    },
    setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'id') this.id = String(value); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name); },
    appendChild(child) { this.children.push(child); child.parent = this; return child; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return el;
}

function runShell({ search = '', desktopPrefs = null, stored = null, withHost = false, staticEls = [], attrEls = [] } = {}) {
  const root = makeElement('html');
  const head = makeElement('head');
  const body = makeElement('body');
  const host = makeElement('div');
  if (withHost) host.attributes['data-ui-prefs'] = '';
  const document = {
    readyState: 'complete',
    documentElement: root,
    head,
    body,
    title: 'Original title',
    listeners: {},
    createElement: (tag) => makeElement(tag),
    getElementById: () => null,
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    querySelectorAll(selector) {
      if (selector === '[data-ui-prefs]') return withHost ? [host] : [];
      if (selector === '[data-campus-lang-toggle]') {
        return [...(withHost ? host.children : body.children), ...body.children]
          .filter((c) => c.hasAttribute && c.hasAttribute('data-campus-lang-toggle'));
      }
      if (selector === '[data-campus-theme-toggle]') {
        return [...(withHost ? host.children : body.children), ...body.children]
          .filter((c) => c.hasAttribute && c.hasAttribute('data-campus-theme-toggle'));
      }
      if (selector === '[data-i18n]') return staticEls;
      if (selector === '[data-i18n-attr]') return attrEls;
      return [];
    },
  };
  const storage = new Map();
  if (stored) storage.set('campus-ui-prefs', JSON.stringify(stored));
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storage.set(k, String(v)); },
  };
  const calls = { reload: 0, setUiPrefs: [] };
  const window = desktopPrefs ? {
    campusDesktop: {
      isDesktop: true,
      uiPrefs: desktopPrefs,
      setUiPrefs: async (patch) => { calls.setUiPrefs.push(patch); return { ok: true }; },
      onUiPrefsChanged: () => () => {},
    },
  } : {};
  const location = { search, reload() { calls.reload += 1; } };
  const context = {
    window, document, localStorage, location, URLSearchParams,
    console,
    setTimeout,
  };
  vm.runInNewContext(shellSource, context);
  return { window, document, root, head, body, host, localStorage, calls, CampusUi: window.CampusUi };
}

test('ui-shell sets root lang/theme from URL, desktop prefs or localStorage', () => {
  assert.equal(runShell().root.lang, 'zh-CN');
  assert.equal(runShell().root.dataset.theme, 'dark');
  const fromStored = runShell({ stored: { language: 'en', theme: 'light' } });
  assert.equal(fromStored.root.lang, 'en');
  assert.equal(fromStored.root.dataset.theme, 'light');
  assert.equal(fromStored.root.style.colorScheme, 'light');
  const fromDesktop = runShell({ desktopPrefs: { language: 'en', theme: 'light' }, stored: { language: 'zh-CN', theme: 'dark' } });
  assert.equal(fromDesktop.root.lang, 'en');
  assert.equal(fromDesktop.root.dataset.theme, 'light');
  const desktopWins = runShell({ search: '?lang=zh-CN&theme=dark', desktopPrefs: { language: 'en', theme: 'light' } });
  assert.equal(desktopWins.root.lang, 'en');
  assert.equal(desktopWins.root.dataset.theme, 'light');
  const fromUrl = runShell({ search: '?lang=zh-CN&theme=dark', stored: { language: 'en', theme: 'light' } });
  assert.equal(fromUrl.root.lang, 'zh-CN');
  assert.equal(fromUrl.root.dataset.theme, 'dark');
});

test('ui-shell translates static copy and exposes t()', () => {
  const titleEl = makeElement('h1');
  titleEl.setAttribute('data-i18n', 'heading');
  titleEl.textContent = '原始标题';
  const attrEl = makeElement('input');
  attrEl.setAttribute('data-i18n-attr', 'placeholder=ph;aria-label=aria');
  const ctx = runShell({
    stored: { language: 'en', theme: 'dark' },
    staticEls: [titleEl],
    attrEls: [attrEl],
  });
  assert.equal(ctx.CampusUi.isEnglish, true);
  assert.equal(ctx.CampusUi.t('中文', 'English'), 'English');
  ctx.CampusUi.applyStaticI18n({ title: 'English title', heading: 'Heading', ph: 'Placeholder', aria: 'Aria' });
  assert.equal(ctx.document.title, 'English title');
  assert.equal(titleEl.textContent, 'Heading');
  assert.equal(attrEl.getAttribute('placeholder'), 'Placeholder');
  assert.equal(attrEl.getAttribute('aria-label'), 'Aria');
});

test('ui-shell mounts toggles into a host or as a floating group', () => {
  const hosted = runShell({ withHost: true });
  assert.equal(hosted.host.children.length, 2);
  const labels = hosted.host.children.map((c) => c.textContent);
  assert.deepEqual(labels, ['EN', '☀ 日间']);
  const floating = runShell({ withHost: false });
  const group = floating.body.children.find((c) => c.className === 'campus-ui-floating');
  assert.ok(group, 'floating group should be appended when no host exists');
  assert.equal(group.children.length, 2);
  assert.ok(floating.head.children.some((c) => c.tagName === 'STYLE'), 'toggle style should be injected');
});

test('ui-shell theme and language changes persist and reload', () => {
  const ctx = runShell({ stored: { language: 'zh-CN', theme: 'dark' } });
  ctx.CampusUi.setTheme('light');
  assert.equal(ctx.root.dataset.theme, 'light');
  assert.equal(JSON.parse(ctx.localStorage.getItem('campus-ui-prefs')).theme, 'light');
  ctx.CampusUi.setLanguage('en');
  assert.equal(JSON.parse(ctx.localStorage.getItem('campus-ui-prefs')).language, 'en');
  assert.equal(ctx.calls.reload, 1);
  assert.equal(ctx.CampusUi.language, 'en');
});

test('ui-shell forwards preference changes to the desktop preload', () => {
  const ctx = runShell({ desktopPrefs: { language: 'zh-CN', theme: 'dark' } });
  ctx.CampusUi.toggleTheme();
  assert.equal(ctx.calls.setUiPrefs.length, 1);
  assert.equal(JSON.stringify(ctx.calls.setUiPrefs[0]), JSON.stringify({ language: 'zh-CN', theme: 'light' }));
  ctx.CampusUi.toggleLanguage();
  assert.equal(ctx.calls.setUiPrefs.length, 2);
  assert.equal(JSON.stringify(ctx.calls.setUiPrefs[1]), JSON.stringify({ language: 'en', theme: 'light' }));
  assert.equal(ctx.calls.reload, 1);
});
