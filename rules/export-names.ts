// Taking one's tiles along: which files of a board may be in the archive, by name, and how much a
// runner may send. The runner chooses the files by these rules (runner/src/export.ts) and the hub
// checks all it is sent by them again (crates/workbench).

import { lookOf, WIDGET_NAME_PATTERN } from './board-rules.ts';

/** What a runner may send of a board's files: at most 2,000 files, 5 MB a file, 32 MB in all. */
export const EXPORT_FILES_MAX = 2000;
export const EXPORT_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const EXPORT_FILES_MAX_BYTES = 32 * 1024 * 1024;
/** The first line of the runner's body, which names the files: at most 256 KB, read on the hub's main loop. */
export const EXPORT_HEADER_MAX_BYTES = 256 * 1024;
/** The files a runner names as left out, at most; how many more there were is a number. */
export const EXPORT_LEFT_MAX = 200;
/** A path inside the archive's top folder: at most 300 characters, 10 folders below a tile's own. */
const EXPORT_PATH_MAX = 300;
const EXPORT_DEPTH_MAX = 10;

/**
 * One part of a name in a tile's folder: 1 to 100 characters, none of them a control character, one
 * that changes the direction of text or shows nothing, or one that a file system of Windows or macOS
 * takes otherwise (`/ \ : * ? " < > |`).
 */
const PART = /^[^\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff/\\:*?"<>|]{1,100}$/u;

/**
 * Why `rel` cannot be a file of the archive, or null when it can: exactly `board.json`, `theme.json`,
 * `looks/<name>.json`, or `widgets/<name>/<path>` with a widget's name and a path of at most 10 folders whose
 * every part PART takes and none starts with a dot (`.env`, `.git`), starts or ends with a space, or
 * ends with a dot. The whole is at most 300 characters. Never absolute, never `..`, never `\`.
 */
export function exportPathProblem(rel: string): string | null {
  if (typeof rel !== 'string' || rel.length === 0 || rel.length > EXPORT_PATH_MAX) return 'a path of 1 to 300 characters';
  if (rel === 'board.json' || rel === 'theme.json' || lookOf(rel) !== null) return null;
  const parts = rel.split('/');
  if (parts[0] !== 'widgets' || parts.length < 3) return 'board.json, theme.json, looks/<name>.json or a file in widgets/<name>/';
  if (!WIDGET_NAME_PATTERN.test(parts[1] ?? '')) return 'a tile’s folder named as a widget is';
  if (parts.length > EXPORT_DEPTH_MAX + 3) return 'at most 10 folders inside a tile’s folder';
  for (const part of parts.slice(2)) {
    if (!PART.test(part)) return 'letters, digits and the usual marks, without control characters or / \\ : * ? " < > |';
    if (part.startsWith('.')) return 'no name that starts with a dot';
    if (part.startsWith(' ') || part.endsWith(' ') || part.endsWith('.')) return 'no name that starts or ends with a space or ends with a dot';
  }
  return null;
}
