import { isCloudConnectorInstance } from './office-cloud-connector.js';
import {
  memberAccountOf,
  memberCapabilities,
  officeKeyForMemberId,
} from './office-scheduler.js';

export const DEFAULT_DIRECTORY_LIMIT = 20;
export const MAX_DIRECTORY_LIMIT = 50;
const OFFICE_KEY_RE = /^muse_[0-9a-f]{24}$/;

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function parseLimit(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_DIRECTORY_LIMIT;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_DIRECTORY_LIMIT) {
    fail(`limit must be an integer between 1 and ${MAX_DIRECTORY_LIMIT}`);
  }
  return n;
}

function encodeCursor(member) {
  return Buffer.from(JSON.stringify([member.name, member.id]), 'utf8').toString('base64url');
}

function decodeCursor(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 1024) fail('invalid cursor');
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(parsed) || parsed.length !== 2
      || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string'
      || parsed[0].length > 80 || parsed[1].length > 128) fail('invalid cursor');
    return { name: parsed[0], id: parsed[1] };
  } catch (error) {
    if (error.status) throw error;
    fail('invalid cursor');
  }
}

function organizationMaps(office) {
  const companies = new Map(office.db.prepare('SELECT id,name FROM office_companies ORDER BY name').all()
    .map(company => [company.id, company]));
  const departments = new Map(office.db.prepare(
    "SELECT id,name,max_open_tasks,company_id,kind FROM office_departments WHERE kind='normal' ORDER BY name",
  ).all().map(department => [department.id, department]));
  return { companies, departments };
}

function minimalPerson(office, member) {
  return {
    memberId: member.id,
    officeKey: officeKeyForMemberId(member.id),
    officeRoute: `/office/${officeKeyForMemberId(member.id)}`,
    displayName: member.name,
    providerId: member.provider_id ?? 'muse',
  };
}

function memberStatus(office, member, now) {
  if (!member.enabled) return 'disabled';
  const active = office.activeJob(member.id);
  if (active) return active.state;
  return member.last_seen != null && now - member.last_seen <= (office.presenceMs ?? office.heartbeatMs)
    ? member.presence
    : 'offline';
}

function projectMember(office, member, now, maps) {
  const inTalentPool = office.isTalentPoolHome(member.home_department);
  const dept = inTalentPool ? null : maps.departments.get(member.home_department) ?? null;
  const company = dept?.company_id ? maps.companies.get(dept.company_id) ?? null : null;
  const companyId = company?.id ?? null;
  const managerOfCompany = office.companyManagerOf(member.id);
  const isCompanyManager = managerOfCompany != null;
  const isDepartmentHead = !inTalentPool && member.role === 'manager' && !!dept;
  const managedDepartments = [];
  if (isCompanyManager) {
    for (const department of maps.departments.values()) {
      if (department.company_id === managerOfCompany) {
        managedDepartments.push({ id: department.id, name: department.name });
      }
    }
  } else if (isDepartmentHead) {
    managedDepartments.push({ id: dept.id, name: dept.name });
  }
  const account = memberAccountOf(member);
  const activeJob = office.activeJob(member.id);
  return {
    memberId: member.id,
    officeKey: officeKeyForMemberId(member.id),
    officeRoute: `/office/${officeKeyForMemberId(member.id)}`,
    displayName: member.name,
    providerId: account.providerId,
    role: member.role,
    enabled: !!member.enabled,
    status: memberStatus(office, member, now),
    statusUpdatedAt: activeJob ? activeJob.updated_at : (member.last_seen ?? null),
    available: office.available(member, now),
    inTalentPool,
    departmentId: inTalentPool ? null : dept?.id ?? null,
    departmentName: inTalentPool ? null : dept?.name ?? null,
    effectiveDepartmentId: inTalentPool ? null : office.effectiveDepartment(member),
    companyId,
    companyName: company?.name ?? null,
    isCompanyManager,
    isDepartmentHead,
    managedDepartments,
    capabilities: memberCapabilities(member, { inTalentPool }),
    accountLinked: !!account.accountUuid,
  };
}

function scopedMembers(office, scope, id) {
  if (scope === 'department') {
    office.department(id);
    return { sql: 'm.home_department = ?', params: [id] };
  }
  if (scope === 'company') {
    if (!office.db.prepare('SELECT id FROM office_companies WHERE id=?').get(id)) fail('company not found', 404);
    return {
      sql: "m.home_department IN (SELECT id FROM office_departments WHERE kind='normal' AND company_id=?)",
      params: [id],
    };
  }
  if (scope === 'direct') {
    return {
      sql: "m.home_department IN (SELECT id FROM office_departments WHERE kind='normal' AND company_id IS NULL)",
      params: [],
    };
  }
  if (scope === 'talent_pool') {
    return { sql: 'm.home_department = ?', params: [office.talentPoolId] };
  }
  fail('scope must be department, company, direct or talent_pool');
}

export function directoryOverview(office, { dataKind = 'unconfigured' } = {}) {
  const now = office.clock();
  const maps = organizationMaps(office);
  const allMembers = office.db.prepare('SELECT * FROM office_members ORDER BY name, id').all();
  const normalMembers = allMembers.filter(member => !office.isTalentPoolHome(member.home_department));
  const talentMembers = allMembers.filter(member => office.isTalentPoolHome(member.home_department));

  const statsByDepartment = new Map();
  for (const department of maps.departments.values()) {
    statsByDepartment.set(department.id, {
      people: 0, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0,
    });
  }
  let connectors = 0;
  for (const member of normalMembers) {
    const stats = statsByDepartment.get(member.home_department);
    if (!stats) continue;
    stats.people += 1;
    const status = memberStatus(office, member, now);
    if (status === 'ready' || status === 'busy') stats.online += 1;
    if (status === 'busy' || ['leased', 'running', 'uncertain'].includes(status)) stats.busy += 1;
    if ((member.provider_id ?? 'muse') === 'muse' && isCloudConnectorInstance(member.id, member.instance_id)) {
      stats.connector += 1;
      connectors += 1;
    }
  }
  for (const row of office.db.prepare(
    "SELECT department_id,COUNT(*) AS n FROM office_jobs WHERE state IN ('queued','leased','running','uncertain') GROUP BY department_id",
  ).all()) {
    const stats = statsByDepartment.get(row.department_id);
    if (stats) stats.openJobs = row.n;
  }
  for (const row of office.db.prepare(
    "SELECT department_id,COUNT(*) AS n FROM office_meetings WHERE state='active' GROUP BY department_id",
  ).all()) {
    const stats = statsByDepartment.get(row.department_id);
    if (stats) stats.activeMeetings = row.n;
  }

  const headsByDepartment = new Map();
  for (const member of normalMembers) {
    if (member.role !== 'manager' || !member.enabled) continue;
    if (!headsByDepartment.has(member.home_department)) headsByDepartment.set(member.home_department, []);
    headsByDepartment.get(member.home_department).push(minimalPerson(office, member));
  }

  function aggregate(departments) {
    const stats = { people: 0, online: 0, busy: 0, connector: 0, openJobs: 0, activeMeetings: 0 };
    for (const department of departments) {
      const s = statsByDepartment.get(department.id);
      for (const key of Object.keys(stats)) stats[key] += s[key];
    }
    return stats;
  }

  function departmentSummary(department) {
    const company = department.company_id ? maps.companies.get(department.company_id) ?? null : null;
    const heads = headsByDepartment.get(department.id) ?? [];
    return {
      id: department.id,
      name: department.name,
      companyId: company?.id ?? null,
      companyName: company?.name ?? null,
      kind: company ? 'brand' : 'direct',
      maxOpenTasks: department.max_open_tasks,
      stats: statsByDepartment.get(department.id),
      head: heads[0] ?? null,
      heads,
    };
  }

  const departmentsByCompany = new Map();
  for (const department of maps.departments.values()) {
    const key = department.company_id ?? '__direct__';
    if (!departmentsByCompany.has(key)) departmentsByCompany.set(key, []);
    departmentsByCompany.get(key).push(departmentSummary(department));
  }
  const companies = [...maps.companies.values()].map(company => {
    const departments = departmentsByCompany.get(company.id) ?? [];
    const manager = office.companyManagerForCompany(company.id);
    return {
      id: company.id,
      name: company.name,
      manager: manager ? minimalPerson(office, manager) : null,
      stats: aggregate(departments),
      departments,
    };
  });
  const directDepartments = departmentsByCompany.get('__direct__') ?? [];
  const totals = {
    companies: companies.length,
    departments: maps.departments.size,
    members: normalMembers.length,
    talentPool: talentMembers.length,
    online: normalMembers.filter(member => ['ready', 'busy'].includes(memberStatus(office, member, now))).length,
    openJobs: normalMembers.length
      ? office.db.prepare("SELECT COUNT(*) AS n FROM office_jobs WHERE state IN ('queued','leased','running','uncertain')").get().n
      : 0,
    activeMeetings: office.db.prepare("SELECT COUNT(*) AS n FROM office_meetings WHERE state='active'").get().n,
  };
  return {
    generatedAt: now,
    source: {
      kind: 'office-sqlite',
      dataKind,
      realMuseConnectors: connectors,
      demo: dataKind === 'demo',
    },
    officeRoutePrefix: '/office/',
    totals,
    companies,
    direct: {
      stats: aggregate(directDepartments),
      departments: directDepartments,
    },
    talentPool: { memberCount: talentMembers.length },
  };
}

export function directoryMembers(office, { scope, id, cursor, limit } = {}) {
  const pageLimit = parseLimit(limit);
  const after = decodeCursor(cursor);
  const normalizedId = id == null || id === '' ? null : String(id);
  const scoped = scopedMembers(office, scope, normalizedId);
  const maps = organizationMaps(office);
  const now = office.clock();
  const total = office.db.prepare(`SELECT COUNT(*) AS n FROM office_members m WHERE ${scoped.sql}`)
    .get(...scoped.params).n;
  let rows;
  if (after) {
    rows = office.db.prepare(`SELECT m.* FROM office_members m
      WHERE ${scoped.sql} AND (m.name > ? OR (m.name = ? AND m.id > ?))
      ORDER BY m.name, m.id LIMIT ?`)
      .all(...scoped.params, after.name, after.name, after.id, pageLimit + 1);
  } else {
    rows = office.db.prepare(`SELECT m.* FROM office_members m
      WHERE ${scoped.sql} ORDER BY m.name, m.id LIMIT ?`)
      .all(...scoped.params, pageLimit + 1);
  }
  const hasMore = rows.length > pageLimit;
  const page = rows.slice(0, pageLimit);
  return {
    scope,
    id: normalizedId,
    items: page.map(member => projectMember(office, member, now, maps)),
    limit: pageLimit,
    total,
    generatedAt: now,
    hasMore,
    nextCursor: hasMore && page.length ? encodeCursor(page[page.length - 1]) : null,
  };
}

export function officeSummary(office, officeKey) {
  if (typeof officeKey !== 'string' || !OFFICE_KEY_RE.test(officeKey)) return null;
  const now = office.clock();
  const maps = organizationMaps(office);
  const members = office.db.prepare('SELECT * FROM office_members').all();
  const member = members.find(candidate => officeKeyForMemberId(candidate.id) === officeKey);
  if (!member) return null;
  const projected = projectMember(office, member, now, maps);
  const dept = projected.inTalentPool ? null : maps.departments.get(member.home_department) ?? null;
  const company = dept?.company_id ? maps.companies.get(dept.company_id) ?? null : null;
  return {
    ...projected,
    affiliation: projected.inTalentPool
      ? { type: 'talent_pool', companyId: null, companyName: null, departmentId: null, departmentName: null }
      : {
        type: company ? 'brand' : 'direct',
        companyId: company?.id ?? null,
        companyName: company?.name ?? null,
        departmentId: dept?.id ?? null,
        departmentName: dept?.name ?? null,
      },
  };
}
