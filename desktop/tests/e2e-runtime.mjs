// Shared preflight and runtime-dependency copy for Electron E2E fixtures.
// These helpers only touch an isolated candidate app dir. They refuse to let a
// fixture launch Electron with a missing production dependency, which would
// otherwise surface as a native "Cannot find module" error dialog.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export function checkElectronMainDependencies(appDir) {
  const pkgPath = path.join(appDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`E2E preflight failed: candidate app manifest is missing at ${pkgPath}; refusing to launch Electron.`);
  }
  const candidateRequire = createRequire(pkgPath);
  const missing = [];
  const resolved = {};
  for (const name of ['electron-updater']) {
    try {
      const file = candidateRequire.resolve(name);
      const underCandidate = path.resolve(file).startsWith(path.resolve(appDir, 'node_modules') + path.sep);
      if (!underCandidate) {
        missing.push(`${name} (resolved outside candidate node_modules: ${file})`);
      } else {
        resolved[name] = file;
      }
    } catch {
      missing.push(name);
    }
  }
  if (missing.length) {
    throw new Error(
      `E2E preflight failed for ${appDir}: missing runtime dependency ${missing.join(', ')}. `
      + 'Copy the production dependency closure into the candidate app before launching Electron; refusing to launch to avoid a native error dialog.',
    );
  }
  return resolved;
}

export function copyRuntimeDependencies({ projectRoot, appDir }) {
  const projectPkgPath = path.join(projectRoot, 'package.json');
  const projectPkg = JSON.parse(fs.readFileSync(projectPkgPath, 'utf8'));
  if (!projectPkg.dependencies || !projectPkg.dependencies['electron-updater']) {
    throw new Error(`E2E runtime copy failed: ${projectPkgPath} does not declare electron-updater.`);
  }
  const copied = new Set();
  const copyPackage = (name) => {
    if (!name || copied.has(name)) return;
    copied.add(name);
    const source = path.join(projectRoot, 'node_modules', name);
    if (!fs.existsSync(source)) {
      throw new Error(`E2E runtime copy failed: project dependency ${name} is missing at ${source}. Run npm install before launching Electron tests.`);
    }
    const destination = path.join(appDir, 'node_modules', name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.cpSync(source, destination, { recursive: true });
    const pkgFile = path.join(source, 'package.json');
    if (!fs.existsSync(pkgFile)) return;
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    for (const dep of Object.keys(pkg.dependencies || {})) copyPackage(dep);
  };
  for (const name of Object.keys(projectPkg.dependencies || {})) copyPackage(name);
  for (const name of Object.keys(projectPkg.overrides || {})) copyPackage(name);
  const resolved = checkElectronMainDependencies(appDir);
  return { copied: [...copied], resolved };
}
