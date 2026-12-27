/**
 * Station runner orchestrator.
 *
 * Responsibilities:
 *   1. Start the pinned local relay (all egress through the static upstream proxy).
 *   2. Verify the observed egress IP through the relay before every heartbeat.
 *      - match    -> POST heartbeat {observedIp, agentVersion}
 *      - mismatch -> NEVER heartbeat; halt, close browser/relay, exit code 3
 *      - error    -> NEVER heartbeat; stay degraded and retry next tick
 *   3. Keep the station heartbeat fresh (default every 30s; hard cap 4 min < 5 min
 *      control-plane freshness window).
 *   4. Poll GET /api/stations/:id/session and mirror the lease:
 *      - in_use  -> launch the isolated browser (on-demand) or keep it running
 *                   (always) and publish the CDP endpoint + session descriptor
 *      - free    -> close the browser (on-demand) and remove the descriptor
 *      - blocked/disabled observed -> halt, close browser, exit 5/6
 *   5. Fail closed on control-plane rejections (409 ip_mismatch/blocked/disabled,
 *      401/403/404) without ever pretending a matching IP.
 *
 * Exit codes: 0 clean stop, 1 startup/config error, 2 unauthorized/bad route,
 * 3 observed egress IP mismatch, 4 control plane reported ip_mismatch,
 * 5 station blocked, 6 station disabled.
 */
import { RUNNER_VERSION, configSecrets } from './config.js';
import { createLogger, sanitizeEndpointUrl } from './log.js';
import { createPinnedRelay } from './relay.js';
import { checkEgressIp } from './ip-check.js';
import { createControlClient } from './control-client.js';
import { createBrowserManager, writeSessionDescriptor, removeSessionDescriptor } from './browser.js';

export const EXIT_CODES = Object.freeze({
  ok: 0,
  error: 1,
  unauthorized: 2,
  ip_mismatch: 3,
  control_plane_ip_mismatch: 4,
  station_blocked: 5,
  station_disabled: 6,
});

export class StationRunner {
  /**
   * @param {object} options
   * @param {object} options.config normalized config from config.js
   * @param {object} [options.logger]
   * @param {Function} [options.relayFactory] (config, logger) => relay
   * @param {Function} [options.browserFactory] ({config, relayPort, logger, onExit}) => browser manager
   * @param {Function} [options.controlClientFactory] (config) => control client
   * @param {Function} [options.checkIp] egress check implementation
   * @param {() => number} [options.now]
   * @param {boolean} [options.sessionSyncOnHeartbeat] schedule an immediate session
   *   poll when a heartbeat reports assigned leases (only while timer loops run).
   */
  constructor({
    config,
    logger,
    relayFactory,
    browserFactory,
    controlClientFactory,
    checkIp,
    now = () => Date.now(),
    sessionSyncOnHeartbeat = true,
  } = {}) {
    if (!config) throw new Error('StationRunner requires a normalized config.');
    this.config = config;
    this.logger = logger ?? createLogger({ level: config.logLevel, secrets: configSecrets(config) });
    this.relayFactory =
      relayFactory ??
      ((cfg, log) =>
        createPinnedRelay({
          upstreamProxy: cfg.upstreamProxy,
          listenPort: cfg.localRelayPort,
          logger: log,
          requestTimeoutMs: Math.max(30_000, cfg.requestTimeoutMs),
        }));
    this.browserFactory = browserFactory ?? ((args) => createBrowserManager(args));
    this.controlClientFactory =
      controlClientFactory ??
      ((cfg) =>
        createControlClient({
          controlPlaneUrl: cfg.controlPlaneUrl,
          stationId: cfg.stationId,
          stationToken: cfg.stationToken,
          timeoutMs: cfg.requestTimeoutMs,
        }));
    this.checkIp = checkIp ?? checkEgressIp;
    this.now = now;
    this.sessionSyncOnHeartbeat = sessionSyncOnHeartbeat;

    this.relay = null;
    this.client = null;
    this.browser = null;
    this.halted = false;
    this.stopped = false;
    this.started = false;

    this._heartbeatTimer = null;
    this._sessionTimer = null;
    this._timersStarted = false;
    this._heartbeatInFlight = null;
    this._sessionInFlight = null;
    this._haltPromise = null;
    this._stopPromise = null;
    this._browserChain = Promise.resolve();
    this._sessionDirty = false;
    this._sessionSyncScheduled = false;
    this._serverOffsetMs = 0;
    this._lastDescriptor = null;
    this._doneSettled = false;
    this._doneResolve = null;
    this.done = new Promise((resolve) => {
      this._doneResolve = resolve;
    });

    this.state = {
      phase: 'idle',
      haltReason: null,
      exitCode: null,
      observedIp: null,
      lastVerifiedAt: null,
      lastHeartbeatAt: null,
      lastVerifyError: null,
      lastHeartbeatError: null,
      heartbeatCount: 0,
      sessionPollFailures: 0,
      consecutiveVerifyFailures: 0,
      lease: null,
      browser: { running: false, pid: null, cdpEndpoint: null },
      relayPort: null,
      stationStatus: null,
    };
  }

  _resolveDone(code) {
    if (this._doneSettled) return;
    this._doneSettled = true;
    this._doneResolve(code);
  }

  _clearTimers() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._sessionTimer) {
      clearInterval(this._sessionTimer);
      this._sessionTimer = null;
    }
  }

  _startTimers() {
    this._timersStarted = true;
    this._heartbeatTimer = setInterval(() => {
      void this.runHeartbeatCycle().catch((err) =>
        this.logger.error('heartbeat.cycle_error', { code: err?.code || 'error', message: err?.message }),
      );
    }, this.config.heartbeatIntervalMs);
    this._sessionTimer = setInterval(() => {
      void this.runSessionCycle().catch((err) =>
        this.logger.error('session.cycle_error', { code: err?.code || 'error', message: err?.message }),
      );
    }, this.config.sessionPollIntervalMs);
    this._heartbeatTimer.unref?.();
    this._sessionTimer.unref?.();
  }

  /**
   * Start the relay, browser manager and (optionally) the heartbeat/session loops.
   * @param {{ startLoops?: boolean, initialCycles?: boolean }} [options]
   */
  async start({ startLoops = true, initialCycles = true } = {}) {
    if (this.started) return this;
    if (this.halted || this.stopped) return this;
    this.started = true;

    this.client = this.controlClientFactory(this.config);
    this.relay = this.relayFactory(this.config, this.logger);
    const listening = await this.relay.start();
    this.state.relayPort = listening.port;
    this.logger.info('relay.listening', {
      host: '127.0.0.1',
      port: listening.port,
      upstreamProxy: this.config.upstreamProxy.display,
    });

    this.browser = this.browserFactory({
      config: this.config,
      relayPort: listening.port,
      logger: this.logger,
      onExit: (info) => this._handleBrowserExit(info),
    });

    this.logger.info('runner.starting', {
      stationId: this.config.stationId,
      controlPlaneUrl: this.config.controlPlaneUrl,
      expectedIp: this.config.expectedIp,
      ipCheckUrl: sanitizeEndpointUrl(this.config.ipCheckUrl),
      heartbeatIntervalMs: this.config.heartbeatIntervalMs,
      sessionPollIntervalMs: this.config.sessionPollIntervalMs,
      browserMode: this.config.browserMode,
      remoteDebuggingPort: this.config.remoteDebuggingPort,
      localRelayPort: listening.port,
      profileDir: this.config.profileDir,
      onReleaseProfile: this.config.onReleaseProfile,
      agentVersion: RUNNER_VERSION,
    });

    if (initialCycles) {
      await this.runHeartbeatCycle();
      if (!this.halted && !this.stopped) await this.runSessionCycle();
    }
    if (startLoops && !this.halted && !this.stopped) this._startTimers();
    return this;
  }

  // ------------------------------------------------------------ heartbeat / IP guard

  runHeartbeatCycle() {
    if (this.halted || this.stopped) return Promise.resolve(undefined);
    if (this._heartbeatInFlight) return this._heartbeatInFlight;
    const run = this._doHeartbeatCycle().finally(() => {
      this._heartbeatInFlight = null;
    });
    this._heartbeatInFlight = run;
    return run;
  }

  async _doHeartbeatCycle() {
    if (this.halted || this.stopped) return;
    if (!this.state.lastVerifiedAt) this.state.phase = 'verifying';

    let check;
    try {
      check = await this.checkIp({
        relayPort: this.relay.port,
        ipCheckUrl: this.config.ipCheckUrl,
        expectedIp: this.config.expectedIp,
        timeoutMs: this.config.verifyTimeoutMs,
      });
    } catch (err) {
      check = {
        outcome: 'error',
        reason: 'egress_check_failed',
        observedIp: null,
        expectedIp: this.config.expectedIp,
        detail: err?.code || 'error',
      };
    }
    if (this.halted || this.stopped) return;
    if (!check || typeof check.outcome !== 'string') {
      check = {
        outcome: 'error',
        reason: 'egress_check_failed',
        observedIp: null,
        expectedIp: this.config.expectedIp,
        detail: 'invalid_check_result',
      };
    }

    if (check.outcome === 'match') {
      this.state.observedIp = check.observedIp;
      this.state.lastVerifyError = null;
      this.state.consecutiveVerifyFailures = 0;
      await this._sendHeartbeat(check.observedIp);
      return;
    }

    if (check.outcome === 'mismatch') {
      this.state.observedIp = check.observedIp ?? null;
      this.state.lastVerifyError = 'ip_mismatch';
      this.state.consecutiveVerifyFailures += 1;
      this.logger.error('ip.mismatch', {
        expectedIp: this.config.expectedIp,
        observedIp: check.observedIp ?? null,
        action: 'halt_no_heartbeat',
      });
      await this._halt('ip_mismatch', EXIT_CODES.ip_mismatch);
      return;
    }

    this.state.consecutiveVerifyFailures += 1;
    this.state.lastVerifyError = `${check.reason || 'egress_check_failed'}:${check.detail || 'unknown'}`;
    this.state.phase = this.state.lastVerifiedAt ? 'degraded' : 'verifying';
    this.logger.warn('ip.verify_failed', {
      expectedIp: this.config.expectedIp,
      reason: check.reason || 'egress_check_failed',
      detail: check.detail || 'unknown',
      consecutiveFailures: this.state.consecutiveVerifyFailures,
      heartbeatSkipped: true,
    });
  }

  async _sendHeartbeat(observedIp) {
    let response;
    try {
      response = await this.client.heartbeat(observedIp, RUNNER_VERSION);
    } catch (err) {
      const detail = err?.detail || err?.code || 'network_error';
      this.state.lastHeartbeatError = detail;
      this.state.phase = this.state.lastVerifiedAt ? 'degraded' : 'verifying';
      this.logger.warn('heartbeat.failed', { code: detail });
      return;
    }
    if (this.halted || this.stopped) return;

    const body = response.body;
    if (response.status === 200 && body && body.verified === true) {
      const at = new Date(this.now()).toISOString();
      const assignedLeases = Number.isInteger(body.assignedLeases) ? body.assignedLeases : 0;
      this.state.phase = 'healthy';
      this.state.observedIp = observedIp;
      this.state.lastVerifiedAt = at;
      this.state.lastHeartbeatAt = at;
      this.state.heartbeatCount += 1;
      this.state.lastHeartbeatError = null;
      this.logger.info('heartbeat.ok', { observedIp, assignedLeases });
      if (
        this.sessionSyncOnHeartbeat &&
        this._timersStarted &&
        (this.config.browserMode === 'always' || assignedLeases > 0)
      ) {
        this._requestSessionSync();
      }
      return;
    }

    const code = body && typeof body.error === 'string' ? body.error : `http_${response.status}`;
    if (response.status === 409 && code === 'ip_mismatch') {
      this.logger.error('heartbeat.rejected', { status: response.status, code });
      await this._halt('control_plane_ip_mismatch', EXIT_CODES.control_plane_ip_mismatch);
      return;
    }
    if (response.status === 409 && code === 'station_blocked') {
      this.logger.error('heartbeat.rejected', { status: response.status, code });
      await this._halt('station_blocked', EXIT_CODES.station_blocked);
      return;
    }
    if (response.status === 409 && code === 'station_disabled') {
      this.logger.error('heartbeat.rejected', { status: response.status, code });
      await this._halt('station_disabled', EXIT_CODES.station_disabled);
      return;
    }
    if ([400, 401, 403, 404].includes(response.status)) {
      this.logger.error('heartbeat.rejected', { status: response.status, code });
      await this._halt('unauthorized', EXIT_CODES.unauthorized);
      return;
    }
    this.state.lastHeartbeatError = code;
    this.state.phase = this.state.lastVerifiedAt ? 'degraded' : 'verifying';
    this.logger.warn('heartbeat.failed', { status: response.status, code });
  }

  // ------------------------------------------------------------ session / lease / browser

  _requestSessionSync() {
    if (this.halted || this.stopped) return;
    if (this._sessionInFlight) {
      this._sessionDirty = true;
      return;
    }
    if (this._sessionSyncScheduled) return;
    this._sessionSyncScheduled = true;
    setImmediate(() => {
      this._sessionSyncScheduled = false;
      if (this.halted || this.stopped) return;
      void this.runSessionCycle().catch((err) =>
        this.logger.error('session.cycle_error', { code: err?.code || 'error', message: err?.message }),
      );
    });
  }

  runSessionCycle() {
    if (this.halted || this.stopped) return Promise.resolve(undefined);
    if (this._sessionInFlight) {
      this._sessionDirty = true;
      return this._sessionInFlight;
    }
    const run = this._doSessionCycle().finally(() => {
      this._sessionInFlight = null;
      if (this._sessionDirty && !this.halted && !this.stopped) {
        this._sessionDirty = false;
        this._requestSessionSync();
      }
    });
    this._sessionInFlight = run;
    return run;
  }

  async _doSessionCycle() {
    if (this.halted || this.stopped) return;
    let response;
    try {
      response = await this.client.getSession();
    } catch (err) {
      this.state.sessionPollFailures += 1;
      this.logger.warn('session.poll_failed', { code: err?.detail || err?.code || 'network_error' });
      await this._checkLocalLeaseExpiry();
      return;
    }
    if (this.halted || this.stopped) return;

    if ([400, 401, 403, 404].includes(response.status)) {
      const code = response.body && typeof response.body.error === 'string' ? response.body.error : `http_${response.status}`;
      this.logger.error('session.rejected', { status: response.status, code });
      await this._halt('unauthorized', EXIT_CODES.unauthorized);
      return;
    }
    if (response.status !== 200 || !response.body || typeof response.body !== 'object') {
      this.state.sessionPollFailures += 1;
      this.logger.warn('session.unexpected_response', { status: response.status });
      await this._checkLocalLeaseExpiry();
      return;
    }

    const body = response.body;
    const station = body.station && typeof body.station === 'object' ? body.station : {};
    this.state.stationStatus = typeof station.status === 'string' ? station.status : null;
    const serverNow = Date.parse(body.serverTime);
    if (Number.isFinite(serverNow)) this._serverOffsetMs = serverNow - this.now();

    if (station.status === 'blocked') {
      this.logger.error('station.blocked_observed', { stationStatus: 'blocked' });
      await this._halt('station_blocked', EXIT_CODES.station_blocked);
      return;
    }
    if (station.status === 'disabled') {
      this.logger.error('station.disabled_observed', { stationStatus: 'disabled' });
      await this._halt('station_disabled', EXIT_CODES.station_disabled);
      return;
    }

    const inUse = body.state === 'in_use' && body.lease && typeof body.lease === 'object';
    if (inUse) {
      await this._handleActiveLease(body.lease);
      return;
    }
    await this._handleFreeStation(body.state);
  }

  async _handleActiveLease(rawLease) {
    const lease = {
      id: String(rawLease.id ?? ''),
      memberId: rawLease.memberId ?? null,
      memberName: rawLease.memberName ?? null,
      purpose: rawLease.purpose ?? null,
      createdAt: rawLease.createdAt ?? null,
      expiresAt: rawLease.expiresAt ?? null,
      lastRenewedAt: rawLease.lastRenewedAt ?? null,
    };
    const previous = this.state.lease;
    if (previous && previous.id !== lease.id) {
      this.logger.info('lease.changed', { previousLeaseId: previous.id, leaseId: lease.id });
      this.state.lease = null;
      await this._stopBrowser('lease_changed');
    }
    if (!previous || previous.id !== lease.id) {
      this.logger.info('lease.assigned', {
        leaseId: lease.id,
        memberId: lease.memberId,
        memberName: lease.memberName,
        expiresAt: lease.expiresAt,
      });
    }
    this.state.lease = lease;

    if (this._leaseExpired(lease)) {
      this.logger.warn('lease.expired_locally', { leaseId: lease.id, expiresAt: lease.expiresAt });
      await this._stopBrowser('lease_ended');
      this.state.lease = null;
      return;
    }

    const result = await this._ensureBrowser(lease);
    if (this.halted || this.stopped) return;
    if (result.running) {
      this._writeDescriptor(lease, this.browser.info());
    } else {
      this._removeDescriptor();
    }
  }

  async _handleFreeStation(rawState) {
    if (this.state.lease) {
      this.logger.info('lease.ended', {
        leaseId: this.state.lease.id,
        state: typeof rawState === 'string' ? rawState : 'unknown',
      });
    }
    this.state.lease = null;

    if (this.config.browserMode === 'always') {
      this._removeDescriptor();
      if (
        this.state.phase === 'healthy' &&
        !this.halted &&
        !this.stopped &&
        this.browser &&
        !this.browser.info().running
      ) {
        await this._ensureBrowser({ id: null });
      }
      return;
    }

    if (this.browser && this.browser.info().running) {
      await this._stopBrowser('lease_ended');
    } else {
      this._removeDescriptor();
      this.state.browser = { running: false, pid: null, cdpEndpoint: null };
    }
  }

  _leaseExpired(lease) {
    if (!lease || !lease.expiresAt) return false;
    const expires = Date.parse(lease.expiresAt);
    if (!Number.isFinite(expires)) return false;
    return this.now() + this._serverOffsetMs > expires;
  }

  async _checkLocalLeaseExpiry() {
    const lease = this.state.lease;
    if (!lease) return;
    if (!this._leaseExpired(lease)) return;
    this.logger.warn('lease.expired_locally', {
      leaseId: lease.id,
      expiresAt: lease.expiresAt,
      reason: 'session_poll_unavailable',
    });
    await this._stopBrowser('lease_ended');
    this.state.lease = null;
  }

  _ensureBrowser(lease) {
    const task = async () => {
      if (this.halted || this.stopped) return { launched: false, running: false };
      const before = this.browser.info();
      if (before.running) {
        this.state.browser = { running: true, pid: before.pid ?? null, cdpEndpoint: before.cdpEndpoint ?? null };
        return { launched: false, running: true };
      }
      try {
        const info = await this.browser.launch();
        if (this.halted || this.stopped) {
          try {
            await this.browser.stop();
          } catch {
            /* ignore */
          }
          this.state.browser = { running: false, pid: null, cdpEndpoint: null };
          return { launched: false, running: false };
        }
        this.state.browser = { running: true, pid: info?.pid ?? null, cdpEndpoint: info?.cdpEndpoint ?? null };
        this.logger.info('browser.started', {
          leaseId: lease?.id ?? null,
          pid: info?.pid ?? null,
          cdpEndpoint: info?.cdpEndpoint ?? null,
        });
        return { launched: true, running: true };
      } catch (err) {
        this.state.browser = { running: false, pid: null, cdpEndpoint: null };
        this.logger.error('browser.launch_failed', {
          leaseId: lease?.id ?? null,
          code: err?.code || 'launch_error',
          message: this.logger.redact(err?.message || 'browser launch failed').slice(0, 240),
        });
        return { launched: false, running: false, error: true };
      }
    };
    const run = this._browserChain.then(task, task);
    this._browserChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  _stopBrowser(reason, { wipe = false } = {}) {
    const task = async () => {
      const info = this.browser?.info ? this.browser.info() : { running: false };
      let stopped = false;
      if (info.running) {
        try {
          await this.browser.stop();
          stopped = true;
        } catch (err) {
          this.logger.error('browser.stop_failed', {
            code: err?.code || 'error',
            message: this.logger.redact(err?.message || '').slice(0, 240),
          });
        }
        const shouldWipe = (reason === 'lease_ended' || wipe) && this.config.onReleaseProfile === 'wipe';
        if (shouldWipe) {
          try {
            await this.browser.wipeProfile();
            this.logger.info('browser.profile_wiped', { reason });
          } catch (err) {
            this.logger.error('browser.wipe_failed', { code: err?.code || 'error' });
          }
        }
      }
      this._removeDescriptor();
      this.state.browser = { running: false, pid: null, cdpEndpoint: null };
      if (stopped) this.logger.info('browser.closed', { reason });
    };
    const run = this._browserChain.then(task, task);
    this._browserChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  _handleBrowserExit(info) {
    this.state.browser = { running: false, pid: null, cdpEndpoint: null };
    this._removeDescriptor();
    if (this.halted || this.stopped) return;
    this.logger.warn('browser.exited_unexpectedly', {
      code: info?.code ?? null,
      signal: info?.signal ?? null,
    });
    if (this.state.lease || this.config.browserMode === 'always') this._requestSessionSync();
  }

  _writeDescriptor(lease, info) {
    const data = {
      stationId: this.config.stationId,
      leaseId: lease.id,
      memberId: lease.memberId,
      memberName: lease.memberName,
      purpose: lease.purpose,
      expiresAt: lease.expiresAt,
      cdpEndpoint: info?.cdpEndpoint || `http://127.0.0.1:${this.config.remoteDebuggingPort}`,
      browserPid: info?.pid ?? null,
      profileDir: this.config.profileDir,
      updatedAt: new Date(this.now()).toISOString(),
    };
    const json = JSON.stringify(data);
    if (json === this._lastDescriptor) return;
    try {
      writeSessionDescriptor(this.config.sessionDescriptorPath, data);
      this._lastDescriptor = json;
    } catch (err) {
      this.logger.error('session_descriptor.write_failed', { code: err?.code || 'error' });
    }
  }

  _removeDescriptor() {
    try {
      removeSessionDescriptor(this.config.sessionDescriptorPath);
    } catch {
      /* ignore */
    }
    this._lastDescriptor = null;
  }

  // ------------------------------------------------------------ lifecycle

  async _halt(reason, exitCode) {
    if (this._haltPromise) return this._haltPromise;
    if (this.halted || this.stopped) return undefined;
    this.halted = true;
    this.state.phase = 'halted';
    this.state.haltReason = reason;
    this.state.exitCode = exitCode;
    this._clearTimers();
    this.logger.error('runner.halted', { reason, exitCode });
    this._haltPromise = (async () => {
      try {
        if (this.browser) await this._stopBrowser('halt');
      } catch {
        /* ignore */
      }
      try {
        if (this.relay) await this.relay.close();
      } catch {
        /* ignore */
      }
      this._resolveDone(exitCode);
    })();
    return this._haltPromise;
  }

  /** Clean shutdown (SIGINT/SIGTERM or test teardown). Resolves `done` with 0. */
  stop() {
    if (this._stopPromise) return this._stopPromise;
    if (this.halted) return this._haltPromise ?? Promise.resolve();
    this.stopped = true;
    this._clearTimers();
    this._stopPromise = (async () => {
      try {
        await Promise.allSettled([this._heartbeatInFlight, this._sessionInFlight].filter(Boolean));
      } catch {
        /* ignore */
      }
      try {
        if (this.browser) {
          const wipe = Boolean(this.state.lease) && this.config.onReleaseProfile === 'wipe';
          await this._stopBrowser('shutdown', { wipe });
        }
      } catch {
        /* ignore */
      }
      try {
        if (this.relay) await this.relay.close();
      } catch {
        /* ignore */
      }
      this.state.phase = 'stopped';
      this._resolveDone(EXIT_CODES.ok);
    })();
    return this._stopPromise;
  }

  /** Public, secret-free state snapshot for diagnostics/tests. */
  getState() {
    return {
      phase: this.state.phase,
      haltReason: this.state.haltReason,
      exitCode: this.state.exitCode,
      observedIp: this.state.observedIp,
      expectedIp: this.config.expectedIp,
      lastVerifiedAt: this.state.lastVerifiedAt,
      lastHeartbeatAt: this.state.lastHeartbeatAt,
      lastVerifyError: this.state.lastVerifyError,
      lastHeartbeatError: this.state.lastHeartbeatError,
      heartbeatCount: this.state.heartbeatCount,
      consecutiveVerifyFailures: this.state.consecutiveVerifyFailures,
      sessionPollFailures: this.state.sessionPollFailures,
      stationStatus: this.state.stationStatus,
      lease: this.state.lease ? { ...this.state.lease } : null,
      browser: { ...this.state.browser },
      relayPort: this.state.relayPort,
      relayStats: this.relay ? { ...this.relay.stats } : null,
      halted: this.halted,
      stopped: this.stopped,
      sessionDescriptorPath: this.config.sessionDescriptorPath,
      lockPath: this.config.lockPath,
    };
  }
}

export function createRunner(options) {
  return new StationRunner(options);
}
