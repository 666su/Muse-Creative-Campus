/**
 * Geometry + math helpers for the Muse studio.
 *
 * The offline Three.js bundle in public/vendor only exports a small set of
 * classes. We derive BufferGeometry from BoxGeometry's prototype so we can
 * still author soft boxes, lathed vases, tubes and curtain folds without
 * touching or duplicating the vendored bundle.
 */
import * as THREE from '/vendor/office-three.js';

const BufferGeometry = Object.getPrototypeOf(THREE.BoxGeometry.prototype).constructor;
const PositionAttr = new THREE.BoxGeometry(1, 1, 1).getAttribute('position').constructor;

export { THREE };

/* --------------------------------------------------------------------------
   Palette
   -------------------------------------------------------------------------- */

export const PALETTE = {
  ink: 0x2f2722,
  inkSoft: 0x4b3c33,
  cream: 0xf7efe1,
  creamDeep: 0xeadbc5,
  paper: 0xfdf7ed,
  wall: 0xefe2cf,
  wallShade: 0xe6d5bd,
  trim: 0xf8f0e4,
  oak: 0xb5855a,
  oakLight: 0xcaa074,
  oakDark: 0x8a5f3f,
  walnut: 0x6f4a35,
  walnutDark: 0x4b3326,
  rust: 0xc27a5e,
  rustDeep: 0xa95c42,
  terracotta: 0xbd7257,
  sage: 0x8c9b7f,
  sageDeep: 0x667a5f,
  olive: 0x7c8a5e,
  mustard: 0xd8a64e,
  blush: 0xe4b8a5,
  brass: 0xc69a57,
  charcoal: 0x39322d,
  white: 0xfffaf1,
  sky: 0xa9cfe5,
};

/* --------------------------------------------------------------------------
   Math
   -------------------------------------------------------------------------- */

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Frame-rate independent exponential approach. */
export const damp = (current, target, lambda, dt) => lerp(current, target, 1 - Math.exp(-lambda * dt));
export const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
export const easeInOutSine = (t) => -(Math.cos(Math.PI * t) - 1) / 2;
export const easeOutBack = (t) => {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
export const wrapAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
/** Shortest-path angular damping. */
export const dampAngle = (current, target, lambda, dt) => {
  const delta = wrapAngle(target - current);
  return current + delta * (1 - Math.exp(-lambda * dt));
};

export function makeRng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/* --------------------------------------------------------------------------
   Geometry builders
   -------------------------------------------------------------------------- */

function finishGeometry(positions, uvs, indices) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new PositionAttr(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new PositionAttr(new Float32Array(uvs), 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Low-level builder for dynamic or bespoke geometry (rain, snow, etc.). */
export function makeGeometry(positions, uvs, indices) {
  return finishGeometry(positions, uvs, indices);
}

/**
 * Superquadric "soft box": flat-ish faces with rounded edges.
 * roundness 0.2 = crisp rounded furniture, 0.55 = pillow, 0.8 = pebble.
 */
export function softBoxGeometry(w, h, d, roundness = 0.3, segU = 8, segV = 14) {
  const e = clamp(roundness, 0.08, 1);
  const sp = (v) => Math.sign(v) * Math.pow(Math.abs(v), e);
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let iu = 0; iu <= segU; iu++) {
    const u = -Math.PI / 2 + (Math.PI * iu) / segU;
    const cu = sp(Math.cos(u));
    const su = sp(Math.sin(u));
    for (let iv = 0; iv <= segV; iv++) {
      const v = -Math.PI + (Math.PI * 2 * iv) / segV;
      const cv = sp(Math.cos(v));
      const sv = sp(Math.sin(v));
      positions.push((w / 2) * cu * cv, (h / 2) * su, (d / 2) * cu * sv);
      uvs.push(iv / segV, iu / segU);
    }
  }
  for (let iu = 0; iu < segU; iu++) {
    for (let iv = 0; iv < segV; iv++) {
      const a = iu * (segV + 1) + iv;
      const b = a + 1;
      const c = a + segV + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return finishGeometry(positions, uvs, indices);
}

/** Lathe a profile [[radius, y], ...] around the Y axis. */
export function latheGeometry(profile, segments = 28) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const rings = profile.length;
  for (let j = 0; j < rings; j++) {
    const [r, y] = profile[j];
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      positions.push(Math.cos(a) * r, y, Math.sin(a) * r);
      uvs.push(i / segments, j / (rings - 1));
    }
  }
  for (let j = 0; j < rings - 1; j++) {
    for (let i = 0; i < segments; i++) {
      const a = j * (segments + 1) + i;
      const b = a + 1;
      const c = a + segments + 1;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  return finishGeometry(positions, uvs, indices);
}

/** Tube along a polyline (smiles, mug handles, plant stems, lamp arms). */
export function tubeGeometry(points, radius = 0.02, radialSegments = 7, taper = 1) {
  const pts = points.map((p) => (p.isVector3 ? p.clone() : new THREE.Vector3(p[0], p[1], p[2])));
  const positions = [];
  const uvs = [];
  const indices = [];
  const tangent = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const binormal = new THREE.Vector3();
  const ref = new THREE.Vector3(0, 1, 0);
  const alt = new THREE.Vector3(1, 0, 0);
  for (let j = 0; j < pts.length; j++) {
    const prev = pts[Math.max(0, j - 1)];
    const next = pts[Math.min(pts.length - 1, j + 1)];
    tangent.subVectors(next, prev).normalize();
    const useAlt = Math.abs(tangent.dot(ref)) > 0.92;
    normal.crossVectors(tangent, useAlt ? alt : ref).normalize();
    binormal.crossVectors(tangent, normal).normalize();
    const t = j / (pts.length - 1);
    const r = radius * lerp(1, taper, t);
    for (let i = 0; i <= radialSegments; i++) {
      const a = (i / radialSegments) * Math.PI * 2;
      const cx = Math.cos(a) * r;
      const sy = Math.sin(a) * r;
      positions.push(
        pts[j].x + normal.x * cx + binormal.x * sy,
        pts[j].y + normal.y * cx + binormal.y * sy,
        pts[j].z + normal.z * cx + binormal.z * sy,
      );
      uvs.push(i / radialSegments, t);
    }
  }
  for (let j = 0; j < pts.length - 1; j++) {
    for (let i = 0; i < radialSegments; i++) {
      const a = j * (radialSegments + 1) + i;
      const b = a + 1;
      const c = a + radialSegments + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  return finishGeometry(positions, uvs, indices);
}

/** Wavy curtain panel, width along X, height along Y, folds along Z. */
export function curtainGeometry(width, height, folds = 6, amplitude = 0.08, segX = 48, segY = 10) {
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let j = 0; j <= segY; j++) {
    const v = j / segY;
    for (let i = 0; i <= segX; i++) {
      const u = i / segX;
      const x = (u - 0.5) * width;
      const y = v * height;
      const amp = amplitude * (0.72 + 0.28 * (1 - v));
      const z =
        Math.sin(u * Math.PI * 2 * folds) * amp +
        Math.sin(u * Math.PI * 2 * folds * 2 + 0.7) * amp * 0.22;
      positions.push(x, y, z);
      uvs.push(u, v);
    }
  }
  for (let j = 0; j < segY; j++) {
    for (let i = 0; i < segX; i++) {
      const a = j * (segX + 1) + i;
      const b = a + 1;
      const c = a + segX + 1;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  return finishGeometry(positions, uvs, indices);
}

/** Flat fan disc with UVs mapped to the unit circle (records, fringes). */
export function discGeometry(radius = 1, segments = 40) {
  const positions = [0, 0, 0];
  const uvs = [0.5, 0.5];
  const indices = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    positions.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
    uvs.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
  }
  for (let i = 0; i < segments; i++) indices.push(0, i + 2, i + 1);
  return finishGeometry(positions, uvs, indices);
}

/* --------------------------------------------------------------------------
   Canvas helpers
   -------------------------------------------------------------------------- */

export function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export function makeCanvasTexture(width, height, draw, options = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  draw(ctx, width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = options.anisotropy || 4;
  if (options.repeat) {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(options.repeat[0], options.repeat[1]);
  }
  if (options.wrap) {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
  }
  texture.needsUpdate = true;
  return texture;
}

/** Standard material convenience wrapper. */
export function std(color, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.82,
    metalness: 0,
    ...opts,
  });
}

/** Basic (unlit) material convenience wrapper. */
export function basic(color, opts = {}) {
  return new THREE.MeshBasicMaterial({ color, ...opts });
}
