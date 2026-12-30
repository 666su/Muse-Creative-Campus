import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createCampusHost } from '../campus/host/server.mjs';
import { resolveRemoteCampusConfig } from '../desktop/remote-campus.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function rawRequest(port, { method = 'GET', path: requestPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: requestPath, method, headers,
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function sameOriginHeaders(hostPort, extra = {}) {
  const origin = `http://127.0.0.1:${hostPort}`;
  return {
    Origin: origin,
    Referer: `${origin}/campus-overview.html`,
    'Sec-Fetch-Site': 'same-origin',
    ...extra,
  };
}

test('loopback host injects remote auth only for trusted local org requests and never leaks the owner token', async () => {
  const seen = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ method: req.method, path: req.url, authorization: req.headers.authorization || null });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const upstreamPort = await listen(upstream);
  const host = createCampusHost({
    backendUrl: `http://127.0.0.1:${upstreamPort}`,
    backendToken: 'remote-owner-secret-value',
    localOperatorToken: 'local-desktop-operator-token',
  });
  const hostPort = await listen(host);
  try {
    const last = () => seen.at(-1);
    const call = (method, route, headers = {}, body) => rawRequest(hostPort, {
      method, path: route, headers, body,
    });

    // Valid same-origin renderer read: server-side injection.
    const browserRead = await call('GET', '/api/campus/org/overview', sameOriginHeaders(hostPort));
    assert.equal(browserRead.status, 200);
    assert.equal(last().authorization, 'Bearer remote-owner-secret-value');
    assert.ok(!browserRead.text.includes('remote-owner-secret-value'));

    // Plain loopback request (desktop main / local test) also injects.
    await call('GET', '/api/campus/org/overview');
    assert.equal(last().authorization, 'Bearer remote-owner-secret-value');

    // DNS-rebinding Host, wrong Host port, cross-site Origin/Referer/Sec-Fetch-Site
    // must NOT receive owner auth injection.
    for (const headers of [
      { Host: 'evil.test' },
      { Host: `127.0.0.1:${hostPort + 1}` },
      { Origin: 'https://evil.test', 'Sec-Fetch-Site': 'cross-site' },
      { Referer: 'https://evil.test/page' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { Origin: 'null' },
    ]) {
      await call('GET', '/api/campus/org/overview', headers);
      assert.equal(last().authorization, null, JSON.stringify(headers));
    }

    // Renderer local operator token is swapped only for trusted same-origin org writes.
    const localWrite = await call('POST', '/api/campus/org/jobs', sameOriginHeaders(hostPort, {
      Authorization: 'Bearer local-desktop-operator-token',
      'Content-Type': 'application/json',
    }), '{}');
    assert.equal(localWrite.status, 200);
    assert.equal(last().authorization, 'Bearer remote-owner-secret-value');
    const crossSiteWrite = await call('POST', '/api/campus/org/jobs', {
      Authorization: 'Bearer local-desktop-operator-token',
      'Content-Type': 'application/json',
      Origin: 'https://evil.test',
      'Sec-Fetch-Site': 'cross-site',
    }, '{}');
    assert.equal(crossSiteWrite.status, 200);
    assert.equal(last().authorization, 'Bearer local-desktop-operator-token');

    // Unauthenticated org write is never injected.
    await call('POST', '/api/campus/org/jobs', sameOriginHeaders(hostPort, {
      'Content-Type': 'application/json',
    }), '{}');
    assert.equal(last().authorization, null);

    // Worker tokens pass through unchanged, including legacy worker URLs.
    await call('POST', '/api/campus/org/jobs', sameOriginHeaders(hostPort, {
      Authorization: 'Bearer worker-token-value',
      'Content-Type': 'application/json',
    }), '{}');
    assert.equal(last().authorization, 'Bearer worker-token-value');
    await call('GET', '/api/office/worker/self', sameOriginHeaders(hostPort, {
      Authorization: 'Bearer worker-token-value',
    }));
    assert.equal(last().path, '/api/office/worker/self');
    assert.equal(last().authorization, 'Bearer worker-token-value');

    // Legacy owner routes are not injected or swapped by the host.
    await call('GET', '/api/office/snapshot', sameOriginHeaders(hostPort));
    assert.equal(last().authorization, null);
    await call('GET', '/api/office/snapshot', sameOriginHeaders(hostPort, {
      Authorization: 'Bearer local-desktop-operator-token',
    }));
    assert.equal(last().authorization, 'Bearer local-desktop-operator-token');
    assert.ok(!seen.some(entry => String(entry.authorization).includes('remote-owner-secret-value')
      && entry.path === '/api/office/snapshot'));
  } finally {
    await new Promise(resolve => host.close(resolve));
    await new Promise(resolve => upstream.close(resolve));
  }
});

test('remote authority mode explicitly marks non-org campus APIs unavailable and keeps account station local', async () => {
  const upstreamSeen = [];
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    upstreamSeen.push({ path: req.url, authorization: req.headers.authorization || null });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const station = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ available: true, localAdapter: true, path: req.url }));
  });
  const upstreamPort = await listen(upstream);
  const stationPort = await listen(station);
  const host = createCampusHost({
    backendUrl: `http://127.0.0.1:${upstreamPort}`,
    backendToken: 'remote-owner-secret-value',
    localOperatorToken: 'local-desktop-operator-token',
    stationUrl: `http://127.0.0.1:${stationPort}`,
    remoteAuthority: true,
  });
  const hostPort = await listen(host);
  try {
    for (const [method, route] of [
      ['GET', '/api/campus/overview'],
      ['GET', '/api/campus/content/posts'],
      ['POST', '/api/campus/muses/muse-10/status'],
    ]) {
      const response = await rawRequest(hostPort, {
        method,
        path: route,
        headers: sameOriginHeaders(hostPort, method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(response.status, 503, `${method} ${route}`);
      assert.equal(JSON.parse(response.text).error, 'remote_campus_route_unavailable');
    }
    assert.equal(upstreamSeen.length, 0);

    const stationResponse = await rawRequest(hostPort, {
      path: '/api/campus/account-station',
      headers: sameOriginHeaders(hostPort),
    });
    assert.equal(stationResponse.status, 200);
    assert.equal(JSON.parse(stationResponse.text).localAdapter, true);
    assert.equal(upstreamSeen.length, 0);

    const orgResponse = await rawRequest(hostPort, {
      path: '/api/campus/org/overview',
      headers: sameOriginHeaders(hostPort),
    });
    assert.equal(orgResponse.status, 200);
    assert.equal(upstreamSeen.at(-1).path, '/api/campus/org/overview');
    assert.equal(upstreamSeen.at(-1).authorization, 'Bearer remote-owner-secret-value');

    const workerResponse = await rawRequest(hostPort, {
      path: '/api/office/worker/self',
      headers: sameOriginHeaders(hostPort, { Authorization: 'Bearer worker-token-value' }),
    });
    assert.equal(workerResponse.status, 200);
    assert.equal(upstreamSeen.at(-1).authorization, 'Bearer worker-token-value');
  } finally {
    await new Promise(resolve => host.close(resolve));
    await new Promise(resolve => upstream.close(resolve));
    await new Promise(resolve => station.close(resolve));
  }
});

test('remote campus config requires HTTPS/loopback and a server-side token without echoing it', async () => {
  assert.equal(await resolveRemoteCampusConfig({}), null);
  assert.equal((await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test/',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'secret-token-value',
  })).backendUrl, 'https://mcc.example.test');
  assert.equal((await resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'http://127.0.0.1:47321',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE: '/tmp/token-file',
  }, () => 'file-token-value\n')).ownerToken, 'file-token-value');
  await assert.rejects(() => resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'http://example.test',
    MUSE_CAMPUS_REMOTE_OWNER_TOKEN: 'secret-token-value',
  }), error => /HTTPS/.test(error.message) && !error.message.includes('secret-token-value'));
  await assert.rejects(() => resolveRemoteCampusConfig({
    MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test',
  }), error => /required/.test(error.message));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-campus-'));
  try {
    const missingFile = path.join(base, 'missing-token');
    await assert.rejects(() => resolveRemoteCampusConfig({
      MUSE_CAMPUS_REMOTE_BACKEND_URL: 'https://mcc.example.test',
      MUSE_CAMPUS_REMOTE_OWNER_TOKEN_FILE: missingFile,
    }), error => /cannot read/.test(error.message) && !error.message.includes(missingFile));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
