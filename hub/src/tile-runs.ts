// A tile's files for a connector: what the workspace sends of a tile whose widget.json names
// `runsAt`, what the person says yes to, and what the connector runs.
//
// The files are those of `widgets/<name>/` at the latest commit (the published view) that
// `exportPathProblem` takes, except `index.html`: the page is shown on the board and never runs at
// a connector, so a change to it asks nothing again. `widget.json` is one of them, so a changed
// command, interval, secret or list of places asks again by itself.
//
// Their digest: SHA-256 over the files sorted by path, each as `<path> NUL <x or -> NUL <bytes> NUL`
// and then its bytes, where the path is relative to the tile's folder and `x` marks an executable
// file. runner/src/tile-runs.ts has the runner's copy of the rule; both are tested against
// docs/test-vectors/tile-run.json.

import { createHash } from 'node:crypto';
import { exportPathProblem } from './export.ts';

/** At most this many bytes of one tile's files. */
export const TILE_RUN_MAX_BYTES = 5 * 1024 * 1024;
/** At most this many files in one tile's files. */
export const TILE_RUN_MAX_FILES = 500;
/** The body of an upload: the files in base64 and the JSON around them. */
export const TILE_RUN_BODY_MAX_BYTES = Math.ceil((TILE_RUN_MAX_BYTES * 4) / 3) + 512 * 1024;
export const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export interface TileRunFileBytes {
  /** Relative to the tile's folder, such as `refresh.py` or `lib/plug.py`. */
  path: string;
  exec: boolean;
  bytes: Buffer;
}

/** The digest of a tile's files (the rule above). */
export function tileRunDigest(files: readonly TileRunFileBytes[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(`${file.path}\u0000${file.exec ? 'x' : '-'}\u0000${file.bytes.length}\u0000`, 'utf8');
    hash.update(file.bytes);
  }
  return hash.digest('hex');
}

/** Why `rel`, a path inside the tile's folder, cannot be one of its files; null when it can. */
export function tileRunPathProblem(widget: string, rel: string): string | null {
  if (typeof rel !== 'string') return 'a path is text';
  if (rel === 'index.html') return 'index.html is the page, which does not run at a connector';
  return exportPathProblem(`widgets/${widget}/${rel}`);
}

export type TileRunCheck = { ok: true; commit: string | null; files: TileRunFileBytes[]; digest: string; bytes: number } | { ok: false; code: string; message: string };

/**
 * The workspace's upload, `{ "commit", "files": [{ "path", "exec", "content" }] }` with each file's
 * bytes in base64, checked whole: the paths, no name twice, `widget.json` among them, the bounds.
 */
export function checkTileRunUpload(widget: string, body: unknown): TileRunCheck {
  const bad = (message: string): TileRunCheck => ({ ok: false, code: 'invalid_body', message });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return bad('expected { "commit", "files": [{ "path", "exec", "content" }] }');
  const { commit, files } = body as { commit?: unknown; files?: unknown };
  if (commit !== null && commit !== undefined && (typeof commit !== 'string' || !/^[0-9a-f]{4,64}$/.test(commit))) return bad('commit must be a commit sha');
  if (!Array.isArray(files)) return bad('files must be a list of { "path", "exec", "content" }');
  if (files.length > TILE_RUN_MAX_FILES) return { ok: false, code: 'too_large', message: `a tile's files for a connector are at most ${TILE_RUN_MAX_FILES}` };
  const out: TileRunFileBytes[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const [index, item] of files.entries()) {
    const file = item as { path?: unknown; exec?: unknown; content?: unknown } | null;
    if (!file || typeof file !== 'object' || typeof file.path !== 'string' || typeof file.exec !== 'boolean' || typeof file.content !== 'string') {
      return bad(`files[${index}] must be { "path": "...", "exec": true or false, "content": "<base64>" }`);
    }
    const problem = tileRunPathProblem(widget, file.path);
    if (problem) return bad(`files[${index}].path: ${problem}`);
    const key = file.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) return bad(`files[${index}].path: ${file.path} is there twice`);
    seen.add(key);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(file.content) || file.content.length % 4 !== 0) return bad(`files[${index}].content must be base64`);
    const bytes = Buffer.from(file.content, 'base64');
    total += bytes.length;
    if (total > TILE_RUN_MAX_BYTES) return { ok: false, code: 'too_large', message: `a tile's files for a connector have at most ${TILE_RUN_MAX_BYTES / (1024 * 1024)} MB` };
    out.push({ path: file.path, exec: file.exec, bytes });
  }
  if (!out.some((f) => f.path === 'widget.json')) return bad('the files hold the tile\'s widget.json');
  return { ok: true, commit: typeof commit === 'string' ? commit : null, files: out, digest: tileRunDigest(out), bytes: total };
}

/** A file's bytes as text for the yes card: UTF-8 without a NUL, or null. */
export function textOf(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null;
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
}
