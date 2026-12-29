import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/**
 * Explicit, dry-run-first merger for two campus office databases.
 *
 * The target database is the single authority (e.g. the VPS office.sqlite3).
 * The source database is only read. No matching by member name, alias, role
 * or account UUID is ever inferred: every source company/department/member
 * must have an explicit targetId in the mapping file. Existing target rows
 * that are not referenced as a targetId must be listed under `preserve`.
 *
 * Production writes are disabled unless applyMerge() is called with an
 * explicit backup path. Existing target member rows keep their member ID and
 * Worker Token hash; only explicitly confirmed rebind/transfer/role/name
 * fields may change, and every other column (connection state, presence, last_seen,
 * instance_id, ...) plus all target history tables are verified unchanged
 * before commit.
 */

export const MERGE_MAPPING_VERSION = 1;
const TOKEN_HASH_RE = /^[a-f0-9]{64}$/;
const ACCOUNT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_TABLES = [
  'office_jobs',
  'office_transfers',
  'office_manager_messages',
  'office_events',
  'office_meetings',
  'office_meeting_participants',
  'office_meeting_turns',
  'office_chat_requests',
  'office_chat_open_requests',
  'office_chat_bridge_presence',
];

function fail(message, code = 'merge_error') {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function text(value, name, max = 128) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\u0000')) {
    fail(`invalid ${name}`);
  }
  return value.trim();
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function columnsOf(db, table) {
  return new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map(column => column.name));
}

function requireOfficeSchema(db, label) {
  for (const table of ['office_companies', 'office_departments', 'office_members', 'office_company_managers']) {
    if (!tableExists(db, table)) fail(`${label} is missing required table ${table}`);
  }
  const deptColumns = columnsOf(db, 'office_departments');
  for (const column of ['id', 'name', 'max_open_tasks', 'company_id', 'kind']) {
    if (!deptColumns.has(column)) fail(`${label} office_departments is missing column ${column}; run the current OfficeScheduler migration first`);
  }
  const memberColumns = columnsOf(db, 'office_members');
  for (const column of ['id', 'provider_id', 'muse_uuid', 'name', 'home_department', 'role', 'token_hash', 'enabled', 'presence', 'last_seen', 'instance_id']) {
    if (!memberColumns.has(column)) fail(`${label} office_members is missing column ${column}; run the current OfficeScheduler migration first`);
  }
}

function openReadOnly(dbPath, label) {
  const resolved = path.resolve(dbPath);
  if (!fs.existsSync(resolved)) fail(`${label} database does not exist: ${resolved}`);
  let db;
  try {
    db = new DatabaseSync(resolved, { readOnly: true });
  } catch (error) {
    fail(`${label} database cannot be opened read-only: ${error.message}`);
  }
  try {
    db.exec('PRAGMA busy_timeout=5000');
    requireOfficeSchema(db, label);
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
  return { db, path: resolved };
}

function canonicalDigest(rows) {
  const hash = createHash('sha256');
  const values = rows.map(row => JSON.stringify(row));
  values.sort();
  for (const value of values) hash.update(value).update('\n');
  return hash.digest('hex');
}

export function historyDigest(db) {
  const result = {};
  for (const table of HISTORY_TABLES) {
    if (!tableExists(db, table)) {
      result[table] = { exists: false, count: 0, digest: null };
      continue;
    }
    const rows = db.prepare(`SELECT * FROM "${table}"`).all();
    result[table] = { exists: true, count: rows.length, digest: canonicalDigest(rows) };
  }
  return result;
}

export function inspectOfficeDb(db, label = 'office') {
  requireOfficeSchema(db, label);
  const companies = db.prepare('SELECT id,name,created_at FROM office_companies ORDER BY id').all();
  const departments = db.prepare(
    'SELECT id,name,max_open_tasks,company_id,kind FROM office_departments ORDER BY id',
  ).all();
  const members = db.prepare(
    'SELECT id,provider_id,muse_uuid,name,home_department,role,token_hash,enabled,presence,last_seen,instance_id FROM office_members ORDER BY id',
  ).all();
  const companyManagers = db.prepare(
    'SELECT company_id,member_id,created_at FROM office_company_managers ORDER BY company_id',
  ).all();
  const talentPool = departments.find(department => department.kind === 'talent_pool') ?? null;
  if (!talentPool) fail(`${label} has no talent_pool department; run the current OfficeScheduler migration first`);
  return { companies, departments, members, companyManagers, talentPool, history: historyDigest(db) };
}

function snapshotDigest(db) {
  const inventory = inspectOfficeDb(db, 'office');
  return canonicalDigest([{
    companies: inventory.companies,
    departments: inventory.departments,
    members: inventory.members,
    companyManagers: inventory.companyManagers,
    history: inventory.history,
  }]);
}

function normalizeMapping(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('mapping must be a JSON object');
  if (raw.version !== undefined && raw.version !== MERGE_MAPPING_VERSION) {
    fail(`mapping version must be ${MERGE_MAPPING_VERSION}`);
  }
  const section = (name) => {
    const value = raw[name] ?? {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`mapping.${name} must be an object`);
    return value;
  };
  const preserveRaw = raw.preserve ?? {};
  if (!preserveRaw || typeof preserveRaw !== 'object' || Array.isArray(preserveRaw)) fail('mapping.preserve must be an object');
  const preserveList = (name) => {
    const value = preserveRaw[name] ?? [];
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) {
      fail(`mapping.preserve.${name} must be an array of IDs`);
    }
    return new Set(value.map(item => item.trim()));
  };
  return {
    companies: section('companies'),
    departments: section('departments'),
    members: section('members'),
    preserve: {
      companies: preserveList('companies'),
      departments: preserveList('departments'),
      members: preserveList('members'),
    },
  };
}

function entryFor(map, sourceId, section) {
  if (!Object.prototype.hasOwnProperty.call(map, sourceId)) {
    fail(`mapping.${section} is missing source ${section.slice(0, -1)} ${sourceId}; explicit mapping is required`);
  }
  const entry = map[sourceId];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    fail(`mapping.${section}.${sourceId} must be an object with targetId`);
  }
  return entry;
}

function assertNoExtraKeys(map, knownIds, section) {
  for (const key of Object.keys(map)) {
    if (!knownIds.has(key)) fail(`mapping.${section} references unknown source ID ${key}`);
  }
}

export function buildMergePlan({ sourceDb, targetDb, mapping }) {
  const src = inspectOfficeDb(sourceDb, 'source');
  const dst = inspectOfficeDb(targetDb, 'target');
  const normalized = normalizeMapping(mapping);
  const warnings = [];

  const targetCompanies = new Map(dst.companies.map(company => [company.id, company]));
  const targetDepartments = new Map(dst.departments.map(department => [department.id, department]));
  const targetMembers = new Map(dst.members.map(member => [member.id, member]));
  const targetManagers = new Map(dst.companyManagers.map(row => [row.company_id, row]));
  const targetTalentPoolId = dst.talentPool.id;
  const sourceTalentPoolId = src.talentPool.id;

  const sourceCompanyIds = new Set(src.companies.map(company => company.id));
  const sourceDepartmentIds = new Set(
    src.departments.filter(department => department.kind !== 'talent_pool').map(department => department.id),
  );
  const sourceMemberIds = new Set(src.members.map(member => member.id));
  assertNoExtraKeys(normalized.companies, sourceCompanyIds, 'companies');
  assertNoExtraKeys(normalized.departments, sourceDepartmentIds, 'departments');
  assertNoExtraKeys(normalized.members, sourceMemberIds, 'members');
  if (Object.prototype.hasOwnProperty.call(normalized.departments, sourceTalentPoolId)) {
    fail('mapping.departments must not map the reserved source talent_pool department');
  }

  // ---- companies -------------------------------------------------------
  const companyIdMap = new Map();
  const plannedCompanyIds = new Set();
  const plannedCompanyNames = new Set();
  const companiesToCreate = [];
  for (const company of src.companies) {
    const entry = entryFor(normalized.companies, company.id, 'companies');
    const targetId = text(entry.targetId, `mapping.companies.${company.id}.targetId`);
    if (companyIdMap.has(company.id)) fail(`duplicate mapping for company ${company.id}`);
    if ([...companyIdMap.values()].includes(targetId)) fail(`two source companies map to the same targetId ${targetId}`);
    companyIdMap.set(company.id, targetId);
    const existing = targetCompanies.get(targetId);
    if (existing) {
      if (existing.name !== company.name) {
        warnings.push(`company ${company.id} maps to existing target company ${targetId} with a different name; target row is preserved`);
      }
      continue;
    }
    if (targetCompanies.has(targetId) || plannedCompanyIds.has(targetId)) fail(`duplicate target company ID ${targetId}`);
    if (dst.companies.some(row => row.name === company.name) || plannedCompanyNames.has(company.name)) {
      fail(`target company name already exists: ${company.name}; map to the existing company ID explicitly`);
    }
    plannedCompanyIds.add(targetId);
    plannedCompanyNames.add(company.name);
    companiesToCreate.push({
      targetId, name: company.name, createdAt: company.created_at,
    });
  }

  // ---- departments -----------------------------------------------------
  const departmentIdMap = new Map();
  const plannedDepartmentIds = new Set();
  const plannedDepartmentScopes = new Set();
  const departmentsToCreate = [];
  const sourceDepartments = src.departments.filter(department => department.kind !== 'talent_pool');
  const mapCompany = (sourceCompanyId) => {
    if (sourceCompanyId == null) return null;
    if (!companyIdMap.has(sourceCompanyId)) fail(`source department references unmapped company ${sourceCompanyId}`);
    return companyIdMap.get(sourceCompanyId);
  };
  for (const department of sourceDepartments) {
    if (department.kind !== 'normal') fail(`unsupported source department kind ${department.kind} for ${department.id}`);
    const entry = entryFor(normalized.departments, department.id, 'departments');
    const targetId = text(entry.targetId, `mapping.departments.${department.id}.targetId`);
    if ([...departmentIdMap.values()].includes(targetId)) fail(`two source departments map to the same targetId ${targetId}`);
    if (targetId === targetTalentPoolId) fail(`source department ${department.id} cannot map to the target talent_pool department`);
    departmentIdMap.set(department.id, targetId);
    const targetCompanyId = mapCompany(department.company_id);
    const existing = targetDepartments.get(targetId);
    if (existing) {
      if (existing.kind !== 'normal') fail(`target department ${targetId} is not a normal department`);
      if (existing.company_id !== targetCompanyId) {
        warnings.push(`department ${department.id} maps to existing target department ${targetId} with a different company; target row is preserved`);
      }
      continue;
    }
    if (plannedDepartmentIds.has(targetId)) fail(`duplicate target department ID ${targetId}`);
    const scopeKey = `${targetCompanyId ?? '__direct__'}\u0000${department.name}`;
    if (dst.departments.some(row => row.kind === 'normal'
      && (row.company_id ?? null) === targetCompanyId && row.name === department.name)
      || plannedDepartmentScopes.has(scopeKey)) {
      fail(`target department name already exists in this organization: ${department.name}`);
    }
    const maxOpenTasks = Number(department.max_open_tasks);
    if (!Number.isSafeInteger(maxOpenTasks) || maxOpenTasks < 1 || maxOpenTasks > 100) {
      fail(`invalid max_open_tasks for source department ${department.id}`);
    }
    plannedDepartmentIds.add(targetId);
    plannedDepartmentScopes.add(scopeKey);
    departmentsToCreate.push({
      targetId,
      name: department.name,
      maxOpenTasks,
      companyId: targetCompanyId,
    });
  }

  // ---- members ---------------------------------------------------------
  const memberIdMap = new Map();
  const plannedMemberIds = new Set();
  const plannedMuseUuids = new Map();
  const membersToCreate = [];
  const memberUpdates = [];
  const memberUpdateById = new Map();
  const effectiveMembers = new Map(dst.members.map(member => [member.id, {
    role: member.role,
    home_department: member.home_department,
  }]));
  const preservedMemberIds = new Set();
  const sourceMembersByUuid = new Map();
  for (const member of src.members) {
    if (sourceMembersByUuid.has(member.muse_uuid.toLowerCase())) {
      fail(`source has duplicate account UUID members: ${member.id}`);
    }
    sourceMembersByUuid.set(member.muse_uuid.toLowerCase(), member);
  }
  for (const member of src.members) {
    const entry = entryFor(normalized.members, member.id, 'members');
    const targetId = text(entry.targetId, `mapping.members.${member.id}.targetId`);
    if ([...memberIdMap.values()].includes(targetId)) fail(`two source members map to the same targetId ${targetId}`);
    memberIdMap.set(member.id, targetId);
    const inSourcePool = member.home_department === sourceTalentPoolId;
    let targetDepartmentId;
    if (inSourcePool) {
      targetDepartmentId = targetTalentPoolId;
    } else {
      if (!departmentIdMap.has(member.home_department)) {
        fail(`source member ${member.id} references unmapped department ${member.home_department}`);
      }
      targetDepartmentId = departmentIdMap.get(member.home_department);
    }
    const existing = targetMembers.get(targetId);
    if (existing) {
      const existingUuid = String(existing.muse_uuid).toLowerCase();
      const sourceUuid = String(member.muse_uuid).toLowerCase();
      const hasRebind = entry.rebindAccountUuid !== undefined && entry.rebindAccountUuid !== null
        && entry.rebindAccountUuid !== '';
      let desiredUuid = existingUuid;
      if (hasRebind) {
        desiredUuid = text(entry.rebindAccountUuid, `mapping.members.${member.id}.rebindAccountUuid`, 36).toLowerCase();
        if (!ACCOUNT_UUID_RE.test(desiredUuid)) fail(`invalid rebindAccountUuid for source member ${member.id}`);
        if (desiredUuid !== sourceUuid) {
          fail(`rebindAccountUuid for source member ${member.id} must equal its source account UUID`);
        }
        if (desiredUuid !== existingUuid && entry.confirmRebind !== true) {
          fail(`mapping.members.${member.id}.confirmRebind must be true to change the account UUID of existing target member ${targetId}`);
        }
      }
      if (sourceUuid !== existingUuid && desiredUuid !== sourceUuid) {
        fail(`account UUID mismatch: source member ${member.id} cannot map to target member ${targetId} without explicit rebindAccountUuid and confirmRebind`);
      }
      if (desiredUuid !== existingUuid) {
        const conflict = dst.members.find(row => row.id !== targetId
          && String(row.muse_uuid).toLowerCase() === desiredUuid);
        if (conflict) fail(`rebindAccountUuid for source member ${member.id} is already bound to target member ${conflict.id}`);
      }

      // Explicit department transfer only; never infer from source mapping.
      const hasDepartment = entry.departmentId !== undefined && entry.departmentId !== null && entry.departmentId !== '';
      let desiredDepartment = existing.home_department;
      if (hasDepartment) {
        desiredDepartment = text(entry.departmentId, `mapping.members.${member.id}.departmentId`);
        if (!targetDepartments.has(desiredDepartment) && !plannedDepartmentIds.has(desiredDepartment)) {
          fail(`mapping.members.${member.id}.departmentId must reference an existing or planned target department`);
        }
        if (desiredDepartment !== existing.home_department && entry.confirmTransfer !== true) {
          fail(`mapping.members.${member.id}.confirmTransfer must be true to move existing target member ${targetId} from its current department`);
        }
      } else if (targetDepartmentId !== existing.home_department) {
        fail(`mapping.members.${member.id} needs explicit departmentId and confirmTransfer to move existing target member ${targetId} from its current department`);
      }

      // Explicit role change only; target role is preserved unless requested.
      const hasRole = entry.role !== undefined && entry.role !== null && entry.role !== '';
      let desiredRole = existing.role;
      if (hasRole) {
        desiredRole = text(entry.role, `mapping.members.${member.id}.role`);
        if (!['manager', 'employee'].includes(desiredRole)) fail(`invalid role for existing target member ${targetId}`);
        if (desiredRole !== existing.role && entry.confirmRole !== true) {
          fail(`mapping.members.${member.id}.confirmRole must be true to change the role of existing target member ${targetId}`);
        }
      } else if (existing.role !== member.role) {
        warnings.push(`member ${member.id} maps to existing target member ${targetId} with a different role; target role is preserved unless explicit role + confirmRole are provided`);
      }
      // Explicit display-name change only; target name is preserved unless
      // requested with confirmRename (the connector token/identity stay put).
      const hasName = entry.name !== undefined && entry.name !== null && entry.name !== '';
      let desiredName = existing.name;
      if (hasName) {
        desiredName = text(entry.name, `mapping.members.${member.id}.name`, 80);
        if (desiredName !== existing.name && entry.confirmRename !== true) {
          fail(`mapping.members.${member.id}.confirmRename must be true to rename existing target member ${targetId}`);
        }
      }
      if (entry.tokenHash !== undefined && entry.tokenHash !== null && entry.tokenHash !== '') {
        const tokenHash = text(entry.tokenHash, `mapping.members.${member.id}.tokenHash`, 64);
        if (!TOKEN_HASH_RE.test(tokenHash)) fail(`invalid tokenHash for source member ${member.id}`);
        if (tokenHash !== existing.token_hash) {
          fail(`refusing to replace token hash of existing target member ${targetId}`);
        }
      }
      if (desiredDepartment !== targetDepartmentId) {
        warnings.push(`member ${member.id} maps to existing target member ${targetId} with a different department than its source mapping; explicit departmentId is used`);
      }
      const changes = {};
      if (desiredUuid !== existingUuid) changes.accountUuid = desiredUuid;
      if (desiredDepartment !== existing.home_department) changes.departmentId = desiredDepartment;
      if (desiredRole !== existing.role) changes.role = desiredRole;
      if (desiredName !== existing.name) changes.name = desiredName;
      if (Object.keys(changes).length > 0) {
        memberUpdates.push({ targetId, ...changes });
        memberUpdateById.set(targetId, changes);
      }
      effectiveMembers.set(targetId, { role: desiredRole, home_department: desiredDepartment });
      preservedMemberIds.add(targetId);
      continue;
    }
    if (plannedMemberIds.has(targetId)) fail(`duplicate target member ID ${targetId}`);
    const lowerUuid = String(member.muse_uuid).toLowerCase();
    if (dst.members.some(row => String(row.muse_uuid).toLowerCase() === lowerUuid) || plannedMuseUuids.has(lowerUuid)) {
      fail(`account UUID of source member ${member.id} is already bound to another target member`);
    }
    if (!['manager', 'employee'].includes(member.role)) fail(`invalid role for source member ${member.id}`);
    if (member.provider_id !== 'muse' && member.provider_id !== 'hark' && member.provider_id !== 'cue'
      && !['xiaodou', 'dot', 'gemini', 'grok', 'instinct', 'api', 'cli'].includes(member.provider_id)) {
      fail(`invalid provider for source member ${member.id}`);
    }
    let tokenHash = null;
    let tokenMode = 'generate';
    if (entry.tokenHash !== undefined && entry.tokenHash !== null && entry.tokenHash !== '') {
      tokenHash = text(entry.tokenHash, `mapping.members.${member.id}.tokenHash`, 64);
      if (!TOKEN_HASH_RE.test(tokenHash)) fail(`invalid tokenHash for source member ${member.id}`);
      tokenMode = 'provided-hash';
    }
    plannedMemberIds.add(targetId);
    plannedMuseUuids.set(lowerUuid, member.id);
    effectiveMembers.set(targetId, { role: member.role, home_department: targetDepartmentId });
    membersToCreate.push({
      targetId,
      providerId: member.provider_id,
      museUuid: member.muse_uuid,
      name: member.name,
      role: member.role,
      homeDepartmentId: targetDepartmentId,
      tokenHash,
      tokenMode,
      enabled: member.enabled ? 1 : 0,
    });
  }

  // Final account UUID uniqueness across existing target members (after
  // explicit rebinds) and planned new members.
  const finalUuidOwners = new Map();
  for (const member of dst.members) {
    const update = memberUpdateById.get(member.id);
    const uuid = (update?.accountUuid ?? String(member.muse_uuid)).toLowerCase();
    if (finalUuidOwners.has(uuid)) {
      fail(`account UUID collision between target members ${finalUuidOwners.get(uuid)} and ${member.id}`);
    }
    finalUuidOwners.set(uuid, member.id);
  }
  for (const member of membersToCreate) {
    const uuid = String(member.museUuid).toLowerCase();
    if (finalUuidOwners.has(uuid)) {
      fail(`account UUID of source member ${member.targetId} is already bound to another target member ${finalUuidOwners.get(uuid)}`);
    }
    finalUuidOwners.set(uuid, member.targetId);
  }

  // ---- explicit preservation of unmentioned target rows ----------------
  const referencedCompanyIds = new Set(companyIdMap.values());
  const referencedDepartmentIds = new Set(departmentIdMap.values());
  const referencedMemberIds = new Set(memberIdMap.values());
  const requirePreserved = (kind, id) => {
    if (!normalized.preserve[kind].has(id)) {
      fail(`target ${kind.slice(0, -1)} ${id} is not referenced by the mapping and not listed in preserve.${kind}`);
    }
  };
  for (const company of dst.companies) {
    if (!referencedCompanyIds.has(company.id)) requirePreserved('companies', company.id);
  }
  for (const department of dst.departments) {
    if (department.kind === 'talent_pool') continue;
    if (!referencedDepartmentIds.has(department.id)) requirePreserved('departments', department.id);
  }
  for (const member of dst.members) {
    if (!referencedMemberIds.has(member.id)) requirePreserved('members', member.id);
  }
  for (const kind of ['companies', 'departments', 'members']) {
    for (const id of normalized.preserve[kind]) {
      const known = kind === 'companies' ? targetCompanies
        : kind === 'departments' ? targetDepartments : targetMembers;
      if (!known.has(id)) fail(`preserve.${kind} references unknown target ID ${id}`);
    }
  }

  // ---- company managers ------------------------------------------------
  const companyManagersToCreate = [];
  const targetManagerByCompany = new Map(targetManagers);
  const targetManagerByMember = new Map(dst.companyManagers.map(row => [row.member_id, row]));
  // Existing target company-manager designations must remain valid after any
  // explicitly confirmed member transfer/role change.
  for (const manager of dst.companyManagers) {
    const info = effectiveMembers.get(manager.member_id);
    if (!info || info.role !== 'manager' || info.home_department === targetTalentPoolId) {
      fail(`existing target company manager ${manager.member_id} would become invalid after the planned member updates`);
    }
    const department = targetDepartments.get(info.home_department)
      ?? departmentsToCreate.find(row => row.targetId === info.home_department);
    if (!department) fail(`existing target company manager ${manager.member_id} has an unknown home department`);
    const departmentCompanyId = department.company_id ?? department.companyId ?? null;
    if (departmentCompanyId !== manager.company_id) {
      fail(`existing target company manager ${manager.member_id} would no longer belong to company ${manager.company_id} after the planned updates`);
    }
  }
  for (const manager of src.companyManagers) {
    if (!companyIdMap.has(manager.company_id)) fail(`source company manager references unmapped company ${manager.company_id}`);
    if (!memberIdMap.has(manager.member_id)) fail(`source company manager references unmapped member ${manager.member_id}`);
    const targetCompanyId = companyIdMap.get(manager.company_id);
    const targetMemberId = memberIdMap.get(manager.member_id);
    const existingManager = targetManagerByCompany.get(targetCompanyId);
    if (existingManager) {
      if (existingManager.member_id === targetMemberId) continue;
      fail(`target company ${targetCompanyId} already has a different manager; refusing to overwrite`);
    }
    const existingMemberManager = targetManagerByMember.get(targetMemberId);
    if (existingMemberManager && existingMemberManager.company_id !== targetCompanyId) {
      fail(`target member ${targetMemberId} already manages another company`);
    }
    const info = effectiveMembers.get(targetMemberId);
    if (!info) fail(`company manager target member ${targetMemberId} does not exist`);
    if (info.role !== 'manager') fail(`company manager ${targetMemberId} must have role manager`);
    const departmentId = info.home_department;
    if (departmentId === targetTalentPoolId) fail(`company manager ${targetMemberId} cannot be in the talent pool`);
    const department = targetDepartments.get(departmentId)
      ?? departmentsToCreate.find(row => row.targetId === departmentId);
    if (!department) fail(`company manager ${targetMemberId} has an unknown home department ${departmentId}`);
    const departmentCompanyId = department.company_id ?? department.companyId ?? null;
    if (departmentCompanyId !== targetCompanyId) {
      fail(`company manager ${targetMemberId} must belong to a department of company ${targetCompanyId}`);
    }
    companyManagersToCreate.push({
      companyId: targetCompanyId,
      memberId: targetMemberId,
      createdAt: manager.created_at,
    });
    targetManagerByCompany.set(targetCompanyId, { company_id: targetCompanyId, member_id: targetMemberId });
    targetManagerByMember.set(targetMemberId, { company_id: targetCompanyId, member_id: targetMemberId });
  }

  const changes = {
    companies: companiesToCreate.length,
    departments: departmentsToCreate.length,
    members: membersToCreate.length,
    memberUpdates: memberUpdates.length,
    companyManagers: companyManagersToCreate.length,
  };
  return {
    source: {
      companies: src.companies.length,
      departments: src.departments.filter(department => department.kind === 'normal').length,
      members: src.members.length,
      talentPoolMembers: src.members.filter(member => member.home_department === sourceTalentPoolId).length,
    },
    target: {
      companies: dst.companies.length,
      departments: dst.departments.filter(department => department.kind === 'normal').length,
      members: dst.members.length,
      history: dst.history,
    },
    changes,
    repeated: Object.values(changes).every(count => count === 0),
    companiesToCreate,
    departmentsToCreate,
    membersToCreate,
    memberUpdates,
    companyManagersToCreate,
    preserved: {
      companies: dst.companies.filter(company => !companyIdMap.has(company.id) || normalized.preserve.companies.has(company.id)).map(company => company.id),
      departments: dst.departments.filter(department => department.kind !== 'talent_pool'
        && (![...departmentIdMap.values()].includes(department.id) || normalized.preserve.departments.has(department.id)))
        .map(department => department.id),
      members: dst.members.filter(member => !referencedMemberIds.has(member.id)
        || normalized.preserve.members.has(member.id)).map(member => member.id),
    },
    warnings,
    _normalizedMapping: normalized,
    _targetMemberIds: new Set(dst.members.map(member => member.id)),
    _sourceMemberMap: memberIdMap,
    _memberUpdateById: memberUpdateById,
  };
}

function publicReport(mode, plan, extra = {}) {
  const report = {
    mode,
    applied: mode === 'apply',
    repeated: plan.repeated,
    changes: plan.changes,
    source: plan.source,
    target: {
      companies: plan.target.companies,
      departments: plan.target.departments,
      members: plan.target.members,
    },
    actions: {
      companies: plan.companiesToCreate.map(company => ({ targetId: company.targetId, name: company.name })),
      departments: plan.departmentsToCreate.map(department => ({
        targetId: department.targetId, name: department.name, companyId: department.companyId,
      })),
      members: plan.membersToCreate.map(member => ({
        targetId: member.targetId,
        name: member.name,
        role: member.role,
        homeDepartmentId: member.homeDepartmentId,
        token: member.tokenMode,
      })),
      memberUpdates: plan.memberUpdates.map(update => ({
        targetId: update.targetId,
        accountUuidChanged: Boolean(update.accountUuid),
        departmentId: update.departmentId ?? null,
        role: update.role ?? null,
        nameChanged: Boolean(update.name),
        name: update.name ?? null,
      })),
      companyManagers: plan.companyManagersToCreate.map(manager => ({
        companyId: manager.companyId, memberId: manager.memberId,
      })),
    },
    preserved: plan.preserved,
    warnings: plan.warnings,
    ...extra,
  };
  return report;
}

function readMappingFile(mappingOrPath) {
  if (typeof mappingOrPath === 'string') {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.resolve(mappingOrPath), 'utf8'));
    } catch (error) {
      fail(`cannot read mapping file: ${error.message}`);
    }
    return raw;
  }
  return mappingOrPath;
}

export function dryRunMerge({ sourcePath, targetPath, mapping }) {
  const source = openReadOnly(sourcePath, 'source');
  const target = openReadOnly(targetPath, 'target');
  try {
    if (source.path === target.path) fail('source and target must be different database files');
    const plan = buildMergePlan({
      sourceDb: source.db,
      targetDb: target.db,
      mapping: readMappingFile(mapping),
    });
    return publicReport('dry-run', plan);
  } finally {
    try { source.db.close(); } catch { /* ignore */ }
    try { target.db.close(); } catch { /* ignore */ }
  }
}

export function applyMerge({
  sourcePath, targetPath, mapping, backupPath, tokensOutPath, now = Date.now,
}) {
  const source = openReadOnly(sourcePath, 'source');
  const resolvedTarget = path.resolve(targetPath);
  if (source.path === resolvedTarget) {
    source.db.close();
    fail('source and target must be different database files');
  }
  if (!backupPath) {
    source.db.close();
    fail('apply requires an explicit --backup path; production writes are disabled without a backup');
  }
  const resolvedBackup = path.resolve(backupPath);
  if (resolvedBackup === resolvedTarget || resolvedBackup === source.path) {
    source.db.close();
    fail('backup path must differ from source and target databases');
  }
  if (fs.existsSync(resolvedBackup)) {
    source.db.close();
    fail(`backup path already exists; refusing to overwrite: ${resolvedBackup}`);
  }
  if (!fs.existsSync(resolvedTarget)) {
    source.db.close();
    fail(`target database does not exist: ${resolvedTarget}`);
  }
  fs.mkdirSync(path.dirname(resolvedBackup), { recursive: true });

  // Back up first, before any write connection is opened.
  let backupDb;
  let backupDigest;
  try {
    backupDb = new DatabaseSync(resolvedTarget);
    backupDb.exec('PRAGMA busy_timeout=5000');
    backupDb.prepare('VACUUM INTO ?').run(resolvedBackup);
  } catch (error) {
    try { backupDb?.close(); } catch { /* ignore */ }
    source.db.close();
    fail(`backup failed: ${error.message}`);
  } finally {
    try { backupDb?.close(); } catch { /* ignore */ }
  }
  let backupCheck;
  try {
    backupCheck = openReadOnly(resolvedBackup, 'backup');
    const integrity = backupCheck.db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      fail('backup integrity check failed');
    }
    backupDigest = snapshotDigest(backupCheck.db);
  } catch (error) {
    try { backupCheck?.db?.close(); } catch { /* ignore */ }
    source.db.close();
    throw error;
  } finally {
    try { backupCheck?.db?.close(); } catch { /* ignore */ }
  }

  const resolvedTokensOut = tokensOutPath ? path.resolve(tokensOutPath) : null;

  let target;
  let tempTokensPath = null;
  let finalTokensPath = null;
  try {
    target = new DatabaseSync(resolvedTarget);
    target.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    target.exec('BEGIN IMMEDIATE');
    try {
      const plan = buildMergePlan({
        sourceDb: source.db,
        targetDb: target,
        mapping: readMappingFile(mapping),
      });
      if (plan.repeated) {
        target.exec('COMMIT');
        return publicReport('apply', plan, {
          backup: resolvedBackup,
          tokensOut: null,
          generatedTokens: 0,
          verification: { applied: false, repeated: true },
        });
      }
      const needsTokens = plan.membersToCreate.some(member => member.tokenMode === 'generate');
      if (needsTokens && !resolvedTokensOut) {
        fail('--tokens-out is required when new members need generated Worker Tokens');
      }
      if (needsTokens && fs.existsSync(resolvedTokensOut)) {
        fail(`tokens output path already exists; refusing to overwrite: ${resolvedTokensOut}`);
      }
      if (snapshotDigest(target) !== backupDigest) {
        fail('target changed after the backup was taken; aborting without writes');
      }

      const beforeMembers = target.prepare('SELECT * FROM office_members').all();
      const beforeMemberMap = new Map(beforeMembers.map(member => [member.id, member]));
      const beforeHistory = historyDigest(target);

      for (const company of plan.companiesToCreate) {
        target.prepare('INSERT INTO office_companies(id,name,created_at) VALUES(?,?,?)')
          .run(company.targetId, company.name, company.createdAt);
      }
      for (const department of plan.departmentsToCreate) {
        target.prepare(
          "INSERT INTO office_departments(id,name,max_open_tasks,company_id,kind) VALUES(?,?,?,?,'normal')",
        ).run(department.targetId, department.name, department.maxOpenTasks, department.companyId);
      }
      for (const update of plan.memberUpdates) {
        const sets = [];
        const values = [];
        if (update.accountUuid) { sets.push('muse_uuid=?'); values.push(update.accountUuid); }
        if (update.departmentId) { sets.push('home_department=?'); values.push(update.departmentId); }
        if (update.role) { sets.push('role=?'); values.push(update.role); }
        if (update.name) { sets.push('name=?'); values.push(update.name); }
        if (sets.length === 0) continue;
        values.push(update.targetId);
        target.prepare(`UPDATE office_members SET ${sets.join(', ')} WHERE id=?`).run(...values);
      }
      const generated = {};
      for (const member of plan.membersToCreate) {
        let tokenHash = member.tokenHash;
        if (!tokenHash) {
          const token = randomBytes(32).toString('hex');
          tokenHash = createHash('sha256').update(token).digest('hex');
          generated[member.targetId] = token;
        }
        target.prepare(
          `INSERT INTO office_members
           (id,provider_id,muse_uuid,name,home_department,role,token_hash,enabled,presence,last_seen,instance_id)
           VALUES(?,?,?,?,?,?,?,?,'offline',NULL,NULL)`,
        ).run(
          member.targetId, member.providerId, member.museUuid, member.name,
          member.homeDepartmentId, member.role, tokenHash, member.enabled,
        );
      }
      for (const manager of plan.companyManagersToCreate) {
        target.prepare('INSERT INTO office_company_managers(company_id,member_id,created_at) VALUES(?,?,?)')
          .run(manager.companyId, manager.memberId, manager.createdAt);
      }

      const afterMembers = target.prepare('SELECT * FROM office_members').all();
      const afterMemberMap = new Map(afterMembers.map(member => [member.id, member]));
      for (const [memberId, before] of beforeMemberMap) {
        const update = plan._memberUpdateById.get(memberId);
        const expected = { ...before };
        if (update?.accountUuid) expected.muse_uuid = update.accountUuid;
        if (update?.departmentId) expected.home_department = update.departmentId;
        if (update?.role) expected.role = update.role;
        if (update?.name) expected.name = update.name;
        const after = afterMemberMap.get(memberId);
        if (!after || JSON.stringify(after) !== JSON.stringify(expected)) {
          fail(`existing target member ${memberId} changed outside the explicitly confirmed fields; rolling back`);
        }
      }
      const afterHistory = historyDigest(target);
      if (JSON.stringify(beforeHistory) !== JSON.stringify(afterHistory)) {
        fail('target task/meeting history changed unexpectedly during merge; rolling back');
      }
      const foreignKeyViolations = target.prepare('PRAGMA foreign_key_check').all();
      if (foreignKeyViolations.length) {
        fail(`foreign key check failed during merge: ${JSON.stringify(foreignKeyViolations[0])}`);
      }

      if (Object.keys(generated).length > 0) {
        if (!resolvedTokensOut) fail('--tokens-out is required when new members need generated Worker Tokens');
        fs.mkdirSync(path.dirname(resolvedTokensOut), { recursive: true });
        tempTokensPath = `${resolvedTokensOut}.tmp-${process.pid}-${Date.now()}`;
        const tokenFd = fs.openSync(tempTokensPath, 'wx', 0o600);
        try {
          fs.writeFileSync(tokenFd, JSON.stringify({
            version: 1,
            generatedAt: new Date(now()).toISOString(),
            members: generated,
          }, null, 2));
          fs.fsyncSync(tokenFd);
        } finally {
          fs.closeSync(tokenFd);
        }
        if (fs.existsSync(resolvedTokensOut)) {
          fail(`tokens output path already exists; refusing to overwrite: ${resolvedTokensOut}`);
        }
        fs.renameSync(tempTokensPath, resolvedTokensOut);
        tempTokensPath = null;
        finalTokensPath = resolvedTokensOut;
        try { fs.chmodSync(resolvedTokensOut, 0o600); } catch { /* best effort on Windows */ }
      }

      target.exec('COMMIT');
      finalTokensPath = null;
      return publicReport('apply', plan, {
        backup: resolvedBackup,
        tokensOut: resolvedTokensOut && Object.keys(generated).length > 0 ? resolvedTokensOut : null,
        generatedTokens: Object.keys(generated).length,
        verification: {
          applied: true,
          backupConsistent: true,
          existingMembersPreserved: true,
          explicitMemberUpdatesVerified: true,
          historyUnchanged: true,
          foreignKeyCheck: 'ok',
        },
      });
    } catch (error) {
      try { target.exec('ROLLBACK'); } catch { /* ignore */ }
      if (finalTokensPath) {
        try {
          fs.unlinkSync(finalTokensPath);
        } catch (cleanupError) {
          error.message = `${error.message}; failed to remove token file ${finalTokensPath}: ${cleanupError.message}`;
        }
      }
      throw error;
    }
  } finally {
    if (tempTokensPath) {
      try { fs.unlinkSync(tempTokensPath); } catch { /* ignore */ }
    }
    try { target?.close(); } catch { /* ignore */ }
    try { source.db.close(); } catch { /* ignore */ }
  }
}

export function emitMappingTemplate({ sourcePath, targetPath, outputPath }) {
  const source = openReadOnly(sourcePath, 'source');
  const target = openReadOnly(targetPath, 'target');
  try {
    const src = inspectOfficeDb(source.db, 'source');
    const dst = inspectOfficeDb(target.db, 'target');
    const template = {
      version: MERGE_MAPPING_VERSION,
      _instructions: [
        'Fill targetId for every source company, department and member.',
        'Use an existing target ID to preserve/attach to that target row, or a new stable ID to create one.',
        'Existing target rows not referenced as targetId must be listed under preserve.',
        'No automatic matching by name, alias, role or account UUID is performed.',
        'Existing target member token hashes are never changed; omit tokenHash unless reusing an explicit hash for a new member.',
        'To rebind an existing target member to the source account UUID, set rebindAccountUuid to the source account UUID and confirmRebind: true.',
        'To transfer an existing target member, set departmentId and confirmTransfer: true; to change role, set role and confirmRole: true.',
        'To rename an existing target member, set name and confirmRename: true.',
        'Only explicitly confirmed fields are updated; member ID, token hash, connector instance and history are preserved.',
      ].join(' '),
      companies: Object.fromEntries(src.companies.map(company => [company.id, {
        targetId: '', sourceName: company.name,
      }])),
      departments: Object.fromEntries(
        src.departments.filter(department => department.kind !== 'talent_pool').map(department => [department.id, {
          targetId: '', sourceName: department.name, sourceCompanyId: department.company_id,
        }]),
      ),
      members: Object.fromEntries(src.members.map(member => [member.id, {
        targetId: '', sourceName: member.name, sourceRole: member.role, sourceDepartmentId: member.home_department,
        rebindAccountUuid: '', confirmRebind: false,
        departmentId: '', confirmTransfer: false,
        role: '', confirmRole: false,
        name: '', confirmRename: false,
      }])),
      preserve: { companies: [], departments: [], members: [] },
      _targetInventory: {
        companies: dst.companies.map(company => ({ id: company.id, name: company.name })),
        departments: dst.departments.filter(department => department.kind !== 'talent_pool')
          .map(department => ({ id: department.id, name: department.name, companyId: department.company_id })),
        members: dst.members.map(member => ({
          id: member.id, name: member.name, role: member.role, departmentId: member.home_department,
        })),
      },
    };
    const resolved = path.resolve(outputPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, JSON.stringify(template, null, 2));
    return { written: resolved, source: { companies: src.companies.length, members: src.members.length }, target: { companies: dst.companies.length, members: dst.members.length } };
  } finally {
    try { source.db.close(); } catch { /* ignore */ }
    try { target.db.close(); } catch { /* ignore */ }
  }
}
