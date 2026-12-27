/**
 * Procedural 3D shared meeting room (shared-a / shared-b).
 *
 * The scene deliberately contains no fake people, fake speech or fake task
 * content. Empty seats stay visibly empty until an authorized meeting is
 * loaded from the existing meeting API. Only real participants from that
 * authorized response appear at seats; camera movement is an explicitly
 * labelled demo motion.
 */
import {
  ACESFilmicToneMapping, AmbientLight, BoxGeometry, CanvasTexture, Color,
  CylinderGeometry, DirectionalLight, DoubleSide, Group, HemisphereLight, Mesh,
  MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PointLight,
  RepeatWrapping, SRGBColorSpace, Scene, SphereGeometry, Vector3, WebGLRenderer,
} from '/vendor/office-three.js';
import {
  MEETING_ROOM_DEFS, availabilityNote, currentTurnInfo,
  isCurrentTurnRunning, meetingStateLabel, phaseLabel, seatAssignments, turnStateLabel,
} from './meeting-room-core.js';

export const SEAT_LAYOUT = Object.freeze([
  Object.freeze({ index: 0, x: 0, z: -1.55, rotation: 0, labelY: 1.94, host: true }),
  Object.freeze({ index: 1, x: -3.35, z: 0.2, rotation: Math.PI / 2, labelY: 1.78, host: false }),
  Object.freeze({ index: 2, x: 3.35, z: 0.2, rotation: -Math.PI / 2, labelY: 1.78, host: false }),
  Object.freeze({ index: 3, x: -1.35, z: 2.05, rotation: Math.PI, labelY: 1.78, host: false }),
  Object.freeze({ index: 4, x: 1.35, z: 2.05, rotation: Math.PI, labelY: 1.78, host: false }),
]);

export const ROOM_THEMES = Object.freeze({
  'shared-a': Object.freeze({
    wall: 0xd8ccb8, wallAccent: 0x2e625d, wood: 0x7f5232, woodLight: 0xb37d4e,
    floor: 0x9b6b45, rug: 0x37625f, rugStripe: 0x9fc9bb, cushion: 0x2f5f5a,
    hostCushion: 0xc28a3e, glass: 0x9bcbd8, metal: 0xb7a17a, plant: 0x4e8060,
    hostMarker: 0xf0b354, guestMarker: 0x78c8bb, ring: 0xffd27a,
    screenA: '#10323d', screenB: '#1e655f', screenAccent: '#9fe2d2',
    lamp: 0xffd28a, sky: false,
  }),
  'shared-b': Object.freeze({
    wall: 0xdcd2c3, wallAccent: 0x80552f, wood: 0x966b44, woodLight: 0xc29867,
    floor: 0xa97a50, rug: 0x7d5638, rugStripe: 0xe0bd8c, cushion: 0x7b4a2b,
    hostCushion: 0x3d6f8a, glass: 0xb8d9e6, metal: 0xc0aa82, plant: 0x5a8767,
    hostMarker: 0xf2c166, guestMarker: 0x82bfe0, ring: 0xffd27a,
    screenA: '#24283c', screenB: '#7d522e', screenAccent: '#ffd598',
    lamp: 0xffdfa6, sky: true,
  }),
});

function makeWoodTexture(base, dark) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const plank = 48;
  for (let row = 0; row < 512 / plank; row += 1) {
    const shade = 150 + ((row * 37) % 25);
    ctx.fillStyle = `rgb(${shade + 18},${shade - 14},${shade - 48})`;
    ctx.fillRect(0, row * plank, 512, plank);
    ctx.fillStyle = `${dark}55`;
    ctx.fillRect(0, row * plank, 512, 2);
    const offset = (row * 173) % 512;
    ctx.fillStyle = `${dark}40`;
    ctx.fillRect(offset, row * plank, 2, plank);
    for (let i = 0; i < 7; i += 1) {
      const y = row * plank + 7 + i * 5 + ((row * 13 + i * 29) % 3);
      ctx.strokeStyle = i % 2 ? `${dark}20` : '#ffe0b720';
      ctx.beginPath();
      for (let x = 0; x <= 512; x += 16) {
        const yy = y + Math.sin((x + row * 41) / 57 + i) * 1.6;
        if (x === 0) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

function makeWeaveTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#c2c2c2';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 4) {
    for (let x = 0; x < 128; x += 4) {
      const light = ((x / 4 + y / 4) % 2) ? 202 : 168;
      ctx.fillStyle = `rgb(${light},${light},${light})`;
      ctx.fillRect(x, y, 3, 3);
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(3, 1.6);
  return texture;
}

function makeRingTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const gradient = ctx.createRadialGradient(64, 64, 20, 64, 64, 62);
  gradient.addColorStop(0, 'rgba(255,255,255,0)');
  gradient.addColorStop(0.58, 'rgba(255,255,255,0.04)');
  gradient.addColorStop(0.72, 'rgba(255,255,255,0.95)');
  gradient.addColorStop(0.84, 'rgba(255,255,255,0.28)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function makeSkyTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const gradient = ctx.createLinearGradient(0, 0, 0, 320);
  gradient.addColorStop(0, '#243b5a');
  gradient.addColorStop(0.55, '#c47d58');
  gradient.addColorStop(0.82, '#f0b06d');
  gradient.addColorStop(1, '#7a5a4a');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 512, 320);
  ctx.fillStyle = '#f8d79f';
  ctx.beginPath();
  ctx.arc(374, 164, 40, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#1f2e44cc';
  ctx.beginPath();
  ctx.moveTo(0, 270);
  for (let x = 0; x <= 512; x += 32) {
    ctx.lineTo(x, 250 + Math.sin(x / 44) * 18 + Math.cos(x / 19) * 6);
  }
  ctx.lineTo(512, 320);
  ctx.lineTo(0, 320);
  ctx.closePath();
  ctx.fill();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function makeArtTexture(theme, variant) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#efe4cf';
  ctx.fillRect(0, 0, 256, 320);
  if (variant === 0) {
    ctx.fillStyle = '#2f625d';
    ctx.beginPath();
    ctx.arc(128, 138, 76, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f0b354';
    ctx.beginPath();
    ctx.arc(164, 112, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#b98252';
    ctx.fillRect(44, 228, 168, 12);
  } else {
    ctx.fillStyle = '#8a5a2e';
    ctx.fillRect(36, 42, 70, 236);
    ctx.fillStyle = '#2f625d';
    ctx.fillRect(118, 92, 98, 186);
    ctx.fillStyle = '#f0b354';
    ctx.beginPath();
    ctx.moveTo(36, 180);
    ctx.lineTo(216, 70);
    ctx.lineTo(216, 104);
    ctx.lineTo(36, 214);
    ctx.closePath();
    ctx.fill();
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function wrapCanvasText(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const char of String(text || '')) {
    if (char === '\n') {
      lines.push(line);
      line = '';
      continue;
    }
    const next = line + char;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = char;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Create the single-room scene. Throws when WebGL cannot initialize; the page
 * catches that and shows its accessible fallback while keeping all meeting
 * features usable.
 */
export function createMeetingRoomScene(canvas, {
  roomId, labelsRoot, reducedMotion = false, source = null,
} = {}) {
  if (!canvas) throw new Error('缺少 3D 画布');
  if (!MEETING_ROOM_DEFS[roomId]) throw new Error('无效的会议室 ID');
  const theme = ROOM_THEMES[roomId];
  const roomDef = MEETING_ROOM_DEFS[roomId];
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'default' });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.setClearColor(0x0d161e, 1);

  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.1, 80);
  const world = new Group();
  scene.add(world);

  scene.add(new HemisphereLight(0xf4f6ff, 0x8d775e, 1.45));
  const sun = new DirectionalLight(0xfff0d8, 1.95);
  sun.position.set(6, 9, 7);
  scene.add(sun);
  const fill = new DirectionalLight(0xbdd8f2, 0.5);
  fill.position.set(-6, 5, 2);
  scene.add(fill);
  scene.add(new AmbientLight(0xffffff, 0.22));
  for (const x of [-1.8, 0, 1.8]) {
    const lamp = new PointLight(theme.lamp, 0.85, 8, 2);
    lamp.position.set(x, 2.35, 0.2);
    scene.add(lamp);
  }

  const floorTexture = makeWoodTexture(theme.floor, '#4a2f1e');
  if (floorTexture) floorTexture.repeat.set(3.2, 2.6);
  const weaveTexture = makeWeaveTexture();
  const ringTexture = makeRingTexture();
  const skyTexture = theme.sky ? makeSkyTexture() : null;

  const standard = (color, roughness = 0.8, extra = {}) => new MeshStandardMaterial({
    color, roughness, ...extra,
  });
  const materials = {
    floor: new MeshStandardMaterial({ map: floorTexture, color: 0xffffff, roughness: 0.8 }),
    rug: new MeshStandardMaterial({ map: weaveTexture, color: theme.rug, roughness: 0.96 }),
    wall: standard(theme.wall, 0.94),
    wallAccent: standard(theme.wallAccent, 0.86),
    wood: standard(theme.wood, 0.58),
    woodLight: standard(theme.woodLight, 0.62),
    frame: standard(0x2b2622, 0.55),
    metal: standard(theme.metal, 0.34, { metalness: 0.65 }),
    glass: new MeshStandardMaterial({
      color: theme.glass, transparent: true, opacity: 0.28, roughness: 0.12,
      metalness: 0.02, side: DoubleSide, depthWrite: false,
    }),
    cushion: standard(theme.cushion, 0.9),
    hostCushion: standard(theme.hostCushion, 0.85),
    plant: standard(theme.plant, 0.92),
    pot: standard(0x8a5c43, 0.85),
    white: standard(0xf3ecdf, 0.7),
    dark: standard(0x1d2327, 0.5),
    lampShade: new MeshBasicMaterial({ color: theme.lamp }),
    glow: new MeshBasicMaterial({ color: theme.ring }),
    ringBase: new MeshBasicMaterial({
      map: ringTexture, color: theme.ring, transparent: true, opacity: 0.45,
      depthWrite: false, side: DoubleSide,
    }),
    sky: skyTexture ? new MeshBasicMaterial({ map: skyTexture }) : new MeshBasicMaterial({ color: 0x8aa0b8 }),
  };

  function addBox(parent, width, height, depth, material, x, y, z, rotationY = 0) {
    const mesh = new Mesh(new BoxGeometry(width, height, depth), material);
    mesh.position.set(x, y, z);
    if (rotationY) mesh.rotation.y = rotationY;
    parent.add(mesh);
    return mesh;
  }

  function addCylinder(parent, radiusTop, radiusBottom, height, material, x, y, z, segments = 16) {
    const mesh = new Mesh(new CylinderGeometry(radiusTop, radiusBottom, height, segments), material);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }

  function addPlant(x, z, scale = 1) {
    const group = new Group();
    group.position.set(x, 0, z);
    group.scale.setScalar(scale);
    addCylinder(group, 0.24, 0.18, 0.42, materials.pot, 0, 0.21, 0, 12);
    addCylinder(group, 0.035, 0.045, 0.9, materials.wood, 0, 0.82, 0, 8);
    for (let i = 0; i < 6; i += 1) {
      const leaf = new Mesh(new SphereGeometry(0.24, 10, 8), materials.plant);
      const angle = (i / 6) * Math.PI * 2;
      leaf.scale.set(0.55, 1.15, 0.38);
      leaf.position.set(Math.cos(angle) * 0.25, 1.08 + (i % 2) * 0.16, Math.sin(angle) * 0.25);
      leaf.rotation.z = Math.cos(angle) * 0.5;
      leaf.rotation.x = Math.sin(angle) * 0.5;
      group.add(leaf);
    }
    world.add(group);
    return group;
  }

  function buildShell() {
    addBox(world, 13.2, 0.16, 10.2, materials.floor, 0, -0.08, -0.05);
    addBox(world, 7.7, 0.035, 3.8, materials.rug, 0, 0.017, 0.2);
    addBox(world, 7.35, 0.012, 3.45, materials.rug, 0, 0.042, 0.2);
    addBox(world, 13.2, 3.4, 0.2, materials.wall, 0, 1.7, -4.75);
    addBox(world, 0.2, 3.4, 10.2, materials.wall, -6.55, 1.7, -0.05);
    addBox(world, 0.2, 1.05, 10.2, materials.wall, 6.55, 0.525, -0.05);
    addBox(world, 0.26, 0.09, 10.2, materials.wood, 6.55, 1.1, -0.05);
    addBox(world, 12.8, 0.12, 0.12, materials.wood, 0, 0.06, -4.63);
    addBox(world, 0.12, 0.12, 9.9, materials.wood, -6.43, 0.06, -0.05);
    addBox(world, 13.0, 0.14, 0.14, materials.wood, 0, 3.3, -4.63);
    addBox(world, 0.14, 0.14, 10.0, materials.wood, -6.43, 3.3, -0.05);
    // Right-side glass wall (cutaway) or a warm window for room B.
    for (const z of [-4.7, -1.6, 1.55, 4.55]) {
      addBox(world, 0.1, 2.15, 0.1, materials.frame, 6.45, 2.2, z);
    }
    addBox(world, 0.1, 0.1, 10.0, materials.frame, 6.45, 3.3, -0.05);
    if (theme.sky) {
      addBox(world, 0.04, 2.0, 5.4, materials.sky, 6.48, 2.18, 1.85);
      addBox(world, 0.09, 2.08, 0.1, materials.frame, 6.43, 2.18, 1.85);
      addBox(world, 0.09, 0.1, 5.5, materials.frame, 6.43, 2.2, 1.85);
      addBox(world, 0.04, 2.0, 3.85, materials.glass, 6.48, 2.18, -2.78);
    } else {
      addBox(world, 0.04, 2.0, 9.2, materials.glass, 6.48, 2.18, -0.05);
      addBox(world, 0.09, 0.08, 9.3, materials.frame, 6.45, 1.9, -0.05);
    }
    // Back-wall wainscot and warm trim.
    addBox(world, 12.7, 0.86, 0.07, materials.woodLight, 0, 0.5, -4.61);
    addBox(world, 12.7, 0.07, 0.11, materials.wood, 0, 0.95, -4.58);
    // Left-wall shelving / credenza.
    addBox(world, 0.45, 1.1, 2.4, materials.wood, -6.24, 0.55, -2.35);
    addBox(world, 0.52, 0.08, 2.5, materials.woodLight, -6.2, 1.14, -2.35);
    for (let i = 0; i < 4; i += 1) {
      addBox(world, 0.36, 0.05, 0.42, i % 2 ? materials.white : materials.cushion, -6.15, 1.22 + (i % 2) * 0.12, -3.18 + i * 0.5, 0.12 * i);
    }
    addBox(world, 0.45, 0.85, 1.55, materials.wood, -6.24, 0.425, 2.85);
    addBox(world, 0.52, 0.07, 1.65, materials.woodLight, -6.2, 0.89, 2.85);
    addPlant(-5.85, 4.0, 1.05);
    addPlant(5.85, -4.05, 1.12);
    addPlant(5.7, 1.2, 0.86);
  }

  function buildScreen() {
    addBox(world, 4.9, 2.25, 0.14, materials.frame, 0, 2.04, -4.6);
    const screenCanvas = document.createElement('canvas');
    screenCanvas.width = 1024;
    screenCanvas.height = 512;
    const screenTexture = new CanvasTexture(screenCanvas);
    screenTexture.colorSpace = SRGBColorSpace;
    const screenMaterial = new MeshStandardMaterial({
      map: screenTexture, emissive: new Color(0xffffff), emissiveIntensity: 0.14, roughness: 0.5,
    });
    addBox(world, 4.58, 1.96, 0.04, screenMaterial, 0, 2.04, -4.51);
    addBox(world, 5.2, 0.06, 0.1, materials.metal, 0, 0.87, -4.54);
    return { canvas: screenCanvas, texture: screenTexture };
  }

  function buildArt() {
    for (const [index, x] of [[0, -4.55], [1, 4.55]]) {
      addBox(world, 1.42, 1.78, 0.08, materials.frame, x, 2.08, -4.61);
      const texture = makeArtTexture(theme, index);
      const material = new MeshBasicMaterial({ map: texture });
      addBox(world, 1.18, 1.52, 0.03, material, x, 2.08, -4.55);
    }
  }

  function buildPendants() {
    for (const x of [-1.8, 0, 1.8]) {
      addCylinder(world, 0.022, 0.022, 1.05, materials.frame, x, 2.86, 0.2, 8);
      addCylinder(world, 0.36, 0.24, 0.28, materials.metal, x, 2.3, 0.2, 18);
      addCylinder(world, 0.26, 0.26, 0.06, materials.lampShade, x, 2.14, 0.2, 18);
    }
  }

  function buildTable() {
    const tableGroup = new Group();
    addBox(tableGroup, 5.2, 0.14, 2.0, materials.wood, 0, 0.79, 0.2);
    addBox(tableGroup, 5.26, 0.035, 2.06, materials.woodLight, 0, 0.875, 0.2);
    for (const x of [-1.85, 0, 1.85]) {
      addBox(tableGroup, 0.24, 0.72, 0.62, materials.frame, x, 0.36, 0.2);
      addBox(tableGroup, 0.52, 0.045, 0.88, materials.dark, x, 0.02, 0.2);
    }
    // Runner, speakerphone puck, notebooks and mugs.
    addBox(tableGroup, 1.85, 0.016, 0.42, materials.cushion, 0, 0.905, 0.2);
    addCylinder(tableGroup, 0.22, 0.24, 0.07, materials.dark, 0, 0.935, 0.2, 20);
    addCylinder(tableGroup, 0.12, 0.12, 0.025, materials.metal, 0, 0.98, 0.2, 20);
    for (const [x, z, rot] of [[-1.35, -0.08, 0.12], [1.35, -0.08, -0.15], [-0.55, 0.62, -0.05], [0.55, 0.62, 0.08]]) {
      addBox(tableGroup, 0.42, 0.022, 0.3, materials.white, x, 0.905, z, rot);
      addBox(tableGroup, 0.26, 0.028, 0.03, materials.metal, x, 0.925, z - 0.05, rot);
    }
    for (const [x, z] of [[-1.95, 0.52], [1.95, 0.52], [-0.95, -0.42]]) {
      addCylinder(tableGroup, 0.08, 0.065, 0.14, materials.white, x, 0.965, z, 14);
      addCylinder(tableGroup, 0.055, 0.055, 0.01, materials.dark, x, 1.04, z, 14);
    }
    addCylinder(tableGroup, 0.16, 0.12, 0.2, materials.pot, 0.92, 0.99, -0.28, 12);
    for (let i = 0; i < 5; i += 1) {
      const leaf = new Mesh(new SphereGeometry(0.13, 8, 6), materials.plant);
      const angle = (i / 5) * Math.PI * 2;
      leaf.scale.set(0.55, 1.25, 0.45);
      leaf.position.set(0.92 + Math.cos(angle) * 0.12, 1.2 + (i % 2) * 0.06, -0.28 + Math.sin(angle) * 0.12);
      tableGroup.add(leaf);
    }
    world.add(tableGroup);
  }

  function createChair(layout, materialsForChair) {
    const group = new Group();
    group.position.set(layout.x, 0, layout.z);
    group.rotation.y = layout.rotation;
    const host = layout.host;
    addBox(group, 0.66, 0.12, 0.66, materials.cushion, 0, 0.49, 0);
    addBox(group, 0.72, 0.1, 0.72, materialsForChair, 0, 0.4, 0);
    addBox(group, host ? 0.78 : 0.66, host ? 1.18 : 0.82, 0.13, materialsForChair, 0, host ? 1.0 : 0.84, -0.32);
    addBox(group, host ? 0.66 : 0.56, host ? 0.9 : 0.6, 0.05, materials.cushion, 0, host ? 1.02 : 0.86, -0.245);
    if (host) {
      addBox(group, 0.86, 0.08, 0.16, materials.metal, 0, 1.64, -0.32);
      addBox(group, 0.72, 0.11, 0.76, materials.hostCushion, 0, 0.5, 0);
    }
    for (const [x, z] of [[-0.27, -0.25], [0.27, -0.25], [-0.27, 0.25], [0.27, 0.25]]) {
      addBox(group, 0.07, 0.42, 0.07, materials.frame, x, 0.21, z);
    }
    if (host) {
      for (const x of [-0.42, 0.42]) {
        addBox(group, 0.08, 0.56, 0.08, materials.frame, x, 0.67, 0.06);
        addBox(group, 0.1, 0.08, 0.58, materials.metal, x, 0.94, 0.02);
      }
    }
    world.add(group);
    return group;
  }

  function buildSeats() {
    const seatGroups = [];
    for (const layout of SEAT_LAYOUT) {
      const chairMat = layout.host ? materials.woodLight : materials.wood;
      createChair(layout, chairMat);
      const ring = new Mesh(new PlaneGeometry(1.25, 1.25), materials.ringBase.clone());
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(layout.x, 0.052, layout.z + 0.02);
      ring.visible = false;
      world.add(ring);

      const marker = new Group();
      marker.position.set(layout.x, 0, layout.z);
      const markerColor = layout.host ? theme.hostMarker : theme.guestMarker;
      const bodyMat = new MeshStandardMaterial({
        color: markerColor, roughness: 0.55, transparent: true, opacity: 0.82,
      });
      const headMat = new MeshStandardMaterial({
        color: 0xf5e6cc, roughness: 0.6, transparent: true, opacity: 0.9,
      });
      const body = new Mesh(new CylinderGeometry(0.18, 0.27, 0.58, 14), bodyMat);
      body.position.y = 1.06;
      const head = new Mesh(new SphereGeometry(0.18, 16, 12), headMat);
      head.position.y = 1.5;
      marker.add(body, head);
      marker.visible = false;
      world.add(marker);
      seatGroups.push({ layout, ring, marker, bodyMat, headMat });
    }
    return seatGroups;
  }

  function buildLounge() {
    if (roomId === 'shared-b') {
      // A small side lounge makes room B visibly distinct from A.
      addBox(world, 1.2, 0.42, 2.35, materials.wood, 5.1, 0.42, 2.95);
      addBox(world, 1.15, 0.18, 2.15, materials.cushion, 5.05, 0.7, 2.95);
      addBox(world, 0.18, 0.82, 2.35, materials.cushion, 5.62, 1.04, 2.95);
      addBox(world, 0.9, 0.07, 1.0, materials.woodLight, 4.1, 0.5, 3.0);
      addCylinder(world, 0.34, 0.3, 0.06, materials.white, 4.1, 0.56, 3.0, 20);
    } else {
      addBox(world, 0.45, 1.45, 1.85, materials.wood, 5.98, 0.73, 2.95);
      for (let i = 0; i < 4; i += 1) {
        addBox(world, 0.34, 0.08, 0.32, i % 2 ? materials.cushion : materials.white, 5.9, 0.52 + i * 0.29, 2.4 + (i % 2) * 0.85, 0.04 * i);
      }
    }
  }

  buildShell();
  buildArt();
  buildPendants();
  buildTable();
  buildLounge();
  const screen = buildScreen();
  const seatGroups = buildSeats();

  const labels = [];
  if (labelsRoot) {
    labelsRoot.innerHTML = '';
    for (const layout of SEAT_LAYOUT) {
      const element = document.createElement('div');
      element.className = 'mr-seat-label';
      element.dataset.seatIndex = String(layout.index);
      const role = document.createElement('span');
      role.className = 'mr-seat-role';
      const name = document.createElement('strong');
      name.className = 'mr-seat-name';
      element.append(role, name);
      labelsRoot.append(element);
      labels.push({ layout, element, role, name });
    }
  }

  let currentRoomId = roomId;
  let currentMeeting = null;
  let currentAvailability = null;
  let currentSource = source;
  let autoTour = false;
  let pulse = false;
  let speakerSeat = null;
  let destroyed = false;
  let dirty = true;
  let lastFrame = 0;
  let phase = 0;

  const cameraTarget = new Vector3(0, 1.02, 0.1);
  const defaultCamera = { yaw: 0.62, pitch: 0.36, distance: 11.8 };
  const cameraState = { yaw: defaultCamera.yaw, pitch: defaultCamera.pitch, distance: defaultCamera.distance };

  function fitDefaultDistance() {
    const width = Math.max(1, canvas.clientWidth || 960);
    const height = Math.max(1, canvas.clientHeight || 600);
    return width / height < 1.12 ? 14.4 : 11.8;
  }

  function updateCamera() {
    const cosPitch = Math.cos(cameraState.pitch);
    camera.position.set(
      cameraTarget.x + cameraState.distance * cosPitch * Math.sin(cameraState.yaw),
      cameraTarget.y + cameraState.distance * Math.sin(cameraState.pitch),
      cameraTarget.z + cameraState.distance * cosPitch * Math.cos(cameraState.yaw),
    );
    camera.lookAt(cameraTarget);
  }

  function drawScreen() {
    const ctx = screen.canvas.getContext('2d');
    if (!ctx) return;
    const width = screen.canvas.width;
    const height = screen.canvas.height;
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, theme.screenA);
    gradient.addColorStop(0.58, theme.screenB);
    gradient.addColorStop(1, '#0b1720');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = `${theme.screenAccent}30`;
    ctx.lineWidth = 2;
    for (let i = 0; i < 9; i += 1) {
      ctx.beginPath();
      ctx.moveTo(0, 70 + i * 52);
      ctx.lineTo(width, 20 + i * 52);
      ctx.stroke();
    }
    ctx.fillStyle = theme.screenAccent;
    ctx.font = '700 28px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('MUSE CREATIVE CAMPUS · 3D 演示会议空间', 54, 76);
    ctx.fillStyle = '#f4fbfa';
    ctx.font = '800 62px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText(roomDef.name, 54, 158);
    ctx.font = '600 28px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = theme.screenAccent;
    ctx.fillText(`${roomDef.theme} · ${currentRoomId}`, 54, 202);

    let headline = '空闲 · 可召开会议';
    let detail = '未选择会议；公开状态来自现有接口。';
    if (currentAvailability?.state === 'occupied') {
      headline = currentMeeting ? '进行中会议' : '占用中 · 未授权内容不显示';
      detail = currentMeeting ? currentMeeting.title : availabilityNote(currentAvailability);
    } else if (currentAvailability?.state === 'unknown') {
      headline = '占用状态待确认';
      detail = availabilityNote(currentAvailability);
    }
    if (currentMeeting) {
      const current = currentTurnInfo(currentMeeting);
      const speaker = currentMeeting.participants.find((person) => person.memberId === current.turn?.memberId);
      headline = currentMeeting.title || '未命名会议';
      detail = current.turn
        ? `${phaseLabel(current.turn.phase)} · ${speaker?.displayName || current.turn.memberId} · ${turnStateLabel(current.turn.state)}`
        : `${meetingStateLabel(currentMeeting.state)} · 全部轮次已记录`;
    }
    ctx.fillStyle = '#eaf6f4';
    ctx.font = '700 42px "Segoe UI", "Microsoft YaHei", sans-serif';
    const headlineLines = wrapCanvasText(ctx, headline, width - 108).slice(0, 2);
    headlineLines.forEach((line, index) => ctx.fillText(line, 54, 276 + index * 48));
    ctx.fillStyle = '#d5e9e6';
    ctx.font = '500 25px "Segoe UI", "Microsoft YaHei", sans-serif';
    const detailLines = wrapCanvasText(ctx, detail, width - 108).slice(0, 2);
    detailLines.forEach((line, index) => ctx.fillText(line, 54, 374 + index * 34));
    ctx.fillStyle = '#f0d7a5';
    ctx.font = '600 22px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText('3D 演示场景 · 非真实监控画面 · 发言与纪要仅来自已授权会议数据', 54, 472);
    screen.texture.needsUpdate = true;
  }

  function updateSeatVisuals() {
    const seats = seatAssignments(currentMeeting);
    const speakerIndex = currentMeeting && currentMeeting.state === 'active'
      ? (() => {
        const current = currentTurnInfo(currentMeeting);
        if (!current.turn) return null;
        const found = seats.find((seat) => seat.memberId === current.turn.memberId);
        return found ? found.index : null;
      })()
      : null;
    speakerSeat = speakerIndex;
    for (const group of seatGroups) {
      const seat = seats[group.layout.index];
      const occupied = Boolean(seat && !seat.empty);
      group.marker.visible = occupied;
      const isCurrent = speakerIndex === group.layout.index;
      group.ring.visible = isCurrent || group.layout.host;
      const ringMaterial = group.ring.material;
      if (group.layout.host && !isCurrent) {
        ringMaterial.opacity = 0.28;
        ringMaterial.color.setHex(theme.ring);
      } else if (isCurrent) {
        ringMaterial.opacity = 0.88;
        ringMaterial.color.setHex(theme.ring);
      }
    }
    pulse = Boolean(!reducedMotion && currentMeeting && currentMeeting.state === 'active'
      && isCurrentTurnRunning(currentMeeting));
    if (labels.length) {
      for (const label of labels) {
        const seat = seats[label.layout.index];
        label.role.textContent = seat.roleLabel;
        label.name.textContent = seat.empty ? (seat.role === 'chair' ? '等待主持人' : '空位') : seat.displayName;
        label.element.classList.toggle('is-host', seat.role === 'chair');
        label.element.classList.toggle('is-empty', Boolean(seat.empty));
        label.element.classList.toggle('is-current', speakerIndex === label.layout.index);
        label.element.classList.toggle('is-speaking', Boolean(pulse && speakerIndex === label.layout.index));
      }
    }
    dirty = true;
  }

  function updateLabels() {
    if (!labels.length) return;
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    const point = new Vector3();
    for (const label of labels) {
      point.set(label.layout.x, label.layout.labelY, label.layout.z).project(camera);
      const visible = point.z > -1 && point.z < 1
        && Math.abs(point.x) < 1.16 && Math.abs(point.y) < 1.16;
      label.element.hidden = !visible;
      if (!visible) continue;
      label.element.style.left = `${(point.x * 0.5 + 0.5) * width}px`;
      label.element.style.top = `${(-point.y * 0.5 + 0.5) * height}px`;
    }
  }

  function resize() {
    const width = Math.max(1, canvas.clientWidth || 1);
    const height = Math.max(1, canvas.clientHeight || 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (!resize.userAdjusted) cameraState.distance = fitDefaultDistance();
    dirty = true;
  }

  function renderFrame(now) {
    if (destroyed) return;
    requestAnimationFrame(renderFrame);
    if (!autoTour && !pulse && !dirty) return;
    if (now - lastFrame < 28) return;
    const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    if (autoTour && !reducedMotion) {
      cameraState.yaw += dt * 0.13;
      dirty = true;
    }
    if (pulse) {
      phase += dt * 4.4;
      const glow = 0.6 + Math.sin(phase) * 0.28;
      for (const group of seatGroups) {
        if (!group.ring.visible) continue;
        if (group.layout.index === speakerSeat) group.ring.material.opacity = Math.max(0.25, glow);
        else if (group.layout.host) group.ring.material.opacity = 0.28;
      }
      dirty = true;
    } else if (!autoTour) {
      for (const group of seatGroups) {
        if (!group.ring.visible) continue;
        if (group.layout.index === speakerSeat) group.ring.material.opacity = 0.88;
        else if (group.layout.host) group.ring.material.opacity = 0.28;
      }
    }
    if (!dirty) return;
    updateCamera();
    renderer.render(scene, camera);
    updateLabels();
    dirty = false;
  }

  // Pointer / wheel / keyboard camera controls.
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  function onPointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    resize.userAdjusted = true;
    canvas.setPointerCapture?.(event.pointerId);
  }
  function onPointerMove(event) {
    if (!dragging) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    cameraState.yaw -= dx * 0.007;
    cameraState.pitch = clamp(cameraState.pitch + dy * 0.005, 0.12, 1.12);
    dirty = true;
  }
  function onPointerUp(event) {
    dragging = false;
    canvas.releasePointerCapture?.(event.pointerId);
  }
  function onWheel(event) {
    event.preventDefault();
    resize.userAdjusted = true;
    cameraState.distance = clamp(cameraState.distance + event.deltaY * 0.004, 6.6, 19);
    dirty = true;
  }
  function onDoubleClick() {
    resetView();
  }
  function onKeyDown(event) {
    const step = 0.12;
    if (event.key === 'ArrowLeft') cameraState.yaw -= step;
    else if (event.key === 'ArrowRight') cameraState.yaw += step;
    else if (event.key === 'ArrowUp') cameraState.pitch = clamp(cameraState.pitch - 0.06, 0.12, 1.12);
    else if (event.key === 'ArrowDown') cameraState.pitch = clamp(cameraState.pitch + 0.06, 0.12, 1.12);
    else if (event.key === '+' || event.key === '=') cameraState.distance = clamp(cameraState.distance - 0.7, 6.6, 19);
    else if (event.key === '-' || event.key === '_') cameraState.distance = clamp(cameraState.distance + 0.7, 6.6, 19);
    else if (event.key === 'r' || event.key === 'R') resetView();
    else return;
    event.preventDefault();
    resize.userAdjusted = true;
    dirty = true;
  }
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('dblclick', onDoubleClick);
  canvas.addEventListener('keydown', onKeyDown);

  function resetView() {
    cameraState.yaw = defaultCamera.yaw;
    cameraState.pitch = defaultCamera.pitch;
    cameraState.distance = fitDefaultDistance();
    resize.userAdjusted = false;
    dirty = true;
  }

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
  }
  window.addEventListener('resize', resize);

  resize();
  updateSeatVisuals();
  drawScreen();
  updateCamera();
  requestAnimationFrame(renderFrame);

  return {
    setMeeting(meeting) {
      currentMeeting = meeting || null;
      updateSeatVisuals();
      drawScreen();
    },
    setAvailability(availability) {
      currentAvailability = availability || null;
      drawScreen();
      dirty = true;
    },
    setSource(nextSource) {
      currentSource = nextSource || null;
      drawScreen();
      dirty = true;
    },
    setAutoTour(enabled) {
      autoTour = Boolean(enabled) && !reducedMotion;
      dirty = true;
    },
    resetView,
    resize,
    getState() {
      return {
        roomId: currentRoomId,
        yaw: cameraState.yaw,
        pitch: cameraState.pitch,
        distance: cameraState.distance,
        autoTour,
        pulse,
        labels: labels.length,
        seats: seatGroups.length,
        source: currentSource,
      };
    },
    dispose() {
      destroyed = true;
      resizeObserver?.disconnect();
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('keydown', onKeyDown);
      scene.traverse((object) => {
        if (object.geometry) object.geometry.dispose?.();
        const list = Array.isArray(object.material) ? object.material : (object.material ? [object.material] : []);
        for (const material of list) {
          material.map?.dispose?.();
          material.dispose?.();
        }
      });
      renderer.dispose?.();
    },
  };
}
