import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../src/app.js';
import { CHAT_BRIDGE_TTL_MS, CHAT_LEASE_MS } from '../../../src/office-collaboration.js';

const ADMIN = 'test-admin-member-actions-0123456789abcdef';

async function startApp(overrides = {}) {
  const dataDir = overrides.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'campus-actions-test-'));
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
    return { status: res.status, json, text, headers: res.headers };
  };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  };
  const cleanup = async () => {
    await close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
  return { server, base, dataDir, client, close, cleanup };
}

async function createOrg(app) {
  const companyA = (await app.client('POST', '/api/campus/org/companies', {
    token: ADMIN, body: { name: '演示品牌甲（占位）' },
  })).json;
  const companyB = (await app.client('POST', '/api/campus/org/companies', {
    token: ADMIN, body: { name: '演示品牌乙（占位）' },
  })).json;
  const dept = async (name, companyId) => (await app.client('POST', '/api/campus/org/departments', {
    token: ADMIN, body: { name, companyId: companyId ?? null },
  })).json;
  const a1 = await dept('内容运营部', companyA.id);
  const a2 = await dept('品牌运营部', companyA.id);
  const b1 = await dept('内容运营部', companyB.id);
  const member = async (departmentId, name, role = 'manager') => (await app.client('POST', '/api/campus/org/members', {
    token: ADMIN,
    body: { departmentId, name, role, providerId: 'muse', accountUuid: crypto.randomUUID() },
  })).json;
  const aHead = await member(a1.id, '甲部门负责人');
  const bHead = await member(b1.id, '乙部门负责人');
  return { companyA, companyB, a1, a2, b1, aHead, bHead };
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

async function hire(app, token, memberId, departmentId) {
  const res = await app.client('POST', `/api/campus/org/talent-pool/members/${memberId}/hire`, {
    token, body: { departmentId },
  });
  assert.equal(res.status, 200);
}

test('operator identity and task summary are minimal, scoped, persistent and hide task content', async () => {
  const app = await startApp();
  let reopened = null;
  try {
    const org = await createOrg(app);
    const t1 = await registerTalent(app, '合成任务 Muse 1');
    const t2 = await registerTalent(app, '合成任务 Muse 2');
    const t3 = await registerTalent(app, '合成任务 Muse 3');
    const t4 = await registerTalent(app, '待聘 Muse 4');
    await hire(app, ADMIN, t1.memberId, org.a1.id);
    await hire(app, ADMIN, t2.memberId, org.a1.id);
    await hire(app, ADMIN, t3.memberId, org.b1.id);
    const secrets = [t1.accountUuid, t2.accountUuid, t3.accountUuid, t4.accountUuid,
      t1.workerToken, t2.workerToken, t3.workerToken, t4.workerToken, ADMIN];

    const owner = await app.client('GET', '/api/campus/org/operator', { token: ADMIN });
    assert.equal(owner.status, 200);
    assert.equal(owner.json.kind, 'owner');
    assert.equal(owner.json.canDispatchAll, true);
    const head = await app.client('GET', '/api/campus/org/operator', { token: org.aHead.workerToken });
    assert.equal(head.status, 200);
    assert.equal(head.json.kind, 'member');
    assert.equal(head.json.role, 'manager');
    assert.equal(head.json.canDispatch, true);
    assert.deepEqual(head.json.managedDepartments.map(d => d.id), [org.a1.id]);
    const employee = await app.client('GET', '/api/campus/org/operator', { token: t1.workerToken });
    assert.equal(employee.status, 200);
    assert.equal(employee.json.canDispatch, false);
    assert.deepEqual(employee.json.managedDepartments, []);
    assert.equal((await app.client('GET', '/api/campus/org/operator')).status, 401);
    for (const secret of secrets) {
      assert.ok(!owner.text.includes(secret) && !head.text.includes(secret) && !employee.text.includes(secret));
    }

    // Real POST, same-request dedupe, modified-request conflict, and no task on unauthorized attempts.
    const jobBody = {
      departmentId: org.a1.id,
      targetMemberId: t1.memberId,
      title: '仅内部保存的任务标题',
      prompt: '仅内部保存的任务正文 SECRET-TASK-BODY',
      requestId: 'campus-job-1',
    };
    const first = await app.client('POST', '/api/campus/org/jobs', { token: org.aHead.workerToken, body: jobBody });
    assert.equal(first.status, 200);
    assert.equal(first.json.state, 'queued');
    assert.equal(first.json.repeated, false);
    const repeated = await app.client('POST', '/api/campus/org/jobs', { token: org.aHead.workerToken, body: jobBody });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.json.id, first.json.id);
    assert.equal(repeated.json.repeated, true);
    const conflict = await app.client('POST', '/api/campus/org/jobs', {
      token: org.aHead.workerToken,
      body: { ...jobBody, prompt: '修改后的正文' },
    });
    assert.equal(conflict.status, 409);

    const crossDept = await app.client('POST', '/api/campus/org/jobs', {
      token: org.aHead.workerToken,
      body: { departmentId: org.b1.id, targetMemberId: t3.memberId, title: '越权', prompt: '越权', requestId: 'cross-1' },
    });
    assert.equal(crossDept.status, 403);
    const employeeAttempt = await app.client('POST', '/api/campus/org/jobs', {
      token: t1.workerToken,
      body: { departmentId: org.a1.id, targetMemberId: t2.memberId, title: '员工越权', prompt: '员工越权', requestId: 'emp-1' },
    });
    assert.equal(employeeAttempt.status, 403);
    const pendingTarget = await app.client('POST', '/api/campus/org/jobs', {
      token: ADMIN,
      body: { departmentId: org.a1.id, targetMemberId: t4.memberId, title: '待聘', prompt: '待聘', requestId: 'pending-1' },
    });
    assert.equal(pendingTarget.status, 403);

    const summary = await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: org.aHead.workerToken });
    assert.equal(summary.status, 200);
    assert.equal(summary.json.target.officeKey, t1.officeKey);
    assert.equal(summary.json.jobs.length, 1);
    assert.equal(summary.json.jobs[0].jobId, first.json.id);
    assert.equal(summary.json.jobs[0].state, 'queued');
    assert.ok(summary.json.generatedAt > 0);
    for (const forbidden of ['title', 'prompt', 'result', 'visibleReply', 'visible_reply', 'accountUuid', 'workerToken',
      'SECRET-TASK-BODY', jobBody.title, ...secrets]) {
      assert.ok(!summary.text.includes(forbidden), `task summary leaked ${forbidden.slice(0, 16)}`);
    }
    assert.equal((await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`)).status, 401);
    assert.equal((await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: t2.workerToken })).status, 403);
    assert.equal((await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: org.bHead.workerToken })).status, 403);
    assert.equal((await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: t1.workerToken })).status, 200);
    const crossSummary = await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t3.officeKey}`, { token: org.aHead.workerToken });
    assert.equal(crossSummary.status, 403);
    assert.equal(crossSummary.json.jobs, undefined);
    const t3Summary = await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t3.officeKey}`, { token: ADMIN });
    assert.equal(t3Summary.json.jobs.length, 0, 'unauthorized attempts must not create tasks');
    const pendingSummary = await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t4.officeKey}`, { token: ADMIN });
    assert.equal(pendingSummary.json.jobs.length, 0);

    // Progress visibility: queued -> running -> succeeded, still without content.
    const device = 'synthetic-worker-1';
    assert.equal((await app.client('POST', '/api/office/worker/heartbeat', {
      token: t1.workerToken, body: { instanceId: device, presence: 'ready' },
    })).status, 200);
    const claimed = await app.client('POST', '/api/office/worker/claim', {
      token: t1.workerToken, body: { instanceId: device },
    });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.json.job.id, first.json.id);
    const lease = {
      leaseId: claimed.json.job.leaseId,
      leaseVersion: claimed.json.job.leaseVersion,
      instanceId: device,
    };
    assert.equal((await app.client('POST', `/api/office/worker/jobs/${first.json.id}/start`, {
      token: t1.workerToken, body: lease,
    })).status, 200);
    const running = await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: org.aHead.workerToken });
    assert.equal(running.json.jobs[0].state, 'running');
    const progress = await app.client('POST', `/api/office/worker/jobs/${first.json.id}/progress`, {
      token: t1.workerToken, body: { ...lease, content: 'SECRET-VISIBLE-REPLY' },
    });
    assert.equal(progress.status, 200);
    const afterProgress = await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: org.aHead.workerToken });
    assert.equal(afterProgress.json.jobs[0].state, 'running');
    assert.ok(!afterProgress.text.includes('SECRET-VISIBLE-REPLY'));
    assert.equal((await app.client('POST', `/api/office/worker/jobs/${first.json.id}/complete`, {
      token: t1.workerToken, body: { ...lease, state: 'succeeded', result: 'SECRET-FINAL-RESULT' },
    })).status, 200);
    const completed = await app.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: t1.workerToken });
    assert.equal(completed.json.jobs[0].state, 'succeeded');
    assert.ok(!completed.text.includes('SECRET-FINAL-RESULT'));

    // Persistence across a backend restart against the same isolated data dir.
    const dataDir = app.dataDir;
    await app.close();
    reopened = await startApp({ dataDir });
    const persisted = await reopened.client('GET', `/api/campus/org/tasks/summary?officeKey=${t1.officeKey}`, { token: ADMIN });
    assert.equal(persisted.status, 200);
    assert.equal(persisted.json.jobs.length, 1);
    assert.equal(persisted.json.jobs[0].jobId, first.json.id);
    assert.equal(persisted.json.jobs[0].state, 'succeeded');
    assert.ok(!persisted.text.includes('SECRET-FINAL-RESULT'));
  } finally {
    if (reopened) await reopened.close();
    await app.close();
    fs.rmSync(app.dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('chat requests require a verified desktop bridge, dedupe, lease delivery, fail closed and never leak secrets', async () => {
  let clock = 1_800_000_000_000;
  const app = await startApp({ now: () => clock });
  try {
    const org = await createOrg(app);
    const t1 = await registerTalent(app, '合成对话发起者');
    const t2 = await registerTalent(app, '合成对话目标');
    const t3 = await registerTalent(app, '合成对话旁观者');
    await hire(app, ADMIN, t1.memberId, org.a1.id);
    await hire(app, ADMIN, t2.memberId, org.a2.id);
    await hire(app, ADMIN, t3.memberId, org.b1.id);
    const secrets = [t1.accountUuid, t2.accountUuid, t3.accountUuid,
      t1.workerToken, t2.workerToken, t3.workerToken, ADMIN];

    const statusOffline = await app.client('GET', `/api/campus/org/chat/status?officeKey=${t2.officeKey}`, { token: t1.workerToken });
    assert.equal(statusOffline.status, 200);
    assert.equal(statusOffline.json.bridgeConnected, false);
    assert.equal(statusOffline.json.eligible, false);
    assert.equal(statusOffline.json.reason, 'bridge_offline');
    for (const secret of secrets) assert.ok(!statusOffline.text.includes(secret));

    const offlineAttempt = await app.client('POST', '/api/campus/org/chat/requests', {
      token: t1.workerToken,
      body: { officeKey: t2.officeKey, memberId: t2.memberId, content: '未连接不应登记', requestId: 'chat-offline' },
    });
    assert.equal(offlineAttempt.status, 409);
    assert.match(offlineAttempt.text, /chat bridge offline/);

    // The target member's own Worker Token heartbeat marks its desktop bridge online.
    const presence = await app.client('POST', '/api/campus/org/chat/bridge/presence', {
      token: t2.workerToken, body: { instanceId: 'bridge-a' },
    });
    assert.equal(presence.status, 200);
    assert.equal(presence.json.memberId, t2.memberId);
    const statusOnline = await app.client('GET', `/api/campus/org/chat/status?officeKey=${t2.officeKey}`, { token: t1.workerToken });
    assert.equal(statusOnline.json.bridgeConnected, true);
    assert.equal(statusOnline.json.eligible, true);
    for (const secret of secrets) assert.ok(!statusOnline.text.includes(secret));

    const content = '合成连接器：请查看今天的排期';
    const created = await app.client('POST', '/api/campus/org/chat/requests', {
      token: t1.workerToken,
      body: { officeKey: t2.officeKey, memberId: t2.memberId, content, requestId: 'chat-1' },
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.state, 'pending');
    assert.equal(created.json.repeated, false);
    assert.ok(!created.text.includes(content), 'create response must not echo message body');
    for (const secret of secrets) assert.ok(!created.text.includes(secret));
    const repeated = await app.client('POST', '/api/campus/org/chat/requests', {
      token: t1.workerToken,
      body: { officeKey: t2.officeKey, memberId: t2.memberId, content, requestId: 'chat-1' },
    });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.json.id, created.json.id);
    assert.equal(repeated.json.repeated, true);
    const modified = await app.client('POST', '/api/campus/org/chat/requests', {
      token: t1.workerToken,
      body: { officeKey: t2.officeKey, memberId: t2.memberId, content: '不同内容', requestId: 'chat-1' },
    });
    assert.equal(modified.status, 409);

    // Another member cannot claim the target's inbox; admin token is not a worker token.
    assert.equal((await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: ADMIN, body: { instanceId: 'admin-should-fail' },
    })).status, 401);
    const otherClaim = await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: t3.workerToken, body: { instanceId: 'bridge-other' },
    });
    assert.equal(otherClaim.status, 200);
    assert.equal(otherClaim.json.items.length, 0);
    const claim = await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: t2.workerToken, body: { instanceId: 'bridge-a' },
    });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.items.length, 1);
    assert.equal(claim.json.items[0].id, created.json.id);
    assert.equal(claim.json.items[0].memberId, t2.memberId);
    assert.equal(claim.json.items[0].providerId, 'muse');
    assert.equal(claim.json.items[0].content, content);
    for (const secret of secrets) assert.ok(!claim.text.includes(secret));
    const claimAgain = await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: t2.workerToken, body: { instanceId: 'bridge-a' },
    });
    assert.equal(claimAgain.json.items.length, 0, 'claimed requests must not be leased twice');

    const delivering = await app.client('GET', `/api/campus/org/chat/requests/${created.json.id}`, { token: t1.workerToken });
    assert.equal(delivering.json.state, 'delivering');
    assert.ok(!delivering.text.includes(content));
    assert.equal((await app.client('GET', `/api/campus/org/chat/requests/${created.json.id}`, { token: t3.workerToken })).status, 404);
    const wrongLease = await app.client('POST', `/api/campus/org/chat/bridge/complete/${created.json.id}`, {
      token: t2.workerToken, body: { instanceId: 'wrong-instance', state: 'delivered' },
    });
    assert.equal(wrongLease.status, 409);
    const delivered = await app.client('POST', `/api/campus/org/chat/bridge/complete/${created.json.id}`, {
      token: t2.workerToken, body: { instanceId: 'bridge-a', state: 'delivered' },
    });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.json.state, 'delivered');
    const deliveredAgain = await app.client('POST', `/api/campus/org/chat/bridge/complete/${created.json.id}`, {
      token: t2.workerToken, body: { instanceId: 'bridge-a', state: 'delivered' },
    });
    assert.equal(deliveredAgain.json.repeated, true);
    const afterDelivered = await app.client('GET', `/api/campus/org/chat/requests/${created.json.id}`, { token: t1.workerToken });
    assert.equal(afterDelivered.json.state, 'delivered');
    assert.ok(afterDelivered.json.deliveredAt >= clock);
    assert.ok(!afterDelivered.text.includes(content));
    assert.equal((await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: t2.workerToken, body: { instanceId: 'bridge-a' },
    })).json.items.length, 0);

    // A failed desktop send is recorded distinctly and never becomes delivered.
    const failedCreate = await app.client('POST', '/api/campus/org/chat/requests', {
      token: t1.workerToken,
      body: { officeKey: t2.officeKey, memberId: t2.memberId, content: '第二条消息', requestId: 'chat-2' },
    });
    assert.equal(failedCreate.status, 200);
    const failedClaim = await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: t2.workerToken, body: { instanceId: 'bridge-a' },
    });
    assert.equal(failedClaim.json.items.length, 1);
    const failed = await app.client('POST', `/api/campus/org/chat/bridge/complete/${failedCreate.json.id}`, {
      token: t2.workerToken,
      body: { instanceId: 'bridge-a', state: 'failed', errorCode: 'desktop_send_failed' },
    });
    assert.equal(failed.status, 200);
    const failedView = await app.client('GET', `/api/campus/org/chat/requests/${failedCreate.json.id}`, { token: t1.workerToken });
    assert.equal(failedView.json.state, 'failed');
    assert.equal(failedView.json.errorCode, 'desktop_send_failed');

    // Lease expiry without a receipt becomes uncertain and is never auto-re-sent.
    const uncertainCreate = await app.client('POST', '/api/campus/org/chat/requests', {
      token: t1.workerToken,
      body: { officeKey: t2.officeKey, memberId: t2.memberId, content: '第三条消息', requestId: 'chat-3' },
    });
    assert.equal(uncertainCreate.status, 200);
    const oldClaim = await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: t2.workerToken, body: { instanceId: 'bridge-old' },
    });
    assert.equal(oldClaim.json.items.length, 1);
    clock += CHAT_LEASE_MS + 1;
    const newClaim = await app.client('POST', '/api/campus/org/chat/bridge/claim', {
      token: t2.workerToken, body: { instanceId: 'bridge-new' },
    });
    assert.equal(newClaim.status, 200);
    assert.equal(newClaim.json.items.length, 0, 'an expired delivery lease must not be re-sent automatically');
    const uncertainView = await app.client('GET', `/api/campus/org/chat/requests/${uncertainCreate.json.id}`, { token: t1.workerToken });
    assert.equal(uncertainView.json.state, 'uncertain');
    assert.equal(uncertainView.json.errorCode, 'delivery_receipt_missing');
    assert.equal((await app.client('GET', `/api/campus/org/chat/status?officeKey=${t2.officeKey}`, { token: t1.workerToken })).json.bridgeConnected, true);
    clock += CHAT_BRIDGE_TTL_MS + 1;
    const statusExpired = await app.client('GET', `/api/campus/org/chat/status?officeKey=${t2.officeKey}`, { token: t1.workerToken });
    assert.equal(statusExpired.json.bridgeConnected, false);
    assert.equal(statusExpired.json.reason, 'bridge_offline');
  } finally {
    await app.cleanup();
  }
});
