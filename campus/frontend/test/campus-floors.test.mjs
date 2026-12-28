/**
 * Pure floor-model contract tests: floors are derived only from the loaded
 * organization directory, manager rooms only link to designated managers /
 * existing direct department heads, and renamed/new companies still receive
 * floors. No second member store, credentials or network are involved.
 *
 * Run directly:
 *   node campus/frontend/test/campus-floors.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCampusFloors, floorForZone, PUBLIC_ZONE } from '../campus-floors.js';

function key(index) {
  return `muse_${String(index).padStart(24, '0')}`;
}

function person(id, name, officeKey, extra = {}) {
  return { memberId: id, displayName: name, officeKey, officeRoute: `/office/${officeKey}`, providerId: 'muse', ...extra };
}

function member(id, name, companyId, departmentId, officeKey) {
  return {
    memberId: id,
    displayName: name,
    officeKey,
    companyId,
    departmentId,
    inTalentPool: false,
    role: 'employee',
  };
}

function sampleDirectory() {
  const circuitManager = person('m-circuit', 'Circuit 经理', key(11));
  const balsamManager = person('m-balsam', 'Balsam 经理', key(12));
  const cypressEmployee = person('m-cy', 'Cypress 负责人（员工数据）', key(13), { role: 'manager' });
  const sliceHead = person('h-slice', '切片负责人', key(14));
  const socialHead = person('h-social', '社交负责人', key(15));
  const departments = {
    circuit: [{ id: 'd-circuit-1', name: '内容运营部', companyId: 'c-circuit', companyName: 'TechCircuit', head: null, heads: [] }],
    cypress: [{ id: 'd-cypress-1', name: '品牌运营部', companyId: 'c-cypress', companyName: 'TechCypress', head: null, heads: [] }],
    balsam: [{ id: 'd-balsam-1', name: '内容运营部', companyId: 'c-balsam', companyName: 'TechBalsam', head: null, heads: [] }],
    extra: [{ id: 'd-extra-1', name: '增长部', companyId: 'c-extra', companyName: 'NewBrand 新牌', head: null, heads: [] }],
  };
  const directDepartments = [
    { id: 'd-slice', name: '短视频切片', companyId: null, kind: 'direct', head: sliceHead, heads: [sliceHead] },
    { id: 'd-social', name: '社交平台运营', companyId: null, kind: 'direct', head: socialHead, heads: [socialHead] },
  ];
  // Deliberately unsorted company array: presentation order must put
  // TechCircuit -> TechCypress -> TechBalsam first, then unknown/new brands,
  // then the direct floor.
  const companies = [
    { id: 'c-balsam', name: 'TechBalsam', manager: balsamManager, departments: departments.balsam },
    { id: 'c-extra', name: 'NewBrand 新牌', manager: null, departments: departments.extra },
    { id: 'c-circuit', name: 'TechCircuit', manager: circuitManager, departments: departments.circuit },
    { id: 'c-cypress', name: 'TechCypress', manager: null, departments: departments.cypress },
  ];
  const employees = [
    member('e1', 'Circuit 成员甲', 'c-circuit', 'd-circuit-1', key(21)),
    member('e2', 'Circuit 成员乙', 'c-circuit', 'd-circuit-1', key(22)),
    member('e3', 'Cypress 成员甲', 'c-cypress', 'd-cypress-1', key(23)),
    member('e4', 'Balsam 成员甲', 'c-balsam', 'd-balsam-1', key(24)),
    member('e5', '新牌成员甲', 'c-extra', 'd-extra-1', key(25)),
    member('e6', '切片成员甲', null, 'd-slice', key(26)),
    member('e7', '切片成员乙', null, 'd-slice', key(27)),
    member('e8', '社交成员甲', null, 'd-social', key(28)),
    member('e9', '社交成员乙', null, 'd-social', key(29)),
  ];
  const talentPool = [
    member('p1', '待聘甲', null, null, key(31)),
    member('p2', '待聘乙', null, null, key(32)),
  ].map(item => ({ ...item, inTalentPool: true }));
  return {
    companies,
    directDepartments,
    employees,
    talentPool,
    totals: { members: employees.length, employees: employees.length, talentPool: talentPool.length, companies: 4, departments: 6 },
    overview: { direct: {} },
    peopleForZone: [
      { ...circuitManager, companyId: 'c-circuit' },
      { ...cypressEmployee, companyId: 'c-cypress', inTalentPool: false },
    ],
  };
}

test('floor order is 1F public, preferred brands, new/renamed brands, then direct floor', () => {
  const directory = sampleDirectory();
  const floors = buildCampusFloors(directory);
  assert.deepEqual(floors.map(floor => floor.code), ['1F', '2F', '3F', '4F', '5F', '6F']);
  assert.deepEqual(floors.map(floor => floor.name), ['公共层', 'TechCircuit', 'TechCypress', 'TechBalsam', 'NewBrand 新牌', '集团直属层']);
  assert.deepEqual(floors.map(floor => floor.kind), ['public', 'brand', 'brand', 'brand', 'brand', 'direct']);
  assert.equal(floors[0].zoneKey, PUBLIC_ZONE);
  assert.equal(floors[0].memberCount, 2);
  assert.ok(floors[0].features.some(feature => feature.label === '人才市场' && feature.zoneKey === 'talent'));
  assert.ok(floors[0].features.some(feature => feature.label === '共享会议区' && feature.href === '/campus-meeting-room.html'));
  assert.ok(floors[0].features.some(feature => feature.label === '共享账号站' && feature.href === '/campus-account-station.html'));
  assert.equal(floors[1].memberCount, 2);
  assert.equal(floors[2].memberCount, 1);
  assert.equal(floors[3].memberCount, 1);
  assert.equal(floors[4].memberCount, 1);
  assert.equal(floors[5].memberCount, 4);
  // Company id order is preserved independently from display order.
  assert.equal(floors[1].companyId, 'c-circuit');
  assert.equal(floors[2].companyId, 'c-cypress');
  assert.equal(floors[3].companyId, 'c-balsam');
  assert.equal(floors[4].companyId, 'c-extra');
});

test('manager rooms link only to designated company managers and never infer from names/roles', () => {
  const floors = buildCampusFloors(sampleDirectory());
  const circuit = floors.find(floor => floor.companyId === 'c-circuit');
  assert.equal(circuit.managerRoom.kind, 'company_manager');
  assert.equal(circuit.managerRoom.vacant, false);
  assert.equal(circuit.managerRoom.officeKey, key(11));
  assert.equal(circuit.managerRoom.displayName, 'Circuit 经理');
  const balsam = floors.find(floor => floor.companyId === 'c-balsam');
  assert.equal(balsam.managerRoom.officeKey, key(12));
  const cypress = floors.find(floor => floor.companyId === 'c-cypress');
  assert.equal(cypress.managerRoom.vacant, true, 'employee with role=manager / manager-like name is not a company manager');
  assert.equal(cypress.managerRoom.officeKey, undefined);
  assert.match(cypress.managerRoom.note, /未指定公司经理/);
  const extra = floors.find(floor => floor.companyId === 'c-extra');
  assert.equal(extra.managerRoom.vacant, true, 'new company without designated manager stays vacant');
  assert.equal(extra.departments.length, 1);
  assert.equal(extra.departments[0].name, '增长部');
});

test('direct floor coordination room lists existing department heads or stays explicitly vacant', () => {
  const directory = sampleDirectory();
  const floors = buildCampusFloors(directory);
  const direct = floors.find(floor => floor.kind === 'direct');
  assert.equal(direct.code, '6F');
  assert.equal(direct.zoneKey, 'direct');
  assert.equal(direct.managerRoom.kind, 'direct_coordination');
  assert.equal(direct.managerRoom.title, '直属统筹办公室');
  assert.equal(direct.managerRoom.vacant, false);
  assert.equal(direct.managerRoom.displayName, undefined, 'must not invent a global direct manager');
  assert.deepEqual(direct.managerRoom.links.map(link => link.officeKey), [key(14), key(15)]);
  assert.deepEqual(direct.managerRoom.links.map(link => link.departmentName), ['短视频切片', '社交平台运营']);
  assert.deepEqual(direct.departments.map(dept => dept.name), ['短视频切片', '社交平台运营']);

  const vacantDirectory = { ...directory, directDepartments: [{ id: 'd-empty', name: '待设部门', companyId: null, kind: 'direct', heads: [], head: null }] };
  const vacantFloors = buildCampusFloors(vacantDirectory);
  const vacantDirect = vacantFloors.find(floor => floor.kind === 'direct');
  assert.equal(vacantDirect.managerRoom.vacant, true);
  assert.equal(vacantDirect.managerRoom.links.length, 0);
  assert.match(vacantDirect.managerRoom.note, /空置/);

  const withDirectManager = {
    ...directory,
    overview: { direct: { manager: person('m-direct', '直属负责人（真实指定）', key(40)) } },
  };
  const directManagerFloor = buildCampusFloors(withDirectManager).find(floor => floor.kind === 'direct');
  assert.equal(directManagerFloor.managerRoom.kind, 'direct_manager');
  assert.equal(directManagerFloor.managerRoom.title, '直属负责人办公室');
  assert.equal(directManagerFloor.managerRoom.officeKey, key(40));
  assert.equal(directManagerFloor.managerRoom.displayName, '直属负责人（真实指定）');
});

test('floorForZone maps public sub-zones to 1F, brands to their own floor and direct to its floor', () => {
  const floors = buildCampusFloors(sampleDirectory());
  const layout = {
    floors,
    zones: new Map([
      ['all', { key: 'all', kind: 'all' }],
      ['public', { key: 'public', kind: 'public', floorId: 'floor:public' }],
      ['talent', { key: 'talent', kind: 'talent', floorId: 'floor:public' }],
      ['meeting', { key: 'meeting', kind: 'meeting', floorId: 'floor:public' }],
      ['company:c-circuit', { key: 'company:c-circuit', kind: 'company', floorId: 'floor:brand:c-circuit' }],
      ['department:d-cypress-1', { key: 'department:d-cypress-1', kind: 'department', floorId: 'floor:brand:c-cypress' }],
      ['direct', { key: 'direct', kind: 'direct', floorId: 'floor:direct' }],
      ['department:d-slice', { key: 'department:d-slice', kind: 'department', floorId: 'floor:direct' }],
    ]),
  };
  assert.equal(floorForZone(layout, 'all'), null);
  assert.equal(floorForZone(layout, 'public').code, '1F');
  assert.equal(floorForZone(layout, 'talent').code, '1F');
  assert.equal(floorForZone(layout, 'meeting').code, '1F');
  assert.equal(floorForZone(layout, 'company:c-circuit').code, '2F');
  assert.equal(floorForZone(layout, 'department:d-cypress-1').code, '3F');
  assert.equal(floorForZone(layout, 'direct').code, '6F');
  assert.equal(floorForZone(layout, 'department:d-slice').code, '6F');
  assert.equal(floorForZone(layout, 'company:missing'), null);
});
