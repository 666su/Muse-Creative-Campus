import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAccountErrorPage,
  buildAcceptLanguages,
  buildCloudEnvironment,
  buildLoadErrorMessage,
  buildSessionProxyConfig,
  defaultAccountSettings,
  deriveBrowserProfile,
  formatNodeAddress,
  localeForTimezone,
  normalizeBrowserConfig,
  normalizeLocale,
  normalizeStoredNetwork,
  normalizeTimezone,
  parseProxyNode,
  parseProxyNodePaste,
  resolveCloudUrl,
  resolveEffectiveSettings,
  sameProxyNode,
  sanitizeErrorText,
  screenPresetId,
  stripElectronUserAgent,
} from '../account-environment.mjs';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

test('timezone validation and legacy locale mapping', () => {
  assert.equal(normalizeTimezone(''), null);
  assert.equal(normalizeTimezone('  '), null);
  assert.equal(normalizeTimezone('Asia/Tokyo'), 'Asia/Tokyo');
  assert.equal(normalizeTimezone('America/New_York'), 'America/New_York');
  assert.equal(normalizeTimezone('utc'), 'UTC');
  assert.equal(normalizeTimezone('gmt'), 'GMT');
  for (const bad of ['Tokyo', '../etc/passwd', 'Asia//Tokyo', '/Asia/Tokyo', 'Asia/Tokyo/', 'A'.repeat(65), 'Asia/Not_A_Real_Zone', 'Asia/Tokyo;x']) {
    assert.throws(() => normalizeTimezone(bad), /时区格式无效/, bad);
  }
  assert.equal(localeForTimezone('Asia/Tokyo'), 'ja-JP');
  assert.equal(localeForTimezone('Asia/Shanghai'), 'zh-CN');
  assert.equal(localeForTimezone('America/Los_Angeles'), 'en-US');
  assert.equal(localeForTimezone('Europe/London'), 'en-GB');
  assert.equal(localeForTimezone('Europe/Berlin'), 'de-DE');
  assert.equal(localeForTimezone('Asia/Singapore'), 'en-SG');
  assert.equal(localeForTimezone('America/Mexico_City'), 'es-MX');
  assert.equal(localeForTimezone('America/Sao_Paulo'), 'pt-BR');
  assert.equal(localeForTimezone(null), 'en-US');
  assert.equal(normalizeLocale('ja-jp'), 'ja-JP');
  assert.throws(() => normalizeLocale('not a locale!'), /语言格式无效/);
});

test('proxy node parser supports Electron protocols and rejects unsupported protocols without echoing secrets', () => {
  assert.deepEqual(parseProxyNode('http://127.0.0.1:8080'), {
    node: { protocol: 'http', host: '127.0.0.1', port: 8080 },
    credentials: null,
  });
  assert.deepEqual(parseProxyNode('socks5h://user:p%40ss@Proxy.Example.com:1080/'), {
    node: { protocol: 'socks5', host: 'proxy.example.com', port: 1080 },
    credentials: { username: 'user', password: 'p@ss' },
  });
  assert.deepEqual(parseProxyNode('https://[2001:db8::1]:8443').node, {
    protocol: 'https',
    host: '2001:db8::1',
    port: 8443,
  });
  assert.deepEqual(parseProxyNode({ protocol: 'SOCKS5', host: '127.0.0.1', port: '1080', username: 'u', password: 'p' }).credentials, {
    username: 'u',
    password: 'p',
  });
  for (const proto of ['vmess', 'vless', 'ss', 'trojan', 'hysteria2', 'hy2', 'tuic', 'anytls']) {
    assert.throws(() => parseProxyNode(`${proto}://127.0.0.1:443`), /不支持的节点协议[\s\S]*HTTP \/ HTTPS \/ SOCKS5/, proto);
  }
  const secretMarker = 'VerySecretPass-Marker-91';
  let caught;
  try {
    parseProxyNode(`http://user:${secretMarker}@127.0.0.1`);
  } catch (error) {
    caught = error;
  }
  assert.match(caught.message, /显式填写端口/);
  assert.doesNotMatch(caught.message, new RegExp(secretMarker));
  for (const bad of [
    'http://127.0.0.1:8080/path',
    'http://127.0.0.1:8080?x=1',
    'http://127.0.0.1:8080#frag',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://[::1]',
    'http://user name:pass@127.0.0.1:8080',
    { protocol: 'http', host: '127.0.0.1:8080', port: '8080' },
    { protocol: 'http', host: '127.0.0.1', port: '8080', password: 'p' },
    { protocol: 'http', host: '127.0.0.1', port: '8080', username: 'a:b', password: 'p' },
  ]) {
    assert.throws(() => parseProxyNode(bad), /节点|固定节点|代理|不支持|认证|端口/);
  }
});

test('pasted node parser auto-extracts full HTTP/HTTPS/SOCKS5 URLs and never guesses bare host/IP protocol', () => {
  const full = parseProxyNodePaste('socks5h://user:p%40ss%3Aword@Proxy.Example.com:1080/');
  assert.equal(full.kind, 'url');
  assert.equal(full.complete, true);
  assert.deepEqual(full.node, { protocol: 'socks5', host: 'proxy.example.com', port: 1080 });
  assert.deepEqual(full.credentials, { username: 'user', password: 'p@ss:word' });
  assert.deepEqual(full.fields, {
    protocol: 'socks5',
    host: 'proxy.example.com',
    port: '1080',
    username: 'user',
    password: 'p@ss:word',
  });
  assert.equal(full.hasCredentials, true);
  assert.deepEqual(full.missing, []);

  const ipv6 = parseProxyNodePaste('https://[2001:db8::1]:8443');
  assert.equal(ipv6.kind, 'url');
  assert.deepEqual(ipv6.node, { protocol: 'https', host: '2001:db8::1', port: 8443 });
  assert.equal(ipv6.credentials, null);
  assert.equal(ipv6.fields.password, '');

  // Usernames containing ':' are rejected by the shared validator after decoding.
  assert.throws(() => parseProxyNodePaste('http://u%3Aser:x%2Fy%20z@example.test:8080'), /用户名不能包含/);
  const plain = parseProxyNodePaste('http://user:pa%20ss@[::1]:3128');
  assert.equal(plain.credentials.password, 'pa ss');
  assert.equal(plain.node.host, '::1');

  const barePort = parseProxyNodePaste('127.0.0.1:8080');
  assert.equal(barePort.kind, 'bare');
  assert.equal(barePort.complete, false);
  assert.equal(barePort.node.protocol, null);
  assert.equal(barePort.node.host, '127.0.0.1');
  assert.equal(barePort.node.port, 8080);
  assert.deepEqual(barePort.missing, ['protocol']);

  const bareIp = parseProxyNodePaste('203.0.113.9');
  assert.equal(bareIp.node.protocol, null);
  assert.equal(bareIp.node.port, null);
  assert.deepEqual(bareIp.missing, ['protocol', 'port']);

  const bareV6WithPort = parseProxyNodePaste('[2001:db8::2]:1080');
  assert.equal(bareV6WithPort.node.host, '2001:db8::2');
  assert.equal(bareV6WithPort.node.port, 1080);
  assert.equal(bareV6WithPort.node.protocol, null);

  const bareV6 = parseProxyNodePaste('2001:db8::3');
  assert.equal(bareV6.node.host, '2001:db8::3');
  assert.equal(bareV6.node.port, null);
  assert.deepEqual(bareV6.missing, ['protocol', 'port']);

  const secret = 'PasteSecret-Marker-77';
  for (const bad of [
    'http://127.0.0.1:8080/path',
    'http://127.0.0.1:8080?x=1',
    'http://127.0.0.1:8080#frag',
    '127.0.0.1:8080/path',
    '127.0.0.1:8080?x=1',
    '127.0.0.1:8080#frag',
    `http://user:${secret}@127.0.0.1:8080/path`,
    `http://user:${secret}@127.0.0.1`,
    'http://127.0.0.1:8080 bad',
    '127.0.0.1:8080 bad',
    '127.0.0.1\n:8080',
    `socks5://user:${secret}@127.0.0.1:1080/x`,
    'http://[2001:db8::1]',
    '2001:db8::1:notaport',
    'http://user name:pass@127.0.0.1:8080',
    'vmess://127.0.0.1:443',
  ]) {
    let caught;
    try {
      parseProxyNodePaste(bad);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, bad);
    assert.doesNotMatch(caught.message, new RegExp(secret));
  }
  for (const bad of ['http://127.0.0.1:8080/path', 'http://127.0.0.1:8080?x=1', '127.0.0.1:8080/x', '127.0.0.1:8080 bad', '127.0.0.1:8080\n']) {
    assert.throws(() => parseProxyNodePaste(bad), /节点地址|协议|端口|不可用/, bad);
  }
  assert.equal(sameProxyNode({ protocol: 'socks5', host: 'EXAMPLE.test', port: 1080 }, { protocol: 'socks5h', host: 'example.test', port: '1080' }), true);
  assert.equal(sameProxyNode({ protocol: 'http', host: 'example.test', port: 1080 }, { protocol: 'https', host: 'example.test', port: 1080 }), false);
  assert.equal(sameProxyNode({ protocol: 'http', host: 'example.test', port: 1080 }, { protocol: 'http', host: 'example.test', port: 1081 }), false);
});

test('pasted parser recognizes provider host:port:user:pass and user:pass@host:port without guessing protocol', () => {
  const colonFormat = parseProxyNodePaste('192.0.2.20:8080:demo-user:demo-pass');
  assert.equal(colonFormat.kind, 'bare');
  assert.equal(colonFormat.complete, false);
  assert.equal(colonFormat.format, 'host-port-credentials');
  assert.equal(colonFormat.node.protocol, null);
  assert.deepEqual(colonFormat.node, { protocol: null, host: '192.0.2.20', port: 8080 });
  assert.deepEqual(colonFormat.credentials, { username: 'demo-user', password: 'demo-pass' });
  assert.equal(colonFormat.hasCredentials, true);
  assert.deepEqual(colonFormat.missing, ['protocol']);
  assert.equal(colonFormat.fields.protocol, null);
  assert.equal(colonFormat.fields.host, '192.0.2.20');
  assert.equal(colonFormat.fields.port, '8080');
  assert.equal(colonFormat.fields.username, 'demo-user');
  assert.equal(colonFormat.fields.password, 'demo-pass');

  const colonPassword = parseProxyNodePaste('proxy.example.com:1080:demo-user:pa:ss:word');
  assert.deepEqual(colonPassword.node, { protocol: null, host: 'proxy.example.com', port: 1080 });
  assert.deepEqual(colonPassword.credentials, { username: 'demo-user', password: 'pa:ss:word' });

  const encodedColon = parseProxyNodePaste('192.0.2.20:8080:demo%40user:pa%3Ass%40word');
  assert.deepEqual(encodedColon.credentials, { username: 'demo@user', password: 'pa:ss@word' });
  assert.equal(encodedColon.hasCredentials, true);

  const atFormat = parseProxyNodePaste('demo-user:demo-pass@192.0.2.20:8080');
  assert.equal(atFormat.format, 'userinfo-host-port');
  assert.equal(atFormat.node.protocol, null);
  assert.deepEqual(atFormat.node, { protocol: null, host: '192.0.2.20', port: 8080 });
  assert.deepEqual(atFormat.credentials, { username: 'demo-user', password: 'demo-pass' });
  assert.deepEqual(atFormat.missing, ['protocol']);

  const atDomain = parseProxyNodePaste('demo%40user:pa%3Ass@proxy.example.com:1080');
  assert.deepEqual(atDomain.node, { protocol: null, host: 'proxy.example.com', port: 1080 });
  assert.deepEqual(atDomain.credentials, { username: 'demo@user', password: 'pa:ss' });

  const atColonPassword = parseProxyNodePaste('demo-user:pa:ss:word@192.0.2.20:8080');
  assert.deepEqual(atColonPassword.credentials, { username: 'demo-user', password: 'pa:ss:word' });

  const ipv6Bracketed = parseProxyNodePaste('[2001:db8::1]:8080:demo-user:demo-pass');
  assert.equal(ipv6Bracketed.format, 'ipv6-host-port-credentials');
  assert.deepEqual(ipv6Bracketed.node, { protocol: null, host: '2001:db8::1', port: 8080 });
  assert.deepEqual(ipv6Bracketed.credentials, { username: 'demo-user', password: 'demo-pass' });

  const ipv6Userinfo = parseProxyNodePaste('demo-user:demo-pass@[2001:db8::1]:8080');
  assert.equal(ipv6Userinfo.format, 'userinfo-host-port');
  assert.deepEqual(ipv6Userinfo.node, { protocol: null, host: '2001:db8::1', port: 8080 });
  assert.deepEqual(ipv6Userinfo.credentials, { username: 'demo-user', password: 'demo-pass' });

  // Existing bare host / IPv6 literal forms remain unchanged and carry no credentials.
  const bareHostOnly = parseProxyNodePaste('192.0.2.20');
  assert.equal(bareHostOnly.hasCredentials, false);
  assert.equal(bareHostOnly.credentials, null);
  assert.equal(bareHostOnly.fields.username, '');
  assert.equal(bareHostOnly.fields.password, '');
  assert.deepEqual(bareHostOnly.missing, ['protocol', 'port']);

  const ipv6Literal = parseProxyNodePaste('2001:db8::5');
  assert.equal(ipv6Literal.format, 'ipv6-host-only');
  assert.equal(ipv6Literal.node.host, '2001:db8::5');
  assert.equal(ipv6Literal.node.port, null);
  assert.equal(ipv6Literal.node.protocol, null);
  assert.equal(ipv6Literal.hasCredentials, false);

  const ipv6BracketedHostOnly = parseProxyNodePaste('[2001:db8::5]');
  assert.equal(ipv6BracketedHostOnly.format, 'ipv6-host-only');
  assert.equal(ipv6BracketedHostOnly.node.host, '2001:db8::5');
  assert.equal(ipv6BracketedHostOnly.node.port, null);

  const ipv6BracketedPort = parseProxyNodePaste('[2001:db8::5]:8080');
  assert.equal(ipv6BracketedPort.node.host, '2001:db8::5');
  assert.equal(ipv6BracketedPort.node.port, 8080);
  assert.equal(ipv6BracketedPort.node.protocol, null);

  // Standard URI parsing still works, including IPv6 and encoded credentials.
  assert.deepEqual(parseProxyNodePaste('https://[2001:db8::1]:8443').node, {
    protocol: 'https', host: '2001:db8::1', port: 8443,
  });
  assert.deepEqual(parseProxyNodePaste('socks5h://u:p%40ss@[::1]:1080/').credentials, {
    username: 'u', password: 'p@ss',
  });

  const secretMarker = 'ProviderSecret-Marker-51';
  for (const bad of [
    '192.0.2.20:99999:u:p',
    '192.0.2.20:0:u:p',
    '192.0.2.20:abc:u:p',
    'u:p@192.0.2.20:65536',
    '[2001:db8::1]:0:u:p',
    '[2001:db8::1]:99999',
  ]) {
    let caught;
    try {
      parseProxyNodePaste(bad);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, bad);
    assert.match(caught.message, /端口无效/, bad);
    assert.doesNotMatch(caught.message, new RegExp(bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }

  for (const bad of [
    `192.0.2.20:8080:u:${secretMarker}\u0000`,
    `192.0.2.20:8080:u:${secretMarker}\n`,
    `u:${secretMarker}@192.0.2.20:8080\r`,
    `192.0.2.20:8080:u:${secretMarker}%ZZ`,
    `192.0.2.20:8080:u%3A:x:${secretMarker}`,
    `192.0.2.20:8080:u:${secretMarker}%0A`,
  ]) {
    let caught;
    try {
      parseProxyNodePaste(bad);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, bad);
    assert.doesNotMatch(caught.message, new RegExp(secretMarker));
  }
  assert.throws(() => parseProxyNodePaste(`u:p%ZZ@192.0.2.20:8080`), /编码无效/);
  assert.throws(() => parseProxyNodePaste('u%3A:x@192.0.2.20:8080'), /用户名不能包含/);
  assert.throws(() => parseProxyNodePaste('u%0Ap:x@192.0.2.20:8080'), /控制字符/);

  for (const bad of [
    '192.0.2.20:8080:only-user',
    'demo:pass@192.0.2.20',
    'example.com/path',
    '192.0.2.20:8080?x=1',
    '[2001:db8::1]:8080:only-user',
  ]) {
    let caught;
    try {
      parseProxyNodePaste(bad);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, bad);
    assert.match(caught.message, /无法识别的节点地址格式/);
    assert.equal(caught.message.includes('only-user'), false);
  }
  assert.throws(() => parseProxyNodePaste('192.0.2.20:8080:u:p@127.0.0.1:8080'), /存在歧义/);

  for (const incomplete of ['[2001:db8::1', '2001:db8:1', '2001:db8::1:notaport', '[2001:db8::1]:8080:u']) {
    let caught;
    try {
      parseProxyNodePaste(incomplete);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught, incomplete);
    assert.match(caught.message, /IPv6 节点地址无效|无法识别/);
  }
  assert.throws(() => parseProxyNodePaste('[2001:db8::1]:'), /缺少端口/);
});

test('proxy session config maps default/direct/fixed modes and never embeds credentials', () => {
  assert.deepEqual(buildSessionProxyConfig({ mode: 'default', node: null }), { mode: 'system' });
  assert.deepEqual(buildSessionProxyConfig({ mode: 'direct', node: null }), { mode: 'direct' });
  const network = { mode: 'fixed', node: { protocol: 'socks5', host: '127.0.0.1', port: 1080, hasAuth: true } };
  const config = buildSessionProxyConfig(network, { username: 'u', password: 'secret-marker' });
  assert.deepEqual(config, {
    mode: 'fixed_servers',
    proxyRules: 'socks5://127.0.0.1:1080',
    proxyBypassRules: '<-loopback>',
  });
  assert.doesNotMatch(JSON.stringify(config), /secret-marker|"u"/);
  assert.throws(() => buildSessionProxyConfig({ mode: 'fixed', node: null }), /不会改用直连/);
  assert.equal(formatNodeAddress(network.node), 'socks5://127.0.0.1:1080');
  assert.deepEqual(normalizeStoredNetwork({ mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 1, password: 'leak' } }).node, {
    protocol: 'http', host: '127.0.0.1', port: 1, hasAuth: false,
  });
  assert.equal(normalizeStoredNetwork({ mode: 'fixed', node: { protocol: 'vmess', host: 'x', port: 1 } }).broken, true);
});

test('effective settings validate fixed nodes, keep/clear/replace encrypted auth, and resolve browser env', () => {
  const password = 'SyntheticProxySecret-42';
  const created = resolveEffectiveSettings({
    alias: 'synthetic',
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 3128, username: 'proxy-user', password } },
    timezone: 'Asia/Tokyo',
    browser: { locale: 'auto', screen: 'auto' },
  }, null, { accountId: UUID_A });
  assert.equal(created.secretAction.type, 'set');
  assert.equal(created.secretAction.credentials.password, password);
  assert.equal(created.settings.network.node.hasAuth, true);
  assert.equal(created.settings.browser.locale, 'ja-JP');
  assert.equal(created.settings.browser.localeAuto, true);
  assert.equal(created.settings.browser.screenMode, 'auto');
  assert.deepEqual(created.settings.browser.screen, deriveBrowserProfile(UUID_A).screen);
  assert.doesNotMatch(JSON.stringify(created.settings), new RegExp(password));
  assert.doesNotMatch(JSON.stringify(created.settings), /proxy-user/);

  // Editing timezone while leaving credentials blank keeps existing encrypted auth.
  const existing = { ...created.settings };
  const kept = resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 3128, username: '', password: '' } },
    timezone: 'Europe/London',
    browser: { locale: 'auto', screen: '1920x1080' },
  }, existing, { accountId: UUID_A, hasStoredSecret: true });
  assert.equal(kept.secretAction.type, 'none');
  assert.equal(kept.settings.network.node.hasAuth, true);
  assert.equal(kept.settings.browser.locale, 'en-GB');
  assert.equal(kept.settings.browser.localeAuto, true);
  assert.equal(kept.settings.browser.screenMode, 'fixed');
  assert.equal(screenPresetId(kept.settings.browser.screen), '1920x1080');

  // Explicit locale survives timezone edits.
  const explicit = resolveEffectiveSettings({
    timezone: 'Asia/Tokyo',
    browser: { locale: 'en-US' },
  }, { ...existing, browser: { ...existing.browser, locale: 'en-US', localeAuto: false } }, { accountId: UUID_A, hasStoredSecret: true });
  assert.equal(explicit.settings.browser.locale, 'en-US');
  assert.equal(explicit.settings.browser.localeAuto, false);

  // Clearing credentials yields hasAuth false + clear action.
  const cleared = resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 3128 }, clearCredentials: true },
  }, existing, { accountId: UUID_A, hasStoredSecret: true });
  assert.equal(cleared.secretAction.type, 'clear');
  assert.equal(cleared.settings.network.node.hasAuth, false);

  // Changing the saved fixed node without new credentials or clear action must
  // not silently carry old credentials to the new protocol/host/port.
  assert.throws(() => resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 3129 } },
  }, existing, { accountId: UUID_A, hasStoredSecret: true }), /不会自动沿用到新节点/);
  assert.throws(() => resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'https', host: '127.0.0.1', port: 3128 } },
  }, existing, { accountId: UUID_A, hasStoredSecret: true }), /不会自动沿用到新节点/);

  // Missing encrypted auth cannot silently become unauthenticated.
  assert.throws(() => resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 3128 } },
  }, existing, { accountId: UUID_A, hasStoredSecret: false }), /认证信息缺失/);
  assert.throws(() => resolveEffectiveSettings({
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 3128, hasAuth: true } },
  }, existing, { accountId: UUID_A, hasStoredSecret: false }), /认证信息缺失/);

  // Switching to direct/default clears stored auth and node metadata.
  const direct = resolveEffectiveSettings({ network: { mode: 'direct' } }, existing, { accountId: UUID_A, hasStoredSecret: true });
  assert.deepEqual(direct.settings.network, { mode: 'direct', node: null });
  assert.equal(direct.secretAction.type, 'clear');
  const fallback = resolveEffectiveSettings({ network: { mode: 'default' } }, existing, { accountId: UUID_A, hasStoredSecret: true });
  assert.deepEqual(fallback.settings.network, { mode: 'default', node: null });
  assert.equal(fallback.secretAction.type, 'clear');
  assert.throws(() => resolveEffectiveSettings({ network: { mode: 'fixed', node: null } }, null, { accountId: UUID_B }), /固定节点配置缺失/);
  assert.throws(() => resolveEffectiveSettings({ network: { mode: 'fixed', node: 'http://127.0.0.1:8080' }, timezone: 'Mars/Base' }, null, { accountId: UUID_B }), /时区格式无效/);
});

test('deterministic per-account browser profile is stable, distinct, and legacy-compatible', () => {
  const a1 = deriveBrowserProfile(UUID_A);
  const a2 = deriveBrowserProfile(UUID_A);
  const b = deriveBrowserProfile(UUID_B);
  assert.deepEqual(a1, a2);
  assert.notDeepEqual(a1, b);
  assert.equal(a1.screen.colorDepth, 24);
  assert.ok(a1.hardwareConcurrency >= 2 && a1.hardwareConcurrency <= 24);
  assert.ok(a1.deviceMemory === 4 || a1.deviceMemory === 8);
  const normalizedA = normalizeBrowserConfig({}, { accountId: UUID_A, timezone: null });
  const normalizedA2 = normalizeBrowserConfig({}, { accountId: UUID_A, timezone: null });
  assert.deepEqual(normalizedA, normalizedA2);
  assert.equal(normalizedA.locale, 'en-US');
  assert.equal(normalizedA.localeAuto, true);
  assert.equal(normalizedA.screenMode, 'auto');
  assert.deepEqual(defaultAccountSettings(UUID_A).network, { mode: 'default', node: null });
  assert.equal(screenPresetId(normalizedA.screen), `${normalizedA.screen.width}x${normalizedA.screen.height}`);
  assert.throws(() => normalizeBrowserConfig({ screen: '9999x9999' }, { accountId: UUID_A }), /显示尺寸无效/);
});

test('UA stripping, accept-language, error sanitization and error page are secret-safe', () => {
  const raw = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) muse-creative-campus/0.1.0 Chrome/156.0.8078.149 Electron/45.8.0 Safari/537.36';
  const cleaned = stripElectronUserAgent(raw);
  assert.equal(cleaned, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.149 Safari/537.36');
  assert.doesNotMatch(cleaned, /Electron|muse-creative-campus/i);
  assert.equal(buildAcceptLanguages('ja-JP'), 'ja-JP,ja;q=0.9,en-US;q=0.8,en;q=0.7');
  assert.equal(buildAcceptLanguages('en-US'), 'en-US,en;q=0.9');
  const secret = 'TopSecretProxyPass-7';
  const sanitized = sanitizeErrorText(`failed http://user:${secret}@proxy.example:8080 ${secret} %3A`, [secret]);
  assert.doesNotMatch(sanitized, new RegExp(secret));
  assert.match(sanitized, /http:\/\/\*\*\*@proxy\.example:8080/);
  const account = {
    id: UUID_A,
    alias: '<b>合成账号</b>',
    network: { mode: 'fixed', node: { protocol: 'http', host: '127.0.0.1', port: 8080, hasAuth: true } },
    timezone: 'Asia/Tokyo',
    browser: normalizeBrowserConfig({}, { accountId: UUID_A, timezone: 'Asia/Tokyo' }),
  };
  const env = buildCloudEnvironment(account, raw, 'http://127.0.0.1:9999/');
  assert.equal(env.timezone, 'Asia/Tokyo');
  assert.equal(env.locale, 'ja-JP');
  assert.equal(env.userAgent, cleaned);
  assert.doesNotMatch(JSON.stringify(env), /password|username|secret/i);
  const loadError = buildLoadErrorMessage({ code: -130, description: 'ERR_PROXY_CONNECTION_FAILED', network: account.network, node: account.network.node });
  assert.match(loadError, /不会改用直连/);
  assert.match(loadError, /节点与浏览器环境/);
  assert.doesNotMatch(loadError, /TopSecret/);
  const page = buildAccountErrorPage({ alias: account.alias, error: loadError, network: account.network, node: account.network.node });
  assert.match(page, /&lt;b&gt;合成账号&lt;\/b&gt;/);
  assert.match(page, /不会改用直连|已阻止直连/);
  assert.match(page, /节点与浏览器环境/);
  assert.equal(resolveCloudUrl('http://127.0.0.1:1234/cloud'), 'http://127.0.0.1:1234/cloud');
  for (const bad of ['file:///C:/x', 'javascript:alert(1)', 'http://user:pass@127.0.0.1/']) {
    assert.throws(() => resolveCloudUrl(bad), /云端窗口地址/);
  }
});

test('fixed node protocol "auto" is accepted, formats clearly and must be resolved before applying', () => {
  const parsed = parseProxyNode({ protocol: 'auto', host: 'proxy.example.com', port: 8080, username: 'u', password: 'p' });
  assert.deepEqual(parsed.node, { protocol: 'auto', host: 'proxy.example.com', port: 8080 });
  assert.deepEqual(parsed.credentials, { username: 'u', password: 'p' });
  const network = normalizeStoredNetwork({ mode: 'fixed', node: { protocol: 'auto', host: 'proxy.example.com', port: 8080, hasAuth: true } });
  assert.equal(network.mode, 'fixed');
  assert.deepEqual(network.node, { protocol: 'auto', host: 'proxy.example.com', port: 8080, hasAuth: true });
  assert.equal(formatNodeAddress(network.node), '自动（按延迟选协议） proxy.example.com:8080');
  assert.throws(() => buildSessionProxyConfig(network, { username: 'u', password: 'p' }), /需要先检测出实际可用的最快协议/);
  const paste = parseProxyNodePaste('proxy.example.com:8080:u:p');
  assert.equal(paste.node.protocol, null);
  assert.deepEqual(paste.missing, ['protocol']);
});
