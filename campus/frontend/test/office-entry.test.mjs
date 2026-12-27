/**
 * Stable per-member 3D office entry contract tests.
 *
 * These tests use ONLY synthetic local org identities and a temporary SQLite
 * office DB. No real accounts, credentials, credentials files, network or
 * browser/debug permissions are involved.
 *
 * Run directly:
 *   node campus/frontend/test/office-entry.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../backend/src/app.js';
import {
  buildOfficeChatState,
  buildOfficeIdentity,
  deriveOfficeAppearance,
  isOfficeEntryLocation,
  isValidOfficeKey,
  normalizeOfficePayload,
  officeAffiliationLabel,
  officeApiPath,
  officeEntryUrl,
  officeKeyFromLocation,
  officeRoleLabel,
  resolveOfficeAppearance,
} from '../src/office-identity.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');
const scratchRoot = path.join(projectRoot, '.tmp/office-entry-test');
const ADMIN = 'test-admin-office-entry-0123456789abcdef';

async function startApp() {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
  const dataDir = path.join(scratchRoot, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const server = createServer({
    adminToken: ADMIN,
    dataDir,
    accountStationUrl: null,
    stationCacheMs: 0,
    env: {},
    officeSource: 'demo',
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = async (method, urlPath, { token, body } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let payload;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(base + urlPath, { method, headers, body: payload });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, json, text };
  };
  const close = async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  };
  return { base, client, close, dataDir };
}

test('office identity helpers fail closed on bad target data and derive appearance from officeKey', () => {
  const keyA = `muse_${'a'.repeat(24)}`;
  const keyB = `muse_${'b'.repeat(24)}`;
  assert.equal(isValidOfficeKey(keyA), true);
  assert.equal(isValidOfficeKey('muse_short'), false);
  assert.equal(isValidOfficeKey('muse_AA' + 'a'.repeat(22)), false);
  assert.equal(officeKeyFromLocation({ href: `http://127.0.0.1/office3d.html?officeKey=${keyA}` }), keyA);
  assert.equal(officeEntryUrl(keyA), `/office3d.html?officeKey=${keyA}`);
  assert.equal(officeApiPath(keyA), `/api/campus/org/offices/${keyA}`);
  assert.equal(isOfficeEntryLocation({ href: `http://127.0.0.1/office3d.html?officeKey=${keyA}` }), true);
  assert.equal(isOfficeEntryLocation({ href: 'http://127.0.0.1/' }), false);
  assert.equal(isOfficeEntryLocation({ href: 'http://127.0.0.1/index.html' }), false);

  const shot1 = deriveOfficeAppearance(keyA);
  const shot2 = deriveOfficeAppearance(keyA);
  const shotB = deriveOfficeAppearance(keyB);
  assert.deepEqual(shot1, shot2, 'appearance must be deterministic for the stable member key');
  assert.equal(shot1.derivedFrom, 'officeKey');
  assert.ok(Number.isFinite(shot1.accent) && Number.isFinite(shot1.accentDeep));
  assert.ok(Number.isFinite(shotB.accent) && Number.isFinite(shotB.accentDeep));
  assert.throws(() => deriveOfficeAppearance('bad-key'), /officeKey/);

  const custom = resolveOfficeAppearance(keyA, { accent: 0x112233, accentDeep: 0x445566, label: '自定义' });
  assert.equal(custom.source, 'custom');
  assert.equal(custom.accent, 0x112233);
  assert.equal(custom.accentDeep, 0x445566);

  assert.throws(() => normalizeOfficePayload(null, keyA), /为空/);
  assert.throws(() => normalizeOfficePayload({ officeKey: keyB, memberId: 'm1', displayName: '甲', providerId: 'muse' }, keyA), /不一致/);
  assert.throws(() => normalizeOfficePayload({ officeKey: keyA, memberId: 'm1', displayName: '', providerId: 'muse' }, keyA), /显示名称/);
  assert.throws(() => normalizeOfficePayload({ officeKey: keyA, memberId: '', displayName: '甲', providerId: 'muse' }, keyA), /成员 ID/);
  assert.throws(() => normalizeOfficePayload({ officeKey: keyA, memberId: 'm1', displayName: '甲' }, keyA), /提供者/);
});

test('org detail API -> single-member 3D office identity for two offices, hire stability, unbound chat and sample safety', async () => {
  const app = await startApp();
  try {
    const company = (await app.client('POST', '/api/campus/org/companies', {
      token: ADMIN, body: { name: '测试品牌（合成）' },
    })).json;
    const department = (await app.client('POST', '/api/campus/org/departments', {
      token: ADMIN, body: { name: '测试部门', companyId: company.id },
    })).json;
    const registerTalent = async (name) => {
      const accountUuid = crypto.randomUUID();
      const res = await app.client('POST', '/api/campus/org/talent-pool/members', {
        token: ADMIN,
        body: { name, providerId: 'muse', accountUuid, museUuid: accountUuid, role: 'employee' },
      });
      assert.equal(res.status, 201, res.text);
      return { ...res.json, accountUuid };
    };
    const a = await registerTalent('测试成员甲（合成）');
    const b = await registerTalent('测试成员乙（合成）');
    assert.notEqual(a.officeKey, b.officeKey);
    assert.equal(isValidOfficeKey(a.officeKey), true);
    assert.equal(isValidOfficeKey(b.officeKey), true);
    assert.ok(a.accountUuid && b.accountUuid);

    const fetchOffice = async (key) => {
      const res = await app.client('GET', officeApiPath(key));
      assert.equal(res.status, 200, res.text);
      for (const secret of [a.accountUuid, b.accountUuid, a.workerToken, b.workerToken]) {
        assert.ok(!res.text.includes(secret), 'office summary must not expose account/worker secrets');
      }
      return normalizeOfficePayload(res.json, key);
    };
    const officeA0 = await fetchOffice(a.officeKey);
    const officeB0 = await fetchOffice(b.officeKey);
    assert.equal(officeA0.inTalentPool, true);
    assert.equal(officeB0.inTalentPool, true);
    assert.equal(officeA0.displayName, '测试成员甲（合成）');
    assert.equal(officeB0.displayName, '测试成员乙（合成）');
    assert.equal(officeA0.accountLinked, true);
    assert.equal(officeRoleLabel(officeA0), '待聘成员');
    assert.equal(officeAffiliationLabel(officeA0), '人才招聘市场（待聘）');

    const identityA = buildOfficeIdentity(officeA0);
    const identityB = buildOfficeIdentity(officeB0);
    assert.notEqual(identityA.officeKey, identityB.officeKey);
    assert.notEqual(identityA.doorplate.name, identityB.doorplate.name);
    assert.ok(identityA.title.includes('测试成员甲（合成）'));
    assert.ok(identityB.title.includes('测试成员乙（合成）'));
    assert.equal(identityA.doorplate.officeKey, a.officeKey);
    assert.equal(identityB.doorplate.officeKey, b.officeKey);
    assert.equal(officeEntryUrl(identityA.officeKey), officeEntryUrl(a.officeKey));
    assert.notEqual(officeEntryUrl(identityA.officeKey), officeEntryUrl(identityB.officeKey));
    assert.equal(identityA.appearance.source, 'derived');
    assert.deepEqual(identityA.appearance, deriveOfficeAppearance(a.officeKey));

    // Chat path is explicitly unlinked/fail-closed and never points to Muse 10/13.
    const chatA = buildOfficeChatState(officeA0);
    assert.equal(chatA.status, 'unlinked');
    assert.equal(chatA.targetName, '测试成员甲（合成）');
    assert.equal(chatA.officeKey, a.officeKey);
    assert.equal(chatA.fallbackBlocked, true);
    assert.match(chatA.reason, /accountLinked=true/);
    assert.match(chatA.reason, /已登记组织账号/);
    assert.match(chatA.reason, /不代表桌面端已登录或可发信/);
    assert.match(chatA.reason, /不会回落到 Muse 10\/13/);
    assert.doesNotMatch(chatA.reason, /服务端标记已绑定/);
    assert.ok(chatA.continuation.includes(a.officeKey));
    assert.match(chatA.continuation, /已登记组织账号不等于桌面单聊已连接/);
    const chatUnlinked = buildOfficeChatState({ ...officeA0, accountLinked: false });
    assert.match(chatUnlinked.reason, /accountLinked=false/);
    assert.match(chatUnlinked.reason, /不会回落到 Muse 10\/13/);
    assert.ok(!chatA.reason.includes('小拾') && !chatA.reason.includes('小满'));

    // Hire the same member into a department: the officeKey / URL / identity stay stable.
    const hire = await app.client('POST', `/api/campus/org/talent-pool/members/${a.memberId}/hire`, {
      token: ADMIN, body: { departmentId: department.id },
    });
    assert.equal(hire.status, 200, hire.text);
    const officeA1 = await fetchOffice(a.officeKey);
    assert.equal(officeA1.officeKey, a.officeKey);
    assert.equal(officeA1.memberId, a.memberId);
    assert.equal(officeA1.displayName, '测试成员甲（合成）');
    assert.equal(officeA1.inTalentPool, false);
    assert.equal(officeA1.affiliation.type, 'brand');
    assert.equal(officeA1.affiliation.departmentName, '测试部门');
    assert.equal(officeRoleLabel(officeA1), '成员');
    assert.ok(officeAffiliationLabel(officeA1).includes('测试品牌（合成）'));
    assert.ok(officeAffiliationLabel(officeA1).includes('测试部门'));
    const identityA1 = buildOfficeIdentity(officeA1);
    assert.equal(identityA1.officeKey, identityA.officeKey);
    assert.equal(identityA1.doorplate.name, identityA.doorplate.name);
    assert.equal(officeEntryUrl(identityA1.officeKey), officeEntryUrl(identityA.officeKey));
    assert.deepEqual(identityA1.appearance, identityA.appearance);
    assert.equal(officeA1.accountLinked, true);

    // Returning to the talent pool also keeps the same address.
    const returnRes = await app.client('POST', `/api/campus/org/members/${a.memberId}/return`, { token: ADMIN });
    assert.equal(returnRes.status, 200, returnRes.text);
    const officeA2 = await fetchOffice(a.officeKey);
    assert.equal(officeA2.officeKey, a.officeKey);
    assert.equal(officeA2.inTalentPool, true);
    assert.equal(officeEntryUrl(officeA2.officeKey), officeEntryUrl(identityA.officeKey));

    // Unknown/mismatched office keys must fail, not fall back to sample studios.
    const missing = await app.client('GET', officeApiPath(`muse_${'0'.repeat(24)}`));
    assert.equal(missing.status, 404);
    assert.throws(() => normalizeOfficePayload(officeA2, b.officeKey), /不一致/);

    // Sample/static entries remain present and separate from the office entry.
    const indexHtml = fs.readFileSync(path.join(frontendDir, 'index.html'), 'utf8');
    const officeHtml = fs.readFileSync(path.join(frontendDir, 'office3d.html'), 'utf8');
    const officeCss = fs.readFileSync(path.join(frontendDir, 'office3d.css'), 'utf8');
    assert.match(indexHtml, /data-studio="10"/);
    assert.match(indexHtml, /data-studio="13"/);
    assert.doesNotMatch(indexHtml, /data-office-entry="true"/);
    assert.match(officeHtml, /data-office-entry="true"/);
    assert.match(officeHtml, /id="officeDoorplate"/);
    assert.match(officeHtml, /id="officeFailure"/);
    assert.match(officeHtml, /src="\/src\/main\.js"/);
    assert.doesNotMatch(officeHtml, /data-studio="10"/);
    assert.match(officeCss, /office-doorplate/);
    assert.match(officeCss, /office-failure/);
    const orgPreviewSource = fs.readFileSync(path.join(frontendDir, 'org-preview.js'), 'utf8');
    assert.match(orgPreviewSource, /进入 3D 办公室/);
    assert.match(orgPreviewSource, /\/office3d\.html\?officeKey=\$\{encodeURIComponent\(office\.officeKey\)\}/);
    const serveSource = fs.readFileSync(path.join(frontendDir, 'serve.mjs'), 'utf8');
    const hostSource = fs.readFileSync(path.join(projectRoot, 'campus/host/server.mjs'), 'utf8');
    assert.match(serveSource, /pathname\.startsWith\('\/office\/'\)[\s\S]*org-preview\.html/);
    assert.match(hostSource, /pathname\.startsWith\("\/office\/"\)[\s\S]*org-preview\.html/);
    assert.equal('/office3d.html'.startsWith('/office/'), false, 'office3d.html is served as a normal static file, not the org detail route');
  } finally {
    await app.close();
    fs.rmSync(scratchRoot, { recursive: true, force: true });
    try { fs.rmdirSync(path.dirname(scratchRoot)); } catch {}
  }
});
