import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../src/app.js';
import { CHAT_OPEN_LEASE_MS, CHAT_OPEN_TTL_MS } from '../../../src/office-collaboration.js';

const ADMIN = 'test-admin-cloud-chat-0123456789abcdef0123456789abcdef';

async function startApp(overrides = {}) {
  const dataDir = overrides.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'campus-cloud-chat-test-'));
  const server = createServer({
    adminToken: ADMIN,
    dataDir,
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    officeSource: 'demo',
    ...overrides,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = async (method, urlPath, { token, body, headers = {} } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      h['content-type'] = 'application/json';
    }
    const res = await fetch(base + urlPath, { method, headers: h, body: payload });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json, text };
  };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  };
  return { base, dataDir, client, close, cleanup: async () => { await close(); fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } };
}

async function createOrg(app) {
  const company = (await app.client('POST', '/api/campus/org/companies', {
    token: ADMIN, body: { name: '演示品牌甲（占位）' },
  })).json;
  const dept = (name) => app.client('POST', '/api/campus/org/departments', {
    token: ADMIN, body: { name, companyId: company.id },
  }).then(r => r.json);
  const a1 = await dept('内容运营部');
  const a2 = await dept('品牌运营部');
  const member = async (departmentId, name, role) => (await app.client('POST', '/api/campus/org/members', {
    token: ADMIN,
    body: { departmentId, name, role, providerId: 'muse', accountUuid: crypto.randomUUID() },
  })).json;
  const manager = await member(a1.id, '合成部门负责人', 'manager');
  return { company, a1, a2, manager };
}

async function registerTalent(app, name) {
  const accountUuid = crypto.randomUUID();
  const res = await app.client('POST', '/api/campus/org/talent-pool/members', {
    token: ADMIN,
    body: { name, providerId: 'muse', accountUuid, museUuid: accountUuid, role: 'employee' },
  });
  assert.equal(res.status, 201);
  return { ...res.json, accountUuid };
}

async function hire(app, memberId, departmentId) {
  const res = await app.client('POST', `/api/campus/org/talent-pool/members/${memberId}/hire`, {
    token: ADMIN, body: { departmentId },
  });
  assert.equal(res.status, 200);
}

test('account binding is owner-only, exact and never leaks tokens or account UUIDs to public projections', async () => {
  const app = await startApp();
  try {
    const org = await createOrg(app);
    const target = await registerTalent(app, '合成对话目标');
    const other = await registerTalent(app, '合成其他成员');
    await hire(app, target.memberId, org.a1.id);
    await hire(app, other.memberId, org.a1.id);

    // Public office projection still hides the account UUID.
    const publicOffice = await app.client('GET', `/api/campus/org/offices/${target.officeKey}`);
    assert.equal(publicOffice.status, 200);
    assert.ok(!publicOffice.text.includes(target.accountUuid));
    assert.ok(!/accountUuid|workerToken/i.test(publicOffice.text));

    assert.equal((await app.client('GET', `/api/campus/org/offices/${target.officeKey}/account-binding`)).status, 401);
    assert.equal((await app.client('GET', `/api/campus/org/offices/${target.officeKey}/account-binding`, {
      token: target.workerToken,
    })).status, 403);
    assert.equal((await app.client('GET', `/api/campus/org/offices/${target.officeKey}/account-binding`, {
      token: org.manager.workerToken,
    })).status, 403);

    const binding = await app.client('GET', `/api/campus/org/offices/${target.officeKey}/account-binding`, {
      token: ADMIN,
    });
    assert.equal(binding.status, 200);
    assert.equal(binding.json.memberId, target.memberId);
    assert.equal(binding.json.officeKey, target.officeKey);
    assert.equal(binding.json.providerId, 'muse');
    assert.equal(binding.json.accountUuid, target.accountUuid);
    assert.equal(binding.json.inTalentPool, false);
    for (const secret of [target.workerToken, other.workerToken, ADMIN]) {
      assert.ok(!binding.text.includes(secret));
    }
    assert.equal((await app.client('GET', '/api/campus/org/offices/not-a-key/account-binding', {
      token: ADMIN,
    })).status, 400);
    assert.equal((await app.client('GET', '/api/campus/org/offices/muse_000000000000000000000000/account-binding', {
      token: ADMIN,
    })).status, 404);
  } finally {
    await app.cleanup();
  }
});

test('cloud chat open requests require a verified desktop bridge, lease once and report opened/failed/expired honestly', async () => {
  let clock = 1_800_000_000_000;
  const app = await startApp({ now: () => clock });
  try {
    const org = await createOrg(app);
    const requester = await registerTalent(app, '合成发起人');
    const target = await registerTalent(app, '合成目标 Muse');
    const bystander = await registerTalent(app, '合成旁观成员');
    await hire(app, requester.memberId, org.a1.id);
    await hire(app, target.memberId, org.a1.id);
    await hire(app, bystander.memberId, org.a1.id);
    const secrets = [requester.accountUuid, target.accountUuid, bystander.accountUuid,
      requester.workerToken, target.workerToken, bystander.workerToken, ADMIN];

    // Bridge offline -> the request is refused, not queued as a fake success.
    const offline = await app.client('POST', '/api/campus/org/chat/open', {
      token: requester.workerToken,
      body: { officeKey: target.officeKey, requestId: 'open-offline' },
    });
    assert.equal(offline.status, 409);
    assert.match(offline.text, /bridge offline/);

    // Target's own Worker Token reports bridge presence.
    assert.equal((await app.client('POST', '/api/campus/org/chat/bridge/presence', {
      token: target.workerToken, body: { instanceId: 'open-bridge-a' },
    })).status, 200);

    assert.equal((await app.client('POST', '/api/campus/org/chat/open', {
      body: { officeKey: target.officeKey, requestId: 'open-unauth' },
    })).status, 401);

    const created = await app.client('POST', '/api/campus/org/chat/open', {
      token: ADMIN, body: { officeKey: target.officeKey, requestId: 'open-1' },
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.state, 'pending');
    assert.equal(created.json.repeated, false);
    assert.equal(created.json.targetOfficeKey, target.officeKey);
    for (const secret of secrets) assert.ok(!created.text.includes(secret));

    const repeated = await app.client('POST', '/api/campus/org/chat/open', {
      token: ADMIN, body: { officeKey: target.officeKey, requestId: 'open-1' },
    });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.json.id, created.json.id);
    assert.equal(repeated.json.repeated, true);
    const conflict = await app.client('POST', '/api/campus/org/chat/open', {
      token: ADMIN, body: { officeKey: bystander.officeKey, requestId: 'open-1' },
    });
    assert.equal(conflict.status, 409);

    // Another member cannot claim the target's open queue; admin token is not a Worker Token.
    assert.equal((await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: ADMIN, body: { instanceId: 'admin-should-fail' },
    })).status, 401);
    const otherClaim = await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: bystander.workerToken, body: { instanceId: 'open-bridge-other' },
    });
    assert.equal(otherClaim.status, 200);
    assert.equal(otherClaim.json.items.length, 0);

    // Target claims one request; a second claim does not lease it twice.
    const claim = await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: target.workerToken, body: { instanceId: 'open-bridge-a', limit: 1 },
    });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.items.length, 1);
    assert.equal(claim.json.items[0].id, created.json.id);
    assert.equal(claim.json.items[0].memberId, target.memberId);
    assert.equal(claim.json.items[0].providerId, 'muse');
    assert.equal(claim.json.items[0].requesterName, '园区所有者');
    for (const secret of secrets) assert.ok(!claim.text.includes(secret));
    const claimAgain = await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: target.workerToken, body: { instanceId: 'open-bridge-a' },
    });
    assert.equal(claimAgain.json.items.length, 0);

    const claimedView = await app.client('GET', `/api/campus/org/chat/open/${created.json.id}`, { token: ADMIN });
    assert.equal(claimedView.json.state, 'claimed');
    assert.equal((await app.client('GET', `/api/campus/org/chat/open/${created.json.id}`, {
      token: bystander.workerToken,
    })).status, 404);

    // A different bridge instance cannot complete someone else's lease.
    assert.equal((await app.client('POST', `/api/campus/org/chat/bridge/open/complete/${created.json.id}`, {
      token: target.workerToken, body: { instanceId: 'open-bridge-b', state: 'opened' },
    })).status, 409);
    const opened = await app.client('POST', `/api/campus/org/chat/bridge/open/complete/${created.json.id}`, {
      token: target.workerToken, body: { instanceId: 'open-bridge-a', state: 'opened' },
    });
    assert.equal(opened.status, 200);
    assert.equal(opened.json.state, 'opened');
    const openedRepeat = await app.client('POST', `/api/campus/org/chat/bridge/open/complete/${created.json.id}`, {
      token: target.workerToken, body: { instanceId: 'open-bridge-a', state: 'opened' },
    });
    assert.equal(openedRepeat.json.repeated, true);
    const openedView = await app.client('GET', `/api/campus/org/chat/open/${created.json.id}`, { token: ADMIN });
    assert.equal(openedView.json.state, 'opened');
    assert.ok(openedView.json.openedAt > 0);

    // Failed open reports the error code instead of pretending success.
    const failedReq = await app.client('POST', '/api/campus/org/chat/open', {
      token: ADMIN, body: { officeKey: target.officeKey, requestId: 'open-failed' },
    });
    const failedClaim = await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: target.workerToken, body: { instanceId: 'open-bridge-a' },
    });
    assert.equal(failedClaim.json.items[0].id, failedReq.json.id);
    const failed = await app.client('POST', `/api/campus/org/chat/bridge/open/complete/${failedReq.json.id}`, {
      token: target.workerToken, body: { instanceId: 'open-bridge-a', state: 'failed', errorCode: 'local_account_unavailable' },
    });
    assert.equal(failed.status, 200);
    const failedView = await app.client('GET', `/api/campus/org/chat/open/${failedReq.json.id}`, { token: ADMIN });
    assert.equal(failedView.json.state, 'failed');
    assert.equal(failedView.json.errorCode, 'local_account_unavailable');
    assert.equal(failedView.json.openedAt, null);

    // Unacknowledged lease -> expired on the next claim; never silently retried.
    const leaseReq = await app.client('POST', '/api/campus/org/chat/open', {
      token: ADMIN, body: { officeKey: target.officeKey, requestId: 'open-lease' },
    });
    assert.equal((await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: target.workerToken, body: { instanceId: 'open-bridge-a' },
    })).json.items[0].id, leaseReq.json.id);
    clock += CHAT_OPEN_LEASE_MS + 1;
    assert.equal((await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: target.workerToken, body: { instanceId: 'open-bridge-a' },
    })).json.items.length, 0);
    const leaseView = await app.client('GET', `/api/campus/org/chat/open/${leaseReq.json.id}`, { token: ADMIN });
    assert.equal(leaseView.json.state, 'expired');
    assert.equal(leaseView.json.errorCode, 'open_receipt_missing');

    // Pending request older than TTL expires without being claimed.
    const staleReq = await app.client('POST', '/api/campus/org/chat/open', {
      token: ADMIN, body: { officeKey: target.officeKey, requestId: 'open-stale' },
    });
    clock += CHAT_OPEN_TTL_MS + 1;
    assert.equal((await app.client('POST', '/api/campus/org/chat/bridge/open/claim', {
      token: target.workerToken, body: { instanceId: 'open-bridge-a' },
    })).json.items.length, 0);
    const staleView = await app.client('GET', `/api/campus/org/chat/open/${staleReq.json.id}`, { token: ADMIN });
    assert.equal(staleView.json.state, 'expired');
    assert.equal(staleView.json.errorCode, 'open_request_expired');
  } finally {
    await app.cleanup();
  }
});
