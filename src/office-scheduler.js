import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { protectField, unprotectField } from './vault.js';
import {
  MEETINGS_SCHEMA, advanceMeetings, cancelMeeting, createMeeting,
  meetingForViewer, meetingSnapshot, migrateMeetings,
} from './office-meetings.js';
import { CONNECTOR_LEASE_MS, isCloudConnectorInstance } from './office-cloud-connector.js';

const ACTIVE = "'leased','running','uncertain'";
const LIVE = "'queued','leased','running','uncertain'";
const id = () => randomUUID();
const digest = value => createHash('sha256').update(value).digest('hex');
const clip = (value, name, max=2000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('invalid '+name);
  return value.trim();
};
const nullable = value => value == null || value === '' ? null : clip(value,'identifier',128);
function integer(value,min,max,name) {
  if (!Number.isSafeInteger(value) || value<min || value>max) throw new Error('invalid '+name);
  return value;
}
function fail(message, status=400) { const e=new Error(message); e.status=status; throw e; }
const OFFICE_PROVIDER_IDS = new Set(['muse', 'hark', 'cue', 'xiaodou', 'dot', 'gemini', 'grok', 'instinct', 'api', 'cli']);
export const OFFICE_EXECUTOR_PROVIDERS = new Set(['muse']);
const ACCOUNT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TALENT_POOL_DEPARTMENT_ID = '__talent_pool__';
const memberProviderId = member => member.provider_id ?? 'muse';
const memberCanExecute = member => OFFICE_EXECUTOR_PROVIDERS.has(memberProviderId(member));
// The stable public office key is derived from the internal member ID. It does
// not depend on provider/account UUID, department, company, role or talent-pool
// state, so hiring, transfers and returning to the pool never move an office.
export function officeKeyForMemberId(memberId) {
  return 'muse_' + createHash('sha256').update('muse-office:' + String(memberId)).digest('hex').slice(0, 24);
}
export function memberAccountOf(member) {
  return { providerId: memberProviderId(member), accountUuid: member.muse_uuid };
}
export function memberCapabilities(member, { inTalentPool = false } = {}) {
  const providerId = memberProviderId(member);
  const executable = OFFICE_EXECUTOR_PROVIDERS.has(providerId);
  const active = !!member.enabled && !inTalentPool;
  return {
    execute: executable,
    claim: executable && active,
    dispatch: executable && active,
    meeting: executable && active,
    chat: providerId === 'muse' || providerId === 'hark',
  };
}
function normalizedProviderId(value) {
  if (value == null || value === '') return 'muse';
  if (typeof value !== 'string') fail('invalid provider ID');
  const providerId = value.trim();
  if (!OFFICE_PROVIDER_IDS.has(providerId)) fail('invalid provider ID');
  return providerId;
}
function memberAccountUuid(body, providerId) {
  const hasAccountUuid = body.accountUuid != null && body.accountUuid !== '';
  const hasMuseUuid = body.museUuid != null && body.museUuid !== '';
  if (!hasAccountUuid && !hasMuseUuid) fail('account UUID is required');
  if (!hasAccountUuid && providerId !== 'muse') fail('accountUuid is required for non-Muse members');
  if (hasAccountUuid && hasMuseUuid) {
    const accountUuid = clip(body.accountUuid, 'account UUID', 36).toLowerCase();
    const museUuid = clip(body.museUuid, 'Muse UUID', 36).toLowerCase();
    if (accountUuid !== museUuid) fail('conflicting account UUID');
  }
  const uuid = clip(hasAccountUuid ? body.accountUuid : body.museUuid,
    hasAccountUuid ? 'account UUID' : 'Muse UUID', 36);
  if (!ACCOUNT_UUID_RE.test(uuid)) fail(hasAccountUuid ? 'invalid account UUID' : 'invalid Muse UUID');
  return uuid.toLowerCase();
}
const SCHEMA = `
CREATE TABLE IF NOT EXISTS office_companies (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS office_company_managers (
 company_id TEXT PRIMARY KEY REFERENCES office_companies(id),
 member_id TEXT NOT NULL UNIQUE REFERENCES office_members(id),
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS office_departments (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, max_open_tasks INTEGER NOT NULL CHECK(max_open_tasks BETWEEN 1 AND 100),
 company_id TEXT REFERENCES office_companies(id), kind TEXT NOT NULL DEFAULT 'normal'
);
CREATE TABLE IF NOT EXISTS office_members (
 id TEXT PRIMARY KEY, provider_id TEXT NOT NULL DEFAULT 'muse', muse_uuid TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
 home_department TEXT NOT NULL REFERENCES office_departments(id),
 role TEXT NOT NULL CHECK(role IN ('manager','employee')),
 token_hash TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1,
 presence TEXT NOT NULL DEFAULT 'offline' CHECK(presence IN ('ready','busy','offline')),
 last_seen INTEGER, instance_id TEXT
);
CREATE TABLE IF NOT EXISTS office_transfers (
 id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES office_members(id),
 source_id TEXT NOT NULL REFERENCES office_departments(id), destination_id TEXT NOT NULL REFERENCES office_departments(id),
 requested_by TEXT NOT NULL, dedupe_key TEXT NOT NULL, request_hash TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('requested','active','denied','returned','expired')),
 duration_ms INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER, updated_at INTEGER NOT NULL, UNIQUE(requested_by,dedupe_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS office_single_transfer ON office_transfers(member_id) WHERE state IN ('requested','active');
CREATE TABLE IF NOT EXISTS office_jobs (
 id TEXT PRIMARY KEY, department_id TEXT NOT NULL REFERENCES office_departments(id), requester TEXT NOT NULL,
 dedupe_key TEXT NOT NULL, request_hash TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL, priority INTEGER NOT NULL,
 target_member TEXT REFERENCES office_members(id), assigned_member TEXT REFERENCES office_members(id),
 state TEXT NOT NULL CHECK(state IN ('queued','leased','running','uncertain','succeeded','failed','cancelled')),
 lease_id TEXT, lease_version INTEGER NOT NULL DEFAULT 0, lease_until INTEGER, lease_instance TEXT,
 result TEXT, visible_reply TEXT, progress_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(requester,dedupe_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS office_single_job ON office_jobs(assigned_member) WHERE state IN ('leased','running','uncertain');
CREATE INDEX IF NOT EXISTS office_queue ON office_jobs(department_id,state,priority,created_at);
CREATE INDEX IF NOT EXISTS office_daily_tasks ON office_jobs(department_id,created_at);
CREATE INDEX IF NOT EXISTS office_lease_expiry ON office_jobs(lease_until) WHERE state IN ('leased','running');
CREATE TABLE IF NOT EXISTS office_manager_messages (
 id TEXT PRIMARY KEY, sender_id TEXT NOT NULL REFERENCES office_members(id),
 recipient_id TEXT NOT NULL REFERENCES office_members(id), dedupe_key TEXT NOT NULL, request_hash TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, UNIQUE(sender_id,dedupe_key)
);
CREATE TABLE IF NOT EXISTS office_events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor TEXT NOT NULL, kind TEXT NOT NULL, target TEXT
);
`;

function migrateOfficeDepartments(db) {
  const columns=new Set(db.prepare('PRAGMA table_info(office_departments)').all().map(c=>c.name));
  if(!columns.has('company_id'))db.exec('ALTER TABLE office_departments ADD COLUMN company_id TEXT REFERENCES office_companies(id)');
  if(!columns.has('kind'))db.exec("ALTER TABLE office_departments ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal'");
  const row=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='office_departments'").get();
  const globalNameUnique=row&&(/name\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(row.sql)||/UNIQUE\s*\(\s*name\s*\)/i.test(row.sql));
  if(globalNameUnique){
    // The original table declared name UNIQUE across the whole group. Rebuild it in
    // one transaction, preserving every id and history row, then scope uniqueness
    // to each company (or to group-direct departments when company_id IS NULL).
    const wasOn=db.prepare('PRAGMA foreign_keys').get()?.foreign_keys===1;
    try{
      db.exec('PRAGMA foreign_keys=OFF');
      db.exec('BEGIN IMMEDIATE');
      try{
        const before=db.prepare('SELECT COUNT(*) AS n FROM office_departments').get().n;
        db.exec(`CREATE TABLE office_departments__migrate (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, max_open_tasks INTEGER NOT NULL CHECK(max_open_tasks BETWEEN 1 AND 100),
 company_id TEXT REFERENCES office_companies(id), kind TEXT NOT NULL DEFAULT 'normal'
)`);
        db.exec(`INSERT INTO office_departments__migrate(id,name,max_open_tasks,company_id,kind)
 SELECT id,name,max_open_tasks,company_id,COALESCE(kind,'normal') FROM office_departments`);
        const after=db.prepare('SELECT COUNT(*) AS n FROM office_departments__migrate').get().n;
        if(after!==before)throw new Error('department migration row count mismatch');
        db.exec('DROP TABLE office_departments');
        db.exec('ALTER TABLE office_departments__migrate RENAME TO office_departments');
        const violations=db.prepare('PRAGMA foreign_key_check').all();
        if(violations.length)throw new Error('department migration foreign key check failed: '+JSON.stringify(violations[0]));
        db.exec('COMMIT');
      }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
    } finally {
      db.exec('PRAGMA foreign_keys='+(wasOn?'ON':'OFF'));
    }
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS office_departments_company_name ON office_departments(company_id,name) WHERE kind='normal' AND company_id IS NOT NULL");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS office_departments_direct_name ON office_departments(name) WHERE kind='normal' AND company_id IS NULL");
}

export class OfficeScheduler {
 constructor(db,{clock=Date.now,heartbeatMs=45000,presenceMs=600000,leaseMs=90000,tickMs=5000}={}) {
   this.db=db; this.clock=clock; this.heartbeatMs=heartbeatMs; this.presenceMs=presenceMs; this.leaseMs=leaseMs; this.tickMs=tickMs;
   try{db.exec('PRAGMA busy_timeout=5000');}catch{}
   db.exec(SCHEMA + MEETINGS_SCHEMA);
   migrateMeetings(db);
   // Additive migration: company ownership and the isolated internal talent-pool department.
   migrateOfficeDepartments(db);
   let pool=db.prepare("SELECT id FROM office_departments WHERE kind='talent_pool' ORDER BY id LIMIT 1").get();
   if(!pool){
     const reserved=db.prepare('SELECT id FROM office_departments WHERE id=?').get(TALENT_POOL_DEPARTMENT_ID);
     if(reserved){db.prepare("UPDATE office_departments SET kind='talent_pool' WHERE id=?").run(TALENT_POOL_DEPARTMENT_ID);pool={id:TALENT_POOL_DEPARTMENT_ID};}
     else{
       try{db.prepare("INSERT INTO office_departments(id,name,max_open_tasks,company_id,kind) VALUES(?,?,?,NULL,'talent_pool')").run(TALENT_POOL_DEPARTMENT_ID,TALENT_POOL_DEPARTMENT_ID,1);}
       catch(e){if(!/UNIQUE/i.test(String(e?.message)))throw e;db.prepare("INSERT INTO office_departments(id,name,max_open_tasks,company_id,kind) VALUES(?,?,?,NULL,'talent_pool')").run(TALENT_POOL_DEPARTMENT_ID,TALENT_POOL_DEPARTMENT_ID+':'+randomBytes(4).toString('hex'),1);}
       pool={id:TALENT_POOL_DEPARTMENT_ID};
     }
   }
   this.talentPoolId=pool.id;
   // Upgrade already-created phase-3 databases without replacing their data.
   const memberColumns=new Set(db.prepare('PRAGMA table_info(office_members)').all().map(c=>c.name));
   if(!memberColumns.has('provider_id'))db.exec("ALTER TABLE office_members ADD COLUMN provider_id TEXT NOT NULL DEFAULT 'muse'");
   const columns=new Set(db.prepare('PRAGMA table_info(office_jobs)').all().map(c=>c.name));
   if(!columns.has('mode'))db.exec("ALTER TABLE office_jobs ADD COLUMN mode TEXT NOT NULL DEFAULT 'task'");
   if(!columns.has('plan_status'))db.exec("ALTER TABLE office_jobs ADD COLUMN plan_status TEXT");
   // Additive migration for member messaging: keep every historical message row
   // and its existing content; only read receipts are new and start as unread.
   const messageColumns=new Set(db.prepare('PRAGMA table_info(office_manager_messages)').all().map(c=>c.name));
   if(!messageColumns.has('read_at'))db.exec('ALTER TABLE office_manager_messages ADD COLUMN read_at INTEGER');
   db.exec('CREATE INDEX IF NOT EXISTS office_manager_messages_recipient_read ON office_manager_messages(recipient_id, read_at)');
   db.exec('CREATE INDEX IF NOT EXISTS office_manager_messages_sender_created ON office_manager_messages(sender_id, created_at)');
   this.sweep();
 }
 tx(fn) {
   if(this.inTx)return fn();
   this.db.exec('BEGIN IMMEDIATE');this.inTx=true;
   try {const result=fn();this.db.exec('COMMIT');return result;}
   catch(e){this.db.exec('ROLLBACK');throw e;}
   finally{this.inTx=false;}
 }
  event(actor,kind,target) { this.db.prepare('INSERT INTO office_events(ts,actor,kind,target) VALUES(?,?,?,?)').run(this.clock(),actor,kind,target); }
  audit(actor,action,target,detail=null) {
   // office_events is always present; also mirror into the application audit log when available.
   if(!this.db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='audit_log'").get())return;
   this.db.prepare('INSERT INTO audit_log(ts,actor,action,target,detail,ip) VALUES(?,?,?,?,?,NULL)')
     .run(this.clock(),actor??'local',action,target??null,detail==null?null:JSON.stringify(detail));
  }
  isTalentPoolDepartment(departmentId) { return departmentId===this.talentPoolId; }
  isTalentPoolHome(departmentId) { return this.isTalentPoolDepartment(departmentId); }
  optionalCompanyId(value) {
   if(value==null||value==='')return null;
   const companyId=clip(value,'company ID',128);
   if(!this.db.prepare('SELECT id FROM office_companies WHERE id=?').get(companyId))fail('company not found',404);
   return companyId;
  }
  departmentNameTaken(name,companyId,excludeId='') {
   const row=companyId==null
     ? this.db.prepare("SELECT id FROM office_departments WHERE kind='normal' AND company_id IS NULL AND name=? AND id<>?").get(name,excludeId)
     : this.db.prepare("SELECT id FROM office_departments WHERE kind='normal' AND company_id=? AND name=? AND id<>?").get(companyId,name,excludeId);
   return !!row;
  }
  // Company managers are explicitly designated, distinct from a department
  // head (role='manager' in a department). A company manager may manage every
  // department of their own company, but never another company or a group-direct
  // department. The designation is only valid while the member is an enabled
  // manager whose home department belongs to that company.
  companyManagerOf(memberId) {
   const row=this.db.prepare(`SELECT cm.company_id AS company_id
     FROM office_company_managers cm
     JOIN office_members m ON m.id=cm.member_id
     JOIN office_departments d ON d.id=m.home_department
     WHERE cm.member_id=? AND m.enabled=1 AND m.role='manager'
       AND d.kind='normal' AND d.company_id=cm.company_id`).get(memberId);
   return row?.company_id??null;
  }
  companyManagerForCompany(companyId) {
   const row=this.db.prepare(`SELECT m.*
     FROM office_company_managers cm
     JOIN office_members m ON m.id=cm.member_id
     JOIN office_departments d ON d.id=m.home_department
     WHERE cm.company_id=? AND m.enabled=1 AND m.role='manager'
       AND d.kind='normal' AND d.company_id=cm.company_id`).get(companyId);
   return row??null;
  }
  setCompanyManager(companyId,memberId) {return this.tx(()=>{
   const targetCompany=clip(companyId,'company ID',128);
   if(!this.db.prepare('SELECT id FROM office_companies WHERE id=?').get(targetCompany))fail('company not found',404);
   const member=this.member(clip(memberId,'member ID',128));
   if(member.role!=='manager')fail('company manager must be a department manager',409);
   if(this.isTalentPoolHome(member.home_department))fail('talent pool members cannot manage a company',409);
   const homeDept=this.department(member.home_department);
   if(homeDept.company_id!==targetCompany)fail('company manager must belong to a department of the company',409);
   if(this.db.prepare('SELECT company_id FROM office_company_managers WHERE member_id=? AND company_id<>?').get(member.id,targetCompany))fail('member already manages another company',409);
   const existing=this.db.prepare('SELECT member_id FROM office_company_managers WHERE company_id=?').get(targetCompany);
   if(existing?.member_id===member.id)return {companyId:targetCompany,memberId:member.id,repeated:true};
   this.db.prepare('DELETE FROM office_company_managers WHERE company_id=?').run(targetCompany);
   this.db.prepare('INSERT INTO office_company_managers(company_id,member_id,created_at) VALUES(?,?,?)').run(targetCompany,member.id,this.clock());
   this.event('owner','company.manager_set',targetCompany);
   this.audit('owner','company.manager_set',targetCompany,{memberId:member.id});
   return {companyId:targetCompany,memberId:member.id};
  });}
  clearCompanyManager(companyId) {return this.tx(()=>{
   const targetCompany=clip(companyId,'company ID',128);
   if(!this.db.prepare('SELECT id FROM office_companies WHERE id=?').get(targetCompany))fail('company not found',404);
   const existing=this.db.prepare('SELECT member_id FROM office_company_managers WHERE company_id=?').get(targetCompany);
   if(!existing)return {companyId:targetCompany,cleared:true,repeated:true};
   this.db.prepare('DELETE FROM office_company_managers WHERE company_id=?').run(targetCompany);
   this.event('owner','company.manager_cleared',targetCompany);
   this.audit('owner','company.manager_clear',targetCompany,{memberId:existing.member_id});
   return {companyId:targetCompany,cleared:true};
  });}
  managedDepartments(actor) {
   const m=this.manager(actor);
   const companyId=this.companyManagerOf(m.id);
   if(companyId){
     return this.db.prepare("SELECT * FROM office_departments WHERE kind='normal' AND (company_id=? OR id=?) ORDER BY name").all(companyId,m.home_department);
   }
   return [this.department(m.home_department)];
  }
  canManageDepartment(actor,departmentId) {
   if(actor==='owner')return true;
   const m=this.member(actor);
   if(m.role!=='manager')return false;
   const dept=this.department(departmentId);
   if(m.home_department===dept.id)return true;
   const companyId=this.companyManagerOf(m.id);
   return companyId!=null&&dept.company_id===companyId;
  }
 start() { if(!this.timer){this.timer=setInterval(()=>{try{this.sweep();this.lastSweepError=null;}catch{this.lastSweepError='scheduler maintenance failed';}},this.tickMs);this.timer.unref?.();} }
 stop() {clearInterval(this.timer);this.timer=null;}
 sweep() {return this.tx(()=>{
   this.sweepLocked();
   advanceMeetings(this);
 });}
 createMeeting(actor,body){return createMeeting(this,actor,body);}
 cancelMeeting(actor,meetingId){return cancelMeeting(this,actor,meetingId);}
  meetingsFor(viewer='owner'){return meetingSnapshot(this.db,{viewer});}
  meetingFor(viewer,meetingId){return meetingForViewer(this.db,meetingId,viewer);}
 sweepLocked() {
   const now=this.clock();
   const expired=this.db.prepare(`SELECT j.id,j.assigned_member,j.lease_instance,m.enabled,m.home_department
     FROM office_jobs j LEFT JOIN office_members m ON m.id=j.assigned_member
     WHERE j.state IN ('leased','running') AND j.lease_until<=?`).all(now);
   for(const job of expired){
     // Cloud connector tasks have no background worker to renew their lease.
     // Keep them alive for as long as the assigned member is still employed;
     // only disabling/returning the member (or owner reconciliation) ends it.
     if(isCloudConnectorInstance(job.assigned_member,job.lease_instance)&&job.enabled===1&&job.home_department!==this.talentPoolId){
       this.db.prepare('UPDATE office_jobs SET lease_until=? WHERE id=?').run(now+CONNECTOR_LEASE_MS,job.id);
       continue;
     }
     this.db.prepare("UPDATE office_jobs SET state='uncertain',updated_at=? WHERE id=?").run(now,job.id);this.event('scheduler','job.uncertain',job.id);
   }
   // Connector tasks that already fell into `uncertain` before this rule
   // existed (or during an employment gap) are resumed for an employed member.
   const quarantined=this.db.prepare(`SELECT j.id,j.assigned_member,j.lease_instance,m.enabled,m.home_department
     FROM office_jobs j LEFT JOIN office_members m ON m.id=j.assigned_member
     WHERE j.state='uncertain'`).all();
   for(const job of quarantined){
     if(isCloudConnectorInstance(job.assigned_member,job.lease_instance)&&job.enabled===1&&job.home_department!==this.talentPoolId){
       this.db.prepare("UPDATE office_jobs SET state='running',lease_until=?,updated_at=? WHERE id=? AND state='uncertain'").run(now+CONNECTOR_LEASE_MS,now,job.id);
       this.event('scheduler','job.resumed',job.id);
     }
   }
   for(const t of this.db.prepare("SELECT * FROM office_transfers WHERE state='active' AND expires_at<=?").all(now)){
     if(this.activeJob(t.member_id))continue; // don't move a worker mid-execution
     this.db.prepare("UPDATE office_transfers SET state='expired',updated_at=? WHERE id=?").run(now,t.id);this.event('scheduler','transfer.expired',t.id);
   }
 }
  department(id) { const d=this.db.prepare('SELECT * FROM office_departments WHERE id=?').get(id);if(!d||d.kind==='talent_pool'||this.isTalentPoolDepartment(id))fail('department not found',404);return d; }
  member(id) { const m=this.db.prepare('SELECT * FROM office_members WHERE id=?').get(id);if(!m||!m.enabled)fail('member not found or disabled',404);return m; }
 authenticate(header) {
   if(typeof header!=='string'||!/^Bearer [a-f0-9]{64}$/.test(header)) fail('worker unauthorized',401);
   const m=this.db.prepare('SELECT id FROM office_members WHERE token_hash=? AND enabled=1').get(digest(header.slice(7)));
   if(!m)fail('worker unauthorized',401);return m.id;
 }
  manager(actor) {const m=this.member(actor);if(m.role!=='manager')fail('manager role required',403);if(this.isTalentPoolHome(m.home_department))fail('department permission denied',403);return m;}
  ownerOrManager(actor,dept) {
   if(actor==='owner')return;
   const m=this.manager(actor);
   const department=typeof dept==='string'?this.department(dept):dept;
   const managedCompany=this.companyManagerOf(m.id);
   if(m.home_department!==department.id&&(managedCompany==null||managedCompany!==department.company_id))fail('department permission denied',403);
  }
 activeJob(member) { return this.db.prepare(`SELECT * FROM office_jobs WHERE assigned_member=? AND state IN (${ACTIVE})`).get(member); }
  activeJobWork(member) {
    const job=this.activeJob(member);
    if(!job)return null;
    return {
      id:job.id,
      departmentId:job.department_id,
      title:unprotectField(job.title),
      prompt:unprotectField(job.prompt),
      mode:job.mode,
      leaseId:job.lease_id,
      leaseVersion:job.lease_version,
      leaseUntil:job.lease_until,
    };
  }
 transferFor(member) {return this.db.prepare("SELECT * FROM office_transfers WHERE member_id=? AND state='active'").get(member);}
 effectiveDepartment(member) {return this.transferFor(member.id)?.destination_id??member.home_department;}
 canExecute(member) {return memberCanExecute(member);}
  available(member,now=this.clock()) {
   if(this.isTalentPoolHome(member.home_department))return false;
   const t=this.transferFor(member.id);
   return memberCanExecute(member) &&
      !!member.enabled && member.presence==='ready' && member.last_seen!=null &&
       now-member.last_seen<=this.presenceMs && !this.activeJob(member.id) && (!t||t.expires_at>now);
 }
  addDepartment(body) {return this.tx(()=>{
   const name=clip(body.name,'department name',80), max=integer(body.maxOpenTasks??20,1,100,'maxOpenTasks');
   const companyId=this.optionalCompanyId(body.companyId);
   const dept={id:id(),name,max_open_tasks:max,company_id:companyId,companyId};
   if(this.departmentNameTaken(name,companyId))fail('department name already exists in this organization',409);
   try{this.db.prepare("INSERT INTO office_departments(id,name,max_open_tasks,company_id,kind) VALUES(?,?,?,?,'normal')").run(dept.id,name,max,companyId);}
   catch(e){if(/UNIQUE/i.test(String(e?.message)))fail('department name already exists in this organization',409);throw e;}
   this.event('owner','department.created',dept.id);this.audit('owner','department.create',dept.id,{companyId});return dept;
  });}
  companies() {
   return this.db.prepare(`SELECT c.id,c.name,cm.member_id AS manager_member_id,m.name AS manager_name
     FROM office_companies c
     LEFT JOIN office_company_managers cm ON cm.company_id=c.id
     LEFT JOIN office_members m ON m.id=cm.member_id
     ORDER BY c.name`).all().map(c=>({id:c.id,name:c.name,manager:c.manager_member_id?{id:c.manager_member_id,name:c.manager_name}:null}));
  }
  addCompany(body) {return this.tx(()=>{
   const name=clip(body.name,'company name',80);
   if(this.db.prepare('SELECT id FROM office_companies WHERE name=?').get(name))fail('company already exists',409);
   const company={id:id(),name};
   try{this.db.prepare('INSERT INTO office_companies(id,name,created_at) VALUES(?,?,?)').run(company.id,name,this.clock());}
   catch(e){if(/UNIQUE/i.test(String(e?.message)))fail('company already exists',409);throw e;}
   this.event('owner','company.created',company.id);this.audit('owner','company.create',company.id,{name});return company;
  });}
  setDepartmentCompany(departmentId,bodyOrCompanyId) {return this.tx(()=>{
   const dept=this.department(departmentId);
   let value;
   if(bodyOrCompanyId!==null&&typeof bodyOrCompanyId==='object'){
     if(!Object.prototype.hasOwnProperty.call(bodyOrCompanyId,'companyId'))fail('companyId is required');
     value=bodyOrCompanyId.companyId;
   } else value=bodyOrCompanyId;
   if(value===undefined)fail('companyId is required');
   let companyId=null;
   if(value!==null){
     if(typeof value!=='string'||!value.trim()||value.length>128)fail('companyId must be a company ID or explicit null');
     companyId=this.optionalCompanyId(value);
   }
   if(this.departmentNameTaken(dept.name,companyId,dept.id))fail('department name already exists in this organization',409);
   try{this.db.prepare('UPDATE office_departments SET company_id=? WHERE id=?').run(companyId,dept.id);}
   catch(e){if(/UNIQUE/i.test(String(e?.message)))fail('department name already exists in this organization',409);throw e;}
   // A company manager must keep belonging to a department of the company.
   // Moving their home department out of the company removes the designation;
   // it is never silently retained as cross-company authority.
   const removed=this.db.prepare(`DELETE FROM office_company_managers WHERE NOT EXISTS (
     SELECT 1 FROM office_members m JOIN office_departments d ON d.id=m.home_department
     WHERE m.id=office_company_managers.member_id AND m.role='manager'
       AND d.kind='normal' AND d.company_id=office_company_managers.company_id
   )`).run();
   if(removed.changes)this.event('owner','company.manager_cleared',dept.id);
   this.event('owner','department.company_updated',dept.id);
   this.audit('owner','department.company_update',dept.id,{companyId});
   return {id:dept.id,name:dept.name,max_open_tasks:dept.max_open_tasks,company_id:companyId,companyId};
  });}
  registerTalentMember(body) {return this.tx(()=>{
   const providerId=normalizedProviderId(body.providerId);
   if(providerId!=='muse')fail('talent pool only accepts Muse members',400);
   const uuid=memberAccountUuid(body,'muse');
   const role=body.role??'employee';if(!['employee','manager'].includes(role))fail('invalid role');
   const name=clip(body.name,'member name',80);
   // Legacy compatibility: muse_uuid is globally UNIQUE and this check compares
   // the bare account UUID. Multi-vendor uniqueness is a tracked follow-up
   // migration item; new organization APIs use the internal member ID only.
   if(this.db.prepare('SELECT id FROM office_members WHERE muse_uuid=?').get(uuid))fail('account UUID is already bound to another member',409);
   const memberId=id(),token=randomBytes(32).toString('hex');
   this.db.prepare('INSERT INTO office_members(id,provider_id,muse_uuid,name,home_department,role,token_hash) VALUES(?,?,?,?,?,?,?)')
     .run(memberId,'muse',uuid,name,this.talentPoolId,role,digest(token));
   this.event('owner','talent.registered',memberId);
   this.audit('owner','talent.register',memberId,{providerId:'muse'});
   return {id:memberId,providerId:'muse',accountUuid:uuid,museUuid:uuid,name,role,departmentId:null,inTalentPool:true,workerToken:token};
  });}
  hireMember(actor,memberId,departmentId) {return this.tx(()=>{
   this.sweepLocked();
   let requestedDepartment=departmentId;
   if(actor!=='owner'&&(requestedDepartment==null||requestedDepartment===''))requestedDepartment=this.manager(actor).home_department;
   if(requestedDepartment==null||requestedDepartment==='')fail('department ID is required');
   const target=this.department(clip(requestedDepartment,'department ID',128));
   this.ownerOrManager(actor,target.id);
   const member=this.db.prepare('SELECT * FROM office_members WHERE id=?').get(clip(memberId,'member ID',128));
   if(!member)fail('member not found',404);
   if(memberProviderId(member)!=='muse')fail('only Muse members can be hired from the talent pool',409);
   if(!this.isTalentPoolHome(member.home_department))fail('member is not in the talent pool',409);
   if(!member.enabled)fail('member is disabled and cannot be hired',409);
   if(this.activeJob(member.id))fail('member has an active or uncertain job',409);
   const updated=this.db.prepare('UPDATE office_members SET home_department=? WHERE id=? AND home_department=?')
     .run(target.id,member.id,this.talentPoolId);
   if(updated.changes!==1)fail('member is no longer unassigned in the talent pool',409);
   this.event(actor,'talent.hired',member.id);
   this.audit(actor,'talent.hire',member.id,{departmentId:target.id,companyId:target.company_id??null});
   return {ok:true,id:member.id,departmentId:target.id,companyId:target.company_id??null};
  });}
  returnMemberToTalentPool(actor,memberId) {return this.tx(()=>{
   if(actor!=='owner')fail('only the owner may return members to the talent pool',403);
   this.sweepLocked();
   const member=this.db.prepare('SELECT * FROM office_members WHERE id=?').get(clip(memberId,'member ID',128));
   if(!member)fail('member not found',404);
   if(memberProviderId(member)!=='muse')fail('only Muse members can be returned to the talent pool',409);
   if(this.isTalentPoolHome(member.home_department))return {ok:true,id:member.id,departmentId:null,inTalentPool:true,repeated:true};
   const active=this.activeJob(member.id);
   if(active&&isCloudConnectorInstance(member.id,active.lease_instance))this.revokeConnectorJob(member.id,actor);
   if(this.db.prepare("SELECT id FROM office_jobs WHERE (assigned_member=? OR target_member=?) AND state IN ('queued','leased','running','uncertain') LIMIT 1").get(member.id,member.id))fail('member has unfinished tasks',409);
   if(this.db.prepare("SELECT id FROM office_transfers WHERE member_id=? AND state IN ('requested','active') LIMIT 1").get(member.id))fail('member has a pending or active transfer',409);
   if(this.db.prepare("SELECT m.id FROM office_meetings m JOIN office_meeting_turns t ON t.meeting_id=m.id WHERE m.state='active' AND t.member_id=? LIMIT 1").get(member.id))fail('member has an active meeting',409);
   const from=member.home_department;
   const updated=this.db.prepare('UPDATE office_members SET home_department=? WHERE id=? AND home_department=?')
     .run(this.talentPoolId,member.id,from);
   if(updated.changes!==1)fail('member assignment changed',409);
   const removedManager=this.db.prepare('DELETE FROM office_company_managers WHERE member_id=?').run(member.id);
   if(removedManager.changes)this.event(actor,'company.manager_cleared',member.id);
   this.event(actor,'talent.returned',member.id);
   this.audit(actor,'talent.return',member.id,{fromDepartmentId:from});
   return {ok:true,id:member.id,departmentId:null,inTalentPool:true};
  });}
  dismissMember(actor,memberId) {return this.tx(()=>{
   this.sweepLocked();
   this.manager(actor);
   const member=this.db.prepare('SELECT * FROM office_members WHERE id=?').get(clip(memberId,'member ID',128));
   if(!member)fail('member not found',404);
   if(member.role!=='employee')fail('only employees can be dismissed from a managed department',409);
   if(memberProviderId(member)!=='muse')fail('only Muse members can be dismissed to the talent pool',409);
   if(this.isTalentPoolHome(member.home_department))return {ok:true,id:member.id,departmentId:null,inTalentPool:true,repeated:true};
   if(!this.managedDepartments(actor).some(d=>d.id===member.home_department))fail('department permission denied',403);
   if(this.db.prepare("SELECT m.id FROM office_meetings m JOIN office_meeting_turns t ON t.meeting_id=m.id WHERE m.state='active' AND t.member_id=? LIMIT 1").get(member.id))fail('member has an active meeting',409);
   const now=this.clock();
   const jobs=this.db.prepare("SELECT id FROM office_jobs WHERE (assigned_member=? OR target_member=?) AND state IN ('queued','leased','running','uncertain')").all(member.id,member.id);
   for(const job of jobs){
     this.db.prepare("UPDATE office_jobs SET state='cancelled',lease_version=lease_version+1,updated_at=? WHERE id=?").run(now,job.id);
     this.event(actor,'job.cancelled',job.id);
   }
   const transfers=this.db.prepare("SELECT id FROM office_transfers WHERE member_id=? AND state IN ('requested','active')").all(member.id);
   for(const transfer of transfers){
     this.db.prepare("UPDATE office_transfers SET state='returned',updated_at=? WHERE id=?").run(now,transfer.id);
     this.event(actor,'transfer.returned',transfer.id);
   }
   const from=member.home_department;
   const updated=this.db.prepare('UPDATE office_members SET home_department=? WHERE id=? AND home_department=?')
     .run(this.talentPoolId,member.id,from);
   if(updated.changes!==1)fail('member assignment changed',409);
   const removedManager=this.db.prepare('DELETE FROM office_company_managers WHERE member_id=?').run(member.id);
   if(removedManager.changes)this.event(actor,'company.manager_cleared',member.id);
   this.event(actor,'talent.dismissed',member.id);
   this.audit(actor,'talent.dismiss',member.id,{fromDepartmentId:from,cancelledJobs:jobs.map(j=>j.id)});
   return {ok:true,id:member.id,departmentId:null,inTalentPool:true,cancelledJobs:jobs.length};
  });}
  addMember(body) {return this.tx(()=>{
   const providerId=normalizedProviderId(body.providerId);
   const uuid=memberAccountUuid(body,providerId);
   this.department(body.departmentId);
   const role=body.role??'employee';if(!['employee','manager'].includes(role))fail('invalid role');
   const memberId=id(), token=randomBytes(32).toString('hex'), name=clip(body.name,'member name',80);
   // Same legacy global UNIQUE(muse_uuid) compatibility as registerTalentMember.
   if(this.db.prepare('SELECT id FROM office_members WHERE muse_uuid=?').get(uuid))fail('account UUID is already bound to another member',409);
   this.db.prepare('INSERT INTO office_members(id,provider_id,muse_uuid,name,home_department,role,token_hash) VALUES(?,?,?,?,?,?,?)').run(memberId,providerId,uuid,name,body.departmentId,role,digest(token));
   this.event('owner','member.created',memberId);
   return {id:memberId,providerId,accountUuid:uuid,museUuid:providerId==='muse'?uuid:null,name,role,departmentId:body.departmentId,workerToken:token};
 });}
  rotateToken(memberId) {return this.tx(()=>{
    this.member(memberId);if(this.activeJob(memberId))fail('active or uncertain job must be reconciled first',409);
    const token=randomBytes(32).toString('hex');
    this.db.prepare("UPDATE office_members SET token_hash=?,presence='offline',last_seen=NULL,instance_id=NULL WHERE id=?").run(digest(token),memberId);
    this.event('owner','member.token_rotated',memberId);return {workerToken:token};
  });}
  revokeConnectorJob(memberId,actor) {
    const job=this.activeJob(memberId);
    if(!job||!isCloudConnectorInstance(memberId,job.lease_instance))return null;
    this.db.prepare("UPDATE office_jobs SET state='cancelled',lease_version=lease_version+1,updated_at=? WHERE id=?").run(this.clock(),job.id);
    this.event(actor,'job.cancelled',job.id);
    return job.id;
  }
  setMemberEnabled(memberId,enabled) {return this.tx(()=>{
    if(typeof enabled!=='boolean')fail('enabled must be boolean');
    if(!this.db.prepare('SELECT id FROM office_members WHERE id=?').get(memberId))fail('member not found',404);
    const active=this.activeJob(memberId);
    if(enabled){if(active)fail('active or uncertain job must be reconciled first',409);}
    else if(active&&!isCloudConnectorInstance(memberId,active.lease_instance))fail('active or uncertain job must be reconciled first',409);
    else if(active)this.revokeConnectorJob(memberId,'owner');
    this.db.prepare("UPDATE office_members SET enabled=?,presence='offline',last_seen=NULL,instance_id=NULL WHERE id=?").run(enabled?1:0,memberId);this.event('owner',enabled?'member.enabled':'member.disabled',memberId);return {ok:true};
  });}
 submit(actor,body) {return this.tx(()=>{
   this.sweepLocked();
   const departmentId=clip(body.departmentId,'department ID',128);const dept=this.department(departmentId);
   this.ownerOrManager(actor,departmentId);
   const title=clip(body.title,'title',120),prompt=clip(body.prompt,'prompt',20000);
   const key=clip(body.requestId,'request ID',128), priority=integer(body.priority??0,0,10,'priority');
   const target=nullable(body.targetMemberId);
   const mode=body.mode??'task';
   if(!['task','manager_plan'].includes(mode))fail('invalid job mode');
   if(mode==='manager_plan'&&(actor!=='owner'||!target||this.member(target).role!=='manager'))fail('only owner may request a named manager plan',403);
   const fingerprint=digest(JSON.stringify(mode==='task'?[departmentId,title,prompt,priority,target]:[departmentId,title,prompt,priority,target,mode]));
   const old=this.db.prepare('SELECT id,request_hash,state FROM office_jobs WHERE requester=? AND dedupe_key=?').get(actor,key);
   if(old){if(old.request_hash!==fingerprint)fail('request ID already used for different task',409);return {id:old.id,state:old.state,repeated:true};}
   if(target){
     const m=this.member(target);
     if(this.effectiveDepartment(m)!==departmentId)fail('target not in department',403);
     if(!memberCanExecute(m))fail('target member provider has no cloud execution path',409);
   }
   const count=this.db.prepare(`SELECT COUNT(*) AS n FROM office_jobs WHERE department_id=? AND state IN (${LIVE})`).get(departmentId).n;
   if(count>=dept.max_open_tasks)fail('department active task budget reached',409);
   if(this.db.prepare('SELECT COUNT(*) AS n FROM office_jobs WHERE department_id=? AND created_at>=?').get(departmentId,this.clock()-86400000).n>=100)fail('department rolling 24-hour task limit reached',409);
   const now=this.clock(),jobId=id();
   this.db.prepare("INSERT INTO office_jobs(id,department_id,requester,dedupe_key,request_hash,title,prompt,priority,target_member,state,created_at,updated_at,mode) VALUES(?,?,?,?,?,?,?,?,?,'queued',?,?,?)")
    .run(jobId,departmentId,actor,key,fingerprint,protectField(title),protectField(prompt),priority,target,now,now,mode);
   this.event(actor,'job.queued',jobId);return {id:jobId,state:'queued'};
 });}
 heartbeat(actor,body) {return this.tx(()=>{
   this.sweepLocked();const m=this.member(actor),now=this.clock(),instance=clip(body.instanceId,'instance ID',128);
   if(!['ready','busy','offline'].includes(body.presence))fail('invalid presence');
   if(body.presence==='ready'&&!memberCanExecute(m))fail('member provider has no cloud execution path',409);
   const job=this.activeJob(actor);
   if(m.instance_id&&m.instance_id!==instance&&(job||(m.last_seen!=null&&now-m.last_seen<=this.heartbeatMs)))fail('another device owns this member session',409);
   // Heartbeats don't renew task leases. A worker must renew with the exact fencing token.
   this.db.prepare('UPDATE office_members SET presence=?,last_seen=?,instance_id=? WHERE id=?').run(job?'busy':body.presence,now,instance,actor);
   return {ok:true,activeJobId:job?.id??null,state:job?.state??null};
 });}
  claim(actor,body) {return this.tx(()=>{
   this.sweepLocked();const m=this.member(actor),now=this.clock(),instance=clip(body.instanceId,'instance ID',128);
   if(this.isTalentPoolHome(m.home_department))return {job:null};
   if(m.instance_id!==instance||!this.available(m,now))return {job:null};
   const department=this.effectiveDepartment(m);
   let job=this.db.prepare("SELECT * FROM office_jobs WHERE department_id=? AND state='queued' AND (target_member=? OR (target_member IS NULL AND ?='employee')) ORDER BY priority DESC,created_at,id LIMIT 1").get(department,actor,m.role);
   if(!job){
     // A cross-organization meeting turn may have been queued in the speaker's
     // department before an active loan returned/expired. The explicit invite is
     // member-scoped, so the invited speaker can still claim that meeting-turn
     // job instead of leaving it queued forever in the old department.
     job=this.db.prepare(`SELECT j.* FROM office_jobs j
       JOIN office_meeting_turns turn ON turn.job_id=j.id
       JOIN office_meetings meeting ON meeting.id=turn.meeting_id
       JOIN office_meeting_participants participant
         ON participant.meeting_id=meeting.id AND participant.member_id=?
       WHERE j.state='queued' AND j.target_member=? AND meeting.state='active' AND meeting.scope='cross_org'
       ORDER BY j.priority DESC,j.created_at,j.id LIMIT 1`).get(actor,actor);
   }
   if(!job)return {job:null};
   const leaseId=id(),version=job.lease_version+1,until=now+this.leaseMs;
   this.db.prepare("UPDATE office_jobs SET state='leased',assigned_member=?,lease_id=?,lease_version=?,lease_until=?,lease_instance=?,updated_at=? WHERE id=? AND state='queued'").run(actor,leaseId,version,until,instance,now,job.id);
   this.db.prepare("UPDATE office_members SET presence='busy' WHERE id=?").run(actor);this.event(actor,'job.leased',job.id);
   return {job:{id:job.id,departmentId:job.department_id,title:unprotectField(job.title),prompt:unprotectField(job.prompt),mode:job.mode,leaseId,leaseVersion:version,leaseUntil:until}};
 });}
 checkLease(actor,jobId,body) {
   const job=this.db.prepare('SELECT * FROM office_jobs WHERE id=?').get(jobId);
   if(!job||job.assigned_member!==actor)fail('job not found',404);
   if(job.lease_id!==body.leaseId||job.lease_version!==body.leaseVersion||job.lease_instance!==body.instanceId)fail('lease mismatch',409);
   return job;
 }
 transition(actor,jobId,body,action,{leaseMs=this.leaseMs,connectorReceipt=false}={}) {return this.tx(()=>{
   this.sweepLocked();const member=this.member(actor);const job=this.checkLease(actor,jobId,body);const now=this.clock();
   // Identical completion acknowledgement is safe to retry; it cannot change a final result.
   if(action==='complete'&&['succeeded','failed'].includes(job.state)){
     if(body.state!==job.state||String(body.result??'')!==String(unprotectField(job.result)??''))fail('completion conflicts with previous result',409);
     return {id:jobId,state:job.state,repeated:true,planStatus:job.plan_status??null};
   }
   if(!['leased','running'].includes(job.state)||job.lease_until<=now)fail('lease expired, revoked, or already finalized',409);
   if(action==='start'||action==='renew'){
     const next=action==='start'?'running':job.state,until=now+leaseMs;
     this.db.prepare('UPDATE office_jobs SET state=?,lease_until=?,updated_at=? WHERE id=?').run(next,until,now,jobId);
     if(action==='start'&&job.state!=='running')this.event(actor,'job.started',jobId);return {id:jobId,state:next,leaseUntil:until};
   }
   if(action==='uncertain'){
     this.db.prepare("UPDATE office_jobs SET state='uncertain',updated_at=? WHERE id=?").run(now,jobId);
     this.event(actor,'job.uncertain',jobId);return {id:jobId,state:'uncertain'};
   }
   if(action==='progress'){
     if(job.state!=='running')fail('job is not running',409);
     const message=clip(body.content,'visible reply',10000);
     if(job.progress_at!=null&&now-job.progress_at<750)return {ok:true,throttled:true};
     this.db.prepare('UPDATE office_jobs SET visible_reply=?,progress_at=?,updated_at=? WHERE id=?').run(protectField(message),now,now,jobId);
     if(job.progress_at==null)this.event(actor,'job.visible_reply',jobId);return {ok:true};
   }
   if(action==='complete'){
     if(job.state!=='running'||!['succeeded','failed'].includes(body.state))fail('invalid completion state');
     const result=typeof body.result==='string'?body.result:'';if(result.length>50000)fail('result too long');
     let planStatus=null;
     if(job.mode==='manager_plan'&&body.state==='succeeded'){
       // A manager reply is data, not executable code. All proposals use existing
       // permission/budget checks inside one savepoint; reject the whole batch.
       this.db.exec('SAVEPOINT office_plan');
       try{this.applyManagerPlan(actor,job,result);this.db.exec('RELEASE office_plan');planStatus='applied';}
       catch{this.db.exec('ROLLBACK TO office_plan');this.db.exec('RELEASE office_plan');planStatus='rejected';}
       this.event(actor,'plan.'+planStatus,jobId);
     }
     this.db.prepare('UPDATE office_jobs SET state=?,result=?,plan_status=?,updated_at=? WHERE id=?').run(body.state,result ? protectField(result) : null,planStatus,now,jobId);
     // Only completeConnectorTask marks a first successful delivery as real activity.
     // It opens one normal presence window; it is not a heartbeat.
     const connectorSuccess=connectorReceipt===true&&body.state==='succeeded'&&memberProviderId(member)==='muse'
       &&member.instance_id===job.lease_instance&&isCloudConnectorInstance(actor,job.lease_instance);
     if(connectorSuccess)this.db.prepare("UPDATE office_members SET presence='ready',last_seen=? WHERE id=?").run(now,actor);
     else this.db.prepare("UPDATE office_members SET presence='offline',last_seen=NULL WHERE id=?").run(actor);
     this.event(actor,'job.'+body.state,jobId);return {id:jobId,state:body.state,planStatus};
   }
   fail('unsupported transition');
 });}
  applyManagerPlan(actor,job,result) {
   const manager=this.manager(actor);
   if(!this.canManageDepartment(actor,job.department_id)||job.requester!=='owner'||job.target_member!==actor)fail('invalid manager plan scope',403);
   let plan;
   try{plan=JSON.parse(result.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));}catch{fail('invalid manager JSON');}
   if(!plan||typeof plan!=='object'||Array.isArray(plan)||Object.keys(plan).some(k=>!['tasks','transfers','messages','decisions','meetings'].includes(k)))fail('invalid manager batch');
   const tasks=plan.tasks??[],transfers=plan.transfers??[],messages=plan.messages??[],decisions=plan.decisions??[],meetings=plan.meetings??[];
   const batches=[tasks,transfers,messages,decisions,meetings];
   if(!batches.every(Array.isArray)||batches.reduce((n,b)=>n+b.length,0)>10||batches.some(b=>b.some(p=>!p||typeof p!=='object'||Array.isArray(p))))fail('invalid manager batch');
   if(meetings.length>1)fail('a manager plan may open only one meeting');
   tasks.forEach((p,i)=>this.submit(actor,{departmentId:job.department_id,requestId:job.id+':task:'+i,title:p.title,prompt:p.prompt,priority:p.priority??0,targetMemberId:p.targetMemberId??null}));
   transfers.forEach((p,i)=>this.requestTransfer(actor,{requestId:job.id+':transfer:'+i,memberId:p.memberId,destinationId:job.department_id,durationMinutes:p.durationMinutes??60}));
   messages.forEach((p,i)=>this.sendManagerMessage(actor,{requestId:job.id+':message:'+i,recipientId:p.recipientId,content:p.content}));
   decisions.forEach(p=>this.decideTransfer(actor,p.transferId,{decision:p.decision}));
   meetings.forEach(p=>this.createMeeting(actor,{
     departmentId:job.department_id,chairId:actor,requestId:job.id+':meeting',
     title:p.title,agenda:p.agenda,participantIds:p.participantIds,
   }));
 }
  workerSelf(actor) {
   const m=this.member(actor);
   const providerId=memberProviderId(m);
   const inTalentPool=this.isTalentPoolHome(m.home_department);
   return {id:m.id,providerId,accountUuid:m.muse_uuid,museUuid:providerId==='muse'?m.muse_uuid:null,name:m.name,role:m.role,departmentId:inTalentPool?null:m.home_department,inTalentPool,officeKey:officeKeyForMemberId(m.id)};
  }
 resolveUncertain(jobId,body) {return this.tx(()=>{
   this.sweepLocked();const job=this.db.prepare('SELECT * FROM office_jobs WHERE id=?').get(jobId);
   if(!job||job.state!=='uncertain')fail('job is not uncertain',409);
   if(body.confirmStopped!==true)fail('owner confirmation of stopped execution is required');
   if(!['failed','cancelled'].includes(body.state))fail('invalid resolution');
   this.db.prepare('UPDATE office_jobs SET state=?,lease_version=lease_version+1,updated_at=? WHERE id=?').run(body.state,this.clock(),jobId);
   this.db.prepare("UPDATE office_members SET presence='offline',last_seen=NULL,instance_id=NULL WHERE id=?").run(job.assigned_member);
   this.event('owner','job.reconciled',jobId);return {id:jobId,state:body.state};
 });}
  cancelQueued(actor,jobId) {return this.tx(()=>{
   const job=this.db.prepare('SELECT * FROM office_jobs WHERE id=?').get(jobId);if(!job)fail('job not found',404);
   this.ownerOrManager(actor,job.department_id);if(job.state!=='queued')fail('only queued tasks can be cancelled directly',409);
   // Meeting turn jobs are orchestrated by the meeting. A bystander manager
   // in the speaker's department must not be able to cancel/alter a statement
   // through the generic task API; meeting cancellation uses owner internally.
   if(actor!=='owner'&&this.db.prepare('SELECT 1 AS ok FROM office_meeting_turns WHERE job_id=?').get(jobId))fail('meeting turn tasks can only be cancelled through the meeting',409);
   this.db.prepare("UPDATE office_jobs SET state='cancelled',updated_at=? WHERE id=?").run(this.clock(),jobId);this.event(actor,'job.cancelled',jobId);return {id:jobId,state:'cancelled'};
  });}
  requestTransfer(actor,body) {return this.tx(()=>{
   this.sweepLocked();const member=this.member(body.memberId),destination=this.department(body.destinationId),source=member.home_department;
   this.ownerOrManager(actor,destination.id);
   if(this.isTalentPoolHome(source))fail('unassigned talent pool members cannot be borrowed',409);
   if(member.role!=='employee'||source===destination.id)fail('only employees can be borrowed by another department');
   const key=actor==='owner'&&!body.requestId?id():clip(body.requestId,'request ID',128);
   const transferId=id(),now=this.clock(),duration=integer(body.durationMinutes??60,5,1440,'durationMinutes')*60000;
   const fingerprint=digest(JSON.stringify([member.id,destination.id,duration]));
   const old=this.db.prepare('SELECT id,state,request_hash FROM office_transfers WHERE requested_by=? AND dedupe_key=?').get(actor,key);
   if(old){if(old.request_hash!==fingerprint)fail('transfer request ID already used',409);return {id:old.id,state:old.state,repeated:true};}
   if(this.db.prepare("SELECT id FROM office_transfers WHERE member_id=? AND state IN ('requested','active')").get(member.id))fail('transfer already exists',409);
   if(this.db.prepare('SELECT COUNT(*) AS n FROM office_transfers WHERE destination_id=? AND created_at>=?').get(destination.id,now-86400000).n>=50)fail('department rolling 24-hour transfer limit reached',409);
   this.db.prepare("INSERT INTO office_transfers(id,member_id,source_id,destination_id,requested_by,dedupe_key,request_hash,state,duration_ms,created_at,expires_at,updated_at) VALUES(?,?,?,?,?,?,?,'requested',?,?,NULL,?)").run(transferId,member.id,source,destination.id,actor,key,fingerprint,duration,now,now);
   this.event(actor,'transfer.requested',transferId);return {id:transferId,state:'requested'};
 });}
 decideTransfer(actor,transferId,body) {return this.tx(()=>{
   this.sweepLocked();const t=this.db.prepare('SELECT * FROM office_transfers WHERE id=?').get(transferId);if(!t)fail('transfer not found',404);
   const now=this.clock();
   if(body.decision==='return'){
     if(actor!=='owner'){const m=this.manager(actor);if(![t.source_id,t.destination_id].includes(m.home_department))fail('department permission denied',403);}
     if(['returned','expired'].includes(t.state))return {id:t.id,state:t.state,repeated:true};
     if(t.state!=='active')fail('transfer is not active',409);
     if(this.activeJob(t.member_id))fail('employee has active or uncertain job',409);
     this.db.prepare("UPDATE office_transfers SET state='returned',updated_at=? WHERE id=?").run(now,t.id);this.event(actor,'transfer.returned',t.id);return {id:t.id,state:'returned'};
   }
   this.ownerOrManager(actor,t.source_id);
   if((body.decision==='approve'&&t.state==='active')||(body.decision==='deny'&&t.state==='denied'))return {id:t.id,state:t.state,repeated:true};
   if(t.state!=='requested'||!['approve','deny'].includes(body.decision))fail('invalid transfer decision',409);
   if(body.decision==='approve'){
     const member=this.member(t.member_id);
     if(!this.available(member,now))fail('employee is not confirmed available',409);
     if(this.db.prepare("SELECT id FROM office_jobs WHERE target_member=? AND state='queued'").get(member.id))fail('employee has targeted queued tasks',409);
   }
   const state=body.decision==='approve'?'active':'denied';
   this.db.prepare('UPDATE office_transfers SET state=?,expires_at=?,updated_at=? WHERE id=?').run(state,state==='active'?now+t.duration_ms:null,now,t.id);this.event(actor,'transfer.'+state,t.id);return {id:t.id,state};
 });}
  // A manager may always contact another manager (existing cross-department /
  // cross-company collaboration). A manager may contact an employee only in a
  // department they currently manage; an employee may contact only a manager
  // who currently manages the employee's effective department. Effective
  // department follows the existing active-loan rule, so a borrowed employee is
  // contacted by the destination manager and not by the source manager.
  managedEmployee(manager,employee) {
   if(!manager||!employee||manager.role!=='manager'||employee.role!=='employee')return false;
   if(this.isTalentPoolHome(manager.home_department)||this.isTalentPoolHome(employee.home_department))return false;
   try{return this.canManageDepartment(manager.id,this.effectiveDepartment(employee));}catch{return false;}
  }
  canMessageMember(actor,recipient) {
   if(!actor||!recipient||actor.id===recipient.id)return false;
   if(actor.role==='manager'&&recipient.role==='manager')
    return !this.isTalentPoolHome(actor.home_department)&&!this.isTalentPoolHome(recipient.home_department);
   if(actor.role==='manager')return this.managedEmployee(actor,recipient);
   if(recipient.role==='manager')return this.managedEmployee(recipient,actor);
   return false;
  }
  messageView(row) {
   const readAt=row.read_at??null;
   return {id:row.id,senderId:row.sender_id,recipientId:row.recipient_id,content:unprotectField(row.content),
    createdAt:row.created_at,readAt,state:readAt==null?'inboxed':'read'};
  }
  persistMessage(sender,recipient,body,eventKind) {
   const content=clip(body.content,'message',10000),key=clip(body.requestId,'request ID',128);
   const fingerprint=digest(JSON.stringify([recipient.id,content]));
   const old=this.db.prepare('SELECT * FROM office_manager_messages WHERE sender_id=? AND dedupe_key=?').get(sender.id,key);
   if(old){if(old.request_hash!==fingerprint)fail('message request ID already used',409);return {...this.messageView(old),repeated:true};}
   const now=this.clock();
   if(this.db.prepare('SELECT COUNT(*) AS n FROM office_manager_messages WHERE sender_id=? AND created_at>=?').get(sender.id,now-86400000).n>=100)
    fail(sender.role==='manager'?'manager rolling 24-hour message limit reached':'rolling 24-hour message limit reached',409);
   const messageId=id();
   this.db.prepare('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at,read_at) VALUES(?,?,?,?,?,?,?,NULL)')
    .run(messageId,sender.id,recipient.id,key,fingerprint,protectField(content),now);
   this.event(sender.id,eventKind,messageId);
   return {id:messageId,senderId:sender.id,recipientId:recipient.id,content,createdAt:now,readAt:null,state:'inboxed',repeated:false};
  }
  sendManagerMessage(actor,body) {return this.tx(()=>{
   const sender=this.manager(actor);
   const recipientId=clip(body.recipientId,'recipient ID',128);
   const recipient=this.member(recipientId);
   if(recipient.id===sender.id)fail('recipient must be another manager');
   const allowed=recipient.role==='manager'
    ? !this.isTalentPoolHome(recipient.home_department)
    : this.managedEmployee(sender,recipient);
   if(!allowed)fail('message permission denied',403);
   return this.persistMessage(sender,recipient,body,'manager.message');
  });}
  // General member message send: manager↔manager, manager↔managed employee,
  // and managed employee↔manager. Employee↔employee and cross-scope contacts
  // are rejected; sender identity always comes from the authenticated token.
  sendMemberMessage(actor,body) {return this.tx(()=>{
   const sender=this.member(actor);
   if(this.isTalentPoolHome(sender.home_department))fail('department permission denied',403);
   const recipientId=clip(body.recipientId,'recipient ID',128);
   const recipient=this.member(recipientId);
   if(recipient.id===sender.id)fail('cannot send a message to yourself');
   if(!this.canMessageMember(sender,recipient))fail('message permission denied',403);
   return this.persistMessage(sender,recipient,body,sender.role==='manager'?'manager.message':'member.message');
  });}
  inboxRows(actor,limit=100,{unreadOnly=false}={}) {
   if(unreadOnly)return this.db.prepare('SELECT id,sender_id,recipient_id,content,created_at,read_at FROM office_manager_messages WHERE recipient_id=? AND read_at IS NULL ORDER BY created_at ASC,id ASC LIMIT ?').all(actor,limit);
   return this.db.prepare('SELECT id,sender_id,recipient_id,content,created_at,read_at FROM office_manager_messages WHERE sender_id=? OR recipient_id=? ORDER BY created_at DESC,id DESC LIMIT ?').all(actor,actor,limit);
  }
  inbox(actor) {this.member(actor);return this.inboxRows(actor).map(m=>({...m,content:unprotectField(m.content)}));}
  listMessages(actor,query={}) {
   const member=this.member(actor);
   const raw=query.limit;
   const limit=raw===undefined||raw===null||raw===''?100:Number(raw);
   if(!Number.isSafeInteger(limit)||limit<1||limit>100)fail('invalid limit');
   const rawUnread=query.unreadOnly;
   let unreadOnly=false;
   if(rawUnread===true||rawUnread===1||rawUnread==='true'||rawUnread==='1')unreadOnly=true;
   else if(rawUnread!==undefined&&rawUnread!==null&&rawUnread!==''&&rawUnread!==false&&rawUnread!==0&&rawUnread!=='false'&&rawUnread!=='0')fail('invalid unreadOnly');
   const messages=this.inboxRows(member.id,limit,{unreadOnly}).map(row=>({
    ...this.messageView(row),direction:row.sender_id===member.id?'sent':'received',
   }));
   const unreadCount=this.db.prepare('SELECT COUNT(*) AS n FROM office_manager_messages WHERE recipient_id=? AND read_at IS NULL').get(member.id).n;
   // Only the caller's currently authorized contacts are exposed (id/name/role);
   // no account UUIDs, tokens, other departments or non-contact members.
   const contacts=this.db.prepare('SELECT * FROM office_members WHERE enabled=1').all()
    .filter(candidate=>this.canMessageMember(member,candidate))
    .map(candidate=>({id:candidate.id,name:candidate.name,role:candidate.role}))
    .sort((a,b)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id));
   return {time:this.clock(),memberId:member.id,unreadCount,contacts,messages};
  }
  markMessageRead(actor,messageId) {return this.tx(()=>{
   const member=this.member(actor);
   if(typeof messageId!=='string'||!messageId||messageId.length>128)fail('invalid message ID');
   const row=this.db.prepare('SELECT * FROM office_manager_messages WHERE id=?').get(messageId);
   if(!row||(row.sender_id!==member.id&&row.recipient_id!==member.id))fail('message not found',404);
   if(row.recipient_id!==member.id)fail('only the recipient may mark a message read',403);
   if(row.read_at!=null)return {...this.messageView(row),repeated:true};
   const now=this.clock();
   const updated=this.db.prepare('UPDATE office_manager_messages SET read_at=? WHERE id=? AND read_at IS NULL').run(now,row.id);
   this.event(member.id,'message.read',row.id);
   return {...this.messageView({...row,read_at:now}),repeated:updated.changes===0};
  });}
  snapshot() {this.sweep();const now=this.clock();
   const companies=this.db.prepare(`SELECT c.id,c.name,cm.member_id AS manager_member_id,m.name AS manager_name
     FROM office_companies c
     LEFT JOIN office_company_managers cm ON cm.company_id=c.id
     LEFT JOIN office_members m ON m.id=cm.member_id
     ORDER BY c.name`).all().map(c=>({id:c.id,name:c.name,manager:c.manager_member_id?{id:c.manager_member_id,name:c.manager_name}:null}));
   const departments=this.db.prepare("SELECT id,name,max_open_tasks,company_id FROM office_departments WHERE kind<>'talent_pool' ORDER BY name").all()
     .map(d=>({...d,companyId:d.company_id??null}));
   const members=this.db.prepare('SELECT * FROM office_members WHERE home_department<>? ORDER BY name').all(this.talentPoolId).map(m=>{
     const providerId=memberProviderId(m);
     return {
       id:m.id,providerId,accountUuid:m.muse_uuid,museUuid:providerId==='muse'?m.muse_uuid:null,name:m.name,role:m.role,departmentId:m.home_department,effectiveDepartmentId:this.effectiveDepartment(m),
       officeKey:officeKeyForMemberId(m.id),
        enabled:!!m.enabled,status:!m.enabled?'disabled':this.activeJob(m.id)?.state??(m.last_seen!=null&&now-m.last_seen<=this.presenceMs?m.presence:'offline'),
       available:this.available(m,now),lastSeen:m.last_seen,cloudConnector:providerId==='muse'&&isCloudConnectorInstance(m.id,m.instance_id)
     };
   });
   const talentPool=this.db.prepare('SELECT * FROM office_members WHERE home_department=? ORDER BY name').all(this.talentPoolId).map(m=>{
     const providerId=memberProviderId(m);
     return {
       id:m.id,providerId,accountUuid:m.muse_uuid,museUuid:providerId==='muse'?m.muse_uuid:null,name:m.name,role:m.role,enabled:!!m.enabled,
       officeKey:officeKeyForMemberId(m.id),
        status:!m.enabled?'disabled':this.activeJob(m.id)?.state??(m.last_seen!=null&&now-m.last_seen<=this.presenceMs?m.presence:'offline'),
       available:false,lastSeen:m.last_seen,cloudConnector:providerId==='muse'&&isCloudConnectorInstance(m.id,m.instance_id),unassigned:true
     };
   });
   const jobs=this.db.prepare("SELECT * FROM office_jobs ORDER BY CASE WHEN state IN ('queued','leased','running','uncertain') THEN 0 ELSE 1 END,updated_at DESC LIMIT 300").all().map(j=>({
      id:j.id,departmentId:j.department_id,requester:j.requester,title:unprotectField(j.title),state:j.state,priority:j.priority,mode:j.mode,planStatus:j.plan_status,targetMemberId:j.target_member,assignedMemberId:j.assigned_member,updatedAt:j.updated_at,visibleReply:j.visible_reply==null?null:unprotectField(j.visible_reply),result:j.result==null?null:unprotectField(j.result)
   }));
   const transfers=this.db.prepare('SELECT id,member_id,source_id,destination_id,requested_by,state,duration_ms,created_at,expires_at,updated_at FROM office_transfers ORDER BY updated_at DESC LIMIT 100').all();
   const events=this.db.prepare('SELECT * FROM office_events ORDER BY seq DESC LIMIT 100').all();
    const messages=this.db.prepare('SELECT id,sender_id,recipient_id,content,created_at,read_at FROM office_manager_messages ORDER BY created_at DESC,id DESC LIMIT 100').all().map(m=>({...m,content:unprotectField(m.content)}));
   return {time:now,scheduler:{running:!!this.timer,health:this.lastSweepError??'ok'},meetingControls:{cancel:true},companies,departments,talentPool,members,jobs,transfers,events,messages,meetings:meetingSnapshot(this.db)};
  }
  managerSnapshot(actor) {
   const m=this.manager(actor),dept=m.home_department,view=this.snapshot();
   const managed=this.managedDepartments(actor);
   const managedIds=new Set(managed.map(d=>d.id));
   const visibleMeetings=meetingSnapshot(this.db,{viewer:actor});
   const visibleMeetingIds=new Set(visibleMeetings.map(meeting=>meeting.id));
   const jobMeeting=new Map(this.db.prepare('SELECT job_id, meeting_id FROM office_meeting_turns WHERE job_id IS NOT NULL').all()
     .map(row=>[row.job_id,row.meeting_id]));
   // Never expose departments outside the actor's management scope. A department
   // head sees their own department; a company manager sees every department of
   // their company (plus their home department if it is group-direct).
   return {time:view.time,department:view.departments.find(d=>d.id===dept),
    departments:view.departments.filter(d=>managedIds.has(d.id)),
    managedDepartmentIds:[...managedIds],
    companyId:this.companyManagerOf(m.id),
    members:view.members.filter(e=>managedIds.has(e.effectiveDepartmentId)),
    directory:view.members.filter(e=>e.role==='manager').map(e=>({id:e.id,name:e.name,departmentId:e.departmentId})),
    borrowable:view.members.filter(e=>e.role==='employee'&&!managedIds.has(e.departmentId)&&e.available).map(e=>({id:e.id,name:e.name,departmentId:e.departmentId})),
    talentPool:view.talentPool.map(e=>({id:e.id,name:e.name,providerId:e.providerId,role:e.role,status:e.status})),
    jobs:view.jobs.filter(j=>managedIds.has(j.departmentId)&&(!jobMeeting.has(j.id)||visibleMeetingIds.has(jobMeeting.get(j.id)))).slice(0,100).map(j=>({...j,visibleReply:j.visibleReply?.slice(0,1000)??null,result:j.result?.slice(0,1000)??null})),
    transfers:view.transfers.filter(t=>managedIds.has(t.source_id)||managedIds.has(t.destination_id)),
    meetings:visibleMeetings,messages:this.inbox(actor)};
  }
}
