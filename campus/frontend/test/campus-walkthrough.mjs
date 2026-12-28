/**
 * Real-browser walkthrough for the campus overview, 3D shared meeting rooms
 * and the cloud Muse chat jump.
 *
 *   CAMPUS_E2E_HOST=http://127.0.0.1:49633 \
 *   CAMPUS_E2E_TOKENS=.campus-runtime/e2e/tokens.json \
 *   node campus/frontend/test/campus-walkthrough.mjs [overview|meeting|failure|mobile|cloudchat|all]
 *
 * Requires: the campus chain running on an isolated synthetic demo DB and a
 * headless Chrome with remote debugging on CDP_PORT (default 9334, see
 * campus/frontend/README.md). Screenshots go to CAMPUS_E2E_SHOTS or
 * .campus-runtime/e2e/shots (gitignored). Never uses real accounts/credentials.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openStudio, sleep } from './cdp-client.mjs';

const HOST = process.env.CAMPUS_E2E_HOST || 'http://127.0.0.1:49633';
const TOKENS_FILE = process.env.CAMPUS_E2E_TOKENS
  || path.resolve('.campus-runtime/e2e/tokens.json');
const SHOTS = path.resolve(process.env.CAMPUS_E2E_SHOTS || '.campus-runtime/e2e/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));
const ADMIN = tokens.campusAdmin;
const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function api(pathname, { method = 'GET', token, body } = {}) {
  const res = await fetch(HOST + pathname, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  if (!res.ok) {
    const err = new Error(`${method} ${pathname} -> ${res.status} ${text.slice(0, 240)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function clickSel(page, selector) {
  await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('selector not found: ' + ${JSON.stringify(selector)});
    el.scrollIntoView({ block: 'center', inline: 'center' });
  })()`);
  await sleep(80);
  return page.clickSelector(selector);
}

async function setInput(page, selector, value) {
  await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('input not found: ' + ${JSON.stringify(selector)});
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

// ---------------------------------------------------------------------------
// 1. Overview desktop
// ---------------------------------------------------------------------------
async function overviewDesktop() {
  const page = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-overview.html` });
  const ready = await page.waitFor(`window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot().state === 'ready'`, 40000);
  check('overview: boots to ready', ready, ready ? '' : JSON.stringify(page.errors));
  await sleep(800);
  const snap = await page.evaluate('window.__CAMPUS_OVERVIEW__.snapshot()');
  check('overview: 100 synthetic members, 24 staff + 76 talent pool', snap.counts?.total === 100 && snap.counts?.employees === 24 && snap.counts?.talentPool === 76, JSON.stringify(snap.counts));
  check('overview: 100 unique 3D markers rendered', snap.counts?.markers === 100, `markers=${snap.counts?.markers} rendered=${snap.counts?.rendered}`);
  const dataset = await page.evaluate(`({ ...document.getElementById('world').dataset })`);
  check('overview: scene datasets report 100 markers and overview mode', dataset.markerCount === '100' && dataset.sceneMode === 'overview', JSON.stringify(dataset));
  const sourceBadge = await page.evaluate(`document.getElementById('ov-source-badge').textContent.trim()`);
  const banner = await page.evaluate(`document.getElementById('ov-banner').textContent.trim()`);
  check('overview: demo data badge and banner are explicit', /演示/.test(sourceBadge) && /合成/.test(banner), `${sourceBadge} | ${banner.slice(0, 40)}`);
  check('overview: no horizontal overflow at 1440x900', await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), '');
  await page.screenshot(path.join(SHOTS, '01-overview-all.png'));

  // Meeting-room links exist in the overview navigation.
  const links = await page.evaluate(`[...document.querySelectorAll('#ov-meeting-links a')].map(a => a.getAttribute('href'))`);
  check('overview: meeting-room entry links visible', links.includes('/campus-meeting-room.html?room=shared-a') && links.includes('/campus-meeting-room.html?room=shared-b'), links.join(' '));

  // Zone close-up: brand company.
  const overview = await api('/api/campus/org/overview');
  const company = overview.companies[0];
  const department = company.departments[0];
  await clickSel(page, `#ov-nav [data-zone="company:${company.id}"]`);
  await page.waitFor(`window.__CAMPUS_OVERVIEW__.snapshot().zone === ${JSON.stringify(`company:${company.id}`)}`, 15000);
  await sleep(600);
  const companySnap = await page.evaluate('window.__CAMPUS_OVERVIEW__.snapshot()');
  check('overview: company close-up shows only that company floor people/rooms', companySnap.zoneKind === 'company' && companySnap.counts.visiblePeople === 6 && companySnap.counts.visibleRooms === 3, JSON.stringify(companySnap.counts));
  const scopeTitle = await page.evaluate(`document.getElementById('ov-scope-title').textContent`);
  check('overview: scope title states company and 6 people', scopeTitle.includes(company.name) && scopeTitle.includes('6'), scopeTitle);
  const visibleLabels = await page.evaluate(`document.querySelectorAll('#labels .member-label.is-visible').length`);
  check('overview: close-up hides floating member labels by default', visibleLabels === 0, `visibleLabels=${visibleLabels}`);
  await page.screenshot(path.join(SHOTS, '02-overview-company.png'));

  // Department close-up.
  await clickSel(page, `#ov-nav [data-zone="department:${department.id}"]`);
  await page.waitFor(`window.__CAMPUS_OVERVIEW__.snapshot().zone === ${JSON.stringify(`department:${department.id}`)}`, 15000);
  await sleep(500);
  const deptSnap = await page.evaluate('window.__CAMPUS_OVERVIEW__.snapshot()');
  check('overview: department close-up shows only that department (3 people/1 room)', deptSnap.zoneKind === 'department' && deptSnap.counts.visiblePeople === 3 && deptSnap.counts.visibleRooms === 1, JSON.stringify(deptSnap.counts));
  await page.screenshot(path.join(SHOTS, '03-overview-department.png'));

  // Click roster member -> panel with actions.
  const firstMember = await page.evaluate(`(() => { const b = document.querySelector('#ov-roster [data-member-id]'); return b ? { id: b.dataset.memberId, key: b.dataset.officeKey, text: b.textContent.trim().slice(0, 60) } : null; })()`);
  check('overview: roster lists current zone members', Boolean(firstMember), JSON.stringify(firstMember));
  await clickSel(page, '#ov-roster [data-member-id]');
  await page.waitFor(`Boolean(window.__CAMPUS_OVERVIEW__.snapshot().selectedOfficeKey)`, 15000);
  const panel = await page.evaluate(`(() => {
    const el = document.getElementById('ov-selected');
    return {
      text: el.textContent.slice(0, 400),
      name: el.querySelector('.ov-selected-name')?.textContent || '',
      tabs: [...el.querySelectorAll('[data-panel-view]')].map(b => b.dataset.panelView),
      studioHref: el.querySelector('[data-enter-studio]')?.getAttribute('href') || null,
      profileHref: el.querySelector('[data-open-profile]')?.getAttribute('href') || null,
    };
  })()`);
  check('overview: member panel opens with 详情/对话/派活/进入 3D 工作室 + 成员资料', panel.tabs.join(',') === 'summary,chat,job' && /^\/office3d\.html\?officeKey=muse_[0-9a-f]{24}/.test(panel.studioHref || '') && /^\/office\/muse_[0-9a-f]{24}$/.test(panel.profileHref || ''), JSON.stringify({ tabs: panel.tabs, studioHref: panel.studioHref, profileHref: panel.profileHref }));
  check('overview: panel shows target name and demo tag', /演示数据（合成）/.test(panel.text) && panel.name.length > 0 && panel.text.includes(panel.name), panel.name);
  await page.screenshot(path.join(SHOTS, '04-overview-member-panel.png'));

  // Dispatch flow: job tab -> bad credential rejected -> owner credential -> submit job -> summary shows queued.
  await clickSel(page, '[data-panel-view="job"]');
  await page.waitFor(`Boolean(document.getElementById('ov-operator-token'))`, 10000);
  await setInput(page, '#ov-operator-token', '0'.repeat(64));
  await clickSel(page, '#ov-operator-verify');
  await page.waitFor(`/401/.test(document.querySelector('[data-operator-state]')?.textContent || '')`, 12000);
  const badOp = await page.evaluate(`document.querySelector('[data-operator-state]').textContent`);
  check('overview: invalid operator credential rejected with 401 message', /凭证未通过验证（401）/.test(badOp), badOp);
  await setInput(page, '#ov-operator-token', ADMIN);
  await clickSel(page, '#ov-operator-verify');
  await page.waitFor(`window.__CAMPUS_OVERVIEW__.snapshot().operatorKind === 'owner'`, 12000);
  const opText = await page.evaluate(`document.querySelector('[data-operator-state]').textContent`);
  check('overview: owner token verifies and shows owner scope', /已验证：园区所有者/.test(opText), opText);
  await setInput(page, '#ov-job-title', 'E2E 验证派活：整理本周素材清单');
  await setInput(page, '#ov-job-prompt', '请整理本周短视频素材清单，并给出交付链接与验收标准。');
  await clickSel(page, '#ov-job-submit');
  await page.waitFor(`/已创建任务/.test(document.querySelector('#ov-selected')?.textContent || '')`, 15000);
  const jobResult = await page.evaluate(`document.querySelector('#ov-selected .ov-result')?.textContent || ''`);
  check('overview: job dispatched via real POST /api/campus/org/jobs', /已创建任务（排队中）/.test(jobResult), jobResult);
  await page.waitFor(`/排队中/.test(document.getElementById('ov-selected').textContent)`, 15000);
  const taskText = await page.evaluate(`document.getElementById('ov-selected').textContent`);
  check('overview: minimal task summary shows queued state without task body', /排队中/.test(taskText) && !taskText.includes('请整理本周短视频素材清单'), '');
  await page.screenshot(path.join(SHOTS, '05-overview-job-dispatched.png'));

  // Chat tab: no desktop bridge -> unconnected, send disabled, no fake success.
  await clickSel(page, '[data-panel-view="chat"]');
  await page.waitFor(`/未连接|已连接/.test(document.getElementById('ov-selected').textContent)`, 15000);
  const chat = await page.evaluate(`({
    text: document.getElementById('ov-selected').textContent,
    sendDisabled: document.getElementById('ov-chat-send')?.disabled,
  })`);
  check('overview: chat shows desktop bridge not connected and disables send', /未连接/.test(chat.text) && chat.sendDisabled === true, chat.text.slice(chat.text.indexOf('对话'), chat.text.indexOf('对话') + 160));
  await page.screenshot(path.join(SHOTS, '06-overview-chat-unconnected.png'));

  // Pending hire member: dispatch blocked in UI.
  await clickSel(page, '#ov-nav [data-zone="talent"]');
  await page.waitFor(`window.__CAMPUS_OVERVIEW__.snapshot().zone === 'talent'`, 15000);
  await sleep(500);
  const talentSnap = await page.evaluate('window.__CAMPUS_OVERVIEW__.snapshot()');
  check('overview: talent zone shows 76 pending members only', talentSnap.zoneKind === 'talent' && talentSnap.counts.visiblePeople === 76, JSON.stringify(talentSnap.counts));
  await clickSel(page, '#ov-roster [data-member-id]');
  await page.waitFor(`Boolean(window.__CAMPUS_OVERVIEW__.snapshot().selectedOfficeKey)`, 15000);
  await clickSel(page, '[data-panel-view="job"]');
  await page.waitFor(`Boolean(document.getElementById('ov-job-form'))`, 10000);
  const pending = await page.evaluate(`({
    blocked: document.querySelector('#ov-selected .ov-block')?.textContent || '',
    submitDisabled: document.getElementById('ov-job-submit')?.disabled,
  })`);
  check('overview: pending-hire member dispatch is blocked in UI', /待聘（非在岗）：不能派活/.test(pending.blocked) && pending.submitDisabled === true, pending.blocked);
  await page.screenshot(path.join(SHOTS, '07-overview-pending-blocked.png'));

  // Enter member office from the pending panel link (stable office route -> org office detail -> 3D office).
  const officeHref = await page.evaluate(`document.querySelector('[data-open-profile]')?.getAttribute('href')`);
  const detailPage = await openStudio({ width: 1440, height: 900, url: HOST + officeHref });
  const detailReady = await detailPage.waitFor(`Boolean(document.querySelector('[data-enter-office3d]')) && !document.getElementById('office-view').hidden`, 30000);
  const detailLink = await detailPage.evaluate(`document.querySelector('[data-enter-office3d]')?.getAttribute('href') || ''`);
  check('office detail: /office/<key> page exposes the 3D office entry', detailReady && /^\/office3d\.html\?officeKey=muse_[0-9a-f]{24}$/.test(detailLink), detailLink);
  await detailPage.screenshot(path.join(SHOTS, '08a-office-detail.png'));
  await detailPage.close();
  const officePage = await openStudio({ width: 1440, height: 900, url: HOST + detailLink });
  const officeReady = await officePage.waitFor(`window.__MUSE_READY__ === true && !document.getElementById('officeDoorplate').hidden`, 30000);
  const door = await officePage.evaluate(`({
    name: document.getElementById('doorplateName').textContent,
    meta: document.getElementById('doorplateMeta').textContent,
    key: document.getElementById('doorplateKey').textContent,
    title: document.title,
  })`);
  check('office3d: single member office opens with doorplate and matching key', officeReady && detailLink.includes(door.key) && /待聘/.test(door.meta), JSON.stringify(door));
  await officePage.screenshot(path.join(SHOTS, '08-office3d-pending.png'));
  await officePage.close();

  // Bad office key fails closed (no fallback to Muse 10/13 sample).
  const badOffice = await openStudio({ width: 1440, height: 900, url: `${HOST}/office3d.html?officeKey=muse_000000000000000000000000` });
  const badOk = await badOffice.waitFor(`document.body.dataset.state === 'error' || /未找到|缺少|失败/.test(document.body.textContent)`, 20000);
  const badText = await badOffice.evaluate(`document.body.textContent.slice(0, 300)`);
  check('office3d: invalid office key fails closed with explicit message', badOk && !/Muse 10/.test(badText), badText.replace(/\s+/g, ' ').slice(0, 120));
  await badOffice.close();

  const unexpectedErrors = page.errors.filter(e => !/401/.test(e));
  check('overview: no unexpected console errors during desktop walkthrough', unexpectedErrors.length === 0, unexpectedErrors.slice(0, 3).join(' | '));
  await page.close();
}

// ---------------------------------------------------------------------------
// 2. Overview mobile 390x844
// ---------------------------------------------------------------------------
async function overviewMobile() {
  const page = await openStudio({ width: 390, height: 844, mobile: true, url: `${HOST}/campus-overview.html` });
  const ready = await page.waitFor(`window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot().state === 'ready'`, 40000);
  await sleep(700);
  const layout = await page.evaluate(`(() => {
    const scene = document.getElementById('scene').getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - innerWidth,
      sceneTop: scene.top, sceneHeight: scene.height, sceneBottom: scene.bottom,
      canvasVisible: document.getElementById('world').getBoundingClientRect().height > 100,
      navTop: document.getElementById('ov-nav').getBoundingClientRect().top,
      order: [...document.querySelectorAll('.ov-layout > *')].map(el => el.className),
    };
  })()`);
  check('mobile: overview boots ready', ready, '');
  check('mobile: no horizontal overflow at 390x844', layout.overflow <= 0, `overflow=${layout.overflow}`);
  check('mobile: 3D scene visible in first screen', layout.sceneTop < 844 && layout.sceneHeight > 150 && layout.canvasVisible, JSON.stringify({ top: Math.round(layout.sceneTop), h: Math.round(layout.sceneHeight) }));
  check('mobile: layout order is scene -> nav -> detail', /ov-stage-wrap/.test(layout.order[0]) && /ov-nav/.test(layout.order[1]) && /ov-detail/.test(layout.order[2]), layout.order.join(' | '));
  await page.screenshot(path.join(SHOTS, '09-overview-mobile.png'));
  check('mobile: no console errors', page.errors.length === 0, page.errors.slice(0, 2).join(' | '));
  await page.close();
}

// ---------------------------------------------------------------------------
// 3. Fixtures for meeting room flow (synthetic, isolated demo DB)
// ---------------------------------------------------------------------------
async function createFixtures() {
  const overview = await api('/api/campus/org/overview');
  const companyA = overview.companies[0];
  const companyB = overview.companies[1];
  const deptA = companyA.departments[0];
  const deptB = companyB.departments[0];
  const make = async (name, role, departmentId) => api('/api/campus/org/members', {
    method: 'POST', token: ADMIN,
    body: { providerId: 'muse', accountUuid: randomUUID(), name, role, departmentId },
  });
  const host = await make('E2E 主持经理（合成）', 'manager', deptA.id);
  const invitee = await make('E2E 受邀成员（合成）', 'employee', deptB.id);
  const bystander = await make('E2E 旁观员工（合成）', 'employee', deptA.id);
  return { host, invitee, bystander, deptA, deptB };
}

async function runTurn(member, instanceId, text) {
  await api('/api/office/worker/heartbeat', { method: 'POST', token: member.workerToken, body: { instanceId, presence: 'ready' } });
  // The scheduler's 5s sweep advances meetings and queues the next speaker turn.
  let job = null;
  for (let attempt = 0; attempt < 30 && !job; attempt += 1) {
    const claim = await api('/api/office/worker/claim', { method: 'POST', token: member.workerToken, body: { instanceId } });
    job = claim.job;
    if (!job) await sleep(500);
  }
  if (!job) throw new Error(`no meeting turn job for ${member.name}`);
  await api(`/api/office/worker/jobs/${job.id}/start`, {
    method: 'POST', token: member.workerToken,
    body: { leaseId: job.leaseId, leaseVersion: job.leaseVersion, instanceId },
  });
  await api(`/api/office/worker/jobs/${job.id}/complete`, {
    method: 'POST', token: member.workerToken,
    body: { leaseId: job.leaseId, leaseVersion: job.leaseVersion, instanceId, state: 'succeeded', result: text },
  });
}

async function enterMeetingToken(page, token, expectBadge = '身份已核对') {
  await setInput(page, '#member-token', token);
  await clickSel(page, '#token-form button[type="submit"]');
  await page.waitFor(`document.getElementById('identity-badge').textContent.trim() === ${JSON.stringify(expectBadge)}`, 20000);
}

// ---------------------------------------------------------------------------
// 4. Meeting room page: selection, invalid room, host create, invitee view, occupancy
// ---------------------------------------------------------------------------
async function meetingRoomFlow(fx) {
  // 4a. No token -> public view only.
  const pub = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a` });
  const pubReady = await pub.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await sleep(800);
  const pubState = await pub.evaluate(`({
    badge: document.getElementById('identity-badge').textContent.trim(),
    identity: document.getElementById('identity-state').textContent.trim(),
    list: document.getElementById('meeting-list').textContent.trim(),
    hostHidden: document.getElementById('host-panel').hidden,
    detailHidden: document.getElementById('meeting-detail-panel').hidden,
    sceneFallbackHidden: document.getElementById('scene-fallback').hidden,
    roomStatus: document.getElementById('room-status').textContent.trim(),
    title: document.getElementById('room-title').textContent.trim(),
    canvas: (() => { const r = document.getElementById('meeting-canvas').getBoundingClientRect(); return { w: r.width, h: r.height }; })(),
  })`);
  check('meeting-room: shared-a boots 3D room without token', pubReady && pubState.sceneFallbackHidden === true && pubState.canvas.w > 200 && pubState.canvas.h > 100, JSON.stringify({ canvas: pubState.canvas, fallbackHidden: pubState.sceneFallbackHidden }));
  check('meeting-room: unauthorized shows only public occupancy, no meeting content or host form', pubState.badge === '未授权' && pubState.hostHidden === true && pubState.detailHidden === true && !/跨组织|会议纪要/.test(pubState.list), JSON.stringify({ badge: pubState.badge, hostHidden: pubState.hostHidden }));
  check('meeting-room: room title and public status are shown', /共享会议室 A/.test(pubState.title) && /空闲|可用/.test(pubState.roomStatus), `${pubState.title} | ${pubState.roomStatus}`);
  await pub.screenshot(path.join(SHOTS, '10-meeting-room-public.png'));
  check('meeting-room: no console errors on public view', pub.errors.length === 0, pub.errors.slice(0, 2).join(' | '));
  await pub.close();

  // 4b. Room selection page without ?room.
  const select = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html` });
  const selectReady = await select.waitFor(`document.body.dataset.state === 'select'`, 30000);
  const cards = await select.evaluate(`[...document.querySelectorAll('#room-cards a, #room-cards button')].map(el => ({ href: el.getAttribute('href'), text: el.textContent.trim().slice(0, 30) }))`);
  check('meeting-room: selection page offers both rooms', selectReady && cards.some(c => /shared-a/.test(c.href || '')) && cards.some(c => /shared-b/.test(c.href || '')), JSON.stringify(cards));
  await select.screenshot(path.join(SHOTS, '11-meeting-room-select.png'));
  await select.close();

  // 4c. Invalid room explicit error, no 3D/meeting data.
  const invalid = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-x` });
  const invalidReady = await invalid.waitFor(`document.body.dataset.state === 'invalid'`, 30000);
  const invalidState = await invalid.evaluate(`({
    detail: document.getElementById('invalid-detail').textContent.trim(),
    roomViewHidden: document.getElementById('room-view').hidden,
    selectionHidden: document.getElementById('selection-view').hidden,
    text: document.body.textContent,
  })`);
  check('meeting-room: invalid room fails explicitly and hides 3D/meeting views', invalidReady && invalidState.roomViewHidden && invalidState.selectionHidden && /shared-x|未找到/.test(invalidState.detail || invalidState.text), invalidState.detail);
  await invalid.screenshot(path.join(SHOTS, '12-meeting-room-invalid.png'));
  await invalid.close();

  // 4d. Host manager: token -> identity, candidates -> create meeting via UI.
  const hostPage = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a` });
  await hostPage.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await enterMeetingToken(hostPage, fx.host.workerToken);
  await hostPage.waitFor(`!document.getElementById('host-panel').hidden`, 15000);
  await hostPage.waitFor(`document.getElementById('host-participants').options.length > 0 && !document.getElementById('create-meeting').disabled`, 30000);
  const hostState = await hostPage.evaluate(`({
    identity: document.getElementById('identity-state').textContent.trim(),
    candidates: document.getElementById('candidate-state').textContent.trim(),
    optionCount: document.getElementById('host-participants').options.length,
    roomValue: document.getElementById('host-room').value,
    scopeValue: document.getElementById('host-scope').value,
  })`);
  check('meeting-room: manager token verifies identity and unlocks host panel', /E2E 主持经理/.test(hostState.identity) && hostState.optionCount > 0, hostState.identity);
  check('meeting-room: candidates loaded from paginated directory, room defaults to shared-a', hostState.optionCount > 10 && hostState.roomValue === 'shared-a' && /跨组织范围/.test(hostState.candidates), hostState.candidates.slice(0, 80));
  await hostPage.evaluate(`(() => {
    const sel = document.getElementById('host-participants');
    for (const opt of sel.options) opt.selected = opt.value === ${JSON.stringify(fx.invitee.memberId)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const form = document.getElementById('host-form');
    const set = (name, value) => { const el = form.elements.namedItem(name); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
    set('title', 'E2E 跨组织内容协作会');
    set('agenda', '确认跨品牌排期、直属配合与本周交付节点。');
  })()`);
  await clickSel(hostPage, '#create-meeting');
  await hostPage.waitFor(`/会议已召开/.test(document.getElementById('notice').textContent)`, 20000);
  await hostPage.waitFor(`!document.getElementById('meeting-detail-panel').hidden && /E2E 跨组织内容协作会/.test(document.getElementById('meeting-detail').textContent)`, 20000);
  const created = await hostPage.evaluate(`({
    notice: document.getElementById('notice').textContent.trim(),
    detail: document.getElementById('meeting-detail').textContent.slice(0, 500),
  })`);
  check('meeting-room: host creates cross-org meeting in shared-a via UI', /会议已召开/.test(created.notice) && /E2E 跨组织内容协作会/.test(created.detail) && /确认跨品牌排期/.test(created.detail), created.notice);
  await hostPage.waitFor(`/占用|进行中/.test(document.getElementById('room-status').textContent)`, 12000);
  const roomStatus = await hostPage.evaluate(`document.getElementById('room-status').textContent.trim()`);
  check('meeting-room: public room status switches to occupied', /占用|进行中/.test(roomStatus), roomStatus);
  await hostPage.screenshot(path.join(SHOTS, '13-meeting-room-host-created.png'));

  // Get the created meeting id (host token).
  const list = await api('/api/campus/org/meetings', { token: fx.host.workerToken });
  const meeting = list.meetings.find(m => m.title === 'E2E 跨组织内容协作会');
  check('meeting-room: meeting listed for host with explicit invite', Boolean(meeting) && meeting.participants.some(p => p.memberId === fx.invitee.memberId), meeting ? `id=${meeting.id.slice(0, 8)} participants=${meeting.participants.length}` : 'missing');

  // Public view while the meeting is active shows occupancy but never the title/agenda.
  const pubBusy = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a` });
  await pubBusy.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await pubBusy.waitFor(`/占用|进行中/.test(document.getElementById('room-status').textContent)`, 12000);
  const busyState = await pubBusy.evaluate(`({
    status: document.getElementById('room-status').textContent.trim(),
    body: document.body.textContent,
  })`);
  check('meeting-room: occupied public view shows occupancy without leaking content', /占用|进行中/.test(busyState.status) && !/E2E 跨组织内容协作会/.test(busyState.body) && !/纪要：乙品牌周四交素材/.test(busyState.body), busyState.status);
  await pubBusy.close();

  // Run the real four-turn meeting (host open -> invitee report -> invitee discuss -> host minutes).
  const turns = [
    [fx.host, 'e2e-device-host', '开场：确认本次跨组织会议目标与交付节点。'],
    [fx.invitee, 'e2e-device-invitee', '成员汇报：乙品牌排期已确认，素材周四可交。'],
    [fx.invitee, 'e2e-device-invitee', '成员讨论：需要直属补充二次剪辑与字幕。'],
    [fx.host, 'e2e-device-host', '纪要：乙品牌周四交素材，直属周五前完成二次剪辑与字幕。'],
  ];
  for (const [member, device, text] of turns) await runTurn(member, device, text);

  // Host refreshes detail and sees finished meeting + minutes.
  await clickSel(hostPage, '#refresh-meetings');
  await hostPage.waitFor(`/纪要：乙品牌周四交素材/.test(document.getElementById('meeting-detail').textContent)`, 20000);
  const hostDetail = await hostPage.evaluate(`document.getElementById('meeting-detail').textContent`);
  check('meeting-room: host sees real turns and final minutes after workers complete', /开场：确认本次跨组织会议目标/.test(hostDetail) && /成员汇报：乙品牌排期已确认/.test(hostDetail) && /纪要：乙品牌周四交素材/.test(hostDetail), '');
  await hostPage.screenshot(path.join(SHOTS, '14-meeting-room-finished.png'));
  check('meeting-room: no console errors on host flow', hostPage.errors.length === 0, hostPage.errors.slice(0, 2).join(' | '));
  await hostPage.close();

  // 4e. Invitee sees the same meeting, turns and minutes; no host panel.
  const inviteePage = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a` });
  await inviteePage.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await enterMeetingToken(inviteePage, fx.invitee.workerToken);
  await inviteePage.waitFor(`document.querySelectorAll('#meeting-list [data-meeting-id]').length > 0`, 15000);
  await clickSel(inviteePage, '#meeting-list [data-meeting-id]');
  await inviteePage.waitFor(`/纪要：乙品牌周四交素材/.test(document.getElementById('meeting-detail').textContent)`, 15000);
  const inviteeState = await inviteePage.evaluate(`({
    identity: document.getElementById('identity-state').textContent.trim(),
    detail: document.getElementById('meeting-detail').textContent,
    hostHidden: document.getElementById('host-panel').hidden,
    turns: document.querySelectorAll('#meeting-detail .mr-turn').length,
    minutes: document.querySelector('#meeting-detail .mr-minutes-text')?.textContent || '',
  })`);
  check('meeting-room: invited member sees same meeting turns and minutes', /E2E 受邀成员/.test(inviteeState.identity) && inviteeState.turns === 4 && /纪要：乙品牌周四交素材/.test(inviteeState.minutes), `turns=${inviteeState.turns} minutes=${inviteeState.minutes.slice(0, 30)}`);
  check('meeting-room: invited employee cannot host (host panel hidden)', inviteeState.hostHidden === true, '');
  await inviteePage.screenshot(path.join(SHOTS, '15-meeting-room-invitee-view.png'));
  check('meeting-room: no console errors on invitee flow', inviteePage.errors.length === 0, inviteePage.errors.slice(0, 2).join(' | '));
  await inviteePage.close();

  // 4f. Uninvited colleague cannot see the meeting content.
  const bystanderPage = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a` });
  await bystanderPage.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await enterMeetingToken(bystanderPage, fx.bystander.workerToken);
  await sleep(600);
  const bystanderState = await bystanderPage.evaluate(`({
    list: document.getElementById('meeting-list').textContent,
    detailHidden: document.getElementById('meeting-detail-panel').hidden,
    body: document.body.textContent,
  })`);
  check('meeting-room: uninvited member sees no meeting content', !/E2E 跨组织内容协作会/.test(bystanderState.body) && !/纪要：乙品牌周四交素材/.test(bystanderState.body) && bystanderState.detailHidden === true, bystanderState.list.replace(/\s+/g, ' ').slice(0, 80));
  await bystanderPage.close();

  // 4g. Invalid worker token fails closed.
  const badTokenPage = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a` });
  await badTokenPage.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await enterMeetingToken(badTokenPage, 'f'.repeat(64), '身份未通过');
  const badTokenState = await badTokenPage.evaluate(`({
    identity: document.getElementById('identity-state').textContent,
    list: document.getElementById('meeting-list').textContent,
    hostHidden: document.getElementById('host-panel').hidden,
  })`);
  check('meeting-room: invalid worker token fails closed without meeting data', /未通过|401|unauthorized|无效|凭证/i.test(badTokenState.identity) && !/E2E 跨组织内容协作会/.test(badTokenState.list) && badTokenState.hostHidden === true, badTokenState.identity.slice(0, 80));
  await badTokenPage.close();

  // 4h. After the meeting finishes, the public room becomes free again.
  const afterFinish = await openStudio({ width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a` });
  await afterFinish.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await afterFinish.waitFor(`/空闲|可用/.test(document.getElementById('room-status').textContent)`, 12000);
  const freeStatus = await afterFinish.evaluate(`document.getElementById('room-status').textContent.trim()`);
  check('meeting-room: finished meeting frees the public room', /空闲|可用/.test(freeStatus), freeStatus);
  await afterFinish.close();
}

// ---------------------------------------------------------------------------
// 5. Failure / offline states
// ---------------------------------------------------------------------------
async function failureStates() {
  const overview = await openStudio({
    width: 1440, height: 900, url: `${HOST}/campus-overview.html`,
    beforeNavigate: async (cdp) => {
      await cdp.send('Network.enable');
      await cdp.send('Network.setBlockedURLs', { urls: ['*/api/campus/*'] });
    },
  });
  const errored = await overview.waitFor(`document.body.dataset.state === 'error'`, 20000);
  const errorState = await overview.evaluate(`({
    errorHidden: document.getElementById('error').hidden,
    text: document.getElementById('error-text').textContent.trim(),
    labels: document.querySelectorAll('#labels .member-label').length,
    roster: document.querySelectorAll('#ov-roster [data-member-id]').length,
  })`);
  check('overview: API failure shows explicit error and no fake members', errored && errorState.errorHidden === false && errorState.labels === 0 && errorState.roster === 0 && errorState.text.length > 0, errorState.text.slice(0, 90));
  await overview.screenshot(path.join(SHOTS, '16-overview-load-failed.png'));
  await overview.close();

  const room = await openStudio({
    width: 1440, height: 900, url: `${HOST}/campus-meeting-room.html?room=shared-a`,
    beforeNavigate: async (cdp) => {
      await cdp.send('Network.enable');
      await cdp.send('Network.setBlockedURLs', { urls: ['*/api/campus/*'] });
    },
  });
  await sleep(2500);
  const roomState = await room.evaluate(`({
    state: document.body.dataset.state,
    badge: document.getElementById('identity-badge').textContent.trim(),
    connection: document.getElementById('connection').textContent.trim(),
    hostHidden: document.getElementById('host-panel').hidden,
    detailHidden: document.getElementById('meeting-detail-panel').hidden,
    body: document.body.textContent,
  })`);
  check('meeting-room: API failure fails closed (no meeting content, no host form, connection message)', roomState.state === 'room' && roomState.badge === '未授权' && roomState.hostHidden && roomState.detailHidden && !/E2E 跨组织内容协作会/.test(roomState.body), `connection=${roomState.connection.slice(0, 60)}`);
  await room.screenshot(path.join(SHOTS, '17-meeting-room-offline.png'));
  await room.close();
}

// ---------------------------------------------------------------------------
// 6. Mobile meeting room
// ---------------------------------------------------------------------------
async function meetingRoomMobile() {
  const page = await openStudio({ width: 390, height: 844, mobile: true, url: `${HOST}/campus-meeting-room.html?room=shared-b` });
  const ready = await page.waitFor(`document.body.dataset.state === 'room'`, 30000);
  await sleep(800);
  const layout = await page.evaluate(`(() => {
    const r = document.getElementById('meeting-canvas').getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - innerWidth,
      canvas: { top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      title: document.getElementById('room-title').textContent.trim(),
      badge: document.getElementById('identity-badge').textContent.trim(),
    };
  })()`);
  check('mobile: meeting room boots without horizontal overflow', ready && layout.overflow <= 0, `overflow=${layout.overflow}`);
  check('mobile: meeting room 3D canvas visible and room B labeled', layout.canvas.h > 120 && /共享会议室 B/.test(layout.title) && layout.badge === '未授权', JSON.stringify(layout));
  await page.screenshot(path.join(SHOTS, '18-meeting-room-mobile.png'));
  await page.close();
}

// ---------------------------------------------------------------------------
// 7. Cloud Muse chat jump: embedded desktop-style iframe + desktop-bridge path
// ---------------------------------------------------------------------------
async function cloudChatEmbedded() {
  const page = await openStudio({ width: 1440, height: 900, url: `${HOST}/test/embed-harness.html` });
  const ready = await page.waitFor(`(() => { const f = document.getElementById('campus'); const w = f && f.contentWindow; const s = w && w.__CAMPUS_OVERVIEW__ && w.__CAMPUS_OVERVIEW__.snapshot(); return Boolean(s && s.state === 'ready' && s.counts && s.counts.rendered > 0); })()`, 40000);
  check('cloud-chat(embed): campus overview boots inside the desktop-style iframe', ready, ready ? '' : page.errors.slice(0, 3).join(' | '));
  const member = await page.evaluate(`(() => {
    const d = document.getElementById('campus').contentDocument;
    const b = d.querySelector('#ov-roster [data-member-id]');
    if (!b) return null;
    b.click();
    return { id: b.dataset.memberId, key: b.dataset.officeKey };
  })()`);
  check('cloud-chat(embed): click member opens the operation panel first', Boolean(member), JSON.stringify(member));
  await page.waitFor(`(() => { const d = document.getElementById('campus').contentDocument; return Boolean(d.querySelector('[data-panel-view="chat"]')); })()`, 10000);
  await page.evaluate(`(() => { document.getElementById('campus').contentDocument.querySelector('[data-panel-view="chat"]').click(); })()`);
  await page.waitFor(`(() => { const d = document.getElementById('campus').contentDocument; return Boolean(d.querySelector('[data-open-cloud-chat]')); })()`, 10000);
  const chatUi = await page.evaluate(`(() => {
    const d = document.getElementById('campus').contentDocument;
    const el = d.getElementById('ov-selected');
    return {
      text: el.textContent,
      hasOptional: Boolean(el.querySelector('.ov-chat-optional')),
      hasButton: /打开云端 Muse 对话页/.test(el.textContent),
    };
  })()`);
  check('cloud-chat(embed): 对话 tab leads with 打开云端 Muse 对话页 and keeps single-chat optional', chatUi.hasButton && chatUi.hasOptional && /不是在园区里直接给它发命令/.test(chatUi.text), '');
  await page.screenshot(path.join(SHOTS, '19-cloud-chat-panel.png'));

  // Without operator credential the click is rejected locally, no request is posted.
  await page.evaluate(`(() => { document.getElementById('campus').contentDocument.querySelector('[data-open-cloud-chat]').click(); })()`);
  await page.waitFor(`(() => { const d = document.getElementById('campus').contentDocument; return /请先填写操作者凭证/.test(d.getElementById('ov-selected').textContent); })()`, 10000);
  const beforeMsg = await page.evaluate(`window.__OPEN_ACCOUNT_MESSAGES__.length`);
  check('cloud-chat(embed): requires operator credential before requesting the desktop', beforeMsg === 0, `messages=${beforeMsg}`);

  // Verify owner token inside the iframe, then click again -> postMessage reaches the parent.
  await page.evaluate(`(() => {
    const f = document.getElementById('campus');
    const d = f.contentDocument;
    const w = f.contentWindow;
    const el = d.getElementById('ov-operator-token');
    const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set;
    setter.call(el, ${JSON.stringify(ADMIN)});
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
    d.getElementById('ov-operator-verify').click();
  })()`);
  await page.waitFor(`(() => { const w = document.getElementById('campus').contentWindow; return w.__CAMPUS_OVERVIEW__.snapshot().operatorKind === 'owner'; })()`, 12000);
  await page.evaluate(`(() => { document.getElementById('campus').contentDocument.querySelector('[data-open-cloud-chat]').click(); })()`);
  await page.waitFor(`window.__OPEN_ACCOUNT_MESSAGES__.length > 0`, 12000);
  const messages = await page.evaluate(`window.__OPEN_ACCOUNT_MESSAGES__`);
  const binding = await api(`/api/campus/org/offices/${member.key}/account-binding`, { token: ADMIN });
  check('cloud-chat(embed): parent receives mcc:open-account with the exact bound account', messages.length === 1 && messages[0].providerId === 'muse' && messages[0].accountUuid === binding.accountUuid, JSON.stringify({ providerId: messages[0]?.providerId, matches: messages[0]?.accountUuid === binding.accountUuid }));
  await page.waitFor(`(() => { const d = document.getElementById('campus').contentDocument; return /已请求桌面端切换/.test(d.getElementById('ov-selected').textContent); })()`, 10000);
  check('cloud-chat(embed): panel reports the desktop request honestly (no fake opened state)', await page.evaluate(`/已请求桌面端切换/.test(document.getElementById('campus').contentDocument.getElementById('ov-selected').textContent)`), '');
  await page.screenshot(path.join(SHOTS, '20-cloud-chat-requested.png'));
  await page.close();
}

async function cloudChatBridge() {
  const overview = await api('/api/campus/org/overview');
  const dept = overview.companies[0].departments[0];
  const member = await api('/api/campus/org/members', {
    method: 'POST', token: ADMIN,
    body: { providerId: 'muse', accountUuid: randomUUID(), name: 'E2E 云端对话成员（合成）', role: 'employee', departmentId: dept.id },
  });
  const instanceId = `e2e-open-bridge-${member.memberId.slice(0, 8)}`;
  const bridge = { claimed: [], opened: [], running: true };
  const loop = (async () => {
    try {
      await api('/api/campus/org/chat/bridge/presence', { method: 'POST', token: member.workerToken, body: { instanceId } });
      while (bridge.running) {
        try {
          const claim = await api('/api/campus/org/chat/bridge/open/claim', { method: 'POST', token: member.workerToken, body: { instanceId, limit: 1 } });
          for (const item of claim.items || []) {
            bridge.claimed.push(item.id);
            await api(`/api/campus/org/chat/bridge/open/complete/${item.id}`, { method: 'POST', token: member.workerToken, body: { instanceId, state: 'opened' } });
            bridge.opened.push(item.id);
          }
        } catch { /* keep polling */ }
        await sleep(400);
      }
    } catch { /* fixture failure is reported by the assertions below */ }
  })();
  try {
    const url = `${HOST}/campus-overview.html?zone=department:${dept.id}&member=${member.officeKey}`;
    const page = await openStudio({ width: 1440, height: 900, url });
    const ready = await page.waitFor(`(() => { const s = window.__CAMPUS_OVERVIEW__ && window.__CAMPUS_OVERVIEW__.snapshot(); return Boolean(s && s.state === 'ready' && s.counts && s.counts.rendered > 0 && s.selectedOfficeKey === ${JSON.stringify(member.officeKey)}); })()`, 40000);
    check('cloud-chat(bridge): deep link opens the target member panel', ready, '');
    await clickSel(page, '[data-panel-view="chat"]');
    await page.waitFor(`Boolean(document.querySelector('[data-open-cloud-chat]'))`, 10000);
    await setInput(page, '#ov-operator-token', ADMIN);
    await clickSel(page, '#ov-operator-verify');
    await page.waitFor(`window.__CAMPUS_OVERVIEW__.snapshot().operatorKind === 'owner'`, 12000);
    await clickSel(page, '[data-open-cloud-chat]');
    await page.waitFor(`/桌面端已打开该成员的云端 Muse 对话页/.test(document.getElementById('ov-selected').textContent)`, 25000);
    const panelText = await page.evaluate(`document.getElementById('ov-selected').textContent`);
    check('cloud-chat(bridge): standalone page asks the target desktop bridge and shows opened only after confirmation', /桌面端已打开该成员的云端 Muse 对话页/.test(panelText) && bridge.opened.length === 1 && bridge.claimed.length === 1, JSON.stringify({ claimed: bridge.claimed.length, opened: bridge.opened.length }));
    await page.screenshot(path.join(SHOTS, '21-cloud-chat-bridge-opened.png'));

    // A member without a running desktop bridge gets an explicit offline guidance, never success.
    const other = await page.evaluate(`(() => { const b = [...document.querySelectorAll('#ov-roster [data-member-id]')].find(x => x.dataset.officeKey !== ${JSON.stringify(member.officeKey)}); if (!b) return null; b.click(); return b.dataset.officeKey; })()`);
    check('cloud-chat(bridge): can select another member for the offline path', Boolean(other), String(other));
    await clickSel(page, '[data-panel-view="chat"]');
    await page.waitFor(`Boolean(document.querySelector('[data-open-cloud-chat]'))`, 10000);
    await clickSel(page, '[data-open-cloud-chat]');
    await page.waitFor(`/桌面端未连接/.test(document.getElementById('ov-selected').textContent)`, 15000);
    check('cloud-chat(bridge): offline bridge shows explicit guidance instead of fake success', await page.evaluate(`/桌面端未连接/.test(document.getElementById('ov-selected').textContent)`), '');
    await page.close();
  } finally {
    bridge.running = false;
    await loop;
  }
}

async function main() {
  const mode = process.argv[2] || 'all';
  if (mode === 'overview' || mode === 'all') {
    await overviewDesktop();
    await overviewMobile();
  }
  if (mode === 'meeting' || mode === 'all') {
    const fx = await createFixtures();
    await meetingRoomFlow(fx);
  }
  if (mode === 'failure' || mode === 'all') await failureStates();
  if (mode === 'mobile' || mode === 'all') await meetingRoomMobile();
  if (mode === 'cloudchat' || mode === 'all') {
    await cloudChatEmbedded();
    await cloudChatBridge();
  }
  console.log(`\n${failed === 0 ? 'ALL PASS' : 'FAILED'}  ${results.filter(r => r.ok).length}/${results.length}`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error('WALKTHROUGH ERROR:', error);
  process.exit(1);
});
