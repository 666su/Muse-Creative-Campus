import fs from 'node:fs';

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
 */
export function resolveRemoteCampusConfig(env = process.env, readFile = file => fs.readFileSync(file, 'utf8')) {
  const rawUrl = String(env.MUSE_CAMPUS_REMOTE_BACKEND_URL || '').trim();
  if (!rawUrl) return null;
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
  return {
    backendUrl: parsed.toString().replace(/\/+$/, ''),
    backendOrigin: parsed.origin,
    ownerToken,
  };
}
