import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PROXY_TEST_ECHO_URL,
  PROXY_TEST_TIMEOUT_MS,
  describeProxyTestFailure,
  isAllowedProxyTestUrl,
  parseIpEchoResponse,
  proxyTestServiceLabel,
  resolveProxyTestDraft,
  resolveProxyTestEchoUrl,
} from '../proxy-test.mjs';
import { parseIpResponse as runnerParseIpResponse } from '../../account-station/runner/src/ip-check.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');
const UUID_A = '11111111-1111-4111-8111-111111111111';

test('fixed probe endpoint defaults to ipify, allows explicit loopback mock, rejects arbitrary/insecure URLs', () => {
  assert.equal(DEFAULT_PROXY_TEST_ECHO_URL, 'https://api64.ipify.org?format=json');
  assert.equal(resolveProxyTestEchoUrl(''), 'https://api64.ipify.org/?format=json');
  assert.equal(resolveProxyTestEchoUrl(undefined), 'https://api64.ipify.org/?format=json');
  assert.match(proxyTestServiceLabel(DEFAULT_PROXY_TEST_ECHO_URL), /^ipify（https:\/\/api64\.ipify\.org/);
  assert.equal(resolveProxyTestEchoUrl('http://127.0.0.1:47873/ip'), 'http://127.0.0.1:47873/ip');
  assert.equal(resolveProxyTestEchoUrl('http://localhost:47873/ip'), 'http://localhost:47873/ip');
  assert.equal(resolveProxyTestEchoUrl('https://api.ipify.org?format=json'), 'https://api.ipify.org/?format=json');
  assert.equal(PROXY_TEST_TIMEOUT_MS >= 15000 && PROXY_TEST_TIMEOUT_MS <= 30000, true);
  for (const bad of [
    'http://example.com/ip',
    'file:///etc/passwd',
    'ftp://example.com/ip',
    'https://user:pass@example.com/ip',
    'https://example.com/ip#frag',
    'https://example.com/ip extra',
    'not a url',
  ]) {
    assert.throws(() => resolveProxyTestEchoUrl(bad), /探测地址|IP 回显/, bad);
  }
  assert.equal(isAllowedProxyTestUrl('https://api64.ipify.org?format=json', DEFAULT_PROXY_TEST_ECHO_URL), true);
  assert.equal(isAllowedProxyTestUrl('https://api64.ipify.org/?format=json', DEFAULT_PROXY_TEST_ECHO_URL), true);
  assert.equal(isAllowedProxyTestUrl('https://example.com/?format=json', DEFAULT_PROXY_TEST_ECHO_URL), false);
  assert.equal(isAllowedProxyTestUrl('http://127.0.0.1:47873/ip/other', 'http://127.0.0.1:47873/ip'), false);
});

test('IP echo response parser accepts runner-compatible JSON/plain IPs and rejects non-IP payloads', () => {
  const valid = [
    ['{"ip":"203.0.113.77"}', '203.0.113.77'],
    ['{"origin":"198.51.100.8, 192.0.2.1"}', '198.51.100.8'],
    ['2001:db8::1\n', '2001:db8::1'],
    ['  127.0.0.1  ', '127.0.0.1'],
  ];
  for (const [body, expected] of valid) {
    assert.equal(parseIpEchoResponse(body), expected);
    // Parity with the existing account-station runner verifier parser.
    assert.equal(runnerParseIpResponse(body), expected);
  }
  for (const bad of [
    '',
    '<html>203.0.113.77</html>',
    '{"ip":"not-an-ip"}',
    '{"ip":"203.0.113.77; rm"}',
    '{"origin":123}',
    '203.0.113.77 198.51.100.1',
    '{"ip":"203.0.113.77"}\n<script>',
    '1'.repeat(1100),
  ]) {
    assert.equal(parseIpEchoResponse(bad), null, bad);
  }
});

test('draft auth reuse requires exact same account node; changed node never carries old auth', () => {
  const existingAccount = {
    id: UUID_A,
    network: {
      mode: 'fixed',
      node: { protocol: 'http', host: '127.0.0.1', port: 47871, hasAuth: true },
    },
  };
  const same = resolveProxyTestDraft({
    draftNode: { protocol: 'http', host: '127.0.0.1', port: '47871', username: '', password: '' },
    existingAccount,
  });
  assert.equal(same.reuseSavedAuth, true);
  assert.equal(same.savedAuthSkipped, false);
  assert.equal(same.network.node.hasAuth, true);
  assert.equal(same.credentials, null);
  assert.doesNotMatch(JSON.stringify(same), /password|username/i);

  for (const changed of [
    { protocol: 'http', host: '127.0.0.1', port: '47872', username: '', password: '' },
    { protocol: 'socks5', host: '127.0.0.1', port: '47871', username: '', password: '' },
    { protocol: 'http', host: '127.0.0.2', port: '47871', username: '', password: '' },
  ]) {
    const result = resolveProxyTestDraft({ draftNode: changed, existingAccount });
    assert.equal(result.reuseSavedAuth, false, JSON.stringify(changed));
    assert.equal(result.savedAuthSkipped, true, JSON.stringify(changed));
    assert.equal(result.network.node.hasAuth, false, JSON.stringify(changed));
  }

  const secret = 'DraftSecret-Marker-33';
  const replaced = resolveProxyTestDraft({
    draftNode: { protocol: 'socks5', host: '127.0.0.1', port: '47872', username: 'u', password: secret },
    existingAccount,
  });
  assert.equal(replaced.reuseSavedAuth, false);
  assert.equal(replaced.savedAuthSkipped, false);
  assert.equal(replaced.network.node.hasAuth, true);
  assert.equal(replaced.credentials.password, secret);
  assert.doesNotMatch(JSON.stringify(replaced.network), new RegExp(secret));

  const cleared = resolveProxyTestDraft({
    draftNode: { protocol: 'http', host: '127.0.0.1', port: 47871, username: '', password: '' },
    clearCredentials: true,
    existingAccount,
  });
  assert.equal(cleared.reuseSavedAuth, false);
  assert.equal(cleared.network.node.hasAuth, false);
  assert.throws(() => resolveProxyTestDraft({
    draftNode: { protocol: 'http', host: '127.0.0.1', port: 47871, username: 'u', password: secret },
    clearCredentials: true,
    existingAccount,
  }), /不能同时填写代理认证/);
  assert.throws(() => resolveProxyTestDraft({
    draftNode: { protocol: '', host: '127.0.0.1', port: 47871, username: '', password: '' },
    existingAccount,
  }), /不支持的节点协议/);
  let caught;
  try {
    resolveProxyTestDraft({ draftNode: { protocol: 'http', host: '127.0.0.1', port: 47871, password: secret } });
  } catch (error) {
    caught = error;
  }
  assert.match(caught.message, /用户名不能为空/);
  assert.doesNotMatch(caught.message, new RegExp(secret));

  // New account draft (no existing account) never claims saved auth.
  const fresh = resolveProxyTestDraft({
    draftNode: { protocol: 'https', host: '[2001:db8::1]', port: '8443', username: '', password: '' },
  });
  assert.equal(fresh.reuseSavedAuth, false);
  assert.equal(fresh.network.node.host, '2001:db8::1');
  assert.equal(fresh.network.node.hasAuth, false);
});

test('proxy test failures are mapped to short secret-free messages', () => {
  assert.match(describeProxyTestFailure({ code: 'ERR_PROXY_CONNECTION_FAILED' }), /不会改用直连/);
  assert.match(describeProxyTestFailure({ code: 'ERR_PROXY_AUTH_REQUESTED' }), /代理认证失败/);
  assert.match(describeProxyTestFailure({ code: 'ERR_UNSAFE_REDIRECT' }), /重定向/);
  const custom = Object.assign(new Error('x'), { safeMessage: '自定义安全错误' });
  assert.equal(describeProxyTestFailure(custom), '自定义安全错误');
  assert.doesNotMatch(describeProxyTestFailure({ code: 'ERR_WEIRD', message: 'http://user:secret@host:1' }), /secret|user@/);
});

test('test IPC is accounts-main-frame only, renderer cannot supply URLs, and probe session is in-memory/no-redirect/no-debug-port', () => {
  const mainSource = fs.readFileSync(path.join(projectRoot, 'desktop/main.mjs'), 'utf8');
  assert.match(mainSource, /event\.sender !== accountsWindow\.webContents/);
  assert.match(mainSource, /event\.senderFrame !== accountsWindow\.webContents\.mainFrame/);
  assert.match(mainSource, /ipcMain\.handle\('accounts:parse-proxy-node', \(event, raw\) => \{\s*if \(!isAccountsMainFrameSender\(event\)\)/);
  assert.match(mainSource, /ipcMain\.handle\('accounts:test-connection', async \(event, payload\) => \{\s*if \(!isAccountsMainFrameSender\(event\)\)/);
  assert.match(mainSource, /fromPartition\(partition, \{ cache: false \}\)/);
  assert.match(mainSource, /`muse-proxy-test-\$\{randomUUID\(\)\}`/);
  assert.match(mainSource, /redirect: 'manual'/);
  assert.match(mainSource, /isAllowedProxyTestUrl\(details\.url, endpoint\)/);
  assert.match(mainSource, /buildSessionProxyConfig\(testNetwork, credentials\)/);
  assert.doesNotMatch(mainSource, /remote-debugging-port/);
  const handlerStart = mainSource.indexOf('async function handleProxyTestConnection');
  const handlerEnd = mainSource.indexOf('function attachAccountLoadErrorHandler');
  assert.ok(handlerStart > 0 && handlerEnd > handlerStart);
  const handlerSource = mainSource.slice(handlerStart, handlerEnd);
  assert.doesNotMatch(handlerSource, /raw\.url|raw\.endpoint|payload\.url|payload\.endpoint/);
  assert.match(handlerSource, /PROXY_TEST_CONFIG\.url/);

  const uiSource = fs.readFileSync(path.join(projectRoot, 'desktop/accounts.js'), 'utf8');
  assert.doesNotMatch(uiSource, /navigator\.clipboard\.readText|clipboard\.read\(/);
  assert.match(uiSource, /data-env-paste-input/);
  assert.doesNotMatch(uiSource, /请选择协议/);
  assert.match(uiSource, /协议已自动选择「自动/);
  assert.match(uiSource, /setField\('\[data-env-protocol\]', 'auto'\)/);
  assert.match(uiSource, /api\.testConnection\(collectTestPayload\(scope\)\)/);
  assert.match(uiSource, /setField\('\[data-env-username\]', ''\)/);
  assert.match(uiSource, /setField\('\[data-env-password\]', ''\)/);
  const preloadSource = fs.readFileSync(path.join(projectRoot, 'desktop/preload-accounts.cjs'), 'utf8');
  assert.match(preloadSource, /parseProxyNode: \(raw\) => ipcRenderer\.invoke\('accounts:parse-proxy-node', raw\)/);
  assert.match(preloadSource, /testConnection: \(payload\) => ipcRenderer\.invoke\('accounts:test-connection', payload\)/);
});
