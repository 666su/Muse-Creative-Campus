/**
 * Signature decor sets for the per-member 3D studio themes.
 *
 * The base room already varies by palette, textures and wall art. Each theme
 * additionally gets one clearly readable "signature corner" plus a matching
 * wall piece so two members never feel like the same template recoloured.
 */
import { THREE, PALETTE, basic } from './three-extra.js';
import {
  mat,
  addBox,
  addSoft,
  addCyl,
  addSphere,
  addPlane,
  addLathe,
  addTube,
  addPictureFrame,
  addBook,
  addBookStack,
  addRoundMirror,
} from './kit.js';

const pick = (value, fallback) => (Number.isFinite(value) ? value : fallback);

export function buildThemeDecor(ctx) {
  const { root, theme: T, layout = null, artTextures, lampShades, blobTex, addBlob } = ctx;
  if (!T || !T.decor || !artTextures) return null;
  const accent = pick(T.accent, PALETTE.rust);
  const accentDeep = pick(T.accentDeep, PALETTE.rustDeep);
  const wood = {
    oak: pick(T?.wood?.oak, PALETTE.oak),
    oakLight: pick(T?.wood?.oakLight, PALETTE.oakLight),
    oakDark: pick(T?.wood?.oakDark, PALETTE.oakDark),
    walnut: pick(T?.wood?.walnut, PALETTE.walnut),
    walnutDark: pick(T?.wood?.walnutDark, PALETTE.walnutDark),
  };
  const soft = {
    cushionA: pick(T?.soft?.cushionA, PALETTE.mustard),
    cushionB: pick(T?.soft?.cushionB, PALETTE.rust),
    cushionC: pick(T?.soft?.cushionC, PALETTE.sage),
    throw: pick(T?.soft?.throw, 0xf3e8d7),
    tray: pick(T?.soft?.tray, 0xe9dcc8),
    bedding: pick(T?.soft?.bedding, 0xf7f0e4),
  };
  const plant = pick(T.plant, 0x6f8b6b);
  const brass = pick(T.brass, PALETTE.brass);
  const dark = pick(T.dark, 0x2e2723);
  const rattan = pick(T.rattan, 0xcaa477);
  const books = Array.isArray(T.books) && T.books.length ? T.books : [accent, accentDeep, 0xe9d8bd];
  const artList = Array.isArray(T.art) && T.art.length ? T.art : ['sunrise', 'botanical', 'balance', 'moon', 'waves'];
  const art = (index) => artTextures[artList[index % artList.length]] || artTextures.sunrise;
  const decorPos = layout && layout.decor ? layout.decor : { x: 1.05, z: 1.15, wallZ: -0.45 };
  const floor = { x: decorPos.x, z: decorPos.z };
  const wallZ = Number.isFinite(decorPos.wallZ) ? decorPos.wallZ : -0.45;
  const group = new THREE.Group();
  group.name = `theme-decor-${T.decor}`;
  root.add(group);
  const blob = (x, z, w, d, o = 0.4) => addBlob(root, blobTex, x, z, w, d, o);

  const build = DECOR_BUILDERS[T.decor];
  if (typeof build !== 'function') return group;
  build({
    group,
    root,
    T,
    accent,
    accentDeep,
    wood,
    soft,
    plant,
    brass,
    dark,
    rattan,
    books,
    art,
    wallZ,
    floor,
    lampShades,
    blob,
  });
  return group;
}

function makePlantPot(parent, x, y, z, size, potColor, leafColor) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(size);
  parent.add(g);
  addLathe(
    g,
    [
      [0, 0],
      [0.18, 0],
      [0.24, 0.06],
      [0.22, 0.32],
      [0.18, 0.34],
      [0.16, 0.3],
      [0, 0.3],
    ],
    mat(potColor, { roughness: 0.86 }),
    0, 0, 0, { seg: 20 },
  );
  addCyl(g, 0.2, 0.2, 0.03, mat(0x6b5138, { roughness: 0.9 }), 0, 0.31, 0, { seg: 18, cast: false });
  const leaves = [
    [0, 0.72, 0, 0.22],
    [0.18, 0.62, 0.08, 0.16],
    [-0.16, 0.64, -0.06, 0.16],
    [0.05, 0.58, -0.17, 0.15],
    [-0.08, 0.6, 0.16, 0.15],
    [0.14, 0.82, -0.08, 0.13],
  ];
  for (const [lx, ly, lz, r] of leaves) {
    addSphere(g, r, mat(leafColor, { roughness: 0.9 }), lx, ly, lz, {
      scale: [1, 1.35, 0.8],
      ws: 10,
      hs: 8,
      cast: false,
    });
  }
  return g;
}

function buildMusic({ group, accent, accentDeep, wood, soft, dark, brass, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  g.rotation.y = -0.35;
  group.add(g);
  blob(floor.x, floor.z, 2.0, 1.45, 0.42);
  // record crate
  addBox(g, 0.8, 0.46, 0.58, mat(wood.oakDark, { roughness: 0.76 }), 0, 0.23, 0);
  addBox(g, 0.76, 0.04, 0.54, mat(wood.walnut, { roughness: 0.7 }), 0, 0.48, 0, { cast: false });
  const sleeveColors = [accent, soft.cushionA, soft.cushionC, wood.oakLight, accentDeep, soft.tray];
  for (let i = 0; i < 6; i += 1) {
    addBox(g, 0.46, 0.44, 0.025, mat(sleeveColors[i % sleeveColors.length], { roughness: 0.62 }),
      -0.26 + i * 0.085, 0.51, (i % 2 ? 0.05 : -0.05), { ry: 0.06 * ((i % 3) - 1), cast: false });
  }
  // small amp
  addBox(g, 0.5, 0.62, 0.42, mat(dark, { roughness: 0.58 }), 0.76, 0.31, -0.06);
  addCyl(g, 0.17, 0.17, 0.03, mat(0x3a332e, { roughness: 0.7 }), 0.76, 0.34, 0.16, { rx: Math.PI / 2, seg: 22, cast: false });
  addCyl(g, 0.08, 0.08, 0.04, mat(brass, { metalness: 0.62, roughness: 0.34 }), 0.76, 0.34, 0.175, { rx: Math.PI / 2, seg: 18, cast: false });
  addBox(g, 0.36, 0.03, 0.03, mat(brass, { metalness: 0.62, roughness: 0.34 }), 0.76, 0.56, 0.165, { cast: false });
  // now-playing poster on the left wall
  addPictureFrame(group, {
    w: 0.58, h: 0.76, x: -4.862, y: 3.55, z: wallZ, ry: Math.PI / 2,
    texture: art(1), frameColor: wood.oakDark,
  });
}

function buildCoastal({ group, accent, accentDeep, wood, soft, plant, brass, rattan, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  group.add(g);
  blob(floor.x, floor.z, 1.7, 1.5, 0.38);
  // tall vase with pampas reeds
  addLathe(g, [[0, 0], [0.16, 0], [0.24, 0.12], [0.2, 0.42], [0.13, 0.56], [0.15, 0.6], [0.11, 0.6], [0.1, 0.5], [0, 0.5]],
    mat(accentDeep, { roughness: 0.42 }), 0, 0, 0, { seg: 24 });
  const reedMat = mat(0xcbb68f, { roughness: 0.85 });
  const plumeMat = mat(soft.tray, { roughness: 0.9 });
  for (let i = 0; i < 7; i += 1) {
    const a = (i / 7) * Math.PI * 2;
    const lean = 0.14 + (i % 3) * 0.06;
    const tx = Math.cos(a) * lean;
    const tz = Math.sin(a) * lean;
    const ty = 1.25 + (i % 3) * 0.18;
    addTube(g, [[0, 0.5, 0], [tx * 0.4, 0.9, tz * 0.4], [tx, ty, tz]], 0.012, reedMat, 0, 0, 0, { radial: 5, cast: false });
    addSphere(g, 0.1, plumeMat, tx, ty + 0.1, tz, { scale: [0.7, 1.7, 0.7], ws: 9, hs: 8, cast: false });
  }
  // shells + driftwood
  addSoft(g, 0.56, 0.1, 0.26, 0.5, mat(wood.oakLight, { roughness: 0.8 }), 0.48, 0.05, 0.28, { ry: 0.4 });
  addSphere(g, 0.075, mat(0xe9e2d4, { roughness: 0.6 }), 0.32, 0.09, 0.36, { scale: [1, 0.6, 1], ws: 12, hs: 8, cast: false });
  addSphere(g, 0.06, mat(accent, { roughness: 0.4 }), 0.58, 0.09, 0.2, { ws: 12, hs: 8, cast: false });
  addSphere(g, 0.05, mat(soft.cushionA, { roughness: 0.5 }), 0.5, 0.08, 0.44, { ws: 12, hs: 8, cast: false });
  // surfboard mounted high on the left wall
  addSoft(group, 2.2, 0.56, 0.08, 0.6, mat(accentDeep, { roughness: 0.5 }), -4.84, 4.5, 2.0, { ry: Math.PI / 2 });
  addBox(group, 0.1, 0.58, 0.09, mat(soft.tray, { roughness: 0.7 }), -4.79, 4.5, 2.0, { cast: false });
  // round woven wall hanging
  addCyl(group, 0.38, 0.38, 0.06, mat(rattan, { roughness: 0.9 }), -4.86, 3.55, wallZ, { rz: Math.PI / 2, seg: 30 });
  addCyl(group, 0.27, 0.27, 0.03, mat(accent, { roughness: 0.8 }), -4.82, 3.55, wallZ, { rz: Math.PI / 2, seg: 26, cast: false });
  addCyl(group, 0.15, 0.15, 0.03, mat(soft.tray, { roughness: 0.8 }), -4.8, 3.55, wallZ, { rz: Math.PI / 2, seg: 22, cast: false });
  addPictureFrame(group, {
    w: 0.5, h: 0.66, x: -4.862, y: 3.6, z: wallZ + (wallZ < 0 ? -0.95 : 0.95), ry: Math.PI / 2,
    texture: art(0), frameColor: wood.oakDark,
  });
}

function buildGarden({ group, accent, wood, soft, plant, brass, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  group.add(g);
  blob(floor.x, floor.z, 2.0, 1.6, 0.42);
  makePlantPot(g, -0.28, 0, -0.18, 1.05, accent, plant);
  makePlantPot(g, 0.22, 0, 0.16, 0.78, soft.cushionA, plant);
  makePlantPot(g, 0.42, 0, -0.3, 0.62, darkenColor(accent), plant);
  // watering can
  const can = new THREE.Group();
  can.position.set(-0.05, 0, 0.42);
  can.rotation.y = 0.5;
  g.add(can);
  addCyl(can, 0.14, 0.16, 0.3, mat(soft.cushionC, { roughness: 0.55, metalness: 0.2 }), 0, 0.15, 0, { seg: 20 });
  addTube(can, [[0.1, 0.18, 0], [0.28, 0.3, 0], [0.38, 0.26, 0]], 0.025, mat(soft.cushionC, { roughness: 0.55, metalness: 0.2 }), 0, 0, 0, { radial: 6 });
  addTube(can, [[-0.1, 0.24, 0], [-0.22, 0.32, 0], [-0.2, 0.12, 0], [-0.08, 0.08, 0]], 0.018, mat(soft.cushionC, { roughness: 0.55, metalness: 0.2 }), 0, 0, 0, { radial: 6 });
  // hanging plant on the left wall
  const hang = new THREE.Group();
  hang.position.set(-4.86, 4.05, wallZ);
  group.add(hang);
  addCyl(hang, 0.015, 0.015, 0.5, mat(brass, { metalness: 0.6, roughness: 0.35 }), 0, 0.25, 0, { seg: 8, cast: false });
  addLathe(hang, [[0, 0], [0.13, 0], [0.2, 0.08], [0.18, 0.24], [0, 0.24]], mat(accent, { roughness: 0.86 }), 0, -0.2, 0, { seg: 20 });
  for (const side of [-1, 1]) {
    const pts = [[side * 0.1, 0.02, 0], [side * 0.22, -0.18, 0.04], [side * 0.26, -0.5, 0.02], [side * 0.2, -0.82, 0.05]];
    addTube(hang, pts, 0.012, mat(plant, { roughness: 0.9 }), 0, 0, 0, { radial: 5, cast: false });
    for (let k = 1; k < pts.length; k += 1) {
      addSphere(hang, 0.075, mat(plant, { roughness: 0.9 }), pts[k][0], pts[k][1], pts[k][2] + 0.03, {
        scale: [1.2, 0.55, 0.9], ws: 8, hs: 6, cast: false,
      });
    }
  }
  addPictureFrame(group, {
    w: 0.54, h: 0.7, x: -4.862, y: 3.45, z: wallZ, ry: Math.PI / 2,
    texture: art(1), frameColor: wood.oakDark,
  });
}

function darkenColor(color) {
  // darken a colour slightly for a third pot without importing colour math
  const r = ((color >> 16) & 255) * 0.78;
  const g = ((color >> 8) & 255) * 0.78;
  const b = (color & 255) * 0.78;
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
}

function buildRetro({ group, accent, accentDeep, wood, soft, dark, brass, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  g.rotation.y = 0.3;
  group.add(g);
  blob(floor.x, floor.z, 2.0, 1.6, 0.42);
  // checker side table
  const table = new THREE.Group();
  g.add(table);
  addCyl(table, 0.42, 0.42, 0.06, mat(wood.oakLight, { roughness: 0.6 }), 0, 0.52, 0, { seg: 32 });
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    addCyl(table, 0.1, 0.1, 0.012, mat(i % 2 ? accentDeep : 0xf3e7d3, { roughness: 0.6 }),
      Math.cos(a) * 0.27, 0.555, Math.sin(a) * 0.27, { seg: 14, cast: false });
  }
  addCyl(table, 0.045, 0.045, 0.5, mat(wood.walnutDark, { roughness: 0.6 }), 0, 0.26, 0, { seg: 14 });
  addCyl(table, 0.24, 0.26, 0.04, mat(wood.walnut, { roughness: 0.65 }), 0, 0.02, 0, { seg: 26 });
  // lava lamp
  addLathe(table, [[0, 0], [0.1, 0], [0.14, 0.05], [0.11, 0.16], [0.06, 0.2], [0, 0.2]], mat(brass, { metalness: 0.6, roughness: 0.35 }), 0, 0.56, 0, { seg: 22 });
  addLathe(table, [[0, 0], [0.06, 0], [0.09, 0.1], [0.07, 0.28], [0.04, 0.34], [0, 0.34]], mat(accent, { roughness: 0.3 }), 0, 0.75, 0, { seg: 22 });
  addLathe(table, [[0, 0], [0.04, 0], [0.06, 0.05], [0.04, 0.1], [0, 0.1]], mat(brass, { metalness: 0.6, roughness: 0.35 }), 0, 1.08, 0, { seg: 18 });
  addSphere(table, 0.035, basic(0xffd27a, { toneMapped: false }), 0, 0.88, 0, { ws: 10, hs: 8, cast: false });
  // floor cushions
  addSoft(g, 0.62, 0.16, 0.62, 0.6, mat(soft.cushionA, { roughness: 0.95 }), 0.72, 0.1, 0.38, { ry: 0.5 });
  addSoft(g, 0.56, 0.14, 0.56, 0.6, mat(soft.cushionB, { roughness: 0.95 }), 0.95, 0.09, -0.16, { ry: -0.3 });
  // sunburst wall mirror
  const sx = -4.84;
  const sy = 3.6;
  addRoundMirror(group, sx, sy, wallZ, 0.32, Math.PI / 2, brass);
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    addBox(group, 0.035, 0.34, 0.035, mat(brass, { metalness: 0.62, roughness: 0.35 }),
      sx, sy + Math.sin(a) * 0.56, wallZ + Math.cos(a) * 0.56, { rx: -a, cast: false });
  }
  addPictureFrame(group, {
    w: 0.5, h: 0.64, x: -4.862, y: 3.5, z: wallZ + (wallZ < 0 ? -0.9 : 0.9), ry: Math.PI / 2,
    texture: art(2), frameColor: wood.oakDark,
  });
}

function buildReading({ group, accent, accentDeep, wood, soft, brass, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  group.add(g);
  blob(floor.x, floor.z, 2.1, 1.7, 0.42);
  // beanbag reading seat
  addLathe(g, [[0, 0.02], [0.5, 0.02], [0.62, 0.16], [0.58, 0.38], [0.42, 0.52], [0.2, 0.56], [0, 0.54]],
    mat(accent, { roughness: 0.96 }), 0, 0, 0, { seg: 30 });
  addSphere(g, 0.09, mat(accentDeep, { roughness: 0.95 }), 0, 0.56, 0, { ws: 12, hs: 8, cast: false });
  // stack of books next to the beanbag
  addBookStack(g, 0.72, 0.02, 0.36, 4, [soft.cushionA, soft.cushionB, soft.tray, accentDeep], { w: 0.4, h: 0.07, d: 0.3, ry: 0.3 });
  addBook(g, 0.62, 0.02, -0.28, { w: 0.09, h: 0.44, d: 0.3, color: accentDeep, lean: -0.18, ry: 0.2 });
  addBook(g, 0.74, 0.02, -0.26, { w: 0.08, h: 0.4, d: 0.3, color: soft.cushionA, lean: -0.1, ry: 0.2 });
  // small floor reading lamp
  addCyl(g, 0.14, 0.17, 0.04, mat(brass, { metalness: 0.62, roughness: 0.34 }), -0.5, 0.02, -0.2, { seg: 22 });
  addCyl(g, 0.025, 0.025, 1.15, mat(brass, { metalness: 0.62, roughness: 0.34 }), -0.5, 0.6, -0.2, { seg: 12 });
  const shadeMat = mat(soft.cushionA, { roughness: 0.85, side: THREE.DoubleSide });
  addLathe(g, [[0.1, 0], [0.24, 0.28], [0.22, 0.3], [0.08, 0.02]], shadeMat, -0.5, 1.16, -0.2, { seg: 24 });
  // floating bookshelf on the left wall
  addBox(group, 0.26, 0.055, 1.1, mat(wood.oakDark, { roughness: 0.7 }), -4.84, 3.15, wallZ);
  for (let i = 0; i < 7; i += 1) {
    addBook(group, -4.8, 3.18, wallZ - 0.46 + i * 0.13, {
      w: 0.07, h: 0.32 + (i % 3) * 0.06, d: 0.22,
      color: [soft.cushionA, accent, accentDeep, soft.tray, soft.cushionC][i % 5],
      ry: Math.PI / 2,
    });
  }
  addPictureFrame(group, {
    w: 0.56, h: 0.72, x: -4.862, y: 3.95, z: wallZ, ry: Math.PI / 2,
    texture: art(0), frameColor: wood.oakDark,
  });
}

function buildTea({ group, accent, accentDeep, wood, soft, brass, dark, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  group.add(g);
  blob(floor.x, floor.z, 2.0, 1.6, 0.4);
  // low tea table
  addSoft(g, 0.92, 0.1, 0.92, 0.3, mat(wood.oak, { roughness: 0.62 }), 0, 0.36, 0);
  for (const [lx, lz] of [[-0.34, -0.34], [0.34, -0.34], [-0.34, 0.34], [0.34, 0.34]]) {
    addBox(g, 0.08, 0.34, 0.08, mat(wood.oakDark, { roughness: 0.66 }), lx, 0.17, lz);
  }
  // teapot
  const pot = new THREE.Group();
  pot.position.set(0, 0.41, 0);
  g.add(pot);
  addSphere(pot, 0.15, mat(accentDeep, { roughness: 0.34 }), 0, 0.14, 0, { scale: [1, 0.9, 1], ws: 20, hs: 14 });
  addCyl(pot, 0.08, 0.09, 0.035, mat(accentDeep, { roughness: 0.34 }), 0, 0.28, 0, { seg: 18 });
  addSphere(pot, 0.035, mat(accentDeep, { roughness: 0.34 }), 0, 0.32, 0, { ws: 10, hs: 8 });
  addTube(pot, [[0.13, 0.14, 0], [0.24, 0.19, 0], [0.28, 0.28, 0]], 0.025, mat(accentDeep, { roughness: 0.34 }), 0, 0, 0, { radial: 6 });
  addTube(pot, [[-0.14, 0.16, 0], [-0.26, 0.16, 0], [-0.26, 0.04, 0], [-0.13, 0.04, 0]], 0.02, mat(accentDeep, { roughness: 0.34 }), 0, 0, 0, { radial: 6 });
  // cups
  for (const [cx, cz] of [[0.28, 0.2], [-0.26, 0.26], [0.12, -0.3]]) {
    addCyl(g, 0.055, 0.045, 0.07, mat(soft.tray, { roughness: 0.35 }), cx, 0.45, cz, { seg: 18 });
    addCyl(g, 0.04, 0.04, 0.008, mat(0x6b8a6a, { roughness: 0.6 }), cx, 0.487, cz, { seg: 14, cast: false });
  }
  // floor cushions
  addSoft(g, 0.58, 0.14, 0.58, 0.6, mat(soft.cushionA, { roughness: 0.95 }), 0.86, 0.08, 0.2, { ry: 0.4 });
  addSoft(g, 0.58, 0.14, 0.58, 0.6, mat(soft.cushionC, { roughness: 0.95 }), -0.86, 0.08, 0.24, { ry: -0.3 });
  // hanging scroll
  addBox(group, 0.05, 1.5, 0.08, mat(wood.walnutDark, { roughness: 0.6 }), -4.86, 3.6, wallZ - 0.5, { cast: false });
  addBox(group, 0.05, 1.5, 0.08, mat(wood.walnutDark, { roughness: 0.6 }), -4.86, 3.6, wallZ + 0.5, { cast: false });
  addPictureFrame(group, {
    w: 0.9, h: 1.4, x: -4.862, y: 3.6, z: wallZ, ry: Math.PI / 2,
    texture: art(3), frameColor: wood.oakDark,
  });
}

function buildStudio({ group, accent, accentDeep, wood, soft, dark, brass, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  g.rotation.y = -0.4;
  group.add(g);
  blob(floor.x, floor.z, 2.0, 1.6, 0.42);
  // easel
  const easel = new THREE.Group();
  g.add(easel);
  addBox(easel, 0.07, 1.7, 0.07, mat(wood.oak, { roughness: 0.66 }), -0.3, 0.85, 0.12, { rx: -0.16 });
  addBox(easel, 0.07, 1.7, 0.07, mat(wood.oak, { roughness: 0.66 }), 0.3, 0.85, 0.12, { rx: -0.16 });
  addBox(easel, 0.07, 1.7, 0.07, mat(wood.oakDark, { roughness: 0.66 }), 0, 0.85, -0.32, { rx: 0.24 });
  addBox(easel, 0.78, 0.06, 0.12, mat(wood.oakDark, { roughness: 0.66 }), 0, 0.86, 0.14);
  // canvas with the member's own art
  const canvasMat = new THREE.MeshBasicMaterial({ map: art(2), toneMapped: false });
  addBox(easel, 0.76, 0.94, 0.045, mat(soft.tray, { roughness: 0.85 }), 0, 1.4, 0.12, { rx: -0.16 });
  addPlane(easel, 0.7, 0.88, canvasMat, 0, 1.4, 0.15, { rx: -0.16, cast: false, receive: false });
  // paint cans + brush jar
  for (let i = 0; i < 3; i += 1) {
    addCyl(g, 0.1, 0.1, 0.2, mat(soft.tray, { roughness: 0.6, metalness: 0.3 }), 0.62 + i * 0.05, 0.1, 0.3 - i * 0.18, { seg: 18 });
    addCyl(g, 0.085, 0.085, 0.012, mat([accent, accentDeep, soft.cushionA][i], { roughness: 0.5 }), 0.62 + i * 0.05, 0.205, 0.3 - i * 0.18, { seg: 16, cast: false });
  }
  addCyl(g, 0.11, 0.09, 0.24, mat(soft.cushionC, { roughness: 0.6 }), -0.66, 0.12, 0.26, { seg: 18 });
  for (let i = 0; i < 4; i += 1) {
    addCyl(g, 0.012, 0.008, 0.42, mat(wood.oakDark, { roughness: 0.6 }), -0.7 + i * 0.03, 0.34, 0.26 + (i % 2) * 0.03, { rz: 0.12 * (i - 1.5), seg: 8 });
    addSphere(g, 0.025, mat(i % 2 ? accent : dark, { roughness: 0.6 }), -0.7 + i * 0.03 + 0.02 * (i - 1.5), 0.55, 0.26 + (i % 2) * 0.03, { ws: 8, hs: 6, cast: false });
  }
  // pegboard wall with sketches
  addBox(group, 0.08, 0.9, 1.2, mat(wood.oakLight, { roughness: 0.8 }), -4.86, 3.55, wallZ);
  addPictureFrame(group, {
    w: 0.42, h: 0.54, x: -4.8, y: 3.78, z: wallZ - 0.28, ry: Math.PI / 2,
    texture: art(1), frameColor: wood.oakDark,
  });
  addPictureFrame(group, {
    w: 0.42, h: 0.54, x: -4.8, y: 3.78, z: wallZ + 0.28, ry: Math.PI / 2,
    texture: art(4), frameColor: wood.oakDark,
  });
  addBox(group, 0.05, 0.12, 0.9, mat(wood.oakDark, { roughness: 0.7 }), -4.78, 3.34, wallZ);
  addCyl(group, 0.04, 0.04, 0.16, mat(accent, { roughness: 0.6 }), -4.72, 3.34, wallZ - 0.25, { rz: Math.PI / 2, seg: 12, cast: false });
  addCyl(group, 0.04, 0.04, 0.16, mat(accentDeep, { roughness: 0.6 }), -4.72, 3.34, wallZ + 0.15, { rz: Math.PI / 2, seg: 12, cast: false });
}

function buildPlayful({ group, accent, accentDeep, wood, soft, brass, art, wallZ, blob, floor }) {
  const g = new THREE.Group();
  g.position.set(floor.x, 0, floor.z);
  group.add(g);
  blob(floor.x, floor.z, 2.0, 1.6, 0.42);
  // pastel round pouf
  addLathe(g, [[0, 0.02], [0.4, 0.02], [0.48, 0.1], [0.46, 0.32], [0.32, 0.42], [0, 0.42]],
    mat(accent, { roughness: 0.96 }), -0.18, 0, -0.1, { seg: 28 });
  addCyl(g, 0.475, 0.475, 0.04, mat(soft.cushionA, { roughness: 0.95 }), -0.18, 0.2, -0.1, { seg: 28, cast: false });
  // plush bunny toy
  const toy = new THREE.Group();
  toy.position.set(0.46, 0.0, 0.32);
  toy.rotation.y = 0.5;
  g.add(toy);
  addSphere(toy, 0.16, mat(soft.tray, { roughness: 0.95 }), 0, 0.2, 0, { scale: [1, 1.1, 0.9], ws: 14, hs: 12 });
  addSphere(toy, 0.12, mat(soft.tray, { roughness: 0.95 }), 0, 0.44, 0.02, { ws: 14, hs: 12 });
  addSphere(toy, 0.04, mat(accentDeep, { roughness: 0.9 }), -0.04, 0.48, 0.12, { ws: 8, hs: 6, cast: false });
  addSphere(toy, 0.04, mat(accentDeep, { roughness: 0.9 }), 0.04, 0.48, 0.12, { ws: 8, hs: 6, cast: false });
  for (const side of [-1, 1]) {
    addSphere(toy, 0.05, mat(soft.tray, { roughness: 0.95 }), side * 0.07, 0.62, 0, { scale: [0.7, 1.9, 0.6], ws: 8, hs: 8 });
  }
  // tiny cake table
  const cake = new THREE.Group();
  cake.position.set(0.62, 0, -0.32);
  g.add(cake);
  addCyl(cake, 0.22, 0.22, 0.04, mat(soft.tray, { roughness: 0.6 }), 0, 0.42, 0, { seg: 24 });
  addCyl(cake, 0.03, 0.03, 0.4, mat(wood.oakLight, { roughness: 0.6 }), 0, 0.21, 0, { seg: 12 });
  addCyl(cake, 0.17, 0.19, 0.05, mat(wood.oak, { roughness: 0.6 }), 0, 0.025, 0, { seg: 22 });
  addCyl(cake, 0.13, 0.13, 0.1, mat(accent, { roughness: 0.85 }), 0, 0.49, 0, { seg: 22 });
  addCyl(cake, 0.135, 0.135, 0.03, mat(soft.tray, { roughness: 0.8 }), 0, 0.55, 0, { seg: 22, cast: false });
  addSphere(cake, 0.028, mat(accentDeep, { roughness: 0.7 }), 0, 0.59, 0, { ws: 10, hs: 8, cast: false });
  // bunting garland across the back wall near the ceiling
  const colors = [accent, soft.cushionA, soft.cushionC, soft.cushionB, soft.tray];
  for (let i = 0; i < 13; i += 1) {
    const t = i / 12;
    const x = -4.5 + t * 4.9;
    const y = 4.72 - Math.sin(t * Math.PI) * 0.26;
    addBox(group, 0.2, 0.2, 0.02, mat(colors[i % colors.length], { roughness: 0.8 }), x, y, -3.8, { rz: Math.PI / 4, cast: false });
  }
  addTube(group, [[-4.6, 4.78, -3.8], [-2.1, 4.62, -3.8], [0.5, 4.78, -3.8]], 0.012, mat(wood.walnutDark, { roughness: 0.7 }), 0, 0, 0, { radial: 5, cast: false });
  // cloud shelf + small frame on left wall
  addSphere(group, 0.22, mat(soft.tray, { roughness: 0.9 }), -4.86, 3.55, wallZ - 0.2, { scale: [0.4, 1, 1.4], ws: 14, hs: 10 });
  addSphere(group, 0.18, mat(soft.tray, { roughness: 0.9 }), -4.86, 3.55, wallZ + 0.18, { scale: [0.4, 1, 1.2], ws: 14, hs: 10 });
  addPictureFrame(group, {
    w: 0.52, h: 0.66, x: -4.862, y: 3.2, z: wallZ + 0.95, ry: Math.PI / 2,
    texture: art(1), frameColor: wood.oakDark,
  });
}

const DECOR_BUILDERS = {
  music: buildMusic,
  coastal: buildCoastal,
  garden: buildGarden,
  retro: buildRetro,
  reading: buildReading,
  tea: buildTea,
  studio: buildStudio,
  playful: buildPlayful,
};
