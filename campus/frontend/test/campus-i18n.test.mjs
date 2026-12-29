/**
 * English overview entry contract tests.
 *
 * Run directly:
 *   node campus/frontend/test/campus-i18n.test.mjs
 *
 * Uses only synthetic directory data; no real accounts, credentials, browser
 * permissions or network are involved.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CAMPUS_OVERVIEW_STATIC_EN,
  applyCampusOverviewStaticI18n,
  createCampusI18n,
  normalizeCampusLang,
  resolveCampusLang,
} from '../campus-i18n.js';
import {
  buildCampusDeepLink,
  buildCampusLayout,
  memberStatusInfo,
  memberStatusLegend,
  parseCampusDeepLink,
} from '../campus-overview-core.js';
import { buildCampusFloors } from '../campus-floors.js';
import { cloudAssistantView, cloudSourceLabel, cloudStatusLabel } from '../cloud-assistant-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(frontendDir, 'campus-overview.html'), 'utf8');

function officeKey(index) {
  return `muse_${String(index).padStart(24, '0')}`;
}

function member(index, overrides = {}) {
  const key = officeKey(index);
  return {
    memberId: `member-${index}`,
    officeKey: key,
    officeRoute: `/office/${key}`,
    displayName: `Real Employee ${index}`,
    providerId: 'muse',
    role: 'employee',
    enabled: true,
    status: 'offline',
    available: false,
    inTalentPool: false,
    companyId: null,
    companyName: null,
    departmentId: null,
    departmentName: null,
    ...overrides,
  };
}

function englishDirectory() {
  const manager = {
    memberId: 'm-manager',
    officeKey: officeKey(1),
    officeRoute: `/office/${officeKey(1)}`,
    displayName: 'Real Manager',
    providerId: 'muse',
  };
  const directHead = {
    memberId: 'm-direct',
    officeKey: officeKey(2),
    officeRoute: `/office/${officeKey(2)}`,
    displayName: 'Real Direct Lead',
    providerId: 'muse',
  };
  const employee = member(3, {
    companyId: 'c-real',
    companyName: 'RealCo',
    departmentId: 'd-real',
    departmentName: 'Real Department',
    placementDepartmentId: 'd-real',
    zoneKey: 'department:d-real',
    departmentZoneKey: 'department:d-real',
    companyZoneKey: 'company:c-real',
  });
  const talent = member(4, {
    inTalentPool: true,
    placement: 'talent',
    zoneKey: 'talent',
    departmentZoneKey: null,
    companyZoneKey: null,
  });
  return {
    companies: [{
      id: 'c-real',
      name: 'RealCo',
      manager,
      departments: [{
        id: 'd-real',
        name: 'Real Department',
        companyId: 'c-real',
        companyName: 'RealCo',
        kind: 'brand',
        head: null,
        heads: [],
      }],
    }],
    directDepartments: [{
      id: 'd-direct',
      name: 'Real Direct Department',
      companyId: null,
      kind: 'direct',
      head: directHead,
      heads: [directHead],
    }],
    employees: [employee],
    talentPool: [talent],
    departments: [
      { id: 'd-real', name: 'Real Department', companyId: 'c-real', companyName: 'RealCo', kind: 'brand' },
      { id: 'd-direct', name: 'Real Direct Department', companyId: null, companyName: null, kind: 'direct' },
    ],
    totals: { members: 1, employees: 1, talentPool: 1, companies: 1, departments: 2 },
    overview: { direct: { manager: null } },
  };
}

test('language parameter resolves English while preserving Chinese default', () => {
  assert.equal(normalizeCampusLang('en'), 'en');
  assert.equal(normalizeCampusLang('en-US'), 'en');
  assert.equal(normalizeCampusLang('zh'), 'zh-CN');
  assert.equal(normalizeCampusLang(''), 'zh-CN');
  assert.equal(normalizeCampusLang('fr'), 'zh-CN');
  assert.equal(resolveCampusLang('?lang=en'), 'en');
  assert.equal(resolveCampusLang('?language=en-GB&zone=direct'), 'en');
  assert.equal(resolveCampusLang('?zone=direct'), 'zh-CN');
  assert.equal(createCampusI18n('en').pick('中文', 'English'), 'English');
  assert.equal(createCampusI18n('zh-CN').pick('中文', 'English'), '中文');
});

test('every static English key used by the overview HTML exists', () => {
  const keys = new Set();
  for (const match of html.matchAll(/data-i18n="([^"]+)"/g)) keys.add(match[1]);
  for (const match of html.matchAll(/data-i18n-attr="([^"]+)"/g)) {
    for (const part of match[1].split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) keys.add(part.slice(eq + 1).trim());
    }
  }
  assert.ok(keys.size > 20, 'HTML should carry static i18n keys');
  for (const key of keys) {
    assert.equal(typeof CAMPUS_OVERVIEW_STATIC_EN[key], 'string', `missing English static key: ${key}`);
    assert.ok(CAMPUS_OVERVIEW_STATIC_EN[key].trim().length > 0, `empty English static key: ${key}`);
  }
});

test('static English application updates real-looking text and attributes without touching data names', () => {
  const textEl = {
    attrs: {},
    textContent: '中文',
    getAttribute(name) { return this.attrs[name] ?? null; },
    setAttribute(name, value) { this.attrs[name] = value; },
  };
  const attrEl = {
    attrs: {},
    getAttribute(name) { return this.attrs[name] ?? null; },
    setAttribute(name, value) { this.attrs[name] = value; },
  };
  const titleEl = {
    textContent: '中文标题',
    getAttribute(name) { return this.attrs?.[name] ?? null; },
    setAttribute(name, value) { (this.attrs ||= {})[name] = value; },
  };
  textEl.attrs['data-i18n'] = 'pageTitle';
  attrEl.attrs['data-i18n-attr'] = 'title=refreshTitle;aria-label=finderInputAria';
  titleEl.attrs = { 'data-i18n': 'pageTitle' };
  const doc = {
    title: '',
    documentElement: { setAttribute() {} },
    body: { setAttribute() {} },
    querySelector() { return null; },
    querySelectorAll(selector) {
      if (selector === '[data-i18n]') return [titleEl];
      if (selector === '[data-i18n-attr]') return [attrEl];
      return [];
    },
  };
  applyCampusOverviewStaticI18n(createCampusI18n('en'), doc);
  assert.equal(doc.title, '3D Staff Overview · Muse Creative Campus');
  assert.equal(titleEl.textContent, '3D Staff Overview');
  assert.equal(attrEl.attrs.title, CAMPUS_OVERVIEW_STATIC_EN.refreshTitle);
  assert.equal(attrEl.attrs['aria-label'], CAMPUS_OVERVIEW_STATIC_EN.finderInputAria);
});

test('English floor, room, door-sign and zone labels translate UI copy but keep real names verbatim', () => {
  const directory = englishDirectory();
  const floors = buildCampusFloors(directory, { lang: 'en' });
  assert.deepEqual(floors.map(floor => floor.name), ['Public Floor', 'RealCo', 'Group Direct Floor']);
  assert.equal(floors[0].subtitle, 'Talent Market · Shared Meeting Area · Shared Account Station');
  assert.equal(floors[0].features.find(feature => feature.key === 'talent').label, 'Talent Market');
  assert.equal(floors[0].features.find(feature => feature.key === 'meeting').label, 'Shared Meeting Area');
  assert.equal(floors[0].features.find(feature => feature.key === 'account_station').label, 'Shared Account Station');
  assert.equal(floors[1].managerRoom.title, 'Company Manager Office');
  assert.equal(floors[1].managerRoom.displayName, 'Real Manager');
  assert.equal(floors[1].departments[0].name, 'Real Department');
  assert.equal(floors[2].managerRoom.title, 'Direct Coordination Office');
  assert.equal(floors[2].departments[0].name, 'Real Direct Department');

  const layout = buildCampusLayout(directory, { lang: 'en' });
  assert.equal(layout.floors[0].sign.title, 'Public Floor');
  assert.equal(layout.floors[0].sign.subtitle, 'Talent Market / Shared Meeting Area / Shared Account Station');
  assert.equal(layout.rooms.find(room => room.id === 'talent').name, 'Talent Market');
  assert.equal(layout.rooms.find(room => room.id === 'talent').sign.title, 'Talent Market');
  assert.equal(layout.rooms.find(room => room.id === 'd-real').name, 'Real Department');
  assert.equal(layout.rooms.find(room => room.id === 'd-real').sign.title, 'Real Department');
  assert.equal(layout.rooms.find(room => room.roomType === 'manager' && room.companyId === 'c-real').name, 'Company Manager Office');
  assert.equal(layout.rooms.find(room => room.id === 'd-direct').name, 'Real Direct Department');
  assert.equal(layout.zones.get('all').name, 'All Staff Overview');
  assert.equal(layout.zones.get('public').name, 'Public Floor');
  assert.equal(layout.zones.get('direct').name, 'Group Direct');
  assert.equal(layout.zones.get('talent').name, 'Talent Market');
  assert.equal(layout.zones.get('meeting').name, 'Shared Meeting Area');
  assert.equal(layout.people.find(person => person.memberId === 'member-3').name, 'Real Employee 3');
});

test('English status taxonomy, deep links and cloud labels are complete', () => {
  const base = { memberId: 'm1', officeKey: officeKey(1), enabled: true, inTalentPool: false, providerId: 'muse' };
  assert.equal(memberStatusInfo({ ...base, status: 'ready', available: true }, 'en').label, 'Online · Idle');
  assert.equal(memberStatusInfo({ ...base, status: 'ready', available: false }, 'en').label, 'Online');
  assert.equal(memberStatusInfo({ ...base, status: 'busy' }, 'en').label, 'Busy');
  assert.equal(memberStatusInfo({ ...base, status: 'leased' }, 'en').label, 'Busy · Assigned');
  assert.equal(memberStatusInfo({ ...base, status: 'running' }, 'en').label, 'Running');
  assert.equal(memberStatusInfo({ ...base, status: 'uncertain' }, 'en').label, 'Needs verification');
  assert.equal(memberStatusInfo({ ...base, status: 'offline' }, 'en').label, 'Offline / Unknown');
  assert.equal(memberStatusInfo({ ...base, enabled: false, status: 'ready' }, 'en').label, 'Disabled');
  assert.equal(memberStatusInfo({ ...base, inTalentPool: true, status: 'ready' }, 'en').label, 'Open Candidate');
  assert.deepEqual(memberStatusLegend('en').map(item => item.label), [
    'Online · Idle', 'Online', 'Busy / Running', 'Needs verification',
    'Offline / Unknown', 'Disabled', 'Open Candidate',
  ]);
  assert.match(parseCampusDeepLink('?zone=bogus', { lang: 'en' }).zoneError, /Unknown zone/);
  assert.match(parseCampusDeepLink('?member=bad', { lang: 'en' }).memberError, /Invalid member/);
  assert.match(parseCampusDeepLink('?panel=bad', { lang: 'en' }).panelError, /Invalid panel/);
  const key = officeKey(9);
  const link = buildCampusDeepLink({ zone: 'department:d1', memberKey: key, panel: 'job', lang: 'en' });
  assert.match(link, /lang=en/);
  assert.match(link, /zone=department%3Ad1/);
  assert.match(link, new RegExp(`member=${key}`));
  assert.match(link, /panel=job/);
  assert.equal(buildCampusDeepLink({ zone: 'all', memberKey: key, panel: 'job' }), `/campus-overview.html?member=${key}&panel=job`);
  assert.equal(cloudSourceLabel('cloud-assistant', 'en'), 'Muse cloud assistant message (read-only sync)');
  assert.equal(cloudStatusLabel('not_synced', 'en'), 'Assistant message not synced yet');
  assert.equal(cloudAssistantView({ accountLinked: false }, null, { lang: 'en' }).statusLabel, 'No Muse account linked');
  const view = cloudAssistantView({}, { status: 'not_synced', reason: 'never_synced' }, { lang: 'en' });
  assert.equal(view.statusLabel, 'Assistant message not synced yet');
  assert.match(view.detail, /Sync latest assistant message/);
});
