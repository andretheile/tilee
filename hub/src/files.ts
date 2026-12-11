// Reading files from a workspace without following links out of it.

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
