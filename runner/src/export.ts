// Taking one's tiles along, in the runner: the board's files at the newest commit, for the person's
// download of their tiles. The hub asks with the trigger `{ "type": "export", "id" }` and waits for the
// answer on PUT /api/workspace/export/:id, whose body is one line of JSON that names the files, then
// their bytes (hub/src/export.ts reads it, and checks all of it again).
//
// What goes is what the archive holds and nothing else: `board.json`, `theme.json`, and every regular
// file of a tile's folder `widgets/<name>/` at HEAD whose name exportPathProblem takes (no name that
// starts with a dot: `.env`, `.git`). Never a symbolic link or another repository, never a file that
// holds the value of a secret, never what lies outside these folders: the assistant's
// notes, the database, the file space, an agent's sign-in. A file beyond a bound, or one left out for
// any reason but a dot, is named with why, so that the person reads it in the archive.
//
// The names' rule and the bounds are the hub's (hub/src/export.ts); hub/test/export.test.ts holds the
// two copies together.

import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';

export const EXPORT_FILES_MAX = 2000;
export const EXPORT_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const EXPORT_FILES_MAX_BYTES = 32 * 1024 * 1024;
export const EXPORT_HEADER_MAX_BYTES = 256 * 1024;
export const EXPORT_LEFT_MAX = 200;
export const EXPORT_PATH_MAX = 300;
const EXPORT_DEPTH_MAX = 10;
/** What of the first line the files may take; the rest is for the files named as left out. */
const FILES_HEADER_BUDGET = EXPORT_HEADER_MAX_BYTES - 96 * 1024;
/** A left-out file's name, as the header carries it: at most 100 characters, what shows nothing as `?`. */
const LEFT_NAME_MAX = 100;
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;

const PART = /^[^\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff/\\:*?"<>|]{1,100}$/u;

/** Why `rel` cannot be a file of the archive, or null when it can (the hub's rule, word for word). */
export function exportPathProblem(rel: string): string | null {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > EXPORT_PATH_MAX) return 'a path of 1 to 300 characters';
  if (rel === 'board.json' || rel === 'theme.json') return null;
  const parts = rel.split('/');
  if (parts[0] !== 'widgets' || parts.length < 3) return 'board.json, theme.json or a file in widgets/<name>/';
  if (!WIDGET_NAME.test(parts[1] ?? '')) return 'a tile’s folder named as a widget is';
  if (parts.length > EXPORT_DEPTH_MAX + 3) return 'at most 10 folders inside a tile’s folder';
  for (const part of parts.slice(2)) {
    if (!PART.test(part)) return 'letters, digits and the usual marks, without control characters or / \\ : * ? " < > |';
    if (part.startsWith('.')) return 'no name that starts with a dot';
    if (part.startsWith(' ') || part.endsWith(' ') || part.endsWith('.')) return 'no name that starts or ends with a space or ends with a dot';
  }
  return null;
}

export type LeftWhy = 'secret' | 'too_large' | 'too_many' | 'total' | 'name' | 'link' | 'same_name';

export interface BuiltExport {
  commit: string | null;
  files: { path: string; bytes: Buffer; exec: boolean }[];
  left: { path: string; why: LeftWhy }[];
  /** Files left out beyond the ones named. */
  leftMore: number;
}

/** Whether a path lies where the archive looks at all: the two board files, or inside a tile's folder. */
function inScope(rel: string): boolean {
  if (rel === 'board.json' || rel === 'theme.json') return true;
  const parts = rel.split('/');
  return parts.length >= 3 && parts[0] === 'widgets' && WIDGET_NAME.test(parts[1] ?? '');
}

/**
 * The board's files at HEAD, within the bounds, each file with a secret's value in it left out
 * (`guard` names the secret, or null). An empty repository gives no files.
 */
export async function buildExport(git: Git, guard?: (text: string) => string | null): Promise<BuiltExport> {
  const left: BuiltExport['left'] = [];
  let leftMore = 0;
  const leave = (path: string, why: LeftWhy) => {
    const shown = path.replace(HIDDEN, '?');
    if (left.length < EXPORT_LEFT_MAX) left.push({ path: shown.length > LEFT_NAME_MAX ? `${shown.slice(0, LEFT_NAME_MAX - 1)}…` : shown, why });
    else leftMore++;
  };
  const head = await git.head();
  if (!head) return { commit: null, files: [], left, leftMore };
  const chosen: { path: string; oid: string; exec: boolean }[] = [];
  const seen = new Set<string>();
  let total = 0;
  let headerBytes = 0;
  for (const entry of await git.lsTree(head)) {
    if (!inScope(entry.path)) continue;
    // A name that starts with a dot is not in the list of what the archive holds: left out without a word.
    if (entry.path.split('/').some((part) => part.startsWith('.'))) continue;
    if (!(entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755'))) {
      leave(entry.path, 'link');
      continue;
    }
    if (exportPathProblem(entry.path) !== null) {
      leave(entry.path, 'name');
      continue;
    }
    const key = entry.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) {
      leave(entry.path, 'same_name');
      continue;
    }
    if (entry.size > EXPORT_FILE_MAX_BYTES) {
      leave(entry.path, 'too_large');
      continue;
    }
    const line = Buffer.byteLength(JSON.stringify({ path: entry.path, size: entry.size, exec: true })) + 1;
    if (chosen.length >= EXPORT_FILES_MAX || headerBytes + line > FILES_HEADER_BUDGET) {
      leave(entry.path, 'too_many');
      continue;
    }
    if (total + entry.size > EXPORT_FILES_MAX_BYTES) {
      leave(entry.path, 'total');
      continue;
    }
    seen.add(key);
    total += entry.size;
    headerBytes += line;
    chosen.push({ path: entry.path, oid: entry.oid, exec: entry.mode === '100755' });
  }
  const blobs = await git.readBlobs(chosen.map((c) => c.oid));
  const files: BuiltExport['files'] = [];
  for (const c of chosen) {
    const bytes = blobs.get(c.oid);
    if (!bytes) continue;
    // A value never leaves the workspace in a file, here as in a snapshot.
    if (guard && guard(bytes.toString('utf8')) !== null) {
      leave(c.path, 'secret');
      continue;
    }
    files.push({ path: c.path, bytes, exec: c.exec });
  }
  return { commit: head, files, left, leftMore };
}

/** The body of the answer: the line that names the files, then their bytes. */
export function exportBody(built: BuiltExport): Buffer {
  const header = JSON.stringify({
    version: 1,
    commit: built.commit ?? '',
    files: built.files.map((f) => (f.exec ? { path: f.path, size: f.bytes.length, exec: true } : { path: f.path, size: f.bytes.length })),
    left: built.left,
    ...(built.leftMore > 0 ? { leftMore: built.leftMore } : {}),
  });
  return Buffer.concat([Buffer.from(`${header}\n`), ...built.files.map((f) => f.bytes)]);
}

/** The answer when the files could not be read: why, and nothing after it. */
export function exportFailedBody(message: string): Buffer {
  return Buffer.from(`${JSON.stringify({ version: 1, error: message.slice(0, 300) })}\n`);
}
