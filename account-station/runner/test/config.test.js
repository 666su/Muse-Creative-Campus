import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ConfigError,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_IP_CHECK_URL,
  MAX_HEARTBEAT_INTERVAL_MS,
  RUNNER_VERSION,
  configSecrets,
  loadConfig,
  normalizeConfig,
  parseCliArgs,
  parseUpstreamProxyUrl,
  redactedConfig,
} from '../src/config.js';
import { runCli } from '../src/cli.js';
import { makeTempDir, removeDir } from '../test-support/helpers.js';

const TOKEN = 'test-station-token-not-a-real-credential';
const PROXY_USER = 'proxyuser';
const PROXY_PASS = 'proxypass-super-secret';
const STATION_ID = 'stn_11111111-2222-3333-4444-555555555555';

function makeRaw(dir, overrides = {}) {
  return {
    stationId: STATION_ID,
    stationToken: TOKEN,
    controlPlaneUrl: 'http://127.0.0.1:47820',
    browserPath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    profileDir: path.join(dir, 'profiles', 'station', 'profile'),
    localRelayPort: 0,
    upstreamProxyUrl: `http://${PROXY_USER}:${PROXY_PASS}@127.0.0.1:8888`,
    expectedIp: '203.0.113.10',
    ...overrides,
  };
}

test('config: valid config applies production-safe defaults', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const config = normalizeConfig(makeRaw(dir));
  assert.equal(config.stationId, STATION_ID);
  assert.equal(config.controlPlaneUrl, 'http://127.0.0.1:47820');
  assert.equal(config.localRelayPort, 0);
  assert.equal(config.remoteDebuggingPort, 9222);
  assert.equal(config.ipCheckUrl, DEFAULT_IP_CHECK_URL);
  assert.equal(config.heartbeatIntervalMs, DEFAULT_HEARTBEAT_INTERVAL_MS);
  assert.equal(config.sessionPollIntervalMs, 3000);
  assert.equal(config.browserMode, 'on-demand');
  assert.equal(config.onReleaseProfile, 'retain');
  assert.equal(config.headless, false);
  assert.equal(config.initialUrl, 'about:blank');
  assert.equal(config.logLevel, 'info');
  assert.deepEqual(config.extraBrowserArgs, []);
  assert.equal(config.lockPath, `${config.profileDir}.lock`);
  assert.equal(config.sessionDescriptorPath, path.join(path.dirname(config.profileDir), 'session.json'));
  // Upstream proxy parsing: credentials become Basic auth; display is redacted.
  assert.equal(config.upstreamProxy.host, '127.0.0.1');
  assert.equal(config.upstreamProxy.port, 8888);
  assert.equal(config.upstreamProxy.username, PROXY_USER);
  assert.equal(config.upstreamProxy.password, PROXY_PASS);
  assert.equal(
    config.upstreamProxy.authorization,
    `Basic ${Buffer.from(`${PROXY_USER}:${PROXY_PASS}`).toString('base64')}`,
  );
  assert.equal(config.upstreamProxy.display, 'http://[redacted]@127.0.0.1:8888');
});

test('config: precedence defaults < JSON file < env < CLI, and stationTokenFile is supported', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const tokenFile = path.join(dir, 'station.token');
  fs.writeFileSync(tokenFile, `  file-token-not-real-${'x'.repeat(20)}\n`, 'utf8');
  const configFile = path.join(dir, 'runner.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      ...makeRaw(dir, { stationToken: undefined }),
      stationTokenFile: tokenFile,
      heartbeatIntervalMs: 45000,
      localRelayPort: 47999,
      logLevel: 'warn',
    }),
    'utf8',
  );
  const env = {
    MCC_HEARTBEAT_INTERVAL_MS: '20000',
    MCC_LOG_LEVEL: 'debug',
    MCC_UPSTREAM_PROXY_URL: 'http://envuser:envpass@127.0.0.1:9999',
  };
  const loaded = loadConfig({
    argv: ['start', '--config', configFile, '--heartbeat-interval-ms', '15000', '--expected-ip', '198.51.100.7'],
    env,
    cwd: dir,
  });
  assert.equal(loaded.command, 'start');
  assert.equal(loaded.config.stationToken, `file-token-not-real-${'x'.repeat(20)}`);
  assert.equal(loaded.config.heartbeatIntervalMs, 15000); // CLI wins
  assert.equal(loaded.config.logLevel, 'debug'); // env wins over file
  assert.equal(loaded.config.localRelayPort, 47999); // file
  assert.equal(loaded.config.expectedIp, '198.51.100.7'); // CLI
  assert.equal(loaded.config.upstreamProxy.port, 9999); // env wins over file
  assert.equal(loaded.config.upstreamProxy.username, 'envuser');

  // MCC_RUNNER_CONFIG selects the file without --config.
  const viaEnv = loadConfig({ argv: [], env: { ...env, MCC_RUNNER_CONFIG: configFile }, cwd: dir });
  assert.equal(viaEnv.config.localRelayPort, 47999);
});

test('config: missing and malformed required fields fail closed without echoing secrets', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));

  const cases = [
    ['stationId', undefined, /stationId/],
    ['stationId', 'bad id', /stationId must look like/],
    ['stationToken', undefined, /stationToken/],
    ['stationToken', 'has space', /whitespace/],
    ['controlPlaneUrl', undefined, /controlPlaneUrl/],
    ['controlPlaneUrl', 'http://admin:secretpass@127.0.0.1:47820', /must not contain credentials/],
    ['controlPlaneUrl', 'ftp://127.0.0.1:47820', /http: or https:/],
    ['browserPath', undefined, /browserPath/],
    ['profileDir', '/', /filesystem root/],
    ['expectedIp', undefined, /expectedIp/],
    ['expectedIp', '192.168.1.5', /public IPv4/],
    ['expectedIp', '127.0.0.1', /public IPv4/],
    ['expectedIp', 'not-an-ip', /public IPv4/],
    ['ipCheckUrl', 'file:///etc/passwd', /http: or https:/],
    ['ipCheckUrl', 'https://user:pass@example.com/ip', /must not contain credentials/],
  ];
  for (const [field, value, pattern] of cases) {
    const raw = makeRaw(dir, { [field]: value });
    assert.throws(
      () => normalizeConfig(raw),
      (err) => {
        assert.ok(err instanceof ConfigError, `${field}: expected ConfigError`);
        assert.match(err.message, pattern);
        assert.equal(err.message.includes(TOKEN), false, 'error must not echo station token');
        assert.equal(err.message.includes(PROXY_PASS), false, 'error must not echo proxy password');
        return true;
      },
      `${field}=${String(value)}`,
    );
  }

  // requireBrowser=false allows verify-ip / check-config without a browser path.
  const noBrowser = normalizeConfig(makeRaw(dir, { browserPath: undefined }), { requireBrowser: false });
  assert.equal(noBrowser.browserPath, null);
  assert.throws(() => normalizeConfig(makeRaw(dir, { browserPath: undefined })), /browserPath is required/);
});

test('config: only static HTTP upstream proxies are accepted; HTTPS/SOCKS are explicitly unsupported', () => {
  const parsed = parseUpstreamProxyUrl('http://user%40corp:p%3Ass@proxy.example.net:8080');
  assert.equal(parsed.username, 'user@corp');
  assert.equal(parsed.password, 'p:ss');
  assert.equal(parsed.port, 8080);
  assert.equal(parsed.host, 'proxy.example.net');
  assert.equal(parsed.display, 'http://[redacted]@proxy.example.net:8080');
  assert.equal(parsed.hasAuth, true);

  const noAuth = parseUpstreamProxyUrl('http://proxy.example.net:3128');
  assert.equal(noAuth.authorization, null);
  assert.equal(noAuth.display, 'http://proxy.example.net:3128');

  const unsupported = [
    ['https://user:secretpass@proxy.example.net:8443', /HTTPS proxies are not supported yet/],
    ['socks5://user:secretpass@proxy.example.net:1080', /SOCKS5 proxies are not supported yet/],
    ['socks5h://user:secretpass@proxy.example.net:1080', /SOCKS5H proxies are not supported yet/],
    ['socks4://user:secretpass@proxy.example.net:1080', /SOCKS4 proxies are not supported yet/],
    ['http://user:secretpass@proxy.example.net:8080/some/path', /must not contain a path/],
    ['http://user:secretpass@', /not a valid URL|hostname/],
    ['http://user:secretpass@proxy.example.net:8080 extra', /whitespace/],
    ['', /required/],
  ];
  for (const [url, pattern] of unsupported) {
    assert.throws(
      () => parseUpstreamProxyUrl(url),
      (err) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, pattern);
        assert.equal(err.message.includes('secretpass'), false, 'proxy credentials must never be echoed');
        assert.equal(err.message.includes('user:secretpass'), false, 'proxy credentials must never be echoed');
        return true;
      },
      url,
    );
  }
});

test('config: numeric bounds, port conflicts and enum validation', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));

  const bad = [
    ['heartbeatIntervalMs', 0, /heartbeatIntervalMs/],
    ['heartbeatIntervalMs', 300_001, /heartbeatIntervalMs/],
    ['heartbeatIntervalMs', MAX_HEARTBEAT_INTERVAL_MS + 1, /heartbeatIntervalMs/],
    ['heartbeatIntervalMs', 'soon', /heartbeatIntervalMs/],
    ['heartbeatIntervalMs', 1.5, /heartbeatIntervalMs/],
    ['sessionPollIntervalMs', 5, /sessionPollIntervalMs/],
    ['localRelayPort', 70000, /localRelayPort/],
    ['remoteDebuggingPort', 0, /remoteDebuggingPort/],
    ['remoteDebuggingPort', 'abc', /remoteDebuggingPort/],
    ['remoteDebuggingPort', 47999, /must differ from localRelayPort/],
    ['browserMode', 'sometimes', /browserMode/],
    ['onReleaseProfile', 'shred', /onReleaseProfile/],
    ['headless', 'maybe', /headless/],
    ['logLevel', 'verbose', /logLevel/],
    ['initialUrl', 'http://example.com/a b', /initialUrl/],
  ];
  for (const [field, value, pattern] of bad) {
    const raw = makeRaw(dir, { localRelayPort: 47999, [field]: value });
    if (field === 'localRelayPort') raw.localRelayPort = value;
    assert.throws(
      () => normalizeConfig(raw),
      (err) => {
        assert.ok(err instanceof ConfigError);
        assert.match(err.message, pattern);
        return true;
      },
      `${field}=${String(value)}`,
    );
  }

  // heartbeat at exactly the cap is allowed; default is 30s and strictly below 5 min.
  const atCap = normalizeConfig(makeRaw(dir, { heartbeatIntervalMs: MAX_HEARTBEAT_INTERVAL_MS }));
  assert.equal(atCap.heartbeatIntervalMs, 240_000);
  assert.ok(DEFAULT_HEARTBEAT_INTERVAL_MS < 300_000);
  assert.equal(MAX_HEARTBEAT_INTERVAL_MS < 300_000, true);
});

test('config: extraBrowserArgs cannot override pinned egress/profile/debugging flags', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const allowed = normalizeConfig(
    makeRaw(dir, { extraBrowserArgs: ['--window-size=1280,900', '--lang=en-US'] }),
  );
  assert.deepEqual(allowed.extraBrowserArgs, ['--window-size=1280,900', '--lang=en-US']);

  const forbidden = [
    '--proxy-server=http://127.0.0.1:1',
    '--proxy-pac-url=http://evil/pac',
    '--proxy-bypass-list=*',
    '--no-proxy-server',
    '--user-data-dir=C:/tmp/other',
    '--remote-debugging-port=1234',
    '--remote-debugging-address=0.0.0.0',
    '--host-resolver-rules=MAP * 127.0.0.1',
    '--disable-features=Quic',
    '--enable-features=Quic',
  ];
  for (const arg of forbidden) {
    assert.throws(
      () => normalizeConfig(makeRaw(dir, { extraBrowserArgs: [arg] })),
      (err) => err instanceof ConfigError && /extraBrowserArgs must not override/.test(err.message),
      arg,
    );
  }
  assert.throws(() => normalizeConfig(makeRaw(dir, { extraBrowserArgs: 'not-array' })), /array of strings/);
});

test('config: redacted summary and logger secrets never contain credentials', (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));
  const config = normalizeConfig(
    makeRaw(dir, {
      ipCheckUrl: 'https://ipcheck.example.net/ip?key=ipcheck-secret-key',
      profileDir: path.join(dir, 'p'),
    }),
  );
  const summary = redactedConfig(config);
  const text = JSON.stringify(summary);
  assert.equal(text.includes(TOKEN), false);
  assert.equal(text.includes(PROXY_USER), false);
  assert.equal(text.includes(PROXY_PASS), false);
  assert.equal(text.includes(Buffer.from(`${PROXY_USER}:${PROXY_PASS}`).toString('base64')), false);
  assert.equal(text.includes('ipcheck-secret-key'), false, 'ipCheckUrl query must be stripped from summaries');
  assert.equal(summary.upstreamProxyUrl, 'http://[redacted]@127.0.0.1:8888');
  assert.equal(summary.stationToken, '[redacted]');
  assert.equal(summary.ipCheckUrl, 'https://ipcheck.example.net/ip');

  const secrets = configSecrets(config);
  assert.ok(secrets.includes(TOKEN));
  assert.ok(secrets.includes(PROXY_PASS));
  assert.ok(secrets.includes(config.upstreamProxy.authorization));
});

test('config: loadConfig file errors and CLI check-config output are sanitized', async (t) => {
  const dir = makeTempDir();
  t.after(() => removeDir(dir));

  assert.throws(
    () => loadConfig({ argv: ['--config', path.join(dir, 'missing.json')], env: {}, cwd: dir }),
    (err) => err instanceof ConfigError && /could not be read/.test(err.message),
  );

  const badJson = path.join(dir, 'bad.json');
  fs.writeFileSync(badJson, '{ not json', 'utf8');
  assert.throws(
    () => loadConfig({ argv: ['--config', badJson], env: {}, cwd: dir }),
    (err) => err instanceof ConfigError && /not valid JSON/.test(err.message),
  );

  const arrayJson = path.join(dir, 'array.json');
  fs.writeFileSync(arrayJson, '[]', 'utf8');
  assert.throws(
    () => loadConfig({ argv: ['--config', arrayJson], env: {}, cwd: dir }),
    (err) => err instanceof ConfigError && /JSON object/.test(err.message),
  );

  const configFile = path.join(dir, 'runner.config.json');
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      ...makeRaw(dir),
      ipCheckUrl: 'https://ip.example.net/ip?token=ipcheck-secret-key',
    }),
    'utf8',
  );
  const out = [];
  const err = [];
  const code = await runCli(['check-config', '--config', configFile], {}, { out: (l) => out.push(l), err: (l) => err.push(l) });
  assert.equal(code, 0);
  assert.deepEqual(err, []);
  const printed = out.join('\n');
  assert.equal(printed.includes(TOKEN), false);
  assert.equal(printed.includes(PROXY_USER), false);
  assert.equal(printed.includes(PROXY_PASS), false);
  assert.equal(printed.includes('ipcheck-secret-key'), false);
  assert.equal(JSON.parse(printed).expectedIp, '203.0.113.10');

  const badOut = [];
  const badErr = [];
  const badCode = await runCli(
    ['check-config', '--config', configFile, '--upstream-proxy-url', 'socks5://user:topsecretpass@127.0.0.1:1080'],
    {},
    { out: (l) => badOut.push(l), err: (l) => badErr.push(l) },
  );
  assert.equal(badCode, 1);
  assert.equal(badOut.length, 0);
  assert.equal(badErr.join('\n').includes('topsecretpass'), false);
  assert.match(badErr.join('\n'), /not supported yet/);
});

test('config: CLI argument parsing (help, version, unknown option, inline values)', () => {
  assert.equal(parseCliArgs(['help']).command, 'help');
  assert.equal(parseCliArgs(['--help']).command, 'help');
  assert.equal(parseCliArgs(['--version']).command, 'version');
  assert.equal(parseCliArgs(['start', '--station-id', 'stn_x', '--headless']).options.headless, true);
  assert.equal(parseCliArgs(['start', '--station-id=stn_x', '--heartbeat-interval-ms=1234']).options.heartbeatIntervalMs, '1234');
  assert.equal(parseCliArgs(['start', '--no-headless']).options.headless, false);
  assert.throws(() => parseCliArgs(['start', '--unknown-flag', 'x']), /unknown option/);
  assert.throws(() => parseCliArgs(['start', 'stray']), /unexpected positional/);
  assert.throws(() => parseCliArgs(['start', '--station-id']), /requires a value/);
  assert.equal(RUNNER_VERSION, '0.1.0');
});
