/**
 * Per-member 3D office room layouts.
 *
 * The classic layout is the original Muse studio. Three more layouts move
 * whole furniture zones (bed, desk, lounge, record corner, storage, lamp,
 * plants, pendant, signature decor) around the room. The window/curtain wall
 * can also mirror to the left side. The same layout object drives:
 *   - furniture pivot groups (room.js / furniture.js / office-decor.js)
 *   - Muse seat spots, obstacles and the navigation graph (muse.js)
 *   - room lighting, rug, window and wall-art placement (room.js)
 *
 * Pure data + math, no Three.js, so it can be tested in Node.
 */

/* Optional shared UI preferences: pure-Node callers keep the Chinese labels. */
function uiT(zh, en) {
  try {
    return typeof window !== 'undefined' && window.CampusUi && window.CampusUi.isEnglish ? en : zh;
  } catch {
    return zh;
  }
}

export const BASE_LAYOUT = {
  room: { x0: -5.05, x1: 5.05, z0: -4.05, z1: 4.05, wallH: 5.25, wallT: 0.28 },
  window: { x0: 0.75, x1: 4.55, y0: 0.22, y1: 4.55, centerX: 2.65, centerY: 2.385 },
  curtain: {
    rodY: 4.72,
    z: -3.66,
    width: 1.86,
    height: 4.46,
    bottom: 0.16,
    closedLeft: 1.72,
    closedRight: 3.58,
    openLeft: 0.58,
    openRight: 4.72,
    openScale: 0.34,
  },
  desk: { x: 2.55, z: -3.05, topY: 1.19 },
  chair: { x: 2.05, z: -1.95, seatY: 0.64 },
  sofa: { x: -4.25, z: 2.0, seatY: 0.69 },
  bed: { x: -3.38, z: -2.33, topY: 0.95, sleepZ: -1.98, sleepY: 1.2 },
  pouf: { x: 2.8, z: 2.95, seatY: 0.34 },
  turntable: { x: 4.0, z: 2.55, rot: -0.6 },
  floorLamp: { x: -4.45, z: 0.12 },
  coffeeTable: { x: -2.15, z: 2.0 },
  rug: { x: -2.35, z: 1.95, w: 4.2, d: 3.7 },
  nightstand: { x: -1.55, z: -3.45, topY: 0.9 },
  bookshelf: { x: -0.25, z: -3.45 },
  plant: { x: 4.55, z: 0.3 },
  plant2: { x: 0.45, z: 3.58 },
  pendant: { x: -1.95, z: 1.65 },
  decor: { x: 1.05, z: 1.15, wallZ: -0.45 },
  // Character destinations (x, z, yaw) — yaw 0 faces +Z, +π/2 faces +X.
  spots: {
    desk: { x: 2.05, z: -2.02, yaw: Math.PI, seatY: 0.22, kind: 'seat' },
    sofa: { x: -4.03, z: 2.0, yaw: Math.PI / 2, seatY: 0.25, kind: 'seat' },
    pouf: { x: 2.8, z: 2.95, yaw: 1.9, seatY: -0.06, kind: 'seat' },
    bed: { x: -3.38, z: -1.98, yaw: Math.PI, seatY: 1.2, kind: 'bed' },
    window: { x: 0.95, z: -2.5, yaw: Math.PI, kind: 'stand' },
    celebrate: { x: -0.65, z: 1.65, yaw: 0.5, kind: 'stand' },
    center: { x: -0.45, z: 0.35, yaw: 0.3, kind: 'stand' },
  },
};

const BED_ANCHOR = [BASE_LAYOUT.bed.x, BASE_LAYOUT.bed.z];
const DESK_ANCHOR = [BASE_LAYOUT.desk.x, BASE_LAYOUT.desk.z];
const LOUNGE_ANCHOR = [BASE_LAYOUT.sofa.x, BASE_LAYOUT.sofa.z];
const MUSIC_ANCHOR = [BASE_LAYOUT.turntable.x, BASE_LAYOUT.turntable.z];
const NIGHTSTAND_ANCHOR = [BASE_LAYOUT.nightstand.x, BASE_LAYOUT.nightstand.z];
const BOOKSHELF_ANCHOR = [BASE_LAYOUT.bookshelf.x, BASE_LAYOUT.bookshelf.z];
const LAMP_ANCHOR = [BASE_LAYOUT.floorLamp.x, BASE_LAYOUT.floorLamp.z];
const PLANT_ANCHOR = [BASE_LAYOUT.plant.x, BASE_LAYOUT.plant.z];
const PLANT2_ANCHOR = [BASE_LAYOUT.plant2.x, BASE_LAYOUT.plant2.z];

const MUSIC_LEFT_ROT = Math.PI / 2 + 0.6; // record cabinet faces +X against the left wall

export const LAYOUT_PRESETS = Object.freeze({
  classic: Object.freeze({
    key: 'classic',
    label: uiT('经典布局', 'Classic Layout'),
    windowMirror: false,
    bed: { x: -3.38, z: -2.33, rot: 0 },
    desk: { x: 2.55, z: -3.05, rot: 0 },
    lounge: { x: -4.25, z: 2.0, rot: 0 },
    music: { x: 4.0, z: 2.55, rot: 0 },
    pouf: { x: 2.8, z: 2.95, yaw: 1.9, approach: { x: 2.1, z: 2.2 } },
    nightstand: { x: -1.55, z: -3.45 },
    bookshelf: { x: -0.25, z: -3.45 },
    floorLamp: { x: -4.45, z: 0.12 },
    plant: { x: 4.55, z: 0.3 },
    plant2: { x: 0.45, z: 3.58 },
    pendant: { x: -1.95, z: 1.65 },
    decor: { x: 1.05, z: 1.15, wallZ: -0.45 },
  }),
  mirror: Object.freeze({
    key: 'mirror',
    label: uiT('镜像布局', 'Mirrored Layout'),
    windowMirror: true,
    bed: { x: 3.38, z: -2.33, rot: 0 },
    desk: { x: -2.55, z: -3.05, rot: 0 },
    lounge: { x: 4.25, z: 2.0, rot: Math.PI },
    music: { x: -4.0, z: 2.55, rot: MUSIC_LEFT_ROT },
    pouf: { x: -2.75, z: 2.55, yaw: 1.9, approach: { x: -2.1, z: 2.0 } },
    nightstand: { x: 1.6, z: -3.45 },
    bookshelf: { x: 0.05, z: -3.45 },
    floorLamp: { x: 4.45, z: 0.12 },
    plant: { x: -4.55, z: 0.3 },
    plant2: { x: -0.45, z: 3.58 },
    pendant: { x: 1.95, z: 1.65 },
    decor: { x: 0.55, z: 1.15, wallZ: -0.45 },
  }),
  'lounge-swap': Object.freeze({
    key: 'lounge-swap',
    label: uiT('会客靠窗', 'Lounge by the Window'),
    windowMirror: false,
    bed: { x: -3.38, z: -2.33, rot: 0 },
    desk: { x: 2.55, z: -3.05, rot: 0 },
    lounge: { x: 4.25, z: 2.0, rot: Math.PI },
    music: { x: -4.0, z: 2.55, rot: MUSIC_LEFT_ROT },
    pouf: { x: -2.75, z: 2.55, yaw: 1.9, approach: { x: -2.1, z: 2.0 } },
    nightstand: { x: -1.55, z: -3.45 },
    bookshelf: { x: -0.25, z: -3.45 },
    floorLamp: { x: 4.45, z: 0.12 },
    plant: { x: -4.55, z: 0.3 },
    plant2: { x: -0.45, z: 3.58 },
    pendant: { x: 1.95, z: 1.65 },
    decor: { x: 0.3, z: 1.2, wallZ: -0.45 },
  }),
  'back-swap': Object.freeze({
    key: 'back-swap',
    label: uiT('工作靠窗', 'Desk by the Window'),
    windowMirror: false,
    bed: { x: 3.38, z: -2.33, rot: 0 },
    desk: { x: -2.55, z: -3.05, rot: 0 },
    lounge: { x: -4.25, z: 2.0, rot: 0 },
    music: { x: 4.0, z: 2.55, rot: 0 },
    pouf: { x: 2.8, z: 2.95, yaw: 1.9, approach: { x: 2.1, z: 2.2 } },
    nightstand: { x: 1.6, z: -3.45 },
    bookshelf: { x: 0.05, z: -3.45 },
    floorLamp: { x: -4.45, z: 0.12 },
    plant: { x: 4.55, z: 0.3 },
    plant2: { x: 0.45, z: 3.58 },
    pendant: { x: -1.95, z: 1.65 },
    decor: { x: 1.05, z: 1.15, wallZ: -0.45 },
  }),
});

export const OFFICE_LAYOUT_KEYS = Object.freeze(Object.keys(LAYOUT_PRESETS));

function rotXZ(x, z, rot) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return [x * c + z * s, -x * s + z * c];
}

function placePoint(point, anchor, placement) {
  const [rx, rz] = rotXZ(point[0] - anchor[0], point[1] - anchor[1], placement.rot || 0);
  const round = (v) => Math.round(v * 1e4) / 1e4;
  return [round(placement.x + rx), round(placement.z + rz)];
}

function mirrorWindow(win) {
  return {
    ...win,
    x0: -win.x1,
    x1: -win.x0,
    centerX: -win.centerX,
    mirror: true,
  };
}

function mirrorCurtain(c) {
  return {
    ...c,
    closedLeft: -c.closedRight,
    closedRight: -c.closedLeft,
    openLeft: -c.openRight,
    openRight: -c.openLeft,
  };
}

/* Base Muse spots (character anchors) and their approach nodes. */
const BASE_MUSE_SPOTS = {
  desk: { x: 2.1, z: -2.18, yaw: Math.PI, seatY: 0.22, kind: 'seat', approach: 'deskApproach', approachYaw: Math.PI },
  sofa: { x: -4.03, z: 2.0, yaw: Math.PI / 2, seatY: 0.25, kind: 'seat', approach: 'sofaApproach', approachYaw: Math.PI / 2 },
  pouf: { x: 2.8, z: 2.95, yaw: 1.9, seatY: -0.06, kind: 'seat', approach: 'poufApproach', approachYaw: 1.9 },
  bed: { x: -3.38, z: -1.98, yaw: 0, seatY: 1.2, kind: 'bed', approach: 'bedApproach', approachYaw: Math.PI },
  window: { x: 0.95, z: -2.5, yaw: Math.PI, kind: 'stand', node: 'window' },
  celebrate: { x: -0.65, z: 1.65, yaw: 0.5, kind: 'stand', node: 'celebrate' },
  center: { x: -0.45, z: 0.35, yaw: 0.3, kind: 'stand', node: 'center' },
  corridor: { x: -0.3, z: -0.3, yaw: 0.6, kind: 'stand', node: 'corridor' },
};

const BASE_APPROACHES = {
  deskApproach: [2.05, -1.05],
  sofaApproach: [-3.35, 2.0],
  poufApproach: [2.1, 2.2],
  bedApproach: [-2.0, -0.35],
};

/* Obstacle descriptors in base coordinates, relative to their zone anchor. */
const ZONE_OBSTACLES = [
  { zone: 'bed', anchor: BED_ANCHOR, type: 'box', center: [-3.44, -2.31], half: [1.34, 1.69] },
  { zone: 'desk', anchor: DESK_ANCHOR, type: 'box', center: [2.55, -3.21], half: [1.27, 0.79] },
  { zone: 'desk', anchor: DESK_ANCHOR, type: 'box', center: [2.085, -1.97], half: [0.535, 0.55] },
  { zone: 'lounge', anchor: LOUNGE_ANCHOR, type: 'box', center: [-4.275, 2.0], half: [0.725, 1.85] },
  { zone: 'lounge', anchor: LOUNGE_ANCHOR, type: 'circle', center: [-2.15, 2.0], r: 1.0 },
  { zone: 'music', anchor: MUSIC_ANCHOR, type: 'box', center: [4.025, 2.55], half: [0.975, 0.9] },
  { zone: 'music', anchor: MUSIC_ANCHOR, type: 'circle', center: [2.8, 2.95], r: 0.74 },
  { zone: 'nightstand', anchor: NIGHTSTAND_ANCHOR, type: 'box', center: [-1.585, -3.5], half: [0.535, 0.5] },
  { zone: 'bookshelf', anchor: BOOKSHELF_ANCHOR, type: 'box', center: [-0.25, -3.44], half: [0.97, 0.56] },
  { zone: 'lamp', anchor: LAMP_ANCHOR, type: 'circle', center: [-4.45, 0.12], r: 0.45 },
  { zone: 'plant', anchor: PLANT_ANCHOR, type: 'circle', center: [4.55, 0.3], r: 0.62 },
  { zone: 'plant2', anchor: PLANT2_ANCHOR, type: 'circle', center: [0.45, 3.62], r: 0.52 },
];

function placementForZone(zone, preset) {
  switch (zone) {
    case 'bed': return preset.bed;
    case 'desk': return preset.desk;
    case 'lounge': return preset.lounge;
    case 'music': return preset.music;
    case 'nightstand': return { ...preset.nightstand, rot: 0 };
    case 'bookshelf': return { ...preset.bookshelf, rot: 0 };
    case 'lamp': return { ...preset.floorLamp, rot: 0 };
    case 'plant': return { ...preset.plant, rot: 0 };
    case 'plant2': return { ...preset.plant2, rot: 0 };
    default: return { x: 0, z: 0, rot: 0 };
  }
}

function buildObstacles(preset) {
  const obstacles = [];
  for (const o of ZONE_OBSTACLES) {
    const placement = placementForZone(o.zone, preset);
    const [x, z] = placePoint(o.center, o.anchor, placement);
    if (o.type === 'box') {
      obstacles.push({ type: 'box', x, z, hx: o.half[0], hz: o.half[1], rot: placement.rot || 0 });
    } else {
      obstacles.push({ type: 'circle', x, z, r: o.r });
    }
  }
  obstacles.push({ type: 'circle', x: preset.decor.x, z: preset.decor.z, r: 0.72 });
  return obstacles;
}

function buildSpots(preset) {
  const deskSpot = BASE_MUSE_SPOTS.desk;
  const [dx, dz] = placePoint([deskSpot.x, deskSpot.z], DESK_ANCHOR, preset.desk);
  const deskApproach = placePoint(BASE_APPROACHES.deskApproach, DESK_ANCHOR, preset.desk);

  const sofaSpot = BASE_MUSE_SPOTS.sofa;
  const [sx, sz] = placePoint([sofaSpot.x, sofaSpot.z], LOUNGE_ANCHOR, preset.lounge);
  const sofaApproach = placePoint(BASE_APPROACHES.sofaApproach, LOUNGE_ANCHOR, preset.lounge);

  const bedSpot = BASE_MUSE_SPOTS.bed;
  const [bx, bz] = placePoint([bedSpot.x, bedSpot.z], BED_ANCHOR, preset.bed);
  const bedApproach = placePoint(BASE_APPROACHES.bedApproach, BED_ANCHOR, preset.bed);

  const poufSpot = BASE_MUSE_SPOTS.pouf;
  const musicPlacement = preset.music;
  const [px, pz] = placePoint([poufSpot.x, poufSpot.z], MUSIC_ANCHOR, musicPlacement);
  const poufX = preset.pouf ? preset.pouf.x : px;
  const poufZ = preset.pouf ? preset.pouf.z : pz;
  const poufApproach = preset.pouf && preset.pouf.approach
    ? [preset.pouf.approach.x, preset.pouf.approach.z]
    : placePoint(BASE_APPROACHES.poufApproach, MUSIC_ANCHOR, musicPlacement);

  const windowX = preset.windowMirror ? -BASE_MUSE_SPOTS.window.x : BASE_MUSE_SPOTS.window.x;
  const spots = {
    desk: {
      x: dx, z: dz, yaw: deskSpot.yaw + (preset.desk.rot || 0), seatY: deskSpot.seatY,
      kind: 'seat', approach: 'deskApproach', approachYaw: deskSpot.approachYaw + (preset.desk.rot || 0),
    },
    sofa: {
      x: sx, z: sz, yaw: sofaSpot.yaw + (preset.lounge.rot || 0), seatY: sofaSpot.seatY,
      kind: 'seat', approach: 'sofaApproach', approachYaw: sofaSpot.approachYaw + (preset.lounge.rot || 0),
    },
    pouf: {
      x: poufX, z: poufZ, yaw: preset.pouf && Number.isFinite(preset.pouf.yaw) ? preset.pouf.yaw : poufSpot.yaw,
      seatY: poufSpot.seatY, kind: 'seat', approach: 'poufApproach',
      approachYaw: preset.pouf && Number.isFinite(preset.pouf.yaw) ? preset.pouf.yaw : poufSpot.approachYaw,
    },
    bed: {
      x: bx, z: bz, yaw: bedSpot.yaw + (preset.bed.rot || 0), seatY: bedSpot.seatY,
      kind: 'bed', approach: 'bedApproach', approachYaw: bedSpot.approachYaw + (preset.bed.rot || 0),
    },
    window: {
      x: windowX, z: BASE_MUSE_SPOTS.window.z,
      yaw: preset.windowMirror ? -BASE_MUSE_SPOTS.window.yaw : BASE_MUSE_SPOTS.window.yaw,
      kind: 'stand', node: 'window',
    },
    celebrate: { ...BASE_MUSE_SPOTS.celebrate },
    center: { ...BASE_MUSE_SPOTS.center },
    corridor: { ...BASE_MUSE_SPOTS.corridor },
  };
  const approaches = {
    deskApproach,
    sofaApproach,
    poufApproach,
    bedApproach,
  };
  return { spots, approaches };
}

function insideObstacle(x, z, obstacles) {
  for (const o of obstacles) {
    if (o.type === 'circle') {
      const dx = x - o.x;
      const dz = z - o.z;
      if (dx * dx + dz * dz < o.r * o.r) return true;
    } else {
      const dx = x - o.x;
      const dz = z - o.z;
      const c = Math.cos(o.rot || 0);
      const s = Math.sin(o.rot || 0);
      const lx = dx * c - dz * s;
      const lz = dx * s + dz * c;
      if (Math.abs(lx) < o.hx && Math.abs(lz) < o.hz) return true;
    }
  }
  return false;
}

function segmentClear(ax, az, bx, bz, obstacles) {
  const steps = 48;
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    if (insideObstacle(ax + (bx - ax) * t, az + (bz - az) * t, obstacles)) return false;
  }
  return true;
}

/**
 * Build the Muse navigation graph from the resolved layout: a visibility graph
 * over free grid points plus all approach / stand nodes.
 */
function buildNavigation(spots, approaches, obstacles) {
  const nodes = {};
  for (const [key, spot] of Object.entries(spots)) {
    if (spot.kind === 'stand') nodes[spot.node || key] = [spot.x, spot.z];
    else if (spot.approach) {
      const ap = approaches[spot.approach];
      if (ap) nodes[spot.approach] = [ap[0], ap[1]];
    }
  }
  const step = 0.9;
  for (let x = -4.5; x <= 4.51; x += step) {
    for (let z = -3.5; z <= 3.51; z += step) {
      const rx = Math.round(x * 10) / 10;
      const rz = Math.round(z * 10) / 10;
      if (insideObstacle(rx, rz, obstacles)) continue;
      nodes[`g_${rx.toFixed(1)}_${rz.toFixed(1)}`] = [rx, rz];
    }
  }
  // Guarantee required nodes exist even if a layout pushed them slightly into
  // an inflated obstacle: keep them and connect only clear edges.
  const ids = Object.keys(nodes);
  const graph = {};
  for (const id of ids) graph[id] = [];
  for (let i = 0; i < ids.length; i += 1) {
    const a = ids[i];
    const [ax, az] = nodes[a];
    for (let j = i + 1; j < ids.length; j += 1) {
      const b = ids[j];
      const [bx, bz] = nodes[b];
      if (Math.hypot(bx - ax, bz - az) > 9.5) continue;
      if (!segmentClear(ax, az, bx, bz, obstacles)) continue;
      const d = Math.hypot(bx - ax, bz - az);
      graph[a].push([b, d]);
      graph[b].push([a, d]);
    }
  }
  return { nodes, graph };
}

export function resolveOfficeLayout(layoutKey = 'classic') {
  const preset = LAYOUT_PRESETS[layoutKey] || LAYOUT_PRESETS.classic;
  const window = preset.windowMirror ? mirrorWindow(BASE_LAYOUT.window) : { ...BASE_LAYOUT.window, mirror: false };
  const curtain = preset.windowMirror ? mirrorCurtain(BASE_LAYOUT.curtain) : { ...BASE_LAYOUT.curtain };

  const coffeeTablePt = placePoint([BASE_LAYOUT.coffeeTable.x, BASE_LAYOUT.coffeeTable.z], LOUNGE_ANCHOR, preset.lounge);
  const rugPt = placePoint([BASE_LAYOUT.rug.x, BASE_LAYOUT.rug.z], LOUNGE_ANCHOR, preset.lounge);
  const { spots, approaches } = buildSpots(preset);
  const obstacles = buildObstacles(preset);
  const { nodes, graph } = buildNavigation(spots, approaches, obstacles);

  return {
    key: preset.key,
    label: preset.label,
    windowMirror: preset.windowMirror,
    window,
    curtain,
    desk: { ...preset.desk },
    chair: { x: spots.desk.x, z: spots.desk.z, seatY: BASE_LAYOUT.chair.seatY },
    sofa: { ...preset.lounge, seatY: BASE_LAYOUT.sofa.seatY },
    bed: { ...preset.bed, topY: BASE_LAYOUT.bed.topY, sleepZ: spots.bed.z, sleepY: BASE_LAYOUT.bed.sleepY },
    pouf: { ...preset.pouf, seatY: BASE_LAYOUT.pouf.seatY },
    turntable: { ...preset.music },
    floorLamp: { ...preset.floorLamp },
    coffeeTable: { x: coffeeTablePt[0], z: coffeeTablePt[1] },
    rug: { x: rugPt[0], z: rugPt[1], w: BASE_LAYOUT.rug.w, d: BASE_LAYOUT.rug.d, rot: preset.lounge.rot || 0 },
    nightstand: { ...preset.nightstand, topY: BASE_LAYOUT.nightstand.topY },
    bookshelf: { ...preset.bookshelf },
    plant: { ...preset.plant },
    plant2: { ...preset.plant2 },
    pendant: { ...preset.pendant },
    decor: { ...preset.decor },
    spots,
    muse: { spots, approaches, nodes, graph, obstacles },
  };
}
