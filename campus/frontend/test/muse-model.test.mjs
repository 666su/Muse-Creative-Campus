/**
 * Non-browser model checks for the procedural Muse.
 *
 * The browser modules import `/vendor/office-three.js` as an absolute URL.
 * This test copies the small source modules into a scratch directory, rewrites
 * that one import to the local vendored bundle, and drives `createMuse` with a
 * mocked 2D canvas. No WebGL, browser, network, or credentials are involved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../../..');
const srcDir = path.join(projectRoot, 'campus/frontend/src');
const vendorFile = path.join(projectRoot, 'public/vendor/office-three.js');
const tmpDir = path.join(projectRoot, '.tmp/muse-model-test');
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });

function makeCtx() {
  const gradient = { addColorStop() {} };
  return {
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    fillRect() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, closePath() {},
    fill() {}, stroke() {}, save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
    drawImage() {}, fillText() {}, strokeText() {}, measureText: () => ({ width: 10 }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    putImageData() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    set fillStyle(v) {}, set strokeStyle(v) {}, set font(v) {}, set lineWidth(v) {}, set textAlign(v) {},
    set textBaseline(v) {}, set globalAlpha(v) {}, set shadowBlur(v) {}, set shadowColor(v) {},
  };
}

globalThis.document = {
  createElement(tag) {
    if (tag === 'canvas') return { width: 1, height: 1, getContext: () => makeCtx(), style: {} };
    return { style: {}, appendChild() {}, setAttribute() {} };
  },
  createElementNS() { return { style: {} }; },
  getElementById() { return null; },
};
globalThis.window = { innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1 };

for (const name of fs.readdirSync(srcDir)) {
  if (!name.endsWith('.js')) continue;
  const relativeVendor = path.relative(tmpDir, vendorFile).replaceAll('\\', '/');
  const vendorSpecifier = relativeVendor.startsWith('.') ? relativeVendor : `./${relativeVendor}`;
  const source = fs.readFileSync(path.join(srcDir, name), 'utf8').replaceAll('/vendor/office-three.js', vendorSpecifier);
  fs.writeFileSync(path.join(tmpDir, name), source);
}

const THREE = await import(pathToFileURL(vendorFile).href);
const { createMuse } = await import(`${pathToFileURL(path.join(tmpDir, 'muse.js')).href}?t=${Date.now()}`);

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  try { fs.rmdirSync(path.dirname(tmpDir)); } catch {}
});

const SPOT_FOR_STATE = {
  work: 'desk',
  think: 'desk',
  wait: 'window',
  idle: 'sofa',
  sleep: 'bed',
  celebrate: 'celebrate',
  listen: 'pouf',
};

function makeHarness(options = {}) {
  const scene = new THREE.Scene();
  const muse = createMuse(scene, {
    reducedMotion: false,
    initialState: 'idle',
    studio: 10,
    ...options,
  });
  let time = 0;
  let maxStep = 0;
  let previous = muse.root.position.clone();
  const advance = (seconds = 1 / 60) => {
    const frames = Math.max(1, Math.ceil(seconds / (1 / 60)));
    for (let i = 0; i < frames; i++) {
      time += 1 / 60;
      muse.update(1 / 60, time);
      const step = muse.root.position.distanceTo(previous);
      if (step > maxStep) maxStep = step;
      previous.copy(muse.root.position);
    }
  };
  const until = (predicate, timeout = 30) => {
    const start = time;
    while (time - start < timeout) {
      advance(1 / 60);
      if (predicate(muse.getState())) return true;
    }
    return false;
  };
  return {
    scene,
    muse,
    advance,
    until,
    maxStep: () => maxStep,
    resetMaxStep: () => {
      maxStep = 0;
      previous.copy(muse.root.position);
    },
  };
}

function settleIdleAt(h, spot = 'sofa') {
  assert.ok(
    h.until((s) => s.phase === 'idle' && s.spot === spot),
    35,
    `Muse should reach ${spot}`,
  );
}

function handBookGeometry(muse) {
  const bookWorld = muse.getBookWorldPosition(new THREE.Vector3());
  const headWorld = muse.getHeadWorldPosition(new THREE.Vector3());
  const leftWorld = muse.getHandWorldPosition('left', new THREE.Vector3());
  const rightWorld = muse.getHandWorldPosition('right', new THREE.Vector3());
  const m = muse._debug.book.matrixWorld.elements;
  const normal = new THREE.Vector3(m[4], m[5], m[6]).normalize();
  const toHead = headWorld.clone().sub(bookWorld).normalize();
  return {
    bookWorld,
    headWorld,
    leftWorld,
    rightWorld,
    normal,
    toHead,
    leftLocal: muse._debug.book.worldToLocal(leftWorld.clone()),
    rightLocal: muse._debug.book.worldToLocal(rightWorld.clone()),
    leftDistance: bookWorld.distanceTo(leftWorld),
    rightDistance: bookWorld.distanceTo(rightWorld),
  };
}

test('book pages face the Muse, both hands support it, and page turns never snap', () => {
  const h = makeHarness();
  settleIdleAt(h);
  h.advance(0.5);
  let state = h.muse.getState();
  assert.equal(state.bookVisible, true);
  assert.equal(state.pageFlip, false);

  const geo = handBookGeometry(h.muse);
  assert.ok(geo.normal.dot(geo.toHead) > 0.85, `page normal should point at the Muse's sight line, dot=${geo.normal.dot(geo.toHead).toFixed(3)}`);
  assert.ok(geo.leftDistance > 0.15 && geo.leftDistance < 0.34, `left hand near book, d=${geo.leftDistance.toFixed(3)}`);
  assert.ok(geo.rightDistance > 0.15 && geo.rightDistance < 0.34, `right hand near book, d=${geo.rightDistance.toFixed(3)}`);
  assert.ok(geo.leftLocal.x < -0.14, `left hand supports the left page edge, local x=${geo.leftLocal.x.toFixed(3)}`);
  assert.ok(geo.rightLocal.x > 0.14, `right hand supports the right page edge, local x=${geo.rightLocal.x.toFixed(3)}`);

  // A full page turn: pivot angle increases monotonically from 0 to PI, then hides.
  h.muse._debug.state.pageTurn = 0.9;
  let previousAngle = 0;
  let sawTurning = false;
  let peakAngle = 0;
  for (let i = 0; i < 70; i++) {
    h.advance(1 / 60);
    const s = h.muse.getState();
    if (s.pageFlip) {
      sawTurning = true;
      assert.ok(s.pageFlipAngle >= previousAngle - 1e-6, 'page angle should not jump backwards');
      previousAngle = s.pageFlipAngle;
      peakAngle = Math.max(peakAngle, s.pageFlipAngle);
      assert.equal(s.bookVisible, true, 'book stays in hand while a page turns');
    }
  }
  assert.equal(sawTurning, true);
  assert.ok(peakAngle > 2.2, `page should sweep across the spread, peak=${peakAngle.toFixed(2)}`);
  state = h.muse.getState();
  assert.equal(state.pageFlip, false);
  assert.equal(state.pageTurn, 0);
  assert.equal(state.bookVisible, true);

  // A wave while reading keeps the left hand supporting the book.
  assert.equal(h.muse.triggerGreet(), true);
  h.advance(0.35);
  state = h.muse.getState();
  assert.equal(state.greet, true);
  assert.equal(state.bookVisible, true);
  const greetingGeo = handBookGeometry(h.muse);
  assert.ok(greetingGeo.leftDistance < 0.32, `left hand still supports the book while waving, d=${greetingGeo.leftDistance.toFixed(3)}`);
  assert.ok(greetingGeo.rightDistance > 0.45, 'right hand should be raised away from the book to wave');
  assert.ok(h.muse._debug.armR.rotation.z > 1.8, 'right arm raised for the wave');
  h.advance(2.5);
  state = h.muse.getState();
  assert.equal(state.greet, false);
  assert.equal(state.bookVisible, true);
  assert.ok(handBookGeometry(h.muse).rightDistance < 0.34, 'right hand returns to the book after waving');
});

test('reading settles on the cushion and keeps both hands on the book in every layout', () => {
  for (const layoutKey of ['classic', 'mirror', 'lounge-swap', 'back-swap']) {
    const h = makeHarness({ layoutKey, initialState: 'work' });
    settleIdleAt(h, 'desk');
    h.muse.setState('idle');
    settleIdleAt(h);
    h.advance(.5);
    const { x, z, seatY } = h.muse._debug.SPOTS.sofa;
    assert.ok(Math.hypot(h.muse.root.position.x - x, h.muse.root.position.z - z) < .02, layoutKey);
    assert.ok(Math.abs(h.muse.root.position.y - seatY) < .03, layoutKey);
    assert.equal(h.muse.getState().bookVisible, true, layoutKey);
    const book = handBookGeometry(h.muse);
    assert.ok(book.normal.dot(book.toHead) > .85, layoutKey);
    assert.ok(book.leftLocal.x < -.14 && book.rightLocal.x > .14, layoutKey);
  }
});

test('all seven states settle at the right furniture with distinct poses and props', () => {
  const h = makeHarness();
  settleIdleAt(h);
  h.advance(0.3);
  const signatures = {};

  for (const stateName of ['work', 'think', 'wait', 'listen', 'sleep', 'celebrate', 'idle']) {
    const spot = SPOT_FOR_STATE[stateName];
    h.muse.setState(stateName);
    const reached = h.until((s) => s.phase === 'idle' && s.spot === spot && s.active === stateName, 35);
    assert.equal(reached, true, `${stateName} should settle at ${spot}`);
    h.advance(0.45);
    const s = h.muse.getState();
    assert.equal(s.target, stateName);
    assert.equal(s.active, stateName);
    assert.equal(s.phase, 'idle');
    assert.equal(s.spot, spot);
    assert.equal(s.bookVisible, stateName === 'idle', `${stateName} must not keep the book prop`);
    assert.equal(s.pageFlip, false, `${stateName} must not keep a turning page`);
    assert.equal(s.greet, false, `${stateName} must not keep an old greeting`);
    if (stateName !== 'celebrate') assert.equal(s.confetti, 0, `${stateName} must not keep celebration confetti`);
    if (stateName === 'sleep') {
      assert.ok(Math.abs(s.rootY - 1.2) < 0.01);
      assert.ok(Math.abs(s.rootPitch + Math.PI / 2) < 0.01);
      assert.ok(h.muse._debug.eyeL.scale.y < 0.2, 'sleeping eyes closed');
    } else {
      assert.ok(Math.abs(s.rootY - ({ desk: 0.22, sofa: 0.25, pouf: -0.06, bed: 1.2, window: 0, celebrate: 0 }[spot] ?? 0)) < 0.02);
      assert.ok(Math.abs(s.rootPitch) < 0.01, `${stateName} should be upright`);
    }
    if (stateName === 'idle') {
      assert.ok(h.muse._debug.head.rotation.x > 0.2, 'reading head looks down naturally');
      assert.ok(h.muse._debug.armL.rotation.x < -1.4, 'left arm holds the book');
    }
    if (stateName === 'work') {
      assert.ok(h.muse._debug.head.rotation.x > 0.1, 'work head looks at the desk');
      assert.ok(h.muse._debug.armL.rotation.x < -1.5 && h.muse._debug.armR.rotation.x < -1.5, 'both hands type at the desk');
    }
    if (stateName === 'think') {
      assert.ok(h.muse._debug.armR.rotation.x < -1.9, 'right hand is raised to the chin');
      assert.ok(h.muse._debug.head.rotation.x < 0, 'thinking head tilts up');
    }
    if (stateName === 'wait') {
      assert.ok(h.muse._debug.armL.rotation.x > 0.3 && h.muse._debug.armR.rotation.x > 0.3, 'hands clasped behind back');
    }
    if (stateName === 'listen') {
      assert.ok(h.muse._debug.eyeL.scale.y < 0.2, 'listening eyes closed');
    }
    if (stateName === 'celebrate') {
      assert.ok(s.confetti > 0, 'celebrate emits confetti in normal motion');
      let maxRight = 0;
      let minLeft = 0;
      for (let i = 0; i < 210; i++) {
        h.advance(1 / 60);
        maxRight = Math.max(maxRight, h.muse._debug.armR.rotation.z);
        minLeft = Math.min(minLeft, h.muse._debug.armL.rotation.z);
      }
      assert.ok(maxRight > 2.0, `right arm raises in celebration, max=${maxRight.toFixed(2)}`);
      assert.ok(minLeft < -2.0, `left arm raises in celebration, min=${minLeft.toFixed(2)}`);
      assert.equal(h.muse.getState().confetti > 0, true);
    }
    signatures[stateName] = {
      armLx: +h.muse._debug.armL.rotation.x.toFixed(2),
      armLz: +h.muse._debug.armL.rotation.z.toFixed(2),
      armRx: +h.muse._debug.armR.rotation.x.toFixed(2),
      armRz: +h.muse._debug.armR.rotation.z.toFixed(2),
      headX: +h.muse._debug.head.rotation.x.toFixed(2),
      headY: +h.muse._debug.head.rotation.y.toFixed(2),
    };
  }
  assert.ok(signatures.wait.armLx > 0.3 && signatures.idle.armLx < -1.4, 'wait and reading poses are distinct');
  assert.ok(signatures.work.armRx < -1.5 && signatures.think.armRx < -1.9, 'work and think poses are distinct');
  assert.ok(signatures.idle.headX > 0.2 && signatures.work.headX < signatures.idle.headX, 'reading and work heads differ');
});

test('rapid state and furniture switching never sticks, teleports, or leaks old props', () => {
  const h = makeHarness();
  settleIdleAt(h);

  const sequences = [
    ['work', 'idle', 'sleep', 'idle'],
    ['idle', 'work', 'think', 'idle'],
    ['idle', 'work', 'celebrate', 'sleep', 'idle'],
    ['sleep', 'work', 'idle', 'wait', 'idle'],
  ];
  for (const seq of sequences) {
    h.resetMaxStep();
    for (const next of seq) {
      h.muse.setState(next);
      h.advance(0.12);
    }
    const settled = h.until((s) => s.phase === 'idle' && s.spot === 'sofa' && s.active === 'idle', 40);
    assert.equal(settled, true, `sequence ${seq.join('>')} should settle back to reading`);
    h.advance(0.2);
    const s = h.muse.getState();
    assert.equal(s.bookVisible, true);
    assert.equal(s.confetti, 0);
    assert.equal(s.greet, false);
    assert.ok(h.maxStep() < 0.2, `no teleport during ${seq.join('>')}, max step=${h.maxStep().toFixed(3)}`);
  }

  // Mid-walk redirect: leave the sofa, then change the target while walking.
  h.muse.setState('work');
  assert.ok(h.until((s) => s.phase === 'walk', 5));
  h.advance(0.35);
  h.resetMaxStep();
  h.muse.setState('idle');
  assert.ok(h.until((s) => s.phase === 'idle' && s.spot === 'sofa' && s.active === 'idle', 35));
  h.advance(0.2);
  assert.ok(h.maxStep() < 0.2, `mid-walk redirect must not teleport, max step=${h.maxStep().toFixed(3)}`);
  assert.equal(h.muse.getState().bookVisible, true);

  // Mid-bed-climb redirect: must climb out properly and reset root pitch/Y.
  h.muse.setState('sleep');
  assert.ok(h.until((s) => s.phase === 'bedClimb', 25));
  h.advance(0.2);
  h.resetMaxStep();
  h.muse.setState('idle');
  assert.ok(h.until((s) => s.phase === 'idle' && s.spot === 'sofa' && s.active === 'idle', 40));
  h.advance(0.2);
  const afterBed = h.muse.getState();
  assert.ok(Math.abs(afterBed.rootY - 0.25) < 0.02);
  assert.ok(Math.abs(afterBed.rootPitch) < 0.01);
  assert.ok(h.maxStep() < 0.2, `mid-bed-climb redirect must not teleport, max step=${h.maxStep().toFixed(3)}`);

  // Old greeting/page-turn/confetti must be cleared immediately on a state change.
  h.muse.setState('idle');
  assert.ok(h.until((s) => s.phase === 'idle' && s.spot === 'sofa' && s.active === 'idle', 20));
  h.muse.triggerGreet();
  h.muse._debug.state.pageTurn = 0.7;
  h.muse.setState('work');
  let s = h.muse.getState();
  assert.equal(s.greet, false);
  assert.equal(s.bookVisible, false);
  assert.equal(s.pageFlip, false);
  h.muse.setState('celebrate');
  assert.ok(h.until((st) => st.phase === 'idle' && st.spot === 'celebrate' && st.active === 'celebrate', 35));
  h.advance(0.3);
  assert.ok(h.muse.getState().confetti > 0);
  h.muse.setState('sleep');
  s = h.muse.getState();
  assert.equal(s.confetti, 0, 'leaving celebrate clears confetti immediately');
  assert.equal(s.bookVisible, false);
});

test('reduced motion disables confetti but keeps states and props coherent', () => {
  const h = makeHarness({ reducedMotion: true });
  settleIdleAt(h);
  h.advance(0.3);
  assert.equal(h.muse.getState().bookVisible, true);
  h.muse.setState('celebrate');
  assert.ok(h.until((s) => s.phase === 'idle' && s.spot === 'celebrate' && s.active === 'celebrate', 35));
  h.advance(0.4);
  assert.equal(h.muse.getState().confetti, 0);
  h.muse.setState('idle');
  assert.ok(h.until((s) => s.phase === 'idle' && s.spot === 'sofa' && s.active === 'idle', 35));
  h.advance(0.3);
  assert.equal(h.muse.getState().bookVisible, true);
  assert.equal(h.muse.getState().pageFlip, false);
});
