import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { startMockControlPlane } from '../test-support/helpers.js';
import { createControlClient } from '../src/control-client.js';

const TOKEN = 'test-station-token-not-a-real-credential';
const STATION_ID = 'stn_test';

test('control client: heartbeat sends exact payload shape with station bearer token', async (t) => {
  const cp = await startMockControlPlane();
  t.after(cp.close);
  const client = createControlClient({
    controlPlaneUrl: `${cp.url}/`,
    stationId: STATION_ID,
    stationToken: TOKEN,
    timeoutMs: 2000,
  });
  const res = await client.heartbeat('203.0.113.10', '0.1.0');
  assert.equal(res.status, 200);
  assert.equal(res.body.verified, true);
  const [req] = cp.heartbeatRequests();
  assert.equal(cp.heartbeatRequests().length, 1);
  assert.equal(req.method, 'POST');
  assert.equal(req.url, `/api/stations/${STATION_ID}/heartbeat`);
  assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
  assert.match(req.headers['content-type'], /application\/json/);
  assert.deepEqual(req.body, { observedIp: '203.0.113.10', agentVersion: '0.1.0' });
  assert.deepEqual(Object.keys(req.body).sort(), ['agentVersion', 'observedIp']);
});

test('control client: session polling uses GET with station bearer token', async (t) => {
  const cp = await startMockControlPlane({
    session: () => ({
      status: 200,
      body: {
        state: 'in_use',
        station: { id: STATION_ID, label: 'Mock', service: 'google', status: 'active', assignable: false },
        lease: {
          id: 'lse_mock',
          memberId: 'mem_mock',
          memberName: 'Mock Member',
          purpose: 'test purpose',
          createdAt: '2026-01-01T00:00:00.000Z',
          expiresAt: '2026-01-01T00:10:00.000Z',
          lastRenewedAt: '2026-01-01T00:00:00.000Z',
        },
        serverTime: '2026-01-01T00:00:00.000Z',
      },
    }),
  });
  t.after(cp.close);
  const client = createControlClient({
    controlPlaneUrl: cp.url,
    stationId: STATION_ID,
    stationToken: TOKEN,
    timeoutMs: 2000,
  });
  const res = await client.getSession();
  assert.equal(res.status, 200);
  assert.equal(res.body.state, 'in_use');
  assert.equal(res.body.lease.id, 'lse_mock');
  const [req] = cp.sessionRequests();
  assert.equal(req.method, 'GET');
  assert.equal(req.url, `/api/stations/${STATION_ID}/session`);
  assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(req.rawBody, '');
});

test('control client: 409 rejections are returned as structured status/body', async (t) => {
  const cp = await startMockControlPlane({
    heartbeat: () => ({
      status: 409,
      body: { error: 'ip_mismatch', message: 'Observed IP does not match expectedIp; station blocked.', station: {}, revokedLeaseId: null, assignedLeases: 0 },
    }),
  });
  t.after(cp.close);
  const client = createControlClient({
    controlPlaneUrl: cp.url,
    stationId: STATION_ID,
    stationToken: TOKEN,
    timeoutMs: 2000,
  });
  const res = await client.heartbeat('203.0.113.10', '0.1.0');
  assert.equal(res.status, 409);
  assert.equal(res.ok, false);
  assert.equal(res.body.error, 'ip_mismatch');
});

test('control client: network errors do not leak the station token', async (t) => {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const client = createControlClient({
    controlPlaneUrl: `http://127.0.0.1:${port}`,
    stationId: STATION_ID,
    stationToken: TOKEN,
    timeoutMs: 1000,
  });
  await assert.rejects(
    () => client.heartbeat('203.0.113.10', '0.1.0'),
    (err) => {
      assert.equal(err.code, 'control_plane_unreachable');
      assert.equal(err.detail, 'ECONNREFUSED');
      assert.equal(err.message.includes(TOKEN), false);
      assert.equal(err.message.includes('Bearer'), false);
      return true;
    },
  );
});

test('control client: hanging control plane times out with a sanitized error', async (t) => {
  const cp = await startMockControlPlane({
    heartbeat: () => new Promise(() => {}),
  });
  t.after(cp.close);
  const client = createControlClient({
    controlPlaneUrl: cp.url,
    stationId: STATION_ID,
    stationToken: TOKEN,
    timeoutMs: 150,
  });
  await assert.rejects(
    () => client.heartbeat('203.0.113.10', '0.1.0'),
    (err) => {
      assert.equal(err.code, 'control_plane_unreachable');
      assert.equal(err.detail, 'timeout');
      assert.equal(err.message.includes(TOKEN), false);
      return true;
    },
  );
});
