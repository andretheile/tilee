// The runner's own files written in one step, and a file it cannot read moved aside.

import fs from 'node:fs';
import path from 'node:path';

export interface AtomicOptions {
  /** The file's mode; 0600 unless said. */
  mode?: number;
  /** The mode of a folder made for it; without it the folder gets the usual mode. */
  dirMode?: number;
  /** The file's bytes are synced before the rename. */
  fsync?: boolean;
  /** The folder is synced after the rename (a file system that cannot is let be). */
  fsyncDir?: boolean;
}

/**
 * Writes `text` to `file` in one step: a new file next to it (a leftover of the same name is
 * removed first), renamed over it. On a failure the new file is removed and the error thrown.
 */
export function writeFileAtomic(file: string, text: string, opts: AtomicOptions = {}): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, opts.dirMode === undefined ? { recursive: true } : { recursive: true, mode: opts.dirMode });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.rmSync(tmp, { force: true });
    const fd = fs.openSync(tmp, 'wx', opts.mode ?? 0o600);
    try {
      fs.writeFileSync(fd, text);
      if (opts.fsync) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  if (!opts.fsyncDir) return;
  try {
    const dirFd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(dirFd);
    } finally {
      fs.closeSync(dirFd);
    }
  } catch {
    /* not every file system syncs a folder */
  }
}

/** Moves a file that is not what it should be aside (`<file>.unreadable-<ms>`); where it went. A failed move is let be: the next write replaces the file. */
export function moveAside(file: string): string {
  const aside = `${file}.unreadable-${Date.now()}`;
  try {
    fs.renameSync(file, aside);
  } catch {
    /* the next write replaces it */
  }
  return aside;
}
