import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  defaultDemoDb, inspectDemoDatabase, launcherOfficeDb, seedDemoDatabase,
} from '../scripts/seed-campus-org-demo.mjs';
import { openOfficeStore } from '../campus/backend/src/office.js';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function readOnlyTables(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name);
  } finally {
    db.close();
  }
}

test('demo seed --total counts managers, stays idempotent and expands 20 -> 100', () => {
  const dir = tempDir('seed-demo-count-');
  const dbPath = path.join(dir, 'office.sqlite3');
  try {
    const initial = seedDemoDatabase({ dbPath, total: 20 });
    assert.equal(initial.total, 20);
    assert.equal(initial.requestedTotal, 20);
    assert.equal(initial.staff + initial.talentPool, 20);
    assert.equal(initial.talentPool, 1);
    const inspection = inspectDemoDatabase(dbPath);
    assert.equal(inspection.fresh, false);
    assert.equal(inspection.demo, true);
    assert.equal(inspection.memberCount, 20);

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM office_members WHERE role='manager'").get().n, 8);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM office_members WHERE role='employee'").get().n, 12);
    } finally {
      db.close();
    }

    const rerun = seedDemoDatabase({ dbPath, total: 20 });
    assert.equal(rerun.total, 20);
    const expanded = seedDemoDatabase({ dbPath, total: 100 });
    assert.equal(expanded.total, 100);
    assert.equal(expanded.staff + expanded.talentPool, 100);
    assert.equal(expanded.staff, 24);
    assert.equal(expanded.talentPool, 76);
    assert.equal(inspectDemoDatabase(dbPath).memberCount, 100);
    assert.throws(() => seedDemoDatabase({ dbPath, total: 20 }), /refusing to shrink/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('demo seed refuses an existing non-demo database before creating office schema', () => {
  const dir = tempDir('seed-demo-refuse-');
  const dbPath = path.join(dir, 'existing.sqlite3');
  try {
    const raw = new DatabaseSync(dbPath);
    raw.exec('CREATE TABLE real_data (id INTEGER PRIMARY KEY, note TEXT NOT NULL)');
    raw.prepare('INSERT INTO real_data(note) VALUES(?)').run('keep-me');
    raw.close();
    assert.throws(() => seedDemoDatabase({ dbPath, total: 20 }), /not marked as a campus demo database/);
    assert.deepEqual(readOnlyTables(dbPath), ['real_data']);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM real_data').get().n, 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'office_%'").get().n, 0);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('demo seed refuses an existing real office database and leaves its rows untouched', () => {
  const dir = tempDir('seed-demo-real-');
  try {
    const store = openOfficeStore({ dataDir: dir });
    const dbPath = store.dbPath;
    store.close();
    assert.equal(inspectDemoDatabase(dbPath).demo, false);
    assert.throws(() => seedDemoDatabase({ dbPath, total: 20 }), /not marked as a campus demo database/);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM office_members').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM office_companies').get().n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='office_demo_seed_marker'").get().n, 0);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('demo seed default path matches the one-click launcher fixed office path', () => {
  const root = path.join(os.tmpdir(), 'seed-launcher-root');
  const env = {
    CAMPUS_DATA_ROOT: root,
    CAMPUS_OFFICE_DB: path.join(os.tmpdir(), 'seed-ignored-office.sqlite3'),
  };
  const expected = path.join(path.resolve(root), 'campus', 'office.sqlite3');
  assert.equal(launcherOfficeDb(env), expected);
  assert.equal(defaultDemoDb(env), expected);
  assert.notEqual(defaultDemoDb(env), env.CAMPUS_OFFICE_DB);
});

test('demo seed --locale en provides English synthetic departments, roles and member names for the English demo', () => {
  const dir = tempDir('seed-demo-en-');
  const dbPath = path.join(dir, 'office.sqlite3');
  try {
    const summary = seedDemoDatabase({ dbPath, total: 100, locale: 'en' });
    assert.equal(summary.total, 100);
    assert.equal(summary.staff, 24);
    assert.equal(summary.talentPool, 76);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.deepEqual(
        db.prepare('SELECT name FROM office_companies ORDER BY name').all().map(row => row.name),
        ['TechBalsam', 'TechCircuit', 'TechCypress'],
      );
      const departments = db.prepare('SELECT name FROM office_departments ORDER BY name').all().map(row => row.name);
      for (const expected of [
        'Brand Operations', 'Content Operations',
        'Short-form Video Clipping', 'Social Platform Operations',
      ]) assert.ok(departments.includes(expected), `missing English department ${expected}`);
      const managers = db.prepare("SELECT name FROM office_members WHERE role='manager'").all().map(row => row.name);
      assert.equal(managers.length, 8);
      assert.ok(managers.every(name => /Lead \(synthetic\)$/.test(name)), 'English synthetic managers are labeled synthetic');
      const employees = db.prepare("SELECT name FROM office_members WHERE role='employee'").all().map(row => row.name);
      assert.ok(employees.length > 0);
      assert.ok(employees.every(name => /^Demo Muse \d{3} \(synthetic\)$/.test(name)), 'English synthetic employee names are labeled synthetic');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
