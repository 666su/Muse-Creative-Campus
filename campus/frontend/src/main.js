/**
 * Muse 工作室 · 样板间 — entry point.
 * Wires the WebGL diorama, micro-Muse, custom controls, UI and simulation state.
 */
import * as THREE from '/vendor/office-three.js';
import { createRoom } from './room.js';
import { createMuse } from './muse.js';
import { createControls } from './controls.js';
import { clamp } from './three-extra.js';
import {
  buildOfficeChatState,
  buildOfficeIdentity,
  isOfficeEntryLocation,
  isValidOfficeKey,
  normalizeAccountBinding,
  normalizeOfficePayload,
  officeApiPath,
  officeKeyFromLocation,
  officeMemberPanelUrl,
  officeReturnHrefFromLocation,
  resolveOfficeAppearance,
} from './office-identity.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* --------------------------------------------------------------------------
   Static copy & small tables (everything is local / simulated)
   -------------------------------------------------------------------------- */

const STUDIOS = {
  10: {
    id: 10,
    name: 'Muse 10',
    label: 'Muse 10 · 灵感企划',
    museName: '小拾',
    shortRole: '小拾 · 灵感采集',
    role: '灵感采集员',
    greetings: [
      '嗨，我是小拾 ✦ 今天也一起把灵感慢慢收进抽屉里吧。',
      '你好呀，我是 Muse 10 的小拾。要不要看看我新布置的角落？',
      '被你发现啦。我是小拾，这里是我的样板工作室。',
      '小拾在呢～ 窗外光线正好，适合发一会儿呆。',
    ],
  },
  13: {
    id: 13,
    name: 'Muse 13',
    label: 'Muse 13 · 内容创作',
    museName: '小满',
    shortRole: '小满 · 内容创作',
    role: '内容创作员',
    greetings: [
      '嗨，我是小满 ✦ 今天想写点温柔又有点意思的东西。',
      '你好呀，我是 Muse 13 的小满。唱片机刚刚换了一张新唱片。',
      '小满报到～ 这间样板工作室，是我认真生活的小小基地。',
      '来啦？先坐，我给你留了靠窗的位置。',
    ],
  },
};

const STATE_LABEL = {
  work: '工作中',
  think: '思考中',
  wait: '等待中',
  idle: '空闲',
  sleep: '夜间休息',
  celebrate: '任务完成',
  listen: '听音乐',
};

const STATE_ORDER = ['work', 'think', 'wait', 'idle', 'sleep', 'celebrate'];

const WEATHER = {
  sunny: { label: '晴', temp: 21 },
  cloudy: { label: '多云', temp: 18 },
  rain: { label: '小雨', temp: 15 },
  snow: { label: '小雪', temp: -2 },
};

const WEATHER_ICONS = {
  sun: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.1"/><path d="M12 2.6v2.3M12 19.1v2.3M2.6 12h2.3M19.1 12h2.3M5.4 5.4l1.6 1.6M17 17l1.6 1.6M18.6 5.4 17 7M7 17l-1.6 1.6"/></svg>',
  cloud: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.2 18.5h9.6a4 4 0 0 0 .7-7.94 5.6 5.6 0 0 0-10.8-1.1A4.55 4.55 0 0 0 7.2 18.5Z"/></svg>',
  rain: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.2 15.3h9.6a4 4 0 0 0 .7-7.94A5.6 5.6 0 0 0 6.7 6.26 4.55 4.55 0 0 0 7.2 15.3Z"/><path d="M8.4 18.2l-.8 2M12.4 18.2l-.8 2M16.4 18.2l-.8 2"/></svg>',
  snow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.2 15h9.6a4 4 0 0 0 .7-7.94A5.6 5.6 0 0 0 6.7 5.96 4.55 4.55 0 0 0 7.2 15Z"/><path d="M8.2 18.2h.01M12.2 19.6h.01M16.2 18.2h.01M10.2 21.2h.01M14.2 21.2h.01"/></svg>',
  moon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.6 14.9A8.1 8.1 0 0 1 9.1 4.4a8.2 8.2 0 1 0 10.5 10.5Z"/><path d="M17.2 4.6v2.2M16.1 5.7h2.2"/></svg>',
  cloudMoon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.7 4.1a5 5 0 0 0-4.3 7.45A4.4 4.4 0 0 0 7.2 19h9.5a4 4 0 0 0 .8-7.9 5 5 0 0 0-1.8-7Z"/><path d="M18.8 3.3v1.8M17.9 4.2h1.8"/></svg>',
};

const HOVER_LABELS = {
  character: '和小 Muse 打个招呼',
  lamp: '落地灯 · 开关暖光',
  curtain: '窗帘 · 拉开 / 合上',
  desk: '书桌 · 去工作',
  sofa: '沙发 · 坐下看书',
  bed: '床 · 夜间休息',
  turntable: '唱片机 · 听音乐',
};

const ACTION_BUBBLES = {
  desk: '好，开工！今天也要认真写点喜欢的东西 ✦',
  sofa: '窝进沙发里，翻两页书～',
  bed: '晚安，好梦。',
  turntable: '这张唱片，很适合现在的光线。',
};

const LIGHT_LABEL = { auto: '自动', day: '白天', night: '夜晚', manual: '手动时刻' };

/* --------------------------------------------------------------------------
   App state
   -------------------------------------------------------------------------- */

const ui = {
  ready: false,
  phase: 'day',
  lightMode: 'auto',
  manualHour: 21,
  prevLightMode: null,
  weather: 'sunny',
  studio: 10,
  state: 'idle',
  workSeconds: 0,
  lastShownWork: -1,
  sheet: null,
  greetingIndex: 0,
  lastFocus: null,
};

let renderer = null;
let scene = null;
let camera = null;
let room = null;
let muse = null;
let controls = null;
let reducedMotion = false;
let motionMedia = null;
let elapsed = 0;
let lastFrame = performance.now();
const ndc = { x: 0, y: 0 };
const tmpVec = new THREE.Vector3();
const rayOrigin = new THREE.Vector3();
const rayDir = new THREE.Vector3();
const rayTmp = new THREE.Vector3();
let bubbleUntil = 0;
let toastTimer = 0;
let clockTimer = 0;
let hoverRaf = 0;
let lastPointer = { x: 0, y: 0 };
let pointerDownInfo = null;
let activeTouches = 0;
let multiTouch = false;
let currentPixelRatio = 1;
let perfAccum = 0;
let perfFrames = 0;
let officeEntry = false;
let activeOffice = null;
let activeOfficeIdentity = null;
let activeOfficeAppearance = null;
const officeCloudChat = { loading: false, result: null };

const dom = {};

function cacheDom() {
  const ids = [
    'app', 'stage', 'brandStudio', 'dateText', 'clockText', 'weatherIcon', 'weatherText',
    'currentStateLabel', 'workTimer', 'mobileStateLabel', 'mobileWorkTimer', 'statePills',
    'studioSeg', 'roleText', 'weatherSeg', 'lightSeg', 'bubble', 'hoverTag', 'toast',
    'sheet', 'sheetScrim', 'sheetBody', 'sheetClose', 'loading', 'fallback', 'fallbackText',
    'resetViewBtn', 'panoramaBtn', 'infoCard', 'mobileMoreBtn',
    'chatEntryBtn', 'chatEntryLabel', 'chatEntryShortLabel',
    'officeDoorplate', 'doorplateName', 'doorplateMeta', 'doorplateKey',
    'officeFailure', 'officeFailureTitle', 'officeFailureText', 'officeFailureRetry',
    'officeReturnBtn', 'officeJobLink', 'officeFailureReturn',
  ];
  for (const id of ids) dom[id] = document.getElementById(id);
}

/* --------------------------------------------------------------------------
   Small UI helpers
   -------------------------------------------------------------------------- */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(r)}` : `${pad2(m)}:${pad2(r)}`;
}

function formatHour(hour) {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  return `${pad2(h)}:00`;
}

function isNightHour(hour) {
  return hour < 6 || hour >= 19;
}

/* Backend integration helpers (campus backend is same-origin through the host). */
const WRITE_TOKEN_KEY = 'mccCampusWriteToken';
let sheetRequestId = 0;
let chatRequestId = 0;
let chatCopyText = '';
const chat = {
  studio: null,
  mode: 'sample',
  officeKey: null,
  status: 'idle', // idle | loading | unlinked | offline | error | unavailable
  roster: null,
  error: null,
};

function escHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function formatDateTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return `${sameYear ? '' : date.getFullYear() + '年'}${date.getMonth() + 1}月${date.getDate()}日 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  let data = null;
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const error = new Error(data?.message || data?.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data?.error;
    throw error;
  }
  return data;
}

function getWriteToken() {
  try { return sessionStorage.getItem(WRITE_TOKEN_KEY) || ''; } catch { return ''; }
}

function setWriteToken(value) {
  try {
    if (value) sessionStorage.setItem(WRITE_TOKEN_KEY, value);
    else sessionStorage.removeItem(WRITE_TOKEN_KEY);
  } catch {}
}

function effectiveHour() {
  if (ui.lightMode === 'manual') return ui.manualHour;
  if (ui.lightMode === 'day') return 12;
  if (ui.lightMode === 'night') return 22;
  return new Date().getHours();
}

function currentNight() {
  return isNightHour(effectiveHour());
}

function showToast(text, ms = 2400) {
  if (!dom.toast) return;
  dom.toast.textContent = text;
  dom.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.remove('show'), ms);
}

function updateWeatherUI() {
  const w = WEATHER[ui.weather] || WEATHER.sunny;
  let iconKey = 'sun';
  if (ui.weather === 'cloudy') iconKey = ui.phase === 'night' ? 'cloudMoon' : 'cloud';
  else if (ui.weather === 'rain') iconKey = 'rain';
  else if (ui.weather === 'snow') iconKey = 'snow';
  else iconKey = ui.phase === 'night' ? 'moon' : 'sun';
  if (dom.weatherIcon) dom.weatherIcon.innerHTML = WEATHER_ICONS[iconKey] || WEATHER_ICONS.sun;
  if (dom.weatherText) dom.weatherText.textContent = `${w.label} · ${w.temp}°C`;
  $$('[data-weather]', dom.weatherSeg).forEach((b) => b.classList.toggle('active', b.dataset.weather === ui.weather));
}

function updateLightUI() {
  $$('[data-light]', dom.lightSeg).forEach((b) => b.classList.toggle('active', b.dataset.light === ui.lightMode));
}

function updateStudioUI() {
  const s = currentIdentity();
  if (dom.brandStudio) dom.brandStudio.textContent = s.name;
  if (dom.roleText) dom.roleText.textContent = s.shortRole;
  if (activeOfficeIdentity) {
    if (dom.studioSeg) dom.studioSeg.hidden = true;
    dom.app.dataset.studio = activeOfficeIdentity.officeKey;
    dom.app.dataset.officeKey = activeOfficeIdentity.officeKey;
    dom.app.dataset.mode = 'office';
    updateOfficeDoorplate();
  } else {
    if (dom.studioSeg) dom.studioSeg.hidden = false;
    $$('[data-studio]', dom.studioSeg).forEach((b) => b.classList.toggle('active', Number(b.dataset.studio) === ui.studio));
    dom.app.dataset.studio = String(ui.studio);
    dom.app.dataset.mode = 'sample';
    delete dom.app.dataset.officeKey;
  }
  updateChatEntryUI();
}

function currentIdentity() {
  return activeOfficeIdentity || STUDIOS[ui.studio];
}

function currentTargetKey() {
  return activeOfficeIdentity ? activeOfficeIdentity.officeKey : ui.studio;
}

function updateOfficeDoorplate() {
  if (!activeOfficeIdentity || !dom.officeDoorplate) return;
  const plate = activeOfficeIdentity.doorplate;
  dom.officeDoorplate.hidden = false;
  if (dom.doorplateName) dom.doorplateName.textContent = plate.name;
  if (dom.doorplateMeta) dom.doorplateMeta.textContent = `${plate.title} · ${plate.affiliation}`;
  if (dom.doorplateKey) dom.doorplateKey.textContent = plate.officeKey;
}

function updateChatEntryUI() {
  const s = currentIdentity();
  const label = `与 ${s.name} 对话`;
  if (dom.chatEntryLabel) dom.chatEntryLabel.textContent = label;
  if (dom.chatEntryShortLabel) dom.chatEntryShortLabel.textContent = '对话';
  if (dom.chatEntryBtn) {
    const canChat = !!activeOfficeIdentity || ui.ready;
    dom.chatEntryBtn.disabled = !canChat;
    dom.chatEntryBtn.setAttribute('aria-disabled', canChat ? 'false' : 'true');
    dom.chatEntryBtn.classList.toggle('is-loading', !canChat);
    dom.chatEntryBtn.title = canChat
      ? `${label}（云端 Muse 对话页 / 成员面板；快捷键 C）`
      : officeEntry
        ? '正在核对成员办公室，请稍候…'
        : '正在加载 3D 工作室，请稍候…';
    dom.chatEntryBtn.setAttribute('aria-label', canChat ? `${label}（云端 Muse 对话页）` : dom.chatEntryBtn.title);
    dom.chatEntryBtn.classList.toggle('active', ui.sheet === 'chat');
  }
}

function updateOfficeReturnLinks(office = activeOffice) {
  if (!officeEntry) return;
  const resolved = officeReturnHrefFromLocation(window.location, office);
  if (dom.officeReturnBtn) {
    dom.officeReturnBtn.href = resolved.href;
    dom.officeReturnBtn.dataset.returnSource = resolved.source;
    dom.officeReturnBtn.title = resolved.source === 'return'
      ? '返回园区（恢复来源分区与成员）'
      : '返回园区（有效园区入口）';
  }
  if (dom.officeFailureReturn) dom.officeFailureReturn.href = resolved.href;
  if (dom.officeJobLink) {
    dom.officeJobLink.href = office ? officeMemberPanelUrl(office, 'job') : resolved.href;
  }
}

function electronDesktop() {
  try {
    const api = window.campusDesktop;
    if (api && api.isDesktop === true) return api;
  } catch { /* ignore */ }
  return null;
}

function updateStateUI(state) {
  const key = state || ui.state;
  const label = STATE_LABEL[key] || '空闲';
  if (dom.currentStateLabel) dom.currentStateLabel.textContent = label;
  if (dom.mobileStateLabel) dom.mobileStateLabel.textContent = label;
  const activeKey = key === 'listen' ? 'idle' : key;
  $$('[data-state]', dom.statePills).forEach((b) => b.classList.toggle('active', b.dataset.state === activeKey));
  dom.app.dataset.state = key;
  document.documentElement.dataset.museState = key;
}

function updateWorkTimerUI() {
  const txt = formatDuration(ui.workSeconds);
  if (dom.workTimer) dom.workTimer.textContent = txt;
  if (dom.mobileWorkTimer) dom.mobileWorkTimer.textContent = txt;
  ui.lastShownWork = Math.floor(ui.workSeconds);
}

function updateClock(force = false) {
  const now = new Date();
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  if (dom.dateText) dom.dateText.textContent = `${now.getMonth() + 1}月${now.getDate()}日 ${weekdays[now.getDay()]}`;
  if (dom.clockText) dom.clockText.textContent = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
  if (ui.lightMode === 'auto' && ui.ready) {
    const night = isNightHour(now.getHours());
    if ((night ? 'night' : 'day') !== ui.phase) applyPhase(night, { source: 'auto' });
  }
  if (force) updateWorkTimerUI();
  // Some browsers / embedded webviews do not dispatch a change event when the
  // OS reduced-motion preference changes, so reconcile it once a second.
  if (motionMedia && motionMedia.matches !== reducedMotion) applyReducedMotion(motionMedia.matches);
}

function applyReducedMotion(value) {
  reducedMotion = !!value;
  document.documentElement.dataset.reducedMotion = reducedMotion ? '1' : '0';
  if (room) room.setReducedMotion(reducedMotion);
  if (muse) muse.setReducedMotion(reducedMotion);
}

/* --------------------------------------------------------------------------
   Lighting / weather / studio
   -------------------------------------------------------------------------- */

function applyPhase(night, opts = {}) {
  ui.phase = night ? 'night' : 'day';
  dom.app.dataset.phase = ui.phase;
  if (room) room.setPhase(night, { lampOn: night });
  updateWeatherUI();
  updateLightUI();
  if (ui.sheet === 'debug') syncDebugSheet();
}

function setLightMode(mode, opts = {}) {
  const { silent = false, toast = true } = opts;
  if (!['auto', 'day', 'night', 'manual'].includes(mode)) return;
  if (mode === 'manual' && opts.hour !== undefined) ui.manualHour = clamp(Math.round(opts.hour), 0, 23);
  ui.lightMode = mode;
  const night = mode === 'manual' ? isNightHour(ui.manualHour) : mode === 'auto' ? isNightHour(new Date().getHours()) : mode === 'night';
  applyPhase(night);
  if (!silent && toast) {
    const label = mode === 'manual' ? `手动时刻 ${formatHour(ui.manualHour)} · ${night ? '夜晚' : '白天'}` : LIGHT_LABEL[mode];
    showToast(`模拟光照：${label}`);
  }
  if (ui.sheet === 'debug') syncDebugSheet();
}

function setManualHour(hour) {
  ui.manualHour = clamp(Math.round(hour), 0, 23);
  ui.lightMode = 'manual';
  const night = isNightHour(ui.manualHour);
  applyPhase(night);
  updateLightUI();
  if (ui.sheet === 'debug') syncDebugSheet();
}

function setWeather(weather, opts = {}) {
  if (!WEATHER[weather]) return;
  const { silent = false, toast = true } = opts;
  ui.weather = weather;
  if (room) room.setWeather(weather);
  updateWeatherUI();
  if (!silent && toast) showToast(`模拟天气：${WEATHER[weather].label} · ${WEATHER[weather].temp}°C`);
  if (ui.sheet === 'debug') syncDebugSheet();
}

function setStudio(id) {
  if (activeOfficeIdentity) return;
  const sid = Number(id);
  if (!STUDIOS[sid] || ui.studio === sid) return;
  ui.studio = sid;
  const s = STUDIOS[sid];
  updateStudioUI();
  if (room) room.setStudio(s.name);
  if (muse) muse.setAccent(sid);
  showToast(`已切换工作室：${s.name} · ${s.museName}（${s.role}）`);
  if (ui.ready && muse) {
    const ms = muse.getState();
    if (ms.target !== 'sleep' && ms.phase !== 'bedClimb' && ms.phase !== 'bedExit') {
      ui.greetingIndex = (ui.greetingIndex + 1) % s.greetings.length;
      showBubble(s.greetings[ui.greetingIndex], 3000);
      muse.triggerGreet();
    }
  }
  if (ui.sheet === 'chat') {
    // Re-open the handoff sheet for the new studio. The request id is bumped
    // so any in-flight response for the previous studio is ignored.
    openSheet('chat');
  }
  if (ui.sheet === 'debug' || ui.sheet === 'more') syncDebugSheet();
}

/* --------------------------------------------------------------------------
   State + interactions
   -------------------------------------------------------------------------- */

function onMuseStateChange(target) {
  ui.state = target;
  updateStateUI(target);
  if (ui.sheet === 'debug') syncDebugSheet();
}

function setUiState(nextState, opts = {}) {
  if (!STATE_LABEL[nextState] || !muse) return;
  const prev = ui.state;
  if (nextState === 'sleep' && prev !== 'sleep') {
    if (ui.lightMode !== 'night') {
      ui.prevLightMode = ui.lightMode;
      setLightMode('night', { silent: true, toast: false });
    }
  } else if (prev === 'sleep' && nextState !== 'sleep') {
    if (ui.lightMode === 'night' && ui.prevLightMode) {
      const restore = ui.prevLightMode;
      ui.prevLightMode = null;
      setLightMode(restore, { silent: true, toast: false });
    } else {
      ui.prevLightMode = null;
    }
  }
  ui.state = nextState;
  updateStateUI(nextState);
  muse.setState(nextState);
  if (opts.toast) showToast(opts.toast);
  if (opts.bubble) showBubble(opts.bubble, 2800);
  if (ui.sheet === 'debug') syncDebugSheet();
}

function showBubble(text, ms = 3200) {
  if (!dom.bubble) return;
  dom.bubble.textContent = text;
  dom.bubble.classList.add('show');
  bubbleUntil = performance.now() + ms;
  positionBubble();
}

function positionBubble() {
  if (!dom.bubble || !muse || !camera) return;
  if (!dom.bubble.classList.contains('show')) return;
  if (performance.now() > bubbleUntil) {
    dom.bubble.classList.remove('show');
    return;
  }
  const w = window.innerWidth;
  const h = window.innerHeight;
  const p = muse.getHeadWorldPosition(tmpVec);
  p.y += 0.38;
  p.project(camera);
  const x = (p.x * 0.5 + 0.5) * w;
  const y = (-p.y * 0.5 + 0.5) * h;
  const pad = w <= 720 ? 104 : 132;
  const cx = clamp(x, pad, w - pad);
  const cy = clamp(y, 86, h - 240);
  dom.bubble.style.left = `${cx.toFixed(1)}px`;
  dom.bubble.style.top = `${cy.toFixed(1)}px`;
}

function triggerGreeting() {
  if (!muse) return;
  const s = currentIdentity();
  const ms = muse.getState();
  const sleeping = ms.target === 'sleep' && (ms.phase === 'idle' || ms.phase === 'bedClimb' || ms.phase === 'bedExit');
  if (sleeping) {
    showBubble('Zzz… 让我再睡五分钟，好吗？', 2800);
    return;
  }
  const ok = muse.triggerGreet();
  if (!ok) {
    showBubble('Zzz… 让我再睡五分钟，好吗？', 2800);
    return;
  }
  ui.greetingIndex = (ui.greetingIndex + 1) % s.greetings.length;
  showBubble(s.greetings[ui.greetingIndex], 3300);
}

function interact(kind) {
  if (!ui.ready) return;
  if (kind === 'character') {
    triggerGreeting();
    return;
  }
  if (kind === 'lamp') {
    const on = room.toggleLamp();
    showToast(on ? '落地灯 · 暖光已打开' : '落地灯 · 暖光已关闭');
    if (ui.sheet === 'debug') syncDebugSheet();
    return;
  }
  if (kind === 'curtain') {
    const open = room.toggleCurtain();
    showToast(open ? '窗帘 · 正在拉开' : '窗帘 · 正在合上');
    if (ui.sheet === 'debug') syncDebugSheet();
    return;
  }
  if (kind === 'desk') {
    setUiState('work', { toast: '模拟状态：工作中 · Muse 走到书桌前', bubble: ACTION_BUBBLES.desk });
    return;
  }
  if (kind === 'sofa') {
    setUiState('idle', { toast: '模拟状态：空闲 · Muse 去沙发看书', bubble: ACTION_BUBBLES.sofa });
    return;
  }
  if (kind === 'bed') {
    setUiState('sleep', { toast: '模拟状态：夜间休息 · Muse 钻进被窝', bubble: ACTION_BUBBLES.bed });
    return;
  }
  if (kind === 'turntable') {
    setUiState('listen', { toast: '模拟状态：听音乐 · 唱片机开始旋转', bubble: ACTION_BUBBLES.turntable });
  }
}

/* --------------------------------------------------------------------------
   Raycasting + hover
   -------------------------------------------------------------------------- */

/* Ray helpers — the offline Three bundle has no Raycaster export, so we test
   a small set of hand-tuned world-space hit volumes (AABB / OBB / spheres). */

function raySphere(o, d, cx, cy, cz, r) {
  rayTmp.set(o.x - cx, o.y - cy, o.z - cz);
  const b = rayTmp.dot(d);
  const c = rayTmp.dot(rayTmp) - r * r;
  const h = b * b - c;
  if (h < 0) return Infinity;
  const s = Math.sqrt(h);
  const t1 = -b - s;
  if (t1 >= 0) return t1;
  const t2 = -b + s;
  return t2 >= 0 ? t2 : Infinity;
}

function rayAABB(o, d, x0, x1, y0, y1, z0, z1) {
  let tmin = 0;
  let tmax = Infinity;
  const axes = [
    [o.x, d.x, x0, x1],
    [o.y, d.y, y0, y1],
    [o.z, d.z, z0, z1],
  ];
  for (const [oo, dd, lo, hi] of axes) {
    if (Math.abs(dd) < 1e-8) {
      if (oo < lo || oo > hi) return Infinity;
    } else {
      let t1 = (lo - oo) / dd;
      let t2 = (hi - oo) / dd;
      if (t1 > t2) {
        const tt = t1;
        t1 = t2;
        t2 = tt;
      }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return Infinity;
    }
  }
  return tmax >= 0 ? tmin : Infinity;
}

function rayOBB(o, d, cx, cy, cz, hx, hy, hz, rotY) {
  const cos = Math.cos(rotY);
  const sin = Math.sin(rotY);
  const ox = o.x - cx;
  const oz = o.z - cz;
  const lo = { x: ox * cos - oz * sin, y: o.y - cy, z: ox * sin + oz * cos };
  const ld = { x: d.x * cos - d.z * sin, y: d.y, z: d.x * sin + d.z * cos };
  return rayAABB(lo, ld, -hx, hx, -hy, hy, -hz, hz);
}

function pickAt(clientX, clientY) {
  if (!camera || !muse || !room) return null;
  const rect = dom.stage.getBoundingClientRect();
  ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  camera.updateMatrixWorld();
  rayOrigin.copy(camera.position);
  rayDir.set(ndc.x, ndc.y, 0.5).unproject(camera).sub(rayOrigin).normalize();
  const o = rayOrigin;
  const d = rayDir;

  // 1) The Muse always wins when the pointer is on her silhouette.
  const headW = muse.getHeadWorldPosition(new THREE.Vector3());
  const bodyW = new THREE.Vector3(0, 0.72, 0);
  muse.root.localToWorld(bodyW);
  const legsW = new THREE.Vector3(0, 0.28, 0);
  muse.root.localToWorld(legsW);
  const charT = Math.min(
    raySphere(o, d, headW.x, headW.y, headW.z, 0.5),
    raySphere(o, d, bodyW.x, bodyW.y, bodyW.z, 0.46),
    raySphere(o, d, legsW.x, legsW.y, legsW.z, 0.34),
  );
  if (charT !== Infinity) return { type: 'character', distance: charT };

  // 2) Room hit volumes.
  let best = null;
  const consider = (type, t) => {
    if (t !== Infinity && (!best || t < best.distance)) best = { type, distance: t };
  };
  // curtains (follow their animated x + scale)
  for (const name of ['curtain-left', 'curtain-right']) {
    const c = room.root.getObjectByName(name);
    if (!c) continue;
    const halfW = 0.93 * c.scale.x + 0.06;
    consider('curtain', rayAABB(o, d, c.position.x - halfW, c.position.x + halfW, 0.16, 4.62, -3.9, -3.48));
  }
  // floor lamp
  consider('lamp', rayAABB(o, d, -4.9, -3.95, 0.02, 2.55, -0.34, 0.62));
  // sofa
  consider('sofa', rayAABB(o, d, -4.98, -3.55, 0.04, 1.32, 0.24, 3.76));
  // bed (low enough that a sleeping Muse's head is not swallowed)
  consider('bed', rayAABB(o, d, -4.58, -2.2, 0.06, 1.08, -3.82, -0.84));
  // desk + monitor + chair
  consider('desk', rayAABB(o, d, 1.4, 3.72, 0.9, 2.32, -3.68, -2.42));
  consider('desk', rayAABB(o, d, 1.52, 2.62, 0.05, 1.1, -2.42, -1.48));
  // record cabinet + pouf
  consider('turntable', rayOBB(o, d, 4.0, 0.95, 2.55, 1.08, 0.95, 0.68, -0.6));
  consider('turntable', rayAABB(o, d, 2.28, 3.32, 0.02, 0.44, 2.43, 3.47));
  return best;
}

function hideHover() {
  if (dom.stage) dom.stage.classList.remove('is-hovering');
  if (dom.hoverTag) dom.hoverTag.classList.remove('show');
}

function updateHover(x, y) {
  if (!ui.ready || !controls || controls.state.dragging) {
    hideHover();
    return;
  }
  const hit = pickAt(x, y);
  if (!hit) {
    hideHover();
    return;
  }
  dom.stage.classList.add('is-hovering');
  dom.hoverTag.textContent = HOVER_LABELS[hit.type] || '';
  dom.hoverTag.style.left = `${x}px`;
  dom.hoverTag.style.top = `${y}px`;
  dom.hoverTag.classList.add('show');
}

function handleCanvasClick(x, y) {
  if (!ui.ready) return;
  const hit = pickAt(x, y);
  hideHover();
  if (hit) interact(hit.type);
}

/* --------------------------------------------------------------------------
   Sheets
   -------------------------------------------------------------------------- */

function renderHallSheet() {
  return `
    <div class="sheet-eyebrow"><span>内容大厅</span><span class="badge-live" id="hallBadge">读取中</span></div>
    <h2 id="sheetTitle">内容大厅</h2>
    <div id="hallContent" class="hall-content"><p class="lead">正在读取内容大厅…</p></div>
  `;
}

function renderAccountSheet() {
  return `
    <div class="sheet-eyebrow"><span>账号借用站</span><span class="badge-live" id="accountBadge">读取中</span></div>
    <h2 id="sheetTitle">账号借用站</h2>
    <div id="accountContent" class="hall-content"><p class="lead">正在读取账号借用站状态…</p></div>
  `;
}

function hallUnavailable(error) {
  return `
    <div class="placeholder-card">
      <h3>内容服务尚未连接</h3>
      <p>当前页面没有连接到园区内容后端（<code>/api/campus</code>），所以内容大厅暂时处于“集成待接入”状态；不会展示任何虚构内容。</p>
      <p class="fine">${escHtml(error?.message || '内容服务不可用')}</p>
    </div>
    <ul class="feature-list">
      <li><strong>已实现：</strong>3D 样板工作室、角色模拟状态与本地交互。</li>
      <li><strong>待接入：</strong>真实内容列表、上传与审核、素材库与发布记录。</li>
      <li><strong>说明：</strong>本页不会伪造任何后端内容或账号信息。</li>
    </ul>
    <div class="sheet-actions">
      <button class="btn-primary" type="button" data-action="close">回到工作室</button>
      <button class="btn-soft" type="button" data-hall-refresh>重试连接</button>
    </div>
  `;
}

function hallPostHtml(post) {
  const comments = (post.comments || [])
    .map((comment) => `<div class="hall-comment"><strong>${escHtml(comment.authorName)}</strong><span>${escHtml(comment.body)}</span></div>`)
    .join('');
  const link = post.link && /^https?:\/\//i.test(post.link)
    ? `<a class="hall-link" href="${escHtml(post.link)}" target="_blank" rel="noopener noreferrer">${escHtml(post.link)}</a>`
    : '';
  return `
    <article class="hall-post" data-post-id="${escHtml(post.id)}">
      <header class="hall-post-head">
        <strong>${escHtml(post.authorName || '匿名')}</strong>
        <time>${escHtml(formatDateTime(post.createdAt))}</time>
      </header>
      <h3>${escHtml(post.title)}</h3>
      <p class="hall-post-body">${escHtml(post.body)}</p>
      ${link}
      <div class="hall-post-actions">
        <button type="button" class="hall-like" data-hall-like="${escHtml(post.id)}">♥ ${Number(post.likeCount) || 0}</button>
        <span>${Number(post.commentCount) || 0} 条评论</span>
      </div>
      ${comments ? `<div class="hall-comments">${comments}</div>` : ''}
      <form class="hall-comment-form" data-post-id="${escHtml(post.id)}">
        <input name="body" maxlength="1000" placeholder="写一条评论…" aria-label="评论内容" required />
        <button type="submit" class="btn-soft">评论</button>
      </form>
    </article>
  `;
}

function hallContentHtml(data) {
  const posts = Array.isArray(data.posts) ? data.posts : [];
  const total = Number(data.total) || posts.length;
  return `
    <p class="lead">园区内容大厅 · 当前共 ${total} 条内容。内容保存在本机园区后端（SQLite），按时间倒序展示；页面只渲染文本，不执行内容里的 HTML。</p>
    <div class="hall-toolbar">
      <span class="badge-live">实时数据</span>
      <button class="btn-soft" type="button" data-hall-refresh>刷新</button>
    </div>
    <label class="hall-token-field">写入令牌
      <input id="hall-write-token" type="password" autocomplete="off" spellcheck="false" placeholder="管理员或 Muse 写入令牌（只保存在当前标签页，不写入仓库/日志）" />
    </label>
    <p class="fine">没有令牌也能阅读；发布、评论、点赞需要管理员令牌或对应 Muse 的令牌。令牌只保存在当前标签页的 sessionStorage。</p>
    <p id="hall-status" class="hall-status" role="status" aria-live="polite"></p>
    <form id="hall-post-form" class="hall-form">
      <h3>发布内容</h3>
      <input name="title" maxlength="120" placeholder="标题（必填）" aria-label="标题" required />
      <textarea name="body" maxlength="5000" rows="3" placeholder="正文（必填，最多 5000 字）" aria-label="正文" required></textarea>
      <input name="link" type="url" maxlength="2048" placeholder="链接（可选，http/https）" aria-label="链接" />
      <div class="hall-form-actions"><button class="btn-primary" type="submit">发布到内容大厅</button></div>
    </form>
    <div class="hall-posts">
      ${posts.map(hallPostHtml).join('') || '<div class="placeholder-card"><h3>还没有内容</h3><p>发布第一条内容，让园区里的 Muse 和团队一起交流吧。</p></div>'}
    </div>
  `;
}

function accountUnavailable(error) {
  return `
    <p class="lead">真实的账号借用、登录态与权限流程需要园区账号站服务。当前未连接到账号站，这里不会请求、保存或展示任何真实账号、密码、令牌或验证码，也不会模拟一个看似可用的借用流程。</p>
    <div class="placeholder-card">
      <h3>账号借用站尚未接入</h3>
      <p>当前这里只是一个说明入口，不包含任何真实账号、密码、令牌或可操作的登录按钮。</p>
      <p class="fine">${escHtml(error?.message || '账号站服务不可用')}</p>
    </div>
    <ul class="feature-list">
      <li><strong>待接入：</strong>真实账号列表、借用申请、权限范围与使用审计。</li>
      <li><strong>安全边界：</strong>本样板间不收集账号、密码或验证码。</li>
    </ul>
    <div class="sheet-actions">
      <a class="btn-soft" href="/campus-account-station.html">打开独立共享账号站</a>
    </div>
    <div class="sheet-actions">
      <button class="btn-primary" type="button" data-action="close">回到工作室</button>
      <button class="btn-soft" type="button" data-account-refresh>重试连接</button>
    </div>
  `;
}

const STATION_STATE_LABEL = {
  free: '空闲', in_use: '使用中', queued: '排队中', waiting: '等待校验', blocked: '已阻断',
  offline: '离线', unconfigured: '待配置', disabled: '已停用',
};

function accountContentHtml(overview) {
  const station = overview?.station || { available: false };
  if (!station.available) return accountUnavailable(new Error('账号站服务未启动或未配置'));
  const services = station.services && typeof station.services === 'object' ? station.services : {};
  const serviceNames = Object.keys(services);
  const cards = serviceNames.map((service) => {
    const info = services[service] || {};
    const stations = Array.isArray(info.stations) ? info.stations : [];
    const rows = stations.map((item) => `
      <li class="station-row"><span>${escHtml(item.label || item.id || '号机')}</span><em class="station-state station-${escHtml(item.state || 'unknown')}">${escHtml(STATION_STATE_LABEL[item.state] || item.state || '未知')}</em></li>
    `).join('');
    return `
      <section class="station-service">
        <h3>${escHtml(service)} <small>排队 ${Number(info.queueLength) || 0} 人</small></h3>
        ${rows ? `<ul class="station-list">${rows}</ul>` : '<p class="fine">暂无已配置号机（等待管理员录入固定出口 IP 的静态代理和账号）。</p>'}
      </section>
    `;
  }).join('');
  return `
    <p class="lead">共享账号站用于 Google 等公共账号，和「账号管理」里的个人 Muse 账号分开；一个账号对应一个号机和一个固定出口 IP，同一账号同一时间只能一个 Muse 使用，其余按顺序排队。这里只显示占用/排队状态，绝不显示账号、密码、令牌或代理凭据。</p>
    <div class="hall-toolbar">
      <span class="badge-live">账号站已连接</span>
      <button class="btn-soft" type="button" data-account-refresh>刷新状态</button>
      <a class="btn-soft" href="/campus-account-station.html">打开独立共享账号站</a>
    </div>
    ${serviceNames.length ? `<div class="station-services">${cards}</div>` : '<div class="placeholder-card"><h3>还没有配置号机</h3><p>账号站服务已经连通，但尚未配置 Google / Microsoft / GitHub 共享账号号机。管理员录入固定静态出口 IP 和账号后，这里会显示空闲、使用中和排队状态。</p></div>'}
    <ul class="feature-list">
      <li><strong>固定 IP 约束：</strong>出口 IP 不匹配或校验过期时，号机自动下线，不会自动切换到其他 IP。</li>
      <li><strong>凭据边界：</strong>真实凭据由独立账号站加密保管，不进入 3D 页面、聊天或日志。</li>
    </ul>
    <div class="sheet-actions">
      <button class="btn-primary" type="button" data-action="close">回到工作室</button>
    </div>
  `;
}

/* --------------------------------------------------------------------------
   One-to-one Muse chat handoff (desktop owns the real conversation)
   -------------------------------------------------------------------------- */

function chatLoadingHtml() {
  return `
    <div class="chat-status-card is-loading" role="status">
      <strong>正在核对桌面端绑定…</strong>
      <p>读取园区花名册中当前工作室的标识与绑定状态，不会读取账号凭据或桌面指令。</p>
    </div>
  `;
}

function chatStepsHtml(s, { officeKey = null, hasDesktop = false } = {}) {
  const steps = [
    ...(officeKey ? [`当前对话目标固定为「${s.name}」（${officeKey}）；不要切换到 Muse 10/13 样板账号。`] : []),
    hasDesktop
      ? '当前在 Muse Creative Campus 桌面端（Electron）内：点击「打开云端 Muse 对话页」会按该成员绑定的 providerId + accountUuid 打开/聚焦它自己的 muse.ai 账号窗口。'
      : '当前是普通浏览器：不能直接唤起桌面端账号窗口；可一键回到同一成员的园区成员面板继续，或在桌面端 Muse Creative Campus 中打开本页。',
    '对话发生在该成员绑定账号自己的 muse.ai 云端页面（沿用独立账号窗口与登录态）；本页不会自动登录、不按显示名猜账号，也不会代发消息。',
    '如果本机桌面端还没有该 Muse 账号：请在桌面端「账号管理」新增并登录；登录态由该账号独立的 Chromium 分区保存。',
    '本页的招呼气泡与动画只是本地模拟，不是真实聊天；本页不会提交任何页面内文字，也不把它当作云端对话。',
  ];
  return `
    <section class="chat-steps" aria-label="继续与该成员对话的步骤">
      <h3>继续与 ${escHtml(s.name)} 对话</h3>
      <ol>${steps.map((step) => `<li>${escHtml(step)}</li>`).join('')}</ol>
    </section>
  `;
}

function chatMetaHtml(s, studioId) {
  if (activeOfficeIdentity) {
    const office = activeOffice;
    return `
      <dl class="chat-meta">
        <div><dt>当前成员</dt><dd>${escHtml(office.displayName)}</dd></div>
        <div><dt>成员标题</dt><dd>${escHtml(activeOfficeIdentity.role)} · ${escHtml(activeOfficeIdentity.affiliation)}</dd></div>
        <div><dt>办公室标识</dt><dd><code>${escHtml(office.officeKey)}</code></dd></div>
        <div><dt>组织账号 / 云端对话</dt><dd>${office.accountLinked ? '已登记组织账号，桌面端登录与绑定需在受控打开时核对' : '尚未登记组织账号，无法打开绑定会话'} <span class="chat-meta-note">仅按稳定 officeKey 定位，不按显示名猜账号；已登记组织账号不等于桌面可发信</span></dd></div>
        <div><dt>提供者</dt><dd>${escHtml(office.providerId)}</dd></div>
      </dl>
    `;
  }
  const roster = chat.roster;
  const alias = roster?.alias || '未设置';
  return `
    <dl class="chat-meta">
      <div><dt>当前工作室</dt><dd>${escHtml(s.name)} · ${escHtml(s.museName)}（${escHtml(s.role)}）</dd></div>
      <div><dt>工作室标识</dt><dd><code>${escHtml(studioId)}</code></dd></div>
      <div><dt>花名册别名</dt><dd>${escHtml(alias)} <span class="chat-meta-note">仅展示，不用于匹配账号</span></dd></div>
      <div><dt>桌面端绑定</dt><dd>${roster ? '未验证（缺少经过确认的账号 UUID 绑定）' : '未读取到'}</dd></div>
    </dl>
  `;
}

function officeChatResultHtml() {
  if (officeCloudChat.loading) {
    return '<div class="chat-status-card is-loading" role="status" data-office-chat-result="loading"><strong>正在核对桌面端账号绑定…</strong><p>只按稳定 officeKey 读取 owner 受控的 providerId + accountUuid；页面不会显示、记录或把账号 UUID 写进地址。</p></div>';
  }
  const result = officeCloudChat.result;
  if (!result) return '';
  const cls = result.tone === 'success' ? 'is-success' : result.tone === 'error' ? 'is-error' : 'is-unlinked';
  return `<div class="chat-status-card ${cls}" role="status" data-office-chat-result="${escHtml(result.tone || '')}"><strong>${escHtml(result.title || '')}</strong><p>${escHtml(result.message || '')}</p></div>`;
}

function officeChatActionsHtml(office) {
  const desktop = electronDesktop();
  const panelLinks = `<a class="btn-soft chat-panel-link" href="${escHtml(officeMemberPanelUrl(office, 'chat'))}" data-office-panel-link="chat">回到同一成员对话页签</a><a class="btn-soft chat-panel-link" href="${escHtml(officeMemberPanelUrl(office, 'job'))}" data-office-panel-link="job">去同一成员派活页签</a>`;
  if (!desktop || typeof desktop.openCloudChat !== 'function') {
    return `<div class="chat-action-card">
      <strong>普通浏览器</strong>
      <p>当前是普通浏览器：无法直接唤起桌面端 Muse 账号窗口。请在 Muse Creative Campus 桌面端（Electron）中打开本页面，或先回到园区成员面板继续。</p>
      <div class="chat-action-links">${panelLinks}</div>
    </div>`;
  }
  if (!office || office.providerId !== 'muse') {
    return `<div class="chat-status-card is-unlinked">
      <strong>该成员的提供者不是 Muse</strong>
      <p>当前只支持打开 Muse 账号的云端对话页。</p>
      <div class="chat-action-links">${panelLinks}</div>
    </div>`;
  }
  if (office.accountLinked !== true) {
    return `<div class="chat-status-card is-unlinked">
      <strong>尚未登记组织账号，桌面会话未绑定</strong>
      <p>该成员尚未登记组织账号（accountLinked=false），无法打开绑定的 Muse 云端会话；请先在组织页绑定账号，或回到成员面板查看详情。</p>
      <div class="chat-action-links">${panelLinks}</div>
    </div>`;
  }
  return `<div class="chat-action-card">
    <strong>打开该成员绑定账号的云端对话页</strong>
    <p>点击后在桌面端打开/聚焦该成员绑定的 Muse 账号自己的 muse.ai 窗口（沿用独立账号窗口与登录态）；不自动登录、不按显示名猜账号、不代发消息，也不把本页文字当作云端对话提交。</p>
    <div class="chat-action-links">
      <button class="btn-primary" type="button" data-office-cloud-chat ${officeCloudChat.loading ? 'disabled' : ''}>${officeCloudChat.loading ? '正在核对账号绑定…' : '打开云端 Muse 对话页'}</button>
    </div>
    <div class="chat-action-links">${panelLinks}</div>
  </div>`;
}

function chatContentHtml() {
  const s = currentIdentity();
  const officeMode = !!activeOfficeIdentity;
  const targetKey = currentTargetKey();
  const studioId = officeMode ? activeOfficeIdentity.officeKey : `muse-${ui.studio}`;
  const status = chat.status;
  const officeHandoff = officeMode ? officeChatActionsHtml(activeOffice) : '';
  let card = '';
  let statusLabel = '正在核对';

  if (status === 'loading') {
    return chatLoadingHtml();
  }
  if (status === 'offline') {
    statusLabel = '未连接到园区服务，无法核对绑定';
    card = `
      <div class="chat-status-card is-offline" role="status">
        <strong>无法核对桌面端绑定</strong>
        <p>当前页面没有连接到园区服务（<code>/api/campus/overview</code>），可能是独立浏览器预览或园区 Host 未启动。</p>
        <p class="fine">${escHtml(chat.error?.message || '园区服务不可用')}</p>
      </div>
    `;
  } else if (status === 'error') {
    statusLabel = '读取园区花名册失败';
    card = `
      <div class="chat-status-card is-error" role="alert">
        <strong>读取园区花名册失败</strong>
        <p>园区服务返回了错误或无法识别的数据，暂时不能核对这间工作室。可以重试，或直接按下方步骤在桌面端继续。</p>
        <p class="fine">${escHtml(chat.error?.message || '未知错误')}</p>
      </div>
    `;
  } else if (status === 'unavailable') {
    statusLabel = '园区花名册中没有启用的当前工作室';
    card = `
      <div class="chat-status-card is-offline" role="status">
        <strong>花名册中没有找到这间工作室</strong>
        <p>园区花名册里没有启用的 ${escHtml(s.name)}（<code>${escHtml(studioId)}</code>）；可能尚未创建、已停用或标识已变更。</p>
      </div>
    `;
  } else if (status === 'unlinked') {
    if (officeMode) {
      const officeChat = buildOfficeChatState(activeOffice);
      const desktop = electronDesktop();
      statusLabel = desktop
        ? (officeChat.accountLinked ? '受控桌面端会话入口' : '尚未登记组织账号，桌面会话未绑定')
        : '普通浏览器 · 需回到桌面端';
      card = `
        <div class="chat-status-card is-unlinked" role="status" data-office-chat-unlinked="true">
          <strong>${escHtml(statusLabel)}</strong>
          <p>${escHtml(officeChat.reason)}</p>
          <p class="fine">${escHtml(officeChat.continuation)}</p>
        </div>
      `;
    } else {
      statusLabel = '桌面端账号尚未与本工作室绑定';
      const alias = chat.roster?.alias || '未设置';
      card = `
        <div class="chat-status-card is-unlinked" role="status">
          <strong>桌面端账号尚未与本工作室绑定</strong>
          <p>花名册只提供显示名「${escHtml(s.name)}」与别名「${escHtml(alias)}」，没有经过验证的桌面账号 UUID。为避免按显示名误连到别的账号，本页不会自动切换桌面账号，也不会发送消息。</p>
        </div>
      `;
    }
  }

  const copyLines = officeMode
    ? [
        `与 ${s.name}（办公室标识 ${studioId}）的真实对话在成员绑定账号自己的 muse.ai 云端页面进行（沿用独立账号窗口）。`,
        electronDesktop()
          ? '当前在 Muse Creative Campus 桌面端（Electron）：可在对话面板点击「打开云端 Muse 对话页」。'
          : '当前是普通浏览器：不能直接唤起桌面端账号窗口；请回到园区成员面板或改用桌面端打开本页。',
        '桌面端按稳定 officeKey 读取 owner 受控的 providerId + accountUuid 后打开/聚焦对应账号窗口；不会按显示名猜账号、不会自动登录或代发消息。',
        `当前目标固定为成员「${s.name}」的专属办公室；不要切换到 Muse 10/13 样板账号。`,
        `当前核对结果：${statusLabel}。`,
      ]
    : [
        `与 ${s.name}（${studioId}）的对话请在桌面端 Muse Creative Campus 中打开对应 Muse 账号自己的 muse.ai 云端页面。`,
        '本页不会自动登录、不按显示名猜账号，也不会代发消息；页面内没有文字提交表单。',
        `当前核对结果：${statusLabel}。`,
      ];
  chatCopyText = copyLines.join('\n');

  return `
    <div class="chat-content-inner" data-chat-studio="${escHtml(String(targetKey))}" data-chat-mode="${officeMode ? 'office' : 'sample'}" data-chat-status="${escHtml(status)}" data-office-chat-handoff="${officeMode ? (electronDesktop() ? 'desktop' : 'browser') : 'none'}">
      ${card}
      ${officeMode ? officeChatResultHtml() : ''}
      ${officeHandoff}
      ${chatMetaHtml(s, studioId)}
      ${chatStepsHtml(s, { officeKey: officeMode ? studioId : null, hasDesktop: Boolean(electronDesktop()) })}
      <p class="chat-safety">${officeMode
        ? '安全边界：本页只按稳定 officeKey 读取当前成员办公室投影；需要桌面端受控路径时才由桌面端 owner 凭证读取 providerId + accountUuid 并打开该账号自己的 muse.ai 窗口。不按显示名猜账号、不自动登录、不代发消息、不把页面文字提交为云端对话，也不会切换到 Muse 10/13 样板账号。'
        : '安全边界：本页只读取公开花名册状态，不读取或保存账号、Cookie、令牌，也不会调用任意桌面指令。切换工作室会重新核对，不会沿用上一个工作室的对话或待发送内容。'}</p>
      <div class="sheet-actions chat-actions">
        <button class="btn-primary" type="button" data-chat-retry>重新核对</button>
        <button class="btn-soft" type="button" data-chat-copy>复制续接说明</button>
        <button class="btn-soft" type="button" data-chat-greet>轻量招呼（仅动画）</button>
        <button class="btn-soft" type="button" data-action="close">关闭</button>
      </div>
    </div>
  `;
}

function renderChatSheet() {
  const s = currentIdentity();
  const targetKey = currentTargetKey();
  return `
    <div class="sheet-eyebrow"><span>一对一对话</span><span class="badge-live" id="chatBadge">核对中</span><span class="badge-sim">云端对话在 muse.ai 账号窗口</span></div>
    <h2 id="sheetTitle">与 ${escHtml(s.name)} 对话</h2>
    <p class="lead">${activeOfficeIdentity
      ? `当前是 ${escHtml(s.name)} 的专属办公室；「打开云端 Muse 对话页」会打开该成员绑定账号自己的 muse.ai 窗口（沿用独立账号窗口），本页不代发消息。`
      : '这里负责定位当前工作室并说明桌面端续接方式；真实的 Muse 对话在对应账号自己的 muse.ai 云端页面（独立账号窗口）进行，本页不代发消息。'}</p>
    <div id="chatContent" class="chat-content" data-chat-studio="${escHtml(String(targetKey))}">${chatLoadingHtml()}</div>
  `;
}

async function hydrateChatSheet() {
  const requestId = ++chatRequestId;
  const content = document.getElementById('chatContent');
  const badge = document.getElementById('chatBadge');
  if (!content) return;
  if (activeOfficeIdentity) {
    chat.mode = 'office';
    chat.officeKey = activeOfficeIdentity.officeKey;
    chat.studio = null;
    chat.roster = null;
    chat.error = null;
    chat.status = 'unlinked';
    const officeChat = buildOfficeChatState(activeOffice);
    if (badge) badge.textContent = electronDesktop()
      ? (officeChat.accountLinked ? '云端对话入口' : '未登记组织账号')
      : '普通浏览器';
    content.innerHTML = chatContentHtml();
    return;
  }
  chat.mode = 'sample';
  chat.officeKey = null;
  const studio = ui.studio;
  chat.studio = studio;
  chat.status = 'loading';
  chat.roster = null;
  chat.error = null;
  content.innerHTML = chatLoadingHtml();
  if (badge) badge.textContent = '核对中';
  const studioId = `muse-${studio}`;
  try {
    const data = await fetchJson('/api/campus/overview');
    if (ui.sheet !== 'chat' || requestId !== chatRequestId || ui.studio !== studio) return;
    if (!data || !Array.isArray(data.muses)) {
      const error = new Error('园区服务返回了无法识别的花名册数据');
      error.status = 502;
      throw error;
    }
    const roster = data.muses.find((muse) => muse && muse.id === studioId) || null;
    chat.roster = roster;
    chat.status = roster ? 'unlinked' : 'unavailable';
    chat.error = null;
    if (badge) badge.textContent = roster ? '未绑定桌面账号' : '花名册无此工作室';
    content.innerHTML = chatContentHtml();
  } catch (error) {
    if (ui.sheet !== 'chat' || requestId !== chatRequestId || ui.studio !== studio) return;
    chat.roster = null;
    chat.error = error;
    const offline = !error?.status || error.status === 404;
    chat.status = offline ? 'offline' : 'error';
    if (badge) badge.textContent = offline ? '未连接' : '读取失败';
    content.innerHTML = chatContentHtml();
  }
}

function renderOfficeChatSurface() {
  if (ui.sheet !== 'chat' || !activeOfficeIdentity) return;
  const content = document.getElementById('chatContent');
  const badge = document.getElementById('chatBadge');
  if (!content) return;
  if (badge) {
    badge.textContent = officeCloudChat.loading
      ? '核对中'
      : officeCloudChat.result
        ? (officeCloudChat.result.tone === 'success' ? '已请求打开' : officeCloudChat.result.tone === 'warning' ? '需要处理' : '未能打开')
        : (electronDesktop() ? (activeOffice.accountLinked ? '云端对话入口' : '未登记组织账号') : '普通浏览器');
  }
  content.innerHTML = chatContentHtml();
}

async function openOfficeCloudChatPage() {
  if (!activeOfficeIdentity || !activeOffice) return;
  if (officeCloudChat.loading) return;
  const office = activeOffice;
  const officeKey = office.officeKey;
  const desktop = electronDesktop();
  if (!desktop || typeof desktop.openCloudChat !== 'function') {
    officeCloudChat.result = {
      tone: 'warning',
      title: '当前是普通浏览器',
      message: '普通浏览器无法直接唤起桌面端 Muse 会话；请回到园区成员面板继续，或在桌面端 Muse Creative Campus 中打开本页。',
    };
    renderOfficeChatSurface();
    return;
  }
  if (office.providerId !== 'muse') {
    officeCloudChat.result = { tone: 'error', title: '该成员的提供者不是 Muse', message: '当前只支持打开 Muse 账号的云端对话页。' };
    renderOfficeChatSurface();
    return;
  }
  if (office.accountLinked !== true) {
    officeCloudChat.result = { tone: 'warning', title: '尚未登记组织账号', message: '该成员尚未登记组织账号（accountLinked=false），无法读取账号绑定或打开云端对话页；不会按显示名猜账号或自动登录。' };
    renderOfficeChatSurface();
    return;
  }
  officeCloudChat.loading = true;
  officeCloudChat.result = null;
  renderOfficeChatSurface();
  try {
    let token = '';
    if (typeof desktop.operatorToken === 'function') {
      try { token = String((await desktop.operatorToken()) || '').trim(); } catch { token = ''; }
    }
    if (!/^[a-f0-9]{64}$/i.test(token)) {
      officeCloudChat.result = {
        tone: 'error',
        title: '需要桌面端身份验证',
        message: '桌面端未提供有效的操作者凭证，无法读取该成员的账号绑定；不会按显示名猜账号，也不会自动登录或发送消息。',
      };
      return;
    }
    if (activeOfficeIdentity?.officeKey !== officeKey) return;
    const response = await fetch(`/api/campus/org/offices/${encodeURIComponent(officeKey)}/account-binding`, {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
    });
    let data = null;
    try { data = await response.json(); } catch { /* handled below */ }
    if (!response.ok) {
      if (response.status === 401) throw new Error('桌面端操作者凭证未通过验证（401），无法读取账号绑定。');
      if (response.status === 403) throw new Error('需要园区所有者（owner）凭证才能读取账号绑定并打开云端对话页（403）。');
      if (response.status === 404) throw new Error('未找到该成员的办公室或账号绑定（404）。');
      throw new Error(data?.message || data?.error || `读取账号绑定失败（HTTP ${response.status}）`);
    }
    const binding = normalizeAccountBinding(data, { officeKey });
    if (activeOfficeIdentity?.officeKey !== officeKey) return;
    const opened = await desktop.openCloudChat({ providerId: binding.providerId, accountUuid: binding.accountUuid });
    if (opened?.ok) {
      officeCloudChat.result = {
        tone: 'success',
        title: '已打开该成员的云端 Muse 对话页',
        message: `桌面端已打开/聚焦该成员绑定的 Muse 账号窗口${opened.alias ? `（${opened.alias}）` : ''}。对话在该账号自己的 muse.ai 页面进行；本页不会代发消息或自动登录。`,
      };
    } else if (opened?.reason === 'account_not_found') {
      officeCloudChat.result = {
        tone: 'warning',
        title: '本机桌面端还没有这个 Muse 账号',
        message: '请在桌面端「账号管理」新增并登录该账号（账号 UUID 需与该成员的账号绑定一致）；不会按显示名猜测或自动登录。',
      };
    } else if (opened?.reason === 'untrusted_caller') {
      officeCloudChat.result = { tone: 'error', title: '桌面端拒绝了请求', message: '请求来源不是受信任的本地园区 origin，未打开账号窗口。' };
    } else if (opened?.reason === 'invalid_binding') {
      officeCloudChat.result = { tone: 'error', title: '账号绑定无效', message: '成员绑定的 providerId 或 accountUuid 不符合 Muse 账号格式，未打开窗口。' };
    } else {
      officeCloudChat.result = { tone: 'error', title: '桌面端未能打开云端对话页', message: '桌面端未返回成功结果，未打开账号窗口；请确认桌面端运行状态后重试。' };
    }
  } catch (error) {
    if (activeOfficeIdentity?.officeKey === officeKey) {
      officeCloudChat.result = { tone: 'error', title: '无法打开云端 Muse 对话页', message: error?.message || String(error) };
    }
  } finally {
    officeCloudChat.loading = false;
    if (activeOfficeIdentity?.officeKey === officeKey) renderOfficeChatSurface();
  }
}

async function copyPlainText(text) {
  const value = String(text || '');
  if (!value) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {}
  try {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand && document.execCommand('copy');
    area.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

async function hydrateSheet(type) {
  if (type !== 'hall' && type !== 'account') return;
  const requestId = ++sheetRequestId;
  const content = type === 'hall' ? document.getElementById('hallContent') : document.getElementById('accountContent');
  const badge = type === 'hall' ? document.getElementById('hallBadge') : document.getElementById('accountBadge');
  if (!content) return;
  try {
    if (type === 'hall') {
      const data = await fetchJson('/api/campus/content/posts?limit=30');
      if (ui.sheet !== 'hall' || requestId !== sheetRequestId) return;
      content.innerHTML = hallContentHtml(data);
      const tokenInput = document.getElementById('hall-write-token');
      if (tokenInput) tokenInput.value = getWriteToken();
      if (badge) badge.textContent = '实时数据';
    } else {
      const data = await fetchJson('/api/campus/overview');
      if (ui.sheet !== 'account' || requestId !== sheetRequestId) return;
      content.innerHTML = accountContentHtml(data);
      if (badge) badge.textContent = data?.station?.available ? '账号站已连接' : '未连接';
    }
  } catch (error) {
    if (ui.sheet !== type || requestId !== sheetRequestId) return;
    content.innerHTML = type === 'hall' ? hallUnavailable(error) : accountUnavailable(error);
    if (badge) badge.textContent = '未连接';
  }
}

function setHallStatus(message, isError = false) {
  const node = document.getElementById('hall-status');
  if (!node) return;
  node.textContent = message || '';
  node.classList.toggle('is-error', Boolean(isError));
}

function readWriteToken() {
  const input = document.getElementById('hall-write-token');
  const value = String(input?.value ?? getWriteToken()).trim();
  if (input) setWriteToken(value);
  return value;
}

async function submitHallPost(form) {
  const token = readWriteToken();
  if (!token) {
    setHallStatus('请先填写管理员或 Muse 写入令牌，再发布内容。', true);
    return;
  }
  const formData = new FormData(form);
  const title = String(formData.get('title') || '').trim();
  const body = String(formData.get('body') || '').trim();
  const link = String(formData.get('link') || '').trim();
  if (!title || !body) {
    setHallStatus('标题和正文都不能为空。', true);
    return;
  }
  setHallStatus('正在发布…');
  try {
    await fetchJson('/api/campus/content/posts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ title, body, ...(link ? { link } : {}), authorName: 'Muse Creative Campus' }),
    });
    form.reset();
    await hydrateSheet('hall');
    showToast('内容已发布到园区内容大厅');
  } catch (error) {
    setHallStatus(error.message || '发布失败', true);
  }
}

async function submitHallComment(form) {
  const token = readWriteToken();
  if (!token) {
    setHallStatus('请先填写管理员或 Muse 写入令牌，再评论。', true);
    return;
  }
  const postId = form.dataset.postId;
  const body = String(new FormData(form).get('body') || '').trim();
  if (!postId || !body) return;
  setHallStatus('正在发送评论…');
  try {
    await fetchJson(`/api/campus/content/posts/${encodeURIComponent(postId)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ body, authorName: 'Muse Creative Campus' }),
    });
    await hydrateSheet('hall');
    showToast('评论已发送');
  } catch (error) {
    setHallStatus(error.message || '评论失败', true);
  }
}

async function likeHallPost(postId) {
  const token = readWriteToken();
  if (!token) {
    setHallStatus('请先填写管理员或 Muse 写入令牌，再点赞。', true);
    return;
  }
  try {
    await fetchJson(`/api/campus/content/posts/${encodeURIComponent(postId)}/like`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'X-Campus-Actor': 'owner' },
      body: '{}',
    });
    await hydrateSheet('hall');
    showToast('已更新点赞');
  } catch (error) {
    setHallStatus(error.message || '点赞失败', true);
  }
}

function renderMoreSheet() {
  const s = currentIdentity();
  const isOffice = !!activeOfficeIdentity;
  return `
    <div class="sheet-eyebrow"><span>更多</span><span class="badge-sim">${isOffice ? '成员办公室 · 本地模拟' : '样板间 · 本地模拟'}</span></div>
    <h2 id="sheetTitle">${isOffice ? '成员办公室入口与设置' : '工作室入口与设置'}</h2>
    <p class="lead">${isOffice
      ? `当前是 ${escHtml(s.name)} 的专属办公室（<code>${escHtml(activeOfficeIdentity.officeKey)}</code>）。3D 场景与角色状态为本地模拟；真实对话在成员绑定账号自己的 muse.ai 云端页面（沿用独立账号窗口）。`
      : '3D 样板间与角色状态为本地模拟；内容大厅与账号借用站已接入本机园区服务，没有连接成功时会明确显示离线状态。'}</p>
    <div class="sheet-nav">
      <button type="button" data-panel="chat">
        <span class="nav-ico"><svg viewBox="0 0 24 24"><path d="M5 6.5h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H10l-4.4 3v-3H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Z"/><path d="M8 11h8M8 14h5"/></svg></span>
        <span class="nav-copy"><strong>与 ${escHtml(s.name)} 对话 <em class="nav-tag">云端 Muse 对话页</em></strong><small>打开成员绑定账号的 muse.ai 窗口，或回到成员面板</small></span>
        <span class="nav-arrow">›</span>
      </button>
      <button type="button" data-panel="hall">
        <span class="nav-ico"><svg viewBox="0 0 24 24"><path d="M4 20V9.5L12 4l8 5.5V20M9 20v-6h6v6"/></svg></span>
        <span class="nav-copy"><strong>内容大厅 <em class="nav-tag">已接入</em></strong><small>阅读、发布、评论、点赞与审核</small></span>
        <span class="nav-arrow">›</span>
      </button>
      <button type="button" data-panel="account">
        <span class="nav-ico"><svg viewBox="0 0 24 24"><rect x="4" y="6" width="16" height="13" rx="3"/><path d="M8 6V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v1M4 11h16M10.5 14h3"/></svg></span>
        <span class="nav-copy"><strong>账号借用站 <em class="nav-tag">已接入</em></strong><small>账号站状态、排队与固定 IP 校验</small></span>
        <span class="nav-arrow">›</span>
      </button>
      <button type="button" data-panel="debug">
        <span class="nav-ico"><svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M10 14v6"/></svg></span>
        <span class="nav-copy"><strong>场景调试</strong><small>手动时刻、光照、天气与视角</small></span>
        <span class="nav-arrow">›</span>
      </button>
    </div>
    <div class="placeholder-card">
      <h3>操作提示</h3>
      <p>单指拖拽旋转 · 双指缩放 · 双指拖动平移 · 点击角色、落地灯、窗帘、沙发、床、书桌、唱片机互动。桌面端可用鼠标拖拽、滚轮缩放、Shift 拖拽平移；键盘按 <kbd>C</kbd> 打开当前${isOffice ? '成员' : ' Muse '}的对话入口，按 <kbd>G</kbd> 让角色轻量招呼。</p>
    </div>
    <p class="fine">${isOffice ? `此地址由稳定 officeKey 固定：${escHtml(activeOfficeIdentity.officeKey)}；组织聘用、换岗或退回人才市场不会改变地址。` : '所有状态、天气、光照与专注时长均为本地模拟，不来自真实 API。'}</p>
  `;
}

function renderDebugSheet() {
  const hour = effectiveHour();
  const night = isNightHour(hour);
  const weatherButtons = Object.keys(WEATHER)
    .map(
      (w) =>
        `<button type="button" data-debug-weather="${w}" class="${ui.weather === w ? 'active' : ''}">${WEATHER[w].label}</button>`,
    )
    .join('');
  const lightButtons = ['auto', 'day', 'night']
    .map(
      (m) =>
        `<button type="button" data-debug-light="${m}" class="${ui.lightMode === m ? 'active' : ''}">${LIGHT_LABEL[m]}</button>`,
    )
    .join('');
  const studioGroup = activeOfficeIdentity
    ? `<div class="debug-group">
        <h3>成员办公室 <span>由稳定 officeKey 固定</span></h3>
        <p class="debug-note">${escHtml(activeOfficeIdentity.name)} · <code>${escHtml(activeOfficeIdentity.officeKey)}</code><br />此入口不会切换到 Muse 10/13 样板工作室。</p>
      </div>`
    : `<div class="debug-group">
        <h3>工作室 <span>同一间样板房，不同角色</span></h3>
        <div class="debug-seg" id="debugStudioSeg">${Object.values(STUDIOS)
          .map(
            (s) =>
              `<button type="button" data-debug-studio="${s.id}" class="${ui.studio === s.id ? 'active' : ''}">${s.name} · ${s.museName}</button>`,
          )
          .join('')}</div>
      </div>`;
  return `
    <div class="sheet-eyebrow"><span>场景调试</span><span class="badge-sim">全部为本地模拟</span></div>
    <h2 id="sheetTitle">光照、时间与天气</h2>
    <p class="lead">用下面的控件预览任意时刻、天气与工作室。状态、天气和光照都是本地模拟，不来自真实 API。</p>
    <div class="debug-group">
      <h3>手动时刻 <span id="debugHourOut">${formatHour(hour)}</span></h3>
      <div class="range-row">
        <input id="debugHour" type="range" min="0" max="23" step="1" value="${hour}" aria-label="手动时刻" />
        <span class="range-out" id="debugPhaseOut">${night ? '夜晚' : '白天'}</span>
      </div>
      <p class="debug-note">拖动后进入手动时刻并实时预览；点「自动」恢复跟随本地时间。</p>
    </div>
    <div class="debug-group">
      <h3>光照模式 <span>当前：${ui.lightMode === 'manual' ? '手动时刻' : LIGHT_LABEL[ui.lightMode]}</span></h3>
      <div class="debug-seg" id="debugLightSeg">${lightButtons}</div>
    </div>
    <div class="debug-group">
      <h3>模拟天气 <span>不来自真实天气 API</span></h3>
      <div class="debug-seg" id="debugWeatherSeg">${weatherButtons}</div>
    </div>
    ${studioGroup}
    <div class="debug-group">
      <h3>视角</h3>
      <div class="debug-seg">
        <button type="button" data-action="reset-view">重置视角</button>
        <button type="button" data-action="panorama" class="${controls && controls.isPanorama ? 'active' : ''}">看全景</button>
      </div>
    </div>
    <p class="fine" id="debugSummary">${debugSummaryText()}</p>
    <div class="sheet-actions">
      <button class="btn-primary" type="button" data-action="close">回到工作室</button>
    </div>
  `;
}

function debugSummaryText() {
  const w = WEATHER[ui.weather];
  const s = currentIdentity();
  const lightText = ui.lightMode === 'manual' ? `手动时刻 ${formatHour(ui.manualHour)}` : LIGHT_LABEL[ui.lightMode] || '自动';
  return `当前：${s.name} · ${s.museName} ｜ ${STATE_LABEL[ui.state] || '空闲'} ｜ 光照：${lightText}（${ui.phase === 'night' ? '夜晚' : '白天'}） ｜ 模拟天气 ${w.label} ${w.temp}°C ｜ 专注 ${formatDuration(ui.workSeconds)}`;
}

function syncDebugSheet() {
  if (ui.sheet !== 'debug') return;
  const hour = effectiveHour();
  const night = isNightHour(hour);
  const slider = $('#debugHour');
  if (slider && document.activeElement !== slider) slider.value = String(hour);
  else if (slider && ui.lightMode !== 'manual') slider.value = String(hour);
  const out = $('#debugHourOut');
  if (out) out.textContent = formatHour(hour);
  const phaseOut = $('#debugPhaseOut');
  if (phaseOut) phaseOut.textContent = night ? '夜晚' : '白天';
  $$('#debugLightSeg [data-debug-light]').forEach((b) => b.classList.toggle('active', b.dataset.debugLight === ui.lightMode));
  $$('#debugWeatherSeg [data-debug-weather]').forEach((b) => b.classList.toggle('active', b.dataset.debugWeather === ui.weather));
  $$('#debugStudioSeg [data-debug-studio]').forEach((b) => b.classList.toggle('active', Number(b.dataset.debugStudio) === ui.studio));
  const summary = $('#debugSummary');
  if (summary) summary.textContent = debugSummaryText();
  const lightGroupTitle = $('#debugLightSeg')?.parentElement?.querySelector('h3 span');
  if (lightGroupTitle) lightGroupTitle.textContent = `当前：${ui.lightMode === 'manual' ? '手动时刻' : LIGHT_LABEL[ui.lightMode]}`;
  const panoBtn = $('[data-action="panorama"]', dom.sheetBody);
  if (panoBtn) panoBtn.classList.toggle('active', !!(controls && controls.isPanorama));
}

function renderSheet(type) {
  if (type === 'chat') return renderChatSheet();
  if (type === 'hall') return renderHallSheet();
  if (type === 'account') return renderAccountSheet();
  if (type === 'debug') return renderDebugSheet();
  return renderMoreSheet();
}

function openSheet(type) {
  if (!dom.sheet) return;
  if (type === 'chat' && !(activeOfficeIdentity || ui.ready)) {
    showToast(officeEntry ? '正在核对成员办公室，请稍候…' : '3D 工作室仍在加载，请稍候…');
    return;
  }
  ui.sheet = type;
  if (document.activeElement && document.activeElement !== document.body) ui.lastFocus = document.activeElement;
  dom.sheetBody.innerHTML = renderSheet(type);
  dom.sheet.classList.add('open');
  dom.sheet.setAttribute('aria-hidden', 'false');
  dom.sheetScrim.classList.add('open');
  dom.sheet.scrollTop = 0;
  hideHover();
  updateChatEntryUI();
  if (type === 'debug') syncDebugSheet();
  if (type === 'hall' || type === 'account') void hydrateSheet(type);
  if (type === 'chat') void hydrateChatSheet();
  setTimeout(() => {
    if (dom.sheetClose && ui.sheet) dom.sheetClose.focus({ preventScroll: true });
  }, 60);
}

function closeSheet() {
  if (!dom.sheet || !ui.sheet) return;
  if (ui.sheet === 'chat') chatRequestId++;
  ui.sheet = null;
  dom.sheet.classList.remove('open');
  dom.sheet.setAttribute('aria-hidden', 'true');
  dom.sheetScrim.classList.remove('open');
  updateChatEntryUI();
  if (ui.lastFocus && typeof ui.lastFocus.focus === 'function') {
    try {
      ui.lastFocus.focus({ preventScroll: true });
    } catch {}
  }
  ui.lastFocus = null;
}

function handleSheetClick(e) {
  const target = e.target.closest('button');
  if (!target) return;
  if (target.dataset.officeCloudChat !== undefined) {
    void openOfficeCloudChatPage();
    return;
  }
  if (target.dataset.chatRetry !== undefined) {
    void hydrateChatSheet();
    return;
  }
  if (target.dataset.chatCopy !== undefined) {
    void copyPlainText(chatCopyText).then((ok) => {
      showToast(ok ? '已复制桌面端续接说明' : '复制失败，请手动选择下方步骤');
    });
    return;
  }
  if (target.dataset.chatGreet !== undefined) {
    closeSheet();
    triggerGreeting();
    return;
  }
  if (target.dataset.hallRefresh !== undefined) {
    void hydrateSheet('hall');
    return;
  }
  if (target.dataset.accountRefresh !== undefined) {
    void hydrateSheet('account');
    return;
  }
  if (target.dataset.hallLike) {
    void likeHallPost(target.dataset.hallLike);
    return;
  }
  if (target.dataset.panel) {
    openSheet(target.dataset.panel);
    return;
  }
  if (target.dataset.debugLight) {
    setLightMode(target.dataset.debugLight, { toast: false });
    syncDebugSheet();
    return;
  }
  if (target.dataset.debugWeather) {
    setWeather(target.dataset.debugWeather, { toast: false });
    syncDebugSheet();
    return;
  }
  if (target.dataset.debugStudio) {
    setStudio(Number(target.dataset.debugStudio));
    syncDebugSheet();
    return;
  }
  const action = target.dataset.action;
  if (action === 'close') {
    closeSheet();
  } else if (action === 'reset-view') {
    if (controls) controls.resetView();
    if (dom.panoramaBtn) dom.panoramaBtn.classList.remove('active');
    showToast('视角已重置');
    syncDebugSheet();
  } else if (action === 'panorama') {
    if (controls) controls.togglePanorama();
    if (dom.panoramaBtn) dom.panoramaBtn.classList.toggle('active', !!(controls && controls.isPanorama));
    syncDebugSheet();
  }
}

function handleSheetInput(e) {
  if (e.target && e.target.id === 'debugHour') {
    setManualHour(Number(e.target.value));
  }
  if (e.target && e.target.id === 'hall-write-token') {
    setWriteToken(String(e.target.value || '').trim());
  }
}

function handleSheetSubmit(e) {
  const form = e.target && e.target.closest ? e.target.closest('form') : null;
  if (!form) return;
  if (form.id === 'hall-post-form') {
    e.preventDefault();
    void submitHallPost(form);
    return;
  }
  if (form.classList.contains('hall-comment-form')) {
    e.preventDefault();
    void submitHallComment(form);
  }
}

/* --------------------------------------------------------------------------
   Event wiring
   -------------------------------------------------------------------------- */

function wireUi() {
  $$('[data-state]', dom.statePills).forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!ui.ready) return;
      const s = btn.dataset.state;
      setUiState(s, { toast: `已切换模拟状态：${STATE_LABEL[s]}` });
    });
  });
  $$('[data-studio]', dom.studioSeg).forEach((btn) => {
    btn.addEventListener('click', () => setStudio(Number(btn.dataset.studio)));
  });
  $$('[data-weather]', dom.weatherSeg).forEach((btn) => {
    btn.addEventListener('click', () => setWeather(btn.dataset.weather));
  });
  $$('[data-light]', dom.lightSeg).forEach((btn) => {
    btn.addEventListener('click', () => setLightMode(btn.dataset.light));
  });
  $$('[data-panel]').forEach((btn) => {
    if (btn.closest('#sheetBody')) return;
    btn.addEventListener('click', () => openSheet(btn.dataset.panel));
  });
  if (dom.infoCard) dom.infoCard.addEventListener('click', () => openSheet('debug'));
  if (dom.mobileMoreBtn) dom.mobileMoreBtn.addEventListener('click', () => openSheet('more'));
  if (dom.chatEntryBtn) dom.chatEntryBtn.addEventListener('click', () => openSheet('chat'));
  if (dom.officeFailureRetry) {
    dom.officeFailureRetry.addEventListener('click', () => {
      try { window.location.reload(); } catch {}
    });
  }
  if (dom.resetViewBtn) {
    dom.resetViewBtn.addEventListener('click', () => {
      if (!controls) return;
      controls.resetView();
      if (dom.panoramaBtn) dom.panoramaBtn.classList.remove('active');
      showToast('视角已重置');
      syncDebugSheet();
    });
  }
  if (dom.panoramaBtn) {
    dom.panoramaBtn.addEventListener('click', () => {
      if (!controls) return;
      const on = controls.togglePanorama();
      dom.panoramaBtn.classList.toggle('active', on);
      showToast(on ? '全景视角 · 拖拽可继续环顾' : '已回到默认视角');
      syncDebugSheet();
    });
  }
  if (dom.sheetClose) dom.sheetClose.addEventListener('click', closeSheet);
  if (dom.sheetScrim) dom.sheetScrim.addEventListener('click', closeSheet);
  if (dom.sheetBody) {
    dom.sheetBody.addEventListener('click', handleSheetClick);
    dom.sheetBody.addEventListener('input', handleSheetInput);
    dom.sheetBody.addEventListener('submit', handleSheetSubmit);
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ui.sheet) {
      closeSheet();
      return;
    }
    if (ui.sheet || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (e.key === 'c' || e.key === 'C') {
      e.preventDefault();
      openSheet('chat');
    } else if (e.key === 'g' || e.key === 'G') {
      e.preventDefault();
      triggerGreeting();
    }
  });
}

function wireCanvas() {
  const stage = dom.stage;
  stage.addEventListener('pointerdown', (e) => {
    hideHover();
    if (e.pointerType === 'touch') {
      activeTouches++;
      if (activeTouches > 1) multiTouch = true;
    }
    pointerDownInfo = {
      x: e.clientX,
      y: e.clientY,
      id: e.pointerId,
      time: performance.now(),
      button: e.button,
      type: e.pointerType,
    };
  });
  stage.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') {
      activeTouches = Math.max(0, activeTouches - 1);
      if (activeTouches > 0) return;
      const wasMulti = multiTouch;
      multiTouch = false;
      if (wasMulti) {
        pointerDownInfo = null;
        return;
      }
    }
    const info = pointerDownInfo;
    pointerDownInfo = null;
    if (!info || info.id !== e.pointerId) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const dist = Math.hypot(e.clientX - info.x, e.clientY - info.y);
    const moved = controls ? controls.state.moved : 0;
    const dt = performance.now() - info.time;
    if (dist < 7 && moved < 12 && dt < 750) handleCanvasClick(e.clientX, e.clientY);
  });
  stage.addEventListener('pointercancel', () => {
    pointerDownInfo = null;
    activeTouches = 0;
    multiTouch = false;
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    lastPointer = { x: e.clientX, y: e.clientY };
    if (e.buttons || (controls && controls.state.dragging)) {
      hideHover();
      return;
    }
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      updateHover(lastPointer.x, lastPointer.y);
    });
  });
  stage.addEventListener('pointerleave', hideHover);
}

/* --------------------------------------------------------------------------
   WebGL boot
   -------------------------------------------------------------------------- */

function showFallback(message) {
  if (dom.loading) dom.loading.classList.add('done');
  if (dom.fallback) dom.fallback.hidden = false;
  if (message && dom.fallbackText) dom.fallbackText.textContent = message;
  window.__MUSE_FALLBACK__ = true;
}

function showOfficeFailure(title, message, officeKey = null) {
  if (dom.loading) {
    dom.loading.classList.add('done');
    dom.loading.setAttribute('aria-hidden', 'true');
  }
  if (dom.officeFailure) dom.officeFailure.hidden = false;
  if (dom.officeFailureTitle) dom.officeFailureTitle.textContent = title || '无法打开成员办公室';
  if (dom.officeFailureText) dom.officeFailureText.textContent = message || '无法确认当前成员办公室，正在停止加载。';
  document.title = `${title || '无法打开成员办公室'} | Muse Creative Campus`;
  document.documentElement.dataset.officeReady = 'error';
  window.__MUSE_OFFICE_FAILED__ = true;
  window.__MUSE_OFFICE_ERROR__ = {
    title: title || '无法打开成员办公室',
    message: message || '无法确认当前成员办公室，正在停止加载。',
    officeKey,
  };
}

function officeFailureText(error, key) {
  const status = error && error.status;
  const reason = error && error.message ? String(error.message) : '未知错误';
  if (status === 404) {
    return `未找到办公室 ${key}；该 officeKey 无效、成员已不存在或组织数据尚未同步。不会回落到 Muse 10/13 样板工作室。`;
  }
  if (status === 400 || /数据|标识|成员|格式/.test(reason)) {
    return `${reason}。无法确认当前成员目标，不会回落到 Muse 10/13 样板工作室。`;
  }
  return `读取成员办公室失败：${reason}。请确认园区后端已启动后重试；不会回落到 Muse 10/13 样板工作室。`;
}

function applyOfficeIdentity() {
  if (!activeOfficeIdentity) return;
  document.title = `${activeOfficeIdentity.name} 的专属办公室 | Muse Creative Campus`;
  document.documentElement.dataset.officeReady = 'ready';
  document.documentElement.dataset.officeKey = activeOfficeIdentity.officeKey;
  if (dom.app) {
    dom.app.dataset.mode = 'office';
    dom.app.dataset.officeKey = activeOfficeIdentity.officeKey;
  }
  updateStudioUI();
  updateChatEntryUI();
  updateOfficeReturnLinks(activeOffice);
}

function webglAvailable() {
  try {
    const test = document.createElement('canvas');
    const gl = test.getContext('webgl2') || test.getContext('webgl') || test.getContext('experimental-webgl');
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}

function resize() {
  if (!renderer || !camera) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  currentPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(currentPixelRatio);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (controls) controls.handleResize();
}

function finishLoading() {
  if (ui.ready) return;
  ui.ready = true;
  if (dom.loading) {
    dom.loading.classList.add('done');
    dom.loading.setAttribute('aria-hidden', 'true');
  }
  window.__MUSE_READY__ = true;
  document.documentElement.dataset.museReady = 'true';
  updateWorkTimerUI();
  updateChatEntryUI();
}

function frame(nowMs) {
  const now = typeof nowMs === 'number' ? nowMs : performance.now();
  const rawDt = (now - lastFrame) / 1000;
  let dt = rawDt;
  lastFrame = now;
  if (!(dt > 0)) dt = 0.016;
  // Keep the simulation near real-time even when a software renderer (or a
  // very slow device) drops to a few frames per second.
  dt = Math.min(dt, 0.25);
  // Adaptive resolution: if the device struggles, step the pixel ratio down
  // (never below 1). This keeps SwiftShader / low-end phones responsive.
  perfAccum += rawDt;
  perfFrames++;
  if (perfFrames >= 20) {
    const avg = perfAccum / perfFrames;
    perfAccum = 0;
    perfFrames = 0;
    if (avg > 0.06 && currentPixelRatio > 1) {
      currentPixelRatio = Math.max(1, currentPixelRatio - 0.5);
      renderer.setPixelRatio(currentPixelRatio);
      renderer.setSize(window.innerWidth, window.innerHeight, false);
    }
  }
  elapsed += dt;
  controls.update(dt);
  room.update(dt, elapsed);
  muse.update(dt, elapsed);
  const ms = muse.getState();
  room.setMusicActive(ms.target === 'listen');
  const inBed = ms.target === 'sleep' && (ms.phase === 'bedClimb' || (ms.phase === 'idle' && ms.spot === 'bed'));
  room.setSleepCover(inBed);
  if (ui.ready && ms.target === 'work') {
    ui.workSeconds += dt;
    if (Math.floor(ui.workSeconds) !== ui.lastShownWork) updateWorkTimerUI();
  }
  renderer.render(scene, camera);
  positionBubble();
}

async function boot() {
  cacheDom();
  officeEntry = isOfficeEntryLocation(window.location, document);
  wireUi();
  wireCanvas();
  if (officeEntry) {
    updateOfficeReturnLinks(null);
    const loadingSub = document.querySelector('.loading-sub');
    if (loadingSub) loadingSub.textContent = '正在核对成员办公室…';
    const key = officeKeyFromLocation(window.location);
    if (!isValidOfficeKey(key)) {
      showOfficeFailure(
        '缺少有效的成员办公室标识',
        '地址必须包含稳定的 officeKey（格式 muse_ + 24 位十六进制）。无法确认目标成员，不会回落到 Muse 10/13 样板工作室。',
        key,
      );
      return;
    }
    try {
      const payload = await fetchJson(officeApiPath(key));
      activeOffice = normalizeOfficePayload(payload, key);
      activeOfficeIdentity = buildOfficeIdentity(activeOffice);
      activeOfficeAppearance = resolveOfficeAppearance(
        activeOffice.officeKey,
        activeOffice.appearance || null,
        window.MuseCampusOfficeAppearance || null,
      );
      ui.studio = null;
      applyOfficeIdentity();
    } catch (error) {
      showOfficeFailure('无法打开成员办公室', officeFailureText(error, key), key);
      updateOfficeReturnLinks(null);
      return;
    }
  }
  updateClock(true);
  updateWeatherUI();
  updateLightUI();
  updateStudioUI();
  updateStateUI('idle');

  const media = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  motionMedia = media;
  reducedMotion = !!(media && media.matches);
  document.documentElement.dataset.reducedMotion = reducedMotion ? '1' : '0';
  if (media && typeof media.addEventListener === 'function') {
    media.addEventListener('change', (e) => applyReducedMotion(e.matches));
  }

  if (!webglAvailable()) {
    showFallback('当前浏览器没有可用的 WebGL 渲染环境。请开启硬件加速，或换用较新版本的 Chrome / Edge / Safari 后重试。');
    return;
  }

  try {
    renderer = new THREE.WebGLRenderer({
      canvas: dom.stage,
      antialias: true,
      alpha: false,
      stencil: false,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    console.warn('[muse] WebGL renderer creation failed', err);
    showFallback('3D 渲染器初始化失败。请确认浏览器已启用 WebGL 与硬件加速后重试。');
    return;
  }
  currentPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(currentPixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = 1; // PCFShadowMap (softened with a wide shadow camera)

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe9d6c0);
  camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.1, 120);

  // initial simulated state: follows local time
  const initialNight = isNightHour(new Date().getHours());
  ui.lightMode = 'auto';
  ui.phase = initialNight ? 'night' : 'day';
  dom.app.dataset.phase = ui.phase;
  const initialState = initialNight ? 'sleep' : 'idle';
  ui.state = initialState;

  try {
    room = await createRoom(scene, {
      renderer,
      reducedMotion,
      studioName: currentIdentity().name,
    });
    room.setPhase(initialNight, { immediate: true, lampOn: initialNight });
    room.setWeather(ui.weather);
    muse = createMuse(scene, {
      reducedMotion,
      initialState,
      studio: activeOfficeIdentity ? 10 : ui.studio,
      onStateChange: onMuseStateChange,
    });
    if (activeOfficeIdentity) {
      if (room && typeof room.setStudio === 'function') room.setStudio(activeOfficeIdentity.name);
      if (muse && typeof muse.setAccentPalette === 'function') muse.setAccentPalette(activeOfficeAppearance);
    }
    controls = createControls(camera, dom.stage, { reducedMotion });
    controls.intro();
    ui.state = initialState;
    updateStateUI(initialState);
    updateWeatherUI();
    updateLightUI();
    updateClock(true);
    wireDebugApi();
    window.addEventListener('resize', resize);
    window.addEventListener('orientationchange', () => setTimeout(resize, 120));
    document.addEventListener('visibilitychange', () => {
      lastFrame = performance.now();
    });
    renderer.setAnimationLoop(frame);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(finishLoading, 320);
      });
    });
    // periodic UI clock (independent from the render loop)
    clearInterval(clockTimer);
    clockTimer = setInterval(() => updateClock(false), 1000);
  } catch (err) {
    console.error('[muse] Failed to initialise the studio', err);
    showFallback('3D 场景初始化时遇到问题，请刷新页面重试；如果仍然失败，请检查浏览器是否支持 WebGL。');
  }
}

/* --------------------------------------------------------------------------
   Debug / test API (local only; no secrets, no backend)
   -------------------------------------------------------------------------- */

function projectWorldToScreen(vec) {
  camera.updateMatrixWorld();
  const p = vec.clone().project(camera);
  return { x: (p.x * 0.5 + 0.5) * window.innerWidth, y: (-p.y * 0.5 + 0.5) * window.innerHeight, z: p.z };
}

function projectTarget(kind) {
  if (!muse || !room) return null;
  if (kind === 'character') {
    const p = muse.getHeadWorldPosition(new THREE.Vector3());
    p.y += 0.12;
    return projectWorldToScreen(p);
  }
  const curtain = room.root.getObjectByName('curtain-left');
  if (kind === 'curtain' && curtain) {
    const v = curtain.localToWorld(new THREE.Vector3(0, 2.4, 0));
    return projectWorldToScreen(v);
  }
  const points = {
    lamp: [-4.38, 1.5, 0.14],
    sofa: [-4.5, 1.0, 3.0],
    bed: [-2.6, 1.0, -1.2],
    turntable: [4.0, 1.35, 2.55],
    desk: [2.55, 1.82, -3.05],
  };
  if (!points[kind]) return null;
  return projectWorldToScreen(new THREE.Vector3(...points[kind]));
}

function wireDebugApi() {
  window.__MUSE__ = {
    get ready() {
      return ui.ready;
    },
    room,
    muse,
    controls,
    camera,
    scene,
    renderer,
    ui,
    actions: {
      setState: (s) => setUiState(s, { toast: `已切换模拟状态：${STATE_LABEL[s] || s}` }),
      setLightMode: (m) => setLightMode(m),
      setManualHour: (h) => setManualHour(h),
      setWeather: (w) => setWeather(w),
      setStudio: (id) => setStudio(id),
      interact: (k) => interact(k),
      resetView: () => controls.resetView(),
      togglePanorama: () => controls.togglePanorama(),
      openSheet: (t) => openSheet(t),
      openChat: () => openSheet('chat'),
      openOfficeCloudChat: () => openOfficeCloudChatPage(),
      closeSheet: () => closeSheet(),
      greet: () => triggerGreeting(),
      projectTarget,
      currentOffice: () => (activeOffice ? {
        officeKey: activeOffice.officeKey,
        memberId: activeOffice.memberId,
        displayName: activeOffice.displayName,
        title: activeOfficeIdentity ? activeOfficeIdentity.title : '',
        role: activeOfficeIdentity ? activeOfficeIdentity.role : '',
        affiliation: activeOfficeIdentity ? activeOfficeIdentity.affiliation : '',
        appearance: activeOfficeAppearance ? { ...activeOfficeAppearance } : null,
      } : null),
    },
    debug: {
      project: projectTarget,
      pick: (x, y) => {
        const h = pickAt(x, y);
        return h ? { type: h.type } : null;
      },
      room: () => (room ? room.getDebug() : null),
      muse: () => (muse ? muse.getState() : null),
      camera: () => ({
        theta: controls.state.curTheta,
        phi: controls.state.curPhi,
        radius: controls.state.curRadius,
        target: controls.state.curTarget.toArray(),
        panorama: controls.isPanorama,
      }),
      ui: () => ({
        ready: ui.ready,
        phase: ui.phase,
        lightMode: ui.lightMode,
        weather: ui.weather,
        studio: ui.studio,
        mode: activeOfficeIdentity ? 'office' : 'sample',
        officeKey: activeOfficeIdentity ? activeOfficeIdentity.officeKey : null,
        office: activeOffice ? {
          officeKey: activeOffice.officeKey,
          memberId: activeOffice.memberId,
          displayName: activeOffice.displayName,
          title: activeOfficeIdentity ? activeOfficeIdentity.title : '',
          role: activeOfficeIdentity ? activeOfficeIdentity.role : '',
          affiliation: activeOfficeIdentity ? activeOfficeIdentity.affiliation : '',
          accountLinked: activeOffice.accountLinked === true,
          appearance: activeOfficeAppearance ? { ...activeOfficeAppearance } : null,
        } : null,
        state: ui.state,
        workSeconds: ui.workSeconds,
        sheet: ui.sheet,
        returnHref: dom.officeReturnBtn ? dom.officeReturnBtn.href : null,
        returnSource: dom.officeReturnBtn ? dom.officeReturnBtn.dataset.returnSource || null : null,
        jobHref: dom.officeJobLink ? dom.officeJobLink.href : null,
        officeCloudChat: {
          loading: officeCloudChat.loading,
          result: officeCloudChat.result ? { ...officeCloudChat.result } : null,
        },
        chat: {
          mode: chat.mode,
          officeKey: chat.officeKey,
          studio: chat.studio,
          status: chat.status,
          roster: chat.roster ? { id: chat.roster.id, alias: chat.roster.alias, role: chat.roster.role } : null,
        },
      }),
      graph: () => muse._debug.graph,
      projectWorldToScreen,
    },
  };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
