// How large a folder is, counted on a thread of its own: a hub's data folder has some thousand files, and the
// benchmark's stand-ins would hear no answer while it asks for them all, or it would never end where they have
// much to do.

import fs from 'node:fs';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

/**
 * The size in bytes of a folder and everything in it. A file with several names (the hub's store of
 * shared files links its blobs into the boards' folders) counts once.
 *
 * @param {string} dir
 * @returns {Promise<number>}
 */
export function folderBytes(dir) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(SELF, { workerData: { folder: dir } });
    worker.once('message', resolve);
    worker.once('error', reject);
  });
}

function count(dir) {
  let total = 0;
  const counted = new Set();
  const walk = (at) => {
    let entries;
    try {
      entries = fs.readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          const id = `${stat.dev}:${stat.ino}`;
          if (counted.has(id)) continue;
          counted.add(id);
          total += stat.size;
        } catch {
          // Gone meanwhile.
        }
      }
    }
  };
  walk(dir);
  return total;
}

if (!isMainThread && workerData?.folder) parentPort.postMessage(count(workerData.folder));
