/**
 * Campus-wide 3D staff overview contract tests.
 *
 * Run directly:
 *   node campus/frontend/test/campus-overview.test.mjs
 *
 * The tests use only the existing read-only organization APIs and synthetic
 * local identities. No real accounts, credentials or browser/debug permissions
 * are involved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../backend/src/app.js';
import { seedDemoDatabase } from '../../../scripts/seed-campus-org-demo.mjs';
import {
  ALL_ZONE,
  DIRECT_ZONE,
  TALENT_ZONE,
  MEETING_ZONE,
  MEMBER_STATUS_LEGEND,
  DIRECTORY_PAGE_LIMIT,
  buildCampusDeepLink,
  buildCampusLayout,
  fetchZoneMembers,
  findCampusMembers,
  findMemberByOfficeKey,
  loadCampusDirectory,
  memberStatusInfo,
  office3dUrlForMember,
  officeRouteForMember,
  parseCampusDeepLink,
  resolveCampusZone,
  sceneLayoutForZone,
  zoneCameraSpec,
  zoneForMember,
} from '../campus-overview-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');
const ADMIN = 'test-admin-campus-overview-0123456789abcdef';

function officeKey(index) {
  return `muse_${String(index).padStart(24, '0')}`;
}

function memberRecord(index, overrides = {}) {
  const key = officeKey(index);
  return {
    memberId: `member-${String(index).padStart(3, '0')}`,
    officeKey: key,
    officeRoute: `/office/${key}`,
    displayName: `演示 Muse ${String(index).padStart(3, '0')}（合成）`,
    providerId: 'muse',
    role: 'employee',
    enabled: true,
    status: 'offline',
    available: false,
    inTalentPool: false,
    departmentId: null,
    departmentName: null,
    effectiveDepartmentId: null,
    companyId: null,
    companyName: null,
    isCompanyManager: false,
    isDepartmentHead: false,
    managedDepartments: [],
    capabilities: { execute: true, claim: true, dispatch: true, meeting: true, chat: true },
    accountLinked: true,
    ...overrides,
  };
}

function makeFixture() {
  const companies = [0, 1, 2].map(companyIndex => {
    const companyId = `company-${companyIndex}`;
    const companyName = `演示品牌${'甲乙丙'[companyIndex]}（占位·非真实品牌）`;
    return {
      id: companyId,
      name: companyName,
      manager: null,
      stats: { people: 6, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 },
      departments: [0, 1].map(deptIndex => ({
        id: `${companyId}-dept-${deptIndex}`,
        name: deptIndex === 0 ? '内容运营部' : '品牌运营部',
        companyId,
        companyName,
        kind: 'brand',
        maxOpenTasks: 20,
        stats: { people: 3, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 },
        head: null,
        heads: [],
      })),
    };
  });
  const direct = {
    stats: { people: 6, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 },
    departments: ['短视频切片', '社交平台运营'].map((name, index) => ({
      id: `direct-dept-${index}`,
      name,
      companyId: null,
      companyName: null,
      kind: 'direct',
      maxOpenTasks: 20,
      stats: { people: 3, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 },
      head: null,
      heads: [],
    })),
  };
  const overview = {
    generatedAt: 1,
    source: { kind: 'office-sqlite', dataKind: 'demo', demo: true, realMuseConnectors: 0 },
    totals: {
      companies: 3, departments: 8, members: 24, talentPool: 76,
      online: 0, openJobs: 0, activeMeetings: 0,
    },
    companies,
    direct,
    talentPool: { memberCount: 76 },
  };
  const departments = [...companies.flatMap(company => company.departments), ...direct.departments];
  const byDepartment = new Map();
  const allStaff = [];
  let index = 1;
  for (const department of departments) {
    const items = [];
    for (let i = 0; i < 3; i += 1) {
      const item = memberRecord(index, {
        role: i === 0 ? 'manager' : 'employee',
        isDepartmentHead: i === 0,
        departmentId: department.id,
        departmentName: department.name,
        effectiveDepartmentId: department.id,
        companyId: department.companyId,
        companyName: department.companyName,
        capabilities: { execute: true, claim: true, dispatch: true, meeting: true, chat: true },
      });
      items.push(item);
      allStaff.push(item);
      index += 1;
    }
    byDepartment.set(department.id, items);
  }
  const pool = [];
  for (let i = 0; i < 76; i += 1) {
    pool.push(memberRecord(index, {
      inTalentPool: true,
      capabilities: { execute: true, claim: false, dispatch: false, meeting: false, chat: true },
    }));
    index += 1;
  }
  return { overview, departments, byDepartment, pool, allStaff };
}

function fakeApi(fixture, { failOn = null, poolTotalOverride = null, empty = false } = {}) {
  const requests = [];
  const page = (items, url) => {
    const limit = Number(url.searchParams.get('limit') || DIRECTORY_PAGE_LIMIT);
    const start = Number(url.searchParams.get('cursor') || 0);
    const slice = items.slice(start, start + limit);
    const hasMore = start + limit < items.length;
    return {
      items: slice,
      limit,
      total: items.length,
      hasMore,
      nextCursor: hasMore ? String(start + limit) : null,
    };
  };
  const api = async rawPath => {
    const url = new URL(rawPath, 'http://127.0.0.1');
    requests.push({ pathname: url.pathname, limit: url.searchParams.get('limit'), cursor: url.searchParams.get('cursor') });
    if (failOn && requests.length === failOn) throw new Error('模拟上游中断');
    if (url.pathname === '/api/campus/org/overview') {
      if (empty) {
        return {
          generatedAt: 1,
          source: { kind: 'office-sqlite', dataKind: 'demo', demo: true, realMuseConnectors: 0 },
          totals: { companies: 0, departments: 0, members: 0, talentPool: 0, online: 0, openJobs: 0, activeMeetings: 0 },
          companies: [],
          direct: { stats: { people: 0, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 }, departments: [] },
          talentPool: { memberCount: 0 },
        };
      }
      return fixture.overview;
    }
    const departmentMatch = url.pathname.match(/^\/api\/campus\/org\/departments\/([^/]+)\/members$/);
    if (departmentMatch) return page(fixture.byDepartment.get(decodeURIComponent(departmentMatch[1])) || [], url);
    const companyMatch = url.pathname.match(/^\/api\/campus\/org\/companies\/([^/]+)\/members$/);
    if (companyMatch) {
      const companyId = decodeURIComponent(companyMatch[1]);
      const company = fixture.overview.companies.find(item => item.id === companyId);
      const items = (company?.departments || []).flatMap(dept => fixture.byDepartment.get(dept.id) || []);
      return page(items, url);
    }
    if (url.pathname === '/api/campus/org/talent-pool/members') {
      const result = page(empty ? [] : fixture.pool, url);
      if (poolTotalOverride != null) result.total = poolTotalOverride;
      return result;
    }
    throw new Error(`unexpected API path ${url.pathname}`);
  };
  return { api, requests };
}

async function startSeededApp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-overview-test-'));
  const dbPath = path.join(root, 'office.sqlite3');
  const dataDir = path.join(root, 'campus-data');
  seedDemoDatabase({ dbPath, total: 100 });
  const server = createServer({
    adminToken: ADMIN,
    dataDir,
    officeDbPath: dbPath,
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
  const api = async urlPath => {
    const res = await fetch(base + urlPath, { cache: 'no-store' });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* keep null */ }
    if (!res.ok) throw new Error(json?.message || json?.error || `HTTP ${res.status}`);
    return json;
  };
  const close = async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
  return { base, api, close, dbPath };
}

test('deep links canonicalize region/member targets and report invalid input honestly', () => {
  assert.deepEqual(parseCampusDeepLink(''), {
    zone: 'all', rawZone: 'all', zoneError: '', memberKey: null, rawMember: '', memberError: '',
    panel: 'summary', rawPanel: '', panelError: '',
  });
  assert.equal(parseCampusDeepLink('?zone=talent').zone, TALENT_ZONE);
  assert.equal(parseCampusDeepLink('?zone=direct').zone, DIRECT_ZONE);
  assert.equal(parseCampusDeepLink('?zone=meeting').zone, MEETING_ZONE);
  assert.equal(parseCampusDeepLink('?zone=public').zone, 'public');
  assert.equal(parseCampusDeepLink('?zone=company:abc').zone, 'company:abc');
  assert.equal(parseCampusDeepLink('?zone=dept:dept-1').zone, 'department:dept-1');
  assert.equal(parseCampusDeepLink('?zone=department:dept-1').zone, 'department:dept-1');
  assert.match(parseCampusDeepLink('?zone=bogus').zoneError, /未知分区/);
  const key = officeKey(7);
  assert.equal(parseCampusDeepLink(`?member=${key}`).memberKey, key);
  assert.equal(parseCampusDeepLink(`?officeKey=${key}`).memberKey, key);
  assert.match(parseCampusDeepLink('?member=not-a-key').memberError, /格式无效/);
  assert.equal(parseCampusDeepLink('?panel=job').panel, 'job');
  assert.equal(parseCampusDeepLink(`?member=${key}&panel=chat`).panel, 'chat');
  assert.match(parseCampusDeepLink('?panel=bogus').panelError, /面板页签参数无效/);
  assert.equal(buildCampusDeepLink({ zone: ALL_ZONE }), '/campus-overview.html');
  assert.equal(buildCampusDeepLink({ zone: 'dept:dept-1' }), '/campus-overview.html?zone=department%3Adept-1');
  assert.equal(
    buildCampusDeepLink({ zone: TALENT_ZONE, memberKey: key }),
    `/campus-overview.html?zone=talent&member=${key}`,
  );
  assert.equal(
    buildCampusDeepLink({ zone: TALENT_ZONE, memberKey: key, panel: 'job' }),
    `/campus-overview.html?zone=talent&member=${key}&panel=job`,
  );
  assert.equal(buildCampusDeepLink({ zone: 'all', memberKey: key, panel: 'bogus' }), `/campus-overview.html?member=${key}`);
  assert.equal(buildCampusDeepLink({ zone: 'all', memberKey: 'bad' }), '/campus-overview.html');
});

test('campus finder filters the single loaded directory by name/display name without a second roster', async () => {
  const fixture = makeFixture();
  const { api, requests } = fakeApi(fixture);
  const directory = await loadCampusDirectory(api);
  const before = requests.length;
  const staffHit = findCampusMembers(directory, 'Muse 001');
  assert.equal(staffHit.total, 1);
  assert.equal(staffHit.items[0].memberId, 'member-001');
  assert.equal(staffHit.items[0], directory.members.find(member => member.memberId === 'member-001'));
  const poolHit = findCampusMembers(directory, 'Muse 025');
  assert.equal(poolHit.total, 1);
  assert.equal(poolHit.items[0].inTalentPool, true, 'talent-pool members remain findable');
  assert.equal(findCampusMembers(directory, '  muse 00 ').total, 9);
  const capped = findCampusMembers(directory, '', { limit: 20 });
  assert.equal(capped.total, 100);
  assert.equal(capped.items.length, 20);
  assert.equal(findCampusMembers(directory, 'no-such-member').total, 0);
  assert.equal(requests.length, before, 'finder must not fetch a second roster');
});

test('loader follows scoped pages to all 100 members and layout places 100 unique markers in 8 rooms + talent hall', async () => {
  const fixture = makeFixture();
  const { api, requests } = fakeApi(fixture);
  const progress = [];
  const directory = await loadCampusDirectory(api, { limit: DIRECTORY_PAGE_LIMIT, onProgress: p => progress.push(p) });
  assert.equal(requests.length, 11, 'overview + 8 department pages + 2 talent-pool pages');
  assert.ok(requests.filter(request => request.pathname !== '/api/campus/org/overview').every(request => request.limit === '50'), 'every directory page must request limit=50');
  const poolRequests = requests.filter(request => request.pathname.endsWith('/talent-pool/members'));
  assert.equal(poolRequests.length, 2);
  assert.equal(poolRequests[0].cursor, null);
  assert.equal(poolRequests[1].cursor, '50');
  assert.deepEqual(directory.totals, { members: 100, employees: 24, talentPool: 76, companies: 3, departments: 8 });
  assert.deepEqual(directory.pages, { total: 10, departments: 8, talentPool: 2 });
  assert.equal(directory.members.length, 100);
  assert.equal(directory.employees.length, 24);
  assert.equal(directory.talentPool.length, 76);
  assert.equal(progress.at(-1).phase, 'done');
  assert.equal(progress.at(-1).loaded, 100);

  const layout = buildCampusLayout(directory);
  assert.equal(layout.people.length, 100);
  assert.equal(new Set(layout.people.map(person => person.id)).size, 100);
  // Floors share one vertical axis now, so two people on different floors may
  // legitimately have the same x/z. Their world position includes the floor.
  assert.equal(new Set(layout.people.map(person => `${person.floorId}:${person.avatarX.toFixed(3)},${person.avatarZ.toFixed(3)}`)).size, 100);
  assert.equal(layout.rooms.length, 13, '8 department rooms + 4 manager/coordination rooms + 1 independent talent hall');
  assert.equal(layout.rooms.filter(room => room.kind === 'talent').length, 1);
  assert.equal(layout.rooms.filter(room => room.kind === 'direct').length, 2);
  assert.equal(layout.rooms.filter(room => room.kind === 'manager').length, 4);
  assert.equal(layout.floors.length, 5);
  assert.deepEqual(layout.floors.map(floor => floor.code), ['1F', '2F', '3F', '4F', '5F']);
  assert.equal(layout.floors[0].kind, 'public');
  assert.equal(layout.floors.at(-1).kind, 'direct');
  assert.equal(layout.zones.get('public').kind, 'public');
  assert.equal(layout.people.filter(person => person.inTalentPool).length, 76);
  assert.equal(layout.people.filter(person => !person.inTalentPool).length, 24);
  const talentRoom = layout.roomById.get(TALENT_ZONE);
  for (const person of layout.people.filter(person => person.inTalentPool)) {
    assert.equal(person.roomId, TALENT_ZONE);
    assert.equal(person.kind, 'talent');
    assert.equal(person.pool, true);
    assert.equal(person.avatarX, person.x);
    assert.equal(person.avatarZ, person.z);
    assert.ok(person.avatarX >= talentRoom.x - talentRoom.width / 2 && person.avatarX <= talentRoom.x + talentRoom.width / 2);
    assert.ok(person.avatarZ >= talentRoom.z - talentRoom.depth / 2 && person.avatarZ <= talentRoom.z + talentRoom.depth / 2);
  }
  for (const person of layout.people.filter(person => !person.inTalentPool)) {
    assert.notEqual(person.roomId, TALENT_ZONE);
    assert.equal(person.kind, 'employee');
    assert.ok(layout.roomById.has(person.roomId));
  }
  assert.equal(layout.zones.get(ALL_ZONE).memberIds.length, 100);
  assert.equal(layout.zones.get(TALENT_ZONE).memberIds.length, 76);
  assert.equal(layout.zones.get(DIRECT_ZONE).memberIds.length, 6);
  for (const company of directory.companies) {
    assert.equal(layout.zones.get(`company:${company.id}`).memberIds.length, 6);
  }
  for (const department of directory.departments) {
    assert.equal(layout.zones.get(`department:${department.id}`).memberIds.length, 3);
  }
  assert.equal(layout.zones.get(MEETING_ZONE).memberIds.length, 0);

  const samplePool = layout.people.find(person => person.inTalentPool);
  const sampleStaff = layout.people.find(person => !person.inTalentPool);
  assert.equal(zoneForMember(layout, samplePool), TALENT_ZONE);
  assert.match(zoneForMember(layout, sampleStaff), /^department:/);
  assert.equal(findMemberByOfficeKey(layout, samplePool.officeKey)?.id, samplePool.id);
  assert.equal(findMemberByOfficeKey(layout, sampleStaff.officeKey)?.id, sampleStaff.id);
  assert.match(officeRouteForMember(samplePool), /^\/office\/muse_[0-9a-f]{24}$/);
  assert.equal(office3dUrlForMember(samplePool), `/office3d.html?officeKey=${samplePool.officeKey}`);
  assert.equal(resolveCampusZone(layout, `dept:${directory.departments[0].id}`)?.memberIds.length, 3);
  assert.equal(resolveCampusZone(layout, 'meeting')?.kind, 'meeting');

  const allSpec = zoneCameraSpec(layout, ALL_ZONE);
  assert.equal(allSpec.rooms.length, 13);
  assert.equal(allSpec.includeLobby, true);
  const talentSpec = zoneCameraSpec(layout, TALENT_ZONE);
  assert.equal(talentSpec.rooms.length, 1);
  assert.equal(talentSpec.includeLobby, false);
  assert.deepEqual(talentSpec.target, [0, 0, talentRoom.z]);
});

test('empty, failure and count-mismatch states are reported instead of showing a partial campus', async () => {
  const fixture = makeFixture();
  const empty = fakeApi(fixture, { empty: true });
  const emptyDirectory = await loadCampusDirectory(empty.api);
  assert.equal(emptyDirectory.members.length, 0);
  assert.equal(emptyDirectory.pages.total, 1, 'the empty talent-pool scope still verifies one page');
  const emptyLayout = buildCampusLayout(emptyDirectory);
  assert.equal(emptyLayout.people.length, 0);
  assert.equal(emptyLayout.zones.get(ALL_ZONE).memberIds.length, 0);

  const failing = fakeApi(fixture, { failOn: 3 });
  await assert.rejects(
    () => loadCampusDirectory(failing.api),
    /目录加载失败：模拟上游中断/,
  );
  assert.equal(failing.requests.length, 3, 'must stop immediately when a page fails');

  const mismatch = fakeApi(fixture, { poolTotalOverride: 75 });
  await assert.rejects(
    () => loadCampusDirectory(mismatch.api),
    /人才市场目录数量与总览不一致/,
  );

  const invalid = async () => ({ totals: null });
  await assert.rejects(() => loadCampusDirectory(invalid), /组织总览响应格式无效/);

  const html = fs.readFileSync(path.join(frontendDir, 'campus-overview.html'), 'utf8');
  assert.match(html, /id="loading"/);
  assert.match(html, /id="error"/);
  assert.match(html, /id="empty"/);
  assert.match(html, /id="fallback"/);
  assert.match(html, /id="retry-load"/);
  assert.match(html, /当前组织暂无成员/);
  assert.match(html, /3D 场景无法启动/);
  const controller = fs.readFileSync(path.join(frontendDir, 'campus-overview.js'), 'utf8');
  assert.match(controller, /总景加载失败/);
  assert.match(controller, /未显示任何虚构角色或占位员工/);
  assert.match(controller, /未找到成员/);
  assert.match(controller, /应聘中 · 非在岗/);
  const orgHtml = fs.readFileSync(path.join(frontendDir, 'org-preview.html'), 'utf8');
  assert.match(orgHtml, /href="\/campus-overview\.html"[^>]*>3D 员工总景/);
  assert.match(orgHtml, /org-scene-link/);
});

test('live seeded HTTP directory loads 100 members across 10 pages and resolves region/member deep links', async () => {
  const app = await startSeededApp();
  try {
    const directory = await loadCampusDirectory(app.api);
    assert.deepEqual(directory.totals, { members: 100, employees: 24, talentPool: 76, companies: 3, departments: 8 });
    assert.deepEqual(directory.pages, { total: 10, departments: 8, talentPool: 2 });
    assert.equal(directory.source.dataKind, 'demo');
    const layout = buildCampusLayout(directory);
    assert.equal(layout.people.length, 100);
    assert.equal(layout.people.filter(person => person.inTalentPool).length, 76);
    assert.equal(layout.zones.get(ALL_ZONE).memberIds.length, 100);
    assert.equal(layout.zones.get(TALENT_ZONE).memberIds.length, 76);
    const company = directory.companies[0];
    const department = directory.departments[0];
    assert.equal(resolveCampusZone(layout, `company:${company.id}`)?.memberIds.length, 6);
    assert.equal(resolveCampusZone(layout, `department:${department.id}`)?.memberIds.length, 3);
    assert.equal(resolveCampusZone(layout, DIRECT_ZONE)?.memberIds.length, 6);
    assert.equal(resolveCampusZone(layout, TALENT_ZONE)?.memberIds.length, 76);
    assert.equal(resolveCampusZone(layout, MEETING_ZONE)?.kind, 'meeting');
    const poolMember = layout.people.find(person => person.inTalentPool);
    const staffMember = layout.people.find(person => !person.inTalentPool);
    const poolParsed = parseCampusDeepLink(`?zone=talent&member=${poolMember.officeKey}`);
    assert.equal(poolParsed.zone, TALENT_ZONE);
    assert.equal(findMemberByOfficeKey(layout, poolParsed.memberKey)?.id, poolMember.id);
    const staffParsed = parseCampusDeepLink(`?member=${staffMember.officeKey}`);
    assert.equal(staffParsed.memberKey, staffMember.officeKey);
    assert.match(zoneForMember(layout, staffMember), /^department:/);
    assert.match(officeRouteForMember(staffMember), /^\/office\/muse_[0-9a-f]{24}$/);
    assert.equal(findMemberByOfficeKey(layout, officeKey(999)), null);
  } finally {
    await app.close();
  }
});

test('static overview and copied scene assets are served from the host-compatible paths', () => {
  for (const relative of ['campus-overview.html', 'campus-overview.css', 'campus-overview.js', 'campus-overview-core.js']) {
    const file = path.join(frontendDir, relative);
    assert.equal(fs.existsSync(file), true, `${relative} should exist`);
    assert.ok(fs.statSync(file).size > 0);
  }
  for (const relative of ['campus-floors.js', 'campus-floor-layout.js']) {
    const file = path.join(frontendDir, relative);
    assert.equal(fs.existsSync(file), true, `${relative} should exist`);
    assert.ok(fs.statSync(file).size > 0);
  }
  const sceneSource = fs.readFileSync(path.join(projectRoot, 'public/office-scene.js'), 'utf8');
  assert.match(sceneSource, /buildTalentHall/);
  assert.match(sceneSource, /TALENT_MARKER/);
  assert.match(sceneSource, /markerPoolCount/);
  assert.match(sceneSource, /renderedPeople/);
  const controller = fs.readFileSync(path.join(frontendDir, 'campus-overview.js'), 'utf8');
  assert.match(controller, /from '\/preview\/office-geometry\.js'/);
  assert.match(controller, /from '\/preview\/office-org-view\.js'/);
  assert.match(controller, /import\('\/preview\/office-scene\.js'\)/);
  assert.match(controller, /narrowViewport/);
  assert.match(controller, /applyRegionLabelVisibility/);
  assert.match(controller, /is-dept-label/);
  assert.match(controller, /renderFloorNav/);
  assert.match(controller, /managerStudioHref/);
  assert.match(controller, /openManagerRoom/);
  assert.match(controller, /floorForZone/);
  assert.match(controller, /data-roster-zone/);
  assert.match(controller, /const want = person\.id === state\.hoverId/);
  assert.doesNotMatch(controller, /zoomedIn|alwaysVisible/);
  assert.match(controller, /pointerleave/);
  assert.match(controller, /lostpointercapture/);
  assert.match(controller, /canvas\.addEventListener\('wheel'/);
  assert.doesNotMatch(controller, /\/api\/office\/snapshot/);
  assert.doesNotMatch(controller, /\/api\/campus\/overview/);
  // Account UUIDs only flow through the owner-authenticated account-binding
  // action for opening the desktop cloud chat page; the page never contains
  // Worker tokens or an admin token constant.
  assert.doesNotMatch(controller, /workerToken|adminToken/i);
  const html = fs.readFileSync(path.join(frontendDir, 'campus-overview.html'), 'utf8');
  const stageAt = html.indexOf('class="ov-stage-wrap"');
  const navAt = html.indexOf('class="ov-side ov-nav"');
  const detailAt = html.indexOf('class="ov-side ov-detail"');
  assert.ok(stageAt > 0 && navAt > stageAt && detailAt > navAt, 'stage must precede nav and detail in DOM order');
  const css = fs.readFileSync(path.join(frontendDir, 'campus-overview.css'), 'utf8');
  assert.match(css, /grid-template-areas:\s*"nav stage detail"/);
  assert.match(css, /grid-template-areas:\s*"stage"\s*"nav"\s*"detail"/);
  assert.match(css, /\.ov-layout\.is-nav-collapsed/);
  assert.match(css, /\.ov-layout\.is-detail-collapsed/);
  assert.match(css, /\.ov-floor-btn/);
  assert.match(css, /\.ov-nav-manager/);
  assert.match(css, /\.ov-quick-member/);
  assert.match(css, /\.member-label\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(css, /#labels\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.zone-label\.is-zone-hidden/);
});

test('member status taxonomy distinguishes online/idle, busy/executing, uncertain, offline/unknown, disabled and pending hire', () => {
  const base = { memberId: 'm1', officeKey: officeKey(1), enabled: true, inTalentPool: false, providerId: 'muse' };
  assert.equal(memberStatusInfo({ ...base, status: 'ready', available: true }).label, '在线 · 空闲');
  assert.equal(memberStatusInfo({ ...base, status: 'ready', available: true }).key, 'idle');
  assert.equal(memberStatusInfo({ ...base, status: 'ready', available: false }).label, '在线');
  assert.equal(memberStatusInfo({ ...base, status: 'busy' }).label, '忙碌');
  assert.equal(memberStatusInfo({ ...base, status: 'leased' }).label, '忙碌 · 已接单');
  assert.equal(memberStatusInfo({ ...base, status: 'running' }).label, '执行中');
  assert.equal(memberStatusInfo({ ...base, status: 'uncertain' }).label, '待核实');
  assert.equal(memberStatusInfo({ ...base, status: 'offline' }).label, '离线 / 未知');
  assert.equal(memberStatusInfo({ ...base, status: '' }).label, '离线 / 未知');
  assert.equal(memberStatusInfo({ ...base, status: 'disabled' }).label, '停用');
  assert.equal(memberStatusInfo({ ...base, enabled: false, status: 'ready' }).label, '停用');
  assert.equal(memberStatusInfo({ ...base, inTalentPool: true, status: 'ready' }).label, '待聘');
  const labels = MEMBER_STATUS_LEGEND.map(item => item.label).join(' ');
  for (const text of ['在线', '空闲', '忙碌', '执行中', '离线', '未知', '待聘']) assert.ok(labels.includes(text), `legend missing ${text}`);
  const html = fs.readFileSync(path.join(frontendDir, 'campus-overview.html'), 'utf8');
  for (const text of ['在线', '空闲', '忙碌', '执行中', '待核实', '离线', '未知', '待聘']) assert.ok(html.includes(text), `HTML missing ${text}`);
});

test('zone close-up scene keeps only the active zone people/workstations while all-view retains the whole campus', async () => {
  const fixture = makeFixture();
  const { api } = fakeApi(fixture);
  const directory = await loadCampusDirectory(api);
  const layout = buildCampusLayout(directory);
  const company = directory.companies[0];
  const department = company.departments[0];
  const companyKey = `company:${company.id}`;
  const departmentKey = `department:${department.id}`;
  const allScene = sceneLayoutForZone(layout, ALL_ZONE);
  assert.equal(allScene, layout, 'all-view reuses the full layout');
  assert.equal(allScene.people.length, 100);
  const companyScene = sceneLayoutForZone(layout, companyKey);
  assert.equal(companyScene.rooms.length, 3);
  assert.equal(companyScene.rooms.filter(room => room.kind === 'manager').length, 1);
  assert.equal(companyScene.floors.length, 1, 'company close-up shows only its own floor');
  assert.equal(companyScene.people.length, 6);
  assert.ok(companyScene.people.every(person => person.companyZoneKey === companyKey));
  assert.ok(companyScene.rooms.every(room => room.companyId === company.id));
  assert.equal(companyScene.includeLobby, false);
  assert.equal(companyScene.autoFill, false);
  const deptScene = sceneLayoutForZone(layout, departmentKey);
  assert.equal(deptScene.rooms.length, 1);
  assert.equal(deptScene.rooms[0].id, department.id);
  assert.equal(deptScene.people.length, 3);
  assert.ok(deptScene.people.every(person => person.roomId === department.id));
  const directScene = sceneLayoutForZone(layout, DIRECT_ZONE);
  assert.equal(directScene.rooms.length, 3);
  assert.equal(directScene.rooms.filter(room => room.kind === 'manager').length, 1);
  assert.equal(directScene.floors.length, 1);
  assert.equal(directScene.people.length, 6);
  const publicScene = sceneLayoutForZone(layout, 'public');
  assert.equal(publicScene.rooms.length, 1);
  assert.equal(publicScene.rooms[0].id, TALENT_ZONE);
  assert.equal(publicScene.floors.length, 1);
  assert.equal(publicScene.floors[0].kind, 'public');
  assert.equal(publicScene.includeLobby, true);
  assert.equal(publicScene.people.length, 76);
  const talentScene = sceneLayoutForZone(layout, TALENT_ZONE);
  assert.equal(talentScene.rooms.length, 1);
  assert.equal(talentScene.people.length, 76);
  assert.equal(talentScene.floors.length, 1);
  assert.ok(talentScene.people.every(person => person.inTalentPool));
  const meetingScene = sceneLayoutForZone(layout, MEETING_ZONE);
  assert.equal(meetingScene.rooms.length, 0);
  assert.equal(meetingScene.people.length, 0);
  assert.equal(meetingScene.floors.length, 1);
  assert.equal(meetingScene.includeLobby, true);
  // Geometry/positions are reused from the one layout, never re-derived.
  const staff = layout.people.find(person => person.roomId === department.id);
  const same = deptScene.people.find(person => person.id === staff.id);
  assert.equal(same.x, staff.x);
  assert.equal(same.z, staff.z);
  assert.equal(same.avatarX, staff.avatarX);
  assert.equal(same.avatarZ, staff.avatarZ);
  // Scoped refresh uses the existing directory endpoint and preserves the page timestamp.
  const fake = fakeApi(fixture);
  const zone = resolveCampusZone(layout, companyKey);
  const refreshed = await fetchZoneMembers(fake.api, zone);
  assert.equal(refreshed.items.length, 6);
  assert.equal(fake.requests.at(-1).pathname, `/api/campus/org/companies/${company.id}/members`);
  assert.ok(fake.requests.every(request => request.limit === '50'));
});

test('overview HTML exposes member actions, refresh controls and visible meeting-room links', () => {
  const html = fs.readFileSync(path.join(frontendDir, 'campus-overview.html'), 'utf8');
  for (const text of ['对话', '派活', '进入 3D 工作室', '成员资料', '成员操作面板', '暂停自动刷新', '刷新', '在线', '空闲', '忙碌', '执行中', '离线', '待聘', '找工作室', '共享账号站', '隐藏导航', '隐藏成员面板']) {
    assert.ok(html.includes(text), `overview HTML missing ${text}`);
  }
  assert.match(html, /href="\/campus-meeting-room\.html"[^>]*>进入共享会议区/);
  assert.match(html, /href="\/campus-meeting-room\.html\?room=shared-a"/);
  assert.match(html, /href="\/campus-meeting-room\.html\?room=shared-b"/);
  assert.match(html, /href="\/campus-account-station\.html"[^>]*>共享账号站/);
  assert.match(html, /id="ov-accounts-btn"/);
  assert.match(html, /id="ov-finder-input"/);
  assert.match(html, /id="ov-toggle-nav"[^>]*aria-controls="ov-nav-pane"[^>]*aria-expanded="true"/);
  assert.match(html, /id="ov-toggle-detail"[^>]*aria-controls="ov-detail-pane"[^>]*aria-expanded="true"/);
  assert.match(html, /id="ov-floor-nav"[^>]*aria-label="楼层导航"/);
  assert.match(html, /id="ov-quick-roster"[^>]*aria-label="当前分区成员名单"/);
  assert.match(html, /id="ov-auto-toggle"/);
  assert.match(html, /id="ov-updated"/);
  const controller = fs.readFileSync(path.join(frontendDir, 'campus-overview.js'), 'utf8');
  assert.match(controller, /data-panel-view="\$\{tab\.key\}"|data-panel-view/);
  assert.match(controller, /进入 3D 工作室/);
  assert.match(controller, /成员资料/);
  assert.match(controller, /data-enter-studio/);
  assert.match(controller, /officeStudioHref/);
  assert.match(controller, /findCampusMembers/);
  assert.match(controller, /is-nav-collapsed/);
  assert.match(controller, /is-detail-collapsed/);
  assert.match(controller, /aria-expanded/);
  assert.match(controller, /localStorage/);
  assert.match(controller, /\/api\/campus\/org\/operator/);
  assert.match(controller, /\/api\/campus\/org\/tasks\/summary/);
  assert.match(controller, /\/api\/campus\/org\/chat\/status/);
  assert.match(controller, /\/api\/campus\/org\/chat\/requests/);
  assert.match(controller, /\/account-binding/);
  assert.match(controller, /mcc:open-account/);
  assert.match(controller, /data-open-cloud-chat/);
  assert.match(controller, /POST \/api\/campus\/org\/jobs|'\/api\/campus\/org\/jobs'/);
  assert.match(controller, /自动刷新已停止/);
  assert.match(controller, /不会后台轮询|不再后台轮询|停止自动轮询/);
  assert.doesNotMatch(controller, /setInterval\([^)]*refresh|setInterval\([^)]*fetch/i);
  // The owner-authenticated account-binding flow may pass the exact account UUID
  // to the desktop parent; the public projections still never include it and the
  // page never contains Worker/admin tokens or a hardcoded credential.
  assert.doesNotMatch(controller, /workerToken|adminToken/i);
});
