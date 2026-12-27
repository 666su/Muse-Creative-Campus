/**
 * End-to-end verification for the Muse studio frontend.
 *
 *   node campus/frontend/test/e2e.mjs
 *
 * Requires the local server (node campus/frontend/serve.mjs) and a headless
 * Chrome with remote debugging on 127.0.0.1:9334 (see README).
 * Saves final screenshots into campus/frontend/screenshots/.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStudio, sleep } from './cdp-client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = path.resolve(__dirname, '../screenshots');
const STUDIO_URL = process.env.STUDIO_URL || 'http://127.0.0.1:47960/';
const ONLINE_STUDIO_URL = process.env.ONLINE_STUDIO_URL || '';
const results = [];
let failed = 0;

function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const hideHover = (page) => page.evaluate(`document.getElementById('hoverTag').classList.remove('show')`);

async function setCamera(page, { theta, phi = 1.05, radius = 7.5, target }) {
  await page.evaluate(`(() => {
    const c = window.__MUSE__.controls;
    const s = c.state;
    s.autoHome = false;
    s.panorama = false;
    s.theta = ${Number(theta)};
    s.phi = ${Number(phi)};
    s.radius = ${Number(radius)};
    s.target.set(${target.map((v) => Number(v)).join(',')});
    s.curTheta = s.theta;
    s.curPhi = s.phi;
    s.curRadius = s.radius;
    s.curTarget.copy(s.target);
  })()`);
  await sleep(700);
}

async function forceDayIdle(page) {
  const night = await page.evaluate(`window.__MUSE__.debug.ui().phase === 'night'`);
  if (!night) return false;
  await page.evaluate(`window.__MUSE__.actions.setLightMode('day'); window.__MUSE__.actions.setState('idle')`);
  return true;
}

async function desktopFlow() {
  const page = await openStudio({ width: 1440, height: 900, url: STUDIO_URL });
  const errors = page.errors;
  await page.waitFor('window.__MUSE_READY__ === true', 30000);
  const localNight = await page.evaluate(`new Date().getHours() < 6 || new Date().getHours() >= 19`);
  await forceDayIdle(page);
  check('desktop: page ready (WebGL scene booted)', await page.evaluate('window.__MUSE_READY__ === true && !!window.__MUSE__'));
  check('desktop: no horizontal overflow', await page.evaluate('document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth'));

  const waitIdle = (spot, timeout = 40000) =>
    page.waitFor(`(() => { const m = window.__MUSE__.debug.muse(); return m.phase === 'idle' && m.spot === ${JSON.stringify(spot)}; })()`, timeout);
  const clickTarget = async (kind) => {
    const p = await page.evaluate(`window.__MUSE__.debug.project(${JSON.stringify(kind)})`);
    const pick = await page.evaluate(`window.__MUSE__.debug.pick(${p.x}, ${p.y})`);
    await page.mouseClick(p.x, p.y);
    return { p, pick };
  };
  const dbg = () => page.evaluate('({ui: window.__MUSE__.debug.ui(), muse: window.__MUSE__.debug.muse(), room: window.__MUSE__.debug.room(), cam: window.__MUSE__.debug.camera()})');

  check('desktop: Muse walks to sofa and enters idle', await waitIdle('sofa'));
  await sleep(500);
  const reading0 = await page.evaluate('window.__MUSE__.muse.getState()');
  check('desktop: reading holds an open book without a stale page flip', reading0.bookVisible === true && reading0.pageFlip === false);
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-day.png'));
  await setCamera(page, { theta: 0.95, phi: 1.04, radius: 7.4, target: [-3.62, 1.2, 2.0] });
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-reading.png'));
  await setCamera(page, { theta: 1.55, phi: 1.08, radius: 6.8, target: [-3.56, 1.18, 2.0] });
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-reading-side.png'));
  await page.clickSelector('#resetViewBtn');
  await sleep(1200);

  // 1) character click -> greeting
  const c1 = await clickTarget('character');
  await sleep(500);
  check('desktop: click character picks character', c1.pick && c1.pick.type === 'character', JSON.stringify(c1.pick));
  check('desktop: greeting bubble appears', await page.evaluate(`document.getElementById('bubble').classList.contains('show') && document.getElementById('bubble').textContent.length > 6`));
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-greeting.png'));
  await sleep(2800);

  // 2) lamp toggle
  const l1 = await clickTarget('lamp');
  check('desktop: click lamp picks lamp', l1.pick && l1.pick.type === 'lamp', JSON.stringify(l1.pick));
  await sleep(1400);
  let d = await dbg();
  check('desktop: lamp turns on (warm light visible)', d.room.lampOn === true && d.room.lampIntensity > 5, `intensity=${d.room.lampIntensity.toFixed(2)}`);
  await clickTarget('lamp');
  await sleep(1200);
  d = await dbg();
  check('desktop: lamp turns off', d.room.lampOn === false && d.room.lampIntensity < 1, `intensity=${d.room.lampIntensity.toFixed(2)}`);

  // 3) curtain
  const cu1 = await clickTarget('curtain');
  check('desktop: click curtain picks curtain', cu1.pick && cu1.pick.type === 'curtain', JSON.stringify(cu1.pick));
  await sleep(1600);
  d = await dbg();
  check('desktop: curtain closes smoothly', d.room.curtainOpen === false && d.room.curtainMix < 0.08, `mix=${d.room.curtainMix.toFixed(3)}`);
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-curtain-closed.png'));
  await clickTarget('curtain');
  await sleep(1400);
  d = await dbg();
  check('desktop: curtain reopens', d.room.curtainOpen === true && d.room.curtainMix > 0.9, `mix=${d.room.curtainMix.toFixed(3)}`);

  // 4) desk -> work
  const dk = await clickTarget('desk');
  check('desktop: click desk picks desk', dk.pick && dk.pick.type === 'desk', JSON.stringify(dk.pick));
  check('desktop: Muse walks to desk and enters work', await waitIdle('desk'));
  await sleep(1700);
  d = await dbg();
  check('desktop: work state active + focus timer runs', d.ui.state === 'work' && d.ui.workSeconds > 0, `workSeconds=${d.ui.workSeconds.toFixed(1)}`);
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-work.png'));
  const wc = await clickTarget('character');
  await sleep(450);
  check('desktop: click character while working greets', wc.pick && wc.pick.type === 'character' && (await page.evaluate(`document.getElementById('bubble').classList.contains('show')`)));
  await sleep(2600);

  // 5) sofa click (from work state) -> idle
  const sf = await clickTarget('sofa');
  check('desktop: click sofa picks sofa', sf.pick && sf.pick.type === 'sofa', JSON.stringify(sf.pick));
  check('desktop: Muse walks to sofa from desk and sits', await waitIdle('sofa'));
  await sleep(500);

  // 6) turntable -> listen
  const tt = await clickTarget('turntable');
  check('desktop: click turntable picks turntable', tt.pick && tt.pick.type === 'turntable', JSON.stringify(tt.pick));
  check('desktop: Muse walks to pouf and listens to music', (await waitIdle('pouf')) && (await dbg()).muse.target === 'listen');
  await sleep(1500);
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-listen.png'));

  // 7) bed -> sleep + night
  const bd = await clickTarget('bed');
  check('desktop: click bed picks bed', bd.pick && bd.pick.type === 'bed', JSON.stringify(bd.pick));
  check('desktop: Muse climbs into bed and sleeps', await waitIdle('bed', 45000));
  await sleep(2400);
  d = await dbg();
  check('desktop: sleep switches to night lighting with lamps on', d.room.night === true && d.room.nightMix > 0.92 && d.room.lampOn === true && d.ui.phase === 'night', `nightMix=${d.room.nightMix.toFixed(2)}`);
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-night-sleep.png'));
  const sc = await clickTarget('character');
  await sleep(450);
  check('desktop: clicking sleeping Muse gives a sleepy bubble', sc.pick && sc.pick.type === 'character' && (await page.evaluate(`document.getElementById('bubble').textContent.includes('Zzz')`)));
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-night-bubble.png'));
  await sleep(2600);

  // 8) state pills: idle (leaves sleep, restores day), think, wait, celebrate
  await page.clickSelector('#statePills [data-state="idle"]');
  check('desktop: state pill 空闲 returns Muse to sofa and restores day', (await waitIdle('sofa')) && (await dbg()).ui.phase === 'day');
  await page.clickSelector('#statePills [data-state="think"]');
  await waitIdle('desk');
  await sleep(800);
  d = await dbg();
  check('desktop: state pill 思考中 active', d.muse.target === 'think' && d.ui.state === 'think' && (await page.evaluate(`document.getElementById('currentStateLabel').textContent === '思考中'`)));
  await page.clickSelector('#statePills [data-state="wait"]');
  await waitIdle('window');
  await sleep(700);
  d = await dbg();
  check('desktop: state pill 等待中 active', d.muse.target === 'wait' && d.muse.spot === 'window');
  await page.clickSelector('#statePills [data-state="celebrate"]');
  await waitIdle('celebrate');
  await sleep(700);
  d = await dbg();
  check('desktop: state pill 任务完成 active', d.muse.target === 'celebrate' && d.ui.state === 'celebrate');
  await page.screenshot(path.join(SHOTS, 'desktop-celebrate.png'));

  // 9) weather + studio
  await page.clickSelector('#weatherSeg [data-weather="snow"]');
  await sleep(1200);
  d = await dbg();
  check('desktop: simulated snow toggles sky + snow particles', d.room.weather === 'snow' && d.room.snowVisible === true && d.room.rainVisible === false);
  await page.screenshot(path.join(SHOTS, 'desktop-snow.png'));
  await page.clickSelector('#weatherSeg [data-weather="rain"]');
  await sleep(900);
  d = await dbg();
  check('desktop: simulated rain toggles rain particles', d.room.weather === 'rain' && d.room.rainVisible === true && d.room.snowVisible === false);
  await page.clickSelector('#weatherSeg [data-weather="sunny"]');
  await sleep(700);
  await page.clickSelector('#studioSeg [data-studio="13"]');
  await sleep(900);
  const s13 = await page.evaluate(`({brand: document.getElementById('brandStudio').textContent, role: document.getElementById('roleText').textContent, studio: window.__MUSE__.debug.ui().studio})`);
  check('desktop: studio switch to Muse 13 updates name + role', s13.studio === 13 && s13.brand === 'Muse 13' && s13.role.includes('小满'), JSON.stringify(s13));
  await page.clickSelector('#studioSeg [data-studio="10"]');
  await sleep(700);

  // 10) placeholder panels + debug sheet
  await page.clickSelector('.link-row [data-panel="hall"]');
  await sleep(650);
  check('desktop: 内容大厅 opens an honest pending panel', await page.evaluate(`document.getElementById('sheet').classList.contains('open') && document.getElementById('sheetTitle').textContent.includes('内容大厅') && document.getElementById('sheetBody').textContent.includes('待接入')`));
  await page.screenshot(path.join(SHOTS, 'desktop-panel-hall.png'));
  await page.clickSelector('#sheetBody [data-panel="debug"]');
  await sleep(650);
  check('desktop: debug sheet opens with time slider', await page.evaluate(`document.getElementById('sheetTitle').textContent.includes('光照') && !!document.getElementById('debugHour')`));
  await page.evaluate(`(() => { const el = document.getElementById('debugHour'); el.value = '21'; el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(1400);
  d = await dbg();
  check('desktop: manual time override (21:00) switches to night', d.ui.lightMode === 'manual' && d.ui.phase === 'night' && d.room.night === true, `mode=${d.ui.lightMode}`);
  await page.clickSelector('#debugLightSeg [data-debug-light="auto"]');
  await sleep(1000);
  d = await dbg();
  check('desktop: 自动 light mode restores local-time phase', d.ui.lightMode === 'auto' && d.ui.phase === (localNight ? 'night' : 'day'));
  await page.clickSelector('#sheetClose');
  await sleep(500);
  await page.clickSelector('.link-row [data-panel="account"]');
  await sleep(600);
  check('desktop: 账号借用站 opens an honest pending panel (no credentials)', await page.evaluate(`document.getElementById('sheetBody').textContent.includes('账号借用站') && document.getElementById('sheetBody').textContent.includes('不包含任何真实账号')`));
  await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(500);
  check('desktop: Escape closes the sheet', await page.evaluate(`!document.getElementById('sheet').classList.contains('open')`));

  // 11) camera: orbit / zoom / pan / reset / panorama
  await page.clickSelector('#resetViewBtn');
  await sleep(1300);
  const cam0 = (await dbg()).cam;
  await page.mouseDrag(700, 480, 880, 440, { steps: 14 });
  await sleep(800);
  const cam1 = (await dbg()).cam;
  check('desktop: drag orbits camera 360°', Math.abs(cam1.theta - cam0.theta) > 0.4, `Δtheta=${(cam1.theta - cam0.theta).toFixed(2)}`);
  await page.mouseWheel(720, 460, 320);
  await sleep(800);
  const cam2 = (await dbg()).cam;
  check('desktop: wheel zooms camera', cam2.radius > cam1.radius + 1, `radius ${cam1.radius.toFixed(1)} → ${cam2.radius.toFixed(1)}`);
  await page.mouseDrag(720, 460, 800, 500, { steps: 12, modifiers: 8 });
  await sleep(800);
  const cam3 = (await dbg()).cam;
  check('desktop: Shift+drag pans camera target', Math.hypot(cam3.target[0] - cam2.target[0], cam3.target[1] - cam2.target[1]) > 0.1, `target=${cam3.target.map((v) => v.toFixed(2)).join(',')}`);
  await page.clickSelector('#resetViewBtn');
  await sleep(1500);
  const cam4 = (await dbg()).cam;
  check('desktop: reset-view returns to default framing', Math.abs(cam4.theta - 0.6) < 0.03 && Math.abs(cam4.radius - 18.5) < 0.3, `theta=${cam4.theta.toFixed(2)} radius=${cam4.radius.toFixed(1)}`);
  await page.clickSelector('#panoramaBtn');
  await sleep(1600);
  const cam5 = (await dbg()).cam;
  check('desktop: 看全景 zooms out', cam5.panorama === true && cam5.radius > 23);
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-panorama.png'));
  await page.clickSelector('#resetViewBtn');
  await sleep(1000);

  // 12) hover affordance
  const hp = await page.evaluate(`window.__MUSE__.debug.project('character')`);
  await page.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hp.x, y: hp.y, button: 'none' });
  await sleep(500);
  check('desktop: hover shows pointer cursor + label', await page.evaluate(`document.getElementById('stage').classList.contains('is-hovering') && document.getElementById('hoverTag').classList.contains('show')`));
  await hideHover(page);

  // 13) reduced motion emulation
  await page.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await sleep(1400);
  check('desktop: prefers-reduced-motion is honoured', await page.evaluate(`document.documentElement.dataset.reducedMotion === '1'`));
  await page.cdp.send('Emulation.setEmulatedMedia', { features: [] });

  check('desktop: no console / runtime errors', errors.length === 0, errors.slice(0, 2).join(' | '));
  page.close();
}

async function mobileFlow() {
  const page = await openStudio({ width: 390, height: 844, mobile: true, url: STUDIO_URL });
  await page.waitFor('window.__MUSE_READY__ === true', 45000);
  await forceDayIdle(page);
  const waitIdle = (spot, timeout = 50000) =>
    page.waitFor(`(() => { const m = window.__MUSE__.debug.muse(); return m.phase === 'idle' && m.spot === ${JSON.stringify(spot)}; })()`, timeout);
  check('mobile: page ready at 390×844', await page.evaluate('window.__MUSE_READY__ === true'));
  check('mobile: Muse reaches sofa', await waitIdle('sofa'));
  await sleep(500);
  const layout = await page.evaluate(`(() => {
    const r = (s) => { const el = document.querySelector(s); const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
    return { vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth, bodyW: document.body.scrollWidth, brand: r('.brand'), info: r('.info-card'), more: r('#mobileMoreBtn'), stateDock: r('.state-dock'), sceneDock: r('.scene-dock'), viewTools: r('.view-tools'), dock: r('.dock') };
  })()`);
  check('mobile: no horizontal overflow', layout.scrollW <= layout.vw && layout.bodyW <= layout.vw, `scrollW=${layout.scrollW}`);
  check('mobile: topbar + dock + view tools stay inside viewport', layout.brand.x >= 0 && layout.more.right <= layout.vw && layout.dock.x >= 0 && layout.dock.right <= layout.vw && layout.dock.bottom <= layout.vh && layout.viewTools.right <= layout.vw && layout.viewTools.bottom < layout.dock.y, JSON.stringify({ dockBottom: layout.dock.bottom, toolsBottom: layout.viewTools.bottom, dockTop: layout.dock.y }));
  await page.screenshot(path.join(SHOTS, 'mobile-day.png'));
  const chatBtn = await page.evaluate(`(() => {
    const b = document.getElementById('chatEntryBtn');
    const r = b.getBoundingClientRect();
    const short = document.getElementById('chatEntryShortLabel');
    return { visible: r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, text: b.innerText.trim(), shortVisible: getComputedStyle(short).display !== 'none', aria: b.getAttribute('aria-label') };
  })()`);
  check('mobile: chat entry is visible with a short label', chatBtn.visible && chatBtn.text.includes('对话') && chatBtn.shortVisible && chatBtn.aria.includes('Muse 10'), JSON.stringify(chatBtn));
  const chatBtnPoint = await page.evaluate(`(() => { const r = document.getElementById('chatEntryBtn').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await page.touchTap(chatBtnPoint.x, chatBtnPoint.y);
  await page.waitFor("!!document.querySelector('#chatContent [data-chat-status]')", 6000);
  await sleep(250);
  const mobileChat = await page.evaluate(`({
    open: document.getElementById('sheet').classList.contains('open'),
    title: document.getElementById('sheetTitle').textContent,
    studio: document.querySelector('#chatContent [data-chat-studio]')?.dataset.chatStudio || '',
    status: document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus || '',
    text: document.getElementById('chatContent').textContent,
    inputs: document.querySelectorAll('#chatContent input, #chatContent textarea, #chatContent select').length
  })`);
  check('mobile: chat entry opens the current Muse handoff sheet without credential fields', mobileChat.open && mobileChat.title.includes('Muse 10') && mobileChat.studio === '10' && mobileChat.text.includes('桌面端') && mobileChat.inputs === 0, JSON.stringify({ title: mobileChat.title, studio: mobileChat.studio, status: mobileChat.status }));
  await page.screenshot(path.join(SHOTS, 'mobile-chat.png'));
  await page.evaluate(`document.getElementById('sheetClose').click()`);
  await sleep(450);
  const cp = await page.evaluate(`window.__MUSE__.debug.project('character')`);
  await page.touchTap(cp.x, cp.y);
  await sleep(650);
  check('mobile: tapping the Muse opens a greeting bubble', await page.evaluate(`document.getElementById('bubble').classList.contains('show') && document.getElementById('bubble').textContent.length > 6`));
  await page.screenshot(path.join(SHOTS, 'mobile-greeting.png'));
  await sleep(2800);
  // more sheet -> hall placeholder
  await page.clickSelector('#mobileMoreBtn');
  await sleep(750);
  check('mobile: ⋯ opens the more sheet', await page.evaluate(`document.getElementById('sheet').classList.contains('open') && document.getElementById('sheetTitle').textContent.includes('入口')`));
  await page.evaluate(`document.querySelector('#sheetBody [data-panel="hall"]').click()`);
  await sleep(650);
  check('mobile: 内容大厅 placeholder opens from sheet', await page.evaluate(`document.getElementById('sheetTitle').textContent.includes('内容大厅') && document.getElementById('sheetBody').textContent.includes('待接入')`));
  await page.evaluate(`document.getElementById('sheetClose').click()`);
  await sleep(450);
  await page.clickSelector('#mobileMoreBtn');
  await sleep(600);
  check('mobile: more sheet exposes the chat handoff entry', await page.evaluate(`!!document.querySelector('#sheetBody [data-panel="chat"]') && document.querySelector('#sheetBody [data-panel="chat"]').textContent.includes('Muse 10')`));
  await page.evaluate(`document.querySelector('#sheetBody [data-panel="chat"]').click()`);
  await page.waitFor("!!document.querySelector('#chatContent [data-chat-status]')", 6000);
  await sleep(200);
  check('mobile: chat handoff opens from the more sheet', await page.evaluate(`document.getElementById('sheet').classList.contains('open') && document.getElementById('sheetTitle').textContent.includes('Muse 10') && document.getElementById('chatContent').textContent.includes('桌面端')`));
  await page.evaluate(`document.getElementById('sheetClose').click()`);
  await sleep(400);
  // studio + weather on mobile
  await page.clickSelector('#studioSeg [data-studio="13"]');
  await sleep(800);
  check('mobile: studio switch works', (await page.evaluate('window.__MUSE__.debug.ui().studio')) === 13 && (await page.evaluate(`document.getElementById('brandStudio').textContent`)) === 'Muse 13');
  await page.evaluate(`document.getElementById('chatEntryBtn').click()`);
  await page.waitFor("!!document.querySelector('#chatContent [data-chat-status]')", 6000);
  await sleep(200);
  check('mobile: chat entry follows the target Muse switch', await page.evaluate(`document.getElementById('sheetTitle').textContent.includes('Muse 13') && (document.querySelector('#chatContent [data-chat-studio]')?.dataset.chatStudio || '') === '13' && document.getElementById('chatContent').textContent.includes('Muse 13')`));
  await page.evaluate(`document.getElementById('sheetClose').click()`);
  await sleep(350);
  await page.clickSelector('#weatherSeg [data-weather="snow"]');
  await sleep(1100);
  check('mobile: simulated snow works', (await page.evaluate('window.__MUSE__.debug.room().snowVisible')) === true);
  await page.clickSelector('#weatherSeg [data-weather="sunny"]');
  await sleep(500);
  // touch orbit
  const c0 = await page.evaluate('window.__MUSE__.debug.camera()');
  await page.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 180, y: 380, id: 1 }] });
  for (let i = 1; i <= 10; i++) {
    await page.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 180 + i * 9, y: 380 - i * 2, id: 1 }] });
    await sleep(25);
  }
  await page.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(750);
  const c1 = await page.evaluate('window.__MUSE__.debug.camera()');
  check('mobile: one-finger drag orbits', Math.abs(c1.theta - c0.theta) > 0.25, `Δtheta=${(c1.theta - c0.theta).toFixed(2)}`);
  // pinch zoom
  await page.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 150, y: 360, id: 1 }, { x: 240, y: 360, id: 2 }] });
  for (let i = 1; i <= 8; i++) {
    await page.cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 150 - i * 8, y: 360, id: 1 }, { x: 240 + i * 8, y: 360, id: 2 }] });
    await sleep(25);
  }
  await page.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(750);
  const c2 = await page.evaluate('window.__MUSE__.debug.camera()');
  check('mobile: pinch zooms', c2.radius < c1.radius - 2, `radius ${c1.radius.toFixed(1)} → ${c2.radius.toFixed(1)}`);
  await page.clickSelector('#resetViewBtn');
  await sleep(1200);
  const c3 = await page.evaluate('window.__MUSE__.debug.camera()');
  check('mobile: reset-view restores mobile framing', Math.abs(c3.theta - 0.55) < 0.04 && Math.abs(c3.radius - 36) < 0.8, `theta=${c3.theta.toFixed(2)} radius=${c3.radius.toFixed(1)}`);
  check('mobile: no console / runtime errors', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  page.close();

  // exact 390×844 @1x capture for the required dimensions
  const p1 = await openStudio({ width: 390, height: 844, mobile: true, dsf: 1, url: STUDIO_URL });
  await p1.waitFor('window.__MUSE_READY__ === true', 45000);
  await p1.waitFor("(() => { const m = window.__MUSE__.debug.muse(); return m.phase === 'idle' && m.spot === 'sofa'; })()", 50000);
  await sleep(600);
  await p1.screenshot(path.join(SHOTS, 'mobile-390x844.png'));
  p1.close();
}

async function fallbackFlow() {
  const page = await openStudio({
    width: 1200,
    height: 760,
    url: STUDIO_URL,
    beforeNavigate: async (cdp) => {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => { const orig = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...rest) { if (String(type).includes('webgl')) return null; return orig.call(this, type, ...rest); }; })();`,
      });
    },
  });
  const ok = await page.waitFor('window.__MUSE_FALLBACK__ === true || document.documentElement.dataset.museReady === "true"', 15000);
  const state = await page.evaluate(`({fallback: window.__MUSE_FALLBACK__ === true, visible: !document.getElementById('fallback').hidden, text: document.getElementById('fallbackText').textContent})`);
  check('fallback: WebGL-unavailable shows the friendly fallback message', ok && state.fallback && state.visible && state.text.length > 8, state.text.slice(0, 40));
  await page.screenshot(path.join(SHOTS, 'fallback-webgl.png'));
  page.close();
}

async function stateFlow() {
  const page = await openStudio({ width: 1440, height: 900, url: STUDIO_URL });
  await page.waitFor('window.__MUSE_READY__ === true', 30000);
  await forceDayIdle(page);
  const waitIdle = (spot, timeout = 45000) =>
    page.waitFor(`(() => { const m = window.__MUSE__.debug.muse(); return m.phase === 'idle' && m.spot === ${JSON.stringify(spot)}; })()`, timeout);
  await page.evaluate(`window.__MUSE__.actions.setState('idle')`);
  check('state: idle reading baseline is reachable', await waitIdle('sofa'));
  await sleep(500);

  const spotFor = { work: 'desk', think: 'desk', wait: 'window', idle: 'sofa', sleep: 'bed', celebrate: 'celebrate', listen: 'pouf' };
  for (const stateName of ['work', 'think', 'wait', 'listen', 'sleep', 'celebrate', 'idle']) {
    await page.evaluate(`window.__MUSE__.actions.setState(${JSON.stringify(stateName)})`);
    const reached = await waitIdle(spotFor[stateName]);
    await sleep(500);
    const s = await page.evaluate(`(() => {
      const m = window.__MUSE__.muse;
      const st = m.getState();
      const d = m._debug;
      return { ...st, armLx: d.armL.rotation.x, armRx: d.armR.rotation.x, armLz: d.armL.rotation.z, armRz: d.armR.rotation.z, headX: d.head.rotation.x, eyeY: d.eyeL.scale.y, label: document.getElementById('currentStateLabel').textContent };
    })()`);
    const propsOk = stateName === 'idle' ? s.bookVisible && !s.pageFlip : !s.bookVisible && !s.pageFlip;
    const confettiOk = stateName === 'celebrate' ? s.confetti > 0 : s.confetti === 0;
    const poseOk =
      stateName === 'work' ? s.armLx < -1.5 && s.armRx < -1.5 && s.headX > 0.1
      : stateName === 'think' ? s.armRx < -1.9 && s.headX < 0
      : stateName === 'wait' ? s.armLx > 0.3 && s.armRx > 0.3
      : stateName === 'idle' ? s.bookVisible && s.headX > 0.2
      : stateName === 'listen' ? s.eyeY < 0.25
      : stateName === 'sleep' ? s.rootPitch < -1.4 && s.rootY > 1.15
      : s.confetti > 0;
    check(
      `state: ${stateName} settles at ${spotFor[stateName]} with matching pose and props`,
      reached && s.phase === 'idle' && s.active === stateName && s.spot === spotFor[stateName] && propsOk && confettiOk && poseOk,
      JSON.stringify({ phase: s.phase, spot: s.spot, book: s.bookVisible, confetti: s.confetti, armLx: +s.armLx.toFixed(2), armRx: +s.armRx.toFixed(2), headX: +s.headX.toFixed(2) }),
    );
    if (stateName !== 'celebrate') {
      await hideHover(page);
      await page.screenshot(path.join(SHOTS, `state-${stateName}.png`));
    }
  }

  for (const seq of [['work', 'idle', 'sleep', 'idle'], ['idle', 'work', 'celebrate', 'sleep', 'idle']]) {
    for (const next of seq) {
      await page.evaluate(`window.__MUSE__.actions.setState(${JSON.stringify(next)})`);
      await sleep(120);
    }
    const settled = await waitIdle('sofa', 55000);
    await sleep(350);
    const st = await page.evaluate(`({ muse: window.__MUSE__.muse.getState(), label: document.getElementById('currentStateLabel').textContent })`);
    check(
      `state: rapid ${seq.join('>')} settles cleanly`,
      settled && st.muse.target === 'idle' && st.muse.active === 'idle' && st.muse.bookVisible === true && st.muse.confetti === 0 && st.muse.greet === false && st.label === '空闲',
      JSON.stringify(st.muse),
    );
  }

  await page.evaluate(`window.__MUSE__.actions.setState('celebrate')`);
  await waitIdle('celebrate');
  await sleep(350);
  await page.evaluate(`window.__MUSE__.actions.setState('work')`);
  await sleep(150);
  const afterCelebrate = await page.evaluate(`window.__MUSE__.muse.getState()`);
  check('state: leaving celebrate clears confetti immediately', afterCelebrate.confetti === 0 && afterCelebrate.bookVisible === false, JSON.stringify({ confetti: afterCelebrate.confetti, book: afterCelebrate.bookVisible }));

  await page.evaluate(`window.__MUSE__.actions.setState('idle')`);
  await waitIdle('sofa');
  await sleep(400);
  await page.evaluate(`window.__MUSE__.actions.greet()`);
  await sleep(400);
  const greeting = await page.evaluate(`(() => { const m = window.__MUSE__.muse; return { s: m.getState(), armRz: m._debug.armR.rotation.z, armLx: m._debug.armL.rotation.x }; })()`);
  check(
    'state: greeting waves while the left hand still holds the book',
    greeting.s.greet && greeting.s.bookVisible && greeting.armRz > 1.8 && greeting.armLx < -1.4,
    JSON.stringify({ greet: greeting.s.greet, book: greeting.s.bookVisible, armRz: +greeting.armRz.toFixed(2), armLx: +greeting.armLx.toFixed(2) }),
  );
  await hideHover(page);
  await page.screenshot(path.join(SHOTS, 'desktop-greeting-reading.png'));

  await sleep(2400);
  await page.evaluate(`window.__MUSE__.muse._debug.state.pageTurn = 0.9`);
  await sleep(350);
  const turning = await page.evaluate(`window.__MUSE__.muse.getState()`);
  await page.evaluate(`window.__MUSE__.actions.setState('work')`);
  await sleep(120);
  const afterTurn = await page.evaluate(`window.__MUSE__.muse.getState()`);
  check(
    'state: page turn stays in the book and clears when leaving reading',
    turning.pageFlip === true && turning.bookVisible === true && afterTurn.pageFlip === false && afterTurn.bookVisible === false,
    JSON.stringify({ turning: { flip: turning.pageFlip, angle: +turning.pageFlipAngle.toFixed(2) }, after: { flip: afterTurn.pageFlip, book: afterTurn.bookVisible } }),
  );
  check('state: no console / runtime errors', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  page.close();
}

async function chatOfflineFlow() {
  const page = await openStudio({ width: 1440, height: 900, url: STUDIO_URL });
  await page.waitFor('window.__MUSE_READY__ === true', 30000);
  await forceDayIdle(page);
  await page.waitFor("(() => { const m = window.__MUSE__.debug.muse(); return m.phase === 'idle' && m.spot === 'sofa'; })()", 45000);
  const entry = await page.evaluate(`(() => {
    const b = document.getElementById('chatEntryBtn');
    const r = b.getBoundingClientRect();
    return { visible: r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, text: b.innerText.trim(), aria: b.getAttribute('aria-label'), title: b.title };
  })()`);
  check('chat: desktop entry is visible and names the current Muse', entry.visible && entry.text.includes('与 Muse 10 对话') && entry.aria.includes('Muse 10'), JSON.stringify(entry));

  await page.clickSelector('#chatEntryBtn');
  await page.waitFor("!!document.querySelector('#chatContent [data-chat-status]')", 6000);
  await sleep(300);
  const chat1 = await page.evaluate(`(() => {
    const c = document.getElementById('chatContent');
    return {
      open: document.getElementById('sheet').classList.contains('open'),
      title: document.getElementById('sheetTitle').textContent,
      studio: document.querySelector('#chatContent [data-chat-studio]')?.dataset.chatStudio || '',
      status: document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus || '',
      text: c.textContent,
      inputs: c.querySelectorAll('input, textarea, select, [contenteditable="true"]').length,
      buttons: Array.from(c.querySelectorAll('button')).map((b) => b.textContent.trim()).join('|')
    };
  })()`);
  check(
    'chat: offline browser explains the unbound/offline reason and desktop continuation',
    chat1.open && chat1.title.includes('Muse 10') && chat1.studio === '10' && chat1.status === 'offline' && chat1.text.includes('独立浏览器预览') && chat1.text.includes('桌面端') && chat1.text.includes('不要按显示名猜账号') && chat1.inputs === 0 && chat1.buttons.includes('重新核对') && chat1.buttons.includes('复制续接说明') && !chat1.buttons.includes('发送'),
    JSON.stringify({ title: chat1.title, studio: chat1.studio, status: chat1.status, inputs: chat1.inputs }),
  );
  await page.screenshot(path.join(SHOTS, 'desktop-chat-offline.png'));

  await page.clickSelector('#chatContent [data-chat-copy]');
  await sleep(300);
  check('chat: copy continuation gives visible feedback', await page.evaluate(`document.getElementById('toast').classList.contains('show') && document.getElementById('toast').textContent.includes('复制')`));

  await page.evaluate(`window.__MUSE__.actions.setStudio(13)`);
  await page.waitFor("document.querySelector('#chatContent [data-chat-studio]')?.dataset.chatStudio === '13'", 6000);
  await page.waitFor("!!document.querySelector('#chatContent [data-chat-status]')", 6000);
  await sleep(250);
  const chat13 = await page.evaluate(`({ title: document.getElementById('sheetTitle').textContent, studio: document.querySelector('#chatContent [data-chat-studio]')?.dataset.chatStudio || '', text: document.getElementById('chatContent').textContent, entry: document.getElementById('chatEntryLabel').textContent })`);
  check(
    'chat: switching to Muse 13 updates the open sheet and entry without stale content',
    chat13.title.includes('Muse 13') && chat13.studio === '13' && chat13.text.includes('Muse 13') && !chat13.text.includes('Muse 10') && chat13.entry.includes('Muse 13'),
    JSON.stringify({ title: chat13.title, studio: chat13.studio, entry: chat13.entry }),
  );
  await page.screenshot(path.join(SHOTS, 'desktop-chat-muse13.png'));
  await page.evaluate(`document.getElementById('sheetClose').click()`);
  await sleep(350);

  const key = async (key, code, vk) => {
    await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk });
    await page.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
  };
  await key('c', 'KeyC', 67);
  await sleep(500);
  check('chat: keyboard C opens the handoff sheet', await page.evaluate(`document.getElementById('sheet').classList.contains('open') && document.getElementById('sheetTitle').textContent.includes('Muse 13')`));
  await key('Escape', 'Escape', 27);
  await sleep(350);
  await key('g', 'KeyG', 71);
  await sleep(450);
  check(
    'chat: keyboard G triggers the lightweight greeting, not a chat message',
    await page.evaluate(`document.getElementById('bubble').classList.contains('show') && !document.getElementById('sheet').classList.contains('open') && window.__MUSE__.muse.getState().greet === true`),
  );
  check('chat: offline flow has no console / runtime errors', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  page.close();
}

async function chatOnlineFlow() {
  if (!ONLINE_STUDIO_URL) {
    console.log('SKIP  chat online: set ONLINE_STUDIO_URL to run the roster/unlinked path');
    return;
  }
  const page = await openStudio({ width: 1440, height: 900, url: ONLINE_STUDIO_URL });
  await page.waitFor('window.__MUSE_READY__ === true', 30000);
  await page.clickSelector('#chatEntryBtn');
  await page.waitFor("document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus === 'unlinked'", 8000);
  await sleep(250);
  const chat1 = await page.evaluate(`({
    title: document.getElementById('sheetTitle').textContent,
    studio: document.querySelector('#chatContent [data-chat-studio]')?.dataset.chatStudio || '',
    status: document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus || '',
    text: document.getElementById('chatContent').textContent,
    inputs: document.querySelectorAll('#chatContent input, #chatContent textarea, #chatContent select').length
  })`);
  check(
    'chat: roster entry without a verified desktop UUID explains why it does not auto-open',
    chat1.title.includes('Muse 10') && chat1.studio === '10' && chat1.status === 'unlinked' && chat1.text.includes('桌面端账号尚未与本工作室绑定') && chat1.text.includes('TechCypress') && chat1.text.includes('不用于匹配账号') && chat1.text.includes('不会自动切换桌面账号') && chat1.inputs === 0,
    JSON.stringify({ title: chat1.title, studio: chat1.studio, status: chat1.status, inputs: chat1.inputs }),
  );
  await page.evaluate(`window.__MUSE__.actions.setStudio(13)`);
  await page.waitFor("document.querySelector('#chatContent [data-chat-studio]')?.dataset.chatStudio === '13'", 6000);
  await page.waitFor("document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus === 'unlinked'", 8000);
  await sleep(250);
  const chat13 = await page.evaluate(`({ title: document.getElementById('sheetTitle').textContent, text: document.getElementById('chatContent').textContent, inputs: document.querySelectorAll('#chatContent input, #chatContent textarea, #chatContent select').length })`);
  check(
    'chat: online target switch shows Muse 13 roster binding gap without carrying Muse 10 content',
    chat13.title.includes('Muse 13') && chat13.text.includes('TechCypress2') && !chat13.text.includes('Muse 10') && !chat13.text.includes('「TechCypress」') && chat13.inputs === 0,
    JSON.stringify({ title: chat13.title, inputs: chat13.inputs }),
  );
  await page.screenshot(path.join(SHOTS, 'desktop-chat-unlinked.png'));
  check('chat: online flow has no console / runtime errors', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  page.close();
}

async function chatErrorFlow() {
  const page = await openStudio({
    width: 1200,
    height: 800,
    url: STUDIO_URL,
    beforeNavigate: async (cdp) => {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
        source: `(() => {
          const real = window.fetch.bind(window);
          let failed = false;
          window.fetch = (input, init) => {
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            if (!failed && url.includes('/api/campus/overview')) {
              failed = true;
              return Promise.resolve(new Response(JSON.stringify({ error: 'test_upstream_error', message: '测试用上游错误' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
            }
            return real(input, init);
          };
        })();`,
      });
    },
  });
  await page.waitFor('window.__MUSE_READY__ === true', 30000);
  await page.clickSelector('#chatEntryBtn');
  await page.waitFor("document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus === 'error'", 6000);
  await sleep(250);
  const failed = await page.evaluate(`({
    status: document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus || '',
    text: document.getElementById('chatContent').textContent,
    badge: document.getElementById('chatBadge').textContent,
    retry: !!document.querySelector('#chatContent [data-chat-retry]')
  })`);
  check(
    'chat: a server error is visible with a retry action',
    failed.status === 'error' && failed.text.includes('读取园区花名册失败') && failed.text.includes('测试用上游错误') && failed.badge === '读取失败' && failed.retry,
    JSON.stringify({ status: failed.status, badge: failed.badge }),
  );
  await page.screenshot(path.join(SHOTS, 'desktop-chat-error.png'));
  await page.clickSelector('#chatContent [data-chat-retry]');
  await page.waitFor("document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus === 'offline'", 6000);
  await sleep(200);
  const recovered = await page.evaluate(`({ status: document.querySelector('#chatContent [data-chat-status]')?.dataset.chatStatus || '', text: document.getElementById('chatContent').textContent })`);
  check('chat: retry after the error shows the honest offline continuation', recovered.status === 'offline' && recovered.text.includes('无法核对桌面端绑定'), JSON.stringify({ status: recovered.status }));
  check('chat: error flow has no console / runtime errors', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  page.close();
}

const t0 = Date.now();
try {
  await desktopFlow();
  await mobileFlow();
  await fallbackFlow();
  await stateFlow();
  await chatOfflineFlow();
  await chatOnlineFlow();
  await chatErrorFlow();
} catch (err) {
  failed++;
  console.error('E2E aborted:', err);
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (failed) process.exitCode = 1;
