import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCaptureLogger,
  startMockHttpTarget,
  startMockIpCheck,
  startMockUpstreamProxy,
  startRawEchoTarget,
} from '../test-support/helpers.js';
import { parseUpstreamProxyUrl } from '../src/config.js';
import { createPinnedRelay } from '../src/relay.js';
import { checkEgressIp, parseIpResponse } from '../src/ip-check.js';

const PROXY_USER = 'proxyuser';
const PROXY_PASS = 'proxypass-super-secret';
const EXPECTED_IP = '203.0.113.10';

async function makeHarness({ ip = EXPECTED_IP, format = 'json', status = 200 } = {}) {
  const upstream = await startMockUpstreamProxy({ username: PROXY_USER, password: PROXY_PASS });
  const ipCheck = await startMockIpCheck({ ip, format, status });
  const upstreamProxy = parseUpstreamProxyUrl(`http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:${upstream.port}`);
  const capture = createCaptureLogger([PROXY_USER, PROXY_PASS, upstreamProxy.authorization]);
  const relay = createPinnedRelay({ upstreamProxy, listenPort: 0, logger: capture.logger, requestTimeoutMs: 2000 });
  await relay.start();
  const close = async () => {
    await relay.close();
    await ipCheck.close();
    await upstream.close();
  };
  return { upstream, ipCheck, relay, capture, close };
}

test('ip-check: matching observed IP through relay/upstream returns outcome match', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const result = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: h.ipCheck.url,
    expectedIp: EXPECTED_IP,
    timeoutMs: 1500,
  });
  assert.deepEqual(result, {
    outcome: 'match',
    reason: null,
    observedIp: EXPECTED_IP,
    expectedIp: EXPECTED_IP,
    detail: null,
  });
  assert.equal(h.upstream.stats.httpRequests, 1);
  assert.equal(h.upstream.stats.authHeaders[0], h.upstream.expectedAuth);
  assert.equal(h.ipCheck.stats.requests.length, 1);
  assert.equal(h.ipCheck.stats.requests[0].url, '/ip');
});

test('ip-check: a different observed IP returns outcome mismatch (never treated as match)', async (t) => {
  const h = await makeHarness({ ip: '198.51.100.77' });
  t.after(h.close);
  const result = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: h.ipCheck.url,
    expectedIp: EXPECTED_IP,
    timeoutMs: 1500,
  });
  assert.equal(result.outcome, 'mismatch');
  assert.equal(result.reason, 'ip_mismatch');
  assert.equal(result.observedIp, '198.51.100.77');
  assert.equal(result.expectedIp, EXPECTED_IP);
  assert.equal(h.upstream.stats.httpRequests, 1);
});

test('ip-check: plain-text IP responses are accepted', async (t) => {
  const h = await makeHarness({ format: 'text' });
  t.after(h.close);
  const result = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: h.ipCheck.url,
    expectedIp: EXPECTED_IP,
    timeoutMs: 1500,
  });
  assert.equal(result.outcome, 'match');
  assert.equal(result.observedIp, EXPECTED_IP);
});

test('ip-check: upstream failure returns error and never contacts the IP-check service directly', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  await h.upstream.close();
  const result = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: h.ipCheck.url,
    expectedIp: EXPECTED_IP,
    timeoutMs: 1500,
  });
  assert.equal(result.outcome, 'error');
  assert.equal(result.reason, 'egress_check_failed');
  assert.equal(result.observedIp, null);
  assert.equal(result.detail, 'http_502', 'relay reports upstream failure as 502; never a direct success');
  assert.equal(h.ipCheck.stats.requests.length, 0, 'IP-check target must not be reached directly');
  assert.equal(h.ipCheck.stats.connections, 0);
});

test('ip-check: non-200 responses and unparseable bodies are errors, not mismatches', async (t) => {
  const h = await makeHarness({ status: 503 });
  t.after(h.close);
  const failed = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: h.ipCheck.url,
    expectedIp: EXPECTED_IP,
    timeoutMs: 1500,
  });
  assert.equal(failed.outcome, 'error');
  assert.equal(failed.reason, 'egress_check_failed');
  assert.equal(failed.detail, 'http_503');
  assert.equal(failed.observedIp, null);

  h.ipCheck.setStatus(200);
  const garbage = await startMockHttpTarget({ body: '<html>not an ip</html>', contentType: 'text/html' });
  t.after(garbage.close);
  const unparseable = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: garbage.url,
    expectedIp: EXPECTED_IP,
    timeoutMs: 1500,
  });
  assert.equal(unparseable.outcome, 'error');
  assert.equal(unparseable.reason, 'egress_check_failed');
  assert.equal(unparseable.detail, 'unparseable_response');
  assert.equal(garbage.stats.requests.length, 1);
});

test('ip-check: a hanging IP-check endpoint times out as an error', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const hanging = await startMockHttpTarget({ hang: true });
  t.after(hanging.close);
  const started = Date.now();
  const result = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: hanging.url,
    expectedIp: EXPECTED_IP,
    timeoutMs: 200,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.outcome, 'error');
  assert.equal(result.reason, 'egress_check_failed');
  assert.equal(result.detail, 'ETIMEDOUT');
  assert.ok(elapsed >= 150, `timeout should be respected (elapsed ${elapsed}ms)`);
  assert.equal(hanging.stats.requests.length, 1);
});

test('ip-check: https URLs are tunnelled via CONNECT through the relay/upstream', async (t) => {
  const h = await makeHarness();
  t.after(h.close);
  const raw = await startRawEchoTarget();
  t.after(raw.close);
  const result = await checkEgressIp({
    relayPort: h.relay.port,
    ipCheckUrl: `https://127.0.0.1:${raw.port}/ip`,
    expectedIp: EXPECTED_IP,
    timeoutMs: 1500,
  });
  assert.equal(result.outcome, 'error');
  assert.equal(result.reason, 'egress_check_failed');
  assert.equal(h.upstream.stats.connectRequests, 1);
  assert.deepEqual(h.upstream.stats.connectTargets, [`127.0.0.1:${raw.port}`]);
  assert.equal(h.upstream.stats.httpRequests, 0, 'https must use CONNECT, not absolute-form HTTP');
  assert.equal(raw.stats.connections, 1, 'connection reached the target through the upstream proxy');
});

test('ip-check: response parser accepts ip/origin JSON and IP literals only', () => {
  assert.equal(parseIpResponse('{"ip":"203.0.113.10"}'), '203.0.113.10');
  assert.equal(parseIpResponse('{"origin":"198.51.100.4, 10.0.0.1"}'), '198.51.100.4');
  assert.equal(parseIpResponse('203.0.113.10\n'), '203.0.113.10');
  assert.equal(parseIpResponse('2001:db8::1'), '2001:db8::1');
  assert.equal(parseIpResponse('<html>203.0.113.10</html>'), null);
  assert.equal(parseIpResponse('{"ip":""}'), null);
  assert.equal(parseIpResponse('{"ip":"1.2.3.4; rm -rf"}'), null);
  assert.equal(parseIpResponse(''), null);
  assert.equal(parseIpResponse(null), null);
});
