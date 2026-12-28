import {
  ACESFilmicToneMapping, AmbientLight, AvatarAnimator, Box3, BoxGeometry, CanvasTexture, Color,
  CylinderGeometry, DirectionalLight, DoubleSide, GLTFLoader, Group, HemisphereLight, InstancedMesh,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, RepeatWrapping,
  Scene, SphereGeometry, SRGBColorSpace, Vector3, WebGLRenderer, loadAvatar, loadClipSet,
} from './vendor/office-three.js';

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
    mesh(staticWorld, box, frameDark, sign.x, sign.y, sign.z, sign.width + .26, sign.height + .18, frameDepth);
    // Text is readable from BOTH sides: front plane faces +Z, back plane is
    // rotated 180 degrees so a camera on either side sees a proper sign face
    // instead of the dark frame back.
    const front = new Mesh(plane, material);
    front.position.set(sign.x, sign.y, sign.z + frameDepth / 2 + .008);
    front.scale.set(sign.width, sign.height, 1);
    staticWorld.add(front);
    const back = new Mesh(plane, material);
    back.position.set(sign.x, sign.y, sign.z - frameDepth / 2 - .008);
    back.scale.set(sign.width, sign.height, 1);
    back.rotation.y = Math.PI;
    staticWorld.add(back);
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
    const item = mesh(staticWorld, plane, shadow, x, .065, z, w, d, 1);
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
    staticWorld.add(item);
    return true;
  }

  function plantFallback(x, z, scale = 1) {
    mesh(staticWorld, cylinder, white, x, .24 * scale, z, .55 * scale, .48 * scale, .55 * scale);
    mesh(staticWorld, cylinder, wood, x, .66 * scale, z, .075 * scale, .74 * scale, .075 * scale);
    for (let i = 0; i < 6; i++) {
      const angle = i * 2.4;
      const item = mesh(staticWorld, leaf, plantLeaves, x + Math.sin(angle) * .30 * scale,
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
      mesh(staticWorld, cylinder, metal, x, .75, z, .12, 1.5, .12);
      mesh(staticWorld, cylinder, warmGlow, x, 1.56, z, .34, .34, .34);
      mesh(staticWorld, cylinder, frameDark, x, .04, z, .52, .08, .52);
    }
  }

  function addChair(x, z, rotation) {
    if (!placeFurniture('chair', x, z, rotation)) {
      const seat = mesh(staticWorld, box, fabric, x, .42, z, .46, .12, .44);
      seat.rotation.y = rotation;
      const back = mesh(staticWorld, box, fabric, x - Math.sin(rotation) * .24, .73, z - Math.cos(rotation) * .24, .46, .44, .09);
      back.rotation.y = rotation;
      mesh(staticWorld, cylinder, metal, x, .21, z, .08, .42, .08);
    }
  }

  function buildLobby() {
    addShadow(0, -5.7, 9.2, 4.4);
    mesh(staticWorld, box, carpetMaterials[4], 0, .03, -5.7, 9.6, .035, 4.8);
    addShadow(6.2, -3.3, 4.6, 4.9);
    mesh(staticWorld, box, carpetMaterials[1], 6.2, .034, -3.3, 4.6, .035, 4.9);

    // Lobby back wall with a centred brand screen, wood accents and a glass side wall.
    mesh(staticWorld, box, wallWarm, 0, 1.45, -9.93, 18, 2.9, .15);
    mesh(staticWorld, box, wood, 0, .38, -9.82, 18, .76, .07);
    mesh(staticWorld, box, frameDark, 0, .79, -9.78, 18, .07, .08);
    mesh(staticWorld, box, frameDark, 0, 2.76, -9.82, 18, .08, .10);
    for (const x of [-7.2, -5.7, 5.7, 7.2]) {
      mesh(staticWorld, box, wood, x, 1.52, -9.8, .34, 2.4, .07);
    }
    mesh(staticWorld, box, frameDark, 0, 1.83, -9.76, 5.46, 2.10, .13);
    mesh(staticWorld, box, screenGlow, 0, 1.83, -9.68, 5.18, 1.82, .04);
    for (const angle of [-1, 1]) {
      const side = mesh(staticWorld, box, glass, angle * 9, 1.42, -5, .06, 2.7, 10);
      side.material = glass;
    }
    for (const z of [-10, -6.67, -3.33, 0]) {
      for (const x of [-9, 9]) {
        mesh(staticWorld, box, frame, x, 1.42, z, .09, 2.78, .09);
      }
    }
    for (const x of [-9, 9]) {
      mesh(staticWorld, box, frame, x, 2.74, -5, .12, .08, 10);
      mesh(staticWorld, box, frame, x, .08, -5, .12, .08, 10);
    }
    mesh(staticWorld, box, white, 0, 3.07, -9.86, 18, .18, .28);
    mesh(staticWorld, box, warmGlow, 0, 3.02, -9.72, 18, .035, .035);

    // Meeting table and chairs.
    mesh(staticWorld, box, wood, 0, .78, -5.7, 5.4, .13, 2.1);
    mesh(staticWorld, box, woodLight, 0, .86, -5.7, 5.42, .035, 2.12);
    for (const x of [-1.9, 0, 1.9]) {
      mesh(staticWorld, box, frameDark, x, .39, -5.7, .22, .78, .62);
      addShadow(x, -5.7, 1.2, .95);
    }
    addChair(-3.08, -5.7, Math.PI / 2);
    addChair(3.08, -5.7, -Math.PI / 2);
    for (const x of [-1.65, 0, 1.65]) addChair(x, -4.18, Math.PI);
    for (const x of [-1.15, 1.15]) addChair(x, -7.22, 0);
    // A few objects on the meeting table.
    mesh(staticWorld, box, frameDark, -.7, .95, -5.7, .08, .16, .08);
    mesh(staticWorld, box, monitor, -.7, 1.04, -5.7, .58, .35, .035);
    mesh(staticWorld, box, white, .95, .89, -5.7, .42, .02, .28);

    // Right-hand lounge corner.
    if (!placeFurniture('sofa', 7.25, -3.3, -Math.PI / 2)) {
      const sofa = mesh(staticWorld, box, fabricBlue, 7.25, .45, -3.3, 2.2, .62, .86);
      mesh(staticWorld, box, fabricBlue, 7.68, .78, -3.3, .16, .5, 2.2);
    }
    mesh(staticWorld, box, woodLight, 5.45, .40, -3.3, 1.25, .08, .78);
    mesh(staticWorld, box, frameDark, 5.45, .21, -3.3, .65, .38, .56);
    mesh(staticWorld, box, white, 5.45, .51, -3.3, .5, .05, .32);
    addLamp(8.25, -1.35);
    addPlant(8.2, -5.35, 1.15);
    if (!placeFurniture('bookcase', 8.36, -7.85, -Math.PI / 2)) {
      mesh(staticWorld, box, wood, 8.36, .7, -7.85, .28, 1.35, 1.15);
    }

    // Left-hand reading / storage corner.
    if (!placeFurniture('bookcase', -8.36, -3.05, Math.PI / 2)) {
      mesh(staticWorld, box, wood, -8.36, .7, -3.05, .28, 1.35, 1.15);
    }
    if (!placeFurniture('bookcase', -8.36, -5.6, Math.PI / 2)) {
      mesh(staticWorld, box, wood, -8.36, .7, -5.6, .28, 1.35, 1.15);
    }
    addLamp(-7.9, -1.15);
    addPlant(-8.15, -8.35, 1.15);
    // Low credenza / reception piece near the entrance.
    mesh(staticWorld, box, wood, -5.1, .46, -1.25, 2.4, .76, .62);
    mesh(staticWorld, box, frameDark, -5.1, .88, -1.25, 2.46, .06, .68);
    addPlant(-3.75, -1.25, .92);
    // Public-floor wayfinding: shared meeting room + shared account-station entrance.
    addSignBoard({ kicker: '1F', title: '共享会议区', subtitle: 'shared-a / shared-b', x: 0, y: 3.36, z: -9.55, width: 7.4, height: 1.15 }, 'public');
    mesh(staticWorld, box, frameDark, 4.55, .45, -8.62, 2.7, .9, .5);
    mesh(staticWorld, box, woodLight, 4.55, .92, -8.62, 2.8, .07, .58);
    addSignBoard({ kicker: '1F', title: '共享账号站', subtitle: '公共账号入口', x: 4.55, y: 1.66, z: -8.56, width: 2.9, height: .98 }, 'public');
    // Runner between the lobby and the department rooms.
    mesh(staticWorld, box, carpetMaterials[0], 0, .032, 1.65, 2.35, .03, 2.55);
    addPlant(-8.2, .9, .95);
    addPlant(8.2, .9, .95);
  }

  function buildTalentHall(room) {
    const halfWidth = room.width / 2, halfDepth = room.depth / 2;
    const back = room.z - halfDepth, front = room.z + halfDepth;
    addShadow(room.x, room.z, room.width * .94, room.depth * .88);
    mesh(staticWorld, box, talentCarpet, room.x, .028, room.z, room.width - .42, .04, room.depth - .42);
    mesh(staticWorld, box, frameDark, room.x, .045, room.z, room.width - .34, .022, room.depth - .34);
    mesh(staticWorld, box, talentCarpet, room.x, .056, room.z, room.width - .48, .024, room.depth - .48);
    for (const side of [-1, 1]) {
      mesh(staticWorld, box, wallWarm, room.x + side * halfWidth, .52, room.z, .14, 1.04, room.depth);
      mesh(staticWorld, box, wood, room.x + side * halfWidth, 1.08, room.z, .22, .08, room.depth);
      mesh(staticWorld, box, frameDark, room.x + side * halfWidth, .05, room.z, .2, .1, room.depth);
    }
    mesh(staticWorld, box, wallWarm, room.x, .55, back, room.width, 1.1, .16);
    mesh(staticWorld, box, wood, room.x, 1.14, back + .07, room.width, .08, .12);
    mesh(staticWorld, box, frameDark, room.x, 2.45, back, room.width, .22, .18);
    addSignBoard(room.sign || {
      kicker: '1F', title: '人才市场', subtitle: `${room.count} 位待聘（非在岗）`,
      x: room.x, y: 3.35, z: back + .36, width: Math.min(18, room.width * .56), height: 1.35,
    }, 'public');
    const doorWidth = Math.min(14, room.width * .35);
    mesh(staticWorld, box, wood, room.x, .09, front - .35, doorWidth, .1, .28);
    mesh(staticWorld, box, talentGlow, room.x, .155, front - .35, doorWidth * .82, .025, .08);
    addPlant(room.x - halfWidth + .9, front - .8, 1.05);
    addPlant(room.x + halfWidth - .9, front - .8, 1.05);
  }

  function buildManagerRoom(room) {
    const halfWidth = room.width / 2, halfDepth = room.depth / 2;
    const back = room.z - halfDepth, front = room.z + halfDepth;
    addShadow(room.x, room.z, room.width * .86, room.depth * .82);
    mesh(staticWorld, box, carpetMaterials[2], room.x, .028, room.z, room.width - .36, .04, room.depth - .36);
    mesh(staticWorld, box, frameDark, room.x, .045, room.z, room.width - .28, .022, room.depth - .28);
    mesh(staticWorld, box, carpetMaterials[2], room.x, .056, room.z, room.width - .42, .024, room.depth - .42);
    // Solid warm back wall with wood panelling distinguishes the manager room.
    mesh(staticWorld, box, wallWarm, room.x, .55, back, room.width, 1.1, .16);
    mesh(staticWorld, box, wood, room.x, 1.14, back + .07, room.width, .08, .12);
    mesh(staticWorld, box, wallWarm, room.x, 1.94, back, room.width, 1.5, .12);
    mesh(staticWorld, box, frameDark, room.x, 2.72, back + .02, room.width, .08, .13);
    for (const side of [-1, 1]) {
      mesh(staticWorld, box, wallWarm, room.x + side * halfWidth, .58, room.z, .14, 1.16, room.depth);
      mesh(staticWorld, box, wood, room.x + side * halfWidth, 1.18, room.z, .22, .08, room.depth);
      mesh(staticWorld, box, frameDark, room.x + side * halfWidth, .05, room.z, .2, .1, room.depth);
      mesh(staticWorld, box, wood, room.x + side * (halfWidth - .82), 1.42, back + .16, .36, 2.2, .12);
    }
    // Front portal door frames the separate personal-office destination.
    const doorWidth = Math.min(2.8, room.width * .44);
    mesh(staticWorld, box, frameDark, room.x, 1.25, front - .12, doorWidth + .32, 2.5, .2);
    mesh(staticWorld, box, wood, room.x, 1.22, front - .01, doorWidth, 2.24, .16);
    mesh(staticWorld, box, warmGlow, room.x, 1.34, front + .09, doorWidth * .55, .08, .05);
    mesh(staticWorld, box, wood, room.x, .78, room.z - .35, Math.min(4.1, room.width - 2.1), .13, 1.6);
    mesh(staticWorld, box, woodLight, room.x, .86, room.z - .35, Math.min(4.18, room.width - 2.02), .035, 1.68);
    mesh(staticWorld, box, frameDark, room.x - 1.1, .39, room.z - .35, .26, .78, 1.1);
    mesh(staticWorld, box, frameDark, room.x + 1.1, .39, room.z - .35, .26, .78, 1.1);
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
    mesh(staticWorld, box, carpet, room.x, .028, room.z, room.width - .42, .04, room.depth - .42);
    mesh(staticWorld, box, frameDark, room.x, .045, room.z, room.width - .34, .022, room.depth - .34);
    mesh(staticWorld, box, carpet, room.x, .056, room.z, room.width - .48, .024, room.depth - .48);

    // Back window wall.
    mesh(staticWorld, box, wallWarm, room.x, .42, back, room.width, .84, .14);
    mesh(staticWorld, box, wood, room.x, .88, back + .07, room.width, .08, .12);
    mesh(staticWorld, box, wall, room.x, 2.77, back, room.width, .28, .14);
    mesh(staticWorld, box, glass, room.x, 1.82, back + .02, room.width - .12, 1.76, .04);
    const bays = Math.max(3, Math.round(room.width / 2.25));
    for (let bay = 0; bay <= bays; bay++) {
      const x = room.x - room.width / 2 + bay * (room.width / bays);
      mesh(staticWorld, box, frameDark, x, 1.82, back + .06, .065, 1.82, .09);
    }
    mesh(staticWorld, box, frameDark, room.x, 2.70, back + .06, room.width, .065, .09);
    mesh(staticWorld, box, frameDark, room.x, .93, back + .06, room.width, .065, .09);

    // Low side partitions keep the room open to the camera while defining its edge.
    for (const side of [-1, 1]) {
      mesh(staticWorld, box, wall, room.x + side * halfWidth, .62, room.z, .13, 1.24, room.depth);
      mesh(staticWorld, box, wood, room.x + side * halfWidth, 1.27, room.z, .21, .07, room.depth);
      mesh(staticWorld, box, frameDark, room.x + side * halfWidth, .05, room.z, .2, .1, room.depth);
    }
    // Whiteboard on the back wall, clear of the desks.
    const boardX = room.x + room.width / 2 - 2.2;
    mesh(staticWorld, box, frameDark, boardX, 1.74, back + .12, 2.5, 1.24, .06);
    mesh(staticWorld, box, white, boardX, 1.74, back + .16, 2.32, 1.06, .02);
    mesh(staticWorld, box, frame, boardX, 2.39, back + .18, 2.38, .04, .04);
    // A slim shelf with a small plant or lamp at the front edge.
    const shelfX = room.x - room.width / 2 + 1.05;
    mesh(staticWorld, box, wood, shelfX, .72, front - .46, 1.65, .08, .52);
    mesh(staticWorld, box, wood, shelfX, .37, front - .28, .08, .68, .08);
    mesh(staticWorld, box, wood, shelfX, .37, front - .66, .08, .68, .08);
    addLamp(room.x - halfWidth + .62, front - .78);
    addPlant(room.x + halfWidth - .62, front - .78, 1.18);
    if (index % 2 === 0) addPlant(room.x + halfWidth - .62, back + .68, 1.0);
    if (!placeFurniture('bookcase', room.x - halfWidth + .52, back + 3.2, Math.PI / 2)) {
      mesh(staticWorld, box, wood, room.x - halfWidth + .52, .68, back + 3.2, .7, 1.35, 1.25);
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
    mesh(staticWorld, box, palette, x, .032, z, 8.8, .035, 5.8);
    if (!placeFurniture('sofa', x - 2.1, z + 1.65, 0)) {
      mesh(staticWorld, box, fabricBlue, x - 2.1, .45, z + 1.65, 2.2, .62, .86);
    }
    if (!placeFurniture('sofa', x - 2.1, z - 1.55, Math.PI)) {
      mesh(staticWorld, box, fabricBlue, x - 2.1, .45, z - 1.55, 2.2, .62, .86);
    }
    mesh(staticWorld, box, woodLight, x - 2.1, .40, z + .05, 1.8, .08, .8);
    mesh(staticWorld, box, frameDark, x - 2.1, .21, z + .05, .9, .38, .55);
    mesh(staticWorld, box, white, x - 2.1, .51, z + .05, .65, .05, .32);
    if (!placeFurniture('bookcase', x + 3.0, z - 1.85, -Math.PI / 2)) {
      mesh(staticWorld, box, wood, x + 3.0, .68, z - 1.85, .7, 1.35, 1.25);
    }
    addLamp(x + 3.25, z + 1.95);
    addPlant(x + 3.1, z + .7, 1.15);
    addPlant(x + .1, z - 2.25, 1.05);
  }

  function addInstanced(geometry, surface, transforms, colors = null) {
    if (!transforms.length) return null;
    const mesh = new InstancedMesh(geometry, surface, transforms.length);
    const dummy = new Group();
    transforms.forEach((item, index) => {
      dummy.position.set(item.x, item.y, item.z);
      dummy.rotation.set(0, item.rotation || 0, 0);
      dummy.scale.set(item.w, item.h, item.d);
      dummy.updateMatrix();
      mesh.setMatrixAt(index, dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (colors) {
      colors.forEach((color, index) => mesh.setColorAt(index, new Color(color)));
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    staticWorld.add(mesh);
    instancedMeshes.push(mesh);
    return mesh;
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
    if (Array.isArray(layout.floors) && layout.floors.length) {
      for (const floor of layout.floors) {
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
    if (Array.isArray(layout.floors) && layout.floors.length) {
      for (const floor of layout.floors) {
        const slabMap = floorMap.clone();
        slabMap.needsUpdate = true;
        slabMap.repeat.set(Math.max(1, floor.width / 5.5), Math.max(1, floor.depth / 5.5));
        const slabMaterial = floorWood.clone();
        slabMaterial.map = slabMap;
        floorSlabMaterials.push({ material: slabMaterial, map: slabMap });
        mesh(staticWorld, box, base, floor.x, -.30, floor.z, floor.width + .5, .52, floor.depth + .5);
        mesh(staticWorld, box, slabMaterial, floor.x, -.06, floor.z, floor.width, .12, floor.depth);
        mesh(staticWorld, box, wood, floor.x, -.015, floor.z - floor.depth / 2 - .11, floor.width + .36, .10, .22);
        mesh(staticWorld, box, wood, floor.x, -.015, floor.z + floor.depth / 2 + .11, floor.width + .36, .10, .22);
        mesh(staticWorld, box, wood, floor.x - floor.width / 2 - .11, -.015, floor.z, .22, .10, floor.depth + .36);
        mesh(staticWorld, box, wood, floor.x + floor.width / 2 + .11, -.015, floor.z, .22, .10, floor.depth + .36);
      }
    } else {
      mesh(staticWorld, box, base, cx, -.30, cz, spanX + .5, .52, spanZ + .5);
      mesh(staticWorld, box, floorWood, cx, -.06, cz, spanX, .12, spanZ);
      // Thin timber edging finishes the slab instead of an exposed grey platform.
      mesh(staticWorld, box, wood, cx, -.015, minZ - 1.15, spanX + .36, .10, .22);
      mesh(staticWorld, box, wood, cx, -.015, maxZ + 1.15, spanX + .36, .10, .22);
      mesh(staticWorld, box, wood, minX - 1.15, -.015, cz, .22, .10, spanZ + .36);
      mesh(staticWorld, box, wood, maxX + 1.15, -.015, cz, .22, .10, spanZ + .36);
    }

    if (includeLobby || !layout.rooms.length) buildLobby();
    layout.rooms.forEach((room, index) => {
      if (room.kind === 'manager') buildManagerRoom(room);
      else if (room.kind === 'talent') buildTalentHall(room);
      else buildRoom(room, index);
    });
    if (Array.isArray(layout.floors) && layout.floors.length) {
      for (const floor of layout.floors) {
        addSignBoard(floor.sign, floor.kind === 'public' ? 'public' : floor.kind === 'direct' ? 'direct' : 'brand');
      }
    }
    if (layout.rooms.length > 1 && layout.autoFill !== false) {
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
      if (!talent) {
        if (isDetailed) {
          if (placeFurniture('desk', person.x, person.z)) {
            mesh(staticWorld, box, monitor, person.x + .34, 1.10, person.z - .18, .58, .36, .05);
            mesh(staticWorld, box, frameDark, person.x + .34, .93, person.z - .18, .08, .12, .08);
            mesh(staticWorld, box, white, person.x - .32, .865, person.z + .10, .5, .025, .17);
          } else {
            simpleDesks.push({ x: person.x, y: .77, z: person.z, w: 1.52, h: .075, d: .72 });
            simpleDesks.push({ x: person.x, y: .39, z: person.z, w: .96, h: .72, d: .52 });
            simpleMonitors.push({ x: person.x + .34, y: 1.06, z: person.z - .18, w: .56, h: .34, d: .045 });
          }
          if (!placeFurniture('chair', chairX, chairZ, Math.atan2(person.x - chairX, person.z - chairZ))) {
            simpleChairs.push({ x: chairX, y: .37, z: chairZ, w: .46, h: .5, d: .44, rotation: Math.atan2(person.x - chairX, person.z - chairZ) });
          }
        } else {
          simpleDesks.push({ x: person.x, y: .77, z: person.z, w: 1.52, h: .075, d: .72 });
          simpleDesks.push({ x: person.x, y: .39, z: person.z, w: .96, h: .72, d: .52 });
          simpleMonitors.push({ x: person.x + .34, y: 1.06, z: person.z - .18, w: .56, h: .34, d: .045 });
          simpleChairs.push({ x: chairX, y: .37, z: chairZ, w: .46, h: .5, d: .44, rotation: Math.atan2(person.x - chairX, person.z - chairZ) });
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
      })));
      const poolMarkers = markers.filter(marker => marker.pool);
      if (poolMarkers.length) {
        addInstanced(cylinder, talentRing, poolMarkers.map(marker => ({
          x: marker.x, y: .10, z: marker.z, w: 1.06, h: .03, d: 1.06,
        })));
      }
      markerPillars = addInstanced(cylinder, markerMaterial, markers, markerColorsList);
      markerHeads = addInstanced(markerHeadGeometry, markerMaterial, markers.map(marker => {
        const head = marker.pool ? .50 : .42;
        return { x: marker.x, y: marker.y + marker.h / 2 + .14, z: marker.z, w: head, h: head, d: head };
      }), markerColorsList);
      markerIndex = new Map(markers.map((marker, index) => [marker.id, index]));
      markerPoolCount = poolMarkers.length;
    }

    staticWorld.updateMatrixWorld(true);
    staticWorld.traverse(item => { item.matrixAutoUpdate = false; });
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
      ? Math.min(16, Math.max(0, presentation?.overviewCap ?? 6))
      : Math.min(16, Math.max(1, presentation?.maxAvatars ?? 16));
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
    nonAvatars.forEach((person, index) => {
      const color = new Color(personMarkerColor(person));
      markerPillars.setColorAt(index, color);
      markerHeads?.setColorAt(index, color);
    });
    if (markerPillars.instanceColor) markerPillars.instanceColor.needsUpdate = true;
    if (markerHeads?.instanceColor) markerHeads.instanceColor.needsUpdate = true;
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
      for (const person of layout.people) {
        if (!avatarIds.has(person.id)) continue;
        const actor = people.get(person.id) ?? provision(person);
        const { group, lamp, avatar, animator } = actor;
        const [x, z] = personAnchor(person);
        const yaw = person.walking ? Math.atan2(person.walkX - x, person.walkZ - z)
          : person.meeting ? Math.atan2(-x, -5.7 - z) : Math.PI - .38;
        group.position.set(x, 0, z);
        group.rotation.y = yaw;
        lamp.material = statusMaterials.get(person.status) ?? statusMaterials.get('offline');
        if (avatar) avatars++;
        if (!animator) continue;
        animatedAvatars++;
        const pose = person.walking ? 'walk' : person.meeting ? person.speaking ? 'talk' : 'listen' : 'idle';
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
