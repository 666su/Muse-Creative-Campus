import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createElectronTelegramTransport } from '../telegram-transport.mjs';

function createFakeElectron() {
  const sessions = [];
  const requests = [];
  let uuidSeq = 0;
  const state = { autoRespond: true };
  const sessionApi = {
    fromPartition(partition, options) {
      const record = {
        partition,
        options,
        setProxyCalls: [],
        closeAllConnectionsCalls: 0,
        clearStorageDataCalls: 0,
      };
      record.session = {
        async setProxy(config) {
          record.setProxyCalls.push(config);
        },
        async closeAllConnections() {
          record.closeAllConnectionsCalls += 1;
        },
        async clearStorageData() {
          record.clearStorageDataCalls += 1;
        },
      };
      sessions.push(record);
      return record.session;
    },
  };
  const netApi = {
    request(options) {
      const req = new EventEmitter();
      req.options = options;
      req.body = '';
      req.aborted = false;
      req.write = (chunk) => { req.body += chunk; };
      req.end = () => {
        requests.push(req);
        if (!state.autoRespond) return;
        queueMicrotask(() => {
          if (req.aborted) return;
          const res = new EventEmitter();
          res.statusCode = 200;
          req.emit('response', res);
          res.emit('data', Buffer.from('{"ok":true}'));
          res.emit('end');
        });
      };
      req.abort = () => { req.aborted = true; };
      return req;
    },
  };
  return {
    netApi,
    sessionApi,
    sessions,
    requests,
    state,
    randomUUID: () => `synthetic-uuid-${++uuidSeq}`,
  };
}

function respond(request, status = 200, text = '{"ok":true}') {
  const response = new EventEmitter();
  response.statusCode = status;
  request.emit('response', response);
  response.emit('data', Buffer.from(text));
  response.emit('end');
}

test('Telegram transport reuses one non-persistent session per proxy config and isolates different proxy credentials', async () => {
  const fake = createFakeElectron();
  const transport = createElectronTelegramTransport({
    net: fake.netApi,
    session: fake.sessionApi,
    randomUUID: fake.randomUUID,
  });
  const firstConfig = 'http://proxyuser:firstpass@127.0.0.1:7890';
  const [one, two] = await Promise.all([
    transport({ url: 'https://api.telegram.org/botX/sendMessage', proxyUrl: firstConfig, body: '{}' }),
    transport({ url: 'https://api.telegram.org/botX/getUpdates', proxyUrl: firstConfig, body: '{}' }),
  ]);
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.equal(fake.sessions.length, 1, 'parallel polling and sending share one isolated Session');
  assert.equal(fake.sessions[0].setProxyCalls.length, 1, 'proxy config is initialized only once');
  assert.match(fake.sessions[0].partition, /^muse-telegram-/);
  assert.doesNotMatch(fake.sessions[0].partition, /^persist:/);
  assert.deepEqual(fake.sessions[0].options, { cache: false });
  assert.deepEqual(fake.sessions[0].setProxyCalls[0], {
    mode: 'fixed_servers',
    proxyRules: 'http://127.0.0.1:7890',
    proxyBypassRules: '',
  });
  assert.equal(fake.requests[0].options.session, fake.sessions[0].session);
  assert.equal(fake.requests[1].options.session, fake.sessions[0].session);

  await transport({ url: 'https://api.telegram.org/botX/sendMessage', proxyUrl: firstConfig, body: '{}' });
  assert.equal(fake.sessions.length, 1, 'a later request reuses the same Session');
  assert.equal(fake.sessions[0].setProxyCalls.length, 1);

  const secondConfig = 'http://proxyuser:secondpass@127.0.0.1:7890';
  await transport({ url: 'https://api.telegram.org/botX/sendMessage', proxyUrl: secondConfig, body: '{}' });
  assert.equal(fake.sessions.length, 2, 'changed proxy credentials use a different Session');
  assert.equal(fake.sessions[1].setProxyCalls.length, 1);
  assert.equal(fake.requests[2].options.session, fake.sessions[0].session);
  assert.equal(fake.requests[3].options.session, fake.sessions[1].session);

  await transport({ url: 'https://api.telegram.org/botX/sendMessage', body: '{}' });
  assert.equal(fake.sessions.length, 3, 'direct traffic is isolated from proxy Sessions');
  assert.deepEqual(fake.sessions[2].setProxyCalls[0], { mode: 'direct' });
  await transport({ url: 'https://api.telegram.org/botX/sendMessage', body: '{}' });
  assert.equal(fake.sessions.length, 3, 'direct traffic also reuses its Session');

  for (const session of fake.sessions) {
    assert.equal(session.closeAllConnectionsCalls, 0);
    assert.equal(session.clearStorageDataCalls, 0);
  }
});

test('Telegram transport abort cleanup affects only that request and never the shared Session', async () => {
  const fake = createFakeElectron();
  fake.state.autoRespond = false;
  const transport = createElectronTelegramTransport({
    net: fake.netApi,
    session: fake.sessionApi,
    randomUUID: fake.randomUUID,
  });
  const controller = new AbortController();
  const aborted = transport({
    url: 'https://api.telegram.org/botX/getUpdates',
    proxyUrl: 'http://proxyuser:pass@127.0.0.1:7890',
    body: '{}',
    timeoutMs: 60000,
    signal: controller.signal,
  });
  const parallel = transport({
    url: 'https://api.telegram.org/botX/sendMessage',
    proxyUrl: 'http://proxyuser:pass@127.0.0.1:7890',
    body: '{}',
    timeoutMs: 60000,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.sessions.length, 1);
  controller.abort();
  await assert.rejects(aborted, /Telegram 请求已取消/);
  assert.equal(fake.requests[0].aborted, true, 'the aborted request itself is aborted');
  assert.equal(fake.requests[1].aborted, false, 'the parallel request is not aborted');
  assert.equal(fake.sessions[0].closeAllConnectionsCalls, 0);
  assert.equal(fake.sessions[0].clearStorageDataCalls, 0);
  respond(fake.requests[1], 200, '{"ok":true,"result":true}');
  const result = await parallel;
  assert.equal(result.status, 200);
  assert.equal(fake.sessions.length, 1);
  assert.equal(fake.sessions[0].closeAllConnectionsCalls, 0);
  assert.equal(fake.sessions[0].clearStorageDataCalls, 0);
});

test('Telegram transport rejects an already-aborted signal before starting a network request', async () => {
  const fake = createFakeElectron();
  const transport = createElectronTelegramTransport({
    net: fake.netApi,
    session: fake.sessionApi,
    randomUUID: fake.randomUUID,
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    transport({ url: 'https://api.telegram.org/botX/sendMessage', body: '{}', signal: controller.signal }),
    /Telegram 请求已取消/,
  );
  assert.equal(fake.requests.length, 0);
  assert.equal(fake.sessions.length, 0);
});
