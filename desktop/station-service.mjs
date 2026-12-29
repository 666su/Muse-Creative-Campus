// Main-process service behind the shared account-station admin console.
//
// All privileged calls (admin bearer token, local operator member token,
// station runner secrets) stay in the Electron main process. The renderer only
// receives the sanitized results of these methods through IPC. The service
// talks to the in-process control plane over loopback HTTP using its documented
// API, and supervises the per-station runner processes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRunnerSupervisor, defaultInitialUrlFor } from './station-runner.mjs';

const SERVICE_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const STATION_PATCH_KEYS = ['label', 'accountLabel', 'expectedIp', 'accountSecret', 'proxyUrl', 'status', 'enabled'];

function errorText(res) {
  const data = res?.data;
  if (data && typeof data === 'object') {
    if (typeof data.message === 'string' && data.message) return data.message;
    if (typeof data.error === 'string' && data.error) return data.error;
  }
  if (res?.error) return String(res.error);
  if (res?.status === 0) return '账号站控制面不可达';
  return `账号站返回 HTTP ${res?.status ?? '未知'}`;
}

export function createStationService({
  controlPlaneUrl,
  adminToken,
  userData,
  safeStorage,
  fetchImpl = globalThis.fetch,
  runner = null,
  randomUUID = crypto.randomUUID,
  timeoutMs = 8000,
  env = process.env,
} = {}) {
  if (!controlPlaneUrl) throw new Error('station service requires a control-plane URL');
  if (!adminToken) throw new Error('station service requires an admin token');
  if (!userData) throw new Error('station service requires a userData directory');
  const baseUrl = String(controlPlaneUrl).replace(/\/+$/, '');
  const root = path.resolve(String(userData));
  const operatorFile = path.join(root, 'account-station-operator.json');
  const supervisor = runner || createRunnerSupervisor({
    userData: root,
    controlPlaneUrl: baseUrl,
    safeStorage,
    env,
  });

  async function request(method, pathname, { token = null, body = undefined, headers = {} } = {}) {
    const init = {
      method,
      headers: {
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    };
    try {
      const res = await fetchImpl(`${baseUrl}${pathname}`, init);
      let text = '';
      try { text = await res.text(); } catch { text = ''; }
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      return { ok: Boolean(res.ok), status: Number(res.status) || 0, data };
    } catch (error) {
      return { ok: false, status: 0, data: null, error: String(error?.name || error?.message || 'network_error') };
    }
  }

  function admin(method, pathname, body = undefined) {
    return request(method, pathname, { token: adminToken, body });
  }

  // ---- local operator member (for the desktop borrow panel) -----------------

  function readOperatorFile() {
    try {
      const parsed = JSON.parse(fs.readFileSync(operatorFile, 'utf8'));
      if (parsed && typeof parsed.memberId === 'string' && typeof parsed.token === 'string' && parsed.token) {
        return { memberId: parsed.memberId, token: parsed.token, name: typeof parsed.name === 'string' ? parsed.name : '本机操作员' };
      }
    } catch { /* none yet */ }
    return null;
  }

  function writeOperatorFile(operator) {
    fs.mkdirSync(path.dirname(operatorFile), { recursive: true });
    const tmp = `${operatorFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(operator, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, operatorFile);
    try { fs.chmodSync(operatorFile, 0o600); } catch { /* best effort */ }
  }

  async function createOperator() {
    const created = await admin('POST', '/api/admin/members', { name: '本机操作员' });
    if (!created.ok || !created.data?.member?.id || !created.data?.token) {
      throw new Error(`无法创建本机操作员成员：${errorText(created)}`);
    }
    const operator = { memberId: created.data.member.id, token: created.data.token, name: '本机操作员' };
    writeOperatorFile(operator);
    return operator;
  }

  async function verifyOperator(operator) {
    const me = await request('GET', '/api/leases/me', { token: operator.token });
    if (me.ok) return true;
    if (me.status === 401 || me.status === 403) return false;
    // Control plane transiently unavailable: keep the existing operator.
    return true;
  }

  async function ensureOperator({ forceNew = false } = {}) {
    if (!forceNew) {
      const existing = readOperatorFile();
      if (existing && await verifyOperator(existing)) return existing;
    }
    return createOperator();
  }

  async function operatorCall(method, pathname, body = undefined, headers = {}) {
    let operator = await ensureOperator();
    let res = await request(method, pathname, { token: operator.token, body, headers });
    if (res.status === 401) {
      operator = await ensureOperator({ forceNew: true });
      res = await request(method, pathname, { token: operator.token, body, headers });
    }
    return res;
  }

  // ---- runner lifecycle -----------------------------------------------------

  async function startRunnerForStation(station, { restart = false } = {}) {
    if (!station?.id) return null;
    if (station.status === 'disabled' || station.status === 'blocked') {
      return supervisor.stop(station.id);
    }
    const secret = await supervisor.getSecret(station.id);
    if (!secret || !secret.stationToken || !secret.proxyUrl) {
      const status = supervisor.status(station.id);
      if (!status.running) {
        supervisor.setSettings(station.id, {});
        return { ...status, error: status.error || '缺少号机令牌或静态代理，未启动号机进程。' };
      }
      return status;
    }
    if (restart) {
      return supervisor.restart({
        station,
        stationToken: secret.stationToken,
        proxyUrl: secret.proxyUrl,
        settings: supervisor.getSettings(station.id),
      });
    }
    if (supervisor.status(station.id).running) return supervisor.status(station.id);
    return supervisor.start({
      station,
      stationToken: secret.stationToken,
      proxyUrl: secret.proxyUrl,
      settings: supervisor.getSettings(station.id),
    });
  }

  async function syncRunners() {
    const stationsRes = await admin('GET', '/api/admin/stations');
    if (!stationsRes.ok || !Array.isArray(stationsRes.data?.stations)) return;
    for (const station of stationsRes.data.stations) {
      try {
        if (station.status === 'disabled' || station.status === 'blocked') {
          if (supervisor.status(station.id).running) await supervisor.stop(station.id);
          continue;
        }
        if (await supervisor.hasCompleteSecret(station.id)) {
          await startRunnerForStation(station, { restart: false });
        }
      } catch { /* one bad station must not block the rest */ }
    }
  }

  async function start() {
    try { await ensureOperator(); } catch { /* surfaced when borrowing */ }
    try { await syncRunners(); } catch { /* control plane unavailable is shown in overview */ }
  }

  // ---- overview / admin operations -----------------------------------------

  async function overview() {
    const [statusRes, stationsRes, membersRes, queueRes, leasesRes, auditRes] = await Promise.all([
      request('GET', '/api/status'),
      admin('GET', '/api/admin/stations'),
      admin('GET', '/api/admin/members'),
      admin('GET', '/api/admin/queue'),
      admin('GET', '/api/admin/leases?state=all'),
      admin('GET', '/api/admin/audit?limit=60'),
    ]);
    if (!stationsRes.ok || !membersRes.ok || !queueRes.ok || !leasesRes.ok || !auditRes.ok) {
      const failed = [stationsRes, membersRes, queueRes, leasesRes, auditRes].find((r) => !r.ok);
      return { ok: false, error: errorText(failed), status: failed?.status ?? 0 };
    }
    const stations = (stationsRes.data.stations || []).map((station) => ({
      ...station,
      runner: supervisor.status(station.id),
    }));
    const leases = leasesRes.data.leases || [];
    const activeByMember = new Map();
    for (const lease of leases) {
      if (lease.state === 'active') activeByMember.set(lease.memberId, lease);
    }
    const members = (membersRes.data.members || []).map((member) => ({
      ...member,
      activeLease: activeByMember.get(member.id) || null,
    }));
    let operator = null;
    try {
      const op = readOperatorFile();
      if (op) operator = { memberId: op.memberId, name: op.name };
    } catch { /* ignore */ }
    return {
      ok: true,
      controlPlaneUrl: baseUrl,
      generatedAt: new Date().toISOString(),
      status: statusRes.ok ? statusRes.data : { generatedAt: null, services: {} },
      stations,
      members,
      queue: queueRes.data.queue || [],
      leases,
      activeLeases: leases.filter((lease) => lease.state === 'active'),
      audit: auditRes.data.entries || [],
      operator,
      browserPath: supervisor.detectBrowserPath(),
    };
  }

  async function createStation(input = {}) {
    const payload = {
      label: input.label,
      service: input.service,
      expectedIp: input.expectedIp,
    };
    if (input.accountLabel !== undefined && input.accountLabel !== null && input.accountLabel !== '') payload.accountLabel = input.accountLabel;
    if (input.accountSecret) payload.accountSecret = input.accountSecret;
    if (input.proxyUrl) payload.proxyUrl = input.proxyUrl;
    const res = await admin('POST', '/api/admin/stations', payload);
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    const station = res.data.station;
    const stationToken = res.data.stationToken;
    let secretError = null;
    try {
      await supervisor.saveSecret(station.id, {
        stationToken,
        proxyUrl: typeof input.proxyUrl === 'string' ? input.proxyUrl.trim() : '',
      });
    } catch (error) {
      secretError = String(error?.message || error);
    }
    supervisor.setSettings(station.id, {
      browserPath: typeof input.browserPath === 'string' ? input.browserPath.trim() : '',
      initialUrl: typeof input.initialUrl === 'string' ? input.initialUrl.trim() : defaultInitialUrlFor(station.service),
      ipCheckUrl: typeof input.ipCheckUrl === 'string' ? input.ipCheckUrl.trim() : '',
      browserMode: input.browserMode === 'always' ? 'always' : '',
      onReleaseProfile: input.onReleaseProfile === 'wipe' ? 'wipe' : '',
    });
    let runner = supervisor.status(station.id);
    if (!secretError && payload.proxyUrl) {
      try { runner = await startRunnerForStation(station, { restart: false }); } catch (error) {
        runner = { ...supervisor.status(station.id), error: String(error?.message || error) };
      }
    }
    return { ok: true, station, stationToken, runner, secretError };
  }

  async function updateStation(id, patch = {}) {
    const payload = {};
    for (const key of STATION_PATCH_KEYS) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) payload[key] = patch[key];
    }
    const runnerSettingsInput = patch && typeof patch.runnerSettings === 'object' && patch.runnerSettings !== null
      ? patch.runnerSettings
      : null;
    const runnerSettings = {};
    if (runnerSettingsInput) {
      for (const key of ['browserPath', 'initialUrl', 'ipCheckUrl', 'browserMode', 'onReleaseProfile', 'headless']) {
        if (Object.prototype.hasOwnProperty.call(runnerSettingsInput, key)) runnerSettings[key] = runnerSettingsInput[key];
      }
    }
    const hasRunnerSettings = Object.keys(runnerSettings).length > 0;
    if (Object.keys(payload).length === 0 && !hasRunnerSettings) return { ok: false, error: '没有可更新的字段。' };
    let station;
    if (Object.keys(payload).length > 0) {
      const res = await admin('PATCH', `/api/admin/stations/${encodeURIComponent(id)}`, payload);
      if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
      station = res.data.station;
    } else {
      const list = await admin('GET', '/api/admin/stations');
      if (!list.ok) return { ok: false, error: errorText(list), status: list.status };
      station = (list.data.stations || []).find((entry) => entry.id === id);
      if (!station) return { ok: false, error: '未找到该号机。' };
    }
    if (hasRunnerSettings) {
      try { supervisor.setSettings(id, runnerSettings); } catch (error) {
        return { ok: false, error: String(error?.message || error) };
      }
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'proxyUrl')) {
      const nextProxy = typeof payload.proxyUrl === 'string' ? payload.proxyUrl.trim() : '';
      try { await supervisor.saveSecret(id, { proxyUrl: nextProxy }); } catch { /* reported via runner */ }
    }
    const disabling = payload.status === 'disabled' || payload.enabled === false;
    let runner;
    try {
      runner = disabling
        ? await supervisor.stop(id)
        : await startRunnerForStation(station, { restart: Boolean(
          payload.expectedIp !== undefined
          || payload.proxyUrl !== undefined
          || payload.status !== undefined
          || payload.enabled !== undefined
          || hasRunnerSettings,
        ) });
    } catch (error) {
      runner = { ...supervisor.status(id), error: String(error?.message || error) };
    }
    return { ok: true, station, runner };
  }

  async function rotateStationToken(id) {
    const res = await admin('POST', `/api/admin/stations/${encodeURIComponent(id)}/rotate-token`);
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    const station = res.data.station;
    const stationToken = res.data.stationToken;
    try { await supervisor.saveSecret(id, { stationToken }); } catch { /* reported via runner */ }
    let runner;
    try { runner = await startRunnerForStation(station, { restart: true }); } catch (error) {
      runner = { ...supervisor.status(id), error: String(error?.message || error) };
    }
    return { ok: true, station, stationToken, runner };
  }

  async function restartRunner(id) {
    const stationsRes = await admin('GET', '/api/admin/stations');
    if (!stationsRes.ok) return { ok: false, error: errorText(stationsRes) };
    const station = (stationsRes.data.stations || []).find((entry) => entry.id === id);
    if (!station) return { ok: false, error: '未找到该号机。' };
    if (station.status === 'disabled' || station.status === 'blocked') {
      return { ok: false, error: station.status === 'blocked' ? '号机已阻断，请先重置校验并检查静态代理出口 IP。' : '号机已停用，请先启用。' };
    }
    if (!(await supervisor.hasCompleteSecret(id))) {
      return { ok: false, error: '缺少号机令牌或静态代理，请轮换令牌并重新填写静态代理。' };
    }
    try {
      const runner = await startRunnerForStation(station, { restart: true });
      return { ok: true, runner };
    } catch (error) {
      return { ok: false, error: String(error?.message || error) };
    }
  }

  async function createMember(name) {
    const res = await admin('POST', '/api/admin/members', { name });
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    return { ok: true, member: res.data.member, token: res.data.token };
  }

  async function updateMember(id, patch = {}) {
    const payload = {};
    if (Object.prototype.hasOwnProperty.call(patch, 'name')) payload.name = patch.name;
    if (Object.prototype.hasOwnProperty.call(patch, 'enabled')) payload.enabled = Boolean(patch.enabled);
    if (Object.keys(payload).length === 0) return { ok: false, error: '没有可更新的字段。' };
    const res = await admin('PATCH', `/api/admin/members/${encodeURIComponent(id)}`, payload);
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    return { ok: true, member: res.data.member };
  }

  async function forceRelease(leaseId) {
    const res = await admin('POST', `/api/admin/leases/${encodeURIComponent(leaseId)}/force-release`);
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    return { ok: true, ...res.data };
  }

  // ---- local borrow flow ----------------------------------------------------

  function enrichLease(lease) {
    if (!lease || !lease.station?.id) return lease || null;
    return { ...lease, runner: supervisor.status(lease.station.id) };
  }

  async function borrowStatus() {
    const res = await operatorCall('GET', '/api/leases/me');
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    return {
      ok: true,
      lease: enrichLease(res.data.lease),
      waitingTickets: Array.isArray(res.data.waitingTickets) ? res.data.waitingTickets : [],
      serverTime: res.data.serverTime || null,
    };
  }

  async function borrow({ service, purpose } = {}) {
    const cleanService = typeof service === 'string' ? service.trim().toLowerCase() : '';
    const cleanPurpose = typeof purpose === 'string' ? purpose.trim() : '';
    if (!SERVICE_RE.test(cleanService)) return { ok: false, error: '请选择有效的服务（如 google / microsoft / github）。' };
    if (!cleanPurpose || cleanPurpose.length > 500) return { ok: false, error: '请填写用途（1–500 个字符）。' };
    const res = await operatorCall('POST', '/api/leases', { service: cleanService, purpose: cleanPurpose }, {
      'idempotency-key': randomUUID(),
    });
    if (!res.ok && res.status !== 202) {
      const code = res.data?.error;
      const message = code === 'member_has_active_lease'
        ? '本机已有正在使用的共享账号，请先归还或等待租约到期。'
        : errorText(res);
      return { ok: false, error: message, code: code || null, status: res.status };
    }
    return {
      ok: true,
      status: res.status,
      ...res.data,
      lease: enrichLease(res.data.lease),
    };
  }

  async function renew(leaseId) {
    const res = await operatorCall('POST', `/api/leases/${encodeURIComponent(leaseId)}/renew`);
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    return { ok: true, ...res.data, lease: enrichLease(res.data.lease) };
  }

  async function release(leaseId) {
    const res = await operatorCall('POST', `/api/leases/${encodeURIComponent(leaseId)}/release`);
    if (!res.ok) return { ok: false, error: errorText(res), status: res.status };
    return { ok: true, ...res.data };
  }

  async function shutdown({ sync = true } = {}) {
    try { await supervisor.stopAll({ sync }); } catch { /* ignore */ }
  }

  return {
    start,
    shutdown,
    syncRunners,
    overview,
    createStation,
    updateStation,
    rotateStationToken,
    restartRunner,
    createMember,
    updateMember,
    forceRelease,
    borrowStatus,
    borrow,
    renew,
    release,
    supervisor,
    controlPlaneUrl: baseUrl,
  };
}
