import fs from 'node:fs';
import path from 'node:path';

/**
 * Resolve optional remote-authority mode for the desktop main process.
 *
 * When MUSE_CAMPUS_REMOTE_BACKEND_URL is set, the desktop does not start a
 * local campus backend or a second OfficeScheduler. Instead its loopback host
 * proxies the new `/api/campus/org/*` routes to the VPS and swaps the local
 * desktop operator token for the remote owner token in the main process.
 *
 * The remote owner token is read from MUSE_CAMPUS_REMOTE_OWNER_TOKEN or
 * MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE and is never logged or returned to the
 * renderer. Errors never include the token value.
 *
 * For packaged builds, the resolved backend URL and owner token are also saved
 * inside the app's userData directory (`remote-campus.json` and
 * `remote-owner-token.txt`). A later launch started directly from an installer
 * shortcut, without the original launcher or environment variables, still uses
 * the same remote backend. Installer updates and auto-updates keep userData.
 */
export const REMOTE_CAMPUS_CONFIG_FILE = 'remote-campus.json';
export const REMOTE_CAMPUS_TOKEN_FILE = 'remote-owner-token.txt';

function normalizeRemoteBackendUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('MUSE_CAMPUS_REMOTE_BACKEND_URL must be a valid URL');
  }
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname);
  if (!(parsed.protocol === 'https:' || (parsed.protocol === 'http:' && loopback))) {
    throw new Error('MUSE_CAMPUS_REMOTE_BACKEND_URL must use HTTPS (or HTTP only for loopback)');
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function resolveRemoteCampusConfig(
  env = process.env,
  readFile = (file) => fs.readFileSync(file, 'utf8'),
  options = {},
) {
  const {
    userDataDir = '',
    writeFile = (file, text) => fs.writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 }),
    mkdirSync = fs.mkdirSync,
  } = options;
  const rawUrl = String(env.MUSE_CAMPUS_REMOTE_BACKEND_URL || '').trim();

  if (rawUrl) {
    const backendUrl = normalizeRemoteBackendUrl(rawUrl);
    const tokenFile = String(env.MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE || '').trim();
    let ownerToken = String(env.MUSE_CAMPUS_REMOTE_OWNER_TOKEN || '').trim();
    if (!ownerToken && tokenFile) {
      try {
        ownerToken = String(readFile(tokenFile) || '').trim();
      } catch {
        throw new Error('cannot read MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE');
      }
    }
    if (!ownerToken) {
      throw new Error('MUSE_CAMPUS_REMOTE_OWNER_TOKEN or MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE is required for remote campus mode');
    }
    if (userDataDir) {
      try {
        mkdirSync(userDataDir, { recursive: true });
        writeFile(
          path.join(userDataDir, REMOTE_CAMPUS_CONFIG_FILE),
          `${JSON.stringify({ version: 1, backendUrl }, null, 2)}\n`,
        );
        writeFile(path.join(userDataDir, REMOTE_CAMPUS_TOKEN_FILE), `${ownerToken}\n`);
      } catch { /* persistence failure must not block an explicitly configured remote start */ }
    }
    const parsed = new URL(backendUrl);
    return {
      backendUrl,
      backendOrigin: parsed.origin,
      ownerToken,
    };
  }

  if (!userDataDir) return null;
  try {
    const stored = JSON.parse(readFile(path.join(userDataDir, REMOTE_CAMPUS_CONFIG_FILE)));
    if (stored?.version !== 1 || typeof stored.backendUrl !== 'string' || !stored.backendUrl.trim()) {
      return null;
    }
    const backendUrl = normalizeRemoteBackendUrl(stored.backendUrl.trim());
    const ownerToken = String(readFile(path.join(userDataDir, REMOTE_CAMPUS_TOKEN_FILE)) || '').trim();
    if (!ownerToken) return null;
    const parsed = new URL(backendUrl);
    return {
      backendUrl,
      backendOrigin: parsed.origin,
      ownerToken,
    };
  } catch {
    // Missing, unreadable or invalid saved configuration falls back to local mode.
    return null;
  }
}
