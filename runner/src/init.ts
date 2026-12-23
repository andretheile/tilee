// First start: an empty /workspace is filled from the template and gets its
// initial commit. On every start .board/config.json gets the hub URL (the runner never writes the
// token there), memory/ is excluded from git, and the tooling files are brought up to date
// (tooling.ts).
//
// In a workspace container: the repo is shared by the group repo (the runner, the CLI
// users and work), so whatever the runner writes there is group-writable, and memory/ belongs to
// the group memory and to nobody else (the runner, the CLI users and quiet).
//
// Every file of the repo is read and written through the repo's helper as
// work (git.files), never with the runner's own rights and through no link. memory/ itself is made
// by preparing the volumes (board-prep, as root), because work may not make a folder of the group
// memory; here the runner only says when it is missing, someone else's or open (it puts that right
// once the workspace is prepared, and again before each assistant or routine run, chat.ts), and when
// it is not the mount of its own that the workspace's container gets (scripts/add-workspace).

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Git } from './git.ts';
import { FALLBACK_IDENTITY } from './git.ts';
import type { Logger } from './log.ts';
import { excludeMemory, updateTooling } from './tooling.ts';
import { isMounted } from './usage.ts';
import { handoverFiles, isHandoverPath } from '@tilee/rules/board-rules';
import { foldersInBoard } from './folders.ts';
import { fetchHandover, readTaken, takeHandover, type Handover } from './handover.ts';

export const INITIAL_MESSAGE = 'Initial board';

/** Entries that do not make a folder "not empty" (memory/ is made by preparing the volumes). */
const IGNORABLE = new Set(['.board', 'lost+found', 'memory']);

/** Only the exact snapshot paths a board on the hub has: never traverses or writes outside widgets/ (board-rules.ts). */
export const isSeedSnapshotPath = isHandoverPath;

interface PrepareOptions {
  dir: string;
  templateDir: string;
  hubUrl: string;
  git: Git;
  log: Logger;
  /** The groups of the repo and of memory/, and memory/'s owner (the runner), in a workspace container. */
  groups?: { repo: number; memory: number; runner?: number };
  /** Where the runner's mounts are listed (tests); /proc/self/mountinfo. */
  mountinfo?: string;
  /**
   * The board the hub holds for this workspace, or null for none; it throws for
   * anything else, and is then asked again (handover.ts) before anything is committed.
   */
  fetchHandover?: () => Promise<Handover | null>;
  /** How long a failed fetch of the hand-over waits before the next (tests). */
  handoverRetryMs?: readonly number[];
  /** Ends the waiting for the hub (the runner is stopped). */
  signal?: AbortSignal;
}

async function exists(git: Git, rel: string): Promise<boolean> {
  return (await git.files.stat(rel)).type !== 'missing';
}

/** Sets a global git identity for the workspace user, but only where none is configured. */
async function ensureIdentity(git: Git, log: Logger): Promise<void> {
  const set: string[] = [];
  for (const [key, value] of [['user.name', FALLBACK_IDENTITY.name], ['user.email', FALLBACK_IDENTITY.email]] as const) {
    const current = await git.run(['config', '--get', key]);
    if (current.stdout.toString().trim()) continue;
    const result = await git.run(['config', '--global', key, value]);
    if (result.code === 0) set.push(key);
  }
  if (set.length) log.info('git.identity-set', { keys: set.join(','), name: FALLBACK_IDENTITY.name });
}

/**
 * memory/ is for the group memory only (the runner, the CLI users and quiet), so that a
 * script, which can read the rest of the repo, cannot read the assistant's notes. It must be the
 * runner's: work, which owns the repo, could otherwise have put a folder of its own in its place.
 * Preparing the volumes makes it and puts it right, and so does the runner at its start and before
 * each assistant or routine run (chat.ts, keepMemory), which also opens and closes the sets of notes
 * in it; memory/ itself only the runner can write (2750). At the start the runner says when it is missing, someone
 * else's or open. The workspace's container mounts it on its own (scripts/add-workspace,
 * compose.workspace.yaml), as /files/kept, so that work cannot rename it at all; a container made
 * before that has only the putting right, and the runner says so.
 */
async function checkMemory(git: Git, groups: { memory: number; runner?: number }, mounted: boolean, log: Logger): Promise<void> {
  const stat = await git.files.stat('memory').catch(() => null);
  if (!stat || stat.type === 'missing') {
    log.warn('workspace.memory-missing', { path: 'memory', fix: 'scripts/add-workspace <handle> makes it' });
    return;
  }
  if (stat.type !== 'dir') {
    log.warn('workspace.memory-not-a-folder', { path: 'memory' });
    return;
  }
  if (!mounted) log.warn('workspace.memory-not-a-mount', { path: 'memory', fix: 'scripts/add-workspace <handle> --recreate mounts it (on one\'s own computer: docker compose -f compose.workspace.yaml up -d)' });
  if (groups.runner !== undefined && stat.uid !== groups.runner) {
    log.warn('workspace.memory-not-the-runners', { path: 'memory', uid: stat.uid, fix: 'the runner moves it aside now' });
    return;
  }
  if (stat.gid !== groups.memory || (stat.mode & 0o7777) !== 0o2750) {
    log.warn('workspace.memory-open', { path: 'memory', fix: 'the runner puts it right now' });
  }
}

/** A hand-over this start took (or found taken before), with the commit that holds it. */
export interface HandoverTaken {
  handover: Handover;
  commit: string;
}

export async function prepareWorkspace(opts: PrepareOptions): Promise<{ created: boolean; handover: string | null; taken: HandoverTaken | null }> {
  const { dir, templateDir, hubUrl, git, log } = opts;
  await fs.mkdir(dir, { recursive: true });
  const entries = (await git.files.list('.')).filter((entry) => !IGNORABLE.has(entry.name));
  const empty = entries.length === 0;
  // Asked before anything is written or committed, and again until the hub answers.
  const handover = opts.fetchHandover ? await fetchHandover(opts.fetchHandover, log, { retryMs: opts.handoverRetryMs, signal: opts.signal }) : null;

  if (empty) {
    try {
      await fs.access(path.join(templateDir, 'board.json'));
    } catch {
      throw new Error(`the workspace template is missing at ${templateDir}`);
    }
    // The hub's board, judged by the rules the hub judged it by (board-rules.ts): a tile from someone
    // else as a take is; a tile that may not come is left out, and the log says which.
    const judged = handover ? handoverFiles(handover.files, handover.fromOthers ?? []) : null;
    for (const [widget, reason] of Object.entries(judged?.left ?? {})) log.warn('handover.tile-left', { widget, reason });
    const seedEntries = judged ? Object.entries(judged.files) : [];
    const hasSeed = seedEntries.some(([rel]) => rel === 'board.json');
    // Copied in as work; whatever is copied in can be changed by the group.
    // When seeding from an existing Hub-native board, skip the template's board.json and theme.json
    // (and a widgets/, which the template no longer has: its board starts empty, and its reference
    // tiles are tooling under examples/, tooling.ts) so the user's Hub tiles, layout, and theme are
    // preserved verbatim.
    await git.files.copyIn(templateDir, '.', {
      skipTop: hasSeed ? ['.git', 'node_modules', '.board', 'memory', 'widgets', 'board.json', 'theme.json'] : ['.git', 'node_modules', '.board', 'memory'],
      groupWritable: Boolean(opts.groups),
    });
    if (hasSeed) {
      const mode = opts.groups ? 0o664 : 0o644;
      const writes = seedEntries.map(([rel, content]) => ({ op: 'write', path: rel, data: Buffer.from(content, 'utf8').toString('base64'), mode }));
      const results = await git.files.batch(writes);
      for (const [i, r] of results.entries()) {
        if (!r.ok) throw new Error(`${seedEntries[i]![0]} could not be seeded (${r.message ?? r.code})`);
      }
      log.info('workspace.seeded-from-hub', { dir, files: seedEntries.length, handover: handover?.id.slice(0, 7) });
    } else {
      log.info('workspace.created', { dir, template: templateDir });
    }
  }

  // .gitignore, .board/config.json and whether there is a repository, in one start of the helper.
  const [ignore, config, gitStat] = await git.files.batch([{ op: 'read', path: '.gitignore' }, { op: 'read', path: '.board/config.json' }, { op: 'stat', path: '.git' }]);
  const text = (r: typeof ignore) => (r?.ok && r.type === 'file' ? Buffer.from(String(r.data ?? ''), 'base64').toString('utf8') : null);
  const hasGit = gitStat?.ok ? gitStat.type !== 'missing' : await exists(git, '.git');
  const writes: Array<Record<string, unknown> & { op: string }> = [];
  const ignoreText = text(ignore) ?? '';
  // A new workspace, or one without a repository yet, ignores .board/.
  if ((empty || !hasGit) && !/^\/?\.board\/?\s*$/m.test(ignoreText)) {
    writes.push({ op: 'write', path: '.gitignore', data: Buffer.from(`${ignoreText}${ignoreText && !ignoreText.endsWith('\n') ? '\n' : ''}.board/\n`).toString('base64'), mode: 0o664 });
  }
  let current: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text(config) ?? '');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed as Record<string, unknown>;
  } catch {
    // Missing or invalid: written fresh below.
  }
  if (current.hubUrl !== hubUrl) {
    current.hubUrl = hubUrl;
    writes.push({ op: 'write', path: '.board/config.json', data: Buffer.from(`${JSON.stringify(current, null, 2)}\n`).toString('base64'), mode: 0o664 });
  }
  for (const [i, r] of (await git.files.batch(writes)).entries()) {
    if (!r.ok) throw new Error(`${String(writes[i]!.path)} could not be written (${r.message ?? r.code})`);
    if (writes[i]!.path === '.board/config.json') log.info('config.written', { file: '.board/config.json', hubUrl });
  }

  // A folder without a repository (first start, or files copied in by hand) gets one, with
  // everything in it as the first commit, so that history and restore have a starting point.
  if (!hasGit) {
    // .git is for the group repo only (mode 2770), so that a script and quiet, who read
    // the rest of the repo, cannot read its history. --shared does that once; it is taken out of the
    // config again, so that later calls do not try to change the mode of files they do not own.
    await git.text(['init', '--quiet', '--initial-branch=main', '--shared=0660']);
    for (const key of ['core.sharedRepository', 'receive.denyNonFastforwards']) await git.run(['config', '--unset', key]);
    await ensureIdentity(git, log);
    // Before the first commit: the folder may hold notes already.
    await excludeMemory(git, log);
    await git.text(['add', '--all']);
    const identity = await git.identityArgs();
    await git.text([...identity, 'commit', '--quiet', '--allow-empty', '-m', INITIAL_MESSAGE]);
    log.info('git.initial-commit', { head: (await git.head()) ?? undefined });
  } else {
    await ensureIdentity(git, log);
    await excludeMemory(git, log);
  }

  // An existing workspace gets the current helper CLI and manuals (tooling.ts).
  if (opts.groups) await checkMemory(git, opts.groups, isMounted(path.resolve(dir, 'memory'), opts.mountinfo), log);
  await updateTooling({ dir, templateDir, git, log });
  // A repository that exists takes the hub's board on top, as a commit of its own.
  // A new one too, when its first commit does not hold the board byte for byte (the person's
  // git settings changed line endings); either way the commit that holds it is noted.
  if (handover) await takeHandover(git, handover, log, opts.groups ? 0o664 : 0o644);
  const taken = handover ? await readTaken(git) : null;
  // A board of the shape from before folders, the hub's included, gets folders: a commit of its own.
  await foldersInBoard(git, log);
  return { created: empty, handover: handover?.id ?? null, taken: handover && taken?.id === handover.id ? { handover, commit: taken.commit } : null };
}
