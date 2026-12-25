// Builds the two snapshots: the working folder (draft) and HEAD (published).
//
// Only allowed paths are read, symbolic links are never followed (an agent could otherwise point
// widgets/x/index.html at a login file in the home folder), and the limits are applied here, so
// that one oversized widget never stops the rest of the board from being uploaded.
//
// Two more rules: a widget file that contains the value of a secret is left out like a file over
// a limit (a secret's value never goes into a snapshot), and an embed is its
// widget.json alone: an index.html next to one is not uploaded.
//
// The draft also carries each tile's playbook, `playbooks/<widget>.md`, at most PLAYBOOK_LIMITS.bytes,
// with its tile: the owner reads there what their assistant follows. A published snapshot never
// holds one, so nothing anybody else is shown can.

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PLAYBOOK_LIMITS } from '@tilee/rules/playbook';
import type { Git } from './git.ts';
import { lookOf } from '@tilee/rules/board-rules';
import {
  isSnapshotPath,
  playbookOf,
  SNAPSHOT_MAX_BYTES,
  SNAPSHOT_MAX_FILE_BYTES,
  SNAPSHOT_MAX_LOOK_BYTES,
  SNAPSHOT_MAX_LOOKS,
  SNAPSHOT_TOP_FILES,
  SNAPSHOT_WIDGET_FILES,
} from '@tilee/rules/snapshot';
import { hasOwnPage } from '@tilee/rules/tile-kinds';
import { MAX_WIDGETS, WIDGET_NAME, widgetOf } from './limits.ts';

/** A problem the hub adds to the view's problems. */
export interface Problem {
  level: 'error' | 'warning';
  file: string;
  message: string;
}

export interface Snapshot {
  commit: string;
  files: Record<string, string>;
  /** Files left out because of a limit, at most 50; omitted when there are none. */
  problems?: Problem[];
  /**
   * With the published view of a hand-over's commit, each file of the hand-over
   * it does not hold as handed over, and why; omitted otherwise.
   */
  notTaken?: Array<{ path: string; reason: string }>;
}

export interface Skipped {
  path: string;
  reason: string;
}

/** The hub accepts at most 50 problems with an upload. */
export const MAX_PROBLEMS = 50;

/**
 * Problems for files left out of an upload: the draft's own, then those of a commit that could not
 * be published. Beyond 50, the last entry says how many more there are.
 */
export function problemsFor(draftSkipped: readonly Skipped[], blocked: { commit: string; skipped: readonly Skipped[] } | null): Problem[] {
  const all: Problem[] = draftSkipped.map((s) => ({ level: 'error', file: s.path, message: `Not uploaded: ${s.reason}` }));
  if (blocked) {
    const short = blocked.commit.slice(0, 7);
    for (const s of blocked.skipped) {
      all.push({
        level: 'error',
        file: s.path,
        message: `Commit ${short} was not published because this file could not be uploaded (${s.reason}); viewers still see the last published version`,
      });
    }
  }
  if (all.length <= MAX_PROBLEMS) return all;
  const kept = all.slice(0, MAX_PROBLEMS - 1);
  kept.push({ level: 'error', file: '.', message: `${all.length - kept.length} more files were left out because of a limit` });
  return kept;
}

export interface BuiltSnapshot {
  snapshot: Snapshot;
  bytes: number;
  skipped: Skipped[];
  /** Stable hash of commit and files, used to skip uploads that would change nothing. */
  hash: string;
}

/** A file that may go into a snapshot. `size` is what the source reports before reading. */
export interface Candidate {
  path: string;
  size: number;
}

type ReadFiles = (files: readonly Candidate[]) => Promise<Map<string, Buffer>>;

/** The name of a secret whose value is in a file's text, or null. */
type SecretGuard = (text: string) => string | null;

/** The widgets that have no page of their own: what lies there as index.html is never sent. */
function pagelessOf(texts: ReadonlyMap<string, string>): Set<string> {
  const pageless = new Set<string>();
  for (const [p, text] of texts) {
    if (path.posix.basename(p) !== 'widget.json') continue;
    try {
      const m = JSON.parse(text) as { kind?: unknown } | null;
      if (!hasOwnPage(m)) pageless.add(widgetOf(p) ?? '');
    } catch {
      // not JSON: the hub reports it
    }
  }
  return pageless;
}

const MB = 1024 * 1024;

function order(a: string, b: string): number {
  const rank = (p: string) => {
    const top = (SNAPSHOT_TOP_FILES as readonly string[]).indexOf(p);
    if (top >= 0) return [top, '', 0] as const;
    const look = lookOf(p);
    if (look !== null) return [SNAPSHOT_TOP_FILES.length, look, 0] as const;
    const widget = widgetOf(p) ?? '';
    return [SNAPSHOT_TOP_FILES.length + 1, widget, (SNAPSHOT_WIDGET_FILES as readonly string[]).indexOf(path.posix.basename(p))] as const;
  };
  const [ra, wa, fa] = rank(a);
  const [rb, wb, fb] = rank(b);
  if (ra !== rb) return ra - rb;
  if (wa !== wb) return wa < wb ? -1 : 1;
  return fa - fb;
}

/** The paths a draft may carry: a published snapshot's and the tiles' playbooks. */
const isDraftPath = (p: string): boolean => isSnapshotPath(p) || playbookOf(p) !== null;

/** The most a file of this path may have: a playbook's or a look's limit, or 1 MB. */
const limitOf = (p: string): number => (playbookOf(p) !== null ? PLAYBOOK_LIMITS.bytes : lookOf(p) !== null ? SNAPSHOT_MAX_LOOK_BYTES : SNAPSHOT_MAX_FILE_BYTES);

function tooLarge(p: string, size: number): string {
  if (lookOf(p) !== null) return `larger than a look may be (${size} bytes, at most ${SNAPSHOT_MAX_LOOK_BYTES})`;
  return playbookOf(p) === null ? `larger than 1 MB (${(size / MB).toFixed(2)} MB)` : `larger than a playbook may be (${size} bytes, at most ${PLAYBOOK_LIMITS.bytes})`;
}

/**
 * Applies the snapshot rules to a list of candidate files: allowed paths only (`allow`, a published
 * snapshot's by default), at most 200 widgets and 12 looks (by name), at most 1 MB per file (a playbook
 * PLAYBOOK_LIMITS.bytes, a look 4 KB) and 8 MB in all. A widget that would push the snapshot over 8 MB is left out
 * as a whole, with its playbook, so the hub never sees half a widget because of the total.
 */
export async function selectFiles(candidates: readonly Candidate[], read: ReadFiles, guard?: SecretGuard, allow: (p: string) => boolean = isSnapshotPath): Promise<{ files: Record<string, string>; bytes: number; skipped: Skipped[] }> {
  const skipped: Skipped[] = [];
  const allowed = candidates.filter((c) => allow(c.path)).sort((a, b) => order(a.path, b.path));

  // Plan with the sizes the source reports, so that nothing oversized is ever read.
  const widgets: string[] = [];
  const planned: Candidate[] = [];
  let looks = 0;
  for (const c of allowed) {
    const widget = widgetOf(c.path);
    if (widget !== null && !widgets.includes(widget)) {
      if (widgets.length >= MAX_WIDGETS) {
        skipped.push({ path: c.path, reason: `more than ${MAX_WIDGETS} widgets` });
        continue;
      }
      widgets.push(widget);
    }
    if (c.size > limitOf(c.path)) {
      skipped.push({ path: c.path, reason: tooLarge(c.path, c.size) });
      continue;
    }
    if (lookOf(c.path) !== null && ++looks > SNAPSHOT_MAX_LOOKS) {
      skipped.push({ path: c.path, reason: `more than ${SNAPSHOT_MAX_LOOKS} looks` });
      continue;
    }
    planned.push(c);
  }

  const toRead = planned;
  const contents = await read(toRead);
  const files: Record<string, string> = {};
  let bytes = 0;

  const texts = new Map<string, string>();
  for (const c of toRead) {
    const buffer = contents.get(c.path);
    if (buffer) texts.set(c.path, buffer.toString('utf8')); // else it vanished between listing and reading
  }
  const pageless = pagelessOf(texts);

  // Group by widget (null for the top files) and add whole groups while they fit.
  const groups = new Map<string | null, Array<{ path: string; text: string; size: number }>>();
  for (const c of toRead) {
    const text = texts.get(c.path);
    if (text === undefined) continue;
    const size = Buffer.byteLength(text); // what the hub will count, after decoding
    if (size > limitOf(c.path)) {
      skipped.push({ path: c.path, reason: tooLarge(c.path, size) });
      continue;
    }
    if (path.posix.basename(c.path) === 'index.html' && pageless.has(widgetOf(c.path) ?? '')) continue;
    const secret = guard?.(text);
    if (secret) {
      skipped.push({ path: c.path, reason: `it contains the value of the secret ${secret}, and a secret never goes into a widget file` });
      continue;
    }
    const key = widgetOf(c.path);
    const group = groups.get(key) ?? [];
    group.push({ path: c.path, text, size });
    groups.set(key, group);
  }
  for (const [widget, group] of groups) {
    const groupBytes = group.reduce((sum, f) => sum + f.size, 0);
    if (bytes + groupBytes > SNAPSHOT_MAX_BYTES) {
      for (const f of group) skipped.push({ path: f.path, reason: `the snapshot would exceed 8 MB${widget ? ` with widget "${widget}"` : ''}` });
      continue;
    }
    for (const f of group) files[f.path] = f.text;
    bytes += groupBytes;
  }
  return { files, bytes, skipped };
}

export function snapshotHash(snapshot: Snapshot): string {
  const hash = createHash('sha256');
  hash.update(snapshot.commit);
  for (const p of Object.keys(snapshot.files).sort()) {
    hash.update(`\0${p}\0`);
    hash.update(snapshot.files[p] ?? '');
  }
  if (snapshot.problems?.length) hash.update(`\0problems\0${JSON.stringify(snapshot.problems)}`);
  return hash.digest('hex');
}

async function lstatOrNull(file: string) {
  try {
    return await fs.lstat(file);
  } catch {
    return null;
  }
}

/** Allowed files in the working folder, each tile's playbook too. Directories and files that are symbolic links are skipped. */
async function draftCandidates(dir: string): Promise<Candidate[]> {
  const candidates: Candidate[] = [];
  for (const name of SNAPSHOT_TOP_FILES) {
    const stat = await lstatOrNull(path.join(dir, name));
    if (stat?.isFile()) candidates.push({ path: name, size: stat.size });
  }
  const looksDir = path.join(dir, 'looks');
  if ((await lstatOrNull(looksDir))?.isDirectory()) {
    for (const file of await fs.readdir(looksDir).catch(() => [] as string[])) {
      if (lookOf(`looks/${file}`) === null) continue;
      const stat = await lstatOrNull(path.join(looksDir, file));
      if (stat?.isFile()) candidates.push({ path: `looks/${file}`, size: stat.size });
    }
  }
  const widgetsDir = path.join(dir, 'widgets');
  const widgetsStat = await lstatOrNull(widgetsDir);
  if (!widgetsStat?.isDirectory()) return candidates;
  let entries: import('node:fs').Dirent[] = [];
  try {
    entries = await fs.readdir(widgetsDir, { withFileTypes: true });
  } catch {
    return candidates;
  }
  // A playbooks/ that is a link is never followed either.
  const playbooks = (await lstatOrNull(path.join(dir, 'playbooks')))?.isDirectory() === true;
  for (const entry of entries) {
    if (!entry.isDirectory() || !WIDGET_NAME.test(entry.name)) continue; // a symlink is not a directory here
    for (const file of SNAPSHOT_WIDGET_FILES) {
      const stat = await lstatOrNull(path.join(widgetsDir, entry.name, file));
      if (stat?.isFile()) candidates.push({ path: `widgets/${entry.name}/${file}`, size: stat.size });
    }
    // Its playbook: only a tile's, so a playbook of no tile never goes up.
    const playbook = playbooks ? await lstatOrNull(path.join(dir, 'playbooks', `${entry.name}.md`)) : null;
    if (playbook?.isFile()) candidates.push({ path: `playbooks/${entry.name}.md`, size: playbook.size });
  }
  return candidates;
}

/** Reads files from the working folder without following a symbolic link in the last component. */
function readFromFolder(dir: string): ReadFiles {
  return async (files) => {
    const out = new Map<string, Buffer>();
    for (const f of files) {
      let handle: fs.FileHandle | undefined;
      try {
        handle = await fs.open(path.join(dir, f.path), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > SNAPSHOT_MAX_FILE_BYTES) continue; // replaced since it was listed
        out.set(f.path, await handle.readFile());
      } catch {
        // Gone, unreadable or a symbolic link now: leave it out.
      } finally {
        await handle?.close();
      }
    }
    return out;
  };
}

export async function buildDraft(dir: string, head: string | null, guard?: SecretGuard): Promise<BuiltSnapshot> {
  const { files, bytes, skipped } = await selectFiles(await draftCandidates(dir), readFromFolder(dir), guard, isDraftPath);
  const snapshot = { commit: head ?? '', files };
  return { snapshot, bytes, skipped, hash: snapshotHash(snapshot) };
}

/** Regular files of a commit; symbolic links (mode 120000) and submodules are never uploaded. */
export async function buildPublished(git: Git, commit: string, guard?: SecretGuard): Promise<BuiltSnapshot> {
  const entries = (await git.lsTree(commit)).filter(
    (e) => e.type === 'blob' && (e.mode === '100644' || e.mode === '100755') && isSnapshotPath(e.path),
  );
  const oidByPath = new Map(entries.map((e) => [e.path, e.oid]));
  const read: ReadFiles = async (files) => {
    const blobs = await git.readBlobs(files.map((f) => oidByPath.get(f.path) ?? ''));
    const out = new Map<string, Buffer>();
    for (const f of files) {
      const blob = blobs.get(oidByPath.get(f.path) ?? '');
      if (blob) out.set(f.path, blob);
    }
    return out;
  };
  const { files, bytes, skipped } = await selectFiles(entries.map((e) => ({ path: e.path, size: e.size })), read, guard);
  const snapshot = { commit, files };
  return { snapshot, bytes, skipped, hash: snapshotHash(snapshot) };
}
