// Floor-based campus geometry built from the single loaded organization
// directory via campus-floors.js. No member/role data is invented here.
//
// Every floor is a physically separate slab: the public floor carries the
// talent hall + shared meeting lobby + shared account-station sign, each brand
// company gets its own floor with a manager room and its department rooms, and
// the direct floor carries the coordination/manager room and direct departments.

import { PUBLIC_ZONE, buildCampusFloors } from './campus-floors.js';
import { campusPick, normalizeCampusLang } from './campus-i18n.js';

const ALL_ZONE = 'all';
const DIRECT_ZONE = 'direct';
const TALENT_ZONE = 'talent';
const MEETING_ZONE = 'meeting';

const ROOM_WIDTH = 11.6;
const ROOM_DEPTH = 8.4;
const ROOM_GAP = 2.8;
const STAFF_PER_ROW = 4;
const STAFF_COL_STEP = 2.35;
const STAFF_ROW_STEP = 2.7;
const POOL_COLUMNS = 20;
const POOL_COL_STEP = 2.55;
const POOL_ROW_STEP = 1.95;
const LOBBY_BOUNDS = { x0: -9, x1: 9, z0: -10, z1: 0 };
const MANAGER_WIDTH = 7.6;
const MANAGER_DEPTH = 8.4;
const FLOOR_GAP = 3.2;
const PLATE_PAD = 2.8;
const FLOOR_ROW_GAP = 12;
const FLOOR_COLUMNS = 2;
const PUBLIC_TALENT_GAP = 4;

function sortStaff(a, b) {
  const roleOrder = (a.role === 'manager' ? 0 : 1) - (b.role === 'manager' ? 0 : 1);
  if (roleOrder) return roleOrder;
  return String(a.displayName ?? '').localeCompare(String(b.displayName ?? ''), 'zh-CN')
    || String(a.memberId ?? '').localeCompare(String(b.memberId ?? ''));
}

function floorSignFor(floor, rooms, lang = 'zh-CN') {
  const matter = floor.kind === 'public'
    ? campusPick(lang, '人才市场 / 共享会议区 / 共享账号站', 'Talent Market / Shared Meeting Area / Shared Account Station')
    : floor.subtitle || floor.name;
  return {
    kicker: floor.code,
    title: floor.name,
    subtitle: matter,
    width: Math.min(floor.width * 0.62, 26),
    height: Math.max(1.8, Math.min(2.9, Math.min(floor.width * 0.62, 26) * 0.14)),
    x: floor.x,
    y: 4.35,
    z: floor.z - floor.depth / 2 + 0.35,
  };
}

function roomSignFor(room, floor, lang = 'zh-CN') {
  return {
    kicker: floor.code,
    title: room.name,
    subtitle: room.managerRoom?.vacant
      ? (room.managerRoom.note || campusPick(lang, '未指定', 'Not assigned'))
      : room.managerRoom?.displayName
        ? room.managerRoom.displayName
        : room.managerRoom?.subtitle || '',
    width: room.roomType === 'manager'
      ? Math.min(room.width * 0.94, 7.2)
      : Math.min(room.width * 0.72, 8.4),
    height: room.roomType === 'manager' ? 1.45 : 1.25,
    x: room.x,
    y: room.roomType === 'manager' ? 3.35 : 3.28,
    z: room.z - room.depth / 2 + 0.36,
  };
}

export function buildCampusLayout(directory, { lang = 'zh-CN' } = {}) {
  const locale = normalizeCampusLang(lang);
  const floors = buildCampusFloors(directory, { lang: locale });
  const employees = Array.isArray(directory?.employees) ? directory.employees : [];
  const talentPool = Array.isArray(directory?.talentPool) ? directory.talentPool : [];
  const departments = Array.isArray(directory?.departments) ? directory.departments : [];

  const staffByDepartment = new Map(departments.map(department => [department.id, []]));
  for (const member of employees) {
    const departmentId = member.placementDepartmentId ?? member.departmentId ?? member.effectiveDepartmentId;
    if (staffByDepartment.has(departmentId)) staffByDepartment.get(departmentId).push(member);
  }

  const layoutRooms = [];
  const roomById = new Map();
  const people = [];
  const layoutFloors = [];
  const floorById = new Map();

  // ---- 1F public floor geometry (lobby + talent hall) ----------------------
  const talentWidth = 4 * ROOM_WIDTH + 3 * ROOM_GAP;
  const poolRows = Math.max(1, Math.ceil(talentPool.length / POOL_COLUMNS));
  const talentDepth = Math.max(10.5, poolRows * POOL_ROW_STEP + 4.2);
  const talentZ = PUBLIC_TALENT_GAP + talentDepth / 2;
  const publicMinX = Math.min(LOBBY_BOUNDS.x0, -talentWidth / 2) - PLATE_PAD;
  const publicMaxX = Math.max(LOBBY_BOUNDS.x1, talentWidth / 2) + PLATE_PAD;
  const publicMinZ = Math.min(LOBBY_BOUNDS.z0, talentZ - talentDepth / 2) - PLATE_PAD;
  const publicMaxZ = Math.max(LOBBY_BOUNDS.z1, talentZ + talentDepth / 2) + PLATE_PAD;
  const publicModel = floors.find(floor => floor.kind === 'public');
  const publicFloor = {
    ...publicModel,
    x: (publicMinX + publicMaxX) / 2,
    z: (publicMinZ + publicMaxZ) / 2,
    width: publicMaxX - publicMinX,
    depth: publicMaxZ - publicMinZ,
    roomIds: [TALENT_ZONE],
    departmentRoomIds: [],
    managerRoomId: null,
    talentRoomId: TALENT_ZONE,
    hasLobby: true,
  };
  publicFloor.sign = floorSignFor(publicFloor, [], locale);
  layoutFloors.push(publicFloor);
  floorById.set(publicFloor.id, publicFloor);

  const talentRoom = {
    id: TALENT_ZONE,
    name: campusPick(locale, '人才市场', 'Talent Market'),
    kind: 'talent',
    roomType: 'talent',
    floorId: publicFloor.id,
    floorCode: publicFloor.code,
    floorName: publicFloor.name,
    floorLevel: publicFloor.level,
    zoneKey: TALENT_ZONE,
    x: 0,
    z: talentZ,
    width: talentWidth,
    depth: talentDepth,
    count: talentPool.length,
  };
  talentRoom.sign = {
    kicker: publicFloor.code,
    title: campusPick(locale, '人才市场', 'Talent Market'),
    subtitle: campusPick(locale, `${talentPool.length} 位待聘（非在岗）`, `${talentPool.length} open candidates (not staffed)`),
    width: Math.min(talentWidth * 0.56, 18),
    height: 1.35,
    x: talentRoom.x,
    y: 3.35,
    z: talentRoom.z - talentRoom.depth / 2 + 0.36,
  };
  layoutRooms.push(talentRoom);
  roomById.set(talentRoom.id, talentRoom);

  talentPool.forEach((member, index) => {
    const col = index % POOL_COLUMNS;
    const row = Math.floor(index / POOL_COLUMNS);
    const poolStartZ = talentRoom.z - ((poolRows - 1) * POOL_ROW_STEP) / 2 + .35;
    const x = talentRoom.x + (col - (POOL_COLUMNS - 1) / 2) * POOL_COL_STEP;
    const z = poolStartZ + row * POOL_ROW_STEP;
    people.push({
      ...member,
      id: member.memberId ?? member.id,
      name: member.displayName ?? member.name,
      roomId: TALENT_ZONE,
      zoneKey: TALENT_ZONE,
      floorId: publicFloor.id,
      floorCode: publicFloor.code,
      floorLevel: publicFloor.level,
      floorZoneKey: PUBLIC_ZONE,
      kind: 'talent',
      inTalentPool: true,
      pool: true,
      placement: 'talent',
      placementDepartmentId: null,
      departmentZoneKey: null,
      companyZoneKey: null,
      role: member.role ?? 'employee',
      status: member.status ?? 'offline',
      x,
      z,
      avatarX: x,
      avatarZ: z,
    });
  });

  // ---- Plan each brand/direct floor locally ---------------------------------
  const privateFloors = floors.filter(floor => floor.kind !== 'public');
  const plans = privateFloors.map(floor => {
    const floorDepartments = floor.departments || [];
    const departmentPlans = floorDepartments.map(department => {
      const staff = (staffByDepartment.get(department.id) || []).slice().sort(sortStaff);
      const rows = Math.max(1, Math.ceil(staff.length / STAFF_PER_ROW));
      const depth = Math.max(ROOM_DEPTH, rows * STAFF_ROW_STEP + 3.4);
      return { department, staff, depth };
    });
    const maxDepth = Math.max(MANAGER_DEPTH, ...departmentPlans.map(item => item.depth));
    const itemWidths = [MANAGER_WIDTH, ...departmentPlans.map(() => ROOM_WIDTH)];
    const contentWidth = itemWidths.reduce((sum, width) => sum + width, 0) + FLOOR_GAP * (itemWidths.length - 1);
    const width = contentWidth + PLATE_PAD * 2;
    const depth = maxDepth + PLATE_PAD * 2;
    return { floor, departmentPlans, maxDepth, contentWidth, width, depth };
  });

  // Row placement: public floor on top; brand/direct floors below in rows of 2.
  let currentZ = publicFloor.z + publicFloor.depth / 2 + FLOOR_ROW_GAP;
  for (let start = 0; start < plans.length; start += FLOOR_COLUMNS) {
    const row = plans.slice(start, start + FLOOR_COLUMNS);
    const rowDepth = Math.max(...row.map(plan => plan.depth));
    const rowWidth = row.reduce((sum, plan) => sum + plan.width, 0) + FLOOR_ROW_GAP * (row.length - 1);
    let cursorX = -rowWidth / 2;
    for (const plan of row) {
      plan.floor.x = cursorX + plan.width / 2;
      plan.floor.z = currentZ + rowDepth / 2;
      plan.floor.width = plan.width;
      plan.floor.depth = plan.depth;
      cursorX += plan.width + FLOOR_ROW_GAP;
    }
    currentZ += rowDepth + FLOOR_ROW_GAP;
  }

  // ---- Instantiate rooms + people for each brand/direct floor --------------
  for (const plan of plans) {
    const { floor, departmentPlans, contentWidth } = plan;
    const layoutFloor = {
      ...floor,
      x: floor.x,
      z: floor.z,
      width: plan.width,
      depth: plan.depth,
      roomIds: [],
      departmentRoomIds: [],
      managerRoomId: null,
      hasLobby: false,
    };
    layoutFloors.push(layoutFloor);
    floorById.set(layoutFloor.id, layoutFloor);

    let cursorX = floor.x - contentWidth / 2;
    const managerX = cursorX + MANAGER_WIDTH / 2;
    const managerRoomId = `manager:${floor.id}`;
    const managerRoom = {
      id: managerRoomId,
      name: floor.managerRoom?.title || campusPick(locale, '管理室', 'Manager Office'),
      kind: 'manager',
      roomType: 'manager',
      floorId: layoutFloor.id,
      floorCode: layoutFloor.code,
      floorName: layoutFloor.name,
      floorLevel: layoutFloor.level,
      companyId: floor.companyId ?? null,
      companyName: floor.companyName ?? null,
      zoneKey: floor.zoneKey,
      managerRoom: floor.managerRoom,
      x: managerX,
      z: floor.z,
      width: MANAGER_WIDTH,
      depth: MANAGER_DEPTH,
      carpetIndex: 5,
    };
    managerRoom.sign = roomSignFor(managerRoom, layoutFloor, locale);
    layoutFloor.managerRoomId = managerRoomId;
    layoutFloor.roomIds.push(managerRoomId);
    layoutRooms.push(managerRoom);
    roomById.set(managerRoomId, managerRoom);
    cursorX += MANAGER_WIDTH + FLOOR_GAP;

    departmentPlans.forEach((item, index) => {
      const { department, staff, depth } = item;
      const x = cursorX + ROOM_WIDTH / 2;
      const room = {
        id: String(department.id),
        name: String(department.name ?? campusPick(locale, '未命名部门', 'Unnamed Department')),
        kind: department.companyId ? 'brand' : 'direct',
        roomType: 'department',
        floorId: layoutFloor.id,
        floorCode: layoutFloor.code,
        floorName: layoutFloor.name,
        floorLevel: layoutFloor.level,
        companyId: department.companyId ?? null,
        companyName: department.companyName,
        departmentId: department.id,
        x,
        z: floor.z,
        width: ROOM_WIDTH,
        depth,
        carpetIndex: index % 6,
      };
      room.sign = roomSignFor(room, layoutFloor, locale);
      layoutFloor.departmentRoomIds.push(room.id);
      layoutFloor.roomIds.push(room.id);
      layoutRooms.push(room);
      roomById.set(room.id, room);
      cursorX += ROOM_WIDTH + FLOOR_GAP;

      staff.forEach((member, staffIndex) => {
        const col = staffIndex % STAFF_PER_ROW;
        const staffRow = Math.floor(staffIndex / STAFF_PER_ROW);
        const px = room.x + (col - (STAFF_PER_ROW - 1) / 2) * STAFF_COL_STEP;
        const pz = room.z - room.depth / 2 + 2.55 + staffRow * STAFF_ROW_STEP;
        people.push({
          ...member,
          id: member.memberId ?? member.id,
          name: member.displayName ?? member.name,
          roomId: room.id,
          zoneKey: `department:${room.id}`,
          floorId: layoutFloor.id,
          floorCode: layoutFloor.code,
          floorLevel: layoutFloor.level,
          floorZoneKey: layoutFloor.zoneKey,
          kind: 'employee',
          inTalentPool: false,
          pool: false,
          placement: 'employee',
          placementDepartmentId: room.id,
          departmentZoneKey: `department:${room.id}`,
          companyZoneKey: department.companyId ? `company:${department.companyId}` : DIRECT_ZONE,
          role: member.role ?? 'employee',
          status: member.status ?? 'offline',
          x: px,
          z: pz,
          avatarX: px + .5,
          avatarZ: pz + .9,
        });
      });
    });
    layoutFloor.sign = floorSignFor(layoutFloor, [], locale);
  }

  // ---- Zones ---------------------------------------------------------------
  const zones = new Map();
  const allIds = people.map(person => person.id);
  zones.set(ALL_ZONE, {
    key: ALL_ZONE,
    kind: 'all',
    name: campusPick(locale, '全部员工总景', 'All Staff Overview'),
    roomIds: layoutRooms.map(room => room.id),
    memberIds: allIds,
  });
  zones.set(PUBLIC_ZONE, {
    key: PUBLIC_ZONE,
    kind: 'public',
    name: campusPick(locale, '公共层', 'Public Floor'),
    floorId: publicFloor.id,
    floorCode: publicFloor.code,
    roomIds: [TALENT_ZONE],
    memberIds: [],
  });
  for (const floor of layoutFloors.filter(item => item.kind === 'brand')) {
    const key = `company:${floor.companyId}`;
    zones.set(key, {
      key,
      kind: 'company',
      name: floor.name,
      companyId: floor.companyId,
      floorId: floor.id,
      floorCode: floor.code,
      roomIds: [floor.managerRoomId, ...floor.departmentRoomIds].filter(Boolean),
      memberIds: people.filter(person => !person.inTalentPool && (
        person.companyZoneKey === key || person.companyId === floor.companyId
      )).map(person => person.id),
    });
  }
  for (const floor of layoutFloors.filter(item => item.kind !== 'public')) {
    for (const department of floor.departments || []) {
      const key = `department:${department.id}`;
      zones.set(key, {
        key,
        kind: 'department',
        name: department.name,
        companyName: department.companyId ? floor.companyName : campusPick(locale, '集团直属', 'Group Direct'),
        companyId: department.companyId ?? null,
        floorId: floor.id,
        floorCode: floor.code,
        roomIds: [String(department.id)],
        memberIds: people.filter(person => person.roomId === String(department.id)).map(person => person.id),
      });
    }
  }
  const directDepartments = layoutFloors
    .filter(floor => floor.kind === 'direct')
    .flatMap(floor => floor.departments || []);
  const directFloor = layoutFloors.find(floor => floor.kind === 'direct');
  zones.set(DIRECT_ZONE, {
    key: DIRECT_ZONE,
    kind: 'direct',
    name: campusPick(locale, '集团直属', 'Group Direct'),
    floorId: directFloor?.id || 'floor:direct',
    floorCode: directFloor?.code || '',
    roomIds: directFloor ? directFloor.roomIds : [],
    memberIds: people.filter(person => !person.inTalentPool && (person.companyZoneKey === DIRECT_ZONE || person.floorZoneKey === DIRECT_ZONE)).map(person => person.id),
  });
  zones.set(TALENT_ZONE, {
    key: TALENT_ZONE,
    kind: 'talent',
    name: campusPick(locale, '人才市场', 'Talent Market'),
    floorId: publicFloor.id,
    floorCode: publicFloor.code,
    roomIds: [TALENT_ZONE],
    memberIds: talentPool.map(person => person.memberId ?? person.id),
  });
  zones.set(MEETING_ZONE, {
    key: MEETING_ZONE,
    kind: 'meeting',
    name: campusPick(locale, '共享会议区', 'Shared Meeting Area'),
    floorId: publicFloor.id,
    floorCode: publicFloor.code,
    roomIds: [],
    memberIds: [],
  });

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const floor of layoutFloors) {
    minX = Math.min(minX, floor.x - floor.width / 2);
    maxX = Math.max(maxX, floor.x + floor.width / 2);
    minZ = Math.min(minZ, floor.z - floor.depth / 2);
    maxZ = Math.max(maxZ, floor.z + floor.depth / 2);
  }
  const center = [(minX + maxX) / 2, 0, (minZ + maxZ) / 2];
  return {
    rooms: layoutRooms,
    roomById,
    people,
    zones,
    floors: layoutFloors,
    floorById,
    includeLobby: true,
    autoFill: false,
    center,
    bounds: { minX, maxX, minZ, maxZ },
    extent: Math.max(22, maxX - minX, maxZ - minZ),
    directDepartments,
  };
}
