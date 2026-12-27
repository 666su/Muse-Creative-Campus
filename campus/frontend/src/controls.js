/**
 * Lightweight orbit / pan / zoom controller with mouse, wheel and touch.
 * (The offline Three bundle does not ship OrbitControls.)
 */
import { THREE, clamp, damp } from './three-extra.js';

export function createControls(camera, dom, options = {}) {
  const { reducedMotion = false, onInteract = () => {} } = options;
  const el = dom;
  const state = {
    target: new THREE.Vector3(),
    curTarget: new THREE.Vector3(),
    theta: 0.6,
    phi: 1.02,
    radius: 17.6,
    curTheta: 0.6,
    curPhi: 1.02,
    curRadius: 17.6,
    fov: 30,
    home: { theta: 0.6, phi: 1.02, radius: 17.6, target: [0.2, 1.95, -0.2], fov: 30 },
    panorama: false,
    autoHome: true,
    dragging: false,
    panning: false,
    moved: 0,
    lastInteraction: 0,
  };

  function computeHome() {
    const w = el.clientWidth || window.innerWidth;
    const h = el.clientHeight || window.innerHeight;
    const aspect = w / h;
    if (w <= 720 || aspect < 0.8) {
      return { theta: 0.55, phi: 1.0, radius: 36, target: [-0.65, 1.85, 0.1], fov: 32 };
    }
    if (aspect < 1.25) {
      return { theta: 0.6, phi: 1.02, radius: 22.5, target: [0.15, 2.2, -0.1], fov: 31 };
    }
    return { theta: 0.6, phi: 1.02, radius: 18.5, target: [0.28, 1.72, 0.2], fov: 30 };
  }

  function computePanorama() {
    const w = el.clientWidth || window.innerWidth;
    const h = el.clientHeight || window.innerHeight;
    const aspect = w / h;
    if (w <= 720 || aspect < 0.8) {
      return { theta: 0.45, phi: 0.95, radius: 43, target: [-0.2, 2.35, 0.0], fov: 32 };
    }
    return { theta: 0.48, phi: 0.94, radius: 25.5, target: [0.1, 2.15, -0.15], fov: 30 };
  }

  function applyHome(immediate = true) {
    const home = computeHome();
    state.home = home;
    if (state.autoHome || immediate) {
      state.target.set(home.target[0], home.target[1], home.target[2]);
      state.theta = home.theta;
      state.phi = home.phi;
      state.radius = home.radius;
      state.fov = home.fov;
      state.panorama = false;
      if (immediate) {
        state.curTarget.copy(state.target);
        state.curTheta = state.theta;
        state.curPhi = state.phi;
        state.curRadius = state.radius;
      }
    }
  }

  applyHome(true);

  function markInteract() {
    state.autoHome = false;
    state.panorama = false;
    state.lastInteraction = performance.now();
    onInteract();
  }

  function clampTarget() {
    state.target.x = clamp(state.target.x, -3.2, 3.2);
    state.target.y = clamp(state.target.y, 0.5, 4.4);
    state.target.z = clamp(state.target.z, -2.6, 2.6);
  }

  function panBy(dx, dy) {
    const h = el.clientHeight || window.innerHeight;
    const scale = (2 * state.radius * Math.tan((state.fov * Math.PI) / 360)) / h;
    const rightX = Math.cos(state.theta);
    const rightZ = -Math.sin(state.theta);
    state.target.x -= rightX * dx * scale;
    state.target.z -= rightZ * dx * scale;
    state.target.y += dy * scale;
    clampTarget();
  }

  function orbitBy(dx, dy) {
    state.theta -= dx * 0.0054;
    state.phi = clamp(state.phi - dy * 0.0046, 0.32, 1.44);
    // keep theta in a friendly range while allowing full 360° orbit
    if (state.theta > Math.PI * 2) state.theta -= Math.PI * 2;
    if (state.theta < -Math.PI * 2) state.theta += Math.PI * 2;
  }

  function zoomBy(factor) {
    state.radius = clamp(state.radius * factor, 7.5, 46);
  }

  /* ---------------- pointer handling ---------------------------------- */
  const pointers = new Map();
  let pinchStartDist = 0;
  let pinchStartRadius = 0;
  let pinchStartMid = { x: 0, y: 0 };
  let pinchStartTarget = new THREE.Vector3();

  function pointerMid() {
    const arr = [...pointers.values()];
    return { x: (arr[0].x + arr[1].x) / 2, y: (arr[0].y + arr[1].y) / 2 };
  }
  function pointerDist() {
    const arr = [...pointers.values()];
    return Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y);
  }

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 2) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey, type: e.pointerType });
    try {
      el.setPointerCapture(e.pointerId);
    } catch {}
    state.moved = 0;
    if (pointers.size === 1) {
      state.dragging = true;
      state.panning = e.shiftKey || e.button === 2;
      el.classList.add('is-dragging');
    } else if (pointers.size === 2) {
      pinchStartDist = pointerDist();
      pinchStartRadius = state.radius;
      pinchStartMid = pointerMid();
      pinchStartTarget.copy(state.target);
    }
  }

  function onPointerMove(e) {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    state.moved += Math.abs(dx) + Math.abs(dy);
    if (pointers.size === 1) {
      if (state.panning) panBy(dx, dy);
      else orbitBy(dx, dy);
      if (state.moved > 2) markInteract();
    } else if (pointers.size === 2) {
      const d = pointerDist();
      if (pinchStartDist > 1 && d > 1) {
        state.radius = clamp(pinchStartRadius * (pinchStartDist / d), 7.5, 46);
      }
      const mid = pointerMid();
      const mdx = mid.x - pinchStartMid.x;
      const mdy = mid.y - pinchStartMid.y;
      const h = el.clientHeight || window.innerHeight;
      const scale = (2 * state.radius * Math.tan((state.fov * Math.PI) / 360)) / h;
      const rightX = Math.cos(state.theta);
      const rightZ = -Math.sin(state.theta);
      state.target.x = clamp(pinchStartTarget.x - rightX * mdx * scale, -3.2, 3.2);
      state.target.z = clamp(pinchStartTarget.z - rightZ * mdx * scale, -2.6, 2.6);
      state.target.y = clamp(pinchStartTarget.y + mdy * scale, 0.5, 4.4);
      if (state.moved > 4) markInteract();
    }
  }

  function endPointer(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    try {
      el.releasePointerCapture(e.pointerId);
    } catch {}
    if (pointers.size === 0) {
      state.dragging = false;
      state.panning = false;
      el.classList.remove('is-dragging');
    } else if (pointers.size === 1) {
      const rest = [...pointers.values()][0];
      pinchStartDist = 0;
      state.panning = rest.shift || rest.button === 2;
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    zoomBy(Math.exp(clamp(delta, -240, 240) * 0.00125));
    markInteract();
  }

  function onContextMenu(e) {
    e.preventDefault();
  }

  el.addEventListener('pointerdown', onPointerDown);
  el.addEventListener('pointermove', onPointerMove);
  el.addEventListener('pointerup', endPointer);
  el.addEventListener('pointercancel', endPointer);
  el.addEventListener('lostpointercapture', endPointer);
  el.addEventListener('wheel', onWheel, { passive: false });
  el.addEventListener('contextmenu', onContextMenu);

  function resetView(immediate = false) {
    const home = computeHome();
    state.home = home;
    state.autoHome = true;
    state.panorama = false;
    state.target.set(home.target[0], home.target[1], home.target[2]);
    state.theta = home.theta;
    state.phi = home.phi;
    state.radius = home.radius;
    state.fov = home.fov;
    if (immediate || reducedMotion) {
      state.curTarget.copy(state.target);
      state.curTheta = state.theta;
      state.curPhi = state.phi;
      state.curRadius = state.radius;
    }
    onInteract();
  }

  function togglePanorama() {
    state.panorama = !state.panorama;
    state.autoHome = false;
    const p = state.panorama ? computePanorama() : computeHome();
    if (!state.panorama) state.autoHome = true;
    state.target.set(p.target[0], p.target[1], p.target[2]);
    state.theta = p.theta;
    state.phi = p.phi;
    state.radius = p.radius;
    state.fov = p.fov;
    onInteract();
    return state.panorama;
  }

  function intro() {
    const home = state.home;
    if (reducedMotion) {
      state.curTarget.copy(state.target);
      state.curTheta = state.theta;
      state.curPhi = state.phi;
      state.curRadius = state.radius;
      return;
    }
    state.curTarget.set(home.target[0], home.target[1] + 0.45, home.target[2]);
    state.curTheta = home.theta - 0.17;
    state.curPhi = home.phi - 0.07;
    state.curRadius = home.radius * 1.2;
    state.theta = home.theta;
    state.phi = home.phi;
    state.radius = home.radius;
    state.target.set(home.target[0], home.target[1], home.target[2]);
  }

  function handleResize() {
    const home = computeHome();
    state.home = home;
    if (state.autoHome) {
      state.target.set(home.target[0], home.target[1], home.target[2]);
      state.theta = home.theta;
      state.phi = home.phi;
      state.radius = home.radius;
      state.fov = home.fov;
    }
  }

  function update(dt) {
    const k = state.dragging ? 16 : 7.5;
    state.curTheta = damp(state.curTheta, state.theta, k, dt);
    state.curPhi = damp(state.curPhi, state.phi, k, dt);
    state.curRadius = damp(state.curRadius, state.radius, k, dt);
    state.curTarget.x = damp(state.curTarget.x, state.target.x, k, dt);
    state.curTarget.y = damp(state.curTarget.y, state.target.y, k, dt);
    state.curTarget.z = damp(state.curTarget.z, state.target.z, k, dt);
    const sp = Math.sin(state.curPhi);
    camera.position.set(
      state.curTarget.x + sp * Math.sin(state.curTheta) * state.curRadius,
      state.curTarget.y + Math.cos(state.curPhi) * state.curRadius,
      state.curTarget.z + sp * Math.cos(state.curTheta) * state.curRadius,
    );
    camera.lookAt(state.curTarget);
    if (camera.fov !== state.fov) {
      camera.fov = state.fov;
      camera.updateProjectionMatrix();
    }
  }

  function dispose() {
    el.removeEventListener('pointerdown', onPointerDown);
    el.removeEventListener('pointermove', onPointerMove);
    el.removeEventListener('pointerup', endPointer);
    el.removeEventListener('pointercancel', endPointer);
    el.removeEventListener('lostpointercapture', endPointer);
    el.removeEventListener('wheel', onWheel);
    el.removeEventListener('contextmenu', onContextMenu);
  }

  return {
    state,
    update,
    resetView,
    togglePanorama,
    intro,
    handleResize,
    dispose,
    get isPanorama() {
      return state.panorama;
    },
  };
}
