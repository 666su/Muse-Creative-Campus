import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../src/app.js';

const ADMIN = 'test-admin-token-0123456789abcdef';

async function startApp() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-meeting-test-'));
  const server = createServer({
    adminToken: ADMIN,
    dataDir,
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    officeSource: 'demo',
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = async (method, urlPath, { token, body } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(base + urlPath, { method, headers, body: payload });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json, text };
  };
  const cleanup = async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
  return { server, client, cleanup, scheduler: server.app.officeStore.office };
}

async function setupOrg(app) {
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
  const b1 = await dept('内容运营部', companyB.id);
  const d1 = await dept('短视频切片', null);
  const member = async (departmentId, name, role = 'employee') => (await app.client('POST', '/api/campus/org/members', {
    token: ADMIN,
    body: {
      departmentId, name, role, providerId: 'muse',
      accountUuid: crypto.randomUUID(),
    },
  })).json;
  const chair = await member(a1.id, '甲主持经理', 'manager');
  const aOther = await member(a1.id, '甲其他员工');
  const bManager = await member(b1.id, '乙部门负责人', 'manager');
  const bEmployee = await member(b1.id, '乙员工');
  const bOther = await member(b1.id, '乙未受邀员工');
  const dHead = await member(d1.id, '直属负责人', 'manager');
  const dEmployee = await member(d1.id, '直属员工');
  const pending = (await app.client('POST', '/api/campus/org/talent-pool/members', {
    token: ADMIN,
    body: {
      name: '待聘 Muse', providerId: 'muse',
      accountUuid: crypto.randomUUID(), role: 'employee',
    },
  })).json;
  return {
    companyA, companyB, a1, b1, d1, chair, aOther, bManager,
    bEmployee, bOther, dHead, dEmployee, pending,
  };
}

test('shared meeting rooms: cross-org HTTP flow uses worker tokens, explicit invite visibility and per-speaker departments', async () => {
  const app = await startApp();
  try {
    const org = await setupOrg(app);
    const rooms = await app.client('GET', '/api/campus/org/meeting-rooms');
    assert.equal(rooms.status, 200);
    assert.deepEqual(rooms.json.rooms.map(room => room.id), ['shared-a', 'shared-b']);

    const meetingBody = {
      scope: 'cross_org',
      roomId: 'shared-a',
      chairId: org.chair.memberId,
      participantIds: [org.bEmployee.memberId, org.dEmployee.memberId],
      title: '跨组织内容协作会',
      agenda: '确认跨公司排期与直属团队配合',
      requestId: 'http-cross-org-meeting-1',
    };
    // The chair convenes with their own manager Worker Token; no admin token.
    const created = await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken, body: meetingBody,
    });
    assert.equal(created.status, 200);
    assert.equal(created.json.scope, 'cross_org');
    assert.equal(created.json.roomId, 'shared-a');
    const retry = await app.client('POST', '/api/campus/org/meetings', {
      token: org.chair.workerToken, body: meetingBody,
    });
    assert.equal(retry.status, 200);
    assert.equal(retry.json.id, created.json.id);
    assert.equal(retry.json.repeated, true);

    // Unauthorized convening: an employee token cannot create a meeting as chair.
    const employeeAttempt = await app.client('POST', '/api/campus/org/meetings', {
      token: org.aOther.workerToken, body: { ...meetingBody, requestId: 'employee-attempt' },
    });
    assert.equal(employeeAttempt.status, 403);

    // Pending and non-invited members cannot see the meeting.
    const listFor = token => app.client('GET', '/api/campus/org/meetings', { token });
    const detailFor = (token, id) => app.client('GET', `/api/campus/org/meetings/${id}`, { token });
    for (const token of [org.chair.workerToken, org.bEmployee.workerToken, org.dEmployee.workerToken]) {
      const list = await listFor(token);
      assert.equal(list.status, 200);
      assert.ok(list.json.meetings.some(meeting => meeting.id === created.json.id));
      assert.equal((await detailFor(token, created.json.id)).status, 200);
    }
    for (const token of [org.aOther.workerToken, org.bManager.workerToken, org.bOther.workerToken, org.pending.workerToken]) {
      const list = await listFor(token);
      assert.equal(list.status, 200);
      assert.ok(!list.json.meetings.some(meeting => meeting.id === created.json.id));
      assert.equal((await detailFor(token, created.json.id)).status, 404);
    }
    const ownerList = await listFor(ADMIN);
    assert.ok(ownerList.json.meetings.some(meeting => meeting.id === created.json.id));

    // Cross-org meetings cannot be used as general cross-department dispatch.
    const crossDispatch = await app.client('POST', '/api/campus/org/jobs', {
      token: org.chair.workerToken,
      body: {
        departmentId: org.b1.id, targetMemberId: org.bEmployee.memberId,
        title: '普通跨公司派单', prompt: '不应允许', requestId: 'cross-dispatch-attempt',
      },
    });
    assert.equal(crossDispatch.status, 403);

    // Second active meeting in the same room is refused; the other room works.
    const roomConflict = await app.client('POST', '/api/campus/org/meetings', {
      token: org.dHead.workerToken,
      body: {
        ...meetingBody, chairId: org.dHead.memberId,
        participantIds: [org.aOther.memberId], requestId: 'room-conflict-http',
      },
    });
    assert.equal(roomConflict.status, 409);
    const roomB = await app.client('POST', '/api/campus/org/meetings', {
      token: org.dHead.workerToken,
      body: {
        ...meetingBody, roomId: 'shared-b', chairId: org.dHead.memberId,
        participantIds: [org.aOther.memberId], requestId: 'room-b-http',
      },
    });
    assert.equal(roomB.status, 200);
    assert.equal(roomB.json.roomId, 'shared-b');
    // Only owner cancels; the chair gets 403 and the owner succeeds.
    assert.equal((await app.client('POST', `/api/campus/org/meetings/${roomB.json.id}/cancel`, {
      token: org.dHead.workerToken, body: {},
    })).status, 403);
    assert.equal((await app.client('POST', `/api/campus/org/meetings/${roomB.json.id}/cancel`, {
      token: ADMIN, body: {},
    })).status, 200);

    // Department meeting keeps the old no-room / same-department behavior.
    const legacy = await app.client('POST', '/api/campus/org/meetings', {
      token: org.bManager.workerToken,
      body: {
        departmentId: org.b1.id, chairId: org.bManager.memberId,
        participantIds: [org.bOther.memberId],
        title: '部门内部例会', agenda: '沿用旧流程', requestId: 'http-legacy-meeting',
      },
    });
    assert.equal(legacy.status, 200);
    const legacyView = await detailFor(org.bManager.workerToken, legacy.json.id);
    assert.equal(legacyView.json.meeting.scope, 'department');
    assert.equal(legacyView.json.meeting.roomId, null);
    assert.equal((await detailFor(org.bEmployee.workerToken, legacy.json.id)).status, 404);

    // Advance the cross-org meeting through the real worker HTTP routes.
    const device = member => 'http-device-' + member.memberId;
    const runTurn = async (member, expectedDepartmentId, text) => {
      app.scheduler.sweep();
      const heartbeat = await app.client('POST', '/api/office/worker/heartbeat', {
        token: member.workerToken, body: { instanceId: device(member), presence: 'ready' },
      });
      assert.equal(heartbeat.status, 200);
      const claimed = await app.client('POST', '/api/office/worker/claim', {
        token: member.workerToken, body: { instanceId: device(member) },
      });
      assert.equal(claimed.status, 200);
      assert.ok(claimed.json.job);
      assert.equal(claimed.json.job.departmentId, expectedDepartmentId);
      const lease = {
        leaseId: claimed.json.job.leaseId,
        leaseVersion: claimed.json.job.leaseVersion,
        instanceId: device(member),
      };
      assert.equal((await app.client('POST', `/api/office/worker/jobs/${claimed.json.job.id}/start`, {
        token: member.workerToken, body: lease,
      })).status, 200);
      assert.equal((await app.client('POST', `/api/office/worker/jobs/${claimed.json.job.id}/complete`, {
        token: member.workerToken, body: { ...lease, state: 'succeeded', result: text },
      })).status, 200);
    };
    await runTurn(org.chair, org.a1.id, '开场：确认跨组织目标');
    app.scheduler.sweep();
    const queuedTurn = app.scheduler.snapshot().jobs.find(job => job.title.includes('成员汇报'));
    assert.ok(queuedTurn);
    const cancelAttempt = await app.client('POST', `/api/office/worker/manager/jobs/${queuedTurn.id}/cancel`, {
      token: org.bManager.workerToken, body: {},
    });
    assert.equal(cancelAttempt.status, 409);
    // A non-invited manager must not see the queued meeting-turn job or meeting.
    const bManagerView = await app.client('GET', '/api/office/worker/manager', { token: org.bManager.workerToken });
    assert.equal(bManagerView.status, 200);
    assert.ok(!bManagerView.json.meetings.some(meeting => meeting.id === created.json.id));
    assert.ok(!bManagerView.text.includes('跨组织内容协作会'));
    assert.ok(!bManagerView.json.jobs.some(job => /成员汇报|跨组织内容协作会/.test(String(job.title))));
    await runTurn(org.bEmployee, org.b1.id, '乙品牌汇报：排期已确认');
    await runTurn(org.dEmployee, org.d1.id, '直属汇报：切片素材就绪');
    await runTurn(org.bEmployee, org.b1.id, '乙品牌讨论：需要直属补充二次剪辑');
    await runTurn(org.dEmployee, org.d1.id, '直属讨论：今天下午可交付');
    await runTurn(org.chair, org.a1.id, '纪要：乙品牌确认排期，直属今天下午交付二次剪辑');
    app.scheduler.sweep();

    const finished = await detailFor(org.bEmployee.workerToken, created.json.id);
    assert.equal(finished.status, 200);
    assert.equal(finished.json.meeting.state, 'finished');
    assert.deepEqual(finished.json.meeting.turns.map(turn => turn.text), [
      '开场：确认跨组织目标',
      '乙品牌汇报：排期已确认',
      '直属汇报：切片素材就绪',
      '乙品牌讨论：需要直属补充二次剪辑',
      '直属讨论：今天下午可交付',
      '纪要：乙品牌确认排期，直属今天下午交付二次剪辑',
    ]);
    assert.deepEqual(finished.json.meeting.turns.map(turn => turn.departmentId), [
      org.a1.id, org.b1.id, org.d1.id, org.b1.id, org.d1.id, org.a1.id,
    ]);
    assert.equal(finished.json.meeting.turns.at(-1).phase, 'minutes');
    const bManagerAfter = await app.client('GET', '/api/office/worker/manager', { token: org.bManager.workerToken });
    assert.equal(bManagerAfter.status, 200);
    assert.ok(!bManagerAfter.text.includes('乙品牌汇报'));
    assert.ok(!bManagerAfter.text.includes('纪要：乙品牌'));
    assert.ok(!bManagerAfter.json.jobs.some(job => finished.json.meeting.turns.some(turn => turn.jobId === job.id)));
    // Invited participants see statements/minutes; uninvited and pending stay denied.
    assert.equal((await detailFor(org.dEmployee.workerToken, created.json.id)).status, 200);
    assert.equal((await detailFor(org.aOther.workerToken, created.json.id)).status, 404);
    assert.equal((await detailFor(org.bOther.workerToken, created.json.id)).status, 404);
    assert.equal((await detailFor(org.pending.workerToken, created.json.id)).status, 404);
    // Pending Muse still cannot claim any task.
    const pendingHeartbeat = await app.client('POST', '/api/office/worker/heartbeat', {
      token: org.pending.workerToken, body: { instanceId: 'pending-http', presence: 'ready' },
    });
    assert.equal(pendingHeartbeat.status, 200);
    const pendingClaim = await app.client('POST', '/api/office/worker/claim', {
      token: org.pending.workerToken, body: { instanceId: 'pending-http' },
    });
    assert.equal(pendingClaim.status, 200);
    assert.equal(pendingClaim.json.job, null);
  } finally {
    await app.cleanup();
  }
});
