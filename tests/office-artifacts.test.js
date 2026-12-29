import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApp } from '../src/server.js';
import { setVaultKeyFile } from '../src/vault.js';
import { artifactRoot, sweepExpiredArtifacts } from '../src/office-artifacts.js';

test('shared artifact relay isolates managers and auto-deletes after the authorized manager receives', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-artifacts-'));
  setVaultKeyFile(path.join(base, 'vault.key'));
  const owner = 'isolated-owner-token';
  const app = await createApp({ dataDir: path.join(base, 'data'), workspaceRoot: path.join(base, 'work'), token: owner });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    const url = `http://127.0.0.1:${port}`;
    const call = async (method, pathname, { token = owner, body, headers = {} } = {}) => {
      const response = await fetch(url + pathname, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...headers },
        body,
      });
      const text = await response.text();
      let data;
      try { data = JSON.parse(text); } catch { data = text; }
      return { status: response.status, data, headers: response.headers };
    };
    const deptA = (await call('POST', '/api/office/departments', { body: JSON.stringify({ name: 'Artifact A' }), headers: { 'Content-Type': 'application/json' } })).data;
    const deptB = (await call('POST', '/api/office/departments', { body: JSON.stringify({ name: 'Artifact B' }), headers: { 'Content-Type': 'application/json' } })).data;
    const makeMember = async (departmentId, name, role = 'employee') => (await call('POST', '/api/office/members', {
      body: JSON.stringify({ departmentId, name, role, museUuid: randomUUID() }),
      headers: { 'Content-Type': 'application/json' },
    })).data;
    const managerA = await makeMember(deptA.id, 'Manager A', 'manager');
    const employeeA = await makeMember(deptA.id, 'Employee A');
    const managerB = await makeMember(deptB.id, 'Manager B', 'manager');
    const employeeB = await makeMember(deptB.id, 'Employee B');
    const makeTask = async (manager, departmentId, targetMemberId, title) => (await call('POST', '/api/office/worker/manager/jobs', {
      token: manager.workerToken,
      body: JSON.stringify({ departmentId, requestId: randomUUID(), title, prompt: 'Artifact relay test', targetMemberId }),
      headers: { 'Content-Type': 'application/json' },
    })).data;
    const taskA = await makeTask(managerA, deptA.id, employeeA.id, 'Task A');
    const taskB = await makeTask(managerB, deptB.id, employeeB.id, 'Task B');
    const upload = async (token, bytes, name, taskId) => {
      const query = new URLSearchParams({ name, ...(taskId ? { taskId } : {}) });
      return call('POST', `/api/office/worker/connector/artifacts?${query}`, {
        token,
        body: bytes,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    };
    const bytesA = Buffer.from('AAAA-video-a');
    const bytesB = Buffer.from('BBBBBB-video-b');
    // Same filename from two employees must never overwrite or cross-link.
    const uploadedA = await upload(employeeA.workerToken, bytesA, 'same.mp4', taskA.id);
    const uploadedB = await upload(employeeB.workerToken, bytesB, 'same.mp4', taskB.id);
    assert.equal(uploadedA.status, 201, uploadedA.data?.error);
    assert.equal(uploadedB.status, 201, uploadedB.data?.error);
    assert.notEqual(uploadedA.data.id, uploadedB.data.id);
    assert.equal(uploadedA.data.taskId, taskA.id);
    assert.equal(uploadedB.data.taskId, taskB.id);
    assert.equal(uploadedA.data.size, bytesA.length);
    assert.match(uploadedA.data.sha256, /^[a-f0-9]{64}$/);

    const listA = await call('GET', `/api/office/worker/connector/artifacts?taskId=${taskA.id}`, { token: managerA.workerToken });
    assert.equal(listA.status, 200, listA.data?.error);
    assert.deepEqual(listA.data.artifacts.map(item => item.id), [uploadedA.data.id]);
    const listB = await call('GET', `/api/office/worker/connector/artifacts?taskId=${taskA.id}`, { token: managerB.workerToken });
    assert.equal(listB.status, 200, listB.data?.error);
    assert.deepEqual(listB.data.artifacts, []);
    const listMine = await call('GET', `/api/office/worker/connector/artifacts?taskId=${taskA.id}`, { token: employeeA.workerToken });
    assert.deepEqual(listMine.data.artifacts.map(item => item.id), [uploadedA.data.id]);

    // Cross-manager and cross-employee access is denied before anything is consumed.
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`, { token: managerB.workerToken })).status, 403);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedB.data.id}`, { token: managerA.workerToken })).status, 403);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`, { token: employeeB.workerToken })).status, 403);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`)).status, 401);

    // The uploader can inspect their own file without consuming it.
    const own = await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`, { token: employeeA.workerToken });
    assert.equal(own.status, 200, own.data?.error);
    assert.equal(own.data, bytesA.toString());
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`, { token: employeeA.workerToken })).status, 200);

    // The dispatching manager receives exactly their employee's bytes, then the relay deletes that file.
    const receivedA = await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`, { token: managerA.workerToken });
    assert.equal(receivedA.status, 200, receivedA.data?.error);
    assert.equal(receivedA.data, bytesA.toString());
    assert.equal(receivedA.headers.get('x-artifact-id'), uploadedA.data.id);
    assert.equal(receivedA.headers.get('x-artifact-sha256'), uploadedA.data.sha256);
    assert.equal(receivedA.headers.get('x-artifact-task-id'), taskA.id);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`, { token: managerA.workerToken })).status, 404);
    // The other manager's file is untouched by A's download and still has the right bytes.
    const receivedB = await call('GET', `/api/office/worker/connector/artifacts/${uploadedB.data.id}`, { token: managerB.workerToken });
    assert.equal(receivedB.status, 200, receivedB.data?.error);
    assert.equal(receivedB.data, bytesB.toString());
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedB.data.id}`, { token: managerB.workerToken })).status, 404);

    // An unbound upload is visible to the uploader's own manager, not to another manager.
    const unbound = await upload(employeeA.workerToken, Buffer.from('unbound'), 'note.txt');
    assert.equal(unbound.status, 201, unbound.data?.error);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${unbound.data.id}`, { token: managerA.workerToken })).status, 200);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${unbound.data.id}`, { token: managerB.workerToken })).status, 404);

    // TTL cleanup removes files that no manager has received.
    const expiring = await upload(employeeA.workerToken, Buffer.from('expire-me'), 'expire.mp4');
    assert.equal(expiring.status, 201, expiring.data?.error);
    app.office.db.prepare('UPDATE office_artifacts SET expires_at=0 WHERE id=?').run(expiring.data.id);
    const swept = sweepExpiredArtifacts(app.office.db, artifactRoot(path.join(base, 'data')), Date.now());
    assert.equal(swept, 1);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${expiring.data.id}`, { token: employeeA.workerToken })).status, 404);
    const remaining = app.office.db.prepare('SELECT id,deleted_at FROM office_artifacts WHERE id IN (?,?,?)').all(uploadedA.data.id, uploadedB.data.id, expiring.data.id);
    assert.ok(remaining.every(row => row.deleted_at != null));
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
