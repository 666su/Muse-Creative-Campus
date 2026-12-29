// In-process shared account-station control plane for the Electron desktop app.
//
// The control plane (account-station/src) is a zero-dependency Node 24 service
// that stores its data in SQLite + an AES-256-GCM vault. Running it in-process
// means the shared account station is actually reachable whenever the desktop
// app is running, instead of showing "站点未连接" until someone starts a
// separate process. The admin bearer token never leaves the main process: the
// renderer only talks to it through the narrow IPC bridge in main.mjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createAccountStationServer } from '../account-station/src/app.js';

export const DEFAULT_ACCOUNT_STATION_PORT = 47820;
const ADMIN_TOKEN_RE = /^[a-f0-9]{64}$/i;

/** Read the local account-station admin token, or create a fresh 256-bit one. */
export function readOrCreateStationAdminToken(userData) {
  const dir = path.resolve(String(userData || ''));
  if (!dir) throw new Error('station admin token requires a userData directory');
  const file = path.join(dir, 'account-station-admin-token.txt');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (ADMIN_TOKEN_RE.test(existing)) return existing;
  } catch { /* create below */ }
  const token = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, token, { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* best effort on Windows */ }
  return token;
}

function listenOnFirstFree(server, startPort, attempts = 40) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    let left = attempts;
    const tryListen = () => {
      const onError = (error) => {
        server.removeListener('listening', onListening);
        if (error && error.code === 'EADDRINUSE' && left > 1) {
          left -= 1;
          port += 1;
          setTimeout(tryListen, 20);
        } else {
          reject(error);
        }
      };
      const onListening = () => {
        server.removeListener('error', onError);
        const address = server.address();
        resolve(address && typeof address === 'object' ? address.port : port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    };
    tryListen();
  });
}

/**
 * Start the control plane in-process on a loopback port (47820 by default,
 * falling forward when the port is already used by another instance).
 *
 * @returns {Promise<{server: import('node:http').Server, app: object, port: number, origin: string}>}
 */
export async function startAccountStationServer({
  adminToken,
  dataDir,
  port = DEFAULT_ACCOUNT_STATION_PORT,
  attempts = 40,
  logRequests = false,
}) {
  if (typeof adminToken !== 'string' || adminToken.trim().length === 0) {
    throw new Error('account-station admin token is required');
  }
  if (typeof dataDir !== 'string' || dataDir.trim().length === 0) {
    throw new Error('account-station data directory is required');
  }
  const server = createAccountStationServer({
    adminToken,
    dataDir: path.resolve(dataDir),
    logRequests,
  });
  let actualPort;
  try {
    actualPort = await listenOnFirstFree(server, Number(port) || 0, attempts);
  } catch (error) {
    try { server.close(); } catch { /* ignore */ }
    throw error;
  }
  return {
    server,
    app: server.app,
    port: actualPort,
    origin: `http://127.0.0.1:${actualPort}`,
  };
}

export function closeAccountStationServer(server) {
  if (!server) return;
  try { server.closeAllConnections?.(); } catch { /* ignore */ }
  try { server.close(); } catch { /* ignore */ }
  // Release SQLite/vault handles immediately (the 'close' event is async).
  try { server.app?.close?.(); } catch { /* ignore */ }
}
