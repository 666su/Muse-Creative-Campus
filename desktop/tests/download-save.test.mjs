import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDownloadPathReservations } from '../download-paths.mjs';
import { attachDownloadHandler, verifyDownloadedFile } from '../download-save.mjs';

const EBML_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

function storedZip(name, comment = '') {
  const nameBytes = Buffer.from(name, 'utf8');
  const commentBytes = Buffer.from(comment, 'utf8');
  const local = Buffer.alloc(30 + nameBytes.length);
  local.write('PK\x03\x04', 0, 4, 'latin1');
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt16LE(0, 10);
  local.writeUInt16LE(0, 12);
  local.writeUInt32LE(0, 14);
  local.writeUInt32LE(0, 18);
  local.writeUInt32LE(0, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  local.writeUInt16LE(0, 28);
  nameBytes.copy(local, 30);

  const central = Buffer.alloc(46 + nameBytes.length);
  central.write('PK\x01\x02', 0, 4, 'latin1');
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt16LE(0, 12);
  central.writeUInt16LE(0, 14);
  central.writeUInt32LE(0, 16);
  central.writeUInt32LE(0, 20);
  central.writeUInt32LE(0, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt16LE(0, 30);
  central.writeUInt16LE(0, 32);
  central.writeUInt16LE(0, 34);
  central.writeUInt16LE(0, 36);
  central.writeUInt32LE(0, 38);
  central.writeUInt32LE(0, 42);
  nameBytes.copy(central, 46);

  const eocd = Buffer.alloc(22 + commentBytes.length);
  eocd.write('PK\x05\x06', 0, 4, 'latin1');
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length, 16);
  eocd.writeUInt16LE(commentBytes.length, 20);
  commentBytes.copy(eocd, 22);
  return Buffer.concat([local, central, eocd]);
}

function emptyZip(comment = '') {
  const commentBytes = Buffer.from(comment, 'utf8');
  const eocd = Buffer.alloc(22 + commentBytes.length);
  eocd.write('PK\x05\x06', 0, 4, 'latin1');
  eocd.writeUInt16LE(commentBytes.length, 20);
  commentBytes.copy(eocd, 22);
  return eocd;
}

function zip64OrdinaryTail() {
  const zip64Eocd = Buffer.alloc(56);
  zip64Eocd.write('PK\x06\x06', 0, 4, 'latin1');
  zip64Eocd.writeBigUInt64LE(44n, 4);
  zip64Eocd.writeUInt16LE(45, 12);
  zip64Eocd.writeUInt16LE(45, 14);
  zip64Eocd.writeUInt32LE(0, 16);
  zip64Eocd.writeUInt32LE(0, 20);
  zip64Eocd.writeBigUInt64LE(0n, 24);
  zip64Eocd.writeBigUInt64LE(0n, 32);
  zip64Eocd.writeBigUInt64LE(0n, 40);
  zip64Eocd.writeBigUInt64LE(0n, 48);
  const locator = Buffer.alloc(20);
  locator.write('PK\x06\x07', 0, 4, 'latin1');
  locator.writeUInt32LE(0, 4);
  locator.writeBigUInt64LE(0n, 8);
  locator.writeUInt32LE(1, 16);
  const eocd = Buffer.alloc(22);
  eocd.write('PK\x05\x06', 0, 4, 'latin1');
  eocd.writeUInt16LE(0xffff, 8);
  eocd.writeUInt16LE(0xffff, 10);
  eocd.writeUInt32LE(0xffffffff, 12);
  eocd.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([zip64Eocd, locator, eocd]);
}

const ZIP_SAMPLE = storedZip('a.txt');

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-download-save-synthetic-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function box(type, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + payload.length, 0);
  head.write(type, 4, 4, 'latin1');
  return Buffer.concat([head, payload]);
}

function box64(type, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(16);
  head.writeUInt32BE(1, 0);
  head.write(type, 4, 4, 'latin1');
  head.writeBigUInt64BE(BigInt(16 + payload.length), 8);
  return Buffer.concat([head, payload]);
}

function boxToEof(type, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(0, 0);
  head.write(type, 4, 4, 'latin1');
  return Buffer.concat([head, payload]);
}

function validMp4({ extended = false, toEof = false } = {}) {
  const ftyp = box('ftyp', Buffer.from('isom\x00\x00\x02\x00isomiso2', 'latin1'));
  const moov = box('moov', Buffer.from('synthetic-moov'));
  const mdat = extended
    ? box64('mdat', Buffer.alloc(64, 7))
    : toEof
      ? boxToEof('mdat', Buffer.alloc(64, 7))
      : box('mdat', Buffer.alloc(64, 7));
  return Buffer.concat([ftyp, moov, mdat]);
}

function makeSession() {
  const ses = new EventEmitter();
  ses.setMaxListeners(20);
  return ses;
}

function makeItem(filename, { totalBytes = 0, failSavePath = false } = {}) {
  const item = {
    savePath: '',
    savePathCalls: [],
    cancelCalls: 0,
    doneListener: null,
    getFilename() { return filename; },
    getTotalBytes() { return this.totalBytes; },
    setSavePath(next) {
      this.savePathCalls.push(next);
      if (failSavePath) throw new Error('synthetic setSavePath failure');
      this.savePath = next;
    },
    cancel() { this.cancelCalls += 1; },
    once(event, listener) {
      assert.equal(event, 'done');
      this.doneListener = listener;
    },
    emitDone(state) {
      assert.ok(this.doneListener, 'done listener must be registered');
      this.doneListener({}, state);
    },
  };
  item.totalBytes = totalBytes;
  return item;
}

function startDownload(ses, item) {
  ses.emit('will-download', {}, item);
}

test('MP4/M4V/MOV verification requires complete boxes, valid ftyp payload, moov and non-empty mdat', (t) => {
  const dir = makeTempDir(t);
  const write = (name, data) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, data);
    return file;
  };
  const ftyp = box('ftyp', Buffer.from('isom\x00\x00\x02\x00isomiso2', 'latin1'));
  const moov = box('moov', Buffer.from('synthetic-moov'));
  const mdat = box('mdat', Buffer.alloc(64, 7));
  const valid = Buffer.concat([ftyp, moov, mdat]);

  assert.equal(verifyDownloadedFile(write('good.mp4', valid), 'good.mp4', valid.length), true);
  assert.equal(verifyDownloadedFile(write('good.m4v', valid), 'good.M4V', 0), true);
  assert.equal(verifyDownloadedFile(write('good.mov', valid), 'good.mov', NaN), true);
  assert.equal(verifyDownloadedFile(write('extended.mp4', validMp4({ extended: true })), 'extended.mp4', 0), true);
  assert.equal(verifyDownloadedFile(write('to-eof.m4v', validMp4({ toEof: true })), 'to-eof.m4v', 0), true);

  const legacyMov = Buffer.concat([moov, box64('mdat', Buffer.alloc(64, 7))]);
  assert.equal(verifyDownloadedFile(write('legacy.mov', legacyMov), 'legacy.mov', 0), true);
  assert.equal(verifyDownloadedFile(write('missing-ftyp.mp4', legacyMov), 'missing-ftyp.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('minimal-ftyp.mp4', Buffer.concat([box('ftyp', Buffer.alloc(8)), moov, mdat])), 'minimal-ftyp.mp4', 0), true);
  assert.equal(verifyDownloadedFile(write('short-ftyp-payload.mp4', Buffer.concat([box('ftyp', Buffer.alloc(7)), moov, mdat])), 'short-ftyp-payload.mp4', 0), false);

  const emptyFtyp = box('ftyp');
  assert.equal(verifyDownloadedFile(write('empty-ftyp-free.mp4', Buffer.concat([emptyFtyp, box('free', Buffer.alloc(16))])), 'empty-ftyp-free.mp4', 0), false, 'empty ftyp plus free is not a complete video');
  assert.equal(verifyDownloadedFile(write('empty-ftyp.mp4', Buffer.concat([emptyFtyp, moov, mdat])), 'empty-ftyp.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('ftyp-free-moov.mp4', Buffer.concat([ftyp, box('free', Buffer.alloc(16)), moov])), 'ftyp-free-moov.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('ftyp-moov-no-mdat.mp4', Buffer.concat([ftyp, moov])), 'ftyp-moov-no-mdat.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('empty-mdat.mp4', Buffer.concat([ftyp, moov, box('mdat')])), 'empty-mdat.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('empty-mdat-eof.mp4', Buffer.concat([ftyp, moov, boxToEof('mdat')])), 'empty-mdat-eof.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('moov-mdat.mp4', Buffer.concat([moov, mdat])), 'moov-mdat.mp4', 0), false);

  assert.equal(verifyDownloadedFile(write('only-ftyp.mp4', ftyp), 'only-ftyp.mp4', 0), false, 'ftyp alone is not a complete media file');
  assert.equal(verifyDownloadedFile(write('only-ftyp-eof.m4v', boxToEof('ftyp')), 'only-ftyp-eof.m4v', 0), false);
  assert.equal(verifyDownloadedFile(write('boundary-after-ftyp.mp4', valid.subarray(0, ftyp.length)), 'boundary-after-ftyp.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('boundary-after-moov.mp4', valid.subarray(0, ftyp.length + moov.length)), 'boundary-after-moov.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('mdat-header-only.mp4', valid.subarray(0, ftyp.length + moov.length + 8)), 'mdat-header-only.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('truncated-box.mp4', valid.subarray(0, valid.length - 1)), 'truncated-box.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('truncated-header.mp4', Buffer.concat([ftyp, Buffer.from([0, 0, 0, 20, 0x6d, 0x64, 0x61, 0x74, 1, 2])])), 'truncated-header.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('tiny-box.mp4', Buffer.concat([ftyp, Buffer.from([0, 0, 0, 4, 0x66, 0x72, 0x65, 0x65])])), 'tiny-box.mp4', 0), false);
  assert.equal(verifyDownloadedFile(write('trailing-bytes.mp4', Buffer.concat([valid, Buffer.from([1, 2, 3])])), 'trailing-bytes.mp4', 0), false);

  const truncatedExtended = Buffer.concat([
    ftyp,
    Buffer.from([0, 0, 0, 1, 0x6d, 0x64, 0x61, 0x74, 0, 0, 0, 0, 0, 0, 1]),
  ]);
  assert.equal(verifyDownloadedFile(write('truncated-extended.mp4', truncatedExtended), 'truncated-extended.mp4', 0), false);
  const smallExtendedHeader = Buffer.alloc(16);
  smallExtendedHeader.writeUInt32BE(1, 0);
  smallExtendedHeader.write('mdat', 4, 4, 'latin1');
  smallExtendedHeader.writeBigUInt64BE(15n, 8);
  assert.equal(verifyDownloadedFile(write('small-extended.mp4', Buffer.concat([ftyp, smallExtendedHeader, Buffer.alloc(16)])), 'small-extended.mp4', 0), false);
  const oversizedExtendedHeader = Buffer.alloc(16);
  oversizedExtendedHeader.writeUInt32BE(1, 0);
  oversizedExtendedHeader.write('mdat', 4, 4, 'latin1');
  oversizedExtendedHeader.writeBigUInt64BE(0x1000000000000n, 8);
  assert.equal(verifyDownloadedFile(write('oversized-extended.mp4', Buffer.concat([ftyp, oversizedExtendedHeader, Buffer.alloc(16)])), 'oversized-extended.mp4', 0), false);
});

test('non-empty, known total bytes and container signatures gate completion', (t) => {
  const dir = makeTempDir(t);
  const write = (name, data) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, data);
    return file;
  };
  const mp4 = write('clip.mp4', validMp4());
  assert.equal(verifyDownloadedFile(mp4, 'clip.mp4', validMp4().length + 1), false);
  assert.equal(verifyDownloadedFile(mp4, 'clip.mp4', 0), true);
  assert.equal(verifyDownloadedFile(mp4, 'clip.mp4', NaN), true);
  assert.equal(verifyDownloadedFile(write('empty.mp4', Buffer.alloc(0)), 'empty.mp4', 0), false);
  assert.equal(verifyDownloadedFile(path.join(dir, 'missing.mp4'), 'missing.mp4', 0), false);
  assert.equal(verifyDownloadedFile(dir, 'dir.mp4', 0), false);

  const webm = write('clip.webm', Buffer.concat([EBML_MAGIC, Buffer.from('synthetic')]));
  assert.equal(verifyDownloadedFile(webm, 'clip.webm', 0), true);
  assert.equal(verifyDownloadedFile(write('clip.mkv', Buffer.concat([EBML_MAGIC, Buffer.from('synthetic')])), 'clip.MKV', 0), true);
  assert.equal(verifyDownloadedFile(write('bad.webm', Buffer.from('not-ebml-data')), 'bad.webm', 0), false);
  assert.equal(verifyDownloadedFile(write('short.mkv', EBML_MAGIC.subarray(0, 3)), 'short.mkv', 0), false);

  assert.equal(verifyDownloadedFile(write('archive.zip', ZIP_SAMPLE), 'archive.zip', ZIP_SAMPLE.length), true);
  assert.equal(verifyDownloadedFile(write('bad.zip', Buffer.from('NOTPK')), 'bad.zip', 0), false);
  assert.equal(verifyDownloadedFile(write('other.bin', Buffer.from('opaque bytes')), 'other.bin', 0), true);
});

test('ZIP verification requires PK plus a complete EOCD tail and supports empty/ZIP64 tails', (t) => {
  const dir = makeTempDir(t);
  const write = (name, data) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, data);
    return file;
  };
  const valid = storedZip('a.txt', 'synthetic comment');
  assert.equal(verifyDownloadedFile(write('archive.zip', valid), 'archive.zip', 0), true);
  assert.equal(verifyDownloadedFile(write('empty.zip', emptyZip()), 'empty.zip', 0), true);
  assert.equal(verifyDownloadedFile(write('comment.zip', emptyZip('legal comment')), 'comment.zip', 0), true);
  assert.equal(verifyDownloadedFile(write('zip64.zip', zip64OrdinaryTail()), 'zip64.zip', 0), true);

  const maxComment = emptyZip('c'.repeat(65535));
  assert.equal(maxComment.length, 65557);
  assert.equal(verifyDownloadedFile(write('max-comment.zip', maxComment), 'max-comment.zip', 0), true);
  const nearTailLimit = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), maxComment]);
  assert.equal(verifyDownloadedFile(write('tail-limit.zip', nearTailLimit), 'tail-limit.zip', 0), true);

  assert.equal(verifyDownloadedFile(write('only-pk.zip', Buffer.from('PK', 'latin1')), 'only-pk.zip', 0), false);
  assert.equal(verifyDownloadedFile(write('local-header-only.zip', Buffer.from('PK\x03\x04 synthetic zip bytes', 'latin1')), 'local-header-only.zip', 0), false);
  assert.equal(verifyDownloadedFile(write('truncated-tail.zip', valid.subarray(0, valid.length - 1)), 'truncated-tail.zip', 0), false);
  assert.equal(verifyDownloadedFile(write('truncated-eocd.zip', valid.subarray(0, valid.length - 4)), 'truncated-eocd.zip', 0), false);
  assert.equal(verifyDownloadedFile(write('missing-eocd.zip', valid.subarray(0, valid.length - 22)), 'missing-eocd.zip', 0), false);
  assert.equal(verifyDownloadedFile(write('trailing-garbage.zip', Buffer.concat([valid, Buffer.from('x')])), 'trailing-garbage.zip', 0), false);
  assert.equal(verifyDownloadedFile(write('eocd-too-far.zip', Buffer.concat([valid, Buffer.alloc(65536)])), 'eocd-too-far.zip', 0), false);
});

test('completed downloads stay in a per-item .part until checks pass, then publish atomically', (t) => {
  const dir = makeTempDir(t);
  const reservations = createDownloadPathReservations();
  const sessions = new WeakSet();
  const ses = makeSession();
  assert.equal(attachDownloadHandler(ses, {
    sessions,
    reservations,
    resolveDirectory: () => dir,
  }), true);
  assert.equal(attachDownloadHandler(ses, {
    sessions,
    reservations,
    resolveDirectory: () => dir,
  }), false);
  assert.equal(ses.listenerCount('will-download'), 1);

  const content = validMp4();
  const item = makeItem('clip.mp4', { totalBytes: content.length });
  startDownload(ses, item);

  const finalPath = path.join(dir, 'clip.mp4');
  assert.equal(item.savePath.startsWith(dir + path.sep), true);
  assert.match(path.basename(item.savePath), /^\..+\.part$/);
  assert.notEqual(item.savePath, finalPath);
  assert.equal(fs.existsSync(finalPath), false);
  assert.equal(reservations.isReserved(finalPath), true);

  fs.writeFileSync(item.savePath, content.subarray(0, 24));
  assert.equal(fs.existsSync(finalPath), false, 'partial bytes must not appear under the final name');

  fs.writeFileSync(item.savePath, content);
  item.emitDone('completed');
  assert.equal(fs.existsSync(finalPath), true);
  assert.deepEqual(fs.readFileSync(finalPath), content);
  assert.equal(fs.existsSync(item.savePath), false);
  assert.equal(reservations.isReserved(finalPath), false);
  assert.deepEqual(fs.readdirSync(dir), ['clip.mp4']);
});

test('cancel, interruption, byte mismatch, empty file and bad formats delete their own .part', (t) => {
  const dir = makeTempDir(t);
  const reservations = createDownloadPathReservations();
  const sessions = new WeakSet();
  const ses = makeSession();
  attachDownloadHandler(ses, { sessions, reservations, resolveDirectory: () => dir });
  const ftypOnly = box('ftyp', Buffer.from('isom\x00\x00\x02\x00', 'latin1'));

  const cases = [
    { name: 'cancelled.zip', state: 'cancelled', data: ZIP_SAMPLE, total: ZIP_SAMPLE.length },
    { name: 'interrupted.mp4', state: 'interrupted', data: validMp4(), total: 0 },
    { name: 'mismatch.zip', state: 'completed', data: ZIP_SAMPLE, total: ZIP_SAMPLE.length + 10 },
    { name: 'empty.bin', state: 'completed', data: Buffer.alloc(0), total: 0 },
    { name: 'only-ftyp.mp4', state: 'completed', data: ftypOnly, total: ftypOnly.length },
    { name: 'bad.webm', state: 'completed', data: Buffer.from('not-ebml'), total: 0 },
    { name: 'bad.zip', state: 'completed', data: Buffer.from('NOTPK'), total: 0 },
  ];

  for (const entry of cases) {
    const finalPath = path.join(dir, entry.name);
    const item = makeItem(entry.name, { totalBytes: entry.total });
    startDownload(ses, item);
    assert.match(path.basename(item.savePath), /\.part$/, entry.name);
    if (entry.data.length) fs.writeFileSync(item.savePath, entry.data);
    item.emitDone(entry.state);
    assert.equal(fs.existsSync(finalPath), false, `${entry.name} must not publish a final file`);
    assert.equal(fs.existsSync(item.savePath), false, `${entry.name} must delete its .part`);
    assert.equal(reservations.isReserved(finalPath), false, `${entry.name} must release its reservation`);
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('existing and externally created files are never overwritten; numeric suffixes are used', (t) => {
  const dir = makeTempDir(t);
  const reservations = createDownloadPathReservations();
  const sessions = new WeakSet();
  const ses = makeSession();
  attachDownloadHandler(ses, { sessions, reservations, resolveDirectory: () => dir });

  const externalPath = path.join(dir, 'report.zip');
  fs.writeFileSync(externalPath, 'external-original');
  const first = makeItem('report.zip', { totalBytes: ZIP_SAMPLE.length });
  startDownload(ses, first);
  fs.writeFileSync(first.savePath, ZIP_SAMPLE);
  first.emitDone('completed');
  assert.equal(fs.readFileSync(externalPath, 'utf8'), 'external-original');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'report (1).zip')), ZIP_SAMPLE);

  const raceContent = storedZip('race.txt', 'race winner');
  const race = makeItem('race.zip', { totalBytes: raceContent.length });
  startDownload(ses, race);
  assert.equal(reservations.isReserved(path.join(dir, 'race.zip')), true);
  fs.writeFileSync(path.join(dir, 'race.zip'), 'external-race-file');
  fs.writeFileSync(race.savePath, raceContent);
  race.emitDone('completed');
  assert.equal(fs.readFileSync(path.join(dir, 'race.zip'), 'utf8'), 'external-race-file');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'race (1).zip')), raceContent);
  assert.equal(reservations.isReserved(path.join(dir, 'race.zip')), false);
  assert.equal(reservations.isReserved(path.join(dir, 'race (1).zip')), false);
  assert.equal(fs.existsSync(race.savePath), false);
});

test('concurrent same-name downloads use distinct suffixes and a failed one cannot touch the success', (t) => {
  const dir = makeTempDir(t);
  const reservations = createDownloadPathReservations();
  const sessions = new WeakSet();
  const ses1 = makeSession();
  const ses2 = makeSession();
  attachDownloadHandler(ses1, { sessions, reservations, resolveDirectory: () => dir });
  attachDownloadHandler(ses2, { sessions, reservations, resolveDirectory: () => dir });

  const content = ZIP_SAMPLE;
  const first = makeItem('same.zip', { totalBytes: content.length });
  const second = makeItem('same.zip', { totalBytes: content.length });
  startDownload(ses1, first);
  startDownload(ses2, second);
  assert.notEqual(first.savePath, second.savePath);
  fs.writeFileSync(first.savePath, content);
  fs.writeFileSync(second.savePath, content);
  first.emitDone('completed');
  second.emitDone('completed');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'same.zip')), content);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'same (1).zip')), content);
  assert.equal(fs.existsSync(first.savePath), false);
  assert.equal(fs.existsSync(second.savePath), false);

  const good = makeItem('dup.zip', { totalBytes: content.length });
  const failed = makeItem('dup.zip', { totalBytes: 7 });
  startDownload(ses1, good);
  startDownload(ses2, failed);
  fs.writeFileSync(good.savePath, content);
  good.emitDone('completed');
  fs.writeFileSync(failed.savePath, Buffer.from('NOTZIP!'));
  failed.emitDone('completed');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'dup.zip')), content);
  assert.equal(fs.existsSync(path.join(dir, 'dup (1).zip')), false);
  assert.equal(fs.existsSync(failed.savePath), false);
  assert.equal(reservations.isReserved(path.join(dir, 'dup (1).zip')), false);
});

test('save-path failures release reservations and cancel instead of falling back to an unverified path', (t) => {
  const dir = makeTempDir(t);
  const reservations = createDownloadPathReservations();
  const sessions = new WeakSet();
  const ses = makeSession();
  attachDownloadHandler(ses, { sessions, reservations, resolveDirectory: () => dir });

  const item = makeItem('failed.zip', { failSavePath: true });
  startDownload(ses, item);
  assert.equal(item.cancelCalls, 1);
  assert.equal(fs.readdirSync(dir).length, 0);
  const picked = reservations.choose(dir, 'failed.zip');
  assert.equal(picked.savePath, path.join(dir, 'failed.zip'));
  reservations.release(picked.savePath);
});

test('download filenames are confined to the managed directory and sanitized', (t) => {
  const dir = makeTempDir(t);
  const reservations = createDownloadPathReservations();
  const sessions = new WeakSet();
  const ses = makeSession();
  attachDownloadHandler(ses, { sessions, reservations, resolveDirectory: () => dir });

  const content = ZIP_SAMPLE;
  const item = makeItem('../../bad?name<>.zip', { totalBytes: content.length });
  startDownload(ses, item);
  assert.equal(path.dirname(item.savePath), dir);
  fs.writeFileSync(item.savePath, content);
  item.emitDone('completed');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'bad_name__.zip')), content);
  assert.equal(fs.readdirSync(dir).join(','), 'bad_name__.zip');
  assert.equal(reservations.isReserved(path.join(dir, 'bad_name__.zip')), false);
});

test('download save module has no copy fallback and keeps atomic same-directory publish paths', () => {
  const source = fs.readFileSync(new URL('../download-save.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /copyFileSync/);
  assert.match(source, /fs\.linkSync\(partPath, targetPath\)/);
  assert.match(source, /fs\.renameSync\(partPath, targetPath\)/);
  assert.match(source, /verifyDownloadedFile/);
});
