import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkElectronMainDependencies, copyRuntimeDependencies } from './e2e-runtime.mjs';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Electron fixture preflight refuses a candidate missing electron-updater with a clear terminal error', () => {
  const appDir = tempDir('mcc-e2e-preflight-missing-');
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
    name: 'synthetic-candidate',
    private: true,
    dependencies: { 'electron-updater': '1.0.0' },
  }));
  assert.throws(
    () => checkElectronMainDependencies(appDir),
    /missing runtime dependency electron-updater.*refusing to launch to avoid a native error dialog/,
  );
});

test('Electron fixture runtime copy brings the production dependency closure into the candidate and passes preflight', () => {
  const projectRoot = tempDir('mcc-e2e-copy-project-');
  const appDir = tempDir('mcc-e2e-copy-app-');
  fs.mkdirSync(path.join(projectRoot, 'node_modules', 'electron-updater'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'node_modules', 'semver'), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, 'package.json'), JSON.stringify({
    name: 'synthetic-project',
    private: true,
    dependencies: { 'electron-updater': '1.0.0' },
  }));
  fs.writeFileSync(path.join(projectRoot, 'node_modules', 'electron-updater', 'package.json'), JSON.stringify({
    name: 'electron-updater',
    version: '1.0.0',
    main: 'index.js',
    dependencies: { semver: '1.0.0' },
  }));
  fs.writeFileSync(path.join(projectRoot, 'node_modules', 'electron-updater', 'index.js'), "module.exports = require('semver');\n");
  fs.writeFileSync(path.join(projectRoot, 'node_modules', 'semver', 'package.json'), JSON.stringify({
    name: 'semver',
    version: '1.0.0',
    main: 'index.js',
  }));
  fs.writeFileSync(path.join(projectRoot, 'node_modules', 'semver', 'index.js'), 'module.exports = { synthetic: true };\n');
  fs.copyFileSync(path.join(projectRoot, 'package.json'), path.join(appDir, 'package.json'));
  const result = copyRuntimeDependencies({ projectRoot, appDir });
  assert.equal(result.copied.includes('electron-updater'), true);
  assert.equal(result.copied.includes('semver'), true);
  assert.ok(result.resolved['electron-updater'].startsWith(path.resolve(appDir, 'node_modules') + path.sep));
  assert.ok(fs.existsSync(path.join(appDir, 'node_modules', 'semver', 'index.js')));
  assert.doesNotThrow(() => checkElectronMainDependencies(appDir));
});

test('Electron fixture runtime copy fails clearly before launch when the project dependency is not installed', () => {
  const projectRoot = tempDir('mcc-e2e-copy-uninstalled-project-');
  const appDir = tempDir('mcc-e2e-copy-uninstalled-app-');
  fs.writeFileSync(path.join(projectRoot, 'package.json'), JSON.stringify({
    name: 'synthetic-project',
    private: true,
    dependencies: { 'electron-updater': '1.0.0' },
  }));
  fs.copyFileSync(path.join(projectRoot, 'package.json'), path.join(appDir, 'package.json'));
  assert.throws(
    () => copyRuntimeDependencies({ projectRoot, appDir }),
    /E2E runtime copy failed: project dependency electron-updater is missing.*Run npm install/,
  );
});
