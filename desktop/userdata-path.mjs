// Resolve the desktop userData directory across normal installer updates.
//
// The app normally keeps its data in the standard Electron userData directory
// (%APPDATA%/muse-creative-campus). A packaged build started with an explicit
// MUSE_CAMPUS_DESKTOP_USERDATA override (for example a custom launcher or a
// portable copy) remembers that directory in the standard default directory.
// Installers and auto-updates may recreate shortcuts so they point directly at
// the executable; the executable then still resolves the same real data
// directory instead of falling back to a fresh demo database.
//
// Development runs and isolated tests keep the old env-only behaviour because
// main.mjs calls this helper only when app.isPackaged is true.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_USER_DATA_DIR_NAME = 'muse-creative-campus';
export const USER_DATA_POINTER_FILE = 'data-directory.json';

export function defaultUserDataDir(appDataPath) {
  return path.join(path.resolve(String(appDataPath || '')), DEFAULT_USER_DATA_DIR_NAME);
}

export function userDataPointerFile(appDataPath) {
  return path.join(defaultUserDataDir(appDataPath), USER_DATA_POINTER_FILE);
}

function samePath(a, b) {
  const left = path.resolve(String(a || ''));
  const right = path.resolve(String(b || ''));
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function resolveDesktopUserData({
  env = process.env,
  appDataPath = '',
  existsSync = fs.existsSync,
  mkdirSync = fs.mkdirSync,
  readFile = (file) => fs.readFileSync(file, 'utf8'),
  writeFile = (file, text) => fs.writeFileSync(file, text, 'utf8'),
} = {}) {
  if (!appDataPath || !path.isAbsolute(String(appDataPath))) return '';
  const fallbackDir = defaultUserDataDir(appDataPath);
  const raw = String(env?.MUSE_CAMPUS_DESKTOP_USERDATA || '').trim();

  if (raw) {
    const target = path.resolve(raw);
    // An explicit override always wins. Remember only non-default overrides;
    // writing a pointer back to the default directory would be redundant.
    if (!samePath(target, fallbackDir)) {
      try {
        mkdirSync(fallbackDir, { recursive: true });
        writeFile(
          userDataPointerFile(appDataPath),
          `${JSON.stringify({ version: 1, userDataDir: target }, null, 2)}\n`,
        );
      } catch { /* an unwritable pointer must not prevent the explicit override from starting */ }
    }
    return target;
  }

  try {
    const parsed = JSON.parse(readFile(userDataPointerFile(appDataPath)));
    if (parsed?.version !== 1 || typeof parsed.userDataDir !== 'string') return '';
    const remembered = String(parsed.userDataDir).trim();
    if (!remembered || !path.isAbsolute(remembered)) return '';
    if (!existsSync(remembered)) return '';
    return path.resolve(remembered);
  } catch {
    return '';
  }
}
