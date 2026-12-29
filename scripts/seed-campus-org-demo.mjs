// Seed an ISOLATED local demo office database with synthetic Muse members.
// No real accounts, credentials or legacy MCC data are read or written.
//
//   node scripts/seed-campus-org-demo.mjs [--db <path>] [--brands "甲,乙,丙"] [--total 100] [--locale en]
//
// `--total` is the TOTAL number of Muse members, including the synthetic
// department heads / company managers. Default DB is the one-click launcher's
// fixed path: <CAMPUS_DATA_ROOT>/campus/office.sqlite3
// (CAMPUS_DATA_ROOT defaults to %LOCALAPPDATA%/Muse-Creative-Campus/dev).
// The launcher intentionally strips external CAMPUS_OFFICE_DB; pass --db for a
// different path, or start campus/backend directly to use CAMPUS_OFFICE_DB.
//
// Safety: an existing database is only accepted when it carries the persistent
// `office_demo_seed_marker` marker written by this script. Refusal happens
// BEFORE OfficeScheduler is constructed, so a real office DB is never migrated
// or modified. Run the campus chain with the same DB and CAMPUS_ORG_SOURCE=demo.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { openOfficeStore } from "../campus/backend/src/office.js";
import { resolveCampusLaunchEnv } from "./start-campus.mjs";

const DEMO_MARKER_TABLE = "office_demo_seed_marker";
const DEMO_MARKER_SOURCE = "campus-demo-seed";

/** The fixed office DB path used by `npm run campus:start`. */
export function launcherOfficeDb(env = process.env) {
  const { dataRoot } = resolveCampusLaunchEnv(env);
  return path.join(dataRoot, "campus", "office.sqlite3");
}

export function defaultDemoDb(env = process.env) {
  return launcherOfficeDb(env);
}

export function parseArgs(argv) {
  const options = { total: 100, locale: "zh-CN" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--db") options.db = argv[++i];
    else if (arg === "--brands") options.brands = String(argv[++i] || "").split(",").map(s => s.trim()).filter(Boolean);
    else if (arg === "--total") options.total = Number(argv[++i]);
    else if (arg === "--locale" || arg === "--lang") options.locale = String(argv[++i] || "").trim();
    else if (arg === "--help" || arg === "-h") options.help = true;
  }
  return options;
}

function syntheticUuid(label) {
  const hex = crypto.createHash("sha256").update("campus-demo:" + label).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Inspect an existing database WITHOUT constructing OfficeScheduler or writing
 * anything. `{fresh:true}` means the path does not exist yet.
 */
export function inspectDemoDatabase(dbPath) {
  if (!fs.existsSync(dbPath)) return { fresh: true, demo: false, memberCount: null };
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (error) {
    throw new Error(`refusing to seed ${dbPath}: cannot inspect existing database (${error.message})`);
  }
  try {
    const table = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
    ).get(DEMO_MARKER_TABLE);
    if (!table) return { fresh: false, demo: false, memberCount: null };
    const row = db.prepare(`SELECT value FROM ${DEMO_MARKER_TABLE} WHERE key='source'`).get();
    const members = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='office_members'",
    ).get();
    const memberCount = members ? db.prepare("SELECT COUNT(*) AS n FROM office_members").get().n : null;
    return { fresh: false, demo: row?.value === DEMO_MARKER_SOURCE, memberCount };
  } finally {
    db.close();
  }
}

/** Write the persistent demo marker on a brand-new database. */
export function markDemoDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout=5000");
    db.exec(`CREATE TABLE IF NOT EXISTS ${DEMO_MARKER_TABLE} (
      key TEXT PRIMARY KEY, value TEXT NOT NULL
    )`);
    db.prepare(`INSERT INTO ${DEMO_MARKER_TABLE}(key,value) VALUES('source',?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(DEMO_MARKER_SOURCE);
    db.prepare(`INSERT INTO ${DEMO_MARKER_TABLE}(key,value) VALUES('created_at',?)
      ON CONFLICT(key) DO NOTHING`).run(new Date().toISOString());
  } finally {
    db.close();
  }
}

export function seedDemoDatabase({ dbPath, brands, total = 100, locale = "zh-CN" }) {
  const resolvedDbPath = path.resolve(dbPath);
  const normalizedLocale = String(locale ?? "").trim().toLowerCase().startsWith("en") ? "en" : "zh-CN";
  const english = normalizedLocale === "en";
  const brandNames = brands?.length ? brands : (english
    ? ["TechCircuit", "TechCypress", "TechBalsam"]
    : [
      "演示品牌甲（占位·非真实品牌）",
      "演示品牌乙（占位·非真实品牌）",
      "演示品牌丙（占位·非真实品牌）",
    ]);
  if (brandNames.length !== 3 || brandNames.some(name => !name || name.length > 60)) {
    throw new Error("brands must provide exactly three non-empty brand names (<= 60 chars each)");
  }
  if (!Number.isSafeInteger(total) || total < 20 || total > 200) {
    throw new Error("total must be an integer between 20 and 200 (TOTAL Muse members, including managers)");
  }
  const inspection = inspectDemoDatabase(resolvedDbPath);
  if (!inspection.fresh && !inspection.demo) {
    throw new Error(
      `refusing to seed ${resolvedDbPath}: existing database is not marked as a campus demo database; `
      + "choose a fresh isolated demo path (no schema was modified)",
    );
  }
  if (!inspection.fresh && inspection.memberCount != null && inspection.memberCount > total) {
    throw new Error(
      `refusing to shrink existing demo database (${inspection.memberCount} members) to --total ${total}; `
      + "use a fresh demo path instead",
    );
  }
  fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });
  if (inspection.fresh) markDemoDatabase(resolvedDbPath);

  const store = openOfficeStore({ dataDir: path.dirname(resolvedDbPath), dbPath: resolvedDbPath });
  const { office } = store;
  const findMemberByAccount = uuid => office.db.prepare("SELECT * FROM office_members WHERE muse_uuid=?").get(uuid);
  let summary;
  try {
    office.tx(() => {
      const ensureCompany = name => office.db.prepare("SELECT * FROM office_companies WHERE name=?").get(name)
        || office.addCompany({ name });
      const ensureDepartment = (name, companyId) => office.db.prepare(
        "SELECT * FROM office_departments WHERE kind='normal' AND name=? AND company_id IS ?",
      ).get(name, companyId) || office.addDepartment({ name, companyId, maxOpenTasks: 20 });
      const ensureManager = (name, departmentId, label) => {
        const accountUuid = syntheticUuid(label);
        const existing = findMemberByAccount(accountUuid);
        if (existing) return existing;
        const created = office.addMember({
          providerId: "muse", accountUuid, museUuid: accountUuid,
          name, role: "manager", departmentId,
        });
        return office.db.prepare("SELECT * FROM office_members WHERE id=?").get(created.id);
      };

      const directDepartments = [
        ensureDepartment(english ? "Short-form Video Clipping" : "短视频切片", null),
        ensureDepartment(english ? "Social Platform Operations" : "社交平台运营", null),
      ];
      for (const dept of directDepartments) {
        ensureManager(
          english ? `Demo · ${dept.name} Lead (synthetic)` : `演示·${dept.name}负责人（合成）`,
          dept.id,
          `direct-manager:${dept.name}`,
        );
      }

      const companyDepartments = [];
      for (const brand of brandNames) {
        const company = ensureCompany(brand);
        const departments = [
          ensureDepartment(english ? "Content Operations" : "内容运营部", company.id),
          ensureDepartment(english ? "Brand Operations" : "品牌运营部", company.id),
        ];
        const managers = departments.map(dept =>
          ensureManager(
            english
              ? `Demo · ${brand} · ${dept.name} Lead (synthetic)`
              : `演示·${brand.slice(0, 8)}·${dept.name}负责人（合成）`,
            dept.id,
            `brand-manager:${brand}:${dept.name}`,
          ));
        office.setCompanyManager(company.id, managers[0].id);
        companyDepartments.push(...departments);
      }
      const allDepartments = [...companyDepartments, ...directDepartments];
      const managerCount = 2 + brandNames.length * 2;
      if (total < managerCount + 1) {
        throw new Error(`total must be at least ${managerCount + 1} (managers plus at least one employee)`);
      }
      const employeeTarget = total - managerCount;

      const syntheticMembers = [];
      for (let index = 1; index <= employeeTarget; index += 1) {
        const label = `member:${index}`;
        const accountUuid = syntheticUuid(label);
        const existing = findMemberByAccount(accountUuid);
        if (existing) {
          syntheticMembers.push(existing);
          continue;
        }
        const created = office.registerTalentMember({
          providerId: "muse",
          accountUuid,
          museUuid: accountUuid,
          name: english
            ? `Demo Muse ${String(index).padStart(3, "0")} (synthetic)`
            : `演示 Muse ${String(index).padStart(3, "0")}（合成）`,
          role: "employee",
        });
        syntheticMembers.push(office.db.prepare("SELECT * FROM office_members WHERE id=?").get(created.id));
      }

      // Seed a visible staffed roster: up to two synthetic employees per
      // department, but keep at least one employee in the shared talent pool.
      const maxHires = Math.max(0, syntheticMembers.length - 1);
      let hired = 0;
      for (const dept of allDepartments) {
        for (let n = 0; n < 2 && hired < maxHires; n += 1) {
          const member = syntheticMembers[hired];
          if (!member) break;
          if (member.home_department === dept.id) { hired += 1; continue; }
          if (member.home_department !== office.talentPoolId) { hired += 1; continue; }
          office.hireMember("owner", member.id, dept.id);
          hired += 1;
        }
      }
    });

    const overview = office.snapshot();
    const staff = overview.members.length;
    const talentPool = overview.talentPool.length;
    summary = {
      dbPath: resolvedDbPath,
      companies: overview.companies.length,
      departments: overview.departments.length,
      staff,
      talentPool,
      total: staff + talentPool,
      requestedTotal: total,
    };
    if (summary.total !== total) {
      throw new Error(`seed count mismatch: expected ${total} total Muse members, got ${summary.total}`);
    }
  } finally {
    store.close();
  }
  return summary;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
  console.log('Usage: node scripts/seed-campus-org-demo.mjs [--db <path>] [--brands "甲,乙,丙"] [--total 100] [--locale zh-CN|en]');
  console.log('--total is the TOTAL Muse member count (including synthetic managers).');
  console.log('--locale en seeds English synthetic departments, roles/manager names and employee names for the English demo.');
    console.log('Default DB is <CAMPUS_DATA_ROOT>/campus/office.sqlite3 (what `npm run campus:start` uses).');
    console.log('Only a fresh path or a database carrying the demo seed marker is accepted; existing non-demo DBs are refused before schema changes.');
    return;
  }
  const dbPath = path.resolve(options.db || defaultDemoDb());
  const summary = seedDemoDatabase({ dbPath, brands: options.brands, total: options.total, locale: options.locale });
  const launcherDb = path.resolve(launcherOfficeDb());
  const sameLauncherPath = process.platform === "win32"
    ? summary.dbPath.toLowerCase() === launcherDb.toLowerCase()
    : summary.dbPath === launcherDb;
  const launcherRoot = path.dirname(path.dirname(launcherDb));
  console.log(`[campus-demo] database: ${summary.dbPath}`);
  console.log(`[campus-demo] source: CAMPUS_ORG_SOURCE=demo (synthetic Muse, no real accounts)`);
  console.log(`[campus-demo] companies=${summary.companies} departments=${summary.departments} staff=${summary.staff} talentPool=${summary.talentPool} total=${summary.total}`);
  if (sameLauncherPath) {
    console.log(`[campus-demo] launcher match: npm run campus:start will use this DB (CAMPUS_DATA_ROOT=${launcherRoot}).`);
  } else {
    console.log(`[campus-demo] note: npm run campus:start ignores external CAMPUS_OFFICE_DB and always uses:`);
    console.log(`[campus-demo]   ${launcherDb}`);
    console.log(`[campus-demo] to use this seeded DB with the one-click launcher, seed the launcher path instead:`);
    console.log(`[campus-demo]   $env:CAMPUS_DATA_ROOT = "${launcherRoot}"`);
    console.log(`[campus-demo]   node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\\campus\\office.sqlite3" --total ${summary.requestedTotal}`);
    console.log(`[campus-demo] or start campus/backend directly with CAMPUS_OFFICE_DB=${summary.dbPath}`);
  }
  console.log(`[campus-demo] one-click launcher (fixed path; external CAMPUS_OFFICE_DB is stripped):`);
  console.log(`[campus-demo]   $env:CAMPUS_DATA_ROOT = "${launcherRoot}"`);
  console.log(`[campus-demo]   node scripts/seed-campus-org-demo.mjs --db "$env:CAMPUS_DATA_ROOT\\campus\\office.sqlite3" --total ${summary.requestedTotal}`);
  console.log(`[campus-demo]   $env:CAMPUS_ORG_SOURCE = "demo"`);
  console.log(`[campus-demo]   npm run campus:start`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
