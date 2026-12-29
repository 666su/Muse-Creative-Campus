/**
 * Per-member room layout tests.
 *
 * Covers deterministic layout assignment, window/curtain mirroring, furniture
 * anchor placement, Muse seat spots and visibility-graph connectivity for all
 * four layouts. Pure Node, no browser/WebGL/network/credentials.
 *
 * Run directly:
 *   node campus/frontend/test/office-layout.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAYOUT_PRESETS,
  OFFICE_LAYOUT_KEYS,
  resolveOfficeLayout,
} from '../src/office-layouts.js';
import { deriveOfficeDesign } from '../src/office-themes.js';

function makeKey(seed) {
  const hex = (seed >>> 0).toString(16).padStart(8, '0');
  return `muse_${(hex + '0123456789abcdef01234567').slice(0, 24)}`;
}

function reachable(graph, from, to) {
  if (from === to) return true;
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift();
    for (const [next] of graph[cur] || []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

test('layout library has four distinct room layouts', () => {
  assert.equal(OFFICE_LAYOUT_KEYS.length, 4);
  const labels = new Set();
  for (const key of OFFICE_LAYOUT_KEYS) {
    const preset = LAYOUT_PRESETS[key];
    assert.ok(preset);
    assert.equal(preset.key, key);
    assert.ok(preset.label && !labels.has(preset.label));
    labels.add(preset.label);
    for (const anchor of ['bed', 'desk', 'lounge', 'music', 'nightstand', 'bookshelf', 'floorLamp', 'plant', 'plant2', 'pendant', 'decor']) {
      assert.ok(Number.isFinite(preset[anchor].x) && Number.isFinite(preset[anchor].z), `${key}.${anchor}`);
    }
    assert.ok(preset.decor.wallZ <= 0, `${key}.decor.wallZ`);
  }
});

test('layouts are assigned deterministically from officeKey and cover all four', () => {
  const counts = {};
  const keys = {};
  for (let i = 0; i < 400; i += 1) {
    const key = makeKey(i * 2654435761 + 17);
    const d1 = deriveOfficeDesign(key);
    const d2 = deriveOfficeDesign(key);
    assert.equal(d1.layout, d2.layout);
    assert.equal(d1.layoutLabel, d2.layoutLabel);
    assert.ok(OFFICE_LAYOUT_KEYS.includes(d1.layout));
    counts[d1.layout] = (counts[d1.layout] || 0) + 1;
    keys[d1.layout] = key;
  }
  for (const layoutKey of OFFICE_LAYOUT_KEYS) {
    assert.ok(counts[layoutKey] > 30, `expected many members on ${layoutKey}, got ${counts[layoutKey]}`);
  }
  // Same theme can appear with different layouts (not just theme -> layout).
  const layoutsByTheme = new Map();
  for (let i = 0; i < 400; i += 1) {
    const d = deriveOfficeDesign(makeKey(i * 2246822519 + 3));
    if (!layoutsByTheme.has(d.theme)) layoutsByTheme.set(d.theme, new Set());
    layoutsByTheme.get(d.theme).add(d.layout);
  }
  for (const [theme, layouts] of layoutsByTheme) {
    assert.ok(layouts.size >= 2, `theme ${theme} should vary layouts across members`);
  }
});

test('classic layout keeps the original room and Muse spots', () => {
  const L = resolveOfficeLayout('classic');
  assert.equal(L.windowMirror, false);
  assert.equal(L.window.x0, 0.75);
  assert.equal(L.window.x1, 4.55);
  assert.equal(L.curtain.openLeft, 0.58);
  assert.equal(L.curtain.openRight, 4.72);
  assert.equal(L.bed.x, -3.38);
  assert.equal(L.bed.z, -2.33);
  assert.equal(L.desk.x, 2.55);
  assert.equal(L.sofa.x, -4.25);
  assert.equal(L.turntable.x, 4.0);
  assert.equal(L.rug.x, -2.35);
  assert.equal(L.rug.z, 1.95);
  assert.equal(L.rug.rot, 0);
  assert.equal(L.decor.x, 1.05);
  assert.equal(L.spots.desk.x, 2.1);
  assert.equal(L.spots.sofa.x, -4.03);
  assert.equal(L.spots.pouf.x, 2.8);
  assert.equal(L.spots.bed.x, -3.38);
  assert.equal(L.spots.window.x, 0.95);
  assert.equal(L.muse.spots, L.spots);
});

test('mirror layout mirrors the window wall and swaps bed/desk and lounge/music zones', () => {
  const L = resolveOfficeLayout('mirror');
  assert.equal(L.windowMirror, true);
  assert.equal(L.window.x0, -4.55);
  assert.equal(L.window.x1, -0.75);
  assert.equal(L.window.centerX, -2.65);
  assert.equal(L.curtain.openLeft, -4.72);
  assert.equal(L.curtain.openRight, -0.58);
  assert.equal(L.curtain.closedLeft, -3.58);
  assert.equal(L.curtain.closedRight, -1.72);
  assert.equal(L.bed.x, 3.38);
  assert.equal(L.desk.x, -2.55);
  assert.equal(L.sofa.x, 4.25);
  assert.equal(L.sofa.rot, Math.PI);
  assert.equal(L.turntable.x, -4.0);
  assert.equal(L.pouf.x, -2.75);
  assert.equal(L.pouf.z, 2.55);
  assert.equal(L.rug.rot, Math.PI);
  assert.equal(L.rug.x, 2.35);
  assert.equal(L.rug.z, 2.05);
  assert.equal(L.coffeeTable.x, 2.15);
  assert.equal(L.coffeeTable.z, 2.0);
  assert.equal(L.spots.desk.x, -3.0);
  assert.equal(L.spots.desk.z, -2.18);
  assert.equal(L.spots.sofa.x, 4.03);
  assert.equal(L.spots.sofa.yaw, (Math.PI * 3) / 2);
  assert.equal(L.spots.bed.x, 3.38);
  assert.equal(L.spots.pouf.x, -2.75);
  assert.equal(L.spots.window.x, -0.95);
  assert.equal(L.nightstand.x, 1.6);
  assert.equal(L.bookshelf.x, 0.05);
  assert.equal(L.plant.x, -4.55);
  assert.equal(L.floorLamp.x, 4.45);
});

test('lounge-swap and back-swap move different furniture zones while keeping the window right', () => {
  const lounge = resolveOfficeLayout('lounge-swap');
  assert.equal(lounge.windowMirror, false);
  assert.equal(lounge.window.centerX, 2.65);
  assert.equal(lounge.bed.x, -3.38);
  assert.equal(lounge.desk.x, 2.55);
  assert.equal(lounge.sofa.x, 4.25);
  assert.equal(lounge.turntable.x, -4.0);
  assert.equal(lounge.spots.sofa.x, 4.03);
  assert.equal(lounge.spots.pouf.x, -2.75);
  assert.equal(lounge.spots.desk.x, 2.1);
  assert.equal(lounge.spots.bed.x, -3.38);

  const back = resolveOfficeLayout('back-swap');
  assert.equal(back.windowMirror, false);
  assert.equal(back.window.centerX, 2.65);
  assert.equal(back.bed.x, 3.38);
  assert.equal(back.desk.x, -2.55);
  assert.equal(back.sofa.x, -4.25);
  assert.equal(back.turntable.x, 4.0);
  assert.equal(back.spots.desk.x, -3.0);
  assert.equal(back.spots.bed.x, 3.38);
  assert.equal(back.spots.sofa.x, -4.03);
  assert.equal(back.spots.pouf.x, 2.8);
});

test('every layout keeps spots in bounds and its navigation graph connected', () => {
  const requiredNodes = ['deskApproach', 'sofaApproach', 'poufApproach', 'bedApproach', 'window', 'celebrate', 'center', 'corridor'];
  for (const key of OFFICE_LAYOUT_KEYS) {
    const L = resolveOfficeLayout(key);
    const { spots, nodes, graph } = L.muse;
    for (const spotName of ['desk', 'sofa', 'pouf', 'bed', 'window', 'celebrate', 'center', 'corridor']) {
      const s = spots[spotName];
      assert.ok(s.x > -5.05 && s.x < 5.05, `${key}.${spotName}.x=${s.x}`);
      assert.ok(s.z > -4.05 && s.z < 4.05, `${key}.${spotName}.z=${s.z}`);
      assert.ok(Number.isFinite(s.yaw), `${key}.${spotName}.yaw`);
    }
    assert.ok(L.decor.x > -5.05 && L.decor.x < 5.05);
    assert.ok(L.decor.z > -4.05 && L.decor.z < 4.05);
    for (const id of requiredNodes) {
      assert.ok(nodes[id], `${key} missing node ${id}`);
    }
    for (const a of requiredNodes) {
      for (const b of requiredNodes) {
        assert.ok(reachable(graph, a, b), `${key}: no route ${a} -> ${b}`);
      }
    }
    // Obstacles are present for all furniture zones plus the signature decor.
    assert.ok(L.muse.obstacles.length >= 13, `${key} obstacles`);
    assert.ok(L.muse.obstacles.some((o) => o.type === 'circle' && Math.abs(o.x - L.decor.x) < 1e-6));
  }
});
