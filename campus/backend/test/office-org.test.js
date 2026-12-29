import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../src/app.js';
import { openOfficeStore } from '../src/office.js';

const ADMIN = 'test-admin-token-0123456789abcdef';

async function startApp(overrides = {}) {
  const dataDir = overrides.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'campus-org-test-'));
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
  const direct1 = await dept('短视频切片', null);
  const member = async (departmentId, name, role = 'manager') => (await app.client('POST', '/api/campus/org/members', {
    token: ADMIN,
    body: { departmentId, name, role, providerId: 'muse', accountUuid: crypto.randomUUID() },
  })).json;
  const aHead = await member(a1.id, '甲部门负责人');
  const aCompanyManager = await member(a1.id, '甲公司经理');
  const bHead = await member(b1.id, '乙部门负责人');
  const dHead = await member(direct1.id, '直属切片负责人');
  const setManager = await app.client('POST', `/api/campus/org/companies/${companyA.id}/manager`, {
    token: ADMIN, body: { memberId: aCompanyManager.memberId },
  });
  assert.equal(setManager.status, 200);
  return { companyA, companyB, a1, a2, b1, direct1, aHead, aCompanyManager, bHead, dHead };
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

test('org overview, paginated directory and office route expose only minimal fields', async () => {
  const app = await startApp();
  try {
    const org = await createOrg(app);
    const talents = [];
    for (let i = 1; i <= 25; i += 1) talents.push(await registerTalent(app, `合成 Muse ${String(i).padStart(3, '0')}`));
    const accountUuids = talents.map(item => item.accountUuid);
    const workerTokens = talents.map(item => item.workerToken);

    const overview = await app.client('GET', '/api/campus/org/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.json.source.kind, 'office-sqlite');
    assert.equal(overview.json.source.dataKind, 'demo');
    assert.equal(overview.json.source.demo, true);
    assert.equal(overview.json.totals.companies, 2);
    assert.equal(overview.json.totals.departments, 4);
    assert.equal(overview.json.totals.talentPool, 25);
    assert.equal(overview.json.totals.members, 4);
    assert.ok(!('members' in overview.json));
    assert.ok(!('talentPoolMembers' in overview.json));
    assert.equal(overview.json.companies.find(c => c.id === org.companyA.id).manager.memberId, org.aCompanyManager.memberId);
    const a1Summary = overview.json.companies.find(c => c.id === org.companyA.id).departments.find(d => d.id === org.a1.id);
    assert.ok(a1Summary.heads.some(person => person.memberId === org.aHead.memberId));
    assert.ok(a1Summary.heads.some(person => person.memberId === org.aCompanyManager.memberId));
    assert.equal(overview.json.direct.departments.find(d => d.id === org.direct1.id).head.memberId, org.dHead.memberId);
    for (const secret of [...accountUuids, ...workerTokens, ADMIN, 'accountUuid', 'workerToken', 'messages', 'result', 'prompt']) {
      assert.ok(!overview.text.includes(secret), `overview leaked ${secret.slice(0, 12)}`);
    }
    assert.ok(!overview.text.includes('合成 Muse 001'));

    // Paginated talent market: 10 per page, no duplicates, no account UUIDs.
    const seen = new Set();
    let cursor = '';
    let pages = 0;
    for (;;) {
      const page = await app.client('GET', `/api/campus/org/talent-pool/members?limit=10${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      assert.equal(page.status, 200);
      assert.ok(page.json.items.length <= 10);
      for (const item of page.json.items) {
        assert.ok(!seen.has(item.memberId));
        seen.add(item.memberId);
        assert.match(item.officeKey, /^muse_[0-9a-f]{24}$/);
        assert.equal(item.officeRoute, `/office/${item.officeKey}`);
        assert.equal(item.inTalentPool, true);
        assert.equal(item.providerId, 'muse');
        assert.equal(item.capabilities.execute, true);
        assert.ok(!('accountUuid' in item) && !('museUuid' in item) && !('workerToken' in item));
      }
      for (const secret of [...accountUuids, ...workerTokens, 'accountUuid']) {
        assert.ok(!page.text.includes(secret));
      }
      pages += 1;
      if (!page.json.hasMore) break;
      cursor = page.json.nextCursor;
      assert.ok(cursor);
      assert.ok(pages < 10);
    }
    assert.equal(seen.size, 25);
    assert.equal(pages, 3);

    const badLimit = await app.client('GET', '/api/campus/org/talent-pool/members?limit=51');
    assert.equal(badLimit.status, 400);
    const badCursor = await app.client('GET', '/api/campus/org/talent-pool/members?cursor=not-a-cursor');
    assert.equal(badCursor.status, 400);

    const target = talents[0];
    const office = await app.client('GET', `/api/campus/org/offices/${target.officeKey}`);
    assert.equal(office.status, 200);
    assert.equal(office.json.memberId, target.memberId);
    assert.equal(office.json.officeKey, target.officeKey);
    assert.equal(office.json.affiliation.type, 'talent_pool');
    assert.equal(office.json.inTalentPool, true);
    assert.equal(office.json.capabilities.execute, true);
    for (const secret of [target.accountUuid, target.workerToken, 'accountUuid', 'workerToken']) {
      assert.ok(!office.text.includes(secret));
    }
    const missing = await app.client('GET', '/api/campus/org/offices/muse_000000000000000000000000');
    assert.equal(missing.status, 404);
    const bareUuid = await app.client('GET', `/api/campus/org/offices/${target.accountUuid}`);
    assert.equal(bareUuid.status, 404);

    // The full owner snapshot is deliberately not mounted on the campus chain.
    assert.equal((await app.client('GET', '/api/office/snapshot', { token: ADMIN })).status, 404);
    assert.equal((await app.client('GET', '/api/office/snapshot')).status, 404);

    // The existing worker self route still works with the office worker token.
    const self = await app.client('GET', '/api/office/worker/self', { token: target.workerToken });
    assert.equal(self.status, 200);
    assert.equal(self.json.providerId, 'muse');
    assert.equal(self.json.inTalentPool, true);
    assert.equal(self.json.officeKey, target.officeKey);
  } finally {
    await app.cleanup();
  }
});

test('org backend HTTP: running employee exchanges messages with manager, outsider isolated, task untouched', async () => {
  const app = await startApp();
  try {
    const org = await createOrg(app);
    const createMember = async (departmentId, name) => {
      const res = await app.client('POST', '/api/campus/org/members', {
        token: ADMIN,
        body: { departmentId, name, role: 'employee', providerId: 'muse', accountUuid: crypto.randomUUID() },
      });
      assert.equal(res.status, 201);
      return res.json;
    };
    const employee = await createMember(org.a1.id, '合成下属');
    const outsider = await createMember(org.b1.id, '隔离外人');

    const submitted = await app.client('POST', '/api/campus/org/jobs', {
      token: ADMIN,
      body: {
        departmentId: org.a1.id, targetMemberId: employee.memberId,
        title: '运行中消息验证', prompt: '保持当前任务运行', requestId: 'campus-message-job-1',
      },
    });
    assert.equal(submitted.status, 200);
    const claimed = await app.client('POST', '/api/office/worker/connector/claim', {
      token: employee.workerToken, body: {},
    });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.json.state, 'running');
    assert.equal(claimed.json.job.id, submitted.json.id);
    assert.equal(claimed.json.messaging.available, true);
    assert.equal(claimed.json.messaging.pullOnly, true);

    const db = app.server.app.officeStore.office.db;
    const jobBefore = db.prepare('SELECT * FROM office_jobs WHERE id=?').get(submitted.json.id);
    const memberBefore = db.prepare('SELECT * FROM office_members WHERE id=?').get(employee.memberId);
    assert.equal(jobBefore.state, 'running');
    assert.equal(memberBefore.presence, 'busy');

    // Admin/owner tokens are not worker tokens; employee cannot use manager route.
    assert.equal((await app.client('GET', '/api/office/worker/messages', { token: ADMIN })).status, 401);
    assert.equal((await app.client('POST', '/api/office/worker/manager/messages', {
      token: employee.workerToken,
      body: { recipientId: org.aHead.memberId, content: '越权路由', requestId: 'campus-emp-manager-1' },
    })).status, 403);

    // Manager -> managed employee while running, through the existing manager route.
    const sent = await app.client('POST', '/api/office/worker/manager/messages', {
      token: org.aHead.workerToken,
      body: { recipientId: employee.memberId, content: '当前进度？', requestId: 'campus-m1' },
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.json.state, 'inboxed');
    assert.equal(sent.json.readAt, null);
    const repeated = await app.client('POST', '/api/office/worker/manager/messages', {
      token: org.aHead.workerToken,
      body: { recipientId: employee.memberId, content: '当前进度？', requestId: 'campus-m1' },
    });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.json.id, sent.json.id);
    assert.equal(repeated.json.repeated, true);
    assert.equal((await app.client('POST', '/api/office/worker/manager/messages', {
      token: org.aHead.workerToken,
      body: { recipientId: employee.memberId, content: '篡改', requestId: 'campus-m1' },
    })).status, 409);

    // Employee pulls from the connector tool while running and resolves contacts by id/name/role.
    const inbox = await app.client('GET', '/api/office/worker/connector/messages', { token: employee.workerToken });
    assert.equal(inbox.status, 200);
    assert.equal(inbox.json.unreadCount, 1);
    assert.equal(inbox.json.messages[0].id, sent.json.id);
    assert.equal(inbox.json.messages[0].state, 'inboxed');
    assert.deepEqual(inbox.json.contacts.map(c => c.id).sort(), [org.aHead.memberId, org.aCompanyManager.memberId].sort());
    assert.ok(inbox.json.contacts.every(c => Object.keys(c).sort().join(',') === 'id,name,role'));
    assert.ok(!inbox.text.includes(employee.workerToken) && !inbox.text.includes(org.aHead.workerToken));

    // Recipient-only read receipt, persisted and idempotent.
    assert.equal((await app.client('POST', `/api/office/worker/connector/messages/${sent.json.id}/read`, {
      token: org.aHead.workerToken, body: {},
    })).status, 403);
    assert.equal((await app.client('POST', `/api/office/worker/connector/messages/${sent.json.id}/read`, {
      token: outsider.workerToken, body: {},
    })).status, 404);
    const read = await app.client('POST', `/api/office/worker/connector/messages/${sent.json.id}/read`, {
      token: employee.workerToken, body: {},
    });
    assert.equal(read.status, 200);
    assert.equal(read.json.state, 'read');
    assert.ok(read.json.readAt != null);
    const readAgain = await app.client('POST', `/api/office/worker/connector/messages/${sent.json.id}/read`, {
      token: employee.workerToken, body: {},
    });
    assert.equal(readAgain.json.repeated, true);
    assert.equal(readAgain.json.readAt, read.json.readAt);

    const managerInbox = await app.client('GET', '/api/office/worker/messages', { token: org.aHead.workerToken });
    assert.equal(managerInbox.status, 200);
    assert.equal(managerInbox.json.messages.find(m => m.id === sent.json.id).state, 'read');
    assert.ok(managerInbox.json.contacts.some(c => c.id === employee.memberId));
    assert.ok(managerInbox.json.contacts.some(c => c.id === org.bHead.memberId));
    assert.ok(!managerInbox.json.contacts.some(c => c.id === outsider.memberId));

    // Employee replies through the general route; manager reads and sees the receipt.
    const reply = await app.client('POST', '/api/office/worker/messages', {
      token: employee.workerToken,
      body: { recipientId: org.aHead.memberId, content: '正在处理', requestId: 'campus-r1' },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.json.state, 'inboxed');
    const managerRead = await app.client('POST', `/api/office/worker/connector/messages/${reply.json.id}/read`, {
      token: org.aHead.workerToken, body: {},
    });
    assert.equal(managerRead.status, 200);
    assert.equal(managerRead.json.state, 'read');
    const employeeInbox = await app.client('GET', '/api/office/worker/messages', { token: employee.workerToken });
    assert.equal(employeeInbox.json.messages.find(m => m.id === reply.json.id).state, 'read');
    assert.equal(employeeInbox.json.messages.find(m => m.id === reply.json.id).readAt, managerRead.json.readAt);

    // Isolation: outsider sees no mail from another company, and cross-company
    // manager/employee contacts are denied while manager<->manager still works.
    const outInbox = await app.client('GET', '/api/office/worker/messages', { token: outsider.workerToken });
    assert.equal(outInbox.status, 200);
    assert.deepEqual(outInbox.json.messages, []);
    assert.deepEqual(outInbox.json.contacts.map(c => c.id), [org.bHead.memberId]);
    assert.equal((await app.client('POST', '/api/office/worker/messages', {
      token: outsider.workerToken,
      body: { recipientId: employee.memberId, content: '越权', requestId: 'campus-out-1' },
    })).status, 403);
    assert.equal((await app.client('POST', '/api/office/worker/messages', {
      token: outsider.workerToken,
      body: { recipientId: org.aHead.memberId, content: '越权', requestId: 'campus-out-2' },
    })).status, 403);
    assert.equal((await app.client('POST', '/api/office/worker/messages', {
      token: org.aHead.workerToken,
      body: { recipientId: outsider.memberId, content: '跨公司员工', requestId: 'campus-cross-emp-1' },
    })).status, 403);
    assert.equal((await app.client('POST', '/api/office/worker/messages', {
      token: org.bHead.workerToken,
      body: { recipientId: employee.memberId, content: '跨公司员工', requestId: 'campus-cross-emp-2' },
    })).status, 403);
    const crossManager = await app.client('POST', '/api/office/worker/manager/messages', {
      token: org.aHead.workerToken,
      body: { recipientId: org.bHead.memberId, content: '经理协作仍可用', requestId: 'campus-cross-manager-1' },
    });
    assert.equal(crossManager.status, 200);
    assert.equal(crossManager.json.state, 'inboxed');

    // Message traffic did not create tasks or alter the running task/presence.
    assert.deepEqual(db.prepare('SELECT * FROM office_jobs WHERE id=?').get(submitted.json.id), jobBefore);
    assert.deepEqual(db.prepare('SELECT * FROM office_members WHERE id=?').get(employee.memberId), memberBefore);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM office_jobs').get().n, 1);
  } finally {
    await app.cleanup();
  }
});

test('declared real source stays real even when no Muse connector is online', async () => {
  const app = await startApp({ officeSource: 'real' });
  try {
    await createOrg(app);
    const overview = await app.client('GET', '/api/campus/org/overview');
    assert.equal(overview.status, 200);
    assert.equal(overview.json.source.dataKind, 'real');
    assert.equal(overview.json.source.demo, false);
    assert.equal(overview.json.source.realMuseConnectors, 0);
  } finally {
    await app.cleanup();
  }
});

test('hire/return authorization, pending isolation, dispatch flow and concurrent hire', async () => {
  const app = await startApp();
  try {
    const org = await createOrg(app);
    const talents = [];
    for (let i = 1; i <= 9; i += 1) talents.push(await registerTalent(app, `流程 Muse ${i}`));
    const [t1, t2, t3, t4, t5, t6, t7, t8, t9] = talents;
    const t1Device = 'pending-device';

    // Pending Muse can heartbeat but never claims a task.
    const pendingHeartbeat = await app.client('POST', '/api/office/worker/heartbeat', {
      token: t1.workerToken, body: { instanceId: t1Device, presence: 'ready' },
    });
    assert.equal(pendingHeartbeat.status, 200);
    const pendingClaim = await app.client('POST', '/api/office/worker/claim', {
      token: t1.workerToken, body: { instanceId: t1Device },
    });
    assert.equal(pendingClaim.status, 200);
    assert.equal(pendingClaim.json.job, null);

    // Department head can hire only into the home department.
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t1.memberId}/hire`, {
      token: org.aHead.workerToken, body: { departmentId: org.a2.id },
    })).status, 403);
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t1.memberId}/hire`, {
      token: org.aHead.workerToken, body: { departmentId: org.b1.id },
    })).status, 403);
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t1.memberId}/hire`, {
      token: org.aHead.workerToken, body: { departmentId: org.direct1.id },
    })).status, 403);
    const hiredByHead = await app.client('POST', `/api/campus/org/talent-pool/members/${t1.memberId}/hire`, {
      token: org.aHead.workerToken, body: { departmentId: org.a1.id },
    });
    assert.equal(hiredByHead.status, 200);
    assert.equal(hiredByHead.json.memberId, t1.memberId);
    assert.equal(hiredByHead.json.departmentId, org.a1.id);

    // Company manager can hire into its own company, never another brand or group-direct.
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t2.memberId}/hire`, {
      token: org.aCompanyManager.workerToken, body: { departmentId: org.b1.id },
    })).status, 403);
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t2.memberId}/hire`, {
      token: org.aCompanyManager.workerToken, body: { departmentId: org.direct1.id },
    })).status, 403);
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t2.memberId}/hire`, {
      token: org.aCompanyManager.workerToken, body: { departmentId: org.a2.id },
    })).status, 200);

    // Group-direct head can hire only into the direct department.
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t3.memberId}/hire`, {
      token: org.dHead.workerToken, body: { departmentId: org.a1.id },
    })).status, 403);
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t3.memberId}/hire`, {
      token: org.dHead.workerToken, body: { departmentId: org.direct1.id },
    })).status, 200);

    // Owner (campus admin) can hire into any department.
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t4.memberId}/hire`, {
      token: ADMIN, body: { departmentId: org.b1.id },
    })).status, 200);

    // Office identity is stable across hiring; the department roster now shows the member.
    const officeAfterHire = await app.client('GET', `/api/campus/org/offices/${t1.officeKey}`);
    assert.equal(officeAfterHire.status, 200);
    assert.equal(officeAfterHire.json.memberId, t1.memberId);
    assert.equal(officeAfterHire.json.officeKey, t1.officeKey);
    assert.equal(officeAfterHire.json.affiliation.type, 'brand');
    assert.equal(officeAfterHire.json.affiliation.departmentId, org.a1.id);
    assert.ok(!officeAfterHire.text.includes(t1.accountUuid));
    const roster = await app.client('GET', `/api/campus/org/departments/${org.a1.id}/members?limit=20`);
    assert.equal(roster.status, 200);
    assert.ok(roster.json.items.some(item => item.memberId === t1.memberId));
    assert.ok(roster.json.items.every(item => !('accountUuid' in item)));
    const poolAfterHire = await app.client('GET', '/api/campus/org/talent-pool/members?limit=50');
    assert.ok(!poolAfterHire.json.items.some(item => item.memberId === t1.memberId));

    // Dispatch: the hired member enters the existing task flow and can claim/complete.
    const submitted = await app.client('POST', '/api/campus/org/jobs', {
      token: ADMIN,
      body: {
        departmentId: org.a1.id, targetMemberId: t1.memberId,
        title: '派单验证', prompt: '按已有安全权限执行', requestId: 'campus-dispatch-1',
      },
    });
    assert.equal(submitted.status, 200);
    assert.equal(submitted.json.state, 'queued');
    const hiredHeartbeat = await app.client('POST', '/api/office/worker/heartbeat', {
      token: t1.workerToken, body: { instanceId: t1Device, presence: 'ready' },
    });
    assert.equal(hiredHeartbeat.status, 200);
    const claimed = await app.client('POST', '/api/office/worker/claim', {
      token: t1.workerToken, body: { instanceId: t1Device },
    });
    assert.equal(claimed.status, 200);
    assert.equal(claimed.json.job.id, submitted.json.id);
    const lease = {
      leaseId: claimed.json.job.leaseId,
      leaseVersion: claimed.json.job.leaseVersion,
      instanceId: t1Device,
    };
    assert.equal((await app.client('POST', `/api/office/worker/jobs/${submitted.json.id}/start`, {
      token: t1.workerToken, body: lease,
    })).status, 200);
    assert.equal((await app.client('POST', `/api/office/worker/jobs/${submitted.json.id}/complete`, {
      token: t1.workerToken, body: { ...lease, state: 'succeeded', result: '任务完成' },
    })).status, 200);

    // A pending member cannot be targeted by dispatch.
    const pendingTarget = await app.client('POST', '/api/campus/org/jobs', {
      token: ADMIN,
      body: {
        departmentId: org.a1.id, targetMemberId: t5.memberId,
        title: '不应命中待聘', prompt: '待聘不可领任务', requestId: 'campus-dispatch-pending',
      },
    });
    assert.equal(pendingTarget.status, 403);

    // Cross-organization manager contact is allowed but never grants hiring authority.
    const message = await app.client('POST', '/api/office/worker/manager/messages', {
      token: org.aHead.workerToken,
      body: { recipientId: org.bHead.memberId, content: '跨公司联系：仅沟通', requestId: 'cross-org-msg-1' },
    });
    assert.equal(message.status, 200);
    assert.equal((await app.client('POST', `/api/campus/org/talent-pool/members/${t6.memberId}/hire`, {
      token: org.aHead.workerToken, body: { departmentId: org.b1.id },
    })).status, 403);
    const employeeMessage = await app.client('POST', '/api/office/worker/manager/messages', {
      token: t1.workerToken,
      body: { recipientId: org.bHead.memberId, content: '普通成员不能走经理消息路由', requestId: 'employee-msg-1' },
    });
    assert.equal(employeeMessage.status, 403);

    // Manager snapshots are scoped: company manager sees only its company; dept head only its department.
    const companyView = await app.client('GET', '/api/office/worker/manager', { token: org.aCompanyManager.workerToken });
    assert.equal(companyView.status, 200);
    assert.deepEqual(companyView.json.managedDepartmentIds.sort(), [org.a1.id, org.a2.id].sort());
    assert.ok(!companyView.json.departments.some(d => d.id === org.b1.id || d.id === org.direct1.id));
    assert.ok(!companyView.text.includes('跨公司联系：仅沟通'));
    const headView = await app.client('GET', '/api/office/worker/manager', { token: org.aHead.workerToken });
    assert.equal(headView.status, 200);
    assert.deepEqual(headView.json.managedDepartmentIds, [org.a1.id]);

    // Return is owner-only, preserves the office key, and refuses members with unfinished tasks.
    assert.equal((await app.client('POST', `/api/campus/org/members/${t2.memberId}/return`, {
      token: org.aHead.workerToken, body: {},
    })).status, 403);
    const returned = await app.client('POST', `/api/campus/org/members/${t2.memberId}/return`, {
      token: ADMIN, body: {},
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.json.inTalentPool, true);
    const officeAfterReturn = await app.client('GET', `/api/campus/org/offices/${t2.officeKey}`);
    assert.equal(officeAfterReturn.json.memberId, t2.memberId);
    assert.equal(officeAfterReturn.json.officeKey, t2.officeKey);
    assert.equal(officeAfterReturn.json.inTalentPool, true);

    const queuedForT4 = await app.client('POST', '/api/campus/org/jobs', {
      token: ADMIN,
      body: {
        departmentId: org.b1.id, targetMemberId: t4.memberId,
        title: '未完成任务阻止退回', prompt: '检查退回保护', requestId: 'campus-return-guard',
      },
    });
    assert.equal(queuedForT4.status, 200);
    assert.equal((await app.client('POST', `/api/campus/org/members/${t4.memberId}/return`, {
      token: ADMIN, body: {},
    })).status, 409);

    // Simultaneous hire of the same Muse: exactly one succeeds.
    const race = await Promise.all([
      app.client('POST', `/api/campus/org/talent-pool/members/${t7.memberId}/hire`, {
        token: ADMIN, body: { departmentId: org.a1.id },
      }),
      app.client('POST', `/api/campus/org/talent-pool/members/${t7.memberId}/hire`, {
        token: ADMIN, body: { departmentId: org.b1.id },
      }),
    ]);
    assert.deepEqual(race.map(item => item.status).sort(), [200, 409]);
    const raceOffice = await app.client('GET', `/api/campus/org/offices/${t7.officeKey}`);
    assert.equal(raceOffice.json.officeKey, t7.officeKey);
    assert.ok([org.a1.id, org.b1.id].includes(raceOffice.json.affiliation.departmentId));

    // Hark capability is not upgraded to Muse execution (no fallback).
    const hark = await app.client('POST', '/api/campus/org/members', {
      token: ADMIN,
      body: {
        departmentId: org.a1.id, name: 'Hark 绑定示例', role: 'employee',
        providerId: 'hark', accountUuid: crypto.randomUUID(),
      },
    });
    assert.equal(hark.status, 201);
    const harkOffice = await app.client('GET', `/api/campus/org/offices/${hark.json.officeKey}`);
    assert.equal(harkOffice.status, 200);
    assert.equal(harkOffice.json.providerId, 'hark');
    assert.equal(harkOffice.json.capabilities.execute, false);
    assert.equal(harkOffice.json.capabilities.dispatch, false);
    assert.equal(harkOffice.json.capabilities.meeting, false);
    assert.equal(harkOffice.json.capabilities.chat, true);
    const harkSelf = await app.client('GET', '/api/office/worker/self', { token: hark.json.workerToken });
    assert.equal(harkSelf.json.providerId, 'hark');
    assert.equal(harkSelf.json.museUuid, null);
    const harkHeartbeat = await app.client('POST', '/api/office/worker/heartbeat', {
      token: hark.json.workerToken, body: { instanceId: 'hark-device', presence: 'ready' },
    });
    assert.equal(harkHeartbeat.status, 409);
    const harkClaim = await app.client('POST', '/api/office/worker/claim', {
      token: hark.json.workerToken, body: { instanceId: 'hark-device' },
    });
    assert.equal(harkClaim.status, 200);
    assert.equal(harkClaim.json.job, null);

    // Directory/office projections still never expose the cross-org message text or account UUIDs.
    for (const route of [
      '/api/campus/org/overview',
      `/api/campus/org/offices/${t1.officeKey}`,
      `/api/campus/org/departments/${org.a1.id}/members?limit=50`,
    ]) {
      const res = await app.client('GET', route);
      assert.ok(!res.text.includes('跨公司联系：仅沟通'));
      assert.ok(!res.text.includes(t1.accountUuid));
      assert.ok(!res.text.includes('任务完成'));
    }
  } finally {
    await app.cleanup();
  }
});

test('vault claims and failed office initialization are released for a clean retry', async () => {
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-vault-a-'));
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-vault-b-'));
  try {
    const storeA = openOfficeStore({ dataDir: dirA });
    assert.throws(() => openOfficeStore({ dataDir: dirB }), /already claimed/);
    storeA.close();
    const storeB = openOfficeStore({ dataDir: dirB });
    storeB.close();

    // DatabaseSync failure must not leave a vault claim behind.
    const blockedPath = path.join(dirB, 'blocked-office.sqlite3');
    fs.mkdirSync(blockedPath);
    assert.throws(() => openOfficeStore({ dbPath: blockedPath }));
    fs.rmdirSync(blockedPath);
    const retried = openOfficeStore({ dbPath: blockedPath });
    retried.close();
  } finally {
    fs.rmSync(dirA, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    fs.rmSync(dirB, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }

  // createServer must close the ordinary campus store if the office DB fails,
  // and the same process must be able to retry after fixing the path.
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-init-retry-'));
  try {
    const badOffice = path.join(dataDir, 'bad-office.sqlite3');
    fs.mkdirSync(badOffice);
    assert.throws(() => createServer({
      adminToken: ADMIN, dataDir, officeDbPath: badOffice, accountStationUrl: null, env: {},
    }));
    fs.rmSync(badOffice, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    fs.mkdirSync(dataDir, { recursive: true });
    const app = await startApp({ dataDir });
    try {
      const health = await app.client('GET', '/api/campus/health');
      assert.equal(health.status, 200);
    } finally {
      await app.cleanup();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
