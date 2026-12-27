#!/usr/bin/env node
/**
 * CLI entry point for the Muse Creative Campus backend.
 *
 * Required env: CAMPUS_ADMIN_TOKEN (non-empty). The server refuses to start
 * without it. Binds 127.0.0.1 only (no TLS here; put a reverse proxy in front
 * if remote access is ever needed).
 */
import { createServer } from './app.js';
import { DEFAULT_HOST, DEFAULT_PORT } from './config.js';

function parsePort(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_PORT;
  if (!/^\d{1,5}$/.test(String(raw))) return null;
  const port = Number(raw);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

const adminToken = process.env.CAMPUS_ADMIN_TOKEN;
if (typeof adminToken !== 'string' || adminToken.trim() === '') {
  console.error('[campus-api] CAMPUS_ADMIN_TOKEN is required and must be non-empty; refusing to start.');
  process.exit(1);
}

const port = parsePort(process.env.CAMPUS_PORT);
if (port === null) {
  console.error('[campus-api] CAMPUS_PORT must be an integer between 1 and 65535; refusing to start.');
  process.exit(1);
}

let server;
try {
  server = createServer({ env: process.env });
} catch (err) {
  console.error(`[campus-api] configuration error: ${err.message}`);
  process.exit(1);
}

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[campus-api] ${signal} received, shutting down`);
  const force = setTimeout(() => {
    console.error('[campus-api] forced exit after shutdown timeout');
    server.closeAllConnections?.();
    process.exit(1);
  }, 5000);
  force.unref();
  server.close(() => {
    clearTimeout(force);
    process.exit(0);
  });
  server.closeIdleConnections?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGBREAK', () => shutdown('SIGBREAK'));

server.on('error', (err) => {
  const code = err && err.code ? err.code : 'error';
  console.error(`[campus-api] server error: ${code}`);
  process.exitCode = 1;
});

server.listen(port, DEFAULT_HOST, () => {
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  console.log(`[campus-api] listening on http://${DEFAULT_HOST}:${actualPort}`);
  console.log(`[campus-api] data dir: ${server.app.config.dataDir}`);
  console.log(`[campus-api] office db: ${server.app.config.officeDbPath} (source: ${server.app.config.officeSource})`);
  if (server.app.config.accountStationUrl) {
    console.log(`[campus-api] account-station proxy: ${server.app.config.accountStationUrl}/api/status`);
  } else {
    console.log('[campus-api] account-station proxy: disabled (ACCOUNT_STATION_URL not set)');
  }
});
