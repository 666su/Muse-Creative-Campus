import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { createApp } from '../src/server.js';
import { setVaultKeyFile } from '../src/vault.js';
import {
  artifactRoot, sweepExpiredArtifacts, openArtifactForDownload, releaseArtifactDownload,
} from '../src/office-artifacts.js';

async function waitFor(check, message, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(message);
}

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
    await waitFor(() => app.office.db.prepare('SELECT deleted_at FROM office_artifacts WHERE id=?').get(uploadedA.data.id)?.deleted_at != null, 'artifact A was not consumed');
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedA.data.id}`, { token: managerA.workerToken })).status, 404);
    // The other manager's file is untouched by A's download and still has the right bytes.
    const receivedB = await call('GET', `/api/office/worker/connector/artifacts/${uploadedB.data.id}`, { token: managerB.workerToken });
    assert.equal(receivedB.status, 200, receivedB.data?.error);
    assert.equal(receivedB.data, bytesB.toString());
    await waitFor(() => app.office.db.prepare('SELECT deleted_at FROM office_artifacts WHERE id=?').get(uploadedB.data.id)?.deleted_at != null, 'artifact B was not consumed');
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${uploadedB.data.id}`, { token: managerB.workerToken })).status, 404);

    // An unbound upload is visible to the uploader's own manager, not to another manager.
    const unbound = await upload(employeeA.workerToken, Buffer.from('unbound'), 'note.txt');
    assert.equal(unbound.status, 201, unbound.data?.error);
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${unbound.data.id}`, { token: managerA.workerToken })).status, 200);
    await waitFor(() => app.office.db.prepare('SELECT deleted_at FROM office_artifacts WHERE id=?').get(unbound.data.id)?.deleted_at != null, 'unbound artifact was not consumed');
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

test('artifact download claims are retryable, single-success, and bad paths do not consume', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-artifacts-retry-'));
  setVaultKeyFile(path.join(base, 'vault.key'));
  const owner = 'isolated-owner-token';
  const dataDir = path.join(base, 'data');
  const app = await createApp({ dataDir, workspaceRoot: path.join(base, 'work'), token: owner });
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
    const jsonHeaders = { 'Content-Type': 'application/json' };
    const department = (await call('POST', '/api/office/departments', { body: JSON.stringify({ name: 'Retry Artifacts' }), headers: jsonHeaders })).data;
    const manager = (await call('POST', '/api/office/members', {
      body: JSON.stringify({ departmentId: department.id, name: 'Retry Manager', role: 'manager', museUuid: randomUUID() }),
      headers: jsonHeaders,
    })).data;
    const employee = (await call('POST', '/api/office/members', {
      body: JSON.stringify({ departmentId: department.id, name: 'Retry Employee', museUuid: randomUUID() }),
      headers: jsonHeaders,
    })).data;
    const upload = async (bytes, name) => {
      const response = await fetch(`${url}/api/office/worker/connector/artifacts?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${employee.workerToken}`, 'Content-Type': 'application/octet-stream' },
        body: bytes,
      });
      return { status: response.status, data: await response.json() };
    };
    const artifactRow = id => app.office.db.prepare('SELECT deleted_at FROM office_artifacts WHERE id=?').get(id);
    const claimCount = id => app.office.db.prepare('SELECT COUNT(*) AS n FROM office_artifact_downloads WHERE artifact_id=?').get(id).n;

    // A claim is separate from deletion. A second concurrent claim is refused;
    // releasing an aborted claim leaves the artifact retryable.
    const small = await upload(Buffer.from('claim-me'), 'claim.bin');
    assert.equal(small.status, 201, small.data?.error);
    const firstClaim = openArtifactForDownload({ office: app.office, dataDir, actor: manager.id, id: small.data.id });
    assert.equal(firstClaim.deleteAfterSend, true);
    assert.ok(firstClaim.claimId);
    assert.equal(artifactRow(small.data.id).deleted_at, null);
    assert.throws(
      () => openArtifactForDownload({ office: app.office, dataDir, actor: manager.id, id: small.data.id }),
      /already being received/,
    );
    assert.equal(releaseArtifactDownload({ office: app.office, row: firstClaim.row, actor: manager.id, claimId: firstClaim.claimId }), true);
    assert.equal(claimCount(small.data.id), 0);
    assert.equal(artifactRow(small.data.id).deleted_at, null);
    const retryClaim = openArtifactForDownload({ office: app.office, dataDir, actor: manager.id, id: small.data.id });
    assert.ok(retryClaim.claimId);
    assert.equal(releaseArtifactDownload({ office: app.office, row: retryClaim.row, actor: manager.id, claimId: retryClaim.claimId }), true);
    const received = await call('GET', `/api/office/worker/connector/artifacts/${small.data.id}`, { token: manager.workerToken });
    assert.equal(received.status, 200, received.data?.error);
    assert.equal(received.data, 'claim-me');
    await waitFor(() => artifactRow(small.data.id).deleted_at != null, 'retried artifact was not consumed');
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${small.data.id}`, { token: manager.workerToken })).status, 404);

    // A missing physical file must not mark the row consumed; restoring the
    // file makes the same artifact downloadable and only then deletes it.
    const missing = await upload(Buffer.from('restore-me'), 'missing.bin');
    assert.equal(missing.status, 201, missing.data?.error);
    const missingPath = path.join(artifactRoot(dataDir), missing.data.id + '.bin');
    fs.rmSync(missingPath, { force: true });
    assert.equal((await call('GET', `/api/office/worker/connector/artifacts/${missing.data.id}`, { token: manager.workerToken })).status, 404);
    assert.equal(artifactRow(missing.data.id).deleted_at, null);
    assert.equal(claimCount(missing.data.id), 0);
    fs.writeFileSync(missingPath, Buffer.from('restore-me'));
    const restored = await call('GET', `/api/office/worker/connector/artifacts/${missing.data.id}`, { token: manager.workerToken });
    assert.equal(restored.status, 200, restored.data?.error);
    assert.equal(restored.data, 'restore-me');
    await waitFor(() => artifactRow(missing.data.id).deleted_at != null, 'restored artifact was not consumed');

    // Abort a real HTTP download after the first bytes. The claim must release,
    // deletion must wait, and the same manager can retry to completion.
    const largeBytes = Buffer.alloc(8 * 1024 * 1024, 0x5a);
    const large = await upload(largeBytes, 'large.bin');
    assert.equal(large.status, 201, large.data?.error);
    await new Promise((resolve, reject) => {
      const request = http.request(`${url}/api/office/worker/connector/artifacts/${large.data.id}`, {
        headers: { Authorization: `Bearer ${manager.workerToken}` },
      }, response => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error('unexpected download status ' + response.statusCode));
          return;
        }
        response.once('data', () => {
          response.destroy();
          request.destroy();
          resolve();
        });
        response.on('error', () => {});
      });
      request.on('error', () => {});
      request.end();
    });
    await waitFor(() => claimCount(large.data.id) === 0, 'aborted download did not release its claim');
    assert.equal(artifactRow(large.data.id).deleted_at, null);
    assert.equal(fs.existsSync(path.join(artifactRoot(dataDir), large.data.id + '.bin')), true);
    const retried = await fetch(`${url}/api/office/worker/connector/artifacts/${large.data.id}`, {
      headers: { Authorization: `Bearer ${manager.workerToken}` },
    });
    assert.equal(retried.status, 200);
    const retriedBytes = Buffer.from(await retried.arrayBuffer());
    assert.equal(retriedBytes.length, largeBytes.length);
    assert.equal(retriedBytes.equals(largeBytes), true);
    await waitFor(() => artifactRow(large.data.id).deleted_at != null, 'completed retry was not consumed');
    assert.equal(fs.existsSync(path.join(artifactRoot(dataDir), large.data.id + '.bin')), false);
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('upload pipeline cleans temp files on abort and disk failures without exposing paths', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-artifacts-upload-fault-'));
  setVaultKeyFile(path.join(base, 'vault.key'));
  const owner = 'isolated-owner-token';
  const dataDir = path.join(base, 'data');
  const root = artifactRoot(dataDir);
  const app = await createApp({ dataDir, workspaceRoot: path.join(base, 'work'), token: owner });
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
    const jsonHeaders = { 'Content-Type': 'application/json' };
    const department = (await call('POST', '/api/office/departments', { body: JSON.stringify({ name: 'Upload Faults' }), headers: jsonHeaders })).data;
    const employee = (await call('POST', '/api/office/members', {
      body: JSON.stringify({ departmentId: department.id, name: 'Upload Fault Employee', museUuid: randomUUID() }),
      headers: jsonHeaders,
    })).data;
    const artifactCount = () => app.office.db.prepare('SELECT COUNT(*) AS n FROM office_artifacts').get().n;
    const tmpFiles = () => (fs.existsSync(root) ? fs.readdirSync(root).filter(name => name.endsWith('.tmp')) : []);

    // Client disconnects after the server has begun writing the temp file.
    const aborted = http.request(`${url}/api/office/worker/connector/artifacts?name=partial.bin`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${employee.workerToken}`,
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(1024 * 1024),
      },
    });
    aborted.on('error', () => {});
    aborted.write(Buffer.alloc(64 * 1024, 1));
    await waitFor(() => tmpFiles().length > 0, 'upload temp file was not created', 1000).catch(() => {});
    aborted.destroy();
    await waitFor(() => tmpFiles().length === 0, 'aborted upload left a temp file');
    assert.equal(artifactCount(), 0);
    assert.equal((await call('GET', '/api/health')).status, 200);

    // Fault injection covers both synchronous stream-open failure and an
    // asynchronous write error; neither may crash the server or leak a path.
    for (const mode of ['throw', 'error']) {
      const originalCreateWriteStream = fs.createWriteStream;
      let injectedPath = '';
      fs.createWriteStream = (filePath, ...args) => {
        injectedPath = String(filePath);
        if (mode === 'throw') throw new Error('simulated open failure at ' + filePath);
        return new Writable({
          write(_chunk, _encoding, callback) {
            callback(new Error('simulated disk failure at ' + filePath));
          },
        });
      };
      try {
        const failed = await call('POST', '/api/office/worker/connector/artifacts?name=disk-fail.bin', {
          token: employee.workerToken,
          body: Buffer.alloc(4096, 2),
          headers: { 'Content-Type': 'application/octet-stream' },
        });
        assert.equal(failed.status, 500, JSON.stringify(failed.data));
        assert.equal(failed.data.error, 'artifact upload failed');
        assert.ok(injectedPath);
        assert.equal(JSON.stringify(failed.data).includes(base), false);
        assert.equal(JSON.stringify(failed.data).includes(injectedPath), false);
        assert.equal(JSON.stringify(failed.data).includes('simulated'), false);
        assert.equal(tmpFiles().length, 0);
        assert.equal(artifactCount(), 0);
        assert.equal((await call('GET', '/api/health')).status, 200);
      } finally {
        fs.createWriteStream = originalCreateWriteStream;
      }
    }
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('artifact routes stay behind the configured office token guard', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-artifacts-guard-'));
  setVaultKeyFile(path.join(base, 'vault.key'));
  const app = await createApp({ dataDir: path.join(base, 'data'), workspaceRoot: path.join(base, 'work'), token: null });
  try {
    const { port } = await app.listen(0, '127.0.0.1');
    const url = `http://127.0.0.1:${port}`;
    const attempts = [
      ['GET', '/api/office/worker/connector/artifacts'],
      ['POST', '/api/office/worker/connector/artifacts?name=x'],
      ['GET', '/api/office/worker/connector/artifacts/not-a-real-id'],
    ];
    for (const [method, pathname] of attempts) {
      const response = await fetch(url + pathname, {
        method,
        headers: {
          Authorization: 'Bearer ' + '0'.repeat(64),
          ...(method === 'POST' ? { 'Content-Type': 'application/octet-stream' } : {}),
        },
        body: method === 'POST' ? Buffer.from('x') : undefined,
      });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).error, 'office requires MCC_TOKEN configuration');
    }
  } finally {
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('artifact upload enforces Content-Length and the configured size limit', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mcc-artifacts-limit-'));
  setVaultKeyFile(path.join(base, 'vault.key'));
  const owner = 'isolated-owner-token';
  const previousLimit = process.env.MCC_ARTIFACT_MAX_BYTES;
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
      return { status: response.status, data: await response.json() };
    };
    const jsonHeaders = { 'Content-Type': 'application/json' };
    const department = (await call('POST', '/api/office/departments', { body: JSON.stringify({ name: 'Upload Limits' }), headers: jsonHeaders })).data;
    const employee = (await call('POST', '/api/office/members', {
      body: JSON.stringify({ departmentId: department.id, name: 'Limit Employee', museUuid: randomUUID() }),
      headers: jsonHeaders,
    })).data;
    process.env.MCC_ARTIFACT_MAX_BYTES = '4';
    const upload = async bytes => {
      const response = await fetch(`${url}/api/office/worker/connector/artifacts?name=limit.bin`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${employee.workerToken}`, 'Content-Type': 'application/octet-stream' },
        body: bytes,
      });
      return { status: response.status, data: await response.json() };
    };
    const tooBig = await upload(Buffer.from('12345'));
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.data.error, 'artifact too large');
    const exact = await upload(Buffer.from('1234'));
    assert.equal(exact.status, 201, exact.data?.error);
    const noLength = await new Promise((resolve, reject) => {
      const request = http.request(`${url}/api/office/worker/connector/artifacts?name=no-length.bin`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${employee.workerToken}`, 'Content-Type': 'application/octet-stream' },
      }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, data: JSON.parse(text) }));
      });
      request.on('error', reject);
      request.write(Buffer.from('x'));
      request.end();
    });
    assert.equal(noLength.status, 411);
    assert.equal(noLength.data.error, 'Content-Length is required and must be positive');
  } finally {
    if (previousLimit === undefined) delete process.env.MCC_ARTIFACT_MAX_BYTES;
    else process.env.MCC_ARTIFACT_MAX_BYTES = previousLimit;
    await app.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
