import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from '../src/app.js';
import { hashToken } from '../src/security.js';
import { stationConfigAad } from '../src/vault.js';

const ADMIN_TOKEN = 'test-admin-token-not-a-real-credential';
const LEASE_TTL_MS = 10 * 60 * 1000;
const LEASE_MAX_TTL_MS = 60 * 60 * 1000;
const IP_FRESH_MS = 5 * 60 * 1000;

const idem = (label = 'key') => `${label}-${randomUUID()}`;
const ip = (n) => `203.0.113.${n}`;
const altIp = (n) => `198.51.100.${n}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class FakeClock {
  constructor() {
    this.now = Date.UTC(2026, 0, 15, 12, 0, 0);
  }
  advance(ms) {
    this.now += ms;
  }
}

function createEnv() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-station-test-'));
  return { dataDir, clock: new FakeClock(), api: null };
}

async function launch(env, { sweepIntervalMs = 0, ...extra } = {}) {
  const server = createServer({
    dataDir: env.dataDir,
    adminToken: ADMIN_TOKEN,
    now: () => env.clock.now,
    sweepIntervalMs,
    leaseTtlMs: LEASE_TTL_MS,
    leaseMaxTtlMs: LEASE_MAX_TTL_MS,
    ipFreshMs: IP_FRESH_MS,
    ...extra,
  });
  await new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError);
      resolve();
    });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = {
    server,
    base,
    app: server.app,
    engine: server.app.engine,
    store: server.app.store,
    async req(method, pathname, { token, body, headers } = {}) {
      const requestHeaders = { ...(headers || {}) };
      if (token !== undefined && token !== null) requestHeaders.Authorization = `Bearer ${token}`;
      if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';
      const response = await fetch(base + pathname, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let json = null;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return { status: response.status, body: json, text, headers: response.headers };
    },
  };
  api.admin = (method, pathname, { body, headers } = {}) =>
    api.req(method, pathname, { token: ADMIN_TOKEN, body, headers });
  return api;
}

async function shutdown(api) {
  if (!api) return;
  const { server } = api;
  if (server.listening) {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
      server.closeAllConnections?.();
    });
  }
  api.app.close();
}

async function disposeEnv(env) {
  try {
    if (env.api) await shutdown(env.api);
  } finally {
    env.api = null;
    try {
      fs.rmSync(env.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      /* ignore temp cleanup errors */
    }
  }
}

async function waitFor(predicate, { timeoutMs = 2500, intervalMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let value = false;
    try {
      value = await predicate();
    } catch {
      value = false;
    }
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await sleep(intervalMs);
  }
}

async function createMember(api, name) {
  const response = await api.admin('POST', '/api/admin/members', { body: { name } });
  assert.equal(response.status, 201, response.text);
  assert.ok(response.body.token, 'member token must be returned once');
  return { id: response.body.member.id, name: response.body.member.name, token: response.body.token };
}

async function createStation(api, { label, service = 'google', expectedIp, accountLabel, accountSecret, proxyUrl }) {
  const body = { label, service, expectedIp };
  if (accountLabel !== undefined) body.accountLabel = accountLabel;
  if (accountSecret !== undefined) body.accountSecret = accountSecret;
  if (proxyUrl !== undefined) body.proxyUrl = proxyUrl;
  const response = await api.admin('POST', '/api/admin/stations', { body });
  assert.equal(response.status, 201, response.text);
  return {
    id: response.body.station.id,
    label,
    service,
    expectedIp,
    token: response.body.stationToken,
    station: response.body.station,
  };
}

async function heartbeat(api, station, observedIp) {
  return api.req('POST', `/api/stations/${station.id}/heartbeat`, {
    token: station.token,
    body: { observedIp, agentVersion: 'test-agent/1.0' },
  });
}

async function verifiedStation(api, options) {
  const station = await createStation(api, options);
  const response = await heartbeat(api, station, station.expectedIp);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.station.status, 'active');
  return { ...station, station: response.body.station };
}

async function directLease(api, member, { service = 'google', purpose = 'test purpose', key = idem() } = {}) {
  return api.req('POST', '/api/leases', {
    token: member.token,
    body: { service, purpose },
    headers: { 'Idempotency-Key': key },
  });
}

async function pollTicket(api, member, ticketId) {
  return api.req('GET', `/api/leases/ticket/${ticketId}`, { token: member.token });
}

// ---------------------------------------------------------------------------
// 1. FIFO queue, release promotion, no double assignment
// ---------------------------------------------------------------------------
test('1. four busy Google stations queue the next requests FIFO; release assigns next; race never double-assigns', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    const api = env.api;
    const members = [];
    for (let i = 0; i < 8; i += 1) {
      members.push(await createMember(api, `agent-${String(i + 1).padStart(2, '0')}`));
    }
    for (let i = 0; i < 4; i += 1) {
      await verifiedStation(api, { label: `Google ${i + 1}`, expectedIp: ip(10 + i) });
    }

    const leases = [];
    for (let i = 0; i < 4; i += 1) {
      const response = await directLease(api, members[i], { purpose: `job ${i + 1}`, key: `t1-direct-${i}` });
      assert.equal(response.status, 201, response.text);
      assert.equal(response.body.lease.state, 'active');
      assert.equal(response.body.lease.memberId, members[i].id);
      assert.equal(response.body.station.service, 'google');
      assert.match(response.body.leaseToken, /^lease_/);
      leases.push(response.body.lease);
    }
    assert.equal(new Set(leases.map((lease) => lease.stationId)).size, 4, 'four distinct stations');

    const fifth = await directLease(api, members[4], { purpose: 'fifth job', key: 't1-wait-5' });
    assert.equal(fifth.status, 202, fifth.text);
    assert.equal(fifth.body.state, 'waiting');
    assert.equal(fifth.body.position, 1);
    assert.ok(!('leaseToken' in fifth.body));

    const sixth = await directLease(api, members[5], { purpose: 'sixth job', key: 't1-wait-6' });
    assert.equal(sixth.status, 202, sixth.text);
    assert.equal(sixth.body.position, 2);

    const statusBusy = await api.req('GET', '/api/status');
    assert.equal(statusBusy.body.services.google.queueLength, 2);

    const release1 = await api.req('POST', `/api/leases/${leases[0].id}/release`, { token: members[0].token });
    assert.equal(release1.status, 200, release1.text);
    assert.equal(release1.body.lease.state, 'released');

    const poll5 = await pollTicket(api, members[4], fifth.body.ticketId);
    assert.equal(poll5.status, 200, poll5.text);
    assert.equal(poll5.body.state, 'assigned');
    assert.equal(poll5.body.position, null);
    assert.equal(poll5.body.station.id, leases[0].stationId, 'freed station goes to the first waiter');
    assert.equal(poll5.body.lease.memberId, members[4].id);
    assert.match(poll5.body.leaseToken, /^lease_/);

    const poll6a = await pollTicket(api, members[5], sixth.body.ticketId);
    assert.equal(poll6a.body.state, 'waiting');
    assert.equal(poll6a.body.position, 1, 'second waiter moves up to position 1');

    const release2 = await api.req('POST', `/api/leases/${leases[1].id}/release`, { token: members[1].token });
    assert.equal(release2.status, 200, release2.text);
    const poll6b = await pollTicket(api, members[5], sixth.body.ticketId);
    assert.equal(poll6b.body.state, 'assigned');
    assert.equal(poll6b.body.station.id, leases[1].stationId);
    assert.equal(poll6b.body.lease.memberId, members[5].id);
    assert.match(poll6b.body.leaseToken, /^lease_/);

    let activeRows = api.store.all("SELECT * FROM leases WHERE state = 'active'");
    assert.equal(activeRows.length, 4);
    assert.equal(new Set(activeRows.map((row) => row.station_id)).size, 4);
    assert.equal(new Set(activeRows.map((row) => row.member_id)).size, 4);

    // One freshly freed station, two simultaneous requests: exactly one 201 and one 202.
    const release3 = await api.req('POST', `/api/leases/${leases[2].id}/release`, { token: members[2].token });
    assert.equal(release3.status, 200, release3.text);
    const [raceA, raceB] = await Promise.all([
      directLease(api, members[6], { key: 't1-race-7', purpose: 'race 7' }),
      directLease(api, members[7], { key: 't1-race-8', purpose: 'race 8' }),
    ]);
    assert.deepEqual(
      [raceA.status, raceB.status].sort((a, b) => a - b),
      [201, 202],
      'exactly one racer may win the station',
    );
    const loser = raceA.status === 202 ? raceA : raceB;
    assert.equal(loser.body.state, 'waiting');
    assert.equal(loser.body.position, 1);

    activeRows = api.store.all("SELECT * FROM leases WHERE state = 'active'");
    assert.equal(activeRows.length, 4);
    assert.equal(new Set(activeRows.map((row) => row.station_id)).size, 4);
    assert.equal(new Set(activeRows.map((row) => row.member_id)).size, 4);
    const adminActive = await api.admin('GET', '/api/admin/leases?state=active');
    assert.equal(adminActive.status, 200);
    assert.equal(adminActive.body.leases.length, 4);
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 2. Idempotency and one waiting ticket per member/service
// ---------------------------------------------------------------------------
test('2. duplicate POST /api/leases with the same Idempotency-Key returns the same ticket and never adds a queue entry', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    const api = env.api;
    await verifiedStation(api, { label: 'Google 1', expectedIp: ip(20) });
    const holder = await createMember(api, 'holder');
    const waiter = await createMember(api, 'waiter');

    const held = await directLease(api, holder, { key: 't2-holder' });
    assert.equal(held.status, 201, held.text);

    const key = 't2-duplicate';
    const first = await directLease(api, waiter, { key, purpose: 'queued task' });
    assert.equal(first.status, 202, first.text);
    assert.equal(first.body.state, 'waiting');
    assert.equal(first.body.position, 1);

    const second = await directLease(api, waiter, { key, purpose: 'different body is ignored on replay' });
    assert.equal(second.status, 202, second.text);
    assert.equal(second.body.ticketId, first.body.ticketId);
    assert.equal(second.body.position, 1);
    assert.equal(second.body.replayed, true);
    assert.equal(second.body.purpose, 'queued task');

    // A different idempotency key for the same member/service reuses the waiting ticket.
    const otherKey = await directLease(api, waiter, { key: 't2-other-key', purpose: 'same service again' });
    assert.equal(otherKey.status, 202, otherKey.text);
    assert.equal(otherKey.body.ticketId, first.body.ticketId);
    assert.equal(otherKey.body.reused, true);
    assert.equal(otherKey.body.position, 1);

    const queue = await api.admin('GET', '/api/admin/queue');
    assert.equal(queue.body.queue.length, 1, 'only one waiting entry exists');
    assert.equal(queue.body.queue[0].memberId, waiter.id);
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM tickets WHERE member_id = ?', waiter.id).c, 1);

    const released = await api.req('POST', `/api/leases/${held.body.lease.id}/release`, { token: holder.token });
    assert.equal(released.status, 200, released.text);

    const poll = await pollTicket(api, waiter, first.body.ticketId);
    assert.equal(poll.body.state, 'assigned');
    assert.match(poll.body.leaseToken, /^lease_/);

    // Replaying the original key after assignment returns the same ticket, but no token a second time.
    const replay = await directLease(api, waiter, { key, purpose: 'queued task' });
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.body.ticketId, first.body.ticketId);
    assert.equal(replay.body.state, 'assigned');
    assert.equal(replay.body.replayed, true);
    assert.ok(!('leaseToken' in replay.body));
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM tickets WHERE member_id = ?', waiter.id).c, 1);

    // Member already holds an active lease: a brand new key must be rejected, not queued.
    const conflict = await directLease(api, waiter, { key: 't2-brand-new', purpose: 'second lease' });
    assert.equal(conflict.status, 409, conflict.text);
    assert.equal(conflict.body.error, 'member_has_active_lease');
    assert.equal(api.store.all("SELECT * FROM leases WHERE state = 'active'").length, 1);
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 3. Lease token delivered once; auth; ownership
// ---------------------------------------------------------------------------
test('3. lease token is delivered exactly once; member auth and lease ownership are enforced', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    const api = env.api;
    await verifiedStation(api, { label: 'Google A', expectedIp: ip(30) });
    await verifiedStation(api, { label: 'Google B', expectedIp: ip(31) });
    const ownerA = await createMember(api, 'owner-a');
    const ownerB = await createMember(api, 'owner-b');
    const ownerC = await createMember(api, 'owner-c');

    // Direct grant: token appears in the 201 only and is never stored in plaintext.
    const keyA = 't3-a';
    const directA = await directLease(api, ownerA, { key: keyA, purpose: 'direct work' });
    assert.equal(directA.status, 201, directA.text);
    const leaseA = directA.body.lease;
    const ticketA = directA.body.ticketId;
    const tokenA = directA.body.leaseToken;
    assert.match(tokenA, /^lease_/);
    let row = api.store.get('SELECT * FROM leases WHERE id = ?', leaseA.id);
    assert.equal(row.token_hash, hashToken(tokenA));
    assert.equal(row.token_delivered, 1);
    assert.equal(row.token_enc, null);
    assert.equal(row.token_iv, null);
    assert.equal(row.token_tag, null);
    assert.ok(!JSON.stringify(row).includes(tokenA));

    const replayA = await directLease(api, ownerA, { key: keyA, purpose: 'direct work' });
    assert.equal(replayA.status, 200, replayA.text);
    assert.equal(replayA.body.ticketId, ticketA);
    assert.equal(replayA.body.lease.id, leaseA.id);
    assert.equal(replayA.body.replayed, true);
    assert.ok(!('leaseToken' in replayA.body), 'replay must not re-expose leaseToken');

    const pollA = await pollTicket(api, ownerA, ticketA);
    assert.equal(pollA.status, 200, pollA.text);
    assert.equal(pollA.body.state, 'assigned');
    assert.ok(!('leaseToken' in pollA.body), 'poll after delivery must omit leaseToken');

    // Auth and ownership checks.
    assert.equal((await api.req('GET', `/api/leases/ticket/${ticketA}`)).status, 401);
    assert.equal((await api.req('GET', `/api/leases/ticket/${ticketA}`, { token: 'mbr_not-a-real-token' })).status, 401);
    assert.equal((await api.req('POST', `/api/leases/${leaseA.id}/renew`)).status, 401);
    assert.equal((await api.req('POST', `/api/leases/${leaseA.id}/release`)).status, 401);
    assert.equal((await api.req('POST', `/api/leases/${leaseA.id}/renew`, { token: ownerB.token })).status, 403);
    assert.equal((await api.req('POST', `/api/leases/${leaseA.id}/release`, { token: ownerB.token })).status, 403);
    assert.equal((await pollTicket(api, ownerB, ticketA)).status, 403);

    const renewA = await api.req('POST', `/api/leases/${leaseA.id}/renew`, { token: ownerA.token });
    assert.equal(renewA.status, 200, renewA.text);
    assert.ok(!('leaseToken' in renewA.body));
    assert.ok(!('leaseToken' in renewA.body.lease));

    // Queued assignment: ownerB takes station B, ownerC queues; releasing B assigns C.
    const directB = await directLease(api, ownerB, { key: 't3-b', purpose: 'work b' });
    assert.equal(directB.status, 201, directB.text);
    const queuedC = await directLease(api, ownerC, { key: 't3-c', purpose: 'queued work' });
    assert.equal(queuedC.status, 202, queuedC.text);
    assert.equal(queuedC.body.position, 1);
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM leases WHERE ticket_id = ?', queuedC.body.ticketId).c, 0);

    const releasedB = await api.req('POST', `/api/leases/${directB.body.lease.id}/release`, { token: ownerB.token });
    assert.equal(releasedB.status, 200, releasedB.text);

    let pendingC = api.store.get('SELECT * FROM leases WHERE ticket_id = ?', queuedC.body.ticketId);
    assert.ok(pendingC, 'C must be assigned after B releases');
    assert.equal(pendingC.state, 'active');
    assert.equal(pendingC.token_delivered, 0);
    assert.ok(pendingC.token_enc && pendingC.token_iv && pendingC.token_tag, 'queued token is encrypted until first delivery');
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM leases WHERE state = ?', 'active').c, 2, 'A and C are active');

    // Two simultaneous first polls: one and only one receives leaseToken.
    const [pollC1, pollC2] = await Promise.all([
      pollTicket(api, ownerC, queuedC.body.ticketId),
      pollTicket(api, ownerC, queuedC.body.ticketId),
    ]);
    assert.equal(pollC1.status, 200, pollC1.text);
    assert.equal(pollC2.status, 200, pollC2.text);
    const withToken = [pollC1, pollC2].filter((response) => 'leaseToken' in response.body);
    assert.equal(withToken.length, 1, 'token delivery is atomic');
    const tokenC = withToken[0].body.leaseToken;
    assert.match(tokenC, /^lease_/);
    for (const response of [pollC1, pollC2]) {
      assert.equal(response.body.state, 'assigned');
      assert.equal(response.body.lease.state, 'active');
      assert.equal(response.body.station.service, 'google');
      if (response !== withToken[0]) assert.ok(!('leaseToken' in response.body));
    }

    pendingC = api.store.get('SELECT * FROM leases WHERE id = ?', pendingC.id);
    assert.equal(pendingC.token_hash, hashToken(tokenC));
    assert.equal(pendingC.token_delivered, 1);
    assert.equal(pendingC.token_enc, null);
    assert.equal(pendingC.token_iv, null);
    assert.equal(pendingC.token_tag, null);

    const pollC3 = await pollTicket(api, ownerC, queuedC.body.ticketId);
    assert.ok(!('leaseToken' in pollC3.body));
    const replayC = await directLease(api, ownerC, { key: 't3-c', purpose: 'queued work' });
    assert.equal(replayC.status, 200, replayC.text);
    assert.equal(replayC.body.ticketId, queuedC.body.ticketId);
    assert.ok(!('leaseToken' in replayC.body));
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 4. Renew, auto-expiry sweep, max TTL
// ---------------------------------------------------------------------------
test('4. renew extends by 10 minutes up to 60 minutes; background sweep expires and promotes FIFO', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env, { sweepIntervalMs: 20 });
    const api = env.api;
    const station1 = await verifiedStation(api, { label: 'Google A', expectedIp: ip(40) });
    const station2 = await verifiedStation(api, { label: 'Google B', expectedIp: ip(41) });
    const ownerA = await createMember(api, 'renew-a');
    const ownerB = await createMember(api, 'expire-b');
    const ownerC = await createMember(api, 'next-c');

    const t0 = env.clock.now;
    const grantA = await directLease(api, ownerA, { key: 't4-a' });
    const grantB = await directLease(api, ownerB, { key: 't4-b' });
    assert.equal(grantA.status, 201, grantA.text);
    assert.equal(grantB.status, 201, grantB.text);
    const leaseA = grantA.body.lease;
    const leaseB = grantB.body.lease;
    assert.equal(Date.parse(leaseA.createdAt), t0);
    assert.equal(Date.parse(leaseA.expiresAt) - t0, LEASE_TTL_MS);
    assert.equal(Date.parse(leaseB.expiresAt) - t0, LEASE_TTL_MS);

    const queuedC = await directLease(api, ownerC, { key: 't4-c', purpose: 'wait for expiry' });
    assert.equal(queuedC.status, 202, queuedC.text);
    assert.equal(queuedC.body.position, 1);

    // Renew A at +4 min: expiry moves from +10 min to +20 min from created_at.
    env.clock.advance(4 * 60 * 1000);
    const renew1 = await api.req('POST', `/api/leases/${leaseA.id}/renew`, { token: ownerA.token });
    assert.equal(renew1.status, 200, renew1.text);
    assert.equal(renew1.body.extended, true);
    assert.equal(renew1.body.atMaxTtl, false);
    assert.equal(Date.parse(renew1.body.lease.expiresAt), t0 + 20 * 60 * 1000);
    assert.equal(Date.parse(renew1.body.lease.lastRenewedAt), env.clock.now);

    // Refresh both stations' IP verification at +6 min (real runners heartbeat well
    // inside the 5-minute window), so the station freed at +10 min is still eligible.
    env.clock.advance(2 * 60 * 1000);
    for (const station of [station1, station2]) {
      const hb = await heartbeat(api, station, station.expectedIp);
      assert.equal(hb.status, 200, hb.text);
      assert.equal(hb.body.assignedLeases, 0);
    }

    // Jump past B's expiry. The background timer alone must expire B and assign C.
    env.clock.advance(4 * 60 * 1000 + 1000);
    await waitFor(() => api.store.getLeaseById(leaseB.id)?.state === 'expired');
    assert.equal(api.store.getTicketById(grantB.body.ticketId).state, 'expired');
    await waitFor(() => {
      const lease = api.store.get('SELECT * FROM leases WHERE member_id = ? AND state = ?', ownerC.id, 'active');
      return Boolean(lease);
    });
    const leaseC = api.store.get('SELECT * FROM leases WHERE member_id = ? AND state = ?', ownerC.id, 'active');
    assert.equal(leaseC.station_id, leaseB.stationId, 'C gets the station freed by B expiry');
    assert.equal(leaseC.ticket_id, queuedC.body.ticketId);
    assert.equal(leaseC.token_delivered, 0, 'queued lease token waits encrypted for first poll');
    assert.equal(api.store.getLeaseById(leaseA.id).state, 'active', 'A is still active after renewal');
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM leases WHERE state = ?', 'active').c, 2);

    const renewA = () => api.req('POST', `/api/leases/${leaseA.id}/renew`, { token: ownerA.token });

    env.clock.advance(4 * 60 * 1000); // +14m1s, A expires at +20m
    let renewal = await renewA();
    assert.equal(renewal.status, 200, renewal.text);
    assert.equal(Date.parse(renewal.body.lease.expiresAt), t0 + 30 * 60 * 1000);
    assert.equal(renewal.body.extended, true);
    assert.equal(renewal.body.atMaxTtl, false);

    env.clock.advance(10 * 60 * 1000); // +24m1s
    renewal = await renewA();
    assert.equal(renewal.status, 200, renewal.text);
    assert.equal(Date.parse(renewal.body.lease.expiresAt), t0 + 40 * 60 * 1000);
    assert.equal(renewal.body.extended, true);

    env.clock.advance(10 * 60 * 1000); // +34m1s
    renewal = await renewA();
    assert.equal(renewal.status, 200, renewal.text);
    assert.equal(Date.parse(renewal.body.lease.expiresAt), t0 + 50 * 60 * 1000);

    env.clock.advance(10 * 60 * 1000); // +44m1s: reaches the 60-minute cap
    renewal = await renewA();
    assert.equal(renewal.status, 200, renewal.text);
    assert.equal(Date.parse(renewal.body.lease.expiresAt), t0 + LEASE_MAX_TTL_MS);
    assert.equal(renewal.body.extended, true);
    assert.equal(renewal.body.atMaxTtl, true);

    env.clock.advance(5 * 60 * 1000); // +49m1s: renewing again cannot exceed the cap
    renewal = await renewA();
    assert.equal(renewal.status, 200, renewal.text);
    assert.equal(Date.parse(renewal.body.lease.expiresAt), t0 + LEASE_MAX_TTL_MS);
    assert.equal(renewal.body.extended, false);
    assert.equal(renewal.body.atMaxTtl, true);

    // Past the hard cap, the background timer expires A (no HTTP request needed to trigger it).
    env.clock.advance(11 * 60 * 1000); // +60m1s
    await waitFor(() => api.store.getLeaseById(leaseA.id)?.state === 'expired');
    assert.equal(api.store.getTicketById(grantA.body.ticketId).state, 'expired');
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM leases WHERE state = ?', 'active').c, 0);

    const lateRenew = await renewA();
    assert.equal(lateRenew.status, 409, lateRenew.text);
    assert.equal(lateRenew.body.error, 'lease_not_active');
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 5. IP guard
// ---------------------------------------------------------------------------
test('5. stations need a fresh matching heartbeat; mismatch blocks and revokes; no fallback IP; admin reset recovers', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    const api = env.api;
    const ownerA = await createMember(api, 'agent-a');
    const ownerB = await createMember(api, 'agent-b');
    const OLD_IP = ip(50);
    const WRONG_IP = altIp(50);
    const NEW_IP = ip(51);

    const station = await createStation(api, {
      label: 'Google IP Guard',
      expectedIp: OLD_IP,
      accountLabel: 'guard@example.test',
      accountSecret: 'dummy-secret-ip-guard',
      proxyUrl: 'http://user:pass@203.0.113.200:8080',
    });
    assert.equal(station.station.status, 'unconfigured');

    // 1) No heartbeat -> no assignment, even though an unconfigured station exists.
    const queuedA = await directLease(api, ownerA, { key: 't5-a', purpose: 'guard test' });
    assert.equal(queuedA.status, 202, queuedA.text);
    assert.equal(queuedA.body.state, 'waiting');
    assert.equal(queuedA.body.position, 1);
    let publicStatus = await api.req('GET', '/api/status');
    assert.equal(publicStatus.body.services.google.stations.find((s) => s.id === station.id).state, 'waiting');
    assert.equal(publicStatus.body.services.google.queueLength, 1);

    // 2) Matching heartbeat -> active + fresh + promotion of the waiting ticket.
    let hb = await heartbeat(api, station, OLD_IP);
    assert.equal(hb.status, 200, hb.text);
    assert.equal(hb.body.verified, true);
    assert.equal(hb.body.station.status, 'active');
    assert.equal(hb.body.station.assignable, true);
    assert.equal(hb.body.station.heartbeatFresh, true);
    assert.equal(hb.body.assignedLeases, 1);

    const pollA = await pollTicket(api, ownerA, queuedA.body.ticketId);
    assert.equal(pollA.body.state, 'assigned');
    assert.equal(pollA.body.station.id, station.id);
    const leaseA = pollA.body.lease;
    assert.match(pollA.body.leaseToken, /^lease_/);

    const queuedB = await directLease(api, ownerB, { key: 't5-b', purpose: 'waiting behind' });
    assert.equal(queuedB.status, 202, queuedB.text);
    assert.equal(queuedB.body.position, 1);

    // 3) Mismatch heartbeat: block station, revoke A's lease, B stays waiting, no assignment.
    const mismatch = await heartbeat(api, station, WRONG_IP);
    assert.equal(mismatch.status, 409, mismatch.text);
    assert.equal(mismatch.body.error, 'ip_mismatch');
    assert.equal(mismatch.body.station.status, 'blocked');
    assert.equal(mismatch.body.station.observedIp, WRONG_IP);
    assert.equal(mismatch.body.station.ipVerifiedAt, null);
    assert.equal(mismatch.body.revokedLeaseId, leaseA.id);
    assert.equal(mismatch.body.assignedLeases, 0, 'a blocked station is never used as a fallback');

    let leaseRow = api.store.getLeaseById(leaseA.id);
    assert.equal(leaseRow.state, 'revoked');
    assert.equal(leaseRow.end_reason, 'ip_mismatch');
    assert.equal(leaseRow.token_enc, null);
    const pollA2 = await pollTicket(api, ownerA, queuedA.body.ticketId);
    assert.equal(pollA2.body.state, 'expired');
    assert.equal(pollA2.body.lease.state, 'revoked');
    const pollB1 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.equal(pollB1.body.state, 'waiting');
    assert.equal(pollB1.body.position, 1);
    assert.equal(api.store.all("SELECT * FROM leases WHERE state = 'active'").length, 0);

    const adminStations = await api.admin('GET', '/api/admin/stations');
    const adminStation = adminStations.body.stations.find((s) => s.id === station.id);
    assert.equal(adminStation.status, 'blocked');
    assert.equal(adminStation.heartbeatFresh, false);
    assert.equal(adminStation.assignable, false);

    publicStatus = await api.req('GET', '/api/status');
    assert.equal(publicStatus.body.services.google.stations.find((s) => s.id === station.id).state, 'blocked');
    assert.equal(publicStatus.body.services.google.queueLength, 1);

    const sessionBlocked = await api.req('GET', `/api/stations/${station.id}/session`, { token: station.token });
    assert.equal(sessionBlocked.status, 200);
    assert.equal(sessionBlocked.body.state, 'free');
    assert.equal(sessionBlocked.body.lease, null);
    assert.equal(sessionBlocked.body.station.status, 'blocked');
    assert.equal(sessionBlocked.body.station.assignable, false);

    const audit = await api.admin('GET', '/api/admin/audit?limit=100');
    assert.ok(
      audit.body.entries.some((entry) => entry.action === 'station.ip_mismatch' && entry.result === 'blocked' && entry.target.id === station.id),
      'mismatch must be audited as an alert',
    );

    // 4) A blocked station cannot self-recover with a matching heartbeat.
    hb = await heartbeat(api, station, OLD_IP);
    assert.equal(hb.status, 409, hb.text);
    assert.equal(hb.body.error, 'station_blocked');
    assert.equal(api.store.getStationById(station.id).status, 'blocked');
    assert.equal((await pollTicket(api, ownerB, queuedB.body.ticketId)).body.position, 1);

    // 5) Admin changes expectedIp -> unconfigured; no verification, no assignment.
    let patch = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { expectedIp: NEW_IP } });
    assert.equal(patch.status, 200, patch.text);
    assert.equal(patch.body.station.status, 'unconfigured');
    assert.equal(patch.body.station.expectedIp, NEW_IP);
    assert.equal(patch.body.station.observedIp, null);
    assert.equal(patch.body.station.ipVerifiedAt, null);
    assert.equal(patch.body.station.assignable, false);
    assert.equal((await pollTicket(api, ownerB, queuedB.body.ticketId)).body.state, 'waiting');

    // Old IP is now a mismatch and blocks the station again; B still waits.
    hb = await heartbeat(api, station, OLD_IP);
    assert.equal(hb.status, 409, hb.text);
    assert.equal(hb.body.error, 'ip_mismatch');
    assert.equal(api.store.getStationById(station.id).status, 'blocked');
    assert.equal((await pollTicket(api, ownerB, queuedB.body.ticketId)).body.state, 'waiting');

    // 6) Admin reset -> unconfigured; still no assignment before a fresh heartbeat.
    patch = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { status: 'unconfigured' } });
    assert.equal(patch.status, 200, patch.text);
    assert.equal(patch.body.station.status, 'unconfigured');
    assert.equal(patch.body.station.assignable, false);
    assert.equal((await pollTicket(api, ownerB, queuedB.body.ticketId)).body.state, 'waiting');

    // 7) Recovery with a fresh heartbeat for the new expected IP -> active, B gets the station.
    hb = await heartbeat(api, station, NEW_IP);
    assert.equal(hb.status, 200, hb.text);
    assert.equal(hb.body.station.status, 'active');
    assert.equal(hb.body.station.observedIp, NEW_IP);
    assert.equal(hb.body.assignedLeases, 1);
    const pollB2 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.equal(pollB2.body.state, 'assigned');
    assert.equal(pollB2.body.station.id, station.id);
    assert.equal(pollB2.body.lease.memberId, ownerB.id);
    assert.match(pollB2.body.leaseToken, /^lease_/);

    const sessionInUse = await api.req('GET', `/api/stations/${station.id}/session`, { token: station.token });
    assert.equal(sessionInUse.status, 200);
    assert.equal(sessionInUse.body.state, 'in_use');
    assert.equal(sessionInUse.body.lease.id, pollB2.body.lease.id);
    assert.equal(sessionInUse.body.lease.memberId, ownerB.id);
    assert.equal(sessionInUse.body.lease.memberName, 'agent-b');
    assert.equal(sessionInUse.body.station.assignable, false);
    assert.ok(!('leaseToken' in sessionInUse.body));
    assert.ok(!('leaseToken' in sessionInUse.body.lease));
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 6. Persistence across restart
// ---------------------------------------------------------------------------
test('6. queue, active lease, vault key and delivered-once token semantics survive process restart without double assignment', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    let api = env.api;
    const ownerA = await createMember(api, 'persist-a');
    const ownerB = await createMember(api, 'persist-b');
    const ownerC = await createMember(api, 'persist-c');
    const station = await verifiedStation(api, {
      label: 'Persistent Google',
      expectedIp: ip(60),
      accountSecret: 'dummy-secret-persist',
      proxyUrl: 'socks5://user:pass@203.0.113.201:1080',
    });

    const grantA = await directLease(api, ownerA, { key: 't6-a' });
    assert.equal(grantA.status, 201, grantA.text);
    const leaseA = grantA.body.lease;
    const queuedB = await directLease(api, ownerB, { key: 't6-b', purpose: 'queued persists' });
    assert.equal(queuedB.status, 202, queuedB.text);
    assert.equal(queuedB.body.position, 1);
    const queuedC = await directLease(api, ownerC, { key: 't6-c', purpose: 'second in queue' });
    assert.equal(queuedC.status, 202, queuedC.text);
    assert.equal(queuedC.body.position, 2);

    assert.ok(fs.existsSync(path.join(env.dataDir, 'vault.key')));
    assert.equal(fs.statSync(path.join(env.dataDir, 'vault.key')).size, 32);

    // Keep the station's IP verification fresh across the restart, like a real runner would.
    env.clock.advance(6 * 60 * 1000);
    const refresh = await heartbeat(api, station, station.expectedIp);
    assert.equal(refresh.status, 200, refresh.text);
    assert.equal(refresh.body.assignedLeases, 0);

    await shutdown(api);
    env.api = null;

    // A's lease expired while the process was down; at +10m1s B should be assigned on startup sweep.
    env.clock.advance(4 * 60 * 1000 + 1000);
    env.api = await launch(env);
    api = env.api;

    assert.equal(api.store.getLeaseById(leaseA.id).state, 'expired');
    assert.equal(api.store.getTicketById(queuedB.body.ticketId).state, 'assigned');
    assert.equal(api.store.getTicketById(queuedC.body.ticketId).state, 'waiting');
    const activeAfterRestart = api.store.all("SELECT * FROM leases WHERE state = 'active'");
    assert.equal(activeAfterRestart.length, 1);
    assert.equal(activeAfterRestart[0].member_id, ownerB.id);
    assert.equal(activeAfterRestart[0].ticket_id, queuedB.body.ticketId);
    assert.equal(activeAfterRestart[0].station_id, station.id);

    // Station token and encrypted config survived with the vault key.
    const stations = await api.admin('GET', '/api/admin/stations');
    const stationAfterRestart = stations.body.stations.find((s) => s.id === station.id);
    assert.equal(stationAfterRestart.status, 'active');
    assert.equal(stationAfterRestart.configStatus.readable, true);
    assert.equal(stationAfterRestart.configStatus.accountSecretSet, true);
    assert.equal(stationAfterRestart.configStatus.proxyUrlSet, true);

    // Idempotency keys and the FIFO queue survived; C's retry returns the same ticket.
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM tickets WHERE state = ?', 'waiting').c, 1);
    const replayC = await directLease(api, ownerC, { key: 't6-c', purpose: 'second in queue' });
    assert.equal(replayC.status, 202, replayC.text);
    assert.equal(replayC.body.ticketId, queuedC.body.ticketId);
    assert.equal(replayC.body.replayed, true);
    assert.equal(replayC.body.position, 1);

    // B's token was encrypted on disk before the restart and is delivered on the first poll after it.
    const pollB1 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.equal(pollB1.body.state, 'assigned', pollB1.text);
    assert.equal(pollB1.body.station.id, station.id);
    assert.match(pollB1.body.leaseToken, /^lease_/);
    const tokenB = pollB1.body.leaseToken;
    const rowB = api.store.get('SELECT * FROM leases WHERE ticket_id = ?', queuedB.body.ticketId);
    assert.equal(rowB.token_hash, hashToken(tokenB));
    assert.equal(rowB.token_delivered, 1);
    assert.equal(rowB.token_enc, null);
    const pollB2 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.ok(!('leaseToken' in pollB2.body));

    // Restart again while B is active and C is waiting: still exactly one active lease, C still waiting.
    await shutdown(api);
    env.api = null;
    env.api = await launch(env);
    api = env.api;
    const activeSecondRestart = api.store.all("SELECT * FROM leases WHERE state = 'active'");
    assert.equal(activeSecondRestart.length, 1);
    assert.equal(activeSecondRestart[0].id, rowB.id);
    assert.equal(api.store.getTicketById(queuedC.body.ticketId).state, 'waiting');
    const statusAfter = await api.req('GET', '/api/status');
    assert.equal(statusAfter.body.services.google.queueLength, 1);

    // Releasing B hands the same station to C, FIFO, with a fresh encrypted-then-delivered token.
    const releaseB = await api.req('POST', `/api/leases/${rowB.id}/release`, { token: ownerB.token });
    assert.equal(releaseB.status, 200, releaseB.text);
    const pollC = await pollTicket(api, ownerC, queuedC.body.ticketId);
    assert.equal(pollC.body.state, 'assigned', pollC.text);
    assert.equal(pollC.body.station.id, station.id);
    assert.equal(pollC.body.lease.memberId, ownerC.id);
    assert.match(pollC.body.leaseToken, /^lease_/);
    const activeFinal = api.store.all("SELECT * FROM leases WHERE state = 'active'");
    assert.equal(activeFinal.length, 1);
    assert.equal(activeFinal[0].member_id, ownerC.id);
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 7. Secrets never leak; vault ciphertext; one-time tokens hashed
// ---------------------------------------------------------------------------
test('7. account/proxy secrets never leak; vault ciphertext is not plaintext; member/station/lease tokens are stored hashed', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    const api = env.api;
    const ACCOUNT_SECRET = 'dummy-account-secret-DO-NOT-USE-7f3a9c';
    const PROXY_PASS = 'dummy-proxy-pass-DO-NOT-USE-2b8d';
    const PROXY_URL = `socks5://muse-proxy-user:${PROXY_PASS}@203.0.113.99:1080`;
    const ACCOUNT_LABEL = 'muse-display@example.test';
    const STATION_LABEL = 'Google Secret Vault';

    const ownerA = await createMember(api, 'secret-agent-a');
    const ownerB = await createMember(api, 'secret-agent-b');
    const station = await createStation(api, {
      label: STATION_LABEL,
      expectedIp: ip(70),
      accountLabel: ACCOUNT_LABEL,
      accountSecret: ACCOUNT_SECRET,
      proxyUrl: PROXY_URL,
    });
    const stationToken = station.token;

    // Creation response must not echo secret/proxy values.
    for (const secret of [ACCOUNT_SECRET, PROXY_PASS, PROXY_URL]) {
      assert.ok(!JSON.stringify(station.station).includes(secret));
    }

    // At rest: config is AES-256-GCM ciphertext bound to the station id; tokens are hashes.
    let stationRow = api.store.get('SELECT * FROM stations WHERE id = ?', station.id);
    assert.ok(stationRow.config_enc && stationRow.config_iv && stationRow.config_tag);
    for (const secret of [ACCOUNT_SECRET, PROXY_PASS, PROXY_URL]) {
      assert.ok(!stationRow.config_enc.includes(secret));
      assert.ok(!stationRow.config_iv.includes(secret));
      assert.ok(!stationRow.config_tag.includes(secret));
    }
    const decryptedConfig = api.app.vault.decryptJson(
      { iv: stationRow.config_iv, tag: stationRow.config_tag, ciphertext: stationRow.config_enc },
      stationConfigAad(station.id),
    );
    assert.deepEqual(decryptedConfig, { accountSecret: ACCOUNT_SECRET, proxyUrl: PROXY_URL });

    assert.equal(stationRow.token_hash, hashToken(stationToken));
    assert.ok(!stationRow.token_hash.includes(stationToken));
    const memberRow = api.store.get('SELECT * FROM members WHERE id = ?', ownerA.id);
    assert.equal(memberRow.token_hash, hashToken(ownerA.token));
    assert.ok(!JSON.stringify(memberRow).includes(ownerA.token));

    // Direct lease: token returned once, only its hash + delivered flag remain.
    const hb1 = await heartbeat(api, station, station.expectedIp);
    assert.equal(hb1.status, 200, hb1.text);
    const grantA = await directLease(api, ownerA, { key: 't7-a', purpose: 'secret check' });
    assert.equal(grantA.status, 201, grantA.text);
    const tokenA = grantA.body.leaseToken;
    let leaseRowA = api.store.get('SELECT * FROM leases WHERE id = ?', grantA.body.lease.id);
    assert.equal(leaseRowA.token_hash, hashToken(tokenA));
    assert.equal(leaseRowA.token_delivered, 1);
    assert.equal(leaseRowA.token_enc, null);
    assert.ok(!JSON.stringify(leaseRowA).includes(tokenA));

    // Queue B, release A: B's lease token must be encrypted (not plaintext, not yet delivered).
    const queuedB = await directLease(api, ownerB, { key: 't7-b', purpose: 'queued secret check' });
    assert.equal(queuedB.status, 202, queuedB.text);
    const releasedA = await api.req('POST', `/api/leases/${grantA.body.lease.id}/release`, { token: ownerA.token });
    assert.equal(releasedA.status, 200, releasedA.text);
    const pendingB = api.store.get('SELECT * FROM leases WHERE ticket_id = ?', queuedB.body.ticketId);
    assert.equal(pendingB.state, 'active');
    assert.equal(pendingB.token_delivered, 0);
    assert.ok(pendingB.token_enc && pendingB.token_iv && pendingB.token_tag);
    assert.ok(!JSON.stringify(pendingB).includes(ACCOUNT_SECRET));

    // Collect every non-token-issuing API surface.
    const adminStations = await api.admin('GET', '/api/admin/stations');
    const adminLeases = await api.admin('GET', '/api/admin/leases');
    const adminQueue = await api.admin('GET', '/api/admin/queue');
    const adminAudit = await api.admin('GET', '/api/admin/audit?limit=200');
    const publicStatus = await api.req('GET', '/api/status');
    const session = await api.req('GET', `/api/stations/${station.id}/session`, { token: stationToken });
    const hb2 = await heartbeat(api, station, station.expectedIp);
    assert.equal(hb2.status, 200, hb2.text);
    assert.equal(session.status, 200, session.text);
    assert.equal(session.body.state, 'in_use', session.text);
    assert.equal(session.body.lease.memberId, ownerB.id);
    assert.equal(session.body.lease.memberName, 'secret-agent-b');
    assert.ok(!('leaseToken' in session.body));
    assert.ok(!('leaseToken' in session.body.lease));

    const memberMe = await api.req('GET', '/api/leases/me', { token: ownerB.token });
    assert.equal(memberMe.status, 200, memberMe.text);
    assert.ok(!('leaseToken' in memberMe.body));
    assert.ok(!('leaseToken' in (memberMe.body.lease || {})));

    // First poll delivers B's token once; second poll and replay omit it.
    const ticketB1 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.equal(ticketB1.status, 200, ticketB1.text);
    assert.match(ticketB1.body.leaseToken, /^lease_/);
    const tokenB = ticketB1.body.leaseToken;
    const ticketB2 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.ok(!('leaseToken' in ticketB2.body));
    const replayB = await directLease(api, ownerB, { key: 't7-b', purpose: 'queued secret check' });
    assert.equal(replayB.status, 200, replayB.text);
    assert.ok(!('leaseToken' in replayB.body));

    const leaseRowB = api.store.get('SELECT * FROM leases WHERE id = ?', pendingB.id);
    assert.equal(leaseRowB.token_hash, hashToken(tokenB));
    assert.equal(leaseRowB.token_delivered, 1);
    assert.equal(leaseRowB.token_enc, null);
    assert.equal(leaseRowB.token_iv, null);
    assert.equal(leaseRowB.token_tag, null);

    const surfaceTexts = {
      adminStations: adminStations.text,
      adminLeases: adminLeases.text,
      adminQueue: adminQueue.text,
      adminAudit: adminAudit.text,
      publicStatus: publicStatus.text,
      session: session.text,
      heartbeat: hb2.text,
      memberMe: memberMe.text,
      memberPollAfterDelivery: ticketB2.text,
      memberReplay: replayB.text,
      stationCreate: JSON.stringify(station.station),
    };
    const sensitive = [
      ACCOUNT_SECRET,
      PROXY_PASS,
      PROXY_URL,
      ownerA.token,
      ownerB.token,
      stationToken,
      tokenA,
      tokenB,
      ADMIN_TOKEN,
    ];
    for (const [name, text] of Object.entries(surfaceTexts)) {
      for (const secret of sensitive) {
        assert.ok(!text.includes(secret), `${name} must not contain a sensitive value`);
      }
    }

    // Admin-only view may show account label (display data) and config flags, never the values.
    const adminStation = adminStations.body.stations.find((s) => s.id === station.id);
    assert.equal(adminStation.configStatus.accountSecretSet, true);
    assert.equal(adminStation.configStatus.proxyUrlSet, true);
    assert.equal(adminStation.configStatus.readable, true);
    assert.ok(adminStations.text.includes(ACCOUNT_LABEL));

    // Public status must not expose IPs, account labels or any member names. The station
    // session legitimately includes the CURRENT owner's name so the runner knows who owns
    // the browser; it must not expose IPs, account labels or other members' names.
    for (const hidden of [station.expectedIp, ACCOUNT_LABEL, ownerA.name, ownerB.name]) {
      assert.ok(!publicStatus.text.includes(hidden), `public status must not contain ${hidden}`);
    }
    for (const hidden of [station.expectedIp, ACCOUNT_LABEL, ownerA.name]) {
      assert.ok(!session.text.includes(hidden), `session must not contain ${hidden}`);
    }
    assert.ok(session.text.includes(ownerB.name), 'session names the current lease owner');

    // Scan every persisted file (DB, WAL, SHM, vault key) for plaintext secrets/tokens.
    // All dummy values are long strings that cannot occur by chance in binary ciphertext.
    const dbFiles = fs.readdirSync(env.dataDir);
    assert.ok(dbFiles.includes('station.sqlite3'));
    assert.ok(dbFiles.includes('vault.key'));
    for (const file of dbFiles) {
      const bytes = fs.readFileSync(path.join(env.dataDir, file));
      for (const secret of [ACCOUNT_SECRET, PROXY_PASS, PROXY_URL, ownerA.token, ownerB.token, stationToken, tokenA, tokenB, ADMIN_TOKEN]) {
        assert.ok(!bytes.includes(Buffer.from(secret, 'utf8')), `${file} must not contain plaintext sensitive data`);
      }
    }
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 8. Public status shape and queue length
// ---------------------------------------------------------------------------
test('8. public /api/status has the minimal dashboard shape, correct states and per-service queue lengths', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    const api = env.api;
    const DISPLAY_LABEL = 'muse-display@example.test';

    const g1 = await verifiedStation(api, { label: 'Google One', expectedIp: ip(80), accountLabel: DISPLAY_LABEL });
    const g2 = await verifiedStation(api, { label: 'Google Two', expectedIp: ip(81) });
    const g3 = await verifiedStation(api, { label: 'Google Three', expectedIp: ip(82) });
    const g4 = await createStation(api, { label: 'Google Four', expectedIp: ip(83) }); // unconfigured -> waiting
    const g5 = await verifiedStation(api, { label: 'Google Five', expectedIp: ip(84) });
    let response = await api.admin('PATCH', `/api/admin/stations/${g5.id}`, { body: { status: 'disabled' } });
    assert.equal(response.status, 200, response.text);
    const g6 = await verifiedStation(api, { label: 'Google Six', expectedIp: ip(85) });
    response = await heartbeat(api, g6, altIp(85));
    assert.equal(response.status, 409, response.text);

    const googleMembers = [];
    for (let i = 0; i < 5; i += 1) googleMembers.push(await createMember(api, `agent-${['one', 'two', 'three', 'four', 'five'][i]}`));
    for (let i = 0; i < 3; i += 1) {
      const lease = await directLease(api, googleMembers[i], { key: `t8-google-lease-${i}` });
      assert.equal(lease.status, 201, lease.text);
    }
    const queue4 = await directLease(api, googleMembers[3], { key: 't8-google-4', purpose: 'waiting one' });
    assert.equal(queue4.status, 202, queue4.text);
    assert.equal(queue4.body.position, 1);
    const queue5 = await directLease(api, googleMembers[4], { key: 't8-google-5', purpose: 'waiting two' });
    assert.equal(queue5.status, 202, queue5.text);
    assert.equal(queue5.body.position, 2);

    // Microsoft: a member queues first, then takes a GitHub station; the Microsoft station
    // gets verified afterwards, but the waiter already has an active lease so it stays queued.
    const msStation = await createStation(api, { label: 'Microsoft One', service: 'microsoft', expectedIp: ip(90) });
    const multi = await createMember(api, 'agent-multi');
    const msQueued = await directLease(api, multi, { service: 'microsoft', key: 't8-ms-queue', purpose: 'queued-while-busy' });
    assert.equal(msQueued.status, 202, msQueued.text);
    assert.equal(msQueued.body.position, 1);

    const gh1 = await verifiedStation(api, { label: 'GitHub One', service: 'github', expectedIp: ip(91) });
    const ghLease = await directLease(api, multi, { service: 'github', key: 't8-gh-lease', purpose: 'github task' });
    assert.equal(ghLease.status, 201, ghLease.text);
    assert.equal(ghLease.body.station.service, 'github');
    const gh2 = await verifiedStation(api, { label: 'GitHub Two', service: 'github', expectedIp: ip(92) });

    response = await heartbeat(api, msStation, msStation.expectedIp);
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.assignedLeases, 0, 'the queued member already has an active lease; do not double-assign');
    assert.equal(api.store.getTicketById(msQueued.body.ticketId).state, 'waiting');

    const status = await api.req('GET', '/api/status');
    assert.equal(status.status, 200);
    const body = status.body;
    assert.deepEqual(Object.keys(body).sort(), ['generatedAt', 'services']);
    assert.ok(typeof body.generatedAt === 'string' && !Number.isNaN(Date.parse(body.generatedAt)));
    assert.deepEqual(Object.keys(body.services).sort(), ['github', 'google', 'microsoft']);
    assert.equal(status.headers.get('access-control-allow-origin'), '*');

    const allowedStates = new Set(['free', 'in_use', 'queued', 'waiting', 'blocked', 'offline']);
    for (const service of Object.values(body.services)) {
      assert.deepEqual(Object.keys(service).sort(), ['queueLength', 'stations']);
      assert.equal(typeof service.queueLength, 'number');
      assert.ok(Array.isArray(service.stations));
      for (const station of service.stations) {
        assert.deepEqual(Object.keys(station).sort(), ['id', 'label', 'state']);
        assert.ok(allowedStates.has(station.state), `unexpected state ${station.state}`);
      }
    }

    assert.equal(body.services.google.queueLength, 2);
    assert.equal(body.services.github.queueLength, 0);
    assert.equal(body.services.microsoft.queueLength, 1);

    const googleStates = Object.fromEntries(body.services.google.stations.map((s) => [s.label, s.state]));
    assert.deepEqual(googleStates, {
      'Google One': 'in_use',
      'Google Two': 'in_use',
      'Google Three': 'in_use',
      'Google Four': 'waiting',
      'Google Five': 'offline',
      'Google Six': 'blocked',
    });
    assert.equal(body.services.github.stations.find((s) => s.label === 'GitHub One').state, 'in_use');
    assert.equal(body.services.github.stations.find((s) => s.label === 'GitHub Two').state, 'free');
    assert.equal(body.services.microsoft.stations.length, 1);
    assert.equal(body.services.microsoft.stations[0].label, 'Microsoft One');
    assert.equal(body.services.microsoft.stations[0].state, 'queued');
    assert.deepEqual(
      body.services.google.stations.map((s) => s.id).sort(),
      [g1.id, g2.id, g3.id, g4.id, g5.id, g6.id].sort(),
    );
    assert.ok(body.services.github.stations.some((s) => s.id === gh1.id));
    assert.ok(body.services.github.stations.some((s) => s.id === gh2.id));

    // Admin queue: only waiting tickets, FIFO positions per service.
    const queue = await api.admin('GET', '/api/admin/queue');
    assert.equal(queue.status, 200);
    assert.equal(queue.body.queue.length, 3);
    const googleQueue = queue.body.queue.filter((entry) => entry.service === 'google');
    assert.deepEqual(googleQueue.map((entry) => entry.position), [1, 2]);
    assert.deepEqual(googleQueue.map((entry) => entry.memberName), ['agent-four', 'agent-five']);
    assert.deepEqual(googleQueue.map((entry) => entry.purpose), ['waiting one', 'waiting two']);
    const msQueue = queue.body.queue.filter((entry) => entry.service === 'microsoft');
    assert.equal(msQueue.length, 1);
    assert.equal(msQueue[0].position, 1);
    assert.equal(msQueue[0].memberId, multi.id);
    assert.equal(msQueue[0].memberName, 'agent-multi');
    assert.equal(msQueue[0].purpose, 'queued-while-busy');

    const msPoll = await pollTicket(api, multi, msQueued.body.ticketId);
    assert.equal(msPoll.body.state, 'waiting');
    assert.equal(msPoll.body.position, 1);

    // Public status must never contain IPs, account labels, member names/tokens, or the admin token.
    const hiddenValues = [
      DISPLAY_LABEL,
      ADMIN_TOKEN,
      multi.token,
      gh1.token,
      msStation.token,
      ...googleMembers.map((member) => member.name),
      ...googleMembers.map((member) => member.token),
      ...[g1, g2, g3, g4, g5, g6, msStation, gh1, gh2].map((s) => s.expectedIp),
    ];
    for (const hidden of hiddenValues) {
      assert.ok(!status.text.includes(hidden), `public status must not contain ${hidden}`);
    }
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 9. Admin auth fails closed; lifecycle/validation checks
// ---------------------------------------------------------------------------
test('9. admin auth fails closed; station tokens are scoped; validation rejects bad input; member disable revokes and promotes', async () => {
  const env = createEnv();
  try {
    assert.throws(
      () => createServer({ dataDir: env.dataDir, adminToken: '', now: () => env.clock.now, sweepIntervalMs: 0 }),
      /MAS_ADMIN_TOKEN|admin/i,
    );

    env.api = await launch(env);
    const api = env.api;

    // Admin routes require the admin token, not member or station tokens.
    assert.equal((await api.req('GET', '/api/admin/stations')).status, 401);
    assert.equal((await api.req('GET', '/api/admin/stations', { token: 'wrong-admin-token' })).status, 401);
    const member = await createMember(api, 'agent-admin-check');
    const station = await createStation(api, { label: 'Station Auth', expectedIp: ip(100) });
    assert.equal((await api.req('GET', '/api/admin/stations', { token: member.token })).status, 401);
    assert.equal((await api.req('GET', '/api/admin/stations', { token: station.token })).status, 401);

    // Input validation (errors must not echo proxy credentials).
    let response = await api.admin('POST', '/api/admin/stations', {
      body: { label: 'Bad IP', service: 'google', expectedIp: '192.168.1.20' },
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_expected_ip');
    response = await api.admin('POST', '/api/admin/stations', {
      body: { label: 'Bad Service', service: 'Google Cloud!', expectedIp: ip(101) },
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_service');
    response = await api.admin('POST', '/api/admin/stations', {
      body: { label: 'Bad Proxy', service: 'google', expectedIp: ip(102), proxyUrl: 'ftp://user:pass-secret@203.0.113.5:21' },
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_proxy_url');
    assert.ok(!response.text.includes('pass-secret'));
    response = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { status: 'active' } });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_status');

    // Heartbeat auth, scope and body validation.
    response = await heartbeat(api, { ...station, token: 'stn_wrong-token' }, station.expectedIp);
    assert.equal(response.status, 401);
    assert.equal(api.store.getStationById(station.id).status, 'unconfigured');
    response = await api.req('POST', `/api/stations/${station.id}/heartbeat`, { token: station.token, body: {} });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'invalid_observed_ip');

    const station2 = await createStation(api, { label: 'Station Two', expectedIp: ip(103) });
    response = await api.req('POST', `/api/stations/${station2.id}/heartbeat`, {
      token: station.token,
      body: { observedIp: ip(103) },
    });
    assert.equal(response.status, 401, 'a station token only works for its own station id');
    response = await api.admin('PATCH', `/api/admin/stations/${station2.id}`, { body: { enabled: false } });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.station.status, 'disabled');
    response = await api.admin('PATCH', `/api/admin/stations/${station2.id}`, { body: { enabled: true } });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.station.status, 'unconfigured');

    // A garbled observedIp is a mismatch, not a silently ignored heartbeat: fail closed.
    response = await heartbeat(api, station, 'definitely-not-an-ip');
    assert.equal(response.status, 409, response.text);
    assert.equal(response.body.error, 'ip_mismatch');
    assert.equal(api.store.getStationById(station.id).status, 'blocked');

    // Disabled station rejects heartbeats; admin reset + fresh matching heartbeat recovers.
    response = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { status: 'disabled' } });
    assert.equal(response.status, 200);
    assert.equal(response.body.station.status, 'disabled');
    response = await heartbeat(api, station, station.expectedIp);
    assert.equal(response.status, 409, response.text);
    assert.equal(response.body.error, 'station_disabled');
    assert.equal(api.store.getStationById(station.id).status, 'disabled');
    response = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { status: 'unconfigured' } });
    assert.equal(response.status, 200);
    response = await heartbeat(api, station, station.expectedIp);
    assert.equal(response.status, 200, response.text);

    // enabled:true on an already-active station is a safe no-op, not a hidden reset.
    response = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { enabled: true } });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.station.status, 'active');
    assert.equal(response.body.station.ipVerifiedAt, new Date(env.clock.now).toISOString());
    assert.equal(response.body.station.assignable, true);

    // Lock rotation: the old station token stops working; the new one is returned once.
    response = await api.admin('POST', `/api/admin/stations/${station.id}/rotate-token`);
    assert.equal(response.status, 200, response.text);
    assert.match(response.body.stationToken, /^stn_/);
    const rotatedStation = { ...station, token: response.body.stationToken };
    assert.equal((await heartbeat(api, station, station.expectedIp)).status, 401, 'old station token is invalid after rotation');
    assert.equal((await heartbeat(api, rotatedStation, station.expectedIp)).status, 200);

    // Member disable: revokes the active lease, promotes the next waiter, and blocks the old token.
    const ownerA = await createMember(api, 'agent-disable-a');
    const ownerB = await createMember(api, 'agent-disable-b');
    const grantA = await directLease(api, ownerA, { key: 't9-a' });
    assert.equal(grantA.status, 201, grantA.text);
    const queuedB = await directLease(api, ownerB, { key: 't9-b' });
    assert.equal(queuedB.status, 202, queuedB.text);
    assert.equal(queuedB.body.position, 1);

    response = await api.admin('DELETE', `/api/admin/members/${ownerA.id}`);
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.member.enabled, false);
    assert.equal(response.body.disabled, true);
    const revokedRow = api.store.getLeaseById(grantA.body.lease.id);
    assert.equal(revokedRow.state, 'revoked');
    assert.equal(revokedRow.end_reason, 'member_disabled');
    const pollB = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.equal(pollB.body.state, 'assigned');
    assert.equal(pollB.body.lease.stationId, grantA.body.lease.stationId);
    assert.match(pollB.body.leaseToken, /^lease_/);

    response = await directLease(api, ownerA, { key: 't9-a-new' });
    assert.equal(response.status, 403);
    assert.equal(response.body.error, 'member_disabled');

    // Re-enable: no automatic lease; member can queue again. Old cancelled/expired idempotency keys replay old tickets.
    response = await api.admin('PATCH', `/api/admin/members/${ownerA.id}`, { body: { enabled: true } });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.member.enabled, true);
    const queuedA2 = await directLease(api, ownerA, { key: 't9-a-new' });
    assert.equal(queuedA2.status, 202, queuedA2.text);
    assert.equal(queuedA2.body.position, 1);

    const oldReplay = await directLease(api, ownerA, { key: 't9-a' });
    assert.equal(oldReplay.status, 200, oldReplay.text);
    assert.equal(oldReplay.body.ticketId, grantA.body.ticketId);
    assert.equal(oldReplay.body.state, 'expired');
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM tickets WHERE member_id = ? AND state = ?', ownerA.id, 'waiting').c, 1);

    // Admin force-release revokes the active lease and FIFO-promotes the next waiter.
    response = await api.admin('POST', `/api/admin/leases/${pollB.body.lease.id}/force-release`);
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.released, true);
    assert.equal(response.body.lease.state, 'revoked');
    assert.equal(response.body.lease.endReason, 'admin_force_release');
    assert.equal(response.body.assignedLeases, 1);
    const forcedA = await pollTicket(api, ownerA, queuedA2.body.ticketId);
    assert.equal(forcedA.body.state, 'assigned', forcedA.text);
    assert.equal(forcedA.body.lease.stationId, pollB.body.lease.stationId);
    assert.equal(forcedA.body.lease.memberId, ownerA.id);
    assert.match(forcedA.body.leaseToken, /^lease_/);
    response = await api.admin('POST', `/api/admin/leases/${pollB.body.lease.id}/force-release`);
    assert.equal(response.status, 409, 'a non-active lease cannot be force-released again');

    // Disabling the station revokes its active lease; enabling it resets verification.
    response = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { enabled: false } });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.station.status, 'disabled');
    const disabledLease = api.store.getLeaseById(forcedA.body.lease.id);
    assert.equal(disabledLease.state, 'revoked');
    assert.equal(disabledLease.end_reason, 'station_disabled');
    response = await api.admin('PATCH', `/api/admin/stations/${station.id}`, { body: { enabled: true } });
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.station.status, 'unconfigured');
    assert.equal(response.body.station.ipVerifiedAt, null);
    assert.equal(response.body.station.assignable, false);

    // Unknown routes and methods return JSON errors.
    assert.equal((await api.req('GET', '/api/nope')).status, 404);
    response = await api.req('GET', `/api/admin/members/${ownerA.id}`);
    assert.equal(response.status, 405);
    assert.equal(response.body.error, 'method_not_allowed');
  } finally {
    await disposeEnv(env);
  }
});

// ---------------------------------------------------------------------------
// 10. Explicit freshness window
// ---------------------------------------------------------------------------
test('10. an active station with a stale IP verification is never assigned until a fresh matching heartbeat', async () => {
  const env = createEnv();
  try {
    env.api = await launch(env);
    const api = env.api;
    const station = await verifiedStation(api, { label: 'Google Freshness', expectedIp: ip(110) });
    const ownerA = await createMember(api, 'fresh-a');
    const ownerB = await createMember(api, 'fresh-b');

    const grantA = await directLease(api, ownerA, { key: 't10-a' });
    assert.equal(grantA.status, 201, grantA.text);
    const queuedB = await directLease(api, ownerB, { key: 't10-b', purpose: 'wait for fresh heartbeat' });
    assert.equal(queuedB.status, 202, queuedB.text);
    assert.equal(queuedB.body.position, 1);

    // 5 minutes + 1 ms: verification is stale, but A's 10-minute lease is still active.
    env.clock.advance(5 * 60 * 1000 + 1);
    const releaseA = await api.req('POST', `/api/leases/${grantA.body.lease.id}/release`, { token: ownerA.token });
    assert.equal(releaseA.status, 200, releaseA.text);
    assert.equal(releaseA.body.assignedLeases, 0, 'a stale station must not be assigned');

    const pollB1 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.equal(pollB1.body.state, 'waiting');
    assert.equal(pollB1.body.position, 1);
    assert.equal(api.store.get('SELECT COUNT(*) AS c FROM leases WHERE state = ?', 'active').c, 0);

    const adminStation = (await api.admin('GET', '/api/admin/stations')).body.stations.find((s) => s.id === station.id);
    assert.equal(adminStation.status, 'active', 'DB status stays active until the next heartbeat');
    assert.equal(adminStation.heartbeatFresh, false);
    assert.equal(adminStation.assignable, false);
    const publicStatus = await api.req('GET', '/api/status');
    assert.equal(publicStatus.body.services.google.stations.find((s) => s.id === station.id).state, 'offline');
    assert.equal(publicStatus.body.services.google.queueLength, 1);

    // A fresh matching heartbeat restores eligibility and promotes the waiting member.
    const hb = await heartbeat(api, station, station.expectedIp);
    assert.equal(hb.status, 200, hb.text);
    assert.equal(hb.body.station.heartbeatFresh, true);
    assert.equal(hb.body.assignedLeases, 1);
    const pollB2 = await pollTicket(api, ownerB, queuedB.body.ticketId);
    assert.equal(pollB2.body.state, 'assigned', pollB2.text);
    assert.equal(pollB2.body.station.id, station.id);
    assert.equal(pollB2.body.lease.memberId, ownerB.id);
    assert.match(pollB2.body.leaseToken, /^lease_/);
  } finally {
    await disposeEnv(env);
  }
});
