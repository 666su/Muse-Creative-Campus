/**
 * The micro-Muse: an original procedural chibi character.
 *
 * Ink-black bob with a cream face, two round "muse buns", a little golden
 * star clip and a glowing antenna. Everything is animated procedurally:
 * breathing, blinking, head turns, walking, typing, thinking, reading,
 * listening, sleeping, stretching, waving and confetti.
 */
import {
  THREE,
  PALETTE,
  clamp,
  lerp,
  damp,
  dampAngle,
  wrapAngle,
  easeInOutCubic,
  easeOutCubic,
  softBoxGeometry,
  makeRng,
} from './three-extra.js';
import { mat, addSoft, addSphere, addCyl, addTube, addBox } from './kit.js';
import { makeBlobTexture } from './textures.js';

/* --------------------------------------------------------------------------
   Spots + nav graph
   -------------------------------------------------------------------------- */

const SPOTS = {
  desk: { x: 2.1, z: -2.18, yaw: Math.PI, seatY: 0.22, kind: 'seat', approach: 'deskApproach', approachYaw: Math.PI },
  sofa: { x: -4.03, z: 2.0, yaw: Math.PI / 2, seatY: 0.25, kind: 'seat', approach: 'sofaApproach', approachYaw: Math.PI / 2 },
  pouf: { x: 2.8, z: 2.95, yaw: 1.9, seatY: -0.06, kind: 'seat', approach: 'poufApproach', approachYaw: 1.9 },
  bed: { x: -3.38, z: -1.98, yaw: 0, seatY: 1.2, kind: 'bed', approach: 'bedApproach', approachYaw: Math.PI },
  window: { x: 0.95, z: -2.5, yaw: Math.PI, kind: 'stand', node: 'window' },
  celebrate: { x: -0.65, z: 1.65, yaw: 0.5, kind: 'stand', node: 'celebrate' },
  center: { x: -0.45, z: 0.35, yaw: 0.3, kind: 'stand', node: 'center' },
  corridor: { x: -0.3, z: -0.3, yaw: 0.6, kind: 'stand', node: 'corridor' },
};

const STATE_SPOT = {
  work: 'desk',
  think: 'desk',
  wait: 'window',
  idle: 'sofa',
  sleep: 'bed',
  celebrate: 'celebrate',
  listen: 'pouf',
};

export const MUSE_STATES = Object.keys(STATE_SPOT);

const NODES = {
  center: [-0.45, 0.35],
  corridor: [-0.3, -0.3],
  deskFront: [1.05, -0.35],
  right: [2.35, 0.25],
  rugTop: [0.45, 0.9],
  leftTop: [-1.1, 0.1],
  bedFoot: [-2.7, -0.3],
  sofaApproach: [-3.35, 2.0],
  rugCenter: [-0.9, 1.05],
  rugFrontL: [-1.0, 2.95],
  rugFrontR: [0.85, 2.9],
  poufApproach: [2.1, 2.2],
  cabinetFront: [3.65, 0.95],
  deskApproach: [2.05, -1.05],
  window: [0.95, -2.5],
  bedApproach: [-2.0, -0.35],
  celebrate: [-0.65, 1.65],
};

// Obstacles are already inflated by the Muse's body radius (~0.28 m).
const BOX_OBSTACLES = [
  { x0: -4.78, x1: -2.1, z0: -4.0, z1: -0.62 }, // bed
  { x0: -2.12, x1: -1.05, z0: -4.0, z1: -3.0 }, // nightstand
  { x0: -1.22, x1: 0.72, z0: -4.0, z1: -2.88 }, // bookcase
  { x0: 1.28, x1: 3.82, z0: -4.0, z1: -2.42 }, // desk
  { x0: 1.55, x1: 2.62, z0: -2.52, z1: -1.42 }, // desk chair
  { x0: -5.0, x1: -3.55, z0: 0.15, z1: 3.85 }, // sofa
  { x0: 3.05, x1: 5.0, z0: 1.65, z1: 3.45 }, // record cabinet
];
const CIRCLE_OBSTACLES = [
  { x: -2.15, z: 2.0, r: 1.0 }, // coffee table
  { x: 2.8, z: 2.95, r: 0.74 }, // pouf
  { x: 0.45, z: 3.62, r: 0.52 }, // front plant
  { x: -4.45, z: 0.12, r: 0.45 }, // floor lamp
  { x: 4.55, z: 0.3, r: 0.62 }, // right plant
];

function insideObstacle(x, z) {
  for (const b of BOX_OBSTACLES) {
    if (x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1) return true;
  }
  for (const c of CIRCLE_OBSTACLES) {
    const dx = x - c.x;
    const dz = z - c.z;
    if (dx * dx + dz * dz < c.r * c.r) return true;
  }
  return false;
}

function segmentClear(a, b) {
  const steps = 48;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = lerp(a[0], b[0], t);
    const z = lerp(a[1], b[1], t);
    if (insideObstacle(x, z)) return false;
  }
  return true;
}

const nodeIds = Object.keys(NODES);
const graph = {};
for (const id of nodeIds) graph[id] = [];
for (let i = 0; i < nodeIds.length; i++) {
  for (let j = i + 1; j < nodeIds.length; j++) {
    const a = nodeIds[i];
    const b = nodeIds[j];
    if (segmentClear(NODES[a], NODES[b])) {
      const d = Math.hypot(NODES[a][0] - NODES[b][0], NODES[a][1] - NODES[b][1]);
      graph[a].push([b, d]);
      graph[b].push([a, d]);
    }
  }
}

function findRoute(from, to) {
  if (from === to) return [];
  const dist = {};
  const prev = {};
  const visited = new Set();
  for (const id of nodeIds) dist[id] = Infinity;
  dist[from] = 0;
  while (true) {
    let cur = null;
    let best = Infinity;
    for (const id of nodeIds) {
      if (!visited.has(id) && dist[id] < best) {
        best = dist[id];
        cur = id;
      }
    }
    if (cur === null) break;
    if (cur === to) break;
    visited.add(cur);
    for (const [next, w] of graph[cur] || []) {
      if (dist[cur] + w < dist[next]) {
        dist[next] = dist[cur] + w;
        prev[next] = cur;
      }
    }
  }
  if (dist[to] === Infinity) return null;
  const route = [];
  let cur = to;
  while (cur !== from) {
    route.unshift(cur);
    cur = prev[cur];
  }
  return route;
}

/* --------------------------------------------------------------------------
   Character builder
   -------------------------------------------------------------------------- */

function buildCharacter() {
  const root = new THREE.Group();
  root.name = 'micro-muse';
  const rig = new THREE.Group();
  root.add(rig);

  const ink = mat(0x2b2522, { roughness: 0.7 });
  const inkHair = mat(0x272220, { roughness: 0.52 });
  const cream = mat(0xf6e7d0, { roughness: 0.9 });
  const creamLight = mat(0xfbf2e3, { roughness: 0.9 });
  const eyeMat = mat(0x1b1613, { roughness: 0.18, metalness: 0.05 });
  const highlightMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const blushMat = mat(0xe7a08b, { roughness: 0.95 });
  const darkMouth = mat(0x3c2721, { roughness: 0.6 });
  const goldMat = mat(0xdfa94f, { roughness: 0.4, metalness: 0.25, emissive: 0x6b4a16, emissiveIntensity: 0.25 });
  const accent = mat(PALETTE.rust, { roughness: 0.9 });
  const accentDeep = mat(PALETTE.rustDeep, { roughness: 0.88 });

  // tail (behind body)
  addSphere(rig, 0.1, ink, 0, 0.52, -0.23, { ws: 14, hs: 10 });
  // body
  const body = addSoft(rig, 0.56, 0.56, 0.42, 0.55, ink, 0, 0.71, 0);
  addSoft(rig, 0.32, 0.34, 0.1, 0.65, cream, 0, 0.68, 0.2);
  // scarf
  addCyl(rig, 0.27, 0.3, 0.11, accent, 0, 0.985, 0, { seg: 22 });
  addSoft(rig, 0.13, 0.3, 0.08, 0.5, accent, 0.17, 0.86, 0.2, { rz: -0.2, ry: 0.2 });
  addSoft(rig, 0.09, 0.18, 0.07, 0.5, accentDeep, 0.23, 0.75, 0.19, { rz: -0.28, ry: 0.2 });

  // legs
  const legL = new THREE.Group();
  legL.position.set(-0.13, 0.43, 0);
  const legR = new THREE.Group();
  legR.position.set(0.13, 0.43, 0);
  rig.add(legL, legR);
  for (const leg of [legL, legR]) {
    addSoft(leg, 0.16, 0.32, 0.18, 0.55, ink, 0, -0.16, 0);
    addSoft(leg, 0.2, 0.11, 0.28, 0.6, creamLight, 0, -0.335, 0.06);
  }

  // arms
  const armL = new THREE.Group();
  armL.position.set(-0.33, 0.9, 0);
  const armR = new THREE.Group();
  armR.position.set(0.33, 0.9, 0);
  rig.add(armL, armR);
  for (const arm of [armL, armR]) {
    addSoft(arm, 0.15, 0.34, 0.16, 0.6, ink, 0, -0.17, 0);
    addSphere(arm, 0.095, creamLight, 0, -0.36, 0, { ws: 14, hs: 10 });
  }

  // head
  const head = new THREE.Group();
  head.position.set(0, 1.12, 0);
  rig.add(head);
  addSphere(head, 0.36, cream, 0, 0.14, 0.05, { scale: [1.02, 0.98, 0.94], ws: 26, hs: 20 });
  // hair cap + buns + side locks
  addSphere(head, 0.385, inkHair, 0, 0.19, -0.04, { scale: [1.04, 1.0, 1.0], ws: 26, hs: 20 });
  addSphere(head, 0.155, inkHair, -0.36, 0.36, -0.02, { ws: 16, hs: 12 });
  addSphere(head, 0.155, inkHair, 0.36, 0.36, -0.02, { ws: 16, hs: 12 });
  addCyl(head, 0.098, 0.098, 0.055, accent, -0.288, 0.325, -0.02, { rz: Math.PI / 2, seg: 16, cast: false });
  addCyl(head, 0.098, 0.098, 0.055, accent, 0.288, 0.325, -0.02, { rz: Math.PI / 2, seg: 16, cast: false });
  addSoft(head, 0.14, 0.34, 0.16, 0.62, inkHair, -0.345, 0.08, 0.12, { rz: 0.12 });
  addSoft(head, 0.14, 0.34, 0.16, 0.62, inkHair, 0.345, 0.08, 0.12, { rz: -0.12 });
  // bangs
  addSphere(head, 0.13, inkHair, -0.16, 0.37, 0.3, { scale: [1.15, 0.62, 0.62], ws: 14, hs: 10 });
  addSphere(head, 0.13, inkHair, 0.0, 0.39, 0.33, { scale: [1.1, 0.6, 0.6], ws: 14, hs: 10 });
  addSphere(head, 0.13, inkHair, 0.16, 0.37, 0.3, { scale: [1.15, 0.62, 0.62], ws: 14, hs: 10 });
  // star hair clip (left bun)
  addSoft(head, 0.125, 0.125, 0.035, 0.35, goldMat, -0.4, 0.46, 0.15, { rz: Math.PI / 4, cast: false });
  addSoft(head, 0.06, 0.06, 0.03, 0.4, goldMat, -0.4, 0.46, 0.17, { rz: Math.PI / 4, cast: false });
  // antenna with glowing bead
  addTube(
    head,
    [
      [0, 0.5, -0.02],
      [0.015, 0.61, 0.0],
      [0.07, 0.7, 0.03],
      [0.155, 0.71, 0.05],
    ],
    0.018,
    ink,
    0,
    0,
    0,
    { radial: 6, taper: 0.8 },
  );
  addSphere(head, 0.062, goldMat, 0.17, 0.72, 0.05, { ws: 14, hs: 10, cast: false });

  // face
  const eyeL = new THREE.Group();
  eyeL.position.set(-0.145, 0.16, 0.362);
  const eyeR = new THREE.Group();
  eyeR.position.set(0.145, 0.16, 0.362);
  head.add(eyeL, eyeR);
  for (const eye of [eyeL, eyeR]) {
    addSphere(eye, 0.055, eyeMat, 0, 0, 0, { scale: [0.86, 1.12, 0.5], ws: 16, hs: 12, cast: false });
    addSphere(eye, 0.018, highlightMat, 0.018, 0.026, 0.032, { ws: 8, hs: 6, cast: false, receive: false });
    addSphere(eye, 0.009, highlightMat, -0.02, -0.022, 0.03, { ws: 6, hs: 5, cast: false, receive: false });
  }
  addSphere(head, 0.07, blushMat, -0.235, 0.06, 0.31, { scale: [1.15, 0.55, 0.25], cast: false });
  addSphere(head, 0.07, blushMat, 0.235, 0.06, 0.31, { scale: [1.15, 0.55, 0.25], cast: false });
  const smile = addTube(
    head,
    [
      [-0.05, 0.032, 0.374],
      [0, 0.014, 0.392],
      [0.05, 0.032, 0.374],
    ],
    0.011,
    darkMouth,
    0,
    0,
    0,
    { radial: 6, cast: false },
  );
  const mouthOpen = addSphere(head, 0.056, darkMouth, 0, 0.022, 0.38, {
    scale: [1.0, 0.85, 0.4],
    ws: 14,
    hs: 10,
    cast: false,
  });
  mouthOpen.visible = false;

  // Open book (sofa idle). The spine runs along local Z; both pages lie in
  // the XZ plane and face up/back toward the Muse's eyes. The whole group is
  // tilted so the far/top edge rises and the inner pages remain readable
  // from the default and side cameras.
  const book = new THREE.Group();
  book.name = 'reading-book';
  book.position.set(0, 0.93, 0.45);
  book.rotation.x = -0.66;
  rig.add(book);
  const pagePaper = mat(0xfbf3e4, { roughness: 0.92 });
  const pageEdge = mat(0xe7d9c3, { roughness: 0.96 });
  const pageInk = mat(0x9d8b76, { roughness: 0.96 });
  const ribbonMat = mat(PALETTE.mustard, { roughness: 0.82 });
  const pageW = 0.168;
  const pageD = 0.242;
  // Rounded spine down the middle, plus a small ribbon bookmark.
  addSoft(book, 0.036, 0.038, 0.278, 0.3, accentDeep, 0, -0.012, 0);
  addBox(book, 0.018, 0.004, 0.11, ribbonMat, 0.008, -0.03, 0.14, { cast: false, receive: false });
  for (const side of [-1, 1]) {
    const half = new THREE.Group();
    half.position.set(side * 0.088, 0, 0);
    half.rotation.z = side * 0.045;
    book.add(half);
    // cover board, page block and the top page
    addSoft(half, 0.194, 0.024, 0.276, 0.28, accentDeep, 0, -0.02, 0);
    addBox(half, pageW, 0.028, pageD, pageEdge, 0, 0.002, 0, { cast: false });
    addBox(half, pageW - 0.008, 0.006, pageD - 0.012, pagePaper, 0, 0.019, 0, { cast: false });
    // Simple printed lines make the inner pages legible at diorama scale.
    for (let i = 0; i < 6; i++) {
      const lineW = pageW * (0.48 + ((i * 17 + (side > 0 ? 3 : 0)) % 32) / 100);
      addBox(half, lineW, 0.0025, 0.0055, pageInk, side * 0.006, 0.0225, -0.078 + i * 0.03, {
        cast: false,
        receive: false,
      });
    }
  }
  // Turning page: pivots around the spine (Z) from the right page to the left.
  const pageFlipPivot = new THREE.Group();
  pageFlipPivot.name = 'turning-page';
  pageFlipPivot.position.set(0, 0.025, 0);
  pageFlipPivot.visible = false;
  book.add(pageFlipPivot);
  const pageFlip = addBox(pageFlipPivot, pageW - 0.006, 0.0045, pageD - 0.014, pagePaper, pageW / 2 + 0.002, 0, 0, {
    cast: false,
  });
  book.visible = false;

  // collect clickable meshes (everything under root except nothing special)
  const meshes = [];
  root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = o.castShadow !== false;
      meshes.push(o);
    }
  });

  return {
    root,
    rig,
    body,
    head,
    armL,
    armR,
    legL,
    legR,
    eyeL,
    eyeR,
    smile,
    mouthOpen,
    book,
    pageFlip,
    pageFlipPivot,
    accent,
    accentDeep,
    goldMat,
    meshes,
  };
}

/* --------------------------------------------------------------------------
   createMuse
   -------------------------------------------------------------------------- */

export function createMuse(scene, options = {}) {
  const { reducedMotion = false, initialState = 'idle', onStateChange = () => {}, studio = 10 } = options;
  const C = buildCharacter();
  const { root, rig, head, armL, armR, legL, legR, eyeL, eyeR, smile, mouthOpen, book, pageFlipPivot } = C;
  scene.add(root);

  // contact shadow
  const blobTex = makeBlobTexture();
  const charShadowMat = new THREE.MeshBasicMaterial({
    map: blobTex,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
    toneMapped: false,
  });
  const charShadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), charShadowMat);
  charShadow.rotation.x = -Math.PI / 2;
  charShadow.renderOrder = 1;
  charShadow.scale.set(1.25, 1.25, 1);
  scene.add(charShadow);

  // confetti
  const confettiGroup = new THREE.Group();
  confettiGroup.name = 'confetti';
  scene.add(confettiGroup);
  const confettiColors = [0xd9a750, 0xc27a5e, 0x8c9b7f, 0xf3e7d3, 0x6f86a8, 0xe4b8a5];
  const confetti = [];
  for (let i = 0; i < 48; i++) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(0.065, 0.1),
      new THREE.MeshBasicMaterial({
        color: confettiColors[i % confettiColors.length],
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    m.visible = false;
    m.userData = { active: false, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, rz: 0, life: 0, max: 2.4 };
    confettiGroup.add(m);
    confetti.push(m);
  }
  const confettiRng = makeRng(2026);
  function spawnConfetti(count = 26, power = 1) {
    let spawned = 0;
    for (const m of confetti) {
      if (m.userData.active) continue;
      m.userData.active = true;
      m.userData.life = 1.9 + confettiRng() * 0.8;
      m.userData.max = m.userData.life;
      const a = confettiRng() * Math.PI * 2;
      const sp = 0.7 + confettiRng() * 1.5;
      m.position.set(
        root.position.x + (confettiRng() - 0.5) * 0.5,
        root.position.y + 1.45 + confettiRng() * 0.55,
        root.position.z + (confettiRng() - 0.5) * 0.5,
      );
      m.userData.vx = Math.cos(a) * sp * power;
      m.userData.vy = (2.0 + confettiRng() * 2.2) * power;
      m.userData.vz = Math.sin(a) * sp * power;
      m.userData.rx = (confettiRng() - 0.5) * 9;
      m.userData.ry = (confettiRng() - 0.5) * 9;
      m.userData.rz = (confettiRng() - 0.5) * 9;
      m.rotation.set(confettiRng() * 3, confettiRng() * 3, confettiRng() * 3);
      m.scale.setScalar(1);
      m.visible = true;
      spawned++;
      if (spawned >= count) break;
    }
  }
  function updateConfetti(dt) {
    for (const m of confetti) {
      if (!m.userData.active) continue;
      m.userData.life -= dt;
      if (m.userData.life <= 0) {
        m.userData.active = false;
        m.visible = false;
        continue;
      }
      m.userData.vy -= 5.4 * dt;
      m.userData.vx *= 1 - 0.7 * dt;
      m.userData.vz *= 1 - 0.7 * dt;
      m.position.x += m.userData.vx * dt;
      m.position.y += m.userData.vy * dt;
      m.position.z += m.userData.vz * dt;
      m.rotation.x += m.userData.rx * dt;
      m.rotation.y += m.userData.ry * dt;
      m.rotation.z += m.userData.rz * dt;
      const t = m.userData.life / m.userData.max;
      m.scale.setScalar(clamp(t * 2.4, 0.2, 1));
    }
  }
  function clearConfetti() {
    for (const m of confetti) {
      if (m.userData.active) {
        m.userData.active = false;
        m.visible = false;
      }
    }
  }

  /* ------------------------- state ------------------------------------- */
  const state = {
    reduced: reducedMotion,
    targetState: null,
    activeState: 'wait',
    targetSpotKey: 'center',
    currentSpotKey: 'center',
    phase: 'idle', // idle | walk | sitDown | standUp | bedClimb | bedExit
    phaseTime: 0,
    route: [],
    routeIndex: 0,
    anchorNode: 'center',
    pendingRedirect: false,
    excursion: { active: false, pauseLeft: 0 },
    greetTime: 0,
    stateTime: 0,
    walkStep: 0,
    waitStrollTimer: 9.0,
    celebrateBurst: 0,
    idlePageTimer: 3.6,
    pageTurn: 0,
    blinkTimer: 1.6,
    blinkClose: 0,
    blinkFactor: 1,
    mouthMix: 0,
    time: 0,
    lookTimer: 0,
    lookYaw: 0,
    lookPitch: 0,
    transitionFrom: null,
    transitionTo: null,
    transitionSpotKey: null,
  };

  // starting transform
  const start = SPOTS.center;
  root.position.set(start.x, 0, start.z);
  root.rotation.set(0, start.yaw, 0);

  const P = {
    rigX: 0,
    rigZ: 0,
    headX: 0,
    headY: 0,
    headZ: 0,
    armLx: 0,
    armLz: 0.06,
    armRx: 0,
    armRz: -0.06,
    legLx: 0,
    legRx: 0,
    legLz: 0,
    legRz: 0,
  };

  function emit() {
    if (state.targetState) onStateChange(state.targetState);
  }

  function setActive(next) {
    if (state.activeState !== next) {
      state.activeState = next;
      state.stateTime = 0;
    }
  }

  function anchorForSpot(spotKey) {
    const s = SPOTS[spotKey];
    return s.kind === 'stand' ? s.node : s.approach;
  }

  function setRootYaw(yaw) {
    root.rotation.y = yaw;
  }

  function startRoute(fromNode, toSpotKey) {
    const spot = SPOTS[toSpotKey];
    const toNode = anchorForSpot(toSpotKey);
    const route = findRoute(fromNode, toNode);
    if (route === null) {
      // Should not happen with the hand-tuned graph, but never trap the Muse.
      state.route = [];
      state.routeIndex = 0;
      state.anchorNode = fromNode;
      state.phase = 'walk';
      state.phaseTime = 0;
      state.walkStep = 0;
      state.route = [toNode];
      return;
    }
    state.route = route;
    state.routeIndex = 0;
    state.phase = 'walk';
    state.phaseTime = 0;
    state.walkStep = 0;
    state.anchorNode = fromNode;
    state.targetSpotKey = toSpotKey;
  }

  function arriveAtSpot() {
    const spot = SPOTS[state.targetSpotKey];
    state.phase = 'idle';
    state.phaseTime = 0;
    state.currentSpotKey = state.targetSpotKey;
    state.anchorNode = anchorForSpot(state.targetSpotKey);
    state.pendingRedirect = false;
    setActive(state.targetState);
    if (state.targetState === 'celebrate') {
      if (!state.reduced) spawnConfetti(36, 1);
      state.celebrateBurst = 2.3;
    }
    // If we arrived at a stand spot, snap yaw to the spot's preferred yaw.
    if (spot.kind === 'stand') root.rotation.y = spot.yaw;
  }

  function beginMoveToCurrentTarget() {
    const from = state.anchorNode;
    state.excursion.active = false;
    startRoute(from, state.targetSpotKey);
  }

  function beginLeaveAndMove() {
    const spot = SPOTS[state.currentSpotKey];
    state.excursion.active = false;
    if (spot.kind === 'seat') {
      state.phase = 'standUp';
      state.phaseTime = 0;
      state.transitionSpotKey = state.currentSpotKey;
      state.transitionFrom = { x: spot.x, z: spot.z, y: spot.seatY, yaw: spot.yaw };
      const ap = NODES[spot.approach];
      state.transitionTo = { x: ap[0], z: ap[1], y: 0, yaw: spot.approachYaw };
    } else if (spot.kind === 'bed') {
      state.phase = 'bedExit';
      state.phaseTime = 0;
      state.transitionSpotKey = state.currentSpotKey;
      state.transitionFrom = { x: spot.x, z: spot.z, y: spot.seatY, yaw: 0 };
      const ap = NODES[spot.approach];
      state.transitionTo = { x: ap[0], z: ap[1], y: 0, yaw: spot.approachYaw };
    } else {
      beginMoveToCurrentTarget();
    }
  }

  function setState(nextState) {
    if (!STATE_SPOT[nextState]) return;
    if (nextState === state.targetState && state.phase === 'idle' && state.currentSpotKey === STATE_SPOT[nextState]) {
      // Re-selecting the same state: let the Muse acknowledge with a tiny wave.
      if (nextState !== 'sleep') state.greetTime = Math.max(state.greetTime, 1.2);
      return;
    }
    const changed = nextState !== state.targetState;
    state.targetState = nextState;
    state.targetSpotKey = STATE_SPOT[nextState];
    state.excursion.active = false;
    if (changed) {
      // Never let a greeting, page-turn or celebration prop leak into the next state.
      state.greetTime = 0;
      state.pageTurn = 0;
      state.celebrateBurst = 0;
      pageFlipPivot.visible = false;
      pageFlipPivot.rotation.z = 0;
      book.visible = false;
      book.position.x = 0;
      book.rotation.z = 0;
      if (nextState !== 'celebrate') clearConfetti();
    }
    emit();

    if (state.phase === 'walk' || state.phase === 'sitDown' || state.phase === 'standUp' || state.phase === 'bedClimb' || state.phase === 'bedExit') {
      state.pendingRedirect = true;
      return;
    }
    // phase === 'idle'
    if (state.currentSpotKey === state.targetSpotKey) {
      state.pendingRedirect = false;
      setActive(nextState);
      if (nextState === 'celebrate') {
        if (!state.reduced) spawnConfetti(36, 1);
        state.celebrateBurst = 2.3;
      }
      return;
    }
    beginLeaveAndMove();
  }

  function triggerGreet() {
    if (state.targetState === 'sleep' || state.phase === 'bedClimb' || state.phase === 'bedExit') return false;
    state.pageTurn = 0;
    state.idlePageTimer = Math.max(state.idlePageTimer, 1.2);
    state.greetTime = 2.25;
    return true;
  }

  function setReducedMotion(v) {
    state.reduced = !!v;
  }

  function setAccentPalette(palette = {}) {
    if (Number.isFinite(palette.accent)) C.accent.color.setHex(palette.accent);
    if (Number.isFinite(palette.accentDeep)) C.accentDeep.color.setHex(palette.accentDeep);
  }

  function setAccent(studioId) {
    if (studioId === 13) {
      setAccentPalette({ accent: 0x7086a6, accentDeep: 0x566b8a });
    } else {
      setAccentPalette({ accent: PALETTE.rust, accentDeep: PALETTE.rustDeep });
    }
  }

  /* ------------------------- per-frame -------------------------------- */
  const clock = { t: 0 };

  function handleWalk(dt) {
    if (!state.route.length) {
      if (state.pendingRedirect) {
        state.pendingRedirect = false;
        startRoute(state.anchorNode, state.targetSpotKey);
        return;
      }
      // arrived at approach node / spot node
      onReachedRouteEnd();
      return;
    }
    const id = state.route[state.routeIndex];
    const target = NODES[id];
    const dx = target[0] - root.position.x;
    const dz = target[1] - root.position.z;
    const dist = Math.hypot(dx, dz);
    const speed = state.reduced ? 2.3 : 1.55;
    const step = speed * dt;
    state.walkStep += dt * (state.reduced ? 10 : 7.6);
    if (dist <= Math.max(0.05, step)) {
      root.position.x = target[0];
      root.position.z = target[1];
      state.anchorNode = id;
      state.routeIndex++;
      if (state.pendingRedirect) {
        // The requested state changed mid-route. Re-plan from the node we
        // actually reached instead of finishing the old route (or teleporting).
        state.pendingRedirect = false;
        startRoute(id, state.targetSpotKey);
        return;
      }
      if (state.routeIndex >= state.route.length) {
        if (state.excursion.active) {
          const dest = NODES.corridor;
          root.position.set(dest[0], 0, dest[1]);
          root.rotation.x = 0;
          state.anchorNode = 'corridor';
          state.currentSpotKey = 'corridor';
          state.phase = 'idle';
          state.phaseTime = 0;
          state.excursion.pauseLeft = 4.2;
          setActive('wait');
        } else {
          onReachedRouteEnd();
        }
      }
      return;
    }
    const nx = dx / dist;
    const nz = dz / dist;
    root.position.x += nx * step;
    root.position.z += nz * step;
    root.position.y = 0;
    const targetYaw = Math.atan2(nx, nz);
    root.rotation.y = dampAngle(root.rotation.y, targetYaw, 11, dt);
    root.rotation.x = 0;
  }

  function onReachedRouteEnd() {
    const spot = SPOTS[state.targetSpotKey];
    state.anchorNode = anchorForSpot(state.targetSpotKey);
    if (spot.kind === 'seat') {
      const ap = NODES[spot.approach];
      root.position.set(ap[0], 0, ap[1]);
      state.phase = 'sitDown';
      state.phaseTime = 0;
      state.transitionSpotKey = state.targetSpotKey;
      state.transitionFrom = { x: ap[0], z: ap[1], y: 0, yaw: root.rotation.y };
      state.transitionTo = { x: spot.x, z: spot.z, y: spot.seatY, yaw: spot.yaw };
    } else if (spot.kind === 'bed') {
      const ap = NODES[spot.approach];
      root.position.set(ap[0], 0, ap[1]);
      state.phase = 'bedClimb';
      state.phaseTime = 0;
      state.transitionSpotKey = state.targetSpotKey;
      state.transitionFrom = { x: ap[0], z: ap[1], y: 0, yaw: spot.approachYaw };
      state.transitionTo = { x: spot.x, z: spot.z, y: spot.seatY, yaw: 0 };
    } else {
      root.position.set(spot.x, 0, spot.z);
      root.rotation.x = 0;
      root.rotation.y = spot.yaw;
      arriveAtSpot();
    }
  }

  function updateTransitions(dt) {
    const dur = state.phase === 'sitDown' ? (state.reduced ? 0.25 : 0.52) : state.phase === 'standUp' ? (state.reduced ? 0.22 : 0.42) : state.reduced ? 0.45 : 0.95;
    state.phaseTime += dt;
    const raw = clamp(state.phaseTime / dur, 0, 1);
    const e = easeInOutCubic(raw);
    const from = state.transitionFrom;
    const to = state.transitionTo;
    if (!from || !to) {
      state.phase = 'idle';
      return;
    }
    if (state.phase === 'bedClimb' || state.phase === 'bedExit') {
      const arc = Math.sin(raw * Math.PI) * 0.55;
      root.position.x = lerp(from.x, to.x, e);
      root.position.z = lerp(from.z, to.z, e);
      root.position.y = lerp(from.y, to.y, e) + arc;
      root.rotation.y = from.yaw + wrapAngle(to.yaw - from.yaw) * e;
      if (state.phase === 'bedClimb') root.rotation.x = -Math.PI / 2 * e;
      else root.rotation.x = -Math.PI / 2 * (1 - e);
    } else {
      root.position.x = lerp(from.x, to.x, e);
      root.position.z = lerp(from.z, to.z, e);
      root.position.y = lerp(from.y, to.y, e);
      root.rotation.x = 0;
      root.rotation.y = from.yaw + wrapAngle(to.yaw - from.yaw) * e;
    }
    if (raw >= 1) {
      if (state.phase === 'sitDown') {
        const spotKey = state.transitionSpotKey || state.targetSpotKey;
        state.phase = 'idle';
        state.phaseTime = 0;
        state.currentSpotKey = spotKey;
        state.anchorNode = anchorForSpot(spotKey);
        state.transitionSpotKey = null;
        state.pendingRedirect = false;
        if (state.targetSpotKey !== spotKey) {
          beginLeaveAndMove();
        } else {
          setActive(state.targetState);
          if (state.targetState === 'celebrate') {
            if (!state.reduced) spawnConfetti(36, 1);
            state.celebrateBurst = 2.3;
          }
        }
      } else if (state.phase === 'bedClimb') {
        const spotKey = state.transitionSpotKey || 'bed';
        state.phase = 'idle';
        state.phaseTime = 0;
        state.currentSpotKey = spotKey;
        state.anchorNode = anchorForSpot(spotKey);
        state.transitionSpotKey = null;
        state.pendingRedirect = false;
        if (state.targetSpotKey !== spotKey) {
          beginLeaveAndMove();
        } else {
          setActive(state.targetState);
        }
      } else if (state.phase === 'standUp' || state.phase === 'bedExit') {
        const leftSpotKey = state.transitionSpotKey || state.currentSpotKey;
        const apNode = anchorForSpot(leftSpotKey);
        state.phase = 'idle';
        state.phaseTime = 0;
        root.rotation.x = 0;
        root.position.y = 0;
        state.anchorNode = apNode;
        state.currentSpotKey = 'center'; // temporary standing anchor marker
        state.transitionSpotKey = null;
        state.pendingRedirect = false;
        beginMoveToCurrentTarget();
      }
    }
  }

  function buildTargets(t, dt) {
    const T = {
      rigX: 0,
      rigZ: 0,
      headX: 0,
      headY: 0,
      headZ: 0,
      armLx: 0,
      armLz: 0.06,
      armRx: 0,
      armRz: -0.06,
      legLx: 0,
      legRx: 0,
      legLz: 0,
      legRz: 0,
    };
    let lambda = 7;
    let bob = Math.sin(t * 1.8) * 0.011;
    let bobZ = 0;
    let eyesClosed = false;
    let eyesHappy = false;
    let mouthOpenTarget = 0;
    let bookVisible = false;

    const active = state.activeState;
    const phase = state.phase;
    const pageProgress = state.pageTurn > 0 ? clamp(1 - state.pageTurn / 0.9, 0, 1) : 0;

    if (phase === 'walk') {
      const sw = Math.sin(state.walkStep);
      T.legLx = sw * 0.62;
      T.legRx = -sw * 0.62;
      T.armLx = -sw * 0.5;
      T.armRx = sw * 0.5;
      T.armLz = 0.08;
      T.armRz = -0.08;
      T.rigX = 0.055;
      T.rigZ = sw * 0.03;
      T.headX = 0.03;
      T.headY = Math.sin(t * 1.4) * 0.07;
      bob = Math.abs(Math.sin(state.walkStep)) * 0.045;
      lambda = 13;
    } else if (phase === 'sitDown' || phase === 'standUp' || phase === 'bedClimb' || phase === 'bedExit') {
      const seatedLike = phase === 'sitDown' || phase === 'bedClimb';
      if (seatedLike) {
        T.legLx = -1.5;
        T.legRx = -1.5;
        T.armLx = -1.3;
        T.armRx = -1.3;
        T.armLz = 0.22;
        T.armRz = -0.22;
        T.headX = 0.08;
      } else {
        T.armLz = 0.08;
        T.armRz = -0.08;
      }
      if (phase === 'bedClimb') eyesClosed = true;
      lambda = 9;
    } else {
      switch (active) {
        case 'work': {
          T.legLx = -1.5;
          T.legRx = -1.5;
          T.armLx = -1.82 + Math.sin(t * 13.5) * 0.13 + Math.sin(t * 7.1) * 0.05;
          T.armRx = -1.82 + Math.sin(t * 13.5 + 2.2) * 0.13 + Math.sin(t * 8.3) * 0.05;
          T.armLz = 0.14;
          T.armRz = -0.14;
          T.rigX = 0.075;
          T.headX = 0.17 + Math.sin(t * 1.2) * 0.025;
          T.headY = Math.sin(t * 0.6) * 0.08 + state.lookYaw;
          T.headZ = Math.sin(t * 0.45) * 0.04;
          lambda = 11;
          break;
        }
        case 'think': {
          T.legLx = -1.5;
          T.legRx = -1.5;
          T.armRx = -2.15 + Math.sin(t * 0.8) * 0.03;
          T.armRz = -0.56;
          T.armLx = -0.9 + Math.sin(t * 0.9) * 0.03;
          T.armLz = 0.2;
          T.rigX = -0.03;
          T.headX = -0.14 + Math.sin(t * 0.8) * 0.04;
          T.headY = -0.16 + Math.sin(t * 0.5) * 0.1;
          T.headZ = 0.13 + Math.sin(t * 0.7) * 0.03;
          lambda = 7;
          break;
        }
        case 'wait': {
          // Hands clasped behind the back while glancing out of the window.
          T.armLx = 0.52;
          T.armRx = 0.52;
          T.armLz = 0.24;
          T.armRz = -0.24;
          T.rigX = 0.015;
          T.rigZ = Math.sin(t * 0.8) * 0.025;
          T.headX = -0.06 + Math.sin(t * 0.4) * 0.04;
          T.headY = Math.sin(t * 0.55) * 0.34;
          T.headZ = Math.sin(t * 0.8) * 0.03;
          T.legLz = Math.sin(t * 0.8) * 0.015;
          T.legRz = -Math.sin(t * 0.8) * 0.015;
          lambda = 6;
          break;
        }
        case 'idle': {
          T.legLx = -1.5;
          T.legRx = -1.5;
          // Left hand supports the book; the right hand turns pages or holds
          // the right edge. The book itself is anchored to the rig, not a hand.
          T.armLx = -1.7;
          T.armLz = 0.3;
          T.armRx = -1.7;
          T.armRz = -0.3;
          if (state.pageTurn > 0) {
            const lift = Math.sin(pageProgress * Math.PI);
            T.armRx = -1.7 - lift * 0.3;
            T.armRz = -0.3 - lift * 0.62;
          }
          T.rigX = 0.02;
          T.headX = 0.3 + Math.sin(t * 1.1) * 0.02 + Math.sin(pageProgress * Math.PI) * 0.02;
          T.headY = Math.sin(t * 0.4) * 0.05 + Math.sin(pageProgress * Math.PI) * 0.08;
          T.headZ = Math.sin(t * 0.6) * 0.025;
          bob = Math.sin(t * 1.8) * 0.007;
          eyesClosed = false;
          bookVisible = true;
          lambda = 9;
          break;
        }
        case 'listen': {
          T.legLx = -1.5;
          T.legRx = -1.5 + Math.sin(t * 3.0) * 0.06;
          T.armLx = -0.7;
          T.armLz = 0.24;
          T.armRx = -0.7;
          T.armRz = -0.24;
          T.rigZ = Math.sin(t * 1.5) * 0.065;
          T.rigX = Math.sin(t * 3.0) * 0.012;
          T.headX = 0.02 + Math.sin(t * 1.5) * 0.03;
          T.headY = Math.sin(t * 0.7) * 0.12;
          T.headZ = Math.sin(t * 1.5) * 0.14;
          eyesClosed = true;
          mouthOpenTarget = 0.2;
          bob = Math.sin(t * 3.0) * 0.008;
          lambda = 7;
          break;
        }
        case 'sleep': {
          T.armLx = 0.08;
          T.armLz = 0.24;
          T.armRx = 0.08;
          T.armRz = -0.24;
          T.headX = 0.02 + Math.sin(t * 0.95) * 0.015;
          T.headZ = 0.02;
          T.legLx = 0.02;
          T.legRx = -0.02;
          bob = 0;
          bobZ = 0.01 + Math.sin(t * 0.95) * 0.013;
          eyesClosed = true;
          lambda = 6;
          break;
        }
        case 'celebrate': {
          const cyc = state.stateTime % 3.0;
          if (cyc < 0.6) {
            T.armLz = -2.48;
            T.armRz = 2.48;
            T.armLx = -0.28;
            T.armRx = -0.28;
            T.rigX = -0.08;
            T.headX = -0.2;
            T.legLz = -0.07;
            T.legRz = 0.07;
            mouthOpenTarget = 0.8;
            eyesHappy = true;
          } else {
            T.armLx = -0.4;
            T.armLz = -0.32;
            T.armRx = -0.18;
            T.armRz = 2.3 + Math.sin(t * 9) * 0.28;
            T.headX = -0.05;
            T.headY = Math.sin(t * 0.8) * 0.12;
            T.headZ = Math.sin(t * 2.1) * 0.08;
            T.legLz = -0.05;
            T.legRz = 0.05;
            mouthOpenTarget = 0.7;
            eyesHappy = true;
          }
          T.rigZ = Math.sin(t * 4.2) * 0.025;
          T.legLx = 0;
          T.legRx = 0;
          if (!state.reduced) bob = Math.abs(Math.sin(t * 4.4)) * 0.085;
          lambda = 9;
          break;
        }
        default: {
          T.armLz = 0.06;
          T.armRz = -0.06;
        }
      }
    }

    // overlay: greeting wave
    if (state.greetTime > 0) {
      state.greetTime -= dt;
      const seated = active === 'work' || active === 'think' || active === 'idle' || active === 'listen';
      T.armRx = seated ? -0.18 : -0.22;
      T.armRz = 2.35 + Math.sin(t * 10) * 0.3;
      T.headZ += 0.08;
      T.headX -= 0.05;
      mouthOpenTarget = 1;
      eyesHappy = true;
      if (!state.reduced) bob += Math.abs(Math.sin(t * 8)) * 0.03;
      lambda = Math.max(lambda, 12);
    }

    // book visibility
    const visible = bookVisible && phase === 'idle' && active === 'idle';
    book.visible = visible;
    if (visible) {
      // Left hand keeps supporting the book during a greeting; only the right
      // arm waves. The page sheet pivots around the spine from right to left.
      const lift = state.pageTurn > 0 ? Math.sin(pageProgress * Math.PI) : 0;
      book.position.x = damp(book.position.x, state.greetTime > 0 ? -0.012 : 0, 10, dt);
      book.rotation.z = 0.015 * Math.sin(t * 0.9);
      pageFlipPivot.visible = state.pageTurn > 0;
      pageFlipPivot.rotation.z = easeInOutCubic(pageProgress) * Math.PI;
      pageFlipPivot.position.y = 0.025 + lift * 0.006;
    } else {
      pageFlipPivot.visible = false;
      pageFlipPivot.rotation.z = 0;
      book.position.x = 0;
      book.rotation.z = 0;
    }
    return { T, lambda, bob, bobZ, eyesClosed, eyesHappy, mouthOpenTarget };
  }

  function update(dt, time) {
    state.time = time;
    state.stateTime += dt;

    // timers
    if (
      state.targetState === 'idle' &&
      state.phase === 'idle' &&
      state.activeState === 'idle' &&
      state.greetTime <= 0 &&
      state.pageTurn <= 0
    ) {
      state.idlePageTimer -= dt;
      if (state.idlePageTimer <= 0) {
        state.idlePageTimer = 4.2 + Math.random() * 3.4;
        state.pageTurn = 0.9;
      }
    }
    if (state.pageTurn > 0) state.pageTurn = Math.max(0, state.pageTurn - dt);

    // look-around offsets for work / wait
    state.lookTimer -= dt;
    if (state.lookTimer <= 0) {
      state.lookTimer = 2.6 + Math.random() * 3.2;
      state.lookYaw = (Math.random() - 0.5) * 0.18;
      state.lookPitch = (Math.random() - 0.5) * 0.05;
    }

    // wait-state stroll: every ~10 s walk to the corridor, pause, come back
    if (state.targetState === 'wait' && state.phase === 'idle' && state.activeState === 'wait') {
      if (state.excursion.active && state.currentSpotKey === 'corridor') {
        state.excursion.pauseLeft -= dt;
        if (state.excursion.pauseLeft <= 0) {
          state.excursion.active = false;
          startRoute('corridor', 'window');
        }
      } else if (!state.excursion.active && state.currentSpotKey === 'window') {
        state.waitStrollTimer -= dt;
        if (state.waitStrollTimer <= 0) {
          state.waitStrollTimer = 12 + Math.random() * 4;
          state.excursion.active = true;
          state.targetSpotKey = 'window';
          startRoute('window', 'corridor');
          state.targetSpotKey = 'window';
        }
      }
    }

    // celebrate confetti bursts
    if (state.activeState === 'celebrate' && state.phase === 'idle' && !state.reduced) {
      state.celebrateBurst -= dt;
      if (state.celebrateBurst <= 0) {
        state.celebrateBurst = 2.6;
        spawnConfetti(18, 0.85);
      }
    }

    // motion phases
    if (state.phase === 'walk') handleWalk(dt);
    else if (state.phase === 'sitDown' || state.phase === 'standUp' || state.phase === 'bedClimb' || state.phase === 'bedExit') {
      updateTransitions(dt);
    }

    // pose
    const { T, lambda, bob, bobZ, eyesClosed, eyesHappy, mouthOpenTarget } = buildTargets(time, dt);
    for (const k of Object.keys(P)) P[k] = damp(P[k], T[k], lambda, dt);
    rig.rotation.x = P.rigX;
    rig.rotation.z = P.rigZ;
    rig.position.y = bob;
    rig.position.z = bobZ;
    head.rotation.x = P.headX;
    head.rotation.y = P.headY;
    head.rotation.z = P.headZ;
    armL.rotation.x = P.armLx;
    armL.rotation.z = P.armLz;
    armR.rotation.x = P.armRx;
    armR.rotation.z = P.armRz;
    legL.rotation.x = P.legLx;
    legR.rotation.x = P.legRx;
    legL.rotation.z = P.legLz;
    legR.rotation.z = P.legRz;

    // blinking
    state.blinkTimer -= dt;
    if (state.blinkTimer <= 0) {
      state.blinkTimer = 2.2 + Math.random() * 3.2;
      state.blinkClose = 0.14;
    }
    if (state.blinkClose > 0) state.blinkClose -= dt;
    let blinkTarget = 1;
    if (eyesClosed) blinkTarget = 0.07;
    else if (eyesHappy) blinkTarget = 0.78;
    else if (state.blinkClose > 0) blinkTarget = 0.08;
    state.blinkFactor = damp(state.blinkFactor, blinkTarget, 26, dt);
    eyeL.scale.y = state.blinkFactor;
    eyeR.scale.y = state.blinkFactor;

    // mouth
    state.mouthMix = damp(state.mouthMix, mouthOpenTarget, 12, dt);
    smile.visible = state.mouthMix < 0.45;
    mouthOpen.visible = state.mouthMix >= 0.45;
    mouthOpen.scale.set(1.0, 0.85 * clamp(state.mouthMix, 0.2, 1.2), 0.4);

    // contact shadow
    const bedLike = state.targetSpotKey === 'bed' && state.phase !== 'walk';
    charShadow.visible = !bedLike && root.position.y < 0.12;
    if (charShadow.visible) {
      charShadow.position.set(root.position.x, 0.021, root.position.z);
    }

    updateConfetti(dt);
  }

  // initial state
  setActive('wait');
  setState(initialState);
  setAccent(studio);

  return {
    root,
    meshes: C.meshes,
    setState,
    triggerGreet,
    setReducedMotion,
    setAccent,
    setAccentPalette,
    update,
    getState() {
      return {
        target: state.targetState,
        active: state.activeState,
        phase: state.phase,
        spot: state.currentSpotKey,
        targetSpot: state.targetSpotKey,
        greet: state.greetTime > 0,
        excursion: state.excursion.active,
        bookVisible: book.visible,
        pageFlip: pageFlipPivot.visible,
        pageFlipAngle: pageFlipPivot.rotation.z,
        pageTurn: state.pageTurn,
        confetti: confetti.filter((m) => m.userData.active).length,
        rootY: root.position.y,
        rootPitch: root.rotation.x,
      };
    },
    getBookWorldPosition(out) {
      out = out || new THREE.Vector3();
      out.set(0, 0, 0);
      book.localToWorld(out);
      return out;
    },
    getHandWorldPosition(side, out) {
      out = out || new THREE.Vector3();
      out.set(0, -0.36, 0);
      (side === 'left' ? armL : armR).localToWorld(out);
      return out;
    },
    getHeadWorldPosition(out) {
      out = out || new THREE.Vector3();
      out.set(0, 0.15, 0);
      head.localToWorld(out);
      return out;
    },
    _debug: { state, SPOTS, NODES, graph, book, pageFlipPivot, head, armL, armR, eyeL, eyeR, smile, mouthOpen },
  };
}
