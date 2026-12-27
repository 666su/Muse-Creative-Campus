#!/usr/bin/env node
import { createServer } from './app.js';
import { envConfig } from './config.js';

function fail(message) {
  console.error(`[muse-station] ${message}`);
  process.exit(1);
}

let config;
try {
  config = envConfig(process.env);
} catch (err) {
  fail(`configuration error: ${err.message}`);
}

// Fail closed: the server never starts without an explicit admin bearer token.
if (!config.adminToken || config.adminToken.trim().length === 0) {
  fail('MAS_ADMIN_TOKEN is required. Set it in the environment before starting the server. Refusing to start.');
}

let server;
try {
  server = createServer({ ...config });
} catch (err) {
  fail(`failed to start: ${err.message}`);
}

let shuttingDown = false;

server.on('error', (err) => {
  console.error(`[muse-station] server error: ${err?.code || err?.name || 'Error'}`);
  try {
    server.app?.close();
  } catch {
    /* ignore */
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  const address = server.address();
  console.log(`[muse-station] listening on http://${config.host}:${address.port}`);
  console.log(`[muse-station] data dir: ${config.dataDir}`);
  console.log(
    `[muse-station] lease TTL ${config.leaseTtlMs} ms, max ${config.leaseMaxTtlMs} ms, IP freshness ${config.ipFreshMs} ms, sweep every ${config.sweepIntervalMs} ms`,
  );
  if (config.adminToken.length < 24) {
    console.warn('[muse-station] warning: MAS_ADMIN_TOKEN is short; use at least 32 random bytes for production.');
  }
});

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[muse-station] ${signal} received; shutting down`);
  if (!server.listening) {
    server.app?.close();
    process.exit(0);
  }
  const forceTimer = setTimeout(() => {
    server.closeAllConnections?.();
    console.error('[muse-station] forced exit after shutdown timeout');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  server.close((err) => {
    clearTimeout(forceTimer);
    try {
      server.app?.close();
    } catch {
      /* ignore */
    }
    if (err) {
      console.error(`[muse-station] shutdown error: ${err.code || err.name || 'Error'}`);
      process.exit(1);
    }
    process.exit(0);
  });
  // Stop accepting new connections and close idle keep-alive sockets, but let
  // in-flight requests finish during the grace period (forced exit above).
  server.closeIdleConnections?.();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
