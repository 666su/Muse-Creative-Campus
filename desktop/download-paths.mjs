// In-process reservation of chosen download save paths shared across all
// Electron sessions. Without this, two windows selecting the same filename
// before either file appears on disk can receive the same savePath; a failed
// verification in one download could then delete the other download's file.
// Reservations are released when the download settles or path setup fails.
import fs from 'node:fs';
import path from 'node:path';

export function createDownloadPathReservations({ platform = process.platform } = {}) {
  const reserved = new Set();

  function keyFor(filePath) {
    const resolved = path.resolve(String(filePath));
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  function choose(dir, clean, existsSync = fs.existsSync) {
    const ext = path.extname(clean);
    const base = ext ? clean.slice(0, -ext.length) : clean;
    let candidate = clean;
    let savePath = path.join(dir, candidate);
    for (let i = 1; existsSync(savePath) || reserved.has(keyFor(savePath)); i += 1) {
      candidate = `${base} (${i})${ext}`;
      savePath = path.join(dir, candidate);
    }
    reserved.add(keyFor(savePath));
    return { savePath, candidate };
  }

  function release(filePath) {
    if (!filePath) return false;
    return reserved.delete(keyFor(filePath));
  }

  function isReserved(filePath) {
    return reserved.has(keyFor(filePath));
  }

  return { choose, release, isReserved };
}
