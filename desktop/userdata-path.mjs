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
import { randomBytes } from 'node:crypto';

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

function pointerSnapshot(appDataPath, readFile) {
  let text;
  try {
    text = readFile(userDataPointerFile(appDataPath));
  } catch {
    return { present: false, valid: false, userDataDir: '' };
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed?.version === 1 && typeof parsed.userDataDir === 'string') {
      const remembered = parsed.userDataDir.trim();
      if (remembered && path.isAbsolute(remembered)) {
        return { present: true, valid: true, userDataDir: path.resolve(remembered) };
      }
    }
  } catch { /* corrupt pointer: present, but not usable */ }
  return { present: true, valid: false, userDataDir: '' };
}

function writePointerAtomic(file, userDataDir, { mkdirSync, writeFile, renameSync, unlinkSync }) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  try {
    writeFile(tmp, `${JSON.stringify({ version: 1, userDataDir }, null, 2)}\n`);
    renameSync(tmp, file);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* best-effort cleanup; the old pointer is untouched */ }
    throw error;
  }
}

export function resolveDesktopUserData({
  env = process.env,
  appDataPath = '',
  existsSync = fs.existsSync,
  mkdirSync = fs.mkdirSync,
  readFile = (file) => fs.readFileSync(file, 'utf8'),
  writeFile = (file, text) => fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 }),
  renameSync = fs.renameSync,
  unlinkSync = fs.unlinkSync,
} = {}) {
  if (!appDataPath || !path.isAbsolute(String(appDataPath))) return '';
  const fallbackDir = defaultUserDataDir(appDataPath);
  const raw = String(env?.MUSE_CAMPUS_DESKTOP_USERDATA || '').trim();

  if (raw) {
    const target = path.resolve(raw);
    const pointerFile = userDataPointerFile(appDataPath);
    const pointer = pointerSnapshot(appDataPath, readFile);
    const writer = { mkdirSync, writeFile, renameSync, unlinkSync };
    if (samePath(target, fallbackDir)) {
      // Explicitly choosing the standard directory must reset a previously
      // remembered custom directory, otherwise the next plain launch would
      // follow the stale pointer back to the old location. If no pointer
      // exists, do not create a redundant one.
      const alreadyDefault = pointer.valid && samePath(pointer.userDataDir, fallbackDir);
      if (pointer.present && !alreadyDefault) {
        try {
          writePointerAtomic(pointerFile, fallbackDir, writer);
        } catch { /* explicit directory still starts; the old valid pointer stays for retry */ }
      }
    } else {
      const alreadyRemembered = pointer.valid && samePath(pointer.userDataDir, target);
      if (!alreadyRemembered) {
        try {
          writePointerAtomic(pointerFile, target, writer);
        } catch { /* explicit directory still starts; the old valid pointer stays for retry */ }
      }
    }
    return target;
  }

  const pointer = pointerSnapshot(appDataPath, readFile);
  if (!pointer.valid) return '';
  // A pointer to the default directory is equivalent to having no override;
  // keeping it in the file lets an explicit custom -> standard switch use an
  // atomic replacement instead of a non-atomic delete.
  if (samePath(pointer.userDataDir, fallbackDir)) return '';
  try {
    if (!existsSync(pointer.userDataDir)) return '';
  } catch {
    return '';
  }
  return pointer.userDataDir;
}
