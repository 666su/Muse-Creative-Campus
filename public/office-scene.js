import {
  ACESFilmicToneMapping, AmbientLight, AvatarAnimator, Box3, BoxGeometry, CanvasTexture, Color,
  CylinderGeometry, DirectionalLight, DoubleSide, GLTFLoader, Group, HemisphereLight, InstancedMesh,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, RepeatWrapping,
  Scene, SphereGeometry, SRGBColorSpace, Vector3, WebGLRenderer, loadAvatar, loadClipSet,
} from './vendor/office-three.js';
import { TOWER_FLOOR_HEIGHT, towerFloorBases, towerShellBounds } from './office-geometry.js';

const assets = new URL('./assets/rocketbox/', import.meta.url).href;
const furnitureBase = new URL('./assets/furniture/', import.meta.url).href;
const models = ['Business_Female_01', 'Business_Male_01', 'Business_Female_04', 'Business_Male_04'];
const statusColors = {
  ready: 0x5bcdb0, busy: 0x6fa7fa, running: 0x6fa7fa, leased: 0x6fa7fa, queued: 0x8aa9d6,
  uncertain: 0xf0a24a, offline: 0x7d8997, unknown: 0x7d8997, disabled: 0x90717a,
};
const markerColors = {
  ready: 0x5bcdb0, busy: 0x6fa7fa, running: 0x6fa7fa, leased: 0x6fa7fa, queued: 0x8aa9d6,
  uncertain: 0xf0a24a, offline: 0x7d8997, unknown: 0x7d8997, disabled: 0x90717a,
};
const TALENT_MARKER = 0xf0b354;
const isTalentPerson = person => Boolean(person?.inTalentPool || person?.pool || person?.kind === 'talent');
const personMarkerColor = person => isTalentPerson(person) ? TALENT_MARKER : (markerColors[person.status] ?? markerColors.offline);
const personAnchor = person => {
  const talent = isTalentPerson(person);
  return [person.avatarX ?? (talent ? person.x : person.x + .5), person.avatarZ ?? (talent ? person.z : person.z + .9)];
};
const LOBBY = { x: 0, z: -5, width: 18, depth: 10 };
const FURNITURE = {
  desk: { file: 'desk.glb', targetWidth: 1.6 },
  chair: { file: 'chairDesk.glb', targetHeight: 0.95 },
  sofa: { file: 'loungeDesignSofa.glb', targetWidth: 2.25 },
  bookcase: { file: 'bookcaseOpenLow.glb', targetHeight: 1.35 },
  lamp: { file: 'lampRoundFloor.glb', targetHeight: 1.62 },
  plant: { file: 'pottedPlant.glb', targetHeight: 1.05 },
};
const roomCarpetColors = [0x4b6764, 0x4f6076, 0x746857, 0x56647a, 0x6b5b68, 0x4d6a72];
const IDLE_CLIPS = ['idle', 'idle_breathe', 'idle_look_around'];

function hashText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const unitHash = text => hashText(text) / 4294967296;
const clampValue = (value, min, max) => Math.max(min, Math.min(max, value));

function woodTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  const plank = 48;
  for (let row = 0; row < 512 / plank; row++) {
    const shade = 152 + ((row * 37) % 25);
    ctx.fillStyle = `rgb(${shade + 18},${shade - 14},${shade - 48})`;
    ctx.fillRect(0, row * plank, 512, plank);
    ctx.fillStyle = '#4a2f1e45';
    ctx.fillRect(0, row * plank, 512, 2);
    const offset = (row * 173) % 512;
    ctx.fillStyle = '#4a2f1e38';
    ctx.fillRect(offset, row * plank, 2, plank);
    for (let i = 0; i < 7; i++) {
      const y = row * plank + 7 + i * 5 + ((row * 13 + i * 29) % 3);
      ctx.strokeStyle = i % 2 ? '#3e281a1c' : '#ffe0b71c';
      ctx.beginPath();
      for (let x = 0; x <= 512; x += 16) {
        const yy = y + Math.sin((x + row * 41) / 57 + i) * 1.6;
        if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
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

function weaveTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#b9b9b9';
  ctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 4) {
    for (let x = 0; x < 128; x += 4) {
      const light = ((x / 4 + y / 4) % 2) ? 196 : 164;
      ctx.fillStyle = `rgb(${light},${light},${light})`;
      ctx.fillRect(x, y, 3, 3);
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.repeat.set(2.2, 2.2);
  return texture;
}

function screenTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 320;
  const ctx = canvas.getContext('2d');
  const bg = ctx.createLinearGradient(0, 0, 768, 320);
  bg.addColorStop(0, '#122c3b');
  bg.addColorStop(.55, '#1c5660');
  bg.addColorStop(1, '#0f1d2a');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 768, 320);
  ctx.strokeStyle = '#8fd4cd33';
  ctx.lineWidth = 1;
  for (let i = 0; i < 8; i++) {
    ctx.beginPath();
    ctx.moveTo(0, 40 + i * 36);
    ctx.lineTo(768, 8 + i * 36);
    ctx.stroke();
  }
  ctx.fillStyle = '#e8f7f3';
  ctx.font = '700 150px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('MCC', 384, 190);
  ctx.fillStyle = '#9edbd2';
  ctx.font = '600 32px "Segoe UI", Arial, sans-serif';
  ctx.fillText('CLOUD OFFICE', 384, 252);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function shadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  gradient.addColorStop(0, '#1516198c');
  gradient.addColorStop(1, '#15161900');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return new CanvasTexture(canvas);
}

function signCanvasTexture(spec = {}) {
  const canvas = document.createElement('canvas');
  const W = 1024;
  const planeAspect = spec.width > 0 && spec.height > 0 ? spec.width / spec.height : 4;
  const H = Math.max(128, Math.min(384, Math.round(W / planeAspect)));
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext && canvas.getContext('2d');
  if (!ctx) return null;
  const tones = {
    public: ['#f0b354', '#3a2b16'],
    brand: ['#5bcdb0', '#12332f'],
    direct: ['#8fb8e0', '#182b3d'],
    manager: ['#e7b05c', '#33261a'],
  };
  const [accent, accentInk] = tones[spec.tone] || tones.brand;
  const gradient = ctx.createLinearGradient(0, 0, W, H);
  gradient.addColorStop(0, '#10232f');
  gradient.addColorStop(1, '#0b171f');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(220, 244, 248, 0.22)';
  ctx.lineWidth = Math.max(4, H * 0.022);
  ctx.strokeRect(3, 3, W - 6, H - 6);
  const kicker = String(spec.kicker || '').trim();
  const kickerWidth = kicker ? Math.min(H * 0.86, 210) : 0;
  if (kicker) {
    const pad = Math.max(10, H * 0.08);
    ctx.fillStyle = accent;
    ctx.fillRect(pad, pad, kickerWidth, H - pad * 2);
    ctx.fillStyle = accentInk;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let kSize = Math.min(H * 0.56, 104);
    ctx.font = `700 ${kSize}px "Microsoft YaHei", "PingFang SC", Arial, sans-serif`;
    while (kSize > 28 && ctx.measureText(kicker).width > kickerWidth - pad * 3) {
      kSize -= 4;
      ctx.font = `700 ${kSize}px "Microsoft YaHei", "PingFang SC", Arial, sans-serif`;
    }
    ctx.fillText(kicker, pad + kickerWidth / 2, H * 0.5 + kSize * 0.04);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const textX = kicker ? kickerWidth + Math.max(22, H * 0.12) : Math.max(24, H * 0.1);
  const maxWidth = W - textX - 30;
  {
    let title = String(spec.title || '');
    let size = H * 0.36;
    const setFont = () => {
      ctx.font = `700 ${size}px "Microsoft YaHei", "PingFang SC", Arial, sans-serif`;
    };
    setFont();
    while (size > 18 && ctx.measureText(title).width > maxWidth) {
      size -= 3;
      setFont();
    }
    while (title.length > 2 && ctx.measureText(title).width > maxWidth) title = title.slice(0, -2) + '…';
    ctx.fillStyle = '#f1fbfd';
    ctx.fillText(title, textX, H * 0.52);
  }
  {
    let subtitle = String(spec.subtitle || '');
    if (subtitle) {
      let size = H * 0.17;
      const setFont = () => {
        ctx.font = `500 ${size}px "Microsoft YaHei", "PingFang SC", Arial, sans-serif`;
      };
      setFont();
      while (size > 13 && ctx.measureText(subtitle).width > maxWidth) {
        size -= 2;
        setFont();
      }
      while (subtitle.length > 2 && ctx.measureText(subtitle).width > maxWidth) subtitle = subtitle.slice(0, -2) + '…';
      ctx.fillStyle = '#b9d6e0';
      ctx.fillText(subtitle, textX, H * 0.84);
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function createOfficeScene(canvas, invalidate) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  const world = new Scene();
  const camera = new PerspectiveCamera(45, 1, 0.1, 10000);
  const sky = new HemisphereLight(0xf0f6ff, 0x9b8774, 1.7);
  const sun = new DirectionalLight(0xfff0dc, 2.05);
  sun.position.set(-9, 18, 11);
  const fill = new DirectionalLight(0xbdd6f2, 0.55);
  fill.position.set(11, 10, -9);
  world.add(sky, sun, fill, new AmbientLight(0xffffff, 0.18));

  const box = new BoxGeometry(1, 1, 1);
  const cylinder = new CylinderGeometry(0.5, 0.5, 1, 16);
  const leaf = new SphereGeometry(0.5, 10, 7);
  const plane = new PlaneGeometry(1, 1);
  const markerHeadGeometry = new SphereGeometry(0.5, 8, 6);
  const floorMap = woodTexture();
  const weaveMap = weaveTexture();
  const shadowMap = shadowTexture();
  const screenMap = screenTexture();
  const material = (color, roughness = .8, extra = {}) => new MeshStandardMaterial({ color, roughness, ...extra });
  const base = material(0x252e35, .9);
  const floorWood = new MeshStandardMaterial({ map: floorMap, roughness: .62 });
  const frame = material(0x2b3a42, .52, { metalness: .15 });
  const frameDark = material(0x1b262d, .65);
  const towerMetal = material(0x26333b, .42, { metalness: .35 });
  const towerChrome = material(0xa8bcc3, .28, { metalness: .55 });
  const plazaStone = material(0x9aa4a4, .82);
  const plazaDark = material(0x52636b, .78);
  const facadeGlass = new MeshStandardMaterial({ color: 0xa8d7e0, transparent: true, opacity: .075, roughness: .06, metalness: .12, side: DoubleSide, depthWrite: false });
  const facadeGlassWarm = new MeshStandardMaterial({ color: 0xf1d698, transparent: true, opacity: .065, roughness: .12, side: DoubleSide, depthWrite: false });
  const roofGreen = material(0x587b5e, .9);
  const soil = material(0x4b3c31, .95);
  const wood = material(0x9c6a45, .62);
  const woodLight = material(0xc79a6e, .58);
  const wall = material(0xe7e2d7, .9);
  const wallWarm = material(0xd8cdbd, .92);
  const ceiling = material(0xf1ede5, .95);
  const white = material(0xeeeae0, .82);
  const fabric = material(0x355c5a, .95);
  const fabricBlue = material(0x4c6685, .95);
  const metal = material(0x17232d, .45, { metalness: .35 });
  const glass = new MeshStandardMaterial({ color: 0x9ccbd8, transparent: true, opacity: .23, roughness: .12, metalness: 0, side: DoubleSide, depthWrite: false });
  const glassDark = new MeshStandardMaterial({ color: 0x6e9caa, transparent: true, opacity: .26, roughness: .1, side: DoubleSide, depthWrite: false });
  const plantLeaves = material(0x3b684a, .9);
  const monitor = new MeshBasicMaterial({ color: 0x4d879c });
  const screenLine = new MeshBasicMaterial({ color: 0xc7e6df });
  const screenGlow = new MeshBasicMaterial({ map: screenMap });
  const shadow = new MeshBasicMaterial({ map: shadowMap, transparent: true, depthWrite: false });
  const warmGlow = new MeshBasicMaterial({ color: 0xffd993 });
  const markerMaterial = new MeshBasicMaterial({ color: 0xffffff });
  const carpetMaterials = roomCarpetColors.map(color => new MeshStandardMaterial({ color, roughness: .96, map: weaveMap }));
  const statusMaterials = new Map(Object.entries(statusColors).map(([state, color]) => [state, new MeshBasicMaterial({ color })]));
  const instWood = material(0x9a6a46, .7);
  const instFrame = material(0x25333b, .65);
  const instChair = material(0x3c4d58, .92);
  const instMonitor = new MeshBasicMaterial({ color: 0x5b9caf });
  const instMarkerBase = new MeshBasicMaterial({ color: 0x1a2a33 });
  const talentCarpet = new MeshStandardMaterial({ color: 0xa97943, roughness: .9, map: weaveMap });
  const talentGlow = new MeshBasicMaterial({ color: 0xffc56b });
  const talentRing = new MeshBasicMaterial({ color: 0xffcf7a });

  const staticWorld = new Group();
  const staff = new Group();
  world.add(staticWorld, staff);
  // Builders write into `layer`: one child group per stacked floor, or the
  // static world for site/roof pieces. `floorBases` is presentation-only.
  let layer = staticWorld;
  let floorLayers = new Map();
  let floorBases = new Map();
  let elevatorCars = [];
  const people = new Map();
  const prototypes = new Map();
  const clips = new Map();
  const furniture = new Map();
  let furnitureVersion = 0;
  let floorPlan = null;
  let width, height, ratio;
  let disposed = false;
  let previousTime = 0;
  let markerPillars = null;
  let markerHeads = null;
  let markerIndex = new Map();
  let markerPoolCount = 0;
  let markerStateSignature = '';
  let instancedMeshes = [];
  let signSurfaces = [];
  let floorSlabMaterials = [];

  function clearSignSurfaces() {
    for (const item of signSurfaces) {
      try { item.material?.dispose?.(); } catch { /* ignore */ }
      try { item.texture?.dispose?.(); } catch { /* ignore */ }
    }
    signSurfaces = [];
  }

  function clearFloorSlabs() {
    for (const item of floorSlabMaterials) {
      try { item.material?.dispose?.(); } catch { /* ignore */ }
      try { item.map?.dispose?.(); } catch { /* ignore */ }
    }
    floorSlabMaterials = [];
  }

  function addSignBoard(sign, tone = 'brand') {
    if (!sign || !sign.title) return;
    const texture = signCanvasTexture({ ...sign, tone });
    if (!texture) return;
    const material = new MeshBasicMaterial({ map: texture, side: DoubleSide });
    const frameDepth = .12;
    mesh(layer, box, frameDark, sign.x, sign.y, sign.z, sign.width + .26, sign.height + .18, frameDepth);
    // Text is readable from BOTH sides: front plane faces +Z, back plane is
    // rotated 180 degrees so a camera on either side sees a proper sign face
    // instead of the dark frame back.
    const front = new Mesh(plane, material);
    front.position.set(sign.x, sign.y, sign.z + frameDepth / 2 + .008);
    front.scale.set(sign.width, sign.height, 1);
    layer.add(front);
    const back = new Mesh(plane, material);
    back.position.set(sign.x, sign.y, sign.z - frameDepth / 2 - .008);
    back.scale.set(sign.width, sign.height, 1);
    back.rotation.y = Math.PI;
    layer.add(back);
    signSurfaces.push({ material, texture });
  }

  function mesh(parent, geometry, surface, x, y, z, w, h, d) {
    const item = new Mesh(geometry, surface);
    item.position.set(x, y, z);
    item.scale.set(w, h, d);
    parent.add(item);
    return item;
  }

  function addShadow(x, z, w, d) {
    const item = mesh(layer, plane, shadow, x, .065, z, w, d, 1);
    item.rotation.x = -Math.PI / 2;
    return item;
  }

  function prepareFurniture(name, gltf) {
    const spec = FURNITURE[name];
    const source = gltf.scene;
    const bounds = new Box3().setFromObject(source);
    const size = bounds.getSize(new Vector3());
    const scale = spec.targetHeight ? spec.targetHeight / Math.max(.001, size.y) : spec.targetWidth / Math.max(.001, size.x);
    source.scale.setScalar(scale);
    source.position.set(-((bounds.min.x + bounds.max.x) / 2) * scale, -bounds.min.y * scale, -((bounds.min.z + bounds.max.z) / 2) * scale);
    source.updateMatrixWorld(true);
    source.traverse(item => {
      if (!item.isMesh) return;
      const surfaces = Array.isArray(item.material) ? item.material : [item.material];
      for (const surface of surfaces) {
        if (!surface) continue;
        if (name === 'lamp' && surface.name === 'lamp' && surface.emissive) {
          surface.emissive.set(0xffd28a);
          surface.emissiveIntensity = 1.3;
        }
        if ((surface.name === 'metal' || surface.name === 'metalMedium') && 'metalness' in surface) {
          surface.metalness = .32;
          surface.roughness = .46;
        }
      }
    });
    const wrapper = new Group();
    wrapper.add(source);
    return wrapper;
  }

  function loadFurniture() {
    const loader = new GLTFLoader();
    for (const [name, spec] of Object.entries(FURNITURE)) {
      loader.load(furnitureBase + spec.file, gltf => {
        if (disposed) return;
        try {
          furniture.set(name, prepareFurniture(name, gltf));
          furnitureVersion++;
          invalidate();
        } catch (error) {
          console.warn('Could not prepare furniture', name, error);
        }
      }, undefined, error => {
        if (!disposed) console.warn('Could not load furniture', name, error);
      });
    }
  }

  function placeFurniture(name, x, z, rotation = 0, scale = 1) {
    const prototype = furniture.get(name);
    if (!prototype) return false;
    const item = prototype.clone(true);
    item.position.set(x, 0, z);
    item.rotation.y = rotation;
    if (scale !== 1) item.scale.setScalar(scale);
    layer.add(item);
    return true;
  }

  function plantFallback(x, z, scale = 1) {
    mesh(layer, cylinder, white, x, .24 * scale, z, .55 * scale, .48 * scale, .55 * scale);
    mesh(layer, cylinder, wood, x, .66 * scale, z, .075 * scale, .74 * scale, .075 * scale);
    for (let i = 0; i < 6; i++) {
      const angle = i * 2.4;
      const item = mesh(layer, leaf, plantLeaves, x + Math.sin(angle) * .30 * scale,
        .74 * scale + i * .105 * scale, z + Math.cos(angle) * .30 * scale,
        .30 * scale, .57 * scale, .16 * scale);
      item.rotation.set(.65, angle, .5);
    }
  }

  function addPlant(x, z, scale = 1) {
    if (!placeFurniture('plant', x, z, 0, scale)) plantFallback(x, z, scale);
  }

  function addLamp(x, z) {
    if (!placeFurniture('lamp', x, z)) {
      mesh(layer, cylinder, metal, x, .75, z, .12, 1.5, .12);
      mesh(layer, cylinder, warmGlow, x, 1.56, z, .34, .34, .34);
      mesh(layer, cylinder, frameDark, x, .04, z, .52, .08, .52);
    }
  }

  function addChair(x, z, rotation) {
    if (!placeFurniture('chair', x, z, rotation)) {
      const seat = mesh(layer, box, fabric, x, .42, z, .46, .12, .44);
      seat.rotation.y = rotation;
      const back = mesh(layer, box, fabric, x - Math.sin(rotation) * .24, .73, z - Math.cos(rotation) * .24, .46, .44, .09);
      back.rotation.y = rotation;
      mesh(layer, cylinder, metal, x, .21, z, .08, .42, .08);
    }
  }

  function buildLobby() {
    addShadow(0, -5.7, 9.2, 4.4);
    mesh(layer, box, carpetMaterials[4], 0, .03, -5.7, 9.6, .035, 4.8);
    addShadow(6.2, -3.3, 4.6, 4.9);
    mesh(layer, box, carpetMaterials[1], 6.2, .034, -3.3, 4.6, .035, 4.9);

    // Lobby back wall with a centred brand screen, wood accents and a glass side wall.
    mesh(layer, box, wallWarm, 0, 1.45, -9.93, 18, 2.9, .15);
    mesh(layer, box, wood, 0, .38, -9.82, 18, .76, .07);
    mesh(layer, box, frameDark, 0, .79, -9.78, 18, .07, .08);
    mesh(layer, box, frameDark, 0, 2.76, -9.82, 18, .08, .10);
    for (const x of [-7.2, -5.7, 5.7, 7.2]) {
      mesh(layer, box, wood, x, 1.52, -9.8, .34, 2.4, .07);
    }
    mesh(layer, box, frameDark, 0, 1.83, -9.76, 5.46, 2.10, .13);
    mesh(layer, box, screenGlow, 0, 1.83, -9.68, 5.18, 1.82, .04);
    for (const angle of [-1, 1]) {
      const side = mesh(layer, box, glass, angle * 9, 1.42, -5, .06, 2.7, 10);
      side.material = glass;
    }
    for (const z of [-10, -6.67, -3.33, 0]) {
      for (const x of [-9, 9]) {
        mesh(layer, box, frame, x, 1.42, z, .09, 2.78, .09);
      }
    }
    for (const x of [-9, 9]) {
      mesh(layer, box, frame, x, 2.74, -5, .12, .08, 10);
      mesh(layer, box, frame, x, .08, -5, .12, .08, 10);
    }
    mesh(layer, box, white, 0, 3.07, -9.86, 18, .18, .28);
    mesh(layer, box, warmGlow, 0, 3.02, -9.72, 18, .035, .035);

    // Meeting table and chairs.
    mesh(layer, box, wood, 0, .78, -5.7, 5.4, .13, 2.1);
    mesh(layer, box, woodLight, 0, .86, -5.7, 5.42, .035, 2.12);
    for (const x of [-1.9, 0, 1.9]) {
      mesh(layer, box, frameDark, x, .39, -5.7, .22, .78, .62);
      addShadow(x, -5.7, 1.2, .95);
    }
    addChair(-3.08, -5.7, Math.PI / 2);
    addChair(3.08, -5.7, -Math.PI / 2);
    for (const x of [-1.65, 0, 1.65]) addChair(x, -4.18, Math.PI);
    for (const x of [-1.15, 1.15]) addChair(x, -7.22, 0);
    // A few objects on the meeting table.
    mesh(layer, box, frameDark, -.7, .95, -5.7, .08, .16, .08);
    mesh(layer, box, monitor, -.7, 1.04, -5.7, .58, .35, .035);
    mesh(layer, box, white, .95, .89, -5.7, .42, .02, .28);

    // Right-hand lounge corner.
    if (!placeFurniture('sofa', 7.25, -3.3, -Math.PI / 2)) {
      const sofa = mesh(layer, box, fabricBlue, 7.25, .45, -3.3, 2.2, .62, .86);
      mesh(layer, box, fabricBlue, 7.68, .78, -3.3, .16, .5, 2.2);
    }
    mesh(layer, box, woodLight, 5.45, .40, -3.3, 1.25, .08, .78);
    mesh(layer, box, frameDark, 5.45, .21, -3.3, .65, .38, .56);
    mesh(layer, box, white, 5.45, .51, -3.3, .5, .05, .32);
    addLamp(8.25, -1.35);
    addPlant(8.2, -5.35, 1.15);
    if (!placeFurniture('bookcase', 8.36, -7.85, -Math.PI / 2)) {
      mesh(layer, box, wood, 8.36, .7, -7.85, .28, 1.35, 1.15);
    }

    // Left-hand reading / storage corner.
    if (!placeFurniture('bookcase', -8.36, -3.05, Math.PI / 2)) {
      mesh(layer, box, wood, -8.36, .7, -3.05, .28, 1.35, 1.15);
    }
    if (!placeFurniture('bookcase', -8.36, -5.6, Math.PI / 2)) {
      mesh(layer, box, wood, -8.36, .7, -5.6, .28, 1.35, 1.15);
    }
    addLamp(-7.9, -1.15);
    addPlant(-8.15, -8.35, 1.15);
    // Low credenza / reception piece near the entrance.
    mesh(layer, box, wood, -5.1, .46, -1.25, 2.4, .76, .62);
    mesh(layer, box, frameDark, -5.1, .88, -1.25, 2.46, .06, .68);
    addPlant(-3.75, -1.25, .92);
    // Public-floor wayfinding: shared meeting room + shared account-station entrance.
    addSignBoard({ kicker: '1F', title: '共享会议区', subtitle: 'shared-a / shared-b', x: 0, y: 3.36, z: -9.55, width: 7.4, height: 1.15 }, 'public');
    mesh(layer, box, frameDark, 4.55, .45, -8.62, 2.7, .9, .5);
    mesh(layer, box, woodLight, 4.55, .92, -8.62, 2.8, .07, .58);
    addSignBoard({ kicker: '1F', title: '共享账号站', subtitle: '公共账号入口', x: 4.55, y: 1.66, z: -8.56, width: 2.9, height: .98 }, 'public');
    // Runner between the lobby and the department rooms.
    mesh(layer, box, carpetMaterials[0], 0, .032, 1.65, 2.35, .03, 2.55);
    addPlant(-8.2, .9, .95);
    addPlant(8.2, .9, .95);
  }

  function buildTalentHall(room) {
    const halfWidth = room.width / 2, halfDepth = room.depth / 2;
    const back = room.z - halfDepth, front = room.z + halfDepth;
    addShadow(room.x, room.z, room.width * .94, room.depth * .88);
    mesh(layer, box, talentCarpet, room.x, .028, room.z, room.width - .42, .04, room.depth - .42);
    mesh(layer, box, frameDark, room.x, .045, room.z, room.width - .34, .022, room.depth - .34);
    mesh(layer, box, talentCarpet, room.x, .056, room.z, room.width - .48, .024, room.depth - .48);
    for (const side of [-1, 1]) {
      mesh(layer, box, wallWarm, room.x + side * halfWidth, .52, room.z, .14, 1.04, room.depth);
      mesh(layer, box, wood, room.x + side * halfWidth, 1.08, room.z, .22, .08, room.depth);
      mesh(layer, box, frameDark, room.x + side * halfWidth, .05, room.z, .2, .1, room.depth);
    }
    mesh(layer, box, wallWarm, room.x, .55, back, room.width, 1.1, .16);
    mesh(layer, box, wood, room.x, 1.14, back + .07, room.width, .08, .12);
    mesh(layer, box, frameDark, room.x, 2.45, back, room.width, .22, .18);
    addSignBoard(room.sign || {
      kicker: '1F', title: '人才市场', subtitle: `${room.count} 位待聘（非在岗）`,
      x: room.x, y: 3.35, z: back + .36, width: Math.min(18, room.width * .56), height: 1.35,
    }, 'public');
    const doorWidth = Math.min(14, room.width * .35);
    mesh(layer, box, wood, room.x, .09, front - .35, doorWidth, .1, .28);
    mesh(layer, box, talentGlow, room.x, .155, front - .35, doorWidth * .82, .025, .08);
    addPlant(room.x - halfWidth + .9, front - .8, 1.05);
    addPlant(room.x + halfWidth - .9, front - .8, 1.05);
    // A small waiting lounge at the front of the hall keeps a sparse talent
    // pool from reading as an empty parking lot, without inventing candidates.
    const poolRows = Math.max(1, Math.ceil((room.count || 0) / 12));
    if (room.depth - poolRows * 2 > 4) {
      for (const side of [-1, 1]) {
        const lx = room.x + side * (halfWidth - 3.6);
        const lz = front - 1.25;
        if (!placeFurniture('sofa', lx, lz, Math.PI, .78)) {
          mesh(layer, box, fabricBlue, lx, .43, lz, 1.7, .55, .78);
          mesh(layer, box, fabricBlue, lx, .74, lz + .34, 1.7, .42, .16);
        }
        mesh(layer, box, woodLight, lx, .42, lz - .92, 1.25, .08, .66);
        mesh(layer, box, frameDark, lx, .21, lz - .92, .55, .40, .45);
        mesh(layer, box, white, lx, .49, lz - .92, .40, .035, .26);
      }
    }
  }

  function buildManagerRoom(room) {
    const halfWidth = room.width / 2, halfDepth = room.depth / 2;
    const back = room.z - halfDepth, front = room.z + halfDepth;
    addShadow(room.x, room.z, room.width * .86, room.depth * .82);
    mesh(layer, box, carpetMaterials[2], room.x, .028, room.z, room.width - .36, .04, room.depth - .36);
    mesh(layer, box, frameDark, room.x, .045, room.z, room.width - .28, .022, room.depth - .28);
    mesh(layer, box, carpetMaterials[2], room.x, .056, room.z, room.width - .42, .024, room.depth - .42);
    // Solid warm back wall with wood panelling distinguishes the manager room.
    mesh(layer, box, wallWarm, room.x, .55, back, room.width, 1.1, .16);
    mesh(layer, box, wood, room.x, 1.14, back + .07, room.width, .08, .12);
    mesh(layer, box, wallWarm, room.x, 1.94, back, room.width, 1.5, .12);
    mesh(layer, box, frameDark, room.x, 2.72, back + .02, room.width, .08, .13);
    for (const side of [-1, 1]) {
      mesh(layer, box, wallWarm, room.x + side * halfWidth, .58, room.z, .14, 1.16, room.depth);
      mesh(layer, box, wood, room.x + side * halfWidth, 1.18, room.z, .22, .08, room.depth);
      mesh(layer, box, frameDark, room.x + side * halfWidth, .05, room.z, .2, .1, room.depth);
      mesh(layer, box, wood, room.x + side * (halfWidth - .82), 1.42, back + .16, .36, 2.2, .12);
    }
    // Front portal door frames the separate personal-office destination.
    const doorWidth = Math.min(2.8, room.width * .44);
    mesh(layer, box, frameDark, room.x, 1.25, front - .12, doorWidth + .32, 2.5, .2);
    mesh(layer, box, wood, room.x, 1.22, front - .01, doorWidth, 2.24, .16);
    mesh(layer, box, warmGlow, room.x, 1.34, front + .09, doorWidth * .55, .08, .05);
    mesh(layer, box, wood, room.x, .78, room.z - .35, Math.min(4.1, room.width - 2.1), .13, 1.6);
    mesh(layer, box, woodLight, room.x, .86, room.z - .35, Math.min(4.18, room.width - 2.02), .035, 1.68);
    mesh(layer, box, frameDark, room.x - 1.1, .39, room.z - .35, .26, .78, 1.1);
    mesh(layer, box, frameDark, room.x + 1.1, .39, room.z - .35, .26, .78, 1.1);
    addChair(room.x, room.z + .95, Math.PI);
    addLamp(room.x - halfWidth + .72, room.z - halfDepth + .82);
    addPlant(room.x + halfWidth - .72, room.z - halfDepth + .82, 1.05);
    addSignBoard(room.sign || {
      kicker: room.floorCode || '', title: room.name,
      subtitle: room.managerRoom?.vacant ? (room.managerRoom.note || '未指定') : (room.managerRoom?.displayName || ''),
      x: room.x, y: 3.22, z: back + .36, width: Math.min(room.width * .84, 6.8), height: .98,
    }, 'manager');
  }

  function buildRoom(room, index) {
    const halfWidth = room.width / 2, halfDepth = room.depth / 2;
    const back = room.z - halfDepth, front = room.z + halfDepth;
    const carpet = carpetMaterials[(room.carpetIndex ?? index) % carpetMaterials.length];
    mesh(layer, box, carpet, room.x, .028, room.z, room.width - .42, .04, room.depth - .42);
    mesh(layer, box, frameDark, room.x, .045, room.z, room.width - .34, .022, room.depth - .34);
    mesh(layer, box, carpet, room.x, .056, room.z, room.width - .48, .024, room.depth - .48);

    // Back window wall.
    mesh(layer, box, wallWarm, room.x, .42, back, room.width, .84, .14);
    mesh(layer, box, wood, room.x, .88, back + .07, room.width, .08, .12);
    mesh(layer, box, wall, room.x, 2.77, back, room.width, .28, .14);
    mesh(layer, box, glass, room.x, 1.82, back + .02, room.width - .12, 1.76, .04);
    const bays = Math.max(3, Math.round(room.width / 2.25));
    for (let bay = 0; bay <= bays; bay++) {
      const x = room.x - room.width / 2 + bay * (room.width / bays);
      mesh(layer, box, frameDark, x, 1.82, back + .06, .065, 1.82, .09);
    }
    mesh(layer, box, frameDark, room.x, 2.70, back + .06, room.width, .065, .09);
    mesh(layer, box, frameDark, room.x, .93, back + .06, room.width, .065, .09);

    // Low side partitions keep the room open to the camera while defining its edge.
    for (const side of [-1, 1]) {
      mesh(layer, box, wall, room.x + side * halfWidth, .62, room.z, .13, 1.24, room.depth);
      mesh(layer, box, wood, room.x + side * halfWidth, 1.27, room.z, .21, .07, room.depth);
      mesh(layer, box, frameDark, room.x + side * halfWidth, .05, room.z, .2, .1, room.depth);
    }
    // Whiteboard on the back wall, clear of the desks.
    const boardX = room.x + room.width / 2 - 2.2;
    mesh(layer, box, frameDark, boardX, 1.74, back + .12, 2.5, 1.24, .06);
    mesh(layer, box, white, boardX, 1.74, back + .16, 2.32, 1.06, .02);
    mesh(layer, box, frame, boardX, 2.39, back + .18, 2.38, .04, .04);
    // A slim shelf with a small plant or lamp at the front edge.
    const shelfX = room.x - room.width / 2 + 1.05;
    mesh(layer, box, wood, shelfX, .72, front - .46, 1.65, .08, .52);
    mesh(layer, box, wood, shelfX, .37, front - .28, .08, .68, .08);
    mesh(layer, box, wood, shelfX, .37, front - .66, .08, .68, .08);
    addLamp(room.x - halfWidth + .62, front - .78);
    addPlant(room.x + halfWidth - .62, front - .78, 1.18);
    if (index % 2 === 0) addPlant(room.x + halfWidth - .62, back + .68, 1.0);
    if (!placeFurniture('bookcase', room.x - halfWidth + .52, back + 3.2, Math.PI / 2)) {
      mesh(layer, box, wood, room.x - halfWidth + .52, .68, back + 3.2, .7, 1.35, 1.25);
    }
    addSignBoard(room.sign || {
      kicker: room.floorCode || '', title: room.name, subtitle: '',
      x: room.x, y: 3.12, z: back + .36, width: Math.min(room.width * .58, 5.2), height: .7,
    }, room.kind === 'direct' ? 'direct' : 'brand');
    addShadow(room.x, room.z, room.width * .86, room.depth * .82);
  }

  function buildFlexZone(x, z, index) {
    const palette = index % 2 === 0 ? carpetMaterials[2] : carpetMaterials[5];
    addShadow(x, z, 8.6, 5.8);
    mesh(layer, box, palette, x, .032, z, 8.8, .035, 5.8);
    if (!placeFurniture('sofa', x - 2.1, z + 1.65, 0)) {
      mesh(layer, box, fabricBlue, x - 2.1, .45, z + 1.65, 2.2, .62, .86);
    }
    if (!placeFurniture('sofa', x - 2.1, z - 1.55, Math.PI)) {
      mesh(layer, box, fabricBlue, x - 2.1, .45, z - 1.55, 2.2, .62, .86);
    }
    mesh(layer, box, woodLight, x - 2.1, .40, z + .05, 1.8, .08, .8);
    mesh(layer, box, frameDark, x - 2.1, .21, z + .05, .9, .38, .55);
    mesh(layer, box, white, x - 2.1, .51, z + .05, .65, .05, .32);
    if (!placeFurniture('bookcase', x + 3.0, z - 1.85, -Math.PI / 2)) {
      mesh(layer, box, wood, x + 3.0, .68, z - 1.85, .7, 1.35, 1.25);
    }
    addLamp(x + 3.25, z + 1.95);
    addPlant(x + 3.1, z + .7, 1.15);
    addPlant(x + .1, z - 2.25, 1.05);
  }

  function addTree(x, z, scale = 1) {
    const y = -.40;
    mesh(staticWorld, cylinder, soil, x, y + .18 * scale, z, 1.5 * scale, .36 * scale, 1.5 * scale);
    mesh(staticWorld, cylinder, wood, x, y + 1.35 * scale, z, .17 * scale, 2.7 * scale, .17 * scale);
    const crown = [
      [0, 2.55, 0, 1.15], [-.52, 2.25, .12, .78], [.50, 2.30, -.12, .82],
      [.12, 3.10, .05, .78], [-.15, 2.80, -.38, .72],
    ];
    for (const [dx, dy, dz, size] of crown) {
      mesh(staticWorld, leaf, plantLeaves, x + dx * scale, y + dy * scale, z + dz * scale,
        size * 1.55 * scale, size * 1.55 * scale, size * 1.55 * scale);
    }
  }

  function buildSite(floors) {
    if (!floors.length) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const floor of floors) {
      minX = Math.min(minX, floor.x - floor.width / 2);
      maxX = Math.max(maxX, floor.x + floor.width / 2);
      minZ = Math.min(minZ, floor.z - floor.depth / 2);
      maxZ = Math.max(maxZ, floor.z + floor.depth / 2);
    }
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    const siteMinX = minX - 7, siteMaxX = maxX + 7, siteMinZ = minZ - 5, siteMaxZ = maxZ + 8;
    const siteW = siteMaxX - siteMinX, siteD = siteMaxZ - siteMinZ;
    layer = staticWorld;
    // A real ground plane, planting beds and a pedestrian approach make the
    // tower read as a place rather than a floating stack of floor slabs.
    mesh(staticWorld, box, plazaStone, cx, -.55, cz, siteW, .30, siteD);
    mesh(staticWorld, box, plazaDark, cx, -.39, cz, siteW - .8, .025, siteD - .8);
    mesh(staticWorld, box, plazaDark, cx, -.372, maxZ + 3.0, 7.2, .06, 6.4);
    for (let i = 0; i < 5; i++) {
      mesh(staticWorld, box, plazaStone, cx, -.345 + i * .018, maxZ + 2.3 + i * .32, 7.0 - i * .2, .03, .30);
    }
    mesh(staticWorld, box, roofGreen, minX - 3.8, -.32, cz, 3.0, .12, siteD - 5.0);
    mesh(staticWorld, box, roofGreen, maxX + 3.8, -.32, cz, 3.0, .12, siteD - 5.0);
    mesh(staticWorld, box, roofGreen, cx, -.32, minZ - 2.5, siteW - 12, .12, 2.8);
    for (const [x, z, s] of [
      [minX - 3.6, maxZ - 2.0, 1.15], [minX - 3.6, minZ + 2.2, 1.05],
      [maxX + 3.6, maxZ - 2.0, 1.1], [maxX + 3.6, minZ + 2.4, 1.0],
      [minX + 2.4, maxZ + 4.6, .9], [maxX - 2.4, maxZ + 4.6, .95],
    ]) addTree(x, z, s);
    for (const x of [cx - 3.6, cx - 1.8, cx + 1.8, cx + 3.6]) {
      mesh(staticWorld, cylinder, towerChrome, x, -.05, maxZ + 6.2, .12, .66, .12);
      mesh(staticWorld, cylinder, warmGlow, x, .31, maxZ + 6.2, .10, .04, .10);
    }
    // Freestanding monument sign at the approach, plus the tower canopy.
    addSignBoard({
      kicker: 'MCC', title: 'MUSE CREATIVE CAMPUS', subtitle: '',
      x: cx - 6.6, y: .70, z: maxZ + 5.0, width: 5.6, height: .82,
    }, 'brand');
    const pub = floors.find(floor => floor.kind === 'public') || (floors.length > 1 ? floors[0] : null);
    if (!pub) return;
    const frontZ = pub.z + pub.depth / 2;
    const canopyW = Math.min(11, pub.width * .38);
    mesh(staticWorld, box, towerMetal, pub.x, 3.08, frontZ + .55, canopyW, .13, 2.2);
    mesh(staticWorld, box, glass, pub.x, 3.0, frontZ + .55, canopyW - .2, .04, 2.0);
    for (const side of [-1, 1]) {
      mesh(staticWorld, cylinder, towerMetal, pub.x + side * (canopyW / 2 - .25), 1.42, frontZ + 1.35, .12, 2.84, .12);
    }
    mesh(staticWorld, box, warmGlow, pub.x, 2.96, frontZ + 1.55, canopyW - .5, .035, .04);
  }

  function buildTowerShell(floors, bases) {
    const shell = towerShellBounds(floors);
    if (!shell) return;
    const topFloor = floors[floors.length - 1];
    const { minX, minZ, roofY: topY } = shell;
    layer = staticWorld;
    for (const floor of floors) {
      const baseY = bases.get(floor.id) || 0;
      const backZ = floor.z - floor.depth / 2 - .16;
      const glassH = TOWER_FLOOR_HEIGHT - .34;
      // Full-height curtain wall on the rear and sides; the front stays open
      // so every stacked floor reads as an accessible cutaway office.
      mesh(staticWorld, box, facadeGlass, floor.x, baseY + glassH / 2 + .04, backZ, floor.width, glassH, .055);
      for (const side of [-1, 1]) {
        mesh(staticWorld, box, facadeGlass, floor.x + side * (floor.width / 2 + .16), baseY + glassH / 2 + .04,
          floor.z, .055, glassH, floor.depth);
        mesh(staticWorld, box, facadeGlassWarm, floor.x + side * (floor.width / 2 + .16), baseY + glassH / 2 + .04,
          floor.z, .025, glassH * .48, floor.depth - 1.2);
      }
      for (let x = floor.x - floor.width / 2; x <= floor.x + floor.width / 2 + .01; x += 2.35) {
        mesh(staticWorld, box, towerMetal, x, baseY + glassH / 2 + .04, backZ + .05, .075, glassH + .10, .13);
      }
      for (const side of [-1, 1]) {
        for (let z = floor.z - floor.depth / 2; z <= floor.z + floor.depth / 2 + .01; z += 2.35) {
          mesh(staticWorld, box, towerMetal, floor.x + side * (floor.width / 2 + .17), baseY + glassH / 2 + .04,
            z, .12, glassH + .10, .075);
        }
      }
      // Structural slab bands wrap the visible floor edges.
      mesh(staticWorld, box, towerMetal, floor.x, baseY + TOWER_FLOOR_HEIGHT - .12, backZ, floor.width + .42, .14, .16);
      mesh(staticWorld, box, towerMetal, floor.x, baseY + TOWER_FLOOR_HEIGHT - .12, floor.z + floor.depth / 2 + .08,
        floor.width + .46, .14, .20);
      for (const side of [-1, 1]) {
        mesh(staticWorld, box, towerMetal, floor.x + side * (floor.width / 2 + .15), baseY + TOWER_FLOOR_HEIGHT - .12,
          floor.z, .16, .14, floor.depth + .34);
        mesh(staticWorld, box, towerMetal, floor.x + side * (floor.width / 2 + .15), baseY + .08, floor.z,
          .16, .16, floor.depth + .34);
      }
      // Linear ceiling light slots under the next slab.
      for (const offset of [-.30, .30]) {
        mesh(staticWorld, box, warmGlow, floor.x + offset * floor.width, baseY + TOWER_FLOOR_HEIGHT - .24, floor.z,
          floor.width * .18, .026, .06);
      }
    }

    // Rooftop terrace + mechanical crown.
    const roof = new Group();
    roof.name = 'roof-terrace';
    roof.position.y = topY;
    staticWorld.add(roof);
    layer = roof;
    mesh(roof, box, base, topFloor.x, -.18, topFloor.z, topFloor.width + .52, .36, topFloor.depth + .52);
    mesh(roof, box, plazaStone, topFloor.x, .02, topFloor.z, topFloor.width + .10, .06, topFloor.depth + .10);
    mesh(roof, box, roofGreen, topFloor.x - topFloor.width * .16, .07, topFloor.z - topFloor.depth * .08,
      topFloor.width * .38, .08, topFloor.depth * .54);
    addPlant(topFloor.x - topFloor.width * .25, topFloor.z - topFloor.depth * .15, 1.3);
    addPlant(topFloor.x - topFloor.width * .07, topFloor.z - topFloor.depth * .12, 1.15);
    addPlant(topFloor.x + topFloor.width * .18, topFloor.z + topFloor.depth * .12, 1.25);
    // Pergola with slender posts and a planted green roof.
    const px = topFloor.x - topFloor.width * .32, pz = topFloor.z + topFloor.depth * .18;
    for (const dx of [-1.3, 1.3]) for (const dz of [-.9, .9]) {
      mesh(roof, box, towerMetal, px + dx, .82, pz + dz, .10, 1.64, .10);
    }
    mesh(roof, box, roofGreen, px, 1.67, pz, 3.3, .10, 2.4);
    for (let i = -3; i <= 3; i++) mesh(roof, box, towerMetal, px + i * .46, 1.74, pz, .07, .07, 2.5);
    addSignBoard({
      kicker: 'MUSE', title: 'CREATIVE CAMPUS', subtitle: 'ROOFTOP COMMONS',
      x: topFloor.x + topFloor.width * .18, y: 1.62, z: topFloor.z - topFloor.depth / 2 + .34,
      width: 7.4, height: .78,
    }, 'brand');
    layer = staticWorld;

    // Glass elevator shaft on the far side, with a moving cabin.
    const ex = minX - 2.15, ez = minZ + 1.65;
    const shaftH = topY + .55;
    mesh(staticWorld, box, plazaDark, ex, .10, ez, 3.55, .20, 2.75);
    mesh(staticWorld, box, facadeGlass, ex, shaftH / 2, ez, 3.10, shaftH, 2.10);
    for (const dx of [-1.55, 1.55]) for (const dz of [-1.05, 1.05]) {
      mesh(staticWorld, box, towerMetal, ex + dx, shaftH / 2, ez + dz, .13, shaftH, .13);
    }
    for (const z of [ez - 1.05, ez + 1.05]) {
      mesh(staticWorld, box, towerMetal, ex, shaftH - .12, z, 3.2, .14, .14);
      mesh(staticWorld, box, towerMetal, ex, .15, z, 3.2, .16, .16);
    }
    for (let i = 1; i < floors.length; i++) {
      mesh(staticWorld, box, towerMetal, ex, i * TOWER_FLOOR_HEIGHT - .10, ez, 3.25, .14, 2.2);
    }
    for (const floor of floors) {
      const y = bases.get(floor.id) || 0;
      // Connect the shaft to the building with a landing and handrails.
      mesh(staticWorld, box, plazaStone, minX - .38, y + .035, ez, 1.1, .13, 1.76);
      for (const side of [-1, 1]) {
        const z = ez + side * .85;
        mesh(staticWorld, box, facadeGlass, minX - .39, y + .40, z, 1.06, .60, .035);
        mesh(staticWorld, box, towerChrome, minX - .39, y + .71, z, 1.11, .045, .042);
      }
    }
    mesh(staticWorld, box, warmGlow, ex, shaftH + .25, ez, 1.9, .07, .07);
    const car = new Group();
    car.name = 'glass-elevator';
    car.userData.animated = true;
    car.position.set(ex, 0, ez);
    mesh(car, box, towerMetal, 0, 1.1, 0, 2.1, .12, 1.55);
    mesh(car, box, towerMetal, 0, 3.1, 0, 2.1, .12, 1.55);
    mesh(car, box, facadeGlassWarm, 0, 2.1, 0, 1.85, 1.85, 1.35);
    mesh(car, box, warmGlow, 0, 2.85, 0, 1.5, .04, .95);
    for (const dx of [-.98, .98]) {
      mesh(car, box, towerChrome, dx, 2.1, .70, .07, 1.9, .07);
    }
    staticWorld.add(car);
    elevatorCars.push(car);
  }

  function addInstanced(geometry, surface, transforms, colors = null) {
    if (!transforms.length) return [];
    // A single instanced mesh cannot span floor groups with different Y
    // offsets, so batch by parent layer. The returned groups carry their
    // source items so callers can still address marker colours by member id.
    const groups = new Map();
    transforms.forEach((item, index) => {
      const target = item.layer || layer || staticWorld;
      if (!groups.has(target)) groups.set(target, []);
      groups.get(target).push({ item, color: colors ? colors[index] : null });
    });
    const batches = [];
    const dummy = new Group();
    for (const [target, entries] of groups) {
      const instance = new InstancedMesh(geometry, surface, entries.length);
      entries.forEach(({ item }, index) => {
        dummy.position.set(item.x, item.y, item.z);
        dummy.rotation.set(0, item.rotation || 0, 0);
        dummy.scale.set(item.w, item.h, item.d);
        dummy.updateMatrix();
        instance.setMatrixAt(index, dummy.matrix);
      });
      instance.instanceMatrix.needsUpdate = true;
      if (colors) {
        entries.forEach(({ color }, index) => instance.setColorAt(index, new Color(color)));
        if (instance.instanceColor) instance.instanceColor.needsUpdate = true;
      }
      target.add(instance);
      instancedMeshes.push(instance);
      batches.push({ mesh: instance, items: entries.map(entry => entry.item) });
    }
    return batches;
  }

  function build(layout, avatarIds, overview) {
    const includeLobby = layout.includeLobby !== false;
    const key = JSON.stringify([includeLobby, overview,
      (layout.floors || []).map(floor => [floor.id, floor.kind, floor.code, floor.name, floor.x, floor.z, floor.width, floor.depth,
        floor.sign?.title, floor.sign?.subtitle, floor.managerRoom?.displayName, floor.managerRoom?.vacant,
        (floor.managerRoom?.links || []).map(link => link.officeKey).join(',')]),
      layout.rooms.map(room => [room.id, room.kind || 'office', room.roomType || '', room.carpetIndex ?? null, room.x, room.z, room.width, room.depth,
        room.sign?.title, room.sign?.subtitle]),
      layout.people.map(person => [person.id, person.x, person.z, person.avatarX ?? null, person.avatarZ ?? null,
        person.roomId, isTalentPerson(person), person.status]),
      [...avatarIds].sort(), furnitureVersion]);
    if (key === floorPlan) return;
    floorPlan = key;
    clearSignSurfaces();
    clearFloorSlabs();
    markerPillars = null;
    markerHeads = null;
    markerIndex = new Map();
    markerPoolCount = 0;
    markerStateSignature = '';
    for (const instance of instancedMeshes) instance.dispose();
    instancedMeshes = [];
    staticWorld.clear();

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const visibleFloors = (Array.isArray(layout.floors) ? layout.floors : [])
      .slice()
      .sort((a, b) => (a.level ?? a.index ?? 0) - (b.level ?? b.index ?? 0));
    if (visibleFloors.length) {
      for (const floor of visibleFloors) {
        minX = Math.min(minX, floor.x - floor.width / 2); maxX = Math.max(maxX, floor.x + floor.width / 2);
        minZ = Math.min(minZ, floor.z - floor.depth / 2); maxZ = Math.max(maxZ, floor.z + floor.depth / 2);
      }
    } else {
      for (const room of layout.rooms) {
        minX = Math.min(minX, room.x - room.width / 2); maxX = Math.max(maxX, room.x + room.width / 2);
        minZ = Math.min(minZ, room.z - room.depth / 2); maxZ = Math.max(maxZ, room.z + room.depth / 2);
      }
      if (includeLobby || !layout.rooms.length) {
        minX = Math.min(minX, -LOBBY.width / 2); maxX = Math.max(maxX, LOBBY.width / 2);
        minZ = Math.min(minZ, LOBBY.z - LOBBY.depth / 2); maxZ = Math.max(maxZ, LOBBY.z + LOBBY.depth / 2);
      }
    }
    const spanX = maxX - minX + 2.6, spanZ = maxZ - minZ + 2.6;
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    floorMap.repeat.set(Math.max(1, spanX / 5.5), Math.max(1, spanZ / 5.5));
    floorBases = towerFloorBases(visibleFloors);
    floorLayers = new Map();
    elevatorCars = [];
    for (const floor of visibleFloors) {
      const floorGroup = new Group();
      floorGroup.name = `floor:${floor.id}`;
      floorGroup.position.y = floorBases.get(floor.id) || 0;
      staticWorld.add(floorGroup);
      floorLayers.set(floor.id, floorGroup);
    }
    layer = staticWorld;
    if (visibleFloors.length) {
      for (const floor of visibleFloors) {
        layer = floorLayers.get(floor.id) || staticWorld;
        const slabMap = floorMap.clone();
        slabMap.needsUpdate = true;
        slabMap.repeat.set(Math.max(1, floor.width / 5.5), Math.max(1, floor.depth / 5.5));
        const slabMaterial = floorWood.clone();
        slabMaterial.map = slabMap;
        floorSlabMaterials.push({ material: slabMaterial, map: slabMap });
        const trim = visibleFloors.length > 1 ? towerMetal : wood;
        mesh(layer, box, base, floor.x, -.30, floor.z, floor.width + .5, .52, floor.depth + .5);
        mesh(layer, box, slabMaterial, floor.x, -.06, floor.z, floor.width, .12, floor.depth);
        mesh(layer, box, trim, floor.x, -.015, floor.z - floor.depth / 2 - .11, floor.width + .36, .10, .22);
        mesh(layer, box, trim, floor.x, -.015, floor.z + floor.depth / 2 + .11, floor.width + .36, .10, .22);
        mesh(layer, box, trim, floor.x - floor.width / 2 - .11, -.015, floor.z, .22, .10, floor.depth + .36);
        mesh(layer, box, trim, floor.x + floor.width / 2 + .11, -.015, floor.z, .22, .10, floor.depth + .36);
      }
    } else {
      layer = staticWorld;
      mesh(layer, box, base, cx, -.30, cz, spanX + .5, .52, spanZ + .5);
      mesh(layer, box, floorWood, cx, -.06, cz, spanX, .12, spanZ);
      // Thin timber edging finishes the slab instead of an exposed grey platform.
      mesh(layer, box, wood, cx, -.015, minZ - 1.15, spanX + .36, .10, .22);
      mesh(layer, box, wood, cx, -.015, maxZ + 1.15, spanX + .36, .10, .22);
      mesh(layer, box, wood, minX - 1.15, -.015, cz, .22, .10, spanZ + .36);
      mesh(layer, box, wood, maxX + 1.15, -.015, cz, .22, .10, spanZ + .36);
    }

    const publicFloor = visibleFloors.find(floor => floor.kind === 'public') || visibleFloors[0] || null;
    if (includeLobby || !layout.rooms.length) {
      layer = publicFloor ? (floorLayers.get(publicFloor.id) || staticWorld) : staticWorld;
      buildLobby();
    }
    if (visibleFloors.length) {
      for (const floor of visibleFloors) {
        layer = floorLayers.get(floor.id) || staticWorld;
        layout.rooms.forEach((room, index) => {
          if (room.floorId !== floor.id) return;
          if (room.kind === 'manager') buildManagerRoom(room);
          else if (room.kind === 'talent') buildTalentHall(room);
          else buildRoom(room, index);
        });
        addSignBoard(floor.sign, floor.kind === 'public' ? 'public' : floor.kind === 'direct' ? 'direct' : 'brand');
      }
    } else {
      layer = staticWorld;
      layout.rooms.forEach((room, index) => {
        if (room.kind === 'manager') buildManagerRoom(room);
        else if (room.kind === 'talent') buildTalentHall(room);
        else buildRoom(room, index);
      });
    }
    if (!visibleFloors.length && layout.rooms.length > 1 && layout.autoFill !== false) {
      const columns = Math.max(1, Math.ceil(Math.sqrt(layout.rooms.length)));
      const rows = Math.ceil(layout.rooms.length / columns);
      const roomWidth = layout.rooms[0].width, roomDepth = layout.rooms[0].depth, gap = 3, roomTop = 3;
      const occupied = new Set();
      for (const room of layout.rooms) {
        const col = Math.round(room.x / (roomWidth + gap) + (columns - 1) / 2);
        const row = Math.round((room.z - roomTop - roomDepth / 2) / (roomDepth + gap));
        occupied.add(row + ':' + col);
      }
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < columns; col++) {
          if (occupied.has(row + ':' + col)) continue;
          const x = (col - (columns - 1) / 2) * (roomWidth + gap);
          const z = roomTop + roomDepth / 2 + row * (roomDepth + gap);
          buildFlexZone(x, z, row + col);
        }
      }
    }
    layer = staticWorld;
    buildSite(visibleFloors);
    buildTowerShell(visibleFloors, floorBases);

    const detailed = new Set(avatarIds);
    if (!overview && layout.people.length <= 28) {
      // In a focused department/company every desk gets the complete furniture set.
      for (const person of layout.people) detailed.add(person.id);
    } else if (!overview) {
      for (const person of layout.people.slice(0, 22)) detailed.add(person.id);
    }
    const simpleDesks = [];
    const simpleChairs = [];
    const simpleMonitors = [];
    const markers = [];
    const markerColorsList = [];
    for (const person of layout.people) {
      const talent = isTalentPerson(person);
      const [chairX, chairZ] = personAnchor(person);
      const isDetailed = detailed.has(person.id);
      const personLayer = visibleFloors.length
        ? (floorLayers.get(person.floorId) || (publicFloor ? floorLayers.get(publicFloor.id) : null) || staticWorld)
        : staticWorld;
      layer = personLayer;
      if (!talent) {
        if (isDetailed) {
          if (placeFurniture('desk', person.x, person.z)) {
            mesh(layer, box, monitor, person.x + .34, 1.10, person.z - .18, .58, .36, .05);
            mesh(layer, box, frameDark, person.x + .34, .93, person.z - .18, .08, .12, .08);
            mesh(layer, box, white, person.x - .32, .865, person.z + .10, .5, .025, .17);
          } else {
            simpleDesks.push({ x: person.x, y: .77, z: person.z, w: 1.52, h: .075, d: .72, layer: personLayer });
            simpleDesks.push({ x: person.x, y: .39, z: person.z, w: .96, h: .72, d: .52, layer: personLayer });
            simpleMonitors.push({ x: person.x + .34, y: 1.06, z: person.z - .18, w: .56, h: .34, d: .045, layer: personLayer });
          }
          if (!placeFurniture('chair', chairX, chairZ, Math.atan2(person.x - chairX, person.z - chairZ))) {
            simpleChairs.push({ x: chairX, y: .37, z: chairZ, w: .46, h: .5, d: .44, rotation: Math.atan2(person.x - chairX, person.z - chairZ), layer: personLayer });
          }
        } else {
          simpleDesks.push({ x: person.x, y: .77, z: person.z, w: 1.52, h: .075, d: .72, layer: personLayer });
          simpleDesks.push({ x: person.x, y: .39, z: person.z, w: .96, h: .72, d: .52, layer: personLayer });
          simpleMonitors.push({ x: person.x + .34, y: 1.06, z: person.z - .18, w: .56, h: .34, d: .045, layer: personLayer });
          simpleChairs.push({ x: chairX, y: .37, z: chairZ, w: .46, h: .5, d: .44, rotation: Math.atan2(person.x - chairX, person.z - chairZ), layer: personLayer });
        }
      }
      if (!avatarIds.has(person.id)) {
        markers.push({
          id: person.id,
          x: chairX,
          y: talent ? .74 : .58,
          z: chairZ,
          w: talent ? .62 : .52,
          h: talent ? 1.42 : 1.08,
          d: talent ? .62 : .52,
          pool: talent,
          color: personMarkerColor(person),
          layer: personLayer,
        });
        markerColorsList.push(personMarkerColor(person));
      }
    }
    if (simpleDesks.length) {
      // Table tops and pedestal bases are thin boxes; two instanced meshes keep a
      // 100-person overview inexpensive while still reading as a populated office.
      addInstanced(box, instWood, simpleDesks.filter((_, i) => i % 2 === 0));
      addInstanced(box, instFrame, simpleDesks.filter((_, i) => i % 2 === 1));
    }
    if (simpleMonitors.length) addInstanced(box, instMonitor, simpleMonitors);
    if (simpleChairs.length) addInstanced(box, instChair, simpleChairs);
    if (markers.length) {
      addInstanced(box, instMarkerBase, markers.map(marker => ({
        x: marker.x, y: .075, z: marker.z, w: marker.pool ? .9 : .72, h: .06, d: marker.pool ? .9 : .72,
        layer: marker.layer,
      })));
      const poolMarkers = markers.filter(marker => marker.pool);
      if (poolMarkers.length) {
        addInstanced(cylinder, talentRing, poolMarkers.map(marker => ({
          x: marker.x, y: .10, z: marker.z, w: 1.06, h: .03, d: 1.06,
          layer: marker.layer,
        })));
      }
      markerPillars = addInstanced(cylinder, markerMaterial, markers, markerColorsList);
      markerHeads = addInstanced(markerHeadGeometry, markerMaterial, markers.map(marker => {
        const head = marker.pool ? .50 : .42;
        return { id: marker.id, layer: marker.layer, x: marker.x, y: marker.y + marker.h / 2 + .14, z: marker.z, w: head, h: head, d: head };
      }), markerColorsList);
      const pillarRefs = new Map();
      for (const batch of markerPillars) batch.items.forEach((item, index) => pillarRefs.set(item.id, { mesh: batch.mesh, index }));
      const headRefs = new Map();
      for (const batch of markerHeads) batch.items.forEach((item, index) => headRefs.set(item.id, { mesh: batch.mesh, index }));
      markerIndex = new Map(markers.map(marker => [marker.id, {
        pillar: pillarRefs.get(marker.id) || null,
        head: headRefs.get(marker.id) || null,
      }]));
      markerPoolCount = poolMarkers.length;
    }

    staticWorld.updateMatrixWorld(true);
    staticWorld.traverse(item => { item.matrixAutoUpdate = Boolean(item.userData.animated); });
    for (const car of elevatorCars) car.matrixAutoUpdate = true;
  }

  function provision(person) {
    const group = new Group();
    group.name = person.id;
    staff.add(group);
    addShadowFor(group, person.x, person.z);
    const lamp = mesh(group, cylinder, statusMaterials.get('offline'), 0, .023, 0, .44, .045, .44);
    const actor = { group, lamp };
    people.set(person.id, actor);
    const index = Array.from(person.id).reduce((n, value) => (n * 31 + value.codePointAt(0)) >>> 0, 0) % models.length;
    const model = models[index];
    const sex = index % 2 === 0 ? 'female' : 'male';
    if (!prototypes.has(model)) prototypes.set(model, loadAvatar({ id: model, lod: 'low', baseUrl: assets }));
    if (!clips.has(sex)) clips.set(sex, loadClipSet(new URL(`rocketbox-anims-${sex}.glb`, assets).href));
    void Promise.allSettled([prototypes.get(model), clips.get(sex)]).then(([modelResult, clipResult]) => {
      if (disposed || people.get(person.id) !== actor) return;
      if (modelResult.status !== 'fulfilled') {
        canvas.dispatchEvent(new Event('office-avatar-error'));
        return;
      }
      const avatar = modelResult.value.clone();
      actor.avatar = avatar;
      const bounds = new Box3().setFromObject(avatar.scene, true);
      const scale = 1.85 / Math.max(.01, bounds.max.y - bounds.min.y);
      avatar.scene.scale.setScalar(scale);
      avatar.scene.position.y = -bounds.min.y * scale;
      group.add(avatar.scene);
      if (clipResult.status === 'fulfilled') {
        actor.clips = clipResult.value;
        actor.animator = new AvatarAnimator(avatar, { inPlace: true, fade: .22 });
      } else {
        canvas.dispatchEvent(new Event('office-avatar-error'));
      }
      invalidate();
    });
    return actor;
  }

  // Blob shadow for an avatar group (lives under the moving group, no rebuild).
  function addShadowFor(parent, x, z) {
    const item = mesh(parent, plane, shadow, 0, .02, .04, 1.45, 1.14, 1);
    item.rotation.x = -Math.PI / 2;
  }

  function removeActor(id, actor) {
    actor.animator?.dispose();
    actor.avatar?.dispose();
    actor.group.removeFromParent();
    people.delete(id);
  }

  function chooseAvatars(layout, presentation) {
    const overview = presentation?.overview !== false;
    const cap = overview
      ? Math.min(48, Math.max(0, presentation?.overviewCap ?? 6))
      : Math.min(48, Math.max(1, presentation?.maxAvatars ?? 16));
    const selected = presentation?.selected || null;
    const chosen = [];
    const seen = new Set();
    const add = person => {
      if (!person || seen.has(person.id) || chosen.length >= cap) return;
      seen.add(person.id); chosen.push(person.id);
    };
    for (const person of layout.people) if (person.meeting) add(person);
    add(layout.people.find(person => person.id === selected));
    for (const id of presentation?.focusIds || []) add(layout.people.find(person => person.id === id));
    const ranked = layout.people.slice().sort((a, b) => {
      const rank = item => item.role === 'manager' ? 0 : 1;
      const statusOrder = { busy: 0, running: 0, leased: 0, uncertain: 0, queued: 1, ready: 1, offline: 2, disabled: 3 };
      return rank(a) - rank(b) || (statusOrder[a.status] ?? 2) - (statusOrder[b.status] ?? 2) || String(a.name).localeCompare(String(b.name));
    });
    for (const person of ranked) add(person);
    return chosen;
  }

  function updateMarkerColors(layout, avatarIds) {
    if (!markerPillars) return;
    const nonAvatars = layout.people.filter(person => !avatarIds.has(person.id));
    const signature = nonAvatars.map(person => `${person.id}:${isTalentPerson(person) ? 'talent' : person.status}`).join('|');
    if (signature === markerStateSignature) return;
    markerStateSignature = signature;
    nonAvatars.forEach(person => {
      const ref = markerIndex.get(person.id);
      if (!ref) return;
      const color = new Color(personMarkerColor(person));
      ref.pillar?.mesh.setColorAt(ref.pillar.index, color);
      ref.head?.mesh.setColorAt(ref.head.index, color);
    });
    for (const batch of [...markerPillars, ...(markerHeads || [])]) {
      if (batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
    }
  }

  loadFurniture();

  return {
    draw(layout, view, w, h, pixelRatio, now, reducedMotion, presentation = {}) {
      const overview = presentation.overview !== false;
      const avatarList = chooseAvatars(layout, presentation);
      const avatarIds = new Set(avatarList);
      build(layout, avatarIds, overview);
      for (const [id, actor] of people) if (!avatarIds.has(id)) removeActor(id, actor);
      updateMarkerColors(layout, avatarIds);
      const delta = Math.min((now - previousTime) / 1000, .14);
      previousTime = now;
      let avatars = 0;
      let animatedAvatars = 0;
      const timeNow = now / 1000;
      for (const person of layout.people) {
        if (!avatarIds.has(person.id)) continue;
        const actor = people.get(person.id) ?? provision(person);
        const { group, lamp, avatar, animator } = actor;
        const [x, z] = personAnchor(person);
        const baseY = floorBases.get(person.floorId) ?? 0;
        const room = layout.roomById?.get?.(person.roomId)
          || (layout.rooms || []).find(item => item.id === person.roomId)
          || null;
        const homeKey = `${x.toFixed(2)}:${z.toFixed(2)}:${baseY.toFixed(2)}:${room?.id || ''}:${isTalentPerson(person) ? 't' : 's'}`;
        if (actor.homeKey !== homeKey) {
          actor.homeKey = homeKey;
          actor.home = { x, z };
          actor.pos = { x, z };
          actor.target = null;
          actor.moving = false;
          actor.destination = 'seated';
          actor.walkCount = 0;
          actor.restUntil = timeNow + (isTalentPerson(person) ? 1.2 : 6.0) + unitHash(person.id) * 9.0;
          actor.idleIndex = -1;
          actor.idlePose = 'idle';
          actor.breakPose = 'idle_breathe';
          actor.idleUntil = 0;
          actor.pose = null;
        }
        // Keep people on their assigned chair/standing spot. Random breaks
        // walked straight through desks and chairs in the compact floor plan,
        // so the office now reads as people working at their stations.
        const canWander = false;
        const bounds = canWander ? {
          minX: room.x - room.width / 2 + .7,
          maxX: room.x + room.width / 2 - .7,
          minZ: room.z - room.depth / 2 + .7,
          maxZ: room.z + room.depth / 2 - .7,
        } : null;
        const walkable = Boolean(bounds && bounds.maxX > bounds.minX && bounds.maxZ > bounds.minZ);
        if (walkable) {
          if (actor.moving && actor.target) {
            const dx = actor.target.x - actor.pos.x;
            const dz = actor.target.z - actor.pos.z;
            const distance = Math.hypot(dx, dz);
            const walkSpeed = actor.clips?.info?.('walk')?.speed || 1.2;
            const step = reducedMotion ? 0 : delta * walkSpeed;
            if (distance <= Math.max(step, .02)) {
              actor.pos.x = actor.target.x;
              actor.pos.z = actor.target.z;
              actor.moving = false;
              actor.target = null;
              if (actor.destination === 'home') {
                actor.destination = 'seated';
                actor.restUntil = timeNow + 9 + unitHash(`${person.id}:seat:${actor.walkCount}`) * 12;
              } else if (actor.destination === 'break') {
                const breakClips = ['idle_breathe', 'idle_look_around', 'phone_talk', 'drink', 'yawn'];
                actor.breakPose = breakClips[Math.floor(unitHash(`${person.id}:break:${actor.walkCount}`) * breakClips.length)];
                actor.restUntil = timeNow + 3.5 + unitHash(`${person.id}:pause:${actor.walkCount}`) * 5.5;
              } else {
                actor.restUntil = timeNow + 2.4 + unitHash(`${person.id}:rest:${actor.walkCount}`) * 4.2;
              }
              actor.idleIndex = -1;
            } else {
              actor.pos.x += (dx / distance) * step;
              actor.pos.z += (dz / distance) * step;
            }
          } else if (!reducedMotion && timeNow >= actor.restUntil) {
            if (isTalentPerson(person)) {
              // Candidates chat and move around the open Talent Market hall.
              const radius = 3.2;
              const centerX = clampValue(actor.home.x, bounds.minX, bounds.maxX);
              const centerZ = clampValue(actor.home.z, bounds.minZ, bounds.maxZ);
              const angle = unitHash(`${person.id}:angle:${actor.walkCount}`) * Math.PI * 2;
              const reach = radius * (.35 + unitHash(`${person.id}:reach:${actor.walkCount}`) * .65);
              const targetX = clampValue(centerX + Math.sin(angle) * reach, bounds.minX, bounds.maxX);
              const targetZ = clampValue(centerZ + Math.cos(angle) * reach, bounds.minZ, bounds.maxZ);
              if (Math.hypot(targetX - actor.pos.x, targetZ - actor.pos.z) > .2) {
                actor.target = { x: targetX, z: targetZ };
                actor.moving = true;
                actor.destination = 'talent';
                actor.walkCount += 1;
              } else {
                actor.restUntil = timeNow + 2;
              }
            } else {
              // Staff mostly stay seated at their desks. Every so often they
              // take a short break inside the room, then walk back and sit down.
              const away = Math.hypot(actor.pos.x - actor.home.x, actor.pos.z - actor.home.z) > .18;
              if (away) {
                actor.target = { x: actor.home.x, z: actor.home.z };
                actor.moving = true;
                actor.destination = 'home';
                actor.walkCount += 1;
              } else {
                const angle = unitHash(`${person.id}:break-angle:${actor.walkCount}`) * Math.PI * 2;
                const reach = 1.2 + unitHash(`${person.id}:break-reach:${actor.walkCount}`) * 1.5;
                const targetX = clampValue(actor.home.x + Math.sin(angle) * reach, bounds.minX, bounds.maxX);
                const targetZ = clampValue(actor.home.z + Math.cos(angle) * reach, bounds.minZ, bounds.maxZ);
                if (Math.hypot(targetX - actor.pos.x, targetZ - actor.pos.z) > .25) {
                  actor.target = { x: targetX, z: targetZ };
                  actor.moving = true;
                  actor.destination = 'break';
                  actor.walkCount += 1;
                } else {
                  actor.restUntil = timeNow + 3;
                }
              }
            }
          }
        }
        const px = actor.pos.x;
        const pz = actor.pos.z;
        const yaw = person.walking ? Math.atan2(person.walkX - x, person.walkZ - z)
          : actor.moving && actor.target ? Math.atan2(actor.target.x - px, actor.target.z - pz)
          : person.meeting ? Math.atan2(-x, -5.7 - z)
          : isTalentPerson(person) ? Math.PI - .38 : Math.atan2(person.x - x, person.z - z);
        group.position.set(px, baseY, pz);
        group.rotation.y = yaw;
        lamp.material = statusMaterials.get(person.status) ?? statusMaterials.get('offline');
        if (avatar) avatars++;
        if (!animator) continue;
        animatedAvatars++;
        let pose;
        if (person.walking || actor.moving) pose = 'walk';
        else if (person.meeting) pose = person.speaking ? 'sit_table_idle' : 'sit_chair_idle';
        else if (isTalentPerson(person)) {
          if (actor.idleIndex < 0 || timeNow >= actor.idleUntil) {
            actor.idleIndex = (actor.idleIndex + 1) % 4;
            actor.idlePose = ['idle_breathe', 'idle_look_around', 'talk', 'phone_talk'][actor.idleIndex];
            actor.idleUntil = timeNow + 4.0 + unitHash(`${person.id}:talent:${actor.idleIndex}`) * 4.5;
          }
          pose = actor.idlePose;
        } else {
          const atHome = Math.hypot(px - x, pz - z) < .16;
          if (atHome) {
            const working = ['busy', 'running', 'leased', 'queued'].includes(person.status);
            const ready = person.status === 'ready';
            if (working) pose = 'sit_table_idle';
            else if (ready) {
              if (actor.idleIndex < 0 || timeNow >= actor.idleUntil) {
                actor.idleIndex = (actor.idleIndex + 1) % 2;
                actor.idlePose = actor.idleIndex === 0 ? 'sit_table_idle' : 'sit_chair_idle';
                actor.idleUntil = timeNow + 8 + unitHash(`${person.id}:ready:${actor.idleIndex}`) * 8;
              }
              pose = actor.idlePose;
            } else {
              pose = 'sit_chair_idle';
            }
          } else {
            if (actor.idleIndex < 0 || timeNow >= actor.idleUntil) {
              actor.idleIndex = 0;
              actor.idlePose = actor.breakPose || 'idle_breathe';
              actor.idleUntil = timeNow + 3 + unitHash(`${person.id}:break-idle`) * 3;
            }
            pose = actor.idlePose;
          }
        }
        if (actor.pose !== pose) {
          actor.pose = pose;
          const clip = actor.clips.clipFor(pose, avatar);
          if (clip) {
            animator.play(clip, { loop: true });
            animator.update(reducedMotion ? .16 : 0);
          }
        }
        if (!reducedMotion) animator.update(delta);
      }
      const floorCount = Math.max(1, (layout.floors || []).length);
      const liftTravel = Math.max(0, (floorCount - 1) * TOWER_FLOOR_HEIGHT);
      for (const car of elevatorCars) {
        car.position.y = (.5 + .5 * Math.sin(timeNow * .24)) * liftTravel;
        car.updateMatrix();
      }
      canvas.dataset.avatarCount = String(avatars);
      canvas.dataset.animatedAvatarCount = String(animatedAvatars);
      canvas.dataset.markerCount = String(markerIndex.size);
      canvas.dataset.poolMarkerCount = String(markerPoolCount);
      canvas.dataset.detailedCount = String(avatarIds.size);
      canvas.dataset.renderedPeople = String(avatarIds.size + markerIndex.size);
      canvas.dataset.totalPeople = String(layout.people.length);
      canvas.dataset.poolPeople = String(layout.people.filter(isTalentPerson).length);
      canvas.dataset.sceneMode = overview ? 'overview' : 'focus';
      canvas.dataset.furnitureLoaded = String(furniture.size);
      if (w !== width || h !== height || pixelRatio !== ratio) {
        width = w; height = h; ratio = pixelRatio;
        renderer.setPixelRatio(ratio);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
      }
      const { target, pitch, yaw, distance } = view;
      const ground = distance * Math.cos(pitch);
      camera.position.set(target[0] + ground * Math.sin(yaw),
        target[1] + distance * Math.sin(pitch), target[2] + ground * Math.cos(yaw));
      camera.lookAt(...target);
      renderer.render(world, camera);
    },
    dispose() {
      disposed = true;
      clearSignSurfaces();
      clearFloorSlabs();
      for (const [id, actor] of people) removeActor(id, actor);
      for (const model of prototypes.values()) void model.then(avatar => avatar.dispose(), () => {});
      for (const prototype of furniture.values()) {
        prototype.traverse(item => {
          if (!item.isMesh) return;
          item.geometry?.dispose();
          const surfaces = Array.isArray(item.material) ? item.material : [item.material];
          for (const surface of surfaces) surface?.dispose?.();
        });
      }
      for (const instance of instancedMeshes) instance.dispose();
      for (const geometry of [box, cylinder, leaf, plane, markerHeadGeometry]) geometry.dispose();
      for (const map of [floorMap, weaveMap, shadowMap, screenMap]) map.dispose();
      for (const surface of [base, floorWood, frame, frameDark, wood, woodLight, wall, wallWarm, ceiling, white,
        fabric, fabricBlue, metal, glass, glassDark, plantLeaves, monitor, screenLine, screenGlow, shadow,
        warmGlow, markerMaterial, instWood, instFrame, instChair, instMonitor, instMarkerBase,
        talentCarpet, talentGlow, talentRing, ...statusMaterials.values()]) surface.dispose?.();
      for (const surface of carpetMaterials) surface.dispose();
      renderer.dispose();
    },
  };
}
