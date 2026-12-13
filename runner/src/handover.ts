// The board the hub held, taken over by this workspace. An
// account whose board lived on the hub and that now has a workspace has a mark on the hub; while it is
// set, `GET /api/workspace/handover` answers with the hub's board and an id, and the hub refuses every
// snapshot upload that does not name that id (`X-Board-Handover`). So nothing of what the person did
// on the hub is replaced without a word:
//
// - An empty folder starts from the hub's board (init.ts): the template's tooling, the hub's
//   board.json, theme.json and tiles, as the first commit.
// - A repository that exists takes the hub's board on top, as one commit of its own ("The board as it
//   was on the hub"): the hub's board.json, theme.json and the files of the tiles the hub holds replace
//   their counterparts where they differ from the latest commit; nothing else is deleted (the
//   repository's other widgets stay in their folders, off the board), and its history keeps what was
//   there. A file the hub holds as the latest commit has it is not written, so a change
//   the builder had not committed to it stays; one the hub changed replaces the folder's copy.
// - The commit holds each file byte for byte as the hub handed it
//   over, whatever line endings the repository's settings or its .gitattributes would make of it (the
//   objects are written without filters, and the commit is made from a tree of its own). The commit
//   and the hand-over's id are noted in .board/handover.json (git ignores .board/): a hand-over is
//   taken once, and never again on top of later commits; until the hub ends the mark, the published
//   view uploaded is that commit's, with each file of the hand-over it does not hold named and why
//   (`notTaken`), so that the hub can always end the mark.
// - Every tile is judged by the rules the hub judged it by (board-rules.ts, handoverFiles): a tile
//   that came from someone else (`from`) by the rules and sizes of a take from the library.
// - A fetch that fails for any reason but "there is none" is tried again, and nothing is committed or
//   uploaded meanwhile: a moment's 500 or 429 must not make a new workspace start from the template
//   and its first upload replace the hub's board.

import { randomBytes } from 'node:crypto';
import type { Git } from './git.ts';
import type { Logger } from './log.ts';
import { errorText } from './log.ts';
import { HANDOVER_MESSAGE, handoverFiles } from '@tilee/rules/board-rules';
import type { BuiltSnapshot } from './snapshot.ts';
import { sleep } from './timing.ts';

export { HANDOVER_MESSAGE } from '@tilee/rules/board-rules';

export interface Handover {
  /** The hand-over's id, named in the uploads until the hub has one. */
  id: string;
  files: Record<string, string>;
  /** The tiles the hub names as someone else's: judged as a take is; every other one goes as it is. */
  fromOthers?: string[];
}

/** How long a failed fetch waits before the next, one after another; the last repeats. */
const HANDOVER_RETRY_MS: readonly number[] = [1000, 2000, 5000, 15_000, 30_000, 60_000];

/** Thrown when the runner is stopped while it waits to try again. */
export class HandoverStopped extends Error {}

/**
 * Asks the hub until it answers: the hand-over, or null for none. Anything else (the hub away, 5xx,
 * 429, an answer that is not one) is tried again after a while; `signal` ends the waiting.
 */
export async function fetchHandover(fetch: () => Promise<Handover | null>, log: Logger, options: { retryMs?: readonly number[]; signal?: AbortSignal } = {}): Promise<Handover | null> {
  const delays = options.retryMs ?? HANDOVER_RETRY_MS;
  for (let attempt = 0; ; attempt++) {
    if (options.signal?.aborted) throw new HandoverStopped('stopped while waiting for the hub');
    try {
      return await fetch();
    } catch (error) {
      const wait = delays[Math.min(attempt, delays.length - 1)] ?? 60_000;
      log.warn('handover.fetch-failed', { error: errorText(error), retryInMs: wait, effect: 'nothing is committed or uploaded until the hub answers' });
      await sleep(wait, options.signal);
    }
  }
}

/** Where the runner notes the hand-over it took and the commit it made for it. */
export const HANDOVER_RECORD = '.board/handover.json';

/** A hand-over this workspace took: its id, and the commit that holds it. */
interface TakenHandover {
  id: string;
  commit: string;
}

/** The hand-over noted in .board/handover.json, when its commit is still in the repository; null otherwise. */
export async function readTaken(git: Git): Promise<TakenHandover | null> {
  try {
    const data = await git.files.readFile(HANDOVER_RECORD, 4096);
    if (!data) return null;
    const parsed = JSON.parse(data.toString('utf8')) as { id?: unknown; commit?: unknown };
    if (typeof parsed.id !== 'string' || !/^[0-9a-f]{40}$/.test(parsed.id) || typeof parsed.commit !== 'string') return null;
    const commit = await git.resolveCommit(parsed.commit);
    return commit ? { id: parsed.id, commit } : null;
  } catch {
    return null;
  }
}

/**
 * Takes the hub's board into the repository, as one commit on top. Returns the commit, or null when
 * none was made: the latest commit holds the hub's board already (then it is the hand-over's commit),
 * or this hand-over was taken before (it is never taken again on top of later commits). The caller holds
 * the repository alone (the runner's start, or its git lock).
 */
export async function takeHandover(git: Git, handover: Handover, log: Logger, fileMode: number): Promise<string | null> {
  const before = await readTaken(git);
  if (before?.id === handover.id) {
    log.info('handover.taken-before', { commit: before.commit.slice(0, 7), reason: 'this hand-over was taken before, and is not written again on top of later commits' });
    return null;
  }
  const { files, left } = handoverFiles(handover.files, handover.fromOthers ?? []);
  for (const [widget, reason] of Object.entries(left)) log.warn('handover.tile-left', { widget, reason });
  const head = await git.head();
  const committed = new Map<string, Buffer>();
  const modes = new Map<string, string>();
  if (head) {
    const entries = (await git.lsTree(head)).filter((e) => e.type === 'blob' && Object.hasOwn(files, e.path));
    const blobs = await git.readBlobs(entries.map((e) => e.oid));
    for (const entry of entries) {
      const blob = blobs.get(entry.oid);
      if (blob) committed.set(entry.path, blob);
      if (entry.mode === '100755') modes.set(entry.path, entry.mode);
    }
  }
  // Byte for byte: a text the repository stores with other line endings is not the hand-over's.
  const changed = Object.keys(files)
    .filter((rel) => !committed.get(rel)?.equals(Buffer.from(files[rel]!, 'utf8')))
    .sort();
  let commit = head;
  if (changed.length > 0) {
    const writes = changed.map((rel) => ({ op: 'write', path: rel, data: Buffer.from(files[rel]!, 'utf8').toString('base64'), mode: fileMode }));
    const results = await git.files.batch(writes);
    for (const [i, r] of results.entries()) {
      if (!r.ok) throw new Error(`${changed[i]} could not be written (${r.message ?? r.code})`);
    }
    commit = await commitExactly(
      git,
      head,
      changed.map((rel) => ({ path: rel, data: Buffer.from(files[rel]!, 'utf8'), mode: modes.get(rel) ?? '100644' })),
    );
  }
  if (commit) await git.files.write(HANDOVER_RECORD, `${JSON.stringify({ id: handover.id, commit })}\n`, 0o664);
  if (changed.length === 0) {
    log.info('handover.taken', { commit: commit ? `${commit.slice(0, 7)} (the latest)` : 'none', reason: 'the latest commit holds the board already' });
    return null;
  }
  log.info('handover.taken', { commit: commit?.slice(0, 7), files: changed.length, left: Object.keys(left).join(',') || undefined });
  return commit;
}

/**
 * One commit on top of `head` that holds `files` with exactly these bytes: the objects are written
 * without filters (no line endings changed by core.autocrlf or .gitattributes), the tree is made in
 * an index of its own (what the builder staged is not part of it), and HEAD moves only if it is still
 * `head`. The repository's index then holds these files as committed.
 */
async function commitExactly(git: Git, head: string | null, files: ReadonlyArray<{ path: string; data: Buffer; mode: string }>): Promise<string> {
  // The texts go through files of a random name in .git, written as work through no link (git's
  // standard input is a socket in a container, which git cannot open as a file).
  const base = `${await git.gitPath('index')}.board-handover-${randomBytes(8).toString('hex')}`;
  const sources = files.map((_, i) => `${base}-${i}`);
  const index = `${base}-index`;
  try {
    const written = await git.files.batch(files.map((f, i) => ({ op: 'write', path: git.files.rel(sources[i]!), data: f.data.toString('base64'), mode: 0o660 })));
    for (const [i, r] of written.entries()) {
      if (!r.ok) throw new Error(`${files[i]!.path} could not be written for its commit (${r.message ?? r.code})`);
    }
    const oids = (await git.text(['hash-object', '-w', '--no-filters', '--stdin-paths'], `${sources.join('\n')}\n`)).trim().split('\n');
    if (oids.length !== files.length) throw new Error(`git wrote ${oids.length} objects for ${files.length} files`);
    const info = `${files.map((f, i) => `${f.mode} ${oids[i]}\t${f.path}`).join('\n')}\n`;
    const env = { GIT_INDEX_FILE: index };
    await git.text(head ? ['read-tree', head] : ['read-tree', '--empty'], undefined, env);
    await git.text(['update-index', '--index-info'], info, env);
    const tree = (await git.text(['write-tree'], undefined, env)).trim();
    const commit = (await git.text([...(await git.identityArgs()), 'commit-tree', tree, ...(head ? ['-p', head] : []), '-m', HANDOVER_MESSAGE])).trim();
    await git.text(['update-ref', '-m', HANDOVER_MESSAGE, 'HEAD', commit, head ?? '']);
    // The folder's index: these paths as committed, so that git does not show them as changed. Should
    // that fail (an agent's git holds the index), the next `git add` stages the same texts anyway.
    await git.text(['update-index', '--index-info'], info).catch(() => {});
    return commit;
  } finally {
    await git.files.batch([...sources, index].map((file) => ({ op: 'remove', path: git.files.rel(file), recursive: false }))).catch(() => {});
  }
}

/** A file of the hand-over that the published view does not hold as handed over, and why. */
interface NotTaken {
  path: string;
  reason: string;
}

/** The hub takes at most this many with an upload. */
const MAX_NOT_TAKEN = 500;

/**
 * Each file the hub handed over that the published view `built` (of the hand-over's commit)
 * does not hold byte for byte, with why: a tile of someone else's that this runner's own rules do not take,
 * a file over a limit of the snapshot or with a secret's value, or one its commit holds
 * otherwise. The hub ends the mark with these named to the person.
 */
export function notTakenOf(handover: Handover, built: BuiltSnapshot): NotTaken[] {
  const { left } = handoverFiles(handover.files, handover.fromOthers ?? []);
  const skipped = new Map(built.skipped.map((s) => [s.path, s.reason]));
  const out: NotTaken[] = [];
  for (const rel of Object.keys(handover.files).sort()) {
    const tile = /^widgets\/([^/]+)\//.exec(rel)?.[1];
    if (tile !== undefined && Object.hasOwn(left, tile)) {
      out.push({ path: rel, reason: `the workspace does not take this tile: ${left[tile]}` });
      continue;
    }
    const there = Object.hasOwn(built.snapshot.files, rel) ? built.snapshot.files[rel] : undefined;
    if (there === handover.files[rel]) continue;
    const reason = skipped.get(rel);
    if (reason !== undefined) out.push({ path: rel, reason: `the workspace cannot publish it: ${reason}` });
    else if (there === undefined) out.push({ path: rel, reason: 'the workspace does not publish it' });
    else out.push({ path: rel, reason: 'the repository holds another text of it' });
  }
  return out.slice(0, MAX_NOT_TAKEN);
}
