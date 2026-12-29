/**
 * Regression contract for the stacked office tower and realistic actors.
 *
 * Run directly: node campus/frontend/test/campus-tower.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCampusLayout } from '../campus-floor-layout.js';
import {
  TOWER_FLOOR_HEIGHT,
  cameraMatrix,
  fitCameraDistance,
  project,
  towerFloorBases,
  towerShellBounds,
} from '../../../public/office-geometry.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const frontendDir = path.join(projectRoot, 'campus/frontend');

function key(index) {
  return `muse_${String(index).padStart(24, '0')}`;
}

function member(index, departmentId, companyId, role = 'employee') {
  return {
    memberId: `member-${index}`,
    officeKey: key(index),
    displayName: `演示成员 ${index}`,
    providerId: 'muse',
    role,
    status: 'ready',
    available: true,
    inTalentPool: false,
    departmentId,
    effectiveDepartmentId: departmentId,
    companyId,
    companyName: companyId ? '演示公司' : '集团直属',
    isCompanyManager: role === 'manager',
    isDepartmentHead: false,
  };
}

function fixture() {
  const manager = member(1, 'd1', 'c1', 'manager');
  const employees = [
    manager,
    member(2, 'd1', 'c1'),
    member(3, 'd1', 'c1'),
    member(4, 'd2', 'c1'),
    member(5, 'd2', 'c1'),
    member(6, 'd3', null),
    member(7, 'd3', null),
  ];
  const pool = [8, 9, 10].map(index => ({
    ...member(index, null, null),
    inTalentPool: true,
    status: 'offline',
    available: false,
    departmentId: null,
    effectiveDepartmentId: null,
    companyId: null,
    companyName: null,
  }));
  const departments = [
    { id: 'd1', name: '内容运营部', companyId: 'c1', companyName: '演示公司' },
    { id: 'd2', name: '品牌运营部', companyId: 'c1', companyName: '演示公司' },
  ];
  const directDepartments = [{ id: 'd3', name: '集团直属运营', companyId: null, companyName: '集团直属' }];
  return {
    source: { dataKind: 'demo', demo: true },
    totals: { members: 10, employees: 7, talentPool: 3, companies: 1, departments: 3 },
    companies: [{
      id: 'c1',
      name: '演示公司',
      manager: {
        memberId: manager.memberId, officeKey: manager.officeKey, displayName: manager.displayName,
        providerId: 'muse', officeRoute: `/office/${manager.officeKey}`,
      },
      departments,
    }],
    departments,
    directDepartments,
    employees,
    talentPool: pool,
    overview: { direct: { manager: null } },
  };
}

test('all floors share one vertical axis and receive deterministic stack heights', () => {
  const layout = buildCampusLayout(fixture());
  assert.equal(layout.floors.length, 3);
  assert.equal(new Set(layout.floors.map(floor => `${floor.x},${floor.z}`)).size, 1,
    'every floor must be centered on the same tower footprint');
  const bases = towerFloorBases(layout.floors);
  assert.deepEqual([...bases.values()], [0, TOWER_FLOOR_HEIGHT, TOWER_FLOOR_HEIGHT * 2]);
  assert.deepEqual([...bases.keys()], layout.floors.map(floor => floor.id));
  for (const floor of layout.floors) {
    assert.ok(floor.sign.z > floor.z + floor.depth / 2, `${floor.code} plaque should be in front of the facade`);
    assert.ok(floor.sign.y + floor.sign.height / 2 < TOWER_FLOOR_HEIGHT, `${floor.code} plaque should stay on its own floor`);
  }
  for (const person of layout.people) {
    assert.ok(bases.has(person.floorId), `${person.id} must sit on a visible floor`);
  }
});

test('fitted camera distance grows for a stacked tower instead of framing only the ground footprint', () => {
  const layout = buildCampusLayout(fixture());
  const camera = { target: [0, 0, 0], yaw: .42, pitch: .34, distance: 100 };
  const tallTower = Array.from({ length: 12 }, (_, index) => ({
    ...layout.floors[index % layout.floors.length],
    id: `tower-floor-${index}`,
    level: index + 1,
  }));
  const stacked = fitCameraDistance(
    { rooms: layout.rooms, floors: tallTower, includeLobby: true },
    camera, 900, 700, .86,
  );
  const single = fitCameraDistance(
    { rooms: layout.rooms, floors: [layout.floors[0]], includeLobby: true },
    camera, 900, 700, .86,
  );
  assert.ok(Number.isFinite(stacked) && Number.isFinite(single));
  assert.ok(stacked > single * 1.05, `stacked=${stacked} should exceed single=${single}`);
});

test('tower framing keeps the roof sign and the full elevator shaft inside the viewport', () => {
  const layout = buildCampusLayout(fixture());
  const shell = towerShellBounds(layout.floors);
  assert.ok(shell);
  const width = 820;
  const height = 660;
  const camera = { target: [-.85, (shell.roofY + 1.6) / 2, 0], yaw: .42, pitch: .34, distance: 100 };
  camera.distance = fitCameraDistance(layout, camera, width, height);
  const matrix = cameraMatrix(camera, width, height);
  for (const point of [
    [shell.minX - 3.7, .1, shell.minZ + 1.65],
    [shell.minX - 3.7, shell.roofY + .8, shell.minZ + 1.65],
    [shell.maxX, shell.roofY + 2, shell.maxZ],
  ]) {
    const position = project(matrix, point, width, height);
    assert.ok(position && position.x > 0 && position.x < width && position.y > 0 && position.y < height);
  }
});

test('tower uses the office avatars and private rooms share one animated actor', () => {
  const scene = fs.readFileSync(path.join(projectRoot, 'public/office-scene.js'), 'utf8');
  assert.match(scene, /buildTowerShell/);
  assert.match(scene, /buildSite/);
  assert.match(scene, /glass-elevator/);
  assert.match(scene, /const canWander = false/);
  assert.match(scene, /sit_table_idle/);
  assert.match(scene, /avatarCount/);
  const controller = fs.readFileSync(path.join(frontendDir, 'campus-overview.js'), 'utf8');
  assert.match(controller, /TOWER_FLOOR_HEIGHT/);
  assert.match(controller, /towerFloorBases/);
  assert.match(controller, /floorBaseY/);
  assert.match(controller, /const AVATAR_BUDGET = 40/);
  const muse = fs.readFileSync(path.join(frontendDir, 'src/muse.js'), 'utf8');
  assert.match(muse, /rig\.add\(book\)/);
  assert.doesNotMatch(muse, /loadAvatar|sit_table_idle/);
  const furniture = fs.readFileSync(path.join(frontendDir, 'src/furniture.js'), 'utf8');
  assert.match(furniture, /BASE\.sofa\.seatY - \.09/);
});
