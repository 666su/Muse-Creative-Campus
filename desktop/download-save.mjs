// Download finalization for Electron sessions.
//
// Electron writes into a per-download hidden .part file in the unified download
// directory. Only after the item reports "completed", its byte count matches a
// known total, the file is non-empty and its basic container structure checks
// pass do we publish the final name. Publishing uses a same-directory hard link
// (atomic no-clobber) and falls back to a same-directory rename only on file
// systems without hard links, after re-checking the destination. In-process
// reservations still protect other app downloads; on a no-hardlink filesystem a
// concurrent external creator between the existence check and rename is a
// disclosed narrow race that cannot be closed here without a new dependency.
// There is no byte-copy fallback: the final name never points at a partial file.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ISO_BMFF_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov']);
const EBML_EXTENSIONS = new Set(['.webm', '.mkv']);
const LINK_FALLBACK_CODES = new Set(['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP']);
const ZIP_EOCD_MIN_BYTES = 22;
const ZIP_MAX_COMMENT_BYTES = 0xffff;
const ZIP_EOCD_SCAN_BYTES = ZIP_EOCD_MIN_BYTES + ZIP_MAX_COMMENT_BYTES;

function readExactly(fd, buffer, offset, length, position) {
  let total = 0;
  while (total < length) {
    const read = fs.readSync(fd, buffer, offset + total, length - total, position + total);
    if (read <= 0) return false;
    total += read;
  }
  return true;
}

function isCompleteIsoBmff(fd, size, { allowMissingFtyp = false } = {}) {
  let position = 0;
  let sawFtyp = false;
  let sawMoov = false;
  let sawNonEmptyMdat = false;
  while (position < size) {
    if (size - position < 8) return false;
    const header = Buffer.alloc(16);
    if (!readExactly(fd, header, 0, 8, position)) return false;
    const shortSize = header.readUInt32BE(0);
    const type = header.toString('latin1', 4, 8);
    let boxSize;
    let headerSize = 8;
    if (shortSize === 0) {
      // A size-0 box extends to EOF, so it necessarily consumes the rest of
      // the file and must be the last top-level box.
      boxSize = BigInt(size - position);
    } else if (shortSize === 1) {
      // 64-bit extended size: 4-byte size (1), 4-byte type, 8-byte largesize.
      if (size - position < 16) return false;
      if (!readExactly(fd, header, 8, 8, position + 8)) return false;
      boxSize = header.readBigUInt64BE(8);
      if (boxSize < 16n) return false;
      headerSize = 16;
    } else if (shortSize < 8) {
      return false;
    } else {
      boxSize = BigInt(shortSize);
    }
    const end = BigInt(position) + boxSize;
    if (end <= BigInt(position) || end > BigInt(size)) return false;
    const payloadSize = boxSize - BigInt(headerSize);
    if (type === 'ftyp') {
      // ftyp carries major_brand(4) + minor_version(4) at minimum.
      if (payloadSize < 8n) return false;
      sawFtyp = true;
    }
    if (type === 'moov') sawMoov = true;
    if (type === 'mdat' && payloadSize > 0n) sawNonEmptyMdat = true;
    if (shortSize === 0) {
      position = size;
      break;
    }
    position = Number(end);
    if (!Number.isSafeInteger(position)) return false;
  }
  return position === size
    && sawMoov
    && sawNonEmptyMdat
    && (sawFtyp || allowMissingFtyp);
}

function hasZipCompletion(fd, size) {
  if (size < ZIP_EOCD_MIN_BYTES) return false;
  const head = Buffer.alloc(2);
  if (!readExactly(fd, head, 0, 2, 0)) return false;
  if (!(head[0] === 0x50 && head[1] === 0x4b)) return false;
  // Scan only the maximum EOCD tail (22-byte record + 65,535-byte comment) for
  // an end-of-central-directory record whose comment length reaches EOF.
  // This is an EOCD completion check, not archive decoding or CRC validation.
  const tailLength = Math.min(size, ZIP_EOCD_SCAN_BYTES);
  const tail = Buffer.alloc(tailLength);
  if (!readExactly(fd, tail, 0, tailLength, size - tailLength)) return false;
  for (let pos = tail.length - ZIP_EOCD_MIN_BYTES; pos >= 0; pos -= 1) {
    if (tail[pos] !== 0x50 || tail[pos + 1] !== 0x4b
      || tail[pos + 2] !== 0x05 || tail[pos + 3] !== 0x06) continue;
    const commentLength = tail.readUInt16LE(pos + 20);
    if (commentLength === tail.length - pos - ZIP_EOCD_MIN_BYTES) return true;
  }
  return false;
}

function hasEbmlSignature(fd, size) {
  if (size < 4) return false;
  const head = Buffer.alloc(4);
  if (!readExactly(fd, head, 0, 4, 0)) return false;
  // EBML magic only: this is not a full WebM/MKV container/stream check.
  return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
}

export function verifyDownloadedFile(filePath, clean, totalBytes) {
  let stat;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  if (stat.size <= 0) return false;
  const knownTotal = Number(totalBytes);
  if (Number.isFinite(knownTotal) && knownTotal > 0 && stat.size !== knownTotal) return false;

  const lower = String(clean || '').toLowerCase();
  const ext = path.extname(lower);
  if (!ISO_BMFF_EXTENSIONS.has(ext) && ext !== '.zip' && !EBML_EXTENSIONS.has(ext)) return true;
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    if (ISO_BMFF_EXTENSIONS.has(ext)) {
      return isCompleteIsoBmff(fd, stat.size, { allowMissingFtyp: ext === '.mov' });
    }
    if (ext === '.zip') return hasZipCompletion(fd, stat.size);
    return hasEbmlSignature(fd, stat.size);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function removePart(partPath) {
  if (!partPath) return;
  try { fs.rmSync(partPath, { force: true }); } catch { /* ignore */ }
}

function releaseQuietly(reservations, targetPath) {
  if (!targetPath) return;
  try { reservations.release(targetPath); } catch { /* ignore */ }
}

function publishWithoutOverwrite(partPath, targetPath) {
  try {
    fs.linkSync(partPath, targetPath);
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    if (!LINK_FALLBACK_CODES.has(error?.code)) throw error;
    // File systems without hard links (e.g. FAT/exFAT): use a same-directory
    // atomic rename only as a compatibility fallback. In-process reservations
    // still exclude other app downloads; an external creator in the narrow
    // window after this check is a disclosed limitation.
    if (fs.existsSync(targetPath)) return false;
    fs.renameSync(partPath, targetPath);
    return true;
  }
  try { fs.unlinkSync(partPath); } catch { removePart(partPath); }
  return true;
}

export function completeDownloadedFile({
  partPath,
  reservedPath,
  dir,
  clean,
  state,
  totalBytes,
  reservations,
}) {
  let heldPath = reservedPath || '';
  let published = false;
  try {
    if (state !== 'completed') return { ok: false, reason: 'incomplete' };
    if (!verifyDownloadedFile(partPath, clean, totalBytes)) {
      return { ok: false, reason: 'verification_failed' };
    }
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (!heldPath || fs.existsSync(heldPath)) {
        releaseQuietly(reservations, heldPath);
        heldPath = reservations.choose(dir, clean).savePath;
      }
      if (!heldPath) return { ok: false, reason: 'no_name' };
      if (publishWithoutOverwrite(partPath, heldPath)) {
        published = true;
        return { ok: true, savePath: heldPath };
      }
      releaseQuietly(reservations, heldPath);
      heldPath = '';
    }
    return { ok: false, reason: 'publish_conflict' };
  } catch {
    return { ok: false, reason: 'error' };
  } finally {
    if (!published) removePart(partPath);
    releaseQuietly(reservations, heldPath);
  }
}

export function attachDownloadHandler(ses, { sessions, reservations, resolveDirectory }) {
  if (!ses || sessions.has(ses)) return false;
  sessions.add(ses);
  ses.on('will-download', (_event, item) => {
    let reservedPath = '';
    let partPath = '';
    try {
      const dir = resolveDirectory();
      fs.mkdirSync(dir, { recursive: true });
      const raw = path.basename(String(item.getFilename() || 'download'));
      const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 180) || 'download';
      const picked = reservations.choose(dir, clean);
      reservedPath = picked.savePath;
      partPath = path.join(dir, `.${clean.slice(0, 48)}.${process.pid}-${randomUUID()}.part`);
      try {
        item.setSavePath(partPath);
      } catch (error) {
        reservations.release(reservedPath);
        reservedPath = '';
        throw error;
      }
      try {
        item.once('done', (_doneEvent, state) => {
          try {
            completeDownloadedFile({
              partPath,
              reservedPath,
              dir,
              clean,
              state,
              totalBytes: Number(item.getTotalBytes()),
              reservations,
            });
          } catch {
            removePart(partPath);
            releaseQuietly(reservations, reservedPath);
          }
        });
      } catch (error) {
        reservations.release(reservedPath);
        reservedPath = '';
        throw error;
      }
    } catch {
      removePart(partPath);
      releaseQuietly(reservations, reservedPath);
      try { item?.cancel?.(); } catch { /* ignore */ }
    }
  });
  return true;
}
