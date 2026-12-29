/**
 * Per-member studio theme tests.
 *
 * Covers the pure deterministic theme derivation and a headless smoke build of
 * every signature decor set against the vendored Three.js bundle. No browser,
 * WebGL, network, credentials or real member data are used.
 *
 * Run directly:
 *   node campus/frontend/test/office-theme.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  OFFICE_THEMES,
  deriveOfficeDesign,
  officeThemeByKey,
  shiftHexColor,
} from '../src/office-themes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const srcDir = path.join(projectRoot, 'campus/frontend/src');
const vendorFile = path.join(projectRoot, 'public/vendor/office-three.js');
const scratchRoot = path.join(projectRoot, '.tmp/office-theme-test');

const KEY_A = `muse_${'a'.repeat(24)}`;
const KEY_B = `muse_${'b'.repeat(24)}`;
const isColor = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffff;

function makeKey(seed) {
  const hex = (seed >>> 0).toString(16).padStart(8, '0');
  return `muse_${(hex + '0123456789abcdef01234567').slice(0, 24)}`;
}

test('theme library has distinct curated themes with complete palettes', () => {
  assert.ok(OFFICE_THEMES.length >= 8, 'expected at least 8 curated themes');
  const keys = new Set();
  const labels = new Set();
  const decor = new Set();
  for (const theme of OFFICE_THEMES) {
    keys.add(theme.key);
    labels.add(theme.label);
    decor.add(theme.decor);
    assert.ok(isColor(theme.accent) && isColor(theme.accentDeep));
    assert.ok(isColor(theme.wall) && isColor(theme.wallShade) && isColor(theme.trim));
    assert.ok(isColor(theme.floor.base) && theme.floor.tones.length >= 5);
    assert.ok(isColor(theme.rug.base) && isColor(theme.rug.border));
    assert.ok(isColor(theme.curtain) && isColor(theme.rattan));
    for (const name of ['oak', 'oakLight', 'oakDark', 'walnut', 'walnutDark']) {
      assert.ok(isColor(theme.wood[name]), `${theme.key}.wood.${name}`);
    }
    assert.ok(Object.keys(theme.soft).length >= 10);
    for (const value of Object.values(theme.soft)) assert.ok(isColor(value));
    assert.ok(theme.books.length >= 8);
    for (const value of theme.books) assert.ok(isColor(value));
    assert.ok(theme.art.length >= 5);
    for (const value of theme.mood ? Object.values(theme.mood) : []) assert.ok(isColor(value));
    assert.equal(officeThemeByKey(theme.key), theme);
  }
  assert.equal(keys.size, OFFICE_THEMES.length, 'theme keys must be unique');
  assert.equal(labels.size, OFFICE_THEMES.length, 'theme labels must be unique');
  assert.equal(decor.size, OFFICE_THEMES.length, 'each theme must have its own signature decor');
});

test('deriveOfficeDesign is deterministic per officeKey and produces real variety', () => {
  const a1 = deriveOfficeDesign(KEY_A);
  const a2 = deriveOfficeDesign(KEY_A);
  const b = deriveOfficeDesign(KEY_B);
  assert.deepEqual(a1, a2);
  assert.notDeepEqual(a1, b);
  assert.equal(a1.derivedFrom, 'officeKey');
  assert.equal(a1.source, 'derived');
  assert.ok(a1.theme && a1.label && a1.decor);
  assert.ok(isColor(a1.accent) && isColor(a1.accentDeep));
  assert.ok(isColor(a1.wall) && isColor(a1.floor.base) && isColor(a1.rug.base));
  assert.ok(a1.books.length >= 8 && a1.art.length === 5);
  assert.throws(() => deriveOfficeDesign('bad-key'), /officeKey/);

  const themes = new Set();
  const accents = new Set();
  const walls = new Set();
  const artOrders = new Set();
  const decors = new Set();
  for (let i = 0; i < 400; i += 1) {
    const design = deriveOfficeDesign(makeKey(i * 2654435761));
    themes.add(design.theme);
    accents.add(design.accent);
    walls.add(design.wall);
    artOrders.add(design.art.join(','));
    decors.add(design.decor);
  }
  assert.ok(themes.size >= 8, `expected all 8 themes, got ${themes.size}`);
  assert.ok(decors.size >= 8, `expected all 8 decor sets, got ${decors.size}`);
  assert.ok(accents.size >= 60, `expected per-member hue variety, got ${accents.size}`);
  assert.ok(walls.size >= 20, `expected per-member wall variety, got ${walls.size}`);
  assert.ok(artOrders.size >= 12, `expected wall-art rotation variety, got ${artOrders.size}`);
});

test('shiftHexColor keeps colours valid and is deterministic', () => {
  assert.equal(shiftHexColor(0xc27a5e, 0), 0xc27a5e);
  assert.equal(shiftHexColor(0xc27a5e, 30), shiftHexColor(0xc27a5e, 30));
  assert.notEqual(shiftHexColor(0xc27a5e, 30), 0xc27a5e);
  for (const hex of [0x000000, 0xffffff, 0x7086a6, 0xefe2cf]) {
    for (const delta of [-60, -10, 0, 10, 60]) {
      const out = shiftHexColor(hex, delta);
      assert.ok(isColor(out), `shifted ${hex} by ${delta} produced ${out}`);
    }
  }
});

test('every signature decor set builds against the vendored Three.js bundle', async () => {
  fs.rmSync(scratchRoot, { recursive: true, force: true });
  fs.mkdirSync(scratchRoot, { recursive: true });
  for (const name of fs.readdirSync(srcDir)) {
    if (!name.endsWith('.js')) continue;
    const relativeVendor = path.relative(scratchRoot, vendorFile).replaceAll('\\', '/');
    const vendorSpecifier = relativeVendor.startsWith('.') ? relativeVendor : `./${relativeVendor}`;
    const source = fs.readFileSync(path.join(srcDir, name), 'utf8')
      .replaceAll('/vendor/office-three.js', vendorSpecifier);
    fs.writeFileSync(path.join(scratchRoot, name), source);
  }
  try {
    const { deriveOfficeDesign: deriveScratch, OFFICE_THEMES: scratchThemes } =
      await import(`${pathToFileURL(path.join(scratchRoot, 'office-themes.js')).href}?t=${Date.now()}`);
    const { buildThemeDecor } = await import(`${pathToFileURL(path.join(scratchRoot, 'office-decor.js')).href}?t=${Date.now()}`);
    const { THREE } = await import(`${pathToFileURL(path.join(scratchRoot, 'three-extra.js')).href}?t=${Date.now()}`);
    const artTextures = {};
    for (const kind of ['sunrise', 'botanical', 'balance', 'moon', 'waves', 'arches', 'blocks', 'terrazzo', 'ink']) {
      artTextures[kind] = { isTexture: true };
    }
    for (let i = 0; i < scratchThemes.length; i += 1) {
      const base = deriveScratch(makeKey(i * 7919 + 3));
      const design = { ...base, decor: scratchThemes[i].decor };
      const scene = new THREE.Scene();
      const root = new THREE.Group();
      scene.add(root);
      buildThemeDecor({
        root,
        LAYOUT: {},
        theme: design,
        artTextures,
        lampShades: [],
        blobTex: null,
        addBlob() {},
      });
      let meshes = 0;
      root.traverse((obj) => { if (obj.isMesh) meshes += 1; });
      assert.ok(meshes >= 8, `${scratchThemes[i].decor} should add a visible signature corner, got ${meshes} meshes`);
    }
  } finally {
    fs.rmSync(scratchRoot, { recursive: true, force: true });
    try { fs.rmdirSync(path.dirname(scratchRoot)); } catch { /* ignore */ }
  }
});
