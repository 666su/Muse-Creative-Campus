import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDownloadPathReservations } from '../download-paths.mjs';

test('download reservations avoid reserved paths for sequential same-name downloads across sessions', () => {
  const dir = path.join(os.tmpdir(), 'muse-download-reservation-synthetic');
  const reservations = createDownloadPathReservations({ platform: 'win32' });
  const exists = () => false;

  const first = reservations.choose(dir, 'report.zip', exists);
  const second = reservations.choose(dir, 'report.zip', exists);
  assert.equal(first.savePath, path.join(dir, 'report.zip'));
  assert.equal(second.savePath, path.join(dir, 'report (1).zip'));
  assert.notEqual(first.savePath, second.savePath);
  assert.equal(reservations.isReserved(first.savePath), true);
  assert.equal(reservations.isReserved(second.savePath), true);

  // Windows case-insensitive equivalence: REPORT.ZIP must not receive the path
  // already reserved as report.zip.
  const third = reservations.choose(dir, 'REPORT.ZIP', exists);
  assert.equal(third.savePath, path.join(dir, 'REPORT (2).ZIP'));
  assert.equal(reservations.isReserved(third.savePath), true);

  // Completion/failure release: after releasing report.zip it can be chosen
  // again while the other reservations remain held.
  assert.equal(reservations.release(first.savePath), true);
  assert.equal(reservations.isReserved(first.savePath), false);
  const reused = reservations.choose(dir, 'report.zip', exists);
  assert.equal(reused.savePath, path.join(dir, 'report.zip'));

  reservations.release(second.savePath);
  reservations.release(third.savePath);
  reservations.release(reused.savePath);
  assert.equal(reservations.isReserved(second.savePath), false);
  assert.equal(reservations.isReserved(third.savePath), false);
  assert.equal(reservations.isReserved(reused.savePath), false);
  assert.equal(reservations.release(first.savePath), false);
});

test('download reservations also skip files that already exist on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-download-existing-'));
  try {
    fs.writeFileSync(path.join(dir, 'report.zip'), 'synthetic existing file');
    const reservations = createDownloadPathReservations({ platform: 'win32' });
    const first = reservations.choose(dir, 'report.zip');
    const second = reservations.choose(dir, 'report.zip');
    assert.equal(first.savePath, path.join(dir, 'report (1).zip'));
    assert.equal(second.savePath, path.join(dir, 'report (2).zip'));
    reservations.release(first.savePath);
    reservations.release(second.savePath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('main shares one reservation set with the isolated download save handler', () => {
  const main = fs.readFileSync(new URL('../main.mjs', import.meta.url), 'utf8');
  const save = fs.readFileSync(new URL('../download-save.mjs', import.meta.url), 'utf8');
  assert.match(main, /const downloadPathReservations = createDownloadPathReservations\(\);/);
  assert.match(main, /attachDownloadHandler\(ses, \{\s*sessions: downloadSessions,\s*reservations: downloadPathReservations,\s*resolveDirectory: resolvedDownloadDir,/);
  assert.match(save, /reservations\.choose\(dir, clean\)/);
  assert.match(save, /reservations\.release\(/);
});
