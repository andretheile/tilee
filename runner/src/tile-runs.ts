// A tile's files for a connector, in the workspace's runner. A tile whose widget.json at the latest
// commit names `runsAt` runs at that connector of the account, never here (manifest.ts leaves it
// out of the schedules), and the hub needs its files for the person's yes and for the connector:
// every file of `widgets/<name>/` at that commit that the archive's rule takes (exportPathProblem),
// except `index.html`, which is the page and never runs there.
//
// A tile whose files cannot go whole (a link, a name the rule refuses, a file with a secret's
// value, more than 500 files or 5 MB) is not sent at all: a part of it would run otherwise than
// the person saw. The draft's problems name the file and why.
//
// The digest is the hub's rule (hub/src/tile-runs.ts), word for word; both are tested against
// docs/test-vectors/tile-run.json.

import { createHash } from 'node:crypto';
import { exportPathProblem } from './export.ts';
import type { Git } from './git.ts';
import { WIDGET_NAME } from './limits.ts';

export const TILE_RUN_MAX_BYTES = 5 * 1024 * 1024;
export const TILE_RUN_MAX_FILES = 500;
/** A connector's name, as the hub takes `runsAt`. */
export const CONNECTOR_NAME = /^[a-z][a-z0-9-]{0,39}$/;

export interface TileRunFile {
  /** Relative to the tile's folder. */
  path: string;
  exec: boolean;
  bytes: Buffer;
}

export interface TileRun {
  widget: string;
  commit: string;
  files: TileRunFile[];
  digest: string;
}

export interface TileRunsBuilt {
  runs: Map<string, TileRun>;
  /** Files that keep their tile from being sent, with why. */
  problems: { level: 'error'; file: string; message: string }[];
}

/** The digest of a tile's files: SHA-256 over them sorted by path, each `<path> NUL <x or -> NUL <length> NUL` and its bytes. */
export function tileRunDigest(files: readonly TileRunFile[]): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(`${file.path}\u0000${file.exec ? 'x' : '-'}\u0000${file.bytes.length}\u0000`, 'utf8');
    hash.update(file.bytes);
  }
  return hash.digest('hex');
}

/**
 * The files of every tile at `commit` whose widget.json names a connector in `runsAt`. `guard` names
 * the secret whose value a text holds, or null.
 */
export async function buildTileRuns(git: Git, commit: string, guard?: (text: string) => string | null): Promise<TileRunsBuilt> {
  const byWidget = new Map<string, { path: string; oid: string; exec: boolean; size: number; link: boolean }[]>();
  for (const entry of await git.lsTree(commit)) {
    const parts = entry.path.split('/');
    if (parts[0] !== 'widgets' || parts.length < 3 || !WIDGET_NAME.test(parts[1] ?? '')) continue;
    const list = byWidget.get(parts[1]!) ?? [];
    list.push({ path: parts.slice(2).join('/'), oid: entry.oid, exec: entry.mode === '100755', size: entry.size, link: !(entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755')) });
    byWidget.set(parts[1]!, list);
  }
  // Which tiles name a connector: their widget.json at that commit.
  const manifests = new Map<string, string>();
  for (const [widget, entries] of byWidget) {
    const manifest = entries.find((e) => e.path === 'widget.json' && !e.link);
    if (manifest) manifests.set(widget, manifest.oid);
  }
  const manifestBlobs = await git.readBlobs([...manifests.values()]);
  const runs = new Map<string, TileRun>();
  const problems: TileRunsBuilt['problems'] = [];
  for (const [widget, oid] of manifests) {
    if (!namesConnector(manifestBlobs.get(oid))) continue;
    const refuse = (path: string, why: string) => problems.push({ level: 'error', file: `widgets/${widget}/${path}`, message: `Not sent to the connector, so the tile runs nowhere: ${why}` });
    const chosen = byWidget.get(widget)!.filter((e) => e.path !== 'index.html');
    let refused = false;
    let total = 0;
    for (const entry of chosen) {
      const problem = entry.link ? 'a link or a folder of another repository' : exportPathProblem(`widgets/${widget}/${entry.path}`);
      if (problem) {
        refuse(entry.path, problem);
        refused = true;
      }
      total += entry.size;
    }
    if (chosen.length > TILE_RUN_MAX_FILES) {
      refuse('', `more than ${TILE_RUN_MAX_FILES} files`);
      refused = true;
    }
    if (total > TILE_RUN_MAX_BYTES) {
      refuse('', `more than ${TILE_RUN_MAX_BYTES / (1024 * 1024)} MB`);
      refused = true;
    }
    if (refused) continue;
    const blobs = await git.readBlobs(chosen.map((e) => e.oid));
    const files: TileRunFile[] = [];
    for (const entry of chosen) {
      const bytes = blobs.get(entry.oid);
      if (!bytes) {
        refused = true;
        break;
      }
      // A value never leaves the workspace in a file.
      const secret = guard?.(bytes.toString('utf8')) ?? null;
      if (secret !== null) {
        refuse(entry.path, `it holds the value of the secret ${secret}`);
        refused = true;
        continue;
      }
      files.push({ path: entry.path, exec: entry.exec, bytes });
    }
    if (refused) continue;
    runs.set(widget, { widget, commit, files, digest: tileRunDigest(files) });
  }
  return { runs, problems };
}

/** Whether a widget.json's bytes name a connector in `runsAt`; one that does not parse names none. */
function namesConnector(bytes: Buffer | undefined): boolean {
  if (!bytes) return false;
  try {
    const manifest = JSON.parse(bytes.toString('utf8')) as unknown;
    return typeof manifest === 'object' && manifest !== null && !Array.isArray(manifest) && typeof (manifest as { runsAt?: unknown }).runsAt === 'string' && CONNECTOR_NAME.test((manifest as { runsAt: string }).runsAt);
  } catch {
    return false;
  }
}
