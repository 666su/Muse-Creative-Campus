// Verify that an electron-builder output directory contains the Muse-specific
// Windows update channel (campus-win.yml) and a matching NSIS installer.
//
// Usage: node scripts/verify-desktop-update-artifacts.mjs [output-dir]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  UPDATE_CHANNEL,
  UPDATE_FEED_URL,
  UPDATE_MANIFEST_FILE,
  expectedUpdateArtifactName,
} from '../desktop/updater.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const outDir = path.resolve(root, process.argv[2] || 'dist-desktop');
const failures = [];
const notes = [];

function check(condition, message) {
  if (!condition) failures.push(message);
}

function unquote(value) {
  const text = String(value || '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1);
  }
  return text;
}

function parseYamlSubset(text) {
  const result = { files: [] };
  let inFiles = false;
  let currentFile = null;
  for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      const match = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
      if (!match) continue;
      const [, key, raw] = match;
      if (key === 'files') {
        inFiles = true;
        currentFile = null;
      } else {
        inFiles = false;
        result[key] = unquote(raw);
      }
      continue;
    }
    if (!inFiles) continue;
    const item = line.match(/^\s*-\s+([A-Za-z0-9_]+):\s*(.*)$/);
    if (item) {
      currentFile = {};
      result.files.push(currentFile);
      currentFile[item[1]] = unquote(item[2]);
      continue;
    }
    const field = line.match(/^\s+([A-Za-z0-9_]+):\s*(.*)$/);
    if (field && currentFile) currentFile[field[1]] = unquote(field[2]);
  }
  return result;
}

function sha512Base64(file) {
  return crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64');
}

const publish = Array.isArray(pkg.build?.publish) ? pkg.build.publish : [];
check(publish.length === 1, 'package.json build.publish must contain exactly one provider');
check(publish[0]?.provider === 'generic', 'build.publish[0].provider must be generic');
check(publish[0]?.url === UPDATE_FEED_URL, 'build.publish[0].url must match the pinned Muse HTTPS Release feed');
check(publish[0]?.channel === UPDATE_CHANNEL, 'build.publish[0].channel must be campus-win');
check(
  Array.isArray(pkg.build?.win?.target) && pkg.build.win.target.some((item) => item.target === 'nsis'),
  'build.win.target must include nsis',
);
check(pkg.build?.appId === 'com.ldjx.musecampus', 'build.appId must stay com.ldjx.musecampus');
check(pkg.build?.nsis?.deleteAppDataOnUninstall === false, 'nsis.deleteAppDataOnUninstall must be false');

const manifestPath = path.join(outDir, UPDATE_MANIFEST_FILE);
check(fs.existsSync(manifestPath), `missing ${manifestPath}`);
let manifest = null;
let installerPath = null;
if (fs.existsSync(manifestPath)) {
  manifest = parseYamlSubset(fs.readFileSync(manifestPath, 'utf8'));
  check(manifest.version === pkg.version, `manifest version ${manifest.version} != package version ${pkg.version}`);
  check(manifest.files.length === 1, `manifest must list exactly one NSIS installer, got ${manifest.files.length}`);
  const file = manifest.files[0] || {};
  const expectedName = expectedUpdateArtifactName(pkg.version);
  check(file.url === expectedName, `manifest file url ${file.url} != ${expectedName}`);
  if (manifest.path) check(manifest.path === file.url, 'manifest path must match files[0].url');
  if (manifest.sha512) check(manifest.sha512 === file.sha512, 'manifest top-level sha512 must match files[0].sha512');
  check(typeof file.sha512 === 'string' && file.sha512.length >= 64, 'manifest files[0].sha512 missing');
  installerPath = path.join(outDir, file.url || expectedName);
  check(fs.existsSync(installerPath), `missing NSIS installer ${installerPath}`);
  if (fs.existsSync(installerPath)) {
    const stat = fs.statSync(installerPath);
    check(stat.isFile() && stat.size > 0, 'NSIS installer is empty');
    if (file.size != null) {
      check(Number(file.size) === stat.size, `installer size ${stat.size} does not match manifest size ${file.size}`);
    }
    const actualSha512 = sha512Base64(installerPath);
    check(actualSha512 === file.sha512, 'installer SHA-512 does not match campus-win.yml');
    notes.push(`installer=${installerPath} (${stat.size} bytes, sha512 matches manifest)`);
  }
  check(!fs.existsSync(path.join(outDir, 'latest.yml')), 'unexpected latest.yml: Muse channel must stay isolated as campus-win.yml');
}

const appUpdatePath = path.join(outDir, 'win-unpacked', 'resources', 'app-update.yml');
check(fs.existsSync(appUpdatePath), `missing ${appUpdatePath}`);
if (fs.existsSync(appUpdatePath)) {
  const appUpdate = parseYamlSubset(fs.readFileSync(appUpdatePath, 'utf8'));
  check(appUpdate.provider === 'generic', 'app-update.yml provider must be generic');
  check(appUpdate.url === UPDATE_FEED_URL, 'app-update.yml url must be the pinned Muse Release feed');
  check(appUpdate.channel === UPDATE_CHANNEL, 'app-update.yml channel must be campus-win');
  check(Boolean(appUpdate.updaterCacheDirName), 'app-update.yml updaterCacheDirName missing');
  notes.push(`app-update.yml publisherName=${appUpdate.publisherName ? 'present (signed)' : 'absent (unsigned, SHA-512 trust)'}`);
}

try {
  const asar = require('@electron/asar');
  const asarPath = path.join(outDir, 'win-unpacked', 'resources', 'app.asar');
  if (fs.existsSync(asarPath) && typeof asar.listPackage === 'function') {
    const entries = asar.listPackage(asarPath).map((entry) => String(entry).replace(/\\/g, '/'));
    check(
      entries.some((entry) => entry.includes('node_modules/electron-updater/out/main.js')),
      'app.asar does not contain electron-updater',
    );
    check(
      !entries.some((entry) => entry.includes('node_modules/electron-updater/node_modules/semver')),
      'app.asar contains a nested electron-updater semver instead of the fixed override',
    );
    if (typeof asar.extractFile === 'function') {
      try {
        const packagedUpdater = JSON.parse(asar.extractFile(asarPath, path.join('node_modules', 'electron-updater', 'package.json')).toString('utf8'));
        const packagedSemver = JSON.parse(asar.extractFile(asarPath, path.join('node_modules', 'semver', 'package.json')).toString('utf8'));
        const installedSemver = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'semver', 'package.json'), 'utf8'));
        check(packagedUpdater.version === pkg.dependencies['electron-updater'], `packaged electron-updater ${packagedUpdater.version} != ${pkg.dependencies['electron-updater']}`);
        check(packagedSemver.version === installedSemver.version, `packaged semver ${packagedSemver.version} != installed fixed semver ${installedSemver.version}`);
        notes.push(`app.asar contains electron-updater ${packagedUpdater.version} and semver ${packagedSemver.version}`);
      } catch (error) {
        failures.push(`could not verify packaged updater/semver versions: ${error?.message || error}`);
      }
    } else {
      notes.push('app.asar contains electron-updater');
    }
  }
} catch (error) {
  notes.push(`app.asar check skipped: ${error?.message || error}`);
}

if (failures.length) {
  for (const failure of failures) console.error(`[verify-update] FAIL: ${failure}`);
  process.exitCode = 1;
} else {
  console.log('[verify-update] OK');
  for (const note of notes) console.log(`[verify-update] ${note}`);
  console.log(`[verify-update] manifest=${manifestPath}`);
}
