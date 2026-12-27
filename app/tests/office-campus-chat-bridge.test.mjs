import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../../campus/backend/src/app.js";
import { openOfficeStore } from "../../campus/backend/src/office.js";
import { seedDemoDatabase } from "../../scripts/seed-campus-org-demo.mjs";
import { CampusChatBridge } from "../src/office-campus-chat-bridge.ts";

const ADMIN = "test-admin-chat-bridge-0123456789abcdef";

async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "campus-chat-bridge-test-"));
  const dbPath = path.join(root, "office.sqlite3");
  seedDemoDatabase({ dbPath, total: 100 });
  const store = openOfficeStore({ dataDir: root, dbPath });
  let target;
  let workerToken;
  try {
    target = store.office.snapshot().members.find(member => member.enabled);
    workerToken = store.office.rotateToken(target.id).workerToken;
  } finally {
    store.close();
  }
  const server = createServer({
    adminToken: ADMIN,
    dataDir: root,
    officeDbPath: dbPath,
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    officeSource: "demo",
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = async (method, urlPath, { token, body } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + urlPath, { method, headers, body: payload });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* keep null */ }
    return { status: res.status, json, text };
  };
  const close = async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
  return { base, client, close, target, workerToken };
}

test("campus chat bridge verifies providerId+accountUuid and sends only leased requests through the real send callback", async () => {
  const app = await fixture();
  try {
    const sent = [];
    const statuses = [];
    const account = { providerId: "muse", uuid: app.target.accountUuid };
    const bridge = new CampusChatBridge({
      server: app.base,
      workerToken: app.workerToken,
      account,
      sendDirectMessage: async (member, content) => { sent.push({ member, content }); return true; },
      onStatus: status => statuses.push(status),
    });
    assert.throws(() => new CampusChatBridge({
      server: "http://remote.example", workerToken: app.workerToken, account,
      sendDirectMessage: async () => true,
    }), /HTTPS|回环/);
    assert.throws(() => new CampusChatBridge({
      server: app.base, workerToken: "short", account,
      sendDirectMessage: async () => true,
    }), /Worker Token/);

    const mismatched = new CampusChatBridge({
      server: app.base,
      workerToken: app.workerToken,
      account: { providerId: "muse", uuid: "00000000-0000-4000-8000-000000000000" },
      sendDirectMessage: async () => { throw new Error("must not send"); },
    });
    await assert.rejects(mismatched.connect(), /不匹配/);
    assert.equal(mismatched.identity, undefined);
    const unauthorized = new CampusChatBridge({
      server: app.base, workerToken: app.workerToken, account,
      sendDirectMessage: async () => true,
      authorizeLocalAccount: () => false,
    });
    await assert.rejects(unauthorized.connect(), /未登录|未授权/);

    const identity = await bridge.connect();
    assert.equal(identity.memberId, app.target.id);
    assert.equal(identity.officeKey, app.target.officeKey);
    assert.equal(identity.providerId, "muse");
    assert.ok(!JSON.stringify(identity).includes(app.target.accountUuid));
    assert.equal(bridge.status, "connected");

    // First tick registers presence; no request exists yet.
    await bridge.tick();
    assert.equal(sent.length, 0);
    const content = "合成连接器真实发送路径验证";
    const created = await app.client("POST", "/api/campus/org/chat/requests", {
      token: ADMIN,
      body: { officeKey: app.target.officeKey, memberId: app.target.id, content, requestId: "bridge-chat-1" },
    });
    assert.equal(created.status, 200, created.text);
    assert.equal(created.json.state, "pending");

    const result = await bridge.tick();
    assert.deepEqual(result, { claimed: 1, delivered: 1, failed: 0, opened: 0, openFailed: 0 });
    assert.deepEqual(sent, [{ member: { providerId: "muse", uuid: app.target.accountUuid }, content }]);
    const delivered = await app.client("GET", `/api/campus/org/chat/requests/${created.json.id}`, { token: ADMIN });
    assert.equal(delivered.status, 200);
    assert.equal(delivered.json.state, "delivered");
    assert.ok(delivered.json.deliveredAt > 0);
    assert.ok(!delivered.text.includes(content));

    // A repeated tick must not send the delivered request again.
    await bridge.tick();
    assert.equal(sent.length, 1);

    // A failed native send is reported as failed, never delivered.
    const failing = new CampusChatBridge({
      server: app.base,
      workerToken: app.workerToken,
      account,
      sendDirectMessage: async () => false,
      instanceId: "failing-instance",
    });
    await failing.connect();
    await failing.tick(); // presence
    const second = await app.client("POST", "/api/campus/org/chat/requests", {
      token: ADMIN,
      body: { officeKey: app.target.officeKey, memberId: app.target.id, content: "失败路径", requestId: "bridge-chat-2" },
    });
    const failedResult = await failing.tick();
    assert.deepEqual(failedResult, { claimed: 1, delivered: 0, failed: 1, opened: 0, openFailed: 0 });
    const failedView = await app.client("GET", `/api/campus/org/chat/requests/${second.json.id}`, { token: ADMIN });
    assert.equal(failedView.json.state, "failed");
    assert.equal(failedView.json.errorCode, "desktop_send_failed");

    failing.stop();
    assert.equal(failing.status, "stopped");
    const afterStop = await failing.tick();
    assert.deepEqual(afterStop, { claimed: 0, delivered: 0, failed: 0, opened: 0, openFailed: 0 });
    assert.ok(statuses.includes("connecting") && statuses.includes("connected"));
    bridge.stop();
  } finally {
    await app.close();
  }
});

test("campus chat bridge opens the cloud chat page only for its verified account and reports opened/failed", async () => {
  const app = await fixture();
  try {
    const opened = [];
    const bridge = new CampusChatBridge({
      server: app.base,
      workerToken: app.workerToken,
      account: { providerId: "muse", uuid: app.target.accountUuid },
      sendDirectMessage: async () => true,
      openCloudChat: async (account) => { opened.push(account); return true; },
      instanceId: "open-instance",
    });
    await bridge.connect();
    await bridge.tick(); // presence
    assert.equal(opened.length, 0);
    const created = await app.client("POST", "/api/campus/org/chat/open", {
      token: ADMIN,
      body: { officeKey: app.target.officeKey, requestId: "bridge-open-1" },
    });
    assert.equal(created.status, 200, created.text);
    const result = await bridge.tick();
    assert.equal(result.opened, 1);
    assert.deepEqual(opened, [{ providerId: "muse", uuid: app.target.accountUuid }]);
    const view = await app.client("GET", `/api/campus/org/chat/open/${created.json.id}`, { token: ADMIN });
    assert.equal(view.json.state, "opened");
    assert.ok(view.json.openedAt > 0);
    await bridge.tick();
    assert.equal(opened.length, 1, "opened requests must not be opened twice");

    const failing = new CampusChatBridge({
      server: app.base,
      workerToken: app.workerToken,
      account: { providerId: "muse", uuid: app.target.accountUuid },
      sendDirectMessage: async () => true,
      openCloudChat: async () => false,
      instanceId: "open-failing",
    });
    await failing.connect();
    await failing.tick();
    const second = await app.client("POST", "/api/campus/org/chat/open", {
      token: ADMIN,
      body: { officeKey: app.target.officeKey, requestId: "bridge-open-2" },
    });
    const failedResult = await failing.tick();
    assert.equal(failedResult.openFailed, 1);
    const failedView = await app.client("GET", `/api/campus/org/chat/open/${second.json.id}`, { token: ADMIN });
    assert.equal(failedView.json.state, "failed");
    assert.equal(failedView.json.errorCode, "desktop_open_failed");

    const noCallback = new CampusChatBridge({
      server: app.base,
      workerToken: app.workerToken,
      account: { providerId: "muse", uuid: app.target.accountUuid },
      sendDirectMessage: async () => true,
      instanceId: "open-none",
    });
    await noCallback.connect();
    await noCallback.tick();
    const third = await app.client("POST", "/api/campus/org/chat/open", {
      token: ADMIN,
      body: { officeKey: app.target.officeKey, requestId: "bridge-open-3" },
    });
    const noneResult = await noCallback.tick();
    assert.equal(noneResult.openFailed, 1);
    const noneView = await app.client("GET", `/api/campus/org/chat/open/${third.json.id}`, { token: ADMIN });
    assert.equal(noneView.json.errorCode, "open_unsupported");
    bridge.stop();
    failing.stop();
    noCallback.stop();
  } finally {
    await app.close();
  }
});
