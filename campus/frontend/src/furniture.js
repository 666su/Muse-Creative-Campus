/**
 * Furniture, props and small stories for the Muse studio.
 * GLB models (Kenney CC0) are loaded from /assets/furniture; everything
 * else is procedural geometry and canvas textures.
 */
import { THREE, PALETTE, makeRng, std, basic, discGeometry } from './three-extra.js';
import {
  mat,
  addBox,
  addSoft,
  addCyl,
  addSphere,
  addPlane,
  addLathe,
  addTube,
  addBlob,
  addHitbox,
  addBook,
  addBookStack,
  addMug,
  addBudVase,
  addPictureFrame,
  addRoundMirror,
} from './kit.js';
import { makeScreenTexture, makeVinylTexture } from './textures.js';

const BOOK_COLORS = [
  0xc27a5e, 0x8c9b7f, 0xd8a64e, 0x6f7d9b, 0xe9d8bd, 0xa45f45, 0x4b5a6b, 0xdfb28a, 0x7c8a5e, 0xf3e7d3,
  0xb96a6a, 0x5f6f63, 0xc98f62,
];

export async function buildFurniture(ctx) {
  const { root, LAYOUT, M, blobTex, loadModel, lampShades, studioName, artTextures } = ctx;
  const L = LAYOUT;

  /* ======================================================================
     GLB furniture
     ====================================================================== */
  const [deskModel, chairModel, sofaModel, bookcaseModel, lampModel, plantModel, plantModel2, plantModel3] = await Promise.all([
    loadModel('/assets/furniture/desk.glb', {
      name: 'desk',
      scale: [3.1, 3.1, 3.1],
      position: [L.desk.x, 0, L.desk.z],
      recolor: {
        wood: { color: PALETTE.oak, roughness: 0.7 },
        metal: { color: 0xe7d8c2, roughness: 0.55 },
      },
    }),
    loadModel('/assets/furniture/chairDesk.glb', {
      name: 'chair',
      scale: [1.85, 1.85, 1.85],
      position: [L.chair.x, 0, L.chair.z],
      rotationY: Math.PI,
      recolor: {
        metalMedium: { color: 0x7a563c, roughness: 0.6, metalness: 0.05 },
        carpet: { color: PALETTE.rust, roughness: 0.94 },
      },
    }),
    loadModel('/assets/furniture/loungeDesignSofa.glb', {
      name: 'sofa',
      scale: [3.0, 3.0, 3.0],
      position: [L.sofa.x, 0, L.sofa.z],
      rotationY: Math.PI / 2,
      recolor: {
        carpetBlue: { color: 0xd9c7ab, roughness: 0.97, metalness: 0 },
        metal: { color: 0x7a563c, roughness: 0.62 },
      },
    }),
    loadModel('/assets/furniture/bookcaseOpenLow.glb', {
      name: 'bookcase',
      scale: [4.0, 5.2, 4.0],
      position: [L.bookshelf.x, 0, L.bookshelf.z],
      recolor: { wood: { color: PALETTE.oak, roughness: 0.72 } },
    }),
    loadModel('/assets/furniture/lampRoundFloor.glb', {
      name: 'floor-lamp',
      scale: [2.75, 2.75, 2.75],
      position: [L.floorLamp.x, 0, L.floorLamp.z],
      recolor: {
        metal: { color: PALETTE.brass, roughness: 0.34, metalness: 0.62 },
        lamp: { color: 0xf7e7c8, roughness: 0.86, emissive: 0xffb45e, shade: true },
      },
      lampShades,
    }),
    loadModel('/assets/furniture/pottedPlant.glb', {
      name: 'plant-right',
      scale: [2.9, 2.9, 2.9],
      position: [L.plant.x, 0, L.plant.z],
      rotationY: 0.7,
      recolor: {
        wood: { color: 0xc27a5e, roughness: 0.86 },
        woodDark: { color: 0xa45f45, roughness: 0.9 },
        plant: { color: 0x6f8b6b, roughness: 0.9 },
      },
    }),
    loadModel('/assets/furniture/pottedPlant.glb', {
      name: 'plant-front',
      scale: [2.0, 2.0, 2.0],
      position: [L.plant2.x, 0, L.plant2.z],
      rotationY: -0.9,
      recolor: {
        wood: { color: 0xd9c7ab, roughness: 0.86 },
        woodDark: { color: 0xb99a78, roughness: 0.9 },
        plant: { color: 0x7f9778, roughness: 0.9 },
      },
    }),
    loadModel('/assets/furniture/pottedPlant.glb', {
      name: 'plant-shelf',
      scale: [1.5, 1.5, 1.5],
      position: [L.bookshelf.x - 0.28, 2.08, L.bookshelf.z],
      rotationY: -0.3,
      recolor: {
        wood: { color: 0xc27a5e, roughness: 0.86 },
        woodDark: { color: 0xa45f45, roughness: 0.9 },
        plant: { color: 0x6f8b6b, roughness: 0.9 },
      },
    }),
  ]);

  /* ======================================================================
     BED
     ====================================================================== */
  const bedGroup = new THREE.Group();
  bedGroup.name = 'bed';
  root.add(bedGroup);
  addBlob(root, blobTex, L.bed.x, -2.25, 3.55, 4.25, 0.48);
  // frame + legs
  addSoft(bedGroup, 2.3, 0.34, 3.05, 0.2, M_oak(), -3.38, 0.26, -2.33);
  for (const lx of [-4.4, -2.36]) {
    for (const lz of [-3.7, -0.96]) {
      addBox(bedGroup, 0.14, 0.18, 0.14, mat(0x6f4a35, { roughness: 0.7 }), lx, 0.08, lz);
    }
  }
  // upholstered headboard + channel tufting + oak frame
  addSoft(bedGroup, 2.44, 1.58, 0.2, 0.24, mat(0xe9dcc7, { roughness: 0.96 }), -3.38, 1.0, -3.86);
  const channelMat = mat(0xe0d1ba, { roughness: 0.96 });
  for (let i = 0; i < 5; i++) {
    addSoft(bedGroup, 0.22, 1.36, 0.11, 0.55, channelMat, -3.38 + (i - 2) * 0.43, 1.0, -3.745);
  }
  addBox(bedGroup, 2.6, 0.085, 0.27, mat(0x7a563c, { roughness: 0.68 }), -3.38, 1.84, -3.84);
  addBox(bedGroup, 0.085, 1.86, 0.27, mat(0x7a563c, { roughness: 0.68 }), -4.64, 0.93, -3.84);
  addBox(bedGroup, 0.085, 1.86, 0.27, mat(0x7a563c, { roughness: 0.68 }), -2.12, 0.93, -3.84);
  // mattress, duvet, folded band, throw
  addSoft(bedGroup, 2.14, 0.3, 2.9, 0.45, mat(0xf7f0e4, { roughness: 0.95 }), -3.38, 0.57, -2.34);
  addSoft(bedGroup, 2.26, 0.27, 2.18, 0.42, mat(0xeee3d1, { roughness: 0.97 }), -3.38, 0.815, -1.93);
  addSoft(bedGroup, 2.28, 0.13, 0.46, 0.5, mat(0xc57e63, { roughness: 0.94 }), -3.38, 0.955, -2.88);
  addSoft(bedGroup, 2.3, 0.11, 0.62, 0.5, mat(0x8c9b7f, { roughness: 0.96 }), -3.38, 0.97, -1.12);
  addBox(bedGroup, 0.035, 0.012, 0.6, mat(0xf0e4d2, { roughness: 0.95 }), -3.92, 1.03, -1.12, { cast: false });
  addBox(bedGroup, 0.035, 0.012, 0.6, mat(0xf0e4d2, { roughness: 0.95 }), -2.84, 1.03, -1.12, { cast: false });
  // sleeping pillows
  addSoft(bedGroup, 0.96, 0.27, 0.62, 0.62, mat(0xf8f1e5, { roughness: 0.96 }), -3.86, 1.06, -3.27, { ry: 0.07 });
  addSoft(bedGroup, 0.96, 0.27, 0.62, 0.62, mat(0xf8f1e5, { roughness: 0.96 }), -2.9, 1.06, -3.26, { ry: -0.06 });
  // decorative cushions
  addSoft(bedGroup, 0.5, 0.42, 0.2, 0.65, mat(0x8c9b7f, { roughness: 0.95 }), -2.62, 1.14, -2.93, { ry: -0.28, rz: 0.05 });
  addSoft(bedGroup, 0.44, 0.36, 0.18, 0.65, mat(0xd8a64e, { roughness: 0.93 }), -4.08, 1.12, -2.97, { ry: 0.3, rz: -0.06 });
  bedGroup.traverse((o) => {
    if (o.isMesh) o.userData.interact = 'bed';
  });
  // slippers by the bed
  addSoft(root, 0.24, 0.09, 0.42, 0.6, mat(0xf2e7d6, { roughness: 0.95 }), -2.02, 0.045, -0.52, { ry: 0.22 });
  addSoft(root, 0.24, 0.09, 0.42, 0.6, mat(0xf2e7d6, { roughness: 0.95 }), -1.74, 0.045, -0.46, { ry: -0.12 });
  addSoft(root, 0.2, 0.05, 0.16, 0.6, mat(0xc57e63, { roughness: 0.95 }), -2.02, 0.085, -0.62, { ry: 0.22, cast: false });
  addSoft(root, 0.2, 0.05, 0.16, 0.6, mat(0xc57e63, { roughness: 0.95 }), -1.75, 0.085, -0.55, { ry: -0.12, cast: false });

  // a throw that appears over the Muse while she sleeps
  const sleepCover = new THREE.Group();
  sleepCover.position.set(L.bed.x, 1.29, -1.75);
  sleepCover.visible = false;
  const coverMat = mat(0xe7dbc8, { roughness: 0.97 });
  addSoft(sleepCover, 2.32, 0.24, 1.34, 0.5, coverMat, 0, 0, 0);
  addSoft(sleepCover, 2.32, 0.15, 0.3, 0.5, mat(0xc57e63, { roughness: 0.94 }), 0, 0.045, -0.58);
  addBox(sleepCover, 0.035, 0.012, 1.28, mat(0xf0e4d2, { roughness: 0.95 }), -0.62, 0.125, 0, { cast: false });
  addBox(sleepCover, 0.035, 0.012, 1.28, mat(0xf0e4d2, { roughness: 0.95 }), 0.62, 0.125, 0, { cast: false });
  root.add(sleepCover);

  function M_oak() {
    return mat(PALETTE.oak, { roughness: 0.72 });
  }

  /* ======================================================================
     NIGHTSTAND + BEDSIDE LAMP
     ====================================================================== */
  const ns = new THREE.Group();
  ns.position.set(L.nightstand.x, 0, L.nightstand.z);
  root.add(ns);
  for (const lx of [-0.34, 0.34]) {
    for (const lz of [-0.26, 0.26]) {
      addCyl(ns, 0.032, 0.026, 0.22, mat(0x7a563c, { roughness: 0.68 }), lx, 0.11, lz, { seg: 10 });
    }
  }
  addSoft(ns, 0.84, 0.62, 0.68, 0.2, mat(PALETTE.oak, { roughness: 0.7 }), 0, 0.53, 0);
  addBox(ns, 0.9, 0.06, 0.74, mat(0x7a563c, { roughness: 0.66 }), 0, 0.87, 0);
  addSoft(ns, 0.7, 0.22, 0.045, 0.25, mat(0xe7d8c2, { roughness: 0.62 }), 0, 0.67, 0.35);
  addSoft(ns, 0.7, 0.2, 0.045, 0.25, mat(0xe7d8c2, { roughness: 0.62 }), 0, 0.43, 0.35);
  addSphere(ns, 0.036, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0, 0.67, 0.39, { ws: 12, hs: 9 });
  addSphere(ns, 0.036, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0, 0.43, 0.39, { ws: 12, hs: 9 });
  // bedside lamp
  const bl = new THREE.Group();
  bl.position.set(-0.22, 0.9, -0.08);
  ns.add(bl);
  addCyl(bl, 0.11, 0.13, 0.035, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0, 0.018, 0, { seg: 20 });
  addCyl(bl, 0.022, 0.026, 0.42, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0, 0.24, 0, { seg: 12 });
  const bedsideShadeMat = std(0xf7e8cc, {
    roughness: 0.88,
    side: THREE.DoubleSide,
    emissive: 0xffb45e,
    emissiveIntensity: 0.05,
  });
  lampShades.push(bedsideShadeMat);
  addLathe(
    bl,
    [
      [0.15, 0.4],
      [0.235, 0.72],
      [0.225, 0.73],
      [0.14, 0.42],
    ],
    bedsideShadeMat,
    0,
    0,
    0,
    { seg: 26 },
  );
  // books + tiny vase on the nightstand
  addBookStack(ns, 0.24, 0.9, 0.02, 2, [0x8c9b7f, 0xe9d8bd], { w: 0.34, h: 0.06, d: 0.25 });
  addBudVase(ns, 0.25, 0.9, -0.2, { scale: 0.62, vaseColor: 0xe9dcc8, leafColor: 0x7c8a5e, bloomColor: 0xd9a750, blooms: 2, seed: 9 });
  addBlob(root, blobTex, L.nightstand.x, L.nightstand.z + 0.05, 1.35, 1.15, 0.45);

  /* ======================================================================
     BOOKCASE + BOOKS + WALL SHELF
     ====================================================================== */
  const bsX = L.bookshelf.x;
  const bsZ = L.bookshelf.z;
  addBlob(root, blobTex, bsX, bsZ + 0.05, 2.15, 1.45, 0.45);
  // extra shelf + interior back panel
  addBox(root, 1.28, 0.05, 0.68, mat(0x7a563c, { roughness: 0.7 }), bsX, 1.32, bsZ + 0.02);
  addBox(root, 1.26, 1.23, 0.03, mat(0x6b4a35, { roughness: 0.8 }), bsX, 1.28, bsZ - 0.3, { cast: false });

  const bookRow = (x0, x1, y, z, opts = {}) => {
    const { minH = 0.34, maxH = 0.5, depth = 0.27, seed = 1, leanLast = false } = opts;
    const rng = makeRng(seed);
    let x = x0;
    while (x < x1 - 0.055) {
      const w = 0.06 + rng() * 0.065;
      if (x + w > x1) break;
      const h = lerpNum(minH, maxH, rng());
      addBook(root, x + w / 2, y, z + (rng() - 0.5) * 0.035, {
        w: w - 0.012,
        h,
        d: depth,
        color: BOOK_COLORS[Math.floor(rng() * BOOK_COLORS.length)],
        ry: (rng() - 0.5) * 0.07,
        band: rng() > 0.3,
      });
      x += w + 0.004;
    }
    if (leanLast) {
      addBook(root, x + 0.08, y, z, {
        w: 0.085,
        h: maxH,
        d: depth,
        color: BOOK_COLORS[3],
        lean: -0.26,
      });
    }
    return x;
  };
  // lower shelf
  bookRow(bsX - 0.58, bsX - 0.12, 0.69, bsZ + 0.25, { minH: 0.38, maxH: 0.54, seed: 5 });
  // woven basket on the lower shelf
  addSoft(root, 0.38, 0.34, 0.42, 0.28, mat(0xcaa477, { roughness: 0.95 }), bsX + 0.2, 0.87, bsZ + 0.2);
  addBox(root, 0.39, 0.035, 0.43, mat(0x8c9b7f, { roughness: 0.95 }), bsX + 0.2, 0.96, bsZ + 0.2, { cast: false });
  addBox(root, 0.39, 0.035, 0.43, mat(0xc27a5e, { roughness: 0.95 }), bsX + 0.2, 0.84, bsZ + 0.2, { cast: false });
  // upper shelf
  bookRow(bsX - 0.58, bsX - 0.22, 1.35, bsZ + 0.25, { minH: 0.32, maxH: 0.47, seed: 11 });
  addBook(root, bsX - 0.12, 1.35, bsZ + 0.25, { w: 0.09, h: 0.4, d: 0.26, color: 0xd8a64e, lean: -0.2 });
  addBudVase(root, bsX + 0.18, 1.35, bsZ + 0.24, { scale: 0.55, vaseColor: 0xc27a5e, leafColor: 0x7c8a5e, bloomColor: 0xf0e4d2, blooms: 3, seed: 14 });
  addBookStack(root, bsX + 0.43, 1.35, bsZ + 0.22, 2, [0x6f7d9b, 0xf3e7d3], { w: 0.25, h: 0.055, d: 0.24 });
  // top of bookcase: a small plant + a candle + a stack of books
  if (plantModel3) {
    root.add(plantModel3.wrapper);
    addBlob(root, blobTex, bsX - 0.28, bsZ, 0.62, 0.62, 0.35, 2.087);
  }
  addBookStack(root, bsX + 0.16, 2.08, bsZ + 0.1, 2, [0xc27a5e, 0xe9d8bd], { w: 0.34, h: 0.065, d: 0.26 });
  const candle = new THREE.Group();
  candle.position.set(bsX + 0.44, 2.08, bsZ - 0.12);
  root.add(candle);
  addCyl(candle, 0.05, 0.055, 0.12, mat(0xf1e4cf, { roughness: 0.8 }), 0, 0.06, 0, { seg: 16 });
  addSphere(candle, 0.024, basic(0xffc66b, { toneMapped: false }), 0, 0.15, 0, { scale: [1, 1.7, 1], ws: 8, hs: 8, cast: false });

  // floating wall shelf above the bookcase
  addBox(root, 1.62, 0.06, 0.24, mat(0x7a563c, { roughness: 0.68 }), bsX, 3.06, -3.81);
  addBox(root, 0.05, 0.18, 0.22, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), bsX - 0.6, 2.94, -3.82);
  addBox(root, 0.05, 0.18, 0.22, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), bsX + 0.6, 2.94, -3.82);
  for (let i = 0; i < 4; i++) {
    addBook(root, bsX - 0.68 + i * 0.085, 3.09, -3.81, {
      w: 0.075,
      h: 0.3 + (i % 2) * 0.05,
      d: 0.2,
      color: BOOK_COLORS[(i + 2) % BOOK_COLORS.length],
      ry: 0.04,
    });
  }
  addBook(root, bsX - 0.28, 3.09, -3.81, { w: 0.08, h: 0.34, d: 0.2, color: 0xd8a64e, lean: -0.22 });
  addBudVase(root, bsX + 0.05, 3.09, -3.81, { scale: 0.6, vaseColor: 0xe9dcc8, leafColor: 0x7c8a5e, bloomColor: 0xc27a5e, blooms: 3, seed: 4 });
  // trailing plant pot
  const trail = new THREE.Group();
  trail.position.set(bsX + 0.48, 3.09, -3.8);
  root.add(trail);
  addLathe(
    trail,
    [
      [0, 0],
      [0.12, 0],
      [0.15, 0.08],
      [0.13, 0.2],
      [0.115, 0.2],
      [0.115, 0.16],
      [0, 0.16],
    ],
    mat(0xc27a5e, { roughness: 0.86 }),
    0,
    0,
    0,
    { seg: 18 },
  );
  const leafMat = mat(0x6f8b6b, { roughness: 0.9 });
  for (let i = 0; i < 5; i++) {
    addSphere(trail, 0.09, leafMat, (i - 2) * 0.075, 0.25 + (i % 2) * 0.05, 0.02, { scale: [1.2, 0.65, 0.85], ws: 9, hs: 7, cast: false });
  }
  for (const side of [-1, 1]) {
    const pts = [
      [side * 0.1, 0.2, 0.02],
      [side * 0.2, 0.12, 0.16],
      [side * 0.24, -0.06, 0.22],
      [side * 0.2, -0.26, 0.24],
      [side * 0.28, -0.42, 0.25],
    ];
    addTube(trail, pts, 0.012, mat(0x7c8a5e, { roughness: 0.9 }), 0, 0, 0, { radial: 5, cast: false });
    for (let k = 1; k < pts.length; k++) {
      addSphere(trail, 0.07, leafMat, pts[k][0] + (k % 2 ? 0.05 : -0.04), pts[k][1], pts[k][2], {
        scale: [1.2, 0.55, 0.85],
        ws: 8,
        hs: 6,
        cast: false,
      });
    }
  }

  /* ======================================================================
     DESK + MONITOR + ACCESSORIES + CHAIR
     ====================================================================== */
  if (deskModel) root.add(deskModel.wrapper);
  if (chairModel) {
    root.add(chairModel.wrapper);
    chairModel.wrapper.traverse((o) => {
      if (o.isMesh) o.userData.interact = 'desk';
    });
  }
  addBlob(root, blobTex, L.desk.x, L.desk.z + 0.15, 3.1, 1.75, 0.42);
  addHitbox(root, 2.4, 1.2, 1.08, L.desk.x, 1.62, L.desk.z, 'desk');

  // desk mat
  addSoft(root, 1.46, 0.016, 0.56, 0.3, mat(0x7d8c77, { roughness: 0.96 }), 2.25, 1.2, -2.72);
  // keyboard
  const kb = new THREE.Group();
  kb.position.set(2.2, 1.24, -2.72);
  root.add(kb);
  addSoft(kb, 0.88, 0.05, 0.29, 0.28, mat(0xf1e7d8, { roughness: 0.62 }), 0, 0, 0);
  const keyMat = mat(0xe2d4bf, { roughness: 0.6 });
  const accentMat = mat(0xc27a5e, { roughness: 0.6 });
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 12; c++) {
      if (r === 3 && c >= 3 && c <= 8) continue;
      addBox(kb, 0.052, 0.018, 0.05, r === 0 && c === 0 ? accentMat : keyMat, -0.33 + c * 0.06, 0.033, -0.105 + r * 0.064, {
        cast: false,
      });
    }
  }
  addBox(kb, 0.33, 0.018, 0.05, keyMat, 0.0, 0.033, 0.087, { cast: false });
  // mouse
  addSphere(root, 0.1, mat(0xf1e7d8, { roughness: 0.55 }), 2.92, 1.235, -2.72, { scale: [1.1, 0.42, 1.45], ws: 16, hs: 10 });
  addBox(root, 0.024, 0.014, 0.055, mat(0x8c7a67, { roughness: 0.5 }), 2.92, 1.277, -2.79, { cast: false });

  // monitor
  const mon = new THREE.Group();
  mon.position.set(2.82, 1.19, -3.18);
  root.add(mon);
  addCyl(mon, 0.24, 0.26, 0.025, mat(0x2f2925, { roughness: 0.55 }), 0, 0.012, 0, { seg: 28 });
  addBox(mon, 0.085, 0.36, 0.075, mat(0x2f2925, { roughness: 0.55 }), 0, 0.2, -0.02);
  addSoft(mon, 1.4, 0.83, 0.075, 0.22, mat(0xf0e6d6, { roughness: 0.6 }), 0, 0.68, 0);
  addBox(mon, 1.3, 0.755, 0.014, mat(0x2b2420, { roughness: 0.45 }), 0, 0.68, 0.044, { cast: false });
  const screenTex = makeScreenTexture(studioName);
  const screenMat = new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false });
  addPlane(mon, 1.24, 0.7, screenMat, 0, 0.68, 0.0525, { cast: false, receive: false });
  addSphere(mon, 0.018, mat(0xd8a64e, { roughness: 0.4 }), 0, 0.288, 0.048, { ws: 10, hs: 8, cast: false });
  mon.traverse((o) => {
    if (o.isMesh) o.userData.interact = 'desk';
  });

  // desk lamp
  const dl = new THREE.Group();
  dl.position.set(1.66, 1.19, -3.36);
  root.add(dl);
  addCyl(dl, 0.12, 0.14, 0.035, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0, 0.018, 0, { seg: 22 });
  addTube(
    dl,
    [
      [0, 0.03, 0],
      [0, 0.38, 0],
      [0.06, 0.58, 0],
      [0.22, 0.66, 0],
      [0.42, 0.56, 0],
    ],
    0.02,
    mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }),
    0,
    0,
    0,
    { radial: 7 },
  );
  const deskShadeMat = std(0xf5e6c9, {
    roughness: 0.85,
    side: THREE.DoubleSide,
    emissive: 0xffb45e,
    emissiveIntensity: 0.05,
  });
  lampShades.push(deskShadeMat);
  addCyl(dl, 0.07, 0.19, 0.2, deskShadeMat, 0.42, 0.45, 0, { seg: 22, open: true });
  addSphere(dl, 0.045, basic(0xfff0c9, { toneMapped: false }), 0.42, 0.39, 0, { ws: 10, hs: 8, cast: false });

  // desk mug + notebook + pen + tiny plant
  addMug(root, 3.36, 1.19, -2.68, 0xd9a174, { scale: 0.82, ry: -0.5 });
  addSoft(root, 0.35, 0.035, 0.46, 0.22, mat(0x8c9b7f, { roughness: 0.9 }), 3.34, 1.21, -3.24, { ry: 0.08 });
  addBox(root, 0.3, 0.008, 0.018, mat(0xf3e7d3, { roughness: 0.9 }), 3.34, 1.232, -3.38, { ry: 0.08, cast: false });
  addCyl(root, 0.012, 0.012, 0.3, mat(0x2f2925, { roughness: 0.4 }), 3.34, 1.25, -3.16, { rz: Math.PI / 2 - 0.35, ry: 0.2, seg: 8, cast: false });
  // tiny succulent
  const suc = new THREE.Group();
  suc.position.set(1.76, 1.19, -2.86);
  root.add(suc);
  addCyl(suc, 0.095, 0.08, 0.15, mat(0xc27a5e, { roughness: 0.86 }), 0, 0.075, 0, { seg: 18 });
  addCyl(suc, 0.1, 0.1, 0.025, mat(0x8c6548, { roughness: 0.8 }), 0, 0.15, 0, { seg: 18, cast: false });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    addSphere(suc, 0.065, mat(0x7f9778, { roughness: 0.9 }), Math.cos(a) * 0.06, 0.2 + (i % 2) * 0.025, Math.sin(a) * 0.06, {
      scale: [0.8, 1.3, 0.8],
      ws: 8,
      hs: 7,
      cast: false,
    });
  }
  addSphere(suc, 0.055, mat(0x8fa787, { roughness: 0.9 }), 0, 0.26, 0, { scale: [0.8, 1.35, 0.8], ws: 8, hs: 7, cast: false });

  /* ======================================================================
     SOFA + CUSHIONS + THROW
     ====================================================================== */
  if (sofaModel) {
    root.add(sofaModel.wrapper);
    sofaModel.wrapper.traverse((o) => {
      if (o.isMesh) o.userData.interact = 'sofa';
    });
  }
  addBlob(root, blobTex, L.sofa.x - 0.05, L.sofa.z, 2.25, 3.9, 0.52);
  const sofaCushions = new THREE.Group();
  root.add(sofaCushions);
  addSoft(sofaCushions, 0.2, 0.5, 0.52, 0.65, mat(0xd8a64e, { roughness: 0.94 }), -4.62, 0.96, 0.82, { rz: -0.3, ry: 0.12 });
  addSoft(sofaCushions, 0.2, 0.5, 0.52, 0.65, mat(0xc27a5e, { roughness: 0.94 }), -4.62, 0.96, 3.16, { rz: -0.3, ry: -0.12 });
  addSoft(sofaCushions, 0.18, 0.42, 0.44, 0.65, mat(0x8c9b7f, { roughness: 0.94 }), -4.56, 0.92, 2.82, { rz: -0.26, ry: -0.2 });
  // folded throw over the arm
  addSoft(sofaCushions, 0.36, 0.08, 0.72, 0.45, mat(0xf3e8d7, { roughness: 0.97 }), -4.06, 0.78, 3.3);
  addBox(sofaCushions, 0.37, 0.012, 0.055, mat(0xc27a5e, { roughness: 0.95 }), -4.06, 0.826, 3.12, { cast: false });
  addBox(sofaCushions, 0.37, 0.012, 0.055, mat(0xc27a5e, { roughness: 0.95 }), -4.06, 0.826, 3.48, { cast: false });
  sofaCushions.traverse((o) => {
    if (o.isMesh) o.userData.interact = 'sofa';
  });

  /* ======================================================================
     COFFEE TABLE
     ====================================================================== */
  const ct = new THREE.Group();
  ct.position.set(L.coffeeTable.x, 0, L.coffeeTable.z);
  root.add(ct);
  addBlob(root, blobTex, L.coffeeTable.x + 0.1, L.coffeeTable.z + 0.12, 2.0, 2.0, 0.45);
  addCyl(ct, 0.72, 0.72, 0.07, mat(0xcaa074, { roughness: 0.62 }), 0, 0.64, 0, { seg: 40 });
  addCyl(ct, 0.735, 0.735, 0.028, mat(0x7a563c, { roughness: 0.65 }), 0, 0.62, 0, { seg: 40, cast: false });
  addCyl(ct, 0.52, 0.52, 0.04, mat(0xb5855a, { roughness: 0.7 }), 0, 0.26, 0, { seg: 36 });
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + Math.PI / 2;
    addCyl(ct, 0.05, 0.03, 0.6, mat(0x7a563c, { roughness: 0.68 }), Math.cos(a) * 0.47, 0.31, Math.sin(a) * 0.47, { seg: 12 });
  }
  // tray + books + mug + vase + candle
  addCyl(ct, 0.36, 0.36, 0.022, mat(0xe9dcc8, { roughness: 0.55 }), 0.04, 0.688, 0.02, { seg: 32 });
  addBookStack(ct, -0.1, 0.7, -0.1, 2, [0x8c9b7f, 0xe9d8bd], { w: 0.36, h: 0.068, d: 0.26 });
  addMug(ct, 0.27, 0.7, 0.12, 0xf3e8d8, { scale: 0.8, ry: 0.6 });
  addBudVase(ct, -0.38, 0.675, 0.3, { scale: 0.8, vaseColor: 0xe9dcc8, leafColor: 0x7c8a5e, bloomColor: 0xd9a750, blooms: 3, seed: 6 });
  const ctCandle = new THREE.Group();
  ctCandle.position.set(0.46, 0.675, 0.42);
  ct.add(ctCandle);
  addCyl(ctCandle, 0.085, 0.09, 0.018, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0, 0.009, 0, { seg: 20 });
  addCyl(ctCandle, 0.05, 0.055, 0.11, mat(0xf1e4cf, { roughness: 0.8 }), 0, 0.075, 0, { seg: 16 });
  addSphere(ctCandle, 0.024, basic(0xffc66b, { toneMapped: false }), 0, 0.155, 0, { scale: [1, 1.7, 1], ws: 8, hs: 8, cast: false });

  /* ======================================================================
     FLOOR LAMP
     ====================================================================== */
  if (lampModel) {
    root.add(lampModel.wrapper);
    lampModel.wrapper.traverse((o) => {
      if (o.isMesh) o.userData.interact = 'lamp';
    });
  }
  addBlob(root, blobTex, L.floorLamp.x + 0.04, L.floorLamp.z + 0.02, 1.05, 1.05, 0.45);
  addHitbox(root, 0.82, 2.5, 0.82, L.floorLamp.x + 0.04, 1.3, L.floorLamp.z + 0.02, 'lamp');

  /* ======================================================================
     PENDANT PAPER LANTERN
     ====================================================================== */
  const pendantMat = std(0xf3e2c7, {
    roughness: 0.92,
    side: THREE.DoubleSide,
    emissive: 0xffb45e,
    emissiveIntensity: 0.08,
  });
  lampShades.push(pendantMat);
  addSphere(root, 0.42, pendantMat, -1.95, 3.98, 1.65, { scale: [1, 1.06, 1], ws: 26, hs: 18 });
  addCyl(root, 0.15, 0.17, 0.055, mat(0x7a563c, { roughness: 0.65 }), -1.95, 4.425, 1.65, { seg: 20 });
  addCyl(root, 0.16, 0.14, 0.055, mat(0x7a563c, { roughness: 0.65 }), -1.95, 3.535, 1.65, { seg: 20 });
  addCyl(root, 0.012, 0.012, 1.25, mat(0x3d322b, { roughness: 0.7 }), -1.95, 5.05, 1.65, { seg: 8, cast: false });
  // soft ribs
  for (const y of [3.78, 3.98, 4.18]) {
    addCyl(root, 0.415, 0.415, 0.012, mat(0xe4d0b0, { roughness: 0.9 }), -1.95, y, 1.65, { seg: 28, open: true, cast: false });
  }

  /* ======================================================================
     RECORD CABINET + TURNTABLE + SPEAKERS + POUF
     ====================================================================== */
  const cab = new THREE.Group();
  cab.position.set(L.turntable.x, 0, L.turntable.z);
  cab.rotation.y = L.turntable.rot;
  root.add(cab);
  addBlob(root, blobTex, L.turntable.x, L.turntable.z + 0.05, 2.65, 2.1, 0.5);
  // legs + lower shelf + body + top slab
  for (const lx of [-0.8, 0.8]) {
    for (const lz of [-0.3, 0.3]) {
      addCyl(cab, 0.036, 0.022, 0.54, mat(0x5c3d2c, { roughness: 0.65 }), lx, 0.27, lz, { seg: 10 });
    }
  }
  addBox(cab, 1.72, 0.045, 0.68, mat(0x6f4a35, { roughness: 0.68 }), 0, 0.3, 0);
  addSoft(cab, 1.84, 0.62, 0.8, 0.18, mat(0xa7754c, { roughness: 0.7 }), 0, 0.84, 0);
  addSoft(cab, 1.97, 0.07, 0.9, 0.18, mat(0x6f4a35, { roughness: 0.64 }), 0, 1.19, 0);
  // cane doors
  for (const side of [-1, 1]) {
    addSoft(cab, 0.84, 0.48, 0.035, 0.16, mat(0x8a5f3f, { roughness: 0.7 }), side * 0.45, 0.85, 0.408);
    addPlane(cab, 0.68, 0.34, M.rattan, side * 0.45, 0.85, 0.429, { cast: false, receive: true });
    addSphere(cab, 0.036, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), side * 0.09, 0.86, 0.455, { ws: 12, hs: 9 });
  }
  // objects on the lower shelf
  addBookStack(cab, -0.5, 0.325, 0.05, 3, [0x6f7d9b, 0xe9d8bd, 0xc27a5e], { w: 0.4, h: 0.06, d: 0.3, ry: 0.08 });
  addSoft(cab, 0.36, 0.26, 0.36, 0.3, mat(0xcaa477, { roughness: 0.95 }), 0.5, 0.46, 0.05);
  // speakers
  for (const side of [-1, 1]) {
    const sx = side * 0.72;
    addSoft(cab, 0.28, 0.44, 0.26, 0.22, mat(0xeadcc6, { roughness: 0.84 }), sx, 1.45, 0.07);
    addCyl(cab, 0.088, 0.088, 0.03, mat(0x332b26, { roughness: 0.6 }), sx, 1.48, 0.205, { rx: Math.PI / 2, seg: 22, cast: false });
    addCyl(cab, 0.052, 0.052, 0.035, mat(0x6b5a4d, { roughness: 0.8 }), sx, 1.48, 0.22, { rx: Math.PI / 2, seg: 20, cast: false });
    addCyl(cab, 0.034, 0.034, 0.028, mat(0x332b26, { roughness: 0.6 }), sx, 1.6, 0.205, { rx: Math.PI / 2, seg: 18, cast: false });
    addCyl(cab, 0.048, 0.048, 0.018, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), sx, 1.48, 0.196, { rx: Math.PI / 2, seg: 20, cast: false });
  }
  // turntable base
  addSoft(cab, 0.88, 0.1, 0.64, 0.22, mat(0x4a3327, { roughness: 0.55 }), -0.08, 1.275, 0.0);
  // platter + vinyl
  addCyl(cab, 0.275, 0.275, 0.04, mat(0x24201f, { roughness: 0.4, metalness: 0.35 }), -0.14, 1.345, -0.02, { seg: 36 });
  const vinylMat = new THREE.MeshBasicMaterial({ map: makeVinylTexture(), toneMapped: false, side: THREE.DoubleSide });
  const record = new THREE.Mesh(discGeometry(0.248, 48), vinylMat);
  record.position.set(-0.14, 1.368, -0.02);
  record.rotation.y = 0.4;
  record.userData.interact = 'turntable';
  cab.add(record);
  addCyl(cab, 0.012, 0.012, 0.055, mat(PALETTE.brass, { metalness: 0.7, roughness: 0.3 }), -0.14, 1.395, -0.02, { seg: 10, cast: false });
  // tonearm
  addCyl(cab, 0.055, 0.06, 0.05, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0.28, 1.35, -0.19, { seg: 18 });
  addTube(
    cab,
    [
      [0.28, 1.39, -0.19],
      [0.26, 1.41, -0.1],
      [0.14, 1.4, -0.03],
      [0.02, 1.39, -0.02],
    ],
    0.014,
    mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }),
    0,
    0,
    0,
    { radial: 6 },
  );
  addBox(cab, 0.07, 0.028, 0.11, mat(0x2f2925, { roughness: 0.5 }), 0.0, 1.385, -0.02);
  // knobs + tiny LED
  addCyl(cab, 0.032, 0.032, 0.035, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0.33, 1.33, 0.2, { seg: 16 });
  addCyl(cab, 0.026, 0.026, 0.035, mat(PALETTE.brass, { metalness: 0.68, roughness: 0.34 }), 0.22, 1.33, 0.22, { seg: 16 });
  addBox(cab, 0.08, 0.022, 0.04, mat(0xc27a5e, { roughness: 0.6 }), 0.36, 1.33, 0.08, { cast: false });
  addSphere(cab, 0.012, basic(0xffc66b, { toneMapped: false }), 0.31, 1.328, 0.02, { ws: 8, hs: 6, cast: false });
  // record sleeves leaning at the left
  const sleeveKinds = ['sunrise', 'balance', 'moon'];
  sleeveKinds.forEach((kind, i) => {
    const sleeve = addBox(cab, 0.36, 0.36, 0.022, new THREE.MeshBasicMaterial({ map: artTextures[kind], toneMapped: false }), -0.66 + i * 0.055, 1.42 + i * 0.012, -0.24 + i * 0.03, {
      rz: 0.06 + i * 0.03,
      rx: -0.12,
      ry: 0.14,
      cast: false,
    });
    sleeve.userData.interact = 'turntable';
  });
  // hit target for the whole cabinet
  addHitbox(cab, 2.08, 1.86, 1.28, 0, 0.93, 0, 'turntable');

  // round floor pouf for listening
  addBlob(root, blobTex, L.pouf.x, L.pouf.z + 0.05, 1.35, 1.35, 0.5);
  addLathe(
    root,
    [
      [0, 0.02],
      [0.4, 0.02],
      [0.47, 0.08],
      [0.49, 0.18],
      [0.47, 0.28],
      [0.39, 0.335],
      [0.2, 0.345],
      [0, 0.34],
    ],
    mat(0xc27a5e, { roughness: 0.96 }),
    L.pouf.x,
    0,
    L.pouf.z,
    { seg: 30 },
  );
  addCyl(root, 0.488, 0.488, 0.03, mat(0xa95c42, { roughness: 0.95 }), L.pouf.x, 0.18, L.pouf.z, { seg: 30, cast: false });
  addSphere(root, 0.055, mat(0xa95c42, { roughness: 0.95 }), L.pouf.x, 0.35, L.pouf.z, { ws: 12, hs: 8, cast: false });

  /* ======================================================================
     PLANTS (big right plant already loaded), blobs
     ====================================================================== */
  if (plantModel) root.add(plantModel.wrapper);
  if (plantModel2) root.add(plantModel2.wrapper);
  addBlob(root, blobTex, L.plant.x, L.plant.z + 0.06, 1.45, 1.45, 0.45);
  addBlob(root, blobTex, L.plant2.x, L.plant2.z + 0.05, 1.15, 1.15, 0.42);

  /* ======================================================================
     WALL ART
     ====================================================================== */
  const artZ = -3.867;
  addPictureFrame(root, { w: 0.95, h: 1.2, x: -3.62, y: 3.45, z: artZ, texture: artTextures.sunrise, frameColor: 0x7a563c });
  addPictureFrame(root, { w: 0.5, h: 0.64, x: -2.78, y: 3.86, z: artZ, texture: artTextures.botanical, frameColor: 0x7a563c });
  addPictureFrame(root, { w: 0.5, h: 0.64, x: -2.78, y: 3.0, z: artZ, texture: artTextures.balance, frameColor: 0x7a563c });
  addRoundMirror(root, -1.55, 3.55, -3.86, 0.37, 0);
  addPictureFrame(root, { w: 0.86, h: 1.06, x: -4.862, y: 3.5, z: 1.05, ry: Math.PI / 2, texture: artTextures.moon, frameColor: 0x7a563c });
  addPictureFrame(root, { w: 0.62, h: 0.78, x: -4.862, y: 3.74, z: 2.22, ry: Math.PI / 2, texture: artTextures.waves, frameColor: 0x7a563c });
  // woven wall basket on the left wall
  addCyl(root, 0.36, 0.36, 0.065, mat(0xcaa477, { roughness: 1 }), -4.865, 3.3, 2.96, { rz: Math.PI / 2, seg: 30 });
  addCyl(root, 0.24, 0.24, 0.03, mat(0xb5855a, { roughness: 1 }), -4.826, 3.3, 2.96, { rz: Math.PI / 2, seg: 26, cast: false });
  addCyl(root, 0.12, 0.12, 0.03, mat(0x8a5f3f, { roughness: 1 }), -4.805, 3.3, 2.96, { rz: Math.PI / 2, seg: 22, cast: false });

  /* ======================================================================
     FLOATING MUSIC NOTES
     ====================================================================== */
  const notes = [];
  const noteMat = basic(0x5a4638, { toneMapped: true });
  const noteMats = [basic(0x5a4638), basic(0xa95c42), basic(0x8a6a2e)];
  for (let i = 0; i < 5; i++) {
    const g = new THREE.Group();
    const m = noteMats[i % noteMats.length];
    addSphere(g, 0.085, m, 0, 0, 0, { scale: [1.25, 0.85, 0.7], ws: 10, hs: 8, cast: false, receive: false });
    addCyl(g, 0.015, 0.015, 0.34, m, 0.095, 0.18, 0, { seg: 6, cast: false, receive: false });
    addBox(g, 0.12, 0.06, 0.03, m, 0.155, 0.33, 0, { rz: -0.35, cast: false, receive: false });
    g.visible = false;
    root.add(g);
    notes.push({
      group: g,
      baseX: 3.35 + (i % 3) * 0.26,
      baseZ: 2.25 + (i % 2) * 0.3,
      phase: i / 5,
      speed: 0.85 + (i % 3) * 0.12,
    });
  }

  /* ======================================================================
     STEAM WISPS (desk mug + coffee-table mug)
     ====================================================================== */
  const steamMat = basic(0xffffff, { transparent: true, opacity: 0.17, depthWrite: false, toneMapped: false });
  const steams = [];
  const addSteam = (x, y, z) => {
    for (let i = 0; i < 3; i++) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), steamMat);
      s.castShadow = false;
      s.receiveShadow = false;
      s.userData.base = [x, y, z];
      s.userData.phase = i / 3;
      root.add(s);
      steams.push(s);
    }
  };
  addSteam(3.36, 1.39, -2.68);
  addSteam(-1.88, 0.9, 2.12);

  /* ======================================================================
     RUNTIME UPDATES
     ====================================================================== */
  let screenTexture = screenTex;

  function setStudio(name) {
    const next = makeScreenTexture(name);
    const old = screenMat.map;
    screenMat.map = next;
    screenMat.needsUpdate = true;
    screenTexture = next;
    if (old && old.dispose) old.dispose();
  }

  function updateSleepCover(mix) {
    const m = clamp01(mix);
    sleepCover.visible = m > 0.012;
    sleepCover.scale.y = Math.max(0.04, m);
    sleepCover.position.y = 1.29 - (1 - m) * 0.1;
  }

  function update(dt, time, env) {
    record.rotation.y += dt * (env.musicActive ? 2.4 : 0.45);
    // music notes
    for (const n of notes) {
      if (!env.musicActive) {
        n.group.visible = false;
        continue;
      }
      const p = (time * 0.26 * n.speed + n.phase) % 1;
      n.group.visible = true;
      n.group.position.set(
        n.baseX + Math.sin(p * Math.PI * 3 + n.phase * 7) * 0.18,
        1.7 + p * 1.65,
        n.baseZ + Math.cos(p * Math.PI * 2 + n.phase * 5) * 0.12,
      );
      const s = 0.55 + Math.sin(Math.min(1, p * 1.15) * Math.PI) * 0.5;
      n.group.scale.setScalar(s);
      n.group.rotation.y = time * 0.5 + n.phase * 6;
      n.group.rotation.z = Math.sin(time * 1.3 + n.phase * 4) * 0.18;
    }
    // steam
    for (const s of steams) {
      const p = (time * 0.22 + s.userData.phase) % 1;
      const [bx, by, bz] = s.userData.base;
      s.position.set(bx + Math.sin(time * 0.9 + p * 7) * 0.045, by + p * 0.34, bz + Math.cos(time * 0.7 + p * 5) * 0.035);
      const sc = 0.45 + Math.sin(p * Math.PI) * 1.05;
      s.scale.setScalar(sc);
    }
  }

  return {
    setStudio,
    updateSleepCover,
    update,
    notes,
    record,
    sleepCover,
    screenMat,
    deskModel,
    chairModel,
    sofaModel,
    bookcaseModel,
    lampModel,
    plantModel,
  };
}

function lerpNum(a, b, t) {
  return a + (b - a) * t;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}
