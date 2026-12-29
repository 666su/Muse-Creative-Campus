/**
 * Per-member studio themes for the 3D member office.
 *
 * Every member office is derived deterministically from its stable officeKey
 * (never from a display name, token or account UUID). The result is a complete
 * design: wall / floor / rug / curtain colours, furniture finishes, soft
 * furnishings, book palette, wall-art arrangement, lighting mood and one
 * signature decor set. A small deterministic hue shift + art rotation makes
 * two members who share the same base theme still look like different rooms.
 *
 * This module is pure data + colour math so it can be imported by both the
 * browser scene and Node tests without Three.js or a DOM.
 */

import { LAYOUT_PRESETS, OFFICE_LAYOUT_KEYS } from './office-layouts.js';

/* Optional shared UI preferences: pure-Node callers keep the Chinese labels. */
function uiT(zh, en) {
  try {
    return typeof window !== 'undefined' && window.CampusUi && window.CampusUi.isEnglish ? en : zh;
  } catch {
    return zh;
  }
}

const OFFICE_KEY_RE = /^muse_[0-9a-f]{24}$/;

function hashOfficeKey(officeKey) {
  let hash = 2166136261;
  for (let i = 0; i < officeKey.length; i += 1) {
    hash ^= officeKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hueToRgb(p, q, t) {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hueToRgb(p, q, h + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, h) * 255),
    Math.round(hueToRgb(p, q, h - 1 / 3) * 255),
  ];
}

/** Shift a 0xRRGGBB colour's hue / saturation / lightness (pure, deterministic). */
export function shiftHexColor(hex, hueDeltaDeg = 0, satScale = 1, lightDelta = 0) {
  if (!Number.isFinite(hex)) return hex;
  const value = hex & 0xffffff;
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const [h, s, l] = rgbToHsl(r, g, b);
  const nh = ((h + hueDeltaDeg / 360) % 1 + 1) % 1;
  const ns = clamp(s * satScale, 0, 1);
  const nl = clamp(l + lightDelta, 0.04, 0.96);
  const [nr, ng, nb] = hslToRgb(nh, ns, nl);
  return (nr << 16) | (ng << 8) | nb;
}

function rotate(list, offset) {
  const n = list.length;
  const shift = ((offset % n) + n) % n;
  return list.slice(shift).concat(list.slice(0, shift));
}

const ART_POOL = ['sunrise', 'botanical', 'balance', 'moon', 'waves', 'arches', 'blocks', 'terrazzo', 'ink'];

const BASE_THEMES = [
  {
    key: 'terracotta',
    label: uiT('陶土暖阳', 'Terracotta Sun'),
    accent: 0xc27a5e,
    accentDeep: 0xa95c42,
    wall: 0xefe2cf,
    wallShade: 0xe8d8c2,
    trim: 0xf8f0e4,
    floor: {
      base: 0xc69b6e,
      tones: ['#c79c6e', '#bd9163', '#cfa476', '#b98c5f', '#cba071', '#c29769', '#b68a5d'],
      trim: 0x8f6748,
      trimDark: 0x7f5a3f,
    },
    rug: { style: 'arch', base: 0xefe2cc, border: 0xb96a4f, accentA: 0xd8a64e, accentB: 0x8c9b7f },
    curtain: 0xf1e6d5,
    rattan: 0xd7b98d,
    wood: { oak: 0xb5855a, oakLight: 0xcaa074, oakDark: 0x8a5f3f, walnut: 0x6f4a35, walnutDark: 0x4b3326 },
    soft: {
      sofa: 0xd9c7ab, chair: 0xc27a5e, throw: 0xf3e8d7, cushionA: 0xd8a64e, cushionB: 0xc27a5e,
      cushionC: 0x8c9b7f, bedding: 0xf7f0e4, duvet: 0xeee3d1, duvetBand: 0xc57e63, bedThrow: 0x8c9b7f,
      pillow: 0xf8f1e5, headboard: 0xe9dcc7, headboardDeep: 0xe0d1ba, cover: 0xe7dbc8,
      slippers: 0xf2e7d6, tray: 0xe9dcc8, mug: 0xf3e8d8, speaker: 0xeadcc6,
      deskMat: 0x7d8c77, keyboard: 0xf1e7d8, keycap: 0xe2d4bf, monitor: 0xf0e6d6,
      pouf: 0xc27a5e, drawer: 0xe7d8c2, pendantRib: 0xe4d0b0, metalLight: 0xe7d8c2,
    },
    brass: 0xc69a57,
    dark: 0x2e2723,
    lampShade: 0xf7e7c8,
    paper: 0xf3e2c7,
    plant: 0x6f8b6b,
    books: [0xc27a5e, 0x8c9b7f, 0xd8a64e, 0x6f7d9b, 0xe9d8bd, 0xa45f45, 0x4b5a6b, 0xdfb28a, 0x7c8a5e, 0xf3e7d3, 0xb96a6a, 0x5f6f63, 0xc98f62],
    art: ['sunrise', 'botanical', 'balance', 'moon', 'waves'],
    decor: 'music',
    mood: { bg: 0xe9d6c0, sun: 0xffd7a8, hemiSky: 0xfff1df, hemiGround: 0x9a7556, fill: 0xfff2e3 },
  },
  {
    key: 'mist-blue',
    label: uiT('雾蓝海风', 'Mist Blue Breeze'),
    accent: 0x7086a6,
    accentDeep: 0x566b8a,
    wall: 0xe3ebef,
    wallShade: 0xd3dfe6,
    trim: 0xf7fafb,
    floor: {
      base: 0xb8b2a6,
      tones: ['#b9b3a7', '#aaa497', '#c3bdb1', '#9f998d', '#b3ada1', '#c0baae', '#a7a195'],
      trim: 0x7f786c,
      trimDark: 0x6f685d,
    },
    rug: { style: 'stripes', base: 0xe8eef1, border: 0x7086a6, accentA: 0xd8a64e, accentB: 0x9fb2c4 },
    curtain: 0xdce8f0,
    rattan: 0xc9bfae,
    wood: { oak: 0xa9a093, oakLight: 0xc3bbb0, oakDark: 0x7f776b, walnut: 0x6d665c, walnutDark: 0x4c463e },
    soft: {
      sofa: 0xc9d6e2, chair: 0x7086a6, throw: 0xf2f5f6, cushionA: 0x7086a6, cushionB: 0xd8a64e,
      cushionC: 0x9fb2c4, bedding: 0xf4f7f8, duvet: 0xe6edf1, duvetBand: 0x9fb2c4, bedThrow: 0x7086a6,
      pillow: 0xfbfdfe, headboard: 0xdbe5eb, headboardDeep: 0xcfdce4, cover: 0xe4ecf0,
      slippers: 0xeef3f5, tray: 0xdbe4ea, mug: 0xeef4f7, speaker: 0xdbe4ea,
      deskMat: 0x8ea3b8, keyboard: 0xf0f4f7, keycap: 0xd8e1e8, monitor: 0xe8eef2,
      pouf: 0x7086a6, drawer: 0xdfe7ec, pendantRib: 0xd6e1e8, metalLight: 0xe4ebf0,
    },
    brass: 0xb9a37a,
    dark: 0x2a3138,
    lampShade: 0xeaf1f6,
    paper: 0xe6eef4,
    plant: 0x6f8f8a,
    books: [0x7086a6, 0x9fb2c4, 0xe9d8bd, 0x566b8a, 0xd8a64e, 0xb9c7d4, 0x4b5a6b, 0xf3e7d3, 0x8c9b7f, 0xdfe6ea],
    art: ['waves', 'moon', 'balance', 'arches', 'botanical'],
    decor: 'coastal',
    mood: { bg: 0xdbe7ee, sun: 0xffe6cc, hemiSky: 0xf2f8fb, hemiGround: 0x8f97a0, fill: 0xf0f6fa },
  },
  {
    key: 'sage',
    label: uiT('鼠尾草花园', 'Sage Garden'),
    accent: 0x8c9b7f,
    accentDeep: 0x667a5f,
    wall: 0xe7ecdf,
    wallShade: 0xd9e0cf,
    trim: 0xf6f8f0,
    floor: {
      base: 0xc0a37c,
      tones: ['#c1a47d', '#b59770', '#c9ad86', '#ae9069', '#c5a982', '#bb9e77', '#b0916a'],
      trim: 0x876a48,
      trimDark: 0x775c3d,
    },
    rug: { style: 'geo', base: 0xeef2e6, border: 0x8c9b7f, accentA: 0xd8a64e, accentB: 0x667a5f },
    curtain: 0xedf2e3,
    rattan: 0xd2bb93,
    wood: { oak: 0xb08a5f, oakLight: 0xc9a77b, oakDark: 0x86633f, walnut: 0x6a4c37, walnutDark: 0x473223 },
    soft: {
      sofa: 0xd6ddc8, chair: 0x8c9b7f, throw: 0xf4f0e2, cushionA: 0x8c9b7f, cushionB: 0xd8a64e,
      cushionC: 0x7c8a5e, bedding: 0xf7f4e8, duvet: 0xeae5d4, duvetBand: 0x8c9b7f, bedThrow: 0xd8a64e,
      pillow: 0xfbf8ee, headboard: 0xe2e6d6, headboardDeep: 0xd6dcc7, cover: 0xe8e4d3,
      slippers: 0xf0ebdc, tray: 0xe3e8d8, mug: 0xf1eee0, speaker: 0xe3e8d8,
      deskMat: 0x8c9b7f, keyboard: 0xf4f1e6, keycap: 0xe0dbc9, monitor: 0xecf0e2,
      pouf: 0x8c9b7f, drawer: 0xe4e8d9, pendantRib: 0xe0d8be, metalLight: 0xe9e4d2,
    },
    brass: 0xc2a266,
    dark: 0x2f2c24,
    lampShade: 0xf3f0dc,
    paper: 0xf1eedd,
    plant: 0x6f8b6b,
    books: [0x8c9b7f, 0x667a5f, 0xd8a64e, 0xe9d8bd, 0x7c8a5e, 0xc27a5e, 0xf3e7d3, 0x5f6f63, 0xdfb28a, 0x4b5a6b],
    art: ['botanical', 'sunrise', 'waves', 'terrazzo', 'moon'],
    decor: 'garden',
    mood: { bg: 0xdfe6d5, sun: 0xffe2b8, hemiSky: 0xf6f9ee, hemiGround: 0x8c8064, fill: 0xf4f8ec },
  },
  {
    key: 'mustard',
    label: uiT('芥末复古', 'Mustard Retro'),
    accent: 0xd8a64e,
    accentDeep: 0xa9792d,
    wall: 0xf1e5c7,
    wallShade: 0xe6d5ab,
    trim: 0xfbf4e0,
    floor: {
      base: 0x9b6f47,
      tones: ['#9c7048', '#8f633d', '#a67a51', '#885c36', '#a2764e', '#966a42', '#8c603a'],
      trim: 0x6d4a2f,
      trimDark: 0x5d3d25,
    },
    rug: { style: 'retro', base: 0xf0e2c2, border: 0xa9792d, accentA: 0xc27a5e, accentB: 0x7c8a5e },
    curtain: 0xefe0b8,
    rattan: 0xd9b982,
    wood: { oak: 0x9c6f47, oakLight: 0xb98a5c, oakDark: 0x734d31, walnut: 0x5e3f2c, walnutDark: 0x3f2a1e },
    soft: {
      sofa: 0xd9b56e, chair: 0xc27a5e, throw: 0xf6ecd4, cushionA: 0xc27a5e, cushionB: 0x7c8a5e,
      cushionC: 0xd8a64e, bedding: 0xf7edd6, duvet: 0xece0c2, duvetBand: 0xd8a64e, bedThrow: 0xc27a5e,
      pillow: 0xfbf4e3, headboard: 0xe8dab8, headboardDeep: 0xdccaa2, cover: 0xeadfc4,
      slippers: 0xf2e8d2, tray: 0xe9dcc8, mug: 0xf3e8d8, speaker: 0xeadcc6,
      deskMat: 0x7c8a5e, keyboard: 0xf4ead2, keycap: 0xe0d0ae, monitor: 0xefe2c4,
      pouf: 0xd8a64e, drawer: 0xe8dab8, pendantRib: 0xe4d0a0, metalLight: 0xecdcc0,
    },
    brass: 0xc69a57,
    dark: 0x2e2723,
    lampShade: 0xf6e3bd,
    paper: 0xf3ddb0,
    plant: 0x74845f,
    books: [0xd8a64e, 0xc27a5e, 0x7c8a5e, 0x6f4a35, 0xe9d8bd, 0xa45f45, 0x4b5a6b, 0xdfb28a, 0x8c9b7f, 0xf3e7d3],
    art: ['balance', 'sunrise', 'blocks', 'waves', 'botanical'],
    decor: 'retro',
    mood: { bg: 0xe6d6b0, sun: 0xffd39a, hemiSky: 0xfff3da, hemiGround: 0x8a6b45, fill: 0xfff0d2 },
  },
  {
    key: 'plum',
    label: uiT('梅紫夜读', 'Plum Night Reading'),
    accent: 0xa27a95,
    accentDeep: 0x7b566f,
    wall: 0xe8dce4,
    wallShade: 0xdac8d5,
    trim: 0xf8f1f6,
    floor: {
      base: 0x8a6b55,
      tones: ['#8b6c56', '#7f604b', '#957660', '#785944', '#90715b', '#866750', '#7c5d48'],
      trim: 0x604434,
      trimDark: 0x50382a,
    },
    rug: { style: 'terrazzo', base: 0xefe4ea, border: 0x7b566f, accentA: 0xa27a95, accentB: 0xd8a64e },
    curtain: 0xeadde6,
    rattan: 0xcdb49a,
    wood: { oak: 0x94694c, oakLight: 0xaf8362, oakDark: 0x6e4a35, walnut: 0x5a3c2d, walnutDark: 0x3b271e },
    soft: {
      sofa: 0xcbb6c7, chair: 0xa27a95, throw: 0xf5eef2, cushionA: 0xa27a95, cushionB: 0xd8a64e,
      cushionC: 0x7b566f, bedding: 0xf8f2f5, duvet: 0xeee2ea, duvetBand: 0xa27a95, bedThrow: 0x7b566f,
      pillow: 0xfcf8fa, headboard: 0xe2d2dd, headboardDeep: 0xd7c2d1, cover: 0xe9dde5,
      slippers: 0xf1e8ee, tray: 0xe4d6e0, mug: 0xf2e8ef, speaker: 0xe6dbe3,
      deskMat: 0x8f7a9a, keyboard: 0xf3ecf1, keycap: 0xdfd2dc, monitor: 0xeee4eb,
      pouf: 0xa27a95, drawer: 0xe2d4de, pendantRib: 0xdfcbd8, metalLight: 0xe9dce4,
    },
    brass: 0xb99b6a,
    dark: 0x2a2229,
    lampShade: 0xf6e6d6,
    paper: 0xf2dfd0,
    plant: 0x6f8770,
    books: [0xa27a95, 0x7b566f, 0x4b5a6b, 0xe9d8bd, 0xd8a64e, 0x6f7d9b, 0xc27a5e, 0xf3e7d3, 0x5f6f63, 0xdfb28a],
    art: ['moon', 'ink', 'balance', 'botanical', 'arches'],
    decor: 'reading',
    mood: { bg: 0xdccbd8, sun: 0xffd9b8, hemiSky: 0xf7eef5, hemiGround: 0x7d6470, fill: 0xf3e9f0 },
  },
  {
    key: 'celadon',
    label: uiT('青瓷茶室', 'Celadon Tea Room'),
    accent: 0x6f9b99,
    accentDeep: 0x4e7775,
    wall: 0xe2ece7,
    wallShade: 0xd0e0d9,
    trim: 0xf4faf7,
    floor: {
      base: 0xcbb58f,
      tones: ['#ccb690', '#bfa983', '#d4be98', '#b7a17b', '#d0ba94', '#c7b18b', '#bba57f'],
      trim: 0x8e7a5b,
      trimDark: 0x7d6a4d,
    },
    rug: { style: 'checker', base: 0xe9f0ec, border: 0x4e7775, accentA: 0x6f9b99, accentB: 0xd8a64e },
    curtain: 0xe0eeea,
    rattan: 0xd6c19a,
    wood: { oak: 0xc3a878, oakLight: 0xd7bf93, oakDark: 0x9a7f55, walnut: 0x7a6345, walnutDark: 0x544431 },
    soft: {
      sofa: 0xd2e0da, chair: 0x6f9b99, throw: 0xf4f8f6, cushionA: 0x6f9b99, cushionB: 0xd8a64e,
      cushionC: 0x8aa9a1, bedding: 0xf6faf8, duvet: 0xe8f0ec, duvetBand: 0x6f9b99, bedThrow: 0x4e7775,
      pillow: 0xfbfdfc, headboard: 0xd8e4de, headboardDeep: 0xcbdcd4, cover: 0xe2ebe7,
      slippers: 0xedf3f0, tray: 0xdce8e3, mug: 0xeef4f1, speaker: 0xe0ebe7,
      deskMat: 0x6f9b99, keyboard: 0xf1f6f3, keycap: 0xd9e4df, monitor: 0xe6efeb,
      pouf: 0x6f9b99, drawer: 0xd9e4df, pendantRib: 0xd8d2b8, metalLight: 0xe6ede8,
    },
    brass: 0xc2a266,
    dark: 0x2a2f2d,
    lampShade: 0xf2efdf,
    paper: 0xf0ecda,
    plant: 0x6f8f80,
    books: [0x6f9b99, 0x4e7775, 0xe9d8bd, 0xd8a64e, 0x7c8a5e, 0xc27a5e, 0xf3e7d3, 0x6f7d9b, 0xdfb28a, 0x5f6f63],
    art: ['waves', 'botanical', 'arches', 'sunrise', 'ink'],
    decor: 'tea',
    mood: { bg: 0xdbe8e3, sun: 0xffe6c4, hemiSky: 0xf4faf7, hemiGround: 0x8b8267, fill: 0xf1f8f4 },
  },
  {
    key: 'charcoal',
    label: uiT('墨灰画室', 'Charcoal Atelier'),
    accent: 0x4b5560,
    accentDeep: 0x343c45,
    wall: 0xdddad4,
    wallShade: 0xcdc9c1,
    trim: 0xf6f4ef,
    floor: {
      base: 0x8c8479,
      tones: ['#8d857a', '#81796e', '#989085', '#7a7267', '#928a7f', '#888075', '#7e766b'],
      trim: 0x5b554d,
      trimDark: 0x4c463f,
    },
    rug: { style: 'geo', base: 0xe6e3dd, border: 0x3f464f, accentA: 0x8b96a1, accentB: 0xc9a15a },
    curtain: 0xd2cfc8,
    rattan: 0xc2b49c,
    wood: { oak: 0x8f8170, oakLight: 0xa99b88, oakDark: 0x6b6052, walnut: 0x4f463c, walnutDark: 0x332c26 },
    soft: {
      sofa: 0xb9b5ac, chair: 0x4b5560, throw: 0xf0eee9, cushionA: 0x4b5560, cushionB: 0xc9a15a,
      cushionC: 0x8b96a1, bedding: 0xf4f2ee, duvet: 0xe6e3dd, duvetBand: 0x8b96a1, bedThrow: 0x4b5560,
      pillow: 0xfbfaf8, headboard: 0xd6d3cc, headboardDeep: 0xc8c4bc, cover: 0xe0ddd7,
      slippers: 0xeeece8, tray: 0xdcd9d2, mug: 0xefede8, speaker: 0xd9d5ce,
      deskMat: 0x4b5560, keyboard: 0xf1efea, keycap: 0xd9d5cd, monitor: 0xe7e4de,
      pouf: 0x4b5560, drawer: 0xd9d5ce, pendantRib: 0xd2c9b8, metalLight: 0xe4e1da,
    },
    brass: 0xb8a378,
    dark: 0x24221f,
    lampShade: 0xf0e7d8,
    paper: 0xece4d6,
    plant: 0x6d8068,
    books: [0x4b5560, 0x8b96a1, 0xe9d8bd, 0xc9a15a, 0x3f464f, 0xb9b5ac, 0xf3e7d3, 0x6f7d9b, 0xc27a5e, 0xdfb28a],
    art: ['ink', 'blocks', 'balance', 'arches', 'moon'],
    decor: 'studio',
    mood: { bg: 0xd6d3cd, sun: 0xffe2c2, hemiSky: 0xf5f3ef, hemiGround: 0x77726a, fill: 0xefede9 },
  },
  {
    key: 'peach',
    label: uiT('蜜桃奶油', 'Peach Cream'),
    accent: 0xe4a184,
    accentDeep: 0xc97f63,
    wall: 0xf5e4da,
    wallShade: 0xedd0c2,
    trim: 0xfdf7f2,
    floor: {
      base: 0xd0a97d,
      tones: ['#d1aa7e', '#c69e72', '#d8b288', '#bd9569', '#cfa77c', '#c9a176', '#c39a6e'],
      trim: 0x96704c,
      trimDark: 0x86613f,
    },
    rug: { style: 'stripes', base: 0xfbefe7, border: 0xc97f63, accentA: 0xe4a184, accentB: 0xd8a64e },
    curtain: 0xf7e4da,
    rattan: 0xdcbca0,
    wood: { oak: 0xc49a6e, oakLight: 0xdab488, oakDark: 0x9a744e, walnut: 0x7c5a3f, walnutDark: 0x573c2b },
    soft: {
      sofa: 0xf0cfc0, chair: 0xe4a184, throw: 0xfbf2ec, cushionA: 0xe4a184, cushionB: 0xd8a64e,
      cushionC: 0x8c9b7f, bedding: 0xfdf6f1, duvet: 0xf3e3d9, duvetBand: 0xe4a184, bedThrow: 0xc97f63,
      pillow: 0xfffaf7, headboard: 0xedd3c5, headboardDeep: 0xe4c4b3, cover: 0xf2e0d6,
      slippers: 0xf8ebe3, tray: 0xf2ded2, mug: 0xf9ece4, speaker: 0xf3e2d8,
      deskMat: 0xd9a18a, keyboard: 0xfbf1ea, keycap: 0xe8d3c5, monitor: 0xf5e7de,
      pouf: 0xe4a184, drawer: 0xedd8cc, pendantRib: 0xe8cdb8, metalLight: 0xf2e2d7,
    },
    brass: 0xc9a26b,
    dark: 0x322925,
    lampShade: 0xfbe8d4,
    paper: 0xf8e2cf,
    plant: 0x7a9070,
    books: [0xe4a184, 0xc97f63, 0xe9d8bd, 0xd8a64e, 0xf3e7d3, 0x8c9b7f, 0xdfb28a, 0x6f7d9b, 0xc27a5e, 0xb96a6a],
    art: ['sunrise', 'balance', 'botanical', 'terrazzo', 'waves'],
    decor: 'playful',
    mood: { bg: 0xf0dcd1, sun: 0xffdfc0, hemiSky: 0xfff4ec, hemiGround: 0x9a7c66, fill: 0xfff1e8 },
  },
];

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return Object.freeze(value);
}

export const OFFICE_THEMES = deepFreeze(BASE_THEMES);

export function officeThemeByKey(key) {
  return OFFICE_THEMES.find((theme) => theme.key === key) || null;
}

/**
 * Derive the complete studio design for one stable officeKey.
 * Deterministic: same key -> same room; different keys -> different theme,
 * hue shift, variant and wall-art rotation.
 */
export function deriveOfficeDesign(officeKey) {
  if (typeof officeKey !== 'string' || !OFFICE_KEY_RE.test(officeKey)) {
    throw new Error(uiT('无法为无效 officeKey 派生外观', 'Cannot derive an appearance for an invalid officeKey'));
  }
  const seed = hashOfficeKey(officeKey);
  const base = OFFICE_THEMES[seed % OFFICE_THEMES.length];
  const variant = (seed >>> 8) & 3;
  const layoutKey = OFFICE_LAYOUT_KEYS[(seed >>> 16) % OFFICE_LAYOUT_KEYS.length];
  const layoutPreset = LAYOUT_PRESETS[layoutKey];
  const hueShift = ((seed >>> 12) % 21) - 10; // -10° .. +10°
  const wallShift = Math.round(hueShift / 3);
  const woodShift = Math.round(hueShift / 2);
  const shift = (hex, deg = hueShift, sat = 1, light = 0) => shiftHexColor(hex, deg, sat, light);

  const soft = {};
  for (const [name, color] of Object.entries(base.soft)) {
    soft[name] = shift(color, hueShift, 1, 0);
  }

  const artOrder = rotate(base.art, variant);
  const books = rotate(base.books, variant).map((color) => shift(color, Math.round(hueShift / 2)));

  return {
    key: base.key,
    label: base.label,
    theme: base.key,
    themeLabel: base.label,
    variant,
    seed,
    hueShift,
    layout: layoutKey,
    layoutLabel: layoutPreset ? layoutPreset.label : layoutKey,
    accent: shift(base.accent),
    accentDeep: shift(base.accentDeep),
    wall: shift(base.wall, wallShift),
    wallShade: shift(base.wallShade, wallShift),
    trim: shift(base.trim, wallShift),
    floor: {
      base: shift(base.floor.base, wallShift),
      tones: base.floor.tones,
      trim: shift(base.floor.trim, wallShift),
      trimDark: shift(base.floor.trimDark, wallShift),
    },
    rug: {
      style: base.rug.style,
      base: shift(base.rug.base, wallShift),
      border: shift(base.rug.border),
      accentA: shift(base.rug.accentA),
      accentB: shift(base.rug.accentB),
    },
    curtain: shift(base.curtain),
    curtainPattern: ['linen', 'stripe', 'dot'][variant % 3],
    rattan: shift(base.rattan, woodShift),
    wood: {
      oak: shift(base.wood.oak, woodShift),
      oakLight: shift(base.wood.oakLight, woodShift),
      oakDark: shift(base.wood.oakDark, woodShift),
      walnut: shift(base.wood.walnut, woodShift),
      walnutDark: shift(base.wood.walnutDark, woodShift),
    },
    soft,
    brass: shift(base.brass, Math.round(hueShift / 2)),
    dark: base.dark,
    lampShade: shift(base.lampShade, wallShift),
    paper: shift(base.paper, wallShift),
    plant: base.plant,
    books,
    art: artOrder,
    artPool: ART_POOL,
    decor: base.decor,
    decorSide: variant % 2 === 0 ? 1 : -1,
    mood: {
      bg: shift(base.mood.bg, wallShift),
      sun: shift(base.mood.sun, Math.round(hueShift / 2)),
      hemiSky: shift(base.mood.hemiSky, wallShift),
      hemiGround: shift(base.mood.hemiGround, woodShift),
      fill: shift(base.mood.fill, wallShift),
    },
    source: 'derived',
    derivedFrom: 'officeKey',
  };
}
