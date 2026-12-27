#!/usr/bin/env node
/**
 * CLI entry point for the Muse account station runner.
 *
 *   node src/cli.js start        [--config runner.config.json] [overrides...]
 *   node src/cli.js check-config [--config runner.config.json]
 *   node src/cli.js verify-ip    [--config runner.config.json]
 *   node src/cli.js help
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ConfigError,
  RUNNER_VERSION,
  configSecrets,
  loadConfig,
  parseCliArgs,
  redactedConfig,
} from './config.js';
import { createLogger, sanitizeEndpointUrl } from './log.js';
import { createPinnedRelay } from './relay.js';
import { checkEgressIp } from './ip-check.js';
import { createRunner, EXIT_CODES } from './runner.js';

export const HELP = `muse-station-runner ${RUNNER_VERSION}

Usage:
  node src/cli.js start        [options]   Run the station (relay + IP guard + heartbeat + lease/browser)
  node src/cli.js check-config [options]   Validate config and print the secret-free summary
  node src/cli.js verify-ip    [options]   Start the relay, check egress IP through it, exit 0 match / 3 mismatch / 1 error
  node src/cli.js help
  node src/cli.js version

Config sources (lowest to highest precedence): defaults < JSON config file < MCC_* env < CLI flags.
JSON config file: --config <path> or MCC_RUNNER_CONFIG. The file may contain secrets and must not be committed.

Common options:
  --config <path>                     JSON config file
  --station-id <stn_...>              Station id (MCC_STATION_ID)
  --station-token-file <path>         File containing the station token (MCC_STATION_TOKEN_FILE)
  --station-token <token>             Token on the command line (prefer file/env; argv is visible to other processes)
  --control-plane-url <url>           e.g. http://127.0.0.1:47820 (MCC_CONTROL_PLANE_URL)
  --browser-path <path>               Chrome/Edge executable (MCC_BROWSER_PATH)
  --profile-dir <path>                Dedicated --user-data-dir (MCC_PROFILE_DIR)
  --local-relay-port <0-65535>        Pinned relay port on 127.0.0.1; 0 = ephemeral (MCC_LOCAL_RELAY_PORT)
  --upstream-proxy-url <url>          Static HTTP proxy http://user:pass@host:port (MCC_UPSTREAM_PROXY_URL)
  --expected-ip <ipv4>                Expected fixed egress IP (MCC_EXPECTED_IP)
  --ip-check-url <url>                Egress IP check endpoint (MCC_IP_CHECK_URL)
  --heartbeat-interval-ms <ms>        Default 30000, max 240000 (MCC_HEARTBEAT_INTERVAL_MS)
  --session-poll-interval-ms <ms>     Default 3000 (MCC_SESSION_POLL_INTERVAL_MS)
  --remote-debugging-port <port>      CDP port on 127.0.0.1, default 9222 (MCC_REMOTE_DEBUGGING_PORT)
  --browser-mode <on-demand|always>   Default on-demand (MCC_BROWSER_MODE)
  --on-release-profile <retain|wipe>  Default retain (MCC_ON_RELEASE_PROFILE)
  --headless / --no-headless          Headless Chrome flag (MCC_HEADLESS)
  --log-level <debug|info|warn|error> Default info (MCC_LOG_LEVEL)

Exit codes: 0 clean stop, 1 config/startup error, 2 unauthorized/bad route, 3 egress IP mismatch,
            4 control plane ip_mismatch, 5 station blocked, 6 station disabled.
`;

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const a = path.resolve(process.argv[1]);
    const b = fileURLToPath(import.meta.url);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

/**
 * Run the CLI. Exported for tests; returns the process exit code.
 */
export async function runCli(argv = process.argv.slice(2), env = process.env, io = {}) {
  const out = io.out ?? ((line) => console.log(line));
  const err = io.err ?? ((line) => console.error(line));

  let args;
  try {
    args = parseCliArgs(argv);
  } catch (e) {
    err(`config error: ${e?.message || 'invalid arguments'}`);
    return EXIT_CODES.error;
  }
  if (args.command === 'help') {
    out(HELP);
    return 0;
  }
  if (args.command === 'version') {
    out(`muse-station-runner ${RUNNER_VERSION}`);
    return 0;
  }

  let config;
  try {
    const loaded = loadConfig({
      argv,
      env,
      cwd: process.cwd(),
      requireBrowser: args.command !== 'verify-ip',
    });
    config = loaded.config;
  } catch (e) {
    err(`config error: ${e instanceof ConfigError ? e.message : 'invalid configuration'}`);
    return EXIT_CODES.error;
  }

  if (args.command === 'check-config') {
    out(JSON.stringify(redactedConfig(config), null, 2));
    return 0;
  }

  if (args.command === 'verify-ip') {
    const relay = createPinnedRelay({
      upstreamProxy: config.upstreamProxy,
      listenPort: config.localRelayPort,
      requestTimeoutMs: Math.max(30_000, config.requestTimeoutMs),
    });
    try {
      await relay.start();
      const result = await checkEgressIp({
        relayPort: relay.port,
        ipCheckUrl: config.ipCheckUrl,
        expectedIp: config.expectedIp,
        timeoutMs: config.verifyTimeoutMs,
      });
      out(
        JSON.stringify(
          {
            stationId: config.stationId,
            expectedIp: config.expectedIp,
            observedIp: result.observedIp,
            outcome: result.outcome,
            reason: result.reason,
            detail: result.detail,
            upstreamProxy: config.upstreamProxy.display,
            ipCheckUrl: sanitizeEndpointUrl(config.ipCheckUrl),
          },
          null,
          2,
        ),
      );
      if (result.outcome === 'match') return EXIT_CODES.ok;
      if (result.outcome === 'mismatch') return EXIT_CODES.ip_mismatch;
      return EXIT_CODES.error;
    } catch (e) {
      err(`verify-ip failed: ${e?.message || 'error'}`);
      return EXIT_CODES.error;
    } finally {
      await relay.close();
    }
  }

  // start
  const logger = createLogger({
    level: config.logLevel,
    secrets: configSecrets(config),
    ...(typeof io.logSink === 'function' ? { sink: io.logSink } : {}),
  });
  const runner = createRunner({ config, logger });
  let stopping = false;
  const shutdown = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info('runner.signal', { signal });
    void runner.stop().catch(() => {});
  };
  const onSigint = () => shutdown('SIGINT');
  const onSigterm = () => shutdown('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  try {
    await runner.start();
    const code = await runner.done;
    logger.info('runner.exiting', { exitCode: code, phase: runner.state.phase, haltReason: runner.state.haltReason });
    return code;
  } catch (e) {
    logger.error('runner.start_failed', {
      code: e?.code || 'startup_error',
      message: logger.redact(e?.message || 'startup failed').slice(0, 240),
    });
    try {
      await runner.stop();
    } catch {
      /* ignore */
    }
    return EXIT_CODES.error;
  } finally {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);
  }
}

if (isMainModule()) {
  runCli()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((e) => {
      console.error(`[station-runner] fatal: ${e?.name || 'Error'}`);
      process.exitCode = 1;
    });
}
