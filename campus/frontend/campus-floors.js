// Pure floor model for the campus overview. Floors are derived ONLY from the
// already-loaded organization directory (companies, direct departments,
// employees, talent pool) — this creates no second member store and never
// infers roles from company / person names. Manager rooms only link to the
// actual designated company manager or existing direct-department heads.

import { campusPick, normalizeCampusLang } from './campus-i18n.js';

export const PUBLIC_ZONE = 'public';

// Presentation-only preferred order for the current demo brands. Any new or
// renamed brand not in this list still gets its own floor after these entries,
// in directory order, before the direct floor.
export const PREFERRED_COMPANY_FLOOR_ORDER = Object.freeze([
  'TechCircuit',
  'TechCypress',
  'TechBalsam',
]);

const OFFICE_KEY_RE = /^muse_[0-9a-f]{24}$/;
const isValidOfficeKey = value => typeof value === 'string' && OFFICE_KEY_RE.test(value);

function personRef(person, department = null, lang = 'zh-CN') {
  if (!person || !isValidOfficeKey(person.officeKey)) return null;
  return {
    memberId: person.memberId ?? null,
    officeKey: person.officeKey,
    officeRoute: typeof person.officeRoute === 'string' && person.officeRoute.startsWith('/office/')
      ? person.officeRoute
      : `/office/${person.officeKey}`,
    displayName: person.displayName || campusPick(lang, '未命名成员', 'Unnamed Member'),
    providerId: person.providerId || 'muse',
    ...(department ? { departmentId: department.id, departmentName: department.name } : {}),
  };
}

function managerRoomForCompany(company, lang = 'zh-CN') {
  const manager = personRef(company.manager, null, lang);
  if (!manager) {
    return {
      kind: 'company_manager',
      title: campusPick(lang, '公司经理室', 'Company Manager Office'),
      vacant: true,
      note: campusPick(lang, '未指定公司经理', 'No company manager assigned'),
      source: 'company.manager',
    };
  }
  return {
    kind: 'company_manager',
    title: campusPick(lang, '公司经理室', 'Company Manager Office'),
    vacant: false,
    ...manager,
    source: 'company.manager',
  };
}

function managerRoomForDirect(directory, directDepartments, lang = 'zh-CN') {
  const directManager = personRef(directory?.overview?.direct?.manager, null, lang);
  if (directManager) {
    return {
      kind: 'direct_manager',
      title: campusPick(lang, '直属负责人办公室', 'Direct Manager Office'),
      vacant: false,
      ...directManager,
      source: 'direct.manager',
    };
  }
  const links = [];
  const seen = new Set();
  for (const department of directDepartments) {
    const heads = Array.isArray(department.heads)
      ? department.heads
      : (department.head ? [department.head] : []);
    for (const head of heads) {
      const ref = personRef(head, department, lang);
      if (!ref) continue;
      const key = ref.memberId || ref.officeKey;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push(ref);
    }
  }
  if (!links.length) {
    return {
      kind: 'direct_coordination',
      title: campusPick(lang, '直属统筹办公室', 'Direct Coordination Office'),
      vacant: true,
      note: campusPick(lang, '未指定直属负责人（空置）', 'No direct lead assigned (vacant)'),
      links: [],
      source: 'direct.department-heads',
    };
  }
  return {
    kind: 'direct_coordination',
    title: campusPick(lang, '直属统筹办公室', 'Direct Coordination Office'),
    subtitle: campusPick(lang, '现有直属部门负责人入口', 'Entrances for existing direct-department leads'),
    vacant: false,
    links,
    source: 'direct.department-heads',
  };
}

/**
 * Build floor descriptors in display order:
 * 1F public floor -> each brand company floor -> direct floor.
 */
export function buildCampusFloors(directory, { lang = 'zh-CN' } = {}) {
  const locale = normalizeCampusLang(lang);
  const companies = Array.isArray(directory?.companies) ? directory.companies : [];
  const directDepartments = Array.isArray(directory?.directDepartments) ? directory.directDepartments : [];
  const employees = Array.isArray(directory?.employees) ? directory.employees : [];
  const talentPool = Array.isArray(directory?.talentPool) ? directory.talentPool : [];
  const talentCount = Number.isFinite(directory?.totals?.talentPool)
    ? directory.totals.talentPool
    : talentPool.length;

  const floors = [];
  floors.push({
    id: 'floor:public',
    kind: 'public',
    name: campusPick(locale, '公共层', 'Public Floor'),
    subtitle: campusPick(locale, '人才市场 · 共享会议区 · 共享账号站', 'Talent Market · Shared Meeting Area · Shared Account Station'),
    zoneKey: PUBLIC_ZONE,
    subZoneKeys: ['talent', 'meeting'],
    memberCount: talentCount,
    departments: [],
    managerRoom: null,
    features: [
      {
        key: 'talent',
        label: campusPick(locale, '人才市场', 'Talent Market'),
        detail: campusPick(locale, `${talentCount} 位待聘（非在岗）`, `${talentCount} open candidates (not staffed)`),
        zoneKey: 'talent',
      },
      { key: 'meeting', label: campusPick(locale, '共享会议区', 'Shared Meeting Area'), detail: 'shared-a / shared-b', href: '/campus-meeting-room.html' },
      { key: 'account_station', label: campusPick(locale, '共享账号站', 'Shared Account Station'), detail: campusPick(locale, 'Google 等公共账号', 'Shared public accounts such as Google'), href: '/campus-account-station.html' },
    ],
  });

  const preferred = PREFERRED_COMPANY_FLOOR_ORDER.map(name => name.toLowerCase());
  const matched = [];
  const remaining = [];
  companies.forEach((company, order) => {
    const index = preferred.indexOf(String(company?.name ?? '').trim().toLowerCase());
    if (index >= 0) matched.push({ index, order, company });
    else remaining.push(company);
  });
  matched.sort((a, b) => a.index - b.index || a.order - b.order);
  const orderedCompanies = [...matched.map(item => item.company), ...remaining];

  for (const company of orderedCompanies) {
    if (!company || company.id == null) continue;
    const departments = Array.isArray(company.departments) ? company.departments : [];
    floors.push({
      id: `floor:brand:${company.id}`,
      kind: 'brand',
      name: String(company.name || campusPick(locale, '未命名公司', 'Unnamed Company')),
      companyId: company.id,
      companyName: String(company.name || campusPick(locale, '未命名公司', 'Unnamed Company')),
      subtitle: departments.map(dept => dept.name).filter(Boolean).join(' · ') || campusPick(locale, '暂无部门', 'No departments yet'),
      zoneKey: `company:${company.id}`,
      subZoneKeys: departments.map(dept => `department:${dept.id}`),
      memberCount: employees.filter(person => !person.inTalentPool && person.companyId === company.id).length,
      departments,
      managerRoom: managerRoomForCompany(company, locale),
    });
  }

  floors.push({
    id: 'floor:direct',
    kind: 'direct',
    name: campusPick(locale, '集团直属层', 'Group Direct Floor'),
    subtitle: directDepartments.map(dept => dept.name).filter(Boolean).join(' · ') || campusPick(locale, '暂无直属部门', 'No direct departments yet'),
    zoneKey: 'direct',
    subZoneKeys: directDepartments.map(dept => `department:${dept.id}`),
    memberCount: employees.filter(person => !person.inTalentPool && !person.companyId).length,
    departments: directDepartments,
    managerRoom: managerRoomForDirect(directory, directDepartments, locale),
  });

  floors.forEach((floor, index) => {
    floor.index = index;
    floor.level = index + 1;
    floor.code = `${index + 1}F`;
    floor.label = `${floor.code} · ${floor.name}`;
  });
  return floors;
}

/** Find the floor that owns a zone key (public / talent / meeting share the public floor). */
export function floorForZone(layout, zoneKey) {
  const floors = Array.isArray(layout?.floors) ? layout.floors : [];
  if (!floors.length || !zoneKey || zoneKey === 'all') return null;
  const zone = layout.zones?.get?.(zoneKey) || null;
  if (zone?.floorId) {
    const byId = floors.find(floor => floor.id === zone.floorId);
    if (byId) return byId;
  }
  if (zoneKey === 'public' || zoneKey === 'talent' || zoneKey === 'meeting') {
    return floors.find(floor => floor.kind === 'public') || null;
  }
  if (zoneKey === 'direct') return floors.find(floor => floor.kind === 'direct') || null;
  if (zoneKey.startsWith('company:')) {
    const companyId = zoneKey.slice('company:'.length);
    return floors.find(floor => floor.kind === 'brand' && String(floor.companyId) === companyId) || null;
  }
  if (zoneKey.startsWith('department:')) {
    const departmentId = zoneKey.slice('department:'.length);
    return floors.find(floor => floor.departments?.some(dept => String(dept.id) === departmentId)) || null;
  }
  return null;
}
