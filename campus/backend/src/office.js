import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OfficeScheduler, officeKeyForMemberId } from '../../../src/office-scheduler.js';
import { claimVaultKeyFile, releaseVaultKeyFile } from '../../../src/vault.js';
import { createOfficeRoutes, matchOfficeRoute } from '../../../src/office-routes.js';
import { directoryMembers, directoryOverview, officeSummary } from '../../../src/office-directory.js';
import { publicMeetingRooms } from './meeting-room-public.js';
import {
  accountBinding,
  chatBridgeClaim,
  chatBridgeComplete,
  chatBridgePresence,
  chatCreate,
  chatGet,
  chatOpenBridgeClaim,
  chatOpenBridgeComplete,
  chatOpenCreate,
  chatOpenGet,
  chatStatus,
  operatorSummary,
  taskSummary,
} from '../../../src/office-collaboration.js';

/**
 * Open the canonical office SQLite database used by the campus chain. The
 * office scheduler is the single source of truth for companies, departments,
 * members, talent-pool state, jobs and meetings. The campus backend never
 * stores a second copy of employment facts; it only opens this database and
 * exposes a minimal projection plus controlled write routes.
 */
export function openOfficeStore({ dataDir, dbPath, vaultKeyFile, clock = Date.now, officeOptions = {} } = {}) {
  const resolvedDbPath = path.resolve(dbPath || path.join(dataDir, 'office.sqlite3'));
  fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
  const resolvedVaultKey = path.resolve(vaultKeyFile || path.join(path.dirname(resolvedDbPath), 'vault.key'));
  const vaultOwner = 'campus-office:' + randomUUID();
  claimVaultKeyFile(resolvedVaultKey, vaultOwner);
  let db = null;
  let office;
  try {
    db = new DatabaseSync(resolvedDbPath);
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    office = new OfficeScheduler(db, { clock, ...officeOptions });
    office.start();
  } catch (error) {
    try { db?.close(); } catch { /* ignore */ }
    releaseVaultKeyFile(vaultOwner);
    throw error;
  }
  let closed = false;
  return {
    office,
    db,
    dbPath: resolvedDbPath,
    vaultKeyFile: resolvedVaultKey,
    close() {
      if (closed) return;
      closed = true;
      office.stop();
      try { db.close(); } catch { /* ignore */ }
      releaseVaultKeyFile(vaultOwner);
    },
  };
}

function workerOnly(routes) {
  return Object.fromEntries(Object.entries(routes).filter(([key]) => key.split(' ')[1]?.startsWith('/api/office/worker/')));
}

export function createOfficeAdapter({ office, dataKind = 'unconfigured' }) {
  const allRoutes = createOfficeRoutes(office);
  const workerRoutes = workerOnly(allRoutes);
  return {
    office,
    overview: () => directoryOverview(office, { dataKind }),
    members: (query = {}) => directoryMembers(office, {
      scope: query.scope,
      id: query.id,
      cursor: query.cursor,
      limit: query.limit,
    }),
    officeByKey: (officeKey) => officeSummary(office, officeKey),
    operator: (actor) => operatorSummary(office, actor),
    taskSummary: (actor, query) => taskSummary(office, actor, query),
    chatStatus: (actor, query) => chatStatus(office, actor, query),
    chatCreate: (actor, body) => chatCreate(office, actor, body),
    chatGet: (actor, requestId) => chatGet(office, actor, requestId),
    chatBridgePresence: (actor, body) => chatBridgePresence(office, actor, body),
    chatBridgeClaim: (actor, body) => chatBridgeClaim(office, actor, body),
    chatBridgeComplete: (actor, requestId, body) => chatBridgeComplete(office, actor, requestId, body),
    accountBinding: (actor, officeKey) => accountBinding(office, actor, officeKey),
    chatOpenCreate: (actor, body) => chatOpenCreate(office, actor, body),
    chatOpenGet: (actor, requestId) => chatOpenGet(office, actor, requestId),
    chatOpenBridgeClaim: (actor, body) => chatOpenBridgeClaim(office, actor, body),
    chatOpenBridgeComplete: (actor, requestId, body) => chatOpenBridgeComplete(office, actor, requestId, body),
    hire: (actor, memberId, departmentId) => office.hireMember(actor, memberId, departmentId),
    submit: (actor, body) => office.submit(actor, body),
    returnToPool: (actor, memberId) => office.returnMemberToTalentPool(actor, memberId),
    meetingRooms: () => publicMeetingRooms(office.db),
    meetingsFor: (actor) => office.meetingsFor(actor),
    meetingFor: (actor, meetingId) => office.meetingFor(actor, meetingId),
    createMeeting: (actor, body) => office.createMeeting(actor, body),
    cancelMeeting: (actor, meetingId) => office.cancelMeeting(actor, meetingId),
    registerTalent: (body) => {
      const result = office.registerTalentMember(body);
      return {
        memberId: result.id,
        officeKey: officeKeyForMemberId(result.id),
        officeRoute: `/office/${officeKeyForMemberId(result.id)}`,
        providerId: result.providerId,
        displayName: result.name,
        role: result.role,
        inTalentPool: result.inTalentPool,
        workerToken: result.workerToken,
      };
    },
    addMember: (body) => {
      const result = office.addMember(body);
      return {
        memberId: result.id,
        officeKey: officeKeyForMemberId(result.id),
        officeRoute: `/office/${officeKeyForMemberId(result.id)}`,
        providerId: result.providerId,
        displayName: result.name,
        role: result.role,
        departmentId: result.departmentId,
        workerToken: result.workerToken,
      };
    },
    addCompany: (body) => office.addCompany(body),
    addDepartment: (body) => office.addDepartment(body),
    setDepartmentCompany: (departmentId, body) => office.setDepartmentCompany(departmentId, body),
    setCompanyManager: (companyId, memberId) => office.setCompanyManager(companyId, memberId),
    clearCompanyManager: (companyId) => office.clearCompanyManager(companyId),
    authenticateWorker: (header) => office.authenticate(header),
    matchWorkerRoute: (method, pathname) => matchOfficeRoute(workerRoutes, method, pathname),
  };
}
