import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setVaultKeyFile } from '../src/vault.js';
import { createApp } from '../src/server.js';
import { officeKeyForMemberId } from '../src/office-scheduler.js';

test('root server mounts campus org routes on the same OfficeScheduler as legacy worker URLs', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-org-bridge-'));
  setVaultKeyFile(path.join(base, 'vault.key'));
  const owner = 'isolated-owner-token';
  const app = await createApp({
    dataDir: path.join(base, 'data'),
    workspaceRoot: path.join(base, 'work'),
    token: owner,
    officeSource: 'real',
  });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    const root = `http://127.0.0.1:${port}`;
    const call = async (method, route, { token, body } = {}) => {
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(root + route, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: response.status, data };
    };

    const company = await call('POST', '/api/office/companies', { token: owner, body: { name: 'TechCircuit' } });
    assert.equal(company.status, 200, JSON.stringify(company.data));
    const department = await call('POST', '/api/office/departments', {
      token: owner, body: { name: '内容运营部', companyId: company.data.id, maxOpenTasks: 20 },
    });
    assert.equal(department.status, 200, JSON.stringify(department.data));
    const manager = await call('POST', '/api/office/members', {
      token: owner,
      body: {
        departmentId: department.data.id, name: 'Manager', role: 'manager', museUuid: randomUUID(),
      },
    });
    assert.equal(manager.status, 200, JSON.stringify(manager.data));
    const worker = await call('POST', '/api/office/members', {
      token: owner,
      body: {
        departmentId: department.data.id, name: 'Worker', museUuid: randomUUID(),
      },
    });
    assert.equal(worker.status, 200, JSON.stringify(worker.data));
    const managerSet = await call('POST', `/api/office/companies/${company.data.id}/manager`, {
      token: owner, body: { memberId: manager.data.id },
    });
    assert.equal(managerSet.status, 200, JSON.stringify(managerSet.data));

    // New campus projection is NOT public on the root/VPS server: it requires
    // the owner token or a Worker Token and reads the same scheduler/database.
    assert.equal((await call('GET', '/api/campus/org/overview')).status, 401);
    assert.equal((await call('GET', `/api/campus/org/overview?token=${encodeURIComponent(owner)}`)).status, 401);
    const overview = await call('GET', '/api/campus/org/overview', { token: owner });
    assert.equal(overview.status, 200, JSON.stringify(overview.data));
    assert.equal(overview.data.source.dataKind, 'real');
    assert.equal(overview.data.totals.companies, 1);
    assert.equal(overview.data.totals.departments, 1);
    assert.equal(overview.data.totals.members, 2);
    assert.equal(overview.data.companies[0].manager.memberId, manager.data.id);
    const workerOverview = await call('GET', '/api/campus/org/overview', { token: worker.data.workerToken });
    assert.equal(workerOverview.status, 200);
    assert.equal(workerOverview.data.totals.members, 2);

    // Legacy owner snapshot still requires the owner token and sees the same rows.
    assert.equal((await call('GET', '/api/office/snapshot')).status, 401);
    assert.equal((await call('GET', '/api/office/snapshot', { token: worker.data.workerToken })).status, 401);
    const snapshot = await call('GET', '/api/office/snapshot', { token: owner });
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.data.companies.length, 1);
    assert.equal(snapshot.data.departments.length, 1);
    assert.equal(snapshot.data.members.length, 2);
    assert.equal(snapshot.data.members.some(member => member.accountUuid), true);
    assert.ok(!JSON.stringify(overview.data).includes(worker.data.workerToken));
    assert.ok(!JSON.stringify(snapshot.data).includes(worker.data.workerToken));

    // Owner-only campus writes refuse a Worker Token; the owner token is not a worker token.
    assert.equal((await call('POST', '/api/campus/org/companies', {
      token: worker.data.workerToken, body: { name: 'Not allowed' },
    })).status, 403);
    assert.equal((await call('POST', '/api/campus/org/companies', {
      token: owner, body: { name: 'TechCypress' },
    })).status, 200);
    assert.equal((await call('GET', '/api/office/worker/self', { token: owner })).status, 401);
    const workerSelf = await call('GET', '/api/office/worker/self', { token: worker.data.workerToken });
    assert.equal(workerSelf.status, 200);
    assert.equal(workerSelf.data.id, worker.data.id);

    // New campus write -> old worker claim -> both projections observe the same job.
    const submitted = await call('POST', '/api/campus/org/jobs', {
      token: owner,
      body: {
        departmentId: department.data.id,
        title: 'Bridge job',
        prompt: 'bridge prompt',
        requestId: 'bridge-job-1',
      },
    });
    assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
    assert.equal(submitted.data.state, 'queued');
    const heartbeat = await call('POST', '/api/office/worker/heartbeat', {
      token: worker.data.workerToken,
      body: { instanceId: 'bridge-node', presence: 'ready' },
    });
    assert.equal(heartbeat.status, 200, JSON.stringify(heartbeat.data));
    const claim = await call('POST', '/api/office/worker/claim', {
      token: worker.data.workerToken,
      body: { instanceId: 'bridge-node' },
    });
    assert.equal(claim.status, 200, JSON.stringify(claim.data));
    assert.equal(claim.data.job.id, submitted.data.id);
    const snapshotAfter = await call('GET', '/api/office/snapshot', { token: owner });
    assert.equal(snapshotAfter.data.jobs.find(job => job.id === submitted.data.id).state, 'leased');
    const summary = await call(
      'GET',
      `/api/campus/org/tasks/summary?memberId=${encodeURIComponent(worker.data.id)}`,
      { token: owner },
    );
    assert.equal(summary.status, 200, JSON.stringify(summary.data));
    assert.equal(summary.data.jobs[0].jobId, submitted.data.id);
    assert.equal(summary.data.jobs[0].state, 'leased');

    // Office key projection uses the same stable member-derived key.
    const office = await call('GET', `/api/campus/org/offices/${officeKeyForMemberId(worker.data.id)}`, { token: owner });
    assert.equal(office.status, 200, JSON.stringify(office.data));
    assert.equal(office.data.memberId, worker.data.id);
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
