// Reading files from a workspace without following links out of it; and the hub's writes of a
// file, or a folder, that a reader sees whole or not at all.

import { randomBytes } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export type ReadResult =
  | { ok: true; text: string }
  | { ok: false; reason: 'missing' | 'outside' | 'not-a-file' | 'error'; message: string };

export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Resolves the workspace root once per read pass, so symlinks inside it can be checked. */
export async function realRoot(root: string): Promise<string | null> {
  try {
    const real = await fs.realpath(root);
    const stat = await fs.stat(real);
    return stat.isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * Reads `rel` below `root` (which must already be a real path). Refuses files that resolve outside
 * the root, for example through a symlink, so a widget cannot be used to serve arbitrary files.
 */
export async function readInside(root: string, rel: string): Promise<ReadResult> {
  const full = path.resolve(root, rel);
  if (!isInside(root, full)) return { ok: false, reason: 'outside', message: 'path is outside the workspace' };
  let real: string;
  try {
    real = await fs.realpath(full);
  } catch (error) {
    if (isNotFound(error)) return { ok: false, reason: 'missing', message: 'file not found' };
    return { ok: false, reason: 'error', message: errorMessage(error) };
  }
  if (!isInside(root, real)) {
    return { ok: false, reason: 'outside', message: 'links to a file outside the workspace' };
  }
  try {
    const stat = await fs.stat(real);
    if (!stat.isFile()) return { ok: false, reason: 'not-a-file', message: 'is not a file' };
    return { ok: true, text: await fs.readFile(real, 'utf8') };
  } catch (error) {
    if (isNotFound(error)) return { ok: false, reason: 'missing', message: 'file not found' };
    return { ok: false, reason: 'error', message: errorMessage(error) };
  }
}

export function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Writes `text` into a new file beside `file` (`temp`, or `<file>.<pid>.tmp`) and renames it over
 * `file`: a reader finds the old text or the new, never a part. Nothing is synced to the disk first
 * (no fsync), so a power cut may lose the new text: none of the hub's writers asks for that.
 */
export function writeFileAtomic(file: string, text: string, options: { mode: number; temp?: string }): void {
  const temp = options.temp ?? `${file}.${process.pid}.tmp`;
  fsSync.writeFileSync(temp, text, { mode: options.mode });
  fsSync.renameSync(temp, file);
}

/**
 * writeFileAtomic for a writer that awaits it: the new file is `.incoming-<random>` beside `file`,
 * made only where no such file is; `beforeRename` runs between the write and the rename, and may
 * throw to stop it. No fsync either.
 */
export async function writeFileAtomicAsync(file: string, text: string | Uint8Array, options: { mode: number; beforeRename?: () => Promise<void> }): Promise<void> {
  const temp = path.join(path.dirname(file), `.incoming-${randomBytes(8).toString('hex')}`);
  await fs.writeFile(temp, text, { flag: 'wx', mode: options.mode });
  await options.beforeRename?.();
  await fs.rename(temp, file);
}

/**
 * Puts the folder `incoming` in the place of `target`: the one there is renamed to `old` and
 * `incoming` to `target` in the same synchronous step, so the gap is never visible; when the second
 * rename fails, the old one is put back. The old one is removed afterwards. `incoming` stays where
 * it is on a failure: the caller removes it.
 */
export async function swapDir(incoming: string, target: string, old: string): Promise<void> {
  let moved = false;
  try {
    fsSync.renameSync(target, old);
    moved = true;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  try {
    fsSync.renameSync(incoming, target);
  } catch (error) {
    if (moved) fsSync.renameSync(old, target);
    throw error;
  }
  if (moved) await fs.rm(old, { recursive: true, force: true });
}
