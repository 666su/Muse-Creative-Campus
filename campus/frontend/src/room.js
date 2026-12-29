/**
 * Muse 工作室 · 样板间 — the room itself.
 *
 * A warm, open-front miniature apartment diorama built from the bundled
 * Kenney CC0 furniture (loaded from /assets/furniture) plus procedural
 * Three.js geometry. Environment concerns (floor, walls, window, curtains,
 * lighting, weather, sky) live here; furniture and props live in furniture.js.
 */
import {
  THREE,
  PALETTE,
  std,
  basic,
  clamp,
  lerp,
  damp,
  easeInOutSine,
  softBoxGeometry,
  curtainGeometry,
  makeGeometry,
} from './three-extra.js';
import {
  makeFloorTexture,
  makeRugTexture,
  makeCurtainTexture,
  makeRattanTexture,
  makeArtTexture,
  makeSkyTexture,
  makeBlobTexture,
  makeScreenTexture,
} from './textures.js';
import {
  addBox,
  addSoft,
  addCyl,
  addSphere,
  addPlane,
  addBlob,
  addHitbox,
  mat,
} from './kit.js';
import { buildFurniture } from './furniture.js';
import { buildThemeDecor } from './office-decor.js';
import { BASE_LAYOUT, resolveOfficeLayout } from './office-layouts.js';

export { THREE };

/* --------------------------------------------------------------------------
   Layout shared with the Muse character & UI
   -------------------------------------------------------------------------- */

export const LAYOUT = BASE_LAYOUT;

const WEATHER_ENV = {
  sunny: { sun: 1.0, hemi: 1.0, fill: 1.0 },
  cloudy: { sun: 0.62, hemi: 0.94, fill: 0.9 },
  rain: { sun: 0.36, hemi: 0.8, fill: 0.82 },
  snow: { sun: 0.5, hemi: 0.96, fill: 0.92 },
};

/* --------------------------------------------------------------------------
   Small local helpers
   -------------------------------------------------------------------------- */

const lerpColor = (target, a, b, t) => {
  target.copy(a).lerp(b, t);
  return target;
};

function makeModelLoader() {
  const loader = new THREE.GLTFLoader();
  return async function loadModel(url, opts) {
    const {
      scale = [1, 1, 1],
      position = [0, 0, 0],
      rotationY = 0,
      recolor = {},
      name = 'model',
      lampShades = null,
    } = opts || {};
    try {
      const gltf = await loader.loadAsync(url);
      const model = gltf.scene;
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      model.position.x -= center.x;
      model.position.z -= center.z;
      model.position.y -= box.min.y;
      const wrapper = new THREE.Group();
      wrapper.name = name;
      wrapper.add(model);
      wrapper.scale.set(scale[0], scale[1], scale[2]);
      wrapper.position.set(position[0], position[1], position[2]);
      wrapper.rotation.y = rotationY;
      model.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = true;
        o.receiveShadow = true;
        const apply = (m) => {
          if (!m) return;
          const rule = recolor[m.name];
          if (!rule) return;
          m.color.setHex(rule.color);
          if (rule.roughness !== undefined) m.roughness = rule.roughness;
          if (rule.metalness !== undefined) m.metalness = rule.metalness;
          if (rule.emissive !== undefined) {
            m.emissive.setHex(rule.emissive);
            m.emissiveIntensity = 0.05;
            if (rule.shade && lampShades) lampShades.push(m);
          }
          m.needsUpdate = true;
        };
        if (Array.isArray(o.material)) o.material.forEach(apply);
        else apply(o.material);
      });
      return {
        wrapper,
        model,
        size: size.clone().multiply(new THREE.Vector3(scale[0], scale[1], scale[2])),
      };
    } catch (err) {
      console.warn(`[muse] Could not load ${url}; a procedural stand-in will be used.`, err);
      return null;
    }
  };
}

/* --------------------------------------------------------------------------
   Window weather particles
   -------------------------------------------------------------------------- */

function makeRainMesh() {
  const count = 110;
  const positions = new Float32Array(count * 4 * 3);
  const uvs = new Float32Array(count * 4 * 2);
  const indices = [];
  const streaks = [];
  let seed = 1234567;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < count; i++) {
    streaks.push({
      x: 0.82 + rnd() * 3.72,
      y: 0.2 + rnd() * 4.4,
      z: -4.52 + rnd() * 0.34,
      speed: 5.2 + rnd() * 3.4,
      len: 0.2 + rnd() * 0.3,
      w: 0.012 + rnd() * 0.012,
    });
    const b = i * 4;
    uvs.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const geo = makeGeometry(positions, uvs, indices);
  const matRain = basic(0xdcecf7, {
    transparent: true,
    opacity: 0.58,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, matRain);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.visible = false;
  function write() {
    const arr = geo.attributes.position.array;
    for (let i = 0; i < count; i++) {
      const s = streaks[i];
      const b = i * 12;
      const slant = 0.16 * s.len;
      arr[b] = s.x - s.w;
      arr[b + 1] = s.y + s.len;
      arr[b + 2] = s.z;
      arr[b + 3] = s.x + s.w;
      arr[b + 4] = s.y + s.len;
      arr[b + 5] = s.z;
      arr[b + 6] = s.x + s.w - slant;
      arr[b + 7] = s.y;
      arr[b + 8] = s.z;
      arr[b + 9] = s.x - s.w - slant;
      arr[b + 10] = s.y;
      arr[b + 11] = s.z;
    }
    geo.attributes.position.needsUpdate = true;
  }
  write();
  return {
    mesh,
    update(dt) {
      for (let i = 0; i < count; i++) {
        const s = streaks[i];
        s.y -= s.speed * dt;
        s.x -= 0.5 * dt;
        if (s.y < 0.18) {
          s.y = 4.6 + rnd() * 0.35;
          s.x = 0.82 + rnd() * 3.72;
          s.z = -4.52 + rnd() * 0.34;
        }
      }
      write();
    },
  };
}

function makeSnowMesh() {
  const count = 90;
  const positions = new Float32Array(count * 4 * 3);
  const uvs = new Float32Array(count * 4 * 2);
  const indices = [];
  const flakes = [];
  let seed = 7654321;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < count; i++) {
    flakes.push({
      bx: 0.82 + rnd() * 3.72,
      x: 0.82 + rnd() * 3.72,
      y: 0.2 + rnd() * 4.4,
      z: -4.5 + rnd() * 0.32,
      speed: 0.45 + rnd() * 0.55,
      size: 0.035 + rnd() * 0.04,
      phase: rnd() * Math.PI * 2,
      drift: 0.1 + rnd() * 0.15,
    });
    const b = i * 4;
    uvs.set([0, 0, 1, 0, 1, 1, 0, 1], i * 8);
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  const geo = makeGeometry(positions, uvs, indices);
  const matSnow = basic(0xffffff, {
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, matSnow);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.visible = false;
  function write(time) {
    const arr = geo.attributes.position.array;
    for (let i = 0; i < count; i++) {
      const s = flakes[i];
      const x = s.bx + Math.sin(time * 0.7 + s.phase) * s.drift;
      const b = i * 12;
      const z = s.z;
      arr[b] = x - s.size;
      arr[b + 1] = s.y + s.size;
      arr[b + 2] = z;
      arr[b + 3] = x + s.size;
      arr[b + 4] = s.y + s.size;
      arr[b + 5] = z;
      arr[b + 6] = x + s.size;
      arr[b + 7] = s.y - s.size;
      arr[b + 8] = z;
      arr[b + 9] = x - s.size;
      arr[b + 10] = s.y - s.size;
      arr[b + 11] = z;
    }
    geo.attributes.position.needsUpdate = true;
  }
  write(0);
  return {
    mesh,
    update(dt, time) {
      for (let i = 0; i < count; i++) {
        const s = flakes[i];
        s.y -= s.speed * dt;
        if (s.y < 0.16) {
          s.y = 4.6 + rnd() * 0.4;
          s.bx = 0.82 + rnd() * 3.72;
        }
      }
      write(time);
    },
  };
}

/* --------------------------------------------------------------------------
   createRoom
   -------------------------------------------------------------------------- */

export async function createRoom(scene, options = {}) {
  const { renderer, reducedMotion = false, studioName = 'Muse 10', appearance = null } = options;
  const L = options.layout || resolveOfficeLayout(appearance && appearance.layout);
  const T = appearance && typeof appearance === 'object' ? appearance : null;
  const pick = (value, fallback) => (Number.isFinite(value) ? value : fallback);
  const wallColor = pick(T?.wall, PALETTE.wall);
  const wallShadeColor = pick(T?.wallShade, 0xe8d8c2);
  const trimColor = pick(T?.trim, PALETTE.trim);
  const wood = {
    oak: pick(T?.wood?.oak, PALETTE.oak),
    oakLight: pick(T?.wood?.oakLight, PALETTE.oakLight),
    oakDark: pick(T?.wood?.oakDark, PALETTE.oakDark),
    walnut: pick(T?.wood?.walnut, PALETTE.walnut),
    walnutDark: pick(T?.wood?.walnutDark, PALETTE.walnutDark),
  };
  const accent = pick(T?.accent, PALETTE.rust);
  const accentDeep = pick(T?.accentDeep, PALETTE.rustDeep);
  const sageColor = pick(T?.soft?.cushionC, PALETTE.sage);
  const mustardColor = pick(T?.soft?.cushionA, PALETTE.mustard);
  const brassColor = pick(T?.brass, PALETTE.brass);
  const darkColor = pick(T?.dark, 0x2e2723);
  const floorTrim = pick(T?.floor?.trim, 0x8f6748);
  const floorTrimDark = pick(T?.floor?.trimDark, 0x7f5a3f);
  const curtainOptions = T ? { color: T.curtain, pattern: T.curtainPattern } : {};
  const rattanOptions = T ? { color: T.rattan } : {};
  const root = new THREE.Group();
  root.name = 'muse-studio-room';
  scene.add(root);

  const lampShades = [];
  const blobTex = makeBlobTexture();
  const floorTex = makeFloorTexture(T?.floor || {});
  const rugTex = makeRugTexture(T?.rug || {});
  const curtainTex = makeCurtainTexture(curtainOptions);
  const rattanTex = makeRattanTexture(rattanOptions);
  const artSet = Array.isArray(T?.art) && T.art.length >= 5
    ? T.art.slice(0, 5)
    : ['sunrise', 'botanical', 'balance', 'moon', 'waves'];
  const artKinds = new Set([...artSet, 'sunrise', 'balance', 'moon']);
  const artTextures = {};
  for (const kind of artKinds) artTextures[kind] = makeArtTexture(kind);

  /* ---------------- materials ------------------------------------------- */
  const M = {
    wall: mat(wallColor, { roughness: 0.96 }),
    wallShade: mat(wallShadeColor, { roughness: 0.94 }),
    trim: mat(trimColor, { roughness: 0.82 }),
    oak: mat(wood.oak, { roughness: 0.72 }),
    oakLight: mat(wood.oakLight, { roughness: 0.7 }),
    oakDark: mat(wood.oakDark, { roughness: 0.7 }),
    walnut: mat(wood.walnut, { roughness: 0.68 }),
    walnutDark: mat(wood.walnutDark, { roughness: 0.68 }),
    cream: mat(0xf6eddd, { roughness: 0.94 }),
    creamDeep: mat(0xe9dac3, { roughness: 0.92 }),
    rust: mat(accent, { roughness: 0.9 }),
    rustDeep: mat(accentDeep, { roughness: 0.86 }),
    sage: mat(sageColor, { roughness: 0.92 }),
    sageDeep: mat(pick(T?.soft?.cushionC, PALETTE.sageDeep), { roughness: 0.9 }),
    mustard: mat(mustardColor, { roughness: 0.88 }),
    brass: mat(brassColor, { metalness: 0.68, roughness: 0.34 }),
    dark: mat(darkColor, { roughness: 0.6 }),
    rattan: new THREE.MeshStandardMaterial({ map: rattanTex, roughness: 0.92, color: 0xffffff }),
    curtain: new THREE.MeshStandardMaterial({
      map: curtainTex,
      color: 0xffffff,
      roughness: 1,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
    rug: new THREE.MeshStandardMaterial({
      map: rugTex,
      transparent: true,
      alphaTest: 0.22,
      roughness: 1,
      metalness: 0,
      color: 0xffffff,
    }),
    floor: new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.62, metalness: 0.02, color: 0xffffff }),
  };

  /* ---------------- floor ----------------------------------------------- */
  addBox(root, 10.24, 0.32, 8.24, mat(floorTrim, { roughness: 0.82 }), 0, -0.17, 0, {
    cast: false,
    receive: true,
  });
  // floor trim along the cut-away edges
  addBox(root, 10.28, 0.12, 0.1, mat(floorTrimDark, { roughness: 0.75 }), 0, 0.0, 4.11, { cast: false });
  addBox(root, 0.1, 0.12, 8.26, mat(floorTrimDark, { roughness: 0.75 }), 5.11, 0.0, 0, { cast: false });
  addPlane(root, 10.1, 8.1, M.floor, 0, 0.002, 0, { rx: -Math.PI / 2, cast: false, receive: true });

  /* ---------------- walls ----------------------------------------------- */
  const W = L.window;
  const backZ = -4.05;
  const backDepth = 0.28;
  const innerZ = backZ + backDepth / 2; // -3.91
  // back wall pieces around the window opening
  addBox(root, W.x0 + 5.05, 5.25, backDepth, M.wall, (-5.05 + W.x0) / 2, 2.625, backZ, {
    cast: false,
    receive: true,
  });
  addBox(root, 5.05 - W.x1, 5.25, backDepth, M.wall, (W.x1 + 5.05) / 2, 2.625, backZ, {
    cast: false,
    receive: true,
  });
  addBox(root, W.x1 - W.x0, W.y0, backDepth, M.wall, W.centerX, W.y0 / 2, backZ, { cast: false, receive: true });
  addBox(root, W.x1 - W.x0, 5.25 - W.y1, backDepth, M.wall, W.centerX, (5.25 + W.y1) / 2, backZ, {
    cast: false,
    receive: true,
  });
  // left wall
  addBox(root, 0.28, 5.25, 8.1, M.wall, -5.05, 2.625, 0, { cast: false, receive: true });
  // short right-wall return beside the window: frames the view and hides the
  // open edge of the diorama from the default camera.
  addBox(root, 0.28, 5.25, 1.62, M.wall, 5.05, 2.625, -3.24, { cast: false, receive: true });
  addBox(root, 0.34, 0.15, 1.68, M.trim, 5.05, 5.17, -3.24, { cast: false });
  addBox(root, 0.06, 5.25, 0.07, M.trim, 5.19, 2.625, -2.43, { cast: false });
  addBox(root, 0.05, 0.16, 1.62, M.trim, 5.2, 0.08, -3.24, { cast: false });

  // wainscot paneling + chair rail + baseboard (back wall solid side of window)
  const panelBackZ = innerZ + 0.012;
  const panelStart = W.centerX > 0 ? -4.82 : W.x1 + 0.15;
  const panelEnd = W.centerX > 0 ? W.x0 - 0.15 : 4.82;
  const panelWidth = panelEnd - panelStart;
  const panelCenter = (panelStart + panelEnd) / 2;
  addBox(root, panelWidth, 0.94, 0.022, M.wallShade, panelCenter, 0.65, panelBackZ, { cast: false });
  for (let x = panelStart; x <= panelEnd + 0.01; x += 0.56) {
    addBox(root, 0.042, 0.94, 0.03, M.trim, x, 0.65, panelBackZ + 0.018, { cast: false });
  }
  addBox(root, panelWidth, 0.075, 0.07, M.trim, panelCenter, 1.16, innerZ + 0.035, { cast: false });
  addBox(root, 10.1, 0.16, 0.055, M.trim, 0, 0.08, innerZ + 0.0275, { cast: false });
  // crown molding
  addBox(root, 10.1, 0.15, 0.14, M.trim, 0, 5.17, innerZ + 0.06, { cast: false });

  // left wall wainscot (plane facing +X)
  const lwX = -4.91;
  addBox(root, 0.022, 0.94, 8.1, M.wallShade, lwX + 0.012, 0.65, 0, { cast: false });
  for (let z = -3.8; z <= 3.8; z += 0.6) {
    addBox(root, 0.03, 0.94, 0.042, M.trim, lwX + 0.03, 0.65, z, { cast: false });
  }
  addBox(root, 0.07, 0.075, 8.1, M.trim, lwX + 0.04, 1.16, 0, { cast: false });
  addBox(root, 0.055, 0.16, 8.1, M.trim, lwX + 0.028, 0.08, 0, { cast: false });
  addBox(root, 0.14, 0.15, 8.1, M.trim, lwX + 0.07, 5.17, 0, { cast: false });

  /* ---------------- window + sky --------------------------------------- */
  const skyTexture = makeSkyTexture('sunny', false);
  const skyMat = new THREE.MeshBasicMaterial({ map: skyTexture, toneMapped: false, depthWrite: false });
  // The sky is a canvas "view" sitting just outside the window opening. The
  // wall, frame and curtains crop it naturally from every orbit angle, so it
  // never floats above the diorama in panorama / top-down views.
  addPlane(root, 4.9, 4.7, skyMat, W.centerX, 2.35, -4.38, { cast: false, receive: false });

  const outside = new THREE.Group();
  root.add(outside);
  const outHedgeMat = basic(0x58765e, { toneMapped: false });
  const outTreeTrunkMat = basic(0x6b503c, { toneMapped: false });
  const outTreeLeafMat = basic(0x5e8168, { toneMapped: false });
  const outHouseMat = basic(0xe8d5ba, { toneMapped: false });
  const outRoofMat = basic(0xb86a50, { toneMapped: false });
  const outWindowMat = basic(0xffdf9f, { toneMapped: false });
  addBox(outside, 5.6, 0.12, 3.2, basic(0x7e9b77, { toneMapped: false }), 1.4, -0.06, -5.6, {
    cast: false,
    receive: false,
  });
  addBox(outside, 4.4, 0.5, 0.55, outHedgeMat, 1.9, 0.25, -4.86, { cast: false, receive: false });
  addBox(outside, 0.95, 0.1, 0.6, outHedgeMat, 3.45, 0.06, -4.86, { cast: false, receive: false });
  addCyl(outside, 0.09, 0.13, 1.3, outTreeTrunkMat, 4.02, 0.65, -5.3, { seg: 8, cast: false, receive: false });
  addSphere(outside, 0.5, outTreeLeafMat, 4.02, 1.6, -5.3, { cast: false, receive: false, ws: 12, hs: 9 });
  addSphere(outside, 0.36, outTreeLeafMat, 3.7, 1.38, -5.25, { cast: false, receive: false, ws: 12, hs: 9 });
  addSphere(outside, 0.34, outTreeLeafMat, 4.32, 1.35, -5.25, { cast: false, receive: false, ws: 12, hs: 9 });
  // a tiny far house roof peeking over the hedge
  addBox(outside, 0.8, 0.5, 0.5, outHouseMat, 1.25, 0.62, -5.5, { cast: false, receive: false });
  addCyl(outside, 0.02, 0.62, 0.42, outRoofMat, 1.25, 1.08, -5.5, { seg: 4, ry: Math.PI / 4, cast: false, receive: false });
  addBox(outside, 0.16, 0.18, 0.02, outWindowMat, 1.15, 0.68, -5.24, { cast: false, receive: false });
  addBox(outside, 0.16, 0.18, 0.02, outWindowMat, 1.42, 0.68, -5.24, { cast: false, receive: false });
  // The painted window view already carries the neighbourhood; the 3D
  // stand-ins stay hidden so nothing pokes through walls when orbiting.
  outside.visible = false;

  // window frame + mullions
  const frameMat = mat(0x896346, { roughness: 0.62 });
  const frameZ = -3.96;
  const winW = W.x1 - W.x0;
  const winH = W.y1 - W.y0;
  const winCY = (W.y0 + W.y1) / 2;
  addBox(root, 0.13, winH + 0.2, 0.2, frameMat, W.x0 - 0.065, winCY, frameZ);
  addBox(root, 0.13, winH + 0.2, 0.2, frameMat, W.x1 + 0.065, winCY, frameZ);
  addBox(root, winW + 0.26, 0.13, 0.2, frameMat, W.centerX, W.y1 + 0.055, frameZ);
  addBox(root, winW + 0.26, 0.11, 0.2, frameMat, W.centerX, W.y0 - 0.045, frameZ);
  addBox(root, 4.16, 0.08, 0.34, M.oakDark, W.centerX, W.y0 - 0.055, -3.79);
  addBox(root, 0.055, winH, 0.1, frameMat, W.x0 + winW / 3, winCY, -3.99);
  addBox(root, 0.055, winH, 0.1, frameMat, W.x0 + (winW * 2) / 3, winCY, -3.99);
  addBox(root, winW, 0.055, 0.1, frameMat, W.centerX, 2.72, -3.99);
  // glass
  const glassMat = basic(0xd6ebf6, {
    transparent: true,
    opacity: 0.07,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const glass = addPlane(root, winW, winH, glassMat, W.centerX, winCY, -4.045, {
    cast: false,
    receive: false,
    renderOrder: 2,
  });

  /* ---------------- curtains -------------------------------------------- */
  const C = L.curtain;
  const curtainGeo = curtainGeometry(C.width, C.height, 6, 0.085, 48, 10);
  const curtainL = new THREE.Mesh(curtainGeo, M.curtain);
  curtainL.position.set(C.openLeft, C.bottom, C.z);
  curtainL.scale.x = C.openScale;
  curtainL.castShadow = true;
  curtainL.receiveShadow = true;
  curtainL.userData.interact = 'curtain';
  curtainL.name = 'curtain-left';
  root.add(curtainL);
  const curtainR = new THREE.Mesh(curtainGeo, M.curtain);
  curtainR.position.set(C.openRight, C.bottom, C.z);
  curtainR.scale.x = C.openScale;
  curtainR.castShadow = true;
  curtainR.receiveShadow = true;
  curtainR.userData.interact = 'curtain';
  curtainR.name = 'curtain-right';
  root.add(curtainR);
  // larger invisible hit targets that follow each panel
  const curtainHitMat = basic(0xffffff, { transparent: true, opacity: 0, depthWrite: false, colorWrite: false, side: THREE.DoubleSide });
  for (const [panel, side] of [
    [curtainL, -1],
    [curtainR, 1],
  ]) {
    const hit = new THREE.Mesh(new THREE.BoxGeometry(C.width, C.height, 0.26), curtainHitMat);
    hit.position.set(0, C.height / 2, 0.04);
    hit.castShadow = false;
    hit.receiveShadow = false;
    hit.userData.interact = 'curtain';
    hit.userData.hitbox = true;
    hit.name = `curtain-hit-${side}`;
    panel.add(hit);
  }
  // rod + finials + brackets
  addCyl(root, 0.035, 0.035, 4.96, M.brass, W.centerX, C.rodY, -3.7, { rz: Math.PI / 2, seg: 14 });
  addSphere(root, 0.085, M.brass, W.centerX - 2.48, C.rodY, -3.7, { ws: 12, hs: 10 });
  addSphere(root, 0.085, M.brass, W.centerX + 2.48, C.rodY, -3.7, { ws: 12, hs: 10 });
  addBox(root, 0.07, 0.07, 0.2, M.brass, W.centerX - 2.13, C.rodY, -3.8);
  addBox(root, 0.07, 0.07, 0.2, M.brass, W.centerX + 2.13, C.rodY, -3.8);

  /* ---------------- rug ------------------------------------------------ */
  addPlane(root, L.rug.w, L.rug.d, M.rug, L.rug.x, 0.013, L.rug.z, {
    rx: -Math.PI / 2,
    rz: L.rug.rot || 0,
    cast: false,
    receive: true,
  });

  /* ---------------- lights --------------------------------------------- */
  const hemi = new THREE.HemisphereLight(0xfff1df, 0x9a7556, 1.0);
  root.add(hemi);
  const ambient = new THREE.AmbientLight(0xfff1df, 0.2);
  root.add(ambient);
  const sun = new THREE.DirectionalLight(0xffd7a8, 2.8);
  sun.position.set(W.centerX > 0 ? 7.6 : -7.6, 9.8, 6.4);
  sun.target.position.set(-0.4, 0.5, -0.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -7.2;
  sun.shadow.camera.right = 7.2;
  sun.shadow.camera.top = 8.2;
  sun.shadow.camera.bottom = -7.2;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 32;
  sun.shadow.bias = -0.00035;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 3;
  root.add(sun);
  root.add(sun.target);
  const fill = new THREE.DirectionalLight(0xfff2e3, 0.55);
  fill.position.set(-6.5, 5.5, 9.5);
  fill.target.position.set(0, 1.5, 0);
  root.add(fill);
  root.add(fill.target);
  const rim = new THREE.DirectionalLight(0xbcd4ff, 0.3);
  rim.position.set(-3.5, 4.5, -7);
  rim.target.position.set(0, 1.8, 0);
  root.add(rim);
  root.add(rim.target);

  // warm practical lights (all controlled by the lamp toggle)
  const floorLampLight = new THREE.PointLight(0xffb36b, 0, 10, 2);
  floorLampLight.position.set(L.floorLamp.x + 0.25, 2.05, L.floorLamp.z + 0.26);
  root.add(floorLampLight);
  const bedLampLight = new THREE.PointLight(0xffb36b, 0, 6.5, 2);
  bedLampLight.position.set(L.nightstand.x - 0.17, 1.55, L.nightstand.z + 0.3);
  root.add(bedLampLight);
  const pendantLight = new THREE.PointLight(0xffbe7a, 0, 8.5, 2);
  pendantLight.position.set(L.pendant.x, 3.62, L.pendant.z);
  root.add(pendantLight);

  /* ---------------- furniture & props ---------------------------------- */
  const loadModel = makeModelLoader();
  const props = await buildFurniture({
    root,
    LAYOUT: L,
    layout: L,
    M,
    blobTex,
    loadModel,
    lampShades,
    rattanTex,
    artTextures,
    artSet,
    theme: T,
    studioName,
    frameMat,
  });

  if (T && typeof buildThemeDecor === 'function') {
    buildThemeDecor({
      root,
      LAYOUT: L,
      layout: L,
      M,
      theme: T,
      artTextures,
      lampShades,
      blobTex,
      addBlob,
      mat,
    });
  }

  /* ---------------- weather particles ---------------------------------- */
  const rain = makeRainMesh();
  const snow = makeSnowMesh();
  root.add(rain.mesh);
  root.add(snow.mesh);

  /* ---------------- environment state ---------------------------------- */
  const env = {
    night: false,
    weather: 'sunny',
    lampOn: false,
    reduced: reducedMotion,
    nightMix: 0,
    lampMix: 0,
    coverMix: 0,
    coverTarget: 0,
    curtainOpen: true,
    curtainMix: 1,
    musicActive: false,
    time: 0,
  };

  const col = {
    sunDay: new THREE.Color(pick(T?.mood?.sun, 0xffd7a8)),
    sunNight: new THREE.Color(0x95a9e4),
    hemiSkyDay: new THREE.Color(pick(T?.mood?.hemiSky, 0xfff1df)),
    hemiSkyNight: new THREE.Color(0x3e4d79),
    hemiGroundDay: new THREE.Color(pick(T?.mood?.hemiGround, 0x9a7556)),
    hemiGroundNight: new THREE.Color(0x1d2130),
    fillDay: new THREE.Color(pick(T?.mood?.fill, 0xfff2e3)),
    fillNight: new THREE.Color(0x5a6fa6),
    bgDay: new THREE.Color(pick(T?.mood?.bg, 0xe9d6c0)),
    bgNight: new THREE.Color(0x151a29),
    outDay: {
      hedge: new THREE.Color(0x58765e),
      trunk: new THREE.Color(0x6b503c),
      leaf: new THREE.Color(0x5e8168),
      house: new THREE.Color(0xe8d5ba),
      roof: new THREE.Color(0xb86a50),
      window: new THREE.Color(0xffdf9f),
    },
    outNight: {
      hedge: new THREE.Color(0x18251f),
      trunk: new THREE.Color(0x1d1c22),
      leaf: new THREE.Color(0x1b2d29),
      house: new THREE.Color(0x232b3e),
      roof: new THREE.Color(0x2f2a3c),
      window: new THREE.Color(0xffcf82),
    },
    outWeather: {
      sunny: { hedge: 1, leaf: 1 },
      cloudy: { hedge: 0.86, leaf: 0.84 },
      rain: { hedge: 0.68, leaf: 0.65 },
      snow: { hedge: 0.8, leaf: 0.72 },
    },
  };
  const tmpColor = new THREE.Color();

  function refreshSky() {
    const next = makeSkyTexture(env.weather, env.night);
    const old = skyMat.map;
    skyMat.map = next;
    skyMat.needsUpdate = true;
    if (old && old.dispose) old.dispose();
    rain.mesh.visible = env.weather === 'rain';
    snow.mesh.visible = env.weather === 'snow';
  }

  function applyEnvironment() {
    const nm = env.nightMix;
    const wf = WEATHER_ENV[env.weather] || WEATHER_ENV.sunny;
    sun.intensity = lerp(2.85 * wf.sun, 0.66 * wf.sun + 0.12, nm);
    lerpColor(sun.color, col.sunDay, col.sunNight, nm);
    hemi.intensity = lerp(1.0 * wf.hemi, 0.34 * wf.hemi, nm);
    lerpColor(hemi.color, col.hemiSkyDay, col.hemiSkyNight, nm);
    lerpColor(hemi.groundColor, col.hemiGroundDay, col.hemiGroundNight, nm);
    ambient.intensity = lerp(0.2, 0.11, nm);
    fill.intensity = lerp(0.55 * wf.fill, 0.16, nm);
    lerpColor(fill.color, col.fillDay, col.fillNight, nm);
    rim.intensity = lerp(0.3, 0.42, nm);
    scene.background = lerpColor(tmpColor, col.bgDay, col.bgNight, nm).clone();
    if (renderer) renderer.toneMappingExposure = lerp(1.04, 0.98, nm);
    const lm = env.lampMix;
    floorLampLight.intensity = lm * lerp(17, 26, nm);
    bedLampLight.intensity = lm * lerp(6, 11, nm);
    pendantLight.intensity = lm * lerp(8, 14, nm);
    for (const m of lampShades) {
      if (m.emissiveIntensity !== undefined) m.emissiveIntensity = 0.04 + lm * lerp(1.15, 2.1, nm);
    }
    glassMat.opacity = lerp(0.07, 0.11, nm);
    const ow = col.outWeather[env.weather] || col.outWeather.sunny;
    const mixOut = (target, dayKey, nightKey, weatherFactor = 1) => {
      const a = col.outDay[dayKey].clone().multiplyScalar(weatherFactor);
      const b = col.outNight[nightKey];
      lerpColor(target.color, a, b, nm);
    };
    mixOut(outHedgeMat, 'hedge', 'hedge', ow.hedge);
    mixOut(outTreeTrunkMat, 'trunk', 'trunk', 1);
    mixOut(outTreeLeafMat, 'leaf', 'leaf', ow.leaf);
    mixOut(outHouseMat, 'house', 'house', 1);
    mixOut(outRoofMat, 'roof', 'roof', 1);
    mixOut(outWindowMat, 'window', 'window', 1);
  }

  /* ---------------- public API ----------------------------------------- */
  const api = {
    root,
    layout: L,
    props,
    theme: T,
    interactables: [],
    env,
    get time() {
      return env.time;
    },
    setPhase(night, opts = {}) {
      env.night = !!night;
      if (opts.lampOn !== undefined) env.lampOn = !!opts.lampOn;
      else env.lampOn = !!night;
      refreshSky();
      if (opts.immediate) {
        env.nightMix = night ? 1 : 0;
        env.lampMix = env.lampOn ? 1 : 0;
        applyEnvironment();
      }
    },
    setWeather(weather) {
      env.weather = WEATHER_ENV[weather] ? weather : 'sunny';
      refreshSky();
      applyEnvironment();
    },
    setLamp(on) {
      env.lampOn = !!on;
    },
    toggleLamp() {
      env.lampOn = !env.lampOn;
      return env.lampOn;
    },
    setCurtain(open, opts = {}) {
      env.curtainOpen = !!open;
      if (opts.immediate) {
        env.curtainMix = env.curtainOpen ? 1 : 0;
        applyCurtain();
      }
    },
    toggleCurtain() {
      env.curtainOpen = !env.curtainOpen;
      return env.curtainOpen;
    },
    setReducedMotion(v) {
      env.reduced = !!v;
    },
    setMusicActive(active) {
      env.musicActive = !!active;
    },
    setStudio(name) {
      props.setStudio(name);
    },
    setSleepCover(on) {
      env.coverTarget = on ? 1 : 0;
    },
    getDebug() {
      return {
        night: env.night,
        weather: env.weather,
        lampOn: env.lampOn,
        curtainOpen: env.curtainOpen,
        lampIntensity: floorLampLight.intensity,
        sunIntensity: sun.intensity,
        nightMix: env.nightMix,
        lampMix: env.lampMix,
        curtainMix: env.curtainMix,
        rainVisible: rain.mesh.visible,
        snowVisible: snow.mesh.visible,
      };
    },
    update(dt, time) {
      env.time = time;
      env.nightMix = damp(env.nightMix, env.night ? 1 : 0, 2.3, dt);
      if (Math.abs(env.nightMix - (env.night ? 1 : 0)) < 0.002) env.nightMix = env.night ? 1 : 0;
      env.lampMix = damp(env.lampMix, env.lampOn ? 1 : 0, 4.5, dt);
      if (Math.abs(env.lampMix - (env.lampOn ? 1 : 0)) < 0.003) env.lampMix = env.lampOn ? 1 : 0;
      applyEnvironment();
      // curtains
      env.curtainMix = damp(env.curtainMix, env.curtainOpen ? 1 : 0, 4.6, dt);
      if (Math.abs(env.curtainMix - (env.curtainOpen ? 1 : 0)) < 0.002) env.curtainMix = env.curtainOpen ? 1 : 0;
      applyCurtain();
      // sleep cover
      env.coverMix = damp(env.coverMix, env.coverTarget, 5.0, dt);
      if (Math.abs(env.coverMix - env.coverTarget) < 0.004) env.coverMix = env.coverTarget;
      props.updateSleepCover(env.coverMix);
      // weather particles
      if (!env.reduced) {
        if (env.weather === 'rain') rain.update(dt);
        if (env.weather === 'snow') snow.update(dt, time);
      }
      props.update(dt, time, env);
    },
  };

  function applyCurtain() {
    const m = easeInOutSine(clamp(env.curtainMix, 0, 1));
    curtainL.position.x = lerp(C.closedLeft, C.openLeft, m);
    curtainR.position.x = lerp(C.closedRight, C.openRight, m);
    curtainL.scale.x = lerp(1, C.openScale, m);
    curtainR.scale.x = lerp(1, C.openScale, m);
  }

  // Gather interactive meshes (including transparent hitboxes).
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (o.isMesh && o.userData.interact) api.interactables.push(o);
  });

  refreshSky();
  api.setPhase(false, { immediate: true });
  api.update(0.016, 0);

  return api;
}
