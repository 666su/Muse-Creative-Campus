// Coverage contract: every product campus page ships the shared language +
// theme controls, and every theme override stylesheet is theme-scoped.
//   node campus/frontend/test/ui-coverage.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');
const projectRoot = path.resolve(frontendDir, '..', '..');

const pages = [
  'org-preview.html',
  'campus-meeting-room.html',
  'campus-account-station.html',
  'campus-prompts.html',
  'office3d.html',
  'index.html',
];

test('every secondary page loads the shared UI boot + shell and has a toggle host', () => {
  for (const name of pages) {
    const html = fs.readFileSync(path.join(frontendDir, name), 'utf8');
    assert.match(html, /<script src="\/ui-boot\.js"><\/script>/, `${name} should load /ui-boot.js`);
    assert.match(html, /<script src="\/ui-shell\.js"><\/script>/, `${name} should load /ui-shell.js`);
    assert.match(html, /data-ui-prefs/, `${name} should carry a data-ui-prefs toggle host`);
    const bootIndex = html.indexOf('/ui-boot.js');
    const shellIndex = html.indexOf('/ui-shell.js');
    assert.ok(bootIndex >= 0 && shellIndex > bootIndex, `${name} should load ui-boot before ui-shell`);
  }
});

test('overview and desktop pages keep their toggles and shared helpers', () => {
  const overview = fs.readFileSync(path.join(frontendDir, 'campus-overview.html'), 'utf8');
  assert.match(overview, /id="ov-lang-toggle"/);
  assert.match(overview, /id="ov-theme-toggle"/);
  assert.match(overview, /href="\/campus-overview-light\.css"/);
  const settings = fs.readFileSync(path.join(projectRoot, 'desktop', 'settings.html'), 'utf8');
  const accounts = fs.readFileSync(path.join(projectRoot, 'desktop', 'accounts.html'), 'utf8');
  assert.match(settings, /data-ui-lang-toggle/);
  assert.match(settings, /data-ui-theme-toggle/);
  assert.match(accounts, /data-ui-lang-toggle/);
  assert.match(accounts, /data-ui-theme-toggle/);
  const connect = fs.readFileSync(path.join(projectRoot, 'desktop', 'connect.html'), 'utf8');
  assert.match(connect, /campus-ui-prefs/);
  assert.match(connect, /data-theme="light"/);
});

test('theme override stylesheets exist and scope their rules to a theme attribute', () => {
  const lightFiles = [
    'campus-overview-light.css',
    'org-preview-light.css',
    'campus-meeting-room-light.css',
    'campus-account-station-light.css',
    'campus-prompts-light.css',
  ];
  for (const file of lightFiles) {
    const css = fs.readFileSync(path.join(frontendDir, file), 'utf8');
    assert.match(css, /html\[data-theme="light"\]/, `${file} should target the light theme`);
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    // Every selector block that is not an @-rule should start with the theme scope.
    const selectorBlocks = [...stripped.matchAll(/(^|\})\s*([^{}@]+)\{/g)].map((m) => m[2].trim());
    assert.ok(selectorBlocks.length > 5, `${file} should contain theme override rules`);
    for (const selector of selectorBlocks) {
      const first = selector.split(',')[0].trim();
      assert.ok(first.startsWith('html[data-theme="light"]'), `${file} has an unscoped selector: ${selector.slice(0, 80)}`);
    }
  }
  const studio = fs.readFileSync(path.join(frontendDir, 'studio-theme.css'), 'utf8');
  assert.match(studio, /html\[data-theme="dark"\]/);
  const studioHtml = fs.readFileSync(path.join(frontendDir, 'office3d.html'), 'utf8');
  assert.match(studioHtml, /studio-theme\.css/);
  const indexHtml = fs.readFileSync(path.join(frontendDir, 'index.html'), 'utf8');
  assert.match(indexHtml, /studio-theme\.css/);
});
