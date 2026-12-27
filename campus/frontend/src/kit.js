/**
 * Small builder helpers shared by the room and furniture modules.
 */
import {
  THREE,
  PALETTE,
  std,
  basic,
  softBoxGeometry,
  latheGeometry,
  tubeGeometry,
} from './three-extra.js';

export { THREE, PALETTE, std, basic };

const geoCache = new Map();
const matCache = new Map();

export function mat(color, opts = {}) {
  const key = `${color}:${JSON.stringify(opts)}`;
  if (!matCache.has(key)) matCache.set(key, std(color, opts));
  return matCache.get(key);
}

function cached(key, make) {
  if (!geoCache.has(key)) geoCache.set(key, make());
  return geoCache.get(key);
}

export function boxGeo(w, h, d) {
  return cached(`box:${w}:${h}:${d}`, () => new THREE.BoxGeometry(w, h, d));
}

export function sphereGeo(r, ws = 18, hs = 14) {
  return cached(`sphere:${r}:${ws}:${hs}`, () => new THREE.SphereGeometry(r, ws, hs));
}

export function cylGeo(rt, rb, h, seg = 18, open = false) {
  return cached(`cyl:${rt}:${rb}:${h}:${seg}:${open}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
}

export function planeGeo(w, h) {
  return cached(`plane:${w}:${h}`, () => new THREE.PlaneGeometry(w, h));
}

export function softGeo(w, h, d, roundness = 0.3, segU = 8, segV = 14) {
  return cached(`soft:${w}:${h}:${d}:${roundness}:${segU}:${segV}`, () =>
    softBoxGeometry(w, h, d, roundness, segU, segV),
  );
}

function applyOpts(mesh, opts = {}) {
  if (opts.rx || opts.ry || opts.rz) mesh.rotation.set(opts.rx || 0, opts.ry || 0, opts.rz || 0);
  if (opts.scale) {
    if (Array.isArray(opts.scale)) mesh.scale.set(opts.scale[0], opts.scale[1], opts.scale[2]);
    else mesh.scale.setScalar(opts.scale);
  }
  mesh.castShadow = opts.cast !== false;
  mesh.receiveShadow = opts.receive !== false;
  if (opts.name) mesh.name = opts.name;
  if (opts.renderOrder !== undefined) mesh.renderOrder = opts.renderOrder;
  if (opts.interact) mesh.userData.interact = opts.interact;
  if (opts.userData) Object.assign(mesh.userData, opts.userData);
  return mesh;
}

export function addMesh(parent, geometry, material, x = 0, y = 0, z = 0, opts = {}) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  applyOpts(mesh, opts);
  parent.add(mesh);
  return mesh;
}

export function addBox(parent, w, h, d, material, x, y, z, opts = {}) {
  return addMesh(parent, boxGeo(w, h, d), material, x, y, z, opts);
}

export function addSoft(parent, w, h, d, roundness, material, x, y, z, opts = {}) {
  return addMesh(parent, softGeo(w, h, d, roundness), material, x, y, z, opts);
}

export function addSphere(parent, r, material, x, y, z, opts = {}) {
  return addMesh(parent, sphereGeo(r, opts.ws || 18, opts.hs || 14), material, x, y, z, opts);
}

export function addCyl(parent, rt, rb, h, material, x, y, z, opts = {}) {
  return addMesh(parent, cylGeo(rt, rb, h, opts.seg || 18, opts.open || false), material, x, y, z, opts);
}

export function addPlane(parent, w, h, material, x, y, z, opts = {}) {
  return addMesh(parent, planeGeo(w, h), material, x, y, z, opts);
}

export function addLathe(parent, profile, material, x, y, z, opts = {}) {
  const geo = cached(`lathe:${JSON.stringify(profile)}:${opts.seg || 28}`, () => latheGeometry(profile, opts.seg || 28));
  return addMesh(parent, geo, material, x, y, z, opts);
}

export function addTube(parent, points, radius, material, x = 0, y = 0, z = 0, opts = {}) {
  const geo = tubeGeometry(points, radius, opts.radial || 7, opts.taper === undefined ? 1 : opts.taper);
  return addMesh(parent, geo, material, x, y, z, opts);
}

let blobMaterial = null;
const blobMaterials = new Map();
export function addBlob(parent, blobTexture, x, z, w, d, opacity = 0.5, y = 0.018) {
  const key = opacity.toFixed(2);
  if (!blobMaterials.has(key)) {
    blobMaterials.set(
      key,
      new THREE.MeshBasicMaterial({
        map: blobTexture,
        transparent: true,
        opacity,
        depthWrite: false,
        toneMapped: false,
      }),
    );
  }
  const mesh = new THREE.Mesh(planeGeo(1, 1), blobMaterials.get(key));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.scale.set(w, d, 1);
  mesh.renderOrder = 1;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  parent.add(mesh);
  return mesh;
}

let hitMaterial = null;
export function addHitbox(parent, w, h, d, x, y, z, action, opts = {}) {
  if (!hitMaterial) {
    hitMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
      side: THREE.DoubleSide,
    });
  }
  const mesh = new THREE.Mesh(boxGeo(w, h, d), hitMaterial);
  mesh.position.set(x, y, z);
  if (opts.ry) mesh.rotation.y = opts.ry;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.userData.interact = action;
  mesh.userData.hitbox = true;
  mesh.renderOrder = -1;
  parent.add(mesh);
  return mesh;
}

const bookMats = new Map();
export function bookMaterial(color) {
  if (!bookMats.has(color)) {
    bookMats.set(color, std(color, { roughness: 0.88 }));
  }
  return bookMats.get(color);
}

/**
 * A simple standing book. Spine faces +Z.
 */
export function addBook(parent, x, y, z, opts = {}) {
  const { w = 0.1, h = 0.42, d = 0.28, color = 0xc27a5e, lean = 0, ry = 0, band = true, cast = true } = opts;
  const g = new THREE.Group();
  g.position.set(x, y + h / 2, z);
  g.rotation.set(0, ry, lean);
  const cover = addBox(g, w, h, d, bookMaterial(color), 0, 0, 0, { cast });
  if (band) {
    const bandColor = opts.bandColor || 0xf3e5cf;
    addBox(g, w + 0.004, h * 0.075, 0.014, bookMaterial(bandColor), 0, h * 0.28, d / 2 + 0.006, {
      cast: false,
    });
    addBox(g, w + 0.004, h * 0.04, 0.014, bookMaterial(bandColor), 0, -h * 0.3, d / 2 + 0.006, {
      cast: false,
    });
  }
  parent.add(g);
  return { group: g, cover };
}

/** Horizontal book stack. */
export function addBookStack(parent, x, y, z, count, colors, opts = {}) {
  const { w = 0.42, h = 0.075, d = 0.3, ry = 0 } = opts;
  for (let i = 0; i < count; i++) {
    addBox(parent, w - i * 0.025, h, d - (i % 2) * 0.02, bookMaterial(colors[i % colors.length]), x + (i % 2 ? 0.018 : -0.012), y + h / 2 + i * h, z, {
      ry: ry + (i % 2 ? 0.08 : -0.05),
      cast: false,
    });
  }
  return y + count * h;
}

/**
 * Framed wall art. Local +Z is the viewing side.
 */
export function addPictureFrame(parent, opts) {
  const {
    w = 0.9,
    h = 1.15,
    x = 0,
    y = 3.4,
    z = 0,
    ry = 0,
    texture,
    frameColor = PALETTE.oakDark,
    frameWidth = 0.065,
    depth = 0.055,
    matte = 0.0,
  } = opts;
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = ry;
  const frameMat = mat(frameColor, { roughness: 0.72 });
  const totalW = w + frameWidth * 2;
  const totalH = h + frameWidth * 2;
  addBox(g, totalW, frameWidth, depth, frameMat, 0, h / 2 + frameWidth / 2, 0);
  addBox(g, totalW, frameWidth, depth, frameMat, 0, -h / 2 - frameWidth / 2, 0);
  addBox(g, frameWidth, h, depth, frameMat, -w / 2 - frameWidth / 2, 0, 0);
  addBox(g, frameWidth, h, depth, frameMat, w / 2 + frameWidth / 2, 0, 0);
  if (matte > 0) {
    addPlane(g, w, h, mat(0xf8f0e3, { roughness: 0.95 }), 0, 0, depth / 2 - 0.01, { cast: false });
    addPlane(
      g,
      w - matte * 2,
      h - matte * 2,
      new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }),
      0,
      0,
      depth / 2 - 0.004,
      { cast: false, receive: false },
    );
  } else {
    addPlane(g, w, h, new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }), 0, 0, depth / 2 - 0.004, {
      cast: false,
      receive: false,
    });
  }
  parent.add(g);
  return g;
}

/** Small round wall mirror. */
export function addRoundMirror(parent, x, y, z, radius, ry = 0, frameColor = PALETTE.brass) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = ry;
  addCyl(g, radius, radius, 0.045, mat(frameColor, { metalness: 0.65, roughness: 0.34 }), 0, 0, 0, {
    rx: Math.PI / 2,
    seg: 36,
  });
  addCyl(
    g,
    radius * 0.86,
    radius * 0.86,
    0.02,
    std(0xbfd3d8, { metalness: 0.82, roughness: 0.16, emissive: 0x223344, emissiveIntensity: 0.18 }),
    0,
    0,
    0.032,
    { rx: Math.PI / 2, seg: 36, cast: false },
  );
  parent.add(g);
  return g;
}

/** Cozy ceramic mug with coffee + handle. */
export function addMug(parent, x, y, z, color = 0xf4ead8, opts = {}) {
  const s = opts.scale || 1;
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = opts.ry || 0;
  g.scale.setScalar(s);
  const profile = [
    [0, 0],
    [0.075, 0],
    [0.095, 0.02],
    [0.1, 0.2],
    [0.092, 0.205],
    [0.082, 0.2],
    [0.08, 0.045],
    [0, 0.045],
  ];
  addLathe(g, profile, mat(color, { roughness: 0.35 }), 0, 0, 0, { seg: 22 });
  addCyl(g, 0.079, 0.079, 0.012, mat(0x4b2f20, { roughness: 0.25 }), 0, 0.188, 0, { seg: 20, cast: false });
  addTube(
    g,
    [
      [0.095, 0.165, 0],
      [0.165, 0.15, 0],
      [0.18, 0.09, 0],
      [0.1, 0.06, 0],
    ],
    0.018,
    mat(color, { roughness: 0.4 }),
    0,
    0,
    0,
    { radial: 6 },
  );
  parent.add(g);
  return g;
}

/** Small vase with a couple of stems and leaves / berries. */
export function addBudVase(parent, x, y, z, opts = {}) {
  const { scale = 1, vaseColor = 0xe8d9c3, leafColor = 0x7e9071, bloomColor = 0xd9a750, blooms = 3, seed = 3 } = opts;
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(scale);
  addLathe(
    g,
    [
      [0, 0],
      [0.1, 0],
      [0.14, 0.07],
      [0.135, 0.2],
      [0.075, 0.32],
      [0.07, 0.37],
      [0.058, 0.37],
      [0.058, 0.33],
      [0, 0.33],
    ],
    mat(vaseColor, { roughness: 0.4 }),
    0,
    0,
    0,
    { seg: 20 },
  );
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  for (let i = 0; i < blooms; i++) {
    const a = (i / blooms) * Math.PI * 2 + rnd() * 0.6;
    const lean = 0.12 + rnd() * 0.12;
    const top = [Math.cos(a) * lean, 0.62 + rnd() * 0.14, Math.sin(a) * lean];
    addTube(
      g,
      [
        [0, 0.33, 0],
        [top[0] * 0.4, 0.46, top[2] * 0.4],
        top,
      ],
      0.011,
      mat(leafColor, { roughness: 0.8 }),
      0,
      0,
      0,
      { radial: 5, cast: false },
    );
    addSphere(g, 0.055 + rnd() * 0.02, mat(bloomColor, { roughness: 0.7 }), top[0], top[1] + 0.02, top[2], {
      ws: 10,
      hs: 8,
      cast: false,
    });
    addSphere(g, 0.03, mat(0xf4e4c8, { roughness: 0.7 }), top[0] + 0.01, top[1] + 0.05, top[2], {
      ws: 8,
      hs: 6,
      cast: false,
    });
    for (let l = 0; l < 2; l++) {
      const ly = 0.44 + l * 0.09;
      addSphere(g, 0.05, mat(leafColor, { roughness: 0.85 }), top[0] * (0.5 + l * 0.3) + (l ? 0.05 : -0.05), ly, top[2] * (0.5 + l * 0.3), {
        ws: 8,
        hs: 6,
        scale: [1.5, 0.5, 0.8],
        cast: false,
      });
    }
  }
  parent.add(g);
  return g;
}
